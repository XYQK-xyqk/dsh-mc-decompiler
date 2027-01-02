/**
 * v2.4.0 — a Kotlin function type is the `FunctionN` interface the compiler
 * writes into the signature.
 *
 * 1. Two spellings, two jobs. `(Int) -> String` is what the surface stores and
 *    what a report prints; `Function1<Int,String>` is what a comparison uses.
 *    The readable spelling is kept on purpose: it is what the source was written
 *    in, and it is what a person reads in a report.
 * 2. The shapes. A receiver is the interface's first parameter, so
 *    `String.(Int) -> Unit` is `Function2<String,Int,Unit>`; a `suspend`
 *    function type carries one extra parameter — `Continuation<? super R>` —
 *    and moves the result to `Object`. Both were read off real coroutine
 *    signatures rather than assumed.
 * 3. A Kotlin source against its own jar reports nothing, including the
 *    receiver and the suspend shapes.
 * 4. What the two new pieces buy: changing a receiver, or suspending a
 *    signature, is now a reported change. Before this version the reader
 *    dropped the receiver (it read the part before the dot as a package) and
 *    swallowed `suspend` as a modifier, so neither was visible at all.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v240-'))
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
  const root = await project({ 'src/main/kotlin/demo/Api.kt': text })
  return apisurface.extractApi([
    {
      path: path.join(root, 'src/main/kotlin/demo/Api.kt'),
      relative: 'src/main/kotlin/demo/Api.kt',
      text,
      language: 'kotlin',
    },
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
 * own and deliberately left out of the jar: the comparison has to see a type set
 * that matches the Kotlin source, and what is under test is the signature of
 * `demo.Api`, not the stubs.
 */
