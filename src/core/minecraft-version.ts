/**
 * Minecraft version hints extracted from a jar's own metadata.
 *
 * Loader metadata often spells the Minecraft dependency as a range
 * (`[1.20.1,1.21)`, `>=1.21.1`) or as an array of constraints. Different
 * files may disagree in precision, and a mod jar can carry more than one
 * loader's metadata. This module collects every Minecraft-specific hint and
 * ranks the most precise one instead of blindly taking the first number in
 * the first range.
 */

import type { ZipArchive } from './zip.js'
import { isTable, parseManifest, parseToml } from '../util/text.js'

export type MinecraftVersionHintKind =
  | 'exact'
  | 'lower-bound'
  | 'lower-bound-exclusive'
  | 'range-lower'
  | 'range-lower-exclusive'
  | 'range-inferred'
  | 'range-upper'
  | 'range-upper-exclusive'
  | 'upper-bound'
  | 'upper-bound-exclusive'
  | 'wildcard'
  | 'loose'

export interface MinecraftVersionHint {
  /** Normalised numeric version (the wildcard / range suffix is dropped). */
  value: string
  /** Metadata file / attribute the constraint came from. */
  source: string
  /** The original constraint text. */
  constraint: string
  kind: MinecraftVersionHintKind
  /** Number of numeric components in `value` (2 for 1.21, 3 for 1.21.1). */
  precision: number
  score: number
}

const VERSION_TEXT = /\d+\.\d+(?:\.\d+){0,2}/
const BARE_VERSION = /^[vV]?\d+\.\d+(?:\.\d+){1,2}$/
const PLACEHOLDER = /\$\{[^}]+\}/

function numericParts(value: string): number[] {
  return value.split('.').map((part) => Number.parseInt(part, 10)).filter((part) => Number.isFinite(part))
}

function hint(
  value: string,
  kind: MinecraftVersionHintKind,
  score: number,
  constraint: string,
  source: string,
): MinecraftVersionHint {
  return {
    value,
    source,
    constraint: constraint.trim(),
    kind,
    precision: numericParts(value).length,
    score,
  }
}

/** True for version shapes Minecraft itself uses (1.x, or the 26.x+ era). */
export function looksLikeMinecraftVersion(value: string): boolean {
  const match = VERSION_TEXT.exec(value)
  if (match?.[0] === undefined) return false
  const major = Number.parseInt(match[0].split('.')[0] ?? '', 10)
  return major === 1 || major >= 26
}

/**
 * Parse one Minecraft version constraint into candidate hints.
 *
 * Ranges are scored as follows (higher wins): an exact pin beats a comparator
 * bound, which beats a range lower bound, which beats an inferred patch in a
 * narrow `[x.y, x.y.(n+1))` range; upper bounds and wildcards are last.
 * Three-component versions beat two-component ones unless an exact two-part
 * pin conflicts with a range.
 */
