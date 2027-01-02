/**
 * v1.19.0 — an annotation's argument decides the name a Java caller links against.
 *
 * `@JvmName("takeNow") fun Api.take(x: Int)` is `takeNow(Api, int)` in the class
 * file, and `@get:JvmName("title") val Api.name` is `title(Api)`. The reader used
 * to keep only the annotation's name and throw the argument away, so such a
 * declaration read under its Kotlin name and a library that renamed its Kotlin
 * method while keeping the Java signature looked broken.
 *
 * An annotation is now read with its use-site target (`get` / `set` / `file`) and
 * its first string literal, on the declaration line and on the lines above it. A
 * `@get:JvmName` on a property the reader models as a field still changes nothing:
 * member properties are fields here, so only their Kotlin name is visible.
 *
 * This round also closes a scope bug found while probing: a type whose braces open
 * and close on one line (`class Api { }`) used to stay on the scope stack, so every
 * later top-level declaration was filed under it, and a second one-line type even
 * nested inside the first.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v1190-'))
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

const api = (body) => ({ 'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api { }', '') , 'src/main/kotlin/demo/Ext.kt': lines('@file:JvmName("Utils")', 'package demo', '', body, '') })

const kotlinFile = (relative, body) => ({ [relative]: lines('package demo', '', body, '') })

const javaUtils = (body) => ({ 'src/main/java/demo/Utils.java': lines('package demo;', '', 'public class Utils {', body, '}', '') })

async function compat(older, current) {
  projectCounter += 1
  const suffix = String(projectCounter)
  const oldRoot = await project('cmp-' + suffix + '-old', { 'gradle.properties': GRADLE, ...older })
  const newRoot = await project('cmp-' + suffix + '-new', { 'gradle.properties': GRADLE, ...current })
  const report = await forwardRun.runForward(forwardArgs({ mode: 'api-compat', root: newRoot, compareTarget: oldRoot, write: false }))
  const semver = await forwardRun.runForward(forwardArgs({ mode: 'semver', root: newRoot, compareTarget: oldRoot, write: false }))
  const rows = (report.data.tables ?? []).find((table) => table.title === 'Breaking changes')?.rows ?? []
  return { report, semver, rows, breaking: Number(report.data.breaking ?? 0), bump: semver.data.bump }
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
// 1. the annotation's argument and use-site target
// ---------------------------------------------------------------------------

process.stdout.write('[1] @JvmName decides the name\n')

await check('@JvmName on the line above renames an extension function', async () => {
  const types = await surfaceOf(api(lines('@JvmName("takeNow")', 'fun Api.take(x: Int): Int = x')))
  assert(names(types, 'demo.Utils') === 'takeNow', 'members are ' + names(types, 'demo.Utils'))
})

await check('@JvmName on the declaration line renames it too', async () => {
  const types = await surfaceOf(api('@JvmName("inlineTake") fun Api.take(x: Int): Int = x'))
  assert(names(types, 'demo.Utils') === 'inlineTake', 'members are ' + names(types, 'demo.Utils'))
})

await check('the renamed function keeps its receiver and parameters', async () => {
  const types = await surfaceOf(api(lines('@JvmName("takeNow")', 'fun Api.take(x: Int): Int = x')))
  const member = memberOf(types, 'demo.Utils', 'takeNow')
  assert(member.params.join(',') === 'Api,Int', 'params are ' + member.params.join(','))
  assert(member.type === 'Int', 'type is ' + member.type)
})

await check('@get:JvmName renames the getter of an extension val', async () => {
  const types = await surfaceOf(api(lines('@get:JvmName("title")', 'val Api.name: String get() = "n"')))
  assert(names(types, 'demo.Utils') === 'title', 'members are ' + names(types, 'demo.Utils'))
})

await check('@set:JvmName renames only the setter', async () => {
  const types = await surfaceOf(api(lines('@set:JvmName("rename")', 'var Api.label: String get() = "l"')))
  assert(names(types, 'demo.Utils') === 'getLabel,rename', 'members are ' + names(types, 'demo.Utils'))
})

await check('both targets can be renamed on one var', async () => {
  const types = await surfaceOf(api(lines('@get:JvmName("read")', '@set:JvmName("write")', 'var Api.value: String get() = "v"')))
  assert(names(types, 'demo.Utils') === 'read,write', 'members are ' + names(types, 'demo.Utils'))
})

await check('an annotation without an argument changes nothing', async () => {
  const types = await surfaceOf(api(lines('@Deprecated("old")', 'fun Api.take(x: Int): Int = x')))
  assert(names(types, 'demo.Utils') === 'take', 'members are ' + names(types, 'demo.Utils'))
})

await check('a JvmName written for another target is ignored', async () => {
  const types = await surfaceOf(api(lines('@get:JvmName("title")', 'val Api.name: String get() = "n"')))
  const getters = typeOf(types, 'demo.Utils').members.filter((entry) => entry.kind === 'method')
  assert(getters.length === 1, 'member count is ' + String(getters.length))
})

await check('@JvmName on a member function renames it', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Holder.kt', lines('class Holder {', '    @JvmName("fetch")', '    fun get(x: Int): Int = x', '}', '')))
  assert(names(types, 'demo.Holder') === 'fetch', 'members are ' + names(types, 'demo.Holder'))
})

await check('a renamed companion function is bridged under its JVM name', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Factory.kt', lines('class Factory {', '    companion object {', '        @JvmStatic', '        @JvmName("buildIt")', '        fun build(): Factory = Factory()', '    }', '}', '')))
  assert(names(types, 'demo.Factory') === 'buildIt', 'the owner holds ' + names(types, 'demo.Factory'))
})

await check('@file:JvmName still names the facade', async () => {
  const types = await surfaceOf(api('fun Api.take(x: Int): Int = x'))
  assert(typeOf(types, 'demo.Utils') !== undefined, 'the facade is not named Utils')
})

await check('@get:JvmName names the accessor a consumer links against', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Member.kt', lines('class Member {', '    @get:JvmName("title")', '    val name: String = "n"', '}', '')))
  // The property is its getter, so the JVM name the annotation asks for is the
  // only name a caller can see — the Kotlin `name` survives in no other member.
  assert(names(types, 'demo.Member') === 'title', 'members are ' + names(types, 'demo.Member'))
})

// ---------------------------------------------------------------------------
// 2. a body that opens and closes on one line
// ---------------------------------------------------------------------------

process.stdout.write('\n[2] one-line type bodies\n')

await check('a one-line class does not swallow the next top-level function', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/One.kt', lines('class Api { }', '', 'fun helper(): Int = 1', '')))
  assert(typeOf(types, 'demo.Api').members.length === 0, 'the class gained members')
  assert(names(types, 'demo.OneKt') === 'helper', 'the facade holds ' + names(types, 'demo.OneKt'))
})

await check('a one-line class still holds the members below it', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/One.kt', lines('class Api {', '    fun inside(): Int = 1', '}', '', 'fun helper(): Int = 1', '')))
  assert(names(types, 'demo.Api') === 'inside', 'the class holds ' + names(types, 'demo.Api'))
  assert(names(types, 'demo.OneKt') === 'helper', 'the facade holds ' + names(types, 'demo.OneKt'))
})

await check('two one-line classes do not nest', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Two.kt', lines('class Other { }', '', 'class Api { }', '', 'fun helper(): Int = 1', '')))
  assert(typeOf(types, 'demo.Other').members.length === 0, 'Other gained members')
  assert(typeOf(types, 'demo.Api').members.length === 0, 'Api gained members')
  assert(names(types, 'demo.TwoKt') === 'helper', 'the facade holds ' + names(types, 'demo.TwoKt'))
})

await check('a one-line object does not swallow the next declaration', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Obj.kt', lines('object Single { }', '', 'fun helper(): Int = 1', '')))
  assert(typeOf(types, 'demo.Single').members.length === 0, 'the object gained members')
  assert(names(types, 'demo.ObjKt') === 'helper', 'the facade holds ' + names(types, 'demo.ObjKt'))
})

await check('a one-line inner class closes inside its owner', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Outer.kt', lines('class Outer {', '    class Inner { }', '    fun after(): Int = 1', '}', '')))
  assert(typeOf(types, 'demo.Outer.Inner').members.length === 0, 'Inner gained members')
  assert(names(types, 'demo.Outer') === 'after', 'Outer holds ' + names(types, 'demo.Outer'))
})

await check('a one-line enum closes and keeps the next declaration at file level', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/En.kt', lines('enum class Tone { LOW }', '', 'fun helper(): Int = 1', '')))
  assert(names(types, 'demo.EnKt') === 'helper', 'the facade holds ' + names(types, 'demo.EnKt'))
})

// ---------------------------------------------------------------------------
// 3. what a Java caller sees
// ---------------------------------------------------------------------------

process.stdout.write('\n[3] a rename is not a removal\n')

await equivalent('a renamed extension function meets its Java signature',
  javaUtils('    public static int takeNow(demo.Api a, int x) { return x; }'),
  api(lines('@JvmName("takeNow")', 'fun Api.take(x: Int): Int = x')))

await equivalent('a renamed getter meets its Java signature',
  javaUtils('    public static String title(demo.Api a) { return null; }'),
  api(lines('@get:JvmName("title")', 'val Api.name: String get() = "n"')))

await equivalent('a renamed setter meets its Java signature',
  javaUtils(lines('    public static String getLabel(demo.Api a) { return null; }', '    public static void rename(demo.Api a, String v) { }')),
  api(lines('@set:JvmName("rename")', 'var Api.label: String get() = "l"')))

await equivalent('the same rename on one line and on the line above read alike',
  api(lines('@JvmName("takeNow")', 'fun Api.take(x: Int): Int = x')),
  api('@JvmName("takeNow") fun Api.take(x: Int): Int = x'))

await equivalent('a renamed member function meets its Java signature',
  { 'src/main/java/demo/Holder.java': lines('package demo;', '', 'public class Holder {', '    public int fetch(int x) { return x; }', '}', '') },
  kotlinFile('src/main/kotlin/demo/Holder.kt', lines('class Holder {', '    @JvmName("fetch")', '    fun get(x: Int): Int = x', '}', '')))

await breaking('a rename that disappears is reported',
  api(lines('@JvmName("takeNow")', 'fun Api.take(x: Int): Int = x')),
  api('fun Api.take(x: Int): Int = x'), 'takeNow')

await breaking('a different JVM name is reported',
  javaUtils('    public static int takeNow(demo.Api a, int x) { return x; }'),
  api(lines('@JvmName("takeLater")', 'fun Api.take(x: Int): Int = x')), 'takeNow')

await breaking('a removed property is still reported under its old name',
  javaUtils('    public static String title(demo.Api a) { return null; }'),
  api('val Api.other: String get() = "n"'), 'title')

// ---------------------------------------------------------------------------
// 4. the contract
// ---------------------------------------------------------------------------

process.stdout.write('\n[4] the contract\n')

await check('the boundary names @JvmName', async () => {
  assert(String(forward.FORWARD_DESCRIPTION).includes('@JvmName'), 'FORWARD_DESCRIPTION does not mention @JvmName')
})

await check('the boundary names the use-site targets', async () => {
  const description = String(forward.FORWARD_DESCRIPTION)
  assert(description.includes('@get: / @set:'), 'FORWARD_DESCRIPTION does not name the use-site targets')
})

await check('the api-compat notes name @JvmName', async () => {
  const result = await compat(api('fun Api.take(x: Int): Int = x'), api('fun Api.take(x: Int): Int = x'))
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('@JvmName'), 'the notes do not describe the rename')
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1
