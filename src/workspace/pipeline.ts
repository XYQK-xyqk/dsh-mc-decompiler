/**
 * `mode: "pipeline"` — the declarative workflow engine.
 *
 * A workflow is data (see `workflows.ts`): accepted target kinds, whether the
 * target is probed first, whether a jar needs ownership consent, and the ordered
 * stage list. This file is the interpreter:
 *
 *   1. resolve the target and, for auto-probed presets, run `autoProbe` on it;
 *   2. reject a target of the wrong kind or a missing ownership confirmation
 *      before any stage runs;
 *   3. when a jar is obfuscated, mount the mapping table (local `mappingsPath`,
 *      or the probe-suggested source for the detected loader) and record whether
 *      it mounted — a failed mount never fabricates success, it becomes a warning
 *      finding and the downstream stages run unmapped;
 *   4. run every stage through the same parser and runner the dedicated tool uses,
 *      so a pipeline can never drift from what `mc_mod_decompile`,
 *      `mc_mod_audit` or `mc_mod_forward` would report for the same input.
 *
 * The overview keeps every stage summary, merges the findings (prefixed with the
 * stage that produced them) and attaches the whole run as a report when a
 * workspace is active.
 */

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeConfig, type PluginConfig } from '../config.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { loadCheckpoint, saveCheckpoint, type CheckpointState } from '../core/checkpoint.js'
import { DecompileError, throwIfAborted } from '../core/errors.js'
import { detectLoader, hashFile, readModMetadata, summarizeJar } from '../core/loader.js'
import { loadMappings, type MappingSource } from '../core/mappings.js'
import { extractMixins } from '../core/mixin.js'
import { scanPreflight } from '../core/preflight.js'
import { ZipArchive } from '../core/zip.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { toSarifLog } from '../common/tiers.js'
import { runAudit } from '../audit/run.js'
import { parseAuditArgs } from '../audit/schema.js'
import type { AuditMode } from '../audit/types.js'
import { FORWARD_TARGETS, isEngineeringMode, suggestForwardTarget, type ForwardMode } from '../forward/types.js'
import { runForward } from '../forward/run.js'
import { parseForwardArgs } from '../forward/schema.js'
import { runBridge } from '../bridge/run.js'
import { parseBridgeArgs } from '../bridge/schema.js'
import type { BridgeMode } from '../bridge/types.js'
import { executeDecompileTool } from '../tool/execute.js'
import type { PreflightReport } from '../types.js'
import { findWorkspace, readIndex, storeText, writeIndex, type WorkspaceRecord } from './store.js'
import type { WorkspaceToolArgs } from './schema.js'
import { autoProbe, publicProbe, resolveProbePath, type AutoProbeResult, type ProbeTargetKind } from './autoprobe.js'
import { evaluateCondition } from './conditions.js'
import {
  normalizeWorkflowDefinition,
  presetsForKind,
  workflowFor,
  type PipelinePreset,
  type WorkflowDefinition,
  type WorkflowStageSpec,
} from './workflows.js'

export type { PipelinePreset } from './workflows.js'

export interface PipelineContext {
  signal?: AbortSignal
  auditEnabled: boolean
  forwardEnabled: boolean
  /** `enableDeepAnalysis` — deep audit stages (e.g. taint-flow) are skipped when not true. */
  deepEnabled?: boolean
  /** `enableEngineering` — engineering forward stages are skipped when explicitly false. */
  engineeringEnabled?: boolean
  /** `enableBridge` — bridge stages are skipped when false. */
  bridgeEnabled?: boolean
  /** `enableIntentRouting` — reserved for the workspace dispatcher's intent route action. */
  intentRoutingEnabled?: boolean
  /** The plugin config, handed to the decompiler stage so both share the same cache and Gradle settings. */
  config?: PluginConfig
  /** Package root (holds vendor/vineflower.jar); derived from this module's location when omitted. */
  pluginRoot?: string
}

export interface PipelineStageResult {
  stage: string
  tool: 'decompiler' | 'audit' | 'forward' | 'bridge'
  mode: string
  ok: boolean
  skipped?: boolean
  /** v4.0.0: the stage failed but onFailure="degrade" let its dependents continue. */
  degraded?: boolean
  /** v4.1.0: restored from a pipeline checkpoint instead of running again. */
  resumed?: boolean
  /** Why a stage was skipped (gate, unmet condition, unresolved input, upstream policy). */
  reason?: string
  /**
   * v4.1.0: a skipped stage is terminal when its own gate or `when` condition
   * decided not to run it (module disabled, target kind not applicable,
   * condition false). Skips caused by a failed upstream stage or an unresolved
   * input are not terminal and may run after the failure is fixed.
   */
  skipTerminal?: boolean
  summary: string
  findings: ModuleFinding[]
  durationMs: number
  /** Extra detail a later stage or the overview wants (a patch path, a written report, ...). */
  data?: Record<string, unknown>
}

/** Outcome of trying to mount a mapping table for an obfuscated jar target. */
export interface PipelineMappingState {
  needed: boolean
  attempted: boolean
  mounted: boolean
  source?: string
  format?: string
  mcVersion?: string
  origin?: string
  stats?: { classes: number; fields: number; methods: number }
  /** Why no mount was attempted (no version, no path, ...). */
  reason?: string
  /** Why the attempted mount failed. */
  error?: string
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

function errorMessage(error: unknown): string {
  return error instanceof DecompileError
    ? error.code + ': ' + error.message
    : error instanceof Error
      ? error.message
      : String(error)
}

/** Map a preflight risk level onto the module finding scale. */
function riskSeverity(level: 'low' | 'medium' | 'high'): ModuleFinding['severity'] {
  if (level === 'high') return 'error'
  if (level === 'medium') return 'warning'
  return 'info'
}

function preflightResult(preflight: PreflightReport, started: number): PipelineStageResult {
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
    summary:
      String(preflight.classCount) +
      ' class(es), ' +
      String(preflight.resourceCount) +
      ' resource(s), loader ' +
      preflight.loader +
      ', ' +
      verdict +
      ', ' +
      String(preflight.risks.length) +
      ' risk(s)',
    findings,
    durationMs: Date.now() - started,
    data: { preflight },
  }
}

async function preflightStage(
  jarPath: string,
  signal?: AbortSignal,
  prebuilt?: PreflightReport,
): Promise<PipelineStageResult> {
  const started = Date.now()
  throwIfAborted(signal, 'The preflight stage')
  if (prebuilt !== undefined) return preflightResult(prebuilt, started)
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
    return preflightResult(preflight, started)
  } finally {
    await archive.close()
  }
}

