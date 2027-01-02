/**
 * v1.8.0 — Kotlin surfaces read through annotation, expression body and typealias.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v180-'))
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

/** The API surface of one Kotlin file, keyed by type name. */
async function surface(files) {
  projectCounter += 1
  const root = await project('surface-' + String(projectCounter), {
    'gradle.properties': GRADLE,
    ...files,
  })
  const sources = await shared.projectSources(root, 100, undefined)
  const types = apisurface.extractApi(sources)
  const byName = new Map()
  for (const type of types) byName.set(type.name, type)
  return byName
}

function member(types, typeName, memberName) {
  const type = types.get(typeName)
  assert(type !== undefined, 'type ' + typeName + ' was not read (read: ' + [...types.keys()].join(', ') + ')')
  const found = type.members.find((entry) => entry.name === memberName)
  assert(found !== undefined, 'member ' + typeName + '.' + memberName + ' was not read')
  return found
}

const kotlin = (text) => ({ 'src/main/kotlin/demo/Surface.kt': text })
const lines = (...rows) => rows.join('\n')

/** api-compat between two written project trees. */
async function compat(older, current) {
  projectCounter += 1
  const suffix = String(projectCounter)
  const oldRoot = await project('cmp-' + suffix + '-old', { 'gradle.properties': GRADLE, ...older })
  const newRoot = await project('cmp-' + suffix + '-new', { 'gradle.properties': GRADLE, ...current })
  const report = await forwardRun.runForward(forwardArgs({ mode: 'api-compat', root: newRoot, compareTarget: oldRoot, write: false }))
  const semver = await forwardRun.runForward(forwardArgs({ mode: 'semver', root: newRoot, compareTarget: oldRoot, write: false }))
  const rows = (report.data.tables ?? []).find((table) => table.title === 'Breaking changes')?.rows ?? []
  return { report, semver, rows, breaking: Number(report.data.breaking ?? 0) }
}

/* ------------------------------------------- [1] annotations on a Kotlin member */

process.stdout.write('\n[1] Kotlin member annotations\n')

await check('a member annotated on the line above is still read', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    @Deprecated("use other")',
    '    fun old(): String = "old"',
    '}',
  )))
  assert(member(types, 'Widget', 'old').type === 'String', 'type was not read')
})

await check('a member annotated on the same line is not dropped', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    @JvmStatic fun make(): Widget = Widget()',
    '}',
  )))
  const entry = member(types, 'Widget', 'make')
  assert(entry.type === 'Widget', 'type is ' + entry.type)
})

await check('@JvmStatic inside a companion is also shown on the enclosing type', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Api {',
    '    companion object {',
    '        @JvmStatic',
    '        fun create(): Api = Api()',
    '    }',
    '}',
  )))
  const bridged = member(types, 'Api', 'create')
  assert(bridged.modifiers.includes('static'), 'the bridged member is not static: ' + JSON.stringify(bridged.modifiers))
})

await check('the companion keeps its own copy of a bridged member', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Api {',
    '    companion object {',
    '        @JvmStatic',
    '        fun create(): Api = Api()',
    '    }',
    '}',
  )))
  const own = member(types, 'Companion', 'create')
  assert(!own.modifiers.includes('static'), 'the companion copy gained static')
})

await check('@JvmStatic outside a companion carries no bridge', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'object Registry {',
    '    @JvmStatic',
    '    fun register(): Int = 1',
    '}',
  )))
  const entry = member(types, 'Registry', 'register')
  assert(!entry.modifiers.includes('static'), 'an object member gained static')
})

await check('a private companion carries no bridge', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Api {',
    '    private companion object {',
    '        @JvmStatic',
    '        fun create(): Api = Api()',
    '    }',
    '}',
  )))
  const outer = types.get('Api')
  assert(outer !== undefined, 'Api was not read')
  assert(outer.members.length === 0, 'a private companion bridged ' + outer.members.length + ' member(s)')
})

