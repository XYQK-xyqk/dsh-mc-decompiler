/**
 * Plugin configuration (`cordis.yml` / bundle patch `config:`).
 *
 * Every field has a default so the plugin works with `config: {}`. Paths are
 * optional: when left empty the tool falls back to its documented lookup
 * order (tool argument, environment variable, `vendor/`, PATH).
 */

import Schema from '@deepseek-ai/schemastery'

export interface PluginConfig {
  /** Java executable used for every Vineflower run. Empty = auto-detect. */
  javaPath: string
  /** Vineflower jar. Empty = auto-detect (`vendor/vineflower.jar`, env, ...). */
  vineflowerPath: string
  /** Base directory for relative `outputDir` arguments. Empty = process cwd. */
  outputRoot: string
  /** Vineflower `--thread-count`. */
  threads: number
  /** Default per-run timeout, in milliseconds. */
  timeoutMs: number
  /** JVM `-Xmx` for the decompiler. 0 leaves the JVM default in place. */
  maxHeapMb: number
  /** Copy non-class resources into the output (off by default). */
  includeResources: boolean
  /** Lines of Vineflower output kept in the report. */
  logLines: number
  /** Mapping cache directory. Empty = `~/.dsh/cache/dsh-mc-decompiler/mappings`. */
  cacheDir: string
  /** Delete cached mapping files older than this many days. 0 disables age-based pruning. */
  cacheMaxAgeDays: number
  /** Soft cap for the whole mapping cache, in MB. Oldest files are pruned first. */
  cacheMaxMb: number
  /** Refuse jars larger than this, in MB. 0 disables the guard. */
  maxJarMb: number
  /** Decompiler backend used when the call does not name one. */
  decompiler: 'auto' | 'vineflower' | 'fernflower' | 'cfr' | 'procyon'
  /** Fernflower jar (empty = env/vendor lookup). */
  fernflowerPath: string
  /** CFR jar (empty = env/vendor lookup). */
  cfrPath: string
  /** Procyon jar (empty = env/vendor lookup). */
  procyonPath: string
  /** Directory holding Minecraft version jars. Empty = scan the usual `.minecraft/versions`. */
  minecraftJarsDir: string
  /** Mount matching Minecraft jars as `-e` classpath entries automatically. */
  autoMountVanilla: boolean
  /** Allow downloading the vanilla client jar from Mojang when no local copy exists. */
  downloadVanillaJar: boolean
  /** Task cache directory. Empty = `~/.dsh/cache/dsh-mc-decompiler/tasks`. */
  taskCacheDir: string
  /** Delete cached task results older than this many days. 0 disables age pruning. */
  taskCacheMaxAgeDays: number
  /** Soft cap for the task cache, in MB. */
  taskCacheMaxMb: number
  /** Batch queue concurrency. */
  batchConcurrency: number
  /** Append-only compliance/audit log. Empty = `~/.dsh/cache/dsh-mc-decompiler/audit.jsonl`. */
  auditLogPath: string
  /** Rotate the compliance log once it passes this size (megabytes). */
  auditLogMaxMb: number
  /** JSONL file holding one line per finished run (history listing). */
  historyLogPath: string
  /** Replacement text for the copyright notice in every report. Empty = built-in. */
  copyrightNotice: string
  /** Authoring module (second tool) toggle. */
  enableAuthoring: boolean
  /** Maintenance toolkit (third tool) toggle. */
  enableToolkit: boolean
  /** Static audit module (fourth tool) toggle. */
  enableAudit: boolean
  /** Forward mod-development module (fifth tool) toggle. */
  enableForward: boolean
  /** Cross-library bridge module (sixth tool) toggle. */
  enableBridge: boolean
  /** Workspace memory module (seventh tool) toggle. */
  enableWorkspace: boolean
  /** Deep static-analysis modes inside the audit tool (prog analysis group) toggle. */
  enableDeepAnalysis: boolean
  /** Engineering modes inside the forward tool (build/CI/API/docs group) toggle. */
  enableEngineering: boolean
  /** v4.0.0: inject the intent-routing guide into the system prompt and enable the workspace route action. */
  enableIntentRouting: boolean
  /** Glob-ish patterns for classes/resources that must be skipped (com/example/**, *.accesswidener). */
  excludePatterns: string[]
  /** Refuse to read a single archive entry larger than this many MB (0 disables the guard). */
  maxEntryMb: number
  /** Maximum number of decompiler processes allowed to run at the same time. */
  maxConcurrentTasks: number
  /** Generate a small Gradle project next to a successful directory decompile. */
  generateGradleProject: boolean
}

