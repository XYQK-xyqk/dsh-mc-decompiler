/**
 * Mapping tables: download, parse and chain the deobfuscation maps published
 * for a Minecraft version.
 *
 * Formats supported:
 *  - ProGuard (`official -> obfuscated`), what Mojang publishes per version;
 *  - TSRG / TSRG2, what Forge's `mcp_config` archive ships (`joined.tsrg`);
 *  - TINY v1/v2, what Fabric intermediary and yarn ship;
 *  - MCP CSV name aliases (`field_1234_a` -> `world`), chained onto TSRG.
 *
 * Every table is normalized to *obfuscated -> readable*, in internal slash
 * form, because that is the direction we need when rendering class names.
 */

import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { DecompileError } from './errors.js'
import { ZipArchive } from './zip.js'

/* -------------------------------------------------------------------------- */
/* types                                                                      */
/* -------------------------------------------------------------------------- */

export type MappingSource = 'mojang' | 'srg' | 'intermediary' | 'yarn' | 'file'
export type MappingFormat = 'proguard' | 'tsrg' | 'tiny' | 'csv'

export interface MappingTable {
  source: MappingSource
  format: MappingFormat
  mcVersion?: string
  /** Where the data came from: a URL, a local path, or a composite label. */
  origin: string
  /** obf internal name -> readable internal name. */
  classes: Map<string, string>
  /**
   * Alternate keys that also resolve to the same readable class name. Fabric
   * refmaps point at *intermediary* names (`net/minecraft/class_310`) while the
   * tiny table is keyed by official names (`a`), so both spellings must hit.
   */
  aliases: Map<string, string>
  /** `${ownerObf}.${memberObf}` -> readable member name. */
  fields: Map<string, string>
  methods: Map<string, string>
  /**
   * Alternate member keys, the member-side counterpart of [`aliases`]: a chained
   * table keeps its base spelling in `fields`/`methods` (Mojang `official`, so
   * `a.a`), while a decompiled jar references the middle spelling
   * (`net/minecraft/class_329.method_1234`). Without these, member names stay
   * `method_1234` in every Fabric source even though the table knows `tick`.
   */
  fieldAliases?: Map<string, string>
  methodAliases?: Map<string, string>
  /**
   * `${ownerObf}.${obf}${descriptor}` -> readable name, for methods only.
   * Obfuscated names are not unique per class, so this is the key that can
   * actually compose a TSRG `obf -> SRG` table with Mojang `obf -> named`.
   */
  methodDescriptors?: Map<string, string>
  stats: { classes: number; fields: number; methods: number }
  /**
   * sha256 of the mapping text this table was parsed from, joined with the
   * digests of anything it was composed with (`a+b`).
   *
   * Two different files parse into tables with the same class count, so a cache
   * key built from the source label and the counters cannot tell them apart:
   * pointing `mappingsPath` at another table, or refreshing a cached download,
   * would hit the entry the previous table produced. The task cache keys on this
   * instead.
   */
  digest?: string
  /**
   * Non-fatal degradation, e.g. "Mojang mappings are unavailable for this
   * version, so Forge jars keep SRG member names". Surfaced in the report's
   * warnings instead of failing the run.
   */
  warning?: string
}

export interface LoadMappingsOptions {
  source: MappingSource
  mcVersion?: string
  /** Required when `source` is `file`: a .txt/.tsrg/.tiny file, or a zip/jar containing one. */
  path?: string
  /** Ignore cached downloads. */
  refresh?: boolean
  cacheDir?: string
  /** Delete cache files untouched for this many days (0 = keep). */
  cacheMaxAgeDays?: number
  /** Soft cap for the cache directory, in bytes (0 = no cap). */
  cacheMaxBytes?: number
  signal?: AbortSignal
}

const DEFAULT_CACHE_DIR = path.join(os.homedir(), '.dsh', 'cache', 'dsh-mc-decompiler', 'mappings')
const VERSION_PATTERN = /^\d+\.\d+(?:\.\d+)?$/
/**
 * Yarn's `mappings/mappings.tiny` is ~6.4 MB, well past the 4 MiB default the
 * archive reader keeps for "is this a text file at all" checks. Mapping tables
 * are the one place where a huge text entry is expected, so allow it here.
 */
const MAPPINGS_TEXT_LIMIT = 64 * 1024 * 1024

/* -------------------------------------------------------------------------- */
/* table helpers                                                              */
/* -------------------------------------------------------------------------- */

function emptyTable(source: MappingSource, format: MappingFormat, origin: string, mcVersion?: string): MappingTable {
  return { source, format, mcVersion, origin, classes: new Map(), aliases: new Map(), fields: new Map(), methods: new Map(), stats: { classes: 0, fields: 0, methods: 0 } }
}

function slash(name: string): string {
  return name.trim().replace(/\./g, '/').replace(/^\/+|\/+$/g, '')
}

/**
 * Identity of the mapping text, not of the file that carried it: the same table
 * renamed must keep its cache entry, and a rewritten table at the same path must
 * lose it. 16 hex chars is plenty — this decides cache hits, not integrity.
 */
