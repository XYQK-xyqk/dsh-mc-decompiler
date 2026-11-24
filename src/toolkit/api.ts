/**
 * Public API extractor for decompiled sources.
 *
 * Use it only on sources you are authorised to study (your own mod, or one
 * whose licence permits it). The tool refuses to run without that confirmation;
 * the confirmation is enforced by the caller (toolkit schema), not here.
 *
 * Output is Markdown plus a structured list, so it can feed a wiki page or be
 * diffed against a later version.
 */

import path from 'node:path'

import { javaClassName, parseJava, readTextFile, walkFiles } from './javasource.js'
import type { Finding } from './types.js'

export interface ApiMember {
  signature: string
  kind: 'method' | 'field'
  modifiers: string
  javadoc?: string
  line: number
}

export interface ApiType {
  packageName: string
  name: string
  kind: 'class' | 'interface' | 'enum' | 'record' | 'annotation'
  modifiers: string
  javadoc?: string
  supertypes: string[]
  members: ApiMember[]
  file: string
}

export interface ApiExtractionResult {
  types: ApiType[]
  markdown: string
  findings: Finding[]
  warnings: string[]
  filesScanned: number
}

export interface ApiExtractionOptions {
  root: string
  /** Only keep types whose package equals or starts with one of these. */
  packageFilter?: string[]
  /** Include protected members too (public is the default). */
  includeProtected?: boolean
  maxFiles?: number
  signal?: AbortSignal
}

const MEMBER_LINE = /^\s*(public|protected)\s+(?:(?:static|final|abstract|native|synchronized|default|transient|volatile|strictfp)\s+)*([\w$.<>[\],?\s]+?)\s+([A-Za-z_$][\w$]*)\s*(\([^;]*\))?\s*(?:\{|;)/

/** Collect the Javadoc block immediately above a line, if any. */
function javadocAbove(lines: string[], index: number): string | undefined {
  let cursor = index - 1
  while (cursor >= 0 && (lines[cursor] as string).trim() === '') cursor -= 1
  if (cursor < 0) return undefined
  const last = (lines[cursor] as string).trim()
  if (!last.endsWith('*/')) return undefined
  let start = cursor
  while (start >= 0 && !(lines[start] as string).trim().startsWith('/**')) start -= 1
  if (start < 0) return undefined
  return lines
    .slice(start, cursor + 1)
    .join('\n')
    .replace(/^\s*\/\*\*/, '')
    .replace(/\*\/\s*$/, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\*\s?/, '').trimEnd())
    .join('\n')
    .trim()
}

/** Extract the public surface of every class under `root`. */
export async function extractApi(options: ApiExtractionOptions): Promise<ApiExtractionResult> {
  const files = await walkFiles(options.root, (relative) => relative.endsWith('.java'), { maxFiles: options.maxFiles, signal: options.signal })
  const types: ApiType[] = []
  const findings: Finding[] = []
  const warnings: string[] = []

  for (const relative of files) {
    const text = await readTextFile(path.join(options.root, relative))
    if (text === undefined) continue
    const parsed = parseJava(relative, text)
    if (options.packageFilter !== undefined && options.packageFilter.length > 0) {
      const keep = options.packageFilter.some((pkg) => parsed.packageName === pkg || parsed.packageName.startsWith(`${pkg}.`))
      if (!keep) continue
    }
    const declared = parsed.types.find((type) => /public/.test(type.modifiers))
    if (declared === undefined) continue

    const lines = text.split(/\r?\n/)
    const members: ApiMember[] = []
    const supertypes: string[] = []
    const typeLine = lines[declared.line - 1] ?? ''
    const extendsMatch = /\bextends\s+([A-Za-z0-9_$.,\s<>]+)/.exec(typeLine)
    if (extendsMatch?.[1] !== undefined) {
      supertypes.push(...extendsMatch[1].split(',').map((entry) => entry.trim()).filter((entry) => entry !== ''))
    }
    const implementsMatch = /\bimplements\s+([A-Za-z0-9_$.,\s<>]+)/.exec(typeLine)
    if (implementsMatch?.[1] !== undefined) {
      supertypes.push(...implementsMatch[1].split(',').map((entry) => entry.trim()).filter((entry) => entry !== ''))
    }

    for (let index = declared.line; index < lines.length; index += 1) {
      const line = lines[index] as string
      if (/^\s*}\s*$/.test(line)) break
      MEMBER_LINE.lastIndex = 0
      const match = MEMBER_LINE.exec(line)
      if (match === null) continue
      const visibility = match[1] ?? 'public'
      if (visibility === 'protected' && options.includeProtected !== true) continue
      const name = match[3] ?? ''
      const params = match[4]
      const signature = params !== undefined
        ? `${name}${params.replace(/\s+/g, ' ')}`
        : `${name} ${(match[2] ?? '').trim()}`
      members.push({
        signature,
        kind: params !== undefined ? 'method' : 'field',
        modifiers: visibility,
        javadoc: javadocAbove(lines, index),
        line: index + 1,
      })
    }

    types.push({
      packageName: parsed.packageName,
      name: declared.name,
      kind: declared.kind,
      modifiers: declared.modifiers,
      javadoc: javadocAbove(lines, declared.line - 1),
      supertypes,
      members,
      file: relative,
    })
  }

  types.sort((left, right) => javaClassName(left.file).localeCompare(javaClassName(right.file)))

  if (types.length === 0) {
    findings.push({
      severity: 'warning',
      code: 'API_EMPTY',
      message: 'No public types were found in the scanned sources.',
      suggestion: 'Point root at a decompiled `src/main/java` tree, or relax packageFilter.',
    })
  } else {
    findings.push({
      severity: 'info',
      code: 'API_EXTRACTED',
      message: `Extracted ${types.length} public type(s) with ${types.reduce((sum, type) => sum + type.members.length, 0)} member(s).`,
      suggestion: 'Review the Markdown before publishing: decompiled Javadoc may be absent or misleading.',
    })
    warnings.push('Decompiled sources lose annotations, generics in some places and all comments unless the decompiler kept them.')
  }

  return { types, markdown: renderApiMarkdown(types, path.basename(options.root)), findings, warnings, filesScanned: files.length }
}

/** Markdown API reference. */
export function renderApiMarkdown(types: ApiType[], title = 'API'): string {
  const lines: string[] = []
  lines.push(`# ${title} — public API`)
  lines.push('')
  lines.push(`${types.length} type(s). Generated from source; verify against the mod's licence before publishing.`)
  lines.push('')
  const byPackage = new Map<string, ApiType[]>()
  for (const type of types) {
    const bucket = byPackage.get(type.packageName) ?? []
    bucket.push(type)
    byPackage.set(type.packageName, bucket)
  }
  for (const [packageName, packageTypes] of [...byPackage.entries()].sort()) {
    lines.push(`## ${packageName === '' ? '(default package)' : packageName}`)
    lines.push('')
    for (const type of packageTypes) {
      lines.push(`### ${type.kind} \`${type.name}\`${type.supertypes.length > 0 ? ` — ${type.supertypes.join(', ')}` : ''}`)
      lines.push('')
      if (type.javadoc !== undefined && type.javadoc !== '') {
        lines.push(type.javadoc)
        lines.push('')
      }
      if (type.members.length === 0) {
        lines.push('_No public or protected members._')
      } else {
        for (const member of type.members) {
          lines.push(`- \`${member.signature}\``)
        }
      }
      lines.push('')
    }
  }
  return `${lines.join('\n')}\n`
}
