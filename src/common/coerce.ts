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
 * The old names still work: they are deprecated aliases, and using one leaves a
 * line in the report's `notes` so the caller learns the new spelling. They are
 * extended through v4.x and are only scheduled for removal in v5.0.0.
 *
 * Two rules are worth stating because they are the reason this file exists:
 *
 *  - **A conflict is an error, not a preference.** When two aliases carry two
 *    different values and the canonical name is absent, there is no defensible
 *    pick: the caller meant one of them. Silently choosing is how a run analyses
 *    the wrong jar while reporting success.
 *  - **The canonical name wins over an alias**, and the ignored alias is
 *    mentioned in `notes` rather than dropped in silence.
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

/** Every spelling a tool may use for "the thing this run operates on". */
export const TARGET_ALIASES = ['jarPath', 'root', 'sourceDir', 'path'] as const

/** Every spelling a tool may use for "the other side of a comparison". */
export const COMPARE_ALIASES = ['compareWith', 'compareJarPath', 'libraryDir'] as const

/** `apply` is a positive synonym of `write`; `dryRun` is its inverse. */
export const WRITE_ALIASES = ['apply'] as const
export const WRITE_INVERSE_ALIASES = ['dryRun'] as const

export interface ResolvedArg<T> {
  value: T
  /** The field the value actually came from. */
  from: string
  /** Deprecated names that were used, so the report can say so. */
  deprecated: string[]
  /** Deprecated names that were present but ignored because the canonical one won. */
  ignored: string[]
}

export interface TargetSpec {
  /** Old names this tool accepts, in the order they are documented. */
  aliases?: readonly string[]
  /** `true` when the mode cannot run without a target. */
  required?: boolean
  /** Human label for messages, e.g. `a project directory`. */
  label?: string
}

function collectAliases(raw: Record<string, unknown>, aliases: readonly string[]): Array<[string, string]> {
  const found: Array<[string, string]> = []
  for (const name of aliases) {
    const value = asString(raw[name])
    if (value !== undefined) found.push([name, value])
  }
  return found
}

/**
 * Resolve the canonical `target` argument.
 *
 * Precedence: `target` → the tool's deprecated aliases. Two aliases with two
 * different values and no `target` is a conflict and throws.
 */
export function resolveTarget(raw: Record<string, unknown>, spec: TargetSpec = {}): ResolvedArg<string> | undefined {
  const label = spec.label ?? 'a jar or a project directory'
  return resolveOneOf(raw, 'target', spec.aliases ?? [], spec.required === true, label)
}

/** Resolve the canonical `compareTarget` argument; same rules as `target`. */
export function resolveCompareTarget(raw: Record<string, unknown>, spec: TargetSpec = {}): ResolvedArg<string> | undefined {
  const label = spec.label ?? 'the other side of the comparison'
  return resolveOneOf(raw, 'compareTarget', spec.aliases ?? COMPARE_ALIASES, spec.required === true, label)
}

function resolveOneOf(
  raw: Record<string, unknown>,
  canonical: CanonicalArg,
  aliases: readonly string[],
  required: boolean,
  label: string,
): ResolvedArg<string> | undefined {
  const direct = asString(raw[canonical])
  const found = collectAliases(raw, aliases)

  if (direct !== undefined) {
    const ignored = found.filter(([, value]) => value !== direct).map(([name]) => name)
    return { value: direct, from: canonical, deprecated: [], ignored }
  }

  if (found.length === 0) {
    if (!required) return undefined
    throw new DecompileError('E_BAD_ARGUMENT', `${canonical} is required for this mode.`, {
      hint: `Pass ${canonical}: ${label}${aliases.length > 0 ? ` (the deprecated spellings ${aliases.map((name) => `\`${name}\``).join(', ')} are still accepted)` : ''}.`,
    })
  }

  const values = new Set(found.map(([, value]) => value))
  if (values.size > 1) {
    const listed = found.map(([name, value]) => `\`${name}\` = ${JSON.stringify(value)}`).join(', ')
    throw new DecompileError('E_BAD_ARGUMENT', `${canonical} was given twice with different values: ${listed}.`, {
      hint: `Pass a single \`${canonical}\`; the deprecated aliases are not a way to express two targets in one call.`,
    })
  }

  const [firstName] = found
  const deprecated = found.map(([name]) => name)
  return { value: firstName[1], from: firstName[0], deprecated, ignored: [] }
}

export interface WriteSpec {
  /** What an omitted `write` means for this tool. */
  defaultWhenOmitted: boolean
}

/**
 * Resolve the canonical `write` argument.
 *
 * `apply` is a positive synonym; `dryRun` is its inverse, which is the whole
 * reason this lives in one function instead of seven. Passing more than one of
 * the three is a conflict unless they agree.
 */
