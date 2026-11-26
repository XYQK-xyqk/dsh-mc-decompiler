#!/usr/bin/env node
/**
 * features-v9 — the three extension tools: audit (8 modes), forward (8 modes),
 * bridge (3 modes).
 *
 * Audit runs against the self-authored fixture jars under test/fixtures; the
 * forward and bridge fixtures are written into a temp directory per run, so the
 * repository never gains a generated project.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeConfig } from '../lib/config.js'
import { parseAuditArgs, AUDIT_TOOL_NAME } from '../lib/audit/schema.js'
import { runAudit } from '../lib/audit/run.js'
import { AUDIT_MODES } from '../lib/audit/types.js'
import { parseForwardArgs, FORWARD_TOOL_NAME } from '../lib/forward/schema.js'
import { runForward } from '../lib/forward/run.js'
import { FORWARD_MODES } from '../lib/forward/types.js'
import { ZipArchive } from '../lib/core/zip.js'
import { writeZip } from '../lib/core/zipper.js'
import { parseBridgeArgs, BRIDGE_TOOL_NAME } from '../lib/bridge/schema.js'
import { runBridge } from '../lib/bridge/run.js'
import { BRIDGE_MODES } from '../lib/bridge/types.js'
import { stripResidue } from '../lib/bridge/cleanup.js'
import { GUARD_RULES } from '../lib/bridge/guard.js'
import { moduleReportSchema, renderModuleReport } from '../lib/common/module.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const forgeJar = path.join(here, 'fixtures', 'demo-forge.jar')
const fabricJar = path.join(here, 'fixtures', 'demo-fabric.jar')
const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-ext-'))

let passed = 0
let failed = 0

async function check(name, body) {
  try {
    await body()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

async function exists(target) {
  return stat(target).then(() => true).catch(() => false)
}

async function write(relative, text) {
  const target = path.join(base, relative)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, text, 'utf8')
  return target
}

async function read(relative) {
  return readFile(path.join(base, relative), 'utf8')
}

function auditArgs(overrides) {
  return parseAuditArgs({ iOwnTheRights: true, ...overrides }, { cwd: base, enabled: true })
}

function forwardArgs(overrides) {
  return parseForwardArgs({ ...overrides }, { cwd: base, enabled: true })
}

function bridgeArgs(overrides) {
  return parseBridgeArgs({ ...overrides }, { cwd: base, enabled: true })
}

function codes(report) {
  return report.findings.map((finding) => finding.code)
}

async function rejects(fn, code) {
  try {
    await fn()
  } catch (error) {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`)
    return
  }
  assert.fail(`expected a ${code} rejection`)
}

console.log('audit')

await check('obfuscation scores the fixture jar and explains itself', async () => {
  const report = await runAudit(auditArgs({ mode: 'obfuscation', jarPath: forgeJar }))
  assert.equal(report.ok, true)
  assert.equal(report.data.metrics.classes, 3)
  assert.ok(['none', 'proguard', 'allatori', 'custom-control-flow'].includes(report.data.verdict))
  assert.ok(report.data.difficulty >= 0 && report.data.difficulty <= 100)
  assert.ok(['low', 'medium', 'high'].includes(report.data.confidence))
  assert.equal(typeof report.data.scores.proguard, 'number')
  assert.ok(codes(report).some((code) => code.startsWith('OBFUSCATION_')))
})

await check('strings distinguishes plaintext from encryption', async () => {
  const report = await runAudit(auditArgs({ mode: 'strings', jarPath: forgeJar, minStringLength: 4 }))
  assert.ok(['plaintext', 'string-encryption', 'strong-encryption'].includes(report.data.verdict))
  assert.ok(Array.isArray(report.data.samples))
  assert.ok(codes(report).some((code) => code.startsWith('STRINGS_')))
})

await check('native reports the surface even when there is none', async () => {
  const report = await runAudit(auditArgs({ mode: 'native', jarPath: forgeJar }))
  assert.ok(Array.isArray(report.data.methods))
  assert.ok(Array.isArray(report.data.loads))
  assert.ok(codes(report).some((code) => code.startsWith('NATIVE_')))
})

await check('reflection lists call sites and dynamic targets', async () => {
  const report = await runAudit(auditArgs({ mode: 'reflection', jarPath: forgeJar }))
  assert.ok(Array.isArray(report.data.calls))
  assert.ok(Array.isArray(report.data.chains))
  assert.ok(codes(report).some((code) => code.startsWith('REFLECTION_')))
})

await check('rules runs the built-in baseline', async () => {
  const report = await runAudit(auditArgs({ mode: 'rules', jarPath: forgeJar }))
  assert.equal(report.data.rules.length >= 7, true)
  assert.ok(codes(report).some((code) => code.startsWith('RULES_') || code.startsWith('STRING_') || code.startsWith('CLASS_')))
})

await check('rules exports a loadable template', async () => {
  const outputDir = path.join(base, 'rules-out')
  const report = await runAudit(auditArgs({ mode: 'rules', jarPath: forgeJar, outputDir, exportRules: true }))
  const written = path.join(outputDir, 'mc-mod-audit-rules.json')
  assert.equal(await exists(written), true)
  const parsed = JSON.parse(await readFile(written, 'utf8'))
  assert.equal(parsed.version, 1)
  assert.ok(parsed.rules.length >= 7)
  assert.ok(report.files.some((file) => file.path === written))
})

async function subsetJar(outputName, limit) {
  const archive = await ZipArchive.open(forgeJar)
  const classes = archive.entries.filter((entry) => entry.name.endsWith('.class'))
  const entries = []
  for (const entry of classes.slice(0, limit)) entries.push({ name: entry.name, data: await archive.read(entry) })
  await archive.close()
  const target = path.join(base, outputName)
  await writeZip(target, entries)
  return target
}

await check('bytecode-diff reports a class that only exists in the newer jar', async () => {
  const older = await subsetJar('older.jar', 2)
  const report = await runAudit(auditArgs({ mode: 'bytecode-diff', jarPath: forgeJar, compareJarPath: older }))
  assert.equal(report.data.counts.added, 1)
  assert.ok(Array.isArray(report.data.added))
  assert.ok(codes(report).includes('CLASS_ADDED'))
})

await check('bytecode-diff reports nothing for a jar compared with itself', async () => {
  const report = await runAudit(auditArgs({ mode: 'bytecode-diff', jarPath: forgeJar, compareJarPath: forgeJar }))
  const { added, removed, changed } = report.data.counts
  assert.deepEqual([added, removed, changed], [0, 0, 0])
  assert.equal(codes(report).some((code) => code.startsWith('CLASS_')), false)
})

await check('risk-report grades without writing when asked not to', async () => {
  const report = await runAudit(auditArgs({ mode: 'risk-report', jarPath: forgeJar, writeReport: false }))
  assert.match(report.data.grade, /^[A-F]$/)
  assert.ok(typeof report.data.score === 'number')
  assert.ok(report.data.markdown.includes('# Audit report'))
  assert.equal(report.files.length, 0)
})

await check('risk-report writes the markdown dossier when asked', async () => {
  const outputDir = path.join(base, 'report-out')
  const report = await runAudit(auditArgs({ mode: 'risk-report', jarPath: forgeJar, outputDir }))
  assert.ok(report.data.markdownPath.endsWith('-audit.md'))
  assert.equal(await exists(report.data.markdownPath), true)
  assert.equal(report.data.markdownPath.startsWith(outputDir), true)
})

await check('classloader reports loaders or their absence', async () => {
  const report = await runAudit(auditArgs({ mode: 'classloader', jarPath: forgeJar }))
  assert.ok(Array.isArray(report.data.loaders))
  assert.ok(Array.isArray(report.data.defineCalls))
  assert.ok(codes(report).some((code) => code.startsWith('CLASSLOADER_') || code.startsWith('CUSTOM_') || code.startsWith('DYNAMIC_')))
})

await check('audit refuses to run without the ownership acknowledgement', async () => {
  await rejects(
    () => Promise.resolve(parseAuditArgs({ mode: 'obfuscation', jarPath: forgeJar }, { cwd: base, enabled: true })),
    'E_OWNERSHIP_NOT_CONFIRMED',
  )
})

await check('audit rejects bytecode-diff without a comparison jar', async () => {
  await rejects(
    () => Promise.resolve(parseAuditArgs({ mode: 'bytecode-diff', jarPath: forgeJar, iOwnTheRights: true }, { cwd: base, enabled: true })),
    'E_BAD_ARGUMENT',
  )
})

await check('audit can be switched off by config', async () => {
  await rejects(
    () => Promise.resolve(parseAuditArgs({ mode: 'strings', jarPath: forgeJar, iOwnTheRights: true }, { cwd: base, enabled: false })),
    'E_AUDIT_DISABLED',
  )
})

console.log('forward')

const project = 'fwd'
const projectRoot = path.join(base, project)
await write(`${project}/gradle.properties`, [
  'mod_id=demo',
  'mod_name=Demo',
  'mod_group_id=com.example.demo',
  'mod_version=1.0.0',
  'minecraft_version=1.21.1',
  '',
].join('\n'))
await write(`${project}/build.gradle`, [
  "plugins { id 'java' }",
  "dependencies {",
  "    implementation 'org.example:lib:1.0'",
  "    implementation 'org.example:lib:2.0'",
  "    implementation 'net.minecraftforge:forge:1.21.1-52.0.0'",
  "    implementation 'net.neoforged:neoforge:21.1.9'",
  '}',
  '',
].join('\n'))
await write(`${project}/src/main/resources/META-INF/neoforge.mods.toml`, [
  'modLoader="javafml"',
  '[[mods]]',
  'modId="demo"',
  'displayName="Demo"',
  'displayURL="https://example.com/demo"',
  'issueTrackerURL="https://example.com/demo/issues"',
  '',
].join('\n'))
await write(`${project}/src/main/java/com/example/demo/DemoMod.java`, [
  'package com.example.demo;',
  '',
  '/** Demo entry point. */',
  'public final class DemoMod {',
  '   public static final String MOD_ID = "demo";',
  '}',
  '',
].join('\n'))
await write(`${project}/src/main/resources/assets/demo/lang/en_us.json`, JSON.stringify({
  'item.demo.ingot': 'Iron Ingot',
  'gui.demo.title': 'Demo',
}, null, 2) + '\n')
await write(`${project}/LICENSE`, 'MIT\n')
await write(`${project}/README.md`, '# Demo\n')
await write(`${project}/CHANGELOG.md`, '# Changelog\n')

