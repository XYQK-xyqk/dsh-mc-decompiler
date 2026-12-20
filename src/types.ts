/**
 * Shared type surface for dsh-mc-decompiler.
 *
 * Everything here is structural and serialisable: the tool returns these
 * shapes straight to the model, so no class instances or Buffers leak out.
 */

/** Minecraft Java Edition mod loader families this plugin can recognise. */
export type ModLoader = 'fabric' | 'quilt' | 'forge' | 'neoforge' | 'unknown'

/** How strongly the detection signals agree. */
export type Confidence = 'high' | 'medium' | 'low'

/** Which side a Mixin configuration applies to. */
export type MixinSide = 'common' | 'client' | 'server'

/** One entry of a jar's central directory (shape defined by the zip reader). */
export type { ZipEntry } from './core/zip.js'

/** Facts about the jar container itself. */
export interface JarSummary {
  /** Absolute path of the jar. */
  path: string
  sizeBytes: number
  sha256: string
  /** Total number of central-directory entries. */
  entryCount: number
  /** Entries ending in `.class`. */
  classCount: number
  /** Non-class, non-directory entries. */
  resourceCount: number
  /** Every `.jar` entry in the archive: the true Jar-in-Jar payload count. */
  nestedJarCount: number
  /** Up to 25 nested jar names, e.g. Fabric payloads under META-INF/jars. */
  nestedJars: string[]
  hasManifest: boolean
  /** Resolved root package prefixes, e.g. `com/example/mymod`. */
  roots: string[]
}

/** Loader detection result with the evidence that produced it. */
export interface LoaderDetection {
  type: ModLoader
  confidence: Confidence
  /** Human-readable signals, e.g. `found fabric.mod.json`. */
  evidence: string[]
  /** Other loader markers present in a multi-loader jar. */
  alsoDetected: ModLoader[]
}

/** Normalised mod metadata, whatever the loader family was. */
export interface ModMetadata {
  loader: ModLoader
  /** Jar path of the metadata file that was parsed. */
  source: string
  modId?: string
  name?: string
  version?: string
  authors?: string[]
  description?: string
  license?: string
  /** Fabric `environment` or Forge `displayTest`. */
  environment?: string
  /** Fabric entrypoints, keyed by entrypoint name. */
  entrypoints?: Record<string, string[]>
  /** Declared dependencies, keyed by mod id. */
  dependencies?: Record<string, string>
  /** Minecraft version constraint declared by the loader metadata, if any. */
  minecraftVersion?: string
  /** Declared loader version constraint (Forge/NeoForge `loaderVersion`). */
  loaderVersion?: string
  /** Mixin config file names declared by the metadata (not yet parsed). */
  declaredMixinConfigs: string[]
  accessWidener?: string
  /** Raw Manifest attributes of META-INF/MANIFEST.MF. */
  manifest?: Record<string, string>
  /** Anything unexpected worth surfacing. */
  notes: string[]
}

/** One parsed `*.mixins.json` file. */
export interface MixinConfiguration {
  /** Jar path of the config, e.g. `mymod.mixins.json`. */
  file: string
  /** Java package the config declares. */
  package: string
  compatibilityLevel?: string
  plugin?: string
  /** Explicit refmap path from the config, if any. */
  refmap?: string
  /** Refmap actually located in the jar. */
  refmapFile?: string
  required?: boolean
  minVersion?: string
  injectorsDefaultRequire?: number
  /** Mixin classes with their resolved binary names. */
  classes: MixinClassRef[]
}

/** One mixin class inside a configuration. */
export interface MixinClassRef {
  /** Simple name as written in the JSON array. */
  name: string
  /** Binary name, e.g. `com.example.mixin.FooMixin`. */
  binaryName: string
  side: MixinSide
}

