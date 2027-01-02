/**
 * `recipe-audit` — read every recipe JSON in a project and check it against the
 * format the selected target actually loads.
 *
 * Nothing is written and no Gradle task runs: the mode reads
 * `src/main/resources/data/<namespace>/{recipe,recipes}` plus the tag folders,
 * reads the registered ids out of the Java sources, and reports what would fail
 * at runtime.
 *
 * Ids in the project's own namespace are checked against the `register("...")`
 * calls the scan can see. `minecraft:` ids can only be checked against a
 * vanilla snapshot the user supplies with `vanillaIdsPath` (see
 * `scripts/gen-vanilla-ids.mjs`) — nothing is downloaded and no client jar is
 * opened here. Without a snapshot those references are reported as *not
 * checked*, which is the difference between "unknown" and "wrong".
 *
 * The few tag folders whose contents are registry ids are read too: an
 * `item`/`block`/`entity_type`/`enchantment` tag lists ids, and a typo there
 * breaks the tag silently. Entries written as `#other:tag` are tag references,
 * not registry ids, and are left alone.
 *
 * Data-driven potions (`data/<namespace>/potion/*.json`) are read for the effect
 * ids they name, because a potion is the one place outside recipes where a mod
 * writes a `minecraft:` registry id the vanilla snapshot can answer for. Only the
 * ids are read: the shape of the file belongs to the target version, not to this
 * audit.
 */

