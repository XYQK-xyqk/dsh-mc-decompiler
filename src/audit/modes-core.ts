/**
 * Reverse-audit modes 1–4: obfuscation, string decryption, JNI, reflection.
 *
 * Every verdict here is a heuristic over the constant pool — no decompiler run
 * is involved — so each mode also reports the signals that produced it. That
 * way a surprising verdict can be explained instead of trusted blindly.
 */

import type { EncryptionReport } from '../core/encryption.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import {
  
  CRYPTO_MARKERS,
  HEX_LIKE,
  isReadableText,
  simpleName,
  stringEntropy,
  looksEncodedBlob,
  looksDigestLiteral,
  looksShortObfuscated,
  type AuditClass,
  type AuditScan,
} from './scan.js'
import type { AuditToolArgs } from './schema.js'

/* -------------------------------------------------------------------------- */
/* helpers                                                                    */
/* -------------------------------------------------------------------------- */

const DECRYPT_DESCRIPTORS = [
  '(Ljava/lang/String;)Ljava/lang/String;',
  '([B)Ljava/lang/String;',
  '(I)Ljava/lang/String;',
  '(Ljava/lang/String;I)Ljava/lang/String;',
  '(Ljava/lang/String;)Ljava/lang/Object;',
]

function isStaticAccess(access: number): boolean {
  return (access & 0x0008) !== 0
}

function isSyntheticAccess(access: number): boolean {
  return (access & 0x1000) !== 0
}

function truncate(value: string, limit = 80): string {
  const single = value.replace(/\s+/g, ' ')
  return single.length <= limit ? single : `${single.slice(0, limit - 3)}...`
}

/** Class-level owners that only show up when a class really does crypto. */
const CRYPTO_OWNERS = [
  'javax/crypto/',
  'java/security/MessageDigest',
  'java/security/SecureRandom',
  'java/security/KeySpec',
  'java/util/Base64',
  'java/math/BigInteger',
]

/** A method name that announces itself as a decoder. */
const DECODER_NAME = /de-?crypt|decipher|de-?obf|unxor|unscramble|^(?:decode|dec)(?:String|Str|Text)?$/i

/** Shaded / relocated third-party utility packages whose decoders are commonly benign. */
const SHADED_LIBRARY_PATTERN =
  /(?:^|\.)(?:shadowed|shaded|repackage|repackaged|relocated|libs|thirdparty|vendor)\.|(?:^|\.)(?:org\.yaml\.snakeyaml|org\.apache\.commons|com\.google\.common|com\.google\.gson|io\.netty|org\.slf4j)\./i

function isShadedLibraryClass(className: string): boolean {
  return SHADED_LIBRARY_PATTERN.test(className)
}

/** A class that looks like it hosts a string decryptor. */
function decryptorMethods(cls: AuditClass): Array<{ name: string; descriptor: string; cryptoShortName: boolean }> {
  const usesCrypto = cls.code.classRefs.some((name) => CRYPTO_OWNERS.some((owner) => name.startsWith(owner)))
  const found: Array<{ name: string; descriptor: string; cryptoShortName: boolean }> = []
  for (const method of cls.code.methods) {
    if (method.code === undefined) continue
    if (!isStaticAccess(method.access)) continue
    if (!DECRYPT_DESCRIPTORS.includes(method.descriptor)) continue
    // Two ways in, both narrow:
    //   • the name says decoder (`decrypt`, `decode`, `deobfuscate`, `unxor`);
    //   • the class imports a crypto API and the method has the one- or
    //     two-letter name that a ProGuard/Allatori packer gives it.
    // "Takes or returns a String" is not evidence: `unquote`, `sanitizePath`
    // and `bytesRefToString` are ordinary helpers and were being reported as
    // decryptors.
    const nameMatches = DECODER_NAME.test(method.name)
    const cryptoShortName = usesCrypto && method.name.length <= 3
    if (nameMatches || cryptoShortName) {
      found.push({ name: method.name, descriptor: method.descriptor, cryptoShortName })
    }
  }
  return found
}