/** A `mixin -> target` edge recovered from a refmap. */
export interface MixinTarget {
  mixinClass: string
  targetClass: string
  /** Target class resolved through the mapping table, when one was loaded. */
  targetClassReadable?: string
  /** Which refmap produced the edge. */
  refmap?: string
  /** Where the edge came from: a refmap file, or the mixin class annotation. */
  source?: 'refmap' | 'class'
}

/** Aggregated Mixin report. */
export interface MixinReport {
  configurations: MixinConfiguration[]
  totalMixinClasses: number
  targets: MixinTarget[]
  /** Unique target class names, de-duplicated. */
  targetClasses: string[]
  /** Unique mixin binary names across all configs. */
  mixinClasses: string[]
  refmaps: string[]
  warnings: string[]
}

/** Java runtime facts. */
export interface JavaInfo {
  /** Executable used to run `-version`. */
  path: string
  /** Where the executable came from: tool argument, config, JAVA_HOME or PATH. */
  source?: 'argument' | 'config' | 'JAVA_HOME' | 'PATH'
  /** First line of `java -version`, e.g. `openjdk version "21.0.2"`. */
  versionLine: string
  /** Version text, e.g. `21.0.2`. */
  version: string
  /** Major version as an integer, e.g. 21. */
  major: number
}

/** Where a Vineflower jar was located. */
export type VineflowerSource = 'argument' | 'config' | 'env' | 'vendor' | 'cwd' | 'dsh-home'

/** Vineflower facts. */
export interface VineflowerInfo {
  path: string
  sizeBytes: number
  /** `Implementation-Version` from the jar manifest, if present. */
  version?: string
  /** Which lookup step found the jar. */
  source: VineflowerSource
  /** True when `ConsoleDecompiler.class` is present in the archive. */
  hasMainClass: boolean
}

/** Non-throwing environment probe used by the report. */
export interface EnvProbe {
  java?: JavaInfo
  vineflower?: VineflowerInfo
  /** Whichever decompiler the run resolved (Vineflower, Fernflower, CFR or Procyon). */
  decompiler?: DecompilerInfo
  /** Problems that would block a decompile run (empty when healthy). */
  issues: string[]
}

/** Result of one Vineflower invocation. */
export interface DecompileResult {
  exitCode: number | null
  timedOut: boolean
  durationMs: number
  filesWritten: number
  totalBytes: number
  /** Last lines of combined stdout/stderr. */
  logTail: string
  commandLine: string
}

/** Which mapping set was fetched for deobfuscation. */
export interface MappingSummary {
  source: string
  format: string
  mcVersion?: string
  origin: string
  classes: number
  fields: number
  methods: number
  /** Classes whose file was renamed after decompilation. */
  renamedFiles?: number
  rewrittenFiles?: number
  /** Mixin annotation strings whose SRG member reference was rewritten. */
  mixinStrings?: { rewritten: number; skipped: number }
  /** First rename samples, for the report. */
  samples?: Array<{ from: string; to: string }>
}

/** One class as rendered by the structure preview. */
export interface ClassStructureView {
  name: string
  /** `class` / `interface` / `enum` / `@interface` / `record`. */
  kind: string
  modifiers: string[]
  superName?: string
  interfaces: string[]
  /** Targets declared by `@Mixin` on the class itself. */
  mixinTargets: string[]
  annotations: string[]
  fields: string[]
  methods: string[]
  totalFields: number
  totalMethods: number
  majorVersion: number
}

export interface StructureReport {
  /** Requested class filter, echoed back. */
  className?: string
  matched: number
  classes: ClassStructureView[]
  truncated: boolean
  warnings: string[]
}

export interface SourceSearchHit {
  file: string
  line: number
  text: string
}

export interface SourceSearchReport {
  query: string
  regex: boolean
  caseSensitive: boolean
  directory: string
  filesScanned: number
  matches: number
  truncated: boolean
  hits: SourceSearchHit[]
}

/** Decompiler backends the plugin can drive. */
export type DecompilerKind = 'vineflower' | 'fernflower' | 'cfr' | 'procyon'

