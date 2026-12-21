/**
 * `obfuscation-pipeline`: what was layered on top of what.
 *
 * The `obfuscation` mode answers "which protector" with a single winner. Real
 * releases usually stack several passes — rename, then string encryption, then
 * control-flow flattening, sometimes class encryption on top — and the order
 * matters, because the first pass you have to undo is the outermost one. This
 * mode reports the layers it can prove, scores the *stack* rather than the
 * strongest single signal, and lists what each layer costs to defeat.
 */

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { analyzeNative, analyzeObfuscation, analyzeStrings, computeObfuscationMetrics, type ObfuscationMetrics } from './modes-core.js'
import type { AuditScan } from './scan.js'
import type { AuditToolArgs } from './schema.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

export interface PipelineLayer {
  id: string
  name: string
  /** What the scan actually saw, one line per signal. */
  evidence: string[]
  confidence: number
  weight: number
  /** Why this layer is costly to defeat, and the honest way to approach it. */
  hardPoint: string
}

export interface PipelineAnalysis {
  layers: PipelineLayer[]
  difficulty: number
  band: 'light' | 'moderate' | 'heavy' | 'hardened'
  watermarks: string[]
  metrics: ObfuscationMetrics
  hardPoints: string[]
}

const WATERMARKS: readonly { id: string; pattern: RegExp; note: string }[] = [
  { id: 'allatori', pattern: /allatori|allatoriCrack/i, note: 'Allatori' },
  { id: 'zelix', pattern: /zelix|klassmaster/i, note: 'Zelix KlassMaster' },
  { id: 'stringer', pattern: /stringer|stringer\.obf/i, note: 'Stringer' },
  { id: 'skidfuscator', pattern: /skidfuscator|skidsuite/i, note: 'Skidfuscator' },
  { id: 'classguard', pattern: /classguard|classguard4j/i, note: 'ClassGuard' },
  { id: 'bozar', pattern: /bozar/i, note: 'Bozar' },
  { id: 'paramorphism', pattern: /paramorphism/i, note: 'Paramorphism' },
  { id: 'radon', pattern: /radon/i, note: 'Radon' },
  { id: 'qprotect', pattern: /qprotect/i, note: 'qProtect' },
  { id: 'branchlock', pattern: /branchlock/i, note: 'Branchlock' },
  { id: 'dasho', pattern: /dasho|preemptive/i, note: 'DashO' },
  { id: 'proguard', pattern: /proguard/i, note: 'ProGuard/R8' },
]

function ratio(part: number, whole: number): number {
  return whole <= 0 ? 0 : part / whole
}

/** Class encryption leaves entries that parse to nothing useful; that is the tell. */
function encryptedClassEvidence(scan: AuditScan): string[] {
  const evidence: string[] = []
  let emptyClasses = 0
  for (const entry of scan.classes) {
    if (entry.code.methods.length === 0 && entry.bytes > 4096) emptyClasses += 1
  }
  if (emptyClasses > 0) evidence.push(`${emptyClasses} class(es) are large but declare no method`)
  if (scan.classesSkipped > 0) evidence.push(`${scan.classesSkipped} class(es) could not be parsed at all`)
  const oddEntries = scan.resources.filter((resource) => /\.(bin|dat|enc|packed|resource)$/i.test(resource.name))
  if (oddEntries.length > 0) evidence.push(`${oddEntries.length} suspicious resource(s): ${oddEntries.slice(0, 3).map((resource) => resource.name).join(', ')}`)
  return evidence
}

/**
 * Minecraft 26.1+ ships unobfuscated, so "no layers" is the correct answer and not a
 * failed scan. Recognising it matters because the advice differs: nothing to peel, and
 * no mapping table to obtain — as opposed to an obfuscated jar whose layers went unseen.
 */
function nativeEraEvidence(scan: AuditScan): string[] {
  const minecraft = scan.classes.filter((entry) => /(^|\.)net\.minecraft\./.test(entry.name))
  if (minecraft.length < 3) return []
  const readable = minecraft.filter((entry) => {
    const simple = entry.name.slice(entry.name.lastIndexOf('.') + 1)
    return !/^(?:[a-z]{1,2}|[A-Za-z]{1,2}\d{0,2}|\d+)$/.test(simple) && !/^class_\d+$/.test(simple)
  })
  if (readable.length !== minecraft.length) return []
  return [
    `${minecraft.length} class(es) under net.minecraft keep readable names`,
    'no intermediary (class_12345) names and no rename pass in evidence',
  ]
}

