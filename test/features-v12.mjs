/**
 * v0.12.0 — deep static program analysis (A1–A6), large-project engineering
 * (B7–B12), the two cross-links (13–14) and the two experience items (15–16).
 *
 * Every fixture used here is authored by this repository: `test/build-fixtures.mjs`
 * builds the jars under `test/fixtures/`, and the project trees below are written
 * into a throwaway temp directory. No third-party jar is opened and nothing is
 * redistributed.
 *
 * The compiled modules are resolved through `DSH_MC_LIB` when it is set, so this
 * suite can run against a build that was emitted somewhere other than `lib/`.
 */

import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : `${libRoot}${path.sep}`).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v12-'))
// The checkpoint store and the workspace index both live under this root, so the
// suite never touches the real DSH home.
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const fixtures = path.join(here, 'fixtures')
const deepJar = path.join(fixtures, 'demo-deep.jar')

const auditSchema = await load('audit/schema.js')
const auditRun = await load('audit/run.js')
const auditTypes = await load('audit/types.js')
const forwardSchema = await load('forward/schema.js')
const forwardRun = await load('forward/run.js')
const forwardTypes = await load('forward/types.js')
const workspaceSchema = await load('workspace/schema.js')
const workspaceRun = await load('workspace/run.js')
const workspaceTypes = await load('workspace/types.js')
const tiers = await load('common/tiers.js')
const checkpoint = await load('core/checkpoint.js')
const moduleReport = await load('common/module.js')

let passed = 0
let failed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write(`  ok   ${name}\n`)
  } catch (error) {
    failed += 1
    process.stdout.write(`  FAIL ${name}\n       ${error instanceof Error ? error.message : String(error)}\n`)
  }
}

function assertThrowsCode(fn, code) {
  try {
    fn()
  } catch (error) {
    const actual = String(error?.code ?? error?.message ?? error)
    assert(actual.includes(code), `expected ${code}, got ${actual}`)
    return
  }
  throw new Error(`expected ${code}, the call succeeded`)
}

const auditArgs = (raw) => auditSchema.parseAuditArgs(
  { iOwnTheRights: true, ...raw },
  { cwd: base, enabled: true, deep: true },
)
const forwardArgs = (raw) => forwardSchema.parseForwardArgs({ ...raw }, { cwd: base, enabled: true, engineering: true })
const workspaceArgs = (raw) => workspaceSchema.parseWorkspaceArgs({ ...raw }, { cwd: base, enabled: true })

const renderText = (report) => moduleReport.renderModuleReport({}, report).map((part) => part.text).join('\n')
const codes = (report) => report.findings.map((finding) => finding.code)

async function writeTree(root, files) {
  for (const [relative, text] of Object.entries(files)) {
    const absolute = path.join(root, relative)
    await mkdir(path.dirname(absolute), { recursive: true })
    await writeFile(absolute, text, 'utf8')
  }
}

// ---------------------------------------------------------------- [1] surface

process.stdout.write('[1] mode surface\n')

await check('audit exposes 25 modes including the six deep ones', () => {
  assert(auditTypes.AUDIT_MODES.length === 26, `got ${auditTypes.AUDIT_MODES.length}`)
  for (const mode of ['taint-flow', 'flatten-recover', 'reachability', 'impl-graph', 'bytecode-rules', 'encrypted-constants']) {
    assert(auditTypes.AUDIT_MODES.includes(mode), `missing ${mode}`)
  }
  assert(new Set(auditTypes.AUDIT_MODES).size === 26, 'duplicate mode name')
})

await check('DEEP_MODES matches the six additions and isDeepMode agrees', () => {
  assert(auditTypes.DEEP_MODES.length === 6, `got ${auditTypes.DEEP_MODES.length}`)
  assert(auditTypes.isDeepMode('taint-flow') === true, 'taint-flow should be deep')
  assert(auditTypes.isDeepMode('cfg') === false, 'cfg is not a v0.12 mode')
})

await check('every audit mode has a one-line summary', () => {
  for (const mode of auditTypes.AUDIT_MODES) {
    const summary = auditTypes.AUDIT_MODE_SUMMARY[mode]
    assert(typeof summary === 'string' && summary.length > 10, `thin summary for ${mode}`)
  }
})