function looksEncryptedLiteral(value: string): boolean {
  return looksEncodedBlob(value)
}

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

/* -------------------------------------------------------------------------- */
/* 1. obfuscation                                                             */
/* -------------------------------------------------------------------------- */

export interface ObfuscationMetrics {
  classes: number
  packages: number
  shortNames: number
  singleCharacterNames: number
  noSourceFile: number
  syntheticMembers: number
  totalMembers: number
  handlerMethods: number
  decryptorClasses: number
  encryptedLiterals: number
  totalLiterals: number
}

export function computeObfuscationMetrics(scan: AuditScan): ObfuscationMetrics {
  const metrics: ObfuscationMetrics = {
    classes: scan.classes.length,
    packages: 0,
    shortNames: 0,
    singleCharacterNames: 0,
    noSourceFile: 0,
    syntheticMembers: 0,
    totalMembers: 0,
    handlerMethods: 0,
    decryptorClasses: 0,
    encryptedLiterals: 0,
    totalLiterals: 0,
  }
  const packages = new Set<string>()
  for (const cls of scan.classes) {
    const segment = simpleName(cls.name)
    if (looksShortObfuscated(segment)) metrics.shortNames += 1
    if (/^[a-zA-Z]$/.test(segment)) metrics.singleCharacterNames += 1
    if (cls.code.sourceFile === undefined) metrics.noSourceFile += 1
    const dot = cls.name.lastIndexOf('.')
    if (dot > 0) packages.add(cls.name.slice(0, dot))
    for (const method of cls.code.methods) {
      metrics.totalMembers += 1
      if (isSyntheticAccess(method.access)) metrics.syntheticMembers += 1
      if (method.code !== undefined && method.code.exceptionTable.length > 0) metrics.handlerMethods += 1
    }
    if (decryptorMethods(cls).length > 0) metrics.decryptorClasses += 1
    for (const literal of cls.code.strings) {
      metrics.totalLiterals += 1
      if (looksEncryptedLiteral(literal)) metrics.encryptedLiterals += 1
    }
  }
  metrics.packages = packages.size
  return metrics
}

export type ObfuscationVerdict = 'none' | 'proguard' | 'allatori' | 'custom-control-flow'

export interface ObfuscationAnalysis {
  verdict: ObfuscationVerdict
  difficulty: number
  confidence: 'low' | 'medium' | 'high'
  scores: { proguard: number; allatori: number; customControlFlow: number }
  signals: string[]
  metrics: ObfuscationMetrics
}

export function analyzeObfuscation(scan: AuditScan): ObfuscationAnalysis {
  const metrics = computeObfuscationMetrics(scan)
  const total = Math.max(1, metrics.classes)
  const shortRatio = metrics.shortNames / total
  const noSourceRatio = metrics.noSourceFile / total
  const decryptorRatio = metrics.decryptorClasses / total
  const encryptedRatio = metrics.encryptedLiterals / Math.max(1, metrics.totalLiterals)
  const handlerDensity = metrics.handlerMethods / Math.max(1, metrics.totalMembers)

  const proguard = shortRatio * 45 + noSourceRatio * 25 + (encryptedRatio < 0.05 ? 10 : 0)
  const allatori = decryptorRatio * 45 + encryptedRatio * 35 + shortRatio * 20
  const customControlFlow = handlerDensity * 60 + shortRatio * 15 + noSourceRatio * 15
  const scores = { proguard, allatori, customControlFlow }

  const signals: string[] = []
  if (shortRatio > 0.2) signals.push(`${Math.round(shortRatio * 100)}% of classes have 1–2 character names`)
  if (metrics.singleCharacterNames > 0) signals.push(`${metrics.singleCharacterNames} class(es) named with a single letter`)
  if (noSourceRatio > 0.5) signals.push(`${Math.round(noSourceRatio * 100)}% of classes lost the SourceFile attribute`)
  if (metrics.decryptorClasses > 0) signals.push(`${metrics.decryptorClasses} class(es) expose a String->String style decryptor`)
  if (encryptedRatio > 0.05) signals.push(`${Math.round(encryptedRatio * 100)}% of literals look encrypted (base64/hex/high entropy)`)
  if (handlerDensity > 0.2) signals.push(`${Math.round(handlerDensity * 100)}% of methods carry an exception handler`)

  let verdict: ObfuscationVerdict = 'none'
  let best = 0
  if (proguard > best) { best = proguard; verdict = 'proguard' }
  if (allatori > best) { best = allatori; verdict = 'allatori' }
  if (customControlFlow > best) { best = customControlFlow; verdict = 'custom-control-flow' }
  if (best < 25) {
    verdict = 'none'
    best = Math.min(best, 24)
  }

  const difficulty = Math.max(0, Math.min(100, Math.round(best)))
  const confidence: ObfuscationAnalysis['confidence'] = best >= 55 ? 'high' : best >= 30 ? 'medium' : 'low'
  return { verdict, difficulty, confidence, scores, signals, metrics }
}

