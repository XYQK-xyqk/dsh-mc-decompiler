/**
 * `mc_mod_toolkit` dispatcher: one function per mode, one uniform report.
 *
 * Every mode returns findings rather than throwing, unless the request itself is
 * unusable (missing directory, unreadable log). That keeps a batch of checks
 * running even when one of them is unhappy.
 */

import path from 'node:path'

import { DecompileError } from '../core/errors.js'
import { TOOLKIT_NOTICE } from '../copyright.js'
import type {
  AssetGenerationResult,
} from './assets.js'
import { generateAssets } from './assets.js'
import { extractApi, renderApiMarkdown } from './api.js'
import { analyzeArchitecture } from './arch.js'
import { generateChangelog } from './changelogmd.js'
import { formatProject } from './format.js'
import { parseGradleDependencies } from './gradledeps.js'
import { countBySeverity, isDirectory, readTextFile, sortFindings } from './javasource.js'
import { generateTests } from './junittest.js'
import { checkLang } from './langcheck.js'
import { analyzeLog, readLogTail } from './logs.js'
import { migrateProject } from './migrate.js'
import { precheckPack } from './packcheck.js'
import { renameInProject } from './rename.js'
import type { Finding, ToolkitMode, WrittenFile } from './types.js'
import { mergeProjects, splitProject } from './splitmerge.js'
import { auditTextures } from './textures.js'
import { validateProjectToml } from './toml.js'
import { PLUGIN_VERSION } from '../common/version.js'
import type { ToolkitToolArgs } from './schema.js'

export interface ToolkitReport {
  /** v3.0.0: the same field every other tool reports, so one envelope reader fits all. */
  toolVersion: string
  ok: boolean
  mode: ToolkitMode
  copyrightNotice: string
  summary: string
  root: string
  files: WrittenFile[]
  findings: Finding[]
  errors: number
  warnings: number
  infos: number
  notes: string[]
  nextSteps: string[]
  data?: Record<string, unknown>
}

export interface RunToolkitContext {
  signal?: AbortSignal
}

function emptyReport(mode: ToolkitMode, root: string, summary: string): ToolkitReport {
  return {
    toolVersion: PLUGIN_VERSION,
    ok: true,
    mode,
    copyrightNotice: TOOLKIT_NOTICE,
    summary,
    root,
    files: [],
    findings: [],
    errors: 0,
    warnings: 0,
    infos: 0,
    notes: [],
    nextSteps: [],
  }
}

/** Fill the counters from the finding list. */
function finish(report: ToolkitReport): ToolkitReport {
  report.findings = sortFindings(report.findings)
  const counts = countBySeverity(report.findings)
  report.errors = counts.errors
  report.warnings = counts.warnings
  report.infos = counts.infos
  report.ok = counts.errors === 0
  return report
}

async function requireDirectory(target: string, label: string): Promise<void> {
  if (!(await isDirectory(target))) {
    throw new DecompileError('E_JAR_NOT_FOUND', `${label} does not exist: ${target}`, {
      hint: 'Pass an existing directory; relative paths resolve from the session cwd.',
    })
  }
}

/**
 * The toolkit entry point.
 *
 * v3.0.0: deprecation notes from the argument parser ride along in the report.
 */
export async function runToolkit(args: ToolkitToolArgs, context: RunToolkitContext = {}): Promise<ToolkitReport> {
  const report = await dispatchToolkit(args, context)
  if (args.notes.length > 0) report.notes.push(...args.notes)
  return report
}

async function dispatchToolkit(args: ToolkitToolArgs, context: RunToolkitContext = {}): Promise<ToolkitReport> {
  const signal = context.signal
  const { root } = args

  switch (args.mode) {
    case 'migrate': return runMigrate(args, signal)
    case 'splitmerge': return runSplitMerge(args)
    case 'junittest': return runJunit(args)
    case 'logs': return runLogs(args)
    case 'assets': return runAssets(args)
    case 'textures': return runTextures(args, signal)
    case 'api': return runApi(args, signal)
    case 'format': return runFormat(args, signal)
    case 'toml': return runToml(args)
    case 'changelog': return runChangelog(args, signal)
    case 'packcheck': return runPackCheck(args, signal)
    case 'gradledeps': return runGradleDeps(args)
    case 'rename': return runRename(args, signal)
    case 'langcheck': return runLangCheck(args, signal)
    case 'arch': return runArch(args, signal)
    default: {
      await requireDirectory(root, 'root')
      return emptyReport(args.mode, root, 'Nothing to do.')
    }
  }
}

