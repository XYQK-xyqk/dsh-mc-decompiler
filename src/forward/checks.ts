/**
 * `dependency-check` and `release-check`.
 *
 * Both answer "will this project bite me later?" from files a mod already has:
 * Gradle declarations, loader metadata, lang files and (for release) the same
 * pack preflight the maintenance toolkit runs.
 */

import path from 'node:path'
import { readdir } from 'node:fs/promises'

import { finishReport, makeReport, type ModuleReport } from '../common/module.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { resolveTarget } from '../author/targets.js'
import { findRegisterCalls, walkFiles } from '../toolkit/javasource.js'
import { precheckPack } from '../toolkit/packcheck.js'
import type { ForwardToolArgs } from './schema.js'
import { detectFlavor, detectModId, normalizeSlashes, pathExists, readTextFileSafe, writeGenerated } from './util.js'

interface Dependency {
  group: string
  artifact: string
  version: string
  configuration: string
  line: number
}

const DEP_LINE = /\b(implementation|api|compileOnly|runtimeOnly|modImplementation|modApi|modCompileOnly|modRuntimeOnly|annotationProcessor)\s*\(?\s*['"]([^:'"]+):([^:'"]+):([^'"]+)['"]/g

/** Parse Gradle dependency coordinates without executing Gradle. */
export function parseDependencies(text: string): Dependency[] {
  const out: Dependency[] = []
  const lines = text.split('\n')
  lines.forEach((line, index) => {
    DEP_LINE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = DEP_LINE.exec(line)) !== null) {
      const [, configuration = '', group = '', artifact = '', version = ''] = match
      out.push({ configuration, group, artifact, version, line: index + 1 })
    }
  })
  return out
}

async function readGradle(root: string): Promise<{ text: string; file: string } | null> {
  for (const name of ['build.gradle', 'build.gradle.kts']) {
    const file = path.join(root, name)
    const text = await readTextFileSafe(file)
    if (text !== null) return { text, file }
  }
  return null
}

async function registrationIds(root: string, maxFiles: number): Promise<Array<{ id: string; file: string; line: number }>> {
  const found: Array<{ id: string; file: string; line: number }> = []
  const javaFiles: string[] = []
  await walkFiles(root, (relative) => {
    const normalized = normalizeSlashes(relative)
    if (!normalized.endsWith('.java')) return false
    if (normalized.includes('/build/') || normalized.startsWith('build/')) return false
    javaFiles.push(normalized)
    return false
  }, { maxFiles })
  for (const relative of javaFiles) {
    const text = await readTextFileSafe(path.join(root, relative))
    if (text === null) continue
    for (const call of findRegisterCalls(text)) {
      found.push({ id: call.id, file: relative, line: call.line })
    }
  }
  return found
}

