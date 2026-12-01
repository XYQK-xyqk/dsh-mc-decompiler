/**
 * v2.13.0 — two syntax boundaries fall, and both are read by token, not by pattern.
 *
 * Both were pinned as "still unsupported" by earlier versions, and both were
 * pinned for the same reason: a pattern cannot see what it has not tokenised.
 *
 *   @get:JvmName("a)b")
 *   val name: String = "n"      →  accessor read as `getName`, the argument lost
 *
 *   class One { fun a(): Int = 1 }  →  `demo.One[]`, the whole body read as empty
 *
 * The first happens because `KT_ANNOTATION` closed the argument list at the
 * first `)`, and the `)` inside the string is not a punctuation mark. The second
 * because the loop reads a line only when the brace depth equals the body's, and
 * a body that closes on its own line never has such a line.
 *
 * So: the annotations are scanned as tokens, with the argument list closed by
 * counting `(`/`)` tokens and the name taken from the first `string` token; and
 * a body whose braces both fall on the declaration line is read at that line,
 * split at top-level `;`, before the scope pops.
 *
 * The eight rows in [3] are the shapes that must not move: they are what the
 * three-line spelling of each case already gave.
 */

import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2130-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const apisurface = await load('forward/engineering/apisurface.js')

let passed = 0
let failed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write('  ok   ' + name + '\n')
  } catch (error) {
    failed += 1
    process.stdout.write('  FAIL ' + name + ' — ' + (error && error.message ? error.message : String(error)) + '\n')
  }
}

const kotlin = (body) => `package demo\n\n${body}\n`

function typesOf(text, language = 'kotlin') {
  return apisurface.extractApi([{ path: 'demo/Probe.kt', relative: 'demo/Probe.kt', text, language }])
}

/** `fqn[method:a() method:b()]` — full key, so parameters and names both show. */
function keys(text, language = 'kotlin') {
  return typesOf(text, language).map(
    (type) => `${type.fqn ?? type.name}[${type.members.map((member) => apisurface.memberKey(member)).join(' ')}]`,
  )
}

/** The type a reader can name, so a wrong type is visible and not just a wrong name. */
function typeOfMember(text, typeName, memberName) {
  const type = typesOf(text).find((candidate) => (candidate.fqn ?? candidate.name) === typeName)
  const member = type?.members.find((candidate) => candidate.name === memberName)
  return member?.type ?? ''
}

process.stdout.write('\n[1] 注解参数是一个字符串，里面的 ) 是文本\n')

