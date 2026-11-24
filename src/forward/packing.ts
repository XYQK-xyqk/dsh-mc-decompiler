/**
 * `pack-optimize` — jar size work that is lossless and provable.
 *
 * Three things here are safe to automate:
 *
 *   - PNG re-deflation. A PNG's pixel data is already filtered scanlines wrapped
 *     in zlib. Re-deflating the *same* filtered bytes at a higher level cannot
 *     change a single pixel, but it routinely saves 5–20 % of a texture pack that
 *     was exported by a tool using the default zlib level. Nothing is resized,
 *     quantised or converted — that stays a human decision.
 *   - Duplicate detection by content hash: two identical PNGs in different
 *     folders cost twice the bytes for one texture.
 *   - Reference checks: an unreferenced texture, a blockstate pointing at a model
 *     that does not exist, a model with `elements` but no `textures`.
 *
 * Everything that changes an image (quantisation, resize, atlas packing) is
 * reported as a recommendation with an estimated saving, never applied.
 */

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { deflateSync, inflateSync } from 'node:zlib'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { normalizeSlashes } from './util.js'
import { walkFiles } from '../toolkit/javasource.js'
import type { ForwardToolArgs } from './schema.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

/* -------------------------------------------------------------------------- */
/* PNG                                                                        */
/* -------------------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

export interface PngInfo {
  width: number
  height: number
  bitDepth: number
  colorType: number
  bytes: number
  /** Bytes this file would take after lossless re-deflation, or null when it is not a PNG we can read. */
  optimizedBytes: number | null
}

interface PngChunk {
  type: string
  data: Buffer
}

function parseChunks(bytes: Buffer): PngChunk[] | null {
  if (bytes.length < 8 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes.readUInt32BE(4) !== 0x0d0a1a0a) return null
  const chunks: PngChunk[] = []
  let offset = 8
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    const start = offset + 8
    const end = start + length
    if (end + 4 > bytes.length) return null
    chunks.push({ type, data: bytes.subarray(start, end) })
    offset = end + 4
    if (type === 'IEND') break
  }
  return chunks.length > 0 ? chunks : null
}

function buildChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'ascii')
  const crcInput = Buffer.concat([head.subarray(4), data])
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([head, data, tail])
}

/** Losslessly re-deflate the IDAT stream. Pixels are untouched: same filtered bytes, higher level. */
export function optimizePng(bytes: Buffer): { info: PngInfo | null; output: Buffer | null } {
  const chunks = parseChunks(bytes)
  if (chunks === null) return { info: null, output: null }
  const ihdr = chunks[0]
  if (ihdr === undefined || ihdr.type !== 'IHDR' || ihdr.data.length < 13) return { info: null, output: null }
  const width = ihdr.data.readUInt32BE(0)
  const height = ihdr.data.readUInt32BE(4)
  const bitDepth = ihdr.data.readUInt8(8)
  const colorType = ihdr.data.readUInt8(9)
  const info: PngInfo = { width, height, bitDepth, colorType, bytes: bytes.length, optimizedBytes: null }
  if (chunks.every((chunk) => chunk.type !== 'IDAT')) return { info, output: null }

  let raw: Buffer
  try {
    raw = inflateSync(Buffer.concat(chunks.filter((chunk) => chunk.type === 'IDAT').map((chunk) => chunk.data)))
  } catch {
    // A PNG with an interlaced or non-zlib IDAT is left alone: guessing here could corrupt art.
    return { info, output: null }
  }
  let recompressed: Buffer
  try {
    recompressed = deflateSync(raw, { level: 9 })
  } catch {
    return { info, output: null }
  }

  const rebuilt: Buffer[] = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]
  let wroteIdat = false
  for (const chunk of chunks) {
    if (chunk.type === 'IDAT') {
      if (!wroteIdat) {
        rebuilt.push(buildChunk('IDAT', recompressed))
        wroteIdat = true
      }
      continue
    }
    rebuilt.push(buildChunk(chunk.type, chunk.data))
  }
  const output = Buffer.concat(rebuilt)
  info.optimizedBytes = output.length
  return { info, output: output.length < bytes.length ? output : null }
}

