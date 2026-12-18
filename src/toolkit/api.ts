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

import { javaClassName, readTextFile, walkFiles } from './javasource.js'
import { extractApi as extractApiSurface } from '../forward/engineering/apisurface.js'
import type { ProjectSource } from '../forward/engineering/shared.js'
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

/** The file's package declaration, with comments removed first. */
function packageNameOf(text: string): string {
  const withoutComments = text.replace(/\/\*[\s\S]*?\*\//g, '')
  const match = /^\s*package\s+([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*;/m.exec(withoutComments)
  return match?.[1]?.replace(/\s+/g, '') ?? ''
}

/** Extract the public surface of every class under `root`. */
export async function extractApi(options: ApiExtractionOptions): Promise<ApiExtractionResult> {
  const files = await walkFiles(options.root, (relative) => relative.endsWith('.java'), { maxFiles: options.maxFiles, signal: options.signal })
  const types: ApiType[] = []
  const findings: Finding[] = []
  const warnings: string[] = []
  // v4.1 convergence: toolkit.api narrows to the forward engineering API
  // surface extractor; this module only renders its type list as API.md.
  const sources: ProjectSource[] = []
  const linesByFile = new Map<string, string[]>()
  const packageByFile = new Map<string, string>()
  for (const relative of files) {
    const text = await readTextFile(path.join(options.root, relative))
    if (text === undefined) continue
    sources.push({ relative, absolute: path.join(options.root, relative), text, language: 'java' })
    linesByFile.set(relative, text.split(/\r?\n/))
    packageByFile.set(relative, packageNameOf(text))
  }
  for (const surfaceType of extractApiSurface(sources)) {
    if (surfaceType.visibility !== 'public') continue
    // `fqn` includes enclosing types (`pkg.Outer.Inner`), so the package comes
    // from the source's package declaration rather than the last fqn segment.
    const packageName = packageByFile.get(surfaceType.relative) ?? ''
    if (options.packageFilter !== undefined && options.packageFilter.length > 0) {
      const keep = options.packageFilter.some((pkg) => packageName === pkg || packageName.startsWith(`${pkg}.`))
      if (!keep) continue
    }
    const lines = linesByFile.get(surfaceType.relative) ?? []
    const members: ApiMember[] = surfaceType.members
      .filter((member) => member.visibility === 'public' || (options.includeProtected === true && member.visibility === 'protected'))
      .map((member) => {
        // apisurface records member.line one past the declaration for Java, so
        // step back to the declaration line the toolkit API has always exposed.
        const line = member.line - 1
        return {
          signature: member.kind === 'method' ? `${member.name}(${member.params.join(', ')})` : `${member.name} ${member.type}`,
          kind: member.kind,
          modifiers: member.visibility,
          javadoc: javadocAbove(lines, line - 1),
          line,
        }
      })
    types.push({
      packageName,
      name: surfaceType.name,
      kind: surfaceType.kind === 'typealias' ? 'class' : surfaceType.kind,
      modifiers: [surfaceType.visibility, ...surfaceType.modifiers].filter((part, index, all) => part !== '' && all.indexOf(part) === index).join(' '),
      javadoc: javadocAbove(lines, surfaceType.line - 1),
      supertypes: [...surfaceType.supertypes],
      members,
      file: surfaceType.relative,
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
