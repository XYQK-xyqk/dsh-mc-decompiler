/**
 * Split / merge tooling for mod source trees.
 *
 * The useful part is conflict detection: two trees that both register
 * `examplemod:ruby_block` will crash at load time, and silently merging
 * duplicate class files is the classic way to lose work.
 */

import path from 'node:path'

import { findRegisterCalls, isDirectory, javaClassName, parseJava, readTextFile, walkFiles, writeTextFile } from './javasource.js'
import { parseLoaderToml } from './toml.js'
import type { Finding, WrittenFile } from './types.js'

export interface ProjectScan {
  root: string
  classes: Array<{ relative: string; className: string; packageName: string }>
  packages: string[]
  registrations: Array<{ id: string; file: string; line: number; kind: string; context: string }>
  modIds: string[]
}

/** Read the mod id(s) declared by the loader metadata files. */
async function readModIds(root: string): Promise<string[]> {
  const ids: string[] = []
  const add = (id: string): void => {
    if (!ids.includes(id)) ids.push(id)
  }
  for (const candidate of ['src/main/resources/META-INF/mods.toml', 'src/main/resources/META-INF/neoforge.mods.toml']) {
    const text = await readTextFile(path.join(root, candidate))
    if (text === undefined) continue
    // Only the [[mods]] table declares this project; `[[dependencies.x]]` blocks also
    // carry modId (minecraft, forge, neoforge) and must not be mistaken for it.
    for (const mod of parseLoaderToml(text).mods) {
      if (mod.modId !== undefined && mod.modId !== '') add(mod.modId)
    }
  }
  const fabric = await readTextFile(path.join(root, 'src/main/resources/fabric.mod.json'))
  if (fabric !== undefined) {
    const match = /"id"\s*:\s*"([^"]+)"/.exec(fabric)
    if (match?.[1] !== undefined) add(match[1])
  }
  return ids
}

function registryKindFor(file: string, context: string, receiver?: string): string {
  // The receiver (`BLOCKS.` / `ITEMS.`) is authoritative: a block item line mentions
  // both words, and guessing from the text would classify it as a block.
  if (receiver !== undefined) {
    if (/^block_?entity/i.test(receiver)) return 'block_entity_type'
    if (/^blocks?$/i.test(receiver)) return 'block'
    if (/^items?$/i.test(receiver)) return 'item'
    if (/^entities?$/i.test(receiver)) return 'entity_type'
    if (/^sounds?$/i.test(receiver)) return 'sound_event'
    if (/^menus?$/i.test(receiver)) return 'menu'
  }
  const lower = `${file} ${context}`.toLowerCase()
  if (lower.includes('blockentity') || lower.includes('block_entity')) return 'block_entity_type'
  if (lower.includes('entity')) return 'entity_type'
  if (lower.includes('block')) return 'block'
  if (lower.includes('item')) return 'item'
  if (lower.includes('sound')) return 'sound_event'
  if (lower.includes('menu')) return 'menu'
  if (lower.includes('recipe')) return 'recipe_serializer'
  return 'other'
}

/** Scan a source root for classes, packages, register() ids and mod ids. */
export async function scanProject(root: string, options: { maxFiles?: number; signal?: AbortSignal } = {}): Promise<ProjectScan> {
  const files = await walkFiles(root, (relative) => relative.endsWith('.java'), options)
  const classes: ProjectScan['classes'] = []
  const packages = new Set<string>()
  const registrations: ProjectScan['registrations'] = []

  for (const relative of files) {
    const text = await readTextFile(path.join(root, relative))
    if (text === undefined) continue
    const parsed = parseJava(relative, text)
    classes.push({ relative, className: javaClassName(relative), packageName: parsed.packageName })
    if (parsed.packageName !== '') packages.add(parsed.packageName)
    for (const call of findRegisterCalls(text)) {
      registrations.push({
        id: call.id,
        file: relative,
        line: call.line,
        kind: registryKindFor(relative, call.context, call.receiver),
        context: call.context,
      })
    }
  }

  return {
    root,
    classes,
    packages: [...packages].sort(),
    registrations,
    modIds: await readModIds(root),
  }
}

export interface ConflictReport {
  findings: Finding[]
  duplicateClasses: string[]
  packageOverlaps: string[]
  registryConflicts: Array<{ id: string; kind: string; sites: Array<{ file: string; line: number }> }>
  modIdConflicts: string[]
}

