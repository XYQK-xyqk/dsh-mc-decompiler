/**
 * Encryption / packing detection for mod jars.
 *
 * Two signals matter:
 *  - a `.class` entry that does not start with CAFEBABE is not a class file any
 *    more: it was encrypted, packed, or replaced by a loader stub;
 *  - an entry whose byte entropy is close to the theoretical maximum (8 bits
 *    per byte) is compressed or encrypted payload, not Java bytecode.
 *
 * Neither signal is proof on its own (obfuscators legitimately raise entropy a
 * little), so the report separates "suspicious" from "encrypted" and lists the
 * entries that triggered it.
 */

import { DecompileError } from './errors.js'
import type { ZipArchive, ZipEntry } from './zip.js'

export type EncryptionVerdict = 'clean' | 'suspicious' | 'encrypted'

export interface EncryptionSignal {
  code: string
  message: string
  evidence: string[]
}

export interface EncryptionReport {
  verdict: EncryptionVerdict
  scannedEntries: number
  classEntries: number
  badClassMagic: number
  highEntropyEntries: number
  packerSignals: string[]
  signals: EncryptionSignal[]
  samples: string[]
}

/** Names of well-known commercial packers / string encryptors. */
const PROTECTOR_MARKERS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: 'Allatori', pattern: /allatori/i },
  { name: 'Zelix KlassMaster', pattern: /zelix|klassmaster/i },
  { name: 'Stringer', pattern: /stringer/i },
  { name: 'Skidfuscator', pattern: /skidfuscator/i },
  { name: 'qProtect', pattern: /qprotect|qprotect\.jar/i },
  { name: 'Branchlock', pattern: /branchlock/i },
  { name: 'Binshield', pattern: /binshield/i },
  { name: 'DashO', pattern: /dasho|preemptive/i },
  { name: 'Excelsior JET', pattern: /excelsior/i },
]

/** SHA-256 style entropy of a byte buffer, in bits per byte (0..8). */
export function entropyOf(buffer: Uint8Array): number {
  if (buffer.length === 0) return 0
  const counts = new Uint32Array(256)
  for (const byte of buffer) counts[byte] += 1
  let entropy = 0
  for (const count of counts) {
    if (count === 0) continue
    const p = count / buffer.length
    entropy -= p * Math.log2(p)
  }
  return entropy
}

function isClassMagic(buffer: Uint8Array): boolean {
  return buffer.length >= 4 && buffer[0] === 0xca && buffer[1] === 0xfe && buffer[2] === 0xba && buffer[3] === 0xbe
}

export interface ScanEncryptionOptions {
  /** Entry budget for the scan (default 400). */
  maxEntries?: number
  /** Entropy above this value on a non-class entry counts as suspicious (default 7.6). */
  entropyThreshold?: number
  signal?: AbortSignal
}

/**
 * Scan a jar for encrypted / packed entries. Never throws for content that is
 * merely unusual: only an unreadable archive is an error.
 */
export async function scanEncryption(archive: ZipArchive, options: ScanEncryptionOptions = {}): Promise<EncryptionReport> {
  const maxEntries = options.maxEntries ?? 400
  const threshold = options.entropyThreshold ?? 7.6
  const files = archive.filter((entry) => !entry.isDirectory)
  const sample = files.slice(0, maxEntries)

  let classEntries = 0
  let badClassMagic = 0
  let highEntropyEntries = 0
  const samples: string[] = []
  const signals: EncryptionSignal[] = []
  const packerSignals = new Set<string>()

  for (const entry of sample) {
    options.signal?.throwIfAborted()
    const name = entry.name
    if (PROTECTOR_MARKERS.some((marker) => marker.pattern.test(name))) {
      for (const marker of PROTECTOR_MARKERS) if (marker.pattern.test(name)) packerSignals.add(marker.name)
    }
    if (!/\.class$/i.test(name)) continue
    classEntries += 1
    let buffer: Buffer
    try {
      buffer = await archive.read(entry)
    } catch (error) {
      throw new DecompileError('E_JAR_INVALID', `Cannot read ${name}: ${(error as Error).message}`, { cause: error })
    }
    if (!isClassMagic(buffer)) {
      badClassMagic += 1
      if (samples.length < 12) samples.push(name)
    } else if (buffer.length > 2048 && entropyOf(buffer) > 7.75) {
      highEntropyEntries += 1
      if (samples.length < 12) samples.push(name)
    }
  }

  for (const entry of sample) {
    if (/\.class$/i.test(entry.name) || entry.compressedSize < 4096) continue
    if (!/\.(?:bin|dat|jar|zip|pak|pack|data|blob|resources|json)$/i.test(entry.name)) continue
    try {
      const buffer = await archive.read(entry)
      if (entropyOf(buffer) > threshold) {
        highEntropyEntries += 1
        if (samples.length < 12) samples.push(entry.name)
      }
    } catch {
      // Unreadable entry: the integrity pass reports it separately.
    }
  }

  if (badClassMagic > 0) {
    signals.push({
      code: 'ENCRYPTED_CLASSES',
      message: `${badClassMagic} .class entr${badClassMagic === 1 ? 'y does' : 'ies do'} not start with the Java class magic (CAFEBABE); they are encrypted or replaced by a loader stub.`,
      evidence: samples.slice(0, 8),
    })
  }
  if (highEntropyEntries > 0) {
    signals.push({
      code: 'HIGH_ENTROPY',
      message: `${highEntropyEntries} entr${highEntropyEntries === 1 ? 'y has' : 'ies have'} near-maximum entropy, which is how packed or encrypted payloads look.`,
      evidence: samples.slice(0, 8),
    })
  }
  if (packerSignals.size > 0) {
    signals.push({
      code: 'PACKER_MARKERS',
      message: `Packer/string-encryptor markers found: ${[...packerSignals].join(', ')}. These tools transform bytecode so a decompiler produces partial or misleading output.`,
      evidence: [...packerSignals],
    })
  }

  let verdict: EncryptionVerdict = 'clean'
  if (badClassMagic > 0 || packerSignals.size > 0) verdict = 'encrypted'
  else if (highEntropyEntries > 0) verdict = 'suspicious'

  return {
    verdict,
    scannedEntries: sample.length,
    classEntries,
    badClassMagic,
    highEntropyEntries,
    packerSignals: [...packerSignals],
    signals,
    samples: samples.slice(0, 12),
  }
}

/** One-line summary used by renderers and next-step hints. */
export function describeEncryption(report: EncryptionReport | undefined): string {
  if (report === undefined) return 'encryption not scanned'
  switch (report.verdict) {
    case 'encrypted':
      return `encrypted/packed (${report.badClassMagic} bad class magic, ${report.packerSignals.length} packer marker(s))`
    case 'suspicious':
      return `suspicious (${report.highEntropyEntries} high-entropy entr${report.highEntropyEntries === 1 ? 'y' : 'ies'})`
    default:
      return report.classEntries > 0 ? `clean (${report.classEntries} classes fine)` : 'clean (no class entries)'
  }
}

/** True when a decompile run should be refused instead of spending minutes on a protected jar. */
export function shouldBlockDecompile(report: EncryptionReport | undefined): boolean {
  return report !== undefined && report.verdict === 'encrypted' && (report.badClassMagic > 0 || report.packerSignals.length > 0)
}

/** Exported for tests. */
export function classifyEntryName(entry: ZipEntry): 'class' | 'resource' {
  return /\.class$/i.test(entry.name) ? 'class' : 'resource'
}
