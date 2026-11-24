/**
 * `dataflow`: where does a constant go?
 *
 * The other audit modes answer "what is in this jar"; this one answers "if I
 * change this literal, what else changes". It walks every method once with a
 * value stack whose entries remember their origin (a literal, a parameter, or
 * unknown), records which origin lands in which argument slot of which call,
 * and then follows those edges from a seed literal.
 *
 * The scan is linear: a value that arrives through a branch merge is unknown.
 * That is a real limit and it is stated in the report instead of guessed
 * around, because a wrong "this constant reaches the network call" is worse
 * than an honest "I lost track at offset 74".
 */

import { disassemble, type Instruction } from '../core/bytecode.js'
import type { ClassCode, MethodCode } from '../core/code-reader.js'
import { descriptorTypes } from '../core/bytecode-sim.js'

/* -------------------------------------------------------------------------- */
/* types                                                                      */
/* -------------------------------------------------------------------------- */

export type Origin =
  | { kind: 'literal'; text: string; offset: number }
  | { kind: 'param'; index: number }
  | { kind: 'unknown'; because?: string }

export interface CallSite {
  owner: string
  name: string
  descriptor: string
  at: number
  args: Origin[]
}

export interface MethodFlow {
  className: string
  method: string
  descriptor: string
  sites: CallSite[]
  returns: Origin[]
  literalPushes: { text: string; offset: number }[]
  /** Instructions whose effect the linear scan could not model. */
  gaps: number
}

export interface FlowEdge {
  from: string
  to: string
  kind: 'argument' | 'return'
  argIndex: number
  paramIndex: number
  at: number
  via: string
}

export interface FlowChain {
  seed: string
  nodes: string[]
  edges: FlowEdge[]
}

export interface DataflowReport {
  flows: MethodFlow[]
  edges: FlowEdge[]
  chains: FlowChain[]
  unpropagated: { method: string; text: string; offset: number }[]
  gaps: number
}

/* -------------------------------------------------------------------------- */
/* the linear value stack                                                     */
/* -------------------------------------------------------------------------- */

interface OpEffect {
  pop: number
  push: number
}

/**
 * Stack effects for the opcodes a constant actually travels through. Everything
 * absent from this table clears the stack: it is safer to forget than to keep
 * an origin that is no longer the top of the stack.
 */
