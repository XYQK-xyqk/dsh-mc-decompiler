const lib = 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'
const { extractApi } = await import(lib)
const read = (name, text) => {
  const api = extractApi([{ relative: `src/main/java/demo/${name}.java`, text, language: 'java' }])
  return api.map((t) => `${t.name}[${t.members.map((m) => `${m.kind === 'field' ? 'f' : m.visibility[0]}:${m.name}(${m.params.join(',')}):${m.type}`).join(' ')}]`).join(' ')
}
const cases = [
  ['C1', 'package demo;\npublic record C1(int a) {\n  public C1 {\n    validate(a);\n  }\n  private void validate(int v) {}\n}\n'],
  ['C2', 'package demo;\npublic record C2(int a, String b) {\n  public C2 {\n    Objects.requireNonNull(b);\n  }\n}\n'],
  ['C3', 'package demo;\npublic record C3(int a) {\n  public C3 {\n    a = check(a);\n  }\n  static int check(int v) { return v; }\n}\n'],
  ['C4', 'package demo;\npublic class C4 {\n  public C4() {\n    init(this);\n  }\n  private static void init(C4 self) {}\n}\n'],
  ['C5', 'package demo;\npublic class C5 {\n  public void go() {\n    event.fire();\n  }\n}\n']
]
for (const [n, t] of cases) console.log(n.padEnd(4), read(n, t))
