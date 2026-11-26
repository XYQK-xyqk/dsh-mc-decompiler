/**
 * Jar-in-Jar (JiJ) payload handling.
 *
 * Fabric API and a handful of other mods ship no classes of their own: the real
 * code sits in `META-INF/jars/*.jar` (Fabric) or `META-INF/jarjar/*.jar`
 * (Forge/NeoForge). Until 1.0.1 the tool only reported those names and told the
 * caller to extract one by hand.
 *
 * This module keeps that read-only discovery intact and adds the mechanics the
 * opt-in `includeNestedJars` flag needs: select the payloads (optionally by
 * glob), unpack them into a scratch directory, and hand the caller absolute
 * paths it can feed back into the normal decompile / audit pipeline.
 *
 * Everything here is deliberately boring: a copied payload is a plain file on
 * disk, so the cache, mappings, audit log and compliance rules of the parent
 * call apply to it unchanged.
 */

import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DecompileError } from './errors.js'
import type { ZipArchive } from './zip.js'

/** Directory prefixes that hold JiJ payloads, in detection order. */
export const NESTED_JAR_PREFIXES = ['META-INF/jars/', 'META-INF/jarjar/'] as const

/** How many payloads a single call unpacks before it stops. */
export const DEFAULT_NESTED_MAX_JARS = 16

/** Cap on one payload, in bytes; mirrors the zip reader's default entry limit. */
export const DEFAULT_NESTED_MAX_BYTES = 16 * 1024 * 1024

/** One payload that was selected and (after `extractNestedJars`) written out. */
export interface NestedJarPayload {
  /** Full entry name inside the parent jar, e.g. `META-INF/jars/api-base.jar`. */
  entry: string
  /** Sanitized file name used for the scratch file and the output subdirectory. */
  fileName: string
  /** Size of the inflated payload in bytes. */
  sizeBytes: number
  /** SHA-256 of the inflated payload. */
  sha256: string
  /** Absolute path of the extracted copy; undefined until extracted. */
  path?: string
}

/** Why a candidate payload was left out. */
export interface NestedJarSkip {
  entry: string
  reason: string
}

export interface NestedJarSelection {
  payloads: NestedJarPayload[]
  skipped: NestedJarSkip[]
  warnings: string[]
}

export interface SelectNestedJarOptions {
  /** Glob filter; comma-separated patterns are allowed. Omit to take every payload. */
  filter?: string
  /** Cap on how many payloads are kept. Defaults to `DEFAULT_NESTED_MAX_JARS`. */
  maxJars?: number
  /** Cap on one payload in bytes. Defaults to `DEFAULT_NESTED_MAX_BYTES`. */
  maxBytes?: number
  /**
   * When no entry sits under a known JiJ prefix, also accept `.jar` entries from
   * anywhere in the archive. Used for jars with no top-level classes, where the
   * payload location is non-standard but unambiguous.
   */
  allowAnyJarWhenEmpty?: boolean
}

/* -------------------------------------------------------------------------- */
/* discovery                                                                  */
/* -------------------------------------------------------------------------- */

export function isNestedJarEntry(entryName: string): boolean {
  return /\.jar$/i.test(entryName) && NESTED_JAR_PREFIXES.some((prefix) => entryName.startsWith(prefix))
}

/** Every `.jar` entry under a JiJ prefix, in archive order. */
export function listNestedJarEntries(archive: ZipArchive): string[] {
  const found: string[] = []
  for (const entry of archive.entries) {
    if (entry.isDirectory) continue
    if (isNestedJarEntry(entry.name)) found.push(entry.name)
  }
  return found
}

/** Turn an entry name into a file name that is safe on every platform. */
export function nestedJarFileName(entryName: string, index = 0): string {
  const base = entryName.split('/').pop() ?? `nested-${index + 1}.jar`
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[.]+/, '')
  const named = cleaned === '' || /^\.?$/.test(cleaned) ? `nested-${index + 1}.jar` : cleaned
  // Prefix the index so two payloads that share a base name keep distinct
  // output directories (`api.jar` in two sub-modules is common).
  return `${String(index + 1).padStart(2, '0')}-${named}`
}

/**
 * Match one glob against a payload.
 *
 * The shared `globToRegExp` rewrites every dot to a slash (it is built for Java
 * package paths), so a filter like "*.jar" would come back as two path segments
 * and match nothing. Payload filters are file names, so this matcher keeps dots
 * literal and only special-cases `*`, `**` and `?`.
 */