function digestOf(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

/** A composed table (`SRG + official`, `intermediary + yarn`) depends on both halves. */
function combineDigests(base: string | undefined, overlay: string | undefined): string {
  return `${base ?? 'none'}+${overlay ?? 'none'}`
}

function putClass(table: MappingTable, obf: string, named: string): void {
  const from = slash(obf)
  const to = slash(named)
  if (from === '' || to === '' || from === to) return
  table.classes.set(from, to)
}

/**
 * Record an extra spelling of the same class (Fabric intermediary names are
 * what refmaps and decompiled sources actually contain).
 */
function putClassAlias(table: MappingTable, key: string, named: string): void {
  const from = slash(key)
  const to = slash(named)
  if (from === '' || to === '' || from === to) return
  if (table.classes.has(from)) return
  table.aliases.set(from, to)
}

function putMember(table: MappingTable, owner: string, obf: string, named: string, kind: 'field' | 'method'): void {
  if (obf === '' || named === '' || obf === named) return
  const key = `${slash(owner)}.${obf}`
  if (kind === 'field') table.fields.set(key, named)
  else table.methods.set(key, named)
}

/** Record an extra spelling of the same member, mirroring [`putClassAlias`]. */
function putMemberAlias(table: MappingTable, owner: string, obf: string, named: string, kind: 'field' | 'method'): void {
  if (obf === '' || named === '' || obf === named) return
  const key = `${slash(owner)}.${obf}`
  const target = kind === 'field' ? (table.fieldAliases ??= new Map()) : (table.methodAliases ??= new Map())
  target.set(key, named)
}

/**
 * Obfuscated member names repeat inside a class (`eog` has six `a` methods),
 * so `owner.name` alone silently overwrites five of them. Both Mojang's
 * proguard output and TSRG2 carry the descriptor, which makes the key unique
 * and lets SRG names be composed with readable ones.
 */
function putDescriptorMember(
  table: MappingTable,
  owner: string,
  obf: string,
  descriptor: string,
  named: string,
): void {
  if (obf === '' || named === '' || descriptor === '' || !descriptor.startsWith('(')) return
  if (table.methodDescriptors === undefined) table.methodDescriptors = new Map()
  table.methodDescriptors.set(`${slash(owner)}.${obf}${descriptor}`, named)
}

function finalize(table: MappingTable): MappingTable {
  table.stats = { classes: table.classes.size, fields: table.fields.size, methods: table.methods.size }
  return table
}

/** Strip `<...>` from a Java type, including nesting such as `Map<String, List<Integer>>`. */
function stripGenerics(type: string): string {
  let text = type
  let guard = 0
  while (text.includes('<') && guard < 16) {
    text = text.replace(/<[^<>]*>/g, '')
    guard += 1
  }
  return text
}

/** Turn a Java type (`float`, `java.lang.String[]`) into a JVM type descriptor. */
/** Parse JSON that came from a download, turning a syntax error into a typed one. */
function parseJsonFile<T>(text: string, source: string): T {
  try {
    return JSON.parse(text) as T
  } catch (error) {
    throw new DecompileError('E_MAPPINGS_INVALID', `${source} is not valid JSON: ${(error as Error).message}`, {
      hint: 'Delete the cached file (config mappingsCacheDir) and retry, or pass mappingsPath with a local table.',
    })
  }
}

export function descriptorOfType(raw: string): string {
  let type = stripGenerics(raw).replace(/\s+/g, '')
  let dims = 0
  if (type.endsWith('...')) {
    type = type.slice(0, -3)
    dims += 1
  }
  while (type.endsWith('[]')) {
    type = type.slice(0, -2)
    dims += 1
  }
  const primitive: Record<string, string> = {
    void: 'V',
    boolean: 'Z',
    byte: 'B',
    char: 'C',
    short: 'S',
    int: 'I',
    long: 'J',
    float: 'F',
    double: 'D',
  }
  const base = primitive[type] ?? `L${type.replace(/\./g, '/')};`
  return '['.repeat(dims) + base
}

/** Build a method descriptor from a proguard signature (`float`, `(float,int)`). */
export function descriptorOfMethod(returnType: string, params: string): string {
  const inner = params.trim().replace(/^\(/, '').replace(/\)$/, '')
  const args = inner === '' ? [] : inner.split(',')
  return `(${args.map(descriptorOfType).join('')})${descriptorOfType(returnType)}`
}

/**
 * Compose `base` (obf -> middle) with `overlay` (middle -> readable), for
 * classes and members alike. Used to turn intermediary names into yarn names
 * and SRG names into MCP names.
 */
export function chainTables(base: MappingTable, overlay: MappingTable): MappingTable {
  // Remember the middle spelling of every owner before the class pass rewrites
  // `base.classes` in place: the member passes below need to look the overlay up
  // under the middle owner, and reading `base.classes` after the rewrite returns
  // the readable name instead, so nothing matched and every chained table kept
  // `method_1234` / `m_12345_` member names.
  const middleOf = new Map(base.classes)
  for (const [obf, middle] of [...base.classes]) {
    // The overlay may be keyed by the official name (`a`) while `middle` is an
    // intermediary name (`net/minecraft/class_310`), hence the alias fallback.
    const readable = overlay.classes.get(middle) ?? overlay.aliases.get(middle)
    if (readable === undefined) continue
    base.classes.set(obf, readable)
    // Keep the intermediate spelling resolvable too: Fabric refmaps reference
    // classes by intermediary name, not by the official one.
    putClassAlias(base, middle, readable)
  }

  const chainMembers = (
    members: Map<string, string>,
    overlayMembers: Map<string, string>,
    kind: 'field' | 'method',
  ): void => {
    for (const [key, middle] of [...members]) {
      const dot = key.lastIndexOf('.')
      if (dot < 0) continue
      const owner = key.slice(0, dot)
      // Overlay owners are middle-name classes; resolve the middle owner of the
      // base owner first, then look the member up under it.
      const middleOwner = middleOf.get(owner)
      if (middleOwner === undefined) continue
      const resolved = overlayMembers.get(`${middleOwner}.${middle}`)
      if (resolved === undefined) continue
      members.set(key, resolved)
      // Keep the middle member spelling resolvable: a decompiled Fabric jar calls
      // `method_1234` / reads `field_5678`, never the Mojang `a`/`b`.
      putMemberAlias(base, middleOwner, middle, resolved, kind)
    }
  }

  /**
   * Harvest aliases from the overlay side as well.
   *
   * `chainMembers` walks `base`, whose member keys are the obfuscated spelling
   * and therefore collide: an obfuscated class has several members called `a`,
   * and `putMember` keeps only the last of them. The parsed yarn table is keyed
   * by the middle namespace (`net/minecraft/class_1799.method_7909`), so it is
   * complete — reading it directly recovers the ~50% of rows the base pass
   * drops (measured on intermediary 1.21.1: 41 243 tiny rows, 20 188 keys).
   * Only the owner needs translating, from the middle spelling to the readable
   * one, which is what `overlay.classes` already holds.
   */
  const harvestOverlay = (overlayMembers: Map<string, string>, kind: 'field' | 'method'): void => {
    for (const [key, named] of overlayMembers) {
      const dot = key.lastIndexOf('.')
      if (dot <= 0) continue
      const middleOwner = key.slice(0, dot)
      const member = key.slice(dot + 1)
      if (member === '' || named.includes('$')) continue
      const readableOwner = overlay.classes.get(middleOwner) ?? overlay.aliases.get(middleOwner) ?? middleOwner
      putMemberAlias(base, readableOwner, member, named, kind)
    }
  }

  chainMembers(base.fields, overlay.fields, 'field')
  chainMembers(base.methods, overlay.methods, 'method')
  harvestOverlay(overlay.fields, 'field')
  harvestOverlay(overlay.methods, 'method')
  base.origin = `${base.origin} + ${overlay.origin}`
  base.digest = combineDigests(base.digest, overlay.digest)
  return finalize(base)
}

/**
 * Forge production jars reference members by SRG name (`m_233381_`), while the
 * TSRG shipped in `mcp_config` maps obfuscated -> SRG. Composing that with
 * Mojang's official mappings (obfuscated -> readable) yields the table we need:
 * keyed by SRG name, valued with the readable member/class name.
 */
export function buildSrgReadable(srg: MappingTable, official: MappingTable): MappingTable {
  const table = emptyTable('srg', 'tsrg', `${srg.origin} + ${official.origin}`, srg.mcVersion)

  for (const [obf, srgName] of srg.classes) {
    const named = official.classes.get(obf)
    if (named === undefined) continue
    putClassAlias(table, srgName, named)
    table.classes.set(srgName, named)
  }

  const composeMembers = (from: Map<string, string>, readable: Map<string, string>, into: Map<string, string>): void => {
    for (const [key, srgName] of from) {
      const dot = key.lastIndexOf('.')
      if (dot < 0) continue
      const owner = key.slice(0, dot)
      const named = readable.get(key)
      if (named === undefined) continue
      const ownerSrg = srg.classes.get(owner) ?? owner
      const target = `${ownerSrg}.${srgName}`
      // A descriptor-qualified entry is exact; never let the ambiguous
      // `owner.name` pass overwrite it.
      if (into.has(target)) continue
      into.set(target, named)
    }
  }

  // Exact pass first: overloads share an obf name but not a descriptor.
  // Mojang writes descriptors in *named* space (`Leoe$a;` ->
  // `Lnet/minecraft/...$Builder;`) while TSRG uses obfuscated types, so the
  // official table is re-indexed once in obf space before the lookup.
  const srgDescriptors = srg.methodDescriptors
  const officialDescriptors = official.methodDescriptors
  if (srgDescriptors !== undefined && officialDescriptors !== undefined) {
    const reverse = new Map<string, string>()
    for (const [obf, named] of official.classes) reverse.set(named, obf)
    const toObfDescriptor = (descriptor: string): string =>
      descriptor.replace(/L([^;]+);/g, (_all, inner: string) => `L${reverse.get(inner) ?? inner};`)
    const officialInObf = new Map<string, string>()
    for (const [key, named] of officialDescriptors) {
      const paren = key.indexOf('(')
      const obfKey = paren < 0 ? key : key.slice(0, paren) + toObfDescriptor(key.slice(paren))
      if (!officialInObf.has(obfKey)) officialInObf.set(obfKey, named)
    }
    for (const [key, srgName] of srgDescriptors) {
      const named = officialInObf.get(key)
      if (named === undefined) continue
      const dot = key.lastIndexOf('.')
      if (dot < 0) continue
      const owner = key.slice(0, dot)
      const ownerSrg = srg.classes.get(owner) ?? owner
      table.methods.set(`${ownerSrg}.${srgName}`, named)
    }
  }

  composeMembers(srg.fields, official.fields, table.fields)
  composeMembers(srg.methods, official.methods, table.methods)

  table.digest = combineDigests(srg.digest, official.digest)
  return finalize(table)
}

/** Resolve one class name (dot or slash form) through the table. */
export function remapClass(table: MappingTable | undefined, name: string): string | undefined {
  if (table === undefined) return undefined
  const key = slash(name)
  const mapped = table.classes.get(key) ?? table.aliases?.get(key)
  return mapped === undefined ? undefined : mapped.replace(/\//g, '.')
}

/**
 * Rewrite the class references inside a JVM descriptor or type string
 * (`(Lnet/minecraft/class_437;)V`), which is how member signatures keep their
 * intermediary names after the owning class has been remapped.
 */
export function remapDescriptor(table: MappingTable | undefined, descriptor: string): string {
  if (table === undefined) return descriptor
  return descriptor.replace(/L([^;<>]+);/g, (whole: string, internal: string) => {
    const mapped = remapClass(table, internal)
    return mapped === undefined ? whole : `L${mapped.replace(/\./g, '/')};`
  })
}

/* -------------------------------------------------------------------------- */
/* parsers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Mojang official mappings:
 *   com.example.Foo -> a:
 *       int field -> b
 *       void method(int) -> c
 * Direction is readable -> obfuscated, so every entry is inverted.
 */
export function parseProguard(text: string, table: MappingTable): MappingTable {
  let ownerObf: string | undefined

  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.trim() === '' || rawLine.trimStart().startsWith('#')) continue
    const indented = /^\s/.test(rawLine)

    if (!indented) {
      const match = /^(\S+)\s+->\s+(\S+?):?$/.exec(rawLine.trim())
      if (match === null) continue
      ownerObf = match[2].replace(/:$/, '')
      putClass(table, ownerObf, match[1])
      continue
    }

    if (ownerObf === undefined) continue
    const match = /^\s*(?:[\d:]+\s*)?(.+?)\s+([^\s(]+)(\([^)]*\))?\s+->\s+(\S+)$/.exec(rawLine)
    if (match === null) continue
    const obfName = match[4]
    const namedName = match[2]
    const params = match[3]
    if (params !== undefined) {
      // Mojang's proguard output has no descriptor column: rebuild it from the
      // `returnType name(args)` signature so overloads can be told apart.
      putDescriptorMember(table, ownerObf, obfName, descriptorOfMethod(match[1], params), namedName)
      putMember(table, ownerObf, obfName, namedName, 'method')
    } else {
      putMember(table, ownerObf, obfName, namedName, 'field')
    }
  }

  return finalize(table)
}

