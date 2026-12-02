// p2310: prove the refactor changed no answer.
// Old lexers = HEAD (v2.30.0) compiled separately. New = lib/ after the change.
// Compare token streams field by field, and masks byte for byte.

import { readFileSync } from 'node:fs'

const oldTokens = await import('./old-lib/tokens.cjs')
const oldMask = await import('./old-lib/mask.cjs')
const newTokens = await import('file:///D:/works/dsh-mc-decompiler/lib/toolkit/tokens.js')
const newMask = await import('file:///D:/works/dsh-mc-decompiler/lib/toolkit/mask.js')

const corpus = readFileSync('D:/works/dsh-mc-decompiler/test/fixtures/parser/corpus.jsonl', 'utf8')
  .split('\n')
  .filter((line) => line !== '')
  .flatMap((line) => JSON.parse(line).sources)
  .map((source) => ({ text: source.text, nested: source.language === 'kotlin', label: source.relative }))

const adversarial = [
  ['line comment carrying braces', '// } { \nfun f() {}', true],
  ['nested kotlin block comment', '/* a /* b */ c */ fun f() {}', true],
  ['java block comment, no nesting', '/* a /* b */ c */ fun f() {}', false],
  ['unterminated block comment', 'fun f() {} /* never closed', true],
  ['triple quoted with braces', 'val s = """x { y"""; fun g() {}', true],
  ['escaped quote in string', 'val t = "a\\"b{ c"; fun h() {}', true],
  ['char literal holding a brace', "val c = '}'; fun i() { }", true],
  ['unterminated char keeps line as code', "val bad = 'x; fun j() {}", true],
  ['unterminated string stops at line end', 'val bad = "x; fun k() {}', true],
  ['crlf line endings', 'fun a() {}\r\nfun b() {}\r\n', true],
  ['only a comment', '// nothing else', true],
  ['empty file', '', true],
  ['numbers with suffixes', 'val n = 1.5f + 0x1FL + 1_000;', true],
  ['dollar and unicode words', 'val $a\u00e9 = 1', true],
  ['dot without digit', 'a.b.c(1)', true],
  ['lone quote mid line', "val q = '", true],
]

const cases = [...corpus, ...adversarial.map(([label, text, nested]) => ({ text, nested, label }))]

let tokenMismatches = 0
let maskMismatches = 0
let joinedMismatches = 0

for (const item of cases) {
  const options = { nestedBlockComments: item.nested }

  const before = oldTokens.tokenizeSource(item.text, options)
  const after = newTokens.tokenizeSource(item.text, options)
  if (before.length !== after.length) {
    tokenMismatches += 1
    console.log(`TOKEN COUNT differs for ${item.label}: ${before.length} -> ${after.length}`)
    continue
  }
  for (let index = 0; index < before.length; index += 1) {
    const a = before[index]
    const b = after[index]
    if (a.kind !== b.kind || a.text !== b.text || a.line !== b.line || a.column !== b.column) {
      tokenMismatches += 1
      console.log(`TOKEN differs for ${item.label} at #${index}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`)
      break
    }
  }

  const beforeMask = oldMask.maskSource(item.text, options)
  const afterMask = newMask.maskSource(item.text, options)
  if (beforeMask !== afterMask) {
    maskMismatches += 1
    console.log(`MASK differs for ${item.label}`)
  }

  const joined = after.map((token) => token.text).join('')
  if (joined !== item.text) {
    joinedMismatches += 1
    console.log(`JOIN differs for ${item.label}`)
  }
}

console.log(`[compare] ${cases.length} texts (${corpus.length} corpus + ${adversarial.length} shapes)`)
console.log(`  token stream differences: ${tokenMismatches}`)
console.log(`  mask differences:         ${maskMismatches}`)
console.log(`  not lossless:             ${joinedMismatches}`)

/* ------------------------------------------------------- throughput ---- */

const big = cases.map((item) => item.text).join('\n').repeat(9)
const run = (label, work, rounds) => {
  for (let index = 0; index < 20; index += 1) work()
  const started = process.hrtime.bigint()
  for (let index = 0; index < rounds; index += 1) work()
  const elapsed = Number(process.hrtime.bigint() - started) / 1e6 / rounds
  console.log(`  ${label.padEnd(20)} ${elapsed.toFixed(3)} ms`)
}
console.log(`[throughput] one file of ${(big.length / 1024).toFixed(0)} KB`)
run('mask before', () => oldMask.maskSource(big), 40)
run('mask after', () => newMask.maskSource(big), 40)
run('tokens before', () => oldTokens.tokenizeSource(big), 20)
run('tokens after', () => newTokens.tokenizeSource(big), 20)