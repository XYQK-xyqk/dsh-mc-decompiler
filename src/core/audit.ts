/**
 * Compliance audit log.
 *
 * Every run appends one JSON line recording that the caller confirmed ownership,
 * which jar (sha256), which mode, which decompiler and where output went. This
 * exists so an operator can answer "what was decompiled, under what claim, and
 * when" without re-reading transcripts.
 *
 * Append-only JSONL: one line per event, never rewritten, so a partial write
 * costs at most one line.
 */

import { open, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

import { appendLine, ensureDir } from '../util/fsx.js'

export interface AuditEntry {
  /** ISO-8601 timestamp. */
  ts: string
  tool: string
  mode: string
  /** `allowed` only happens after the caller passed `iOwnTheRights: true`. */
  decision: 'allowed' | 'denied'
  jarPath?: string
  sha256?: string
  decompiler?: string
  outputDir?: string
  note?: string
}

/** Default audit log location when config `auditLogPath` is empty. */
export function defaultAuditPath(): string {
  return path.join(homedir(), '.dsh', 'logs', 'dsh-mc-decompiler', 'audit.jsonl')
}

export function resolveAuditPath(configured: string): string {
  if (configured.trim() === '') return defaultAuditPath()
  return path.resolve(configured.replace(/^~(?=$|[\\/])/, homedir()))
}

/** Append one entry; failures are reported to the caller (never silent). */
export async function appendAudit(logPath: string, entry: AuditEntry): Promise<void> {
  await ensureDir(path.dirname(logPath))
  await appendLine(logPath, JSON.stringify(entry))
}

/** Read the last `limit` entries; malformed lines are skipped. */
export async function readAuditTail(logPath: string, limit = 20): Promise<AuditEntry[]> {
  const info = await stat(logPath).catch(() => undefined)
  if (info === undefined) return []
  const results: AuditEntry[] = []
  let text: string
  if (info.size > 512 * 1024) {
    // Read only the tail of a large log.
    const handle = await open(logPath, 'r')
    try {
      const length = 512 * 1024
      const buffer = Buffer.alloc(length)
      await handle.read(buffer, 0, length, info.size - length)
      text = buffer.toString('utf8')
      const firstNewline = text.indexOf('\n')
      if (firstNewline >= 0) text = text.slice(firstNewline + 1)
    } finally {
      await handle.close()
    }
  } else {
    text = await readFile(logPath, 'utf8')
  }
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      results.push(JSON.parse(line) as AuditEntry)
    } catch {
      // Skip a torn line rather than failing the whole read.
    }
  }
  return results.slice(-Math.max(1, limit))
}

export interface AuditSummary {
  path: string
  entries: number
  lastTs?: string
  allowed: number
  denied: number
}

/** Cheap summary for the report's compliance section. */
export async function auditSummary(logPath: string, limit = 200): Promise<AuditSummary> {
  const entries = await readAuditTail(logPath, limit)
  return {
    path: logPath,
    entries: entries.length,
    lastTs: entries.at(-1)?.ts,
    allowed: entries.filter((entry) => entry.decision === 'allowed').length,
    denied: entries.filter((entry) => entry.decision === 'denied').length,
  }
}
