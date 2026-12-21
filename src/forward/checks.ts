/**
 * `dependency-check` and `release-check`.
 *
 * Both answer "will this project bite me later?" from files a mod already has:
 * Gradle declarations, loader metadata, lang files and (for release) the same
 * pack preflight the maintenance toolkit runs.
 */

import path from 'node:path'
import { readdir } from 'node:fs/promises'

import { finishReport, makeReport, type ModuleReport } from '../common/module.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { resolveTarget } from '../author/targets.js'
import { findRegisterCalls, walkFiles } from '../toolkit/javasource.js'
import { precheckPack } from '../toolkit/packcheck.js'
import { isTable, parseToml } from '../util/text.js'
import type { ForwardToolArgs } from './schema.js'
import {
  detectFlavor,
  detectModId,
  discoverModuleDirs,
  normalizeSlashes,
  pathExists,
  readTextFileSafe,
  writeGenerated,
} from './util.js'

export interface Dependency {
  group: string
  artifact: string
  version: string
  configuration: string
  line: number
  /** Vault-facing source path, relative to the checked project root. */
  file?: string
  /** Relative module directory; empty for the root project. */
  module?: string
  /** `project(...)`, unresolved catalog accessor, or BOM wrapper. */
  kind?: 'platform' | 'project' | 'unresolved'
  /** Original notation retained when the dependency is not a plain external coordinate. */
  symbol?: string
}

export interface CatalogLibrary {
  alias: string
  group: string
  artifact: string
  version: string
}

export interface VersionCatalog {
  versions: Record<string, string>
  libraries: Map<string, CatalogLibrary>
  bundles: Map<string, string[]>
}

export interface ParseDependencyOptions {
  properties?: ReadonlyMap<string, string> | Record<string, string>
  catalog?: VersionCatalog | null
  file?: string
  module?: string
}

const DEPENDENCY_CONFIGURATIONS = new Set([
  'implementation',
  'api',
  'compileOnly',
  'compileOnlyApi',
  'runtimeOnly',
  'modImplementation',
  'modApi',
  'modCompileOnly',
  'modRuntimeOnly',
  'testImplementation',
  'testCompileOnly',
  'testRuntimeOnly',
  'annotationProcessor',
  'kapt',
  'ksp',
  'include',
  'localRuntime',
  'jarJar',
  'shadow',
  'bundle',
])

function normalizeCatalogKey(value: string): string {
  return value.replace(/[-_.]+/g, '.').toLowerCase()
}

function splitCoordinate(value: string, requireVersion: boolean): { group: string; artifact: string; version: string } | null {
  const first = value.indexOf(':')
  if (first <= 0) return null
  const second = value.indexOf(':', first + 1)
  if (second < 0) {
    if (requireVersion) return null
    const group = value.slice(0, first).trim()
    const artifact = value.slice(first + 1).trim()
    return group === '' || artifact === '' ? null : { group, artifact, version: '' }
  }
  if (second <= first + 1) return null
  const group = value.slice(0, first).trim()
  const artifact = value.slice(first + 1, second).trim()
  const version = value.slice(second + 1).trim()
  if (group === '' || artifact === '') return null
  if (requireVersion && version === '') return null
  return { group, artifact, version }
}

function flattenLeaves(table: Record<string, unknown>, prefix: string, out: Array<[string, unknown]>): void {
  for (const [key, value] of Object.entries(table)) {
    const alias = prefix === '' ? key : `${prefix}.${key}`
    if (isTable(value)) flattenLeaves(value, alias, out)
    else out.push([alias, value])
  }
}

function collectLibraryEntries(
  table: Record<string, unknown>,
  prefix: string,
  out: Array<[string, unknown]>,
): void {
  for (const [key, value] of Object.entries(table)) {
    const alias = prefix === '' ? key : `${prefix}.${key}`
    if (
      isTable(value) &&
      !('module' in value) &&
      !('group' in value) &&
      !('name' in value) &&
      !('version' in value) &&
      !('version.ref' in value)
    ) {
      collectLibraryEntries(value, alias, out)
    } else {
      out.push([alias, value])
    }
  }
}

function parseCatalogVersion(raw: unknown, versions: Record<string, string>): { version: string; unresolvedReference: boolean } {
  if (typeof raw === 'string') return { version: raw, unresolvedReference: false }
  if (!isTable(raw)) return { version: '', unresolvedReference: false }
  const ref =
    typeof raw.ref === 'string'
      ? raw.ref
      : typeof raw['version.ref'] === 'string'
        ? raw['version.ref']
        : undefined
  if (ref !== undefined) {
    const resolved = versions[ref]
    return resolved === undefined
      ? { version: '', unresolvedReference: true }
      : { version: resolved, unresolvedReference: false }
  }
  const literal = raw.strictly ?? raw.require ?? raw.prefer ?? raw.version
  if (typeof literal === 'string') return { version: literal, unresolvedReference: false }
  if (typeof literal === 'number') return { version: String(literal), unresolvedReference: false }
  return { version: '', unresolvedReference: false }
}