import path from 'node:path'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { makeReport, finishReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { applyReportTier } from '../common/tiers.js'
import { walkFiles, readTextFile } from '../toolkit/javasource.js'
import { parseJsonLoose, isTable } from '../util/text.js'
import { detectFlavor, detectModId, discoverModuleDirs } from './util.js'
import {
  bareVanillaName,
  describeCoverage,
  loadVanillaSnapshot,
  snapshotCovers,
  snapshotKnows,
  type VanillaKind,
  type VanillaSnapshot,
} from './vanilla-ids.js'
import { profileFor } from './types.js'
import type { ForwardToolArgs } from './schema.js'

interface RecipeFile {
  relative: string
  directory: 'recipe' | 'recipes'
  type: string
  resultId?: string
  resultCount: number
  deprecatedResultItem: boolean
  modernResultId: boolean
  /** Every `ns:path` this recipe reads: items, tags, and the output. */
  references: string[]
  inputs: string[]
}

/** The tag folders whose `values` are registry ids rather than tag references. */
type RegistryTagKind = 'item' | 'block' | 'entity' | 'enchantment'

interface TagEntryFile {
  relative: string
  kind: RegistryTagKind
  /** Every value that names a `minecraft:` id; `#tag` references are dropped. */
  names: string[]
}

/** A `data/<namespace>/potion/*.json` file, reduced to the effect ids it names. */
interface PotionFile {
  relative: string
  /** Bare `minecraft:` effect names; a mod's own effect ids are not checked here. */
  effectIds: string[]
}

interface RecipeScan {
  recipes: RecipeFile[]
  unparseable: Array<{ relative: string; reason: string }>
  ownedIds: Set<string>
  declaredTags: Set<string>
  tagEntries: TagEntryFile[]
  potions: PotionFile[]
  /** Potion files that would not parse, kept apart from the recipe count. */
  potionUnparseable: Array<{ relative: string; reason: string }>
  scannedJava: number
  scannedRecipes: number
}

const RESOURCE_PREFIX = 'src/main/resources/data/'

/**
 * Display a data-file path. Root module paths keep the pre-multi-module short
 * form (`ns/recipe/foo.json`); submodule paths stay fully traceable
 * (`<module>/src/main/resources/data/ns/recipe/foo.json`).
 */
function displayResourcePath(relative: string): string {
  return relative.startsWith(RESOURCE_PREFIX) ? relative.slice(RESOURCE_PREFIX.length) : relative
}

/** `minecraft:stick`, `mod:thing`, `#mod:tag` → `{namespace, name, tag}`. */
export function parseRecipeId(raw: unknown): { namespace: string; name: string; tag: boolean } | undefined {
  if (typeof raw !== 'string') return undefined
  const tag = raw.startsWith('#')
  const body = tag ? raw.slice(1) : raw
  const colon = body.indexOf(':')
  if (colon <= 0 || colon === body.length - 1) {
    // A bare id means the minecraft namespace, which is legal in older formats.
    return /^[a-z0-9_./-]+$/i.test(body) ? { namespace: 'minecraft', name: body, tag } : undefined
  }
  const namespace = body.slice(0, colon)
  const name = body.slice(colon + 1)
  if (!/^[a-z0-9_./-]+$/i.test(namespace) || !/^[a-z0-9_./-]+$/i.test(name)) return undefined
  return { namespace, name, tag }
}

/** Collect ids from `register("x")` and `new ResourceLocation(MOD_ID, "x")` calls. */
function collectOwnedIds(sources: ReadonlyArray<string>): Set<string> {
  const ids = new Set<string>()
  const patterns = [
    /\bregister\s*\(\s*"([a-z0-9_./-]+)"/g,
    /\bResourceLocation\s*\(\s*[A-Za-z_][A-Za-z0-9_.]*\s*,\s*"([a-z0-9_./-]+)"/g,
  ]
  for (const text of sources) {
    for (const pattern of patterns) {
      pattern.lastIndex = 0
      let match = pattern.exec(text)
      while (match !== null) {
        ids.add(match[1])
        match = pattern.exec(text)
      }
    }
  }
  return ids
}

const TAG_PATH = /^(?:[^/]+\/)*src\/main\/resources\/data\/([^/]+)\/tags\/([^/]+)\/(.+)\.json$/

/** `data/<ns>/tags/<kind>/<name>.json` → `<ns>:<name>` (kind stripped). */
function tagKeyOf(relative: string): string | undefined {
  const match = TAG_PATH.exec(relative)
  if (match === null) return undefined
  return `${match[1]}:${match[3]}`
}

/**
 * 1.21 renamed the tag folders to the singular registry name; both spellings are
 * accepted, because the audit runs against every supported target.
 */
const TAG_FOLDER_KINDS: Readonly<Record<string, RegistryTagKind>> = {
  item: 'item',
  items: 'item',
  block: 'block',
  blocks: 'block',
  entity_type: 'entity',
  entity_types: 'entity',
  enchantment: 'enchantment',
  enchantments: 'enchantment',
}

function tagFolderKindOf(relative: string): RegistryTagKind | undefined {
  const match = TAG_PATH.exec(relative)
  if (match === null) return undefined
  return TAG_FOLDER_KINDS[match[2] as string]
}

const POTION_PATH = /^(?:[^/]+\/)*src\/main\/resources\/data\/([^/]+)\/potion\/(.+)\.json$/

/**
 * The only keys an effect id hides behind: `id` in the list form, and `effect` /
 * `hidden_effect` in the older map form. Every other string in a potion file is a
 * name or a model path, and treating those as registry ids would invent findings.
 */
const EFFECT_KEYS: ReadonlySet<string> = new Set(['id', 'effect', 'hidden_effect'])

function collectEffectIds(value: unknown, into: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectEffectIds(item, into)
    return
  }
  if (!isTable(value)) return
  for (const [key, item] of Object.entries(value)) {
    if (EFFECT_KEYS.has(key) && typeof item === 'string') {
      into.push(item)
      continue
    }
    collectEffectIds(item, into)
  }
}

/** `values` from a tag file: strings and `{id, required}` objects, nothing else. */
function collectTagValues(payload: unknown): string[] {
  if (!isTable(payload)) return []
  const found: string[] = []
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      found.push(value)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (isTable(value) && typeof value.id === 'string') found.push(value.id)
  }
  visit(payload.values)
  return found
}

function collectStrings(value: unknown, into: string[]): void {
  if (typeof value === 'string') {
    into.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, into)
    return
  }
  if (isTable(value)) {
    for (const item of Object.values(value)) collectStrings(item, into)
  }
}

