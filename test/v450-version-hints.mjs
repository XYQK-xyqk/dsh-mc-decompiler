#!/usr/bin/env node
/**
 * v4.5.0 — a jar that names only its loader must still resolve a Minecraft
 * version, and a bound must not pass itself off as a target.
 *
 * Two real jars motivated this suite:
 *
 *  1. AppleSkin 2.5.1 (forge, 1.20.1) declares `forge = "[47.0.12,)"` and
 *     nothing else. `collectMinecraftVersionHints` returned no hint at all, so
 *     `mappingsSource: "auto"` failed with E_MAPPINGS_MISSING and left 152
 *     `m_` / 43 `f_` SRG names in 19 files. Forge's release line pins the game
 *     version (47 is 1.20.1) and NeoForge spells it out (21.1.199 is 1.21.1).
 *  2. Trinkets 3.10.0 (fabric, 1.21.1) declares `minecraft = ">1.18"`, the
 *     minimum it tolerates. Reading that as the target downloads 1.18
 *     mappings for a 1.21.1 jar — which looks like a broken rename rather than
 *     the wrong table, so the report has to say what it did.
 *
 * Everything here is synthetic and offline: the jars are written by the test.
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
const toolSchema = await load('tool/schema.js')
const toolExecute = await load('tool/execute.js')
const configModule = await load('config.js')
const zipper = await load('core/zipper.js')
const { ZipArchive } = await load('core/zip.js')

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v450-version-hints-'))
let passed = 0
let failed = 0

async function check(name, body) {
  try {
    await body()
    passed += 1
    process.stdout.write(`  ok   ${name}\n`)
  } catch (error) {
    failed += 1
    process.stdout.write(`  FAIL ${name}\n         ${error.message}\n`)
  }
}

/** Write a jar whose only metadata is `entries`, then read its hints back. */
async function hintsFor(name, entries) {
  const jarPath = path.join(base, name)
  await zipper.writeZip(jarPath, entries)
  const archive = await ZipArchive.open(jarPath)
  try {
    return await minecraftVersion.collectMinecraftVersionHints(archive)
  } finally {
    await archive.close?.()
  }
}

const forgeToml = (loaderVersion, dependency) => `modLoader="javafml"
loaderVersion="${loaderVersion}"
license="MIT"

[[mods]]
modId="appleskin"
version="2.5.1"

[[dependencies.appleskin]]
    modId="forge"
    mandatory=true
    versionRange="${dependency}"
    ordering="NONE"
    side="BOTH"
`

const selectedFrom = (hints) => minecraftVersion.selectMinecraftVersion(hints)

/* ------------------------------------------------------------------ fixtures */

await check('a Forge release line resolves the game version', async () => {
  const hints = await hintsFor('forge-line.jar', [
    { name: 'META-INF/mods.toml', data: forgeToml('[47,)', '[47.0.12,)') },
  ])
  const selected = selectedFrom(hints)
  assert.equal(selected?.value, '1.20.1', 'forge 47 is 1.20.1')
  assert.equal(selected?.kind, 'loader-derived')
})

await check('a Forge jar that also pins minecraft keeps the explicit pin', async () => {
  const toml = forgeToml('[47,)', '[47.1.0,)').replace(
    '[[dependencies.appleskin]]',
    `[[dependencies.appleskin]]
    modId="minecraft"
    mandatory=true
    versionRange="[1.20,1.20.2)"
    ordering="NONE"
    side="BOTH"

[[dependencies.appleskin]]`,
  )
  const hints = await hintsFor('forge-pinned.jar', [{ name: 'META-INF/mods.toml', data: toml }])
  const selected = selectedFrom(hints)
  assert.equal(selected?.value, '1.20.1', 'the 1.20.1 inferred from [1.20,1.20.2) wins')
})

