/**
 * A token stream for the two source languages, and the piece the line scanners
 * are eventually replaced with.
 *
 * v2.11.0 fixed the lexing half of the problem — `maskSource` reads a file once
 * instead of one line at a time — but every structural decision downstream still
 * happens on a *line*: `parseKotlinMember` splits a signature, `extractKotlin`
 * matches `fun` at the start of a line, `joinSignature` guesses whether a
 * declaration continues. Those are grammar decisions asked of a text shape, and
 * they fail on exactly the shapes a line cannot express: an annotation whose
 * string holds `)`, a type whose body sits on one line.
 *
 * This module is the base for replacing them. v2.13.0 made the first move:
 * `apisurface.ts` reads a declaration's leading annotations as tokens, because an
 * annotation's argument is a string and a `)` inside it is not the end of the
 * annotation. That is still the only caller — every other decision is a line
 * scanner — so the header below stays as written for the callers still to come.
 *
 * Two invariants make it safe to adopt incrementally:
 *
 * 1. **Lossless.** The tokens concatenated are the input, character for
 *    character. Nothing is normalised, nothing is dropped, no token merges a
 *    friend. So a caller can always go back to the raw text, and a position
 *    (`line`, `column`) is a coordinate into the original file rather than into
 *    something reconstructed.
 * 2. **The same classification as the mask.** Blanking every `comment`,
 *    `string` and `char` token to spaces reproduces `maskSource` exactly, for
 *    both languages and both block-comment rules. That equivalence is asserted
 *    in the tests and was checked against the whole parser corpus, so the
 *    tokenizer cannot quietly disagree with the layer the scanners trust today.
 *
 * What a token deliberately does *not* carry: no parse tree, no nesting, no
 * statement boundaries. A `{` is a `punct` token whose text is `{`; deciding
 * that it opens a type body is the next layer's job. Keeping this layer dumb is
 * what makes it cheap to test — and the reason it can be introduced without
 * touching a single caller.
 */
/** What a token is, not what it means. */
export type TokenKind =
  /** Runs of spaces, tabs and newlines. Line breaks are part of one run. */
  | 'space'
  /** `// …` to the end of the line, or `/* … *\/` — nested when asked. */
  | 'comment'
  /** A quoted literal: `"…"`, `"""…"""` (Kotlin raw string, Java text block). */
  | 'string'
  /** A character literal: `'x'`, `'\n'`, `'\u0041'`. */
  | 'char'
  /** An identifier: letters, digits, `_` and `$`, not starting with a digit. */
  | 'word'
  /** A numeric literal, including the parts after `.` and any type suffix. */
  | 'number'
  /** Anything else: one character of punctuation or operator. */
  | 'punct'

export interface Token {
  readonly kind: TokenKind
  readonly text: string
  /** 1-based, like every line number this repository reports. */
  readonly line: number
  /** 0-based index into that line, so `column + 1` is what a compiler prints. */
  readonly column: number
}

export interface TokenOptions {
  /**
   * Kotlin allows `/* a /* b *\/ c *\/`; Java ends its comment at the first
   * `*\/`. Passing `true` for Java would swallow real code after the comment.
   */
  readonly nestedBlockComments?: boolean
}

/** The three kinds that are text rather than code. */
const TEXTUAL = new Set<TokenKind>(['comment', 'string', 'char'])

/** True for a token the scanners may read as code. */
export function isCodeToken(token: Token): boolean {
  return token.kind !== 'space' && !TEXTUAL.has(token.kind)
}

const isNewline = (char: string | undefined): boolean => char === '\n' || char === '\r'
const isDigit = (char: string | undefined): boolean =>
  char !== undefined && char >= '0' && char <= '9'
const isWordStart = (char: string | undefined): boolean =>
  char !== undefined && (/[A-Za-z_$]/.test(char) || char > '\u007f')
const isWordPart = (char: string | undefined): boolean =>
  char !== undefined && (/[A-Za-z0-9_$]/.test(char) || char > '\u007f')