/**
 * Parse `gradle/libs.versions.toml` without executing Gradle. Throws on malformed
 * TOML; callers turn that into a warning and keep scanning the build scripts.
 */
export function parseVersionCatalog(text: string): VersionCatalog {
  const parsed = parseToml(text)
  const versions: Record<string, string> = {}
  const versionsTable = isTable(parsed.versions) ? parsed.versions : {}
  const versionLeaves: Array<[string, unknown]> = []
  flattenLeaves(versionsTable, '', versionLeaves)
  for (const [alias, value] of versionLeaves) {
    if (typeof value === 'string') versions[alias] = value
    else if (typeof value === 'number' || typeof value === 'boolean') versions[alias] = String(value)
  }

  const libraries = new Map<string, CatalogLibrary>()
  const librariesTable = isTable(parsed.libraries) ? parsed.libraries : {}
  const libraryEntries: Array<[string, unknown]> = []
  collectLibraryEntries(librariesTable, '', libraryEntries)
  for (const [alias, raw] of libraryEntries) {
    if (typeof raw === 'string') {
      const coordinate = splitCoordinate(raw, false)
      if (coordinate !== null) {
        libraries.set(normalizeCatalogKey(alias), { alias, ...coordinate })
      }
      continue
    }
    if (!isTable(raw)) continue
    let group = typeof raw.group === 'string' ? raw.group : undefined
    let artifact = typeof raw.name === 'string' ? raw.name : undefined
    if (typeof raw.module === 'string') {
      const moduleCoordinate = splitCoordinate(raw.module, false)
      if (moduleCoordinate !== null) {
        group ??= moduleCoordinate.group
        artifact ??= moduleCoordinate.artifact
      }
    }
    if (group === undefined || artifact === undefined) continue
    const versionInfo = parseCatalogVersion(raw.version, versions)
    let version = versionInfo.version
    let unresolvedReference = versionInfo.unresolvedReference
    if (typeof raw['version.ref'] === 'string' && raw.version === undefined) {
      const ref = raw['version.ref']
      const resolved = versions[ref]
      if (resolved === undefined) unresolvedReference = true
      else version = resolved
    }
    if (unresolvedReference) continue
    libraries.set(normalizeCatalogKey(alias), { alias, group, artifact, version })
  }

  const bundles = new Map<string, string[]>()
  const bundlesTable = isTable(parsed.bundles) ? parsed.bundles : {}
  const bundleLeaves: Array<[string, unknown]> = []
  flattenLeaves(bundlesTable, '', bundleLeaves)
  for (const [alias, raw] of bundleLeaves) {
    if (Array.isArray(raw)) {
      bundles.set(
        normalizeCatalogKey(alias),
        raw.filter((entry): entry is string => typeof entry === 'string'),
      )
    } else if (typeof raw === 'string') {
      bundles.set(normalizeCatalogKey(alias), [raw])
    }
  }
  return { versions, libraries, bundles }
}

function skipStringLiteral(text: string, start: number): number {
  const quote = text[start]
  if (quote !== '"' && quote !== "'") return start + 1
  const triple = text[start + 1] === quote && text[start + 2] === quote
  let index = start + (triple ? 3 : 1)
  while (index < text.length) {
    const char = text[index]
    if (char === '\\') {
      index += 2
      continue
    }
    if (triple) {
      if (char === quote && text[index + 1] === quote && text[index + 2] === quote) return index + 3
    } else if (char === quote) {
      return index + 1
    }
    index += 1
  }
  return text.length
}

/** Strip Gradle comments while preserving strings and newlines, so line numbers stay accurate. */
function stripGradleComments(text: string): string {
  const chars = text.split('')
  let index = 0
  while (index < chars.length) {
    const char = chars[index]
    const next = chars[index + 1]
    if (char === '"' || char === "'") {
      const end = skipStringLiteral(text, index)
      index = end
      continue
    }
    if (char === '/' && next === '/') {
      chars[index] = ' '
      chars[index + 1] = ' '
      index += 2
      while (index < chars.length && chars[index] !== '\n' && chars[index] !== '\r') {
        chars[index] = ' '
        index += 1
      }
      continue
    }
    if (char === '/' && next === '*') {
      chars[index] = ' '
      chars[index + 1] = ' '
      index += 2
      while (index < chars.length && !(chars[index] === '*' && chars[index + 1] === '/')) {
        if (chars[index] !== '\n' && chars[index] !== '\r') chars[index] = ' '
        index += 1
      }
      if (index < chars.length) {
        chars[index] = ' '
        if (index + 1 < chars.length) chars[index + 1] = ' '
        index += 2
      }
      continue
    }
    index += 1
  }
  return chars.join('')
}

