/**
 * Jar preflight scan.
 *
 * Answers the questions a user should settle *before* paying for a full
 * decompile: is this file intact, what loader/Minecraft version does it target,
 * is it obfuscated or commercially protected, and what will make the decompile
 * rough? Everything here is read-only and cheap (entry names plus a small
 * sample of class headers), so `mode: "preflight"` works without Java.
 */

import path from 'node:path'

import type { JarSummary, LoaderDetection, MixinReport, ModMetadata, ObfuscationAssessment, PreflightReport, PreflightRisk } from '../types.js'
import { parseClassFile } from './classfile.js'
import type { ZipArchive } from './zip.js'

const MAX_SAMPLED_CLASSES = 12
const MAX_OBFUSCATION_SAMPLE = 800

/** Java release for a class-file major version (45 = Java 1.1). */
export function javaReleaseForMajor(major: number): string {
  if (major < 45) return 'unknown'
  if (major <= 48) return `Java 1.${Math.max(1, major - 44)}`
  return `Java ${major - 44}`
}

const OBFUSCATED_NAME = /^(?:[a-z]{1,2}|[A-Za-z]{1,2}\d{0,2}|\d+)$/
const INTERMEDIARY_NAME = /^class_\d+$/

function simpleName(entryName: string): string {
  const base = entryName.replace(/\.class$/i, '')
  const slash = base.lastIndexOf('/')
  return slash >= 0 ? base.slice(slash + 1) : base
}

