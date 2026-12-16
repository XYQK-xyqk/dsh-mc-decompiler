/**
 * Shared report plumbing for the three extension tools (`mc_mod_audit`,
 * `mc_mod_dev`, `mc_mod_bridge`).
 *
 * The toolkit already has this shape, but the extension modules must stay
 * independent: turning one of them off has to leave the others untouched, so
 * nothing here imports `toolkit/*`.
 */

import { isDirectory } from '../toolkit/javasource.js'
import { DecompileError } from '../core/errors.js'
import { PLUGIN_VERSION } from './version.js'
import { ROUTING_META_SCHEMA, type RoutingMeta } from '../registry/routes.js'

export type ModuleSeverity = 'error' | 'warning' | 'info'

export interface ModuleFinding {
  file?: string
  line?: number
  /** Jar-in-Jar: the META-INF/jars payload this finding came from. */
  sourceJar?: string
  severity: ModuleSeverity
  code: string
  message: string
  suggestion?: string
}

export interface ModuleFile {
  path: string
  bytes: number
  action: 'created' | 'updated' | 'unchanged' | 'skipped'
}

export interface ModuleReport {
  /** `PLUGIN_VERSION` at the time the report was built (v3.0.0 envelope field). */
  toolVersion: string
  ok: boolean
  mode: string
  copyrightNotice: string
  summary: string
  root: string
  files: ModuleFile[]
  findings: ModuleFinding[]
  errors: number
  warnings: number
  infos: number
  notes: string[]
  nextSteps: string[]
  data?: Record<string, unknown>
  /** Present only when the v4.0.0 routing middleware auto-forwarded this call. */
  meta?: RoutingMeta
}

const SEVERITY_ORDER: Record<ModuleSeverity, number> = { error: 0, warning: 1, info: 2 }

export function makeReport(mode: string, root: string, summary: string, notice: string): ModuleReport {
  return {
    toolVersion: PLUGIN_VERSION,
    ok: true,
    mode,
    copyrightNotice: notice,
    summary,
    root,
    files: [],
    findings: [],
    errors: 0,
    warnings: 0,
    infos: 0,
    notes: [],
    nextSteps: [],
  }
}

/** Fill the counters from the finding list; `ok` means "no errors". */
export function finishReport(report: ModuleReport): ModuleReport {
  report.findings.sort((left, right) => {
    const bySeverity = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]
    if (bySeverity !== 0) return bySeverity
    const leftWhere = `${left.file ?? ''}:${left.line ?? 0}`
    const rightWhere = `${right.file ?? ''}:${right.line ?? 0}`
    return leftWhere.localeCompare(rightWhere) || left.code.localeCompare(right.code)
  })
  report.errors = 0
  report.warnings = 0
  report.infos = 0
  for (const finding of report.findings) {
    if (finding.severity === 'error') report.errors += 1
    else if (finding.severity === 'warning') report.warnings += 1
    else report.infos += 1
  }
  report.ok = report.errors === 0
  return report
}

export async function requireDirectory(target: string, label: string): Promise<void> {
  if (!(await isDirectory(target))) {
    throw new DecompileError('E_JAR_NOT_FOUND', `${label} does not exist: ${target}`, {
      hint: 'Pass an existing directory; relative paths resolve from the session cwd.',
    })
  }
}

export function countLabel(report: ModuleReport): string {
  const parts = [`${report.errors} error(s)`, `${report.warnings} warning(s)`]
  if (report.infos > 0) parts.push(`${report.infos} info`)
  return parts.join(', ')
}

/* -------------------------------------------------------------------------- */
/* rendering                                                                  */
/* -------------------------------------------------------------------------- */

const MAX_FINDINGS = 24
const MAX_FILES = 16
const MAX_NOTES = 10
const MAX_STEPS = 6

function truncateLine(text: string, limit = 240): string {
  const single = String(text ?? '').replace(/\s+/g, ' ').trim()
  return single.length <= limit ? single : `${single.slice(0, limit - 1)}…`
}

function formatFinding(finding: ModuleFinding): string {
  const where = finding.file === undefined ? '' : ` \`${finding.file}${finding.line === undefined ? '' : `:${finding.line}`}\``
  const origin = finding.sourceJar === undefined ? '' : ` (from ${finding.sourceJar})`
  const suggestion = finding.suggestion === undefined ? '' : `\n  - fix: ${truncateLine(finding.suggestion)}`
  return `- **[${finding.severity}] ${finding.code}**${where}${origin} — ${truncateLine(finding.message)}${suggestion}`
}

