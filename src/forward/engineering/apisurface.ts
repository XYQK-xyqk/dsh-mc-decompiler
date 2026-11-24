/**
 * A small Java API surface reader used by `api-compat` and `semver`.
 *
 * It reads declarations only — visibility, parameters, return type, supertypes —
 * because that is exactly what decides whether a consumer's compiled call site
 * still links. Method bodies are ignored, so a refactor inside a body never shows
 * up as a breaking change.
 *
 * It is a line-based reader, not a Java parser: annotations are dropped, generic
 * arguments are flattened to their raw type, and nested types are read one level
 * deep. `api-compat` states those limits in its report rather than guessing.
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

function visibilityOf(modifiers: readonly string[]): ApiVisibility {
  if (modifiers.includes('public')) return 'public'
  if (modifiers.includes('protected')) return 'protected'
  if (modifiers.includes('private')) return 'private'
  return 'package'
}

function splitTopLevel(text: string, separator = ','): string[] {
  const out: string[] = []
  let depth = 0
  let current = ''
  for (const char of text) {
    if (char === '<') depth += 1
    else if (char === '>') depth = Math.max(0, depth - 1)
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
  const raw = rawType(type).replace(/\[\]/g, '[]')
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

interface TypeScope {
  type: ApiType
  bodyDepth: number
}

/** Read every top-level type and its members from a source set. */
export function extractApi(sources: readonly ProjectSource[]): ApiType[] {
  const types: ApiType[] = []
  for (const source of sources) {
    const lines = source.text.split(/\r?\n/)
    const state = { inBlockComment: false }
    let packageName = ''
    let depth = 0
    let pending: ApiType | undefined
    const stack: TypeScope[] = []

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
        const member = parseMember(line, index)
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