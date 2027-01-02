/**
 * Tool execution: the whole flow behind `decompile_mc_mod_jar`.
 *
 * Order matters and is deliberate:
 *   1. ownership gate (refuse before touching the filesystem),
 *   2. batch dispatch (queue work returns immediately),
 *   3. jar validation and inspection (cheap, works without Java),
 *   4. read-only modes (preflight / resources) that never need a JDK,
 *   5. environment resolution (Java + decompiler jar),
 *   6. the expensive decompile run (with vanilla classpath, cache and audit).
 *
 * `mode: "inspect"` stops after step 3, so a user can map a jar on a machine
 * with no JDK installed.
 */

import { cp, mkdir, readdir, rm, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { appendAudit, auditLogMaxBytes, configureAuditLog, resolveAuditPath } from '../core/audit.js'
import { resolveDecompiler } from '../core/backends.js'
import type { BatchExecutor } from '../core/batch.js'
import { cancelBatch, createBatch, locateBatchState, readBatch, recoverBatch, setBatchPaused, summarize } from '../core/batch.js'
import { prepareOutputDirectory, preparePackageDirectories, runBackend } from '../core/decompile.js'
import { diffSources } from '../core/diff.js'
import { detectJava } from '../core/env.js'
import { DecompileError } from '../core/errors.js'
import { detectLoader, hashFile, readModMetadata, summarizeJar } from '../core/loader.js'
import { loadMappings, remapClass, type MappingSource, type MappingTable } from '../core/mappings.js'
import { readDependencies } from '../core/dependencies.js'
import { describeEncryption, scanEncryption, shouldBlockDecompile } from '../core/encryption.js'
import { readHistory, resolveHistoryPath } from '../core/history.js'
import { buildMetadataView } from '../core/metadata-view.js'
import { describeMixins, extractMixins } from '../core/mixin.js'
import { analyzeMixins, describeMixinsDeep } from '../core/mixin-analysis.js'
import { formatListing } from '../core/bytecode.js'
import { readClassCode } from '../core/code-reader.js'
import { compileFilters } from '../core/filters.js'
import { withNestedJars, type NestedJarPayload } from '../core/nested-jars.js'
import { extractStrings, describeStrings } from '../core/strings.js'
import { scanRisks, describeRisks } from '../core/risks.js'
import { verifySignature } from '../core/signature.js'
import { buildClassGraph, describeGraph } from '../core/graph.js'
import { buildChangelog, describeChangelog } from '../core/changelog.js'
import { generateGradleProject, describeGradle } from '../core/gradle.js'
import { withConcurrencyLimit } from '../util/limit.js'
import { packageMod } from '../core/packaging.js'
import { slimSources } from '../core/slim.js'
import { exportUml } from '../core/uml.js'
import { scanPreflight } from '../core/preflight.js'
import {
  collectMinecraftVersionHints,
  isCoarseMinecraftVersionHint,
  parseMinecraftVersionConstraint,
  selectMinecraftVersion,
  type MinecraftVersionHint,
} from '../core/minecraft-version.js'
import { buildPreview, collectJavaFiles } from '../core/preview.js'
import { renameDecompiledSources, type RenameResult } from '../core/rename.js'
import { MAX_ENTRY_BYTES, describeResources, extractResources, type ResourceKind } from '../core/resources.js'
import { previewStructure, searchSources } from '../core/search.js'
import { pruneTaskCache, readTaskCache, taskCacheKey, writeTaskCache } from '../core/task-cache.js'
import { findVanillaJars } from '../core/vanilla.js'
import { ZipArchive, ZipArchivePool, type ZipOpenOptions } from '../core/zip.js'
import { toLossless } from '../util/json.js'
import { writeFile as writeText } from 'node:fs/promises'
import type { SignatureReport as ImportedSignatureReport } from '../core/signature.js'
import type { MixinAnalysisReport as ImportedMixinAnalysisReport } from '../core/mixin-analysis.js'
import type { RiskReport as ImportedRiskReport } from '../core/risks.js'
import type { ChangelogReport as ImportedChangelogReport } from '../core/changelog.js'
import { parseToolArgs, type DecompileToolArgs } from './schema.js'
import type { PluginConfig } from '../config.js'
import type {
  BatchSummary,
  DecompileReport,
  EnvProbe,
  JavaInfo,
  JarSummary,
  LoaderDetection,
  MappingSummary,
  MixinReport,
  ModMetadata,
  SourceSearchReport,
  StructureReport,
  DependencyReport,
  EncryptionReport,
  SlimReport,
  UmlReport,
  PackageReport,
  HistoryReport,
  NestedJarRunResult,
} from '../types.js'

export interface ExecuteContext {
  /** Session working directory; relative paths resolve against it. */
  cwd: string
  /** Installed package root (holds `vendor/vineflower.jar`). */
  pluginRoot: string
  config: PluginConfig
  signal?: AbortSignal
  /**
   * Open jars, shared for the length of one tool call.
   *
   * Set by `executeDecompileTool`; absent when a caller builds a context by hand
   * (tests), in which case every open is a plain `ZipArchive.open` that the site
   * closes itself. Borrowers never close what they borrow — see `borrowArchive`.
   */
  archives?: ZipArchivePool
}

/**
 * A jar opened through the call's pool, or a private one when there is no pool.
 *
 * `close()` is the whole point: a pooled archive is released once, by the pool, at
 * the end of the call, so the call site keeps its `finally { await close() }`
 * shape without closing a handle its neighbours still need.
 */
interface BorrowedArchive {
  archive: ZipArchive
  close: () => Promise<void>
}

async function borrowArchive(
  context: ExecuteContext,
  jarPath: string,
  options: ZipOpenOptions = {},
): Promise<BorrowedArchive> {
  const noop = async (): Promise<void> => undefined
  if (context.archives !== undefined) {
    return { archive: await context.archives.borrow(jarPath, options), close: noop }
  }
  const archive = await ZipArchive.open(jarPath, options)
  return { archive, close: () => archive.close() }
}

interface InspectedJar {
  summary: JarSummary
  loader: LoaderDetection
  metadata?: ModMetadata
  mixins: MixinReport
  /**
   * Every Minecraft-version hint the metadata carries, scored. Kept here so the
   * mapping download uses the same ranking the preflight report shows instead
   * of re-parsing one string with a regex.
   */
  versionHints: MinecraftVersionHint[]
}

/* -------------------------------------------------------------------------- */
/* helpers                                                                    */
/* -------------------------------------------------------------------------- */

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unitIndex]}`
}

function describeFailure(error: unknown): string {
  if (error instanceof DecompileError) {
    return `[${error.code}] ${error.message}${error.hint !== undefined ? ` — ${error.hint}` : ''}`
  }
  return error instanceof Error ? `[E_INTERNAL] ${error.message}` : `[E_INTERNAL] ${String(error)}`
}

const BATCH_MODES = new Set(['batch', 'batch-status', 'batch-control'])

/* -------------------------------------------------------------------------- */
/* execution                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Tool entry point.
 *
 * The Jar-in-Jar step lives here rather than inside the decompile flow: a
 * payload is a plain jar on disk, so replaying the whole call on it reuses the
 * cache, mappings, audit log and compliance rules unchanged, and the 1.5k-line
 * core flow stays as it was.
 */
export async function executeDecompileTool(rawArgs: unknown, context: ExecuteContext): Promise<DecompileReport> {
  // One pool per tool call, even when the context already carries one: a batch
  // child reuses its parent's context, and sharing that pool would hold every jar
  // in the batch open until the last job finished. Nested payloads are the case
  // that *does* share — they run inside this call and go through
  // `executeDecompileCore` directly.
  const archives = new ZipArchivePool()
  try {
    return await runDecompileTool(rawArgs, { ...context, archives })
  } finally {
    await archives.close()
  }
}

/**
 * Rebuild the raw tool-argument shape from parsed arguments for internal re-entry.
 * Parsed arguments keep v3.x-era field names for downstream consumers; those are
 * not accepted as input aliases in v5.0.0, so they must be mapped back to the
 * canonical target / compareTarget keys before calling executeDecompileCore again.
 */
function canonicalDecompileArgs(
  args: DecompileToolArgs,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const { jarPath, compareWith, notes: _notes, ...rest } = args
  const target = overrides.target ?? (jarPath === '' ? undefined : jarPath)
  return {
    ...rest,
    ...(target !== undefined ? { target } : {}),
    ...(compareWith !== undefined ? { compareTarget: compareWith } : {}),
    ...overrides,
  }
}

async function runDecompileTool(rawArgs: unknown, context: ExecuteContext): Promise<DecompileReport> {
  const args = parseToolArgsWithContext(rawArgs, context)
  let report: DecompileReport
  try {
    report = await executeDecompileCore(rawArgs, context)
  } catch (error) {
    if (args.includeNestedJars !== true) throw error
    // A Jar-in-Jar host has no classes of its own, so `decompile` legitimately
    // fails with "produced no files". The payloads are the whole point of the
    // call, so report the host facts and carry on instead of giving up — but
    // only when the host really is class-free; a normal jar must surface its
    // own failure instead of hiding it behind the payload runs.
    report = await executeDecompileCore(
      canonicalDecompileArgs(args, { mode: 'inspect', outputFormat: 'directory', includeNestedJars: false }),
      context,
    )
    if ((report.jar?.classCount ?? 0) > 0) throw error
    report.mode = args.mode
    report.warnings.push(`Parent ${args.mode} failed (${describeFailure(error)}); continuing with the Jar-in-Jar payloads.`)
  }
  if (args.includeNestedJars !== true) return report
  // Queues and the history log describe the parent call only; there is no
  // single jar to fan out from.
  if (BATCH_MODES.has(args.mode) || args.mode === 'history') return report
  if (args.jarPath === undefined || report.jar === undefined) return report

  const { archive, close } = await borrowArchive(context, args.jarPath)
  try {
    const outcome = await withNestedJars(
      archive,
      {
        filter: args.nestedJarFilter,
        allowAnyJarWhenEmpty: report.jar.classCount === 0,
        parentDir: report.output === undefined ? undefined : path.dirname(report.output.directory),
      },
      async (payloads) => {
        const results: NestedJarRunResult[] = []
        for (const payload of payloads) {
          results.push(await runNestedPayload(payload, args, context, report))
        }
        return results
      },
    )
    const nested = outcome.nestedJarResults ?? []
    // A filter that excludes 44 of 45 payloads is a choice, not 44 problems: one
    // line says what happened. Size and count limits keep per-entry detail,
    // because each of those entries was picked and then dropped.
    const skipped = outcome.selection.skipped
    const filtered = skipped.filter((skip) => /filtered out by nestedJarFilter/.test(skip.reason))
    const limited = skipped.filter((skip) => !/filtered out by nestedJarFilter/.test(skip.reason))
    if (filtered.length > 0) {
      report.warnings.push(
        `nested: ${filtered.length} payload(s) skipped — filtered out by nestedJarFilter (${outcome.selection.payloads.length} selected).`,
      )
    }
    for (const skip of limited.slice(0, 3)) report.warnings.push(`nested: ${skip.entry} skipped — ${skip.reason}`)
    if (limited.length > 3) {
      report.warnings.push(`nested: ${limited.length - 3} more payload(s) skipped by the size or count limit.`)
    }
    for (const warning of outcome.selection.warnings) report.warnings.push(`nested: ${warning}`)
    if (nested.length === 0) return report

    report.nestedJarResults = nested
    // A report is "ok" only when something actually succeeded.
    if (nested.every((item) => !item.ok)) report.ok = false
    // The parent-only advice below is now wrong: the payloads were analysed.
    report.warnings = report.warnings.filter(
      (warning) =>
        !warning.includes('Extract one and decompile it separately') &&
        !warning.startsWith('The jar contains no .class entries;'),
    )
    // The payloads were analysed, so the parent-only "pass includeNestedJars: true"
    // advice is stale as well.
    if (report.notes !== undefined) report.notes = report.notes.filter((note) => !note.includes('includeNestedJars: true'))
    report.nextSteps = report.nextSteps.filter((step) => !step.includes('includeNestedJars: true'))
    const analysed = nested.filter((item) => item.ok).length
    const failed = nested.length - analysed
    const details = nested
      .slice(0, 4)
      .map((item) => `${item.fileName}${item.classCount === undefined ? '' : ` (${item.classCount} classes)`}`)
      .join(', ')
    report.nextSteps.unshift(
      `Jar-in-Jar: analysed ${analysed} payload(s)${failed > 0 ? `, ${failed} failed` : ''} — ${details}${nested.length > 4 ? ', …' : ''}.`,
    )
    if (args.mode === 'decompile') {
      report.nextSteps.unshift(
        `Nested sources are next to the parent output (one subdirectory per payload); re-run without includeNestedJars to decompile only the parent.`,
      )
    }
    return report
  } finally {
    await close()
  }
}

/** Replay the current call on one extracted payload. Never throws. */
async function runNestedPayload(
  payload: NestedJarPayload,
  args: DecompileToolArgs,
  context: ExecuteContext,
  parent: DecompileReport,
): Promise<NestedJarRunResult> {
  const base: NestedJarRunResult = {
    entry: payload.entry,
    fileName: payload.fileName,
    sizeBytes: payload.sizeBytes,
    sha256: payload.sha256,
    mode: args.mode,
    ok: false,
    warnings: [],
  }
  const stem = payload.fileName.replace(/\.jar$/i, '')
  const childArgs: Record<string, unknown> = canonicalDecompileArgs(args, {
    target: payload.path,
    includeNestedJars: false,
  })
  if (args.mode === 'decompile') {
    const baseDir = parent.output?.directory ?? args.outputDir
    if (baseDir === undefined) {
      return { ...base, error: 'no output directory could be resolved for this payload' }
    }
    if (args.outputFormat === 'jar') {
      const parentName = path.basename(baseDir).replace(/\.jar$/i, '')
      childArgs.outputDir = path.join(path.dirname(baseDir), `${parentName}-nested`, `${stem}.jar`)
    } else {
      childArgs.outputDir = path.join(baseDir, stem)
    }
  }
  try {
    const child = await executeDecompileCore(childArgs, context)
    return {
      ...base,
      mode: child.mode,
      ok: child.ok,
      classCount: child.jar?.classCount,
      outputDir: child.output?.directory,
      filesWritten: child.output?.filesWritten,
      warnings: child.warnings.slice(0, 5),
    }
  } catch (error) {
    return { ...base, error: describeFailure(error) }
  }
}

async function executeDecompileCore(rawArgs: unknown, context: ExecuteContext): Promise<DecompileReport> {
  const args = parseToolArgsWithContext(rawArgs, context)
  const warnings: string[] = []
  // Blacklist from config plus this call; every new reader below honours it.
  const excludePatterns: string[] = [...(context.config.excludePatterns ?? []), ...(args.exclude ?? [])]
  const excludeFilters = compileFilters(excludePatterns)
  const maxEntryBytes = context.config.maxEntryMb > 0 ? context.config.maxEntryMb * 1024 * 1024 : 0
  const auditPath = resolveAuditPath(context.config.auditLogPath)
  // Refresh the process-wide cap from config so a changed auditLogMaxMb applies
  // from this call on, without threading the value through every audit write.
  configureAuditLog(auditLogMaxBytes(context.config.auditLogMaxMb))

  if (BATCH_MODES.has(args.mode)) {
    return handleBatch(args, context, auditPath)
  }

  // ---- 0. history (no jar needed) ---------------------------------------
  if (args.mode === 'history') {
    const historyPath = resolveHistoryPath(context.config.historyLogPath)
    const history: HistoryReport = await readHistory(historyPath, args.historyLimit ?? 20)
    return toLossless({
      ok: true,
      mode: 'history',
      copyrightNotice: COPYRIGHT_NOTICE,
      history,
      warnings: history.total === 0 ? ['No runs have been recorded yet; history is written after each finished call.'] : [],
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: [
        `History file: ${history.path}`,
        'Set config historyLogPath to keep the log somewhere else.',
        'Run mode="decompile" to add a record.',
      ],
    })
  }

  // ---- 0b. source-tree diff (the primary target may be a directory) -------
  // `diff` compares two source trees; neither side has to be a jar. When the
  // primary target is already a source directory there is nothing to inspect
  // and no decompiler to run, so bypass the jar gate and go straight to the
  // two-tree comparison. Jar targets keep the original path below.
  if (args.mode === 'diff' && (await directoryExists(args.jarPath))) {
    return runDiffMode(args, context, warnings, auditPath)
  }

  // ---- 1. jar checks -----------------------------------------------------
  let jarStat
  try {
    jarStat = await stat(args.jarPath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    throw new DecompileError(
      'E_JAR_NOT_FOUND',
      code === 'ENOENT' ? `Jar not found: ${args.jarPath}` : `Cannot access ${args.jarPath}: ${code ?? String(error)}`,
      { hint: 'Pass an absolute path, or a path relative to the session working directory.', detail: { jarPath: args.jarPath } },
    )
  }

  if (!jarStat.isFile()) {
    throw new DecompileError('E_JAR_NOT_A_FILE', `Path is not a file: ${args.jarPath}`, {
      hint: 'Point target at the .jar file itself (including its file name).',
    })
  }

  if (!/\.jar$/i.test(args.jarPath)) {
    warnings.push(`"${path.basename(args.jarPath)}" does not end in .jar; continuing anyway.`)
  }
  if (jarStat.size < 512) {
    warnings.push(`Jar is only ${jarStat.size} bytes — it is probably a corrupted download.`)
  }
  if (context.config.maxJarMb > 0 && jarStat.size > context.config.maxJarMb * 1024 * 1024) {
    throw new DecompileError(
      'E_JAR_TOO_LARGE',
      `Jar is ${(jarStat.size / 1024 / 1024).toFixed(1)} MB, above the ${context.config.maxJarMb} MB limit: ${args.jarPath}`,
      {
        hint: 'Raise config maxJarMb (0 disables the guard) when the jar is legitimate, or trim the jar to the package you actually need.',
        detail: { sizeBytes: jarStat.size, maxJarMb: context.config.maxJarMb },
      },
    )
  }

  const sha256 = await hashFile(args.jarPath)

  // ---- 2. inspection -----------------------------------------------------
  let inspected: InspectedJar
  let classEntries: string[] = []
  let dependencies: DependencyReport | undefined
  let encryption: EncryptionReport | undefined
  // The entry cap travels with the mode: `resources` extracts against the 32 MiB
  // limit, so opening the inspection archive at the 16 MiB default would force a
  // second parse of the same file just to get a bigger cap.
  const inspectionOptions: ZipOpenOptions = args.mode === 'resources' ? { maxEntryBytes: MAX_ENTRY_BYTES } : {}
  const { archive, close } = await borrowArchive(context, args.jarPath, inspectionOptions)
  try {
    const summary = await summarizeJar(archive, args.jarPath, jarStat.size, sha256)
    classEntries = archive
      .filter((entry) => entry.name.toLowerCase().endsWith('.class'))
      .map((entry) => entry.name)
    const loader = await detectLoader(archive)
    const metadata = await readModMetadata(archive, loader.type)
    const mixins = await extractMixins(archive, metadata?.declaredMixinConfigs ?? [])
    const versionHints = await collectMinecraftVersionHints(archive)
    inspected = { summary, loader, metadata, mixins, versionHints }
    dependencies = await readDependencies(archive, loader.type)
  } finally {
    await close()
  }

  if (inspected.summary.classCount === 0) {
    const nested = inspected.summary.nestedJarCount
    warnings.push(
      nested > 0
        ? `The jar contains no .class entries of its own, but ${nested} nested jar(s) were found (JiJ payload). Extract one and decompile it separately, or pass includeNestedJars: true to run this mode over every payload.`
        : 'The jar contains no .class entries; there is nothing to decompile (resources-only jar or a source jar).',
    )
    /*
     * Fail here rather than in the backend. Vineflower exits 0 and writes
     * nothing when every entry is a resource, which surfaced as
     * "E_DECOMPILE_FAILED: Vineflower reported success but produced no files" —
     * a message that sends the reader looking for a broken project when the jar
     * simply carries no code of its own (every Fabric API release does this:
     * the classes live in the JiJ payloads). It also avoids downloading a
     * mapping table for a jar that has nothing to rename.
     *
     * Only `decompile` is preempted: `package` and `preview` never needed
     * classes from the host (packaging a JiJ host is a legitimate operation,
     * and preview reads a source tree the caller already has), so they keep
     * their previous behaviour.
     */
    if (args.mode === 'decompile') {
      throw new DecompileError('E_NO_CLASSES', 'The jar holds no .class entries of its own, so there is nothing to decompile.', {
        hint:
          nested > 0
            ? `It carries ${nested} Jar-in-Jar payload(s): pass includeNestedJars: true, or extract one payload and run the tool on it.`
            : 'Use mode="resources" to extract the assets, or point the tool at a jar that contains compiled classes.',
      })
    }
  }
  if (inspected.loader.type === 'unknown') {
    warnings.push('No Fabric/Quilt/Forge/NeoForge metadata was found; this may be a library jar or a nested payload.')
  }
  if (inspected.loader.confidence === 'low') {
    warnings.push(`Loader detection confidence is low (${inspected.loader.type}); check loader evidence in the report.`)
  }
  for (const note of inspected.metadata?.notes ?? []) warnings.push(`metadata: ${note}`)
  for (const warning of inspected.mixins.warnings) warnings.push(`mixin: ${warning}`)
  for (const note of dependencies?.notes ?? []) warnings.push(`dependencies: ${note}`)

  const baseReport = {
    mode: args.mode,
    copyrightNotice: COPYRIGHT_NOTICE,
    jar: inspected.summary,
    loader: inspected.loader,
    metadata: inspected.metadata,
  }

  // ---- 2b. preflight (read-only, no Java) --------------------------------
  if (args.mode === 'preflight') {
    const { archive: preflightArchive, close: closePreflight } = await borrowArchive(context, args.jarPath)
    let preflight
    try {
      encryption = await scanEncryption(preflightArchive, { signal: context.signal })
      preflight = await scanPreflight({
        summary: inspected.summary,
        loader: inspected.loader,
        metadata: inspected.metadata,
        mixins: inspected.mixins,
        archive: preflightArchive,
      })
    } finally {
      await closePreflight()
    }
    if (encryption !== undefined && shouldBlockDecompile(encryption)) {
      preflight.risks.push({
        level: 'high',
        code: 'ENCRYPTED_CLASSES',
        message: `${describeEncryption(encryption)} Decompiling this jar is blocked unless force:true is passed.`,
      })
      preflight.recommendation.push('Do not decompile this jar: its class files are encrypted or packed by a commercial protector.')
    }
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'preflight',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      preflight,
      encryption,
      dependencies,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildPreflightNextSteps(preflight),
    })
  }

  // ---- 2c. resources (read-only, no Java) --------------------------------
  if (args.mode === 'resources') {
    const outputDir = args.outputDir ?? path.join(context.cwd, 'resources', path.basename(args.jarPath, '.jar'))
    // Borrow with the cap extractResources counts against, otherwise entries between
    // the archive default (16 MiB) and the resource limit (32 MiB) throw inside
    // read() instead of being skipped. The inspection archive above already used
    // this cap in this mode, so the borrow hands back that parse.
    const { archive: resourceArchive, close: closeResources } = await borrowArchive(context, args.jarPath, {
      maxEntryBytes: MAX_ENTRY_BYTES,
    })
    let resources
    try {
      resources = await extractResources(args.jarPath, {
        outputDir,
        types: args.resourceTypes as ResourceKind[] | undefined,
        listOnly: args.listOnly === true,
        overwrite: args.overwrite === true,
        archive: resourceArchive,
        signal: context.signal,
      })
    } finally {
      await closeResources()
    }
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'resources',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
      outputDir: resources.outputDir === '' ? undefined : resources.outputDir,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      resources,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildResourcesNextSteps(resources),
    })
  }

  // ---- 2c1. v0.5.0 analysis modes (no Java required) ---------------------
  if (args.mode === 'signature') {
    const signature = await verifySignature(args.jarPath, {
      javaPath: args.javaPath ?? (context.config.javaPath === '' ? undefined : context.config.javaPath),
      signal: context.signal,
    })
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'signature',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      signature,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildSignatureNextSteps(signature),
    })
  }

  if (args.mode === 'mixin') {
    const { archive: mixinArchive, close: closeMixin } = await borrowArchive(context, args.jarPath)
    let mixinAnalysis
    try {
      mixinAnalysis = await analyzeMixins(mixinArchive, inspected.metadata?.declaredMixinConfigs ?? [], {
        exclude: excludePatterns,
        maxHooks: 2000,
        signal: context.signal,
      })
    } finally {
      await closeMixin()
    }
    const outputDir = args.outputDir
    let markdownPath: string | undefined
    if (outputDir !== undefined) {
      markdownPath = await writeMixinMarkdown(outputDir, mixinAnalysis)
    }
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'mixin',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      mixinAnalysis: markdownPath === undefined ? mixinAnalysis : { ...mixinAnalysis, markdownPath },
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildMixinNextSteps(mixinAnalysis, describeMixinsDeep(mixinAnalysis)),
    })
  }

  if (args.mode === 'bytecode') {
    const { archive: codeArchive, close: closeCode } = await borrowArchive(context, args.jarPath)
    let listing
    try {
      const classes = codeArchive
        .filter((entry) => entry.name.toLowerCase().endsWith('.class'))
        .map((entry) => entry.name)
        .filter((name) => !excludeFilters.matches(name))
        .sort()
      const wanted = args.className === undefined
        ? classes[0]
        : classes.find((name) => name.toLowerCase().includes(String(args.className).toLowerCase().replace(/\./g, '/')))
      if (wanted === undefined) {
        throw new DecompileError('E_BAD_ARGUMENT', 'mode="bytecode" needs a class that exists in the jar.', {
          hint: describeMissingClass(inspected.summary, args.className),
          detail: { className: args.className, classes: classes.slice(0, 20) },
        })
      }
      const entry = codeArchive.find(wanted)
      if (entry === undefined) {
        throw new DecompileError('E_JAR_INVALID', `Entry ${wanted} disappeared between listing and reading.`)
      }
      const buffer = await codeArchive.read(entry)
      const classCode = readClassCode(buffer)
      const formatted = formatListing(classCode, { maxInstructions: 4000 })
      let listingPath: string | undefined
      if (args.outputDir !== undefined) {
        await mkdir(args.outputDir, { recursive: true })
        listingPath = path.join(args.outputDir, `${classCode.name.replace(/\//g, '.')}.txt`)
        await writeText(listingPath, formatted.text)
      }
      listing = {
        className: classCode.name,
        methods: classCode.methods.length,
        methodsWithCode: classCode.methods.filter((method) => method.code !== undefined).length,
        instructionCount: classCode.methods.reduce((total, method) => total + (method.code === undefined ? 0 : 1), 0),
        text: formatted.text,
        listingPath,
        warnings: formatted.warnings,
      }
    } finally {
      await closeCode()
    }
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'bytecode',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
      outputDir: listing.listingPath,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      bytecode: listing,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: [`Read ${listing.className} method by method; pass className to focus on another class.`],
    })
  }

  if (args.mode === 'strings') {
    const stringsDir = args.outputDir ?? path.join(context.cwd, 'strings', path.basename(args.jarPath, '.jar'))
    const found = await extractStrings(args.jarPath, {
      minLength: args.minLength ?? 4,
      maxClassBytes: maxEntryBytes === 0 ? undefined : maxEntryBytes,
      exclude: excludePatterns,
      outputPath: path.join(stringsDir, 'strings'),
      signal: context.signal,
    })
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'strings',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
      outputDir: found.outputPath,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      strings: found,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: [describeStrings(found), 'Pass minLength to drop short literals; pass exclude to skip a package.'],
    })
  }

  if (args.mode === 'risks') {
    const riskReport = await scanRisks(args.jarPath, {
      exclude: excludePatterns,
      maxClassBytes: maxEntryBytes === 0 ? undefined : maxEntryBytes,
      minStringLength: args.minLength ?? 6,
      signal: context.signal,
    })
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'risks',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      risks: riskReport,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildRisksNextSteps(riskReport, describeRisks(riskReport)),
    })
  }

  if (args.mode === 'graph') {
    const graphDir = args.outputDir
    const graph = await buildClassGraph(args.jarPath, {
      outputDir: graphDir,
      title: inspected.metadata?.name ?? inspected.metadata?.modId,
      exclude: excludePatterns,
      signal: context.signal,
    })
    // v4.1 convergence: `uml` is absorbed into graph. The PlantUML/Markdown
    // inheritance view is emitted alongside the Mermaid class graph.
    const umlDir = args.outputDir ?? path.join(context.cwd, 'uml', path.basename(args.jarPath, '.jar'))
    let uml: UmlReport | undefined
    try {
      uml = await exportUml(args.jarPath, {
        outputDir: umlDir,
        format: args.umlFormat ?? 'both',
        title: inspected.metadata?.name ?? path.basename(args.jarPath, '.jar'),
        signal: context.signal,
      })
    } catch (error) {
      warnings.push(`UML view skipped: ${error instanceof Error ? error.message : String(error)}`)
    }
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'graph',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
      outputDir: graphDir,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      graph,
      ...(uml === undefined ? {} : { uml }),
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: [
        describeGraph(graph),
        'Paste the .mmd file into any Mermaid viewer, or open the .md outline.',
        ...(uml === undefined ? [] : buildUmlNextSteps(uml)),
      ],
    })
  }

  if (args.mode === 'changelog') {
    const changelogDir = args.outputDir
    const changelog = await buildChangelog(args.jarPath, {
      compareWith: args.compareWith,
      version: inspected.metadata?.version,
      outputDir: changelogDir,
      signal: context.signal,
    })
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'changelog',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
      outputDir: changelogDir,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      changelog,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildChangelogNextSteps(changelog, describeChangelog(changelog)),
    })
  }

  if (args.mode === 'gradle') {
    const gradle = await generateGradleProject(args.outputDir ?? path.join(context.cwd, 'gradle', path.basename(args.jarPath, '.jar')), {
      name: inspected.metadata?.name ?? inspected.metadata?.modId,
      version: inspected.metadata?.version,
      minecraftVersion: resolveMcVersion(args, inspected),
      loader: inspected.loader.type,
      overwrite: args.overwrite === true,
    })
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'gradle',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
      outputDir: gradle.projectDir,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      gradle,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: [describeGradle(gradle), 'Open the folder in IntelliJ IDEA as a Gradle project.'],
    })
  }

  // ---- 2c2. dependencies (read-only) ------------------------------------
  if (args.mode === 'dependencies') {
    const report = dependencies ?? { loader: inspected.loader.type, total: 0, required: 0, optional: 0, incompatible: 0, entries: [], notes: [] }
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'dependencies',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      dependencies: report,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildDependencyNextSteps(report),
    })
  }

  // ---- 2c3. metadata view (read-only) -----------------------------------
  if (args.mode === 'metadata') {
    const metadataDir = args.outputDir ?? path.join(context.cwd, 'metadata', path.basename(args.jarPath, '.jar'))
    const { archive: metadataArchive, close: closeMetadata } = await borrowArchive(context, args.jarPath)
    let metadataView
    try {
      metadataView = await buildMetadataView(metadataArchive, inspected.metadata, inspected.loader.type, {
        outputDir: metadataDir,
        signal: context.signal,
      })
    } finally {
      await closeMetadata()
    }
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'metadata',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
      outputDir: metadataDir,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      metadataView,
      encryption,
      dependencies,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildMetadataNextSteps(metadataView),
    })
  }

  // ---- 2c4. uml export ---------------------------------------------------
  if (args.mode === 'uml') {
    const umlDir = args.outputDir ?? path.join(context.cwd, 'uml', path.basename(args.jarPath, '.jar'))
    let uml: UmlReport
    try {
      uml = await exportUml(args.jarPath, {
        outputDir: umlDir,
        format: args.umlFormat ?? 'both',
        title: inspected.metadata?.name ?? path.basename(args.jarPath, '.jar'),
        signal: context.signal,
      })
    } catch (error) {
      throw enriched(withJijHint(error, inspected), inspected, warnings)
    }
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'uml',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
      outputDir: umlDir,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      uml,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildUmlNextSteps(uml),
    })
  }

  // ---- 2c5. layered package ---------------------------------------------
  if (args.mode === 'package') {
    const jarBase = path.basename(args.jarPath, '.jar')
    const candidateSources = args.outputDir !== undefined && args.outputDir !== '' ? args.outputDir : path.join(context.cwd, 'decompiled', jarBase)
    const sourcesDir = await directoryExists(candidateSources) ? candidateSources : undefined
    // The schema promises `<outputRoot>/packages/<jar-name>.zip`, so `outputDir`
    // decides where it lands; only an absent outputDir falls back to the cwd.
    const zipPath = args.packagePath ?? path.join(args.outputDir ?? context.cwd, 'packages', `${jarBase}.zip`)
    let packaged: PackageReport
    try {
      packaged = await packageMod({
        jarPath: args.jarPath,
        sourcesDir,
        outputPath: zipPath,
        includeResources: args.includeResources !== false,
        signal: context.signal,
      })
    } catch (error) {
      throw enriched(error, inspected, warnings)
    }
    if (sourcesDir === undefined) {
      warnings.push(`No decompiled sources were found at ${candidateSources}; the package contains resources and metadata only.`)
    }
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'package',
      decision: 'allowed',
      jarPath: inspected.summary.path,
      sha256: inspected.summary.sha256,
      outputDir: zipPath,
    }, warnings)
    return toLossless({
      ok: true,
      ...baseReport,
      mixins: inspected.mixins,
      package: packaged,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildPackageNextSteps(packaged, sourcesDir !== undefined),
    })
  }

  // ---- 2d. diff (reads two source trees) --------------------------------
  if (args.mode === 'diff') {
    return runDiffMode(args, context, warnings, auditPath, inspected)
  }

  // ---- 3. environment ----------------------------------------------------
  const envOptions = {
    javaPath: args.javaPath,
    configJavaPath: context.config.javaPath,
    pluginRoot: context.pluginRoot,
    cwd: context.cwd,
  }

  let java: JavaInfo | undefined
  let javaError: unknown
  try {
    java = await detectJava(envOptions)
  } catch (error) {
    javaError = error
  }

  let decompilerError: unknown
  let decompiler!: Awaited<ReturnType<typeof resolveDecompiler>>
  try {
    decompiler = await resolveDecompiler({
      requested: args.decompiler ?? context.config.decompiler ?? 'auto',
      argumentPath: args.decompilerPath,
      config: {
        vineflowerPath: args.vineflowerPath ?? context.config.vineflowerPath,
        fernflowerPath: context.config.fernflowerPath,
        cfrPath: context.config.cfrPath,
        procyonPath: context.config.procyonPath,
      },
      pluginRoot: context.pluginRoot,
      cwd: context.cwd,
    })
  } catch (error) {
    decompilerError = error
  }

  const environment: EnvProbe = {
    java,
    // Kept for callers that read the Vineflower-specific field from older reports.
    vineflower: decompiler?.kind === 'vineflower'
      ? {
          path: decompiler.path,
          sizeBytes: decompiler.sizeBytes,
          version: decompiler.version,
          source: decompiler.source as unknown as NonNullable<EnvProbe['vineflower']>['source'],
          hasMainClass: decompiler.hasMainClass,
        }
      : undefined,
    decompiler: decompiler as unknown as EnvProbe['decompiler'],
    issues: [],
  }
  if (javaError !== undefined) environment.issues.push(describeFailure(javaError))
  if (decompilerError !== undefined) environment.issues.push(describeFailure(decompilerError))
  for (const issue of environment.issues) warnings.push(`environment: ${issue}`)

  // ---- 3b. mapping table (optional) --------------------------------------
  let mappingTable: MappingTable | undefined
  const mappingRequested = args.mappingsSource !== undefined || args.mappingsPath !== undefined
  if (mappingRequested && args.mode !== 'search' && args.mode !== 'preview') {
    try {
      const table = await loadMappingTable(args, inspected, context)
      mappingTable = table
      if (table !== undefined && table.warning !== undefined) warnings.push(`mappings: ${table.warning}`)
      if (table !== undefined && args.mcVersion === undefined) {
        const selected = selectMinecraftVersion(inspected.versionHints)
        if (selected !== undefined && isCoarseMinecraftVersionHint(selected.kind)) {
          warnings.push(
            `mappings: Minecraft ${selected.value} came from the constraint ${selected.constraint} in ${selected.source}, which is a bound rather than a target; members added after ${selected.value} keep their obfuscated names. Pass mcVersion to pin the game version.`,
          )
        }
      }
    } catch (error) {
      if (args.mode === 'structure') throw enriched(error, inspected, warnings)
      warnings.push(`mappings: ${describeFailure(error)} (deobfuscation skipped; the sources are still written)`)
    }
  }

  const mixins = mappingTable === undefined ? inspected.mixins : remapMixinTargets(inspected.mixins, mappingTable)

  if (args.mode === 'inspect') {
    return toLossless({
      ok: true,
      ...baseReport,
      mixins,
      environment,
      mappings: summarizeMapping(mappingTable, args),
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildInspectNextSteps(inspected, environment, args),
    })
  }

  if (args.mode === 'structure') {
    const structure = await previewStructure(args.jarPath, {
      className: args.className,
      limit: args.limit,
      mapping: mappingTable,
      signal: context.signal,
    })
    const jijOnly = structure.classes.length === 0 && inspected.summary.classCount === 0 && inspected.summary.nestedJarCount > 0
    return toLossless({
      ok: true,
      ...baseReport,
      mixins,
      environment,
      mappings: summarizeMapping(mappingTable, args),
      structure,
      warnings: [...warnings, ...structure.warnings],
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildStructureNextSteps(inspected, structure, args),
      ...(jijOnly ? { notes: [jijStructureNote(inspected.summary.nestedJarCount)] } : {}),
    })
  }

  if (args.mode === 'search') {
    const directory = args.outputDir
    if (directory === undefined) {
      throw new DecompileError('E_BAD_ARGUMENT', 'mode="search" needs an output directory; pass outputDir (the tree produced by mode="decompile").')
    }
    const search = await searchSources(directory, args.query as string, {
      regex: args.regex === true,
      caseSensitive: args.caseSensitive === true,
      pathFilter: args.pathFilter,
      signal: context.signal,
    })
    return toLossless({
      ok: true,
      ...baseReport,
      mixins,
      environment,
      search,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildSearchNextSteps(search, args),
    })
  }

  // ---- 3c. preview (needs a source tree) --------------------------------
  if (args.mode === 'preview') {
    const sourceDir = args.previewPath ?? args.outputDir
    if (sourceDir === undefined) {
      throw new DecompileError('E_BAD_ARGUMENT', 'mode="preview" needs previewPath (or outputDir) pointing at decompiled sources.')
    }
    const htmlTarget = args.outputDir !== undefined && /\.html?$/i.test(args.outputDir)
      ? args.outputDir
      : path.join(context.cwd, 'preview', `${path.basename(sourceDir)}.html`)
    const files = await collectJavaFiles(sourceDir, { maxFiles: args.previewMaxFiles ?? 40 })
    const preview = await buildPreview(files, {
      title: `${inspected.metadata?.name ?? path.basename(args.jarPath)} — sources`,
      outputPath: htmlTarget,
      maxFiles: args.previewMaxFiles ?? 40,
    })
    return toLossless({
      ok: true,
      ...baseReport,
      mixins,
      environment,
      preview,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: buildPreviewNextSteps(preview.htmlPath, preview.files),
    })
  }

  // ---- 4. decompile ------------------------------------------------------
  try {
    encryption = await scanJarEncryption(context, args.jarPath)
  } catch (error) {
    warnings.push(`encryption scan failed: ${describeFailure(error)}`)
  }
  if (shouldBlockDecompile(encryption) && args.force !== true) {
    throw new DecompileError(
      'E_JAR_PROTECTED',
      `Refusing to decompile: ${describeEncryption(encryption)}. ${args.jarPath}`,
      {
        hint:
          'The class files are encrypted or replaced by a packer stub, so the output would be partial or misleading. ' +
          'Run mode="preflight" to see the evidence, or pass force:true if you understand the result will be incomplete. ' +
          'Commercial protection schemes are out of scope for this tool.',
        detail: { encryption: encryption as unknown as Record<string, unknown> },
      },
    )
  }
  if (javaError !== undefined) {
    throw enriched(javaError, inspected, warnings)
  }
  if (decompilerError !== undefined) {
    throw enriched(decompilerError, inspected, warnings)
  }
  if (java === undefined || decompiler === undefined) {
    throw new DecompileError('E_INTERNAL', 'Environment resolution produced no usable Java/decompiler pair.')
  }

  const outputDir = args.outputDir
  if (outputDir === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'outputDir could not be resolved for decompile mode.')
  }

  // Vanilla classpath: without it the decompiler cannot resolve net.minecraft.*.
  const vanilla = context.config.autoMountVanilla
    ? await findVanillaJars(
        resolveMcVersion(args, inspected),
        { configDir: context.config.minecraftJarsDir, download: context.config.downloadVanillaJar, signal: context.signal },
      )
    : { jars: [], searched: [], warnings: [] }
  for (const warning of vanilla.warnings) warnings.push(`vanilla: ${warning}`)
  const extraLibs = [...new Set([...(args.extraLibs ?? []), ...vanilla.jars.map((hit) => hit.path)])]

  // Cache lookup happens before the expensive run, after the output target has
  // been validated so a cache hit cannot write into an occupied directory.
  const cacheDir = context.config.taskCacheDir.trim() === ''
    ? path.join(homedir(), '.dsh', 'cache', 'dsh-mc-decompiler', 'tasks')
    : context.config.taskCacheDir
  // Enforce the cache budget before reading it: without this the directory grows
  // with every jar ever decompiled, whatever taskCacheMaxAgeDays/MaxMb say.
  await pruneTaskCache(cacheDir, {
    maxAgeDays: context.config.taskCacheMaxAgeDays,
    maxBytes: context.config.taskCacheMaxMb > 0 ? context.config.taskCacheMaxMb * 1024 * 1024 : 0,
  }).catch(() => undefined)
  const cacheKey = taskCacheKey({
    sha256,
    mode: 'decompile',
    decompiler: decompiler.kind,
    // The backend name is not a build: a new vineflower jar produces different
    // sources from the same input, so its version belongs in the key.
    decompilerVersion: decompiler.version,
    outputFormat: args.outputFormat,
    mappingsSource: args.mappingsSource,
    // The source label and the class count are not enough: two mapping files can
    // parse into tables with the same counters, and `mappingsPath` itself is not
    // part of the key, so the digest of the text (plus `origin` for a table that
    // has none) is what tells them apart. Without it, pointing mappingsPath at a
    // different table of the same size silently restored the old rename output.
    mappingsDigest: mappingTable === undefined
      ? undefined
      : `${mappingTable.source}:${mappingTable.stats.classes}:${mappingTable.digest ?? mappingTable.origin}`,
    mcVersion: resolveMcVersion(args, inspected),
    only: args.only,
    rename: args.rename ?? true,
    renameContent: args.renameContent === true,
    rewriteMixinStrings: args.rewriteMixinStrings ?? 'auto',
    includeResources: args.includeResources === true,
    exclude: excludePatterns,
    extraLibs,
  })
  const cacheEnabled = args.useCache !== false && args.force !== true && args.outputFormat === 'directory'
  let cache: { enabled: boolean; hit: boolean; key?: string; reason?: string } = { enabled: cacheEnabled, hit: false, key: cacheKey }

  await prepareOutputTarget(outputDir, args.outputFormat, args.overwrite === true)

  if (cacheEnabled) {
    const hit = await readTaskCache(cacheDir, cacheKey)
    if (hit !== undefined) {
      try {
        await cp(hit.sourcesDir, outputDir, { recursive: true, force: true })
        const files = hit.meta.filesWritten ?? 0
        const bytes = hit.meta.bytes ?? 0
        cache = { enabled: true, hit: true, key: cacheKey }
        await recordAudit(auditPath, {
          ts: new Date().toISOString(),
          tool: 'decompile_mc_mod_jar',
          mode: 'decompile',
          decision: 'allowed',
          jarPath: inspected.summary.path,
          sha256: inspected.summary.sha256,
          decompiler: decompiler.kind,
          outputDir,
          note: `cache hit ${cacheKey}`,
        }, warnings)
        // The cache payload is "decompiled + renamed" only. Slim and the Gradle
        // scaffold are derived per call, so both run here exactly as they do on
        // the fresh path — skipping slim is what made `slim: true` a no-op as
        // soon as the entry was warm.
        const cachedSlim = args.slim === true && args.outputFormat === 'directory'
          ? await slimSources(outputDir, { signal: context.signal }).catch((error: unknown) => {
            warnings.push(`slim: ${describeFailure(error)} (the sources are complete, nothing was removed)`)
            return undefined
          })
          : undefined
        const cachedGradle = await generateGradleIfEnabled(args, inspected, outputDir, context.config, warnings)
        return toLossless({
          ok: true,
          ...baseReport,
          mixins,
          environment,
          decompiler: { kind: decompiler.kind, label: decompiler.label, path: decompiler.path, version: decompiler.version },
          vanilla: { mounted: vanilla.jars.map((hitJar) => hitJar.path), searched: vanilla.searched, warnings: vanilla.warnings },
          cache,
          slim: cachedSlim,
          gradle: cachedGradle,
          mappings: summarizeMapping(mappingTable, args, hit.meta.renamedFiles === undefined
            ? undefined
            : { renamedFiles: hit.meta.renamedFiles, rewrittenFiles: hit.meta.rewrittenFiles ?? 0, skipped: 0, removedDirectories: 0, samples: hit.meta.renameSamples ?? [], warnings: [] }),
          output: {
            directory: outputDir,
            filesWritten: files,
            totalBytes: bytes,
            durationMs: 0,
            exitCode: 0,
            timedOut: false,
            logTail: `Restored from task cache ${cacheKey}.`,
          },
          warnings,
          compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
          nextSteps: buildDecompileNextSteps(inspected, outputDir, files, bytes, args, '', undefined, mappingTable, decompiler.label),
        })
      } catch (error) {
        warnings.push(`cache: could not restore ${cacheKey} (${describeFailure(error)}); decompiling instead.`)
        cache = { enabled: true, hit: false, key: cacheKey, reason: 'restore-failed' }
      }
    }
  }

  if (args.outputFormat === 'directory' && (args.only?.length ?? 0) > 0) {
    await preparePackageDirectories(outputDir, classEntries)
  }

  if (context.signal?.aborted === true) {
    throw new DecompileError('E_CANCELLED', 'The call was cancelled before the decompiler started.')
  }

  const onlyClasses = (args.only ?? []).filter((name) => !excludeFilters.matches(`${name.replace(/\./g, '/')}.class`))
  if ((args.only?.length ?? 0) > 0 && onlyClasses.length === 0) {
    warnings.push('exclude: every class listed in "only" is on the blacklist; nothing will be decompiled.')
    return toLossless({
      ok: true,
      ...baseReport,
      mixins,
      environment,
      decompiler: { kind: decompiler.kind, label: decompiler.label, path: decompiler.path, version: decompiler.version },
      vanilla: { mounted: vanilla.jars.map((mountedJar) => mountedJar.path), searched: vanilla.searched, warnings: vanilla.warnings },
      cache: { enabled: false, hit: false, key: cacheKey, reason: 'blacklist-filtered' },
      output: { directory: outputDir, filesWritten: 0, totalBytes: 0, durationMs: 0, exitCode: 0, timedOut: false, logTail: 'Every requested class was on the blacklist; the decompiler was not started.' },
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: [
        'Remove the matching pattern from `exclude` (or the plugin setting `excludePatterns`) and run again.',
        'Use mode="inspect" without `only` to list the classes that are available.',
      ],
    })
  }

  let result
  try {
    result = await withConcurrencyLimit('decompile', context.config.maxConcurrentTasks, () => runBackend({
      java,
      backend: decompiler,
      jarPath: args.jarPath,
      outputDir,
      outputFormat: args.outputFormat,
      only: onlyClasses.length === 0 ? undefined : onlyClasses,
      extraLibs,
      threads: args.threads,
      includeResources: args.includeResources,
      maxHeapMb: args.maxHeapMb,
      timeoutMs: args.timeoutMs ?? context.config.timeoutMs,
      logLines: context.config.logLines,
      signal: context.signal,
    }))
  } catch (error) {
    throw enriched(withJijHint(error, inspected), inspected, warnings)
  }

  // ---- 5. deobfuscate the output ----------------------------------------
  let rename: RenameResult | undefined
  if (mappingTable !== undefined && args.outputFormat === 'directory' && args.rename !== false) {
    try {
      rename = await renameDecompiledSources(outputDir, mappingTable, {
        rewriteContent: args.renameContent === true,
        rewriteMixinStrings: args.rewriteMixinStrings,
        signal: context.signal,
      })
      warnings.push(...rename.warnings)
    } catch (error) {
      warnings.push(`rename: ${describeFailure(error)} (sources are complete, but named after the obfuscated classes)`)
    }
  }

  // Fill the cache before the steps below mutate `outputDir`: the payload is
  // "decompiled + renamed", which is the state every post-processing step starts
  // from. `slim` and the Gradle scaffold are re-derived on every call, so they
  // stay out of the key — and a cache hit has to run them too. Filling the cache
  // after them used to store a slimmed tree and the scaffold files as "sources",
  // so `slim: false` could restore a slimmed tree and `gradle: false` could
  // restore a Gradle project nobody asked for.
  if (cacheEnabled && args.outputFormat === 'directory') {
    try {
      await writeTaskCache(cacheDir, cacheKey, {
        sourcesDir: outputDir,
        meta: {
          sha256,
          mode: 'decompile',
          decompiler: decompiler.kind,
          decompilerVersion: decompiler.version,
          filesWritten: result.filesWritten,
          bytes: result.totalBytes,
          renamedFiles: rename?.renamedFiles,
          rewrittenFiles: rename?.rewrittenFiles,
          renameSamples: rename?.samples.slice(0, 5),
          options: {
            sha256,
            mode: 'decompile',
            decompiler: decompiler.kind,
            decompilerVersion: decompiler.version,
            outputFormat: args.outputFormat,
            mappingsSource: args.mappingsSource,
            mcVersion: resolveMcVersion(args, inspected),
            only: args.only,
            rename: args.rename ?? true,
            renameContent: args.renameContent === true,
            rewriteMixinStrings: args.rewriteMixinStrings ?? 'auto',
            includeResources: args.includeResources === true,
          },
        },
      })
    } catch (error) {
      warnings.push(`cache: could not store ${cacheKey} (${describeFailure(error)})`)
    }
  }

  // ---- 5b. slim the output ----------------------------------------------
  let slim: SlimReport | undefined
  if (args.slim === true && args.outputFormat === 'directory') {
    try {
      slim = await slimSources(outputDir, { signal: context.signal })
    } catch (error) {
      warnings.push(`slim: ${describeFailure(error)} (the sources are complete, nothing was removed)`)
    }
  }

  // ---- 5c. Gradle scaffold ----------------------------------------------
  const gradle = await generateGradleIfEnabled(args, inspected, outputDir, context.config, warnings)


  await recordAudit(auditPath, {
    ts: new Date().toISOString(),
    tool: 'decompile_mc_mod_jar',
    mode: 'decompile',
    decision: 'allowed',
    jarPath: inspected.summary.path,
    sha256: inspected.summary.sha256,
    decompiler: decompiler.kind,
    outputDir,
  }, warnings)

  return toLossless({
    ok: true,
    ...baseReport,
    mixins,
    environment,
    decompiler: { kind: decompiler.kind, label: decompiler.label, path: decompiler.path, version: decompiler.version },
    vanilla: { mounted: vanilla.jars.map((hit) => hit.path), searched: vanilla.searched, warnings: vanilla.warnings },
    cache,
    dependencies,
    encryption,
    slim,
    gradle,
    mappings: summarizeMapping(mappingTable, args, rename),
    output: {
      directory: outputDir,
      filesWritten: result.filesWritten,
      totalBytes: result.totalBytes,
      durationMs: result.durationMs,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      logTail: result.logTail,
    },
    warnings,
    compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
    nextSteps: buildDecompileNextSteps(
      inspected,
      outputDir,
      result.filesWritten,
      result.totalBytes,
      args,
      result.logTail,
      rename,
      mappingTable,
      decompiler.label,
    ),
  })
}

