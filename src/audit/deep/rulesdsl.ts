/**
 * `bytecode-rules`: a small DSL for "this call sequence is a finding".
 *
 * The semantic mode that shipped in v0.11 answers questions about *one* method's
 * shape. Real audit rules are usually about order — read the environment, build
 * a string, call `exec` — and that is a sequence match over the instruction list.
 * This mode makes the sequence the rule:
 *
 *   {
 *     "id": "ENV_TO_EXEC", "severity": "error", "within": "method",
 *     "steps": [
 *       { "kind": "invoke", "owner": "java/lang/System", "name": "getenv" },
 *       { "kind": "any", "maxGap": 6 },
 *       { "kind": "invoke", "owner": "java/lang/Runtime", "name": "exec" }
 *     ]
 *   }
 *
 * Steps are matched in order inside one method, with an implicit gap budget so a
 * rule need not spell out "and then up to eight instructions later". Every step
 * kind is a predicate over one instruction, which keeps the engine small enough
 * to reason about: if a rule matches something you did not intend, the fault is
 * in the rule text, and the report quotes the offsets so you can check.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import type { ClassCode, MethodCode } from '../../core/code-reader.js'
import { throwIfAborted } from '../../core/errors.js'
import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../../common/module.js'
import { clip, classConstOf, isInvoke, memberRefOf, opsOf, stringConstOf, type Op } from './ir.js'
import type { AuditScan } from '../scan.js'
import type { AuditToolArgs } from '../schema.js'

/* -------------------------------------------------------------------------- */
/* rule model                                                                 */
/* -------------------------------------------------------------------------- */

export type StepKind = 'invoke' | 'ldc' | 'branch' | 'new' | 'field' | 'load' | 'store' | 'any'

export interface RuleStep {
  kind: StepKind
  owner?: string
  name?: string
  descriptor?: string
  text?: string
  type?: string
  mnemonic?: string
  index?: number
  minGap?: number
  maxGap?: number
}

export interface BytecodeRule {
  id: string
  severity: ModuleFinding['severity']
  message: string
  within: 'method' | 'class'
  gap: number
  steps: RuleStep[]
}

export interface RuleMatch {
  rule: string
  severity: ModuleFinding['severity']
  entry: string
  className: string
  method: string
  line?: number
  offsets: number[]
  window: string
}

const BASELINE_RULES: BytecodeRule[] = [
  {
    id: 'ENV_TO_EXEC',
    severity: 'error',
    message: 'an environment / system property value reaches process execution',
    within: 'method',
    gap: 8,
    steps: [
      { kind: 'invoke', owner: 'java/lang/System', name: '^(getenv|getProperty)$' },
      { kind: 'invoke', owner: 'java/lang/Runtime', name: '^exec$' },
    ],
  },
  {
    id: 'LITERAL_CLASS_FORNAME',
    severity: 'warning',
    message: 'a class is loaded from a string literal',
    within: 'method',
    gap: 4,
    steps: [
      { kind: 'ldc' },
      { kind: 'invoke', owner: 'java/lang/Class', name: '^forName$' },
    ],
  },
  {
    id: 'AES_LITERAL',
    severity: 'info',
    message: 'a crypto transform is chosen from a literal',
    within: 'method',
    gap: 4,
    steps: [
      { kind: 'ldc', text: 'AES' },
      { kind: 'invoke', owner: 'javax/crypto/Cipher', name: '^getInstance$' },
    ],
  },
  {
    id: 'SOCKET_WRITE',
    severity: 'warning',
    message: 'a socket is opened and its output stream requested',
    within: 'method',
    gap: 6,
    steps: [
      { kind: 'invoke', owner: '^java/net/(Socket|SocketChannel)$', name: '^(<init>|open)$' },
      { kind: 'invoke', owner: '^java/net/', name: '^getOutputStream$' },
    ],
  },
]

