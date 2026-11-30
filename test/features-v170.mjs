/**
 * v1.7.0 — Java/Kotlin API surfaces, licence audit, workspace pipelines and
 * refactor autofix.
 *
 * Every archive and project tree here is written by this suite from plain
 * strings; no third-party jar is opened and nothing is redistributed.
 */

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v170-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const zipper = await load('core/zipper.js')
const auditSchema = await load('audit/schema.js')
const auditRun = await load('audit/run.js')
const forwardSchema = await load('forward/schema.js')
const forwardRun = await load('forward/run.js')
const workspaceSchema = await load('workspace/schema.js')
const workspaceRun = await load('workspace/run.js')
const workspaceStore = await load('workspace/store.js')
const apisurface = await load('forward/engineering/apisurface.js')
const shared = await load('forward/engineering/shared.js')

const forwardArgs = (raw) => forwardSchema.parseForwardArgs({ ...raw }, { cwd: base, enabled: true, engineering: true })
const auditArgs = (raw) => auditSchema.parseAuditArgs({ ...raw, iOwnTheRights: true }, { cwd: base, enabled: true })
const workspaceArgs = (raw) => workspaceSchema.parseWorkspaceArgs({ ...raw }, { cwd: base, enabled: true })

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

async function write(relative, text) {
  const target = path.join(base, relative)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, text, 'utf8')
  return target
}

const codes = (report) => report.findings.map((entry) => entry.code)
const has = (report, code) => codes(report).includes(code)
const byCode = (report, code) => report.findings.filter((entry) => entry.code === code)

async function project(relative, files) {
  const root = path.join(base, relative)
  await mkdir(root, { recursive: true })
  for (const [name, text] of Object.entries(files)) await write(path.join(relative, name), text)
  return root
}

const MANIFEST = 'Manifest-Version: 1.0\nCreated-By: dsh-mc-decompiler tests\n'

async function payloadJar(relative, license) {
  const target = path.join(base, relative)
  await mkdir(path.dirname(target), { recursive: true })
  await zipper.writeZip(target, [
    { name: 'META-INF/MANIFEST.MF', data: MANIFEST },
    { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: path.basename(relative, '.jar'), version: '1.0.0', license }) },
  ])
  return target
}

/* ------------------------------------------------- [1] Java multi-line + enum */

process.stdout.write('\n[1] Java signatures across lines\n')

await check('extractApi joins a multi-line signature into one member', async () => {
  const root = await project('java-surface', {
    'mods.toml': 'modLoader="javafml"\n[[mods]]\nmodId="demo"\nversion="1.0.0"\n',
    'src/main/java/demo/Bridge.java': [
      'package demo;',
      '',
      'public class Bridge {',
      '    public int compute(',
      '        String first,',
      '        int second',
      '    ) {',
      '        return second;',
      '    }',
      '',
      '    public enum Candy {',
      '        RED,',
      '        GREEN',
      '    }',
      '}',
    ].join('\n'),
  })
  const sources = await shared.projectSources(root, 100, undefined)
  const types = apisurface.extractApi(sources)
  const bridge = types.find((type) => type.name === 'Bridge')
  assert(bridge !== undefined, 'Bridge was not read')
  const compute = bridge.members.find((member) => member.name === 'compute')
  assert(compute !== undefined, 'the multi-line method was skipped')
  assert(compute.params.length === 2, 'expected 2 parameters, got ' + compute.params.length)
  assert(compute.params.join(',') === 'String,int', 'the joined signature lost its second parameter type: ' + compute.params.join(','))
  const candy = types.find((type) => type.name === 'Candy')
  assert(candy !== undefined && candy.kind === 'enum', 'the nested enum was not read as an enum')
  assert(candy.members.some((member) => member.name === 'RED') && candy.members.some((member) => member.name === 'GREEN'), 'enum constants are missing')
})