const EFFECTS: Record<string, OpEffect> = {
  nop: { pop: 0, push: 0 },
  aconst_null: { pop: 0, push: 1 },
  iconst_m1: { pop: 0, push: 1 },
  iconst_0: { pop: 0, push: 1 },
  iconst_1: { pop: 0, push: 1 },
  iconst_2: { pop: 0, push: 1 },
  iconst_3: { pop: 0, push: 1 },
  iconst_4: { pop: 0, push: 1 },
  iconst_5: { pop: 0, push: 1 },
  lconst_0: { pop: 0, push: 1 },
  lconst_1: { pop: 0, push: 1 },
  fconst_0: { pop: 0, push: 1 },
  fconst_1: { pop: 0, push: 1 },
  fconst_2: { pop: 0, push: 1 },
  dconst_0: { pop: 0, push: 1 },
  dconst_1: { pop: 0, push: 1 },
  bipush: { pop: 0, push: 1 },
  sipush: { pop: 0, push: 1 },
  ldc: { pop: 0, push: 1 },
  ldc_w: { pop: 0, push: 1 },
  ldc2_w: { pop: 0, push: 1 },
  iload: { pop: 0, push: 1 },
  lload: { pop: 0, push: 1 },
  fload: { pop: 0, push: 1 },
  dload: { pop: 0, push: 1 },
  aload: { pop: 0, push: 1 },
  iload_0: { pop: 0, push: 1 },
  iload_1: { pop: 0, push: 1 },
  iload_2: { pop: 0, push: 1 },
  iload_3: { pop: 0, push: 1 },
  aload_0: { pop: 0, push: 1 },
  aload_1: { pop: 0, push: 1 },
  aload_2: { pop: 0, push: 1 },
  aload_3: { pop: 0, push: 1 },
  istore: { pop: 1, push: 0 },
  astore: { pop: 1, push: 0 },
  istore_0: { pop: 1, push: 0 },
  istore_1: { pop: 1, push: 0 },
  istore_2: { pop: 1, push: 0 },
  istore_3: { pop: 1, push: 0 },
  astore_0: { pop: 1, push: 0 },
  astore_1: { pop: 1, push: 0 },
  astore_2: { pop: 1, push: 0 },
  astore_3: { pop: 1, push: 0 },
  pop: { pop: 1, push: 0 },
  pop2: { pop: 1, push: 0 },
  dup: { pop: 0, push: 1 },
  dup2: { pop: 0, push: 1 },
  swap: { pop: 2, push: 2 },
  arraylength: { pop: 1, push: 1 },
  i2l: { pop: 1, push: 1 },
  i2f: { pop: 1, push: 1 },
  i2d: { pop: 1, push: 1 },
  l2i: { pop: 1, push: 1 },
  i2b: { pop: 1, push: 1 },
  i2c: { pop: 1, push: 1 },
  i2s: { pop: 1, push: 1 },
  checkcast: { pop: 1, push: 1 },
  iadd: { pop: 2, push: 1 },
  isub: { pop: 2, push: 1 },
  imul: { pop: 2, push: 1 },
  idiv: { pop: 2, push: 1 },
  irem: { pop: 2, push: 1 },
  iand: { pop: 2, push: 1 },
  ior: { pop: 2, push: 1 },
  ixor: { pop: 2, push: 1 },
  ishl: { pop: 2, push: 1 },
  ishr: { pop: 2, push: 1 },
  iushr: { pop: 2, push: 1 },
  ineg: { pop: 1, push: 1 },
  getstatic: { pop: 0, push: 1 },
  getfield: { pop: 1, push: 1 },
  putstatic: { pop: 1, push: 0 },
  putfield: { pop: 2, push: 0 },
  new: { pop: 0, push: 1 },
  instanceof: { pop: 1, push: 1 },
  goto: { pop: 0, push: 0 },
  return: { pop: 0, push: 0 },
}

const BRANCH_TARGET = /^-> (-?\d+)$/
const LITERAL_COMMENT = /^(?:String|Utf8) "([\s\S]*)"$/
const INVOKE_COMMENT = /^Method (.+)\.([^.:]+):(.+)$/

function localIndex(instruction: Instruction): number {
  const inline = /^(?:[ilfda]load|[ilfda]store)_([0-3])$/.exec(instruction.mnemonic)
  if (inline !== null) return Number(inline[1])
  const parsed = Number(instruction.operands.trim())
  return Number.isInteger(parsed) ? parsed : -1
}

function isInvoke(mnemonic: string): boolean {
  return mnemonic === 'invokestatic' || mnemonic === 'invokevirtual' || mnemonic === 'invokespecial' || mnemonic === 'invokeinterface'
}

