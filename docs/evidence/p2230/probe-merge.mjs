const lib = 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'
const { extractApi } = await import(lib)

const multi = (fileName, decl) => ({
  relative: `src/main/kotlin/demo/${fileName}`,
  language: 'kotlin',
  text: `@file:JvmName("Utils")\n@file:JvmMultifileClass\npackage demo\n\n${decl}\n`,
})

const cases = [
  ['multifile pair', [multi('One.kt', 'fun one(): Int = 1'), multi('Two.kt', 'fun two(): Int = 2')]],
  ['multifile three', [multi('A.kt', 'fun a(): Int = 1'), multi('B.kt', 'fun b(): Int = 2'), multi('C.kt', 'fun c(): Int = 3')]],
  ['duplicate JvmName', [
    { relative: 'src/main/kotlin/demo/A.kt', language: 'kotlin', text: '@file:JvmName("Utils")\npackage demo\n\nfun a(): Int = 1\n' },
    { relative: 'src/main/kotlin/demo/B.kt', language: 'kotlin', text: '@file:JvmName("Utils")\npackage demo\n\nfun b(): Int = 2\n' },
  ]],
  ['facade vs class', [
    { relative: 'src/main/kotlin/demo/Box.kt', language: 'kotlin', text: 'package demo\n\nclass Box\n' },
    { relative: 'src/main/kotlin/demo/Ext.kt', language: 'kotlin', text: '@file:JvmName("Box")\npackage demo\n\nfun greet(): String = "hi"\n' },
  ]],
]

for (const [label, sources] of cases) {
  const api = extractApi(sources)
  console.log(label.padEnd(20), JSON.stringify(api.map((t) => `${t.fqn}[${t.members.map((m) => m.name).join(' ')}]`)))
}