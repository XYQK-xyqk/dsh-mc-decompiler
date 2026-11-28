/**
 * v1.1.0 — Jar-in-Jar payload analysis, Mixin refmap linkage, the
 * `recipe-audit` mode, log rotation, the vendor manifest and batch recovery.
 *
 * Every fixture here is built by this suite: the JiJ host archive is written
 * with the repository's own zip writer from `test/fixtures/*.jar` (all authored
 * by this repository), and the project trees are written into a throwaway temp
 * directory. No third-party jar is opened and nothing is redistributed.
 *
 * The compiled modules are resolved through `DSH_MC_LIB` when it is set, so this
 * suite can run against a build emitted somewhere other than `lib/`.
 */

import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : `${libRoot}${path.sep}`).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v110-'))
// The checkpoint store, the batch registry and the audit log all live under
// this root, so the suite never touches the real DSH home.
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

async function mkdirp(directory) {
  await mkdir(directory, { recursive: true })
}

const fixtures = path.join(here, 'fixtures')
const pluginRoot = path.join(here, '..')

const zipper = await load('core/zipper.js')
const nestedJars = await load('core/nested-jars.js')
const configModule = await load('config.js')
const toolSchema = await load('tool/schema.js')
const toolExecute = await load('tool/execute.js')
const auditSchema = await load('audit/schema.js')
const auditRun = await load('audit/run.js')

const config = configModule.normalizeConfig({})

let passed = 0
let failed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write(`  ok   ${name}\n`)
  } catch (error) {
    failed += 1
    process.stdout.write(`  FAIL ${name}\n       ${error instanceof Error ? error.message : String(error)}\n`)
  }
}

const decompile = (args) =>
  toolExecute.executeDecompileTool({ iOwnTheRights: true, ...args }, { cwd: base, pluginRoot, config })

const auditArgs = (raw) =>
  auditSchema.parseAuditArgs(
    { jarPath: jijHost, iOwnTheRights: true, ...raw },
    { cwd: base, enabled: true, deep: true },
  )

/* ------------------------------------------------------------------ fixture */

const baseJar = await readFile(path.join(fixtures, 'demo-forge.jar'))
const extraJar = await readFile(path.join(fixtures, 'demo-mixins.jar'))
const emptyJar = await readFile(path.join(fixtures, 'demo-deep.jar'))

const jijHost = path.join(base, 'jij-host.jar')
await zipper.writeZip(jijHost, [
  { name: 'META-INF/MANIFEST.MF', data: 'Manifest-Version: 1.0\nCreated-By: dsh-mc-decompiler tests\n' },
  { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: 'jijhost', version: '1.0.0', name: 'JiJ host' }) },
  { name: 'META-INF/jars/api-base.jar', data: baseJar },
  { name: 'META-INF/jars/api-extra.jar', data: extraJar },
  { name: 'META-INF/jars/notes.txt', data: 'not a jar, must be ignored' },
])

/* ------------------------------------------------------------- nested jar io */

process.stdout.write('\n[1] nested jar selection\n')

await check('the host archive lists both payloads and ignores non-jar entries', async () => {
  const archive = await load('core/zip.js').then((module) => module.ZipArchive.open(jijHost))
  try {
    const entries = nestedJars.listNestedJarEntries(archive)
    assert(entries.length === 2, `expected 2 jar entries, got ${entries.length}`)
    const selection = nestedJars.selectNestedJars(archive)
    assert(selection.payloads.length === 2, `expected 2 payloads, got ${selection.payloads.length}`)
    assert(selection.payloads.every((item) => item.sizeBytes > 0), 'a payload had no size')
  } finally {
    await archive.close()
  }
})

await check('a glob narrows the payloads and reports what it skipped', async () => {
  const archive = await load('core/zip.js').then((module) => module.ZipArchive.open(jijHost))
  try {
    const selection = nestedJars.selectNestedJars(archive, { filter: 'api-base*.jar' })
    assert(selection.payloads.length === 1, `expected 1 payload, got ${selection.payloads.length}`)
    assert(
      selection.skipped.some((item) => /api-extra/.test(item.entry)),
      'the filtered payload was not reported as skipped',
    )
  } finally {
    await archive.close()
  }
})

await check('a filter that matches nothing leaves the payload list empty', async () => {
  const archive = await load('core/zip.js').then((module) => module.ZipArchive.open(jijHost))
  try {
    const selection = nestedJars.selectNestedJars(archive, { filter: 'nope-*.jar' })
    assert(selection.payloads.length === 0, 'a non-matching filter still selected payloads')
  } finally {
    await archive.close()
  }
})

/* --------------------------------------------------- decompile tool wiring */

process.stdout.write('\n[2] decompile_mc_mod_jar\n')

await check('without the flag a class-free host keeps the manual next step', async () => {
  const report = await decompile({ mode: 'inspect', jarPath: jijHost })
  const text = JSON.stringify(report)
  assert(report.nestedJarResults === undefined, 'nestedJarResults appeared without the flag')
  assert(/Extract one and decompile it separately/.test(text), 'the manual hint disappeared')
})

await check('with the flag every payload is inspected and reported', async () => {
  const report = await decompile({ mode: 'inspect', jarPath: jijHost, includeNestedJars: true })
  const results = report.nestedJarResults ?? []
  assert(results.length === 2, `expected 2 payload results, got ${results.length}`)
  assert(results.every((item) => item.ok === true), 'a payload failed during inspect')
  assert(results.every((item) => (item.classCount ?? 0) > 0), 'a payload reported no classes')
  const text = JSON.stringify(report)
  assert(!/Extract one and decompile it separately/.test(text), 'the stale manual hint survived')
})

await check('nestedJarFilter narrows the decompile run', async () => {
  const report = await decompile({
    mode: 'inspect',
    jarPath: jijHost,
    includeNestedJars: true,
    nestedJarFilter: 'api-base*.jar',
  })
  const results = report.nestedJarResults ?? []
  assert(results.length === 1, `expected 1 payload, got ${results.length}`)
  assert(/api-base/.test(results[0].entry), 'the wrong payload ran')
  assert(
    report.warnings.some((item) => /filtered out by nestedJarFilter/.test(item)),
    'the skipped payload was not explained',
  )
})

await check('the extraction scratch directory is gone afterwards', async () => {
  const entries = await readdir(base)
  const leftovers = entries.filter((item) => item.startsWith('.nested-'))
  assert(leftovers.length === 0, `scratch directory left behind: ${leftovers.join(', ')}`)
})

await check('parse defaults the flag to false and keeps the filter optional', async () => {
  const parsed = toolSchema.parseToolArgs({ iOwnTheRights: true, jarPath: jijHost, mode: 'inspect' }, { cwd: base })
  assert(parsed.includeNestedJars === false, 'includeNestedJars did not default to false')
  assert(parsed.nestedJarFilter === undefined, 'nestedJarFilter was not optional')
})

/* ---------------------------------------------- jar-in-jar and the task cache */

process.stdout.write('\n[2b] jar-in-jar and the task cache\n')

// The host carries classes of its own *and* a payload, so both sides can be
// cached. A cached parent must not swallow the payload run: the JiJ step lives
// outside the core flow precisely so it always executes.
const cachedHost = path.join(base, 'jij-cached-host.jar')
{
  const source = await load('core/zip.js').then((module) => module.ZipArchive.open(path.join(fixtures, 'demo-forge.jar')))
  const entries = []
  try {
    for (const entry of source.entries) {
      if (entry.isDirectory) continue
      entries.push({ name: entry.name, data: await source.read(entry.name) })
    }
  } finally {
    await source.close()
  }
  entries.push({ name: 'META-INF/jars/api-base.jar', data: baseJar })
  await zipper.writeZip(cachedHost, entries)
}

