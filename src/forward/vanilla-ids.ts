/**
 * Vanilla id snapshots for `recipe-audit`.
 *
 * `recipe-audit` checks ids in the project's own namespace against the
 * `register("...")` calls it can read. It cannot do the same for `minecraft:`
 * ids: the vanilla registries live inside the client jar, which is usually not
 * on the machine running the audit and cannot be downloaded here. A snapshot
 * distils the ids out of a jar the user already owns — see
 * `scripts/gen-vanilla-ids.mjs` — so the same check can run against vanilla.
 *
 * The snapshot is data, never code: no jar is opened at audit time, nothing is
 * extracted and nothing is redistributed. Names are stored without a namespace,
 * because everything in a snapshot is `minecraft:` by definition.
 *
 * Coverage is part of the contract. A kind the snapshot does not carry is
 * reported as *not checked*, never as clean — an empty list is treated as "not
 * covered" rather than "nothing exists", so a half-built snapshot cannot turn
 * every vanilla id in a project into a warning.
 */

import { readFile } from 'node:fs/promises'

/**
 * The vanilla registries a data file can name. The first four are what a recipe
 * reads; the last three are what a tag file reads (an `entity_type` or
 * `enchantment` tag lists registry ids, not items).
 */
export type VanillaKind = 'item' | 'block' | 'tag' | 'recipe_type' | 'entity' | 'enchantment' | 'potion_effect'

/** Kinds in the order coverage is reported. */
export const VANILLA_KINDS: readonly VanillaKind[] = [
  'item',
  'block',
  'tag',
  'recipe_type',
  'entity',
  'enchantment',
  'potion_effect',
]

/** Snapshot key that carries each kind. */
const KIND_KEYS: Readonly<Record<VanillaKind, string>> = {
  item: 'items',
  block: 'blocks',
  tag: 'tags',
  recipe_type: 'recipe_types',
  entity: 'entities',
  enchantment: 'enchantments',
  potion_effect: 'potion_effects',
}

/** A bare Minecraft resource name: lowercase letters, digits, `_`, `-`, `.`, `/`. */
const NAME_PATTERN = /^[a-z0-9_./-]+$/

/**
 * A registry id has no separators: `zombie`, `sharpness`, `iron_ingot`. The
 * language file, by contrast, hangs suffixes off the same prefix —
 * `entity.minecraft.villager.farmer`, `enchantment.minecraft.sharpness.desc`,
 * `item.minecraft.tipped_arrow.effect.poison` — and those are labels, not ids.
 * Requiring a bare name keeps that noise out of every list read from the lang file.
 */
const REGISTRY_NAME_PATTERN = /^[a-z0-9_]+$/

export interface VanillaSnapshot {
  /** Free-text origin the generator recorded, echoed into the report. */
  source: string
  /** Minecraft version the ids were taken from, when the generator knew it. */
  version?: string
  /** Kinds this snapshot can actually answer for: non-empty id lists only. */
  kinds: VanillaKind[]
  /** kind → the bare names it covers. */
  ids: Map<VanillaKind, Set<string>>
}

export type VanillaSnapshotLoad = { ok: true; snapshot: VanillaSnapshot } | { ok: false; reason: string }

/** `minecraft:iron_ingot`, `IRON_INGOT` → `iron_ingot`; `mod:thing` → undefined. */
export function bareVanillaName(raw: string): string | undefined {
  const trimmed = raw.trim().toLowerCase()
  if (trimmed.length === 0) return undefined
  const colon = trimmed.indexOf(':')
  if (colon >= 0) {
    if (trimmed.slice(0, colon) !== 'minecraft') return undefined
    const name = trimmed.slice(colon + 1)
    return NAME_PATTERN.test(name) ? name : undefined
  }
  return NAME_PATTERN.test(trimmed) ? trimmed : undefined
}

function readKind(payload: Record<string, unknown>, kind: VanillaKind): Set<string> | undefined {
  const raw = payload[KIND_KEYS[kind]]
  if (!Array.isArray(raw)) return undefined
  const names = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const name = bareVanillaName(item)
    if (name !== undefined) names.add(name)
  }
  // An empty list means "the generator found nothing", not "vanilla has none":
  // treating it as coverage would flag every id in the project.
  return names.size === 0 ? undefined : names
}

