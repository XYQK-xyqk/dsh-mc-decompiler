/**
 * Texture/resource audit: which referenced textures are missing, and which
 * files on disk are never referenced by a model, blockstate or language file.
 *
 * Only `assets/**` is inspected; a missing texture is an error because the game
 * shows the purple/black checkerboard, an unused file is only a warning.
 */

import path from 'node:path'

import { isDirectory, readTextFile, walkFiles } from './javasource.js'
import type { Finding } from './types.js'

export interface TextureAuditOptions {
  root: string
  maxFiles?: number
  signal?: AbortSignal
  /** Also report unused textures (default true). */
  reportUnused?: boolean
}

export interface TextureAuditResult {
  referenced: number
  present: number
  missing: Array<{ reference: string; file: string; line: number }>
  unused: string[]
  findings: Finding[]
  warnings: string[]
}

const TEXTURE_REF = /"([a-z0-9_]+):([a-z0-9_./-]+)"/g
const RESOURCE_LOCATION = /^([a-z0-9_]+):([a-z0-9_./-]+)$/

/** Does a model/blockstate path exist? Accepts `modid:path` or a plain path. */
function resolveModel(root: string, value: string, defaultNamespace: string): string | undefined {
  const match = RESOURCE_LOCATION.exec(value)
  const namespace = match?.[1] ?? defaultNamespace
  const resource = match?.[2] ?? value
  return path.join(root, 'src/main/resources/assets', namespace, 'models', `${resource}.json`)
}

/** Run the audit. */
export async function auditTextures(options: TextureAuditOptions): Promise<TextureAuditResult> {
  const assetsRoot = path.join(options.root, 'src/main/resources/assets')
  if (!(await isDirectory(assetsRoot))) {
    const findings: Finding[] = [{
      severity: 'error',
      code: 'NO_ASSETS',
      message: `No assets directory found at ${path.relative(options.root, assetsRoot) || 'src/main/resources/assets'}`,
      suggestion: 'Run mode="assets" first, or point root at the mod project that owns the assets.',
    }]
    return { referenced: 0, present: 0, missing: [], unused: [], findings, warnings: [] }
  }

  const jsonFiles = await walkFiles(options.root, (relative) => relative.startsWith('src/main/resources/assets/') && /\.json$/i.test(relative), { maxFiles: options.maxFiles, signal: options.signal })
  const textureFiles = await walkFiles(options.root, (relative) => relative.startsWith('src/main/resources/assets/') && /\/textures\/.*\.(?:png|mcmeta)$/i.test(relative), { maxFiles: options.maxFiles, signal: options.signal })

  const referenced = new Map<string, { file: string; line: number }>()
  const missing: TextureAuditResult['missing'] = []
  const findings: Finding[] = []

  for (const relative of jsonFiles) {
    const absolute = path.join(options.root, relative)
    const text = await readTextFile(absolute)
    if (text === undefined) continue
    const namespaceMatch = /assets\/([^/]+)\//.exec(relative.split(path.sep).join('/'))
    const defaultNamespace = namespaceMatch?.[1] ?? 'minecraft'
    const isModel = /\/models\//.test(relative.split(path.sep).join('/'))
    const isBlockstate = /\/blockstates\//.test(relative.split(path.sep).join('/'))

    const lines = text.split(/\r?\n/)
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] as string
      TEXTURE_REF.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = TEXTURE_REF.exec(line)) !== null) {
        const namespace = match[1] ?? defaultNamespace
        const value = match[2] ?? ''
        // Only `textures` blocks and blockstate model references matter here.
        if (!isModel && !isBlockstate) continue
        const pointsAtTexture = /"textures"\s*:|layer|particle|texture/.test(line)
        const target = pointsAtTexture
          ? path.join(options.root, 'src/main/resources/assets', namespace, 'textures', `${value}.png`)
          : resolveModel(options.root, `${namespace}:${value}`, defaultNamespace)
        if (target === undefined) continue
        const key = path.relative(options.root, target).split(path.sep).join('/')
        const pointsAtModel = !pointsAtTexture
        if (pointsAtModel) {
          const exists = await fileExists(target)
          if (!exists && !key.endsWith('.png')) {
            // A missing parent model is a warning, not a texture error.
            findings.push({
              file: relative,
              line: index + 1,
              severity: 'warning',
              code: 'MISSING_MODEL',
              message: `Model reference "${namespace}:${value}" does not resolve (${key})`,
              suggestion: 'Generate the model with mode="assets", or fix the parent path.',
            })
          }
          continue
        }
        referenced.set(key, { file: relative, line: index + 1 })
        if (!(await fileExists(target))) {
          missing.push({ reference: `${namespace}:${value}`, file: relative, line: index + 1 })
          findings.push({
            file: relative,
            line: index + 1,
            severity: 'error',
            code: 'MISSING_TEXTURE',
            message: `Texture ${namespace}:${value} is referenced but ${key} does not exist`,
            suggestion: 'Add the PNG (16x16) at that path or point the model at an existing texture.',
          })
        }
      }
    }
  }

  const presentSet = new Set(textureFiles.map((relative) => relative.split(path.sep).join('/')))
  const unused = options.reportUnused === false
    ? []
    : [...presentSet].filter((relative) => !referenced.has(relative)).sort()

  for (const relative of unused.slice(0, 100)) {
    findings.push({
      file: relative,
      severity: 'info',
      code: 'UNUSED_TEXTURE',
      message: `${relative} is not referenced by any model or blockstate`,
      suggestion: 'Delete it, or reference it from a model; unused files bloat the jar.',
    })
  }

  const warnings: string[] = []
  if (unused.length > 100) warnings.push(`${unused.length - 100} additional unused texture(s) were not listed.`)
  if (missing.length === 0 && unused.length === 0) {
    warnings.push('Every referenced texture exists and every texture is used.')
  }

  return { referenced: referenced.size, present: presentSet.size, missing, unused, findings, warnings }
}

async function fileExists(target: string): Promise<boolean> {
  try {
    const { stat } = await import('node:fs/promises')
    return (await stat(target)).isFile()
  } catch {
    return false
  }
}
