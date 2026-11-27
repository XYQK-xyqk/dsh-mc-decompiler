/**
 * Refmap name equivalence.
 *
 * A refmap records, for every mixin member the author referenced, the same
 * member under the other mapping set the jar was built against. Two mods can
 * therefore name the very same target method differently — `method_5773` in one
 * jar, `tick` in another — and a comparison that matches on the literal text
 * misses the collision.
 *
 * This module turns those recorded pairs into equivalence classes and normalises
 * a name to its class representative, so equality comparisons stay valid no
 * matter which mapping set each jar used. Nothing here guesses: only names the
 * refmap actually pairs are treated as equal, and a jar without a refmap simply
 * yields an empty table.
 */

import { isTable, parseJsonLoose } from '../util/text.js'
import type { ZipArchive } from './zip.js'

/** Names that a refmap proved to be the same thing. */
export interface RefmapTable {
  /** Refmap entry names that contributed pairs. */
  entries: string[]
  /** How many name pairs were recorded. */
  pairs: number
  warnings: string[]
  /** Class internal name -> equivalence-class representative. */
  classes: Map<string, string>
  /** Member name -> equivalence-class representative. */
  members: Map<string, string>
}

export function emptyRefmap(): RefmapTable {
  return { entries: [], pairs: 0, warnings: [], classes: new Map(), members: new Map() }
}

/** A tiny union-find over strings, keeping the smallest name as representative. */
class Classes {
  private readonly parent = new Map<string, string>()

  find(name: string): string {
    const parent = this.parent.get(name)
    if (parent === undefined || parent === name) return name
    const root = this.find(parent)
    this.parent.set(name, root)
    return root
  }

  union(left: string, right: string): boolean {
    const a = this.find(left)
    const b = this.find(right)
    if (a === b) return false
    // Deterministic representative: the lexicographically smaller name wins, so
    // every jar reaches the same answer regardless of which pair was seen first.
    if (a < b) this.parent.set(b, a)
    else this.parent.set(a, b)
    return true
  }

  get size(): number {
    return this.parent.size
  }

  export(): Map<string, string> {
    const result = new Map<string, string>()
    for (const name of this.parent.keys()) result.set(name, this.find(name))
    return result
  }
}

/** The class part of a JVM descriptor, `Lnet/minecraft/class_1309;` -> the name. */
function classTokenOf(text: string): string | undefined {
  const match = /L([A-Za-z0-9_$/]+);/.exec(text)
  return match === null ? undefined : match[1]
}

/**
 * The member part of a descriptor, `...;method_5773(I)V` -> `method_5773`.
 * A bare name is returned as-is, which is how refmaps sometimes store fields.
 */