/** Where a decompiler jar was located. */
export type DecompilerSource = 'argument' | 'config' | 'env' | 'vendor' | 'cwd' | 'dsh-home'

/** Facts about the decompiler jar selected for a run. */
export interface DecompilerInfo {
  kind: DecompilerKind
  /** Human label, e.g. `Vineflower 1.12.0`. */
  label: string
  path: string
  sizeBytes: number
  mainClass: string
  version?: string
  source: DecompilerSource
  /** True when the main class was found inside the archive. */
  hasMainClass: boolean
  /** Options this backend cannot honour (e.g. `only` for Fernflower 2.5). */
  limitations: string[]
}

/** Risk item produced by the preflight scan. */
export interface PreflightRisk {
  level: 'low' | 'medium' | 'high'
  code: string
  message: string
}

/** Obfuscation / protection assessment. */
export interface ObfuscationAssessment {
  verdict: 'clean' | 'lightly-obfuscated' | 'heavily-obfuscated' | 'protected'
  /**
   * True when the jar looks like an unobfuscated Minecraft 26.x-era artifact:
   * readable names under `net/minecraft/` and no mapping layer in between.
   * A mapping table is not involved, so none should be requested.
   */
  native: boolean
  /** 0..1 share of class names that look machine-generated. */
  score: number
  sampledClasses: number
  /**
   * Present when a borderline name score triggered the deeper
   * `obfuscation-pipeline` second opinion (or when that check could not run).
   * This keeps the preflight verdict and the pipeline verdict explainable from
   * the same report instead of being two unrelated numbers.
   */
  pipeline?: ObfuscationPipelineSummary
  signals: string[]
  samples: string[]
}

/** Summary of the `obfuscation-pipeline` analysis used to confirm a borderline preflight score. */
export interface ObfuscationPipelineSummary {
  layers: number
  layerIds: string[]
  difficulty: number
  band: 'light' | 'moderate' | 'heavy' | 'hardened'
}

/** Everything the preflight mode reports before any decompilation happens. */
export interface PreflightReport {
  jarPath: string
  sizeBytes: number
  sha256: string
  zipOk: boolean
  entryCount: number
  classCount: number
  resourceCount: number
  /** Class-file major version sampled from the jar (e.g. 61 for Java 17). */
  classMajorVersion?: number
  /** Java release that major version corresponds to. */
  inferredJavaVersion?: string
  /** Minecraft version declared by loader metadata, if any. */
  declaredMinecraftVersion?: string
  /** Loader-family hints collected from metadata and dependencies. */
  mcVersionCandidates: string[]
  loader: ModLoader
  loaderConfidence: Confidence
  modId?: string
  modName?: string
  modVersion?: string
  obfuscation: ObfuscationAssessment
  integrity: {
    zeroByteEntries: number
    signed: boolean
    nestedJars: number
    duplicateEntries: number
    unsafeEntries: string[]
  }
  risks: PreflightRisk[]
  recommendation: string[]
}

/** A resource file found in the jar, grouped by kind. */
export interface ResourceEntry {
  path: string
  sizeBytes: number
  kind: string
}

/** Result of `mode: "resources"`. */
export interface ResourceReport {
  outputDir: string
  totalEntries: number
  matched: number
  written: number
  totalBytes: number
  /** Count per resource kind (see RESOURCE_KINDS). */
  types: Record<string, number>
  entries: ResourceEntry[]
  truncated: boolean
}

/** One changed file in a source diff. */
export interface DiffFileEntry {
  file: string
  status: 'added' | 'removed' | 'changed' | 'unchanged'
  addedLines: number
  removedLines: number
  /** Number of unified-diff hunks in this file. */
  hunks: number
  /** Rendered hunk lines (+/-/space prefixed), only for changed files. */
  lines?: string[]
}