const taskCacheDir = path.join(base, 'task-cache')
const cacheConfig = configModule.normalizeConfig({ taskCacheDir })
const decompileWithCache = (args) =>
  toolExecute.executeDecompileTool({ iOwnTheRights: true, ...args }, { cwd: base, pluginRoot, config: cacheConfig })

await check('a cached parent run still decompiles its payloads', async () => {
  const firstDir = path.join(base, 'jij-cache-1')
  const first = await decompileWithCache({
    mode: 'decompile',
    jarPath: cachedHost,
    includeNestedJars: true,
    outputDir: firstDir,
    overwrite: true,
  })
  assert(first.cache?.enabled === true, 'the task cache was not enabled')
  assert(first.cache.hit === false, 'the first run was served from a cache')
  const firstPayloads = first.nestedJarResults ?? []
  assert(firstPayloads.length === 1, `expected 1 payload, got ${firstPayloads.length}`)
  assert(firstPayloads[0].ok === true, `the payload failed: ${firstPayloads[0].error}`)
  // One subdirectory per payload, index-prefixed so two same-named payloads
  // cannot collide.
  assert(existsSync(path.join(firstDir, '01-api-base')), `the payload sources were not written next to the parent: ${(await readdir(firstDir)).join(', ')}`)

  const secondDir = path.join(base, 'jij-cache-2')
  const second = await decompileWithCache({
    mode: 'decompile',
    jarPath: cachedHost,
    includeNestedJars: true,
    outputDir: secondDir,
    overwrite: true,
  })
  assert(second.cache?.hit === true, 'the parent run was not served from the cache')
  const secondPayloads = second.nestedJarResults ?? []
  assert(secondPayloads.length === 1, 'a cache hit dropped the payload list')
  assert(secondPayloads[0].ok === true, `the payload did not run on the cached parent: ${secondPayloads[0].error}`)
  assert(existsSync(path.join(secondDir, '01-api-base')), 'a cache hit skipped writing the payload sources')

  const keys = (await readdir(taskCacheDir)).filter((item) => /^[0-9a-f]{24}$/.test(item))
  assert(keys.length === 2, `expected one cache entry per jar, got ${keys.length}: ${keys.join(', ')}`)
})

/* ------------------------------------------------------ audit tool wiring */

process.stdout.write('\n[3] mc_mod_audit\n')

await check('without the flag no finding carries a sourceJar', async () => {
  const report = await auditRun.runAudit(auditArgs({ mode: 'strings' }))
  assert(report.findings.every((item) => item.sourceJar === undefined), 'a finding was tagged without the flag')
  assert(report.data?.nestedJars === undefined, 'nestedJars appeared without the flag')
})

