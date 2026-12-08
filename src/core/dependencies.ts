/**
 * Mod dependency extraction.
 *
 * Every loader encodes the same idea differently:
 *   fabric.mod.json  — depends / recommends / suggests / breaks / conflicts objects
 *   quilt.mod.json   — quilt_loader.depends|recommends|breaks|conflicts arrays of { id, versions }
 *   mods.toml        — [[dependencies.<ownModId>]] blocks with modId / mandatory / side / ordering
 *   mcmod.info       — a `dependencies` array (legacy Forge)
 *
 * The report normalises all four into one list so a user can see which
 * prerequisites a mod expects before spending time on a decompile.
 */

import { DecompileError } from './errors.js'
import { MANIFEST_PATH, QUILT_MOD_JSON, readManifest } from './loader.js'
import { asString, asStringArray, isTable, parseJsonLoose, parseToml, type TomlTable } from '../util/text.js'
import type { ModLoader } from '../types.js'
import type { ZipArchive } from './zip.js'

export type DependencyKind = 'required' | 'optional' | 'incompatible' | 'embedded'

export interface DependencyEntry {
  id: string
  kind: DependencyKind
  versionRange?: string
  side?: 'client' | 'server' | 'both'
  ordering?: string
  /** Free-text rationale some loaders attach to a non-required dependency. */
  reason?: string
  /** Loader metadata file that declared it. */
  source: string
}

/** `type` values the Forge / NeoForge metadata format defines. */
const FORGE_DEPENDENCY_TYPES = new Set(['required', 'optional', 'incompatible', 'discouraged'])

export interface DependencyReport {
  loader: ModLoader
  total: number
  required: number
  optional: number
  incompatible: number
  entries: DependencyEntry[]
  /** Ids that no loader would ever provide (typos, placeholders) plus notes. */
  notes: string[]
}

const FABRIC_LIKE = ['fabric.mod.json', 'quilt.mod.json']

function asTables(value: unknown): TomlTable[] {
  if (Array.isArray(value)) return value.filter(isTable) as TomlTable[]
  if (isTable(value)) return [value]
  return []
}

function pushUnique(entries: DependencyEntry[], entry: DependencyEntry): void {
  const existing = entries.find((item) => item.id === entry.id && item.kind === entry.kind)
  if (existing === undefined) entries.push(entry)
  else if (existing.versionRange === undefined && entry.versionRange !== undefined) existing.versionRange = entry.versionRange
}

function fabricDependencies(json: Record<string, unknown>, source: string): DependencyEntry[] {
  const entries: DependencyEntry[] = []
  const add = (key: string, kind: DependencyKind): void => {
    const raw = json[key]
    if (raw === undefined || raw === null) return
    if (isTable(raw)) {
      for (const [id, value] of Object.entries(raw)) {
        const range = asString(value) ?? (Array.isArray(value) ? asStringArray(value)?.join(', ') : undefined)
        pushUnique(entries, { id, kind, versionRange: range, source })
      }
      return
    }
    if (Array.isArray(raw)) {
      for (const id of asStringArray(raw) ?? []) pushUnique(entries, { id, kind, source })
    }
  }
  add('depends', 'required')
  add('recommends', 'optional')
  add('suggests', 'optional')
  add('breaks', 'incompatible')
  add('conflicts', 'incompatible')
  return entries
}

function quiltDependencies(json: Record<string, unknown>, source: string): DependencyEntry[] {
  const loader = isTable(json.quilt_loader) ? json.quilt_loader : json
  const entries: DependencyEntry[] = []
  const add = (key: string, kind: DependencyKind): void => {
    const raw = loader[key]
    if (!Array.isArray(raw)) return
    for (const item of raw) {
      if (typeof item === 'string') {
        pushUnique(entries, { id: item, kind, source })
        continue
      }
      if (!isTable(item)) continue
      const id = asString(item.id)
      if (id === undefined) continue
      const optional = item.optional === true
      pushUnique(entries, {
        id,
        kind: optional ? 'optional' : kind,
        versionRange: asString(item.versions) ?? asString(item.version_range) ?? asString(item.version),
        source,
      })
    }
  }
  add('depends', 'required')
  add('recommends', 'optional')
  add('breaks', 'incompatible')
  add('conflicts', 'incompatible')
  return entries
}

function forgeDependencies(toml: TomlTable, source: string, notes: string[]): DependencyEntry[] {
  const entries: DependencyEntry[] = []
  const raw = toml.dependencies
  if (!isTable(raw)) return entries
  const unknownTypes = new Set<string>()
  for (const tables of Object.values(raw)) {
    for (const table of asTables(tables)) {
      const id = asString(table.modId)
      if (id === undefined) continue
      const mandatory = table.mandatory
      const type = asString(table.type)?.toLowerCase()
      if (type !== undefined && !FORGE_DEPENDENCY_TYPES.has(type)) unknownTypes.add(type)
      // type is the authoritative field: a block marked incompatible (or
      // discouraged) is not a requirement even when `mandatory` is absent.
      const incompatible = type === 'incompatible'
      const optional =
        !incompatible && (type === 'optional' || type === 'discouraged' || mandatory === false || mandatory === 'false')
      const sideRaw = asString(table.side)?.toLowerCase()
      const side = sideRaw === 'client' || sideRaw === 'server' ? sideRaw : sideRaw === 'both' || sideRaw === 'universal' ? 'both' : undefined
      pushUnique(entries, {
        id,
        kind: incompatible ? 'incompatible' : optional ? 'optional' : 'required',
        versionRange: asString(table.versionRange) ?? asString(table.version) ?? '*',
        side,
        ordering: asString(table.ordering),
        reason: asString(table.reason),
        source,
      })
    }
  }
  for (const type of [...unknownTypes].sort()) {
    notes.push(`${source} declares dependency type "${type}", which this format does not define; the entry is reported as required`)
  }
  if (Object.keys(raw).length === 0 || entries.length === 0) notes.push(`${source} has a [[dependencies]] block without readable modId entries`)
  return entries
}

