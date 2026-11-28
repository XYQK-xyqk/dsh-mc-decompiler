/**
 * `mode: "pipeline"` — run several read-only stages and merge them into one
 * overview.
 *
 * Each stage is an ordinary tool call made through the same parsers and
 * runners the dedicated tools use, so a pipeline can never drift from what
 * `mc_mod_audit` or `mc_mod_forward` would report for the same input. The
 * overview keeps every stage summary, merges the findings (prefixed with the
 * stage that produced them) and, when a workspace is active, attaches the
 * whole run as a report so the next session can pick it up.
 */

import { stat } from 'node:fs/promises'
import { dirname } from 'node:path'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { DecompileError, throwIfAborted } from '../core/errors.js'
import { detectLoader, hashFile, readModMetadata, summarizeJar } from '../core/loader.js'
import { extractMixins } from '../core/mixin.js'
import { scanPreflight } from '../core/preflight.js'
import { ZipArchive } from '../core/zip.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { runAudit } from '../audit/run.js'
import { parseAuditArgs } from '../audit/schema.js'
import type { AuditMode } from '../audit/types.js'
import { runForward } from '../forward/run.js'
import { parseForwardArgs } from '../forward/schema.js'
import type { ForwardMode } from '../forward/types.js'
import { findWorkspace, readIndex, storeText, writeIndex, type WorkspaceRecord } from './store.js'
import type { WorkspaceToolArgs } from './schema.js'

export type PipelinePreset = 'audit-full' | 'release-full'

export interface PipelineContext {
  signal?: AbortSignal
  auditEnabled: boolean
  forwardEnabled: boolean
}

export interface PipelineStageResult {
  stage: string
  tool: 'decompiler' | 'audit' | 'forward'
  mode: string
  ok: boolean
  skipped?: boolean
  summary: string
  findings: ModuleFinding[]
  durationMs: number
}

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

function touch(record: WorkspaceRecord): void {
  record.updatedAt = new Date().toISOString()
}

/** Map a preflight risk level onto the module finding scale. */
function riskSeverity(level: 'low' | 'medium' | 'high'): ModuleFinding['severity'] {
  if (level === 'high') return 'error'
  if (level === 'medium') return 'warning'
  return 'info'
}

async function preflightStage(jarPath: string, signal?: AbortSignal): Promise<PipelineStageResult> {
  const started = Date.now()
  throwIfAborted(signal, 'The preflight stage')
  const info = await stat(jarPath)
  const sha256 = await hashFile(jarPath)
  const archive = await ZipArchive.open(jarPath)
  try {
    throwIfAborted(signal, 'The preflight stage')
    const summary = await summarizeJar(archive, jarPath, info.size, sha256)
    const loader = await detectLoader(archive)
    const metadata = await readModMetadata(archive, loader.type)
    const mixins = await extractMixins(archive, metadata?.declaredMixinConfigs ?? [])
    const preflight = await scanPreflight({ summary, loader, metadata, mixins, archive })
    const findings = preflight.risks.map((risk) =>
      finding(riskSeverity(risk.level), risk.code, risk.message, {
        suggestion: preflight.recommendation[0],
      }),
    )
    const verdict = preflight.zipOk ? 'zip ok' : 'zip damaged'
    return {
      stage: 'preflight',
      tool: 'decompiler',
      mode: 'preflight',
      ok: preflight.zipOk,
      summary: String(preflight.classCount) + ' class(es), ' + String(preflight.resourceCount) + ' resource(s), loader ' + loader.type + ', ' + verdict + ', ' + String(preflight.risks.length) + ' risk(s)',
      findings,
      durationMs: Date.now() - started,
    }
  } finally {
    await archive.close()
  }
}

