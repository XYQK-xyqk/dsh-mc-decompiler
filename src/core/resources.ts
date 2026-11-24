/**
 * Resource extraction.
 *
 * Mods ship more than code: `assets/<modid>/lang/en_us.json`, block/item models,
 * textures, shaders, sounds and datapack structures. `mode: "resources"` copies
 * those out without touching the decompiler, which is what you want when only
 * the assets matter (licence review, translation work, texture comparison).
 *
 * Extraction is confined to `outputDir` via `safeJoin`, so a malicious central
 * directory (`../../.ssh/authorized_keys`) cannot escape.
 */

import path from 'node:path'
import { writeFile } from 'node:fs/promises'

import { DecompileError } from './errors.js'
import type { ResourceEntry, ResourceReport } from '../types.js'
import { ZipArchive } from './zip.js'
import { ensureDir, safeJoin } from '../util/fsx.js'

export type ResourceKind = 'json' | 'lang' | 'model' | 'texture' | 'shader' | 'sound' | 'structure' | 'text' | 'other'

export const RESOURCE_KINDS: readonly ResourceKind[] = ['json', 'lang', 'model', 'texture', 'shader', 'sound', 'structure', 'text', 'other']

/** Classify an entry by its path; `.class` and signature entries are excluded. */
export function classifyResource(name: string): ResourceKind | undefined {
  const lower = name.toLowerCase()
  if (lower.endsWith('.class')) return undefined
  if (lower.startsWith('meta-inf/') && /\.(sf|rsa|dsa)$/.test(lower)) return undefined
  if (lower.endsWith('/')) return undefined
  if (lower.endsWith('.lang')) return 'lang'
  if (/\.(vsh|fsh|glsl|vert|frag|comp)$/.test(lower) || lower.includes('/shaders/')) return 'shader'
  if (/\.(ogg|wav|mp3|flac)$/.test(lower)) return 'sound'
  if (/\.(nbt|snbt)$/.test(lower)) return 'structure'
  if (/\.(png|jpg|jpeg|tga|mcmeta)$/.test(lower)) return 'texture'
  if (lower.includes('/models/') && lower.endsWith('.json')) return 'model'
  if (lower.endsWith('.json')) return 'json'
  if (/\.(txt|md|cfg|conf|properties|toml|yml|yaml|accesswidener|csv)$/.test(lower)) return 'text'
  return 'other'
}

export interface ExtractResourcesOptions {
  outputDir: string
  /** Only these kinds; empty/undefined means all. */
  types?: ResourceKind[]
  /** List matching entries without writing files. */
  listOnly?: boolean
  overwrite?: boolean
  /** Reuse an already-open archive. */
  archive?: ZipArchive
  /** Cap on bytes written per entry (default 32 MiB). */
  maxEntryBytes?: number
  /** Cap on listed entries in the report (default 400). */
  maxListed?: number
  signal?: AbortSignal
}

const MAX_ENTRY_BYTES = 32 * 1024 * 1024

export async function extractResources(jarPath: string, options: ExtractResourcesOptions): Promise<ResourceReport> {
  const archive = options.archive ?? (await ZipArchive.open(jarPath, { maxEntryBytes: options.maxEntryBytes ?? MAX_ENTRY_BYTES }))
  const ownsArchive = options.archive === undefined
  const wanted = new Set<ResourceKind>(options.types !== undefined && options.types.length > 0 ? options.types : RESOURCE_KINDS)
  const maxListed = Math.max(1, options.maxListed ?? 400)

  try {
    const matched: ResourceEntry[] = []
    for (const entry of archive.entries) {
      if (entry.isDirectory) continue
      const kind = classifyResource(entry.name)
      if (kind === undefined || !wanted.has(kind)) continue
      matched.push({ path: entry.name, sizeBytes: entry.uncompressedSize, kind })
    }

    let written = 0
    let totalBytes = 0
    const types: Record<string, number> = {}
    for (const entry of matched) {
      types[entry.kind] = (types[entry.kind] ?? 0) + 1
      if (options.listOnly === true) continue
      options.signal?.throwIfAborted()
      const target = safeJoin(options.outputDir, entry.path)
      if (target === undefined) {
        throw new DecompileError('E_JAR_INVALID', `Refusing to extract unsafe entry path: ${entry.path}`, {
          hint: 'The jar contains absolute or parent-relative entry names; inspect it before extracting.',
        })
      }
      const buffer = await archive.read(entry.path)
      if (buffer.length > (options.maxEntryBytes ?? MAX_ENTRY_BYTES)) continue
      await ensureDir(path.dirname(target))
      await writeFile(target, buffer)
      written += 1
      totalBytes += buffer.length
    }

    return {
      outputDir: options.listOnly === true ? '' : path.resolve(options.outputDir),
      totalEntries: archive.entries.length,
      matched: matched.length,
      written,
      totalBytes,
      types,
      entries: matched.slice(0, maxListed),
      truncated: matched.length > maxListed,
    }
  } finally {
    if (ownsArchive) await archive.close()
  }
}

/** Human summary for the report. */
export function describeResources(report: ResourceReport): string {
  const kinds = Object.entries(report.types)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([kind, count]) => `${kind} ${count}`)
    .join(', ')
  return `${report.written}/${report.matched} file(s), ${kinds}`
}
