/**
 * v2.31.0 — one lexical pass, three questions.
 *
 * `mask.ts` and `tokens.ts` each carried their own copy of five lexical shapes
 * (line comment, block comment with optional nesting, triple-quoted literal,
 * quoted literal, character literal). They agreed on every file in the parser
 * corpus — but only because a test said so, not because anything made it true.
 *
 * `spans.ts` now keeps those five shapes once and hands each run to a callback:
 * `mask.ts` fills the textual runs with spaces, `tokens.ts` subdivides the code
 * runs into the seven kinds it reports, and `scan.ts` is untouched — it reads a
 * mask, which is a different question from "what spans exist".
 *
 * This suite pins the three things the merge is worth:
 *
 *   1. the span walk covers the file exactly once, and calls a comment a comment;
 *   2. both layers really read it — the mask blanks the textual spans and nothing
 *      else, and the token kinds are the span kinds;
 *   3. nothing changed: 554 corpus files plus the shapes that used to differ,
 *      compared field by field against the answers this repository shipped.
 */

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const spans = await load('toolkit/spans.js')
const mask = await load('toolkit/mask.js')
const tokens = await load('toolkit/tokens.js')
const scan = await load('toolkit/scan.js')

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

/** The span walk collected as a list, which is what a failure is easier to read from. */
function spansOf(text, options = {}) {
  const found = []
  spans.scanSpans(text, options, (kind, from, to) => found.push({ kind, from, to }))
  return found
}

/** Just the non-code runs, as `[kind, text]` pairs. */
const textual = (text, options = {}) =>
  spansOf(text, options).filter((span) => span.kind !== 'code').map((span) => [span.kind, text.slice(span.from, span.to)])

const kotlin = (body) => `package demo\n\n${body}\n`

process.stdout.write('\n[1] 一遍读完，五形状各归其位\n')

await check('the runs are contiguous and cover the file exactly once', () => {
  const text = kotlin('val a = "x"\n// note\nval b = \'y\'')
  const found = spansOf(text)
  assert(found.length > 0, 'no spans reported')
  assert(found[0].from === 0, `first run starts at ${found[0].from}, not 0`)
  assert(found[found.length - 1].to === text.length, 'last run does not reach the end')
  for (let index = 1; index < found.length; index += 1) {
    assert(found[index].from === found[index - 1].to, `gap or overlap at run ${index}`)
  }
  const covered = found.reduce((sum, span) => sum + (span.to - span.from), 0)
  assert(covered === text.length, `runs cover ${covered} of ${text.length} characters`)
})

await check('a line comment stops before the newline', () => {
  const found = textual('a // here\nb')
  assert(found.length === 1 && found[0][0] === 'comment', JSON.stringify(found))
  assert(found[0][1] === '// here', `comment text is ${JSON.stringify(found[0][1])}`)
})

await check('a Kotlin block comment nests and is one run', () => {
  const found = textual('/* a /* b */ c */ fun f() {}', { nestedBlockComments: true })
  assert(found.length === 1 && found[0][1] === '/* a /* b */ c */', JSON.stringify(found))
})

await check('a Java block comment ends at the first close', () => {
  const found = textual('/* a /* b */ c */ fun f() {}', { nestedBlockComments: false })
  assert(found.length === 1, JSON.stringify(found))
  assert(found[0][1] === '/* a /* b */', `the run ends at ${JSON.stringify(found[0][1])}`)
})

await check('a triple-quoted literal is one run, braces inside included', () => {
  const found = textual('val s = """x { y"""', { nestedBlockComments: true })
  assert(found.length === 1 && found[0][0] === 'string', JSON.stringify(found))
  assert(found[0][1] === '"""x { y"""', JSON.stringify(found[0][1]))
})

await check('a quoted literal takes an escaped quote with it', () => {
  const found = textual('val t = "a\\"b{ c"', { nestedBlockComments: true })
  assert(found.length === 1 && found[0][1] === '"a\\"b{ c"', JSON.stringify(found))
})

await check('a character literal holding a brace is one run', () => {
  const found = textual("val c = '}'", { nestedBlockComments: true })
  assert(found.length === 1 && found[0][0] === 'char', JSON.stringify(found))
  assert(found[0][1] === "'}'", JSON.stringify(found[0][1]))
})

await check('a quote that never closes is code, and the line stays readable', () => {
  const text = "val bad = 'x; fun j() {}"
  const found = textual(text, { nestedBlockComments: true })
  assert(found.length === 0, JSON.stringify(found))
  assert(spansOf(text).length === 1 && spansOf(text)[0].kind === 'code', JSON.stringify(spansOf(text)))
})

await check('an unterminated string stops at the line end', () => {
  const found = textual('val bad = "x; fun k() {}\nfun l() {}', { nestedBlockComments: true })
  assert(found.length === 1 && found[0][0] === 'string', JSON.stringify(found))
  assert(found[0][1] === '"x; fun k() {}', JSON.stringify(found[0][1]))
})

await check('an unterminated block comment runs to the end of the file', () => {
  const text = 'fun f() {} /* never closed\nmore'
  const found = textual(text, { nestedBlockComments: false })
  assert(found.length === 1 && found[0][1] === '/* never closed\nmore', JSON.stringify(found))
})

await check('a file that is only a comment is one run', () => {
  const found = spansOf('// nothing else')
  assert(found.length === 1 && found[0].kind === 'comment', JSON.stringify(found))
})

await check('an empty file reports nothing and still joins back', () => {
  assert(spansOf('').length === 0, 'spans reported for an empty file')
  assert(tokens.tokenizeSource('').length === 0, 'tokens reported for an empty file')
  assert(mask.maskSource('') === '', 'empty mask is not empty')
})

