#!/usr/bin/env node
/**
 * Regressions pinned during the v1.0 maintenance round (2026-11-20).
 *
 * Every check here covers a defect that shipped in 0.12.0 or earlier:
 *   - the bytecode rule file this plugin exports could not be imported again
 *   - a capped scan looked exactly like a complete one
 *   - the JEI / EMI templates emitted 1.21-only `ResourceLocation` factories on
 *     every target, so generated code did not compile on 1.20.1 / 1.20.4
 *   - the authoring tag / recipe folders switched at 1.20.5 while the datapack
 *     modes switched at 1.21, so the two modules disagreed about the same path
 *   - the build-matrix NeoForge versions were a ternary chain whose fallback
 *     silently claimed the newest loader for any unknown version
 *
 * Runs without a JDK: no decompiler is invoked.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseAuditArgs } from '../lib/audit/schema.js'
import { runAudit } from '../lib/audit/run.js'
import { dataFolder, resolveTarget, tagFolder, usesSingularDataFolders } from '../lib/author/targets.js'
import { generateSnippet } from '../lib/author/snippets.js'
import { mcVersionAtLeast, resourceLocationExpr } from '../lib/forward/util.js'
import { profileFor } from '../lib/forward/types.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const jarPath = path.join(here, 'fixtures', 'demo-deep.jar')
// demo-deep holds a single class, so the cap test needs a jar with more than one.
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

const base = await mkdtemp(path.join(tmpdir(), 'dsh-v100-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'ws')

const auditArgs = (raw) =>
  parseAuditArgs({ jarPath, iOwnTheRights: true, ...raw }, { cwd: base, enabled: true, deep: true })

try {
  process.stdout.write('[1] bytecode rule files round-trip\n')
  const exportDir = path.join(base, 'rules')
  await runAudit(auditArgs({ mode: 'bytecode-rules', exportRules: true, outputDir: exportDir }))
  const ruleFile = path.join(exportDir, 'mc-mod-bytecode-rules.json')
  const exported = JSON.parse(await readFile(ruleFile, 'utf8'))
  check('baseline exports', Array.isArray(exported.rules) && exported.rules.length >= 4)
  const reimported = await runAudit(auditArgs({ mode: 'bytecode-rules', rulesPath: ruleFile }))
  check('the exported file is accepted again', reimported.data.source === ruleFile, reimported.data.source)
  check('no validation problem on reimport', reimported.findings.every((item) => item.code !== 'RULES_PROBLEM'))
  check('every exported rule survived', reimported.data.rules === exported.rules.length, String(reimported.data.rules))

  process.stdout.write('[2] semantic rule files round-trip\n')
  const semDir = path.join(base, 'sem')
  await runAudit(auditArgs({ mode: 'semantic-rules', exportRules: true, outputDir: semDir }))
  const semFile = path.join(semDir, 'mc-mod-semantic-rules.json')
  const sem = await runAudit(auditArgs({ mode: 'semantic-rules', rulesPath: semFile }))
  check('the exported semantic rules run', sem.findings.length > 0, `${sem.findings.length} finding(s)`)

  process.stdout.write('[3] a capped scan says it was capped\n')
  const capped = await runAudit(
    parseAuditArgs({ jarPath: forgeJar, iOwnTheRights: true, mode: 'strings', maxClasses: 1 }, { cwd: base, enabled: true, deep: true }),
  )
  const notice = capped.findings.find((item) => item.code === 'SCAN_TRUNCATED')
  check('truncation is reported', notice !== undefined)
  check('the notice counts what it dropped', /skipped \d+/.test(notice?.message ?? ''), notice?.message)
  const full = await runAudit(
    parseAuditArgs({ jarPath: forgeJar, iOwnTheRights: true, mode: 'strings' }, { cwd: base, enabled: true, deep: true }),
  )
  check('an uncapped scan stays quiet', full.findings.every((item) => item.code !== 'SCAN_TRUNCATED'))

  process.stdout.write('[4] ResourceLocation follows the target\n')
  check('1.20.1 keeps the constructor', resourceLocationExpr('1.20.1', 'a', 'b') === 'new ResourceLocation("a", "b")')
  check('1.20.4 keeps the constructor', resourceLocationExpr('1.20.4', 'a', 'b').startsWith('new ResourceLocation('))
  check('1.20.6 uses the factory', resourceLocationExpr('1.20.6', 'a', 'b').startsWith('ResourceLocation.fromNamespaceAndPath('))
  check('1.21.11 uses the factory', resourceLocationExpr('1.21.11', 'a', 'b').startsWith('ResourceLocation.fromNamespaceAndPath('))
  check('version compare handles minor bumps', mcVersionAtLeast('1.21.1', '1.20.5') && !mcVersionAtLeast('1.20.4', '1.20.5'))

  process.stdout.write('[5] data pack folders switch at 1.21, not 1.20.5\n')
  const t1206 = resolveTarget('neoforge', '1.20.6')
  const t1211 = resolveTarget('neoforge', '1.21.1')
  check('1.20.6 keeps plural tag folders', tagFolder(t1206, 'blocks') === 'blocks', tagFolder(t1206, 'blocks'))
  check('1.21.1 uses singular tag folders', tagFolder(t1211, 'blocks') === 'block', tagFolder(t1211, 'blocks'))
  check('1.20.6 keeps recipes/', dataFolder(t1206, 'recipes') === 'recipes', dataFolder(t1206, 'recipes'))
  check('1.21.1 uses recipe/', dataFolder(t1211, 'recipes') === 'recipe', dataFolder(t1211, 'recipes'))
  check('the two modules agree', usesSingularDataFolders(t1206) === false && usesSingularDataFolders(t1211) === true)
  const recipe = generateSnippet('recipe', { target: t1211, modId: 'demomod', pkg: 'com.example.demomod', className: 'Example', indent: '  ' })
  check('the recipe snippet follows the gate', recipe.files[0].path.includes('/recipe/'), recipe.files[0].path)
  const oldRecipe = generateSnippet('recipe', { target: t1206, modId: 'demomod', pkg: 'com.example.demomod', className: 'Example', indent: '  ' })
  check('and so does the 1.20.6 one', oldRecipe.files[0].path.includes('/recipes/'), oldRecipe.files[0].path)

  process.stdout.write('[6] the JEI plugin id follows the target\n')
  const jeiOld = generateSnippet === undefined ? '' : null // keep the import honest
  void jeiOld
  const jeiReport = await (async () => {
    const { parseForwardArgs } = await import('../lib/forward/schema.js')
    const { runForward } = await import('../lib/forward/run.js')
    const root = path.join(base, 'jei')
    await rm(root, { recursive: true, force: true })
    const args = parseForwardArgs(
      { mode: 'jei', root, modId: 'demomod', target: 'forge 1.20.1', integration: 'jei', dryRun: false, overwrite: true },
      { cwd: base, enabled: true },
    )
    const report = await runForward(args)
    const file = report.files.find((item) => item.path.endsWith('.java'))
    return readFile(file.path, 'utf8')
  })()
  check('forge 1.20.1 gets the constructor', jeiReport.includes('new ResourceLocation("demomod", "jei_plugin")'), 'factory emitted on 1.20.1')

  process.stdout.write('[7] build-matrix versions are pinned, not guessed\n')
  check('1.21.11 is pinned', profileFor('neoforge 1.21.11').mcVersion === '1.21.11')
  const matrixReport = await (async () => {
    const { parseForwardArgs } = await import('../lib/forward/schema.js')
    const { runForward } = await import('../lib/forward/run.js')
    const root = path.join(base, 'matrix')
    await rm(root, { recursive: true, force: true })
    const args = parseForwardArgs(
      { mode: 'build-matrix', root, modId: 'demomod', targets: ['neoforge 1.21.11', 'forge 1.20.1'], dryRun: false, overwrite: true },
      { cwd: base, enabled: true, engineering: true },
    )
    const report = await runForward(args)
    const script = report.files.find((item) => item.path.replaceAll('\\', '/').endsWith('platforms/1.21.11-neoforge/build.gradle.kts'))
    return { report, text: await readFile(script.path, 'utf8') }
  })()
  check('the 1.21.11 platform uses its pinned loader', matrixReport.text.includes('21.11.30'), 'loader version')
  check('no unpinned warning for a known version', matrixReport.report.findings.every((item) => item.code !== 'MATRIX_UNPINNED_LOADER'))

  process.stdout.write('[8] deep modes survive a real constant pool\n')
  const { readClassCode } = await import('../lib/core/code-reader.js')
  const { ZipArchive } = await import('../lib/core/zip.js')
  const { formatListing } = await import('../lib/core/bytecode.js')
  const { isOpaqueBranch } = await import('../lib/audit/deep/reach.js')

  // `readPool` used to leave holes (new Array(count) is sparse, and .map skips
  // holes), so `pool.classNames[notAClass]` was `undefined` and every consumer
  // that did `.replace(...)` on it threw. A listing of a class with an Integer
  // constant and a lambda exercises both the pool and the operand renderer.
  const archive = await ZipArchive.open(jarPath)
  try {
    const entry = archive.entries.find((item) => item.name.endsWith('literals/LiteralShapes.class'))
    const literalClass = readClassCode(await archive.read(entry))
    const dense = ['utf8', 'classNames', 'strings'].every((key) =>
      literalClass.pool[key].every((slot) => slot !== undefined))
    check('pool arrays are dense, not sparse', dense, 'no hole survives readPool')
    check('class slots stay empty strings', literalClass.pool.classNames.some((slot) => slot === ''))
    const listing = formatListing(literalClass).text
    check('an Integer constant renders by index', listing.includes('// constant #'))
    check('no "undefined" leaks into a listing', !listing.includes('undefined'), 'operand renderer')
  } finally {
    await archive.close()
  }

  const codesOf = (report) => report.findings.map((item) => item.code)

  const deepStrings = await runAudit(auditArgs({ mode: 'strings' }))
  check(
    'readable config text and a sha1 digest are not encryption evidence',
    deepStrings.data.samples.every((sample) => sample.kind === 'hash'),
    deepStrings.data.samples.map((sample) => sample.kind).join(','),
  )
  check(
    'an ordinary String helper is not a decryptor',
    deepStrings.data.decryptors.every((item) => item.method !== 'unquote'),
    deepStrings.data.decryptors.map((item) => item.method).join(','),
  )

  const encodedStrings = await runAudit(
    parseAuditArgs(
      { jarPath: path.join(here, 'fixtures', 'demo-encoded.jar'), iOwnTheRights: true, mode: 'strings' },
      { cwd: base, enabled: true, deep: true },
    ),
  )
  check('a real encoded blob is still reported', encodedStrings.data.verdict === 'string-encryption', 'verdict')
  check('the blob is classified as base64, not hash', encodedStrings.data.samples.some((sample) => sample.kind === 'base64'))

  const reach = await runAudit(auditArgs({ mode: 'reachability' }))
  check(
    'a length guard is not an opaque predicate',
    !codesOf(reach).includes('OPAQUE_PREDICATE'),
    codesOf(reach).join(','),
  )
  check('reachability still reports a clean verdict', codesOf(reach).includes('REACHABILITY_CLEAN'))

  // `if_icmp*` pops two slots, so only a pair of constants is opaque. Driving
  // the predicate directly keeps the true positive pinned: javac folds every
  // constant condition away, so a source fixture cannot express this shape.
  const op = (mnemonic) => ({ offset: 0, mnemonic, operands: '', comment: '' })
  check(
    'two constant operands are an opaque predicate',
    isOpaqueBranch([op('iconst_1'), op('iconst_1'), op('if_icmpeq')], 2) === true,
  )
  check(
    'one constant and one computed value is not',
    isOpaqueBranch([op('invokevirtual'), op('iconst_2'), op('if_icmplt')], 2) === false,
  )
  check('a null check is not', isOpaqueBranch([op('aload_0'), op('ifnull')], 1) === false)
  check('a single-operand branch on a constant is', isOpaqueBranch([op('iconst_0'), op('ifeq')], 1) === true)

  // A JiJ wrapper (Fabric API, multi-version jars) holds every class inside a
  // nested jar, so a bare "0 class(es)" reads as a broken plugin.
  const inspectNested = await (async () => {
    const { parseToolArgs } = await import('../lib/tool/schema.js')
    const { executeDecompileTool } = await import('../lib/tool/execute.js')
    const { normalizeConfig } = await import('../lib/config.js')
    const context = { cwd: base, pluginRoot: path.join(here, '..'), enabled: true, config: normalizeConfig({}) }
    const args = parseToolArgs(
      { iOwnTheRights: true, jarPath: path.join(here, 'fixtures', 'demo-nested.jar'), mode: 'inspect' },
      context,
    )
    return executeDecompileTool(args, context)
  })()
  check(
    'a nested-jar-only jar explains the 0 classes',
    inspectNested.nextSteps.some((step) => step.includes('nested jar')),
    inspectNested.nextSteps.join(' | '),
  )

  process.stdout.write('[9] cache keys and config clamps\n')
  const { taskCacheKey } = await import('../lib/core/task-cache.js')
  const { normalizeConfig } = await import('../lib/config.js')
  const keyBase = { sha256: 'f'.repeat(64), mode: 'decompile' }
  check(
    'a mounted classpath changes the cache key',
    taskCacheKey(keyBase) !== taskCacheKey({ ...keyBase, extraLibs: ['C:/mc/client.jar'] }),
  )
  check('exclude is still part of the cache key', taskCacheKey(keyBase) !== taskCacheKey({ ...keyBase, exclude: ['com/**'] }))
  check('an empty extraLibs matches the default key', taskCacheKey(keyBase) === taskCacheKey({ ...keyBase, extraLibs: [] }))
  const clamped = normalizeConfig({ threads: 999, timeoutMs: 1, decompiler: 'bogus', logLines: 0, cacheMaxMb: -5 })
  check('threads clamp to 32', clamped.threads === 32, String(clamped.threads))
  check('timeout floors at 10s', clamped.timeoutMs === 10_000, String(clamped.timeoutMs))
  check('an unknown decompiler falls back to auto', clamped.decompiler === 'auto', clamped.decompiler)
  check('logLines floors at 5', clamped.logLines === 5, String(clamped.logLines))
  check('a negative cache cap means no cap', clamped.cacheMaxMb === 0, String(clamped.cacheMaxMb))
} finally {
  await rm(base, { recursive: true, force: true })
}

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1