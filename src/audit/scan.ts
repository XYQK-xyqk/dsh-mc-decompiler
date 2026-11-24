/**
 * Jar reading for the reverse-audit modes.
 *
 * The audit path deliberately never decompiles: it walks the constant pool and
 * the `Code` attributes (`core/code-reader.ts`), so it works on jars whose
 * sources the user may not redistribute. One scan object is shared by every
 * mode of a call, which keeps a report call cheap.
 */

import { stat } from 'node:fs/promises'

import { compileFilters } from '../core/filters.js'
import { DecompileError } from '../core/errors.js'
import { readClassCode, type ClassCode } from '../core/code-reader.js'
import { ZipArchive, type ZipEntry } from '../core/zip.js'

export interface AuditClass {
  /** Archive entry name, e.g. `com/example/Foo.class`. */
  entry: string
  internalName: string
  /** Dot form. */
  name: string
  code: ClassCode
  bytes: number
}

export interface AuditScan {
  jarPath: string
  archive: ZipArchive
  classes: AuditClass[]
  resources: ZipEntry[]
  warnings: string[]
  truncated: boolean
  classesScanned: number
  classesSkipped: number
}

export interface ScanJarOptions {
  maxClasses?: number
  maxClassBytes?: number
  exclude?: readonly string[]
  signal?: AbortSignal
}

/** Open a jar with a clear error when the path is not a readable file. */
export async function openJar(jarPath: string): Promise<ZipArchive> {
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(jarPath)
  } catch {
    throw new DecompileError('E_JAR_NOT_FOUND', `jar does not exist: ${jarPath}`, {
      hint: 'Pass the mod jar path; relative paths resolve from the session cwd.',
    })
  }
  if (!info.isFile()) {
    throw new DecompileError('E_JAR_NOT_A_FILE', `not a file: ${jarPath}`, {
      hint: 'Pass the .jar itself, not its directory.',
    })
  }
  try {
    return await ZipArchive.open(jarPath, { maxEntryBytes: 256 * 1024 * 1024 })
  } catch (error) {
    throw new DecompileError('E_JAR_INVALID', `cannot read jar ${jarPath}: ${(error as Error).message}`, {
      hint: 'The file may be truncated or not a zip; re-download it.',
    })
  }
}

export async function scanJar(jarPath: string, options: ScanJarOptions = {}): Promise<AuditScan> {
  const archive = await openJar(jarPath)
  const maxClasses = options.maxClasses ?? 5000
  const maxClassBytes = options.maxClassBytes ?? 8 * 1024 * 1024
  const filters = compileFilters(options.exclude)

  const classes: AuditClass[] = []
  const resources: ZipEntry[] = []
  const warnings: string[] = []
  let classesScanned = 0
  let classesSkipped = 0
  let truncated = false

  try {
    for (const entry of archive.entries) {
      if (options.signal?.aborted === true) {
        throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      }
      if (entry.isDirectory) continue
      const lower = entry.name.toLowerCase()
      if (!lower.endsWith('.class')) {
        resources.push(entry)
        continue
      }
      if (filters.matches(entry.name)) {
        classesSkipped += 1
        continue
      }
      if (classes.length >= maxClasses) {
        // Count what the cap dropped, so a report can say how much it did not see.
        truncated = true
        classesSkipped += 1
        continue
      }
      if (entry.uncompressedSize > maxClassBytes) {
        warnings.push(`skipped ${entry.name}: larger than maxClassBytes`)
        classesSkipped += 1
        continue
      }
      let code: ClassCode
      try {
        code = readClassCode(await archive.read(entry))
      } catch (error) {
        warnings.push(`skipped ${entry.name}: ${(error as Error).message}`)
        classesSkipped += 1
        continue
      }
      classesScanned += 1
      classes.push({
        entry: entry.name,
        internalName: code.internalName,
        name: code.name,
        code,
        bytes: entry.uncompressedSize,
      })
    }
  } catch (error) {
    await archive.close()
    throw error
  }

  if (truncated) warnings.push(`stopped after ${maxClasses} classes; raise maxClasses to see the rest`)

  return { jarPath, archive, classes, resources, warnings, truncated, classesScanned, classesSkipped }
}

