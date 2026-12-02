// v2.25.0 — does the merged facade's *position* in the returned list depend on
// the order the caller lists its files? Prints, for every permutation, the
// sequence of fqns and where `demo.Utils` landed.
import { extractApi } from 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'

const facade = (name, member) => ({
  relative: `src/main/kotlin/demo/${name}.kt`,
  language: 'kotlin',
  text: `@file:JvmName("Utils")\n@file:JvmMultifileClass\npackage demo\n\nfun ${member}(): Int = 1\n`,
})
const plain = (name) => ({
  relative: `src/main/kotlin/demo/${name}.kt`,
  language: 'kotlin',
  text: `package demo\n\nclass ${name}\n`,
})

const permutations = (items) => {
  if (items.length <= 1) return [items]
  const out = []
  for (let index = 0; index < items.length; index += 1) {
    const rest = [...items.slice(0, index), ...items.slice(index + 1)]
    for (const tail of permutations(rest)) out.push([items[index], ...tail])
  }
  return out
}

const report = (label, sources) => {
  const sequences = new Map()
  for (const order of permutations(sources)) {
    const types = extractApi(order)
    const sequence = types.map((type) => `${type.fqn.replace('demo.', '')}`).join(',')
    const slot = types.findIndex((type) => type.fqn === 'demo.Utils')
    const recorded = `${sequence} (Utils at ${slot})`
    sequences.set(recorded, (sequences.get(recorded) ?? 0) + 1)
  }
  console.log(`\n--- ${label} ---`)
  for (const [recorded, count] of sequences) console.log(`${String(count).padStart(2)}x  ${recorded}`)
  console.log(`distinct: ${sequences.size}`)
}

report('two facade files + two real classes', [facade('One', 'one'), facade('Two', 'two'), plain('Box'), plain('Zoo')])
report('two facade files only', [facade('One', 'one'), facade('Two', 'two')])

// A third shape: the canonical file also declares a real class, so the facade
// and that class share one file.
const mixedOne = {
  relative: 'src/main/kotlin/demo/One.kt',
  language: 'kotlin',
  text: '@file:JvmName("Utils")\n@file:JvmMultifileClass\npackage demo\n\nclass Helper\n\nfun one(): Int = 1\n',
}
report('canonical file also declares a class', [mixedOne, facade('Two', 'two'), plain('Box')])