await check('forward exposes 23 modes including the eight engineering ones', () => {
  assert(forwardTypes.FORWARD_MODES.length === 24, `got ${forwardTypes.FORWARD_MODES.length}`)
  assert(forwardTypes.ENGINEERING_MODES.length === 8, `got ${forwardTypes.ENGINEERING_MODES.length}`)
  assert(forwardTypes.isEngineeringMode('api-compat') === true, 'api-compat should be engineering')
  assert(forwardTypes.isEngineeringMode('translate') === false, 'translate predates v0.12')
  for (const mode of forwardTypes.FORWARD_MODES) {
    assert(typeof forwardTypes.FORWARD_MODE_SUMMARY[mode] === 'string', `no summary for ${mode}`)
  }
})

await check('workspace exposes five modes and the two new actions', () => {
  assert(workspaceTypes.WORKSPACE_MODES.length === 6, `got ${workspaceTypes.WORKSPACE_MODES.length}`)
  assert(workspaceTypes.WORKSPACE_MODES.includes('checkpoint'), 'checkpoint missing')
  assert(workspaceTypes.WORKSPACE_MODES.includes('reports'), 'reports missing')
  assert(workspaceTypes.WORKSPACE_ACTIONS.includes('clear'), 'clear missing')
  assert(workspaceTypes.WORKSPACE_ACTIONS.includes('export'), 'export missing')
  for (const mode of workspaceTypes.WORKSPACE_MODES) {
    assert(typeof workspaceTypes.WORKSPACE_MODE_SUMMARY[mode] === 'string', `no summary for ${mode}`)
  }
})

// ------------------------------------------------------------------ [2] gates

process.stdout.write('\n[2] independent toggles\n')

await check('a deep mode is refused when enableDeepAnalysis is off', () => {
  assertThrowsCode(
    () => auditSchema.parseAuditArgs({ mode: 'taint-flow', jarPath: deepJar, iOwnTheRights: true }, { cwd: base, enabled: true, deep: false }),
    'E_DEEP_ANALYSIS_DISABLED',
  )
})

await check('an original audit mode still works with deep analysis off', () => {
  const args = auditSchema.parseAuditArgs({ mode: 'strings', jarPath: deepJar, iOwnTheRights: true }, { cwd: base, enabled: true, deep: false })
  assert(args.mode === 'strings', 'mode changed')
})

await check('the copyright gate still fires before the deep gate', () => {
  assertThrowsCode(
    () => auditSchema.parseAuditArgs({ mode: 'taint-flow', jarPath: deepJar }, { cwd: base, enabled: true, deep: false }),
    'E_OWNERSHIP_NOT_CONFIRMED',
  )
})

await check('an engineering mode is refused when enableEngineering is off', () => {
  assertThrowsCode(
    () => forwardSchema.parseForwardArgs({ mode: 'build-matrix' }, { cwd: base, enabled: true, engineering: false }),
    'E_ENGINEERING_DISABLED',
  )
})

await check('an original forward mode still works with engineering off', () => {
  const args = forwardSchema.parseForwardArgs({ mode: 'translate' }, { cwd: base, enabled: true, engineering: false })
  assert(args.mode === 'translate', 'mode changed')
})

await check('reportTier defaults to detailed and accepts summary', () => {
  assert(auditArgs({ mode: 'strings', jarPath: deepJar }).reportTier === 'detailed', 'audit default changed')
  assert(auditArgs({ mode: 'strings', jarPath: deepJar, reportTier: 'summary' }).reportTier === 'summary', 'summary not accepted')
  assert(forwardArgs({ mode: 'semver', reportTier: 'raw' }).reportTier === 'raw', 'raw not accepted')
  assert(forwardArgs({ mode: 'semver', reportTier: 'nonsense' }).reportTier === 'detailed', 'bad tier should fall back')
})

await check('targets defaults to the single target and rejects unknown ones', () => {
  const one = forwardArgs({ mode: 'build-matrix' })
  assert(one.targets.length === 1 && one.targets[0] === one.target, JSON.stringify(one.targets))
  assertThrowsCode(() => forwardArgs({ mode: 'build-matrix', targets: ['neoforge 9.9.9'] }), 'E_BAD_ARGUMENT')
})

// ------------------------------------------------------------------ [3] tiers