await check('api-compat reports a removed multi-line method as breaking', async () => {
  const older = await project('api-old', {
    'gradle.properties': 'mod_id=demo\nmod_version=1.0.0\n',
    'src/main/java/demo/Bridge.java': 'package demo;\n\npublic class Bridge {\n    public int compute(\n        String first,\n        int second\n    ) {\n        return second;\n    }\n}\n',
  })
  const current = await project('api-new', {
    'gradle.properties': 'mod_id=demo\nmod_version=1.1.0\n',
    'src/main/java/demo/Bridge.java': 'package demo;\n\npublic class Bridge {\n    public int compute(String first) {\n        return 1;\n    }\n}\n',
  })
  const report = await forwardRun.runForward(forwardArgs({ mode: 'api-compat', root: current, compareWith: older, dryRun: true }))
  assert(report.data.breaking >= 1, 'no breaking change was reported')
  const table = report.data.tables.find((entry) => entry.title === 'Breaking changes')
  assert(table !== undefined && table.rows.some((row) => row.join(' ').includes('compute')), 'the breaking row does not name compute')
})

/* ----------------------------------------------------------- [2] Kotlin files */

process.stdout.write('\n[2] Kotlin sources\n')

const KOTLIN = [
  'package com.example.kotlinmod',
  '',
  'class RubyBridge {',
  '    fun registerAll(): Int {',
  '        return 1',
  '    }',
  '',
  '    val label: String = "ruby"',
  '',
  '    private fun hidden(): Int = 0',
  '}',
  '',
  'object RubyRegistry {',
  '    fun create(): RubyBridge = RubyBridge()',
  '}',
].join('\n')

await check('extractApi reads Kotlin classes, objects, fun and val', async () => {
  const root = await project('kt-surface', {
    'gradle.properties': 'mod_id=demo\nmod_version=1.0.0\n',
    'src/main/kotlin/com/example/kotlinmod/RubyBridge.kt': KOTLIN,
  })
  const sources = await shared.projectSources(root, 100, undefined)
  assert(sources.some((source) => source.language === 'kotlin'), 'projectSources did not tag the file as Kotlin')
  const types = apisurface.extractApi(sources)
  const bridge = types.find((type) => type.fqn === 'com.example.kotlinmod.RubyBridge')
  assert(bridge !== undefined, 'the Kotlin class was not read')
  const registerAll = bridge.members.find((member) => member.name === 'registerAll')
  assert(registerAll !== undefined && registerAll.kind === 'method', 'the Kotlin fun was not read as a method')
  assert(bridge.members.some((member) => member.name === 'getLabel'), 'the Kotlin val was not read as its accessor')
  assert(!bridge.members.some((member) => member.name === 'hidden'), 'a private Kotlin fun leaked into the public surface')
  assert(types.some((type) => type.name === 'RubyRegistry'), 'the Kotlin object was not read')
})

await check('semver treats an added Kotlin member as a minor bump', async () => {
  const older = await project('kt-old', {
    'gradle.properties': 'mod_id=demo\nmod_version=1.0.0\n',
    'src/main/kotlin/com/example/kotlinmod/RubyBridge.kt': 'package com.example.kotlinmod\n\nclass RubyBridge {\n    val label: String = "ruby"\n}\n',
  })
  const current = await project('kt-new', {
    'gradle.properties': 'mod_id=demo\nmod_version=1.0.0\n',
    'src/main/kotlin/com/example/kotlinmod/RubyBridge.kt': KOTLIN,
  })
  const report = await forwardRun.runForward(forwardArgs({ mode: 'semver', root: current, compareWith: older, dryRun: true }))
  assert(report.data.declared === '1.0.0', 'the declared version was not read: ' + JSON.stringify(report.data.declared))
  assert(report.data.bump === 'minor', 'expected a minor bump, got ' + report.data.bump + ' (' + report.data.reason + ')')
  assert(report.data.next === '1.1.0', 'expected 1.1.0, got ' + report.data.next)
})