/** Parse a snapshot file's text. Never throws — a bad snapshot is a finding, not a crash. */
export function parseVanillaSnapshot(text: string): VanillaSnapshotLoad {
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'the snapshot is not valid JSON' }
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'the snapshot must be a JSON object' }
  }
  const table = payload as Record<string, unknown>
  const ids = new Map<VanillaKind, Set<string>>()
  for (const kind of VANILLA_KINDS) {
    const names = readKind(table, kind)
    if (names !== undefined) ids.set(kind, names)
  }
  if (ids.size === 0) {
    return {
      ok: false,
      reason: `the snapshot carries no non-empty id list (expected any of: ${VANILLA_KINDS.map((kind) => KIND_KEYS[kind]).join(', ')})`,
    }
  }
  const source = typeof table.source === 'string' && table.source.trim().length > 0 ? table.source.trim() : 'unknown source'
  const version = typeof table.version === 'string' && table.version.trim().length > 0 ? table.version.trim() : undefined
  const kinds = VANILLA_KINDS.filter((kind) => ids.has(kind))
  return { ok: true, snapshot: { source, version, kinds, ids } }
}

/** Read `vanillaIdsPath`. A missing or unreadable file is reported, never thrown. */
export async function loadVanillaSnapshot(filePath: string): Promise<VanillaSnapshotLoad> {
  let text: string
  try {
    text = await readFile(filePath, 'utf8')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: `could not read ${filePath}: ${reason}` }
  }
  return parseVanillaSnapshot(text)
}

/** Does the snapshot answer for this kind? */
export function snapshotCovers(snapshot: VanillaSnapshot, kind: VanillaKind): boolean {
  return snapshot.ids.has(kind)
}

/**
 * Is `name` known to any of `kinds`? Callers only ask about covered kinds, so an
 * answer of `false` means "covered, and this id is not in it".
 */
export function snapshotKnows(snapshot: VanillaSnapshot, kinds: readonly VanillaKind[], name: string): boolean {
  for (const kind of kinds) {
    const names = snapshot.ids.get(kind)
    if (names !== undefined && names.has(name)) return true
  }
  return false
}

/** `item, block` — the coverage line the report prints. */
export function describeCoverage(snapshot: VanillaSnapshot): string {
  return snapshot.kinds.join(', ')
}

/**
 * The two operations a vanilla jar has to offer to build a snapshot: its entry
 * names, and the text of one small entry. `ZipArchive` satisfies this, and a
 * test can satisfy it with a plain map.
 */
export interface VanillaJarReader {
  readonly entries: readonly { name: string; isDirectory?: boolean }[]
  readText(name: string): Promise<string | undefined>
}

/** The JSON the generator writes and `vanillaIdsPath` reads. */
export interface VanillaSnapshotFile {
  format: 1
  version?: string
  source: string
  items: string[]
  blocks: string[]
  tags: string[]
  recipe_types: string[]
  entities: string[]
  enchantments: string[]
  potion_effects: string[]
}

/** Tankard guards: a jar is data, so a hostile or broken one must not stall the generator. */
const MAX_RECIPE_FILES = 4000

const TAG_ENTRY = /^data\/minecraft\/tags\/(item|items|block|blocks)\/(.+)\.json$/
const RECIPE_ENTRY = /^data\/minecraft\/recipes?\/.+\.json$/

/**
 * Language-file prefixes that stand in for a registry, in the order the kinds are
 * reported. The lang file is the only complete list of these names inside a
 * client jar that can be read without starting the game.
 */
const LANG_KINDS: ReadonlyArray<{ prefix: string; kind: VanillaKind }> = [
  { prefix: 'item.minecraft.', kind: 'item' },
  { prefix: 'block.minecraft.', kind: 'block' },
  { prefix: 'entity.minecraft.', kind: 'entity' },
  { prefix: 'enchantment.minecraft.', kind: 'enchantment' },
  { prefix: 'effect.minecraft.', kind: 'potion_effect' },
]

function addIfName(set: Set<string>, raw: string): void {
  if (NAME_PATTERN.test(raw)) set.add(raw)
}

function addRegistryName(set: Set<string>, raw: string): void {
  if (REGISTRY_NAME_PATTERN.test(raw)) set.add(raw)
}

