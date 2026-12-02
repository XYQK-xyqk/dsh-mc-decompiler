/**
 * v2.34.0 — three things the cache and the ZIP reader were allowed to get wrong:
 * a cached payload carried more than it should, a declared size was trusted, and
 * a backend version never reached the key.
 *
 * 1. `slim` and `gradle` are not in the cache key, which is fine as long as the
 *    payload holds nothing derived from them. It did: the fill ran *after* slim
 *    removed files and *after* the Gradle scaffold was written, and the hit path
 *    replayed `gradle` but not `slim`. So `slim: true` then `slim: false` handed
 *    back the slimmed tree, and `slim: true` on a warm entry did nothing at all.
 *    The fill now sits between rename and slim: the payload is "decompiled +
 *    renamed", and both derivations run per call, on both paths.
 *
 * 2. `read()` allocated `entry.compressedSize` straight from the central
 *    directory, unbounded — the inflated cap only guarded `uncompressedSize`.
 *    A jar claiming a 2 GiB compressed entry failed with RangeError/OOM instead
 *    of a readable `E_JAR_INVALID`. Compressed size is now bounded by the cap
 *    plus slack, and both the local header and the payload must fall inside the
 *    file.
 *
 * 3. The key recorded `decompiler.kind` — "vineflower" is a backend name, not a
 *    build. Upgrading the jar left every warm entry serving the old build's
 *    sources. The version now goes in the key.
 */

import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeConfig } from '../lib/config.js'
import { taskCacheKey } from '../lib/core/task-cache.js'
import { ZipArchive } from '../lib/core/zip.js'
import { writeZip } from '../lib/core/zipper.js'
import { executeDecompileTool } from '../lib/tool/execute.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const fabricJar = path.join(here, 'fixtures', 'demo-fabric.jar')

let passed = 0
let failed = 0

function check(name, condition, detail) {
  if (condition) {
    passed += 1
    process.stdout.write(`  ok   ${name}\n`)
  } else {
    failed += 1
    process.stdout.write(`  FAIL ${name}${detail === undefined ? '' : ` — ${detail}`}\n`)
  }
}

/** Read one entry as text; open/close noise lives here, not in the assertions. */
async function readEntry(jarPath, entryName) {
  const archive = await ZipArchive.open(jarPath)
  try {
    return (await archive.read(entryName)).toString('utf8')
  } finally {
    await archive.close()
  }
}

