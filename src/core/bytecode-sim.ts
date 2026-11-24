/**
 * A deliberately small JVM bytecode simulator.
 *
 * Two very different questions need the same machinery:
 *
 *  - `mc_mod_audit` `interpret` wants to *run* a short, self-contained method
 *    (typically a string decryptor) on arguments it read out of a call site, so
 *    a simple constant can be recovered without ever loading the mod.
 *  - `mc_mod_audit` `dataflow` wants to know *where a value came from*: which
 *    literal or parameter ends up in which argument slot of which call.
 *
 * Both need the value stack and the locals array. Nothing here emulates a JVM
 * security manager, class loader or reflection: unsupported opcodes stop the
 * simulation and say so, which is exactly the behaviour the `interpret` mode
 * promises for hardened code (mark unsupported, do not try to unpack).
 *
 * Modelling shortcuts, all of which are reported to the caller:
 *  - long/double occupy one stack slot here instead of two, so `dup2`/`pop2`
 *    act like `dup`/`pop`. That is fine for the straight-line shapes we run.
 *  - arrays are copied by value, so aliasing through two references is not
 *    modelled.
 *  - `ldc` of an int/float constant renders as `constant #n` in the listing and
 *    its value is unavailable, so it simulates as unknown.
 */

import { disassemble, type Instruction } from './bytecode.js'
import type { ClassCode, MethodCode } from './code-reader.js'

/* -------------------------------------------------------------------------- */
/* values                                                                     */
/* -------------------------------------------------------------------------- */

export type SimValue =
  | { kind: 'int'; value: number }
  | { kind: 'long'; value: bigint }
  | { kind: 'float'; value: number }
  | { kind: 'double'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'ints'; value: number[]; type: string }
  | { kind: 'refs'; value: SimValue[]; type: string }
  | { kind: 'ref'; value: string; text?: string }
  | { kind: 'null' }
  | { kind: 'unknown'; detail?: string }

const UNKNOWN: SimValue = { kind: 'unknown' }

export function unknownValue(detail?: string): SimValue {
  return detail === undefined ? UNKNOWN : { kind: 'unknown', detail }
}

/** Renders a simulated value as the scalar it stands for, if it is one. */
export function scalarOf(value: SimValue): number | string | bigint | undefined {
  switch (value.kind) {
    case 'int':
    case 'float':
    case 'double':
      return value.value
    case 'long':
      return value.value
    case 'string':
      return value.value
    default:
      return undefined
  }
}

/** Best-effort printable text of a value, used by `interpret` to judge a result. */
export function textOf(value: SimValue): string | undefined {
  if (value.kind === 'string') return value.value
  if (value.kind === 'ints') {
    const codes = value.type === '[C' ? value.value : value.value.map((byte) => byte & 0xff)
    return codes.map((code) => (code >= 32 && code < 127 ? String.fromCharCode(code) : '')).join('')
  }
  if (value.kind === 'ref' && value.text !== undefined) return value.text
  return undefined
}

function isPrintable(text: string): boolean {
  if (text.length === 0) return false
  let printable = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 32 && code !== 0x7f) printable += 1
  }
  return printable / text.length >= 0.85
}

export function looksLikeText(value: SimValue): boolean {
  const text = textOf(value)
  return text !== undefined && isPrintable(text)
}

/* -------------------------------------------------------------------------- */
/* descriptors                                                                */
/* -------------------------------------------------------------------------- */

export function descriptorTypes(descriptor: string): { params: string[]; returns: string } {
  const params: string[] = []
  let index = 1
  while (index < descriptor.length && descriptor[index] !== ')') {
    const start = index
    while (descriptor[index] === '[') index += 1
    if (descriptor[index] === 'L') {
      const semi = descriptor.indexOf(';', index)
      index = semi === -1 ? descriptor.length : semi + 1
    } else {
      index += 1
    }
    params.push(descriptor.slice(start, index))
  }
  const returns = descriptor.slice(descriptor.indexOf(')') + 1)
  return { params, returns }
}

export function typeOfDescriptor(type: string): 'int' | 'long' | 'float' | 'double' | 'ref' {
  if (type === 'J') return 'long'
  if (type === 'F') return 'float'
  if (type === 'D') return 'double'
  if (type === 'V') return 'ref'
  if (type.startsWith('L') || type.startsWith('[')) return 'ref'
  return 'int'
}

