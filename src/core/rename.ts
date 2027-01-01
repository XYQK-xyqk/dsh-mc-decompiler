/**
 * Deobfuscation applied to decompiled output.
 *
 * Two independent passes:
 *  1. file/directory rename — the safe one: `<obf>/<path>.java` becomes the
 *     readable path, because Vineflower names each source file after its class;
 *  2. qualified-name rewrite inside sources — opt-in, token-scoped, and only
 *     for names that carry a package (a bare `a` is too ambiguous to touch).
 */

import { mkdir, readdir, readFile, rename, rmdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import type { MappingTable } from './mappings.js'
import { maskSource } from '../toolkit/mask.js'
import { matchingIndex } from '../toolkit/scan.js'

export interface RenameSample {
  from: string
  to: string
}

export interface RenameResult {
  renamedFiles: number
  rewrittenFiles: number
  skipped: number
  removedDirectories: number
  samples: RenameSample[]
  warnings: string[]
  /** Mixin annotation strings whose SRG member name was rewritten. */
  mixinStrings?: { rewritten: number; skipped: number }
}

export interface RenameOptions {
  /** Also rewrite qualified names inside the sources. Default false. */
  rewriteContent?: boolean
  /**
   * `auto` (default) rewrites mixin annotation strings unless the annotation
   * sets `remap = false`; `always` rewrites them regardless; `never` skips
   * the pass.
   */
  rewriteMixinStrings?: 'auto' | 'always' | 'never'
  /** Stop early when the caller aborts. */
  signal?: AbortSignal
  maxSamples?: number
}

async function walk(dir: string, files: string[] = [], signal?: AbortSignal): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (signal?.aborted === true) return files
    const absolute = path.join(dir, entry.name)
    if (entry.isDirectory()) await walk(absolute, files, signal)
    else if (entry.isFile()) files.push(absolute)
  }
  return files
}

/** Remove directories that became empty after the renames. */
async function pruneEmptyDirectories(root: string, start: string): Promise<number> {
  let removed = 0
  let current = start
  while (current.startsWith(root) && current !== root) {
    try {
      const entries = await readdir(current)
      if (entries.length > 0) break
      await rmdir(current)
      removed += 1
      current = path.dirname(current)
    } catch {
      break
    }
  }
  return removed
}

function toPosix(value: string): string {
  return value.split(path.sep).join('/')
}

/**
 * Rename `.java` files (and their folders) according to the mapping table.
 * Collisions are skipped with a warning instead of overwriting a source file.
 */
export async function renameDecompiledSources(outputDir: string, table: MappingTable, options: RenameOptions = {}): Promise<RenameResult> {
  const result: RenameResult = { renamedFiles: 0, rewrittenFiles: 0, skipped: 0, removedDirectories: 0, samples: [], warnings: [] }
  const maxSamples = options.maxSamples ?? 12
  const root = path.resolve(outputDir)
  const info = await stat(root).catch(() => undefined)
  if (info === undefined || !info.isDirectory()) {
    return { ...result, warnings: [`Output directory ${root} does not exist; nothing to rename.`] }
  }

  const files = await walk(root, [], options.signal)
  const sources = files.filter((file) => file.toLowerCase().endsWith('.java'))

  // Rename the classes first so that content rewriting (if enabled) sees the
  // final file names.
  for (const absolute of sources) {
    if (options.signal?.aborted === true) break
    const relative = toPosix(path.relative(root, absolute))
    const internal = relative.replace(/\.java$/i, '')
    // `aliases` carries the middle spelling (intermediary for Fabric); a jar's own
    // Minecraft classes are named `net/minecraft/class_1234.java`, not `a.java`,
    // so without the alias fallback every Fabric source file kept its obfuscated
    // name even though the table had a readable one.
    const mapped = table.classes.get(internal) ?? table.aliases?.get(internal)
    if (mapped === undefined || mapped === internal) continue

    const target = path.join(root, `${mapped}.java`)
    const targetInfo = await stat(target).catch(() => undefined)
    if (targetInfo !== undefined) {
      result.skipped += 1
      if (result.warnings.length < 8) result.warnings.push(`Skipped ${relative}: ${mapped}.java already exists.`)
      continue
    }

    await mkdir(path.dirname(target), { recursive: true })
    await rename(absolute, target)
    result.renamedFiles += 1
    // Moving the file alone would leave `class DemoMod` inside ReadableMod.java,
    // so the declaration and package of the moved type follow the new path.
    if (await rethemeSource(target, internal, mapped)) result.rewrittenFiles += 1
    if (result.samples.length < maxSamples) result.samples.push({ from: relative, to: `${mapped}.java` })
    result.removedDirectories += await pruneEmptyDirectories(root, path.dirname(absolute))
  }

  if (options.rewriteContent === true) {
    const rewritten = await rewriteSourceFile(root, table, {
      signal: options.signal,
      mixinStrings: options.rewriteMixinStrings,
    })
    // Declarations rethemed by the file move above stay counted.
    result.rewrittenFiles += rewritten.files
    result.warnings.push(...rewritten.warnings)
    if (rewritten.mixinRewrites > 0 || rewritten.mixinSkipped > 0) {
      result.mixinStrings = { rewritten: rewritten.mixinRewrites, skipped: rewritten.mixinSkipped }
    }
    if (rewritten.mixinSkipped > 0 && (options.rewriteMixinStrings ?? 'auto') === 'auto') {
      result.warnings.push(
        `${rewritten.mixinSkipped} mixin annotation(s) set remap = false, so their SRG member names were left exactly as written ` +
          '(Mixin resolves those strings verbatim). Pass rewriteMixinStrings: "always" to rename them anyway.',
      )
    }
  }

  return result
}

