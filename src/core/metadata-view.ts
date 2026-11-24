/**
 * Human-readable view of mod metadata files.
 *
 * `readModMetadata` already normalises the four loader formats; this module adds
 * what a person needs when inspecting a jar: which metadata files exist, their
 * size and format, the normalised field table, the raw text (truncated) and a
 * Markdown file that can be opened next to the decompiled sources.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { FABRIC_MOD_JSON, FORGE_LEGACY_INFO, FORGE_MODS_TOML, NEOFORGE_MODS_TOML, QUILT_MOD_JSON, readModMetadata } from './loader.js'
import { isTable, parseJsonLoose } from '../util/text.js'
import type { ModLoader, ModMetadata } from '../types.js'
import type { ZipArchive } from './zip.js'

export interface MetadataFileView {
  path: string
  format: 'json' | 'toml' | 'legacy-json' | 'unknown'
  sizeBytes: number
}

export interface MetadataView {
  loader: ModLoader
  files: MetadataFileView[]
  /** Normalised fields in display order. */
  fields: Array<{ key: string; value: string }>
  entrypoints: Array<{ name: string; targets: string[] }>
  dependencies: Array<{ id: string; range: string }>
  mixinConfigs: string[]
  accessWidener?: string
  /** Unknown top-level keys, usually loader-specific extras worth knowing about. */
  extraKeys: string[]
  notes: string[]
  markdownPath?: string
  rawPreview: string
}

const KNOWN_FILES: Array<{ name: string; format: MetadataFileView['format']; loader: ModLoader }> = [
  { name: FABRIC_MOD_JSON, format: 'json', loader: 'fabric' },
  { name: QUILT_MOD_JSON, format: 'json', loader: 'quilt' },
  { name: FORGE_MODS_TOML, format: 'toml', loader: 'forge' },
  { name: NEOFORGE_MODS_TOML, format: 'toml', loader: 'neoforge' },
  { name: FORGE_LEGACY_INFO, format: 'legacy-json', loader: 'forge' },
]

function fieldValue(value: string | undefined): string {
  return value === undefined || value === '' ? '—' : value
}

/** Build the Markdown document for a metadata view. */
export function renderMetadataMarkdown(view: MetadataView, title: string): string {
  const lines: string[] = [`# ${title}`, '', `Loader: **${view.loader}**`, '', '## Metadata files', '']
  if (view.files.length === 0) lines.push('_No loader metadata file was found._')
  else {
    lines.push('| File | Format | Size |', '| --- | --- | --- |')
    for (const file of view.files) lines.push(`| \`${file.path}\` | ${file.format} | ${file.sizeBytes} B |`)
  }
  lines.push('', '## Fields', '', '| Field | Value |', '| --- | --- |')
  for (const field of view.fields) lines.push(`| ${field.key} | ${field.value} |`)
  if (view.entrypoints.length > 0) {
    lines.push('', '## Entrypoints', '')
    for (const entry of view.entrypoints) lines.push(`- **${entry.name}**: ${entry.targets.join(', ')}`)
  }
  if (view.dependencies.length > 0) {
    lines.push('', '## Dependencies', '')
    for (const dep of view.dependencies) lines.push(`- \`${dep.id}\`: ${dep.range}`)
  }
  if (view.mixinConfigs.length > 0) lines.push('', '## Mixin configs', '', ...view.mixinConfigs.map((config) => `- \`${config}\``))
  if (view.accessWidener !== undefined) lines.push('', `Access widener: \`${view.accessWidener}\``)
  if (view.extraKeys.length > 0) lines.push('', '## Extra top-level keys', '', ...view.extraKeys.map((key) => `- \`${key}\``))
  if (view.notes.length > 0) lines.push('', '## Notes', '', ...view.notes.map((note) => `- ${note}`))
  if (view.rawPreview !== '') {
    lines.push('', '## Raw metadata (truncated)', '', '```', view.rawPreview.trimEnd(), '```')
  }
  return `${lines.join('\n')}\n`
}

