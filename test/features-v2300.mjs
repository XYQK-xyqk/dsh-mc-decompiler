/**
 * v2.30.0 — a type on the next line still belongs to its declaration.
 *
 * Kotlin ends a declaration at a newline when nothing is left open, so
 *
 *   val x
 *     : Int = 1
 *
 * was two declarations: `val x`, and `: Int = 1`. The member kept its name and
 * its kind and lost its type — `getX` came out as `Any` — while the one-line
 * spelling of the same property read `getX: Int`. Nothing was invented (no
 * `demo.Int` ever appeared), so the damage was invisible until a type was
 * compared rather than a name.
 *
 * The fix widens the lookahead in `declarationSpans()`: a `:` that starts the
 * next line continues a header that already names a type *or* a member. No jar,
 * no JDK: the evidence is source against source, one spelling against the other.
 */

import os from 'node:os'
import path from 'node:path'
import { mkdtemp } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : `${libRoot}${path.sep}`).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2300-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const apisurface = await load('forward/engineering/apisurface.js')

let passed = 0
let failed = 0

function assert(condition, message) {
  if (condition) {
    passed += 1
    process.stdout.write(`  ok   ${message}\n`)
    return
  }
  failed += 1
  process.stdout.write(`  FAIL ${message}\n`)
}

function check(message, actual, expected) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${message} — got ${JSON.stringify(actual)}`)
}

const lines = (...parts) => parts.join('\n')

const read = (text, language = 'kotlin') =>
  apisurface.extractApi([
    {
      relative: language === 'java' ? 'src/main/java/demo/S.java' : 'src/main/kotlin/demo/S.kt',
      language,
      text,
    },
  ])

const members = (types, name) => {
  const type = types.find((entry) => entry.name === name)
  if (type === undefined) return []
  return type.members.map((member) => `${member.kind}/${member.name}:${member.type}`)
}

const kotlinMembers = (text, name) => members(read(text), name)

const names = (types) => types.map((type) => type.fqn)

process.stdout.write('\n[1] a type on the next line reads exactly like the one-line spelling\n')

const pairs = [
  [
    'a property type',
    lines('package demo', 'class A {', '  val x: Int = 1', '}'),
    lines('package demo', 'class A {', '  val x', '    : Int = 1', '}'),
  ],
  [
    'a generic property type',
    lines('package demo', 'class B {', '  val items: List<String> = emptyList()', '}'),
    lines('package demo', 'class B {', '  val items', '    : List<String> = emptyList()', '}'),
  ],
  [
    'a function return type',
    lines('package demo', 'fun f(): Int = 1'),
    lines('package demo', 'fun f()', '    : Int = 1'),
  ],
  [
    'a const val type',
    lines('package demo', 'const val LIMIT: Int = 3'),
    lines('package demo', 'const val LIMIT', '    : Int = 3'),
  ],
  [
    'an interface property type',
    lines('package demo', 'interface I {', '  val v: Int', '}'),
    lines('package demo', 'interface I {', '  val v', '    : Int', '}'),
  ],
]

for (const [label, oneLine, nextLine] of pairs) {
  const name = oneLine.includes('class A')
    ? 'A'
    : oneLine.includes('class B')
      ? 'B'
      : oneLine.includes('interface I')
        ? 'I'
        : 'SKt'
  const written = kotlinMembers(oneLine, name)
  const wrapped = kotlinMembers(nextLine, name)
  assert(
    written.length > 0,
    `${label}: the one-line spelling reads something (${JSON.stringify(written)})`,
  )
  assert(written.every((member) => !member.endsWith(':Any') && !member.endsWith(':')), `${label}: the one-line spelling has a type (${JSON.stringify(written)})`)
  check(`${label}: both spellings agree`, wrapped, written)
}

process.stdout.write('\n[2] every shape of property header continues onto its type\n')

check(
  'a getter on the line after the type',
  kotlinMembers(
    lines('package demo', 'class G {', '  val y', '    : String', '    get() = "y"', '}'),
    'G',
  ),
  ['method/getY:String'],
)

check(
  'a var with a setter on the next line',
  kotlinMembers(
    lines('package demo', 'class H {', '  var z', '    : Int = 0', '    set(value) { field = value }', '}'),
    'H',
  ),
  ['method/getZ:Int', 'method/setZ:void'],
)

check(
  'a lateinit var',
  kotlinMembers(lines('package demo', 'class K {', '  lateinit var names', '    : String', '}'), 'K'),
  ['method/getNames:String', 'method/setNames:void'],
)

check(
  'an override val',
  kotlinMembers(
    lines('package demo', 'open class Base {', '  open val a: Int = 1', '}', 'class L : Base() {', '  override val a', '    : Int = 2', '}'),
    'L',
  ),
  ['method/getA:Int'],
)

check(
  'two properties, both wrapped, read in order',
  kotlinMembers(
    lines('package demo', 'class M {', '  val one', '    : Int = 1', '  val two', '    : Int = 2', '  fun g() {}', '}'),
    'M',
  ),
  ['method/getOne:Int', 'method/getTwo:Int', 'method/g:'],
)

process.stdout.write('\n[3] the widened lookahead invents nothing\n')

check(
  'no type is created out of the type name',
  names(read(lines('package demo', 'class N {', '  val x', '    : Int = 1', '}'))),
  ['demo.N'],
)

check(
  'a Java field with its initialiser on the next line is untouched',
  members(
    read(
      lines('package demo;', 'public class J {', '  private int count', '    = 1;', '  public int getCount() { return count; }', '}'),
      'java',
    ),
    'J',
  ),
  ['method/getCount:int'],
)

check(
  'a supertype clause on the next line still belongs to the class',
  read(lines('package demo', 'class S', '  : Base()', '{', '  fun s() {}', '}'))
    .find((type) => type.name === 'S')
    .supertypes,
  ['Base'],
)

check(
  'a block-body function with its return type on the next line',
  kotlinMembers(lines('package demo', 'fun g()', '    : Int {', '  return 1', '}'), 'SKt'),
  ['method/g:Int'],
)

process.stdout.write('\n[4] the neighbours are unchanged\n')

check(
  'a property inside a class whose brace is on its own line',
  kotlinMembers(lines('package demo', 'class P', '{', '  val m', '    : Int = 0', '  fun p() {}', '}'), 'P'),
  ['method/getM:Int', 'method/p:'],
)

check(
  'a multi-line parameter list still joins its return type',
  kotlinMembers(lines('package demo', 'fun h(', '  a: Int,', '  b: Int,', '): Int {', '  return a + b', '}'), 'SKt'),
  ['method/h:Int'],
)

check(
  'a default value on its own line',
  kotlinMembers(lines('package demo', 'class Q {', '  val v', '    : Int =', '    1', '}'), 'Q'),
  ['method/getV:Int'],
)

check(
  'a property whose type is written on the same line as the body brace',
  kotlinMembers(lines('package demo', 'class R {', '  val w: Int get() = 1', '  fun r() {}', '}'), 'R'),
  ['method/getW:Int', 'method/r:'],
)

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1