export function parseMinecraftVersionConstraint(constraint: string, source: string): MinecraftVersionHint[] {
  const trimmed = constraint.trim()
  if (trimmed === '' || PLACEHOLDER.test(trimmed)) return []
  const hints: MinecraftVersionHint[] = []

  // Forge / Maven range: [1.20.1,1.21) or (,1.21] etc.
  const range = /^([[(])([^,]*),([^)\]]*)([)\]])$/.exec(trimmed)
  if (range !== null) {
    const open = range[1]
    const close = range[4]
    const lowerRaw = (range[2] ?? '').trim()
    const upperRaw = (range[3] ?? '').trim()
    const lowerMatch = VERSION_TEXT.exec(lowerRaw)
    const upperMatch = VERSION_TEXT.exec(upperRaw)
    const lower = lowerMatch?.[0]
    const upper = upperMatch?.[0]
    const lowerWildcard = /(?:\.(?:x|X|\*))+\s*$/.test(lowerRaw)
    if (lower !== undefined) {
      if (lowerWildcard) {
        hints.push(hint(lower, 'wildcard', 30 + numericParts(lower).length * 10, trimmed, source))
      } else if (open === '[') {
        hints.push(hint(lower, 'range-lower', 80 + numericParts(lower).length * 10, trimmed, source))
      } else {
        hints.push(hint(lower, 'range-lower-exclusive', 65 + numericParts(lower).length * 10, trimmed, source))
      }
    }
    if (upper !== undefined) {
      if (close === ']') {
        hints.push(hint(upper, 'range-upper', 40 + numericParts(upper).length * 10, trimmed, source))
      } else {
        hints.push(hint(upper, 'range-upper-exclusive', 20 + numericParts(upper).length * 10, trimmed, source))
      }
    }

    /*
     * Forge mods targeting a patch release often declare the whole patch
     * family as `[1.20,1.20.2)`. The upper bound is exclusive, so the newest
     * numeric release inside the range is one patch below it. Only infer when
     * both bounds share the same major.minor, the lower bound is coarse, and
     * the gap is a positive patch number; otherwise leave it alone.
     */
    if (
      open === '[' &&
      close === ')' &&
      lower !== undefined &&
      upper !== undefined &&
      !lowerWildcard &&
      !/(?:\.(?:x|X|\*))+\s*$/.test(upperRaw)
    ) {
      const low = numericParts(lower)
      const high = numericParts(upper)
      if (low.length === 2 && high.length === 3 && low[0] === high[0] && low[1] === high[1] && (high[2] ?? 0) > 1) {
        const inferred = `${low[0]}.${low[1]}.${(high[2] ?? 0) - 1}`
        hints.push(hint(inferred, 'range-inferred', 75 + 3 * 10, trimmed, source))
      }
    }
    return hints
  }

  const tokenPattern = /(>=|<=|>|<|=|~|\^)?\s*[vV]?(\d+\.\d+(?:\.\d+){0,2})(?:\.(x|X|\*))?/g
  let match: RegExpExecArray | null
  let sawToken = false
  while ((match = tokenPattern.exec(trimmed)) !== null) {
    sawToken = true
    const operator = match[1]
    const value = match[2]
    if (value === undefined) continue
    const wildcard = match[3] !== undefined
    const precision = numericParts(value).length
    if (wildcard) {
      hints.push(hint(value, 'wildcard', 30 + precision * 10, trimmed, source))
      continue
    }
    if (operator === undefined) {
      if (BARE_VERSION.test(trimmed)) {
        hints.push(hint(value, 'exact', 100 + precision * 10, trimmed, source))
      } else {
        hints.push(hint(value, 'loose', 55 + precision * 10, trimmed, source))
      }
      continue
    }
    if (operator === '>=' || operator === '~' || operator === '^') {
      hints.push(hint(value, 'lower-bound', 80 + precision * 10, trimmed, source))
    } else if (operator === '=') {
      hints.push(hint(value, 'lower-bound', 95 + precision * 10, trimmed, source))
    } else if (operator === '>') {
      hints.push(hint(value, 'lower-bound-exclusive', 60 + precision * 10, trimmed, source))
    } else if (operator === '<=') {
      hints.push(hint(value, 'upper-bound', 40 + precision * 10, trimmed, source))
    } else {
      hints.push(hint(value, 'upper-bound-exclusive', 20 + precision * 10, trimmed, source))
    }
  }
  if (!sawToken) {
    const loose = VERSION_TEXT.exec(trimmed)
    if (loose?.[0] !== undefined) hints.push(hint(loose[0], 'loose', 55 + numericParts(loose[0]).length * 10, trimmed, source))
  }
  return hints
}

/** Pick the single most trustworthy hint. Ties keep earlier metadata order. */
export function selectMinecraftVersion(hints: readonly MinecraftVersionHint[]): MinecraftVersionHint | undefined {
  let best: MinecraftVersionHint | undefined
  for (const candidate of hints) {
    if (best === undefined || candidate.score > best.score || (candidate.score === best.score && candidate.precision > best.precision)) {
      best = candidate
    }
  }
  return best
}

function addConstraint(out: MinecraftVersionHint[], value: unknown, source: string): void {
  if (typeof value === 'string') {
    out.push(...parseMinecraftVersionConstraint(value, source))
  } else if (Array.isArray(value)) {
    for (const item of value) addConstraint(out, item, source)
  }
}

function customVersionFields(out: MinecraftVersionHint[], object: Record<string, unknown>, source: string): void {
  for (const key of ['minecraftVersion', 'minecraft_version', 'mcVersion', 'mc_version', 'minecraftVersionRange']) {
    if (key in object) addConstraint(out, object[key], `${source} ${key}`)
  }
}

function parseMetadataJson(text: string, entry: string, hints: MinecraftVersionHint[]): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return
  }
  if (!isTable(parsed)) return
  if (entry === 'fabric.mod.json') {
    const depends = parsed.depends
    if (isTable(depends) && 'minecraft' in depends) addConstraint(hints, depends.minecraft, `${entry} depends.minecraft`)
    customVersionFields(hints, parsed, entry)
    return
  }
  const loader = isTable(parsed.quilt_loader) ? parsed.quilt_loader : parsed
  customVersionFields(hints, loader, entry)
  if (loader !== parsed) customVersionFields(hints, parsed, entry)
  const depends = loader.depends
  if (Array.isArray(depends)) {
    for (const item of depends) {
      if (!isTable(item) || item.id !== 'minecraft') continue
      addConstraint(hints, item.versions ?? item.version ?? item.version_range, `${entry} depends.minecraft`)
    }
  } else if (isTable(depends) && 'minecraft' in depends) {
    addConstraint(hints, depends.minecraft, `${entry} depends.minecraft`)
  }
}

