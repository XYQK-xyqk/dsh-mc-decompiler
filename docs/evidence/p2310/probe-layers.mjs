// p2310: measure what merging the two lexers would cost.
// 1. does maskSource agree with the token-built mask on the whole corpus?
// 2. how much slower is the token-built mask?
// 3. what does one mask cost inside the scan helpers (they mask per call)?

import { readFileSync } from 'node:fs'
import { maskSource, maskSourceLines } from 'file:///D:/works/dsh-mc-decompiler/lib/toolkit/mask.js'
import { tokenizeSource, maskViaTokens } from 'file:///D:/works/dsh-mc-decompiler/lib/toolkit/tokens.js'
import { splitAtTopLevel, matchingIndex, blockBody } from 'file:///D:/works/dsh-mc-decompiler/lib/toolkit/scan.js'

const corpus = readFileSync('D:/works/dsh-mc-decompiler/test/fixtures/parser/corpus.jsonl', 'utf8')
  .split('\n')
  .filter((line) => line !== '')
  .map((line) => JSON.parse(line))

const files = []
for (const entry of corpus) {
  for (const source of entry.sources) {
    files.push({ text: source.text, nested: source.language === 'kotlin' })
  }
}

/* ---------------------------------------------- [1] do the two agree? ---- */

let disagreements = 0
const samples = []
for (const file of files) {
  const options = { nestedBlockComments: file.nested }
  const directly = maskSource(file.text, options)
  const viaTokens = maskViaTokens(file.text, options)
  if (directly !== viaTokens) {
    disagreements += 1
    if (samples.length < 3) samples.push(file.text.slice(0, 80))
  }
}
console.log(`[1] corpus files: ${files.length}  mask disagreements: ${disagreements}`)
for (const sample of samples) console.log('    sample:', JSON.stringify(sample))

/* ------------------------------------------- [2] throughput, whole corpus ---- */

const time = (label, work, rounds) => {
  for (let index = 0; index < Math.max(1, Math.floor(rounds / 10)); index += 1) work()
  const started = process.hrtime.bigint()
  for (let index = 0; index < rounds; index += 1) work()
  const elapsed = Number(process.hrtime.bigint() - started) / 1e6
  console.log(`    ${label.padEnd(22)} ${(elapsed / rounds).toFixed(3)} ms/round  (${rounds} rounds)`)
  return elapsed / rounds
}

const runCorpusMask = () => { for (const file of files) maskSource(file.text, { nestedBlockComments: file.nested }) }
const runCorpusTokens = () => { for (const file of files) maskViaTokens(file.text, { nestedBlockComments: file.nested }) }
const runCorpusTokenizeOnly = () => { for (const file of files) tokenizeSource(file.text, { nestedBlockComments: file.nested }) }

console.log('[2] whole corpus (554 small files, 46.7 KB)')
const maskSmall = time('maskSource', runCorpusMask, 200)
const viaSmall = time('maskViaTokens', runCorpusTokens, 200)
const onlySmall = time('tokenizeSource alone', runCorpusTokenizeOnly, 200)
console.log(`    ratio maskViaTokens/maskSource: ${(viaSmall / maskSmall).toFixed(2)}x`)

/* ------------------------------------------------- [3] one big file, 400 KB --- */

const big = files.map((file) => file.text).join('\n').repeat(9)
console.log(`[3] one file of ${(big.length / 1024).toFixed(0)} KB`)
const maskBig = time('maskSource', () => maskSource(big), 60)
const viaBig = time('maskViaTokens', () => maskViaTokens(big), 60)
const onlyBig = time('tokenizeSource alone', () => tokenizeSource(big), 60)
console.log(`    ratio maskViaTokens/maskSource: ${(viaBig / maskBig).toFixed(2)}x`)

/* -------------------------------- [4] what the scan helpers mask per call --- */

const statements = big.split('\n').filter((line) => line.includes(',')).slice(0, 400)
console.log(`[4] scan helpers on ${statements.length} lines`)
const splitRound = time('splitAtTopLevel', () => { for (const line of statements) splitAtTopLevel(line, ',', { angles: true }) }, 60)
const matchRound = time('matchingIndex', () => {
  for (const line of statements) {
    const open = line.indexOf('(')
    if (open >= 0) matchingIndex(line, open)
  }
}, 60)
console.log(`    masking is inside both: one maskSource on the big file is ${maskBig.toFixed(3)} ms`)

/* --------------------------------- [5] allocation the tokens layer adds ---- */

const withPosition = tokenizeSource(big)
const textual = withPosition.filter((token) => token.kind === 'comment' || token.kind === 'string' || token.kind === 'char').length
console.log(`[5] tokens for the big file: ${withPosition.length} tokens, ${textual} of them textual`)
console.log(`    that is ${(withPosition.length / (big.length / 1024)).toFixed(1)} token objects per KB`)