/**
 * v2.21.0 — a declaration that carries a body ends at the brace that opens it,
 * and the member reader never sees the statements inside.
 *
 * v2.20.0 met an invented member (`a()` was missing, and a method called `if`
 * returning `Compact {` was there) and blocked it with a list of statement
 * keywords. That was a band-aid: the reader was still being handed a whole
 * body, and the list only had to stop being right once. `public Compact {
 * validate(a); }` walked straight past it — `validate` is not a keyword — and
 * the invented member came back with the return type `Compact {`.
 *
 * The range is the defect. `readDeclarations` now cuts a body-bearing
 * declaration at its opening brace before the member reader sees it, so a
 * statement cannot arrive there whatever word it starts with. The keyword list
 * went back to the four type keywords it started with.
 *
 * What this release does not claim: a type declared inside a method body is
 * still not read (that is unchanged and documented), and a declaration is still
 * delimited by `;` at bracket depth zero — this release moves the boundary for
 * declarations that carry a body, it does not replace the scanner.
 */

import path from 'node:path'

process.env.MC_WORKSPACE_HOME ??= path.join(path.sep, 'tmp', 'mc-workspace-v2210')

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

/** A record whose compact constructor body is exactly `body`. */
function compact(body, name) {
  return `package demo;\npublic record ${name}(int a) {\n  public ${name} {\n${body}\n  }\n}\n`
}

process.stdout.write('\n[1] a statement inside a body is not a member\n')
check(
  'a call statement is not a method',
  memberKeys(java(compact('    validate(a);', 'S1'), 'S1'), 'S1'),
  ['method:a():int'],
)
check(
  'and a call after `try {` is not one either',
  memberKeys(java(compact('    try { validate(a); } catch (RuntimeException e) { } finally { }', 'S2'), 'S2'), 'S2'),
  ['method:a():int'],
)
check(
  '`new Object();` does not become an `Object()` member',
  memberKeys(java(compact('    new Object();', 'S3'), 'S3'), 'S3'),
  ['method:a():int'],
)
check(
  '`if` and `throw` stay statements',
  memberKeys(java(compact('    if (a < 0) throw new IllegalArgumentException("neg");', 'S4'), 'S4'), 'S4'),
  ['method:a():int'],
)
check(
  '`for` / `while` / `switch` / `synchronized` stay statements',
  (() => {
    const pieces = [
      compact('    for (int i = 0; i < a; i += 1) { }', 'S5'),
      compact('    while (a > 0) { a = a - 1; }', 'S6'),
      compact('    switch (a) { case 1: break; default: break; }', 'S7'),
      compact('    synchronized (this) { validate(a); }', 'S8'),
    ]
    return pieces.map((text, index) => JSON.stringify(memberKeys(java(text, `S${index + 5}`), `S${index + 5}`)))
  })(),
  [
    '["method:a():int"]',
    '["method:a():int"]',
    '["method:a():int"]',
    '["method:a():int"]',
  ],
)

process.stdout.write('\n[2] a body-bearing declaration still reads from its header\n')
check(
  'a constructor is still a member with an empty return type',
  memberKeys(
    java('package demo;\npublic class C {\n  private int x;\n  public C() {\n    init(this);\n  }\n  private void init(C self) {}\n}\n', 'C'),
    'C',
  ),
  ['method:C():'],
)
check(
  'a throws clause does not change that',
  memberKeys(
    java(
      'package demo;\npublic class T {\n  public T() throws java.io.IOException {\n    open();\n  }\n  private void open() {}\n}\n',
      'T',
    ),
    'T',
  ),
  ['method:T():'],
)
check(
  'a method keeps its parameters, varargs and array return type',
  memberKeys(
    java('package demo;\npublic class M {\n  public int[] grow(int... more) { return more; }\n}\n', 'M'),
    'M',
  ),
  ['method:grow(int[]):int[]'],
)
check(
  'an abstract method with a semicolon and no body is still read',
  memberKeys(java('package demo;\npublic abstract class A {\n  public abstract void base();\n}\n', 'A'), 'A'),
  ['method:base():void'],
)
check(
  'a default method in an interface is one member, body and all',
  memberKeys(
    java('package demo;\npublic interface D {\n  int size();\n  default int twice() { return size() * 2; }\n}\n', 'D'),
    'D',
  ),
  ['method:size():int', 'method:twice():int'],
)

