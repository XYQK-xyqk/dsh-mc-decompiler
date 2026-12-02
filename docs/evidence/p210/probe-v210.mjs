/**
 * p210 probe — what the reader does today with Kotlin variance and Java bounds.
 *
 * Measures three things against `lib/` (so it measures compiled code, not src):
 *   1. `canonicalType` on the spellings a variance marker can appear in.
 *   2. `extractApi` on Kotlin source: the string a member carries.
 *   3. `extractJarSurface` on a javac-built jar: the string a `+`/`-` wildcard
 *      becomes after being read out of a generic `Signature`.
 * plus a `typesDiffer` matrix for the pairs that should and should not be a change.
 *
 * Run: node docs/evidence/p210/probe-v210.mjs      (from D:/works)
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)

const libRoot = 'D:/works/dsh-mc-decompiler/lib'
const libUrl = pathToFileURL(libRoot.endsWith('/') ? libRoot : libRoot + '/').href
const load = (relative) => import(new URL(relative, libUrl).href)

const apisurface = await load('forward/engineering/apisurface.js')
const zipper = await load('core/zipper.js')

const scratch = await mkdtemp(path.join(os.tmpdir(), 'p210-'))
const pad = (text, width) => (text.length >= width ? text : text + ' '.repeat(width - text.length))

/* ---------------------------------------------------------------- 1. spellings */

const SPELLINGS = [
  'List<Foo>',
  'List<out Foo>',
  'List<in Foo>',
  'List<*>',
  'List<out Any?>',
  'List<in Nothing>',
  'List<out T>',
  'List<out List<Foo>>',
  'List<? extends Foo>',
  'List<? super Foo>',
  'List<?>',
  'List<? extends Object>',
  'Map<String,out List<Foo>>',
  'Array<out Foo>',
  'Foo[]',
  'List<out Foo?>',
]

console.log('== 1. canonicalType (box=true, the comparison spelling) ==')
for (const spelling of SPELLINGS) {
  console.log(`  ${pad(spelling, 26)} -> ${JSON.stringify(apisurface.canonicalType(spelling, true))}`)
}

/* ------------------------------------------------------------- 2. Kotlin source */

const KOTLIN = `package demo

import java.util.List

class KotlinApi {
    fun plain(): List<Foo> = TODO()
    fun covariant(): List<out Foo> = TODO()
    fun contravariant(): List<in Foo> = TODO()
    fun star(): List<*> = TODO()
    fun outAny(): List<out Any?> = TODO()
    fun takeCovariant(input: List<out Foo>): Unit = TODO()
    fun takeContravariant(input: List<in Foo>): Unit = TODO()
    fun arrayOut(rows: Array<out Foo>): Unit = TODO()
    fun nested(): Map<String, out List<Foo>> = TODO()
    fun <T> projectedBound(value: T): List<out T> = TODO()
}
`

console.log('\n== 2. extractApi on Kotlin source ==')
const kotlinTypes = apisurface.extractApi([
  { relative: 'demo/KotlinApi.kt', absolute: 'demo/KotlinApi.kt', text: KOTLIN },
])
for (const type of kotlinTypes) {
  console.log(`  ${type.name}`)
  for (const member of type.members ?? []) {
    console.log(`    ${pad(member.name, 18)} params=[${(member.params ?? []).join(', ')}] type=${JSON.stringify(member.type)}`)
  }
}

/* ------------------------------------------------------- 2b. Java source side */

const JAVA_SOURCE = `package demo;

import java.util.List;

public class JavaApi {
    public List<? extends Foo> covariant() { return null; }
    public List<? super Foo> contravariant() { return null; }
    public List<?> unbounded() { return null; }
    public void take(List<? extends Foo> input) {}
    public void nested(java.util.Map<String, ? super Foo> input) {}
}
`

console.log('\n== 2b. extractApi on Java source ==')
const javaSourceTypes = apisurface.extractApi([
  { relative: 'demo/JavaApi.java', absolute: 'demo/JavaApi.java', text: JAVA_SOURCE },
])
for (const type of javaSourceTypes) {
  console.log(`  ${type.name}`)
  for (const member of type.members ?? []) {
    console.log(`    ${pad(member.name, 18)} params=[${(member.params ?? []).join(', ')}] type=${JSON.stringify(member.type)}`)
  }
}

/* ---------------------------------------------------------------- 3. jar side */

const JAVA_FILES = {
  'demo/Foo.java': 'package demo;\n\npublic class Foo {\n    public int value() { return 0; }\n}\n',
  'demo/JarApi.java': `package demo;

import java.util.List;

public class JarApi {
    public List<? extends Foo> covariant() { return null; }
    public List<? super Foo> contravariant() { return null; }
    public List<?> unbounded() { return null; }
    public List<Foo> plain() { return null; }
    public List<? extends Object> objectBound() { return null; }
    public List<? extends List<Foo>> nested() { return null; }
    public <T> List<? extends T> typeVariableBound(T value) { return null; }
}
`,
}

const javaRoot = path.join(scratch, 'src')
for (const [name, text] of Object.entries(JAVA_FILES)) {
  const target = path.join(javaRoot, name)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, text, 'utf8')
}
const classes = path.join(scratch, 'classes')
await mkdir(classes, { recursive: true })
const javac = process.env.JAVA_HOME === undefined
  ? 'C:/Program Files/Java/jdk-25/bin/javac.exe'
  : path.join(process.env.JAVA_HOME, 'bin', 'javac.exe')
await run(existsSync(javac) ? javac : 'javac', ['-d', classes, ...Object.keys(JAVA_FILES).map((name) => path.join(javaRoot, name))], { windowsHide: true })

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
const jarPath = path.join(scratch, 'api.jar')
await zipper.writeZip(jarPath, entries)

console.log('\n== 3. extractJarSurface on a javac-built jar ==')
const jarTypes = await apisurface.extractJarSurface(jarPath)
for (const type of jarTypes) {
  console.log(`  ${type.name}`)
  for (const member of type.members ?? []) {
    console.log(`    ${pad(member.name, 18)} params=[${(member.params ?? []).join(', ')}] type=${JSON.stringify(member.type)}`)
  }
}

/* --------------------------------------------------------------- 4. matrix */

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
  ['plain vs extends Foo', 'List<Foo>', 'List<? extends Foo>', true],
  ['nullable argument', 'List<out Foo?>', 'List<? extends Foo>', false],
]

console.log('\n== 4. typesDiffer matrix (expect = should this be reported as a change?) ==')
let wrong = 0
for (const [label, before, after, expect] of MATRIX) {
  const actual = apisurface.typesDiffer(before, after)
  const verdict = actual === expect ? 'ok  ' : 'MISS'
  if (actual !== expect) wrong += 1
  console.log(`  ${verdict} ${pad(label, 26)} ${pad(before, 30)} vs ${pad(after, 30)} differ=${String(actual)} expect=${String(expect)}`)
}
console.log(`\n  ${MATRIX.length - wrong}/${MATRIX.length} as intended`)
console.log(`\nscratch: ${scratch}`)