function legacyMcmodDependencies(json: unknown, source: string): DependencyEntry[] {
  const blocks = Array.isArray(json) ? json : isTable(json) && Array.isArray(json.modList) ? json.modList : []
  const entries: DependencyEntry[] = []
  for (const block of blocks) {
    if (!isTable(block)) continue
    const deps = block.dependencies
    if (!Array.isArray(deps)) continue
    for (const dep of deps) {
      if (!isTable(dep)) continue
      const id = asString(dep.modId)
      if (id === undefined) continue
      const mandatory = dep.mandatory
      pushUnique(entries, {
        id,
        kind: mandatory === false || mandatory === 'false' ? 'optional' : 'required',
        versionRange: asString(dep.version) ?? asString(dep.versions) ?? '*',
        source,
      })
    }
  }
  return entries
}

/** Parse whatever dependency metadata the jar carries. Never throws on unknown fields. */
export async function readDependencies(archive: ZipArchive, loader: ModLoader): Promise<DependencyReport> {
  const entries: DependencyEntry[] = []
  const notes: string[] = []
  let detectedLoader: ModLoader = loader

  const readJson = async (name: string): Promise<Record<string, unknown> | undefined> => {
    if (!archive.has(name)) return undefined
    const text = await archive.readText(name)
    if (text === undefined) return undefined
    try {
      const value = parseJsonLoose(text)
      return isTable(value) ? value : undefined
    } catch (error) {
      notes.push(`${name} is not valid JSON (${(error as Error).message})`)
      return undefined
    }
  }

  const fabric = await readJson(FABRIC_LIKE[0])
  if (fabric !== undefined) {
    entries.push(...fabricDependencies(fabric, 'fabric.mod.json'))
    detectedLoader = detectedLoader === 'unknown' ? 'fabric' : detectedLoader
  }

  const quilt = await readJson(QUILT_MOD_JSON)
  if (quilt !== undefined) {
    entries.push(...quiltDependencies(quilt, QUILT_MOD_JSON))
    detectedLoader = detectedLoader === 'unknown' ? 'quilt' : detectedLoader
  }

  for (const name of ['META-INF/neoforge.mods.toml', 'META-INF/mods.toml']) {
    if (!archive.has(name)) continue
    const text = await archive.readText(name)
    if (text === undefined) continue
    try {
      const toml = parseToml(text)
      entries.push(...forgeDependencies(toml, name, notes))
    } catch (error) {
      notes.push(`${name} cannot be parsed as TOML (${(error as Error).message})`)
    }
  }

  if (archive.has('mcmod.info')) {
    const text = await archive.readText('mcmod.info')
    if (text !== undefined) {
      try {
        entries.push(...legacyMcmodDependencies(parseJsonLoose(text), 'mcmod.info'))
      } catch (error) {
        notes.push(`mcmod.info is not valid JSON (${(error as Error).message})`)
      }
    }
  }

  // The manifest sometimes advertises a hard dependency (FMLAT / MixinConfigs style).
  if (archive.has(MANIFEST_PATH)) {
    const manifest = await readManifest(archive)
    const modType = manifest['FMLModType']
    if (modType !== undefined) notes.push(`manifest FMLModType=${modType}`)
  }

  for (const entry of entries) {
    if (entry.id === '' || /\s/.test(entry.id)) notes.push(`suspicious dependency id "${entry.id}" from ${entry.source}`)
  }

  const unique = entries.filter((entry, index) => entries.findIndex((other) => other.id === entry.id && other.kind === entry.kind) === index)
  const required = unique.filter((entry) => entry.kind === 'required')
  const optional = unique.filter((entry) => entry.kind === 'optional')
  const incompatible = unique.filter((entry) => entry.kind === 'incompatible')

  return {
    loader: detectedLoader,
    total: unique.length,
    required: required.length,
    optional: optional.length,
    incompatible: incompatible.length,
    entries: unique,
    notes,
  }
}

/** Group ids for the "next steps" line and for tests. */
export function describeDependencies(report: DependencyReport): string {
  if (report.total === 0) return 'no declared dependencies'
  const parts = [`${report.required} required`, `${report.optional} optional`]
  if (report.incompatible > 0) parts.push(`${report.incompatible} incompatible`)
  return `${report.total} declared (${parts.join(', ')})`
}

/** Throw for obviously broken records instead of silently returning an empty list. */
export function assertDependencyReport(value: unknown): asserts value is DependencyReport {
  if (!isTable(value) || !Array.isArray(value.entries)) {
    throw new DecompileError('E_INTERNAL', 'dependency report is malformed')
  }
}
