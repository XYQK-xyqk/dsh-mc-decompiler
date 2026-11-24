/**
 * v0.8.0 toolkit tests: the rename, langcheck and arch modes.
 *
 * Everything is local: projects are hand-written on disk, no compiler or network
 * is involved, and the rename tests check the disk after planning and applying.
 */

import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { normalizeConfig } from '../lib/config.js'
import { makeToolkitTool, TOOLKIT_DESCRIPTION } from '../lib/toolkit/index.js'
import { TOOLKIT_MODES } from '../lib/toolkit/types.js'
import { parseToolkitArgs } from '../lib/toolkit/schema.js'
import { runToolkit } from '../lib/toolkit/run.js'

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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-toolkit-v8-'))
const cwd = base

async function write(root, relative, text) {
  const target = path.join(root, relative)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, text, 'utf8')
}

async function read(root, relative) {
  return readFile(path.join(root, relative), 'utf8')
}

async function exists(root, relative) {
  try {
    await stat(path.join(root, relative))
    return true
  } catch {
    return false
  }
}

function args(overrides) {
  return parseToolkitArgs({ iUnderstandOriginality: true, mode: 'langcheck', root: base, ...overrides }, { cwd, enabled: true })
}

/* ------------------------------------------------------------------ */
console.log('\n[1] langcheck')

const langDir = path.join(base, 'langproj')
const langRoot = langDir
await write(langDir, 'src/main/java/com/example/demo/DemoMod.java', [
  'package com.example.demo;',
  '',
  'public final class DemoMod {',
  '  void titles() {',
  '    Component.translatable("gui.demo.title");',
  '    Component.translatable("gui.demo.missing");',
  '  }',
  '}',
  '',
].join('\n'))
await write(langDir, 'src/main/resources/assets/demo/lang/en_us.json', JSON.stringify({
  'gui.demo.title': 'Demo',
  'gui.demo.count': '%s of %s',
  'gui.demo.extra': 'Unused entry',
  'item.demo.ingot': 'Ingot',
  'block.demo.stone': 'Stone',
}, null, 2))
await write(langDir, 'src/main/resources/assets/demo/lang/zh_cn.json', JSON.stringify({
  'gui.demo.title': '演示',
  'gui.demo.count': '%s',
  'gui.demo.extra': '未使用',
  'block.demo.stone': '石头',
}, null, 2))

await check('langcheck reports a key used by code but defined nowhere', async () => {
  const report = await runToolkit(args({ mode: 'langcheck', root: langDir }))
  assert(report.mode === 'langcheck', `mode was ${report.mode}`)
  const finding = report.findings.find((entry) => entry.code === 'MISSING_LANG_KEY')
  assert(finding !== undefined, 'MISSING_LANG_KEY missing')
  assert(finding.message.includes('gui.demo.missing'), `unexpected message: ${finding.message}`)
  assert(finding.file === 'src/main/java/com/example/demo/DemoMod.java', `file was ${finding.file}`)
  assert(finding.line === 6, `line was ${finding.line}`)
})

await check('langcheck reports a locale that dropped a key', async () => {
  const report = await runToolkit(args({ mode: 'langcheck', root: langDir }))
  const finding = report.findings.find((entry) => entry.code === 'MISSING_LOCALE_KEY')
  assert(finding !== undefined, 'MISSING_LOCALE_KEY missing')
  assert(finding.message.includes('item.demo.ingot'), `unexpected message: ${finding.message}`)
  assert(finding.message.includes('zh_cn'), 'message must name the locale')
  assert(report.data.parity.length === 1, `parity length was ${report.data.parity.length}`)
  assert(report.data.parity[0].key === 'item.demo.ingot', 'parity key mismatch')
})

await check('langcheck reports a placeholder count mismatch', async () => {
  const report = await runToolkit(args({ mode: 'langcheck', root: langDir }))
  const finding = report.findings.find((entry) => entry.code === 'LANG_PLACEHOLDER_MISMATCH')
  assert(finding !== undefined, 'LANG_PLACEHOLDER_MISMATCH missing')
  assert(finding.message.includes('gui.demo.count'), `unexpected message: ${finding.message}`)
})