export async function runDependencyCheck(args: ForwardToolArgs): Promise<ModuleReport> {
  const report = makeReport('dependency-check', args.root, '', COPYRIGHT_NOTICE)
  const gradle = await readGradle(args.root)
  if (gradle === null) {
    report.findings.push({
      severity: 'error',
      code: 'NO_GRADLE',
      message: `no build.gradle / build.gradle.kts under ${args.root}`,
      suggestion: 'Point `root` at the Gradle project directory.',
    })
    return finishReport(report)
  }

  const deps = parseDependencies(gradle.text)
  const byCoordinate = new Map<string, Dependency[]>()
  for (const dep of deps) {
    const key = `${dep.group}:${dep.artifact}`
    const list = byCoordinate.get(key) ?? []
    list.push(dep)
    byCoordinate.set(key, list)
  }

  for (const [coordinate, list] of byCoordinate) {
    const versions = [...new Set(list.map((entry) => entry.version))]
    if (versions.length > 1) {
      report.findings.push({
        file: gradle.file,
        line: list[0]?.line,
        severity: 'error',
        code: 'DEP_VERSION_CONFLICT',
        message: `${coordinate} is declared with ${versions.length} versions (${versions.join(', ')})`,
        suggestion: 'Keep one version, or move the override into a resolution strategy so the classpath is deterministic.',
      })
    }
    if (list.length > 1) {
      report.findings.push({
        file: gradle.file,
        line: list[1]?.line,
        severity: 'info',
        code: 'DEP_DUPLICATE',
        message: `${coordinate} is declared ${list.length} times (${list.map((entry) => entry.configuration).join(', ')})`,
      })
    }
  }

  const loaderDeps = deps.filter((dep) => /net\.neoforged|net\.minecraftforge|forge|neoforge/i.test(`${dep.group}:${dep.artifact}`))
  const hasForge = loaderDeps.some((dep) => /minecraftforge/i.test(dep.group))
  const hasNeoForge = loaderDeps.some((dep) => /neoforged/i.test(dep.group))
  if (hasForge && hasNeoForge) {
    report.findings.push({
      file: gradle.file,
      severity: 'error',
      code: 'DEP_LOADER_MIX',
      message: 'Forge and NeoForge artifacts are both on the classpath',
      suggestion: 'Split them into per-loader source sets (mode="multiloader" scaffolds this) so each build sees one loader.',
    })
  }

  const flavor = await detectFlavor(args.root)
  const gradleProps = (await readTextFileSafe(path.join(args.root, 'gradle.properties'))) ?? ''
  const mcFromProps = /^\s*(?:minecraft_version|mc_version)\s*=\s*([\w.-]+)\s*$/m.exec(gradleProps)?.[1]
  if (flavor.mcVersion !== undefined && mcFromProps !== undefined && flavor.mcVersion !== mcFromProps) {
    report.findings.push({
      file: path.join(args.root, 'gradle.properties'),
      severity: 'warning',
      code: 'DEP_MC_MISMATCH',
      message: `metadata says Minecraft ${flavor.mcVersion} while gradle.properties says ${mcFromProps}`,
    })
  }

  const metadata = await readTextFileSafe(
    path.join(args.root, 'src/main/resources/META-INF/neoforge.mods.toml'),
  ) ?? (await readTextFileSafe(path.join(args.root, 'src/main/resources/META-INF/mods.toml')))
  if (metadata !== null) {
    const range = /versionRange\s*=\s*"\[([\d.]+),/.exec(metadata)?.[1]
    if (range !== undefined && mcFromProps !== undefined && range !== mcFromProps) {
      report.findings.push({
        severity: 'warning',
        code: 'DEP_RANGE_MISMATCH',
        message: `mods.toml versionRange starts at ${range} but the project targets ${mcFromProps}`,
        suggestion: 'Align the dependency range with the Minecraft version you build against.',
      })
    }
  }

  const ids = await registrationIds(args.root, args.maxFiles ?? 20_000)
  const seen = new Map<string, { file: string; line: number }[]>()
  for (const entry of ids) {
    const list = seen.get(entry.id) ?? []
    list.push({ file: entry.file, line: entry.line })
    seen.set(entry.id, list)
  }
  for (const [id, sites] of seen) {
    if (sites.length < 2) continue
    const distinctFiles = new Set(sites.map((site) => site.file))
    if (distinctFiles.size < 2) continue
    report.findings.push({
      file: sites[1]?.file,
      line: sites[1]?.line,
      severity: 'error',
      code: 'ID_CONFLICT',
      message: `registry id "${id}" is registered from ${distinctFiles.size} files`,
      suggestion: 'Two DeferredRegisters producing the same path will throw at load; rename one id.',
    })
  }

  report.summary = `${deps.length} dependency declaration(s), ${ids.length} registration(s), ${report.errors} conflict(s)`
  if (report.errors === 0 && report.warnings === 0) {
    report.findings.push({ severity: 'info', code: 'DEP_CLEAN', message: 'no dependency, loader or id conflicts found' })
  }
  report.data = {
    dependencies: deps,
    ids: ids.length,
    duplicateIds: [...seen.entries()].filter(([, sites]) => sites.length > 1).map(([id, sites]) => ({ id, sites })),
    loaderMix: hasForge && hasNeoForge,
    tables: [
      {
        title: 'Declared dependencies',
        headers: ['configuration', 'coordinate', 'version'],
        rows: deps.slice(0, 40).map((dep) => [dep.configuration, `${dep.group}:${dep.artifact}`, dep.version]),
      },
    ],
  }
  report.nextSteps.push('Resolve errors first: a duplicate registry id and a version conflict both fail at load time, not at compile time.')
  return finishReport(report)
}

interface ReleaseItem {
  id: string
  ok: boolean
  detail: string
}

