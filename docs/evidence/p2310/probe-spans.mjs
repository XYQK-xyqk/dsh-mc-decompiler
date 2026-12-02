// p2310: can one shared "text vs code" pass serve both layers without paying
// for the token objects? Prototype the core, then compare against maskSource
// (speed) and against both implementations (output).

import { readFileSync } from 'node:fs'

const isNewline = (char) => char === '\n' || char === '\r'

// The shared core: one pass, five lexical shapes, and a callback per run.
// `kind` is 'text' for anything the scanners must not read (comment, string,
// char) and 'code' for everything else — the token layer subdivides 'code'
// into space / word / number / punct, which is the part the mask never needed.
function scanSpans(text, nestedBlanks, onSpan) {
  const length = text.length
  let index = 0
  let codeFrom = 0

  const flushCode = (to) => {
    if (to > codeFrom) onSpan('code', codeFrom, to)
  }

  while (index < length) {
    const char = text[index]
    const following = text[index + 1]
    let stop = -1
    let kind = 'text'

    if (char === '/' && following === '/') {
      stop = text.indexOf('\n', index)
      if (stop < 0) stop = length
    } else if (char === '/' && following === '*') {
      let depth = 1
      let cursor = index + 2
      while (cursor < length) {
        if (nestedBlanks && text[cursor] === '/' && text[cursor + 1] === '*') {
          depth += 1
          cursor += 2
          continue
        }
        if (text[cursor] === '*' && text[cursor + 1] === '/') {
          depth -= 1
          cursor += 2
          if (depth === 0) break
          continue
        }
        cursor += 1
      }
      stop = cursor
    } else if (char === '"' && following === '"' && text[index + 2] === '"') {
      const close = text.indexOf('"""', index + 3)
      stop = close < 0 ? length : close + 3
    } else if (char === '"') {
      let cursor = index + 1
      while (cursor < length) {
        const current = text[cursor]
        if (current === '\\') {
          cursor += 2
          continue
        }
        if (current === '"') {
          cursor += 1
          break
        }
        if (current === '\n') break
        cursor += 1
      }
      stop = cursor
    } else if (char === "'") {
      let cursor = index + 1
      let closed = false
      while (cursor < length) {
        const current = text[cursor]
        if (current === '\\') {
          cursor += 2
          continue
        }
        if (current === "'") {
          cursor += 1
          closed = true
          break
        }
        if (current === '\n') break
        cursor += 1
      }
      if (!closed) { index += 1; continue }
      stop = cursor
    } else {
      index += 1
      continue
    }

    flushCode(index)
    onSpan(kind, index, stop)
    index = stop
    codeFrom = stop
  }
  flushCode(length)
}

function maskViaSpans(text, options = {}) {
  const nested = options.nestedBlockComments === true
  const output = text.split('')
  scanSpans(text, nested, (kind, from, to) => {
    if (kind === 'code') return
    for (let index = from; index < to; index += 1) {
      if (!isNewline(output[index])) output[index] = ' '
    }
  })
  return output.join('')
}

/* ------------------------------------------------------------- fixtures ---- */

const { maskSource } = await import('file:///D:/works/dsh-mc-decompiler/lib/toolkit/mask.js')
const { tokenizeSource, maskViaTokens } = await import('file:///D:/works/dsh-mc-decompiler/lib/toolkit/tokens.js')

const files = readFileSync('D:/works/dsh-mc-decompiler/test/fixtures/parser/corpus.jsonl', 'utf8')
  .split('\n')
  .filter((line) => line !== '')
  .flatMap((line) => JSON.parse(line).sources)
  .map((source) => ({ text: source.text, nested: source.language === 'kotlin' }))

const extra = [
  { text: '/* a /* b */ c */ fun f() { }', nested: true },
  { text: '/* a /* b */ c */ fun f() { }', nested: false },
  { text: 'val s = """x { y"""; fun g() {}', nested: true },
  { text: 'val c = \'}\'; fun h() { if (1 < 2) return }', nested: true },
  { text: 'val bad = \'x; fun i() {}', nested: true },
  { text: 'val bad = "x; fun j() {}', nested: true },
  { text: 'fun k() { val t = "a\\"b{"; }', nested: true },
  { text: '', nested: false },
]
const all = [...files, ...extra]

/* ---------------------------------------------------------- correctness ---- */

let disagreements = 0
for (const file of all) {
  const expected = maskSource(file.text, { nestedBlockComments: file.nested })
  const actual = maskViaSpans(file.text, { nestedBlockComments: file.nested })
  if (expected !== actual) {
    disagreements += 1
    if (disagreements <= 3) console.log('MISMATCH:', JSON.stringify(file.text.slice(0, 90)), '\n  expected:', JSON.stringify(expected), '\n  actual:  ', JSON.stringify(actual))
  }
}
console.log(`[correctness] ${all.length} texts, ${disagreements} disagreements with maskSource`)

/* ---------------------------------------------------------- throughput ----- */

const big = all.map((file) => file.text).join('\n').repeat(9)
const run = (label, work, rounds) => {
  for (let index = 0; index < 20; index += 1) work()
  const started = process.hrtime.bigint()
  for (let index = 0; index < rounds; index += 1) work()
  const elapsed = Number(process.hrtime.bigint() - started) / 1e6 / rounds
  console.log(`  ${label.padEnd(24)} ${elapsed.toFixed(3)} ms`)
  return elapsed
}

console.log(`[throughput] one file of ${(big.length / 1024).toFixed(0)} KB`)
const direct = run('maskSource (today)', () => maskSource(big), 40)
const spans = run('maskViaSpans (shared core)', () => maskViaSpans(big), 40)
const viaTokens = run('maskViaTokens (today)', () => maskViaTokens(big), 40)
console.log(`  spans/direct: ${(spans / direct).toFixed(2)}x   viaTokens/direct: ${(viaTokens / direct).toFixed(2)}x`)

console.log('[throughput] 554 small files')
const smallDirect = run('maskSource', () => { for (const file of all) maskSource(file.text, { nestedBlockComments: file.nested }) }, 120)
const smallSpans = run('maskViaSpans', () => { for (const file of all) maskViaSpans(file.text, { nestedBlockComments: file.nested }) }, 120)
console.log(`  spans/direct: ${(smallSpans / smallDirect).toFixed(2)}x`)

/* -------------------------------------------------- line count of the dup --- */

const shared = 5
console.log(`[duplication] five lexical shapes exist twice; the core above is one copy`)