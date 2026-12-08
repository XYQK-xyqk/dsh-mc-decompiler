/**
 * Mixin extraction.
 *
 * A Mixin jar describes its transformations in JSON, not in bytecode we would
 * have to guess at: each `*.mixins.json` lists the mixin classes, their side,
 * and (usually) a refmap that maps every mixin class onto the class it
 * patches. Reading those files gives an accurate picture of what the mod
 * changes before a single line is decompiled, which is exactly the map you
 * want while studying your own mod.
 *
 * When a jar ships no refmap (typical for the development workspace, where the
 * refmap is generated at build time) the mixin classes and their sides are
 * still reported; only the `mixin -> target` edges are missing, and a warning
 * says so.
 */

import type { ZipArchive } from './zip.js'
import { parseClassFile, readMixinTargets } from './classfile.js'
import { asString, asStringArray, isTable, parseJsonLoose } from '../util/text.js'
import type { MixinClassRef, MixinConfiguration, MixinReport, MixinSide, MixinTarget } from '../types.js'

/**
 * Mixin configs are named `<mod>.mixins.json`, `mixins.json`, `mixins.dev.json`
 * or `foo.mixins.client.json`. Matching any filename that merely *contains*
 * `mixin` is wrong: Create ships datapack recipes named `mud_by_mixing.json`,
 * and `mixing` starts with `mixin`. So the token has to be a whole dot-separated
 * segment of the basename.
 */
export function looksLikeMixinConfigName(name: string): boolean {
  if (!/\.json$/i.test(name)) return false
  const basename = name.slice(name.lastIndexOf('/') + 1).replace(/\.json$/i, '')
  return basename
    .split('.')
    .some((segment) => segment.toLowerCase() === 'mixin' || segment.toLowerCase() === 'mixins')
}

/**
 * An undeclared JSON file whose name looked mixin-ish only counts as a config
 * when its content has the shape of one, so a datapack file cannot produce a
 * spurious "not declared" warning.
 */
function looksLikeMixinShape(json: Record<string, unknown>): boolean {
  if ((asString(json.package) ?? '') !== '') return true
  return ['mixins', 'client', 'server'].some((key) => (asStringArray(json[key]) ?? []).length > 0)
}

interface RefmapEdge {
  mixinClass: string
  targetClass: string
  refmap: string
}

