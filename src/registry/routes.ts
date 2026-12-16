/**
 * v4.0.0 routing table — declarative, one hop, no tool imports.
 *
 * Two kinds of routes live here:
 *
 *  1. `CONVERGENCE_REDIRECTS` — the authority consolidations from the phase-1
 *     convergence table whose disposition is `redirect` or `alias` and whose
 *     destination accepts the call's target as declared. They fire whenever
 *     the caller invokes the superseded mode, and the middleware re-spells the
 *     arguments for the authority. `toolkit.changelog → decompile.diff` is the
 *     `alias` one: `diff` accepts a source directory as its primary target, so
 *     two source trees reach it without a jar. It only fires when the caller
 *     already passed `iOwnTheRights: true` (the decompile tool's gate).
 *  2. `KIND_COUNTERPARTS` — the same question asked at the other analysis
 *     layer. They fire only when the target on disk contradicts the mode's
 *     declared `inputKind` (a jar-only mode handed a source directory, or a
 *     workspace-only mode handed a jar).
 *
 * The middleware never invents a consent flag: a route whose destination is an
 * ownership-gated (or originality-gated) tool carries `requiresOwnershipConfirmation`
 * (or `requiresOriginalityConfirmation`). Convergence redirects then stay on
 * the legacy path when the caller did not confirm, and mismatch routes refuse
 * with a hint naming the counterpart and the flag it needs.
 */

import type { InputKind, ModeRef, ToolName } from './modes.js'

/** What the primary target on disk actually is. */
export type TargetKind = 'jar' | 'workspace'

export type RedirectReason = 'input-kind-mismatch' | 'convergence-redirect' | 'convergence-alias'

export const REDIRECT_REASONS: readonly RedirectReason[] = ['input-kind-mismatch', 'convergence-redirect', 'convergence-alias']

/** One parameter moved by the middleware: destination name plus source candidates in precedence order. */
export interface ArgMapping {
  /** Argument name the routed tool reads. */
  to: string
  /** Source argument names on the incoming call, highest precedence first. */
  from: readonly string[]
}

/** A same-kind authority consolidation (registry disposition `redirect` or `alias`). */
export interface ConvergenceRule {
  from: ModeRef
  to: ModeRef
  reason: 'convergence-redirect' | 'convergence-alias'
  cluster: string
  align: readonly ArgMapping[]
  /** Keys deleted from the routed arguments after alignment. */
  drop: readonly string[]
  /** The destination tool demands `iOwnTheRights: true`; never fabricated by the middleware. */
  requiresOwnershipConfirmation?: true
  note: string
}

/** A cross-layer counterpart tried only when the target kind contradicts the mode. */
export interface KindCounterpartRule {
  from: ModeRef
  /** Actual kind of the primary target that triggers this route. */
  when: TargetKind
  to: ModeRef
  cluster: string
  align: readonly ArgMapping[]
  /** Keys deleted from the routed arguments after alignment. */
  drop: readonly string[]
  /** The destination tool demands `iOwnTheRights: true`; never fabricated by the middleware. */
  requiresOwnershipConfirmation?: true
  /** The destination tool (mc_mod_toolkit) demands `iUnderstandOriginality: true`; never fabricated by the middleware. */
  requiresOriginalityConfirmation?: true
  note: string
}

/** One moved parameter, recorded in provenance. */
export interface ArgAlignmentRecord {
  from: string
  to: string
}

/** `meta.redirectedFrom` — the trace of one automatic route. */
export interface RedirectProvenance {
  /** `tool/mode` the caller asked for. */
  from: ModeRef
  /** `tool/mode` that actually ran. */
  to: ModeRef
  reason: RedirectReason
  cluster: string
  /** The detected primary-target kind; null when the target did not exist / was not recognisable. */
  targetKind: TargetKind | null
  /** The `inputKind` the caller's mode declares. */
  declaredInputKind: InputKind
  /** Parameters copied under a different name, in application order. */
  parameterAlignment: readonly ArgAlignmentRecord[]
  /** Parameters that were present on the incoming call and absent from the routed call. */
  droppedArgs: readonly string[]
  note: string
}

export interface RoutingMeta {
  redirectedFrom: RedirectProvenance
}

/** JSON Schema fragment shared by the tool output schemas (`meta` is optional). */
export const ROUTING_META_SCHEMA = {
  type: 'object',
  description: 'Present only when the routing middleware auto-forwarded this call; meta.redirectedFrom records the origin.',
  properties: {
    redirectedFrom: {
      type: 'object',
      properties: {
        from: { type: 'string' },
        to: { type: 'string' },
        reason: { type: 'string', enum: [...REDIRECT_REASONS] },
        cluster: { type: 'string' },
        targetKind: {
          description: 'The detected target kind, or null when the target could not be classified.',
          oneOf: [{ type: 'string', enum: ['jar', 'workspace'] }, { type: 'null' }],
        },
        declaredInputKind: { type: 'string', enum: ['jar', 'workspace', 'both'] },
        parameterAlignment: {
          type: 'array',
          items: {
            type: 'object',
            properties: { from: { type: 'string' }, to: { type: 'string' } },
          },
        },
        droppedArgs: { type: 'array', items: { type: 'string' } },
        note: { type: 'string' },
      },
    },
  },
} as const

