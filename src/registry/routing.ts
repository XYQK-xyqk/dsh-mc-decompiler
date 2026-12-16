/**
 * v4.0.0 routing decision — pure (no tool imports, no I/O besides one stat).
 *
 * Given a tool name, the raw arguments and the working directory, decide one of:
 *
 *   pass      — run the tool exactly as asked (target kind matches, no target,
 *               a `both` mode, an unknown mode, or a consent-gated alias whose
 *               caller did not confirm consent).
 *   redirect  — one hop to the owning tool/mode, with arguments re-spelled and
 *               provenance for `meta.redirectedFrom`.
 *   throw     — the primary target kind contradicts the mode and no counterpart
 *               is available (or the counterpart needs consent the caller has
 *               not given). The error names what was expected and what arrived.
 *
 * The middleware calls the destination tool's raw `execute` directly, so a
 * route is always exactly one hop.
 */

import { statSync } from 'node:fs'
import { DecompileError, type ErrorCode } from '../core/errors.js'
import { expandPath } from '../tool/schema.js'
import { MODE_BY_REF, type ModeEntry, type ModeRef, type ToolName } from './modes.js'
import {
  CONVERGENCE_REDIRECTS,
  KIND_COUNTERPARTS,
  ROUTE_TARGET_MODULES,
  type ArgAlignmentRecord,
  type ConvergenceRule,
  type KindCounterpartRule,
  type RedirectProvenance,
  type TargetKind,
} from './routes.js'

export interface RouteOptions {
  /** Working directory relative targets resolve against. */
  cwd: string
  /** Tool names registered in the current profile; when omitted, availability is not checked. */
  availableTools?: ReadonlySet<string>
  /** Test seam for target classification (absolute path in, kind or null out). */
  detectKind?: (absolutePath: string) => TargetKind | null
}

export interface PassDecision {
  kind: 'pass'
  ref: string
  targetKind: TargetKind | null
}

export interface RedirectDecision {
  kind: 'redirect'
  from: ModeRef
  to: ModeRef
  toTool: ToolName
  toMode: string
  alignedArgs: Record<string, unknown>
  provenance: RedirectProvenance
}

export type RoutingDecision = PassDecision | RedirectDecision

/** Classify a primary target on disk. Missing paths and unrecognised files return null (let the tool complain). */
export function detectTargetKind(absolutePath: string): TargetKind | null {
  try {
    const info = statSync(absolutePath)
    if (info.isDirectory()) return 'workspace'
    if (info.isFile() && /\.jar$/i.test(absolutePath)) return 'jar'
    return null
  } catch {
    return null
  }
}

/** First non-empty string among `names`, highest precedence first. */
function firstString(raw: Record<string, unknown>, names: readonly string[]): { arg: string; value: string } | undefined {
  for (const name of names) {
    const value = raw[name]
    if (typeof value === 'string' && value.trim() !== '') return { arg: name, value: value.trim() }
  }
  return undefined
}

interface PrimaryTarget {
  /** Argument name the path came from. */
  arg: string
  /** Absolute, expanded path. */
  path: string
}

/**
 * Which argument holds the primary target of this tool/mode.
 *
 * Modes without a filesystem target of their own (history, batch control,
 * pipeline, context, reports, checkpoint, …) return undefined: they pass.
 * `both` modes (diff, package, pipeline, api-compat) are never probed.
 */
export function probePrimaryTarget(tool: ToolName, mode: string, raw: Record<string, unknown>, cwd: string): PrimaryTarget | undefined {
  let hit: { arg: string; value: string } | undefined
  switch (tool) {
    case 'decompile_mc_mod_jar': {
      if (mode === 'search') hit = firstString(raw, ['outputDir'])
      else if (mode === 'preview') hit = firstString(raw, ['previewPath', 'outputDir'])
      else if (mode === 'diff' || mode === 'package' || mode === 'history' || mode === 'batch' || mode === 'batch-status' || mode === 'batch-control') hit = undefined
      else hit = firstString(raw, ['target', 'jarPath', 'root', 'sourceDir'])
      break
    }
    case 'mc_mod_audit':
      hit = firstString(raw, ['target', 'jarPath', 'root', 'sourceDir'])
      break
    case 'mc_mod_forward':
      hit = firstString(raw, ['root'])
      break
    case 'mc_mod_toolkit': {
      if (mode === 'logs') hit = firstString(raw, ['logPath'])
      else if (mode === 'changelog') hit = firstString(raw, ['left', 'leftPath']) ?? firstString(raw, ['root'])
      else hit = firstString(raw, ['root'])
      break
    }
    case 'mc_mod_bridge': {
      if (mode === 'cleanup' || mode === 'version-diff' || mode === 'extract-logic' || mode === 'semantic-diff') hit = firstString(raw, ['sourceDir'])
      else if (mode === 'search') hit = firstString(raw, ['sourceDir']) ?? firstString(raw, ['target', 'root'])
      else hit = firstString(raw, ['target', 'root'])
      break
    }
    case 'mc_mod_workspace': {
      if (mode === 'workspace') hit = firstString(raw, ['root'])
      else if (mode === 'explain') hit = firstString(raw, ['path'])
      else hit = undefined
      break
    }
    case 'author_mc_mod_code':
      hit = undefined
      break
  }
  if (hit === undefined) return undefined
  let resolved: string
  try {
    resolved = expandPath(hit.value, cwd)
  } catch {
    return undefined
  }
  return { arg: hit.arg, path: resolved }
}

