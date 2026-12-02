/**
 * v2.3.0 前置探针 —— 值类在泛型位置（`Box<Meter>` 与 `Box<Int>`）该不该等价？
 *
 * 本探针只读不写：不编译 Kotlin（本机无 kotlinc）。三件事：
 *   1. 量「现在读成什么」：`extractApi` / `extractJarSurface` 对 15 个拼写的读数；
 *   2. 量「比较器怎么判」：`typesDiffer` 的 16 行矩阵；
 *   3. 量「jar 侧名字带 Kotlin mangle 后缀时会发生什么」：把 javac 产出的
 *      `take$abc` 类文件里的 `$` 就地改成 `-`（等长、JVM 允许方法名含 `-`），
 *      模拟真实的 `take-<hash>(int)`，看比较器会不会报成 removed + added。
 *
 * 地面真值（本机实测不到，来自 Kotlin 文档的明文规则，见 §0）：
 *   - 值类「被当作另一个类型使用」时装箱（泛型实参、可空、接口类型）；
 *   - 余下按值的位置（参数 / 返回 / 接收者）用底层类型；
 *   - 签名里出现未装箱值类的函数，名字被加 `-<hash>` 后缀（mangling）。
 *
 * 跑法（从 D:/works）：
 *   node docs/evidence/p230/probe-v230.mjs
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
const forwardSchema = await load('forward/schema.js')
const forwardRun = await load('forward/run.js')
const zipper = await load('core/zipper.js')

const base = await mkdtemp(path.join(os.tmpdir(), 'probe-v230-'))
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
  rows.push(`  ${mark} ${label.padEnd(32)} ${shown}${expect === undefined ? '' : `   (expect ${String(expect)})`}`)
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

/** Read the Kotlin surface of every `.kt` under the project. */
async function surfaceOf(kotlinText, name = 'src/main/kotlin/demo/Api.kt') {
  const root = await project({ [name]: kotlinText })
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

/** Compile Java sources, pack the .class files, read the jar surface. */
async function jarSurfaceOf(javaFiles) {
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
  await run(existsSync(javac) ? javac : 'javac', ['-d', classes, ...sources], { windowsHide: true })

  const entries = []
  async function pack(directory, prefix) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      const name = prefix === '' ? entry.name : prefix + '/' + entry.name
      if (entry.isDirectory()) await pack(full, name)
      else if (entry.name.endsWith('.class')) {
        entries.push({ name, data: await readFile(full) })
      }
    }
  }
  await pack(classes, '')
  const jarPath = path.join(root, 'demo.jar')
  await zipper.writeZip(jarPath, entries)
  return { root, jarPath, surface: await apisurface.extractJarSurface(jarPath) }
}

/* -------------------------------------------------------------------------- */
/* §0 地面真值                                                               */
/* -------------------------------------------------------------------------- */

header('[0] ground truth — Kotlin docs, "Inline value classes" → Representation / Mangling')
console.log(
  [
    '  · "the Kotlin compiler keeps a wrapper for each inline class … instances can be',
    '    represented either as wrappers or as the underlying type."',
    '  · "As a rule of thumb, inline classes are boxed whenever they are used as another type."',
    '    (asGeneric(f) boxed / asInterface(i) boxed / asNullable(i: Foo?) boxed)',
    '  · "Inline classes can also have a generic type parameter as the underlying type.',
    '    In this case, the compiler maps it to Any? or … the upper bound."',
    '  · mangling: "functions using inline classes are mangled by adding some stable',
    '    hashcode to the function name" → compute(x: UInt) becomes compute-<hashcode>(int).',
    '  · "you should manually disable mangling: add the @JvmName annotation" (for Java callers)',
  ].join('\n'),
)

/* -------------------------------------------------------------------------- */
/* §1 源码侧读数                                                             */
/* -------------------------------------------------------------------------- */

