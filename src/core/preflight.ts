/**
 * Jar preflight scan.
 *
 * Answers the questions a user should settle *before* paying for a full
 * decompile: is this file intact, what loader/Minecraft version does it target,
 * is it obfuscated or commercially protected, and what will make the decompile
 * rough? Everything here is read-only and normally cheap (all entry names plus
 * a small sample of class headers), so `mode: "preflight"` works without Java.
 *
 * A borderline clean name score (10%–25% machine-generated names) gets a
 * second opinion from the full `obfuscation-pipeline` analysis. Real releases
 * like Inventory Profiles Next drop most single-character names below the 25%
 * ratio threshold while still stacking rename + stripped metadata + synthetic
 * members into the pipeline's `moderate` band. Trusting the name ratio alone
 * declared those jars clean and skipped mapping attachment altogether.
 */

import path from 'node:path'

import type { JarSummary, LoaderDetection, MixinReport, ModMetadata, ObfuscationAssessment, PreflightReport, PreflightRisk } from '../types.js'
import { analyzePipeline, type PipelineAnalysis } from '../audit/pipeline.js'
import { closeScan, scanJar, type AuditScan } from '../audit/scan.js'
import { parseClassFile } from './classfile.js'
import {
  collectMinecraftVersionHints,
  isCoarseMinecraftVersionHint,
  looksLikeMinecraftVersion,
  selectMinecraftVersion,
  type MinecraftVersionHint,
} from './minecraft-version.js'
import type { ZipArchive } from './zip.js'

const MAX_SAMPLED_CLASSES = 12
/** Fixed thresholds shared with `obfuscation-pipeline`'s band calculation. */
const LIGHTLY_OBFUSCATED_SCORE = 0.25
const HEAVILY_OBFUSCATED_SCORE = 0.6
/**
 * Below the light threshold but at or above this floor: the ratio says "not
 * proven clean" — let the pipeline's weighted layer analysis decide whether
 * the stacked signals reach `moderate` or worse.
 */
const PIPELINE_BOUNDARY_MIN_SCORE = 0.1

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

