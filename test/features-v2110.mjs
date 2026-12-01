/**
 * v2.11.0 — the lexical pass reads the whole file, not one line at a time.
 *
 * Before this version every structural scan called `stripStringsAndComments(line,
 * state)` and let the caller guess the block-comment state from
 * `endsWith('/*')`. That guess is fine while a literal never spans a line. A
 * Kotlin raw string and a Java text block both do, and then every line of the
 * literal is read as code: one `{` inside it opens a body that never closes, one
 * `}` closes the type early. Both were measured against this reader:
 *
 *   val open = """
 *       if (x) {
 *       """
 *   fun after(): Int = 1        →  `after` vanished (the raw string drew the body)
 *
 *   val close = """
 *       }
 *       """
 *   fun after(): Int = 1        →  `after` reappeared on the file facade
 *
 * The fix is not a parser: it is one pass over the file that tracks the state
 * itself, and a mask of exactly the same length, so `indexOf`, `slice` and the
 * `fromColumn` arithmetic downstream stay aligned with the raw line.
 *
 * What this version does not fix, and the tests below pin as boundaries rather
 * than promises: an annotation whose string contains `)` is still dropped
 * (`@JvmName("a)b")` falls back to the property name), and a type whose whole
 * body sits on one line still reads as having no members. Both are grammar, not
 * lexing — see `docs/maintenance/2026-12-01-syntax-tree-cost.md`.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2110-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const apisurface = await load('forward/engineering/apisurface.js')
const mask = await load('toolkit/mask.js')
const javasource = await load('toolkit/javasource.js')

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

/** Every member of every type, as `Name[member member …]`, keyed by full name. */
function surface(language, text) {
  const types = apisurface.extractApi([{ path: 'demo/Probe.kt', relative: 'demo/Probe.kt', text, language }])
  return types.map((type) => `${type.fqn ?? type.name}[${type.members.map((member) => member.name).join(' ')}]`)
}

const kotlin = (body) => `package demo\n\n${body}\n`
const java = (body) => `package demo;\n\n${body}\n`

process.stdout.write('\n[1] 跨行字面量里的括号不再是代码\n')

await check('a lone { in a raw string does not swallow what follows', () => {
  const types = surface('kotlin', kotlin('object Text {\n    val open = """\n        if (x) {\n        """\n\n    fun after(): Int = 1\n}'))
  assert(JSON.stringify(types) === JSON.stringify(['demo.Text[getOpen after]']), `got ${JSON.stringify(types)}`)
})

await check('a lone } in a raw string does not hand members to the facade', () => {
  const types = surface('kotlin', kotlin('object Text {\n    val close = """\n        }\n        """\n\n    fun after(): Int = 1\n}'))
  assert(JSON.stringify(types) === JSON.stringify(['demo.Text[getClose after]']), `got ${JSON.stringify(types)}`)
})

await check('balanced braces inside a raw string still read as a literal', () => {
  const types = surface('kotlin', kotlin('class Doc {\n    val text = """\n        { }\n        """\n\n    fun after(): Int = 2\n}'))
  assert(JSON.stringify(types) === JSON.stringify(['demo.Doc[getText after]']), `got ${JSON.stringify(types)}`)
})

await check('a lone { in a Java text block does not swallow the members after it', () => {
  const types = surface('java', java('public class Blocks {\n    String text = """\n        {\n        """;\n\n    public int after() { return 1; }\n}'))
  assert(JSON.stringify(types) === JSON.stringify(['demo.Blocks[after]']), `got ${JSON.stringify(types)}`)
})

process.stdout.write('\n[2] 注释：Kotlin 嵌套，Java 不嵌套\n')

await check('a nested Kotlin block comment is one comment', () => {
  const types = surface('kotlin', kotlin('class Notes {\n    /* outer /* inner */ still comment */\n    fun after(): Int = 1\n}'))
  assert(JSON.stringify(types) === JSON.stringify(['demo.Notes[after]']), `got ${JSON.stringify(types)}`)
})

