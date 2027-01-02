/**
 * v4.0.0 — intent routing, declarative DAG workflows, conditions and the
 * alias compatibility contract. Everything used here is written by this suite
 * from plain strings; no third-party jar is opened.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v400-features-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const conditions = await load('workspace/conditions.js')
const workflows = await load('workspace/workflows.js')
const intent = await load('registry/intent.js')
const schema = await load('workspace/schema.js')
const run = await load('workspace/run.js')
const configLib = await load('config.js')
const indexLib = await load('index.js')
const registry = await load('registry/modes.js')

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

function fabricJson(id, minecraft) {
  const json = { schemaVersion: 1, id, version: '1.0.0', depends: { minecraft, fabricloader: '>=0.15.0' } }
  return JSON.stringify(json)
}

const projectDir = path.join(base, 'proj')
await mkdir(projectDir, { recursive: true })
await write('proj/gradle.properties', 'minecraft_version=1.21.1\nmod_id=demo_proj\n')
await write('proj/build.gradle', "plugins {\n    id 'fabric-loom' version '1.7-SNAPSHOT'\n}\n")
await write('proj/src/main/resources/fabric.mod.json', fabricJson('demo_proj', '>=1.21.1'))
await write('proj/src/main/java/com/example/proj/Demo.java', 'package com.example.proj;\n\npublic class Demo {\n}\n')

const fixtureJar = path.join(here, 'fixtures', 'demo-fabric.jar')
if (!existsSync(fixtureJar)) throw new Error('fixture missing: test/fixtures/demo-fabric.jar (run npm run fixtures)')

const ctx = { auditEnabled: true, forwardEnabled: true, deepEnabled: false, engineeringEnabled: true, bridgeEnabled: true, intentRoutingEnabled: true }

async function runPipelineRaw(raw, context = ctx) {
  const args = schema.parseWorkspaceArgs({ mode: 'pipeline', write: false, ...raw }, { cwd: base, enabled: true })
  return run.runWorkspace(args, context)
}

(async () => {
  /* ------------------------------------------------- [1] conditions */
  process.stdout.write('[1] safe condition evaluator\n')
  const scope = { targetKind: 'workspace', probe: { modId: 'demo_proj', obfuscation: { score: 0.5 } }, stages: { a: { ok: true, skipped: false, findingCount: 2, data: { path: '/tmp/x' } }, b: { ok: false, skipped: true, findingCount: 0 } } }
  await check('comparison, boolean operators and parentheses', () => {
    assert(conditions.evaluateCondition('targetKind == "workspace"', scope) === true, 'equality')
    assert(conditions.evaluateCondition('targetKind != "jar" && probe.modId == "demo_proj"', scope) === true, '&&')
    assert(conditions.evaluateCondition('targetKind == "jar" || (stages.a.ok && stages.a.findingCount >= 2)', scope) === true, '|| and parentheses')
    assert(conditions.evaluateCondition('!(stages.b.ok) && stages.b.skipped == true', scope) === true, 'negation')
    assert(conditions.evaluateCondition('probe.obfuscation.score > 0.4 && probe.obfuscation.score <= 0.5', scope) === true, 'numeric')
    assert(conditions.evaluateCondition('stages.a.data.path == "/tmp/x"', scope) === true, 'string literal with slash')
  })
  await check('missing paths are falsy, not an error', () => {
    assert(conditions.evaluateCondition('stages.missing.ok', scope) === false, 'missing path falsy')
    assert(conditions.evaluateCondition('stages.missing.ok == null', scope) === true, 'missing equals null')
    assert(conditions.evaluateCondition('!stages.missing.data.x', scope) === true, 'negated missing')
  })
  await check('syntax errors are rejected as E_BAD_ARGUMENT', async () => {
    await expectCode(() => conditions.evaluateCondition('targetKind ==', scope), 'E_BAD_ARGUMENT')
    await expectCode(() => conditions.validateCondition('(a && b'), 'E_BAD_ARGUMENT')
    await expectCode(() => conditions.validateCondition('a = b'), 'E_BAD_ARGUMENT')
  })
  await check('the evaluator never executes JavaScript', async () => {
    await expectCode(() => conditions.evaluateCondition('process.exit(1)', scope), 'E_BAD_ARGUMENT')
    await expectCode(() => conditions.evaluateCondition('(function(){return true})()', scope), 'E_BAD_ARGUMENT')
    let evaluated
    try { evaluated = conditions.evaluateCondition('constructor.constructor == null', scope) } catch { evaluated = false }
    assert(evaluated === true, 'dotted property lookup only')
  })
  await check('validateCondition accepts a valid expression and returns nothing', () => {
    assert(conditions.validateCondition('probe.loader == "fabric" && stages.x.ok') === undefined, 'validate returns void')
  })

  /* ------------------------------------------------- [2] workflow normaliser */
  process.stdout.write('\n[2] declarative workflow normaliser\n')
  await check('defaults: id from mode, chained needs, continue policy, custom probe', () => {
    const def = workflows.normalizeWorkflowDefinition({ stages: [{ tool: 'forward', mode: 'recipe-audit' }, { tool: 'forward', mode: 'perf-scan' }] })
    assert(def.id === 'custom' && def.custom === true && def.probe === 'auto', 'custom identity')
    assert(def.stages.length === 2, 'stage count')
    assert(def.stages[0].id === 'recipe-audit' && def.stages[0].needs.length === 0, 'first stage independent')
    assert(def.stages[1].id === 'perf-scan' && def.stages[1].needs[0] === 'recipe-audit', 'second chains to previous')
    assert(def.stages[0].onFailure === 'continue', 'default policy')
    assert(def.requiresOwnership === false, 'forward-only workflow needs no consent')
    assert(def.accepts.join(',') === 'jar,workspace', 'default accepts')
  })
  await check('any decompiler or audit stage makes the workflow ownership-gated', () => {
    const viaAudit = workflows.normalizeWorkflowDefinition({ stages: [{ tool: 'audit', mode: 'strings' }] })
    const viaDecompiler = workflows.normalizeWorkflowDefinition({ stages: [{ tool: 'decompiler', mode: 'preflight' }] })
    const viaBridge = workflows.normalizeWorkflowDefinition({ stages: [{ tool: 'bridge', mode: 'search' }] })
    assert(viaAudit.requiresOwnership === true && viaDecompiler.requiresOwnership === true, 'jar layers gated')
    assert(viaBridge.requiresOwnership === false, 'bridge only is not gated')
  })
  await check('a JSON string is accepted', () => {
    const def = workflows.normalizeWorkflowDefinition(JSON.stringify({ title: 'mine', stages: [{ id: 'x', tool: 'forward', mode: 'recipe-audit', needs: [] }] }))
    assert(def.title === 'mine' && def.stages[0].id === 'x', 'parsed from string')
  })
  await check('unknown tool, unknown mode, duplicate id, unknown need, self need are rejected', async () => {
    await expectCode(() => workflows.normalizeWorkflowDefinition({ stages: [{ tool: 'nope', mode: 'x' }] }), 'E_BAD_ARGUMENT')
    await expectCode(() => workflows.normalizeWorkflowDefinition({ stages: [{ tool: 'forward', mode: 'does-not-exist' }] }), 'E_BAD_ARGUMENT')
    await expectCode(() => workflows.normalizeWorkflowDefinition({ stages: [{ id: 'a', tool: 'forward', mode: 'recipe-audit' }, { id: 'a', tool: 'forward', mode: 'perf-scan' }] }), 'E_BAD_ARGUMENT')
    await expectCode(() => workflows.normalizeWorkflowDefinition({ stages: [{ id: 'a', tool: 'forward', mode: 'recipe-audit', needs: ['ghost'] }] }), 'E_BAD_ARGUMENT')
    await expectCode(() => workflows.normalizeWorkflowDefinition({ stages: [{ id: 'a', tool: 'forward', mode: 'recipe-audit', needs: ['a'] }] }), 'E_BAD_ARGUMENT')
  })
  await check('cycles, bad policy, bad condition, bad targets, too many stages are rejected', async () => {
    await expectCode(() => workflows.normalizeWorkflowDefinition({ stages: [{ id: 'a', tool: 'forward', mode: 'recipe-audit', needs: ['b'] }, { id: 'b', tool: 'forward', mode: 'perf-scan', needs: ['a'] }] }), 'E_BAD_ARGUMENT')
    await expectCode(() => workflows.normalizeWorkflowDefinition({ stages: [{ tool: 'forward', mode: 'recipe-audit', onFailure: 'explode' }] }), 'E_BAD_ARGUMENT')
    await expectCode(() => workflows.normalizeWorkflowDefinition({ stages: [{ tool: 'forward', mode: 'recipe-audit', when: 'a ==' }] }), 'E_BAD_ARGUMENT')
    await expectCode(() => workflows.normalizeWorkflowDefinition({ stages: [{ tool: 'forward', mode: 'recipe-audit', targets: ['exe'] }] }), 'E_BAD_ARGUMENT')
    const many = Array.from({ length: 33 }, (_, i) => ({ id: 's' + i, tool: 'forward', mode: 'recipe-audit', needs: [] }))
    await expectCode(() => workflows.normalizeWorkflowDefinition({ stages: many }), 'E_BAD_ARGUMENT')
  })
  await check('bridge is a valid workflow tool backed by the bridge registry', () => {
    const def = workflows.normalizeWorkflowDefinition({ stages: [{ tool: 'bridge', mode: 'semantic-diff', args: { sourceDir: 'x' } }] })
    assert(def.stages[0].tool === 'bridge' && def.stages[0].mode === 'semantic-diff', 'bridge stage kept')
    assert(registry.MODE_BY_REF.has('mc_mod_bridge/semantic-diff'), 'registry has bridge mode')
  })

  /* ------------------------------------------------- [3] intent routing */
  process.stdout.write('\n[3] intent routing\n')
  await check('a licence question on a jar recommends the licence authority with jar preconditions', () => {
    const result = intent.routeIntent({ text: '帮我检查这个 jar 的许可证和版权风险', target: fixtureJar, cwd: base })
    assert(result.targetKind === 'jar', 'kind jar, got ' + result.targetKind)
    assert(result.recommended !== null && result.recommended.ref === 'mc_mod_audit/license-audit', 'recommended ' + String(result.recommended?.ref))
    assert(result.candidates.length <= 6 && result.candidates[0].score >= 0.6, 'bounded candidates with score')
    assert(result.missingPreconditions.some((text) => text.includes('iOwnTheRights')), 'ownership listed as a precondition')
    assert(result.candidates[0].suggestedArgs.iOwnTheRights === undefined, 'router never fabricates consent')
    assert(result.candidates[0].suggestedArgs.target === fixtureJar, 'suggested target')
  })
  await check('a crash sample routes to workspace/explain with the error text suggested', () => {
    const text = 'java.lang.NullPointerException: Cannot invoke "Foo.bar()" because "x" is null\n\tat com.example.Foo.baz(Foo.java:12)'
    const result = intent.routeIntent({ text, cwd: base })
    assert(result.intent === 'crash-triage', 'intent ' + result.intent)
    assert(result.recommended.ref === 'mc_mod_workspace/explain', 'recommended ' + result.recommended.ref)
    assert(result.recommended.suggestedArgs.error === text && result.recommended.suggestedArgs.mode === 'explain', 'suggested args')
    const refs = result.candidates.map((candidate) => candidate.ref)
    assert(refs.includes('mc_mod_toolkit/logs') && refs.includes('mc_mod_audit/locate'), 'secondary triage candidates present')
  })
  await check('a jar goal mentioning obfuscation suggests the security-audit preset', () => {
    const result = intent.routeIntent({ text: '这个 jar 混淆很重，做一次安全审计', target: fixtureJar, cwd: base })
    const pipeline = result.candidates.find((candidate) => candidate.ref === 'mc_mod_workspace/pipeline')
    assert(pipeline !== undefined, 'pipeline candidate present')
    assert(pipeline.suggestedArgs.preset === 'security-audit', 'preset ' + String(pipeline.suggestedArgs.preset))
    assert(pipeline.suggestedArgs.target === fixtureJar, 'target passed through')
  })
  await check('a project directory goal prefers workspace-layer modes and migration-check', () => {
    const result = intent.routeIntent({ text: '帮我看看能不能迁移到新版并检查依赖', target: projectDir, cwd: base })
    assert(result.targetKind === 'workspace', 'kind workspace')
    const pipeline = result.candidates.find((candidate) => candidate.ref === 'mc_mod_workspace/pipeline')
    assert(pipeline !== undefined && pipeline.suggestedArgs.preset === 'migration-check', 'migration preset')
    assert(result.candidates.some((candidate) => candidate.ref === 'mc_mod_forward/semantic-migrate'), 'migration candidate')
  })
  await check('an authoring goal resolves the canonical author tool name', () => {
    const result = intent.routeIntent({ text: '新建模组脚手架', cwd: base })
    assert(result.recommended.ref === 'author_mc_mod_code/scaffold', 'recommended ' + result.recommended.ref)
    assert(result.recommended.tool === 'author_mc_mod_code', 'canonical tool')
    assert(result.recommended.suggestedArgs.mode === 'scaffold', 'suggested mode')
  })
  await check('api-compat suggestion lists compareTarget as missing and never fills it', () => {
    const result = intent.routeIntent({ text: '检查 api 兼容和破坏性变更', target: projectDir, cwd: base })
    const compat = result.candidates.find((candidate) => candidate.ref === 'mc_mod_forward/api-compat')
    assert(compat !== undefined, 'api-compat candidate')
    assert(compat.missingPreconditions.some((entry) => entry.includes('compareTarget')), 'compareTarget precondition')
    assert(compat.suggestedArgs.compareTarget === undefined && compat.suggestedArgs.root === projectDir, 'suggested args')
  })
  await check('no keyword and no target falls back to common entry points', () => {
    const result = intent.routeIntent({ cwd: base })
    assert(result.intent === 'general', 'intent ' + result.intent)
    assert(result.targetKind === 'unknown' && result.target === null, 'unknown target')
    assert(result.candidates.length === 3 && result.recommended.ref === 'mc_mod_workspace/explain', 'fallbacks')
  })
  await check('a jar path written in the text is lifted out as the target', () => {
    const result = intent.routeIntent({ text: `请反编译 ${fixtureJar} 看看结构`, cwd: base })
    assert(result.targetKind === 'jar', 'kind jar')
    assert(result.target === fixtureJar, 'target lifted: ' + String(result.target))
    assert(result.recommended.ref.startsWith('decompile_mc_mod_jar/'), 'decompile family first: ' + result.recommended.ref)
  })

  /* ------------------------------------------------- [4] workspace action=route */
  process.stdout.write('\n[4] workspace action="route"\n')
  await check('route is a workspace action and runs without touching a workspace', async () => {
    const report = await run.runWorkspace(schema.parseWorkspaceArgs({ mode: 'workspace', action: 'route', text: '检查许可证和版权', target: fixtureJar }, { cwd: base, enabled: true }), ctx)
    assert(report.ok === true && report.mode === 'workspace', 'ok')
    assert(report.data.recommended.ref === 'mc_mod_audit/license-audit', 'recommended ' + String(report.data.recommended?.ref))
    assert(Array.isArray(report.data.candidates) && report.data.candidates.length > 0, 'candidates present')
    assert(report.data.workspaces === undefined && report.data.active === undefined, 'does not require/read a workspace record')
    assert(has(report, 'INTENT_ROUTED'), 'INTENT_ROUTED finding')
  })
  await check('route with neither text nor target is rejected at parse time', async () => {
    await expectCode(() => schema.parseWorkspaceArgs({ mode: 'workspace', action: 'route' }, { cwd: base, enabled: true }), 'E_BAD_ARGUMENT')
  })
  await check('route respects enableIntentRouting=false', async () => {
    const args = schema.parseWorkspaceArgs({ mode: 'workspace', action: 'route', text: '检查许可证' }, { cwd: base, enabled: true })
    await expectCode(() => run.runWorkspace(args, { ...ctx, intentRoutingEnabled: false }), 'E_INTENT_ROUTING_DISABLED')
  })

  /* ------------------------------------------------- [5] custom DAG execution */
  process.stdout.write('\n[5] declarative pipeline workflows\n')
  await check('stages run in dependency order while results stay in declaration order', async () => {
    const report = await runPipelineRaw({
      target: projectDir,
      workflow: {
        title: 'ordered',
        stages: [
          { id: 'second', tool: 'forward', mode: 'recipe-audit', needs: ['first'] },
          { id: 'withInput', tool: 'forward', mode: 'recipe-audit', needs: ['second'], inputs: { modId: '$probe.modId' } },
          { id: 'never', tool: 'forward', mode: 'dependency-check', needs: ['first'], when: 'targetKind == "jar"' },
          { id: 'first', tool: 'forward', mode: 'perf-scan', needs: [], when: 'targetKind == "workspace" && probe.modId == "demo_proj"' },
        ],
      },
    })
    assert(report.ok === true && report.mode === 'pipeline', 'report ok')
    assert(report.data.workflow.custom === true && report.data.workflow.id === 'custom', 'custom workflow')
    assert(report.data.probe.kind === 'workspace' && report.data.probe.modId === 'demo_proj', 'auto probe ran')
    const order = report.data.trace.map((entry) => entry.id)
    assert(order.indexOf('first') < order.indexOf('second') && order.indexOf('second') < order.indexOf('withInput'), 'topological order: ' + order.join(' → '))
    assert(order.indexOf('first') < order.indexOf('never'), 'dependency precedes dependent')
    const declaration = report.data.stages.map((entry) => entry.stage)
    assert(declaration.join(',') === 'second,withInput,never,first', 'declaration order: ' + declaration.join(','))
    assert(stageEntry(report, 'first').skipped !== true && stageEntry(report, 'first').ok === true, 'first ran ok: ' + JSON.stringify(stageEntry(report, 'first')))
    assert(stageEntry(report, 'second').skipped !== true, 'second ran')
    assert(stageEntry(report, 'withInput').skipped !== true, 'resolved input stage ran, got ' + JSON.stringify(stageEntry(report, 'withInput')))
    const never = stageEntry(report, 'never')
    assert(never.skipped === true && never.reason === 'condition not met: targetKind == "jar"', 'never skipped: ' + JSON.stringify(never))
    assert(traceEntry(report, 'never').status === 'skipped', 'trace skipped')
    assert(traceEntry(report, 'never').needs.join(',') === 'first', 'trace needs')
    assert(report.data.tables.some((table) => table.title === 'Execution trace'), 'trace table present')
    assert(report.findings.every((entry) => /^\[[^\]]+\] /.test(entry.message)), 'every merged finding carries a [stage] prefix')
  })
  await check('an unresolved input skips its stage with a warning instead of running it', async () => {
    const report = await runPipelineRaw({
      target: projectDir,
      workflow: { stages: [{ id: 'needsData', tool: 'forward', mode: 'recipe-audit', needs: [], inputs: { vanillaIdsPath: '$stages.missing.data.path' } }] },
    })
    const entry = stageEntry(report, 'needsData')
    assert(entry.skipped === true && entry.reason.includes('unresolved input(s): vanillaIdsPath'), 'skipped reason: ' + JSON.stringify(entry))
    assert(has(report, 'PIPELINE_INPUT_UNAVAILABLE'), 'PIPELINE_INPUT_UNAVAILABLE finding')
    const unavailable = report.findings.find((entry) => entry.code === 'PIPELINE_INPUT_UNAVAILABLE')
    assert(unavailable.message.startsWith('[needsData] '), 'stage finding is prefixed with the stage id: ' + unavailable.message)
    assert(report.data.trace[0].status === 'skipped', 'trace skipped')
  })

  const failing = (onFailure, extraStages = []) => ({
    stages: [
      { id: 'bad', tool: 'forward', mode: 'api-compat', needs: [], onFailure },
      { id: 'after', tool: 'forward', mode: 'recipe-audit', needs: ['bad'] },
      ...extraStages,
    ],
  })
  await check('default onFailure=continue: the failing stage is reported and dependents still run', async () => {
    const report = await runPipelineRaw({ target: projectDir, workflow: failing('continue') })
    assert(stageEntry(report, 'bad').ok === false && stageEntry(report, 'bad').skipped !== true, 'bad failed')
    assert(stageEntry(report, 'after').skipped !== true, 'after ran')
    assert(traceEntry(report, 'bad').status === 'failed', 'trace failed')
    assert(report.summary.includes('1 with issues'), 'summary: ' + report.summary)
  })
  await check('onFailure=abort: later stages are skipped and the trace says why', async () => {
    const report = await runPipelineRaw({ target: projectDir, workflow: failing('abort', [{ id: 'ind', tool: 'forward', mode: 'perf-scan', needs: [] }]) })
    const after = stageEntry(report, 'after')
    assert(after.skipped === true && after.reason === 'aborted after stage "bad" failed (onFailure: "abort")', 'after reason: ' + JSON.stringify(after))
    assert(stageEntry(report, 'bad').ok === false && stageEntry(report, 'bad').skipped !== true, 'bad failed')
    assert(traceEntry(report, 'bad').status === 'failed', 'bad trace failed')
    assert(report.data.trace.filter((entry) => entry.status === 'skipped').length >= 1, 'some skipped')
  })
  await check('onFailure=skip: dependents are skipped, independent stages still run', async () => {
    const report = await runPipelineRaw({ target: projectDir, workflow: failing('skip', [{ id: 'ind', tool: 'forward', mode: 'perf-scan', needs: [] }]) })
    const after = stageEntry(report, 'after')
    assert(after.skipped === true && after.reason.includes('upstream stage "bad" failed'), 'after reason: ' + JSON.stringify(after))
    const ind = stageEntry(report, 'ind')
    assert(ind.skipped !== true, 'independent stage ran: ' + JSON.stringify(ind))
    assert(report.data.trace.map((entry) => entry.id).includes('ind'), 'ind in trace')
  })
  await check('onFailure=degrade: the stage is marked degraded and dependents continue', async () => {
    const report = await runPipelineRaw({ target: projectDir, workflow: failing('degrade') })
    const bad = stageEntry(report, 'bad')
    assert(bad.ok === false && bad.degraded === true, 'bad degraded: ' + JSON.stringify(bad))
    assert(traceEntry(report, 'bad').status === 'degraded', 'trace degraded')
    assert(has(report, 'PIPELINE_STAGE_DEGRADED'), 'degraded finding')
    assert(stageEntry(report, 'after').skipped !== true, 'after continues')
  })
  await check('a jar workflow requires ownership and never fabricates consent', async () => {
    const workflow = { stages: [{ id: 'pre', tool: 'decompiler', mode: 'preflight', needs: [] }] }
    const refused = await runPipelineRaw({ target: fixtureJar, workflow })
    assert(refused.summary === 'ownership not confirmed' && has(refused, 'E_OWNERSHIP_NOT_CONFIRMED'), 'refused: ' + refused.summary)
    assert(refused.data === undefined, 'no data on refusal')
    const allowed = await runPipelineRaw({ target: fixtureJar, iOwnTheRights: true, workflow })
    assert(allowed.summary.startsWith('custom: 1/1 stage(s) ran'), 'allowed summary: ' + allowed.summary)
    assert(allowed.data.probe.kind === 'jar' && allowed.data.probe.target === fixtureJar, 'probe jar')
    assert(stageEntry(allowed, 'pre').ok === true, 'preflight ran ok')
  })
  await check('a workflow JSON string works through the parser', async () => {
    const report = await runPipelineRaw({ target: projectDir, workflow: JSON.stringify({ stages: [{ id: 'only', tool: 'forward', mode: 'recipe-audit', needs: [] }] }) })
    assert(report.summary.startsWith('custom: 1/1 stage(s) ran'), 'summary: ' + report.summary)
    assert(stageEntry(report, 'only').skipped !== true, 'stage ran')
  })
  await check('custom workflow target is required at parse time', async () => {
    await expectCode(() => schema.parseWorkspaceArgs({ mode: 'pipeline', workflow: { stages: [{ tool: 'forward', mode: 'recipe-audit' }] } }, { cwd: base, enabled: true }), 'E_BAD_ARGUMENT')
  })
  await check('the foreground tail is gone: old ordered presets still use the same summary shape', async () => {
    const report = await runPipelineRaw({ target: projectDir, preset: 'migration-check' })
    assert(report.summary.startsWith('migration-check: 4/4 stage(s) ran'), 'legacy auto preset summary: ' + report.summary)
    assert(report.data.workflow.id === 'migration-check' && report.data.workflow.custom === false, 'built-in flag')
  })

  /* ------------------------------------------------- [6] config switch + prompt */
  process.stdout.write('\n[6] config switch and system prompt injection\n')
  await check('enableIntentRouting defaults to true and false disables the guide', () => {
    assert(configLib.normalizeConfig({}).enableIntentRouting === true, 'default true')
    assert(configLib.normalizeConfig({ enableIntentRouting: false }).enableIntentRouting === false, 'explicit false')
  })
  await check('apply injects the routing guide at order 122 only when enabled', () => {
    const capture = (raw) => {
      const sections = []
      const tools = []
      const fake = {
        tools: { register: (tool) => { tools.push(tool); return () => {} } },
        effect: (fn) => fn(),
        get: (name) => (name === 'systemPrompt' ? { section: (section) => { sections.push(section); return () => {} } } : undefined),
      }
      indexLib.apply(fake, raw)
      return { sections, tools }
    }
    const on = capture({})
    const guide = on.sections.find((section) => section.name === 'tool:v4-intent-routing')
    assert(guide !== undefined && guide.order === 122, 'guide section present')
    assert(guide.text.includes('action="route"') && guide.text.includes('workflow') && guide.text.includes('redirectedFrom'), 'guide content')
    assert(on.tools.length === 7, '7 tools registered')
    const off = capture({ enableIntentRouting: false })
    assert(!off.sections.some((section) => section.name === 'tool:v4-intent-routing'), 'guide absent when disabled')
    assert(off.tools.length === 7, 'tools still registered')
  })

  /* ------------------------------------------------- [7] v5 contract: removed aliases rejected */
  process.stdout.write('\n[7] v5 contract: canonical write only; removed aliases are rejected\n')
  await check('canonical write parses and removed workspace aliases fail with E_BAD_ARGUMENT', () => {
    const args = schema.parseWorkspaceArgs({ mode: 'pipeline', preset: 'release-full', root: projectDir, write: true }, { cwd: base, enabled: true })
    assert(args.dryRun === false && args.notes.length === 0, 'write: true should be a real write with no notes')
    const dry = schema.parseWorkspaceArgs({ mode: 'pipeline', preset: 'release-full', root: projectDir, write: false }, { cwd: base, enabled: true })
    assert(dry.dryRun === true, 'write: false should be the dry-run form')
    for (const [key, value] of [['apply', false], ['dryRun', true]]) {
      let code
      try {
        schema.parseWorkspaceArgs({ mode: 'pipeline', preset: 'release-full', root: projectDir, [key]: value }, { cwd: base, enabled: true })
      } catch (error) {
        code = error && error.code
      }
      assert(code === 'E_BAD_ARGUMENT', key + ' alias should be rejected, got ' + String(code))
    }
  })
  await check('coerce no longer exports the deprecated alias mechanism', async () => {
    const coerce = await load('common/coerce.js')
    assert(coerce.DEPRECATED_ALIAS_DESCRIPTION === undefined, 'DEPRECATED_ALIAS_DESCRIPTION must be gone')
    assert(coerce.deprecationNotes === undefined && coerce.notesForRawArgs === undefined, 'deprecation note helpers must be gone')
  })

  await rm(base, { recursive: true, force: true })
  process.stdout.write(`\nv4.0.0 features: ${passed} passed, ${failed} failed\n`)
  process.exit(failed === 0 ? 0 : 1)
})().catch(async (error) => {
  process.stdout.write('\nFATAL ' + (error && error.stack ? error.stack : String(error)) + '\n')
  process.exit(1)
})