const STUBS = {
  'kotlin/Unit.java': 'package kotlin;\n\npublic final class Unit {\n  public static final Unit INSTANCE = new Unit();\n  private Unit() { }\n}\n',
  'kotlin/jvm/functions/Function0.java': 'package kotlin.jvm.functions;\n\npublic interface Function0<R> {\n  R invoke();\n}\n',
  'kotlin/jvm/functions/Function1.java': 'package kotlin.jvm.functions;\n\npublic interface Function1<P1, R> {\n  R invoke(P1 p1);\n}\n',
  'kotlin/jvm/functions/Function2.java': 'package kotlin.jvm.functions;\n\npublic interface Function2<P1, P2, R> {\n  R invoke(P1 p1, P2 p2);\n}\n',
  'kotlin/coroutines/Continuation.java': 'package kotlin.coroutines;\n\npublic interface Continuation<T> {\n  void resumeWith(Object value);\n}\n',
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

/**
 * Compile the Java sources of a project and pack the classes into a jar. The
 * platform stubs are compiled first and put on the class path, and only the
 * `demo/` classes are packed, so the jar's type set is exactly what the Kotlin
 * source declares.
 */
async function buildJar(root, jarPath) {
  projectCounter += 1
  const work = path.join(base, 'javac' + String(projectCounter))
  const stubSources = path.join(work, 'stubs')
  const stubClasses = path.join(work, 'stub-classes')
  const classes = path.join(work, 'classes')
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

function readable(type) {
  return apisurface.canonicalType(type)
}

function folded(type) {
  return apisurface.canonicalType(type, true)
}

function differ(left, right) {
  return apisurface.typesDiffer(left, right, EMPTY, EMPTY)
}

process.stdout.write('\n[1] one type, two spellings')

const SPELLINGS = [
  ['(Int) -> String', '(Int) -> String', 'Function1<Int,String>', 'one parameter'],
  ['() -> Unit', '() -> Unit', 'Function0<Unit>', 'no parameter'],
  ['(Int, String) -> Boolean', '(Int,String) -> Boolean', 'Function2<Int,String,Boolean>', 'two parameters'],
  ['(Int) -> String?', '(Int) -> String', 'Function1<Int,String>', 'the nullable mark is not in the descriptor'],
  ['String.(Int) -> Unit', 'String.(Int) -> Unit', 'Function2<String,Int,Unit>', 'a receiver is the first parameter'],
  ['((Int) -> String) -> Unit', '((Int) -> String) -> Unit', 'Function1<Function1<Int,String>,Unit>', 'a function type as a parameter'],
  ['suspend (Int) -> String', 'suspend (Int) -> String', 'Function2<Int,Continuation<? super String>,Object>', 'suspend adds the continuation'],
  ['suspend () -> Unit', 'suspend () -> Unit', 'Function1<Continuation<? super Unit>,Object>', 'suspend with no parameter'],
  ['suspend String.(Int) -> Unit', 'suspend String.(Int) -> Unit', 'Function3<String,Int,Continuation<? super Unit>,Object>', 'a receiver and suspend together'],
]

for (const [spelling, stored, compared, why] of SPELLINGS) {
  await check(`${spelling} stores as ${stored} and compares as ${compared} — ${why}`, () => {
    assert(readable(spelling) === stored, 'stored as ' + readable(spelling))
    assert(folded(spelling) === compared, 'compared as ' + folded(spelling))
  })
}

process.stdout.write('\n[2] the comparison table')

const TABLE = [
  ['(Int) -> String', 'Function1<Int,String>', false, 'the same type in the jar spelling'],
  ['(Int) -> String', 'Function1<? super Int, ? extends String>', false, 'the projections the compiler may write are not a change'],
  ['() -> Unit', 'Function0<Unit>', false, 'no-parameter shape'],
  ['(Int, String) -> Boolean', 'Function2<Int,String,Boolean>', false, 'two-parameter shape'],
  ['String.(Int) -> Unit', 'Function2<String,Int,Unit>', false, 'a receiver is just the first parameter'],
  ['String.(Int) -> Unit', '(String, Int) -> Unit', false, 'the receiver and the folded spelling are one descriptor'],
  ['((Int) -> String) -> Unit', 'Function1<Function1<Int,String>,Unit>', false, 'nested function types'],
  ['suspend (Int) -> String', 'Function2<Integer,Continuation<? super String>,Object>', false, 'the suspend shape'],
  ['suspend () -> Unit', 'Function1<Continuation<? super Unit>,Object>', false, 'the suspend shape with no parameter'],
  ['(Int) -> String?', 'Function1<Int,String>', false, 'nullability is not in the descriptor'],
  ['(Int) -> String', 'Function1<String,Int>', true, 'the parameters swapped'],
  ['(Int) -> String', 'Function1<Int,Boolean>', true, 'a different result'],
  ['(Int) -> String', 'Function2<Int,String,Boolean>', true, 'a different arity'],
  ['(Int) -> String', 'Function1<? super String, ? extends String>', false, 'a projection on one side only stays lenient, as it does for any argument'],
  ['Function1<? super Int, ? extends String>', 'Function1<? super String, ? extends String>', true, 'both sides projected, the bound moved'],
  ['String.(Int) -> Unit', 'Function2<Integer,Integer,Unit>', true, 'a different receiver'],
  ['suspend (Int) -> String', 'Function1<Integer,String>', true, 'a suspend signature against a plain one'],
  ['suspend (Int) -> String', 'Function2<Integer,Continuation<? super String>,Object>', false, 'the same suspend signature twice'],
]

for (const [left, right, expected, why] of TABLE) {
  await check(`${left} against ${right} reads as ${expected ? 'changed' : 'the same'} — ${why}`, () => {
    assert(differ(left, right) === expected, 'read as ' + String(differ(left, right)))
    assert(differ(right, left) === expected, 'the mirror read as ' + String(differ(right, left)))
  })
}

process.stdout.write('\n[3] a Kotlin source against its own jar')

const JAVA_API = {
  'demo/Api.java': [
    'package demo;',
    '',
    'import kotlin.Unit;',
    'import kotlin.coroutines.Continuation;',
    'import kotlin.jvm.functions.Function0;',
    'import kotlin.jvm.functions.Function1;',
    'import kotlin.jvm.functions.Function2;',
    '',
    'public class Api {',
    '  public void plain(Function1<Integer, String> f) { }',
    '  public void projected(Function1<? super Integer, ? extends String> f) { }',
    '  public void unit(Function1<Integer, Unit> f) { }',
    '  public void two(Function2<Integer, String, Boolean> f) { }',
    '  public void receiver(Function2<String, Integer, Unit> f) { }',
    '  public void nested(Function1<Function1<Integer, String>, Unit> f) { }',
    '  public void noArg(Function0<Unit> f) { }',
    '  public void suspended(Function2<Integer, Continuation<? super String>, Object> c) { }',
    '  public Function1<Integer, String> ret() { return null; }',
    '}',
    '',
  ].join('\n'),
}

const KOTLIN_API = [
  'package demo',
  '',
  'class Api {',
  '    fun plain(f: (Int) -> String) {}',
  '    fun projected(f: (Int) -> String) {}',
  '    fun unit(f: (Int) -> Unit) {}',
  '    fun two(f: (Int, String) -> Boolean) {}',
  '    fun receiver(f: String.(Int) -> Unit) {}',
  '    fun nested(f: ((Int) -> String) -> Unit) {}',
  '    fun noArg(f: () -> Unit) {}',
  '    fun suspended(f: suspend (Int) -> String) {}',
  '    fun ret(): (Int) -> String = { "" }',
  '}',
  '',
].join('\n')

await check('every function-type shape reports nothing against its own jar', async () => {
  const older = await project({ 'src/main/java/demo/Api.java': JAVA_API['demo/Api.java'] })
  const jar = await buildJar(older, path.join(older, 'api.jar'))
  const current = await project({ 'src/main/kotlin/demo/Api.kt': KOTLIN_API })
  const result = await compat(jar, current)
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

process.stdout.write('\n[4] what the two new pieces report')

const RECEIVER_KOTLIN = [
  'package demo',
  '',
  'class Api {',
  '    fun receiver(f: String.(Int) -> Unit) {}',
  '}',
  '',
].join('\n')

await check('changing a receiver is a changed descriptor', async () => {
  const older = await project({
    'src/main/java/demo/Api.java': [
      'package demo;',
      '',
      'import kotlin.Unit;',
      'import kotlin.jvm.functions.Function2;',
      '',
      'public class Api {',
      '  public void receiver(Function2<Integer, Integer, Unit> f) { }',
      '}',
      '',
    ].join('\n'),
  })
  const jar = await buildJar(older, path.join(older, 'receiver.jar'))
  const current = await project({ 'src/main/kotlin/demo/Api.kt': RECEIVER_KOTLIN })
  const result = await compat(jar, current)
  assert(result.breaking > 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

await check('suspending a signature is a changed descriptor', async () => {
  const older = await project({
    'src/main/java/demo/Api.java': [
      'package demo;',
      '',
      'import kotlin.jvm.functions.Function1;',
      '',
      'public class Api {',
      '  public void suspended(Function1<Integer, String> f) { }',
      '}',
      '',
    ].join('\n'),
  })
  const jar = await buildJar(older, path.join(older, 'not-suspend.jar'))
  const current = await project({
    'src/main/kotlin/demo/Api.kt': [
      'package demo',
      '',
      'class Api {',
      '    fun suspended(f: suspend (Int) -> String) {}',
      '}',
      '',
    ].join('\n'),
  })
  const result = await compat(jar, current)
  assert(result.breaking > 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

await check('flipping a result through a suspend signature is reported', () => {
  assert(differ('suspend (Int) -> String', 'suspend (Int) -> Boolean'), 'a suspend result change was not reported')
  assert(differ('suspend (Int) -> String', 'suspend (Long) -> String'), 'a suspend parameter change was not reported')
})

process.stdout.write('\n[5] contract')

const CONTRACT = await kotlinSurface(KOTLIN_API)

await check('the surface still reads a function type the way the source wrote it', () => {
  const api = (Array.isArray(CONTRACT) ? CONTRACT : CONTRACT.types).find((type) => type.name === 'Api')
  assert(api !== undefined, 'demo.Api is missing')
  const names = api.members.map((member) => member.name)
  assert(names.includes('receiver'), 'the receiver function is missing: ' + names.join(','))
  const plain = api.members.find((member) => member.name === 'plain')
  assert(plain !== undefined && plain.params[0] === '(Int) -> String', 'plain reads ' + JSON.stringify(plain?.params))
  const suspended = api.members.find((member) => member.name === 'suspended')
  assert(suspended !== undefined && suspended.params[0] === 'suspend (Int) -> String', 'suspended reads ' + JSON.stringify(suspended?.params))
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1