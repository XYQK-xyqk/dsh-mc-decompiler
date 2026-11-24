/**
 * Zero-dependency JVM bytecode disassembler.
 *
 * The plugin needs bytecode when a decompiler gives up on a class, and it must
 * work on a machine that only has a JRE (no `javap` helper, no ASM jar on the
 * classpath). Bytecode is a stable, documented format, so the listing below is
 * produced directly from the class bytes — the same instruction text ASM's
 * `TraceClassVisitor` or `javap -c` prints, without either dependency.
 */

import type { ClassCode, CodeAttribute, MemberRef } from './code-reader.js'

/* -------------------------------------------------------------------------- */
/* opcodes                                                                    */
/* -------------------------------------------------------------------------- */

const OPCODES: readonly string[] = [
  'nop', 'aconst_null', 'iconst_m1', 'iconst_0', 'iconst_1', 'iconst_2', 'iconst_3', 'iconst_4',
  'iconst_5', 'lconst_0', 'lconst_1', 'fconst_0', 'fconst_1', 'fconst_2', 'dconst_0', 'dconst_1',
  'bipush', 'sipush', 'ldc', 'ldc_w', 'ldc2_w', 'iload', 'lload', 'fload', 'dload', 'aload',
  'iload_0', 'iload_1', 'iload_2', 'iload_3', 'lload_0', 'lload_1', 'lload_2', 'lload_3',
  'fload_0', 'fload_1', 'fload_2', 'fload_3', 'dload_0', 'dload_1', 'dload_2', 'dload_3',
  'aload_0', 'aload_1', 'aload_2', 'aload_3', 'iaload', 'laload', 'faload', 'daload', 'aaload',
  'baload', 'caload', 'saload', 'istore', 'lstore', 'fstore', 'dstore', 'astore',
  'istore_0', 'istore_1', 'istore_2', 'istore_3', 'lstore_0', 'lstore_1', 'lstore_2', 'lstore_3',
  'fstore_0', 'fstore_1', 'fstore_2', 'fstore_3', 'dstore_0', 'dstore_1', 'dstore_2', 'dstore_3',
  'astore_0', 'astore_1', 'astore_2', 'astore_3', 'iastore', 'lastore', 'fastore', 'dastore',
  'aastore', 'bastore', 'castore', 'sastore', 'pop', 'pop2', 'dup', 'dup_x1', 'dup_x2', 'dup2',
  'dup2_x1', 'dup2_x2', 'swap', 'iadd', 'ladd', 'fadd', 'dadd', 'isub', 'lsub', 'fsub', 'dsub',
  'imul', 'lmul', 'fmul', 'dmul', 'idiv', 'ldiv', 'fdiv', 'ddiv', 'irem', 'lrem', 'frem', 'drem',
  'ineg', 'lneg', 'fneg', 'dneg', 'ishl', 'lshl', 'ishr', 'lshr', 'iushr', 'lushr', 'iand',
  'land', 'ior', 'lor', 'ixor', 'lxor', 'iinc', 'i2l', 'i2f', 'i2d', 'l2i', 'l2f', 'l2d', 'f2i',
  'f2l', 'f2d', 'd2i', 'd2l', 'd2f', 'i2b', 'i2c', 'i2s', 'lcmp', 'fcmpl', 'fcmpg', 'dcmpl',
  'dcmpg', 'ifeq', 'ifne', 'iflt', 'ifge', 'ifgt', 'ifle', 'if_icmpeq', 'if_icmpne', 'if_icmplt',
  'if_icmpge', 'if_icmpgt', 'if_icmple', 'if_acmpeq', 'if_acmpne', 'goto', 'jsr', 'ret',
  'tableswitch', 'lookupswitch', 'ireturn', 'lreturn', 'freturn', 'dreturn', 'areturn', 'return',
  'getstatic', 'putstatic', 'getfield', 'putfield', 'invokevirtual', 'invokespecial', 'invokestatic',
  'invokeinterface', 'invokedynamic', 'new', 'newarray', 'anewarray', 'arraylength', 'athrow',
  'checkcast', 'instanceof', 'monitorenter', 'monitorexit', 'wide', 'multianewarray', 'ifnull',
  'ifnonnull', 'goto_w', 'jsr_w',
]

