/**
 * Small project-shape helpers shared by the forward modes.
 *
 * They only read what a mod project already has (metadata, gradle properties,
 * source layout) so a mode can act without asking the model to restate it.
 */

import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import type { ModuleFile } from '../common/module.js'
import {
  parseMinecraftVersionConstraint,
  selectMinecraftVersion,
  type MinecraftVersionHint,
} from '../core/minecraft-version.js'
import { writeTextFile } from '../toolkit/javasource.js'
import { parseToml } from '../util/text.js'

export async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

export async function readTextFileSafe(target: string): Promise<string | null> {
  try {
    return await readFile(target, 'utf8')
  } catch {
    return null
  }
}

export async function readJsonFile(target: string): Promise<Record<string, unknown> | null> {
  const text = await readTextFileSafe(target)
  if (text === null) return null
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

/** Write a generated file, honouring `dryRun` and `overwrite`. */
export async function writeGenerated(
  absolute: string,
  text: string,
  options: { dryRun?: boolean; overwrite?: boolean },
): Promise<ModuleFile> {
  await mkdir(path.dirname(absolute), { recursive: true })
  if (options.dryRun === true) {
    return { path: absolute, bytes: Buffer.byteLength(text, 'utf8'), action: 'skipped' }
  }
  const outcome = await writeTextFile(absolute, text, { overwrite: options.overwrite === true })
  return { path: absolute, bytes: outcome.bytes, action: outcome.action as ModuleFile['action'] }
}

export function normalizeSlashes(value: string): string {
  return value.split(path.sep).join('/')
}

/** `com.example.mod` → `com/example/mod`. */
export function packageToPath(pkg: string): string {
  return pkg.split('.').filter(Boolean).join('/')
}

export type ProjectLoader = 'forge' | 'neoforge' | 'fabric' | 'quilt'

export interface ProjectFlavor {
  loader?: ProjectLoader
  /** Every loader discovered in a single- or multi-loader project, primary first. */
  loaders?: ProjectLoader[]
  mcVersion?: string
  mcVersionOrigin?: 'gradle.properties' | 'metadata'
  mainPackage?: string
}

export interface ProjectMetadata {
  flavor: ProjectFlavor
  loaders: ProjectLoader[]
  modId?: string
  modIdSource?: string
  metadataFiles: string[]
  mcVersion?: string
  mcVersionOrigin?: 'gradle.properties' | 'metadata'
  moduleCount: number
  versionHints: MinecraftVersionHint[]
}

type ModuleMetadataKind = 'neoforge' | 'mods' | 'fabric' | 'quilt'

/*
 * Per-module metadata candidates, most specific loader first. Both the
 * conventional source layout and metadata placed directly in the module
 * (generated / non-standard projects) are checked. All existing files
 * contribute Minecraft version constraints; the first one supplies the
 * module's loader and primary modId.
 */
const MODULE_METADATA_CANDIDATES: ReadonlyArray<{ relative: string; kind: ModuleMetadataKind }> = [
  { relative: 'src/main/resources/META-INF/neoforge.mods.toml', kind: 'neoforge' },
  { relative: 'src/client/resources/META-INF/neoforge.mods.toml', kind: 'neoforge' },
  { relative: 'src/main/resources/META-INF/mods.toml', kind: 'mods' },
  { relative: 'src/client/resources/META-INF/mods.toml', kind: 'mods' },
  { relative: 'src/main/resources/fabric.mod.json', kind: 'fabric' },
  { relative: 'src/client/resources/fabric.mod.json', kind: 'fabric' },
  { relative: 'src/main/resources/quilt.mod.json', kind: 'quilt' },
  { relative: 'src/client/resources/quilt.mod.json', kind: 'quilt' },
  { relative: 'META-INF/neoforge.mods.toml', kind: 'neoforge' },
  { relative: 'META-INF/mods.toml', kind: 'mods' },
  { relative: 'fabric.mod.json', kind: 'fabric' },
  { relative: 'quilt.mod.json', kind: 'quilt' },
]

const MODULE_MARKER_FILES = ['build.gradle', 'build.gradle.kts', 'gradle.properties'] as const
const IGNORED_MODULE_DIRECTORIES = new Set([
  'node_modules',
  'build',
  '.gradle',
  '.git',
  '.idea',
  '.vscode',
  'out',
  'target',
  'run',
  '.fabric',
  '.quilt',
  'logs',
  'src',
  'bin',
  'obj',
  'test',
  'tests',
  'fixtures',
  'docs',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function addConstraintValues(target: string[], value: unknown): void {
  if (typeof value === 'string') {
    if (value.trim() !== '') target.push(value.trim())
  } else if (Array.isArray(value)) {
    for (const item of value) addConstraintValues(target, item)
  }
}

function addCustomVersionFields(target: string[], object: Record<string, unknown>): void {
  for (const key of ['minecraftVersion', 'minecraft_version', 'mcVersion', 'mc_version', 'minecraftVersionRange']) {
    if (key in object) addConstraintValues(target, object[key])
  }
}

interface ParsedModuleMetadata {
  modId?: string
  constraints: string[]
}

async function parseMetadataFile(file: string, kind: ModuleMetadataKind): Promise<ParsedModuleMetadata> {
  if (kind === 'fabric' || kind === 'quilt') {
    const json = await readJsonFile(file)
    if (json === null) return { constraints: [] }
    const constraints: string[] = []
    addCustomVersionFields(constraints, json)
    if (kind === 'fabric') {
      const depends = json.depends
      if (isRecord(depends)) addConstraintValues(constraints, depends.minecraft)
      return { modId: nonEmptyString(json.id), constraints }
    }
    const loader = isRecord(json.quilt_loader) ? json.quilt_loader : json
    if (loader !== json) addCustomVersionFields(constraints, loader)
    const depends = loader.depends
    if (Array.isArray(depends)) {
      for (const item of depends) {
        if (!isRecord(item) || item.id !== 'minecraft') continue
        addConstraintValues(constraints, item.versions ?? item.version ?? item.version_range)
      }
    } else if (isRecord(depends)) {
      addConstraintValues(constraints, depends.minecraft)
    }
    return { modId: nonEmptyString(loader.id), constraints }
  }

  const text = await readTextFileSafe(file)
  if (text === null) return { constraints: [] }
  let toml: Record<string, unknown>
  try {
    toml = parseToml(text)
  } catch {
    return { constraints: [] }
  }
  const constraints: string[] = []
  addCustomVersionFields(constraints, toml)
  let modId: string | undefined
  const mods = toml.mods
  const modTables = Array.isArray(mods) ? mods : isRecord(mods) ? [mods] : []
  for (const table of modTables) {
    if (!isRecord(table)) continue
    const found = nonEmptyString(table.modId)
    if (found !== undefined) {
      modId = found
      break
    }
  }
  const dependencies = toml.dependencies
  if (isRecord(dependencies)) {
    for (const [owner, raw] of Object.entries(dependencies)) {
      if (typeof raw === 'string') {
        if (owner === 'minecraft') addConstraintValues(constraints, raw)
        continue
      }
      const tables = Array.isArray(raw) ? raw : isRecord(raw) ? [raw] : []
      for (const table of tables) {
        if (!isRecord(table) || table.modId !== 'minecraft') continue
        addConstraintValues(constraints, table.versionRange ?? table.version ?? table.version_range)
      }
    }
  }
  return { modId, constraints }
}

interface ModuleMetadataHit {
  kind: ModuleMetadataKind
  files: string[]
  modId?: string
  modIdFile?: string
  constraints: Array<{ constraint: string; source: string }>
}

async function findModuleMetadata(module: string): Promise<ModuleMetadataHit | undefined> {
  let primary: { kind: ModuleMetadataKind; file: string; modId?: string } | undefined
  const files: string[] = []
  let modId: string | undefined
  let modIdFile: string | undefined
  const constraints: Array<{ constraint: string; source: string }> = []
  for (const candidate of MODULE_METADATA_CANDIDATES) {
    const absolute = path.join(module, candidate.relative)
    if (!(await pathExists(absolute))) continue
    files.push(candidate.relative)
    const parsed = await parseMetadataFile(absolute, candidate.kind)
    if (primary === undefined) primary = { kind: candidate.kind, file: candidate.relative }
    if (modId === undefined && parsed.modId !== undefined) {
      modId = parsed.modId
      modIdFile = candidate.relative
    }
    for (const constraint of parsed.constraints) {
      constraints.push({ constraint, source: `${candidate.relative} (minecraft dependency)` })
    }
  }
  if (primary === undefined) return undefined
  return {
    kind: primary.kind,
    files,
    ...(modId === undefined ? {} : { modId }),
    ...(modIdFile === undefined ? {} : { modIdFile }),
    constraints,
  }
}

function loadersFromBuildScript(text: string): ProjectLoader[] {
  const loaders: ProjectLoader[] = []
  if (/net\.neoforged|neoForge/.test(text)) loaders.push('neoforge')
  if (/net\.minecraftforge/.test(text)) loaders.push('forge')
  if (/fabric-loom|fabric-loader/.test(text)) loaders.push('fabric')
  if (/quilt-loom|quilt-loader/.test(text)) loaders.push('quilt')
  return loaders
}

function resolveModuleLoader(
  kind: ModuleMetadataKind,
  module: string,
  scriptLoaders: readonly ProjectLoader[],
): ProjectLoader {
  if (kind === 'neoforge') return 'neoforge'
  if (kind === 'fabric') return 'fabric'
  if (kind === 'quilt') return 'quilt'
  // `mods.toml` serves both Forge and NeoForge; the build script and module name
  // tell them apart when no `neoforge.mods.toml` exists.
  if (scriptLoaders.includes('neoforge')) return 'neoforge'
  if (scriptLoaders.includes('forge')) return 'forge'
  return path.basename(module).toLowerCase().includes('neoforge') ? 'neoforge' : 'forge'
}

function stripGradleComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\r\n]*/g, '$1')
}

