/**
 * `semantic-rules` — vulnerability patterns that need meaning, not signatures.
 *
 * `audit mode="rules"` matches literals, member references and class names. That
 * finds `Runtime.exec` — and then reports it as a finding even when the command
 * is a constant. This mode asks the follow-up question: *where does the argument
 * come from?* A rule can require that a call exists, sit in a method that
 * branches, and receive its argument from a parameter rather than a literal.
 *
 * Rules are declarative JSON, so a project can keep its own semantic ruleset in
 * the repository and run it in CI:
 *
 *   { "id": "SEM_EXEC_TAINTED", "severity": "error",
 *     "requires": ["java.lang.Runtime.exec"],
 *     "tainted": ["java.lang.Runtime.exec"],
 *     "message": "exec() receives a command that did not come from a literal" }
 *
 * `requires` / `forbids` / `tainted` are substring matches against `owner.name`
 * of every reference in the method, which keeps rules readable and stable across
 * Minecraft versions. `sequence` additionally demands the order.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { throwIfAborted } from '../core/errors.js'
import { disassemble } from '../core/bytecode.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { scanMethodFlow } from './dataflow.js'
import { runPatternRulesDialect } from './modes-extra.js'
import { runBytecodeRules } from './deep/rulesdsl.js'
import type { AuditScan } from './scan.js'
import type { AuditToolArgs } from './schema.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

export interface SemanticRule {
  id: string
  severity: ModuleFinding['severity']
  message: string
  /** Every substring must appear among the method's references. */
  requires?: string[]
  /** At least one of these must appear. */
  any?: string[]
  /** None of these may appear. */
  forbids?: string[]
  /** These must appear in this order. */
  sequence?: string[]
  /** Minimum number of conditional branches in the method. */
  minBranches?: number
  /** These references must receive an argument that is not a literal. */
  tainted?: string[]
  /** These references must receive a literal argument (hard-coded value). */
  literalArgs?: string[]
  /** Minimum number of string literals in the method. */
  minLiterals?: number
}

export const SEMANTIC_RULES: readonly SemanticRule[] = [
  {
    id: 'SEM_EXEC_TAINTED',
    severity: 'error',
    message: 'exec() receives a command that did not come from a literal',
    requires: ['java.lang.Runtime.exec'],
    tainted: ['java.lang.Runtime.exec'],
  },
  {
    id: 'SEM_PROCESS_BUILDER_ARGS',
    severity: 'warning',
    message: 'ProcessBuilder is constructed from non-constant arguments',
    requires: ['java.lang.ProcessBuilder.<init>'],
    tainted: ['java.lang.ProcessBuilder.<init>'],
  },
  {
    id: 'SEM_REFLECT_CHAIN',
    severity: 'warning',
    message: 'reflection chain: forName → lookup → setAccessible → invoke',
    sequence: ['Class.forName', 'getDeclaredMethod', 'setAccessible', 'Method.invoke'],
  },
  {
    id: 'SEM_CLASSLOADER_DEFINE',
    severity: 'warning',
    message: 'defineClass() is fed bytes that were not a literal',
    requires: ['ClassLoader.defineClass'],
    tainted: ['ClassLoader.defineClass'],
  },
  {
    id: 'SEM_DESERIALIZE_UNTRUSTED',
    severity: 'warning',
    message: 'readObject() on the same method path as network or file input',
    requires: ['ObjectInputStream.readObject'],
    any: ['java.net.URL', 'java.net.Socket', 'java.io.FileInputStream', 'getInputStream'],
  },
  {
    id: 'SEM_PATH_TRAVERSAL',
    severity: 'warning',
    message: 'a filesystem path is built from a non-constant value',
    any: ['java.nio.file.Paths.get', 'java.io.File.<init>'],
    tainted: ['java.nio.file.Paths.get', 'java.io.File.<init>'],
  },
  {
    id: 'SEM_TRUST_ALL_CERTS',
    severity: 'error',
    message: 'certificate validation is overridden (checkServerTrusted present)',
    any: ['X509TrustManager', 'checkServerTrusted'],
    forbids: ['X509Certificate[]'],
  },
  {
    id: 'SEM_HARDCODED_SECRET',
    severity: 'warning',
    message: 'a secret-looking literal reaches a field or a request header',
    any: ['setRequestProperty', 'Authorization', 'Basic '],
    minLiterals: 2,
  },
  {
    id: 'SEM_LOOPY_LOG',
    severity: 'info',
    message: 'logging inside a branching path (log spam risk in hot code)',
    any: ['Logger.info', 'Logger.warn', 'System.out.println'],
    minBranches: 2,
  },
  {
    id: 'SEM_WEAK_RANDOM',
    severity: 'info',
    message: 'java.util.Random is used without a SecureRandom fallback',
    requires: ['java.util.Random.<init>'],
    forbids: ['SecureRandom'],
  },
]

