/**
 * Small, dependency-free helpers shared by the toolkit modes.
 *
 * These deliberately do NOT parse Java properly: the toolkit only needs
 * "good enough" structure (package, imports, types, members, register calls)
 * and must never fail hard on a file it cannot understand.
 */

import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { maskSourceLines } from './mask.js'
import type { Severity } from './types.js'

const SKIP_DIRS = new Set(['.git', '.gradle', 'build', 'out', 'node_modules', '.idea', 'run', 'logs'])

/** Walk a directory, returning repository-relative POSIX paths of matching files. */
export async function walkFiles(
  root: string,
  predicate: (relative: string) => boolean,
  options: { maxFiles?: number; signal?: AbortSignal } = {},
): Promise<string[]> {
  const maxFiles = options.maxFiles ?? 20_000
  const found: string[] = []
  const stack: string[] = ['']
  while (stack.length > 0) {
    if (options.signal?.aborted === true) break
    const relativeDir = stack.pop() as string
    const absolute = path.join(root, relativeDir)
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      entries = await readdir(absolute, { withFileTypes: true }) as unknown as Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    } catch {
      continue
    }
    for (const entry of entries) {
      const relative = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        stack.push(relative)
        continue
      }
      if (!entry.isFile()) continue
      if (!predicate(relative)) continue
      found.push(relative)
      if (found.length >= maxFiles) {
        stack.length = 0
        break
      }
    }
  }
  found.sort()
  return found
}

/** Read a UTF-8 text file, returning undefined instead of throwing. */
export async function readTextFile(filePath: string): Promise<string | undefined> {
  try {
    return await readFile(filePath, 'utf8')
  } catch {
    return undefined
  }
}

/** `a/b/C.java` -> `a.b.C` (no `.java`). */
export function javaClassName(relative: string): string {
  return relative.replace(/\.java$/i, '').split('/').join('.')
}

export interface ParsedJava {
  /** Repository-relative POSIX path. */
  relative: string
  /** Text as read. */
  text: string
  /** `package a.b.c;` or ''. */
  packageName: string
  /** Top-level type declarations found in the file. */
  types: Array<{ name: string; kind: 'class' | 'interface' | 'enum' | 'record' | 'annotation'; line: number; modifiers: string }>
  /** Import lines, without the `import` keyword and semicolon. */
  imports: Array<{ path: string; isStatic: boolean; line: number }>
  /** 1-based line numbers that open (`{`) minus close (`}`), ignoring strings/comments. */
  braceBalance: number
}

const TYPE_DECL = /^\s*((?:(?:public|protected|private|final|abstract|static|sealed|non-sealed|strictfp)\s+)*)(class|interface|enum|record|@interface)\s+([A-Za-z_$][\w$]*)/

/** Cheap Java outline: package, imports, top-level types, brace balance. */
export function parseJava(relative: string, text: string): ParsedJava {
  const lines = text.split(/\r?\n/)
  let packageName = ''
  const types: ParsedJava['types'] = []
  const imports: ParsedJava['imports'] = []
  const masked = maskSourceLines(text)
  let depth = 0
  let sawType = false

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index] as string
    const line = masked[index] ?? ''

    const packageMatch = /^\s*package\s+([\w.]+)\s*;/.exec(line)
    if (packageMatch?.[1] !== undefined) packageName = packageMatch[1]

    const importMatch = /^\s*import\s+(static\s+)?([\w.*]+)\s*;/.exec(line)
    if (importMatch?.[2] !== undefined) {
      imports.push({ path: importMatch[2], isStatic: importMatch[1] !== undefined, line: index + 1 })
    }

    const typeMatch = TYPE_DECL.exec(rawLine)
    if (typeMatch !== null && typeMatch[3] !== undefined) {
      const keyword = typeMatch[2] ?? 'class'
      const kind: ParsedJava['types'][number]['kind'] =
        keyword === 'class' ? 'class' : keyword === 'interface' ? 'interface' : keyword === 'enum' ? 'enum' : keyword === 'record' ? 'record' : 'annotation'
      // Only top-level types are interesting for file/class-name checks; a nested
      // type is still recorded but flagged by depth in callers that care.
      if (!sawType || depth === 0) {
        types.push({ name: typeMatch[3], kind, line: index + 1, modifiers: (typeMatch[1] ?? '').trim() })
        sawType = true
      }
    }

    depth += countBraces(line)
  }

  return { relative, text, packageName, types, imports, braceBalance: depth }
}

/**
 * Replace string literals and comments with spaces so brace counting is safe —
 * one line at a time.
 *
 * Kept for callers that only have a line, but nothing in this repository uses it
 * any more: a literal that spans a line (a Kotlin raw string, a Java text block)
 * cannot be read one line at a time at all, and the caller has to guess the
 * comment state between calls. Use `maskSourceLines` from `mask.js` instead,
 * which reads the file once and keeps the length of every line.
 */
