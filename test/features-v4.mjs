#!/usr/bin/env node
/**
 * Headless test for the 2026-11 "v0.4.0" round:
 *   1  encryption-aware preflight + decompile gate (E_JAR_PROTECTED)
 *   2  batch pause / resume (queue itself is covered by features-advanced)
 *   3  mod dependency extraction (Fabric / Forge)
 *   4  tiny / tsrg / mcp (csv alias) mapping loading
 *   5  two-jar source diff
 *   6  UML export (PlantUML + Markdown)
 *   7  whole-tree keyword search (covered by features.mjs, re-checked here)
 *   8  resource extraction (covered by features-advanced.mjs)
 *   9  metadata viewer (fabric.mod.json / mods.toml)
 *  10  layered zip packaging (sources / resources / meta)
 *  11  persistent history log
 *  12  redundant-source slimming
 *
 * Runs against self-authored fixture jars; no network access.
 */

import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeConfig } from '../lib/config.js'
import { appendHistory, readHistory } from '../lib/core/history.js'
import { applyAliases, parseCsvAliases } from '../lib/core/mappings.js'
import { ZipArchive } from '../lib/core/zip.js'
import { slimSources } from '../lib/core/slim.js'
import { writeZip } from '../lib/core/zipper.js'
import { executeDecompileTool } from '../lib/tool/execute.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const fabricJar = path.join(here, 'fixtures', 'demo-fabric.jar')
const forgeJar = path.join(here, 'fixtures', 'demo-forge.jar')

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

async function exists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function zipEntries(jarPath) {
  const archive = await ZipArchive.open(jarPath, {})
  try {
    return archive.entries.map((entry) => entry.name)
  } finally {
    await archive.close()
  }
}