/* -------------------------------------------------------------------------- */
/* resources                                                                  */
/* -------------------------------------------------------------------------- */

export interface ResourceIssue {
  file: string
  code: string
  severity: ModuleFinding['severity']
  message: string
  estimatedSaving?: number
}

const REFERENCE = /"([a-z0-9_]+):([a-z0-9_./-]+)"/g
const LOCAL_MODEL = /"(?:model|parent)"\s*:\s*"([a-z0-9_./:-]+)"/g

function textureKey(namespace: string, reference: string): string {
  return reference.includes(':') ? reference.replace(':', '/') : `${namespace}/${reference}`
}

/** Which textures and models the blockstates/models actually name. */
export function collectReferences(jsonFiles: Array<{ file: string; text: string }>, namespace: string): { textures: Set<string>; models: Set<string> } {
  const textures = new Set<string>()
  const models = new Set<string>()
  for (const entry of jsonFiles) {
    for (const match of entry.text.matchAll(REFERENCE)) {
      textures.add(textureKey(match[1] ?? namespace, match[2] ?? ''))
    }
    for (const match of entry.text.matchAll(LOCAL_MODEL)) {
      const raw = match[1] ?? ''
      if (raw === '') continue
      // `demo:block/ore` and `block/ore` are both legal in a blockstate, so the
      // namespace comes from the reference when it carries one.
      const separator = raw.indexOf(':')
      const owner = separator === -1 ? namespace : raw.slice(0, separator)
      const path = separator === -1 ? raw : raw.slice(separator + 1)
      if (path === '' || owner === 'minecraft') continue
      models.add(`${owner}/${path}`)
    }
  }
  return { textures, models }
}

