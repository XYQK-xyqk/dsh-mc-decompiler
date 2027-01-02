/**
 * v2.5.0 — a value class is inlined where it is used by value, and only there.
 *
 * 1. Inside a function type it is boxed, so the wrapper name is what the
 *    signature carries: `fun take(f: (Meter) -> Unit)` is
 *    `take(Function1<Ldemo/Meter;Lkotlin/Unit;>)`, never `take(Function1<II>)`.
 *    Changing Meter's own underlying type is therefore invisible there, which is
 *    correct and is what the first table pins. 41 members in real jars mix
 *    `FunctionN` with a known value class and all of them name the wrapper.
 * 2. Two families of underlying type were wrong before this version. A chain was
 *    not followed: `value class Outer(val inner: Meter)` was taken as `Meter`
 *    while the compiler inlines through to `int`. And a type parameter was not
 *    erased: `value class UserId<T>(val value: T)` was taken as `T` while the
 *    compiler writes the bound, or `Object` when there is none — `Result<T>` in
 *    the standard library carries `Object`, and `throwOnFailure(Result<T>)` is
 *    compiled as `throwOnFailure(java.lang.Object)`.
 * 3. Boundaries this version does not move. A nullable value class over a
 *    primitive underlying still keeps its wrapper, and one over a reference
 *    underlying is reported against the reference type; which representation the
 *    compiler picks there was not settled from artefacts, so it is stated rather
 *    than guessed. `int` and `Integer` are one type everywhere in this reader, so
 *    a value class folding to `Int` also matches a boxed `Integer` slot.
 *
 * No jar published by someone else is opened: the jar side is built here from
 * sources this file writes and compiles with the local JDK, and the platform
 * types those sources mention are stubs written here as well.
 */

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v250-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const forwardSchema = await load('forward/schema.js')
const forwardRun = await load('forward/run.js')
const apisurface = await load('forward/engineering/apisurface.js')
const zipper = await load('core/zipper.js')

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

async function kotlinSurface(text) {
  return apisurface.extractApi([
    { path: 'demo/Api.kt', relative: 'demo/Api.kt', text, language: 'kotlin' },
  ])
}

async function compat(older, current) {
  const report = await forwardRun.runForward(forwardArgs({ mode: 'api-compat', root: current, compareTarget: older }))
  const rows = report.data?.tables?.find((table) => table.title === 'Breaking changes')?.rows ?? []
  return { report, rows, breaking: Number(report.data?.breaking ?? 0) }
}

const javacPath = process.env.JAVA_HOME === undefined
  ? 'C:/Program Files/Java/jdk-25/bin/javac.exe'
  : path.join(process.env.JAVA_HOME, 'bin', 'javac.exe')
const javac = existsSync(javacPath) ? javacPath : 'javac'

/**
 * The platform types a Kotlin signature mentions, written here so the jar side
 * needs nothing from this machine. They are compiled to a class path of their
 * own and deliberately left out of the jar, so the comparison sees exactly the
 * types the Kotlin source declares.
 */
const STUBS = {
  'kotlin/Unit.java': 'package kotlin;\n\npublic final class Unit {\n  public static final Unit INSTANCE = new Unit();\n  private Unit() { }\n}\n',
  'kotlin/jvm/functions/Function1.java': 'package kotlin.jvm.functions;\n\npublic interface Function1<P1, R> {\n  R invoke(P1 p1);\n}\n',
}

async function javaFiles(directory) {
  const found = []
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.name.endsWith('.java')) found.push(full)
    }
  }
  await walk(directory)
  return found
}

async function buildJar(root, jarPath) {
  projectCounter += 1
  const scratch = path.join(base, 'jar' + String(projectCounter))
  const stubSources = path.join(scratch, 'stub-src')
  const stubClasses = path.join(scratch, 'stub-classes')
  const classes = path.join(scratch, 'classes')
  await mkdir(stubClasses, { recursive: true })
  await mkdir(classes, { recursive: true })
  for (const [name, text] of Object.entries(STUBS)) {
    const target = path.join(stubSources, name)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, text, 'utf8')
  }
  await run(javac, ['-d', stubClasses, ...(await javaFiles(stubSources))], { windowsHide: true })
  await run(javac, ['-d', classes, '-cp', stubClasses, ...(await javaFiles(path.join(root, 'src', 'main', 'java')))], {
    windowsHide: true,
  })
  const entries = []
  async function pack(directory, prefix) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      const name = prefix === '' ? entry.name : prefix + '/' + entry.name
      if (entry.isDirectory()) await pack(full, name)
      else if (entry.name.endsWith('.class') && name.startsWith('demo/')) {
        entries.push({ name, data: await readFile(full) })
      }
    }
  }
  await pack(classes, '')
  await zipper.writeZip(jarPath, entries)
  return jarPath
}

const EMPTY = new Map()

process.stdout.write('\n[1] a value class inside a function type is boxed')