await check('a const val inside a companion is bridged as a static field', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Limits {',
    '    companion object {',
    '        const val MAX = 64',
    '    }',
    '}',
  )))
  const entry = member(types, 'Limits', 'MAX')
  assert(entry.kind === 'field', 'kind is ' + entry.kind)
  assert(entry.modifiers.includes('static'), 'const val was not bridged')
})

await check('an @JvmField property is bridged as a static field', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Limits {',
    '    companion object {',
    '        @JvmField',
    '        val shared: Limits = Limits()',
    '    }',
    '}',
  )))
  const entry = member(types, 'Limits', 'shared')
  assert(entry.modifiers.includes('static'), '@JvmField was not bridged')
})

await check('a companion keeps the visibility it declares', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Api {',
    '    internal companion object {',
    '        fun create(): Api = Api()',
    '    }',
    '}',
  )))
  const companion = types.get('Companion')
  assert(companion !== undefined, 'Companion was not read')
  assert(companion.visibility === 'package', 'companion visibility is ' + companion.visibility)
})

await check('a bodyless data class exposes its constructor properties as accessors', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'data class Point(val x: Int, val y: Int)',
  )))
  assert(member(types, 'Point', 'getX').type === 'Int', 'x was not read')
  assert(member(types, 'Point', 'getY').type === 'Int', 'y was not read')
})

/* --------------------------------------------- [2] expression-body return types */

process.stdout.write('\n[2] Kotlin expression bodies\n')

await check('a string literal body is a String', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    fun name() = "widget"',
    '}',
  )))
  assert(member(types, 'Widget', 'name').type === 'String', 'type is ' + member(types, 'Widget', 'name').type)
})

await check('an integer literal body is an Int, a suffixed one a Long', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    fun count() = 3',
    '    fun total() = 3L',
    '}',
  )))
  assert(member(types, 'Widget', 'count').type === 'Int', 'count is ' + member(types, 'Widget', 'count').type)
  assert(member(types, 'Widget', 'total').type === 'Long', 'total is ' + member(types, 'Widget', 'total').type)
})

await check('a decimal body is a Double, an f-suffixed one a Float', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    fun ratio() = 1.5',
    '    fun fast() = 1.5f',
    '}',
  )))
  assert(member(types, 'Widget', 'ratio').type === 'Double', 'ratio is ' + member(types, 'Widget', 'ratio').type)
  assert(member(types, 'Widget', 'fast').type === 'Float', 'fast is ' + member(types, 'Widget', 'fast').type)
})

await check('a boolean body is a Boolean and a character body a Char', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    fun flag() = true',
    '    fun letter() = \'c\'',
    '}',
  )))
  assert(member(types, 'Widget', 'flag').type === 'Boolean', 'flag is ' + member(types, 'Widget', 'flag').type)
  assert(member(types, 'Widget', 'letter').type === 'Char', 'letter is ' + member(types, 'Widget', 'letter').type)
})

await check('a constructor call body is the constructed type', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    fun build() = Widget()',
    '}',
  )))
  assert(member(types, 'Widget', 'build').type === 'Widget', 'type is ' + member(types, 'Widget', 'build').type)
})

await check('a chained call body stays unknown', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    fun label() = Widget().build()',
    '}',
  )))
  assert(member(types, 'Widget', 'label').type === '', 'a chained call was guessed as ' + member(types, 'Widget', 'label').type)
})

await check('a constructor call spread over lines is still read', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    fun build() = Widget(',
    '        1,',
    '        2',
    '    )',
    '}',
  )))
  assert(member(types, 'Widget', 'build').type === 'Widget', 'type is ' + member(types, 'Widget', 'build').type)
})

await check('a when body is read only when its branches agree', async () => {
  // v1.9.0 reads a branch body; the branches still have to settle one type.
  const agreeing = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    fun describe(value: Int) = when (value) {',
    '        1 -> "one"',
    '        else -> "many"',
    '    }',
    '}',
  )))
  assert(member(agreeing, 'Widget', 'describe').type === 'String', 'agreeing branches read as ' + member(agreeing, 'Widget', 'describe').type)

  const disagreeing = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    fun describe(value: Int) = when (value) {',
    '        1 -> "one"',
    '        else -> 2',
    '    }',
    '}',
  )))
  assert(member(disagreeing, 'Widget', 'describe').type === '', 'disagreeing branches were guessed as ' + member(disagreeing, 'Widget', 'describe').type)
})

