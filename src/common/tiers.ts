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
 *
 * Since 2.0.0 there is a fourth tier, `sarif`: the same report projected into
 * SARIF 2.1.0 so a code scanner, a pull-request annotation or a CI dashboard can
 * read findings without learning this tool's own JSON. It is a projection, not a
 * different analysis — every result comes from a finding the mode already made.
 */

import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'

import type { ReportEnvelope } from './envelope.js'
import { renderModuleReport, type ModuleFinding, type ModuleReport } from './module.js'
import { PLUGIN_VERSION } from './version.js'

export type ReportTier = 'summary' | 'detailed' | 'raw' | 'sarif'

export const REPORT_TIERS: readonly ReportTier[] = ['summary', 'detailed', 'raw', 'sarif']

export const REPORT_TIER_HELP: Record<ReportTier, string> = {
  summary: 'verdict, counts and the most severe findings only — for a chat answer',
  detailed: 'every finding, file and table the mode produced — the default',
  raw: 'the same report with nothing trimmed, plus optional JSON/markdown files on disk',
  sarif: 'the findings projected into SARIF 2.1.0 (for a code scanner or a CI dashboard), carried in `data.sarif`',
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

/** The three levels SARIF understands; ours map onto them one to one. */
type SarifLevel = 'error' | 'warning' | 'note'

const SARIF_LEVELS: Record<ModuleFinding['severity'], SarifLevel> = {
  error: 'error',
  warning: 'warning',
  info: 'note',
}

const SARIF_SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json'

export interface SarifRule {
  id: string
  shortDescription: { text: string }
  defaultConfiguration: { level: SarifLevel }
}

export interface SarifResult {
  ruleId: string
  ruleIndex: number
  level: SarifLevel
  message: { text: string }
  locations?: Array<{
    physicalLocation: {
      artifactLocation: { uri: string }
      region?: { startLine: number, endLine: number }
    }
  }>
  partialFingerprints: Record<string, string>
  properties: Record<string, unknown>
}

export interface SarifLog {
  $schema: string
  version: '2.1.0'
  runs: Array<{
    tool: { driver: { name: string, version: string, rules: SarifRule[] } }
    invocations: Array<{ executionSuccessful: boolean, properties: Record<string, unknown> }>
    results: SarifResult[]
    properties: Record<string, unknown>
  }>
}

/**
 * SARIF wants forward slashes in a URI on every platform, and a Windows path
 * with backslashes otherwise reads as an escaped string.
 */
function sarifUri(file: string): string {
  return file.replace(/\\/g, '/')
}

/** A stable 32-character fingerprint, so the same finding keeps its identity across runs. */
function sarifFingerprint(parts: readonly string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32)
}

/**
 * Project a finished report into SARIF 2.1.0.
 *
 * One tool driver, one rule per finding code (so a scanner can group and mute by
 * code), one result per finding. A suggestion travels in the result's properties
 * rather than in a `fixes` entry: a SARIF fix must carry the exact text it
 * replaces, and a finding only carries prose — inventing a replacement would make
 * a tool offer to write something nobody authored.
 */
/**
 * `tool.driver.version` for SARIF.
 *
 * Since 3.0.0 it is read from `common/version.ts` instead of being a second
 * literal: the release that bumped `package.json` and forgot this line shipped a
 * SARIF log claiming the old version, and the guard that caught it was a test
 * comparing two literals. One constant, one guard.
 */
export const SARIF_DRIVER_VERSION = PLUGIN_VERSION

/**
 * The parts of a report SARIF consumes, from either report kind.
 *
 * A `ModuleReport` carries counters; an envelope carries findings and a tool
 * name, and its counters are derivable. Normalising here keeps `toSarifLog` one
 * function instead of two that drift.
 */
interface SarifSource {
  findings: readonly ModuleFinding[]
  ok: boolean
  mode: string
  summary: string
  root: string
  errors: number
  warnings: number
  infos: number
  driverName: string
  driverVersion: string
  toolName?: string
}

function isEnvelope(report: ModuleReport | ReportEnvelope): report is ReportEnvelope {
  // `tool` is the discriminator: a ModuleReport also has toolVersion and findings,
  // so keying on those made every module report read as an envelope.
  return typeof (report as ReportEnvelope).tool === 'string'
}