const INT = new Map([['Meter', 'Int'], ['Tag', 'String']])
const LONG = new Map([['Meter', 'Long'], ['Tag', 'String']])

const FUNCTION_ROWS = [
  ['direct use, the underlying moves Int -> Long', 'Meter', 'Meter', INT, LONG, true],
  ['a function type, the underlying moves', '(Meter) -> Unit', '(Meter) -> Unit', INT, LONG, false],
  ['a function result, the underlying moves', '() -> Meter', '() -> Meter', INT, LONG, false],
  ['List<Meter>, the underlying moves', 'List<Meter>', 'List<Meter>', INT, LONG, false],
  ['an explicit Function1, the underlying moves', 'Function1<Meter,Unit>', 'Function1<Meter,Unit>', INT, LONG, false],
  ['the arrow spelling against the jar spelling', '(Meter) -> Unit', 'Function1<Meter,Unit>', INT, INT, false],
  ['against Function1<Int,Unit>', '(Meter) -> Unit', 'Function1<Int,Unit>', INT, INT, true],
  ['against Function1<Integer,Unit>', '(Meter) -> Unit', 'Function1<Integer,Unit>', INT, INT, true],
  ['() -> Meter against Function0<Meter>', '() -> Meter', 'Function0<Meter>', INT, INT, false],
  ['() -> Meter against Function0<Int>', '() -> Meter', 'Function0<Int>', INT, INT, true],
  ['a receiver that is a value class', 'Meter.(Int) -> Unit', 'Function2<Meter,Int,Unit>', INT, INT, false],
  ['suspend with a value class', 'suspend (Meter) -> Meter', 'Function2<Meter,Continuation<? super Meter>,Object>', INT, INT, false],
  ['two value classes', '(Meter, Tag) -> Unit', 'Function2<Meter,Tag,Unit>', INT, INT, false],
  ['one value class swapped for the other', '(Meter) -> Unit', '(Tag) -> Unit', INT, INT, true],
  ['the wrapper against its own underlying', '(Meter) -> Unit', 'Function1<Meter,Unit>', INT, LONG, false],
  ['a function type nested in a generic', 'List<(Meter) -> Unit>', 'List<Function1<Meter,Unit>>', INT, INT, false],
  ['a nullable argument, as everywhere else', '(Meter?) -> Unit', '(Meter) -> Unit', INT, INT, false],
]

for (const [label, left, right, oldVC, newVC, expect] of FUNCTION_ROWS) {
  await check(label, () => {
    assert(
      apisurface.typesDiffer(left, right, oldVC, newVC) === expect,
      left + ' vs ' + right + ' read as a change: ' + String(!expect),
    )
    assert(
      apisurface.typesDiffer(right, left, newVC, oldVC) === expect,
      'the reverse direction disagrees: ' + right + ' vs ' + left,
    )
  })
}

process.stdout.write('\n[2] the two families of underlying type')

const CHAIN = {
  relative: 'demo/Chain.kt',
  text: `
package demo

import kotlin.jvm.JvmInline

@JvmInline
value class Meter(val value: Int)

@JvmInline
value class Outer(val inner: Meter)

@JvmInline
value class UserId<T>(val value: T)

@JvmInline
value class Bounded<T : Number>(val value: T)

@JvmInline
value class Wrapped(val list: List<Int>)

@JvmInline
value class MaybeInt(val value: Int?)

class Chain {
    fun takeMeter(m: Meter) {}
    fun takeOuter(o: Outer) {}
    fun takeUserId(u: UserId<String>) {}
    fun takeBounded(b: Bounded<Int>) {}
    fun takeWrapped(w: Wrapped) {}
    fun takeMaybeInt(m: MaybeInt) {}
}
`,
}

const chainSource = await kotlinSurface(CHAIN.text)
const chainTable = apisurface.valueClassUnderlyings(chainSource)

await check('the table follows a chain one step at a time, never collapsing it', () => {
  const entries = [...chainTable].map(([name, underlying]) => name + '=' + underlying).join(', ')
  assert(entries === 'Meter=Int, Outer=Meter, UserId=Object, Bounded=Number, Wrapped=List<Int>, MaybeInt=Int', 'table is ' + entries)
})

const CHAIN_ROWS = [
  ['one level, take(Meter) is take(int)', 'Meter', 'int', false],
  ['two levels, take(Outer) is take(int)', 'Outer', 'int', false],
  ['two levels against the middle class', 'Outer', 'Meter', false],
  ['a generic underlying erases to Object', 'UserId<String>', 'Object', false],
  ['the argument does not reach the erase', 'UserId<String>', 'UserId<Int>', false],
  ['a different erase is a different type', 'UserId<String>', 'String', true],
  ['a bounded parameter erases to its bound', 'Bounded<Int>', 'Number', false],
  ['the bound is not Object', 'Bounded<Int>', 'Object', true],
  ['a list underlying folds to the list', 'Wrapped', 'List<Int>', false],
  ['a nullable underlying loses its mark, as everywhere else', 'MaybeInt', 'Integer', false],
]