export async function runReleaseCheck(args: ForwardToolArgs): Promise<ModuleReport> {
  const report = makeReport('release-check', args.root, '', COPYRIGHT_NOTICE)
  const modId = args.modId ?? (await detectModId(args.root))
  const items: ReleaseItem[] = []

  const gradle = await readGradle(args.root)
  const props = (await readTextFileSafe(path.join(args.root, 'gradle.properties'))) ?? ''
  const version = /^\s*(?:mod_version|version)\s*=\s*([\w.+-]+)\s*$/m.exec(props)?.[1]

  items.push({ id: 'gradle-build', ok: gradle !== null, detail: gradle === null ? 'build.gradle missing' : normalizeSlashes(path.relative(args.root, gradle.file)) })
  items.push({
    id: 'version',
    ok: version !== undefined && !version.includes('SNAPSHOT'),
    detail: version === undefined ? 'no mod_version in gradle.properties' : `${version}${version.includes('SNAPSHOT') ? ' (snapshot)' : ''}`,
  })

  for (const [id, file] of [
    ['license', 'LICENSE'],
    ['readme', 'README.md'],
    ['changelog', 'CHANGELOG.md'],
  ] as const) {
    const present = await pathExists(path.join(args.root, file))
    items.push({ id, ok: present, detail: present ? file : `${file} missing` })
  }

  const metadataPath = path.join(args.root, 'src/main/resources/META-INF/neoforge.mods.toml')
  const metadata = await readTextFileSafe(metadataPath)
  const legacyPath = path.join(args.root, 'src/main/resources/META-INF/mods.toml')
  const legacy = metadata === null ? await readTextFileSafe(legacyPath) : null
  const metaText = metadata ?? legacy
  const hasUrl = metaText !== null && /(displayURL|issueTrackerURL)\s*=/.test(metaText)
  items.push({ id: 'mod-metadata', ok: metaText !== null, detail: metaText === null ? 'no mods.toml / neoforge.mods.toml' : metadata !== null ? 'neoforge.mods.toml' : 'mods.toml' })
  items.push({ id: 'metadata-urls', ok: hasUrl, detail: hasUrl ? 'displayURL / issueTrackerURL set' : 'add displayURL and issueTrackerURL' })

  if (modId === undefined) {
    items.push({ id: 'mod-id', ok: false, detail: 'could not derive mod id' })
  } else {
    const langDir = path.join(args.root, 'src/main/resources/assets', modId, 'lang')
    let langCount = 0
    try {
      langCount = (await readdir(langDir)).filter((name) => name.endsWith('.json')).length
    } catch {
      langCount = 0
    }
    items.push({ id: 'lang', ok: langCount > 0, detail: `${langCount} locale file(s)` })
  }

  let precheck: Awaited<ReturnType<typeof precheckPack>> | undefined
  try {
    const mcVersion = args.target.split(' ')[1] ?? '1.21.1'
    precheck = await precheckPack({ root: args.root, target: resolveTarget(args.loader, mcVersion), maxFiles: args.maxFiles })
    for (const finding of precheck.findings) {
      if (finding.severity === 'error') {
        report.findings.push({
          file: finding.file,
          line: finding.line,
          severity: 'error',
          code: `PACK_${finding.code}`,
          message: finding.message,
          suggestion: finding.suggestion,
        })
      }
    }
    items.push({ id: 'pack-precheck', ok: precheck.errors === 0, detail: `${precheck.errors} error(s), ${precheck.warnings} warning(s)` })
  } catch (error) {
    items.push({ id: 'pack-precheck', ok: false, detail: `precheck failed: ${(error as Error).message}` })
  }

  const failed = items.filter((item) => !item.ok)
  for (const item of failed) {
    report.findings.push({
      severity: 'error',
      code: 'RELEASE_ITEM_MISSING',
      message: `release check "${item.id}" failed: ${item.detail}`,
      suggestion: 'Fix it before tagging a release; the checklist below lists every item.',
    })
  }

  const checklist = [
    `# Release checklist — ${modId ?? 'mod'}`,
    '',
    `Target: ${args.target}`,
    `Version: ${version ?? 'unknown'}`,
    '',
    '| item | status | detail |',
    '| --- | --- | --- |',
    ...items.map((item) => `| ${item.id} | ${item.ok ? 'ok' : 'FAIL'} | ${item.detail.replace(/\|/g, '\\|')} |`),
    '',
    '## Manual steps',
    '',
    '- [ ] Build the jar (`./gradlew build`) and check the filename carries the version.',
    '- [ ] Install it into a clean launcher profile with only the loader + dependencies.',
    '- [ ] Start a new world, load a chunk, open the creative inventory, save and quit.',
    '- [ ] Check `latest.log` for warnings from your mod id.',
    '- [ ] Upload to the chosen platform and fill the changelog from CHANGELOG.md.',
    '',
  ].join('\n')

  let checklistPath: string | undefined
  if (args.exportPath !== undefined) {
    const outcome = await writeGenerated(args.exportPath, `${checklist}\n`, { dryRun: args.dryRun, overwrite: true })
    report.files.push(outcome)
    checklistPath = outcome.path
  }

  const okCount = items.length - failed.length
  report.summary = `${okCount}/${items.length} release item(s) ready${failed.length > 0 ? `, ${failed.length} blocking` : ''}`
  if (failed.length === 0) {
    report.findings.push({ severity: 'info', code: 'RELEASE_READY', message: 'all automated release checks passed' })
  }
  report.data = {
    modId,
    version,
    items,
    checklist,
    checklistPath,
    dryRun: args.dryRun,
    tables: [
      {
        title: 'Release items',
        headers: ['item', 'status', 'detail'],
        rows: items.map((item) => [item.id, item.ok ? 'ok' : 'FAIL', item.detail]),
      },
    ],
  }
  report.nextSteps.push('Run mode="release-check" again after fixing the failing items — the checklist regenerates with the current state.')
  return finishReport(report)
}

/** Exposed for tests: the checklist a release produces without touching disk. */
export function releaseChecklist(items: ReleaseItem[], modId: string, target: string, version?: string): string {
  return [
    `# Release checklist — ${modId}`,
    '',
    `Target: ${target}`,
    `Version: ${version ?? 'unknown'}`,
    '',
    ...items.map((item) => `- [${item.ok ? 'x' : ' '}] ${item.id} — ${item.detail}`),
    '',
  ].join('\n')
}

export type { ReleaseItem }
