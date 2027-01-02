#!/usr/bin/env node
/**
 * v5.0.0 — contract guard for the removed v3.x parameter aliases.
 *
 * Covers the seven tool JSON schemas (no removed alias keys, smaller total
 * schema footprint), the retained canonical `root` parameters on forward and
 * toolkit, canonical `target` / `compareTarget` / `write` parsing with
 * E_BAD_ARGUMENT rejection of old aliases, routed forwarding without aliases,
 * and the three auto-probed DAG presets end to end.
 *
 * Self-authored fixture jar (test/fixtures/demo-fabric.jar) + temp trees; no
 * network.
 */

import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { makeTool } from '../lib/index.js'
import { makeAuthoringTool } from '../lib/author/index.js'
import { makeToolkitTool } from '../lib/toolkit/index.js'
import { makeAuditTool } from '../lib/audit/index.js'
import { makeForwardTool } from '../lib/forward/index.js'
import { makeBridgeTool } from '../lib/bridge/index.js'
import { makeWorkspaceTool } from '../lib/workspace/index.js'
import { normalizeConfig } from '../lib/config.js'
import { createRoutedTools } from '../lib/registry/middleware.js'
import { parseToolArgs, parameters as decompileSchema } from '../lib/tool/schema.js'
import { parseAuthorArgs, authorParameters } from '../lib/author/schema.js'
import { parseToolkitArgs, toolkitParameters } from '../lib/toolkit/schema.js'
import { parseAuditArgs, auditParameters } from '../lib/audit/schema.js'
import { parseForwardArgs, forwardParameters } from '../lib/forward/schema.js'
import { parseBridgeArgs, bridgeParameters } from '../lib/bridge/schema.js'
import { parseWorkspaceArgs, workspaceParameters } from '../lib/workspace/schema.js'
import { runWorkspace } from '../lib/workspace/run.js'
import { FORWARD_TARGETS } from '../lib/forward/types.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const fixtureJar = path.join(here, 'fixtures', 'demo-fabric.jar')

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.error(`  FAIL ${name} — ${error && error.message ? error.message : String(error)}`)
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function expectCode(fn, code) {
  try {
    await fn()
  } catch (error) {
    if (error?.code !== code) throw new Error(`expected ${code}, got ${String(error?.code)}: ${error?.message}`)
    return error
  }
  throw new Error(`expected ${code} but the call succeeded`)
}

