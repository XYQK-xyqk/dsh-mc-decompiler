#!/usr/bin/env node
/**
 * Headless test for the 2026-11 advanced feature round:
 *   - preflight risk scan (mode: "preflight")
 *   - resource extraction (mode: "resources")
 *   - four decompiler backends (Vineflower / Fernflower / CFR / Procyon)
 *   - vanilla classpath discovery
 *   - task cache (hit / metadata)
 *   - source diff (mode: "diff") and HTML preview (mode: "preview")
 *   - batch queue (mode: "batch" / "batch-status" / "batch-control")
 *   - compliance audit log
 *
 * Runs against the self-authored fixture jars; no network access.
 */

import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeConfig } from '../lib/config.js'
import { buildInvocation, resolveDecompiler } from '../lib/core/backends.js'
import { cancelBatch, createBatch, readBatch, setBatchPaused } from '../lib/core/batch.js'
import { diffSources } from '../lib/core/diff.js'
import { findVanillaJars } from '../lib/core/vanilla.js'
import { buildPreview, highlightJava } from '../lib/core/preview.js'
import { auditSummary, readAuditTail } from '../lib/core/audit.js'
import { pruneTaskCache, taskCacheKey } from '../lib/core/task-cache.js'
import { executeDecompileTool } from '../lib/tool/execute.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const fabricJar = path.join(here, 'fixtures', 'demo-fabric.jar')
const quiltJar = path.join(here, 'fixtures', 'demo-quilt.jar')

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

