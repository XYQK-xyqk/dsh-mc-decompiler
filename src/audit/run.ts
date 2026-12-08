/**
 * `mc_mod_audit` dispatcher.
 *
 * One jar scan is shared by the modes that need class data; the archive is
 * always closed, including on the error path. `bytecode-diff` manages its own
 * two scans because it needs both sides.
 */

import { readFile } from 'node:fs/promises'

import { DecompileError, throwIfAborted } from '../core/errors.js'
import { scanEncryption } from '../core/encryption.js'
import { scanRisks } from '../core/risks.js'
import type { ModuleReport } from '../common/module.js'
import { applyReportTier, tierBasePath, writeSarifFile, writeTierFiles } from '../common/tiers.js'
import { closeScan, scanJar, type AuditScan } from './scan.js'
import { analyzeObfuscation, adjustVerdictForProtector, runNative, runObfuscation, runReflection, runStrings } from './modes-core.js'
import { exportRuleLibrary, parseRuleLibrary, runBytecodeDiff, runClassLoader, runRiskReport, runRules, BUILTIN_RULES } from './modes-extra.js'
import { runCallChain, runConstants, runControlFlow } from './modes-flow.js'
import { runLocate } from './locate.js'
import { runMixinConflict } from './mixin-conflict.js'
import { runDataflow, runInterpret } from './modes-deep.js'
import { runObfuscationPipeline } from './pipeline.js'
import { runMixinTrace } from './mixin-trace.js'
import { runArchMap } from './architecture.js'
import { runSemanticRules } from './semantic.js'
import { runTaintFlow } from './deep/taint.js'
import { runFlattenRecover } from './deep/flatten.js'
import { runReachability } from './deep/reach.js'
import { runImplGraph } from './deep/implgraph.js'
import { runBytecodeRules } from './deep/rulesdsl.js'
import { runEncryptedConstants } from './deep/encrypted.js'
import { runLicenseAudit } from './license.js'
import { collectNestedAudit, type NestedAuditMerge } from './nested.js'
import type { AuditToolArgs } from './schema.js'

export interface RunAuditContext {
  signal?: AbortSignal
}

/** Warn on a report whose scan stopped at the class / byte cap. */
function noteTruncation(report: ModuleReport, scan: AuditScan): ModuleReport {
  // A capped scan used to look exactly like a complete one: maxClasses dropped the
  // rest of the jar without changing the verdict. Say so, so a "clean" result from
  // a partial scan reads as partial.
  if (scan.truncated && !report.findings.some((item) => item.code === 'SCAN_TRUNCATED')) {
    report.findings.push({
      severity: 'warning',
      code: 'SCAN_TRUNCATED',
      message: `scanned ${scan.classesScanned} class(es) and skipped ${scan.classesSkipped}: the maxClasses / maxClassBytes cap stopped the scan, so this report covers only part of the jar`,
      suggestion: 'Raise maxClasses (default 5000) or maxClassBytes and run the mode again before trusting a clean verdict.',
    })
  }
  return report
}

/** Scan, hand the result to `body`, and always close the archive. */
async function withScan(
  args: AuditToolArgs,
  signal: AbortSignal | undefined,
  body: (scan: AuditScan) => Promise<ModuleReport> | ModuleReport,
): Promise<ModuleReport> {
  const scan = await scanJar(args.jarPath, { maxClasses: args.maxClasses, maxClassBytes: args.maxClassBytes, signal })
  try {
    throwIfAborted(signal, `The ${args.mode} scan`)
    return noteTruncation(await body(scan), scan)
  } finally {
    await closeScan(scan)
  }
}

async function loadRuleLibrary(args: AuditToolArgs) {
  if (args.rulesPath === undefined) return BUILTIN_RULES
  let text: string
  try {
    text = await readFile(args.rulesPath, 'utf8')
  } catch {
    throw new DecompileError('E_JAR_NOT_FOUND', `rule file does not exist: ${args.rulesPath}`, {
      hint: 'Pass rulesPath to a JSON rule file, or omit it to scan with the builtin baseline.',
    })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new DecompileError('E_BAD_ARGUMENT', `rule file is not valid JSON: ${(error as Error).message}`)
  }
  return parseRuleLibrary(parsed)
}

