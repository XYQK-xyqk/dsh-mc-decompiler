/**
 * Argument coercion shared by the extension tools.
 *
 * Kept tiny on purpose: the toolkit keeps its own copy because it also owns
 * its validation rules; the extension tools only need the same primitives.
 */

import { DecompileError } from '../core/errors.js'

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
