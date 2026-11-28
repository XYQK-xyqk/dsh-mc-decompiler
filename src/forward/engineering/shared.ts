/**
 * Shared plumbing for the engineering modes (`enableEngineering`).
 *
 * The eight engineering modes read the same three facts — project root, mod id,
 * main package — and all of them write files through the same dry-run aware
 * helper, so that knowledge lives here once instead of eight times.
 */

import path from 'node:path'

import { finishReport, type ModuleFinding, type ModuleReport, type ModuleSeverity } from '../../common/module.js'
import { applyReportTier } from '../../common/tiers.js'
import { readTextFile, walkFiles } from '../../toolkit/javasource.js'
import type { ForwardTarget } from '../types.js'
import { profileFor } from '../types.js'
import type { ForwardToolArgs } from '../schema.js'
import { detectFlavor, detectModId, packageToPath } from '../util.js'

export interface EngineeringContext {
  root: string
  modId: string
  pkg: string
  loader: string | undefined
  mcVersion: string | undefined
  /** De-duplicated, order preserved. */
  targets: ForwardTarget[]
  /** `modId` was guessed rather than read from metadata. */
  guessedModId: boolean
  /** `pkg` was guessed rather than read from the project. */
  guessedPackage: boolean
}

export async function engineeringContext(args: ForwardToolArgs): Promise<EngineeringContext> {
  const flavor = await detectFlavor(args.root)
  const detected = await detectModId(args.root)
  return {
    root: args.root,
    modId: args.modId ?? detected ?? 'examplemod',
    pkg: flavor.mainPackage ?? 'com.example.mod',
    loader: flavor.loader,
    mcVersion: flavor.mcVersion,
    targets: uniqueTargets(args.targets.length > 0 ? args.targets : [args.target]),
    guessedModId: args.modId === undefined && detected === undefined,
    guessedPackage: flavor.mainPackage === undefined,
  }
}

/** De-duplicate targets while keeping the caller's order. */
export function uniqueTargets(targets: readonly ForwardTarget[]): ForwardTarget[] {
  const seen = new Set<string>()
  const out: ForwardTarget[] = []
  for (const target of targets) {
    if (seen.has(target)) continue
    seen.add(target)
    out.push(target)
  }
  return out
}

/** `neoforge 1.21.1` → `1.21.1-neoforge` (a legal directory name). */
export function targetSlug(target: ForwardTarget): string {
  const profile = profileFor(target)
  return `${profile.mcVersion}-${profile.loader}`
}

export interface ProjectSource {
  /** `com/example/mod/Foo.java` relative to the source root. */
  relative: string
  absolute: string
  text: string
  /**
   * Which reader should parse this file. Optional so an existing caller that
   * builds a source object by hand keeps working; when omitted the extension
   * decides.
   */
  language?: 'java' | 'kotlin'
}

/** Source roots scanned for API surface: Java first, then Kotlin (1.7.0). */
export const SOURCE_ROOTS = [
  { language: 'java' as const, directory: path.join('src', 'main', 'java'), extension: '.java' },
  { language: 'kotlin' as const, directory: path.join('src', 'main', 'kotlin'), extension: '.kt' },
]

/**
 * Every Java and Kotlin file under `src/main/java` and `src/main/kotlin`, in
 * walk order; Java first so a mixed project keeps a stable type order. A pure
 * Java project walks exactly the files it walked before 1.7.0.
 */
export async function projectSources(
  root: string,
  maxFiles: number | undefined,
  signal?: AbortSignal,
): Promise<ProjectSource[]> {
  const out: ProjectSource[] = []
  const budget = maxFiles ?? 20_000
  for (const sourceRoot of SOURCE_ROOTS) {
    if (out.length >= budget) break
    const directory = path.join(root, sourceRoot.directory)
    const relatives = await walkFiles(directory, (relative) => relative.toLowerCase().endsWith(sourceRoot.extension), {
      maxFiles: budget - out.length,
      ...(signal === undefined ? {} : { signal }),
    })
    for (const relative of relatives) {
      if (signal?.aborted === true) return out
      if (out.length >= budget) return out
      const absolute = path.join(directory, relative)
      const text = await readTextFile(absolute)
      if (text === undefined) continue
      out.push({ relative, absolute, text, language: sourceRoot.language })
    }
  }
  return out
}

/** Files outside `src/main/java` (gradle scripts, metadata) that a mode wants. */
export async function projectFile(root: string, ...segments: string[]): Promise<string | null> {
  return (await readTextFile(path.join(root, ...segments))) ?? null
}

export function finding(
  severity: ModuleSeverity,
  code: string,
  message: string,
  extra: { file?: string; line?: number; suggestion?: string } = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

/** Apply the requested report tier; every engineering mode ends here. */
export function finishEngineering(report: ModuleReport, args: ForwardToolArgs): ModuleReport {
  // finishReport sorts the findings and computes ok / errors / warnings / infos;
  // the tier then decides how much of that reaches the caller. Skipping the first
  // step left every engineering report claiming `ok: true` with zero counts.
  return applyReportTier(finishReport(report), args.reportTier)
}

/** Quote a JSON string body safely for a Kotlin/Groovy build script. */
export function gradleString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** A Java package path segment helper kept next to the context builders. */
export function sourceDirFor(pkg: string): string {
  return packageToPath(pkg)
}