await check('mkdocs writes a page per Kotlin type', async () => {
  const root = await project('kt-docs', {
    'gradle.properties': 'mod_id=kotlindemo\nmod_version=1.0.0\n',
    'src/main/kotlin/com/example/kotlinmod/RubyBridge.kt': KOTLIN,
  })
  const report = await forwardRun.runForward(forwardArgs({ mode: 'mkdocs', root, dryRun: false }))
  const packages = report.data.tables.find((entry) => entry.title === 'Packages')
  assert(packages !== undefined && packages.rows.some((row) => row[0] === 'com.example.kotlinmod'), 'no page was grouped under the Kotlin package')
  assert(report.files.some((entry) => entry.path.endsWith('.md')), 'no markdown page was written')
})

await check('registry-graph reads Kotlin DeferredRegister declarations', async () => {
  const root = await project('kt-registry', {
    'gradle.properties': 'mod_id=kotdemo\nmod_version=1.0.0\n',
    'src/main/kotlin/demo/ModBlocks.kt': [
      'package demo',
      '',
      'import net.minecraftforge.registries.DeferredRegister',
      '',
      'object ModBlocks {',
      '    val BLOCKS: DeferredRegister<Block> = DeferredRegister.create(ForgeRegistries.BLOCKS, "kotdemo")',
      '    val RUBY_ORE = BLOCKS.register("ruby_ore") { Block(BlockBehaviour.Properties.of()) }',
      '',
      '    val ITEMS: DeferredRegister<Item> by DeferredRegister.create(ForgeRegistries.ITEMS, "kotdemo")',
      '    val RUBY = ITEMS.register("ruby") { Item(Item.Properties()) }',
      '}',
    ].join('\n'),
  })
  const report = await forwardRun.runForward(forwardArgs({ mode: 'registry-graph', root }))
  assert(report.data.modId === 'kotdemo', 'modId was not read: ' + report.data.modId)
  assert(report.data.registrations >= 2, 'expected at least 2 registrations, got ' + report.data.registrations)
  const rows = report.data.tables.find((entry) => entry.title === 'Registrations').rows
  assert(rows.some((row) => String(row[0]).includes('ruby_ore')), 'the Kotlin registration entry is missing')
})

await check('config-drift reads Kotlin config declarations', async () => {
  const root = await project('kt-config', {
    'gradle.properties': 'mod_id=kotdemo\nmod_version=1.0.0\n',
    'src/main/kotlin/demo/ModConfig.kt': [
      'package demo',
      '',
      'object ModConfig {',
      '    val SPEC = ForgeConfigSpec.Builder().configure { builder ->',
      '        val greeting = builder.define("greeting", "hello")',
      '        val size = builder.defineInRange("size", 4, 1, 16)',
      '    }',
      '}',
    ].join('\n'),
    'config/demo-common.toml': '[general]\n# a greeting\ngreeting = "hi"\nsize = 8\n',
  })
  const report = await forwardRun.runForward(forwardArgs({ mode: 'config-drift', root }))
  const declared = report.data.declared.map((key) => key.path)
  assert(declared.includes('greeting') && declared.includes('size'), 'Kotlin config keys were not read: ' + declared.join(', '))
})

/* --------------------------------------------------------- [3] licence audit */

process.stdout.write('\n[3] license-audit\n')

const MIT_TEXT = 'MIT License\n\nCopyright (c) 2026 dsh-mc-decompiler tests\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction.\n'
const APACHE_TEXT = 'Apache License\nVersion 2.0, January 2004\nhttp://www.apache.org/licenses/\n'

const gplPayload = await payloadJar('lic/gpl-lib.jar', 'GPL-3.0')
const arrPayload = await payloadJar('lic/closed-lib.jar', 'All Rights Reserved')
const mitPayload = await payloadJar('lic/mit-lib.jar', 'MIT')

const licenseJar = path.join(base, 'lic', 'host.jar')
await zipper.writeZip(licenseJar, [
  { name: 'META-INF/MANIFEST.MF', data: MANIFEST },
  { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: 'lichost', version: '1.0.0', license: 'MIT' }) },
  { name: 'LICENSE', data: MIT_TEXT },
  { name: 'META-INF/jars/gpl-lib.jar', data: await readFile(gplPayload) },
  { name: 'META-INF/jars/closed-lib.jar', data: await readFile(arrPayload) },
  { name: 'META-INF/jars/mit-lib.jar', data: await readFile(mitPayload) },
])

