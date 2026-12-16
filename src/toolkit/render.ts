/**
 * Markdown rendering for `mc_mod_toolkit` reports.
 *
 * The host prints whatever the tool returns, so the job here is to make the
 * report readable in a chat transcript: counts first, then the findings that
 * need action, then mode-specific detail already trimmed upstream.
 */

import type { Finding } from './types.js'
import type { ToolkitReport } from './run.js'
import { ROUTING_META_SCHEMA } from '../registry/routes.js'

const SEVERITY_ORDER: Record<Finding['severity'], number> = { error: 0, warning: 1, info: 2 }
const MAX_FINDINGS = 24
const MAX_FILES = 16
const MAX_NOTES = 10
const MAX_STEPS = 6

function truncateLine(text: string, limit = 240): string {
  const single = text.replace(/\s+/g, ' ').trim()
  return single.length <= limit ? single : `${single.slice(0, limit - 1)}…`
}

function formatFinding(finding: Finding): string {
  const where = finding.file === undefined ? '' : ` \`${finding.file}${finding.line === undefined ? '' : `:${finding.line}`}\``
  const suggestion = finding.suggestion === undefined ? '' : `\n  - fix: ${truncateLine(finding.suggestion)}`
  return `- **[${finding.severity}] ${finding.code}**${where} — ${truncateLine(finding.message)}${suggestion}`
}

function countLabel(report: ToolkitReport): string {
  const parts = [`${report.errors} error(s)`, `${report.warnings} warning(s)`]
  if (report.infos > 0) parts.push(`${report.infos} info`)
  return parts.join(', ')
}

/** Pull the mode-specific payload into a few readable lines. */
function renderDetails(report: ToolkitReport): string[] {
  const data = report.data ?? {}
  const lines: string[] = []
  const mermaid = data.mermaid
  if (typeof mermaid === 'string' && mermaid.trim() !== '') {
    lines.push('```mermaid', mermaid.trim(), '```', '')
  }
  const patches = data.patches
  if (Array.isArray(patches) && patches.length > 0) {
    lines.push('| file:line | before → after | rule |', '| --- | --- | --- |')
    for (const entry of patches.slice(0, 10) as Array<{ file?: string; line?: number; before?: string; after?: string; code?: string }>) {
      const before = truncateLine(String(entry.before ?? ''), 60)
      const after = truncateLine(String(entry.after ?? ''), 60)
      lines.push(`| \`${entry.file ?? ''}:${entry.line ?? 0}\` | \`${before}\` → \`${after}\` | ${entry.code ?? ''} |`)
    }
    if (patches.length > 10) lines.push(`| … | ${patches.length - 10} more patch(es) | |`)
    lines.push('')
  }
  const diagnoses = data.diagnoses
  if (Array.isArray(diagnoses) && diagnoses.length > 0) {
    for (const entry of diagnoses.slice(0, 4) as Array<{ code?: string; summary?: string; confidence?: string; suggestions?: string[] }>) {
      lines.push(`- **${entry.code ?? 'DIAGNOSIS'}** (${entry.confidence ?? 'medium'}) — ${truncateLine(String(entry.summary ?? ''))}`)
      for (const suggestion of (entry.suggestions ?? []).slice(0, 3)) lines.push(`  - ${truncateLine(suggestion)}`)
    }
    lines.push('')
  }
  const missing = data.missing
  if (Array.isArray(missing) && missing.length > 0) {
    lines.push(`Missing assets (${missing.length}):`)
    for (const entry of missing.slice(0, 12) as Array<{ reference?: string; file?: string; line?: number }>) {
      lines.push(`- \`${entry.reference ?? ''}\` referenced at \`${entry.file ?? ''}:${entry.line ?? 0}\``)
    }
    lines.push('')
  }
  const types = data.types
  if (Array.isArray(types) && types.length > 0) {
    lines.push('| type | kind | members | file |', '| --- | --- | --- | --- |')
    for (const entry of types.slice(0, 15) as Array<{ name?: string; packageName?: string; kind?: string; members?: number; file?: string }>) {
      lines.push(`| \`${entry.packageName ?? ''}.${entry.name ?? ''}\` | ${entry.kind ?? ''} | ${entry.members ?? 0} | \`${entry.file ?? ''}\` |`)
    }
    lines.push('')
  }
  const mods = data.mods
  if (Array.isArray(mods) && mods.length > 0) {
    const ids = (mods as Array<{ id?: string; version?: string }>).slice(0, 12).map((mod) => `${mod.id ?? '?'} ${mod.version ?? ''}`.trim())
    lines.push(`Mods in the log: ${ids.join(', ')}${mods.length > 12 ? ` … (+${mods.length - 12})` : ''}`, '')
  }
  const markdownPath = data.markdownPath ?? data.changelogPath
  if (typeof markdownPath === 'string') lines.push(`Written: \`${markdownPath}\``, '')
  return lines
}

export function renderToolkitReport(_args: Record<string, unknown>, value: unknown): Array<{ type: 'text'; text: string }> {
  const report = value as ToolkitReport
  const lines: string[] = []
  const headline = `### ${report.mode} · ${report.ok ? 'ok' : 'issues found'}`
  lines.push(headline, '', truncateLine(report.summary), '')
  lines.push(`Project: \`${report.root}\``)
  lines.push(`Findings: ${countLabel(report)}`, '')

  if (report.findings.length > 0) {
    const sorted = [...report.findings].sort((left, right) => SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity])
    lines.push('**Findings**', '')
    for (const finding of sorted.slice(0, MAX_FINDINGS)) lines.push(formatFinding(finding))
    if (sorted.length > MAX_FINDINGS) lines.push(`- … ${sorted.length - MAX_FINDINGS} more finding(s) omitted`)
    lines.push('')
  }

  if (report.files.length > 0) {
    lines.push('**Files**', '')
    for (const file of report.files.slice(0, MAX_FILES)) {
      lines.push(`- \`${file.path}\` — ${file.action}, ${file.bytes} B`)
    }
    if (report.files.length > MAX_FILES) lines.push(`- … ${report.files.length - MAX_FILES} more file(s)`)
    lines.push('')
  }

  const details = renderDetails(report)
  if (details.length > 0) {
    lines.push('**Details**', '', ...details)
  }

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

/** JSON Schema for the structured report the tool returns. */
export const toolkitReportSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'mode', 'summary', 'root', 'files', 'findings', 'errors', 'warnings', 'infos', 'notes', 'nextSteps'],
  properties: {
    ok: { type: 'boolean' },
    mode: {
      type: 'string',
      enum: ['migrate', 'splitmerge', 'junittest', 'logs', 'assets', 'textures', 'api', 'format', 'toml', 'changelog', 'packcheck', 'gradledeps', 'rename', 'langcheck', 'arch'],
    },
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
} as const
