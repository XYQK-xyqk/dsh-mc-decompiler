/**
 * v2.27.0 — a `typealias` is a name for a type, not a type.
 *
 * The class file has no room for an alias: the compiler erases it, so every
 * descriptor already names the expanded type. A reader that keeps the alias name
 * therefore reports `Ref` where the jar reports `String`, and an unchanged pair
 * shows one member changed on both sides.
 *
 * Two defects produced that. The alias collector read one line at a time, so an
 * alias written across lines was never collected, and its parameter list was cut
 * by `[^<>]*`, so a bound with its own angle brackets (`<T : Comparable<T>>`)
 * dropped the parameter. Both left the name unexpanded.
 *
 * The invariant this file pins is the one that keeps the two sides equal: a type
 * written through an alias must read exactly like the same type written out. No
 * jar, no JDK, no Kotlin compiler — the comparison is source against source.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2270-'))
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

const kt = (text) => ({
  relative: `src/main/kotlin/demo/${text.split('\n')[1] ?? 'F'}.kt`,
  language: 'kotlin',
  text,
})

/** One file per string, each one its own path, so multi-file shapes work too. */
const read = (texts) =>
  apisurface.extractApi(
    texts.map((text, index) => ({
      relative: `src/main/kotlin/demo/F${index}.kt`,
      language: 'kotlin',
      text,
    })),
  )

/**
 * The rendered surface, in a form both sides of a comparison can share.
 *
 * Alias entries are left out on purpose: v3.0.0 reports a `typealias` as a type
 * of its own, and this suite is about the other half of the question — that the
 * *use* of an alias still reads as the type it stands for. The entry itself is
 * pinned in `test/features-v300.mjs`.
 */
const shape = (types) =>
  types
    .filter((type) => type.kind !== 'typealias')
    .map(
      (type) =>
        `${type.name}[${type.supertypes.join('/')}|${type.members
          .map((member) => `${member.kind}:${member.name}(${member.params.join(',')}):${member.type}`)
          .join(' ')}]`,
    )

const one = (text) => shape(read([text]))

/* ------------------------------------------- [1] an alias written across lines */

{
  check('a single-line alias is read and expanded', one('package demo\ntypealias Ref = String\nfun take(a: Ref): Int = 0'), [
    'F0Kt[|method:take(String):Int]',
  ])
  check('an alias folded once is read and expanded', one('package demo\ntypealias Ref =\n  String\nfun take(a: Ref): Int = 0'), [
    'F0Kt[|method:take(String):Int]',
  ])
  check(
    'an alias folded twice, with angle brackets split across lines',
    one('package demo\ntypealias Ref =\n  Map<\n  String,\n  Int\n  >\nfun take(a: Ref): Int = 0'),
    ['F0Kt[|method:take(Map<String,Int>):Int]'],
  )
  check(
    'a comment between the alias name and the type does not stop it',
    one('package demo\ntypealias Ref = // the ref\n  String\nfun take(a: Ref): Int = 0'),
    ['F0Kt[|method:take(String):Int]'],
  )
  check(
    'two aliases folded one after another both expand',
    one('package demo\ntypealias A =\n  String\ntypealias B =\n  A\nfun take(a: B): B = a'),
    ['F0Kt[|method:take(String):String]'],
  )
}

/* ------------------------------------- [2] a bound carries its own brackets */

{
  check(
    'a bounded parameter keeps the parameter, so the alias still fills it',
    one('package demo\ntypealias Ref<T : Comparable<T>> = List<T>\nfun take(a: Ref<String>): Int = 0'),
    ['F0Kt[|method:take(List<String>):Int]'],
  )
  check(
    'an `out` parameter is a parameter name, not a type',
    one('package demo\ntypealias Ref<out T> = List<T>\nfun take(a: Ref<String>): Int = 0'),
    ['F0Kt[|method:take(List<String>):Int]'],
  )
  check(
    'an `in` parameter is a parameter name too',
    one('package demo\ntypealias Sink<in T> = (T) -> Unit\nfun take(a: Sink<String>): Int = 0'),
    ['F0Kt[|method:take((String) -> Unit):Int]'],
  )
  check(
    'a `where` clause is not part of the expanded type',
    one('package demo\ntypealias Ref<T> = List<T> where T : Comparable<T>\nfun take(a: Ref<String>): Int = 0'),
    ['F0Kt[|method:take(List<String>):Int]'],
  )
}

