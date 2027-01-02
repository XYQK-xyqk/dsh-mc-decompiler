/**
 * v1.9.0 — Kotlin top-level declarations, cross-file typealiases and branch bodies.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v190-'))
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
  assert(found !== undefined, 'member ' + fqn + '.' + name + ' was not read')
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

/* ---------------------------------------- [1] top-level declarations as a facade */

process.stdout.write('\n[1] Kotlin top-level declarations\n')

await check('a top-level function lands on the file facade as a static member', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'fun greet(name: String) = "hello"'),
  })
  const greet = memberOf(types, 'demo.UtilsKt', 'greet')
  assert(greet.kind === 'method', 'kind is ' + greet.kind)
  assert(greet.modifiers.includes('static'), 'modifiers are ' + greet.modifiers.join(','))
  assert(greet.params.join(',') === 'String', 'params are ' + greet.params.join(','))
})

await check('a top-level property lands on the facade as a static accessor', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'val VERSION = "1.0"'),
  })
  const version = memberOf(types, 'demo.UtilsKt', 'getVERSION')
  assert(version.kind === 'method', 'kind is ' + version.kind)
  assert(version.modifiers.join(',') === 'static', 'modifiers are ' + version.modifiers.join(','))
  assert(version.type === 'String', 'type is ' + version.type)
})

await check('a top-level function infers its expression body return type', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'fun count() = 3L'),
  })
  assert(memberOf(types, 'demo.UtilsKt', 'count').type === 'Long', 'type is ' + memberOf(types, 'demo.UtilsKt', 'count').type)
})

await check('a private top-level function is not exported', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'fun open() = 1', '', 'private fun closed() = 2'),
  })
  assert(names(types, 'demo.UtilsKt') === 'open', 'facade exports ' + names(types, 'demo.UtilsKt'))
})

await check('an internal top-level function is not exported either', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'fun open() = 1', '', 'internal fun sibling() = 2'),
  })
  assert(names(types, 'demo.UtilsKt') === 'open', 'facade exports ' + names(types, 'demo.UtilsKt'))
})

await check('a file with no top-level declaration makes no facade type', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Only.kt': lines('package demo', '', 'class Only {', '    fun run() = 1', '}'),
  })
  assert(types.every((type) => type.name !== 'OnlyKt'), 'a facade was invented: ' + types.map((type) => type.fqn).join(', '))
})

await check('@file:JvmName renames the facade', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Checks.kt': lines('@file:JvmName("Checks")', 'package demo', '', 'fun validate() = true'),
  })
  assert(memberOf(types, 'demo.Checks', 'validate').type === 'Boolean', 'validate was not read under demo.Checks')
  assert(types.every((type) => type.name !== 'ChecksKt'), 'the default facade name was kept as well')
})

await check('the facade name is built from the file name and capitalised', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Strings.kt': lines('package demo', '', 'fun empty() = ""'),
    'src/main/kotlin/demo/Lower.kt': lines('package demo', '', 'fun lower() = 1'),
  })
  assert(typeOf(types, 'demo.StringsKt').name === 'StringsKt', 'Strings.kt made ' + typeOf(types, 'demo.StringsKt').name)
  assert(typeOf(types, 'demo.LowerKt') !== undefined, 'Lower.kt made no LowerKt facade')
})

await check('each file gets its own facade and its own members', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/One.kt': lines('package demo', '', 'fun one() = 1'),
    'src/main/kotlin/demo/Two.kt': lines('package demo', '', 'fun two() = 2'),
  })
  assert(names(types, 'demo.OneKt') === 'one', 'OneKt exports ' + names(types, 'demo.OneKt'))
  assert(names(types, 'demo.TwoKt') === 'two', 'TwoKt exports ' + names(types, 'demo.TwoKt'))
})

await check('a top-level function with a block body is exported with an unknown type', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'fun helper() {', '    val local = 1', '}'),
  })
  const helper = memberOf(types, 'demo.UtilsKt', 'helper')
  assert(helper.type === '', 'type is ' + helper.type)
  assert(!names(types, 'demo.UtilsKt').includes('local'), 'a local binding leaked into the facade')
})

await check('a bodyless class before a top-level function keeps its own body', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Mixed.kt': lines('package demo', '', 'class Data(val x: Int)', '', 'fun helper() {', '    val local = 1', '}'),
  })
  assert(names(types, 'demo.Data') === 'getX', 'Data exports ' + names(types, 'demo.Data'))
  assert(names(types, 'demo.MixedKt') === 'helper', 'MixedKt exports ' + names(types, 'demo.MixedKt'))
})

