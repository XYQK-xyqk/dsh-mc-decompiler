/**
 * Zero-dependency text parsers for Minecraft mod metadata.
 *
 * Both formats appear in real mod jars and both have awkward corners:
 *
 *  - `META-INF/MANIFEST.MF` folds long values with a leading space on the
 *    continuation line (the 72-byte rule), and Java's own writer does this.
 *  - `META-INF/mods.toml` is TOML 1.0; Forge authors routinely use
 *    multi-line literal strings ('''...''') for descriptions and
 *    `[[mods]]` / `[[dependencies.x]]` array-of-tables.
 *
 * Only the subset needed here is implemented, but the subset is parsed
 * properly rather than with regexes: quotes, escapes, comments, arrays and
 * array-of-tables all behave as TOML specifies.
 */

export type TomlValue = string | number | boolean | TomlValue[] | TomlTable

export interface TomlTable {
  [key: string]: TomlValue
}

export interface Manifest {
  /** Main section attributes. */
  main: Record<string, string>
  /** Per-entry sections declared with `Name: <entry>`. */
  sections: Array<Record<string, string>>
}

export function isTable(value: unknown): value is TomlTable {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/* -------------------------------------------------------------------------- */
/* MANIFEST.MF                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Parse a JAR manifest. A leading space marks a folded continuation line; a
 * blank line terminates a section.
 */
export function parseManifest(text: string): Manifest {
  const sections: Array<Record<string, string>> = []
  let current: Record<string, string> = {}
  let lastKey: string | undefined

  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  for (const rawLine of lines) {
    if (rawLine === '') {
      if (Object.keys(current).length > 0) {
        sections.push(current)
        current = {}
        lastKey = undefined
      }
      continue
    }
    if (rawLine.startsWith(' ') && lastKey !== undefined) {
      current[lastKey] += rawLine.slice(1)
      continue
    }
    const colon = rawLine.indexOf(':')
    if (colon <= 0) continue
    const key = rawLine.slice(0, colon).trim()
    const value = rawLine.slice(colon + 1).replace(/^ /, '')
    current[key] = value
    lastKey = key
  }
  if (Object.keys(current).length > 0) sections.push(current)

  return { main: sections[0] ?? {}, sections: sections.slice(1) }
}

/* -------------------------------------------------------------------------- */
/* TOML (subset)                                                              */
/* -------------------------------------------------------------------------- */

class TomlReader {
  private i = 0
  private readonly src: string
  private readonly len: number

  constructor(source: string) {
    this.src = source.replace(/^\uFEFF/, '')
    this.len = this.src.length
  }

  parse(): TomlTable {
    const root: TomlTable = {}
    let table: TomlTable = root

    while (!this.atEnd()) {
      this.skipTrivia()
      if (this.atEnd()) break

      const startedAt = this.i
      if (this.peek() === '[') {
        if (this.peek(1) === '[') {
          this.i += 2
          const path = this.parseKeyPath()
          this.expect(']')
          this.expect(']')
          table = this.arrayTableAt(root, path)
        } else {
          this.i += 1
          const path = this.parseKeyPath()
          this.expect(']')
          table = this.tableAt(root, path)
        }
        this.skipToLineEnd()
      } else {
        const path = this.parseKeyPath()
        this.skipSpaces()
        this.expect('=')
        const value = this.parseValue()
        this.assign(table, path, value)
        this.skipToLineEnd()
      }

      if (this.i === startedAt) {
        // Defensive: never loop forever on input we do not understand.
        this.i += 1
      }
    }

    return root
  }

  /* ----------------------------- primitives ----------------------------- */

  private atEnd(): boolean {
    return this.i >= this.len
  }

  private peek(offset = 0): string | undefined {
    return this.src[this.i + offset]
  }

  private expect(char: string): void {
    if (this.peek() !== char) {
      throw new Error(`TOML: expected '${char}' at offset ${this.i} but found '${this.peek() ?? '<eof>'}'`)
    }
    this.i += 1
  }

  private skipSpaces(): void {
    while (!this.atEnd()) {
      const c = this.src[this.i]
      if (c === ' ' || c === '\t') this.i += 1
      else break
    }
  }

  private skipComment(): void {
    if (this.peek() !== '#') return
    while (!this.atEnd() && this.src[this.i] !== '\n') this.i += 1
  }

  private skipNewline(): void {
    if (this.src[this.i] === '\r') this.i += 1
    if (this.src[this.i] === '\n') this.i += 1
  }

  /** Skip spaces, then an optional comment, then one newline. */
  private skipToLineEnd(): void {
    this.skipSpaces()
    this.skipComment()
    this.skipNewline()
  }

  /** Skip spaces, newlines and comments (used inside arrays). */
  private skipTrivia(): void {
    while (!this.atEnd()) {
      const c = this.src[this.i]
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        this.i += 1
        continue
      }
      if (c === '#') {
        this.skipComment()
        continue
      }
      break
    }
  }

  /* -------------------------------- keys -------------------------------- */

  private parseKeyPath(): string[] {
    const parts: string[] = []
    for (;;) {
      this.skipSpaces()
      parts.push(this.parseKeyPart())
      this.skipSpaces()
      if (this.peek() === '.') {
        this.i += 1
        continue
      }
      break
    }
    return parts
  }

  private parseKeyPart(): string {
    const c = this.peek()
    if (c === '"') return this.parseBasicString()
    if (c === "'") return this.parseLiteralString()

    const start = this.i
    while (!this.atEnd()) {
      const ch = this.src[this.i]
      if (/[A-Za-z0-9_-]/.test(ch)) this.i += 1
      else break
    }
    if (this.i === start) {
      throw new Error(`TOML: expected a key at offset ${this.i}`)
    }
    return this.src.slice(start, this.i)
  }

  /* ------------------------------- values ------------------------------- */

  private parseValue(): TomlValue {
    this.skipSpaces()
    if (this.atEnd()) throw new Error('TOML: unexpected end of input while reading a value')

    const c = this.peek() as string
    if (c === '"') return this.parseBasicString()
    if (c === "'") return this.parseLiteralString()
    if (c === '[') return this.parseArray()
    if (c === '{') return this.parseInlineTable()

    const start = this.i
    while (!this.atEnd()) {
      const ch = this.src[this.i]
      if (ch === ',' || ch === ']' || ch === '}' || ch === '\n' || ch === '\r' || ch === '#') break
      this.i += 1
    }
    const raw = this.src.slice(start, this.i).trim()
    if (raw === '') throw new Error(`TOML: empty value at offset ${start}`)
    return this.coerce(raw)
  }

  private coerce(raw: string): TomlValue {
    if (raw === 'true') return true
    if (raw === 'false') return false
    if (raw === 'inf' || raw === '+inf') return Number.POSITIVE_INFINITY
    if (raw === '-inf') return Number.NEGATIVE_INFINITY
    if (raw === 'nan' || raw === '+nan' || raw === '-nan') return Number.NaN

    const cleaned = raw.replace(/_/g, '')
    if (/^0x[0-9A-Fa-f]+$/.test(cleaned)) return Number.parseInt(cleaned.slice(2), 16)
    if (/^0o[0-7]+$/.test(cleaned)) return Number.parseInt(cleaned.slice(2), 8)
    if (/^0b[01]+$/.test(cleaned)) return Number.parseInt(cleaned.slice(2), 2)
    if (/^[+-]?\d+$/.test(cleaned)) {
      const n = Number.parseInt(cleaned, 10)
      if (Number.isSafeInteger(n)) return n
    }
    if (/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(cleaned)) return Number.parseFloat(cleaned)

    // Dates, times and anything else unquoted: keep the literal text.
    return raw
  }

  private parseBasicString(): string {
    if (this.src.startsWith('"""', this.i)) return this.parseMultiline('"""', true)

    this.i += 1
    let out = ''
    while (!this.atEnd()) {
      const c = this.src[this.i]
      if (c === '"') {
        this.i += 1
        return out
      }
      if (c === '\\') {
        out += this.readEscape()
        continue
      }
      if (c === '\n') break
      out += c
      this.i += 1
    }
    throw new Error(`TOML: unterminated basic string at offset ${this.i}`)
  }

  private parseLiteralString(): string {
    if (this.src.startsWith("'''", this.i)) return this.parseMultiline("'''", false)

    this.i += 1
    const start = this.i
    while (!this.atEnd() && this.src[this.i] !== "'" && this.src[this.i] !== '\n') this.i += 1
    if (this.src[this.i] !== "'") throw new Error(`TOML: unterminated literal string at offset ${start}`)
    const out = this.src.slice(start, this.i)
    this.i += 1
    return out
  }

  /** Multi-line basic (`"""`) or literal (`'''`) string. */
  private parseMultiline(delimiter: string, escapesEnabled: boolean): string {
    this.i += 3
    // A newline immediately after the opening delimiter is trimmed.
    if (this.src[this.i] === '\r') this.i += 1
    if (this.src[this.i] === '\n') this.i += 1

    let out = ''
    while (!this.atEnd()) {
      if (this.src.startsWith(delimiter, this.i)) {
        this.i += 3
        return out
      }
      const c = this.src[this.i]
      if (escapesEnabled && c === '\\') {
        out += this.readEscape()
        continue
      }
      out += c
      this.i += 1
    }
    throw new Error(`TOML: unterminated multi-line string (opened at ${this.i})`)
  }

  private readEscape(): string {
    const next = this.src[this.i + 1]
    this.i += 2
    switch (next) {
      case 'b':
        return '\b'
      case 't':
        return '\t'
      case 'n':
        return '\n'
      case 'f':
        return '\f'
      case 'r':
        return '\r'
      case '"':
        return '"'
      case '\\':
        return '\\'
      case 'u': {
        const hex = this.src.slice(this.i, this.i + 4)
        this.i += 4
        const code = Number.parseInt(hex, 16)
        return Number.isFinite(code) ? String.fromCharCode(code) : ''
      }
      case 'U': {
        const hex = this.src.slice(this.i, this.i + 8)
        this.i += 8
        const code = Number.parseInt(hex, 16)
        return Number.isFinite(code) ? String.fromCodePoint(code) : ''
      }
      case '\r':
      case '\n': {
        // Line-ending backslash: trim the following whitespace.
        while (!this.atEnd() && /\s/.test(this.src[this.i])) this.i += 1
        return ''
      }
      default:
        return next ?? ''
    }
  }

  private parseArray(): TomlValue[] {
    this.i += 1 // consume '['
    const out: TomlValue[] = []
    for (;;) {
      this.skipTrivia()
      if (this.atEnd()) throw new Error('TOML: unterminated array')
      if (this.peek() === ']') {
        this.i += 1
        return out
      }
      out.push(this.parseValue())
      this.skipTrivia()
      const c = this.peek()
      if (c === ',') {
        this.i += 1
        continue
      }
      if (c === ']') {
        this.i += 1
        return out
      }
      throw new Error(`TOML: expected ',' or ']' at offset ${this.i}`)
    }
  }

  private parseInlineTable(): TomlTable {
    this.i += 1 // consume '{'
    const out: TomlTable = {}
    for (;;) {
      this.skipSpaces()
      if (this.atEnd()) throw new Error('TOML: unterminated inline table')
      if (this.peek() === '}') {
        this.i += 1
        return out
      }
      const path = this.parseKeyPath()
      this.skipSpaces()
      this.expect('=')
      const value = this.parseValue()
      this.assign(out, path, value)
      this.skipSpaces()
      const c = this.peek()
      if (c === ',') {
        this.i += 1
        continue
      }
      if (c === '}') {
        this.i += 1
        return out
      }
      throw new Error(`TOML: expected ',' or '}' at offset ${this.i}`)
    }
  }

  /* ------------------------------- tables ------------------------------- */

  private assign(table: TomlTable, path: string[], value: TomlValue): void {
    let node = table
    for (let k = 0; k < path.length - 1; k += 1) {
      const key = path[k] as string
      node = this.descend(node, key)
    }
    node[path[path.length - 1] as string] = value
  }

  private descend(node: TomlTable, key: string): TomlTable {
    const current = node[key]
    if (Array.isArray(current)) {
      const last = current[current.length - 1]
      if (isTable(last)) return last
      const created: TomlTable = {}
      current.push(created)
      return created
    }
    if (isTable(current)) return current
    const created: TomlTable = {}
    node[key] = created
    return created
  }

  private tableAt(root: TomlTable, path: string[]): TomlTable {
    let node = root
    for (const key of path) node = this.descend(node, key)
    return node
  }

  private arrayTableAt(root: TomlTable, path: string[]): TomlTable {
    const parent = this.tableAt(root, path.slice(0, -1))
    const key = path[path.length - 1] as string
    const existing = parent[key]
    const entry: TomlTable = {}
    if (Array.isArray(existing)) existing.push(entry)
    else parent[key] = [entry]
    return entry
  }
}