async function runMigrate(args: ToolkitToolArgs, signal?: AbortSignal): Promise<ToolkitReport> {
  await requireDirectory(args.root, 'root')
  if (args.target === undefined || args.fromLoader === undefined || args.fromMcVersion === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'migrate needs loader, mcVersion and fromLoader.')
  }
  const report = await migrateProject({
    root: args.root,
    from: { loader: args.fromLoader, mcVersion: args.fromMcVersion },
    to: args.target,
    apply: args.dryRun !== true,
    overwrite: args.overwrite,
    maxFiles: args.maxFiles,
    signal,
  })
  const out = emptyReport('migrate', args.root, `${report.filesChanged} of ${report.filesScanned} file(s) migrated to ${args.target.label}`)
  out.files = report.written
  out.findings = report.findings
  out.notes = report.warnings
  const outputDir = args.outputDir ?? args.root
  const changelogPath = path.join(outputDir, 'MIGRATION-CHANGELOG.md')
  if (args.dryRun !== true && report.changelog !== '') {
    const { writeTextFile } = await import('./javasource.js')
    const outcome = await writeTextFile(changelogPath, report.changelog, { overwrite: true })
    out.files.push({ path: changelogPath, bytes: outcome.bytes, action: outcome.action })
  }
  out.data = {
    from: report.from,
    to: report.to,
    filesScanned: report.filesScanned,
    filesChanged: report.filesChanged,
    patches: report.patches.slice(0, 200),
    patchCount: report.patches.length,
    changelogPath,
  }
  out.nextSteps = [
    'Review MIGRATION-CHANGELOG.md, then compile in your IDE: the patcher rewrites imports, it does not re-verify APIs.',
    'Run mode="packcheck" afterwards to catch metadata and asset gaps the migration created.',
  ]
  return finish(out)
}

async function runSplitMerge(args: ToolkitToolArgs): Promise<ToolkitReport> {
  await requireDirectory(args.root, 'root')
  if (args.action === 'merge') {
    const result = await mergeProjects({
      root: args.root,
      sources: args.sources ?? [],
      dryRun: args.dryRun,
      overwrite: args.overwrite,
    })
    const out = emptyReport('splitmerge', args.root, `merged ${result.written.length} file(s) from ${(args.sources ?? []).length} source(s)`)
    out.files = result.written
    out.findings = result.conflicts.findings
    out.notes = result.warnings
    out.data = {
      action: 'merge',
      duplicateClasses: result.conflicts.duplicateClasses,
      packageOverlaps: result.conflicts.packageOverlaps,
      registryConflicts: result.conflicts.registryConflicts,
      modIdConflicts: result.conflicts.modIdConflicts,
    }
    out.nextSteps = result.conflicts.findings.length > 0
      ? ['Resolve the conflicts listed above before compiling; duplicate classes win the classpath silently.']
      : ['Compile the merged tree and re-run mode="packcheck".']
    return finish(out)
  }

  const outputDir = args.outputDir ?? path.join(args.root, '..', path.basename(args.root) + '-split')
  const result = await splitProject({
    root: args.root,
    packages: args.packages ?? [],
    outputDir,
    dryRun: args.dryRun,
    overwrite: args.overwrite,
  })
  const out = emptyReport('splitmerge', args.root, `split ${result.written.length} file(s) into ${outputDir}`)
  out.files = result.written
  out.findings = result.findings
  out.notes = result.warnings
  out.data = { action: 'split', outputDir, packages: result.packages }
  out.nextSteps = [
    'The split tree has no build files and no metadata; scaffold one with author_mc_mod_code or copy them over.',
    'Compile the split tree and add the imports that pointed at classes left behind.',
  ]
  return finish(out)
}

