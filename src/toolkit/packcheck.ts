/**
 * Pre-package sanity check: the mistakes that only show up after `./gradlew build`
 * — duplicate registrations, registered content without assets, unresolved
 * Gradle placeholders in resources, and dependency ranges that exclude the
 * version being built against.
 */

import path from 'node:path'

import type { ModTarget } from '../author/targets.js'
import { compareVersions } from './migrate.js'
import { isDirectory, readTextFile, walkFiles } from './javasource.js'
import { scanProject } from './splitmerge.js'
import { validateProjectToml } from './toml.js'
import type { Finding } from './types.js'

export interface PackCheckOptions {
  root: string
  target?: ModTarget
  maxFiles?: number
  signal?: AbortSignal
}

export interface PackCheckResult {
  findings: Finding[]
  errors: number
  warnings: number
  infos: number
  checked: {
    classes: number
    registrations: number
    assets: number
    resources: number
  }
  modIds: string[]
  warningsText: string[]
}

/** Folder names changed in 1.21 (singular resource folders). */
function foldersFor(mcVersion: string | undefined): { recipe: string; tag: string } {
  const singular = mcVersion !== undefined && mcVersion.startsWith('1.21')
  return { recipe: singular ? 'recipe' : 'recipes', tag: singular ? 'tags/block' : 'tags/blocks' }
}