async function main() {
  const workDir = await mkdtemp(path.join(tmpdir(), 'dsh-mc-v4-'))
  const config = normalizeConfig({ outputRoot: workDir, includeResources: true, javaPath: process.env.JAVA_HOME ?? '' })

  const run = (args) =>
    executeDecompileTool({ iOwnTheRights: true, ...args }, { cwd: workDir, pluginRoot, config })

  try {
    // ---------------------------------------------------------------- [1] encryption
    process.stdout.write('\n[1] encryption gate\n')
    const fake = Buffer.alloc(4096)
    for (let i = 0; i < fake.length; i += 1) fake[i] = (i * 37 + 11) & 0xff
    fake.write('NOT-A-CLASS-FILE', 0, 'utf8')
    const encryptedJar = path.join(workDir, 'encrypted.jar')
    await writeZip(encryptedJar, [
      { name: 'fabric.mod.json', data: Buffer.from(JSON.stringify({ schemaVersion: 1, id: 'locked_mod', version: '1.0.0' })) },
      { name: 'com/locked/Secret.class', data: fake },
    ])

    const preflight = await run({ jarPath: encryptedJar, mode: 'preflight' })
    check('preflight verdict encrypted', preflight.encryption?.verdict === 'encrypted', preflight.encryption?.verdict)
    check('preflight bad class magic counted', (preflight.encryption?.badClassMagic ?? 0) >= 1)
    check('preflight reports a risk', (preflight.preflight?.risks ?? []).some((risk) => risk.level === 'high'))

    let blocked
    try {
      await run({ jarPath: encryptedJar, mode: 'decompile', outputDir: path.join(workDir, 'encrypted-out') })
    } catch (error) {
      blocked = error
    }
    check('decompile is blocked', blocked?.code === 'E_JAR_PROTECTED', blocked?.code)
    check('block message explains why', /encrypt|protected|packer/i.test(String(blocked?.message ?? '')))

    // ---------------------------------------------------------------- [2] batch pause
    process.stdout.write('\n[2] batch pause/resume\n')
    const batch = await run({
      jarPath: fabricJar,
      mode: 'batch',
      jobs: [fabricJar, forgeJar],
      batchConcurrency: 1,
      outputDir: path.join(workDir, 'batches'),
    })
    check('batch created with two jobs', batch.batch?.total === 2, String(batch.batch?.total))
    const paused = await run({
      mode: 'batch-control',
      batchId: batch.batch?.id,
      batchAction: 'pause',
      outputDir: path.join(workDir, 'batches'),
    })
    check('batch control pause accepted', paused.batch?.paused === true || paused.batch?.status === 'paused' || paused.ok === true)
    const resumed = await run({
      mode: 'batch-control',
      batchId: batch.batch?.id,
      batchAction: 'resume',
      outputDir: path.join(workDir, 'batches'),
    })
    check('batch control resume accepted', resumed.batch?.paused === false || resumed.ok === true)

    // ---------------------------------------------------------------- [3] dependencies
    process.stdout.write('\n[3] mod dependencies\n')
    const fabricDeps = await run({ jarPath: fabricJar, mode: 'dependencies' })
    const fabricIds = (fabricDeps.dependencies?.entries ?? []).map((entry) => entry.id)
    check('fabric dependencies parsed', fabricDeps.dependencies?.total > 0, String(fabricDeps.dependencies?.total))
    check('fabric dependency includes minecraft', fabricIds.includes('minecraft'), fabricIds.join(','))
    check('fabric dependency includes fabricloader', fabricIds.includes('fabricloader'), fabricIds.join(','))

    const forgeDeps = await run({ jarPath: forgeJar, mode: 'dependencies' })
    const forgeIds = (forgeDeps.dependencies?.entries ?? []).map((entry) => entry.id)
    check('forge dependencies parsed', forgeDeps.dependencies?.total > 0, String(forgeDeps.dependencies?.total))
    check('forge dependency includes minecraft', forgeIds.includes('minecraft'), forgeIds.join(','))

    // ---------------------------------------------------------------- [4] mappings
    process.stdout.write('\n[4] mapping formats\n')
    const table = {
      source: 'srg',
      format: 'tsrg',
      origin: 'inline-test',
      classes: new Map([['a', 'net/minecraft/world/Foo']]),
      fields: new Map([['a.b', 'f_10_']]),
      methods: new Map([['a.c', 'm_20_']]),
      stats: { classes: 1, fields: 1, methods: 1 },
    }
    const aliases = parseCsvAliases('searge,name,side,desc\nf_10_,thing,0,\nm_20_,doIt,0,\n', 'field')
    check('mcp csv alias parsed', aliases.get('f_10_') === 'thing', String(aliases.get('f_10_')))
    const applied = applyAliases(table, { fields: aliases })
    check('mcp alias applied to table', applied.fields.get('a.b') === 'thing', String(applied.fields.get('a.b')))

    const tinyFile = path.join(workDir, 'inline.tiny')
    await writeFile(tinyFile, 'v1\tofficial\tnamed\nCLASS\ta\tnet/minecraft/class_1\n')
    const tinyJar = await run({
      jarPath: fabricJar,
      mode: 'inspect',
      mappingsSource: 'file',
      mappingsPath: tinyFile,
    })
    check('tiny mapping file accepted', tinyJar.mappings?.format === 'tiny', String(tinyJar.mappings?.format))

    // ---------------------------------------------------------------- [5] diff two jars
    process.stdout.write('\n[5] source diff\n')
    const tree = path.join(workDir, 'tree')
    const decompiled = await run({ jarPath: fabricJar, mode: 'decompile', outputDir: tree, decompiler: 'vineflower' })
    check('decompile produced sources', (decompiled.output?.filesWritten ?? 0) > 0)
    const rightTree = path.join(workDir, 'tree-right')
    await cp(tree, rightTree, { recursive: true })
    const demoFile = path.join(rightTree, 'com', 'example', 'demo', 'DemoMod.java')
    await writeFile(demoFile, `${await readFile(demoFile, 'utf8')}\n// edited for the diff test\n`)
    const diff = await run({
      jarPath: fabricJar,
      mode: 'diff',
      compareWith: rightTree,
      outputDir: tree,
    })
    check('diff compared files', (diff.diff?.filesCompared ?? 0) > 0, String(diff.diff?.filesCompared))
    check('diff detected the edited file', (diff.diff?.changed ?? 0) >= 1, String(diff.diff?.changed))
    check('diff wrote html', diff.diff?.htmlPath !== undefined && (await exists(diff.diff.htmlPath)))

    // ---------------------------------------------------------------- [6] UML export
    process.stdout.write('\n[6] UML export\n')
    const umlDir = path.join(workDir, 'uml')
    const uml = await run({ jarPath: fabricJar, mode: 'uml', outputDir: umlDir, umlFormat: 'both' })
    check('uml classes collected', (uml.uml?.classes ?? 0) > 0, String(uml.uml?.classes))
    check('uml plantuml written', uml.uml?.plantUmlPath !== undefined && (await exists(uml.uml.plantUmlPath)))
    check('uml markdown written', uml.uml?.markdownPath !== undefined && (await exists(uml.uml.markdownPath)))
    const puml = await readFile(uml.uml.plantUmlPath, 'utf8')
    check('plantuml has dialect markers', puml.includes('@startuml') && puml.includes('@enduml'))
    check('plantuml shows the demo class', /DemoMod/.test(puml))

    // ---------------------------------------------------------------- [7] keyword search
    process.stdout.write('\n[7] source search\n')
    const hit = await run({ jarPath: fabricJar, mode: 'search', outputDir: tree, query: 'DemoMod' })
    check('search finds the class name', (hit.search?.matches ?? 0) > 0, String(hit.search?.matches))

    // ---------------------------------------------------------------- [8] resources
    process.stdout.write('\n[8] resource extraction\n')
    const res = await run({ jarPath: fabricJar, mode: 'resources', outputDir: path.join(workDir, 'res'), resourceTypes: ['lang', 'json'] })
    check('resources matched', (res.resources?.matched ?? 0) > 0, String(res.resources?.matched))

    // ---------------------------------------------------------------- [9] metadata viewer
    process.stdout.write('\n[9] metadata viewer\n')
    const meta = await run({ jarPath: fabricJar, mode: 'metadata', outputDir: path.join(workDir, 'meta') })
    check('metadata loader detected', meta.metadataView?.loader === 'fabric', String(meta.metadataView?.loader))
    check('metadata lists fields', (meta.metadataView?.fields ?? []).length > 0)
    check('metadata markdown written', meta.metadataView?.markdownPath !== undefined && (await exists(meta.metadataView.markdownPath)))
    const metaMd = await readFile(meta.metadataView.markdownPath, 'utf8')
    check('metadata markdown has a table', metaMd.includes('|'))

    // ---------------------------------------------------------------- [10] packaging
    process.stdout.write('\n[10] layered packaging\n')
    const zipPath = path.join(workDir, 'bundle.zip')
    const pack = await run({
      jarPath: fabricJar,
      mode: 'package',
      outputDir: tree,
      packagePath: zipPath,
      includeResources: true,
    })
    check('package zip created', (await exists(zipPath)) && (pack.package?.entries ?? 0) > 0, String(pack.package?.entries))
    const packedNames = await zipEntries(zipPath)
    check('zip has sources layer', packedNames.some((name) => name.startsWith('sources/')))
    check('zip has resources layer', packedNames.some((name) => name.startsWith('resources/')))
    check('zip has meta layer', packedNames.some((name) => name.startsWith('meta/')))
    check('zip has metadata report', packedNames.includes('meta/metadata.md'))

    // ---------------------------------------------------------------- [11] history log
    process.stdout.write('\n[11] history log\n')
    const historyFile = path.join(workDir, 'history.jsonl')
    await appendHistory(historyFile, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'inspect',
      ok: true,
      jarPath: fabricJar,
      durationMs: 12,
    })
    const hist = await readHistory(historyFile)
    check('history total counted', hist.total === 1, String(hist.total))
    check('history entry keeps mode', hist.entries[0]?.mode === 'inspect', String(hist.entries[0]?.mode))

    const historyMode = await executeDecompileTool(
      { iOwnTheRights: true, mode: 'history', historyLimit: 5 },
      { cwd: workDir, pluginRoot, config: normalizeConfig({ historyLogPath: historyFile }) },
    )
    check('history mode reads the log', historyMode.history?.total === 1, String(historyMode.history?.total))

    // ---------------------------------------------------------------- [12] slim
    process.stdout.write('\n[12] source slimming\n')
    const slimTree = path.join(workDir, 'slim')
    await mkdir(path.join(slimTree, 'com', 'x'), { recursive: true })
    await writeFile(path.join(slimTree, 'com', 'x', 'package-info.java'), 'package com.x;\n')
    await writeFile(path.join(slimTree, 'com', 'x', 'Empty.java'), '\n\n')
    await writeFile(path.join(slimTree, 'com', 'x', 'A.java'), 'package com.x;\npublic class A { int value() { return 1; } }\n')
    await writeFile(path.join(slimTree, 'com', 'x', 'Copy.java'), 'package com.x;\npublic class A { int value() { return 1; } }\n')
    const slim = await slimSources(slimTree, {})
    check('slim removed redundant files', slim.removed >= 3, String(slim.removed))
    check('slim reports bytes freed', slim.bytesFreed > 0)
    check('slim keeps one real class', slim.kept >= 1, String(slim.kept))
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }

  process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  process.stderr.write(`${error?.stack ?? error}\n`)
  process.exit(1)
})
