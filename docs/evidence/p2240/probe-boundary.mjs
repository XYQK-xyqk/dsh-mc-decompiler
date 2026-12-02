const lib = 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'
const { extractApi } = await import(lib)

const kt = (file, decl, head = '@file:JvmName("Utils")\n@file:JvmMultifileClass\n') => ({
  relative: `src/main/kotlin/demo/${file}`,
  language: 'kotlin',
  text: `${head}package demo\n\n${decl}\n`,
})

const one = kt('One.kt', 'fun one(): Int = 1')
const two = kt('Two.kt', 'fun two(): Int = 2')
const three = kt('Three.kt', 'fun three(): Int = 3')
const box = { relative: 'src/main/kotlin/demo/Box.kt', language: 'kotlin', text: 'package demo\n\nclass Box\n' }
const zoo = { relative: 'src/main/kotlin/demo/Zoo.kt', language: 'kotlin', text: 'package demo\n\nclass Zoo\n' }

const dump = (sources) => extractApi(sources).map((type) => ({
  fqn: type.fqn,
  relative: type.relative,
  members: type.members.map((member) => `${member.name}():${member.type}`),
}))

const permutations = (items) => items.length <= 1 ? [items] : items.flatMap((item, index) =>
  permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]))

console.log('--- boundary 1: a single facade is untouched ---')
console.log(JSON.stringify(dump([one])))
console.log(JSON.stringify(dump([box, one, zoo])))
console.log(JSON.stringify(dump([zoo, one, box])))

console.log('\n--- boundary 2: the same file listed twice ---')
console.log('once ', JSON.stringify(dump([one])))
console.log('twice', JSON.stringify(dump([one, one])))

console.log('\n--- boundary 3: facade slot follows the canonical file ---')
for (const order of permutations([box, one, two, zoo])) {
  const label = order.map((s) => s.relative.split('/').pop()).join(',')
  const result = dump(order).map((t) => t.fqn.replace('demo.', ''))
  console.log(label.padEnd(24), JSON.stringify(result))
}

console.log('\n--- boundary 4: content is order-free, position is not ---')
const contents = new Set()
for (const order of permutations([box, one, two, zoo])) {
  const api = dump(order)
  const utils = api.find((t) => t.fqn === 'demo.Utils')
  contents.add(JSON.stringify(utils))
}
console.log('distinct Utils contents across 24 file orders:', contents.size)

console.log('\n--- boundary 5: a facade name that is only shared by non-publishing files ---')
const priv = kt('Priv.kt', 'private fun hidden(): Int = 1')
const alias = kt('Alias.kt', 'typealias Name = String')
console.log('[priv, alias]', JSON.stringify(dump([priv, alias])))

console.log('\n--- boundary 6: a different package keeps its own facade ---')
const other = { relative: 'src/main/kotlin/other/One.kt', language: 'kotlin', text: '@file:JvmName("Utils")\n@file:JvmMultifileClass\npackage other\n\nfun otherOne(): Int = 1\n' }
console.log(JSON.stringify(dump([one, other])))