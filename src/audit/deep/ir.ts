/**
 * Instruction-level helpers shared by the v0.12 deep static-analysis modes.
 *
 * Every mode in `src/audit/deep/` reads the same two things: the disassembled
 * instruction list of a method, and the stack effect of each instruction. Those
 * are kept here once so `taint`, `reachability`, `flatten`, `rules-dsl` and
 * `encrypted-constants` agree on what a branch target is and what an
 * instruction does to the operand stack.
 *
 * The stack-effect table is deliberately partial. When an opcode is absent the
 * caller is told so (`effectOf` returns `undefined`) and treats the point as a
 * gap instead of guessing — an invented stack depth produces confident nonsense,
 * and a report that says "I lost the stack at offset 74" is more useful than one
 * that lies.
 */

import { disassemble } from '../../core/bytecode.js'
import type { ClassCode, MemberRef, MethodCode } from '../../core/code-reader.js'

/* -------------------------------------------------------------------------- */
/* types                                                                      */
/* -------------------------------------------------------------------------- */

export interface Op {
  offset: number
  mnemonic: string
  operands: string
  /** Resolved reference comment (`-> 74`, `String "abc"`, `class x.Y`). */
  comment: string
}

export interface MethodOps {
  method: MethodCode
  ops: Op[]
  /** Disassembler warnings (unknown opcode, truncation). */
  warnings: string[]
  /** Instructions whose stack effect this module does not model. */
  gaps: number
}

export interface Effect {
  pop: number
  push: number
}

/* -------------------------------------------------------------------------- */
/* disassembly ⇒ Op[]                                                         */
/* -------------------------------------------------------------------------- */

export function opsOf(classCode: ClassCode, method: MethodCode): MethodOps {
  if (method.code === undefined) return { method, ops: [], warnings: [], gaps: 0 }
  const { instructions, warnings } = disassemble(method.code, classCode.pool)
  const ops: Op[] = instructions.map((instruction) => ({
    offset: instruction.offset,
    mnemonic: instruction.mnemonic,
    operands: instruction.operands,
    comment: instruction.comment ?? '',
  }))
  return { method, ops, warnings, gaps: 0 }
}

/* -------------------------------------------------------------------------- */
/* branches                                                                   */
/* -------------------------------------------------------------------------- */

const CONDITIONAL = new Set([
  'ifeq', 'ifne', 'iflt', 'ifge', 'ifgt', 'ifle',
  'if_icmpeq', 'if_icmpne', 'if_icmplt', 'if_icmpge', 'if_icmpgt', 'if_icmple',
  'if_acmpeq', 'if_acmpne', 'ifnull', 'ifnonnull',
])

export function isConditional(mnemonic: string): boolean {
  return CONDITIONAL.has(mnemonic)
}

export function isGoto(mnemonic: string): boolean {
  return mnemonic === 'goto' || mnemonic === 'goto_w'
}

export function isSwitch(mnemonic: string): boolean {
  return mnemonic === 'tableswitch' || mnemonic === 'lookupswitch'
}

export function isTerminal(mnemonic: string): boolean {
  return isReturn(mnemonic) || mnemonic === 'athrow' || mnemonic === 'ret' || isGoto(mnemonic) || isSwitch(mnemonic)
}

export function isReturn(mnemonic: string): boolean {
  return mnemonic === 'return' || mnemonic === 'ireturn' || mnemonic === 'lreturn'
    || mnemonic === 'freturn' || mnemonic === 'dreturn' || mnemonic === 'areturn'
}

function targetFromComment(comment: string): number | undefined {
  if (!comment.startsWith('-> ')) return undefined
  const value = Number(comment.slice(3))
  return Number.isFinite(value) ? value : undefined
}

export interface Successors {
  targets: number[]
  /** The switch default target, when the instruction is a switch. */
  defaultTarget?: number
  /** Conditional / fall-through edge to the next instruction. */
  fallthrough: boolean
}

/**
 * Edges leaving one instruction. Switch operand text is `key: target, key: target`
 * and the default lives in the comment, which is exactly what the disassembler
 * prints — so reachability never has to re-decode the switch padding.
 */
