/**
 * Authoring execution: turns parsed arguments into files, checks or docs.
 *
 * The four modes share one rule: everything is generated locally from templates,
 * nothing is downloaded, and every report says which target it was generated for
 * so version boundaries stay visible.
 */

import path from 'node:path'
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises'

import { verifySources } from '../common/buildcheck.js'
import { DecompileError } from '../core/errors.js'
import { checkProject, describeChecks, type CheckReport } from './checker.js'
import { AUTHORING_NOTICE } from '../copyright.js'
import { scaffoldProject, type ScaffoldResult } from './scaffold.js'
import { generateSnippet, type ComponentKind, type GeneratedFile } from './snippets.js'
import { defaultStyle, describeStyle, detectStyle, type StyleProfile } from './style.js'
import type { AuthorToolArgs } from './schema.js'
import type { ModTarget } from './targets.js'

export interface AuthoringFileReport {
  path: string
  bytes: number
  skipped?: boolean
}

export interface RegistryRow {
  registry: string
  id: string
  field: string
  kind: string
}

export interface AuthoringDocsReport {
  registryPath?: string
  developmentPath?: string
  entries: RegistryRow[]
  written: string[]
  kept: string[]
}

export interface AuthoringReport {
  ok: true
  mode: AuthorToolArgs['mode']
  copyrightNotice: string
  target: { loader: string; mcVersion: string; label: string; javaVersion: number; loaderVersion: string }
  outputDir: string
  style?: { indent: string; sampled: number; note: string }
  files: AuthoringFileReport[]
  checks?: CheckReport
  docs?: AuthoringDocsReport
  gradleCommands: string[]
  warnings: string[]
  nextSteps: string[]
}

export interface AuthorContext {
  cwd: string
  signal?: AbortSignal
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function writeGenerated(files: GeneratedFile[], outputDir: string, overwrite: boolean): Promise<AuthoringFileReport[]> {
  const written: AuthoringFileReport[] = []
  for (const file of files) {
    const full = path.join(outputDir, file.path)
    const exists = await pathExists(full)
    if (exists && !overwrite) {
      written.push({ path: file.path, bytes: Buffer.byteLength(file.content, 'utf8'), skipped: true })
      continue
    }
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, file.content, 'utf8')
    written.push({ path: file.path, bytes: Buffer.byteLength(file.content, 'utf8') })
  }
  return written
}

function targetSummary(target: ModTarget): AuthoringReport['target'] {
  return { loader: target.loader, mcVersion: target.mcVersion, label: target.label, javaVersion: target.javaVersion, loaderVersion: target.loaderVersion }
}

async function styleFor(args: AuthorToolArgs): Promise<{ style: StyleProfile; note: string }> {
  if (args.referenceDir === undefined) return { style: defaultStyle(), note: 'default style (4 spaces)' }
  if (!(await pathExists(args.referenceDir))) {
    return { style: defaultStyle(), note: `referenceDir ${args.referenceDir} does not exist; default style used` }
  }
  const style = await detectStyle(args.referenceDir)
  return { style, note: describeStyle(style) }
}

