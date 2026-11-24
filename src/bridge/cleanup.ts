/**
 * `cleanup` — decompiled tree → reusable template.
 *
 * Two passes, both opt-in and both reported:
 *  1. strip decompiler residue (Vineflower "// $VF: synthetic method" lines,
 *     "synthetic" / "bridge" / "package" block markers, CFR "// line N") that
 *     never belonged to the original source;
 *  2. apply a mapping table so obfuscated class/member names become readable.
 *
 * The input tree is never modified: everything lands in `outputDir`.
 */

import { copyFile, mkdir, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

import { DecompileError } from '../core/errors.js'
import { finishReport, makeReport, type ModuleReport } from '../common/module.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { loadMappings } from '../core/mappings.js'
import { renameDecompiledSources } from '../core/rename.js'
import type { BridgeToolArgs } from './schema.js'
import { normalizeSlashes, readTextFileSafe, writeGenerated } from '../forward/util.js'

/** Decompiler residue left behind by Vineflower / Fernflower / CFR. */
const RESIDUE: Array<{ id: string; pattern: RegExp }> = [
  { id: 'vineflower-synthetic', pattern: /^\s*\/\/\s*\$VF:\s*synthetic method\s*$/gm },
  { id: 'vineflower-directive', pattern: /^\s*\/\/\s*\$[A-Z]{2}:[^\n]*$/gm },
  { id: 'synthetic-marker', pattern: /^\s*\/\*\s*synthetic\s*\*\/\s*$/gm },
  { id: 'bridge-marker', pattern: /^\s*\/\*\s*bridge\s*\*\/\s*$/gm },
  { id: 'package-marker', pattern: /^\s*\/\*\s*package\s*\*\/\s*$/gm },
  { id: 'compiled-code', pattern: /^\s*\/\*\s*compiled code\s*\*\/\s*$/gm },
  { id: 'inline-synthetic', pattern: /\s*\/\*\s*synthetic\s*\*\/\s*/g },
  { id: 'cfr-line-numbers', pattern: /^\s*\/\/\s*line\s+\d+\s*$/gm },
]

export interface ResidueResult {
  text: string
  removed: number
  kinds: Record<string, number>
}

/** Strip decompiler markers from one source file. */
export function stripResidue(text: string): ResidueResult {
  let current = text
  let removed = 0
  const kinds: Record<string, number> = {}
  for (const marker of RESIDUE) {
    const before = current
    current = current.replace(marker.pattern, () => {
      kinds[marker.id] = (kinds[marker.id] ?? 0) + 1
      removed += 1
      // Keep the newline for line-anchored patterns so line numbers stay stable.
      return marker.id === 'inline-synthetic' ? '' : '\n'
    })
    if (before !== current && kinds[marker.id] === undefined) kinds[marker.id] = 1
  }
  // Collapse the blank lines the removals leave behind.
  current = current.replace(/\n{3,}/g, '\n\n')
  return { text: current, removed, kinds }
}

async function listJavaFiles(root: string, limit: number): Promise<string[]> {
  const files: string[] = []
  const queue = [root]
  while (queue.length > 0 && files.length < limit) {
    const current = queue.shift() as string
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const absolute = path.join(current, entry.name)
      if (entry.isDirectory()) queue.push(absolute)
      else if (entry.isFile() && entry.name.endsWith('.java')) files.push(absolute)
    }
  }
  return files
}