export const DEFAULT_CONFIG: PluginConfig = {
  javaPath: '',
  vineflowerPath: '',
  outputRoot: '',
  threads: 4,
  timeoutMs: 300_000,
  maxHeapMb: 2048,
  includeResources: false,
  logLines: 40,
  cacheDir: '',
  cacheMaxAgeDays: 30,
  cacheMaxMb: 512,
  maxJarMb: 2048,
  decompiler: 'auto',
  fernflowerPath: '',
  cfrPath: '',
  procyonPath: '',
  minecraftJarsDir: '',
  autoMountVanilla: true,
  downloadVanillaJar: false,
  taskCacheDir: '',
  taskCacheMaxAgeDays: 14,
  taskCacheMaxMb: 4096,
  batchConcurrency: 1,
  auditLogPath: '',
  auditLogMaxMb: 10,
  historyLogPath: '',
  copyrightNotice: '',
  enableAuthoring: true,
  enableToolkit: true,
  enableAudit: true,
  enableForward: true,
  enableBridge: true,
  enableWorkspace: true,
  enableDeepAnalysis: true,
  enableEngineering: true,
  enableIntentRouting: true,
  excludePatterns: [],
  maxEntryMb: 64,
  maxConcurrentTasks: 2,
  generateGradleProject: true,
}