export function stripStringsAndComments(line: string, state: { inBlockComment: boolean } = { inBlockComment: false }): string {
  let output = ''
  let index = 0
  let inBlock = state.inBlockComment
  while (index < line.length) {
    const rest = line.slice(index)
    if (inBlock) {
      const end = rest.indexOf('*/')
      if (end < 0) return output + ' '.repeat(rest.length)
      output += ' '.repeat(end + 2)
      index += end + 2
      inBlock = false
      continue
    }
    if (rest.startsWith('//')) return output + ' '.repeat(rest.length)
    if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/', 2)
      if (end < 0) {
        inBlock = true
        return output + ' '.repeat(rest.length)
      }
      output += ' '.repeat(end + 2)
      index += end + 2
      continue
    }
    const char = rest[0] as string
    if (char === '"' || char === "'") {
      const end = findClosingQuote(rest)
      output += ' '.repeat(end)
      index += end
      continue
    }
    output += char
    index += 1
  }
  return output
}

function findClosingQuote(text: string): number {
  const quote = text[0]
  let index = 1
  while (index < text.length) {
    if (text[index] === '\\') {
      index += 2
      continue
    }
    if (text[index] === quote) return index + 1
    index += 1
  }
  return text.length
}

function countBraces(line: string): number {
  let depth = 0
  for (const char of line) {
    if (char === '{') depth += 1
    else if (char === '}') depth -= 1
  }
  return depth
}

/** Every `register("id"` / `register(NAME, "id"` style call, with the literal. */
export interface RegisterCall {
  id: string
  line: number
  /** The text before the literal, useful for guessing the registry. */
  context: string
  /** `BLOCKS.register(...)` → "BLOCKS"; undefined for a static import call. */
  receiver?: string
}

const REGISTER_CALL = /(?:([A-Za-z_$][\w$]*)\s*\.\s*)?\bregister\s*\(\s*(?:[A-Za-z_$][\w$.]*\s*,\s*)?["']([a-z0-9_./-]+)["']/g

export function findRegisterCalls(text: string): RegisterCall[] {
  const calls: RegisterCall[] = []
  const lines = text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string
    REGISTER_CALL.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = REGISTER_CALL.exec(line)) !== null) {
      const receiver = match[1]
      const id = match[2]
      if (id === undefined) continue
      calls.push({
        id,
        line: index + 1,
        context: line.trim().slice(0, 160),
        ...(receiver === undefined ? {} : { receiver }),
      })
    }
  }
  return calls
}

/** Collect `DeferredRegister.create(...)` variable names -> registry kind. */
export function findRegistryFields(text: string): Array<{ field: string; kind: string }> {
  const result: Array<{ field: string; kind: string }> = []
  const pattern = /(?:DeferredRegister(?:<[^>]+>)?|RegistryObject|DeferredHolder)[^\n=]*\b([A-Z][A-Z0-9_]*)\s*=\s*([^;]+);?/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const field = match[1]
    const initializer = match[2] ?? ''
    if (field === undefined) continue
    if (!/DeferredRegister/.test(initializer)) continue
    const kindMatch = /DeferredRegister(?:\.create|\s*<[^>]*>\s*=\s*DeferredRegister\.create)/.exec(initializer)
    const kind = kindMatch === null ? guessRegistryKind(initializer) : guessRegistryKind(initializer)
    result.push({ field, kind })
  }
  return result
}

function guessRegistryKind(initializer: string): string {
  const match = /DeferredRegister\.create\w*\(\s*(?:[A-Za-z_$][\w$.]*\s*,\s*)?([A-Z][A-Za-z0-9_]+)/.exec(initializer)
  const raw = match?.[1] ?? 'Registries'
  return raw
    .replace(/^Registries\./, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
}

/** Write `text` to `absolute`, creating parents. Returns what happened. */
export async function writeTextFile(
  absolute: string,
  text: string,
  options: { overwrite: boolean },
): Promise<{ action: 'created' | 'updated' | 'unchanged' | 'skipped'; bytes: number }> {
  const bytes = Buffer.byteLength(text, 'utf8')
  const existing = await readTextFile(absolute)
  if (existing !== undefined) {
    if (existing === text) return { action: 'unchanged', bytes }
    if (!options.overwrite) return { action: 'skipped', bytes }
  }
  await mkdir(path.dirname(absolute), { recursive: true })
  await writeFile(absolute, text, 'utf8')
  return { action: existing === undefined ? 'created' : 'updated', bytes }
}

/** True when the path exists and is a directory. */
export async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

/** Keep findings stable and readable in reports. */
export function sortFindings<T extends { severity: Severity; file?: string; line?: number }>(findings: T[]): T[] {
  const rank: Record<Severity, number> = { error: 0, warning: 1, info: 2 }
  return [...findings].sort((left, right) => {
    const bySeverity = rank[left.severity] - rank[right.severity]
    if (bySeverity !== 0) return bySeverity
    const leftFile = left.file ?? ''
    const rightFile = right.file ?? ''
    if (leftFile !== rightFile) return leftFile < rightFile ? -1 : 1
    return (left.line ?? 0) - (right.line ?? 0)
  })
}

export function countBySeverity(findings: Array<{ severity: Severity }>): { errors: number; warnings: number; infos: number } {
  let errors = 0
  let warnings = 0
  let infos = 0
  for (const finding of findings) {
    if (finding.severity === 'error') errors += 1
    else if (finding.severity === 'warning') warnings += 1
    else infos += 1
  }
  return { errors, warnings, infos }
}