/**
 * Known protectors name their own family. When the entry scan found one, that
 * beats the bytecode heuristics: the marker is a product signature, not a guess.
 */
export function adjustVerdictForProtector(analysis: ObfuscationAnalysis, encryption?: EncryptionReport): ObfuscationAnalysis {
  const signatures = encryption?.packerSignals ?? []
  if (signatures.length === 0) return analysis
  const joined = signatures.join(', ')
  const stringEncryptor = /allatori|zelix|stringer|qprotect/i.test(joined)
  const controlFlow = /skidfuscator|branchlock|binshield|dasho/i.test(joined)
  const verdict: ObfuscationVerdict = stringEncryptor ? 'allatori' : controlFlow ? 'custom-control-flow' : analysis.verdict
  return {
    ...analysis,
    verdict,
    difficulty: Math.max(analysis.difficulty, 75),
    confidence: 'high',
    signals: [...analysis.signals, `protector marker in the archive: ${joined}`],
  }
}

export function runObfuscation(scan: AuditScan, _args: AuditToolArgs, encryption?: EncryptionReport): ModuleReport {
  const analysis = adjustVerdictForProtector(analyzeObfuscation(scan), encryption)
  const metrics = analysis.metrics
  const total = Math.max(1, metrics.classes)
  const report = makeReport(
    'obfuscation',
    scan.jarPath,
    `verdict ${analysis.verdict} (difficulty ${analysis.difficulty}/100, ${analysis.confidence} confidence) over ${metrics.classes} class(es)`,
    COPYRIGHT_NOTICE,
  )

  if (analysis.verdict === 'none') {
    report.findings.push(
      finding('info', 'OBFUSCATION_NONE', 'No obfuscation signature crossed the threshold; names and constants read normally.', {
        suggestion: 'If the jar is still hard to read, run mode="strings" and mode="risk-report" for the next layer.',
      }),
    )
  } else {
    const label =
      analysis.verdict === 'proguard' ? 'ProGuard-style name shrinking'
      : analysis.verdict === 'allatori' ? 'Allatori-style string encryption'
      : 'custom control-flow obfuscation'
    report.findings.push(
      finding(analysis.difficulty >= 55 ? 'warning' : 'info', `OBFUSCATION_${analysis.verdict.toUpperCase().replace(/-/g, '_')}`, `${label} is the best fit (score ${analysis.difficulty}).`, {
        suggestion: 'Decompile with mappings, or audit via bytecode only — the audit never needs readable sources.',
      }),
    )
  }

  report.data = {
    verdict: analysis.verdict,
    difficulty: analysis.difficulty,
    confidence: analysis.confidence,
    scores: analysis.scores,
    signals: analysis.signals,
    metrics,
    tables: [
      {
        title: 'Signals',
        headers: ['metric', 'value', 'share'],
        rows: [
          ['classes', String(metrics.classes), ''],
          ['packages', String(metrics.packages), ''],
          ['short names (≤2 chars)', String(metrics.shortNames), `${Math.round((metrics.shortNames / total) * 100)}%`],
          ['single-letter class names', String(metrics.singleCharacterNames), `${Math.round((metrics.singleCharacterNames / total) * 100)}%`],
          ['missing SourceFile', String(metrics.noSourceFile), `${Math.round((metrics.noSourceFile / total) * 100)}%`],
          ['synthetic members', String(metrics.syntheticMembers), `${Math.round((metrics.syntheticMembers / Math.max(1, metrics.totalMembers)) * 100)}%`],
          ['methods with handlers', String(metrics.handlerMethods), `${Math.round((metrics.handlerMethods / Math.max(1, metrics.totalMembers)) * 100)}%`],
          ['decryptor classes', String(metrics.decryptorClasses), `${Math.round((metrics.decryptorClasses / total) * 100)}%`],
          ['encrypted-looking literals', String(metrics.encryptedLiterals), `${Math.round((metrics.encryptedLiterals / Math.max(1, metrics.totalLiterals)) * 100)}%`],
        ],
      },
    ],
  }
  report.notes.push(...analysis.signals)
  if (scan.warnings.length > 0) report.notes.push(...scan.warnings.slice(0, 5))
  report.nextSteps.push('Run mode="strings" to see whether the literals are encrypted, then mode="risk-report" for the graded dossier.')
  return finishReport(report)
}

