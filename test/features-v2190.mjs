/**
 * v2.19.0 — a supertype clause boundary comes from the token stream, not from a
 * search for keywords.
 *
 * v2.18.0 turned `extends` and `implements` into commas with one regular
 * expression over the whole head of the declaration. That was enough for the
 * interface that used to be swallowed, and wrong for everything else a Java head
 * can carry: the type-parameter list and a record's component list are not
 * clauses at all, and a `extends` inside a bound would have started one.
 *
 * The Kotlin reader had the same shape of defect from the other side: it cut the
 * head at the *last* `)` and split the supertype list on a plain comma, so a
 * supertype that calls a constructor (`Base<T>()`), a list whose first entry is
 * generic (`Map<String, Int>()`) or a delegation (`Base by helper`) either lost
 * entries or lost the whole list.
 *
 * What this release does *not* claim: `scripts/snapshot-parser.mjs` compares all
 * 421 corpus source sets and their 614 types against the baseline, and the digest
 * is identical before and after — no shape in the corpus carries a record
 * component list or a Kotlin constructor call as a supertype. The evidence for
 * the six repaired readings is the before/after table in the probe, not the
 * corpus.
 */

import path from 'node:path'

process.env.MC_WORKSPACE_HOME ??= path.join(path.sep, 'tmp', 'mc-workspace-v2190')

async function load(relative) {
  return import(new URL(`../lib/${relative}`, import.meta.url).href)
}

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

function java(text, name) {
  return apisurface.extractApi([{ relative: `src/main/java/demo/${name}.java`, text, language: 'java' }])
}

function kotlin(text, name) {
  return apisurface.extractApi([{ relative: `src/main/kotlin/demo/${name}.kt`, text, language: 'kotlin' }])
}

function supertypesOf(types, name) {
  return types.find((type) => type.name === name)?.supertypes
}

process.stdout.write('\n[1] a head group is not a supertype\n')
check(
  'a record component list is not a supertype',
  supertypesOf(java('package demo;\npublic record R(int a, String b) {\n}\n', 'R'), 'R'),
  [],
)
check(
  'a record with an interface keeps only the interface',
  supertypesOf(java('package demo;\npublic record P<T>(T first, T second) implements Comparable<P<T>> {\n}\n', 'P'), 'P'),
  ['Comparable<P<?>>'],
)
check(
  'a bounded type parameter is not a supertype either',
  supertypesOf(java('package demo;\npublic class B<T extends Comparable<T>> {\n}\n', 'B'), 'B'),
  [],
)
check(
  'a bound and a clause do not mix',
  supertypesOf(java('package demo;\npublic class Repo<T extends Comparable<T>> implements Store<T> {\n}\n', 'Repo'), 'Repo'),
  ['Store<?>'],
)
check(
  'a bound inside a type argument does not start a clause',
  supertypesOf(
    java('package demo;\npublic class A extends Base<java.util.List<String>> implements Tagged {\n}\n', 'A'),
    'A',
  ),
  ['Base<List<String>>', 'Tagged'],
)

process.stdout.write('\n[2] the two clause keywords are keywords, wherever they stand\n')
check(
  'extends and implements both separate',
  supertypesOf(
    java(
      'package demo;\npublic class Wide extends Base<String, Integer> implements Runnable, Comparable<Wide> {\n}\n',
      'Wide',
    ),
    'Wide',
  ),
  ['Base<String,Integer>', 'Runnable', 'Comparable<Wide>'],
)
check(
  'extends alone',
  supertypesOf(java('package demo;\npublic class S extends Base {\n}\n', 'S'), 'S'),
  ['Base'],
)
check(
  'implements alone',
  supertypesOf(java('package demo;\npublic class T implements Runnable {\n}\n', 'T'), 'T'),
  ['Runnable'],
)
check(
  'an interface lists its parents the same way',
  supertypesOf(java('package demo;\npublic interface I extends Base, Other {\n}\n', 'I'), 'I'),
  ['Base', 'Other'],
)
check(
  'an enum keeps both interfaces',
  supertypesOf(java('package demo;\npublic enum E implements Runnable, Comparable<E> {\n  A, B;\n}\n', 'E'), 'E'),
  ['Runnable', 'Comparable<?>'],
)

process.stdout.write('\n[3] a Kotlin head is type parameters then a constructor\n')
check(
  'a supertype that calls its constructor keeps its name',
  supertypesOf(kotlin('package demo\n\nclass K<T : Comparable<T>> : Base<T>(), Other {\n}\n', 'K.kt'), 'K'),
  ['Base<?>', 'Other'],
)
check(
  'a generic supertype is one entry, not two',
  supertypesOf(kotlin('package demo\n\nclass G : Map<String, Int>(), Other {\n}\n', 'G.kt'), 'G'),
  ['Map<String,Int>', 'Other'],
)
check(
  'a delegation keeps the type it delegates to',
  supertypesOf(kotlin('package demo\n\nclass D : Base by helper, Other() {\n}\n', 'D.kt'), 'D'),
  ['Base', 'Other'],
)
check(
  'a delegation to a call keeps it too',
  supertypesOf(kotlin('package demo\n\nclass E : Base by helper(), Other {\n}\n', 'E.kt'), 'E'),
  ['Base', 'Other'],
)
check(
  'a private constructor does not hide the supertype',
  supertypesOf(kotlin('package demo\n\nclass P private constructor(val x: Int) : Base(x) {\n}\n', 'P.kt'), 'P'),
  ['Base'],
)
check(
  'an interface without a constructor keeps its list',
  supertypesOf(kotlin('package demo\n\ninterface I<T> : Base<T>, Other {\n}\n', 'I.kt'), 'I'),
  ['Base<?>', 'Other'],
)
check(
  'no clause is still no supertype',
  supertypesOf(kotlin('package demo\n\nclass Q<T : Comparable<T>>(val x: T) {\n}\n', 'Q.kt'), 'Q'),
  [],
)

process.stdout.write('\n[4] nothing else about a declaration moved\n')
const wide = java(
  'package demo;\n/** Doc. */\n@Deprecated\npublic class Wide extends Base implements Runnable {\n  public void go() {}\n}\n',
  'Wide.java',
)
const declared = wide.find((type) => type.name === 'Wide')
check('the declaration is still found once', wide.length, 1)
check('its modifiers survive', declared?.modifiers, ['public'])
check('its members survive', declared?.members.map((member) => member.name), ['go'])
check('both supertypes are read', declared?.supertypes, ['Base', 'Runnable'])

const enumType = java(
  'package demo;\npublic enum Kind implements Tagged {\n  RED("r, red"),\n  GREEN("g");\n\n  private final String label;\n  Kind(String label) { this.label = label; }\n}\n',
  'Kind.java',
)
const kind = enumType.find((type) => type.name === 'Kind')
check('an enum with one interface keeps it', kind?.supertypes, ['Tagged'])
check(
  'its constants are still the fields',
  kind?.members.filter((member) => member.kind === 'field').map((member) => member.name),
  ['RED', 'GREEN'],
)

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
process.exit(failed === 0 ? 0 : 1)