async function runJunit(args: ToolkitToolArgs): Promise<ToolkitReport> {
  await requireDirectory(args.root, 'root')
  if (args.target === undefined) throw new DecompileError('E_BAD_ARGUMENT', 'junittest needs loader and mcVersion.')
  const result = await generateTests({
    root: args.root,
    target: args.target,
    ...(args.className === undefined ? {} : { className: args.className }),
    kind: args.testKind ?? 'both',
    ...(args.outputDir === undefined ? {} : { outputDir: args.outputDir }),
    dryRun: args.dryRun,
    overwrite: args.overwrite,
  })
  const out = emptyReport('junittest', args.root, `${result.files.length} test file(s) for ${args.target.label}`)
  out.files = result.files
  out.findings = result.findings
  out.notes = [...result.warnings, ...(result.skipped.length > 0 ? [`skipped: ${result.skipped.join(', ')}`] : [])]
  out.notes.push('narrowed role: JUnit test cases belong to forward `branch-tests`; this mode keeps the @GameTest skeleton and the legacy JUnit template for 4.x compatibility.')
  out.data = { role: 'game-test-skeleton', testKind: args.testKind ?? 'both', delegatedTo: ['branch-tests'] }
  out.nextSteps = [
    'Add the JUnit coordinates printed above to build.gradle, then run `./gradlew test`.',
    'Game tests only run under `./gradlew runGameTestServer`; the template names a structure the mod must ship.',
  ]
  return finish(out)
}

async function runLogs(args: ToolkitToolArgs): Promise<ToolkitReport> {
  const logPath = args.logPath
  if (logPath === undefined) throw new DecompileError('E_BAD_ARGUMENT', 'logPath is required for mode "logs".')
  const text = await readLogTail(logPath)
  if (text === undefined) {
    throw new DecompileError('E_JAR_NOT_FOUND', `Cannot read log file: ${logPath}`, {
      hint: 'Point logPath at latest.log or a crash report under logs/ or crash-reports/.',
    })
  }
  const report = analyzeLog(logPath, text)
  const out = emptyReport('logs', args.root, report.description ?? `${report.lines} line(s) parsed`)
  out.findings = report.findings
  out.notes = report.warnings
  out.data = {
    logPath,
    lines: report.lines,
    description: report.description ?? null,
    crashTime: report.crashTime ?? null,
    exception: report.exception ?? null,
    exceptionMessage: report.exceptionMessage ?? null,
    causedBy: report.causedBy,
    frames: report.frames.slice(0, 20),
    mods: report.mods.slice(0, 40),
    diagnoses: report.diagnoses,
  }
  const first = report.diagnoses[0]
  out.nextSteps = first === undefined
    ? ['No known signature matched. Attach the full latest.log or the crash report for a deeper look.']
    : [...first.suggestions.slice(0, 4), 'Re-run after the fix and compare against this report.']
  return finish(out)
}

async function runAssets(args: ToolkitToolArgs): Promise<ToolkitReport> {
  await requireDirectory(args.root, 'root')
  if (args.target === undefined) throw new DecompileError('E_BAD_ARGUMENT', 'assets needs loader and mcVersion.')
  const result: AssetGenerationResult = await generateAssets({
    root: args.root,
    target: args.target,
    includeRecipes: args.includeRecipes,
    includeTags: args.includeTags,
    overwrite: args.overwrite,
    dryRun: args.dryRun,
  })
  const out = emptyReport('assets', args.root, `${result.written.length} asset file(s) for ${result.modId} (${result.blocks.length} block(s), ${result.items.length} item(s))`)
  out.files = result.written
  out.findings = result.findings
  out.notes = result.warnings
  out.data = {
    modId: result.modId,
    namespaceDir: result.namespaceDir,
    blocks: result.blocks,
    items: result.items,
  }
  out.nextSteps = [
    'Replace the placeholder recipes: the generated crafting_shapeless entries are self-referential placeholders.',
    'Draw the textures under assets/<modid>/textures/block|item; models point at them already.',
    'Translate assets/<modid>/lang/zh_cn.json, which currently copies the English strings.',
  ]
  return finish(out)
}

