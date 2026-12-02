import { extractApi } from 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'

const shape = (label, sources) => {
  const read = extractApi(sources.map((text, index) => ({
    relative: `src/main/kotlin/demo/${String.fromCharCode(65 + index)}.kt`,
    language: 'kotlin',
    text,
  })))
  const shown = read.map(type => `${type.name}[${type.members.map(m => `${m.name}(${m.params.join(',')}):${m.type}`).join(' ')}]`)
  console.log(`${label.padEnd(36)} ${JSON.stringify(shown)}`)
}

shape('b. folded alias', ['package demo\ntypealias Ref =\n  String\nfun take(a: Ref): Ref = a'])
shape('b2. folded twice', ['package demo\ntypealias Ref =\n  Map<\n    String,\n    Int\n  >\nfun take(a: Ref): Ref = a'])
shape('c. bounded type param', ['package demo\ntypealias Ref<T : Comparable<T>> = List<T>\nfun take(a: Ref<String>): Ref<String> = emptyList()'])
shape('m. generic fun + bounded alias', ['package demo\ntypealias Ref<T : Comparable<T>> = List<T>\nfun <K : Comparable<K>> pairOf(k: K): Ref<K> = emptyList()'])
shape('n. variance in param', ['package demo\ntypealias Ref<out T> = List<T>\nfun take(a: Ref<String>): Int = 0'])
shape('p. where clause', ['package demo\ntypealias Ref<T> = List<T> where T : Comparable<T>\nfun take(a: Ref<String>): Ref<String> = emptyList()'])
shape('q. alias to alias with args', ['package demo\ntypealias Ref<T> = Nest<T>\nclass Nest<T>\nfun take(a: Ref<String>): Int = 0'])