export const Config = Schema.object({
  javaPath: Schema.string()
    .default('')
    .description('Java 17+ executable (e.g. C:/Program Files/Eclipse Adoptium/jdk-21/bin/java.exe). Empty = auto-detect via javaPath argument, JAVA_HOME, then PATH.'),
  vineflowerPath: Schema.string()
    .default('')
    .description('Path to vineflower.jar (1.12.0). Empty = auto-detect via vineflowerPath argument, DSH_VINEFLOWER_JAR, <plugin>/vendor/vineflower.jar, cwd, then ~/.dsh/tools/vineflower.jar.'),
  outputRoot: Schema.string()
    .default('')
    .description('Base directory that relative outputDir values resolve against. Empty = the session working directory.'),
  threads: Schema.natural()
    .default(4)
    .min(1)
    .max(32)
    .description('Vineflower --thread-count. Lower it if the machine runs out of memory.'),
  timeoutMs: Schema.natural()
    .default(300_000)
    .min(10_000)
    .max(3_600_000)
    .description('Default decompile timeout in milliseconds (default 5 minutes).'),
  maxHeapMb: Schema.natural()
    .default(2048)
    .min(0)
    .max(65_536)
    .description('JVM heap (-Xmx) in MB for the decompiler. 0 keeps the JVM default.'),
  includeResources: Schema.boolean()
    .default(false)
    .description('Copy non-class files (assets, lang, models) into the output directory.'),
  logLines: Schema.natural()
    .default(40)
    .min(5)
    .max(200)
    .description('How many trailing Vineflower log lines to keep in the report.'),
  cacheDir: Schema.string()
    .default('')
    .description('Directory for downloaded mapping files. Empty = ~/.dsh/cache/dsh-mc-decompiler/mappings.'),
  cacheMaxAgeDays: Schema.natural()
    .default(30)
    .min(0)
    .max(3650)
    .description('Prune cached mappings not touched for this many days (0 = keep forever).'),
  cacheMaxMb: Schema.natural()
    .default(512)
    .min(0)
    .max(65_536)
    .description('Soft size cap for the mapping cache in MB; oldest files are pruned first (0 = no cap).'),
  maxJarMb: Schema.natural()
    .default(2048)
    .min(0)
    .max(262_144)
    .description('Refuse jars larger than this many MB before hashing or parsing (0 = no guard).'),
  decompiler: Schema.union(['auto', 'vineflower', 'fernflower', 'cfr', 'procyon'])
    .default('auto')
    .description('Backend used when the call does not pass `decompiler`. auto = Vineflower when available, else the first installed backend.'),
  fernflowerPath: Schema.string()
    .default('')
    .description('Fernflower jar. Empty = DSH_FERNFLOWER_JAR / FERNFLOWER_JAR, <plugin>/vendor/fernflower.jar, ./fernflower.jar.'),
  cfrPath: Schema.string()
    .default('')
    .description('CFR jar. Empty = DSH_CFR_JAR / CFR_JAR, <plugin>/vendor/cfr.jar, ./cfr.jar.'),
  procyonPath: Schema.string()
    .default('')
    .description('Procyon decompiler jar. Empty = DSH_PROCYON_JAR / PROCYON_JAR, <plugin>/vendor/procyon.jar, ./procyon.jar.'),
  minecraftJarsDir: Schema.string()
    .default('')
    .description('Directory containing Minecraft version jars (e.g. .../.minecraft/versions). Empty = scan the usual .minecraft locations.'),
  autoMountVanilla: Schema.boolean()
    .default(true)
    .description('Pass matching Minecraft jars as `-e` classpath entries so missing vanilla classes resolve.'),
  downloadVanillaJar: Schema.boolean()
    .default(false)
    .description('Download the vanilla client jar from Mojang when no local copy exists (large download; off by default).'),
  taskCacheDir: Schema.string()
    .default('')
    .description('Task result cache. Empty = ~/.dsh/cache/dsh-mc-decompiler/tasks.'),
  taskCacheMaxAgeDays: Schema.natural()
    .default(14)
    .min(0)
    .max(3650)
    .description('Prune task cache entries older than this many days (0 = keep forever).'),
  taskCacheMaxMb: Schema.natural()
    .default(4096)
    .min(0)
    .max(262_144)
    .description('Soft size cap for the task cache in MB; oldest entries are pruned first (0 = no cap).'),
  batchConcurrency: Schema.natural()
    .default(1)
    .min(1)
    .max(8)
    .description('How many batch jobs the background worker may run at once.'),
  auditLogPath: Schema.string()
    .default('')
    .description('Append-only JSONL compliance log. Empty = ~/.dsh/logs/dsh-mc-decompiler/audit.jsonl.'),
  auditLogMaxMb: Schema.number()
    .min(1)
    .max(1024)
    .default(10)
    .description('Rotate the compliance log once it passes this size in megabytes; the previous generations are kept as audit.jsonl.1 … .5.'),
  copyrightNotice: Schema.string()
    .default('')
    .description('Replace the copyright notice carried by every report (e.g. your own legal wording). Empty = the built-in notice.'),
  enableAuthoring: Schema.boolean()
    .default(true)
    .description('Register the author_mc_mod_code tool (Forge/NeoForge mod scaffolding, snippets, checks, docs). Set false to disable the authoring module.'),
  enableToolkit: Schema.boolean()
    .default(true)
    .description('Register the mc_mod_toolkit tool (migration, assets, logs, formatting, pack checks, dependency graphs). Set false to disable the maintenance toolkit.'),
  enableAudit: Schema.boolean()
    .default(true)
    .description('Register the mc_mod_audit tool (obfuscation, strings, native, reflection, rules, bytecode diff, risk report, class loaders). Set false to disable the audit module.'),
  enableForward: Schema.boolean()
    .default(true)
    .description('Register the mc_mod_forward tool (translation, JEI/EMI, datapacks, config, dependency checks, update checks, multiloader scaffold, release preflight). Set false to disable the forward module.'),
  enableBridge: Schema.boolean()
    .default(true)
    .description('Register the mc_mod_bridge tool (decompiled-class cleanup, cross-library search, audit-to-authoring rules). Set false to disable the bridge module.'),
  enableWorkspace: Schema.boolean()
    .default(true)
    .description('Register the mc_mod_workspace tool (named workspaces, resolved call context, failure reasoning chains). Set false to disable the workspace module.'),
  enableDeepAnalysis: Schema.boolean()
    .default(true)
    .description('Enable the deep static-analysis modes of mc_mod_audit (taint-flow, flatten-recover, reachability, impl-graph, bytecode-rules, encrypted-constants). Set false to keep only the original audit modes.'),
  enableEngineering: Schema.boolean()
    .default(true)
    .description('Enable the engineering modes of mc_mod_forward (build-matrix, ci-pipeline, semver, split-modules, api-compat, mkdocs, refactor-patch, cross-platform-precheck). Set false to keep only the original forward modes.'),
  enableIntentRouting: Schema.boolean()
    .default(true)
    .description('v4.0.0: inject the intent-routing guide into the system prompt and enable the mc_mod_workspace action="route" intent router. Set false to turn the router off.'),
  historyLogPath: Schema.string()
    .default('')
    .description('JSONL run history used by mode="history". Empty = ~/.dsh/cache/dsh-mc-decompiler/history.jsonl.'),
  excludePatterns: Schema.array(Schema.string())
    .default([])
    .description('Glob-ish blacklist applied to classes and resources (com/example/**, *.accesswidener). Skipped entries are reported, never written.'),
  maxEntryMb: Schema.natural()
    .default(64)
    .min(0)
    .max(4096)
    .description('Refuse to read a single archive entry larger than this many MB (0 disables the guard).'),
  maxConcurrentTasks: Schema.natural()
    .default(2)
    .min(1)
    .max(8)
    .description('Maximum number of decompiler processes allowed to run at once. Extra calls wait in a queue.'),
  generateGradleProject: Schema.boolean()
    .default(true)
    .description('After a successful directory decompile, write a small Gradle project so the sources open directly in an IDE.'),
})

