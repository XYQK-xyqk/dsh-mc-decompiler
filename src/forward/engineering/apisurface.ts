/**
 * A small Java/Kotlin API surface reader used by `api-compat`, `semver` and
 * `mkdocs`.
 *
 * It reads declarations only — visibility, parameters, return type, supertypes —
 * because that is exactly what decides whether a consumer's compiled call site
 * still links. Method bodies are ignored, so a refactor inside a body never shows
 * up as a breaking change.
 *
 * It is a declaration reader, not a compiler front end: annotations are dropped,
 * generic arguments are flattened to their raw type, and nested types are read
 * one level deep. Since 1.7.0 it joins a signature that spans several lines
 * (the common one-parameter-per-line style) and it reads Kotlin sources with the
 * same vocabulary, so a Kotlin mod project gets an api-compat and semver answer
 * instead of an empty one. `api-compat` states those limits in its report rather
 * than guessing.
 */

import { stripStringsAndComments } from '../../toolkit/javasource.js'
import type { ProjectSource } from './shared.js'

export type ApiVisibility = 'public' | 'protected' | 'package' | 'private'

export interface ApiMember {
  kind: 'method' | 'field'
  name: string
  /** Raw parameter types, in order. */
  params: string[]
  /** Raw return type for methods, declared type for fields. */
  type: string
  visibility: ApiVisibility
  modifiers: string[]
  line: number
  /** Declaration text, whitespace-collapsed, for messages. */
  text: string
}

export interface ApiType {
  fqn: string
  name: string
  kind: 'class' | 'interface' | 'enum' | 'record' | 'annotation'
  visibility: ApiVisibility
  modifiers: string[]
  supertypes: string[]
  members: ApiMember[]
  line: number
  relative: string
}

