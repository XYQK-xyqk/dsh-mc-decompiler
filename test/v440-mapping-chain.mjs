#!/usr/bin/env node
/**
 * v4.4.0 — a chained mapping table (intermediary + yarn) must reach the sources.
 *
 * Three real-jar failures motivated this suite, all found on AppleSkin
 * 3.0.6 (fabric, 1.21.1) where a decompile with `rename: true` +
 * `renameContent: true` produced 29 readable-looking files that still said
 * `net.minecraft.class_329` / `method_1738`:
 *
 *  1. `chainTables` overwrote `base.classes` with readable names *before*
 *     resolving member owners, so every chained member kept its middle name;
 *  2. `buildQualifiedMap` read `classes` only, while the middle spelling lives in
 *     `aliases` — the map came out with 50 entries instead of 8245;
 *  3. rewriting the `import` line renamed a class whose bare use sites
 *     (`@Mixin(class_329.class)`, `class_332 context`) were left behind, which
 *     produced output that does not compile.
 *
 * Everything here is synthetic and offline: no jar, no download.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { chainTables } from '../lib/core/mappings.js'
import {
  buildMemberMap,
  buildQualifiedMap,
  renameDecompiledSources,
  rewriteImportedSimpleNames,
  rewriteSourceFile,
} from '../lib/core/rename.js'

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v440-mapping-chain-'))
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

function table(over = {}) {
  return {
    source: 'file',
    format: 'tiny',
    origin: 'test',
    classes: new Map(),
    aliases: new Map(),
    fields: new Map(),
    methods: new Map(),
    stats: { classes: 0, fields: 0, methods: 0 },
    ...over,
  }
}

/** intermediary (official -> intermediary) half of a real Fabric chain. */
function intermediaryTable() {
  return table({
    origin: 'intermediary',
    classes: new Map([
      ['a', 'net/minecraft/class_329'],
      ['b', 'net/minecraft/class_332'],
    ]),
    methods: new Map([['a.a', 'method_1738']]),
    fields: new Map([['a.b', 'field_100']]),
  })
}

/** yarn (intermediary -> named) half. */
function yarnTable() {
  return table({
    origin: 'yarn',
    classes: new Map([
      ['net/minecraft/class_329', 'net/minecraft/client/gui/hud/InGameHud'],
      ['net/minecraft/class_332', 'net/minecraft/client/gui/DrawContext'],
    ]),
    methods: new Map([['net/minecraft/class_329.method_1738', 'getTicks']]),
    fields: new Map([['net/minecraft/class_329.field_100', 'ticks']]),
  })
}

async function writeSource(name, files) {
  const root = path.join(base, name)
  await mkdir(root, { recursive: true })
  for (const [relative, text] of Object.entries(files)) {
    const absolute = path.join(root, relative)
    await mkdir(path.dirname(absolute), { recursive: true })
    await writeFile(absolute, text, 'utf8')
  }
  return root
}