/* -------------------------------------------------------------------------- */
/* audit                                                                      */
/* -------------------------------------------------------------------------- */

async function recordAudit(
  logPath: string,
  entry: Parameters<typeof appendAudit>[1],
  warnings: string[],
): Promise<void> {
  try {
    await appendAudit(logPath, entry)
  } catch (error) {
    warnings.push(`compliance: could not append the audit log (${describeFailure(error)}); the run is unaffected.`)
  }
}

/* -------------------------------------------------------------------------- */
/* batch                                                                      */
/* -------------------------------------------------------------------------- */

/** Run one queued job by handing it to the ordinary decompile path. */
function batchExecutorFor(args: DecompileToolArgs, context: ExecuteContext): BatchExecutor {
  return async (job) => {
    const report = await executeDecompileTool(
      {
        iOwnTheRights: true,
        jarPath: job.jarPath,
        mode: 'decompile',
        outputDir: job.outputDir,
        overwrite: true,
        decompiler: job.decompiler ?? args.decompiler,
        mappingsSource: job.mappingsSource ?? args.mappingsSource,
        mcVersion: job.mcVersion ?? args.mcVersion,
        threads: args.threads,
        maxHeapMb: args.maxHeapMb,
        timeoutMs: args.timeoutMs,
      },
      context,
    )
    return { filesWritten: report.output?.filesWritten }
  }
}

