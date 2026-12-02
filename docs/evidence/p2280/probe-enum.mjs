import { extractApi } from 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'

function shape(label, text) {
  const types = extractApi([{ relative: 'src/main/java/demo/E.java', language: 'java', text }])
  const described = types.map(
    (type) => `${type.name}[${type.kind}: ${type.members.map((member) => `${member.kind}:${member.name}(${member.params.join(',')})`).join(' ')}]`,
  )
  console.log(`${label.padEnd(34)} ${JSON.stringify(described)}`)
}

shape('plain constants', 'enum E { A, B; public void f() {} }')
shape('constant with args', 'enum E { A(1), B(2); public void f() {} }')
shape('greater-than in args', 'enum E { A(1 > 2 ? 1 : 0), B; public void f() {} }')
shape('less-than in args', 'enum E { A(1 < 2 ? 1 : 0), B; public void f() {} }')
shape('brace inside a string body', 'enum E { A { String s() { return "{"; } }, B; public void f() {} }')
shape('semicolon inside a string arg', 'enum E { A(";"), B; public void f() {} }')
shape('body with a method call', 'enum E { A { void g() {} }, B { void g() {} }; public void f() {} }')
shape('multi-line constants', 'enum E {\n  A(1),\n  B(2);\n  public void f() {}\n}')

const kotlin = (label, text) => {
  const types = extractApi([{ relative: 'src/main/kotlin/demo/E.kt', language: 'kotlin', text }])
  console.log(
    `${label.padEnd(34)} ${JSON.stringify(types.map((type) => `${type.name}[${type.kind}: ${type.members.map((member) => member.name).join(' ')}]`))}`,
  )
}
kotlin('kotlin enum', 'enum class E {\n  A, B;\n  fun f() {}\n}')
kotlin('kotlin enum with args', 'enum class E {\n  A(1), B(2);\n  fun f() {}\n}')
kotlin('kotlin enum with body', 'enum class E {\n  A { fun g() {} }, B;\n  fun f() {}\n}')