function zeroOf(type: string): SimValue {
  switch (typeOfDescriptor(type)) {
    case 'long':
      return { kind: 'long', value: 0n }
    case 'float':
      return { kind: 'float', value: 0 }
    case 'double':
      return { kind: 'double', value: 0 }
    case 'ref':
      return { kind: 'null' }
    default:
      return { kind: 'int', value: 0 }
  }
}

/* -------------------------------------------------------------------------- */
/* simulation                                                                 */
/* -------------------------------------------------------------------------- */

export interface SimTarget {
  className: string
  clazz: ClassCode
  method: MethodCode
}

export interface SimLookup {
  find(ownerDot: string, name: string, descriptor: string): SimTarget | undefined
}

export interface SimLimits {
  maxSteps?: number
  maxDepth?: number
  maxArray?: number
}

export interface SimResult {
  ok: boolean
  steps: number
  value?: SimValue
  /** Why the simulation stopped without a value. */
  reason?: string
  /** Set when an opcode outside the supported subset was reached. */
  unsupported?: string
}

const DEFAULT_MAX_STEPS = 20_000
const DEFAULT_MAX_DEPTH = 6
const DEFAULT_MAX_ARRAY = 4096

interface Frame {
  instructions: Instruction[]
  byOffset: Map<number, number>
}

const frameCache = new WeakMap<MethodCode, Frame>()

function frameOf(clazz: ClassCode, method: MethodCode): Frame {
  const cached = frameCache.get(method)
  if (cached !== undefined) return cached
  const code = method.code
  const instructions = code === undefined ? [] : disassemble(code, clazz.pool).instructions
  const byOffset = new Map<number, number>()
  instructions.forEach((instruction, index) => byOffset.set(instruction.offset, index))
  const frame = { instructions, byOffset }
  frameCache.set(method, frame)
  return frame
}

function branchTarget(instruction: Instruction): number | undefined {
  const comment = instruction.comment ?? ''
  if (!comment.startsWith('-> ')) return undefined
  const parsed = Number(comment.slice(3))
  return Number.isFinite(parsed) ? parsed : undefined
}

function localIndex(instruction: Instruction): number {
  const inline = /^(?:[ilfda]load|[ilfda]store)_([0-3])$/.exec(instruction.mnemonic)
  if (inline !== null) return Number(inline[1])
  const parsed = Number(instruction.operands.trim())
  return Number.isInteger(parsed) ? parsed : -1
}

function intValue(value: SimValue | undefined): number | undefined {
  if (value === undefined) return undefined
  if (value.kind === 'int') return value.value
  if (value.kind === 'long') return Number(value.value)
  if (value.kind === 'float' || value.kind === 'double') return Math.trunc(value.value)
  return undefined
}

function numeric(value: SimValue | undefined): number | undefined {
  if (value === undefined) return undefined
  if (value.kind === 'int' || value.kind === 'float' || value.kind === 'double') return value.value
  if (value.kind === 'long') return Number(value.value)
  return undefined
}

function longValue(value: SimValue | undefined): bigint | undefined {
  if (value === undefined) return undefined
  if (value.kind === 'long') return value.value
  if (value.kind === 'int') return BigInt(value.value)
  return undefined
}

/** Applies a JVM int narrowing conversion (`i2b` and friends). */
function narrow(mnemonic: string, value: number): number {
  if (mnemonic === 'i2b') return (value << 24) >> 24
  if (mnemonic === 'i2c') return value & 0xffff
  if (mnemonic === 'i2s') return (value << 16) >> 16
  return value
}

interface InvokeRef {
  owner: string
  name: string
  descriptor: string
}

function invokeRef(instruction: Instruction): InvokeRef | undefined {
  const comment = instruction.comment ?? ''
  const match = /^Method (.+)\.([^.:]+):(.+)$/.exec(comment)
  if (match === null) return undefined
  return { owner: match[1], name: match[2], descriptor: match[3] }
}

