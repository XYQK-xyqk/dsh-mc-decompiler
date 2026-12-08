/**
 * Lightweight symbol index: what a name means where it is written.
 *
 * A rename that works on text alone cannot tell `Helper` in `com.example.util`
 * from `Helper` in `com.example.client`, so it rewrites both and leaves a project
 * that compiles nowhere. This index answers the one question a textual rename
 * needs — given a file and a simple name, which declaration does that name reach?
 * — from three facts per file: its package, its imports, and the types it
 * declares. Nothing is inferred from types that are not written down.
 *
 * Members are indexed too, with the byte range of the type body, so a member
 * rename can stay inside the class that owns it plus the receivers whose declared
 * type it can see.
 */

import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { matchingIndex } from './scan.js'
import { maskViaTokens } from './tokens.js'
import { walkFiles } from './javasource.js'

export type TypeSort = 'class' | 'interface' | 'enum' | 'record' | 'annotation' | 'object'
export type Visibility = 'public' | 'protected' | 'private' | 'package'

export interface ImportEntry {
  /** `type` = single type, `static` = single static member, `wildcard` = `pkg.*`. */
  sort: 'type' | 'static' | 'static-wildcard' | 'wildcard'
  /** Fully qualified target, without a trailing `.*`. */
  fqn: string
  /** Simple name the import binds, or `*` for a wildcard. */
  name: string
  line: number
}

export interface FieldSymbol {
  sort: 'field'
  name: string
  /** Declared type as written, e.g. `DeferredRegister<Block>`. */
  type: string
  visibility: Visibility
  isStatic: boolean
  isFinal: boolean
  line: number
}

export interface MethodSymbol {
  sort: 'method'
  name: string
  returns: string
  params: string[]
  visibility: Visibility
  isStatic: boolean
  line: number
}

export type MemberSymbol = FieldSymbol | MethodSymbol

export interface TypeSymbol {
  name: string
  fqn: string
  sort: TypeSort
  visibility: Visibility
  file: string
  line: number
  /** Offset of the `{` that opens the body, or -1 for a Kotlin `object` header. */
  bodyStart: number
  /** Offset of the `}` that closes it. */
  bodyEnd: number
  extendsName?: string
  implementsNames: string[]
  members: MemberSymbol[]
}

export interface FileSymbols {
  file: string
  packageName: string
  imports: ImportEntry[]
  types: TypeSymbol[]
}

export type ResolutionSort = 'declare' | 'same-package' | 'import' | 'wildcard' | 'unknown'

export interface Resolution {
  sort: ResolutionSort
  /** The fully qualified name the simple name reaches, when it is knowable. */
  fqn?: string
  /** The declaring type, when it is one of ours. */
  type?: TypeSymbol
  /** Other project types sharing the simple name, for ambiguity reports. */
  rivals?: string[]
}

export interface SymbolIndex {
  readonly files: ReadonlyMap<string, FileSymbols>
  readonly types: ReadonlyMap<string, TypeSymbol>
  readonly bySimpleName: ReadonlyMap<string, TypeSymbol[]>
  packages(): string[]
  file(relative: string): FileSymbols | undefined
  resolve(relative: string, simpleName: string): Resolution
  /** Resolve a written name (simple or qualified) to a project type. */
  typeAt(relative: string, written: string): TypeSymbol | undefined
  /** Every member with this name, across the project. */
  members(name: string): Array<{ owner: TypeSymbol; member: MemberSymbol }>
}

const TYPE_DECLARATION =
  /(?:^|[;{}\s])((?:(?:public|protected|private)\s+)?(?:static\s+|final\s+|abstract\s+|sealed\s+|non-sealed\s+|strictfp\s+|open\s+|data\s+|internal\s+|annotation\s+)*(class|interface|enum|record|@interface|object)\s+([A-Za-z_$][\w$]*))/g

const IMPORT = /^[ \t]*import\s+(static\s+)?([\w.$*]+)\s*;/gm
const PACKAGE = /^[ \t]*package\s+([\w.]+)\s*;/m

const FIELD_MODIFIERS = ['public', 'protected', 'private', 'static', 'final', 'transient', 'volatile', 'const', 'lateinit', 'override', 'open']

