/**
 * v4.0.0 alpha.1 — step 3: autoProbe + declarative pipeline workflows.
 *
 * Every jar, mapping file and project tree used here is written by this suite
 * from plain strings. No third-party jar is opened and nothing is redistributed.
 */

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v400-workflow-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const zipper = await load('core/zipper.js')
const schema = await load('workspace/schema.js')
const run = await load('workspace/run.js')
const probeLib = await load('workspace/autoprobe.js')
const workflows = await load('workspace/workflows.js')
const registry = await load('registry/modes.js')

const workspaceArgs = (raw) => schema.parseWorkspaceArgs({ ...raw }, { cwd: base, enabled: true })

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

async function expectCode(promise, code) {
  try {
    await promise
    throw new Error('expected ' + code + ' but the call succeeded')
  } catch (error) {
    if (error && error.code !== code) throw new Error('expected ' + code + ', got ' + String(error && error.code) + ': ' + (error && error.message))
    return error
  }
}

const codes = (report) => (report.findings ?? []).map((entry) => entry.code)
const has = (report, code) => codes(report).includes(code)
const stage = (report, mode) => (report.data?.stages ?? []).find((entry) => entry.mode === mode)

async function write(relative, text) {
  const target = path.join(base, relative)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, text, 'utf8')
  return target
}

const CLASS_HEADER = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x41, 0x00, 0x10, 0x0a, 0x00, 0x03, 0x00, 0x0c, 0x07])

async function writeJar(relative, entries) {
  const target = path.join(base, relative)
  await mkdir(path.dirname(target), { recursive: true })
  await zipper.writeZip(target, entries)
  return target
}

function fabricJson(id, minecraft) {
  const json = { schemaVersion: 1, id, version: '1.0.0' }
  if (minecraft !== undefined) json.depends = { minecraft, fabricloader: '>=0.15.0' }
  return JSON.stringify(json)
}

/* ------------------------------------------------- [fixtures] */

const obfJar = await writeJar('jars/obf-mod.jar', [
  { name: 'fabric.mod.json', data: fabricJson('obf_mod', '>=1.21.1') },
  { name: 'a.class', data: CLASS_HEADER },
  { name: 'b.class', data: CLASS_HEADER },
  { name: 'c.class', data: CLASS_HEADER },
  { name: 'd.class', data: CLASS_HEADER },
])

const obfUnknownVersionJar = await writeJar('jars/obf-unknown.jar', [
  { name: 'fabric.mod.json', data: fabricJson('obf_unknown') },
  { name: 'a.class', data: CLASS_HEADER },
  { name: 'b.class', data: CLASS_HEADER },
  { name: 'c.class', data: CLASS_HEADER },
  { name: 'd.class', data: CLASS_HEADER },
])

const nativeJar = await writeJar('jars/native-mod.jar', [
  { name: 'fabric.mod.json', data: fabricJson('native_mod', '>=26.1') },
  { name: 'net/minecraft/server/level/ServerPlayer.class', data: CLASS_HEADER },
  { name: 'net/minecraft/world/entity/player/Player.class', data: CLASS_HEADER },
  { name: 'net/minecraft/client/Minecraft.class', data: CLASS_HEADER },
  { name: 'net/minecraft/util/RandomSource.class', data: CLASS_HEADER },
  { name: 'net/minecraft/core/Registry.class', data: CLASS_HEADER },
])

const cleanJar = path.join(here, 'fixtures', 'demo-fabric.jar')
if (!existsSync(cleanJar)) throw new Error('fixture missing: test/fixtures/demo-fabric.jar (run npm run fixtures)')

const TINY = [
  'tiny\t2\t0\tofficial\tnamed',
  'c\ta\tcom/example/ReadableA',
  'c\tb\tcom/example/ReadableB',
  'c\tc\tcom/example/ReadableC',
  'c\td\tcom/example/ReadableD',
  '',
].join('\n')
const tinyFile = await write('mappings/tiny-mapping.tiny', TINY)

const projectDir = path.join(base, 'proj-1211')
await mkdir(projectDir, { recursive: true })
await write('proj-1211/gradle.properties', 'minecraft_version=1.21.1\nmod_id=demo_proj\n')
await write('proj-1211/build.gradle', "plugins {\n    id 'fabric-loom' version '1.7-SNAPSHOT'\n}\n")
await write('proj-1211/src/main/resources/fabric.mod.json', fabricJson('demo_proj', '>=1.21.1'))
await write('proj-1211/src/main/java/com/example/proj/Demo.java', 'package com.example.proj;\n\npublic class Demo {\n}\n');

