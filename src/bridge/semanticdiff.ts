/**
 * `semantic-diff` — "did the logic change, or only how it is written?"
 *
 * A textual diff answers the wrong question. Reformatting a method, extracting a
 * local, or renaming a variable produces a large hunk with identical behaviour;
 * flipping one comparison produces a one-character hunk that breaks the mod. This
 * mode compares **shapes**, in three passes over the same pair of bodies:
 *
 *   structural — keywords and operators only (if/for/return/==/+ …): control flow
 *   literals   — string and number constants: the values the logic is tuned with
 *   names      — identifiers: what the author calls things
 *
 * Same structure and same literals with different names is a rewrite. Different
 * structure is a logic change, however small the text diff looked.
 */

import { join, resolve } from 'node:path'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { normalizeSlashes, readTextFileSafe } from '../forward/util.js'
import { walkFiles } from '../toolkit/javasource.js'
import type { BridgeToolArgs } from './schema.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

export type Verdict = 'identical' | 'rewrite' | 'modified' | 'logic-changed'

export interface MethodShape {
  key: string
  name: string
  signature: string
  structural: string[]
  literals: string[]
  names: string[]
  tokens: string[]
}

const JAVA_KEYWORDS = new Set([
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'return', 'break', 'continue', 'throw', 'try', 'catch', 'finally',
  'new', 'instanceof', 'synchronized', 'assert', 'yield', 'super', 'this', 'null', 'true', 'false',
])
const MODIFIERS = /^(?:public|protected|private|static|final|abstract|synchronized|native|transient|volatile)$/

const METHOD_DECL = /^[ \t]*(?:@\w+(?:\([^)]*\))?[ \t]*)*(?:(?:public|protected|private|static|final|synchronized|native|abstract|default)[ \t]+)*(?:<[^>]+>[ \t]+)?([\w$.<>\[\], ?]+?)[ \t]+([A-Za-z_$][\w$]*)[ \t]*\(([^)]*)\)[ \t]*(?:throws [\w.,\s]+)?\{/gm

function sliceBody(text: string, openBrace: number): string {
  let depth = 0
  for (let index = openBrace; index < text.length; index += 1) {
    const character = text[index]
    if (character === '{') depth += 1
    else if (character === '}') {
      depth -= 1
      if (depth === 0) return text.slice(openBrace + 1, index)
    }
  }
  return text.slice(openBrace + 1)
}

/** Token stream that keeps comments and formatting out of the comparison. */
export function tokenize(body: string): string[] {
  const withoutComments = body.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
  const tokens: string[] = []
  const pattern = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_$][\w$]*|\d+\.?\d*[fFdDlL]?|==|!=|<=|>=|&&|\|\||\+\+|--|[-+*/%<>=!?:;,.(){}\[\]&|^~]/g
  for (const match of withoutComments.matchAll(pattern)) tokens.push(match[0])
  return tokens
}

export function shapeOf(name: string, signature: string, body: string): MethodShape {
  const tokens = tokenize(body)
  const structural: string[] = []
  const literals: string[] = []
  const identifiers: string[] = []
  for (const token of tokens) {
    if (token.startsWith('"') || token.startsWith("'")) literals.push(token)
    else if (/^\d/.test(token)) literals.push(token)
    else if (/^[A-Za-z_$]/.test(token)) {
      if (JAVA_KEYWORDS.has(token) || MODIFIERS.test(token)) structural.push(token)
      else identifiers.push(token)
    } else structural.push(token)
  }
  return { key: `${name}(${signature})`, name, signature, structural, literals, names: identifiers, tokens }
}

function jaccard(left: string[], right: string[]): number {
  if (left.length === 0 && right.length === 0) return 1
  const counts = new Map<string, number>()
  for (const token of left) counts.set(token, (counts.get(token) ?? 0) + 1)
  let shared = 0
  for (const token of right) {
    const remaining = counts.get(token) ?? 0
    if (remaining > 0) {
      shared += 1
      counts.set(token, remaining - 1)
    }
  }
  return (2 * shared) / (left.length + right.length || 1)
}

export interface MethodChange {
  file: string
  className: string
  method: string
  verdict: Verdict
  structuralSimilarity: number
  literalSimilarity: number
  nameSimilarity: number
}

