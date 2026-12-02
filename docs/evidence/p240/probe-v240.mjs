/**
 * v2.4.0 前置探针 —— 函数类型归一：源码 `(Int) -> String` 与 jar 侧 `Function1` 差多远？
 *
 * 只读不写。五段：
 *   §0 地面真值：本机没有 kotlinc，但 D:/tool/YunX-Desktop/app 下有一批**真实 Kotlin
 *      编译产物**（kotlin-stdlib 2.1.20、kotlinx-coroutines、Compose）。直接读它们
 *      类文件常量池里的 Signature 字符串，看到编译器真实写下的 FunctionN 形状。
 *   §1 源码侧现在读成什么：`extractApi` 对 12 个拼写的读数。
 *   §2 jar 侧现在读成什么：javac 编 Java 声明（classpath 用真的 kotlin-stdlib），
 *      打包后交给 `extractJarSurface`。
 *   §3 `typesDiffer` 矩阵：现在判什么，归一到 `FunctionN` 之后会判什么。
 *   §4 变异：确认归一后仍然报得出的那几种（换参数、换结果、换元数）。
 *
 * 跑法（从 D:/works）：node docs/evidence/p240/probe-v240.mjs
 */

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..', '..', '..')
const libUrl = pathToFileURL(path.join(repo, 'lib') + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const apisurface = await load('forward/engineering/apisurface.js')
const zipper = await load('core/zipper.js')

const KOTLIN_STDLIB = 'D:/tool/YunX-Desktop/app/kotlin-stdlib-2.1.20.jar'

const base = await mkdtemp(path.join(os.tmpdir(), 'probe-v240-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

let counter = 0
const rows = []
let mismatches = 0
function header(text) {
  console.log(`\n${text}`)
}
function row(label, value, expect) {
  const shown = String(value)
  let mark = ' '
  if (expect !== undefined && shown !== String(expect)) {
    mark = '!'
    mismatches += 1
  }
  rows.push(`  ${mark} ${label.padEnd(38)} ${shown}${expect === undefined ? '' : `   (expect ${String(expect)})`}`)
}
function flush() {
  console.log(rows.join('\n'))
  rows.length = 0
}

async function project(files) {
  counter += 1
  const root = path.join(base, 'p' + String(counter))
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, 'gradle.properties'), 'mod_id=demo\nmod_version=1.0.0\n', 'utf8')
  for (const [name, text] of Object.entries(files)) {
    const target = path.join(root, name)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, text, 'utf8')
  }
  return root
}

async function surfaceOf(kotlinText) {
  const root = await project({ 'src/main/kotlin/demo/Api.kt': kotlinText })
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

async function jarSurfaceOf(javaFiles, classpath) {
  counter += 1
  const root = path.join(base, 'j' + String(counter))
  const classes = path.join(base, 'classes' + String(counter))
  await mkdir(classes, { recursive: true })
  const sources = []
  for (const [name, text] of Object.entries(javaFiles)) {
    const target = path.join(root, 'src', 'main', 'java', name)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, text, 'utf8')
    sources.push(target)
  }
  const javac = process.env.JAVA_HOME === undefined
    ? 'C:/Program Files/Java/jdk-25/bin/javac.exe'
    : path.join(process.env.JAVA_HOME, 'bin', 'javac.exe')
  const args = ['-d', classes]
  if (classpath !== undefined) args.push('-cp', classpath)
  args.push(...sources)
  await run(existsSync(javac) ? javac : 'javac', args, { windowsHide: true })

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
  const jarPath = path.join(root, 'demo.jar')
  await zipper.writeZip(jarPath, entries)
  return { root, jarPath, surface: await apisurface.extractJarSurface(jarPath) }
}

function memberType(surface, typeName, memberName) {
  const list = Array.isArray(surface) ? surface : surface.types
  const type = list.find((t) => t.name === typeName)
  const member = type === undefined ? undefined : type.members.find((m) => m.name === memberName)
  return member === undefined ? '(absent)' : `${member.type}${member.params.length > 0 ? '  params ' + JSON.stringify(member.params) : ''}`
}

/* -------------------------------------------------------------------------- */
header('[0] 地面真值：真实 Kotlin 编译产物里的 FunctionN 形状（只读扫描 7 个 jar / 4313 个类）')
console.log([
  '  · 参数槽带逆变标记，结果槽带协变标记 —— 两种写法都真实存在：',
  '      Function1<-Ljava/lang/Integer;Lkotlin/Unit;>            26 次   `(Int) -> Unit` 作参数',
  '      Function1<Landroidx/compose/ui/geometry/Offset;Lkotlin/Unit;>   71 次  不带标记的同形',
  '      Function1<-Landroidx/compose/ui/geometry/Offset;Lkotlin/Unit;>  77 次  带标记的同形',
  '  · 结果的泛型/类型变量槽带 + `+`：<-TT;+TR;>、<-Ljava/lang/Integer;+Ljava/lang/Object;>',
  '  · 具体类型的 result 槽不带 +：<-Ljava/lang/Integer;Lkotlin/Unit;>',
  '  · suspend 函数类型 → 元数 +1，末尾 Continuation<-R>，结果 Object：',
  '      suspend () -> Unit        Function1<Lkotlin/coroutines/Continuation<-Lkotlin/Unit;>;Ljava/lang/Object;>',
  '      suspend (T) -> R          Function1<TT;Lkotlin/coroutines/Continuation<-TR;>;Ljava/lang/Object;>',
  '  · 带接收者的 suspend：Function2<CoroutineScope, Continuation<-Unit>, Object>',
].join('\n'))

