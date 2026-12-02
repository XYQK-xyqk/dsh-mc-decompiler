// Probe for v2.21.0: Java declaration spans and the words that may start one.
// Run from the repository root: node docs/evidence/p2210/probe-v2210.mjs
const lib = 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'
const { extractApi } = await import(lib)

const read = (name, text) => {
  const api = extractApi([{ relative: `src/main/java/demo/${name}.java`, text, language: 'java' }])
  return api
    .map((t) => `${t.name}${t.kind === 'record' ? '(' + t.members.length + ')' : ''}[${t.members
      .map((m) => (m.kind === 'field' ? `f:${m.name}` : `${m.name}(${m.params.join(',')})`))
      .join(' ')}]`)
    .join(' ')
}

const cases = [
  ['Compact', 'package demo;\npublic record Compact(int a) {\n  public Compact {\n    if (a < 0) throw new IllegalArgumentException("neg");\n  }\n  public int twice() { return a * 2; }\n}\n'],
  ['StaticInit', 'package demo;\npublic class StaticInit {\n  private static int seed;\n  static {\n    seed = compute();\n  }\n  private static int compute() { return 1; }\n}\n'],
  ['InstanceInit', 'package demo;\npublic class InstanceInit {\n  private int x;\n  {\n    x = seed();\n  }\n  private int seed() { return 2; }\n}\n'],
  ['Anon', 'package demo;\npublic class Anon {\n  public final Runnable job = new Runnable() {\n    public void run() { helper(); }\n  };\n  private void helper() {}\n}\n'],
  ['Lambda', 'package demo;\npublic class Lambda {\n  public void run(java.util.List<String> items) {\n    items.forEach(item -> { helper(item); });\n  }\n  private void helper(String s) {}\n}\n'],
  ['TryBody', 'package demo;\npublic class TryBody {\n  public int read() {\n    try {\n      return helper();\n    } catch (RuntimeException e) {\n      return -1;\n    } finally {\n      cleanup();\n    }\n  }\n  private int helper() { return 0; }\n  private void cleanup() {}\n}\n'],
  ['DefaultM', 'package demo;\npublic interface DefaultM {\n  int size();\n  default int twice() { return size() * 2; }\n}\n'],
  ['EnumCtor', 'package demo;\npublic enum EnumCtor {\n  RED(1) {\n    public String label() { return "r"; }\n  },\n  GREEN(2) {\n    public String label() { return "g"; }\n  };\n  private final int code;\n  EnumCtor(int code) { this.code = code; }\n  public int code() { return code; }\n  public abstract String label();\n}\n'],
  ['ArrInit', 'package demo;\npublic class ArrInit {\n  public static final int[] A = { 1, 2 };\n  public static final String[] B = new String[] { "a", "b" };\n}\n'],
  ['LocalClass', 'package demo;\npublic class LocalClass {\n  public Object make() {\n    class Inner { public int value() { return 1; } }\n    return new Inner();\n  }\n}\n'],
  ['Nested', 'package demo;\npublic class Nested {\n  public static class Inner { public int v; }\n  public int outer;\n}\n'],
  ['Synchronized', 'package demo;\npublic class Synchronized {\n  private final Object lock = new Object();\n  public void work() {\n    synchronized (lock) {\n      helper();\n    }\n  }\n  private void helper() {}\n}\n'],
]
for (const [name, text] of cases) console.log(`${name.padEnd(12)} ${read(name, text)}`)
