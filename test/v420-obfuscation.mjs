#!/usr/bin/env node
/**
 * v4.2.0 — preflight and obfuscation-pipeline must agree at the boundary.
 *
 * Inventory Profiles Next (Forge 1.20.1) was reported as clean (score 0.22)
 * while the pipeline independently found three layers / difficulty 26
 * (moderate). `needsMapping: false` then skipped mapping attachment and left
 * 932 classes with obfuscated names.
 *
 * Everything below is a class file written byte by byte in this test — no JDK
 * and no third-party jar is needed.
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeConfig } from '../lib/config.js'
import { executeDecompileTool } from '../lib/tool/execute.js'
import { autoProbe } from '../lib/workspace/autoprobe.js'
import { writeZip } from '../lib/core/zipper.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const demoFabric = path.join(here, 'fixtures', 'demo-fabric.jar')
const base = await mkdtemp(path.join(tmpdir(), 'dsh-v420-obf-'))
const cwd = base
process.env.MC_WORKSPACE_HOME = path.join(base, 'ws')

let passed = 0
let failed = 0

async function check(name, body) {
  try {
    await body()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name} — ${error instanceof Error ? error.message : String(error)}`)
  }
}

/* --------------------------------------------------- class file byte builder */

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

class Pool {
  constructor() {
    this.entries = []
    this.next = 1
    this.utf8s = new Map()
    this.classes = new Map()
  }

  push(buffer) {
    this.entries.push(buffer)
    this.next += 1
    return this.next - 1
  }

  utf8(text) {
    const known = this.utf8s.get(text)
    if (known !== undefined) return known
    const index = this.push(Buffer.concat([u1(1), u2(Buffer.byteLength(text)), Buffer.from(text, 'utf8')]))
    this.utf8s.set(text, index)
    return index
  }

  classRef(name) {
    const known = this.classes.get(name)
    if (known !== undefined) return known
    const index = this.push(Buffer.concat([u1(7), u2(this.utf8(name))]))
    this.classes.set(name, index)
    return index
  }

  toBuffer() {
    return Buffer.concat([u2(this.next), ...this.entries])
  }
}

const ACC_PUBLIC = 0x0001
const ACC_STATIC = 0x0008
const ACC_SYNTHETIC = 0x1000

function methodEntry(access, nameIndex, descriptorIndex) {
  return Buffer.concat([u2(access), u2(nameIndex), u2(descriptorIndex), u2(0)])
}

/**
 * One minimal class. Omitting `sourceFile` models an obfuscator stripping debug
 * metadata; `syntheticMethods` adds ACC_SYNTHETIC methods for the pipeline's
 * synthetic-noise layer.
 */
function buildClass({ internalName, sourceFile, syntheticMethods = 0 }) {
  const pool = new Pool()
  const thisClass = pool.classRef(internalName)
  const superClass = pool.classRef('java/lang/Object')
  const methods = []
  for (let index = 0; index < syntheticMethods; index += 1) {
    methods.push(methodEntry(ACC_PUBLIC | ACC_STATIC | ACC_SYNTHETIC, pool.utf8(`hidden${index}`), pool.utf8('()V')))
  }
  const attributes = []
  if (sourceFile !== undefined) {
    const value = pool.utf8(sourceFile)
    attributes.push(Buffer.concat([u2(pool.utf8('SourceFile')), u4(2), u2(value)]))
  }
  return Buffer.concat([
    u4(0xcafebabe),
    u2(0),
    u2(61),
    pool.toBuffer(),
    u2(ACC_PUBLIC | 0x0020), // public super
    u2(thisClass),
    u2(superClass),
    u2(0), // interfaces
    u2(0), // fields
    u2(methods.length),
    ...methods,
    u2(attributes.length),
    ...attributes,
  ])
}

const FORGE_MODS_TOML = `modLoader="javafml"
loaderVersion="[47,)"
license="MIT"

[[mods]]
modId="boundary_mod"
version="1.0.0"
displayName="Boundary Mod"

[[dependencies.boundary_mod]]
    modId="forge"
    mandatory=true
    versionRange="[47,)"
    ordering="NONE"
    side="BOTH"

[[dependencies.boundary_mod]]
    modId="minecraft"
    mandatory=true
    versionRange="[1.20,1.21)"
    ordering="NONE"
    side="BOTH"
`

