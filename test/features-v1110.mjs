/**
 * v1.11.0 — the generic arguments this reader used to flatten.
 *
 * `List<String>` and `List<Int>` used to arrive as `List`, so a change of element
 * type was invisible; `typealias RegistryRef<T> = RegistryObject<T>` used to lose
 * the `T` as well. This suite pins both halves: what the parse keeps, and what the
 * comparison is allowed to treat as equal (`List<Integer>` and `List<Int>` are the
 * same type on the JVM, a raw `List` accepts any parameterisation).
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v1110-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const forwardSchema = await load('forward/schema.js')
const forwardRun = await load('forward/run.js')
const apisurface = await load('forward/engineering/apisurface.js')
const shared = await load('forward/engineering/shared.js')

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

/** The surface read from a whole project tree of Kotlin sources. */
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

/** api-compat and semver between two written project trees. */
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

const holderWith = (body) => ({ 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', body, '}', '') })
const javaHolderWith = (body) => ({ 'src/main/java/demo/Holder.java': lines('package demo;', '', 'import java.util.List;', '', 'public class Holder {', body, '}', '') })

// ---------------------------------------------------------------------------
// 1. the parse keeps what the compiler keeps
// ---------------------------------------------------------------------------

await check('a Kotlin return type keeps its generic argument', async () => {
  const types = await surfaceOf(holderWith('    fun items(): List<String> = emptyList()'))
  const member = memberOf(types, 'demo.Holder', 'items')
  assert(member.type === 'List<String>', 'type is ' + member.type)
})

await check('a Kotlin parameter keeps its generic argument', async () => {
  const types = await surfaceOf(holderWith('    fun put(values: List<String>) {}'))
  const member = memberOf(types, 'demo.Holder', 'put')
  assert(member.params.join(',') === 'List<String>', 'params are ' + member.params.join(','))
})

await check('nested generic arguments are kept', async () => {
  const types = await surfaceOf(holderWith('    fun index(): Map<String, List<Int>> = emptyMap()'))
  const member = memberOf(types, 'demo.Holder', 'index')
  assert(member.type === 'Map<String,List<Int>>', 'type is ' + member.type)
})

await check('a Java parameter keeps its argument, unboxed', async () => {
  const types = await surfaceOf(javaHolderWith('    public void put(List<Integer> values) {}'))
  const member = memberOf(types, 'demo.Holder', 'put')
  assert(member.params.join(',') === 'List<Integer>', 'params are ' + member.params.join(','))
})

await check('a primitive keeps the spelling it was written with', async () => {
  const types = await surfaceOf(javaHolderWith(lines(
    '    public void take(int value) {}',
    '    public void take(Integer value) {}',
  )))
  const type = typeOf(types, 'demo.Holder')
  const spells = type.members.filter((entry) => entry.name === 'take').map((entry) => entry.params.join(',')).sort()
  assert(spells.join('|') === 'Integer|int', 'the two overloads read as ' + spells.join('|'))
})

await check('a wildcard argument keeps the bound it was written with', async () => {
  const types = await surfaceOf(javaHolderWith('    public void feed(List<? extends Number> values) {}'))
  const member = memberOf(types, 'demo.Holder', 'feed')
  assert(member.params.join(',') === 'List<? extends Number>', 'params are ' + member.params.join(','))
})

await check('a raw generic stays raw', async () => {
  const types = await surfaceOf(holderWith('    fun raw(values: List) {}'))
  const member = memberOf(types, 'demo.Holder', 'raw')
  assert(member.params.join(',') === 'List', 'params are ' + member.params.join(','))
})

await check('a nullable generic drops only the mark', async () => {
  const types = await surfaceOf(holderWith('    fun maybe(values: List<String>?) {}'))
  const member = memberOf(types, 'demo.Holder', 'maybe')
  assert(member.params.join(',') === 'List<String>', 'params are ' + member.params.join(','))
})

await check('an array keeps its brackets', async () => {
  const kotlin = await surfaceOf(holderWith('    fun names(): Array<String> = emptyArray()'))
  assert(memberOf(kotlin, 'demo.Holder', 'names').type === 'Array<String>', 'Kotlin type is ' + memberOf(kotlin, 'demo.Holder', 'names').type)
  const java = await surfaceOf(javaHolderWith('    public String[] names() { return null; }'))
  assert(memberOf(java, 'demo.Holder', 'names').type === 'String[]', 'Java type is ' + memberOf(java, 'demo.Holder', 'names').type)
})

await check('a declared type parameter is unknown inside arguments', async () => {
  const types = await surfaceOf(holderWith('    fun <T> collect(values: List<T>) {}'))
  const member = memberOf(types, 'demo.Holder', 'collect')
  assert(member.params.join(',') === 'List<?>', 'params are ' + member.params.join(','))
})

await check('a function type argument survives intact', async () => {
  const types = await surfaceOf(holderWith('    fun steps(values: List<(Int) -> String>) {}'))
  const member = memberOf(types, 'demo.Holder', 'steps')
  assert(member.params.join(',') === 'List<(Int) -> String>', 'params are ' + member.params.join(','))
})

// ---------------------------------------------------------------------------
// 2. what the comparison is allowed to call the same type
// ---------------------------------------------------------------------------

await check('a changed argument is a change', async () => {
  assert(apisurface.typesDiffer('List<String>', 'List<Int>') === true, 'List<String> vs List<Int> read as the same type')
})

await check('boxing inside an argument is not a change', async () => {
  assert(apisurface.typesDiffer('List<Integer>', 'List<Int>') === false, 'List<Integer> vs List<Int> read as a change')
})

await check('a raw type accepts any parameterisation', async () => {
  assert(apisurface.typesDiffer('List', 'List<String>') === false, 'raw List vs List<String> read as a change')
})

await check('a wildcard matches a parameterisation', async () => {
  assert(apisurface.typesDiffer('List<?>', 'List<String>') === false, 'List<?> vs List<String> read as a change')
})

await check('nullability is not a change', async () => {
  assert(apisurface.typesDiffer('List<String>?', 'List<String>') === false, 'List<String>? vs List<String> read as a change')
})

await check('an unnameable side is never a change', async () => {
  assert(apisurface.typesDiffer('T', 'List<String>') === false, 'a declared type parameter was compared as a name')
  assert(apisurface.typesDiffer('', 'List<String>') === false, 'an empty type was compared as a name')
})

await check('a nested change is a change', async () => {
  assert(apisurface.typesDiffer('Map<String,List<Int>>', 'Map<String,List<String>>') === true, 'a nested change was missed')
})

await check('an array differs from its element type', async () => {
  assert(apisurface.typesDiffer('String[]', 'String') === true, 'String[] vs String read as the same type')
})

await check('canonicalType drops qualifiers but keeps arguments', async () => {
  assert(apisurface.canonicalType('java.util.List<Integer>') === 'List<Integer>', 'canonical form is ' + apisurface.canonicalType('java.util.List<Integer>'))
})

await check('comparableType boxes inside the arguments', async () => {
  assert(apisurface.comparableType('Map<String,List<Integer>>') === 'Map<String,List<Int>>', 'comparable form is ' + apisurface.comparableType('Map<String,List<Integer>>'))
})

// ---------------------------------------------------------------------------
// 3. a typealias carries its parameter through
// ---------------------------------------------------------------------------

const ALIAS_FILES = {
  'src/main/kotlin/demo/Types.kt': lines(
    'package demo',
    '',
    'typealias RegistryRef<T> = RegistryObject<T>',
    'typealias Names<T> = List<T>',
    'typealias Keys<T> = Names<T>',
    'typealias Loop = Again',
    'typealias Again = Loop',
    '',
  ),
}

await check('an argument is substituted into the alias target', async () => {
  const types = await surfaceOf({ ...ALIAS_FILES, 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun get(): RegistryRef<Block> = TODO()', '}') })
  const member = memberOf(types, 'demo.Holder', 'get')
  assert(member.type === 'RegistryObject<Block>', 'type is ' + member.type)
})

await check('a chain of two aliases resolves', async () => {
  const types = await surfaceOf({ ...ALIAS_FILES, 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun keys(): Keys<String> = TODO()', '}') })
  const member = memberOf(types, 'demo.Holder', 'keys')
  assert(member.type === 'List<String>', 'type is ' + member.type)
})

await check('an alias used without an argument falls back to the raw target', async () => {
  const types = await surfaceOf({ ...ALIAS_FILES, 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun raw(): Names = TODO()', '}') })
  const member = memberOf(types, 'demo.Holder', 'raw')
  assert(member.type === 'List', 'type is ' + member.type)
})

await check('an alias parameter never leaks into the surface', async () => {
  const types = await surfaceOf({ ...ALIAS_FILES, 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun get(): RegistryRef<Block> = TODO()', '}') })
  const surface = JSON.stringify(types)
  assert(surface.includes('RegistryObject<Block>') && surface.includes('<T>') === false, 'a parameter name leaked into ' + surface)
})

await check('an alias cycle stops instead of hanging', async () => {
  const types = await surfaceOf({ ...ALIAS_FILES, 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun loop(): Loop = TODO()', '}') })
  const member = memberOf(types, 'demo.Holder', 'loop')
  assert(member.type === 'Loop', 'type is ' + member.type)
})

// ---------------------------------------------------------------------------
// 4. what the consumers report
// ---------------------------------------------------------------------------

await check('a changed element type is breaking', async () => {
  const result = await compat(
    { 'src/main/java/demo/Holder.java': lines('package demo;', '', 'import java.util.List;', '', 'public class Holder {', '    public List<String> items() { return null; }', '}') },
    { 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun items(): List<Int> = emptyList()', '}') },
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.rows.join(' ').includes('List<String>') && result.rows.join(' ').includes('List<Int>'), 'rows are ' + result.rows.join(' | '))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
})

await check('a boxed element type is not breaking', async () => {
  const result = await compat(
    { 'src/main/java/demo/Holder.java': lines('package demo;', '', 'import java.util.List;', '', 'public class Holder {', '    public List<Integer> counts() { return null; }', '}') },
    { 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun counts(): List<Int> = emptyList()', '}') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.bump === 'patch', 'bump is ' + String(result.bump))
})

await check('a raw type against a parameterisation is not breaking', async () => {
  const result = await compat(
    { 'src/main/java/demo/Holder.java': lines('package demo;', '', 'import java.util.List;', '', 'public class Holder {', '    public void put(List values) {}', '}') },
    { 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun put(values: List<String>) {}', '}') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

await check('a wildcard against a parameterisation is not breaking', async () => {
  const result = await compat(
    { 'src/main/java/demo/Holder.java': lines('package demo;', '', 'import java.util.List;', '', 'public class Holder {', '    public void feed(List<? extends Number> values) {}', '}') },
    { 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun feed(values: List<Number>) {}', '}') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

await check('a nested argument change is breaking', async () => {
  const result = await compat(
    { 'src/main/java/demo/Holder.java': lines('package demo;', '', 'import java.util.List;', 'import java.util.Map;', '', 'public class Holder {', '    public Map<String, List<Integer>> index() { return null; }', '}') },
    { 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun index(): Map<String, List<String>> = emptyMap()', '}') },
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.rows.join(' ').includes('returns'), 'rows are ' + result.rows.join(' | '))
})

await check('a parameter change is breaking', async () => {
  const result = await compat(
    { 'src/main/java/demo/Holder.java': lines('package demo;', '', 'import java.util.List;', '', 'public class Holder {', '    public void put(List<String> values) {}', '}') },
    { 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun put(values: List<Int>) {}', '}') },
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.rows.join(' ').includes('removed'), 'rows are ' + result.rows.join(' | '))
})

await check('a changed alias argument is breaking, resolved on both sides', async () => {
  const result = await compat(
    {
      'src/main/kotlin/demo/Types.kt': lines('package demo', '', 'typealias RegistryRef<T> = RegistryObject<T>', ''),
      'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun get(): RegistryRef<Block> = TODO()', '}'),
    },
    {
      'src/main/kotlin/demo/Types.kt': lines('package demo', '', 'typealias RegistryRef<T> = RegistryObject<T>', ''),
      'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun get(): RegistryRef<Item> = TODO()', '}'),
    },
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.rows.join(' ').includes('RegistryObject<Block>') && result.rows.join(' ').includes('RegistryObject<Item>'), 'rows are ' + result.rows.join(' | '))
})

await check('an alias that only moved to a sibling file is not breaking', async () => {
  const use = lines('package demo', '', 'import demo.RegistryRef', '', 'class Holder {', '    fun get(): RegistryRef<Block> = TODO()', '}')
  const result = await compat(
    { 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'import demo.RegistryRef', '', 'class Holder {', '    fun get(): RegistryRef<Block> = TODO()', '}'), 'src/main/kotlin/demo/Types.kt': lines('package demo', '', 'typealias RegistryRef<T> = RegistryObject<T>', '') },
    { 'src/main/kotlin/demo/Holder.kt': use, 'src/main/kotlin/demo/More.kt': lines('package demo', '', 'typealias RegistryRef<T> = RegistryObject<T>', '') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

await check('two overloads that collapse into one are both reported removed', async () => {
  const result = await compat(
    { 'src/main/java/demo/Holder.java': lines('package demo;', '', 'public class Holder {', '    public void take(int value) {}', '    public void take(Integer value) {}', '}') },
    { 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun take(value: Int) {}', '}') },
  )
  assert(result.breaking === 2, 'breaking is ' + String(result.breaking))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
})

await check('a removed member is still breaking', async () => {
  const result = await compat(
    { 'src/main/java/demo/Holder.java': lines('package demo;', '', 'import java.util.List;', '', 'public class Holder {', '    public List<String> gone() { return null; }', '}') },
    { 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '}') },
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.rows.join(' ').includes('gone'), 'rows are ' + result.rows.join(' | '))
})

await check('a new parameterised member is not breaking', async () => {
  const result = await compat(
    { 'src/main/java/demo/Holder.java': lines('package demo;', '', 'public class Holder {', '}') },
    { 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun added(): List<String> = emptyList()', '}') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

// ---------------------------------------------------------------------------
// 5. the contract states the new rule
// ---------------------------------------------------------------------------

await check('the boundary mentions generic arguments', async () => {
  const description = String(apisurface === undefined ? '' : (await load('forward/index.js')).FORWARD_DESCRIPTION)
  assert(description.includes('generic argument') || description.includes('generic arguments'), 'the boundary does not mention generic arguments')
})

await check('the api-compat notes state the boxing rule', async () => {
  const result = await compat(
    { 'src/main/java/demo/Holder.java': lines('package demo;', '', 'import java.util.List;', '', 'public class Holder {', '    public List<Integer> counts() { return null; }', '}') },
    { 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun counts(): List<Int> = emptyList()', '}') },
  )
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('generic') || notes.includes('argument'), 'notes are ' + notes)
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exit(1)