async function auditStage(
  mode: AuditMode,
  jarPath: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<PipelineStageResult> {
  const started = Date.now()
  const auditArgs = parseAuditArgs(
    // writeReport stays off: a pipeline must not drop <jar>-audit.md next to the
    // user's jar — everything the pipeline produces lives in the merged overview.
    { mode, jarPath, cwd, iOwnTheRights: true, reportTier: 'summary', writeReport: false },
    { cwd, enabled: true, deep: false },
  )
  const stage = await runAudit(auditArgs, { signal })
  return {
    stage: mode,
    tool: 'audit',
    mode,
    ok: stage.ok,
    summary: stage.summary,
    findings: stage.findings,
    durationMs: Date.now() - started,
  }
}

async function forwardStage(
  mode: ForwardMode,
  root: string,
  cwd: string,
  modId: string | undefined,
  signal?: AbortSignal,
): Promise<PipelineStageResult> {
  const started = Date.now()
  const forwardArgs = parseForwardArgs(
    { mode, cwd, root, modId, reportTier: 'summary' },
    { cwd, enabled: true, engineering: true },
  )
  const stage = await runForward(forwardArgs, { signal })
  return {
    stage: mode,
    tool: 'forward',
    mode,
    ok: stage.ok,
    summary: stage.summary,
    findings: stage.findings,
    durationMs: Date.now() - started,
  }
}

function skippedStage(stage: string, tool: PipelineStageResult['tool'], mode: string, reason: string): PipelineStageResult {
  return { stage, tool, mode, ok: true, skipped: true, summary: 'skipped: ' + reason, findings: [], durationMs: 0 }
}

async function guardStage(
  run: () => Promise<PipelineStageResult>,
  stage: string,
  tool: PipelineStageResult['tool'],
  mode: string,
): Promise<PipelineStageResult> {
  const started = Date.now()
  try {
    return await run()
  } catch (error) {
    const message =
      error instanceof DecompileError
        ? error.code + ': ' + error.message
        : error instanceof Error
          ? error.message
          : String(error)
    return {
      stage,
      tool,
      mode,
      ok: false,
      summary: 'stage failed: ' + message,
      findings: [
        finding('error', 'PIPELINE_STAGE_FAILED', 'the ' + stage + ' stage did not finish: ' + message, {
          suggestion: 'Run that stage on its own to see its full report, then re-run the pipeline.',
        }),
      ],
      durationMs: Date.now() - started,
    }
  }
}

async function attachReport(
  args: WorkspaceToolArgs,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown> | undefined> {
  const index = await readIndex()
  const key = args.name ?? index.active
  if (key === undefined) return undefined
  const target = findWorkspace(index, key)
  if (target === undefined) return undefined
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const name = 'pipeline-' + String(payload.preset ?? 'run') + '-' + stamp + '.json'
  const text = JSON.stringify(payload, null, 2)
  if (args.dryRun) return { slug: target.slug, file: name, bytes: Buffer.byteLength(text), dryRun: true }
  const stored = await storeText(target.slug, 'reports', name, text)
  target.reports.push(stored)
  touch(target)
  await writeIndex(index)
  return { slug: target.slug, file: stored.name, bytes: stored.bytes }
}

export async function runPipeline(args: WorkspaceToolArgs, context: PipelineContext): Promise<ModuleReport> {
  const preset: PipelinePreset = args.preset === 'release-full' ? 'release-full' : 'audit-full'
  const target = preset === 'audit-full' ? (args.jarPath ?? '') : (args.root ?? args.cwd)
  const report = makeReport('pipeline', preset === 'audit-full' ? dirname(target) : target, '', COPYRIGHT_NOTICE)

  if (preset === 'audit-full' && target.trim() === '') {
    report.findings.push(finding('error', 'PIPELINE_TARGET_MISSING', 'audit-full needs the jarPath argument'))
    report.summary = 'missing target'
    return finishReport(report)
  }

  const stages: PipelineStageResult[] = []
  if (preset === 'audit-full') {
    if (args.iOwnTheRights !== true) {
      report.findings.push(
        finding('error', 'E_OWNERSHIP_NOT_CONFIRMED', 'the audit stages need iOwnTheRights: true', {
          suggestion: 'Pass iOwnTheRights: true only for jars you wrote or hold a licence to analyse.',
        }),
      )
      report.summary = 'ownership not confirmed'
      return finishReport(report)
    }
    stages.push(await guardStage(() => preflightStage(target, context.signal), 'preflight', 'decompiler', 'preflight'))
    const audits: AuditMode[] = ['obfuscation-pipeline', 'risk-report', 'license-audit']
    for (const mode of audits) {
      if (!context.auditEnabled) {
        stages.push(skippedStage(mode, 'audit', mode, 'the audit module is disabled in the plugin config'))
        continue
      }
      stages.push(await guardStage(() => auditStage(mode, target, args.cwd, context.signal), mode, 'audit', mode))
    }
  } else {
    if (target.trim() === '') {
      report.findings.push(finding('error', 'PIPELINE_TARGET_MISSING', 'release-full needs the root argument (the mod project)'))
      report.summary = 'missing target'
      return finishReport(report)
    }
    const forwards: ForwardMode[] = ['dependency-check', 'recipe-audit', 'cross-platform-precheck', 'release-check']
    for (const mode of forwards) {
      if (!context.forwardEnabled) {
        stages.push(skippedStage(mode, 'forward', mode, 'the forward module is disabled in the plugin config'))
        continue
      }
      stages.push(await guardStage(() => forwardStage(mode, target, args.cwd, args.modId, context.signal), mode, 'forward', mode))
    }
  }

  for (const stage of stages) {
    if (stage.skipped === true) {
      report.notes.push('Stage ' + stage.stage + ' did not run: ' + stage.summary.replace(/^skipped: /, '') + '.')
      continue
    }
    for (const entry of stage.findings) {
      report.findings.push({ ...entry, message: '[' + stage.stage + '] ' + entry.message })
    }
  }

  const ran = stages.filter((stage) => stage.skipped !== true)
  const failed = stages.filter((stage) => stage.skipped !== true && stage.ok !== true)
  const attached = await attachReport(args, {
    preset,
    target,
    generatedAt: new Date().toISOString(),
    stages: stages.map((stage) => ({
      stage: stage.stage,
      tool: stage.tool,
      mode: stage.mode,
      ok: stage.ok,
      skipped: stage.skipped === true,
      summary: stage.summary,
      durationMs: stage.durationMs,
    })),
    findings: report.findings,
  })

  report.summary =
    preset + ': ' + String(ran.length) + '/' + String(stages.length) + ' stage(s) ran' +
    (failed.length > 0 ? ', ' + String(failed.length) + ' with issues' : '') +
    (attached === undefined ? '' : ', attached to ' + String(attached.slug))
  report.data = {
    preset,
    target,
    stages: stages.map((stage) => ({
      stage: stage.stage,
      tool: stage.tool,
      mode: stage.mode,
      ok: stage.ok,
      skipped: stage.skipped === true,
      summary: stage.summary,
      findings: stage.findings.length,
      durationMs: stage.durationMs,
    })),
    attached,
    tables: [
      {
        title: 'Stages',
        headers: ['stage', 'tool', 'mode', 'result', 'findings', 'ms', 'summary'],
        rows: stages.map((stage) => [
          stage.stage,
          stage.tool,
          stage.mode,
          stage.skipped === true ? 'skipped' : stage.ok ? 'ok' : 'issues',
          String(stage.findings.length),
          String(stage.durationMs),
          stage.summary,
        ]),
      },
    ],
    highlights: stages.map((stage) => ({
      label: stage.stage,
      detail: stage.summary,
      severity: stage.skipped === true ? 'info' : stage.ok ? 'info' : 'error',
    })),
  }

  if (attached === undefined) {
    report.notes.push('No workspace is active, so this run was not attached. Create or switch a workspace to keep it.')
  } else if (attached.dryRun === true) {
    report.notes.push('dryRun: the overview was not written to the workspace store.')
  }
  report.nextSteps.push('Read one stage in full: run that stage on its own with the same target.')
  return finishReport(report)
}