/* ------------------------------ [3] an alias reads like the type written out */

{
  const pairs = [
    ['a parameter', 'fun take(a: Ref): Int = 0', 'fun take(a: String): Int = 0'],
    ['a return type', 'fun give(): Ref = ""', 'fun give(): String = ""'],
    ['a property', 'val name: Ref = ""', 'val name: String = ""'],
    ['a generic argument', 'fun take(a: List<Ref>): Int = 0', 'fun take(a: List<String>): Int = 0'],
    ['a chain of two aliases', 'typealias A = B\ntypealias B = String\nfun take(a: A): Int = 0', 'fun take(a: String): Int = 0'],
  ]
  for (const [label, aliased, written] of pairs) {
    check(
      `${label} through an alias reads like the same type written out`,
      one(`package demo\ntypealias Ref = String\n${aliased}`),
      one(`package demo\n${written}`),
    )
  }
  check(
    'a supertype through an alias reads like the interface written out',
    shape(read(['package demo\ninterface Base\ntypealias Alias =\n  Base\nclass Impl : Alias'])),
    shape(read(['package demo\ninterface Base\nclass Impl : Base'])),
  )
  check(
    'an alias from another file expands in this one',
    shape(read(['package demo\ntypealias Ref =\n  String', 'package demo\nfun take(a: Ref): Int = 0'])),
    ['F1Kt[|method:take(String):Int]'],
  )
}

/* ----------------------------- [4] a nullability mark is not part of the name */

{
  check('`Ref?` in a parameter still finds the alias', one('package demo\ntypealias Ref =\n  String\nfun take(a: Ref?): Int = 0'), [
    'F0Kt[|method:take(String):Int]',
  ])
  check('`Ref?` inside a generic argument still finds it', one('package demo\ntypealias Ref =\n  String\nfun take(a: List<Ref?>): Int = 0'), [
    'F0Kt[|method:take(List<String>):Int]',
  ])
  check('`Ref?` as a return type still finds it', one('package demo\ntypealias Ref =\n  String\nfun give(): Ref? = null'), [
    'F0Kt[|method:give():String]',
  ])
  check('`Ref?` on a property still finds it', one('package demo\ntypealias Ref =\n  String\nval name: Ref? = null'), [
    'F0Kt[|method:getName():String]',
  ])
}

/* ------------------------------- [5] the alias itself is not a declared type */

{
  check(
    'a file that declares only an alias publishes nothing at all',
    one('package demo\ntypealias Ref =\n  String'),
    [],
  )
  check(
    'an alias that points at itself is left alone instead of looping',
    one('package demo\ntypealias A = A\nfun take(a: A): Int = 0'),
    ['F0Kt[|method:take(A):Int]'],
  )
  check(
    'a private alias still expands at its uses in the same file',
    one('package demo\nprivate typealias Ref =\n  String\nfun take(a: Ref): Int = 0'),
    ['F0Kt[|method:take(String):Int]'],
  )
  check(
    'an internal alias still expands at its uses in the same file',
    one('package demo\ninternal typealias Ref =\n  String\nfun take(a: Ref): Int = 0'),
    ['F0Kt[|method:take(String):Int]'],
  )
}

/* ------------------------------------------------------------- [6] boundaries */

{
  check(
    'a function folded across lines is not read as an alias',
    one('package demo\nfun take(\n  a: String,\n): Int = 0'),
    ['F0Kt[|method:take(String):Int]'],
  )
  check(
    'a type whose name starts with the alias name is a different type',
    one('package demo\ntypealias Ref = String\nclass RefBox(val a: Ref)'),
    ['RefBox[|method:getA():String]'],
  )
  check(
    'an alias declared after the use in the same file still applies',
    one('package demo\nclass Box(val a: Ref)\ntypealias Ref =\n  String'),
    ['Box[|method:getA():String]'],
  )
  check(
    'a comment mentioning the alias name does not create one',
    one('package demo\n// typealias Ref = Int\nfun take(a: String): Int = 0'),
    ['F0Kt[|method:take(String):Int]'],
  )
}

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1