/**
 * Fold a vanilla client jar into the id lists a snapshot needs.
 *
 * - items, blocks, entities, enchantments and potion effects all come from the
 *   language file's `item.minecraft.*`, `block.minecraft.*`, `entity.minecraft.*`,
 *   `enchantment.minecraft.*` and `effect.minecraft.*` keys — the only complete
 *   list of vanilla names that exists in the archive without running the game;
 * - tags come from the entry names under `data/minecraft/tags/{item,block}/`;
 * - recipe types are read out of the shipped recipe files, which newer versions
 *   no longer carry — an empty list means *not covered*, not "none exist".
 *
 * Nothing here decompiles anything: entry names and three kinds of small JSON
 * are all that is read.
 */
export async function snapshotFromJar(jar: VanillaJarReader, label: string): Promise<VanillaSnapshotLoad> {
  const langIds = new Map<VanillaKind, Set<string>>()
  const tags = new Set<string>()
  const recipeTypes = new Set<string>()

  for (const entry of jar.entries) {
    if (entry.isDirectory === true) continue
    const tagMatch = TAG_ENTRY.exec(entry.name)
    if (tagMatch !== null) addIfName(tags, tagMatch[2] as string)
  }

  const lang = await jar.readText('assets/minecraft/lang/en_us.json')
  if (lang !== undefined) {
    try {
      const parsed: unknown = JSON.parse(lang)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const key of Object.keys(parsed as Record<string, unknown>)) {
          for (const { prefix, kind } of LANG_KINDS) {
            if (!key.startsWith(prefix)) continue
            let names = langIds.get(kind)
            if (names === undefined) {
              names = new Set<string>()
              langIds.set(kind, names)
            }
            addRegistryName(names, key.slice(prefix.length))
            break
          }
        }
      }
    } catch {
      // A language file that will not parse leaves items/blocks uncovered; the
      // coverage list in the snapshot says so instead of guessing.
    }
  }

  const recipeEntries = jar.entries.filter((entry) => entry.isDirectory !== true && RECIPE_ENTRY.test(entry.name)).slice(0, MAX_RECIPE_FILES)
  for (const entry of recipeEntries) {
    const text = await jar.readText(entry.name)
    if (text === undefined) continue
    try {
      const parsed: unknown = JSON.parse(text)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      const type = (parsed as Record<string, unknown>).type
      if (typeof type !== 'string') continue
      const name = bareVanillaName(type)
      if (name !== undefined) recipeTypes.add(name)
    } catch {
      // Unparseable recipe: it contributes no type, which is the honest outcome.
    }
  }

  let version: string | undefined
  const versionText = await jar.readText('version.json')
  if (versionText !== undefined) {
    try {
      const parsed: unknown = JSON.parse(versionText)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const id = (parsed as Record<string, unknown>).id
        if (typeof id === 'string' && id.trim().length > 0) version = id.trim()
      }
    } catch {
      // No id: the report will say the snapshot has no version.
    }
  }

  const ids = new Map<VanillaKind, Set<string>>()
  for (const [kind, names] of langIds) {
    if (names.size > 0) ids.set(kind, names)
  }
  if (tags.size > 0) ids.set('tag', tags)
  if (recipeTypes.size > 0) ids.set('recipe_type', recipeTypes)
  if (ids.size === 0) {
    return {
      ok: false,
      reason: `${label} carries no vanilla ids (no language file, no tag entries and no recipe types) — is it a Minecraft client jar?`,
    }
  }
  const kinds = VANILLA_KINDS.filter((kind) => ids.has(kind))
  return { ok: true, snapshot: { source: label, version, kinds, ids } }
}

/** Render a snapshot back to the file shape the generator writes. */
export function snapshotFileFrom(snapshot: VanillaSnapshot): VanillaSnapshotFile {
  const list = (kind: VanillaKind): string[] => [...(snapshot.ids.get(kind) ?? [])].sort()
  const file: VanillaSnapshotFile = {
    format: 1,
    source: snapshot.source,
    items: list('item'),
    blocks: list('block'),
    tags: list('tag'),
    recipe_types: list('recipe_type'),
    entities: list('entity'),
    enchantments: list('enchantment'),
    potion_effects: list('potion_effect'),
  }
  if (snapshot.version !== undefined) file.version = snapshot.version
  return file
}
