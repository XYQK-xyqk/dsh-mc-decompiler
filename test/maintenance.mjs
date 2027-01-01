#!/usr/bin/env node
/**
 * Maintenance-round regression tests (2026-11):
 *   - mapping cache pruning (age + size caps)
 *   - actionable hints on the two "not a zip" paths
 *   - accesswidener discovered from the entry list when undeclared
 *   - maxJarMb guard
 *   - nested-jar (JiJ) warning wording
 *
 * Everything runs locally: temp dirs plus jars built with the JDK `jar` tool,
 * the same toolchain test/build-fixtures.mjs already requires.
 */

import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir, rm, stat, truncate, utimes, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { makeTool } from '../lib/index.js'
import { normalizeConfig } from '../lib/config.js'
import { pruneCache } from '../lib/core/mappings.js'
import { readModMetadata } from '../lib/core/loader.js'
import { pruneBatchRegistry } from '../lib/core/batch.js'
import { writeJsonAtomic } from '../lib/util/fsx.js'
import { ZipArchive } from '../lib/core/zip.js'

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

const work = await mkdtemp(path.join(tmpdir(), 'dsh-mc-maintenance-'))

function jarFrom(directory, outFile) {
  const result = spawnSync('jar', ['--create', '--file', outFile, '-C', directory, '.'], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`jar failed: ${result.stderr || result.stdout}`)
  return outFile
}

