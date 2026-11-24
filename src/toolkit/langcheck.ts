/**
 * Language-file consistency audit.
 *
 * A mod's strings break in three ways that the game reports only as a raw key in
 * the tooltip: code asks for a key no locale defines, one locale drifted from
 * `en_us` (missing entry, different `%s` count), and entries nobody references
 * stay behind after a rename. `packcheck` only compares registered block/item ids
 * against `en_us`; this module reads every locale and every `translatable(...)`.
 */

import path from 'node:path'

import { readTextFile, walkFiles } from './javasource.js'
import type { Finding } from './types.js'

export interface LangCheckOptions {
  root: string
  maxFiles?: number
  signal?: AbortSignal
  /** Locale everything else is compared against. Defaults to `en_us`. */
  defaultLocale?: string
  /** Also report entries nothing references (default true). */
  reportUnused?: boolean
}

export interface LangCheckResult {
  /** Number of lang JSON files that were read. */
  files: number
  /** Distinct keys across every locale and namespace. */
  keyCount: number
  locales: Array<{ locale: string; namespace: string; keys: number; file: string }>
  missing: Array<{ key: string; file: string; line: number }>
  parity: Array<{ key: string; present: string[]; missingFrom: string[] }>
  unused: string[]
  findings: Finding[]
  warnings: string[]
}

/**
 * Key prefixes the game resolves from a registry id instead of a literal
 * `translatable("...")` call, so "no code reference" is not a smell for them.
 */
const ENGINE_PREFIXES = [
  'block.',
  'item.',
  'entity.',
  'effect.',
  'enchantment.',
  'biome.',
  'painting.',
  'instrument.',
  'attribute.',
  'jukebox_song.',
  'trim_pattern.',
  'trim_material.',
  'subtitles.',
  'sound.',
  'stat.',
  'death.',
  'advancements.',
  'container.',
]

/** `Component.translatable("k")`, `translate("k")` and friends. */
const KEY_USE_PATTERNS = [
  /\btranslatable\s*\(\s*"([^"]+)"/g,
  /\btranslate\s*\(\s*"([^"]+)"/g,
  /\bgetTranslation\s*\(\s*"([^"]+)"/g,
]

const PLACEHOLDER = /%(?:\d+\$)?[-#+ 0,(]*\d*(?:\.\d+)?[a-zA-Z]/g

function normalize(relative: string): string {
  return relative.split(path.sep).join('/')
}

function isEngineKey(key: string): boolean {
  return ENGINE_PREFIXES.some((prefix) => key.startsWith(prefix))
}

/** Placeholder specifiers in `value`, sorted, so `%s %s` and `%s` differ. */
function placeholders(value: string): string[] {
  return [...value.matchAll(PLACEHOLDER)].map((match) => match[0]).sort()
}

function lineOfKey(text: string, key: string): number {
  const needle = `"${key}"`
  const lines = text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    if ((lines[index] as string).includes(needle)) return index + 1
  }
  return 0
}