function describeRecipe(relative: string, text: string): RecipeFile | string {
  // parseJsonLoose is strict about syntax: a truncated file must be reported,
  // not allowed to abort the whole audit.
  let payload: unknown
  try {
    payload = parseJsonLoose(text)
  } catch (error) {
    return `the file is not valid JSON: ${(error as Error).message}`
  }
  if (!isTable(payload)) return 'the file is not a JSON object'
  const directory = /\/recipes\//.test(relative) ? 'recipes' : 'recipe'
  const type = typeof payload.type === 'string' ? payload.type : 'unknown'
  const result = payload.result
  let resultId: string | undefined
  let resultCount = 1
  let deprecatedResultItem = false
  let modernResultId = false
  const references: string[] = []
  const inputs: string[] = []
  if (isTable(result)) {
    if (typeof result.id === 'string') {
      resultId = result.id
      modernResultId = true
    } else if (typeof result.item === 'string') {
      resultId = result.item
      deprecatedResultItem = true
    }
    if (typeof result.count === 'number' && Number.isFinite(result.count)) resultCount = result.count
  } else if (typeof result === 'string') {
    resultId = result
  }
  const found: string[] = []
  collectStrings(payload.ingredients, found)
  collectStrings(payload.key, found)
  collectStrings(payload.template, [])
  for (const item of found) {
    if (parseRecipeId(item) === undefined) continue
    inputs.push(item)
    references.push(item)
  }
  if (resultId !== undefined) references.push(resultId)
  // The legacy-vs-current result field is the only rename in this format; the
  // ingredient objects keep `item` / `tag` in both shapes, so flagging them
  // would be a false alarm on a correct 1.21 recipe.

  return { relative, directory, type, resultId, resultCount, deprecatedResultItem, modernResultId, references, inputs }
}

async function scanProject(root: string, maxFiles: number): Promise<RecipeScan> {
  // Registered ids live in src/main/java, recipes in src/main/resources/data.
  // The root walk keeps its original recursive predicate (Java anywhere under
  // the root, data JSON under the root's own src/main/resources/data), so a
  // single-module project enumerates exactly the same files in the same order.
  // Submodules discovered by Gradle then contribute their own
  // `<module>/src/main/resources/data/**` JSON; their `.java` files are already
  // reached by the root recursive walk. Every path is de-duplicated by its
  // absolute location and the combined list shares one maxFiles budget.
  const rootAbsolute = path.resolve(root)
  const seenModules = new Set<string>()
  const modules: string[] = []
  for (const moduleDir of await discoverModuleDirs(root)) {
    const absoluteModule = path.resolve(moduleDir)
    if (seenModules.has(absoluteModule)) continue
    seenModules.add(absoluteModule)
    modules.push(absoluteModule)
  }
  const files: Array<{ absolute: string; relative: string }> = []
  const seenFiles = new Set<string>()
  for (const moduleDir of modules) {
    if (files.length >= maxFiles) break
    const moduleRelative = path.relative(rootAbsolute, moduleDir)
    const outsideRoot = moduleRelative === '..' || moduleRelative.startsWith(`..${path.sep}`) || path.isAbsolute(moduleRelative)
    const isRootModule = moduleRelative === ''
    const prefix = moduleRelative === '' || outsideRoot ? '' : `${moduleRelative.split(path.sep).join('/')}/`
    const relatives = await walkFiles(
      moduleDir,
      (relative) =>
        !relative.includes('/build/')
        && ((isRootModule && relative.endsWith('.java'))
          || (relative.startsWith(RESOURCE_PREFIX) && relative.endsWith('.json'))),
      { maxFiles: maxFiles - files.length },
    )
    for (const relative of relatives) {
      if (files.length >= maxFiles) break
      const absolute = path.join(moduleDir, relative)
      const key = path.resolve(absolute)
      if (seenFiles.has(key)) continue
      seenFiles.add(key)
      files.push({ absolute, relative: `${prefix}${relative}` })
    }
  }
  const recipes: RecipeFile[] = []
  const unparseable: RecipeScan['unparseable'] = []
  const declaredTags = new Set<string>()
  const tagEntries: TagEntryFile[] = []
  const potions: PotionFile[] = []
  const potionUnparseable: RecipeScan['potionUnparseable'] = []
  const javaSources: string[] = []
  for (const file of files) {
    const relative = file.relative
    if (relative.endsWith('.java')) {
      const text = await readTextFile(file.absolute)
      if (text !== undefined) javaSources.push(text)
      continue
    }
    const tag = tagKeyOf(relative)
    if (tag !== undefined) declaredTags.add(tag)
    const tagKind = tagFolderKindOf(relative)
    if (tagKind !== undefined) {
      const text = await readTextFile(file.absolute)
      if (text !== undefined) {
        let payload: unknown
        try {
          payload = parseJsonLoose(text)
        } catch {
          // A malformed tag file is already the tag audit's problem, not this one;
          // it contributes no entries instead of a crash.
          payload = undefined
        }
        const names = collectTagValues(payload)
          .map((raw) => bareVanillaName(raw))
          .filter((name): name is string => name !== undefined)
        if (names.length > 0) tagEntries.push({ relative, kind: tagKind, names })
      }
    }
    if (POTION_PATH.test(relative)) {
      const potionText = await readTextFile(file.absolute)
      if (potionText === undefined) {
        potionUnparseable.push({ relative, reason: 'the file could not be read' })
        continue
      }
      let payload: unknown
      try {
        payload = parseJsonLoose(potionText)
      } catch (error) {
        potionUnparseable.push({ relative, reason: `the file is not valid JSON: ${(error as Error).message}` })
        continue
      }
      const named: string[] = []
      collectEffectIds(payload, named)
      const effectIds = [
        ...new Set(
          named
            .map((raw) => bareVanillaName(raw))
            .filter((name): name is string => name !== undefined),
        ),
      ]
      if (effectIds.length > 0) potions.push({ relative, effectIds })
      continue
    }
    if (!/\/(recipe|recipes)\//.test(relative)) continue
    const text = await readTextFile(file.absolute)
    if (text === undefined) {
      unparseable.push({ relative, reason: 'the file could not be read' })
      continue
    }
    const described = describeRecipe(relative, text)
    if (typeof described === 'string') unparseable.push({ relative, reason: described })
    else recipes.push(described)
  }
  return {
    recipes,
    unparseable,
    ownedIds: collectOwnedIds(javaSources),
    declaredTags,
    tagEntries,
    potions,
    potionUnparseable,
    scannedJava: javaSources.length,
    scannedRecipes: recipes.length + unparseable.length,
  }
}

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: { file?: string; line?: number; suggestion?: string } = {},
): ModuleFinding {
  return {
    severity,
    code,
    message,
    ...(extra.file === undefined ? {} : { file: extra.file }),
    ...(extra.line === undefined ? {} : { line: extra.line }),
    ...(extra.suggestion === undefined ? {} : { suggestion: extra.suggestion }),
  }
}

