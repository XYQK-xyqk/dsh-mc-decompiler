/**
 * v2.33.0 — the cache key learned what the mapping table *is*, and the resource
 * extractor stops throwing at an entry it was designed to skip.
 *
 * Two independent silent failures, both found by reading the call chains rather
 * than by a test:
 *
 * 1. `taskCacheKey` described the mapping table as `${source}:${classes}` and
 *    never looked at `mappingsPath`. Swap in another `.tsrg` with the same class
 *    count — the normal thing to do while debugging a mapping — and the key is
 *    byte-identical, so `readTaskCache` restores the previous run's renamed
 *    sources, writes `cache hit` in the audit log and says nothing. The table now
 *    carries a sha256 of the text it was parsed from (composed tables carry both
 *    halves), and the key uses it.
 *
 * 2. `mode: "resources"` opened the archive without a cap, so entries between the
 *    archive default (16 MiB) and the resource limit (32 MiB) threw
 *    `E_JAR_INVALID` inside `read()` — one huge texture failed the whole call,
 *    although `extractResources()` is written to skip oversized entries. The
 *    declared size is now checked before the read, and the caller opens the
 *    archive with the same cap the extractor counts against.
 *
 * Two findings on the same code path came with it (both P3): `zip.ts` carried the
 * same `readAt` twice, and one `decompile` call parsed the same jar's central
 * directory five times. `ZipArchivePool` holds one archive per call now.
 */

import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const mappings = await load('core/mappings.js')
const taskCache = await load('core/task-cache.js')
const resources = await load('core/resources.js')
const zipper = await load('core/zipper.js')

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2330-'))

let passed = 0
let failed = 0

function check(message, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (ok) {
    passed += 1
    process.stdout.write(`  ok   ${message}\n`)
  } else {
    failed += 1
    process.stdout.write(`  FAIL ${message}\n        expected ${JSON.stringify(expected)}\n        actual   ${JSON.stringify(actual)}\n`)
  }
}

const TSRG_A = ['tsrg2 obf srg', 'a demo/Alpha', '\tfield srgField', '\tmethod ()V srgMethod', 'b demo/Beta', '\tc srgOther'].join('\n')
// Same four lines, same counters, one readable name different: this is the pair
// the old cache key could not tell apart.
const TSRG_B = TSRG_A.replace('demo/Beta', 'demo/Gamma')

async function writeText(name, text) {
  const file = path.join(base, name)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, text, 'utf8')
  return file
}

process.stdout.write('\n[1] a table knows the text it was read from')

const fileA = await writeText('a.tsrg', TSRG_A)
const fileB = await writeText('b.tsrg', TSRG_B)
const tableA = await mappings.loadMappings({ source: 'file', path: fileA })
const tableB = await mappings.loadMappings({ source: 'file', path: fileB })

check('two tables with the same counters', [tableA.stats.classes, tableB.stats.classes], [2, 2])
check('...still carry different digests', tableA.digest !== tableB.digest && typeof tableA.digest === 'string', true)

const copyOfA = await writeText(path.join('renamed', 'a-copy.tsrg'), TSRG_A)
const tableA2 = await mappings.loadMappings({ source: 'file', path: copyOfA })
check('the same text under another path keeps its digest', tableA2.digest, tableA.digest)
check('...and its origin is still the path it came from', tableA2.origin !== tableA.origin, true)

const digestOnlyOneLineDifference = await mappings.loadMappings({ source: 'file', path: await writeText('c.tsrg', TSRG_A + '\n') })
check('a trailing newline alone changes the digest', digestOnlyOneLineDifference.digest !== tableA.digest, true)
check('...while still parsing into the same table', [digestOnlyOneLineDifference.stats.classes, digestOnlyOneLineDifference.stats.fields], [2, 2])

process.stdout.write('\n[2] the cache key follows the digest')

const keyParts = (table) => ({
  sha256: 'f'.repeat(64),
  mode: 'decompile',
  decompiler: 'vineflower',
  mappingsSource: 'file',
  mappingsDigest: `${table.source}:${table.stats.classes}:${table.digest}`,
})
check('two mapping tables of equal size no longer share a key', taskCache.taskCacheKey(keyParts(tableA)) !== taskCache.taskCacheKey(keyParts(tableB)), true)
check('the same table twice still shares one', taskCache.taskCacheKey(keyParts(tableA)), taskCache.taskCacheKey(keyParts(tableA)))
check('and the key stays 24 hex chars', taskCache.taskCacheKey(keyParts(tableA)).length, 24)

// The old parts, for the record: this is what used to be the whole story.
const oldParts = (table) => ({ sha256: 'f'.repeat(64), mode: 'decompile', decompiler: 'vineflower', mappingsSource: 'file', mappingsDigest: `${table.source}:${table.stats.classes}` })
check('the pre-fix parts really did collide', taskCache.taskCacheKey(oldParts(tableA)), taskCache.taskCacheKey(oldParts(tableB)))

process.stdout.write('\n[3] resources: an oversized entry is skipped, not fatal')

check('the limit is exported so callers can match it', resources.MAX_ENTRY_BYTES, 32 * 1024 * 1024)