/** Run the audit. */
export async function checkLang(options: LangCheckOptions): Promise<LangCheckResult> {
  const findings: Finding[] = []
  const warnings: string[] = []
  const defaultLocale = options.defaultLocale ?? 'en_us'
  const walkOptions = { maxFiles: options.maxFiles, signal: options.signal }

  const langFiles = await walkFiles(
    options.root,
    (relative) => /(?:^|\/)assets\/[^/]+\/lang\/[^/]+\.json$/.test(normalize(relative)),
    walkOptions,
  )

  if (langFiles.length === 0) {
    findings.push({
      severity: 'error',
      code: 'NO_LANG_FILES',
      message: 'No assets/<namespace>/lang/<locale>.json files were found',
      suggestion: 'Run mode="assets" to generate en_us/zh_cn, or point root at the mod that owns the strings.',
    })
  }

  /** locale -> key -> { value, file, line } */
  const locales = new Map<string, Map<string, { value: unknown; file: string; line: number }>>()
  const perFile: LangCheckResult['locales'] = []
  const keyLocales = new Map<string, string[]>()

  for (const relativeRaw of langFiles) {
    const relative = normalize(relativeRaw)
    const match = /assets\/([^/]+)\/lang\/([^/]+)\.json$/.exec(relative)
    const namespace = match?.[1] ?? 'minecraft'
    const locale = match?.[2] ?? 'en_us'
    const text = await readTextFile(path.join(options.root, relative))
    if (text === undefined) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      findings.push({
        file: relative,
        severity: 'error',
        code: 'LANG_INVALID_JSON',
        message: `${locale}.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        suggestion: 'Fix the trailing comma or unescaped quote; the game refuses to load a broken lang file.',
      })
      continue
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      findings.push({
        file: relative,
        severity: 'error',
        code: 'LANG_INVALID_SHAPE',
        message: `${locale}.json is not a JSON object of key -> string`,
        suggestion: 'Language files map flat keys to strings; remove arrays or nested objects.',
      })
      continue
    }
    const table = locales.get(locale) ?? new Map<string, { value: unknown; file: string; line: number }>()
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!table.has(key)) table.set(key, { value, file: relative, line: lineOfKey(text, key) })
      const bucket = keyLocales.get(key) ?? []
      if (!bucket.includes(locale)) bucket.push(locale)
      keyLocales.set(key, bucket)
    }
    locales.set(locale, table)
    perFile.push({ locale, namespace, keys: table.size, file: relative })
  }

  /* 1. Keys the code asks for that no locale defines. */
  const codeUses = new Map<string, { file: string; line: number }>()
  const javaFiles = await walkFiles(options.root, (relative) => /\.java$/i.test(relative), walkOptions)
  for (const relativeRaw of javaFiles) {
    const relative = normalize(relativeRaw)
    const text = await readTextFile(path.join(options.root, relativeRaw))
    if (text === undefined) continue
    const lines = text.split(/\r?\n/)
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] as string
      for (const pattern of KEY_USE_PATTERNS) {
        pattern.lastIndex = 0
        let match: RegExpExecArray | null
        while ((match = pattern.exec(line)) !== null) {
          const key = match[1]
          if (key === undefined || key === '') continue
          if (!codeUses.has(key)) codeUses.set(key, { file: relative, line: index + 1 })
        }
      }
    }
  }

  const allKeys = new Set<string>()
  for (const table of locales.values()) for (const key of table.keys()) allKeys.add(key)

  const missing: LangCheckResult['missing'] = []
  for (const [key, site] of codeUses) {
    // `translate(condition ? "a" : "b")` and similar dynamic keys cannot be
    // checked statically; only report keys that look like literals.
    if (key.includes(' ') || key.includes('${')) continue
    if (!allKeys.has(key)) {
      missing.push({ key, file: site.file, line: site.line })
      findings.push({
        file: site.file,
        line: site.line,
        severity: 'error',
        code: 'MISSING_LANG_KEY',
        message: `Code uses key "${key}" but no locale defines it`,
        suggestion: `Add "${key}" to assets/<namespace>/lang/${defaultLocale}.json (mode="assets" can create the file).`,
      })
    }
  }

  /* 2. Locale drift: every other locale must cover the default locale's keys. */
  const baseline = locales.get(defaultLocale)
  const parity: LangCheckResult['parity'] = []
  if (baseline === undefined && locales.size > 0) {
    warnings.push(`The default locale ${defaultLocale}.json does not exist; parity checks were skipped.`)
  }
  if (baseline !== undefined) {
    for (const [locale, table] of locales) {
      if (locale === defaultLocale) continue
      for (const [key, entry] of baseline) {
        if (table.has(key)) continue
        const record = parity.find((candidate) => candidate.key === key)
        if (record === undefined) {
          parity.push({ key, present: [defaultLocale], missingFrom: [locale] })
        } else {
          record.present.push(defaultLocale)
          record.missingFrom.push(locale)
        }
        findings.push({
          file: entry.file,
          line: entry.line,
          severity: 'warning',
          code: 'MISSING_LOCALE_KEY',
          message: `"${key}" exists in ${defaultLocale} but not in ${locale}`,
          suggestion: `Copy the key into ${locale}.json and translate the value; players on that locale see the raw key.`,
        })
      }
    }

    /* 3. Placeholder drift: `%s` count must match, or `String.format` throws. */
    for (const [locale, table] of locales) {
      if (locale === defaultLocale) continue
      for (const [key, entry] of baseline) {
        const other = table.get(key)
        if (other === undefined) continue
        const expected = placeholders(String(entry.value))
        const actual = placeholders(String(other.value))
        if (expected.join('|') === actual.join('|')) continue
        findings.push({
          file: other.file,
          line: other.line,
          severity: 'warning',
          code: 'LANG_PLACEHOLDER_MISMATCH',
          message: `"${key}" uses [${expected.join(', ')}] in ${defaultLocale} but [${actual.join(', ')}] in ${locale}`,
          suggestion: 'Keep the same number and order of format specifiers; a mismatch throws at format time.',
        })
      }
    }
  }

  /* 4. Entries nothing references and that the game does not resolve itself. */
  const unused: string[] = []
  if (options.reportUnused !== false) {
    for (const key of [...allKeys].sort()) {
      if (isEngineKey(key) || codeUses.has(key)) continue
      unused.push(key)
    }
    for (const key of unused.slice(0, 100)) {
      const site = [...locales.entries()].find(([, table]) => table.has(key))
      const entry = site?.[1].get(key)
      findings.push({
        file: entry?.file,
        line: entry?.line,
        severity: 'info',
        code: 'UNUSED_LANG_KEY',
        message: `"${key}" is defined but never referenced`,
        suggestion: 'Delete it, or it is an engine key with an unusual prefix (add the prefix to the engine list in the report note).',
      })
    }
  }

  if (allKeys.size === 0 && langFiles.length > 0) {
    warnings.push('Every lang file parsed but none contained a key.')
  }
  if (codeUses.size === 0) {
    warnings.push('No translatable("key") calls were found: the parity check only covers keys other locales dropped.')
  }

  return {
    files: langFiles.length,
    keyCount: allKeys.size,
    locales: perFile.sort((left, right) => left.locale.localeCompare(right.locale)),
    missing: missing.slice(0, 200),
    parity: parity.slice(0, 200),
    unused: unused.slice(0, 200),
    findings,
    warnings,
  }
}