/* -------------------------------------------------------------------------- */
/* 2. static string decryption                                                */
/* -------------------------------------------------------------------------- */

export type StringVerdict = 'plaintext' | 'string-encryption' | 'strong-encryption'

export interface StringDecryptor {
  className: string
  method: string
  descriptor: string
  callSites: number
  shaded?: boolean
  suppressedReason?: 'unused' | 'shaded-library'
}

export interface StringAnalysis {
  verdict: StringVerdict
  decryptors: StringDecryptor[]
  samples: Array<{ className: string; value: string; entropy: number; kind: string }>
  clues: string[]
  markers: string[]
}

export function analyzeStrings(scan: AuditScan, minStringLength: number): StringAnalysis {
  const decryptors: StringDecryptor[] = []
  const decryptorFlags: boolean[] = []
  const samples: StringAnalysis['samples'] = []
  const clues = new Set<string>()
  const markers = new Set<string>()
  let totalLiterals = 0
  let encryptedLiterals = 0

  const callCount = new Map<string, number>()
  for (const cls of scan.classes) {
    for (const ref of cls.code.memberRefs) callCount.set(`${ref.owner}.${ref.name}`, (callCount.get(`${ref.owner}.${ref.name}`) ?? 0) + 1)
  }

  for (const cls of scan.classes) {
    const shaded = isShadedLibraryClass(cls.name)
    for (const method of decryptorMethods(cls)) {
      decryptors.push({
        className: cls.name,
        method: method.name,
        descriptor: method.descriptor,
        callSites: callCount.get(`${cls.internalName}.${method.name}`) ?? 0,
        ...(shaded ? { shaded: true } : {}),
      })
      decryptorFlags.push(method.cryptoShortName)
    }
    for (const marker of CRYPTO_MARKERS) {
      if (cls.code.classRefs.some((ref) => ref.includes(marker))) markers.add(marker)
    }
    for (const literal of cls.code.strings) {
      totalLiterals += 1
      const looksEncrypted = looksEncryptedLiteral(literal)
      if (looksEncrypted) encryptedLiterals += 1
      const digest = looksDigestLiteral(literal)
      if (samples.length < 20 && (digest || looksEncrypted)) {
        samples.push({
          className: cls.name,
          value: truncate(literal, 60),
          entropy: Math.round(stringEntropy(literal) * 100) / 100,
          kind: digest ? 'hash' : HEX_LIKE.test(literal) ? 'hex' : 'base64',
        })
      }
      if (literal.length >= minStringLength && isReadableText(literal) && /\s|[A-Z][a-z]{3,}/.test(literal) && clues.size < 40) {
        if (!literal.startsWith('Ljava/') && !literal.startsWith('(') && !literal.startsWith('net/minecraft')) clues.add(truncate(literal, 100))
      }
    }
  }

  const strongMarkers = markers.has('javax/crypto/Cipher') || markers.has('javax/crypto/spec/SecretKeySpec') || markers.has('RC4') || markers.has('AES')
  // A fixed-length hex literal is a digest, not a payload: it is reported in
  // `samples` for transparency but it must not push the verdict on its own.
  const payloads = samples.filter((sample) => sample.kind !== 'hash')
  const encryptedRatio = totalLiterals > 0 ? encryptedLiterals / totalLiterals : 0

  // Down-rank benign helpers (unused decoders and low-usage decoders in shaded
  // third-party libraries) unless backed by strong crypto APIs or encrypted payloads.
  if (!strongMarkers) {
    for (let i = 0; i < decryptors.length; i += 1) {
      const entry = decryptors[i]
      if (decryptorFlags[i]) continue
      if (entry.callSites === 0 && encryptedLiterals === 0 && payloads.length === 0) {
        entry.suppressedReason = 'unused'
      } else if (entry.shaded === true && entry.callSites <= 5 && encryptedRatio < 0.15) {
        entry.suppressedReason = 'shaded-library'
      }
    }
  }

  const activeDecryptors = decryptors.filter((entry) => entry.suppressedReason === undefined)
  const verdict: StringVerdict = strongMarkers && decryptors.length > 0
    ? 'strong-encryption'
    : activeDecryptors.length > 0 || payloads.length > 0
      ? 'string-encryption'
      : 'plaintext'

  return { verdict, decryptors, samples, clues: [...clues], markers: [...markers] }
}