export function successorsOf(op: Op): Successors {
  if (isSwitch(op.mnemonic)) {
    const targets: number[] = []
    for (const pair of op.operands.split(',')) {
      const colon = pair.lastIndexOf(':')
      if (colon === -1) continue
      const value = Number(pair.slice(colon + 1).trim())
      if (Number.isFinite(value)) targets.push(value)
    }
    const defaultTarget = targetFromComment(op.comment)
    if (defaultTarget !== undefined) targets.push(defaultTarget)
    return { targets, defaultTarget, fallthrough: false }
  }
  const target = targetFromComment(op.comment)
  if (target === undefined) return { targets: [], fallthrough: !isTerminal(op.mnemonic) }
  if (isGoto(op.mnemonic)) return { targets: [target], fallthrough: false }
  if (isConditional(op.mnemonic)) return { targets: [target], fallthrough: true }
  return { targets: [target], fallthrough: !isTerminal(op.mnemonic) }
}

/* -------------------------------------------------------------------------- */
/* stack effects                                                              */
/* -------------------------------------------------------------------------- */

const CONSTANT_EFFECTS: Record<string, Effect> = {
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
  getstatic: { pop: 0, push: 1 },
  putstatic: { pop: 1, push: 0 },
  getfield: { pop: 1, push: 1 },
  putfield: { pop: 2, push: 0 },
  new: { pop: 0, push: 1 },
  newarray: { pop: 1, push: 1 },
  anewarray: { pop: 1, push: 1 },
  multianewarray: { pop: 0, push: 1 },
  arraylength: { pop: 1, push: 1 },
  checkcast: { pop: 1, push: 1 },
  instanceof: { pop: 1, push: 1 },
  pop: { pop: 1, push: 0 },
  pop2: { pop: 2, push: 0 },
  dup: { pop: 1, push: 2 },
  dup_x1: { pop: 2, push: 3 },
  dup_x2: { pop: 3, push: 4 },
  dup2: { pop: 2, push: 4 },
  dup2_x1: { pop: 3, push: 5 },
  dup2_x2: { pop: 4, push: 6 },
  swap: { pop: 2, push: 2 },
  iadd: { pop: 2, push: 1 },
  ladd: { pop: 2, push: 1 },
  fadd: { pop: 2, push: 1 },
  dadd: { pop: 2, push: 1 },
  isub: { pop: 2, push: 1 },
  lsub: { pop: 2, push: 1 },
  fsub: { pop: 2, push: 1 },
  dsub: { pop: 2, push: 1 },
  imul: { pop: 2, push: 1 },
  lmul: { pop: 2, push: 1 },
  fmul: { pop: 2, push: 1 },
  dmul: { pop: 2, push: 1 },
  idiv: { pop: 2, push: 1 },
  ldiv: { pop: 2, push: 1 },
  fdiv: { pop: 2, push: 1 },
  ddiv: { pop: 2, push: 1 },
  irem: { pop: 2, push: 1 },
  lrem: { pop: 2, push: 1 },
  frem: { pop: 2, push: 1 },
  drem: { pop: 2, push: 1 },
  ineg: { pop: 1, push: 1 },
  lneg: { pop: 1, push: 1 },
  fneg: { pop: 1, push: 1 },
  dneg: { pop: 1, push: 1 },
  ishl: { pop: 2, push: 1 },
  lshl: { pop: 2, push: 1 },
  ishr: { pop: 2, push: 1 },
  lshr: { pop: 2, push: 1 },
  iushr: { pop: 2, push: 1 },
  lushr: { pop: 2, push: 1 },
  iand: { pop: 2, push: 1 },
  land: { pop: 2, push: 1 },
  ior: { pop: 2, push: 1 },
  lor: { pop: 2, push: 1 },
  ixor: { pop: 2, push: 1 },
  lxor: { pop: 2, push: 1 },
  iinc: { pop: 0, push: 0 },
  i2l: { pop: 1, push: 1 },
  i2f: { pop: 1, push: 1 },
  i2d: { pop: 1, push: 1 },
  l2i: { pop: 1, push: 1 },
  l2f: { pop: 1, push: 1 },
  l2d: { pop: 1, push: 1 },
  f2i: { pop: 1, push: 1 },
  f2l: { pop: 1, push: 1 },
  f2d: { pop: 1, push: 1 },
  d2i: { pop: 1, push: 1 },
  d2l: { pop: 1, push: 1 },
  d2f: { pop: 1, push: 1 },
  i2b: { pop: 1, push: 1 },
  i2c: { pop: 1, push: 1 },
  i2s: { pop: 1, push: 1 },
  lcmp: { pop: 2, push: 1 },
  fcmpl: { pop: 2, push: 1 },
  fcmpg: { pop: 2, push: 1 },
  dcmpl: { pop: 2, push: 1 },
  dcmpg: { pop: 2, push: 1 },
  ifeq: { pop: 1, push: 0 },
  ifne: { pop: 1, push: 0 },
  iflt: { pop: 1, push: 0 },
  ifge: { pop: 1, push: 0 },
  ifgt: { pop: 1, push: 0 },
  ifle: { pop: 1, push: 0 },
  if_icmpeq: { pop: 2, push: 0 },
  if_icmpne: { pop: 2, push: 0 },
  if_icmplt: { pop: 2, push: 0 },
  if_icmpge: { pop: 2, push: 0 },
  if_icmpgt: { pop: 2, push: 0 },
  if_icmple: { pop: 2, push: 0 },
  if_acmpeq: { pop: 2, push: 0 },
  if_acmpne: { pop: 2, push: 0 },
  ifnull: { pop: 1, push: 0 },
  ifnonnull: { pop: 1, push: 0 },
  goto: { pop: 0, push: 0 },
  goto_w: { pop: 0, push: 0 },
  jsr: { pop: 0, push: 1 },
  jsr_w: { pop: 0, push: 1 },
  ret: { pop: 0, push: 0 },
  tableswitch: { pop: 1, push: 0 },
  lookupswitch: { pop: 1, push: 0 },
  ireturn: { pop: 1, push: 0 },
  lreturn: { pop: 1, push: 0 },
  freturn: { pop: 1, push: 0 },
  dreturn: { pop: 1, push: 0 },
  areturn: { pop: 1, push: 0 },
  return: { pop: 0, push: 0 },
  athrow: { pop: 1, push: 0 },
  monitorenter: { pop: 1, push: 0 },
  monitorexit: { pop: 1, push: 0 },
  iastore: { pop: 3, push: 0 },
  lastore: { pop: 4, push: 0 },
  fastore: { pop: 3, push: 0 },
  dastore: { pop: 4, push: 0 },
  aastore: { pop: 3, push: 0 },
  bastore: { pop: 3, push: 0 },
  castore: { pop: 3, push: 0 },
  sastore: { pop: 3, push: 0 },
  iaload: { pop: 2, push: 1 },
  laload: { pop: 2, push: 1 },
  faload: { pop: 2, push: 1 },
  daload: { pop: 2, push: 1 },
  aaload: { pop: 2, push: 1 },
  baload: { pop: 2, push: 1 },
  caload: { pop: 2, push: 1 },
  saload: { pop: 2, push: 1 },
}


