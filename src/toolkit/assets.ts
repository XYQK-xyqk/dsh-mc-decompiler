/**
 * Asset companion generator: from the Java registrations it writes the JSON
 * that a block/item needs to actually show up — blockstate, block model, item
 * model, a tag entry, a placeholder recipe, and en_us / zh_cn lang files.
 *
 * The recipe and the zh_cn strings are deliberately marked as placeholders in
 * the report: a generated recipe that no one reviews is worse than none.
 */

import path from 'node:path'

import type { ModTarget } from '../author/targets.js'
import { isDirectory, readTextFile, writeTextFile } from './javasource.js'
import { scanProject } from './splitmerge.js'
import type { Finding, WrittenFile } from './types.js'

export interface AssetGenerationOptions {
  root: string
  target: ModTarget
  modId?: string
  includeRecipes?: boolean
  includeTags?: boolean
  overwrite?: boolean
  dryRun?: boolean
  maxEntries?: number
}

export interface AssetGenerationResult {
  modId: string
  written: WrittenFile[]
  findings: Finding[]
  warnings: string[]
  blocks: string[]
  items: string[]
  namespaceDir: string
}

interface KindedId {
  id: string
  kind: string
  file: string
  line: number
}

function pascalToWords(id: string): string {
  return id
    .split(/[_./-]+/)
    .filter((part) => part !== '')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function textureRef(modId: string, id: string): string {
  return `${modId}:block/${id}`
}

function modelId(modId: string, id: string): string {
  return `${modId}:block/${id}`
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

/** Folder names changed in 1.21: `recipes` -> `recipe`, `tags/blocks` -> `tags/block`. */
function dataFolders(target: ModTarget): { recipe: string; tagBlock: string; tagItem: string } {
  const singular = target.mcVersion.startsWith('1.21')
  return {
    recipe: singular ? 'recipe' : 'recipes',
    tagBlock: singular ? 'tags/block' : 'tags/blocks',
    tagItem: singular ? 'tags/item' : 'tags/items',
  }
}

function blockstate(id: string): string {
  return json({ variants: { '': { model: `__MODEL__${id}__` } } })
}

function blockModel(modId: string, id: string): string {
  return json({ parent: 'minecraft:block/cube_all', textures: { all: textureRef(modId, id) } })
}

function itemModelFromBlock(modId: string, id: string): string {
  return json({ parent: modelId(modId, id) })
}

function itemModelGenerated(modId: string, id: string): string {
  return json({ parent: 'minecraft:item/generated', textures: { layer0: `${modId}:item/${id}` } })
}

function placeholderRecipe(modId: string, id: string): string {
  return json({
    type: 'minecraft:crafting_shapeless',
    category: 'misc',
    ingredients: [{ item: `${modId}:${id}` }],
    result: { id: `${modId}:${id}`, count: 1 },
  })
}

function tag(id: string): string {
  return json({ values: [id] })
}

/** Discover the block/item ids a project registers, split by registry kind. */
export async function readRegisteredIds(root: string): Promise<{ modId: string; entries: KindedId[] }> {
  const scan = await scanProject(root)
  const modId = scan.modIds[0] ?? 'examplemod'
  const entries: KindedId[] = scan.registrations.map((registration) => ({
    id: registration.id,
    kind: registration.kind,
    file: registration.file,
    line: registration.line,
  }))
  return { modId, entries }
}

/** Generate the asset set for every block/item the project registers. */
export async function generateAssets(options: AssetGenerationOptions): Promise<AssetGenerationResult> {
  if (!(await isDirectory(options.root))) {
    throw new Error(`asset generation needs a project directory: ${options.root}`)
  }
  const { modId: detected, entries } = await readRegisteredIds(options.root)
  const modId = options.modId ?? detected
  const folders = dataFolders(options.target)
  const written: WrittenFile[] = []
  const findings: Finding[] = []
  const warnings: string[] = []
  const maxEntries = options.maxEntries ?? 400

  const blocks = entries.filter((entry) => entry.kind === 'block').slice(0, maxEntries)
  const items = entries.filter((entry) => entry.kind === 'item').slice(0, maxEntries)
  const langEn: Record<string, string> = {}
  const langZh: Record<string, string> = {}

  const write = async (relative: string, text: string): Promise<void> => {
    const absolute = path.join(options.root, relative)
    if (options.dryRun === true) {
      written.push({ path: relative, bytes: Buffer.byteLength(text), action: 'skipped' })
      return
    }
    const outcome = await writeTextFile(absolute, text, { overwrite: options.overwrite === true })
    written.push({ path: relative, bytes: outcome.bytes, action: outcome.action })
  }

  const assets = `src/main/resources/assets/${modId}`
  const data = `src/main/resources/data/${modId}`

  for (const block of blocks) {
    await write(`${assets}/blockstates/${block.id}.json`, blockstate(block.id).replace(`__MODEL__${block.id}__`, modelId(modId, block.id)))
    await write(`${assets}/models/block/${block.id}.json`, blockModel(modId, block.id))
    await write(`${assets}/models/item/${block.id}.json`, itemModelFromBlock(modId, block.id))
    if (options.includeTags !== false) {
      await write(`${data}/${folders.tagBlock}/${block.id}.json`, tag(`${modId}:${block.id}`))
    }
    if (options.includeRecipes !== false) {
      await write(`${data}/${folders.recipe}/${block.id}.json`, placeholderRecipe(modId, block.id))
    }
    langEn[`block.${modId}.${block.id}`] = pascalToWords(block.id)
    langZh[`block.${modId}.${block.id}`] = pascalToWords(block.id)
  }

  for (const item of items) {
    await write(`${assets}/models/item/${item.id}.json`, itemModelGenerated(modId, item.id))
    if (options.includeTags !== false) {
      await write(`${data}/${folders.tagItem}/${item.id}.json`, tag(`${modId}:${item.id}`))
    }
    if (options.includeRecipes !== false) {
      await write(`${data}/${folders.recipe}/${item.id}.json`, placeholderRecipe(modId, item.id))
    }
    langEn[`item.${modId}.${item.id}`] = pascalToWords(item.id)
    langZh[`item.${modId}.${item.id}`] = pascalToWords(item.id)
  }

  if (Object.keys(langEn).length > 0) {
    // Merge with existing lang files so hand-written strings are not lost.
    const merged = async (locale: string, generated: Record<string, string>): Promise<Record<string, string>> => {
      const existing = await readTextFile(path.join(options.root, `${assets}/lang/${locale}.json`))
      if (existing === undefined) return generated
      try {
        const parsed = JSON.parse(existing) as unknown
        if (typeof parsed === 'object' && parsed !== null) {
          return { ...generated, ...(parsed as Record<string, string>) }
        }
      } catch {
        warnings.push(`${assets}/lang/${locale}.json exists but is not valid JSON; it was left untouched.`)
      }
      return generated
    }
    await write(`${assets}/lang/en_us.json`, json(await merged('en_us', langEn)))
    await write(`${assets}/lang/zh_cn.json`, json(await merged('zh_cn', langZh)))
  }

  if (blocks.length === 0 && items.length === 0) {
    findings.push({
      severity: 'warning',
      code: 'NO_REGISTRATIONS',
      message: 'No block/item register() calls were found, so no assets were generated.',
      suggestion: 'Pass a project that registers blocks/items, or check that the register("id", ...) calls use string literals.',
    })
  } else {
    findings.push({
      severity: 'info',
      code: 'ASSETS_GENERATED',
      message: `Generated assets for ${blocks.length} block(s) and ${items.length} item(s) in namespace "${modId}".`,
      suggestion: 'Replace the placeholder textures (assets/<modid>/textures/block|item/*.png) and review the generated recipes.',
    })
    warnings.push('Every generated recipe is a self-referential placeholder (1 item -> 1 item). Replace the ingredients before shipping.')
    warnings.push('zh_cn.json currently repeats the English names so it renders; replace them with real translations.')
    warnings.push('Textures are NOT generated: each model points at assets/<modid>/textures/**/*.png that must exist.')
  }

  return {
    modId,
    written,
    findings,
    warnings,
    blocks: blocks.map((entry) => entry.id),
    items: items.map((entry) => entry.id),
    namespaceDir: assets,
  }
}