function scanMethod(className: string, method: MethodCode, clazz: ClassCode): MethodFlow {
  const flow: MethodFlow = {
    className,
    method: method.name,
    descriptor: method.descriptor,
    sites: [],
    returns: [],
    literalPushes: [],
    gaps: 0,
  }
  if (method.code === undefined) return flow
  const instructions = disassemble(method.code, clazz.pool).instructions
  const stack: Origin[] = []
  const params = descriptorTypes(method.descriptor).params
  const staticMethod = (method.access & 0x0008) !== 0
  const baseSlot = staticMethod ? 0 : 1

  const clear = (because: string): void => {
    stack.length = 0
    flow.gaps += 1
    void because
  }

  for (const instruction of instructions) {
    const mnemonic = instruction.mnemonic

    if (isInvoke(mnemonic)) {
      const match = INVOKE_COMMENT.exec(instruction.comment ?? '')
      if (match === null) {
        clear(`unreadable invoke at ${instruction.offset}`)
        continue
      }
      const descriptor = match[3]
      const argTypes = descriptorTypes(descriptor).params
      const args: Origin[] = new Array(argTypes.length)
      for (let index = argTypes.length - 1; index >= 0; index -= 1) {
        args[index] = stack.pop() ?? { kind: 'unknown', because: 'stack underflow' }
      }
      if (mnemonic !== 'invokestatic') stack.pop()
      flow.sites.push({ owner: match[1], name: match[2], descriptor, at: instruction.offset, args })
      const returns = descriptorTypes(descriptor).returns
      if (returns !== 'V') stack.push({ kind: 'unknown', because: `return of ${match[1]}.${match[2]}` })
      continue
    }

    if (mnemonic.endsWith('return')) {
      const value = mnemonic === 'return' ? undefined : stack.pop()
      flow.returns.push(value ?? { kind: 'unknown', because: 'void' })
      continue
    }

    if (mnemonic === 'ldc' || mnemonic === 'ldc_w' || mnemonic === 'ldc2_w') {
      const literal = LITERAL_COMMENT.exec(instruction.comment ?? '')
      if (literal !== null) {
        const text = literal[1]
        flow.literalPushes.push({ text, offset: instruction.offset })
        stack.push({ kind: 'literal', text, offset: instruction.offset })
      } else {
        stack.push({ kind: 'unknown', because: `ldc ${instruction.comment ?? ''}` })
      }
      continue
    }

    if (/^[ilfda]load(_[0-3])?$/.test(mnemonic)) {
      const index = localIndex(instruction)
      const paramIndex = index - baseSlot
      if (paramIndex >= 0 && paramIndex < params.length) stack.push({ kind: 'param', index: paramIndex })
      else stack.push({ kind: 'unknown', because: `local ${index}` })
      continue
    }

    if (/^[ilfda]store(_[0-3])?$/.test(mnemonic)) {
      stack.pop()
      continue
    }

    if (BRANCH_TARGET.test(instruction.comment ?? '') && mnemonic !== 'goto') {
      // A conditional branch joins two paths; the following code cannot trust
      // whatever was on the stack.
      clear(`branch at ${instruction.offset}`)
      continue
    }

    const effect = EFFECTS[mnemonic]
    if (effect === undefined) {
      clear(`unmodelled ${mnemonic} at ${instruction.offset}`)
      continue
    }
    for (let index = 0; index < effect.pop; index += 1) stack.pop()
    for (let index = 0; index < effect.push; index += 1) stack.push({ kind: 'unknown', because: mnemonic })
  }

  return flow
}

/* -------------------------------------------------------------------------- */
/* graph                                                                      */
/* -------------------------------------------------------------------------- */

/** One method's call sites with argument origins — the unit the rules match on. */
export function scanMethodFlow(className: string, method: MethodCode, clazz: ClassCode): MethodFlow {
  return scanMethod(className, method, clazz)
}

function methodKey(className: string, method: string, descriptor: string): string {
  return `${className}.${method}${descriptor.slice(0, descriptor.indexOf(')') + 1)}`
}

function matches(seed: string, text: string, exact: boolean): boolean {
  return exact ? text === seed : text.includes(seed)
}

