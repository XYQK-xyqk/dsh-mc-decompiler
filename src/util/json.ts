/**
 * Lossless-JSON normalisation for tool return values.
 *
 * The Harness validates every tool result with a strict "lossless JSON" check:
 * a returned value must survive `JSON.parse(JSON.stringify(value))` with no
 * information lost. That rules out explicitly-present `undefined` properties,
 * `NaN` / `Infinity`, `Error` instances, `Date`, `Map`, `Set`, functions and
 * bigints — all of which a rich report object can pick up accidentally when an
 * optional field is assigned from a possibly-missing value.
 *
 * `toLossless()` walks the value once and rewrites those cases into plain JSON
 * (dropping undefined object keys, turning undefined array slots into null),
 * so the report can carry optional data without tripping the validator.
 */

function visit(value: unknown): unknown {
  if (value === null) return null

  const kind = typeof value
  if (kind === 'string' || kind === 'boolean') return value
  if (kind === 'number') return Number.isFinite(value as number) ? value : null
  if (kind === 'bigint') return String(value)
  if (kind === 'undefined' || kind === 'function' || kind === 'symbol') return undefined

  if (Array.isArray(value)) {
    return value.map((item) => {
      const next = visit(item)
      return next === undefined ? null : next
    })
  }

  if (value instanceof Date) {
    const time = value.getTime()
    return Number.isFinite(time) ? value.toISOString() : null
  }

  if (value instanceof Error) {
    return { name: value.name, message: value.message }
  }

  if (value instanceof Map) {
    const out: Record<string, unknown> = {}
    for (const [key, item] of value.entries()) {
      const next = visit(item)
      if (next !== undefined) out[String(key)] = next
    }
    return out
  }

  if (value instanceof Set) {
    return [...value.values()].map((item) => {
      const next = visit(item)
      return next === undefined ? null : next
    })
  }

  const record = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(record)) {
    const next = visit(record[key])
    if (next !== undefined) out[key] = next
  }
  return out
}

export function toLossless<T>(value: T): T {
  return visit(value) as T
}
