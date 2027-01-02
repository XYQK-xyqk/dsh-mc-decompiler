/**
 * v1.16.0 — star projections, platform types, and a function type that carries one.
 *
 * Kotlin has no platform types of its own: it either writes `Foo<*>` (a star
 * projection, "I do not know or care about this argument") or `Foo<Any?>` (a
 * concrete, nullable argument). A Java caller writes `Foo<?>` or a raw `Foo`. From
 * a descriptor's point of view these are close enough that a reader which reports
 * one against the other is reporting noise, so both read as `?` and `?` accepts
 * any argument. That has been true since 1.11.0 and it is pinned here so a future
 * change to the canonicaliser has to decide about it on purpose.
 *
 * The bug this round is about is unrelated to the semantics and much worse: a
 * function type whose parameter list carried a generic was cut in half.
 * `(List<String>) -> Unit` read as `(List<String>` — the resolver rebuilt
 * `Name<args>` and dropped everything after the closing `>`, which is exactly the
 * `) -> Unit` that makes it a function type. Two signatures that only differed
 * inside the parameter list were therefore both reported removed.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v1160-'))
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

const paramsOf = async (body, name) => {
  const types = await surfaceOf(kotlin(body))
  return memberOf(types, 'demo.Api', name).params.join(',')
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
// 1. what a star projection reads as
// ---------------------------------------------------------------------------

await check('a star projection reads as an unknown argument', async () => {
  assert(await paramsOf('    fun take(v: List<*>) { }', 'take') === 'List<?>', 'params are ' + await paramsOf('    fun take(v: List<*>) { }', 'take'))
})

await check('a projection onto Any? reads as Any', async () => {
  assert(await paramsOf('    fun take(v: List<Any?>) { }', 'take') === 'List<Any>', 'params are ' + await paramsOf('    fun take(v: List<Any?>) { }', 'take'))
})

await check('an out-projection of Any? reads as unknown', async () => {
  assert(await paramsOf('    fun take(v: List<out Any?>) { }', 'take') === 'List<?>', 'params are ' + await paramsOf('    fun take(v: List<out Any?>) { }', 'take'))
})

await check('two star projections keep both slots', async () => {
  assert(await paramsOf('    fun take(v: Map<*, *>) { }', 'take') === 'Map<?,?>', 'params are ' + await paramsOf('    fun take(v: Map<*, *>) { }', 'take'))
})

await check('a mixed map keeps the known key and the unknown value', async () => {
  assert(await paramsOf('    fun take(v: Map<String, *>) { }', 'take') === 'Map<String,?>', 'params are ' + await paramsOf('    fun take(v: Map<String, *>) { }', 'take'))
})

await check('a star array reads as an unknown element type', async () => {
  assert(await paramsOf('    fun take(v: Array<*>) { }', 'take') === 'Array<?>', 'params are ' + await paramsOf('    fun take(v: Array<*>) { }', 'take'))
})

await check('a star projection nested one level is kept', async () => {
  assert(await paramsOf('    fun take(v: List<List<*>>) { }', 'take') === 'List<List<?>>', 'params are ' + await paramsOf('    fun take(v: List<List<*>>) { }', 'take'))
})

await check('a typealias body carrying a star projection reads as unknown', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Types.kt': lines('package demo', '', 'typealias AnyList = List<*>', ''),
    'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api {', '    fun take(v: AnyList) { }', '}', ''),
  })
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === 'List<?>', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('a star projection in a return type and a property reads as unknown', async () => {
  const types = await surfaceOf(kotlin(lines('    fun starReturn(): List<*> = emptyList<Any>()', '    var starProp: List<*> = emptyList<Any>()')))
  assert(memberOf(types, 'demo.Api', 'starReturn').type === 'List<?>', 'return type is ' + memberOf(types, 'demo.Api', 'starReturn').type)
  assert(memberOf(types, 'demo.Api', 'getStarProp').type === 'List<?>', 'property type is ' + memberOf(types, 'demo.Api', 'getStarProp').type)
  assert(memberOf(types, 'demo.Api', 'setStarProp').params.join(',') === 'List<?>', 'setter param is ' + memberOf(types, 'demo.Api', 'setStarProp').params.join(','))
})

// ---------------------------------------------------------------------------
// 2. a function type carrying a generic survives whole
// ---------------------------------------------------------------------------

await check('a generic inside a function-type parameter list is not cut off', async () => {
  assert(await paramsOf('    fun take(v: (List<String>) -> Unit) { }', 'take') === '(List<String>) -> Unit', 'params are ' + await paramsOf('    fun take(v: (List<String>) -> Unit) { }', 'take'))
})

await check('a star projection inside a function type is not cut off', async () => {
  assert(await paramsOf('    fun take(v: (List<*>) -> Unit) { }', 'take') === '(List<?>) -> Unit', 'params are ' + await paramsOf('    fun take(v: (List<*>) -> Unit) { }', 'take'))
})

await check('a map inside a function type is not cut off', async () => {
  assert(await paramsOf('    fun take(v: (Map<String, *>) -> Unit) { }', 'take') === '(Map<String,?>) -> Unit', 'params are ' + await paramsOf('    fun take(v: (Map<String, *>) -> Unit) { }', 'take'))
})

await check('two generic parameters in a function type keep both', async () => {
  assert(await paramsOf('    fun take(v: (List<String>, List<Int>) -> Unit) { }', 'take') === '(List<String>,List<Int>) -> Unit', 'params are ' + await paramsOf('    fun take(v: (List<String>, List<Int>) -> Unit) { }', 'take'))
})

await check('a bare function type is unchanged', async () => {
  assert(await paramsOf('    fun take(v: () -> Unit) { }', 'take') === '() -> Unit', 'params are ' + await paramsOf('    fun take(v: () -> Unit) { }', 'take'))
})

await check('an alias inside a function type is resolved', async () => {
  const types = await surfaceOf({
    'src/main/kotlin/demo/Types.kt': lines('package demo', '', 'typealias RegistryRef<T> = RegistryObject<T>', 'class RegistryObject<T>', ''),
    'src/main/kotlin/demo/Api.kt': lines('package demo', '', 'class Api {', '    fun take(v: (List<RegistryRef<Block>>) -> Unit) { }', '}', 'class Block', ''),
  })
  assert(memberOf(types, 'demo.Api', 'take').params.join(',') === '(List<RegistryObject<Block>>) -> Unit', 'params are ' + memberOf(types, 'demo.Api', 'take').params.join(','))
})

await check('a function type nested in an array keeps its tail', async () => {
  assert(await paramsOf('    fun take(v: Array<(List<String>) -> Unit>) { }', 'take') === 'Array<(List<String>) -> Unit>', 'params are ' + await paramsOf('    fun take(v: Array<(List<String>) -> Unit>) { }', 'take'))
})

// ---------------------------------------------------------------------------
// 3. across the language boundary
// ---------------------------------------------------------------------------

await equivalent('a star projection and Any? are one type', kotlin('    fun take(v: List<*>) { }'), kotlin('    fun take(v: List<Any?>) { }'))
await equivalent('Any? and a star projection are one type, the other way round', kotlin('    fun take(v: List<Any?>) { }'), kotlin('    fun take(v: List<*>) { }'))
await equivalent('a star projection and a Java wildcard are one type', kotlin('    fun take(v: List<*>) { }'), java('    public void take(java.util.List<?> v) { }'))
await equivalent('a star projection and a raw Java list are one type', kotlin('    fun take(v: List<*>) { }'), java('    public void take(java.util.List v) { }'))
await equivalent('two star projections and two Any? arguments agree', kotlin('    fun take(v: Map<*, *>) { }'), kotlin('    fun take(v: Map<Any?, Any?>) { }'))
await equivalent('an out-projection of Any? and a star projection agree', kotlin('    fun take(v: List<out Any?>) { }'), kotlin('    fun take(v: List<*>) { }'))
await equivalent('a star array and a Java object array are one type', kotlin('    fun take(v: Array<*>) { }'), java('    public void take(Object[] v) { }'))
await equivalent('Any? and Java Object are one type inside an argument', kotlin('    fun take(v: List<Any?>) { }'), java('    public void take(java.util.List<Object> v) { }'))
await equivalent('a star projection in a function type and a plain parameter agree', kotlin('    fun take(v: (List<*>) -> Unit) { }'), kotlin('    fun take(v: (List<String>) -> Unit) { }'))

await check('a real change inside a function type is still reported', async () => {
  const result = await compat(kotlin('    fun take(v: (List<String>) -> Unit) { }'), kotlin('    fun take(v: (List<Int>) -> Unit) { }'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
  assert(result.rows.join(' ').includes('(List<String>) -> Unit'), 'rows are ' + result.rows.join(' | '))
})

await check('a change from an unknown argument to a known one is still reported', async () => {
  const result = await compat(kotlin('    fun take(v: List<Any?>) { }'), kotlin('    fun take(v: List<String>) { }'))
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
})

await check('a change from a star projection to a known argument is not reported', async () => {
  // The loose side of `?`: it accepts any argument, so narrowing one is silent.
  const result = await compat(kotlin('    fun take(v: List<*>) { }'), kotlin('    fun take(v: List<String>) { }'))
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

// ---------------------------------------------------------------------------
// 4. the contract says so, and the comparator agrees
// ---------------------------------------------------------------------------

await check('the boundary names the star projection', async () => {
  assert(String(forward.FORWARD_DESCRIPTION).includes('star projection'), 'boundary does not mention a star projection')
})

await check('the api-compat notes name the star projection', async () => {
  const types = await surfaceOf(kotlin('    fun take(v: List<*>) { }'))
  assert(types.length > 0, 'nothing was read')
  const result = await compat(kotlin('    fun take(v: List<*>) { }'), kotlin('    fun take(v: List<*>) { }'))
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('star projection'), 'notes do not mention a star projection: ' + notes)
})

await check('the comparator treats a projection and a concrete argument as one type', async () => {
  assert(apisurface.typesDiffer('List<*>', 'List<Any?>') === false, 'List<*> and List<Any?> differ')
  assert(apisurface.typesDiffer('List<*>', 'List<String>') === false, 'List<*> and List<String> differ')
  assert(apisurface.typesDiffer('List<String>', 'List<Int>') === true, 'List<String> and List<Int> agree')
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1
