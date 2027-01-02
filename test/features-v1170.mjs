/**
 * v1.17.0 — a Kotlin value class stands for the type it wraps.
 *
 * `@JvmInline value class Meter(val value: Int)` is one `int` in a descriptor
 * wherever the compiler passes it by value: a parameter, a return type, a field.
 * A Java caller writes `take(int)`, the Kotlin source writes `take(m: Meter)`, and
 * the two link to the same method. Reporting one against the other as a removal
 * is noise, so a value class with exactly one readable `val` on its primary
 * constructor is folded to that type at comparison time.
 *
 * The fold is deliberately narrow. Inside `List<Meter>`, `Array<Meter>` or
 * `(Meter) -> Unit` the compiler boxes the value class, so the class name is kept
 * and a change in the boxed position is still reported. A name that two packages
 * define over different types is not folded at all — the reader does not guess
 * which one a bare `Meter` means. Kotlin's name mangling (`take` becomes
 * `take-<hash>` for a function that takes a value class) is not modelled either:
 * equal names compare, a different name is a removal, which is the conservative
 * side.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v1170-'))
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

const meter = (underlying = 'Int') => ({
  'src/main/kotlin/demo/Meter.kt': lines('package demo', '', '@JvmInline', 'value class Meter(val value: ' + underlying + ')', ''),
})

const kotlin = (body, extra = {}) => ({
  ...meter(),
  ...extra,
  'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api {', body, '}', ''),
})

const java = (body) => ({
  'src/main/java/demo/Api.java': lines('package demo;', '', 'public class Api {', body, '}', ''),
})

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

const breaking = (name, older, current, expected) => check(name, async () => {
  const result = await compat(older, current)
  assert(result.breaking >= 1, 'breaking is ' + String(result.breaking) + ' (expected a report)')
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
  if (expected !== undefined) {
    const flat = result.rows.map((row) => row.join(' '))
    assert(flat.some((row) => row.includes(expected)), 'no row mentions ' + expected + ': ' + flat.join(' | '))
  }
})

// ---------------------------------------------------------------------------
// 1. what a value class reads as
// ---------------------------------------------------------------------------

await check('a value class is read and keeps its modifier', async () => {
  const types = await surfaceOf(meter())
  const type = typeOf(types, 'demo.Meter')
  assert(type.kind === 'class', 'kind is ' + type.kind)
  assert(type.modifiers.includes('value'), 'modifiers are ' + type.modifiers.join(','))
})

await check('a value class records the type it wraps', async () => {
  const types = await surfaceOf(meter())
  assert(typeOf(types, 'demo.Meter').valueClass === 'Int', 'valueClass is ' + String(typeOf(types, 'demo.Meter').valueClass))
})

await check('the primary constructor property is its accessor, like any other property', async () => {
  const types = await surfaceOf(meter())
  const getter = memberOf(types, 'demo.Meter', 'getValue')
  assert(getter.kind === 'method', 'kind is ' + getter.kind)
  assert(getter.type === 'Int', 'type is ' + getter.type)
  const memberNames = typeOf(types, 'demo.Meter').members.map((entry) => entry.name)
  assert(!memberNames.includes('value'), 'a field named value is still in the surface: ' + memberNames.join(','))
})

await check('the older spelling without @JvmInline reads the same', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Name.kt': lines('package demo', '', 'value class Name(val raw: String)', ''),
  })
  assert(typeOf(types, 'demo.Name').valueClass === 'String', 'valueClass is ' + String(typeOf(types, 'demo.Name').valueClass))
})

await check('two wrapped properties are not folded', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Broken.kt': lines('package demo', '', '@JvmInline', 'value class Broken(val a: Int, val b: Int)', ''),
  })
  assert(typeOf(types, 'demo.Broken').valueClass === undefined, 'valueClass is ' + String(typeOf(types, 'demo.Broken').valueClass))
})

await check('a parameter that is not a val is not folded', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Weird.kt': lines('package demo', '', '@JvmInline', 'value class Weird(x: Int)', ''),
  })
  assert(typeOf(types, 'demo.Weird').valueClass === undefined, 'valueClass is ' + String(typeOf(types, 'demo.Weird').valueClass))
})

await check('a nested value class is read on its owner', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api {', '    @JvmInline', '    value class Id(val raw: Int)', '}', ''),
  })
  assert(typeOf(types, 'demo.Api.Id').valueClass === 'Int', 'valueClass is ' + String(typeOf(types, 'demo.Api.Id').valueClass))
})

await check('a plain data class is not a value class', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Point.kt': lines('package demo', '', 'data class Point(val x: Int, val y: Int)', ''),
  })
  assert(typeOf(types, 'demo.Point').valueClass === undefined, 'valueClass is ' + String(typeOf(types, 'demo.Point').valueClass))
})

await check('an underlying type written through an alias resolves', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Code.kt': lines('package demo', '', 'typealias Raw = Int', '', '@JvmInline', 'value class Code(val value: Raw)', ''),
  })
  assert(typeOf(types, 'demo.Code').valueClass === 'Int', 'valueClass is ' + String(typeOf(types, 'demo.Code').valueClass))
})

await check('an enum class is not a value class', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Kind.kt': lines('package demo', '', 'enum class Kind { A, B }', ''),
  })
  assert(typeOf(types, 'demo.Kind').valueClass === undefined, 'valueClass is ' + String(typeOf(types, 'demo.Kind').valueClass))
})

await check('valueClassUnderlyings collects the table', async () => {
  const types = await surfaceOf({
    ...meter(),
    'src/main/kotlin/demo/Label.kt': lines('package demo', '', '@JvmInline', 'value class Label(val text: String)', ''),
  })
  const table = apisurface.valueClassUnderlyings(types)
  assert(table.get('Meter') === 'Int', 'Meter is ' + String(table.get('Meter')))
  assert(table.get('Label') === 'String', 'Label is ' + String(table.get('Label')))
})

await check('a name two packages define differently is dropped from the table', async () => {
  const types = await surfaceOf({
    ...meter(),
    'src/main/kotlin/other/Meter.kt': lines('package other', '', '@JvmInline', 'value class Meter(val value: String)', ''),
  })
  const table = apisurface.valueClassUnderlyings(types)
  assert(table.get('Meter') === undefined, 'Meter is ' + String(table.get('Meter')))
  assert(table.get('Label') === undefined, 'Label is ' + String(table.get('Label')))
})

// ---------------------------------------------------------------------------
// 2. the fold, and where it stops
// ---------------------------------------------------------------------------

await check('a value class equals its primitive underlying type', async () => {
  const table = new Map([['Meter', 'Int']])
  assert(apisurface.typesDiffer('Meter', 'int', table) === false, 'Meter vs int was reported')
})

await check('a value class equals its boxed underlying type', async () => {
  const table = new Map([['Meter', 'Int']])
  assert(apisurface.typesDiffer('Meter', 'Integer', table) === false, 'Meter vs Integer was reported')
})

await check('a different underlying type is still a change', async () => {
  const table = new Map([['Meter', 'Int']])
  assert(apisurface.typesDiffer('Meter', 'String', table) === true, 'Meter vs String was not reported')
})

await check('a value class inside a generic argument stays boxed', async () => {
  const table = new Map([['Meter', 'Int']])
  assert(apisurface.typesDiffer('List<Meter>', 'List<Int>', table) === true, 'List<Meter> vs List<Int> was folded')
})

await check('a value class array keeps the boxed element', async () => {
  const table = new Map([['Meter', 'Int']])
  assert(apisurface.typesDiffer('Array<Meter>', 'Meter[]', table) === false, 'Array<Meter> and Meter[] are one descriptor here')
  assert(apisurface.typesDiffer('Array<Meter>', 'Int[]', table) === true, 'the element type was folded inside the array')
})

await check('a value class in a function type stays boxed', async () => {
  const table = new Map([['Meter', 'Int']])
  assert(apisurface.typesDiffer('(Meter) -> Unit', '(Int) -> Unit', table) === true, 'the function type was folded')
})

await check('without a table the two names differ', async () => {
  assert(apisurface.typesDiffer('Meter', 'int') === true, 'Meter vs int was folded without a table')
})

await check('an empty type is never a change', async () => {
  const table = new Map([['Meter', 'Int']])
  assert(apisurface.typesDiffer('', 'Meter', table) === false, 'an unknown type was reported')
})

await check('the old and new tables are read separately', async () => {
  const oldTable = new Map([['Meter', 'Int']])
  const newTable = new Map([['Meter', 'String']])
  assert(apisurface.typesDiffer('Meter', 'Meter', oldTable, newTable) === true, 'a changed underlying type was hidden')
})

// ---------------------------------------------------------------------------
// 3. the same signature, written in the other language
// ---------------------------------------------------------------------------

await equivalent('a Java int parameter matches a Kotlin value class', java('    public void take(int m) { }'), kotlin('    fun take(m: Meter) { }'))
await equivalent('a Java int return matches a Kotlin value class', java('    public int give() { return 0; }'), kotlin('    fun give(): Meter = Meter(1)'))
await equivalent('a Java String parameter matches a value class over String', java('    public void take(String l) { }'), {
  'src/main/kotlin/demo/Label.kt': lines('package demo', '', '@JvmInline', 'value class Label(val text: String)', ''),
  'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api {', '    fun take(l: Label) { }', '}', ''),
})
await equivalent('a Kotlin value class parameter matches its underlying type', kotlin('    fun take(m: Meter) { }'), kotlin('    fun take(m: Int) { }'))
await equivalent('a Kotlin underlying type parameter matches its value class', kotlin('    fun take(m: Int) { }'), kotlin('    fun take(m: Meter) { }'))
// A Java field and a Kotlin property are two different link targets: the field is
// gone and only `getWidth()` is left. The value class still inlines, but it does so
// on the accessor, which is a separate equivalence below.
await breaking('a Java int field does not match a value class property', java('    public int width;'), kotlin('    val width: Meter = Meter(1)'), 'field:width')
await equivalent('a Java int getter matches a value class property', java('    public int getWidth() { return 0; }'), kotlin('    val width: Meter = Meter(1)'))

await breaking('a value class inside a generic argument is not folded', kotlin('    fun take(v: List<Meter>) { }'), kotlin('    fun take(v: List<Int>) { }'), 'List<Meter>')
await breaking('a changed underlying type is reported on the class', kotlin('    fun take(m: Meter) { }'), {
  ...meter('String'),
  'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api {', '    fun take(m: Meter) { }', '}', ''),
}, 'Int → String')
await breaking('a removed value class is reported', kotlin('    fun take(m: Meter) { }'), {
  'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api {', '    fun take(m: Meter) { }', '}', ''),
}, 'removed')
await breaking('an added parameter is still a change', kotlin('    fun take(m: Meter) { }'), kotlin('    fun take(m: Meter, extra: Int) { }'))
await breaking('a renamed value class is a removal', kotlin('    fun take(m: Meter) { }'), {
  'src/main/kotlin/demo/Other.kt': lines('package demo', '', '@JvmInline', 'value class Other(val value: Int)', ''),
  'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api {', '    fun take(m: Other) { }', '}', ''),
}, 'removed')
await breaking('a value class inside a function type keeps its name', kotlin('    fun take(f: (Int) -> Unit) { }'), kotlin('    fun take(f: (Meter) -> Unit) { }'), 'take(')

// ---------------------------------------------------------------------------
// 4. the contract
// ---------------------------------------------------------------------------

await check('the reader exports the underlying table', async () => {
  assert(typeof apisurface.valueClassUnderlyings === 'function', 'valueClassUnderlyings is not exported')
})

await check('the boundary names the value class', async () => {
  assert(String(forward.FORWARD_DESCRIPTION).includes('value class'), 'FORWARD_DESCRIPTION does not mention a value class')
})

await check('the api-compat notes name the value class', async () => {
  const result = await compat(kotlin('    fun take(m: Meter) { }'), kotlin('    fun take(m: Meter) { }'))
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('value class stands for its underlying type'), 'the notes do not describe the fold')
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1