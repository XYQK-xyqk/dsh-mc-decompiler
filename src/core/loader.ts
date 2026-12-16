/**
 * Mod jar inspection: container summary, loader detection, metadata parsing.
 *
 * The goal is that a caller can tell what a jar *is* without decompiling it —
 * which loader it targets, which Minecraft version it wants, which mixin
 * configs it ships — because that changes what you do next (which external
 * libraries to add, which mapping names to expect).
 */

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'

import { DecompileError } from './errors.js'
import type { ZipArchive } from './zip.js'
import { asString, asStringArray, isTable, parseJsonLoose, parseManifest, parseToml, type TomlTable } from '../util/text.js'
import type { Confidence, JarSummary, LoaderDetection, ModLoader, ModMetadata } from '../types.js'

export const FABRIC_MOD_JSON = 'fabric.mod.json'
export const QUILT_MOD_JSON = 'quilt.mod.json'
export const NEOFORGE_MODS_TOML = 'META-INF/neoforge.mods.toml'
export const FORGE_MODS_TOML = 'META-INF/mods.toml'
export const FORGE_LEGACY_INFO = 'mcmod.info'
export const MANIFEST_PATH = 'META-INF/MANIFEST.MF'

/** SHA-256 of a file, streamed so large jars are not loaded into memory. */
export function hashFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/** Read and parse `META-INF/MANIFEST.MF`, returning an empty map when absent. */
export async function readManifest(archive: ZipArchive): Promise<Record<string, string>> {
  const text = await archive.readText(MANIFEST_PATH).catch(() => undefined)
  if (text === undefined) return {}
  return parseManifest(text).main
}

/**
 * How many nested jar names the summary keeps. The count is kept separately and
 * covers every payload: Fabric API ships 45 of them, and stopping the count at
 * the sample made the report say "25 nested jar(s) were found".
 */
const NESTED_JAR_SAMPLE = 25

/** Structural facts about the jar, no metadata interpretation. */
export async function summarizeJar(
  archive: ZipArchive,
  filePath: string,
  sizeBytes: number,
  sha256: string,
): Promise<JarSummary> {
  const classEntries: string[] = []
  let resourceCount = 0
  const nestedJars: string[] = []
  let nestedJarCount = 0

  for (const entry of archive.entries) {
    if (entry.isDirectory) continue
    if (entry.name.endsWith('.class')) {
      classEntries.push(entry.name)
      continue
    }
    resourceCount += 1
    if (/\.jar$/i.test(entry.name)) {
      nestedJarCount += 1
      if (nestedJars.length < NESTED_JAR_SAMPLE) nestedJars.push(entry.name)
    }
  }

  const rootCounts = new Map<string, number>()
  for (const name of classEntries) {
    const parts = name.split('/')
    if (parts.length < 3) continue
    const root = `${parts[0]}/${parts[1]}`
    rootCounts.set(root, (rootCounts.get(root) ?? 0) + 1)
  }
  const roots = [...rootCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([root]) => root)

  return {
    path: filePath,
    sizeBytes,
    sha256,
    entryCount: archive.size,
    classCount: classEntries.length,
    resourceCount,
    nestedJarCount,
    nestedJars,
    hasManifest: archive.has(MANIFEST_PATH),
    roots,
  }
}

/* -------------------------------------------------------------------------- */
/* loader detection                                                           */
/* -------------------------------------------------------------------------- */

interface LoaderSignal {
  loader: ModLoader
  weight: number
  evidence: string
}

/**
 * Decide which loader a jar targets.
 *
 * Weights, not first-match: a jar can carry several markers (Forge jars often
 * ship `mcmod.info` for legacy tooling next to `mods.toml`), and Quilt mods
 * may include a `fabric.mod.json` shim for compatibility. The highest total
 * wins and loses are reported as `alsoDetected`.
 */