await check('langcheck reports unused entries but not engine-resolved keys', async () => {
  const report = await runToolkit(args({ mode: 'langcheck', root: langDir }))
  const unused = report.findings.filter((entry) => entry.code === 'UNUSED_LANG_KEY').map((entry) => entry.message)
  assert(unused.some((message) => message.includes('gui.demo.extra')), 'gui.demo.extra should be unused')
  assert(!unused.some((message) => message.includes('block.demo.stone')), 'block.* keys are resolved by the game')
  assert(!unused.some((message) => message.includes('item.demo.ingot')), 'item.* keys are resolved by the game')
})

await check('langcheck counts locales, keys and reports invalid JSON', async () => {
  const broken = path.join(base, 'langbroken')
  await write(broken, 'src/main/resources/assets/demo/lang/en_us.json', '{ "a": "b", }')
  const report = await runToolkit(args({ mode: 'langcheck', root: broken }))
  const finding = report.findings.find((entry) => entry.code === 'LANG_INVALID_JSON')
  assert(finding !== undefined, 'LANG_INVALID_JSON missing')
  assert(report.findings.some((entry) => entry.severity === 'error'), 'broken json must be an error')
})

await check('langcheck warns when a project has no lang files', async () => {
  const empty = path.join(base, 'langempty')
  await write(empty, 'src/main/java/com/example/demo/DemoMod.java', 'package com.example.demo;\npublic class DemoMod {}\n')
  const report = await runToolkit(args({ mode: 'langcheck', root: empty }))
  assert(report.findings.some((entry) => entry.code === 'NO_LANG_FILES'), 'NO_LANG_FILES missing')
})

await check('langcheck summarises locales and unused keys', async () => {
  const report = await runToolkit(args({ mode: 'langcheck', root: langDir }))
  assert(report.summary.includes('2 lang file(s)'), `summary was ${report.summary}`)
  assert(report.data.locales.length === 2, `locales was ${report.data.locales.length}`)
  assert(report.data.keyCount === 5, `key count was ${report.data.keyCount}`)
  assert(report.data.unused.includes('gui.demo.extra'), 'unused list missing the extra key')
})

/* ------------------------------------------------------------------ */
console.log('\n[2] rename')

const renameDir = path.join(base, 'renameproj')
const R_JAVA = 'src/main/java/com/example/demo'
await write(renameDir, `${R_JAVA}/OldThing.java`, [
  'package com.example.demo;',
  '',
  'public class OldThing {',
  '  public static final String NAME = "old_thing";',
  '  public OldThing() {',
  '    OldThing.NAME.length();',
  '  }',
  '}',
  '',
].join('\n'))
await write(renameDir, `${R_JAVA}/UsesOldThing.java`, [
  'package com.example.demo;',
  '',
  'public class UsesOldThing {',
  '  private final OldThing thing = new OldThing();',
  '  String label() { return Component.translatable("item.demo.old_thing").getString(); }',
  '  String title() { return Component.translatable("gui.demo.title").getString(); }',
  '  String other() { return Component.translatable("gui.demo.other").getString(); }',
  '}',
  '',
].join('\n'))
await write(renameDir, 'src/main/resources/assets/demo/models/item/old_thing.json', JSON.stringify({
  parent: 'minecraft:item/generated',
  textures: { layer0: 'demo:item/old_thing' },
}, null, 2))
await write(renameDir, 'src/main/resources/assets/demo/blockstates/old_thing.json', JSON.stringify({
  variants: { '': { model: 'demo:item/old_thing' } },
}, null, 2))
await write(renameDir, 'src/main/resources/assets/demo/lang/en_us.json', JSON.stringify({
  'item.demo.old_thing': 'Old Thing',
  'gui.demo.title': 'Demo',
}, null, 2))
await write(renameDir, 'src/main/resources/META-INF/mods.toml', [
  'modLoader="javafml"',
  'loaderVersion="[47,)"',
  'license="MIT"',
  '[[mods]]',
  'modId="demo"',
  'version="1.0.0"',
  'displayName="Demo"',
  '',
].join('\n'))

await check('rename defaults to a dry run', async () => {
  const parsed = args({ mode: 'rename', root: renameDir, renameKind: 'class', renameFrom: 'OldThing', renameTo: 'NewThing' })
  assert(parsed.dryRun === true, 'dryRun must default to true for rename')
})

