import { extractApi } from 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'

const shapes = [
  ['kotlin class, brace on next line', 'C.kt', ['package demo', 'class C', '{', '  fun f() {}', '}'].join('\n')],
  ['kotlin object', 'O.kt', ['package demo', 'object O', '{', '  fun g() {}', '}'].join('\n')],
  ['kotlin interface', 'I.kt', ['package demo', 'interface I', '{', '  fun h(): Int', '}'].join('\n')],
  ['kotlin enum', 'E.kt', ['package demo', 'enum class E', '{', '  A, B;', '  fun f() {}', '}'].join('\n')],
  ['kotlin supertype on next line', 'S.kt', ['package demo', 'class S', '  : Base()', '{', '  fun f() {}', '}'].join('\n')],
  [
    'kotlin ctor + supertype + allman',
    'T.kt',
    ['package demo', 'class T(', '  val a: Int,', ')', '  : Base()', '{', '  fun f(): Int = a', '}'].join('\n'),
  ],
  ['kotlin data class empty body', 'D.kt', ['package demo', 'data class D(val a: Int)', '{', '}'].join('\n')],
  [
    'kotlin nested allman',
    'N.kt',
    ['package demo', 'class NA', '{', '  class NB', '  {', '    fun f() {}', '  }', '}'].join('\n'),
  ],
  ['java Allman', 'J.java', ['package demo;', 'public class J', '{', '  public void f() {}', '}'].join('\n')],
  ['control: same-line brace', 'K.kt', ['package demo', 'class K {', '  fun f() {}', '}'].join('\n')],
  ['control: allman field + method', 'M.java', ['package demo;', 'public class M', '{', '  private int x;', '  public int getX() { return x; }', '}'].join('\n')],
  ['control: kotlin property allman', 'P.kt', ['package demo', 'class P {', '  val x: Int', '    get() = 1', '  fun f() {}', '}'].join('\n')],
]

let index = 0
for (const [label, relative, text] of shapes) {
  index += 1
  const types = await extractApi([{ relative: `src/main/kotlin/demo/${relative}`, text }], {
    language: relative.endsWith('.java') ? 'java' : 'kotlin',
  })
  const rendered = types.map(
    (type) => `${type.name}[${type.kind}${type.supertypes.length > 0 ? ` super=${type.supertypes.join('+')}` : ''}: ${type.members.map((member) => `${member.name}()`).join(' ')}]`,
  )
  console.log(`${String(index).padStart(2)}. ${label.padEnd(38)} ${JSON.stringify(rendered)}`)
}