async function runScaffold(args: AuthorToolArgs, _context: AuthorContext): Promise<AuthoringReport> {
  if (await pathExists(args.outputDir)) {
    const entries = await readdir(args.outputDir).catch(() => [] as string[])
    if (entries.length > 0 && !args.overwrite) {
      throw new DecompileError('E_OUTPUT_EXISTS', `Output directory is not empty: ${args.outputDir}`, {
        hint: 'Pass overwrite: true, or choose another outputDir. Existing files are never replaced silently.',
      })
    }
  }
  const { style, note } = await styleFor(args)
  const result: ScaffoldResult = await scaffoldProject({
    target: args.target,
    modId: args.modId,
    modName: args.modName,
    packageName: args.packageName,
    className: args.className,
    version: args.version,
    group: args.group,
    license: args.license,
    style,
    includeDocs: args.includeDocs,
    outputDir: args.outputDir,
  })

  return {
    ok: true,
    mode: 'scaffold',
    copyrightNotice: AUTHORING_NOTICE,
    target: targetSummary(args.target),
    outputDir: args.outputDir,
    style: { indent: style.indent === '\t' ? 'tab' : `${style.indent.length} spaces`, sampled: style.sampled, note },
    files: result.files,
    gradleCommands: result.gradleCommands,
    warnings: [
      ...result.warnings,
      `Generated for ${args.target.label}; APIs differ between versions, so check imports against ${args.target.label} before compiling.`,
      'Nothing was downloaded: install JDK ' + String(args.target.javaVersion) + ' and let your IDE generate the Gradle wrapper.',
    ],
    nextSteps: [
      `Open ${args.outputDir} in IntelliJ IDEA (File > Open, then trust the Gradle project).`,
      'Run ./gradlew build — a first build downloads Minecraft and the loader from their Maven repositories.',
      'Run ./gradlew runClient to launch a development client.',
      'The example block/item only demonstrate registration; replace them with your own content.',
    ],
  }
}

async function runSnippet(args: AuthorToolArgs, context: AuthorContext): Promise<AuthoringReport> {
  if (isAborted(context.signal)) throw new DecompileError('E_CANCELLED', 'Authoring was cancelled.')
  const { style, note } = await styleFor(args)
  const result = generateSnippet(args.component as ComponentKind, {
    target: args.target,
    modId: args.modId,
    packageName: args.packageName,
    ...(args.classNameExplicit ? { className: args.className } : {}),
    indent: style.indent,
    ...(style.header === undefined ? {} : { header: style.header }),
  })
  const files = await writeGenerated(result.files, args.outputDir, args.overwrite)
  const skipped = files.filter((file) => file.skipped === true)

  return {
    ok: true,
    mode: 'snippet',
    copyrightNotice: AUTHORING_NOTICE,
    target: targetSummary(args.target),
    outputDir: args.outputDir,
    style: { indent: style.indent === '\t' ? 'tab' : `${style.indent.length} spaces`, sampled: style.sampled, note },
    files,
    gradleCommands: ['./gradlew build'],
    warnings: [
      ...result.notes,
      ...(skipped.length === 0 ? [] : [`${skipped.length} file(s) already existed and were left untouched (pass overwrite: true to replace them).`]),
      `Component template for ${args.target.label}; it is a skeleton, not a compiling guarantee.`,
    ],
    nextSteps: [
      `Register the new class in ${args.packageName}.registry.ModRegistry if the template does not do it for you.`,
      'Add assets (models, blockstates, lang) under src/main/resources/assets/' + args.modId + '/.',
      'Run ./gradlew build to see what the compiler says, then ./gradlew runClient.',
    ],
  }
}

async function runCheck(args: AuthorToolArgs): Promise<AuthoringReport> {
  if (!(await pathExists(args.outputDir))) {
    throw new DecompileError('E_JAR_NOT_FOUND', `Project directory not found: ${args.outputDir}`, {
      hint: 'Pass outputDir pointing at a generated project, or generate one first with mode="scaffold".',
    })
  }
  const report = await checkProject(args.outputDir, args.target)
  return {
    ok: true,
    mode: 'check',
    copyrightNotice: AUTHORING_NOTICE,
    target: targetSummary(args.target),
    outputDir: args.outputDir,
    files: [],
    checks: report,
    gradleCommands: [],
    warnings: report.notes,
    nextSteps: [
      describeChecks(report),
      ...(report.errors > 0 ? ['Fix errors first: they usually stop the compiler before warnings matter.'] : []),
      'Static checks are heuristics; ./gradlew build is the authority.',
    ],
  }
}

