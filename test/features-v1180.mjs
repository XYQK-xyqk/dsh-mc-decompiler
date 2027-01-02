/**
 * v1.18.0 — a Kotlin extension property is the accessor it compiles to.
 *
 * `val Block.id: String` has no backing field and no member of `Block`: to a Java
 * caller it is `getId(Block)`. A `var` is two methods, `getLabel` and
 * `setLabel(Block, value)`. On a file's top level both land on the facade class as
 * static members, exactly like an extension function. Before v1.18.0 the property
 * name group could not match a receiver, so the declaration was dropped without a
 * word — a Java getter and the extension property that replaces it looked like a
 * removal.
 *
 * The accessor name follows the Kotlin rules, `isReady` keeping its question-mark
 * form. A plain property is still a field, an accessor clause (`get() = …`) and a
 * delegation clause (`by lazy { … }`) are not part of the declared type, and an
 * accessor renamed by an annotation (`@get:JvmName`) is not modelled: the argument
 * is dropped, so the property reads under its Kotlin name.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v1180-'))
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

function names(types, fqn) {
  return typeOf(types, fqn).members.map((entry) => entry.name).join(',')
}

const block = () => ({ 'src/main/kotlin/demo/Block.kt': lines('package demo', '', 'class Block { }', '') })

const topLevel = (body) => ({
  ...block(),
  'src/main/kotlin/demo/Ext.kt': lines('@file:JvmName("Utils")', 'package demo', '', body, ''),
})

const ktFile = (relative, body) => ({ ...block(), [relative]: lines('package demo', '', body, '') })

const javaUtils = (body) => ({
  'src/main/java/demo/Utils.java': lines('package demo;', '', 'public class Utils {', body, '}', ''),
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
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.map((row) => row.join(' ')).join(' | '))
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
// 1. what an extension property reads as
// ---------------------------------------------------------------------------

process.stdout.write('[1] an extension property is an accessor\n')

await check('a top-level extension val reads as a static getter on the facade', async () => {
  const types = await surfaceOf(topLevel('val Block.id: String get() = "x"'))
  const getter = memberOf(types, 'demo.Utils', 'getId')
  assert(getter.kind === 'method', 'kind is ' + getter.kind)
  assert(getter.modifiers.includes('static'), 'modifiers are ' + getter.modifiers.join(','))
})

await check('the receiver is the first parameter', async () => {
  const types = await surfaceOf(topLevel('val Block.id: String get() = "x"'))
  const getter = memberOf(types, 'demo.Utils', 'getId')
  assert(getter.params.join(',') === 'Block', 'params are ' + getter.params.join(','))
})

await check('the declared type is the return type', async () => {
  const types = await surfaceOf(topLevel('val Block.id: String get() = "x"'))
  assert(memberOf(types, 'demo.Utils', 'getId').type === 'String', 'type is ' + memberOf(types, 'demo.Utils', 'getId').type)
})

await check('a var also produces a setter', async () => {
  const types = await surfaceOf(topLevel('var Block.label: String'))
  assert(names(types, 'demo.Utils') === 'getLabel,setLabel', 'members are ' + names(types, 'demo.Utils'))
})

await check('the setter takes the receiver and the value, and returns void', async () => {
  const types = await surfaceOf(topLevel('var Block.label: String'))
  const setter = memberOf(types, 'demo.Utils', 'setLabel')
  assert(setter.params.join(',') === 'Block,String', 'params are ' + setter.params.join(','))
  assert(setter.type === 'void', 'type is ' + setter.type)
})

await check('a boolean name keeps its question-mark form', async () => {
  const types = await surfaceOf(topLevel('val Block.isReady: Boolean get() = true'))
  assert(names(types, 'demo.Utils') === 'isReady', 'members are ' + names(types, 'demo.Utils'))
})

await check('a var on a boolean name pairs isOpen with setOpen', async () => {
  const types = await surfaceOf(topLevel('var Block.isOpen: Boolean'))
  assert(names(types, 'demo.Utils') === 'isOpen,setOpen', 'members are ' + names(types, 'demo.Utils'))
})

await check('a generic receiver reads as its erased form', async () => {
  const types = await surfaceOf(topLevel('val <T> List<T>.second: T get() = get(1)'))
  assert(memberOf(types, 'demo.Utils', 'getSecond').params.join(',') === 'List<?>', 'params are ' + memberOf(types, 'demo.Utils', 'getSecond').params.join(','))
})

await check('a return type written as a declared type parameter stays unknown', async () => {
  const types = await surfaceOf(topLevel('val <T> List<T>.second: T get() = get(1)'))
  assert(memberOf(types, 'demo.Utils', 'getSecond').type === '', 'type is ' + memberOf(types, 'demo.Utils', 'getSecond').type)
})

await check('a nullable receiver reads without the mark', async () => {
  const types = await surfaceOf(topLevel('val Block?.safe: Boolean get() = this != null'))
  assert(memberOf(types, 'demo.Utils', 'getSafe').params.join(',') === 'Block', 'params are ' + memberOf(types, 'demo.Utils', 'getSafe').params.join(','))
})

await check('a member extension property is an instance method on its class', async () => {
  const types = await surfaceOf({ ...block(), 'src/main/kotlin/demo/Helper.kt': lines('package demo', '', 'class Helper {', '    val Block.id: String get() = "x"', '}', '') })
  const getter = memberOf(types, 'demo.Helper', 'getId')
  assert(!getter.modifiers.includes('static'), 'modifiers are ' + getter.modifiers.join(','))
})

await check('a plain property is its accessor, not a field', async () => {
  const types = await surfaceOf(ktFile('src/main/kotlin/demo/Holder.kt', lines('class Holder {', '    val count: Int = 1', '}', '')))
  const getter = memberOf(types, 'demo.Holder', 'getCount')
  assert(getter.kind === 'method', 'kind is ' + getter.kind)
})

await check('a const property is a field, because the compiler leaves one', async () => {
  const types = await surfaceOf(ktFile('src/main/kotlin/demo/Holder.kt', lines('class Holder {', '    companion object {', '        const val MAX = 3', '    }', '}', '')))
  const field = memberOf(types, 'demo.Holder', 'MAX')
  assert(field.kind === 'field', 'kind is ' + field.kind)
})

await check('an accessor on the following lines is not the type', async () => {
  const types = await surfaceOf(topLevel(lines('val Block.doubled: Int', '    get() {', '        return 2', '    }')))
  assert(memberOf(types, 'demo.Utils', 'getDoubled').type === 'Int', 'type is ' + memberOf(types, 'demo.Utils', 'getDoubled').type)
})

await check('a delegation clause is not the type', async () => {
  const types = await surfaceOf(topLevel('val Block.cached: Int by lazy { 3 }'))
  assert(memberOf(types, 'demo.Utils', 'getCached').type === 'Int', 'type is ' + memberOf(types, 'demo.Utils', 'getCached').type)
})

await check('an extension property with no type and no initializer stays unknown', async () => {
  const types = await surfaceOf(topLevel('val Block.anything get() = 1'))
  assert(memberOf(types, 'demo.Utils', 'getAnything').type === '', 'type is ' + memberOf(types, 'demo.Utils', 'getAnything').type)
})

// ---------------------------------------------------------------------------
// 2. the facade lists both kinds of declaration
// ---------------------------------------------------------------------------

process.stdout.write('\n[2] functions and properties share the facade\n')

await check('an extension function and an extension property sit side by side', async () => {
  const types = await surfaceOf(topLevel(lines('val Block.id: String get() = "x"', '', 'fun Block.reset(): Int = 1')))
  assert(names(types, 'demo.Utils') === 'getId,reset', 'members are ' + names(types, 'demo.Utils'))
})

await check('two extension properties on one receiver are both read', async () => {
  const types = await surfaceOf(topLevel(lines('val Block.id: String get() = "x"', 'val Block.kind: String get() = "k"')))
  assert(names(types, 'demo.Utils') === 'getId,getKind', 'members are ' + names(types, 'demo.Utils'))
})

await check('a top-level extension property is static, a parameter one is not', async () => {
  const types = await surfaceOf(topLevel('val Block.id: String get() = "x"'))
  const getter = memberOf(types, 'demo.Utils', 'getId')
  assert(getter.modifiers.includes('static'), 'modifiers are ' + getter.modifiers.join(','))
  const facade = typeOf(types, 'demo.Utils')
  assert(facade.visibility === 'public', 'visibility is ' + facade.visibility)
})

await check('an internal extension property stays out of the published surface', async () => {
  const types = await surfaceOf(topLevel('internal val Block.id: String get() = "x"'))
  const facade = types.find((type) => type.fqn === 'demo.Utils')
  assert(facade === undefined || !facade.members.some((entry) => entry.name === 'getId'), 'getId was published')
})

await check('the receiver goes through a typealias', async () => {
  const files = {
    'src/main/kotlin/demo/Alias.kt': lines('package demo', '', 'typealias Row = Block', ''),
    'src/main/kotlin/demo/Ext.kt': lines('@file:JvmName("Utils")', 'package demo', '', 'val Row.id: String get() = "x"', ''),
  }
  const types = await surfaceOf(files)
  assert(memberOf(types, 'demo.Utils', 'getId').params.join(',') === 'Block', 'params are ' + memberOf(types, 'demo.Utils', 'getId').params.join(','))
})

await check('an extension property does not shadow a plain property of the same class', async () => {
  const files = {
    ...block(),
    'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    val id: String = "x"', '}', ''),
    'src/main/kotlin/demo/Ext.kt': lines('@file:JvmName("Utils")', 'package demo', '', 'val Holder.id: String get() = "y"', ''),
  }
  const types = await surfaceOf(files)
  // Both are `getId` now, so what keeps them apart is the receiver the extension
  // puts in front: the class accessor takes nothing, the facade one takes a Block.
  const own = memberOf(types, 'demo.Holder', 'getId')
  assert(own.kind === 'method' && own.params.join(',') === '', 'the class member is ' + own.kind + '(' + own.params.join(',') + ')')
  assert(memberOf(types, 'demo.Utils', 'getId').params.join(',') === 'Holder', 'the facade member does not take the receiver')
})

// ---------------------------------------------------------------------------
// 3. what a Java caller sees
// ---------------------------------------------------------------------------

process.stdout.write('\n[3] a Java getter meets an extension property\n')

await equivalent('a static getter and a top-level extension val are one signature',
  javaUtils('    public static String getId(demo.Block b) { return null; }'),
  topLevel('val Block.id: String get() = "x"'))

await equivalent('a getter and a setter meet a var',
  javaUtils(lines('    public static String getLabel(demo.Block b) { return null; }', '    public static void setLabel(demo.Block b, String v) { }')),
  topLevel('var Block.label: String get() = "l"'))

await equivalent('an instance getter meets a member extension property',
  { ...block(), 'src/main/java/demo/Helper.java': lines('package demo;', '', 'public class Helper {', '    public String getId(Block b) { return null; }', '}', '') },
  { ...block(), 'src/main/kotlin/demo/Helper.kt': lines('package demo', '', 'class Helper {', '    val Block.id: String get() = "x"', '}', '') })

await equivalent('a boolean getter keeps its name', javaUtils('    public static boolean isReady(demo.Block b) { return true; }'),
  topLevel('val Block.isReady: Boolean get() = true'))

await breaking('a removed extension property is reported', javaUtils('    public static String getId(demo.Block b) { return null; }'),
  topLevel('val Block.other: String get() = "x"'), 'getId')

await breaking('a changed property type is reported', javaUtils('    public static String getId(demo.Block b) { return null; }'),
  topLevel('val Block.id: Int get() = 1'), 'getId(Block)')

await breaking('a var turned into a val drops the setter', javaUtils(lines('    public static String getLabel(demo.Block b) { return null; }', '    public static void setLabel(demo.Block b, String v) { }')),
  topLevel('val Block.label: String get() = "l"'), 'setLabel')

await breaking('a changed receiver is reported', { ...block(), 'src/main/kotlin/demo/Item.kt': lines('package demo', '', 'class Item { }', ''), 'src/main/kotlin/demo/Ext.kt': lines('@file:JvmName("Utils")', 'package demo', '', 'val Block.id: String get() = "x"', '') },
  { ...block(), 'src/main/kotlin/demo/Item.kt': lines('package demo', '', 'class Item { }', ''), 'src/main/kotlin/demo/Ext.kt': lines('@file:JvmName("Utils")', 'package demo', '', 'val Item.id: String get() = "x"', '') }, 'getId(Block)')

await breaking('a renamed property is reported', topLevel('val Block.id: String get() = "x"'), topLevel('val Block.key: String get() = "x"'), 'getId(Block)')

// ---------------------------------------------------------------------------
// 4. the contract
// ---------------------------------------------------------------------------

process.stdout.write('\n[4] the contract\n')

await check('the boundary names the extension property', async () => {
  assert(String(forward.FORWARD_DESCRIPTION).includes('extension property'), 'FORWARD_DESCRIPTION does not mention an extension property')
})

await check('the boundary gives the accessor shape', async () => {
  assert(String(forward.FORWARD_DESCRIPTION).includes('getId(Block)'), 'FORWARD_DESCRIPTION does not give the accessor shape')
})

await check('the api-compat notes name the extension property', async () => {
  const result = await compat(topLevel('val Block.id: String get() = "x"'), topLevel('val Block.id: String get() = "x"'))
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('extension property has no field'), 'the notes do not describe the accessor')
})

await check('the api-compat notes keep the setter shape', async () => {
  const result = await compat(topLevel('var Block.label: String'), topLevel('var Block.label: String'))
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('setLabel(Block, value)'), 'the notes do not give the setter shape')
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1
