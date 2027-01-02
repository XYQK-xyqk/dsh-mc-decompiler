/**
 * v1.20.0 — the two compile-time shapes a Java caller can observe.
 *
 * A `const val` is inlined into every compiled call site, so its *value* is part
 * of what a caller sees. A `@JvmOverloads` function makes the compiler emit one
 * entry point per trailing parameter that has a default, so
 * `build(a: Int = 1, b: String = "x")` is also `build()` and `build(int)` — and a
 * Java overload set rewritten as one such function used to read as two removed
 * methods. Without the annotation a default produces no entry point at all, and
 * the synthetic `$default` bridges are never part of the surface.
 *
 * The value is only kept when the initialiser is a plain literal: an expression
 * (`1 + 2`, `FOO.size`) stays unknown, because comparing spelling would report
 * changes that are not there.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v1200-'))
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

async function project(files) {
  projectCounter += 1
  const root = path.join(base, 'p' + String(projectCounter))
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, 'gradle.properties'), 'mod_id=demo\nmod_version=1.0.0\n', 'utf8')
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
  const root = path.join(base, 'surface' + String(projectCounter))
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, 'gradle.properties'), GRADLE, 'utf8')
  for (const [name, text] of Object.entries(files)) {
    const target = path.join(root, name)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, text, 'utf8')
  }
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

function signatures(types, fqn) {
  return typeOf(types, fqn).members.map((entry) => entry.name + '(' + entry.params.join(',') + ')').join(' ')
}

const kotlinFile = (relative, body) => ({ [relative]: lines('package demo', '', body, '') })
const facade = (body) => ({ 'src/main/kotlin/demo/Util.kt': lines('@file:JvmName("Util")', 'package demo', '', body, '') })
const javaUtil = (body) => ({ 'src/main/java/demo/Util.java': lines('package demo;', '', 'public class Util {', body, '}', '') })

async function compat(older, current) {
  projectCounter += 1
  const suffix = String(projectCounter)
  const oldRoot = await project({ 'gradle.properties': GRADLE, ...older })
  const newRoot = await project({ 'gradle.properties': GRADLE, ...current })
  const report = await forwardRun.runForward(forwardArgs({ mode: 'api-compat', root: newRoot, compareTarget: oldRoot, write: false }))
  const semver = await forwardRun.runForward(forwardArgs({ mode: 'semver', root: newRoot, compareTarget: oldRoot, write: false }))
  const table = (title) => (report.data.tables ?? []).find((entry) => entry.title === title)?.rows ?? []
  return {
    report,
    semver,
    rows: table('Breaking changes'),
    constants: table('Changed constants'),
    breaking: Number(report.data.breaking ?? 0),
    constantCount: Number(report.data.constants ?? 0),
    bump: semver.data.bump,
  }
}

const equivalent = (name, older, current) => check(name, async () => {
  const result = await compat(older, current)
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.map((row) => row.join(' ')).join(' | '))
  assert(result.bump === 'patch', 'bump is ' + String(result.bump))
})

// ---------------------------------------------------------------------------
// 1. the value of a const val
// ---------------------------------------------------------------------------

process.stdout.write('[1] a const val keeps its value\n')

const CONSTS = kotlinFile('src/main/kotlin/demo/Consts.kt', lines(
  'const val VERSION: String = "1.0"',
  'const val MAX = 10',
  'const val NEG = -1',
  'const val CH = \'x\'',
  'const val FLAG = true',
  'const val DERIVED = MAX + 1',
  'val plain: Int = 1',
  '',
))

await check('a string constant keeps its value', async () => {
  const types = await surfaceOf(CONSTS)
  assert(memberOf(types, 'demo.ConstsKt', 'VERSION').value === '"1.0"', 'value is ' + String(memberOf(types, 'demo.ConstsKt', 'VERSION').value))
})

await check('a numeric constant is normalised', async () => {
  const types = await surfaceOf(CONSTS)
  assert(memberOf(types, 'demo.ConstsKt', 'MAX').value === '10', 'value is ' + String(memberOf(types, 'demo.ConstsKt', 'MAX').value))
})

await check('a negative constant keeps its sign', async () => {
  const types = await surfaceOf(CONSTS)
  assert(memberOf(types, 'demo.ConstsKt', 'NEG').value === '-1', 'value is ' + String(memberOf(types, 'demo.ConstsKt', 'NEG').value))
})

await check('a char constant reads as written', async () => {
  const types = await surfaceOf(CONSTS)
  assert(memberOf(types, 'demo.ConstsKt', 'CH').value === "'x'", 'value is ' + String(memberOf(types, 'demo.ConstsKt', 'CH').value))
})

await check('a boolean constant reads as written', async () => {
  const types = await surfaceOf(CONSTS)
  assert(memberOf(types, 'demo.ConstsKt', 'FLAG').value === 'true', 'value is ' + String(memberOf(types, 'demo.ConstsKt', 'FLAG').value))
})

await check('an expression initialiser stays unknown', async () => {
  const types = await surfaceOf(CONSTS)
  assert(memberOf(types, 'demo.ConstsKt', 'DERIVED').value === undefined, 'value is ' + String(memberOf(types, 'demo.ConstsKt', 'DERIVED').value))
})

await check('a plain property carries no value', async () => {
  const types = await surfaceOf(CONSTS)
  // Only a `const val` has a value to carry; a plain property is its getter.
  assert(memberOf(types, 'demo.ConstsKt', 'getPlain').value === undefined, 'value is ' + String(memberOf(types, 'demo.ConstsKt', 'getPlain').value))
})

await check('a const in an object keeps its value there', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Obj.kt', lines('object Registry {', '    const val MOD_ID: String = "demo"', '}', '')))
  assert(memberOf(types, 'demo.Registry', 'MOD_ID').value === '"demo"', 'value is ' + String(memberOf(types, 'demo.Registry', 'MOD_ID').value))
})

await check('a companion constant keeps its value on the owner too', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Holder.kt', lines('class Holder {', '    companion object {', '        const val KEY = 42', '    }', '}', '')))
  assert(memberOf(types, 'demo.Holder', 'KEY').value === '42', 'owner value is ' + String(memberOf(types, 'demo.Holder', 'KEY').value))
  assert(memberOf(types, 'demo.Holder.Companion', 'KEY').value === '42', 'companion value is ' + String(memberOf(types, 'demo.Holder.Companion', 'KEY').value))
})

// ---------------------------------------------------------------------------
// 2. @JvmOverloads entry points
// ---------------------------------------------------------------------------

process.stdout.write('\n[2] @JvmOverloads emits an entry point per trailing default\n')

await check('two trailing defaults give three entry points', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Over.kt', lines('@JvmOverloads', 'fun build(a: Int = 1, b: String = "x"): String = b', '')))
  assert(signatures(types, 'demo.OverKt') === 'build(Int,String) build(Int) build()', 'members are ' + signatures(types, 'demo.OverKt'))
})

await check('the entry points are static on the facade', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Over.kt', lines('@JvmOverloads', 'fun build(a: Int = 1): String = "x"', '')))
  const zero = typeOf(types, 'demo.OverKt').members.find((entry) => entry.params.length === 0)
  assert(zero !== undefined, 'no zero-argument entry point')
  assert(zero.modifiers.includes('static'), 'modifiers are [' + zero.modifiers.join(',') + ']')
})

await check('a member function gets instance entry points', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Util.kt', lines('class Util {', '    @JvmOverloads', '    fun run(a: Int = 1, b: Int = 2): Int = a', '}', '')))
  assert(signatures(types, 'demo.Util') === 'run(Int,Int) run(Int) run()', 'members are ' + signatures(types, 'demo.Util'))
})

await check('without the annotation a default adds no entry point', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Over.kt', lines('fun build(a: Int = 1, b: String = "x"): String = b', '')))
  assert(signatures(types, 'demo.OverKt') === 'build(Int,String)', 'members are ' + signatures(types, 'demo.OverKt'))
})

await check('only trailing defaults count', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Over.kt', lines('@JvmOverloads', 'fun odd(a: Int = 1, b: Int): Int = a + b', '')))
  assert(signatures(types, 'demo.OverKt') === 'odd(Int,Int)', 'members are ' + signatures(types, 'demo.OverKt'))
})

await check('one required parameter stops the dropping at it', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Over.kt', lines('@JvmOverloads', 'fun grow(first: Int, b: Int = 2, c: Int = 3): Int = first + b + c', '')))
  assert(signatures(types, 'demo.OverKt') === 'grow(Int,Int,Int) grow(Int,Int) grow(Int)', 'members are ' + signatures(types, 'demo.OverKt'))
})

await check('an extension keeps its receiver in every entry point', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Over.kt', lines('class Block', '', '@JvmOverloads', 'fun Block.pad(n: Int = 1): Int = n', '')))
  assert(signatures(types, 'demo.OverKt') === 'pad(Block,Int) pad(Block)', 'members are ' + signatures(types, 'demo.OverKt'))
})

await check('@JvmOverloads without any default changes nothing', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Over.kt', lines('@JvmOverloads', 'fun pick(a: Int): Int = a', '')))
  assert(signatures(types, 'demo.OverKt') === 'pick(Int)', 'members are ' + signatures(types, 'demo.OverKt'))
})

await check('every entry point keeps the return type', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Over.kt', lines('@JvmOverloads', 'fun name(a: Int = 1): String = "x"', '')))
  for (const member of typeOf(types, 'demo.OverKt').members) {
    assert(member.type === 'String', member.name + ' returns ' + member.type)
  }
})

await check('a default holding a call with commas is still one parameter', async () => {
  const types = await surfaceOf(kotlinFile('src/main/kotlin/demo/Over.kt', lines('@JvmOverloads', 'fun sizes(a: Int = listOf(1, 2).size): Int = a', '')))
  assert(signatures(types, 'demo.OverKt') === 'sizes(Int) sizes()', 'members are ' + signatures(types, 'demo.OverKt'))
})

// ---------------------------------------------------------------------------
// 3. what a Java caller links against
// ---------------------------------------------------------------------------

process.stdout.write('\n[3] a rewrite across languages still links\n')

const javaOverloads = javaUtil(lines(
  '    public static String build() { return null; }',
  '    public static String build(int a) { return null; }',
  '    public static String build(int a, String b) { return b; }',
))

await equivalent('a Java overload set rewritten as @JvmOverloads',
  javaOverloads,
  facade(lines('@JvmOverloads', 'fun build(a: Int = 1, b: String = "x"): String = b')))

await check('without @JvmOverloads the entry points really are gone', async () => {
  const result = await compat(javaOverloads, facade(lines('fun build(a: Int = 1, b: String = "x"): String = b')))
  assert(result.breaking === 2, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.map((row) => row.join(' ')).join(' | '))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
})

await equivalent('a member overload set rewritten as @JvmOverloads',
  { 'src/main/java/demo/Util.java': lines('package demo;', '', 'public class Util {', '    public int run() { return 0; }', '    public int run(int a) { return a; }', '}', '') },
  kotlinFile('src/main/kotlin/demo/Util.kt', lines('class Util {', '    @JvmOverloads', '    fun run(a: Int = 1): Int = a', '}', '')))

await check('adding @JvmOverloads keeps the old full signature', async () => {
  const result = await compat(
    facade('fun build(a: Int, b: String): String = b'),
    facade(lines('@JvmOverloads', 'fun build(a: Int = 1, b: String = "x"): String = b')),
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.map((row) => row.join(' ')).join(' | '))
  assert(result.bump === 'minor', 'bump is ' + String(result.bump) + ' (the new entry points are additions)')
})

await check('adding a default value alone is not a change', async () => {
  const result = await compat(facade('fun greet(name: String): String = name'), facade('fun greet(name: String = "you"): String = name'))
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking))
  assert(result.bump === 'patch', 'bump is ' + String(result.bump))
})

await check('removing a default value alone is not a change', async () => {
  const result = await compat(facade('fun greet(name: String = "you"): String = name'), facade('fun greet(name: String): String = name'))
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking))
})

await check('a changed constant value is listed, not called breaking', async () => {
  const result = await compat(
    kotlinFile('src/main/kotlin/demo/Consts.kt', 'const val VERSION: String = "1.0"'),
    kotlinFile('src/main/kotlin/demo/Consts.kt', 'const val VERSION: String = "2.0"'),
  )
  assert(result.constantCount === 1, 'constant count is ' + String(result.constantCount))
  assert(result.constants.length === 1, 'rows are ' + result.constants.map((row) => row.join(' ')).join(' | '))
  assert(result.constants[0].join(' ').includes('"1.0"'), 'the row does not name the old value: ' + result.constants[0].join(' '))
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking))
  assert(result.bump === 'patch', 'bump is ' + String(result.bump))
})

await check('an unchanged constant reports nothing', async () => {
  const result = await compat(
    kotlinFile('src/main/kotlin/demo/Consts.kt', 'const val VERSION: String = "1.0"'),
    kotlinFile('src/main/kotlin/demo/Consts.kt', 'const val VERSION: String = "1.0"'),
  )
  assert(result.constantCount === 0, 'constant count is ' + String(result.constantCount))
})

await check('a value this reader cannot see is never reported', async () => {
  const result = await compat(
    kotlinFile('src/main/kotlin/demo/Consts.kt', 'const val VERSION = BASE + 1'),
    kotlinFile('src/main/kotlin/demo/Consts.kt', 'const val VERSION = BASE + 2'),
  )
  assert(result.constantCount === 0, 'constant count is ' + String(result.constantCount))
})

await check('a removed constant is still breaking', async () => {
  const result = await compat(
    kotlinFile('src/main/kotlin/demo/Consts.kt', 'const val VERSION: String = "1.0"'),
    kotlinFile('src/main/kotlin/demo/Consts.kt', 'const val OTHER: String = "1.0"'),
  )
  assert(result.breaking >= 1, 'breaking is ' + String(result.breaking))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
})

// ---------------------------------------------------------------------------
// 4. the contract
// ---------------------------------------------------------------------------

process.stdout.write('\n[4] the contract\n')

await check('the boundary names @JvmOverloads', async () => {
  assert(String(forward.FORWARD_DESCRIPTION).includes('@JvmOverloads'), 'FORWARD_DESCRIPTION does not mention @JvmOverloads')
})

await check('the boundary says the $default bridge is not the surface', async () => {
  assert(String(forward.FORWARD_DESCRIPTION).includes('$default'), 'FORWARD_DESCRIPTION does not mention the $default bridge')
})

await check('the notes describe a changed constant', async () => {
  const result = await compat(
    kotlinFile('src/main/kotlin/demo/Consts.kt', 'const val VERSION: String = "1.0"'),
    kotlinFile('src/main/kotlin/demo/Consts.kt', 'const val VERSION: String = "2.0"'),
  )
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('const val') && notes.includes('changed constant'), 'the notes do not describe a changed constant')
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1