/** Parse a TOML document into plain objects/arrays/primitives. */
export function parseToml(source: string): TomlTable {
  return new TomlReader(source).parse()
}

/* -------------------------------------------------------------------------- */
/* small helpers                                                              */
/* -------------------------------------------------------------------------- */

/** Read a nested value from a parsed TOML/JSON tree without throwing. */
export function pick(root: unknown, ...path: string[]): unknown {
  let node: unknown = root
  for (const key of path) {
    if (!isTable(node)) return undefined
    node = node[key]
  }
  return node
}

/** Coerce a TOML/JSON value to a string, or undefined when it is not scalar. */
export function asString(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() === '' ? undefined : value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return undefined
}

/** Coerce a scalar-or-array value to a trimmed string array. */
export function asStringArray(value: unknown): string[] | undefined {
  if (typeof value === 'string') {
    const parts = value
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
    return parts.length > 0 ? parts : undefined
  }
  if (Array.isArray(value)) {
    const out: string[] = []
    for (const item of value) {
      const text = asString(item)
      if (text !== undefined) out.push(text)
      else if (isTable(item)) {
        const nested = asString(item.name)
        if (nested !== undefined) out.push(nested)
      }
    }
    return out.length > 0 ? out : undefined
  }
  if (isTable(value)) {
    const nested = asString(value.name)
    return nested === undefined ? undefined : [nested]
  }
  return undefined
}