await check('a use-site JvmName whose argument holds ) names the accessor', () => {
  const text = kotlin('class Api {\n    @get:JvmName("a)b")\n    val name: String = "n"\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Api[method:a)b()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a function JvmName whose argument holds ) names the function', () => {
  const text = kotlin('class Api {\n    @JvmName("count)")\n    fun take(): Int = 1\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Api[method:count)()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('an argument that holds an unpaired ( is still the name', () => {
  const text = kotlin('class Api {\n    @JvmName("x(y")\n    fun take(): Int = 1\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Api[method:x(y()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a JvmName after another annotation is still found', () => {
  const text = kotlin('class Api {\n    @Suppress("unused", "a)b")\n    @JvmName("kept")\n    fun take(): Int = 1\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Api[method:kept()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a nested call inside the argument list is not mistaken for the argument', () => {
  const text = kotlin('class Api {\n    @Suppress("x", f(y))\n    fun plain(): Int = 1\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Api[method:plain()]']), `got ${JSON.stringify(keys(text))}`)
})

process.stdout.write('\n[2] 花括号合上在同一行的体，成员照样读\n')

await check('a one-line body reports the function inside it', () => {
  const text = kotlin('class One { fun a(): Int = 1 }')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.One[method:a()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a one-line body reports both of two members, split at ;', () => {
  const text = kotlin('class Two { val b: Int = 2; fun c(): String = "s" }')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Two[method:getB() method:c()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a one-line body with an empty function body still reports the function', () => {
  const text = kotlin('class Three { fun d() {} }')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Three[method:d()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a one-line enum reports its constants', () => {
  const text = kotlin('enum class Four { A, B }')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Four[field:A field:B]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a one-line body carries the annotations inside it', () => {
  const text = kotlin('class Six { @JvmStatic fun f() = 1 }')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Six[method:f()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a declaration after a one-line body does not land inside it', () => {
  const text = kotlin('class Five { fun e() = 1 }\nfun after() = 2')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Five[method:e()]', 'demo.ProbeKt[method:after()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

process.stdout.write('\n[3] 守卫：这些形状本来就这样，别动\n')

await check('a three-line body is unchanged', () => {
  const text = kotlin('class Seven {\n    fun g(): Int = 1\n    val h: Int = 2\n}')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Seven[method:g() method:getH()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('an empty body followed by a top-level function still separates them', () => {
  const text = kotlin('class Eight { }\nfun after() = 2')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Eight[]', 'demo.ProbeKt[method:after()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('an annotation on its own line still reaches the member below it', () => {
  const text = kotlin('class Nine {\n    @JvmStatic\n    fun i(): Int = 1\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Nine[method:i()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a primary constructor property keeps its accessor when the body is one line', () => {
  const text = kotlin('class Ten(val count: Int) { fun j() = 1 }')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Ten[method:getCount() method:j()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a brace inside a string does not open or close a body', () => {
  const text = kotlin('class Eleven {\n    fun k(): String = "{"\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Eleven[method:k()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a lone brace in a raw string still does not swallow the next type', () => {
  const text = kotlin('val text = """\n{\n"""\nclass Twelve { fun l() = 1 }')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.ProbeKt[method:getText()]', 'demo.Twelve[method:l()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a one-line object reports its members', () => {
  const text = kotlin('object Thirteen { fun m() = 1 }')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Thirteen[method:m()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a one-line interface reports its member as public', () => {
  const text = kotlin('interface Fourteen { fun n(): Int }')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Fourteen[method:n()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('the declared return type inside a one-line body is read', () => {
  const text = kotlin('class Fifteen { fun p(): String = "s" }')
  assert(typeOfMember(text, 'demo.Fifteen', 'p') === 'String', `got ${typeOfMember(text, 'demo.Fifteen', 'p')}`)
})

await check('a one-line body with a semicolon inside a string does not split there', () => {
  const text = kotlin('class Sixteen { val q: String = "a;b"; fun r(): Int = 1 }')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Sixteen[method:getQ() method:r()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a Java one-line body reports the method inside it', () => {
  const text = 'package demo;\n\npublic class Seventeen { public int s() { return 1; } }\n'
  assert(
    JSON.stringify(keys(text, 'java')) === JSON.stringify(['demo.Seventeen[method:s()]']),
    `got ${JSON.stringify(keys(text, 'java'))}`,
  )
})

await check('a type after a Java one-line body is not filed inside it', () => {
  const text = 'package demo;\n\npublic class A1 { public int s() { return 1; } }\n\npublic class A2 { public int t() { return 1; } }\n'
  assert(
    JSON.stringify(keys(text, 'java')) === JSON.stringify(['demo.A1[method:s()]', 'demo.A2[method:t()]']),
    `got ${JSON.stringify(keys(text, 'java'))}`,
  )
})

await check('a Java one-line enum reports its constants', () => {
  const text = 'package demo;\n\npublic enum A3 { ALPHA, BETA }\n'
  assert(
    JSON.stringify(keys(text, 'java')) === JSON.stringify(['demo.A3[field:ALPHA field:BETA]']),
    `got ${JSON.stringify(keys(text, 'java'))}`,
  )
})

process.stdout.write(`\nv2.13.0 token-read syntax boundaries: ${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1