/* -------------------------------------------------------------------------- */
/* declaration retheming                                                      */
/* -------------------------------------------------------------------------- */

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function packageOf(internal: string): string {
  const slash = internal.lastIndexOf('/')
  return slash < 0 ? '' : internal.slice(0, slash).replace(/\//g, '.')
}

function simpleNameOf(internal: string): string {
  return internal.slice(internal.lastIndexOf('/') + 1)
}

/**
 * Rewrite the `package` line and the top-level type name of a source file that
 * was just moved to a mapped path. Without this the moved file would not
 * compile, so it runs even when `rewriteContent` is off.
 */
async function rethemeSource(filePath: string, fromInternal: string, toInternal: string): Promise<boolean> {
  const fromPackage = packageOf(fromInternal)
  const toPackage = packageOf(toInternal)
  const fromSimple = simpleNameOf(fromInternal)
  const toSimple = simpleNameOf(toInternal)
  if (fromPackage === toPackage && fromSimple === toSimple) return false

  const current = await readFile(filePath, 'utf8').catch(() => undefined)
  if (current === undefined) return false

  let text = current
  if (fromPackage !== toPackage) {
    const pattern = new RegExp(`package\\s+${escapeRegExp(fromPackage)}\\b`)
    const next = text.replace(pattern, `package ${toPackage}`)
    if (next !== text) text = next
  }
  if (fromSimple !== toSimple) {
    const pattern = new RegExp(`\\b${escapeRegExp(fromSimple)}\\b`, 'g')
    const next = text.replace(pattern, toSimple)
    if (next !== text) text = next
  }

  if (text === current) return false
  await writeFile(filePath, text, 'utf8')
  return true
}

/* -------------------------------------------------------------------------- */
/* qualified-name rewriting                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Build a `dotted obf -> dotted readable` lookup restricted to names with a
 * package. Inner classes are included both as `Outer.Inner` and `Outer$Inner`.
 *
 * Both indexes are read, because a chained table keeps two spellings of the
 * same class: `classes` is keyed by the namespace the base table was parsed from
 * (Mojang `official` for Forge/NeoForge, so `a`, `bzw` — no package, nothing to
 * rewrite), while `aliases` holds the middle spelling that appears in the
 * sources. For Fabric that middle spelling is intermediary
 * (`net/minecraft/class_329`), which is exactly what a decompiled jar contains;
 * skipping the alias index left Fabric jars with a 50-entry map and zero
 * rewrites.
 */
export function buildQualifiedMap(table: MappingTable): Map<string, string> {
  const map = new Map<string, string>()
  const put = (obf: string, named: string): void => {
    const readable = named.replace(/\//g, '.')
    map.set(obf.replace(/\//g, '.'), readable)
    if (obf.includes('$')) map.set(obf.replace(/\//g, '.').replace(/\$/g, '.'), readable.replace(/\$/g, '.'))
  }
  for (const [obf, named] of table.classes) if (obf.includes('/')) put(obf, named)
  for (const [alias, named] of table.aliases ?? new Map<string, string>()) if (alias.includes('/')) put(alias, named)
  return map
}

const IDENTIFIER = /[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+/g

const WORD = /[A-Za-z_$][A-Za-z0-9_$]*/g

/** Copy of a lookup without a handful of keys, for a single-file exclusion. */
function withoutKeys(map: Map<string, string>, keys: string[]): Map<string, string> {
  const copy = new Map(map)
  for (const key of keys) copy.delete(key)
  return copy
}

/**
 * Rewrite the bare simple names that Vineflower prints at use sites.
 *
 * A decompiled file says `import net.minecraft.class_329;` once and then
 * `@Mixin(class_329.class)` / `class_332 context` everywhere else. Rewriting only
 * the qualified import leaves the body pointing at a simple name that no longer
 * exists — output that looks renamed and does not compile. The imports are the
 * per-file dictionary for those bare words, so they drive this pass.
 *
 * Import and package lines are skipped: their tail is part of a qualified name
 * that [`rewriteQualifiedNames`] owns, and rewriting it here would produce
 * `import net.minecraft.InGameHud;`.
 */
export function rewriteImportedSimpleNames(
  source: string,
  map: Map<string, string>,
): { text: string; replacements: number; conflicts: string[]; exclude: string[] } {
  const pairs = new Map<string, string>()
  const conflicts: string[] = []
  /**
   * Obfuscated names this file must not rewrite at all: their readable simple
   * name already belongs to another import, so renaming the qualified form too
   * would leave two imports of the same simple name and a body that cannot tell
   * them apart. The caller drops these from the qualified pass for this file.
   */
  const exclude: string[] = []
  /** simple name -> the fully qualified import that already owns it */
  const bound = new Map<string, string>()
  const imports: { full: string; simple: string }[] = []
  for (const match of source.matchAll(/^import\s+(?:static\s+)?([\w.$]+)\s*;/gm)) {
    const full = match[1]
    if (full === undefined) continue
    const simple = full.slice(full.lastIndexOf('.') + 1)
    bound.set(simple, full)
    imports.push({ full, simple })
  }
  // The whole import block is known before any pair is decided, so a later
  // import that owns the readable simple name is still seen as a collision.
  for (const { full, simple } of imports) {
    const mapped = map.get(full)
    if (mapped === undefined) continue
    const fromSimple = simple
    const toSimple = mapped.slice(mapped.lastIndexOf('.') + 1)
    if (fromSimple === toSimple) continue
    const already = pairs.get(fromSimple)
    if (already !== undefined) {
      if (already !== toSimple) {
        conflicts.push(fromSimple)
        exclude.push(full)
      }
      continue
    }
    // Another import already owns the readable simple name: merging the two
    // would silently retarget one of them, so this file keeps the obfuscated
    // spelling and the caller surfaces a warning instead.
    const owner = bound.get(toSimple)
    if (owner !== undefined && owner !== mapped) {
      conflicts.push(`${fromSimple} -> ${toSimple} (collides with import ${owner})`)
      exclude.push(full)
      continue
    }
    pairs.set(fromSimple, toSimple)
  }
  if (pairs.size === 0) return { text: source, replacements: 0, conflicts, exclude }

  const masked = maskSource(source)
  let out = ''
  let cursor = 0
  let lineStart = 0
  let replacements = 0
  for (const match of masked.matchAll(WORD)) {
    const word = match[0]
    const at = match.index ?? 0
    while (lineStart < at) {
      const newline = source.indexOf('\n', lineStart)
      if (newline < 0 || newline >= at) break
      lineStart = newline + 1
    }
    const mapped = pairs.get(word)
    if (mapped === undefined) continue
    const head = masked.slice(lineStart, at).trimStart()
    if (head === 'import' || head.startsWith('import ') || head.startsWith('import\t')) continue
    if (head === 'package' || head.startsWith('package ') || head.startsWith('package\t')) continue
    out += source.slice(cursor, at) + mapped
    cursor = at + word.length
    replacements += 1
  }
  if (replacements === 0) return { text: source, replacements: 0, conflicts, exclude }
  return { text: out + source.slice(cursor), replacements, conflicts, exclude }
}

/**
 * Replace qualified identifiers using a single left-to-right scan, so that
 * string literals, comments and unrelated short names are left alone.
 */
export function rewriteQualifiedNames(source: string, map: Map<string, string>, pattern: RegExp = IDENTIFIER): { text: string; replacements: number } {
  let replacements = 0

  const text = source.replace(pattern, (match) => {
    const mapped = map.get(match)
    if (mapped === undefined) return match
    replacements += 1
    return mapped
  })

  return { text, replacements }
}

/* -------------------------------------------------------------------------- */
/* member-name rewriting (SRG / MCP)                                          */
/* -------------------------------------------------------------------------- */

/**
 * Forge/NeoForge bytecode carries SRG member names such as `m_233381_` or
 * `f_12345_`, Fabric carries intermediary ones such as `method_1234` or
 * `field_5678`; `a`/`b` style obfuscation is too ambiguous to touch textually.
 * The middle names are the same shape in every jar of a version — a
 * `method_<id>` is one method, so a bare occurrence is safe to resolve.
 */
const SRG_MEMBER_NAME = /^(?:m|f|func|field|method)_\d+_?$/

/**
 * Build a `raw SRG name -> readable name` lookup. A raw name is only kept when
 * every owner in the table agrees on the readable name: SRG names are unique
 * per method but a textual rewrite has no type information to disambiguate
 * overloads or re-obfuscated packages, so ambiguity is skipped instead.
 */
export function buildMemberMap(table: MappingTable): Map<string, string> {
  const seen = new Map<string, Set<string>>()
  // Synthetic members (`lambda$foo$0`, `access$100`, `$this`) carry names no
  // compiler would accept at a call site; rewriting to them produces code that
  // reads plausibly but cannot compile, so they stay untouched.
  const isSynthetic = (name: string): boolean => name.includes('$')
  const consume = (qualified: string, named: string): void => {
    const dot = qualified.lastIndexOf('.')
    if (dot <= 0) return
    const raw = qualified.slice(dot + 1).replace(/\(.*$/, '')
    if (!SRG_MEMBER_NAME.test(raw)) return
    if (isSynthetic(named)) return
    const names = seen.get(raw) ?? new Set<string>()
    names.add(named)
    seen.set(raw, names)
  }
  for (const [qualified, named] of table.methods) consume(qualified, named)
  for (const [qualified, named] of table.fields) consume(qualified, named)
  // Chained tables keep the middle spelling in the alias maps only: a Fabric jar
  // calls `method_1234`, which the Mojang-keyed `methods` map never names.
  for (const [qualified, named] of table.methodAliases ?? new Map<string, string>()) consume(qualified, named)
  for (const [qualified, named] of table.fieldAliases ?? new Map<string, string>()) consume(qualified, named)

  const map = new Map<string, string>()
  for (const [raw, names] of seen) {
    if (names.size !== 1) continue
    const [only] = names
    if (only !== undefined && only !== raw) map.set(raw, only)
  }
  return map
}

/**
 * Build an owner-qualified lookup: `ReadableOwner.srgName -> readableName`.
 *
 * SRG names are unique per method, not per name: every class that overrides
 * `tick()` carries its own `m_171514_` and a different readable name may
 * collide across owners. `buildMemberMap` therefore drops those ambiguous
 * names, which in a large mod is nearly all of them. Java source does carry the
 * qualifier (`KeyframeAnimations.m_253126_(...)`), so this map resolves them
 * exactly instead of guessing.
 */
export function buildOwnerMemberMap(table: MappingTable): Map<string, string> {
  const map = new Map<string, string>()
  const add = (qualified: string, named: string): void => {
    const dot = qualified.lastIndexOf('.')
    if (dot <= 0) return
    const raw = qualified.slice(dot + 1).replace(/\(.*$/, '')
    if (!SRG_MEMBER_NAME.test(raw)) return
    if (named.includes('$')) return
    const owner = qualified.slice(0, dot)
    const readable = table.classes.get(owner) ?? table.aliases?.get(owner) ?? owner
    map.set(`${readable.replace(/\//g, '.')}.${raw}`, named)
  }
  for (const [qualified, named] of table.methods) add(qualified, named)
  for (const [qualified, named] of table.fields) add(qualified, named)
  for (const [qualified, named] of table.methodAliases ?? new Map<string, string>()) add(qualified, named)
  for (const [qualified, named] of table.fieldAliases ?? new Map<string, string>()) add(qualified, named)
  return map
}

const IDENT_START = /[A-Za-z_$]/
const IDENT_PART = /[A-Za-z0-9_$]/

/**
 * Rewrite member names that carry an explicit owner (`Foo.m_123_`, `this.m_123_`)
 * through `buildOwnerMemberMap`. Unqualified names stay with `buildMemberMap`:
 * without type information an inherited member cannot be attributed safely.
 */
export function rewriteOwnerMembers(
  source: string,
  qualified: Map<string, string>,
  selfOwner?: string,
): { text: string; replacements: number } {
  if (qualified.size === 0) return { text: source, replacements: 0 }
  const self = new Map<string, string>()
  if (selfOwner !== undefined) {
    const prefix = `${selfOwner}.`
    for (const [key, value] of qualified) {
      if (key.startsWith(prefix)) self.set(key.slice(prefix.length), value)
    }
  }

  let out = ''
  let i = 0
  let replacements = 0
  const length = source.length

  // Vineflower keeps imports, so call sites usually use the simple name
  // (`KeyframeAnimations.m_253126_`) while the map is keyed by the fully
  // qualified owner. Resolve simple names through the import table and the
  // package of the file being rewritten.
  const imports = new Map<string, string>()
  for (const match of source.matchAll(/^import\s+(?:static\s+)?([\w.$]+);/gm)) {
    const full = match[1]
    if (full === undefined) continue
    imports.set(full.slice(full.lastIndexOf('.') + 1), full)
  }
  const packageName = selfOwner !== undefined ? selfOwner.slice(0, Math.max(0, selfOwner.lastIndexOf('.'))) : ''
  const lookupMember = (word: string, member: string): string | undefined => {
    if (word === 'this') return self.get(member)
    const direct = qualified.get(`${word}.${member}`)
    if (direct !== undefined) return direct
    const imported = imports.get(word)
    if (imported !== undefined) {
      const viaImport = qualified.get(`${imported}.${member}`)
      if (viaImport !== undefined) return viaImport
    }
    if (packageName !== '') {
      const sibling = qualified.get(`${packageName}.${word}.${member}`)
      if (sibling !== undefined) return sibling
    }
    return undefined
  }

  const skipQuoted = (start: number, quote: string): number => {
    let cursor = start + quote.length
    while (cursor < length) {
      if (source[cursor] === '\\') {
        cursor += 2
        continue
      }
      if (source.startsWith(quote, cursor)) return cursor + quote.length
      cursor += 1
    }
    return length
  }

  while (i < length) {
    const char = source[i] as string
    const next = source[i + 1]

    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      const stop = end < 0 ? length : end
      out += source.slice(i, stop)
      i = stop
      continue
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      const stop = end < 0 ? length : end + 2
      out += source.slice(i, stop)
      i = stop
      continue
    }
    if (source.startsWith('"""', i)) {
      const stop = skipQuoted(i, '"""')
      out += source.slice(i, stop)
      i = stop
      continue
    }
    if (char === '"' || char === "'") {
      const stop = skipQuoted(i, char)
      out += source.slice(i, stop)
      i = stop
      continue
    }
    if (char !== undefined && IDENT_START.test(char)) {
      let cursor = i + 1
      while (cursor < length && IDENT_PART.test(source[cursor] as string)) cursor += 1
      const word = source.slice(i, cursor)

      if (source[cursor] === '.' && source[cursor + 1] !== undefined && IDENT_START.test(source[cursor + 1] as string)) {
        let end = cursor + 2
        while (end < length && IDENT_PART.test(source[end] as string)) end += 1
        const member = source.slice(cursor + 1, end)
        const mapped = lookupMember(word, member)
        if (mapped !== undefined && SRG_MEMBER_NAME.test(member)) {
          out += `${word}.${mapped}`
          replacements += 1
          i = end
          continue
        }
        out += source.slice(i, end)
        i = end
        continue
      }

      const own = self.get(word)
      if (own !== undefined && SRG_MEMBER_NAME.test(word) && out[out.length - 1] !== '.') {
        out += own
        replacements += 1
      } else {
        out += word
      }
      i = cursor
      continue
    }
    out += char
    i += 1
  }

  return { text: out, replacements }
}

/**
 * Replace whole identifiers only in code: string literals, char literals, text
 * blocks and comments are copied verbatim. A plain `String.replace` would also
 * rewrite reflection keys such as `"m_233381_"`, which must keep the runtime
 * name.
 */
export function replaceIdentifiersInCode(
  source: string,
  lookup: Map<string, string>,
): { text: string; replacements: number } {
  if (lookup.size === 0) return { text: source, replacements: 0 }
  let out = ''
  let i = 0
  let replacements = 0
  const length = source.length

  const skipQuoted = (start: number, quote: string): number => {
    let cursor = start + quote.length
    while (cursor < length) {
      if (source[cursor] === '\\') {
        cursor += 2
        continue
      }
      if (source.startsWith(quote, cursor)) return cursor + quote.length
      cursor += 1
    }
    return length
  }

  while (i < length) {
    const char = source[i] as string
    const next = source[i + 1]

    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      const stop = end < 0 ? length : end
      out += source.slice(i, stop)
      i = stop
      continue
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      const stop = end < 0 ? length : end + 2
      out += source.slice(i, stop)
      i = stop
      continue
    }
    if (source.startsWith('"""', i)) {
      const stop = skipQuoted(i, '"""')
      out += source.slice(i, stop)
      i = stop
      continue
    }
    if (char === '"' || char === "'") {
      const stop = skipQuoted(i, char)
      out += source.slice(i, stop)
      i = stop
      continue
    }
    if (char !== undefined && IDENT_START.test(char)) {
      let cursor = i + 1
      while (cursor < length && IDENT_PART.test(source[cursor] as string)) cursor += 1
      const word = source.slice(i, cursor)
      const mapped = lookup.get(word)
      if (mapped === undefined) {
        out += word
      } else {
        out += mapped
        replacements += 1
      }
      i = cursor
      continue
    }
    out += char
    i += 1
  }

  return { text: out, replacements }
}

/** Replace only whole SRG member identifiers, leaving strings and short names alone. */
export function rewriteMemberNames(
  source: string,
  map: Map<string, string>,
  pattern?: RegExp,
): { text: string; replacements: number } {
  let filtered = map
  if (pattern !== undefined) {
    filtered = new Map()
    for (const key of map.keys()) if (new RegExp(pattern.source).test(key)) filtered.set(key, map.get(key) as string)
  }
  return replaceIdentifiersInCode(source, filtered)
}

/* -------------------------------------------------------------------------- */
/* mixin annotation strings                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Mixin points at members through string literals:
 *
 *   @Inject(method = {"canEnchant", "m_6081_"}, at = @At("RETURN"))
 *
 * Those literals are invisible to the token rewriter on purpose (a reflection
 * key must keep the runtime name), so they need their own pass: only strings
 * that belong to `method` / `field` / `target` / `value` are touched, and each
 * one must look exactly like an SRG member reference.
 */
const MIXIN_MEMBER_KEYS = new Set(['method', 'field', 'target', 'value'])
/**
 * Mixin member references come in four shapes:
 *   m_6081_            bare name
 *   m_6081_(I)V        name + descriptor
 *   Lowner;m_6081_     qualified name
 *   Lowner;m_6081_(I)V qualified name + descriptor
 */
const MIXIN_MEMBER_LITERAL = /^(L([^;]+);)?([mf]_\d+_)(.*)$/

export interface MixinStringResult {
  text: string
  replacements: number
  /** Annotations left untouched because they set `remap = false`. */
  skipped: number
}

function skipQuotedAt(source: string, start: number, quote: string): number {
  let cursor = start + quote.length
  while (cursor < source.length) {
    if (source[cursor] === '\\') {
      cursor += 2
      continue
    }
    if (source.startsWith(quote, cursor)) return cursor + quote.length
    cursor += 1
  }
  return source.length
}

function findClosingParen(source: string, open: number): number {
  // One lexer for the repository: `matchingIndex` masks the text first, so a `)`
  // inside a literal or a comment cannot end the list.
  return matchingIndex(source, open)
}

/** Positions of top-level `name =` pairs inside an annotation argument list. */
function annotationKeys(span: string): Array<{ key: string; index: number }> {
  const found: Array<{ key: string; index: number }> = []
  // Mask first: literals and comments become spaces of the same length, so an
  // index into the mask is an index into the span, and the identifiers and `=`
  // are the only things left to walk.
  const masked = maskSource(span)
  let depth = 0
  for (let i = 0; i < masked.length; i += 1) {
    const char = masked[i] as string
    if (char === '(') {
      depth += 1
      continue
    }
    if (char === ')') {
      depth = Math.max(0, depth - 1)
      continue
    }
    if (char !== '=' || depth !== 0 || masked[i + 1] === '=' || masked[i - 1] === '!') continue
    let start = i - 1
    while (start >= 0 && /\s/.test(span[start] as string)) start -= 1
    const end = start + 1
    while (start >= 0 && IDENT_PART.test(span[start] as string)) start -= 1
    const key = span.slice(start + 1, end)
    if (key !== '') found.push({ key, index: i })
  }
  return found
}

function rewriteMixinLiteral(
  value: string,
  members: Map<string, string>,
  owners: Map<string, string>,
): string | undefined {
  const match = MIXIN_MEMBER_LITERAL.exec(value)
  if (match === null) return undefined
  const ownerInternal = match[2]
  const raw = match[3] as string
  const suffix = match[4] ?? ''
  if (!/^\([^)]*\)[^\s]*$/.test(suffix) && suffix !== '') return undefined
  const named =
    ownerInternal === undefined
      ? members.get(raw)
      : owners.get(`${ownerInternal.replace(/\//g, '.')}.${raw}`) ?? members.get(raw)
  if (named === undefined || named.includes('(') || named.includes('$')) return undefined
  return `${ownerInternal === undefined ? '' : `L${ownerInternal};`}${named}${suffix}`
}

/**
 * Collapse `{"a", "a"}` inside annotation argument lists. Renaming can make two
 * spellings of the same member (`canEnchant` and `m_6081_`) converge, and a
 * duplicated entry in a mixin selector array is noise, not intent.
 */
function dedupeStringArrays(text: string): string {
  return text.replace(/\{\s*("(?:[^"\\]|\\.)*"(?:\s*,\s*"(?:[^"\\]|\\.)*")*)\s*\}/g, (_match, body: string) => {
    const items = body.match(/"(?:[^"\\]|\\.)*"/g) ?? []
    const unique: string[] = []
    for (const item of items) if (!unique.includes(item)) unique.push(item)
    return unique.length === items.length ? _match : `{${unique.join(', ')}}`
  })
}

function rewriteMixinSpan(span: string, members: Map<string, string>, owners: Map<string, string>): { text: string; replacements: number } {
  const keys = annotationKeys(span)
  const keyAt = (position: number): string | undefined => {
    let current: string | undefined
    for (const entry of keys) {
      if (entry.index > position) break
      current = entry.key
    }
    return current
  }

  let out = ''
  let i = 0
  let replacements = 0
  const firstKeyIndex = keys.length > 0 ? (keys[0] as { index: number }).index : Number.POSITIVE_INFINITY
  while (i < span.length) {
    const char = span[i] as string
    if (char === '"' || char === "'") {
      const stop = skipQuotedAt(span, i, char)
      if (char === '"') {
        const literal = span.slice(i + 1, Math.max(i + 1, stop - 1))
        // A bare first argument is the annotation's implicit `value`
        // (`@Accessor("m_1_")`), which mixin also treats as a member name.
        const key = keyAt(i) ?? (i < firstKeyIndex ? 'value' : undefined)
        const rewritten = key !== undefined && MIXIN_MEMBER_KEYS.has(key) ? rewriteMixinLiteral(literal, members, owners) : undefined
        if (rewritten !== undefined) {
          out += `"${rewritten}"`
          replacements += 1
        } else {
          out += span.slice(i, stop)
        }
      } else {
        out += span.slice(i, stop)
      }
      i = stop
      continue
    }
    out += char
    i += 1
  }
  return { text: replacements > 0 ? dedupeStringArrays(out) : out, replacements }
}

/**
 * Rewrite SRG member names inside mixin annotation strings. Annotations that
 * set `remap = false` keep their literals: Mixin then resolves the strings
 * verbatim, so the SRG spelling is the runtime target and renaming it would
 * break injection. Pass `force` to override that judgement.
 */
export function rewriteMixinAnnotationStrings(
  source: string,
  members: Map<string, string>,
  owners: Map<string, string>,
  options: { force?: boolean } = {},
): MixinStringResult {
  if (members.size === 0 && owners.size === 0) return { text: source, replacements: 0, skipped: 0 }

  let out = ''
  let i = 0
  let replacements = 0
  let skipped = 0

  while (i < source.length) {
    const char = source[i] as string
    const next = source[i + 1]
    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      const stop = end < 0 ? source.length : end
      out += source.slice(i, stop)
      i = stop
      continue
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      const stop = end < 0 ? source.length : end + 2
      out += source.slice(i, stop)
      i = stop
      continue
    }
    if (char === '"' || char === "'") {
      const stop = skipQuotedAt(source, i, char)
      out += source.slice(i, stop)
      i = stop
      continue
    }
    if (char === '@' && next !== undefined && IDENT_START.test(next)) {
      let cursor = i + 2
      while (cursor < source.length && IDENT_PART.test(source[cursor] as string)) cursor += 1
      let open = cursor
      while (open < source.length && /\s/.test(source[open] as string)) open += 1
      if (source[open] !== '(') {
        out += source.slice(i, cursor)
        i = cursor
        continue
      }
      const close = findClosingParen(source, open)
      if (close < 0) {
        out += source.slice(i, cursor)
        i = cursor
        continue
      }
      const span = source.slice(open + 1, close)
      if (options.force !== true && /\bremap\s*=\s*false\b/.test(span)) {
        skipped += 1
        out += source.slice(i, close + 1)
        i = close + 1
        continue
      }
      const result = rewriteMixinSpan(span, members, owners)
      replacements += result.replacements
      out += `${source.slice(i, open + 1)}${result.text})`
      i = close + 1
      continue
    }
    out += char
    i += 1
  }

  return { text: out, replacements, skipped }
}

/** Rewrite every `.java` file under `root` in place. */
export async function rewriteSourceFile(
  root: string,
  table: MappingTable,
  options: { signal?: AbortSignal; mixinStrings?: 'auto' | 'always' | 'never' } = {},
): Promise<{ files: number; warnings: string[]; mixinRewrites: number; mixinSkipped: number }> {
  const map = buildQualifiedMap(table)
  const memberMap = buildMemberMap(table)
  const ownerMap = buildOwnerMemberMap(table)
  const warnings: string[] = []
  if (map.size === 0 && memberMap.size === 0 && ownerMap.size === 0) {
    return { files: 0, warnings: ['No class or member names in the mapping table; sources were left untouched.'], mixinRewrites: 0, mixinSkipped: 0 }
  }
  if (memberMap.size === 0 && ownerMap.size === 0) {
    warnings.push('Mapping table has no SRG-style member names (m_/f_...); member names inside sources are unchanged.')
  }

  const mixinMode = options.mixinStrings ?? 'auto'
  const files = (await walk(root, [], options.signal)).filter((file) => file.toLowerCase().endsWith('.java'))
  let rewritten = 0
  let mixinRewrites = 0
  let mixinSkipped = 0

  for (const file of files) {
    if (options.signal?.aborted === true) break
    const original = await readFile(file, 'utf8')
    let text = original
    let replacements = 0
    if (map.size > 0) {
      // Bare use sites first (the file's imports are still the obfuscated
      // dictionary), then the qualified names — which is what rewrites those
      // imports to their readable spelling.
      const simple = rewriteImportedSimpleNames(text, map)
      text = simple.text
      replacements += simple.replacements
      if (simple.conflicts.length > 0 && warnings.length < 12) {
        warnings.push(`${toPosix(path.relative(root, file))}: left ${simple.conflicts.join(', ')} unchanged.`)
      }
      const fileMap = simple.exclude.length === 0 ? map : withoutKeys(map, simple.exclude)
      const classes = rewriteQualifiedNames(text, fileMap)
      text = classes.text
      replacements += classes.replacements
    }
    const relative = toPosix(path.relative(root, file)).replace(/\.java$/i, '')
    const selfOwner = relative.replace(/\//g, '.')
    if (ownerMap.size > 0) {
      const owners = rewriteOwnerMembers(text, ownerMap, selfOwner)
      text = owners.text
      replacements += owners.replacements
    }
    if (memberMap.size > 0) {
      const members = rewriteMemberNames(text, memberMap)
      text = members.text
      replacements += members.replacements
    }
    if (mixinMode !== 'never' && (memberMap.size > 0 || ownerMap.size > 0)) {
      const mixin = rewriteMixinAnnotationStrings(text, memberMap, ownerMap, { force: mixinMode === 'always' })
      text = mixin.text
      replacements += mixin.replacements
      mixinRewrites += mixin.replacements
      mixinSkipped += mixin.skipped
    }
    if (replacements === 0) continue
    await writeFile(file, text, 'utf8')
    rewritten += 1
  }

  return { files: rewritten, warnings, mixinRewrites, mixinSkipped }
}

/** Count identifiers that look like obfuscated qualified names (`a.b.c`). */
export function looksObfuscated(source: string): boolean {
  return /\b[a-z]{1,3}(?:\.[a-z]{1,3}){2,}\b/.test(source)
}
