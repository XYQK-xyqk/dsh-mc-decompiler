/**
 * v1.1.0 — regression checks derived from the pitfalls recorded in
 * `../procedures/_inbox.md`.
 *
 * Each section pins one lesson that already cost a debugging round, so the
 * lesson cannot silently come back:
 *
 *   [1] file-name globs must not go through `globToRegExp` (dots become slashes)
 *   [2] `parseJsonLoose` throws on broken JSON, so every caller needs try/catch
 *   [3] `writeGenerated` returns `skipped` for BOTH "dry run" and "already exists"
 *   [4] no source file may mix CRLF and LF internally (patch scripts key on EOL)
 *   [5] `lib/` must not be older than `src/` (tests import the build output)
 *   [6] the counts written in README / CHANGELOG / checklist must match the code
 *   [7] one broken recipe JSON must not abort the whole recipe audit
 *   [8] `auditLogMaxMb` is clamped by `normalizeConfig`
 *
 * Everything is built here: project trees land in a throwaway temp directory and
 * the compiled modules are resolved through `DSH_MC_LIB` when it is set.
 */

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.join(here, '..')
const libRoot = process.env.DSH_MC_LIB === undefined ? path.join(pluginRoot, 'lib') : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : `${libRoot}${path.sep}`).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-reg110-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const nestedJars = await load('core/nested-jars.js')
const filters = await load('core/filters.js')
const textModule = await load('util/text.js')
const forwardUtil = await load('forward/util.js')
const forwardSchema = await load('forward/schema.js')
const forwardRun = await load('forward/run.js')
const configModule = await load('config.js')
const auditTypes = await load('audit/types.js')
const forwardTypes = await load('forward/types.js')
const workspaceTypes = await load('workspace/types.js')
const toolkitTypes = await load('toolkit/types.js')
const authorTypes = await load('author/schema.js')
const bridgeTypes = await load('bridge/types.js')
const { TOOL_MODES } = await load('tool/schema.js')
const tiersModule = await load('common/tiers.js')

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

async function mkdirp(directory) {
  await mkdir(directory, { recursive: true })
}

/* ------------------------------------------------ [1] file name globs ------ */

process.stdout.write('\n[1] file-name globs\n')

await check('a plain *.jar glob matches the payload basename, not an entry path', async () => {
  const entry = 'META-INF/jars/fabric-api-base-0.92.jar'
  assert(nestedJars.matchNestedJarGlob('*.jar', entry) === true, '*.jar did not match the basename')
  assert(nestedJars.matchNestedJarGlob('api-*.jar', entry) === false, 'api-*.jar matched fabric-api-base')
  assert(nestedJars.matchNestedJarGlob('fabric-*.jar', entry) === true, 'fabric-*.jar did not match')
})

await check('globToRegExp rewrites dots, which is why file names cannot use it', async () => {
  // This asymmetry is the whole reason `matchNestedJarGlob` exists: the exclusion
  // glob turns `.` into `/`, so `*.jar` becomes `*/jar` and stops matching files.
  const regex = filters.globToRegExp('*.jar')
  assert(regex.test('a.jar') === false, 'globToRegExp("*.jar") matched a plain file name')
  assert(regex.test('x/jar') === true, 'globToRegExp("*.jar") no longer behaves as documented')
  // Package patterns are written with `/`; a dot immediately before `**` survives
  // the rewrite, so `com.example.**` silently matches nothing. That wart lives on
  // the exclusion side only, which is why nested jar filters use their own matcher.
  assert(filters.globToRegExp('com/example/**').test('com/example/Foo') === true, 'package-style glob broke')
  assert(filters.globToRegExp('com.example.**').test('com/example/Foo') === false, 'the dot rewrite changed shape')
})

await check('a comma separated filter accepts any matching pattern', async () => {
  const entry = 'META-INF/jars/api-extra.jar'
  assert(nestedJars.matchNestedJarFilter('api-base.jar, api-extra.jar', entry) === true, 'multi-pattern filter missed')
  assert(nestedJars.matchNestedJarFilter('other.jar', entry) === false, 'filter matched a non-matching name')
  assert(nestedJars.matchNestedJarFilter(undefined, entry) === true, 'an absent filter must accept everything')
})

/* -------------------------------------------------- [2] parseJsonLoose ----- */

process.stdout.write('\n[2] parseJsonLoose contract\n')

await check('broken JSON throws instead of returning undefined', async () => {
  let threw = false
  try {
    textModule.parseJsonLoose('{ "a": 1 ')
  } catch {
    threw = true
  }
  assert(threw === true, 'parseJsonLoose swallowed a syntax error; callers would silently see undefined')
})

