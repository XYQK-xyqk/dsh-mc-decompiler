/**
 * v1.15.0 — nullability, and the parentheses that carry it.
 *
 * Kotlin's `String?` and `String` are one JVM type, and a Java platform type is
 * neither: for a reader that compares descriptors they are the same thing, so the
 * mark is dropped as soon as a type is read. That has been true since 1.8.0 and it
 * is pinned here so it stays true — a nullable parameter, a nullable return type, a
 * nullable argument inside a generic, a nullable receiver, and a typealias whose
 * body carries the mark all read without it.
 *
 * The one place the mark survived was a nullable *function* type, because Kotlin
 * has to wrap one in parentheses to attach it: `((String) -> Unit)?`. Stripping the
 * mark left `((String) -> Unit)`, which is a different string from
 * `(String) -> Unit` — so the same signature had two spellings and read as a
 * removal. A type wrapped in parentheses is now unwrapped, however many layers deep.
 *
 * What this reader cannot do is report a change that is *only* a nullability
 * change. That is stated in the boundary and in the api-compat notes rather than
 * guessed at: the descriptor does not carry the mark, and a Kotlin-only narrowing
 * is invisible from here.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v1150-'))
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
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.bump === 'patch', 'bump is ' + String(result.bump))
})

const kotlin = (body) => ({
  'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api {', body, '}', ''),
})

const java = (body) => ({
  'src/main/java/demo/Api.java': lines('package demo;', '', 'public class Api {', body, '}', ''),
})

// ---------------------------------------------------------------------------
// 1. the mark is dropped when a type is read
// ---------------------------------------------------------------------------

await check('a nullable parameter is read without the mark', async () => {
  const types = await surfaceOf(kotlin('    fun take(v: String?) { }'))
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === 'String', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('a nullable return type is read without the mark', async () => {
  const types = await surfaceOf(kotlin('    fun make(): String? = null'))
  assert(memberOf(types, 'demo.Api', 'make').type === 'String', 'type is ' + memberOf(types, 'demo.Api', 'make').type)
})

await check('a nullable property is read without the mark', async () => {
  const types = await surfaceOf(kotlin('    var name: String? = null'))
  assert(memberOf(types, 'demo.Api', 'getName').type === 'String', 'type is ' + memberOf(types, 'demo.Api', 'getName').type)
})

await check('a nullable argument keeps the rest of the type', async () => {
  const types = await surfaceOf(kotlin('    fun take(v: List<String?>) { }'))
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === 'List<String>', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('a nullable argument nested two levels is dropped', async () => {
  const types = await surfaceOf(kotlin('    fun take(v: Map<String, List<String?>>) { }'))
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === 'Map<String,List<String>>', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('a nullable list of a nullable list is dropped twice', async () => {
  const types = await surfaceOf(kotlin('    fun take(v: List<List<String>?>) { }'))
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === 'List<List<String>>', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('a nullable array element is dropped', async () => {
  const types = await surfaceOf(kotlin('    fun take(v: Array<String?>) { }'))
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === 'Array<String>', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('a nullable receiver is read without the mark', async () => {
  const types = await surfaceOf(kotlin('    fun String?.shout(): Int = 0'))
  assert(memberOf(types, 'demo.Api', 'shout').params.join(',') === 'String', 'params are ' + memberOf(types, 'demo.Api', 'shout').params.join(','))
})

await check('a nullable body in a typealias is dropped', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Types.kt': lines('package demo', '', 'typealias MaybeName = String?', ''),
    'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api {', '    fun take(v: MaybeName) { }', '}', ''),
  })
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === 'String', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('a nullable type parameter keeps its name', async () => {
  const types = await surfaceOf(kotlin('    fun <T> id(v: T?): T? { return v }'))
  const member = memberOf(types, 'demo.Api', 'id')
  assert(member.params.join(',') === 'T', 'params are ' + member.params.join(','))
  assert(member.type === '', 'a declared type parameter as a return type should stay unknown, got ' + member.type)
})

// ---------------------------------------------------------------------------
// 2. a type wrapped in parentheses is the same type
// ---------------------------------------------------------------------------

await check('a parenthesised function type is unwrapped', async () => {
  const types = await surfaceOf(kotlin('    fun take(v: ((String) -> Unit)) { }'))
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === '(String) -> Unit', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('a nullable function type loses both the mark and the wrapper', async () => {
  const types = await surfaceOf(kotlin('    fun take(v: ((String) -> Unit)?) { }'))
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === '(String) -> Unit', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('four layers of parentheses are unwrapped', async () => {
  const types = await surfaceOf(kotlin('    fun take(v: ((((String) -> Unit)))) { }'))
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === '(String) -> Unit', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('a wrapped function type inside a generic is unwrapped', async () => {
  const types = await surfaceOf(kotlin('    fun take(v: List<((String) -> Unit)?>) { }'))
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === 'List<(String) -> Unit>', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('a wrapped function type inside an array is unwrapped', async () => {
  const types = await surfaceOf(kotlin('    fun take(v: Array<((String) -> Unit)?>) { }'))
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === 'Array<(String) -> Unit>', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('a nullable wrapped return type is unwrapped', async () => {
  const types = await surfaceOf(kotlin('    fun make(): ((String) -> Unit)? = null'))
  assert(memberOf(types, 'demo.Api', 'make').type === '(String) -> Unit', 'type is ' + memberOf(types, 'demo.Api', 'make').type)
})

await check('a wrapped property type is unwrapped', async () => {
  const types = await surfaceOf(kotlin('    var handler: ((String) -> Unit)? = null'))
  assert(memberOf(types, 'demo.Api', 'getHandler').type === '(String) -> Unit', 'type is ' + memberOf(types, 'demo.Api', 'getHandler').type)
})

await check('empty parentheses stay Unit rather than becoming empty', async () => {
  const types = await surfaceOf(kotlin('    fun take(v: (), other: String) { }'))
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === '(),String', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

// ---------------------------------------------------------------------------
// 3. the consumers agree, and still report a real change
// ---------------------------------------------------------------------------

await equivalent('a nullable parameter equals a non-null one', kotlin('    fun take(v: String) { }'), kotlin('    fun take(v: String?) { }'))
await equivalent('a non-null parameter equals a nullable one', kotlin('    fun take(v: String?) { }'), kotlin('    fun take(v: String) { }'))
await equivalent('a Java parameter equals a Kotlin nullable one', java('    public void take(String v) { }'), kotlin('    fun take(v: String?) { }'))
await equivalent('Java @Nullable equals a Kotlin nullable', java('    public void take(@javax.annotation.Nullable String v) { }'), kotlin('    fun take(v: String?) { }'))
await equivalent('a nullable generic argument equals a non-null one', kotlin('    fun take(v: List<String>) { }'), kotlin('    fun take(v: List<String?>) { }'))
await equivalent('a Java generic argument equals a Kotlin nullable one', java('    public void take(java.util.List<String> v) { }'), kotlin('    fun take(v: List<String?>) { }'))
await equivalent('a nullable property equals a non-null one', kotlin('    var name: String = ""'), kotlin('    var name: String? = null'))
await equivalent('a nullable function type equals a plain one', kotlin('    fun take(v: (String) -> Unit) { }'), kotlin('    fun take(v: ((String) -> Unit)?) { }'))
await equivalent('a Kotlin nullable Int equals a Java Integer', kotlin('    fun take(v: Int?) { }'), java('    public void take(Integer v) { }'))

await check('a changed element type in a function type is still reported', async () => {
  const result = await compat(kotlin('    fun take(v: (String) -> Unit) { }'), kotlin('    fun take(v: (Int) -> Unit) { }'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
})

await check('a changed type is still reported', async () => {
  const result = await compat(kotlin('    fun take(v: String) { }'), kotlin('    fun take(v: Int) { }'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
})

await check('a changed generic argument is still reported', async () => {
  const result = await compat(kotlin('    fun take(v: List<String>) { }'), kotlin('    fun take(v: List<Int>) { }'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.rows.join(' ').includes('List<String>'), 'rows are ' + result.rows.join(' | '))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
})

await check('a removed member is still reported', async () => {
  const result = await compat(kotlin('    fun take(v: String?) { }'), kotlin('    fun other(v: String?) { }'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
})

// ---------------------------------------------------------------------------
// 4. the contract says what it does
// ---------------------------------------------------------------------------

await check('the boundary mentions nullability', async () => {
  const text = String(forward.FORWARD_DESCRIPTION)
  assert(text.includes('nullable'), 'the boundary does not mention a nullable mark')
  assert(text.includes('parentheses'), 'the boundary does not mention redundant parentheses')
})

await check('the api-compat notes state the nullability rule', async () => {
  const same = kotlin('    fun take(v: String?) { }')
  const result = await compat(same, same)
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('Nullability'), 'notes do not mention nullability: ' + notes)
})

await check('nullability is not compared through a declared type parameter', async () => {
  const types = await surfaceOf(kotlin('    fun <T> id(v: T?) { }'))
  const member = memberOf(types, 'demo.Api', 'id')
  assert(member.params.join(',') === 'T', 'params are ' + member.params.join(','))
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1
