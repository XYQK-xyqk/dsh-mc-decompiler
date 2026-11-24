/**
 * `translate` — complete locale files from the source locale and an optional
 * translation table, or export the current table for an external translator.
 *
 * It never machine-translates: values come from the table, from the source
 * locale as a documented fallback, or from what the file already has.
 */

import path from 'node:path'
import { readdir } from 'node:fs/promises'

import { DecompileError } from '../core/errors.js'
import { finishReport, makeReport, type ModuleReport } from '../common/module.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import type { ForwardToolArgs } from './schema.js'
import { detectModId, jsonText, langPath, normalizeSlashes, readJsonFile, readTextFileSafe, writeGenerated } from './util.js'

export type TranslationTable = Record<string, Record<string, string>>

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Accepts `{locale:{key:value}}` or a flat `{key:value}` (applied to every locale). */
export function readTranslationTable(raw: unknown): TranslationTable {
  if (!isPlainObject(raw)) throw new DecompileError('E_BAD_ARGUMENT', 'translation table must be a JSON object')
  const table: TranslationTable = {}
  for (const [locale, value] of Object.entries(raw)) {
    if (isPlainObject(value)) {
      const entries: Record<string, string> = {}
      for (const [key, text] of Object.entries(value)) if (typeof text === 'string') entries[key] = text
      table[locale] = entries
    }
  }
  return table
}

function sortedJson(value: Record<string, unknown>): string {
  const ordered: Record<string, unknown> = {}
  for (const key of Object.keys(value).sort((a, b) => a.localeCompare(b))) ordered[key] = value[key]
  return jsonText(ordered)
}

async function discoverLocales(root: string, modId: string): Promise<string[]> {
  const dir = path.dirname(langPath(root, modId, 'en_us'))
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name.slice(0, -'.json'.length))
      .sort()
  } catch {
    return []
  }
}

