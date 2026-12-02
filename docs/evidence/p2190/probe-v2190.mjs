// Probe for v2.19.0: supertype clause boundaries, Java heads and Kotlin heads.
// Run from the repository root: node docs/evidence/p2190/probe-v2190.mjs
const lib = 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'
const { extractApi } = await import(lib)

const java = (name, text) => {
  const api = extractApi([{ relative: `src/main/java/demo/${name}.java`, text, language: 'java' }])
  return JSON.stringify(api[0]?.supertypes)
}
const kotlin = (name, text) => {
  const api = extractApi([{ relative: `src/main/kotlin/demo/${name}.kt`, text, language: 'kotlin' }])
  return JSON.stringify(api[0]?.supertypes)
}

const cases = [
  ['java record, no clause', () => java('R', 'package demo;\npublic record R(int a, String b) {\n}\n')],
  ['java record, interface', () => java('P', 'package demo;\npublic record P<T>(T first, T second) implements Comparable<P<T>> {\n}\n')],
  ['java bounded param + iface', () => java('Repo', 'package demo;\npublic class Repo<T extends Comparable<T>> implements Store<T> {\n}\n')],
  ['java extends + two ifaces', () => java('Wide', 'package demo;\npublic class Wide extends Base<String, Integer> implements Runnable, Comparable<Wide> {\n}\n')],
  ['java enum interfaces', () => java('E', 'package demo;\npublic enum E implements Runnable, Comparable<E> {\n A, B;\n}\n')],
  ['kotlin type param + call + iface', () => kotlin('K', 'package demo\n\nclass K<T : Comparable<T>> : Base<T>(), Other {\n}\n')],
  ['kotlin delegation + call', () => kotlin('D', 'package demo\n\nclass D : Base by helper, Other() {\n}\n')],
  ['kotlin interface list', () => kotlin('I', 'package demo\n\ninterface I<T> : Base<T>, Other {\n}\n')],
  ['kotlin generic supertype', () => kotlin('G', 'package demo\n\nclass G : Map<String, Int>(), Other {\n}\n')],
  ['kotlin private constructor', () => kotlin('P', 'package demo\n\nclass P private constructor(val x: Int) : Base(x) {\n}\n')],
  ['kotlin no supertypes', () => kotlin('Q', 'package demo\n\nclass Q(val x: Int) {\n}\n')],
]

for (const [label, run] of cases) {
  let value
  try {
    value = run()
  } catch (error) {
    value = `THREW ${error?.message ?? error}`
  }
  console.log(label.padEnd(32), value)
}