async function handleBatch(args: DecompileToolArgs, context: ExecuteContext, auditPath: string): Promise<DecompileReport> {
  const outputRoot = args.outputDir ?? path.join(context.cwd, 'batches')
  const control = { cwd: context.cwd, outputRoot, batchDir: path.join(outputRoot, '.dsh-batches') }
  const warnings: string[] = []

  if (args.mode === 'batch') {
    const jarPaths = args.jobs ?? (args.jarPath === '' ? [] : [args.jarPath])
    const summary: BatchSummary = await createBatch({
      jarPaths,
      outputRoot,
      cwd: context.cwd,
      decompiler: args.decompiler,
      mappingsSource: args.mappingsSource,
      mcVersion: args.mcVersion,
      concurrency: args.batchConcurrency ?? context.config.batchConcurrency,
      executor: batchExecutorFor(args, context),
    })
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'batch',
      decision: 'allowed',
      outputDir: outputRoot,
      note: `${summary.total} job(s) queued (${summary.id})`,
    }, warnings)
    return toLossless({
      ok: true,
      mode: 'batch',
      copyrightNotice: COPYRIGHT_NOTICE,
      batch: summary,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: [
        `Queued ${summary.total} job(s) as ${summary.id}; state file: ${summary.statePath}.`,
        'Poll with mode="batch-status" and batchId; pause/resume/cancel with mode="batch-control".',
        'Each job writes to its own directory under the batch output root.',
      ],
    })
  }

  const batchId = args.batchId ?? args.jarPath
  if (args.mode === 'batch-status') {
    const state = await readBatch(locateBatchState(batchId, control))
    return toLossless({
      ok: true,
      mode: 'batch-status',
      copyrightNotice: COPYRIGHT_NOTICE,
      batch: summarize(state),
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: [
        `Batch ${state.id}: ${state.jobs.filter((job) => job.status === 'done').length}/${state.jobs.length} done, paused=${String(state.paused)}.`,
        'Use mode="batch-control" with batchAction="pause" | "resume" | "cancel" | "recover" to steer it.',
      ],
    })
  }

  const action = args.batchAction ?? 'status'
  if (action === 'status') {
    const state = await readBatch(locateBatchState(batchId, control))
    return toLossless({
      ok: true,
      mode: 'batch-control',
      copyrightNotice: COPYRIGHT_NOTICE,
      batch: summarize(state),
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      nextSteps: ['Status only; pass batchAction="pause" | "resume" | "cancel" | "recover" to change the queue.'],
    })
  }

  if (action === 'recover') {
    const recovery = await recoverBatch(batchId, { ...control, executor: batchExecutorFor(args, context) })
    await recordAudit(auditPath, {
      ts: new Date().toISOString(),
      tool: 'decompile_mc_mod_jar',
      mode: 'batch-control',
      decision: 'allowed',
      note: `recover ${recovery.summary.id} (${recovery.requeued.length} job(s) requeued)`,
    }, warnings)
    return toLossless({
      ok: true,
      mode: 'batch-control',
      copyrightNotice: COPYRIGHT_NOTICE,
      batch: recovery.summary,
      warnings,
      compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
      recovery: {
        requeued: recovery.requeued,
        kept: recovery.kept,
        jobs: recovery.jobs,
        started: recovery.started,
        reason: recovery.reason,
      },
      nextSteps: recovery.started
        ? [
          `${recovery.requeued.length} job(s) went back to pending and the queue is running again (${recovery.summary.pending} pending, ${recovery.summary.done} done).`,
          'Poll with mode="batch-status" and this batchId; no second mode="batch" call is needed.',
          'A job that already produced correct output can be left alone; re-running it overwrites its directory.',
        ]
        : [
          `${recovery.requeued.length} job(s) went back to pending, ${recovery.kept.length} kept their status, but no worker was started: ${recovery.reason ?? 'unknown reason'}.`,
          'Re-queue the returned jobs with mode="batch" and the same outputDir to run them.',
          'A job that already produced correct output can be left alone; re-running it overwrites its directory.',
        ],
    })
  }

  const summary = action === 'cancel'
    ? await cancelBatch(batchId, control)
    : await setBatchPaused(batchId, action === 'pause', control)
  await recordAudit(auditPath, {
    ts: new Date().toISOString(),
    tool: 'decompile_mc_mod_jar',
    mode: 'batch-control',
    decision: 'allowed',
    note: `${action} ${summary.id}`,
  }, warnings)
  return toLossless({
    ok: true,
    mode: 'batch-control',
    copyrightNotice: COPYRIGHT_NOTICE,
    batch: summary,
    warnings,
    compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
    nextSteps: [
      `Batch ${summary.id} is now ${summary.cancelledAll ? 'cancelled' : summary.paused ? 'paused' : 'running'}: ${summary.done}/${summary.total} done, ${summary.pending} pending, ${summary.failed} failed.`,
    ],
  })
}