async function auditStage(
  mode: AuditMode,
  jarPath: string,
  cwd: string,
  signal?: AbortSignal,
  deep = false,
  extra: Readonly<Record<string, unknown>> = {},
): Promise<PipelineStageResult> {
  const started = Date.now()
  const auditArgs = parseAuditArgs(
    // writeReport stays off: a pipeline must not drop <jar>-audit.md next to the
    // user's jar — everything the pipeline produces lives in the merged overview.
    { ...extra, mode, target: jarPath, cwd, iOwnTheRights: true, reportTier: 'summary', writeReport: false },
    { cwd, enabled: true, deep: deep === true },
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
  extra: { target?: string; engineering?: boolean; args?: Readonly<Record<string, unknown>> } = {},
): Promise<PipelineStageResult> {
  const started = Date.now()
  const forwardArgs = parseForwardArgs(
    {
      ...(extra.args ?? {}),
      mode,
      cwd,
      root,
      ...(modId === undefined ? {} : { modId }),
      reportTier: 'summary',
      ...(extra.target === undefined ? {} : { target: extra.target }),
    },
    { cwd, enabled: true, engineering: extra.engineering ?? true },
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
    ...(stage.data === undefined ? {} : { data: stage.data }),
  }
}

async function bridgeStage(
  mode: BridgeMode,
  root: string,
  cwd: string,
  signal?: AbortSignal,
  extra: Readonly<Record<string, unknown>> = {},
): Promise<PipelineStageResult> {
  const started = Date.now()
  const bridgeArgs = parseBridgeArgs(
    { ...extra, mode, cwd, target: root },
    { cwd, enabled: true },
  )
  const stage = await runBridge(bridgeArgs, { signal })
  return {
    stage: mode,
    tool: 'bridge',
    mode,
    ok: stage.ok,
    summary: stage.summary,
    findings: stage.findings,
    durationMs: Date.now() - started,
    ...(stage.data === undefined ? {} : { data: stage.data }),
  }
}

function defaultPluginRoot(): string {
  // Compiled layout: <root>/lib/workspace/pipeline.js → <root>.
  return resolve(dirname(fileURLToPath(import.meta.url)), '../..')
}

/**
 * Decompile stage: runs the same `executeDecompileTool` the decompile tool runs,
 * with the mounted mapping arguments passed through. Used by `reverse-inspect`
 * (and any future workflow whose `stages` include `{ tool: 'decompiler', mode: 'decompile' }`).
 */
export async function decompileStage(
  spec: WorkflowStageSpec,
  jarPath: string,
  args: WorkspaceToolArgs,
  context: PipelineContext,
  mappingArgs: Readonly<Record<string, unknown>>,
  inputs: Readonly<Record<string, unknown>> = {},
): Promise<PipelineStageResult> {
  const started = Date.now()
  throwIfAborted(context.signal, 'The decompile stage')
  const cwd = args.cwd
  const inputOutput = typeof inputs.outputDir === 'string' ? inputs.outputDir : undefined
  const requestedOutput = (args.outputDir ?? inputOutput ?? '').trim()
  const outputDir = requestedOutput !== '' ? resolve(cwd, requestedOutput) : join(cwd, 'decompiled', basename(jarPath.replace(/\.jar$/i, '')))
  const config = context.config ?? normalizeConfig({})
  const raw: Record<string, unknown> = {
    ...inputs,
    mode: 'decompile',
    target: jarPath,
    outputDir,
    iOwnTheRights: true,
    ...(spec.usesMapping === true ? mappingArgs : {}),
    ...(spec.usesMapping === true && Object.keys(mappingArgs).length > 0 ? { renameContent: true } : {}),
    ...(spec.args ?? {}),
  }
  const report = await executeDecompileTool(raw, {
    cwd,
    pluginRoot: context.pluginRoot ?? defaultPluginRoot(),
    config,
    ...(context.signal === undefined ? {} : { signal: context.signal }),
  })
  const findings: ModuleFinding[] = report.warnings.map((message) => finding('warning', 'DECOMPILE_WARNING', message))
  const files = report.output?.filesWritten ?? 0
  const directory = report.output?.directory ?? outputDir
  const mappingText =
    report.mappings === undefined
      ? ''
      : ', mappings ' + report.mappings.source + ' (' + String(report.mappings.classes) + ' class(es) named)'
  return {
    stage: spec.id ?? spec.mode,
    tool: 'decompiler',
    mode: spec.mode,
    ok: report.ok,
    summary:
      'decompiled ' +
      String(files) +
      ' file(s) into ' +
      directory +
      mappingText +
      (report.warnings.length > 0 ? ', ' + String(report.warnings.length) + ' warning(s)' : ''),
    findings,
    durationMs: Date.now() - started,
    data: {
      outputDir: directory,
      filesWritten: files,
      ...(report.mappings === undefined ? {} : { mappings: report.mappings }),
    },
  }
}

/**
 * Any other decompiler mode (structure, mixin, resources, …) run through the
 * same `executeDecompileTool` entry; used by custom workflows.
 */
async function decompilerModeStage(
  spec: WorkflowStageSpec,
  jarPath: string,
  args: WorkspaceToolArgs,
  context: PipelineContext,
  mappingArgs: Readonly<Record<string, unknown>>,
  inputs: Readonly<Record<string, unknown>>,
): Promise<PipelineStageResult> {
  const started = Date.now()
  throwIfAborted(context.signal, 'The decompiler stage')
  const config = context.config ?? normalizeConfig({})
  const raw: Record<string, unknown> = {
    ...inputs,
    mode: spec.mode,
    target: jarPath,
    iOwnTheRights: true,
    ...(spec.usesMapping === true ? mappingArgs : {}),
    ...(spec.args ?? {}),
  }
  const report = await executeDecompileTool(raw, {
    cwd: args.cwd,
    pluginRoot: context.pluginRoot ?? defaultPluginRoot(),
    config,
    ...(context.signal === undefined ? {} : { signal: context.signal }),
  })
  const warnings = Array.isArray(report.warnings) ? report.warnings : []
  const findings: ModuleFinding[] = warnings.map((message) => finding('warning', 'DECOMPILE_WARNING', message))
  const files = report.output?.filesWritten
  return {
    stage: spec.id ?? spec.mode,
    tool: 'decompiler',
    mode: spec.mode,
    ok: report.ok,
    summary:
      'mode "' + spec.mode + '" ' + (report.ok ? 'finished' : 'reported issues') +
      (files === undefined ? '' : ' (' + String(files) + ' file(s) written)') +
      (warnings.length > 0 ? ', ' + String(warnings.length) + ' warning(s)' : ''),
    findings,
    durationMs: Date.now() - started,
    ...(report.output === undefined ? {} : { data: { output: report.output } }),
  }
}

/**
 * fix-loop: the read-only stages above only describe what is wrong. This stage
 * turns their findings into reviewable hunks - it writes them to a temp report
 * (refactor-patch reads a report file, never a live object) and runs
 * `refactor-patch` in `autofix` mode, so the patch lands in the project and the
 * overview can point at it.
 */
async function fixLoopStage(
  root: string,
  cwd: string,
  modId: string | undefined,
  findings: readonly ModuleFinding[],
  signal?: AbortSignal,
): Promise<PipelineStageResult> {
  const started = Date.now()
  throwIfAborted(signal, 'The fix-loop stage')
  const directory = await mkdtemp(join(tmpdir(), 'dsh-fix-loop-'))
  const reportPath = join(directory, 'findings.json')
  const reparsed = findings.map((entry) => ({
    ...(entry.file === undefined ? {} : { file: entry.file }),
    ...(entry.line === undefined ? {} : { line: entry.line }),
    severity: entry.severity,
    code: entry.code,
    message: entry.message,
    ...(entry.suggestion === undefined ? {} : { suggestion: entry.suggestion }),
  }))
  await writeFile(reportPath, JSON.stringify({ mode: 'fix-loop', root, findings: reparsed }, null, 2) + '\n', 'utf8')
  const forwardArgs = parseForwardArgs(
    { mode: 'refactor-patch', cwd, root, modId, reportPath, patchMode: 'autofix' as const, reportTier: 'summary' as const, write: true },
    { cwd, enabled: true, engineering: true },
  )
  const stage = await runForward(forwardArgs, { signal })
  return {
    stage: 'refactor-patch',
    tool: 'forward',
    mode: 'refactor-patch',
    ok: stage.ok,
    summary: stage.summary,
    findings: stage.findings,
    durationMs: Date.now() - started,
    data: { reportPath, ...(stage.data ?? {}) },
  }
}

function skippedStage(
  stage: string,
  tool: PipelineStageResult['tool'],
  mode: string,
  reason: string,
  terminal = false,
): PipelineStageResult {
  return {
    stage,
    tool,
    mode,
    ok: true,
    skipped: true,
    reason,
    ...(terminal ? { skipTerminal: true } : {}),
    summary: 'skipped: ' + reason,
    findings: [],
    durationMs: 0,
  }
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
    const message = errorMessage(error)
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

/**
 * Mount the mapping table an obfuscated jar needs, before any downstream stage.
 *
 * Honest outcomes only: when no mount was attempted or the mount failed, the
 * state says so (`reason` / `error`) and nothing is injected into stage args —
 * the engine never invents a mapping table or claims one is mounted.
 */
async function mountMapping(
  probe: AutoProbeResult,
  args: WorkspaceToolArgs,
  context: PipelineContext,
): Promise<{ state: PipelineMappingState | undefined; stageArgs: Record<string, unknown> }> {
  if (probe.kind !== 'jar') return { state: undefined, stageArgs: {} }
  if (!probe.obfuscation.needsMapping) {
    return {
      state: { needed: false, attempted: false, mounted: false, ...(probe.suggestedMappingSource === null ? {} : { source: probe.suggestedMappingSource }) },
      stageArgs: {},
    }
  }

  const cwd = args.cwd
  const requestedPath = (args.mappingsPath ?? '').trim()
  const chosenSource = (args.mappingsSource ?? '').trim()
  let source: MappingSource
  let path: string | undefined
  if (requestedPath !== '') {
    source = 'file'
    path = resolveProbePath(requestedPath, cwd)
  } else if (chosenSource !== '' && chosenSource !== 'auto') {
    source = chosenSource as MappingSource
  } else {
    source = probe.suggestedMappingSource ?? 'mojang'
  }
  const requestedVersion = (args.mcVersion ?? '').trim()
  const mcVersion = requestedVersion !== '' ? requestedVersion : probe.mcVersion ?? undefined

  const baseState: PipelineMappingState = { needed: true, attempted: false, mounted: false, source }
  if (source !== 'file' && (mcVersion === undefined || mcVersion === '')) {
    return { state: { ...baseState, reason: 'Minecraft version is unknown; pass mcVersion or mappingsPath' }, stageArgs: {} }
  }
  if (source === 'file' && path === undefined) {
    return { state: { ...baseState, reason: 'mappingsSource "file" needs mappingsPath' }, stageArgs: {} }
  }
  throwIfAborted(context.signal, 'The mapping mount')
  const config = context.config
  try {
    const table = await loadMappings({
      source,
      ...(mcVersion === undefined || mcVersion === '' ? {} : { mcVersion }),
      ...(path === undefined ? {} : { path }),
      ...(config === undefined
        ? {}
        : {
            cacheDir: config.cacheDir.trim() === '' ? undefined : config.cacheDir,
            cacheMaxAgeDays: config.cacheMaxAgeDays,
            cacheMaxBytes: config.cacheMaxMb > 0 ? config.cacheMaxMb * 1024 * 1024 : 0,
          }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    })
    const state: PipelineMappingState = {
      needed: true,
      attempted: true,
      mounted: true,
      source: table.source,
      format: table.format,
      origin: table.origin,
      ...(table.mcVersion ?? mcVersion ? { mcVersion: table.mcVersion ?? mcVersion } : {}),
      stats: { classes: table.stats.classes, fields: table.stats.fields, methods: table.stats.methods },
    }
    const stageArgs: Record<string, unknown> = {
      mappingsSource: table.source === 'file' ? 'file' : table.source,
      ...(path === undefined ? {} : { mappingsPath: path }),
      ...(mcVersion === undefined || mcVersion === '' ? {} : { mcVersion }),
    }
    return { state, stageArgs }
  } catch (error) {
    return { state: { ...baseState, attempted: true, error: errorMessage(error) }, stageArgs: {} }
  }
}

/**
 * Outcome of trying to file the overview in a workspace. "Nothing attached" has two
 * different causes and the report must not merge them: no workspace is active at all,
 * or `name` pointed at one that is not in the store. The old single `undefined` made
 * the second case claim "No workspace is active" while a workspace plainly was.
 */
type AttachAttempt =
  | { ok: true; slug: string; file: string; bytes: number; dryRun?: boolean }
  | { ok: false; reason: 'no-active' }
  | { ok: false; reason: 'not-found'; name: string; active?: string }

async function attachReport(
  args: WorkspaceToolArgs,
  payload: Record<string, unknown>,
): Promise<AttachAttempt> {
  const index = await readIndex()
  const key = args.name ?? index.active
  if (key === undefined) return { ok: false, reason: 'no-active' }
  const target = findWorkspace(index, key)
  if (target === undefined) return { ok: false, reason: 'not-found', name: key, active: index.active }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const name = 'pipeline-' + String(payload.preset ?? 'run') + '-' + stamp + '.json'
  const text = JSON.stringify(payload, null, 2)
  if (args.dryRun) return { ok: true, slug: target.slug, file: name, bytes: Buffer.byteLength(text), dryRun: true }
  const stored = await storeText(target.slug, 'reports', name, text)
  target.reports.push(stored)
  touch(target)
  await writeIndex(index)
  return { ok: true, slug: target.slug, file: stored.name, bytes: stored.bytes }
}

function lookupScopePath(scope: Record<string, unknown>, path: string): unknown {
  let cursor: unknown = scope
  for (const part of path.split('.')) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') return undefined
    cursor = (cursor as Record<string, unknown>)[part]
  }
  return cursor
}

interface TraceEntry {
  step: number
  id: string
  tool: string
  mode: string
  status: 'ran' | 'failed' | 'degraded' | 'skipped' | 'resumed'
  ok: boolean
  skipped: boolean
  degraded: boolean
  reason?: string
  needs: string[]
  onFailure: string
  when?: string
  durationMs: number
  summary: string
  startedAt: string
}

interface PipelineCheckpointPayload {
  version: 1
  fingerprint: string
  target: string
  workflow: { id: string; title: string; custom: boolean }
  results: Record<string, PipelineStageResult>
  trace: TraceEntry[]
}

interface SarifExportState {
  requested: string
  path: string
  written: boolean
  dryRun: boolean
  results: number
  rules: number
  error?: string
}

/**
 * Identity of a pipeline run for resume purposes: the normalised workflow
 * (stages, edges, conditions, policy, inputs and arguments), the probed target
 * (including the jar hash when one exists) and the options that change what a
 * stage reads. A checkpoint may only be continued when all of it still matches.
 */
function pipelineFingerprint(
  definition: WorkflowDefinition,
  specs: ReadonlyArray<WorkflowStageSpec & { id: string }>,
  args: WorkspaceToolArgs,
  targetIdentity: Record<string, unknown>,
  cwd: string,
): string {
  const signature = {
    workflow: {
      id: definition.id,
      custom: definition.custom === true,
      probe: definition.probe,
      accepts: [...definition.accepts],
      requiresOwnership: definition.requiresOwnership,
      stages: specs.map((spec) => ({
        id: spec.id,
        tool: spec.tool,
        mode: spec.mode,
        needs: [...(spec.needs ?? [])],
        when: spec.when ?? null,
        onFailure: spec.onFailure ?? 'continue',
        targets: spec.targets === undefined ? null : [...spec.targets],
        deep: spec.deep === true,
        usesMapping: spec.usesMapping === true,
        usesForwardTarget: spec.usesForwardTarget === true,
        patchFromFindings: spec.patchFromFindings === true,
        args: spec.args ?? null,
        inputs: spec.inputs ?? null,
      })),
    },
    target: targetIdentity,
    options: {
      cwd: resolve(cwd),
      mappingsPath: args.mappingsPath ?? null,
      mappingsSource: args.mappingsSource ?? null,
      mcVersion: args.mcVersion ?? null,
      loader: args.loader ?? null,
      modId: args.modId ?? null,
      outputDir: args.outputDir ?? null,
    },
  }
  return createHash('sha256').update(JSON.stringify(signature)).digest('hex')
}

function restorePipelineResults(
  payload: unknown,
  specs: ReadonlyArray<{ id: string }>,
): Record<string, PipelineStageResult> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return {}
  const results = (payload as Record<string, unknown>).results
  if (typeof results !== 'object' || results === null || Array.isArray(results)) return {}
  const known = new Set(specs.map((spec) => spec.id))
  const restored: Record<string, PipelineStageResult> = {}
  for (const [id, raw] of Object.entries(results as Record<string, unknown>)) {
    if (!known.has(id) || typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
    const record = raw as Partial<PipelineStageResult>
    if (record.ok !== true || record.skipped === true) continue
    if (
      typeof record.tool !== 'string' ||
      typeof record.mode !== 'string' ||
      typeof record.summary !== 'string' ||
      typeof record.durationMs !== 'number' ||
      !Array.isArray(record.findings)
    ) {
      continue
    }
    restored[id] = {
      ...(record as PipelineStageResult),
      stage: id,
      ok: true,
      skipped: false,
      degraded: false,
      resumed: true,
      durationMs: 0,
    }
  }
  return restored
}

function quoteForwardTargets(targets: readonly string[]): string {
  return targets.map((target) => `"${target}"`).join(', ')
}

function forwardTargetPair(target: string): { loader: string; mcVersion: string } {
  const separator = target.indexOf(' ')
  if (separator < 0) return { loader: target, mcVersion: '' }
  return { loader: target.slice(0, separator), mcVersion: target.slice(separator + 1) }
}

function describeForwardTargetSuggestion(loader: string | null, mcVersion: string | null): { short?: string; full: string } {
  const suggestion = suggestForwardTarget(loader, mcVersion)
  const fallback =
    'or run the stage without usesForwardTarget and pass an explicit supported target in args.target.'
  const choices = quoteForwardTargets(suggestion.choices)
  if (suggestion.nearest !== null) {
    const pair = forwardTargetPair(suggestion.nearest)
    const others = suggestion.choices.filter((entry) => entry !== suggestion.nearest)
    const othersClause =
      others.length > 0
        ? `other supported ${pair.loader} targets in FORWARD_TARGETS: ${quoteForwardTargets(others)}`
        : `the only supported ${pair.loader} target in FORWARD_TARGETS is "${suggestion.nearest}"`
    return {
      short: `nearest supported target: "${suggestion.nearest}" (pass loader="${pair.loader}", mcVersion="${pair.mcVersion}" to override autoProbe)`,
      full:
        `nearest supported target: "${suggestion.nearest}"; pass loader="${pair.loader}", mcVersion="${pair.mcVersion}" to override autoProbe ` +
        `(${othersClause}); ${fallback}`,
    }
  }
  if (suggestion.knownLoader) {
    const normalizedLoader = (loader ?? '').trim().toLowerCase()
    const pairs = suggestion.choices
      .map((target) => {
        const pair = forwardTargetPair(target)
        return `loader="${pair.loader}", mcVersion="${pair.mcVersion}"`
      })
      .join(' | ')
    return {
      full:
        `supported ${normalizedLoader} targets in FORWARD_TARGETS: ${choices}; ` +
        `pass one of ${pairs} to override autoProbe; ${fallback}`,
    }
  }
  const rawLoader = (loader ?? '').trim()
  const loaderClause = rawLoader === '' ? '' : `loader "${rawLoader}" is not modeled by FORWARD_TARGETS; `
  const example = suggestion.choices[0] === undefined ? undefined : forwardTargetPair(suggestion.choices[0])
  const exampleClause =
    example === undefined ? '' : ` (for example loader="${example.loader}", mcVersion="${example.mcVersion}")`
  return {
    full:
      `${loaderClause}supported targets in FORWARD_TARGETS: ${choices}; ` +
      `pass an explicit loader and mcVersion pair from those targets${exampleClause} to override autoProbe; ${fallback}`,
  }
}

export async function runPipeline(args: WorkspaceToolArgs, context: PipelineContext): Promise<ModuleReport> {
  const custom = args.workflow !== undefined
  const definition: WorkflowDefinition = custom ? normalizeWorkflowDefinition(args.workflow) : workflowFor(args.preset)
  const preset = definition.id
  const auto = definition.probe === 'auto'
  const cwd = args.cwd

  // Resolve the target the way the definition expects: legacy presets keep their
  // historical arguments; auto-probed presets and custom workflows take `target`
  // (with jarPath / root accepted as fallbacks for callers reusing a legacy shape).
  const target = custom
    ? (args.target ?? args.jarPath ?? args.root ?? '').trim()
    : auto
      ? (args.target ?? args.jarPath ?? args.root ?? '').trim()
      : preset === 'audit-full'
        ? (args.jarPath ?? '')
        : (args.root ?? args.cwd)

  const missingMessage = custom
    ? 'pipeline with a custom workflow needs the target argument (a .jar file or a mod project directory)'
    : preset === 'audit-full'
      ? 'audit-full needs the jarPath argument'
      : auto
        ? `pipeline ${preset} needs the target argument (a .jar file or a mod project directory)`
        : 'release-full needs the root argument (the mod project)'
  let report = makeReport('pipeline', auto ? target : preset === 'audit-full' ? dirname(target) : target, '', COPYRIGHT_NOTICE)

  if (target.trim() === '') {
    report.findings.push(finding('error', 'PIPELINE_TARGET_MISSING', missingMessage))
    report.summary = 'missing target'
    return finishReport(report)
  }

  // 1. Probe (auto presets and every custom workflow).
  let probe: AutoProbeResult | undefined
  if (auto) {
    try {
      probe = await autoProbe(target, {
        cwd,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
        ...(args.mcVersion === undefined ? {} : { mcVersion: args.mcVersion }),
        ...(args.loader === undefined ? {} : { loader: args.loader }),
      })
    } catch (error) {
      report.findings.push(
        finding('error', 'PIPELINE_PROBE_FAILED', `autoProbe could not classify ${target}: ${errorMessage(error)}`, {
          suggestion: 'Pass target pointing at a mod jar (.jar) or a mod project directory whose metadata can be read.',
        }),
      )
      report.summary = 'probe failed'
      return finishReport(report)
    }
    report.root = probe.kind === 'jar' ? dirname(probe.target) : probe.target
    if (!definition.accepts.includes(probe.kind)) {
      const kindText = probe.kind === 'jar' ? 'a jar' : 'a project directory'
      const expectedText = definition.accepts.includes('jar') ? 'a jar' : 'a mod project directory'
      const accepted = presetsForKind(probe.kind)
      report.findings.push(
        finding('error', 'PIPELINE_PRESET_TARGET_KIND', `preset "${preset}" works on ${expectedText}, but ${target} is ${kindText}`, {
          suggestion:
            accepted.length > 0
              ? `Presets for ${kindText}: ${accepted.join(', ')}.`
              : `No built-in preset accepts ${kindText}.`,
        }),
      )
      report.summary = 'target kind mismatch'
      return finishReport(report)
    }
  }

  // 2. Ownership: a jar workflow may only run when the caller confirmed consent.
  const kind: ProbeTargetKind | null = probe !== undefined ? probe.kind : preset === 'audit-full' && !custom ? 'jar' : null
  if (definition.requiresOwnership && kind === 'jar' && args.iOwnTheRights !== true) {
    report.findings.push(
      finding(
        'error',
        'E_OWNERSHIP_NOT_CONFIRMED',
        custom
          ? 'this workflow analyses a jar and needs iOwnTheRights: true'
          : preset === 'audit-full'
            ? 'the audit stages need iOwnTheRights: true'
            : 'this preset analyses a jar and needs iOwnTheRights: true',
        {
          suggestion: 'Pass iOwnTheRights: true only for jars you wrote or hold a licence to analyse.',
        },
      ),
    )
    report.summary = 'ownership not confirmed'
    return finishReport(report)
  }

  // 3. Mapping mount for an obfuscated jar, before any downstream stage runs.
  const mounted = probe !== undefined ? await mountMapping(probe, args, context) : { state: undefined, stageArgs: {} }
  const mappingState = mounted.state
  const probePublic = probe === undefined ? undefined : publicProbe(probe)
  if (probe !== undefined && mappingState !== undefined) {
    if (mappingState.mounted) {
      report.findings.push(
        finding(
          'info',
          'PIPELINE_MAPPING_MOUNTED',
          `obfuscated jar detected (${probe.obfuscation.status}); mounted ${String(mappingState.source ?? 'mapping')} mapping table (${String(mappingState.stats?.classes ?? 0)} class(es), ${String(mappingState.stats?.fields ?? 0)} field(s), ${String(mappingState.stats?.methods ?? 0)} method(s)) before the downstream stages`,
        ),
      )
    } else if (mappingState.needed) {
      report.findings.push(
        finding(
          'warning',
          'PIPELINE_MAPPING_UNAVAILABLE',
          `obfuscated jar detected (${probe.obfuscation.status}), but no mapping table could be mounted: ${mappingState.error ?? mappingState.reason ?? 'unavailable'}`,
          {
            suggestion: 'Pass mappingsPath (a local ProGuard / TSRG / TINY / CSV file) or mappingsSource + mcVersion; downstream analysis runs unmapped without it.',
          },
        ),
      )
    }
  }

  // Forward target resolved from the probe. A probed pair outside
  // FORWARD_TARGETS (or a pair autoProbe could not resolve) is recorded as a
  // problem: stages that declare `usesForwardTarget` are skipped with a clear
  // warning instead of silently falling back to the forward tool's default
  // `neoforge 1.21.1`.
  let forwardTarget: string | undefined
  let forwardTargetProblem: string | undefined
  let forwardTargetSuggestion: string | undefined
  if (probe !== undefined && probe.kind === 'workspace') {
    if (probe.loader === null || probe.mcVersion === null) {
      const unknown = [probe.loader === null ? 'loader' : null, probe.mcVersion === null ? 'Minecraft version' : null].filter(
        (part): part is string => part !== null,
      )
      const advice = describeForwardTargetSuggestion(probe.loader, probe.mcVersion)
      forwardTargetProblem =
        `autoProbe could not resolve the forward target for this project (${unknown.join(' and ')} unknown); ` +
        `this stage needs a forward target and was skipped instead of falling back to the default "neoforge 1.21.1"`
      forwardTargetSuggestion = advice.full
    } else {
      const candidate = `${probe.loader} ${probe.mcVersion}`
      if ((FORWARD_TARGETS as readonly string[]).includes(candidate)) forwardTarget = candidate
      else {
        const advice = describeForwardTargetSuggestion(probe.loader, probe.mcVersion)
        forwardTargetProblem =
          `probed target "${candidate}" is not in FORWARD_TARGETS (unsupported); ` +
          `this stage needs a forward target and was skipped instead of falling back to the default "neoforge 1.21.1"` +
          (advice.short === undefined ? '' : `; ${advice.short}`)
        forwardTargetSuggestion = advice.full
      }
    }
  } else if (probe !== undefined) {
    forwardTargetProblem =
      `autoProbe classified the target as a ${probe.kind}, so no forward target could be resolved; ` +
      `this stage needs a forward target and was skipped instead of falling back to the default "neoforge 1.21.1"`
  }

  const stageTarget = probe !== undefined ? probe.target : target
  const modId = args.modId ?? probe?.modId ?? undefined

  // 4. Build the stage graph (normalised definitions always carry ids + needs).
  const specs = definition.stages.map((spec) => ({ ...spec, id: spec.id ?? spec.mode }))
  const specById = new Map(specs.map((spec) => [spec.id, spec]))
  const dependents = new Map<string, string[]>(specs.map((spec) => [spec.id, []]))
  const indegree = new Map<string, number>()
  for (const spec of specs) {
    const needs = spec.needs ?? []
    indegree.set(spec.id, needs.length)
    for (const need of needs) {
      const list = dependents.get(need)
      if (list === undefined) {
        throw new DecompileError('E_BAD_ARGUMENT', `workflow stage "${spec.id}" needs unknown stage "${need}"`)
      }
      list.push(spec.id)
    }
  }
  const order: string[] = []
  const queue = specs.filter((spec) => indegree.get(spec.id) === 0).map((spec) => spec.id)
  while (queue.length > 0) {
    const id = queue.shift()!
    order.push(id)
    for (const dependent of dependents.get(id) ?? []) {
      const left = (indegree.get(dependent) ?? 0) - 1
      indegree.set(dependent, left)
      if (left === 0) queue.push(dependent)
    }
  }
  if (order.length !== specs.length) {
    throw new DecompileError('E_BAD_ARGUMENT', 'workflow stages contain a dependency cycle')
  }

  // 4b. Checkpoint state (v4.1.0). The fingerprint ties a saved run to its exact
  // workflow, target (with jar hash when there is one) and options; resuming
  // anything else would silently skip stages that never ran for this input.
  const checkpointKey = args.checkpoint
  const checkpointTarget = probe?.target ?? resolve(cwd, target)
  const fingerprint = pipelineFingerprint(
    definition,
    specs,
    args,
    {
      path: checkpointTarget,
      kind: probe?.kind ?? kind,
      loader: probe?.loader ?? null,
      mcVersion: probe?.mcVersion ?? null,
      modId: probe?.modId ?? null,
      sha256: probe?.preflight?.sha256 ?? null,
    },
    cwd,
  )
  const checkpointCreatedAt = new Date().toISOString()
  let checkpointOriginalCreatedAt: string | undefined
  let restored: Record<string, PipelineStageResult> = {}
  const checkpointErrors: string[] = []
  let checkpointSaved = false
  if (checkpointKey !== undefined) {
    const existing = await loadCheckpoint(checkpointKey)
    if (args.resume) {
      let mismatch: string | undefined
      if (existing === undefined) {
        report.findings.push(
          finding('warning', 'PIPELINE_CHECKPOINT_MISSING', `no checkpoint named "${checkpointKey}" was found; starting this workflow from the beginning`),
        )
        report.notes.push(`Checkpoint "${checkpointKey}" was not found, so this run started from the beginning.`)
      } else if (existing.mode !== 'pipeline') {
        mismatch = `checkpoint "${checkpointKey}" belongs to mode "${existing.mode}", not pipeline`
      } else {
        const payload = existing.payload
        const record =
          typeof payload === 'object' && payload !== null && !Array.isArray(payload) ? (payload as Record<string, unknown>) : undefined
        if (record === undefined || record.version !== 1 || typeof record.fingerprint !== 'string' || record.fingerprint !== fingerprint) {
          mismatch = `checkpoint "${checkpointKey}" was saved for a different workflow, target or options (fingerprint does not match)`
        }
      }
      if (mismatch !== undefined) {
        report.findings.push(
          finding('error', 'PIPELINE_CHECKPOINT_MISMATCH', mismatch, {
            suggestion: 'Use the same workflow, target and options, pass a new checkpoint key, or clear the old one with mode="checkpoint", action="clear".',
          }),
        )
        report.summary = 'checkpoint not reusable'
        return finishReport(report)
      }
      if (existing !== undefined) {
        checkpointOriginalCreatedAt = existing.createdAt
        restored = restorePipelineResults(existing.payload, specs)
        if (Object.keys(restored).length > 0) {
          report.findings.push(
            finding('info', 'PIPELINE_CHECKPOINT_RESUMED', `resuming from checkpoint "${checkpointKey}": ${String(Object.keys(restored).length)} completed stage(s) restored; the rest run in dependency order`),
          )
        }
      }
    } else if (existing !== undefined) {
      report.notes.push(`Checkpoint "${checkpointKey}" already existed; resume was not requested, so its saved progress is replaced by this run.`)
    }
  }

  // 5. Execute in dependency order, recording every decision in the trace.
  const resultsById = new Map<string, PipelineStageResult>()
  const blocked = new Map<string, string>()
  const state: { abortedBy: string | null } = { abortedBy: null }
  const trace: TraceEntry[] = []
  const buildScope = (): Record<string, unknown> => {
    const stageScope: Record<string, unknown> = {}
    for (const [id, result] of resultsById) {
      stageScope[id] = {
        ok: result.ok,
        skipped: result.skipped === true,
        degraded: result.degraded === true,
        reason: result.reason ?? null,
        summary: result.summary,
        findings: result.findings,
        findingCount: result.findings.length,
        data: result.data ?? {},
      }
    }
    return {
      target: stageTarget,
      targetKind: kind ?? 'unknown',
      probe: probePublic ?? null,
      mapping: mappingState ?? null,
      preset,
      stages: stageScope,
    }
  }
  const resolveInput = (value: unknown): { ok: true; value: unknown } | { ok: false; ref: string } => {
    if (typeof value === 'string' && value.startsWith('$')) {
      if (value.startsWith('$$')) return { ok: true, value: value.slice(1) }
      const ref = value.slice(1)
      const resolved = lookupScopePath(buildScope(), ref)
      if (resolved === undefined) return { ok: false, ref }
      return { ok: true, value: resolved }
    }
    return { ok: true, value }
  }

  let step = 0
  for (const id of order) {
    const spec = specById.get(id)!
    step += 1
    const startedAt = new Date().toISOString()
    let result: PipelineStageResult | undefined
    const gateReason = (): string | null => {
      if (spec.targets !== undefined && (kind === null || !spec.targets.includes(kind))) {
        return `not applicable to target kind ${kind ?? 'unknown'}`
      }
      if (spec.tool === 'audit' && !context.auditEnabled) return 'the audit module is disabled in the plugin config'
      if (spec.tool === 'forward' && !context.forwardEnabled) return 'the forward module is disabled in the plugin config'
      if (spec.tool === 'bridge' && context.bridgeEnabled === false) return 'the bridge module is disabled in the plugin config'
      if (spec.tool === 'forward' && isEngineeringMode(spec.mode as ForwardMode) && context.engineeringEnabled === false) {
        return 'the engineering module is disabled in the plugin config (enableEngineering)'
      }
      if (spec.deep === true && context.deepEnabled !== true) {
        return 'deep static analysis is disabled in the plugin config (enableDeepAnalysis)'
      }
      return null
    }
    // The gate reflects the CURRENT config and target, not the checkpoint: a
    // stage that ran before its module was disabled (or deep analysis turned
    // off) must not be restored as if it still applied.
    const gate = gateReason()
    const saved = restored[id]

    if (result === undefined && state.abortedBy !== null) {
      result = skippedStage(id, spec.tool, spec.mode, `aborted after stage "${state.abortedBy}" failed (onFailure: "abort")`)
    } else if (result === undefined && blocked.has(id)) {
      result = skippedStage(id, spec.tool, spec.mode, blocked.get(id)!)
    } else if (result === undefined && gate !== null) {
      result = skippedStage(id, spec.tool, spec.mode, gate, true)
    } else if (
      result === undefined &&
      spec.tool === 'forward' &&
      spec.usesForwardTarget === true &&
      forwardTargetProblem !== undefined
    ) {
      // This stage declared that it depends on the probed forward target. The
      // probed pair is unsupported or unresolved, so run nothing and never let
      // the forward tool's own default target masquerade as the project target.
      result = skippedStage(id, spec.tool, spec.mode, forwardTargetProblem, true)
      result.findings.push(
        finding('warning', 'PIPELINE_FORWARD_TARGET_UNSUPPORTED', forwardTargetProblem, {
          suggestion:
            forwardTargetSuggestion ??
            'Use a loader + Minecraft version pair supported by FORWARD_TARGETS (pass loader / mcVersion to override autoProbe), ' +
              'or run the stage without usesForwardTarget and pass an explicit supported target in args.target.',
        }),
      )
    }

    if (result === undefined && spec.when !== undefined) {
      let conditionMet: boolean | undefined
      try {
        conditionMet = evaluateCondition(spec.when, buildScope())
      } catch (error) {
        const message = errorMessage(error)
        result = {
          stage: id,
          tool: spec.tool,
          mode: spec.mode,
          ok: false,
          summary: 'stage failed: ' + message,
          findings: [
            finding('error', 'PIPELINE_STAGE_FAILED', `the ${id} stage condition could not be evaluated: ${message}`, {
              suggestion: 'Check the `when` expression against the runtime scope (probe, mapping, targetKind, stages.<id>).',
            }),
          ],
          durationMs: 0,
        }
      }
      if (result === undefined && conditionMet === false) {
        result = skippedStage(id, spec.tool, spec.mode, `condition not met: ${spec.when}`, true)
        result.data = { condition: spec.when, conditionResult: false }
      }
    }

    if (result === undefined) {
      const inputs: Record<string, unknown> = {}
      const missing: Array<{ arg: string; ref: string }> = []
      for (const [argName, rawValue] of Object.entries(spec.inputs ?? {})) {
        const resolved = resolveInput(rawValue)
        if (resolved.ok) inputs[argName] = resolved.value
        else missing.push({ arg: argName, ref: resolved.ref })
      }
      if (missing.length > 0) {
        result = skippedStage(
          id,
          spec.tool,
          spec.mode,
          `unresolved input(s): ${missing.map((entry) => `${entry.arg} ← $${entry.ref}`).join(', ')}`,
        )
        result.data = { missingInputs: missing }
        result.findings.push(
          finding('warning', 'PIPELINE_INPUT_UNAVAILABLE', `the ${id} stage was skipped because an input it declares was not produced by an earlier stage`, {
            suggestion: `Check the reference against $stages.<stageId>.data.<field> or $stages.<stageId>.findings (available: ${[...resultsById.keys()].join(', ') || 'none yet'}).`,
          }),
        )
      } else if (saved !== undefined) {
        // Restore only after every current-run precondition passed: an earlier
        // success must not bypass an upstream abort/block, a newly-false
        // `when`, or an input the current run can no longer resolve.
        result = { ...saved, stage: id, resumed: true, durationMs: 0 }
      } else {
        const runner = async (): Promise<PipelineStageResult> => {
          if (spec.patchFromFindings === true) {
            const fixable = [...resultsById.values()].flatMap((stage) => stage.findings).filter((entry) => entry.severity !== 'info')
            return fixLoopStage(stageTarget, cwd, modId, fixable, context.signal)
          }
          if (spec.tool === 'decompiler') {
            if (spec.mode === 'preflight') return preflightStage(stageTarget, context.signal, probe?.preflight)
            if (spec.mode === 'decompile') return decompileStage(spec, stageTarget, args, context, mounted.stageArgs, inputs)
            return decompilerModeStage(spec, stageTarget, args, context, mounted.stageArgs, inputs)
          }
          if (spec.tool === 'audit') {
            return auditStage(spec.mode as AuditMode, stageTarget, cwd, context.signal, spec.deep === true, { ...(spec.args ?? {}), ...inputs })
          }
          if (spec.tool === 'bridge') {
            return bridgeStage(spec.mode as BridgeMode, stageTarget, cwd, context.signal, { ...(spec.args ?? {}), ...inputs })
          }
          return forwardStage(spec.mode as ForwardMode, stageTarget, cwd, modId, context.signal, {
            ...(forwardTarget !== undefined && spec.usesForwardTarget === true ? { target: forwardTarget } : {}),
            engineering: context.engineeringEnabled ?? true,
            args: { ...(spec.args ?? {}), ...inputs },
          })
        }
        result = await guardStage(runner, id, spec.tool, spec.mode)
      }
    }

    // 6. Failure policy. `continue` (default) leaves dependents running, which is
    //    the historical preset behaviour; `skip` blocks transitive dependents;
    //    `degrade` marks this stage degraded and lets dependents run; `abort`
    //    stops everything still pending.
    const policy = spec.onFailure ?? 'continue'
    if (result.ok !== true && result.skipped !== true) {
      if (policy === 'degrade') {
        result.degraded = true
        result.findings.push(
          finding('warning', 'PIPELINE_STAGE_DEGRADED', `stage "${id}" failed and was degraded (onFailure="degrade"); its dependents continue without its output: ${result.summary}`),
        )
      } else if (policy === 'skip') {
        const seen = new Set<string>()
        const bfs: string[] = [id]
        while (bfs.length > 0) {
          const current = bfs.shift()!
          for (const dependent of dependents.get(current) ?? []) {
            if (seen.has(dependent)) continue
            seen.add(dependent)
            bfs.push(dependent)
          }
        }
        for (const dependent of seen) {
          if (!resultsById.has(dependent) && !blocked.has(dependent)) {
            blocked.set(dependent, `upstream stage "${id}" failed and asked to skip dependents (onFailure: "skip")`)
          }
        }
      } else if (policy === 'abort') {
        state.abortedBy = id
      }
    }

    // Stage results are reported under the stage id, which equals the mode for
    // every built-in preset but is caller-chosen for custom workflows. The
    // underlying runners know only the mode, so re-label once, here.
    result.stage = id
    resultsById.set(id, result)
    trace.push({
      step,
      id,
      tool: spec.tool,
      mode: spec.mode,
      status: result.resumed === true ? 'resumed' : result.skipped === true ? 'skipped' : result.degraded === true ? 'degraded' : result.ok ? 'ran' : 'failed',
      ok: result.ok,
      skipped: result.skipped === true,
      degraded: result.degraded === true,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
      needs: [...(spec.needs ?? [])],
      onFailure: policy,
      ...(spec.when === undefined ? {} : { when: spec.when }),
      durationMs: result.durationMs,
      summary: result.summary,
      startedAt,
    })

    // Persist after every completed stage (except dry runs) so a failure later
    // in the graph never loses the work already done.
    if (checkpointKey !== undefined && !args.dryRun) {
      // `doneIds` is the progress ledger: a stage skipped by its own gate or a
      // false `when` is terminal and counts as resolved. Only stages that
      // actually ran are saved as restorable results, so a terminal skip is
      // re-evaluated (against the then-current config) on the next run.
      const runIds: string[] = []
      const doneIds: string[] = []
      for (const spec of specs) {
        const stageResult = resultsById.get(spec.id)
        if (stageResult === undefined) continue
        if (stageResult.ok === true && stageResult.skipped !== true) {
          runIds.push(spec.id)
          doneIds.push(spec.id)
        } else if (stageResult.skipped === true && stageResult.skipTerminal === true) {
          doneIds.push(spec.id)
        }
      }
      const skippedByDesign = doneIds.length - runIds.length
      const savedResults: Record<string, PipelineStageResult> = {}
      for (const stageId of runIds) {
        const copy: PipelineStageResult = { ...resultsById.get(stageId)! }
        delete copy.resumed
        savedResults[stageId] = copy
      }
      const payload: PipelineCheckpointPayload = {
        version: 1,
        fingerprint,
        target: checkpointTarget,
        workflow: { id: definition.id, title: definition.title, custom: definition.custom === true },
        results: savedResults,
        trace,
      }
      const state: CheckpointState = {
        version: 1,
        key: checkpointKey,
        mode: 'pipeline',
        target: checkpointTarget,
        done: doneIds,
        total: specs.length,
        createdAt: checkpointOriginalCreatedAt ?? checkpointCreatedAt,
        updatedAt: new Date().toISOString(),
        note:
          `pipeline ${definition.title}: ${String(doneIds.length)}/${String(specs.length)} stage(s) resolved` +
          (skippedByDesign > 0 ? ` (${String(skippedByDesign)} skipped by design)` : ''),
        payload,
      }
      try {
        await saveCheckpoint(state)
        checkpointSaved = true
      } catch (error) {
        checkpointErrors.push(errorMessage(error))
      }
    }
  }

  // Emit results in declaration order (the topological order only decides *when* they run).
  const stages = specs.map((spec) => resultsById.get(spec.id)!)

  for (const stage of stages) {
    if (stage.skipped === true) {
      report.notes.push('Stage ' + stage.stage + ' did not run: ' + stage.summary.replace(/^skipped: /, '') + '.')
    }
    for (const entry of stage.findings) {
      report.findings.push({ ...entry, message: '[' + stage.stage + '] ' + entry.message })
    }
  }

  if (checkpointErrors.length > 0) {
    report.findings.push(
      finding('warning', 'PIPELINE_CHECKPOINT_WRITE_FAILED', `checkpoint "${String(checkpointKey)}" could not be saved: ${checkpointErrors[checkpointErrors.length - 1]}`),
    )
  }
  const completedStages = stages.filter((stage) => stage.ok === true && stage.skipped !== true)
  const terminalSkipped = stages.filter((stage) => stage.skipped === true && stage.skipTerminal === true)
  const blockedSkipped = stages.filter((stage) => stage.skipped === true && stage.skipTerminal !== true)
  const failedStages = stages.filter((stage) => stage.skipped !== true && stage.ok !== true)
  // Settled = ran successfully or intentionally skipped (config gate, target
  // kind not applicable, `when` false). An intentional skip is a final outcome,
  // not a failure that should keep asking the caller to fix and resume.
  const settledStages = [...completedStages, ...terminalSkipped]
  const unresolved = failedStages.length > 0 || blockedSkipped.length > 0
  const resumedCount = stages.filter((stage) => stage.resumed === true).length
  const checkpointInfo =
    checkpointKey === undefined
      ? undefined
      : {
          key: checkpointKey,
          mode: 'pipeline',
          target: checkpointTarget,
          saved: checkpointSaved,
          completed: settledStages.length,
          total: stages.length,
          resumed: resumedCount,
          done: settledStages.map((stage) => stage.stage),
          ...(terminalSkipped.length > 0 ? { skippedByDesign: terminalSkipped.map((stage) => stage.stage) } : {}),
          ...(args.dryRun ? { dryRun: true } : {}),
          ...(checkpointErrors.length > 0 ? { error: checkpointErrors[checkpointErrors.length - 1] } : {}),
        }

  const ran = stages.filter((stage) => stage.skipped !== true)
  const failed = failedStages
  const attach = await attachReport(args, {
    preset,
    target: probePublic?.target ?? target,
    generatedAt: new Date().toISOString(),
    workflow: { id: definition.id, title: definition.title, custom: definition.custom === true },
    ...(probePublic === undefined ? {} : { probe: probePublic }),
    ...(mappingState === undefined ? {} : { mapping: mappingState }),
    stages: stages.map((stage) => ({
      stage: stage.stage,
      tool: stage.tool,
      mode: stage.mode,
      ok: stage.ok,
      skipped: stage.skipped === true,
      ...(stage.skipTerminal === true ? { skipTerminal: true } : {}),
      ...(stage.degraded === true ? { degraded: true } : {}),
      ...(stage.resumed === true ? { resumed: true } : {}),
      ...(stage.reason === undefined ? {} : { reason: stage.reason }),
      summary: stage.summary,
      durationMs: stage.durationMs,
    })),
    findings: report.findings,
    trace,
  })
  // `attached` stays a plain record (or undefined) in the report so the shape of
  // `data.attached` does not grow a discriminator; the failure reason travels separately.
  const attached = attach.ok ? { slug: attach.slug, file: attach.file, bytes: attach.bytes, ...(attach.dryRun === true ? { dryRun: true as const } : {}) } : undefined

  const refactorStage = preset === 'fix-loop' ? stages.find((stage) => stage.stage === 'refactor-patch') : undefined
  const fixLoop = refactorStage === undefined
    ? undefined
    : {
        reportPath: typeof refactorStage.data?.reportPath === 'string' ? refactorStage.data.reportPath : null,
        patchPath: typeof refactorStage.data?.patchPath === 'string' ? refactorStage.data.patchPath : null,
        planPath: typeof refactorStage.data?.planPath === 'string' ? refactorStage.data.planPath : null,
        patchMode: typeof refactorStage.data?.patchMode === 'string' ? refactorStage.data.patchMode : null,
        located: typeof refactorStage.data?.located === 'number' ? refactorStage.data.located : 0,
        autofixed: typeof refactorStage.data?.autofixed === 'number' ? refactorStage.data.autofixed : 0,
        unmapped: typeof refactorStage.data?.unmapped === 'number' ? refactorStage.data.unmapped : 0,
      }

  const summaryBase =
    preset + ': ' + String(ran.length) + '/' + String(stages.length) + ' stage(s) ran' +
    (resumedCount > 0 ? ', ' + String(resumedCount) + ' resumed from checkpoint' : '') +
    (fixLoop === undefined ? '' : ', ' + String(fixLoop.autofixed) + ' autofix hunk(s)') +
    (mappingState?.mounted === true ? ', mapping ' + String(mappingState.source ?? 'mounted') : '') +
    (failed.length > 0 ? ', ' + String(failed.length) + ' with issues' : '') +
    (attached === undefined ? '' : ', attached to ' + String(attached.slug))

  // Complete the report BEFORE projecting it to SARIF: makeReport starts at
  // ok:true with zero counters and an empty summary, so a log built earlier
  // claimed success for a failed workflow and reported every count as zero.
  // The clone is taken after finishReport (real ok/counters/summary) and before
  // the export's own PIPELINE_SARIF_* finding is added, so the log never
  // contains itself.
  report.summary = summaryBase
  finishReport(report)
  let sarifInfo: SarifExportState | undefined
  if (args.sarifPath !== undefined) {
    const absolute = resolve(cwd, args.sarifPath)
    const log = toSarifLog(structuredClone(report))
    const results = log.runs[0]?.results.length ?? 0
    const rules = log.runs[0]?.tool.driver.rules?.length ?? 0
    if (args.dryRun) {
      report.findings.push(
        finding('info', 'PIPELINE_SARIF_DRY_RUN', `would write ${absolute} — ${String(results)} result(s) in ${String(rules)} rule(s)`),
      )
      sarifInfo = { requested: args.sarifPath, path: absolute, written: false, dryRun: true, results, rules }
    } else {
      try {
        await mkdir(dirname(absolute), { recursive: true })
        const text = JSON.stringify(log, null, 2) + '\n'
        await writeFile(absolute, text, 'utf8')
        report.files.push({ path: absolute, bytes: Buffer.byteLength(text), action: 'created' })
        report.findings.push(
          finding('info', 'PIPELINE_SARIF_WRITTEN', `${String(results)} result(s) in ${String(rules)} rule(s) → ${absolute}`, {
            suggestion: 'Upload the SARIF log to your code scanning dashboard; every result comes from a finding the workflow stages already made.',
          }),
        )
        sarifInfo = { requested: args.sarifPath, path: absolute, written: true, dryRun: false, results, rules }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        report.findings.push(finding('error', 'PIPELINE_SARIF_WRITE_FAILED', `${absolute}: ${message}`))
        sarifInfo = { requested: args.sarifPath, path: absolute, written: false, dryRun: false, results, rules, error: message }
      }
    }
  }

  report.summary =
    summaryBase +
    (sarifInfo === undefined
      ? ''
      : sarifInfo.written
        ? ', SARIF → ' + basename(sarifInfo.path)
        : sarifInfo.dryRun
          ? ', SARIF dry run'
          : ', SARIF failed')

  const tables: Array<{ title: string; headers: string[]; rows: string[][] }> = [
    {
      title: 'Stages',
      headers: ['stage', 'tool', 'mode', 'result', 'findings', 'ms', 'summary'],
      rows: stages.map((stage) => [
        stage.stage,
        stage.tool,
        stage.mode,
        stage.resumed === true ? 'resumed' : stage.skipped === true ? 'skipped' : stage.degraded === true ? 'degraded' : stage.ok ? 'ok' : 'issues',
        String(stage.findings.length),
        String(stage.durationMs),
        stage.summary,
      ]),
    },
  ]
  if (probePublic !== undefined) {
    tables.push({
      title: 'Probe',
      headers: ['property', 'value'],
      rows: [
        ['kind', probePublic.kind],
        ['loader', probePublic.loader ?? 'unknown'],
        ['minecraft version', probePublic.mcVersion ?? 'unknown'],
        ['mod id', probePublic.modId ?? 'unknown'],
        ['obfuscation', probePublic.obfuscation.status],
        ['native era', probePublic.obfuscation.nativeEra ? 'yes' : 'no'],
        ['mapping needed', probePublic.obfuscation.needsMapping ? 'yes' : 'no'],
        ['suggested mapping source', probePublic.suggestedMappingSource ?? '—'],
      ],
    })
  }
  if (mappingState !== undefined) {
    tables.push({
      title: 'Mapping',
      headers: ['property', 'value'],
      rows: [
        ['needed', mappingState.needed ? 'yes' : 'no'],
        ['attempted', mappingState.attempted ? 'yes' : 'no'],
        ['mounted', mappingState.mounted ? 'yes' : 'no'],
        ['source', mappingState.source ?? '—'],
        ['mcVersion', mappingState.mcVersion ?? '—'],
        ['origin', mappingState.origin ?? '—'],
        ['classes', String(mappingState.stats?.classes ?? 0)],
        ['reason', mappingState.reason ?? mappingState.error ?? '—'],
      ],
    })
  }
  if (definition.custom === true) {
    tables.push({
      title: 'Execution trace',
      headers: ['step', 'stage', 'status', 'needs', 'onFailure', 'ms', 'summary'],
      rows: trace.map((entry) => [
        String(entry.step),
        entry.id,
        entry.status,
        entry.needs.join(', ') || '—',
        entry.onFailure,
        String(entry.durationMs),
        entry.summary,
      ]),
    })
  }
  if (sarifInfo !== undefined) {
    tables.push({
      title: 'SARIF export',
      headers: ['property', 'value'],
      rows: [
        ['path', sarifInfo.path],
        ['written', sarifInfo.written ? 'yes' : sarifInfo.dryRun ? 'no (dry run)' : 'no (failed)'],
        ['results', String(sarifInfo.results)],
        ['rules', String(sarifInfo.rules)],
        ...(sarifInfo.error === undefined ? [] : [['error', sarifInfo.error]]),
      ],
    })
  }

  report.data = {
    preset,
    target: probePublic?.target ?? target,
    ...(fixLoop === undefined ? {} : { fixLoop }),
    ...(probePublic === undefined ? {} : { probe: probePublic }),
    ...(mappingState === undefined ? {} : { mapping: mappingState }),
    ...(checkpointInfo === undefined ? {} : { checkpoint: checkpointInfo }),
    ...(sarifInfo === undefined ? {} : { sarif: sarifInfo }),
    workflow: {
      id: definition.id,
      title: definition.title,
      description: definition.description,
      custom: definition.custom === true,
      probe: definition.probe,
      accepts: [...definition.accepts],
      requiresOwnership: definition.requiresOwnership,
      stages: specs.map((spec) => ({
        id: spec.id,
        tool: spec.tool,
        mode: spec.mode,
        needs: [...(spec.needs ?? [])],
        onFailure: spec.onFailure ?? 'continue',
        ...(spec.when === undefined ? {} : { when: spec.when }),
        ...(spec.inputs === undefined ? {} : { inputs: spec.inputs }),
        ...(spec.deep === true ? { deep: true } : {}),
        ...(spec.usesMapping === true ? { usesMapping: true } : {}),
        ...(spec.usesForwardTarget === true ? { usesForwardTarget: true } : {}),
      })),
    },
    trace,
    stages: stages.map((stage) => ({
      stage: stage.stage,
      tool: stage.tool,
      mode: stage.mode,
      ok: stage.ok,
      skipped: stage.skipped === true,
      ...(stage.skipTerminal === true ? { skipTerminal: true } : {}),
      ...(stage.degraded === true ? { degraded: true } : {}),
      ...(stage.resumed === true ? { resumed: true } : {}),
      ...(stage.reason === undefined ? {} : { reason: stage.reason }),
      summary: stage.summary,
      findings: stage.findings.length,
      durationMs: stage.durationMs,
    })),
    attached,
    tables,
    highlights: stages.map((stage) => ({
      label: stage.stage,
      detail: stage.summary,
      severity: stage.skipped === true || stage.resumed === true ? 'info' : stage.ok ? 'info' : 'error',
    })),
  }

  if (probePublic !== undefined) {
    report.notes.push(
      'autoProbe: ' +
        probePublic.target +
        ' is ' +
        (probePublic.kind === 'jar' ? 'a jar' : 'a project directory') +
        ' — loader ' +
        (probePublic.loader ?? 'unknown') +
        ', Minecraft ' +
        (probePublic.mcVersion ?? 'unknown') +
        ', obfuscation ' +
        probePublic.obfuscation.status +
        '.',
    )
  }
  if (probePublic !== undefined && mappingState !== undefined) {
    if (mappingState.mounted) {
      report.notes.push(
        'Mapping mounted before downstream stages: ' +
          String(mappingState.source ?? '') +
          ' (' +
          String(mappingState.mcVersion ?? 'version unknown') +
          ', ' +
          String(mappingState.stats?.classes ?? 0) +
          ' class(es), ' +
          String(mappingState.stats?.fields ?? 0) +
          ' field(s), ' +
          String(mappingState.stats?.methods ?? 0) +
          ' method(s)); decompile stages receive mappingsSource / mappingsPath / mcVersion.',
      )
    } else if (mappingState.needed && probePublic.obfuscation.needsMapping) {
      report.notes.push(
        'No mapping table was mounted (' +
          String(mappingState.reason ?? mappingState.error ?? 'unavailable') +
          '); the decompile stage ran without mappings.',
      )
    }
  }
  if (definition.custom === true) {
    report.notes.push(
      'Custom workflow: ' + String(stages.length) + ' stage(s), ' + String(trace.filter((entry) => entry.status === 'skipped').length) + ' skipped; execution order ' + order.join(' → ') + '.',
    )
  }
  if (fixLoop !== undefined) {
    report.notes.push(
      'fix-loop wrote the merged findings to ' + String(fixLoop.reportPath) + ' and ran refactor-patch over them, so nothing here is applied automatically: the patch is a set of hunks to review.',
    )
    if (fixLoop.patchPath !== null) {
      report.nextSteps.push('Review ' + fixLoop.patchPath + ' hunk by hunk, apply the ones you agree with, then re-run preset="fix-loop" to see what is left.')
    } else {
      report.nextSteps.push('No patch was written: that usually means none of the findings had a fix recipe, so open one finding and fix it by hand.')
    }
  }
  if (checkpointKey !== undefined) {
    if (args.dryRun) {
      report.notes.push(`dryRun: checkpoint "${checkpointKey}" was not written.`)
    } else if (checkpointSaved) {
      report.notes.push(
        `Checkpoint "${checkpointKey}" saved: ${String(settledStages.length)}/${String(stages.length)} stage(s) resolved` +
          (terminalSkipped.length > 0 ? ` (${String(terminalSkipped.length)} skipped by design)` : '') +
          (resumedCount > 0 ? ` (${String(resumedCount)} resumed from a previous run)` : '') +
          '.',
      )
    }
  }
  if (sarifInfo !== undefined) {
    if (sarifInfo.written) {
      report.notes.push(`SARIF 2.1.0 log written to ${sarifInfo.path} (${String(sarifInfo.results)} result(s), ${String(sarifInfo.rules)} rule(s)).`)
    } else if (sarifInfo.dryRun) {
      report.notes.push(`dryRun: SARIF log was not written to ${sarifInfo.path}.`)
    } else {
      report.notes.push(`SARIF log was not written to ${sarifInfo.path}: ${sarifInfo.error ?? 'unknown error'}.`)
    }
  }
  if (attached === undefined) {
    if (attach.ok === false && attach.reason === 'not-found') {
      report.notes.push(
        'Workspace "' + attach.name + '" is not in the store, so this run was not attached.' +
        (attach.active === undefined
          ? ' Drop name to use the active workspace, or create one first.'
          : ' Drop name to attach to the active workspace "' + attach.active + '".'),
      )
    } else {
      report.notes.push('No workspace is active, so this run was not attached. Create or switch a workspace to keep it.')
    }
  } else if (attached.dryRun === true) {
    report.notes.push('dryRun: the overview was not written to the workspace store.')
  }
  if (checkpointKey !== undefined && !args.dryRun && checkpointErrors.length === 0) {
    if (unresolved) {
      const hint = failedStages.length > 0 ? 'after fixing the failed stage(s)' : 'after fixing the unresolved stage inputs'
      report.nextSteps.push(
        `Resume this workflow with mc_mod_workspace mode="pipeline", checkpoint="${checkpointKey}", resume=true and the same workflow/target ${hint}.`,
      )
    } else {
      report.nextSteps.push(
        `All stages are checkpointed; clear the checkpoint with mc_mod_workspace mode="checkpoint", action="clear", key="${checkpointKey}" when you no longer need it.`,
      )
    }
  }
  if (sarifInfo?.written === true) {
    report.nextSteps.push(`Upload ${sarifInfo.path} to your code scanning dashboard.`)
  }
  report.nextSteps.push('Read one stage in full: run that stage on its own with the same target.')
  return finishReport(report)
}

// Referenced to keep the kind helper's import meaningful for callers that only
// import the types from this module.
export type { ProbeTargetKind }