await check('with the flag payload findings are merged and tagged', async () => {
  const report = await auditRun.runAudit(auditArgs({ mode: 'strings', includeNestedJars: true }))
  const runs = report.data?.nestedJars ?? []
  assert(runs.length === 2, `expected 2 payload runs, got ${JSON.stringify(runs)}`)
  const tagged = report.findings.filter((item) => item.sourceJar !== undefined)
  assert(tagged.length > 0, 'payload findings were not merged')
  const entries = new Set(tagged.map((item) => item.sourceJar))
  assert(entries.size >= 1, 'no payload name was attached')
  for (const entry of entries) assert(/^META-INF\/jars\//.test(String(entry)), `unexpected sourceJar: ${entry}`)
  const tables = report.data?.tables ?? []
  assert(tables.some((table) => table.title === 'Nested jars'), 'the Nested jars table is missing')
})

await check('audit parse accepts both parameters and defaults the flag off', async () => {
  const parsed = auditArgs({ mode: 'strings' })
  assert(parsed.includeNestedJars === false, 'includeNestedJars did not default to false')
  const filtered = auditArgs({ mode: 'strings', includeNestedJars: true, nestedJarFilter: 'api-*.jar' })
  assert(filtered.nestedJarFilter === 'api-*.jar', 'nestedJarFilter was not passed through')
})

/* ------------------------------------------------------------ refmap linkage */

process.stdout.write('\n[4] refmap linkage\n')

// A jar built against another mapping set names the target differently. The
// refmap says which names are the same, so the two mixin modes must compare
// through it instead of by literal name.
const refmapJar = path.join(base, 'mixins-refmap.jar')
{
  const source = await load('core/zip.js').then((module) => module.ZipArchive.open(path.join(fixtures, 'demo-mixins.jar')))
  const entries = []
  try {
    for (const entry of source.entries) {
      if (entry.isDirectory) continue
      entries.push({ name: entry.name, data: await source.read(entry.name) })
    }
  } finally {
    await source.close()
  }
  entries.push({
    name: 'demo.mixins.refmap.json',
    data: JSON.stringify({
      mappings: {},
      data: {
        named: {
          mappings: {
            'Lcom/example/target/ServerPlayer;method_5773()V': 'Lcom/example/target/ServerPlayer;tick()V',
            'Lcom/example/target/ServerPlayer;method_9000()V': 'Lcom/example/target/ServerPlayer;onSecond()V',
          },
        },
      },
    }),
  })
  await zipper.writeZip(refmapJar, entries)
}

await check('a refmap turns two spellings into one comparison key', async () => {
  const refmap = await load('core/refmap.js')
  const archive = await load('core/zip.js').then((module) => module.ZipArchive.open(refmapJar))
  try {
    const table = await refmap.loadRefmap(archive)
    assert(table.pairs === 2, `expected 2 pairs, got ${table.pairs}`)
    assert(refmap.normalizeMemberName('tick()V', table).value === 'method_5773()V', 'tick did not normalise')
    const reference = refmap.normalizeReference('Lcom/example/target/ServerPlayer;onSecond()V', table)
    assert(reference.mapped === true, 'the descriptor form was not normalised')
    assert(/method_9000/.test(reference.value), `unexpected reference: ${reference.value}`)
  } finally {
    await archive.close()
  }
})

await check('mixin-conflict compares through the refmap and says so', async () => {
  const report = await auditRun.runAudit(auditArgs({ mode: 'mixin-conflict', jarPath: refmapJar }))
  assert(report.ok === true, 'the conflict report failed')
  assert(report.findings.some((item) => item.code === 'MIXIN_REMAP_APPLIED'), 'no remap note was emitted')
  assert(report.data?.refmapPairs === 2, `expected 2 pairs, got ${report.data?.refmapPairs}`)
  const keys = (report.data?.conflicts ?? []).map((item) => String(item.key))
  assert(keys.some((key) => key.includes('method_5773')), 'conflict keys still use the unmapped name')
  assert(!keys.some((key) => key.includes('#tick')), 'a raw name leaked into the comparison key')
})

await check('mixin-trace walks the target through the refmap', async () => {
  const report = await auditRun.runAudit(auditArgs({ mode: 'mixin-trace', jarPath: refmapJar }))
  assert(report.ok === true, 'the trace report failed')
  const remapped = Number(report.data?.remapped ?? 0)
  assert(remapped > 0, 'nothing was reported as remapped')
  assert(!/\(not in this jar\)/.test(JSON.stringify(report.data?.chains ?? [])), 'an in-jar target was still reported as external')
})

// The addon / core-mod shape: one jar carries the mixins, the other carries the
// target class and the refmap that names it. Both halves are built here from the
// repository's own fixture, so nothing third-party is opened.
const pairSoloJar = path.join(base, 'trace-solo.jar')
const pairPartnerJar = path.join(base, 'trace-partner.jar')
{
  const archive = await load('core/zip.js').then((module) => module.ZipArchive.open(path.join(fixtures, 'demo-mixins.jar')))
  const source = []
  try {
    for (const entry of archive.entries) {
      if (entry.isDirectory) continue
      source.push({ name: entry.name, data: await archive.read(entry.name) })
    }
  } finally {
    await archive.close()
  }
  await zipper.writeZip(pairSoloJar, source.filter((entry) => entry.name !== 'com/example/target/ServerPlayer.class'))
  await zipper.writeZip(pairPartnerJar, [
    ...source.filter((entry) => entry.name === 'com/example/target/ServerPlayer.class' || entry.name === 'META-INF/MANIFEST.MF'),
    {
      name: 'demo.mixins.refmap.json',
      data: JSON.stringify({
        mappings: {},
        data: {
          named: {
            mappings: {
              'Lcom/example/target/ServerPlayer;method_5773()V': 'Lcom/example/target/ServerPlayer;tick()V',
              'Lcom/example/target/ServerPlayer;method_9000()V': 'Lcom/example/target/ServerPlayer;onSecond()V',
            },
          },
        },
      }),
    },
  ])
}

await check('mixin-trace stops at a target that lives in another jar', async () => {
  const report = await auditRun.runAudit(auditArgs({ mode: 'mixin-trace', jarPath: pairSoloJar }))
  assert(report.ok === true, 'the trace report failed')
  assert(report.data?.partner === undefined, 'no partner was passed but one was reported')
  assert(Number(report.data?.remapped ?? 0) === 0, 'the solo half has no refmap to resolve anything through')
  assert(/\(not in this jar\)/.test(String(report.data?.mermaid ?? '')), 'the missing target was not marked in the graph')
})

await check('mixin-trace walks through the partner jar and merges its refmap', async () => {
  const report = await auditRun.runAudit(
    auditArgs({ mode: 'mixin-trace', jarPath: pairSoloJar, compareJarPath: pairPartnerJar }),
  )
  assert(report.ok === true, 'the trace report failed')
  const merged = report.data?.refmapMerged
  assert(merged?.tables === 2, `expected two merged tables, got ${JSON.stringify(merged)}`)
  assert(merged?.pairs === 2, `expected two pairs in the merged table, got ${merged?.pairs}`)
  assert(report.findings.some((item) => item.code === 'MIXIN_TRACE_REMAP_MERGED'), 'the merge was not reported')
  assert(Number(report.data?.remapped ?? 0) > 0, 'the partner refmap resolved nothing')
  assert(report.data?.partner?.classes === 1, `expected one partner class, got ${JSON.stringify(report.data?.partner)}`)
  assert(Number(report.data?.partner?.calls ?? 0) > 0, 'no call was traced into the partner jar')
  const logic = (report.data?.chains ?? []).flatMap((chain) => chain.logic ?? [])
  assert(logic.includes('com.example.target.ServerPlayer.onSecond'), `the walk did not reach the partner method: ${logic.join(',')}`)
  assert(!/\(not in this jar\)/.test(String(report.data?.mermaid ?? '')), 'the partner target was still marked as missing')
})

// The addon shape for hooks: the audited jar carries the target and no mixin of its
// own, the partner carries the hook. Both halves are built from this repository's
// fixture, so no third-party jar is opened.
const traceHostJar = path.join(base, 'trace-host.jar')
const traceAddonJar = path.join(base, 'trace-addon.jar')
{
  const archive = await load('core/zip.js').then((module) => module.ZipArchive.open(path.join(fixtures, 'demo-mixins.jar')))
  const source = []
  try {
    for (const entry of archive.entries) {
      if (entry.isDirectory) continue
      source.push({ name: entry.name, data: await archive.read(entry.name) })
    }
  } finally {
    await archive.close()
  }
  const pick = (name) => source.find((entry) => entry.name === name)
  await zipper.writeZip(traceHostJar, [pick('com/example/target/ServerPlayer.class'), pick('META-INF/MANIFEST.MF')])
  await zipper.writeZip(traceAddonJar, [
    pick('com/example/mixin/AlphaMixin.class'),
    pick('META-INF/MANIFEST.MF'),
    {
      name: 'addon.mixins.json',
      data: JSON.stringify({ required: true, package: 'com.example.mixin', compatibilityLevel: 'JAVA_17', mixins: ['AlphaMixin'] }),
    },
    {
      name: 'fabric.mod.json',
      data: JSON.stringify({ schemaVersion: 1, id: 'demo_addon', version: '1.0.0', name: 'demo_addon fixture', license: 'MIT', environment: '*', mixins: ['addon.mixins.json'], depends: {} }),
    },
  ])
}

await check("mixin-trace traces the partner jar's own hooks", async () => {
  const alone = await auditRun.runAudit(auditArgs({ mode: 'mixin-trace', jarPath: traceHostJar }))
  assert(alone.data?.traces === 0, `the host alone should have no hook, got ${alone.data?.traces}`)
  assert(alone.findings.some((item) => item.code === 'TRACE_NO_MIXIN_CONFIG'), 'a jar without a mixin config should say so')
  const report = await auditRun.runAudit(auditArgs({ mode: 'mixin-trace', jarPath: traceHostJar, compareJarPath: traceAddonJar }))
  assert(report.ok === true, 'the paired trace failed')
  assert(report.data?.partner?.hooks === 1, `expected one partner hook, got ${JSON.stringify(report.data?.partner)}`)
  assert(report.data?.partner?.mixins === 1, 'the partner mixin class was not counted')
  assert(report.data?.traces === 1, `expected exactly one chain, got ${report.data?.traces}`)
  assert(!report.findings.some((item) => item.code === 'TRACE_NO_MIXIN_CONFIG'), 'the partner config was ignored')
  assert(report.findings.some((item) => item.code === 'MIXIN_TRACE_PARTNER_HOOKS'), 'the partner hook was not reported')
  const chain = (report.data?.chains ?? [])[0] ?? {}
  assert(chain.from === 'partner', `the chain was not marked as the partner's: ${JSON.stringify(chain)}`)
  assert(String(chain.target).includes('ServerPlayer#tick()V'), `the partner hook lost its target: ${chain.target}`)
  assert(/\(partner jar\)/.test(String(report.data?.mermaid ?? '')), 'the injection node did not name the partner jar')
})

await check('a partner without a mixin config contributes no hooks', async () => {
  const report = await auditRun.runAudit(auditArgs({ mode: 'mixin-trace', jarPath: pairSoloJar, compareJarPath: pairPartnerJar }))
  assert(report.data?.partner?.hooks === 0, `expected no partner hooks, got ${JSON.stringify(report.data?.partner)}`)
  assert(!report.findings.some((item) => item.code === 'MIXIN_TRACE_PARTNER_HOOKS'), 'a partner hook was invented')
})

await check('mergeRefmaps folds two jars into one equivalence', async () => {
  const refmap = await load('core/refmap.js')
  const table = (members) => ({ entries: ['a.refmap.json'], pairs: 1, warnings: [], classes: new Map(), members: new Map(members) })
  const merged = refmap.mergeRefmaps([
    table([['method_5773', 'method_5773'], ['tick', 'method_5773']]),
    table([['tick', 'tick'], ['tickClient', 'tick']]),
  ])
  assert(merged.tables === 2, `expected two tables, got ${merged.tables}`)
  assert(merged.pairs === 2, `pair counts should add up, got ${merged.pairs}`)
  assert(merged.entries.length === 1, 'the repeated refmap entry was not deduplicated')
  const alone = refmap.mergeRefmaps([table([['tickClient', 'tick']])])
  assert(refmap.normalizeMemberName('tickClient', alone).value === 'tick', 'a single table should stop at its own representative')
  assert(refmap.normalizeMemberName('tickClient', merged).value === 'method_5773', 'the merged table did not connect the two jars')
  assert(merged.crossLinked >= 2, `crossLinked should count the re-spelled names, got ${merged.crossLinked}`)
})

await check('a jar with no refmap is compared through the other jar\'s refmap', async () => {
  const plainJar = path.join(fixtures, 'demo-mixins.jar')
  const report = await auditRun.runAudit(auditArgs({ mode: 'mixin-conflict', jarPath: refmapJar, compareJarPath: plainJar }))
  // A cross-jar clash is fatal, so the report must not claim success.
  assert(report.ok === false, 'a fatal cross-jar clash was reported as ok')
  assert(report.findings.some((item) => item.code === 'MIXIN_REMAP_MERGED'), 'no merge note was emitted')
  const conflicts = report.data?.conflicts ?? []
  const overwrite = conflicts.find((item) => item.code === 'MIXIN_OVERWRITE_CONFLICT')
  assert(overwrite !== undefined && overwrite.severity === 'error', `the overwrite clash was not fatal: ${JSON.stringify(overwrite)}`)
  assert(/method_5773/.test(String(overwrite?.key)), `the overwrite clash key kept a literal name: ${String(overwrite?.key)}`)
  const points = conflicts.filter((item) => item.code === 'MIXIN_ORDER_RISK' || item.code === 'MIXIN_ORDER_DEPENDENT' || item.code === 'MIXIN_REDIRECT_CONFLICT')
  assert(points.length === 2, `expected the two merged injection points, got ${points.length}`)
  assert(points.every((item) => /method_5773/.test(String(item.key))), `a literal name survived in the merged key: ${points.map((item) => String(item.key)).join(' | ')}`)
})

/* --------------------------------------------------------------- recipes */

process.stdout.write('\n[5] recipe-audit\n')

const recipeRoot = path.join(base, 'recipe-project')
async function recipeFile(relative, text) {
  const target = path.join(recipeRoot, relative)
  await mkdirp(path.dirname(target))
  await writeFile(target, text)
}
await recipeFile('gradle.properties', 'mod_id=recipes\nminecraft_version=1.21.1\nmod_version=1.0.0\nmod_group_id=com.example.recipes\n')
await recipeFile(
  'src/main/java/com/example/recipes/ModItems.java',
  ['package com.example.recipes;', 'public final class ModItems {', '  static void init() {', '    register("demo_ingot");', '    register("demo_block");', '  }', '}'].join('\n'),
)
await recipeFile('src/main/resources/data/recipes/tags/item/demo_materials.json', '{"values":["recipes:demo_ingot"]}')
await recipeFile(
  'src/main/resources/data/recipes/recipes/demo_block.json',
  JSON.stringify({
    type: 'minecraft:crafting_shaped',
    pattern: ['##', '##'],
    key: { '#': { item: 'recipes:demo_ingot' } },
    result: { item: 'recipes:demo_block', count: 1 },
  }, null, 2),
)
await recipeFile(
  'src/main/resources/data/recipes/recipes/demo_block_again.json',
  JSON.stringify({
    type: 'minecraft:crafting_shapeless',
    ingredients: [{ item: 'recipes:ghost_dust' }, { tag: '#recipes:missing_tag' }],
    result: { id: 'recipes:demo_block', count: 1 },
  }, null, 2),
)
await recipeFile('src/main/resources/data/recipes/recipes/broken.json', '{ not json')

const forwardSchema = await load('forward/schema.js')
const forwardRun = await load('forward/run.js')
const forwardTypes = await load('forward/types.js')
const forwardArgs = (raw) =>
  forwardSchema.parseForwardArgs({ mode: 'recipe-audit', root: recipeRoot, ...raw }, { cwd: base, enabled: true })

await check('recipe-audit is registered as the 103rd mode', async () => {
  assert(forwardTypes.FORWARD_MODES.includes('recipe-audit'), 'the mode is missing')
  assert(forwardTypes.isEngineeringMode('recipe-audit') === false, 'recipe-audit must not need enableEngineering')
  assert(typeof forwardTypes.FORWARD_MODE_SUMMARY['recipe-audit'] === 'string', 'the mode has no summary line')
})

await check('a 1.21 target flags the legacy result field, folder and unknowns', async () => {
  const report = await forwardRun.runForward(forwardArgs({ target: 'neoforge 1.21.1' }))
  const codes = new Set(report.findings.map((item) => item.code))
  assert(codes.has('RECIPE_DEPRECATED_RESULT_ITEM'), 'the pre-1.20.5 result field was not flagged')
  assert(codes.has('RECIPE_LEGACY_FOLDER'), 'the plural folder was not flagged for 1.21')
  assert(codes.has('RECIPE_UNKNOWN_ID'), 'an unregistered id in our namespace was not flagged')
  assert(codes.has('RECIPE_UNKNOWN_TAG'), 'a missing tag was not flagged')
  assert(codes.has('RECIPE_UNPARSEABLE'), 'a broken recipe file was not flagged')
  assert(typeof report.data?.mermaid === 'string' && report.data.mermaid.startsWith('graph LR'), 'no crafting chain was drawn')
})

await check('a 1.20.1 target flags the newer field instead of the older one', async () => {
  const report = await forwardRun.runForward(forwardArgs({ target: 'forge 1.20.1' }))
  const codes = new Set(report.findings.map((item) => item.code))
  assert(codes.has('RECIPE_RESULT_ID_UNSUPPORTED'), 'result.id was not flagged for 1.20.1')
  assert(!codes.has('RECIPE_DEPRECATED_RESULT_ITEM'), 'result.item was flagged for a target that wants it')
  assert(!codes.has('RECIPE_LEGACY_FOLDER'), 'the plural folder was flagged for a target that requires it')
})

await check('an empty project reports that it found nothing instead of passing', async () => {
  const report = await forwardRun.runForward(
    forwardSchema.parseForwardArgs({ mode: 'recipe-audit', root: path.join(base, 'nowhere') }, { cwd: base, enabled: true }),
  )
  assert(report.findings.some((item) => item.code === 'RECIPE_NONE_FOUND'), 'a missing tree passed silently')
})

/* ----------------------------------------- vanilla id snapshots (recipe-audit) */

process.stdout.write('\n[5b] vanilla id snapshots\n')

const vanillaIds = await load('forward/vanilla-ids.js')

const vanillaRoot = path.join(base, 'recipe-vanilla')
async function vanillaFile(relative, text) {
  const target = path.join(vanillaRoot, relative)
  await mkdirp(path.dirname(target))
  await writeFile(target, text)
}
await vanillaFile('gradle.properties', 'mod_id=vanilla\nminecraft_version=1.21.1\nmod_version=1.0.0\nmod_group_id=com.example.vanilla\n')
await vanillaFile(
  'src/main/resources/data/vanilla/recipe/known.json',
  JSON.stringify({
    type: 'minecraft:crafting_shaped',
    pattern: ['#'],
    key: { '#': { item: 'minecraft:stick' } },
    result: { id: 'vanilla:demo', count: 1 },
  }, null, 2),
)
await vanillaFile(
  'src/main/resources/data/vanilla/recipe/unknown.json',
  JSON.stringify({
    type: 'minecraft:no_such_type',
    ingredients: [{ item: 'minecraft:not_a_real_item' }, { tag: '#minecraft:missing_tag' }],
    result: { id: 'vanilla:demo', count: 1 },
  }, null, 2),
)

const vanillaSnapshotPath = path.join(base, 'vanilla-ids.json')
await writeFile(vanillaSnapshotPath, `${JSON.stringify({
  format: 1,
  version: '1.21.1',
  source: 'test fixture (authored by this suite)',
  items: ['stick', 'minecraft:iron_ingot'],
  blocks: ['stone'],
  tags: ['planks'],
  recipe_types: ['crafting_shaped'],
}, null, 2)}\n`)

const vanillaArgs = (raw) =>
  forwardSchema.parseForwardArgs(
    { mode: 'recipe-audit', root: vanillaRoot, target: 'neoforge 1.21.1', ...raw },
    { cwd: base, enabled: true },
  )
const codesOf = (report) => new Set(report.findings.map((item) => item.code))

await check('a snapshot that carries no usable id list is refused, not guessed', async () => {
  assert(vanillaIds.parseVanillaSnapshot('{ not json').ok === false, 'invalid JSON was accepted')
  assert(vanillaIds.parseVanillaSnapshot(JSON.stringify({ items: [] })).ok === false, 'an empty list was treated as coverage')
  const loaded = vanillaIds.parseVanillaSnapshot(JSON.stringify({ items: ['minecraft:stick', 'not a name', 'mod:thing'], blocks: ['stone'] }))
  assert(loaded.ok === true, 'a usable snapshot was refused')
  assert(loaded.snapshot.kinds.join(',') === 'item,block', `coverage was ${loaded.snapshot.kinds.join(',')}`)
  assert(loaded.snapshot.ids.get('item').has('stick') === true, 'the namespace was not folded away')
  assert(loaded.snapshot.ids.get('item').size === 1, 'a foreign namespace or an illegal name leaked into the snapshot')
})

await check('a jar folds into a snapshot through its lang keys, tags and recipe types', async () => {
  const files = new Map([
    ['version.json', JSON.stringify({ id: '1.21.1', name: '1.21.1' })],
    ['assets/minecraft/lang/en_us.json', JSON.stringify({
      'item.minecraft.stick': 'Stick',
      'item.minecraft.iron_ingot': 'Iron Ingot',
      'block.minecraft.stone': 'Stone',
      'gui.done': 'Done',
    })],
    ['data/minecraft/tags/item/planks.json', '{"values":[]}'],
    ['data/minecraft/tags/item/flowers/small_flowers.json', '{"values":[]}'],
    ['data/minecraft/recipes/oak_planks.json', JSON.stringify({ type: 'minecraft:crafting_shapeless' })],
    ['data/minecraft/recipes/oops.json', '{ not json'],
  ])
  const loaded = await vanillaIds.snapshotFromJar(
    { entries: [...files.keys()].map((name) => ({ name })), readText: async (name) => files.get(name) },
    'synthetic client jar',
  )
  assert(loaded.ok === true, `the jar was refused: ${loaded.ok === false ? loaded.reason : ''}`)
  assert(loaded.snapshot.version === '1.21.1', `version was ${loaded.snapshot.version}`)
  assert(vanillaIds.describeCoverage(loaded.snapshot) === 'item, block, tag, recipe_type', `coverage was ${vanillaIds.describeCoverage(loaded.snapshot)}`)
  assert(loaded.snapshot.ids.get('item').size === 2, 'the lang keys did not become two items')
  assert(loaded.snapshot.ids.get('block').has('stone') === true, 'blocks were not read from the lang keys')
  assert(loaded.snapshot.ids.get('tag').has('flowers/small_flowers') === true, 'a nested tag id was lost')
  assert(loaded.snapshot.ids.get('recipe_type').has('crafting_shapeless') === true, 'the recipe type was not read')
  const file = vanillaIds.snapshotFileFrom(loaded.snapshot)
  assert(file.format === 1, 'the written format is not 1')
  assert(file.items.join(',') === 'iron_ingot,stick', `items were ${file.items.join(',')}`)
  assert(file.recipe_types.join(',') === 'crafting_shapeless', 'the recipe type did not survive the round trip')
})

await check('entity, enchantment and potion-effect lang keys become their own lists', async () => {
  const files = new Map([
    ['version.json', JSON.stringify({ id: '1.21.1' })],
    ['assets/minecraft/lang/en_us.json', JSON.stringify({
      'entity.minecraft.zombie': 'Zombie',
      'entity.minecraft.villager.farmer': 'Farmer',
      'enchantment.minecraft.sharpness': 'Sharpness',
      'enchantment.minecraft.sharpness.desc': 'Increases damage',
      'effect.minecraft.poison': 'Poison',
      'item.minecraft.tipped_arrow.effect.poison': 'Arrow of Poison',
      'item.minecraft.stick': 'Stick',
    })],
  ])
  const loaded = await vanillaIds.snapshotFromJar(
    { entries: [...files.keys()].map((name) => ({ name })), readText: async (name) => files.get(name) },
    'synthetic client jar',
  )
  assert(loaded.ok === true, `the jar was refused: ${loaded.ok === false ? loaded.reason : ''}`)
  const coverage = vanillaIds.describeCoverage(loaded.snapshot)
  assert(coverage === 'item, entity, enchantment, potion_effect', `coverage was ${coverage}`)
  assert([...loaded.snapshot.ids.get('entity')].join(',') === 'zombie', 'the villager profession label leaked into the entity list')
  assert([...loaded.snapshot.ids.get('enchantment')].join(',') === 'sharpness', 'the .desc label leaked into the enchantment list')
  assert([...loaded.snapshot.ids.get('potion_effect')].join(',') === 'poison', 'potion effects were not read from effect.minecraft.*')
  assert(loaded.snapshot.ids.get('item').size === 1, 'a lang suffix leaked into the item list')
  const file = vanillaIds.snapshotFileFrom(loaded.snapshot)
  assert(file.entities.join(',') === 'zombie' && file.enchantments.join(',') === 'sharpness' && file.potion_effects.join(',') === 'poison', 'the new lists did not survive the round trip')
})

await check('a snapshot turns unverified minecraft: ids into findings', async () => {
  const report = await forwardRun.runForward(vanillaArgs({ vanillaIdsPath: vanillaSnapshotPath }))
  const codes = codesOf(report)
  assert(codes.has('RECIPE_UNKNOWN_VANILLA_ID'), 'an item vanilla does not have was not flagged')
  assert(codes.has('RECIPE_UNKNOWN_VANILLA_TAG'), 'a tag vanilla does not define was not flagged')
  assert(codes.has('RECIPE_UNKNOWN_VANILLA_TYPE'), 'an unregistered recipe type was not flagged')
  const flagged = report.findings
    .filter((item) => typeof item.code === 'string' && item.code.startsWith('RECIPE_UNKNOWN_VANILLA'))
    .map((item) => item.message)
    .join(' | ')
  assert(flagged.includes('not_a_real_item'), `the unknown item was not named: ${flagged}`)
  assert(flagged.includes('missing_tag'), `the unknown tag was not named: ${flagged}`)
  assert(flagged.includes('no_such_type'), `the unknown type was not named: ${flagged}`)
  assert(!flagged.includes('stick') && !flagged.includes('planks') && !flagged.includes('crafting_shaped'), `a known id was flagged: ${flagged}`)
  assert(codes.has('RECIPE_VANILLA_COVERAGE'), 'the coverage line was not reported')
  assert(!codes.has('RECIPE_VANILLA_UNCHECKED'), 'a supplied snapshot was still called unchecked')
  const vanilla = report.data?.vanilla
  assert(vanilla?.checked === true, 'the report does not record that vanilla was checked')
  assert(vanilla.covers.join(',') === 'item,block,tag,recipe_type', `coverage was ${vanilla.covers}`)
  assert(vanilla.references >= 3, `expected at least 3 minecraft: references, got ${vanilla.references}`)
  assert(vanilla.unknownIds === 1 && vanilla.unknownTags === 1 && vanilla.unknownTypes === 1, 'the counters do not match the findings')
})

await check('a kind the snapshot does not carry is unchecked, not clean', async () => {
  const partialPath = path.join(base, 'vanilla-ids-items-only.json')
  await writeFile(partialPath, `${JSON.stringify({ format: 1, version: '1.21.1', source: 'items only', items: ['stick'] }, null, 2)}\n`)
  const report = await forwardRun.runForward(vanillaArgs({ vanillaIdsPath: partialPath }))
  const codes = codesOf(report)
  assert(!codes.has('RECIPE_UNKNOWN_VANILLA_TAG'), 'an uncovered tag kind was flagged anyway')
  assert(!codes.has('RECIPE_UNKNOWN_VANILLA_TYPE'), 'an uncovered recipe-type kind was flagged anyway')
  const vanilla = report.data?.vanilla
  assert(vanilla?.covers.join(',') === 'item', `coverage was ${vanilla?.covers}`)
  assert(vanilla.unknownTags === 0 && vanilla.unknownTypes === 0, 'counters moved for kinds the snapshot cannot answer for')
})

await check('the ids a tag file lists are checked against the snapshot', async () => {
  const tagRoot = path.join(base, 'recipe-vanilla-tags')
  const putTag = async (relative, text) => {
    const target = path.join(tagRoot, relative)
    await mkdirp(path.dirname(target))
    await writeFile(target, text)
  }
  await putTag('gradle.properties', 'mod_id=tagged\nminecraft_version=1.21.1\nmod_version=1.0.0\nmod_group_id=com.example.tagged\n')
  await putTag(
    'src/main/resources/data/tagged/recipe/known.json',
    JSON.stringify({ type: 'minecraft:crafting_shaped', pattern: ['#'], key: { '#': { item: 'minecraft:stick' } }, result: { id: 'tagged:demo', count: 1 } }, null, 2),
  )
  await putTag(
    'src/main/resources/data/tagged/tags/entity_type/mobs.json',
    JSON.stringify({ values: ['minecraft:zombie', 'minecraft:zombie_man', { id: 'minecraft:skeleton', required: false }, '#minecraft:arrows'] }, null, 2),
  )
  await putTag(
    'src/main/resources/data/tagged/tags/enchantment/strong.json',
    JSON.stringify({ values: ['minecraft:sharpness', 'minecraft:sharpness_ii'] }, null, 2),
  )
  await putTag(
    'src/main/resources/data/tagged/tags/item/food.json',
    JSON.stringify({ values: ['minecraft:stick', 'minecraft:not_food'] }, null, 2),
  )
  const fullPath = path.join(base, 'vanilla-ids-full.json')
  await writeFile(fullPath, `${JSON.stringify({
    format: 1,
    version: '1.21.1',
    source: 'test fixture (authored by this suite)',
    items: ['stick'],
    blocks: ['stone'],
    tags: ['planks'],
    recipe_types: ['crafting_shaped'],
    entities: ['zombie', 'skeleton'],
    enchantments: ['sharpness'],
    potion_effects: ['poison'],
  }, null, 2)}\n`)
  const report = await forwardRun.runForward(
    forwardSchema.parseForwardArgs(
      { mode: 'recipe-audit', root: tagRoot, target: 'neoforge 1.21.1', vanillaIdsPath: fullPath },
      { cwd: base, enabled: true },
    ),
  )
  const codes = codesOf(report)
  assert(codes.has('RECIPE_UNKNOWN_VANILLA_TAG_ENTRY'), 'a tag entry vanilla does not have was not flagged')
  const flagged = report.findings
    .filter((item) => item.code === 'RECIPE_UNKNOWN_VANILLA_TAG_ENTRY')
    .map((item) => item.message)
    .join(' | ')
  assert(flagged.includes('zombie_man') && flagged.includes('sharpness_ii') && flagged.includes('not_food'), `the unknown tag entries were not named: ${flagged}`)
  assert(!flagged.includes('minecraft:zombie ') && !flagged.includes('skeleton') && !flagged.includes('minecraft:sharpness ') && !flagged.includes('arrows'), `a known id or a tag reference was flagged: ${flagged}`)
  assert(!codes.has('RECIPE_UNKNOWN_VANILLA_ID'), 'the recipe itself was flagged through the tag scan')
  const vanilla = report.data?.vanilla
  assert(vanilla?.unknownTagEntries === 3, `expected 3 unknown tag entries, got ${vanilla?.unknownTagEntries}`)
  assert(vanilla.tagEntries === 7, `expected 7 checked tag entries, got ${vanilla?.tagEntries}`)
  assert(vanilla.covers.includes('potion_effect'), 'the coverage list dropped the potion-effect kind')
})

await check('without a snapshot minecraft: ids are reported as unchecked', async () => {
  const report = await forwardRun.runForward(vanillaArgs({}))
  const codes = codesOf(report)
  assert(codes.has('RECIPE_VANILLA_UNCHECKED'), 'the minecraft: references passed silently')
  assert(!codes.has('RECIPE_UNKNOWN_VANILLA_ID'), 'an id was flagged without a snapshot to compare against')
  assert(report.data?.vanilla.checked === false, 'the report claims vanilla was checked')
})

await check('an unreadable snapshot path is a finding, not a crash', async () => {
  const report = await forwardRun.runForward(vanillaArgs({ vanillaIdsPath: path.join(base, 'nope.json') }))
  const codes = codesOf(report)
  assert(codes.has('RECIPE_VANILLA_SNAPSHOT_UNREADABLE'), 'a missing snapshot passed silently')
  assert(codes.has('RECIPE_VANILLA_UNCHECKED'), 'the audit did not fall back to reporting unchecked')
  assert(typeof report.data?.vanilla.unreadable === 'string', 'the reason was not recorded')
})

await check('a snapshot from another Minecraft version says so', async () => {
  const report = await forwardRun.runForward(
    forwardSchema.parseForwardArgs(
      { mode: 'recipe-audit', root: vanillaRoot, target: 'forge 1.20.1', vanillaIdsPath: vanillaSnapshotPath },
      { cwd: base, enabled: true },
    ),
  )
  const stale = report.findings.find((item) => item.code === 'RECIPE_VANILLA_SNAPSHOT_STALE')
  assert(stale !== undefined, 'a version mismatch passed silently')
  assert(stale.message.includes('1.21.1') && stale.message.includes('1.20.1'), `the message does not name both versions: ${stale.message}`)
})

/* ------------------------------------------------------------ log rotation */

/* ----------------------------------------- potion effect ids (recipe-audit) */

process.stdout.write('\n[5c] potion effect ids\n')

const potionRoot = path.join(base, 'recipe-potions')
async function potionFile(relative, text) {
  const target = path.join(potionRoot, relative)
  await mkdirp(path.dirname(target))
  await writeFile(target, text)
}
await potionFile('gradle.properties', 'mod_id=potions\nminecraft_version=1.21.1\nmod_version=1.0.0\nmod_group_id=com.example.potions\n')
await potionFile(
  'src/main/resources/data/potions/recipe/known.json',
  JSON.stringify({ type: 'minecraft:crafting_shaped', pattern: ['#'], key: { '#': { item: 'minecraft:stick' } }, result: { id: 'potions:demo', count: 1 } }, null, 2),
)
await potionFile(
  'src/main/resources/data/potions/potion/strength.json',
  JSON.stringify({
    custom_effects: [
      { id: 'minecraft:strength', duration: 3600, amplifier: 0 },
      { id: 'minecraft:poison', duration: 200 },
      { id: 'potions:own_effect' },
    ],
    name: 'minecraft:not_an_effect_reference',
  }, null, 2),
)
await potionFile('src/main/resources/data/potions/potion/broken.json', '{ not json')

const potionSnapshotPath = path.join(base, 'vanilla-ids-potions.json')
await writeFile(potionSnapshotPath, `${JSON.stringify({
  format: 1,
  version: '1.21.1',
  source: 'test fixture (authored by this suite)',
  items: ['stick'],
  blocks: ['stone'],
  tags: ['planks'],
  recipe_types: ['crafting_shaped'],
  entities: ['zombie'],
  enchantments: ['sharpness'],
  potion_effects: ['poison'],
}, null, 2)}\n`)

const potionArgs = (raw) =>
  forwardSchema.parseForwardArgs(
    { mode: 'recipe-audit', root: potionRoot, target: 'neoforge 1.21.1', ...raw },
    { cwd: base, enabled: true },
  )

await check('a potion file is read for effect ids, and only those ids', async () => {
  const report = await forwardRun.runForward(potionArgs({ vanillaIdsPath: potionSnapshotPath }))
  const codes = codesOf(report)
  assert(codes.has('RECIPE_UNKNOWN_VANILLA_EFFECT'), 'an effect vanilla does not have was not flagged')
  const flagged = report.findings
    .filter((item) => item.code === 'RECIPE_UNKNOWN_VANILLA_EFFECT')
    .map((item) => item.message)
    .join(' | ')
  assert(flagged.includes('strength'), `the unknown effect was not named: ${flagged}`)
  assert(!flagged.includes('poison '), `a known effect was flagged: ${flagged}`)
  assert(!flagged.includes('own_effect'), `a mod-owned effect id was checked against vanilla: ${flagged}`)
  assert(!flagged.includes('not_an_effect_reference'), `a plain string was read as an effect id: ${flagged}`)
  const vanilla = report.data?.vanilla
  assert(vanilla?.potionFiles === 1, `expected 1 readable potion file, got ${vanilla?.potionFiles}`)
  assert(vanilla.effectReferences === 2, `expected 2 minecraft: effect ids, got ${vanilla.effectReferences}`)
  assert(vanilla.unknownEffects === 1, `expected 1 unknown effect, got ${vanilla.unknownEffects}`)
  const tables = report.data?.tables ?? []
  assert(tables.some((table) => table.title === 'Potions'), 'the potion table was not rendered')
})

await check('a malformed potion file is reported without inflating the recipe count', async () => {
  const report = await forwardRun.runForward(potionArgs({ vanillaIdsPath: potionSnapshotPath }))
  const broken = report.findings.filter((item) => item.code === 'RECIPE_UNPARSEABLE' && String(item.file ?? '').includes('potion/broken.json'))
  assert(broken.length === 1, 'the unparseable potion file was not reported')
  assert(report.data?.recipes === 1, `the recipe count moved to ${report.data?.recipes}`)
})

await check('without a snapshot the effect ids are counted as unchecked, not as clean', async () => {
  const report = await forwardRun.runForward(potionArgs({}))
  const codes = codesOf(report)
  assert(!codes.has('RECIPE_UNKNOWN_VANILLA_EFFECT'), 'an effect was flagged without a snapshot')
  const unchecked = report.findings.find((item) => item.code === 'RECIPE_VANILLA_UNCHECKED')
  assert(unchecked !== undefined, 'the minecraft: effect ids passed silently')
  assert(unchecked.message.includes('potion effect'), `the unchecked line does not name the effects: ${unchecked.message}`)
  assert(report.data?.vanilla.effectReferences === 2, 'the effect references were not counted')
})

await check('a snapshot without the potion_effect kind leaves the effects unchecked', async () => {
  const report = await forwardRun.runForward(potionArgs({ vanillaIdsPath: vanillaSnapshotPath }))
  const codes = codesOf(report)
  assert(!codes.has('RECIPE_UNKNOWN_VANILLA_EFFECT'), 'an uncovered kind was flagged anyway')
  assert(report.data?.vanilla.unknownEffects === 0, 'the unknown-effect counter moved for an uncovered kind')
  assert(report.data?.vanilla.effectReferences === 2, 'the effect references stopped being counted')
})

process.stdout.write('\n[6] compliance log rotation\n')

const auditLogModule = await load('core/audit.js')

await check('a log above the cap is rotated and the entry still lands', async () => {
  const logPath = path.join(base, 'logs', 'audit.jsonl')
  await mkdirp(path.dirname(logPath))
  await writeFile(logPath, 'x'.repeat(400))
  const rotated = await auditLogModule.rotateAuditLog(logPath, 100, 3)
  assert(rotated === true, 'nothing rotated although the file was over the cap')
  assert(existsSync(`${logPath}.1`), 'the previous generation was not kept')
  assert(!existsSync(logPath), 'the live log survived the rename')
  await auditLogModule.appendAudit(logPath, { ts: new Date().toISOString(), tool: 'decompile_mc_mod_jar', mode: 'inspect', decision: 'allowed' }, { maxBytes: 100, archives: 3 })
  const written = await readFile(logPath, 'utf8')
  assert(written.includes('inspect'), 'the entry was not appended after rotation')
  assert(rotated === true, 'the second rotation did not report')
})

await check('rotation keeps only the configured number of generations', async () => {
  const logPath = path.join(base, 'logs', 'capped.jsonl')
  await mkdirp(path.dirname(logPath))
  for (let index = 0; index < 6; index += 1) {
    await writeFile(logPath, 'y'.repeat(300))
    await auditLogModule.appendAudit(
      logPath,
      { ts: new Date().toISOString(), tool: 'decompile_mc_mod_jar', mode: 'inspect', decision: 'allowed' },
      { maxBytes: 100, archives: 3 },
    )
  }
  assert(existsSync(`${logPath}.3`), 'the third generation is missing')
  assert(!existsSync(`${logPath}.4`), 'more generations were kept than configured')
})

await check('an under-cap log is left alone', async () => {
  const logPath = path.join(base, 'logs', 'small.jsonl')
  await mkdirp(path.dirname(logPath))
  await writeFile(logPath, 'short')
  const rotated = await auditLogModule.rotateAuditLog(logPath, 1024)
  assert(rotated === false, 'a small log was rotated')
  assert(!existsSync(`${logPath}.1`), "a generation appeared for a small log")
})

/* ------------------------------------------------------------ batch recover */

process.stdout.write('\n[7] batch recovery\n')

const batchModule = await load('core/batch.js')

await check('recover puts failed jobs back to pending and clears the pause', async () => {
  const outputRoot = path.join(base, 'batches')
  const stateDir = path.join(outputRoot, '.dsh-batches')
  await mkdirp(stateDir)
  const id = 'batchrecover01'
  const jarPath = path.join(fixtures, 'demo-forge.jar')
  const state = {
    id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    paused: true, cancelled: false, concurrency: 1,
    jobs: [
      { id: 'job1', jarPath, outputDir: path.join(outputRoot, 'job1'), status: 'failed', error: 'Interrupted: the process running this batch exited.' },
      { id: 'job2', jarPath, outputDir: path.join(outputRoot, 'job2'), status: 'pending' },
      { id: 'job3', jarPath, outputDir: path.join(outputRoot, 'job3'), status: 'done', filesWritten: 3 },
    ],
    statePath: path.join(stateDir, `${id}.json`),
  }
  await writeFile(state.statePath, JSON.stringify(state))
  const control = { cwd: base, outputRoot }
  const recovery = await batchModule.recoverBatch(id, control)
  assert(recovery.requeued.includes('job1'), 'the failed job was not requeued')
  assert(recovery.summary.paused === false, 'the queue stayed paused')
  const after = JSON.parse(await readFile(state.statePath, 'utf8'))
  const first = after.jobs.find((job) => job.id === 'job1')
  assert(first.status === 'pending', `job1 is still ${first.status}`)
  assert(first.error === undefined, 'the stale error text survived')
  const third = after.jobs.find((job) => job.id === 'job3')
  assert(third.status === 'done', 'a finished job was reset')
  assert(recovery.jobs.length === 3, 'the recovery did not return the queue')
  assert(recovery.started === false, 'a caller without an executor was promised a worker')
  assert(typeof recovery.reason === 'string' && recovery.reason.includes('executor'), `the reason was ${recovery.reason}`)
})

await check('recover with an executor restarts the queue instead of only rewriting state', async () => {
  const outputRoot = path.join(base, 'batches')
  const stateDir = path.join(outputRoot, '.dsh-batches')
  await mkdirp(stateDir)
  const id = 'batchrecover02'
  const jarPath = path.join(fixtures, 'demo-forge.jar')
  const state = {
    id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    paused: true, cancelled: false, concurrency: 1,
    jobs: [
      { id: 'job1', jarPath, outputDir: path.join(outputRoot, 'job1'), status: 'failed', error: 'Interrupted: the process running this batch exited.' },
      { id: 'job2', jarPath, outputDir: path.join(outputRoot, 'job2'), status: 'pending' },
    ],
    statePath: path.join(stateDir, `${id}.json`),
  }
  await writeFile(state.statePath, JSON.stringify(state))
  const ran = []
  const recovery = await batchModule.recoverBatch(id, {
    cwd: base,
    outputRoot,
    executor: async (job) => {
      ran.push(job.id)
      return { filesWritten: 7 }
    },
  })
  assert(recovery.started === true, `the queue was not restarted: ${recovery.reason}`)
  assert(recovery.reason === undefined, 'a started queue still carried a reason')
  let after = JSON.parse(await readFile(state.statePath, 'utf8'))
  const deadline = Date.now() + 8000
  while (Date.now() < deadline && after.jobs.some((job) => job.status !== 'done')) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    after = JSON.parse(await readFile(state.statePath, 'utf8'))
  }
  assert(ran.length === 2, `the worker ran ${ran.length} job(s), expected 2`)
  assert(after.jobs.every((job) => job.status === 'done'), `statuses were ${after.jobs.map((job) => job.status).join(',')}`)
  assert(after.jobs.every((job) => job.filesWritten === 7), 'the worker result was not recorded')
  const teardown = Date.now() + 4000
  while (Date.now() < teardown && batchModule.isBatchLive(state.statePath)) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert(batchModule.isBatchLive(state.statePath) === false, 'the queue still claims to be live after finishing')

  const again = await batchModule.recoverBatch(id, { cwd: base, outputRoot, executor: async () => ({}) })
  assert(again.started === false, 'a finished queue was restarted')
  assert(typeof again.reason === 'string' && again.reason.includes('done'), `the reason was ${again.reason}`)
})