async function runTextures(args: ToolkitToolArgs, signal?: AbortSignal): Promise<ToolkitReport> {
  await requireDirectory(args.root, 'root')
  const result = await auditTextures({
    root: args.root,
    maxFiles: args.maxFiles,
    signal,
    reportUnused: args.reportUnused,
  })
  const out = emptyReport('textures', args.root, `${result.referenced} reference(s), ${result.missing.length} missing, ${result.unused.length} unused`)
  out.findings = result.findings
  out.notes = result.warnings
  out.data = {
    referenced: result.referenced,
    present: result.present,
    missing: result.missing.slice(0, 100),
    unused: result.unused.slice(0, 100),
  }
  out.nextSteps = result.missing.length > 0
    ? ['Create the missing PNGs (or fix the model paths) before running client-side tests.']
    : ['Textures resolve; run `./gradlew runClient` to confirm they look right.']
  return finish(out)
}

async function runApi(args: ToolkitToolArgs, signal?: AbortSignal): Promise<ToolkitReport> {
  await requireDirectory(args.root, 'root')
  const result = await extractApi({ root: args.root, maxFiles: args.maxFiles, signal })
  const out = emptyReport('api', args.root, `${result.types.length} public type(s) from ${result.filesScanned} file(s)`)
  out.findings = result.findings
  out.notes = result.warnings
  const outputDir = args.outputDir ?? args.root
  const markdownPath = path.join(outputDir, 'API.md')
  if (args.dryRun !== true && result.markdown !== '') {
    const { writeTextFile } = await import('./javasource.js')
    const outcome = await writeTextFile(markdownPath, result.markdown, { overwrite: true })
    out.files.push({ path: markdownPath, bytes: outcome.bytes, action: outcome.action })
  }
  out.data = {
    markdownPath,
    types: result.types.slice(0, 120).map((type) => ({
      name: type.name,
      packageName: type.packageName,
      kind: type.kind,
      members: type.members.length,
      file: type.file,
    })),
    markdown: renderApiMarkdown(result.types.slice(0, 40), 'API'),
  }
  out.nextSteps = [
    'Decompiled sources lose annotations and comments; confirm signatures against the jar before publishing the API doc.',
    'Only document mods you own or are licensed to analyse.',
  ]
  return finish(out)
}

async function runFormat(args: ToolkitToolArgs, signal?: AbortSignal): Promise<ToolkitReport> {
  await requireDirectory(args.root, 'root')
  const result = await formatProject(args.root, {
    dryRun: args.dryRun,
    overwrite: true,
    maxFiles: args.maxFiles,
    signal,
    format: {
      organizeImports: args.organizeImports,
      removeUnusedImports: args.removeUnusedImports,
    },
  })
  const out = emptyReport('format', args.root, `${result.changed.length} of ${result.written.length} file(s) reformatted`)
  out.files = result.written
  out.findings = result.findings
  out.notes = result.warnings
  out.data = { changed: result.changed.slice(0, 200) }
  out.nextSteps = result.changed.length > 0
    ? ['Review the diff in your IDE before committing: import removal is heuristic, not a compiler.']
    : ['Nothing to reformat.']
  return finish(out)
}

async function runToml(args: ToolkitToolArgs): Promise<ToolkitReport> {
  await requireDirectory(args.root, 'root')
  const found = await validateProjectToml(args.root, {
    ...(args.target === undefined ? {} : { target: args.target }),
    autocomplete: args.autocomplete,
  })
  const out = emptyReport('toml', args.root, found === undefined ? 'no loader metadata file found' : `${found.fileName}: ${found.result.findings.length} finding(s)`)
  if (found === undefined) {
    out.findings.push({
      severity: 'error',
      code: 'NO_METADATA',
      message: 'Neither META-INF/mods.toml nor META-INF/neoforge.mods.toml exists',
      suggestion: 'Generate a project with author_mc_mod_code scaffold, or add the file by hand.',
    })
    return finish(out)
  }
  out.findings = found.result.findings
  out.data = { fileName: found.fileName, summary: found.result.summary, valid: found.result.valid, completed: found.result.completed?.slice(0, 200) }
  out.nextSteps = found.result.findings.length === 0
    ? ['Metadata looks complete for the selected target.']
    : ['Apply the suggestions above; a wrong loaderVersion makes the mod refuse to load.']
  return finish(out)
}

