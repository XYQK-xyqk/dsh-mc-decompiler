// p290a — measure which source constructs the char-loop scanners mis-read.
// Read-only: nothing under src/ is touched. Run: node docs/evidence/p290a/probe-scanners.mjs
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire('D:/works/dsh-mc-decompiler/package.json')
const base = pathToFileURL('D:/works/dsh-mc-decompiler/lib/').href
const { extractApi, canonicalType } = await import(base + 'forward/engineering/apisurface.js')

function kotlin(text, name = 'demo/Api.kt') {
  return extractApi([
    { relative: name, absolute: name, text, language: 'kotlin' },
  ])
}

function members(types) {
  const type = types.find((t) => t.fqn === 'demo.Api')
  return type === undefined ? [] : type.members
}

function show(label, types) {
  const list = members(types)
  const rendered = list.map((m) => `${m.kind}:${m.name}(${m.params.join(',')}):${m.type}`).join(' | ')
  console.log(`  ${label}\n    → ${rendered === '' ? '(nothing)' : rendered}`)
  return rendered
}

const rows = []
function measure(id, label, text, expect) {
  let got
  try {
    got = show(label, kotlin(text))
  } catch (error) {
    got = `THREW ${error.message}`
    console.log(`  ${label}\n    → ${got}`)
  }
  const ok = got === expect
  rows.push({ id, label, ok, got, expect })
}

console.log('§1 字符串字面量里的括号/花括号（matchingBrace / parenBalance 看不见引号）')
measure(
  'S1',
  'one-line body 里的 "}" 字符串',
  `package demo
class Api {
    fun tag(): String = "}"
    fun after(): String = "keep"
}
`,
  'method:tag():String | method:after():String'
)
measure(
  'S2',
  '默认参数里的 "(" 字符串',
  `package demo
class Api {
    fun greet(prefix: String = "("): String = prefix
    fun after(): Int = 1
}
`,
  'method:greet(String):String | method:after():Int'
)
measure(
  'S3',
  '字符字面量 \'{\'',
  `package demo
class Api {
    fun brace(): Char = '{'
    fun after(): Int = 1
}
`,
  'method:brace():Char | method:after():Int'
)
measure(
  'S4',
  'raw string """…{…}…""" 里的花括号',
  `package demo
class Api {
    val template: String = """
{ not a block }
"""
    fun after(): Int = 1
}
`,
  'method:getTemplate():String | method:after():Int'
)

console.log('\n§2 注释里的括号/尖括号')
measure(
  'S5',
  '行注释里的 ")" 与 "{"',
  `package demo
class Api {
    // closes with ) and opens with {
    fun after(): Int = 1
}
`,
  'method:after():Int'
)
measure(
  'S6',
  '块注释里的 "<" 会让 matchingAngle 走偏',
  `package demo
class Api {
    /* List<String */
    fun take(items: List<Int>): Int = 1
}
`,
  'method:take(List<Int>):Int'
)

console.log('\n§3 尖括号与箭头')
measure(
  'S7',
  '泛型实参里嵌函数类型 (Int) -> String',
  `package demo
class Api {
    fun take(fn: List<(Int) -> String>): Int = 1
}
`,
  'method:take(List<(Int) -> String>):Int'
)
measure(
  'S8',
  'when 分支里的 "->" 字符串',
  `package demo
class Api {
    fun pick(n: Int): String = when (n) {
        1 -> "->"
        else -> "x"
    }
}
`,
  'method:pick(Int):String'
)

console.log('\n§4 注解参数与默认值')
measure(
  'S9',
  '注解名里带点与参数里的括号（@JvmName("a)b")）',
  `package demo
class Api {
    @JvmName("a)b")
    fun renamed(): Int = 1
}
`,
  'method:a)b():Int'
)
measure(
  'S10',
  '默认值里含逗号的调用',
  `package demo
class Api {
    fun make(size: Int = max(1, 2)): Int = size
}
`,
  'method:make(Int):Int'
)

console.log('\n§5 纯类型字符串（不经文件扫描，只经 canonicalType）')
for (const [spelling, expect] of [
  ['List<(Int) -> String>', 'List<(Int) -> String>'],
  ['Map<String, (Int, Int) -> Unit>', 'Map<String, (Int, Int) -> Unit>'],
  ['(Int) -> (String) -> Unit', '(Int) -> (String) -> Unit'],
  ['Array<out (Int) -> Unit>', 'Array<(Int) -> Unit>'],
]) {
  const got = canonicalType(spelling)
  const ok = got === expect
  rows.push({ id: 'T', label: `canonicalType(${spelling})`, ok, got, expect })
  console.log(`  canonicalType(${spelling})\n    → ${got}${ok ? '' : `   ✗ expected ${expect}`}`)
}

const bad = rows.filter((r) => !r.ok)
console.log(`\n== ${rows.length - bad.length}/${rows.length} as intended`)
for (const r of bad) {
  console.log(`  ✗ [${r.id}] ${r.label}\n      got      ${r.got}\n      expected ${r.expect}`)
}