const TYPE_DECL =
  /^\s*((?:(?:public|protected|private|final|abstract|static|sealed|non-sealed|strictfp)\s+)*)(class|interface|enum|record|@interface)\s+([A-Za-z_$][\w$]*)([^{]*)/

const MODIFIERS = new Set([
  'public',
  'protected',
  'private',
  'static',
  'final',
  'abstract',
  'native',
  'synchronized',
  'transient',
  'volatile',
  'default',
  'strictfp',
  'sealed',
  'non-sealed',
])

/** Kotlin modifiers that may sit in front of a declaration. */
const KT_MODIFIERS = new Set([
  'public',
  'protected',
  'private',
  'internal',
  'open',
  'abstract',
  'sealed',
  'data',
  'value',
  'inline',
  'annotation',
  'inner',
  'companion',
  'override',
  'suspend',
  'operator',
  'infix',
  'tailrec',
  'external',
  'lateinit',
  'const',
  'final',
  'enum',
])

const KT_TYPE_DECL =
  /^\s*((?:(?:public|protected|private|internal|open|abstract|sealed|data|value|inline|annotation|inner|override|final)\s+)*)(enum\s+class|class|interface|object)\s+([A-Za-z_]\w*)(.*)$/

const KT_FUN =
  /^\s*((?:(?:public|protected|private|internal|open|abstract|override|suspend|inline|operator|infix|tailrec|external|final)\s+)*)fun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([A-Za-z_]\w*)\s*\(/

const KT_PROPERTY =
  /^\s*((?:(?:public|protected|private|internal|open|override|lateinit|const|abstract|final)\s+)*)(val|var)\s+([A-Za-z_]\w*)\s*(?::\s*([^=]+))?(?:=|$)/

/** `FOO`, `FOO(1, 2),`, `BAR { … }` — a constant inside an enum body. */
const ENUM_CONSTANT = /^\s*([A-Za-z_$][\w$]*)\s*(?:\(([^)]*)\))?\s*[,;{]?\s*$/

function visibilityOf(modifiers: readonly string[]): ApiVisibility {
  if (modifiers.includes('public')) return 'public'
  if (modifiers.includes('protected')) return 'protected'
  if (modifiers.includes('private')) return 'private'
  return 'package'
}

/**
 * Kotlin has no package-private: a declaration without a modifier is public, and
 * `internal` is the module-wide one. `internal` is mapped to `package` because
 * neither is part of the published API surface, which is what this reader is for.
 */
function kotlinVisibilityOf(modifiers: readonly string[]): ApiVisibility {
  if (modifiers.includes('private')) return 'private'
  if (modifiers.includes('protected')) return 'protected'
  if (modifiers.includes('internal')) return 'package'
  return 'public'
}

function splitTopLevel(text: string, separator = ','): string[] {
  const out: string[] = []
  let depth = 0
  let current = ''
  for (const char of text) {
    if (char === '<' || char === '(' || char === '[') depth += 1
    else if (char === '>' || char === ')' || char === ']') depth = Math.max(0, depth - 1)
    if (char === separator && depth === 0) {
      out.push(current)
      current = ''
      continue
    }
    current += char
  }
  if (current.trim() !== '') out.push(current)
  return out
}

/** Drop generic arguments: `Map<String, List<Foo>>` → `Map`. */
export function rawType(type: string): string {
  const trimmed = type.replace(/@\w+(?:\([^)]*\))?/g, '').trim()
  let out = ''
  let depth = 0
  for (const char of trimmed) {
    if (char === '<') {
      depth += 1
      continue
    }
    if (char === '>') {
      depth = Math.max(0, depth - 1)
      continue
    }
    if (depth > 0) continue
    out += char
  }
  return out.replace(/\s+/g, ' ').trim()
}

/** `java.util.List` and `List` compare equal: only the simple name is kept. */
function simpleType(type: string): string {
  const raw = rawType(type).replace(/\[\]/g, '[]').replace(/\?\s*$/, '')
  const bracket = raw.endsWith('[]') ? '[]' : ''
  const bare = bracket === '' ? raw : raw.slice(0, -2)
  const simple = bare.split('.').pop() ?? bare
  return `${simple}${bracket}`
}

function paramsOf(list: string): string[] {
  const inner = list.trim()
  if (inner === '') return []
  return splitTopLevel(inner).map((part) => {
    // `final @Nonnull Foo bar` → `Foo`
    const withoutAnnotations = part.replace(/@\w+(?:\([^)]*\))?/g, ' ')
    const pieces = withoutAnnotations.trim().split(/\s+/).filter((piece) => piece !== '')
    const kept = pieces.filter((piece) => !MODIFIERS.has(piece))
    const type = kept.length >= 2 ? kept.slice(0, -1).join(' ') : kept.join(' ')
    return simpleType(type)
  })
}

/**
 * Kotlin parameters are `name: Type` with an optional `= default`, so the type
 * is the part after the colon. Parsing by name is what makes a Kotlin overload
 * set comparable with the Java one it replaces.
 */
function kotlinParamsOf(list: string): string[] {
  const inner = list.trim()
  if (inner === '') return []
  return splitTopLevel(inner).map((part) => {
    const withoutDefault = part.split('=')[0] ?? part
    const withoutAnnotations = withoutDefault.replace(/@\w+(?:\([^)]*\))?/g, ' ')
    const pieces = withoutAnnotations.trim().split(/\s+/).filter((piece) => piece !== '')
    const kept = pieces.filter((piece) => !KT_MODIFIERS.has(piece) && piece !== 'vararg')
    const colon = kept.findIndex((piece) => piece.endsWith(':'))
    if (colon >= 0) {
      // Everything after the colon is the type; the words before it are the
      // parameter name (and, in a lambda-heavy signature, nothing at all).
      const rest = kept.slice(colon + 1)
      if (rest.length > 0) return simpleType(rest.join(' '))
      return simpleType((kept[colon] as string).slice(0, -1))
    }
    const cleaned = kept.map((piece) => piece.replace(/:$/, '')).filter((piece) => piece !== '')
    const type = cleaned.length >= 2 ? cleaned.slice(1).join(' ') : cleaned.join(' ')
    return simpleType(type)
  })
}

