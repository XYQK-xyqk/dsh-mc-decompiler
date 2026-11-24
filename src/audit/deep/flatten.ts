/**
 * `flatten-recover`: un-flatten the state machine an obfuscator built.
 *
 * Control-flow flattening replaces straight-line code with one loop around a
 * `switch (state)` dispatch, where every original basic block becomes a `case`
 * that ends by assigning the next state and jumping back. The structure is
 * static and reversible: the dispatcher is a switch, the state is a local, each
 * case assigns the next state with a constant store, and the entry state is the
 * constant stored before the loop starts. Following those assignments rebuilds
 * the original order.
 *
 * What this mode will not do: reconstruct source. It reports the recovered
 * *order of blocks*, so a human (or a decompiler) knows which `case` follows
 * which. When the dispatcher is fed by a computed value (a call, an arithmetic
 * combination) rather than a constant store — the shape of a VM-based
 * protector — the method is marked unsupported and left alone. No unpacking is
 * attempted, ever.
 */

import type { ClassCode, MethodCode } from '../../core/code-reader.js'
import { throwIfAborted } from '../../core/errors.js'
import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../../common/module.js'
import {
  clip,
  intConstOf,
  isInvoke,
  isReturn,
  isSwitch,
  localAccessOf,
  opsOf,
  type Op,
} from './ir.js'
import type { AuditScan } from '../scan.js'
import type { AuditToolArgs } from '../schema.js'

interface CaseBlock {
  state: number
  start: number
  ops: Op[]
  nextState?: number
  terminal?: 'return' | 'throw' | 'switch' | 'other'
  loopsBack: boolean
}

export interface FlattenAnalysis {
  className: string
  method: string
  descriptor: string
  dispatcher: number
  stateVar: number
  caseCount: number
  entryState?: number
  order: number[]
  cases: CaseBlock[]
  unsupported?: string
}

function caseStarts(switchOp: Op): number[] {
  const targets: number[] = []
  for (const pair of switchOp.operands.split(',')) {
    const colon = pair.lastIndexOf(':')
    if (colon === -1) continue
    const value = Number(pair.slice(colon + 1).trim())
    if (Number.isFinite(value) && !targets.includes(value)) targets.push(value)
  }
  if (switchOp.comment.startsWith('-> ')) {
    const fallback = Number(switchOp.comment.slice(3))
    if (Number.isFinite(fallback) && !targets.includes(fallback)) targets.push(fallback)
  }
  return targets
}

/** Which local slot the dispatcher reads. */
function stateVarOf(ops: Op[], switchIndex: number): number | undefined {
  for (let cursor = switchIndex - 1; cursor >= 0 && cursor >= switchIndex - 3; cursor -= 1) {
    const op = ops[cursor] as Op
    const access = localAccessOf(op)
    if (access !== undefined && access.kind === 'load') return access.index
    if (isInvoke(op.mnemonic) || /^i(add|sub|mul|div|rem|xor|and|or|shl|shr|ushr)$/.test(op.mnemonic)) return undefined
  }
  return undefined
}

function collectCase(ops: Op[], indexByOffset: Map<number, number>, start: number, stateVar: number, dispatcher: number): CaseBlock | undefined {
  const startIndex = indexByOffset.get(start)
  if (startIndex === undefined) return undefined
  const body: Op[] = []
  let nextState: number | undefined
  let terminal: CaseBlock['terminal']
  let loopsBack = false
  for (let cursor = startIndex; cursor < ops.length; cursor += 1) {
    const op = ops[cursor] as Op
    body.push(op)
    if (body.length > 400) break
    if (isSwitch(op.mnemonic)) {
      terminal = 'switch'
      break
    }
    if (isReturn(op.mnemonic)) {
      terminal = 'return'
      break
    }
    if (op.mnemonic === 'athrow') {
      terminal = 'throw'
      break
    }
    if (op.mnemonic === 'goto' || op.mnemonic === 'goto_w') {
      const target = Number(op.comment.slice(3))
      loopsBack = Number.isFinite(target) && target <= dispatcher
      terminal = 'other'
      break
    }
    // A constant store into the state variable is the case's "next state".
    const access = localAccessOf(op)
    if (access !== undefined && access.kind === 'store' && access.index === stateVar) {
      const previous = ops[cursor - 1]
      const value = previous === undefined ? undefined : intConstOf(previous)
      if (value !== undefined) nextState = value
    }
  }
  return { state: -1, start, ops: body, nextState, terminal, loopsBack }
}

