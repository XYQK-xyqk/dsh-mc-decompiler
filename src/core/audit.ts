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

import { open, readFile, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

import { appendLine, ensureDir } from '../util/fsx.js'

/** Default cap before the log is rotated, in megabytes. */
export const AUDIT_LOG_MAX_MB = 10

/** How many rotated generations are kept (`audit.jsonl.1` … `.5`). */
export const AUDIT_LOG_ARCHIVES = 5

/**
 * The cap the current process applies. The tool sets this from
 * `config.auditLogMaxMb` at the start of every call, so a config change takes
 * effect on the next run without threading the value through 20 call sites.
 */
let activeMaxBytes = AUDIT_LOG_MAX_MB * 1024 * 1024

export function configureAuditLog(maxBytes: number): void {
  activeMaxBytes = maxBytes
}

/** Turn the `auditLogMaxMb` config value into bytes, falling back to the default. */
export function auditLogMaxBytes(megabytes: number | undefined): number {
  if (megabytes === undefined || !Number.isFinite(megabytes) || megabytes <= 0) {
    return AUDIT_LOG_MAX_MB * 1024 * 1024
  }
  return Math.round(megabytes * 1024 * 1024)
}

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

/**
 * Shift `audit.jsonl` to `.1`, `.1` to `.2` … and drop the oldest generation,
 * so an append-only log cannot grow without bound. Returns true when it rotated.
 *
 * Rotation is skipped when the file is absent or still under the cap; a link
 * error is the caller's to ignore, because losing a log write is worse than
 * keeping one oversized file.
 */
export async function rotateAuditLog(
  logPath: string,
  maxBytes: number,
  archives: number = AUDIT_LOG_ARCHIVES,
): Promise<boolean> {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return false
  const info = await stat(logPath).catch(() => undefined)
  if (info === undefined || info.size < maxBytes) return false
  const keep = Math.max(1, Math.floor(archives))
  await rm(`${logPath}.${keep}`, { force: true })
  for (let index = keep - 1; index >= 1; index -= 1) {
    await rename(`${logPath}.${index}`, `${logPath}.${index + 1}`).catch(() => undefined)
  }
  await rename(logPath, `${logPath}.1`)
  return true
}

/** Append one entry; failures are reported to the caller (never silent). */
export async function appendAudit(
  logPath: string,
  entry: AuditEntry,
  options: {maxBytes?: number; archives?: number} = {},
): Promise<void> {
  await ensureDir(path.dirname(logPath))
  const limit = options.maxBytes ?? activeMaxBytes
  // A failed rotation must never cost the entry itself.
  await rotateAuditLog(logPath, limit, options.archives).catch(() => false)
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