/** Share of class names that look machine-generated. */
function assessObfuscation(classNames: string[], sampledMajors: number[], sourceFileCount: number, entryNames: string[]): ObfuscationAssessment {
  let obfuscated = 0
  let intermediary = 0
  let singleCharacter = 0
  const samples: string[] = []
  for (const entry of classNames) {
    const simple = simpleName(entry)
    if (INTERMEDIARY_NAME.test(simple)) {
      intermediary += 1
      continue
    }
    if (OBFUSCATED_NAME.test(simple)) {
      obfuscated += 1
      if (/^[A-Za-z]$/.test(simple)) singleCharacter += 1
      if (samples.length < 6) samples.push(entry)
    }
  }

  const total = Math.max(1, classNames.length)
  const score = Math.min(1, obfuscated / total + (intermediary / total) * 0.35)
  const signals: string[] = []
  if (obfuscated > 0) signals.push(`${obfuscated}/${classNames.length} classes use 1-2 character names`)
  if (singleCharacter > 0) signals.push(`${singleCharacter} class(es) use single-character names (rename layer signal)`)
  if (intermediary > 0) signals.push(`${intermediary} classes still use intermediary names (class_12345)`)
  if (sampledMajors.length > 0 && sourceFileCount === 0) signals.push('no SourceFile attribute in the sampled classes (stripped by an obfuscator)')
  if (entryNames.some((name) => /com\/(?:allatori|zelix|guardsquare)\//.test(name))) signals.push('commercial obfuscator package detected')
  if (entryNames.some((name) => /(?:Stringer|Skidfuscator|QRCode|Branchlock)/i.test(name))) signals.push('known commercial protector marker detected')

  let verdict: ObfuscationAssessment['verdict'] = 'clean'
  if (signals.some((signal) => signal.includes('commercial') || signal.includes('protector'))) verdict = 'protected'
  else if (score >= HEAVILY_OBFUSCATED_SCORE) verdict = 'heavily-obfuscated'
  else if (score >= LIGHTLY_OBFUSCATED_SCORE) verdict = 'lightly-obfuscated'

  /*
   * Minecraft 26.x-era artifacts ship unobfuscated: `net/minecraft/…` is already a
   * real package of readable names. That is a different state from "clean", where
   * the names happen to survive a mod build — here no mapping table exists at all.
   */
  const minecraftEntries = classNames.filter((entry) => /(^|\/)net\/minecraft\//.test(entry))
  const native =
    obfuscated === 0 &&
    intermediary === 0 &&
    classNames.length >= 4 &&
    minecraftEntries.length >= 3 &&
    minecraftEntries.every((entry) => !OBFUSCATED_NAME.test(simpleName(entry)))
  if (native) signals.push("class names are already readable under net/minecraft (unobfuscated era: 26.1+); no mapping table is involved")

  return { verdict, native, score: Number(score.toFixed(2)), sampledClasses: classNames.length, signals, samples }
}

function pipelineSummary(analysis: PipelineAnalysis): NonNullable<ObfuscationAssessment['pipeline']> {
  return {
    layers: analysis.layers.length,
    layerIds: analysis.layers.map((layer) => layer.id),
    difficulty: analysis.difficulty,
    band: analysis.band,
  }
}

/**
 * Resolve a borderline clean score with the full pipeline. Only `moderate` or
 * worse promotes the verdict; a `light` stack (for example FerriteCore's lone
 * synthetic-noise layer at difficulty 8/100) stays clean and needs no mapping.
 */
async function confirmBoundaryWithPipeline(jarPath: string, assessment: ObfuscationAssessment): Promise<ObfuscationAssessment> {
  if (assessment.verdict !== 'clean' || assessment.native || assessment.score < PIPELINE_BOUNDARY_MIN_SCORE) return assessment
  let scan: AuditScan | undefined
  try {
    scan = await scanJar(jarPath)
    const analysis = analyzePipeline(scan)
    const summary = pipelineSummary(analysis)
    const layers = summary.layerIds.join(', ') || 'none'
    const evidence = `obfuscation-pipeline second opinion: ${summary.layers} layer(s) [${layers}], difficulty ${summary.difficulty}/100 (${summary.band})`
    if (summary.band === 'light') {
      return {
        ...assessment,
        pipeline: summary,
        signals: [...assessment.signals, `${evidence}; below the moderate band, keeping clean`],
      }
    }
    const verdict: ObfuscationAssessment['verdict'] = summary.band === 'moderate' ? 'lightly-obfuscated' : 'heavily-obfuscated'
    return {
      ...assessment,
      verdict,
      pipeline: summary,
      signals: [...assessment.signals, `${evidence}; promoting the clean name score to ${verdict}`],
    }
  } catch (error) {
    return {
      ...assessment,
      signals: [...assessment.signals, `obfuscation-pipeline second opinion unavailable: ${(error as Error).message}`],
    }
  } finally {
    if (scan !== undefined) await closeScan(scan)
  }
}

function versionCandidates(metadata: ModMetadata | undefined, versionHints: readonly MinecraftVersionHint[]): string[] {
  const found = new Set<string>()
  const push = (value: string | undefined): void => {
    if (value === undefined) return
    for (const match of value.matchAll(/\d+\.\d+(?:\.\d+)?/g)) found.add(match[0])
  }
  push(metadata?.minecraftVersion)
  push(metadata?.dependencies?.minecraft)
  push(metadata?.dependencies?.minecraft_version)
  // The manifest Implementation-Version usually names the mod's own build
  // (15.0.166-neoforge), not Minecraft. Only keep it when it looks like an MC
  // version; the dedicated collector already reads Minecraft-* attributes.
  const implementationVersion = metadata?.manifest?.ImplementationVersion
  if (implementationVersion !== undefined) {
    for (const match of implementationVersion.matchAll(/\d+\.\d+(?:\.\d+)?/g)) {
      if (looksLikeMinecraftVersion(match[0])) found.add(match[0])
    }
  }
  for (const hint of versionHints) found.add(hint.value)
  return [...found]
}

/**
 * The Minecraft version the jar itself declares.
 *
 * `metadata.minecraftVersion` only exists when the loader spells the dependency
 * as such. A Fabric jar that writes `Fabric-Minecraft-Version` into its manifest
 * and nothing into `depends`, or a Forge mod that only declares a range, leaves
 * that field empty even though the hint collector found the answer — so fall
 * back to the best-ranked hint instead of reporting nothing.
 */
function declaredMinecraftVersion(
  metadata: ModMetadata | undefined,
  versionHints: readonly MinecraftVersionHint[],
): string | undefined {
  return metadata?.minecraftVersion ?? selectMinecraftVersion(versionHints)?.value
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
  /** Pre-collected Minecraft version hints; read from the archive when omitted. */
  versionHints?: MinecraftVersionHint[]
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
  const nameAssessment = assessObfuscation(classEntries, majors, sourceFiles, names)
  const obfuscation = await confirmBoundaryWithPipeline(summary.path, nameAssessment)

  let duplicateEntries = 0
  const seen = new Set<string>()
  for (const name of names) {
    if (seen.has(name)) duplicateEntries += 1
    else seen.add(name)
  }

  const zeroByteEntries = archive.entries.filter((entry) => !entry.isDirectory && entry.uncompressedSize === 0).length
  const unsafe = unsafeEntryNames(names)
  const signed = names.some(isSignatureEntry)
  const versionHints = input.versionHints ?? (await collectMinecraftVersionHints(archive))
  const candidates = versionCandidates(metadata, versionHints)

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
  if (summary.nestedJarCount > 0) {
    risks.push({
      level: 'low',
      code: 'NESTED_JARS',
      message: `${summary.nestedJarCount} nested jar(s) (JiJ). Decompile them separately for their sources.`,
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
  /*
   * A bound is not a target. `>1.18` in a jar built against 1.21.1 is a
   * minimum, and taking it at face value downloads 1.18 mappings — the members
   * added since stay obfuscated, which looks like a broken rename rather than
   * the wrong table. Say so instead of choosing silently.
  */
  const selectedVersion = selectMinecraftVersion(versionHints)
  const coarseVersionHint = selectedVersion !== undefined && isCoarseMinecraftVersionHint(selectedVersion.kind)
  if (coarseVersionHint) {
    risks.push({
      level: 'low',
      code: 'MC_VERSION_COARSE',
      message: `Minecraft ${selectedVersion.value} comes from "${selectedVersion.constraint}" (${selectedVersion.source}), which is a lower bound or coarse range rather than a target version; pass mcVersion explicitly to mode="decompile", or mappings for this bound may be too old and members added since will stay obfuscated.`,
    })
  }
  for (const note of metadata?.notes ?? []) {
    if (/placeholder/i.test(note)) {
      risks.push({ level: 'low', code: 'UNRESOLVED_PLACEHOLDERS', message: note })
    }
  }

  const recommendation: string[] = []
  if (coarseVersionHint && !obfuscation.native && obfuscation.verdict !== 'clean') {
    recommendation.push(
      'Run mode="decompile" with mappingsSource (auto) and an explicit mcVersion to write sources — do not rely on the lower bound, or newer members may stay obfuscated.',
    )
  } else {
    recommendation.push(
      obfuscation.native
        ? 'Run mode="decompile" without mappingsSource: this artifact is already unobfuscated, so a mapping table would add nothing.'
        : `Run mode="decompile"${obfuscation.verdict === 'clean' ? '' : ' with mappingsSource (auto) and mcVersion'} to write sources.`,
    )
  }
  if (obfuscation.verdict === 'protected') {
    recommendation.push('Commercial protector: only inspect what is visible; the plugin will not remove protection. Treat the licence before any use.')
  }
  if (metadata?.accessWidener !== undefined) recommendation.push(`accessWidener declared (${metadata.accessWidener}); widened members appear in the sources.`)
  if (summary.nestedJarCount > 0) recommendation.push(`Extract ${summary.nestedJars[0]} and run the tool on it for the JiJ payload.`)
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
    declaredMinecraftVersion: declaredMinecraftVersion(metadata, versionHints),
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
      nestedJars: summary.nestedJarCount,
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
