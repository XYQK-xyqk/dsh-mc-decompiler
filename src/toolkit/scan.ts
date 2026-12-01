/**
 * Bracket matching over source text, with literals and comments already out of
 * the way.
 *
 * Four modules grew their own copy of this loop: `javasource.ts` counted braces
 * per line, `rename.ts` skipped comments and quotes twice inside one file,
 * `mixin-analysis.ts` walked parentheses for a comma split, and
 * `branchtests.ts` counted braces over the raw text at all. Each copy agreed
 * with the others only until a literal held a bracket.
 *
 * The rule this file fixes: **mask first, then count**. `maskSource` replaces
 * every string and comment with spaces of exactly the same length, so an index
 * into the mask is an index into the source — a caller can match brackets on
 * the mask and slice the original text with the answer.
 *
 * What it does not do: it does not decide where a declaration ends (that is
 * `apisurface.ts`), and it does not read tokens (that is `tokens.ts`). It only
 * answers "where does this bracket close", which is the one question all four
 * copies were trying to answer.
 */

import { maskSource, type MaskOptions } from './mask.js'

/** The bracket that closes `open`, or `-1` when the text ends first. */
export function matchingIndex(text: string, open: number, options: MaskOptions = {}): number {
  const opener = text[open]
  const closer = opener === '(' ? ')' : opener === '[' ? ']' : opener === '{' ? '}' : undefined
  if (closer === undefined) return -1
  const masked = maskSource(text, options)
  return matchingIndexMasked(masked, open, opener, closer)
}

/**
 * Where the bracket that opens at `open` closes, given text that is already
 * masked. Callers that match several brackets in one span mask once and call
 * this in a loop.
 */
export function matchingIndexMasked(masked: string, open: number, opener: string, closer: string): number {
  let depth = 0
  for (let index = open; index < masked.length; index += 1) {
    const character = masked[index]
    if (character === opener) depth += 1
    else if (character === closer) {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/**
 * The body of the `{` at `open`: the text between it and its matching `}`, or
 * the rest of the text when nothing closes it. Both brackets are excluded, which
 * is the shape every "find the methods, then read what is inside" caller wants.
 */
export function blockBody(text: string, open: number, options: MaskOptions = {}): string {
  return blockBodyMasked(text, maskSource(text, options), open)
}

/** `blockBody` for a caller that already masked the file and pairs many braces. */
export function blockBodyMasked(text: string, masked: string, open: number): string {
  const close = matchingIndexMasked(masked, open, '{', '}')
  return text.slice(open + 1, close < 0 ? text.length : close)
}

export interface BraceBalance {
  /**
   * Offset of the first `}` that closes nothing, or `-1` when no `}` ever runs
   * ahead of its opener. A file can be unbalanced in both directions at once
   * (`} … {`), and this is the offset the report can point a reader at, so it
   * wins over the count.
   */
  readonly unmatchedClose: number
  /** Net `{` minus `}`: positive means blocks are left open at the end. */
  readonly delta: number
}

/**
 * Brace balance in one pass: where the first stray `}` sits, and the net count.
 *
 * Counting braces over raw text is what `checker.ts` was doing through its own
 * masking lexer, and it answered two questions with one loop. This keeps both
 * answers together so the caller does not have to re-implement the loop to get
 * the offset back.
 */
export function braceBalance(text: string, options: MaskOptions = {}): BraceBalance {
  const masked = maskSource(text, options)
  let delta = 0
  let unmatchedClose = -1
  for (let index = 0; index < masked.length; index += 1) {
    const character = masked[index]
    if (character === '{') delta += 1
    else if (character === '}') {
      delta -= 1
      if (delta < 0 && unmatchedClose < 0) unmatchedClose = index
    }
  }
  return { unmatchedClose, delta }
}

/** Net `{` minus `}` in text that holds no literals or comments. */
export function braceDelta(text: string, options: MaskOptions = {}): number {
  return braceBalance(text, options).delta
}

/**
 * The one splitting loop. A separator counts only at depth zero; inside a
 * literal or a comment it never counts at all, because the text is masked first.
 *
 * A stray `)` drives the depth negative and keeps it there: the text is then not
 * a well-formed list, and splitting it would hand the caller fragments it cannot
 * read. Reporting one part lets that caller say "this whole thing is unreadable",
 * which is what the licence reader does with it.
 */
function splitAtDepthZero(
  text: string,
  masked: string,
  matchLengthAt: (masked: string, index: number) => number,
): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < masked.length; index += 1) {
    const character = masked[index]
    if (character === '(' || character === '[' || character === '{') {
      depth += 1
      continue
    }
    if (character === ')' || character === ']' || character === '}') {
      depth -= 1
      continue
    }
    if (depth !== 0) continue
    const length = matchLengthAt(masked, index)
    if (length <= 0) continue
    parts.push(text.slice(start, index))
    index += length - 1
    start = index + 1
  }
  parts.push(text.slice(start))
  return parts
}

/**
 * Split on a separator that appears at bracket depth zero.
 *
 * Depth counts `()`, `[]` and `{}`; a separator inside a literal or a comment
 * never counts at all, because the text is masked first. Angle brackets are
 * deliberately not counted: `<` is a comparison as often as it opens a type,
 * so a caller that wants generics has to say so itself.
 */
export function splitAtTopLevel(text: string, separator: string, options: MaskOptions = {}): string[] {
  const masked = maskSource(text, options)
  return splitAtDepthZero(text, masked, (source, index) => (source.startsWith(separator, index) ? separator.length : 0))
}

/**
 * `splitAtTopLevel` for a separator that is a pattern rather than one fixed
 * string — `/\s+OR\s+/i` between two licence identifiers, for instance.
 *
 * The pattern is tried at each index with a sticky copy, so it costs one attempt
 * per character instead of a search over the remaining text. A match that is
 * only whitespace is not a separator: splitting there would produce parts that
 * hold nothing but the spacing around an operator, and the callers upstream
 * treat a segment as a licence identifier.
 */
export function splitAtTopLevelMatch(text: string, separator: RegExp, options: MaskOptions = {}): string[] {
  const masked = maskSource(text, options)
  const sticky = new RegExp(separator.source, `${separator.flags.replace(/[gy]/g, '')}y`)
  return splitAtDepthZero(text, masked, (source, index) => {
    sticky.lastIndex = index
    const match = sticky.exec(source)
    return match === null || match[0].trim() === '' ? 0 : match[0].length
  })
}