const base = await mkdtemp(path.join(tmpdir(), 'dsh-v500-contract-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

async function write(relative, text) {
  const target = path.join(base, relative)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, text, 'utf8')
  return target
}

const oldTree = path.join(base, 'old-src')
const newTree = path.join(base, 'new-src')
const apiPackage = path.join('src', 'main', 'java', 'com', 'example', 'demo')
await mkdir(path.join(oldTree, apiPackage), { recursive: true })
await mkdir(path.join(newTree, apiPackage), { recursive: true })
await mkdir(path.join(newTree, 'src', 'main', 'java', 'com', 'example', 'demo', 'util'), { recursive: true })
await writeFile(
  path.join(oldTree, apiPackage, 'Api.java'),
  ['package com.example.demo;', '', 'public class Api {', '    public void alpha() {', '    }', '', '    public void beta() {', '    }', '}', ''].join('\n'),
)
await writeFile(
  path.join(newTree, apiPackage, 'Api.java'),
  ['package com.example.demo;', '', 'public class Api {', '    public void alpha() {', '    }', '', '    public void beta() {', '    }', '}', ''].join('\n'),
)
await writeFile(
  path.join(newTree, apiPackage, 'util', 'Helper.java'),
  ['package com.example.demo.util;', '', 'public class Helper {', '    public static void help() {', '    }', '}', ''].join('\n'),
)

const projectDir = path.join(base, 'proj-1211')
await mkdir(projectDir, { recursive: true })
await write('proj-1211/gradle.properties', 'minecraft_version=1.21.1\nmod_id=demo_proj\n')
await write('proj-1211/build.gradle', "plugins {\n    id 'fabric-loom' version '1.7-SNAPSHOT'\n}\n")
await write(
  'proj-1211/src/main/resources/fabric.mod.json',
  JSON.stringify({ schemaVersion: 1, id: 'demo_proj', version: '1.0.0', depends: { minecraft: '>=1.21.1', fabricloader: '>=0.15.0' } }),
)
await write('proj-1211/src/main/java/com/example/proj/Demo.java', 'package com.example.proj;\n\npublic class Demo {\n}\n')

const coreSchemas = {
  decompile_mc_mod_jar: {
    schema: decompileSchema,
    before: 10498,
    after: 10076,
    removed: ['jarPath', 'compareWith'],
  },
  author_mc_mod_code: {
    schema: authorParameters,
    before: 2736,
    after: 2736,
    removed: [],
  },
  mc_mod_toolkit: {
    schema: toolkitParameters,
    before: 4643,
    after: 3914,
    removed: ['dryRun', 'right', 'compareWith', 'leftPath', 'rightPath'],
  },
  mc_mod_audit: {
    schema: auditParameters,
    before: 5375,
    after: 4667,
    removed: ['jarPath', 'compareJarPath', 'compareWith'],
  },
  mc_mod_forward: {
    schema: forwardParameters,
    before: 6238,
    after: 5702,
    removed: ['dryRun', 'compareWith', 'right', 'rightPath'],
  },
  mc_mod_bridge: {
    schema: bridgeParameters,
    before: 3345,
    after: 2429,
    removed: ['root', 'libraryDir', 'dryRun'],
  },
  mc_mod_workspace: {
    schema: workspaceParameters,
    before: 7081,
    after: 6865,
    removed: ['dryRun'],
  },
}

try {
  /* [1] schema keys and byte footprint ------------------------------------ */
  console.log('[1] schema keys and byte footprint')

  await check('seven tool schemas contain no removed aliases and shrink overall', () => {
    const names = Object.keys(coreSchemas)
    assert(names.length === 7, `expected 7 tools, got ${names.length}`)
    let beforeTotal = 0
    let afterTotal = 0
    for (const [name, entry] of Object.entries(coreSchemas)) {
      const properties = entry.schema.properties ?? {}
      for (const key of entry.removed) {
        assert(!Object.hasOwn(properties, key), `${name} still exposes removed alias ${key}`)
      }
      const bytes = Buffer.byteLength(JSON.stringify(entry.schema))
      assert(bytes === entry.after, `${name} schema bytes ${bytes}, expected ${entry.after}`)
      if (entry.removed.length > 0) assert(bytes < entry.before, `${name} schema did not shrink (${bytes} vs ${entry.before})`)
      else assert(bytes <= entry.before, `${name} schema grew (${bytes} vs ${entry.before})`)
      beforeTotal += entry.before
      afterTotal += bytes
    }
    assert(beforeTotal === 39916, `baseline total ${beforeTotal}`)
    assert(afterTotal === 36389, `new total ${afterTotal}`)
    assert(afterTotal < beforeTotal, `total schema bytes did not shrink: ${afterTotal}`)
  })

  /* [2] retained canonical exceptions ------------------------------------ */
  console.log('[2] retained canonical parameters')

  await check('forward and toolkit keep root; forward keeps target; bridge/toolkit keep sourceDir/left', () => {
    const forward = forwardParameters.properties
    const toolkit = toolkitParameters.properties
    const bridge = bridgeParameters.properties
    const audit = auditParameters.properties
    const workspace = workspaceParameters.properties
    assert(forward.root !== undefined, 'forward root was removed')
    assert(JSON.stringify(forward.target?.enum) === JSON.stringify([...FORWARD_TARGETS]), 'forward target enum drifted from FORWARD_TARGETS')
    assert(forward.apply !== undefined, 'forward canonical pack-optimize apply was removed')
    assert(toolkit.root !== undefined, 'toolkit root was removed')
    assert(toolkit.target === undefined, 'toolkit must not gain a target loader enum')
    assert(Array.isArray(toolkit.loader?.enum) && toolkit.loader.enum.includes('forge'), 'toolkit canonical loader enum missing')
    assert(toolkit.left !== undefined, 'toolkit left source tree parameter was removed')
    assert(bridge.sourceDir !== undefined, 'bridge canonical sourceDir was removed')
    assert(audit.target !== undefined && audit.compareTarget !== undefined, 'audit canonical target/compareTarget missing')
    assert(workspace.root !== undefined && workspace.jarPath !== undefined && workspace.path !== undefined, 'workspace canonical root/jarPath/path missing')
  })

  /* [3] canonical parsing and alias rejection ---------------------------- */
  console.log('[3] canonical parsing and removed-alias rejection')

  const parseOpts = { cwd: base, enabled: true }

  await check('canonical target/compareTarget/write work across all seven tools; old aliases fail', async () => {
    const decompile = parseToolArgs({ mode: 'inspect', target: fixtureJar, iOwnTheRights: true }, { cwd: base })
    assert(decompile.jarPath === fixtureJar, `decompile target ${decompile.jarPath}`)
    await expectCode(() => parseToolArgs({ mode: 'inspect', jarPath: fixtureJar, iOwnTheRights: true }, { cwd: base }), 'E_BAD_ARGUMENT')

    const audit = parseAuditArgs({ mode: 'bytecode-diff', target: fixtureJar, compareTarget: fixtureJar, iOwnTheRights: true }, parseOpts)
    assert(audit.jarPath === fixtureJar && audit.compareJarPath === fixtureJar, 'audit canonical target/compareTarget not read')
    await expectCode(() => parseAuditArgs({ mode: 'strings', jarPath: fixtureJar, iOwnTheRights: true }, parseOpts), 'E_BAD_ARGUMENT')
    await expectCode(() => parseAuditArgs({ mode: 'bytecode-diff', target: fixtureJar, compareJarPath: fixtureJar, iOwnTheRights: true }, parseOpts), 'E_BAD_ARGUMENT')

    const forward = parseForwardArgs(
      { mode: 'build-matrix', root: projectDir, target: 'fabric 1.21.1', compareTarget: projectDir, write: false },
      { cwd: base, enabled: true, engineering: true },
    )
    assert(forward.root === projectDir && forward.target === 'fabric 1.21.1' && forward.dryRun === true, 'forward canonical root/target/write not read')
    const pack = parseForwardArgs({ mode: 'pack-optimize', root: projectDir, apply: true }, { cwd: base, enabled: true, engineering: true })
    assert(pack.apply === true && pack.dryRun === false, 'forward canonical apply no longer writes')
    await expectCode(() => parseForwardArgs({ mode: 'build-matrix', root: projectDir, dryRun: true }, { cwd: base, enabled: true, engineering: true }), 'E_BAD_ARGUMENT')
    await expectCode(() => parseForwardArgs({ mode: 'api-compat', root: projectDir, compareWith: oldTree, target: 'fabric 1.21.1' }, { cwd: base, enabled: true, engineering: true }), 'E_BAD_ARGUMENT')

    const toolkit = parseToolkitArgs(
      { mode: 'changelog', root: projectDir, left: oldTree, compareTarget: newTree, write: true, iUnderstandOriginality: true },
      parseOpts,
    )
    assert(toolkit.root === projectDir && toolkit.left === oldTree && toolkit.right === newTree && toolkit.dryRun === false, 'toolkit canonical root/left/compareTarget/write not read')
    await expectCode(() => parseToolkitArgs({ mode: 'changelog', root: projectDir, left: oldTree, right: newTree, iUnderstandOriginality: true }, parseOpts), 'E_BAD_ARGUMENT')
    await expectCode(() => parseToolkitArgs({ mode: 'changelog', root: projectDir, left: oldTree, compareWith: newTree, iUnderstandOriginality: true }, parseOpts), 'E_BAD_ARGUMENT')
    await expectCode(() => parseToolkitArgs({ mode: 'changelog', root: projectDir, leftPath: oldTree, compareTarget: newTree, iUnderstandOriginality: true }, parseOpts), 'E_BAD_ARGUMENT')

    const bridge = parseBridgeArgs(
      { mode: 'search', target: projectDir, sourceDir: oldTree, compareTarget: newTree, write: false, query: 'help' },
      parseOpts,
    )
    assert(bridge.root === projectDir && bridge.sourceDir === oldTree && bridge.libraryDir === newTree && bridge.dryRun === true, 'bridge canonical target/compareTarget/write not read')
    await expectCode(() => parseBridgeArgs({ mode: 'search', root: projectDir, query: 'help' }, parseOpts), 'E_BAD_ARGUMENT')
    await expectCode(() => parseBridgeArgs({ mode: 'search', target: projectDir, libraryDir: newTree, query: 'help' }, parseOpts), 'E_BAD_ARGUMENT')
    await expectCode(() => parseBridgeArgs({ mode: 'search', target: projectDir, dryRun: true, query: 'help' }, parseOpts), 'E_BAD_ARGUMENT')

    const workspace = parseWorkspaceArgs({ mode: 'pipeline', preset: 'migration-check', target: projectDir, write: false }, parseOpts)
    assert(workspace.target === projectDir && workspace.dryRun === true, 'workspace canonical target/write not read')
    const auditFull = parseWorkspaceArgs({ mode: 'pipeline', preset: 'audit-full', jarPath: fixtureJar, iOwnTheRights: true, write: false }, parseOpts)
    assert(auditFull.jarPath === fixtureJar, 'workspace canonical audit-full jarPath was removed')
    await expectCode(() => parseWorkspaceArgs({ mode: 'pipeline', preset: 'migration-check', target: projectDir, dryRun: true }, parseOpts), 'E_BAD_ARGUMENT')

    const author = parseAuthorArgs({ iUnderstandOriginality: true, mode: 'check', loader: 'neoforge', mcVersion: '1.21.1', outputDir: projectDir }, parseOpts)
    assert(author.loader === 'neoforge' && author.mcVersion === '1.21.1', 'author canonical loader/mcVersion not read')
  })

  /* [4] routed forwarding without aliases -------------------------------- */
  console.log('[4] routed forwarding with canonical parameters')

  await check('bridge version-diff and toolkit changelog route with canonical target/compareTarget/write', async () => {
    const config = normalizeConfig({})
    const definitions = [
      makeTool(config, pluginRoot),
      makeAuthoringTool(config),
      makeToolkitTool(config),
      makeAuditTool(config),
      makeForwardTool(config),
      makeBridgeTool(config),
      makeWorkspaceTool(config, base),
    ]
    const routed = createRoutedTools(definitions)
    const byName = Object.fromEntries(routed.map((definition) => [definition.name, definition]))
    const exec = { cwd: base }
    const compat = await byName.mc_mod_bridge.execute({ mode: 'version-diff', target: newTree, sourceDir: oldTree }, exec)
    const compatMeta = compat?.meta?.redirectedFrom
    assert(compat?.ok === true && compat.mode === 'api-compat', `compat route failed: ${JSON.stringify(compat?.summary ?? compat?.error)}`)
    assert(compatMeta?.to === 'mc_mod_forward/api-compat', `compat destination ${compatMeta?.to}`)
    assert(compatMeta?.parameterAlignment?.some((pair) => pair.from === 'sourceDir' && pair.to === 'compareTarget'), 'sourceDir did not align to compareTarget')
    assert(compatMeta?.parameterAlignment?.some((pair) => pair.from === 'target' && pair.to === 'root'), 'target did not align to root')

    const diff = await byName.mc_mod_toolkit.execute(
      { mode: 'changelog', root: base, left: oldTree, compareTarget: newTree, iUnderstandOriginality: true, iOwnTheRights: true },
      exec,
    )
    const diffMeta = diff?.meta?.redirectedFrom
    assert(diff?.ok === true && diff.mode === 'diff', `changelog route failed: ${JSON.stringify(diff?.summary ?? diff?.error)}`)
    assert(diffMeta?.to === 'decompile_mc_mod_jar/diff', `diff destination ${diffMeta?.to}`)
    assert(diffMeta?.parameterAlignment?.some((pair) => pair.from === 'left' && pair.to === 'target'), 'left did not align to target')
  })

  /* [5] DAG presets without aliases -------------------------------------- */
  console.log('[5] DAG presets without aliases')
  const workspaceArgs = (raw) => parseWorkspaceArgs({ ...raw }, { cwd: base, enabled: true })
  const stage = (report, mode) => (report.data?.stages ?? []).find((entry) => entry.mode === mode)

  await check('migration-check runs all four stages from a canonical target', async () => {
    const report = await runWorkspace(workspaceArgs({ mode: 'pipeline', preset: 'migration-check', target: projectDir, write: false }))
    assert(report?.ok === true, `report not ok: ${JSON.stringify(report?.summary ?? report?.error)}`)
    assert(report.data?.preset === 'migration-check', `preset ${report.data?.preset}`)
    assert(report.summary.startsWith('migration-check: 4/4 stage(s) ran'), `summary ${report.summary}`)
    const modes = (report.data.stages ?? []).map((entry) => entry.mode)
    assert(modes.join(',') === 'dependency-check,recipe-audit,semantic-migrate,cross-platform-precheck', `stage order ${modes.join(',')}`)
    for (const entry of report.data.stages) assert(entry.skipped !== true && entry.ok === true, `${entry.mode}: ${entry.summary}`)
  })

  await check('reverse-inspect runs preflight, obfuscation-pipeline, decompile and strings', async () => {
    const report = await runWorkspace(workspaceArgs({ mode: 'pipeline', preset: 'reverse-inspect', target: fixtureJar, iOwnTheRights: true }))
    assert(report?.ok === true, `report not ok: ${JSON.stringify(report?.summary ?? report?.error)}`)
    assert(report.data?.preset === 'reverse-inspect', `preset ${report.data?.preset}`)
    const modes = (report.data.stages ?? []).map((entry) => entry.mode)
    assert(modes.join(',') === 'preflight,obfuscation-pipeline,decompile,strings', `stage order ${modes.join(',')}`)
    for (const entry of report.data.stages) assert(entry.skipped !== true && entry.ok === true, `${entry.mode}: ${entry.summary}`)
  })

  await check('security-audit runs its five stages and respects the deep-analysis gate', async () => {
    const report = await runWorkspace(workspaceArgs({ mode: 'pipeline', preset: 'security-audit', target: fixtureJar, iOwnTheRights: true, write: false }))
    assert(report?.ok === true, `report not ok: ${JSON.stringify(report?.summary ?? report?.error)}`)
    assert(report.data?.preset === 'security-audit', `preset ${report.data?.preset}`)
    const modes = (report.data.stages ?? []).map((entry) => entry.mode)
    assert(modes.join(',') === 'preflight,obfuscation-pipeline,risk-report,strings,taint-flow,license-audit', `stage order ${modes.join(',')}`)
    for (const mode of ['preflight', 'obfuscation-pipeline', 'risk-report', 'strings', 'license-audit']) {
      const entry = stage(report, mode)
      assert(entry !== undefined && entry.skipped !== true && entry.ok === true, `${mode}: ${JSON.stringify(entry)}`)
    }
    const taint = stage(report, 'taint-flow')
    assert(taint?.skipped === true && String(taint.summary).includes('deep static analysis is disabled'), `taint-flow: ${JSON.stringify(taint)}`)
  })
} finally {
  await rm(base, { recursive: true, force: true })
}

console.log(`\nv5.0.0 contract: ${passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
