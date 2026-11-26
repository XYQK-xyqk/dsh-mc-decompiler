/**
 * Jar-in-Jar support for `mc_mod_audit`.
 *
 * A Fabric host jar often holds no classes of its own: everything lives in
 * `META-INF/jars/*.jar`. Without this, an audit of such a jar reports a clean
 * scan of nothing. With `includeNestedJars`, the same mode runs over every
 * payload and the findings come back in one report, each tagged with the
 * payload it came from.
 */

import { throwIfAborted } from '../core/errors.js'
import { withNestedJars, type NestedJarPayload } from '../core/nested-jars.js'
import { ZipArchive } from '../core/zip.js'
import type { ModuleFinding, ModuleReport } from '../common/module.js'
import type { AuditToolArgs } from './schema.js'

/** What one payload contributed, for the summary table. */
export interface NestedAuditRun {
  entry: string
  fileName: string
  sizeBytes: number
  classes: number
  findings: number
  errors: number
  warnings: number
  error?: string
}

export interface NestedAuditMerge {
  findings: ModuleFinding[]
  /** `nested:` prefixed notes about selection and per-payload failures. */
  warnings: string[]
  notes: string[]
  runs: NestedAuditRun[]
  /** True when every payload failed, so the caller can drop `ok`. */
  allFailed: boolean
}

/**
 * Run `runOne` over every nested payload and collect what came back.
 *
 * Selection limits (count, size, glob) are enforced by `withNestedJars`; the
 * scratch directory it creates is removed on every path, including errors.
 */
export async function collectNestedAudit(
  args: AuditToolArgs,
  signal: AbortSignal | undefined,
  runOne: (childArgs: AuditToolArgs) => Promise<ModuleReport>,
): Promise<NestedAuditMerge> {
  const merge: NestedAuditMerge = { findings: [], warnings: [], notes: [], runs: [], allFailed: false }
  const archive = await ZipArchive.open(args.jarPath)
  try {
    const { nestedJarResults } = await withNestedJars(
      archive,
      { filter: args.nestedJarFilter, parentDir: args.outputDir },
      async (payloads: NestedJarPayload[]) => {
        for (const payload of payloads) {
          throwIfAborted(signal, `The ${args.mode} audit of ${payload.entry}`)
          const childArgs: AuditToolArgs = { ...args, jarPath: String(payload.path), includeNestedJars: false }
          let child: ModuleReport | undefined
          let failure: string | undefined
          try {
            child = await runOne(childArgs)
          } catch (error) {
            failure = error instanceof Error ? error.message : String(error)
          }
          if (child === undefined) {
            merge.runs.push({
              entry: payload.entry,
              fileName: payload.fileName,
              sizeBytes: payload.sizeBytes,
              classes: 0,
              findings: 0,
              errors: 0,
              warnings: 0,
              error: failure ?? 'the audit produced no report',
            })
            merge.warnings.push(`nested: ${payload.entry} failed — ${failure ?? 'no report'}`)
            continue
          }
          for (const finding of child.findings) merge.findings.push({ ...finding, sourceJar: payload.entry })
          for (const note of child.notes) merge.notes.push(`${payload.entry}: ${note}`)
          merge.runs.push({
            entry: payload.entry,
            fileName: payload.fileName,
            sizeBytes: payload.sizeBytes,
            classes: await countPayloadClasses(String(payload.path), child),
            findings: child.findings.length,
            errors: child.errors,
            warnings: child.warnings,
          })
        }
        return merge.runs
      },
    )
    if (nestedJarResults === undefined) {
      merge.warnings.push(
        `nested: no Jar-in-Jar payload matched, so ${args.mode} ran on the parent jar only`,
      )
      return merge
    }
    merge.allFailed = merge.runs.length > 0 && merge.runs.every((run) => run.error !== undefined)
    return merge
  } finally {
    await archive.close()
  }
}

/**
 * How many classes the payload holds. Only some modes report a class count in
 * `data`, so the archive is counted directly and the report is a fallback.
 */
async function countPayloadClasses(payloadPath: string, report: ModuleReport): Promise<number> {
  try {
    const archive = await ZipArchive.open(payloadPath)
    try {
      const classes = archive.entries.filter((entry) => /\.class$/i.test(entry.name)).length
      if (classes > 0) return classes
    } finally {
      await archive.close()
    }
  } catch {
    // fall through to whatever the report says
  }
  const data = report.data as Record<string, unknown> | undefined
  const value = data?.classes ?? data?.classesScanned
  return typeof value === 'number' ? value : 0
}