function readParenthesized(text: string, openIndex: number): { inner: string; end: number } | null {
  let depth = 0
  let index = openIndex
  while (index < text.length) {
    const char = text[index]
    if (char === '"' || char === "'") {
      index = skipStringLiteral(text, index)
      continue
    }
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return { inner: text.slice(openIndex + 1, index), end: index + 1 }
    }
    index += 1
  }
  return null
}

function readNoParenArgs(text: string, start: number): { args: string; end: number } {
  let out = ''
  let index = start
  while (index < text.length) {
    const char = text[index]
    if (char === '"' || char === "'") {
      const end = skipStringLiteral(text, index)
      out += text.slice(index, end)
      index = end
      continue
    }
    if (char === ';') break
    if (char === '\n' || char === '\r') {
      const trimmed = out.trimEnd()
      if (trimmed.endsWith(',') || trimmed.endsWith('\\')) {
        out += ' '
        index += 1
        continue
      }
      break
    }
    out += char
    index += 1
  }
  return { args: out.trim(), end: index }
}

function propertiesMap(input?: ReadonlyMap<string, string> | Record<string, string>): Map<string, string> {
  const out = new Map<string, string>()
  if (input === undefined) return out
  if (input instanceof Map) {
    for (const [key, value] of input) out.set(key, value)
  } else {
    for (const [key, value] of Object.entries(input)) out.set(key, value)
  }
  return out
}

function resolveInterpolation(value: string, properties: Map<string, string>): string {
  if (properties.size === 0) return value
  return value
    .replace(/\$\{([A-Za-z_][\w.]*)\}/g, (match, key: string) => properties.get(key) ?? match)
    .replace(/\$([A-Za-z_][\w]*)/g, (match, key: string) => properties.get(key) ?? match)
}

function readFirstStringLiteral(text: string): string | null {
  const start = text.search(/\S/)
  if (start < 0) return null
  const quote = text[start]
  if (quote !== '"' && quote !== "'") return null
  const triple = text[start + 1] === quote && text[start + 2] === quote
  const end = skipStringLiteral(text, start)
  const width = triple ? 3 : 1
  return text.slice(start + width, Math.max(start + width, end - width))
}

function namedStringArguments(text: string): Map<string, string> {
  const out = new Map<string, string>()
  const pattern = /\b(group|name|version)\s*(?:=|:)\s*(?:"([^"]*)"|'([^']*)')/g
  for (const match of text.matchAll(pattern)) {
    const key = match[1]
    const value = match[2] ?? match[3]
    if (key !== undefined && value !== undefined) out.set(key, value)
  }
  return out
}

function makeExternal(
  group: string,
  artifact: string,
  version: string,
  configuration: string,
  line: number,
): Dependency {
  return { group, artifact, version, configuration, line }
}

function makeUnresolved(symbol: string, configuration: string, line: number): Dependency {
  return {
    group: '',
    artifact: symbol,
    version: '',
    configuration,
    line,
    kind: 'unresolved',
    symbol,
  }
}

function makeProject(projectPath: string, configuration: string, line: number): Dependency {
  return {
    group: '',
    artifact: projectPath,
    version: '',
    configuration,
    line,
    kind: 'project',
    symbol: `project("${projectPath}")`,
  }
}

function resolveCatalogReference(
  symbol: string,
  catalog: VersionCatalog | null | undefined,
  configuration: string,
  line: number,
): Dependency[] {
  const accessor = symbol.slice('libs.'.length)
  if (accessor === 'bundles' || accessor.startsWith('bundles.')) {
    const bundleAccessor = accessor.slice('bundles.'.length)
    const members = catalog?.bundles.get(normalizeCatalogKey(bundleAccessor))
    if (members === undefined) return [makeUnresolved(symbol, configuration, line)]
    const out: Dependency[] = []
    for (const member of members) {
      const library = catalog?.libraries.get(normalizeCatalogKey(member))
      if (library !== undefined) out.push(makeExternal(library.group, library.artifact, library.version, configuration, line))
      else out.push(makeUnresolved(`libs.${member}`, configuration, line))
    }
    return out.length > 0 ? out : [makeUnresolved(symbol, configuration, line)]
  }
  const library = catalog?.libraries.get(normalizeCatalogKey(accessor))
  if (library !== undefined) {
    return [makeExternal(library.group, library.artifact, library.version, configuration, line)]
  }
  return [makeUnresolved(symbol, configuration, line)]
}

