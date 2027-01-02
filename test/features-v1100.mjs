/**
 * v1.10.0 — the receiver of a Kotlin extension function.
 *
 * Kotlin compiles `fun Block.reset(n: Int)` into `reset(Block block, int n)`, so a
 * signature read without the receiver looks like a different method than the Java
 * one it replaces. Every project tree here is written by this suite from plain
 * strings; no third-party source is copied and nothing is redistributed.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v1100-'))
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

function names(types, fqn) {
  return typeOf(types, fqn).members.map((entry) => entry.name).sort().join(',')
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

/* ------------------------------------------- [1] the receiver is the first parameter */

process.stdout.write('\n[1] extension receivers\n')

await check('a receiver becomes the first parameter of the facade method', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun Block.registerAll(registry: Registry): Int = 1'),
  })
  const member = memberOf(types, 'demo.ExtKt', 'registerAll')
  assert(member.params.join(',') === 'Block,Registry', 'params are ' + member.params.join(','))
  assert(member.modifiers.includes('static'), 'modifiers are ' + member.modifiers.join(','))
  assert(member.type === 'Int', 'type is ' + member.type)
})

await check('a nullable receiver loses the mark, as a Java parameter would', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun Block?.maybe(): Boolean = true'),
  })
  assert(memberOf(types, 'demo.ExtKt', 'maybe').params.join(',') === 'Block', 'params are ' + memberOf(types, 'demo.ExtKt', 'maybe').params.join(','))
})

await check('a generic receiver is read, not dropped', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun <T> List<T>.second(): T = this[1]'),
  })
  const member = memberOf(types, 'demo.ExtKt', 'second')
  assert(member.params.join(',') === 'List<?>', 'params are ' + member.params.join(','))
})

await check('a nested generic receiver is read too', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun Map<String, List<Int>>.depth(): Int = 1'),
  })
  assert(memberOf(types, 'demo.ExtKt', 'depth').params.join(',') === 'Map<String,List<Int>>', 'params are ' + memberOf(types, 'demo.ExtKt', 'depth').params.join(','))
})

await check('a fully qualified receiver keeps only its simple name', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun demo.Owner.handled(): Unit {}'),
  })
  assert(memberOf(types, 'demo.ExtKt', 'handled').params.join(',') === 'Owner', 'params are ' + memberOf(types, 'demo.ExtKt', 'handled').params.join(','))
})

await check('a function-type receiver is not mistaken for the parameter list', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun (Int) -> String.describeTwice(): String = "x"'),
  })
  const member = memberOf(types, 'demo.ExtKt', 'describeTwice')
  assert(member.params.length === 1, 'params are ' + member.params.join('|'))
  assert(member.params[0] === '(Int) -> String', 'first parameter is ' + member.params[0])
  assert(member.type === 'String', 'type is ' + member.type)
})

await check('a plain function grows no receiver parameter', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun shout(value: String): Int = value.length'),
  })
  assert(memberOf(types, 'demo.ExtKt', 'shout').params.join(',') === 'String', 'params are ' + memberOf(types, 'demo.ExtKt', 'shout').params.join(','))
})

await check('a member extension keeps its receiver first and stays an instance method', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Helper.kt': lines('package demo', '', 'class Helper {', '  fun Block.wrap(n: Int): String = "w"', '}'),
  })
  const member = memberOf(types, 'demo.Helper', 'wrap')
  assert(member.params.join(',') === 'Block,Int', 'params are ' + member.params.join(','))
  assert(!member.modifiers.includes('static'), 'modifiers are ' + member.modifiers.join(','))
})

await check('a receiver written through a typealias is resolved', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'typealias Holder = Block', '', 'fun Holder.reset(): Int = 1'),
  })
  assert(memberOf(types, 'demo.ExtKt', 'reset').params.join(',') === 'Block', 'params are ' + memberOf(types, 'demo.ExtKt', 'reset').params.join(','))
})

