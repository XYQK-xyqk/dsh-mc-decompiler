/**
 * One envelope for all seven tools' reports.
 *
 * Before v3.0.0 the audit/forward/toolkit/bridge/workspace/author tools returned
 * a `ModuleReport` (`ok`, `mode`, `summary`, `findings`, `data`, `nextSteps`) and
 * `decompile_mc_mod_jar` returned a `DecompileReport` (`ok`, `mode`, `jar`,
 * `preflight`, `output`, `warnings`, `nextSteps`) — two shapes with the same
 * intent, so an agent that learned one had to learn the other, and `toSarifLog`
 * could only consume one of them.
 *
 * This file does **not** reshape the producers. `src/tool/execute.ts` has 24
 * mode branches and 3685 lines; rewriting each branch's return value would be a
 * large mechanical change with a small benefit. Instead the envelope is built at
 * the edge: the native report is preserved whole under `data.native`, and the
 * fields the envelope guarantees are derived from it.
 *
 * Derived, not invented: every finding this file produces for the decompiler is
 * a restatement of something the native report already said (`warnings`,
 * `preflight.risks`, `risks.findings`, `signature` mismatches, a failed
 * `output`). Nothing is added that a reader could not find in `data.native`.
 */

import type { DecompileReport } from '../types.js'
import type { ModuleFinding, ModuleReport, ModuleSeverity } from './module.js'
import { PLUGIN_VERSION } from './version.js'
import type { RoutingMeta } from '../registry/routes.js'

export const TOOL_NAMES = [
  'decompile_mc_mod_jar',
  'mc_mod_audit',
  'mc_mod_forward',
  'mc_mod_toolkit',
  'mc_mod_bridge',
  'mc_mod_workspace',
  'author_mc_mod_code',
] as const

export type ToolName = (typeof TOOL_NAMES)[number]

export interface ReportEnvelope {
  /** `PLUGIN_VERSION`; a test compares it with `package.json`. */
  toolVersion: string
  tool: ToolName
  ok: boolean
  mode: string
  summary: string
  findings: ModuleFinding[]
  /** The tool's own report, whole, under `native`. */
  data: Record<string, unknown>
  nextSteps: string[]
  copyrightNotice: string
  notes: string[]
  /** Present only when the v4.0.0 routing middleware auto-forwarded this call. */
  meta?: RoutingMeta
}

function isModuleReport(report: ModuleReport | DecompileReport): report is ModuleReport {
  // `files` exists only on `ModuleReport`; a decompiler report has `warnings` as
  // strings and never a file list.
  return Array.isArray((report as ModuleReport).files)
}

/**
 * A one-paragraph summary derived from whichever report came in.
 *
 * The decompiler already writes a `summary` only in some modes, so the envelope
 * states the invariant part — what was read and what came out — rather than
 * copying an absent field.
 */
function summaryOf(report: ModuleReport | DecompileReport): string {
  if (isModuleReport(report)) return report.summary
  const parts: string[] = [`${report.mode} on ${report.jar?.path ?? 'a jar'}`]
  if (report.preflight !== undefined) {
    parts.push(`${report.preflight.classCount} class(es), ${report.preflight.entryCount} entry(ies)`)
  }
  if (report.output !== undefined) {
    parts.push(`${report.output.filesWritten} file(s) written in ${report.output.durationMs} ms`)
  }
  const counts = `${report.warnings.length} warning(s)`
  parts.push(counts)
  return parts.join('; ')
}

function preflightLevelToSeverity(level: 'low' | 'medium' | 'high'): ModuleSeverity {
  if (level === 'high') return 'error'
  if (level === 'medium') return 'warning'
  return 'info'
}

/**
 * Findings for a decompiler report.
 *
 * Ordered so the caller sees the reason a run failed first (a non-zero
 * decompiler exit is the most actionable thing in the report), then the graded
 * risks, then the plain warnings.
 */
function findingsOfDecompileReport(report: DecompileReport): ModuleFinding[] {
  const findings: ModuleFinding[] = []

  if (report.ok === false || (report.output !== undefined && (report.output.exitCode !== 0 || report.output.timedOut))) {
    const timedOut = report.output?.timedOut === true
    findings.push({
      severity: 'error',
      code: 'DECOMPILE_FAILED',
      message: timedOut
        ? `the decompiler timed out after ${report.output?.durationMs ?? 0} ms`
        : `the decompiler exited with code ${report.output?.exitCode ?? 'unknown'}`,
      suggestion: timedOut
        ? 'Raise timeoutMs, or narrow the run with `only` so one huge class does not hold the whole job.'
        : 'Read data.native.output.logTail for the decompiler\'s own message.',
    })
  }

  for (const risk of report.preflight?.risks ?? []) {
    findings.push({
      severity: preflightLevelToSeverity(risk.level),
      code: risk.code,
      message: risk.message,
    })
  }

  for (const risk of report.risks?.findings ?? []) {
    findings.push({
      severity: preflightLevelToSeverity(risk.severity),
      code: `${risk.category.toUpperCase()}_RISK`,
      message: `${risk.detail === '' ? risk.evidence : risk.detail}`,
      file: risk.className,
      suggestion: risk.method === '' ? undefined : `inspect ${risk.className}.${risk.method} (${risk.kind})`,
    })
  }

  const signature = report.signature
  if (signature !== undefined) {
    const changed = [...signature.modifiedEntries, ...signature.missingEntries]
    if (changed.length > 0) {
      findings.push({
        severity: 'warning',
        code: 'SIGNATURE_ENTRY_CHANGED',
        message: `${changed.length} entry(ies) do not match the jar signature: ${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ', …' : ''}`,
        suggestion: 'A repacked jar breaks its own signature; downstream signature checks will reject it.',
      })
    }
  }

  for (const warning of report.warnings) {
    findings.push({ severity: 'info', code: 'DECOMPILE_WARNING', message: warning })
  }

  return findings
}