function sarifSource(report: ModuleReport | ReportEnvelope): SarifSource {
  if (!isEnvelope(report)) {
    return {
      findings: report.findings,
      ok: report.ok,
      mode: report.mode,
      summary: report.summary,
      root: report.root,
      errors: report.errors,
      warnings: report.warnings,
      infos: report.infos,
      driverName: 'dsh-mc-decompiler',
      driverVersion: SARIF_DRIVER_VERSION,
    }
  }
  let errors = 0
  let warnings = 0
  let infos = 0
  for (const finding of report.findings) {
    if (finding.severity === 'error') errors += 1
    else if (finding.severity === 'warning') warnings += 1
    else infos += 1
  }
  const root = typeof report.data?.root === 'string' ? report.data.root : ''
  return {
    findings: report.findings,
    ok: report.ok,
    mode: report.mode,
    summary: report.summary,
    root,
    errors,
    warnings,
    infos,
    driverName: `dsh-mc-decompiler/${report.tool}`,
    driverVersion: report.toolVersion,
    toolName: report.tool,
  }
}

export function toSarifLog(input: ModuleReport | ReportEnvelope): SarifLog {
  const report = sarifSource(input)
  const rules: SarifRule[] = []
  const ruleIndex = new Map<string, number>()
  const results: SarifResult[] = []

  for (const entry of report.findings) {
    let index = ruleIndex.get(entry.code)
    if (index === undefined) {
      index = rules.length
      ruleIndex.set(entry.code, index)
      rules.push({
        id: entry.code,
        shortDescription: { text: entry.message.split('\n')[0] ?? entry.code },
        defaultConfiguration: { level: SARIF_LEVELS[entry.severity] },
      })
    }
    const location = entry.file === undefined
      ? undefined
      : [{
          physicalLocation: {
            artifactLocation: { uri: sarifUri(entry.file) },
            ...(entry.line === undefined ? {} : { region: { startLine: entry.line, endLine: entry.line } }),
          },
        }]
    results.push({
      ruleId: entry.code,
      ruleIndex: index,
      level: SARIF_LEVELS[entry.severity],
      message: { text: entry.message },
      ...(location === undefined ? {} : { locations: location }),
      partialFingerprints: {
        'dshFinding/v1': sarifFingerprint([entry.code, entry.file ?? '', String(entry.line ?? 0), entry.message]),
      },
      properties: {
        severity: entry.severity,
        ...(entry.suggestion === undefined ? {} : { suggestion: entry.suggestion }),
        ...(entry.sourceJar === undefined ? {} : { sourceJar: entry.sourceJar }),
      },
    })
  }

  return {
    $schema: SARIF_SCHEMA,
    version: '2.1.0',
    runs: [
      {
        tool: { driver: { name: report.driverName, version: report.driverVersion, rules } },
        invocations: [
          {
            executionSuccessful: report.ok,
            properties: {
              mode: report.mode,
              root: report.root,
              ...(report.toolName === undefined ? {} : { tool: report.toolName }),
              findings: report.findings.length,
              errors: report.errors,
              warnings: report.warnings,
              infos: report.infos,
            },
          },
        ],
        results,
        properties: { summary: report.summary },
      },
    ],
  }
}

/**
 * Shape a finished report for the requested tier. `summary` trims; `detailed`
 * and `raw` are untouched, because `raw` is defined as "nothing dropped" — the
 * difference between them is the export path, not the content.
 */
export function applyReportTier(report: ModuleReport, tier: ReportTier): ModuleReport {
  if (tier === 'sarif') {
    const shaped = cloneReport(report)
    shaped.data = { ...(shaped.data ?? {}), sarif: toSarifLog(report) }
    shaped.notes = [...shaped.notes, 'reportTier "sarif": the SARIF 2.1.0 log is under data.sarif — one run, one rule per finding code, one result per finding.']
    return shaped
  }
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

/** Write one SARIF log next to the other export files; called by `reportTier: "sarif"` with an outputDir. */
export async function writeSarifFile(report: ModuleReport, base: string): Promise<{ path?: string; error?: string }> {
  const path = `${safeBase(base)}.sarif`
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${JSON.stringify(toSarifLog(report), null, 2)}\n`, 'utf8')
    return { path }
  } catch (error) {
    return { error: `${path}: ${(error as Error).message}` }
  }
}

/** `<outputDir>/<mode>-<stamp>` — stable enough to overwrite, unique enough to keep. */
export function tierBasePath(outputDir: string, mode: string, stamp = new Date()): string {
  const iso = stamp.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return join(outputDir, `${mode}-${iso}`)
}