function fieldRef(instruction: Instruction): { owner: string; name: string; descriptor: string } | undefined {
  const comment = instruction.comment ?? ''
  const match = /^Field (.+)\.([^.:]+):(.+)$/.exec(comment)
  if (match === null) return undefined
  return { owner: match[1], name: match[2], descriptor: match[3] }
}

class Simulator {
  private readonly stack: SimValue[] = []
  private readonly locals: SimValue[] = []
  private steps = 0
  private readonly maxSteps: number
  private readonly maxArray: number

  constructor(
    private readonly target: SimTarget,
    private readonly lookup: SimLookup,
    private readonly depth: number,
    limits: SimLimits,
  ) {
    this.maxSteps = limits.maxSteps ?? DEFAULT_MAX_STEPS
    this.maxArray = limits.maxArray ?? DEFAULT_MAX_ARRAY
    const { params } = descriptorTypes(target.method.descriptor)
    const staticMethod = (target.method.access & 0x0008) !== 0
    let slot = 0
    if (!staticMethod) {
      this.locals[slot] = { kind: 'ref', value: 'this' }
      slot += 1
    }
    for (const type of params) {
      this.locals[slot] = zeroOf(type)
      slot += 1
    }
  }

  setArgs(args: SimValue[]): void {
    const staticMethod = (this.target.method.access & 0x0008) !== 0
    let slot = staticMethod ? 0 : 1
    for (const arg of args) {
      this.locals[slot] = arg
      slot += 1
    }
  }

  private push(value: SimValue): void {
    this.stack.push(value)
  }

  private pop(): SimValue {
    return this.stack.pop() ?? UNKNOWN
  }

  private peek(depth = 0): SimValue | undefined {
    return this.stack[this.stack.length - 1 - depth]
  }

  run(): SimResult {
    const frame = frameOf(this.target.clazz, this.target.method)
    if (this.target.method.code === undefined) {
      return { ok: false, steps: 0, reason: `${this.target.method.name} has no Code attribute` }
    }
    let pc = 0
    while (pc < frame.instructions.length) {
      if (this.steps >= this.maxSteps) return { ok: false, steps: this.steps, reason: `step budget of ${this.maxSteps} exhausted` }
      this.steps += 1
      const instruction = frame.instructions[pc]
      const outcome = this.step(instruction, frame, pc)
      if (outcome.done === true) return { ok: true, steps: this.steps, value: outcome.value }
      if (outcome.failed !== undefined) return { ok: false, steps: this.steps, reason: outcome.failed, unsupported: outcome.unsupported }
      pc = outcome.next ?? pc + 1
    }
    return { ok: false, steps: this.steps, reason: 'ran past the end of the method without returning' }
  }