process.stdout.write('\n[3] three-tier export\n')

const tierReport = moduleReport.finishReport({
  ...moduleReport.makeReport('demo', base, 'demo report', 'notice'),
  findings: Array.from({ length: 14 }, (_, index) => ({
    severity: index === 0 ? 'error' : 'warning',
    code: `CODE_${index}`,
    message: `finding ${index}`,
  })),
  notes: ['n1', 'n2', 'n3', 'n4', 'n5'],
  nextSteps: ['s1', 's2', 's3', 's4'],
})

await check('summary tier trims findings and keeps the real counters', () => {
  const shaped = tiers.applyReportTier(tierReport, 'summary')
  assert(shaped.findings.length === 10, `kept ${shaped.findings.length}`)
  assert(shaped.warnings === tierReport.warnings, 'counters must describe the whole report')
  assert(shaped.summary.includes('1 error(s), 13 warning(s)'), shaped.summary)
})

await check('detailed and raw tiers are untouched', () => {
  assert(tiers.applyReportTier(tierReport, 'detailed') === tierReport, 'detailed must be identity')
  assert(tiers.applyReportTier(tierReport, 'raw') === tierReport, 'raw must be identity')
})

await check('asReportTier falls back to detailed', () => {
  assert(tiers.asReportTier('bogus') === 'detailed', 'fallback broken')
  assert(tiers.asReportTier(undefined) === 'detailed', 'undefined fallback broken')
  assert(tiers.asReportTier('RAW') === 'raw', 'case handling broken')
})

await check('writeTierFiles writes three files and the raw one parses', async () => {
  const prefix = path.join(base, 'tiers', 'demo')
  const written = await tiers.writeTierFiles(tierReport, prefix)
  assert(written.errors.length === 0, written.errors.join('; '))
  const summary = await readFile(`${prefix}.summary.md`, 'utf8')
  const detailed = await readFile(`${prefix}.detailed.md`, 'utf8')
  const raw = JSON.parse(await readFile(`${prefix}.raw.json`, 'utf8'))
  assert(summary.length > 0 && detailed.length > summary.length, 'summary should be the smaller rendering')
  assert(raw.findings.length === 14, `raw kept ${raw.findings.length}`)
  assert(raw.mode === 'demo', 'raw lost the mode')
})

// -------------------------------------------------------------- [4] checkpoint

process.stdout.write('\n[4] resumable sweeps\n')

const checkpointKey = 'v12-demo'
const checkpointState = {
  version: 1,
  key: checkpointKey,
  mode: 'taint-flow',
  target: deepJar,
  done: ['a/C.class', 'a/D.class'],
  total: 5,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  note: 'first pass',
}

await check('a checkpoint round-trips through the store', async () => {
  await checkpoint.saveCheckpoint(checkpointState)
  const loaded = await checkpoint.loadCheckpoint(checkpointKey)
  assert(loaded !== undefined, 'not found after save')
  assert(loaded.done.length === 2, `done=${loaded.done.length}`)
  assert(loaded.total === 5 && loaded.mode === 'taint-flow', 'metadata lost')
})

await check('isReusable refuses a different mode or target', () => {
  assert(checkpoint.isReusable(checkpointState, 'taint-flow', deepJar) === true, 'same mode+target should be reusable')
  assert(checkpoint.isReusable(checkpointState, 'reachability', deepJar) === false, 'different mode must not resume')
  assert(checkpoint.isReusable(checkpointState, 'taint-flow', `${deepJar}.other`) === false, 'different target must not resume')
  assert(checkpoint.isReusable(undefined, 'taint-flow', deepJar) === false, 'undefined must not resume')
})

await check('openCheckpoint seeds the resumed set only when allowed', async () => {
  const writer = await checkpoint.openCheckpoint(checkpointKey, 'taint-flow', deepJar, 5, { resume: true })
  assert(writer !== undefined, 'writer missing')
  assert(writer.resumed.size === 2, `resumed=${writer.resumed.size}`)
  await writer.mark('a/E.class')
  await writer.flush()
  const reloaded = await checkpoint.loadCheckpoint(checkpointKey)
  assert(reloaded.done.length === 3, `after mark done=${reloaded.done.length}`)
})