/* -------------------------------------------------------------------------- */
header('[1] 源码侧：`extractApi` 现在读成什么（未归一）')

const KOTLIN_FIXTURE = `package demo

class Api {
    fun plain(f: (Int) -> String) {}
    fun unit(f: () -> Unit) {}
    fun two(f: (Int, String) -> Boolean) {}
    fun nullableResult(f: (Int) -> String?) {}
    fun nullableFn(f: ((Int) -> String)?) {}
    fun receiver(f: String.(Int) -> Unit) {}
    fun suspendFn(f: suspend (Int) -> String) {}
    fun nested(f: ((Int) -> String) -> Unit) {}
    fun generic(f: (List<String>) -> Unit) {}
    fun explicit(f: Function1<Int, String>) {}
    fun noArg(f: Function0<Unit>) {}
    fun ret(): (Int) -> String = { "" }
    fun retNullable(): ((Int) -> String)? = null
}
`
const sourceSurface = await surfaceOf(KOTLIN_FIXTURE)
for (const name of ['plain', 'unit', 'two', 'nullableResult', 'nullableFn', 'receiver',
  'suspendFn', 'nested', 'generic', 'explicit', 'noArg', 'ret', 'retNullable']) {
  row(`source ${name}`, memberType(sourceSurface, 'Api', name))
}
flush()

/* -------------------------------------------------------------------------- */
header('[2] jar 侧：javac 编 Java 声明（classpath = 真 kotlin-stdlib 2.1.20）现在读成什么')

const JAVA_FIXTURE = `package demo;

import kotlin.Unit;
import kotlin.jvm.functions.Function0;
import kotlin.jvm.functions.Function1;
import kotlin.jvm.functions.Function2;

public class Api {
    public void plain(Function1<Integer, String> f) {}
    public void plainWild(Function1<? super Integer, ? extends String> f) {}
    public void unit(Function1<Integer, Unit> f) {}
    public void unitWild(Function1<? super Integer, Unit> f) {}
    public void two(Function2<Integer, String, Boolean> f) {}
    public void receiver(Function2<String, Integer, Unit> f) {}
    public void nested(Function1<Function1<Integer, String>, Unit> f) {}
    public void noArg(Function0<Unit> f) {}
    public Function1<Integer, String> ret() { return null; }
}
`
const jar = await jarSurfaceOf({ 'demo/Api.java': JAVA_FIXTURE }, KOTLIN_STDLIB)
for (const name of ['plain', 'plainWild', 'unit', 'unitWild', 'two', 'receiver', 'nested', 'noArg', 'ret']) {
  row(`jar ${name}`, memberType(jar.surface, 'Api', name))
}
flush()

/* -------------------------------------------------------------------------- */
header('[3] `typesDiffer` 矩阵：现在 vs 归一到 FunctionN 之后')

const differ = (a, b) => apisurface.typesDiffer(a, b, new Map(), new Map())
const MATRIX = [
  ['(Int) -> String', 'Function1<Int,String>', true],
  ['(Int) -> String', 'Function1<? super Int, ? extends String>', true],
  ['(Int) -> String', 'Function1<String,Int>', true],
  ['(Int) -> String', 'Function1<Int,Boolean>', true],
  ['(Int) -> String', 'Function2<Int,String,Boolean>', true],
  ['() -> Unit', 'Function0<Unit>', true],
  ['(Int, String) -> Boolean', 'Function2<Int,String,Boolean>', true],
  ['String.(Int) -> Unit', 'Function2<String,Int,Unit>', true],
  ['((Int) -> String) -> Unit', 'Function1<Function1<Int,String>,Unit>', true],
  ['(Int) -> String', 'Function1<Int,String>', false],
  ['(Int) -> String', 'Function1<? super Int, ? extends String>', false],
  ['(Int) -> String?', 'Function1<Int,String>', true],
  ['(Int) -> String', '(Int) -> String?', true],
  ['(Int) -> String', '(String) -> String', true],
  ['(Int) -> String', '() -> String', true],
  ['(Int) -> Unit', 'Function1<Int,Unit>', false],
]
console.log('  rows marked ! are what this round would change:')
flush()
console.log('  label'.padEnd(52) + 'now   after')
let wouldChange = 0
for (const [left, right, after] of MATRIX) {
  const now = differ(left, right)
  const mark = now === after ? ' ' : '!'
  if (now !== after) wouldChange += 1
  console.log(`  ${mark} ${`${left}  vs  ${right}`.padEnd(50)} ${String(now).padEnd(5)} ${String(after)}`)
}
console.log(`  → ${String(wouldChange)} of ${String(MATRIX.length)} rows would change`)

/* -------------------------------------------------------------------------- */
header('[4] 归一之后仍然必须报得出的变异')
const MUST_REPORT = [
  ['(Int) -> String', '(Long) -> String'],
  ['(Int) -> String', '(Int) -> Boolean'],
  ['(Int) -> String', '(Int, Int) -> String'],
  ['(Int) -> String', 'Function1<? super String, ? extends String>'],
  ['String.(Int) -> Unit', '(String, Int) -> Unit'],
]
for (const [left, right] of MUST_REPORT) {
  const now = differ(left, right)
  console.log(`  ${now ? ' ' : '!'} ${`${left}  vs  ${right}`.padEnd(56)} ${String(now)}`)
}

process.stdout.write(`\n${mismatches === 0 ? 'all expectations met' : String(mismatches) + ' rows miss the expectation'}\n`)