function alignArgs(
  raw: Record<string, unknown>,
  rule: ConvergenceRule | KindCounterpartRule,
  toMode: string,
): { aligned: Record<string, unknown>; records: ArgAlignmentRecord[]; dropped: string[] } {
  const out: Record<string, unknown> = { ...raw }
  for (const key of rule.drop) delete out[key]
  const records: ArgAlignmentRecord[] = []
  for (const mapping of rule.align) {
    const source = mapping.from.find((name) => {
      const value = raw[name]
      if (value === undefined || value === null) return false
      return typeof value !== 'string' || value.trim() !== ''
    })
    if (source === undefined) continue
    const value = raw[source]
    out[mapping.to] = typeof value === 'string' ? value.trim() : value
    if (source !== mapping.to) records.push({ from: source, to: mapping.to })
  }
  out.mode = toMode
  const dropped = rule.drop.filter((key) => raw[key] !== undefined && out[key] === undefined)
  return { aligned: out, records, dropped }
}

function describeKind(kind: TargetKind): string {
  return kind === 'jar' ? 'a mod jar (.jar)' : 'a project / source directory'
}

function ensureTargetEnabled(toTool: ToolName, to: ModeRef, from: ModeRef, options: RouteOptions): void {
  if (options.availableTools === undefined) return
  if (options.availableTools.has(toTool)) return
  const info = ROUTE_TARGET_MODULES[toTool]
  const code = info?.code ?? 'E_INTERNAL'
  const flag = info?.flag ?? null
  throw new DecompileError(code, `${from} is routed to ${to}, but ${toTool} is disabled in this profile.`, {
    hint:
      flag === null
        ? `${toTool} is not registered in this profile; register it, or call a mode of an enabled tool.`
        : `Set \`${flag}: true\` in the plugin config (cordis.patch.yml) and reload the plugin, or call a mode of an enabled tool.`,
  })
}

function redirectDecision(
  rule: ConvergenceRule | KindCounterpartRule,
  reason: RedirectProvenance['reason'],
  entry: ModeEntry,
  raw: Record<string, unknown>,
  kind: TargetKind | null,
  options: RouteOptions,
  toTool: ToolName,
  toMode: string,
): RedirectDecision {
  const to = `${toTool}/${toMode}` as ModeRef
  const { aligned, records, dropped } = alignArgs(raw, rule, toMode)
  const provenance: RedirectProvenance = {
    from: rule.from,
    to,
    reason,
    cluster: rule.cluster,
    targetKind: kind,
    declaredInputKind: entry.inputKind,
    parameterAlignment: records,
    droppedArgs: dropped,
    note: rule.note,
  }
  return {
    kind: 'redirect',
    from: rule.from,
    to,
    toTool,
    toMode,
    alignedArgs: aligned,
    provenance,
  }
}

/**
 * Decide how one call should be handled.
 *
 * Throws `DecompileError` (`E_TARGET_KIND_MISMATCH`, or the destination's
 * disabled code) only when the caller must change the call before it can run.
 */