/* -------------------------------------------------------------------------- */
/* mappings                                                                   */
/* -------------------------------------------------------------------------- */

const VERSION_IN_RANGE = /(\d+\.\d+(?:\.\d+)?)/

/** Prefer the explicit `mcVersion`, otherwise the first concrete version in the mod metadata. */
/** Write a Gradle scaffold next to the sources; used by both the fresh and the cache-hit paths. */
async function generateGradleIfEnabled(
  args: DecompileToolArgs,
  inspected: InspectedJar,
  outputDir: string,
  config: PluginConfig,
  warnings: string[],
): Promise<Awaited<ReturnType<typeof generateGradleProject>> | undefined> {
  if (args.outputFormat !== 'directory' || args.gradle === false || config.generateGradleProject !== true) return undefined
  try {
    const gradle = await generateGradleProject(outputDir, {
      name: inspected.metadata?.name ?? inspected.metadata?.modId,
      version: inspected.metadata?.version,
      minecraftVersion: resolveMcVersion(args, inspected),
      loader: inspected.loader.type,
    })
    if (gradle.skipped.length > 0) {
      warnings.push(`gradle: kept ${gradle.skipped.length} existing file(s) (${gradle.skipped.join(', ')})`)
    }
    return gradle
  } catch (error) {
    warnings.push(`gradle: ${describeFailure(error)} (the sources are complete, no project files were written)`)
    return undefined
  }
}