export async function detectLoader(archive: ZipArchive): Promise<LoaderDetection> {
  const signals: LoaderSignal[] = []
  const manifest = await readManifest(archive)

  if (archive.has(QUILT_MOD_JSON)) {
    signals.push({ loader: 'quilt', weight: 5, evidence: `found ${QUILT_MOD_JSON}` })
  }
  if (archive.has(FABRIC_MOD_JSON)) {
    signals.push({ loader: 'fabric', weight: 5, evidence: `found ${FABRIC_MOD_JSON}` })
  }
  if (archive.has(NEOFORGE_MODS_TOML)) {
    signals.push({ loader: 'neoforge', weight: 5, evidence: `found ${NEOFORGE_MODS_TOML}` })
  }

  if (archive.has(FORGE_MODS_TOML)) {
    signals.push({ loader: 'forge', weight: 3, evidence: `found ${FORGE_MODS_TOML}` })

    const tomlText = await archive.readText(FORGE_MODS_TOML).catch(() => undefined)
    if (tomlText !== undefined) {
      const parsed = safeParseToml(tomlText)
      const dependencyIds = collectDependencyIds(parsed)
      if (dependencyIds.has('neoforge')) {
        signals.push({ loader: 'neoforge', weight: 4, evidence: 'mods.toml declares a dependency on "neoforge"' })
      }
      if (dependencyIds.has('forge')) {
        signals.push({ loader: 'forge', weight: 2, evidence: 'mods.toml declares a dependency on "forge"' })
      }
      if (/\bmodLoader\s*=\s*"javafml"/.test(tomlText)) {
        signals.push({ loader: 'forge', weight: 1, evidence: 'mods.toml uses modLoader="javafml"' })
      }
      if (/\bmodLoader\s*=\s*"lowcodefml"/.test(tomlText)) {
        signals.push({ loader: 'forge', weight: 1, evidence: 'mods.toml uses modLoader="lowcodefml"' })
      }
    }
  }

  if (archive.has(FORGE_LEGACY_INFO)) {
    signals.push({ loader: 'forge', weight: 2, evidence: `found ${FORGE_LEGACY_INFO} (1.12-era Forge metadata)` })
  }

  const fmlType = manifest['FMLModType']
  if (fmlType !== undefined) {
    signals.push({ loader: 'forge', weight: 1, evidence: `manifest FMLModType=${fmlType}` })
  }
  if (manifest['MixinConfigs'] !== undefined && signals.length === 0) {
    signals.push({
      loader: 'unknown',
      weight: 0,
      evidence: `manifest MixinConfigs=${manifest['MixinConfigs']} (jar is mixin-only, loader not declared)`,
    })
  }

  const scores = new Map<ModLoader, number>()
  for (const signal of signals) scores.set(signal.loader, (scores.get(signal.loader) ?? 0) + signal.weight)

  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1])
  const best = ranked[0]

  if (best === undefined || best[0] === 'unknown' || best[1] <= 0) {
    return {
      type: 'unknown',
      confidence: 'low',
      evidence: signals.length > 0 ? signals.map((signal) => signal.evidence) : ['no loader metadata found'],
      alsoDetected: [],
    }
  }

  const type = best[0]
  const score = best[1]
  const confidence: Confidence = score >= 5 ? 'high' : score >= 3 ? 'medium' : 'low'
  const evidence = signals.filter((signal) => signal.loader === type).map((signal) => signal.evidence)
  const alsoDetected = ranked
    .slice(1)
    .filter(([loader, value]) => loader !== 'unknown' && value > 0)
    .map(([loader]) => loader)

  if (type === 'fabric' && alsoDetected.includes('quilt')) {
    evidence.push('fabric.mod.json is likely a Quilt compatibility shim')
  }

  return { type, confidence, evidence, alsoDetected }
}

function safeParseToml(text: string): TomlTable {
  try {
    return parseToml(text)
  } catch {
    return {}
  }
}

function collectDependencyIds(toml: TomlTable): Set<string> {
  const ids = new Set<string>()
  const dependencies = toml.dependencies
  if (isTable(dependencies)) {
    for (const key of Object.keys(dependencies)) ids.add(key)
    for (const value of Object.values(dependencies)) {
      for (const table of asTables(value)) {
        const id = asString(table.modId)
        if (id !== undefined) ids.add(id)
      }
    }
  }
  return ids
}

function asTables(value: unknown): TomlTable[] {
  if (Array.isArray(value)) return value.filter(isTable)
  if (isTable(value)) return [value]
  return []
}

/* -------------------------------------------------------------------------- */
/* metadata                                                                   */
/* -------------------------------------------------------------------------- */

/** Parse loader metadata into a loader-independent shape. */
/** File name of the loader metadata that `readModMetadata` would have parsed. */
function metadataEntryFor(loader: ModLoader): string {
  switch (loader) {
    case 'fabric':
      return FABRIC_MOD_JSON
    case 'quilt':
      return QUILT_MOD_JSON
    case 'neoforge':
      return NEOFORGE_MODS_TOML
    case 'forge':
      return FORGE_MODS_TOML
    default:
      return MANIFEST_PATH
  }
}