/** Result of `mode: "diff"`. */
export interface SourceDiffReport {
  left: string
  right: string
  filesCompared: number
  added: number
  removed: number
  changed: number
  unchanged: number
  entries: DiffFileEntry[]
  /** Optional HTML rendering with side-by-side highlighting. */
  htmlPath?: string
  truncated: boolean
}

/** Result of `mode: "preview"`. */
export interface PreviewReport {
  source: string
  htmlPath: string
  files: number
  bytes: number
  /** First highlighted snippet, kept small for the model. */
  snippet: string
}

/** One queued batch job. */
export interface BatchJob {
  id: string
  jarPath: string
  outputDir: string
  decompiler?: DecompilerKind | 'auto'
  mappingsSource?: string
  mcVersion?: string
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled'
  error?: string
  startedAt?: string
  finishedAt?: string
  filesWritten?: number
}

/** Persistent batch state, stored under the task cache directory. */
export interface BatchState {
  id: string
  createdAt: string
  updatedAt: string
  paused: boolean
  cancelled: boolean
  concurrency: number
  jobs: BatchJob[]
  workerPid?: number
  statePath: string
}

/** Compact batch summary returned to the model. */
export interface BatchSummary {
  id: string
  statePath: string
  total: number
  pending: number
  running: number
  done: number
  failed: number
  cancelled: number
  paused: boolean
  cancelledAll: boolean
  workerPid?: number
  jobs: BatchJob[]
}

/** Task-cache lookup result attached to a decompile report. */
export interface CacheOutcome {
  enabled: boolean
  hit: boolean
  key?: string
  reason?: string
}

/** Every report carries this compliance block. */
export interface ComplianceBlock {
  policy: string
  confirmed: boolean
  /** Path of the append-only audit log, when logging succeeded. */
  auditLog?: string
  note?: string
}

/** Final structured value returned by the tool. */
/** Result of `mode: "bytecode"` — a javap/ASM-shaped listing of one class. */
export interface BytecodeReport {
  className: string
  methods: number
  methodsWithCode: number
  instructionCount: number
  /** Full listing text (already capped by maxInstructions). */
  text: string
  /** Where the listing was written, when an output directory was used. */
  listingPath?: string
  warnings: string[]
}

/** One Jar-in-Jar payload that was unpacked and analysed in place. */
export interface NestedJarRunResult {
  /** Entry name inside the parent jar, e.g. `META-INF/jars/api-base.jar`. */
  entry: string
  /** Sanitized file name; also the output subdirectory name for decompile mode. */
  fileName: string
  sizeBytes: number
  sha256: string
  /** Mode that was replayed on the payload. */
  mode: string
  ok: boolean
  /** Classes found in the payload (absent when the run failed before inspection). */
  classCount?: number
  /** Where decompile output went, when the mode writes files. */
  outputDir?: string
  filesWritten?: number
  /** First few warnings of the payload run, so one report stays readable. */
  warnings: string[]
  /** Set when the payload run threw; the parent report keeps going. */
  error?: string
}

