#!/usr/bin/env node
/**
 * Headless test for the 2026-11 feature round:
 *   - Quilt loader detection
 *   - class structure preview (mode: "structure")
 *   - offline mapping parsing (tiny v2 / tsrg) and deobfuscated renaming
 *   - source search (mode: "search")
 *
 * Everything runs against the self-authored fixture jars in test/fixtures and
 * local mapping files written into a temp dir — no network access.
 */

import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { makeTool } from '../lib/index.js'
import { normalizeConfig } from '../lib/config.js'
import { buildSrgReadable, loadMappings, parseProguard, parseTsrg, remapClass, remapDescriptor } from '../lib/core/mappings.js'
import { findPlaceholders, stripPlaceholder } from '../lib/core/loader.js'
import { buildMemberMap, buildOwnerMemberMap, rewriteMemberNames, rewriteMixinAnnotationStrings, rewriteOwnerMembers } from '../lib/core/rename.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const fabricJar = path.join(here, 'fixtures', 'demo-fabric.jar')
const quiltJar = path.join(here, 'fixtures', 'demo-quilt.jar')

const tool = makeTool(normalizeConfig({}), pluginRoot)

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

async function expectError(name, args, code) {
  try {
    await tool.execute(args, { cwd: pluginRoot })
    check(name, false, 'expected the call to throw')
  } catch (error) {
    check(name, error?.code === code, `got code ${String(error?.code)}: ${error?.message}`)
  }
}

// A realistic tiny v2 file: indented member rows and a descriptor column.
const TINY_V2 = [
  'tiny\t2\t0\tofficial\tnamed',
  'c\tcom/example/demo/DemoMod\tcom/example/renamed/ReadableMod',
  '\tf\tLjava/util/List;\tlog\tentries',
  '\tm\t()I\tchecksum\ttotalChecksum',
  '\tm\t(I)Ljava/lang/String;\tdescribe\texplain',
  'c\tcom/example/demo/mixin/ServerPlayerMixin\tcom/example/renamed/ReadableMixin',
  '\tm\t()V\ttick\ttickServer',
  '',
].join('\n')

// A three-namespace tiny v2: Fabric refmaps point at the intermediary name
// (`net/minecraft/class_310`) while the table itself is keyed by the official
// name (`a`), so both spellings have to resolve.
const TINY_V2_THREE = [
  'tiny\t2\t0\tofficial\tintermediary\tnamed',
  'c\ta\tnet/minecraft/class_310\tnet/minecraft/client/MinecraftClient',
  '',
].join('\n')

const TSRG = [
  'net/minecraft/server/level/ServerPlayer net/minecraft/server/level/Player',
  '\ttick tickServer ()V',
  '\tfield_1 counter I',
  '',
].join('\n')

async function collectJava(dir) {
  const out = []
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.name.endsWith('.java')) out.push(path.relative(dir, full).split(path.sep).join('/'))
    }
  }
  await walk(dir)
  return out
}