function resolveMcVersion(args: DecompileToolArgs, inspected: InspectedJar): string | undefined {
  if (args.mcVersion !== undefined) return args.mcVersion
  const selected = selectMinecraftVersion(inspected.versionHints)
  if (selected !== undefined) return selected.value
  // Metadata readers that predate the hint collector only fill
  // `metadata.minecraftVersion`; keep reading that as the last resort.
  const declared = inspected.metadata?.minecraftVersion
  if (declared === undefined) return undefined
  return selectMinecraftVersion(parseMinecraftVersionConstraint(declared, 'metadata'))?.value ?? VERSION_IN_RANGE.exec(declared)?.[1]
}

/** Mappings that match how the mod was compiled. */
function defaultMappingSource(loader: LoaderDetection): MappingSource {
  switch (loader.type) {
    case 'forge':
    case 'neoforge':
      return 'srg'
    case 'fabric':
    case 'quilt':
      return 'yarn'
    default:
      return 'mojang'
  }
}

interface LoadedMapping {
  table?: MappingTable
  error?: unknown
}

async function loadMappingTable(args: DecompileToolArgs, inspected: InspectedJar, context: ExecuteContext): Promise<MappingTable | undefined> {
  if (args.mappingsPath !== undefined) {
    return loadMappings({ source: 'file', path: args.mappingsPath, signal: context.signal })
  }
  const source = args.mappingsSource === undefined || args.mappingsSource === 'auto'
    ? defaultMappingSource(inspected.loader)
    : args.mappingsSource
  if (source === 'file') {
    throw new DecompileError('E_MAPPINGS_MISSING', 'mappingsSource "file" needs mappingsPath.', {
      hint: 'Point mappingsPath at a ProGuard .txt, .tsrg, .tiny or a zip/jar containing one.',
    })
  }
  const mcVersion = resolveMcVersion(args, inspected)
  if (mcVersion === undefined) {
    throw new DecompileError('E_MAPPINGS_MISSING', 'Cannot tell which Minecraft version to download mappings for.', {
      hint: 'Pass mcVersion (e.g. "1.20.1") or use mode="file" with a local mappingsPath.',
    })
  }
  return loadMappings({
    source,
    mcVersion,
    signal: context.signal,
    cacheDir: context.config.cacheDir.trim() === '' ? undefined : context.config.cacheDir,
    cacheMaxAgeDays: context.config.cacheMaxAgeDays,
    cacheMaxBytes: context.config.cacheMaxMb > 0 ? context.config.cacheMaxMb * 1024 * 1024 : 0,
  })
}

