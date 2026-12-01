/**
 * v2.18.0 — the last splitter that counted angle brackets moves onto `scan.ts`.
 *
 * `apisurface.ts` kept a private `splitTopLevel()` that counted `<`, `(` and `[`
 * over the raw text, with no masking. It was the last copy of that loop in the
 * repository, and it served sixteen call sites: subtype clauses, type-parameter
 * lists, enum constant lists, constructor arguments. This suite pins the switch
 * that replaced it (an explicit `angles` option on the shared splitter) and the
 * behaviour of the call sites themselves.
 *
 * What this release does *not* claim: no answer moved. `scripts/snapshot-parser.mjs`
 * compares all 421 corpus source sets and their 614 types against the v2.11.0
 * baseline, and the digest is identical before and after — that is the point of
 * the change, not a side effect.
 */

import path from 'node:path'

process.env.MC_WORKSPACE_HOME ??= path.join(path.sep, 'tmp', 'mc-workspace-v2180')

async function load(relative) {
  return import(new URL(`../lib/${relative}`, import.meta.url).href)
}

const scan = await load('toolkit/scan.js')
const apisurface = await load('forward/engineering/apisurface.js')

let passed = 0
let failed = 0

function assert(condition, message) {
  if (condition) {
    passed += 1
    process.stdout.write(`  ok   ${message}\n`)
    return
  }
  failed += 1
  process.stdout.write(`  FAIL ${message}\n`)
}

function check(message, actual, expected) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${message} — got ${JSON.stringify(actual)}`)
}

function surface(text, language, name) {
  return apisurface.extractApi([
    { relative: `src/main/${language === 'kotlin' ? 'kotlin' : 'java'}/demo/${name}`, text, language },
  ])
}

process.stdout.write('\n[1] angle brackets are not brackets unless asked\n')
check('a generic list splits on its own comma', scan.splitAtTopLevel('Map<String, Integer>', ','), ['Map<String', ' Integer>'])
check('a nested generic splits too', scan.splitAtTopLevel('Map<String, List<Integer>>', ','), ['Map<String', ' List<Integer>>'])
check('parentheses still hold their commas', scan.splitAtTopLevel('(a, b)', ','), ['(a, b)'])

process.stdout.write('\n[2] with angles on, a type list stays one part\n')
check('a generic list is one part', scan.splitAtTopLevel('Map<String, Integer>', ',', { angles: true }), ['Map<String, Integer>'])
check('a nested generic is one part', scan.splitAtTopLevel('Map<String, List<Integer>>', ',', { angles: true }), ['Map<String, List<Integer>>'])
check('two generic parameters still split', scan.splitAtTopLevel('Map<String, Integer>, List<Foo>', ',', { angles: true }), ['Map<String, Integer>', ' List<Foo>'])
check('a plain pair still splits', scan.splitAtTopLevel('a, b', ',', { angles: true }), ['a', ' b'])

process.stdout.write('\n[3] an arrow is not a closing angle\n')
check('a lambda arrow does not stop the split', scan.splitAtTopLevel('(a) -> b, c', ',', { angles: true }), ['(a) -> b', ' c'])
check('a greater-or-equal does not stop the split', scan.splitAtTopLevel('x >= 1, y', ',', { angles: true }), ['x >= 1', ' y'])
check('an arrow inside a generic argument still closes the generic', scan.splitAtTopLevel('(a) -> List<Int>, b', ',', { angles: true }), ['(a) -> List<Int>', ' b'])

process.stdout.write('\n[4] the text is masked before it is counted\n')
check('a comma inside a string is not a separator', scan.splitAtTopLevel('"a, b"', ','), ['"a, b"'])
check('a comma inside a comment is not a separator', scan.splitAtTopLevel('/* a, b */ c', ','), ['/* a, b */ c'])
check('the literal survives into the part', scan.splitAtTopLevel('"a, b", c', ','), ['"a, b"', ' c'])

process.stdout.write('\n[5] the sixteen call sites still read their lists\n')
const enumType = surface(
  `package demo;

public enum Kind {
  RED("r, red"),
  GREEN("g"),
  BLUE;

