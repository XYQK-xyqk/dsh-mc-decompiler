/**
 * `autoProbe(target)` — work out what a target path is before a workflow runs.
 *
 * The probe answers four questions in one pass:
 *   - kind:    a compiled `.jar`, or a mod project directory?
 *   - loader:  fabric / quilt / forge / neoforge (from the jar's metadata, or from
 *              the project's metadata / build script).
 *   - version: the Minecraft version, with 26.1+ "unobfuscated era" jars recognised
 *              through preflight's native assessment rather than guessed from names.
 *   - obfuscation: whether the bytecode is obfuscated and needs a mapping table.
 *
 * It never decompiles and never mounts a mapping table itself: it only reads what is
 * needed to decide. `runPipeline` mounts the suggested mapping table and records the
 * outcome in the merged report.
 */

import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve as resolvePath, join } from 'node:path'

import { DecompileError, throwIfAborted } from '../core/errors.js'
import { detectLoader, hashFile, readModMetadata, summarizeJar } from '../core/loader.js'
import type { MappingSource } from '../core/mappings.js'
import {
  collectMinecraftVersionHints,
  selectMinecraftVersion,
  type MinecraftVersionHint,
} from '../core/minecraft-version.js'
import { extractMixins } from '../core/mixin.js'
import { scanPreflight } from '../core/preflight.js'
import { ZipArchive } from '../core/zip.js'
import { inspectProjectMetadata, type ProjectLoader } from '../forward/util.js'
import type { ObfuscationPipelineSummary, PreflightReport } from '../types.js'

export type ProbeTargetKind = 'jar' | 'workspace'

export type ObfuscationStatus =
  | 'clean'
  | 'lightly-obfuscated'
  | 'heavily-obfuscated'
  | 'protected'
  | 'unobfuscated-era'
  | 'not-applicable'

export interface ProbeObfuscation {
  /** Preflight's verdict, or the two states only a probe can report: unobfuscated-era / not-applicable. */
  status: ObfuscationStatus
  /** True for a 26.1+ unobfuscated-era artifact (and for a project whose MC version is 26.1+). */
  nativeEra: boolean
  /** 0..1 share of sampled class names that look machine-generated (jar targets only). */
  score?: number
  /** Pipeline second-opinion summary, when the preflight assessment ran one. */
  pipeline?: ObfuscationPipelineSummary
  signals: string[]
  /** Whether a mapping table is needed before bytecode analysis. */
  needsMapping: boolean
}

export interface AutoProbeResult {
  /** Absolute path that was probed. */
  target: string
  kind: ProbeTargetKind
  loader: string | null
  /** All loaders found for the target; a multi-loader Gradle root lists every platform. */
  loaders?: ProjectLoader[]
  loaderConfidence?: string
  mcVersion: string | null
  mcVersionSource: 'metadata' | 'candidates' | 'gradle.properties' | 'override' | null
  mcVersionCandidates?: string[]
  modId: string | null
  modName?: string | null
  obfuscation: ProbeObfuscation
  /** Loader-appropriate mapping source when `needsMapping` is true; null otherwise. */
  suggestedMappingSource: MappingSource | null
  evidence: string[]
  /** Internal: the full preflight report, reused by the pipeline's preflight stage. Strip with publicProbe(). */
  preflight?: PreflightReport
}

export interface ProbeOptions {
  cwd?: string
  signal?: AbortSignal
  /** Override the detected Minecraft version (e.g. the caller knows it). */
  mcVersion?: string
  /** Override the detected loader. */
  loader?: string
}

const JAR_EXTENSION = /\.jar$/i
const PLAIN_VERSION = /^\d+\.\d+(?:\.\d+)?$/
const VERSION_IN_TEXT = /\d+\.\d+(?:\.\d+)?/

/** Resolve a user-supplied target against a working directory, expanding a leading `~`. */
export function resolveProbePath(target: string, cwd: string): string {
  const trimmed = target.trim()
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return join(homedir(), trimmed.slice(2))
  return resolvePath(cwd, trimmed)
}

function mappingSourceForLoader(loader: string | null): MappingSource {
  if (loader === 'forge' || loader === 'neoforge') return 'srg'
  if (loader === 'fabric' || loader === 'quilt') return 'yarn'
  return 'mojang'
}

function probeError(target: string, resolved: string, detail: string): DecompileError {
  return new DecompileError(
    'E_BAD_ARGUMENT',
    `autoProbe: ${target} is neither a .jar file nor a project directory${detail === '' ? '' : ` (${detail})`}`,
    {
      hint: 'Pass a path to a mod jar (.jar) or to a mod project directory (the folder that holds gradle.properties or src/).',
      detail: { target, resolved },
    },
  )
}