const REGISTER_FIELD = /(\w+)\s*=\s*(\w+)\.register\(\s*"([^"]+)"/g
const REGISTER_DECL = /(\w+)\s*=\s*DeferredRegister\.(?:create|createItems|createBlocks)\(\s*([^,)]+)/g

const REGISTRY_KIND: Record<string, string> = {
  BLOCKS: 'block',
  ITEMS: 'item',
  BLOCK_ENTITIES: 'block entity',
  ENTITIES: 'entity',
  SOUNDS: 'sound',
  PARTICLES: 'particle',
  CREATIVE_TABS: 'creative tab',
  RECIPE_SERIALIZERS: 'recipe serializer',
}

async function collectRegistry(root: string, maxFiles = 400): Promise<RegistryRow[]> {
  const rows: RegistryRow[] = []
  const stack: string[] = [root]
  let scanned = 0
  while (stack.length > 0 && scanned < maxFiles) {
    const current = stack.pop() as string
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (['build', '.git', '.gradle', 'node_modules', 'run', 'runs'].includes(entry.name)) continue
        stack.push(path.join(current, entry.name))
        continue
      }
      if (!entry.name.endsWith('.java')) continue
      scanned += 1
      const text = await (await import('node:fs/promises')).readFile(path.join(current, entry.name), 'utf8').catch(() => '')
      for (const match of text.matchAll(REGISTER_FIELD)) {
        const field = match[1] ?? ''
        const holder = match[2] ?? ''
        const id = match[3] ?? ''
        const registry = REGISTRY_KIND[holder] ?? holder.toLowerCase()
        rows.push({ registry, id, field, kind: 'registered' })
      }
      for (const match of text.matchAll(REGISTER_DECL)) {
        const field = match[1] ?? ''
        if (rows.some((row) => row.field === field)) continue
        rows.push({ registry: REGISTRY_KIND[field] ?? 'deferred register', id: `(${field})`, field, kind: 'declared' })
      }
    }
  }
  return rows
}

async function runDocs(args: AuthorToolArgs): Promise<AuthoringReport> {
  if (!(await pathExists(args.outputDir))) {
    throw new DecompileError('E_JAR_NOT_FOUND', `Project directory not found: ${args.outputDir}`, {
      hint: 'Generate a project first with mode="scaffold", or pass outputDir of an existing project.',
    })
  }
  const entries = await collectRegistry(args.outputDir)
  const docsDir = path.join(args.outputDir, 'docs')
  await mkdir(docsDir, { recursive: true })

  const registryDoc = [
    '# Registry manifest',
    '',
    `Target: ${args.target.label}. Generated by dsh-mc-decompiler from the project sources.`,
    '',
    '| Registry | Id | Field | State |',
    '| --- | --- | --- | --- |',
    ...entries.map((row) => `| ${row.registry} | \`${args.modId}:${row.id}\` | \`${row.field}\` | ${row.kind} |`),
    '',
    'Keep this table in sync when you add registrations; it is documentation, not a build input.',
    '',
  ].join('\n')

  const developmentDoc = [
    `# ${args.modName} — development notes`,
    '',
    `Target: **${args.target.label}** (Java ${args.target.javaVersion}).`,
    '',
    '## Commands',
    '',
    '```bash',
    './gradlew build        # compile + jar',
    './gradlew runClient    # development client',
    './gradlew runServer    # development server',
    './gradlew --stop       # stop the daemon',
    '```',
    '',
    '## Version boundaries',
    '',
    ...args.target.notes.map((note) => `- ${note}`),
    '',
    '## Notes',
    '',
    '- This document is generated from the selected target; regenerate it after a version change.',
    '- Nothing here downloads a JDK or Gradle — install the JDK and let the IDE create the wrapper.',
    '- No assets are generated; add models, blockstates and lang files yourself.',
    '',
  ].join('\n')

  const written: string[] = []
  const kept: string[] = []
  for (const [name, content] of [
    ['REGISTRY.md', registryDoc],
    ['DEVELOPMENT.md', developmentDoc],
  ] as const) {
    const full = path.join(docsDir, name)
    if ((await pathExists(full)) && !args.overwrite) {
      kept.push(`docs/${name}`)
      continue
    }
    await writeFile(full, content, 'utf8')
    written.push(`docs/${name}`)
  }

  return {
    ok: true,
    mode: 'docs',
    copyrightNotice: AUTHORING_NOTICE,
    target: targetSummary(args.target),
    outputDir: args.outputDir,
    files: written.map((file) => ({ path: file, bytes: 0 })),
    docs: { registryPath: 'docs/REGISTRY.md', developmentPath: 'docs/DEVELOPMENT.md', entries, written, kept },
    gradleCommands: [],
    warnings: entries.length === 0 ? ['No DeferredRegister usage was found; the registry table is empty.'] : [],
    nextSteps: [
      'Fill in descriptions for each registered id if you plan to publish.',
      ...(kept.length === 0 ? [] : [`${kept.length} existing doc(s) were kept (pass overwrite: true to regenerate them).`]),
    ],
  }
}