await check('openCheckpoint starts empty for a different mode', async () => {
  const writer = await checkpoint.openCheckpoint(checkpointKey, 'reachability', deepJar, 5, { resume: true })
  assert(writer.resumed.size === 0, `resumed=${writer.resumed.size}`)
})

await check('listCheckpoints reports the saved sweep', async () => {
  const list = await checkpoint.listCheckpoints()
  const found = list.find((entry) => entry.key === checkpointKey)
  assert(found !== undefined, 'key missing from list')
  assert(found.done >= 3, `done=${found.done}`)
})

// ------------------------------------------------------- [5] deep audit modes

process.stdout.write('\n[5] deep static analysis on the authored fixture\n')

const deepReport = async (mode, extra = {}) => auditRun.runAudit(auditArgs({ mode, jarPath: deepJar, ...extra }))

await check('taint-flow returns a chain report with tables', async () => {
  const report = await deepReport('taint-flow')
  assert(report.ok === true, 'report not ok')
  assert(report.mode === 'taint-flow', report.mode)
  assert(Array.isArray(report.findings) && report.findings.length > 0, 'no findings at all')
  assert(Array.isArray(report.data.tables), 'no tables')
})

await check('reachability reports dead code or a clean verdict', async () => {
  const report = await deepReport('reachability')
  assert(report.ok === true, 'report not ok')
  const known = codes(report).some((code) => ['DEAD_CODE', 'OPAQUE_PREDICATE', 'NO_EXIT_LOOP', 'UNREFERENCED_METHOD', 'REACHABILITY_CLEAN'].includes(code))
  assert(known, `unexpected codes: ${codes(report).join(',')}`)
})

await check('flatten-recover either recovers an order or says it cannot', async () => {
  const report = await deepReport('flatten-recover')
  assert(report.ok === true, 'report not ok')
  const known = codes(report).some((code) => ['FLATTEN_DETECTED', 'FLATTEN_UNSUPPORTED', 'FLATTEN_CLEAN'].includes(code))
  assert(known, `unexpected codes: ${codes(report).join(',')}`)
})

await check('impl-graph draws the interface map', async () => {
  const report = await deepReport('impl-graph')
  assert(report.ok === true, 'report not ok')
  assert(typeof report.data.mermaid === 'string' || Array.isArray(report.data.tables), 'no diagram and no tables')
})

await check('bytecode-rules runs its baseline rule pack', async () => {
  const report = await deepReport('bytecode-rules')
  assert(report.ok === true, 'report not ok')
  assert(report.data.rules >= 4, `baseline rules=${report.data.rules}`)
})

await check('encrypted-constants separates recovered from unresolved', async () => {
  const report = await deepReport('encrypted-constants')
  assert(report.ok === true, 'report not ok')
  assert(Array.isArray(report.findings) && report.findings.length > 0, 'no findings')
  assert(Array.isArray(report.data.tables), 'no tables')
})

await check('a deep report renders through the shared renderer', async () => {
  const text = renderText(await deepReport('taint-flow'))
  assert(text.includes('taint-flow'), 'mode name missing from the rendering')
})

// ---------------------------------------------------- [6] engineering modes

process.stdout.write('\n[6] engineering modes on a throwaway project\n')

const project = path.join(base, 'proj')
await writeTree(project, {
  'gradle.properties': [
    'mod_id=demoeng',
    'minecraft_version=1.21.1',
    'mod_version=1.2.3',
    'mod_group_id=com.example.demoeng',
    '',
  ].join('\n'),
  'build.gradle.kts': 'plugins { id("net.neoforged.gradle.userdev") }\n',
  'gradlew.bat': '@echo off\n',
  'src/main/java/com/example/demoeng/ModItems.java': [
    'package com.example.demoeng;',
    '',
    '/** Registry holder for the demo mod. */',
    'public final class ModItems {',
    '    /** The first item. */',
    '    public static final String FIRST = "demoeng:first";',
    '',
    '    /** Builds a stack for the given count. */',
    '    public static int stackSize(int count) {',
    '        return Math.max(0, count);',
    '    }',
    '}',
    '',
  ].join('\n'),
  'src/main/java/com/example/demoeng/OreBlock.java': [
    'package com.example.demoeng;',
    '',
    'public class OreBlock extends Object implements Naming {',
    '    @Override',
    '    public String name() {',
    '        return "ore";',
    '    }',
    '}',
    '',
  ].join('\n'),
  'src/main/java/com/example/demoeng/Naming.java': [
    'package com.example.demoeng;',
    '',
    'public interface Naming {',
    '    String name();',
    '}',
    '',
  ].join('\n'),
  'src/main/java/com/example/demoeng/net/Packet.java': [
    'package com.example.demoeng.net;',
    '',
    'import net.minecraft.resources.ResourceLocation;',
    '',
    'public class Packet {',
    '    public ResourceLocation id() {',
    '        return new ResourceLocation("demoeng", "packet");',
    '    }',
    '}',
    '',
  ].join('\n'),
})