function chainMermaid(recipes: readonly RecipeFile[], modId: string, limit = 24): string {
  const lines: string[] = ['graph LR']
  const shown = recipes.filter((recipe) => recipe.resultId !== undefined).slice(0, limit)
  shown.forEach((recipe, index) => {
    const label = `${recipe.type.replace('minecraft:', '')}: ${recipe.resultCount}x ${recipe.resultId}`.replace(/"/g, "'")
    lines.push(`  r${index}["${label}"]`)
    for (const [inputIndex, input] of recipe.inputs.slice(0, 4).entries()) {
      const node = `i${index}_${inputIndex}`
      lines.push(`  ${node}["${input.replace(/"/g, "'")}"] --> r${index}`)
    }
  })
  if (shown.length === 0) lines.push(`  none["no recipes with a resolvable result in ${modId}"]`)
  return lines.join('\n')
}

export async function runRecipeAudit(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const root = args.root
  const profile = profileFor(args.target)
  const flavor = await detectFlavor(root)
  const modId = args.modId ?? (await detectModId(root)) ?? 'examplemod'
  const report = makeReport('recipe-audit', root, '', COPYRIGHT_NOTICE)
  if (signal?.aborted === true) throw new Error('Recipe audit was aborted before it started.')
  // 1.20.5 introduced `result.id`; before that the field is `result.item`.
  const floor = profile.mcVersion.localeCompare('1.20.5', undefined, { numeric: true }) >= 0 ? 1 : 0
  const scan = await scanProject(root, args.maxFiles ?? 20_000)

  if (scan.scannedRecipes === 0) {
    report.findings.push(
      finding('warning', 'RECIPE_NONE_FOUND',
        `no recipe JSON under ${RESOURCE_PREFIX}<namespace>/{recipe,recipes} or <module>/${RESOURCE_PREFIX}<namespace>/{recipe,recipes} in ${root}`, {
        suggestion: 'Check that the project keeps recipes under src/main/resources/data/<namespace>/recipe/ or <module>/src/main/resources/data/<namespace>/recipe/.',
      }),
    )
  }

  let deprecated = 0
  let unknownOwn = 0
  let unknownTag = 0
  let legacyFolder = 0
  let vanillaRefs = 0
  let vanillaUnknownId = 0
  let vanillaUnknownTag = 0
  let vanillaUnknownType = 0
  let vanillaTagEntries = 0
  let vanillaUnknownTagEntry = 0
  let vanillaEffectRefs = 0
  let vanillaUnknownEffect = 0
  const singular = profile.mcVersion.localeCompare('1.21', undefined, { numeric: true }) >= 0
  const registryKnown = scan.ownedIds.size > 0
  const snapshotLoad = args.vanillaIdsPath === undefined ? undefined : await loadVanillaSnapshot(args.vanillaIdsPath)
  const snapshot: VanillaSnapshot | undefined = snapshotLoad?.ok === true ? snapshotLoad.snapshot : undefined
  /** One finding per missing id, however many recipes name it. */
  const vanillaReported = new Set<string>()

  for (const recipe of scan.recipes) {
    if (floor === 1 && recipe.deprecatedResultItem) {
      deprecated += 1
      report.findings.push(
        finding('warning', 'RECIPE_DEPRECATED_RESULT_ITEM', `result.item is the pre-1.20.5 spelling; ${args.target} reads result.id`, {
          file: recipe.relative,
          suggestion: 'Rename the result field to "id" (and keep "count" alongside it).',
        }),
      )
    }
    if (floor === 0 && recipe.modernResultId) {
      report.findings.push(
        finding('warning', 'RECIPE_RESULT_ID_UNSUPPORTED', `result.id is the 1.20.5+ spelling; ${args.target} reads result.item`, {
          file: recipe.relative,
          suggestion: 'Rename the result field to "item" for this target, or move the recipe to a 1.20.5+ platform.',
        }),
      )
    }
    if (singular && recipe.directory === 'recipes') {
      legacyFolder += 1
      report.findings.push(
        finding('info', 'RECIPE_LEGACY_FOLDER', 'recipe folders are singular from 1.21 on; this file sits in the plural folder', {
          file: recipe.relative,
          suggestion: 'Move it under data/<namespace>/recipe/ so 1.21+ loads it.',
        }),
      )
    }
    for (const reference of recipe.references) {
      const parsed = parseRecipeId(reference)
      if (parsed === undefined) continue
      if (parsed.namespace === modId && registryKnown) {
        if (!parsed.tag && !scan.ownedIds.has(parsed.name)) {
          unknownOwn += 1
          report.findings.push(
            finding('warning', 'RECIPE_UNKNOWN_ID', `${reference} is in your namespace but no register("...") call declares it`, {
              file: recipe.relative,
              suggestion: 'Fix the id, or register the object before shipping the recipe.',
            }),
          )
        }
        if (parsed.tag && !scan.declaredTags.has(`${parsed.namespace}:${parsed.name}`)) {
          unknownTag += 1
          report.findings.push(
            finding('warning', 'RECIPE_UNKNOWN_TAG', `tag ${reference} has no file under data/${modId}/tags/`, {
              file: recipe.relative,
              suggestion: 'Add the tag JSON, or point the recipe at an item instead.',
            }),
          )
        }
      }
      if (parsed.namespace !== 'minecraft') continue
      vanillaRefs += 1
      if (snapshot === undefined) continue
      // A tag is checked against the tag list; an item or block reference needs
      // both lists, because a block id is only legal here as a block item.
      const kinds: VanillaKind[] = parsed.tag ? ['tag'] : ['item', 'block']
      const covered = kinds.filter((kind) => snapshotCovers(snapshot, kind))
      if (covered.length !== kinds.length) continue
      const key = `${parsed.tag ? '#' : ''}${parsed.name}`
      if (snapshotKnows(snapshot, covered, parsed.name) || vanillaReported.has(key)) continue
      vanillaReported.add(key)
      if (parsed.tag) {
        vanillaUnknownTag += 1
        report.findings.push(
          finding('warning', 'RECIPE_UNKNOWN_VANILLA_TAG', `#minecraft:${parsed.name} is not a tag in the vanilla snapshot (${snapshot.source})`, {
            file: recipe.relative,
            suggestion: 'Check the tag name against the version you build for; a tag vanilla does not define makes the recipe unloadable.',
          }),
        )
      } else {
        vanillaUnknownId += 1
        report.findings.push(
          finding('warning', 'RECIPE_UNKNOWN_VANILLA_ID', `minecraft:${parsed.name} is in neither the item nor the block list of the vanilla snapshot (${snapshot.source})`, {
            file: recipe.relative,
            suggestion: 'Fix the id, or generate a snapshot from the jar of the version you target.',
          }),
        )
      }
    }
    const typeId = parseRecipeId(recipe.type)
    if (
      typeId !== undefined &&
      typeId.namespace === 'minecraft' &&
      snapshot !== undefined &&
      snapshotCovers(snapshot, 'recipe_type') &&
      !snapshotKnows(snapshot, ['recipe_type'], typeId.name) &&
      !vanillaReported.has(`type:${typeId.name}`)
    ) {
      vanillaReported.add(`type:${typeId.name}`)
      vanillaUnknownType += 1
      report.findings.push(
        finding('warning', 'RECIPE_UNKNOWN_VANILLA_TYPE', `recipe type minecraft:${typeId.name} is not in the vanilla snapshot (${snapshot.source})`, {
          file: recipe.relative,
          suggestion: 'A recipe type the target version does not register makes the whole file fail to load.',
        }),
      )
    }
  }

  // Tag folders whose values are registry ids: an entity_type tag naming
  // `minecraft:zombie_man` is as broken as a recipe naming a missing item, and
  // the snapshot can answer for it once it carries the kind.
  for (const entry of scan.tagEntries) {
    vanillaTagEntries += entry.names.length
    if (snapshot === undefined) continue
    if (!snapshotCovers(snapshot, entry.kind)) continue
    for (const name of entry.names) {
      const key = `tag:${entry.kind}:${name}`
      if (snapshotKnows(snapshot, [entry.kind], name) || vanillaReported.has(key)) continue
      vanillaReported.add(key)
      vanillaUnknownTagEntry += 1
      report.findings.push(
        finding(
          'warning',
          'RECIPE_UNKNOWN_VANILLA_TAG_ENTRY',
          `${entry.kind} tag entry minecraft:${name} is not in the vanilla ${entry.kind} list of the snapshot (${snapshot.source})`,
          {
            file: entry.relative,
            suggestion: 'Fix the id, or regenerate the snapshot from the jar of the version you build for.',
          },
        ),
      )
    }
  }

  // Potions are the second place a mod writes a vanilla registry id. Only the
  // effect ids are checked; a potion that names no id (one built from a base
  // potion alone) contributes nothing and is not an error.
  for (const potion of scan.potions) {
    for (const name of potion.effectIds) {
      vanillaEffectRefs += 1
      if (snapshot === undefined) continue
      if (!snapshotCovers(snapshot, 'potion_effect')) continue
      const key = `effect:${name}`
      if (snapshotKnows(snapshot, ['potion_effect'], name) || vanillaReported.has(key)) continue
      vanillaReported.add(key)
      vanillaUnknownEffect += 1
      report.findings.push(
        finding(
          'warning',
          'RECIPE_UNKNOWN_VANILLA_EFFECT',
          `potion effect minecraft:${name} is not in the potion_effect list of the vanilla snapshot (${snapshot.source})`,
          {
            file: potion.relative,
            suggestion: 'Fix the effect id; a potion that names an effect the target does not register fails to load.',
          },
        ),
      )
    }
  }

  for (const bad of [...scan.unparseable, ...scan.potionUnparseable]) {
    report.findings.push(
      finding('warning', 'RECIPE_UNPARSEABLE', bad.reason, { file: bad.relative, suggestion: 'Fix the JSON; a malformed recipe or potion is dropped silently at runtime.' }),
    )
  }

  if (!registryKnown && scan.scannedJava > 0) {
    report.findings.push(
      finding('info', 'RECIPE_REGISTRY_UNSCANNED', 'no register("...") call was found, so ids in your namespace were not checked', {
        suggestion: 'Registration helpers other than register("...") are invisible to this scan.',
      }),
    )
  }

  if (snapshotLoad !== undefined && snapshotLoad.ok === false) {
    report.findings.push(
      finding('warning', 'RECIPE_VANILLA_SNAPSHOT_UNREADABLE', `vanillaIdsPath was ignored: ${snapshotLoad.reason}`, {
        suggestion: 'Point vanillaIdsPath at the JSON written by node scripts/gen-vanilla-ids.mjs; the rest of the audit still ran.',
      }),
    )
  }
  if (snapshot === undefined && (vanillaRefs > 0 || vanillaTagEntries > 0 || vanillaEffectRefs > 0)) {
    const tagged = vanillaTagEntries > 0 ? ` and ${vanillaTagEntries} tag entr(y/ies)` : ''
    const effects = vanillaEffectRefs > 0 ? ` and ${vanillaEffectRefs} potion effect id(s)` : ''
    report.findings.push(
      finding('info', 'RECIPE_VANILLA_UNCHECKED', `${vanillaRefs} minecraft: reference(s)${tagged}${effects} were not checked: no vanilla snapshot was supplied`, {
        suggestion: 'Run node scripts/gen-vanilla-ids.mjs <client.jar> and pass the result as vanillaIdsPath to check them.',
      }),
    )
  }
  if (snapshot !== undefined) {
    report.findings.push(
      finding('info', 'RECIPE_VANILLA_COVERAGE', `vanilla snapshot (${snapshot.source}) covers ${describeCoverage(snapshot)}; other vanilla kinds were not checked`),
    )
    if (snapshot.version !== undefined && snapshot.version !== profile.mcVersion) {
      report.findings.push(
        finding('info', 'RECIPE_VANILLA_SNAPSHOT_STALE', `the snapshot was taken from Minecraft ${snapshot.version} but the target is ${profile.mcVersion}`, {
          suggestion: 'Ids move between versions; regenerate the snapshot from the jar you actually build against.',
        }),
      )
    }
  }

  const vanillaUnknown = vanillaUnknownId + vanillaUnknownTag + vanillaUnknownType + vanillaUnknownTagEntry + vanillaUnknownEffect
  const duplicates = duplicateCount(scan.recipes)
  const clean = deprecated === 0 && unknownOwn === 0 && unknownTag === 0 && vanillaUnknown === 0 && duplicates.length === 0
  if (clean && scan.scannedRecipes > 0) {
    report.findings.push(finding('info', 'RECIPE_CLEAN', `${scan.scannedRecipes} recipe file(s) match the ${args.target} format`))
  }
  for (const duplicate of duplicates) {
    report.findings.push(
      finding('warning', 'RECIPE_ID_COLLISION', `${duplicate} is produced by more than one recipe file`, {
        suggestion: 'Two recipes for one output is legal but often a copy-paste leftover; keep the intended one.',
      }),
    )
  }
  if (flavor.loader !== undefined && flavor.loader !== profile.loader) {
    report.findings.push(
      finding('info', 'RECIPE_LOADER_MISMATCH', `the project looks like a ${flavor.loader} mod but target is ${args.target}`, {
        suggestion: 'Recipe JSON is loader-independent, so this only matters for the rest of the build.',
      }),
    )
  }

  const vanillaSummary = snapshot === undefined ? '' : `, ${vanillaUnknown} unknown vanilla id(s) of ${vanillaRefs} checked`
  const potionSummary = scan.potions.length > 0 || vanillaEffectRefs > 0 ? `, ${scan.potions.length} potion file(s) / ${vanillaEffectRefs} effect id(s)` : ''
  report.summary = `${scan.scannedRecipes} recipe file(s)${potionSummary}, ${deprecated} pre-1.20.5 result field(s), ${unknownOwn} unknown id(s), ${unknownTag} unknown tag(s) for ${args.target}${vanillaSummary}`
  report.data = {
    target: args.target,
    modId,
    recipes: scan.scannedRecipes,
    deprecated,
    unknownOwn,
    unknownTag,
    legacyFolder,
    knownIds: scan.ownedIds.size,
    declaredTags: scan.declaredTags.size,
    vanilla: {
      checked: snapshot !== undefined,
      source: snapshot?.source,
      version: snapshot?.version,
      covers: snapshot === undefined ? [] : snapshot.kinds,
      references: vanillaRefs,
      tagEntries: vanillaTagEntries,
      potionFiles: scan.potions.length,
      effectReferences: vanillaEffectRefs,
      unknownIds: vanillaUnknownId,
      unknownTags: vanillaUnknownTag,
      unknownTypes: vanillaUnknownType,
      unknownTagEntries: vanillaUnknownTagEntry,
      unknownEffects: vanillaUnknownEffect,
      unreadable: snapshotLoad !== undefined && snapshotLoad.ok === false ? snapshotLoad.reason : undefined,
    },
    mermaid: chainMermaid(scan.recipes, modId),
    tables: [
      {
        title: 'Recipes',
        headers: ['File', 'Type', 'Result'],
        rows: scan.recipes
          .slice(0, 40)
          .map((recipe) => [displayResourcePath(recipe.relative), recipe.type, `${recipe.resultCount}x ${recipe.resultId ?? '?'}`]),
      },
      {
        title: 'Tags referenced',
        headers: ['Tag', 'Declared'],
        rows: [...new Set(scan.recipes.flatMap((recipe) => recipe.references))]
          .filter((reference) => reference.startsWith('#') || parseRecipeId(reference)?.tag === true)
          .slice(0, 40)
          .map((reference) => {
            const parsed = parseRecipeId(reference)
            const key = parsed === undefined ? reference : `${parsed.namespace}:${parsed.name}`
            return [reference, scan.declaredTags.has(key) ? 'yes' : 'no']
          }),
      },
      ...(scan.potions.length === 0
        ? []
        : [
            {
              title: 'Potions',
              headers: ['File', 'Effect ids', 'Unknown'],
              rows: scan.potions.slice(0, 40).map((potion) => {
                const unknown =
                  snapshot === undefined || !snapshotCovers(snapshot, 'potion_effect')
                    ? '-'
                    : String(potion.effectIds.filter((name) => !snapshotKnows(snapshot, ['potion_effect'], name)).length)
                return [displayResourcePath(potion.relative), potion.effectIds.join(', '), unknown]
              }),
            },
          ]),
    ],
    highlights: [
      { label: 'Target format', detail: singular ? '1.21+ (singular folders, result.id)' : '1.20.5 legacy layout allowed', severity: 'info' },
      { label: 'Deprecated fields', detail: `${deprecated} file(s) still use result.item`, severity: deprecated > 0 ? 'warning' : 'info' },
      { label: 'Unresolved ids', detail: `${unknownOwn} id(s) not declared by any register(\"...\") call`, severity: unknownOwn > 0 ? 'warning' : 'info' },
      {
        label: 'Vanilla snapshot',
        detail:
          snapshot === undefined
            ? vanillaRefs > 0
              ? `${vanillaRefs} minecraft: reference(s) not checked`
              : 'not needed: no minecraft: reference'
            : `${describeCoverage(snapshot)}${snapshot.version === undefined ? '' : ` from ${snapshot.version}`}, ${vanillaUnknown} unknown`,
        severity: vanillaUnknown > 0 ? 'warning' : 'info',
      },
      ...(scan.potions.length === 0 && vanillaEffectRefs === 0
        ? []
        : [
            {
              label: 'Potions',
              detail:
                snapshot === undefined
                  ? `${scan.potions.length} file(s), ${vanillaEffectRefs} effect id(s) not checked`
                  : `${scan.potions.length} file(s), ${vanillaEffectRefs} effect id(s), ${vanillaUnknownEffect} unknown`,
              severity: vanillaUnknownEffect > 0 ? 'warning' : 'info',
            },
          ]),
    ],
  }
  report.nextSteps.push(`Re-run after fixing the flagged files; a recipe that fails to parse is skipped at runtime without a visible error.`)
  return applyReportTier(finishReport(report), args.reportTier)
}

/** Result ids produced more than once — usually a copy-paste leftover. */
export function duplicateCount(recipes: readonly RecipeFile[]): string[] {
  const seen = new Map<string, number>()
  for (const recipe of recipes) {
    if (recipe.resultId === undefined) continue
    seen.set(recipe.resultId, (seen.get(recipe.resultId) ?? 0) + 1)
  }
  return [...seen.entries()].filter(([, count]) => count > 1).map(([id]) => id).sort()
}
