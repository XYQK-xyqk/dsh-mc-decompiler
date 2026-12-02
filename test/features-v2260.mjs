/**
 * v2.26.0 — an `internal` declaration reads the same from both sides.
 *
 * Kotlin publishes no `internal` declaration, but the class file cannot say so:
 * the member stays `public` and only its name is changed, `hidden` becoming
 * `hidden$<module>` (`kotlin-stdlib` → `$kotlin_stdlib`). The source reader
 * dropped such a declaration and the jar reader kept it, so an unchanged pair
 * reported a member added on one side. Two rules close it:
 *
 *   1. On a Kotlin class, a member whose name carries `$` is the compiler's name
 *      for something Kotlin does not publish, so it is not a member.
 *   2. `@PublishedApi internal` is the exception the compiler itself makes: it
 *      keeps the plain name because a public `inline` function may call it, so
 *      the source reader publishes it too.
 *
 * A file whose top-level declarations are all internal still compiles to its
 * facade class; with every member dropped there is nothing left to report, and
 * the source reader reports nothing either.
 *
 * Everything here is a class file this file writes byte by byte — no JDK, no
 * Kotlin compiler, no third-party jar.
 */

import os from 'node:os'
import path from 'node:path'
import { mkdtemp } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : `${libRoot}${path.sep}`).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2260-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const apisurface = await load('forward/engineering/apisurface.js')
const zipper = await load('core/zipper.js')

let passed = 0
let failed = 0

function assert(condition, message) {
  if (condition) {
    passed += 1
    process.stdout.write(`  ok   ${message}\n`)
    return
  }
  failed += 1
  process.stdout.write(`  FAIL ${message}\n`)
}