  private step(
    instruction: Instruction,
    frame: Frame,
    pc: number,
  ): { done?: true; value?: SimValue; failed?: string; unsupported?: string; next?: number } {
    const mnemonic = instruction.mnemonic
    const branchTo = (target: number): number => frame.byOffset.get(target) ?? frame.instructions.length

    if (mnemonic === 'nop') return {}
    if (mnemonic === 'aconst_null') {
      this.push({ kind: 'null' })
      return {}
    }
    if (mnemonic.startsWith('iconst_')) {
      const tail = mnemonic.slice('iconst_'.length)
      this.push({ kind: 'int', value: tail === 'm1' ? -1 : Number(tail) })
      return {}
    }
    if (mnemonic.startsWith('lconst_')) {
      this.push({ kind: 'long', value: BigInt(mnemonic.slice('lconst_'.length)) })
      return {}
    }
    if (mnemonic.startsWith('fconst_')) {
      this.push({ kind: 'float', value: Number(mnemonic.slice('fconst_'.length)) })
      return {}
    }
    if (mnemonic.startsWith('dconst_')) {
      this.push({ kind: 'double', value: Number(mnemonic.slice('dconst_'.length)) })
      return {}
    }
    if (mnemonic === 'bipush' || mnemonic === 'sipush') {
      this.push({ kind: 'int', value: Number(instruction.operands) })
      return {}
    }
    if (mnemonic === 'ldc' || mnemonic === 'ldc_w' || mnemonic === 'ldc2_w') {
      this.push(this.constantOf(instruction))
      return {}
    }
    if (/^[ilfda]load(_[0-3])?$/.test(mnemonic)) {
      const index = localIndex(instruction)
      this.push(this.locals[index] ?? UNKNOWN)
      return {}
    }
    if (/^[ilfda]store(_[0-3])?$/.test(mnemonic)) {
      const index = localIndex(instruction)
      if (index >= 0) this.locals[index] = this.pop()
      else this.pop()
      return {}
    }
    if (mnemonic === 'iinc') {
      const match = /^(-?\d+)\s*,\s*(-?\d+)$/.exec(instruction.operands.trim())
      if (match === null) return { failed: `cannot read iinc operands "${instruction.operands}"` }
      const index = Number(match[1])
      const current = this.locals[index]
      if (current?.kind === 'int') this.locals[index] = { kind: 'int', value: current.value + Number(match[2]) }
      else this.locals[index] = UNKNOWN
      return {}
    }
    if (mnemonic === 'pop' || mnemonic === 'pop2') {
      this.pop()
      return {}
    }
    if (mnemonic === 'dup' || mnemonic === 'dup2') {
      this.push(this.peek() ?? UNKNOWN)
      return {}
    }
    if (mnemonic === 'dup_x1' || mnemonic === 'dup_x2') {
      const top = this.pop()
      const under = this.pop()
      this.push(top)
      this.push(under)
      this.push(top)
      return {}
    }
    if (mnemonic === 'swap') {
      const first = this.pop()
      const second = this.pop()
      this.push(first)
      this.push(second)
      return {}
    }
    if (mnemonic === 'newarray' || mnemonic === 'anewarray') {
      const length = intValue(this.pop())
      const type = mnemonic === 'newarray' ? arrayTypeOf(instruction.operands.trim()) : `[L${instruction.comment?.replace(/^class /, '') ?? 'java.lang.Object'};`
      if (length === undefined || length < 0 || length > this.maxArray) {
        this.push(unknownValue('array length is not a small constant'))
        return {}
      }
      this.push(mnemonic === 'newarray' ? { kind: 'ints', value: new Array(length).fill(0), type } : { kind: 'refs', value: new Array(length).fill({ kind: 'null' } as SimValue), type })
      return {}
    }
    if (mnemonic === 'arraylength') {
      const array = this.pop()
      if (array.kind === 'ints' || array.kind === 'refs') this.push({ kind: 'int', value: array.value.length })
      else this.push(UNKNOWN)
      return {}
    }
    if (/^[ilfdbca]aload$/.test(mnemonic)) {
      const index = intValue(this.pop())
      const array = this.pop()
      if (array.kind === 'refs' && index !== undefined) this.push(array.value[index] ?? UNKNOWN)
      else if (array.kind === 'ints' && index !== undefined) this.push({ kind: 'int', value: array.value[index] ?? 0 })
      else this.push(UNKNOWN)
      return {}
    }
    if (/^[ilfdbca]astore$/.test(mnemonic)) {
      const value = this.pop()
      const index = intValue(this.pop())
      const array = this.pop()
      if (array.kind === 'refs' && index !== undefined && index >= 0 && index < array.value.length) array.value[index] = value
      else if (array.kind === 'ints' && index !== undefined && index >= 0 && index < array.value.length && value.kind !== 'unknown') {
        const numericValue = intValue(value)
        if (numericValue !== undefined) array.value[index] = numericValue
      }
      return {}
    }
    if (mnemonic === 'i2b' || mnemonic === 'i2c' || mnemonic === 'i2s') {
      const value = intValue(this.pop())
      this.push(value === undefined ? UNKNOWN : { kind: 'int', value: narrow(mnemonic, value) })
      return {}
    }
    if (mnemonic === 'i2l') {
      const value = intValue(this.pop())
      this.push(value === undefined ? UNKNOWN : { kind: 'long', value: BigInt(Math.trunc(value)) })
      return {}
    }
    if (mnemonic === 'l2i') {
      const value = longValue(this.pop())
      this.push(value === undefined ? UNKNOWN : { kind: 'int', value: Number(BigInt.asIntN(32, value)) })
      return {}
    }
    if (mnemonic === 'i2f' || mnemonic === 'i2d' || mnemonic === 'l2f' || mnemonic === 'l2d' || mnemonic === 'f2i' || mnemonic === 'd2i') {
      const value = numeric(this.pop())
      if (value === undefined) {
        this.push(UNKNOWN)
      } else if (mnemonic.endsWith('f')) {
        this.push({ kind: 'float', value })
      } else if (mnemonic.endsWith('d')) {
        this.push({ kind: 'double', value })
      } else {
        this.push({ kind: 'int', value: Math.trunc(value) })
      }
      return {}
    }
    if (mnemonic === 'lcmp' || mnemonic === 'fcmpl' || mnemonic === 'fcmpg' || mnemonic === 'dcmpl' || mnemonic === 'dcmpg') {
      const right = numeric(this.pop())
      const left = numeric(this.pop())
      if (left === undefined || right === undefined) this.push(UNKNOWN)
      else this.push({ kind: 'int', value: left < right ? -1 : left > right ? 1 : 0 })
      return {}
    }
    if (INT_ARITHMETIC.has(mnemonic)) {
      const right = intValue(this.pop())
      const left = intValue(this.pop())
      this.push(left === undefined || right === undefined ? UNKNOWN : { kind: 'int', value: applyIntArithmetic(mnemonic, left, right) })
      return {}
    }
    if (mnemonic === 'ineg') {
      const value = intValue(this.pop())
      this.push(value === undefined ? UNKNOWN : { kind: 'int', value: -value })
      return {}
    }
    if (LONG_ARITHMETIC.has(mnemonic)) {
      const right = longValue(this.pop())
      const left = longValue(this.pop())
      if (left === undefined || right === undefined) {
        this.push(UNKNOWN)
        return {}
      }
      const result = mnemonic === 'ladd' ? left + right
        : mnemonic === 'lsub' ? left - right
          : mnemonic === 'lmul' ? left * right
            : mnemonic === 'land' ? left & right
              : mnemonic === 'lor' ? left | right
                : left ^ right
      this.push({ kind: 'long', value: BigInt.asIntN(64, result) })
      return {}
    }
    if (mnemonic === 'goto' || mnemonic === 'goto_w') {
      const target = branchTarget(instruction)
      return target === undefined ? { failed: 'goto without a target' } : { next: branchTo(target) }
    }
    if (CONDITIONAL_UNARY.has(mnemonic)) {
      const value = intValue(this.pop())
      const target = branchTarget(instruction)
      if (target === undefined) return { failed: `${mnemonic} without a target` }
      if (value === undefined) return { failed: `${mnemonic} needs a known operand` }
      const taken = evaluateUnary(mnemonic, value)
      return { next: taken ? branchTo(target) : pc + 1 }
    }
    if (CONDITIONAL_BINARY.has(mnemonic)) {
      const right = intValue(this.pop())
      const left = intValue(this.pop())
      const target = branchTarget(instruction)
      if (target === undefined) return { failed: `${mnemonic} without a target` }
      if (left === undefined || right === undefined) return { failed: `${mnemonic} needs known operands` }
      return { next: evaluateBinary(mnemonic, left, right) ? branchTo(target) : pc + 1 }
    }
    if (mnemonic === 'ifnull' || mnemonic === 'ifnonnull') {
      const value = this.pop()
      const target = branchTarget(instruction)
      if (target === undefined) return { failed: `${mnemonic} without a target` }
      const isNull = value.kind === 'null'
      return { next: (mnemonic === 'ifnull') === isNull ? branchTo(target) : pc + 1 }
    }
    if (mnemonic === 'tableswitch' || mnemonic === 'lookupswitch') {
      const key = intValue(this.pop())
      const target = branchTarget(instruction)
      if (target === undefined) return { failed: `${mnemonic} without a default target` }
      if (key === undefined) return { failed: `${mnemonic} needs a known selector` }
      for (const pair of instruction.operands.split(',')) {
        const [caseText, targetText] = pair.split(':').map((part) => part.trim())
        if (Number(caseText) === key) return { next: branchTo(Number(targetText)) }
      }
      return { next: branchTo(target) }
    }
    if (mnemonic === 'getstatic' || mnemonic === 'getfield' || mnemonic === 'putstatic' || mnemonic === 'putfield') {
      // Fields are not modelled; the value is unknown but the shape is preserved.
      if (mnemonic === 'putfield') this.pop()
      if (mnemonic === 'putstatic' || mnemonic === 'putfield') this.pop()
      if (mnemonic === 'getstatic' || mnemonic === 'getfield') {
        if (mnemonic === 'getfield') this.pop()
        this.push(unknownValue(`field ${fieldRef(instruction)?.name ?? '?'}`))
      }
      return {}
    }
    if (mnemonic === 'new') {
      this.push({ kind: 'ref', value: instruction.comment?.replace(/^class /, '') ?? 'object' })
      return {}
    }
    if (mnemonic === 'checkcast' || mnemonic === 'instanceof') {
      const value = this.pop()
      this.push(mnemonic === 'instanceof' ? UNKNOWN : value)
      return {}
    }
    if (mnemonic.startsWith('invoke')) {
      return this.invoke(instruction)
    }
    if (mnemonic === 'ireturn' || mnemonic === 'lreturn' || mnemonic === 'freturn' || mnemonic === 'dreturn' || mnemonic === 'areturn') {
      return { done: true, value: this.pop() }
    }
    if (mnemonic === 'return') {
      return { done: true, value: { kind: 'unknown', detail: 'void' } }
    }
    if (mnemonic === 'athrow' || mnemonic === 'monitorenter' || mnemonic === 'monitorexit') {
      return { failed: `${mnemonic} is outside the supported subset`, unsupported: mnemonic }
    }
    return { failed: `${mnemonic} is outside the supported subset`, unsupported: mnemonic }
  }