export function runStrings(scan: AuditScan, args: AuditToolArgs): ModuleReport {
  const analysis = analyzeStrings(scan, args.minStringLength)
  const report = makeReport(
    'strings',
    scan.jarPath,
    `verdict ${analysis.verdict}: ${analysis.decryptors.length} decryptor method(s), ${analysis.samples.length} encrypted-looking literal(s), ${analysis.clues.length} readable clue(s)`,
    COPYRIGHT_NOTICE,
  )

  const suppressed = analysis.decryptors.filter((entry) => entry.suppressedReason !== undefined)
  if (analysis.verdict === 'plaintext') {
    report.findings.push(finding('info', 'STRINGS_PLAINTEXT', 'No decryptor pattern and no encrypted-looking literals were found.'))
    if (suppressed.length > 0) {
      const unused = suppressed.filter((entry) => entry.suppressedReason === 'unused').length
      const shaded = suppressed.filter((entry) => entry.suppressedReason === 'shaded-library').length
      const parts: string[] = []
      if (unused > 0) parts.push(`${unused} unused`)
      if (shaded > 0) parts.push(`${shaded} shaded library`)
      report.findings.push(
        finding('info', 'STRINGS_DECRYPTOR_SUPPRESSED', `${suppressed.length} decoder helper(s) (${parts.join(', ')}) did not count as string-encryption evidence.`, {
          suggestion: 'Helpers with zero call sites or low-usage decoders inside shaded libraries are common in clean mods; inspect STRING_DECRYPTOR entries if needed.',
        }),
      )
    }
    const hashes = analysis.samples.filter((sample) => sample.kind === 'hash').length
    if (hashes > 0) {
      report.findings.push(
        finding('info', 'STRINGS_DIGEST_LITERALS', `${hashes} fixed-length hex literal(s) look like MD5/SHA digests, not ciphertext; they do not count as encryption evidence.`, {
          suggestion: 'Hashes of assets and keys are normal in mods that verify or cache files.',
        }),
      )
    }
  } else if (analysis.verdict === 'strong-encryption') {
    report.findings.push(
      finding('warning', 'STRINGS_STRONG_ENCRYPTION', `AES/RC4/Cipher-grade markers (${analysis.markers.join(', ')}) back the string encryption.`, {
        suggestion: 'This is not statically recoverable; audit the call sites instead of the plaintext.',
      }),
    )
  } else {
    report.findings.push(
      finding('warning', 'STRINGS_ENCRYPTED', `String decryption detected: ${analysis.decryptors.length} decryptor(s), ${analysis.samples.length} encrypted literal sample(s).`, {
        suggestion: 'Compare the decryptor bytecode across classes; equal shapes usually mean a generated protector.',
      }),
    )
  }

  for (const decryptor of analysis.decryptors.slice(0, 15)) {
    const suffix = decryptor.suppressedReason === 'unused' ? ' [unused]' : decryptor.suppressedReason === 'shaded-library' ? ' [shaded library]' : ''
    report.findings.push(
      finding('info', 'STRING_DECRYPTOR', `${decryptor.className}.${decryptor.method}${decryptor.descriptor} — ${decryptor.callSites} call site(s)${suffix}`, {
        file: decryptor.className.replace(/\./g, '/') + '.class',
      }),
    )
  }

  report.data = {
    verdict: analysis.verdict,
    decryptors: analysis.decryptors,
    samples: analysis.samples,
    clues: analysis.clues,
    markers: analysis.markers,
    tables: [
      {
        title: 'Decryptors',
        headers: ['class', 'method', 'descriptor', 'call sites'],
        rows: analysis.decryptors.slice(0, 12).map((entry) => [entry.className, entry.method, entry.descriptor, String(entry.callSites)]),
      },
      {
        title: 'Encrypted literal samples',
        headers: ['class', 'literal', 'entropy', 'kind'],
        rows: analysis.samples.slice(0, 12).map((entry) => [entry.className, entry.value, entry.entropy.toFixed(2), entry.kind]),
      },
    ],
  }
  report.notes.push(
    'Entropy, base64/hex shape and decryptor descriptors are heuristics; a false positive is possible for ordinary data literals.',
  )
  if (analysis.clues.length > 0) report.notes.push(`Readable clues: ${analysis.clues.slice(0, 12).join(' · ')}`)
  report.nextSteps.push('If the verdict is strong-encryption, pivot to mode="reflection" / mode="native" — the protector usually bridges through one of them.')
  return finishReport(report)
}