interface MethodFacts {
  className: string
  entry: string
  method: string
  descriptor: string
  refs: string[]
  literals: string[]
  branches: number
  /** Reference key → true when a non-literal argument reaches any of its calls. */
  tainted: Set<string>
  /** Reference key → true when every argument was a literal. */
  literal: Set<string>
}

function collectFacts(scan: AuditScan): MethodFacts[] {
  const facts: MethodFacts[] = []
  for (const entry of scan.classes) {
    for (const method of entry.code.methods) {
      if (method.code === undefined) continue
      const flow = scanMethodFlow(entry.name, method, entry.code)
      const refs: string[] = []
      for (const site of flow.sites) refs.push(`${site.owner}.${site.name}`)
      for (const member of entry.code.memberRefs) refs.push(`${member.owner.split('/').join('.')}.${member.name}`)
      const literals = flow.literalPushes.map((literal) => literal.text)
      const branches = flow.sites.length === 0 ? 0 : countBranches(entry, method.name)

      const tainted = new Set<string>()
      const literal = new Set<string>()
      for (const site of flow.sites) {
        const key = `${site.owner}.${site.name}`
        const hasUnknown = site.args.some((origin) => origin.kind === 'unknown')
        const hasNonLiteral = site.args.some((origin) => origin.kind !== 'literal')
        if (hasNonLiteral || hasUnknown) tainted.add(key)
        else literal.add(key)
      }

      facts.push({
        className: entry.name,
        entry: entry.entry,
        method: method.name,
        descriptor: method.descriptor,
        refs: [...new Set(refs)],
        literals: [...new Set(literals)],
        branches,
        tainted,
        literal,
      })
    }
  }
  return facts
}

function countBranches(entry: AuditScan['classes'][number], methodName: string): number {
  const method = entry.code.methods.find((candidate) => candidate.name === methodName)
  if (method?.code === undefined) return 0
  return (method.code.exceptionTable.length > 0 ? 1 : 0) + countConditional(entry, methodName)
}

const conditionalCache = new WeakMap<object, Map<string, number>>()

function countConditional(entry: AuditScan['classes'][number], methodName: string): number {
  let entryCache = conditionalCache.get(entry.code)
  if (entryCache === undefined) {
    entryCache = new Map()
    conditionalCache.set(entry.code, entryCache)
  }
  const cached = entryCache.get(methodName)
  if (cached !== undefined) return cached
  const method = entry.code.methods.find((candidate) => candidate.name === methodName)
  let count = 0
  if (method?.code !== undefined) {
    // Conditional branch opcodes are the ones carrying an absolute `-> target`
    // comment while not being a plain goto.
    for (const instruction of disassemble(method.code, entry.code.pool).instructions) {
      if ((instruction.comment ?? '').startsWith('-> ') && instruction.mnemonic !== 'goto' && instruction.mnemonic !== 'goto_w') count += 1
    }
  }
  entryCache.set(methodName, count)
  return count
}