await check('translate plans without touching disk by default', async () => {
  const report = await runForward(forwardArgs({ mode: 'translate', root: projectRoot }))
  assert.equal(report.ok, true)
  assert.ok(report.files.every((file) => file.action === 'skipped'))
  await rejects(() => read(`${project}/src/main/resources/assets/demo/lang/zh_cn.json`), 'ENOENT')
})

await check('translate fills a locale from a table and falls back otherwise', async () => {
  const table = path.join(base, 'table.json')
  await writeFile(table, JSON.stringify({ zh_cn: { 'item.demo.ingot': '铁锭' } }), 'utf8')
  const report = await runForward(forwardArgs({
    mode: 'translate',
    root: projectRoot,
    locales: ['zh_cn'],
    translationTablePath: table,
    dryRun: false,
  }))
  const json = JSON.parse(await read(`${project}/src/main/resources/assets/demo/lang/zh_cn.json`))
  assert.equal(json['item.demo.ingot'], '铁锭')
  assert.equal(json['gui.demo.title'], 'Demo')
  assert.ok(codes(report).includes('TRANSLATION_FALLBACK'))
})

await check('jei generates a plugin class for the right API', async () => {
  const report = await runForward(forwardArgs({ mode: 'jei', root: projectRoot, integration: 'jei', dryRun: false, overwrite: true }))
  const rel = 'fwd/src/main/java/com/example/demo/compat/DemoJeiPlugin.java'
  const text = await read(rel)
  assert.ok(text.includes('@JeiPlugin'))
  assert.ok(text.includes('mezz.jei.api'))
  assert.ok(report.files.some((file) => file.path.endsWith('DemoJeiPlugin.java')))
})

