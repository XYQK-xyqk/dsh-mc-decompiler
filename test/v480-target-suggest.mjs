#!/usr/bin/env node
/**
 * v4.8.0 — nearest supported forward target suggestions for
 * PIPELINE_FORWARD_TARGET_UNSUPPORTED. Every project tree here is synthesized
 * from plain strings; nothing third-party is opened or downloaded.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { FORWARD_TARGETS, suggestForwardTarget } from '../lib/forward/types.js'
import { parseWorkspaceArgs } from '../lib/workspace/schema.js'
import { runWorkspace } from '../lib/workspace/run.js'

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v480-target-suggest-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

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

const workspaceArgs = (raw) => parseWorkspaceArgs({ ...raw }, { cwd: base, enabled: true })

const fabricJson = (id, minecraft) =>
  JSON.stringify({
    schemaVersion: 1,
    id,
    version: '1.0.0',
    ...(minecraft === undefined ? {} : { depends: { minecraft, fabricloader: '>=0.15.0' } }),
  })

const forgeToml = (id, range) =>
  [
    'modLoader="javafml"',
    'loaderVersion="[47,)"',
    'license="MIT"',
    '[[mods]]',
    `modId="${id}"`,
    'version="1.0.0"',
    'displayName="Synthetic Mod"',
    `[[dependencies.${id}]]`,
    'modId="forge"',
    'mandatory=true',
    'versionRange="[47,)"',
    'ordering="NONE"',
    'side="BOTH"',
    `[[dependencies.${id}]]`,
    'modId="minecraft"',
    'mandatory=true',
    `versionRange="${range}"`,
    'ordering="NONE"',
    'side="BOTH"',
    '',
  ].join('\n')

const javaClass = (packageName, className) =>
  `package ${packageName};\n\npublic class ${className} {\n}\n`

const unsupportedMultiRoot = await project('multi-unsupported', {
  'settings.gradle': "rootProject.name = 'multi-unsupported'\ninclude 'common', 'fabric', 'forge'\n",
  'gradle.properties': 'minecraft_version=1.19.1\n',
  'build.gradle': "allprojects {\n    group = 'com.example.multi'\n}\n",
  'common/src/main/java/com/example/multi/Common.java': javaClass('com.example.multi', 'Common'),
  'fabric/build.gradle': "plugins {\n    id 'fabric-loom' version '1.7-SNAPSHOT'\n}\n",
  'fabric/src/main/resources/fabric.mod.json': fabricJson('multi_loader', '>=1.19.1'),
  'forge/build.gradle': "dependencies {\n    implementation 'net.minecraftforge:forge:1.19.1-47.2.0'\n}\n",
  'forge/src/main/resources/META-INF/mods.toml': forgeToml('multi_loader', '[1.19.1,1.20)'),
})

const fabricNoVersionRoot = await project('fabric-no-version', {
  'gradle.properties': 'mod_id=fabric_no_version\n',
  'build.gradle': "plugins {\n    id 'fabric-loom' version '1.10-SNAPSHOT'\n}\n",
  'src/main/resources/fabric.mod.json': fabricJson('fabric_no_version', undefined),
  'src/main/java/com/example/noversion/NoVersion.java': javaClass('com.example.noversion', 'NoVersion'),
})

const unknownRoot = await project('unknown-target', {
  'build.gradle': "plugins {\n    id 'java'\n}\n",
})

const stageOf = (report, mode) => (report.data?.stages ?? []).find((entry) => entry.mode === mode)
const warningsOf = (report) =>
  (report.findings ?? []).filter((entry) => entry.code === 'PIPELINE_FORWARD_TARGET_UNSUPPORTED')

try {
  console.log('\n[1] nearest target suggestions')

  await check('fabric 1.19.1 recommends fabric 1.20.1 without widening FORWARD_TARGETS', async () => {
    const suggestion = suggestForwardTarget('fabric', '1.19.1')
    assert.equal(suggestion.knownLoader, true)
    assert.equal(suggestion.nearest, 'fabric 1.20.1')
    assert.deepEqual(suggestion.choices, ['fabric 1.20.1', 'fabric 1.21.1', 'fabric 1.21.4', 'fabric 26.1'])
    assert.equal(FORWARD_TARGETS.includes('fabric 1.19.1'), false, 'unsupported fabric target must not be added to FORWARD_TARGETS')
    assert.equal(FORWARD_TARGETS.length, 11, 'FORWARD_TARGETS must keep its modeled target set')
    assert.equal(suggestForwardTarget('Fabric', '1.19.1').nearest, 'fabric 1.20.1', 'loader matching is case-insensitive')
    assert.equal(suggestForwardTarget('fabric', '26.0').nearest, 'fabric 26.1', 'same-era target wins')
  })

  await check('neoforge 26.4 recommends neoforge 26.1, preferring the 26.x era', async () => {
    const suggestion = suggestForwardTarget('neoforge', '26.4')
    assert.equal(suggestion.knownLoader, true)
    assert.equal(suggestion.nearest, 'neoforge 26.1')
    assert.deepEqual(suggestion.choices, [
      'neoforge 1.20.4',
      'neoforge 1.20.6',
      'neoforge 1.21.1',
      'neoforge 1.21.4',
      'neoforge 1.21.11',
      'neoforge 26.1',
    ])
    assert.equal(FORWARD_TARGETS.includes('neoforge 26.4'), false, 'unsupported neoforge target must not be added to FORWARD_TARGETS')
    assert.equal(suggestForwardTarget('neoforge', '1.21.0').nearest, 'neoforge 1.21.1', 'closest patch wins within the same era')
  })

  await check('a known loader with an unknown version lists every supported target for that loader', async () => {
    const fabric = suggestForwardTarget('fabric', null)
    assert.equal(fabric.knownLoader, true)
    assert.equal(fabric.nearest, null)
    assert.deepEqual(fabric.choices, ['fabric 1.20.1', 'fabric 1.21.1', 'fabric 1.21.4', 'fabric 26.1'])
    const forge = suggestForwardTarget('forge', null)
    assert.equal(forge.knownLoader, true)
    assert.equal(forge.nearest, null)
    assert.deepEqual(forge.choices, ['forge 1.20.1'])
  })

  await check('unknown loader or version lists all FORWARD_TARGETS options', async () => {
    const both = suggestForwardTarget(null, null)
    assert.equal(both.knownLoader, false)
    assert.equal(both.nearest, null)
    assert.deepEqual(both.choices, [...FORWARD_TARGETS])
    const quilt = suggestForwardTarget('quilt', '1.21.1')
    assert.equal(quilt.knownLoader, false)
    assert.equal(quilt.nearest, null)
    assert.deepEqual(quilt.choices, [...FORWARD_TARGETS])
    const noLoader = suggestForwardTarget(null, '1.21.1')
    assert.equal(noLoader.knownLoader, false)
    assert.equal(noLoader.nearest, null)
    assert.deepEqual(noLoader.choices, [...FORWARD_TARGETS])
  })

  console.log('\n[2] migration-check skips with actionable suggestions')

  await check('multi-loader fabric 1.19.1 skips forward stages and suggests loader/mcVersion override', async () => {
    const report = await runWorkspace(workspaceArgs({
      mode: 'pipeline',
      preset: 'migration-check',
      target: unsupportedMultiRoot,
      write: false,
    }))
    assert.equal(report.data?.preset, 'migration-check')
    const probe = report.data.probe
    assert.equal(probe.kind, 'workspace')
    assert.equal(probe.loader, 'fabric')
    assert.equal(probe.mcVersion, '1.19.1')
    assert.deepEqual(probe.loaders, ['fabric', 'forge'])
    assert.equal(report.summary.startsWith('migration-check: 1/4 stage(s) ran'), true, `summary ${report.summary}`)
    assert.notEqual(stageOf(report, 'dependency-check').skipped, true, 'dependency-check should still run')
    assert.equal(stageOf(report, 'dependency-check').ok, true)
    for (const mode of ['recipe-audit', 'semantic-migrate', 'cross-platform-precheck']) {
      const stage = stageOf(report, mode)
      assert.ok(stage !== undefined, `${mode} stage missing`)
      assert.equal(stage.skipped, true, `${mode} must still be skipped`)
      assert.equal(stage.skipTerminal, true, `${mode} must stay terminally skipped`)
      assert.notEqual(stage.resumed, true)
      assert.equal(stage.reason.includes('probed target "fabric 1.19.1" is not in FORWARD_TARGETS (unsupported)'), true, stage.reason)
      assert.equal(stage.reason.includes('nearest supported target: "fabric 1.20.1"'), true, stage.reason)
    }
    const warnings = warningsOf(report)
    assert.equal(warnings.length, 3, 'one warning per skipped target-dependent stage')
    assert.equal(warnings.every((entry) => entry.severity === 'warning'), true)
    for (const warning of warnings) {
      assert.equal(warning.suggestion.includes('nearest supported target: "fabric 1.20.1"'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('loader="fabric", mcVersion="1.20.1"'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('other supported fabric targets in FORWARD_TARGETS:'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('"fabric 1.21.1"'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('"fabric 1.21.4"'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('"fabric 26.1"'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('without usesForwardTarget'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('args.target'), true, warning.suggestion)
    }
    assert.equal(report.ok, true, report.summary)
    const codes = report.findings.map((entry) => entry.code)
    for (const misleading of ['RECIPE_LOADER_MISMATCH', 'RECIPE_CLEAN', 'COMPAT_NO_SOURCES', 'RECIPE_NONE_FOUND']) {
      assert.equal(codes.includes(misleading), false, `unexpected finding ${misleading}`)
    }
  })

  await check('unresolved loader or version still skips and lists explicit supported pairs in the suggestion', async () => {
    const fabricReport = await runWorkspace(workspaceArgs({
      mode: 'pipeline',
      preset: 'migration-check',
      target: fabricNoVersionRoot,
      write: false,
    }))
    assert.equal(fabricReport.data?.probe.kind, 'workspace')
    assert.equal(fabricReport.data.probe.loader, 'fabric')
    assert.equal(fabricReport.data.probe.mcVersion, null)
    assert.equal(fabricReport.summary.startsWith('migration-check: 1/4 stage(s) ran'), true, fabricReport.summary)
    assert.equal(stageOf(fabricReport, 'recipe-audit').skipped, true)
    assert.equal(stageOf(fabricReport, 'recipe-audit').reason.includes('Minecraft version unknown'), true)
    const fabricWarnings = warningsOf(fabricReport)
    assert.equal(fabricWarnings.length, 3)
    for (const warning of fabricWarnings) {
      assert.equal(warning.suggestion.includes('supported fabric targets in FORWARD_TARGETS:'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('loader="fabric", mcVersion="1.20.1"'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('loader="fabric", mcVersion="1.21.1"'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('loader="fabric", mcVersion="1.21.4"'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('loader="fabric", mcVersion="26.1"'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('nearest supported target:'), false, 'no concrete version is known')
    }

    const unknownReport = await runWorkspace(workspaceArgs({
      mode: 'pipeline',
      preset: 'migration-check',
      target: unknownRoot,
      write: false,
    }))
    assert.equal(unknownReport.data?.probe.kind, 'workspace')
    assert.equal(unknownReport.data.probe.loader, null)
    assert.equal(unknownReport.data.probe.mcVersion, null)
    assert.equal(unknownReport.summary.startsWith('migration-check: 1/4 stage(s) ran'), true, unknownReport.summary)
    assert.equal(stageOf(unknownReport, 'semantic-migrate').reason.includes('loader and Minecraft version unknown'), true)
    const unknownWarnings = warningsOf(unknownReport)
    assert.equal(unknownWarnings.length, 3)
    for (const warning of unknownWarnings) {
      assert.equal(warning.suggestion.includes('supported targets in FORWARD_TARGETS:'), true, warning.suggestion)
      for (const target of FORWARD_TARGETS) {
        assert.equal(warning.suggestion.includes(`"${target}"`), true, `missing ${target} in ${warning.suggestion}`)
      }
      assert.equal(warning.suggestion.includes('for example loader="forge", mcVersion="1.20.1"'), true, warning.suggestion)
      assert.equal(warning.suggestion.includes('nearest supported target:'), false, 'no concrete target is known')
    }
    assert.equal(unknownReport.ok, true)
    assert.equal(fabricReport.ok, true)
  })
} finally {
  await rm(base, { recursive: true, force: true })
}

console.log(`\nv4.8.0 target suggestions: ${passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