/**
 * Build the envelope. `notes` is the caller's list (deprecation notes, mode
 * caveats) and is copied, not merged, so the caller decides their order.
 */
export function toEnvelope(
  report: ModuleReport | DecompileReport,
  tool: ToolName,
  notes: readonly string[] = [],
): ReportEnvelope {
  if (isModuleReport(report)) {
    return {
      toolVersion: PLUGIN_VERSION,
      tool,
      ok: report.ok,
      mode: report.mode,
      summary: summaryOf(report),
      findings: report.findings,
      data: {
        native: report,
        root: report.root,
        files: report.files,
        counts: { errors: report.errors, warnings: report.warnings, infos: report.infos },
        ...(report.data ?? {}),
      },
      nextSteps: report.nextSteps,
      copyrightNotice: report.copyrightNotice,
      notes: [...report.notes, ...notes],
    }
  }

  // A decompiler report keeps its sections at the top level (`preflight`,
  // `structure`, `output`, …), so an envelope there is the report itself plus the
  // seven guaranteed fields — not the report nested under `data`.
  //
  // Nesting was the first design: `data.native` would hold the whole report. It
  // was dropped because the same multi-hundred-kilobyte object would then appear
  // twice in the JSON (once inside, once where the renderer and every existing
  // caller reads it), and because the fields an envelope promises were already
  // there. `data` stays for genuinely new mode-specific extras.
  return {
    ...report,
    toolVersion: PLUGIN_VERSION,
    tool,
    summary: summaryOf(report),
    findings: findingsOfDecompileReport(report),
    // `data` must not alias `report`; an envelope is a snapshot.
    data: {},
    notes: [...(report.notes ?? []), ...notes],
  }
}
/**
 * The decompiler's envelope, typed so callers keep the native sections.
 *
 * `toEnvelope` returns the seven guaranteed fields; this one says "and the jar,
 * the preflight, the output, all still here", because for this tool they are at
 * the top level rather than under `data`.
 */
export function envelopDecompileReport(
  report: DecompileReport,
  notes: readonly string[] = [],
): ReportEnvelope & DecompileReport {
  return toEnvelope(report, 'decompile_mc_mod_jar', notes) as ReportEnvelope & DecompileReport
}

/**
 * The authoring tool's report, in the same envelope.
 *
 * `AuthoringReport` grew on its own (a `target`, an `outputDir`, a `style`, the
 * scaffolded files, an optional `checks` block) and never had a `summary` or a
 * `findings` list: its warnings were strings. v3.0.0 gives it the seven fields
 * every tool reports, derived from what it already had — the check findings when
 * the mode ran `check`, and one info finding per warning otherwise.
 */
export function envelopAuthoringReport(
  report: {
    ok: boolean
    mode: string
    copyrightNotice: string
    outputDir: string
    warnings: string[]
    nextSteps: string[]
    files: readonly unknown[]
    checks?: { findings?: ReadonlyArray<{ severity?: string; code?: string; message?: string; file?: string; line?: number; suggestion?: string }> }
  },
  notes: readonly string[] = [],
): ReportEnvelope {
  const checkFindings: ModuleFinding[] = []
  for (const finding of report.checks?.findings ?? []) {
    const severity = finding.severity === 'error' || finding.severity === 'warning' ? finding.severity : 'info'
    checkFindings.push({
      severity,
      code: finding.code ?? 'CHECK',
      message: finding.message ?? '',
      ...(finding.file === undefined ? {} : { file: finding.file }),
      ...(finding.line === undefined ? {} : { line: finding.line }),
      ...(finding.suggestion === undefined ? {} : { suggestion: finding.suggestion }),
    })
  }
  const findings: ModuleFinding[] = [
    ...checkFindings,
    ...report.warnings.map((warning) => ({ severity: 'info' as const, code: 'AUTHORING_WARNING', message: warning })),
  ]
  const errors = findings.filter((finding) => finding.severity === 'error').length
  // The native fields stay at the top level: the authoring report's own readers
  // (`renderAuthorReport`, the scaffold tests) read `target` and `files`, and a
  // v3.0.0 envelope adds fields rather than hiding the ones that were there.
  return {
    ...report,
    toolVersion: PLUGIN_VERSION,
    tool: 'author_mc_mod_code',
    ok: report.ok && errors === 0,
    mode: report.mode,
    summary: `${report.mode} into ${report.outputDir}: ${report.files.length} file(s), ${findings.length} finding(s)`,
    findings,
    data: {},
    nextSteps: report.nextSteps,
    copyrightNotice: report.copyrightNotice,
    notes: [...notes],
  } as ReportEnvelope
}