async function settingsModuleDirs(root: string): Promise<string[]> {
  const text =
    (await readTextFileSafe(path.join(root, 'settings.gradle'))) ??
    (await readTextFileSafe(path.join(root, 'settings.gradle.kts')))
  if (text === null) return []
  const stripped = stripGradleComments(text)
  const projectDirs = new Map<string, string>()
  for (const match of stripped.matchAll(
    /\bproject\s*\(\s*['"]:?([^'"]+)['"]\s*\)\s*\.projectDir\s*=\s*(?:file|new\s+File)\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  )) {
    const name = match[1]
    const directory = match[2]
    if (name !== undefined && directory !== undefined) projectDirs.set(name, directory)
  }
  const dirs: string[] = []
  for (const match of stripped.matchAll(/\binclude\b\s*(?:\(([^)]*)\)|([^\r\n;]+))/g)) {
    const body = match[1] ?? match[2] ?? ''
    for (const quoted of body.matchAll(/['"]([^'"]+)['"]/g)) {
      const raw = quoted[1]
      if (raw === undefined) continue
      const name = raw.replace(/^:/, '')
      if (name === '') continue
      const override = projectDirs.get(name)
      const relative = (override ?? name.replace(/:/g, '/')).replace(/\\/g, '/')
      const absolute = path.resolve(root, relative)
      const rel = path.relative(root, absolute)
      if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) continue
      if (!dirs.includes(absolute)) dirs.push(absolute)
    }
  }
  return dirs
}