export function decideRouting(tool: ToolName, rawArgs: unknown, options: RouteOptions): RoutingDecision {
  const raw = rawArgs !== null && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : undefined
  if (raw === undefined) return { kind: 'pass', ref: `${tool}/`, targetKind: null }

  const modeValue = raw.mode
  const mode = typeof modeValue === 'string' && modeValue.trim() !== '' ? modeValue.trim() : tool === 'decompile_mc_mod_jar' ? 'decompile' : undefined
  const refString = `${tool}/${mode ?? ''}`
  const entry = mode !== undefined ? MODE_BY_REF.get(refString) : undefined
  if (entry === undefined) return { kind: 'pass', ref: refString, targetKind: null }
  const ref = refString as ModeRef

  // 1. What is on disk?
  const target = entry.inputKind === 'both' ? undefined : probePrimaryTarget(tool, entry.name, raw, options.cwd)
  const detect = options.detectKind ?? detectTargetKind
  const targetKind: TargetKind | null = target === undefined ? null : detect(target.path)

  const convergence = CONVERGENCE_REDIRECTS.find((rule) => rule.from === ref)
  const mismatch = targetKind !== null && entry.inputKind !== 'both' && targetKind !== entry.inputKind

  if (mismatch && target !== undefined && targetKind !== null) {
    // 2a. The target kind contradicts the mode. Prefer a convergence destination
    //     that accepts the kind on disk (decompile.diff is `both`), then a
    //     declared cross-layer counterpart.
    if (convergence !== undefined) {
      const destEntry = MODE_BY_REF.get(convergence.to)
      const destAccepts = destEntry !== undefined && (destEntry.inputKind === 'both' || destEntry.inputKind === targetKind)
      // decompile.risks / strings carry consent already; only consent-gated aliases need a check.
      const consentOk = convergence.requiresOwnershipConfirmation !== true || raw.iOwnTheRights === true
      if (destAccepts && consentOk) {
        const toTool = convergence.to.split('/')[0] as ToolName
        const toMode = convergence.to.slice(toTool.length + 1)
        ensureTargetEnabled(toTool, convergence.to, ref, options)
        return redirectDecision(convergence, convergence.reason, entry, raw, targetKind, options, toTool, toMode)
      }
    }
    const counterpart = KIND_COUNTERPARTS.find((rule) => rule.from === ref && rule.when === targetKind)
    if (counterpart !== undefined) {
      if (counterpart.requiresOriginalityConfirmation === true && raw.iUnderstandOriginality !== true) {
        throw new DecompileError(
          'E_TARGET_KIND_MISMATCH',
          `${ref} expects ${describeKind(entry.inputKind === 'jar' ? 'jar' : 'workspace')}, but ${target.arg} points at ${describeKind(targetKind)}: ${target.path}`,
          {
            hint: `The counterpart ${counterpart.to} can handle this target, but its parser requires \`iUnderstandOriginality: true\` (the toolkit's originality confirmation). Pass \`iUnderstandOriginality: true\` to route the call, or pass ${describeKind(entry.inputKind === 'jar' ? 'jar' : 'workspace')} instead.`,
            detail: { tool, mode: entry.name, expected: entry.inputKind, actual: targetKind, arg: target.arg, path: target.path, counterpart: counterpart.to },
          },
        )
      }
      if (counterpart.requiresOwnershipConfirmation === true && raw.iOwnTheRights !== true) {
        throw new DecompileError(
          'E_TARGET_KIND_MISMATCH',
          `${ref} expects ${describeKind(entry.inputKind === 'jar' ? 'jar' : 'workspace')}, but ${target.arg} points at ${describeKind(targetKind)}: ${target.path}`,
          {
            hint: `${entry.inputKind === 'jar' || targetKind === 'jar' ? 'The compiled side is ownership-gated' : 'The destination is ownership-gated'}: the counterpart ${counterpart.to} can handle this target, but only after you pass \`iOwnTheRights: true\`. Otherwise pass ${describeKind(entry.inputKind === 'jar' ? 'jar' : 'workspace')} instead.`,
            detail: { tool, mode: entry.name, expected: entry.inputKind, actual: targetKind, arg: target.arg, path: target.path, counterpart: counterpart.to },
          },
        )
      }
      const toTool = counterpart.to.split('/')[0] as ToolName
      const toMode = counterpart.to.slice(toTool.length + 1)
      ensureTargetEnabled(toTool, counterpart.to, ref, options)
      return redirectDecision(counterpart, 'input-kind-mismatch', entry, raw, targetKind, options, toTool, toMode)
    }
    throw new DecompileError(
      'E_TARGET_KIND_MISMATCH',
      `${ref} expects ${describeKind(entry.inputKind === 'jar' ? 'jar' : 'workspace')}, but ${target.arg} points at ${describeKind(targetKind)}: ${target.path}`,
      {
        hint: `Pass ${describeKind(entry.inputKind === 'jar' ? 'jar' : 'workspace')} as ${target.arg}. The convergence table (docs/design/v400-mode-convergence.md) records which modes accept each layer; this pair has no automatic counterpart.`,
        detail: { tool, mode: entry.name, expected: entry.inputKind, actual: targetKind, arg: target.arg, path: target.path },
      },
    )
  }

  // 3. Same-kind (or unclassified) target: apply a convergence redirect / alias.
  if (convergence !== undefined) {
    const consentMissing = convergence.requiresOwnershipConfirmation === true && raw.iOwnTheRights !== true
    if (consentMissing) return { kind: 'pass', ref, targetKind }
    const toTool = convergence.to.split('/')[0] as ToolName
    const toMode = convergence.to.slice(toTool.length + 1)
    ensureTargetEnabled(toTool, convergence.to, ref, options)
    return redirectDecision(convergence, convergence.reason, entry, raw, targetKind, options, toTool, toMode)
  }

  return { kind: 'pass', ref, targetKind }
}
