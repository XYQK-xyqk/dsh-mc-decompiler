/**
 * v2.1.0 — a Kotlin variance and a Java bound are the same argument.
 *
 * 1. `canonicalType` folds every spelling of a projection onto the bound the
 *    compiler writes into a `Signature`: a Kotlin `out Foo` and a Java
 *    `? extends Foo` are one string, and `?` is kept only for the spellings
 *    that carry no bound at all.
 * 2. `extractApi` reads the same strings out of Kotlin source, and
 *    `extractJarSurface` reads them back out of a `+`/`-` wildcard in a class
 *    file, so a Kotlin source tree and a published jar can be compared.
 * 3. `typesDiffer` reports a flipped direction or a dropped projection, and
 *    keeps quiet when the two sides mean the same descriptor.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v210-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const forwardSchema = await load('forward/schema.js')
const forwardRun = await load('forward/run.js')
const apisurface = await load('forward/engineering/apisurface.js')
const forward = await load('forward/index.js')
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

async function compat(older, current) {
  const report = await forwardRun.runForward(forwardArgs({ mode: 'api-compat', root: current, compareTarget: older }))
  const rows = report.data?.tables?.find((table) => table.title === 'Breaking changes')?.rows ?? []
  return { report, rows, breaking: Number(report.data?.breaking ?? 0) }
}

async function nextVersion(older, current) {
  const report = await forwardRun.runForward(forwardArgs({ mode: 'semver', root: current, compareTarget: older }))
  return report.data?.next
}

/** Compile the Java sources of a project and pack the classes into a jar. */
async function buildJar(root, jarPath) {
  const sourceRoot = path.join(root, 'src', 'main', 'java')
  const classes = path.join(base, 'classes' + String(projectCounter += 1))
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
      else if (entry.name.endsWith('.class')) entries.push({ name, data: await readFile(full) })
    }
  }
  await pack(classes, '')
  await zipper.writeZip(jarPath, entries)
  return jarPath
}

const kotlinApi = (member) => ({
  'src/main/kotlin/demo/Api.kt': 'package demo\n\nclass Foo\n\nclass Api {\n' + member + '\n}\n',
})

process.stdout.write('\n[1] spellings fold onto the bound the compiler writes')

const SPELLINGS = [
  ['List<Foo>', 'List<Foo>'],
  ['List<out Foo>', 'List<? extends Foo>'],
  ['List<in Foo>', 'List<? super Foo>'],
  ['List<*>', 'List<?>'],
  ['List<out Any?>', 'List<?>'],
  ['List<in Nothing>', 'List<?>'],
  ['List<out T>', 'List<?>'],
  ['List<out List<Foo>>', 'List<? extends List<Foo>>'],
  ['List<? extends Foo>', 'List<? extends Foo>'],
  ['List<? super Foo>', 'List<? super Foo>'],
  ['List<?>', 'List<?>'],
  ['List<? extends Object>', 'List<?>'],
  ['Map<String,out List<Foo>>', 'Map<String,? extends List<Foo>>'],
  ['Array<out Foo>', 'Array<Foo>'],
  ['Foo[]', 'Array<Foo>'],
  ['List<out Foo?>', 'List<? extends Foo>'],
]

for (const [spelling, expected] of SPELLINGS) {
  await check('canonicalType: ' + spelling + ' -> ' + expected, async () => {
    const actual = apisurface.canonicalType(spelling, true)
    assert(actual === expected, 'got ' + JSON.stringify(actual))
  })
}

await check('a projected type parameter carries no bound to compare', async () => {
  assert(apisurface.canonicalType('List<out T>', true) === 'List<?>', 'a type parameter projection stopped being unknown')
  assert(apisurface.canonicalType('List<in T>', true) === 'List<?>', 'a contravariant type parameter projection is not unknown')
})

process.stdout.write('\n[2] Kotlin source and a jar read the same argument')

await check('extractApi keeps the variance as the bound it compiles to', async () => {
  const types = apisurface.extractApi([{
    relative: 'demo/Api.kt',
    absolute: 'demo/Api.kt',
    text: [
      'package demo',
      '',
      'class Api {',
      '    fun covariant(): List<out Foo> = emptyList()',
      '    fun contravariant(): List<in Foo> = emptyList()',
      '    fun star(): List<*> = emptyList()',
      '    fun take(input: List<out Foo>) {}',
      '}',
      '',
    ].join('\n'),
  }])
  const api = types.find((entry) => entry.name === 'Api')
  assert(api !== undefined, 'Api was not read')
  const byName = new Map((api.members ?? []).map((member) => [member.name, member]))
  assert(byName.get('covariant')?.type === 'List<? extends Foo>', 'covariant is ' + JSON.stringify(byName.get('covariant')?.type))
  assert(byName.get('contravariant')?.type === 'List<? super Foo>', 'contravariant is ' + JSON.stringify(byName.get('contravariant')?.type))
  assert(byName.get('star')?.type === 'List<?>', 'star is ' + JSON.stringify(byName.get('star')?.type))
  assert((byName.get('take')?.params ?? [])[0] === 'List<? extends Foo>', 'the parameter is ' + JSON.stringify((byName.get('take')?.params ?? [])[0]))
})

const JAVA_JAR = (member) => ({
  'src/main/java/demo/Foo.java': 'package demo;\n\npublic class Foo {\n}\n',
  'src/main/java/demo/Api.java': 'package demo;\n\nimport java.util.List;\n\npublic class Api {\n' + member + '\n}\n',
})

