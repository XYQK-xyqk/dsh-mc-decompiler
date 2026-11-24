/**
 * Output slimming.
 *
 * A decompiler emits files that carry no information for a reader: empty
 * `package-info.java`, `module-info.java`, byte-for-byte duplicates produced by
 * inner-class naming, and files whose body is only `package …;` plus imports.
 *
 * The filter is conservative: it never drops a file that contains executable
 * code or a type declaration, and it reports every removal with a reason so the
 * decision can be audited.
 */

import { readdir, readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'

import { createHash } from 'node:crypto'

export interface SlimSample {
  file: string
  reason: string
  bytes: number
}

export interface SlimReport {
  scanned: number
  removed: number
  bytesFreed: number
  kept: number
  reasons: Record<string, number>
  samples: SlimSample[]
}

export interface SlimOptions {
  maxScan?: number
  keepPackageInfo?: boolean
  keepModuleInfo?: boolean
  signal?: AbortSignal
}

const TYPE_DECL = /\b(?:class|interface|enum|record|@interface)\s+[A-Za-z_$]/
const EXECUTABLE = /\b(?:return|if|for|while|switch|throw|try|catch|new\s+[A-Za-z_$]|super\s*\(|this\s*\()/

async function walkSources(root: string, limit: number): Promise<string[]> {
  const files: string[] = []
  const queue = [root]
  while (queue.length > 0 && files.length < limit) {
    const dir = queue.shift() as string
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (files.length >= limit) break
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) queue.push(full)
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.java')) files.push(full)
    }
  }
  return files
}

/** Strip comments and imports so "is there anything real in here?" is cheap. */
function meaningfulBody(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/^\s*package\s+[^;]+;/m, ' ')
    .replace(/^\s*import\s+[^;]+;/gm, ' ')
    .trim()
}

/**
 * Remove information-free files from a decompiled tree.
 * Duplicate detection keeps the shallowest path and removes the rest.
 */
export async function slimSources(root: string, options: SlimOptions = {}): Promise<SlimReport> {
  const files = await walkSources(root, options.maxScan ?? 50000)
  const report: SlimReport = { scanned: files.length, removed: 0, bytesFreed: 0, kept: 0, reasons: {}, samples: [] }
  const byHash = new Map<string, string>()

  const drop = async (file: string, reason: string, size: number): Promise<void> => {
    await rm(file, { force: true })
    report.removed += 1
    report.bytesFreed += size
    report.reasons[reason] = (report.reasons[reason] ?? 0) + 1
    if (report.samples.length < 12) report.samples.push({ file: path.relative(root, file).replace(/\\/g, '/'), reason, bytes: size })
  }

  for (const file of files) {
    options.signal?.throwIfAborted()
    const info = await stat(file)
    const base = path.basename(file).toLowerCase()
    if (base === 'package-info.java' && options.keepPackageInfo !== true) {
      await drop(file, 'package-info', info.size)
      continue
    }
    if (base === 'module-info.java' && options.keepModuleInfo !== true) {
      await drop(file, 'module-info', info.size)
      continue
    }
    if (info.size === 0) {
      await drop(file, 'empty', info.size)
      continue
    }
    const source = await readFile(file, 'utf8')
    if (source.trim() === '') {
      await drop(file, 'empty', info.size)
      continue
    }
    const body = meaningfulBody(source)
    if (body === '') {
      await drop(file, 'no-body', info.size)
      continue
    }
    if (!TYPE_DECL.test(source) && !EXECUTABLE.test(body)) {
      await drop(file, 'declaration-only', info.size)
      continue
    }
    const hash = createHash('sha256').update(source).digest('hex')
    const existing = byHash.get(hash)
    if (existing !== undefined) {
      // Keep the shorter path (usually the canonical class, not the copy).
      if (file.length >= existing.length) {
        await drop(file, 'duplicate', info.size)
        continue
      }
      const existingInfo = await stat(existing)
      await drop(existing, 'duplicate', existingInfo.size)
    }
    byHash.set(hash, file)
    report.kept += 1
  }
  return report
}

export function describeSlim(report: SlimReport | undefined): string {
  if (report === undefined) return 'not applied'
  if (report.removed === 0) return `nothing removed (${report.kept} files kept)`
  const reasons = Object.entries(report.reasons).map(([reason, count]) => `${reason}: ${count}`).join(', ')
  return `${report.removed} file(s) removed (${reasons}), ${(report.bytesFreed / 1024).toFixed(0)} KB freed`
}