const KOTLIN = `package demo

@JvmInline value class Meter(val value: Int)

@JvmInline value class Tag(val text: String)

@JvmInline value class UserId<T>(val value: T)

class Box<T>(val item: T)

class Api {
    fun take(m: Meter) {}
    fun takeNullable(m: Meter?) {}
    fun box(b: Box<Meter>) {}
    fun boxInt(b: Box<Int>) {}
    fun list(l: List<Meter>) {}
    fun listNullable(l: List<Meter?>) {}
    fun arr(a: Array<Meter>) {}
    fun map(m: Map<String, Meter>) {}
    fun fn(f: (Meter) -> Unit) {}
    fun ret(): Meter = Meter(1)
    fun retNullable(): Meter? = null
    fun generic(x: UserId<String>) {}
    fun tag(t: Tag) {}
    val prop: Meter = Meter(1)
    val boxProp: Box<Meter> = Box(Meter(1))
    @JvmName("takeNamed") fun takeMangled(m: Meter) {}
}
`

const surface = await surfaceOf(KOTLIN)
const valueClasses = apisurface.valueClassUnderlyings(surface)
const api = surface.find((type) => type.name === 'Api')

header('[1] source side — what the reader produces')
row('value class table', [...valueClasses.entries()].map(([k, v]) => `${k}→${v}`).join(' '))
const paramsOf = (name) => {
  const member = api.members.find((m) => m.name === name && m.params.length <= 2)
  return member === undefined ? '(missing)' : member.params.join(', ') + ' -> ' + member.type
}
const returnOf = (name) => {
  const member = api.members.find((m) => m.name === name)
  return member === undefined ? '(missing)' : member.type
}
flush()
flush()

console.log()
const sourceRows = [
  ['take(Meter)', paramsOf('take'), '(int) -> void'],
  ['takeNullable(Meter?)', paramsOf('takeNullable'), '(Meter) -> void'],
  ['box(Box<Meter>)', paramsOf('box'), '(Box<Meter>) -> void'],
  ['boxInt(Box<Int>)', paramsOf('boxInt'), '(Box<Int>) -> void'],
  ['list(List<Meter>)', paramsOf('list'), '(List<Meter>) -> void'],
  ['listNullable(List<Meter?>)', paramsOf('listNullable'), '(List<Meter>) -> void'],
  ['arr(Array<Meter>)', paramsOf('arr'), '(Array<Meter>) -> void'],
  ['map(Map<String, Meter>)', paramsOf('map'), '(Map<String,Meter>) -> void'],
  ['fn((Meter) -> Unit)', paramsOf('fn'), '((Meter) -> Unit) -> void'],
  ['generic(UserId<String>)', paramsOf('generic'), '(UserId<String>) -> void'],
  ['ret(): Meter', returnOf('ret'), 'int'],
  ['retNullable(): Meter?', returnOf('retNullable'), 'Meter'],
  ['getProp(): Meter', returnOf('getProp'), 'int'],
  ['getBoxProp(): Box<Meter>', returnOf('getBoxProp'), 'Box<Meter>'],
]
for (const [label, got, expect] of sourceRows) row(label, got, expect)
flush()

/* -------------------------------------------------------------------------- */
/* §2 jar 侧读数（等价 Java 类，写的是「值类按 JVM 哪一侧接地」的假设）      */
/* -------------------------------------------------------------------------- */

const JAVA = {
  'demo/Meter.java': 'package demo;\n\npublic class Meter {}\n',
  'demo/Tag.java': 'package demo;\n\npublic class Tag {}\n',
  'demo/Box.java': 'package demo;\n\npublic class Box<T> {}\n',
  'demo/Api.java': `package demo;

import java.util.List;
import java.util.Map;

public class Api {
  public void take(int m) {}
  public void takeNullable(Meter m) {}
  public void box(Box<Meter> b) {}
  public void boxInt(Box<Integer> b) {}
  public void list(List<Meter> l) {}
  public void listNullable(List<Meter> l) {}
  public void arr(Meter[] a) {}
  public void map(Map<String, Meter> m) {}
  public int ret() { return 0; }
  public Meter retNullable() { return null; }
  public int getProp() { return 0; }
  public Box<Meter> getBoxProp() { return null; }
  public void takeNamed(int m) {}
}
`,
}