async function hasModuleSignals(directory: string): Promise<boolean> {
  for (const marker of MODULE_MARKER_FILES) {
    if (await pathExists(path.join(directory, marker))) return true
  }
  for (const candidate of MODULE_METADATA_CANDIDATES) {
    if (await pathExists(path.join(directory, candidate.relative))) return true
  }
  return false
}

/** Discover the root plus settings-included / conventional Gradle subproject directories. */
export async function discoverModuleDirs(root: string): Promise<string[]> {
  const ordered: string[] = []
  const seen = new Set<string>()
  const add = (directory: string): void => {
    if (seen.has(directory)) return
    seen.add(directory)
    ordered.push(directory)
  }
  add(root)
  for (const included of await settingsModuleDirs(root)) {
    if (await pathExists(included)) add(included)
  }
  const visited = new Set<string>([root])
  const queue: Array<{ directory: string; depth: number }> = [{ directory: root, depth: 0 }]
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined || current.depth >= 3) continue
    let entries: Array<{ name: string; isDirectory(): boolean }>
    try {
      entries = await readdir(current.directory, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || IGNORED_MODULE_DIRECTORIES.has(entry.name)) continue
      const child = path.join(current.directory, entry.name)
      if (await hasModuleSignals(child)) add(child)
      if (current.depth + 1 < 3 && !visited.has(child)) {
        visited.add(child)
        queue.push({ directory: child, depth: current.depth + 1 })
      }
    }
  }
  return ordered
}