function parseMember(line: string, index: number): ApiMember | undefined {
  const withoutAnnotations = line.replace(/@[\w.]+(?:\([^)]*\))?/g, ' ').replace(/\s+/g, ' ').trim()
  if (withoutAnnotations === '' || withoutAnnotations.startsWith('}') || withoutAnnotations.startsWith('package ')) return undefined
  if (withoutAnnotations.startsWith('import ')) return undefined
  if (/^(return|throw|if|for|while|switch|case|try|catch|else|new)\b/.test(withoutAnnotations)) return undefined

  const words = withoutAnnotations.split(' ')
  const modifiers: string[] = []
  let cursor = 0
  while (cursor < words.length && MODIFIERS.has(words[cursor] as string)) {
    modifiers.push(words[cursor] as string)
    cursor += 1
  }
  const visibility = visibilityOf(modifiers)
  const rest = words.slice(cursor).join(' ')
  if (rest === '') return undefined
  if (TYPE_DECL.test(` ${rest}`)) return undefined

  const parenIndex = rest.indexOf('(')
  if (parenIndex >= 0) {
    const before = rest.slice(0, parenIndex).trim()
    const closeIndex = matchingParen(rest, parenIndex)
    if (closeIndex < 0) return undefined
    const head = before.split(' ')
    if (head.length === 0) return undefined
    const name = head[head.length - 1] as string
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) return undefined
    if (name === 'record' || name === 'class' || name === 'interface' || name === 'enum') return undefined
    const returnType = head.length > 1 ? head.slice(0, -1).join(' ') : ''
    // A constructor has no return type; name must equal the enclosing type, but we
    // cannot know that here, so constructors are reported with an empty type and
    // the comparator matches them by name + params.
    const params = paramsOf(rest.slice(parenIndex + 1, closeIndex))
    return {
      kind: 'method',
      name,
      params,
      type: returnType === '' ? '' : simpleType(returnType),
      visibility,
      modifiers,
      line: index + 1,
      text: `${visibility} ${name}(${params.join(', ')})`,
    }
  }

  if (!withoutAnnotations.endsWith(';')) return undefined
  const declaration = rest.replace(/;$/, '').replace(/=.*$/, '').trim()
  const parts = declaration.split(' ')
  if (parts.length < 2) return undefined
  const name = parts[parts.length - 1] as string
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return undefined
  const type = parts.slice(0, -1).join(' ')
  return {
    kind: 'field',
    name,
    params: [],
    type: simpleType(type),
    visibility,
    modifiers,
    line: index + 1,
    text: `${visibility} ${simpleType(type)} ${name}`,
  }
}

/** A Kotlin `fun`, `val` or `var` at type-body depth. */
function parseKotlinMember(line: string, index: number): ApiMember | undefined {
  const trimmed = line.replace(/@[\w.]+(?:\([^)]*\))?/g, ' ').trim()
  if (trimmed === '') return undefined
  if (/^(package|import|return|throw|if|for|while|when|try|catch|else)\b/.test(trimmed)) return undefined

  const fun = KT_FUN.exec(line)
  if (fun !== null) {
    const modifiers = (fun[1] ?? '').trim().split(/\s+/).filter((piece) => piece !== '')
    const name = fun[2] as string
    const open = line.indexOf('(', (fun.index ?? 0) + (fun[0]?.length ?? 0) - 1)
    const close = open < 0 ? -1 : matchingParen(line, open)
    if (close < 0) return undefined
    const after = line.slice(close + 1)
    const returnMatch = /^\s*:\s*([^{=]+)/.exec(after)
    const params = kotlinParamsOf(line.slice(open + 1, close))
    const visibility = kotlinVisibilityOf(modifiers)
    const type = returnMatch?.[1] === undefined ? '' : simpleType(returnMatch[1])
    return {
      kind: 'method',
      name,
      params,
      type,
      visibility,
      modifiers,
      line: index + 1,
      text: `${visibility} fun ${name}(${params.join(', ')})${type === '' ? '' : `: ${type}`}`,
    }
  }

  const property = KT_PROPERTY.exec(line)
  if (property !== null) {
    const modifiers = (property[1] ?? '').trim().split(/\s+/).filter((piece) => piece !== '')
    const name = property[3] as string
    const declared = (property[4] ?? '').trim()
    const visibility = kotlinVisibilityOf(modifiers)
    const type = declared === '' ? 'Any' : simpleType(declared)
    return {
      kind: 'field',
      name,
      params: [],
      type,
      visibility,
      modifiers,
      line: index + 1,
      text: `${visibility} val ${name}: ${type}`,
    }
  }
  return undefined
}