  private constantOf(instruction: Instruction): SimValue {
    const comment = instruction.comment ?? ''
    if (comment.startsWith('String "')) return { kind: 'string', value: unquote(comment.slice('String '.length)) }
    if (comment.startsWith('Utf8 "')) return { kind: 'string', value: unquote(comment.slice('Utf8 '.length)) }
    if (comment.startsWith('class ')) return { kind: 'ref', value: comment.slice('class '.length) }
    return unknownValue(`ldc ${comment}`)
  }

  private invoke(instruction: Instruction): { done?: true; value?: SimValue; failed?: string; unsupported?: string } {
    const ref = invokeRef(instruction)
    if (ref === undefined) return { failed: `cannot read the invoke target of ${instruction.mnemonic}` }
    const { params, returns } = descriptorTypes(ref.descriptor)
    const args: SimValue[] = []
    for (let index = params.length - 1; index >= 0; index -= 1) {
      const value = this.pop()
      args[index] = value
    }
    let receiver: SimValue | undefined
    if (instruction.mnemonic !== 'invokestatic') receiver = this.pop()

    const library = callLibrary(ref.owner, ref.name, ref.descriptor, receiver, args)
    if (library !== undefined) {
      if (library.kind !== 'void') this.push(library)
      return {}
    }

    const target = this.lookup.find(ref.owner, ref.name, ref.descriptor)
    if (target === undefined) {
      this.push(unknownValue(`call into ${ref.owner}.${ref.name} outside reach`))
      return {}
    }
    if (this.depth + 1 > DEFAULT_MAX_DEPTH) {
      this.push(unknownValue(`depth limit at ${ref.owner}.${ref.name}`))
      return {}
    }
    const nested = new Simulator(target, this.lookup, this.depth + 1, { maxSteps: this.maxSteps - this.steps })
    nested.setArgs(args)
    const outcome = nested.run()
    this.steps += outcome.steps
    if (!outcome.ok) {
      if (outcome.unsupported !== undefined) return { failed: `${outcome.unsupported} inside ${ref.owner}.${ref.name}`, unsupported: outcome.unsupported }
      this.push(unknownValue(`${ref.owner}.${ref.name}: ${outcome.reason ?? 'no result'}`))
      return {}
    }
    const value = outcome.value ?? UNKNOWN
    if (returns !== 'V') this.push(value)
    return {}
  }
}

