/**
 * Argument coercion and the canonical parameter names, for every tool.
 *
 * v3.0.0 gave the seven tools one vocabulary: `target` (what this run operates
 * on), `compareTarget` (the other side of a comparison) and `write` (whether
 * anything lands on disk). Each tool used to spell these three differently —
 * `jarPath` / `root` / `sourceDir` for the first, `compareWith` /
 * `compareJarPath` / `libraryDir` for the second, and a mix of `apply` with an
 * inverted `dryRun` for the third — so an agent had to learn six spellings of
 * three ideas.
 *
 * v5.0.0 removes the v3.x spellings. A removed spelling is rejected with
 * `E_BAD_ARGUMENT` and a short migration hint rather than silently ignored,
 * because a caller that still sends `jarPath` is otherwise likely to run on
 * the wrong input or fail with a confusing missing-`target` error.
 *
 * Two rules are worth stating because they are the reason this file exists:
 *
 *  - **Canonical names only.** `target`, `compareTarget` and `write` are the
 *    only accepted spellings; removed aliases are rejected even when a
 *    canonical name is also present.
 *  - **No silent fallback.** A removed alias, or a missing required target,
 *    raises `E_BAD_ARGUMENT` with a migration hint instead of being ignored.
 */

import { DecompileError } from '../core/errors.js'

/* -------------------------------------------------------------------------- */
/* primitives (moved here from args.ts)                                       */
/* -------------------------------------------------------------------------- */

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

export function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export function asNumber(value: unknown, fallback: number | undefined, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

export function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').map((entry) => entry.trim())
  }
  if (typeof value === 'string') {
    return value
      .split(/[,\n]/)
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '')
  }
  return []
}

/** Required string argument with one clear error when it is missing. */
export function requiredString(raw: Record<string, unknown>, key: string, hint: string): string {
  const value = asString(raw[key])
  if (value === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', `${key} is required for this mode.`, { hint })
  }
  return value
}

/** Enum argument: returns the fallback when omitted, rejects unknown values. */
export function oneOf<T extends string>(
  raw: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  fallback?: T,
): T {
  const value = asString(raw[key])
  if (value === undefined) {
    if (fallback !== undefined) return fallback
    throw new DecompileError('E_BAD_ARGUMENT', `${key} must be one of: ${allowed.join(', ')}`)
  }
  if (!(allowed as readonly string[]).includes(value)) {
    throw new DecompileError('E_BAD_ARGUMENT', `${key} must be one of: ${allowed.join(', ')}`)
  }
  return value as T
}

/* -------------------------------------------------------------------------- */
/* canonical names                                                            */
/* -------------------------------------------------------------------------- */

export type CanonicalArg = 'target' | 'compareTarget' | 'write'

export interface ResolvedArg<T> {
  value: T
  /** The field the value actually came from. */
  from: string
}

export interface TargetSpec {
  /** Removed v3.x spellings this tool rejects with a migration hint. */
  removedAliases?: readonly string[]
  /** `true` when the mode cannot run without a target. */
  required?: boolean
  /** Human label for messages, e.g. `a project directory`. */
  label?: string
}

function rejectRemovedAliases(raw: Record<string, unknown>, removed: readonly string[], canonical: CanonicalArg): void {
  const present = removed.filter((name) => Object.prototype.hasOwnProperty.call(raw, name) && raw[name] !== undefined)
  if (present.length === 0) return
  const list = present.map((name) => `\`${name}\``).join(', ')
  throw new DecompileError('E_BAD_ARGUMENT', `${list} ${present.length === 1 ? 'was' : 'were'} removed in v5.0.0.`, {
    hint: `Use \`${canonical}\` instead of ${list}; the v3.x parameter aliases are no longer accepted.`,
  })
}

/**
 * Resolve the canonical `target` argument.
 */
export function resolveTarget(raw: Record<string, unknown>, spec: TargetSpec = {}): ResolvedArg<string> | undefined {
  const label = spec.label ?? 'a jar or a project directory'
  rejectRemovedAliases(raw, spec.removedAliases ?? ['jarPath', 'root', 'sourceDir', 'path'], 'target')
  const value = asString(raw.target)
  if (value !== undefined) return { value, from: 'target' }
  if (spec.required === true) {
    throw new DecompileError('E_BAD_ARGUMENT', 'target is required for this mode.', {
      hint: `Pass target: ${label}.`,
    })
  }
  return undefined
}

/** Resolve the canonical `compareTarget` argument; same rules as `target`. */
export function resolveCompareTarget(raw: Record<string, unknown>, spec: TargetSpec = {}): ResolvedArg<string> | undefined {
  const label = spec.label ?? 'the other side of the comparison'
  rejectRemovedAliases(
    raw,
    spec.removedAliases ?? ['compareWith', 'compareJarPath', 'libraryDir', 'right', 'rightPath'],
    'compareTarget',
  )
  const value = asString(raw.compareTarget)
  if (value !== undefined) return { value, from: 'compareTarget' }
  if (spec.required === true) {
    throw new DecompileError('E_BAD_ARGUMENT', 'compareTarget is required for this mode.', {
      hint: `Pass compareTarget: ${label}.`,
    })
  }
  return undefined
}

export interface WriteSpec {
  /** What an omitted `write` means for this tool. */
  defaultWhenOmitted: boolean
  /** Removed v3.x spellings this tool rejects (forward exempts its canonical `apply`). */
  removedAliases?: readonly string[]
}

/**
 * Resolve the canonical `write` argument.
 */
export function resolveWrite(raw: Record<string, unknown>, spec: WriteSpec): ResolvedArg<boolean> {
  rejectRemovedAliases(raw, spec.removedAliases ?? ['apply', 'dryRun'], 'write')
  if (typeof raw.write === 'boolean') return { value: raw.write, from: 'write' }
  return { value: spec.defaultWhenOmitted, from: 'default' }
}

/* -------------------------------------------------------------------------- */
/* descriptions, written once                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Parameter descriptions shared by every tool.
 *
 * The seven schemas used to repeat these sentences verbatim — 81 KB of
 * declarations whose redundancy is paid for on every agent turn that loads the
 * tool list. One string per idea, referenced by the schemas.
 */
export const COMMON_DESCRIPTIONS = {
  target:
    'What this run operates on: a jar for the audit/decompile/bridge tools, a project directory for toolkit/forward/author/workspace.',
  compareTarget: 'The other side of a comparison: another jar, or an older source tree.',
  write:
    'Write the result to disk. Omitted keeps the tool default (generators do not write unless asked; the rest write).',
  verifyBuild:
    'After writing, compile the result with javac or ./gradlew --offline and report errors as BUILD_COMPILE_ERROR findings. A missing toolchain is reported as a note, never as success.',
  targetEnum: (values: readonly string[]): string => `Loader and Minecraft version, e.g. ${values.slice(0, 3).map((value) => `"${value}"`).join(', ')}.`,
} as const
