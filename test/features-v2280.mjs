/**
 * v2.28.0 — the enum constant region is read with brackets, not with a pattern.
 *
 * An enum's constants end at the first `;` that belongs to the body, and the
 * constants themselves are separated by commas at bracket depth zero. Both were
 * answered by hand-written code in `apisurface.ts`: a depth counter over the raw
 * text, and a pattern that required a constant to be `name` or
 * `name(<no parenthesis inside>)`. Everything a real constant carries broke one
 * of them —
 *
 *   A(1 > 2 ? 1 : 0), B      the `>` was counted as a bracket, the comma after
 *                            the arguments fell at the wrong depth, both gone
 *   A(x -> x + 1), B         same, through the arrow's `>`
 *   A(Math.max(1, 2)), B     the pattern's `[^)]*` stopped at the inner `)`
 *   A(new int[]{1, 2}[0])    the brace in the arguments ended the constant early
 *   @Deprecated A, B         the pattern anchored on the name, so the annotation
 *                            meant no name at all
 *   A { … }, B  (Kotlin)     only constants without a body were read per line
 *
 * Every one of them reads as a removal of a constant the jar still lists.
 *
 * The region cut and the name reader both live in `scan.ts` now, masked, so a
 * literal cannot move the depth. No jar, no JDK: the evidence is source against
 * source, on shapes whose answer is not in doubt.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2280-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const apisurface = await load('forward/engineering/apisurface.js')
const scan = await load('toolkit/scan.js')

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

const javaOne = (text) =>
  apisurface
    .extractApi([{ relative: 'src/main/java/demo/E.java', language: 'java', text }])
    .map((type) => `${type.name}[${type.kind}|${type.members.map((member) => member.name).join(' ')}]`)

const kotlinOne = (text) =>
  apisurface
    .extractApi([{ relative: 'src/main/kotlin/demo/E.kt', language: 'kotlin', text }])
    .map((type) => `${type.name}[${type.kind}|${type.members.map((member) => member.name).join(' ')}]`)

const constants = (rendered, name) => {
  const line = rendered.find((entry) => entry.startsWith(`${name}[`))
  return line === undefined ? [] : line.slice(line.indexOf('|') + 1, -1).split(' ').filter((part) => part !== '')
}

/* ---------------------------------------- [1] the region cut is a bracket walk */

{
  assert(scan.topLevelIndexOf('a; b', ';') === 1, 'a top-level `;` is found where it sits')
  assert(scan.topLevelIndexOf('f(a; b)', ';') === -1, 'a `;` inside parentheses is not top level')
  assert(scan.topLevelIndexOf('A { int x; }', ';') === -1, 'a `;` inside a brace is not top level')
  assert(scan.topLevelIndexOf('A(";"), B', ';') === -1, 'a `;` inside a string literal is not top level')
  assert(scan.topLevelIndexOf('A { }; B', ';') === 5, 'the first `;` after a body is the answer')
  assert(scan.topLevelIndexOf('A { }', '{') === 2, 'asking for `{` answers with the brace that opens a body')
  assert(scan.topLevelIndexOf('A(new int[]{1})', '{') === -1, 'a brace inside the arguments is not the body')
  assert(scan.topLevelIndexOf('x; y; z', ';', { from: 2, to: 9 }) === 4, 'the window is honoured')
  assert(scan.topLevelIndexOf('x; y; z', ';', { from: 2, to: 4 }) === -1, 'a `;` past the window is not returned')
}

/* ------------------------------- [2] a constant's arguments are an expression */

{
  const rendered = javaOne('enum E { A(1 > 2 ? 1 : 0), B; public void f() {} }')
  check('a `>` in the arguments does not split the constants', constants(rendered, 'E'), ['A', 'B', 'f'])
  check('a `<` in the arguments does not split the constants', constants(javaOne('enum E { A(1 < 2 ? 1 : 0), B; public void f() {} }'), 'E'), [
    'A',
    'B',
    'f',
  ])
  check('an arrow in the arguments keeps both constants', constants(javaOne('enum E { A(x -> x + 1), B; public void f() {} }'), 'E'), [
    'A',
    'B',
    'f',
  ])
  check(
    'two comparisons in one argument still read',
    constants(javaOne('enum E { A(Math.max(1 < 2 ? 1 : 2, 3 > 4 ? 5 : 6)), B; public void f() {} }'), 'E'),
    ['A', 'B', 'f'],
  )
  check('a nested call in the arguments keeps the name', constants(javaOne('enum E { A(Math.max(1, 2)), B; }'), 'E'), ['A', 'B'])
  check('a diamond in the arguments keeps the name', constants(javaOne('enum E { A(new java.util.ArrayList<>()), B; }'), 'E'), [
    'A',
    'B',
  ])
  check(
    'an array initialiser in the arguments keeps the name',
    constants(javaOne('enum E { A(new String[]{"a", "b"}[0].trim()), B; }'), 'E'),
    ['A', 'B'],
  )
  check('a generic call in the arguments keeps the name', constants(javaOne('enum E { A(java.util.List.<String>of("a")), B; }'), 'E'), [
    'A',
    'B',
  ])
  check('an annotated constant keeps its name', constants(javaOne('enum E { @Deprecated A, B; }'), 'E'), ['A', 'B'])
  check(
    'two annotations on a constant keep its name',
    constants(javaOne('enum E { @Deprecated @SuppressWarnings("x") A, B; }'), 'E'),
    ['A', 'B'],
  )
}