await check('valid JSON and a BOM still parse', async () => {
  const value = textModule.parseJsonLoose('\uFEFF{"a":1}')
  assert(typeof value === 'object' && value !== null && value.a === 1, 'BOM prefixed JSON did not parse')
})

/* ----------------------------------------------- [3] writeGenerated -------- */

process.stdout.write('\n[3] writeGenerated actions\n')

await check('dry run reports skipped and writes nothing', async () => {
  const target = path.join(base, 'generated', 'dry.txt')
  const file = await forwardUtil.writeGenerated(target, 'hello', { dryRun: true })
  assert(file.action === 'skipped', `expected skipped, got ${file.action}`)
  assert((await forwardUtil.pathExists(target)) === false, 'dry run created the file anyway')
})

await check('a real write reports created, and a repeat reports skipped while the file exists', async () => {
  const target = path.join(base, 'generated', 'real.txt')
  const first = await forwardUtil.writeGenerated(target, 'hello', { dryRun: false })
  assert(first.action === 'created', `expected created, got ${first.action}`)
  const second = await forwardUtil.writeGenerated(target, 'hello again', { dryRun: false })
  assert(second.action === 'skipped', `expected skipped, got ${second.action}`)
  // The only way to tell the two `skipped` meanings apart is the filesystem.
  assert((await forwardUtil.pathExists(target)) === true, 'pathExists must separate "exists" from "planned"')
  assert((await readFile(target, 'utf8')) === 'hello', 'a skipped write must not touch the file')
  const forced = await forwardUtil.writeGenerated(target, 'replaced', { dryRun: false, overwrite: true })
  assert(forced.action === 'updated', `expected updated, got ${forced.action}`)
})

/* ----------------------------------------------------- [4] line endings ---- */

process.stdout.write('\n[4] line endings\n')

async function walkSource(directory) {
  const found = []
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) found.push(...(await walkSource(full)))
    else if (entry.name.endsWith('.ts')) found.push(full)
  }
  return found
}

await check('no TypeScript file mixes CRLF and LF internally', async () => {
  const files = await walkSource(path.join(pluginRoot, 'src'))
  assert(files.length > 100, `expected the source tree, found ${files.length} files`)
  const mixed = []
  for (const file of files) {
    const text = await readFile(file, 'utf8')
    const hasCrlf = text.includes('\r\n')
    const hasBareLf = text.split('\r\n').join('').includes('\n')
    if (hasCrlf && hasBareLf) mixed.push(path.relative(pluginRoot, file))
  }
  assert(mixed.length === 0, `mixed line endings in: ${mixed.slice(0, 5).join(', ')}`)
})

/* ------------------------------------------------- [5] lib freshness ------- */

process.stdout.write('\n[5] build freshness\n')

await check('lib/ is not older than the newest source file', async () => {
  const built = path.join(libRoot, 'index.js')
  assert(existsSync(built) === true, `no build at ${built}; run npm run build first`)
  const builtAt = (await stat(built)).mtimeMs
  const files = await walkSource(path.join(pluginRoot, 'src'))
  let newest = 0
  let newestFile = ''
  for (const file of files) {
    const info = await stat(file)
    if (info.mtimeMs > newest) {
      newest = info.mtimeMs
      newestFile = path.relative(pluginRoot, file)
    }
  }
  assert(
    builtAt >= newest,
    `lib/ is stale: ${newestFile} is newer than lib/index.js — run npm run build before trusting a test run`,
  )
})

/* ------------------------------------------------- [6] documented counts --- */

process.stdout.write('\n[6] documented counts\n')

