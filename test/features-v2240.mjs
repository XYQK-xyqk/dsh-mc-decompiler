/**
 * v2.24.0 — the merge of a multifile class is a function of its sources, not of
 * the order the caller listed them.
 *
 * v2.23.0 folded facades that share a fully qualified name, but it folded them
 * in arrival order: whichever file the caller listed first became the type, its
 * members went in front, and it supplied the `relative` the merged type claims.
 * `extractApi` is exported and hands the merge whatever order its caller walked,
 * so the same source set could read two ways. The repository's own walker sorts,
 * which is why no report ever flipped — the function's answer still depended on
 * something that is not its input.
 *
 * The merge now orders its contributions by `relative`. What is order-free after
 * that: the members and their order, the `relative` and `line` the merged type
 * claims, and — when two files declare the same signature, which Kotlin itself
 * rejects — which of the two answers survives. The slot the merged type occupies
 * in the returned list followed the caller in this version, and v2.25.0 closed
 * that too: the whole list is now ordered by file, so the two checks below were
 * rewritten to the newer rule rather than dropped.
 */

const lib = 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'
const { extractApi } = await import(lib)

let passed = 0
let failed = 0

function check(message, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (ok) {
    passed += 1
    process.stdout.write(`  ok   ${message}\n`)
    return
  }
  failed += 1
  process.stdout.write(`  FAIL ${message} — got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}\n`)
}

const HEAD = '@file:JvmName("Utils")\n@file:JvmMultifileClass\n'
const multifile = (file, decl) => ({
  relative: `src/main/kotlin/demo/${file}`,
  language: 'kotlin',
  text: `${HEAD}package demo\n\n${decl}\n`,
})
const plain = (file, text) => ({ relative: `src/main/kotlin/demo/${file}`, language: 'kotlin', text })

const one = multifile('One.kt', 'fun one(): Int = 1')
const two = multifile('Two.kt', 'fun two(): Int = 2')
const three = multifile('Three.kt', 'fun three(): Int = 3')
const box = plain('Box.kt', 'package demo\n\nclass Box\n')
const zoo = plain('Zoo.kt', 'package demo\n\nclass Zoo\n')

const shape = (sources) => extractApi(sources).map((type) => ({
  fqn: type.fqn,
  relative: type.relative,
  members: type.members.map((member) => `${member.name}():${member.type}`),
}))
const fqns = (sources) => extractApi(sources).map((type) => type.fqn)

const permutations = (items) => (items.length <= 1 ? [items] : items.flatMap((item, index) =>
  permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest])))

process.stdout.write('\n[1] the merged contents do not depend on the file order\n')
check('two files, listed both ways, read the same',
  shape([one, two]), shape([two, one]))
check('three files, all six orders, one outcome',
  new Set(permutations([one, two, three]).map((order) => JSON.stringify(shape(order)))).size, 1)
check('the merged type claims the path-first file',
  shape([two, one])[0]?.relative, 'src/main/kotlin/demo/One.kt')
check('members are in path order, not arrival order',
  shape([two, three, one])[0]?.members, ['one():Int', 'three():Int', 'two():Int'])
check('a thrown-away first file does not leave its slot behind',
  shape([two, one]).length, 1)

const clashA = multifile('Alpha.kt', 'fun pick(): Int = 1')
const clashB = multifile('Beta.kt', 'fun pick(): String = "x"')
check('a signature two files both declare resolves the same way either way',
  shape([clashB, clashA]), shape([clashA, clashB]))
check('and the survivor is the path-first declaration',
  shape([clashB, clashA])[0]?.members, ['pick():Int'])

process.stdout.write('\n[2] a single facade is left alone\n')
check('one file, one facade, one member', shape([one]),
  [{ fqn: 'demo.Utils', relative: 'src/main/kotlin/demo/One.kt', members: ['one():Int'] }])
check('the list is ordered by file, not by the caller',
  fqns([zoo, one, box]), ['demo.Box', 'demo.Utils', 'demo.Zoo'])
check('the same file listed twice adds no second member',
  shape([one, one]), shape([one]))

process.stdout.write('\n[3] the merged type sits in path order like every other type\n')
check('a file that sorts before it puts the type first', fqns([one, box]), ['demo.Box', 'demo.Utils'])
check('the merged file listed after a real type', fqns([box, one, two]), ['demo.Box', 'demo.Utils'])
check('whichever half comes first, the slot is the canonical one',
  fqns([two, box, one]), fqns([box, one, two]))

process.stdout.write('\n[4] the boundaries around the merge are unchanged\n')
check('private declarations and typealiases make no facade',
  // The alias is reported as an entry of its own since v3.0.0; what this pins is
  // that neither a private function nor an alias puts anything on the facades.
  fqns([multifile('Priv.kt', 'private fun hidden(): Int = 1'),
    multifile('Alias.kt', 'typealias Name = String')]).filter((fqn) => fqn !== 'demo.Name'), [])
check('the same facade name in another package stays its own type',
  fqns([one, { relative: 'src/main/kotlin/other/One.kt', language: 'kotlin', text: `${HEAD}package other\n\nfun otherOne(): Int = 1\n` }]),
  ['demo.Utils', 'other.Utils'])
check('a facade that collides with a real class is not folded into it',
  fqns([one, plain('Utils.kt', 'package demo\n\nclass Utils\n')]).length, 2)

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1