export function matchNestedJarGlob(pattern: string, entryName: string): boolean {
  const normalized = pattern.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (normalized === '') return true
  const body = normalized
    .split('')
    .map((char) => {
      if (char === '*') return '\u0000'
      if (char === '?') return '\u0001'
      return char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('')
    .replace(/\u0000\u0000/g, '.*')
    .replace(/\u0000/g, '[^/]*')
    .replace(/\u0001/g, '.')
  const regex = new RegExp(`^${body}$`)
  if (regex.test(entryName)) return true
  const fileName = entryName.split('/').pop() ?? entryName
  return regex.test(fileName)
}

/** True when a filter string (comma-separated globs) accepts the payload. */
export function matchNestedJarFilter(filter: string | undefined, entryName: string): boolean {
  const patterns = (filter ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
  if (patterns.length === 0) return true
  return patterns.some((pattern) => matchNestedJarGlob(pattern, entryName))
}

/**
 * Pick the payloads to unpack. Nothing is extracted here, so a filtered-out or
 * oversized payload costs a stat, not an inflate.
 */
export function selectNestedJars(
  archive: ZipArchive,
  options: SelectNestedJarOptions = {},
): NestedJarSelection {
  const maxJars = options.maxJars ?? DEFAULT_NESTED_MAX_JARS
  const maxBytes = options.maxBytes ?? DEFAULT_NESTED_MAX_BYTES
  const warnings: string[] = []
  const skipped: NestedJarSkip[] = []

  let candidates = listNestedJarEntries(archive)
  if (candidates.length === 0 && options.allowAnyJarWhenEmpty === true) {
    const anywhere = archive.entries
      .filter((entry) => !entry.isDirectory && /\.jar$/i.test(entry.name))
      .map((entry) => entry.name)
    if (anywhere.length > 0) {
      warnings.push(
        `No payload under ${NESTED_JAR_PREFIXES.join(' or ')}, but ${anywhere.length} .jar entry(ies) are present; treating them as Jar-in-Jar payloads.`,
      )
      candidates = anywhere
    }
  }

  const byName = new Map(archive.entries.map((entry) => [entry.name, entry]))
  const payloads: NestedJarPayload[] = []
  let index = 0
  for (const entryName of candidates) {
    if (!matchNestedJarFilter(options.filter, entryName)) {
      skipped.push({ entry: entryName, reason: 'filtered out by nestedJarFilter' })
      continue
    }
    const entry = byName.get(entryName)
    if (entry === undefined) continue
    if (entry.uncompressedSize > maxBytes) {
      skipped.push({
        entry: entryName,
        reason: `larger than the ${(maxBytes / 1024 / 1024).toFixed(0)} MiB payload limit`,
      })
      continue
    }
    if (payloads.length >= maxJars) {
      skipped.push({ entry: entryName, reason: `beyond the ${maxJars} payload limit` })
      continue
    }
    payloads.push({
      entry: entryName,
      fileName: nestedJarFileName(entryName, index),
      sizeBytes: entry.uncompressedSize,
      sha256: '',
    })
    index += 1
  }

  if (payloads.length === 0 && candidates.length > 0) {
    warnings.push(
      `nestedJarFilter matched none of the ${candidates.length} Jar-in-Jar payload(s); the call ran on the parent jar only.`,
    )
  }
  return { payloads, skipped, warnings }
}

/* -------------------------------------------------------------------------- */
/* scratch directory + extraction                                             */
/* -------------------------------------------------------------------------- */

/**
 * Create the scratch directory that holds the extracted payloads.
 *
 * The directory sits next to the output target when that parent exists (so it
 * stays on the same volume and is easy to find while debugging), and in the OS
 * temp directory otherwise. It is always created empty and removed by
 * `disposeNestedWorkspace`.
 */
export async function createNestedWorkspace(parentDir?: string): Promise<string> {
  const base = parentDir !== undefined && parentDir.trim() !== '' ? parentDir : tmpdir()
  try {
    return await mkdtemp(path.join(base, '.nested-'))
  } catch (error) {
    if (base === tmpdir()) {
      throw new DecompileError('E_OUTPUT_NOT_WRITABLE', `Cannot create a scratch directory for nested jars in ${base}`, {
        cause: error,
        hint: 'Pass a writable outputDir, or check the temp directory permissions.',
      })
    }
    return await mkdtemp(path.join(tmpdir(), '.nested-'))
  }
}

/** Remove the scratch directory; never throws. */
export async function disposeNestedWorkspace(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true }).catch(() => undefined)
}

/** Inflate the selected payloads into `workspace` and fill in `path`/`sha256`. */
export async function extractNestedJars(
  archive: ZipArchive,
  selection: NestedJarSelection,
  workspace: string,
): Promise<NestedJarPayload[]> {
  const extracted: NestedJarPayload[] = []
  for (const payload of selection.payloads) {
    let bytes: Buffer
    try {
      bytes = await archive.read(payload.entry)
    } catch (error) {
      selection.skipped.push({ entry: payload.entry, reason: `could not be read: ${(error as Error).message}` })
      continue
    }
    const target = path.join(workspace, payload.fileName)
    await writeFile(target, bytes)
    extracted.push({
      ...payload,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      path: target,
    })
  }
  if (extracted.length === 0 && selection.payloads.length > 0) {
    selection.warnings.push('Every selected Jar-in-Jar payload failed to extract; nothing was analysed.')
  }
  return extracted
}

/**
 * Select, extract and clean up in one call.
 *
 * The scratch directory is created only when at least one payload survived the
 * filter, and it is removed in `finally` so a timeout, a cancellation or a
 * backend failure cannot leave it behind.
 */
export async function withNestedJars<T>(
  archive: ZipArchive,
  options: SelectNestedJarOptions & { parentDir?: string },
  body: (payloads: NestedJarPayload[], selection: NestedJarSelection) => Promise<T>,
): Promise<{ nestedJarResults?: T; selection: NestedJarSelection }> {
  const selection = selectNestedJars(archive, options)
  if (selection.payloads.length === 0) return { selection }
  const workspace = await createNestedWorkspace(options.parentDir)
  try {
    const extracted = await extractNestedJars(archive, selection, workspace)
    if (extracted.length === 0) return { selection }
    const nestedJarResults = await body(extracted, selection)
    return { nestedJarResults, selection }
  } finally {
    await disposeNestedWorkspace(workspace)
  }
}