const STEP_KINDS: StepKind[] = ['invoke', 'ldc', 'branch', 'new', 'field', 'load', 'store', 'any']

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function parseStep(raw: unknown, index: number, problems: string[]): RuleStep | undefined {
  if (typeof raw !== 'object' || raw === null) {
    problems.push(`step ${index}: not an object`)
    return undefined
  }
  const record = raw as Record<string, unknown>
  const kind = asText(record.kind) as StepKind | undefined
  if (kind === undefined || !STEP_KINDS.includes(kind)) {
    problems.push(`step ${index}: kind must be one of ${STEP_KINDS.join(', ')}`)
    return undefined
  }
  const step: RuleStep = { kind }
  const owner = asText(record.owner)
  const name = asText(record.name)
  const descriptor = asText(record.descriptor)
  const text = asText(record.text)
  const type = asText(record.type)
  const mnemonic = asText(record.mnemonic)
  const localIndex = asNumber(record.index)
  const minGap = asNumber(record.minGap)
  const maxGap = asNumber(record.maxGap)
  if (owner !== undefined) step.owner = owner
  if (name !== undefined) step.name = name
  if (descriptor !== undefined) step.descriptor = descriptor
  if (text !== undefined) step.text = text
  if (type !== undefined) step.type = type
  if (mnemonic !== undefined) step.mnemonic = mnemonic
  if (localIndex !== undefined) step.index = localIndex
  if (minGap !== undefined) step.minGap = Math.max(0, Math.floor(minGap))
  if (maxGap !== undefined) step.maxGap = Math.max(0, Math.floor(maxGap))
  // A bare step is legal for the kinds whose unconstrained form still means
  // something: `ldc` matches any string literal, `branch` any conditional, `new`
  // any allocation. The built-in baseline relies on that (`LITERAL_CLASS_FORNAME`
  // starts with a bare `ldc`), so rejecting it would make the file this mode
  // exports impossible to import again. A bare `invoke` matches every call in the
  // method, which is almost never intended, so it is reported but still accepted.
  if (kind === 'invoke' && owner === undefined && name === undefined && descriptor === undefined) {
    problems.push(`step ${index} (invoke): matches every call in the method; add owner and/or name`)
  }
  return step
}

function parseRule(raw: unknown, index: number, problems: string[]): BytecodeRule | undefined {
  if (typeof raw !== 'object' || raw === null) {
    problems.push(`rule ${index}: not an object`)
    return undefined
  }
  const record = raw as Record<string, unknown>
  const id = asText(record.id)
  if (id === undefined) {
    problems.push(`rule ${index}: id is required`)
    return undefined
  }
  const stepsRaw = Array.isArray(record.steps) ? record.steps : undefined
  if (stepsRaw === undefined || stepsRaw.length === 0) {
    problems.push(`rule ${id}: steps must be a non-empty array`)
    return undefined
  }
  const steps: RuleStep[] = []
  for (let cursor = 0; cursor < stepsRaw.length; cursor += 1) {
    const step = parseStep(stepsRaw[cursor], cursor, problems)
    if (step !== undefined) steps.push(step)
  }
  if (steps.length !== stepsRaw.length) return undefined
  const severityText = asText(record.severity)
  const severity: ModuleFinding['severity'] = severityText === 'error' || severityText === 'warning' || severityText === 'info' ? severityText : 'warning'
  const within = asText(record.within) === 'class' ? 'class' : 'method'
  return {
    id,
    severity,
    message: asText(record.message) ?? id,
    within,
    gap: asNumber(record.gap) ?? 8,
    steps,
  }
}

interface LoadedRules {
  rules: BytecodeRule[]
  source: string
  problems: string[]
}

function templateRules(): { version: number; rules: BytecodeRule[] } {
  return { version: 1, rules: BASELINE_RULES }
}