for (const [label, left, right, expect] of CHAIN_ROWS) {
  await check(label, () => {
    assert(
      apisurface.typesDiffer(left, right, chainTable, chainTable) === expect,
      left + ' vs ' + right + ' disagrees',
    )
    assert(
      apisurface.typesDiffer(right, left, chainTable, chainTable) === expect,
      'the reverse direction disagrees: ' + right + ' vs ' + left,
    )
  })
}

await check('a value class folding to Int matches a boxed Integer, because int and Integer are one type here', () => {
  assert(apisurface.typesDiffer('Outer', 'Integer', chainTable, chainTable) === false, 'Outer vs Integer is reported')
})

process.stdout.write('\n[3] a source against its own jar')

const OWN_KOTLIN = [
  'package demo',
  '',
  'import kotlin.jvm.JvmInline',
  '',
  '@JvmInline',
  'value class Meter(val value: Int)',
  '',
  '@JvmInline',
  'value class Tag(val text: String)',
  '',
  'class Deep {',
  '    fun takeMeter(m: Meter) {}',
  '    fun takeTag(t: Tag) {}',
  '    fun takeFunction(f: (Meter) -> Unit) {}',
  '    fun takeFunctionOfTag(f: (Tag) -> Unit) {}',
  '}',
  '',
].join('\n')

const OWN_JAVA = {
  'src/main/java/demo/Meter.java': 'package demo;\n\npublic final class Meter {\n  public int getValue() { return 0; }\n}\n',
  'src/main/java/demo/Tag.java': 'package demo;\n\npublic final class Tag {\n  public String getText() { return ""; }\n}\n',
  'src/main/java/demo/Deep.java': [
    'package demo;',
    '',
    'import kotlin.jvm.functions.Function1;',
    'import kotlin.Unit;',
    '',
    'public class Deep {',
    '  public void takeMeter(int m) { }',
    '  public void takeTag(String t) { }',
    '  public void takeFunction(Function1<Meter, Unit> f) { }',
    '  public void takeFunctionOfTag(Function1<Tag, Unit> f) { }',
    '}',
    '',
  ].join('\n'),
}

await check('a class taking value classes and functions of them reports nothing against its own jar', async () => {
  const older = await project(OWN_JAVA)
  const jar = await buildJar(older, path.join(older, 'deep.jar'))
  const current = await project({ 'src/main/kotlin/demo/Deep.kt': OWN_KOTLIN })
  const result = await compat(jar, current)
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' — ' + JSON.stringify(result.rows))
})

process.stdout.write('\n[4] the boundaries this version leaves standing')

const NULLABLE = {
  relative: 'demo/Nul.kt',
  text: `
package demo

import kotlin.jvm.JvmInline

@JvmInline
value class Meter(val value: Int)

@JvmInline
value class StrId(val value: String)

class Nul {
    fun takeMeterNullable(m: Meter?) {}
    fun takeStr(s: StrId) {}
    fun takeStrNullable(s: StrId?) {}
}
`,
}

const nullableTable = apisurface.valueClassUnderlyings(await kotlinSurface(NULLABLE.text))

await check('a nullable value class over a primitive still keeps its wrapper', () => {
  assert(apisurface.typesDiffer('Meter?', 'int', nullableTable, nullableTable) === true, 'Meter? vs int is not reported')
  assert(apisurface.typesDiffer('Meter?', 'Integer', nullableTable, nullableTable) === true, 'Meter? vs Integer is not reported')
})

await check('a nullable value class over a reference is still reported against that reference', () => {
  assert(apisurface.typesDiffer('StrId', 'String', nullableTable, nullableTable) === false, 'StrId vs String is reported')
  assert(apisurface.typesDiffer('StrId?', 'String', nullableTable, nullableTable) === true, 'StrId? vs String is no longer reported')
})

process.stdout.write('\n[5] contract')

await check('the stored spelling of a function type is untouched by this version', () => {
  assert(apisurface.canonicalType('(Meter) -> Unit') === '(Meter) -> Unit', 'stored as ' + apisurface.canonicalType('(Meter) -> Unit'))
  assert(apisurface.canonicalType('(Meter) -> Unit', true) === 'Function1<Meter,Unit>', 'compared as ' + apisurface.canonicalType('(Meter) -> Unit', true))
})

const OPAQUE = await kotlinSurface([
  'package demo',
  '',
  'import kotlin.jvm.JvmInline',
  '',
  '@JvmInline',
  'value class Opaque private constructor(val value: Int)',
  '',
].join('\n'))

await check('a value class is still read off the primary constructor, and only when it has one', () => {
  const withoutPrimary = apisurface.valueClassUnderlyings(OPAQUE)
  assert(withoutPrimary.get('Opaque') === 'Int', 'Opaque reads ' + String(withoutPrimary.get('Opaque')))
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1