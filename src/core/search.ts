/**
 * Read-side features on top of a decompiled jar:
 *  - `searchSources`: grep the decompiled tree;
 *  - `previewStructure`: class/member outline straight from the class files,
 *    which works even when the jar was only inspected and never decompiled.
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import { parseClassFile, classModifiers, describeMember, readMixinTargets, type ClassStructure } from './classfile.js'
import { DecompileError } from './errors.js'
import { remapClass, remapDescriptor, type MappingTable } from './mappings.js'
import { ZipArchive } from './zip.js'
import type { ClassStructureView, SourceSearchHit, SourceSearchReport, StructureReport } from '../types.js'

const TEXT_EXTENSIONS = new Set([
  '.java',
  '.json',
  '.json5',
  '.toml',
  '.txt',
  '.md',
  '.yml',
  '.yaml',
  '.mf',
  '.cfg',
  '.properties',
  '.accesswidener',
  '.mcmeta',
  '.lang',
  '.xml',
])

const MAX_FILE_BYTES = 2 * 1024 * 1024

export interface SearchOptions {
  /** Treat `query` as a regular expression. */
  regex?: boolean
  caseSensitive?: boolean
  /** Only look at files whose relative path contains this fragment. */
  pathFilter?: string
  maxResults?: number
  maxFiles?: number
  signal?: AbortSignal
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function collectFiles(root: string, signal?: AbortSignal, limit = 5000): Promise<string[]> {
  const files: string[] = []
  const queue: string[] = [root]

  while (queue.length > 0 && files.length < limit) {
    if (signal?.aborted === true) break
    const current = queue.shift() as string
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      const absolute = path.join(current, entry.name)
      if (entry.isDirectory()) queue.push(absolute)
      else if (entry.isFile()) files.push(absolute)
    }
  }

  return files
}

/** Search every text file under `directory` for `query`. */
export async function searchSources(directory: string, query: string, options: SearchOptions = {}): Promise<SourceSearchReport> {
  const trimmed = query.trim()
  if (trimmed === '') {
    throw new DecompileError('E_BAD_ARGUMENT', 'query must not be empty.', { hint: 'Pass the text or pattern you want to find in the decompiled sources.' })
  }

  const root = path.resolve(directory)
  const info = await stat(root).catch(() => undefined)
  if (info === undefined || !info.isDirectory()) {
    throw new DecompileError('E_BAD_ARGUMENT', `Search directory does not exist: ${root}`, {
      hint: 'Run mode="decompile" first, then search its output directory (or pass outputDir explicitly).',
    })
  }

  const flags = options.caseSensitive === true ? '' : 'i'
  const pattern = options.regex === true ? new RegExp(trimmed, flags) : new RegExp(escapeRegExp(trimmed), flags)

  const maxResults = Math.min(Math.max(options.maxResults ?? 100, 1), 1000)
  const maxFiles = Math.min(Math.max(options.maxFiles ?? 3000, 1), 20000)
  const files = await collectFiles(root, options.signal, maxFiles)

  const hits: SourceSearchHit[] = []
  let filesScanned = 0
  let matches = 0
  let truncated = false

  for (const absolute of files) {
    if (options.signal?.aborted === true) break
    const extension = path.extname(absolute).toLowerCase()
    if (!TEXT_EXTENSIONS.has(extension)) continue

    const relative = path.relative(root, absolute).split(path.sep).join('/')
    if (options.pathFilter !== undefined && options.pathFilter !== '' && !relative.toLowerCase().includes(options.pathFilter.toLowerCase())) continue

    const fileInfo = await stat(absolute).catch(() => undefined)
    if (fileInfo === undefined || fileInfo.size > MAX_FILE_BYTES) continue

    const text = await readFile(absolute, 'utf8').catch(() => '')
    if (text === '') continue
    filesScanned += 1

    const lines = text.split(/\r?\n/)
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      if (!pattern.test(line)) continue
      matches += 1
      if (hits.length >= maxResults) {
        truncated = true
        continue
      }
      hits.push({ file: relative, line: index + 1, text: line.length > 400 ? `${line.slice(0, 400)}…` : line })
    }

    if (truncated && hits.length >= maxResults) {
      // Keep scanning cheap once the output budget is exhausted.
      break
    }
  }

  return {
    query: trimmed,
    regex: options.regex === true,
    caseSensitive: options.caseSensitive === true,
    directory: root,
    filesScanned,
    matches,
    truncated: truncated || matches > hits.length,
    hits,
  }
}