await check('license-audit flags a GPL payload inside an MIT mod', async () => {
  const report = await auditRun.runAudit(auditArgs({ mode: 'license-audit', jarPath: licenseJar }))
  const conflicts = byCode(report, 'LICENSE_CONFLICT')
  assert(conflicts.length === 1 && conflicts[0].severity === 'error', 'expected one LICENSE_CONFLICT error, got ' + conflicts.length)
  assert(conflicts[0].message.includes('gpl-lib'), 'the conflict does not name the payload: ' + conflicts[0].message)
  assert(report.data.license.main.label === 'MIT', 'main licence was not read: ' + report.data.license.main.label)
  assert(report.data.license.conflicts === 1, 'conflict count is ' + report.data.license.conflicts)
})

await check('license-audit flags an All Rights Reserved payload', async () => {
  const report = await auditRun.runAudit(auditArgs({ mode: 'license-audit', jarPath: licenseJar }))
  const closed = byCode(report, 'LICENSE_ARR_EMBEDDED')
  assert(closed.length === 1 && closed[0].severity === 'error', 'expected one LICENSE_ARR_EMBEDDED error')
  assert(report.data.license.arrEmbedded === 1, 'arrEmbedded is ' + report.data.license.arrEmbedded)
  const matrix = report.data.matrix
  const gplRow = matrix.find((row) => row.component.includes('gpl-lib'))
  const arrRow = matrix.find((row) => row.component.includes('closed-lib'))
  const mitRow = matrix.find((row) => row.component.includes('mit-lib'))
  assert(gplRow.verdict === 'no', 'GPL row verdict is ' + gplRow.verdict)
  assert(arrRow.verdict === 'no', 'ARR row verdict is ' + arrRow.verdict)
  assert(mitRow.verdict === 'ok', 'MIT row verdict is ' + mitRow.verdict)
})

await check('license-audit falls back to the LICENSE text', async () => {
  const jar = path.join(base, 'lic', 'apache-host.jar')
  await zipper.writeZip(jar, [
    { name: 'META-INF/MANIFEST.MF', data: MANIFEST },
    { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: 'apachehost', version: '1.0.0' }) },
    { name: 'LICENSE', data: APACHE_TEXT },
  ])
  const report = await auditRun.runAudit(auditArgs({ mode: 'license-audit', jarPath: jar }))
  assert(report.data.mainLicense === 'Apache-2.0', 'expected Apache-2.0 from the text, got ' + report.data.mainLicense)
  assert(has(report, 'LICENSE_AUDIT'), 'the overview finding is missing')
})

/* ------------------------------------------------------------ [4] pipeline */

process.stdout.write('\n[4] workspace pipeline\n')

const pipelineProject = await project('pipeline-project', {
  'gradle.properties': 'mod_id=pipe\nmod_version=1.0.0\n',
})

await check('pipeline audit-full runs each stage and attaches the report', async () => {
  await workspaceRun.runWorkspace(workspaceArgs({ mode: 'workspace', action: 'create', name: 'pipe', root: pipelineProject }))
  const report = await workspaceRun.runWorkspace(workspaceArgs({ mode: 'pipeline', preset: 'audit-full', jarPath: licenseJar, iOwnTheRights: true }))
  assert(report.data.preset === 'audit-full', 'preset is ' + report.data.preset)
  assert(report.data.stages.length === 4, 'expected 4 stages, got ' + report.data.stages.length)
  assert(report.data.stages.every((stage) => typeof stage.summary === 'string' && stage.summary.length > 0), 'a stage produced no summary')
  const notOk = report.data.stages.filter((stage) => stage.ok !== true).map((stage) => stage.stage)
  assert(notOk.length === 1 && notOk[0] === 'license-audit', 'unexpected failing stages: ' + JSON.stringify(notOk))
  assert(report.data.stages.some((stage) => stage.mode === 'license-audit'), 'license-audit did not run inside the pipeline')
  assert(report.data.attached !== null && report.data.attached !== undefined, 'the run was not attached to the workspace')
  const reportsDir = workspaceStore.workspaceDir(report.data.attached.slug, 'reports')
  assert(existsSync(path.join(reportsDir, report.data.attached.file)), 'the attached file is missing on disk')
  assert(report.findings.some((entry) => entry.code === 'LICENSE_CONFLICT'), 'pipeline findings did not include the licence conflict')
})

