/**
 * `reachability`: what can actually run, and what merely takes up bytes?
 *
 * Three questions, all answered from the control-flow graph of one method at a
 * time:
 *  1. which instructions are reachable from offset 0 (or from an exception
 *     handler whose protected range is itself reachable)?
 *  2. which reachable instructions can never reach a `return` / `athrow`, i.e.
 *     sit in a loop with no way out?
 *  3. which conditional branches test a value that was pushed as a constant one
 *     instruction earlier — the classic opaque predicate an obfuscator leaves
 *     behind when it flattens a method?
 *
 * On top of that the mode lists declared methods that nothing in the jar
 * references — the dead weight a large refactor leaves behind. That check is
 * name-based and deliberately conservative: lambdas, synthetic accessors and
 * any method whose name appears as a string literal are left alone, because a
 * reflection call the scan cannot see is not dead code.
 */

import type { ClassCode, MethodCode } from '../../core/code-reader.js'
import { throwIfAborted } from '../../core/errors.js'
import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../../common/module.js'
import {
  ACC_PRIVATE,
  ACC_STATIC,
  clip,
  intConstOf,
  opsOf,
  successorsOf,
  type Op,
} from './ir.js'
import type { AuditClass, AuditScan } from '../scan.js'
import type { AuditToolArgs } from '../schema.js'

interface FlowGraph {
  offsets: number[]
  index: Map<number, number>
  successors: Map<number, number[]>
  /** Offsets that are `return*` or `athrow`. */
  exits: Set<number>
}

function buildGraph(method: MethodCode, ops: Op[]): FlowGraph {
  const offsets = ops.map((op) => op.offset)
  const index = new Map<number, number>()
  for (let cursor = 0; cursor < ops.length; cursor += 1) index.set(offsets[cursor] as number, cursor)
  const successors = new Map<number, number[]>()
  const exits = new Set<number>()

  for (let cursor = 0; cursor < ops.length; cursor += 1) {
    const op = ops[cursor] as Op
    const edges = new Set<number>()
    const next = successorsOf(op)
    for (const target of next.targets) if (index.has(target)) edges.add(target)
    if (next.fallthrough && cursor + 1 < ops.length) edges.add(offsets[cursor + 1] as number)
    successors.set(op.offset, [...edges])
    if (op.mnemonic.endsWith('return') || op.mnemonic === 'athrow') exits.add(op.offset)
  }

  // Exception handlers are entry points too, but only when the range they guard
  // is itself reachable — a handler around dead code is dead as well.
  const table = method.code?.exceptionTable ?? []
  for (const handler of table) {
    if (!index.has(handler.handlerPc)) continue
    for (const op of ops) {
      if (op.offset < handler.startPc || op.offset >= handler.endPc) continue
      const list = successors.get(op.offset) ?? []
      if (!list.includes(handler.handlerPc)) list.push(handler.handlerPc)
      successors.set(op.offset, list)
    }
  }
  return { offsets, index, successors, exits }
}

function reachableFrom(graph: FlowGraph): Set<number> {
  const seen = new Set<number>()
  const first = graph.offsets[0]
  if (first === undefined) return seen
  const queue = [first]
  while (queue.length > 0) {
    const current = queue.shift() as number
    if (seen.has(current)) continue
    seen.add(current)
    for (const next of graph.successors.get(current) ?? []) if (!seen.has(next)) queue.push(next)
  }
  return seen
}

/** Offsets that can still reach a return / athrow. */
function canExit(graph: FlowGraph, reachable: Set<number>): Set<number> {
  const reverse = new Map<number, number[]>()
  for (const [from, list] of graph.successors) {
    for (const to of list) {
      const bucket = reverse.get(to) ?? []
      bucket.push(from)
      reverse.set(to, bucket)
    }
  }
  const seen = new Set<number>()
  const queue: number[] = []
  for (const offset of graph.exits) if (reachable.has(offset)) queue.push(offset)
  while (queue.length > 0) {
    const current = queue.shift() as number
    if (seen.has(current)) continue
    seen.add(current)
    for (const previous of reverse.get(current) ?? []) if (!seen.has(previous)) queue.push(previous)
  }
  return seen
}

/**
 * Is the branch at `cursor` decided entirely by constants?
 *
 * A `if_icmp*` compares *two* stack slots, so it is only opaque when both
 * operands were pushed as constants: `length >= 2` pushes a computed length and
 * the constant 2, which is an ordinary guard, not a flattened predicate. The
 * one-operand forms (`ifeq`, `iflt`, …) read a single slot and stay a simple
 * "previous op is a constant" test.
 */
export function isOpaqueBranch(ops: Op[], cursor: number): boolean {
  const op = ops[cursor] as Op
  if (!op.mnemonic.startsWith('if')) return false
  if (op.mnemonic.startsWith('if_acmp')) return false
  if (op.mnemonic === 'ifnull' || op.mnemonic === 'ifnonnull') return false
  const previous = ops[cursor - 1]
  if (previous === undefined) return false
  if (op.mnemonic.startsWith('if_icmp')) {
    const before = ops[cursor - 2]
    if (before === undefined) return false
    return intConstOf(previous) !== undefined && intConstOf(before) !== undefined
  }
  return intConstOf(previous) !== undefined
}