function check(message, actual, expected) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${message} — got ${JSON.stringify(actual)}`)
}

/* --------------------------------------------------- class file byte builder */

const u1 = (value) => Buffer.from([value & 0xff])
const u2 = (value) => {
  const buffer = Buffer.alloc(2)
  buffer.writeUInt16BE(value & 0xffff)
  return buffer
}
const u4 = (value) => {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32BE(value >>> 0)
  return buffer
}

class Pool {
  constructor() {
    this.entries = []
    this.next = 1
    this.utf8s = new Map()
    this.classes = new Map()
  }

  push(buffer) {
    this.entries.push(buffer)
    this.next += 1
    return this.next - 1
  }

  utf8(text) {
    const known = this.utf8s.get(text)
    if (known !== undefined) return known
    const index = this.push(Buffer.concat([u1(1), u2(Buffer.byteLength(text)), Buffer.from(text, 'utf8')]))
    this.utf8s.set(text, index)
    return index
  }

  classRef(name) {
    const known = this.classes.get(name)
    if (known !== undefined) return known
    const index = this.push(Buffer.concat([u1(7), u2(this.utf8(name))]))
    this.classes.set(name, index)
    return index
  }

  toBuffer() {
    return Buffer.concat([u2(this.next), ...this.entries])
  }
}

const ACC_PUBLIC = 0x0001
const ACC_STATIC = 0x0008
const ACC_FINAL = 0x0010

function methodEntry(access, nameIndex, descriptorIndex, attributes) {
  return Buffer.concat([u2(access), u2(nameIndex), u2(descriptorIndex), u2(attributes.length), ...attributes])
}

function fieldEntry(access, nameIndex, descriptorIndex) {
  return Buffer.concat([u2(access), u2(nameIndex), u2(descriptorIndex), u2(0)])
}

/**
 * Build one class.
 *
 * `sourceFile` writes the `SourceFile` attribute, which is how the reader tells
 * a Kotlin class from a Java one. `metadata: true` writes a bare
 * `RuntimeVisibleAnnotations` holding `kotlin.Metadata`, the marker that
 * survives when the source file attribute was stripped.
 */
function buildClass({
  internalName = 'demo/Sample',
  superName = 'java/lang/Object',
  access = 0x0021, // public super
  methods = [],
  fields = [],
  sourceFile,
  metadata = false,
} = {}) {
  const pool = new Pool()
  const thisClass = pool.classRef(internalName)
  const superClass = pool.classRef(superName)

  const entries = methods.map((method) =>
    methodEntry(
      method.access ?? ACC_PUBLIC,
      pool.utf8(method.name),
      pool.utf8(method.descriptor),
      [],
    ),
  )
  const fieldEntries = fields.map((field) =>
    fieldEntry(
      field.access ?? ACC_PUBLIC,
      pool.utf8(field.name),
      pool.utf8(field.descriptor),
    ),
  )

  const classAttributes = []
  if (sourceFile !== undefined) {
    const value = pool.utf8(sourceFile)
    classAttributes.push(Buffer.concat([u2(pool.utf8('SourceFile')), u4(2), u2(value)]))
  }
  if (metadata) {
    const annotation = Buffer.concat([u2(pool.utf8('Lkotlin/Metadata;')), u2(0)])
    const body = Buffer.concat([u2(1), annotation])
    classAttributes.push(Buffer.concat([u2(pool.utf8('RuntimeVisibleAnnotations')), u4(body.length), body]))
  }

  return Buffer.concat([
    u4(0xcafebabe),
    u2(0),
    u2(61),
    pool.toBuffer(),
    u2(access),
    u2(thisClass),
    u2(superClass),
    u2(0), // interfaces
    u2(fieldEntries.length),
    ...fieldEntries,
    u2(entries.length),
    ...entries,
    u2(classAttributes.length),
    ...classAttributes,
  ])
}

const intMethod = (name, access) => ({ name, descriptor: '()I', access })
const stringMethod = (name) => ({ name, descriptor: '()Ljava/lang/String;' })

let jarCount = 0
async function readJar(classes) {
  jarCount += 1
  const jarPath = path.join(base, `surface-${jarCount}.jar`)
  await zipper.writeZip(jarPath, classes.map(({ entryName, buffer }) => ({ name: entryName, data: buffer })))
  return apisurface.extractJarSurface(jarPath)
}

/** `demo.MixKt[method:shown()]` — the shape the checks compare. */
const shape = (types) =>
  types.map((type) => `${type.fqn}[${type.members.map((member) => `${member.kind}:${member.name}()`).join(' ')}]`)

const kt = (name, text) => ({ relative: `src/main/kotlin/demo/${name}`, language: 'kotlin', text })

/* ------------------------------------------------------------------- checks */

process.stdout.write('\n[1] a mangled name is the compiler\'s, not the author\'s\n')
{
  const types = await readJar([
    {
      entryName: 'demo/MixKt.class',
      buffer: buildClass({
        internalName: 'demo/MixKt',
        sourceFile: 'Mix.kt',
        methods: [intMethod('shown'), intMethod('hidden$demo')],
      }),
    },
  ])
  check('a Kotlin class drops the `$module` name and keeps the plain one', shape(types), ['demo.MixKt[method:shown()]'])
}
{
  const types = await readJar([
    {
      entryName: 'demo/Mix.class',
      buffer: buildClass({
        internalName: 'demo/Mix',
        sourceFile: 'Mix.java',
        methods: [intMethod('shown'), intMethod('hidden$demo')],
      }),
    },
  ])
  check('a Java class keeps a dollar name, because a Java author wrote it', shape(types), [
    'demo.Mix[method:shown() method:hidden$demo()]',
  ])
}
{
  const types = await readJar([
    {
      entryName: 'demo/Bare.class',
      buffer: buildClass({ internalName: 'demo/Bare', methods: [intMethod('hidden$demo')] }),
    },
  ])
  check('a class with neither marker is not guessed to be Kotlin', shape(types), ['demo.Bare[method:hidden$demo()]'])
}
{
  const types = await readJar([
    {
      entryName: 'demo/PubKt.class',
      buffer: buildClass({
        internalName: 'demo/PubKt',
        sourceFile: 'Pub.kt',
        methods: [intMethod('visible'), intMethod('hidden$demo')],
      }),
    },
  ])
  check('`@PublishedApi internal` keeps its plain name and stays a member', shape(types), [
    'demo.PubKt[method:visible()]',
  ])
}
{
  const types = await readJar([
    {
      entryName: 'demo/Props.class',
      buffer: buildClass({
        internalName: 'demo/Props',
        sourceFile: 'Props.kt',
        methods: [intMethod('getShown'), intMethod('getHidden$demo')],
        fields: [{ name: 'shown', descriptor: 'I' }],
      }),
    },
  ])
  check('the same rule covers accessors and fields', shape(types), [
    'demo.Props[field:shown() method:getShown()]',
  ])
}

process.stdout.write('\n[2] a facade with nothing published is not a type\n')
{
  const types = await readJar([
    {
      entryName: 'demo/InternalKt.class',
      buffer: buildClass({
        internalName: 'demo/InternalKt',
        sourceFile: 'Internal.kt',
        methods: [intMethod('hidden$demo')],
      }),
    },
  ])
  check('only mangled members leaves no type at all', shape(types), [])
}
{
  const types = await readJar([
    {
      entryName: 'demo/InternalKt.class',
      buffer: buildClass({
        internalName: 'demo/InternalKt',
        sourceFile: 'Internal.kt',
        methods: [intMethod('shown'), intMethod('hidden$demo')],
      }),
    },
  ])
  check('one published member keeps the type', shape(types), ['demo.InternalKt[method:shown()]'])
}
{
  const types = await readJar([
    {
      entryName: 'demo/Blank.class',
      buffer: buildClass({ internalName: 'demo/Blank', sourceFile: 'Blank.kt' }),
    },
  ])
  check('a declared type with no members is still a type', shape(types), ['demo.Blank[]'])
}
{
  const types = await readJar([
    {
      entryName: 'demo/Helper.class',
      buffer: buildClass({
        internalName: 'demo/Helper',
        sourceFile: 'NotAFacade.kt',
        methods: [intMethod('hidden$demo')],
      }),
    },
  ])
  check('a class that merely reads empty is kept unless it is the file facade', shape(types), ['demo.Helper[]'])
}

process.stdout.write('\n[3] the metadata annotation is enough to know it is Kotlin\n')
{
  const types = await readJar([
    {
      entryName: 'demo/NoSourceKt.class',
      buffer: buildClass({
        internalName: 'demo/NoSourceKt',
        metadata: true,
        methods: [intMethod('shown'), intMethod('hidden$demo')],
      }),
    },
  ])
  check('without a SourceFile attribute the metadata still marks the class', shape(types), [
    'demo.NoSourceKt[method:shown()]',
  ])
}
{
  const types = await readJar([
    {
      entryName: 'demo/Kept.class',
      buffer: buildClass({
        internalName: 'demo/Kept',
        metadata: true,
        sourceFile: 'Kept.java',
        methods: [intMethod('hidden$demo')],
      }),
    },
  ])
  check('a Java source file wins over a stray metadata annotation', shape(types), [
    'demo.Kept[method:hidden$demo()]',
  ])
}
{
  const types = await readJar([
    {
      entryName: 'demo/Outer$Inner.class',
      buffer: buildClass({
        internalName: 'demo/Outer$Inner',
        sourceFile: 'Outer.kt',
        methods: [stringMethod('label')],
      }),
    },
  ])
  check('a dollar in the class name is untouched: only member names are mangled', shape(types), [
    'demo.Outer.Inner[method:label()]',
  ])
}

process.stdout.write('\n[4] the source side publishes what @PublishedApi publishes\n')
{
  const types = apisurface.extractApi([kt('Pub.kt', 'package demo\n@PublishedApi\ninternal fun visible(): Int = 1\n')])
  check('`@PublishedApi internal fun` lands on the facade', shape(types), ['demo.PubKt[method:visible()]'])
}
{
  const types = apisurface.extractApi([kt('Val.kt', 'package demo\n@PublishedApi\ninternal val visible: Int = 1\n')])
  check('`@PublishedApi internal val` lands its getter on the facade', shape(types), ['demo.ValKt[method:getVisible()]'])
}
{
  const types = apisurface.extractApi([
    kt('Box.kt', 'package demo\nclass Box {\n  @PublishedApi\n  internal fun visible(): Int = 1\n  internal fun hidden(): Int = 2\n}\n'),
  ])
  check('inside a class the annotated one stays and the bare one goes', shape(types), ['demo.Box[method:visible()]'])
}
{
  const types = apisurface.extractApi([kt('Hidden.kt', 'package demo\ninternal fun hidden(): Int = 1\n')])
  check('a bare `internal` top-level function publishes nothing', shape(types), [])
}

process.stdout.write('\n[5] both sides of one unchanged pair now agree\n')
{
  const source = apisurface.extractApi([
    kt('Mix.kt', 'package demo\nfun shown(): Int = 1\ninternal fun hidden(): Int = 2\n'),
  ])
  const jar = await readJar([
    {
      entryName: 'demo/MixKt.class',
      buffer: buildClass({
        internalName: 'demo/MixKt',
        sourceFile: 'Mix.kt',
        methods: [intMethod('shown'), intMethod('hidden$demo')],
      }),
    },
  ])
  check('a file with one public and one internal function reads the same', [shape(source), shape(jar)], [
    ['demo.MixKt[method:shown()]'],
    ['demo.MixKt[method:shown()]'],
  ])
}
{
  const source = apisurface.extractApi([kt('Internal.kt', 'package demo\ninternal fun hidden(): Int = 1\n')])
  const jar = await readJar([
    {
      entryName: 'demo/InternalKt.class',
      buffer: buildClass({
        internalName: 'demo/InternalKt',
        sourceFile: 'Internal.kt',
        methods: [intMethod('hidden$demo')],
      }),
    },
  ])
  check('a file with only internal functions reads empty on both sides', [shape(source), shape(jar)], [[], []])
}
{
  const source = apisurface.extractApi([kt('Pub.kt', 'package demo\n@PublishedApi\ninternal fun visible(): Int = 1\n')])
  const jar = await readJar([
    {
      entryName: 'demo/PubKt.class',
      buffer: buildClass({ internalName: 'demo/PubKt', sourceFile: 'Pub.kt', methods: [intMethod('visible')] }),
    },
  ])
  check('`@PublishedApi internal` reads the same on both sides', [shape(source), shape(jar)], [
    ['demo.PubKt[method:visible()]'],
    ['demo.PubKt[method:visible()]'],
  ])
}
{
  const source = apisurface.extractApi([
    kt('Hidden.kt', 'package demo\ninternal class Hidden {\n  internal fun hidden(): Int = 1\n}\n'),
  ])
  const jar = await readJar([
    {
      entryName: 'demo/Hidden.class',
      buffer: buildClass({
        internalName: 'demo/Hidden',
        sourceFile: 'Hidden.kt',
        methods: [intMethod('hidden$demo')],
      }),
    },
  ])
  check('an internal class with an internal member reads empty on both sides', [shape(source), shape(jar)], [
    ['demo.Hidden[]'],
    ['demo.Hidden[]'],
  ])
}

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1