await check('an explicit return type wins on a top-level function too', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'fun name(): CharSequence = "widget"'),
  })
  assert(memberOf(types, 'demo.UtilsKt', 'name').type === 'CharSequence', 'type is ' + memberOf(types, 'demo.UtilsKt', 'name').type)
})

/* -------------------------------------------- [2] typealias across a package */

process.stdout.write('\n[2] cross-file typealias\n')

await check('an alias declared in a sibling file of the same package is resolved', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Types.kt': lines('package demo', '', 'typealias RegistryRef<T> = RegistryObject<T>'),
    'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun get(): RegistryRef<String> = TODO()', '}'),
  })
  assert(memberOf(types, 'demo.Holder', 'get').type === 'RegistryObject<String>', 'type is ' + memberOf(types, 'demo.Holder', 'get').type)
})

await check('an alias does not leak into another package', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/api/Types.kt': lines('package demo.api', '', 'typealias RegistryRef<T> = RegistryObject<T>'),
    'src/main/kotlin/demo/impl/Other.kt': lines('package demo.impl', '', 'class Other {', '    fun get(): RegistryRef<String> = TODO()', '}'),
  })
  assert(memberOf(types, 'demo.impl.Other', 'get').type === 'RegistryRef<String>', 'type is ' + memberOf(types, 'demo.impl.Other', 'get').type)
})

await check('a file-local alias wins over the package alias', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Types.kt': lines('package demo', '', 'typealias Handle = Widget'),
    'src/main/kotlin/demo/Own.kt': lines('package demo', '', 'typealias Handle = Gadget', '', 'class Own {', '    fun make(): Handle = TODO()', '}'),
  })
  assert(memberOf(types, 'demo.Own', 'make').type === 'Gadget', 'type is ' + memberOf(types, 'demo.Own', 'make').type)
})

await check('an alias chain that crosses files is followed', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Level.kt': lines('package demo', '', 'typealias Level = Depth'),
    'src/main/kotlin/demo/Depth.kt': lines('package demo', '', 'typealias Depth = Int'),
    'src/main/kotlin/demo/User.kt': lines('package demo', '', 'class User {', '    fun level(): Level = TODO()', '}'),
  })
  assert(memberOf(types, 'demo.User', 'level').type === 'Int', 'type is ' + memberOf(types, 'demo.User', 'level').type)
})

await check('a cyclical alias across files does not hang', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/A.kt': lines('package demo', '', 'typealias Alpha = Beta'),
    'src/main/kotlin/demo/B.kt': lines('package demo', '', 'typealias Beta = Alpha'),
    'src/main/kotlin/demo/User.kt': lines('package demo', '', 'class User {', '    fun one(): Alpha = TODO()', '}'),
  })
  const type = memberOf(types, 'demo.User', 'one').type
  assert(type === 'Alpha' || type === 'Beta', 'cycle settled on ' + type)
})

await check('an alias used as a supertype is resolved', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Types.kt': lines('package demo', '', 'typealias Base = Widget'),
    'src/main/kotlin/demo/Sub.kt': lines('package demo', '', 'class Sub : Base'),
  })
  assert(typeOf(types, 'demo.Sub').supertypes.join(',') === 'Widget', 'supertypes are ' + typeOf(types, 'demo.Sub').supertypes.join(','))
})

await check('a typealias declaration is reported as an alias, not as a class', async () => {
  // v3.0.0 reversed the v2 answer: the alias used to be dropped because the
  // compiler erases it. It is now an entry of kind `typealias` — a name the
  // metadata kept, with no members of its own.
  const types = await surfaceOf({
    'src/main/kotlin/demo/Types.kt': lines('package demo', '', 'typealias RegistryRef<T> = RegistryObject<T>'),
  })
  assert(types.length === 1, 'the surface has ' + types.map((type) => type.fqn).join(', '))
  assert(types[0].fqn === 'demo.RegistryRef', 'fqn is ' + types[0].fqn)
  assert(types[0].kind === 'typealias', 'kind is ' + types[0].kind)
  assert(types[0].members.length === 0, 'the alias has members')
})

/* --------------------------------------------------- [3] when and if branches */

process.stdout.write('\n[3] when and if branches\n')

await check('a multi-line when whose branches agree is read', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Branch.kt': lines(
      'package demo',
      '',
      'class Branch {',
      '    fun describe(value: Int) = when (value) {',
      '        1 -> "one"',
      '        else -> "many"',
      '    }',
      '}',
    ),
  })
  assert(memberOf(types, 'demo.Branch', 'describe').type === 'String', 'type is ' + memberOf(types, 'demo.Branch', 'describe').type)
})

