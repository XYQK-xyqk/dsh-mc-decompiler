import { extractApi } from 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'

const shape = (label, lines, language = 'kotlin') => ({
  label,
  relative: language === 'java' ? 'src/main/java/demo/S.java' : 'src/main/kotlin/demo/S.kt',
  language,
  text: lines.join('\n'),
})

const shapes = [
  shape('property: type on next line', ['package demo', 'class A {', '  val x', '    : Int = 1', '}']),
  shape('property: no initialiser, getter next', ['package demo', 'class B {', '  val y', '    : String', '    get() = "y"', '}']),
  shape('property: var with setter', ['package demo', 'class C {', '  var z', '    : Int = 0', '    set(value) { field = value }', '}']),
  shape('property: generic type next line', ['package demo', 'class D {', '  val items', '    : List<String> = emptyList()', '  fun f() {}', '}']),
  shape('property: nullable next line', ['package demo', 'class E {', '  val maybe', '    : String? = null', '}']),
  shape('property: tab indent, double change', ['package demo', 'class F {', '  val one', '    : Int = 1', '  val two', '    : Int = 2', '  fun g() {}', '}']),
  shape('top-level property: type next line', ['package demo', 'val top', '    : Int = 7']),
  shape('top-level const: type next line', ['package demo', 'const val LIMIT', '    : Int = 3']),
  shape('function: return type next line', ['package demo', 'fun f()', '    : Int = 1']),
  shape('function: return type next line, block body', ['package demo', 'fun g()', '    : Int {', '  return 1', '}']),
  shape('interface property: type next line', ['package demo', 'interface I {', '  val v', '    : Int', '}']),
  shape('property next to a type with allman brace', ['package demo', 'class H {', '  val n', '    : Int = 0', '}', 'class T', '{', '  fun t() {}', '}']),
  shape('property inside allman class', ['package demo', 'class K', '{', '  val m', '    : Int = 0', '  fun k() {}', '}']),
  shape('java field: type on next line', ['package demo;', 'public class J {', '  private int count', '    = 1;', '  public int getCount() { return count; }', '}'], 'java'),
]

const render = (types) =>
  types.map(
    (type) =>
      `${type.fqn}[${type.kind}: ${type.members
        .map((member) => `${member.kind}/${member.name}:${member.type}`)
        .join(' ')}]`,
  )

let index = 0
for (const item of shapes) {
  index += 1
  const types = await extractApi([{ relative: item.relative, language: item.language, text: item.text }])
  console.log(`${String(index).padStart(2)}. ${item.label}`)
  console.log(`    ${JSON.stringify(render(types))}`)
}