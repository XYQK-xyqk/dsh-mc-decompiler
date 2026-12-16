/**
 * Safe boolean expression evaluator for declarative workflow stage conditions.
 *
 * Grammar (no eval / no function calls):
 *   expr    := or
 *   or      := and ( '||' and )*
 *   and     := not ( '&&' not )*
 *   not     := '!' not | compare
 *   compare := primary ( ('=='|'!='|'>='|'<='|'>'|'<') primary )?
 *   primary := '(' expr ')' | string | number | true | false | null | path
 *
 * Paths are dotted lookups into the evaluation scope, e.g.
 * `probe.obfuscation.needsMapping`, `stages.decompile.ok`, `stages.strings.findings > 0`.
 * A missing path resolves to undefined (falsy); it is never an error.
 */

import { DecompileError } from '../core/errors.js'

type TokenKind = 'or' | 'and' | 'not' | 'cmp' | 'lparen' | 'rparen' | 'string' | 'number' | 'path' | 'eof'
interface Token {
  kind: TokenKind
  value: string
  pos: number
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]!
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    const two = source.slice(i, i + 2)
    if (two === '||') { tokens.push({ kind: 'or', value: two, pos: i }); i += 2; continue }
    if (two === '&&') { tokens.push({ kind: 'and', value: two, pos: i }); i += 2; continue }
    if (['==', '!=', '>=', '<='].includes(two)) { tokens.push({ kind: 'cmp', value: two, pos: i }); i += 2; continue }
    if (ch === '>' || ch === '<') { tokens.push({ kind: 'cmp', value: ch, pos: i }); i += 1; continue }
    if (ch === '!') { tokens.push({ kind: 'not', value: '!', pos: i }); i += 1; continue }
    if (ch === '(') { tokens.push({ kind: 'lparen', value: '(', pos: i }); i += 1; continue }
    if (ch === ')') { tokens.push({ kind: 'rparen', value: ')', pos: i }); i += 1; continue }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      let j = i + 1
      let out = ''
      while (j < source.length && source[j] !== quote) {
        if (source[j] === '\\' && j + 1 < source.length) {
          const next = source[j + 1]!
          out += next === 'n' ? '\n' : next === 't' ? '\t' : next
          j += 2
        } else {
          out += source[j]
          j += 1
        }
      }
      if (j >= source.length) throw new DecompileError('E_BAD_ARGUMENT', `unterminated string in condition at ${i}`)
      tokens.push({ kind: 'string', value: out, pos: i })
      i = j + 1
      continue
    }
    if (/[0-9]/.test(ch)) {
      let j = i
      while (j < source.length && /[0-9.]/.test(source[j]!)) j += 1
      tokens.push({ kind: 'number', value: source.slice(i, j), pos: i })
      i = j
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i
      while (j < source.length && /[A-Za-z0-9_$.-]/.test(source[j]!)) j += 1
      const word = source.slice(i, j).replace(/\.+$/, '')
      const keyword = word.toLowerCase()
      if (keyword === 'true' || keyword === 'false' || keyword === 'null') tokens.push({ kind: 'path', value: keyword, pos: i })
      else tokens.push({ kind: 'path', value: word, pos: i })
      i = i + word.length
      continue
    }
    throw new DecompileError('E_BAD_ARGUMENT', `unexpected character "${ch}" in condition at ${i}`)
  }
  tokens.push({ kind: 'eof', value: '', pos: source.length })
  return tokens
}

class Parser {
  private index = 0
  constructor(private readonly tokens: Token[], private readonly scope: Record<string, unknown>) {}

  private peek(): Token { return this.tokens[this.index] ?? this.tokens[this.tokens.length - 1]! }
  private take(): Token { return this.tokens[this.index++] ?? this.tokens[this.tokens.length - 1]! }

  parse(): unknown {
    const value = this.parseOr()
    if (this.peek().kind !== 'eof') throw new DecompileError('E_BAD_ARGUMENT', `unexpected token "${this.peek().value}" at ${this.peek().pos} in condition`)
    return value
  }

  private parseOr(): unknown {
    let left = this.parseAnd()
    while (this.peek().kind === 'or') {
      this.take()
      const right = this.parseAnd()
      left = truthy(left) || truthy(right)
    }
    return left
  }

  private parseAnd(): unknown {
    let left = this.parseNot()
    while (this.peek().kind === 'and') {
      this.take()
      const right = this.parseNot()
      left = truthy(left) && truthy(right)
    }
    return left
  }

  private parseNot(): unknown {
    if (this.peek().kind === 'not') {
      this.take()
      return !truthy(this.parseNot())
    }
    return this.parseCompare()
  }

  private parseCompare(): unknown {
    const left = this.parsePrimary()
    if (this.peek().kind === 'cmp') {
      const op = this.take().value
      const right = this.parsePrimary()
      return compare(left, right, op)
    }
    return left
  }

  private parsePrimary(): unknown {
    const token = this.take()
    if (token.kind === 'lparen') {
      const value = this.parseOr()
      if (this.take().kind !== 'rparen') throw new DecompileError('E_BAD_ARGUMENT', `missing ")" for condition at ${token.pos}`)
      return value
    }
    if (token.kind === 'string') return token.value
    if (token.kind === 'number') return Number(token.value)
    if (token.kind === 'path') {
      if (token.value === 'true') return true
      if (token.value === 'false') return false
      if (token.value === 'null') return null
      return lookup(this.scope, token.value)
    }
    throw new DecompileError('E_BAD_ARGUMENT', `unexpected token "${token.value || token.kind}" at ${token.pos} in condition`)
  }
}

function lookup(scope: Record<string, unknown>, path: string): unknown {
  let cursor: unknown = scope
  for (const part of path.split('.')) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') return undefined
    cursor = (cursor as Record<string, unknown>)[part]
  }
  return cursor
}

function truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === 0 || value === '') return false
  if (Array.isArray(value)) return value.length > 0
  return true
}

function normalise(value: unknown): unknown {
  return value === undefined ? null : value
}

function compare(left: unknown, right: unknown, op: string): boolean {
  const a = normalise(left)
  const b = normalise(right)
  if (op === '==') return a === b || (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b))
  if (op === '!=') return !compare(left, right, '==')
  if ((typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string')) {
    if (op === '>') return a > b
    if (op === '>=') return a >= b
    if (op === '<') return a < b
    if (op === '<=') return a <= b
  }
  return false
}

export function evaluateCondition(expression: string, scope: Record<string, unknown>): boolean {
  const tokens = tokenize(expression)
  const parser = new Parser(tokens, scope)
  return truthy(parser.parse())
}

export function validateCondition(expression: string): void {
  // Parse once with an empty scope; referencing paths is always allowed.
  const tokens = tokenize(expression)
  new Parser(tokens, {}).parse()
}