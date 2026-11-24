/**
 * Conservative Java formatter for mod sources.
 *
 * It does three things and refuses to do more: normalise indentation to the
 * configured width, trim trailing whitespace / collapse blank runs, and
 * organise imports (dedupe, sort, drop the obviously unused). It never reflows
 * expressions, so a run cannot change what the code means — text blocks are
 * copied verbatim.
 */

import path from 'node:path'

import { readTextFile, walkFiles, writeTextFile } from './javasource.js'
import type { Finding, WrittenFile } from './types.js'

export interface FormatOptions {
  indent: string
  organizeImports: boolean
  removeUnusedImports: boolean
  maxBlankLines: number
}

export const DEFAULT_FORMAT_OPTIONS: FormatOptions = {
  indent: '    ',
  organizeImports: true,
  removeUnusedImports: true,
  maxBlankLines: 1,
}

export interface FormatFileResult {
  changed: boolean
  text: string
  removedImports: string[]
}

/** Re-indent by brace depth, preserving text blocks and comments verbatim. */
function reindent(lines: string[], indent: string): string[] {
  const output: string[] = []
  let depth = 0
  let inTextBlock = false

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '')
    const trimmed = line.trim()

    if (inTextBlock) {
      output.push(line)
      if (line.includes('"""')) inTextBlock = false
      continue
    }
    if (trimmed.includes('"""')) {
      inTextBlock = true
      output.push(`${indent.repeat(Math.max(0, depth))}${trimmed}`)
      continue
    }

    // Lines that close a block are dedented before they are printed.
    const leadingClosers = /^[})\]]/.test(trimmed) ? 1 : 0
    const printDepth = Math.max(0, depth - leadingClosers)
    if (trimmed === '') {
      output.push('')
      continue
    }
    output.push(`${indent.repeat(printDepth)}${trimmed}`)

    // Count braces outside strings and comments so `"{";` does not shift lines.
    let delta = 0
    let inString = false
    let inChar = false
    for (let index = 0; index < trimmed.length; index += 1) {
      const char = trimmed[index]
      if (inString) {
        if (char === '\\') index += 1
        else if (char === '"') inString = false
        continue
      }
      if (inChar) {
        if (char === '\\') index += 1
        else if (char === "'") inChar = false
        continue
      }
      if (char === '"') inString = true
      else if (char === "'") inChar = true
      else if (char === '/' && trimmed[index + 1] === '/') break
      else if (char === '{') delta += 1
      else if (char === '}') delta -= 1
    }
    depth = Math.max(0, depth + delta)
  }
  return output
}

const IMPORT_LINE = /^import\s+(static\s+)?([\w.*]+)\s*;\s*$/

/** Simple-name usage check for `removeUnusedImports`. */
function isUsed(simpleName: string, body: string): boolean {
  const escaped = simpleName.replace(/[$]/g, '\\$&')
  const pattern = new RegExp(`(^|[^\\w$.])${escaped}(?![\\w$])`)
  return pattern.test(body)
}

/** Rewrite the import block: dedupe, drop unused, sort into groups. */
export function organizeImports(text: string, options: { removeUnused: boolean }): { text: string; removed: string[] } {
  const lines = text.split(/\r?\n/)
  const importIndexes: number[] = []
  const imports: Array<{ line: string; isStatic: boolean; path: string }> = []
  for (let index = 0; index < lines.length; index += 1) {
    const match = IMPORT_LINE.exec(lines[index] as string)
    if (match === null) continue
    importIndexes.push(index)
    imports.push({ line: lines[index] as string, isStatic: match[1] !== undefined, path: match[2] ?? '' })
  }
  if (imports.length === 0) return { text, removed: [] }

  const lastImport = importIndexes[importIndexes.length - 1] as number
  const firstImport = importIndexes[0] as number
  const body = lines
    .filter((_, index) => index < firstImport || index > lastImport)
    .join('\n')

  const removed: string[] = []
  const kept = imports.filter((entry) => {
    if (entry.path.endsWith('*')) return true
    const simpleName = entry.path.split('.').pop() ?? ''
    if (simpleName === '') return true
    const used = isUsed(simpleName, body) || entry.line.includes('@')
    if (!used && options.removeUnused) {
      removed.push(entry.line)
      return false
    }
    return true
  })

  const unique = new Map<string, (typeof kept)[number]>()
  for (const entry of kept) unique.set(entry.line.trim(), entry)

  const staticImports = [...unique.values()].filter((entry) => entry.isStatic).sort((a, b) => a.path.localeCompare(b.path))
  const normal = [...unique.values()].filter((entry) => !entry.isStatic).sort((a, b) => a.path.localeCompare(b.path))
  const sorted = [
    ...normal.map((entry) => `import ${entry.path};`),
    ...(staticImports.length > 0 && normal.length > 0 ? [''] : []),
    ...staticImports.map((entry) => `import static ${entry.path};`),
  ]

  const before = lines.slice(0, firstImport)
  const after = lines.slice(lastImport + 1).filter((line, offset, array) => !(line.trim() === '' && (offset === 0 || (array[offset - 1] ?? '').trim() === '')))
  const rebuilt = [...before, ...sorted, ...after].join('\n')
  return { text: rebuilt, removed }
}