/** Share of sampled class names that look machine-generated. */
function assessObfuscation(classNames: string[], sampledMajors: number[], sourceFileCount: number, entryNames: string[]): ObfuscationAssessment {
  const sample = classNames.slice(0, MAX_OBFUSCATION_SAMPLE)
  let obfuscated = 0
  let intermediary = 0
  const samples: string[] = []
  for (const entry of sample) {
    const simple = simpleName(entry)
    if (INTERMEDIARY_NAME.test(simple)) {
      intermediary += 1
      continue
    }
    if (OBFUSCATED_NAME.test(simple)) {
      obfuscated += 1
      if (samples.length < 6) samples.push(entry)
    }
  }

  const total = Math.max(1, sample.length)
  const score = Math.min(1, obfuscated / total + (intermediary / total) * 0.35)
  const signals: string[] = []
  if (obfuscated > 0) signals.push(`${obfuscated}/${sample.length} sampled classes use 1-2 character names`)
  if (intermediary > 0) signals.push(`${intermediary} classes still use intermediary names (class_12345)`)
  if (sampledMajors.length > 0 && sourceFileCount === 0) signals.push('no SourceFile attribute in the sampled classes (stripped by an obfuscator)')
  if (entryNames.some((name) => /com\/(?:allatori|zelix|guardsquare)\//.test(name))) signals.push('commercial obfuscator package detected')
  if (entryNames.some((name) => /(?:Stringer|Skidfuscator|QRCode|Branchlock)/i.test(name))) signals.push('known commercial protector marker detected')

  let verdict: ObfuscationAssessment['verdict'] = 'clean'
  if (signals.some((signal) => signal.includes('commercial') || signal.includes('protector'))) verdict = 'protected'
  else if (score >= 0.6) verdict = 'heavily-obfuscated'
  else if (score >= 0.25) verdict = 'lightly-obfuscated'

  /*
   * Minecraft 26.x-era artifacts ship unobfuscated: `net/minecraft/…` is already a
   * real package of readable names. That is a different state from "clean", where
   * the names happen to survive a mod build — here no mapping table exists at all.
   */
  const minecraftEntries = sample.filter((entry) => /(^|\/)net\/minecraft\//.test(entry))
  const native =
    obfuscated === 0 &&
    intermediary === 0 &&
    sample.length >= 4 &&
    minecraftEntries.length >= 3 &&
    minecraftEntries.every((entry) => !OBFUSCATED_NAME.test(simpleName(entry)))
  if (native) signals.push("class names are already readable under net/minecraft (unobfuscated era: 26.1+); no mapping table is involved")

  return { verdict, native, score: Number(score.toFixed(2)), sampledClasses: sample.length, signals, samples }
}

function versionCandidates(metadata: ModMetadata | undefined): string[] {
  const found = new Set<string>()
  const push = (value: string | undefined): void => {
    if (value === undefined) return
    for (const match of value.matchAll(/\d+\.\d+(?:\.\d+)?/g)) found.add(match[0])
  }
  push(metadata?.minecraftVersion)
  push(metadata?.dependencies?.minecraft)
  push(metadata?.dependencies?.minecraft_version)
  push(metadata?.manifest?.ImplementationVersion)
  return [...found]
}

function isSignatureEntry(name: string): boolean {
  return /^META-INF\/[^/]+\.(SF|RSA|DSA)$/i.test(name)
}

/** Unsafe central-directory names: absolute paths or traversal. */
function unsafeEntryNames(names: string[]): string[] {
  return names.filter((name) => {
    const normalised = name.replace(/\\/g, '/')
    return normalised.startsWith('/') || /^[A-Za-z]:/.test(normalised) || normalised.split('/').includes('..')
  })
}

export interface PreflightInput {
  summary: JarSummary
  loader: LoaderDetection
  metadata?: ModMetadata
  mixins?: MixinReport
  archive: ZipArchive
}

/** Read up to `MAX_SAMPLED_CLASSES` class headers for major version / SourceFile. */
async function sampleClassHeaders(archive: ZipArchive, classEntries: string[]): Promise<{ majors: number[]; sourceFiles: number }> {
  const majors: number[] = []
  let sourceFiles = 0
  const picked = classEntries.filter((name) => !name.startsWith('META-INF/')).slice(0, MAX_SAMPLED_CLASSES)
  for (const name of picked) {
    try {
      const buffer = await archive.read(name)
      const structure = parseClassFile(buffer)
      majors.push(structure.majorVersion)
      if (structure.sourceFile !== undefined) sourceFiles += 1
    } catch {
      // A single unreadable class should not fail the whole preflight.
    }
  }
  return { majors, sourceFiles }
}

export async function scanPreflight(input: PreflightInput): Promise<PreflightReport> {
  const { summary, loader, metadata, archive } = input
  const names = archive.entries.map((entry) => entry.name)
  const classEntries = names.filter((name) => name.toLowerCase().endsWith('.class'))
  const { majors, sourceFiles } = await sampleClassHeaders(archive, classEntries)
  const majorVersion = majors.length > 0 ? Math.max(...majors) : undefined
  const obfuscation = assessObfuscation(classEntries, majors, sourceFiles, names)

  let duplicateEntries = 0
  const seen = new Set<string>()
  for (const name of names) {
    if (seen.has(name)) duplicateEntries += 1
    else seen.add(name)
  }

  const zeroByteEntries = archive.entries.filter((entry) => !entry.isDirectory && entry.uncompressedSize === 0).length
  const unsafe = unsafeEntryNames(names)
  const signed = names.some(isSignatureEntry)
  const candidates = versionCandidates(metadata)

  const risks: PreflightRisk[] = []
  if (obfuscation.verdict === 'protected') {
    risks.push({
      level: 'high',
      code: 'COMMERCIAL_PROTECTION',
      message: 'The jar contains markers of a commercial obfuscator/protector. Decompiled output will be incomplete or unreadable; this plugin does not attempt to defeat protection.',
    })
  } else if (obfuscation.verdict === 'heavily-obfuscated') {
    risks.push({
      level: 'medium',
      code: 'HEAVILY_OBFUSCATED',
      message: 'Most sampled classes have machine-generated names. Load Mojang/Yarn mappings (mappingsSource) to recover readable class names.',
    })
  } else if (obfuscation.verdict === 'lightly-obfuscated') {
    risks.push({ level: 'low', code: 'LIGHTLY_OBFUSCATED', message: 'Some classes have short names; a mapping table will improve readability.' })
  }
  if (summary.classCount === 0) {
    risks.push({ level: 'medium', code: 'NO_CLASSES', message: 'No .class entries: this is a resource-only jar, a source jar, or a JiJ wrapper.' })
  }
  if (!archive.entries.some((entry) => !entry.isDirectory)) {
    risks.push({ level: 'high', code: 'EMPTY_ARCHIVE', message: 'The zip central directory lists no files.' })
  }
  if (zeroByteEntries > 0) {
    risks.push({ level: 'low', code: 'ZERO_BYTE_ENTRIES', message: `${zeroByteEntries} entr(y/ies) have zero uncompressed size; check for AWT/broken packaging.` })
  }
  if (unsafe.length > 0) {
    risks.push({ level: 'high', code: 'UNSAFE_PATHS', message: `${unsafe.length} entr(y/ies) use absolute paths or "..": do not extract this jar blindly.` })
  }
  if (duplicateEntries > 0) {
    risks.push({ level: 'low', code: 'DUPLICATE_ENTRIES', message: `${duplicateEntries} duplicate entry name(s); classpath order decides which one wins.` })
  }
  if (signed) {
    risks.push({ level: 'low', code: 'SIGNED_JAR', message: 'The jar carries signature files; any modified output no longer matches them (informational only).' })
  }
  if (summary.nestedJars.length > 0) {
    risks.push({
      level: 'low',
      code: 'NESTED_JARS',
      message: `${summary.nestedJars.length} nested jar(s) (JiJ). Decompile them separately for their sources.`,
    })
  }
  if (loader.type === 'unknown') {
    risks.push({ level: 'medium', code: 'UNKNOWN_LOADER', message: 'No Fabric/Quilt/Forge/NeoForge metadata: it may be a library or a launcher wrapper.' })
  }
  if (obfuscation.native) {
    risks.push({
      level: 'low',
      code: 'NATIVE_UNOBFUSCATED',
      message:
        'This jar ships unobfuscated: class names are already readable, so no mapping table (client_mappings, yarn, srg) is involved or needed.',
    })
  }
  if (candidates.length === 0) {
    risks.push({ level: 'low', code: 'MC_VERSION_UNKNOWN', message: 'No Minecraft version could be read from the metadata; pass mcVersion explicitly for mappings.' })
  }
  for (const note of metadata?.notes ?? []) {
    if (/placeholder/i.test(note)) {
      risks.push({ level: 'low', code: 'UNRESOLVED_PLACEHOLDERS', message: note })
    }
  }

  const recommendation: string[] = []
  recommendation.push(
    obfuscation.native
      ? 'Run mode="decompile" without mappingsSource: this artifact is already unobfuscated, so a mapping table would add nothing.'
      : `Run mode="decompile"${obfuscation.verdict === 'clean' ? '' : ' with mappingsSource (auto) and mcVersion'} to write sources.`,
  )
  if (obfuscation.verdict === 'protected') {
    recommendation.push('Commercial protector: only inspect what is visible; the plugin will not remove protection. Treat the licence before any use.')
  }
  if (metadata?.accessWidener !== undefined) recommendation.push(`accessWidener declared (${metadata.accessWidener}); widened members appear in the sources.`)
  if (summary.nestedJars.length > 0) recommendation.push(`Extract ${summary.nestedJars[0]} and run the tool on it for the JiJ payload.`)
  if (signed) recommendation.push('Signed jar: keep the original for verification; do not redistribute modified output.')

  return {
    jarPath: summary.path,
    sizeBytes: summary.sizeBytes,
    sha256: summary.sha256,
    zipOk: true,
    entryCount: summary.entryCount,
    classCount: summary.classCount,
    resourceCount: summary.resourceCount,
    classMajorVersion: majorVersion,
    inferredJavaVersion: majorVersion === undefined ? undefined : javaReleaseForMajor(majorVersion),
    declaredMinecraftVersion: metadata?.minecraftVersion,
    mcVersionCandidates: candidates,
    loader: loader.type,
    loaderConfidence: loader.confidence,
    modId: metadata?.modId,
    modName: metadata?.name,
    modVersion: metadata?.version,
    obfuscation,
    integrity: {
      zeroByteEntries,
      signed,
      nestedJars: summary.nestedJars.length,
      duplicateEntries,
      unsafeEntries: unsafe.slice(0, 10),
    },
    risks,
    recommendation,
  }
}

/** A path-free summary line used in tests and logs. */
export function describePreflight(report: PreflightReport): string {
  return [
    `${path.basename(report.jarPath)}: ${report.classCount} classes, loader=${report.loader}`,
    `obfuscation=${report.obfuscation.verdict} (${report.obfuscation.score})`,
    `java=${report.inferredJavaVersion ?? '?'}`,
    `${report.risks.length} risk(s)`,
  ].join(', ')
}
