/**
 * `search` — cross-library lookup.
 *
 * Two trees, one query: a decompiled mod library (`sourceDir`) and the project
 * being written (`libraryDir` / `root`). The report answers three questions at
 * once — does this symbol exist, where is it, and does my project already
 * implement it under the same name?
 */

import path from 'node:path'
import { stat } from 'node:fs/promises'

import { DecompileError } from '../core/errors.js'
import { finishReport, makeReport, type ModuleReport } from '../common/module.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { searchSources } from '../core/search.js'
import type { SourceSearchReport } from '../types.js'
import type { BridgeToolArgs } from './schema.js'

export interface TreeSearch {
  tree: 'library' | 'project'
  directory: string
  report: SourceSearchReport
}

function describe(tree: TreeSearch): string {
  return `${tree.report.matches} match(es) in ${tree.report.filesScanned} file(s)`
}

export async function runSearch(args: BridgeToolArgs): Promise<ModuleReport> {
  const report = makeReport('search', args.root, '', COPYRIGHT_NOTICE)
  const libraryDir = path.resolve(args.cwd, args.sourceDir as string)
  const projectDir = path.resolve(args.cwd, args.libraryDir ?? args.root)

  for (const target of [libraryDir, projectDir]) {
    const info = await stat(target).catch(() => undefined)
    if (info === undefined || !info.isDirectory()) {
      throw new DecompileError('E_BAD_ARGUMENT', `search tree does not exist: ${target}`, {
        hint:
          target === libraryDir
            ? 'Point sourceDir at a decompiled library tree (decompile_mc_mod_jar mode="decompile").'
            : 'Point root/libraryDir at the mod project you are working on.',
      })
    }
  }

  const query = (args.query as string).trim()
  const options = {
    regex: args.regex,
    caseSensitive: args.caseSensitive,
    maxResults: 400,
    maxFiles: args.maxFiles,
  }

  const library = await searchSources(libraryDir, query, options)
  const project = await searchSources(projectDir, query, options)

  report.data = {
    query,
    regex: args.regex,
    caseSensitive: args.caseSensitive,
    library: { directory: libraryDir, matches: library.matches, filesScanned: library.filesScanned },
    project: { directory: projectDir, matches: project.matches, filesScanned: project.filesScanned },
    libraryHits: library.hits.slice(0, 20),
    projectHits: project.hits.slice(0, 20),
    tables: [
      {
        title: 'Library hits',
        headers: ['file:line', 'text'],
        rows: library.hits.slice(0, 10).map((hit) => [`${hit.file}:${hit.line}`, clip(hit.text)]),
      },
      {
        title: 'Project hits',
        headers: ['file:line', 'text'],
        rows: project.hits.slice(0, 10).map((hit) => [`${hit.file}:${hit.line}`, clip(hit.text)]),
      },
    ],
  }

  if (library.matches === 0 && project.matches === 0) {
    report.findings.push({
      severity: 'info',
      code: 'SEARCH_NO_MATCH',
      message: `"${query}" was not found in either tree`,
      suggestion: 'Try a shorter symbol (class simple name, method name) or a registry id such as "minecraft:diamond_sword".',
    })
    report.summary = `no match for "${query}" in 2 tree(s)`
    return finishReport(report)
  }

  if (library.matches > 0 && project.matches > 0) {
    report.findings.push({
      severity: 'info',
      code: 'SEARCH_OVERLAP',
      message: `"${query}" appears in both trees — ${describe({ tree: 'library', directory: libraryDir, report: library })} and ${describe({ tree: 'project', directory: projectDir, report: project })}`,
      suggestion: 'Compare the two implementations before porting: the library one may be the reference, or a duplicate you no longer need.',
    })
  } else if (library.matches > 0) {
    report.findings.push({
      severity: 'info',
      code: 'SEARCH_LIBRARY_ONLY',
      message: `"${query}" exists in the library but not in the project — ${describe({ tree: 'library', directory: libraryDir, report: library })}`,
      suggestion: 'Use bridge mode="cleanup" to turn the containing class into a template before copying it in.',
    })
  } else {
    report.findings.push({
      severity: 'info',
      code: 'SEARCH_PROJECT_ONLY',
      message: `"${query}" exists in the project but not in the library — ${describe({ tree: 'project', directory: projectDir, report: project })}`,
    })
  }

  if (library.truncated || project.truncated) {
    report.findings.push({
      severity: 'warning',
      code: 'SEARCH_TRUNCATED',
      message: 'result list hit its cap; narrow the query or raise maxFiles',
    })
  }

  report.summary = `"${query}": ${library.matches} library hit(s), ${project.matches} project hit(s)`
  report.nextSteps.push('For a class hit, `mc_mod_bridge` mode="cleanup" + mappings turns the library class into readable source.')
  return finishReport(report)
}

function clip(text: string): string {
  const trimmed = text.trim()
  return trimmed.length > 100 ? `${trimmed.slice(0, 97)}...` : trimmed
}