await check('a stdlib factory body stays unknown', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    fun items() = listOf(1, 2)',
    '}',
  )))
  assert(member(types, 'Widget', 'items').type === '', 'listOf was guessed as ' + member(types, 'Widget', 'items').type)
})

await check('a declared return type wins over the body', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    fun name(): CharSequence = "widget"',
    '}',
  )))
  assert(member(types, 'Widget', 'name').type === 'CharSequence', 'type is ' + member(types, 'Widget', 'name').type)
})

await check('a val initialised from a literal is typed by it', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Widget {',
    '    val name = "widget"',
    '    val size = 3',
    '}',
  )))
  assert(member(types, 'Widget', 'getName').type === 'String', 'name is ' + member(types, 'Widget', 'getName').type)
  assert(member(types, 'Widget', 'getSize').type === 'Int', 'size is ' + member(types, 'Widget', 'getSize').type)
})

/* -------------------------------------------------------- [3] Kotlin typealias */

process.stdout.write('\n[3] Kotlin typealias\n')

await check('a typealias in a return type is resolved to what it stands for', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'typealias RegistryRef<T> = RegistryObject<T>',
    '',
    'class Holder {',
    '    fun get(): RegistryRef<Block> = RegistryObject.create()',
    '}',
  )))
  assert(member(types, 'Holder', 'get').type === 'RegistryObject<Block>', 'type is ' + member(types, 'Holder', 'get').type)
})

await check('a typealias in a parameter type is resolved too', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'typealias RegistryRef<T> = RegistryObject<T>',
    '',
    'class Holder {',
    '    fun put(value: RegistryRef<Block>) { }',
    '}',
  )))
  const entry = member(types, 'Holder', 'put')
  assert(entry.params[0] === 'RegistryObject<Block>', 'parameter is ' + entry.params[0])
})

await check('a typealias chain is followed to the final type', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'typealias Level = Int',
    'typealias Depth = Level',
    '',
    'class Holder {',
    '    fun depth(): Depth = 1',
    '}',
  )))
  assert(member(types, 'Holder', 'depth').type === 'Int', 'type is ' + member(types, 'Holder', 'depth').type)
})

await check('a cyclic typealias terminates', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'typealias First = Second',
    'typealias Second = First',
    '',
    'class Holder {',
    '    fun value(): First = First()',
    '}',
  )))
  const entry = member(types, 'Holder', 'value')
  assert(typeof entry.type === 'string', 'type is not a string')
})

await check('a typealias is reported as its own entry, not expanded away', async () => {
  // v3.0.0 reversed the v2 answer here. The compiler erases the alias, but its
  // name lives in `kotlin.Metadata`, and a name that is never reported can be
  // renamed without anything noticing. The alias is therefore a surface entry of
  // kind `typealias` — carrying no members, because a name for a type has none.
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'typealias RegistryRef<T> = RegistryObject<T>',
    '',
    'class Holder {',
    '    fun get(): RegistryRef<Block> = RegistryObject.create()',
    '}',
  )))
  assert(types.has('RegistryRef'), 'the typealias is missing from the surface')
  assert(types.get('RegistryRef').kind === 'typealias', 'kind is ' + types.get('RegistryRef').kind)
  assert(types.get('RegistryRef').members.length === 0, 'the alias has members')
  // The use is still expanded: reporting the name must not stop the member from
  // reading as the type a Java caller links against.
  assert(member(types, 'Holder', 'get').type === 'RegistryObject<Block>', 'member type is ' + member(types, 'Holder', 'get').type)
})

/* --------------------------------------- [4] comparison across the two languages */

process.stdout.write('\n[4] Java and Kotlin compare equal\n')