const jar = await jarSurfaceOf(JAVA)
header('[2] jar side — what a compiled consumer links against (Java spellings)')
const jarApi = jar.surface.find((type) => type.name === 'Api')
const jarParam = (name) => {
  const member = jarApi.members.find((m) => m.name === name)
  return member === undefined ? '(missing)' : '(' + member.params.join(', ') + ') -> ' + member.type
}
for (const name of ['take', 'takeNullable', 'box', 'boxInt', 'list', 'listNullable', 'arr', 'map', 'ret', 'retNullable', 'getProp', 'getBoxProp', 'takeNamed']) {
  row(name, jarParam(name))
}
flush()

/* -------------------------------------------------------------------------- */
/* §3 比较矩阵                                                               */
/* -------------------------------------------------------------------------- */

header('[3] typesDiffer — the matrix this round is about')
const differ = (a, b) => apisurface.typesDiffer(a, b, valueClasses)
const matrix = [
  ['Meter vs int', 'Meter', 'int', false],
  ['Meter vs Integer', 'Meter', 'Integer', false],
  ['Meter? vs Meter', 'Meter?', 'Meter', false],
  ['Meter? vs int', 'Meter?', 'int', true],
  ['Box<Meter> vs Box<Meter>', 'Box<Meter>', 'Box<Meter>', false],
  ['Box<Meter> vs Box<Int>', 'Box<Meter>', 'Box<Int>', true],
  ['Box<Meter> vs Box<Integer>', 'Box<Meter>', 'Box<Integer>', true],
  ['List<Meter> vs List<Meter>', 'List<Meter>', 'List<Meter>', false],
  ['List<Meter> vs List<Int>', 'List<Meter>', 'List<Int>', true],
  ['List<Meter?> vs List<Meter>', 'List<Meter?>', 'List<Meter>', false],
  ['Array<Meter> vs Meter[]', 'Array<Meter>', 'Meter[]', false],
  ['Array<Meter> vs Array<Int>', 'Array<Meter>', 'Array<Int>', true],
  ['Map<String,Meter> vs Map<String,Int>', 'Map<String, Meter>', 'Map<String, Int>', true],
  ['fn vs Function1<Meter,Unit>', '(Meter) -> Unit', 'Function1<Meter,Unit>', true],
  ['Box<Meter> vs Box<*>', 'Box<Meter>', 'Box<*>', false],
  ['Meter vs Tag', 'Meter', 'Tag', true],
]
for (const [label, left, right, expect] of matrix) row(label, String(differ(left, right)), String(expect))
flush()

/* -------------------------------------------------------------------------- */
/* §4 mangling —— 名字带 -<hash> 的 jar 会怎样                                */
/* -------------------------------------------------------------------------- */

header('[4] mangling — a jar whose name carries the -<hash> suffix')
counter += 1
const root4 = path.join(base, 'm' + String(counter))
const classes4 = path.join(base, 'mclasses' + String(counter))
await mkdir(classes4, { recursive: true })
const java4 = path.join(root4, 'src', 'main', 'java', 'demo')
await mkdir(java4, { recursive: true })
const takeSource = path.join(java4, 'Mangled.java')
await writeFile(takeSource, 'package demo;\n\npublic class Mangled {\n  public void take$abc1234(int m) {}\n}\n', 'utf8')
const javac = process.env.JAVA_HOME === undefined
  ? 'C:/Program Files/Java/jdk-25/bin/javac.exe'
  : path.join(process.env.JAVA_HOME, 'bin', 'javac.exe')