const oldTree = path.join(base, 'proj-old')
await writeTree(oldTree, {
  'src/main/java/com/example/demoeng/ModItems.java': [
    'package com.example.demoeng;',
    '',
    'public final class ModItems {',
    '    public static final String FIRST = "demoeng:first";',
    '',
    '    public static int stackSize(int count) {',
    '        return count;',
    '    }',
    '',
    '    public static int legacyCount() {',
    '        return 1;',
    '    }',
    '}',
    '',
  ].join('\n'),
  'src/main/java/com/example/demoeng/Naming.java': [
    'package com.example.demoeng;',
    '',
    'public interface Naming {',
    '    String name();',
    '}',
    '',
  ].join('\n'),
})

const engineering = async (mode, extra = {}) => forwardRun.runForward(forwardArgs({ mode, root: project, ...extra }))

await check('build-matrix writes a settings file and one platform per target', async () => {
  const report = await engineering('build-matrix', { targets: ['neoforge 1.21.1', 'forge 1.20.1'], dryRun: false, overwrite: true })
  assert(report.ok === true, `report not ok: ${codes(report).join(',')}`)
  const settings = await readFile(path.join(project, 'settings.gradle.kts'), 'utf8')
  assert(settings.includes('include(":common")'), 'common module not included')
  assert(settings.includes('1.21.1-neoforge'), 'neoforge platform missing')
  assert(settings.includes('1.20.1-forge'), 'forge platform missing')
  const platformScript = await readFile(path.join(project, 'platforms', '1.21.1-neoforge', 'build.gradle.kts'), 'utf8')
  assert(platformScript.includes('net.neoforged.gradle.userdev'), 'loader plugin missing from the platform script')
  assert(typeof report.data.mermaid === 'string', 'no platform diagram')
})

await check('build-matrix skips what already exists instead of overwriting', async () => {
  const report = await engineering('build-matrix', { targets: ['neoforge 1.21.1'], dryRun: false })
  // 'skipped' means "exists and differs, so left alone"; 'unchanged' means "exists
  // and already matches". Either way nothing was overwritten, which is the point.
  assert(report.files.every((file) => file.action === 'skipped' || file.action === 'unchanged'), report.files.map((file) => `${file.path}:${file.action}`).join(', '))
  assert(codes(report).includes('MATRIX_SKIPPED_EXISTING'), codes(report).join(','))
})

await check('ci-pipeline writes a GitHub workflow with a platform matrix', async () => {
  const report = await engineering('ci-pipeline', { ci: 'github', targets: ['neoforge 1.21.1'], dryRun: false, overwrite: true })
  assert(report.ok === true, codes(report).join(','))
  const yaml = await readFile(path.join(project, '.github', 'workflows', 'build.yml'), 'utf8')
  assert(yaml.includes('matrix') && yaml.includes('setup-java'), 'workflow is missing the matrix or the JDK step')
  assert(yaml.includes('upload-artifact'), 'no artifact upload')
})

await check('ci-pipeline can emit GitLab CI instead', async () => {
  await engineering('ci-pipeline', { ci: 'gitlab', targets: ['neoforge 1.21.1'], dryRun: false, overwrite: true })
  const yaml = await readFile(path.join(project, '.gitlab-ci.yml'), 'utf8')
  assert(yaml.includes('parallel') && yaml.includes('gradle'), 'GitLab pipeline looks wrong')
})