interface GradleProperties {
  mcVersion?: string
  modId?: string
  mainPackage?: string
}

async function readGradlePropertiesFile(root: string): Promise<GradleProperties> {
  const gradle = await readTextFileSafe(path.join(root, 'gradle.properties'))
  if (gradle === null) return {}
  const result: GradleProperties = {}
  const mc = /^\s*(?:minecraft_version|mc_version|minecraftVersion)\s*=\s*([0-9][\w.-]*)\s*$/m.exec(gradle)
  if (mc?.[1] !== undefined) result.mcVersion = mc[1]
  const mod = /^\s*(?:mod_id|modId|modid)\s*=\s*([A-Za-z0-9_.-]+)\s*$/m.exec(gradle)
  if (mod?.[1] !== undefined) result.modId = mod[1]
  const pkg = /^\s*(?:mod_group_id|group|package)\s*=\s*([A-Za-z_][\w.]*)\s*$/m.exec(gradle)
  if (pkg?.[1] !== undefined) result.mainPackage = pkg[1]
  return result
}

/**
 * Inspect a Gradle project, including multi-loader roots. Metadata and loader
 * plugins are aggregated from the root and its settings-included / discovered
 * subprojects. Root gradle.properties stays authoritative for Minecraft
 * version; metadata and module properties fill the gaps.
 */
export async function inspectProjectMetadata(root: string): Promise<ProjectMetadata> {
  const moduleDirs = await discoverModuleDirs(root)
  const rootProperties = await readGradlePropertiesFile(root)
  const loaders: ProjectLoader[] = []
  const metadataFiles: string[] = []
  const versionHints: MinecraftVersionHint[] = []
  let metadataModId: string | undefined
  let metadataModIdSource: string | undefined
  let childMcVersion: { version: string; source: string } | undefined
  let childModId: { modId: string; source: string } | undefined
  let mainPackage = rootProperties.mainPackage

  for (const module of moduleDirs) {
    const relativeModule = normalizeSlashes(path.relative(root, module))
    const isRoot = module === root
    const properties = isRoot ? rootProperties : await readGradlePropertiesFile(module)
    const buildText =
      (await readTextFileSafe(path.join(module, 'build.gradle'))) ??
      (await readTextFileSafe(path.join(module, 'build.gradle.kts')))
    const scriptLoaders = buildText === null ? [] : loadersFromBuildScript(buildText)
    const hit = await findModuleMetadata(module)
    const prefix = relativeModule === '' ? '' : `${relativeModule}/`
    if (hit !== undefined) {
      const loader = resolveModuleLoader(hit.kind, module, scriptLoaders)
      if (!loaders.includes(loader)) loaders.push(loader)
      for (const file of hit.files) metadataFiles.push(`${prefix}${file}`)
      for (const entry of hit.constraints) {
        versionHints.push(...parseMinecraftVersionConstraint(entry.constraint, `${prefix}${entry.source}`))
      }
      if (metadataModId === undefined && hit.modId !== undefined) {
        metadataModId = hit.modId
        metadataModIdSource = `${prefix}${hit.modIdFile ?? hit.files[0] ?? 'metadata'}`
      }
    } else {
      for (const loader of scriptLoaders) {
        if (!loaders.includes(loader)) loaders.push(loader)
      }
    }
    if (!isRoot) {
      if (childMcVersion === undefined && properties.mcVersion !== undefined) {
        childMcVersion = { version: properties.mcVersion, source: `${prefix}gradle.properties` }
      }
      if (childModId === undefined && properties.modId !== undefined) {
        childModId = { modId: properties.modId, source: `${prefix}gradle.properties` }
      }
      if (mainPackage === undefined && properties.mainPackage !== undefined) mainPackage = properties.mainPackage
    }
  }

  if (mainPackage === undefined) {
    for (const module of moduleDirs) {
      const found = await detectPackageFromTree(module)
      if (found !== undefined) {
        mainPackage = found
        break
      }
    }
  }

  const selectedHint = selectMinecraftVersion(versionHints)
  let mcVersion: string | undefined
  let mcVersionOrigin: 'gradle.properties' | 'metadata' | undefined
  if (rootProperties.mcVersion !== undefined) {
    mcVersion = rootProperties.mcVersion
    mcVersionOrigin = 'gradle.properties'
  } else if (childMcVersion !== undefined) {
    mcVersion = childMcVersion.version
    mcVersionOrigin = 'gradle.properties'
  } else if (selectedHint !== undefined) {
    mcVersion = selectedHint.value
    mcVersionOrigin = 'metadata'
  }

  const modId = rootProperties.modId ?? metadataModId ?? childModId?.modId
  const modIdSource =
    rootProperties.modId !== undefined
      ? 'gradle.properties'
      : metadataModId !== undefined
        ? metadataModIdSource
        : childModId?.source

  const flavor: ProjectFlavor = {}
  if (loaders.length > 0) {
    flavor.loader = loaders[0]
    flavor.loaders = [...loaders]
  }
  if (mcVersion !== undefined) {
    flavor.mcVersion = mcVersion
    flavor.mcVersionOrigin = mcVersionOrigin
  }
  if (mainPackage !== undefined) flavor.mainPackage = mainPackage
  return {
    flavor,
    loaders,
    ...(modId === undefined ? {} : { modId }),
    ...(modIdSource === undefined ? {} : { modIdSource }),
    metadataFiles,
    ...(mcVersion === undefined ? {} : { mcVersion }),
    ...(mcVersionOrigin === undefined ? {} : { mcVersionOrigin }),
    moduleCount: moduleDirs.length,
    versionHints,
  }
}

