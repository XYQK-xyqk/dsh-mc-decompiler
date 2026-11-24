/**
 * Reference-style detection for the authoring module.
 *
 * When the user points `referenceDir` at an existing (usually decompiled) source
 * tree, the generator only copies *style* — indentation, header comment and
 * package prefix — never code. That keeps the "learn from your own project"
 * workflow without copying third-party logic.
 */

import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

export interface StyleProfile {
  /** `'\t'` or a run of spaces. */
  indent: string
  /** Leading comment block of the first file, if it looks like a licence header. */
  header?: string
  /** Package prefix seen most often, e.g. `com.example.mymod`. */
  packagePrefix?: string
  /** Files read to build the profile. */
  sampled: number
  /** Whether the sampled tree ends files with a newline. */
  finalNewline: boolean
}

const DEFAULT_STYLE: StyleProfile = { indent: '    ', sampled: 0, finalNewline: true }

export function defaultStyle(): StyleProfile {
  return { ...DEFAULT_STYLE }
}

async function listJavaFiles(root: string, limit: number): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string): Promise<void> => {
    if (out.length >= limit) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= limit) return
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'build' || entry.name === '.git' || entry.name === 'node_modules') continue
        await walk(full)
      } else if (entry.name.endsWith('.java')) {
        out.push(full)
      }
    }
  }
  await walk(root)
  return out
}

/** Tabs vs spaces: whichever indents more lines wins. */
function detectIndent(source: string): string | undefined {
  let tabs = 0
  let spaces = 0
  for (const line of source.split(/\r?\n/)) {
    if (line.startsWith('\t')) tabs += 1
    else if (line.startsWith('    ')) spaces += 1
  }
  if (tabs === 0 && spaces === 0) return undefined
  return tabs > spaces ? '\t' : '    '
}

/** Only treat the opening comment as a header when it mentions licence terms. */
function detectHeader(source: string): string | undefined {
  const match = /^\s*(\/\*[\s\S]*?\*\/|(?:\/\/[^\n]*\n){2,})/.exec(source)
  if (match === null) return undefined
  const block = match[1].trimEnd()
  if (!/(copyright|licen[cs]e|spdx|©)/i.test(block)) return undefined
  return block
}

export async function detectStyle(referenceDir: string, limit = 8): Promise<StyleProfile> {
  const files = await listJavaFiles(referenceDir, limit)
  if (files.length === 0) return defaultStyle()
  let indent: string | undefined
  let header: string | undefined
  let finalNewline = true
  const packages = new Map<string, number>()
  for (const file of files) {
    let source: string
    try {
      source = await readFile(file, 'utf8')
    } catch {
      continue
    }
    indent = indent ?? detectIndent(source)
    header = header ?? detectHeader(source)
    if (!source.endsWith('\n')) finalNewline = false
    const pkg = /^package\s+([\w.]+)\s*;/m.exec(source)?.[1]
    if (pkg !== undefined) packages.set(pkg, (packages.get(pkg) ?? 0) + 1)
  }
  const packagePrefix =
    packages.size === 0
      ? undefined
      : [...packages.entries()].sort((a, b) => b[1] - a[1])[0][0]
  return { indent: indent ?? DEFAULT_STYLE.indent, header, packagePrefix, sampled: files.length, finalNewline }
}

export function describeStyle(style: StyleProfile): string {
  const parts = [`${style.sampled} reference file(s)`]
  parts.push(style.indent === '\t' ? 'tabs' : `${style.indent.length} spaces`)
  if (style.header !== undefined) parts.push('licence header detected')
  if (style.packagePrefix !== undefined) parts.push(`package prefix ${style.packagePrefix}`)
  return parts.join(', ')
}

/** Convert 4-space templates to the detected indentation. */
export function applyIndent(code: string, indent: string): string {
  if (indent === '    ') return code
  return code
    .split('\n')
    .map((line) => {
      const match = /^( +)/.exec(line)
      if (match === null) return line
      const levels = Math.floor(match[1].length / 4)
      return `${indent.repeat(levels)}${line.slice(levels * 4)}`
    })
    .join('\n')
}