export function analyzeDataflow(
  classes: readonly ClassCode[],
  seed: string,
  options: { exact?: boolean; depth?: number; maxNodes?: number } = {},
): DataflowReport {
  const exact = options.exact === true
  const maxDepth = options.depth ?? 4
  const maxNodes = options.maxNodes !== undefined && options.maxNodes > 0 ? options.maxNodes : 400

  const flows: MethodFlow[] = []
  for (const clazz of classes) {
    for (const method of clazz.methods) {
      flows.push(scanMethod(clazz.name, method, clazz))
    }
  }

  const byKey = new Map<string, MethodFlow>()
  for (const flow of flows) byKey.set(methodKey(flow.className, flow.method, flow.descriptor), flow)

  const edges: FlowEdge[] = []
  const edgeKeys = new Set<string>()
  const pushEdge = (edge: FlowEdge): void => {
    const key = `${edge.from}|${edge.to}|${edge.kind}|${edge.argIndex}|${edge.paramIndex}`
    if (edgeKeys.has(key)) return
    edgeKeys.add(key)
    edges.push(edge)
  }

  // Literal → argument edges, and parameter → argument edges.
  for (const flow of flows) {
    if (flow.gaps > 0 && flow.sites.length === 0) continue
    const from = methodKey(flow.className, flow.method, flow.descriptor)
    for (const site of flow.sites) {
      const to = methodKey(site.owner, site.name, site.descriptor)
      if (!byKey.has(to)) continue
      site.args.forEach((origin, argIndex) => {
        if (origin.kind === 'param') {
          pushEdge({ from, to, kind: 'argument', argIndex, paramIndex: origin.index, at: site.at, via: `param#${origin.index}` })
        } else if (origin.kind === 'literal' && matches(seed, origin.text, exact)) {
          pushEdge({ from, to, kind: 'argument', argIndex, paramIndex: -1, at: site.at, via: `literal "${clip(origin.text)}"` })
        }
      })
    }
  }

  // Follow parameter positions through the callee.
  const chains: FlowChain[] = []
  const seeds = edges.filter((edge) => edge.paramIndex === -1)
  for (const seedEdge of seeds) {
    const nodePath = [seedEdge.from]
    const usedEdges: FlowEdge[] = [seedEdge]
    let current = seedEdge.to
    let paramIndex = seedEdge.argIndex
    let depth = 0
    while (depth < maxDepth && nodePath.length < maxNodes) {
      nodePath.push(current)
      const flow = byKey.get(current)
      if (flow === undefined) break
      const next = edges.find((edge) => edge.from === current && edge.paramIndex === paramIndex)
      if (next === undefined) break
      usedEdges.push(next)
      current = next.to
      paramIndex = next.argIndex
      depth += 1
      if (nodePath.includes(current)) break
    }
    chains.push({ seed, nodes: nodePath, edges: usedEdges })
  }

  const unpropagated: DataflowReport['unpropagated'] = []
  for (const flow of flows) {
    for (const literal of flow.literalPushes) {
      if (!matches(seed, literal.text, exact)) continue
      const used = flow.sites.some((site) => site.args.some((origin) => origin.kind === 'literal' && origin.offset === literal.offset))
      if (!used) unpropagated.push({ method: methodKey(flow.className, flow.method, flow.descriptor), text: literal.text, offset: literal.offset })
    }
  }

  return { flows, edges, chains, unpropagated, gaps: flows.reduce((total, flow) => total + flow.gaps, 0) }
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > 40 ? `${flat.slice(0, 37)}...` : flat
}

/** Mermaid rendering of every chain, one `flowchart LR` with a node per method. */
export function dataflowMermaid(report: DataflowReport): string {
  const ids = new Map<string, string>()
  const idOf = (name: string): string => {
    const existing = ids.get(name)
    if (existing !== undefined) return existing
    const id = `n${ids.size}`
    ids.set(name, id)
    return id
  }
  const lines: string[] = ['flowchart LR']
  for (const chain of report.chains) {
    for (const node of chain.nodes) lines.push(`  ${idOf(node)}["${node}"]`)
  }
  for (const chain of report.chains) {
    for (const edge of chain.edges) {
      const label = edge.kind === 'return' ? 'return' : `arg#${edge.argIndex} → param#${edge.paramIndex}`
      lines.push(`  ${idOf(edge.from)} -->|${label}| ${idOf(edge.to)}`)
    }
  }
  return lines.join('\n')
}