/* -------------------------------------------------------------------------- */
/* types                                                                      */
/* -------------------------------------------------------------------------- */

export interface Instruction {
  offset: number
  opcode: number
  mnemonic: string
  /** Rendered operand text; empty for stack-only instructions. */
  operands: string
  /** Resolved comment (constant reference, branch label, array type). */
  comment?: string
}

export interface Disassembly {
  method: string
  descriptor: string
  access: string
  maxStack: number
  maxLocals: number
  instructions: Instruction[]
  exceptionTable: Array<{ startPc: number; endPc: number; handlerPc: number; catchType?: string }>
  lineNumbers: Array<{ startPc: number; line: number }>
  warnings: string[]
}

export interface ListingOptions {
  /** Only this method name (overloads share the name). */
  method?: string
  /** Cap on instructions per method; 0 keeps everything. */
  maxInstructions?: number
}

/* -------------------------------------------------------------------------- */
/* helpers                                                                    */
/* -------------------------------------------------------------------------- */

function readS1(bytes: Buffer, at: number): number {
  return bytes.readInt8(at)
}

function readS2(bytes: Buffer, at: number): number {
  return bytes.readInt16BE(at)
}

function readS4(bytes: Buffer, at: number): number {
  return bytes.readInt32BE(at)
}

function accessText(access: number): string {
  const flags: string[] = []
  if (access & 0x0001) flags.push('public')
  else if (access & 0x0002) flags.push('private')
  else if (access & 0x0004) flags.push('protected')
  if (access & 0x0008) flags.push('static')
  if (access & 0x0010) flags.push('final')
  if (access & 0x0020) flags.push('synchronized')
  if (access & 0x0100) flags.push('native')
  if (access & 0x0400) flags.push('abstract')
  if (access & 0x1000) flags.push('synthetic')
  return flags.join(' ')
}