function refMatches(facts: MethodFacts, needle: string): boolean {
  return facts.refs.some((reference) => reference.includes(needle))
}

function evaluate(rule: SemanticRule, facts: MethodFacts): boolean {
  for (const needle of rule.requires ?? []) if (!refMatches(facts, needle)) return false
  if (rule.any !== undefined && rule.any.length > 0 && !rule.any.some((needle) => refMatches(facts, needle))) return false
  for (const needle of rule.forbids ?? []) if (refMatches(facts, needle)) return false
  if (rule.minBranches !== undefined && facts.branches < rule.minBranches) return false
  if (rule.minLiterals !== undefined && facts.literals.length < rule.minLiterals) return false
  for (const needle of rule.tainted ?? []) {
    const hit = [...facts.tainted].some((key) => key.includes(needle))
    if (!hit) return false
  }
  for (const needle of rule.literalArgs ?? []) {
    const hit = [...facts.literal].some((key) => key.includes(needle))
    if (!hit) return false
  }
  if (rule.sequence !== undefined && rule.sequence.length > 0) {
    let index = 0
    for (const reference of facts.refs) {
      if (index < rule.sequence.length && reference.includes(rule.sequence[index])) index += 1
    }
    if (index < rule.sequence.length) return false
  }
  return true
}

async function loadRules(args: AuditToolArgs, outputDir: string): Promise<{ rules: SemanticRule[]; source: string }> {
  if (args.rulesPath === undefined) return { rules: [...SEMANTIC_RULES], source: 'built-in baseline' }
  const absolute = resolve(args.cwd, args.rulesPath)
  try {
    const text = await (await import('node:fs/promises')).readFile(absolute, 'utf8')
    const parsed = JSON.parse(text) as unknown
    const list = Array.isArray(parsed) ? parsed : (parsed as { rules?: unknown }).rules
    if (!Array.isArray(list)) throw new Error('expected an array or { rules: [...] }')
    const rules: SemanticRule[] = []
    for (const item of list) {
      if (typeof item !== 'object' || item === null) continue
      const record = item as Record<string, unknown>
      if (typeof record.id !== 'string' || typeof record.message !== 'string') continue
      rules.push({
        id: record.id,
        message: record.message,
        severity: record.severity === 'error' || record.severity === 'warning' || record.severity === 'info' ? record.severity : 'warning',
        requires: Array.isArray(record.requires) ? record.requires.filter((value): value is string => typeof value === 'string') : undefined,
        any: Array.isArray(record.any) ? record.any.filter((value): value is string => typeof value === 'string') : undefined,
        forbids: Array.isArray(record.forbids) ? record.forbids.filter((value): value is string => typeof value === 'string') : undefined,
        sequence: Array.isArray(record.sequence) ? record.sequence.filter((value): value is string => typeof value === 'string') : undefined,
        minBranches: typeof record.minBranches === 'number' ? record.minBranches : undefined,
        minLiterals: typeof record.minLiterals === 'number' ? record.minLiterals : undefined,
        tainted: Array.isArray(record.tainted) ? record.tainted.filter((value): value is string => typeof value === 'string') : undefined,
        literalArgs: Array.isArray(record.literalArgs) ? record.literalArgs.filter((value): value is string => typeof value === 'string') : undefined,
      })
    }
    if (rules.length === 0) throw new Error('no usable rule in the file')
    void outputDir
    return { rules, source: args.rulesPath }
  } catch (error) {
    return { rules: [...SEMANTIC_RULES], source: `built-in baseline (rulesPath rejected: ${(error as Error).message})` }
  }
}