/* -------------------------------------------------------------------------- */
/* 3. JNI native methods                                                      */
/* -------------------------------------------------------------------------- */

export interface NativeAnalysis {
  methods: Array<{ className: string; method: string; descriptor: string; signature: string }>
  callSites: Array<{ native: string; calledFrom: string[] }>
  loads: Array<{ className: string; evidence: string }>
  libraries: string[]
}

export function analyzeNative(scan: AuditScan): NativeAnalysis {
  const methods: NativeAnalysis['methods'] = []
  const nativeKeys = new Map<string, { native: string; calledFrom: Set<string> }>()

  for (const cls of scan.classes) {
    for (const method of cls.code.methods) {
      if (!method.native) continue
      const signature = `${cls.name}.${method.name}${method.descriptor}`
      methods.push({ className: cls.name, method: method.name, descriptor: method.descriptor, signature })
      nativeKeys.set(`${cls.internalName}.${method.name}${method.descriptor}`, { native: signature, calledFrom: new Set() })
    }
  }

  const loads: NativeAnalysis['loads'] = []
  for (const cls of scan.classes) {
    for (const ref of cls.code.memberRefs) {
      const key = `${ref.owner}.${ref.name}${ref.descriptor}`
      const target = nativeKeys.get(key)
      if (target !== undefined) target.calledFrom.add(cls.name)
      if (ref.owner === 'java/lang/System' && (ref.name === 'load' || ref.name === 'loadLibrary')) {
        loads.push({ className: cls.name, evidence: `System.${ref.name}` })
      }
    }
  }

  const libraries = scan.resources
    .map((entry) => entry.name)
    .filter((name) => /\.(?:dll|so|dylib|jnilib)$/i.test(name))

  return {
    methods,
    callSites: [...nativeKeys.values()].map((entry) => ({ native: entry.native, calledFrom: [...entry.calledFrom] })),
    loads,
    libraries,
  }
}

