/**
 * v2.2.0 — a Kotlin property is the accessor, not the field.
 *
 * 1. `extractApi` reads a body property as the member a consumer links
 *    against: `getX()` / `setX(v)`, or `isX()` when the property is called
 *    `isX`. Only `const val` and `@JvmField` leave a field behind, because
 *    those are the two cases where the compiler does.
 * 2. The same property read out of a jar agrees, so a Kotlin source tree
 *    compared against its own jar reports nothing.
 * 3. A top-level property lands on the facade class as a static accessor.
 * 4. The comparator keeps the distinction: a Java field and a Kotlin property
 *    are different link targets, a Java getter and a Kotlin property are the
 *    same one, and `@JvmField` is the way back to a field.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v220-'))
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

/** Every member of a type as `memberKey` sorts it, so `field:` and `method:` stay apart. */
function keysOf(types, fqn) {
  const type = types.find((candidate) => candidate.fqn === fqn)
  if (type === undefined) throw new Error('the type ' + fqn + ' was not read')
  return type.members.map((member) => apisurface.memberKey(member)).sort()
}

function memberOf(types, fqn, name) {
  const type = types.find((candidate) => candidate.fqn === fqn)
  const member = type?.members.find((candidate) => candidate.name === name)
  if (member === undefined) throw new Error('member ' + fqn + '.' + name + ' was not read')
  return member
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
      else if (entry.name.endsWith('.class')) entries.push({ name, data: await readFile(full) })
    }
  }
  await pack(classes, '')
  await zipper.writeZip(jarPath, entries)
  return jarPath
}

const HOLDER = [
  'package demo',
  '',
  'class Holder {',
  '    val id: String = "id"',
  '    var count: Int = 0',
  '    val isOpen: Boolean = false',
  '    var isReady: Boolean = false',
  '    lateinit var name: String',
  '    @get:JvmName("fetchId")',
  '    val remoteId: String = "r"',
  '    @JvmField',
  '    val tag: String = "t"',
  '',
  '    companion object {',
  '        const val MAX = 3',
  '    }',
  '',
  '    private val secret: String = "s"',
  '    internal var cache: Int = 0',
  '}',
  '',
].join('\n')

const HOLDER_KEYS = [
  'field:MAX',
  'field:tag',
  'method:fetchId()',
  'method:getCount()',
  'method:getId()',
  'method:getName()',
  'method:isOpen()',
  'method:isReady()',
  'method:setCount(Int)',
  'method:setName(String)',
  'method:setReady(Boolean)',
]

const JAVA_HOLDER = [
  'package demo;',
  '',
  'public class Holder {',
  '    public String getId() { return "id"; }',
  '    public int getCount() { return 0; }',
  '    public void setCount(int value) { }',
  '    public boolean isOpen() { return false; }',
  '    public boolean isReady() { return false; }',
  '    public void setReady(boolean value) { }',
  '    public String getName() { return ""; }',
  '    public void setName(String value) { }',
  '    public String fetchId() { return "r"; }',
  '    public final String tag = "t";',
  '    public static final int MAX = 3;',
  '}',
  '',
].join('\n')

process.stdout.write('\n[1] a body property is its accessor')

await check('every property becomes the member a consumer links against', async () => {
  const types = await surface({ 'src/main/kotlin/demo/Holder.kt': HOLDER })
  const actual = keysOf(types, 'demo.Holder')
  assert(
    actual.join(' ') === HOLDER_KEYS.join(' '),
    'keys are ' + JSON.stringify(actual),
  )
})

await check('a val is one getter and a var is a getter plus a setter', async () => {
  const types = await surface({ 'src/main/kotlin/demo/Holder.kt': HOLDER })
  const getter = memberOf(types, 'demo.Holder', 'getId')
  assert(getter.kind === 'method', 'the val is not a method')
  assert(getter.params.length === 0, 'the getter takes ' + getter.params.join(','))
  const setter = memberOf(types, 'demo.Holder', 'setCount')
  assert(setter.type === 'void', 'the setter type is ' + setter.type)
  assert(setter.params.join(',') === 'Int', 'the setter params are ' + setter.params.join(','))
})