// A project pair that autoProbe can read but FORWARD_TARGETS does not support.
const futureProjectDir = path.join(base, 'proj-future')
await mkdir(futureProjectDir, { recursive: true })
await write('proj-future/gradle.properties', 'minecraft_version=26.3\nmod_id=future_proj\n')
await write('proj-future/build.gradle', "plugins {\n    id 'fabric-loom' version '1.7-SNAPSHOT'\n}\n")
await write('proj-future/src/main/resources/fabric.mod.json', fabricJson('future_proj', '>=26.3'))
await write('proj-future/src/main/java/com/example/future/Future.java', 'package com.example.future;\n\npublic class Future {\n}\n');

// A Gradle project with no loader or Minecraft version metadata at all.
const unknownProjectDir = path.join(base, 'proj-unknown')
await mkdir(unknownProjectDir, { recursive: true });
await write('proj-unknown/build.gradle', "plugins {\n    id 'java'\n}\n");

(async () => {
  /* ------------------------------------------------- [1] autoProbe */

  process.stdout.write('\n[1] autoProbe classification\n')

  await check('a clean fabric jar is classified from its metadata', async () => {
    const probe = await probeLib.autoProbe(cleanJar, { cwd: base })
    assert(probe.kind === 'jar', 'kind ' + probe.kind)
    assert(probe.loader === 'fabric', 'loader ' + probe.loader)
    assert(probe.mcVersion === '1.20', 'mcVersion ' + probe.mcVersion)
    assert(probe.mcVersionSource === 'metadata', 'source ' + probe.mcVersionSource)
    assert(probe.modId === 'demo_decompiler_fixture', 'modId ' + probe.modId)
    assert(probe.obfuscation.status === 'clean', 'status ' + probe.obfuscation.status)
    assert(probe.obfuscation.needsMapping === false, 'clean jar must not need mappings')
    assert(probe.suggestedMappingSource === null, 'suggested source ' + probe.suggestedMappingSource)
    assert(path.isAbsolute(probe.target) && probe.target.endsWith('demo-fabric.jar'), 'target ' + probe.target)
  })

  await check('short-named classes flag an obfuscated jar and suggest a mapping source', async () => {
    const probe = await probeLib.autoProbe(obfJar, { cwd: base })
    assert(probe.kind === 'jar', 'kind ' + probe.kind)
    assert(probe.loader === 'fabric', 'loader ' + probe.loader)
    assert(probe.mcVersion === '1.21.1', 'mcVersion ' + probe.mcVersion)
    assert(probe.modId === 'obf_mod', 'modId ' + probe.modId)
    assert(probe.obfuscation.status === 'heavily-obfuscated', 'status ' + probe.obfuscation.status)
    assert(probe.obfuscation.needsMapping === true, 'obfuscated jar must need mappings')
    assert(probe.obfuscation.nativeEra === false, 'not a native-era jar')
    assert(probe.suggestedMappingSource === 'yarn', 'suggested source ' + probe.suggestedMappingSource)
    assert(Array.isArray(probe.evidence) && probe.evidence.length > 0, 'no evidence recorded')
  })

  await check('readable net/minecraft classes with 26.1 metadata are the unobfuscated era', async () => {
    const probe = await probeLib.autoProbe(nativeJar, { cwd: base })
    assert(probe.kind === 'jar', 'kind ' + probe.kind)
    assert(probe.mcVersion === '26.1', 'mcVersion ' + probe.mcVersion)
    assert(probe.obfuscation.nativeEra === true, 'nativeEra false: ' + JSON.stringify(probe.obfuscation))
    assert(probe.obfuscation.status === 'unobfuscated-era', 'status ' + probe.obfuscation.status)
    assert(probe.obfuscation.needsMapping === false, 'native-era jar must not need mappings')
    assert(probe.suggestedMappingSource === null, 'suggested source ' + probe.suggestedMappingSource)
  })

  await check('a project directory is probed from gradle.properties and mod metadata', async () => {
    const probe = await probeLib.autoProbe(projectDir, { cwd: base })
    assert(probe.kind === 'workspace', 'kind ' + probe.kind)
    assert(probe.loader === 'fabric', 'loader ' + probe.loader)
    assert(probe.mcVersion === '1.21.1', 'mcVersion ' + probe.mcVersion)
    assert(probe.mcVersionSource === 'gradle.properties', 'source ' + probe.mcVersionSource)
    assert(probe.modId === 'demo_proj', 'modId ' + probe.modId)
    assert(probe.obfuscation.status === 'not-applicable', 'status ' + probe.obfuscation.status)
    assert(probe.obfuscation.needsMapping === false, 'project must not need mappings')
    assert(probe.suggestedMappingSource === null, 'suggested source ' + probe.suggestedMappingSource)
  })

  await check('a relative target resolves against the cwd option', async () => {
    const probe = await probeLib.autoProbe('jars/obf-mod.jar', { cwd: base })
    assert(probe.target === obfJar, 'target ' + probe.target)
  })

  await check('caller overrides win over detection', async () => {
    const probe = await probeLib.autoProbe(obfJar, { cwd: base, mcVersion: '1.20.1', loader: 'forge' })
    assert(probe.mcVersion === '1.20.1', 'mcVersion ' + probe.mcVersion)
    assert(probe.mcVersionSource === 'override', 'source ' + probe.mcVersionSource)
    assert(probe.loader === 'forge', 'loader ' + probe.loader)
    assert(probe.suggestedMappingSource === 'srg', 'suggested ' + probe.suggestedMappingSource)
  })

  await check('a missing path or non-jar file is rejected as E_BAD_ARGUMENT', async () => {
    await expectCode(probeLib.autoProbe(path.join(base, 'does-not-exist'), { cwd: base }), 'E_BAD_ARGUMENT')
    const txt = await write('notes.txt', 'not a mod')
    await expectCode(probeLib.autoProbe(txt, { cwd: base }), 'E_BAD_ARGUMENT')
  })

  await check('publicProbe strips the internal preflight report', async () => {
    const probe = await probeLib.autoProbe(obfJar, { cwd: base })
    assert(probe.preflight !== undefined && typeof probe.preflight.zipOk === 'boolean', 'internal preflight missing')
    const pub = probeLib.publicProbe(probe)
    assert(pub.preflight === undefined, 'publicProbe leaked preflight')
    assert(pub.kind === 'jar' && pub.obfuscation.needsMapping === true, 'publicProbe lost fields')
  })

  /* ------------------------------------------------- [2] workflow registry */

  process.stdout.write('\n[2] workflow registry\n')

  await check('six presets are registered, three of them auto-probed', () => {
    assert(workflows.PIPELINE_PRESETS.length === 6, 'presets ' + workflows.PIPELINE_PRESETS.join(','))
    assert(workflows.AUTO_PROBED_PRESETS.join(',') === 'reverse-inspect,migration-check,security-audit', 'auto presets ' + workflows.AUTO_PROBED_PRESETS.join(','))
    for (const id of workflows.PIPELINE_PRESETS) {
      const definition = workflows.WORKFLOWS[id]
      assert(definition !== undefined, 'missing definition ' + id)
      assert(definition.id === id, 'id mismatch ' + id)
      assert(definition.stages.length > 0, 'no stages in ' + id)
      assert(definition.accepts.length > 0, 'no accepted kind in ' + id)
    }
  })

  await check('every declared stage names an existing mode of the right tool', () => {
    const toolFor = { decompiler: 'decompile_mc_mod_jar', audit: 'mc_mod_audit', forward: 'mc_mod_forward' }
    for (const id of workflows.PIPELINE_PRESETS) {
      const definition = workflows.WORKFLOWS[id]
      for (const stage of definition.stages) {
        const tool = toolFor[stage.tool]
        assert(tool !== undefined, 'unknown stage tool ' + stage.tool + ' in ' + id)
        assert(registry.MODE_BY_REF.has(tool + '/' + stage.mode), `${id}: unknown mode ${tool}/${stage.mode}`)
      }
    }
  })

  await check('the three new presets declare the intended shape', () => {
    const reverse = workflows.WORKFLOWS['reverse-inspect']
    assert(reverse.probe === 'auto' && reverse.accepts.join(',') === 'jar' && reverse.requiresOwnership === true, 'reverse-inspect shape')
    assert(reverse.stages.some((s) => s.tool === 'decompiler' && s.mode === 'decompile' && s.usesMapping === true), 'reverse-inspect must wire a mapping-aware decompile stage')
    const security = workflows.WORKFLOWS['security-audit']
    assert(security.probe === 'auto' && security.accepts.join(',') === 'jar' && security.requiresOwnership === true, 'security-audit shape')
    assert(security.stages.some((s) => s.tool === 'audit' && s.mode === 'taint-flow' && s.deep === true), 'security-audit must gate taint-flow behind deep analysis')
    const migration = workflows.WORKFLOWS['migration-check']
    assert(migration.probe === 'auto' && migration.accepts.join(',') === 'workspace' && migration.requiresOwnership === false, 'migration-check shape')
    assert(migration.stages.some((s) => s.mode === 'cross-platform-precheck' && s.usesForwardTarget === true), 'migration-check must pass the probed forward target')
  })

  await check('presetsForKind lists the presets that accept each target kind', () => {
    const jarPresets = workflows.presetsForKind('jar')
    const workspacePresets = workflows.presetsForKind('workspace')
    assert(jarPresets.includes('reverse-inspect') && jarPresets.includes('security-audit') && jarPresets.includes('audit-full'), 'jar list ' + jarPresets.join(','))
    assert(workspacePresets.includes('migration-check') && workspacePresets.includes('release-full'), 'workspace list ' + workspacePresets.join(','))
    assert(!jarPresets.includes('migration-check') && !workspacePresets.includes('reverse-inspect'), 'a preset landed on the wrong kind list')
  })

  await check('the public schema advertises the new presets and arguments', () => {
    const props = schema.workspaceParameters.properties
    assert(props.preset.enum.length === 6 && props.preset.enum.includes('reverse-inspect') && props.preset.enum.includes('migration-check') && props.preset.enum.includes('security-audit'), 'enum ' + props.preset.enum.join(','))
    assert(props.target !== undefined && props.mappingsPath !== undefined && props.mappingsSource !== undefined, 'new arguments missing from schema')
  })

  /* ------------------------------------------------- [3] reverse-inspect */

  process.stdout.write('\n[3] reverse-inspect (jar, auto-probed, mapping mount)\n')

  await run.runWorkspace(workspaceArgs({ mode: 'workspace', action: 'create', name: 'wf', root: projectDir }))

  await check('an obfuscated jar mounts the local mapping table before decompiling', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'reverse-inspect', target: obfJar, iOwnTheRights: true, mappingsPath: tinyFile,
    }))
    assert(report.data?.preset === 'reverse-inspect', 'preset ' + report.data?.preset)
    const probe = report.data.probe
    assert(probe !== undefined && probe.kind === 'jar' && probe.loader === 'fabric', 'probe ' + JSON.stringify(probe))
    assert(probe.mcVersion === '1.21.1' && probe.obfuscation.needsMapping === true, 'probe fields ' + JSON.stringify(probe.obfuscation))
    assert(probe.preflight === undefined, 'preflight leaked into the report')
    const mapping = report.data.mapping
    assert(mapping !== undefined && mapping.needed === true, 'mapping state ' + JSON.stringify(mapping))
    assert(mapping.attempted === true && mapping.mounted === true, 'mapping did not mount: ' + JSON.stringify(mapping))
    assert(mapping.source === 'file', 'source ' + mapping.source)
    assert(mapping.stats !== undefined && mapping.stats.classes >= 4, 'mapping stats ' + JSON.stringify(mapping.stats))
    assert(has(report, 'PIPELINE_MAPPING_MOUNTED'), 'no PIPELINE_MAPPING_MOUNTED finding: ' + codes(report).join(','))
    assert(!has(report, 'PIPELINE_MAPPING_UNAVAILABLE'), 'unexpected PIPELINE_MAPPING_UNAVAILABLE')
    const modes = report.data.stages.map((entry) => entry.mode)
    assert(modes.join(',') === 'preflight,obfuscation-pipeline,decompile,strings', 'stage order ' + modes.join(','))
    assert(report.data.stages[0].ok === true && report.data.stages[0].skipped !== true, 'preflight did not run')
    const decompile = stage(report, 'decompile')
    assert(decompile !== undefined && decompile.skipped !== true && decompile.tool === 'decompiler', 'decompile stage missing or skipped')
    assert(report.data.workflow?.probe === 'auto' && report.data.workflow?.id === 'reverse-inspect', 'workflow meta ' + JSON.stringify(report.data.workflow))
    assert(report.notes.some((note) => note.startsWith('autoProbe:')), 'no autoProbe note')
    assert(report.notes.some((note) => note.includes('[routing]') === false && note.toLowerCase().includes('mapping')), 'no mapping note')
    assert(report.data.attached !== null && report.data.attached !== undefined, 'report not attached to the active workspace')
  })

  await check('an obfuscated jar with unknown MC version reports why the mapping was not mounted', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'reverse-inspect', target: obfUnknownVersionJar, iOwnTheRights: true,
    }))
    assert(report.data?.preset === 'reverse-inspect', 'preset ' + report.data?.preset)
    assert(report.data.probe.mcVersion === null, 'mcVersion should be unknown, got ' + report.data.probe.mcVersion)
    const mapping = report.data.mapping
    assert(mapping.needed === true && mapping.mounted === false && mapping.attempted === false, 'mapping state ' + JSON.stringify(mapping))
    assert(typeof mapping.reason === 'string' && mapping.reason.includes('Minecraft version is unknown'), 'reason ' + mapping.reason)
    assert(has(report, 'PIPELINE_MAPPING_UNAVAILABLE'), 'no PIPELINE_MAPPING_UNAVAILABLE finding: ' + codes(report).join(','))
    assert(!has(report, 'PIPELINE_MAPPING_MOUNTED'), 'unexpected PIPELINE_MAPPING_MOUNTED')
    const unavailable = report.findings.find((entry) => entry.code === 'PIPELINE_MAPPING_UNAVAILABLE')
    assert(unavailable.severity === 'warning', 'severity ' + unavailable.severity)
    const decompile = stage(report, 'decompile')
    assert(decompile !== undefined && decompile.skipped !== true, 'decompile stage should still be attempted after a failed mount')
  })

  await check('a clean jar needs no mapping table and decompiles directly', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'reverse-inspect', target: cleanJar, iOwnTheRights: true,
    }))
    assert(report.data?.preset === 'reverse-inspect', 'preset ' + report.data?.preset)
    assert(report.data.probe.obfuscation.needsMapping === false, 'clean jar needsMapping')
    const mapping = report.data.mapping
    assert(mapping === undefined || mapping.needed === false, 'clean jar mapping state ' + JSON.stringify(mapping))
    assert(!has(report, 'PIPELINE_MAPPING_UNAVAILABLE') && !has(report, 'PIPELINE_MAPPING_MOUNTED'), 'mapping finding on a clean jar: ' + codes(report).join(','))
    const modes = report.data.stages.map((entry) => entry.mode)
    assert(modes.join(',') === 'preflight,obfuscation-pipeline,decompile,strings', 'stage order ' + modes.join(','))
    assert(report.data.stages.every((entry) => entry.skipped !== true && entry.ok === true), 'stages: ' + JSON.stringify(report.data.stages.map((s) => ({ mode: s.mode, ok: s.ok, summary: s.summary }))))
  })

  /* ------------------------------------------------- [4] security-audit */

  process.stdout.write('\n[4] security-audit (jar, auto-probed, deep gate)\n')

  await check('security-audit runs its stages and skips taint-flow when deep analysis is off', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'security-audit', target: cleanJar, iOwnTheRights: true, write: false,
    }))
    assert(report.data?.preset === 'security-audit', 'preset ' + report.data?.preset)
    assert(report.data.probe.kind === 'jar' && report.data.probe.loader === 'fabric', 'probe ' + JSON.stringify(report.data.probe))
    const modes = report.data.stages.map((entry) => entry.mode)
    assert(modes.join(',') === 'preflight,obfuscation-pipeline,risk-report,strings,taint-flow,license-audit', 'stage order ' + modes.join(','))
    const taint = stage(report, 'taint-flow')
    assert(taint.skipped === true && taint.summary.includes('deep static analysis is disabled'), 'taint-flow: ' + JSON.stringify(taint))
    for (const mode of ['preflight', 'obfuscation-pipeline', 'risk-report', 'strings', 'license-audit']) {
      const entry = stage(report, mode)
      assert(entry.skipped !== true, mode + ' was skipped: ' + entry.summary)
    }
    assert(report.data.attached?.dryRun === true || report.data.attached?.ok === true || report.data.attached === null || report.data.attached === undefined, 'attached ' + JSON.stringify(report.data.attached))
  })

  await check('security-audit runs taint-flow when deep analysis is enabled', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'security-audit', target: cleanJar, iOwnTheRights: true, write: false,
    }), { deepEnabled: true })
    const taint = stage(report, 'taint-flow')
    assert(taint !== undefined && taint.skipped !== true, 'taint-flow was skipped: ' + JSON.stringify(taint))
    assert(typeof taint.summary === 'string' && taint.summary.length > 0, 'taint-flow has no summary')
  })

  await check('a jar preset refuses to run without iOwnTheRights', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'security-audit', target: cleanJar, write: false,
    }))
    assert(report.summary === 'ownership not confirmed', 'summary ' + report.summary)
    assert(has(report, 'E_OWNERSHIP_NOT_CONFIRMED'), 'codes ' + codes(report).join(','))
    assert(report.data === undefined, 'no stages should be reported when ownership is missing')
  })

  /* ------------------------------------------------- [5] migration-check */

  process.stdout.write('\n[5] migration-check (project directory, auto-probed)\n')

  await check('migration-check probes the project and runs the four forward stages', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'migration-check', target: projectDir, write: false,
    }))
    assert(report.data?.preset === 'migration-check', 'preset ' + report.data?.preset)
    assert(report.summary.startsWith('migration-check: 4/4 stage(s) ran'), 'summary ' + report.summary)
    const probe = report.data.probe
    assert(probe.kind === 'workspace' && probe.loader === 'fabric' && probe.mcVersion === '1.21.1', 'probe ' + JSON.stringify(probe))
    assert(probe.obfuscation.status === 'not-applicable' && probe.obfuscation.needsMapping === false, 'probe obfuscation ' + JSON.stringify(probe.obfuscation))
    const modes = report.data.stages.map((entry) => entry.mode)
    assert(modes.join(',') === 'dependency-check,recipe-audit,semantic-migrate,cross-platform-precheck', 'stage order ' + modes.join(','))
    for (const entry of report.data.stages) {
      assert(entry.skipped !== true && typeof entry.summary === 'string' && entry.summary.length > 0, entry.mode + ': ' + JSON.stringify(entry))
      assert(entry.ok === true, entry.mode + ' did not finish cleanly: ' + entry.summary)
    }
    assert(report.root === projectDir, 'report root ' + report.root)
    assert(report.data.mapping === undefined, 'a project directory must not carry mapping state')
    assert(report.notes.some((note) => note.startsWith('autoProbe:')), 'no autoProbe note')
  })

  await check('migration-check skips engineering stages when engineering is disabled', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'migration-check', target: projectDir, write: false,
    }), { engineeringEnabled: false })
    // semantic-migrate is a safe forward mode (not in ENGINEERING_MODES); only the engineering-gated stage is skipped.
    assert(stage(report, 'cross-platform-precheck').skipped === true, 'cross-platform-precheck should be skipped')
    assert(stage(report, 'cross-platform-precheck').summary.includes('the engineering module is disabled'), 'reason ' + stage(report, 'cross-platform-precheck').summary)
    assert(stage(report, 'semantic-migrate').skipped !== true, 'semantic-migrate is not engineering-gated and should still run')
    assert(stage(report, 'dependency-check').skipped !== true && stage(report, 'recipe-audit').skipped !== true, 'non-engineering stages should still run')
  })

  await check('target-dependent forward stages declare usesForwardTarget and recipe-audit receives the probed target', async () => {
    const expected = {
      'migration-check': { declared: ['recipe-audit', 'semantic-migrate', 'cross-platform-precheck'], independent: ['dependency-check'] },
      'release-full': { declared: ['recipe-audit', 'cross-platform-precheck', 'release-check'], independent: ['dependency-check'] },
      'fix-loop': { declared: ['cross-platform-precheck', 'recipe-audit'], independent: ['perf-scan', 'refactor-patch'] },
    }
    for (const [preset, modes] of Object.entries(expected)) {
      const stages = workflows.WORKFLOWS[preset].stages
      for (const mode of modes.declared) {
        const spec = stages.find((entry) => entry.mode === mode)
        assert(spec !== undefined && spec.usesForwardTarget === true, preset + '/' + mode + ' must declare usesForwardTarget')
      }
      for (const mode of modes.independent) {
        const spec = stages.find((entry) => entry.mode === mode)
        assert(spec !== undefined && spec.usesForwardTarget !== true, preset + '/' + mode + ' does not read a forward target')
      }
    }
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'migration-check', target: projectDir, write: false,
    }))
    const recipe = stage(report, 'recipe-audit')
    assert(recipe !== undefined && recipe.skipped !== true, 'recipe-audit should run: ' + JSON.stringify(recipe))
    assert(recipe.summary.includes('for fabric 1.21.1'), 'recipe-audit summary lacks the probed target: ' + recipe.summary)
    assert(!has(report, 'RECIPE_LOADER_MISMATCH'), 'recipe-audit used the wrong target: ' + codes(report).join(','))
    assert(!has(report, 'PIPELINE_FORWARD_TARGET_UNSUPPORTED'), 'supported target raised an unsupported warning')
    // The same declaration works in a custom workflow, not only in the built-in preset.
    const custom = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline',
      target: projectDir,
      write: false,
      workflow: { stages: [{ id: 'only', tool: 'forward', mode: 'recipe-audit', needs: [], usesForwardTarget: true }] },
    }))
    const only = stage(custom, 'recipe-audit')
    assert(only !== undefined && only.skipped !== true && only.summary.includes('for fabric 1.21.1'), 'custom recipe-audit did not receive the probed target: ' + JSON.stringify(only))
  })

  await check('an unsupported probed combination skips target-dependent stages instead of falling back to the default', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'migration-check', target: futureProjectDir, write: false,
    }))
    assert(report.data?.preset === 'migration-check', 'preset ' + report.data?.preset)
    const probe = report.data.probe
    assert(probe.kind === 'workspace' && probe.loader === 'fabric' && probe.mcVersion === '26.3', 'probe ' + JSON.stringify(probe))
    assert(report.summary.startsWith('migration-check: 1/4 stage(s) ran'), 'summary ' + report.summary)
    assert(report.data.stages.map((entry) => entry.mode).join(',') === 'dependency-check,recipe-audit,semantic-migrate,cross-platform-precheck', 'stage order')
    const dependency = stage(report, 'dependency-check')
    assert(dependency.skipped !== true && dependency.ok === true, 'dependency-check should still run: ' + JSON.stringify(dependency))
    for (const mode of ['recipe-audit', 'semantic-migrate', 'cross-platform-precheck']) {
      const entry = stage(report, mode)
      assert(entry.skipped === true && entry.skipTerminal === true && entry.resumed !== true, mode + ' should be terminally skipped: ' + JSON.stringify(entry))
      assert(
        entry.reason.includes('fabric 26.3') && entry.reason.includes('not in FORWARD_TARGETS') && entry.reason.includes('neoforge 1.21.1'),
        mode + ' reason is unclear: ' + entry.reason,
      )
    }
    const warnings = report.findings.filter((entry) => entry.code === 'PIPELINE_FORWARD_TARGET_UNSUPPORTED')
    assert(warnings.length === 3 && warnings.every((entry) => entry.severity === 'warning'), 'expected one warning per skipped stage: ' + JSON.stringify(warnings))
    assert(warnings.some((entry) => entry.message.startsWith('[recipe-audit] ') && entry.message.includes('fabric 26.3')), 'warning message: ' + JSON.stringify(warnings))
    for (const code of ['RECIPE_LOADER_MISMATCH', 'RECIPE_CLEAN', 'COMPAT_NO_SOURCES', 'RECIPE_DEPRECATED_RESULT_ITEM']) {
      assert(!has(report, code), 'misleading finding ' + code + ': ' + codes(report).join(','))
    }
    assert(report.ok === true, 'a skipped stage warning should not fail the report: ' + report.summary)
    assert(report.notes.some((note) => note.startsWith('Stage recipe-audit did not run:') && note.includes('fabric 26.3')), 'notes: ' + report.notes.join(' | '))
  })

  await check('an unresolved loader or Minecraft version is skipped without a default fallback', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'migration-check', target: unknownProjectDir, write: false,
    }))
    assert(report.data?.probe.kind === 'workspace' && report.data.probe.loader === null && report.data.probe.mcVersion === null, 'probe ' + JSON.stringify(report.data?.probe))
    assert(report.summary.startsWith('migration-check: 1/4 stage(s) ran'), 'summary ' + report.summary)
    for (const mode of ['recipe-audit', 'semantic-migrate', 'cross-platform-precheck']) {
      const entry = stage(report, mode)
      assert(entry.skipped === true && entry.skipTerminal === true, mode + ' should be skipped: ' + JSON.stringify(entry))
      assert(entry.reason.includes('loader and Minecraft version unknown') && entry.reason.includes('neoforge 1.21.1'), mode + ' reason: ' + entry.reason)
    }
    const warnings = report.findings.filter((entry) => entry.code === 'PIPELINE_FORWARD_TARGET_UNSUPPORTED')
    assert(warnings.length === 3 && warnings.every((entry) => entry.severity === 'warning'), 'warnings: ' + JSON.stringify(warnings))
    assert(!has(report, 'RECIPE_LOADER_MISMATCH') && !has(report, 'RECIPE_CLEAN') && !has(report, 'COMPAT_NO_SOURCES'), 'misleading findings: ' + codes(report).join(','))
    assert(report.ok === true, 'summary: ' + report.summary)
  })

  /* ------------------------------------------------- [6] wrong target kind + arguments */

  process.stdout.write('\n[6] wrong target kind and argument errors\n')

  await check('reverse-inspect on a project directory reports a kind mismatch and points at workspace presets', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'reverse-inspect', target: projectDir, iOwnTheRights: true, write: false,
    }))
    assert(report.summary === 'target kind mismatch', 'summary ' + report.summary)
    assert(has(report, 'PIPELINE_PRESET_TARGET_KIND'), 'codes ' + codes(report).join(','))
    const finding = report.findings.find((entry) => entry.code === 'PIPELINE_PRESET_TARGET_KIND')
    assert(finding.suggestion.includes('migration-check'), 'suggestion ' + finding.suggestion)
    assert(report.data === undefined, 'stages must not run on a kind mismatch')
  })

  await check('migration-check on a jar reports a kind mismatch and points at jar presets', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'migration-check', target: obfJar, write: false,
    }))
    assert(report.summary === 'target kind mismatch', 'summary ' + report.summary)
    const finding = report.findings.find((entry) => entry.code === 'PIPELINE_PRESET_TARGET_KIND')
    assert(finding !== undefined && finding.suggestion.includes('reverse-inspect') && finding.suggestion.includes('security-audit'), 'suggestion ' + finding?.suggestion)
    assert(report.data === undefined, 'stages must not run on a kind mismatch')
  })

  await check('auto-probed presets require a target argument', async () => {
    for (const preset of ['reverse-inspect', 'migration-check', 'security-audit']) {
      await expectCode(Promise.resolve().then(() => workspaceArgs({ mode: 'pipeline', preset })), 'E_BAD_ARGUMENT')
    }
    const error = await expectCode(Promise.resolve().then(() => workspaceArgs({ mode: 'pipeline', preset: 'migration-check' })), 'E_BAD_ARGUMENT')
    assert(error.message.includes('target'), 'message ' + error.message)
  })

  await check('an unsupported mappingsSource is rejected at parse time', async () => {
    await expectCode(Promise.resolve().then(() => workspaceArgs({
      mode: 'pipeline', preset: 'reverse-inspect', target: obfJar, mappingsSource: 'nonsense',
    })), 'E_BAD_ARGUMENT')
  })

  await check('an unreadable target is reported as a probe failure, not a crash', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'security-audit', target: path.join(base, 'missing.jar'), iOwnTheRights: true, write: false,
    }))
    assert(report.summary === 'probe failed', 'summary ' + report.summary)
    assert(has(report, 'PIPELINE_PROBE_FAILED'), 'codes ' + codes(report).join(','))
    assert(report.data === undefined, 'stages must not run after a failed probe')
  })

  /* ------------------------------------------------- [7] disabled modules */

  process.stdout.write('\n[7] disabled modules are skipped, not failed\n')

  await check('reverse-inspect skips audit stages when the audit module is disabled', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'reverse-inspect', target: cleanJar, iOwnTheRights: true, write: false,
    }), { auditEnabled: false })
    assert(stage(report, 'obfuscation-pipeline').skipped === true, 'obfuscation-pipeline should be skipped')
    assert(stage(report, 'strings').skipped === true, 'strings should be skipped')
    assert(stage(report, 'obfuscation-pipeline').summary.includes('the audit module is disabled'), 'reason ' + stage(report, 'obfuscation-pipeline').summary)
    assert(stage(report, 'preflight').skipped !== true && stage(report, 'decompile').skipped !== true, 'decompiler stages should still run')
  })

  await check('a skipped stage is listed in the notes', async () => {
    const report = await run.runWorkspace(workspaceArgs({
      mode: 'pipeline', preset: 'security-audit', target: cleanJar, iOwnTheRights: true, write: false,
    }), { deepEnabled: false })
    assert(report.notes.some((note) => note.startsWith('Stage taint-flow did not run:')), 'notes: ' + report.notes.join(' | '))
  })

  await rm(base, { recursive: true, force: true })

  process.stdout.write(`\nv4.0.0 workflow: ${passed} passed, ${failed} failed\n`)
  process.exit(failed === 0 ? 0 : 1)
})().catch(async (error) => {
  process.stdout.write('\nUNCAUGHT: ' + (error && error.stack ? error.stack : String(error)) + '\n')
  await rm(base, { recursive: true, force: true }).catch(() => {})
  process.exit(1)
})