/**
 * TSRG v1 and TSRG2. Class lines are unindented pairs; member lines are
 * tab-indented `obf named [descriptor ...]`.
 */
export function parseTsrg(text: string, table: MappingTable): MappingTable {
  let owner: string | undefined

  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.trim() === '' || rawLine.startsWith('#')) continue
    if (!rawLine.startsWith('\t')) {
      const parts = rawLine.split(/\s+/)
      if (parts[0] === 'tsrg2' || parts[0] === 'tsrg') continue
      if (parts.length < 2) continue
      owner = parts[0]
      putClass(table, parts[0], parts[1])
      continue
    }

    if (owner === undefined) continue
    const parts = rawLine.replace(/^\t+/, '').split(/\s+/).filter((entry) => entry !== '')
    if (parts.length < 2) continue
    const obfName = parts[0] ?? ''
    // Two layouts exist: TSRG2 puts the descriptor between the obf and the srg
    // name (`\tc ()V m_20_ 20`), while MCP-era files trail it
    // (`\ttick tickServer ()V`). Either way the descriptor marks a method.
    const descriptorIndex = parts.findIndex((entry, index) => index > 0 && entry.startsWith('('))
    const namedName = parts[descriptorIndex === 1 ? 2 : 1]
    if (namedName === undefined || namedName === '') continue
    const descriptor = descriptorIndex >= 0 ? parts[descriptorIndex] : undefined
    if (descriptor !== undefined) putDescriptorMember(table, owner, obfName, descriptor, namedName)
    putMember(table, owner, obfName, namedName, descriptorIndex >= 0 ? 'method' : 'field')
  }

  return finalize(table)
}

