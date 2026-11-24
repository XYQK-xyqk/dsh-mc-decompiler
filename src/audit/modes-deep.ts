/**
 * Deep audit modes that need the value stack: `dataflow` and `interpret`.
 *
 * `interpret` is the only place in the plugin that pretends to *run* mod code,
 * and it is bounded on purpose: a short static method, a step budget, a depth
 * budget, and a hard stop the moment an opcode outside the supported subset
 * appears. When the code is protected (AES/RC4 grade string encryption, class
 * encryption) the mode says "unsupported" and stops — it never attempts to
 * unpack, and the report says so.
 */

import { disassemble } from '../core/bytecode.js'
import type { ClassCode, MethodCode } from '../core/code-reader.js'
import {
  descriptorTypes,
  looksLikeText,
  simulateMethod,
  textOf,
  type SimLookup,
  type SimTarget,
} from '../core/bytecode-sim.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { analyzeDataflow, dataflowMermaid } from './dataflow.js'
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

function clip(value: string, limit = 60): string {
  const single = value.replace(/\s+/g, ' ').trim()
  return single.length <= limit ? single : `${single.slice(0, limit - 3)}...`
}

/* -------------------------------------------------------------------------- */
/* dataflow                                                                   */
/* -------------------------------------------------------------------------- */

export function runDataflow(scan: AuditScan, args: AuditToolArgs): ModuleReport {
  const seed = args.value ?? ''
  const report = makeReport('dataflow', scan.jarPath, '', COPYRIGHT_NOTICE)
  if (seed === '') {
    report.findings.push(finding('error', 'DATAFLOW_NO_SEED', 'dataflow needs value to trace', {
      suggestion: 'Pass the literal to follow, for example value: "minecraft:diamond".',
    }))
    report.summary = 'missing seed value'
    return finishReport(report)
  }

  const classes = scan.classes.map((entry) => entry.code)
  const depth = args.depth > 0 ? args.depth : 4
  const result = analyzeDataflow(classes, seed, { exact: args.exact, depth, maxNodes: args.maxNodes })
  const longest = result.chains.reduce((best, chain) => Math.max(best, chain.nodes.length), 0)

  for (const chain of result.chains.slice(0, 12)) {
    report.findings.push(finding('info', 'DATAFLOW_PATH', `${chain.nodes.length} hop path from the seed`, {
      suggestion: chain.nodes.join(' → '),
    }))
  }
  if (result.chains.length === 0) {
    report.findings.push(finding('info', 'DATAFLOW_NO_PATH', `no call site passes "${seed}" across a method boundary`, {
      suggestion: 'The literal may be used locally, or the code path is not straight-line. constants mode shows local uses.',
    }))
  }
  for (const missed of result.unpropagated.slice(0, 6)) {
    report.findings.push(finding('info', 'DATAFLOW_LOCAL_ONLY', `${missed.method} pushes "${clip(missed.text, 40)}" but passes it nowhere`, {
      line: undefined,
    }))
  }
  if (result.gaps > 0) {
    report.findings.push(finding('warning', 'DATAFLOW_GAPS', `${result.gaps} instruction(s) were unmodellable; those paths are unknown`, {
      suggestion: 'Branch merges, arrays and fields are not tracked; treat a missing edge as unknown, not as proof of absence.',
    }))
  }

  report.summary = `${result.chains.length} chain(s), ${result.edges.length} edge(s), longest ${longest} hop(s)`
  report.data = {
    seed,
    exact: args.exact,
    depth,
    chains: result.chains.length,
    edges: result.edges.length,
    longest,
    gaps: result.gaps,
    chainList: result.chains.slice(0, 20).map((chain) => chain.nodes),
    mermaid: dataflowMermaid({ ...result, chains: result.chains.slice(0, 20) }),
    tables: [
      {
        title: 'Chains',
        headers: ['hops', 'path'],
        rows: result.chains.slice(0, 12).map((chain) => [String(chain.nodes.length), clip(chain.nodes.join(' → '), 110)]),
      },
      {
        title: 'Edges',
        headers: ['from', 'to', 'carries'],
        rows: result.edges.slice(0, 12).map((edge) => [clip(edge.from, 44), clip(edge.to, 44), edge.via]),
      },
    ],
  }
  report.nextSteps.push('Feed a decrypted or suspicious literal from interpret/constants into dataflow to see where it lands.')
  return finishReport(report)
}