function refComment(ref: MemberRef | undefined): string | undefined {
  if (ref === undefined) return undefined
  const owner = ref.owner.replace(/\//g, '.')
  return `${ref.kind === 'field' ? 'Field' : 'Method'} ${owner}.${ref.name}:${ref.descriptor}`
}

function operandText(opcode: number, bytes: Buffer, at: number, pool: ClassCode['pool']): { operands: string; comment?: string; length: number } {
  // const pool references
  if (opcode === 0x12) {
    const index = bytes[at]
    return { operands: `#${index}`, comment: constantComment(index, pool), length: 2 }
  }
  if (opcode === 0x13 || opcode === 0x14) {
    const index = bytes.readUInt16BE(at)
    return { operands: `#${index}`, comment: constantComment(index, pool), length: 3 }
  }
  if (opcode >= 0xb2 && opcode <= 0xb8) {
    const index = bytes.readUInt16BE(at)
    return { operands: `#${index}`, comment: refComment(pool.refs[index]), length: 3 }
  }
  if (opcode === 0xb9) {
    const index = bytes.readUInt16BE(at)
    const count = bytes[at + 2]
    return { operands: `#${index}, ${count}`, comment: refComment(pool.refs[index]), length: 5 }
  }
  if (opcode === 0xba) {
    const index = bytes.readUInt16BE(at)
    return { operands: `#${index}`, comment: `InvokeDynamic #${index}`, length: 5 }
  }
  if (opcode === 0xbb || opcode === 0xbd || opcode === 0xc0 || opcode === 0xc1) {
    const index = bytes.readUInt16BE(at)
    return { operands: `#${index}`, comment: `class ${pool.classNames[index] ?? ''}`.replace(/\//g, '.'), length: 3 }
  }
  if (opcode === 0x10) return { operands: `${readS1(bytes, at)}`, length: 2 }
  if (opcode === 0x11) return { operands: `${readS2(bytes, at)}`, length: 3 }
  // local variable index
  if ((opcode >= 0x15 && opcode <= 0x19) || (opcode >= 0x36 && opcode <= 0x3a) || opcode === 0xa9) {
    return { operands: `${bytes[at]}`, length: 2 }
  }
  if (opcode === 0x84) {
    return { operands: `${bytes[at]}, ${readS1(bytes, at + 1)}`, length: 3 }
  }
  // branches
  if (opcode >= 0x99 && opcode <= 0xa8) {
    const delta = readS2(bytes, at)
    return { operands: '', comment: `-> ${delta}`, length: 3 }
  }
  if (opcode === 0xc6 || opcode === 0xc7) {
    const delta = readS2(bytes, at)
    return { operands: '', comment: `-> ${delta}`, length: 3 }
  }
  if (opcode === 0xc8 || opcode === 0xc9) {
    const delta = readS4(bytes, at)
    return { operands: '', comment: `-> ${delta}`, length: 5 }
  }
  if (opcode === 0xbc) {
    const types = ['boolean', 'char', 'float', 'double', 'byte', 'short', 'int', 'long']
    return { operands: `${types[bytes[at]] ?? bytes[at]}`, length: 2 }
  }
  if (opcode === 0xc5) {
    const index = bytes.readUInt16BE(at)
    return { operands: `#${index}, ${bytes[at + 2]}`, comment: `class ${pool.classNames[index] ?? ''}`.replace(/\//g, '.'), length: 4 }
  }
  return { operands: '', length: 1 }
}

function constantComment(index: number, pool: ClassCode['pool']): string | undefined {
  // A reference index can point past the pool (or into a slot whose kind is not
  // represented here — Integer, Long, NameAndType, InvokeDynamic). Every slot is
  // read through a presence check so a missing entry renders as `constant #n`
  // instead of the string "undefined".
  if (index < 0 || index >= pool.utf8.length) return `constant #${index}`
  const text = pool.strings[index]
  if (text !== undefined && text !== '') return `String "${text}"`
  const ref = pool.refs[index]
  if (ref !== undefined) return refComment(ref)
  const className = pool.classNames[index]
  if (className !== undefined && className !== '') return `class ${className.replace(/\//g, '.')}`
  const utf8 = pool.utf8[index]
  if (utf8 !== undefined && utf8 !== '') return `Utf8 "${utf8}"`
  return `constant #${index}`
}

/* -------------------------------------------------------------------------- */
/* disassembly                                                                */
/* -------------------------------------------------------------------------- */

export function disassemble(code: CodeAttribute, pool: ClassCode['pool'], maxInstructions = 0): { instructions: Instruction[]; warnings: string[] } {
  const bytes = code.bytes
  const instructions: Instruction[] = []
  const warnings: string[] = []
  let offset = 0

  while (offset < bytes.length) {
    const opcode = bytes[offset]
    const mnemonic = OPCODES[opcode]
    if (mnemonic === undefined) {
      warnings.push(`Unknown opcode 0x${opcode.toString(16)} at byte ${offset}; stopping.`)
      break
    }

    if (opcode === 0xaa || opcode === 0xab) {
      const padded = (offset + 1 + 3) & ~3
      const base = padded - offset
      if (offset + base + 8 > bytes.length) {
        warnings.push(`Truncated ${mnemonic} at byte ${offset}.`)
        break
      }
      const defaultTarget = readS4(bytes, padded)
      if (opcode === 0xaa) {
        const low = readS4(bytes, padded + 4)
        const high = readS4(bytes, padded + 8)
        const count = high - low + 1
        const pairs: string[] = []
        for (let index = 0; index < count && index < 512; index += 1) {
          const target = readS4(bytes, padded + 12 + index * 4)
          pairs.push(`${low + index}: ${defaultTarget + target}`)
        }
        instructions.push({
          offset,
          opcode,
          mnemonic,
          operands: pairs.join(', '),
          comment: `default -> ${defaultTarget + offset}`,
        })
        offset = padded + 12 + count * 4
      } else {
        const pairCount = readS4(bytes, padded + 4)
        const pairs: string[] = []
        for (let index = 0; index < pairCount && index < 512; index += 1) {
          const match = readS4(bytes, padded + 8 + index * 8)
          const target = readS4(bytes, padded + 12 + index * 8)
          pairs.push(`${match}: ${offset + target}`)
        }
        instructions.push({ offset, opcode, mnemonic, operands: pairs.join(', '), comment: `default -> ${offset + defaultTarget}` })
        offset = padded + 8 + pairCount * 8
      }
    } else if (opcode === 0xc4) {
      const inner = bytes[offset + 1]
      const index = bytes.readUInt16BE(offset + 2)
      const innerName = OPCODES[inner] ?? `opcode 0x${inner.toString(16)}`
      if (inner === 0x84) {
        instructions.push({ offset, opcode, mnemonic, operands: `${innerName} ${index}, ${bytes.readInt16BE(offset + 4)}` })
        offset += 6
      } else {
        instructions.push({ offset, opcode, mnemonic, operands: `${innerName} ${index}` })
        offset += 4
      }
    } else {
      const rendered = operandText(opcode, bytes, offset + 1, pool)
      const target = rendered.comment !== undefined && rendered.comment.startsWith('-> ')
        ? offset + Number(rendered.comment.slice(3))
        : undefined
      instructions.push({
        offset,
        opcode,
        mnemonic,
        operands: rendered.operands,
        comment: target !== undefined ? `-> ${target}` : rendered.comment,
      })
      offset += rendered.length
    }

    if (maxInstructions > 0 && instructions.length >= maxInstructions) {
      warnings.push(`Stopped after ${maxInstructions} instruction(s); method continues.`)
      break
    }
  }

  return { instructions, warnings }
}

export function describeMethodAccess(access: number): string {
  return accessText(access)
}

export function formatListing(classCode: ClassCode, options: ListingOptions = {}): { text: string; disassemblies: Disassembly[]; warnings: string[] } {
  const lines: string[] = []
  const disassemblies: Disassembly[] = []
  const allWarnings: string[] = []
  const maxInstructions = options.maxInstructions ?? 0

  lines.push(`// class ${classCode.name}  (major ${classCode.majorVersion})`)
  if (classCode.superName !== undefined) lines.push(`// extends ${classCode.superName.replace(/\//g, '.')}`)
  if (classCode.interfaces.length > 0) lines.push(`// implements ${classCode.interfaces.map((name) => name.replace(/\//g, '.')).join(', ')}`)
  lines.push('')

  for (const method of classCode.methods) {
    if (options.method !== undefined && method.name !== options.method) continue
    if (method.code === undefined) {
      lines.push(`  ${accessText(method.access)} ${method.name}${method.descriptor}  // no Code attribute (native/abstract/stripped)`)
      lines.push('')
      continue
    }

    const { instructions, warnings } = disassemble(method.code, classCode.pool, maxInstructions)
    allWarnings.push(...warnings.map((warning) => `${method.name}: ${warning}`))
    disassemblies.push({
      method: method.name,
      descriptor: method.descriptor,
      access: accessText(method.access),
      maxStack: method.code.maxStack,
      maxLocals: method.code.maxLocals,
      instructions,
      exceptionTable: method.code.exceptionTable,
      lineNumbers: method.code.lineNumbers,
      warnings,
    })

    lines.push(`  ${accessText(method.access)} ${method.name}${method.descriptor}  // maxStack=${method.code.maxStack} maxLocals=${method.code.maxLocals}`)
    const linesByPc = new Map<number, number>()
    for (const entry of method.code.lineNumbers) if (!linesByPc.has(entry.startPc)) linesByPc.set(entry.startPc, entry.line)

    for (const instruction of instructions) {
      const lineNumber = linesByPc.get(instruction.offset)
      const lineSuffix = lineNumber === undefined ? '' : `   // line ${lineNumber}`
      const comment = instruction.comment === undefined ? '' : `  // ${instruction.comment}`
      const operands = instruction.operands === '' ? '' : ` ${instruction.operands}`
      lines.push(`     ${String(instruction.offset).padStart(5)}: ${instruction.mnemonic}${operands}${comment}${lineSuffix}`)
    }
    for (const handler of method.code.exceptionTable) {
      lines.push(`      exception ${handler.startPc}..${handler.endPc} -> ${handler.handlerPc}${handler.catchType === undefined ? ' (any)' : ` (${handler.catchType})`}`)
    }
    lines.push('')
  }

  if (disassemblies.length === 0) lines.push('  // no method matched the filter')

  return { text: lines.join('\n'), disassemblies, warnings: allWarnings }
}

export function describeListing(classCode: ClassCode, printedMethods: number, instructionCount: number): string {
  return `${classCode.methods.length} method(s), ${printedMethods} with code, ${instructionCount} instruction(s)`
}
