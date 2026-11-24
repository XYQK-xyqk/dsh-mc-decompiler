/**
 * Source diff.
 *
 * Compares two decompiled trees line by line and reports added/removed/changed
 * files with per-file counts and context hunks. Useful to see how a mod changed
 * between versions, or how two implementations of the same feature diverged.
 *
 * The diff is deliberately bounded: huge files fall back to a
 * common-prefix/suffix trim instead of an O(n*m) LCS table, and a cap on file
 * count keeps a whole-tree comparison predictable.
 */

import path from 'node:path'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

import type { DiffFileEntry, SourceDiffReport } from '../types.js'
import { ensureDir } from '../util/fsx.js'

const MAX_LCS_CELLS = 1_000_000

export interface DiffOptions {
  maxFiles?: number
  maxLinesPerFile?: number
  contextLines?: number
  /** Optional path for a standalone HTML report. */
  htmlPath?: string
  signal?: AbortSignal
}

interface LoadedTree {
  files: Map<string, string>
  truncated: boolean
}

async function loadTree(root: string, maxFiles: number): Promise<LoadedTree> {
  const files = new Map<string, string>()
  let truncated = false
  const walk = async (dir: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.size >= maxFiles) {
        truncated = true
        return
      }
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.name.toLowerCase().endsWith('.java')) {
        try {
          files.set(path.relative(root, full).split(path.sep).join('/'), await readFile(full, 'utf8'))
        } catch {
          // Unreadable file: skip rather than abort the comparison.
        }
      }
    }
  }
  await walk(root)
  return { files, truncated }
}

interface Op {
  type: 'equal' | 'add' | 'del'
  text: string
}

/** Line diff; LCS when the matrix is small, prefix/suffix trim otherwise. */
export function diffLines(left: string, right: string): { ops: Op[]; exact: boolean } {
  const a = left.length === 0 ? [] : left.split(/\r?\n/)
  const b = right.length === 0 ? [] : right.split(/\r?\n/)

  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1
    endB -= 1
  }

  const ops: Op[] = []
  for (let index = 0; index < start; index += 1) ops.push({ type: 'equal', text: a[index] ?? '' })

  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  const cells = (midA.length + 1) * (midB.length + 1)

  if (cells <= MAX_LCS_CELLS) {
    const width = midB.length + 1
    const table = new Uint32Array(cells)
    for (let i = midA.length - 1; i >= 0; i -= 1) {
      for (let j = midB.length - 1; j >= 0; j -= 1) {
        table[i * width + j] = midA[i] === midB[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0)
      }
    }
    let i = 0
    let j = 0
    while (i < midA.length && j < midB.length) {
      if (midA[i] === midB[j]) {
        ops.push({ type: 'equal', text: midA[i] ?? '' })
        i += 1
        j += 1
      } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
        ops.push({ type: 'del', text: midA[i] ?? '' })
        i += 1
      } else {
        ops.push({ type: 'add', text: midB[j] ?? '' })
        j += 1
      }
    }
    while (i < midA.length) {
      ops.push({ type: 'del', text: midA[i] ?? '' })
      i += 1
    }
    while (j < midB.length) {
      ops.push({ type: 'add', text: midB[j] ?? '' })
      j += 1
    }
  } else {
    // Too large for an exact table: report the middle as rewritten.
    for (const line of midA) ops.push({ type: 'del', text: line })
    for (const line of midB) ops.push({ type: 'add', text: line })
  }

  for (let index = endA; index < a.length; index += 1) ops.push({ type: 'equal', text: a[index] ?? '' })
  return { ops, exact: cells <= MAX_LCS_CELLS }
}