/* -------------------------------------------------------------------------- */
/* interpret                                                                  */
/* -------------------------------------------------------------------------- */

interface Candidate {
  target: SimTarget
  key: string
}

function methodTargets(scan: AuditScan): { targets: Map<string, SimTarget>; lookup: SimLookup } {
  const targets = new Map<string, SimTarget>()
  for (const entry of scan.classes) {
    for (const method of entry.code.methods) {
      targets.set(`${entry.name}.${method.name}:${method.descriptor}`, { className: entry.name, clazz: entry.code, method })
    }
  }
  const lookup: SimLookup = {
    find(ownerDot, name, descriptor) {
      const direct = targets.get(`${ownerDot}.${name}:${descriptor}`)
      if (direct !== undefined) return direct
      // Inner classes are written `a.b.Outer$Inner` in the pool and dotted in the listing.
      return undefined
    },
  }
  return { targets, lookup }
}

const DECRYPTOR_NAME = /(?:decrypt|decode|deobf|unscramble|reveal|restore|xor|decompress|inflate|cipher|unguard|unwrap)/i

function isCandidate(method: MethodCode): boolean {
  if (method.code === undefined) return false
  if (method.native || method.abstract) return false
  if ((method.access & 0x0008) === 0) return false // static only: no receiver to guess
  const { params, returns } = descriptorTypes(method.descriptor)
  if (params.length > 2) return false
  const takesData = params.some((type) => type === 'Ljava/lang/String;' || type === '[B' || type === '[C' || type === 'I' || type === 'J')
  if (!takesData) return false
  const givesText = returns === 'Ljava/lang/String;' || returns === '[B' || returns === '[C'
  if (!givesText) return false
  return DECRYPTOR_NAME.test(method.name) || params.length === 1
}

/** Finds `ldc "…"` immediately followed by a call to the candidate. */
function callSites(scan: AuditScan, key: string): { className: string; method: string; literal: string }[] {
  const wanted = `Method ${key}`
  const sites: { className: string; method: string; literal: string }[] = []
  for (const entry of scan.classes) {
    for (const method of entry.code.methods) {
      if (method.code === undefined) continue
      const instructions = disassemble(method.code, entry.code.pool).instructions
      for (let index = 0; index < instructions.length; index += 1) {
        const instruction = instructions[index]
        if (instruction.mnemonic !== 'invokestatic') continue
        const comment = instruction.comment ?? ''
        if (comment !== wanted) continue
        for (let back = index - 1; back >= Math.max(0, index - 6); back -= 1) {
          const previous = instructions[back]
          const literal = /^String "([\s\S]*)"$/.exec(previous.comment ?? '')
          if (literal !== null) {
            sites.push({ className: entry.name, method: method.name, literal: literal[1] })
            break
          }
          if (previous.mnemonic !== 'dup' && previous.mnemonic !== 'ldc' && previous.mnemonic !== 'ldc_w') break
        }
      }
    }
  }
  return sites
}