await check('a multi-line when whose branches disagree stays unknown', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Branch.kt': lines(
      'package demo',
      '',
      'class Branch {',
      '    fun describe(value: Int) = when (value) {',
      '        1 -> "one"',
      '        else -> 2',
      '    }',
      '}',
    ),
  })
  assert(memberOf(types, 'demo.Branch', 'describe').type === '', 'type is ' + memberOf(types, 'demo.Branch', 'describe').type)
})

await check('a when whose branches share one line stays unknown', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Branch.kt': lines('package demo', '', 'class Branch {', '    fun pick(v: Int) = when (v) { 1 -> Widget() else -> Widget() }', '}'),
  })
  assert(memberOf(types, 'demo.Branch', 'pick').type === '', 'type is ' + memberOf(types, 'demo.Branch', 'pick').type)
})

await check('an if whose branches agree is read', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Branch.kt': lines('package demo', '', 'class Branch {', '    fun choose(flag: Boolean) = if (flag) "yes" else "no"', '}'),
  })
  assert(memberOf(types, 'demo.Branch', 'choose').type === 'String', 'type is ' + memberOf(types, 'demo.Branch', 'choose').type)
})

await check('an if whose branches disagree stays unknown', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Branch.kt': lines('package demo', '', 'class Branch {', '    fun choose(flag: Boolean) = if (flag) "yes" else 2', '}'),
  })
  assert(memberOf(types, 'demo.Branch', 'choose').type === '', 'type is ' + memberOf(types, 'demo.Branch', 'choose').type)
})

await check('a branch that calls a stdlib factory stays unknown', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Branch.kt': lines(
      'package demo',
      '',
      'class Branch {',
      '    fun items(value: Int) = when (value) {',
      '        1 -> listOf(1)',
      '        else -> "many"',
      '    }',
      '}',
    ),
  })
  assert(memberOf(types, 'demo.Branch', 'items').type === '', 'type is ' + memberOf(types, 'demo.Branch', 'items').type)
})

await check('a branch body spread over lines inside brackets is still read', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Branch.kt': lines(
      'package demo',
      '',
      'class Branch {',
      '    fun pick(value: Int) = when (value) {',
      '        1 -> Widget(',
      '        )',
      '        else -> Widget()',
      '    }',
      '}',
    ),
  })
  assert(memberOf(types, 'demo.Branch', 'pick').type === 'Widget', 'type is ' + memberOf(types, 'demo.Branch', 'pick').type)
})

await check('a branch that is continued by a call chain stays unknown', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Branch.kt': lines(
      'package demo',
      '',
      'class Branch {',
      '    fun pick(value: Int) = when (value) {',
      '        1 -> Widget()',
      '            .build()',
      '        else -> Widget()',
      '    }',
      '}',
    ),
  })
  assert(memberOf(types, 'demo.Branch', 'pick').type === '', 'type is ' + memberOf(types, 'demo.Branch', 'pick').type)
})

await check('a property initialised from an agreeing when is read', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Branch.kt': lines(
      'package demo',
      '',
      'class Branch(val value: Int) {',
      '    val label = when (value) {',
      '        1 -> "one"',
      '        else -> "many"',
      '    }',
      '}',
    ),
  })
  assert(memberOf(types, 'demo.Branch', 'getLabel').type === 'String', 'type is ' + memberOf(types, 'demo.Branch', 'getLabel').type)
})

await check('an initializer that cannot be read is unknown rather than Any', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Prop.kt': lines('package demo', '', 'class Prop {', '    val computed = build()', '    val typed: String = build()', '}'),
  })
  assert(memberOf(types, 'demo.Prop', 'getComputed').type === '', 'type is ' + memberOf(types, 'demo.Prop', 'getComputed').type)
  assert(memberOf(types, 'demo.Prop', 'getTyped').type === 'String', 'declared type is ' + memberOf(types, 'demo.Prop', 'getTyped').type)
})

/* -------------------------------------------------------- [4] consumer view */

process.stdout.write('\n[4] consumer view\n')

await check('a Java helper class rewritten as top-level Kotlin changes the owner', async () => {
  const result = await compat(
    {
      'src/main/java/demo/Utils.java': lines(
        'package demo;',
        '',
        'public final class Utils {',
        '    public static String greet(String name) { return "hello"; }',
        '}',
      ),
    },
    {
      'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'fun greet(name: String) = "hello"'),
    },
  )
  assert(result.breaking >= 1, 'breaking is ' + result.breaking)
  assert(result.rows.some((row) => row.join(' ').includes('demo.Utils') && row.join(' ').includes('removed')), 'rows are ' + JSON.stringify(result.rows))
})