function countHunks(ops: Op[], context: number): number {
  let hunks = 0
  let index = 0
  while (index < ops.length) {
    if (ops[index]?.type === 'equal') {
      index += 1
      continue
    }
    hunks += 1
    let sinceChange = 0
    index += 1
    while (index < ops.length) {
      const op = ops[index]
      if (op === undefined) break
      if (op.type !== 'equal') {
        sinceChange = 0
        index += 1
        continue
      }
      sinceChange += 1
      if (sinceChange > context * 2) break
      index += 1
    }
  }
  return hunks
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Standalone HTML with a per-file unified view. */
function renderHtml(report: SourceDiffReport, details: Array<{ file: string; ops: Op[] }>, context: number): string {
  const parts: string[] = [
    '<!doctype html><html><head><meta charset="utf-8"><title>Source diff</title>',
    '<style>body{font:13px/1.5 ui-monospace,Consolas,monospace;background:#0f1115;color:#d6d6d6;margin:24px}',
    'h1{font-size:18px}h2{font-size:14px;margin:24px 0 4px;color:#9cdcfe}',
    '.add{background:#12351b;color:#9ce38a}.del{background:#3a1418;color:#f08a8a}.eq{color:#8a8f98}',
    'pre{margin:0;white-space:pre-wrap}</style></head><body>',
    `<h1>${escapeHtml(path.basename(report.left))} → ${escapeHtml(path.basename(report.right))}</h1>`,
    `<p>${report.filesCompared} file(s) compared · +${report.added} added · -${report.removed} removed · ~${report.changed} changed</p>`,
  ]
  for (const detail of details) {
    parts.push(`<h2>${escapeHtml(detail.file)}</h2><pre>`)
    let shown = 0
    let skipping = false
    for (let index = 0; index < detail.ops.length; index += 1) {
      const op = detail.ops[index]
      if (op === undefined) continue
      if (op.type === 'equal') {
        // Collapse long unchanged runs.
        const run = countEqualRun(detail.ops, index)
        if (run > context * 2 + 1) {
          if (!skipping) parts.push(`<span class="eq">… ${run - context * 2} unchanged line(s) …</span>`)
          skipping = true
          index += run - context - 1
          continue
        }
        skipping = false
        parts.push(`<span class="eq">  ${escapeHtml(op.text)}</span>`)
      } else if (op.type === 'add') {
        skipping = false
        parts.push(`<span class="add">+ ${escapeHtml(op.text)}</span>`)
      } else {
        skipping = false
        parts.push(`<span class="del">- ${escapeHtml(op.text)}</span>`)
      }
      shown += 1
      if (shown > 4000) {
        parts.push('<span class="eq">… diff truncated …</span>')
        break
      }
    }
    parts.push('</pre>')
  }
  parts.push('</body></html>')
  return parts.join('\n')
}

function countEqualRun(ops: Op[], from: number): number {
  let index = from
  while (index < ops.length && ops[index]?.type === 'equal') index += 1
  return index - from
}

export async function diffSources(leftDir: string, rightDir: string, options: DiffOptions = {}): Promise<SourceDiffReport> {
  const maxFiles = Math.max(1, options.maxFiles ?? 1200)
  const maxLines = Math.max(1, options.maxLinesPerFile ?? 4000)
  const context = Math.max(0, Math.min(10, options.contextLines ?? 3))

  const left = await loadTree(leftDir, maxFiles)
  const right = await loadTree(rightDir, maxFiles)
  options.signal?.throwIfAborted()

  const names = new Set<string>([...left.files.keys(), ...right.files.keys()])
  const entries: DiffFileEntry[] = []
  const details: Array<{ file: string; ops: Op[] }> = []
  let added = 0
  let removed = 0
  let changed = 0
  let unchanged = 0

  for (const file of [...names].sort()) {
    const before = left.files.get(file)
    const after = right.files.get(file)
    if (before === undefined) {
      added += 1
      const lines = (after ?? '').split(/\r?\n/).length
      entries.push({ file, status: 'added', addedLines: lines, removedLines: 0, hunks: 1 })
      continue
    }
    if (after === undefined) {
      removed += 1
      const lines = before.split(/\r?\n/).length
      entries.push({ file, status: 'removed', addedLines: 0, removedLines: lines, hunks: 1 })
      continue
    }
    if (before === after) {
      unchanged += 1
      entries.push({ file, status: 'unchanged', addedLines: 0, removedLines: 0, hunks: 0 })
      continue
    }

    if (!options.signal?.aborted && (before.length > 400_000 || after.length > 400_000)) {
      // Very large file: compare by hash only.
      const digest = (text: string): string => createHash('sha256').update(text).digest('hex')
      if (digest(before) === digest(after)) {
        unchanged += 1
        entries.push({ file, status: 'unchanged', addedLines: 0, removedLines: 0, hunks: 0 })
        continue
      }
      changed += 1
      entries.push({ file, status: 'changed', addedLines: 0, removedLines: 0, hunks: 1 })
      continue
    }

    const limitedBefore = before.length > maxLines ? before.split(/\r?\n/).slice(0, maxLines).join('\n') : before
    const limitedAfter = after.length > maxLines ? after.split(/\r?\n/).slice(0, maxLines).join('\n') : after
    const { ops } = diffLines(limitedBefore, limitedAfter)
    const addedLines = ops.filter((op) => op.type === 'add').length
    const removedLines = ops.filter((op) => op.type === 'del').length
    if (addedLines === 0 && removedLines === 0) {
      unchanged += 1
      entries.push({ file, status: 'unchanged', addedLines: 0, removedLines: 0, hunks: 0 })
      continue
    }
    changed += 1
    entries.push({ file, status: 'changed', addedLines, removedLines, hunks: countHunks(ops, context) })
    if (details.length < 60) details.push({ file, ops })
  }

  const report: SourceDiffReport = {
    left: path.resolve(leftDir),
    right: path.resolve(rightDir),
    filesCompared: names.size,
    added,
    removed,
    changed,
    unchanged,
    entries: entries.slice(0, 400),
    truncated: entries.length > 400 || left.truncated || right.truncated,
  }

  if (options.htmlPath !== undefined && options.htmlPath.trim() !== '') {
    const target = path.resolve(options.htmlPath)
    await ensureDir(path.dirname(target))
    await writeFile(target, renderHtml(report, details, context), 'utf8')
    report.htmlPath = target
  }

  return report
}