function unquote(text: string): string {
  const trimmed = text.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  return trimmed
}

function arrayTypeOf(name: string): string {
  const map: Record<string, string> = { boolean: '[Z', char: '[C', float: '[F', double: '[D', byte: '[B', short: '[S', int: '[I', long: '[J' }
  return map[name] ?? `[${name}]`
}

const INT_ARITHMETIC = new Set(['iadd', 'isub', 'imul', 'idiv', 'irem', 'ishl', 'ishr', 'iushr', 'iand', 'ior', 'ixor'])
const LONG_ARITHMETIC = new Set(['ladd', 'lsub', 'lmul', 'land', 'lor', 'lxor'])
const CONDITIONAL_UNARY = new Set(['ifeq', 'ifne', 'iflt', 'ifge', 'ifgt', 'ifle'])
const CONDITIONAL_BINARY = new Set([
  'if_icmpeq', 'if_icmpne', 'if_icmplt', 'if_icmpge', 'if_icmpgt', 'if_icmple', 'if_acmpeq', 'if_acmpne',
])

function applyIntArithmetic(mnemonic: string, left: number, right: number): number {
  switch (mnemonic) {
    case 'iadd': return (left + right) | 0
    case 'isub': return (left - right) | 0
    case 'imul': return Math.imul(left, right)
    case 'idiv': return right === 0 ? 0 : Math.trunc(left / right) | 0
    case 'irem': return right === 0 ? 0 : left % right
    case 'ishl': return left << (right & 0x1f)
    case 'ishr': return left >> (right & 0x1f)
    case 'iushr': return left >>> (right & 0x1f)
    case 'iand': return left & right
    case 'ior': return left | right
    default: return left ^ right
  }
}

