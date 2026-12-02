/**
 * The masked file: literals and comments replaced by spaces of the same length.
 *
 * Every structural scan in this repository used to start from
 * `stripStringsAndComments(line, state)`, which saw one line at a time and asked
 * the caller to guess the block-comment state from `endsWith('/*')`. That works
 * while a literal never spans a line. When it does — a Kotlin raw string, a Java
 * text block — the guess is wrong for every line of the literal, and a brace
 * inside it is counted as code: a lone `{` swallows the declarations that follow,
 * a lone `}` closes the type early and its members reappear on the file facade.
 * Both were measured; see `docs/maintenance/2026-12-01-syntax-tree-cost.md`.
 *
 * What this module does instead is the smallest honest version of the fix: read
 * the file once, track the state across lines, and write a mask of exactly the
 * same length. Length is the contract — downstream code does `indexOf`, `slice`
 * and `fromColumn` arithmetic on the masked line and the raw line together, so a
 * mask that shortened anything would quietly misalign it.
 *
 * The reading itself lives in `spans.ts` since v2.31.0: this module and
 * `tokens.ts` were two hand-written copies of the same five lexical shapes, and
 * they agreed only because a test compared them. `scanSpans` keeps the shapes in
 * one place; this file fills the textual runs with spaces, and `tokens.ts`
 * subdivides the code runs into the seven kinds it reports.
 *
 * Deliberately not a parser. It knows five lexical shapes and nothing else:
 * line comment, block comment (nesting optional), string, raw/triple string,
 * character literal. It does not understand Kotlin interpolation (`${...}` sits
 * inside the literal and is masked with it) and does not try to tell a Kotlin
 * raw string from a Java text block beyond what the three quotes say. Anything
 * that needs grammar is a different job — that is what the B tier would be.
 */

import { scanSpans } from './spans.js'

export interface MaskOptions {
  /**
   * Kotlin block comments nest (`/* a /* b *\/ c *\/`), Java's do not. The
   * default is Java's rule: the first `*\/` closes. Passing this for Java text
   * would swallow live code, so callers pass it only for Kotlin.
   */
  readonly nestedBlockComments?: boolean
}

const isNewline = (char: string | undefined): boolean => char === '\n' || char === '\r'

/**
 * The whole file, masked. Every character inside a literal or a comment becomes a
 * space; newlines are left alone so the result splits into the same lines as the
 * input.
 */
export function maskSource(text: string, options: MaskOptions = {}): string {
  const output = text.split('')
  const length = text.length

  const blank = (from: number, to: number): void => {
    const stop = to > length ? length : to
    for (let index = from; index < stop; index += 1) {
      if (!isNewline(output[index])) output[index] = ' '
    }
  }

  scanSpans(text, options, (kind, from, to) => {
    if (kind !== 'code') blank(from, to)
  })

  return output.join('')
}

/**
 * The masked file, split the same way callers split the raw file, so line `n` of
 * one lines up with line `n` of the other.
 */
export function maskSourceLines(text: string, options: MaskOptions = {}): string[] {
  return maskSource(text, options).split(/\r?\n/)
}