interface TinyHeader {
  namespaces: string[]
  version: 1 | 2
}

function parseTinyHeader(line: string): TinyHeader | undefined {
  const parts = line.split('\t')
  if (parts[0] === 'v1') return { namespaces: parts.slice(1), version: 1 }
  if (parts[0] === 'tiny' && parts[1] === '2') return { namespaces: parts.slice(3), version: 2 }
  return undefined
}

function pickColumns(namespaces: string[]): { from: number; to: number } {
  const official = namespaces.indexOf('official')
  const intermediary = namespaces.indexOf('intermediary')
  const named = namespaces.indexOf('named')
  const from = official >= 0 ? official : intermediary >= 0 ? intermediary : 0
  const to = named >= 0 ? named : intermediary >= 0 && intermediary !== from ? intermediary : namespaces.length - 1
  return { from, to }
}

/** TINY v1 (`v1\t...`) and v2 (`tiny\t2\t0\t...`), both directions normalized. */
export function parseTiny(text: string, table: MappingTable): MappingTable {
  const lines = text.split(/\r?\n/)
  const headerLine = lines.find((line) => line.trim() !== '')
  if (headerLine === undefined) return finalize(table)
  const header = parseTinyHeader(headerLine)
  if (header === undefined) return finalize(table)
  const { from, to } = pickColumns(header.namespaces)
  // Three-namespace tiny tables (official / intermediary / named) also need the
  // intermediary spelling indexed, because Fabric refmaps and decompiled
  // sources reference classes as `net/minecraft/class_1234`.
  const intermediaryIndex = header.namespaces.indexOf('intermediary')
  const intermediaryColumn = intermediaryIndex >= 0 && intermediaryIndex !== from && intermediaryIndex !== to ? intermediaryIndex : -1

  let ownerObf: string | undefined

  for (const line of lines) {
    if (line.trim() === '' || line === headerLine) continue
    // Tiny v2 indents member rows with a leading tab; drop it so both the
    // indented (real Fabric/Quilt) and flat layouts share one column scheme.
    const flat = line.startsWith('\t') ? line.slice(1) : line
    const parts = flat.split('\t')

    if (header.version === 1) {
      const kind = parts[0]
      if (kind === 'CLASS') {
        const obf = parts[1 + from]
        const named = parts[1 + to]
        if (obf === undefined || named === undefined) continue
        ownerObf = obf
        putClass(table, obf, named)
        if (intermediaryColumn >= 0) {
          const middle = parts[1 + intermediaryColumn]
          if (middle !== undefined) putClassAlias(table, middle, named)
        }
      } else if ((kind === 'FIELD' || kind === 'METHOD') && ownerObf !== undefined) {
        const obf = parts[2 + from]
        const named = parts[2 + to]
        if (obf === undefined || named === undefined) continue
        putMember(table, ownerObf, obf, named, kind === 'FIELD' ? 'field' : 'method')
      }
      continue
    }

    // v2: the identifier column tells us the record shape.
    if (parts[0] === 'c') {
      const obf = parts[1 + from]
      const named = parts[1 + to]
      if (obf === undefined || named === undefined) continue
      ownerObf = obf
      putClass(table, obf, named)
      if (intermediaryColumn >= 0) {
        const middle = parts[1 + intermediaryColumn]
        if (middle !== undefined) putClassAlias(table, middle, named)
      }
    } else if ((parts[0] === 'f' || parts[0] === 'm') && ownerObf !== undefined) {
      // v2 member rows carry a descriptor column before the names
      // (`\tm\t(I)V\ta\tb`); the flat form without one is tolerated too.
      const offset = parts.length >= 4 ? 2 : 1
      const obf = parts[offset + from]
      const named = parts[offset + to]
      if (obf === undefined || named === undefined) continue
      putMember(table, ownerObf, obf, named, parts[0] === 'f' ? 'field' : 'method')
    }
  }

  return finalize(table)
}

