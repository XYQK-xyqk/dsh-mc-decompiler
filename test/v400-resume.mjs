/**
 * v4.1.0 — pipeline checkpoint / resume and SARIF export.
 *
 * Everything here is generated from plain strings in a temporary directory; no
 * third-party jar is opened.
 */

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined ? path.join(here, '..', 'lib') : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v400-resume-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const schema = await load('workspace/schema.js')
const run = await load('workspace/run.js')
const checkpoint = await load('core/checkpoint.js')
const version = await load('common/version.js')

let passed = 0
let failed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write('  ok   ' + name + '\n')
  } catch (error) {
    failed += 1
    process.stdout.write('  FAIL ' + name + ' — ' + (error && error.message ? error.message : String(error)) + '\n')
  }
}

async function expectCode(fn, code) {
  try {
    await fn()
    throw new Error('expected ' + code + ' but the call succeeded')
  } catch (error) {
    if (error && error.code !== code) throw new Error('expected ' + code + ', got ' + String(error && error.code) + ': ' + (error && error.message))
    return error
  }
}

async function write(relative, text) {
  const target = path.join(base, relative)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, text, 'utf8')
  return target
}

const codes = (report) => (report.findings ?? []).map((entry) => entry.code)
const has = (report, code) => codes(report).includes(code)
const stageEntry = (report, id) => (report.data?.stages ?? []).find((entry) => entry.stage === id)
const traceEntry = (report, id) => (report.data?.trace ?? []).find((entry) => entry.id === id)

/* ------------------------------------------------- [fixtures] */

const projectDir = path.join(base, 'proj')
await mkdir(projectDir, { recursive: true })
await write('proj/gradle.properties', 'minecraft_version=1.21.1\nmod_id=demo_proj\nloader_version=0.16.10\n')
await write('proj/build.gradle', "plugins {\n    id 'fabric-loom' version '1.9.2'\n}\n")
await write(
  'proj/src/main/resources/fabric.mod.json',
  JSON.stringify({ schemaVersion: 1, id: 'demo_proj', version: '1.0.0', depends: { minecraft: '>=1.21.1', fabricloader: '>=0.15.0' } }),
)
await write('proj/src/main/java/com/example/proj/Demo.java', 'package com.example.proj;\n\npublic class Demo {\n}\n')

const missingSource = path.join(base, 'decompiled-src')
const cleanedOut = path.join(base, 'cleaned')
const resumeWorkflow = {
  title: 'resume-demo',
  stages: [
    { id: 'perf', tool: 'forward', mode: 'perf-scan', needs: [] },
    { id: 'clean', tool: 'bridge', mode: 'cleanup', needs: ['perf'], onFailure: 'skip', args: { sourceDir: missingSource, outputDir: cleanedOut } },
    { id: 'recipe', tool: 'forward', mode: 'recipe-audit', needs: ['clean'] },
  ],
}

const ctx = { auditEnabled: true, forwardEnabled: true, deepEnabled: false, engineeringEnabled: true, bridgeEnabled: true, intentRoutingEnabled: true }

async function runWorkspaceRaw(raw, context = ctx) {
  const args = schema.parseWorkspaceArgs(raw, { cwd: base, enabled: true })
  return run.runWorkspace(args, context)
}

async function runPipelineRaw(raw, context = ctx) {
  return runWorkspaceRaw({ mode: 'pipeline', ...raw }, context)
}

const checkpointKey = 'wf-resume'

