/**
 * v2.2.0 前置探针 —— 「类内属性读成字段」到底影响多少条比较？
 *
 * 问题：`apisurface.ts` 的 `extractKotlin` 在 `receiver === ''`（成员属性）时直接
 * 产出一条 `kind: 'field'` 的成员；而 JVM 上 `val id: String` 的公开表面是
 * `getId()`，字段本身是 private、根本不在表面里。于是「 Kotlin 源码 vs 它自己的
 * jar」会为每条属性报一对 removed + added。
 *
 * 本探针只读不写：不编译 Kotlin（本机无 kotlinc），jar 侧用等价 Java 类由 javac
 * 产出，用来证明「消费方真的只链接 getter」。Kotlin 那半边的结论标注为推断。
 *
 * 跑法（从 D:/works）：
 *   node docs/evidence/p220/probe-v220.mjs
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
const repo = path.resolve(here, '..', '..', '..')
const libUrl = pathToFileURL(path.join(repo, 'lib') + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const apisurface = await load('forward/engineering/apisurface.js')
const shared = await load('forward/engineering/shared.js')
const forwardSchema = await load('forward/schema.js')
const forwardRun = await load('forward/run.js')
const zipper = await load('core/zipper.js')

const base = await mkdtemp(path.join(os.tmpdir(), 'probe-v220-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

let mismatches = 0
const rows = []
function row(label, value, expect) {
  const ok = expect === undefined || value === expect
  if (!ok) mismatches += 1
  rows.push(`  ${ok ? ' ' : '!'} ${label.padEnd(34)} ${value}${expect === undefined ? '' : `   (expect ${expect})`}`)
}
function header(text) {
  console.log(`\n${text}`)
}
function flush() {
  console.log(rows.join('\n'))
  rows.length = 0
}

let counter = 0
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

const KOTLIN = `package demo

class Holder {
    val id: String
    var count: Int
    val isOpen: Boolean
    var isReady: Boolean
    private val secret: String
    internal var cache: Int
    lateinit var name: String
    @JvmField val tag: String
    @get:JvmName("fetchId") val remoteId: String
    companion object {
        const val MAX = 3
    }
}
`

const JAVA = `package demo;

public class Holder {
  private final String id;
  private int count;
  private boolean isOpen;
  private boolean isReady;
  private String secret;
  private int cache;
  private String name;
  public String tag;
  private String remoteId;

  public static final int MAX = 3;

  public Holder() { this.id = ""; }

  public String getId() { return id; }
  public int getCount() { return count; }
  public void setCount(int value) { count = value; }
  public boolean isOpen() { return isOpen; }
  public boolean isReady() { return isReady; }
  public void setReady(boolean value) { isReady = value; }
  public String getName() { return name; }
  public void setName(String value) { name = value; }
  public String fetchId() { return remoteId; }
}
`

/** Compile Java sources of a project and pack the classes. */
async function buildJar(root, jarPath) {
  const sourceRoot = path.join(root, 'src', 'main', 'java')
  counter += 1
  const classes = path.join(base, 'classes' + String(counter))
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

const kotlinRoot = await project({ 'src/main/kotlin/demo/Holder.kt': KOTLIN })
const kotlinTypes = apisurface.extractApi(await shared.projectSources(kotlinRoot, 100, undefined))
const kotlinHolder = kotlinTypes.find((type) => type.fqn === 'demo.Holder')

header('[1] 今天的读法：成员属性产出什么')
if (kotlinHolder === undefined) {
  console.log('  !! demo.Holder 没读出来；读到的类型：' + kotlinTypes.map((type) => type.fqn).join(', '))
  process.exit(1)
}
for (const member of kotlinHolder.members) {
  const key = apisurface.memberKey(member)
  row(`${key}`, `${member.kind}/${member.type === '' ? '(unknown)' : member.type}/${member.visibility}${member.jvmStatic === true ? '/static' : ''}${member.value === undefined ? '' : `/value=${member.value}`}`)
}
flush()
console.log(`  成员数 ${kotlinHolder.members.length}，其中 field ${kotlinHolder.members.filter((m) => m.kind === 'field').length} / method ${kotlinHolder.members.filter((m) => m.kind === 'method').length}`)

header('[2] 消费方真的链接到什么：等价 Java 类 + javac + extractJarSurface')
const javaRoot = await project({ 'src/main/java/demo/Holder.java': JAVA })
const jarPath = await buildJar(javaRoot, path.join(base, 'holder.jar'))
const jarTypes = await apisurface.extractJarSurface(jarPath)
const jarHolder = jarTypes.find((type) => type.fqn === 'demo.Holder')
if (jarHolder === undefined) {
  console.log('  !! jar 里没读到 demo.Holder；读到：' + jarTypes.map((type) => type.fqn).join(', '))
  process.exit(1)
}
for (const member of jarHolder.members) rows.push(`  ${apisurface.memberKey(member).padEnd(44)} ${member.kind}/${member.type}`)
console.log(rows.join('\n'))
rows.length = 0
console.log(`  成员数 ${jarHolder.members.length}：字段里只有 @JvmField / const 那两个（tag、MAX），其余全是方法`)

header('[3] 今天把「Kotlin 源码」对「它自己的 jar」比：误报多少条')
const report = await forwardRun.runForward(
  forwardSchema.parseForwardArgs({ mode: 'api-compat', root: kotlinRoot, compareWith: jarPath }, { cwd: base, enabled: true, engineering: true }),
)
const breaking = Number(report.data?.breaking ?? 0)
const table = report.data?.tables?.find((entry) => entry.title === 'Breaking changes')
const removed = report.data?.tables?.find((entry) => entry.title === 'Removed members')
const added = report.data?.tables?.find((entry) => entry.title === 'Added members')
row('breaking', breaking)
row('removed 行', removed?.rows?.length ?? 0)
row('added 行', added?.rows?.length ?? 0)
row('表的张数', report.data?.tables?.length ?? 0)
flush()
for (const entry of [removed, added]) {
  if (entry === undefined) continue
  console.log(`  ${entry.title}：`)
  for (const line of entry.rows ?? []) console.log('    ' + JSON.stringify(line))
}
void table

header('[4] 修好之后 key 能不能对上（不改源码，只对拍 memberKey）')
const jarKeys = new Set(jarHolder.members.map((member) => apisurface.memberKey(member)))
const expected = [
  ['id (val)', 'method:getId()'],
  ['count (var)', 'method:getCount()'],
  ['count (var) setter', 'method:setCount(int)'],
  ['isOpen (val)', 'method:isOpen()'],
  ['isReady (var)', 'method:isReady()'],
  ['isReady (var) setter', 'method:setReady(boolean)'],
  ['name (lateinit var)', 'method:getName()'],
  ['name (lateinit var) setter', 'method:setName(java.lang.String)'],
  ['@get:JvmName("fetchId") remoteId', 'method:fetchId()'],
  ['@JvmField tag', 'field:tag'],
  ['const MAX (companion)', 'field:MAX'],
]
for (const [label, key] of expected) {
  const hit = jarKeys.has(key) || [...jarKeys].some((candidate) => candidate.split('(')[0] === key.split('(')[0])
  row(label, hit ? 'jar 里对得上' : `jar 里没有 ${key}`, 'jar 里对得上')
}
flush()
console.log('  jar 的 key 清单：' + [...jarKeys].join('  '))

header('[5] 仓库内的爆炸半径（grep，估算）')
const testDir = path.join(repo, 'test')
const testFiles = (await readdir(testDir)).filter((name) => name.endsWith('.mjs')).sort()
const propertyLine = /^[ \t]+(?:@[\w:]+(?:\([^)]*\))?[ \t]+)?(?:public |private |protected |internal |override |open |const |lateinit )*(?:val|var) [A-Za-z_]\w*/gm
const fieldAssertion = /kind: 'field'|\.kind === 'field'|'field'/g
for (const name of testFiles) {
  const text = await readFile(path.join(testDir, name), 'utf8')
  const properties = (text.match(propertyLine) ?? []).length
  const fields = (text.match(fieldAssertion) ?? []).length
  if (properties === 0 && fields === 0) continue
  rows.push(`  ${name.padEnd(24)} 缩进的 val/var ${String(properties).padStart(3)} 处   'field' 断言 ${String(fields).padStart(2)} 处`)
}
console.log(rows.join('\n'))
rows.length = 0
const srcText = await readFile(path.join(repo, 'src/forward/engineering/apisurface.ts'), 'utf8')
row('src 里 kind: \'field\' 的产生点', (srcText.match(/kind: 'field'/g) ?? []).length)
flush()

header('结论')
console.log(`  · 不达预期处：${mismatches}`)
console.log('  · 具体见上表；jar 侧只用 getter 才算「消费方真看到的表面」')