/** Classify one pair of method shapes. Exported for direct testing. */
export function classify(older: MethodShape, newer: MethodShape): MethodChange['verdict'] {
  if (older.tokens.join(' ') === newer.tokens.join(' ')) return 'identical'
  const structural = jaccard(older.structural, newer.structural)
  const literals = jaccard(older.literals, newer.literals)
  const names = jaccard(older.names, newer.names)
  if (structural >= 0.95 && literals >= 0.95) return 'rewrite'
  if (structural >= 0.9 && literals >= 0.8 && names >= 0.6) return 'rewrite'
  if (structural >= 0.7) return 'modified'
  return 'logic-changed'
}

export interface FileShape {
  file: string
  className: string
  methods: MethodShape[]
}

export function fileShape(relative: string, text: string): FileShape {
  const className = relative.split('/').pop()?.replace(/\.java$/, '') ?? relative
  const methods: MethodShape[] = []
  for (const match of text.matchAll(METHOD_DECL)) {
    const name = match[2] ?? ''
    if (name === '' || JAVA_KEYWORDS.has(name)) continue
    const params = (match[3] ?? '').replace(/\b(?:final)\s+/g, '').replace(/\s+/g, ' ')
    const signature = params
      .split(',')
      .map((param) => param.trim().split(/\s+/).slice(0, -1).join(' '))
      .filter((type) => type !== '')
      .join(',')
    const open = (match.index ?? 0) + match[0].length - 1
    methods.push(shapeOf(name, signature, sliceBody(text, open)))
  }
  return { file: relative, className, methods }
}

async function collectTree(root: string, maxFiles: number, signal?: AbortSignal): Promise<FileShape[]> {
  const files = (await walkFiles(root, (relative) => relative.endsWith('.java'), { maxFiles, signal })).map(normalizeSlashes)
  const shapes: FileShape[] = []
  for (const relative of files) {
    if (signal?.aborted === true) break
    const text = await readTextFileSafe(join(root, relative))
    if (text === null) continue
    const shape = fileShape(relative, text)
    if (shape.methods.length > 0) shapes.push(shape)
  }
  return shapes
}

function compatibilityOf(changes: MethodChange[]): 'compatible' | 'review' | 'breaking' {
  if (changes.some((change) => change.verdict === 'logic-changed')) return 'breaking'
  if (changes.some((change) => change.verdict === 'modified')) return 'review'
  return 'compatible'
}

