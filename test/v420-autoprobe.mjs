/**
 * v4.2.0 — autoProbe metadata precision and Gradle multi-loader discovery.
 *
 * Every jar / project tree is synthesized here from plain strings. No
 * third-party artifact is opened and nothing is redistributed.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot =
  process.env.DSH_MC_LIB === undefined ? path.join(here, '..', 'lib') : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v420-autoprobe-'))
const zipper = await load('core/zipper.js')
const { autoProbe } = await load('workspace/autoprobe.js')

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

async function writeJar(relative, entries) {
  const target = path.join(base, relative)
  await mkdir(path.dirname(target), { recursive: true })
  await zipper.writeZip(target, entries)
  return target
}

const CLASS_HEADER = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x41, 0x00, 0x10, 0x0a, 0x00, 0x03, 0x00, 0x0c, 0x07])
const fabricJson = (id, minecraft) =>
  JSON.stringify({ schemaVersion: 1, id, version: '1.0.0', ...(minecraft === undefined ? {} : { depends: { minecraft, fabricloader: '>=0.15.0' } }) })

const forgeToml = (id, range, withForgeDependency = true) =>
  [
    'modLoader="javafml"',
    'loaderVersion="[47,)"',
    'license="MIT"',
    '[[mods]]',
    `modId="${id}"`,
    'version="1.0.0"',
    'displayName="Synthetic Mod"',
    ...(withForgeDependency
      ? [
          `[[dependencies.${id}]]`,
          'modId="forge"',
          'mandatory=true',
          'versionRange="[47,)"',
          'ordering="NONE"',
          'side="BOTH"',
        ]
      : []),
    `[[dependencies.${id}]]`,
    'modId="minecraft"',
    'mandatory=true',
    `versionRange="${range}"`,
    'ordering="NONE"',
    'side="BOTH"',
    '',
  ].join('\n')

const neoforgeToml = (id, range) =>
  [
    'modLoader="javafml"',
    'loaderVersion="[4,)"',
    'license="MIT"',
    '[[mods]]',
    `modId="${id}"`,
    'version="1.0.0"',
    'displayName="Synthetic Neo Mod"',
    `[[dependencies.${id}]]`,
    'modId="neoforge"',
    'type="required"',
    'versionRange="[21.1,)"',
    `[[dependencies.${id}]]`,
    'modId="minecraft"',
    'type="required"',
    `versionRange="${range}"`,
    '',
  ].join('\n')

/* ------------------------------------------------- [fixtures] */

// A Fabric project like ModMenu: no mod_id in gradle.properties, id lives in fabric.mod.json.
await write('projects/single/gradle.properties', 'minecraft_version=26.3\n')
await write('projects/single/build.gradle', "plugins {\n    id 'fabric-loom' version '1.10-SNAPSHOT'\n}\n")
await write('projects/single/src/main/resources/fabric.mod.json', fabricJson('modmenu', '>=26.3'))
await write('projects/single/src/main/java/com/example/modmenu/ModMenu.java', 'package com.example.modmenu;\n\npublic class ModMenu {\n}\n')

// A multi-loader root like Cloth Config: root has no loader plugin and no mod_id.
await write('projects/multi/settings.gradle', "rootProject.name = 'multi'\ninclude 'common', 'fabric', 'forge'\n")
await write('projects/multi/gradle.properties', 'minecraft_version=1.19.1\n')
await write('projects/multi/build.gradle', "allprojects {\n    group = 'com.example.multi'\n}\n")
await write('projects/multi/common/src/main/java/com/example/multi/Common.java', 'package com.example.multi;\n\npublic class Common {\n}\n')
await write('projects/multi/fabric/build.gradle', "plugins {\n    id 'fabric-loom' version '1.7-SNAPSHOT'\n}\n")
await write('projects/multi/fabric/src/main/resources/fabric.mod.json', fabricJson('multi_loader', '>=1.19.1'))
await write('projects/multi/forge/build.gradle', "dependencies {\n    implementation 'net.minecraftforge:forge:1.19.1-47.2.0'\n}\n")
await write('projects/multi/forge/src/main/resources/META-INF/mods.toml', forgeToml('multi_loader', '[1.19.1,1.20)'))