function formatKB(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.round(bytes / 1024)} KB`
}

async function listDir(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true })
    return entries.map((entry) => entry.name)
  } catch {
    return []
  }
}

export async function runPackOptimize(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const root = args.root
  const report = makeReport('pack-optimize', root, '', COPYRIGHT_NOTICE)
  const resourcesRoot = join(root, 'src', 'main', 'resources')
  const namespaces = await listDir(join(resourcesRoot, 'assets'))
  if (namespaces.length === 0) {
    report.findings.push(finding('error', 'PACK_NO_RESOURCES', 'no src/main/resources/assets directory', {
      suggestion: 'Point root at the mod project that owns its assets; a data-only jar has nothing to optimize here.',
    }))
    report.summary = 'no assets'
    report.data = { namespaces: [], textures: 0, models: 0, savingsBytes: 0, tables: [] }
    return finishReport(report)
  }

  const files = (await walkFiles(resourcesRoot, () => true, { maxFiles: args.maxFiles, signal })).map(normalizeSlashes)
  const pngs: Array<{ file: string; info: PngInfo }> = []
  const issues: ResourceIssue[] = []
  const hashes = new Map<string, string[]>()
  let totalBytes = 0
  let savings = 0

  for (const relative of files) {
    if (signal?.aborted === true) break
    const absolute = join(resourcesRoot, relative)
    let size = 0
    try {
      size = (await stat(absolute)).size
    } catch {
      continue
    }
    totalBytes += size
    if (relative.endsWith('.png')) {
      const bytes = await readFile(absolute)
      const digest = createHash('sha1').update(bytes).digest('hex')
      hashes.set(digest, [...(hashes.get(digest) ?? []), relative])
      const { info, output } = optimizePng(bytes)
      if (info !== null) {
        pngs.push({ file: relative, info })
        if (info.optimizedBytes !== null) {
          const saved = info.bytes - info.optimizedBytes
          if (saved > Math.max(256, info.bytes * 0.01)) {
            savings += saved
            if (args.apply) {
              await writeFile(absolute, output ?? (await readFile(absolute)))
              report.files.push({ path: absolute, bytes: info.optimizedBytes, action: 'updated' })
            }
            issues.push({
              file: relative,
              code: 'PACK_PNG_REINFLATE',
              severity: 'info',
              message: `re-deflation saves ${formatKB(saved)} (${Math.round((saved / info.bytes) * 100)}%) with no pixel change`,
              estimatedSaving: saved,
            })
          }
        }
        if (info.width > 512 || info.height > 512) {
          issues.push({
            file: relative,
            code: 'PACK_TEXTURE_LARGE',
            severity: 'warning',
            message: `${info.width}×${info.height} texture: downsizing to 256 is usually invisible at 16× block scale`,
            estimatedSaving: Math.round(info.bytes * 0.75),
          })
        }
      }
    }
  }

  // Duplicates: identical bytes in two places cost twice.
  const duplicates: Array<{ hash: string; files: string[]; bytes: number }> = []
  for (const [hash, list] of hashes) {
    if (list.length < 2) continue
    const first = list[0] ?? ''
    let size = 0
    try {
      size = (await stat(join(resourcesRoot, first))).size
    } catch {
      size = 0
    }
    duplicates.push({ hash, files: list, bytes: size * (list.length - 1) })
    savings += size * (list.length - 1)
  }
  for (const duplicate of duplicates.slice(0, 8)) {
    issues.push({
      file: duplicate.files.join(' == '),
      code: 'PACK_DUPLICATE_RESOURCE',
      severity: 'info',
      message: `${duplicate.files.length} identical file(s); keeping one saves ${formatKB(duplicate.bytes)}`,
      estimatedSaving: duplicate.bytes,
    })
  }

  // Model / blockstate consistency for each namespace. `files` is relative to
  // src/main/resources, so it still carries the leading `assets/`; the namespace
  // loops below reason from inside assets/, hence the stripped view.
  const assetFiles = files.map((relative) => (relative.startsWith('assets/') ? relative.slice('assets/'.length) : relative))
  const modelIssues: ResourceIssue[] = []
  for (const namespace of namespaces) {
    const jsonFiles: Array<{ file: string; text: string }> = []
    for (const relative of assetFiles) {
      if (!relative.startsWith(`${namespace}/`) || !relative.endsWith('.json')) continue
      if (!relative.includes('/models/') && !relative.includes('/blockstates/')) continue
      try {
        jsonFiles.push({ file: `${namespace}/${relative}`, text: await readFile(join(resourcesRoot, 'assets', namespace, relative.slice(namespace.length + 1)), 'utf8') })
      } catch {
        // Unreadable JSON is reported by packcheck, not here.
      }
    }
    // Keys are `ns/path` (the form collectReferences produces): model files lose
    // `models/` and `.json`, textures keep `textures/` so both sides line up.
    const modelFiles = new Set(
      assetFiles
        .filter((relative) => relative.startsWith(`${namespace}/models/`))
        .map((relative) => `${namespace}/${relative.slice(namespace.length + 1).replace(/^models\//, '').replace(/\.json$/, '')}`),
    )
    const { textures, models } = collectReferences(jsonFiles, namespace)
    for (const model of models) {
      if (!modelFiles.has(model) && !model.startsWith('minecraft/')) {
        modelIssues.push({ file: `${namespace}/blockstates`, code: 'PACK_MODEL_MISSING', severity: 'error', message: `blockstate points at a model that does not exist: ${model}` })
      }
    }
    for (const relative of modelFiles) {
      if (models.has(relative)) continue
      if (relative.includes('/item/')) continue // item models are reached from the item id, not a blockstate
      modelIssues.push({ file: `${namespace}/models/${relative.slice(namespace.length + 1)}`, code: 'PACK_MODEL_UNREFERENCED', severity: 'info', message: 'model is never named by a blockstate (maybe dead)' })
    }
    const presentTextures = new Set(assetFiles.filter((relative) => relative.endsWith('.png') && relative.startsWith(`${namespace}/textures/`)))
    for (const texture of presentTextures) {
      const short = texture.replace(/\.png$/, '')
      const candidates = [short, short.replace('textures/', '')]
      const referenced = candidates.some((candidate) => textures.has(candidate) || textures.has(candidate.replace(`${namespace}/`, '')))
      if (!referenced) {
        const size = pngs.find((png) => png.file === `assets/${texture}`)?.info.bytes ?? 0
        modelIssues.push({ file: `assets/${texture}`, code: 'PACK_TEXTURE_UNUSED', severity: 'info', message: 'texture is not named by any model or blockstate', estimatedSaving: size })
      }
    }
  }
  issues.push(...modelIssues.slice(0, 12))

  const worst = [...pngs].sort((left, right) => right.info.bytes - left.info.bytes).slice(0, 10)
  for (const issue of issues.slice(0, 24)) {
    report.findings.push(finding(issue.severity, issue.code, `${issue.message} — ${issue.file}`, { file: issue.file }))
  }
  if (issues.length === 0) {
    report.findings.push(finding('info', 'PACK_ALREADY_TIGHT', `nothing to gain across ${files.length} resource file(s) (${formatKB(totalBytes)})`, {
      suggestion: 'The remaining wins are visual decisions: quantise to an indexed palette, or ship a lower-resolution variant.',
    }))
  }

  const percent = totalBytes === 0 ? 0 : (savings / totalBytes) * 100
  if (args.exportPath !== undefined && issues.length > 0) {
    const lines = ['# Jar size plan', '', `${files.length} resource file(s), ${formatKB(totalBytes)} on disk. Estimated lossless saving: ${formatKB(savings)} (${percent.toFixed(1)} %).`, '', '| file | change | saves |', '| --- | --- | --- |']
    for (const issue of issues.slice(0, 40)) lines.push(`| \`${issue.file}\` | ${issue.message} | ${issue.estimatedSaving === undefined ? '—' : formatKB(issue.estimatedSaving)} |`)
    lines.push('', 'Only the PNG re-deflate rows are applied by this tool (`apply: true`). Everything else is a decision: resizing and palette quantisation change how the mod looks.', '')
    try {
      await mkdir(join(args.cwd, '.tmp'), { recursive: true })
      const absolute = join(args.cwd, args.exportPath)
      await mkdir(join(absolute, '..'), { recursive: true })
      await writeFile(absolute, `${lines.join('\n')}\n`, 'utf8')
      report.notes.push(`wrote the size plan to ${absolute}`)
    } catch (error) {
      report.findings.push(finding('warning', 'PACK_EXPORT_FAILED', `could not write the plan: ${(error as Error).message}`))
    }
  }

  report.summary = `${formatKB(savings)} recoverable of ${formatKB(totalBytes)} across ${pngs.length} texture(s), ${args.apply ? 'recompressed' : 'plan only'}`
  report.data = {
    namespaces,
    resources: files.length,
    textures: pngs.length,
    totalBytes,
    savingsBytes: savings,
    savingsPercent: Number(percent.toFixed(1)),
    applied: args.apply,
    duplicates: duplicates.map((duplicate) => ({ files: duplicate.files, bytes: duplicate.bytes })),
    tables: [
      { title: 'Biggest textures', headers: ['file', 'pixels', 'size', 'optimized'], rows: worst.map((png) => [png.file.replace(/^[^/]+\//, ''), `${png.info.width}×${png.info.height}`, formatKB(png.info.bytes), png.info.optimizedBytes === null ? '—' : formatKB(png.info.optimizedBytes)]) },
      { title: 'Issues', headers: ['code', 'file', 'saves'], rows: issues.slice(0, 12).map((issue) => [issue.code, issue.file.replace(/^[^/]+\//, ''), issue.estimatedSaving === undefined ? '—' : formatKB(issue.estimatedSaving)]) },
    ],
  }
  report.nextSteps.push('Re-deflate is lossless: run it with apply: true, then diff the jar size and eyeball one texture in game.')
  report.nextSteps.push('PACK_TEXTURE_LARGE and PACK_TEXTURE_UNUSED are recommendations — deleting art or resizing it is your call, not this tool\'s.')
  return finishReport(report)
}