async function main() {
  process.stdout.write(`plugin root: ${pluginRoot}\n\n`)

  process.stdout.write('[1] Quilt loader detection\n')
  const quilt = await tool.execute({ iOwnTheRights: true, jarPath: quiltJar, mode: 'inspect' }, { cwd: pluginRoot })
  check('loader is quilt', quilt.loader.type === 'quilt', quilt.loader.type)
  check('quilt detection is high confidence', quilt.loader.confidence === 'high', quilt.loader.confidence)
  check('quilt.mod.json mod id parsed', quilt.metadata?.modId === 'demo_quilt_fixture', quilt.metadata?.modId)
  check('quilt contributor becomes author', (quilt.metadata?.authors ?? []).includes('DSH'), JSON.stringify(quilt.metadata?.authors))
  check('quilt depends versions parsed', quilt.metadata?.dependencies?.minecraft === '>=1.20.1', JSON.stringify(quilt.metadata?.dependencies))
  check('quilt mixin config declared', (quilt.metadata?.declaredMixinConfigs ?? []).includes('demo.quilt.mixins.json'), JSON.stringify(quilt.metadata?.declaredMixinConfigs))
  check('quilt mixin config found in jar', (quilt.mixins?.configurations ?? []).some((config) => config.file === 'demo.quilt.mixins.json'), JSON.stringify((quilt.mixins?.configurations ?? []).map((config) => config.file)))
  check(
    'mixin target read from @Mixin even without a refmap',
    (quilt.mixins?.targets ?? []).some((target) => target.targetClass === 'net.minecraft.server.level.ServerPlayer'),
    JSON.stringify(quilt.mixins?.targets),
  )

  process.stdout.write('\n[2] class structure preview\n')
  const structure = await tool.execute({ iOwnTheRights: true, jarPath: fabricJar, mode: 'structure' }, { cwd: pluginRoot })
  const classes = structure.structure?.classes ?? []
  const demo = classes.find((entry) => entry.name === 'com.example.demo.DemoMod')
  check('mode is reported as structure', structure.mode === 'structure', structure.mode)
  check('structure finds the fixture class', demo !== undefined, classes.map((entry) => entry.name).join(','))
  check('DemoMod is final', (demo?.modifiers ?? []).includes('final'), JSON.stringify(demo?.modifiers))
  check('DemoMod implements Runnable', (demo?.interfaces ?? []).includes('java.lang.Runnable'), JSON.stringify(demo?.interfaces))
  check('methods are rendered with descriptors', (demo?.methods ?? []).some((method) => /describe\(int\)/.test(method)), JSON.stringify(demo?.methods))
  check('static method keeps the static modifier', (demo?.methods ?? []).some((method) => /static.*describe/.test(method)), JSON.stringify(demo?.methods))
  check('structure mode writes nothing', structure.output === undefined)

  // Vineflower 1.12 does not create package folders for `--folder` + `-only`,
  // so the tool pre-creates them. This fails loudly on Windows without that.
  process.stdout.write('\n[2b] only + folder output\n')
  const onlyDir = await mkdtemp(path.join(tmpdir(), 'dsh-mc-only-'))
  const onlyRun = await tool.execute(
    {
      iOwnTheRights: true,
      jarPath: fabricJar,
      mode: 'decompile',
      outputDir: onlyDir,
      overwrite: true,
      only: ['com/example/demo/DemoMod'],
      threads: 2,
    },
    { cwd: pluginRoot },
  )
  const onlyFiles = await collectJava(onlyDir)
  check('only + folder run succeeds', onlyRun.ok === true, JSON.stringify(onlyRun.warnings))
  check('only keeps the requested class', onlyFiles.includes('com/example/demo/DemoMod.java'), JSON.stringify(onlyFiles))
  check('only run writes a single class', onlyFiles.length === 1, JSON.stringify(onlyFiles))
  await rm(onlyDir, { recursive: true, force: true })

  const mixinView = await tool.execute(
    { iOwnTheRights: true, jarPath: fabricJar, mode: 'structure', className: 'ServerPlayerMixin' },
    { cwd: pluginRoot },
  )
  const mixinClass = (mixinView.structure?.classes ?? [])[0]
  check('className filter narrows the result', (mixinView.structure?.classes ?? []).length === 1, String((mixinView.structure?.classes ?? []).length))
  check(
    '@Mixin targets read from the class file',
    (mixinClass?.mixinTargets ?? []).includes('net.minecraft.server.level.ServerPlayer'),
    JSON.stringify(mixinClass?.mixinTargets),
  )

  process.stdout.write('\n[3] mapping parsing (offline)\n')
  const workDir = await mkdtemp(path.join(tmpdir(), 'mcdecomp-features-'))
  const tinyPath = path.join(workDir, 'fixture.tiny')
  await writeFile(tinyPath, TINY_V2, 'utf8')
  const tsrgPath = path.join(workDir, 'fixture.tsrg')
  await writeFile(tsrgPath, TSRG, 'utf8')

  const table = await loadMappings({ source: 'file', path: tinyPath })
  check('tiny v2 class mapped', table.classes.get('com/example/demo/DemoMod') === 'com/example/renamed/ReadableMod', table.classes.get('com/example/demo/DemoMod'))
  check('tiny v2 method mapped (descriptor column)', table.methods.get('com/example/demo/DemoMod.checksum') === 'totalChecksum', table.methods.get('com/example/demo/DemoMod.checksum'))
  check('tiny v2 field mapped', table.fields.get('com/example/demo/DemoMod.log') === 'entries', table.fields.get('com/example/demo/DemoMod.log'))
  check('tiny v2 stats counted', table.stats.classes === 2 && table.stats.methods >= 2 && table.stats.fields === 1, JSON.stringify(table.stats))

  const threePath = path.join(workDir, 'three.tiny')
  await writeFile(threePath, TINY_V2_THREE, 'utf8')
  const three = await loadMappings({ source: 'file', path: threePath })
  check('tiny v2 official key mapped', three.classes.get('a') === 'net/minecraft/client/MinecraftClient', three.classes.get('a'))
  check(
    'tiny v2 intermediary spelling resolves (refmap target)',
    remapClass(three, 'net/minecraft/class_310') === 'net.minecraft.client.MinecraftClient',
    remapClass(three, 'net/minecraft/class_310'),
  )
  check('tiny v2 stats ignore alias keys', three.stats.classes === 1, JSON.stringify(three.stats))
  check(
    'member descriptors are remapped too',
    remapDescriptor(three, '(Lnet/minecraft/class_310;)V') === '(Lnet/minecraft/client/MinecraftClient;)V',
    remapDescriptor(three, '(Lnet/minecraft/class_310;)V'),
  )

  const tsrg = await loadMappings({ source: 'file', path: tsrgPath })
  check('tsrg class mapped', tsrg.classes.get('net/minecraft/server/level/ServerPlayer') === 'net/minecraft/server/level/Player', tsrg.classes.get('net/minecraft/server/level/ServerPlayer'))
  check('tsrg method mapped', tsrg.methods.get('net/minecraft/server/level/ServerPlayer.tick') === 'tickServer', tsrg.methods.get('net/minecraft/server/level/ServerPlayer.tick'))
  const direct = parseTsrg('a/A b/B\n\tf x\n', { source: 'file', format: 'tsrg', origin: 'inline', classes: new Map(), aliases: new Map(), fields: new Map(), methods: new Map(), stats: { classes: 0, fields: 0, methods: 0 } })
  check('parseTsrg works standalone', direct.classes.get('a/A') === 'b/B', direct.classes.get('a/A'))
  await expectError('mappingsSource file without path is refused', { iOwnTheRights: true, jarPath: fabricJar, mode: 'inspect', mappingsSource: 'file' }, 'E_MAPPINGS_MISSING')

  process.stdout.write('\n[4] decompile + rename + content rewrite\n')
  const outputDir = path.join(workDir, 'sources')
  const renamed = await tool.execute(
    {
      iOwnTheRights: true,
      jarPath: fabricJar,
      mode: 'decompile',
      outputDir,
      mappingsSource: 'file',
      mappingsPath: tinyPath,
      renameContent: true,
    },
    { cwd: pluginRoot },
  )
  const files = await collectJava(outputDir)
  check('mapping summary reported', renamed.mappings?.source === 'file', JSON.stringify(renamed.mappings?.source))
  check('renamed file count reported', (renamed.mappings?.renamedFiles ?? 0) >= 1, String(renamed.mappings?.renamedFiles))
  check('renamed class moved to the readable path', files.includes('com/example/renamed/ReadableMod.java'), files.join(','))
  check('old obfuscated path is gone', !files.includes('com/example/demo/DemoMod.java'), files.join(','))
  check('mixin class renamed too', files.includes('com/example/renamed/ReadableMixin.java'), files.join(','))
  const readable = await readFile(path.join(outputDir, 'com/example/renamed/ReadableMod.java'), 'utf8')
  check('declaration rewritten to the readable name', readable.includes('class ReadableMod'), readable.split('\n').find((line) => line.includes('class ')) ?? '')
  check('package rewritten with the file move', readable.includes('package com.example.renamed'), readable.split('\n').find((line) => line.startsWith('package')) ?? '')
  check('content rewriting reported', (renamed.mappings?.rewrittenFiles ?? 0) >= 1, String(renamed.mappings?.rewrittenFiles))

  process.stdout.write('\n[5] source search\n')
  const hits = await tool.execute(
    { iOwnTheRights: true, jarPath: fabricJar, mode: 'search', outputDir, query: 'switch' },
    { cwd: pluginRoot },
  )
  check('search reports matches', (hits.search?.matches ?? 0) >= 1, String(hits.search?.matches))
  check('search hits carry file and line', (hits.search?.hits ?? []).every((hit) => hit.file.endsWith('.java') && hit.line >= 1))
  check('search mode is reported', hits.mode === 'search', hits.mode)

  const regexHits = await tool.execute(
    { iOwnTheRights: true, jarPath: fabricJar, mode: 'search', outputDir, query: 'class\\s+Readable\\w+', regex: true },
    { cwd: pluginRoot },
  )
  check('regex search matches the renamed class', (regexHits.search?.matches ?? 0) >= 1, String(regexHits.search?.matches))
  check('search renders a markdown section', /Search/.test(tool.output.render({}, hits)[0].text))

  await expectError('search without a query is refused', { iOwnTheRights: true, jarPath: fabricJar, mode: 'search', outputDir }, 'E_BAD_ARGUMENT')
  await expectError('unknown mode is refused', { iOwnTheRights: true, jarPath: fabricJar, mode: 'nope' }, 'E_BAD_ARGUMENT')

  process.stdout.write('\n[6] rendering new report sections\n')
  const structureText = tool.output.render({}, structure)[0].text
  check('structure section rendered', structureText.includes('**Structure**'), structureText.slice(0, 80))
  check('structure render lists methods', structureText.includes('describe(int)'))
  const quiltText = tool.output.render({}, quilt)[0].text
  check('quilt loader shown in the dossier', /quilt/i.test(quiltText))
  const renamedText = tool.output.render({}, renamed)[0].text
  check('mappings section rendered', renamedText.includes('**Mappings**'), renamedText.slice(0, 80))
  check('rename samples rendered', /ReadableMod/.test(renamedText))

  process.stdout.write('\n[7] unresolved Gradle placeholders in mods.toml\n')
  check('placeholder version is treated as unknown', stripPlaceholder('${minecraft_version_range}') === undefined)
  check('a real version range survives', stripPlaceholder('[1.20,1.21)') === '[1.20,1.21)')
  check('undefined stays undefined', stripPlaceholder(undefined) === undefined)
  check(
    'placeholders are collected and de-duplicated',
    JSON.stringify(findPlaceholders(['x ${a}', '${a} ${b}', undefined])) === '["${a}","${b}"]',
    JSON.stringify(findPlaceholders(['x ${a}', '${a} ${b}', undefined])),
  )
  check('clean values report no placeholders', findPlaceholders(['[1.20,1.21)', undefined]).length === 0)

  process.stdout.write('\n[8] SRG member-name rewriting\n')
  const srgTable = {
    source: 'srg',
    format: 'tsrg',
    origin: 'inline',
    classes: new Map([['net/minecraft/world/entity/LivingEntity', 'net/minecraft/world/entity/LivingEntity']]),
    fields: new Map([
      ['net/minecraft/world/entity/LivingEntity.f_12345_', 'walkAnimationSpeed'],
      ['net/minecraft/world/entity/Entity.f_12345_', 'walkAnimationSpeed'],
      ['net/minecraft/world/entity/Entity.f_99999_', 'uniqueA'],
      ['net/minecraft/world/entity/Mob.f_99999_', 'uniqueB'],
    ]),
    methods: new Map([['net/minecraft/world/entity/LivingEntity.m_233381_', 'setBoneVisible']]),
    aliases: new Map(),
    stats: { classes: 1, fields: 4, methods: 1 },
  }
  const memberMap = buildMemberMap(srgTable)
  check('unique SRG method mapped', memberMap.get('m_233381_') === 'setBoneVisible', String(memberMap.get('m_233381_')))
  check('SRG field agreed on by two owners mapped', memberMap.get('f_12345_') === 'walkAnimationSpeed', String(memberMap.get('f_12345_')))
  check('ambiguous SRG name is skipped', memberMap.has('f_99999_') === false, String(memberMap.get('f_99999_')))
  const memberText = rewriteMemberNames(
    'this.m_233381_(root, true); int a = this.f_12345_; int b = this.f_99999_; String s = "m_233381_";',
    memberMap,
  )
  check('member call rewritten', memberText.text.includes('this.setBoneVisible(root, true)'), memberText.text)
  check('ambiguous member left alone', memberText.text.includes('this.f_99999_'), memberText.text)
  check('member rewrite is token-scoped', memberText.text.includes('"m_233381_"'), memberText.text)
  check('member rewrite count reported', memberText.replacements === 2, String(memberText.replacements))

  // [9] obf -> SRG -> readable composition (mcp_config TSRG + Mojang mappings)
  const emptyMapping = (source, format) => ({
    source,
    format,
    origin: 'test',
    classes: new Map(),
    fields: new Map(),
    methods: new Map(),
    aliases: new Map(),
    stats: { classes: 0, fields: 0, methods: 0 },
  })
  const tsrgRaw = parseTsrg(
    'tsrg2 obf srg id\na net/minecraft/src/C_1_ 1\n\tb f_10_ 10\n\tc ()V m_20_ 20',
    emptyMapping('srg', 'tsrg'),
  )
  check('tsrg2 class parsed', tsrgRaw.classes.get('a') === 'net/minecraft/src/C_1_', String(tsrgRaw.classes.get('a')))
  check('tsrg2 field row parsed', tsrgRaw.fields.get('a.b') === 'f_10_', String(tsrgRaw.fields.get('a.b')))
  check('tsrg2 method row skips descriptor', tsrgRaw.methods.get('a.c') === 'm_20_', String(tsrgRaw.methods.get('a.c')))

  const officialRaw = parseProguard(
    'net.minecraft.world.entity.Entity -> a:\n\tint bob -> b\n\tvoid tick() -> c',
    emptyMapping('mojang', 'proguard'),
  )
  const composed = buildSrgReadable(tsrgRaw, officialRaw)
  check('srg composition keeps class readable', composed.classes.get('net/minecraft/src/C_1_') === 'net/minecraft/world/entity/Entity', String(composed.classes.get('net/minecraft/src/C_1_')))
  check('srg composition keys fields by srg name', composed.fields.get('net/minecraft/src/C_1_.f_10_') === 'bob', String(composed.fields.get('net/minecraft/src/C_1_.f_10_')))
  check('srg composition maps methods', composed.methods.get('net/minecraft/src/C_1_.m_20_') === 'tick', String(composed.methods.get('net/minecraft/src/C_1_.m_20_')))
  check('composed table feeds member rewriting', buildMemberMap(composed).get('m_20_') === 'tick', String(buildMemberMap(composed).get('m_20_')))

  // Overloads share an obf name (`a`), so only the descriptor-exact pass can
  // tell `texOffs(int,int)` from `mirror()`; the ambiguous `owner.name` pass
  // would keep just one of them.
  const overloadSrg = parseTsrg(
    'tsrg2 obf srg id\na net/minecraft/src/C_1_ 1\n\te (II)La; m_1_ 1\n\te ()La; m_2_ 2',
    emptyMapping('srg', 'tsrg'),
  )
  const overloadOfficial = parseProguard(
    'net.minecraft.world.entity.Entity -> a:\n\tnet.minecraft.world.entity.Entity texOffs(int,int) -> e\n\tnet.minecraft.world.entity.Entity mirror() -> e',
    emptyMapping('mojang', 'proguard'),
  )
  const overloadComposed = buildSrgReadable(overloadSrg, overloadOfficial)
  check('overloads map by descriptor', overloadComposed.methods.get('net/minecraft/src/C_1_.m_1_') === 'texOffs', String(overloadComposed.methods.get('net/minecraft/src/C_1_.m_1_')))
  check('overloads keep both readable names', overloadComposed.methods.get('net/minecraft/src/C_1_.m_2_') === 'mirror', String(overloadComposed.methods.get('net/minecraft/src/C_1_.m_2_')))

  const syntheticTable = emptyMapping('srg', 'tsrg')
  syntheticTable.classes.set('a', 'net/minecraft/src/C_1_')
  syntheticTable.methods.set('net/minecraft/src/C_1_.m_99_', 'lambda$addAnimation$0')
  check('synthetic lambda names are not rewritten', buildMemberMap(syntheticTable).has('m_99_') === false, String(buildMemberMap(syntheticTable).get('m_99_')))

  // [10] owner-qualified member rewriting (SRG names repeat across owners)
  const ownerTable = emptyMapping('srg', 'tsrg')
  ownerTable.classes.set('net/minecraft/src/C_1_', 'com/example/Foo')
  ownerTable.classes.set('net/minecraft/src/C_2_', 'com/example/Bar')
  ownerTable.methods.set('net/minecraft/src/C_1_.m_20_', 'tick')
  ownerTable.methods.set('net/minecraft/src/C_2_.m_20_', 'tock')
  const ownerMap = buildOwnerMemberMap(ownerTable)
  check('owner map qualifies by readable owner', ownerMap.get('com.example.Bar.m_20_') === 'tock', String(ownerMap.get('com.example.Bar.m_20_')))
  const ownerText = rewriteOwnerMembers(
    'import com.example.Bar;\nimport com.example.Foo;\nFoo.m_20_(); Bar.m_20_(); this.m_20_(); int a = m_20_; String s = "Foo.m_20_";',
    ownerMap,
    'com.example.Foo',
  )
  check('qualified call rewritten by owner', ownerText.text.includes('Foo.tick()'), ownerText.text)
  check('same SRG name resolves per owner', ownerText.text.includes('Bar.tock()'), ownerText.text)
  check('this.call rewritten from self owner', ownerText.text.includes('this.tick()'), ownerText.text)
  check('unqualified call rewritten from self owner', ownerText.text.includes('int a = tick;'), ownerText.text)
  check('owner rewrite skips string literals', ownerText.text.includes('"Foo.m_20_"'), ownerText.text)
  check('owner rewrite count reported', ownerText.replacements === 4, String(ownerText.replacements))

  // [11] mixin annotation strings (SRG member refs live inside literals)
  const mixinMembers = new Map([
    ['m_6081_', 'canEnchant'],
    ['m_20_', 'tick'],
  ])
  const mixinOwners = new Map([['net.minecraft.world.item.enchantment.Enchantment.m_6081_', 'canEnchant']])
  const mixinSource = [
    '@Inject(method = {"canEnchant", "m_6081_"}, at = @At("RETURN"), remap = false, cancellable = true)',
    '@Inject(method = "m_20_", at = @At("HEAD"))',
    '@Accessor("m_6081_")',
    '@Inject(method = "Lnet/minecraft/world/item/enchantment/Enchantment;m_6081_(Lnet/minecraft/world/item/ItemStack;)Z")',
    'String key = "m_6081_";',
  ].join('\n')
  const mixinAuto = rewriteMixinAnnotationStrings(mixinSource, mixinMembers, mixinOwners)
  check('mixin string rewritten when remap is default', mixinAuto.text.includes('method = "tick"'), mixinAuto.text)
  check('mixin string kept when remap = false', mixinAuto.text.includes('{"canEnchant", "m_6081_"}'), mixinAuto.text)
  check('mixin remap=false annotation counted as skipped', mixinAuto.skipped === 1, String(mixinAuto.skipped))
  check('positional @Accessor value rewritten', mixinAuto.text.includes('@Accessor("canEnchant")'), mixinAuto.text)
  check(
    'qualified mixin target rewritten with owner map',
    mixinAuto.text.includes('Lnet/minecraft/world/item/enchantment/Enchantment;canEnchant('),
    mixinAuto.text,
  )
  check('reflection string outside annotations untouched', mixinAuto.text.includes('String key = "m_6081_";'), mixinAuto.text)
  const mixinForced = rewriteMixinAnnotationStrings(mixinSource, mixinMembers, mixinOwners, { force: true })
  check('force rewrites remap=false literals too', mixinForced.text.includes('method = {"canEnchant"}'), mixinForced.text)
  check('renamed duplicates are collapsed', mixinForced.text.includes('"canEnchant", "canEnchant"') === false, mixinForced.text)
  check('force reports no skipped annotations', mixinForced.skipped === 0, String(mixinForced.skipped))
  check('mixin rewrite count reported', mixinAuto.replacements === 3, String(mixinAuto.replacements))
  const mixinNever = rewriteMixinAnnotationStrings(mixinSource, mixinMembers, mixinOwners)
  check('mixin pass leaves unrelated strings alone', mixinNever.text.includes('"Lnet/minecraft/world/item/enchantment/Enchantment;"') === false, mixinNever.text)

  await rm(workDir, { recursive: true, force: true })

  process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exitCode = 1
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? `${error.stack ?? error.message}` : String(error)}\n`)
  process.exitCode = 1
})