await check('a Boolean named isX keeps the is-prefix and a plain one gets get', async () => {
  const types = await surface({ 'src/main/kotlin/demo/Holder.kt': HOLDER })
  assert(memberOf(types, 'demo.Holder', 'isOpen').type === 'Boolean', 'isOpen is missing')
  assert(memberOf(types, 'demo.Holder', 'isReady').type === 'Boolean', 'isReady is missing')
  const keys = keysOf(types, 'demo.Holder')
  assert(!keys.some((key) => key.startsWith('method:getIs')), 'an is-prefixed property also got a get-prefixed getter: ' + JSON.stringify(keys))
  assert(memberOf(types, 'demo.Holder', 'setReady').params.join(',') === 'Boolean', 'the is-setter is not setReady')
})

await check('private and internal properties never reach the surface', async () => {
  const types = await surface({ 'src/main/kotlin/demo/Holder.kt': HOLDER })
  const keys = keysOf(types, 'demo.Holder')
  assert(!keys.some((key) => key.includes('ecret') || key.includes('ache')), 'a hidden property leaked: ' + JSON.stringify(keys))
})

await check('@get:JvmName names the getter and nothing else', async () => {
  const types = await surface({ 'src/main/kotlin/demo/Holder.kt': HOLDER })
  assert(memberOf(types, 'demo.Holder', 'fetchId').type === 'String', 'fetchId is missing')
  assert(!keysOf(types, 'demo.Holder').some((key) => key.startsWith('method:getRemoteId')), 'the Kotlin name survived')
})

process.stdout.write('\n[2] the compiled jar agrees')