/** Run the pre-package audit. */
export async function precheckPack(options: PackCheckOptions): Promise<PackCheckResult> {
  const findings: Finding[] = []
  const warningsText: string[] = []
  const scan = await scanProject(options.root, { maxFiles: options.maxFiles, signal: options.signal })
  const modId = scan.modIds[0] ?? 'examplemod'
  const folders = foldersFor(options.target?.mcVersion)

  /* 1. Duplicate registry ids (same kind + id from more than one site). */
  const byKey = new Map<string, Array<{ file: string; line: number }>>()
  for (const registration of scan.registrations) {
    const key = `${registration.kind}:${registration.id}`
    const bucket = byKey.get(key) ?? []
    bucket.push({ file: registration.file, line: registration.line })
    byKey.set(key, bucket)
  }
  for (const [key, sites] of byKey) {
    const uniqueFiles = new Set(sites.map((site) => site.file))
    if (sites.length <= 1 || (uniqueFiles.size === 1 && sites.length === 1)) continue
    const id = key.slice(key.indexOf(':') + 1)
    findings.push({
      file: sites[0]?.file,
      line: sites[0]?.line,
      severity: 'error',
      code: 'DUPLICATE_REGISTRATION',
      message: `Registry id "${id}" is registered ${sites.length} times (${sites.map((site) => `${site.file}:${site.line}`).join(', ')})`,
      suggestion: 'Keep one registration; duplicates crash the game at load time.',
    })
  }

  /* 2. Registered blocks/items need a model, blockstate and lang entry. */
  const assetsRoot = path.join(options.root, 'src/main/resources/assets', modId)
  const langEn = await readTextFile(path.join(assetsRoot, 'lang/en_us.json'))
  let lang: Record<string, unknown> = {}
  if (langEn !== undefined) {
    try {
      const parsed = JSON.parse(langEn) as unknown
      if (typeof parsed === 'object' && parsed !== null) lang = parsed as Record<string, unknown>
    } catch {
      findings.push({
        file: `src/main/resources/assets/${modId}/lang/en_us.json`,
        severity: 'error',
        code: 'LANG_INVALID_JSON',
        message: 'en_us.json is not valid JSON',
        suggestion: 'Fix the trailing comma or missing quote; the game refuses to load a broken lang file.',
      })
    }
  }
  let assetsChecked = 0
  for (const registration of scan.registrations) {
    if (registration.kind !== 'block' && registration.kind !== 'item') continue
    assetsChecked += 1
    const isBlock = registration.kind === 'block'
    const langKey = `${isBlock ? 'block' : 'item'}.${modId}.${registration.id}`
    if (!(langKey in lang)) {
      findings.push({
        file: registration.file,
        line: registration.line,
        severity: 'warning',
        code: 'MISSING_LANG',
        message: `No lang entry for "${langKey}"`,
        suggestion: `Add "${langKey}" to assets/${modId}/lang/en_us.json (mode="assets" can generate it).`,
      })
    }
    const modelPath = path.join(assetsRoot, 'models/item', `${registration.id}.json`)
    const model = await readTextFile(modelPath)
    if (model === undefined) {
      findings.push({
        file: registration.file,
        line: registration.line,
        severity: 'warning',
        code: 'MISSING_MODEL',
        message: `No item model for "${modId}:${registration.id}"`,
        suggestion: `Create assets/${modId}/models/item/${registration.id}.json (mode="assets").`,
      })
    }
    if (await isDirectory(path.join(options.root, 'src/main/resources/data', modId))) {
      // 1.21 renamed the folder to `recipe`; accept both spellings so a project that
      // has not been migrated yet (or a target the user got wrong) is not a false alarm.
      const recipeFound =
        (await readTextFile(path.join(options.root, 'src/main/resources/data', modId, folders.recipe, `${registration.id}.json`))) !== undefined ||
        (await readTextFile(path.join(options.root, 'src/main/resources/data', modId, folders.recipe === 'recipe' ? 'recipes' : 'recipe', `${registration.id}.json`))) !== undefined
      if (!recipeFound) {
        findings.push({
          file: registration.file,
          line: registration.line,
          severity: 'info',
          code: 'NO_RECIPE',
          message: `No recipe for "${modId}:${registration.id}" (data/${modId}/${folders.recipe})`,
          suggestion: 'Survival players need a recipe; add one or ignore this if the item is creative-only.',
        })
      }
    }
  }

  /* 3. Unresolved Gradle placeholders leaking into resources. */
  const resourceFiles = await walkFiles(options.root, (relative) => relative.startsWith('src/main/resources/'), { maxFiles: options.maxFiles, signal: options.signal })
  for (const relative of resourceFiles) {
    if (!/\.(toml|json|mcmeta)$/i.test(relative)) continue
    const text = await readTextFile(path.join(options.root, relative))
    if (text === undefined) continue
    // ${file.jarVersion} is supplied by the loader's own processResources step, so it is
    // expected in a generated mods.toml and must not be reported as unresolved.
    const placeholders = [...new Set([...text.matchAll(/\$\{[A-Za-z0-9_.-]+\}/g)].map((match) => match[0]))].filter(
      (placeholder) => placeholder !== '${file.jarVersion}',
    )
    if (placeholders.length === 0) continue
    findings.push({
      file: relative,
      severity: 'warning',
      code: 'UNRESOLVED_PLACEHOLDER',
      message: `${placeholders.join(', ')} will ship literally unless processResources filters them`,
      suggestion: 'Add an expand()/filter step in build.gradle for src/main/resources, or hardcode the value.',
    })
  }

  /* 4. Loader metadata and dependency ranges. */
  const toml = await validateProjectToml(options.root, { target: options.target })
  if (toml === undefined) {
    findings.push({
      severity: 'error',
      code: 'NO_METADATA',
      message: 'No META-INF/mods.toml or META-INF/neoforge.mods.toml was found',
      suggestion: 'Add the loader metadata file; without it the jar is not a mod.',
    })
  } else {
    findings.push(...toml.result.findings)
    if (options.target !== undefined) {
      const minecraft = toml.result.summary.dependencies.find((dependency) => dependency.modId === 'minecraft')
      const range = minecraft?.versionRange
      if (range !== undefined && range.trim() !== '' && range.trim() !== '*') {
        const bounds = range.replace(/^[[(]/, '').replace(/[)\]]$/, '').split(',')
        const lower = bounds[0]?.trim()
        const upper = bounds[1]?.trim()
        const excludedLow = range.startsWith('(')
        if (lower !== undefined && lower !== '' && (excludedLow ? compareVersions(options.target.mcVersion, lower) <= 0 : compareVersions(options.target.mcVersion, lower) < 0)) {
          findings.push({
            file: toml.fileName,
            severity: 'error',
            code: 'MC_RANGE_EXCLUDES_TARGET',
            message: `minecraft range "${range}" does not include ${options.target.mcVersion}`,
            suggestion: `Widen the range, e.g. "[${options.target.mcVersion},)" or a bounded one that contains it.`,
          })
        }
        if (upper !== undefined && upper !== '') {
          const closedHigh = range.endsWith(']')
          const compare = compareVersions(options.target.mcVersion, upper)
          if (closedHigh ? compare > 0 : compare >= 0) {
            findings.push({
              file: toml.fileName,
              severity: 'error',
              code: 'MC_RANGE_EXCLUDES_TARGET',
              message: `minecraft range "${range}" does not include ${options.target.mcVersion} (upper bound)`,
              suggestion: 'Raise the upper bound or use an open range.',
            })
          }
        }
      }
    }
  }

  /* 5. Duplicate simple class names across packages (refactor smell, not fatal). */
  const simpleNames = new Map<string, string[]>()
  for (const entry of scan.classes) {
    const simple = entry.relative.split('/').pop()?.replace(/\.java$/i, '') ?? ''
    const bucket = simpleNames.get(simple) ?? []
    bucket.push(entry.relative)
    simpleNames.set(simple, bucket)
  }
  for (const [simple, sites] of simpleNames) {
    if (sites.length <= 1) continue
    findings.push({
      file: sites[1],
      severity: 'info',
      code: 'DUPLICATE_SIMPLE_NAME',
      message: `${sites.length} classes are named "${simple}" (${sites.join(', ')})`,
      suggestion: 'Give each type a distinct name; duplicates confuse readers and reflection-based code.',
    })
  }

  if (scan.registrations.length === 0) {
    warningsText.push('No register("id") calls were found: this may not be a mod source tree, or registrations are built dynamically.')
  }

  const errors = findings.filter((finding) => finding.severity === 'error').length
  const warnings = findings.filter((finding) => finding.severity === 'warning').length
  const infos = findings.filter((finding) => finding.severity === 'info').length

  return {
    findings,
    errors,
    warnings,
    infos,
    checked: {
      classes: scan.classes.length,
      registrations: scan.registrations.length,
      assets: assetsChecked,
      resources: resourceFiles.length,
    },
    modIds: scan.modIds,
    warningsText,
  }
}
