/**
 * The one lexical pass. Reads a file once and reports where the text stops being
 * code.
 *
 * Two modules had grown the same five shapes — line comment, block comment
 * (nesting optional), triple-quoted literal, quoted literal, character literal —
 * and each wrote its own copy of them: `mask.ts` blanked them to spaces,
 * `tokens.ts` kept them as tokens. The copies agreed on every file in the parser
 * corpus, but only because a test said so. Neither could be deleted: the mask is
 * what every structural scan consumes, and the token stream is what carries
 * positions.
 *
 * So this module keeps the part they share and nothing else. It answers one
 * question — "where does code resume" — and hands each run to a callback, which
 * is why the mask path pays nothing for it (measured: 0.95–0.98× the cost of the
 * loop it replaced; building the mask through the token layer instead costs
 * 2.7–4.1×, so that direction stays closed).
 *
 * What it deliberately does not do: no words, no numbers, no punctuation, no
 * parse tree. A `{` is code; deciding that it opens a type body belongs to the
 * layer above. `tokens.ts` subdivides the code runs into the seven kinds it
 * reports, and `mask.ts` fills the textual ones with spaces.
 */

/** What a run of text is, not what it means. */
export type SpanKind =
  /** Code: everything a scanner may read. */
  | 'code'
  /** `// …` to the end of the line, or `/* … *​/` — nested when asked. */
  | 'comment'
  /** A quoted literal: `"…"`, `"""…"""` (Kotlin raw string, Java text block). */
  | 'string'
  /** A character literal: `'x'`, `'\n'`, `'\u0041'`. */
  | 'char'

export interface SpanOptions {
  /**
   * Kotlin block comments nest (`/* a /* b *​/ c *​/`), Java's do not. The
   * default is Java's rule: the first `*​/` closes. Passing this for Java text
   * would swallow live code, so callers pass it only for Kotlin.
   */
  readonly nestedBlockComments?: boolean
}

/**
 * Walks the file in order. Every character lands in exactly one run, and the runs
 * are contiguous, so `from` of one run is `to` of the previous one.
 *
 * A quote that never closes on its line is **not** a character literal — in
 * Kotlin a lone `'` cannot appear in code at all — so it stays code and the rest
 * of the line stays readable. An unterminated string stops at the line end, as
 * the compiler's error recovery would: reading the rest of the file as a string
 * would hide real declarations behind one missing quote.
 */
export function scanSpans(
  text: string,
  options: SpanOptions,
  onSpan: (kind: SpanKind, from: number, to: number) => void,
): void {
  const nested = options.nestedBlockComments === true
  const length = text.length
  let index = 0
  let codeFrom = 0

  const flushCode = (to: number): void => {
    if (to > codeFrom) onSpan('code', codeFrom, to)
  }

  while (index < length) {
    const char = text[index] as string
    const following = text[index + 1]
    let stop: number
    let kind: SpanKind

    if (char === '/' && following === '/') {
      kind = 'comment'
      stop = text.indexOf('\n', index)
      if (stop < 0) stop = length
    } else if (char === '/' && following === '*') {
      kind = 'comment'
      let depth = 1
      let cursor = index + 2
      while (cursor < length) {
        if (nested && text[cursor] === '/' && text[cursor + 1] === '*') {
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
      // Three quotes: a Kotlin raw string or a Java text block. Neither honours a
      // backslash escape, so the literal ends at the next three quotes.
      kind = 'string'
      const close = text.indexOf('"""', index + 3)
      stop = close < 0 ? length : close + 3
    } else if (char === '"') {
      kind = 'string'
      let cursor = index + 1
      while (cursor < length) {
        const current = text[cursor] as string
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
      kind = 'char'
      let cursor = index + 1
      let closed = false
      while (cursor < length) {
        const current = text[cursor] as string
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
      if (!closed) {
        // Not a literal: leave the quote in the code run and keep walking.
        index += 1
        continue
      }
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