;(async () => {
  /* ------------------------------------------------- [1] schema */
  process.stdout.write('[1] pipeline checkpoint / SARIF arguments\n')
  await check('workspaceParameters exposes checkpoint, resume and sarifPath', () => {
    const props = schema.workspaceParameters.properties
    assert(props.checkpoint?.type === 'string', 'checkpoint schema missing')
    assert(props.resume?.type === 'boolean', 'resume schema missing')
    assert(props.sarifPath?.type === 'string', 'sarifPath schema missing')
  })
  await check('valid pipeline args carry checkpoint, resume and sarifPath', () => {
    const args = schema.parseWorkspaceArgs(
      { mode: 'pipeline', preset: 'migration-check', target: projectDir, checkpoint: '  my-key  ', resume: true, sarifPath: 'out/wf.sarif' },
      { cwd: base, enabled: true },
    )
    assert(args.checkpoint === 'my-key', 'checkpoint not trimmed')
    assert(args.resume === true, 'resume not parsed')
    assert(args.sarifPath === 'out/wf.sarif', 'sarifPath not parsed')
  })
  await check('resume=true without checkpoint is rejected', async () => {
    await expectCode(
      () => schema.parseWorkspaceArgs({ mode: 'pipeline', target: projectDir, resume: true }, { cwd: base, enabled: true }),
      'E_BAD_ARGUMENT',
    )
  })
  await check('checkpoint / resume / sarifPath are pipeline-only', async () => {
    await expectCode(
      () => schema.parseWorkspaceArgs({ mode: 'context', checkpoint: 'x' }, { cwd: base, enabled: true }),
      'E_BAD_ARGUMENT',
    )
    await expectCode(
      () => schema.parseWorkspaceArgs({ mode: 'workspace', action: 'show', sarifPath: 'x.sarif' }, { cwd: base, enabled: true }),
      'E_BAD_ARGUMENT',
    )
  })

  /* ------------------------------------------------- [2] first run */
  process.stdout.write('\n[2] a failed workflow saves stage results and trace\n')
  let first
  await check('first run: perf succeeds, cleanup fails on the missing source dir, downstream is skipped', async () => {
    first = await runPipelineRaw({ target: projectDir, workflow: resumeWorkflow, checkpoint: checkpointKey, write: true })
    assert(first.mode === 'pipeline' && first.ok === false, 'report should fail because a stage failed: ' + first.summary)
    assert(stageEntry(first, 'perf')?.ok === true, 'perf should succeed')
    assert(stageEntry(first, 'clean')?.ok === false, 'clean should fail while source dir is missing')
    assert(stageEntry(first, 'recipe')?.skipped === true, 'recipe should be blocked by onFailure=skip')
    assert(has(first, 'PIPELINE_STAGE_FAILED'), 'stage failure finding missing')
    assert(first.data?.checkpoint?.key === checkpointKey && first.data.checkpoint.saved === true, 'checkpoint info missing')
    assert(existsSync(checkpoint.checkpointPath(checkpointKey)), 'checkpoint file was not written')
  })
  await check('saved checkpoint records completed stages, results and the execution trace', async () => {
    const saved = await checkpoint.loadCheckpoint(checkpointKey)
    assert(saved !== undefined, 'checkpoint unreadable')
    assert(saved.mode === 'pipeline', 'mode should be pipeline')
    assert(saved.done.join(',') === 'perf', 'only perf should be done: ' + saved.done.join(','))
    assert(saved.total === 3, 'total should be 3')
    const payload = saved.payload
    assert(payload && payload.version === 1 && typeof payload.fingerprint === 'string', 'payload fingerprint missing')
    assert(payload.results?.perf?.ok === true && payload.results?.clean === undefined, 'payload should hold only successful stage results')
    assert(Array.isArray(payload.trace) && payload.trace.length === 3, 'payload trace should cover the three executed/decided stages')
    assert(payload.trace[1]?.status === 'failed' && payload.trace[2]?.status === 'skipped', 'saved trace statuses')
  })
  await check('checkpoint show understands a pipeline checkpoint', async () => {
    const show = await runWorkspaceRaw({ mode: 'checkpoint', action: 'show', key: checkpointKey })
    assert(has(show, 'CHECKPOINT_SHOWN'), 'CHECKPOINT_SHOWN missing')
    assert(show.data?.mode === 'pipeline' && show.data?.kind === 'pipeline', 'show data should identify a pipeline checkpoint')
    assert(show.data?.done === 1 && show.data?.remaining === 2, 'progress should be 1/3 with two open stages')
    assert(String(show.findings[0]?.suggestion).includes('mc_mod_workspace mode="pipeline"'), 'suggestion should tell how to resume a pipeline')
    assert(show.summary.includes('pipeline'), 'summary should name the mode')
  })
  await check('a failed stage leaves its blocked dependent open and still suggests resuming after the fix', () => {
    assert(first.data?.checkpoint?.completed === 1 && first.data?.checkpoint?.total === 3, 'only perf should be settled: ' + JSON.stringify(first.data?.checkpoint))
    assert(!(first.data.checkpoint.done ?? []).includes('recipe'), 'blocked downstream stage must stay open')
    assert(first.data.checkpoint.skippedByDesign === undefined, 'a blocked skip is not by design')
    assert(first.nextSteps.some((step) => step.includes('after fixing the failed stage(s)')), 'nextSteps: ' + first.nextSteps.join(' | '))
  })

  /* ------------------------------------------------- [3] resume */
  process.stdout.write('\n[3] resume continues after the failed stage\n')
  await write('decompiled-src/demo/A.java', 'package demo;\n\npublic class A {\n    public int value() { return 1; }\n}\n')
  let second
  await check('second run restores perf and runs cleanup + downstream', async () => {
    second = await runPipelineRaw({ target: projectDir, workflow: resumeWorkflow, checkpoint: checkpointKey, resume: true, write: true })
    assert(has(second, 'PIPELINE_CHECKPOINT_RESUMED'), 'resume finding missing: ' + codes(second).join(','))
    assert(stageEntry(second, 'perf')?.resumed === true, 'perf should be marked resumed')
    assert(stageEntry(second, 'perf')?.durationMs === 0, 'resumed stage should not claim run time')
    assert(traceEntry(second, 'perf')?.status === 'resumed', 'trace should say resumed')
    assert(stageEntry(second, 'clean')?.ok === true && stageEntry(second, 'clean')?.resumed !== true, 'clean should now run and succeed')
    assert(traceEntry(second, 'clean')?.status === 'ran', 'clean trace status')
    assert(stageEntry(second, 'recipe')?.ok === true, 'recipe should run after clean succeeds')
    assert(traceEntry(second, 'recipe')?.status === 'ran', 'recipe trace status')
    assert(second.summary.includes('1 resumed from checkpoint'), 'summary should mention resumed stage: ' + second.summary)
    assert(existsSync(cleanedOut), 'cleanup should have written its output directory')
    assert(second.data?.checkpoint?.resumed === 1 && second.data.checkpoint.completed === 3, 'checkpoint data should report completion')
  })
  await check('completed checkpoint lists all three stages and keeps createdAt', async () => {
    const saved = await checkpoint.loadCheckpoint(checkpointKey)
    const before = first.data?.checkpoint
    assert(saved !== undefined && saved.done.length === 3, 'all stages should be checkpointed: ' + String(saved?.done?.join(',')))
    assert(saved.done.includes('perf') && saved.done.includes('clean') && saved.done.includes('recipe'), 'done ids')
    assert(typeof saved.payload?.fingerprint === 'string' && saved.payload.fingerprint.length === 64, 'sha256 fingerprint expected')
    assert(before?.key === checkpointKey, 'first checkpoint info')
    assert(Array.isArray(saved.payload.trace) && saved.payload.trace.some((entry) => entry.status === 'resumed'), 'saved trace should include the resumed entry')
  })
  await check('a resumed run is not counted as a fresh failure and carries stage findings', async () => {
    assert(second.ok === true, 'all stages succeeded, report should be ok: ' + second.summary)
    assert(stageEntry(second, 'perf')?.findings !== undefined, 'stage findings count missing')
    assert(second.data?.checkpoint?.saved === true, 'checkpoint should be saved after the resumed run')
  })

  /* ------------------------------------------------- [4] guardrails */
  process.stdout.write('\n[4] checkpoint guardrails and workspace actions\n')
  await check('resuming with a different workflow is rejected without overwriting the checkpoint', async () => {
    const fingerprintBefore = (await checkpoint.loadCheckpoint(checkpointKey)).payload.fingerprint
    const changed = {
      title: 'different-workflow',
      stages: [
        { id: 'perf', tool: 'forward', mode: 'recipe-audit', needs: [] },
        { id: 'clean', tool: 'bridge', mode: 'cleanup', needs: ['perf'], args: { sourceDir: missingSource, outputDir: cleanedOut } },
        { id: 'recipe', tool: 'forward', mode: 'recipe-audit', needs: ['clean'] },
      ],
    }
    const mismatch = await runPipelineRaw({ target: projectDir, workflow: changed, checkpoint: checkpointKey, resume: true, write: true })
    assert(has(mismatch, 'PIPELINE_CHECKPOINT_MISMATCH'), 'mismatch finding missing: ' + codes(mismatch).join(','))
    assert(mismatch.summary === 'checkpoint not reusable', 'summary: ' + mismatch.summary)
    assert(mismatch.data === undefined, 'no run data on a rejected resume')
    const after = await checkpoint.loadCheckpoint(checkpointKey)
    assert(after.payload.fingerprint === fingerprintBefore && after.done.length === 3, 'existing checkpoint must stay untouched')
  })
  await check('resuming a missing key starts fresh with a warning', async () => {
    const fresh = await runPipelineRaw({
      target: projectDir,
      workflow: { title: 'fresh', stages: [{ id: 'perf', tool: 'forward', mode: 'perf-scan', needs: [] }] },
      checkpoint: 'fresh-key',
      resume: true,
      write: true,
    })
    assert(has(fresh, 'PIPELINE_CHECKPOINT_MISSING'), 'missing checkpoint warning expected: ' + codes(fresh).join(','))
    assert(stageEntry(fresh, 'perf')?.ok === true && stageEntry(fresh, 'perf')?.resumed !== true, 'stage should run from scratch')
    assert(fresh.summary.startsWith('custom: 1/1 stage(s) ran'), 'summary: ' + fresh.summary)
    const saved = await checkpoint.loadCheckpoint('fresh-key')
    assert(saved?.done.join(',') === 'perf', 'fresh checkpoint should be saved')
  })
  await check('checkpoint list, show and clear work for pipeline checkpoints', async () => {
    const list = await runWorkspaceRaw({ mode: 'checkpoint', action: 'list' })
    assert(has(list, 'CHECKPOINT_LISTED'), 'CHECKPOINT_LISTED missing')
    assert(list.data?.checkpoints.some((entry) => entry.key === checkpointKey && entry.mode === 'pipeline'), 'pipeline checkpoint missing from list')
    assert(list.nextSteps.some((step) => step.includes('Resume a pipeline')), 'list nextSteps should mention pipeline resume')
    const show = await runWorkspaceRaw({ mode: 'checkpoint', action: 'show', key: checkpointKey })
    assert(String(show.findings[0]?.suggestion).includes('All stages finished'), 'complete checkpoint should say so: ' + String(show.findings[0]?.suggestion))
    const cleared = await runWorkspaceRaw({ mode: 'checkpoint', action: 'clear', key: checkpointKey })
    assert(has(cleared, 'CHECKPOINT_CLEARED'), 'CHECKPOINT_CLEARED missing')
    assert((await checkpoint.loadCheckpoint(checkpointKey)) === undefined, 'checkpoint survived clear')
  })
  await check('dryRun leaves the checkpoint file unwritten', async () => {
    const report = await runPipelineRaw({
      target: projectDir,
      workflow: { title: 'dry', stages: [{ id: 'perf', tool: 'forward', mode: 'perf-scan', needs: [] }] },
      checkpoint: 'dry-key',
      write: false,
    })
    assert(report.data?.checkpoint?.dryRun === true && report.data.checkpoint.saved === false, 'checkpoint data should say dryRun')
    assert(report.notes.some((note) => note.includes('dryRun: checkpoint "dry-key" was not written')), 'dryRun note missing')
    assert(!existsSync(checkpoint.checkpointPath('dry-key')), 'dry-run wrote a checkpoint file')
  })

  /* ------------------------------------------------- [5] SARIF */
  process.stdout.write('\n[5] workflow findings exported as SARIF 2.1.0\n')
  const sarifFile = path.join(base, 'out', 'workflow.sarif')
  let withSarif
  await check('sarifPath writes a valid SARIF log built from the merged stage findings', async () => {
    withSarif = await runPipelineRaw({
      target: projectDir,
      workflow: { title: 'sarif-demo', stages: [{ id: 'perf', tool: 'forward', mode: 'perf-scan', needs: [] }] },
      sarifPath: sarifFile,
      write: true,
    })
    assert(has(withSarif, 'PIPELINE_SARIF_WRITTEN'), 'PIPELINE_SARIF_WRITTEN missing: ' + codes(withSarif).join(','))
    assert(existsSync(sarifFile), 'SARIF file not written')
    const log = JSON.parse(await readFile(sarifFile, 'utf8'))
    assert(typeof log.$schema === 'string' && log.$schema.includes('sarif'), 'SARIF $schema missing')
    assert(log.version === '2.1.0', 'SARIF version')
    const run0 = log.runs?.[0]
    assert(run0?.tool?.driver?.name === 'dsh-mc-decompiler', 'driver name: ' + String(run0?.tool?.driver?.name))
    assert(run0.tool.driver.version === version.PLUGIN_VERSION, 'driver version should follow PLUGIN_VERSION')
    assert(Array.isArray(run0.results) && run0.results.length > 0, 'SARIF should carry the merged stage findings')
    assert(Array.isArray(run0.tool.driver.rules) && run0.tool.driver.rules.length > 0, 'SARIF rules missing')
    assert(withSarif.data?.sarif?.written === true, 'data.sarif.written')
    assert(withSarif.data.sarif.results === run0.results.length && withSarif.data.sarif.rules === run0.tool.driver.rules.length, 'data.sarif counts should match the log')
    assert(withSarif.data.sarif.path === sarifFile, 'data.sarif.path')
    assert(withSarif.files.some((file) => file.path === sarifFile && file.action === 'created'), 'report.files should name the created SARIF log')
    assert(withSarif.summary.includes('SARIF → workflow.sarif'), 'summary should mention SARIF: ' + withSarif.summary)
    assert(!codes(withSarif).includes('PIPELINE_SARIF_WRITE_FAILED'), 'write should not fail')
  })
  await check('SARIF log is built before the export finding is added', async () => {
    const log = JSON.parse(await readFile(sarifFile, 'utf8'))
    const serialized = JSON.stringify(log)
    assert(!serialized.includes('PIPELINE_SARIF_WRITTEN'), 'the export finding must not leak into its own log')
    assert(serialized.includes('PERF_CLEAN') || serialized.includes('PIPELINE_STAGE'), 'expected a stage finding in the log')
  })
  await check('SARIF invocation carries the real status, counters and summary of a finished report', async () => {
    const log = JSON.parse(await readFile(sarifFile, 'utf8'))
    const run0 = log.runs?.[0]
    const inv = run0?.invocations?.[0]
    assert(inv?.executionSuccessful === withSarif.ok, 'executionSuccessful should match report.ok')
    assert(inv.properties.errors === withSarif.errors, `errors: log ${String(inv.properties.errors)} vs report ${String(withSarif.errors)}`)
    assert(inv.properties.warnings === withSarif.warnings, `warnings: log ${String(inv.properties.warnings)} vs report ${String(withSarif.warnings)}`)
    assert(inv.properties.infos === withSarif.infos - 1, `infos: log ${String(inv.properties.infos)} vs report ${String(withSarif.infos)} minus the export info`)
    assert(inv.properties.findings === withSarif.findings.length - 1, `findings: log ${String(inv.properties.findings)} vs report ${String(withSarif.findings.length)} minus the export info`)
    assert(run0.results.length === inv.properties.findings, 'results length should match the logged finding count')
    assert(inv.properties.findings > 0 && inv.properties.infos + inv.properties.warnings + inv.properties.errors > 0, 'the fixture report should carry non-zero counters')
    assert(typeof run0.properties.summary === 'string' && run0.properties.summary.length > 0, 'logged summary must not be empty')
    assert(withSarif.summary.startsWith(run0.properties.summary), 'logged summary should be the pre-export summary: ' + run0.properties.summary)
    assert(!run0.properties.summary.includes('SARIF'), 'export suffix must not be in the summary snapshot')
  })
  await check('SARIF for a failed workflow is not reported as a successful invocation', async () => {
    const failedSarifFile = path.join(base, 'out', 'failed.sarif')
    const failedReport = await runPipelineRaw({
      target: projectDir,
      workflow: {
        title: 'sarif-failed',
        stages: [
          { id: 'perf', tool: 'forward', mode: 'perf-scan', needs: [] },
          { id: 'clean', tool: 'bridge', mode: 'cleanup', needs: ['perf'], onFailure: 'skip', args: { sourceDir: path.join(base, 'never-created-src'), outputDir: path.join(base, 'cleaned-never') } },
        ],
      },
      sarifPath: failedSarifFile,
      write: true,
    })
    assert(failedReport.ok === false && failedReport.errors >= 1, 'cleanup failure should make the workflow fail: ' + failedReport.summary)
    assert(has(failedReport, 'PIPELINE_STAGE_FAILED'), 'stage failure finding missing')
    assert(existsSync(failedSarifFile), 'failed SARIF file not written')
    const log = JSON.parse(await readFile(failedSarifFile, 'utf8'))
    const run0 = log.runs?.[0]
    const inv = run0?.invocations?.[0]
    assert(inv?.executionSuccessful === false, 'a failed workflow must not be logged as executionSuccessful')
    assert(inv.properties.errors === failedReport.errors && inv.properties.errors >= 1, `errors: log ${String(inv.properties.errors)} vs report ${String(failedReport.errors)}`)
    assert(inv.properties.warnings === failedReport.warnings, `warnings: log ${String(inv.properties.warnings)} vs report ${String(failedReport.warnings)}`)
    assert(inv.properties.infos === failedReport.infos - 1, `infos: log ${String(inv.properties.infos)} vs report ${String(failedReport.infos)} minus the export info`)
    assert(inv.properties.findings === failedReport.findings.length - 1, `findings: log ${String(inv.properties.findings)} vs report ${String(failedReport.findings.length)} minus the export info`)
    assert(run0.results.length === inv.properties.findings, 'results length should match the logged finding count')
    assert(typeof run0.properties.summary === 'string' && run0.properties.summary.length > 0, 'logged summary must not be empty')
    assert(failedReport.summary.startsWith(run0.properties.summary), 'logged summary should be the pre-export summary: ' + run0.properties.summary)
    assert(!JSON.stringify(log).includes('PIPELINE_SARIF_WRITTEN'), 'the export finding must not leak into its own log')
  })
  await check('write:false is a SARIF dry run and writes no file', async () => {
    const dryFile = path.join(base, 'out', 'dry.sarif')
    const report = await runPipelineRaw({
      target: projectDir,
      workflow: { title: 'sarif-dry', stages: [{ id: 'perf', tool: 'forward', mode: 'perf-scan', needs: [] }] },
      sarifPath: dryFile,
      write: false,
    })
    assert(has(report, 'PIPELINE_SARIF_DRY_RUN'), 'PIPELINE_SARIF_DRY_RUN missing: ' + codes(report).join(','))
    assert(report.data?.sarif?.dryRun === true && report.data.sarif.written === false, 'data.sarif dry run flags')
    assert(typeof report.data.sarif.results === 'number' && report.data.sarif.results > 0, 'dry run should still count results')
    assert(report.summary.includes('SARIF dry run'), 'summary: ' + report.summary)
    assert(!existsSync(dryFile), 'dry run wrote a SARIF file')
  })
  await check('an unwritable sarifPath reports an error finding but keeps stage results', async () => {
    const report = await runPipelineRaw({
      target: projectDir,
      workflow: { title: 'sarif-bad', stages: [{ id: 'perf', tool: 'forward', mode: 'perf-scan', needs: [] }] },
      sarifPath: projectDir,
      write: true,
    })
    assert(has(report, 'PIPELINE_SARIF_WRITE_FAILED'), 'PIPELINE_SARIF_WRITE_FAILED missing: ' + codes(report).join(','))
    assert(report.data?.sarif?.written === false && typeof report.data.sarif.error === 'string', 'data.sarif should carry the error')
    assert(stageEntry(report, 'perf')?.ok === true, 'stage result must survive an export failure')
    assert(report.summary.includes('SARIF failed'), 'summary: ' + report.summary)
  })
  await check('routing/schema types stay DSH-compatible (no union type arrays)', async () => {
    const walk = (node, out) => {
      if (Array.isArray(node)) { for (const item of node) walk(item, out); return }
      if (node === null || typeof node !== 'object') return
      if (Array.isArray(node.type)) out.push(node.type.join('|'))
      for (const value of Object.values(node)) walk(value, out)
    }
    const found = []
    walk(schema.workspaceParameters, found)
    assert(found.length === 0, 'union type arrays found: ' + found.join(', '))
  })

  /* ------------------------------------------------- [6] config gates on resume */
  process.stdout.write('\n[6] resume respects the current configuration gates\n')
  const jarTarget = path.join(here, 'fixtures', 'demo-deep.jar')
  const deepWorkflow = {
    title: 'deep-gate',
    stages: [
      { id: 'strings', tool: 'audit', mode: 'strings', needs: [] },
      { id: 'taint', tool: 'audit', mode: 'taint-flow', needs: ['strings'], deep: true },
    ],
  }
  let deepFirst
  await check('first deep run on a jar checkpoints both audit stages', async () => {
    deepFirst = await runPipelineRaw(
      { target: jarTarget, iOwnTheRights: true, workflow: deepWorkflow, checkpoint: 'gate-deep', write: true },
      { ...ctx, deepEnabled: true },
    )
    assert(stageEntry(deepFirst, 'strings')?.ok === true && stageEntry(deepFirst, 'strings')?.skipped !== true, 'strings should run: ' + String(stageEntry(deepFirst, 'strings')?.summary))
    assert(stageEntry(deepFirst, 'taint')?.ok === true && stageEntry(deepFirst, 'taint')?.skipped !== true, 'taint-flow should run with deep enabled: ' + String(stageEntry(deepFirst, 'taint')?.summary ?? deepFirst.summary))
    assert(deepFirst.data?.checkpoint?.completed === 2, 'both stages should be checkpointed: ' + String(deepFirst.data?.checkpoint?.completed))
    const saved = await checkpoint.loadCheckpoint('gate-deep')
    assert(saved?.payload?.results?.strings !== undefined && saved.payload.results.taint !== undefined, 'both stage results should be saved')
    assert(deepFirst.findings.some((entry) => String(entry.message).startsWith('[taint]')), 'the deep stage should contribute findings before the gate is closed')
  })
  await check('resume with deep analysis disabled skips the deep stage instead of restoring cached findings', async () => {
    const report = await runPipelineRaw(
      { target: jarTarget, iOwnTheRights: true, workflow: deepWorkflow, checkpoint: 'gate-deep', resume: true, write: true },
      ctx,
    )
    assert(report.ok === true, 'workflow should be ok: ' + report.summary)
    const strings = stageEntry(report, 'strings')
    const taint = stageEntry(report, 'taint')
    assert(strings?.resumed === true, 'non-deep audit stage should still be restored')
    assert(taint?.skipped === true, 'deep stage should be skipped when deep analysis is disabled')
    assert(taint?.resumed !== true, 'deep stage must not come back as resumed')
    assert(taint?.skipTerminal === true, 'a gate skip should be terminal')
    assert(String(taint?.reason).includes('deep static analysis is disabled'), 'reason: ' + String(taint?.reason))
    assert(!report.findings.some((entry) => String(entry.message).startsWith('[taint]')), 'cached taint findings leaked into the report')
    assert(report.data?.checkpoint?.completed === 2 && report.data?.checkpoint?.total === 2, 'settled count: ' + JSON.stringify(report.data?.checkpoint))
    assert((report.data.checkpoint.skippedByDesign ?? []).includes('taint'), 'taint should be listed as skipped by design')
    assert(report.data.checkpoint.resumed === 1, 'only strings should be resumed: ' + String(report.data.checkpoint.resumed))
    assert(report.summary.includes('1 resumed from checkpoint'), 'summary: ' + report.summary)
    assert(!report.nextSteps.some((step) => step.includes('after fixing') || step.includes('resume=true')), 'gate skip should not ask to fix failed stages: ' + report.nextSteps.join(' | '))
    assert(report.nextSteps.some((step) => step.includes('All stages are checkpointed')), 'should suggest clearing the finished checkpoint')
    const saved = await checkpoint.loadCheckpoint('gate-deep')
    assert(saved?.done?.includes('strings') && saved?.done?.includes('taint'), 'done: ' + String(saved?.done))
    assert(saved?.payload?.results?.strings !== undefined, 'strings result should persist')
    assert(saved?.payload?.results?.taint === undefined, 'the deep result must be dropped from the restorable payload')
  })
  await check('resume with the audit module disabled restores no audit stage results', async () => {
    const report = await runPipelineRaw(
      { target: jarTarget, iOwnTheRights: true, workflow: deepWorkflow, checkpoint: 'gate-deep', resume: true, write: true },
      { ...ctx, auditEnabled: false },
    )
    for (const id of ['strings', 'taint']) {
      const entry = stageEntry(report, id)
      assert(entry?.skipped === true && entry?.resumed !== true, `${id} should be skipped, not restored`)
      assert(String(entry?.reason).includes('the audit module is disabled'), `${id} reason: ${String(entry?.reason)}`)
    }
    assert(!report.findings.some((entry) => /^\[(strings|taint)\]/.test(String(entry.message))), 'audit findings leaked while the audit module is disabled')
    assert(report.data?.checkpoint?.resumed === 0, 'no stage should be resumed: ' + String(report.data?.checkpoint?.resumed))
    assert(report.data?.checkpoint?.completed === 2 && report.data?.checkpoint?.total === 2, 'audit stages are settled by the gate: ' + JSON.stringify(report.data?.checkpoint))
    assert(report.ok === true, 'a workflow whose stages are all gated off has no errors: ' + report.summary)
    const saved = await checkpoint.loadCheckpoint('gate-deep')
    assert(saved !== undefined && saved.payload?.results?.strings === undefined && saved.payload?.results?.taint === undefined, 'cached audit results must not survive the disabled resume')
  })

  /* ------------------------------------------------- [7] intentional skips */
  process.stdout.write('\n[7] intentional skips settle the checkpoint\n')
  await check('a when:false skip counts as settled and does not ask to fix failed stages', async () => {
    const workflow = {
      title: 'skip-when',
      stages: [
        { id: 'perf', tool: 'forward', mode: 'perf-scan', needs: [] },
        { id: 'recipe', tool: 'forward', mode: 'recipe-audit', needs: ['perf'], when: 'false' },
      ],
    }
    const report = await runPipelineRaw({ target: projectDir, workflow, checkpoint: 'wf-skip-when', write: true })
    assert(report.ok === true && report.errors === 0, 'no error expected: ' + report.summary)
    const recipe = stageEntry(report, 'recipe')
    assert(recipe?.skipped === true && recipe?.skipTerminal === true, 'recipe should be terminally skipped')
    assert(String(recipe?.reason).includes('condition not met'), 'reason: ' + String(recipe?.reason))
    assert(stageEntry(report, 'perf')?.ok === true && stageEntry(report, 'perf')?.skipped !== true, 'perf should run')
    assert(report.data?.checkpoint?.completed === 2 && report.data?.checkpoint?.total === 2, 'the skip should count as settled: ' + JSON.stringify(report.data?.checkpoint))
    assert((report.data.checkpoint.skippedByDesign ?? []).includes('recipe'), 'skippedByDesign')
    assert(!report.nextSteps.some((step) => /after fixing the failed stage|resume=true/.test(step)), 'must not ask to resume after fixing: ' + report.nextSteps.join(' | '))
    assert(report.nextSteps.some((step) => step.includes('All stages are checkpointed')), 'should suggest clearing the finished checkpoint')
    assert(report.notes.some((note) => note.includes('skipped by design')), 'a note should explain the skip')
    const saved = await checkpoint.loadCheckpoint('wf-skip-when')
    assert(saved !== undefined && saved.done.includes('perf') && saved.done.includes('recipe'), 'done: ' + String(saved?.done))
    assert(saved.payload?.results?.perf?.ok === true && saved.payload?.results?.recipe === undefined, 'only the stage that ran should be restorable')
    assert(String(saved.note).includes('2/2 stage(s) resolved') && String(saved.note).includes('1 skipped by design'), 'note: ' + String(saved.note))
    const show = await runWorkspaceRaw({ mode: 'checkpoint', action: 'show', key: 'wf-skip-when' })
    assert(show.data?.done === 2 && show.data?.total === 2, 'progress should be 2/2')
    assert(show.data?.remaining === 0, 'remaining should be 0: ' + String(show.data?.remaining))
    assert(String(show.findings[0]?.suggestion).includes('All stages finished'), 'suggestion: ' + String(show.findings[0]?.suggestion))
  })
  await check('a config-gated stage counts as settled in the checkpoint', async () => {
    const report = await runPipelineRaw({ target: jarTarget, iOwnTheRights: true, workflow: deepWorkflow, checkpoint: 'wf-gate-single', write: true }, ctx)
    const taint = stageEntry(report, 'taint')
    assert(taint?.skipped === true && taint?.skipTerminal === true, 'taint should be terminally skipped')
    assert(report.data?.checkpoint?.completed === 2 && report.data?.checkpoint?.total === 2, 'both stages should be resolved: ' + JSON.stringify(report.data?.checkpoint))
    assert((report.data.checkpoint.skippedByDesign ?? []).includes('taint'), 'skippedByDesign should name taint')
    assert(!report.nextSteps.some((step) => /after fixing|resume=true/.test(step)), 'gated workflow should not ask for a resume: ' + report.nextSteps.join(' | '))
    assert(report.nextSteps.some((step) => step.includes('All stages are checkpointed')), 'should suggest clearing the finished checkpoint')
    const saved = await checkpoint.loadCheckpoint('wf-gate-single')
    assert(saved?.done?.includes('strings') && saved?.done?.includes('taint'), 'done: ' + String(saved?.done))
    const show = await runWorkspaceRaw({ mode: 'checkpoint', action: 'show', key: 'wf-gate-single' })
    assert(show.data?.remaining === 0, 'remaining should be 0: ' + String(show.data?.remaining))
    assert(String(show.findings[0]?.suggestion).includes('All stages finished'), 'suggestion: ' + String(show.findings[0]?.suggestion))
  })

  /* ------------------------------------------------- [8] resume re-checks gates */
  process.stdout.write('\n[8] resume re-evaluates conditions, blocks and aborts\n')
  await check('resume does not restore a stage whose when condition is now false', async () => {
    const workflow = {
      title: 'gate-when',
      stages: [
        { id: 'taint', tool: 'audit', mode: 'taint-flow', deep: true, needs: [] },
        { id: 'preflight', tool: 'decompiler', mode: 'preflight', needs: ['taint'], when: 'stages.taint.ok == true && stages.taint.skipped == false' },
      ],
    }
    const first = await runPipelineRaw({ target: jarTarget, iOwnTheRights: true, workflow, checkpoint: 'gate-when', write: true }, { ...ctx, deepEnabled: true })
    assert(stageEntry(first, 'taint')?.ok === true && stageEntry(first, 'taint')?.skipped !== true, 'taint should run first with deep enabled: ' + String(stageEntry(first, 'taint')?.summary))
    assert(stageEntry(first, 'preflight')?.ok === true && stageEntry(first, 'preflight')?.skipped !== true, 'preflight should run while taint is ok: ' + String(stageEntry(first, 'preflight')?.summary))
    const report = await runPipelineRaw({ target: jarTarget, iOwnTheRights: true, workflow, checkpoint: 'gate-when', resume: true, write: true }, ctx)
    const taint = stageEntry(report, 'taint')
    const preflight = stageEntry(report, 'preflight')
    assert(taint?.skipped === true && taint?.skipTerminal === true && taint?.resumed !== true, 'taint should be skipped by the deep gate')
    assert(preflight?.resumed !== true, 'preflight must not be restored while its when condition is false')
    assert(preflight?.skipped === true && preflight?.skipTerminal === true, 'preflight should be terminally skipped by its when condition: ' + String(preflight?.summary))
    assert(String(preflight?.reason).includes('condition not met'), 'preflight reason: ' + String(preflight?.reason))
    assert(report.data?.checkpoint?.resumed === 0, 'nothing should be resumed: ' + String(report.data?.checkpoint?.resumed))
    assert(report.data?.checkpoint?.completed === 2 && report.data?.checkpoint?.total === 2, 'both stages should be settled: ' + JSON.stringify(report.data?.checkpoint))
    const saved = await checkpoint.loadCheckpoint('gate-when')
    assert(saved?.payload?.results?.preflight === undefined, 'the stale preflight result should be dropped from the checkpoint')
  })
  await check('resume does not restore a dependent blocked by an upstream failure', async () => {
    const workflow = {
      title: 'resume-block',
      stages: [
        { id: 'risk', tool: 'audit', mode: 'risk-report', deep: true, needs: [], onFailure: 'skip' },
        { id: 'strings', tool: 'audit', mode: 'strings', needs: ['risk'] },
      ],
    }
    const first = await runPipelineRaw({ target: jarTarget, iOwnTheRights: true, workflow, checkpoint: 'resume-block', write: true }, ctx)
    assert(stageEntry(first, 'risk')?.skipped === true && stageEntry(first, 'risk')?.skipTerminal === true, 'risk should be gated off while deep analysis is disabled')
    assert(stageEntry(first, 'strings')?.ok === true && stageEntry(first, 'strings')?.skipped !== true, 'strings should run and be saved first: ' + String(stageEntry(first, 'strings')?.summary))
    const report = await runPipelineRaw({ target: jarTarget, iOwnTheRights: true, workflow, checkpoint: 'resume-block', resume: true, write: true }, { ...ctx, deepEnabled: true })
    assert(stageEntry(report, 'risk')?.ok === false && stageEntry(report, 'risk')?.resumed !== true, 'risk should run and fail once deep analysis is enabled: ' + String(stageEntry(report, 'risk')?.summary))
    const strings = stageEntry(report, 'strings')
    assert(strings?.skipped === true && strings?.resumed !== true, 'strings must not be restored while blocked upstream')
    assert(strings?.skipTerminal !== true, 'a blocked skip is not terminal')
    assert(String(strings?.reason).includes('upstream stage "risk" failed'), 'strings reason: ' + String(strings?.reason))
    assert(report.data?.checkpoint?.resumed === 0, 'nothing should be resumed: ' + String(report.data?.checkpoint?.resumed))
    const saved = await checkpoint.loadCheckpoint('resume-block')
    assert(saved?.payload?.results?.strings === undefined, 'blocked dependent result should be dropped from the checkpoint')
  })
  await check('resume does not restore a dependent after an upstream abort', async () => {
    const workflow = {
      title: 'resume-abort',
      stages: [
        { id: 'risk', tool: 'audit', mode: 'risk-report', deep: true, needs: [], onFailure: 'abort' },
        { id: 'strings', tool: 'audit', mode: 'strings', needs: ['risk'] },
      ],
    }
    const first = await runPipelineRaw({ target: jarTarget, iOwnTheRights: true, workflow, checkpoint: 'resume-abort', write: true }, ctx)
    assert(stageEntry(first, 'risk')?.skipped === true, 'risk should be gated off while deep analysis is disabled')
    assert(stageEntry(first, 'strings')?.ok === true && stageEntry(first, 'strings')?.skipped !== true, 'strings should run and be saved first: ' + String(stageEntry(first, 'strings')?.summary))
    const report = await runPipelineRaw({ target: jarTarget, iOwnTheRights: true, workflow, checkpoint: 'resume-abort', resume: true, write: true }, { ...ctx, deepEnabled: true })
    assert(stageEntry(report, 'risk')?.ok === false && stageEntry(report, 'risk')?.resumed !== true, 'risk should run and fail once deep analysis is enabled: ' + String(stageEntry(report, 'risk')?.summary))
    const strings = stageEntry(report, 'strings')
    assert(strings?.skipped === true && strings?.resumed !== true, 'strings must not be restored after an upstream abort')
    assert(strings?.skipTerminal !== true, 'an abort skip is not terminal')
    assert(String(strings?.reason).includes('aborted after stage "risk" failed'), 'strings reason: ' + String(strings?.reason))
    assert(report.data?.checkpoint?.resumed === 0, 'nothing should be resumed: ' + String(report.data?.checkpoint?.resumed))
    const saved = await checkpoint.loadCheckpoint('resume-abort')
    assert(saved?.payload?.results?.strings === undefined, 'aborted dependent result should be dropped from the checkpoint')
  })

  await rm(base, { recursive: true, force: true })
  process.stdout.write(`\nv4.1.0 resume + sarif: ${passed} passed, ${failed} failed\n`)
  process.exit(failed === 0 ? 0 : 1)
})().catch((error) => {
  process.stdout.write('v400-resume crashed: ' + (error && error.stack ? error.stack : String(error)) + '\n')
  process.exit(1)
})