/**
 * One pass over the file. Every character lands in exactly one token, so the
 * concatenation is the input.
 */
export function tokenizeSource(text: string, options: TokenOptions = {}): Token[] {
  const nested = options.nestedBlockComments === true
  const tokens: Token[] = []
  const length = text.length
  let index = 0
  let line = 1
  let lineStart = 0

  const push = (kind: TokenKind, from: number, to: number): void => {
    tokens.push({ kind, text: text.slice(from, to), line, column: from - lineStart })
    // Advance the line counter over whatever the token held, so the next token's
    // position is computed from the raw file rather than from a running guess.
    for (let cursor = from; cursor < to; cursor += 1) {
      if (text[cursor] === '\n') {
        line += 1
        lineStart = cursor + 1
      }
    }
  }

  while (index < length) {
    const char = text[index] as string
    const following = text[index + 1]

    if (char === '\n' || char === '\r') {
      let stop = index + 1
      while (stop < length && isNewline(text[stop])) stop += 1
      push('space', index, stop)
      index = stop
      continue
    }

    if (char === ' ' || char === '\t') {
      let stop = index + 1
      while (stop < length && (text[stop] === ' ' || text[stop] === '\t')) stop += 1
      push('space', index, stop)
      index = stop
      continue
    }

    if (char === '/' && following === '/') {
      let stop = text.indexOf('\n', index)
      if (stop < 0) stop = length
      push('comment', index, stop)
      index = stop
      continue
    }

    if (char === '/' && following === '*') {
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
      push('comment', index, cursor)
      index = cursor
      continue
    }

    // Three quotes: a Kotlin raw string or a Java text block. Neither honours a
    // backslash escape, so the literal ends at the next three quotes.
    if (char === '"' && following === '"' && text[index + 2] === '"') {
      const close = text.indexOf('"""', index + 3)
      const stop = close < 0 ? length : close + 3
      push('string', index, stop)
      index = stop
      continue
    }

    if (char === '"') {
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
        // An unterminated literal stops at the line end, as the compiler's error
        // recovery would: reading the rest of the file as a string would hide
        // real declarations behind one missing quote.
        if (current === '\n') break
        cursor += 1
      }
      push('string', index, cursor)
      index = cursor
      continue
    }

    if (char === "'") {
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
      // A quote that never closes on its line is not a character literal. It
      // stays a single `punct` token, which is what the mask does with it.
      if (closed) {
        push('char', index, cursor)
        index = cursor
      } else {
        push('punct', index, index + 1)
        index += 1
      }
      continue
    }

    if (isWordStart(char)) {
      let stop = index + 1
      while (stop < length && isWordPart(text[stop])) stop += 1
      push('word', index, stop)
      index = stop
      continue
    }

    if (isDigit(char)) {
      let stop = index + 1
      while (stop < length) {
        const current = text[stop] as string
        if (current === '.' && isDigit(text[stop + 1])) {
          stop += 2
          continue
        }
        if (!/[0-9A-Za-z_]/.test(current)) break
        stop += 1
      }
      push('number', index, stop)
      index = stop
      continue
    }

    push('punct', index, index + 1)
    index += 1
  }

  return tokens
}

/**
 * The same mask `maskSource` produces, built from tokens. Exists so the two can
 * be compared: if they ever disagree, one of them has an opinion about a string
 * the other does not, and every scanner downstream inherits the difference.
 */
export function maskFromTokens(tokens: readonly Token[], text: string): string {
  let built = ''
  for (const token of tokens) {
    if (isCodeToken(token)) {
      built += token.text
      continue
    }
    // Blank the non-newline characters, as `maskSource` does, so line counts and
    // column offsets stay true.
    built += token.text.replace(/[^\n\r]/g, ' ')
  }
  if (built.length !== text.length) {
    throw new Error(`mask built from tokens is ${built.length} chars, source is ${text.length}`)
  }
  return built
}

/** Convenience for callers that only want the mask. */
export function maskViaTokens(text: string, options: TokenOptions = {}): string {
  return maskFromTokens(tokenizeSource(text, options), text)
}