await check('a Kotlin class compared against its own jar reports nothing', async () => {
  const kotlinRoot = await project({ 'src/main/kotlin/demo/Holder.kt': HOLDER })
  const javaRoot = await project({ 'src/main/java/demo/Holder.java': JAVA_HOLDER })
  const jarPath = await buildJar(javaRoot, path.join(base, 'holder.jar'))
  const result = await compat(jarPath, kotlinRoot)
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

await check('the jar side keeps only the two fields the compiler leaves', async () => {
  const javaRoot = await project({ 'src/main/java/demo/Holder.java': JAVA_HOLDER })
  const jarPath = await buildJar(javaRoot, path.join(base, 'holder-only.jar'))
  const types = await apisurface.extractJarSurface(jarPath)
  const holder = types.find((candidate) => candidate.name === 'Holder' || candidate.fqn === 'demo.Holder')
  assert(holder !== undefined, 'the class was not read out of the jar')
  const fields = holder.members.filter((member) => member.kind === 'field').map((member) => member.name).sort()
  assert(fields.join(',') === 'MAX,tag', 'the jar fields are ' + fields.join(','))
})

process.stdout.write('\n[3] a top-level property lands on the facade')

await check('a top-level val is a static getter on the facade', async () => {
  const types = await surface({ 'src/main/kotlin/demo/Utils.kt': 'package demo\n\nval VERSION = "1.0"\n' })
  const getter = memberOf(types, 'demo.UtilsKt', 'getVERSION')
  assert(getter.modifiers.includes('static'), 'modifiers are ' + getter.modifiers.join(','))
  assert(getter.params.length === 0, 'the facade getter takes ' + getter.params.join(','))
})

await check('a top-level const is still a static final field with its value', async () => {
  const types = await surface({ 'src/main/kotlin/demo/Utils.kt': 'package demo\n\nconst val MAX = 3\n' })
  const field = memberOf(types, 'demo.UtilsKt', 'MAX')
  assert(field.kind === 'field', 'kind is ' + field.kind)
  assert(field.value === '3', 'value is ' + String(field.value))
})

await check('a top-level var is a static getter and a static setter', async () => {
  const types = await surface({ 'src/main/kotlin/demo/Utils.kt': 'package demo\n\nvar counter = 0\n' })
  const setter = memberOf(types, 'demo.UtilsKt', 'setCounter')
  assert(setter.modifiers.includes('static'), 'modifiers are ' + setter.modifiers.join(','))
  assert(setter.params.join(',') === 'Int', 'params are ' + setter.params.join(','))
})

process.stdout.write('\n[4] the comparator keeps the two apart')

await check('a Java field does not match a Kotlin property', async () => {
  const older = await project({ 'src/main/java/demo/Api.java': 'package demo;\n\npublic class Api {\n    public int width;\n}\n' })
  const current = await project({ 'src/main/kotlin/demo/Api.kt': 'package demo\n\nclass Api {\n    val width: Int = 0\n}\n' })
  const result = await compat(older, current)
  assert(result.breaking === 1, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
  assert(result.rows.some((row) => row[1] === 'field:width'), 'the removed field is not reported')
})

await check('a Java getter matches a Kotlin property', async () => {
  const older = await project({ 'src/main/java/demo/Api.java': 'package demo;\n\npublic class Api {\n    public int getWidth() { return 0; }\n}\n' })
  const current = await project({ 'src/main/kotlin/demo/Api.kt': 'package demo\n\nclass Api {\n    val width: Int = 0\n}\n' })
  const result = await compat(older, current)
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

await check('@JvmField is the way back to a field', async () => {
  const older = await project({ 'src/main/java/demo/Api.java': 'package demo;\n\npublic class Api {\n    public final int width = 0;\n}\n' })
  const current = await project({ 'src/main/kotlin/demo/Api.kt': 'package demo\n\nclass Api {\n    @JvmField\n    val width: Int = 0\n}\n' })
  const result = await compat(older, current)
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
})

await check('turning a val into a var adds a setter and breaks nothing', async () => {
  const older = await project({ 'src/main/kotlin/demo/Api.kt': 'package demo\n\nclass Api {\n    val tag: String = "a"\n}\n' })
  const current = await project({ 'src/main/kotlin/demo/Api.kt': 'package demo\n\nclass Api {\n    var tag: String = "a"\n}\n' })
  const result = await compat(older, current)
  assert(result.breaking === 0, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
  const additions = (result.report.data?.tables ?? [])
    .filter((table) => table.title === 'Additions')
    .flatMap((table) => table.rows ?? [])
    .map((row) => String(row[0]))
  assert(additions.some((key) => key.endsWith('method:setTag(String)')), 'the added setter is not reported: ' + JSON.stringify(additions))
})

await check('renaming a getter with @get:JvmName is a removal and an addition', async () => {
  const older = await project({ 'src/main/kotlin/demo/Api.kt': 'package demo\n\nclass Api {\n    val name: String = "n"\n}\n' })
  const current = await project({
    'src/main/kotlin/demo/Api.kt': 'package demo\n\nclass Api {\n    @get:JvmName("title")\n    val name: String = "n"\n}\n',
  })
  const result = await compat(older, current)
  assert(result.breaking === 1, 'breaking is ' + result.breaking + ' — ' + JSON.stringify(result.rows))
  assert(result.rows.some((row) => row[1] === 'method:getName()'), 'the old getter is not reported as removed')
})

await check('a field rewritten as a property asks for a major version', async () => {
  const older = await project({ 'src/main/java/demo/Api.java': 'package demo;\n\npublic class Api {\n    public int width;\n}\n' })
  const current = await project({ 'src/main/kotlin/demo/Api.kt': 'package demo\n\nclass Api {\n    val width: Int = 0\n}\n' })
  assert((await nextVersion(older, current)) === '2.0.0', 'next is ' + String(await nextVersion(older, current)))
})

process.stdout.write('\n[5] the contract mentions the accessor')

await check('the api-compat notes say a property is an accessor', async () => {
  const older = await project({ 'src/main/java/demo/Api.java': 'package demo;\n\npublic class Api {\n    public int width;\n}\n' })
  const current = await project({ 'src/main/kotlin/demo/Api.kt': 'package demo\n\nclass Api {\n    val width: Int = 0\n}\n' })
  const result = await compat(older, current)
  const text = (result.report.notes ?? []).join('\n')
  assert(text.includes('accessor') || text.includes('getter'), 'the notes do not mention the accessor: ' + text.slice(0, 200))
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1