/** Render generic `data` keys that every extension mode may produce. */
function renderDetails(report: ModuleReport): string[] {
  const data = report.data ?? {}
  const lines: string[] = []
  const mermaid = data.mermaid
  if (typeof mermaid === 'string' && mermaid.trim() !== '') lines.push('```mermaid', mermaid.trim(), '```', '')

  const tables = data.tables
  if (Array.isArray(tables)) {
    for (const table of tables as Array<{ title?: string; headers?: string[]; rows?: string[][] }>) {
      if (!Array.isArray(table.headers) || !Array.isArray(table.rows)) continue
      if (typeof table.title === 'string' && table.title !== '') lines.push(`**${table.title}**`, '')
      lines.push(`| ${table.headers.join(' | ')} |`, `| ${table.headers.map(() => '---').join(' | ')} |`)
      for (const row of table.rows.slice(0, 12)) lines.push(`| ${row.map((cell) => truncateLine(cell ?? '', 90)).join(' | ')} |`)
      if (table.rows.length > 12) lines.push(`| … | ${table.rows.length - 12} more row(s) |${' |'.repeat(Math.max(0, table.headers.length - 2))}`)
      lines.push('')
    }
  }

  const highlights = data.highlights
  if (Array.isArray(highlights) && highlights.length > 0) {
    lines.push(`Highlights (${highlights.length}):`)
    for (const entry of (highlights as Array<{ label?: string; detail?: string; severity?: string }>).slice(0, 10)) {
      lines.push(`- ${entry.severity === undefined ? '' : `[${entry.severity}] `}${truncateLine(String(entry.label ?? ''))}${entry.detail === undefined ? '' : ` — ${truncateLine(entry.detail)}`}`)
    }
    lines.push('')
  }

  const markdownPath = data.markdownPath
  if (typeof markdownPath === 'string') lines.push(`Written: \`${markdownPath}\``, '')
  return lines
}

export function renderModuleReport(_args: Record<string, unknown>, value: unknown): Array<{ type: 'text'; text: string }> {
  const report = value as ModuleReport
  const lines: string[] = []
  lines.push(`### ${report.mode} · ${report.ok ? 'ok' : 'issues found'}`, '', truncateLine(report.summary), '')
  lines.push(`Root: \`${report.root}\``)
  lines.push(`Findings: ${countLabel(report)}`, '')

  if (report.findings.length > 0) {
    lines.push('**Findings**', '')
    for (const finding of report.findings.slice(0, MAX_FINDINGS)) lines.push(formatFinding(finding))
    if (report.findings.length > MAX_FINDINGS) lines.push(`- … ${report.findings.length - MAX_FINDINGS} more finding(s) omitted`)
    lines.push('')
  }

  if (report.files.length > 0) {
    lines.push('**Files**', '')
    for (const file of report.files.slice(0, MAX_FILES)) lines.push(`- \`${file.path}\` — ${file.action}, ${file.bytes} B`)
    if (report.files.length > MAX_FILES) lines.push(`- … ${report.files.length - MAX_FILES} more file(s)`)
    lines.push('')
  }

  const details = renderDetails(report)
  if (details.length > 0) lines.push('**Details**', '', ...details)

  if (report.notes.length > 0) {
    lines.push('**Notes**', '')
    for (const note of report.notes.slice(0, MAX_NOTES)) lines.push(`- ${truncateLine(note)}`)
    lines.push('')
  }

  if (report.nextSteps.length > 0) {
    lines.push('**Next steps**', '')
    for (const step of report.nextSteps.slice(0, MAX_STEPS)) lines.push(`- ${truncateLine(step)}`)
    lines.push('')
  }

  lines.push(`> ${truncateLine(report.copyrightNotice, 400)}`)
  return [{ type: 'text', text: lines.join('\n') }]
}

/** JSON Schema shared by the extension tools; only the `mode` enum differs. */
export function moduleReportSchema(modes: readonly string[]): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['toolVersion', 'ok', 'mode', 'summary', 'root', 'files', 'findings', 'errors', 'warnings', 'infos', 'notes', 'nextSteps'],
    properties: {
      toolVersion: { type: 'string' },
      ok: { type: 'boolean' },
      mode: { type: 'string', enum: [...modes] },
      copyrightNotice: { type: 'string' },
      summary: { type: 'string' },
      root: { type: 'string' },
      files: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string' },
            bytes: { type: 'number' },
            action: { type: 'string', enum: ['created', 'updated', 'unchanged', 'skipped'] },
          },
        },
      },
      findings: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            file: { type: 'string' },
            line: { type: 'number' },
            severity: { type: 'string', enum: ['error', 'warning', 'info'] },
            code: { type: 'string' },
            message: { type: 'string' },
            suggestion: { type: 'string' },
          },
        },
      },
      errors: { type: 'number' },
      warnings: { type: 'number' },
      infos: { type: 'number' },
      notes: { type: 'array', items: { type: 'string' } },
      nextSteps: { type: 'array', items: { type: 'string' } },
      data: { type: 'object' },
      meta: ROUTING_META_SCHEMA,
    },
  }
}
