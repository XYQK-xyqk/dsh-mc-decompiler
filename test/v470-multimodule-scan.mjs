#!/usr/bin/env node
/**
 * v4.7.0 — multi-module Gradle projects must expose their submodule sources and
 * resources to projectSources() and recipe-audit without breaking single-module
 * relative paths or findings.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { parseForwardArgs } from '../lib/forward/schema.js'
import { runForward } from '../lib/forward/run.js'
import { projectSources } from '../lib/forward/engineering/shared.js'

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v470-multimodule-scan-'))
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

async function project(name, files) {
  const root = path.join(base, name)
  await mkdir(root, { recursive: true })
  for (const [relative, text] of Object.entries(files)) {
    const absolute = path.join(root, relative)
    await mkdir(path.dirname(absolute), { recursive: true })
    await writeFile(absolute, text, 'utf8')
  }
  return root
}

const forwardArgs = (raw) =>
  parseForwardArgs({ ...raw }, { cwd: base, enabled: true, engineering: true })

const codes = (report) => report.findings.map((finding) => finding.code)

const recipeJson = (result, ingredient) => JSON.stringify({
  type: 'minecraft:crafting_shaped',
  pattern: ['#'],
  key: { '#': ingredient },
  result,
}, null, 2)

const sharedJava = (packageName, className, registration = '') => [
  `package com.example.${packageName};`,
  `public final class ${className} {`,
  `  static void init() {`,
  ...(registration === '' ? [] : [`    register("${registration}");`]),
  `  }`,
  `}`,
  '',
].join('\n')

const multiRoot = await project('multi', {
  'settings.gradle': [
    "rootProject.name = 'multi'",
    "include 'common', 'fabric', 'Debug', 'NeoForge'",
    '',
  ].join('\n'),
  'gradle.properties': [
    'mod_id=multi',
    'mod_group_id=com.example',
    'mod_version=1.0.0',
    'minecraft_version=1.21.1',
    '',
  ].join('\n'),
  'common/src/main/java/com/example/common/Shared.java': sharedJava('common', 'Shared'),
  'common/src/main/java/com/example/common/ModItems.java': [
    'package com.example.common;',
    'public final class ModItems {',
    '  static void init() {',
    '    register("demo_ingot");',
    '    register("demo_gold");',
    '  }',
    '}',
    '',
  ].join('\n'),
  'fabric/src/main/kotlin/com/example/fabric/FabricEntry.kt': [
    'package com.example.fabric',
    'class FabricEntry',
    '',
  ].join('\n'),
  'Debug/src/main/java/com/example/debug/DebugThing.java': sharedJava('debug', 'DebugThing'),
  'Debug/src/main/resources/data/multi/recipe/diamond_shield_decoration.json': recipeJson(
    { id: 'multi:demo_ingot', count: 1 },
    { item: 'minecraft:diamond' },
  ),
  'Debug/src/main/resources/data/multi/tags/item/demo_materials.json': '{"values":["multi:demo_ingot"]}',
  'fabric/src/main/resources/data/multi/recipe/gold_shield_decoration.json': recipeJson(
    { id: 'multi:demo_gold', count: 1 },
    { tag: '#multi:demo_materials' },
  ),
  'NeoForge/src/main/java/com/example/neoforge/PlatformEntry.java': [
    'package com.example.neoforge;',
    'import net.neoforged.fml.common.Mod;',
    '@Mod("multi")',
    'public final class PlatformEntry {',
    '}',
    '',
  ].join('\n'),
})

try {
  await check('projectSources collects java/kotlin from Gradle submodules within maxFiles, without duplicates, and stops on abort', async () => {
    const sources = await projectSources(multiRoot, 100, undefined)
    const relatives = sources.map((source) => source.relative).sort()
    assert.deepEqual(relatives, [
      'Debug/com/example/debug/DebugThing.java',
      'NeoForge/com/example/neoforge/PlatformEntry.java',
      'common/com/example/common/ModItems.java',
      'common/com/example/common/Shared.java',
      'fabric/com/example/fabric/FabricEntry.kt',
    ])
    assert.equal(new Set(sources.map((source) => path.resolve(source.absolute))).size, sources.length)
    assert.equal(new Set(sources.map((source) => source.relative)).size, sources.length)
    assert.equal(sources.find((source) => source.relative.endsWith('Shared.java'))?.module, 'common')
    assert.equal(sources.find((source) => source.relative.endsWith('FabricEntry.kt'))?.language, 'kotlin')
    assert.equal(sources.some((source) => source.module === undefined), false, 'root has no src/main sources in this fixture')

    const limited = await projectSources(multiRoot, 2, undefined)
    assert.equal(limited.length, 2, `maxFiles=2 returned ${limited.length}`)
    assert.deepEqual(limited.map((source) => source.relative), sources.slice(0, 2).map((source) => source.relative))

    const controller = new AbortController()
    controller.abort()
    assert.deepEqual(await projectSources(multiRoot, 100, controller.signal), [])
  })

  await check('cross-platform-precheck scans submodules without COMPAT_NO_SOURCES or platform-module leak false positives', async () => {
    const report = await runForward(forwardArgs({
      mode: 'cross-platform-precheck',
      root: multiRoot,
      targets: ['neoforge 26.1', 'fabric 1.21.1'],
    }))
    assert.equal(report.ok, true, codes(report).join(','))
    assert.equal(codes(report).includes('COMPAT_NO_SOURCES'), false)
    assert.equal(codes(report).includes('COMPAT_NEOFORGE_LEAK'), false)
    assert.equal(codes(report).includes('COMPAT_TARGET_RISK'), false)
    assert.equal(codes(report).includes('COMPAT_CLEAN'), true, codes(report).join(','))
    assert.match(report.summary, /^0 hazard\(s\) \(0 hard\) across 5 file\(s\)/)
    assert.match(report.notes.join('\n'), /platform-specific Gradle module/)

    const empty = await project('no-sources', { 'settings.gradle': "rootProject.name = 'empty'\n" })
    const missing = await runForward(forwardArgs({ mode: 'cross-platform-precheck', root: empty, targets: ['neoforge 26.1'] }))
    const none = missing.findings.find((finding) => finding.code === 'COMPAT_NO_SOURCES')
    assert.notEqual(none, undefined, codes(missing).join(','))
    assert.match(none.message, /root module or its Gradle submodules/)
    assert.match(none.message, /<module>\/src\/main\/\{java,kotlin\}/)
  })

  await check('recipe-audit finds module recipes, registrations and tags without RECIPE_NONE_FOUND', async () => {
    const report = await runForward(forwardArgs({
      mode: 'recipe-audit',
      root: multiRoot,
      target: 'neoforge 26.1',
    }))
    assert.equal(report.ok, true, codes(report).join(','))
    assert.equal(codes(report).includes('RECIPE_NONE_FOUND'), false)
    assert.equal(codes(report).includes('RECIPE_UNKNOWN_ID'), false, codes(report).join(','))
    assert.equal(codes(report).includes('RECIPE_UNKNOWN_TAG'), false, codes(report).join(','))
    assert.equal(codes(report).includes('RECIPE_CLEAN'), true, codes(report).join(','))
    assert.match(report.summary, /^2 recipe file\(s\)/)
    const recipes = report.data.tables.find((table) => table.title === 'Recipes')
    assert.notEqual(recipes, undefined, 'Recipes table missing')
    const files = recipes.rows.map((row) => row[0]).sort()
    assert.deepEqual(files, [
      'Debug/src/main/resources/data/multi/recipe/diamond_shield_decoration.json',
      'fabric/src/main/resources/data/multi/recipe/gold_shield_decoration.json',
    ])
  })

  await check('single-module projectSources and recipe-audit keep their relative paths and findings', async () => {
    const singleRoot = await project('single', {
      'gradle.properties': [
        'mod_id=single',
        'mod_group_id=com.example',
        'mod_version=1.0.0',
        'minecraft_version=1.20.1',
        '',
      ].join('\n'),
      'src/main/java/com/example/single/A.java': sharedJava('single', 'A'),
      'src/main/java/com/example/single/ModItems.java': [
        'package com.example.single;',
        'public final class ModItems {',
        '  static void init() {',
        '    register("demo_ingot");',
        '    register("demo_block");',
        '  }',
        '}',
        '',
      ].join('\n'),
      'src/main/kotlin/com/example/single/K.kt': [
        'package com.example.single',
        'class K',
        '',
      ].join('\n'),
      'src/main/resources/data/single/recipes/demo_block.json': recipeJson(
        { item: 'single:demo_block', count: 1 },
        { item: 'single:demo_ingot' },
      ),
    })
    const sources = await projectSources(singleRoot, 100, undefined)
    assert.deepEqual(sources.map((source) => source.relative), [
      'com/example/single/A.java',
      'com/example/single/ModItems.java',
      'com/example/single/K.kt',
    ])
    assert.equal(sources.some((source) => 'module' in source), false, 'root sources must not grow a module field')
    assert.deepEqual(Object.keys(sources[0]).sort(), ['absolute', 'language', 'relative', 'text'])
    assert.deepEqual((await projectSources(singleRoot, 2, undefined)).map((source) => source.relative), [
      'com/example/single/A.java',
      'com/example/single/ModItems.java',
    ])

    const report = await runForward(forwardArgs({
      mode: 'recipe-audit',
      root: singleRoot,
      target: 'forge 1.20.1',
    }))
    assert.equal(report.ok, true, codes(report).join(','))
    assert.deepEqual([...new Set(codes(report))].sort(), ['RECIPE_CLEAN'])
    assert.equal(report.data.recipes, 1)
    const recipes = report.data.tables.find((table) => table.title === 'Recipes')
    assert.equal(recipes.rows[0][0], 'single/recipes/demo_block.json')
  })
} finally {
  await rm(base, { recursive: true, force: true })
}

console.log(`\nv4.7.0 multimodule scan: ${passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