await check('emi generates an entrypoint class instead', async () => {
  await runForward(forwardArgs({ mode: 'jei', root: projectRoot, integration: 'emi', dryRun: false, overwrite: true }))
  const text = await read('fwd/src/main/java/com/example/demo/compat/DemoEmiPlugin.java')
  assert.ok(text.includes('@EmiEntrypoint'))
  assert.ok(text.includes('dev.emi.emi.api'))
})

await check('datapack writes into the singular 1.21 folder', async () => {
  const report = await runForward(forwardArgs({
    mode: 'datapack',
    root: projectRoot,
    datapackKind: 'advancement',
    name: 'root',
    dryRun: false,
    overwrite: true,
  }))
  const text = await read('fwd/src/main/resources/data/demo/advancement/root.json')
  assert.ok(text.includes('criteria'))
  assert.ok(report.files.some((file) => file.path.split(path.sep).join('/').includes('/advancement/')))
})

await check('datapack uses the plural folder before 1.21', async () => {
  await runForward(forwardArgs({
    mode: 'datapack',
    root: projectRoot,
    datapackKind: 'loot-table',
    target: 'forge 1.20.1',
    name: 'blocks',
    dryRun: false,
    overwrite: true,
  }))
  assert.equal(await exists(path.join(base, 'fwd/src/main/resources/data/demo/loot_tables/blocks.json')), true)
})

