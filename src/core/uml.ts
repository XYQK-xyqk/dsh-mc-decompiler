/**
 * Type-hierarchy export (PlantUML + Markdown).
 *
 * Reads every class file in a jar, keeps `extends` / `implements` edges and
 * renders them as a PlantUML class diagram and a Markdown outline. Generic
 * signatures are intentionally ignored: the diagram is for orientation, not for
 * re-generating source.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { parseClassFile, classModifiers, type ClassStructure } from './classfile.js'
import { ZipArchive } from './zip.js'
import { DecompileError } from './errors.js'

export type UmlNodeKind = 'class' | 'interface' | 'enum' | 'annotation'

export interface UmlTypeView {
  name: string
  kind: UmlNodeKind
  modifiers: string[]
  superName?: string
  interfaces: string[]
  fieldCount: number
  methodCount: number
}

export interface UmlReport {
  classes: number
  relations: number
  packages: number
  plantUmlPath?: string
  markdownPath?: string
  /** First N classes, for the tool report. */
  types: UmlTypeView[]
  warnings: string[]
}

export interface CollectTypesOptions {
  maxClasses?: number
  maxClassBytes?: number
  signal?: AbortSignal
}

function nodeKind(structure: ClassStructure): UmlNodeKind {
  if (structure.modifiers.includes('@interface')) return 'annotation'
  if (structure.modifiers.includes('interface')) return 'interface'
  if (structure.modifiers.includes('enum')) return 'enum'
  return 'class'
}

