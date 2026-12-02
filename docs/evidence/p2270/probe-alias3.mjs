import { extractApi } from 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'

const read = texts => extractApi(texts.map((text, index) => ({
  relative: `src/main/kotlin/demo/F${index}.kt`,
  language: 'kotlin',
  text,
})))

const show = (label, texts) => {
  const got = read(texts).map(type => `${type.name}[${type.supertypes.join('/')}|${type.members.map(m => `${m.kind}:${m.name}(${m.params.join(',')}):${m.type}`).join(' ')}]`)
  console.log(`${label.padEnd(38)} ${JSON.stringify(got)}`)
}

show('nullable param', ['package demo\ntypealias Ref =\n  String\nfun take(a: Ref?): Int = 0'])
show('nullable in generic arg', ['package demo\ntypealias Ref =\n  String\nfun take(a: List<Ref?>): Int = 0'])
show('nullable return', ['package demo\ntypealias Ref =\n  String\nfun give(): Ref? = null'])
show('nullable property', ['package demo\ntypealias Ref =\n  String\nval name: Ref? = null'])
show('alias is not a type', ['package demo\ntypealias Ref =\n  String\nval name: Ref = ""'])
show('self alias', ['package demo\ntypealias A = A\nfun take(a: A): Int = 0'])
show('private alias still expands', ['package demo\nprivate typealias Ref =\n  String\nfun take(a: Ref): Int = 0'])
show('alias named like a prefix', ['package demo\ntypealias Ref = String\nclass RefBox(val a: Ref)'])
show('folded fun not alias', ['package demo\nfun take(\n  a: String,\n): Int = 0'])
show('alias then class', ['package demo\ntypealias Ref =\n  String\nclass Box(val a: Ref)'])
show('two aliases folded', ['package demo\ntypealias A =\n  String\ntypealias B =\n  A\nclass Box(val a: B, val b: A)'])
show('alias with comment lines', ['package demo\ntypealias Ref = // the ref\n  String\nclass Box(val a: Ref)'])