await check('config generates a spec and a screen with range checks', async () => {
  const report = await runForward(forwardArgs({ mode: 'config', root: projectRoot, dryRun: false, overwrite: true }))
  const spec = await read('fwd/src/main/java/com/example/demo/config/DemoConfig.java')
  const screen = await read('fwd/src/main/java/com/example/demo/config/DemoConfigScreen.java')
  assert.ok(spec.includes('ModConfigSpec'))
  assert.ok(spec.includes('defineInRange'))
  assert.ok(screen.includes('extends Screen'))
  assert.ok(report.files.length >= 2)
})

await check('dependency-check finds the version conflict', async () => {
  const report = await runForward(forwardArgs({ mode: 'dependency-check', root: projectRoot }))
  const found = codes(report)
  assert.ok(found.includes('DEP_VERSION_CONFLICT'))
  assert.ok(found.includes('DEP_LOADER_MIX'))
})

await check('update-check generates an opt-in HTTP checker', async () => {
  const report = await runForward(forwardArgs({
    mode: 'update-check',
    root: projectRoot,
    updateSource: 'github',
    name: 'DemoUpdate',
    dryRun: false,
    overwrite: true,
  }))
  const text = await read('fwd/src/main/java/com/example/demo/update/DemoUpdateChecker.java')
  assert.ok(text.includes('HttpClient'))
  assert.ok(text.includes('api.github.com'))
  assert.ok(report.notes.some((note) => note.toLowerCase().includes('opt-in') || note.includes('main thread')))
})

await check('multiloader scaffolds the three project layout', async () => {
  const target = path.join(base, 'multi')
  await mkdir(target, { recursive: true })
  const report = await runForward(forwardArgs({ mode: 'multiloader', root: target, dryRun: false, overwrite: true }))
  assert.equal(await exists(path.join(target, 'settings.gradle')), true)
  assert.equal(await exists(path.join(target, 'common/build.gradle')), true)
  assert.equal(await exists(path.join(target, 'neoforge/build.gradle')), true)
  assert.ok(report.files.length >= 7)
})