/**
 * MCP CSV: `seargeName,mcpName,side,descriptor`. The owner is unknown here, so
 * the rows are returned as a flat alias map to be chained onto a TSRG table.
 */
export function parseCsvAliases(text: string, kind: 'field' | 'method'): Map<string, string> {
  const aliases = new Map<string, string>()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const parts = line.split(',')
    if (parts.length < 2) continue
    const [searge, mcp] = parts
    if (searge === undefined || mcp === undefined) continue
    // The header row is `searge,name,side,desc` on some archives.
    if (searge === 'searge' || mcp === 'name') continue
    if (kind === 'method' && !/^func_/.test(searge) && !/\(/.test(parts[3] ?? '')) {
      // still keep it: naming conventions vary between MC eras
    }
    if (searge !== '' && mcp !== '') aliases.set(searge, mcp)
  }
  return aliases
}

/** Apply `srg name -> mcp name` aliases to member values that match. */
export function applyAliases(table: MappingTable, aliases: { fields?: Map<string, string>; methods?: Map<string, string> }): MappingTable {
  const rewrite = (members: Map<string, string>, map: Map<string, string> | undefined): void => {
    if (map === undefined) return
    for (const [key, value] of members) {
      const replacement = map.get(value)
      if (replacement !== undefined) members.set(key, replacement)
    }
  }
  rewrite(table.fields, aliases.fields)
  rewrite(table.methods, aliases.methods)
  return finalize(table)
}

/* -------------------------------------------------------------------------- */
/* download + load                                                            */
/* -------------------------------------------------------------------------- */

/**
 * A readable reason for a failed download.
 *
 * `fetch` reports every transport failure as the bare string "fetch failed" and
 * hides the real one — `ECONNRESET`, `ENOTFOUND`, a proxy handshake timeout — in
 * `error.cause` (or in `cause.errors` for an aggregate). Without digging it out
 * the message cannot tell a dead proxy from a wrong URL, so a retry looks
 * identical to a genuinely missing mapping set.
 */
function networkReason(error: unknown): string {
  const base = error instanceof Error ? error.message : String(error)
  const cause = (error as { cause?: unknown } | null)?.cause
  const codes: string[] = []
  const collect = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return
    const code = (value as { code?: unknown }).code
    if (typeof code === 'string' && code !== '') codes.push(code)
    const message = (value as { message?: unknown }).message
    if (typeof message === 'string' && message !== '' && message !== base) codes.push(message)
    const nested = (value as { errors?: unknown }).errors
    if (Array.isArray(nested)) for (const item of nested) collect(item)
  }
  collect(cause)
  if (codes.length === 0) return base
  return `${base} (${[...new Set(codes)].join('; ')})`
}