/** Join lines, appending an ellipsis marker when truncated. */
export function tailLines(text: string, maxLines: number): string {
  const lines = text.split(/\r?\n/).filter((line, index, all) => !(index === all.length - 1 && line === ''))
  if (lines.length <= maxLines) return lines.join('\n')
  return [`… (${lines.length - maxLines} earlier line(s) omitted)`, ...lines.slice(-maxLines)].join('\n')
}

/* -------------------------------------------------------------------------- */
/* tolerate-not-quite-JSON                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Remove `//` and slash-star comments plus trailing commas, leaving string
 * literals untouched. Hand-written mod metadata occasionally ships commented
 * JSON, and JSON.parse would reject the whole file over one line.
 */
export function stripJsonTrivia(source: string): string {
  let out = ''
  let i = 0
  const length = source.length

  while (i < length) {
    const char = source[i] as string

    if (char === '"') {
      // Copy the string literal verbatim, honouring escapes.
      out += char
      i += 1
      while (i < length) {
        const inner = source[i] as string
        out += inner
        i += 1
        if (inner === '\\') {
          if (i < length) {
            out += source[i] as string
            i += 1
          }
          continue
        }
        if (inner === '"') break
      }
      continue
    }

    if (char === '/' && source[i + 1] === '/') {
      while (i < length && source[i] !== '\n') i += 1
      continue
    }

    if (char === '/' && source[i + 1] === '*') {
      i += 2
      while (i < length && !(source[i] === '*' && source[i + 1] === '/')) i += 1
      i += 2
      continue
    }

    if (char === ',') {
      // Drop the comma when the next meaningful character closes a container.
      let j = i + 1
      while (j < length) {
        const next = source[j] as string
        if (next === ' ' || next === '\t' || next === '\r' || next === '\n') j += 1
        else break
      }
      const next = source[j]
      if (next === '}' || next === ']') {
        i += 1
        continue
      }
    }

    out += char
    i += 1
  }

  return out
}

/** Parse JSON, retrying once with comments and trailing commas stripped. */
export function parseJsonLoose(source: string): unknown {
  const trimmed = source.replace(/^\uFEFF/, '')
  try {
    return JSON.parse(trimmed)
  } catch (firstError) {
    const cleaned = stripJsonTrivia(trimmed)
    if (cleaned !== trimmed) {
      try {
        return JSON.parse(cleaned)
      } catch {
        /* fall through to the original error */
      }
    }
    throw firstError
  }
}

