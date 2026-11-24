/**
 * Jar signature verification.
 *
 * A jar is signed when it carries `META-INF/*.SF` (the digest manifest) and a
 * signature block (`*.RSA`/`*.DSA`/`*.EC`). Checking it needs no crypto beyond
 * hashing: every signed entry's digest is listed in `MANIFEST.MF`, and the
 * manifest itself is digested in the `.SF` file. If a class was swapped after
 * signing, the digest no longer matches — that is the tamper signal.
 *
 * Certificate *details* come from `keytool -printcert -jarfile` when a JDK is
 * on PATH; without it the report still says "signed" and why verification
 * passed, which is the part that matters for tamper detection.
 */

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { ZipArchive } from './zip.js'
import { parseManifest } from '../util/text.js'
import { run } from '../util/spawn.js'

export type SignatureStatus = 'unsigned' | 'valid' | 'modified' | 'error'

export interface SignerInfo {
  /** `Owner:` line from keytool (or a best-effort `CN=` from the block). */
  subject: string
  issuer?: string
  validFrom?: string
  validUntil?: string
}

export interface SignatureEntryCheck {
  entry: string
  algorithm: string
  status: 'ok' | 'modified' | 'missing'
}

export interface SignatureReport {
  status: SignatureStatus
  signed: boolean
  signatureFiles: string[]
  blockFiles: string[]
  signers: SignerInfo[]
  entriesChecked: number
  entriesOk: number
  modifiedEntries: string[]
  missingEntries: string[]
  unsignedEntries: number
  manifestDigestOk?: boolean
  certificateTool?: string
  samples: SignatureEntryCheck[]
  warnings: string[]
}

export interface SignatureOptions {
  /** Java executable used to reach keytool; empty = rely on PATH. */
  javaPath?: string
  /** Cheap mode: verify the manifest digest only, not every entry. */
  quick?: boolean
  signal?: AbortSignal
  archive?: ZipArchive
}

const DIGEST_ALGORITHMS: Record<string, string> = {
  'SHA-256': 'sha256',
  'SHA-384': 'sha384',
  'SHA-512': 'sha512',
  'SHA-1': 'sha1',
}

export async function verifySignature(jarPath: string, options: SignatureOptions = {}): Promise<SignatureReport> {
  const own = options.archive === undefined
  const archive = options.archive ?? (await ZipArchive.open(jarPath, {}))
  const warnings: string[] = []

  try {
    const signatureFiles = archive
      .filter((entry) => /^META-INF\/[^/]+\.SF$/i.test(entry.name))
      .map((entry) => entry.name)
    const blockFiles = archive
      .filter((entry) => /^META-INF\/[^/]+\.(RSA|DSA|EC)$/i.test(entry.name))
      .map((entry) => entry.name)

    if (signatureFiles.length === 0) {
      return {
        status: 'unsigned',
        signed: false,
        signatureFiles: [],
        blockFiles,
        signers: [],
        entriesChecked: 0,
        entriesOk: 0,
        modifiedEntries: [],
        missingEntries: [],
        unsignedEntries: archive.filter((entry) => !entry.isDirectory && !entry.name.startsWith('META-INF/')).length,
        samples: [],
        warnings: ['The jar carries no META-INF/*.SF file, so there is nothing to verify.'],
      }
    }

    const manifestText = (await archive.readText('META-INF/MANIFEST.MF')) ?? ''
    if (manifestText === '') warnings.push('META-INF/MANIFEST.MF is missing or unreadable; entry digests cannot be checked.')

    const manifest = parseManifest(manifestText)
    const entries: Array<{ name: string; digests: Map<string, string> }> = []
    for (const section of manifest.sections) {
      const name = section['Name']
      if (name === undefined) continue
      const digests = new Map<string, string>()
      for (const [key, value] of Object.entries(section)) {
        const match = /^([A-Za-z0-9-]+)-Digest$/i.exec(key)
        if (match !== null) digests.set(match[1].toUpperCase(), value)
      }
      if (digests.size > 0) entries.push({ name, digests })
    }

    const modified: string[] = []
    const missing: string[] = []
    let checked = 0
    let ok = 0
    const samples: SignatureEntryCheck[] = []

    for (const entry of entries) {
      if (options.signal?.aborted === true) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      const zipEntry = archive.find(entry.name)
      const algorithm = [...entry.digests.keys()].find((name) => DIGEST_ALGORITHMS[name] !== undefined) ?? 'SHA-256'
      const expected = entry.digests.get(algorithm)
      if (expected === undefined) {
        warnings.push(`no usable digest for ${entry.name}`)
        continue
      }
      if (zipEntry === undefined) {
        missing.push(entry.name)
        if (samples.length < 20) samples.push({ entry: entry.name, algorithm, status: 'missing' })
        continue
      }

      checked += 1
      const actual = base64Digest(await archive.read(zipEntry), DIGEST_ALGORITHMS[algorithm])
      const matches = normalizeBase64(actual) === normalizeBase64(expected)
      if (matches) ok += 1
      else modified.push(entry.name)
      if (samples.length < 20) samples.push({ entry: entry.name, algorithm, status: matches ? 'ok' : 'modified' })
      if (options.quick === true && modified.length > 0) break
    }

    // The .SF file digests the whole manifest; when it disagrees, the manifest
    // itself was edited (a common way to re-bless a tampered entry).
    let manifestDigestOk: boolean | undefined
    const sfText = (await archive.readText(signatureFiles[0])) ?? ''
    const sf = parseManifest(sfText)
    for (const [key, value] of Object.entries(sf.main)) {
      const match = /^([A-Za-z0-9-]+)-Digest-Manifest$/i.exec(key)
      if (match === null) continue
      const algorithm = match[1].toUpperCase()
      const hasher = DIGEST_ALGORITHMS[algorithm]
      if (hasher === undefined) continue
      manifestDigestOk = base64Digest(Buffer.from(manifestText, 'utf8'), hasher) === value
      break
    }

    const signers = await readSigners(jarPath, blockFiles, options)
    if (signers.length === 0 && blockFiles.length > 0) {
      warnings.push('signature block present but certificate details were not available (keytool not found or unreadable block).')
    }

    const unsignedEntries = archive.filter(
      (entry) => !entry.isDirectory && !entry.name.startsWith('META-INF/') && archive.find(entry.name) !== undefined && !entries.some((signed) => signed.name === entry.name),
    ).length

    const status: SignatureStatus =
      modified.length > 0 || manifestDigestOk === false || missing.length > 0 ? 'modified' : 'valid'

    return {
      status,
      signed: true,
      signatureFiles,
      blockFiles,
      signers,
      entriesChecked: checked,
      entriesOk: ok,
      modifiedEntries: modified.slice(0, 200),
      missingEntries: missing.slice(0, 200),
      unsignedEntries,
      manifestDigestOk,
      certificateTool: signers.length > 0 ? 'keytool' : undefined,
      samples,
      warnings,
    }
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error
    return {
      status: 'error',
      signed: false,
      signatureFiles: [],
      blockFiles: [],
      signers: [],
      entriesChecked: 0,
      entriesOk: 0,
      modifiedEntries: [],
      missingEntries: [],
      unsignedEntries: 0,
      samples: [],
      warnings: [`signature verification failed: ${(error as Error).message}`],
    }
  } finally {
    if (own) await archive.close()
  }
}