function pickJarVersion(
  preflight: PreflightReport,
  metadataVersion: string | undefined,
  versionHints: readonly MinecraftVersionHint[],
): { version: string | null; source: AutoProbeResult['mcVersionSource']; hint?: MinecraftVersionHint } {
  const selected = selectMinecraftVersion(versionHints)
  if (selected !== undefined) return { version: selected.value, source: 'metadata', hint: selected }
  const declared = metadataVersion ?? preflight.declaredMinecraftVersion
  if (declared !== undefined) {
    const match = VERSION_IN_TEXT.exec(declared)
    if (match?.[0] !== undefined) return { version: match[0], source: 'metadata' }
  }
  const candidate = preflight.mcVersionCandidates[0]
  if (candidate !== undefined && PLAIN_VERSION.test(candidate)) return { version: candidate, source: 'candidates' }
  if (candidate !== undefined) {
    const match = VERSION_IN_TEXT.exec(candidate)
    if (match?.[0] !== undefined) return { version: match[0], source: 'candidates' }
  }
  return { version: null, source: null }
}

/**
 * Probe a target path. Throws E_BAD_ARGUMENT when the path does not exist or is
 * neither a `.jar` file nor a directory; every other failure (a corrupt archive,
 * an unreadable metadata file) propagates so the pipeline can report it as a
 * failed probe instead of silently treating the target as clean.
 */
export async function autoProbe(target: string, options: ProbeOptions = {}): Promise<AutoProbeResult> {
  const cwd = options.cwd ?? process.cwd()
  throwIfAborted(options.signal, 'The autoProbe')
  const resolved = resolveProbePath(target, cwd)
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(resolved)
  } catch {
    throw probeError(target, resolved, 'path does not exist')
  }

  if (info.isDirectory()) {
    return probeWorkspace(resolved, options)
  }
  if (info.isFile() && JAR_EXTENSION.test(resolved)) {
    return probeJar(target, resolved, info.size, options)
  }
  throw probeError(target, resolved, info.isFile() ? 'file is not a .jar' : 'path is neither a file nor a directory')
}

async function probeWorkspace(absolute: string, options: ProbeOptions): Promise<AutoProbeResult> {
  throwIfAborted(options.signal, 'The autoProbe')
  const project = await inspectProjectMetadata(absolute)
  const flavor = project.flavor
  const modId = project.modId
  const overrideVersion = (options.mcVersion ?? '').trim()
  const overrideLoader = (options.loader ?? '').trim()
  const mcVersion = overrideVersion !== '' ? overrideVersion : flavor.mcVersion ?? null
  const mcVersionSource: AutoProbeResult['mcVersionSource'] =
    overrideVersion !== ''
      ? 'override'
      : project.mcVersionOrigin === 'metadata'
        ? 'metadata'
        : flavor.mcVersion !== undefined
          ? 'gradle.properties'
          : null
  const loader = overrideLoader !== '' ? overrideLoader : flavor.loader ?? null
  const nativeEra = mcVersion !== null && mcVersionAtLeastSafe(mcVersion, '26.1')
  const signals = ['project directory: obfuscation is a property of a compiled jar']
  if (nativeEra) signals.push('Minecraft 26.1+ ships unobfuscated: no mapping layer is involved')
  const evidence: string[] = ['directory: ' + absolute]
  evidence.push(
    loader === null
      ? 'loader not declared in project metadata or build script'
      : 'loader ' +
          loader +
          ' (' +
          (project.loaders.length > 1 ? `multi-loader project: ${project.loaders.join(', ')}` : 'project metadata or build script') +
          ')',
  )
  if (project.loaders.length > 1) evidence.push('loaders aggregated from project metadata and build scripts: ' + project.loaders.join(', '))
  evidence.push(
    mcVersion === null
      ? 'Minecraft version not declared (gradle.properties minecraft_version / mc_version / minecraftVersion not found)'
      : 'Minecraft ' + mcVersion + ' (' + (mcVersionSource ?? 'detected') + ')',
  )
  if (mcVersionSource === 'metadata') {
    const selected = selectMinecraftVersion(project.versionHints)
    if (selected !== undefined) {
      evidence.push(`Minecraft version evidence: ${selected.value} from ${selected.source} (${selected.kind}; "${selected.constraint}")`)
    }
  }
  if (modId !== undefined) evidence.push('modId ' + modId + ' (' + (project.modIdSource ?? 'project metadata or gradle.properties') + ')')
  return {
    target: absolute,
    kind: 'workspace',
    loader,
    loaders: [...project.loaders],
    mcVersion,
    mcVersionSource,
    modId: modId ?? null,
    obfuscation: { status: 'not-applicable', nativeEra, signals, needsMapping: false },
    suggestedMappingSource: null,
    evidence,
  }
}

