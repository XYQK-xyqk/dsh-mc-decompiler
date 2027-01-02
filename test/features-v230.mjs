/**
 * v2.3.0 — a value class is boxed where it is used as another type, and the
 * compiler renames the function that takes it by value.
 *
 * 1. The boxing table. A value class stands for its underlying type only where
 *    the compiler passes it by value — a parameter, a return, a receiver. Used
 *    as another type it is the wrapper: `Box<Meter>` is not `Box<Int>`,
 *    `List<Meter>` is not `List<Int>`, `Array<Meter>` is not `Array<Int>`, and
 *    `Meter?` is not `Meter`. Inside those positions `Meter?` and `Meter` are the
 *    same wrapper, which is why the last table row reads as equal.
 * 2. A Kotlin source against its own jar reports nothing: the fold and the box
 *    agree with what javac writes for the same shape.
 * 3. A function that takes a value class is renamed to `take-<hashcode>`, so a
 *    Kotlin source compared against its own jar used to report every such
 *    function as removed. A name that differs only before the first dash now
 *    matches, and a name that differs by more than that still does not.
 * 4. Two value-class overloads of one name still read as removed: the hash is
 *    not reproducible here, so they look alike and are not guessed at.
 *
 * No jar published by someone else is opened: the jar side is built here from
 * classes this file writes and compiles with the local JDK.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v230-'))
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

async function surface(files) {
  const root = await project(files)
  const sources = []
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.name.endsWith('.kt')) {
        sources.push({
          path: full,
          relative: path.relative(root, full).split(path.sep).join('/'),
          text: await readFile(full, 'utf8'),
          language: 'kotlin',
        })
      }
    }
  }
  await walk(path.join(root, 'src'))
  return apisurface.extractApi(sources)
}

async function compat(older, current) {
  const report = await forwardRun.runForward(forwardArgs({ mode: 'api-compat', root: current, compareTarget: older }))
  const rows = report.data?.tables?.find((table) => table.title === 'Breaking changes')?.rows ?? []
  return { report, rows, breaking: Number(report.data?.breaking ?? 0) }
}

/**
 * Compile the Java sources of a project and pack the classes into a jar. When
 * `mangle` is set, every `$` in a class file is folded to `-`, which is the
 * character Kotlin writes into a name it mangles and one Java source cannot
 * hold — so a name written `take$abc1234` in the source arrives here as the
 * `take-abc1234` a real compiler emits.
 */
async function buildJar(root, jarPath, mangle = false) {
  const sourceRoot = path.join(root, 'src', 'main', 'java')
  projectCounter += 1
  const classes = path.join(base, 'classes' + String(projectCounter))
  await mkdir(classes, { recursive: true })
  const files = []
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.name.endsWith('.java')) files.push(full)
    }
  }
  await walk(sourceRoot)
  const javac = process.env.JAVA_HOME === undefined
    ? 'C:/Program Files/Java/jdk-25/bin/javac.exe'
    : path.join(process.env.JAVA_HOME, 'bin', 'javac.exe')
  await run(existsSync(javac) ? javac : 'javac', ['-d', classes, ...files], { windowsHide: true })
  const entries = []
  async function pack(directory, prefix) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      const name = prefix === '' ? entry.name : prefix + '/' + entry.name
      if (entry.isDirectory()) await pack(full, name)
      else if (entry.name.endsWith('.class')) {
        const data = await readFile(full)
        if (mangle) for (let i = 0; i < data.length; i += 1) if (data[i] === 0x24) data[i] = 0x2d
        entries.push({ name, data })
      }
    }
  }
  await pack(classes, '')
  await zipper.writeZip(jarPath, entries)
  return jarPath
}

const METER = [
  'package demo',
  '',
  '@JvmInline value class Meter(val value: Int)',
  '',
  '@JvmInline value class Tag(val text: String)',
  '',
  'class Api {',
  '    fun take(m: Meter) {}',
  '}',
  '',
].join('\n')

