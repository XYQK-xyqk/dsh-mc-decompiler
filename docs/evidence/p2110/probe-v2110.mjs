/**
 * v2.11.0 (A 档) — 探针：整文件 tokenize + 掩码。
 *
 * 只读 lib/，不写任何仓库文件。
 *
 * §1  现状：R1/R2（跨行 raw string 里的孤立花括号）与两个已知缺口（R3 注解、
 *     R4 单行体），加上 8 条「必须保持正确」的守卫。
 * §2  掩码器的等价性与不变量：逐行与旧 stripStringsAndComments 一致、长度不变、
 *     行数不变、块注释不再靠 `endsWith('/*')` 猜。
 *
 * 跑法（从 D:/works）：node docs/evidence/p2110/probe-v2110.mjs
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..', '..', '..')
const libRoot = path.join(repo, 'lib')
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const apisurface = await load('forward/engineering/apisurface.js')
const javasource = await load('toolkit/javasource.js')

let maskModule
try {
  maskModule = await load('toolkit/mask.js')
} catch {
  maskModule = undefined
}

const write = (text) => process.stdout.write(text + '\n')

/** 读一份源码，返回 类型名 → 成员名列表。 */
function surface(language, text) {
  const types = apisurface.extractApi([{ path: 'demo/Probe.kt', relative: 'demo/Probe.kt', text, language }])
  // `name` 是短名，`fqn` 才是带包名的全名 —— 按 name 找会永远空。
  return types.map((type) => `${type.fqn ?? type.name}[${type.members.map((member) => member.name).join(' ')}]`)
}

const cases = [
  {
    id: 'R1',
    note: '跨行 raw string 里单独一个 {',
    language: 'kotlin',
    text: 'package demo\n\nobject Text {\n    val open = """\n        if (x) {\n        """\n\n    fun after(): Int = 1\n}\n',
    expect: ['demo.Text[getOpen after]'],
  },
  {
    id: 'R2',
    note: '跨行 raw string 里单独一个 }',
    language: 'kotlin',
    text: 'package demo\n\nobject Text {\n    val close = """\n        }\n        """\n\n    fun after(): Int = 1\n}\n',
    expect: ['demo.Text[getClose after]'],
  },
  {
    id: 'R3',
    note: '注解字符串里有 )（B 档才收）',
    language: 'kotlin',
    text: 'package demo\n\nclass Renamed {\n    @get:JvmName("a)b")\n    val name: String = "n"\n}\n',
    expect: ['demo.Renamed[a)b]'],
  },
  {
    id: 'R4',
    note: '单行类体的成员（B 档才收）',
    language: 'kotlin',
    text: 'package demo\n\nclass One { fun a(): Int = 1 }\n',
    expect: ['demo.One[a]'],
  },
  {
    id: 'G1',
    note: '守卫：一行体里的 "}"',
    language: 'kotlin',
    text: 'package demo\n\nclass G1 {\n    fun x(): String { return "}" }\n}\n',
    expect: ['demo.G1[x]'],
  },
  {
    id: 'G2',
    note: '守卫：默认参数里的 "("',
    language: 'kotlin',
    text: 'package demo\n\nclass G2 {\n    fun y(text: String = "("): Int = 1\n}\n',
    expect: ['demo.G2[y]'],
  },
  {
    id: 'G3',
    note: '守卫：字符字面量 \'{\'',
    language: 'kotlin',
    text: "package demo\n\nclass G3 {\n    fun c(): Char = '{'\n}\n",
    expect: ['demo.G3[c]'],
  },
  {
    id: 'G4',
    note: '守卫：跨行 raw string，括号成对',
    language: 'kotlin',
    text: 'package demo\n\nclass G4 {\n    val t = """\n        { }\n        """\n\n    fun after(): Int = 2\n}\n',
    expect: ['demo.G4[getT after]'],
  },
  {
    id: 'G5',
    note: '守卫：行注释里的 ) 与 {',
    language: 'kotlin',
    text: 'package demo\n\nclass G5 {\n    // a ) { brace\n    fun z(): Int = 1\n}\n',
    expect: ['demo.G5[z]'],
  },
  {
    id: 'G6',
    note: '守卫：块注释里的 <',
    language: 'kotlin',
    text: 'package demo\n\nclass G6 {\n    /* <T> */\n    fun w(): Int = 1\n}\n',
    expect: ['demo.G6[w]'],
  },
  {
    id: 'G7',
    note: '守卫：Kotlin 嵌套块注释',
    language: 'kotlin',
    text: 'package demo\n\nclass G7 {\n    /* outer /* inner */ still comment */\n    fun v(): Int = 1\n}\n',
    expect: ['demo.G7[v]'],
  },
  {
    id: 'G8',
    note: '守卫：转义引号',
    language: 'kotlin',
    text: 'package demo\n\nclass G8 {\n    fun q(): String = "a\\"b{"\n}\n',
    expect: ['demo.G8[q]'],
  },
  {
    id: 'G9',
    note: '守卫：Java 文本块里单独一个 {',
    language: 'java',
    text: 'package demo;\n\npublic class J1 {\n    String t = """\n        {\n        """;\n\n    public int after() { return 1; }\n}\n',
    expect: ['demo.J1[after]'],
  },
]

