/**
 * `split-modules` — propose a submodule split for a mod that has outgrown one
 * source set, then generate the Gradle wiring for it.
 *
 * The proposal is read off the package tree: every direct subpackage of the main
 * package becomes a candidate module, and the import graph between them decides
 * which modules depend on which. That is a starting point a human still has to
 * agree with — the report lists the move order and the edges it found, it does
 * not move a single file.
 */

import path from 'node:path'

import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { makeReport, type ModuleReport } from '../../common/module.js'
import type { ForwardToolArgs } from '../schema.js'
import { packageToPath, writeGenerated } from '../util.js'
import { engineeringContext, finding, finishEngineering, projectSources, type ProjectSource } from './shared.js'

interface ProposedModule {
  name: string
  pkg: string
  files: number
  lines: number
  samples: string[]
}

interface ModuleEdge {
  from: string
  to: string
  count: number
}

export async function runSplitModules(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const context = await engineeringContext(args)
  const report = makeReport('split-modules', context.root, '', COPYRIGHT_NOTICE)

  const sources = await projectSources(context.root, args.maxFiles, signal)
  if (sources.length === 0) {
    report.findings.push(
      finding('warning', 'SPLIT_NO_SOURCES', `no Java sources under ${path.join(context.root, 'src/main/java')}`, {
        suggestion: 'Point `root` at the mod project, or move the sources into `src/main/java` first.',
      }),
    )
    report.summary = 'nothing to split'
    return finishEngineering(report, args)
  }

  if (context.guessedPackage) {
    report.findings.push(
      finding('info', 'SPLIT_GUESSED_PACKAGE', `main package was guessed as "${context.pkg}"`, {
        suggestion: 'Write `mod_group_id` into gradle.properties so module names derive from the real package.',
      }),
    )
  }

  const modules = groupModules(sources, context.pkg)
  const edges = moduleEdges(sources, context.pkg, modules)

  if (modules.length <= 1) {
    report.findings.push(
      finding('info', 'SPLIT_SINGLE_PACKAGE', `only ${modules.length} package group found; a split is not worth it yet`, {
        suggestion: 'Split once at least three groups exist — usually api / core / client / compat.',
      }),
    )
  }

  for (const cycle of findCycles(edges)) {
    report.findings.push(
      finding('warning', 'SPLIT_CYCLE', `mutual dependency between ${cycle.join(' and ')}`, {
        suggestion: 'Move the shared types into an `api` module both sides depend on; a cycle cannot be built by Gradle.',
      }),
    )
  }

  const write = async (absolute: string, text: string): Promise<void> => {
    const file = await writeGenerated(absolute, text, { dryRun: args.dryRun, overwrite: args.overwrite })
    report.files.push(file)
  }

  const settings = settingsScript(context.modId, modules)
  await write(path.join(context.root, 'settings.gradle.kts'), settings)
  for (const module of modules) {
    await write(
      path.join(context.root, 'modules', module.name, 'build.gradle.kts'),
      moduleScript(module, edges.filter((edge) => edge.from === module.name)),
    )
  }
  await write(path.join(context.root, 'modules', 'README.md'), modulesReadme(context.pkg, modules, edges))

  report.summary = `${modules.length} candidate module(s), ${edges.length} inter-module edge(s), ${report.files.length} file(s) ${args.dryRun ? 'planned' : 'written'}`
  report.notes.push(
    'Candidate modules are the direct subpackages of the main package; move packages, do not rewrite them.',
    'A Gradle module may only depend on a module with no path back to it — the cycles listed above are the ones to break first.',
    'Keep resources (`src/main/resources`) in the loader-facing project: assets are not split by package.',
    'If `build-matrix` already wrote settings.gradle.kts, merge the `include(...)` lines instead of replacing the file.',
  )
  if (args.dryRun) report.notes.push('dryRun is on: nothing was written.')
  report.nextSteps.push('Agree on the module list, then move one package per commit so the build stays green.')
  report.nextSteps.push('Run `api-compat` afterwards if the split changed any public type location.')

  report.data = {
    mermaid: modulesMermaid(modules, edges),
    tables: [
      {
        title: 'Candidate modules',
        headers: ['module', 'package', 'files', 'lines', 'examples'],
        rows: modules.map((module) => [
          module.name,
          module.pkg,
          String(module.files),
          String(module.lines),
          module.samples.slice(0, 3).join(', '),
        ]),
      },
      {
        title: 'Dependencies found',
        headers: ['from', 'to', 'imports'],
        rows: edges.map((edge) => [edge.from, edge.to, String(edge.count)]),
      },
    ],
    moduleCount: modules.length,
    edgeCount: edges.length,
    dryRun: args.dryRun,
  }
  return finishEngineering(report, args)
}