function simpleName(internalName: string): string {
  return internalName.replace(/\//g, '.')
}

/** Parse class structures out of an already-open archive. */
export async function collectTypes(archive: ZipArchive, options: CollectTypesOptions = {}): Promise<ClassStructure[]> {
  const maxClasses = options.maxClasses ?? 4000
  const maxClassBytes = options.maxClassBytes ?? 4 * 1024 * 1024
  const entries = archive
    .filter((entry) => /\.class$/i.test(entry.name))
    .filter((entry) => !/^META-INF\//i.test(entry.name))
    .filter((entry) => !/\/(?:module-info|package-info)\.class$/i.test(entry.name))
    .slice(0, maxClasses)

  const structures: ClassStructure[] = []
  for (const entry of entries) {
    options.signal?.throwIfAborted()
    const buffer = await archive.read(entry)
    if (buffer.length > maxClassBytes) continue
    try {
      structures.push(parseClassFile(buffer))
    } catch {
      // A class that cannot be parsed is reported elsewhere (preflight / integrity).
    }
  }
  return structures
}

function familyNames(structure: ClassStructure): { name: string; superName?: string; interfaces: string[] } {
  return {
    name: simpleName(structure.name),
    superName: structure.superName === undefined ? undefined : simpleName(structure.superName),
    interfaces: structure.interfaces.map(simpleName),
  }
}

/** Render a PlantUML class diagram (no layout server needed to read it). */
export function renderPlantUml(structures: ClassStructure[], title: string): string {
  const lines: string[] = [
    `@startuml ${title}`,
    'skinparam classAttributeIconSize 0',
    'hide empty members',
    'set namespaceSeparator .',
    '',
  ]
  const byPackage = new Map<string, ClassStructure[]>()
  for (const structure of structures) {
    const name = simpleName(structure.name)
    const pkg = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : ''
    const bucket = byPackage.get(pkg) ?? []
    bucket.push(structure)
    byPackage.set(pkg, bucket)
  }
  for (const pkg of [...byPackage.keys()].sort()) {
    const bucket = byPackage.get(pkg) ?? []
    if (pkg !== '') lines.push(`package ${pkg} {`)
    for (const structure of bucket) {
      const name = simpleName(structure.name)
      const local = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name
      const kind = nodeKind(structure)
      const keyword = kind === 'class' ? 'class' : kind === 'interface' ? 'interface' : kind === 'enum' ? 'enum' : 'annotation'
      const stereotype = structure.modifiers.includes('final') ? ' <<final>>' : ''
      lines.push(`  ${keyword} ${local}${stereotype} {`)
      for (const field of structure.fields.slice(0, 6)) {
        lines.push(`    ${field.name}`)
      }
      for (const method of structure.methods.slice(0, 8)) {
        lines.push(`    ${method.name}()`)
      }
      lines.push('  }')
    }
    if (pkg !== '') lines.push('}')
  }
  lines.push('')
  for (const structure of structures) {
    const { name, superName, interfaces } = familyNames(structure)
    if (superName !== undefined && superName !== 'java.lang.Object') lines.push(`${superName} <|-- ${name}`)
    for (const iface of interfaces) lines.push(`${iface} <|.. ${name}`)
  }
  lines.push('@enduml', '')
  return lines.join('\n')
}

/** Render a Markdown outline grouped by package. */
export function renderMarkdown(structures: ClassStructure[], title: string): string {
  const lines: string[] = [`# ${title}`, '', `Types: ${structures.length}`, '']
  const byPackage = new Map<string, ClassStructure[]>()
  for (const structure of structures) {
    const name = simpleName(structure.name)
    const pkg = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : '(default)'
    const bucket = byPackage.get(pkg) ?? []
    bucket.push(structure)
    byPackage.set(pkg, bucket)
  }
  for (const pkg of [...byPackage.keys()].sort()) {
    lines.push(`## ${pkg}`, '')
    for (const structure of byPackage.get(pkg) ?? []) {
      const { name, superName, interfaces } = familyNames(structure)
      const kind = nodeKind(structure)
      const flags = structure.modifiers.filter((modifier) => modifier === 'final' || modifier === 'abstract').join(' ')
      const inheritance = [superName !== undefined && superName !== 'java.lang.Object' ? `extends ${superName}` : '', interfaces.length > 0 ? `implements ${interfaces.join(', ')}` : '']
        .filter(Boolean)
        .join(' ')
      lines.push(`- **${kind}** \`${name}\`${flags === '' ? '' : ` (${flags})`}${inheritance === '' ? '' : ` — ${inheritance}`}`)
      lines.push(`  - fields: ${structure.fields.length}, methods: ${structure.methods.length}`)
      for (const method of structure.methods.slice(0, 5)) lines.push(`    - \`${method.name}\``)
    }
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}

export interface ExportUmlOptions {
  outputDir: string
  format?: 'plantuml' | 'markdown' | 'both'
  title?: string
  maxClasses?: number
  signal?: AbortSignal
}

/**
 * Keep a title usable as one file name. `title` can come from untrusted jar
 * metadata (fabric.mod.json `name`); path separators or `..` must never let it
 * steer the output outside `outputDir`.
 */
function sanitizeFileName(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_.-]/g, '_')
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'uml' : cleaned
}

/** Read the jar, build both renderings and write the requested ones. */
export async function exportUml(jarPath: string, options: ExportUmlOptions): Promise<UmlReport> {
  const archive = await ZipArchive.open(jarPath)
  let structures: ClassStructure[]
  try {
    structures = await collectTypes(archive, { maxClasses: options.maxClasses, signal: options.signal })
  } finally {
    await archive.close()
  }
  if (structures.length === 0) {
    throw new DecompileError('E_JAR_INVALID', 'No parseable class entries were found; nothing to export as a UML diagram.')
  }

  const warnings: string[] = []
  const format = options.format ?? 'both'
  const title = options.title ?? path.basename(jarPath, '.jar')
  const fileName = sanitizeFileName(title)
  await mkdir(options.outputDir, { recursive: true })
  const report: UmlReport = {
    classes: structures.length,
    relations: structures.reduce((sum, structure) => sum + (structure.superName === undefined ? 0 : 1) + structure.interfaces.length, 0),
    packages: new Set(structures.map((structure) => {
      const name = simpleName(structure.name)
      return name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : ''
    })).size,
    types: structures.slice(0, 200).map((structure) => ({
      name: simpleName(structure.name),
      kind: nodeKind(structure),
      modifiers: classModifiers(structure.access),
      superName: structure.superName === undefined ? undefined : simpleName(structure.superName),
      interfaces: structure.interfaces.map(simpleName),
      fieldCount: structure.fields.length,
      methodCount: structure.methods.length,
    })),
    warnings,
  }

  if (format === 'plantuml' || format === 'both') {
    report.plantUmlPath = path.join(options.outputDir, `${fileName}.puml`)
    await writeFile(report.plantUmlPath, renderPlantUml(structures, title), 'utf8')
  }
  if (format === 'markdown' || format === 'both') {
    report.markdownPath = path.join(options.outputDir, `${fileName}.md`)
    await writeFile(report.markdownPath, renderMarkdown(structures, title), 'utf8')
  }
  if (structures.length >= (options.maxClasses ?? 4000)) {
    warnings.push(`Only the first ${options.maxClasses ?? 4000} classes were read; the diagram is partial.`)
  }
  return report
}

/** One-line summary for reports. */
export function describeUml(report: UmlReport): string {
  const parts = [`${report.classes} types`, `${report.relations} inheritance edges`, `${report.packages} package(s)`]
  if (report.plantUmlPath !== undefined) parts.push('PlantUML written')
  if (report.markdownPath !== undefined) parts.push('Markdown written')
  return parts.join(', ')
}
