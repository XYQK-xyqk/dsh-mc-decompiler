/**
 * Changelog extraction, with a structural fallback.
 *
 * Mods often ship a `CHANGELOG.md` next to `fabric.mod.json`; when they do not,
 * the useful "what changed" signal is still available from the jars themselves:
 * which classes appeared, which disappeared, how many resources moved. That is
 * what the fallback reports — a version summary, not a promise of semantics.
 */

import path from 'node:path'
import { writeFile } from 'node:fs/promises'
import { ZipArchive } from './zip.js'
import { ensureDir } from '../util/fsx.js'

export interface JarStructureDiff {
  oldJar: string
  addedClasses: string[]
  removedClasses: string[]
  commonClasses: number
  addedEntries: number
  removedEntries: number
  summary: string
}

export interface ChangelogReport {
  source: 'jar' | 'diff' | 'none'
  /** File inside the jar, when one was found. */
  file?: string
  version?: string
  /** Changelog body (truncated), when found. */
  text?: string
  truncated?: boolean
  diff?: JarStructureDiff
  markdownPath?: string
  warnings: string[]
}

export interface ChangelogOptions {
  compareWith?: string
  version?: string
  outputDir?: string
  maxChars?: number
  archive?: ZipArchive
  signal?: AbortSignal
}

const CHANGELOG_PATTERN = /(^|\/)(CHANGELOG|CHANGES|HISTORY|NEWS)(\.[A-Za-z0-9]+)?$/i

export async function buildChangelog(jarPath: string, options: ChangelogOptions = {}): Promise<ChangelogReport> {
  const maxChars = options.maxChars ?? 20_000
  const own = options.archive === undefined
  const archive = options.archive ?? (await ZipArchive.open(jarPath, {}))
  const warnings: string[] = []

  try {
    const candidates = archive
      .filter((entry) => !entry.isDirectory && CHANGELOG_PATTERN.test(entry.name))
      .sort((left, right) => rank(left.name) - rank(right.name))
    if (candidates.length > 0) {
      const entry = candidates[0]
      const raw = (await archive.readText(entry.name, { maxBytes: 512 * 1024 })) ?? ''
      const text = raw.replace(/^\uFEFF/, '')
      const report: ChangelogReport = {
        source: 'jar',
        file: entry.name,
        version: options.version,
        text: text.length > maxChars ? `${text.slice(0, maxChars)}\n\n… (truncated)` : text,
        truncated: text.length > maxChars,
        warnings,
      }
      if (candidates.length > 1) warnings.push(`${candidates.length - 1} other changelog file(s) ignored: ${candidates.slice(1, 4).map((item) => item.name).join(', ')}`)
      await maybeWrite(report, options, archiveName(jarPath, options.version))
      return report
    }
  } finally {
    if (own) await archive.close()
  }

  if (options.compareWith === undefined) {
    return {
      source: 'none',
      version: options.version,
      warnings: ['no CHANGELOG file inside the jar; pass compareTarget (an older jar) to build a structural summary'],
    }
  }

  const newer = await ZipArchive.open(jarPath, {})
  const older = await ZipArchive.open(options.compareWith, {})
  try {
    const diff = await diffJarStructure(older, newer, options.compareWith, jarPath)
    const report: ChangelogReport = {
      source: 'diff',
      version: options.version,
      diff,
      warnings,
      text: renderDiffSummary(diff, options.version),
    }
    await maybeWrite(report, options, archiveName(jarPath, options.version))
    return report
  } finally {
    await newer.close()
    await older.close()
  }
}

async function diffJarStructure(older: ZipArchive, newer: ZipArchive, oldJar: string, _newJar: string): Promise<JarStructureDiff> {
  const oldClasses = new Set(older.filter((entry) => entry.name.endsWith('.class')).map((entry) => entry.name))
  const newClasses = new Set(newer.filter((entry) => entry.name.endsWith('.class')).map((entry) => entry.name))
  const addedClasses = [...newClasses].filter((name) => !oldClasses.has(name)).sort()
  const removedClasses = [...oldClasses].filter((name) => !newClasses.has(name)).sort()
  let common = 0
  for (const name of newClasses) if (oldClasses.has(name)) common += 1

  const oldEntries = new Set(older.entries.filter((entry) => !entry.isDirectory).map((entry) => entry.name))
  const newEntries = new Set(newer.entries.filter((entry) => !entry.isDirectory).map((entry) => entry.name))
  const addedEntries = [...newEntries].filter((name) => !oldEntries.has(name)).length
  const removedEntries = [...oldEntries].filter((name) => !newEntries.has(name)).length

  const summary =
    `${addedClasses.length} class(es) added, ${removedClasses.length} removed, ${common} unchanged; ` +
    `${addedEntries} entr${addedEntries === 1 ? 'y' : 'ies'} added, ${removedEntries} removed`

  return { oldJar, addedClasses: addedClasses.slice(0, 100), removedClasses: removedClasses.slice(0, 100), commonClasses: common, addedEntries, removedEntries, summary }
}

function renderDiffSummary(diff: JarStructureDiff, version: string | undefined): string {
  const lines = [
    `## ${version === undefined ? 'Version summary' : `Version ${version}`} (structural diff)`,
    '',
    `- ${diff.summary}`,
    `- compared against: ${path.basename(diff.oldJar)}`,
    '',
    '### Added classes',
    ...(diff.addedClasses.length === 0 ? ['- none'] : diff.addedClasses.slice(0, 30).map((name) => `- ${name}`)),
    '',
    '### Removed classes',
    ...(diff.removedClasses.length === 0 ? ['- none'] : diff.removedClasses.slice(0, 30).map((name) => `- ${name}`)),
    '',
    '> Structural diff only: it reports what exists in each jar, not what the code does.',
  ]
  return lines.join('\n')
}

async function maybeWrite(report: ChangelogReport, options: ChangelogOptions, baseName: string): Promise<void> {
  if (options.outputDir === undefined) return
  const dir = path.resolve(options.outputDir)
  await ensureDir(dir)
  const file = path.join(dir, `${baseName}-changelog.md`)
  const body = report.text ?? '(no changelog)'
  await writeFile(file, `# Changelog — ${options.version ?? baseName}\n\n${body}\n`, 'utf8')
  report.markdownPath = file
}

function archiveName(jarPath: string, version: string | undefined): string {
  if (version !== undefined && version !== '') return version
  return path.parse(path.basename(jarPath)).name
}

function rank(name: string): number {
  const lower = name.toLowerCase()
  if (lower.endsWith('changelog.md')) return 0
  if (lower.includes('changelog')) return 1
  if (lower.includes('changes')) return 2
  if (lower.includes('history')) return 3
  return 4
}

export function describeChangelog(report: ChangelogReport): string {
  if (report.source === 'jar') return `from ${report.file}${report.truncated === true ? ' (truncated)' : ''}`
  if (report.source === 'diff') return report.diff?.summary ?? 'structural diff'
  return 'no changelog available'
}