write('§0 A 档要动的两件事')
write('  · 词法只做一次，跨行状态由扫描器自己记，不再靠 endsWith("/*") 猜')
write('  · 掩码保持逐字符等长，所有基于 indexOf / slice 的下游代码不必改')

write('')
write('§1 现状读数（期望列 = A 档之后应当成立的样子）')
let miss = 0
for (const item of cases) {
  const got = surface(item.language, item.text)
  const ok = JSON.stringify(got) === JSON.stringify(item.expect)
  if (!ok) miss += 1
  write(`  ${ok ? 'ok  ' : 'MISS'} ${item.id}  ${item.note}`)
  write(`       got    ${JSON.stringify(got)}`)
  if (!ok) write(`       expect ${JSON.stringify(item.expect)}`)
}
write(`  —— ${cases.length - miss}/${cases.length} 符合期望，${miss} 条 MISS`)

write('')
write('§2 掩码器：等价性与不变量')
if (maskModule === undefined) {
  write('  PENDING lib/toolkit/mask.js 还不存在（本段要在实现后复跑）')
} else {
  const ordinary = [
    'package demo',
    '',
    'class Plain {',
    '    val name: String = "plain"',
    '    fun pick(text: String = "(", n: Int = 1): String { return text }',
    '    val c: Char = \'x\'',
    '    // a comment ) with { brace',
    '    /* block <T> */ fun after(): Int = 1',
    '}',
    '',
  ]
  const masked = maskModule.maskSourceLines(ordinary.join('\n'), { nestedBlockComments: true })
  let differs = 0
  for (let index = 0; index < ordinary.length; index += 1) {
    const old = javasource.stripStringsAndComments(ordinary[index], { inBlockComment: false })
    if (masked[index] !== old) {
      differs += 1
      write(`  DIFF line ${index + 1}`)
      write(`       old  ${JSON.stringify(old)}`)
      write(`       new  ${JSON.stringify(masked[index])}`)
    }
  }
  write(`  等价性：普通代码 ${ordinary.length - differs}/${ordinary.length} 行与旧实现逐字相同`)

  const raw = 'val open = """\n    { lone\n    """\nfun after(): Int = 1'
  const maskedRaw = maskModule.maskSourceLines(raw, { nestedBlockComments: true })
  const lines = raw.split(/\r?\n/)
  const sameCount = maskedRaw.length === lines.length
  const sameLength = lines.every((line, index) => (maskedRaw[index] ?? '').length === line.length)
  write(`  行数不变 ${sameCount}；逐行等长 ${sameLength}`)
  write(`  raw string 内的括号已抹平 ${!maskedRaw[1].includes('{')}`)

  const nested = maskModule.maskSourceLines('/* outer /* inner */ still */ val x: Int = 1', { nestedBlockComments: true })
  write(`  嵌套块注释整体抹掉 ${!nested[0].includes('still')}`)

  const flat = maskModule.maskSourceLines('/* outer /* inner */ val y: Int = 1', { nestedBlockComments: false })
  write(`  Java 语义（不嵌套）在第一个 */ 结束 ${flat[0].includes('val y')}`)
}