function parseDependencyArguments(
  rawArgs: string,
  configuration: string,
  line: number,
  properties: Map<string, string>,
  catalog: VersionCatalog | null | undefined,
): Dependency[] {
  let args = rawArgs.trim()
  if (args === '' || args.startsWith('{')) return []
  args = args.replace(/\.get\s*\(\s*\)\s*$/, '').trim()

  const wrapper = /^([A-Za-z_][\w]*)\s*\(/.exec(args)
  if (wrapper !== null && wrapper[1] !== undefined) {
    const open = args.indexOf('(', wrapper[0].length - 1)
    const balanced = readParenthesized(args, open)
    if (balanced !== null) {
      const name = wrapper[1]
      if (name === 'platform' || name === 'enforcedPlatform') {
        const innerDeps = parseDependencyArguments(balanced.inner, configuration, line, properties, catalog)
        return innerDeps.map((dep) => ({ ...dep, kind: 'platform' as const }))
      }
      if (name === 'project') {
        const projectPath = readFirstStringLiteral(balanced.inner) ?? namedStringArguments(balanced.inner).get('path')
        if (projectPath !== null && projectPath !== undefined && projectPath !== '') {
          return [makeProject(projectPath, configuration, line)]
        }
        return []
      }
    }
  }

  if (args.startsWith('"') || args.startsWith("'")) {
    const literal = readFirstStringLiteral(args)
    if (literal === null) return []
    const resolved = resolveInterpolation(literal, properties)
    const coordinate = splitCoordinate(resolved, true)
    if (coordinate === null) return []
    return [makeExternal(coordinate.group, coordinate.artifact, coordinate.version, configuration, line)]
  }

  if (args.startsWith('libs.')) {
    const match = /^libs\.([A-Za-z0-9_.-]+)/.exec(args)
    if (match?.[1] !== undefined) return resolveCatalogReference(`libs.${match[1]}`, catalog, configuration, line)
  }

  const named = namedStringArguments(args)
  const group = named.has('group') ? resolveInterpolation(named.get('group') as string, properties) : undefined
  const name = named.has('name') ? resolveInterpolation(named.get('name') as string, properties) : undefined
  if (group !== undefined && name !== undefined) {
    const version = named.has('version') ? resolveInterpolation(named.get('version') as string, properties) : ''
    return [makeExternal(group, name, version, configuration, line)]
  }
  return []
}

/** Parse Gradle dependency declarations without executing Gradle (Groovy + Kotlin DSL). */
export function parseDependencies(text: string, options: ParseDependencyOptions = {}): Dependency[] {
  const properties = propertiesMap(options.properties)
  const stripped = stripGradleComments(text)
  const out: Dependency[] = []
  let index = 0
  while (index < stripped.length) {
    const char = stripped[index] as string
    if (char === '"' || char === "'") {
      index = skipStringLiteral(stripped, index)
      continue
    }
    if (!/[A-Za-z_]/.test(char)) {
      index += 1
      continue
    }
    let end = index + 1
    while (end < stripped.length && /[A-Za-z0-9_]/.test(stripped[end] as string)) end += 1
    const word = stripped.slice(index, end)
    if (DEPENDENCY_CONFIGURATIONS.has(word)) {
      let previous = index - 1
      while (previous >= 0 && /\s/.test(stripped[previous] as string)) previous -= 1
      if (previous >= 0 && stripped[previous] === '.') {
        index = end
        continue
      }
      let cursor = end
      while (cursor < stripped.length && /[ \t\r\n]/.test(stripped[cursor] as string)) cursor += 1
      const next = stripped[cursor]
      if (next !== undefined && (next === '(' || next === '"' || next === "'" || /[A-Za-z_]/.test(next))) {
        let args: string
        let invocationEnd: number
        if (next === '(') {
          const balanced = readParenthesized(stripped, cursor)
          if (balanced === null) {
            index = end
            continue
          }
          args = balanced.inner
          invocationEnd = balanced.end
        } else {
          const noParen = readNoParenArgs(stripped, cursor)
          args = noParen.args
          invocationEnd = noParen.end
        }
        const line = stripped.slice(0, index).split('\n').length
        const parsed = parseDependencyArguments(args, word, line, properties, options.catalog)
        for (const dep of parsed) {
          const entry: Dependency = { ...dep }
          if (options.file !== undefined) entry.file = options.file
          if (options.module !== undefined) entry.module = options.module
          out.push(entry)
        }
        index = Math.max(invocationEnd, end)
        continue
      }
    }
    index = end
  }
  return out
}

async function readGradle(root: string): Promise<{ text: string; file: string } | null> {
  for (const name of ['build.gradle', 'build.gradle.kts']) {
    const file = path.join(root, name)
    const text = await readTextFileSafe(file)
    if (text !== null) return { text, file }
  }
  return null
}

function parseGradleProperties(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#') || line.startsWith('!')) continue
    const equals = line.indexOf('=')
    const colon = line.indexOf(':')
    let separator = equals
    if (separator < 0 || (colon >= 0 && colon < separator)) separator = colon
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim()
    let value = line.slice(separator + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (key !== '') out.set(key, value)
  }
  return out
}

async function parseCatalogFile(file: string): Promise<{ catalog: VersionCatalog } | { error: string } | null> {
  const text = await readTextFileSafe(file)
  if (text === null) return null
  try {
    return { catalog: parseVersionCatalog(text) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

function dependencyCoordinate(dep: Dependency): string {
  if (dep.kind === 'project' || dep.kind === 'unresolved') return dep.symbol ?? dep.artifact
  return `${dep.group}:${dep.artifact}`
}

async function registrationIds(root: string, maxFiles: number): Promise<Array<{ id: string; file: string; line: number }>> {
  const found: Array<{ id: string; file: string; line: number }> = []
  const javaFiles: string[] = []
  await walkFiles(root, (relative) => {
    const normalized = normalizeSlashes(relative)
    if (!normalized.endsWith('.java')) return false
    if (normalized.includes('/build/') || normalized.startsWith('build/')) return false
    javaFiles.push(normalized)
    return false
  }, { maxFiles })
  for (const relative of javaFiles) {
    const text = await readTextFileSafe(path.join(root, relative))
    if (text === null) continue
    for (const call of findRegisterCalls(text)) {
      found.push({ id: call.id, file: relative, line: call.line })
    }
  }
  return found
}

export async function runDependencyCheck(args: ForwardToolArgs): Promise<ModuleReport> {
  const report = makeReport('dependency-check', args.root, '', COPYRIGHT_NOTICE)
  const moduleDirs = await discoverModuleDirs(args.root)
  const rootProperties = parseGradleProperties((await readTextFileSafe(path.join(args.root, 'gradle.properties'))) ?? '')
  const catalogErrors: Array<{ file: string; message: string }> = []
  const catalogErrorFiles = new Set<string>()
  const recordCatalogError = (relative: string, message: string): void => {
    if (catalogErrorFiles.has(relative)) return
    catalogErrorFiles.add(relative)
    catalogErrors.push({ file: relative, message })
  }

  let rootCatalog: VersionCatalog | null = null
  const rootCatalogResult = await parseCatalogFile(path.join(args.root, 'gradle', 'libs.versions.toml'))
  if (rootCatalogResult !== null) {
    if ('error' in rootCatalogResult) recordCatalogError('gradle/libs.versions.toml', rootCatalogResult.error)
    else rootCatalog = rootCatalogResult.catalog
  }

  const deps: Dependency[] = []
  const buildFiles: string[] = []
  const scannedModules = new Set<string>()
  for (const moduleDir of moduleDirs) {
    const moduleRel = normalizeSlashes(path.relative(args.root, moduleDir))
    const properties = new Map(rootProperties)
    if (moduleDir !== args.root) {
      const moduleProperties = parseGradleProperties((await readTextFileSafe(path.join(moduleDir, 'gradle.properties'))) ?? '')
      for (const [key, value] of moduleProperties) properties.set(key, value)
    }
    let moduleCatalog = rootCatalog
    if (moduleDir !== args.root) {
      const moduleCatalogFile = path.join(moduleDir, 'gradle', 'libs.versions.toml')
      const moduleCatalogResult = await parseCatalogFile(moduleCatalogFile)
      if (moduleCatalogResult !== null) {
        if ('error' in moduleCatalogResult) {
          recordCatalogError(normalizeSlashes(path.relative(args.root, moduleCatalogFile)), moduleCatalogResult.error)
        } else {
          moduleCatalog = moduleCatalogResult.catalog
        }
      }
    }
    for (const name of ['build.gradle', 'build.gradle.kts']) {
      const absolute = path.join(moduleDir, name)
      const text = await readTextFileSafe(absolute)
      if (text === null) continue
      const relativeFile = normalizeSlashes(path.relative(args.root, absolute))
      buildFiles.push(relativeFile)
      scannedModules.add(moduleRel)
      deps.push(
        ...parseDependencies(text, {
          properties,
          catalog: moduleCatalog,
          file: relativeFile,
          module: moduleRel,
        }),
      )
    }
  }
  if (buildFiles.length === 0) {
    report.findings.push({
      severity: 'error',
      code: 'NO_GRADLE',
      message: `no build.gradle / build.gradle.kts under ${args.root} or its subprojects`,
      suggestion: 'Point `root` at the Gradle project directory.',
    })
    return finishReport(report)
  }
  const primaryFile = buildFiles[0] ?? 'build.gradle'
  for (const catalogError of catalogErrors) {
    report.findings.push({
      file: catalogError.file,
      severity: 'warning',
      code: 'DEP_CATALOG_INVALID',
      message: `could not parse version catalog: ${catalogError.message}`,
      suggestion: 'Fix the TOML syntax; unresolved libs.* accessors are kept as symbols instead of being dropped.',
    })
  }

  const byCoordinate = new Map<string, Dependency[]>()
  for (const dep of deps) {
    if (dep.kind === 'project' || dep.kind === 'unresolved') continue
    const key = `${dep.group}:${dep.artifact}`
    const list = byCoordinate.get(key) ?? []
    list.push(dep)
    byCoordinate.set(key, list)
  }

  for (const [coordinate, list] of byCoordinate) {
    const versions = [...new Set(list.map((entry) => entry.version))]
    if (versions.length > 1) {
      const modules = [...new Set(list.map((entry) => entry.module ?? ''))]
      const crossModule = modules.length > 1
      report.findings.push({
        file: list[0]?.file ?? primaryFile,
        line: list[0]?.line,
        severity: crossModule ? 'warning' : 'error',
        code: 'DEP_VERSION_CONFLICT',
        message:
          `${coordinate} is declared with ${versions.length} versions (${versions.join(', ')})` +
          (crossModule ? ` across modules (${modules.map((module) => module === '' ? '.' : module).join(', ')})` : ''),
        suggestion: crossModule
          ? 'Modules may target different Minecraft versions; align versions or keep the override per loader so each classpath is deterministic.'
          : 'Keep one version, or move the override into a resolution strategy so the classpath is deterministic.',
      })
    }
    const byModule = new Map<string, Dependency[]>()
    for (const entry of list) {
      const key = entry.module ?? ''
      const group = byModule.get(key) ?? []
      group.push(entry)
      byModule.set(key, group)
    }
    for (const group of byModule.values()) {
      if (group.length <= 1) continue
      report.findings.push({
        file: group[0]?.file ?? primaryFile,
        line: group[1]?.line,
        severity: 'info',
        code: 'DEP_DUPLICATE',
        message: `${coordinate} is declared ${group.length} times (${group.map((entry) => entry.configuration).join(', ')})`,
      })
    }
  }

  let loaderMix = false
  const depsByModule = new Map<string, Dependency[]>()
  for (const dep of deps) {
    if (dep.kind === 'project' || dep.kind === 'unresolved') continue
    const key = dep.module ?? ''
    const group = depsByModule.get(key) ?? []
    group.push(dep)
    depsByModule.set(key, group)
  }
  for (const group of depsByModule.values()) {
    const loaderDeps = group.filter((dep) => /net\.neoforged|net\.minecraftforge|forge|neoforge/i.test(`${dep.group}:${dep.artifact}`))
    const hasForge = loaderDeps.some((dep) => /minecraftforge/i.test(dep.group))
    const hasNeoForge = loaderDeps.some((dep) => /neoforged/i.test(dep.group))
    if (hasForge && hasNeoForge) {
      loaderMix = true
      const representative = loaderDeps.find((dep) => /minecraftforge/i.test(dep.group)) ?? loaderDeps[0]
      report.findings.push({
        file: representative?.file ?? primaryFile,
        severity: 'error',
        code: 'DEP_LOADER_MIX',
        message:
          representative?.module !== undefined && representative.module !== ''
            ? `Forge and NeoForge artifacts are both on the classpath in module ${representative.module}`
            : 'Forge and NeoForge artifacts are both on the classpath',
        suggestion: 'Split them into per-loader source sets (mode="multiloader" scaffolds this) so each build sees one loader.',
      })
    }
  }

  const flavor = await detectFlavor(args.root)
  const gradleProps = (await readTextFileSafe(path.join(args.root, 'gradle.properties'))) ?? ''
  const mcFromProps = /^\s*(?:minecraft_version|mc_version)\s*=\s*([\w.-]+)\s*$/m.exec(gradleProps)?.[1]
  if (flavor.mcVersion !== undefined && mcFromProps !== undefined && flavor.mcVersion !== mcFromProps) {
    report.findings.push({
      file: path.join(args.root, 'gradle.properties'),
      severity: 'warning',
      code: 'DEP_MC_MISMATCH',
      message: `metadata says Minecraft ${flavor.mcVersion} while gradle.properties says ${mcFromProps}`,
    })
  }

  const metadata = await readTextFileSafe(
    path.join(args.root, 'src/main/resources/META-INF/neoforge.mods.toml'),
  ) ?? (await readTextFileSafe(path.join(args.root, 'src/main/resources/META-INF/mods.toml')))
  if (metadata !== null) {
    const range = /versionRange\s*=\s*"\[([\d.]+),/.exec(metadata)?.[1]
    if (range !== undefined && mcFromProps !== undefined && range !== mcFromProps) {
      report.findings.push({
        severity: 'warning',
        code: 'DEP_RANGE_MISMATCH',
        message: `mods.toml versionRange starts at ${range} but the project targets ${mcFromProps}`,
        suggestion: 'Align the dependency range with the Minecraft version you build against.',
      })
    }
  }

  const ids = await registrationIds(args.root, args.maxFiles ?? 20_000)
  const seen = new Map<string, { file: string; line: number }[]>()
  for (const entry of ids) {
    const list = seen.get(entry.id) ?? []
    list.push({ file: entry.file, line: entry.line })
    seen.set(entry.id, list)
  }
  for (const [id, sites] of seen) {
    if (sites.length < 2) continue
    const distinctFiles = new Set(sites.map((site) => site.file))
    if (distinctFiles.size < 2) continue
    report.findings.push({
      file: sites[1]?.file,
      line: sites[1]?.line,
      severity: 'error',
      code: 'ID_CONFLICT',
      message: `registry id "${id}" is registered from ${distinctFiles.size} files`,
      suggestion: 'Two DeferredRegisters producing the same path will throw at load; rename one id.',
    })
  }

  report.summary = `${deps.length} dependency declaration(s), ${ids.length} registration(s), ${report.errors} conflict(s)`
  if (report.errors === 0 && report.warnings === 0) {
    report.findings.push({ severity: 'info', code: 'DEP_CLEAN', message: 'no dependency, loader or id conflicts found' })
  }
  report.data = {
    dependencies: deps,
    ids: ids.length,
    duplicateIds: [...seen.entries()].filter(([, sites]) => sites.length > 1).map(([id, sites]) => ({ id, sites })),
    loaderMix,
    modules: [...scannedModules],
    buildFiles,
    catalogErrors,
    tables: [
      {
        title: 'Declared dependencies',
        headers: ['configuration', 'coordinate', 'version', 'source'],
        rows: deps
          .slice(0, 40)
          .map((dep) => [dep.configuration, dependencyCoordinate(dep), dep.version, dep.file ?? '']),
      },
    ],
  }
  report.nextSteps.push('Resolve errors first: a duplicate registry id and a version conflict both fail at load time, not at compile time.')
  return finishReport(report)
}

interface ReleaseItem {
  id: string
  ok: boolean
  detail: string
}

export async function runReleaseCheck(args: ForwardToolArgs): Promise<ModuleReport> {
  const report = makeReport('release-check', args.root, '', COPYRIGHT_NOTICE)
  const modId = args.modId ?? (await detectModId(args.root))
  const items: ReleaseItem[] = []

  const gradle = await readGradle(args.root)
  const props = (await readTextFileSafe(path.join(args.root, 'gradle.properties'))) ?? ''
  const version = /^\s*(?:mod_version|version)\s*=\s*([\w.+-]+)\s*$/m.exec(props)?.[1]

  items.push({ id: 'gradle-build', ok: gradle !== null, detail: gradle === null ? 'build.gradle missing' : normalizeSlashes(path.relative(args.root, gradle.file)) })
  items.push({
    id: 'version',
    ok: version !== undefined && !version.includes('SNAPSHOT'),
    detail: version === undefined ? 'no mod_version in gradle.properties' : `${version}${version.includes('SNAPSHOT') ? ' (snapshot)' : ''}`,
  })

  for (const [id, file] of [
    ['license', 'LICENSE'],
    ['readme', 'README.md'],
    ['changelog', 'CHANGELOG.md'],
  ] as const) {
    const present = await pathExists(path.join(args.root, file))
    items.push({ id, ok: present, detail: present ? file : `${file} missing` })
  }

  const metadataPath = path.join(args.root, 'src/main/resources/META-INF/neoforge.mods.toml')
  const metadata = await readTextFileSafe(metadataPath)
  const legacyPath = path.join(args.root, 'src/main/resources/META-INF/mods.toml')
  const legacy = metadata === null ? await readTextFileSafe(legacyPath) : null
  const metaText = metadata ?? legacy
  const hasUrl = metaText !== null && /(displayURL|issueTrackerURL)\s*=/.test(metaText)
  items.push({ id: 'mod-metadata', ok: metaText !== null, detail: metaText === null ? 'no mods.toml / neoforge.mods.toml' : metadata !== null ? 'neoforge.mods.toml' : 'mods.toml' })
  items.push({ id: 'metadata-urls', ok: hasUrl, detail: hasUrl ? 'displayURL / issueTrackerURL set' : 'add displayURL and issueTrackerURL' })

  if (modId === undefined) {
    items.push({ id: 'mod-id', ok: false, detail: 'could not derive mod id' })
  } else {
    const langDir = path.join(args.root, 'src/main/resources/assets', modId, 'lang')
    let langCount = 0
    try {
      langCount = (await readdir(langDir)).filter((name) => name.endsWith('.json')).length
    } catch {
      langCount = 0
    }
    items.push({ id: 'lang', ok: langCount > 0, detail: `${langCount} locale file(s)` })
  }

  let precheck: Awaited<ReturnType<typeof precheckPack>> | undefined
  try {
    const mcVersion = args.target.split(' ')[1] ?? '1.21.1'
    precheck = await precheckPack({ root: args.root, target: resolveTarget(args.loader, mcVersion), maxFiles: args.maxFiles })
    for (const finding of precheck.findings) {
      if (finding.severity === 'error') {
        report.findings.push({
          file: finding.file,
          line: finding.line,
          severity: 'error',
          code: `PACK_${finding.code}`,
          message: finding.message,
          suggestion: finding.suggestion,
        })
      }
    }
    items.push({ id: 'pack-precheck', ok: precheck.errors === 0, detail: `${precheck.errors} error(s), ${precheck.warnings} warning(s)` })
  } catch (error) {
    items.push({ id: 'pack-precheck', ok: false, detail: `precheck failed: ${(error as Error).message}` })
  }

  const failed = items.filter((item) => !item.ok)
  for (const item of failed) {
    report.findings.push({
      severity: 'error',
      code: 'RELEASE_ITEM_MISSING',
      message: `release check "${item.id}" failed: ${item.detail}`,
      suggestion: 'Fix it before tagging a release; the checklist below lists every item.',
    })
  }

  const checklist = [
    `# Release checklist — ${modId ?? 'mod'}`,
    '',
    `Target: ${args.target}`,
    `Version: ${version ?? 'unknown'}`,
    '',
    '| item | status | detail |',
    '| --- | --- | --- |',
    ...items.map((item) => `| ${item.id} | ${item.ok ? 'ok' : 'FAIL'} | ${item.detail.replace(/\|/g, '\\|')} |`),
    '',
    '## Manual steps',
    '',
    '- [ ] Build the jar (`./gradlew build`) and check the filename carries the version.',
    '- [ ] Install it into a clean launcher profile with only the loader + dependencies.',
    '- [ ] Start a new world, load a chunk, open the creative inventory, save and quit.',
    '- [ ] Check `latest.log` for warnings from your mod id.',
    '- [ ] Upload to the chosen platform and fill the changelog from CHANGELOG.md.',
    '',
  ].join('\n')

  let checklistPath: string | undefined
  if (args.exportPath !== undefined) {
    const outcome = await writeGenerated(args.exportPath, `${checklist}\n`, { dryRun: args.dryRun, overwrite: true })
    report.files.push(outcome)
    checklistPath = outcome.path
  }

  const okCount = items.length - failed.length
  report.summary = `${okCount}/${items.length} release item(s) ready${failed.length > 0 ? `, ${failed.length} blocking` : ''}`
  if (failed.length === 0) {
    report.findings.push({ severity: 'info', code: 'RELEASE_READY', message: 'all automated release checks passed' })
  }
  report.data = {
    modId,
    version,
    items,
    checklist,
    checklistPath,
    dryRun: args.dryRun,
    tables: [
      {
        title: 'Release items',
        headers: ['item', 'status', 'detail'],
        rows: items.map((item) => [item.id, item.ok ? 'ok' : 'FAIL', item.detail]),
      },
    ],
  }
  report.nextSteps.push('Run mode="release-check" again after fixing the failing items — the checklist regenerates with the current state.')
  return finishReport(report)
}

/** Exposed for tests: the checklist a release produces without touching disk. */
export function releaseChecklist(items: ReleaseItem[], modId: string, target: string, version?: string): string {
  return [
    `# Release checklist — ${modId}`,
    '',
    `Target: ${target}`,
    `Version: ${version ?? 'unknown'}`,
    '',
    ...items.map((item) => `- [${item.ok ? 'x' : ' '}] ${item.id} — ${item.detail}`),
    '',
  ].join('\n')
}

export type { ReleaseItem }
