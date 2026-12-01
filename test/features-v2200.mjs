/**
 * v2.20.0 — a record's component list is its API, and its API is the accessor.
 *
 * `record R(int a, String b)` declares two private final fields and two public
 * accessors. Before this release the source reader reported neither: it walked
 * the body, found no methods, and said the record had no members at all. The
 * compiled reader reads the class file, where the accessors are ordinary public
 * methods, so it reported both — and a pair that had not changed in any way read
 * as two removed methods and two added ones.
 *
 * The canonical constructor is still not reported, on purpose: `compiledMember()`
 * skips `<init>`, so both readers already agree that constructors are not part of
 * the surface, and adding one here would invent the disagreement this release
 * removes.
 *
 * Known gap, pinned in [5]: the class file also carries `equals`, `hashCode` and
 * `toString`, which the compiler writes for every record that does not spell them
 * out. The source reader cannot name them because no source declared them, and
 * the compiled reader cannot tell an implied one from a written one because it
 * keeps no method bodies. A plain record compared across the two readers still
 * shows those three on the jar side. This release makes that the only difference
 * left; it does not claim to close it.
 */

import path from 'node:path'

process.env.MC_WORKSPACE_HOME ??= path.join(path.sep, 'tmp', 'mc-workspace-v2200')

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

function memberKeys(types, name) {
  const type = types.find((entry) => entry.name === name)
  return type === undefined
    ? undefined
    : type.members.map((member) =>
        member.kind === 'field'
          ? `field:${member.name}:${member.type}`
          : `method:${member.name}(${member.params.join(',')}):${member.type}`,
      )
}

process.stdout.write('\n[1] a component is an accessor, not a field\n')
check(
  'two components, two accessors',
  memberKeys(java('package demo;\npublic record R(int a, String b) {\n}\n', 'R'), 'R'),
  ['method:a():int', 'method:b():String'],
)
check(
  'the component type is the declared one, type variables included',
  memberKeys(java('package demo;\npublic record P<T>(T first, T second) {\n}\n', 'P'), 'P'),
  ['method:first():T', 'method:second():T'],
)
check(
  'a varargs component is an array accessor',
  memberKeys(java('package demo;\npublic record V(String... xs) {\n}\n', 'V'), 'V'),
  ['method:xs():String[]'],
)
check(
  'no components, no members',
  memberKeys(java('package demo;\npublic record N() {\n}\n', 'N'), 'N'),
  [],
)
check(
  'a generic component type keeps its arguments',
  memberKeys(
    java('package demo;\npublic record Box(List<String> items, Map<String, Integer> spans) {\n}\n', 'Box'),
    'Box',
  ),
  ['method:items():List<String>', 'method:spans():Map<String,Integer>'],
)
check(
  'an annotation on a component is not part of its type',
  memberKeys(java('package demo;\npublic record Anno(@Deprecated int x, String y) {\n}\n', 'Anno'), 'Anno'),
  ['method:x():int', 'method:y():String'],
)

process.stdout.write('\n[2] the body still reads as it did\n')
check(
  'components come first, then the methods the body spells out',
  memberKeys(
    java('package demo;\npublic record WithBody(int a) {\n  public int doubled() { return a * 2; }\n}\n', 'WithBody'),
    'WithBody',
  ),
  ['method:a():int', 'method:doubled():int'],
)
check(
  'an interface method in the body is kept beside the components',
  memberKeys(
    java(
      'package demo;\npublic record Implements(int a) implements Runnable {\n  public void run() {}\n}\n',
      'Implements',
    ),
    'Implements',
  ),
  ['method:a():int', 'method:run():void'],
)
check(
  'a compact constructor is not a member',
  memberKeys(
    java(
      'package demo;\npublic record Compact(int a) {\n  public Compact {\n    if (a < 0) throw new IllegalArgumentException("neg");\n  }\n  public int twice() { return a * 2; }\n}\n',
      'Compact',
    ),
    'Compact',
  ),
  ['method:a():int', 'method:twice():int'],
)
check(
  'a body that is only a compact constructor still has its components',
  memberKeys(
    java('package demo;\npublic record OnlyCtor(int a) {\n  public OnlyCtor {\n  }\n}\n', 'OnlyCtor'),
    'OnlyCtor',
  ),
  ['method:a():int'],
)

process.stdout.write('\n[3] a written accessor and an implied one are one member\n')
check(
  'spelling out `a()` does not add a second one',
  memberKeys(java('package demo;\npublic record Override(int a) {\n  public int a() { return a; }\n}\n', 'Override'), 'Override'),
  ['method:a():int'],
)
check(
  'and the members after it survive',
  memberKeys(
    java(
      'package demo;\npublic record Override2(int a, int b) {\n  public int b() { return b + 1; }\n  public int sum() { return a + b; }\n}\n',
      'Override2',
    ),
    'Override2',
  ),
  ['method:a():int', 'method:b():int', 'method:sum():int'],
)
check(
  'a record that writes toString keeps it, because a source declared it',
  memberKeys(
    java(
      'package demo;\npublic record Printed(int a) {\n  public String toString() { return "R" + a; }\n}\n',
      'Printed',
    ),
    'Printed',
  ),
  ['method:a():int', 'method:toString():String'],
)

process.stdout.write('\n[4] nothing else grew a component list\n')
check(
  'a plain class keeps only what it declares',
  memberKeys(
    java('package demo;\npublic class Plain {\n  private int x;\n  public int get() { return x; }\n}\n', 'Plain'),
    'Plain',
  ),
  ['method:get():int'],
)
check(
  'a generic class has no components to read',
  memberKeys(java('package demo;\npublic class Holder<T> {\n  public T value;\n}\n', 'Holder'), 'Holder'),
  ['field:value:T'],
)
check(
  'an annotation type is untouched',
  memberKeys(java('package demo;\npublic @interface Anno2 {\n  int value();\n}\n', 'Anno2'), 'Anno2'),
  ['method:value():int'],
)
check(
  'an enum constants stay fields, not accessors',
  (() => {
    const types = java('package demo;\npublic enum Kind {\n  RED, GREEN;\n}\n', 'Kind')
    const kind = types.find((entry) => entry.name === 'Kind')
    return kind?.members.map((member) => `${member.kind}:${member.name}`)
  })(),
  ['field:RED', 'field:GREEN'],
)

process.stdout.write('\n[5] the gap that is left, stated once\n')
check(
  'the source reader invents none of the three methods the compiler writes',
  memberKeys(java('package demo;\npublic record Bare(int a) {\n}\n', 'Bare'), 'Bare'),
  ['method:a():int'],
)
check(
  'and the component is reachable as a method, never as a field',
  (() => {
    const types = java('package demo;\npublic record Shape(int w, int h) {\n}\n', 'Shape')
    const shape = types.find((entry) => entry.name === 'Shape')
    return shape?.members.map((member) => member.kind)
  })(),
  ['method', 'method'],
)

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
process.exit(failed === 0 ? 0 : 1)