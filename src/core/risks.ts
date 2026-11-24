/**
 * Risk-code scan.
 *
 * The question this answers is "what does this jar do that a reviewer should
 * look at before running or shipping it?" — not "is it malware". Every finding
 * points at a class, a method and the exact member reference or literal that
 * triggered it, so the caller can verify instead of trusting a score.
 */

import { ZipArchive } from './zip.js'
import { readClassCode, type ClassCode } from './code-reader.js'
import { compileFilters } from './filters.js'

export type RiskCategory = 'command' | 'file-io' | 'network' | 'reflection' | 'native' | 'classloading'
export type RiskSeverity = 'low' | 'medium' | 'high'

export interface RiskFinding {
  severity: RiskSeverity
  category: RiskCategory
  className: string
  method: string
  /** `invoke` / `native` / `literal`. */
  kind: 'invoke' | 'native' | 'literal'
  evidence: string
  detail: string
}

export interface RiskReport {
  jarPath: string
  classesScanned: number
  excludedClasses: number
  findings: RiskFinding[]
  counts: Record<RiskCategory, number>
  bySeverity: Record<RiskSeverity, number>
  highest: RiskSeverity | 'none'
  truncated: boolean
  warnings: string[]
}

export interface RiskScanOptions {
  exclude?: readonly string[]
  maxFindings?: number
  maxClassBytes?: number
  minStringLength?: number
  signal?: AbortSignal
  archive?: ZipArchive
}

interface Rule {
  category: RiskCategory
  severity: RiskSeverity
  /** Owner in slash form; empty means "match any owner". */
  owner?: string
  name?: string
  detail: string
}

const RULES: readonly Rule[] = [
  { category: 'command', severity: 'high', owner: 'java/lang/Runtime', name: 'exec', detail: 'starts an external process' },
  { category: 'command', severity: 'high', owner: 'java/lang/ProcessBuilder', detail: 'builds and starts an external process' },
  { category: 'command', severity: 'high', owner: 'java/lang/ProcessImpl', detail: 'starts an external process' },
  { category: 'file-io', severity: 'medium', owner: 'java/io/FileInputStream', detail: 'reads a file' },
  { category: 'file-io', severity: 'medium', owner: 'java/io/FileOutputStream', detail: 'writes a file' },
  { category: 'file-io', severity: 'medium', owner: 'java/io/RandomAccessFile', detail: 'random file access' },
  { category: 'file-io', severity: 'medium', owner: 'java/nio/file/Files', detail: 'filesystem operations' },
  { category: 'file-io', severity: 'low', owner: 'java/io/File', name: 'delete', detail: 'deletes a file' },
  { category: 'network', severity: 'medium', owner: 'java/net/URL', detail: 'opens network connections' },
  { category: 'network', severity: 'medium', owner: 'java/net/Socket', detail: 'raw socket' },
  { category: 'network', severity: 'medium', owner: 'java/net/ServerSocket', detail: 'listens on a socket' },
  { category: 'network', severity: 'medium', owner: 'java/net/HttpURLConnection', detail: 'HTTP request' },
  { category: 'network', severity: 'medium', owner: 'java/net/http/HttpClient', detail: 'HTTP client' },
  { category: 'network', severity: 'medium', owner: 'javax/net/ssl/SSLSocket', detail: 'TLS socket' },
  { category: 'reflection', severity: 'low', owner: 'java/lang/Class', name: 'forName', detail: 'loads a class by name' },
  { category: 'reflection', severity: 'low', owner: 'java/lang/reflect/Method', name: 'invoke', detail: 'invokes a method reflectively' },
  { category: 'reflection', severity: 'low', owner: 'java/lang/reflect/Field', detail: 'accesses a field reflectively' },
  { category: 'reflection', severity: 'medium', owner: 'java/lang/reflect/AccessibleObject', name: 'setAccessible', detail: 'bypasses access checks' },
  { category: 'reflection', severity: 'medium', owner: 'java/lang/invoke/MethodHandles', detail: 'method-handle lookup' },
  { category: 'classloading', severity: 'medium', owner: 'java/lang/ClassLoader', name: 'defineClass', detail: 'defines a class at runtime' },
  { category: 'classloading', severity: 'medium', owner: 'java/net/URLClassLoader', detail: 'loads classes from a URL' },
]

const NATIVE_OWNER = 'java/lang/System'