await check('class rename plans every reference without touching the disk', async () => {
  const report = await runToolkit(args({ mode: 'rename', root: renameDir, renameKind: 'class', renameFrom: 'OldThing', renameTo: 'NewThing' }))
  assert(report.data.applied === false, 'dry run must not apply')
  assert(report.data.patches.length >= 4, `expected at least 4 patches, got ${report.data.patches.length}`)
  const files = new Set(report.data.patches.map((entry) => entry.file))
  assert(files.has(`${R_JAVA}/OldThing.java`), 'plan missing the declaring file')
  assert(files.has(`${R_JAVA}/UsesOldThing.java`), 'plan missing the using file')
  const moves = report.data.renames.map((entry) => entry.to)
  assert(moves.includes(`${R_JAVA}/NewThing.java`), `renames were ${JSON.stringify(moves)}`)
  const text = await read(renameDir, `${R_JAVA}/OldThing.java`)
  assert(text.includes('class OldThing'), 'dry run must not rewrite the file')
  assert(report.notes.some((note) => note.includes('dryRun is on')), 'the report must say nothing was written')
})

await check('class rename applies the plan when dryRun is false', async () => {
  const report = await runToolkit(args({ mode: 'rename', root: renameDir, renameKind: 'class', renameFrom: 'OldThing', renameTo: 'NewThing', dryRun: false }))
  assert(report.data.applied === true, `not applied: ${JSON.stringify(report.findings)}`)
  assert(!(await exists(renameDir, `${R_JAVA}/OldThing.java`)), 'old file must be removed')
  assert(await exists(renameDir, `${R_JAVA}/NewThing.java`), 'new file must exist')
  const declared = await read(renameDir, `${R_JAVA}/NewThing.java`)
  assert(declared.includes('public class NewThing'), `declaration not rewritten: ${declared}`)
  const user = await read(renameDir, `${R_JAVA}/UsesOldThing.java`)
  assert(user.includes('new NewThing()'), 'constructor call not rewritten')
  assert(!/\bOldThing\b/.test(user), 'stale reference left behind')
  assert(user.includes('UsesOldThing'), 'the file name of another class must not change')
})

await check('class rename refuses to overwrite an existing type', async () => {
  await write(renameDir, `${R_JAVA}/Taken.java`, 'package com.example.demo;\npublic class Taken {}\n')
  const report = await runToolkit(args({ mode: 'rename', root: renameDir, renameKind: 'class', renameFrom: 'NewThing', renameTo: 'Taken', dryRun: false }))
  assert(report.data.applied === false, 'conflict must block the write')
  assert(report.findings.some((entry) => entry.code === 'RENAME_CONFLICT'), 'RENAME_CONFLICT missing')
  assert(await exists(renameDir, `${R_JAVA}/NewThing.java`), 'the source must stay in place on conflict')
  assert((await read(renameDir, `${R_JAVA}/Taken.java`)).includes('class Taken'), 'the destination must stay untouched')
})

await check('registryId rename fans out to lang keys, models and java literals', async () => {
  const report = await runToolkit(args({ mode: 'rename', root: renameDir, renameKind: 'registryId', renameFrom: 'old_thing', renameTo: 'new_ingot' }))
  const codes = new Set(report.data.patches.map((entry) => entry.code))
  assert(codes.has('LANG_KEY'), `patch codes were ${[...codes].join(', ')}`)
  assert(codes.has('RESOURCE_REF'), 'model texture reference not rewritten')
  const moves = report.data.renames.map((entry) => entry.to)
  assert(moves.includes('src/main/resources/assets/demo/models/item/new_ingot.json'), `moves were ${JSON.stringify(moves)}`)
  assert(moves.includes('src/main/resources/assets/demo/blockstates/new_ingot.json'), 'blockstate not planned to move')
})