async function exists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function main() {
  const workDir = await mkdtemp(path.join(tmpdir(), 'dsh-mc-advanced-'))
  const auditLog = path.join(workDir, 'audit.jsonl')
  const cacheDir = path.join(workDir, 'cache')
  const config = {
    ...normalizeConfig({}),
    outputRoot: path.join(workDir, 'out'),
    auditLogPath: auditLog,
    taskCacheDir: cacheDir,
  }

  const run = (args) =>
    executeDecompileTool({ iOwnTheRights: true, ...args }, { cwd: workDir, pluginRoot, config })

  // ------------------------------------------------------------------------
  process.stdout.write('[1] preflight\n')
  const preflight = await run({ mode: 'preflight', jarPath: fabricJar })
  check('preflight succeeds', preflight.ok === true)
  check('zip reported healthy', preflight.preflight.zipOk === true)
  check('class count sampled', preflight.preflight.classCount >= 2, String(preflight.preflight?.classCount))
  check('loader detected', preflight.preflight.loader === 'fabric', preflight.preflight.loader)
  check('java target inferred', preflight.preflight.inferredJavaVersion === 'Java 17', String(preflight.preflight.inferredJavaVersion))
  check('obfuscation verdict clean', preflight.preflight.obfuscation.verdict === 'clean', preflight.preflight.obfuscation.verdict)
  check('recommendation present', preflight.preflight.recommendation.length > 0)
  check('compliance block attached', preflight.compliance?.policy === 'own-work-only')
  check('audit log recorded', preflight.compliance?.auditLog === auditLog)

  const brokenJar = path.join(workDir, 'broken.jar')
  await writeFile(brokenJar, Buffer.from('not a zip at all'))
  let brokenCode
  try {
    await run({ mode: 'preflight', jarPath: brokenJar })
  } catch (error) {
    brokenCode = error.code
  }
  check('corrupt jar refused with E_JAR_INVALID', brokenCode === 'E_JAR_INVALID', String(brokenCode))

  // ------------------------------------------------------------------------
  process.stdout.write('\n[2] resources\n')
  const listed = await run({ mode: 'resources', jarPath: fabricJar, outputDir: path.join(workDir, 'res-list'), listOnly: true })
  check('resources matched', listed.resources.matched > 0, String(listed.resources?.matched))
  check('resources list-only writes nothing', listed.resources.written === 0)
  check('json resources counted', (listed.resources.types.json ?? 0) > 0, JSON.stringify(listed.resources.types))

  const resDir = path.join(workDir, 'res-out')
  const extracted = await run({ mode: 'resources', jarPath: fabricJar, outputDir: resDir })
  check('resources written', extracted.resources.written > 0, String(extracted.resources?.written))
  const lang = path.join(resDir, 'assets', 'demo_decompiler_fixture', 'lang', 'en_us.json')
  check('lang file extracted', await exists(lang))

  // ------------------------------------------------------------------------
  process.stdout.write('\n[3] decompiler backends\n')
  const auto = await resolveDecompiler({ requested: 'auto', config: {}, pluginRoot, cwd: workDir })
  check('auto picks vineflower', auto.kind === 'vineflower', auto.kind)
  const cfr = await resolveDecompiler({ requested: 'cfr', config: {}, pluginRoot, cwd: workDir })
  const ff = await resolveDecompiler({ requested: 'fernflower', config: {}, pluginRoot, cwd: workDir })
  const pc = await resolveDecompiler({ requested: 'procyon', config: {}, pluginRoot, cwd: workDir })
  check('cfr resolved from vendor', cfr.kind === 'cfr' && cfr.path.endsWith('cfr.jar'), cfr.path)
  check('fernflower resolved from vendor', ff.kind === 'fernflower' && ff.path.endsWith('fernflower.jar'), ff.path)
  check('procyon resolved from vendor', pc.kind === 'procyon' && pc.path.endsWith('procyon.jar'), pc.path)
  check('backend versions read from manifests', [cfr.version, ff.version, pc.version].every((value) => typeof value === 'string' && value.length > 0), `${cfr.version}/${ff.version}/${pc.version}`)

  const cfrInvocation = buildInvocation(cfr, { jarPath: fabricJar, outputDir: path.join(workDir, 'x'), outputFormat: 'directory' })
  check('cfr invocation uses --outputdir', cfrInvocation.argv.includes('--outputdir'), cfrInvocation.argv.join(' '))
  check('cfr writes a directory', cfrInvocation.outputMode === 'directory')
  const ffInvocation = buildInvocation(ff, { jarPath: fabricJar, outputDir: path.join(workDir, 'y'), outputFormat: 'directory' })
  check('fernflower writes an archive', ffInvocation.outputMode === 'jar')
  const pcInvocation = buildInvocation(pc, { jarPath: fabricJar, outputDir: path.join(workDir, 'z'), outputFormat: 'directory' })
  check('procyon uses -o', pcInvocation.argv.includes('-o'), pcInvocation.argv.join(' '))

  let missingCode
  try {
    await resolveDecompiler({ requested: 'cfr', argumentPath: path.join(workDir, 'nope.jar'), config: {}, pluginRoot, cwd: workDir })
  } catch (error) {
    missingCode = error.code
  }
  check('explicit missing backend path is fatal', missingCode === 'E_DECOMPILER_MISSING', String(missingCode))

  // ------------------------------------------------------------------------
  process.stdout.write('\n[4] decompile with each backend\n')
  for (const [kind, dirName] of [['cfr', 'out-cfr'], ['fernflower', 'out-ff'], ['procyon', 'out-pc']]) {
    const outputDir = path.join(workDir, dirName)
    const report = await run({ mode: 'decompile', jarPath: fabricJar, outputDir, decompiler: kind, overwrite: true })
    check(`${kind} produced sources`, report.output.filesWritten > 0, String(report.output?.filesWritten))
    check(`${kind} wrote DemoMod.java`, await exists(path.join(outputDir, 'com', 'example', 'demo', 'DemoMod.java')))
    check(`${kind} reported in the report`, report.decompiler?.kind === kind, String(report.decompiler?.kind))
  }

  // ------------------------------------------------------------------------
  process.stdout.write('\n[5] task cache\n')
  const cacheOut = path.join(workDir, 'out-cache')
  const first = await run({ mode: 'decompile', jarPath: fabricJar, outputDir: cacheOut, overwrite: true })
  check('first run is a cache miss', first.cache.hit === false, JSON.stringify(first.cache))
  const second = await run({ mode: 'decompile', jarPath: fabricJar, outputDir: `${cacheOut}-2`, overwrite: true })
  check('second run is a cache hit', second.cache.hit === true, JSON.stringify(second.cache))
  check('cache hit is instant', second.output.durationMs === 0, String(second.output?.durationMs))
  check('cache hit restores files', second.output.filesWritten === first.output.filesWritten, `${first.output.filesWritten} vs ${second.output.filesWritten}`)
  const forced = await run({ mode: 'decompile', jarPath: fabricJar, outputDir: `${cacheOut}-3`, overwrite: true, force: true })
  check('force bypasses the cache', forced.cache.hit === false, JSON.stringify(forced.cache))
  const cacheKey = taskCacheKey({ sha256: 'a'.repeat(64), mode: 'decompile', decompiler: 'vineflower', outputFormat: 'directory' })
  check('cache key is stable', cacheKey === taskCacheKey({ sha256: 'a'.repeat(64), mode: 'decompile', decompiler: 'vineflower', outputFormat: 'directory' }))
  const pruned = await pruneTaskCache(cacheDir, { maxAgeDays: 3650 })
  check('cache prune keeps fresh entries', pruned.removed === 0, JSON.stringify(pruned))

  // ------------------------------------------------------------------------
  process.stdout.write('\n[6] source diff and preview\n')
  const diff = await diffSources(path.join(workDir, 'out-cfr'), path.join(workDir, 'out-ff'))
  check('diff compared the trees', diff.filesCompared >= 3, String(diff.filesCompared))
  check('diff finds changed files', diff.changed >= 1, JSON.stringify({ changed: diff.changed, added: diff.added }))
  const changedEntry = diff.entries.find((entry) => entry.status === 'changed')
  check('changed entry has hunk counts', changedEntry !== undefined && changedEntry.hunks >= 1, JSON.stringify(changedEntry))
  const htmlDiff = path.join(workDir, 'diff.html')
  const htmlReport = await diffSources(path.join(workDir, 'out-cfr'), path.join(workDir, 'out-ff'), { htmlPath: htmlDiff })
  check('diff HTML written', await exists(htmlDiff))
  check('diff HTML path reported', htmlReport.htmlPath === htmlDiff, String(htmlReport.htmlPath))

  check('java highlighter marks keywords', highlightJava('public class A { }').includes('class="k"'))
  check('highlighter leaves strings alone', highlightJava('String s = "public class";').includes('"public class"'))
  const preview = await buildPreview(
    [{ name: 'DemoMod.java', text: 'public class DemoMod {\n  // note\n  String s = "x";\n}\n' }],
    { title: 'demo', outputPath: path.join(workDir, 'preview.html') },
  )
  check('preview rendered', preview.files === 1 && (await exists(preview.htmlPath)))
  const previewHtml = await readFile(preview.htmlPath, 'utf8')
  check('preview is self-contained html', previewHtml.toLowerCase().startsWith('<!doctype html>') && previewHtml.includes('DemoMod'))
  let emptyPreviewCode
  try {
    await buildPreview([], { outputPath: path.join(workDir, 'empty.html') })
  } catch (error) {
    emptyPreviewCode = error.code
  }
  check('empty preview refused', emptyPreviewCode === 'E_PREVIEW_EMPTY', String(emptyPreviewCode))

  const toolPreview = await run({ mode: 'preview', jarPath: fabricJar, previewPath: path.join(workDir, 'out-cfr') })
  check('preview mode returns files', toolPreview.preview.files >= 3, String(toolPreview.preview?.files))

  // ------------------------------------------------------------------------
  process.stdout.write('\n[7] vanilla classpath discovery\n')
  const mcRoot = path.join(workDir, 'dotminecraft')
  const versionDir = path.join(mcRoot, 'versions', '1.20.1')
  await mkdir(versionDir, { recursive: true })
  await writeFile(path.join(versionDir, '1.20.1.jar'), Buffer.from('fake client jar'))
  const found = await findVanillaJars('1.20.1', { configDir: mcRoot })
  check('vanilla jar found under versions/', found.jars.length === 1, JSON.stringify(found.jars))
  check('vanilla search paths reported', found.searched.length > 0)
  const none = await findVanillaJars('1.20.1', { configDir: path.join(workDir, 'nope') })
  check('missing vanilla jar warns', none.warnings.length > 0, JSON.stringify(none.warnings))

  // ------------------------------------------------------------------------
  process.stdout.write('\n[8] batch queue\n')
  const batchRoot = path.join(workDir, 'batch')
  const jobs = [fabricJar, quiltJar].map((jarPath, index) => ({
    id: `job-${index}`,
    jarPath,
    outputDir: path.join(batchRoot, `jar-${index}`),
    status: 'pending',
  }))
  const seen = []
  const summary = await createBatch({
    jarPaths: [fabricJar, quiltJar],
    outputRoot: batchRoot,
    cwd: workDir,
    concurrency: 1,
    executor: async (job) => {
      seen.push(job.jarPath)
      await mkdir(job.outputDir, { recursive: true })
      await writeFile(path.join(job.outputDir, 'DemoMod.java'), 'class DemoMod {}')
      return { filesWritten: 1 }
    },
  })
  check('batch created', summary.total === jobs.length, String(summary.total))
  check('batch has a state file', await exists(summary.statePath))
  await new Promise((resolve) => setTimeout(resolve, 700))
  const state = await readBatch(summary.statePath)
  check('batch drained its queue', state.jobs.every((job) => job.status === 'done'), JSON.stringify(state.jobs.map((job) => job.status)))
  check('batch ran every jar once', seen.length === 2, String(seen.length))
  check('batch recorded files', state.jobs.every((job) => job.filesWritten === 1), JSON.stringify(state.jobs.map((job) => job.filesWritten)))

  const pauseRoot = path.join(workDir, 'batch-pause')
  const paused = await createBatch({
    jarPaths: [fabricJar, quiltJar],
    outputRoot: pauseRoot,
    cwd: workDir,
    concurrency: 1,
    executor: async (job) => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      return { filesWritten: 0 }
    },
  })
  const pauseSummary = await setBatchPaused(paused.id, true, { outputRoot: pauseRoot, cwd: workDir })
  check('batch can be paused', pauseSummary.paused === true, JSON.stringify(pauseSummary.paused))
  const cancelled = await cancelBatch(paused.id, { outputRoot: pauseRoot, cwd: workDir })
  check('batch can be cancelled', cancelled.cancelledAll === true, JSON.stringify(cancelled.cancelledAll))

  const toolBatch = await run({ mode: 'batch', jarPath: fabricJar, jobs: [fabricJar], outputDir: path.join(workDir, 'batch-tool') })
  check('batch mode returns a summary', toolBatch.batch !== undefined && toolBatch.batch.total === 1, JSON.stringify(toolBatch.batch?.total))
  await new Promise((resolve) => setTimeout(resolve, 1500))
  const toolStatus = await run({ mode: 'batch-status', batchId: toolBatch.batch.id })
  check('batch-status found the batch by id', toolStatus.batch?.id === toolBatch.batch.id, String(toolStatus.batch?.id))
  check('batch-status reports progress', toolStatus.batch.total === 1, JSON.stringify(toolStatus.batch))

  // ------------------------------------------------------------------------
  process.stdout.write('\n[9] compliance audit\n')
  const entries = await readAuditTail(auditLog, 50)
  check('audit log has entries', entries.length > 0, String(entries.length))
  check('audit entries are well formed', entries.every((entry) => typeof entry.mode === 'string' && entry.decision === 'allowed'), JSON.stringify(entries[0]))
  check('audit records the jar hash', entries.some((entry) => typeof entry.sha256 === 'string' && entry.sha256.length === 64))
  const auditTotals = await auditSummary(auditLog)
  check('audit summary counts allowed runs', auditTotals.allowed > 0 && auditTotals.denied === 0, JSON.stringify(auditTotals))
  check('audit summary reports the log path', auditTotals.path === auditLog, auditTotals.path)

  await rm(workDir, { recursive: true, force: true })

  process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exitCode = 1
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? `${error.stack ?? error.message}` : String(error)}\n`)
  process.exitCode = 1
})
