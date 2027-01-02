/**
 * v1.13.0 — the two spellings of one array descriptor.
 *
 * A Kotlin `ByteArray` and a Java `byte[]` are the same `[B`; `Array<String>` is
 * `String[]`; `Array<Int>` is `Integer[]` but `IntArray` is `int[]`, which is a
 * different descriptor and must stay reported when it changes. Until 1.13.0 the
 * reader compared the written spellings, so every one of those equivalences read as
 * a breaking change and a major bump.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v1130-'))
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

const javaHolder = (body) => ({ 'src/main/java/demo/Holder.java': lines('package demo;', '', 'public class Holder {', body, '}') })
const kotlinHolder = (body) => ({ 'src/main/kotlin/demo/Holder.kt': lines('package demo', '', 'class Holder {', body, '}') })
const equivalent = (name, older, current) => check(name, async () => {
  const result = await compat(older, current)
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.bump === 'patch', 'bump is ' + String(result.bump))
})

// ---------------------------------------------------------------------------
// 1. the parse keeps what was written
// ---------------------------------------------------------------------------

await check('a Java array keeps its brackets', async () => {
  const types = await surfaceOf(javaHolder('    public byte[] blob() { return null; }'))
  assert(memberOf(types, 'demo.Holder', 'blob').type === 'byte[]', 'type is ' + memberOf(types, 'demo.Holder', 'blob').type)
})

await check('a Kotlin primitive array keeps its name', async () => {
  const types = await surfaceOf(kotlinHolder('    fun blob(): ByteArray = TODO()'))
  assert(memberOf(types, 'demo.Holder', 'blob').type === 'ByteArray', 'type is ' + memberOf(types, 'demo.Holder', 'blob').type)
})

await check('a Kotlin generic array keeps its argument', async () => {
  const types = await surfaceOf(kotlinHolder('    fun names(): Array<String> = TODO()'))
  assert(memberOf(types, 'demo.Holder', 'names').type === 'Array<String>', 'type is ' + memberOf(types, 'demo.Holder', 'names').type)
})

await check('a Kotlin vararg is read as an array', async () => {
  const types = await surfaceOf(kotlinHolder('    fun take(vararg rows: String) {}'))
  assert(memberOf(types, 'demo.Holder', 'take').params.join(',') === 'String[]', 'params are ' + memberOf(types, 'demo.Holder', 'take').params.join(','))
})

await check('a Java varargs is read as an array', async () => {
  const types = await surfaceOf(javaHolder('    public void take(String... rows) {}'))
  assert(memberOf(types, 'demo.Holder', 'take').params.join(',') === 'String[]', 'params are ' + memberOf(types, 'demo.Holder', 'take').params.join(','))
})

// ---------------------------------------------------------------------------
// 2. the comparison folds both spellings onto one shape
// ---------------------------------------------------------------------------

await check('a primitive array folds onto Array<primitive>', async () => {
  assert(apisurface.comparableType('ByteArray') === apisurface.comparableType('byte[]'), 'ByteArray is ' + apisurface.comparableType('ByteArray'))
  assert(apisurface.comparableType('ByteArray') === 'Array<byte>', 'ByteArray is ' + apisurface.comparableType('ByteArray'))
  assert(apisurface.comparableType('IntArray') === apisurface.comparableType('int[]'), 'IntArray is ' + apisurface.comparableType('IntArray'))
})

await check('a boxed array folds onto the boxed element', async () => {
  assert(apisurface.comparableType('Array<Int>') === apisurface.comparableType('Integer[]'), 'Array<Int> is ' + apisurface.comparableType('Array<Int>') + ' / Integer[] is ' + apisurface.comparableType('Integer[]'))
  assert(apisurface.comparableType('Array<Int>') === 'Array<Int>', 'Array<Int> is ' + apisurface.comparableType('Array<Int>'))
})

await check('a primitive array and its boxed counterpart stay different', async () => {
  assert(apisurface.comparableType('IntArray') !== apisurface.comparableType('Array<Int>'), 'both folded onto ' + apisurface.comparableType('IntArray'))
})

await check('a generic array folds onto a plain array spelling', async () => {
  assert(apisurface.comparableType('Array<String>') === apisurface.comparableType('String[]'), 'Array<String> is ' + apisurface.comparableType('Array<String>'))
})

await check('nested arrays fold all the way down', async () => {
  assert(apisurface.comparableType('Array<Array<Double>>') === apisurface.comparableType('Double[][]'), 'Array<Array<Double>> is ' + apisurface.comparableType('Array<Array<Double>>'))
  assert(apisurface.comparableType('Array<IntArray>') === apisurface.comparableType('int[][]'), 'Array<IntArray> is ' + apisurface.comparableType('Array<IntArray>'))
})

await check('an array inside a generic argument folds too', async () => {
  assert(apisurface.comparableType('List<ByteArray>') === apisurface.comparableType('List<byte[]>'), 'List<ByteArray> is ' + apisurface.comparableType('List<ByteArray>'))
})

await check('a star projection stays unknown and a variance marker is dropped', async () => {
  assert(apisurface.comparableType('Array<*>') === 'Array<?>', 'Array<*> is ' + apisurface.comparableType('Array<*>'))
  assert(apisurface.comparableType('Array<out Foo>') === 'Array<Foo>', 'Array<out Foo> is ' + apisurface.comparableType('Array<out Foo>'))
})

await check('a raw Array still accepts any parameterisation', async () => {
  assert(apisurface.comparableType('Array') === 'Array', 'Array is ' + apisurface.comparableType('Array'))
  assert(!apisurface.typesDiffer('Array', 'Array<String>'), 'a raw Array was reported as changed')
})

// ---------------------------------------------------------------------------
// 3. what a caller sees
// ---------------------------------------------------------------------------

await equivalent('a ByteArray return is not a change from byte[]', javaHolder('    public byte[] blob() { return null; }'), kotlinHolder('    fun blob(): ByteArray = TODO()'))
await equivalent('an IntArray return is not a change from int[]', javaHolder('    public int[] ints() { return null; }'), kotlinHolder('    fun ints(): IntArray = TODO()'))
await equivalent('an Array<String> is not a change from String[]', javaHolder('    public String[] names() { return null; }'), kotlinHolder('    fun names(): Array<String> = TODO()'))
await equivalent('an Array<Int> is not a change from Integer[]', javaHolder('    public Integer[] boxes() { return null; }'), kotlinHolder('    fun boxes(): Array<Int> = TODO()'))
await equivalent('a byte[] parameter is not a change from ByteArray', javaHolder('    public void put(byte[] values) {}'), kotlinHolder('    fun put(values: ByteArray) {}'))
await equivalent('a Java varargs is not a change from a Kotlin vararg', javaHolder('    public void take(String... rows) {}'), kotlinHolder('    fun take(vararg rows: String) {}'))
await equivalent('a nested array is not a change from the same shape', javaHolder('    public int[][] grid() { return null; }'), kotlinHolder('    fun grid(): Array<IntArray> = TODO()'))

await check('a primitive array is not equivalent to its boxed counterpart', async () => {
  const result = await compat(javaHolder('    public Integer[] ints() { return null; }'), kotlinHolder('    fun ints(): IntArray = TODO()'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
})

await check('a changed element type still breaks', async () => {
  const result = await compat(kotlinHolder('    fun data(): ByteArray = TODO()'), kotlinHolder('    fun data(): IntArray = TODO()'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  const row = result.rows.join(' ')
  assert(row.includes('ByteArray') && row.includes('IntArray'), 'the row does not name both types: ' + row)
})

await check('an array that is not an array at all still breaks', async () => {
  const result = await compat(javaHolder('    public String blob() { return null; }'), kotlinHolder('    fun blob(): ByteArray = TODO()'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

await check('a removed member behind an array type is still reported', async () => {
  const result = await compat(kotlinHolder('    fun gone(): ByteArray = TODO()'), kotlinHolder(''))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.rows.join(' ').includes('removed'), 'the row does not say removed: ' + result.rows.join(' | '))
})

// ---------------------------------------------------------------------------
// 4. the contract states the new rule
// ---------------------------------------------------------------------------

await check('the boundary mentions the array shape', async () => {
  const { FORWARD_DESCRIPTION } = await load('forward/index.js')
  const description = String(FORWARD_DESCRIPTION)
  assert(description.includes('array') || description.includes('Array'), 'the boundary does not mention arrays: ' + description.slice(0, 200))
})

await check('the api-compat notes state the array rule', async () => {
  const result = await compat(javaHolder('    public byte[] blob() { return null; }'), kotlinHolder('    fun blob(): ByteArray = TODO()'))
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('array') || notes.includes('Array'), 'notes are ' + notes)
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exit(1)
