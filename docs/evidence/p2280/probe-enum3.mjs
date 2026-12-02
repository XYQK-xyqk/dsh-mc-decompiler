import { extractApi } from 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'

function show(language, relative, label, text) {
  const types = extractApi([{ relative, language, text }])
  console.log(
    `${label.padEnd(40)} ${JSON.stringify(types.map((type) => `${type.name}[${type.members.map((member) => member.name).join(' ')}]`))}`,
  )
}
const java = (label, text) => show('java', 'src/main/java/demo/E.java', label, text)
const kotlin = (label, text) => show('kotlin', 'src/main/kotlin/demo/E.kt', label, text)

java('annotated constant, one line', 'enum E { @Deprecated A, B; }')
java('annotated constant, property annotation', 'enum E { @Deprecated @SuppressWarnings("x") A, B; }')
java('nested call in arguments', 'enum E { A(Math.max(1, 2)), B; }')
java('three nested calls', 'enum E { A(new String[]{"a", "b"}[0].trim()), B; }')
java('generic call', 'enum E { A(java.util.List.<String>of("a")), B; }')
kotlin('annotated constant', 'enum class E {\n  @Deprecated("x") A,\n  B;\n  fun f() {}\n}')
kotlin('nested call in arguments', 'enum class E {\n  A(maxOf(1, 2)),\n  B;\n  fun f() {}\n}')
kotlin('named arguments', 'enum class E {\n  A(x = 1, y = 2),\n  B;\n  fun f() {}\n}')