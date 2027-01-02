#!/usr/bin/env node
/**
 * v4.1.0 convergence compatibility tests.
 *
 * Pins the remaining absorb/narrow dispositions from
 * docs/design/v400-mode-convergence.md while the legacy spellings stay
 * accepted through 4.x:
 *   uml -> graph.umlFormat · constants -> dataflow view=usages
 *   rules / bytecode-rules -> semantic-rules dialects
 *   toolkit.api -> apisurface · junittest / packcheck / author.check narrowed
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeConfig } from '../lib/config.js'
import { parseAuditArgs } from '../lib/audit/schema.js'
import { runAudit } from '../lib/audit/run.js'
import { checkProject } from '../lib/author/checker.js'
import { scaffoldProject } from '../lib/author/scaffold.js'
import { defaultStyle } from '../lib/author/style.js'
import { resolveTarget } from '../lib/author/targets.js'
import { parseToolkitArgs } from '../lib/toolkit/schema.js'
import { runToolkit } from '../lib/toolkit/run.js'
import { executeDecompileTool } from '../lib/tool/execute.js'
import { extractApi } from '../lib/toolkit/api.js'
import { ZipArchive } from '../lib/core/zip.js'
import { writeZip } from '../lib/core/zipper.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const jarPath = path.join(here, 'fixtures', 'demo-deep.jar')
const forgeJar = path.join(here, 'fixtures', 'demo-forge.jar')
const base = await mkdtemp(path.join(tmpdir(), 'dsh-v410-conv-'))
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

const auditArgs = (raw) => parseAuditArgs({ target: jarPath, iOwnTheRights: true, ...raw }, { cwd, enabled: true, deep: true })
const toolkitArgs = (raw) => parseToolkitArgs({ iUnderstandOriginality: true, root: base, ...raw }, { cwd, enabled: true })
const decompile = (args) => executeDecompileTool({ iOwnTheRights: true, ...args }, { cwd, pluginRoot, config: normalizeConfig({}) })

try {
  await check('graph absorbs UML export and still emits the graph files', async () => {
    const report = await decompile({ mode: 'graph', target: jarPath, outputDir: path.join(base, 'graph-uml') })
    assert.ok(report.graph, 'graph missing')
    assert.ok(report.uml, 'uml view missing from graph')
    assert.ok(report.uml.plantUmlPath?.endsWith('.puml'), 'PlantUML output missing')
    assert.ok(report.uml.markdownPath?.endsWith('.md'), 'UML Markdown output missing')
  })

  await check('legacy uml mode remains a compatible alias', async () => {
    const report = await decompile({ mode: 'uml', target: jarPath, outputDir: path.join(base, 'uml-legacy'), umlFormat: 'plantuml' })
    assert.ok(report.uml?.plantUmlPath?.endsWith('.puml'), 'legacy PlantUML missing')
    assert.equal(report.uml.markdownPath, undefined, 'plantuml-only should not write Markdown')
  })

  await check('graph UML export sanitises the jar metadata title and cannot escape outputDir', async () => {
    const archive = await ZipArchive.open(jarPath)
    let classEntry
    let classBytes
    try {
      classEntry = archive.entries.find((entry) => entry.name.endsWith('.class') && !entry.name.endsWith('module-info.class'))
      assert.ok(classEntry, 'fixture jar has no class entry')
      classBytes = await archive.read(classEntry)
    } finally {
      await archive.close()
    }
    const evilJar = path.join(base, 'evil-title.jar')
    await writeZip(evilJar, [
      { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: 'evil-title', version: '1.0.0', name: '../escape' }) },
      { name: classEntry.name, data: classBytes },
    ])
    const canaryMd = path.join(base, 'escape.md')
    const canaryPuml = path.join(base, 'escape.puml')
    await writeFile(canaryMd, 'untouched-md')
    await writeFile(canaryPuml, 'untouched-puml')
    const outDir = path.join(base, 'graph-evil-out')
    const report = await decompile({ mode: 'graph', target: evilJar, outputDir: outDir })
    assert.ok(report.uml, 'uml view missing from graph')
    const md = path.resolve(report.uml.markdownPath)
    const puml = path.resolve(report.uml.plantUmlPath)
    assert.ok(md.startsWith(path.resolve(outDir) + path.sep), `markdown escaped outputDir: ${md}`)
    assert.ok(puml.startsWith(path.resolve(outDir) + path.sep), `plantuml escaped outputDir: ${puml}`)
    assert.equal(await readFile(canaryMd, 'utf8'), 'untouched-md', 'sibling .md canary was overwritten')
    assert.equal(await readFile(canaryPuml, 'utf8'), 'untouched-puml', 'sibling .puml canary was overwritten')
  })

  await check('dataflow view=usages exposes the absorbed constants scan', async () => {
    const report = await runAudit(auditArgs({ target: forgeJar, mode: 'dataflow', value: 'zero', view: 'usages' }))
    assert.equal(report.mode, 'dataflow')
    assert.equal(report.data.view, 'usages')
    assert.ok(Array.isArray(report.data.hits), 'constant hits missing')
    assert.equal(typeof report.data.scannedMethods, 'number')
    assert.ok(report.notes.some((note) => note.includes('constants')))
  })

  await check('legacy constants mode keeps its report mode and shape', async () => {
    const report = await runAudit(auditArgs({ target: forgeJar, mode: 'constants', value: 'zero' }))
    assert.equal(report.mode, 'constants')
    assert.ok(Array.isArray(report.data.hits))
    assert.equal(typeof report.data.scannedMethods, 'number')
  })

  await check('audit schema rejects an unknown dataflow view', async () => {
    assert.throws(() => auditArgs({ mode: 'dataflow', value: 'x', view: 'nope' }), (error) => error.code === 'E_BAD_ARGUMENT')
  })

  await check('semantic-rules pattern dialect equals the legacy rules mode', async () => {
    const legacy = await runAudit(auditArgs({ mode: 'rules' }))
    const dialect = await runAudit(auditArgs({ mode: 'semantic-rules', dialect: 'pattern' }))
    assert.equal(dialect.mode, 'semantic-rules')
    assert.equal(dialect.data.dialect, 'pattern')
    assert.equal(dialect.data.absorbedMode, 'rules')
    assert.deepEqual(dialect.findings.map((entry) => entry.code), legacy.findings.map((entry) => entry.code))
    assert.ok(Array.isArray(legacy.data.rules) && legacy.data.rules.length >= 7)
  })

  await check('semantic-rules sequence dialect equals the legacy bytecode-rules mode', async () => {
    const legacy = await runAudit(auditArgs({ mode: 'bytecode-rules' }))
    const dialect = await runAudit(auditArgs({ mode: 'semantic-rules', dialect: 'sequence' }))
    assert.equal(dialect.mode, 'semantic-rules')
    assert.equal(dialect.data.dialect, 'sequence')
    assert.equal(dialect.data.absorbedMode, 'bytecode-rules')
    assert.equal(dialect.data.rules, legacy.data.rules)
    assert.ok(dialect.findings.every((entry) => entry.code !== 'RULES_PROBLEM'))
  })

  await check('semantic dialect is explicit and unknown dialects are rejected', async () => {
    const report = await runAudit(auditArgs({ mode: 'semantic-rules' }))
    assert.equal(report.data.dialect, 'semantic')
    assert.throws(() => auditArgs({ mode: 'semantic-rules', dialect: 'nope' }), (error) => error.code === 'E_BAD_ARGUMENT')
  })

  await check('toolkit api renders from the shared apisurface extractor', async () => {
    const project = path.join(base, 'api-project')
    await mkdir(path.join(project, 'src/main/java/com/example/api'), { recursive: true })
    await writeFile(path.join(project, 'src/main/java/com/example/api/Sample.java'), [
      'package com.example.api;',
      'public class Sample extends Object {',
      '  public int count = 1;',
      '  public String greet(String name) { return name; }',
      '  protected void hidden() {}',
      '  private void secret() {}',
      '}',
      '',
    ].join('\n'))
    const report = await runToolkit(toolkitArgs({ mode: 'api', root: project, iOwnTheRights: true, outputDir: path.join(base, 'api-out') }))
    const markdown = String(report.data.markdown ?? '')
    assert.ok(markdown.includes('Sample'), 'public type missing')
    assert.ok(markdown.includes('greet(String)'), 'public method missing')
    assert.ok(markdown.includes('count int'), 'public field missing')
    assert.ok(!markdown.includes('hidden'), 'protected member should not be in the default surface')
    assert.ok(!markdown.includes('secret'), 'private member leaked')
    const written = await readFile(path.join(base, 'api-out', 'API.md'), 'utf8')
    assert.ok(written.includes('Sample') && written.includes('greet(String)'), 'API.md did not receive the rendered surface')
  })

  await check('toolkit api keeps type Javadoc and reports the real package for nested types', async () => {
    const project = path.join(base, 'api-nested')
    await mkdir(path.join(project, 'src/main/java/com/example/api'), { recursive: true })
    await writeFile(path.join(project, 'src/main/java/com/example/api/Outer.java'), [
      'package com.example.api;',
      '/** Outer API docs. */',
      'public class Outer {',
      '  /** Count docs. */',
      '  public int count = 1;',
      '  /** Inner docs. */',
      '  public static class Inner {',
      '    /** Ping docs. */',
      '    public void ping() {}',
      '  }',
      '  /** Value docs. */',
      '  public int value() { return 1; }',
      '}',
      '',
    ].join('\n'))
    const report = await runToolkit(toolkitArgs({ mode: 'api', root: project, iOwnTheRights: true, outputDir: path.join(base, 'api-nested-out') }))
    const markdown = String(report.data.markdown ?? '')
    assert.ok(markdown.includes('Outer API docs.'), `type-level Javadoc missing from API.md: ${markdown}`)
    assert.ok(markdown.includes('## com.example.api'), 'real package heading missing')
    assert.ok(!markdown.includes('## com.example.api.Outer'), 'nested type was reported as a package')
    const types = report.data.types ?? []
    const outer = types.find((type) => type.name === 'Outer')
    const inner = types.find((type) => type.name === 'Inner')
    assert.ok(outer, 'Outer type missing from report')
    assert.ok(inner, 'nested Inner type missing from report')
    assert.equal(outer.packageName, 'com.example.api')
    assert.equal(inner.packageName, 'com.example.api', 'nested type must stay in the real package')
    const extracted = await extractApi({ root: project })
    assert.equal(extracted.types.find((type) => type.name === 'Outer')?.javadoc, 'Outer API docs.')
    assert.equal(extracted.types.find((type) => type.name === 'Inner')?.javadoc, 'Inner docs.')
    const outerMembers = extracted.types.find((type) => type.name === 'Outer')?.members ?? []
    const innerMembers = extracted.types.find((type) => type.name === 'Inner')?.members ?? []
    assert.equal(outerMembers.find((member) => member.signature === 'value()')?.javadoc, 'Value docs.', 'method Javadoc missing from the structured surface')
    assert.equal(outerMembers.find((member) => member.signature === 'count int')?.javadoc, 'Count docs.', 'field Javadoc missing from the structured surface')
    assert.equal(innerMembers.find((member) => member.signature === 'ping()')?.javadoc, 'Ping docs.', 'nested type member Javadoc missing from the structured surface')
    const byOuter = await extractApi({ root: project, packageFilter: ['com.example.api.Outer'] })
    assert.equal(byOuter.types.length, 0, 'packageFilter matched the enclosing class as a package')
    const byReal = await extractApi({ root: project, packageFilter: ['com.example.api'] })
    assert.ok(byReal.types.some((type) => type.name === 'Inner'), 'real package filter should keep the nested type')
  })

  await check('author check declares structural scope and delegates stale API rules', async () => {
    const project = path.join(base, 'author-check')
    await mkdir(path.join(project, 'src/main/java/com/example/check'), { recursive: true })
    await writeFile(path.join(project, 'src/main/java/com/example/check/CheckMod.java'), [
      'package com.example.check;',
      'import net.minecraftforge.common.MinecraftForge;',
      'public class CheckMod {}',
      '',
    ].join('\n'))
    const target = resolveTarget('neoforge', '1.21.1')
    const report = await checkProject(project, target)
    assert.equal(report.scope, 'structural')
    assert.ok(report.notes.some((note) => note.includes('cross-platform-precheck')))
    assert.ok(report.findings.some((entry) => entry.code === 'LOADER_IMPORT_MISMATCH'), 'legacy advisory finding should remain compatible')
  })

  await check('junittest and packcheck keep legacy output with narrowed-role notes', async () => {
    const target = resolveTarget('neoforge', '1.21.1')
    const project = path.join(base, 'toolkit-demo')
    await scaffoldProject({ target, modId: 'demo', modName: 'Demo', packageName: 'com.example.demo', className: 'DemoMod', version: '0.1.0', group: 'com.example', license: 'MIT', style: defaultStyle(), includeDocs: false, outputDir: project })
    const junit = await runToolkit(toolkitArgs({ mode: 'junittest', root: project, loader: 'neoforge', mcVersion: '1.21.1', testKind: 'game' }))
    assert.equal(junit.data.role, 'game-test-skeleton')
    assert.ok(junit.notes.some((note) => note.includes('branch-tests')))
    const pack = await runToolkit(toolkitArgs({ mode: 'packcheck', root: project, loader: 'neoforge', mcVersion: '1.21.1' }))
    assert.equal(pack.data.delegatedOverlaps.DUPLICATE_REGISTRATION, 'dependency-check')
    assert.ok(pack.notes.some((note) => note.includes('narrowed role')))
  })
} finally {
  await rm(base, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