export function analyzePipeline(scan: AuditScan): PipelineAnalysis {
  const metrics = computeObfuscationMetrics(scan)
  const strings = analyzeStrings(scan, 6)
  const native = analyzeNative(scan)
  const verdict = analyzeObfuscation(scan)
  const layers: PipelineLayer[] = []

  const shortRatio = ratio(metrics.shortNames, metrics.classes)
  if (shortRatio >= 0.25 || metrics.singleCharacterNames > 0) {
    layers.push({
      id: 'rename',
      name: 'class / member renaming',
      evidence: [
        `${metrics.shortNames}/${metrics.classes} class names are obfuscated (${Math.round(shortRatio * 100)}%)`,
        metrics.singleCharacterNames > 0 ? `${metrics.singleCharacterNames} single-character class name(s)` : '',
      ].filter((line) => line !== ''),
      confidence: Math.min(95, Math.round(shortRatio * 100) + (metrics.singleCharacterNames > 0 ? 20 : 0)),
      weight: 12,
      hardPoint: 'renaming alone is cheap: behaviour is intact, so the bytecode still reads. Start from strings and registry ids, not from names.',
    })
  }

  const noSourceRatio = ratio(metrics.noSourceFile, metrics.classes)
  if (noSourceRatio >= 0.5) {
    layers.push({
      id: 'metadata-strip',
      name: 'debug metadata removed',
      evidence: [`${metrics.noSourceFile}/${metrics.classes} classes have no SourceFile attribute`],
      confidence: Math.min(95, Math.round(noSourceRatio * 100)),
      weight: 6,
      hardPoint: 'without SourceFile every stack trace ends at a class name; locate mode then has to match symbols instead of files.',
    })
  }

  const encryptedRatio = ratio(metrics.encryptedLiterals, metrics.totalLiterals)
  const activeDecryptors = strings.decryptors.filter((entry) => entry.suppressedReason === undefined)
  const suppressedDecryptors = strings.decryptors.length - activeDecryptors.length
  if (strings.verdict === 'strong-encryption' || activeDecryptors.length > 0 || encryptedRatio >= 0.15) {
    const strong = strings.verdict === 'strong-encryption'
    const countLabel = strong ? strings.decryptors.length : activeDecryptors.length
    layers.push({
      id: 'string-encryption',
      name: strong ? 'strong string encryption (crypto grade)' : 'string encryption',
      evidence: [
        `${countLabel} decryptor method(s)${!strong && suppressedDecryptors > 0 ? ` (${suppressedDecryptors} suppressed)` : ''}`,
        `${metrics.encryptedLiterals}/${metrics.totalLiterals} literals look encrypted (${Math.round(encryptedRatio * 100)}%)`,
        strings.samples.length > 0 ? `sample: ${strings.samples[0].value}` : '',
      ].filter((line) => line !== ''),
      confidence: strong ? 90 : Math.min(90, 40 + Math.round(encryptedRatio * 100)),
      weight: strong ? 26 : 22,
      hardPoint: strong
        ? 'crypto-grade encryption is not recoverable statically, and this plugin will not pretend otherwise: report it as unsupported rather than attempting an unpack.'
        : 'simple decryptors are usually straight-line XOR/Base64; interpret mode can run them on the literals it finds. Anything keyed by a field or an argument is out of reach.',
    })
  }

  const handlerRatio = ratio(metrics.handlerMethods, metrics.totalMembers)
  const flattened = verdict.verdict === 'custom-control-flow' && verdict.difficulty >= 45
  if (handlerRatio >= 0.15 || flattened) {
    layers.push({
      id: 'control-flow',
      name: 'control-flow transformation',
      evidence: [
        `${metrics.handlerMethods}/${metrics.totalMembers} methods carry an exception table (${Math.round(handlerRatio * 100)}%)`,
        flattened ? `control-flow score ${verdict.difficulty}/100` : '',
      ].filter((line) => line !== ''),
      confidence: flattened ? Math.min(95, verdict.difficulty + 20) : Math.min(90, Math.round(handlerRatio * 100) + 30),
      weight: 24,
      hardPoint: 'flattened dispatch defeats a linear reader: cfg mode still draws blocks, but the switch that drives them has to be recovered by hand per method. Do not attempt symbolic deobfuscation here.',
    })
  }

  if (ratio(metrics.syntheticMembers, metrics.totalMembers) >= 0.08) {
    layers.push({
      id: 'synthetic-noise',
      name: 'synthetic / bridge padding',
      evidence: [`${metrics.syntheticMembers}/${metrics.totalMembers} members are synthetic (${Math.round(ratio(metrics.syntheticMembers, metrics.totalMembers) * 100)}%)`],
      confidence: 70,
      weight: 8,
      hardPoint: 'padding members make call counts and call graphs noisy; callchain mode keeps them, so read edge counts as upper bounds.',
    })
  }

  const encrypted = encryptedClassEvidence(scan)
  if (encrypted.length > 0) {
    layers.push({
      id: 'class-encryption',
      name: 'class encryption / packing (suspected)',
      evidence: encrypted,
      confidence: encrypted.length >= 2 ? 75 : 45,
      weight: 18,
      hardPoint: 'encrypted classes have no readable bytecode until the loader decrypts them at runtime. Static analysis stops here; say so instead of guessing.',
    })
  }

  if (native.methods.length > 0) {
    layers.push({
      id: 'native-payload',
      name: 'native payload',
      evidence: [
        `${native.methods.length} native method(s)`,
        native.libraries.length > 0 ? `${native.libraries.length} bundled native librar(ies)` : '',
      ].filter((line) => line !== ''),
      confidence: 90,
      weight: 12,
      hardPoint: 'the real logic sits in a .so/.dll the JVM never shows; static Java analysis cannot reach it, and this plugin does not run native code.',
    })
  }

  const watermarks: string[] = []
  for (const marker of WATERMARKS) {
    const inResources = scan.resources.some((resource) => marker.pattern.test(resource.name))
    const inClasses = scan.classes.some((entry) => entry.code.strings.some((literal) => marker.pattern.test(literal)))
    if (inResources || inClasses) watermarks.push(marker.note)
  }
  if (watermarks.length > 0) {
    layers.push({
      id: 'watermark',
      name: 'protector fingerprint',
      evidence: watermarks.map((name) => `marker for ${name} present`),
      confidence: 80,
      weight: 6,
      hardPoint: 'the fingerprint tells you which tool to read documentation for; it does not tell you the configuration used, so treat the layer list below it as a floor, not a ceiling.',
    })
  }

  const difficulty = Math.min(100, layers.reduce((total, layer) => total + layer.weight, 0))
  const band: PipelineAnalysis['band'] = difficulty < 20 ? 'light' : difficulty < 45 ? 'moderate' : difficulty < 70 ? 'heavy' : 'hardened'

  return { layers, difficulty, band, watermarks, metrics, hardPoints: layers.map((layer) => `${layer.name}: ${layer.hardPoint}`) }
}

