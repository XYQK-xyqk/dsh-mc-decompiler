/**
 * Declarative workflow definitions for `mc_mod_workspace` mode `pipeline`.
 *
 * A workflow is data: which target kinds it accepts, whether the target is probed
 * first, whether a jar target needs ownership consent, and the stage graph.
 * `runPipeline` is only the interpreter: it resolves the target, probes it when the
 * definition asks for it, mounts a mapping table for an obfuscated jar, then runs
 * the stages in dependency order through the same parser and runner the dedicated
 * tool uses.
 *
 * v4.0.0 adds a small DAG layer on top of the ordered list the v4.0.0-alpha.1
 * presets already used: a stage may declare `needs` (default: the previous
 * stage), a boolean `when` condition, an `onFailure` policy
 * (continue | skip | degrade | abort), and `inputs` that bind a previous stage's
 * `data`, `findings`, `ok`, `summary` or an artifact path into the stage's raw
 * arguments. Custom workflows arrive as JSON and are normalised by
 * `normalizeWorkflowDefinition` before the engine runs them.
 */

import type { AuditMode } from '../audit/types.js'
import { DecompileError } from '../core/errors.js'
import { MODE_BY_REF } from '../registry/modes.js'
import type { ForwardMode } from '../forward/types.js'
import type { ProbeTargetKind } from './autoprobe.js'
import { validateCondition } from './conditions.js'

export const PIPELINE_PRESETS = [
  'audit-full',
  'release-full',
  'fix-loop',
  'reverse-inspect',
  'migration-check',
  'security-audit',
] as const

export type PipelinePreset = (typeof PIPELINE_PRESETS)[number]

/** Built-in presets plus the ad-hoc workflow supplied as `workflow` JSON. */
export type WorkflowId = PipelinePreset | 'custom'

/** The presets that run `autoProbe` on their target before any stage runs. */
export const AUTO_PROBED_PRESETS = ['reverse-inspect', 'migration-check', 'security-audit'] as const

export const FAILURE_POLICIES = ['continue', 'skip', 'degrade', 'abort'] as const
export type FailurePolicy = (typeof FAILURE_POLICIES)[number]

/** Maximum number of stages in a custom workflow (a safety bound, not a feature limit). */
export const MAX_WORKFLOW_STAGES = 32

export type WorkflowTool = 'decompiler' | 'audit' | 'forward' | 'bridge'

export interface WorkflowStageSpec {
  /** Stage label in the merged report; defaults to the mode name. */
  id?: string
  tool: WorkflowTool
  mode: string
  /** Target kinds this stage runs for. Omitted = every kind the preset accepts. */
  targets?: readonly ProbeTargetKind[]
  /** Audit deep mode: only runs when `enableDeepAnalysis` is on. */
  deep?: boolean
  /** Decompiler stage receives the mounted mapping table arguments (mappingsSource / mappingsPath / mcVersion). */
  usesMapping?: boolean
  /**
   * Forward stage receives the probe-resolved `${loader} ${mcVersion}` target.
   * When the probed pair is not in FORWARD_TARGETS (or could not be resolved),
   * the stage is skipped with PIPELINE_FORWARD_TARGET_UNSUPPORTED instead of
   * silently falling back to the forward tool's default target.
   */
  usesForwardTarget?: boolean
  /** fix-loop style: run refactor-patch over the non-info findings collected so far. */
  patchFromFindings?: boolean
  /** Extra static raw arguments merged into the stage call. */
  args?: Readonly<Record<string, unknown>>
  /** Stage ids that must have settled before this one runs. Built-ins default to the previous stage. */
  needs?: readonly string[]
  /** Boolean expression over the runtime scope (probe, mapping, targetKind, stages.<id>.*). */
  when?: string
  /** What a failure of this stage does to its dependents / the rest of the run. Default `continue`. */
  onFailure?: FailurePolicy
  /**
   * Bindings from raw argument names to values resolved from the runtime scope:
   * any string starting with `$` is a reference such as `$stages.decompile.data.outputDir`
   * or `$stages.decompile.findings`; other values are passed as literals.
   */
  inputs?: Readonly<Record<string, unknown>>
}

export interface WorkflowDefinition {
  id: WorkflowId
  title: string
  description: string
  /** Target kinds the preset accepts; a probed target of any other kind is rejected before any stage runs. */
  accepts: readonly ProbeTargetKind[]
  /** 'auto' = the target is probed and its kind decides; 'fixed' = legacy explicit target handling. */
  probe: 'auto' | 'fixed'
  /** Whether touching a jar requires `iOwnTheRights: true` from the caller. */
  requiresOwnership: boolean
  stages: readonly WorkflowStageSpec[]
  /** True when the definition came from the caller's `workflow` JSON rather than the built-in table. */
  custom?: boolean
}