function evaluateUnary(mnemonic: string, value: number): boolean {
  if (mnemonic === 'ifeq') return value === 0
  if (mnemonic === 'ifne') return value !== 0
  if (mnemonic === 'iflt') return value < 0
  if (mnemonic === 'ifge') return value >= 0
  if (mnemonic === 'ifgt') return value > 0
  return value <= 0
}

function evaluateBinary(mnemonic: string, left: number, right: number): boolean {
  if (mnemonic === 'if_acmpeq') return left === right
  if (mnemonic === 'if_acmpne') return left !== right
  if (mnemonic === 'if_icmpeq') return left === right
  if (mnemonic === 'if_icmpne') return left !== right
  if (mnemonic === 'if_icmplt') return left < right
  if (mnemonic === 'if_icmpge') return left >= right
  if (mnemonic === 'if_icmpgt') return left > right
  return left <= right
}

/* -------------------------------------------------------------------------- */
/* library shims                                                              */
/* -------------------------------------------------------------------------- */

const VOID = { kind: 'void' } as const

/** A tiny slice of the JDK that string decryptors habitually touch. */
function callLibrary(
  owner: string,
  name: string,
  descriptor: string,
  receiver: SimValue | undefined,
  args: SimValue[],
): SimValue | typeof VOID | undefined {
  const key = `${owner}.${name}:${descriptor}`
  const text = (value: SimValue | undefined): string | undefined => (value === undefined ? undefined : textOf(value))

  if (owner === 'java.lang.String') {
    if (name === '<init>') return VOID
    if (key === 'java.lang.String.length:()I') {
      const value = text(receiver)
      return value === undefined ? UNKNOWN : { kind: 'int', value: value.length }
    }
    if (key === 'java.lang.String.charAt:(I)C') {
      const value = text(receiver)
      const index = intValue(args[0])
      if (value === undefined || index === undefined) return UNKNOWN
      return { kind: 'int', value: value.charCodeAt(index) }
    }
    if (key === 'java.lang.String.toCharArray:()[C') {
      const value = text(receiver)
      return value === undefined ? UNKNOWN : { kind: 'ints', value: [...value].map((char) => char.charCodeAt(0)), type: '[C' }
    }
    if (key === 'java.lang.String.getBytes:()[B' || key === 'java.lang.String.getBytes:(Ljava/lang/String;)[B') {
      const value = text(receiver)
      return value === undefined ? UNKNOWN : { kind: 'ints', value: [...Buffer.from(value, 'utf8')], type: '[B' }
    }
    if (key === 'java.lang.String.substring:(I)Ljava/lang/String;') {
      const value = text(receiver)
      const start = intValue(args[0])
      return value === undefined || start === undefined ? UNKNOWN : { kind: 'string', value: value.slice(start) }
    }
    if (key === 'java.lang.String.substring:(II)Ljava/lang/String;') {
      const value = text(receiver)
      const start = intValue(args[0])
      const end = intValue(args[1])
      return value === undefined || start === undefined || end === undefined ? UNKNOWN : { kind: 'string', value: value.slice(start, end) }
    }
    if (key === 'java.lang.String.toString:()Ljava/lang/String;') {
      const value = text(receiver)
      return value === undefined ? UNKNOWN : { kind: 'string', value }
    }
    if (key === 'java.lang.String.equals:(Ljava/lang/Object;)Z') {
      return UNKNOWN
    }
    if (key === 'java.lang.String.trim:()Ljava/lang/String;') {
      const value = text(receiver)
      return value === undefined ? UNKNOWN : { kind: 'string', value: value.trim() }
    }
  }

  if (owner === 'java.lang.StringBuilder' || owner === 'java.lang.StringBuffer') {
    if (name === '<init>') {
      // The value was already manufactured by `new`; initialising it just clears the text.
      if (receiver !== undefined && receiver.kind === 'ref') receiver.text = ''
      return VOID
    }
    if (name === 'append') {
      // Real StringBuilder mutates, and compiled code discards the return value and keeps
      // reading the local variable — returning a fresh object would lose every append.
      const addition = text(args[0]) ?? (args[0] === undefined ? '' : descriptor.startsWith('(C)') ? String.fromCharCode(intValue(args[0]) ?? 0) : String(scalarOf(args[0]) ?? ''))
      if (receiver !== undefined && receiver.kind === 'ref') {
        receiver.text = (receiver.text ?? '') + addition
        return receiver
      }
      return { kind: 'ref', value: owner, text: addition }
    }
    if (key === `${owner}.toString:()Ljava/lang/String;`) {
      return { kind: 'string', value: receiver?.kind === 'ref' ? receiver.text ?? '' : '' }
    }
  }

  if (owner === 'java.lang.Integer' && key === 'java.lang.Integer.parseInt:(Ljava/lang/String;)I') {
    const value = text(args[0])
    if (value === undefined) return UNKNOWN
    const parsed = Number.parseInt(value, 10)
    return Number.isNaN(parsed) ? UNKNOWN : { kind: 'int', value: parsed }
  }
  if (owner === 'java.lang.Character' && key === 'java.lang.Character.toString:(C)Ljava/lang/String;') {
    const code = intValue(args[0])
    return code === undefined ? UNKNOWN : { kind: 'string', value: String.fromCharCode(code) }
  }
  if (owner === 'java.util.Base64' && name === 'getDecoder') {
    return { kind: 'ref', value: 'base64-decoder' }
  }
  if (owner === 'java.util.Base64$Decoder' && name === 'decode') {
    const value = text(args[0])
    if (value === undefined) return UNKNOWN
    return { kind: 'ints', value: [...Buffer.from(value, 'base64')], type: '[B' }
  }
  if (owner === 'java.lang.Math' && name === 'abs') {
    const value = numeric(args[0])
    return value === undefined ? UNKNOWN : { kind: 'int', value: Math.abs(value) }
  }
  return undefined
}

/* -------------------------------------------------------------------------- */
/* public entry points                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Simulates one method with the given arguments.
 *
 * Callers are expected to have already decided that running foreign code is
 * acceptable here: nothing is loaded, nothing is executed, only the listing is
 * walked.
 */
export function simulateMethod(target: SimTarget, args: SimValue[], lookup: SimLookup, limits: SimLimits = {}, depth = 0): SimResult {
  const simulator = new Simulator(target, lookup, depth, limits)
  simulator.setArgs(args)
  return simulator.run()
}

/** Convenience: simulate a `static String foo(String)` style decryptor with one string argument. */
export function simulateWithText(target: SimTarget, input: string, lookup: SimLookup, limits: SimLimits = {}): SimResult {
  return simulateMethod(target, [{ kind: 'string', value: input }], lookup, limits)
}

/** Convenience: simulate with one byte[] argument, decoded from base64 text. */
export function simulateWithBytes(target: SimTarget, input: string, lookup: SimLookup, limits: SimLimits = {}): SimResult {
  return simulateMethod(target, [{ kind: 'ints', value: [...Buffer.from(input, 'base64')], type: '[B' }], lookup, limits)
}