try {
  /* ---------------------------------------------------------------- cache -- */
  process.stdout.write('\n[1] mapping cache pruning\n')
  const cacheDir = path.join(work, 'cache')
  await mkdir(cacheDir, { recursive: true })
  const oldFile = path.join(cacheDir, 'old-mappings.txt')
  const freshFile = path.join(cacheDir, 'fresh-mappings.txt')
  await writeFile(oldFile, 'x'.repeat(200))
  await writeFile(freshFile, 'y'.repeat(200))
  const ancient = new Date(Date.now() - 90 * 86_400_000)
  await utimes(oldFile, ancient, ancient)

  const ageResult = await pruneCache(cacheDir, { maxAgeDays: 30 })
  check('expired cache file removed', ageResult.removed === 1, JSON.stringify(ageResult))
  check('freed byte count reported', ageResult.bytesFreed === 200, String(ageResult.bytesFreed))
  const survivors = await stat(freshFile)
  check('fresh cache file kept', survivors.size === 200)

  const bigA = path.join(cacheDir, 'a.bin')
  const bigB = path.join(cacheDir, 'b.bin')
  await writeFile(bigA, 'a'.repeat(400))
  await writeFile(bigB, 'b'.repeat(400))
  const lateHour = new Date(Date.now() - 3_600_000)
  await utimes(bigA, lateHour, lateHour)
  const sizeResult = await pruneCache(cacheDir, { maxBytes: 500 })
  check('size cap prunes the oldest file first', sizeResult.removed >= 1 && !(await exists(bigA)), JSON.stringify(sizeResult))
  check('newest file survives the size cap', (await stat(bigB)).size === 400)

  const missing = await pruneCache(path.join(work, 'no-such-dir'), { maxAgeDays: 1, maxBytes: 1 })
  check('missing cache dir is a no-op', missing.removed === 0)

  /* ------------------------------------------------------------------ zip -- */
  process.stdout.write('\n[2] diagnostic hints for unreadable jars\n')
  const emptyJar = path.join(work, 'empty.jar')
  await writeFile(emptyJar, '')
  const emptyHint = await captureError(() => ZipArchive.open(emptyJar))
  check('empty jar reports E_JAR_INVALID', emptyHint?.code === 'E_JAR_INVALID', String(emptyHint?.code))
  check('empty jar hint mentions a failed download', /failed download/i.test(emptyHint?.hint ?? ''), emptyHint?.hint)

  const truncatedJar = path.join(work, 'truncated.jar')
  await copyFile(fabricJar, truncatedJar)
  await truncate(truncatedJar, 120)
  const truncatedHint = await captureError(() => ZipArchive.open(truncatedJar))
  check('truncated jar hint mentions re-downloading', /Re-download/i.test(truncatedHint?.hint ?? ''), truncatedHint?.hint)

  /* ------------------------------------------------------- accesswidener -- */
  process.stdout.write('\n[3] undeclared accesswidener fallback\n')
  const synthetic = {
    filter: (predicate) => [{ name: 'demo.accesswidener' }].filter((entry) => predicate(entry)),
    has: (name) => name === 'fabric.mod.json',
    readText: async () =>
      JSON.stringify({ schemaVersion: 1, id: 'aw_probe', version: '1.0.0', depends: { minecraft: '>=1.20' } }),
  }
  const metadata = await readModMetadata(synthetic, 'fabric')
  check('accesswidener picked up from the entry list', metadata?.accessWidener === 'demo.accesswidener', String(metadata?.accessWidener))
  check(
    'note explains the entry-list detection',
    (metadata?.notes ?? []).some((note) => /detected from the entry list/.test(note)),
    JSON.stringify(metadata?.notes),
  )

  /* ---------------------------------------------------------------- limits -- */
  process.stdout.write('\n[4] jar size guard\n')
  const bigDir = path.join(work, 'big-src')
  await mkdir(bigDir, { recursive: true })
  await writeFile(path.join(bigDir, 'payload.bin'), randomBytes(1_400_000))
  const bigJar = jarFrom(bigDir, path.join(work, 'big.jar'))
  const guardedTool = makeTool(normalizeConfig({ maxJarMb: 1 }), pluginRoot)
  const guarded = await captureError(() =>
    guardedTool.execute({ iOwnTheRights: true, jarPath: bigJar, mode: 'inspect' }, { cwd: pluginRoot }),
  )
  check('jar above maxJarMb is refused', guarded?.code === 'E_JAR_TOO_LARGE', String(guarded?.code))
  check('size guard hint names the config knob', /maxJarMb/.test(guarded?.message ?? ''), guarded?.message)

  /* ------------------------------------------------------------ nested jar -- */
  process.stdout.write('\n[5] nested jar warning\n')
  const innerDir = path.join(work, 'inner-src')
  await mkdir(innerDir, { recursive: true })
  await writeFile(path.join(innerDir, 'readme.txt'), 'inner payload')
  const innerJar = jarFrom(innerDir, path.join(work, 'inner.jar'))

  const outerDir = path.join(work, 'outer-src')
  await mkdir(path.join(outerDir, 'lib'), { recursive: true })
  await copyFile(innerJar, path.join(outerDir, 'lib', 'inner.jar'))
  await writeFile(
    path.join(outerDir, 'fabric.mod.json'),
    JSON.stringify({ schemaVersion: 1, id: 'nested_probe', version: '1.0.0', depends: {} }),
  )
  const nestedJar = jarFrom(outerDir, path.join(work, 'nested.jar'))

  const tool = makeTool(normalizeConfig({}), pluginRoot)
  const report = await tool.execute({ iOwnTheRights: true, jarPath: nestedJar, mode: 'inspect' }, { cwd: pluginRoot })
  check(
    'nested payload is called out with a count',
    report.warnings.some((warning) => /1 nested jar\(s\) were found/.test(warning)),
    JSON.stringify(report.warnings),
  )

  /* ------------------------------------------------------------ tool errors -- */
  process.stdout.write('\n[6] hints survive the tool boundary\n')
  const emptyThroughTool = await captureError(() =>
    tool.execute({ iOwnTheRights: true, jarPath: emptyJar, mode: 'inspect' }, { cwd: pluginRoot }),
  )
  check('tool error keeps the error code', emptyThroughTool?.code === 'E_JAR_INVALID', String(emptyThroughTool?.code))
  check(
    'tool error message carries the hint',
    /Hint: .*failed download/i.test(emptyThroughTool?.message ?? ''),
    emptyThroughTool?.message,
  )
  /* --------------------------------------------------- degraded metadata -- */
  process.stdout.write('\n[7] broken loader metadata degrades instead of aborting\n')
  const brokenMetaDir = path.join(work, 'broken-meta')
  await mkdir(brokenMetaDir, { recursive: true })
  await writeFile(path.join(brokenMetaDir, 'fabric.mod.json'), '{"schemaVersion":1,"id":"trunc","version":')
  const brokenMetaJar = jarFrom(brokenMetaDir, path.join(work, 'broken-meta.jar'))
  const brokenMetaReport = await tool.execute({ iOwnTheRights: true, jarPath: brokenMetaJar, mode: 'inspect' }, { cwd: pluginRoot })
  check('truncated fabric.mod.json still inspects', brokenMetaReport.ok === true)
  check('parse failure becomes a note', (brokenMetaReport.metadata?.notes ?? []).some((note) => /could not be parsed/.test(note)))
  check('parse failure is surfaced as a warning', brokenMetaReport.warnings.some((warning) => /could not be parsed/.test(warning)))

  const brokenMixinsDir = path.join(work, 'broken-mixins')
  await mkdir(brokenMixinsDir, { recursive: true })
  await writeFile(
    path.join(brokenMixinsDir, 'fabric.mod.json'),
    JSON.stringify({ schemaVersion: 1, id: 'truncmix', version: '1.0.0', mixins: [{ config: 'bad.mixins.json' }] }),
  )
  await writeFile(path.join(brokenMixinsDir, 'bad.mixins.json'), '{"package":"com.example.mixin","mixins":[')
  const brokenMixinsJar = jarFrom(brokenMixinsDir, path.join(work, 'broken-mixins.jar'))
  const brokenMixinsReport = await tool.execute({ iOwnTheRights: true, jarPath: brokenMixinsJar, mode: 'inspect' }, { cwd: pluginRoot })
  check('truncated mixins.json still inspects', brokenMixinsReport.ok === true)
  check(
    'mixin parse failure is a warning',
    brokenMixinsReport.warnings.some((warning) => /cannot parse bad\.mixins\.json/.test(warning)),
  )

  /* ------------------------------------------------------ cache budgets -- */
  process.stdout.write('\n[8] cache budgets are enforced\n')
  const tasksDir = path.join(work, 'tasks')
  const staleTask = path.join(tasksDir, 'stale-entry')
  await mkdir(staleTask, { recursive: true })
  await writeFile(path.join(staleTask, 'meta.json'), '{}')
  const oldStamp = new Date('2020-01-01T00:00:00Z')
  await utimes(staleTask, oldStamp, oldStamp)
  const budgetTool = makeTool(normalizeConfig({ taskCacheDir: tasksDir, taskCacheMaxAgeDays: 14 }), pluginRoot)
  await budgetTool.execute(
    {
      iOwnTheRights: true,
      jarPath: fabricJar,
      mode: 'decompile',
      outputDir: path.join(work, 'budget-out'),
      overwrite: true,
      useCache: false,
    },
    { cwd: pluginRoot },
  )
  check('expired task cache entry removed', (await exists(staleTask)) === false)

  const registryDir = path.join(work, 'registry')
  await mkdir(registryDir, { recursive: true })
  const staleBatch = path.join(registryDir, 'batch-old.json')
  await writeFile(staleBatch, '{"statePath":"x"}')
  await utimes(staleBatch, oldStamp, oldStamp)
  const batchPruned = await pruneBatchRegistry({ dir: registryDir, maxAgeDays: 30 })
  check('stale batch registry pointer removed', batchPruned.removed === 1 && (await exists(staleBatch)) === false)

  /* ------------------------------------------------- config string input -- */
  process.stdout.write('\n[9] config accepts comma separated lists\n')
  const listConfig = normalizeConfig({ excludePatterns: 'com/example/**, *.accesswidener' })
  check(
    'comma separated excludePatterns split into two entries',
    listConfig.excludePatterns.length === 2 && listConfig.excludePatterns[0] === 'com/example/**',
    JSON.stringify(listConfig.excludePatterns),
  )
  /* -------------------------------------------- concurrent state writes -- */
  process.stdout.write('\n[10] one writer per state file\n')
  const queueDir = path.join(work, 'concurrency')
  await mkdir(queueDir, { recursive: true })
  const queueFile = path.join(queueDir, 'queue.json')
  const writes = []
  for (let index = 0; index < 200; index += 1) writes.push(writeJsonAtomic(queueFile, { index }))

  const settled = await Promise.all(
    writes.map((write) =>
      write.then(
        () => undefined,
        (error) => error,
      ),
    ),
  )
  const failures = settled.filter((outcome) => outcome !== undefined)
  check(
    'two hundred concurrent writes to one state file all settle',
    failures.length === 0,
    failures.length > 0 ? `${failures.length} failed, first ${failures[0].code}: ${failures[0].message}` : undefined,
  )

  /* ----------------------------------------------------------- JiJ-only host -- */
  process.stdout.write('\n[11] a jar whose classes all live in nested payloads\n')
  // Fabric API shape: no top-level .class entries, everything inside
  // META-INF/jars/*.jar. The payload count used to stop at the 25-name sample,
  // so a 45-payload host was reported as 25.
  const jijDir = path.join(work, 'jij-host')
  await mkdir(path.join(jijDir, 'META-INF', 'jars'), { recursive: true })
  await writeFile(
    path.join(jijDir, 'fabric.mod.json'),
    JSON.stringify({ schemaVersion: 1, id: 'jij_host', version: '1.0.0', depends: {} }),
  )
  for (let index = 1; index <= 27; index += 1) {
    await writeFile(path.join(jijDir, 'META-INF', 'jars', `payload-${index}.jar`), `payload ${index}`)
  }
  const jijJar = jarFrom(jijDir, path.join(work, 'jij-host.jar'))
  const jijTool = makeTool(normalizeConfig({}), pluginRoot)
  const jijReport = await jijTool.execute({ iOwnTheRights: true, jarPath: jijJar, mode: 'inspect' }, { cwd: pluginRoot })
  check('every payload is counted, not just the sample', jijReport.jar?.nestedJarCount === 27, String(jijReport.jar?.nestedJarCount))
  check('the name sample stays bounded at 25', (jijReport.jar?.nestedJars ?? []).length === 25)
  check(
    'the no-classes warning quotes the true count',
    jijReport.warnings.some((warning) => /27 nested jar\(s\) were found/.test(warning)),
    JSON.stringify(jijReport.warnings),
  )
  check('the no-classes warning names includeNestedJars', jijReport.warnings.some((warning) => /includeNestedJars: true/.test(warning)))
  check(
    'next steps quote the true count',
    (jijReport.nextSteps ?? []).some((step) => /27 nested jar\(s\) hold them/.test(step)),
    JSON.stringify(jijReport.nextSteps),
  )

  const jijStructure = await jijTool.execute({ iOwnTheRights: true, jarPath: jijJar, mode: 'structure' }, { cwd: pluginRoot })
  check(
    'structure on a class-free host stays ok and outlines zero classes',
    jijStructure.ok === true && jijStructure.mode === 'structure' && (jijStructure.structure?.classes ?? []).length === 0,
    JSON.stringify({ ok: jijStructure.ok, mode: jijStructure.mode, classes: jijStructure.structure?.classes?.length }),
  )
  check(
    'structure notes explain the JiJ-only shape and name includeNestedJars',
    (jijStructure.notes ?? []).some((note) => /27 Jar-in-Jar payload\(s\)/.test(note) && /includeNestedJars: true/.test(note)),
    JSON.stringify(jijStructure.notes),
  )
  check(
    'structure nextSteps name includeNestedJars and quote the payload count',
    (jijStructure.nextSteps ?? []).some((step) => /27 nested jar\(s\)/.test(step) && /includeNestedJars: true/.test(step)),
    JSON.stringify(jijStructure.nextSteps),
  )

  const jijBytecode = await captureError(() =>
    jijTool.execute({ iOwnTheRights: true, jarPath: jijJar, mode: 'bytecode' }, { cwd: pluginRoot }),
  )
  check('bytecode on a class-free host stays E_BAD_ARGUMENT', jijBytecode?.code === 'E_BAD_ARGUMENT', String(jijBytecode?.code))
  check(
    'bytecode hint names includeNestedJars instead of className',
    /includeNestedJars/.test(jijBytecode?.message ?? '') && !/Pass className/.test(jijBytecode?.message ?? ''),
    jijBytecode?.message,
  )

  const jijUml = await captureError(() =>
    jijTool.execute(
      { iOwnTheRights: true, jarPath: jijJar, mode: 'uml', outputDir: path.join(work, 'jij-uml') },
      { cwd: pluginRoot },
    ),
  )
  check('uml on a class-free host stays E_JAR_INVALID', jijUml?.code === 'E_JAR_INVALID', String(jijUml?.code))
  check('uml hint names includeNestedJars', /includeNestedJars/.test(jijUml?.message ?? ''), jijUml?.message)

  const jijDecompile = await captureError(() =>
    jijTool.execute(
      {
        iOwnTheRights: true,
        jarPath: jijJar,
        mode: 'decompile',
        outputDir: path.join(work, 'jij-decompile'),
        overwrite: true,
        useCache: false,
      },
      { cwd: pluginRoot },
    ),
  )
  // v4.5.0: a class-free host is reported as E_NO_CLASSES instead of letting
  // Vineflower exit 0 and surface as "E_DECOMPILE_FAILED: reported success but
  // produced no files". The hint still names includeNestedJars and quotes the
  // payload count so the caller knows where the code actually lives.
  check(
    'decompile on a class-free host fails with E_NO_CLASSES',
    jijDecompile?.code === 'E_NO_CLASSES',
    String(jijDecompile?.code ?? 'no error'),
  )
  check(
    'decompile hint names includeNestedJars and quotes the payload count',
    /includeNestedJars/.test(jijDecompile?.message ?? '') && /27 Jar-in-Jar payload\(s\)/.test(jijDecompile?.message ?? ''),
    jijDecompile?.message,
  )

  // `outputDir` used to be ignored here, so the zip landed in <cwd>/packages
  // even though the schema promises <outputRoot>/packages.
  const jijPackageDir = path.join(work, 'jij-package')
  await jijTool.execute(
    { iOwnTheRights: true, jarPath: jijJar, mode: 'package', outputDir: jijPackageDir },
    { cwd: pluginRoot },
  )
  check(
    'package honours outputDir',
    await exists(path.join(jijPackageDir, 'packages', 'jij-host.zip')),
    jijPackageDir,
  )

  const litter = (await readdir(queueDir)).filter((name) => name.endsWith('.tmp'))
  check(
    'no temp file is left behind by a concurrent writer',
    litter.length === 0,
    litter.slice(0, 3).join(', '),
  )
} finally {
  await rm(work, { recursive: true, force: true })
}

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
process.exit(failed === 0 ? 0 : 1)

async function exists(file) {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

async function captureError(action) {
  try {
    await action()
    return undefined
  } catch (error) {
    return error
  }
}