export async function runAuthoring(args: AuthorToolArgs, context: AuthorContext): Promise<AuthoringReport> {
  const report = await dispatchAuthoring(args, context)
  if (args.verifyBuild !== true) return report
  return appendBuildCheck(report, args, context)
}

/**
 * `verifyBuild`: compile what was just written and fold the parser diagnostics
 * into the existing check report.
 *
 * Errors land in `checks.findings` so the envelope turns `ok` false and the
 * failure is impossible to miss; the compiler line goes into `checks.notes` so
 * the reader can tell a clean build from a skipped one.
 */
async function appendBuildCheck(report: AuthoringReport, args: AuthorToolArgs, context: AuthorContext): Promise<AuthoringReport> {
  if (args.mode !== 'scaffold' && args.mode !== 'check') {
    report.warnings.push(`verifyBuild only compiles scaffold and check output; ${args.mode} was not compiled.`)
    return report
  }
  const root = args.mode === 'scaffold' ? report.outputDir : args.outputDir
  const build = await verifySources({
    root,
    javaVersion: args.target.javaVersion,
    ...(context.signal === undefined ? {} : { signal: context.signal }),
  })
  const checks: CheckReport =
    report.checks ?? { scope: 'structural', filesChecked: 0, errors: 0, warnings: 0, infos: 0, findings: [], skipped: [], notes: [] }
  for (const item of build.findings) {
    checks.findings.push({
      file: item.file ?? '',
      line: item.line ?? 0,
      severity: item.severity,
      code: item.code,
      message: item.message,
      suggestion: item.suggestion ?? '',
    })
    if (item.severity === 'error') checks.errors += 1
    else if (item.severity === 'warning') checks.warnings += 1
    else checks.infos += 1
  }
  checks.notes.push(...build.notes)
  if (build.status === 'skipped') checks.skipped.push('verifyBuild')
  report.checks = checks
  if (build.status === 'clean') {
    report.nextSteps.push(`verifyBuild: ${build.checked} file(s) parsed with no syntax error.`)
  } else if (build.status === 'syntax-errors') {
    report.nextSteps.push('verifyBuild found syntax errors: fix the BUILD_COMPILE_ERROR findings, then compile in your IDE.')
  }
  return report
}

async function dispatchAuthoring(args: AuthorToolArgs, context: AuthorContext): Promise<AuthoringReport> {
  switch (args.mode) {
    case 'scaffold':
      return runScaffold(args, context)
    case 'snippet':
      return runSnippet(args, context)
    case 'check':
      return runCheck(args)
    case 'docs':
      return runDocs(args)
    default: {
      const exhaustive: never = args.mode
      throw new DecompileError('E_BAD_ARGUMENT', `Unknown authoring mode: ${String(exhaustive)}`)
    }
  }
}