// A multi-loader root without settings.gradle using the `subprojects/` convention.
await write('projects/sub/gradle.properties', 'minecraft_version=1.20.1\n')
await write('projects/sub/build.gradle', "allprojects {\n    group = 'com.example.sub'\n}\n")
await write('projects/sub/subprojects/fabric/build.gradle', "plugins {\n    id 'fabric-loom' version '1.7-SNAPSHOT'\n}\n")
await write('projects/sub/subprojects/fabric/src/main/resources/fabric.mod.json', fabricJson('sub_mod', '>=1.20.1'))
await write('projects/sub/subprojects/neoforge/build.gradle.kts', 'plugins {\n    id("net.neoforged.moddev") version "2.0.0"\n}\n')
await write('projects/sub/subprojects/common/src/main/java/com/example/sub/Common.java', 'package com.example.sub;\n\npublic class Common {\n}\n')

const fabricArrayJar = await writeJar('jars/fabric-array.jar', [
  {
    name: 'fabric.mod.json',
    data: JSON.stringify({
      schemaVersion: 1,
      id: 'array_mod',
      version: '1.0.0',
      depends: { minecraft: ['>=1.21', '>=1.21.1'] },
    }),
  },
  { name: 'com/example/array/Main.class', data: CLASS_HEADER },
])

const forgeRangeJar = await writeJar('jars/forge-range.jar', [
  { name: 'META-INF/mods.toml', data: forgeToml('range_mod', '[1.20,1.20.2)') },
  { name: 'com/example/range/Main.class', data: CLASS_HEADER },
])

const manifestJar = await writeJar('jars/neoforge-manifest.jar', [
  { name: 'META-INF/neoforge.mods.toml', data: neoforgeToml('manifest_mod', '${minecraft_version_range}') },
  {
    name: 'META-INF/MANIFEST.MF',
    data: 'Manifest-Version: 1.0\r\nMinecraft-Version: 1.21.1\r\nImplementation-Title: Manifest Mod\r\nImplementation-Version: 1.0.0\r\n\r\n',
  },
  { name: 'com/example/manifest/Main.class', data: CLASS_HEADER },
])

const mixedMetadataJar = await writeJar('jars/mixed-metadata.jar', [
  { name: 'fabric.mod.json', data: fabricJson('mixed_mod', '>=1.21') },
  { name: 'META-INF/mods.toml', data: forgeToml('mixed_mod', '[1.21.1,1.22)', false) },
  { name: 'com/example/mixed/Main.class', data: CLASS_HEADER },
])

