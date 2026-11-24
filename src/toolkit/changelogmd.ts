/**
 * Markdown changelog from two source trees.
 *
 * Compares `.java` (and optionally resource) files by content hash, then asks
 * the existing line diff for the added/removed counts. The output is a
 * Keep-a-Changelog-ish document: Added / Changed / Removed, each entry naming
 * the file and its churn.
 */

import { createHash } from 'node:crypto'
import path from 'node:path'

import { readTextFile, walkFiles } from './javasource.js'
import type { Finding } from './types.js'

export interface ChangelogOptions {
  left: string
  right: string
  title?: string
  version?: string
  /** Include non-Java resources (assets, data, lang) in the comparison. */
  includeResources?: boolean
  maxFiles?: number
  signal?: AbortSignal
}

export interface ChangelogEntry {
  path: string
  status: 'added' | 'removed' | 'changed'
  addedLines: number
  removedLines: number
}

export interface ChangelogResult {
  entries: ChangelogEntry[]
  added: number
  removed: number
  changed: number
  unchanged: number
  markdown: string
  findings: Finding[]
  warnings: string[]
}

function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function isResource(relative: string): boolean {
  return /^(src\/main\/resources|assets|data)\//.test(relative) && /\.(json|lang|toml|mcmeta|accesswidener)$/i.test(relative)
}

/**
 * Multi-set line churn: how many lines only exist on one side.
 *
 * This is intentionally not an LCS: a changelog entry needs a magnitude, and a
 * multiset difference is stable, cheap and does not blow up on generated files.
 */
export function countChurn(leftText: string, rightText: string): { added: number; removed: number } {
  const left = leftText.split(/\r?\n/)
  const right = rightText.split(/\r?\n/)
  const counts = new Map<string, number>()
  for (const line of left) counts.set(line, (counts.get(line) ?? 0) + 1)
  let shared = 0
  for (const line of right) {
    const available = counts.get(line) ?? 0
    if (available > 0) {
      shared += 1
      counts.set(line, available - 1)
    }
  }
  return { added: Math.max(0, right.length - shared), removed: Math.max(0, left.length - shared) }
}

/** Compare two trees and render the changelog. */
export async function generateChangelog(options: ChangelogOptions): Promise<ChangelogResult> {
  const predicate = (relative: string): boolean => relative.endsWith('.java') || (options.includeResources === true && isResource(relative))
  const leftFiles = await walkFiles(options.left, predicate, { maxFiles: options.maxFiles, signal: options.signal })
  const rightFiles = await walkFiles(options.right, predicate, { maxFiles: options.maxFiles, signal: options.signal })

  const leftSet = new Set(leftFiles)
  const rightSet = new Set(rightFiles)
  const entries: ChangelogEntry[] = []
  let unchanged = 0

  for (const relative of leftFiles) {
    const leftText = await readTextFile(path.join(options.left, relative))
    if (leftText === undefined) continue
    if (!rightSet.has(relative)) {
      entries.push({ path: relative, status: 'removed', addedLines: 0, removedLines: leftText.split(/\r?\n/).length })
      continue
    }
    const rightText = await readTextFile(path.join(options.right, relative))
    if (rightText === undefined) continue
    if (hash(leftText) === hash(rightText)) {
      unchanged += 1
      continue
    }
    const churn = countChurn(leftText, rightText)
    entries.push({ path: relative, status: 'changed', addedLines: churn.added, removedLines: churn.removed })
  }

  for (const relative of rightFiles) {
    if (leftSet.has(relative)) continue
    const rightText = await readTextFile(path.join(options.right, relative))
    entries.push({ path: relative, status: 'added', addedLines: rightText === undefined ? 0 : rightText.split(/\r?\n/).length, removedLines: 0 })
  }

  entries.sort((a, b) => a.path.localeCompare(b.path))
  const added = entries.filter((entry) => entry.status === 'added').length
  const removed = entries.filter((entry) => entry.status === 'removed').length
  const changed = entries.filter((entry) => entry.status === 'changed').length

  const findings: Finding[] = []
  if (entries.length === 0) {
    findings.push({
      severity: 'warning',
      code: 'CHANGELOG_NO_DIFF',
      message: 'The two trees are identical for the compared file types.',
      suggestion: 'Pass a different `compareWith` directory, or set includeResources:true to compare assets too.',
    })
  }

  return {
    entries,
    added,
    removed,
    changed,
    unchanged,
    markdown: renderChangelog(entries, { title: options.title, version: options.version, unchanged }),
    findings,
    warnings: [
      'The changelog is file-level; it does not describe behaviour changes inside a rewritten method.',
      'Review the entries: a whole-file rewrite often means the formatting changed, not the logic.',
    ],
  }
}

/** Render entries as a Markdown changelog. */
export function renderChangelog(
  entries: ChangelogEntry[],
  meta: { title?: string; version?: string; unchanged?: number } = {},
): string {
  const title = meta.title ?? 'Changelog'
  const lines: string[] = []
  lines.push(`# ${title}${meta.version !== undefined ? ` ${meta.version}` : ''}`)
  lines.push('')
  lines.push(`_${entries.length} file change(s); ${meta.unchanged ?? 0} unchanged file(s) skipped._`)
  lines.push('')

  const section = (heading: string, status: ChangelogEntry['status']): void => {
    const bucket = entries.filter((entry) => entry.status === status)
    if (bucket.length === 0) return
    lines.push(`## ${heading}`)
    lines.push('')
    for (const entry of bucket) {
      const churn = entry.status === 'changed' ? ` (+${entry.addedLines}/-${entry.removedLines})` : entry.status === 'added' ? ` (+${entry.addedLines})` : ` (-${entry.removedLines})`
      lines.push(`- \`${entry.path}\`${churn}`)
    }
    lines.push('')
  }

  section('Added', 'added')
  section('Changed', 'changed')
  section('Removed', 'removed')
  if (entries.length === 0) lines.push('No changes.')
  return `${lines.join('\n')}\n`
}