function summarizeMapping(table: MappingTable | undefined, _args: DecompileToolArgs, rename?: RenameResult): MappingSummary | undefined {
  if (table === undefined) return undefined
  return {
    source: table.source,
    format: table.format,
    mcVersion: table.mcVersion,
    origin: table.origin,
    classes: table.stats.classes,
    fields: table.stats.fields,
    methods: table.stats.methods,
    renamedFiles: rename?.renamedFiles,
    rewrittenFiles: rename?.rewrittenFiles,
    samples: rename?.samples,
    mixinStrings: rename?.mixinStrings,
  }
}

function remapMixinTargets(report: MixinReport, table: MappingTable): MixinReport {
  const targets = report.targets.map((target) => {
    const readable = remapClass(table, target.targetClass)
    return readable === undefined ? target : { ...target, targetClassReadable: readable }
  })
  return { ...report, targets }
}

function parseToolArgsWithContext(rawArgs: unknown, context: ExecuteContext): DecompileToolArgs {
  return parseToolArgs(rawArgs, {
    cwd: context.cwd,
    defaultOutputRoot: context.config.outputRoot,
    configThreads: context.config.threads,
    configTimeoutMs: context.config.timeoutMs,
    configMaxHeapMb: context.config.maxHeapMb,
    configIncludeResources: context.config.includeResources,
  })
}

/** Prepare a directory output, or a single .jar output file. */
async function prepareOutputTarget(target: string, format: 'directory' | 'jar', overwrite: boolean): Promise<void> {
  if (format === 'directory') {
    await prepareOutputDirectory(target, overwrite)
    return
  }

  let existing
  try {
    existing = await stat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new DecompileError('E_OUTPUT_NOT_WRITABLE', `Cannot inspect output jar ${target}: ${(error as Error).message}`)
    }
  }

  if (existing !== undefined) {
    if (existing.isDirectory()) {
      // A jar target must be a file. Older builds created a directory here, and
      // Vineflower then refused to write with a confusing saver exception, so an
      // empty leftover is cleared and a populated directory is refused by name.
      const entries = await readdir(target)
      if (entries.length > 0) {
        throw new DecompileError(
          'E_OUTPUT_EXISTS',
          `A directory holding ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} sits at the jar path: ${target}`,
          { hint: 'outputFormat "jar" writes one archive; remove that directory or pass another outputDir.' },
        )
      }
      await rm(target, { recursive: true, force: true })
    } else {
      if (!overwrite) {
        throw new DecompileError('E_OUTPUT_EXISTS', `Output jar already exists: ${target}`, {
          hint: 'Pass overwrite: true to replace it, or pick another outputDir.',
        })
      }
      try {
        await unlink(target)
      } catch (error) {
        throw new DecompileError('E_OUTPUT_NOT_WRITABLE', `Cannot replace ${target}: ${(error as Error).message}`)
      }
    }
  }

  try {
    await mkdir(path.dirname(target), { recursive: true })
  } catch (error) {
    throw new DecompileError('E_OUTPUT_NOT_WRITABLE', `Cannot create ${path.dirname(target)}: ${(error as Error).message}`)
  }
}

/* -------------------------------------------------------------------------- */
/* error enrichment                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The hint a "class not found" error carries. A JiJ-only host (Fabric API has 0
 * top-level classes and 45 payloads) has no class to name at all, so telling the
 * caller to "pass className" hides the only move that works.
 */