interface MethodReachability {
  method: MethodCode
  total: number
  dead: number
  opaque: number
  trapped: number
  complexity: number
  graph: FlowGraph
  ops: Op[]
  reachable: Set<number>
}

function analyseMethod(classCode: ClassCode, method: MethodCode): MethodReachability {
  const { ops } = opsOf(classCode, method)
  const graph = buildGraph(method, ops)
  const reachable = reachableFrom(graph)
  const exits = canExit(graph, reachable)
  let opaque = 0
  for (let cursor = 0; cursor < ops.length; cursor += 1) {
    const op = ops[cursor] as Op
    if (!reachable.has(op.offset)) continue
    if (isOpaqueBranch(ops, cursor)) opaque += 1
  }
  let trapped = 0
  for (const offset of reachable) if (!exits.has(offset)) trapped += 1
  const edges = [...graph.successors.values()].reduce((sum, list) => sum + list.length, 0)
  const complexity = Math.max(1, edges - graph.offsets.length + 2)
  return {
    method,
    total: ops.length,
    dead: graph.offsets.length - reachable.size,
    opaque,
    trapped,
    complexity,
    graph,
    ops,
    reachable,
  }
}

const SKIP_UNREFERENCED = /^(lambda\$|\$desugar\$|access\$|<clinit>$|<init>$|this\$)/

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

function graphMermaid(result: MethodReachability, limit = 40): string {
  const lines = ['graph TD', `  subgraph ${SAN(result.method.name)}["${clip(result.method.name, 40)} ${clip(result.method.descriptor, 30)}"]`]
  const shown = result.ops.slice(0, limit)
  for (const op of shown) {
    const label = `${op.offset}: ${op.mnemonic}${op.operands === '' ? '' : ` ${op.operands}`}`
    const shape = `n${op.offset}["${label.replace(/"/g, "'")}"]`
    lines.push(`    ${shape}${result.reachable.has(op.offset) ? '' : ':::dead'}`)
  }
  for (const op of shown) {
    const targets = result.graph.successors.get(op.offset) ?? []
    for (const target of targets) {
      if (!shown.some((entry) => entry.offset === target)) continue
      lines.push(`    n${op.offset} --> n${target}`)
    }
  }
  lines.push('  end', '  classDef dead fill:#eee,stroke:#999,stroke-dasharray:3 3,color:#777')
  if (result.ops.length > limit) lines.push(`  %% ${result.ops.length - limit} more instruction(s) not drawn`)
  return lines.join('\n')
}

function SAN(value: string): string {
  return `m_${value.replace(/[^A-Za-z0-9]/g, '_')}`
}

