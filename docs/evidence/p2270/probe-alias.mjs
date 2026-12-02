import { extractApi } from 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'

const shape = (label, sources) => {
  const read = extractApi(sources.map((text, index) => ({
    relative: `src/main/kotlin/demo/${String.fromCharCode(65 + index)}.kt`,
    language: 'kotlin',
    text,
  })))
  const shown = read.map(type => `${type.name}[${type.members.map(m => `${m.name}:${m.type}`).join(' ')}]`)
  console.log(`${label.padEnd(34)} ${JSON.stringify(shown)}`)
}

shape('a. single-line alias', ['package demo\ntypealias Ref = String\nfun take(a: Ref): Ref = a'])
shape('b. folded alias', ['package demo\ntypealias Ref =\n  String\nfun take(a: Ref): Ref = a'])
shape('c. bounded type param', ['package demo\ntypealias Ref<T : Comparable<T>> = List<T>\nfun take(a: Ref<String>): Int = 0'])
shape('d. nested generic param', ['package demo\ntypealias Ref<T> = Map<String, List<T>>\nfun take(a: Ref<Int>): Int = 0'])
shape('e. alias chain', ['package demo\ntypealias A = B\ntypealias B = String\nfun take(a: A): A = a'])
shape('f. private alias', ['package demo\nprivate typealias Ref = String\nfun take(a: Ref): Ref = a'])
shape('g. internal alias', ['package demo\ninternal typealias Ref = String\nfun take(a: Ref): Ref = a'])
shape('h. alias in another file', ['package demo\ntypealias Ref = String', 'package demo\nfun take(a: Ref): Ref = a'])
shape('i. alias to function type', ['package demo\ntypealias Callback = (Int) -> String\nfun take(a: Callback): Int = 0'])
shape('j. alias with comment', ['package demo\ntypealias Ref = String // the id\nfun take(a: Ref): Ref = a'])
shape('k. alias with where clause', ['package demo\ntypealias Ref<T> = List<T> where T : Comparable<T>\nfun take(a: Ref<String>): Int = 0'])
shape('l. alias of nullable', ['package demo\ntypealias Ref = String?\nfun take(a: Ref): Int = 0'])
shape('m. generic fun using bounded alias', ['package demo\ntypealias Ref<T : Comparable<T>> = List<T>\nfun <K : Comparable<K>> pairOf(k: K): Ref<K> = emptyList()'])
shape('n. class using alias as supertype', ['package demo\ninterface Base\ntypealias Alias = Base\nclass Impl : Alias'])
shape('o. alias qualified', ['package demo\ntypealias Ref = String\nfun take(a: demo.Ref): Ref = a'])