/**
 * Markdown rendering for authoring reports.
 */

import type { AuthoringReport } from './run.js'

function bytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

function truncateList(items: string[], limit: number, label: string): string[] {
  if (items.length <= limit) return items
  return [...items.slice(0, limit), `- … ${items.length - limit} more ${label}`]
}

export const authorReportSchema = {
  type: 'object',
  additionalProperties: true,
  required: ['toolVersion', 'tool', 'ok', 'mode', 'summary', 'findings', 'data', 'nextSteps'],
  properties: {
    toolVersion: { type: 'string' },
    tool: { type: 'string' },
    ok: { type: 'boolean' },
    summary: { type: 'string', description: 'One line: what this run did.' },
    findings: { type: 'array', description: 'Normalised findings: severity, code, message, and where it applies.' },
    data: { type: 'object' },
    mode: { type: 'string', enum: ['scaffold', 'snippet', 'check', 'docs'] },
    copyrightNotice: { type: 'string' },
    target: {
      type: 'object',
      properties: {
        loader: { type: 'string' },
        mcVersion: { type: 'string' },
        label: { type: 'string' },
        javaVersion: { type: 'number' },
        loaderVersion: { type: 'string' },
      },
    },
    outputDir: { type: 'string' },
    style: { type: 'object' },
    files: { type: 'array' },
    checks: { type: 'object' },
    docs: { type: 'object' },
    gradleCommands: { type: 'array' },
    warnings: { type: 'array' },
    nextSteps: { type: 'array' },
    meta: ROUTING_META_SCHEMA,
  },
} as const

export function renderAuthorReport(_args: Record<string, any>, value: AuthoringReport): Array<{ type: string; text: string }> {
  const lines: string[] = [
    `### author_mc_mod_code · ${value.mode} · ${value.target.label}`,
    '',
    `**Target** ${value.target.loader} ${value.target.mcVersion} · Java ${value.target.javaVersion} · loader ${value.target.loaderVersion}`,
    `**Output** ${value.outputDir}`,
  ]

  if (value.style !== undefined) {
    lines.push(`**Style** ${value.style.indent} · ${value.style.sampled} file(s) sampled · ${value.style.note}`)
  }

  if (value.files.length > 0) {
    lines.push('', '**Files**')
    for (const file of value.files.slice(0, 24)) {
      lines.push(`- \`${file.path}\`${file.skipped === true ? ' *(kept)*' : ` — ${bytes(file.bytes)}`}`)
    }
    if (value.files.length > 24) lines.push(`- … ${value.files.length - 24} more file(s)`)
  }

  if (value.checks !== undefined) {
    const checks = value.checks
    lines.push(
      '',
      `**Checks** ${checks.errors} error(s), ${checks.warnings} warning(s), ${checks.infos} info in ${checks.filesChecked} file(s)`,
    )
    for (const finding of checks.findings.slice(0, 20)) {
      lines.push(`- [${finding.severity}] ${finding.file}:${finding.line} — ${finding.message}`, `  - fix: ${finding.suggestion}`)
    }
    if (checks.findings.length > 20) lines.push(`- … ${checks.findings.length - 20} more finding(s)`)
    if (checks.skipped.length > 0) lines.push(`- skipped: ${checks.skipped.slice(0, 6).join(', ')}`)
  }

  if (value.docs !== undefined) {
    lines.push('', '**Docs**')
    if (value.docs.written.length > 0) lines.push(`- written: ${value.docs.written.join(', ')}`)
    if (value.docs.kept.length > 0) lines.push(`- kept: ${value.docs.kept.join(', ')}`)
    lines.push(`- registry entries: ${value.docs.entries.length}`)
    for (const row of value.docs.entries.slice(0, 12)) {
      lines.push(`  - ${row.registry} \`${row.id}\` (${row.field})`)
    }
  }

  if (value.gradleCommands.length > 0) {
    lines.push('', '**Gradle**')
    for (const command of value.gradleCommands) lines.push(`- \`${command}\``)
  }

  if (value.warnings.length > 0) {
    lines.push('', '**Warnings**')
    for (const warning of truncateList(value.warnings, 12, 'warning(s)')) lines.push(warning.startsWith('- ') ? warning : `- ${warning}`)
  }

  if (value.nextSteps.length > 0) {
    lines.push('', '**Next steps**')
    for (const step of truncateList(value.nextSteps, 8, 'step(s)')) lines.push(step.startsWith('- ') ? step : `- ${step}`)
  }

  lines.push('', `> ${value.copyrightNotice}`)
  return [{ type: 'text', text: lines.join('\n') }]
}
import { ROUTING_META_SCHEMA } from '../registry/routes.js'