/** Binary name from an internal name: `net/minecraft/Foo` -> `net.minecraft.Foo`. */
function toBinaryName(internal: string): string {
  return internal.replace(/\//g, '.').replace(/\.class$/, '')
}

function normalizeConfigName(name: string): string {
  const trimmed = name.trim().replace(/^\/+/, '')
  return trimmed.endsWith('.json') ? trimmed : `${trimmed}.json`
}

/**
 * Read every mixin configuration reachable from the jar.
 *
 * `declared` comes from loader metadata (authoritative ordering); any further
 * `*mixins*.json` files found in the jar are parsed too and flagged, because
 * an undeclared config is either a packaging mistake or a config loaded by a
 * mixin plugin at runtime.
 */
export async function extractMixins(archive: ZipArchive, declared: string[]): Promise<MixinReport> {
  const warnings: string[] = []
  const configurations: MixinConfiguration[] = []

  const configPaths: string[] = []
  const seen = new Set<string>()
  const addConfig = (name: string): void => {
    const normalized = normalizeConfigName(name)
    if (normalized === '' || seen.has(normalized)) return
    seen.add(normalized)
    configPaths.push(normalized)
  }

  for (const name of declared) addConfig(name)

  const declaredSet = new Set(declared.map((name) => normalizeConfigName(name)))
  const undeclared = new Set<string>()
  for (const entry of archive.entries) {
    if (entry.isDirectory || !looksLikeMixinConfigName(entry.name)) continue
    if (seen.has(entry.name)) continue
    addConfig(entry.name)
    if (!declaredSet.has(entry.name)) undeclared.add(entry.name)
  }

  const refmapEdges: RefmapEdge[] = []
  const refmaps = new Set<string>()
  const usedRefmaps = new Set<string>()
  const configsWithoutRefmap: string[] = []

  for (const configPath of configPaths) {
    if (!archive.has(configPath)) {
      warnings.push(`declared mixin config ${configPath} is missing from the jar`)
      continue
    }

    const text = await archive.readText(configPath)
    if (text === undefined) continue

    let json: unknown
    try {
      json = parseJsonLoose(text)
    } catch (error) {
      warnings.push(`cannot parse ${configPath}: ${(error as Error).message}`)
      continue
    }
    if (!isTable(json)) {
      warnings.push(`${configPath} does not contain a JSON object`)
      continue
    }

    if (undeclared.has(configPath)) {
      if (!looksLikeMixinShape(json)) continue
      warnings.push(`${configPath} is not declared by the mod metadata but was parsed as a mixin config`)
    }

    const pkg = asString(json.package) ?? ''
    if (pkg === '') warnings.push(`${configPath} declares no "package"`)

    const configuration: MixinConfiguration = {
      file: configPath,
      package: pkg,
      compatibilityLevel: asString(json.compatibilityLevel),
      plugin: asString(json.plugin),
      refmap: asString(json.refmap),
      required: typeof json.required === 'boolean' ? json.required : undefined,
      minVersion: asString(json.minVersion),
      injectorsDefaultRequire: readDefaultRequire(json.injectors),
      classes: [],
    }

    const groups: Array<{ key: string; side: MixinSide }> = [
      { key: 'mixins', side: 'common' },
      { key: 'client', side: 'client' },
      { key: 'server', side: 'server' },
    ]
    for (const group of groups) {
      for (const name of asStringArray(json[group.key]) ?? []) {
        configuration.classes.push({
          name,
          binaryName: pkg === '' ? name : `${pkg}.${name}`,
          side: group.side,
        })
      }
    }

    if (configuration.classes.length === 0) {
      warnings.push(`${configPath} lists no mixin classes`)
    }

    // Locate the refmap: declared name first, then the two conventional names.
    const refmapCandidates = [
      configuration.refmap,
      `${stripJsonExtension(configPath)}.refmap.json`,
      'refmap.json',
    ].filter((value): value is string => value !== undefined)
    for (const candidate of refmapCandidates) {
      if (archive.has(candidate)) {
        configuration.refmapFile = candidate
        break
      }
    }

    if (configuration.refmap !== undefined && configuration.refmapFile === undefined) {
      warnings.push(`refmap ${configuration.refmap} declared by ${configPath} is missing from the jar`)
    }

    if (configuration.refmapFile !== undefined && !usedRefmaps.has(configuration.refmapFile)) {
      usedRefmaps.add(configuration.refmapFile)
      refmaps.add(configuration.refmapFile)
      const edges = await readRefmap(archive, configuration.refmapFile, warnings)
      refmapEdges.push(...edges)
    } else if (configuration.refmap === undefined && configuration.refmapFile === undefined) {
      // Delayed until the @Mixin annotations have been read: many jars omit the
      // refmap but still name their targets in the class files.
      configsWithoutRefmap.push(configPath)
    }

    configurations.push(configuration)
  }

  const mixinClasses = unique(configurations.flatMap((config) => config.classes.map((cls) => cls.binaryName)))
  const totalMixinClasses = configurations.reduce((sum, config) => sum + config.classes.length, 0)

  const targets: MixinTarget[] = []
  const targetSeen = new Set<string>()
  for (const edge of refmapEdges) {
    const key = `${edge.mixinClass}->${edge.targetClass}`
    if (targetSeen.has(key)) continue
    targetSeen.add(key)
    targets.push({ mixinClass: edge.mixinClass, targetClass: edge.targetClass, refmap: edge.refmap, source: 'refmap' })
  }

  // A refmap only lists the members the author remapped, and plenty of jars
  // ship without one. The @Mixin(targets = ...) annotation on the mixin class
  // itself is the authoritative second source for which classes it touches.
  for (const edge of await readClassTargets(archive, mixinClasses, warnings)) {
    const key = `${edge.mixinClass}->${edge.targetClass}`
    if (targetSeen.has(key)) continue
    targetSeen.add(key)
    targets.push(edge)
  }

  // The same mixin class can appear in several configs; keep the union.
  const targetClasses = unique(targets.map((target) => target.targetClass)).sort()

  if (targets.length === 0 && configsWithoutRefmap.length > 0) {
    warnings.push(
      `${configsWithoutRefmap.join(', ')} declare no refmap and no @Mixin(targets = ...) annotation; mixin targets cannot be resolved from the jar`,
    )
  }

  return {
    configurations,
    totalMixinClasses,
    targets,
    targetClasses,
    mixinClasses,
    refmaps: [...refmaps].sort(),
    warnings,
  }
}

function stripJsonExtension(path: string): string {
  return path.replace(/\.json$/i, '')
}

/**
 * Read `@Mixin(targets = ...)` / `@Mixin({...})` straight from the mixin class
 * files so targets resolve even when the jar ships no refmap.
 */
async function readClassTargets(archive: ZipArchive, mixinClasses: string[], warnings: string[]): Promise<MixinTarget[]> {
  const edges: MixinTarget[] = []
  for (const binaryName of mixinClasses) {
    const entryName = `${binaryName.replace(/\./g, '/')}.class`
    const entry = archive.find(entryName)
    if (entry === undefined) continue
    try {
      const structure = parseClassFile(await archive.read(entry))
      for (const target of readMixinTargets(structure)) {
        edges.push({ mixinClass: binaryName, targetClass: target, source: 'class' })
      }
    } catch (error) {
      if (warnings.length < 12) warnings.push(`Cannot read ${entryName}: ${(error as Error).message}`)
    }
  }
  return edges
}

function readDefaultRequire(injectors: unknown): number | undefined {
  if (!isTable(injectors)) return undefined
  const value = injectors.defaultRequire
  return typeof value === 'number' ? value : undefined
}

function unique(values: string[]): string[] {
  return [...new Set(values)]
}

/**
 * Pull `mixin -> target` edges out of a refmap.
 *
 * A refmap is shaped as
 *   { "mappings": { "<mixin/internal/Name>": { "targetClass": "<target/internal>", ... } } }
 * with one nested table per mixin class; `data.<namespace>.mappings` is used by
 * some build setups instead.
 */
async function readRefmap(archive: ZipArchive, entryName: string, warnings: string[]): Promise<RefmapEdge[]> {
  const text = await archive.readText(entryName)
  if (text === undefined) return []

  let json: unknown
  try {
    json = parseJsonLoose(text)
  } catch (error) {
    warnings.push(`cannot parse refmap ${entryName}: ${(error as Error).message}`)
    return []
  }
  if (!isTable(json)) {
    warnings.push(`refmap ${entryName} does not contain a JSON object`)
    return []
  }

  // `data.<namespace>.mappings` carries the human-readable names (named first),
  // while the top-level `mappings` table uses whatever namespace the jar was
  // built against. Prefer the readable one and fall back to the plain table.
  const mappings = firstTableFromData(json.data) ?? firstTable(json.mappings) ?? {}

  const edges: RefmapEdge[] = []
  for (const [mixinKey, value] of Object.entries(mappings)) {
    // Method-level keys contain the descriptor and are not class entries.
    if (mixinKey.includes('(') || mixinKey.includes(';')) continue
    if (!isTable(value)) continue
    const mixinClass = toBinaryName(mixinKey)

    // Extended refmap shape: { "<mixin>": { "targetClass": "<internal>" } }
    const explicit = asString(value.targetClass)
    if (explicit !== undefined) {
      edges.push({ mixinClass, targetClass: toBinaryName(explicit), refmap: entryName })
      continue
    }

    // Standard Fabric shape: { "<mixin>": { "<member>": "Linternal/Target;..." } }
    for (const memberValue of Object.values(value)) {
      const descriptor = asString(memberValue)
      if (descriptor === undefined) continue
      const targetInternal = targetInternalOf(descriptor)
      if (targetInternal === undefined) continue
      edges.push({ mixinClass, targetClass: toBinaryName(targetInternal), refmap: entryName })
    }
  }

  if (edges.length === 0) warnings.push(`refmap ${entryName} yielded no mixin targets`)
  return edges
}

function firstTable(value: unknown): Record<string, unknown> | undefined {
  return isTable(value) ? value : undefined
}

/**
 * Refmap values are JVM descriptors / member signatures such as
 * `Lnet/minecraft/class_3222;method_5773()V` or `Lnet/minecraft/world/entity/player/Player;`.
 * The first `L...;` segment is the class that owns the member.
 */
function targetInternalOf(descriptor: string): string | undefined {
  const match = /L([^;]+);/.exec(descriptor)
  if (match !== null) return match[1]
  // A few build setups write the bare name instead of a descriptor.
  const bare = descriptor.trim()
  if (/^[A-Za-z_$][\w$]*(?:[/.][A-Za-z_$][\w$]*)*$/.test(bare)) return bare.replace(/\./g, '/')
  return undefined
}

function firstTableFromData(data: unknown): Record<string, unknown> | undefined {
  if (!isTable(data)) return undefined
  for (const key of ['named', 'searge', 'official', 'intermediary']) {
    const block = data[key]
    if (isTable(block)) {
      const mappings = firstTable(block.mappings)
      if (mappings !== undefined && Object.keys(mappings).length > 0) return mappings
    }
  }
  for (const value of Object.values(data)) {
    if (!isTable(value)) continue
    const mappings = firstTable(value.mappings)
    if (mappings !== undefined && Object.keys(mappings).length > 0) return mappings
  }
  return undefined
}

/** One-line summary used in report `nextSteps`. */
export function describeMixins(report: MixinReport): string {
  const sides = report.configurations
    .flatMap((config) => config.classes)
    .reduce<Record<MixinSide, number>>(
      (accumulator, cls) => {
        accumulator[cls.side] += 1
        return accumulator
      },
      { common: 0, client: 0, server: 0 },
    )

  return (
    `${report.configurations.length} config(s), ${report.totalMixinClasses} mixin class(es) ` +
    `(common ${sides.common} / client ${sides.client} / server ${sides.server}), ` +
    `${report.targetClasses.length} distinct target class(es) from ${report.refmaps.length} refmap(s)`
  )
}

export type { MixinClassRef }
