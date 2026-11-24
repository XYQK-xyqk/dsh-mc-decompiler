/**
 * v0.6.0 authoring tests: scaffold, snippets, static checks, docs, the
 * originality gate, the target matrix and the optional second tool.
 *
 * No compiler and no network are involved: everything is generated or read
 * locally, so the suite runs in a few seconds.
 */

import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { makeAuthoringTool, AUTHORING_TOOL_NAME } from '../lib/author/index.js'
import { checkProject } from '../lib/author/checker.js'
import { parseAuthorArgs } from '../lib/author/schema.js'
import { generateSnippet } from '../lib/author/snippets.js'
import { resolveTarget } from '../lib/author/targets.js'
import { runAuthoring } from '../lib/author/run.js'
import { apply } from '../lib/index.js'
import { normalizeConfig } from '../lib/config.js'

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

const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-author-'))
const cwd = root

async function args(overrides) {
  return parseAuthorArgs({ iUnderstandOriginality: true, mode: 'scaffold', loader: 'forge', mcVersion: '1.20.1', modId: 'demo_author', packageName: 'com.example.author', ...overrides }, { cwd, enabled: true })
}

console.log('\n[1] originality gate and target matrix')
await check('missing acknowledgement is refused', async () => {
  let code
  try {
    parseAuthorArgs({ mode: 'scaffold', loader: 'forge', mcVersion: '1.20.1' }, { cwd, enabled: true })
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_ORIGINALITY_NOT_CONFIRMED', `expected E_ORIGINALITY_NOT_CONFIRMED, got ${code}`)
})
await check('false acknowledgement is refused', async () => {
  let code
  try {
    parseAuthorArgs({ iUnderstandOriginality: false, mode: 'scaffold', loader: 'forge', mcVersion: '1.20.1' }, { cwd, enabled: true })
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_ORIGINALITY_NOT_CONFIRMED', `expected E_ORIGINALITY_NOT_CONFIRMED, got ${code}`)
})
await check('unsupported target lists the supported matrix', async () => {
  let message
  let code
  try {
    await args({ loader: 'neoforge', mcVersion: '1.19.2' })
  } catch (error) {
    code = error.code
    message = `${error.message} ${error.hint ?? ''}`
  }
  assert(code === 'E_TARGET_UNSUPPORTED', `expected E_TARGET_UNSUPPORTED, got ${code}`)
  assert(message.includes('neoforge 1.21.1'), `hint should list supported targets, got: ${message}`)
})
await check('version matrix pins the current loader builds', async () => {
  const expected = [
    ['forge', '1.20.1', '47.4.28', 17],
    ['neoforge', '1.21.1', '21.1.217', 21],
    ['neoforge', '1.21.11', '21.11.48', 21],
  ]
  for (const [loader, mcVersion, loaderVersion, javaVersion] of expected) {
    const target = resolveTarget(loader, mcVersion)
    assert(target !== undefined, `missing target ${loader} ${mcVersion}`)
    assert(target.loaderVersion === loaderVersion, `${loader} ${mcVersion} expected loader ${loaderVersion}, got ${target.loaderVersion}`)
    assert(target.javaVersion === javaVersion, `${loader} ${mcVersion} expected Java ${javaVersion}, got ${target.javaVersion}`)
  }
})
await check('disabled module is refused', async () => {
  let code
  try {
    parseAuthorArgs({ iUnderstandOriginality: true, mode: 'check', loader: 'forge', mcVersion: '1.20.1' }, { cwd, enabled: false })
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_AUTHORING_DISABLED', `expected E_AUTHORING_DISABLED, got ${code}`)
})
await check('snippet requires a component', async () => {
  let code
  try {
    await args({ mode: 'snippet', modId: 'demo_author', packageName: 'com.example.author' })
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_BAD_ARGUMENT', `expected E_BAD_ARGUMENT, got ${code}`)
})

console.log('\n[2] scaffold: forge 1.20.1')
const forgeDir = path.join(root, 'forge-project')
await check('scaffold writes the expected files', async () => {
  const parsed = await args({ modId: 'demo_author', packageName: 'com.example.author', outputDir: forgeDir })
  const report = await runAuthoring(parsed, { cwd })
  const paths = report.files.map((file) => file.path)
  for (const expected of [
    'build.gradle',
    'settings.gradle',
    'gradle.properties',
    '.gitignore',
    'src/main/resources/META-INF/mods.toml',
    'src/main/java/com/example/author/DemoAuthorMod.java',
    'src/main/java/com/example/author/registry/ModRegistry.java',
    'docs/DEVELOPMENT.md',
    'docs/REGISTRY.md',
  ]) {
    assert(paths.includes(expected), `missing ${expected}; got ${paths.join(', ')}`)
  }
  assert(report.mode === 'scaffold' && report.target.loader === 'forge', 'report target mismatch')
  assert(report.copyrightNotice.length > 10, 'copyright notice missing')
})
await check('forge sources use the Forge API shape', async () => {
  const main = await readFile(path.join(forgeDir, 'src/main/java/com/example/author/DemoAuthorMod.java'), 'utf8')
  assert(main.includes('@Mod(DemoAuthorMod.MOD_ID)'), 'main class should carry @Mod')
  assert(main.includes('FMLJavaModLoadingContext'), 'forge entry point should use FMLJavaModLoadingContext')
  assert(main.includes('public static final String MOD_ID = "demo_author";'), 'MOD_ID should be substituted')
  const registry = await readFile(path.join(forgeDir, 'src/main/java/com/example/author/registry/ModRegistry.java'), 'utf8')
  assert(registry.includes('RegistryObject'), 'forge registry should use RegistryObject')
  assert(registry.includes('ForgeRegistries.BLOCKS'), 'forge registry should use ForgeRegistries')
  assert(!registry.includes('DeferredHolder'), 'forge registry must not use DeferredHolder')
})
await check('mods.toml carries metadata and dependencies', async () => {
  const toml = await readFile(path.join(forgeDir, 'src/main/resources/META-INF/mods.toml'), 'utf8')
  assert(toml.includes('modLoader="javafml"'), 'modLoader missing')
  assert(toml.includes('[[mods]]') && toml.includes('modId="demo_author"'), 'mods section missing')
  assert(toml.includes('modId="forge"') && toml.includes('modId="minecraft"'), 'dependency sections missing')
  assert(toml.includes('${file.jarVersion}'), 'version placeholder should be preserved')
})
await check('gradle files target Java 17 and Forge', async () => {
  const build = await readFile(path.join(forgeDir, 'build.gradle'), 'utf8')
  const props = await readFile(path.join(forgeDir, 'gradle.properties'), 'utf8')
  assert(build.includes("id 'net.minecraftforge.gradle'"), 'forge gradle plugin missing')
  assert(build.includes('JavaLanguageVersion.of(17)'), 'java 17 toolchain missing')
  assert(props.includes('forge_version=47.4.28') && props.includes('minecraft_version=1.20.1'), 'gradle.properties mismatch')
})
await check('scaffold refuses a non-empty directory without overwrite', async () => {
  let code
  try {
    const parsed = await args({ modId: 'demo_author', packageName: 'com.example.author', outputDir: forgeDir })
    await runAuthoring(parsed, { cwd })
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_OUTPUT_EXISTS', `expected E_OUTPUT_EXISTS, got ${code}`)
})

console.log('\n[3] scaffold: neoforge 1.21.1')
const neoDir = path.join(root, 'neo-project')
await check('neoforge scaffold uses NeoForge shape', async () => {
  const parsed = await args({ loader: 'neoforge', mcVersion: '1.21.1', modId: 'demo_neo', packageName: 'com.example.neo', outputDir: neoDir })
  const report = await runAuthoring(parsed, { cwd })
  assert(report.target.javaVersion === 21, 'neoforge 1.21.1 should target Java 21')
  const registry = await readFile(path.join(neoDir, 'src/main/java/com/example/neo/registry/ModRegistry.java'), 'utf8')
  assert(registry.includes('DeferredHolder'), 'neoforge registry should use DeferredHolder')
  assert(registry.includes('Registries.BLOCK'), 'neoforge registry should use Registries.BLOCK')
  const toml = await readFile(path.join(neoDir, 'src/main/resources/META-INF/neoforge.mods.toml'), 'utf8')
  assert(toml.includes('modId="neoforge"'), 'neoforge dependency missing')
  const build = await readFile(path.join(neoDir, 'build.gradle'), 'utf8')
  assert(build.includes('net.neoforged.gradle.userdev'), 'neoforge gradle plugin missing')
  assert(build.includes('neoforge:${neo_version}'), 'neoforge dependency line missing')
})

const neo11Dir = path.join(root, 'neo11-project')
await check('neoforge 1.21.11 scaffold uses the 21.11 line', async () => {
  const parsed = await args({ loader: 'neoforge', mcVersion: '1.21.11', modId: 'demo_neo11', packageName: 'com.example.neo11', outputDir: neo11Dir })
  const report = await runAuthoring(parsed, { cwd })
  assert(report.target.loaderVersion === '21.11.48', `loader version should be 21.11.48, got ${report.target.loaderVersion}`)
  const props = await readFile(path.join(neo11Dir, 'gradle.properties'), 'utf8')
  assert(props.includes('neo_version=21.11.48'), 'gradle.properties should pin neo 21.11.48')
  const toml = await readFile(path.join(neo11Dir, 'src/main/resources/META-INF/neoforge.mods.toml'), 'utf8')
  assert(toml.includes('[21.11,)'), 'toml loaderVersion range should start at 21.11')
  const tag = generateSnippet('tag', { target: parsed.target, modId: 'demo_neo11', packageName: 'com.example.neo11', indent: '    ' })
  assert(tag.files.some((file) => file.path.includes('tags/block')), '1.21.11 tag folder should be singular')
})

console.log('\n[4] snippets: version-specific APIs')
const snippetDir = path.join(root, 'snippets')
await check('block snippet: forge uses new ResourceLocation', async () => {
  const parsed = await args({ mode: 'snippet', component: 'jei', modId: 'demo_author', packageName: 'com.example.author', outputDir: snippetDir, overwrite: true })
  const report = await runAuthoring(parsed, { cwd })
  assert(report.files.length === 1, `expected 1 file, got ${report.files.length}`)
  const source = await readFile(path.join(snippetDir, report.files[0].path), 'utf8')
  assert(source.includes('new ResourceLocation('), 'forge 1.20.1 should construct ResourceLocation directly')
  assert(source.includes('IModPlugin'), 'jei skeleton should implement IModPlugin')
})
await check('block snippet: neoforge 1.21.1 uses the factory', async () => {
  const neo1 = await args({ mode: 'snippet', component: 'jei', loader: 'neoforge', mcVersion: '1.21.1', modId: 'demo_neo', packageName: 'com.example.neo', outputDir: path.join(root, 'snip-neo'), overwrite: true })
  const report = await runAuthoring(neo1, { cwd })
  const source = await readFile(path.join(root, 'snip-neo', report.files[0].path), 'utf8')
  assert(source.includes('ResourceLocation.fromNamespaceAndPath'), '1.21.1 must use fromNamespaceAndPath')
  assert(!source.includes('new ResourceLocation('), '1.21.1 must not call the removed constructor')
})
await check('network snippet differs per loader', async () => {
  const forge = generateSnippet('network', { target: (await args({})).target, modId: 'demo_author', packageName: 'com.example.author', indent: '    ' })
  const neo = generateSnippet('network', { target: (await args({ loader: 'neoforge', mcVersion: '1.21.1' })).target, modId: 'demo_neo', packageName: 'com.example.neo', indent: '    ' })
  const forgeText = forge.files.map((file) => file.content).join('\n')
  const neoText = neo.files.map((file) => file.content).join('\n')
  assert(forgeText.includes('SimpleChannel'), 'forge payload should use SimpleChannel')
  assert(neoText.includes('CustomPacketPayload') && neoText.includes('StreamCodec'), 'neoforge payload should use CustomPacketPayload/StreamCodec')
})
await check('all ten components generate', async () => {
  const kinds = ['block', 'item', 'entity', 'block-entity', 'recipe', 'tag', 'event', 'config', 'network', 'jei']
  const target = (await args({})).target
  for (const kind of kinds) {
    const result = generateSnippet(kind, { target, modId: 'demo_author', packageName: 'com.example.author', indent: '    ' })
    assert(result.files.length > 0, `${kind} produced no files`)
    for (const file of result.files) {
      assert(file.content.length > 0, `${kind} produced an empty file`)
      if (file.path.endsWith('.java')) {
        assert(file.content.includes('package com.example.author'), `${kind} is missing a package declaration`)
        assert(file.content.includes('Target:'), `${kind} is missing the target boundary comment`)
      }
    }
  }
})
await check('snippet keeps existing files unless overwrite is set', async () => {
  await args({ mode: 'snippet', component: 'item', modId: 'demo_author', packageName: 'com.example.author', outputDir: snippetDir, overwrite: true }).then((first) => runAuthoring(first, { cwd }))
  const parsed = await args({ mode: 'snippet', component: 'item', modId: 'demo_author', packageName: 'com.example.author', outputDir: snippetDir })
  const report = await runAuthoring(parsed, { cwd })
  assert(report.files[0].skipped === true, 'existing file should be kept')
})

console.log('\n[5] reference style')
await check('tabs and header are copied from referenceDir', async () => {
  const reference = path.join(root, 'reference')
  await mkdir(reference, { recursive: true })
  await writeFile(
    path.join(reference, 'Existing.java'),
    '/* Copyright (c) 2026 Example. All rights reserved. */\npackage com.example.author;\n\npublic final class Existing {\n\tpublic void run() {\n\t\tint a = 0;\n\t}\n}\n',
    'utf8',
  )
  const parsed = await args({ mode: 'snippet', component: 'item', modId: 'demo_author', packageName: 'com.example.author', outputDir: path.join(root, 'styled'), referenceDir: reference, overwrite: true })
  const report = await runAuthoring(parsed, { cwd })
  const source = await readFile(path.join(root, 'styled', report.files[0].path), 'utf8')
  assert(source.includes('Copyright (c) 2026 Example'), 'header from referenceDir should be reused')
  assert(source.includes('\tpublic'), 'tab indentation should be reused')
})

console.log('\n[6] static checks')
await check('checker finds loader, import brace and placeholder problems', async () => {
  const project = path.join(root, 'broken')
  await mkdir(path.join(project, 'src/main/java/com/example/broken'), { recursive: true })
  await mkdir(path.join(project, 'src/main/resources/META-INF'), { recursive: true })
  await writeFile(path.join(project, 'src/main/resources/META-INF/neoforge.mods.toml'), 'modLoader="javafml"\n', 'utf8')
  await writeFile(
    path.join(project, 'src/main/java/com/example/broken/Broken.java'),
    `package com.example.wrong;

import net.minecraftforge.fml.common.Mod;

public class OtherName {
    public void run() {
        String id = "__MOD_ID__";
        DeferredRegister holder = null;
    }
}`,
    'utf8',
  )
  const parsed = await args({ mode: 'check', loader: 'neoforge', mcVersion: '1.21.1', outputDir: project })
  const report = await runAuthoring(parsed, { cwd })
  const codes = new Set(report.checks.findings.map((finding) => finding.code))
  assert(codes.has('PACKAGE_PATH'), `expected PACKAGE_PATH, got ${[...codes].join(',')}`)
  assert(codes.has('FILE_CLASS_NAME'), 'expected FILE_CLASS_NAME')
  assert(codes.has('LOADER_IMPORT_MISMATCH'), 'expected LOADER_IMPORT_MISMATCH')
  assert(codes.has('TEMPLATE_PLACEHOLDER'), 'expected TEMPLATE_PLACEHOLDER')
  assert(report.checks.errors > 0, 'expected errors')
  for (const finding of report.checks.findings) {
    assert(typeof finding.suggestion === 'string' && finding.suggestion.length > 0, `finding ${finding.code} has no suggestion`)
  }
})
await check('clean scaffold has no errors', async () => {
  const report = await checkProject(neoDir, (await args({ loader: 'neoforge', mcVersion: '1.21.1' })).target)
  assert(report.errors === 0, `expected no errors, got ${report.findings.filter((finding) => finding.severity === 'error').map((finding) => `${finding.code}:${finding.file}`).join('; ')}`)
})
await check('stale ResourceLocation is flagged for 1.21.1', async () => {
  const project = path.join(root, 'stale')
  await mkdir(path.join(project, 'src/main/java/com/example/stale'), { recursive: true })
  await writeFile(
    path.join(project, 'src/main/java/com/example/stale/Stale.java'),
    'package com.example.stale;\n\nimport net.minecraft.resources.ResourceLocation;\n\npublic class Stale {\n    ResourceLocation id = new ResourceLocation("demo", "thing");\n}\n',
    'utf8',
  )
  const report = await checkProject(project, (await args({ loader: 'neoforge', mcVersion: '1.21.1' })).target)
  const codes = report.findings.map((finding) => finding.code)
  assert(codes.includes('STALE_RESOURCELOCATION'), `expected STALE_RESOURCELOCATION, got ${codes.join(',')}`)
})

console.log('\n[7] docs mode')
await check('docs regenerates the registry manifest', async () => {
  const parsed = await args({ mode: 'docs', modId: 'demo_author', packageName: 'com.example.author', outputDir: forgeDir })
  const report = await runAuthoring(parsed, { cwd })
  assert(report.docs.entries.length >= 2, `expected registry entries, got ${report.docs.entries.length}`)
  const registry = await readFile(path.join(forgeDir, 'docs/REGISTRY.md'), 'utf8')
  assert(registry.includes('example_block') && registry.includes('example_item'), 'registry doc should list example entries')
})

console.log('\n[8] tool registration')
await check('authoring tool registers when enabled', async () => {
  const registered = []
  const ctx = {
    tools: { register: (tool) => { registered.push(tool.name); return () => {} } },
    effect: (fn) => { fn() },
    get: () => undefined,
  }
  apply(ctx, { enableAuthoring: true })
  assert(registered.includes(AUTHORING_TOOL_NAME), `expected ${AUTHORING_TOOL_NAME}, got ${registered.join(',')}`)
  assert(registered.includes('decompile_mc_mod_jar'), 'decompiler tool must stay registered')
})
await check('authoring tool is absent when disabled', async () => {
  const registered = []
  const ctx = {
    tools: { register: (tool) => { registered.push(tool.name); return () => {} } },
    effect: (fn) => { fn() },
    get: () => undefined,
  }
  apply(ctx, { enableAuthoring: false })
  assert(!registered.includes(AUTHORING_TOOL_NAME), 'authoring tool should not register when disabled')
  assert(registered.includes('decompile_mc_mod_jar'), 'decompiler tool must still register')
})
await check('tool definition exposes the originality parameter', async () => {
  const tool = makeAuthoringTool(normalizeConfig({}))
  assert(tool.name === AUTHORING_TOOL_NAME, 'tool name mismatch')
  assert(tool.parameters.properties.iUnderstandOriginality !== undefined, 'iUnderstandOriginality parameter missing')
  assert(tool.parameters.required.includes('iUnderstandOriginality'), 'iUnderstandOriginality must be required')
  assert(tool.output.schema !== undefined && typeof tool.output.render === 'function', 'output contract missing')
})
await check('tool executes scaffold end to end', async () => {
  const tool = makeAuthoringTool(normalizeConfig({}))
  const target = path.join(root, 'via-tool')
  const report = await tool.execute(
    { iUnderstandOriginality: true, mode: 'scaffold', loader: 'forge', mcVersion: '1.20.1', modId: 'via_tool', packageName: 'com.example.via', outputDir: target },
    { cwd },
  )
  assert(report.ok === true && report.files.length >= 7, 'scaffold via tool should write files')
  await stat(path.join(target, 'build.gradle'))
})
await check('render produces markdown ending with the notice', async () => {
  const tool = makeAuthoringTool(normalizeConfig({}))
  const report = await tool.execute({ iUnderstandOriginality: true, mode: 'check', loader: 'forge', mcVersion: '1.20.1', outputDir: forgeDir }, { cwd })
  const [part] = tool.output.render({}, report)
  assert(part.text.includes('### author_mc_mod_code'), 'render should start with a heading')
  assert(part.text.includes('原创提示'), 'render should end with the originality notice')
})

await rm(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  console.error('\nFailures:')
  for (const failure of failures) console.error(` - ${failure}`)
  process.exitCode = 1
}