const AUDIT_FULL_STAGES: readonly WorkflowStageSpec[] = [
  { tool: 'decompiler', mode: 'preflight', id: 'preflight' },
  { tool: 'audit', mode: 'obfuscation-pipeline' satisfies AuditMode },
  { tool: 'audit', mode: 'risk-report' satisfies AuditMode },
  { tool: 'audit', mode: 'license-audit' satisfies AuditMode },
]

const RELEASE_FULL_STAGES: readonly WorkflowStageSpec[] = [
  { tool: 'forward', mode: 'dependency-check' satisfies ForwardMode },
  { tool: 'forward', mode: 'recipe-audit' satisfies ForwardMode, usesForwardTarget: true },
  { tool: 'forward', mode: 'cross-platform-precheck' satisfies ForwardMode, usesForwardTarget: true },
  { tool: 'forward', mode: 'release-check' satisfies ForwardMode, usesForwardTarget: true },
]

const FIX_LOOP_STAGES: readonly WorkflowStageSpec[] = [
  { tool: 'forward', mode: 'cross-platform-precheck' satisfies ForwardMode, usesForwardTarget: true },
  { tool: 'forward', mode: 'recipe-audit' satisfies ForwardMode, usesForwardTarget: true },
  { tool: 'forward', mode: 'perf-scan' satisfies ForwardMode },
  { tool: 'forward', mode: 'refactor-patch' satisfies ForwardMode, patchFromFindings: true },
]

const REVERSE_INSPECT_STAGES: readonly WorkflowStageSpec[] = [
  { tool: 'decompiler', mode: 'preflight', id: 'preflight' },
  { tool: 'audit', mode: 'obfuscation-pipeline' satisfies AuditMode },
  { tool: 'decompiler', mode: 'decompile', usesMapping: true },
  { tool: 'audit', mode: 'strings' satisfies AuditMode },
]

const SECURITY_AUDIT_STAGES: readonly WorkflowStageSpec[] = [
  { tool: 'decompiler', mode: 'preflight', id: 'preflight' },
  { tool: 'audit', mode: 'obfuscation-pipeline' satisfies AuditMode },
  { tool: 'audit', mode: 'risk-report' satisfies AuditMode },
  { tool: 'audit', mode: 'strings' satisfies AuditMode },
  { tool: 'audit', mode: 'taint-flow' satisfies AuditMode, deep: true },
  { tool: 'audit', mode: 'license-audit' satisfies AuditMode },
]

const MIGRATION_CHECK_STAGES: readonly WorkflowStageSpec[] = [
  { tool: 'forward', mode: 'dependency-check' satisfies ForwardMode },
  { tool: 'forward', mode: 'recipe-audit' satisfies ForwardMode, usesForwardTarget: true },
  { tool: 'forward', mode: 'semantic-migrate' satisfies ForwardMode, usesForwardTarget: true },
  { tool: 'forward', mode: 'cross-platform-precheck' satisfies ForwardMode, usesForwardTarget: true },
]

/**
 * The six built-in workflows.
 *
 * - audit-full / release-full / fix-loop: the legacy v3 presets, unchanged stage for stage.
 * - reverse-inspect: a jar in, a readable decompiled tree plus a string/obfuscation
 *   picture out; auto-mounts a mapping table when the jar is obfuscated.
 * - security-audit: a jar in, the risk dossier out (deep taint-flow only when deep
 *   analysis is enabled in the plugin config).
 * - migration-check: a project directory in, the porting checklist out.
 */
export const WORKFLOWS: Record<PipelinePreset, WorkflowDefinition> = {
  'audit-full': {
    id: 'audit-full',
    title: 'Full jar audit',
    description: 'preflight → obfuscation-pipeline → risk-report → license-audit over a jar',
    accepts: ['jar'],
    probe: 'fixed',
    requiresOwnership: true,
    stages: AUDIT_FULL_STAGES,
  },
  'release-full': {
    id: 'release-full',
    title: 'Full release preflight',
    description: 'dependency-check → recipe-audit → cross-platform-precheck → release-check over a project',
    accepts: ['workspace'],
    probe: 'fixed',
    requiresOwnership: false,
    stages: RELEASE_FULL_STAGES,
  },
  'fix-loop': {
    id: 'fix-loop',
    title: 'Read-only checks then autofix patch',
    description: 'cross-platform-precheck → recipe-audit → perf-scan, then refactor-patch (autofix) over the findings',
    accepts: ['workspace'],
    probe: 'fixed',
    requiresOwnership: false,
    stages: FIX_LOOP_STAGES,
  },
  'reverse-inspect': {
    id: 'reverse-inspect',
    title: 'Reverse-inspect a jar',
    description: 'autoProbe → preflight → obfuscation-pipeline → decompile (mapping auto-mounted when obfuscated) → strings',
    accepts: ['jar'],
    probe: 'auto',
    requiresOwnership: true,
    stages: REVERSE_INSPECT_STAGES,
  },
  'migration-check': {
    id: 'migration-check',
    title: 'Migration readiness check',
    description: 'autoProbe → dependency-check → recipe-audit → semantic-migrate → cross-platform-precheck over a project',
    accepts: ['workspace'],
    probe: 'auto',
    requiresOwnership: false,
    stages: MIGRATION_CHECK_STAGES,
  },
  'security-audit': {
    id: 'security-audit',
    title: 'Security audit of a jar',
    description: 'autoProbe → preflight → obfuscation-pipeline → risk-report → strings → taint-flow (deep) → license-audit',
    accepts: ['jar'],
    probe: 'auto',
    requiresOwnership: true,
    stages: SECURITY_AUDIT_STAGES,
  },
}