await check('pipeline refuses audit-full without the ownership confirmation', async () => {
  let error
  try {
    workspaceSchema.parseWorkspaceArgs({ mode: 'pipeline', preset: 'audit-full', jarPath: licenseJar }, { cwd: base, enabled: true })
  } catch (caught) {
    error = caught
  }
  assert(error !== undefined, 'the parse accepted a pipeline without iOwnTheRights')
  assert(error.code === 'E_OWNERSHIP_NOT_CONFIRMED', 'expected E_OWNERSHIP_NOT_CONFIRMED, got ' + error.code)
})

/* ------------------------------------------------------- [5] refactor autofix */

process.stdout.write('\n[5] refactor autofix\n')

const refactorSource = ['package demo;', '', 'public class DemoMod {', '    public void register() {']
for (let index = 0; index < 6; index += 1) refactorSource.push('        int filler' + index + ' = ' + index + ';')
refactorSource.push('        ItemStack stack = new ItemStack(new ResourceLocation("demo", "ruby"), 1);')
for (let index = 0; index < 4; index += 1) refactorSource.push('        int after' + index + ' = ' + index + ';')
refactorSource.push('    }', '}', '')

const refactorRoot = await project('refactor-project', {
  'gradle.properties': 'mod_id=demo\nmod_version=1.0.0\n',
  'src/main/java/demo/DemoMod.java': refactorSource.join('\n'),
})

const auditReport = path.join(base, 'refactor-report.json')
await writeFile(auditReport, JSON.stringify({
  findings: [
    { file: 'DemoMod.java', line: 12, severity: 'error', code: 'TAINT_FLOW', message: 'player input reaches a ResourceLocation' },
  ],
}, null, 2), 'utf8')

await check('refactor-patch autofix rewrites a line the pattern decides', async () => {
  const report = await forwardRun.runForward(forwardArgs({ mode: 'refactor-patch', root: refactorRoot, reportPath: auditReport, patchMode: 'autofix', dryRun: false }))
  assert(report.data.patchMode === 'autofix', 'patchMode is ' + report.data.patchMode)
  assert(report.data.autofixed >= 1, 'no line was autofixed')
  assert(has(report, 'PATCH_AUTOFIXED'), 'the autofix finding is missing')
  const patch = await readFile(report.data.patchPath, 'utf8')
  assert(patch.includes('-') && patch.includes('new ResourceLocation("demo", "ruby")'), 'the patch does not remove the old call')
  assert(patch.includes('ResourceLocation.fromNamespaceAndPath("demo", "ruby")'), 'the patch does not add the replacement')
  assert(patch.includes('+') && patch.includes('// TODO(refactor): TAINT_FLOW'), 'the finding still needs its annotation')
  const plan = await readFile(report.data.planPath, 'utf8')
  assert(plan.includes('## Autofixed lines'), 'the plan has no autofix section')
})

await check('refactor-patch default mode stays annotation-only', async () => {
  const report = await forwardRun.runForward(forwardArgs({ mode: 'refactor-patch', root: refactorRoot, reportPath: auditReport, dryRun: false }))
  assert(report.data.patchMode === 'comment', 'default patchMode is ' + report.data.patchMode)
  assert(report.data.autofixed === 0, 'the default mode autofixed ' + report.data.autofixed + ' line(s)')
  const patch = await readFile(report.data.patchPath, 'utf8')
  assert(!patch.includes('fromNamespaceAndPath'), 'the annotation-only patch rewrote code')
  assert(patch.includes('// TODO(refactor): TAINT_FLOW'), 'the annotation is missing')
})

/* ------------------------------------------------------------------ summary */

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1
