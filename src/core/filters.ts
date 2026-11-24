/**
 * Exclude filters ("blacklist") for classes and resources.
 *
 * A pattern may be written the way a user thinks about it — `com.example`,
 * `com/example/**`, `*.accesswidener` — and is matched against both the class
 * internal name (`com/example/Foo`) and the entry path inside the jar. Matching
 * only ever *removes* work; it never changes what the decompiler is asked to do
 * beyond shrinking the `only` list.
 */

export interface FilterSet {
  patterns: string[]
  isEmpty: boolean
  matches(path: string): boolean
  /** True when the pattern list would exclude every class in `names`. */
  matchesAll(names: readonly string[]): boolean
}

const CACHE_LIMIT = 4000

export function compileFilters(patterns: readonly string[] | undefined): FilterSet {
  const cleaned = (patterns ?? []).map((pattern) => pattern.trim()).filter((pattern) => pattern.length > 0)
  const cache = new Map<string, boolean>()
  const matchers = cleaned.map((pattern) => ({ pattern, regex: globToRegExp(pattern) }))

  const matches = (path: string): boolean => {
    if (cleaned.length === 0) return false
    const cached = cache.get(path)
    if (cached !== undefined) return cached
    const normalized = normalize(path)
    let result = false
    for (const matcher of matchers) {
      if (matcher.regex.test(normalized)) {
        result = true
        break
      }
    }
    if (cache.size < CACHE_LIMIT) cache.set(path, result)
    return result
  }

  return {
    patterns: cleaned,
    isEmpty: cleaned.length === 0,
    matches,
    matchesAll(names) {
      if (cleaned.length === 0) return false
      return names.length > 0 && names.every((name) => matches(name))
    },
  }
}

export function normalizePath(path: string): string {
  return normalize(path)
}

function normalize(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '')
}

/**
 * Convert a user pattern to an anchored regular expression.
 *
 * - `**` matches across separators, `*` matches within one segment
 * - a trailing `/` (or a bare package prefix without wildcard) matches the subtree
 * - dots are accepted as package separators and rewritten to `/`
 */
export function globToRegExp(pattern: string): RegExp {
  let body = normalize(pattern)
  const subtree = body.endsWith('/')
  body = body.replace(/\/+$/, '')

  // Dots are ambiguous in globs; for Java packages `com.example` is what people
  // type, and no legitimate jar entry uses a dot as a separator before the file
  // extension, so rewrite dots that are not followed by a wildcard or an
  // extension-like suffix.
  body = body.replace(/\.(?![*])/g, '/')

  const segments: string[] = []
  let index = 0
  while (index < body.length) {
    const char = body[index]
    if (char === '*') {
      if (body[index + 1] === '*') {
        segments.push('.*')
        index += 2
      } else {
        segments.push('[^/]*')
        index += 1
      }
    } else {
      segments.push(escapeRegExp(char))
      index += 1
    }
  }

  const suffix = subtree ? '(?:/.*)?' : '(?:/.*)?'
  return new RegExp(`^${segments.join('')}${suffix}$`)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function describeFilters(filters: FilterSet): string {
  if (filters.isEmpty) return 'no exclude patterns'
  return `${filters.patterns.length} exclude pattern(s): ${filters.patterns.join(', ')}`
}