  private final String label;
  Kind() { this.label = ""; }
  Kind(String label) { this.label = label; }
}
`,
  'java',
  'Kind.java',
).find((type) => type.name === 'Kind')
check('a comma inside a constant argument does not split the constant list', enumType?.members.filter((member) => member.kind === 'field').map((member) => member.name), ['RED', 'GREEN', 'BLUE'])

const trailing = surface(
  `package demo;

public enum Flag {
  ON,
  OFF,
}
`,
  'java',
  'Flag.java',
).find((type) => type.name === 'Flag')
check('a trailing comma produces no blank constant', trailing?.members.map((member) => member.name), ['ON', 'OFF'])

const generic = surface(
  `package demo;

public class Holder {
  public void take(java.util.Map<String, Integer> first, java.util.List<Foo> second, int third) {}
}
`,
  'java',
  'Holder.java',
).find((type) => type.name === 'Holder')
check('a signature splits into three parameters', generic?.members.find((member) => member.name === 'take')?.params, ['Map<String,Integer>', 'List<Foo>', 'int'])

const superTypes = surface(
  `package demo;

public class Wide extends Base<String, Integer> implements Runnable, Comparable<Wide> {
  public void run() {}
}
`,
  'java',
  'Wide.java',
).find((type) => type.name === 'Wide')
check('a subtype clause splits on its own commas', superTypes?.supertypes, ['Base<String,Integer>', 'Runnable', 'Comparable<Wide>'])

const typeParams = surface(
  `package demo

class P {
  fun <K : Comparable<K>, V> pairOf(first: K, second: V): Pair<K, V> = Pair(first, second)
}
`,
  'kotlin',
  'P.kt',
).find((type) => type.name === 'P')
check('a bounded type parameter list does not drop the member', typeParams?.members.map((member) => member.name), ['pairOf'])
check('the member keeps both of its parameters', typeParams?.members[0]?.params, ['K', 'V'])

process.stdout.write('\n[6] a dropped interface is a breaking change nobody sees\n')
const interfaces = surface(
  `package demo;

public class Impl implements Runnable, Comparable<Impl>, AutoCloseable {
  public void run() {}
  public int compareTo(Impl other) { return 0; }
  public void close() {}
}
`,
  'java',
  'Impl.java',
).find((type) => type.name === 'Impl')
check('every interface in the list is reported', interfaces?.supertypes, ['Runnable', 'Comparable<Impl>', 'AutoCloseable'])

const singleInterface = surface(
  `package demo;

public class Solo implements Runnable {
  public void run() {}
}
`,
  'java',
  'Solo.java',
).find((type) => type.name === 'Solo')
check('one interface is still reported', singleInterface?.supertypes, ['Runnable'])

const noSuper = surface(
  `package demo;

public class Plain {
}
`,
  'java',
  'Plain.java',
).find((type) => type.name === 'Plain')
check('a class with no clause reports nothing', noSuper?.supertypes, [])

const extendsOnly = surface(
  `package demo;

public class Child extends Parent<String, Integer> {
}
`,
  'java',
  'Child.java',
).find((type) => type.name === 'Child')
check('an extends clause is unaffected', extendsOnly?.supertypes, ['Parent<String,Integer>'])

process.stdout.write('\n[7] a bound with its own angle bracket does not cut the head\n')
const bounded = surface(
  `package demo

class B {
  fun <T : Comparable<T>> maxOf(first: T, second: T): T = if (first > second) first else second
}
`,
  'kotlin',
  'B.kt',
).find((type) => type.name === 'B')
check('the member survives a self-referential bound', bounded?.members.map((member) => member.name), ['maxOf'])
check('no leftover bracket becomes a parameter', bounded?.members[0]?.params, ['T', 'T'])

process.stdout.write('\n[8] the licence reader keeps its own rule\n')
check('angles stay off by default for a pattern separator', scan.splitAtTopLevelMatch('A<B, C>', /,/, {}), ['A<B', ' C>'])
check('masking applies to a pattern separator too', scan.splitAtTopLevelMatch('"a, b"', /,/), ['"a, b"'])

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
process.exit(failed === 0 ? 0 : 1)