export function runInterpret(scan: AuditScan, _args: AuditToolArgs): ModuleReport {
  const report = makeReport('interpret', scan.jarPath, '', COPYRIGHT_NOTICE)
  const { lookup } = methodTargets(scan)

  const strongProtection: string[] = []
  for (const entry of scan.classes) {
    for (const reference of entry.code.classRefs) {
      if (/javax\/crypto|java\/security|Cipher|AES|DESede|RC4|ChaCha/i.test(reference)) strongProtection.push(reference)
    }
  }
  const uniqueProtection = [...new Set(strongProtection)].slice(0, 8)

  const candidates: Candidate[] = []
  for (const entry of scan.classes) {
    for (const method of entry.code.methods) {
      if (!isCandidate(method)) continue
      candidates.push({ target: { className: entry.name, clazz: entry.code, method }, key: `${entry.name}.${method.name}:${method.descriptor}` })
      if (candidates.length >= 60) break
    }
  }

  const attempts: {
    className: string
    method: string
    descriptor: string
    sites: number
    supported: boolean
    reason?: string
    decrypted: { ciphertext: string; plaintext: string }[]
  }[] = []
  const decrypted: { className: string; method: string; ciphertext: string; plaintext: string }[] = []

  for (const candidate of candidates) {
    const sites = callSites(scan, candidate.key)
    const record = {
      className: candidate.target.className,
      method: candidate.target.method.name,
      descriptor: candidate.target.method.descriptor,
      sites: sites.length,
      supported: true as boolean,
      reason: undefined as string | undefined,
      decrypted: [] as { ciphertext: string; plaintext: string }[],
    }

    for (const site of sites.slice(0, 12)) {
      const outcome = simulateMethod(candidate.target, [{ kind: 'string', value: site.literal }], lookup, { maxSteps: 20_000, maxDepth: 6 })
      if (!outcome.ok) {
        record.supported = false
        record.reason = outcome.unsupported !== undefined ? `unsupported opcode: ${outcome.unsupported}` : outcome.reason ?? 'no result'
        break
      }
      const value = outcome.value
      if (value === undefined) continue
      const text = textOf(value)
      if (text === undefined || !looksLikeText(value)) continue
      if (text === site.literal) continue
      record.decrypted.push({ ciphertext: clip(site.literal, 48), plaintext: clip(text, 60) })
      decrypted.push({ className: record.className, method: record.method, ciphertext: clip(site.literal, 48), plaintext: clip(text, 60) })
    }

    attempts.push(record)
    if (record.decrypted.length > 0) {
      report.findings.push(finding('info', 'INTERPRET_DECRYPTED', `${record.className}.${record.method} decodes ${record.decrypted.length} literal(s)`, {
        suggestion: record.decrypted[0] === undefined ? undefined : `e.g. "${record.decrypted[0].plaintext}"`,
      }))
    } else if (!record.supported) {
      report.findings.push(finding('info', 'INTERPRET_UNSUPPORTED', `${record.className}.${record.method} is outside the supported subset`, {
        suggestion: record.reason,
      }))
    }
  }

  if (uniqueProtection.length > 0) {
    report.findings.push(finding('warning', 'INTERPRET_STRONG_PROTECTION', 'the jar references crypto APIs; strong string encryption is not recoverable statically', {
      suggestion: `not attempting to unpack. Relevant classes: ${uniqueProtection.join(', ')}`,
    }))
  }
  if (decrypted.length === 0 && candidates.length > 0 && report.findings.length === 0) {
    report.findings.push(finding('info', 'INTERPRET_NO_RESULT', 'no bounded decryptor produced readable text', {
      suggestion: 'The decryptor may need a key parameter, a field or an invokedynamic; those are out of scope by design.',
    }))
  }
  if (candidates.length === 0) {
    report.findings.push(finding('info', 'INTERPRET_NO_CANDIDATE', 'no short static method returns text from a string/array parameter', {
      suggestion: 'Nothing here looks like a decryptor; prefer strings mode for a static inventory.',
    }))
  }

  report.summary = `${candidates.length} candidate(s), ${decrypted.length} literal(s) recovered, ${attempts.filter((attempt) => !attempt.supported).length} unsupported`
  report.data = {
    candidates: attempts.length,
    recovered: decrypted.length,
    unsupported: attempts.filter((attempt) => !attempt.supported).length,
    strongProtection: uniqueProtection,
    decrypted,
    tables: [
      {
        title: 'Decrypted literals',
        headers: ['method', 'ciphertext', 'plaintext'],
        rows: decrypted.slice(0, 12).map((item) => [clip(`${item.className}.${item.method}`, 46), item.ciphertext, item.plaintext]),
      },
      {
        title: 'Candidates',
        headers: ['method', 'sites', 'state'],
        rows: attempts.slice(0, 12).map((attempt) => [clip(`${attempt.className}.${attempt.method}`, 46), String(attempt.sites), attempt.supported ? 'simulated' : 'unsupported']),
      },
    ],
  }
  report.nextSteps.push('Run strings mode on the same jar: interpreted literals and static samples together show how much is still hidden.')
  report.nextSteps.push('Nothing is decrypted in place — the plugin never rewrites the jar it audits.')
  return finishReport(report)
}

/** Exported for tests: the decryptor predicate, kept next to the mode that uses it. */
export function looksLikeDecryptor(method: MethodCode, clazz: ClassCode): boolean {
  void clazz
  return isCandidate(method)
}