/**
 * Apply the requested export tier. The tier never changes what the mode found —
 * only how much of it travels back — and `raw` additionally writes the three
 * files next to the jar when an `outputDir` was given.
 */
async function finishAudit(report: ModuleReport, args: AuditToolArgs): Promise<ModuleReport> {
  const shaped = applyReportTier(report, args.reportTier)
  if (args.reportTier === 'sarif' && args.outputDir !== undefined) {
    const written = await writeSarifFile(report, tierBasePath(args.outputDir, report.mode))
    if (written.path === undefined) {
      report.findings.push({ severity: 'warning', code: 'TIER_EXPORT_FAILED', message: written.error ?? 'the SARIF log could not be written' })
    } else {
      report.files.push({ path: written.path, bytes: 0, action: 'created' })
      report.notes.push(`sarif tier wrote ${written.path}`)
    }
  }
  if (args.reportTier === 'raw' && args.outputDir !== undefined) {
    const base = tierBasePath(args.outputDir, report.mode)
    const files = await writeTierFiles(report, base)
    const written = [files.summary, files.detailed, files.raw].filter((path): path is string => path !== undefined)
    for (const path of written) report.files.push({ path, bytes: 0, action: 'created' })
    if (written.length > 0) report.notes.push(`raw tier wrote ${written.length} report file(s) under ${args.outputDir}`)
    for (const problem of files.errors) {
      report.findings.push({ severity: 'warning', code: 'TIER_EXPORT_FAILED', message: problem })
    }
  }
  return shaped
}

export async function runAudit(args: AuditToolArgs, context: RunAuditContext = {}): Promise<ModuleReport> {
  const signal = context.signal
  throwIfAborted(signal, 'The audit run')
  let report = await runAuditCore(args, signal)
  // license-audit reads the payloads itself to build one matrix, so the generic
  // per-payload merge would audit the same jars twice.
  if (args.includeNestedJars === true && args.mode !== 'license-audit') report = await mergeNestedAudit(args, signal, report)
  const finished = await finishAudit(report, args)
  // v3.0.0: a deprecated argument spelling leaves a line here, so an agent
  // reading the report learns the canonical name instead of repeating the alias.
  if (args.notes.length > 0) finished.notes.push(...args.notes)
  return finished
}

/**
 * One audit, no tier shaping yet: `runAudit` needs the untrimmed report so
 * Jar-in-Jar findings can be merged in before the tier is applied.
 */
async function runAuditCore(args: AuditToolArgs, signal: AbortSignal | undefined): Promise<ModuleReport> {
  let current: AuditScan | undefined
  try {
    return await dispatchAudit(args, signal, (scan) => {
      current = scan
    })
  } finally {
    if (current !== undefined) await closeScan(current)
  }
}

/**
 * Run the same mode over every nested payload and fold the findings in.
 *
 * Payload failures never sink the whole call: they are reported per payload,
 * and only a run where every payload failed drops `ok`.
 */
async function mergeNestedAudit(
  args: AuditToolArgs,
  signal: AbortSignal | undefined,
  report: ModuleReport,
): Promise<ModuleReport> {
  let merge: NestedAuditMerge
  try {
    merge = await collectNestedAudit(args, signal, (childArgs) => runAuditCore(childArgs, signal))
  } catch (error) {
    report.findings.push({
      severity: 'warning',
      code: 'NESTED_JARS_FAILED',
      message: `could not read the Jar-in-Jar payloads: ${error instanceof Error ? error.message : String(error)}`,
      suggestion: 'Extract the payload from META-INF/jars/ yourself and audit that file.',
    })
    return report
  }
  report.findings.push(...merge.findings)
  report.notes.push(...merge.notes)
  for (const warning of merge.warnings) {
    report.findings.push({ severity: 'warning', code: 'NESTED_JAR_WARNING', message: warning })
  }
  if (merge.allFailed) report.ok = false
  const data = (report.data ?? {}) as Record<string, unknown>
  data.nestedJars = merge.runs
  const tables = Array.isArray(data.tables) ? (data.tables as Array<Record<string, unknown>>) : []
  tables.push({
    title: 'Nested jars',
    headers: ['Payload', 'Classes', 'Findings', 'Errors', 'Status'],
    rows: merge.runs.map((run) => [
      run.entry,
      String(run.classes),
      String(run.findings),
      String(run.errors),
      run.error === undefined ? 'ok' : `failed: ${run.error}`,
    ]),
  })
  data.tables = tables
  report.data = data
  if (merge.runs.length > 0) {
    report.summary = `${report.summary} Jar-in-Jar: ${merge.runs.length} payload(s) audited with the same mode.`.trim()
  }
  return report
}