await check('an extension property is read as the accessor it compiles to', async () => {
  // Since v1.18.0 this is the getter, not silence: `val Block.id` is `getId(Block)`
  // to a Java caller, exactly like an extension function takes its receiver first.
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'val Block.id: String get() = "x"', '', 'fun Block.reset(): Int = 1'),
  })
  assert(names(types, 'demo.ExtKt') === 'getId,reset', 'facade holds ' + names(types, 'demo.ExtKt'))
  const getter = memberOf(types, 'demo.ExtKt', 'getId')
  assert(getter.params.join(',') === 'Block', 'params are ' + getter.params.join(','))
  assert(getter.type === 'String', 'type is ' + getter.type)
  assert(getter.modifiers.includes('static'), 'modifiers are ' + getter.modifiers.join(','))
})

/* ------------------------------------------- [2] declared type parameters are unknown */

process.stdout.write('\n[2] type parameters\n')

await check('a return type written as a declared type parameter stays unknown', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun <T> List<T>.second(): T = this[1]'),
  })
  assert(memberOf(types, 'demo.ExtKt', 'second').type === '', 'type is ' + memberOf(types, 'demo.ExtKt', 'second').type)
})

await check('two declared type parameters both count', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun <K, V> Map<K, V>.flip(): V = this.values.first()'),
  })
  assert(memberOf(types, 'demo.ExtKt', 'flip').type === '', 'type is ' + memberOf(types, 'demo.ExtKt', 'flip').type)
})

await check('a bounded type parameter is still a type parameter', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun <T : Comparable<T>> T.maxOf(): T = this'),
  })
  assert(memberOf(types, 'demo.ExtKt', 'maxOf').type === '', 'type is ' + memberOf(types, 'demo.ExtKt', 'maxOf').type)
})

await check('a declared class return type still wins over the type parameter list', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun <T> List<T>.firstOrNull(): Widget = Widget()'),
  })
  assert(memberOf(types, 'demo.ExtKt', 'firstOrNull').type === 'Widget', 'type is ' + memberOf(types, 'demo.ExtKt', 'firstOrNull').type)
})

await check('a type parameter does not leak into the receiver parameter', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun <T> List<T>.second(): T = this[1]'),
  })
  assert(memberOf(types, 'demo.ExtKt', 'second').params.join(',') === 'List<?>', 'params are ' + memberOf(types, 'demo.ExtKt', 'second').params.join(','))
})

/* ------------------------------------------- [3] what a consumer sees */

process.stdout.write('\n[3] consumers\n')