/** `aa`, `ab`, … — two-letter names that still match the preflight short-name regex. */
const twoLetterName = (index) => {
  const first = String.fromCharCode(97 + (Math.floor(index / 26) % 26))
  const second = String.fromCharCode(97 + (index % 26))
  return `${first}${second}`
}

/**
 * 100 classes, 18 short-named (ratio 0.18: above the 0.10 boundary floor and
 * below the old 0.25 light threshold), the rest readable. `singleCharacter`
 * controls how many of the 18 are one letter (`a`, `b`, …), which is the
 * pipeline's rename trigger. `sourceFile` and `syntheticMethods` choose which
 * other pipeline layers fire.
 */
async function writeBoundaryJar(fileName, { singleCharacter, sourceFile, syntheticMethods }) {
  const jarPath = path.join(base, fileName)
  const entries = [{ name: 'META-INF/mods.toml', data: FORGE_MODS_TOML }]
  for (let index = 0; index < 18; index += 1) {
    const simple = index < singleCharacter ? String.fromCharCode(97 + index) : twoLetterName(index - singleCharacter)
    entries.push({ name: `${simple}.class`, data: buildClass({ internalName: simple, sourceFile, syntheticMethods }) })
  }
  for (let index = 0; index < 82; index += 1) {
    const internal = `com/example/boundary/Readable${String(index).padStart(3, '0')}`
    entries.push({ name: `${internal}.class`, data: buildClass({ internalName: internal, sourceFile, syntheticMethods }) })
  }
  await writeZip(jarPath, entries)
  return jarPath
}

const decompile = (args) => executeDecompileTool({ iOwnTheRights: true, ...args }, { cwd, pluginRoot, config: normalizeConfig({}) })