await run(existsSync(javac) ? javac : 'javac', ['-d', classes4, takeSource], { windowsHide: true })
const classFile = path.join(classes4, 'demo', 'Mangled.class')
const bytes = await readFile(classFile)
// `$` (0x24) → `-` (0x2d): same length, and the JVM allows `-` in a method name —
// which is exactly how Kotlin writes a mangled signature.
for (let i = 0; i < bytes.length; i += 1) if (bytes[i] === 0x24) bytes[i] = 0x2d
await writeFile(classFile, bytes)
const mangledJar = path.join(root4, 'mangled.jar')
await zipper.writeZip(mangledJar, [{ name: 'demo/Mangled.class', data: await readFile(classFile) }])
const mangledSurface = await apisurface.extractJarSurface(mangledJar)
const mangledType = mangledSurface.find((type) => type.name === 'Mangled')
row('jar member name', mangledType === undefined ? '(missing type)' : mangledType.members.map((m) => m.name + '(' + m.params.join(',') + ')').join(' '), 'take-<hash>(int)')

const kotlin5 = `package demo

@JvmInline value class Meter(val value: Int)

class Mangled {
    fun take(m: Meter) {}
    @JvmName("takeNamed") fun takeNamed(m: Meter) {}
}
`
const root5 = await project({ 'src/main/kotlin/demo/Mangled.kt': kotlin5 })
const compatResult = await forwardRun.runForward(
  forwardSchema.parseForwardArgs(
    { mode: 'api-compat', root: root5, compareWith: mangledJar },
    { cwd: base, enabled: true, engineering: true },
  ),
)
const breakingRows = compatResult.data?.tables?.find((table) => table.title === 'Breaking changes')?.rows ?? []
const additionRows = compatResult.data?.tables?.find((table) => table.title === 'Additions')?.rows ?? []
const breaking = breakingRows
const additions = additionRows
console.log('       breaking count:', compatResult.data?.breaking)
for (const table of compatResult.data?.tables ?? []) console.log('       table:', table.title, table.rows.length)
row('same source vs mangled jar', `breaking ${breaking.length}`, 'breaking 0')
if (breaking.length > 0) {
  for (const line of breaking) console.log('       breaking:', JSON.stringify(line))
}
if (additions.length > 0) {
  for (const line of additions) console.log('       added   :', JSON.stringify(line))
}


/* -------------------------------------------------------------------------- */
/* §5 补测：装箱位置的两侧拼写、折叠顺序的脆弱性、mangling 的成本             */
/* -------------------------------------------------------------------------- */

header('[5] extra — both sides of every boxing position, and how fragile the order is')
const more = [
  ['Box<Int> vs Box<Integer>', 'Box<Int>', 'Box<Integer>', false],
  ['List<Int> vs List<Integer>', 'List<Int>', 'List<Integer>', false],
  ['Array<Int> vs Integer[]', 'Array<Int>', 'Integer[]', false],
  ['Map<String, Meter?> vs Map<String, Meter>', 'Map<String, Meter?>', 'Map<String, Meter>', true],
  ['List<Meter?> vs List<Meter?>', 'List<Meter?>', 'List<Meter?>', false],
  ['Meter? vs Meter?', 'Meter?', 'Meter?', false],
  ['Array<Meter?> vs Meter[]', 'Array<Meter?>', 'Meter[]', true],
]
for (const [label, left, right, expect] of more) row(label, String(differ(left, right)), String(expect))
row('canonicalType(Meter?)', String(apisurface.canonicalType('Meter?', true)), 'Meter')
row('canonicalType(Box<Meter>)', String(apisurface.canonicalType('Box<Meter>', true)), 'Box<Meter>')
// `foldValueClass` is not exported; the table is what `typesDiffer` consults.
row('the table it folds with', [...valueClasses.entries()].map(([k, v]) => k + '=>' + v).join(' '), 'Meter=>Int Tag=>String UserId=>T')
flush()

// What would happen if the lookup stripped `?` first — the "obvious improvement"
// that would turn `Meter?` into the underlying type and lose a real break.
const naive = new Map(valueClasses)
naive.set('Meter?', valueClasses.get('Meter'))
row('naive fold(Meter?) then differ vs Meter',
    String(apisurface.typesDiffer('Meter?', 'Meter', naive)),
    'true (a boxed and an unboxed value class are different)')
flush()

header('summary')
console.log(`  mismatches against the expectation column: ${mismatches}`)