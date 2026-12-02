/**
 * v2.25.0 — the returned list is ordered by the file each type came from, not by
 * the order the caller listed its files.
 *
 * v2.24.0 made the *contents* of a merged multifile class a function of its
 * sources, and left one thing following the caller: where the merged type sat in
 * the returned list. That was argued from "the list's order is the caller's
 * business for every other type too" — which is exactly the problem. Every type
 * followed the caller, so the whole answer was not a function of the sources:
 * the same set listed another way came back in another order, and the modules
 * that consume `extractApi` each hand it whatever their own directory walk
 * produced. The repository's walker happens to sort, so no report ever flipped;
 * the answer still depended on something that is not its input.
 *
 * The fix is at the list level, and deliberately not at the facade level: sorting
 * only the merged type's slot would have been a second ordering rule fighting the
 * first. Files are ordered by path with a stable sort, so the declarations of one
 * file keep the order they are written in — the one order the sources themselves
 * carry.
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
const kotlin = (file, body) => ({ relative: `src/main/kotlin/demo/${file}`, language: 'kotlin', text: `package demo\n\n${body}\n` })
const java = (file, body) => ({ relative: `src/main/java/demo/${file}`, language: 'java', text: `package demo;\n\n${body}\n` })

const one = multifile('One.kt', 'fun one(): Int = 1')
const two = multifile('Two.kt', 'fun two(): Int = 2')
const three = multifile('Three.kt', 'fun three(): Int = 3')
const box = kotlin('Box.kt', 'class Box')
const zoo = kotlin('Zoo.kt', 'class Zoo')

const fqns = (sources) => extractApi(sources).map((type) => type.fqn)
const shape = (sources) => extractApi(sources).map((type) => ({
  fqn: type.fqn,
  relative: type.relative,
  line: type.line,
  members: type.members.map((member) => `${member.name}():${member.type}`),
}))
const permutations = (items) => (items.length <= 1 ? [items] : items.flatMap((item, index) =>
  permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest])))

process.stdout.write('\n[1] the order is a function of the files, not of the caller\n')
check('24 orders of four files, one answer',
  new Set(permutations([one, two, box, zoo]).map((order) => JSON.stringify(fqns(order)))).size, 1)
check('and that answer is the path order',
  fqns([zoo, two, box, one]), ['demo.Box', 'demo.Utils', 'demo.Zoo'])
check('two files, listed both ways, read the same',
  fqns([two, one]), fqns([one, two]))
check('a real type listed first does not stay first',
  fqns([zoo, box]), ['demo.Box', 'demo.Zoo'])
check('the facade lands where its canonical file sorts',
  fqns([two, box, one]), ['demo.Box', 'demo.Utils'])

process.stdout.write('\n[2] one file keeps the order its declarations are written in\n')
const classThenFun = {
  relative: 'src/main/kotlin/demo/Mixed.kt',
  language: 'kotlin',
  text: `${HEAD}package demo\n\nclass Helper\n\nfun helper(): Int = 1\n`,
}
const funThenClass = {
  relative: 'src/main/kotlin/demo/Mixed.kt',
  language: 'kotlin',
  text: `${HEAD}package demo\n\nfun helper(): Int = 1\n\nclass Helper\n`,
}
check('class written first stays first in its file',
  fqns([classThenFun]), ['demo.Helper', 'demo.Utils'])
check('the same file written the other way round reads the other way round',
  fqns([funThenClass]), ['demo.Utils', 'demo.Helper'])
check('a file of only real types keeps its declaration order',
  fqns([kotlin('Pair.kt', 'class Beta\n\nclass Alpha')]), ['demo.Beta', 'demo.Alpha'])
check('and lists are untouched by the type order',
  extractApi([kotlin('Pair.kt', 'class Beta\n\nclass Alpha')]).map((type) => type.name), ['Beta', 'Alpha'])

process.stdout.write('\n[3] two languages sort by the same rule\n')
check('src/main/java sorts before src/main/kotlin, whatever the file is called',
  fqns([java('AAA.java', 'public class Aaa {}'), kotlin('Block.kt', 'class Block')]),
  ['demo.Aaa', 'demo.Block'])
check('and the Kotlin file first the other way',
  fqns([kotlin('Zzz.kt', 'class Zzz'), java('AAA.java', 'public class Aaa {}')]),
  ['demo.Aaa', 'demo.Zzz'])
check('the whole relative path is the key, so a nested package moves by its directory',
  fqns([{ relative: 'src/main/java/other/O.java', language: 'java', text: 'package other;\n\npublic class O {}' },
    kotlin('N.kt', 'class N')]), ['other.O', 'demo.N'])

process.stdout.write('\n[4] what the sort must not touch\n')
check('the merged type still claims the path-first file',
  shape([two, one])[0]?.relative, 'src/main/kotlin/demo/One.kt')
check('members are still in path order inside the merge',
  shape([two, three, one])[0]?.members, ['one():Int', 'three():Int', 'two():Int'])
check('the line of every type still points at where it starts',
  shape([box, one]).map((type) => type.line), [3, 1])
check('the same file listed twice still yields one type',
  fqns([one, one]), ['demo.Utils'])
check('a facade that collides with a real class still yields two types',
  fqns([kotlin('Same.kt', 'class Utils')]), ['demo.Utils'])

process.stdout.write('\n[5] the edges\n')
check('no sources, no types', fqns([]), [])
check('one source, one answer', fqns([one]), ['demo.Utils'])
check('path comparison is by code unit, so upper case sorts first',
  fqns([kotlin('a.kt', 'class Lower'), kotlin('B.kt', 'class Upper')]), ['demo.Upper', 'demo.Lower'])
check('a nested package path sorts by the whole relative path',
  fqns([kotlin('zz/Deep.kt', 'class Deep'), kotlin('Nest.kt', 'class Nest')]), ['demo.Nest', 'demo.Deep'])
check('the whole answer is stable across three runs',
  [0, 1, 2].map(() => JSON.stringify(fqns([zoo, two, box, one]))).filter((text, index, all) => text === all[0]).length, 3)

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1