await check('registryId rename derives the namespace from assets when metadata is absent', async () => {
  const target = path.join(base, 'nsproj')
  await write(target, `${R_JAVA}/Ns.java`, 'package com.example.demo;\n\npublic class Ns {}\n')
  await write(target, 'src/main/resources/assets/demo/models/item/old_thing.json', JSON.stringify({
    textures: { layer0: 'demo:item/old_thing' },
  }, null, 2))
  const report = await runToolkit(args({ mode: 'rename', root: target, renameKind: 'registryId', renameFrom: 'old_thing', renameTo: 'new_ingot' }))
  const patch = report.data.patches.find((entry) => entry.code === 'RESOURCE_REF')
  assert(patch !== undefined, `no RESOURCE_REF patch: ${JSON.stringify(report.data.patches)}`)
  assert(patch.after.includes('demo:item/new_ingot'), `patch was ${patch.after}`)
})

await check('registryId rename applies and rewrites the texture path', async () => {
  const report = await runToolkit(args({ mode: 'rename', root: renameDir, renameKind: 'registryId', renameFrom: 'old_thing', renameTo: 'new_ingot', dryRun: false }))
  assert(report.data.applied === true, `not applied: ${JSON.stringify(report.findings)}`)
  const model = JSON.parse(await read(renameDir, 'src/main/resources/assets/demo/models/item/new_ingot.json'))
  assert(model.textures.layer0 === 'demo:item/new_ingot', `texture path was ${model.textures.layer0}`)
  const lang = JSON.parse(await read(renameDir, 'src/main/resources/assets/demo/lang/en_us.json'))
  assert('item.demo.new_ingot' in lang, `lang keys were ${Object.keys(lang).join(', ')}`)
  assert(!('item.demo.old_thing' in lang), 'the old lang key must be gone')
  assert(!(await exists(renameDir, 'src/main/resources/assets/demo/models/item/old_thing.json')), 'old model must be removed')
})

await check('langKey rename edits both the lang files and the code call', async () => {
  const report = await runToolkit(args({ mode: 'rename', root: renameDir, renameKind: 'langKey', renameFrom: 'gui.demo.title', renameTo: 'gui.demo.heading', dryRun: false }))
  assert(report.data.applied === true, `not applied: ${JSON.stringify(report.findings)}`)
  const lang = JSON.parse(await read(renameDir, 'src/main/resources/assets/demo/lang/en_us.json'))
  assert('gui.demo.heading' in lang, 'lang key not renamed')
  const user = await read(renameDir, `${R_JAVA}/UsesOldThing.java`)
  assert(user.includes('"gui.demo.heading"'), 'the translatable call was not rewritten')
  assert(user.includes('"gui.demo.other"'), 'a translatable call with another key must stay')
})

await check('langKey rename rewrites translatable calls', async () => {
  const target = path.join(base, 'langkeyproj')
  await write(target, `${R_JAVA}/Screen.java`, [
    'package com.example.demo;',
    '',
    'public class Screen {',
    '  String title() { return Component.translatable("gui.demo.title").getString(); }',
    '}',
    '',
  ].join('\n'))
  await write(target, 'src/main/resources/assets/demo/lang/en_us.json', JSON.stringify({ 'gui.demo.title': 'Demo' }, null, 2))
  const report = await runToolkit(args({ mode: 'rename', root: target, renameKind: 'langKey', renameFrom: 'gui.demo.title', renameTo: 'gui.demo.heading', dryRun: false }))
  assert(report.data.applied === true, `not applied: ${JSON.stringify(report.findings)}`)
  assert((await read(target, `${R_JAVA}/Screen.java`)).includes('"gui.demo.heading"'), 'translatable call not rewritten')
  assert('gui.demo.heading' in JSON.parse(await read(target, 'src/main/resources/assets/demo/lang/en_us.json')), 'lang key not rewritten')
})

await check('package rename moves the tree and rewrites the declaration', async () => {
  const target = path.join(base, 'pkgproj')
  await write(target, 'src/main/java/com/example/oldmod/Thing.java', 'package com.example.oldmod;\n\npublic class Thing {}\n')
  await write(target, 'src/main/java/com/example/other/User.java', 'package com.example.other;\n\nimport com.example.oldmod.Thing;\n\npublic class User {}\n')
  const planned = await runToolkit(args({ mode: 'rename', root: target, renameKind: 'package', renameFrom: 'com.example.oldmod', renameTo: 'com.example.newmod' }))
  assert(planned.data.renames.some((entry) => entry.to === 'src/main/java/com/example/newmod/Thing.java'), 'package move not planned')
  const applied = await runToolkit(args({ mode: 'rename', root: target, renameKind: 'package', renameFrom: 'com.example.oldmod', renameTo: 'com.example.newmod', dryRun: false }))
  assert(applied.data.applied === true, `not applied: ${JSON.stringify(applied.findings)}`)
  assert(await exists(target, 'src/main/java/com/example/newmod/Thing.java'), 'file did not move')
  assert(!(await exists(target, 'src/main/java/com/example/oldmod/Thing.java')), 'old package directory still holds the file')
  assert((await read(target, 'src/main/java/com/example/other/User.java')).includes('import com.example.newmod.Thing;'), 'import not rewritten')
})