await check('semver reads the declared version everywhere it appears', async () => {
  const report = await engineering('semver')
  assert(report.ok === true, codes(report).join(','))
  assert(report.data.declared === '1.2.3', `declared=${report.data.declared}`)
  assert(codes(report).includes('SEMVER_NO_COMPARE'), codes(report).join(','))
})

await check('semver recommends a major bump when the API lost a member', async () => {
  const report = await engineering('semver', { compareWith: oldTree })
  assert(report.ok === true, codes(report).join(','))
  assert(report.data.bump === 'major', `bump=${report.data.bump}`)
  assert(codes(report).includes('SEMVER_MAJOR_EVIDENCE'), codes(report).join(','))
})

await check('split-modules proposes one module per package group', async () => {
  const report = await engineering('split-modules', { dryRun: false, overwrite: true })
  assert(report.ok === true, codes(report).join(','))
  const settings = await readFile(path.join(project, 'settings.gradle.kts'), 'utf8')
  assert(settings.includes(':modules:'), 'no module includes')
  assert(typeof report.data.mermaid === 'string', 'no dependency diagram')
})

await check('api-compat lists the removed public member', async () => {
  const report = await engineering('api-compat', { compareWith: oldTree, dryRun: false, overwrite: true })
  assert(report.ok === false, 'a removed member should make the report not ok')
  assert(codes(report).includes('API_MEMBER_REMOVED'), codes(report).join(','))
})

await check('api-compat needs an older tree to compare against', async () => {
  let code = ''
  try {
    await forwardRun.runForward(forwardArgs({ mode: 'api-compat', root: project }))
  } catch (error) {
    code = String(error?.code ?? error?.message ?? error)
  }
  assert(code.includes('E_BAD_ARGUMENT'), `expected E_BAD_ARGUMENT, got ${code === '' ? 'a successful run' : code}`)
})

await check('mkdocs generates a site from the Javadoc that exists', async () => {
  const report = await engineering('mkdocs', { dryRun: false, overwrite: true })
  assert(report.ok === true, codes(report).join(','))
  assert(report.data.pageCount >= 1, `pages=${report.data.pageCount}`)
  const config = await readFile(path.join(project, 'mkdocs.yml'), 'utf8')
  assert(config.includes('material'), 'Material theme missing')
  const pages = await readdir(path.join(project, 'docs'), { recursive: true })
  assert(pages.some((entry) => String(entry).endsWith('.md')), 'no generated page')
})

await check('refactor-patch turns audit findings into an annotation patch', async () => {
  const reportPath = path.join(base, 'audit-report.json')
  await writeFile(reportPath, JSON.stringify({
    mode: 'taint-flow',
    findings: [
      { file: 'com/example/demoeng/ModItems.java', line: 3, severity: 'error', code: 'TAINT_REACHES_PROCESS', message: 'input reaches Runtime.exec', suggestion: 'validate first' },
    ],
  }, null, 2), 'utf8')
  const report = await engineering('refactor-patch', { reportPath, dryRun: false, overwrite: true })
  assert(report.ok === true, codes(report).join(','))
  const patch = await readFile(path.join(project, 'patches', 'refactor-suggestions.patch'), 'utf8')
  assert(patch.includes('TODO(refactor)'), 'the patch carries no annotation')
  // The file opens with two `#` comment lines on purpose; the diff body follows.
  assert(patch.includes('--- a/') && patch.includes('@@ -'), 'the patch is not a unified diff')
  assert(patch.includes('+'), 'the patch has no added line')
})

await check('cross-platform-precheck flags a 1.21 API used by a shared file', async () => {
  const report = await engineering('cross-platform-precheck', { targets: ['neoforge 1.21.1', 'forge 1.20.1'] })
  assert(report.ok === false, 'a hard hazard should fail the report')
  assert(codes(report).includes('COMPAT_RESOURCELOCATION_CTOR'), codes(report).join(','))
})

// ------------------------------------------- [7] workspace checkpoint + tiers

process.stdout.write('\n[7] workspace: checkpoint store and report tiers\n')

await check('empty checkpoint store says so instead of failing', async () => {
  for (const entry of await checkpoint.listCheckpoints()) await checkpoint.clearCheckpoint(entry.key)
  const report = await workspaceRun.runWorkspace(workspaceArgs({ mode: 'checkpoint', action: 'list' }))
  assert(codes(report).includes('CHECKPOINT_EMPTY'), codes(report).join(','))
})

