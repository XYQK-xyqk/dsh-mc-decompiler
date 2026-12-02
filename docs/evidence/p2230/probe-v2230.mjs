const lib = 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'
const { extractApi } = await import(lib)

const show = (label, relative, text) => {
  const api = extractApi([{ relative, text, language: 'kotlin' }])
  console.log(label.padEnd(30), JSON.stringify(api.map((t) => `${t.name}[${t.kind}:${t.members.map((m) => `${m.kind === 'field' ? 'f' : 'm'}:${m.name}`).join(' ')}]`)))
}

show('only a fun', 'src/main/kotlin/demo/Ext.kt', 'package demo\n\nfun greet(name: String): String {\n  return "hi " + name\n}\n')
show('only a fun, no package', 'src/main/kotlin/Ext.kt', 'fun greet(name: String): String {\n  return "hi"\n}\n')
show('only a val', 'src/main/kotlin/demo/Ext.kt', 'package demo\n\nval answer: Int = 42\n')
show('fun + val', 'src/main/kotlin/demo/Ext.kt', 'package demo\n\nval answer: Int = 42\n\nfun greet(): String = "hi"\n')
show('fun with @JvmName', 'src/main/kotlin/demo/Ext.kt', 'package demo\n\n@JvmName("shout")\nfun greet(): String = "hi"\n')
show('file:JvmName + fun', 'src/main/kotlin/demo/Ext.kt', '@file:JvmName("Checks")\npackage demo\n\nfun greet(): String = "hi"\n')
show('fun then class', 'src/main/kotlin/demo/Ext.kt', 'package demo\n\nfun greet(): String = "hi"\n\nclass Box\n')
show('class then fun', 'src/main/kotlin/demo/Ext.kt', 'package demo\n\nclass Box\n\nfun greet(): String = "hi"\n')
show('suspend fun only', 'src/main/kotlin/demo/Ext.kt', 'package demo\n\nsuspend fun load(): String = "x"\n')
show('private fun only', 'src/main/kotlin/demo/Ext.kt', 'package demo\n\nprivate fun helper(): Int = 1\n')
show('fun with block then blank', 'src/main/kotlin/demo/Ext.kt', 'package demo\n\nfun one() = 1\n')
show('typealias only', 'src/main/kotlin/demo/Ext.kt', 'package demo\n\ntypealias Name = String\n')
show('fun in .kt with comment', 'src/main/kotlin/demo/Ext.kt', 'package demo\n\n// greet\nfun greet(): String = "hi"\n')