await check('release-check lists what still blocks a release', async () => {
  const report = await runForward(forwardArgs({ mode: 'release-check', root: projectRoot }))
  assert.ok(Array.isArray(report.data.items))
  assert.equal(report.data.items.length >= 8, true)
  assert.ok(report.data.checklist.includes('Release checklist'))
  assert.equal(typeof report.data.items.find((item) => item.id === 'mod-metadata').ok, 'boolean')
})

await check('forward keeps target and dryRun defaults', async () => {
  const args = forwardArgs({ mode: 'jei' })
  assert.equal(args.target, 'neoforge 1.21.1')
  assert.equal(args.dryRun, true)
  assert.equal(args.loader, 'neoforge')
  assert.equal(FORWARD_MODES.length, 24)
})

await check('forward refuses to run when disabled', async () => {
  await rejects(
    () => Promise.resolve(parseForwardArgs({ mode: 'jei' }, { cwd: base, enabled: false })),
    'E_FORWARD_DISABLED',
  )
})

console.log('bridge')

const decompiled = 'decompiled'
await write(`${decompiled}/com/example/old/Legacy.java`, [
  'package com.example.old;',
  '',
  '// $VF: synthetic method',
  'public class Legacy {',
  '   /* synthetic */',
  '   public void run() {',
  '      // $FF: unknown directive',
  '      System.out.println("legacy");',
  '   }',
  '}',
  '',
].join('\n'))

await check('cleanup strips markers in memory', async () => {
  const result = stripResidue('// $VF: synthetic method\nclass A {\n   /* synthetic */\n}\n')
  assert.equal(result.removed >= 2, true)
  assert.equal(result.text.includes('$VF'), false)
  assert.equal(result.text.includes('/* synthetic */'), false)
})

await check('cleanup plans a template tree without writing', async () => {
  const report = await runBridge(bridgeArgs({ mode: 'cleanup', sourceDir: path.join(base, decompiled), dryRun: true }))
  assert.equal(report.ok, true)
  assert.equal(report.data.stripped >= 2, true)
  assert.equal(await exists(path.join(base, `${decompiled}-template`)), false)
})

await check('cleanup writes a cleaned copy and leaves the input alone', async () => {
  const report = await runBridge(bridgeArgs({ mode: 'cleanup', sourceDir: path.join(base, decompiled), dryRun: false }))
  const cleaned = await read(`${decompiled}-template/com/example/old/Legacy.java`)
  assert.equal(cleaned.includes('$VF'), false)
  assert.equal(cleaned.includes('/* synthetic */'), false)
  assert.ok(cleaned.includes('class Legacy'))
  const original = await read(`${decompiled}/com/example/old/Legacy.java`)
  assert.ok(original.includes('$VF'))
  assert.ok(report.files.length >= 1)
})

await check('cleanup refuses a missing source directory', async () => {
  await rejects(
    () => runBridge(bridgeArgs({ mode: 'cleanup', sourceDir: path.join(base, 'nope') })),
    'E_BAD_ARGUMENT',
  )
})

const libTree = 'libtree'
await write(`${libTree}/com/example/lib/AttackGoal.java`, 'package com.example.lib;\n\npublic class AttackGoal {\n}\n')
await write('fwd/src/main/java/com/example/demo/AttackGoal.java', 'package com.example.demo;\n\npublic class AttackGoal {\n}\n')

await check('search finds the overlap between library and project', async () => {
  const report = await runBridge(bridgeArgs({
    mode: 'search',
    sourceDir: path.join(base, libTree),
    root: projectRoot,
    query: 'AttackGoal',
  }))
  assert.ok(codes(report).includes('SEARCH_OVERLAP'))
  assert.equal(report.data.library.matches >= 1, true)
  assert.equal(report.data.project.matches >= 1, true)
})

await check('search reports a library-only symbol', async () => {
  await write(`${libTree}/com/example/lib/OnlyHere.java`, 'package com.example.lib;\n\npublic class OnlyHere {\n}\n')
  const report = await runBridge(bridgeArgs({
    mode: 'search',
    sourceDir: path.join(base, libTree),
    root: projectRoot,
    query: 'OnlyHere',
  }))
  assert.ok(codes(report).includes('SEARCH_LIBRARY_ONLY'))
})