await check('batch-control accepts the recover action', async () => {
  const parsed = toolSchema.parseToolArgs({ iOwnTheRights: true, jarPath: jijHost, mode: 'batch-control', batchId: 'batchrecover01', batchAction: 'recover' }, { cwd: base })
  assert(parsed.batchAction === 'recover', 'the action was not accepted')
  let rejected = false
  try {
    toolSchema.parseToolArgs({ iOwnTheRights: true, jarPath: jijHost, mode: 'batch-control', batchAction: 'nonsense' }, { cwd: base })
  } catch {
    rejected = true
  }
  assert(rejected, 'an unknown action was accepted')
})

/* ---------------------------------------------------------- vendor manifest */

process.stdout.write('\n[8] vendor manifest\n')

await check('every jar in vendor/ is listed with its digest', async () => {
  const manifest = JSON.parse(await readFile(path.join(pluginRoot, 'vendor', 'manifest.json'), 'utf8'))
  const names = manifest.jars.map((entry) => entry.file).sort()
  assert(names.join(',') === 'cfr.jar,fernflower.jar,procyon.jar,vineflower.jar', `unexpected list: ${names.join(',')}`)
  for (const entry of manifest.jars) {
    assert(/^[0-9a-f]{64}$/.test(entry.sha256), `${entry.file} has no sha256`)
    assert(typeof entry.version === 'string' && entry.version.length > 0, `${entry.file} has no version`)
    assert(typeof entry.bytes === 'number' && entry.bytes > 0, `${entry.file} has no size`)
  }
})
/* --------------------------------------------------------- copyright notice */