async function dispatchAudit(
  args: AuditToolArgs,
  signal: AbortSignal | undefined,
  remember: (scan: AuditScan) => void,
): Promise<ModuleReport> {
  switch (args.mode) {
    case 'obfuscation': {
      const scan = await scanJar(args.jarPath, { maxClasses: args.maxClasses, maxClassBytes: args.maxClassBytes, signal })
      remember(scan)
      const encryption = await scanEncryption(scan.archive, { signal })
      return noteTruncation(runObfuscation(scan, args, encryption), scan)
    }
    case 'strings':
      return await withScan(args, signal, (scan) => runStrings(scan, args))
    case 'native':
      return await withScan(args, signal, (scan) => runNative(scan, args))
    case 'reflection':
      return await withScan(args, signal, (scan) => runReflection(scan, args))
    case 'classloader':
      return await withScan(args, signal, (scan) => runClassLoader(scan, args))
    case 'rules': {
      const library = await loadRuleLibrary(args)
      const report = await withScan(args, signal, (scan) => runRules(scan, args, library))
      if (args.exportRules) {
        const written = await exportRuleLibrary(args, library)
        report.files.push({ path: written.path, bytes: written.bytes, action: 'created' })
        report.notes.push(`rule library exported to ${written.path}`)
      }
      return report
    }
    case 'bytecode-diff':
      return await runBytecodeDiff(args)
    case 'cfg':
      return await withScan(args, signal, (scan) => runControlFlow(scan, args))
    case 'constants':
      return await withScan(args, signal, (scan) => runConstants(scan, args))
    case 'callchain':
      return await withScan(args, signal, (scan) => runCallChain(scan, args))
    case 'locate':
      return await withScan(args, signal, (scan) => runLocate(scan, args, signal))
    case 'mixin-conflict':
      return await withScan(args, signal, (scan) => runMixinConflict(scan, args, signal))
    case 'dataflow':
      return await withScan(args, signal, (scan) => runDataflow(scan, args))
    case 'obfuscation-pipeline':
      return await withScan(args, signal, (scan) => runObfuscationPipeline(scan, args))
    case 'mixin-trace':
      return await withScan(args, signal, (scan) => runMixinTrace(scan, args, signal))
    case 'interpret':
      return await withScan(args, signal, (scan) => runInterpret(scan, args))
    case 'arch-map':
      return await withScan(args, signal, (scan) => runArchMap(scan, args))
    case 'semantic-rules':
      return await withScan(args, signal, (scan) => runSemanticRules(scan, args, signal))
    case 'taint-flow':
      return await withScan(args, signal, (scan) => runTaintFlow(scan, args, signal))
    case 'flatten-recover':
      return await withScan(args, signal, (scan) => runFlattenRecover(scan, args, signal))
    case 'reachability':
      return await withScan(args, signal, (scan) => runReachability(scan, args, signal))
    case 'impl-graph':
      return await withScan(args, signal, (scan) => runImplGraph(scan, args, signal))
    case 'bytecode-rules':
      return await withScan(args, signal, (scan) => runBytecodeRules(scan, args, signal))
    case 'encrypted-constants':
      return await withScan(args, signal, (scan) => runEncryptedConstants(scan, args, signal))
    case 'license-audit':
      return await runLicenseAudit(args, signal, remember)
    case 'risk-report': {
      const scan = await scanJar(args.jarPath, { maxClasses: args.maxClasses, maxClassBytes: args.maxClassBytes, signal })
      remember(scan)
      const encryption = await scanEncryption(scan.archive, { signal })
      const risks = await scanRisks(args.jarPath, { archive: scan.archive, signal })
      const obfuscation = adjustVerdictForProtector(analyzeObfuscation(scan), encryption)
      return noteTruncation(await runRiskReport(scan, args, risks, encryption, obfuscation), scan)
    }
    default:
      throw new DecompileError('E_BAD_ARGUMENT', `unsupported audit mode: ${String(args.mode)}`)
  }
}