/**
 * Loader metadata, with a degraded fallback: a jar whose `fabric.mod.json` or
 * `mods.toml` is truncated (half-written download, resource filtering gone wrong)
 * still gets inspected, the parse error becomes a note instead of aborting the
 * whole run. Loader detection, mixin extraction and decompilation do not depend
 * on the metadata.
 */
export async function readModMetadata(
  archive: ZipArchive,
  loader: ModLoader,
): Promise<ModMetadata | undefined> {
  try {
    return await readModMetadataOrThrow(archive, loader)
  } catch (error) {
    if (!(error instanceof DecompileError) || error.code !== 'E_JAR_INVALID') throw error
    return {
      loader,
      source: metadataEntryFor(loader),
      declaredMixinConfigs: [],
      notes: [`loader metadata could not be parsed (${error.message}); continuing without it`],
    }
  }
}

async function readModMetadataOrThrow(
  archive: ZipArchive,
  loader: ModLoader,
): Promise<ModMetadata | undefined> {
  switch (loader) {
    case 'fabric':
      return archive.has(FABRIC_MOD_JSON) ? readFabricLike(archive, FABRIC_MOD_JSON, 'fabric') : undefined
    case 'quilt':
      return archive.has(QUILT_MOD_JSON)
        ? readQuilt(archive)
        : archive.has(FABRIC_MOD_JSON)
          ? readFabricLike(archive, FABRIC_MOD_JSON, 'quilt')
          : undefined
    case 'forge':
    case 'neoforge': {
      const tomlPath = archive.has(NEOFORGE_MODS_TOML) ? NEOFORGE_MODS_TOML : archive.has(FORGE_MODS_TOML) ? FORGE_MODS_TOML : undefined
      if (tomlPath === undefined) {
        return archive.has(FORGE_LEGACY_INFO) ? readLegacyForge(archive, loader) : undefined
      }
      return readForgeToml(archive, tomlPath, loader)
    }
    default:
      return undefined
  }
}

async function readJsonEntry(archive: ZipArchive, entryName: string): Promise<unknown> {
  const text = await archive.readText(entryName)
  if (text === undefined) {
    throw new DecompileError('E_JAR_INVALID', `Metadata file ${entryName} disappeared while reading the jar.`)
  }
  try {
    return parseJsonLoose(text)
  } catch (error) {
    throw new DecompileError('E_JAR_INVALID', `Cannot parse ${entryName} as JSON: ${(error as Error).message}`)
  }
}

function normalizeAuthors(value: unknown): string[] | undefined {
  if (typeof value === 'string') {
    const parts = value
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
    return parts.length > 0 ? parts : undefined
  }
  if (Array.isArray(value)) {
    const out: string[] = []
    for (const item of value) {
      const direct = asString(item)
      if (direct !== undefined) {
        out.push(direct)
        continue
      }
      if (isTable(item)) {
        const name = asString(item.name)
        if (name !== undefined) out.push(name)
      }
    }
    return out.length > 0 ? out : undefined
  }
  if (isTable(value)) {
    // Quilt: { "Alice": "OWNER", "Bob": "CONTRIBUTOR" }
    const names = Object.keys(value)
    return names.length > 0 ? names : undefined
  }
  return undefined
}

function normalizeLicense(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (Array.isArray(value)) {
    const parts = value.map((item) => asString(item)).filter((item): item is string => item !== undefined)
    return parts.length > 0 ? parts.join(', ') : undefined
  }
  return undefined
}

/**
 * Forge allows `${file.jarVersion}` in `mods.toml`; FML replaces it at runtime
 * with the jar manifest's `Implementation-Version`. Shipped jars keep the token
 * literally, so resolve it here rather than reporting `${file.jarVersion}` as
 * the mod version (AppleSkin and many ForgeGradle mods do this).
 */
function resolveForgeVersion(raw: string | undefined, manifest: Record<string, string>): string | undefined {
  if (raw === undefined || !raw.includes('${file.jarVersion}')) return raw
  const manifestVersion = manifest['Implementation-Version']
  if (manifestVersion === undefined || manifestVersion.trim() === '') return raw
  return raw.replace(/\$\{file\.jarVersion\}/g, manifestVersion.trim())
}

/**
 * ForgeGradle expands `${minecraft_version_range}` and friends while building.
 * A jar that shipped without resource filtering still contains the raw token,
 * which carries no version information; treat it as unknown instead of showing
 * `${minecraft_version_range}` as if it were a version.
 */
export function stripPlaceholder(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  return /\$\{[^}]+\}/.test(value) ? undefined : value
}