function asTables(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isTable)
  if (isTable(value)) return [value]
  return []
}

function parseMetadataToml(text: string, entry: string, hints: MinecraftVersionHint[]): void {
  let toml: Record<string, unknown>
  try {
    toml = parseToml(text)
  } catch {
    return
  }
  customVersionFields(hints, toml, entry)
  const dependencies = toml.dependencies
  if (isTable(dependencies)) {
    for (const [owner, raw] of Object.entries(dependencies)) {
      if (typeof raw === 'string' && owner === 'minecraft') {
        addConstraint(hints, raw, `${entry} dependencies.minecraft`)
        continue
      }
      for (const table of asTables(raw)) {
        if (table.modId !== 'minecraft') continue
        addConstraint(hints, table.versionRange ?? table.version ?? table.version_range, `${entry} dependencies.minecraft`)
      }
    }
  }
}

function parseGradleProperties(text: string, source: string, hints: MinecraftVersionHint[]): void {
  for (const match of text.matchAll(/^\s*([A-Za-z0-9_.-]+)\s*=\s*([^\r\n#]+?)\s*$/gm)) {
    const key = match[1] ?? ''
    const rawValue = (match[2] ?? '').trim().replace(/^['"]|['"]$/g, '')
    if (/^(?:minecraft_version|mc_version|minecraftVersion|minecraft_version_range|minecraftVersionRange)$/.test(key)) {
      addConstraint(hints, rawValue, `${source} ${key}`)
    }
  }
}

function manifestVersionAttributes(manifest: Record<string, string>, hints: MinecraftVersionHint[]): void {
  for (const [key, value] of Object.entries(manifest)) {
    const minecraftAttribute = /minecraft/i.test(key) || /^mc[-_. ]?(?:version|ver)$/i.test(key)
    if (minecraftAttribute) {
      addConstraint(hints, value, `META-INF/MANIFEST.MF ${key}`)
    }
  }
  const title = manifest['Implementation-Title']
  const implementationVersion = manifest['Implementation-Version']
  if (title !== undefined && /^minecraft(?:\s|$)/i.test(title.trim()) && implementationVersion !== undefined) {
    addConstraint(hints, implementationVersion, 'META-INF/MANIFEST.MF Implementation-Version')
  }
}

/**
 * Read every Minecraft-version hint the jar carries: all loader metadata
 * entries (not only the loader that won detection), Minecraft-related
 * manifest attributes, and any packaged gradle.properties / Maven metadata.
 */
export async function collectMinecraftVersionHints(archive: ZipArchive): Promise<MinecraftVersionHint[]> {
  const hints: MinecraftVersionHint[] = []
  const entries = archive.entries.filter((entry) => !entry.isDirectory).map((entry) => entry.name)

  for (const entry of ['fabric.mod.json', 'quilt.mod.json', 'META-INF/neoforge.mods.toml', 'META-INF/mods.toml']) {
    if (!archive.has(entry)) continue
    let text: string | undefined
    try {
      text = await archive.readText(entry)
    } catch {
      continue
    }
    if (text === undefined) continue
    if (entry.endsWith('.json')) parseMetadataJson(text, entry, hints)
    else parseMetadataToml(text, entry, hints)
  }

  const manifestText = await archive.readText('META-INF/MANIFEST.MF').catch(() => undefined)
  if (manifestText !== undefined) {
    manifestVersionAttributes(parseManifest(manifestText).main, hints)
  }

  for (const entry of entries) {
    if (!/(?:^|\/)gradle\.properties$/i.test(entry)) continue
    let text: string | undefined
    try {
      text = await archive.readText(entry)
    } catch {
      continue
    }
    if (text !== undefined) parseGradleProperties(text, entry, hints)
  }

  for (const entry of entries) {
    if (!/^META-INF\/maven\/.+\/pom\.properties$/i.test(entry)) continue
    let text: string | undefined
    try {
      text = await archive.readText(entry)
    } catch {
      continue
    }
    if (text === undefined) continue
    for (const match of text.matchAll(/^\s*([^=:\s]+)\s*[=:]\s*(.+?)\s*$/gm)) {
      const key = match[1] ?? ''
      if (!/minecraft/i.test(key) || !/version/i.test(key)) continue
      addConstraint(hints, (match[2] ?? '').replace(/^['"]|['"]$/g, ''), `${entry} ${key}`)
    }
  }
  return hints
}