export async function runTranslate(args: ForwardToolArgs): Promise<ModuleReport> {
  const modId = args.modId ?? (await detectModId(args.root))
  if (modId === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', `cannot derive the mod id under ${args.root}`, {
      hint: 'Pass modId explicitly, or add `mod_id=` to gradle.properties / modId to mods.toml.',
    })
  }

  const report = makeReport('translate', args.root, '', COPYRIGHT_NOTICE)
  const sourcePath = langPath(args.root, modId, args.locale)
  const source = await readJsonFile(sourcePath)
  if (source === null) {
    report.findings.push({
      file: sourcePath,
      severity: 'error',
      code: 'LANG_SOURCE_MISSING',
      message: `source locale file is missing or not a JSON object: ${normalizeSlashes(path.relative(args.root, sourcePath))}`,
      suggestion: 'Generate it first (mc_mod_toolkit mode="assets") or pass `locale` to an existing file.',
    })
    return finishReport(report)
  }

  const existing = await discoverLocales(args.root, modId)
  const targets = (args.locales.length > 0 ? args.locales : existing.filter((locale) => locale !== args.locale)).filter(
    (locale) => locale !== args.locale,
  )
  if (targets.length === 0) {
    report.findings.push({
      file: sourcePath,
      severity: 'info',
      code: 'NO_TARGET_LOCALES',
      message: `only the source locale (${args.locale}) exists`,
      suggestion: 'Pass `locales: ["zh_cn", "ja_jp"]` to create or complete translation files.',
    })
  }

  let table: TranslationTable = {}
  if (args.translationTablePath !== undefined) {
    const raw = await readJsonFile(args.translationTablePath)
    if (raw === null) {
      report.findings.push({
        file: args.translationTablePath,
        severity: 'error',
        code: 'TABLE_UNREADABLE',
        message: `translation table is missing or invalid JSON: ${args.translationTablePath}`,
      })
      return finishReport(report)
    }
    table = readTranslationTable(raw)
  }

  const sourceKeys = Object.keys(source)
  const perLocale: Array<{ locale: string; missing: number; added: number; fromTable: number; fallback: number; file: string }> = []
  const writtenTable: TranslationTable = {}

  for (const locale of targets) {
    const file = langPath(args.root, modId, locale)
    const current = (await readJsonFile(file)) ?? {}
    const tableValues = table[locale] ?? {}
    const next: Record<string, string> = {}
    let fromTable = 0
    let fallback = 0
    let missing = 0

    for (const key of sourceKeys) {
      const sourceValue = typeof source[key] === 'string' ? (source[key] as string) : String(source[key] ?? '')
      const existingValue = typeof current[key] === 'string' ? (current[key] as string) : undefined
      const tableValue = tableValues[key]
      if (existingValue !== undefined) {
        next[key] = existingValue
        continue
      }
      missing += 1
      if (tableValue !== undefined) {
        next[key] = tableValue
        fromTable += 1
      } else {
        next[key] = sourceValue
        fallback += 1
      }
    }
    // Keep keys the file already has but the source no longer does — they may be dynamic.
    for (const [key, value] of Object.entries(current)) {
      if (!(key in next) && typeof value === 'string') next[key] = value
    }

    writtenTable[locale] = { ...next }
    const pending = Object.keys(next).length > 0
    if (pending) {
      const outcome = await writeGenerated(file, sortedJson(next), { dryRun: args.dryRun, overwrite: true })
      report.files.push(outcome)
    }

    if (missing > 0) {
      report.findings.push({
        file,
        severity: fallback > 0 ? 'warning' : 'info',
        code: fallback > 0 ? 'TRANSLATION_FALLBACK' : 'TRANSLATION_FILLED',
        message:
          fallback > 0
            ? `${locale}: ${missing} key(s) were missing; ${fallback} copied from ${args.locale} and still need a real translation`
            : `${locale}: ${missing} key(s) filled from the translation table`,
        suggestion: fallback > 0 ? `Provide ${locale} values via translationTablePath, then rerun.` : undefined,
      })
    }
    perLocale.push({ locale, missing, added: missing, fromTable, fallback, file })
  }

  if (args.exportPath !== undefined) {
    const exportTable: TranslationTable = { [args.locale]: {} as Record<string, string> }
    for (const key of Object.keys(source)) exportTable[args.locale][key] = String(source[key] ?? '')
    for (const locale of existing) {
      if (locale === args.locale) continue
      const current = (await readJsonFile(langPath(args.root, modId, locale))) ?? {}
      const entries: Record<string, string> = {}
      for (const [key, value] of Object.entries(current)) if (typeof value === 'string') entries[key] = value
      exportTable[locale] = entries
    }
    const outcome = await writeGenerated(args.exportPath, jsonText(exportTable), { dryRun: args.dryRun, overwrite: args.overwrite })
    report.files.push(outcome)
    report.notes.push(`translation table exported to ${outcome.path}`)
  }

  const totalMissing = perLocale.reduce((sum, entry) => sum + entry.missing, 0)
  const totalFallback = perLocale.reduce((sum, entry) => sum + entry.fallback, 0)
  report.summary =
    `${sourceKeys.length} source key(s) in ${args.locale}, ${targets.length} target locale(s), ` +
    `${totalMissing} missing filled (${totalFallback} still English)`
  report.data = {
    modId,
    sourceLocale: args.locale,
    sourceKeys: sourceKeys.length,
    locales: perLocale,
    table: Object.keys(writtenTable).length > 0 ? writtenTable : undefined,
    fallback: totalFallback,
  }
  if (targets.length > 0) {
    report.data.tables = [
      {
        title: 'Locale completion',
        headers: ['locale', 'missing', 'from table', 'english fallback'],
        rows: perLocale.map((entry) => [entry.locale, String(entry.missing), String(entry.fromTable), String(entry.fallback)]),
      },
    ]
  }
  report.nextSteps.push('Review the copied English placeholders before shipping — they read as untranslated text in-game.')
  return finishReport(report)
}

/** Read a lang file as a string map, tolerant of a missing file. */
export async function readLangMap(root: string, modId: string, locale: string): Promise<Record<string, string>> {
  const file = langPath(root, modId, locale)
  const raw = await readJsonFile(file)
  const out: Record<string, string> = {}
  if (raw === null) return out
  for (const [key, value] of Object.entries(raw)) if (typeof value === 'string') out[key] = value
  return out
}

/** Exposed for the release check, which only needs the file to exist and parse. */
export async function langFileStatus(root: string, modId: string, locale: string): Promise<'ok' | 'missing' | 'invalid'> {
  const file = langPath(root, modId, locale)
  const text = await readTextFileSafe(file)
  if (text === null) return 'missing'
  try {
    const parsed: unknown = JSON.parse(text)
    return isPlainObject(parsed) ? 'ok' : 'invalid'
  } catch {
    return 'invalid'
  }
}