await check('a NeoForge build number spells out the game version', async () => {
  const toml = `modLoader="javafml"
loaderVersion="[2,)"
license="LGPL-3.0-only"

[[mods]]
modId="kubejs"
version="2101.7.2"

[[dependencies.kubejs]]
    modId="neoforge"
    mandatory=true
    versionRange="[21.1.199,)"
    ordering="NONE"
    side="BOTH"
`
  const hints = await hintsFor('neoforge.jar', [{ name: 'META-INF/neoforge.mods.toml', data: toml }])
  const selected = selectedFrom(hints)
  assert.equal(selected?.value, '1.21.1', 'neoforge 21.1.199 is 1.21.1')
  assert.equal(selected?.kind, 'loader-derived')
})

await check('NeoForge 26.x keeps its own numbering', async () => {
  const hints = await hintsFor('neoforge-26.jar', [
    {
      name: 'META-INF/neoforge.mods.toml',
      data: `modLoader="javafml"\nloaderVersion="[1,)"\nlicense="MIT"\n\n[[mods]]\nmodId="demo"\nversion="1.0"\n\n[[dependencies.demo]]\n    modId="neoforge"\n    versionRange="[26.4.1.7-beta,)"\n`,
    },
  ])
  assert.equal(selectedFrom(hints)?.value, '26.4.1', '26.4.1.7-beta is 26.4.1')
})

await check('a release line that served two versions yields no hint', async () => {
  // Forge 49.0.x is 1.20.3 and 49.2.x is 1.20.4; guessing would download the
  // wrong table half the time, so the line is absent on purpose.
  const hints = await hintsFor('forge-49.jar', [
    { name: 'META-INF/mods.toml', data: forgeToml('[49,)', '[49.0.30,)') },
  ])
  assert.equal(selectedFrom(hints), undefined, 'no hint rather than a coin flip')
})

await check('a Fabric jar never derives a version from its loader', async () => {
  const hints = await hintsFor('fabric-loader-only.jar', [
    {
      name: 'fabric.mod.json',
      data: JSON.stringify({ schemaVersion: 1, id: 'demo', version: '1.0.0', depends: { fabricloader: '>=0.15.0' } }),
    },
  ])
  assert.equal(selectedFrom(hints), undefined, 'fabricloader numbering is independent of the game')
})

/* ------------------------------------------------------------- coarse hints  */

await check('a minimum bound is reported as coarse, a release as exact', () => {
  assert.equal(minecraftVersion.isCoarseMinecraftVersionHint('lower-bound-exclusive'), true)
  assert.equal(minecraftVersion.isCoarseMinecraftVersionHint('lower-bound'), true)
  assert.equal(minecraftVersion.isCoarseMinecraftVersionHint('wildcard'), true)
  assert.equal(minecraftVersion.isCoarseMinecraftVersionHint('loose'), true)
  assert.equal(minecraftVersion.isCoarseMinecraftVersionHint('exact'), false)
  assert.equal(minecraftVersion.isCoarseMinecraftVersionHint('loader-derived'), false)
  assert.equal(minecraftVersion.isCoarseMinecraftVersionHint('range-inferred'), false)
})

await check('preflight flags a bound it had to trust', async () => {
  const jarPath = path.join(base, 'trinkets-like.jar')
  await zipper.writeZip(jarPath, [
    {
      name: 'fabric.mod.json',
      data: JSON.stringify({
        schemaVersion: 1,
        id: 'trinkets',
        version: '3.10.0',
        depends: { minecraft: '>1.18', fabricloader: '>=0.7.0' },
      }),
    },
  ])
  const report = await toolExecute.executeDecompileTool(
    { target: jarPath, iOwnTheRights: true, mode: 'preflight' },
    {
      cwd: base,
      pluginRoot: path.join(here, '..'),
      config: configModule.normalizeConfig({ taskCacheDir: path.join(base, 'cache') }),
    },
  )
  const codes = report.preflight.risks.map((risk) => risk.code)
  assert.ok(codes.includes('MC_VERSION_COARSE'), `expected MC_VERSION_COARSE, got ${codes.join(',')}`)
  assert.equal(report.preflight.declaredMinecraftVersion, '>1.18')
})

/* ------------------------------------------------------------------- cleanup */

await rm(base, { recursive: true, force: true })

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1