export async function runSemanticRules(scan: AuditScan, args: AuditToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const dialect = args.dialect ?? (args.mode === 'rules' ? 'pattern' : args.mode === 'bytecode-rules' ? 'sequence' : 'semantic')
  if (dialect === 'pattern') return await runPatternRulesDialect(scan, args)
  if (dialect === 'sequence') {
    const report = await runBytecodeRules(scan, args, signal)
    if (args.mode === 'semantic-rules') report.mode = 'semantic-rules'
    report.data = { ...(report.data as object | undefined), dialect: 'sequence', absorbedMode: 'bytecode-rules' }
    report.notes = [...report.notes, 'sequence dialect: absorbed `bytecode-rules` mode; kept compatible through 4.x']
    return report
  }
  const report = makeReport('semantic-rules', scan.jarPath, '', COPYRIGHT_NOTICE)
  const outputDir = args.outputDir === undefined ? args.cwd : resolve(args.cwd, args.outputDir)
  const loaded = await loadRules(args, outputDir)

  throwIfAborted(signal, 'The semantic-rules scan')

  if (args.rulesPath !== undefined && loaded.source.startsWith('built-in')) {
    report.findings.push(finding('warning', 'SEMANTIC_RULES_REJECTED', 'the custom ruleset could not be used; the baseline was applied instead', {
      suggestion: loaded.source,
    }))
  }

  const facts = collectFacts(scan)
  const matches: Array<{ rule: SemanticRule; facts: MethodFacts }> = []
  for (const rule of loaded.rules) {
    for (const methodFacts of facts) {
      if (evaluate(rule, methodFacts)) matches.push({ rule, facts: methodFacts })
    }
  }

  const byRule = new Map<string, number>()
  for (const match of matches) byRule.set(match.rule.id, (byRule.get(match.rule.id) ?? 0) + 1)

  for (const match of matches.slice(0, 24)) {
    report.findings.push(finding(match.rule.severity, match.rule.id, `${match.rule.message} — ${match.facts.className}.${match.facts.method}`, {
      file: match.facts.entry,
      suggestion: `${match.facts.branches} branch(es), ${match.facts.literals.length} literal(s) in this method`,
    }))
  }
  if (matches.length === 0) {
    report.findings.push(finding('info', 'SEMANTIC_CLEAN', `no rule matched across ${facts.length} method(s)`, {
      suggestion: 'Either the jar is clean for this ruleset, or the rules need tightening for its naming.',
    }))
  }

  let rulesPath: string | undefined
  if (args.exportRules === true) {
    try {
      await mkdir(outputDir, { recursive: true })
      rulesPath = join(outputDir, 'mc-mod-semantic-rules.json')
      await writeFile(rulesPath, `${JSON.stringify({ version: 1, rules: loaded.rules }, null, 2)}\n`, 'utf8')
      report.files.push({ path: rulesPath, bytes: 0, action: 'created' })
      report.notes.push(`wrote the effective ruleset to ${rulesPath}`)
    } catch (error) {
      report.findings.push(finding('warning', 'SEMANTIC_EXPORT_FAILED', `could not write the ruleset: ${(error as Error).message}`))
    }
  }

  report.summary = `${matches.length} match(es) across ${facts.length} method(s) using ${loaded.rules.length} rule(s)`
  report.data = {
    dialect: 'semantic',
    rules: loaded.rules.length,
    source: loaded.source,
    methods: facts.length,
    matches: matches.length,
    byRule: Object.fromEntries([...byRule.entries()].sort((left, right) => right[1] - left[1])),
    rulesPath,
    tables: [
      {
        title: 'Matches',
        headers: ['rule', 'method', 'branches'],
        rows: matches.slice(0, 12).map((match) => [match.rule.id, `${match.facts.className}.${match.facts.method}`.slice(0, 60), String(match.facts.branches)]),
      },
      {
        title: 'Rules applied',
        headers: ['rule', 'severity', 'hits'],
        rows: loaded.rules.slice(0, 12).map((rule) => [rule.id, rule.severity, String(byRule.get(rule.id) ?? 0)]),
      },
    ],
  }
  report.nextSteps.push('A rule that matches nothing is either satisfied or too strict: check its requires list against the jar\'s own naming.')
  report.nextSteps.push('Keep the exported ruleset in the project so CI can rerun the same semantics.')
  return finishReport(report)
}