await check('@file:JvmName keeps a Java helper class comparable', async () => {
  const result = await compat(
    {
      'src/main/java/demo/Checks.java': lines(
        'package demo;',
        '',
        'public final class Checks {',
        '    public static boolean validate() { return true; }',
        '}',
      ),
    },
    {
      'src/main/kotlin/demo/Checks.kt': lines('@file:JvmName("Checks")', 'package demo', '', 'fun validate() = true'),
    },
  )
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
  assert(result.bump === 'patch', 'bump is ' + result.bump)
})

await check('a static field rewritten as a top-level property is a real change', async () => {
  const result = await compat(
    {
      'src/main/java/demo/Utils.java': lines(
        'package demo;',
        '',
        'public final class Utils {',
        '    public static final String VERSION = "1.0";',
        '}',
      ),
    },
    {
      'src/main/kotlin/demo/Utils.kt': lines('@file:JvmName("Utils")', 'package demo', '', 'val VERSION = "1.0"'),
    },
  )
  // A Java field and a Kotlin property are two different link targets: the field
  // is gone and only `getVERSION()` is left, so a consumer compiled against the
  // field breaks even though the source reads the same.
  assert(result.breaking === 1, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
  assert(
    result.rows.some((row) => row[1] === 'field:VERSION'),
    'the removed field is not in the rows — ' + JSON.stringify(result.rows),
  )
})

await check('an alias moved into a sibling file stays comparable', async () => {
  const result = await compat(
    {
      'src/main/java/demo/RegistryObject.java': lines('package demo;', '', 'public class RegistryObject<T> {}'),
      'src/main/java/demo/Holder.java': lines('package demo;', '', 'public class Holder {', '    public RegistryObject<String> get() { return null; }', '}'),
    },
    {
      'src/main/kotlin/demo/RegistryObject.kt': lines('package demo', '', 'class RegistryObject<T>'),
      'src/main/kotlin/demo/Types.kt': lines('package demo', '', 'typealias RegistryRef<T> = RegistryObject<T>'),
      'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', '    fun get(): RegistryRef<String> = TODO()', '}'),
    },
  )
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

await check('a when body that settles the declared type is not a change', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Label.kt': lines('package demo', '', 'class Label {', '    fun describe(value: Int): String = ""', '}') },
    {
      'src/main/kotlin/demo/Label.kt': lines(
        'package demo',
        '',
        'class Label {',
        '    fun describe(value: Int) = when (value) {',
        '        1 -> "one"',
        '        else -> "many"',
        '    }',
        '}',
      ),
    },
  )
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
  assert(result.bump === 'patch', 'bump is ' + result.bump)
})

await check('a when body that changes the type is still breaking', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Label.kt': lines('package demo', '', 'class Label {', '    fun describe(value: Int): String = ""', '}') },
    { 'src/main/kotlin/demo/Label.kt': lines('package demo', '', 'class Label {', '    fun describe(value: Int) = 3', '}') },
  )
  assert(result.breaking >= 1, 'breaking is ' + result.breaking)
  assert(result.rows.some((row) => row.join(' ').includes('returns')), 'rows are ' + JSON.stringify(result.rows))
  assert(result.bump === 'major', 'bump is ' + result.bump)
})

await check('an unreadable initializer is not reported as a type change', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Prop.kt': lines('package demo', '', 'class Prop {', '    val computed: String = build()', '}') },
    { 'src/main/kotlin/demo/Prop.kt': lines('package demo', '', 'class Prop {', '    val computed = build()', '}') },
  )
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

await check('a removed top-level function is still reported', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'fun greet() = "hi"', '', 'fun other() = 1') },
    { 'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'fun greet() = "hi"') },
  )
  assert(result.breaking >= 1, 'breaking is ' + result.breaking)
  assert(result.rows.some((row) => row.join(' ').includes('removed')), 'rows are ' + JSON.stringify(result.rows))
})

await check('a top-level function narrowed to private is still reported', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'fun greet() = "hi"') },
    { 'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'private fun greet() = "hi"') },
  )
  assert(result.breaking >= 1, 'breaking is ' + result.breaking)
})

await check('an added top-level function is not breaking', async () => {
  const result = await compat(
    { 'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'fun greet() = "hi"') },
    { 'src/main/kotlin/demo/Utils.kt': lines('package demo', '', 'fun greet() = "hi"', '', 'fun extra() = 1') },
  )
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1