function describeMissingClass(summary: JarSummary, className: string | undefined): string {
  if (summary.classCount > 0) {
    return className === undefined ? 'Pass className (dot or slash form).' : `No class matched "${className}".`
  }
  if (summary.nestedJarCount > 0) {
    return (
      `This jar holds no classes of its own: ${summary.nestedJarCount} Jar-in-Jar payload(s) hold the code. ` +
      'Extract one payload and run the tool on that file, or pass includeNestedJars: true.'
    )
  }
  return 'This jar holds no .class entries at all (resources-only jar or a source jar).'
}

/**
 * Give a class-free JiJ host the one hint that explains its error. A hint that
 * was already there keeps its place and the JiJ sentence follows it; cancellation
 * and timeout stay untouched, because they say nothing about the jar's shape.
 */
function withJijHint(error: unknown, inspected: InspectedJar): unknown {
  if (!(error instanceof DecompileError)) return error
  if (error.code === 'E_CANCELLED' || error.code === 'E_DECOMPILE_TIMEOUT') return error
  if (inspected.summary.classCount !== 0 || inspected.summary.nestedJarCount === 0) return error
  const jij =
    `This jar holds no classes of its own: ${inspected.summary.nestedJarCount} Jar-in-Jar payload(s) hold the code. ` +
    'Pass includeNestedJars: true, or extract one payload and run the tool on it.'
  // A backend hint written for ordinary jars ("check that `only` matches a class")
  // is not wrong, just beside the point here, so it keeps its place and the JiJ
  // sentence follows it.
  const hint = error.hint === undefined ? jij : `${error.hint} ${jij}`
  return new DecompileError(error.code, error.message, { hint, detail: error.detail, cause: error })
}

/**
 * Add the already-collected jar/environment facts to a failure.
 *
 * The model sees one error string; making it carry "which jar, which java,
 * which decompiler" turns a retry into a targeted fix instead of a guess.
 */
function enriched(error: unknown, inspected: InspectedJar, warnings: string[]): DecompileError {
  const failure = error instanceof DecompileError ? error : new DecompileError('E_INTERNAL', (error as Error)?.message ?? String(error))
  const contextLines = [
    `jar: ${inspected.summary.path}`,
    `loader: ${inspected.loader.type} (${inspected.loader.confidence})`,
    `mod: ${inspected.metadata?.modId ?? 'unknown'}${inspected.metadata?.minecraftVersion ? ` / MC ${inspected.metadata.minecraftVersion}` : ''}`,
    `classes: ${inspected.summary.classCount}`,
  ]
  const detail = { ...(failure.detail ?? {}), jar: inspected.summary.path, loader: inspected.loader.type }
  const prior = warnings.length > 0 ? `\n\nWarnings:\n${warnings.slice(-4).join('\n')}` : ''
  return new DecompileError(failure.code, `${failure.message}\n\n${contextLines.join('\n')}${prior}`, {
    hint: failure.hint,
    detail,
    cause: failure,
  })
}

/* -------------------------------------------------------------------------- */
/* next steps                                                                 */
/* -------------------------------------------------------------------------- */

function buildPreflightNextSteps(report: NonNullable<DecompileReport['preflight']>): string[] {
  const steps = [
    `Preflight: ${report.classCount} class(es), loader=${report.loader}, obfuscation=${report.obfuscation.verdict} (${report.obfuscation.score}).`,
  ]
  if (report.inferredJavaVersion !== undefined) steps.push(`Class files target ${report.inferredJavaVersion}; use a JDK at least that new.`)
  if (report.mcVersionCandidates.length > 0) steps.push(`Minecraft version candidate(s): ${report.mcVersionCandidates.join(', ')}.`)
  if (report.risks.length > 0) steps.push(`${report.risks.length} risk(s) found; read the Preflight section before decompiling.`)
  steps.push(...report.recommendation.slice(0, 4))
  return steps
}

function buildResourcesNextSteps(report: NonNullable<DecompileReport['resources']>): string[] {
  const steps = [`Resources: ${describeResources(report)}.`]
  if (report.outputDir !== '') steps.push(`Extracted to ${report.outputDir}.`)
  if (report.truncated) steps.push('The entry list was truncated; narrow resourceTypes to see the rest.')
  return steps
}

function buildDiffNextSteps(report: NonNullable<DecompileReport['diff']>): string[] {
  const steps = [
    `Diff: ${report.filesCompared} file(s), +${report.added} added / -${report.removed} removed / ~${report.changed} changed / ${report.unchanged} unchanged.`,
  ]
  const top = report.entries.filter((entry) => entry.status === 'changed').slice(0, 4)
  if (top.length > 0) steps.push(`Most-changed files: ${top.map((entry) => `${entry.file} (+${entry.addedLines}/-${entry.removedLines})`).join(', ')}.`)
  if (report.htmlPath !== undefined) steps.push(`HTML report: ${report.htmlPath}.`)
  return steps
}

function buildPreviewNextSteps(htmlPath: string, files: number): string[] {
  return [`Preview: ${files} file(s) rendered into ${htmlPath}.`, 'Open the HTML in a browser; it is self-contained (no network needed).']
}

function buildInspectNextSteps(inspected: InspectedJar, environment: EnvProbe, args: DecompileToolArgs): string[] {
  const steps: string[] = []

  const modLabel = inspected.metadata?.modId !== undefined ? `${inspected.metadata.modId}` : path.basename(args.jarPath)
  steps.push(
    `Inspect only: ${inspected.summary.classCount} class(es), loader=${inspected.loader.type} (${inspected.loader.confidence}), mod=${modLabel}.`,
  )

  // A JiJ / multi-version jar keeps its classes inside `<name>.jar` entries, so
  // a plain inspect shows 0 classes and looks broken unless we say why.
  if (inspected.summary.classCount === 0 && inspected.summary.nestedJarCount > 0) {
    const listed = inspected.summary.nestedJars.slice(0, 3).join(', ')
    const more = inspected.summary.nestedJarCount > 3 ? `, +${inspected.summary.nestedJarCount - 3} more` : ''
    steps.push(
      `No top-level classes: ${inspected.summary.nestedJarCount} nested jar(s) hold them (${listed}${more}). Extract one and run the tool on that file.`,
    )
  }

  if (environment.issues.length === 0) {
    steps.push(`Environment ready: ${environment.java?.path} (Java ${environment.java?.major}), ${environment.decompiler?.label ?? 'decompiler'} ready. Re-run with mode="decompile" to write sources.`)
  } else {
    steps.push('Decompilation is blocked by the environment issues above; fix those first, then re-run with mode="decompile".')
  }

  if (inspected.metadata?.declaredMixinConfigs.length) {
    steps.push(`Declared mixin configs: ${inspected.metadata.declaredMixinConfigs.join(', ')}.`)
  }
  if (inspected.mixins.totalMixinClasses > 0) {
    steps.push(`Mixins: ${describeMixins(inspected.mixins)}.`)
  }
  return steps
}

function buildDecompileNextSteps(
  inspected: InspectedJar,
  outputDir: string,
  filesWritten: number,
  totalBytes: number,
  args: DecompileToolArgs,
  _logTail: string,
  rename?: RenameResult,
  mapping?: MappingTable,
  decompilerLabel?: string,
): string[] {
  const steps: string[] = []
  steps.push(`Wrote ${filesWritten} file(s), ${formatBytes(totalBytes)} into ${outputDir}${decompilerLabel === undefined ? '' : ` with ${decompilerLabel}`}.`)

  const entrypoints = inspected.metadata?.entrypoints
  if (entrypoints !== undefined) {
    const main = Object.entries(entrypoints)
      .flatMap(([kind, classes]) => classes.map((cls) => `${cls} (${kind})`))
      .slice(0, 4)
    if (main.length > 0) steps.push(`Start at entrypoint(s): ${main.join(', ')}.`)
  }
  if (inspected.metadata?.accessWidener !== undefined) {
    steps.push(`accessWidener: ${inspected.metadata.accessWidener} (widened members are visible in the sources).`)
  }
  if (mapping !== undefined && rename !== undefined) {
    steps.push(
      `Deobfuscation: ${rename.renamedFiles} file(s) renamed${rename.rewrittenFiles > 0 ? `, ${rename.rewrittenFiles} rewritten` : ''} using ${mapping.source} mappings (${mapping.stats.classes} classes).`,
    )
    if (rename.skipped > 0) steps.push(`${rename.skipped} file(s) kept their obfuscated name because the readable name was already taken.`)
  } else if (mapping === undefined && args.mappingsSource !== undefined) {
    steps.push('Deobfuscation did not run; see the mappings warning above and retry with a reachable mapping source or a local mappingsPath.')
  }
  if (inspected.mixins.targets.length > 0) {
    const top = inspected.mixins.targets.slice(0, 5).map((target) => {
      const readable = mapping === undefined ? undefined : remapClass(mapping, target.targetClass)
      return `${target.mixinClass} -> ${readable ?? target.targetClass}`
    })
    steps.push(`Mixin targets (${inspected.mixins.targetClasses.length} distinct): ${top.join('; ')}.`)
  } else if (inspected.mixins.totalMixinClasses > 0) {
    steps.push('No refmap targets: read the @Mixin(...) annotation in each mixin source to see what it patches.')
  }
  if (args.only !== undefined) {
    steps.push(`Filtered run (only=${args.only.join(', ')}); drop "only" for a complete tree.`)
  }
  steps.push('Next: mode="search" to grep the sources, mode="structure" to outline classes, mode="preview" for an HTML view, or mode="diff" against another version.')
  return steps
}

function jijStructureNote(nestedCount: number): string {
  return `The jar holds no top-level classes: ${nestedCount} Jar-in-Jar payload(s) contain the code. Pass includeNestedJars: true to run structure over every payload, or extract one payload and run the tool on that file.`
}

function buildStructureNextSteps(inspected: InspectedJar, structure: StructureReport, args: DecompileToolArgs): string[] {
  const steps: string[] = []
  if (structure.classes.length === 0 && inspected.summary.classCount === 0 && inspected.summary.nestedJarCount > 0) {
    steps.push(
      `No top-level classes to outline: ${inspected.summary.nestedJarCount} nested jar(s) hold the code. Pass includeNestedJars: true to outline every payload, or extract one payload and run the tool on it.`,
    )
    return steps
  }
  steps.push(`Outlined ${structure.classes.length}/${structure.matched} matching class(es)${args.className ? ` for "${args.className}"` : ''}.`)
  const withMixins = structure.classes.filter((cls) => cls.mixinTargets.length > 0)
  if (withMixins.length > 0) {
    steps.push(`@Mixin targets found on ${withMixins.length} class(es): ${withMixins.slice(0, 3).map((cls) => `${cls.name} -> ${cls.mixinTargets.join(', ')}`).join('; ')}.`)
  }
  if (structure.truncated) steps.push('Output truncated; raise limit or narrow className to see more classes.')
  steps.push('Run mode="decompile" to write the full sources for these classes.')
  return steps
}

