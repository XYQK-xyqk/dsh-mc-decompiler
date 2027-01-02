/**
 * v1.14.0 — a typealias named by its package.
 *
 * `demo.types.RegistryRef<Block>` is the same alias as `RegistryRef<Block>` after
 * `import demo.types.RegistryRef`, but until 1.14.0 the reader canonicalised the
 * type to its simple name *before* looking it up, and the qualifier was gone: the
 * alias stayed unresolved, so the two spellings of one signature read as a change.
 *
 * Resolution now keeps the written text until the lookup has happened, so a
 * qualified name looks in exactly that package and nowhere else — imports play no
 * part, which is what Kotlin does too.
 *
 * Every project tree here is written by this suite from plain strings; no
 * third-party source is copied and nothing is redistributed.
 */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v1140-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const forwardSchema = await load('forward/schema.js')
const forwardRun = await load('forward/run.js')
const apisurface = await load('forward/engineering/apisurface.js')
const shared = await load('forward/engineering/shared.js')
const forward = await load('forward/index.js')

const forwardArgs = (raw) => forwardSchema.parseForwardArgs({ ...raw }, { cwd: base, enabled: true, engineering: true })

let passed = 0
let failed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write('  ok   ' + name + '\n')
  } catch (error) {
    failed += 1
    process.stdout.write('  FAIL ' + name + ' — ' + (error && error.message ? error.message : String(error)) + '\n')
  }
}

let projectCounter = 0

async function project(relative, files) {
  const root = path.join(base, relative)
  await mkdir(root, { recursive: true })
  for (const [name, text] of Object.entries(files)) {
    const target = path.join(root, name)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, text, 'utf8')
  }
  return root
}

const GRADLE = 'mod_id=demo\nmod_version=1.0.0\n'
const lines = (...rows) => rows.join('\n')

async function surfaceOf(files) {
  projectCounter += 1
  const root = await project('surface-' + String(projectCounter), { 'gradle.properties': GRADLE, ...files })
  const sources = await shared.projectSources(root, 100, undefined)
  return apisurface.extractApi(sources)
}

function typeOf(types, fqn) {
  const found = types.find((type) => type.fqn === fqn)
  assert(found !== undefined, 'type ' + fqn + ' was not read (read: ' + types.map((type) => type.fqn).join(', ') + ')')
  return found
}

function memberOf(types, fqn, name) {
  const type = typeOf(types, fqn)
  const found = type.members.find((entry) => entry.name === name)
  assert(found !== undefined, 'member ' + fqn + '.' + name + ' was not read (read: ' + type.members.map((entry) => entry.name).join(', ') + ')')
  return found
}

async function compat(older, current) {
  projectCounter += 1
  const suffix = String(projectCounter)
  const oldRoot = await project('cmp-' + suffix + '-old', { 'gradle.properties': GRADLE, ...older })
  const newRoot = await project('cmp-' + suffix + '-new', { 'gradle.properties': GRADLE, ...current })
  const report = await forwardRun.runForward(forwardArgs({ mode: 'api-compat', root: newRoot, compareTarget: oldRoot, write: false }))
  const semver = await forwardRun.runForward(forwardArgs({ mode: 'semver', root: newRoot, compareTarget: oldRoot, write: false }))
  const rows = (report.data.tables ?? []).find((table) => table.title === 'Breaking changes')?.rows ?? []
  return { report, semver, rows, breaking: Number(report.data.breaking ?? 0), next: semver.data.next, bump: semver.data.bump }
}

const equivalent = (name, older, current) => check(name, async () => {
  const result = await compat(older, current)
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.bump === 'patch', 'bump is ' + String(result.bump))
})

const TYPES = lines(
  'package demo.types',
  '',
  'typealias RegistryRef<T> = RegistryObject<T>',
  'typealias Pairing<A, B> = Map<A, B>',
  'class RegistryObject<T>',
  'class Outer { class Inner }',
  '',
)

const TYPES_TREE = { 'src/main/kotlin/demo/types/Types.kt': TYPES }

const apiHolder = (body) => ({
  'src/main/kotlin/demo/api/Api.kt': lines('package demo.api', '', 'class Api {', body, '}', '', 'class Block', ''),
})

// ---------------------------------------------------------------------------
// 1. a qualified name resolves in its own package
// ---------------------------------------------------------------------------

