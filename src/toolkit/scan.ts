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

/** Net `{` minus `}` in text that holds no literals or comments. */
export function braceDelta(text: string, options: MaskOptions = {}): number {
  const masked = maskSource(text, options)
  let delta = 0
  for (const character of masked) {
    if (character === '{') delta += 1
    else if (character === '}') delta -= 1
  }
  return delta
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
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < masked.length; index += 1) {
    const character = masked[index]
    if (character === '(' || character === '[' || character === '{') depth += 1
    else if (character === ')' || character === ']' || character === '}') depth -= 1
    else if (depth <= 0 && masked.startsWith(separator, index)) {
      parts.push(text.slice(start, index))
      index += separator.length - 1
      start = index + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}