await check('README, CHANGELOG and checklist agree with the code', async () => {
  const pkg = JSON.parse(await readFile(path.join(pluginRoot, 'package.json'), 'utf8'))
  const readme = await readFile(path.join(pluginRoot, 'README.md'), 'utf8')
  const changelog = await readFile(path.join(pluginRoot, 'CHANGELOG.md'), 'utf8')
  const checklist = await readFile(path.join(pluginRoot, 'docs', 'maintenance', 'checklist.md'), 'utf8')

  // Mode totals are derived, not literals: a new mode must move every documented
  // count, otherwise the docs quietly drift a release behind.
  const lists = [
    TOOL_MODES.length,
    auditTypes.AUDIT_MODES.length,
    forwardTypes.FORWARD_MODES.length,
    workspaceTypes.WORKSPACE_MODES.length,
    toolkitTypes.TOOLKIT_MODES.length,
    authorTypes.AUTHOR_MODES.length,
    bridgeTypes.BRIDGE_MODES.length,
  ]
  const total = lists.reduce((sum, value) => sum + value, 0)
  assert(readme.includes(`${total} 个模式`), `README does not say "${total} 个模式" (per tool: ${lists.join(' + ')})`)
  for (const [label, count] of [
    ['mc_mod_audit', auditTypes.AUDIT_MODES.length],
    ['mc_mod_forward', forwardTypes.FORWARD_MODES.length],
    ['mc_mod_workspace', workspaceTypes.WORKSPACE_MODES.length],
  ]) {
    assert(readme.includes(`${count} 个模式`), `README does not say "${count} 个模式" for ${label}`)
  }

  const declared = /共 (\d+) 项检查/.exec(readme)
  assert(declared !== null, 'README no longer states the total check count')
  const measured = /\*\*(\d+) checks, 0 failed\*\*/.exec(readme)
  assert(measured !== null, 'README no longer records a measured run')
  assert(declared[1] === measured[1], `README heading says ${declared[1]}, the measured line says ${measured[1]}`)
  assert(checklist.includes(`${declared[1]} checks`), `checklist does not record ${declared[1]} checks`)

  const top = /^## \[(\d+\.\d+\.\d+)\]/m.exec(changelog)
  assert(top !== null, 'CHANGELOG has no version heading')
  assert(top[1] === pkg.version, `CHANGELOG says ${top[1]}, package.json says ${pkg.version}`)

  // The SARIF driver version has to be a literal (no JSON import survives
  // bundling), which means every release has to remember to bump it. Compare
  // it with package.json so a release cannot quietly leave it behind.
  assert(
    tiersModule.SARIF_DRIVER_VERSION === pkg.version,
    `SARIF driver version is ${tiersModule.SARIF_DRIVER_VERSION}, package.json says ${pkg.version}`,
  )

  // The checks chain in docs/reports/README.md is a ledger: one number per
  // version, in release order. Nothing compared the two lines for three
  // releases, so the chain lost 1354 / 1482 / 1501 and every pair after 2.15.0
  // pointed at the wrong version. Compare the counts, not the look of it.
  const reportLines = (await readFile(path.join(pluginRoot, 'docs', 'reports', 'README.md'), 'utf8')).split('\n')
  let chainAt = -1
  for (let index = 0; index < reportLines.length - 1; index += 1) {
    if (reportLines[index].includes('→') && (reportLines[index + 1] ?? '').trimStart().startsWith('0.3.0')) {
      chainAt = index
      break
    }
  }
  assert(chainAt >= 0, 'docs/reports/README.md no longer carries the checks chain')
  const chainNumbers = reportLines[chainAt].split('→').map((part) => part.trim()).filter((part) => part !== '')
  const chainVersions = (reportLines[chainAt + 1] ?? '').trim().split(/\s+/).filter((part) => part !== '')
  assert(
    chainNumbers.length === chainVersions.length,
    `the checks chain has ${chainNumbers.length} numbers but ${chainVersions.length} versions`,
  )
  assert(
    chainNumbers[chainNumbers.length - 1] === declared[1],
    `the checks chain ends at ${chainNumbers[chainNumbers.length - 1]}, README declares ${declared[1]}`,
  )
})

/* --------------------------------------------- [7] broken recipe JSON ----- */

process.stdout.write('\n[7] recipe audit survives a broken file\n')

await check('one malformed recipe is reported without stopping the others', async () => {
  const root = path.join(base, 'recipes-broken')
  const files = {
    'gradle.properties': 'mod_id=recipes\nminecraft_version=1.21.1\nmod_version=1.0.0\nmod_group_id=com.example.recipes\n',
    'src/main/java/com/example/recipes/ModItems.java': [
      'package com.example.recipes;',
      'public final class ModItems {',
      '  static void init() {',
      '    register("demo_ingot");',
      '    register("demo_block");',
      '  }',
      '}',
    ].join('\n'),
    'src/main/resources/data/recipes/recipe/good.json': JSON.stringify({
      type: 'minecraft:crafting_shaped',
      pattern: ['##', '##'],
      key: { '#': { item: 'recipes:demo_ingot' } },
      result: { item: 'recipes:demo_block', count: 1 },
    }),
    'src/main/resources/data/recipes/recipe/broken.json': '{ "type": ',
  }
  for (const [relative, text] of Object.entries(files)) {
    const target = path.join(root, relative)
    await mkdirp(path.dirname(target))
    await writeFile(target, text)
  }
  const args = forwardSchema.parseForwardArgs(
    { mode: 'recipe-audit', root, target: 'neoforge 1.21.1' },
    { cwd: base, enabled: true, engineering: true },
  )
  const report = await forwardRun.runForward(args)
  const codes = report.findings.map((finding) => finding.code)
  assert(codes.includes('RECIPE_UNPARSEABLE'), `broken file not reported: ${codes.join(', ')}`)
  assert(codes.includes('RECIPE_DEPRECATED_RESULT_ITEM'), `the good recipe was not evaluated: ${codes.join(', ')}`)
  assert(report.ok === true, 'a malformed recipe must be a warning, not a hard failure')
})