export function runNative(scan: AuditScan, _args: AuditToolArgs): ModuleReport {
  const analysis = analyzeNative(scan)
  const report = makeReport(
    'native',
    scan.jarPath,
    `${analysis.methods.length} native method(s), ${analysis.callSites.length} with call sites, ${analysis.libraries.length} bundled librar(ies)`,
    COPYRIGHT_NOTICE,
  )

  if (analysis.methods.length === 0 && analysis.libraries.length === 0) {
    report.findings.push(finding('info', 'NATIVE_NONE', 'No JNI method and no bundled native library was found.'))
  } else {
    report.findings.push(
      finding(analysis.libraries.length > 0 ? 'warning' : 'info', 'NATIVE_SURFACE', `${analysis.methods.length} native method(s) and ${analysis.libraries.length} library file(s) form the JNI surface.`, {
        suggestion: 'Native code cannot be audited statically by this tool; treat it as an opaque trust boundary.',
      }),
    )
  }

  for (const method of analysis.methods.slice(0, 20)) {
    report.findings.push(finding('info', 'NATIVE_METHOD', method.signature, { file: `${method.className.replace(/\./g, '/')}.class` }))
  }
  for (const load of analysis.loads.slice(0, 10)) {
    report.findings.push(finding('warning', 'NATIVE_LOAD', `${load.className} calls ${load.evidence}`))
  }
  for (const library of analysis.libraries.slice(0, 10)) {
    report.findings.push(finding('warning', 'NATIVE_LIBRARY', `bundled library ${library}`))
  }

  report.data = {
    methods: analysis.methods,
    callSites: analysis.callSites,
    loads: analysis.loads,
    libraries: analysis.libraries,
    tables: [
      {
        title: 'Native methods',
        headers: ['class', 'method', 'descriptor', 'called from'],
        rows: analysis.methods.slice(0, 12).map((entry) => {
          const calls = analysis.callSites.find((item) => item.native === entry.signature)
          return [entry.className, entry.method, entry.descriptor, calls === undefined ? '—' : calls.calledFrom.join(', ') || '—']
        }),
      },
    ],
  }
  report.nextSteps.push('Inspect the .dll/.so with an external tool (strings, objdump) before trusting this jar.')
  return finishReport(report)
}

/* -------------------------------------------------------------------------- */
/* 4. reflection chains                                                       */
/* -------------------------------------------------------------------------- */

interface ReflectionRule {
  owner: string
  names: string[]
  severity: 'info' | 'warning'
  code: string
  detail: string
}

const REFLECTION_RULES: readonly ReflectionRule[] = [
  { owner: 'java/lang/Class', names: ['forName'], severity: 'warning', code: 'REFLECTION_FOR_NAME', detail: 'loads a class by runtime name' },
  { owner: 'java/lang/Class', names: ['getDeclaredMethod', 'getMethod', 'getDeclaredConstructor', 'getDeclaredField', 'getField'], severity: 'info', code: 'REFLECTION_LOOKUP', detail: 'looks a member up reflectively' },
  { owner: 'java/lang/reflect/Method', names: ['invoke'], severity: 'warning', code: 'REFLECTION_INVOKE', detail: 'invokes a method reflectively' },
  { owner: 'java/lang/reflect/Constructor', names: ['newInstance'], severity: 'warning', code: 'REFLECTION_NEW_INSTANCE', detail: 'constructs an instance reflectively' },
  { owner: 'java/lang/reflect/Field', names: ['set', 'get', 'setAccessible'], severity: 'info', code: 'REFLECTION_FIELD', detail: 'reads or writes a field reflectively' },
  { owner: 'java/lang/reflect/AccessibleObject', names: ['setAccessible'], severity: 'warning', code: 'REFLECTION_ACCESS_OVERRIDE', detail: 'bypasses access checks' },
  { owner: 'java/lang/invoke/MethodHandles$Lookup', names: ['findStatic', 'findVirtual', 'findConstructor', 'unreflect'], severity: 'info', code: 'REFLECTION_METHOD_HANDLE', detail: 'resolves a method handle' },
]