async function fetchBuffer(url: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<Buffer> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(new Error(`timeout after ${options.timeoutMs ?? 60_000}ms`)), options.timeoutMs ?? 60_000)
  const forward = (): void => controller.abort(options.signal?.reason)
  options.signal?.addEventListener('abort', forward, { once: true })

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'dsh-mc-decompiler/0.2 (+https://github.com/Vineflower/vineflower)' },
    })
    if (!response.ok) {
      throw new DecompileError('E_MAPPINGS_UNAVAILABLE', `Download failed with HTTP ${response.status}: ${url}`, {
        hint: 'The version may not publish this mapping set. Download the mappings manually and pass mappingsPath.',
      })
    }
    return Buffer.from(await response.arrayBuffer())
  } catch (error) {
    if (error instanceof DecompileError) throw error
    throw new DecompileError('E_MAPPINGS_UNAVAILABLE', `Could not download ${url}: ${networkReason(error)}`, {
      hint: 'Check network access to maven.minecraftforge.net / maven.fabricmc.net / piston-meta.mojang.com, or pass mappingsPath with a local file.',
      cause: error,
    })
  } finally {
    clearTimeout(timeout)
    options.signal?.removeEventListener('abort', forward)
  }
}

function cacheFilePath(cacheDir: string, url: string, extension: string): string {
  const digest = createHash('sha256').update(url).digest('hex').slice(0, 16)
  return path.join(cacheDir, `${digest}${extension}`)
}

/**
 * Keep the mapping cache bounded. A mapping set is ~10 MB per Minecraft
 * version and never changes within that version, so a small mtime-based LRU is
 * enough: drop files older than `maxAgeDays`, then drop the oldest survivors
 * while the directory exceeds `maxBytes`. Best effort — a locked file is left
 * alone rather than failing the run.
 */
export async function pruneCache(
  cacheDir: string,
  options: { maxAgeDays?: number; maxBytes?: number; now?: number } = {},
): Promise<{ removed: number; bytesFreed: number }> {
  const maxAgeMs = (options.maxAgeDays ?? 0) * 86_400_000
  const maxBytes = options.maxBytes ?? 0
  if (maxAgeMs <= 0 && maxBytes <= 0) return { removed: 0, bytesFreed: 0 }
  const now = options.now ?? Date.now()

  let entries: Array<{ file: string; size: number; mtimeMs: number }> = []
  try {
    const dirents = await readdir(cacheDir, { withFileTypes: true })
    for (const dirent of dirents) {
      if (!dirent.isFile()) continue
      const file = path.join(cacheDir, dirent.name)
      try {
        const info = await stat(file)
        entries.push({ file, size: info.size, mtimeMs: info.mtimeMs })
      } catch {
        // vanished between readdir and stat
      }
    }
  } catch {
    return { removed: 0, bytesFreed: 0 }
  }

  let removed = 0
  let bytesFreed = 0
  const drop = async (item: { file: string; size: number }): Promise<boolean> => {
    try {
      await rm(item.file, { force: true })
      removed += 1
      bytesFreed += item.size
      return true
    } catch {
      return false
    }
  }

  const survivors: typeof entries = []
  for (const item of entries) {
    if (maxAgeMs > 0 && now - item.mtimeMs > maxAgeMs) await drop(item)
    else survivors.push(item)
  }

  if (maxBytes > 0) {
    survivors.sort((a, b) => a.mtimeMs - b.mtimeMs)
    let total = survivors.reduce((sum, item) => sum + item.size, 0)
    const newest = survivors[survivors.length - 1]
    for (const item of survivors) {
      if (total <= maxBytes) break
      // Always keep the newest entry: a cap smaller than a single file would
      // otherwise empty the cache and force a re-download on the next call.
      if (item === newest) break
      if (await drop(item)) total -= item.size
    }
  }

  return { removed, bytesFreed }
}

async function download(url: string, options: { cacheDir: string; refresh?: boolean; signal?: AbortSignal; extension?: string }): Promise<string> {
  const extension = options.extension ?? path.extname(new URL(url).pathname) ?? '.bin'
  const file = cacheFilePath(options.cacheDir, url, extension)

  if (options.refresh !== true) {
    try {
      const info = await stat(file)
      if (info.size > 0) return file
    } catch {
      // not cached yet
    }
  }

  await mkdir(path.dirname(file), { recursive: true })
  const body = await fetchBuffer(url, { signal: options.signal })
  await writeFile(file, body)
  return file
}

async function readMappingText(file: string): Promise<string> {
  const extension = path.extname(file).toLowerCase()
  if (extension === '.zip' || extension === '.jar') {
    const archive = await ZipArchive.open(file)
    try {
      const entry =
        findEntry(archive, /(joined|\/mappings)\.tsrg$/i) ??
        findEntry(archive, /mappings\.tiny$/i) ??
        findEntry(archive, /\.tsrg$/i) ??
        findEntry(archive, /mappings\.txt$/i) ??
        findEntry(archive, /\.tiny$/i)
      if (entry === undefined) {
        throw new DecompileError('E_MAPPINGS_INVALID', `No mapping file inside ${path.basename(file)}.`, {
          hint: `Archive entries: ${archive.entries.slice(0, 20).map((item) => item.name).join(', ')}`,
        })
      }
      const text = await archive.readText(entry.name, { maxBytes: MAPPINGS_TEXT_LIMIT })
      if (text === undefined) {
        throw new DecompileError('E_MAPPINGS_INVALID', `Mapping entry ${entry.name} could not be read.`)
      }
      return text
    } finally {
      await archive.close()
    }
  }
  return readFile(file, 'utf8')
}

function findEntry(archive: ZipArchive, pattern: RegExp): ReturnType<ZipArchive['filter']>[number] | undefined {
  return archive.filter((entry) => pattern.test(entry.name))[0]
}