await check('a Java static taking the receiver explicitly matches the Kotlin extension', async () => {
  const result = await compat(
    { 'src/main/java/demo/Shout.java': lines('package demo;', 'public final class Shout {', '  public static int shout(String s) { return 1; }', '}') },
    { 'src/main/kotlin/demo/Shout.kt': lines('@file:JvmName("Shout")', 'package demo', '', 'fun String.shout(): Int = length') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' — ' + result.rows.map((row) => row.join(' | ')).join(' ; '))
  assert(result.bump === 'patch', 'bump is ' + String(result.bump))
})

await check('two parameters on the Java side match a receiver plus one parameter', async () => {
  const result = await compat(
    { 'src/main/java/demo/Registry.java': lines('package demo;', 'public final class Registry {', '  public static int registerAll(Block b, Registry r) { return 1; }', '}') },
    { 'src/main/kotlin/demo/Registry.kt': lines('@file:JvmName("Registry")', 'package demo', '', 'fun Block.registerAll(registry: Registry): Int = 1') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' — ' + result.rows.map((row) => row.join(' | ')).join(' ; '))
  assert(result.bump === 'patch', 'bump is ' + String(result.bump))
})

await check('a member extension matches the Java instance method it replaces', async () => {
  const result = await compat(
    { 'src/main/java/demo/Helper.java': lines('package demo;', 'public final class Helper {', '  public String wrap(Block b, int n) { return "w"; }', '}') },
    { 'src/main/kotlin/demo/Helper.kt': lines('package demo', '', 'class Helper {', '  fun Block.wrap(n: Int): String = "w"', '}') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' — ' + result.rows.map((row) => row.join(' | ')).join(' ; '))
})

await check('changing the receiver type is still a breaking change', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Shout.kt': lines('package demo', '', 'fun String.shout(): Int = length') },
    { 'src/main/kotlin/demo/Shout.kt': lines('package demo', '', 'fun Block.shout(): Int = 1') },
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
  assert(result.rows.some((row) => row.join(' ').includes('shout(String)')), 'rows are ' + result.rows.map((row) => row.join(' | ')).join(' ; '))
})

await check('moving the receiver into the parameter list is not a change', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Shout.kt': lines('package demo', '', 'fun String.shout(): Int = length') },
    { 'src/main/kotlin/demo/Shout.kt': lines('package demo', '', 'fun shout(value: String): Int = value.length') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' — ' + result.rows.map((row) => row.join(' | ')).join(' ; '))
})

await check('a generic extension matches its Java erasure without inventing a return change', async () => {
  const result = await compat(
    { 'src/main/java/demo/Lists.java': lines('package demo;', 'import java.util.List;', 'public final class Lists {', '  public static Object second(List l) { return null; }', '}') },
    { 'src/main/kotlin/demo/Lists.kt': lines('@file:JvmName("Lists")', 'package demo', '', 'fun <T> List<T>.second(): T = this[1]') },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' — ' + result.rows.map((row) => row.join(' | ')).join(' ; '))
})

await check('two overloads that both fall back to one member are both reported removed', async () => {
  const result = await compat(
    { 'src/main/java/demo/Over.java': lines('package demo;', 'public final class Over {', '  public static void f(int a) {}', '  public static void f(Integer a) {}', '}') },
    { 'src/main/kotlin/demo/Over.kt': lines('@file:JvmName("Over")', 'package demo', '', 'fun f(a: Int) {}') },
  )
  assert(result.breaking === 2, 'breaking is ' + String(result.breaking))
  assert(result.rows.every((row) => row.join(' ').includes('removed')), 'rows are ' + result.rows.map((row) => row.join(' | ')).join(' ; '))
})

await check('an extension that disappeared is still reported', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun Block.reset(): Int = 1') },
    { 'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'val unused = 1') },
  )
  assert(result.breaking >= 1, 'breaking is ' + String(result.breaking))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
})

/* ------------------------------------------- [4] the contract says what it does */

process.stdout.write('\n[4] contract\n')

await check('matchMember and ambiguousFallbacks are exported', async () => {
  assert(typeof apisurface.matchMember === 'function', 'matchMember is ' + typeof apisurface.matchMember)
  assert(typeof apisurface.ambiguousFallbacks === 'function', 'ambiguousFallbacks is ' + typeof apisurface.ambiguousFallbacks)
})

await check('an exact signature wins over a sample of the same arity', async () => {
  const oldMember = { kind: 'method', name: 'reset', params: ['Block'], type: 'int' }
  const exact = { kind: 'method', name: 'reset', params: ['Block'], type: 'Integer' }
  const currentMembers = new Map([['method:reset(Block)', exact]])
  assert(apisurface.matchMember(currentMembers, oldMember) === exact, 'the exact member was not returned')
})

await check('the forward tool description says the receiver is the first parameter', async () => {
  const forward = await load('forward/index.js')
  const description = String(forward.FORWARD_DESCRIPTION)
  assert(description.includes('the receiver of an extension function is read as its first parameter'), 'the boundary does not mention the receiver')
})

await check('the api-compat notes mention the receiver', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun Block.reset(): Int = 1') },
    { 'src/main/kotlin/demo/Ext.kt': lines('package demo', '', 'fun Block.reset(): Int = 1') },
  )
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('receiver'), 'notes are ' + notes)
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exit(1)