export async function closeScan(scan: AuditScan): Promise<void> {
  await scan.archive.close()
}

/* -------------------------------------------------------------------------- */
/* small shared predicates                                                    */
/* -------------------------------------------------------------------------- */

/** Last segment of a dotted or slashed name. */
export function simpleName(name: string): string {
  const parts = name.split(/[./]/)
  return parts[parts.length - 1] ?? name
}

/** `a`, `b7`, `aa` — what a shrinking obfuscator hands out. */
export function looksShortObfuscated(segment: string): boolean {
  return /^[a-zA-Z]{1,2}\d{0,2}$/.test(segment)
}

export function isReadableText(value: string): boolean {
  if (value.length < 4) return false
  let letters = 0
  let printable = 0
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 32 && code < 127) printable += 1
    if (/[A-Za-z]/.test(char)) letters += 1
  }
  if (printable / value.length < 0.9) return false
  return letters / value.length >= 0.6
}

/** Shannon entropy of a string's bytes, 0..8; high values look compressed/encrypted. */
export function stringEntropy(value: string): number {
  if (value.length === 0) return 0
  const counts = new Map<string, number>()
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1)
  let entropy = 0
  for (const count of counts.values()) {
    const p = count / value.length
    entropy -= p * Math.log2(p)
  }
  return entropy
}

export const BASE64_LIKE = /^[A-Za-z0-9+/=]{16,}$/
export const HEX_LIKE = /^(?:[0-9a-fA-F]{2}){8,}$/

/**
 * Would this literal survive as an encoded blob?
 *
 * `BASE64_LIKE` only says "the characters are in the base64 alphabet", which is
 * also true of `showFoodValuesInTooltip` — every camelCase config key and every
 * English word without punctuation. Decoding those with `Buffer.from(text,
 * 'base64')` yields bytes that fail the printable check, so the decoder itself
 * is safe; but the *heuristic* that reports "encrypted string" needs a stricter
 * shape or it fires on ordinary mod literals.
 *
 * A real base64 blob is long, has no whitespace, is a multiple of four, and
 * mixes upper case, lower case and digits. Hex is accepted on its own because
 * the pattern is already unambiguous.
 */
export function looksEncodedBlob(value: string): boolean {
  if (value.length < 20) return false
  if (/\s/.test(value)) return false
  if (HEX_LIKE.test(value)) return true
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false
  if (value.length % 4 !== 0) return false
  // Character-class balance is what separates a blob from a compound identifier.
  // Base64 of ciphertext draws from 64 symbols, so roughly 40% upper, 40% lower
  // and 15% digits; `Lucene99ScalarQuantizedVectorsFormatMeta` is 88% letters
  // with a single digit cluster and was passing the entropy test alone.
  const digits = (value.match(/[0-9]/g) ?? []).length / value.length
  const upper = (value.match(/[A-Z]/g) ?? []).length / value.length
  const lower = (value.match(/[a-z]/g) ?? []).length / value.length
  if (digits < 0.12) return false
  if (upper < 0.15 || upper > 0.5) return false
  if (lower < 0.2 || lower > 0.6) return false
  return stringEntropy(value) >= 4
}
export const URL_LIKE = /^(?:https?|ftp):\/\/\S+$/i
export const DOMAIN_LIKE = /\b[a-z0-9-]+\.(?:com|net|org|io|cn|ru|xyz|top|info)\b/i
/**
 * A hex literal of exactly digest length is far more likely to be an MD5/SHA
 * digest than a ciphertext: hashes of files, keys and textures are all over
 * real mods (`Create` ships one per asset), and treating them as evidence of
 * string encryption made every mod that hashes anything look obfuscated.
 */
export function looksDigestLiteral(value: string): boolean {
  if (!/^(?:[0-9a-fA-F]{2})+$/.test(value)) return false
  return value.length === 32 || value.length === 40 || value.length === 56 || value.length === 64 || value.length === 128
}

export const CRYPTO_MARKERS = [
  'javax/crypto/Cipher',
  'javax/crypto/spec/SecretKeySpec',
  'java/security/MessageDigest',
  'java/security/SecureRandom',
  'java/util/Base64',
  'RC4',
  'AES',
  'DES',
]