try {
  let moderateJar

  await check('boundary score with moderate pipeline layers is promoted to lightly-obfuscated', async () => {
    moderateJar = await writeBoundaryJar('moderate.jar', { singleCharacter: 4, sourceFile: undefined, syntheticMethods: 1 })
    const report = await decompile({ mode: 'preflight', jarPath: moderateJar })
    assert.ok(report.preflight, 'preflight report missing')
    const obf = report.preflight.obfuscation
    assert.equal(obf.score, 0.18, `expected ratio 18/100, got ${obf.score}`)
    assert.equal(obf.sampledClasses, 100, 'all class names should be counted, not an 800-entry slice')
    assert.equal(obf.verdict, 'lightly-obfuscated', 'moderate pipeline must not stay clean')
    assert.ok(obf.pipeline, 'pipeline second-opinion summary missing')
    assert.equal(obf.pipeline.band, 'moderate')
    assert.equal(obf.pipeline.difficulty, 26)
    assert.equal(obf.pipeline.layers, 3)
    for (const layer of ['rename', 'metadata-strip', 'synthetic-noise']) assert.ok(obf.pipeline.layerIds.includes(layer), `missing pipeline layer ${layer}`)
    assert.ok(obf.signals.some((signal) => signal.includes('18/100 classes use 1-2 character names')), 'ratio signal missing')
    assert.ok(obf.signals.some((signal) => signal.includes('single-character names')), 'single-character signal missing')
    assert.ok(
      obf.signals.some((signal) => signal.includes('obfuscation-pipeline second opinion') && signal.includes('promoting')),
      'pipeline promotion evidence missing',
    )
    assert.ok(report.preflight.risks.some((risk) => risk.code === 'LIGHTLY_OBFUSCATED'), 'LIGHTLY_OBFUSCATED risk missing')
    assert.ok(report.preflight.recommendation[0].includes('mappingsSource (auto)'), 'recommendation should ask for mappings')
  })

  await check('autoProbe requests mappings for the promoted Forge jar', async () => {
    const probe = await autoProbe(moderateJar, { cwd })
    assert.equal(probe.kind, 'jar')
    assert.equal(probe.loader, 'forge')
    assert.equal(probe.obfuscation.status, 'lightly-obfuscated')
    assert.equal(probe.obfuscation.score, 0.18)
    assert.equal(probe.obfuscation.needsMapping, true)
    assert.equal(probe.suggestedMappingSource, 'srg')
    assert.equal(probe.preflight?.obfuscation.pipeline?.band, 'moderate')
    assert.ok(probe.obfuscation.signals.some((signal) => signal.includes('single-character names')))
  })

  await check('autoProbe exposes the same pipeline summary as preflight', async () => {
    const probe = await autoProbe(moderateJar, { cwd })
    const fromPreflight = probe.preflight?.obfuscation.pipeline
    assert.ok(fromPreflight, 'preflight pipeline summary missing')
    assert.ok(probe.obfuscation.pipeline, 'probe.obfuscation.pipeline missing')
    assert.deepEqual(
      {
        layers: probe.obfuscation.pipeline.layers,
        layerIds: probe.obfuscation.pipeline.layerIds,
        difficulty: probe.obfuscation.pipeline.difficulty,
        band: probe.obfuscation.pipeline.band,
      },
      {
        layers: fromPreflight.layers,
        layerIds: fromPreflight.layerIds,
        difficulty: fromPreflight.difficulty,
        band: fromPreflight.band,
      },
      'probe pipeline summary should match preflight',
    )
  })

  await check('autoProbe pipeline summary is detached from the preflight object', async () => {
    const probe = await autoProbe(moderateJar, { cwd })
    const fromPreflight = probe.preflight?.obfuscation.pipeline
    const fromProbe = probe.obfuscation.pipeline
    assert.ok(fromPreflight && fromProbe, 'pipeline summaries should exist')
    assert.notStrictEqual(fromProbe, fromPreflight, 'pipeline summary should be a copy')
    assert.notStrictEqual(fromProbe.layerIds, fromPreflight.layerIds, 'layerIds should be a fresh array')
    fromProbe.layerIds.push('mutated')
    fromProbe.difficulty = 999
    assert.ok(!fromPreflight.layerIds.includes('mutated'), 'preflight layerIds must stay untouched')
    assert.equal(fromPreflight.difficulty, 26, 'preflight difficulty must stay untouched')
  })

  await check('a light pipeline stack at the same boundary score stays clean', async () => {
    // 18 two-letter names (no single-character rename trigger) + SourceFile kept:
    // only synthetic-noise (weight 8) fires, so the pipeline is light and the jar
    // must NOT be treated as needing mappings. FerriteCore's 8/100 is this shape.
    const cleanJar = await writeBoundaryJar('clean-boundary.jar', {
      singleCharacter: 0,
      sourceFile: 'Boundary.java',
      syntheticMethods: 1,
    })
    const report = await decompile({ mode: 'preflight', jarPath: cleanJar })
    const obf = report.preflight.obfuscation
    assert.equal(obf.score, 0.18)
    assert.equal(obf.verdict, 'clean')
    assert.ok(obf.pipeline, 'boundary check should have run')
    assert.equal(obf.pipeline.band, 'light')
    assert.equal(obf.pipeline.difficulty, 8)
    assert.ok(obf.pipeline.layerIds.includes('synthetic-noise'))
    assert.ok(!obf.pipeline.layerIds.includes('rename'), 'two-letter names alone must not trigger the rename layer')
    assert.ok(obf.signals.some((signal) => signal.includes('keeping clean')), 'clean retention evidence missing')
    assert.ok(!report.preflight.risks.some((risk) => risk.code === 'LIGHTLY_OBFUSCATED'))
    const probe = await autoProbe(cleanJar, { cwd })
    assert.equal(probe.obfuscation.status, 'clean')
    assert.equal(probe.obfuscation.needsMapping, false)
    assert.equal(probe.suggestedMappingSource, null)
  })

  await check('a zero-score clean fixture never enters the boundary check', async () => {
    const probe = await autoProbe(demoFabric, { cwd })
    assert.equal(probe.obfuscation.status, 'clean')
    assert.equal(probe.obfuscation.score, 0)
    assert.equal(probe.obfuscation.needsMapping, false)
    assert.equal(probe.suggestedMappingSource, null)
    assert.equal(probe.preflight?.obfuscation.pipeline, undefined, 'clean zero-score jar should not pay for a full scan')
    assert.equal(probe.obfuscation.pipeline, undefined, 'clean zero-score jar must not report a pipeline summary')
    assert.ok(!probe.obfuscation.signals.some((signal) => signal.includes('obfuscation-pipeline second opinion')))
  })
} finally {
  await rm(base, { recursive: true, force: true })
}

console.log(`\n${passed}/${passed + failed} passed`)
if (failed > 0) process.exit(1)