function buildSearchNextSteps(search: SourceSearchReport, args: DecompileToolArgs): string[] {
  const steps: string[] = []
  steps.push(`${search.matches} match(es) in ${search.filesScanned} file(s) for ${search.regex ? 'regex' : 'text'} "${search.query}".`)
  const first = search.hits[0]
  if (first !== undefined) steps.push(`First hit: ${first.file}:${first.line}.`)
  if (args.pathFilter !== undefined) steps.push(`Filtered to paths containing "${args.pathFilter}".`)
  if (search.truncated) steps.push('Results truncated; narrow query or pathFilter to see the rest.')
  return steps
}

// Keep a named re-export so tests can construct a mapping summary without
// importing the internal helper set.
export type { LoadedMapping }

/* -------------------------------------------------------------------------- */
/* v0.4 helpers                                                               */
/* -------------------------------------------------------------------------- */

/** Open the jar just to measure encryption/packing, then close it again. */
async function scanJarEncryption(context: ExecuteContext, jarPath: string): Promise<EncryptionReport> {
  const { archive, close } = await borrowArchive(context, jarPath)
  try {
    return await scanEncryption(archive, { signal: context.signal })
  } finally {
    await close()
  }
}

/**
 * Compare two source trees (`mode: "diff"`).
 *
 * Either side may be an existing source directory or a `.jar` that is
 * decompiled on demand into a scratch tree. The primary target may be a
 * directory: in that case there is no jar to inspect and `inspected` is
 * undefined, so the report carries only the diff sections instead of
 * jar/loader/metadata. Jar targets keep passing the inspected jar so the
 * report shape stays what it was before.
 */
async function runDiffMode(
  args: DecompileToolArgs,
  context: ExecuteContext,
  warnings: string[],
  auditPath: string,
  inspected?: InspectedJar,
): Promise<DecompileReport> {
  if (args.compareWith === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'mode="diff" needs compareTarget (a decompiled tree or a second jar).', {
      hint: 'Pass compareTarget as the right-hand tree, and target (or outputDir) as the left-hand tree.',
    })
  }
  const targetIsDirectory = await directoryExists(args.jarPath)
  const jarBase = path.basename(args.jarPath).replace(/\.jar$/i, '') || 'mod'
  // A directory target is itself the left tree. A jar target keeps the old
  // resolution: an explicit directory outputDir is the left tree, otherwise
  // the jar is decompiled into <cwd>/decompiled/<jarBase>.
  const leftCandidate = targetIsDirectory
    ? args.jarPath
    : args.outputDir !== undefined && !/\.html?$/i.test(args.outputDir)
      ? args.outputDir
      : path.join(context.cwd, 'decompiled', jarBase)
  const rightCandidate = args.compareWith

  // Both sides may be raw jars: decompile them if no source tree exists yet.
  const left = (await directoryExists(leftCandidate))
    ? leftCandidate
    : await materialiseSources(context, args.jarPath, leftCandidate, warnings)
  const right = (await directoryExists(rightCandidate))
    ? rightCandidate
    : await materialiseSources(context, rightCandidate, `${leftCandidate}-other`, warnings)

  const htmlTarget = args.outputDir !== undefined && /\.html?$/i.test(args.outputDir)
    ? args.outputDir
    : path.join(context.cwd, 'diff', `${jarBase}-vs-${path.basename(rightCandidate, path.extname(rightCandidate))}.html`)

  const diff = await diffSources(left, right, {
    maxFiles: args.diffMaxFiles,
    contextLines: args.diffContext,
    htmlPath: htmlTarget,
    signal: context.signal,
  })
  await recordAudit(auditPath, {
    ts: new Date().toISOString(),
    tool: 'decompile_mc_mod_jar',
    mode: 'diff',
    decision: 'allowed',
    jarPath: inspected !== undefined ? inspected.summary.path : left,
    ...(inspected !== undefined ? { sha256: inspected.summary.sha256 } : { note: 'source-tree diff (directory target)' }),
  }, warnings)
  return toLossless({
    ok: true,
    mode: 'diff',
    copyrightNotice: COPYRIGHT_NOTICE,
    ...(inspected !== undefined
      ? { jar: inspected.summary, loader: inspected.loader, metadata: inspected.metadata, mixins: inspected.mixins }
      : {}),
    diff,
    warnings,
    compliance: { policy: 'own-work-only', confirmed: true, auditLog: auditPath },
    nextSteps: buildDiffNextSteps(diff),
  })
}

/** Decompile a jar into `target` when the caller diffed two jars instead of two trees. */
async function materialiseSources(
  context: ExecuteContext,
  jarPath: string,
  target: string,
  warnings: string[],
): Promise<string> {
  if (await directoryExists(target)) return target
  if (!/\.jar$/i.test(jarPath)) {
    throw new DecompileError('E_BAD_ARGUMENT', `diff side is neither a directory nor a .jar: ${jarPath}`, {
      hint: 'Pass a decompiled source directory, or a jar to decompile first.',
    })
  }
  const info = await stat(jarPath).catch(() => undefined)
  if (info === undefined || !info.isFile()) {
    throw new DecompileError('E_JAR_NOT_FOUND', `diff side not found: ${jarPath}`)
  }
  const java = await detectJava({
    javaPath: context.config.javaPath === '' ? undefined : context.config.javaPath,
    pluginRoot: context.pluginRoot,
    cwd: context.cwd,
  })
  const backend = await resolveDecompiler({
    requested: context.config.decompiler ?? 'auto',
    config: {
      vineflowerPath: context.config.vineflowerPath,
      fernflowerPath: context.config.fernflowerPath,
      cfrPath: context.config.cfrPath,
      procyonPath: context.config.procyonPath,
    },
    pluginRoot: context.pluginRoot,
    cwd: context.cwd,
  })
  await prepareOutputDirectory(target, true)
  const result = await runBackend({
    java,
    backend,
    jarPath,
    outputDir: target,
    outputFormat: 'directory',
    timeoutMs: context.config.timeoutMs,
    maxHeapMb: context.config.maxHeapMb,
    signal: context.signal,
  })
  warnings.push(`diff: decompiled ${path.basename(jarPath)} with ${backend.label} (${result.filesWritten} file(s)) because no source tree existed.`)
  return target
}

async function directoryExists(target: string): Promise<boolean> {
  try {
    const info = await stat(target)
    return info.isDirectory()
  } catch {
    return false
  }
}

function buildSignatureNextSteps(report: ImportedSignatureReport): string[] {
  if (report.status === 'modified') {
    return [
      'The jar is signed but some entries no longer match their signed digests — treat it as tampered with.',
      'Only analyse the original build if you own it; do not run a modified jar.',
    ]
  }
  if (report.status === 'valid') return ['Signature is intact: the entries match the signed digests.']
  if (report.status === 'unsigned') return ['The jar carries no signature; compare its sha256 against the source you trust.']
  return ['Signature verification could not complete; read the warnings for the failing step.']
}

function buildMixinNextSteps(report: ImportedMixinAnalysisReport, summary: string): string[] {
  const steps = [summary]
  if (report.unresolved.length > 0) steps.push(`${report.unresolved} hook(s) point at a target that is not in the jar; load mappings to read the target names.`)
  if (report.totalHooks > 0) steps.push('Use mode="inspect" for the plain mixin list, or mode="decompile" to read the hook bodies.')
  return steps
}

function buildRisksNextSteps(report: ImportedRiskReport, summary: string): string[] {
  const steps = [summary]
  if (report.highest === 'none') {
    steps.push('No command / file-io / network / reflection / native call sites were found in the scanned classes.')
  } else {
    steps.push(`Highest severity: ${report.highest} — read those findings before running the mod.`)
  }
  if (report.counts.command > 0) steps.push('Command execution detected: confirm the mod is yours before running it.')
  return steps
}

function buildChangelogNextSteps(report: ImportedChangelogReport, summary: string): string[] {
  const steps = [summary]
  if (report.source === 'none') steps.push('No bundled changelog: pass compareTarget (an older jar) to build a diff-based summary.')
  return steps
}

async function writeMixinMarkdown(outputDir: string, report: ImportedMixinAnalysisReport): Promise<string> {
  await mkdir(outputDir, { recursive: true })
  const lines: string[] = ['# Mixin relationship report', '']
  for (const config of report.configs) {
    lines.push(`## ${config.file}`, '')
    if (config.package !== undefined) lines.push(`- package: \`${config.package}\``)
    lines.push(`- common: ${config.common.length}, client: ${config.client.length}, server: ${config.server.length}`, '')
  }
  for (const klass of report.classes) {
    lines.push(`### \`${klass.className}\``, '')
    if (klass.targets.length > 0) lines.push(`- targets: ${klass.targets.join(', ')}`)
    for (const hook of klass.hooks) {
      const at = hook.at === undefined ? '' : ` @ ${hook.at}${hook.atTarget === undefined ? '' : `(${hook.atTarget})`}`
      lines.push(`- ${hook.kind} \`${hook.member}\`${at}`)
    }
    lines.push('')
  }
  const target = path.join(outputDir, 'mixin-report.md')
  await writeText(target, lines.join('\n'))
  return target
}

function buildDependencyNextSteps(report: DependencyReport): string[] {
  const steps: string[] = []
  if (report.total === 0) {
    steps.push('No dependencies were declared; this may be an embedded library or a jar without loader metadata.')
    return steps
  }
  const required = report.entries.filter((entry) => entry.kind === 'required').map((entry) => entry.id)
  if (required.length > 0) steps.push(`Required prerequisites: ${required.join(', ')}`)
  steps.push('Put the sibling mod jars in extraLibs (or the mods folder) so the decompiler can resolve their classes.')
  if (report.notes.length > 0) steps.push(`Notes: ${report.notes.slice(0, 3).join('; ')}`)
  return steps
}

function buildMetadataNextSteps(view: { markdownPath?: string; extraKeys: string[]; files: Array<{ path: string }> }): string[] {
  const steps: string[] = []
  if (view.markdownPath !== undefined) steps.push(`Read the generated summary: ${view.markdownPath}`)
  if (view.files.length === 0) steps.push('No fabric.mod.json / mods.toml / mcmod.info was found in this jar.')
  if (view.extraKeys.length > 0) steps.push(`Loader-specific keys: ${view.extraKeys.slice(0, 6).join(', ')}`)
  return steps
}

function buildUmlNextSteps(report: UmlReport): string[] {
  const steps: string[] = []
  if (report.plantUmlPath !== undefined) steps.push(`PlantUML diagram: ${report.plantUmlPath}`)
  if (report.markdownPath !== undefined) steps.push(`Markdown outline: ${report.markdownPath}`)
  steps.push('Render the .puml with PlantUML, or open the .md directly.')
  return steps
}

function buildPackageNextSteps(report: PackageReport, hasSources: boolean): string[] {
  const steps = [`Package written: ${report.zipPath} (${report.entries} entries)`]
  if (!hasSources) steps.push('Decompile the jar first and pass outputDir so sources/ is included.')
  steps.push('Layout: sources/ (java) · resources/ (assets) · meta/ (loader metadata + metadata.md)')
  return steps
}