export function resolveWrite(raw: Record<string, unknown>, spec: WriteSpec): ResolvedArg<boolean> {
  const entries: Array<[string, boolean]> = []
  if (typeof raw.write === 'boolean') entries.push(['write', raw.write])
  for (const name of WRITE_ALIASES) {
    if (typeof raw[name] === 'boolean') entries.push([name, raw[name] as boolean])
  }
  for (const name of WRITE_INVERSE_ALIASES) {
    if (typeof raw[name] === 'boolean') entries.push([name, !(raw[name] as boolean)])
  }

  if (entries.length === 0) return { value: spec.defaultWhenOmitted, from: 'default', deprecated: [], ignored: [] }

  const direct = entries.find(([name]) => name === 'write')
  if (direct !== undefined) {
    const disagree = entries.filter(([name, value]) => name !== 'write' && value !== direct[1]).map(([name]) => name)
    if (disagree.length > 0) {
      // `write: true` next to `dryRun: true` is two opposite instructions. The
      // canonical name wins over a redundant alias, never over a contradiction:
      // the caller sent both, so only the caller knows which one they meant.
      const listed = entries.map(([name, value]) => `\`${name}\` = ${value}`).join(', ')
      throw new DecompileError('E_BAD_ARGUMENT', `write was given twice with opposite meanings: ${listed}.`, {
        hint: 'Pass `write`, or one deprecated field: `apply` means write, `dryRun: true` means do not.',
      })
    }
    return { value: direct[1], from: 'write', deprecated: [], ignored: [] }
  }

  const values = new Set(entries.map(([, value]) => value))
  if (values.size > 1) {
    const listed = entries.map(([name, value]) => `\`${name}\` = ${value}`).join(', ')
    throw new DecompileError('E_BAD_ARGUMENT', `write was given twice with opposite meanings: ${listed}.`, {
      hint: 'Pass `write`, or one deprecated field: `apply` means write, `dryRun: true` means do not.',
    })
  }

  const [firstName] = entries
  return { value: firstName[1], from: firstName[0], deprecated: entries.map(([name]) => name), ignored: [] }
}

/**
 * The `notes` lines that tell a caller it used an old spelling.
 *
 * One line per deprecated field, phrased the same way everywhere, because the
 * report is how an agent learns the new vocabulary.
 */
export function deprecationNotes(resolved: ResolvedArg<unknown>, canonical: string): string[] {
  const notes: string[] = []
  for (const name of resolved.deprecated) {
    notes.push(`\`${name}\` is deprecated since 3.0.0 — use \`${canonical}\`. The alias keeps working through 4.x and is scheduled for removal in 5.0.0.`)
  }
  for (const name of resolved.ignored) {
    notes.push(`\`${name}\` was ignored because \`${canonical}\` was also given.`)
  }
  return notes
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
    'What this run operates on: a jar for the audit/decompile/bridge tools, a project directory for toolkit/forward/author/workspace. Deprecated spellings: jarPath, root, sourceDir, path.',
  compareTarget: 'The other side of a comparison: another jar, or an older source tree. Deprecated spellings: compareWith, compareJarPath, libraryDir.',
  write:
    'Write the result to disk. Omitted keeps the tool default (generators do not write unless asked; the rest write). Deprecated spellings: apply (same meaning), dryRun (inverted).',
  verifyBuild:
    'After writing, compile the result with javac or ./gradlew --offline and report errors as BUILD_COMPILE_ERROR findings. A missing toolchain is reported as a note, never as success.',
  targetEnum: (values: readonly string[]): string => `Loader and Minecraft version, e.g. ${values.slice(0, 3).map((value) => `"${value}"`).join(', ')}.`,
} as const

/** Appended to the description of every deprecated alias field. */
export const DEPRECATED_ALIAS_DESCRIPTION = 'Deprecated since 3.0.0; still accepted through 4.x, prefer the canonical name. Scheduled for removal in 5.0.0.'
/**
 * The deprecation notes any tool owes its caller, derived from the raw arguments
 * alone.
 *
 * Used at a tool edge where the parsed arguments are not in scope (the
 * decompiler parses inside its executor), so the report can still say "you used
 * `jarPath`, the v3.0.0 spelling is `target`" without threading the parsed
 * object back out.
 */
export function notesForRawArgs(raw: unknown): string[] {
  const source = (raw ?? {}) as Record<string, unknown>
  const notes: string[] = []
  const target = resolveTarget(source, { aliases: ['jarPath', 'root', 'sourceDir'] })
  if (target !== undefined) notes.push(...deprecationNotes(target, 'target'))
  const compare = resolveCompareTarget(source, { aliases: ['compareWith', 'compareJarPath', 'libraryDir'] })
  if (compare !== undefined) notes.push(...deprecationNotes(compare, 'compareTarget'))
  const write = resolveWrite(source, { defaultWhenOmitted: false })
  notes.push(...deprecationNotes(write, 'write'))
  return notes
}