export interface DecompileReport {
  ok: boolean
  mode:
    | 'decompile'
    | 'inspect'
    | 'search'
    | 'structure'
    | 'preflight'
    | 'resources'
    | 'diff'
    | 'preview'
    | 'batch'
    | 'batch-status'
    | 'batch-control'
    | 'dependencies'
    | 'uml'
    | 'metadata'
    | 'package'
    | 'history'
    | 'mixin'
    | 'bytecode'
    | 'strings'
    | 'risks'
    | 'signature'
    | 'graph'
    | 'changelog'
    | 'gradle'
  copyrightNotice: string
  /** Absent for batch reports, which describe a queue rather than one jar. */
  jar?: JarSummary
  loader?: LoaderDetection
  metadata?: ModMetadata
  mixins?: MixinReport
  environment?: EnvProbe
  mappings?: MappingSummary
  structure?: StructureReport
  search?: SourceSearchReport
  preflight?: PreflightReport
  resources?: ResourceReport
  diff?: SourceDiffReport
  preview?: PreviewReport
  batch?: BatchSummary
  decompiler?: { kind: DecompilerKind; label: string; path: string; version?: string }
  vanilla?: { mounted: string[]; searched: string[]; warnings: string[] }
  cache?: CacheOutcome
  compliance?: ComplianceBlock
  dependencies?: import('./core/dependencies.js').DependencyReport
  encryption?: import('./core/encryption.js').EncryptionReport
  uml?: import('./core/uml.js').UmlReport
  metadataView?: import('./core/metadata-view.js').MetadataView
  package?: import('./core/packaging.js').PackageReport
  history?: import('./core/history.js').HistoryReport
  slim?: import('./core/slim.js').SlimReport
  mixinAnalysis?: import('./core/mixin-analysis.js').MixinAnalysisReport
  bytecode?: BytecodeReport
  strings?: import('./core/strings.js').StringReport
  risks?: import('./core/risks.js').RiskReport
  signature?: import('./core/signature.js').SignatureReport
  graph?: import('./core/graph.js').GraphReport
  changelog?: import('./core/changelog.js').ChangelogReport
  gradle?: import('./core/gradle.js').GradleReport
  /** Present when `includeNestedJars` unpacked and analysed JiJ payloads. */
  nestedJarResults?: NestedJarRunResult[]
  output?: {
    directory: string
    filesWritten: number
    totalBytes: number
    durationMs: number
    exitCode: number | null
    timedOut: boolean
    logTail: string
  }
  warnings: string[]
  nextSteps: string[]
  /** Mode-specific caveats that explain the report (merged with caller notes in the envelope). */
  notes?: string[]
}

/** Cordis Context surface this plugin touches. */
export interface PluginContext {
  get(name: string): any
  effect(callback: () => unknown, label?: string): unknown
  tools: {
    register(definition: unknown, options?: unknown): () => void
  }
}

/** A registered tool definition (the shape `ctx.tools.register` accepts). */
export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render: (args: Record<string, any>, value: any) => Array<{ type: string; text: string }>
  }
  timeoutMs?: number
  execute: (args: any, exec: ToolExec) => Promise<unknown>
}

/** Per-call execution context handed to `execute`. */
export interface ToolExec {
  signal?: AbortSignal
}

/* -------------------------------------------------------------------------- */
/* v0.4.0 report shapes (defined next to their implementation)                */
/* -------------------------------------------------------------------------- */

export type { DependencyEntry, DependencyKind, DependencyReport } from './core/dependencies.js'
export type { EncryptionReport, EncryptionSignal, EncryptionVerdict } from './core/encryption.js'
export type { UmlNodeKind, UmlReport, UmlTypeView } from './core/uml.js'
export type { MetadataFileView, MetadataView } from './core/metadata-view.js'
export type { PackageReport } from './core/packaging.js'
export type { HistoryEntry, HistoryReport } from './core/history.js'
export type { SlimReport, SlimSample } from './core/slim.js'

/* -------------------------------------------------------------------------- */
/* v0.5.0 report shapes                                                       */
/* -------------------------------------------------------------------------- */

export type { MixinAnalysisReport, MixinClassAnalysis, MixinConfigAnalysis, MixinHook, HookKind } from './core/mixin-analysis.js'
export type { StringReport, StringValueEntry } from './core/strings.js'
export type { RiskReport, RiskFinding, RiskCategory, RiskSeverity } from './core/risks.js'
export type { SignatureReport, SignatureStatus, SignerInfo } from './core/signature.js'
export type { GraphReport, GraphNode, GraphEdge, GraphNodeKind, GraphEdgeKind } from './core/graph.js'
export type { ChangelogReport, JarStructureDiff } from './core/changelog.js'
export type { GradleReport } from './core/gradle.js'
export type { ClassCode, MethodCode, ResolvedPool } from './core/code-reader.js'