const TYPES = await surface({ 'src/main/kotlin/demo/Api.kt': METER })
const VALUE_CLASSES = apisurface.valueClassUnderlyings(TYPES)

function differ(left, right) {
  return apisurface.typesDiffer(left, right, VALUE_CLASSES)
}

process.stdout.write('\n[1] a value class is boxed where it is used as another type')

const BOXING = [
  ['Meter', 'int', false, 'a parameter is the underlying type'],
  ['Meter', 'Integer', false, 'a parameter against the boxed spelling'],
  ['Meter?', 'Meter', true, 'nullable is the wrapper, not the underlying type'],
  ['Meter?', 'int', true, 'nullable against the primitive'],
  ['Meter?', 'Meter?', false, 'the same wrapper twice'],
  ['Box<Meter>', 'Box<Meter>', false, 'a generic argument on both sides'],
  ['Box<Meter>', 'Box<Int>', true, 'a generic argument is boxed: Meter is not Int'],
  ['Box<Int>', 'Box<Integer>', false, 'the ordinary boxed primitive still matches'],
  ['List<Meter>', 'List<Meter>', false, 'a collection element on both sides'],
  ['List<Meter>', 'List<Int>', true, 'a collection element is boxed: Meter is not Int'],
  ['List<Meter?>', 'List<Meter>', false, 'inside a boxed position the nullability is already a wrapper'],
  ['Array<Meter>', 'Meter[]', false, 'an array of the wrapper, written the Java way'],
  ['Array<Meter>', 'Array<Int>', true, 'an array element is boxed: Meter is not Int'],
  ['Map<String, Meter>', 'Map<String, Int>', true, 'a nested argument is boxed too'],
]

for (const [left, right, expected, why] of BOXING) {
  await check(`${left} against ${right} — ${why}`, () => {
    assert(differ(left, right) === expected, `${left} vs ${right} read as ${differ(left, right)}`)
  })
}

process.stdout.write('\n[2] a Kotlin source against its own jar')

const KOTLIN_API = [
  'package demo',
  '',
  '@JvmInline value class Meter(val value: Int)',
  '',
  'class Box<T>(val item: T)',
  '',
  'class Api {',
  '    fun take(m: Meter) {}',
  '    fun box(b: Box<Meter>) {}',
  '    fun list(l: List<Meter>) {}',
  '    fun ret(): Meter = Meter(1)',
  '    val prop: Meter = Meter(1)',
  '}',
  '',
].join('\n')

const JAVA_API = {
  'demo/Meter.java': 'package demo;\n\npublic class Meter {}\n',
  'demo/Box.java': 'package demo;\n\npublic class Box<T> {}\n',
  'demo/Api.java': [
    'package demo;',
    '',
    'import java.util.List;',
    '',
    'public class Api {',
    '  public void take(int m) { }',
    '  public void box(Box<Meter> b) { }',
    '  public void list(List<Meter> l) { }',
    '  public int ret() { return 0; }',
    '  public int getProp() { return 0; }',
    '}',
    '',
  ].join('\n'),
}

