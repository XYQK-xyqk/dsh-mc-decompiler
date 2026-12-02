/**
 * v2.32.0 — two entries that carry the same path are told apart by the entries
 * themselves, not by the order the caller listed them in.
 *
 * v2.24.0 merged a multifile class by path and v2.25.0 ordered the whole list by
 * path. Both compared `relative` and nothing else, and both fell back to the
 * caller's order on a tie. A tie is not far-fetched: the same file can be handed
 * in twice (two revisions, two walks concatenated, a caller that lists a path
 * once per configuration). The answer then came back with the types swapped, and
 * two facades carrying one path even answered with a different return type for a
 * clashing signature — the same source set, read two ways.
 *
 * The fix keeps both call sites on one comparator and extends its keys with
 * things the entries themselves carry: `relative`, then the name, then the line,
 * then the member list. The guarantee is now over the **multiset** of sources:
 * reorder the caller's list and nothing moves. Entries that agree on every key
 * are indistinguishable in the answer, so the ties that remain cannot be seen.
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
const at = (relative, body, language = 'kotlin') => ({ relative, language, text: body })
const facade = (relative, decl, pkg = 'demo') => at(relative, `${HEAD}package ${pkg}\n\n${decl}\n`)
const kotlin = (relative, body, pkg = 'demo') => at(relative, `package ${pkg}

${body}`)
const java = (relative, body, pkg = 'demo') => at(relative, `package ${pkg};

${body}`, 'java')

const MAIN = 'src/main/kotlin/demo/Main.kt'
const UTILS = 'src/main/kotlin/demo/Utils.kt'

const fqns = (sources) => extractApi(sources).map((type) => type.fqn)
const shape = (sources) => extractApi(sources).map((type) => ({
  fqn: type.fqn,
  relative: type.relative,
  line: type.line,
  members: type.members.map((member) => `${member.kind}:${member.name}():${member.type}`),
}))
const answers = (sources) => new Set(
  permutations(sources).map((order) => JSON.stringify(shape(order))),
)
const permutations = (items) => (items.length <= 1 ? [items] : items.flatMap((item, index) =>
  permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest])))

process.stdout.write('\n[1] one path, two declarations\n')
const one = kotlin(MAIN, 'class One { fun a(): Int = 1 }\n')
const two = kotlin(MAIN, 'class Two { fun b(): Int = 2 }\n')
check('both orders of two entries on one path, one answer', answers([one, two]).size, 1)
check('and that answer is the name order', fqns([two, one]), ['demo.One', 'demo.Two'])
check('the same holds when the later name is listed first', answers([two, one]).size, 1)
check('three entries on one path, all orders, one answer', new Set(
  permutations([one, two, kotlin(MAIN, 'class Three { fun c(): Int = 3 }\n')])
    .map((order) => JSON.stringify(fqns(order))),
).size, 1)

process.stdout.write('\n[2] one path, one name, two files worth of members\n')
const sameA = kotlin(MAIN, 'class Same { fun a(): Int = 1 }\n')
const sameB = kotlin(MAIN, 'class Same { fun b(): Int = 2 }\n')
check('two entries with one path and one name keep both, in one order',
  answers([sameA, sameB]).size, 1)
check('the order is the member order, not the caller order',
  shape([sameB, sameA]).map((type) => type.members[0]), ['method:a():Int', 'method:b():Int'])
const mixedJava = java(MAIN, 'public class Mixed { public int a() { return 1; } }\n')
const mixedKotlin = kotlin(MAIN, 'class Mixed { fun b(): Int = 2 }\n')
check('a Java entry and a Kotlin entry on one path, both orders, one answer',
  answers([mixedJava, mixedKotlin]).size, 1)

process.stdout.write('\n[3] one path, two facades of one multifile class\n')
const utilOne = facade(UTILS, 'fun one(): Int = 1')
const utilTwo = facade(UTILS, 'fun two(): Int = 2')
check('the merged class reads the same either way', answers([utilOne, utilTwo]).size, 1)
check('and its members come out merged, not doubled',
  shape([utilTwo, utilOne]).map((type) => type.members), [['method:one():Int', 'method:two():Int']])
const pickInt = facade(UTILS, 'fun pick(): Int = 1')
const pickString = facade(UTILS, 'fun pick(): String = "x"')
check('a clashing signature on one path keeps the same survivor',
  shape([pickString, pickInt]).map((type) => type.members), [['method:pick():Int']])
check('and listing it the other way round changes nothing',
  shape([pickString, pickInt]), shape([pickInt, pickString]))

process.stdout.write('\n[4] one path next to other files\n')
const box = kotlin('src/main/kotlin/demo/Box.kt', 'class Box { fun c(): Int = 3 }\n')
check('six orders of three entries, one answer', answers([utilOne, box, utilTwo]).size, 1)
check('the merged class still sits where its path sorts',
  fqns([utilTwo, box, utilOne]), ['demo.Box', 'demo.Utils'])
check('two plain entries sharing a path do not move the others',
  fqns([one, kotlin('src/main/kotlin/demo/Other.kt', 'class Two { fun b(): Int = 2 }\n'), two]), [
    'demo.One', 'demo.Two', 'demo.Two',
  ])

process.stdout.write('\n[5] the ties that remain cannot be seen\n')
const twice = kotlin(MAIN, 'class Twin { fun a(): Int = 1 }\n')
const twin1 = { ...twice }
const twin2 = { ...twice }
check('the very same entry handed in twice is two entries either way',
  shape([twin2, twin1]).length, 2)
check('and both orders read the same', shape([twin2, twin1]), shape([twin1, twin2]))
check('paths that differ only in case are ordered by code unit',
  fqns([kotlin('src/main/kotlin/demo/a.kt', 'class Lower\n'), kotlin('src/main/kotlin/demo/A.kt', 'class Upper\n')]),
  ['demo.Upper', 'demo.Lower'])
check('a path only in one entry decides alone',
  answers([kotlin('src/main/kotlin/demo/X.kt', 'class X1\n'), kotlin('src/main/kotlin/demo/X.kt', 'class X2\n')]).size, 1)

process.stdout.write('\n[6] nothing else moved\n')
check('two different paths still read in path order',
  fqns([kotlin('src/main/kotlin/demo/Z.kt', 'class Zed\n'), kotlin('src/main/kotlin/demo/Y.kt', 'class Why\n')]),
  ['demo.Why', 'demo.Zed'])
check('one file still keeps the order its declarations are written in',
  fqns([kotlin(MAIN, 'class Helper\n\nfun helper(): Int = 1\n')]), ['demo.Helper', 'demo.MainKt'])
check('and the same file written the other way round reads the other way round',
  fqns([kotlin(MAIN, 'fun helper(): Int = 1\n\nclass Helper\n')]), ['demo.MainKt', 'demo.Helper'])
check('facades in different packages still merge apart',
  fqns([facade(UTILS, 'fun one(): Int = 1'), facade('src/main/kotlin/other/Utils.kt', 'fun two(): Int = 2', 'other')]),
  ['demo.Utils', 'other.Utils'])

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1