await check('a Java block comment ends at the first close, so the rest is code', () => {
  const types = surface('java', java('public class Notes {\n    /* outer /* inner */\n    public int after() { return 1; }\n}'))
  assert(JSON.stringify(types) === JSON.stringify(['demo.Notes[after]']), `got ${JSON.stringify(types)}`)
})

await check('a comment marker inside a string is not a comment', () => {
  const types = surface('kotlin', kotlin('class Marks {\n    fun one(): String = "// not a comment"\n    fun two(): String = "/* nor this */"\n}'))
  assert(JSON.stringify(types) === JSON.stringify(['demo.Marks[one two]']), `got ${JSON.stringify(types)}`)
})

await check('an interpolation inside a raw string is masked with the string', () => {
  const types = surface('kotlin', kotlin('class Interp {\n    fun pick(x: Boolean): String = """\n        ${if (x) "{" else "}"}\n        """\n\n    fun after(): Int = 1\n}'))
  assert(JSON.stringify(types) === JSON.stringify(['demo.Interp[pick after]']), `got ${JSON.stringify(types)}`)
})

process.stdout.write('\n[3] 掩码的不变量\n')

await check('the mask keeps one line per line and one character per character', () => {
  const text = 'class A {\n    val s = """\n        { x }\n        """\n    fun b(): Int = 1\n}\n'
  const lines = text.split(/\r?\n/)
  const masked = mask.maskSourceLines(text, { nestedBlockComments: true })
  assert(masked.length === lines.length, `lines ${masked.length} vs ${lines.length}`)
  const misaligned = lines.findIndex((line, index) => (masked[index] ?? '').length !== line.length)
  assert(misaligned < 0, `line ${misaligned + 1} changed length`)
})

await check('on ordinary code the mask is what the old per-line pass produced', () => {
  const lines = [
    'package demo',
    '',
    'class Plain {',
    '    val name: String = "plain"',
    '    fun pick(text: String = "(", n: Int = 1): String { return text }',
    "    val c: Char = 'x'",
    '    // a comment ) with { brace',
    '    /* block <T> */ fun after(): Int = 1',
    '}',
    '',
  ]
  const masked = mask.maskSourceLines(lines.join('\n'), { nestedBlockComments: true })
  for (let index = 0; index < lines.length; index += 1) {
    const old = javasource.stripStringsAndComments(lines[index], { inBlockComment: false })
    assert(masked[index] === old, `line ${index + 1}: ${JSON.stringify(masked[index])} vs ${JSON.stringify(old)}`)
  }
})

await check('an unterminated string stops at its own line', () => {
  const text = 'class Broken {\n    val s = "unterminated\n    fun after(): Int = 1\n}\n'
  const masked = mask.maskSourceLines(text, { nestedBlockComments: true })
  assert(masked[2].includes('fun after'), `masked: ${JSON.stringify(masked[2])}`)
})

await check('a stray quote does not mask the rest of its line', () => {
  const text = "class Odd {\n    fun tick(): Char = 'x\n}\n"
  const masked = mask.maskSourceLines(text, { nestedBlockComments: true })
  assert(masked[1].includes('fun tick'), `masked: ${JSON.stringify(masked[1])}`)
})

await check('the single-line helper is still exported for callers outside this reader', () => {
  assert(typeof javasource.stripStringsAndComments === 'function', 'stripStringsAndComments is gone')
  assert(javasource.stripStringsAndComments('a "b" c') === 'a     c', 'the helper changed shape')
})

process.stdout.write('\n[4] 边界：这两条是语法问题，不是词法问题\n')

await check('an annotation whose string holds ) is still dropped (B tier)', () => {
  const types = surface('kotlin', kotlin('class Renamed {\n    @get:JvmName("a)b")\n    val name: String = "n"\n}'))
  assert(JSON.stringify(types) === JSON.stringify(['demo.Renamed[getName]']), `got ${JSON.stringify(types)}`)
})

await check('a type written on one line still reports no members (B tier)', () => {
  const types = surface('kotlin', kotlin('class One { fun a(): Int = 1 }'))
  assert(JSON.stringify(types) === JSON.stringify(['demo.One[]']), `got ${JSON.stringify(types)}`)
})

process.stdout.write(`\nv2.11.0 whole-file mask: ${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1