await check('guard flags a dangerous call and writes its ruleset', async () => {
  await write('fwd/src/main/java/com/example/demo/Risky.java', [
    'package com.example.demo;',
    '',
    'public final class Risky {',
    '   public void go() throws Exception {',
    '      Runtime.getRuntime().exec("calc");',
    '   }',
    '}',
    '',
  ].join('\n'))
  const report = await runBridge(bridgeArgs({ mode: 'guard', root: projectRoot }))
  const violating = report.findings.filter((finding) => finding.code === 'GUARD_RUNTIME_EXEC')
  assert.equal(violating.length, 1)
  assert.equal(violating[0].severity, 'error')
  assert.equal(violating[0].file, 'src/main/java/com/example/demo/Risky.java')
  assert.equal(await exists(path.join(projectRoot, 'mc-mod-guard-rules.json')), true)
})

await check('guard baseline covers exec, exit and reflection', async () => {
  const found = GUARD_RULES.map((rule) => rule.code)
  assert.ok(found.includes('GUARD_RUNTIME_EXEC'))
  assert.ok(found.includes('GUARD_SYSTEM_EXIT'))
  assert.ok(found.includes('GUARD_FOR_NAME'))
  assert.equal(GUARD_RULES.length >= 8, true)
})

await check('guard accepts a custom rule library', async () => {
  const rulesPath = path.join(base, 'rules.json')
  await writeFile(rulesPath, JSON.stringify({ version: 1, rules: [{
    code: 'HOUSE_NO_TODO',
    severity: 'info',
    scope: 'member',
    pattern: 'TODO',
    message: 'house rule: no TODO',
  }] }), 'utf8')
  const report = await runBridge(bridgeArgs({ mode: 'guard', root: projectRoot, rulesPath, writeRules: false }))
  assert.equal(report.data.rules, 1)
})

await check('bridge rejects a search without a query', async () => {
  await rejects(
    () => Promise.resolve(parseBridgeArgs({ mode: 'search', sourceDir: path.join(base, libTree) }, { cwd: base, enabled: true })),
    'E_BAD_ARGUMENT',
  )
})

await check('bridge refuses to run when disabled', async () => {
  await rejects(
    () => Promise.resolve(parseBridgeArgs({ mode: 'cleanup', sourceDir: base }, { cwd: base, enabled: false })),
    'E_BRIDGE_DISABLED',
  )
})

console.log('wiring')

await check('the shared renderer prints the mode header, tables and copyright notice', async () => {
  const report = await runBridge(bridgeArgs({ mode: 'guard', root: projectRoot }))
  const text = renderModuleReport({}, report)[0].text
  assert.ok(text.includes('### guard'))
  assert.ok(text.includes('Findings:'))
  assert.ok(report.copyrightNotice.length > 10)
  assert.ok(text.includes(report.copyrightNotice.slice(0, 30)))
  const schema = moduleReportSchema(BRIDGE_MODES)
  assert.deepEqual(schema.properties.mode.enum, [...BRIDGE_MODES])
})

await check('the three tools are registered with distinct names and modes', async () => {
  assert.equal(AUDIT_TOOL_NAME, 'mc_mod_audit')
  assert.equal(FORWARD_TOOL_NAME, 'mc_mod_forward')
  assert.equal(BRIDGE_TOOL_NAME, 'mc_mod_bridge')
  assert.equal(AUDIT_MODES.length, 25)
  assert.equal(FORWARD_MODES.length, 24)
  assert.equal(BRIDGE_MODES.length, 6)
})

await check('config defaults enable all three modules', async () => {
  const config = normalizeConfig({})
  assert.equal(config.enableAudit, true)
  assert.equal(config.enableForward, true)
  assert.equal(config.enableBridge, true)
})

await rm(base, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
