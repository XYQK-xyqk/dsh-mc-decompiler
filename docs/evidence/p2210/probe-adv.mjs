const lib = 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'
const { extractApi } = await import(lib)
const read = (name, text) => {
  const api = extractApi([{ relative: `src/main/java/demo/${name}.java`, text, language: 'java' }])
  return api.map((t) => `${t.name}[${t.members.map((m) => `${m.kind === 'field' ? 'f' : m.visibility[0]}:${m.name}(${m.params.join(',')}):${m.type}`).join(' ')}]`).join(' ')
}
const body = (name, inner) => `package demo;\npublic record ${name}(int a) {\n  public ${name} {\n${inner}\n  }\n}\n`
const cases = [
  ['A1', body('A1', '    if (a < 0) throw new IllegalArgumentException("neg");')],
  ['A2', body('A2', '    for (int i = 0; i < a; i += 1) { }')],
  ['A3', body('A3', '    validate(a);')],
  ['A4', body('A4', '    new Object();')],
  ['A5', body('A5', '    while (a > 0) { a = a - 1; }')],
  ['A6', body('A6', '    synchronized (this) { validate(a); }')],
  ['A7', body('A7', '    switch (a) { case 1: break; default: break; }')],
  ['A8', body('A8', '    try { validate(a); } catch (RuntimeException e) { } finally { }')],
]
for (const [n, t] of cases) console.log(n.padEnd(4), read(n, t))