export const CONVERGENCE_REDIRECTS: readonly ConvergenceRule[] = [
  {
    from: 'decompile_mc_mod_jar/risks',
    to: 'mc_mod_audit/risk-report',
    reason: 'convergence-redirect',
    cluster: 'jar-risk',
    align: [],
    drop: [],
    note: 'Jar risk grading is owned by mc_mod_audit/risk-report (risk scan + encryption + obfuscation). The decompile tool keeps only its preflight gate.',
  },
  {
    from: 'decompile_mc_mod_jar/strings',
    to: 'mc_mod_audit/strings',
    reason: 'convergence-redirect',
    cluster: 'strings',
    align: [{ to: 'minStringLength', from: ['minLength'] }],
    drop: ['minLength'],
    note: 'String / decryption analysis is owned by mc_mod_audit/strings; minLength is re-spelled as minStringLength.',
  },
  {
    from: 'mc_mod_bridge/version-diff',
    to: 'mc_mod_forward/api-compat',
    reason: 'convergence-redirect',
    cluster: 'api-surface',
    align: [
      { to: 'compareWith', from: ['sourceDir'] },
      { to: 'root', from: ['libraryDir', 'compareTarget', 'root', 'target'] },
    ],
    drop: ['sourceDir', 'libraryDir', 'compareTarget', 'root', 'target', 'compareWith', 'compareJarPath'],
    note: 'API-signature compatibility grading is owned by mc_mod_forward/api-compat. sourceDir (the older tree) becomes compareWith; libraryDir / root (the newer tree) becomes root.',
  },
  {
    from: 'mc_mod_toolkit/changelog',
    to: 'decompile_mc_mod_jar/diff',
    reason: 'convergence-alias',
    cluster: 'source-diff',
    align: [
      { to: 'target', from: ['left', 'leftPath'] },
      { to: 'compareTarget', from: ['compareTarget', 'right', 'rightPath', 'compareWith', 'compareJarPath'] },
    ],
    drop: ['root', 'left', 'leftPath', 'right', 'rightPath', 'target', 'compareTarget', 'compareWith', 'compareJarPath', 'libraryDir', 'title', 'version'],
    requiresOwnershipConfirmation: true,
    note: 'Two-tree text diff is owned by decompile_mc_mod_jar/diff; toolkit.changelog is its alias (a hash/churn summary). left becomes target (a source directory, no jar gate), right becomes compareTarget. The caller must already carry iOwnTheRights: true; without it the legacy changelog runs unchanged.',
  },
]

export const KIND_COUNTERPARTS: readonly KindCounterpartRule[] = [
  {
    from: 'mc_mod_audit/arch-map',
    when: 'workspace',
    to: 'mc_mod_toolkit/arch',
    cluster: 'architecture',
    align: [{ to: 'root', from: ['target', 'jarPath', 'root', 'sourceDir'] }],
    drop: ['target', 'jarPath', 'root', 'sourceDir', 'compareTarget', 'compareWith', 'compareJarPath', 'libraryDir'],
    requiresOriginalityConfirmation: true,
    note: 'arch-map is the jar-side package architecture view; for a project directory the source-side counterpart is mc_mod_toolkit/arch.',
  },
  {
    from: 'mc_mod_toolkit/arch',
    when: 'jar',
    to: 'mc_mod_audit/arch-map',
    cluster: 'architecture',
    align: [{ to: 'target', from: ['root'] }],
    drop: ['root'],
    requiresOwnershipConfirmation: true,
    note: 'toolkit.arch is the source-side package graph; a jar target belongs to the jar-side counterpart mc_mod_audit/arch-map. Requires the caller to pass iOwnTheRights: true.',
  },
  {
    from: 'mc_mod_bridge/version-diff',
    when: 'jar',
    to: 'mc_mod_audit/bytecode-diff',
    cluster: 'compiled-diff',
    align: [
      { to: 'compareJarPath', from: ['sourceDir'] },
      { to: 'target', from: ['libraryDir', 'compareTarget', 'root', 'target'] },
    ],
    drop: ['root', 'target', 'libraryDir', 'compareTarget', 'sourceDir'],
    requiresOwnershipConfirmation: true,
    note: 'version-diff grades two decompiled trees; when its sourceDir is a jar the compiled-artifact counterpart is mc_mod_audit/bytecode-diff. sourceDir (the older side) becomes compareJarPath; libraryDir (the newer side) becomes target. Requires the caller to pass iOwnTheRights: true.',
  },
]

/** Tools that can appear as a route destination, mapped to how they announce being disabled. */
export const ROUTE_TARGET_MODULES: Readonly<Partial<Record<ToolName, { flag: string | null; code: ErrorCode }>>> = {
  decompile_mc_mod_jar: { flag: null, code: 'E_INTERNAL' },
  author_mc_mod_code: { flag: 'enableAuthoring', code: 'E_AUTHORING_DISABLED' },
  mc_mod_toolkit: { flag: 'enableToolkit', code: 'E_TOOLKIT_DISABLED' },
  mc_mod_audit: { flag: 'enableAudit', code: 'E_AUDIT_DISABLED' },
  mc_mod_forward: { flag: 'enableForward', code: 'E_FORWARD_DISABLED' },
  mc_mod_bridge: { flag: 'enableBridge', code: 'E_BRIDGE_DISABLED' },
  mc_mod_workspace: { flag: 'enableWorkspace', code: 'E_WORKSPACE_DISABLED' },
}
import type { ErrorCode } from '../core/errors.js'
