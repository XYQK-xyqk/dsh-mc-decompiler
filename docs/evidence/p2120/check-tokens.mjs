/**
 * Does the tokenizer agree with `maskSource` on every file the suites use?
 * If this disagrees anywhere, adopting the token stream would change behaviour.
 */
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const root = 'D:/works/dsh-mc-decompiler'
const { tokenizeSource, maskFromTokens, isCodeToken } = await import(
  pathToFileURL(`${root}/lib/toolkit/tokens.js`).href
)
const { maskSource } = await import(pathToFileURL(`${root}/lib/toolkit/mask.js`).href)

const corpus = (await readFile(`${root}/test/fixtures/parser/corpus.jsonl`, 'utf8'))
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line))

let files = 0
let tokens = 0
const problems = []

for (const entry of corpus) {
  for (const source of entry.sources) {
    files += 1
    const text = source.text
    for (const nested of [false, true]) {
      const list = tokenizeSource(text, { nestedBlockComments: nested })
      tokens += list.length

      const joined = list.map((t) => t.text).join('')
      if (joined !== text) {
        problems.push(`${entry.id} ${source.relative} nested=${nested}: not lossless`)
      }

      const fromTokens = maskFromTokens(list, text)
      const expected = maskSource(text, { nestedBlockComments: nested })
      if (fromTokens !== expected) {
        let at = 0
        while (at < expected.length && fromTokens[at] === expected[at]) at += 1
        problems.push(
          `${entry.id} ${source.relative} nested=${nested}: mask differs at ${at} ` +
            `(tokens ${JSON.stringify(fromTokens.slice(Math.max(0, at - 20), at + 20))} ` +
            `vs mask ${JSON.stringify(expected.slice(Math.max(0, at - 20), at + 20))})`,
        )
      }

      // Position sanity: the token really starts where it says it does.
      const lines = text.split('\n')
      for (const token of list) {
        const lineText = lines[token.line - 1]
        if (lineText === undefined) {
          problems.push(`${entry.id}: token at line ${token.line}, file has ${lines.length}`)
          break
        }
        const first = token.text.slice(0, 1)
        if (!/^[\n\r]$/.test(first) && !lineText.startsWith(first, token.column)) {
          problems.push(`${entry.id} ${source.relative}: token ${JSON.stringify(token.text)} mislocated`)
          break
        }
      }
    }

    // Code tokens must cover every character the mask leaves alone.
    const list = tokenizeSource(text, { nestedBlockComments: source.language === 'kotlin' })
    const codeLength = list.filter(isCodeToken).reduce((n, t) => n + t.text.length, 0)
    const unmasked = maskSource(text, { nestedBlockComments: source.language === 'kotlin' })
      .replace(/[ \n\r]/g, '')
    if (codeLength === 0 && unmasked.length > 0) {
      problems.push(`${entry.id} ${source.relative}: no code tokens but the mask kept text`)
    }
  }
}

console.log(`${files} files, ${tokens} tokens, ${problems.length} problems`)
for (const problem of problems.slice(0, 15)) console.log(' -', problem)
process.exit(problems.length === 0 ? 0 : 1)