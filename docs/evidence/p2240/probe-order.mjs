const lib = 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'
const { extractApi } = await import(lib)

const multifile = (fileName, decl) => ({
  relative: `src/main/kotlin/demo/${fileName}`,
  language: 'kotlin',
  text: `@file:JvmName("Utils")\n@file:JvmMultifileClass\npackage demo\n\n${decl}\n`,
})

const one = multifile('One.kt', 'fun one(): Int = 1')
const two = multifile('Two.kt', 'fun two(): Int = 2')
const three = multifile('Three.kt', 'fun three(): Int = 3')

const dump = (sources) => {
  const api = extractApi(sources)
  return api.map((type) => ({
    fqn: type.fqn,
    relative: type.relative,
    line: type.line,
    members: type.members.map((member) => `${member.name}(${member.params.join(',')}):${member.type}@${member.line}`),
  }))
}

const permutations = (items) => items.length <= 1 ? [items] : items.flatMap((item, index) =>
  permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]))

console.log('--- two files, both orders ---')
for (const order of permutations([one, two])) {
  console.log(order.map((s) => s.relative.split('/').pop()).join(',').padEnd(16), JSON.stringify(dump(order)))
}

console.log('\n--- three files, all six orders ---')
const seen = new Set()
for (const order of permutations([one, two, three])) {
  const result = JSON.stringify(dump(order))
  const label = order.map((s) => s.relative.split('/').pop()).join(',')
  console.log(label.padEnd(28), result)
  seen.add(result)
}
console.log('distinct outcomes:', seen.size)

console.log('\n--- facade between real types ---')
const box = { relative: 'src/main/kotlin/demo/Box.kt', language: 'kotlin', text: 'package demo\n\nclass Box\n' }
const zoo = { relative: 'src/main/kotlin/demo/Zoo.kt', language: 'kotlin', text: 'package demo\n\nclass Zoo\n' }
console.log('[one, box, two, zoo]', JSON.stringify(dump([one, box, two, zoo]).map((f) => f.fqn)))
console.log('[two, box, one, zoo]', JSON.stringify(dump([two, box, one, zoo]).map((f) => f.fqn)))

console.log('\n--- the same member declared twice with different types ---')
const clashA = multifile('Alpha.kt', 'fun pick(): Int = 1')
const clashB = multifile('Beta.kt', 'fun pick(): String = "x"')
console.log('[A,B]', JSON.stringify(dump([clashA, clashB])))
console.log('[B,A]', JSON.stringify(dump([clashB, clashA])))

console.log('\n--- a file that only has a type, sharing the facade name ---')
const noFacade = { relative: 'src/main/kotlin/demo/Empty.kt', language: 'kotlin', text: '@file:JvmName("Utils")\n@file:JvmMultifileClass\npackage demo\n\nclass Inside\n' }
console.log('[one, inside, two]', JSON.stringify(dump([one, noFacade, two])))