/* ------------------------------------------- [3] a constant may carry a body */

{
  check('a constant with a body on one line is still a constant', constants(javaOne('enum E { A { void g() {} }, B; public void f() {} }'), 'E'), [
    'A',
    'B',
    'f',
  ])
  check(
    'a constant body holding a string with a semicolon is still a constant',
    constants(javaOne('enum E { A { String s() { return ";"; } }, B; }'), 'E'),
    ['A', 'B'],
  )
  check(
    'a constant body holding a brace in a string does not swallow the region',
    constants(javaOne('enum E { A { String s() { return "{"; } }, B; public void f() {} }'), 'E'),
    ['A', 'B', 'f'],
  )
  check(
    'a constant with a multi-line body in Kotlin is read once',
    constants(kotlinOne('enum class E {\n  A {\n    fun g() {}\n  },\n  B;\n  fun f() {}\n}'), 'E'),
    ['A', 'B', 'f'],
  )
}

/* ---------------------------------------- [4] what follows the constants区 */

{
  check('fields and methods after the constants are read', constants(javaOne('enum E { A, B; private final int x = 1; public int getX() { return x; } }'), 'E'), [
    'A',
    'B',
    'getX',
  ])
  check('an enum with no constants keeps its methods', constants(javaOne('enum E { ; public void f() {} }'), 'E'), ['f'])
  check('an enum with no semicolon has only constants', constants(javaOne('enum E { A, B }'), 'E'), ['A', 'B'])
  check('a static initialiser after the constants is not a constant', constants(javaOne('enum E { A, B; static { } public void f() {} }'), 'E'), [
    'A',
    'B',
    'f',
  ])
  check('a trailing comma produces no blank constant', constants(javaOne('enum E { A, B,; public void f() {} }'), 'E'), ['A', 'B', 'f'])
  check(
    'a nested enum is read inside its owner',
    javaOne('class Outer { enum E { A, B; public void f() {} } }').join(' '),
    'Outer[class|] E[enum|A B f]',
  )
}

/* ------------------------------------------------ [5] Kotlin, same two rules */

{
  check('Kotlin constants then a method', constants(kotlinOne('enum class E {\n  A, B;\n  fun f() {}\n}'), 'E'), ['A', 'B', 'f'])
  check(
    'Kotlin constants with arguments then a method',
    constants(kotlinOne('enum class E {\n  A(1), B(2);\n  fun f() {}\n}'), 'E'),
    ['A', 'B', 'f'],
  )
  check(
    'a Kotlin comparison in the arguments keeps both constants',
    constants(kotlinOne('enum class E {\n  A(if (1 < 2) 1 else 2), B;\n  fun f() {}\n}'), 'E'),
    ['A', 'B', 'f'],
  )
  check(
    'a Kotlin nested call in the arguments keeps the name',
    constants(kotlinOne('enum class E {\n  A(maxOf(1, 2)),\n  B;\n  fun f() {}\n}'), 'E'),
    ['A', 'B', 'f'],
  )
  check(
    'an annotated Kotlin constant keeps its name',
    constants(kotlinOne('enum class E {\n  @Deprecated("x") A,\n  B;\n  fun f() {}\n}'), 'E'),
    ['A', 'B', 'f'],
  )
  check(
    'a Kotlin enum with constructor parameters reads the property and the constants',
    constants(kotlinOne('enum class E(val v: Int) {\n  A(1), B(2);\n  fun f() {}\n}'), 'E'),
    ['getV', 'A', 'B', 'f'],
  )
  check('a Kotlin enum with no members has only constants', constants(kotlinOne('enum class E {\n  A, B\n}'), 'E'), ['A', 'B'])
  check(
    'a Kotlin enum nested in a class is read inside its owner',
    kotlinOne('class Outer {\n  enum class E {\n    A;\n    fun f() {}\n  }\n}').join(' '),
    'Outer[class|] E[enum|A f]',
  )
}

/* ------------------------------------------------------- [6] a whole file each */

{
  const java = javaOne(`
public enum Status {
    OK(200, "OK"),
    NOT_FOUND(404, "Not Found"),
    SERVER_ERROR(500, "Error") {
        @Override
        public boolean isRetryable() {
            return true;
        }
    };

    private final int code;
    private final String label;

    Status(int code, String label) {
        this.code = code;
        this.label = label;
    }

    public int getCode() {
        return code;
    }

    public boolean isRetryable() {
        return false;
    }
}`)
  check('a real enum file reads every constant and every method', constants(java, 'Status'), [
    'OK',
    'NOT_FOUND',
    'SERVER_ERROR',
    'getCode',
    'isRetryable',
  ])
  check('the constants keep the order they are written in', constants(java, 'Status').slice(0, 3), ['OK', 'NOT_FOUND', 'SERVER_ERROR'])

  const kotlin = kotlinOne(`
enum class Mode(val wire: String) {
    FAST("fast"),
    SAFE("safe") {
        override fun toString(): String = "safe-mode"
    };

    fun same(other: Mode): Boolean = this == other
}`)
  check('a real Kotlin enum file reads every constant and method', constants(kotlin, 'Mode'), ['getWire', 'FAST', 'SAFE', 'same'])
  check('a constant with a body does not disappear from the Kotlin file', constants(kotlin, 'Mode').includes('SAFE'), true)
}

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1