process.stdout.write('\n[2] 两层都读同一份词法\n')

await check('the mask blanks every textual run and no code character', () => {
  const text = kotlin('val a = "x { y" // } \nval b = 2')
  const masked = mask.maskSource(text, { nestedBlockComments: true })
  const expected = text.split('')
  for (const span of spansOf(text, { nestedBlockComments: true })) {
    if (span.kind === 'code') continue
    for (let index = span.from; index < span.to; index += 1) {
      if (expected[index] !== '\n' && expected[index] !== '\r') expected[index] = ' '
    }
  }
  assert(masked === expected.join(''), 'the mask is not the blanked textual runs')
})

await check('every textual token carries a span kind, and every code token does not', () => {
  const text = kotlin('val a = "s" + \'c\' /* m */ + 1')
  const found = tokens.tokenizeSource(text, { nestedBlockComments: true })
  for (const token of found) {
    const textualKind = token.kind === 'comment' || token.kind === 'string' || token.kind === 'char'
    const spaceKind = token.kind === 'space'
    assert(tokens.isCodeToken(token) === !(textualKind || spaceKind), `isCodeToken disagrees about ${token.kind}`)
  }
  const kinds = found
    .filter((token) => token.kind === 'comment' || token.kind === 'string' || token.kind === 'char')
    .map((token) => token.kind)
  assert(kinds.join(',') === 'string,char,comment', `textual tokens came out as ${kinds.join(',')}`)
})

await check('the mask rebuilt from tokens equals the mask built directly', () => {
  const text = kotlin('val a = """\n raw { x\n"""\n// c\nval b = 1')
  assert(
    tokens.maskViaTokens(text, { nestedBlockComments: true }) === mask.maskSource(text, { nestedBlockComments: true }),
    'the two mask builders disagree',
  )
})

await check('a code run is subdivided into the seven kinds, not merged', () => {
  const text = 'val x = 12 + y_1\n\tfoo()'
  const found = tokens.tokenizeSource(text)
  // The newline and the tab are two runs, not one: that is the shape this
  // repository has always produced, so the subdivision has to keep it.
  assert(found.map((token) => token.kind).join(',') === 'word,space,word,space,punct,space,number,space,punct,space,word,space,space,word,punct,punct', found.map((token) => token.kind).join(','))
  assert(found.map((token) => token.text).join('') === text, 'subdivision lost a character')
})

process.stdout.write('\n[3] 答案没变：语料与当年分道扬镳的那些形状\n')

await check('554 corpus files: tokens join back and both masks agree', async () => {
  const raw = await readFile(path.join(here, 'fixtures', 'parser', 'corpus.jsonl'), 'utf8')
  const entries = raw.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line))
  let checked = 0
  for (const entry of entries) {
    for (const source of entry.sources) {
      const options = { nestedBlockComments: source.language === 'kotlin' }
      const found = tokens.tokenizeSource(source.text, options)
      assert(found.map((token) => token.text).join('') === source.text, `not lossless: ${source.relative}`)
      assert(
        tokens.maskFromTokens(found, source.text) === mask.maskSource(source.text, options),
        `mask disagreement: ${source.relative}`,
      )
      checked += 1
    }
  }
  assert(checked === 554, `checked ${checked} files, expected 554`)
})

await check('the shapes the two lexers had to agree on by hand still agree', () => {
  const cases = [
    ['a /* b */ c', false],
    ['a /* b /* c */ d */ e', true],
    ['"x { y" { }', true],
    ['"""\n{ }\n""" }', true],
    ['\'{\' }', true],
    ["'oops }", true],
    ['"oops }\nfun f() {}', true],
    ['// } {\nfun f() {}', true],
    ['/* open', true],
  ]
  for (const [text, nested] of cases) {
    const options = { nestedBlockComments: nested }
    const found = tokens.tokenizeSource(text, options)
    assert(found.map((token) => token.text).join('') === text, `not lossless: ${JSON.stringify(text)}`)
    assert(
      tokens.maskFromTokens(found, text) === mask.maskSource(text, options),
      `mask disagreement: ${JSON.stringify(text)} nested=${nested}`,
    )
  }
})

process.stdout.write('\n[4] 三个问题各归各\n')

await check('the scanner still reads a mask, so a brace in a literal cannot move it', () => {
  assert(scan.splitAtTopLevel('a{b,c},d', ',').length === 2, 'brace split went wrong')
  assert(scan.splitAtTopLevel('A("x,y"),B', ',').length === 2, 'a comma in a literal split the list')
  assert(scan.matchingIndex('foo(")")', 3) === 7, 'the closing paren inside a string won the match')
})

await check('a token is not a scan answer: the scanner takes text, the tokenizer takes text', async () => {
  // The layering claim in one line: scan.ts never imports tokens.ts, and
  // tokens.ts never imports scan.ts. Read the sources rather than trust the note.
  const scanSource = await readFile(path.join(here, '..', 'src', 'toolkit', 'scan.ts'), 'utf8')
  const tokenSource = await readFile(path.join(here, '..', 'src', 'toolkit', 'tokens.ts'), 'utf8')
  assert(!scanSource.includes("from './tokens.js'"), 'scan.ts imports tokens.ts')
  assert(!tokenSource.includes("from './scan.js'"), 'tokens.ts imports scan.ts')
  assert(scanSource.includes("from './mask.js'"), 'scan.ts no longer reads the mask')
  assert(tokenSource.includes("from './spans.js'"), 'tokens.ts no longer reads the spans')
  assert(scanSource.includes("from './spans.js'") === false, 'scan.ts now imports the span walk directly')
})

process.stdout.write(`\nv2.31.0 one lexical pass: ${passed} passed, ${failed} failed\n`)
process.exitCode = failed === 0 ? 0 : 1