async function readCsvFromArchive(file: string, pattern: RegExp): Promise<string | undefined> {
  const archive = await ZipArchive.open(file)
  try {
    const entry = findEntry(archive, pattern)
    return entry === undefined ? undefined : await archive.readText(entry.name, { maxBytes: MAPPINGS_TEXT_LIMIT })
  } finally {
    await archive.close()
  }
}

function detectFormat(text: string, file: string): MappingFormat {
  const head = text.slice(0, 400)
  if (/^tiny\t2\t/.test(head) || /^v1\t/.test(head)) return 'tiny'
  if (/^tsrg2?\b/.test(head) || /\t/.test(head.split('\n')[0] ?? '')) return 'tsrg'
  if (/\.tiny$/i.test(file)) return 'tiny'
  if (/\.tsrg$/i.test(file)) return 'tsrg'
  if (/\.csv$/i.test(file)) return 'csv'
  return 'proguard'
}

function requireVersion(mcVersion: string | undefined): string {
  if (mcVersion === undefined || !VERSION_PATTERN.test(mcVersion)) {
    throw new DecompileError('E_MAPPINGS_MISSING', `A Minecraft version is required to download mappings (got "${mcVersion ?? ''}").`, {
      hint: 'Pass mcVersion such as "1.20.1", or pass mappingsPath with a local mapping file.',
    })
  }
  return mcVersion
}

async function loadMojang(mcVersion: string, cacheDir: string, signal?: AbortSignal, refresh?: boolean): Promise<MappingTable> {
  const manifestFile = await download('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json', { cacheDir, refresh, signal, extension: '.json' })
  // A proxy or a captive portal can answer with HTML; report that as a mappings
  // problem instead of surfacing a raw SyntaxError from deep inside the loader.
  const manifest = parseJsonFile<{ versions?: Array<{ id?: string; url?: string }> }>(await readFile(manifestFile, 'utf8'), manifestFile)
  const entry = manifest.versions?.find((item) => item.id === mcVersion)
  if (entry?.url === undefined) {
    throw new DecompileError('E_MAPPINGS_MISSING', `Minecraft version "${mcVersion}" is not in Mojang's version manifest.`, {
      hint: 'Check the version string (for example "1.20.1"), or pass mappingsPath.',
    })
  }

  const versionFile = await download(entry.url, { cacheDir, refresh, signal, extension: '.json' })
  const meta = JSON.parse(await readFile(versionFile, 'utf8')) as { downloads?: { client_mappings?: { url?: string } } }
  const url = meta.downloads?.client_mappings?.url
  if (url === undefined) {
    throw new DecompileError('E_MAPPINGS_MISSING', `Minecraft ${mcVersion} does not publish client mappings.`, {
      hint: 'Minecraft 26.1+ stopped publishing official client mappings, and pre-1.14 versions never had them. Use mappingsSource "yarn" (intermediary + yarn, both still published) or pass a community mapping file with mappingsPath.',
    })
  }

  const file = await download(url, { cacheDir, refresh, signal, extension: '.txt' })
  const table = emptyTable('mojang', 'proguard', url, mcVersion)
  const text = await readFile(file, 'utf8')
  table.digest = digestOf(text)
  return parseProguard(text, table)
}

const SRG_URLS = (version: string): string[] => [
  `https://maven.minecraftforge.net/de/oceanlabs/mcp/mcp_config/${version}/mcp_config-${version}.zip`,
  `https://maven.neoforged.net/releases/de/oceanlabs/mcp/mcp_config/${version}/mcp_config-${version}.zip`,
  `https://maven.minecraftforge.net/de/oceanlabs/mcp/mcp/${version}/mcp-${version}-srg.zip`,
]

async function loadSrg(mcVersion: string, cacheDir: string, signal?: AbortSignal, refresh?: boolean): Promise<MappingTable> {
  let lastError: unknown
  for (const url of SRG_URLS(mcVersion)) {
    try {
      const file = await download(url, { cacheDir, refresh, signal, extension: '.zip' })
      const table = emptyTable('srg', 'tsrg', url, mcVersion)
      const text = await readMappingText(file)
      table.digest = digestOf(text)
      parseTsrg(text, table)

      const fieldCsv = await readCsvFromArchive(file, /fields\.csv$/i)
      const methodCsv = await readCsvFromArchive(file, /methods\.csv$/i)
      if (fieldCsv !== undefined || methodCsv !== undefined) {
        applyAliases(table, {
          fields: fieldCsv === undefined ? undefined : parseCsvAliases(fieldCsv, 'field'),
          methods: methodCsv === undefined ? undefined : parseCsvAliases(methodCsv, 'method'),
        })
      }

      if (table.stats.classes === 0) throw new DecompileError('E_MAPPINGS_INVALID', `Mapping archive ${url} contained no TSRG classes.`)

      // mcp_config archives from 1.17 upwards drop the MCP name CSVs, so the
      // TSRG alone only knows obf -> SRG. Compose it with Mojang's official
      // mappings to get SRG -> readable, which is what Forge jars reference.
      if (fieldCsv === undefined && methodCsv === undefined) {
        try {
          const official = await loadMojang(mcVersion, cacheDir, signal, refresh)
          return buildSrgReadable(table, official)
        } catch (error) {
          // Offline, or the version publishes no official mappings (Minecraft
          // 26.1+ stopped shipping client mappings). Keep obf -> SRG and say so
          // instead of silently handing back a table that cannot deobfuscate.
          table.warning = `Mojang mappings are unavailable for Minecraft ${mcVersion}, so SRG member names (m_/f_) cannot be resolved to readable names. Class names are still mapped. Use mappingsSource "yarn" for readable members, or pass a local mappingsPath. (${error instanceof Error ? error.message : String(error)})`
          return finalize(table)
        }
      }
      return finalize(table)
    } catch (error) {
      lastError = error
    }
  }

  throw new DecompileError('E_MAPPINGS_UNAVAILABLE', `No SRG mapping archive found for Minecraft ${mcVersion}.`, {
    hint: `Tried: ${SRG_URLS(mcVersion).join(' , ')}. Forge publishes these from 1.13 upwards; older versions live under de/oceanlabs/mcp/.`,
    detail: { lastError: lastError instanceof Error ? lastError.message : String(lastError) },
  })
}