export interface ReflectionCall {
  className: string
  code: string
  severity: 'info' | 'warning'
  evidence: string
  detail: string
}

export function analyzeReflection(scan: AuditScan): { calls: ReflectionCall[]; dynamicTargets: string[]; chains: Array<{ className: string; codes: string[] }> } {
  const calls: ReflectionCall[] = []
  const dynamicTargets = new Set<string>()
  const perClass = new Map<string, Set<string>>()

  for (const cls of scan.classes) {
    for (const ref of cls.code.memberRefs) {
      for (const rule of REFLECTION_RULES) {
        if (ref.owner !== rule.owner) continue
        if (!rule.names.includes(ref.name)) continue
        calls.push({
          className: cls.name,
          code: rule.code,
          severity: rule.severity,
          evidence: `${ref.owner.replace(/\//g, '.')}.${ref.name}${ref.descriptor}`,
          detail: rule.detail,
        })
        const bucket = perClass.get(cls.name) ?? new Set<string>()
        bucket.add(rule.code)
        perClass.set(cls.name, bucket)
      }
    }
    for (const literal of cls.code.strings) {
      if (/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+){2,}$/i.test(literal) && /[A-Z]/.test(literal)) dynamicTargets.add(truncate(literal, 80))
      else if (/^[A-Za-z_$][\w$]*$/.test(literal) && literal.length >= 5 && /[A-Z]/.test(literal)) dynamicTargets.add(truncate(literal, 40))
    }
  }

  const chains = [...perClass.entries()].map(([className, codes]) => ({ className, codes: [...codes] }))
  return { calls, dynamicTargets: [...dynamicTargets].slice(0, 40), chains }
}

export function runReflection(scan: AuditScan, _args: AuditToolArgs): ModuleReport {
  const analysis = analyzeReflection(scan)
  const classesWithCalls = new Set(analysis.calls.map((call) => call.className))
  const report = makeReport(
    'reflection',
    scan.jarPath,
    `${analysis.calls.length} reflection call(s) across ${classesWithCalls.size} class(es), ${analysis.dynamicTargets.length} dynamic target candidate(s)`,
    COPYRIGHT_NOTICE,
  )

  if (analysis.calls.length === 0) {
    report.findings.push(finding('info', 'REFLECTION_NONE', 'No reflective member lookup was found in the constant pool.'))
  }
  const grouped = new Map<string, number>()
  for (const call of analysis.calls) grouped.set(call.code, (grouped.get(call.code) ?? 0) + 1)
  for (const [code, count] of grouped) {
    const sample = analysis.calls.find((call) => call.code === code)
    const severity = analysis.calls.some((call) => call.code === code && call.severity === 'warning') ? 'warning' : 'info'
    report.findings.push(finding(severity, code, `${count} call site(s) — ${sample?.detail ?? ''}`))
  }
  if (analysis.calls.filter((call) => call.code === 'REFLECTION_FOR_NAME').length > 0 && analysis.dynamicTargets.length === 0) {
    report.findings.push(finding('warning', 'REFLECTION_OPAQUE_TARGETS', 'Class.forName is used but no class-name-shaped literal was found; the target is computed at runtime.'))
  }

  report.data = {
    calls: analysis.calls.slice(0, 200),
    chains: analysis.chains.slice(0, 40),
    dynamicTargets: analysis.dynamicTargets,
    tables: [
      {
        title: 'Highest-density classes',
        headers: ['class', 'codes'],
        rows: analysis.chains
          .sort((left, right) => right.codes.length - left.codes.length)
          .slice(0, 12)
          .map((chain) => [chain.className, chain.codes.join(', ')]),
      },
    ],
  }
  if (analysis.dynamicTargets.length > 0) report.notes.push(`Dynamic target candidates: ${analysis.dynamicTargets.slice(0, 15).join(' · ')}`)
  report.nextSteps.push('Cross-check the flagged classes with mode="classloader": dynamic loading usually appears in both.')
  return finishReport(report)
}