process.stdout.write('\n[9] copyright notice\n')

await check('the report notice comes from the plugin setting', async () => {
  const copyright = await load('copyright.js')
  assert(copyright.DEFAULT_COPYRIGHT_NOTICE.includes('版权提示'), 'the built-in notice went missing')
  assert(configModule.normalizeConfig({}).copyrightNotice === '', 'the setting did not default to empty')
  assert(configModule.normalizeConfig({ copyrightNotice: '自定义声明' }).copyrightNotice === '自定义声明', 'the setting was not read')
  try {
    copyright.setCopyrightNotice('内部政策：仅用于已授权 jar 的研究。')
    const report = await auditRun.runAudit(auditArgs({ mode: 'strings' }))
    assert(report.copyrightNotice === '内部政策：仅用于已授权 jar 的研究。', `the report carried ${report.copyrightNotice}`)
    assert(copyright.currentCopyrightNotice() === '内部政策：仅用于已授权 jar 的研究。', 'the active notice was not updated')
  } finally {
    copyright.setCopyrightNotice(undefined)
  }
  const restored = await auditRun.runAudit(auditArgs({ mode: 'strings' }))
  assert(restored.copyrightNotice === copyright.DEFAULT_COPYRIGHT_NOTICE, `a blank setting did not restore the built-in notice: ${restored.copyrightNotice}`)
})

/* ------------------------------------------------------------------ summary */

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1
void emptyJar
void writeFile