async function probeJar(target: string, absolute: string, sizeBytes: number, options: ProbeOptions): Promise<AutoProbeResult> {
  throwIfAborted(options.signal, 'The autoProbe')
  const sha256 = await hashFile(absolute)
  const archive = await ZipArchive.open(absolute)
  let summary: Awaited<ReturnType<typeof summarizeJar>>
  let loader: Awaited<ReturnType<typeof detectLoader>>
  let metadata: Awaited<ReturnType<typeof readModMetadata>>
  let mixins: Awaited<ReturnType<typeof extractMixins>>
  let preflight: PreflightReport
  let versionHints: MinecraftVersionHint[] = []
  try {
    throwIfAborted(options.signal, 'The autoProbe')
    summary = await summarizeJar(archive, absolute, sizeBytes, sha256)
    loader = await detectLoader(archive)
    metadata = await readModMetadata(archive, loader.type)
    mixins = await extractMixins(archive, metadata?.declaredMixinConfigs ?? [])
    versionHints = await collectMinecraftVersionHints(archive)
    preflight = await scanPreflight({ summary, loader, metadata, mixins, archive, versionHints })
  } finally {
    await archive.close()
  }

  const overrideVersion = (options.mcVersion ?? '').trim()
  const overrideLoader = (options.loader ?? '').trim()
  const detectedLoader = loader.type === 'unknown' ? null : loader.type
  const resolvedLoader = overrideLoader !== '' ? overrideLoader : detectedLoader
  const picked = pickJarVersion(preflight, metadata?.minecraftVersion, versionHints)
  const mcVersion = overrideVersion !== '' ? overrideVersion : picked.version
  const mcVersionSource: AutoProbeResult['mcVersionSource'] = overrideVersion !== '' ? 'override' : picked.source
  const assessment = preflight.obfuscation
  const nativeEra = assessment.native === true
  const pipeline: ObfuscationPipelineSummary | undefined =
    assessment.pipeline === undefined
      ? undefined
      : { ...assessment.pipeline, layerIds: [...assessment.pipeline.layerIds] }
  const obfuscation: ProbeObfuscation = nativeEra
    ? {
        status: 'unobfuscated-era',
        nativeEra: true,
        score: assessment.score,
        ...(pipeline === undefined ? {} : { pipeline }),
        signals: [...assessment.signals],
        needsMapping: false,
      }
    : {
        status: assessment.verdict,
        nativeEra: false,
        score: assessment.score,
        ...(pipeline === undefined ? {} : { pipeline }),
        signals: [...assessment.signals],
        needsMapping: assessment.verdict !== 'clean',
      }
  const evidence: string[] = ['jar: ' + absolute]
  evidence.push('loader ' + (resolvedLoader ?? 'unknown') + ' (confidence ' + String(preflight.loaderConfidence) + (overrideLoader !== '' ? ', override' : '') + ')')
  evidence.push(
    mcVersion === null
      ? 'Minecraft version not declared in metadata'
      : 'Minecraft ' + mcVersion + ' (' + (mcVersionSource ?? 'detected') + ')',
  )
  if (picked.hint !== undefined) {
    evidence.push(`Minecraft version evidence: ${picked.hint.value} from ${picked.hint.source} (${picked.hint.kind}; "${picked.hint.constraint}")`)
  }
  evidence.push(...preflight.obfuscation.signals)
  if (nativeEra) evidence.push('unobfuscated era: readable net/minecraft names, no mapping table is involved')
  const knownLoaders: readonly ProjectLoader[] = ['forge', 'neoforge', 'fabric', 'quilt']
  const jarLoaders = resolvedLoader !== null && (knownLoaders as readonly string[]).includes(resolvedLoader) ? [resolvedLoader as ProjectLoader] : []
  return {
    target: absolute,
    kind: 'jar',
    loader: resolvedLoader,
    loaders: jarLoaders,
    loaderConfidence: String(preflight.loaderConfidence),
    mcVersion,
    mcVersionSource,
    mcVersionCandidates: [...preflight.mcVersionCandidates],
    modId: metadata?.modId ?? preflight.modId ?? null,
    modName: metadata?.name ?? preflight.modName ?? null,
    obfuscation,
    suggestedMappingSource: obfuscation.needsMapping ? mappingSourceForLoader(resolvedLoader) : null,
    evidence,
    preflight,
  }
}

/** Strip the internal preflight report so the probe can travel in a JSON report. */
export function publicProbe(probe: AutoProbeResult): Omit<AutoProbeResult, 'preflight'> {
  const { preflight: _internal, ...rest } = probe
  void _internal
  return rest
}

function mcVersionAtLeastSafe(version: string, floor: string): boolean {
  const parse = (value: string): number[] => value.split(/[.-]/).map((part) => Number.parseInt(part, 10)).map((n) => (Number.isFinite(n) ? n : 0))
  const a = parse(version)
  const b = parse(floor)
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const left = a[index] ?? 0
    const right = b[index] ?? 0
    if (left !== right) return left > right
  }
  return true
}