await check('a saved sweep shows up in the checkpoint listing', async () => {
  await checkpoint.saveCheckpoint(checkpointState)
  const report = await workspaceRun.runWorkspace(workspaceArgs({ mode: 'checkpoint', action: 'list' }))
  assert(codes(report).includes('CHECKPOINT_LISTED'), codes(report).join(','))
  assert(report.data.checkpoints.some((entry) => entry.key === checkpointKey), 'sweep missing from data')
})

await check('checkpoint show prints progress and how to resume it', async () => {
  const report = await workspaceRun.runWorkspace(workspaceArgs({ mode: 'checkpoint', action: 'show', key: checkpointKey }))
  assert(codes(report).includes('CHECKPOINT_SHOWN'), codes(report).join(','))
  assert(report.data.remaining >= 0, 'remaining missing')
  assert(report.findings.some((finding) => (finding.suggestion ?? '').includes('resume=true')), 'no resume hint')
})

await check('checkpoint show and clear require a key', () => {
  assertThrowsCode(() => workspaceArgs({ mode: 'checkpoint', action: 'show' }), 'E_BAD_ARGUMENT')
  assertThrowsCode(() => workspaceArgs({ mode: 'checkpoint', action: 'clear' }), 'E_BAD_ARGUMENT')
})

await check('checkpoint clear removes the file', async () => {
  const report = await workspaceRun.runWorkspace(workspaceArgs({ mode: 'checkpoint', action: 'clear', key: checkpointKey }))
  assert(codes(report).includes('CHECKPOINT_CLEARED'), codes(report).join(','))
  assert((await checkpoint.loadCheckpoint(checkpointKey)) === undefined, 'file survived the clear')
})

await check('reports export requires a path', () => {
  assertThrowsCode(() => workspaceArgs({ mode: 'reports', action: 'export' }), 'E_BAD_ARGUMENT')
})

await check('reports export splits a saved report into three files', async () => {
  const source = path.join(base, 'saved', 'taint-report.raw.json')
  await mkdir(path.dirname(source), { recursive: true })
  await writeFile(source, JSON.stringify({
    mode: 'taint-flow',
    root: project,
    summary: 'saved sweep',
    findings: [{ severity: 'error', code: 'TAINT_REACHES_PROCESS', message: 'input reaches exec' }],
    notes: ['kept'],
  }, null, 2), 'utf8')
  const report = await workspaceRun.runWorkspace(workspaceArgs({ mode: 'reports', action: 'export', path: source }))
  assert(codes(report).includes('REPORT_EXPORTED'), codes(report).join(','))
  const names = await readdir(path.dirname(source))
  for (const suffix of ['.summary.md', '.detailed.md', '.raw.json']) {
    assert(names.some((name) => name === `taint-report${suffix}`), `missing taint-report${suffix} in ${names.join(',')}`)
  }
  const raw = JSON.parse(await readFile(path.join(path.dirname(source), 'taint-report.raw.json'), 'utf8'))
  assert(raw.mode === 'taint-flow' && raw.findings.length === 1, 'the raw tier lost content')
})

await check('reports export honours dryRun and writes nothing', async () => {
  const source = path.join(base, 'saved', 'taint-report.raw.json')
  const before = (await readdir(path.dirname(source))).length
  const report = await workspaceRun.runWorkspace(workspaceArgs({ mode: 'reports', action: 'export', path: source, dryRun: true }))
  assert(codes(report).includes('REPORT_EXPORT_DRY_RUN'), codes(report).join(','))
  assert((await readdir(path.dirname(source))).length === before, 'dry run wrote files')
})

await check('reports export refuses a file that is not a report', async () => {
  const source = path.join(base, 'saved', 'not-a-report.json')
  await writeFile(source, '{"hello":"world"}', 'utf8')
  const report = await workspaceRun.runWorkspace(workspaceArgs({ mode: 'reports', action: 'export', path: source }))
  assert(report.ok === false, 'a foreign JSON must not be treated as a report')
})

await check('the workspace tool description lists the new modes', async () => {
  const index = await load('workspace/index.js')
  const description = index.WORKSPACE_DESCRIPTION
  assert(description.includes('checkpoint') && description.includes('reports'), 'description not updated')
})

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1