async function loadRules(args: AuditToolArgs, outputDir: string): Promise<LoadedRules> {
  if (args.rulesPath === undefined) return { rules: BASELINE_RULES, source: 'built-in baseline', problems: [] }
  const absolute = resolve(args.cwd, args.rulesPath)
  try {
    const { readFile } = await import('node:fs/promises')
    const text = await readFile(absolute, 'utf8')
    const parsed: unknown = JSON.parse(text)
    const list: unknown = (parsed as { rules?: unknown }).rules ?? parsed
    if (!Array.isArray(list)) throw new Error('expected { "rules": [...] } or a bare array')
    const problems: string[] = []
    const rules: BytecodeRule[] = []
    for (let index = 0; index < list.length; index += 1) {
      const rule = parseRule(list[index], index, problems)
      if (rule !== undefined) rules.push(rule)
    }
    if (rules.length === 0) {
      problems.push('no usable rule in the file; the baseline was applied instead')
      return { rules: BASELINE_RULES, source: `baseline (custom ruleset rejected: ${problems[0]})`, problems }
    }
    return { rules, source: absolute, problems }
  } catch (error) {
    return {
      rules: BASELINE_RULES,
      source: `baseline (${args.rulesPath} could not be read: ${(error as Error).message})`,
      problems: [`rulesPath could not be loaded: ${(error as Error).message}`],
    }
  }
  void outputDir
}

/* -------------------------------------------------------------------------- */
/* matching                                                                   */
/* -------------------------------------------------------------------------- */

function regexOf(pattern: string | undefined): RegExp | undefined {
  if (pattern === undefined) return undefined
  try {
    return new RegExp(pattern)
  } catch {
    return undefined
  }
}

function stepMatches(step: RuleStep, classCode: ClassCode, op: Op): boolean {
  switch (step.kind) {
    case 'any':
      return true
    case 'invoke': {
      if (!isInvoke(op.mnemonic)) return false
      const ref = memberRefOf(classCode, op)
      if (ref === undefined) return false
      if (step.owner !== undefined) {
        const owner = regexOf(step.owner)
        if (owner !== undefined ? !owner.test(ref.owner) : !ref.owner.includes(step.owner)) return false
      }
      if (step.name !== undefined) {
        const name = regexOf(step.name)
        if (name !== undefined ? !name.test(ref.name) : !ref.name.includes(step.name)) return false
      }
      if (step.descriptor !== undefined) {
        const descriptor = regexOf(step.descriptor)
        if (descriptor !== undefined ? !descriptor.test(ref.descriptor) : !ref.descriptor.includes(step.descriptor)) return false
      }
      return true
    }
    case 'ldc': {
      const literal = stringConstOf(classCode, op)
      if (literal === undefined) return false
      if (step.text === undefined) return true
      const pattern = regexOf(step.text)
      return pattern === undefined ? literal.includes(step.text) : pattern.test(literal)
    }
    case 'branch':
      if (step.mnemonic === undefined) return /^if/.test(op.mnemonic)
      return op.mnemonic === step.mnemonic || (step.mnemonic === 'conditional' && /^if/.test(op.mnemonic))
    case 'new': {
      if (op.mnemonic !== 'new') return false
      const type = classConstOf(classCode, op)
      if (type === undefined) return false
      if (step.type === undefined) return true
      const pattern = regexOf(step.type)
      return pattern === undefined ? type.includes(step.type) : pattern.test(type)
    }
    case 'field': {
      if (op.mnemonic !== 'getfield' && op.mnemonic !== 'putfield' && op.mnemonic !== 'getstatic' && op.mnemonic !== 'putstatic') return false
      const ref = memberRefOf(classCode, op)
      if (ref === undefined) return false
      if (step.owner !== undefined) {
        const owner = regexOf(step.owner)
        if (owner !== undefined ? !owner.test(ref.owner) : !ref.owner.includes(step.owner)) return false
      }
      if (step.name !== undefined) return ref.name.includes(step.name)
      return true
    }
    case 'load':
      if (!/^[ilfda]load(_[0-3])?$/.test(op.mnemonic)) return false
      if (step.index === undefined) return true
      return Number(op.operands.replace(/^_/, '')) === step.index || op.mnemonic.endsWith(`_${step.index}`)
    case 'store':
      if (!/^[ilfda]store(_[0-3])?$/.test(op.mnemonic)) return false
      if (step.index === undefined) return true
      return op.mnemonic.endsWith(`_${step.index}`)
    default:
      return false
  }
}