function base64Digest(buffer: Buffer, algorithm: string): string {
  return createHash(algorithm).update(buffer).digest('base64')
}

function normalizeBase64(value: string): string {
  return value.trim().replace(/\s+/g, '')
}

async function readSigners(jarPath: string, blockFiles: string[], options: SignatureOptions): Promise<SignerInfo[]> {
  if (blockFiles.length === 0) return []
  const tool = findKeytool(options.javaPath)
  if (tool === undefined) return []
  try {
    const result = await run(tool, ['-printcert', '-jarfile', path.resolve(jarPath)], { timeoutMs: 20_000, maxBuffer: 256 * 1024 })
    if (result.code !== 0) return []
    return parseKeytoolCertificates(result.stdout)
  } catch {
    return []
  }
}

function findKeytool(javaPath: string | undefined): string | undefined {
  const candidates: string[] = []
  if (javaPath !== undefined && javaPath !== '') {
    const dir = path.dirname(javaPath)
    candidates.push(path.join(dir, process.platform === 'win32' ? 'keytool.exe' : 'keytool'))
  }
  if (process.env.JAVA_HOME !== undefined && process.env.JAVA_HOME !== '') {
    candidates.push(path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool'))
  }
  candidates.push('keytool')
  for (const candidate of candidates) {
    if (candidate === 'keytool') return candidate
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

export function parseKeytoolCertificates(text: string): SignerInfo[] {
  const signers: SignerInfo[] = []
  let current: SignerInfo | undefined
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith('Owner:')) {
      if (current !== undefined) signers.push(current)
      current = { subject: line.slice('Owner:'.length).trim() }
    } else if (current !== undefined && line.startsWith('Issuer:')) {
      current.issuer = line.slice('Issuer:'.length).trim()
    } else if (current !== undefined && line.startsWith('Valid from:')) {
      const rest = line.slice('Valid from:'.length).trim()
      const untilIndex = rest.indexOf('until:')
      if (untilIndex >= 0) {
        current.validFrom = rest.slice(0, untilIndex).trim()
        current.validUntil = rest.slice(untilIndex + 'until:'.length).trim()
      } else {
        current.validFrom = rest
      }
    }
  }
  if (current !== undefined) signers.push(current)
  return signers
}

export function describeSignature(report: SignatureReport): string {
  if (!report.signed) return report.status === 'error' ? 'verification error' : 'unsigned'
  const tampered = report.modifiedEntries.length + report.missingEntries.length
  return `${report.status} — ${report.entriesOk}/${report.entriesChecked} entr${report.entriesChecked === 1 ? 'y' : 'ies'} match${tampered > 0 ? `, ${tampered} mismatch(es)` : ''}`
}