export interface LocalAccess {
  kind: 'load' | 'store'
  index: number
}

/** `aload_2` / `istore 7` → which local slot the instruction touches. */
export function localAccessOf(op: Op): LocalAccess | undefined {
  const mnemonic = op.mnemonic
  const suffixed = /^(iload|lload|fload|dload|aload|istore|lstore|fstore|dstore|astore)(?:_([0-3]))?$/.exec(mnemonic)
  if (suffixed === null) return undefined
  const kind = suffixed[1].includes('load') ? 'load' : 'store'
  if (suffixed[2] !== undefined) return { kind, index: Number(suffixed[2]) }
  const index = Number(op.operands.trim())
  return Number.isFinite(index) ? { kind, index } : undefined
}

export function isLocalLoad(mnemonic: string): boolean {
  return /^(iload|lload|fload|dload|aload)(?:_[0-3])?$/.test(mnemonic)
}

export function isLocalStore(mnemonic: string): boolean {
  return /^(istore|lstore|fstore|dstore|astore)(?:_[0-3])?$/.test(mnemonic)
}

export function isInvoke(mnemonic: string): boolean {
  return mnemonic.startsWith('invoke')
}

/** Pop/push for one instruction, or `undefined` when it is not modelled. */
export function effectOf(op: Op, ref?: MemberRef): Effect | undefined {
  if (isInvoke(op.mnemonic)) {
    if (ref === undefined) return undefined
    const params = countParams(ref.descriptor)
    const receiver = op.mnemonic === 'invokestatic' ? 0 : 1
    const returns = countReturns(ref.descriptor)
    return { pop: params + receiver, push: returns }
  }
  const direct = CONSTANT_EFFECTS[op.mnemonic]
  if (direct !== undefined) return direct
  if (isLocalLoad(op.mnemonic)) return { pop: 0, push: 1 }
  if (isLocalStore(op.mnemonic)) return { pop: 1, push: 0 }
  return undefined
}