async function loadIntermediary(mcVersion: string, cacheDir: string, signal?: AbortSignal, refresh?: boolean): Promise<MappingTable> {
  const url = `https://maven.fabricmc.net/net/fabricmc/intermediary/${mcVersion}/intermediary-${mcVersion}-v2.jar`
  const file = await download(url, { cacheDir, refresh, signal, extension: '.jar' })
  const table = emptyTable('intermediary', 'tiny', url, mcVersion)
  const text = await readMappingText(file)
  table.digest = digestOf(text)
  parseTiny(text, table)
  if (table.stats.classes === 0) throw new DecompileError('E_MAPPINGS_INVALID', `Intermediary archive for ${mcVersion} had no classes.`)
  return finalize(table)
}

async function loadYarn(mcVersion: string, cacheDir: string, signal?: AbortSignal, refresh?: boolean): Promise<MappingTable> {
  const meta = await fetchBuffer(`https://meta.fabricmc.net/v2/versions/yarn/${mcVersion}`, { signal })
  const builds = parseJsonFile<Array<{ version?: string; build?: number }>>(meta.toString('utf8'), 'https://meta.fabricmc.net/v2/versions/yarn/' + mcVersion)
  if (!Array.isArray(builds) || builds.length === 0) {
    throw new DecompileError('E_MAPPINGS_MISSING', `Yarn has no build for Minecraft ${mcVersion}.`, {
      hint: 'Fabric may not support this version yet; use mappingsSource "mojang" or "intermediary".',
    })
  }
  const latest = builds.reduce((best, current) => ((current.build ?? 0) > (best.build ?? 0) ? current : best), builds[0])
  const yarnVersion = latest.version
  if (yarnVersion === undefined) throw new DecompileError('E_MAPPINGS_INVALID', `Unexpected Yarn metadata for ${mcVersion}.`)

  const intermediary = await loadIntermediary(mcVersion, cacheDir, signal, refresh)
  const url = `https://maven.fabricmc.net/net/fabricmc/yarn/${yarnVersion}/yarn-${yarnVersion}-v2.jar`
  const file = await download(url, { cacheDir, refresh, signal, extension: '.jar' })
  const yarn = emptyTable('yarn', 'tiny', url, mcVersion)
  const text = await readMappingText(file)
  yarn.digest = digestOf(text)
  parseTiny(text, yarn)
  return chainTables(intermediary, yarn)
}

async function loadFromFile(file: string): Promise<MappingTable> {
  const text = await readMappingText(file)
  const digest = digestOf(text)
  const format = detectFormat(text, file)
  if (format === 'csv') {
    const table = emptyTable('file', 'csv', file)
    table.digest = digest
    applyAliases(table, { fields: parseCsvAliases(text, 'field'), methods: parseCsvAliases(text, 'method') })
    return table
  }
  const table = emptyTable('file', format, file)
  table.digest = digest
  if (format === 'tiny') parseTiny(text, table)
  else if (format === 'tsrg') parseTsrg(text, table)
  else parseProguard(text, table)
  return finalize(table)
}

/** Load (and cache) the mapping table requested by the caller. */
export async function loadMappings(options: LoadMappingsOptions): Promise<MappingTable> {
  const cacheDir = options.cacheDir ?? DEFAULT_CACHE_DIR
  const refresh = options.refresh
  if (options.source === 'file') {
    if (options.path === undefined || options.path === '') {
      throw new DecompileError('E_MAPPINGS_MISSING', 'mappingsSource "file" requires mappingsPath.', {
        hint: 'Point mappingsPath at a ProGuard .txt, a .tsrg, a .tiny file, or a zip/jar containing one.',
      })
    }
    const table = await loadFromFile(path.resolve(options.path))
    if (table.stats.classes === 0 && table.stats.fields === 0) {
      throw new DecompileError('E_MAPPINGS_INVALID', `No mappings could be parsed from ${options.path}.`)
    }
    return table
  }

  const mcVersion = requireVersion(options.mcVersion)
  await pruneCache(cacheDir, { maxAgeDays: options.cacheMaxAgeDays ?? 0, maxBytes: options.cacheMaxBytes ?? 0 })
  switch (options.source) {
    case 'mojang':
      return loadMojang(mcVersion, cacheDir, options.signal, refresh)
    case 'srg':
      return loadSrg(mcVersion, cacheDir, options.signal, refresh)
    case 'intermediary':
      return loadIntermediary(mcVersion, cacheDir, options.signal, refresh)
    case 'yarn':
      return loadYarn(mcVersion, cacheDir, options.signal, refresh)
    default:
      throw new DecompileError('E_MAPPINGS_MISSING', `Unknown mapping source "${String(options.source)}".`)
  }
}