function matchingParen(text: string, open: number): number {
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

function parenBalance(text: string): number {
  let depth = 0
  for (const char of text) {
    if (char === '(') depth += 1
    else if (char === ')') depth = Math.max(0, depth - 1)
  }
  return depth
}

/**
 * Join a declaration that spans several lines.
 *
 * `parseMember` needs the whole `name(params)` head, and the one-parameter-per-
 * line style is the norm in mod sources, so a line whose parentheses are still
 * open is glued to the following lines until they balance. The starting line
 * number is kept, because that is the line a reader will jump to.
 */
function joinSignature(
  lines: readonly string[],
  index: number,
  first: string,
  strip: (text: string) => string,
): string {
  let text = first
  let cursor = index
  let guard = 0
  while (parenBalance(text) > 0 && cursor + 1 < lines.length && guard < 40) {
    cursor += 1
    guard += 1
    text = `${text} ${strip(lines[cursor] as string)}`
  }
  return text
}

interface TypeScope {
  type: ApiType
  bodyDepth: number
}

/** Read every top-level type and its members from a source set. */
export function extractApi(sources: readonly ProjectSource[]): ApiType[] {
  const types: ApiType[] = []
  for (const source of sources) {
    const language = source.language ?? (source.relative.toLowerCase().endsWith('.kt') ? 'kotlin' : 'java')
    if (language === 'kotlin') types.push(...extractKotlin(source))
    else types.push(...extractJava(source))
  }
  return types
}

function extractJava(source: ProjectSource): ApiType[] {
  const types: ApiType[] = []
  {
    const lines = source.text.split(/\r?\n/)
    const state = { inBlockComment: false }
    let packageName = ''
    let depth = 0
    let pending: ApiType | undefined
    const stack: TypeScope[] = []
    const strip = (text: string): string => stripStringsAndComments(text, { inBlockComment: false })

    for (let index = 0; index < lines.length; index += 1) {
      const raw = lines[index] as string
      const line = stripStringsAndComments(raw, state)
      state.inBlockComment = line.trimEnd().endsWith('/*') || (state.inBlockComment && !line.includes('*/'))

      const packageMatch = /^\s*package\s+([\w.]+)\s*;/.exec(line)
      if (packageMatch?.[1] !== undefined) packageName = packageMatch[1]

      const current = stack[stack.length - 1]
      const typeMatch = TYPE_DECL.exec(raw)
      if (typeMatch !== null && typeMatch[3] !== undefined) {
        const modifiers = (typeMatch[1] ?? '').trim().split(/\s+/).filter(Boolean)
        const keyword = typeMatch[2] ?? 'class'
        const kind: ApiType['kind'] =
          keyword === '@interface'
            ? 'annotation'
            : keyword === 'class'
              ? 'class'
              : keyword === 'interface'
                ? 'interface'
                : keyword === 'enum'
                  ? 'enum'
                  : 'record'
        const name = typeMatch[3]
        const suffix = typeMatch[4] ?? ''
        const supertypes = splitTopLevel(suffix.split('{')[0] ?? '')
          .map((part) => simpleType(part.replace(/^\s*(?:extends|implements)\b/, '')))
          .filter((part) => part !== '')
        const ownerPrefix = current === undefined ? packageName : current.type.fqn
        pending = {
          fqn: ownerPrefix === '' ? name : `${ownerPrefix}.${name}`,
          name,
          kind,
          visibility: visibilityOf(modifiers),
          modifiers,
          supertypes,
          members: [],
          line: index + 1,
          relative: source.relative,
        }
      }

      const delta = countBraces(line)

      // Members are read before the depth moves: a member line opens its own body.
      const scope = stack[stack.length - 1]
      if (pending === undefined && scope !== undefined && depth === scope.bodyDepth && line.trim() !== '' && !line.trim().startsWith('}')) {
        if (scope.type.kind === 'enum') {
          const constant = ENUM_CONSTANT.exec(line)
          if (constant !== null && constant[1] !== undefined && !/\([^)]*\)\s*\{$/.test(line)) {
            scope.type.members.push({
              kind: 'field',
              name: constant[1],
              params: [],
              type: scope.type.name,
              visibility: 'public',
              modifiers: ['static', 'final'],
              line: index + 1,
              text: `public ${scope.type.name} ${constant[1]}`,
            })
          }
        }
        const joined = joinSignature(lines, index, line, strip)
        const member = parseMember(joined, index)
        if (member !== undefined && (member.visibility === 'public' || member.visibility === 'protected')) {
          scope.type.members.push(member)
        }
      }

      depth += delta

      if (pending !== undefined && (delta > 0 || line.includes('{'))) {
        types.push(pending)
        stack.push({ type: pending, bodyDepth: depth })
        pending = undefined
      }

      while (stack.length > 0 && depth < (stack[stack.length - 1] as TypeScope).bodyDepth) {
        stack.pop()
      }
    }
  }
  return types
}

/**
 * Kotlin surface: `class` / `object` / `interface` / `enum class` plus the `fun`
 * and `val` / `var` members a consumer can call. An `object` maps to the Java
 * `class` kind because that is what a caller compiles against; `companion object`
 * becomes `Companion`, its name in the bytecode.
 *
 * A Kotlin class header may span several lines (primary constructor) before its
 * body brace, so a type is kept as `awaitingBody` until the line that opens the
 * body arrives; a header with no brace at all (a bodyless data class) is closed
 * by the next declaration or the end of the file.
 */
function extractKotlin(source: ProjectSource): ApiType[] {
  const types: ApiType[] = []
  const lines = source.text.split(/\r?\n/)
  const state = { inBlockComment: false }
  let packageName = ''
  let depth = 0
  let awaitingBody: ApiType | undefined
  const stack: TypeScope[] = []
  const strip = (text: string): string => stripStringsAndComments(text, { inBlockComment: false })

  const flushBodyless = (): void => {
    if (awaitingBody === undefined) return
    types.push(awaitingBody)
    awaitingBody = undefined
  }

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] as string
    const line = stripStringsAndComments(raw, state)
    state.inBlockComment = line.trimEnd().endsWith('/*') || (state.inBlockComment && !line.includes('*/'))

    const packageMatch = /^\s*package\s+([\w.]+)\s*$/.exec(line)
    if (packageMatch?.[1] !== undefined) packageName = packageMatch[1]

    const companion = /^\s*(?:(?:public|private|protected|internal)\s+)?companion\s+object\b/.exec(line)
    const typeMatch = KT_TYPE_DECL.exec(raw)
    let declared: ApiType | undefined

    if (typeMatch !== null && typeMatch[3] !== undefined) {
      // Join the header so a primary constructor spread over lines still yields
      // its supertypes, and so the body brace on a later line is seen.
      let head = raw
      let cursor = index
      while (!head.includes('{') && cursor + 1 < lines.length) {
        const nextLine = lines[cursor + 1] as string
        const continues = parenBalance(head) > 0 || /[,:]\s*(\)|$)/.test(head.trimEnd())
        if (!continues) break
        cursor += 1
        head = `${head} ${nextLine.trim()}`
      }
      const joinedMatch = KT_TYPE_DECL.exec(head) ?? typeMatch
      const modifiers = (joinedMatch[1] ?? '').trim().split(/\s+/).filter(Boolean)
      const keyword = (joinedMatch[2] ?? 'class').replace(/\s+/g, ' ')
      const kind: ApiType['kind'] = keyword === 'interface' ? 'interface' : keyword === 'enum class' ? 'enum' : 'class'
      const name = joinedMatch[3] as string
      const afterName = (joinedMatch[4] ?? '').split('{')[0] ?? ''
      const closeParen = afterName.lastIndexOf(')')
      const tail = closeParen >= 0 ? afterName.slice(closeParen + 1) : afterName
      const supertypes = tail
        .replace(/^\s*:\s*/, '')
        .split(',')
        .map((part) => simpleType(part.replace(/\bby\b.*$/, '')))
        .filter((part) => part !== '' && part !== 'constructor')
      const current = stack[stack.length - 1]
      const ownerPrefix = current === undefined ? packageName : current.type.fqn
      declared = {
        fqn: ownerPrefix === '' ? name : `${ownerPrefix}.${name}`,
        name,
        kind,
        visibility: kotlinVisibilityOf(modifiers),
        modifiers,
        supertypes,
        members: [],
        line: index + 1,
        relative: source.relative,
      }
      // A bodyless declaration still exposes its primary-constructor properties.
      if (!head.includes('{')) {
        const params = /\(([^)]*)\)/.exec(head)?.[1] ?? ''
        for (const param of splitTopLevel(params)) {
          const named = /^\s*(?:(?:val|var)\s+)?([A-Za-z_]\w*)\s*:\s*([^=]+)/.exec(param)
          if (named?.[1] === undefined || named[2] === undefined) continue
          if (!/\b(?:val|var)\b/.test(param)) continue
          declared.members.push({
            kind: 'field',
            name: named[1],
            params: [],
            type: simpleType(named[2]),
            visibility: 'public',
            modifiers: ['final'],
            line: index + 1,
            text: `public val ${named[1]}: ${simpleType(named[2])}`,
          })
        }
      }
    } else if (companion !== null) {
      const current = stack[stack.length - 1]
      const ownerPrefix = current === undefined ? packageName : current.type.fqn
      declared = {
        fqn: ownerPrefix === '' ? 'Companion' : `${ownerPrefix}.Companion`,
        name: 'Companion',
        kind: 'class',
        visibility: 'public',
        modifiers: ['companion'],
        supertypes: [],
        members: [],
        line: index + 1,
        relative: source.relative,
      }
    }

    if (declared !== undefined) {
      flushBodyless()
      awaitingBody = declared
    }

    const delta = countBraces(line)

    const scope = stack[stack.length - 1]
    if (declared === undefined && scope !== undefined && depth === scope.bodyDepth && line.trim() !== '' && !line.trim().startsWith('}')) {
      if (scope.type.kind === 'enum') {
        const constant = ENUM_CONSTANT.exec(line)
        if (constant !== null && constant[1] !== undefined && !/\([^)]*\)\s*\{$/.test(line)) {
          scope.type.members.push({
            kind: 'field',
            name: constant[1],
            params: [],
            type: scope.type.name,
            visibility: 'public',
            modifiers: ['static', 'final'],
            line: index + 1,
            text: `public ${scope.type.name} ${constant[1]}`,
          })
        }
      }
      const joined = joinSignature(lines, index, line, strip)
      const member = parseKotlinMember(joined, index)
      if (member !== undefined && (member.visibility === 'public' || member.visibility === 'protected')) {
        scope.type.members.push(member)
      }
    }

    depth += delta

    if (awaitingBody !== undefined && line.includes('{')) {
      types.push(awaitingBody)
      stack.push({ type: awaitingBody, bodyDepth: depth })
      awaitingBody = undefined
    }

    while (stack.length > 0 && depth < (stack[stack.length - 1] as TypeScope).bodyDepth) {
      stack.pop()
    }
  }
  flushBodyless()
  return types
}

function countBraces(line: string): number {
  let delta = 0
  for (const char of line) {
    if (char === '{') delta += 1
    else if (char === '}') delta -= 1
  }
  return delta
}

/** Stable key: the thing a consumer's call site depends on. */
export function memberKey(member: ApiMember): string {
  return member.kind === 'method' ? `method:${member.name}(${member.params.join(',')})` : `field:${member.name}`
}

export function isExported(type: ApiType): boolean {
  return type.visibility === 'public' || type.visibility === 'protected'
}