/* ------------------------------------------------------ [8] config clamp --- */

process.stdout.write('\n[8] config clamping\n')

await check('auditLogMaxMb is clamped and defaults to 10', async () => {
  const normal = configModule.normalizeConfig({})
  assert(normal.auditLogMaxMb === 10, `default is ${normal.auditLogMaxMb}`)
  assert(configModule.normalizeConfig({ auditLogMaxMb: 5000 }).auditLogMaxMb === 1024, 'upper bound not applied')
  assert(configModule.normalizeConfig({ auditLogMaxMb: 0 }).auditLogMaxMb === 1, 'lower bound not applied')
  assert(configModule.normalizeConfig({ auditLogMaxMb: '8' }).auditLogMaxMb === 8, 'numeric string not coerced')
})

/* ------------------------------------------------------ [9] patch locator -- */

process.stdout.write('\n[9] refactor patch locator\n')

await check('a finding whose file is a slash path still locates the source', async () => {
  // Splitting on '.' as well as '/' turned `com/example/demo/ModItems.java` into
  // `java`, so every finding fell through to "needs manual mapping" and the patch
  // came out empty. Only separators may split the path.
  const root = path.join(base, 'patch-project')
  const source = [
    'package com.example.demo;',
    '',
    'public final class ModItems {',
    '  static void run(String command) {',
    '    Runtime.getRuntime().exec(command);',
    '  }',
    '}',
  ].join('\n')
  const sourcePath = path.join(root, 'src', 'main', 'java', 'com', 'example', 'demo', 'ModItems.java')
  await mkdirp(path.dirname(sourcePath))
  await writeFile(sourcePath, source)
  const reportPath = path.join(base, 'audit-report.json')
  await writeFile(reportPath, JSON.stringify({
    ok: false,
    mode: 'taint-flow',
    findings: [{
      file: 'com/example/demo/ModItems.java',
      line: 5,
      severity: 'error',
      code: 'TAINT_REACHES_PROCESS',
      message: 'tainted value reaches Runtime.exec',
    }],
  }))
  const args = forwardSchema.parseForwardArgs(
    { mode: 'refactor-patch', root, reportPath, dryRun: false },
    { cwd: base, enabled: true, engineering: true },
  )
  const report = await forwardRun.runForward(args)
  const patch = report.files.find((file) => file.path.replaceAll('\\', '/').endsWith('refactor-suggestions.patch'))
  assert(patch !== undefined, 'no patch file was written')
  const text = await readFile(path.join(root, 'patches', 'refactor-suggestions.patch'), 'utf8')
  assert(text.includes('TODO(refactor)'), 'the patch carries no annotation')
  assert(text.includes('ModItems.java'), 'the patch does not name the source file')
})

/* --------------------------------------------- [10] mode counts in tests -- */

process.stdout.write('\n[10] mode counts across the suites\n')

await check('every hard-coded mode count matches the real lists', async () => {
  const forwardTypes = await load('forward/types.js')
  const auditTypes = await load('audit/types.js')
  const workspaceTypes = await load('workspace/types.js')
  const expected = {
    FORWARD_MODES: forwardTypes.FORWARD_MODES.length,
    AUDIT_MODES: auditTypes.AUDIT_MODES.length,
    WORKSPACE_MODES: workspaceTypes.WORKSPACE_MODES.length,
  }
  const testDir = path.join(pluginRoot, 'test')
  const suites = (await readdir(testDir)).filter((name) => name.endsWith('.mjs'))
  assert(suites.length > 10, `expected the test suites, found ${suites.length}`)
  const stale = []
  for (const suite of suites) {
    const text = await readFile(path.join(testDir, suite), 'utf8')
    for (const [list, actual] of Object.entries(expected)) {
      const pattern = new RegExp(`${list}\\.length,\\s*(\\d+)`, 'g')
      for (const match of text.matchAll(pattern)) {
        if (Number(match[1]) !== actual) stale.push(`${suite}: ${list}.length asserted as ${match[1]}, actual ${actual}`)
      }
    }
  }
  assert(stale.length === 0, stale.join('; '))
})

/* ---------------------------------------------------------------- summary -- */

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1