export async function runReachability(scan: AuditScan, _args: AuditToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const report = makeReport('reachability', scan.jarPath, '', COPYRIGHT_NOTICE)

  const deadMethods: Array<{ entry: string; className: string; method: string; dead: number; total: number }> = []
  const opaqueHits: Array<{ entry: string; className: string; method: string; count: number }> = []
  const trappedHits: Array<{ entry: string; className: string; method: string; count: number }> = []
  const complexity: Array<{ where: string; value: number }> = []
  let worst: MethodReachability | undefined
  let worstClass: AuditClass | undefined
  let deadInstructions = 0
  let methodsAnalysed = 0

  const referenced = new Set<string>()
  const literals = new Set<string>()
  for (const auditClass of scan.classes) {
    for (const text of auditClass.code.strings) literals.add(text)
    for (const ref of auditClass.code.memberRefs) referenced.add(`${ref.owner}#${ref.name}`)
  }

  for (const auditClass of scan.classes) {
    throwIfAborted(signal, 'The reachability scan')
    for (const method of auditClass.code.methods) {
      if (method.code === undefined || method.native === true || method.abstract === true) continue
      methodsAnalysed += 1
      const result = analyseMethod(auditClass.code, method)
      deadInstructions += result.dead
      if (result.dead > 0) {
        deadMethods.push({ entry: auditClass.entry, className: auditClass.name, method: `${method.name}${method.descriptor}`, dead: result.dead, total: result.total })
        if (worst === undefined || result.dead > worst.dead) {
          worst = result
          worstClass = auditClass
        }
      }
      if (result.opaque > 0) opaqueHits.push({ entry: auditClass.entry, className: auditClass.name, method: method.name, count: result.opaque })
      if (result.trapped > 0) trappedHits.push({ entry: auditClass.entry, className: auditClass.name, method: method.name, count: result.trapped })
      if (result.complexity > 10) complexity.push({ where: `${auditClass.name}.${method.name}`, value: result.complexity })
    }
  }

  const unreferenced: Array<{ entry: string; className: string; method: string }> = []
  for (const auditClass of scan.classes) {
    for (const method of auditClass.code.methods) {
      if ((method.access & ACC_PRIVATE) === 0) continue
      if ((method.access & ACC_STATIC) === 0 && method.name === '<init>') continue
      if (SKIP_UNREFERENCED.test(method.name)) continue
      const key = `${auditClass.code.internalName}#${method.name}`
      if (referenced.has(key)) continue
      if (literals.has(method.name)) continue
      unreferenced.push({ entry: auditClass.entry, className: auditClass.name, method: `${method.name}${method.descriptor}` })
    }
  }

  deadMethods.sort((left, right) => right.dead - left.dead)

  for (const entry of deadMethods.slice(0, 12)) {
    report.findings.push(finding(entry.dead > 40 ? 'warning' : 'info', 'DEAD_CODE', `${entry.dead}/${entry.total} instruction(s) unreachable in ${entry.className}.${entry.method}`, {
      file: entry.entry,
      suggestion: 'Unreachable instructions come from a removed branch or from obfuscation; they cannot affect behaviour.',
    }))
  }
  for (const entry of opaqueHits.slice(0, 8)) {
    report.findings.push(finding('warning', 'OPAQUE_PREDICATE', `${entry.count} conditional branch(es) test a constant in ${entry.className}.${entry.method}`, {
      file: entry.entry,
      suggestion: 'A branch on a value pushed one instruction earlier always takes the same edge — a flattening artefact or a deliberately confusing guard.',
    }))
  }
  for (const entry of trappedHits.slice(0, 8)) {
    report.findings.push(finding('warning', 'NO_EXIT_LOOP', `${entry.count} reachable instruction(s) cannot reach any return in ${entry.className}.${entry.method}`, {
      file: entry.entry,
      suggestion: 'The only way out of that region is an exception thrown from a call; check whether the loop is intentional (a worker loop) or an obfuscator artefact.',
    }))
  }
  for (const entry of unreferenced.slice(0, 12)) {
    if (entry.method.startsWith('lambda$')) continue
    report.findings.push(finding('info', 'UNREFERENCED_METHOD', `nothing in the jar references private ${entry.className}.${entry.method}`, {
      file: entry.entry,
      suggestion: 'Dead private methods inflate the jar and the attack surface; delete them once a build confirms they are unused outside reflection.',
    }))
  }
  if (deadInstructions === 0 && opaqueHits.length === 0 && unreferenced.length === 0) {
    report.findings.push(finding('info', 'REACHABILITY_CLEAN', `every instruction in ${methodsAnalysed} method(s) is reachable and branching on real values`))
  }

  complexity.sort((left, right) => right.value - left.value)

  report.summary = `${deadInstructions} unreachable instruction(s), ${opaqueHits.length} method(s) with opaque predicates, ${unreferenced.length} unreferenced private method(s) across ${methodsAnalysed} method(s)`
  const sample = worst === undefined || worstClass === undefined ? undefined : graphMermaid(worst)
  report.data = {
    methods: methodsAnalysed,
    classes: scan.classes.length,
    deadInstructions,
    deadMethods: deadMethods.length,
    opaquePredicates: opaqueHits.reduce((sum, entry) => sum + entry.count, 0),
    noExitMethods: trappedHits.length,
    unreferenced: unreferenced.length,
    ...(sample === undefined ? {} : { mermaid: sample }),
    tables: [
      {
        title: 'Methods with unreachable code',
        headers: ['method', 'dead', 'total'],
        rows: deadMethods.slice(0, 12).map((entry) => [`${entry.className}.${entry.method}`.slice(0, 60), String(entry.dead), String(entry.total)]),
      },
      {
        title: 'Highest cyclomatic complexity',
        headers: ['method', 'complexity'],
        rows: complexity.slice(0, 10).map((entry) => [entry.where.slice(0, 60), String(entry.value)]),
      },
      {
        title: 'Unreferenced private methods',
        headers: ['class', 'method'],
        rows: unreferenced.slice(0, 10).map((entry) => [entry.className.slice(0, 40), entry.method.slice(0, 40)]),
      },
    ],
    highlights: [
      ...deadMethods.slice(0, 4).map((entry) => ({ label: `dead ${entry.dead} insn`, detail: `${entry.className}.${entry.method}`, severity: 'info' })),
      ...opaqueHits.slice(0, 4).map((entry) => ({ label: 'opaque predicate', detail: `${entry.className}.${entry.method}`, severity: 'warning' })),
    ],
  }
  report.notes.push('Reachability starts at offset 0 plus every exception handler whose protected range is reachable; a handler around dead code is reported as dead too.')
  report.notes.push('The unreferenced-method check matches owner + name only and skips lambdas, synthetic accessors and any name that appears as a string literal, so a visible reflection call is not a finding.')
  if (worst !== undefined && worstClass !== undefined) {
    report.notes.push(`The drawn graph is ${worstClass.name}.${worst.method.name} (${worst.dead} unreachable instruction(s)); dashed nodes are dead.`)
  }
  report.nextSteps.push('Enable the jar\'s own CI test suite before deleting anything reported as unreferenced: reflection the scan cannot see is the usual false positive.')
  report.nextSteps.push('Run flatten-recover on a method reported with opaque predicates — the predicates are usually the dispatch guards of a flat state machine.')
  return finishReport(report)
}