await check('a value class in every position reports nothing against its own jar', async () => {
  const older = await project(Object.fromEntries(Object.entries(JAVA_API).map(([name, text]) => ['src/main/java/' + name, text])))
  const jar = await buildJar(older, path.join(older, 'demo.jar'))
  const current = await project({ 'src/main/kotlin/demo/Api.kt': KOTLIN_API })
  const result = await compat(jar, current)
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

await check('a boxed generic argument keeps the class name in the signature', async () => {
  const jar = await project({ 'src/main/java/demo/Meter.java': 'package demo;\n\npublic class Meter {}\n' })
  await buildJar(jar, path.join(jar, 'demo.jar'))
  const current = await project({
    'src/main/kotlin/demo/Api.kt': 'package demo\n\n@JvmInline value class Meter(val value: Int)\n\nclass Box<T>(val item: T)\n\nclass Api {\n    fun box(b: Box<Meter>) {}\n}\n',
  })
  const older = await project({
    'src/main/java/demo/Box.java': 'package demo;\n\npublic class Box<T> {}\n',
    'src/main/java/demo/Api.java': 'package demo;\n\npublic class Api {\n  public void box(Box<Integer> b) { }\n}\n',
  })
  const oldJar = await buildJar(older, path.join(older, 'box.jar'))
  const result = await compat(oldJar, current)
  assert(result.breaking === 1, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

process.stdout.write('\n[3] the compiler renames a function that takes a value class')

await check('a name that differs only by the value-class suffix is the same member', async () => {
  const older = await project({
    'src/main/java/demo/Meter.java': 'package demo;\n\npublic class Meter {}\n',
    'src/main/java/demo/Api.java': 'package demo;\n\npublic class Api {\n  public void take$abc1234(int m) { }\n}\n',
  })
  const jar = await buildJar(older, path.join(older, 'mangled.jar'), true)
  const current = await project({ 'src/main/kotlin/demo/Api.kt': METER })
  const result = await compat(jar, current)
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

await check('a mangled getter is the property it came from', async () => {
  const older = await project({
    'src/main/java/demo/Api.java': 'package demo;\n\npublic class Api {\n  public int getProp$abc1234() { return 0; }\n}\n',
  })
  const jar = await buildJar(older, path.join(older, 'getter.jar'), true)
  const current = await project({
    'src/main/kotlin/demo/Api.kt': 'package demo\n\n@JvmInline value class Meter(val value: Int)\n\nclass Api {\n    val prop: Meter = Meter(1)\n}\n',
  })
  const result = await compat(jar, current)
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

await check('a name that differs by more than the suffix is still a removal', async () => {
  const older = await project({
    'src/main/java/demo/Api.java': 'package demo;\n\npublic class Api {\n  public void other$abc1234(int m) { }\n}\n',
  })
  const jar = await buildJar(older, path.join(older, 'other.jar'), true)
  const current = await project({ 'src/main/kotlin/demo/Api.kt': METER })
  const result = await compat(jar, current)
  assert(result.breaking === 1, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
  assert(result.rows.some((row) => String(row[1] ?? '').startsWith('method:other-')), 'the mangled name is not reported: ' + JSON.stringify(result.rows))
})

process.stdout.write('\n[4] two value-class overloads of one name')

await check('two value classes over one underlying type are not guessed at', async () => {
  const older = await project({
    'src/main/java/demo/Api.java': [
      'package demo;',
      '',
      'public class Api {',
      '  public void take$aaa1111(int m) { }',
      '  public void take$bbb2222(int s) { }',
      '}',
      '',
    ].join('\n'),
  })
  const jar = await buildJar(older, path.join(older, 'overloads.jar'), true)
  const current = await project({
    'src/main/kotlin/demo/Api.kt': [
      'package demo',
      '',
      '@JvmInline value class Meter(val value: Int)',
      '',
      '@JvmInline value class Size(val value: Int)',
      '',
      'class Api {',
      '    fun take(m: Meter) {}',
      '    fun take(s: Size) {}',
      '}',
      '',
    ].join('\n'),
  })
  const result = await compat(jar, current)
  assert(result.breaking === 2, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

await check('a plain overload and a mangled one are each matched to their own', async () => {
  const older = await project({
    'src/main/java/demo/Api.java': [
      'package demo;',
      '',
      'public class Api {',
      '  public void take(int m) { }',
      '  public void take$abc1234(String t) { }',
      '}',
      '',
    ].join('\n'),
  })
  const jar = await buildJar(older, path.join(older, 'mixed.jar'), true)
  const current = await project({
    'src/main/kotlin/demo/Api.kt': [
      'package demo',
      '',
      '@JvmInline value class Tag(val text: String)',
      '',
      'class Api {',
      '    fun take(x: Int) {}',
      '    fun take(t: Tag) {}',
      '}',
      '',
    ].join('\n'),
  })
  const result = await compat(jar, current)
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1