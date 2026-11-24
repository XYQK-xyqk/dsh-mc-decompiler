/**
 * v0.7.0 toolkit tests: all twelve modes, the originality/ownership gates and the
 * optional third tool.
 *
 * Everything is local: projects are scaffolded on disk, logs are strings, and no
 * compiler, Gradle or network is involved.
 */

import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { scaffoldProject } from '../lib/author/scaffold.js'
import { defaultStyle } from '../lib/author/style.js'
import { resolveTarget } from '../lib/author/targets.js'
import { normalizeConfig } from '../lib/config.js'
import { apply } from '../lib/index.js'
import { generateAssets } from '../lib/toolkit/assets.js'
import { auditTextures } from '../lib/toolkit/textures.js'
import { parseGradleDependencies } from '../lib/toolkit/gradledeps.js'
import { makeToolkitTool, TOOLKIT_TOOL_NAME, TOOLKIT_DESCRIPTION } from '../lib/toolkit/index.js'
import { parseToolkitArgs } from '../lib/toolkit/schema.js'
import { runToolkit } from '../lib/toolkit/run.js'
import { parseLoaderToml, checkLoaderToml } from '../lib/toolkit/toml.js'
import { formatJava } from '../lib/toolkit/format.js'
import { analyzeLog } from '../lib/toolkit/logs.js'
import { migrateText } from '../lib/toolkit/migrate.js'
import { countChurn } from '../lib/toolkit/changelogmd.js'

let passed = 0
let failed = 0
const failures = []

async function check(name, fn) {
  try {
    const result = await fn()
    if (result === false) throw new Error('assertion returned false')
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    console.log(`  FAIL ${name} — ${error instanceof Error ? error.message : error}`)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message ?? 'assertion failed')
}

async function exists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-toolkit-'))
const cwd = base
const neo = resolveTarget('neoforge', '1.21.1')
const forge = resolveTarget('forge', '1.20.1')
assert(neo !== undefined && forge !== undefined, 'targets must exist')

function toolkitArgs(overrides) {
  return parseToolkitArgs({ iUnderstandOriginality: true, mode: 'toml', root: base, ...overrides }, { cwd, enabled: true })
}

async function scaffold(name, target) {
  const outputDir = path.join(base, name)
  const result = await scaffoldProject({
    target,
    modId: 'toolkitdemo',
    modName: 'Toolkit Demo',
    packageName: 'com.example.toolkitdemo',
    className: 'ToolkitDemoMod',
    version: '0.1.0',
    group: 'com.example',
    license: 'MIT',
    style: defaultStyle(),
    includeDocs: false,
    outputDir,
  })
  return { dir: outputDir, result }
}