function analyseMethod(classCode: ClassCode, method: MethodCode): FlattenAnalysis | undefined {
  const { ops } = opsOf(classCode, method)
  if (ops.length < 20) return undefined
  const indexByOffset = new Map<number, number>()
  for (let cursor = 0; cursor < ops.length; cursor += 1) indexByOffset.set((ops[cursor] as Op).offset, cursor)

  let switchIndex = -1
  for (let cursor = 0; cursor < ops.length; cursor += 1) {
    const op = ops[cursor] as Op
    if (!isSwitch(op.mnemonic)) continue
    if (caseStarts(op).length >= 3) {
      switchIndex = cursor
      break
    }
  }
  if (switchIndex === -1) return undefined

  const switchOp = ops[switchIndex] as Op
  const starts = caseStarts(switchOp)
  const stateVar = stateVarOf(ops, switchIndex)
  if (stateVar === undefined) {
    return {
      className: classCode.name,
      method: method.name,
      descriptor: method.descriptor,
      dispatcher: switchOp.offset,
      stateVar: -1,
      caseCount: starts.length,
      order: [],
      cases: [],
      unsupported: `the switch at offset ${switchOp.offset} dispatches on a value that is not a local load — VM-style dispatch, not delayered`,
    }
  }
  if (starts.length > 64) {
    return {
      className: classCode.name,
      method: method.name,
      descriptor: method.descriptor,
      dispatcher: switchOp.offset,
      stateVar,
      caseCount: starts.length,
      order: [],
      cases: [],
      unsupported: `the dispatcher has ${starts.length} cases — a VM interpreter rather than a flattened method; not delayered`,
    }
  }

  // Entry state: the last constant stored into the state local before the switch.
  let entryState: number | undefined
  for (let cursor = switchIndex - 1; cursor >= 0; cursor -= 1) {
    const op = ops[cursor] as Op
    const access = localAccessOf(op)
    if (access === undefined || access.kind !== 'store' || access.index !== stateVar) continue
    const previous = ops[cursor - 1]
    const value = previous === undefined ? undefined : intConstOf(previous)
    if (value !== undefined) {
      entryState = value
      break
    }
  }

  const cases: CaseBlock[] = []
  for (const start of starts) {
    const block = collectCase(ops, indexByOffset, start, stateVar, switchOp.offset)
    if (block === undefined) continue
    // The case's own key: which switch entry points at it.
    const key = switchOp.operands.split(',').map((pair) => pair.trim()).find((pair) => Number(pair.slice(pair.lastIndexOf(':') + 1).trim()) === start)
    const keyText = key?.slice(0, key.lastIndexOf(':')).trim()
    block.state = keyText !== undefined && Number.isFinite(Number(keyText)) ? Number(keyText) : start
    cases.push(block)
  }

  const order: number[] = []
  let current = entryState
  const seen = new Set<number>()
  while (current !== undefined && order.length < 64 && !seen.has(current)) {
    seen.add(current)
    order.push(current)
    const block = cases.find((entry) => entry.state === current)
    if (block === undefined) break
    if (block.terminal === 'return' || block.terminal === 'throw') break
    current = block.nextState
  }

  return {
    className: classCode.name,
    method: method.name,
    descriptor: method.descriptor,
    dispatcher: switchOp.offset,
    stateVar,
    caseCount: starts.length,
    entryState,
    order,
    cases,
  }
}

function caseSummary(block: CaseBlock): string {
  const interesting = block.ops.filter((op) => isInvoke(op.mnemonic) || op.mnemonic === 'getfield' || op.mnemonic === 'putfield' || op.mnemonic === 'new')
  if (interesting.length === 0) return `${block.ops.length} insn`
  return interesting.slice(0, 3).map((op) => `${op.mnemonic}${op.comment === '' ? '' : ` ${clip(op.comment, 24)}`}`).join('; ')
}

function flattenMermaid(analysis: FlattenAnalysis): string {
  const lines = ['graph LR']
  const drawn = analysis.order.length > 0 ? analysis.order : analysis.cases.map((entry) => entry.state)
  for (const state of drawn.slice(0, 24)) {
    const block = analysis.cases.find((entry) => entry.state === state)
    lines.push(`  s${state}["state ${state}: ${(block === undefined ? 'missing' : caseSummary(block)).replace(/"/g, "'")}"]`)
  }
  for (let index = 0; index + 1 < drawn.slice(0, 24).length; index += 1) {
    lines.push(`  s${drawn[index]} --> s${drawn[index + 1]}`)
  }
  if (drawn.length === 0) lines.push('  none["no dispatch chain recovered"]')
  return lines.join('\n')
}

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