/** Collect the Gradle placeholders still present in the parsed fields. */
export function findPlaceholders(values: Array<string | undefined>): string[] {
  const found = new Set<string>()
  for (const value of values) {
    if (value === undefined) continue
    for (const match of value.matchAll(/\$\{[A-Za-z0-9_.-]+\}/g)) found.add(match[0])
  }
  return [...found]
}

function normalizeMixinConfigs(value: unknown, notes: string[]): string[] {
  const out: string[] = []
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') {
        out.push(item.trim())
        continue
      }
      if (isTable(item)) {
        const config = asString(item.config) ?? asString(item.name)
        if (config !== undefined) out.push(config)
        else notes.push('a mixin entry declares neither "config" nor "name"')
      }
    }
  } else if (typeof value === 'string') {
    out.push(value.trim())
  } else if (isTable(value)) {
    for (const key of Object.keys(value)) out.push(key)
  }
  return out.filter((name) => name !== '').map((name) => (name.endsWith('.json') ? name : `${name}.json`))
}

function normalizeDependencies(value: unknown): Record<string, string> | undefined {
  if (!isTable(value)) return undefined
  const out: Record<string, string> = {}
  for (const [key, raw] of Object.entries(value)) {
    const text = asString(raw)
    out[key] = text ?? (Array.isArray(raw) ? raw.map((item) => asString(item) ?? '').join(', ') : '*')
  }
  return Object.keys(out).length > 0 ? out : undefined
}

async function readFabricLike(archive: ZipArchive, entryName: string, loader: ModLoader): Promise<ModMetadata> {
  const json = await readJsonEntry(archive, entryName)
  const notes: string[] = []
  if (!isTable(json)) {
    throw new DecompileError('E_JAR_INVALID', `${entryName} does not contain a JSON object.`)
  }

  const depends = normalizeDependencies(json.depends)
  let accessWidener = asString(json.accessWidener)
  if (accessWidener === undefined) {
    const candidate = archive.filter((entry) => entry.name.toLowerCase().endsWith('.accesswidener'))[0]
    if (candidate !== undefined) {
      accessWidener = candidate.name
      notes.push(`accessWidener "${candidate.name}" is not declared in ${entryName}; detected from the entry list`)
    }
  }
  if (accessWidener !== undefined && !archive.has(accessWidener)) {
    notes.push(`accessWidener "${accessWidener}" is declared but missing from the jar`)
  }

  const entrypoints = isTable(json.entrypoints) ? (json.entrypoints as Record<string, unknown>) : undefined
  const normalizedEntrypoints: Record<string, string[]> | undefined =
    entrypoints === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(entrypoints).map(([key, raw]) => [key, asStringArray(raw) ?? []]),
        )

  return {
    loader,
    source: entryName,
    modId: asString(json.id),
    name: asString(json.name),
    version: asString(json.version),
    authors: normalizeAuthors(json.authors),
    description: asString(json.description),
    license: normalizeLicense(json.license),
    environment: asString(json.environment),
    entrypoints: normalizedEntrypoints,
    dependencies: depends,
    declaredMixinConfigs: normalizeMixinConfigs(json.mixins, notes),
    accessWidener,
    manifest: await readManifest(archive),
    notes,
    minecraftVersion: depends?.minecraft,
  }
}

async function readQuilt(archive: ZipArchive): Promise<ModMetadata> {
  const json = await readJsonEntry(archive, QUILT_MOD_JSON)
  if (!isTable(json)) throw new DecompileError('E_JAR_INVALID', `${QUILT_MOD_JSON} does not contain a JSON object.`)

  const loaderBlock = isTable(json.quilt_loader) ? json.quilt_loader : json
  const metadata = isTable(loaderBlock.metadata) ? loaderBlock.metadata : {}
  const notes: string[] = []

  // Quilt's mixin declarations live either at the top level or under
  // quilt_loader.mixin, depending on the schema version.
  const mixinSource = loaderBlock.mixin ?? json.mixin
  const declaredMixinConfigs = normalizeMixinConfigs(mixinSource, notes)

  const dependencies: Record<string, string> = {}
  const rawDepends = loaderBlock.depends
  if (Array.isArray(rawDepends)) {
    for (const item of rawDepends) {
      if (!isTable(item)) continue
      const id = asString(item.id)
      if (id !== undefined) {
        // Quilt uses `versions`; earlier drafts used `version` / `version_range`.
        dependencies[id] = asString(item.versions) ?? asString(item.version) ?? asString(item.version_range) ?? '*'
      }
    }
  }

  const contributors = normalizeAuthors(metadata.contributors)

  return {
    loader: 'quilt',
    source: QUILT_MOD_JSON,
    modId: asString(loaderBlock.id),
    name: asString(metadata.name),
    version: asString(loaderBlock.version),
    authors: contributors,
    description: asString(metadata.description),
    license: normalizeLicense(metadata.license),
    dependencies: Object.keys(dependencies).length > 0 ? dependencies : undefined,
    declaredMixinConfigs,
    manifest: await readManifest(archive),
    notes,
    minecraftVersion: dependencies.minecraft,
  }
}