export function runObfuscationPipeline(scan: AuditScan, _args: AuditToolArgs): ModuleReport {
  const analysis = analyzePipeline(scan)
  const report = makeReport(
    'obfuscation-pipeline',
    scan.jarPath,
    analysis.layers.length === 0
      ? 'no obfuscation layer found'
      : `${analysis.layers.length} layer(s), difficulty ${analysis.difficulty}/100 (${analysis.band})`,
    COPYRIGHT_NOTICE,
  )

  const native = nativeEraEvidence(scan)
  if (native.length > 0) {
    report.findings.push(
      finding('info', 'PIPELINE_NATIVE_UNOBFUSCATED', 'this jar is unobfuscated (Minecraft 26.1+ era): there is no mapping layer to peel', {
        suggestion: 'Read names as written. A mapping table would add nothing, and none is published for this era.',
        file: scan.jarPath,
      }),
    )
  }
  if (analysis.layers.length === 0) {
    report.findings.push(finding('info', 'PIPELINE_NONE', 'no layered obfuscation detected', {
      suggestion: 'Names, metadata, literals and control flow all look unmodified.',
    }))
  }
  for (const layer of analysis.layers) {
    report.findings.push(finding(layer.weight >= 20 ? 'warning' : 'info', `PIPELINE_${layer.id.toUpperCase().replace(/-/g, '_')}`, `${layer.name} (confidence ${layer.confidence}%)`, {
      suggestion: layer.hardPoint,
    }))
  }
  if (analysis.band === 'hardened') {
    report.findings.push(finding('warning', 'PIPELINE_HARDENED', 'the stack is hardened; expect several layers to stay unreadable', {
      suggestion: 'Report what is provable, mark the rest unsupported, and do not attempt to unpack.',
    }))
  }

  report.data = {
    nativeEra: native.length > 0,
    nativeEvidence: native,
    layers: analysis.layers.length,
    difficulty: analysis.difficulty,
    band: analysis.band,
    watermarks: analysis.watermarks,
    layerIds: analysis.layers.map((layer) => layer.id),
    hardPoints: analysis.hardPoints,
    metrics: analysis.metrics,
    tables: [
      {
        title: 'Layers (outermost first is not implied)',
        headers: ['layer', 'confidence', 'weight'],
        rows: analysis.layers.slice(0, 12).map((layer) => [layer.name, `${layer.confidence}%`, String(layer.weight)]),
      },
      {
        title: 'Evidence',
        headers: ['layer', 'signal'],
        rows: analysis.layers.slice(0, 12).flatMap((layer) => layer.evidence.map((line) => [layer.id, line] as [string, string])).slice(0, 12),
      },
    ],
  }
  report.nextSteps.push(
    native.length > 0
      ? 'Nothing to undo: decompile or read the class files directly; a mapping table is not part of this era.'
      : 'Use interpret mode on the string layer before touching control flow: recovered literals make the rest readable.',
  )
  report.nextSteps.push('The layer order cannot be proven from a static jar; it is inferred from which signals co-occur.')
  for (const point of analysis.hardPoints.slice(0, 4)) report.notes.push(point)
  return finishReport(report)
}