async function runChangelog(args: ToolkitToolArgs, signal?: AbortSignal): Promise<ToolkitReport> {
  if (args.left === undefined || args.right === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'changelog needs left and right directories.')
  }
  await requireDirectory(args.left, 'left')
  await requireDirectory(args.right, 'right')
  const result = await generateChangelog({
    left: args.left,
    right: args.right,
    ...(args.title === undefined ? {} : { title: args.title }),
    ...(args.version === undefined ? {} : { version: args.version }),
    includeResources: true,
    maxFiles: args.maxFiles,
    signal,
  })
  const out = emptyReport('changelog', args.root, `${result.added} added, ${result.changed} changed, ${result.removed} removed`)
  out.findings = result.findings
  out.notes = result.warnings
  const outputDir = args.outputDir ?? args.right
  const markdownPath = path.join(outputDir, 'CHANGELOG.generated.md')
  if (args.dryRun !== true && result.markdown !== '') {
    const { writeTextFile } = await import('./javasource.js')
    const outcome = await writeTextFile(markdownPath, result.markdown, { overwrite: true })
    out.files.push({ path: markdownPath, bytes: outcome.bytes, action: outcome.action })
  }
  out.data = {
    added: result.added,
    changed: result.changed,
    removed: result.removed,
    unchanged: result.unchanged,
    markdownPath,
    entries: result.entries.slice(0, 200),
    markdown: result.markdown,
  }
  out.nextSteps = ['Edit the generated Markdown: line counts are churn estimates, not per-hunk diffs.']
  return finish(out)
}

async function runPackCheck(args: ToolkitToolArgs, signal?: AbortSignal): Promise<ToolkitReport> {
  await requireDirectory(args.root, 'root')
  const result = await precheckPack({
    root: args.root,
    ...(args.target === undefined ? {} : { target: args.target }),
    maxFiles: args.maxFiles,
    signal,
  })
  const out = emptyReport('packcheck', args.root, `${result.errors} error(s), ${result.warnings} warning(s) across ${result.checked.classes} class(es)`)
  out.findings = result.findings
  out.notes = [...result.warningsText, 'narrowed role: packcheck stays the combined gate/stage; overlapping rules are delegated to dependency-check (DUPLICATE_REGISTRATION), langcheck (lang) and registry-graph (models).']
  out.data = {
    checked: result.checked,
    modIds: result.modIds,
    delegatedOverlaps: { DUPLICATE_REGISTRATION: 'dependency-check', lang: 'langcheck', model: 'registry-graph' },
  }
  out.nextSteps = result.errors > 0
    ? ['Fix the errors before `./gradlew build`: duplicate registrations and broken lang files crash at load time.']
    : result.warnings === 0 && result.infos === 0
      ? [`Nothing to fix: metadata, registrations, lang/model files and the ${result.modIds[0] ?? 'mod'} resource folders line up with the selected target.`, 'Run `./gradlew build` and check the produced jar before uploading.']
      : ['Warnings are safe to ship but usually point at missing assets players will notice.', 'Re-run after adding the missing files; the checks are cheap.']
  return finish(out)
}

function runGradleDeps(args: ToolkitToolArgs): ToolkitReport {
  const report = parseGradleDependencies(args.gradleText ?? '', {
    ...(args.maxNodes === undefined ? {} : { maxNodes: args.maxNodes }),
  })
  const out = emptyReport('gradledeps', args.root, `${report.nodes.length} node(s), ${report.edges.length} edge(s)`)
  out.notes = report.warnings
  out.data = {
    configurations: report.configurations,
    nodes: report.nodes.slice(0, 400),
    edges: report.edges.slice(0, 800),
    mermaid: report.mermaid,
    markdown: report.markdown,
    truncated: report.truncated,
  }
  const outputDir = args.outputDir ?? args.root
  out.nextSteps = [
    `Paste the Mermaid block into a Markdown file (or read ${path.join(outputDir, 'dependencies.mmd')} after writing it) — this tool does not run Gradle.`,
    'Include the `runtimeClasspath` configuration for the honest dependency picture.',
  ]
  return finish(out)
}