/** Compare two scans and list everything that would clash after a merge. */
export function detectConflicts(left: ProjectScan, right: ProjectScan): ConflictReport {
  const leftClasses = new Map(left.classes.map((entry) => [entry.className, entry]))
  const rightClasses = new Map(right.classes.map((entry) => [entry.className, entry]))
  const duplicateClasses = [...leftClasses.keys()].filter((name) => rightClasses.has(name)).sort()

  const rightPackages = new Set(right.packages)
  const packageOverlaps = left.packages.filter((name) => rightPackages.has(name)).sort()

  const registrations = new Map<string, Array<{ file: string; line: number; kind: string }>>()
  for (const scan of [left, right]) {
    for (const registration of scan.registrations) {
      const key = `${registration.kind}:${registration.id}`
      const bucket = registrations.get(key) ?? []
      bucket.push({ file: registration.file, line: registration.line, kind: registration.kind })
      registrations.set(key, bucket)
    }
  }
  const registryConflicts = [...registrations.entries()]
    .filter(([, sites]) => new Set(sites.map((site) => site.file)).size > 1 || sites.length > 1)
    .map(([key, sites]) => ({
      id: key.slice(key.indexOf(':') + 1),
      kind: key.slice(0, key.indexOf(':')),
      sites: sites.map((site) => ({ file: site.file, line: site.line })),
    }))
    .sort((a, b) => a.id.localeCompare(b.id))

  const modIdConflicts = left.modIds.filter((id) => right.modIds.includes(id))

  const findings: Finding[] = []
  for (const name of duplicateClasses) {
    findings.push({
      file: leftClasses.get(name)?.relative,
      severity: 'error',
      code: 'DUPLICATE_CLASS',
      message: `Class ${name} exists in both trees`,
      suggestion: 'Rename one side or move the shared class into a common module.',
    })
  }
  for (const registration of registryConflicts) {
    findings.push({
      file: registration.sites[0]?.file,
      line: registration.sites[0]?.line,
      severity: 'error',
      code: 'REGISTRY_ID_CONFLICT',
      message: `Registry id "${registration.id}" (${registration.kind}) is registered ${registration.sites.length} time(s)`,
      suggestion: 'Renaming the id changes the world data; keep it only if both sides are the same mod.',
    })
  }
  for (const id of modIdConflicts) {
    findings.push({
      severity: 'error',
      code: 'MOD_ID_CONFLICT',
      message: `Both projects declare modId "${id}"`,
      suggestion: 'Change one modId (and its resource namespace) before merging.',
    })
  }
  for (const name of packageOverlaps) {
    findings.push({
      severity: 'warning',
      code: 'PACKAGE_OVERLAP',
      message: `Package ${name} exists in both trees`,
      suggestion: 'Merge carefully: same-package classes may reference each other invisibly.',
    })
  }

  return { findings, duplicateClasses, packageOverlaps, registryConflicts, modIdConflicts }
}

export interface SplitResult {
  outputDir: string
  written: WrittenFile[]
  findings: Finding[]
  packages: string[]
  warnings: string[]
}

/**
 * Copy the classes of selected packages into a fresh tree.
 *
 * `packages` are dot-separated package names; a class is included when its
 * package equals an entry or starts with `entry.`.
 */
export async function splitProject(options: {
  root: string
  packages: string[]
  outputDir: string
  dryRun?: boolean
  overwrite?: boolean
}): Promise<SplitResult> {
  const scan = await scanProject(options.root)
  const selected = new Set<string>()
  for (const pkg of options.packages) {
    const normalized = pkg.replace(/\//g, '.').replace(/\.$/, '')
    for (const entry of scan.classes) {
      if (entry.packageName === normalized || entry.packageName.startsWith(`${normalized}.`)) selected.add(entry.relative)
    }
  }
  const written: WrittenFile[] = []
  const findings: Finding[] = []
  for (const relative of [...selected].sort()) {
    const text = await readTextFile(path.join(options.root, relative))
    if (text === undefined) continue
    if (options.dryRun === true) {
      written.push({ path: path.join(options.outputDir, relative), bytes: Buffer.byteLength(text), action: 'skipped' })
      continue
    }
    const outcome = await writeTextFile(path.join(options.outputDir, relative), text, { overwrite: options.overwrite === true })
    written.push({ path: relative, bytes: outcome.bytes, action: outcome.action })
  }
  if (selected.size === 0) {
    findings.push({
      severity: 'error',
      code: 'SPLIT_EMPTY',
      message: `No classes matched package(s): ${options.packages.join(', ')}`,
      suggestion: 'Pass one of the packages listed in the report (dot separated, no trailing .*).',
    })
  }
  return {
    outputDir: options.outputDir,
    written,
    findings,
    packages: [...new Set([...selected].map((relative) => javaClassName(relative).split('.').slice(0, -1).join('.')))].sort(),
    warnings: ['Dependencies of the moved classes are not copied; compile the split tree and add the missing imports.'],
  }
}

export interface MergeResult {
  conflicts: ConflictReport
  written: WrittenFile[]
  warnings: string[]
}

/** Copy every `.java` file of `sources` into `root`, refusing to overwrite silently. */
export async function mergeProjects(options: {
  root: string
  sources: string[]
  dryRun?: boolean
  overwrite?: boolean
}): Promise<MergeResult> {
  const base = await scanProject(options.root)
  const written: WrittenFile[] = []
  const allFindings: Finding[] = []
  const warnings: string[] = []

  for (const source of options.sources) {
    if (!(await isDirectory(source))) {
      warnings.push(`Skipped ${source}: not a directory.`)
      continue
    }
    const other = await scanProject(source)
    allFindings.push(...detectConflicts(base, other).findings)
    const files = await walkFiles(source, (relative) => relative.endsWith('.java'))
    for (const relative of files) {
      const text = await readTextFile(path.join(source, relative))
      if (text === undefined) continue
      if (options.dryRun === true) {
        written.push({ path: relative, bytes: Buffer.byteLength(text), action: 'skipped' })
        continue
      }
      const outcome = await writeTextFile(path.join(options.root, relative), text, { overwrite: options.overwrite === true })
      written.push({ path: relative, bytes: outcome.bytes, action: outcome.action })
    }
  }

  return {
    conflicts: {
      findings: allFindings,
      duplicateClasses: [],
      packageOverlaps: [],
      registryConflicts: [],
      modIdConflicts: [],
    },
    written,
    warnings,
  }
}