function memberTokenOf(text: string): string | undefined {
  const trimmed = text.trim()
  const cut = trimmed.indexOf(';')
  if (cut >= 0) {
    const rest = trimmed.slice(cut + 1)
    const name = rest.slice(0, rest.indexOf('(') < 0 ? rest.length : rest.indexOf('('))
    const cleaned = name.replace(/[[].*$/, '').trim()
    return cleaned === '' ? undefined : cleaned
  }
  const open = trimmed.indexOf('(')
  const name = open < 0 ? trimmed : trimmed.slice(0, open)
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : undefined
}

export interface LoadRefmapOptions {
  /** Refmap entry names to read; when omitted every `*refmap*.json` is tried. */
  entries?: readonly string[]
  signal?: AbortSignal
}

/**
 * Read the refmaps a jar carries and fold their pairs into one table.
 *
 * Both shapes seen in the wild are handled: the standard `mappings` table and
 * the `data.<namespace>.mappings` block. Only pairs that actually appear are
 * recorded, so a jar with no refmap yields an empty table instead of a guess.
 */
export async function loadRefmap(archive: ZipArchive, options: LoadRefmapOptions = {}): Promise<RefmapTable> {
  const table = emptyRefmap()
  const classNames = new Classes()
  const memberNames = new Classes()

  const candidates = options.entries === undefined
    ? archive.entries.filter((entry) => !entry.isDirectory && /refmap.*\.json$/i.test(entry.name)).map((entry) => entry.name)
    : [...options.entries]

  for (const entryName of candidates) {
    if (options.signal?.aborted === true) break
    if (!archive.has(entryName)) {
      table.warnings.push(`refmap ${entryName} is missing from the jar`)
      continue
    }
    let text: string | undefined
    try {
      text = await archive.readText(entryName)
    } catch (error) {
      table.warnings.push(`cannot read refmap ${entryName}: ${(error as Error).message}`)
      continue
    }
    if (text === undefined) continue

    let json: unknown
    try {
      json = parseJsonLoose(text)
    } catch (error) {
      table.warnings.push(`cannot parse refmap ${entryName}: ${(error as Error).message}`)
      continue
    }
    if (!isTable(json)) {
      table.warnings.push(`refmap ${entryName} does not contain a JSON object`)
      continue
    }

    const blocks: Array<[string, Record<string, unknown>]> = []
    const plain = isTable(json.mappings) ? json.mappings : undefined
    if (plain !== undefined) blocks.push(['mappings', plain])
    if (isTable(json.data)) {
      for (const [namespace, value] of Object.entries(json.data)) {
        if (!isTable(value)) continue
        const mappings = isTable(value.mappings) ? value.mappings : undefined
        if (mappings !== undefined) blocks.push([`data.${namespace}.mappings`, mappings])
      }
    }

    let before = table.pairs
    for (const [blockName, mappings] of blocks) {
      // Inside `mappings` the keys are the mixin's own member names, which are
      // unrelated to the target's names — only nested descriptor tables pair
      // things. A descriptor-shaped key tells the two apart.
      const descriptorKeys = Object.keys(mappings).some((key) => key.includes(';') || key.includes('('))
      if (blockName === 'mappings' && !descriptorKeys) continue

      for (const [key, value] of Object.entries(mappings)) {
        const fields: string[] = []
        if (isTable(value)) {
          for (const nested of Object.values(value)) if (typeof nested === 'string') fields.push(nested)
        } else if (typeof value === 'string') {
          fields.push(value)
        }
        const keyClass = classTokenOf(key)
        const keyMember = memberTokenOf(key)
        for (const field of fields) {
          const valueClass = classTokenOf(field)
          const valueMember = memberTokenOf(field)
          if (keyClass !== undefined && valueClass !== undefined && keyClass !== valueClass) {
            if (classNames.union(keyClass, valueClass)) table.pairs += 1
          }
          if (keyMember !== undefined && valueMember !== undefined && keyMember !== valueMember) {
            if (memberNames.union(keyMember, valueMember)) table.pairs += 1
          }
        }
      }
    }
    if (table.pairs > before) table.entries.push(entryName)
  }

  table.classes = classNames.export()
  table.members = memberNames.export()
  return table
}

/** Normalise a class name (internal or dotted) to its equivalence representative. */
export function normalizeClassName(raw: string, table: RefmapTable): { value: string; mapped: boolean } {
  if (table.classes.size === 0 || raw === '') return { value: raw, mapped: false }
  const internal = raw.replace(/\./g, '/')
  const representative = table.classes.get(internal)
  if (representative === undefined) return { value: raw, mapped: false }
  return { value: representative, mapped: representative !== internal }
}

/**
 * Normalise a hook member — `tick`, `tick(Z)V`, `MethodName` or a descriptor —
 * while keeping the descriptor tail, so `method_5773(Z)V` and `tick(Z)V` meet.
 */
export function normalizeMemberName(raw: string, table: RefmapTable): { value: string; mapped: boolean } {
  const trimmed = raw.trim()
  if (trimmed === '' || table.members.size === 0) return { value: raw, mapped: false }
  const open = trimmed.indexOf('(')
  const name = open < 0 ? trimmed : trimmed.slice(0, open)
  const tail = open < 0 ? '' : trimmed.slice(open)
  const representative = table.members.get(name)
  if (representative === undefined) return { value: raw, mapped: false }
  return { value: `${representative}${tail}`, mapped: representative !== name }
}

/**
 * Normalise a whole member reference such as `Lcom/example/Target;tick()V`,
 * rewriting both the owner class and the member through the table while
 * keeping the shape intact.
 */
export function normalizeReference(raw: string, table: RefmapTable): { value: string; mapped: boolean } {
  const trimmed = raw.trim()
  if (trimmed === '') return { value: raw, mapped: false }
  const ownerMatch = /^(L?)([A-Za-z0-9_$/]+);(.*)$/.exec(trimmed)
  if (ownerMatch === null) {
    const member = normalizeMemberName(trimmed, table)
    return member
  }
  const [, prefix, owner, rest] = ownerMatch
  const ownerKey = normalizeClassName(owner, table)
  const memberKey = normalizeMemberName(rest, table)
  const mapped = ownerKey.mapped || memberKey.mapped
  if (!mapped) return { value: raw, mapped: false }
  return { value: `${prefix}${ownerKey.value};${memberKey.value}`, mapped: true }
}

/** A table folded from several jars, plus what the fold changed. */
export interface MergedRefmap extends RefmapTable {
  /** How many tables were folded in. */
  tables: number
  /** Names whose representative moved because another jar's refmap knew more. */
  crossLinked: number
}

/**
 * Fold several jars' refmaps into one equivalence relation.
 *
 * A jar only knows the pairs its own refmap recorded. Comparing two jars with
 * each jar's own table therefore leaves a name unmatched the moment one of them
 * carries no refmap at all: jar A records that `tick` and `method_5773` are the
 * same member, jar B simply wrote `tick`, and a literal comparison between
 * `method_5773` and `tick` finds nothing. Normalising both sides through the
 * merged table is what makes the two meet.
 *
 * Only recorded pairs are unioned, so the merge cannot invent an equivalence —
 * a jar without a refmap contributes nothing and still gains the other jar's
 * pairs when its names are looked up.
 */
export function mergeRefmaps(tables: readonly RefmapTable[]): MergedRefmap {
  const classes = new Classes()
  const members = new Classes()
  const merged: MergedRefmap = { ...emptyRefmap(), tables: tables.length, crossLinked: 0 }
  const entries = new Set<string>()
  const warnings = new Set<string>()
  for (const table of tables) {
    merged.pairs += table.pairs
    for (const entry of table.entries) entries.add(entry)
    for (const warning of table.warnings) warnings.add(warning)
    for (const [name, representative] of table.classes) classes.union(name, representative)
    for (const [name, representative] of table.members) members.union(name, representative)
  }
  merged.entries = [...entries]
  merged.warnings = [...warnings]
  merged.classes = classes.export()
  merged.members = members.export()
  // A name that no longer answers to its own table's representative was matched
  // against another jar's mapping set; that is the merge doing its job.
  for (const table of tables) {
    for (const [name, representative] of table.classes) {
      const result = merged.classes.get(name)
      if (result !== undefined && result !== representative) merged.crossLinked += 1
    }
    for (const [name, representative] of table.members) {
      const result = merged.members.get(name)
      if (result !== undefined && result !== representative) merged.crossLinked += 1
    }
  }
  return merged
}

/** One line for a report note. */
export function describeRefmap(table: RefmapTable): string {
  if (table.pairs === 0) return 'no refmap name pairs were usable'
  return `refmap supplied ${table.pairs} name pair(s) from ${table.entries.length} file(s)`
}