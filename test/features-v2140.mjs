/**
 * v2.14.0 — the Kotlin reader walks declarations, not lines.
 *
 * Until now `extractKotlin` kept a brace depth and a stack of open types, and read
 * a line as a declaration only when the depth happened to equal the body's. Every
 * shape that did not line up with that picture needed a special case, and the
 * special cases accumulated: seven of them since v1.10.0. A declaration, though,
 * ends where its grammar ends — at a brace that closes its body, at a `;`, or at a
 * newline with nothing left open — so this version answers one question (where does
 * this declaration end?) and then classifies the span it got.
 *
 * What that buys, and what this suite pins:
 *
 *   class Outer {
 *     class Inner { … }        →  `demo.Outer.Inner` is a type of its own
 *   }
 *
 * `[1]` is that: a nested type is now reported, at any depth, under any enclosing
 * kind. `[2]` is the other half — declarations whose text spans lines because the
 * author wrote them that way (`when` initialiser, multi-line signature, lambda
 * initialiser, delegation, a class head over several lines). `[3]` is what must not
 * move: everything the line walk already got right, including the two boundaries
 * v2.13.0 read from tokens.
 *
 * The baseline in `test/fixtures/parser/baseline.json` is the wider guard: its
 * 421 source sets went from 596 to 614 types, and every member in every one of them
 * is unchanged.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2140-'))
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

process.stdout.write('\n[1] 嵌套类型是一个类型\n')

await check('a class inside a class is its own type', () => {
  const text = kotlin('class Outer {\n  class Inner {\n    fun f(): Int = 1\n  }\n}')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Outer[]', 'demo.Outer.Inner[method:f()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('three levels deep keeps the whole path', () => {
  const text = kotlin('class A {\n  class B {\n    class C {\n      fun g(): Int = 1\n    }\n  }\n}')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.A[]', 'demo.A.B[]', 'demo.A.B.C[method:g()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a class inside an object is nested under the object', () => {
  const text = kotlin('object Module {\n  class Thing {\n    fun t(): Int = 1\n  }\n}')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Module[]', 'demo.Module.Thing[method:t()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a class inside a companion is nested under the companion', () => {
  const text = kotlin('class A {\n  companion object {\n    class Hidden {\n      fun h(): Int = 1\n    }\n  }\n}')
  assert(
    JSON.stringify(keys(text)) ===
      JSON.stringify(['demo.A[]', 'demo.A.Companion[]', 'demo.A.Companion.Hidden[method:h()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('an enum inside a class reports its constants under the enum', () => {
  const text = kotlin('class Host {\n  enum class Mode {\n    A,\n    B\n  }\n}')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Host[]', 'demo.Host.Mode[field:A field:B]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a nested type carries no members of its own when it has none', () => {
  const text = kotlin('class Outer {\n  class Empty\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Outer[]', 'demo.Outer.Empty[]']), `got ${JSON.stringify(keys(text))}`)
})

process.stdout.write('\n[2] 声明按语法定界，不按行\n')

await check('a when expression initialiser keeps the property', () => {
  const text = kotlin(
    'class Branch(val value: Int) {\n  val label = when (value) {\n    1 -> "one"\n    else -> "many"\n  }\n}',
  )
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Branch[method:getValue() method:getLabel()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a lambda initialiser keeps the property', () => {
  const text = kotlin('class Api {\n  val h: () -> Unit = {\n    println(1)\n  }\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Api[method:getH()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a delegation keeps the property', () => {
  const text = kotlin('class Api {\n  val lazyThing: List<Int> by lazy {\n    listOf(1)\n  }\n}')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Api[method:getLazyThing()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a signature written over several lines is one declaration', () => {
  const text = kotlin('class Api {\n  fun take(\n    a: Int,\n    b: String\n  ): Boolean = true\n}')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Api[method:take(Int,String)]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a class head written over several lines still names its properties', () => {
  const text = kotlin('class Wide(\n  val a: Int,\n  val b: String\n)')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Wide[method:getA() method:getB()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a wildcard import does not swallow the declaration after it', () => {
  const text = 'package demo\n\nimport kotlin.math.*\nclass After {\n  fun f(): Int = 1\n}\n'
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.After[method:f()]']), `got ${JSON.stringify(keys(text))}`)
})

process.stdout.write('\n[3] 行扫描本来就读对的东西不能动\n')

await check('a one-line body is still read', () => {
  const text = kotlin('class One { fun a(): Int = 1 }')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.One[method:a()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a body closing on its own line is still read', () => {
  const text = kotlin('class Two {\n  fun a(): Int = 1\n}\n')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Two[method:a()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a top-level function is still the file facade static member', () => {
  const surface = typesOf('package demo\n\nfun helper(): Int = 1\n')
  assert(surface.length === 1, `got ${surface.length} types`)
  const facade = surface[0]
  assert(facade.name === 'ProbeKt', `facade name ${facade.name}`)
  assert(facade.members.map((member) => apisurface.memberKey(member)).join(' ') === 'method:helper()', 'facade members')
})

await check('an extension property is still the accessor with the receiver', () => {
  const text = 'package demo\n\nval Block.id: String get() = "x"\n'
  const surface = typesOf(text)
  assert(surface.length === 1, `got ${surface.length} types`)
  assert(surface[0].members[0].params.join(',') === 'Block', `params ${surface[0].members[0].params.join(',')}`)
})

await check('a member declared after a one-line body is not swallowed by it', () => {
  const text = kotlin('class Api {\n  fun a(): Int = 1\n  fun b(): Int = 2\n}')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Api[method:a() method:b()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a string holding a brace does not open a body', () => {
  const text = kotlin('class Api {\n  val open: String = "{"\n  fun after(): Int = 1\n}')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Api[method:getOpen() method:after()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('an annotation written on its own line still reaches the declaration', () => {
  const text = kotlin('class Api {\n  @JvmName("kept")\n  fun take(): Int = 1\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.Api[method:kept()]']), `got ${JSON.stringify(keys(text))}`)
})

process.stdout.write('\n')

process.stdout.write(`${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1