/** Read `modId` / `mod_id` from gradle properties or loader metadata in the root or subprojects. */
export async function detectModId(root: string): Promise<string | undefined> {
  return (await inspectProjectMetadata(root)).modId
}

/** Work out loader(s) + Minecraft version from the project's metadata, settings and build scripts. */
export async function detectFlavor(root: string): Promise<ProjectFlavor> {
  return (await inspectProjectMetadata(root)).flavor
}

/** First `package` declaration under `src/main/java`, used when metadata is silent. */
export async function detectPackageFromTree(root: string): Promise<string | undefined> {
  const { readdir } = await import('node:fs/promises')
  const queue = [path.join(root, 'src', 'main', 'java')]
  while (queue.length > 0) {
    const current = queue.shift() as string
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const next = path.join(current, entry.name)
      if (entry.isDirectory()) {
        queue.push(next)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.java')) continue
      const text = await readTextFileSafe(next)
      const match = text === null ? null : /^\s*package\s+([\w.]+)\s*;/m.exec(text)
      if (match?.[1] !== undefined) return match[1]
    }
  }
  return undefined
}

/** `assets/<modId>/lang/<locale>.json` under the project resources root. */
export function langPath(root: string, modId: string, locale: string): string {
  return path.join(root, 'src', 'main', 'resources', 'assets', modId, 'lang', `${locale}.json`)
}

/** `src/main/resources/data/<modId>/...` */
export function dataPath(root: string, modId: string, ...segments: string[]): string {
  return path.join(root, 'src', 'main', 'resources', 'data', modId, ...segments)
}

/** Resolve the Java source file for a class in the main source set. */
export function javaSourcePath(root: string, pkg: string, className: string): string {
  return path.join(root, 'src', 'main', 'java', packageToPath(pkg), `${className}.java`)
}

/**
 * `ResourceLocation` construction for a Minecraft version.
 *
 * 1.20.5 deprecated the public `(namespace, path)` constructor in favour of
 * `fromNamespaceAndPath`, and 1.21 removed it outright. Emitting one form for
 * every target therefore produces code that will not compile on at least one of
 * them, so generated templates must ask this helper instead of hard-coding it.
 */
export function resourceLocationExpr(mcVersion: string, namespace: string, pathValue: string): string {
  return mcVersionAtLeast(mcVersion, '1.20.5')
    ? `ResourceLocation.fromNamespaceAndPath("${namespace}", "${pathValue}")`
    : `new ResourceLocation("${namespace}", "${pathValue}")`
}

/** Numeric comparison of two `major.minor[.patch]` version strings. */
export function mcVersionAtLeast(mcVersion: string, floor: string): boolean {
  const parse = (value: string): number[] =>
    value.split(/[.-]/).map((part) => Number.parseInt(part, 10)).filter((part) => Number.isFinite(part))
  const left = parse(mcVersion)
  const right = parse(floor)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    if (a !== b) return a > b
  }
  return true
}

/** Class name → upper camel case (`example_mod` → `ExampleMod`). */
export function toPascalCase(value: string): string {
  return value
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
}
