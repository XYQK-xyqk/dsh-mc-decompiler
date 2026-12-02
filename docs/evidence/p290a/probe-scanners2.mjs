// p290a pass 2 — residual failure classes after the per-line string/comment stripper.
// Read-only. Run: node docs/evidence/p290a/probe-scanners2.mjs
import { pathToFileURL } from 'node:url'

const base = pathToFileURL('D:/works/dsh-mc-decompiler/lib/').href
const { extractApi, canonicalType } = await import(base + 'forward/engineering/apisurface.js')

function membersOf(text, fqn = 'demo.Api') {
  const types = extractApi([{ relative: 'demo/Api.kt', absolute: 'demo/Api.kt', text, language: 'kotlin' }])
  const type = types.find((t) => t.fqn === fqn)
  return type === undefined ? [] : type.members
}

function run(label, text, fqn) {
  let out
  try {
    const list = membersOf(text, fqn)
    out = list.map((m) => `${m.kind}:${m.name}(${m.params.join(',')}):${m.type}`).join(' | ')
  } catch (error) {
    out = `THREW ${error.message}`
  }
  console.log(`  ${label}\n    → ${out === '' ? '(nothing)' : out}`)
  return out
}

console.log('§1 raw string：strip 逐行做，不跟踪 """ 跨行状态')
run(
  'A1 跨行 raw string 里单独一个 "{"（净 +1）',
  `package demo
class Api {
    val template: String = """
{
"""
    fun after(): Int = 1
}
`
)
run(
  'A2 跨行 raw string 里单独一个 "}"（净 -1）',
  `package demo
class Api {
    val template: String = """
}
"""
    fun after(): Int = 1
}
`
)
run(
  'A3 跨行 raw string 里有 "{" 与 "}"，数量相同（净 0，能过）',
  `package demo
class Api {
    val template: String = """
{ a }
"""
    fun after(): Int = 1
}
`
)

console.log('\n§2 注解里的字符串（KT_ANNOTATION 正则不认字符串里的括号）')
run(
  'B1 @JvmName("a)b")',
  `package demo
class Api {
    @JvmName("a)b")
    fun renamed(): Int = 1
}
`
)
run(
  'B2 @Suppress("unclosed (")',
  `package demo
class Api {
    @Suppress("unclosed (")
    fun after(): Int = 1
}
`
)

console.log('\n§3 可读拼写与比较拼写的分歧（项目符号数组）')
for (const spelling of ['Array<out (Int) -> Unit>', 'Array<out Foo>', 'Array<in Foo>', 'Array<*>']) {
  console.log(
    `  ${spelling.padEnd(26)} readable ${JSON.stringify(canonicalType(spelling))}  boxed ${JSON.stringify(canonicalType(spelling, true))}`
  )
}

console.log('\n§4 文件级扫描：一行里两个声明（单行花括号体外的第二种形态）')
run(
  'C1 class Api { fun a() = 1 }; top-level 函数同一行之后',
  `package demo
class Api { fun a(): Int = 1 }
fun loose(): Int = 2
`
)
run(
  'C2 两个单行类 + 顶层函数',
  `package demo
class One { fun a(): Int = 1 }
class Two { fun b(): Int = 2 }
fun loose(): Int = 3
`,
  'demo.loose'
)