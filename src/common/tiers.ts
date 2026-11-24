/**
 * Three-tier report export (v0.12 item 16).
 *
 * Every analysis and engineering mode produces one `ModuleReport`. Different
 * readers want different slices of it: a chat answer wants the verdict and the
 * worst five findings, a PR comment wants the full walk with suggested fixes,
 * and a dashboard or a regression diff wants the raw JSON with nothing dropped.
 *
 * So the tier is a property of the *export*, not of each mode: modes keep
 * building one complete report, and this module decides what a `summary`,
 * `detailed` or `raw` consumer receives. Keeping it in one place means the
 * trimming rule cannot drift between the extension modes.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'

import { renderModuleReport, type ModuleReport } from './module.js'

export type ReportTier = 'summary' | 'detailed' | 'raw'

export const REPORT_TIERS: readonly ReportTier[] = ['summary', 'detailed', 'raw']

export const REPORT_TIER_HELP: Record<ReportTier, string> = {
  summary: 'verdict, counts and the most severe findings only — for a chat answer',
  detailed: 'every finding, file and table the mode produced — the default',
  raw: 'the same report with nothing trimmed, plus optional JSON/markdown files on disk',
}

export function asReportTier(value: unknown, fallback: ReportTier = 'detailed'): ReportTier {
  if (typeof value !== 'string') return fallback
  const lowered = value.trim().toLowerCase()
  return (REPORT_TIERS as readonly string[]).includes(lowered) ? (lowered as ReportTier) : fallback
}

/** How much of the report a summary consumer keeps. */
const SUMMARY_LIMITS = {
  findings: 10,
  files: 6,
  notes: 4,
  nextSteps: 3,
  tableRows: 5,
  highlights: 4,
}

function cloneReport(report: ModuleReport): ModuleReport {
  return {
    ...report,
    files: [...report.files],
    findings: [...report.findings],
    notes: [...report.notes],
    nextSteps: [...report.nextSteps],
    data: report.data === undefined ? undefined : { ...report.data },
  }
}

/**
 * Shape a finished report for the requested tier. `summary` trims; `detailed`
 * and `raw` are untouched, because `raw` is defined as "nothing dropped" — the
 * difference between them is the export path, not the content.
 */
export function applyReportTier(report: ModuleReport, tier: ReportTier): ModuleReport {
  if (tier !== 'summary') return report
  const shaped = cloneReport(report)
  const keptFindings = shaped.findings.slice(0, SUMMARY_LIMITS.findings)
  const omittedFindings = shaped.findings.length - keptFindings.length
  shaped.findings = keptFindings
  shaped.files = shaped.files.slice(0, SUMMARY_LIMITS.files)
  shaped.notes = shaped.notes.slice(0, SUMMARY_LIMITS.notes)
  shaped.nextSteps = shaped.nextSteps.slice(0, SUMMARY_LIMITS.nextSteps)

  const data = shaped.data
  if (data !== undefined) {
    const tables = data.tables
    if (Array.isArray(tables)) {
      data.tables = (tables as Array<{ title?: string; headers?: string[]; rows?: string[][] }>).slice(0, 3).map((table) => ({
        ...table,
        rows: Array.isArray(table.rows) ? table.rows.slice(0, SUMMARY_LIMITS.tableRows) : table.rows,
      }))
    }
    const highlights = data.highlights
    if (Array.isArray(highlights)) data.highlights = highlights.slice(0, SUMMARY_LIMITS.highlights)
  }

  const trimmed = [
    omittedFindings > 0 ? `${omittedFindings} finding(s)` : undefined,
    report.files.length > SUMMARY_LIMITS.files ? `${report.files.length - SUMMARY_LIMITS.files} file(s)` : undefined,
  ].filter((entry): entry is string => entry !== undefined)
  if (trimmed.length > 0) shaped.notes = [...shaped.notes, `summary tier omitted ${trimmed.join(' and ')}; rerun with reportTier: "detailed" or "raw" for everything`]
  // Counters describe the whole report, not the page that was printed.
  shaped.errors = report.errors
  shaped.warnings = report.warnings
  shaped.infos = report.infos
  shaped.ok = report.ok
  shaped.summary = `${report.summary} — ${report.errors} error(s), ${report.warnings} warning(s)${report.infos > 0 ? `, ${report.infos} info` : ''}`
  return shaped
}

export interface TierFiles {
  summary?: string
  detailed?: string
  raw?: string
  errors: string[]
}

function safeBase(base: string): string {
  const extension = extname(base)
  return extension === '.json' || extension === '.md' ? base.slice(0, -extension.length) : base
}

/**
 * Write all three tiers next to each other. Used by `reportTier: "raw"` with an
 * `outputDir`: the caller gets one stable prefix and three files that a CI job
 * can publish independently.
 */
export async function writeTierFiles(report: ModuleReport, base: string): Promise<TierFiles> {
  const prefix = safeBase(base)
  const files: TierFiles = { errors: [] }
  const detailed = renderModuleReport({}, report).map((part) => part.text).join('\n')
  const summaryReport = applyReportTier(report, 'summary')
  const summary = renderModuleReport({}, summaryReport).map((part) => part.text).join('\n')

  const writes: Array<{ slot: 'summary' | 'detailed' | 'raw'; path: string; text: string }> = [
    { slot: 'summary', path: `${prefix}.summary.md`, text: `${summary}\n` },
    { slot: 'detailed', path: `${prefix}.detailed.md`, text: `${detailed}\n` },
    { slot: 'raw', path: `${prefix}.raw.json`, text: `${JSON.stringify(report, null, 2)}\n` },
  ]

  for (const write of writes) {
    try {
      await mkdir(dirname(write.path), { recursive: true })
      await writeFile(write.path, write.text, 'utf8')
      files[write.slot] = write.path
    } catch (error) {
      files.errors.push(`${write.path}: ${(error as Error).message}`)
    }
  }
  return files
}

/** `<outputDir>/<mode>-<stamp>` — stable enough to overwrite, unique enough to keep. */
export function tierBasePath(outputDir: string, mode: string, stamp = new Date()): string {
  const iso = stamp.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return join(outputDir, `${mode}-${iso}`)
}