async function runRename(args: ToolkitToolArgs, signal?: AbortSignal): Promise<ToolkitReport> {
  await requireDirectory(args.root, 'root')
  if (args.renameKind === undefined || args.renameFrom === undefined || args.renameTo === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'rename needs renameKind, renameFrom and renameTo.')
  }
  const result = await renameInProject({
    root: args.root,
    kind: args.renameKind,
    from: args.renameFrom,
    to: args.renameTo,
    dryRun: args.dryRun,
    maxFiles: args.maxFiles,
    signal,
  })
  const state = result.applied ? 'applied' : args.dryRun ? 'planned' : 'blocked'
  const out = emptyReport('rename', args.root, `${result.patches.length} edit(s) ${state}, ${result.renames.length} file move(s)`)
  out.files = result.writes
  out.findings = [...result.conflicts, ...result.findings]
  out.notes = result.warnings
  out.data = {
    kind: result.kind,
    from: result.from,
    to: result.to,
    applied: result.applied,
    patches: result.patches.slice(0, 200),
    patchCount: result.patches.length,
    renames: result.renames.slice(0, 100),
  }
  out.nextSteps = result.conflicts.length > 0
    ? ['Resolve the conflicts listed above; nothing was written even with dryRun: false.']
    : result.applied
      ? ['Compile in your IDE: ids built from variables or reflection are not rewritten, only literals and file names.']
      : ['Re-run with dryRun: false to apply this plan, then compile.']
  return finish(out)
}

async function runLangCheck(args: ToolkitToolArgs, signal?: AbortSignal): Promise<ToolkitReport> {
  await requireDirectory(args.root, 'root')
  const result = await checkLang({
    root: args.root,
    maxFiles: args.maxFiles,
    signal,
    defaultLocale: args.defaultLocale,
    reportUnused: args.reportUnused,
  })
  const out = emptyReport(
    'langcheck',
    args.root,
    `${result.files} lang file(s), ${result.keyCount} key(s), ${result.missing.length} missing, ${result.parity.length} parity gap(s)`,
  )
  out.findings = result.findings
  out.notes = result.warnings
  out.data = {
    locales: result.locales.slice(0, 40),
    keyCount: result.keyCount,
    missing: result.missing.slice(0, 100),
    parity: result.parity.slice(0, 100),
    unused: result.unused.slice(0, 100),
  }
  out.nextSteps = result.missing.length > 0
    ? ['Add the missing keys to en_us.json: the game prints the raw key in the tooltip until it exists.']
    : result.parity.length > 0
      ? ['Translate the keys other locales dropped; players on those locales currently see English.']
      : ['Every referenced key exists in every locale; re-run after adding content.']
  return finish(out)
}

async function runArch(args: ToolkitToolArgs, signal?: AbortSignal): Promise<ToolkitReport> {
  await requireDirectory(args.root, 'root')
  const result = await analyzeArchitecture({
    root: args.root,
    maxFiles: args.maxFiles,
    signal,
    godClassLines: args.godClassLines,
  })
  const out = emptyReport(
    'arch',
    args.root,
    `${result.packages.length} package(s), ${result.edges.length} dependency edge(s), ${result.cycles.length} cycle(s)`,
  )
  out.findings = result.findings
  out.notes = result.warnings
  out.data = {
    packages: result.packages.slice(0, 200),
    edges: result.edges.slice(0, 400),
    cycles: result.cycles,
    topClasses: result.topClasses,
    external: result.external.slice(0, 20),
    mermaid: result.mermaid,
  }
  out.nextSteps = result.cycles.length > 0
    ? ['Break one edge per cycle through an interface or a shared package before the module grows.']
    : ['Paste the Mermaid block into README.md or your design notes; re-run after moving classes between packages.']
  return finish(out)
}

/** Read a single project file for tests and future modes. */
export async function readProjectFile(root: string, relative: string): Promise<string | undefined> {
  return readTextFile(path.join(root, relative))
}