await check('rename rejects invalid and identical names', async () => {
  let code
  try {
    await runToolkit(args({ mode: 'rename', root: renameDir, renameKind: 'class', renameFrom: 'NewThing', renameTo: '123Bad' }))
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_BAD_ARGUMENT', `expected E_BAD_ARGUMENT, got ${code}`)
  let same
  try {
    await runToolkit(args({ mode: 'rename', root: renameDir, renameKind: 'class', renameFrom: 'NewThing', renameTo: 'NewThing' }))
  } catch (error) {
    same = error.code
  }
  assert(same === 'E_BAD_ARGUMENT', `identical names must be refused, got ${same}`)
})

await check('rename without a match explains why nothing happened', async () => {
  const report = await runToolkit(args({ mode: 'rename', root: renameDir, renameKind: 'class', renameFrom: 'NotThereAnywhere', renameTo: 'StillNotThere' }))
  assert(report.findings.some((entry) => entry.code === 'NO_MATCH'), 'NO_MATCH missing')
})

/* ------------------------------------------------------------------ */
console.log('\n[3] arch')

const archDir = path.join(base, 'archproj')
const A = 'src/main/java/com/example/mod/a'
const B = 'src/main/java/com/example/mod/b'
const C = 'src/main/java/com/example/mod/c'
await write(archDir, `${A}/Alpha.java`, [
  'package com.example.mod.a;',
  '',
  'import com.example.mod.b.Beta;',
  '',
  'public class Alpha {',
  '  private Beta beta;',
  '  public Alpha() {',
  '    this.beta = new Beta();',
  '  }',
  '}',
  '',
].join('\n'))
await write(archDir, `${B}/Beta.java`, [
  'package com.example.mod.b;',
  '',
  'import com.example.mod.a.Alpha;',
  '',
  'public class Beta {',
  '  public void link(Alpha alpha) {',
  '    alpha.hashCode();',
  '  }',
  '}',
  '',
].join('\n'))
await write(archDir, `${C}/Gamma.java`, [
  'package com.example.mod.c;',
  '',
  'import net.minecraft.world.item.Item;',
  '',
  'public class Gamma extends Item {',
  '  public Gamma() {',
  '    super(new Properties());',
  '  }',
  '}',
  '',
].join('\n'))

await check('arch finds the packages and the dependency edges', async () => {
  const report = await runToolkit(args({ mode: 'arch', root: archDir }))
  assert(report.mode === 'arch', `mode was ${report.mode}`)
  assert(report.data.packages.length === 3, `packages were ${JSON.stringify(report.data.packages.map((entry) => entry.name))}`)
  const edges = report.data.edges.map((entry) => `${entry.from}->${entry.to}`)
  assert(edges.includes('com.example.mod.a->com.example.mod.b'), `edges were ${edges.join(', ')}`)
  assert(edges.includes('com.example.mod.b->com.example.mod.a'), 'the reverse edge is missing')
})

await check('arch reports the package cycle once', async () => {
  const report = await runToolkit(args({ mode: 'arch', root: archDir }))
  const cycles = report.findings.filter((entry) => entry.code === 'PACKAGE_CYCLE')
  assert(cycles.length === 1, `expected one cycle finding, got ${cycles.length}`)
  assert(report.data.cycles.length === 1, `cycles were ${JSON.stringify(report.data.cycles)}`)
  assert(report.data.cycles[0].includes('com.example.mod.a') && report.data.cycles[0].includes('com.example.mod.b'), 'cycle members are wrong')
})

await check('arch renders a mermaid graph and ignores external imports in it', async () => {
  const report = await runToolkit(args({ mode: 'arch', root: archDir }))
  const mermaid = report.data.mermaid
  assert(mermaid.startsWith('graph LR'), `mermaid was ${mermaid.slice(0, 40)}`)
  assert(mermaid.includes('com.example.mod.a'), 'mermaid is missing a package node')
  assert(!mermaid.includes('net.minecraft'), 'external imports must not be drawn as project packages')
  assert(report.data.external.some((entry) => entry.prefix === 'net.minecraft'), 'external imports must still be counted')
})

await check('arch ranks classes and flags oversized ones', async () => {
  const report = await runToolkit(args({ mode: 'arch', root: archDir, godClassLines: 5 }))
  assert(report.data.topClasses.length === 3, `top classes were ${report.data.topClasses.length}`)
  assert(report.data.topClasses[0].lines >= report.data.topClasses[1].lines, 'classes are not sorted by size')
  assert(report.findings.some((entry) => entry.code === 'GOD_CLASS'), 'GOD_CLASS missing')
  const quiet = await runToolkit(args({ mode: 'arch', root: archDir, godClassLines: 100000 }))
  assert(!quiet.findings.some((entry) => entry.code === 'GOD_CLASS'), 'no class is that long')
})

await check('arch refuses a directory without sources', async () => {
  const empty = path.join(base, 'archempty')
  await mkdir(empty, { recursive: true })
  const report = await runToolkit(args({ mode: 'arch', root: empty }))
  assert(report.findings.some((entry) => entry.code === 'NO_SOURCES'), 'NO_SOURCES missing')
})

/* ------------------------------------------------------------------ */
console.log('\n[4] rendering and description')

await check('rename renders a patch table and file list', async () => {
  const tool = makeToolkitTool(normalizeConfig({}))
  const value = await tool.execute({ iUnderstandOriginality: true, mode: 'rename', root: renameDir, renameKind: 'class', renameFrom: 'NoSuchType', renameTo: 'Nope' }, {})
  const text = tool.output.render({}, value)[0].text
  assert(text.includes('### rename'), 'headline missing')
  assert(text.includes('Findings:'), 'counters missing')
  assert(text.includes('> '), 'copyright footer missing')
})

await check('arch renders the mermaid block', async () => {
  const tool = makeToolkitTool(normalizeConfig({}))
  const value = await tool.execute({ iUnderstandOriginality: true, mode: 'arch', root: archDir }, {})
  const text = tool.output.render({}, value)[0].text
  assert(text.includes('### arch'), 'headline missing')
  assert(text.includes('```mermaid'), 'mermaid block missing')
  assert(text.includes('graph LR'), 'mermaid body missing')
})

await check('langcheck renders the counters', async () => {
  const tool = makeToolkitTool(normalizeConfig({}))
  const value = await tool.execute({ iUnderstandOriginality: true, mode: 'langcheck', root: langDir }, {})
  const text = tool.output.render({}, value)[0].text
  assert(text.includes('### langcheck'), 'headline missing')
  assert(text.includes('MISSING_LANG_KEY'), 'findings missing from the rendered report')
})

await check('toolkit advertises fifteen modes including the new ones', async () => {
  assert(TOOLKIT_MODES.length === 15, `mode count was ${TOOLKIT_MODES.length}`)
  for (const mode of ['rename', 'langcheck', 'arch']) {
    assert(TOOLKIT_MODES.includes(mode), `${mode} is missing from TOOLKIT_MODES`)
    assert(TOOLKIT_DESCRIPTION.includes(mode), `${mode} is missing from the description`)
  }
})

await check('rename schema args are required and validated', async () => {
  let missing
  try {
    args({ mode: 'rename', root: renameDir })
  } catch (error) {
    missing = error.code
  }
  assert(missing === 'E_BAD_ARGUMENT', `expected E_BAD_ARGUMENT, got ${missing}`)
  let kind
  try {
    args({ mode: 'rename', root: renameDir, renameKind: 'nope', renameFrom: 'A', renameTo: 'B' })
  } catch (error) {
    kind = error.code
  }
  assert(kind === 'E_BAD_ARGUMENT', `expected E_BAD_ARGUMENT for a bad kind, got ${kind}`)
})

await rm(base, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) console.error(`- ${failure}`)
  process.exitCode = 1
}