export async function runCleanup(args: BridgeToolArgs): Promise<ModuleReport> {
  const sourceDir = path.resolve(args.cwd, args.sourceDir as string)
  const info = await stat(sourceDir).catch(() => undefined)
  const report = makeReport('cleanup', sourceDir, '', COPYRIGHT_NOTICE)
  if (info === undefined || !info.isDirectory()) {
    throw new DecompileError('E_BAD_ARGUMENT', `source directory does not exist: ${sourceDir}`, {
      hint: 'Point sourceDir at the output of a decompile run (mode="decompile" with outputDir).',
    })
  }

  const outputDir = path.resolve(args.cwd, args.outputDir ?? `${sourceDir}-template`)
  const outputInfo = await stat(outputDir).catch(() => undefined)
  if (outputInfo !== undefined && !args.overwrite) {
    report.findings.push({
      severity: 'warning',
      code: 'OUTPUT_EXISTS',
      message: `output directory already exists: ${outputDir}`,
      suggestion: 'Pass overwrite: true, or pick another outputDir — the source tree is never modified.',
    })
    return finishReport(report)
  }

  const files = await listJavaFiles(sourceDir, args.maxFiles)
  if (files.length === 0) {
    report.findings.push({
      severity: 'error',
      code: 'NO_SOURCES',
      message: `no .java files under ${sourceDir}`,
      suggestion: 'Decompile the jar first; cleanup works on sources, not class files.',
    })
    return finishReport(report)
  }

  let stripped = 0
  const kinds: Record<string, number> = {}
  const samples: Array<{ file: string; removed: number }> = []

  for (const file of files) {
    const relative = normalizeSlashes(path.relative(sourceDir, file))
    const text = await readTextFileSafe(file)
    if (text === null) continue
    const result = stripResidue(text)
    stripped += result.removed
    for (const [kind, count] of Object.entries(result.kinds)) kinds[kind] = (kinds[kind] ?? 0) + count
    if (result.removed > 0 && samples.length < 12) samples.push({ file: relative, removed: result.removed })

    if (args.dryRun) continue
    const target = path.join(outputDir, relative)
    await mkdir(path.dirname(target), { recursive: true })
    if (result.removed === 0) {
      await copyFile(file, target)
    } else {
      const outcome = await writeGenerated(target, result.text, { overwrite: true })
      report.files.push({ path: target, bytes: outcome.bytes, action: outcome.action })
    }
  }

  if (!args.dryRun && report.files.length < files.length) {
    report.notes.push(`${files.length - report.files.length} file(s) were copied unchanged.`)
  }

  report.findings.push({
    severity: 'info',
    code: 'RESIDUE_STRIPPED',
    message: `${stripped} decompiler marker(s) removed across ${files.length} source file(s)`,
    suggestion: stripped === 0 ? 'Nothing to strip: this tree may come from CFR/Procyon without markers.' : undefined,
  })

  if (args.mappingsSource !== undefined) {
    try {
      const table = await loadMappings({
        source: args.mappingsSource,
        mcVersion: args.mcVersion,
        path: args.mappingsPath,
        signal: undefined,
      })
      if (table.warning !== undefined) {
        report.findings.push({ severity: 'warning', code: 'MAPPINGS_DEGRADED', message: table.warning })
      }
      if (!args.dryRun) {
        const renameResult = await renameDecompiledSources(outputDir, table, { rewriteContent: args.rewriteContent })
        report.findings.push({
          severity: 'info',
          code: 'MAPPINGS_APPLIED',
          message:
            `${renameResult.renamedFiles} file(s) renamed, ${renameResult.rewrittenFiles} rewritten, ` +
            `${renameResult.skipped} skipped, ${table.stats.classes} class mapping(s) loaded`,
        })
        for (const sample of renameResult.samples.slice(0, 8)) {
          report.notes.push(`renamed ${sample.from} → ${sample.to}`)
        }
        for (const warning of renameResult.warnings.slice(0, 5)) {
          report.findings.push({ severity: 'warning', code: 'RENAME_WARNING', message: warning })
        }
      } else {
        report.notes.push(`dry run: ${table.stats.classes} class mapping(s) would be applied`)
      }
    } catch (error) {
      report.findings.push({
        severity: 'warning',
        code: 'MAPPINGS_FAILED',
        message: `mapping pass skipped: ${(error as Error).message}`,
      })
    }
  } else {
    report.notes.push('No mappings requested: identifiers stay as the decompiler named them (pass mappingsSource + mcVersion to rename).')
  }

  report.summary = `${files.length} file(s), ${stripped} marker(s) stripped${args.dryRun ? ' (dry run)' : ` → ${outputDir}`}`
  report.data = {
    sourceDir,
    outputDir,
    files: files.length,
    stripped,
    kinds,
    samples,
    dryRun: args.dryRun,
    mappings: args.mappingsSource,
    tables: [
      {
        title: 'Stripped markers',
        headers: ['marker', 'count'],
        rows: Object.entries(kinds).map(([kind, count]) => [kind, String(count)]),
      },
    ],
  }
  report.nextSteps.push('Review the template for decompiler artefacts that are not markers: cast chains, ternaries, statics — the compiler accepts them, a reviewer will not.')
  return finishReport(report)
}
