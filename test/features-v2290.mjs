/**
 * v2.29.0 — a brace on its own line belongs to the declaration above it.
 *
 * Kotlin ends a declaration at a newline when nothing is left open, and that
 * rule is what `declarationSpans()` follows. A brace written on the next line
 * therefore looked like the start of a *new* declaration:
 *
 *   class C          one declaration, with no body
 *   {  fun f() {} }  another declaration, holding the members
 *
 * The members were filed against nothing, so the type read as empty even though
 * the jar side lists every one of them — an untouched pair reported as a removal
 * of everything the class had. The same split happened to a `:` that starts the
 * next line, which is where a long supertype clause usually goes.
 *
 * The fix is one lookahead in `declarationSpans()`: a `{` on the next line, or a
 * `:` after a header that already names a type, keeps the declaration open. No
 * jar, no JDK: the evidence is source against source.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2290-'))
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

const kotlin = (text) =>
  apisurface
    .extractApi([{ relative: 'src/main/kotlin/demo/S.kt', language: 'kotlin', text }])
    .map((type) => `${type.fqn}[${type.kind}|${type.supertypes.join('+')}|${type.members.map((member) => member.name).join(' ')}]`)

const java = (text) =>
  apisurface
    .extractApi([{ relative: 'src/main/java/demo/S.java', language: 'java', text }])
    .map((type) => `${type.fqn}[${type.kind}|${type.supertypes.join('+')}|${type.members.map((member) => member.name).join(' ')}]`)

const parts = (rendered, name) => {
  const line = rendered.find((entry) => entry.includes(`.${name}[`) || entry.startsWith(`${name}[`))
  if (line === undefined) return undefined
  return line.slice(line.indexOf('[') + 1, -1).split('|')
}

const members = (rendered, name) => {
  const slots = parts(rendered, name)
  return slots === undefined ? [] : slots[2].split(' ').filter((part) => part !== '')
}

const supertypes = (rendered, name) => {
  const slots = parts(rendered, name)
  return slots === undefined ? [] : slots[1].split('+').filter((part) => part !== '')
}

/* ----------------------------- [1] a brace on the next line still opens the body */

{
  check('a class with the brace on its own line keeps its members', members(kotlin(lines('package demo', 'class C', '{', '  fun f() {}', '}')), 'C'), ['f'])
  check('an object with the brace on its own line keeps its members', members(kotlin(lines('package demo', 'object O', '{', '  fun g() {}', '}')), 'O'), ['g'])
  check('an interface with the brace on its own line keeps its members', members(kotlin(lines('package demo', 'interface I', '{', '  fun h(): Int', '}')), 'I'), ['h'])
  check('a modifier does not change that', members(kotlin(lines('package demo', 'internal sealed class Q', '{', '  fun q() {}', '}')), 'Q'), ['q'])
  check(
    'an enum with the brace on its own line keeps constants and members',
    members(kotlin(lines('package demo', 'enum class E', '{', '  A, B;', '  fun f() {}', '}')), 'E'),
    ['A', 'B', 'f'],
  )
}

/* --------------------------------- [2] a supertype clause on the next line */

{
  const rendered = kotlin(lines('package demo', 'class S', '  : Base()', '{', '  fun f() {}', '}'))
  check('a `:` on the next line still gives the supertype', supertypes(rendered, 'S'), ['Base'])
  check('and the members inside the body', members(rendered, 'S'), ['f'])

  const multi = kotlin(lines('package demo', 'class W', '  : Base(), Tagged', '{', '  fun f() {}', '}'))
  check('two supertypes on the next line both read', supertypes(multi, 'W'), ['Base', 'Tagged'])
}

/* --------------------- [3] constructor, supertype and body on three lines */

{
  const rendered = kotlin(
    lines('package demo', 'data class T(', '  val a: Int,', ')', '  : Base()', '{', '  fun f(): Int = a', '}'),
  )
  check('the constructor parameter still becomes its getter', members(rendered, 'T').includes('getA'), true)
  check('the supertype survives the line breaks', supertypes(rendered, 'T'), ['Base'])
  check('the body survives the line breaks', members(rendered, 'T').includes('f'), true)
}

/* ------------------------------------ [4] a nested type stays nested */

{
  const rendered = kotlin(lines('package demo', 'class NA', '{', '  class NB', '  {', '    fun f() {}', '  }', '}'))
  check('the nested type is filed under its owner', rendered.map((entry) => entry.slice(0, entry.indexOf('['))), ['demo.NA', 'demo.NA.NB'])
  check('the nested type keeps its member', members(rendered, 'NB'), ['f'])

  const mixed = kotlin(lines('package demo', 'class M', '{', '  class Inner {', '    fun g() {}', '  }', '  fun h() {}', '}'))
  check('one type with the brace on its own line, one without', mixed.map((entry) => entry.slice(0, entry.indexOf('['))), ['demo.M', 'demo.M.Inner'])
  check('the outer body still reads around the nested one', members(mixed, 'M'), ['h'])
}

/* ------------------------------------------- [5] nothing else moved */

{
  check('a brace on the same line reads as before', members(kotlin(lines('package demo', 'class K {', '  fun f() {}', '}')), 'K'), ['f'])
  check(
    'an Allman field and a method in one class',
    java(lines('package demo;', 'public class M', '{', '  private int x;', '  public int getX() { return x; }', '}')),
    ['demo.M[class||getX]'],
  )
  check(
    'a Kotlin property with an indented getter is untouched',
    members(kotlin(lines('package demo', 'class P {', '  val x: Int', '    get() = 1', '  fun f() {}', '}')), 'P'),
    ['getX', 'f'],
  )
  check(
    'an empty body on the next line is still an empty type',
    members(kotlin(lines('package demo', 'data class D(val a: Int)', '{', '}')), 'D'),
    ['getA'],
  )
}

/* ------------------------- [6] the lookahead does not eat what follows */

{
  check(
    'a property whose type starts the next line is not swallowed',
    members(kotlin(lines('package demo', 'class A {', '  val x', '    : Int = 1', '}', 'class B', '{', '  fun g() {}', '}')), 'B'),
    ['g'],
  )
  check(
    'two types both with the brace on their own line',
    kotlin(lines('package demo', 'class First', '{', '  fun a() {}', '}', 'class Second', '{', '  fun b() {}', '}')).map((entry) =>
      entry.slice(0, entry.indexOf('[')),
    ),
    ['demo.First', 'demo.Second'],
  )
  check(
    'a function whose body brace is on the next line is one declaration',
    members(kotlin(lines('package demo', 'class F {', '  fun f()', '  {', '    println(1)', '  }', '}')), 'F'),
    ['f'],
  )
  check(
    'a trailing comma still continues a constructor',
    members(kotlin(lines('package demo', 'class G(', '  val a: Int,', '  val b: Int,', ')', '{', '  fun g() {}', '}')), 'G'),
    ['getA', 'getB', 'g'],
  )
}

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1