async function extraTopLevelKeys(archive: ZipArchive, name: string): Promise<string[]> {
  const text = await archive.readText(name)
  if (text === undefined) return []
  try {
    const parsed = parseJsonLoose(text)
    if (!isTable(parsed)) return []
    const known = new Set([
      'id', 'name', 'version', 'authors', 'contributors', 'description', 'license', 'environment', 'entrypoints',
      'mixins', 'accessWidener', 'depends', 'recommends', 'suggests', 'breaks', 'conflicts', 'schemaVersion',
      'icon', 'contact', 'custom', 'quilt_loader', 'mcmod.info', 'modList',
    ])
    return Object.keys(parsed).filter((key) => !known.has(key)).sort()
  } catch {
    return []
  }
}

export interface BuildMetadataViewOptions {
  outputDir?: string
  signal?: AbortSignal
  maxRawChars?: number
}

/** Read metadata files from an open archive and (optionally) write the Markdown file. */
export async function buildMetadataView(
  archive: ZipArchive,
  metadata: ModMetadata | undefined,
  loader: ModLoader,
  options: BuildMetadataViewOptions = {},
): Promise<MetadataView> {
  options.signal?.throwIfAborted()
  const files: MetadataFileView[] = []
  for (const candidate of KNOWN_FILES) {
    const entry = archive.find(candidate.name)
    if (entry === undefined) continue
    files.push({ path: candidate.name, format: candidate.format, sizeBytes: entry.uncompressedSize })
  }

  const primary = metadata?.source ?? files[0]?.path
  const rawText = primary === undefined ? undefined : await archive.readText(primary)
  const maxRaw = options.maxRawChars ?? 4000
  const rawPreview = rawText === undefined ? '' : rawText.length > maxRaw ? `${rawText.slice(0, maxRaw)}\n… (${rawText.length - maxRaw} more characters)` : rawText

  const fields: Array<{ key: string; value: string }> = [
    { key: 'modId', value: fieldValue(metadata?.modId) },
    { key: 'name', value: fieldValue(metadata?.name) },
    { key: 'version', value: fieldValue(metadata?.version) },
    { key: 'authors', value: fieldValue(metadata?.authors?.join(', ')) },
    { key: 'license', value: fieldValue(metadata?.license) },
    { key: 'environment', value: fieldValue(metadata?.environment) },
    { key: 'minecraftVersion', value: fieldValue(metadata?.minecraftVersion) },
    { key: 'loaderVersion', value: fieldValue(metadata?.loaderVersion) },
    { key: 'source', value: fieldValue(metadata?.source) },
  ]

  const view: MetadataView = {
    loader: metadata?.loader ?? loader,
    files,
    fields,
    entrypoints: Object.entries(metadata?.entrypoints ?? {}).map(([name, targets]) => ({ name, targets })),
    dependencies: Object.entries(metadata?.dependencies ?? {}).map(([id, range]) => ({ id, range })),
    mixinConfigs: metadata?.declaredMixinConfigs ?? [],
    accessWidener: metadata?.accessWidener,
    extraKeys: primary !== undefined && /\.json$/i.test(primary) ? await extraTopLevelKeys(archive, primary) : [],
    notes: metadata?.notes ?? [],
    rawPreview,
  }

  if (options.outputDir !== undefined && options.outputDir !== '') {
    await mkdir(options.outputDir, { recursive: true })
    const title = metadata?.name ?? metadata?.modId ?? (primary === undefined ? 'metadata' : path.basename(primary))
    const markdownPath = path.join(options.outputDir, `${String(title).replace(/[^\w.-]+/g, '-')}.md`)
    await writeFile(markdownPath, renderMetadataMarkdown(view, String(title)), 'utf8')
    view.markdownPath = markdownPath
  }
  return view
}

/** Re-read metadata when the caller only has a path. */
export async function buildMetadataViewFromArchive(archive: ZipArchive, options: BuildMetadataViewOptions = {}): Promise<MetadataView> {
  const metadata = await readModMetadata(archive, 'unknown')
  return buildMetadataView(archive, metadata, metadata?.loader ?? 'unknown', options)
}