export async function runFlattenRecover(scan: AuditScan, args: AuditToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const report = makeReport('flatten-recover', scan.jarPath, '', COPYRIGHT_NOTICE)
  const wanted = args.className?.toLowerCase()
  const analyses: FlattenAnalysis[] = []
  const unsupported: FlattenAnalysis[] = []
  let methodsScanned = 0

  for (const auditClass of scan.classes) {
    throwIfAborted(signal, 'The flatten-recover scan')
    if (wanted !== undefined && !auditClass.name.toLowerCase().includes(wanted) && !auditClass.entry.toLowerCase().includes(wanted)) continue
    for (const method of auditClass.code.methods) {
      if (method.code === undefined || method.native === true || method.abstract === true) continue
      methodsScanned += 1
      const analysis = analyseMethod(auditClass.code, method)
      if (analysis === undefined) continue
      if (analysis.unsupported === undefined && analysis.caseCount >= 3) analyses.push(analysis)
      else if (analysis.unsupported !== undefined) unsupported.push(analysis)
    }
  }

  const recovered = analyses.filter((entry) => entry.order.length >= 2)
  recovered.sort((left, right) => right.caseCount - left.caseCount)

  for (const analysis of recovered.slice(0, 10)) {
    report.findings.push(finding(analysis.caseCount >= 6 ? 'warning' : 'info', 'FLATTEN_DETECTED',
      `flattened dispatcher with ${analysis.caseCount} case(s) in ${analysis.className}.${analysis.method}`, {
        suggestion: `recovered order: ${analysis.order.join(' -> ')} (state local ${analysis.stateVar}, entry ${analysis.entryState ?? 'unknown'})`,
      }))
  }
  for (const analysis of unsupported.slice(0, 8)) {
    report.findings.push(finding('info', 'FLATTEN_UNSUPPORTED', `${analysis.className}.${analysis.method}: ${analysis.unsupported ?? 'not delayered'}`, {
      suggestion: 'Dynamic dispatch is out of scope for a static tool: the method is reported, not unpacked.',
    }))
  }
  if (analyses.length === 0 && unsupported.length === 0) {
    report.findings.push(finding('info', 'FLATTEN_CLEAN', `no flattened dispatcher found across ${methodsScanned} method(s)`, {
      suggestion: 'Run obfuscation first: flattening without naming obfuscation is unusual, and the obfuscation mode names the protector family.',
    }))
  }

  const biggest = recovered[0]
  report.summary = `${recovered.length} flattened method(s) recovered, ${unsupported.length} marked unsupported, ${methodsScanned} method(s) scanned`
  report.data = {
    methods: methodsScanned,
    recovered: recovered.length,
    unsupported: unsupported.length,
    ...(biggest === undefined ? {} : { mermaid: flattenMermaid(biggest) }),
    tables: [
      {
        title: 'Recovered dispatch order',
        headers: ['method', 'cases', 'order'],
        rows: recovered.slice(0, 10).map((analysis) => [
          `${analysis.className}.${analysis.method}`.slice(0, 44),
          String(analysis.caseCount),
          analysis.order.join('->').slice(0, 60),
        ]),
      },
      {
        title: 'Unsupported dispatchers',
        headers: ['method', 'reason'],
        rows: unsupported.slice(0, 8).map((analysis) => [`${analysis.className}.${analysis.method}`.slice(0, 40), clip(analysis.unsupported ?? '', 70)]),
      },
    ],
    highlights: recovered.slice(0, 6).map((analysis) => ({
      label: `${analysis.caseCount} cases`,
      detail: `${analysis.className}.${analysis.method} → ${analysis.order.join('->')}`,
      severity: analysis.caseCount >= 6 ? 'warning' : 'info',
    })),
  }
  report.notes.push('Recovery follows constant stores into the state local; it reports the order of the blocks, not decompiled source — that is what a static pass can defend.')
  report.notes.push('A dispatcher fed by a computed value is a VM interpreter, not a flattened method; those are listed as unsupported and never unpacked.')
  if (recovered.length > 0) report.notes.push('Feed the recovered order to a decompiler session as a reading guide: the states are already in execution order.')
  report.nextSteps.push('Pair this with reachability: the unreachable cases of a flattened method are usually the ones the dispatcher can never select.')
  report.nextSteps.push('If the order stops before a return, the next state was computed rather than stored — that case needs a manual read.')
  return finishReport(report)
}