function groupModules(sources: readonly ProjectSource[], pkg: string): ProposedModule[] {
  const byName = new Map<string, ProposedModule>()
  for (const source of sources) {
    const declared = /^\s*package\s+([\w.]+)\s*;/m.exec(source.text)?.[1] ?? pkg
    const relative = declared === pkg ? '' : declared.startsWith(`${pkg}.`) ? declared.slice(pkg.length + 1) : declared
    const name = relative === '' ? 'core' : (relative.split('.')[0] as string)
    const module = byName.get(name) ?? { name, pkg: declared, files: 0, lines: 0, samples: [] }
    module.files += 1
    module.lines += source.text.split(/\r?\n/).length
    module.pkg = commonPrefix(module.pkg, declared) || declared
    if (module.samples.length < 3) module.samples.push(source.relative.replace(/\.java$/, '').split('/').pop() ?? source.relative)
    byName.set(name, module)
  }
  return [...byName.values()].sort((left, right) => right.files - left.files || left.name.localeCompare(right.name))
}

function commonPrefix(left: string, right: string): string {
  const a = left.split('.')
  const b = right.split('.')
  const out: string[] = []
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) break
    out.push(a[index] as string)
  }
  return out.join('.')
}

function moduleEdges(sources: readonly ProjectSource[], pkg: string, modules: readonly ProposedModule[]): ModuleEdge[] {
  const owners = new Map(modules.map((module) => [module.name, module.pkg]))
  const counts = new Map<string, number>()
  for (const source of sources) {
    const declared = /^\s*package\s+([\w.]+)\s*;/m.exec(source.text)?.[1] ?? pkg
    const relative = declared === pkg ? '' : declared.startsWith(`${pkg}.`) ? declared.slice(pkg.length + 1) : declared
    const from = relative === '' ? 'core' : (relative.split('.')[0] as string)
    const importLines = source.text.split(/\r?\n/).filter((line) => line.trim().startsWith('import '))
    for (const line of importLines) {
      const imported = /import\s+(?:static\s+)?([\w.]+)/.exec(line)?.[1]
      if (imported === undefined || !imported.startsWith(`${pkg}.`)) continue
      const rest = imported.slice(pkg.length + 1)
      const to = rest.split('.')[0] as string
      if (to === from) continue
      if (!owners.has(to) || !owners.has(from)) continue
      const key = `${from}->${to}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([key, count]) => {
      const [from, to] = key.split('->') as [string, string]
      return { from, to, count }
    })
    .sort((left, right) => right.count - left.count)
}

function findCycles(edges: readonly ModuleEdge[]): string[][] {
  const cycles: string[][] = []
  const seen = new Set<string>()
  for (const edge of edges) {
    const reverse = edges.find((candidate) => candidate.from === edge.to && candidate.to === edge.from)
    if (reverse === undefined) continue
    const key = [edge.from, edge.to].sort().join('|')
    if (seen.has(key)) continue
    seen.add(key)
    cycles.push([edge.from, edge.to])
  }
  return cycles
}

function settingsScript(modId: string, modules: readonly ProposedModule[]): string {
  const includes = modules.map((module) => `include(":modules:${module.name}")`).join('\n')
  return `// Generated by mc_mod_forward (split-modules). Merge with an existing settings.gradle.kts if you have one.
rootProject.name = "${modId}"

${includes}
`
}

function moduleScript(module: ProposedModule, outbound: readonly ModuleEdge[]): string {
  const deps = outbound
    .filter((edge) => edge.to !== module.name)
    .map((edge, index, all) => (all.findIndex((candidate) => candidate.to === edge.to) === index ? `    implementation(project(":modules:${edge.to}"))` : ''))
    .filter(Boolean)
    .join('\n')
  return `// Generated by mc_mod_forward (split-modules) for the ${module.name} module.
// Owns ${module.files} file(s) in ${module.pkg}.
plugins {
    java
}

java {
    toolchain.languageVersion.set(JavaLanguageVersion.of(21))
}

dependencies {
${deps === '' ? '    // No sibling dependencies found: this module is a leaf.' : deps}
}
`
}

function modulesReadme(pkg: string, modules: readonly ProposedModule[], edges: readonly ModuleEdge[]): string {
  const lines = [
    '# Module split plan',
    '',
    `Main package: \`${pkg}\``,
    '',
    '| module | files | lines | package |',
    '| --- | --- | --- | --- |',
    ...modules.map((module) => `| \`${module.name}\` | ${module.files} | ${module.lines} | \`${module.pkg}\` |`),
    '',
    '## Dependencies found',
    '',
  ]
  if (edges.length === 0) lines.push('_None: the modules are independent today._')
  for (const edge of edges) lines.push(`- \`${edge.from}\` → \`${edge.to}\` (${edge.count} import(s))`)
  lines.push(
    '',
    '## Move order',
    '',
    '1. Create each module directory and a `build.gradle.kts` (generated here).',
    '2. Move the leaf modules first — the ones nothing points at.',
    '3. Move the modules that depend on them last.',
    '4. Keep `src/main/resources` in the loader-facing project.',
    '',
    `Sources belong under \`modules/<name>/src/main/java/${packageToPath(pkg)}/...\`.`,
    '',
  )
  return lines.join('\n')
}

function modulesMermaid(modules: readonly ProposedModule[], edges: readonly ModuleEdge[]): string {
  const lines = ['graph LR']
  for (const module of modules) lines.push(`  ${module.name}["${module.name} (${module.files})"]`)
  for (const edge of edges) lines.push(`  ${edge.from} -->|${edge.count}| ${edge.to}`)
  return lines.join('\n')
}