// 17 MiB uncompressed, a few KiB deflated: past the archive default (16 MiB),
// inside the resource limit (32 MiB) — the gap the bug lived in.
const big = Buffer.alloc(17 * 1024 * 1024, 0)
const jarPath = path.join(base, 'demo-big-entry.jar')
await zipper.writeZip(jarPath, [
  { name: 'assets/demo/textures/ok.png', data: Buffer.from('PNG-SMALL') },
  { name: 'assets/demo/textures/big.png', data: big },
  { name: 'assets/demo/lang/en_us.json', data: Buffer.from('{"a":"b"}') },
])

const zip = await load('core/zip.js')
const defaultArchive = await zip.ZipArchive.open(jarPath)
let defaultError
try {
  await defaultArchive.read('assets/demo/textures/big.png')
} catch (error) {
  defaultError = error.code ?? error.name
} finally {
  await defaultArchive.close()
}
check('the archive default still refuses 17 MiB', defaultError, 'E_JAR_INVALID')

const cappedArchive = await zip.ZipArchive.open(jarPath, { maxEntryBytes: resources.MAX_ENTRY_BYTES })
let extracted
let extractionError
try {
  extracted = await resources.extractResources(jarPath, {
    outputDir: path.join(base, 'out-eff'),
    archive: cappedArchive,
  })
} catch (error) {
  extractionError = error.message
} finally {
  await cappedArchive.close()
}

check('with the matching cap the call does not throw', extractionError, undefined)
check('17 MiB is inside the resource limit, so it is extracted', extracted?.written, 3)
check('every entry it matched came through', extracted?.matched, 3)
check('the big texture is on disk after all', await readdir(path.join(base, 'out-eff', 'assets', 'demo', 'textures')).then((names) => names.sort()), ['big.png', 'ok.png'])
check('and the byte count adds up', extracted?.totalBytes, big.length + 18)

process.stdout.write('\n[4] the size is read from the header, before any read happens')

const stub = (entries, reads) => ({
  entries,
  async close() {},
  async read(name) {
    reads.push(name)
    const entry = entries.find((item) => item.name === name)
    return entry?.bytes ?? Buffer.alloc(0)
  },
})

const skippedReads = []
const skipped = await resources.extractResources(jarPath, {
  outputDir: path.join(base, 'out-skip'),
  archive: stub([{ name: 'assets/demo/textures/huge.png', isDirectory: false, uncompressedSize: resources.MAX_ENTRY_BYTES + 1 }], skippedReads),
})
check('a declared-oversized entry is never read', skippedReads, [])
check('...and the run reports zero written', skipped.written, 0)

const lyingReads = []
const lying = await resources.extractResources(jarPath, {
  outputDir: path.join(base, 'out-lying'),
  maxEntryBytes: 64,
  archive: stub([{ name: 'assets/demo/textures/liar.png', isDirectory: false, uncompressedSize: 10, bytes: Buffer.alloc(100) }], lyingReads),
})
check('a header that understates the size is caught after the read', [lyingReads.length, lying.written], [1, 0])

const smallReads = []
const kept = await resources.extractResources(jarPath, {
  outputDir: path.join(base, 'out-kept'),
  maxEntryBytes: 64,
  archive: stub([{ name: 'assets/demo/textures/tiny.png', isDirectory: false, uncompressedSize: 10, bytes: Buffer.alloc(10) }], smallReads),
})
check('an entry inside the limit is written', [smallReads.length, kept.written], [1, 1])

process.stdout.write('\n[5] one archive per call, one readAt per file')

const pool = new zip.ZipArchivePool()
const firstBorrow = await pool.borrow(jarPath)
const secondBorrow = await pool.borrow(jarPath)
check('the same path and cap borrow one archive', firstBorrow === secondBorrow, true)

const otherCap = await pool.borrow(jarPath, { maxEntryBytes: resources.MAX_ENTRY_BYTES })
check('a different cap is a different archive', otherCap === firstBorrow, false)

await pool.close()
let closedCode
try {
  await pool.borrow(jarPath)
} catch (error) {
  closedCode = error.code
}
check('a closed pool refuses to borrow', closedCode, 'E_JAR_INVALID')

let secondCloseThrew = false
try {
  await pool.close()
} catch {
  secondCloseThrew = true
}
check('closing a closed pool does nothing', secondCloseThrew, false)

// A failed open must not be cached: the pool drops the entry so the next borrow
// reports the real reason for *that* attempt instead of replaying the old one.
const retryPool = new zip.ZipArchivePool()
const missingPath = path.join(base, 'appears-later.jar')
let missingCode
try {
  await retryPool.borrow(missingPath)
} catch (error) {
  missingCode = error.code
}
check('a missing jar fails with E_JAR_INVALID', missingCode, 'E_JAR_INVALID')
await zipper.writeZip(missingPath, [{ name: 'a.txt', data: Buffer.from('x') }])
check('the failure was not cached: the same borrow now succeeds', (await retryPool.borrow(missingPath)) instanceof zip.ZipArchive, true)
await retryPool.close()

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1