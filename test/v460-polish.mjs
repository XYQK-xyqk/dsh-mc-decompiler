#!/usr/bin/env node
/**
 * v4.6.0 — coarse Minecraft version hints must give actionable guidance, and
 * the Forge release-line table must not guess past its verified range.
 *
 * Everything here is synthetic and offline: the jars and class files are
 * written by the test itself.
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : `${libRoot}${path.sep}`).href
const load = (relative) => import(new URL(relative, libUrl).href)

const minecraftVersion = await load('core/minecraft-version.js')
const toolExecute = await load('tool/execute.js')
const configModule = await load('config.js')
const zipper = await load('core/zipper.js')
const { ZipArchive } = await load('core/zip.js')

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v460-polish-'))
let passed = 0
let failed = 0

async function check(name, body) {
  try {
    await body()
    passed += 1
    process.stdout.write(`  ok   ${name}\n`)
  } catch (error) {
    failed += 1
    process.stdout.write(`  FAIL ${name}\n         ${error instanceof Error ? error.message : String(error)}\n`)
  }
}

const u1 = (value) => Buffer.from([value & 0xff])
const u2 = (value) => {
  const buffer = Buffer.alloc(2)
  buffer.writeUInt16BE(value & 0xffff)
  return buffer
}
const u4 = (value) => {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32BE(value >>> 0)
  return buffer
}

/** One minimal class file: enough for the preflight name sampler. */
function minimalClass(internalName) {
  const entries = []
  let next = 1
  const utf8 = (text) => {
    const bytes = Buffer.from(text, 'utf8')
    entries.push(Buffer.concat([u1(1), u2(bytes.length), bytes]))
    return next++
  }
  const classRef = (name) => {
    entries.push(Buffer.concat([u1(7), u2(utf8(name))]))
    return next++
  }
  const thisClass = classRef(internalName)
  const superClass = classRef('java/lang/Object')
  return Buffer.concat([
    u4(0xcafebabe),
    u2(0),
    u2(52),
    u2(next),
    ...entries,
    u2(0x0021),
    u2(thisClass),
    u2(superClass),
    u2(0),
    u2(0),
    u2(0),
    u2(0),
  ])
}

const fabricMetadata = `{
  "schemaVersion": 1,
  "id": "polish-demo",
  "version": "1.0.0",
  "depends": { "minecraft": ">1.18", "fabricloader": ">=0.7.0" }
}`

async function fabricJar(fileName, classNames) {
  const jarPath = path.join(base, fileName)
  await zipper.writeZip(jarPath, [
    { name: 'fabric.mod.json', data: fabricMetadata },
    ...classNames.map((internalName) => ({ name: `${internalName}.class`, data: minimalClass(internalName) })),
  ])
  return jarPath
}

async function preflight(jarPath) {
  const report = await toolExecute.executeDecompileTool(
    { target: jarPath, iOwnTheRights: true, mode: 'preflight' },
    {
      cwd: base,
      pluginRoot: path.join(here, '..'),
      config: configModule.normalizeConfig({ taskCacheDir: path.join(base, 'cache') }),
    },
  )
  return report.preflight
}

const forgeToml = (loaderVersion, dependency) => `modLoader="javafml"
loaderVersion="${loaderVersion}"
license="MIT"

[[mods]]
modId="polish-demo"
version="1.0.0"

[[dependencies.polish-demo]]
    modId="forge"
    mandatory=true
    versionRange="${dependency}"
    ordering="NONE"
    side="BOTH"
`

/* ------------------------------------------------------------------ checks */

await check('Forge 68 resolves 26.4.1, 67 resolves 26.4, and 69 is not guessed', async () => {
  for (const [major, expected] of [['67', '26.4'], ['68', '26.4.1'], ['69', undefined]]) {
    const jarPath = path.join(base, `forge-${major}.jar`)
    await zipper.writeZip(jarPath, [
      { name: 'META-INF/mods.toml', data: forgeToml(`[${major},)`, `[${major}.0.0,)`) },
    ])
    const archive = await ZipArchive.open(jarPath)
    try {
      const selected = minecraftVersion.selectMinecraftVersion(await minecraftVersion.collectMinecraftVersionHints(archive))
      assert.equal(selected?.value, expected, `Forge ${major}`)
    } finally {
      await archive.close?.()
    }
  }
})

await check('MC_VERSION_COARSE explains the risk and how to pass mcVersion', async () => {
  const jarPath = await fabricJar('obfuscated-coarse.jar', ['a', 'com/example/mod/Readable'])
  const report = await preflight(jarPath)
  const risk = report.risks.find((entry) => entry.code === 'MC_VERSION_COARSE')
  assert.ok(risk, `missing MC_VERSION_COARSE in ${report.risks.map((entry) => entry.code).join(', ')}`)
  assert.ok(risk.message.includes('Minecraft 1.18'), 'selected value: ' + risk.message)
  assert.ok(risk.message.includes('">1.18"'), 'constraint: ' + risk.message)
  assert.ok(risk.message.includes('fabric.mod.json'), 'source: ' + risk.message)
  assert.ok(risk.message.includes('lower bound or coarse range'), 'bound/coarse reminder: ' + risk.message)
  assert.ok(risk.message.includes('pass mcVersion explicitly to mode="decompile"'), 'explicit mcVersion instruction: ' + risk.message)
  assert.ok(risk.message.includes('too old') && risk.message.includes('obfuscated'), 'consequence: ' + risk.message)
})

await check('recommendation asks for an explicit mcVersion when the jar is not clean', async () => {
  const jarPath = await fabricJar('obfuscated-coarse.jar', ['a', 'com/example/mod/Readable'])
  const report = await preflight(jarPath)
  assert.notEqual(report.obfuscation.verdict, 'clean')
  assert.equal(report.obfuscation.native, false)
  assert.ok(report.recommendation[0].includes('mappingsSource (auto)'), 'keeps mappingsSource hint: ' + report.recommendation[0])
  assert.ok(report.recommendation[0].includes('explicit mcVersion'), 'explicit mcVersion: ' + report.recommendation[0])
  assert.ok(report.recommendation[0].includes('do not rely on the lower bound'), 'lower-bound warning: ' + report.recommendation[0])
})

await check('a clean jar keeps the ordinary recommendation', async () => {
  const jarPath = await fabricJar('clean-coarse.jar', ['com/example/mod/Readable', 'com/example/mod/Helper'])
  const report = await preflight(jarPath)
  assert.equal(report.obfuscation.verdict, 'clean')
  assert.ok(report.risks.some((entry) => entry.code === 'MC_VERSION_COARSE'), 'coarse risk still shown')
  assert.equal(report.recommendation[0], 'Run mode="decompile" to write sources.')
})

await check('a native unobfuscated jar does not get mapping advice', async () => {
  const jarPath = await fabricJar('native-coarse.jar', [
    'net/minecraft/client/Minecraft',
    'net/minecraft/world/level/Level',
    'net/minecraft/server/MinecraftServer',
    'com/example/mod/Readable',
  ])
  const report = await preflight(jarPath)
  assert.equal(report.obfuscation.native, true)
  assert.ok(report.risks.some((entry) => entry.code === 'MC_VERSION_COARSE'), 'coarse risk still shown')
  assert.ok(report.recommendation[0].includes('without mappingsSource'), 'native branch: ' + report.recommendation[0])
  assert.ok(!report.recommendation[0].includes('explicit mcVersion'), 'no mapping advice: ' + report.recommendation[0])
})

await rm(base, { recursive: true, force: true })

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1