await check('a Kotlin expression body rewritten with a declared type is not breaking', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '    fun name() = "widget"', '}') },
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '    fun name(): String = "widget"', '}') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking))
})

await check('a Java class rewritten in Kotlin with a typealias is not breaking', async () => {
  const result = await compat(
    { 'src/main/java/demo/Holder.java': lines('package demo;', '', 'public class Holder {', '    public RegistryObject<Block> get() {', '        return null;', '    }', '}') },
    { 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'typealias RegistryRef<T> = RegistryObject<T>', '', 'class Holder {', '    fun get(): RegistryRef<Block> = RegistryObject.create()', '}') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking))
})

await check('a Java static factory rewritten as @JvmStatic is not breaking', async () => {
  const result = await compat(
    { 'src/main/java/demo/Api.java': lines('package demo;', '', 'public class Api {', '    public static Api create() {', '        return new Api();', '    }', '}') },
    { 'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api {', '    companion object {', '        @JvmStatic', '        fun create(): Api = Api()', '    }', '}') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking))
})

await check('a Kotlin Int matches a Java int', async () => {
  const result = await compat(
    { 'src/main/java/demo/Widget.java': lines('package demo;', '', 'public class Widget {', '    public int count() { return 1; }', '}') },
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '    fun count(): Int = 1', '}') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking))
})

await check('a changed return type is still reported', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '    fun name(): String = "widget"', '}') },
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '    fun name(): Widget = Widget()', '}') },
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.rows.some((row) => String(row[2]).includes('returns')), 'no return-type row: ' + JSON.stringify(result.rows))
})

await check('a removed member is still reported', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '    fun gone(): Int = 1', '}') },
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '}') },
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
})

await check('a bridged static member with a changed type is still reported', async () => {
  const result = await compat(
    { 'src/main/java/demo/Api.java': lines('package demo;', '', 'public class Api {', '    public static String create() {', '        return "";', '    }', '}') },
    { 'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api {', '    companion object {', '        @JvmStatic', '        fun create(): Api = Api()', '    }', '}') },
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
})

await check('the Kotlin rewrite is a patch, the real change a major', async () => {
  const rewrite = await compat(
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '    fun name() = "widget"', '}') },
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '    fun name(): String = "widget"', '}') },
  )
  assert(rewrite.semver.data.bump === 'patch', 'rewrite bump is ' + rewrite.semver.data.bump)
  const real = await compat(
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '    fun name(): String = "widget"', '}') },
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '    fun name(): Widget = Widget()', '}') },
  )
  assert(real.semver.data.bump === 'major', 'real bump is ' + real.semver.data.bump)
})

await check('a Kotlin function type keeps its arrow', async () => {
  const types = await surface(kotlin(lines(
    'package demo',
    '',
    'class Types {',
    '    fun callback(): (Int) -> String = { it.toString() }',
    '}',
  )))
  assert(member(types, 'Types', 'callback').type === '(Int) -> String', 'type is ' + member(types, 'Types', 'callback').type)
})

await check('an unknown type is never compared against a known one', async () => {
  assert(apisurface.typesDiffer('', 'String') === false, 'unknown vs String is a change')
  assert(apisurface.typesDiffer('String', '') === false, 'String vs unknown is a change')
  assert(apisurface.typesDiffer('int', 'Int') === false, 'int vs Int is a change')
  assert(apisurface.typesDiffer('void', 'Unit') === false, 'void vs Unit is a change')
  assert(apisurface.typesDiffer('String', 'Widget') === true, 'String vs Widget is not a change')
})

await check('the breaking-change report states the Kotlin reading', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '    fun name(): String = "w"', '}') },
    { 'src/main/kotlin/demo/Widget.kt': lines('package demo', '', 'class Widget {', '    fun name(): Widget = Widget()', '}') },
  )
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('typealias'), 'the notes do not mention typealias')
  assert(notes.includes('unknown'), 'the notes do not mention unknown types')
})

/* ------------------------------------------------------------------ summary */

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1