/**
 * Accept a real array, or the comma/newline separated string people type into a
 * YAML block. A single string used to be dropped on the floor, which silently
 * disabled the blacklist, so splitting it is the safer reading.
 */
function asStringArray(value: unknown, fallback: string[]): string[] {
  if (typeof value === 'string') {
    return value
      .split(/[,\n]/)
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '')
  }
  if (!Array.isArray(value)) return fallback
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
}

function asNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number.parseInt(value, 10) : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value.trim() : fallback
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function asEnum<T extends string>(value: unknown, fallback: T, allowed: readonly T[]): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
}

/** Coerce a raw config object (validated or not) into `PluginConfig`. */
export function normalizeConfig(raw: unknown): PluginConfig {
  const source = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  return {
    javaPath: asString(source.javaPath, DEFAULT_CONFIG.javaPath),
    vineflowerPath: asString(source.vineflowerPath, DEFAULT_CONFIG.vineflowerPath),
    outputRoot: asString(source.outputRoot, DEFAULT_CONFIG.outputRoot),
    threads: asNumber(source.threads, DEFAULT_CONFIG.threads, 1, 32),
    timeoutMs: asNumber(source.timeoutMs, DEFAULT_CONFIG.timeoutMs, 10_000, 3_600_000),
    maxHeapMb: asNumber(source.maxHeapMb, DEFAULT_CONFIG.maxHeapMb, 0, 65_536),
    includeResources: asBoolean(source.includeResources, DEFAULT_CONFIG.includeResources),
    logLines: asNumber(source.logLines, DEFAULT_CONFIG.logLines, 5, 200),
    cacheDir: asString(source.cacheDir, DEFAULT_CONFIG.cacheDir),
    cacheMaxAgeDays: asNumber(source.cacheMaxAgeDays, DEFAULT_CONFIG.cacheMaxAgeDays, 0, 3650),
    cacheMaxMb: asNumber(source.cacheMaxMb, DEFAULT_CONFIG.cacheMaxMb, 0, 65_536),
    maxJarMb: asNumber(source.maxJarMb, DEFAULT_CONFIG.maxJarMb, 0, 262_144),
    decompiler: asEnum(source.decompiler, DEFAULT_CONFIG.decompiler, ['auto', 'vineflower', 'fernflower', 'cfr', 'procyon']),
    fernflowerPath: asString(source.fernflowerPath, DEFAULT_CONFIG.fernflowerPath),
    cfrPath: asString(source.cfrPath, DEFAULT_CONFIG.cfrPath),
    procyonPath: asString(source.procyonPath, DEFAULT_CONFIG.procyonPath),
    minecraftJarsDir: asString(source.minecraftJarsDir, DEFAULT_CONFIG.minecraftJarsDir),
    autoMountVanilla: asBoolean(source.autoMountVanilla, DEFAULT_CONFIG.autoMountVanilla),
    downloadVanillaJar: asBoolean(source.downloadVanillaJar, DEFAULT_CONFIG.downloadVanillaJar),
    taskCacheDir: asString(source.taskCacheDir, DEFAULT_CONFIG.taskCacheDir),
    taskCacheMaxAgeDays: asNumber(source.taskCacheMaxAgeDays, DEFAULT_CONFIG.taskCacheMaxAgeDays, 0, 3650),
    taskCacheMaxMb: asNumber(source.taskCacheMaxMb, DEFAULT_CONFIG.taskCacheMaxMb, 0, 262_144),
    batchConcurrency: asNumber(source.batchConcurrency, DEFAULT_CONFIG.batchConcurrency, 1, 8),
    auditLogPath: asString(source.auditLogPath, DEFAULT_CONFIG.auditLogPath),
    auditLogMaxMb: asNumber(source.auditLogMaxMb, DEFAULT_CONFIG.auditLogMaxMb, 1, 1024),
    historyLogPath: asString(source.historyLogPath, DEFAULT_CONFIG.historyLogPath),
    copyrightNotice: asString(source.copyrightNotice, DEFAULT_CONFIG.copyrightNotice),
    enableAuthoring: asBoolean(source.enableAuthoring, DEFAULT_CONFIG.enableAuthoring),
    enableToolkit: asBoolean(source.enableToolkit, DEFAULT_CONFIG.enableToolkit),
    enableAudit: asBoolean(source.enableAudit, DEFAULT_CONFIG.enableAudit),
    enableForward: asBoolean(source.enableForward, DEFAULT_CONFIG.enableForward),
    enableBridge: asBoolean(source.enableBridge, DEFAULT_CONFIG.enableBridge),
    enableWorkspace: asBoolean(source.enableWorkspace, DEFAULT_CONFIG.enableWorkspace),
    enableDeepAnalysis: asBoolean(source.enableDeepAnalysis, DEFAULT_CONFIG.enableDeepAnalysis),
    enableEngineering: asBoolean(source.enableEngineering, DEFAULT_CONFIG.enableEngineering),
    enableIntentRouting: asBoolean(source.enableIntentRouting, DEFAULT_CONFIG.enableIntentRouting),
    excludePatterns: asStringArray(source.excludePatterns, DEFAULT_CONFIG.excludePatterns),
    maxEntryMb: asNumber(source.maxEntryMb, DEFAULT_CONFIG.maxEntryMb, 0, 4096),
    maxConcurrentTasks: asNumber(source.maxConcurrentTasks, DEFAULT_CONFIG.maxConcurrentTasks, 1, 8),
    generateGradleProject: asBoolean(source.generateGradleProject, DEFAULT_CONFIG.generateGradleProject),
  }
}
