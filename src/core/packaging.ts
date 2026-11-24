/**
 * Layered export: sources/ + resources/ + meta/ inside one zip.
 *
 * The layout is stable so an archive can be diffed between runs:
 *   sources/...   .java files from a decompiled tree
 *   resources/... non-class jar entries (assets, lang, models, configs)
 *   meta/...      loader metadata files plus a generated metadata.md
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import { ZipArchive } from './zip.js'
import { writeZip, type ZipInput } from './zipper.js'
import { DecompileError } from './errors.js'
import { buildMetadataView, renderMetadataMarkdown } from './metadata-view.js'
import { detectLoader, readModMetadata } from './loader.js'

export interface PackageReport {
  zipPath: string
  entries: number
  bytes: number
  sources: number
  resources: number
  meta: number
  warnings: string[]
}

export interface PackageModOptions {
  jarPath: string
  /** Decompiled source tree; when absent the package only carries resources/meta. */
  sourcesDir?: string
  outputPath: string
  includeResources?: boolean
  maxFileBytes?: number
  maxFiles?: number
  signal?: AbortSignal
}

async function walkFiles(root: string, filter: (name: string) => boolean, limit: number): Promise<string[]> {
  const out: string[] = []
  const queue = [root]
  while (queue.length > 0 && out.length < limit) {
    const dir = queue.shift() as string
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (out.length >= limit) break
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) queue.push(full)
      else if (entry.isFile() && filter(entry.name)) out.push(full)
    }
  }
  return out
}

/** Build the layered archive and return its accounting. */
export async function packageMod(options: PackageModOptions): Promise<PackageReport> {
  const warnings: string[] = []
  const maxFiles = options.maxFiles ?? 20000
  const maxFileBytes = options.maxFileBytes ?? 8 * 1024 * 1024
  const inputs: ZipInput[] = []
  let sources = 0
  let resources = 0
  let meta = 0

  if (options.sourcesDir !== undefined) {
    try {
      const info = await stat(options.sourcesDir)
      if (!info.isDirectory()) throw new DecompileError('E_BAD_ARGUMENT', `sourcesDir is not a directory: ${options.sourcesDir}`)
      const files = await walkFiles(options.sourcesDir, (name) => name.toLowerCase().endsWith('.java'), maxFiles)
      for (const file of files) {
        options.signal?.throwIfAborted()
        const infoFile = await stat(file)
        if (infoFile.size > maxFileBytes) {
          warnings.push(`skipped oversized source ${path.relative(options.sourcesDir, file)} (${infoFile.size} bytes)`)
          continue
        }
        const relative = path.relative(options.sourcesDir, file).replace(/\\/g, '/')
        inputs.push({ name: `sources/${relative}`, data: await readFile(file) })
        sources += 1
      }
    } catch (error) {
      if (error instanceof DecompileError) throw error
      throw new DecompileError('E_BAD_ARGUMENT', `Cannot read sourcesDir ${options.sourcesDir}: ${(error as Error).message}`, { cause: error })
    }
  }

  const archive = await ZipArchive.open(options.jarPath)
  try {
    const detection = await detectLoader(archive)
    const metadata = await readModMetadata(archive, detection.type)
    if (options.includeResources !== false) {
      const entries = archive.filter((entry) => !entry.isDirectory && !/\.class$/i.test(entry.name) && !/^META-INF\/[^/]+\.(?:SF|RSA|DSA)$/i.test(entry.name))
      for (const entry of entries.slice(0, maxFiles)) {
        options.signal?.throwIfAborted()
        if (entry.uncompressedSize > maxFileBytes) {
          warnings.push(`skipped oversized resource ${entry.name} (${entry.uncompressedSize} bytes)`)
          continue
        }
        inputs.push({ name: `resources/${entry.name}`, data: await archive.read(entry) })
        resources += 1
      }
    }

    const metadataFiles = ['fabric.mod.json', 'quilt.mod.json', 'META-INF/mods.toml', 'META-INF/neoforge.mods.toml', 'mcmod.info', 'META-INF/MANIFEST.MF']
    for (const name of metadataFiles) {
      if (!archive.has(name)) continue
      const text = await archive.readText(name)
      if (text === undefined) continue
      inputs.push({ name: `meta/${name.replace(/^META-INF\//, '')}`, data: text })
      meta += 1
    }

    if (metadata !== undefined) {
      const view = await buildMetadataView(archive, metadata, metadata.loader)
      const markdown = renderMetadataMarkdown(view, metadata.name ?? metadata.modId ?? path.basename(options.jarPath))
      inputs.push({ name: 'meta/metadata.md', data: markdown })
      meta += 1
    } else {
      warnings.push('no loader metadata was found; meta/ only contains raw files')
    }
  } finally {
    await archive.close()
  }

  if (inputs.length === 0) {
    throw new DecompileError('E_BAD_ARGUMENT', 'Nothing to package: no sources, no resources and no metadata were found.')
  }

  const written = await writeZip(options.outputPath, inputs)
  return {
    zipPath: options.outputPath,
    entries: written.entries,
    bytes: written.bytes,
    sources,
    resources,
    meta,
    warnings,
  }
}
