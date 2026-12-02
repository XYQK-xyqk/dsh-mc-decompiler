import { extractApi } from 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'

const shape = (label, sources) => {
  const read = extractApi(sources.map((text, index) => ({
    relative: `src/main/kotlin/demo/${String.fromCharCode(65 + index)}.kt`,
    language: 'kotlin',
    text,
  })))
  const shown = read.map(type => `${type.name}[${type.supertypes.join('/')}|${type.members.map(m => `${m.name}(${m.params.join(',')}):${m.type}`).join(' ')}]`)
  console.log(`${label.padEnd(36)} ${JSON.stringify(shown)}`)
}

shape('supertype, folded alias', ['package demo\ninterface Base\ntypealias Alias =\n  Base\nclass Impl : Alias'])
shape('property, folded alias', ['package demo\ntypealias Ref =\n  String\nval name: Ref = "x"'])
shape('generic arg, folded alias', ['package demo\ntypealias Ref =\n  String\nfun take(a: List<Ref>): Int = 0'])
shape('nullable folded alias', ['package demo\ntypealias Ref =\n  String\nfun take(a: Ref?): Int = 0'])
shape('chain through folded', ['package demo\ntypealias A =\n  B\ntypealias B = String\nfun take(a: A): A = a'])
shape('folded in another file', ['package demo\ntypealias Ref =\n  String', 'package demo\nfun take(a: Ref): Int = 0'])
shape('folded + bound + args', ['package demo\ntypealias Ref<T : Comparable<T>> =\n  Map<String, List<T>>\nfun take(a: Ref<Int>): Ref<Int> = a'])
shape('bound alias in supertype', ['package demo\ninterface Base<T>\ntypealias Alias<T : Comparable<T>> = Base<T>\nclass Impl : Alias<String>'])
shape('two aliases one file', ['package demo\ntypealias One =\n  String\ntypealias Two =\n  One\nfun take(a: Two): Two = a'])
shape('alias then fun same line? ', ['package demo\ntypealias Ref = String\nval x: Ref = ""'])