async function readForgeToml(archive: ZipArchive, entryName: string, loader: ModLoader): Promise<ModMetadata> {
  const text = await archive.readText(entryName)
  if (text === undefined) throw new DecompileError('E_JAR_INVALID', `${entryName} disappeared while reading the jar.`)

  let toml: TomlTable
  try {
    toml = parseToml(text)
  } catch (error) {
    throw new DecompileError('E_JAR_INVALID', `Cannot parse ${entryName} as TOML: ${(error as Error).message}`)
  }

  const notes: string[] = []
  const modBlocks = asTables(toml.mods)
  const first = modBlocks[0] ?? {}

  // Forge/NeoForge shape: [[dependencies.<ownModId>]] blocks, each naming the
  // dependency in `modId` plus a `versionRange`.
  const dependencies: Record<string, string> = {}
  if (isTable(toml.dependencies)) {
    for (const raw of Object.values(toml.dependencies)) {
      for (const table of asTables(raw)) {
        const id = asString(table.modId)
        if (id === undefined) continue
        dependencies[id] = asString(table.versionRange) ?? asString(table.version) ?? '*'
      }
    }
  }

  const declaredMixinConfigs: string[] = []
  for (const table of asTables(toml.mixins)) {
    const config = asString(table.config)
    if (config !== undefined) declaredMixinConfigs.push(config)
    else notes.push('a [[mixins]] block has no config entry')
  }

  // Some mods also register mixins through the manifest.
  const manifest = await readManifest(archive)
  const manifestMixins = manifest['MixinConfigs']
  if (manifestMixins !== undefined) {
    for (const part of manifestMixins.split(',')) {
      const trimmed = part.trim()
      if (trimmed !== '') declaredMixinConfigs.push(trimmed)
    }
  }

  if (modBlocks.length === 0) notes.push(`${entryName} declares no [[mods]] block`)

  // Resolve `${file.jarVersion}` first: a value that only needed the manifest
  // token is fully known, so it must not be reported as an unresolved placeholder.
  const resolvedVersion = resolveForgeVersion(asString(first.version), manifest)
  const placeholders = findPlaceholders([
    resolvedVersion,
    asString(toml.loaderVersion),
    ...Object.values(dependencies),
  ])
  if (placeholders.length > 0) {
    notes.push(
      `mods.toml still contains unresolved Gradle placeholders (${placeholders.join(', ')}); ` +
        'the jar was built without resource filtering, so those values are unknown',
    )
  }

  return {
    loader,
    source: entryName,
    modId: asString(first.modId),
    name: asString(first.displayName) ?? asString(first.modId),
    version: resolvedVersion,
    authors: normalizeAuthors(first.authors),
    description: asString(first.description),
    license: normalizeLicense(toml.license) ?? normalizeLicense(first.license),
    environment: undefined,
    dependencies: Object.keys(dependencies).length > 0 ? dependencies : undefined,
    declaredMixinConfigs,
    manifest,
    notes,
    minecraftVersion: stripPlaceholder(dependencies.minecraft),
    loaderVersion: stripPlaceholder(asString(toml.loaderVersion)),
  }
}

async function readLegacyForge(archive: ZipArchive, loader: ModLoader): Promise<ModMetadata> {
  const json = await readJsonEntry(archive, FORGE_LEGACY_INFO)
  const notes: string[] = ['legacy mcmod.info detected (Minecraft 1.12 and older)']
  const entries = Array.isArray(json) ? json : [json]
  const first = entries.find(isTable) ?? {}

  return {
    loader,
    source: FORGE_LEGACY_INFO,
    modId: asString(first.modid),
    name: asString(first.name),
    version: asString(first.version),
    authors: normalizeAuthors(first.authorList ?? first.authors),
    description: asString(first.description),
    license: normalizeLicense(first.license),
    declaredMixinConfigs: [],
    manifest: await readManifest(archive),
    notes,
  }
}