await check('extractJarSurface turns a + wildcard back into the bound', async () => {
  const root = await project(JAVA_JAR('    public List<? extends Foo> covariant() { return null; }'))
  const jar = await buildJar(root, path.join(base, 'bounds.jar'))
  const types = await apisurface.extractJarSurface(jar)
  const api = types.find((entry) => entry.name === 'Api')
  const member = (api?.members ?? []).find((entry) => entry.name === 'covariant')
  assert(member?.type === 'List<? extends Foo>', 'the jar reads ' + JSON.stringify(member?.type))
})

await check('a Kotlin `out` matches the same jar member as `? extends`', async () => {
  const jarRoot = await project(JAVA_JAR('    public List<? extends Foo> covariant() { return null; }'))
  const jar = await buildJar(jarRoot, path.join(base, 'out.jar'))
  const source = await project(kotlinApi('    fun covariant(): List<out Foo> = emptyList()'))
  const { breaking, rows } = await compat(jar, source)
  assert(breaking === 0, 'reported ' + String(breaking) + ' breaking: ' + JSON.stringify(rows))
})

await check('a Kotlin `in` against a `? extends` jar member is breaking', async () => {
  const jarRoot = await project(JAVA_JAR('    public List<? extends Foo> covariant() { return null; }'))
  const jar = await buildJar(jarRoot, path.join(base, 'flip.jar'))
  const source = await project(kotlinApi('    fun covariant(): List<in Foo> = emptyList()'))
  const { breaking, rows } = await compat(jar, source)
  assert(breaking === 1, 'reported ' + String(breaking) + ' breaking: ' + JSON.stringify(rows))
})

await check('a plain argument against a projection is not reported', async () => {
  // A Kotlin `List<Foo>` parameter reaches the JVM as `List<? extends Foo>`, so
  // one side saying nothing about a direction is not evidence of a change.
  const older = await project(kotlinApi('    fun covariant(): List<out Foo> = emptyList()'))
  const current = await project(kotlinApi('    fun covariant(): List<Foo> = emptyList()'))
  const { breaking, rows } = await compat(older, current)
  assert(breaking === 0, 'reported ' + String(breaking) + ' breaking: ' + JSON.stringify(rows))
})

await check('a star projection vs an unbounded wildcard is not a change', async () => {
  const older = await project(kotlinApi('    fun anything(): List<*> = emptyList()'))
  const current = await project(kotlinApi('    fun anything(): List<?> = emptyList()'))
  const { breaking } = await compat(older, current)
  assert(breaking === 0, 'reported ' + String(breaking) + ' breaking')
})

await check('a flipped projection asks for a major version', async () => {
  const older = await project(kotlinApi('    fun covariant(): List<out Foo> = emptyList()'))
  const current = await project(kotlinApi('    fun covariant(): List<in Foo> = emptyList()'))
  assert(await nextVersion(older, current) === '2.0.0', 'semver did not ask for a major bump')
})

process.stdout.write('\n[3] typesDiffer matrix')

const MATRIX = [
  ['out vs extends', 'List<out Foo>', 'List<? extends Foo>', false],
  ['in vs super', 'List<in Foo>', 'List<? super Foo>', false],
  ['star vs ?', 'List<*>', 'List<?>', false],
  ['out Any? vs ?', 'List<out Any?>', 'List<?>', false],
  ['in Nothing vs ?', 'List<in Nothing>', 'List<?>', false],
  ['out T vs ?', 'List<out T>', 'List<?>', false],
  ['nested out vs extends', 'Map<String,out List<Foo>>', 'Map<String,? extends List<Foo>>', false],
  ['array out vs Foo[]', 'Array<out Foo>', 'Foo[]', false],
  ['array extends vs Array<Foo>', 'Array<? extends Foo>', 'Array<Foo>', false],
  ['array out vs Array<Bar>', 'Array<out Foo>', 'Array<Bar>', true],
  ['deep super nesting', 'Map<String,List<? super Foo>>', 'Map<String,List<? super Foo>>', false],
  ['plain vs ?', 'List<Foo>', 'List<?>', false],
  ['extends Foo vs super Foo', 'List<? extends Foo>', 'List<? super Foo>', true],
  ['extends Foo vs extends Bar', 'List<? extends Foo>', 'List<? extends Bar>', true],
  ['out Foo vs in Foo', 'List<out Foo>', 'List<in Foo>', true],
  ['plain vs extends Foo', 'List<Foo>', 'List<? extends Foo>', false],
  ['nullable argument', 'List<out Foo?>', 'List<? extends Foo>', false],
]

for (const [label, left, right, expected] of MATRIX) {
  await check(label + ': ' + left + (expected ? ' != ' : ' == ') + right, async () => {
    const actual = apisurface.typesDiffer(left, right)
    assert(actual === expected, 'typesDiffer returned ' + String(actual))
    const mirrored = apisurface.typesDiffer(right, left)
    assert(mirrored === expected, 'the mirrored comparison returned ' + String(mirrored))
  })
}

process.stdout.write('\n[4] contract')

await check('the api-compat notes name the bound a variance compiles to', async () => {
  const older = await project(kotlinApi('    fun covariant(): List<out Foo> = emptyList()'))
  const current = await project(kotlinApi('    fun covariant(): List<in Foo> = emptyList()'))
  const report = await forwardRun.runForward(forwardArgs({ mode: 'api-compat', root: current, compareTarget: older }))
  const text = (report.notes ?? []).join('\n')
  assert(text.includes('List<out Foo>') && text.includes('? extends Foo'), 'the notes do not explain the projection')
  assert(text.includes('direction'), 'the notes do not mention the direction')
})

await check('the forward contract still advertises api-compat', async () => {
  const description = String(forward.FORWARD_DESCRIPTION)
  assert(description.includes('api-compat'), 'the description lost api-compat')
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1