function visOf(modifiers: readonly string[]): Visibility {
  if (modifiers.includes('private')) return 'private'
  if (modifiers.includes('protected')) return 'protected'
  if (modifiers.includes('public')) return 'public'
  return 'package'
}

function lineAt(text: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text[index] === '\n') line += 1
  }
  return line
}

/** Strip annotations and modifiers from a member header. */
function headerWords(header: string): string[] {
  return header
    .replace(/@[\w.]+(?:\s*\([^)]*\))?/g, ' ')
    .replace(/[<>\[\],?]/g, ' ')
    .split(/\s+/)
    .filter((word) => word !== '')
}

function parseMembers(masked: string, original: string, type: TypeSymbol): MemberSymbol[] {
  const members: MemberSymbol[] = []
  if (type.bodyStart < 0) return members
  /* Start inside the body: the opening brace is the body itself, not a block. */
  let depth = 0
  let boundary = type.bodyStart + 1
  let cursor = type.bodyStart + 1
  const end = type.bodyEnd < 0 ? masked.length : type.bodyEnd

  const statement = (from: number, to: number): void => {
    /* The statement starts right after the previous `;`, on that same line. */
    let lead = from
    while (lead < to && /[ \t\r\n]/.test(masked[lead] as string)) lead += 1
    const header = masked.slice(lead, to).trim()
    if (header === '' || header.startsWith('//') || header.startsWith('/*')) return
    if (/^(?:package|import)\b/.test(header)) return

    const kotlinFun = /\bfun\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/.exec(header)
    if (kotlinFun !== null) {
      const params = kotlinFun[2]
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .map((part) => part.replace(/:\s*[^=]+$/, '').replace(/=.*$/, '').trim())
        .filter((part) => /^[A-Za-z_$][\w$]*$/.test(part))
      const before = header.slice(0, kotlinFun.index)
      const returns = /:\s*([^=]+)$/.exec(before)?.[1]?.trim() ?? ''
      members.push({
        sort: 'method',
        name: kotlinFun[1],
        returns,
        params,
        visibility: header.includes('private ') ? 'private' : header.includes('internal ') ? 'package' : 'public',
        isStatic: /@JvmStatic/.test(original.slice(from, to)),
        line: lineAt(original, lead),
      })
      return
    }

    const parsed = /([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*(?:throws\s+[\w.,\s]+)?$/.exec(header)
    if (parsed !== null) {
      /* `parsed.index` starts at the name, so the slice holds only what is to its left. */
      const words = headerWords(header.slice(0, parsed.index))
      const params = parsed[2]
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .map((part) => part.split(/\s+/).pop() ?? '')
        .filter((part) => /^[A-Za-z_$][\w$]*$/.test(part))
      members.push({
        sort: 'method',
        name: parsed[1] as string,
        returns: words.length === 0 ? '' : (words[words.length - 1] as string),
        params,
        visibility: visOf(words),
        isStatic: words.includes('static'),
        line: lineAt(original, lead),
      })
      return
    }

    /* A field: `[modifiers] Type NAME [= …]`. Kotlin writes `val NAME: Type`. */
    const kotlinVal = /\b(?:val|var)\s+([A-Za-z_$][\w$]*)\s*:?\s*([^=]*)/.exec(header)
    if (kotlinVal !== null) {
      members.push({
        sort: 'field',
        name: kotlinVal[1],
        type: kotlinVal[2].trim(),
        visibility: header.includes('private ') ? 'private' : header.includes('internal ') ? 'package' : 'public',
        isStatic: /@JvmField|companion object/.test(original.slice(from, to)),
        isFinal: header.includes('val '),
        line: lineAt(original, lead),
      })
      return
    }

    const withoutValue = header.split('=')[0] ?? header
    const words = headerWords(withoutValue)
    if (words.length < 2) return
    const name = words[words.length - 1] as string
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) return
    if (FIELD_MODIFIERS.includes(name)) return
    members.push({
      sort: 'field',
      name,
      type: words[words.length - 2] as string,
      visibility: visOf(words),
      isStatic: words.includes('static'),
      isFinal: words.includes('final'),
      line: lineAt(original, lead),
    })
  }

  while (cursor < end) {
    const character = masked[cursor] as string
    if (character === '{') {
      if (depth === 0) {
        statement(boundary, cursor)
        const close = matchingIndex(masked, cursor)
        if (close < 0) break
        cursor = close + 1
        boundary = cursor
        continue
      }
      depth += 1
    } else if (character === '}') {
      if (depth === 0) break
      depth -= 1
    } else if (character === ';' && depth === 0) {
      statement(boundary, cursor)
      boundary = cursor + 1
    }
    cursor += 1
  }
  return members
}

function parseFile(relative: string, text: string): FileSymbols {
  const masked = maskViaTokens(text)
  const packageName = PACKAGE.exec(masked)?.[1] ?? ''
  const imports: ImportEntry[] = []
  IMPORT.lastIndex = 0
  let importMatch = IMPORT.exec(masked)
  while (importMatch !== null) {
    const isStatic = importMatch[1] !== undefined
    const target = importMatch[2] as string
    const line = lineAt(text, importMatch.index)
    if (target.endsWith('.*')) {
      imports.push({ sort: isStatic ? 'static-wildcard' : 'wildcard', fqn: target.slice(0, -2), name: '*', line })
    } else if (isStatic) {
      const cut = target.lastIndexOf('.')
      imports.push({ sort: 'static', fqn: target.slice(0, cut), name: target.slice(cut + 1), line })
    } else {
      const cut = target.lastIndexOf('.')
      imports.push({ sort: 'type', fqn: target, name: target.slice(cut + 1), line })
    }
    importMatch = IMPORT.exec(masked)
  }

  const types: TypeSymbol[] = []
  const seen = new Set<number>()
  TYPE_DECLARATION.lastIndex = 0
  let declaration = TYPE_DECLARATION.exec(masked)
  while (declaration !== null) {
    const header = declaration[1] as string
    const keyword = declaration[2] as string
    const name = declaration[3] as string
    const at = declaration.index + declaration[0].length - header.length
    if (!seen.has(at)) {
      seen.add(at)
      const words = headerWords(header.slice(0, header.length - name.length))
      const sort: TypeSort =
        keyword === '@interface' ? 'annotation' : (keyword as TypeSort)
      const open = masked.indexOf('{', at + header.length)
      const bodyStart = open < 0 ? -1 : open
      const bodyEnd = bodyStart < 0 ? -1 : matchingIndex(masked, bodyStart)
      const extendsMatch = /\bextends\s+([\w.$]+)/.exec(header)
      const implementsMatch = /\bimplements\s+([\w.$,\s]+)/.exec(header)
      const kotlinSupers = /:\s*([\w.$]+(?:\s*\([^)]*\))?(?:\s*,\s*[\w.$]+)*)/.exec(header)
      const type: TypeSymbol = {
        name,
        fqn: packageName === '' ? name : `${packageName}.${name}`,
        sort,
        visibility: visOf(words),
        file: relative,
        line: lineAt(text, at),
        bodyStart,
        bodyEnd,
        implementsNames:
          implementsMatch === null
            ? (kotlinSupers?.[1] ?? '').split(',').map((part) => part.trim().replace(/\(.*$/, '')).filter((part) => part !== '')
            : implementsMatch[1].split(',').map((part) => part.trim()).filter((part) => part !== ''),
        members: [],
      }
      if (extendsMatch !== null) type.extendsName = extendsMatch[1]
      else if (kotlinSupers !== null && type.implementsNames.length > 0) type.extendsName = type.implementsNames.shift()
      type.members = parseMembers(masked, text, type)
      types.push(type)
    }
    declaration = TYPE_DECLARATION.exec(masked)
  }

  return { file: relative, packageName, imports, types }
}

function indexOfTypes(files: Iterable<FileSymbols>): { types: Map<string, TypeSymbol>; bySimpleName: Map<string, TypeSymbol[]> } {
  const types = new Map<string, TypeSymbol>()
  const bySimpleName = new Map<string, TypeSymbol[]>()
  for (const file of files) {
    for (const type of file.types) {
      types.set(type.fqn, type)
      const bucket = bySimpleName.get(type.name) ?? []
      bucket.push(type)
      bySimpleName.set(type.name, bucket)
    }
  }
  return { types, bySimpleName }
}

/** The package a `src/main/java/...` path implies, for files that declare none. */
export function packageOfPath(relative: string): string {
  const marker = 'src/main/java/'
  const at = relative.indexOf(marker)
  if (at < 0) return ''
  const rest = relative.slice(at + marker.length)
  const cut = rest.lastIndexOf('/')
  return cut < 0 ? '' : rest.slice(0, cut).split('/').join('.')
}

export async function buildSymbolIndex(
  root: string,
  options: { maxFiles?: number; signal?: AbortSignal } = {},
): Promise<SymbolIndex> {
  const relatives = await walkFiles(
    root,
    (relative) => /\.(java|kt)$/i.test(relative) && !/(^|\/)build\//.test(relative.split(path.sep).join('/')),
    { maxFiles: options.maxFiles ?? 20000, signal: options.signal },
  )

  const files = new Map<string, FileSymbols>()
  for (const relativeRaw of relatives) {
    const relative = relativeRaw.split(path.sep).join('/')
    let text: string
    try {
      text = await readFile(path.join(root, relativeRaw), 'utf8')
    } catch {
      continue
    }
    const parsed = parseFile(relative, text)
    if (parsed.packageName === '') parsed.packageName = packageOfPath(relative)
    for (const type of parsed.types) type.fqn = parsed.packageName === '' ? type.name : `${parsed.packageName}.${type.name}`
    files.set(relative, parsed)
  }

  const { types, bySimpleName } = indexOfTypes(files.values())
  const packages = new Set<string>()
  for (const file of files.values()) if (file.packageName !== '') packages.add(file.packageName)

  const typesByPackage = new Map<string, TypeSymbol[]>()
  for (const type of types.values()) {
    const cut = type.fqn.lastIndexOf('.')
    const pkg = cut < 0 ? '' : type.fqn.slice(0, cut)
    const bucket = typesByPackage.get(pkg) ?? []
    bucket.push(type)
    typesByPackage.set(pkg, bucket)
  }

  const resolve = (relative: string, simpleName: string): Resolution => {
    const file = files.get(relative)
    const rivals = (bySimpleName.get(simpleName) ?? []).map((type) => type.fqn)
    if (file === undefined) return { sort: 'unknown', rivals }
    const declared = file.types.find((type) => type.name === simpleName)
    if (declared !== undefined) return { sort: 'declare', fqn: declared.fqn, type: declared, rivals }

    const single = file.imports.find((entry) => entry.sort === 'type' && entry.name === simpleName)
    if (single !== undefined) {
      const known = types.get(single.fqn)
      return { sort: 'import', fqn: single.fqn, type: known, rivals }
    }
    if (file.packageName !== '') {
      const samePackage = (typesByPackage.get(file.packageName) ?? []).find((type) => type.name === simpleName)
      if (samePackage !== undefined) {
        /*
         * A single-type import of another `Helper` would make the same-package
         * one unreachable, but that is a compile error, so nothing is chosen here
         * that the compiler would have chosen differently.
         */
        return { sort: 'same-package', fqn: samePackage.fqn, type: samePackage, rivals }
      }
    }
    for (const entry of file.imports) {
      if (entry.sort !== 'wildcard') continue
      const known = types.get(`${entry.fqn}.${simpleName}`)
      if (known !== undefined) return { sort: 'wildcard', fqn: known.fqn, type: known, rivals }
    }
    return { sort: 'unknown', rivals }
  }

  const typeAt = (relative: string, written: string): TypeSymbol | undefined => {
    if (written.includes('.')) {
      const direct = types.get(written)
      if (direct !== undefined) return direct
      const bySuffix = [...types.values()].filter((type) => written.endsWith(`.${type.fqn}`))
      return bySuffix.length === 1 ? bySuffix[0] : undefined
    }
    return resolve(relative, written).type
  }

  const members = (name: string): Array<{ owner: TypeSymbol; member: MemberSymbol }> => {
    const found: Array<{ owner: TypeSymbol; member: MemberSymbol }> = []
    for (const type of types.values()) {
      for (const member of type.members) {
        if (member.name === name) found.push({ owner: type, member })
      }
    }
    return found
  }

  return {
    files,
    types,
    bySimpleName,
    packages: () => [...packages].sort(),
    file: (relative) => files.get(relative),
    resolve,
    typeAt,
    members,
  }
}