try {
  process.stdout.write('\n[1] Gradle workspace metadata\n')

  await check('single-loader Fabric project reads modId from fabric.mod.json and MC version from gradle.properties', async () => {
    const probe = await autoProbe(path.join(base, 'projects/single'), { cwd: base })
    assert(probe.kind === 'workspace', `expected workspace, got ${probe.kind}`)
    assert(probe.loader === 'fabric', `expected fabric loader, got ${String(probe.loader)}`)
    assert(JSON.stringify(probe.loaders) === JSON.stringify(['fabric']), `expected loaders [fabric], got ${JSON.stringify(probe.loaders)}`)
    assert(probe.modId === 'modmenu', `expected modmenu, got ${String(probe.modId)}`)
    assert(probe.mcVersion === '26.3', `expected 26.3, got ${String(probe.mcVersion)}`)
    assert(probe.mcVersionSource === 'gradle.properties', `expected gradle.properties source, got ${String(probe.mcVersionSource)}`)
  })

  await check('multi-loader settings.gradle root aggregates loaders and resolves the metadata modId', async () => {
    const probe = await autoProbe(path.join(base, 'projects/multi'), { cwd: base })
    assert(probe.kind === 'workspace', `expected workspace, got ${probe.kind}`)
    assert(JSON.stringify(probe.loaders) === JSON.stringify(['fabric', 'forge']), `expected loaders [fabric, forge], got ${JSON.stringify(probe.loaders)}`)
    assert(probe.loader === 'fabric', `expected primary loader fabric, got ${String(probe.loader)}`)
    assert(probe.modId === 'multi_loader', `expected multi_loader, got ${String(probe.modId)}`)
    assert(probe.mcVersion === '1.19.1', `expected 1.19.1, got ${String(probe.mcVersion)}`)
    assert(probe.evidence.some((line) => line.includes('multi-loader project: fabric, forge')), `expected multi-loader evidence, got ${JSON.stringify(probe.evidence)}`)
  })

  await check('multi-loader subprojects/ layout is discovered without settings.gradle', async () => {
    const probe = await autoProbe(path.join(base, 'projects/sub'), { cwd: base })
    assert(probe.kind === 'workspace', `expected workspace, got ${probe.kind}`)
    assert(JSON.stringify(probe.loaders) === JSON.stringify(['fabric', 'neoforge']), `expected loaders [fabric, neoforge], got ${JSON.stringify(probe.loaders)}`)
    assert(probe.loader === 'fabric', `expected primary loader fabric, got ${String(probe.loader)}`)
    assert(probe.modId === 'sub_mod', `expected sub_mod, got ${String(probe.modId)}`)
    assert(probe.mcVersion === '1.20.1', `expected 1.20.1, got ${String(probe.mcVersion)}`)
  })

  process.stdout.write('\n[2] JAR Minecraft version precision\n')

  await check('JAR picks the most precise Fabric dependency constraint from an array', async () => {
    const probe = await autoProbe(fabricArrayJar, { cwd: base })
    assert(probe.kind === 'jar', `expected jar, got ${probe.kind}`)
    assert(probe.loader === 'fabric', `expected fabric, got ${String(probe.loader)}`)
    assert(probe.mcVersion === '1.21.1', `expected 1.21.1, got ${String(probe.mcVersion)}`)
    assert(probe.mcVersionSource === 'metadata', `expected metadata source, got ${String(probe.mcVersionSource)}`)
    assert(probe.modId === 'array_mod', `expected array_mod, got ${String(probe.modId)}`)
    assert(probe.evidence.some((line) => line.includes('fabric.mod.json') && line.includes('1.21.1')), `expected Fabric evidence, got ${JSON.stringify(probe.evidence)}`)
  })

  await check('JAR narrows a narrow Forge range to the patch release it contains', async () => {
    const probe = await autoProbe(forgeRangeJar, { cwd: base })
    assert(probe.loader === 'forge', `expected forge, got ${String(probe.loader)}`)
    assert(probe.mcVersion === '1.20.1', `expected 1.20.1, got ${String(probe.mcVersion)}`)
    assert(probe.modId === 'range_mod', `expected range_mod, got ${String(probe.modId)}`)
    assert(probe.evidence.some((line) => line.includes('range-inferred')), `expected inferred-range evidence, got ${JSON.stringify(probe.evidence)}`)
  })

  await check('JAR reads a Minecraft manifest attribute when loader metadata holds a placeholder', async () => {
    const probe = await autoProbe(manifestJar, { cwd: base })
    assert(probe.loader === 'neoforge', `expected neoforge, got ${String(probe.loader)}`)
    assert(probe.mcVersion === '1.21.1', `expected 1.21.1, got ${String(probe.mcVersion)}`)
    assert(probe.mcVersionSource === 'metadata', `expected metadata source, got ${String(probe.mcVersionSource)}`)
    assert(probe.modId === 'manifest_mod', `expected manifest_mod, got ${String(probe.modId)}`)
    assert(probe.evidence.some((line) => line.includes('META-INF/MANIFEST.MF Minecraft-Version')), `expected manifest evidence, got ${JSON.stringify(probe.evidence)}`)
  })

  await check('JAR collects exact constraints from a secondary metadata file when the detected loader is coarse', async () => {
    const probe = await autoProbe(mixedMetadataJar, { cwd: base })
    assert(probe.loader === 'fabric', `expected detected loader fabric, got ${String(probe.loader)}`)
    assert(probe.mcVersion === '1.21.1', `expected 1.21.1, got ${String(probe.mcVersion)}`)
    assert(probe.evidence.some((line) => line.includes('META-INF/mods.toml') && line.includes('1.21.1')), `expected secondary metadata evidence, got ${JSON.stringify(probe.evidence)}`)
  })
} finally {
  await rm(base, { recursive: true, force: true })
}

process.stdout.write(`\n${passed}/${passed + failed} passed\n`)
if (failed > 0) process.exitCode = 1
