/**
 * v2.23.0 — what a Kotlin file facade is, and when there is none.
 *
 * The question this release answers was left open in v2.18.0 as "`extractApi`
 * returns an empty array for a `.kt` file that holds only top-level functions".
 * The probes here show that condition no longer exists: it was the type-parameter
 * list defect fixed in that same release (a `fun <K : Comparable<K>, V>` head
 * stopped at the `>` inside the bound, so the member disappeared and with it the
 * facade). The corpus confirms it — 53 of its 60 top-level-only Kotlin cases do
 * carry a facade type.
 *
 * What remains is a short list of files that legitimately have no facade, and it
 * is pinned here so the next reader does not have to rediscover it: nothing
 * public outside the types (empty, comment-only, package-only), declarations that
 * are not published API (private, `internal`), and a `typealias`, which has no
 * class file carrier at all.
 *
 * The one behaviour change is `@file:JvmMultifileClass`: several files may share
 * a single JVM class, and read file by file each facade held only its own half.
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

const kt = (text, relative = 'src/main/kotlin/demo/Ext.kt') => extractApi([{ relative, text, language: 'kotlin' }])
const fqns = (types) => types.map((type) => type.fqn)
const memberNames = (types) => (types[0]?.members ?? []).map((member) => member.name)
const wrap = (decl) => `package demo\n\n${decl}\n`

process.stdout.write('\n[1] a top-level declaration lands on the file facade\n')
check('a lone top-level fun makes the facade', fqns(kt(wrap('fun greet(): String = "hi"'))), ['demo.ExtKt'])
check('and the member is static, as a Java caller sees it',
  kt(wrap('fun greet(): String = "hi"'))[0]?.members.map((member) => `${member.modifiers.join('+')}:${member.name}`),
  ['static:greet'])
check('a top-level val becomes its getter', memberNames(kt(wrap('val answer: Int = 42'))), ['getAnswer'])
check('a top-level var becomes a getter and a setter', memberNames(kt(wrap('var total: Int = 0'))), ['getTotal', 'setTotal'])
check('a top-level const val stays a field', kt(wrap('const val MAX: Int = 9'))[0]?.members.map((member) => `${member.kind}:${member.name}`), ['field:MAX'])
check('@JvmField keeps a field as well', kt(wrap('@JvmField\nval flag: Boolean = true'))[0]?.members.map((member) => `${member.kind}:${member.name}`), ['field:flag'])
check('@get:JvmName renames the getter', memberNames(kt(wrap('@get:JvmName("isOn")\nval flag: Boolean = true'))), ['isOn'])

process.stdout.write('\n[2] the files that have no facade\n')
check('an empty file', fqns(kt('')), [])
check('a file holding only a comment', fqns(kt('// nothing yet\n')), [])
check('a file holding only a package line', fqns(kt('package demo\n')), [])
check('only a private function', fqns(kt(wrap('private fun helper(): Int = 1'))), [])
check('only an internal function — not published API', fqns(kt(wrap('internal fun sibling(): Int = 2'))), [])
// The alias is now an entry of its own (v3.0.0), but it is still not a facade:
// the file keeps having no class-file carrier, and nothing named `ExtKt` appears.
check('only a typealias — a name, but still no class file carrier',
  kt(wrap('typealias Name = String')).map((type) => `${type.kind}:${type.fqn}`),
  ['typealias:demo.Name'])
check('a file whose only type is a class still has no facade',
  fqns(kt('package demo\n\nclass Only {\n  fun run(): Int = 1\n}\n')), ['demo.Only'])

process.stdout.write('\n[3] the shape that used to read as nothing\n')
check('a bounded type parameter list no longer eats the member',
  kt(wrap('fun <K : Comparable<K>, V> pairOf(first: K, second: V): Pair<K, V> = Pair(first, second)'))[0]?.members.map((member) => `${member.name}(${member.params.join(',')}):${member.type}`),
  ['pairOf(K,V):Pair<?,?>'])
check('two bounds in one list', kt(wrap('fun <K : Comparable<K>, V : Comparable<V>> cmp(a: K, b: V): Int = 0'))[0]?.members.map((member) => member.name), ['cmp'])
check('a bound that is itself a generic type', kt(wrap('fun <T : Map<String, Int>, U> both(m: T, u: U): Int = 0'))[0]?.members.map((member) => member.name), ['both'])

process.stdout.write('\n[4] where the facade name comes from\n')
check('the file name, capitalised', fqns(kt(wrap('fun greet(): String = "hi"'), 'src/main/kotlin/demo/utils.kt')), ['demo.UtilsKt'])
check('the file name, hyphen made an underscore', fqns(kt(wrap('fun greet(): String = "hi"'), 'src/main/kotlin/demo/my-utils.kt')), ['demo.My_utilsKt'])
check('@file:JvmName overrides it', fqns(kt('@file:JvmName("Checks")\npackage demo\n\nfun greet(): String = "hi"\n')), ['demo.Checks'])
check('a file at the root has no package', fqns(kt('fun greet(): String = "hi"\n', 'Ext.kt')), ['ExtKt'])

process.stdout.write('\n[5] several files may share one facade\n')
const multifile = (fileName, decl) => ({
  relative: `src/main/kotlin/demo/${fileName}`,
  language: 'kotlin',
  text: `@file:JvmName("Utils")\n@file:JvmMultifileClass\npackage demo\n\n${decl}\n`,
})
const pair = extractApi([multifile('One.kt', 'fun one(): Int = 1'), multifile('Two.kt', 'fun two(): Int = 2')])
check('two multifile class files make one type, not two', fqns(pair), ['demo.Utils'])
check('and it holds both files\' members, in file order', memberNames(pair), ['one', 'two'])
const three = extractApi([
  multifile('A.kt', 'fun a(): Int = 1'),
  multifile('B.kt', 'fun b(): Int = 2'),
  multifile('C.kt', 'fun c(): Int = 3'),
])
check('three files still make one type', fqns(three), ['demo.Utils'])
check('with all three members', memberNames(three), ['a', 'b', 'c'])
const twice = extractApi([multifile('One.kt', 'fun one(): Int = 1'), multifile('Two.kt', 'fun one(): Int = 1')])
check('a member declared in both files is kept once', memberNames(twice), ['one'])
const collide = extractApi([
  { relative: 'src/main/kotlin/demo/Box.kt', language: 'kotlin', text: 'package demo\n\nclass Box\n' },
  { relative: 'src/main/kotlin/demo/Ext.kt', language: 'kotlin', text: '@file:JvmName("Box")\npackage demo\n\nfun greet(): String = "hi"\n' },
])
check('a facade that collides with a real class is reported as two types, not folded',
  collide.map((type) => `${type.fqn}[${type.members.map((member) => member.name).join(' ')}]`),
  ['demo.Box[]', 'demo.Box[greet]'])

process.stdout.write('\n[6] the facade is a class, as the jar side sees it\n')
const facade = kt(wrap('fun greet(): String = "hi"'))[0]
check('kind', facade?.kind, 'class')
check('visibility', facade?.visibility, 'public')
check('modifiers', facade?.modifiers, ['final'])
check('supertypes — the implied Object is not reported', facade?.supertypes, [])

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
process.exit(failed === 0 ? 0 : 1)