console.log('\n[1] gates and schema')
await check('missing originality acknowledgement is refused', async () => {
  let code
  try {
    parseToolkitArgs({ mode: 'toml', root: base }, { cwd, enabled: true })
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_ORIGINALITY_NOT_CONFIRMED', `expected E_ORIGINALITY_NOT_CONFIRMED, got ${code}`)
})

await check('disabled toolkit is refused', async () => {
  let code
  try {
    parseToolkitArgs({ iUnderstandOriginality: true, mode: 'toml', root: base }, { cwd, enabled: false })
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_TOOLKIT_DISABLED', `expected E_TOOLKIT_DISABLED, got ${code}`)
})

await check('unknown mode is refused', async () => {
  let code
  try {
    toolkitArgs({ mode: 'nope' })
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_BAD_ARGUMENT', `expected E_BAD_ARGUMENT, got ${code}`)
})

await check('api mode needs ownership confirmation', async () => {
  let code
  try {
    toolkitArgs({ mode: 'api' })
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_OWNERSHIP_NOT_CONFIRMED', `expected E_OWNERSHIP_NOT_CONFIRMED, got ${code}`)
})

await check('unsupported target is reported with the matrix', async () => {
  let code, hint
  try {
    toolkitArgs({ mode: 'junittest', loader: 'neoforge', mcVersion: '1.19.2' })
  } catch (error) {
    code = error.code
    hint = String(error.hint ?? '')
  }
  assert(code === 'E_TARGET_UNSUPPORTED', `expected E_TARGET_UNSUPPORTED, got ${code}`)
  assert(hint.includes('1.20.1'), `hint should list supported targets, got: ${hint}`)
})

await check('split requires packages and merge requires sources', async () => {
  const codes = []
  for (const overrides of [{ mode: 'splitmerge', action: 'split' }, { mode: 'splitmerge', action: 'merge' }]) {
    try {
      toolkitArgs(overrides)
    } catch (error) {
      codes.push(error.code)
    }
  }
  assert(codes.length === 2 && codes.every((code) => code === 'E_BAD_ARGUMENT'), `expected two E_BAD_ARGUMENT, got ${codes.join(',')}`)
})

console.log('\n[2] scaffold + assets + textures + packcheck')
const demo = await scaffold('demo', neo)

await check('scaffold produced a loadable project tree', async () => {
  assert(await exists(path.join(demo.dir, 'src/main/java/com/example/toolkitdemo/ToolkitDemoMod.java')), 'main class missing')
  assert(await exists(path.join(demo.dir, 'src/main/resources/META-INF/neoforge.mods.toml')), 'metadata missing')
  assert(demo.result.files.length >= 7, `expected at least 7 files, got ${demo.result.files.length}`)
})

await check('assets mode writes models, lang and a placeholder recipe', async () => {
  const args = toolkitArgs({ mode: 'assets', root: demo.dir, loader: 'neoforge', mcVersion: '1.21.1' })
  const report = await runToolkit(args)
  assert(report.mode === 'assets', 'mode mismatch')
  assert(report.files.length > 0, 'no asset files were written')
  const blockstate = path.join(demo.dir, 'src/main/resources/assets/toolkitdemo/blockstates/example_block.json')
  assert(await exists(blockstate), `missing blockstate at ${blockstate}`)
  const lang = JSON.parse(await readFile(path.join(demo.dir, 'src/main/resources/assets/toolkitdemo/lang/en_us.json'), 'utf8'))
  assert(typeof lang['block.toolkitdemo.example_block'] === 'string', 'lang entry missing')
  const recipe = path.join(demo.dir, 'src/main/resources/data/toolkitdemo/recipe/example_block.json')
  assert(await exists(recipe), '1.21 recipe folder should be singular')
  assert(report.nextSteps.some((step) => step.toLowerCase().includes('placeholder')), 'placeholder warning missing')
})

await check('textures mode reports a missing texture', async () => {
  const assets = path.join(demo.dir, 'src/main/resources/assets/toolkitdemo')
  await mkdir(path.join(assets, 'models/item'), { recursive: true })
  await writeFile(path.join(assets, 'models/item/ghost.json'), JSON.stringify({ parent: 'item/generated', textures: { layer0: 'toolkitdemo:item/ghost' } }, null, 2))
  const result = await auditTextures({ root: demo.dir })
  assert(result.findings.some((finding) => finding.code === 'MISSING_TEXTURE'), `expected MISSING_TEXTURE, got ${result.findings.map((f) => f.code).join(',')}`)
})

await check('packcheck reports no errors once assets exist', async () => {
  const report = await runToolkit(toolkitArgs({ mode: 'packcheck', root: demo.dir, loader: 'neoforge', mcVersion: '1.21.1' }))
  assert(report.mode === 'packcheck', 'mode mismatch')
  assert(report.errors === 0, `expected 0 errors, got ${report.errors}: ${report.findings.filter((f) => f.severity === 'error').map((f) => f.code).join(',')}`)
  assert(typeof report.data?.checked?.registrations === 'number', 'checked counters missing')
})

await check('packcheck flags a duplicate registration', async () => {
  const registry = path.join(demo.dir, 'src/main/java/com/example/toolkitdemo/registry/ModRegistry.java')
  const original = await readFile(registry, 'utf8')
  await writeFile(registry, original.replace('"example_item"', '"example_block"'))
  const report = await runToolkit(toolkitArgs({ mode: 'packcheck', root: demo.dir }))
  await writeFile(registry, original)
  assert(report.findings.some((finding) => finding.code === 'DUPLICATE_REGISTRATION'), 'duplicate registration not detected')
})

console.log('\n[3] toml + format + junittest')
await check('toml check accepts the scaffold metadata', async () => {
  const text = await readFile(path.join(demo.dir, 'src/main/resources/META-INF/neoforge.mods.toml'), 'utf8')
  const parsed = parseLoaderToml(text)
  assert(parsed.mods.length === 1 && parsed.mods[0].modId === 'toolkitdemo', 'mods table not parsed')
  const result = checkLoaderToml(text, { target: neo, fileName: 'META-INF/neoforge.mods.toml' })
  assert(result.findings.filter((finding) => finding.severity === 'error').length === 0, `unexpected errors: ${result.findings.map((f) => f.code).join(',')}`)
  assert(result.summary.loaderVersion === '[21.1,)', `loaderVersion was ${result.summary.loaderVersion}`)
})

await check('toml check flags a bad loaderVersion', async () => {
  const result = checkLoaderToml('[mods]\nmodLoader="javafml"\nloaderVersion="latest"\n', { target: neo })
  assert(result.findings.some((finding) => finding.code === 'TOML_LOADER_VERSION_FORMAT'), 'format problem not reported')
})

await check('format mode reindents and trims', async () => {
  const file = path.join(demo.dir, 'src/main/java/com/example/toolkitdemo/Messy.java')
  await writeFile(file, 'package com.example.toolkitdemo;\n\n\n\npublic class Messy {\n  int x;\n}\n')
  const report = await runToolkit(toolkitArgs({ mode: 'format', root: demo.dir }))
  const text = await readFile(file, 'utf8')
  assert(report.files.length > 0, 'format produced no entries')
  assert(!text.includes('\n\n\n'), 'blank lines were not collapsed')
  assert(text.includes('    int x;'), `expected 4-space indent, got:\n${text}`)
})

await check('format helpers keep strings untouched', async () => {
  const result = formatJava('class A {\n  String s = "{\\n\\n";\n}\n')
  assert(result.text.includes('"{\\n\\n"'), 'string literal was modified')
})

await check('junittest generates unit and game tests', async () => {
  const report = await runToolkit(toolkitArgs({ mode: 'junittest', root: demo.dir, loader: 'neoforge', mcVersion: '1.21.1', testKind: 'both' }))
  assert(report.files.length >= 1, 'no test files generated')
  const files = report.files.map((file) => file.path)
  assert(files.some((file) => file.endsWith('ToolkitDemoModTest.java')), `unit test missing: ${files.join(',')}`)
  const text = await readFile(files.find((file) => file.endsWith('ToolkitDemoModTest.java')), 'utf8')
  assert(text.includes('@Test'), 'no @Test annotation')
})

console.log('\n[4] migrate + splitmerge + changelog')
await check('migrate rewrites forge imports into neoforge', async () => {
  const sample = "import net.minecraftforge.eventbus.api.SubscribeEvent;\nimport net.minecraftforge.registries.RegistryObject;\nclass A { RegistryObject<Item> x; }\n"
  const result = migrateText('A.java', sample, { loader: 'forge', mcVersion: '1.20.1' }, neo, undefined)
  assert(result.text.includes('net.neoforged.bus.api.SubscribeEvent'), 'eventbus import not rewritten')
  assert(result.text.includes('DeferredHolder<'), 'RegistryObject not rewritten')
})

await check('migrate mode reports patches for a forge project', async () => {
  const forgeProject = await scaffold('legacy', forge)
  const report = await runToolkit(toolkitArgs({ mode: 'migrate', root: forgeProject.dir, loader: 'neoforge', mcVersion: '1.21.1', fromLoader: 'forge', fromMcVersion: '1.20.1' }))
  assert(report.mode === 'migrate', 'mode mismatch')
  assert(report.data !== undefined && typeof report.data.patchCount === 'number', 'patch count missing')
  const changelog = path.join(forgeProject.dir, 'MIGRATION-CHANGELOG.md')
  assert(await exists(changelog), 'changelog not written')
})

await check('split copies the requested package', async () => {
  const outputDir = path.join(base, 'split-out')
  const report = await runToolkit(toolkitArgs({ mode: 'splitmerge', action: 'split', root: demo.dir, packages: ['com.example.toolkitdemo.registry'], outputDir }))
  assert(report.files.length >= 1, 'nothing was split')
  assert(await exists(path.join(outputDir, 'src/main/java/com/example/toolkitdemo/registry/ModRegistry.java')) || report.files.some((file) => file.path.includes('ModRegistry')), 'registry class not copied')
})

await check('merge reports conflicts instead of overwriting', async () => {
  const report = await runToolkit(toolkitArgs({ mode: 'splitmerge', action: 'merge', root: demo.dir, sources: [base + '/split-out'] }))
  assert(report.mode === 'splitmerge', 'mode mismatch')
  assert(report.files.length > 0 || report.findings.length > 0, 'merge did nothing')
})

await check('changelog mode writes Markdown with added files', async () => {
  const right = path.join(base, 'changelog-right')
  await mkdir(path.join(right, 'src/main/java/com/example/demo'), { recursive: true })
  await writeFile(path.join(right, 'src/main/java/com/example/demo/New.java'), 'class New {}\n')
  const report = await runToolkit(toolkitArgs({ mode: 'changelog', root: base, left: demo.dir, right, title: 'Demo', version: '1.0' }))
  const markdown = String(report.data?.markdown ?? '')
  assert(markdown.includes('# Demo'), 'title missing from changelog')
  assert(report.data?.added >= 1, 'added counter is zero')
})

await check('churn counts changes without an LCS', async () => {
  const churn = countChurn('a\nb\nc\n', 'a\nb\nd\n')
  assert(churn.added === 1 && churn.removed === 1, `expected 1/1, got ${churn.added}/${churn.removed}`)
})

console.log('\n[5] logs + api + gradledeps')
await check('log diagnosis matches a class version crash', async () => {
  const log = [
    '---- Minecraft Crash Report ----',
    '// Uh oh',
    'Time: 2026-11-17 10:00:00',
    'Description: Initializing game',
    'java.lang.UnsupportedClassVersionError: com/example/Mod has been compiled by a more recent version',
    '\tat cpw.mods.bootstraplauncher.BootstrapLauncher.main(BootstrapLauncher.java:141)',
    '-- Mods --',
    '\ttoolkitdemo{0.1.0}',
  ].join('\n')
  const report = analyzeLog('latest.log', log)
  assert(report.diagnoses.some((diagnosis) => diagnosis.code === 'CLASS_VERSION'), `expected CLASS_VERSION, got ${report.diagnoses.map((d) => d.code).join(',')}`)
  assert(report.mods.some((mod) => mod.id === 'toolkitdemo'), 'mod list not parsed')
})

await check('logs mode reads a file from disk', async () => {
  const logPath = path.join(base, 'latest.log')
  await writeFile(logPath, 'java.lang.OutOfMemoryError: Java heap space\n\tat net.minecraft.client.Minecraft.run(Minecraft.java:1000)\n')
  const report = await runToolkit(toolkitArgs({ mode: 'logs', root: base, logPath }))
  assert(report.mode === 'logs', 'mode mismatch')
  assert(report.data !== undefined && Array.isArray(report.data.diagnoses), 'diagnoses missing')
})

await check('api mode extracts public types', async () => {
  const report = await runToolkit(toolkitArgs({ mode: 'api', root: demo.dir, iOwnTheRights: true }))
  assert(report.mode === 'api', 'mode mismatch')
  const markdown = String(report.data?.markdown ?? '')
  assert(markdown.includes('ToolkitDemoMod'), 'public class missing from API doc')
})

await check('gradledeps parses a dependency tree', async () => {
  const text = [
    'runtimeClasspath - Runtime classpath of source set main.',
    '+--- net.neoforged:neoforge:21.1.217',
    '|    +--- com.google.guava:guava:32.1.2-jre',
    '|    \\--- org.slf4j:slf4j-api:2.0.9 (*)',
    '\\--- project :core',
  ].join('\n')
  const report = parseGradleDependencies(text)
  assert(report.configurations.includes('runtimeClasspath'), 'configuration header not captured')
  assert(report.nodes.length === 4, `expected 4 nodes, got ${report.nodes.length}`)
  assert(report.edges.length === 2, `expected 2 edges, got ${report.edges.length}`)
  assert(report.nodes.some((node) => node.label === 'net.neoforged:neoforge' && node.version === '21.1.217'), 'coordinate not parsed')
  assert(report.nodes.some((node) => node.project === true), 'project dependency not marked')
  assert(report.mermaid.startsWith('%% gradle dependency graph'), 'mermaid header missing')
})

await check('gradledeps mode requires text', async () => {
  let code
  try {
    toolkitArgs({ mode: 'gradledeps' })
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_BAD_ARGUMENT', `expected E_BAD_ARGUMENT, got ${code}`)
})

console.log('\n[6] tool registration and end-to-end execute')
await check('toolkit tool registers next to the other two', async () => {
  const names = []
  const sections = []
  const ctx = {
    tools: { register: (tool) => { names.push(tool.name); return () => undefined } },
    get: () => ({ section: (value) => { sections.push(value.name); return () => undefined } }),
    effect: (fn) => { fn(); return () => undefined },
  }
  apply(ctx, normalizeConfig({}))
  assert(names.length === 7, `expected 7 tools, got ${names.join(',')}`)
  assert(names.includes(TOOLKIT_TOOL_NAME), 'toolkit tool not registered')
  assert(names.includes('mc_mod_audit') && names.includes('mc_mod_forward') && names.includes('mc_mod_bridge') && names.includes('mc_mod_workspace'), 'extension tools not registered')
  assert(sections.length === 7, `expected 7 system prompt sections, got ${sections.length}`)
})

await check('enableToolkit false leaves the other two tools', async () => {
  const names = []
  const ctx = {
    tools: { register: (tool) => { names.push(tool.name); return () => undefined } },
    get: () => undefined,
    effect: (fn) => { fn(); return () => undefined },
  }
  apply(ctx, normalizeConfig({ enableToolkit: false }))
  assert(names.length === 6, `expected 6 tools, got ${names.join(',')}`)
  assert(!names.includes(TOOLKIT_TOOL_NAME), 'toolkit should be off')
})

await check('execute runs the toml mode end-to-end', async () => {
  const tool = makeToolkitTool(normalizeConfig({}))
  assert(tool.name === TOOLKIT_TOOL_NAME, 'tool name mismatch')
  const value = await tool.execute({ iUnderstandOriginality: true, mode: 'toml', root: demo.dir, loader: 'neoforge', mcVersion: '1.21.1' }, {})
  assert(value.ok === true, `tool reported not ok: ${JSON.stringify(value.findings ?? []).slice(0, 200)}`)
  assert(value.mode === 'toml', 'mode mismatch')
  assert(typeof value.copyrightNotice === 'string' && value.copyrightNotice.length > 0, 'copyright notice missing')
})

await check('render produces a readable report', async () => {
  const tool = makeToolkitTool(normalizeConfig({}))
  const value = await tool.execute({ iUnderstandOriginality: true, mode: 'textures', root: demo.dir }, {})
  const rendered = tool.output.render({}, value)
  const text = rendered[0].text
  assert(text.includes('### textures'), 'headline missing')
  assert(text.includes('Findings:'), 'counters missing')
  assert(text.includes('> '), 'copyright footer missing')
})

await check('description advertises the modes and limits', async () => {
  for (const keyword of ['migrate', 'gradledeps', 'iUnderstandOriginality', 'no network access']) {
    assert(TOOLKIT_DESCRIPTION.includes(keyword), `description is missing "${keyword}"`)
  }
})

await rm(base, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`- ${failure}`)
  process.exitCode = 1
}
