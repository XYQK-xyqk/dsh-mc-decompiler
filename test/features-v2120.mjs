/**
 * v2.12.0 — the token stream, before anything is built on it.
 *
 * `apisurface.ts` still scans lines; this module is the base for stopping that,
 * and in this version nothing imports it. Two invariants are asserted here, and
 * they are what make an incremental swap possible:
 *
 *   1. lossless — the tokens joined are the input, character for character, so
 *      a caller can always fall back to the raw text and a position is a
 *      coordinate into the original file;
 *   2. the same classification as the mask — blanking every comment, string and
 *      char token reproduces `maskSource`, so the tokenizer cannot disagree with
 *      the layer the scanners trust today.
 *
 * The last section runs both over the committed parser corpus (554 files taken
 * from the suites themselves), which is the only reason to believe the second
 * invariant rather than hope for it.
 */

import { readFile, mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2120-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const tokens = await load('toolkit/tokens.js')
const mask = await load('toolkit/mask.js')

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

/** Kinds in order, which is easier to read in a failure than a list of objects. */
const kinds = (text, options) => tokens.tokenizeSource(text, options).map((token) => token.kind)
/** Texts of the tokens that are not plain whitespace. */
const pieces = (text, options) =>
  tokens.tokenizeSource(text, options)
    .filter((token) => token.kind !== 'space')
    .map((token) => token.text)

const kotlin = (body) => `package demo\n\n${body}\n`
const java = (body) => `package demo;\n\n${body}\n`

process.stdout.write('\n[1] 无损，且位置指向原文\n')

await check('every token concatenated is the input, character for character', () => {
  const text = kotlin('object Numbers {\n    val a = 1\n    val b = """\n        raw\n        """\n    // note\n    val c = \'x\'\n}')
  const list = tokens.tokenizeSource(text)
  assert(list.map((token) => token.text).join('') === text, 'tokens do not join back to the input')
})

await check('a token starts exactly where its line and column say', () => {
  const text = kotlin('object Where {\n    val count = 2\n}')
  const rows = text.split('\n')
  for (const token of tokens.tokenizeSource(text)) {
    const row = rows[token.line - 1]
    assert(row !== undefined, `token at line ${token.line} but the file has ${rows.length} lines`)
    const first = token.text.slice(0, 1)
    if (first === '\n' || first === '\r') continue
    assert(row.startsWith(first, token.column), `token ${JSON.stringify(token.text)} is not at ${token.line}:${token.column}`)
  }
})

await check('line numbers are 1-based and count every newline', () => {
  const text = 'a\nb\n\nc'
  const last = tokens.tokenizeSource(text).at(-1)
  assert(last.line === 4, `last token is on line ${last.line}, expected 4`)
  assert(last.column === 0, `last token starts at column ${last.column}, expected 0`)
})

await check('a multi-line literal is one token, not one per line', () => {
  const text = kotlin('val text = """\n    one\n    two\n    """\nval after = 1')
  const strings = tokens.tokenizeSource(text).filter((token) => token.kind === 'string')
  assert(strings.length === 1, `${strings.length} string tokens, expected 1`)
  assert(strings[0].text.split('\n').length === 4, `literal spans ${strings[0].text.split('\n').length} lines`)
})

process.stdout.write('\n[2] 种类\n')

await check('a raw string holds braces and parens and is still one string', () => {
  const text = 'val t = """\n    if (x) { y() }\n    """'
  const expected = ['word', 'space', 'word', 'space', 'punct', 'space', 'string']
  assert(JSON.stringify(kinds(text)) === JSON.stringify(expected), `got ${JSON.stringify(kinds(text))}`)
})

await check('a Java text block is one string token', () => {
  const text = 'String t = """\n    {\n    """;'
  const list = tokens.tokenizeSource(text)
  const strings = list.filter((token) => token.kind === 'string')
  assert(strings.length === 1, `${strings.length} string tokens`)
  assert(strings[0].text.endsWith('"""'), 'the text block token does not close')
})

await check('character literals with an escape are one char token', () => {
  const text = "val a = '\\n'\nval b = 'x'"
  const chars = tokens.tokenizeSource(text).filter((token) => token.kind === 'char')
  assert(chars.length === 2, `${chars.length} char tokens, expected 2`)
  assert(chars[0].text === "'\\n'", `first char token is ${JSON.stringify(chars[0].text)}`)
})

await check('a quote that never closes on its line is punct, and the rest of the line stays code', () => {
  const list = tokens.tokenizeSource("val a = 1 + '")
  assert(list.at(-1).kind === 'punct', `last token is ${list.at(-1).kind}`)
  assert(list.at(-1).text === "'", `last token is ${JSON.stringify(list.at(-1).text)}`)
})

await check('an unterminated string stops at the line end', () => {
  const text = 'val a = "open\nval b = 2'
  const list = tokens.tokenizeSource(text)
  const string = list.find((token) => token.kind === 'string')
  assert(string.text === '"open', `string token is ${JSON.stringify(string.text)}`)
  assert(list.some((token) => token.kind === 'word' && token.text === 'b'), 'the next line was swallowed')
})

await check('numbers and identifiers split where a reader expects', () => {
  const text = 'val x = 1.5f + 0x1F\nval y = foo_bar$1'
  assert(JSON.stringify(pieces(text).filter((p) => p === '1.5f' || p === '0x1F' || p === 'foo_bar$1')) === JSON.stringify(['1.5f', '0x1F', 'foo_bar$1']), `got ${JSON.stringify(pieces(text))}`)
})

process.stdout.write('\n[3] 注释：Kotlin 嵌套，Java 不嵌套\n')

await check('a nested Kotlin block comment is one token', () => {
  const text = '/* outer /* inner */ still */ code'
  const first = tokens.tokenizeSource(text, { nestedBlockComments: true })[0]
  assert(first.kind === 'comment', `first token is ${first.kind}`)
  assert(first.text === '/* outer /* inner */ still */', `comment is ${JSON.stringify(first.text)}`)
})

await check('with the Java rule the same comment ends at the first close', () => {
  const text = '/* outer /* inner */ still */ code'
  const first = tokens.tokenizeSource(text)[0]
  assert(first.text === '/* outer /* inner */', `comment is ${JSON.stringify(first.text)}`)
  assert(pieces(text).includes('still'), 'the text after the first close is not code')
})

await check('a string holding comment markers is not a comment', () => {
  const text = 'val u = "http://x/*y*/"\n// real comment'
  const list = tokens.tokenizeSource(text)
  assert(list.filter((token) => token.kind === 'comment').length === 1, 'expected exactly one comment token')
})

await check('a line comment stops before the newline', () => {
  const text = '// note\nval a = 1'
  const list = tokens.tokenizeSource(text)
  assert(list[0].kind === 'comment', `first token is ${list[0].kind}`)
  assert(list[0].text === '// note', `comment is ${JSON.stringify(list[0].text)}`)
  assert(list[1].kind === 'space' && list[1].text === '\n', 'the newline is not its own space token')
})

process.stdout.write('\n[4] 与掩码一致\n')

await check('blanking the textual tokens reproduces maskSource', () => {
  const text = kotlin('/* a /* b */ c */\nobject Doc {\n    val t = """\n        { x }\n        """\n    val u = "s // t"\n    val c = \'{\'\n}')
  for (const nested of [false, true]) {
    const built = tokens.maskFromTokens(tokens.tokenizeSource(text, { nestedBlockComments: nested }), text)
    const expected = mask.maskSource(text, { nestedBlockComments: nested })
    assert(built === expected, `mask differs with nested=${nested}`)
  }
})

await check('the mask built from tokens keeps the source length', () => {
  const text = 'val a = "x"\n// c\n'
  assert(tokens.maskFromTokens(tokens.tokenizeSource(text), text).length === text.length, 'length changed')
})

await check('isCodeToken answers for each kind', () => {
  const text = 'a "b" \'c\' // d\n1 {'
  const list = tokens.tokenizeSource(text)
  const code = list.filter((token) => tokens.isCodeToken(token)).map((token) => token.text)
  assert(JSON.stringify(code) === JSON.stringify(['a', '1', '{']), `code tokens are ${JSON.stringify(code)}`)
})

process.stdout.write('\n[5] 语料：套件自己用的那 554 个文件\n')

await check('every file in the parser corpus masks identically and joins back', async () => {
  const corpusPath = path.join(here, 'fixtures', 'parser', 'corpus.jsonl')
  const corpus = (await readFile(corpusPath, 'utf8'))
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
  let files = 0
  for (const entry of corpus) {
    for (const source of entry.sources) {
      files += 1
      for (const nested of [false, true]) {
        const list = tokens.tokenizeSource(source.text, { nestedBlockComments: nested })
        assert(list.map((token) => token.text).join('') === source.text, `${entry.id} ${source.relative}: not lossless`)
        const built = tokens.maskFromTokens(list, source.text)
        const expected = mask.maskSource(source.text, { nestedBlockComments: nested })
        assert(built === expected, `${entry.id} ${source.relative}: mask differs with nested=${nested}`)
      }
    }
  }
  assert(files >= 500, `only ${files} files in the corpus`)
})

process.stdout.write(`\nv2.12.0 token stream: ${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1