async function exists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function main() {
  const workDir = await mkdtemp(path.join(tmpdir(), 'dsh-v2340-'))
  const config = {
    ...normalizeConfig({}),
    outputRoot: path.join(workDir, 'out'),
    auditLogPath: path.join(workDir, 'audit.jsonl'),
    taskCacheDir: path.join(workDir, 'cache'),
  }
  const run = (args) =>
    executeDecompileTool({ iOwnTheRights: true, ...args }, { cwd: workDir, pluginRoot, config })

  // ------------------------------------------------------------------------
  process.stdout.write('\n[1] A — the cached payload stops before slim and gradle\n')

  // All four calls share one key: neither `slim` nor `gradle` is part of it.
  const outGradle = path.join(workDir, 'out-gradle')
  const first = await run({ mode: 'decompile', jarPath: fabricJar, outputDir: outGradle, gradle: true, overwrite: true })
  check('first run fills the cache', first.cache?.hit === false, JSON.stringify(first.cache))
  check('the gradle scaffold is still written on the fresh path', await exists(path.join(outGradle, 'build.gradle')))
  check('the fresh run reports the scaffold', first.gradle !== undefined, JSON.stringify(first.gradle ?? null))

  const outPlain = path.join(workDir, 'out-plain')
  const second = await run({ mode: 'decompile', jarPath: fabricJar, outputDir: outPlain, gradle: false, overwrite: true })
  check('second run is a cache hit', second.cache?.hit === true, JSON.stringify(second.cache))
  check('the hit does not hand back the previous run\'s scaffold', !(await exists(path.join(outPlain, 'build.gradle'))))
  check('the hit still restores real sources', await exists(path.join(outPlain, 'com', 'example', 'demo', 'DemoMod.java')))

  const outSlim = path.join(workDir, 'out-slim')
  const third = await run({ mode: 'decompile', jarPath: fabricJar, outputDir: outSlim, slim: true, overwrite: true })
  check('slim run is a cache hit too', third.cache?.hit === true, JSON.stringify(third.cache))
  check('slim runs on the hit path', third.slim !== undefined, JSON.stringify(third.slim ?? null))
  check('slim scanned the restored tree', (third.slim?.scanned ?? 0) > 0, JSON.stringify(third.slim ?? null))

  const outFull = path.join(workDir, 'out-full')
  const fourth = await run({ mode: 'decompile', jarPath: fabricJar, outputDir: outFull, slim: false, overwrite: true })
  check('plain run after a slim run is a cache hit', fourth.cache?.hit === true, JSON.stringify(fourth.cache))
  check('plain run reports no slim', fourth.slim === undefined)

  const removedSamples = third.slim?.samples ?? []
  let keptEveryDroppedFile = true
  let checkedSample = 0
  for (const sample of removedSamples) {
    checkedSample += 1
    const asWritten = path.join(outSlim, ...sample.file.split('/'))
    const asRestored = path.join(outFull, ...sample.file.split('/'))
    if (await exists(asWritten)) keptEveryDroppedFile = false
    if (!(await exists(asRestored))) keptEveryDroppedFile = false
  }
  check('the payload kept what slim dropped', keptEveryDroppedFile, `${checkedSample} sample(s)`)

  // ------------------------------------------------------------------------
  process.stdout.write('\n[2] B — a declared size is checked before it is allocated\n')

  const goodJar = path.join(workDir, 'good.jar')
  await writeZip(goodJar, [
    { name: 'a.txt', data: 'hello' },
    { name: 'b.txt', data: 'world' },
  ])
  const goodBytes = await readFile(goodJar)
  check('the hand-built jar reads back', (await readEntry(goodJar, 'a.txt')) === 'hello')

  const CENTRAL = Buffer.from([0x50, 0x4b, 0x01, 0x02])
  const centralAt = goodBytes.lastIndexOf(CENTRAL)
  check('the central directory record was located', centralAt > 0, String(centralAt))

  /** Copy the good jar, then patch the last central-directory record. */
  async function patched(name, patch) {
    const bytes = Buffer.from(goodBytes)
    patch(bytes, centralAt)
    const target = path.join(workDir, name)
    await writeFile(target, bytes)
    return target
  }

  async function readError(jarPath, entryName, options) {
    const archive = await ZipArchive.open(jarPath, options)
    try {
      await archive.read(entryName)
      return undefined
    } catch (error) {
      return error
    } finally {
      await archive.close()
    }
  }

  const huge = await patched('huge-compressed.jar', (bytes, at) => {
    bytes.writeUInt32LE(0x7f_ff_ff_ff, at + 20) // compressedSize
  })
  const hugeError = await readError(huge, 'b.txt', { maxEntryBytes: 1024 })
  check('an implausible compressed size is a readable error', hugeError?.code === 'E_JAR_INVALID', String(hugeError?.code))
  check('the message names the claim and the cap', /implausible compressed size/.test(String(hugeError?.message)), String(hugeError?.message))
  check('the error carries a hint', typeof hugeError?.hint === 'string' && hugeError.hint.length > 0, String(hugeError?.hint))

  const outside = await patched('header-outside.jar', (bytes, at) => {
    bytes.writeUInt32LE(bytes.length + 4096, at + 42) // localHeaderOffset
  })
  const outsideError = await readError(outside, 'b.txt', { maxEntryBytes: 1024 })
  check('a local header past the end is a readable error', outsideError?.code === 'E_JAR_INVALID', String(outsideError?.code))
  check('the message says it points outside the file', /points outside the file/.test(String(outsideError?.message)), String(outsideError?.message))

  const pastEnd = await patched('past-end.jar', (bytes, at) => {
    bytes.writeUInt32LE(500, at + 20) // compressedSize, inside cap+slack but past EOF
    bytes.writeUInt32LE(500, at + 24) // uncompressedSize, still inside maxEntryBytes
  })
  const pastEndError = await readError(pastEnd, 'b.txt', { maxEntryBytes: 1024 })
  check('an entry that runs past the end is a readable error', pastEndError?.code === 'E_JAR_INVALID', String(pastEndError?.code))
  check('the message says it runs past the end', /runs past the end of the file/.test(String(pastEndError?.message)), String(pastEndError?.message))

  // The guard has to leave the honest cases alone.
  const smallCapError = await readError(goodJar, 'a.txt', { maxEntryBytes: 4 })
  check('an oversized uncompressed entry is still refused first', smallCapError?.code === 'E_JAR_INVALID', String(smallCapError?.code))
  check('that message is the size one, not the compressed one', /too large to read/.test(String(smallCapError?.message)), String(smallCapError?.message))
  check('a normal read is untouched', (await readEntry(goodJar, 'b.txt')) === 'world')

  // ------------------------------------------------------------------------
  process.stdout.write('\n[3] C — the decompiler version reaches the key\n')

  const parts = {
    sha256: 'a'.repeat(64),
    mode: 'decompile',
    decompiler: 'vineflower',
    outputFormat: 'directory',
    mcVersion: '1.20.1',
  }
  const k1110 = taskCacheKey({ ...parts, decompilerVersion: '1.11.0' })
  const k1111 = taskCacheKey({ ...parts, decompilerVersion: '1.11.1' })
  check('two builds of one backend differ in the key', k1110 !== k1111, `${k1110} / ${k1111}`)
  check('the key is still 24 hex characters', /^[0-9a-f]{24}$/.test(k1110), k1110)
  check('the same build keys the same', taskCacheKey({ ...parts, decompilerVersion: '1.11.0' }) === k1110)
  check('an unknown version has its own key', taskCacheKey(parts) !== k1110, taskCacheKey(parts))
  check('an unknown version is stable', taskCacheKey(parts) === taskCacheKey({ ...parts, decompilerVersion: undefined }))
  check('an explicit empty string matches an unknown version', taskCacheKey({ ...parts, decompilerVersion: '' }) === taskCacheKey(parts))
  check('the backend name alone no longer collides with a build', taskCacheKey({ ...parts, decompiler: 'vineflower', decompilerVersion: undefined }) !== k1110)

  // ------------------------------------------------------------------------
  process.stdout.write(`\nfeatures-v2340: ${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exitCode = 1
}

await main()