interface StepMatch {
  end: number
  offsets: number[]
}

/** Try to match `steps` from `at`; returns the end index and matched offsets. */
function matchSteps(classCode: ClassCode, ops: Op[], steps: RuleStep[], at: number, gap: number): StepMatch | undefined {
  if (at >= ops.length) return undefined
  const [step, ...rest] = steps
  if (step === undefined) return { end: at, offsets: [] }

  if (step.kind === 'any') {
    const min = step.minGap ?? 0
    const max = step.maxGap ?? gap
    for (let skip = min; skip <= max; skip += 1) {
      const next = at + skip
      if (next > ops.length) break
      const tail = matchSteps(classCode, ops, rest, next, gap)
      if (tail !== undefined) return { end: tail.end, offsets: tail.offsets }
    }
    return undefined
  }

  // A non-`any` step may still be reached after a bounded skip: rules read as a
  // sequence, not as adjacent instructions.
  const limit = rest.length === 0 ? 0 : gap
  for (let skip = 0; skip <= limit; skip += 1) {
    const cursor = at + skip
    if (cursor >= ops.length) break
    const op = ops[cursor] as Op
    if (!stepMatches(step, classCode, op)) continue
    const tail = matchSteps(classCode, ops, rest, cursor + 1, gap)
    if (tail !== undefined) return { end: tail.end, offsets: [op.offset, ...tail.offsets] }
  }
  return undefined
}

function lineAt(method: MethodCode, offset: number): number | undefined {
  const table = method.code?.lineNumbers ?? []
  let line: number | undefined
  for (const entry of table) {
    if (entry.startPc > offset) break
    line = entry.line
  }
  return line
}

function windowText(ops: Op[], offsets: number[]): string {
  const selected = ops.filter((op) => offsets.includes(op.offset))
  return selected.map((op) => `${op.offset}:${op.mnemonic}${op.comment === '' ? '' : ` ${clip(op.comment, 20)}`}`).join(' | ').slice(0, 180)
}

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

/* -------------------------------------------------------------------------- */
/* report                                                                     */
/* -------------------------------------------------------------------------- */