const COMMAND_LITERALS = /\b(?:cmd\.exe|powershell|\/bin\/sh|\/bin\/bash|bash\s+-c|sh\s+-c|wget|curl)\b/i
const URL_LITERALS = /\bhttps?:\/\/[^\s"'<>]{4,}/i

const SEVERITY_ORDER: RiskSeverity[] = ['low', 'medium', 'high']

export async function scanRisks(jarPath: string, options: RiskScanOptions = {}): Promise<RiskReport> {
  const filters = compileFilters(options.exclude)
  const maxFindings = options.maxFindings ?? 400
  const maxClassBytes = options.maxClassBytes ?? 8 * 1024 * 1024
  const minStringLength = options.minStringLength ?? 6
  const own = options.archive === undefined
  const archive = options.archive ?? (await ZipArchive.open(jarPath, {}))

  const warnings: string[] = []
  const findings: RiskFinding[] = []
  const seen = new Set<string>()
  const counts: Record<RiskCategory, number> = { command: 0, 'file-io': 0, network: 0, reflection: 0, native: 0, classloading: 0 }
  let classesScanned = 0
  let excludedClasses = 0
  let truncated = false

  const push = (finding: RiskFinding): void => {
    if (findings.length >= maxFindings) {
      truncated = true
      return
    }
    const key = `${finding.category}|${finding.className}|${finding.method}|${finding.evidence}`
    if (seen.has(key)) return
    seen.add(key)
    findings.push(finding)
    counts[finding.category] += 1
  }

  try {
    for (const entry of archive.filter((item) => item.name.toLowerCase().endsWith('.class'))) {
      if (options.signal?.aborted === true) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      if (filters.matches(entry.name)) {
        excludedClasses += 1
        continue
      }
      if (entry.uncompressedSize > maxClassBytes) {
        warnings.push(`skipped ${entry.name}: too large for risk scan`)
        continue
      }
      let structure: ClassCode
      try {
        structure = readClassCode(await archive.read(entry))
      } catch (error) {
        warnings.push(`skipped ${entry.name}: ${(error as Error).message}`)
        continue
      }
      classesScanned += 1

      // Native methods and System.load (#8 covers library loading).
      for (const method of structure.methods) {
        if (method.native) {
          push({
            severity: 'medium',
            category: 'native',
            className: structure.name,
            method: method.name,
            kind: 'native',
            evidence: `${method.name}${method.descriptor}`,
            detail: 'declared native; the code lives in a platform library',
          })
        }
      }

      for (const ref of structure.memberRefs) {
        const rule = RULES.find((candidate) =>
          candidate.owner === ref.owner && (candidate.name === undefined || candidate.name === ref.name),
        )
        if (rule !== undefined) {
          push({
            severity: rule.severity,
            category: rule.category,
            className: structure.name,
            method: methodFor(structure, ref),
            kind: 'invoke',
            evidence: `${ref.owner.replace(/\//g, '.')}.${ref.name}${ref.descriptor}`,
            detail: rule.detail,
          })
        }
        if (ref.owner === NATIVE_OWNER && (ref.name === 'load' || ref.name === 'loadLibrary')) {
          push({
            severity: 'medium',
            category: 'native',
            className: structure.name,
            method: methodFor(structure, ref),
            kind: 'invoke',
            evidence: `System.${ref.name}`,
            detail: 'loads a native library',
          })
        }
      }

      for (const value of structure.strings) {
        if (COMMAND_LITERALS.test(value)) {
          push({
            severity: 'high',
            category: 'command',
            className: structure.name,
            method: '<literal>',
            kind: 'literal',
            evidence: truncate(value),
            detail: 'literal looks like a shell command',
          })
        } else if (value.length >= minStringLength && URL_LITERALS.test(value)) {
          push({
            severity: 'medium',
            category: 'network',
            className: structure.name,
            method: '<literal>',
            kind: 'literal',
            evidence: truncate(value),
            detail: 'hardcoded URL',
          })
        }
      }
    }
  } finally {
    if (own) await archive.close()
  }

  const order = (severity: RiskSeverity): number => SEVERITY_ORDER.indexOf(severity)
  findings.sort((left, right) => order(right.severity) - order(left.severity))

  const bySeverity: Record<RiskSeverity, number> = { low: 0, medium: 0, high: 0 }
  for (const finding of findings) bySeverity[finding.severity] += 1
  const highest: RiskSeverity | 'none' = bySeverity.high > 0 ? 'high' : bySeverity.medium > 0 ? 'medium' : bySeverity.low > 0 ? 'low' : 'none'

  return { jarPath, classesScanned, excludedClasses, findings, counts, bySeverity, highest, truncated, warnings }
}

function methodFor(structure: ClassCode, ref: { owner: string; name: string }): string {
  const owner = ref.owner.replace(/\//g, '.')
  if (owner !== structure.name) return '<constant pool>'
  const match = structure.methods.find((method) => method.name === ref.name)
  return match?.name ?? '<constant pool>'
}

function truncate(value: string): string {
  const single = value.replace(/\s+/g, ' ')
  return single.length <= 120 ? single : `${single.slice(0, 117)}...`
}

export function describeRisks(report: RiskReport): string {
  if (report.highest === 'none') return `no findings in ${report.classesScanned} class(es)`
  return `${report.findings.length} finding(s), highest ${report.highest} (command ${report.counts.command}, network ${report.counts.network}, file-io ${report.counts['file-io']}, reflection ${report.counts.reflection}, native ${report.counts.native}, classloading ${report.counts.classloading})`
}