export function countParams(descriptor: string): number {
  const close = descriptor.indexOf(')')
  if (!descriptor.startsWith('(') || close === -1) return 0
  const body = descriptor.slice(1, close)
  let count = 0
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]
    if (char === '[') continue
    if (char === 'L') {
      const end = body.indexOf(';', index)
      if (end === -1) break
      index = end
      count += 1
      continue
    }
    if (char !== undefined) count += 1
  }
  return count
}

export function countReturns(descriptor: string): number {
  const close = descriptor.indexOf(')')
  if (close === -1) return 0
  return descriptor.slice(close + 1).trim() === 'V' ? 0 : 1
}

/* -------------------------------------------------------------------------- */
/* constant pool access                                                       */
/* -------------------------------------------------------------------------- */

/** `invoke*` / `getfield` / `new` operand `#12` → the referenced member. */
export function memberRefOf(classCode: ClassCode, op: Op): MemberRef | undefined {
  const match = /^#(\d+)/.exec(op.operands)
  if (match === null) return undefined
  return classCode.pool.refs[Number(match[1])]
}

/** `ldc #7` where entry 7 is a `String` → the literal text. */
export function stringConstOf(classCode: ClassCode, op: Op): string | undefined {
  if (op.mnemonic !== 'ldc' && op.mnemonic !== 'ldc_w' && op.mnemonic !== 'ldc2_w') return undefined
  const match = /^#(\d+)/.exec(op.operands)
  if (match === null) return undefined
  const text = classCode.pool.strings[Number(match[1])]
  return text === undefined || text === '' ? undefined : text
}

/** `new #3` / `anewarray #3` → internal class name. */
export function classConstOf(classCode: ClassCode, op: Op): string | undefined {
  const match = /^#(\d+)/.exec(op.operands)
  if (match === null) return undefined
  const name = classCode.pool.classNames[Number(match[1])]
  return name === undefined || name === '' ? undefined : name
}

/** Small integers reachable without touching the pool. */
export function intConstOf(op: Op): number | undefined {
  if (op.mnemonic.startsWith('iconst_')) {
    const text = op.mnemonic.slice('iconst_'.length)
    if (text === 'm1') return -1
    const value = Number(text)
    return Number.isFinite(value) ? value : undefined
  }
  if (op.mnemonic === 'bipush' || op.mnemonic === 'sipush') {
    const value = Number(op.operands.trim())
    return Number.isFinite(value) ? value : undefined
  }
  return undefined
}

export function fieldKey(owner: string, name: string): string {
  return `${owner.replace(/\//g, '.')}.${name}`
}

export function classDisplay(internalName: string): string {
  return internalName.replace(/\//g, '.')
}

export function clip(value: string, limit = 60): string {
  const single = value.replace(/\s+/g, ' ').trim()
  return single.length <= limit ? single : `${single.slice(0, limit - 3)}...`
}

/* -------------------------------------------------------------------------- */
/* class flags                                                                */
/* -------------------------------------------------------------------------- */

export const ACC_INTERFACE = 0x0200
export const ACC_ABSTRACT = 0x0400
export const ACC_PUBLIC = 0x0001
export const ACC_PROTECTED = 0x0004
export const ACC_STATIC = 0x0008
export const ACC_PRIVATE = 0x0002