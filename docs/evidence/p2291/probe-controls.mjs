import { extractApi } from 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'

const cases = [
  ['property same line', ['package demo', 'class A {', '  val x: Int = 1', '}']],
  ['property type next line', ['package demo', 'class A {', '  val x', '    : Int = 1', '}']],
  ['generic property same line', ['package demo', 'class B {', '  val items: List<String> = emptyList()', '}']],
  ['generic property type next line', ['package demo', 'class B {', '  val items', '    : List<String> = emptyList()', '}']],
  ['param-style property same line', ['package demo', 'class C(val a: Int)']],
  ['fun same line', ['package demo', 'fun f(): Int = 1']],
  ['fun return type next line', ['package demo', 'fun f()', '    : Int = 1']],
  ['const same line', ['package demo', 'const val LIMIT: Int = 3']],
  ['const type next line', ['package demo', 'const val LIMIT', '    : Int = 3']],
  ['interface property same line', ['package demo', 'interface I {', '  val v: Int', '}']],
  ['interface property next line', ['package demo', 'interface I {', '  val v', '    : Int', '}']],
]

for (const [label, lines] of cases) {
  const types = await extractApi([{ relative: 'src/main/kotlin/demo/S.kt', language: 'kotlin', text: lines.join('\n') }])
  const rendered = types.map((type) => `${type.fqn}: ${type.members.map((m) => `${m.kind}/${m.name}:${m.type}`).join(' ')}`)
  console.log(`${label.padEnd(32)} ${JSON.stringify(rendered)}`)
}