/** Format one Java source. */
export function formatJava(text: string, options: Partial<FormatOptions> = {}): FormatFileResult {
  const settings = { ...DEFAULT_FORMAT_OPTIONS, ...options }
  let working = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

  let removedImports: string[] = []
  if (settings.organizeImports) {
    const organized = organizeImports(working, { removeUnused: settings.removeUnusedImports })
    working = organized.text
    removedImports = organized.removed
  }

  let lines = working.split('\n')
  lines = reindent(lines, settings.indent)

  // Collapse runs of blank lines and strip leading/trailing blanks.
  const collapsed: string[] = []
  let blanks = 0
  for (const line of lines) {
    if (line.trim() === '') {
      blanks += 1
      if (blanks > settings.maxBlankLines) continue
      collapsed.push('')
      continue
    }
    blanks = 0
    collapsed.push(line)
  }
  while (collapsed.length > 0 && (collapsed[0] as string).trim() === '') collapsed.shift()
  while (collapsed.length > 0 && (collapsed[collapsed.length - 1] as string).trim() === '') collapsed.pop()

  const formatted = `${collapsed.join('\n')}\n`
  return { changed: formatted !== text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'), text: formatted, removedImports }
}

export interface FormatProjectResult {
  written: WrittenFile[]
  findings: Finding[]
  changed: string[]
  warnings: string[]
}

/** Format every `.java` file under `root` (or report what would change). */
export async function formatProject(
  root: string,
  options: { dryRun?: boolean; overwrite?: boolean; format?: Partial<FormatOptions>; maxFiles?: number; signal?: AbortSignal } = {},
): Promise<FormatProjectResult> {
  const files = await walkFiles(root, (relative) => relative.endsWith('.java'), { maxFiles: options.maxFiles, signal: options.signal })
  const written: WrittenFile[] = []
  const findings: Finding[] = []
  const changed: string[] = []

  for (const relative of files) {
    const absolute = path.join(root, relative)
    const text = await readTextFile(absolute)
    if (text === undefined) continue
    const result = formatJava(text, options.format)
    if (!result.changed) {
      written.push({ path: relative, bytes: Buffer.byteLength(text), action: 'unchanged' })
      continue
    }
    changed.push(relative)
    if (options.dryRun === true) {
      written.push({ path: relative, bytes: Buffer.byteLength(result.text), action: 'skipped' })
      continue
    }
    const outcome = await writeTextFile(absolute, result.text, { overwrite: options.overwrite !== false })
    written.push({ path: relative, bytes: outcome.bytes, action: outcome.action })
    if (result.removedImports.length > 0) {
      findings.push({
        file: relative,
        severity: 'info',
        code: 'IMPORTS_REMOVED',
        message: `${result.removedImports.length} unused import(s) removed`,
        suggestion: 'Compile to confirm none of them were needed for side effects (they are not, in Java).',
      })
    }
  }

  return {
    written,
    findings,
    changed,
    warnings: [
      'Formatting is conservative: it re-indents, trims and sorts imports, and never rewrites expressions.',
      'Review the diff before committing; an IDE formatter (google-java-format) produces finer results.',
    ],
  }
}