process.stdout.write('\n[3] a field that opens a brace is still a field\n')
check(
  'an anonymous class body does not make it a method',
  memberKeys(
    java(
      'package demo;\npublic class N {\n  public final Runnable job = new Runnable() {\n    public void run() { helper(); }\n  };\n  private void helper() {}\n}\n',
      'N',
    ),
    'N',
  ),
  ['field:job:Runnable'],
)
check(
  'a lambda initialiser neither',
  memberKeys(
    java(
      'package demo;\npublic class L {\n  public final java.util.function.Supplier<String> label = () -> { return "x"; };\n}\n',
      'L',
    ),
    'L',
  ),
  ['field:label:Supplier<String>'],
)
check(
  'an array initialiser neither',
  memberKeys(
    java('package demo;\npublic class R {\n  public static final int[] NUMS = { 1, 2, 3 };\n}\n', 'R'),
    'R',
  ),
  ['field:NUMS:int[]'],
)

process.stdout.write('\n[4] initialiser blocks are not members\n')
check(
  'a static block contributes nothing',
  memberKeys(
    java(
      'package demo;\npublic class S {\n  private static int seed;\n  static {\n    seed = compute();\n  }\n  private static int compute() { return 1; }\n}\n',
      'S',
    ),
    'S',
  ),
  [],
)
check(
  'an instance block contributes nothing either',
  memberKeys(
    java('package demo;\npublic class I {\n  private int x;\n  {\n    x = seed();\n  }\n  private int seed() { return 2; }\n}\n', 'I'),
    'I',
  ),
  [],
)

process.stdout.write('\n[5] the shapes that already worked, in one file\n')
const everything = `package demo;

import java.util.List;

public class Everything<T extends Comparable<T>> extends Base<List<String>> implements Tagged, Runnable {
  public final Runnable job = new Runnable() {
    public void run() { touch(); }
  };
  private static int seed;
  static {
    seed = compute();
  }
  public Everything() {
    init(this);
  }
  public void run() {
    synchronized (this) {
      try {
        helper();
      } catch (RuntimeException error) {
        cleanup();
      }
    }
  }
  public Object make() {
    class Local { public int value() { return 1; } }
    return new Local();
  }
  private static int compute() { return 1; }
  private void init(Everything<T> self) {}
  private void touch() {}
  private void helper() {}
  private void cleanup() {}
  public static class Inner {
    public int v;
  }
  public enum Mode {
    FAST(1) { public String label() { return "f"; } };
    private final int code;
    Mode(int code) { this.code = code; }
    public int code() { return code; }
    public abstract String label();
  }
  public @interface Mark {
    int value();
  }
  public record Point(int x, int y) {
    public Point {
      if (x < 0) throw new IllegalArgumentException("neg");
    }
    public int x() { return x; }
  }
}
`
const types = java(everything, 'Everything')
check(
  'the outer class keeps its constructor, its methods, and its field',
  memberKeys(types, 'Everything'),
  ['field:job:Runnable', 'method:Everything():', 'method:run():void', 'method:make():Object'],
)
check(
  'the nested class, the enum, the annotation and the record are separate types',
  types.map((type) => `${type.name}:${type.kind}`),
  ['Everything:class', 'Inner:class', 'Mode:enum', 'Mark:annotation', 'Point:record'],
)
check(
  'the local class inside a method body is still not read',
  types.some((type) => type.name === 'Local'),
  false,
)
check(
  'the record inside that file reads its components, once each',
  memberKeys(types, 'Point'),
  ['method:x():int', 'method:y():int'],
)
check(
  'the enum keeps its constants as fields and its methods',
  memberKeys(types, 'Mode'),
  ['field:FAST:Mode', 'method:code():int', 'method:label():String'],
)

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
process.exit(failed === 0 ? 0 : 1)