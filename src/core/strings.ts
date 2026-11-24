/**
 * Hardcoded string extraction.
 *
 * A mod jar carries its literals in the constant pool; this mode pulls the
 * `CONSTANT_String` entries out of every class, groups identical values and can
 * write a machine-readable list. It is the fastest way to find embedded URLs,
 * command names or leftover debug text when the source is not available.
 */

import { ZipArchive } from './zip.js'
import { readClassCode } from './code-reader.js'
import { compileFilters, type FilterSet } from './filters.js'
import { writeFile } from 'node:fs/promises'
import { ensureDir } from '../util/fsx.js'
import path from 'node:path'

export interface StringValueEntry {
  value: string
  /** Classes that contain this literal, truncated to 8. */
  classes: string[]
  occurrences: number
}

export interface StringReport {
  jarPath: string
  classesScanned: number
  classesWithStrings: number
  totalStrings: number
  uniqueStrings: number
  minLength: number
  excludedClasses: number
  truncated: boolean
  entries: StringValueEntry[]
  /** Path of the exported list, when `outputPath` was supplied. */
  outputPath?: string
  warnings: string[]
}

export interface StringExtractionOptions {
  minLength?: number
  maxUnique?: number
  maxPerClass?: number
  maxClassBytes?: number
  exclude?: readonly string[]
  outputPath?: string
  signal?: AbortSignal
  archive?: ZipArchive
}

const DEFAULT_MIN_LENGTH = 4
const DEFAULT_MAX_UNIQUE = 2000
const DEFAULT_MAX_PER_CLASS = 400
const DEFAULT_MAX_CLASS_BYTES = 8 * 1024 * 1024

/** Literals nobody needs in a report: descriptors, type names, format strings. */
export function isInterestingString(value: string, minLength: number): boolean {
  if (value.length < minLength) return false
  if (value.startsWith('(') || value.startsWith('L') || value.endsWith(';')) return false
  if (/^[\d\s.,;:+\-*/=_()[\]{}<>|&^%$#@!~`'"\\]+$/.test(value)) return false
  return true
}

export async function extractStrings(jarPath: string, options: StringExtractionOptions = {}): Promise<StringReport> {
  const minLength = Math.max(1, options.minLength ?? DEFAULT_MIN_LENGTH)
  const maxUnique = Math.max(1, options.maxUnique ?? DEFAULT_MAX_UNIQUE)
  const maxPerClass = Math.max(1, options.maxPerClass ?? DEFAULT_MAX_PER_CLASS)
  const maxClassBytes = options.maxClassBytes ?? DEFAULT_MAX_CLASS_BYTES
  const filters: FilterSet = compileFilters(options.exclude)
  const own = options.archive === undefined
  const archive = options.archive ?? (await ZipArchive.open(jarPath, {}))

  const warnings: string[] = []
  const values = new Map<string, StringValueEntry>()
  let classesScanned = 0
  let classesWithStrings = 0
  let totalStrings = 0
  let excludedClasses = 0
  let truncated = false

  try {
    const classEntries = archive.filter((entry) => entry.name.toLowerCase().endsWith('.class'))
    for (const entry of classEntries) {
      if (options.signal?.aborted === true) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      if (filters.matches(entry.name)) {
        excludedClasses += 1
        continue
      }
      if (entry.uncompressedSize > maxClassBytes) {
        warnings.push(`skipped ${entry.name}: ${entry.uncompressedSize} bytes exceeds maxClassBytes`)
        continue
      }

      let structure
      try {
        structure = readClassCode(await archive.read(entry))
      } catch (error) {
        warnings.push(`skipped ${entry.name}: ${(error as Error).message}`)
        continue
      }

      classesScanned += 1
      const seen = new Set<string>()
      let perClass = 0
      for (const value of structure.strings) {
        if (!isInterestingString(value, minLength)) continue
        if (seen.has(value)) continue
        seen.add(value)
        totalStrings += 1
        perClass += 1
        if (perClass > maxPerClass) {
          truncated = true
          break
        }
        const existing = values.get(value)
        if (existing !== undefined) {
          existing.occurrences += 1
          if (existing.classes.length < 8 && !existing.classes.includes(structure.name)) existing.classes.push(structure.name)
        } else if (values.size < maxUnique) {
          values.set(value, { value, classes: [structure.name], occurrences: 1 })
        } else {
          truncated = true
        }
      }
      if (seen.size > 0) classesWithStrings += 1
    }
  } finally {
    if (own) await archive.close()
  }

  const entries = [...values.values()]
    .sort((left, right) => right.occurrences - left.occurrences || right.value.length - left.value.length)
    .slice(0, maxUnique)

  const report: StringReport = {
    jarPath,
    classesScanned,
    classesWithStrings,
    totalStrings,
    uniqueStrings: values.size,
    minLength,
    excludedClasses,
    truncated,
    entries,
    warnings,
  }

  if (options.outputPath !== undefined) {
    const target = path.resolve(options.outputPath)
    await ensureDir(path.dirname(target))
    await writeFile(`${target}.json`, `${JSON.stringify(report, undefined, 2)}\n`, 'utf8')
    await writeFile(
      `${target}.txt`,
      `${entries.map((entry) => entry.value.replace(/\r?\n/g, '\\n')).join('\n')}\n`,
      'utf8',
    )
    report.outputPath = target
  }

  return report
}

export function describeStrings(report: StringReport): string {
  return `${report.uniqueStrings} unique literal(s) from ${report.classesWithStrings}/${report.classesScanned} class(es)`
}