try {
  await check('chainTables chains member names through the middle owner', async () => {
    const chained = chainTables(intermediaryTable(), yarnTable())
    assert.equal(chained.classes.get('a'), 'net/minecraft/client/gui/hud/InGameHud')
    assert.equal(chained.aliases.get('net/minecraft/class_329'), 'net/minecraft/client/gui/hud/InGameHud')
    assert.equal(chained.methods.get('a.a'), 'getTicks')
    assert.equal(chained.fields.get('a.b'), 'ticks')
  })

  await check('chainTables keeps the middle member spelling as an alias', async () => {
    const chained = chainTables(intermediaryTable(), yarnTable())
    assert.equal(chained.methodAliases.get('net/minecraft/class_329.method_1738'), 'getTicks')
    assert.equal(chained.fieldAliases.get('net/minecraft/class_329.field_100'), 'ticks')
  })

  await check('buildMemberMap resolves intermediary names, so method_/field_ are rewritable', async () => {
    const chained = chainTables(intermediaryTable(), yarnTable())
    const map = buildMemberMap(chained)
    assert.equal(map.get('method_1738'), 'getTicks')
    assert.equal(map.get('field_100'), 'ticks')
  })

  await check('an intermediary name with two readable spellings stays untouched', async () => {
    const ambiguousBase = intermediaryTable()
    // Same middle name under two owners — how an override shared by two classes
    // looks in a real table. A bare `method_1738` cannot be resolved safely.
    ambiguousBase.methods.set('b.a', 'method_1738')
    const overlay = yarnTable()
    overlay.methods.set('net/minecraft/class_332.method_1738', 'getTickCount')
    const chained = chainTables(ambiguousBase, overlay)
    assert.equal(chained.methodAliases.get('net/minecraft/class_332.method_1738'), 'getTickCount')
    assert.equal(buildMemberMap(chained).has('method_1738'), false)
  })

  await check('buildQualifiedMap indexes the alias spelling a decompiled jar contains', async () => {
    const chained = chainTables(intermediaryTable(), yarnTable())
    const map = buildQualifiedMap(chained)
    assert.equal(map.get('net.minecraft.class_329'), 'net.minecraft.client.gui.hud.InGameHud')
    assert.equal(map.get('net.minecraft.class_332'), 'net.minecraft.client.gui.DrawContext')
  })

  await check('renameDecompiledSources renames an intermediary-named file and rethemes its declaration', async () => {
    const root = await writeSource('file-rename', {
      'net/minecraft/class_329.java': ['package net.minecraft;', '', 'public class class_329 {', '}', ''].join('\n'),
    })
    const chained = chainTables(intermediaryTable(), yarnTable())
    const result = await renameDecompiledSources(root, chained, { rewriteContent: false })
    assert.equal(result.renamedFiles, 1)
    const moved = await readFile(path.join(root, 'net/minecraft/client/gui/hud/InGameHud.java'), 'utf8')
    assert.match(moved, /package net\.minecraft\.client\.gui\.hud;/)
    assert.match(moved, /public class InGameHud \{/)
    assert.doesNotMatch(moved, /class_329/)
  })

  await check('content rewriting keeps import, bare use sites and member names consistent', async () => {
    const root = await writeSource('content', {
      'com/example/mixin/InGameHudMixin.java': [
        'package com.example.mixin;',
        '',
        'import net.minecraft.class_329;',
        'import net.minecraft.class_332;',
        '',
        '@Mixin(class_329.class)',
        'public class InGameHudMixin {',
        '   private void renderFoodPre(class_332 context) {',
        '      this.some(ctx.method_1738(), InGameHud.ticks);',
        '   }',
        '}',
        '',
      ].join('\n'),
    })
    const chained = chainTables(intermediaryTable(), yarnTable())
    const result = await renameDecompiledSources(root, chained, { rewriteContent: true })
    assert.equal(result.rewrittenFiles, 1)
    const text = await readFile(path.join(root, 'com/example/mixin/InGameHudMixin.java'), 'utf8')
    assert.match(text, /import net\.minecraft\.client\.gui\.hud\.InGameHud;/)
    assert.match(text, /import net\.minecraft\.client\.gui\.DrawContext;/)
    assert.match(text, /@Mixin\(InGameHud\.class\)/)
    assert.match(text, /private void renderFoodPre\(DrawContext context\)/)
    assert.match(text, /ctx\.getTicks\(\)/)
    assert.match(text, /InGameHud\.ticks/)
    assert.doesNotMatch(text, /class_329|class_332|method_1738/)
  })

  await check('rewriteSourceFile reports no SRG-only warning once intermediary members resolve', async () => {
    const root = await writeSource('warn', {
      'com/example/Thing.java': ['package com.example;', '', 'class Thing { int t = x.method_1738(); }', ''].join('\n'),
    })
    const chained = chainTables(intermediaryTable(), yarnTable())
    const result = await rewriteSourceFile(root, chained)
    assert.equal(result.warnings.some((warning) => warning.includes('no SRG-style member names')), false)
    const text = await readFile(path.join(root, 'com/example/Thing.java'), 'utf8')
    assert.match(text, /x\.getTicks\(\)/)
  })

  await check('a readable simple name already imported from elsewhere is left alone and reported', async () => {
    const root = await writeSource('collision', {
      'com/example/Thing.java': [
        'package com.example;',
        '',
        'import com.other.InGameHud;',
        'import net.minecraft.class_329;',
        '',
        'class Thing { InGameHud mine; class_329 theirs; }',
        '',
      ].join('\n'),
    })
    const chained = chainTables(intermediaryTable(), yarnTable())
    const result = await rewriteSourceFile(root, chained)
    const text = await readFile(path.join(root, 'com/example/Thing.java'), 'utf8')
    assert.match(text, /class_329 theirs;/)
    assert.match(text, /import net\.minecraft\.class_329;/)
    assert.equal(result.warnings.some((warning) => warning.includes('collides with import')), true)
  })

  await check('rewriteImportedSimpleNames skips import and package lines', async () => {
    const map = new Map([['net.minecraft.class_329', 'net.minecraft.client.gui.hud.InGameHud']])
    const source = ['package net.minecraft.class_329;', '', 'import net.minecraft.class_329;', '', 'class X extends class_329 {}', ''].join('\n')
    const result = rewriteImportedSimpleNames(source, map)
    assert.match(result.text, /^package net\.minecraft\.class_329;/m)
    assert.match(result.text, /^import net\.minecraft\.class_329;/m)
    assert.match(result.text, /class X extends InGameHud \{\}/)
  })
} finally {
  await rm(base, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