export async function runSemanticDiff(args: BridgeToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const report = makeReport('semantic-diff', args.sourceDir ?? args.root, '', COPYRIGHT_NOTICE)
  if (args.sourceDir === undefined) {
    report.findings.push(finding('error', 'SEMDIFF_NO_BASELINE', 'sourceDir is required: it is the older tree to compare against', {
      suggestion: 'Pass the previous version as sourceDir and the current one as libraryDir (or root).',
    }))
    report.summary = 'no baseline'
    report.data = { older: null, newer: null, compatibility: 'compatible', counts: {}, changes: [], tables: [] }
    return finishReport(report)
  }
  const older = resolve(args.cwd, args.sourceDir)
  const newer = resolve(args.cwd, args.libraryDir ?? args.root)
  const olderShapes = await collectTree(older, args.maxFiles, signal)
  const newerShapes = await collectTree(newer, args.maxFiles, signal)
  if (olderShapes.length === 0 || newerShapes.length === 0) {
    report.findings.push(finding('error', 'SEMDIFF_NO_SOURCES', olderShapes.length === 0 ? 'the baseline tree has no Java methods' : 'the newer tree has no Java methods', {
      suggestion: 'Both sides must be source trees — decompile the two jars first.',
    }))
    report.summary = 'one side has no sources'
    report.data = { older, newer, compatibility: 'compatible', counts: {}, changes: [], tables: [] }
    return finishReport(report)
  }

  const olderIndex = new Map<string, MethodShape>()
  for (const shape of olderShapes) for (const method of shape.methods) olderIndex.set(`${shape.className}#${method.key}`, method)
  const seen = new Set<string>()
  const changes: MethodChange[] = []
  let added = 0
  let removed = 0
  let identical = 0

  for (const shape of newerShapes) {
    if (signal?.aborted === true) break
    for (const method of shape.methods) {
      const key = `${shape.className}#${method.key}`
      seen.add(key)
      const before = olderIndex.get(key)
      if (before === undefined) {
        added += 1
        continue
      }
      const verdict = classify(before, method)
      if (verdict === 'identical') {
        identical += 1
        continue
      }
      changes.push({
        file: shape.file,
        className: shape.className,
        method: method.name,
        verdict,
        structuralSimilarity: Number(jaccard(before.structural, method.structural).toFixed(2)),
        literalSimilarity: Number(jaccard(before.literals, method.literals).toFixed(2)),
        nameSimilarity: Number(jaccard(before.names, method.names).toFixed(2)),
      })
    }
  }
  for (const shape of olderShapes) {
    for (const method of shape.methods) {
      if (seen.has(`${shape.className}#${method.key}`)) continue
      removed += 1
      changes.push({ file: shape.file, className: shape.className, method: method.name, verdict: 'logic-changed', structuralSimilarity: 0, literalSimilarity: 0, nameSimilarity: 0 })
    }
  }

  const counts = {
    identical,
    rewrite: changes.filter((change) => change.verdict === 'rewrite').length,
    modified: changes.filter((change) => change.verdict === 'modified').length,
    changed: changes.filter((change) => change.verdict === 'logic-changed').length,
    added,
    removed,
  }
  const compatibility = compatibilityOf(changes)

  for (const change of changes.slice(0, 24)) {
    if (change.verdict === 'rewrite') {
      report.findings.push(finding('info', 'SEMDIFF_REWRITE_ONLY', `rewritten, same shape: ${change.className}.${change.method}`, {
        file: change.file,
        suggestion: `structural ${change.structuralSimilarity}, literals ${change.literalSimilarity}: the text diff is noise, read it as unchanged logic.`,
      }))
    } else if (change.verdict === 'modified') {
      report.findings.push(finding('warning', 'SEMDIFF_MODIFIED', `${change.className}.${change.method} changed shape (structural ${change.structuralSimilarity})`, {
        file: change.file,
        suggestion: 'Compare the branches by hand: a shared structural skeleton with a different literal is the classic "tuned constant" change.',
      }))
    } else {
      report.findings.push(finding('warning', 'SEMDIFF_LOGIC_CHANGED', `logic changed: ${change.className}.${change.method}`, {
        file: change.file,
        suggestion: 'Treat as a behaviour change: keep the old test, run it against the new body.',
      }))
    }
  }
  if (changes.length === 0) {
    report.findings.push(finding('info', 'SEMDIFF_IDENTICAL', `every shared method has the same shape across ${olderShapes.length} vs ${newerShapes.length} file(s)`, {
      suggestion: 'Formatting-only releases land here: the text diff is large, the logic is not.',
    }))
  }

  report.summary = `${changes.length} change(s): ${counts.rewrite} rewrite, ${counts.modified} modified, ${counts.changed} logic, ${added} added, ${removed} removed — ${compatibility}`
  report.data = {
    older,
    newer,
    compatibility,
    counts,
    changes: changes.slice(0, 40).map((change) => ({ class: change.className, method: change.method, verdict: change.verdict, structural: change.structuralSimilarity, literals: change.literalSimilarity, names: change.nameSimilarity, file: change.file })),
    tables: [
      { title: 'Changes', headers: ['method', 'verdict', 'structural', 'literals'], rows: changes.slice(0, 12).map((change) => [`${change.className}.${change.method}`, change.verdict, String(change.structuralSimilarity), String(change.literalSimilarity)]) },
      { title: 'Counts', headers: ['verdict', 'count'], rows: [['identical', String(counts.identical)], ['rewrite', String(counts.rewrite)], ['modified', String(counts.modified)], ['logic-changed', String(counts.changed)], ['added', String(counts.added)], ['removed', String(counts.removed)]] },
    ],
  }
  report.nextSteps.push('Read the rewrite rows last: they are the ones whose text diff lies.')
  report.nextSteps.push('For every logic-changed row, run the old behaviour test against the new body before shipping.')
  report.nextSteps.push('Signature changes do not appear here: run the `version-diff` mode for the API surface.')
  return finishReport(report)
}