await check('a qualified return type resolves', async () => {
  const types = await surfaceOf({ ...TYPES_TREE, ...apiHolder('    fun get(): demo.types.RegistryRef<Block> = TODO()') })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryObject<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('a qualified parameter type resolves', async () => {
  const types = await surfaceOf({ ...TYPES_TREE, ...apiHolder('    fun put(item: demo.types.RegistryRef<Block>) { }') })
  assert(memberOf(types, 'demo.api.Api', 'put').params.join(',') === 'RegistryObject<Block>', 'params are ' + memberOf(types, 'demo.api.Api', 'put').params.join(','))
})

await check('a qualified receiver resolves', async () => {
  const types = await surfaceOf({ ...TYPES_TREE, ...apiHolder('    fun demo.types.RegistryObject<Block>.each() { }') })
  assert(memberOf(types, 'demo.api.Api', 'each').params[0] === 'RegistryObject<Block>', 'params are ' + memberOf(types, 'demo.api.Api', 'each').params.join(','))
})

await check('a qualified alias inside a generic argument resolves', async () => {
  const types = await surfaceOf({ ...TYPES_TREE, ...apiHolder('    fun all(): List<demo.types.RegistryRef<Block>> = TODO()') })
  assert(memberOf(types, 'demo.api.Api', 'all').type === 'List<RegistryObject<Block>>', 'type is ' + memberOf(types, 'demo.api.Api', 'all').type)
})

await check('a qualified property type resolves', async () => {
  const types = await surfaceOf({ ...TYPES_TREE, ...apiHolder('    val current: demo.types.RegistryRef<Block> = TODO()') })
  assert(memberOf(types, 'demo.api.Api', 'getCurrent').type === 'RegistryObject<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'getCurrent').type)
})

await check('two arguments are substituted from a qualified name', async () => {
  const types = await surfaceOf({ ...TYPES_TREE, ...apiHolder('    fun pairs(): demo.types.Pairing<String, Int> = TODO()') })
  assert(memberOf(types, 'demo.api.Api', 'pairs').type === 'Map<String,Int>', 'type is ' + memberOf(types, 'demo.api.Api', 'pairs').type)
})

await check('a qualified name inside its own package still resolves', async () => {
  const types = await surfaceOf({
    ...TYPES_TREE,
    'src/main/kotlin/demo/types/Mine.kt': lines('package demo.types', '', 'class Mine {', '    fun own(): demo.types.RegistryRef<Int> = TODO()', '}', ''),
  })
  assert(memberOf(types, 'demo.types.Mine', 'own').type === 'RegistryObject<Int>', 'type is ' + memberOf(types, 'demo.types.Mine', 'own').type)
})

await check('an unknown package is not invented', async () => {
  const types = await surfaceOf({ ...TYPES_TREE, ...apiHolder('    fun get(): demo.nowhere.RegistryRef<Block> = TODO()') })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryRef<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('a qualified class that is not an alias stays a simple name', async () => {
  const types = await surfaceOf({ ...TYPES_TREE, ...apiHolder('    fun plain(): demo.other.Widget = TODO()') })
  assert(memberOf(types, 'demo.api.Api', 'plain').type === 'Widget', 'type is ' + memberOf(types, 'demo.api.Api', 'plain').type)
})

await check('a qualified nested class stays a simple name', async () => {
  const types = await surfaceOf({ ...TYPES_TREE, ...apiHolder('    fun nested(): demo.types.Outer.Inner = TODO()') })
  assert(memberOf(types, 'demo.api.Api', 'nested').type === 'Inner', 'type is ' + memberOf(types, 'demo.api.Api', 'nested').type)
})

await check('a qualified alias body may name another alias', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/types/Types.kt': lines(
      'package demo.types',
      '',
      'typealias RegistryRef<T> = Names<T>',
      'typealias Names<T> = List<T>',
      '',
    ),
    ...apiHolder('    fun get(): demo.types.RegistryRef<Block> = TODO()'),
  })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'List<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('a Java side keeps its simple name', async () => {
  const types = await surfaceOf({
    'src/main/java/demo/api/Api.java': lines('package demo.api;', '', 'public class Api {', '  public demo.types.RegistryObject<Block> get() { return null; }', '  public static class Block { }', '}', ''),
  })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryObject<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

// ---------------------------------------------------------------------------
// 2. a qualifier wins over imports, because it names the package itself
// ---------------------------------------------------------------------------

await check('a qualified name ignores a conflicting import', async () => {
  const types = await surfaceOf({
    ...TYPES_TREE,
    'src/main/kotlin/demo/other/Other.kt': lines('package demo.other', '', 'typealias RegistryRef<T> = OtherObject<T>', 'class OtherObject<T>', ''),
    'src/main/kotlin/demo/api/Api.kt': lines(
      'package demo.api',
      '',
      'import demo.other.RegistryRef',
      '',
      'class Api {',
      '    fun get(): demo.types.RegistryRef<Block> = TODO()',
      '}',
      '',
      'class Block',
      '',
    ),
  })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryObject<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('a qualified name ignores a star import', async () => {
  const types = await surfaceOf({
    ...TYPES_TREE,
    'src/main/kotlin/demo/other/Other.kt': lines('package demo.other', '', 'typealias RegistryRef<T> = OtherObject<T>', 'class OtherObject<T>', ''),
    'src/main/kotlin/demo/api/Api.kt': lines(
      'package demo.api',
      '',
      'import demo.other.*',
      '',
      'class Api {',
      '    fun get(): demo.types.RegistryRef<Block> = TODO()',
      '}',
      '',
      'class Block',
      '',
    ),
  })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryObject<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('an unqualified name still follows its import', async () => {
  const types = await surfaceOf({
    ...TYPES_TREE,
    'src/main/kotlin/demo/other/Other.kt': lines('package demo.other', '', 'typealias RegistryRef<T> = OtherObject<T>', 'class OtherObject<T>', ''),
    'src/main/kotlin/demo/api/Api.kt': lines(
      'package demo.api',
      '',
      'import demo.other.RegistryRef',
      '',
      'class Api {',
      '    fun get(): RegistryRef<Block> = TODO()',
      '}',
      '',
      'class Block',
      '',
    ),
  })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'OtherObject<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

// ---------------------------------------------------------------------------
// 3. the consumers
// ---------------------------------------------------------------------------

const qualifiedApi = (body) => ({ ...TYPES_TREE, ...apiHolder(body) })
const QUALIFIED = qualifiedApi('    fun get(): demo.types.RegistryRef<Block> = TODO()')
const IMPORTED_TREE = {
  ...TYPES_TREE,
  'src/main/kotlin/demo/api/Api.kt': lines('package demo.api', '', 'import demo.types.RegistryRef', '', 'class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}', '', 'class Block', ''),
}

await equivalent('the qualified spelling is not a change from the imported one', IMPORTED_TREE, QUALIFIED)

await check('a changed alias argument is still reported', async () => {
  const result = await compat(QUALIFIED, qualifiedApi('    fun get(): demo.types.RegistryRef<Int> = TODO()'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
  assert(result.rows.join(' ').includes('RegistryObject<Block>'), 'rows are ' + result.rows.join(' | '))
  assert(result.rows.join(' ').includes('RegistryObject<Int>'), 'rows are ' + result.rows.join(' | '))
})

await check('a changed alias argument inside a generic argument is reported', async () => {
  const result = await compat(
    qualifiedApi('    fun all(): List<demo.types.RegistryRef<Block>> = TODO()'),
    qualifiedApi('    fun all(): List<demo.types.RegistryRef<Item>> = TODO()'),
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.rows.join(' ').includes('List<RegistryObject<Block>>'), 'rows are ' + result.rows.join(' | '))
})

await check('a qualified Kotlin signature matches its Java counterpart', async () => {
  const result = await compat(
    { ...TYPES_TREE, 'src/main/java/demo/api/Api.java': lines('package demo.api;', '', 'public class Api {', '  public demo.types.RegistryObject<Block> get() { return null; }', '}', ''), 'src/main/java/demo/api/Block.java': lines('package demo.api;', '', 'public class Block { }', '') },
    QUALIFIED,
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

await check('an unknown qualifier is still reported', async () => {
  const result = await compat(QUALIFIED, qualifiedApi('    fun get(): demo.nowhere.RegistryRef<Block> = TODO()'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
})

await check('a genuinely changed alias target is still reported', async () => {
  const result = await compat(QUALIFIED, qualifiedApi('    fun get(): demo.types.RegistryRef<Int> = TODO()'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.rows.join(' ').includes('returns'), 'rows are ' + result.rows.join(' | '))
})

await check('a removed qualified member is still reported', async () => {
  const result = await compat(QUALIFIED, qualifiedApi('    fun other(): demo.types.RegistryRef<Block> = TODO()'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.rows.join(' ').includes('removed'), 'rows are ' + result.rows.join(' | '))
})

await equivalent('an unchanged unqualified signature is still no change', IMPORTED_TREE, IMPORTED_TREE)
await equivalent('an unchanged qualified signature is no change', QUALIFIED, QUALIFIED)

// ---------------------------------------------------------------------------
// 4. the contract says what is read
// ---------------------------------------------------------------------------

await check('the boundary mentions a package qualifier', async () => {
  const text = String(forward.FORWARD_DESCRIPTION)
  assert(text.includes('qualifier'), 'the boundary does not mention a package qualifier')
})

await check('the api-compat notes state the qualified rule', async () => {
  const result = await compat(QUALIFIED, QUALIFIED)
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('qualifier'), 'notes do not mention a package qualifier: ' + notes)
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1