/** Defensive lookup: an unknown preset falls back to audit-full (the parser already rejects unknown names). */
export function workflowFor(preset: PipelinePreset | string): WorkflowDefinition {
  const found = (WORKFLOWS as Record<string, WorkflowDefinition | undefined>)[preset]
  return found ?? WORKFLOWS['audit-full']
}

/** Presets that accept a target kind — used for the "presets for this target" hint on kind mismatch. */
export function presetsForKind(kind: ProbeTargetKind): PipelinePreset[] {
  return PIPELINE_PRESETS.filter((preset) => WORKFLOWS[preset].accepts.includes(kind))
}

export function isAutoProbedPreset(preset: PipelinePreset): boolean {
  return (AUTO_PROBED_PRESETS as readonly string[]).includes(preset)
}

const TOOL_REGISTRY_NAME: Record<WorkflowTool, string> = {
  decompiler: 'decompile_mc_mod_jar',
  audit: 'mc_mod_audit',
  forward: 'mc_mod_forward',
  bridge: 'mc_mod_bridge',
}

function bad(message: string, hint?: string): never {
  throw new DecompileError('E_BAD_ARGUMENT', message, hint === undefined ? undefined : { hint })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Validate and normalise a custom workflow supplied by the caller. Throws
 * `E_BAD_ARGUMENT` with a path-prefixed message for anything malformed; never
 * runs a stage here.
 */
export function normalizeWorkflowDefinition(raw: unknown): WorkflowDefinition {
  let source: unknown = raw
  if (typeof raw === 'string') {
    try {
      source = JSON.parse(raw) as unknown
    } catch {
      bad('workflow must be a JSON object with a `stages` array', 'Pass workflow as an object: { "stages": [ { "id": "preflight", "tool": "decompiler", "mode": "preflight" }, … ] }.')
    }
  }
  if (!isRecord(source)) bad('workflow must be an object with a `stages` array', 'Pass workflow as an object: { "stages": [ { "id": "preflight", "tool": "decompiler", "mode": "preflight" }, … ] }.')
  const stagesRaw = source.stages
  if (!Array.isArray(stagesRaw) || stagesRaw.length === 0) bad('workflow needs a non-empty `stages` array')
  if (stagesRaw.length > MAX_WORKFLOW_STAGES) bad(`workflow has ${stagesRaw.length} stages; the maximum is ${MAX_WORKFLOW_STAGES}`)

  const ids: string[] = []
  const pending: Array<{ raw: Record<string, unknown>; id: string; index: number }> = []
  for (let index = 0; index < stagesRaw.length; index += 1) {
    const entry = stagesRaw[index]
    const at = `workflow stage #${index + 1}`
    if (!isRecord(entry)) bad(`${at} must be an object`)
    const tool = entry.tool
    if (tool !== 'decompiler' && tool !== 'audit' && tool !== 'forward' && tool !== 'bridge') {
      bad(`${at} has tool "${String(tool)}"; expected decompiler, audit, forward or bridge`)
    }
    const mode = typeof entry.mode === 'string' ? entry.mode.trim() : ''
    if (mode === '') bad(`${at} needs a non-empty \`mode\``)
    const registryTool = TOOL_REGISTRY_NAME[tool]
    if (!MODE_BY_REF.has(`${registryTool}/${mode}`)) {
      bad(`${at}: tool "${tool}" has no mode "${mode}"`, `Use a mode listed for ${registryTool} in docs/design/v400-mode-convergence.md.`)
    }
    const id = typeof entry.id === 'string' && entry.id.trim() !== '' ? entry.id.trim() : mode
    if (ids.includes(id)) bad(`${at}: duplicate stage id "${id}"`, 'Give every stage a unique `id` so `needs`, `when` and `inputs` can refer to it.')
    ids.push(id)
    pending.push({ raw: entry, id, index })
  }

  const stages: WorkflowStageSpec[] = []
  for (const { raw: entry, id, index } of pending) {
    const at = `workflow stage "${id}"`
    const spec: WorkflowStageSpec = {
      id,
      tool: entry.tool as WorkflowTool,
      mode: (entry.mode as string).trim(),
    }
    if (entry.targets !== undefined) {
      if (!Array.isArray(entry.targets) || entry.targets.some((target) => target !== 'jar' && target !== 'workspace')) {
        bad(`${at}: targets must be an array containing "jar" and/or "workspace"`)
      }
      spec.targets = entry.targets as ProbeTargetKind[]
    }
    for (const flag of ['deep', 'usesMapping', 'usesForwardTarget', 'patchFromFindings'] as const) {
      if (entry[flag] !== undefined) {
        if (typeof entry[flag] !== 'boolean') bad(`${at}: ${flag} must be a boolean`)
        spec[flag] = entry[flag] as boolean
      }
    }
    if (entry.args !== undefined) {
      if (!isRecord(entry.args)) bad(`${at}: args must be an object`)
      spec.args = entry.args
    }
    if (entry.needs !== undefined) {
      if (!Array.isArray(entry.needs) || entry.needs.some((need) => typeof need !== 'string')) {
        bad(`${at}: needs must be an array of stage ids`)
      }
      for (const need of entry.needs as string[]) {
        if (!ids.includes(need)) bad(`${at} needs unknown stage "${need}"`, `Known stages: ${ids.join(', ')}.`)
        if (need === id) bad(`${at} cannot need itself`)
      }
      spec.needs = entry.needs as string[]
    } else {
      // Default: chain to the previous stage (an explicit [] makes a stage independent).
      spec.needs = index > 0 ? [ids[index - 1]!] : []
    }
    if (entry.when !== undefined) {
      if (typeof entry.when !== 'string' || entry.when.trim() === '') bad(`${at}: when must be a non-empty condition string`)
      try {
        validateCondition(entry.when)
      } catch (error) {
        bad(`${at}: invalid condition: ${error instanceof Error ? error.message : String(error)}`, 'Conditions support && || ! == != >= <= > <, parentheses, dotted paths into probe / mapping / stages.')
      }
      spec.when = entry.when
    }
    if (entry.onFailure !== undefined) {
      if (typeof entry.onFailure !== 'string' || !(FAILURE_POLICIES as readonly string[]).includes(entry.onFailure)) {
        bad(`${at}: onFailure must be one of ${FAILURE_POLICIES.join(', ')}`)
      }
      spec.onFailure = entry.onFailure as FailurePolicy
    } else {
      spec.onFailure = 'continue'
    }
    if (entry.inputs !== undefined) {
      if (!isRecord(entry.inputs)) bad(`${at}: inputs must be an object of raw argument name → value or $reference`)
      for (const [name, value] of Object.entries(entry.inputs)) {
        if (name.trim() === '') bad(`${at}: inputs has an empty argument name`)
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
          bad(`${at}: input "${name}" must be a string, number or boolean (use "$stages.<id>.findings" to pass an array)`)
        }
      }
      spec.inputs = entry.inputs
    }
    stages.push(spec)
  }

  // Cycle check (Kahn) over explicit + default needs.
  const remaining = new Map(stages.map((stage) => [stage.id!, new Set(stage.needs ?? [])]))
  let progressed = true
  while (progressed) {
    progressed = false
    for (const [id, needs] of remaining) {
      for (const need of [...needs]) if (!remaining.has(need)) needs.delete(need)
      if (needs.size === 0) {
        remaining.delete(id)
        progressed = true
      }
    }
  }
  if (remaining.size > 0) {
    bad(`workflow has a dependency cycle involving: ${[...remaining.keys()].join(', ')}`, 'needs lists must form a DAG; a stage cannot wait on itself through a chain.')
  }

  const acceptsRaw = source.accepts
  let accepts: ProbeTargetKind[] = ['jar', 'workspace']
  if (acceptsRaw !== undefined) {
    if (!Array.isArray(acceptsRaw) || acceptsRaw.length === 0 || acceptsRaw.some((kind) => kind !== 'jar' && kind !== 'workspace')) {
      bad('workflow accepts must be a non-empty array containing "jar" and/or "workspace"')
    }
    accepts = acceptsRaw as ProbeTargetKind[]
  }
  const touchesJarLayer = stages.some((stage) => stage.tool === 'decompiler' || stage.tool === 'audit')
  const requiresOwnership = source.requiresOwnership === true || touchesJarLayer
  const title = typeof source.title === 'string' && source.title.trim() !== '' ? source.title.trim() : 'Custom workflow'
  const description =
    typeof source.description === 'string' && source.description.trim() !== ''
      ? source.description.trim()
      : `custom workflow: ${ids.join(' → ')}`
  return {
    id: 'custom',
    title,
    description,
    accepts,
    probe: 'auto',
    requiresOwnership,
    stages,
    custom: true,
  }
}