export async function runBytecodeRules(scan: AuditScan, args: AuditToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const report = makeReport('bytecode-rules', scan.jarPath, '', COPYRIGHT_NOTICE)
  const outputDir = args.outputDir === undefined ? args.cwd : resolve(args.cwd, args.outputDir)
  const loaded = await loadRules(args, outputDir)

  for (const problem of loaded.problems) {
    report.findings.push(finding('warning', 'RULES_PROBLEM', problem, {
      suggestion: 'Rules are JSON; exportRules writes a valid template you can extend.',
    }))
  }
  if (args.rulesPath !== undefined && loaded.source.startsWith('baseline')) {
    report.findings.push(finding('warning', 'RULES_REJECTED', 'the custom ruleset could not be used; the baseline was applied instead', {
      suggestion: loaded.source,
    }))
  }

  const matches: RuleMatch[] = []
  let methodsScanned = 0

  for (const auditClass of scan.classes) {
    throwIfAborted(signal, 'The bytecode-rules scan')
    for (const method of auditClass.code.methods) {
      if (method.code === undefined || method.native === true || method.abstract === true) continue
      methodsScanned += 1
      const { ops } = opsOf(auditClass.code, method)
      for (const rule of loaded.rules) {
        for (let cursor = 0; cursor < ops.length; cursor += 1) {
          const match = matchSteps(auditClass.code, ops, rule.steps, cursor, rule.gap)
          if (match === undefined) continue
          const offsets = match.offsets
          const line = offsets.length === 0 ? undefined : lineAt(method, offsets[0] as number)
          matches.push({
            rule: rule.id,
            severity: rule.severity,
            entry: auditClass.entry,
            className: auditClass.name,
            method: `${method.name}${method.descriptor}`,
            line,
            offsets,
            window: windowText(ops, offsets),
          })
          break
        }
      }
    }
  }

  const byRule = new Map<string, number>()
  for (const match of matches) byRule.set(match.rule, (byRule.get(match.rule) ?? 0) + 1)

  for (const match of matches.slice(0, 24)) {
    const rule = loaded.rules.find((entry) => entry.id === match.rule)
    report.findings.push(finding(match.severity, match.rule, `${rule?.message ?? match.rule} — ${match.className}.${match.method}`, {
      file: match.entry,
      ...(match.line === undefined ? {} : { line: match.line }),
      suggestion: `offsets ${match.offsets.join(' → ')}: ${match.window}`,
    }))
  }
  if (matches.length === 0) {
    report.findings.push(finding('info', 'RULES_NO_MATCH', `no rule matched across ${methodsScanned} method(s) using ${loaded.rules.length} rule(s)`, {
      suggestion: 'A rule that never matches is either satisfied or too strict; check that owner patterns use internal names (slashes).',
    }))
  }

  let exportedPath: string | undefined
  if (args.exportRules === true) {
    try {
      await mkdir(outputDir, { recursive: true })
      exportedPath = join(outputDir, 'mc-mod-bytecode-rules.json')
      await writeFile(exportedPath, `${JSON.stringify(templateRules(), null, 2)}\n`, 'utf8')
      report.files.push({ path: exportedPath, bytes: 0, action: 'created' })
      report.notes.push(`wrote the baseline ruleset to ${exportedPath}`)
    } catch (error) {
      report.findings.push(finding('warning', 'RULES_EXPORT_FAILED', `could not write the ruleset: ${(error as Error).message}`))
    }
  }

  report.summary = `${matches.length} match(es) from ${loaded.rules.length} rule(s) across ${methodsScanned} method(s)`
  report.data = {
    rules: loaded.rules.length,
    source: loaded.source,
    methods: methodsScanned,
    matches: matches.length,
    byRule: Object.fromEntries([...byRule.entries()].sort((left, right) => right[1] - left[1])),
    rulesPath: exportedPath,
    tables: [
      {
        title: 'Matches',
        headers: ['rule', 'where', 'line', 'window'],
        rows: matches.slice(0, 12).map((match) => [match.rule, `${match.className}.${match.method}`.slice(0, 44), match.line === undefined ? '' : String(match.line), match.window.slice(0, 70)]),
      },
      {
        title: 'Rules applied',
        headers: ['rule', 'severity', 'steps', 'hits'],
        rows: loaded.rules.map((rule) => [rule.id, rule.severity, String(rule.steps.length), String(byRule.get(rule.id) ?? 0)]),
      },
    ],
    highlights: matches.slice(0, 6).map((match) => ({ label: match.rule, detail: `${match.className}.${match.method} @${match.offsets.join('/')}`, severity: match.severity })),
  }
  report.notes.push('Steps match in order inside one method with a gap budget (`gap` on the rule, `minGap`/`maxGap` on an `any` step); a rule never spans two methods.')
  report.notes.push('Owner patterns are matched against internal names with slashes (`net/minecraft/...`), and a pattern that is not a valid regex is matched as a substring.')
  report.notes.push('Sequence matching cannot see values: it proves the calls happen in that order, not that the same object flows between them. Use taint-flow when the data path matters.')
  report.nextSteps.push('Start from the exported template: it holds four working rules that already encode the common "input reaches a dangerous call" shapes.')
  report.nextSteps.push('Keep the ruleset in the repo and rerun it in CI so a regression shows up as a new match, not a new review.')
  return finishReport(report)
}