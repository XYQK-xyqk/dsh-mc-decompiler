/**
 * Persistent task history.
 *
 * Every tool run appends one JSONL line (separate from the compliance audit log:
 * the audit log answers "was this allowed?", history answers "what did I run and
 * what came out of it?"). The file is rotated in place when it grows past a cap
 * so a long-lived profile does not accumulate megabytes.
 */

import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

export interface HistoryEntry {
  ts: string
  tool: string
  mode: string
  ok: boolean
  jarPath?: string
  sha256?: string
  decompiler?: string
  outputDir?: string
  durationMs?: number
  filesWritten?: number
  bytes?: number
  note?: string
}

export interface HistoryReport {
  path: string
  total: number
  entries: HistoryEntry[]
}

export function defaultHistoryPath(): string {
  return path.join(homedir(), '.dsh', 'cache', 'dsh-mc-decompiler', 'history.jsonl')
}

export function resolveHistoryPath(configured: string | undefined): string {
  if (configured !== undefined && configured.trim() !== '') return path.resolve(configured.trim())
  return defaultHistoryPath()
}

const MAX_BYTES = 4 * 1024 * 1024

async function rotateIfNeeded(filePath: string): Promise<void> {
  try {
    const info = await stat(filePath)
    if (info.size <= MAX_BYTES) return
    await rename(filePath, `${filePath}.1`)
    await writeFile(filePath, '', 'utf8')
  } catch {
    // Missing file is the normal first-run case.
  }
}

/** Append one record; failures are swallowed by the caller into a warning. */
export async function appendHistory(filePath: string, entry: HistoryEntry): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true })
  await rotateIfNeeded(filePath)
  await appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf8')
}

/** Read the newest `limit` records (oldest first). */
export async function readHistory(filePath: string, limit = 20): Promise<HistoryReport> {
  let text = ''
  try {
    text = await readFile(filePath, 'utf8')
  } catch {
    return { path: filePath, total: 0, entries: [] }
  }
  const entries: HistoryEntry[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      const parsed = JSON.parse(trimmed) as HistoryEntry
      if (typeof parsed === 'object' && parsed !== null && typeof parsed.mode === 'string') entries.push(parsed)
    } catch {
      // A truncated last line after a crash must not break the whole listing.
    }
  }
  const sliced = limit > 0 ? entries.slice(-limit) : entries
  return { path: filePath, total: entries.length, entries: sliced }
}

/** Remove the history file (kept explicit so tests can isolate themselves). */
export async function clearHistory(filePath: string): Promise<boolean> {
  try {
    await rename(filePath, `${filePath}.${Date.now()}.bak`)
    return true
  } catch {
    return false
  }
}

export function describeHistory(report: HistoryReport): string {
  if (report.total === 0) return 'no recorded runs yet'
  const failures = report.entries.filter((entry) => !entry.ok).length
  const modes = [...new Set(report.entries.map((entry) => entry.mode))].join(', ')
  return `${report.total} run(s) recorded (${modes})${failures > 0 ? `, ${failures} failed` : ''}`
}