/* -------------------------------------------------------------------------- */
/* structure preview                                                          */
/* -------------------------------------------------------------------------- */

export interface StructureOptions {
  /** Match against the dot-form class name (case-insensitive substring). */
  className?: string
  /** Maximum number of classes to render. */
  limit?: number
  /** Maximum members rendered per class. */
  memberLimit?: number
  mapping?: MappingTable
  signal?: AbortSignal
}

function displayName(structure: ClassStructure, mapping?: MappingTable): string {
  const remapped = remapClass(mapping, structure.name)
  return remapped ?? structure.name
}

function toView(structure: ClassStructure, memberLimit: number, mapping?: MappingTable): ClassStructureView {
  const modifiers = classModifiers(structure.access)
  const kind = modifiers.find((entry) => entry === 'class' || entry === 'interface' || entry === 'enum' || entry === '@interface') ?? 'class'
  const fields = structure.fields
    .filter((field) => (field.access & 0x1000) === 0) // skip synthetic
    .slice(0, memberLimit)
    .map((field) => describeMember({ ...field, descriptor: remapDescriptor(mapping, field.descriptor) }, 'field'))
  const methods = structure.methods
    .filter((method) => (method.access & 0x1000) === 0) // skip synthetic/bridge
    .slice(0, memberLimit)
    .map((method) => describeMember({ ...method, descriptor: remapDescriptor(mapping, method.descriptor) }, 'method'))

  return {
    name: displayName(structure, mapping),
    kind,
    modifiers: modifiers.filter((entry) => entry !== kind),
    superName: remapClass(mapping, structure.superName ?? '') ?? structure.superName,
    interfaces: structure.interfaces.map((entry) => remapClass(mapping, entry) ?? entry),
    mixinTargets: readMixinTargets(structure).map((entry) => remapClass(mapping, entry) ?? entry),
    annotations: structure.annotations.map((annotation) => annotation.type).slice(0, 8),
    fields,
    methods,
    totalFields: structure.fields.length,
    totalMethods: structure.methods.length,
    majorVersion: structure.majorVersion,
  }
}

/** Render class outlines from the jar's own class files. */
export async function previewStructure(jarPath: string, options: StructureOptions = {}): Promise<StructureReport> {
  const archive = await ZipArchive.open(jarPath)
  const warnings: string[] = []
  const limit = Math.min(Math.max(options.limit ?? 25, 1), 200)
  const memberLimit = Math.min(Math.max(options.memberLimit ?? 40, 1), 400)
  const filter = options.className?.trim().toLowerCase()

  try {
    const entryNames = archive.entries
      .map((entry) => entry.name)
      .filter((name) => name.toLowerCase().endsWith('.class'))
      .filter((name) => !name.startsWith('META-INF/'))
      .filter((name) => !/(^|\/)module-info\.class$/i.test(name))
      .filter((name) => !/(^|\/)package-info\.class$/i.test(name))
      .sort()

    const classes: ClassStructureView[] = []
    let matched = 0
    let unreadable = 0

    for (const name of entryNames) {
      if (options.signal?.aborted === true) break
      const internal = name.replace(/\.class$/i, '')
      const dotted = internal.replace(/\//g, '.')

      if (filter !== undefined && filter !== '' && !dotted.toLowerCase().includes(filter)) continue

      const buffer = await archive.read(name).catch(() => undefined)
      if (buffer === undefined) {
        unreadable += 1
        continue
      }

      let structure: ClassStructure
      try {
        structure = parseClassFile(buffer)
      } catch (error) {
        unreadable += 1
        if (warnings.length < 5) warnings.push(`Skipped ${name}: ${(error as Error).message}`)
        continue
      }

      matched += 1
      if (classes.length < limit) classes.push(toView(structure, memberLimit, options.mapping))
    }

    if (unreadable > 0 && warnings.length < 5) warnings.push(`${unreadable} class file(s) could not be parsed.`)
    if (matched > classes.length) warnings.push(`Showing ${classes.length} of ${matched} matching classes; raise limit to see more.`)

    return { className: options.className, matched, classes, truncated: matched > classes.length, warnings }
  } finally {
    await archive.close()
  }
}
