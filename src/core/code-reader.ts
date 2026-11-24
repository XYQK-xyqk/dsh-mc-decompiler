/**
 * Class reader focused on what the *analysis* modes need: the constant pool
 * (strings, class refs, member refs) and each method's `Code` attribute.
 *
 * `classfile.ts` deliberately stops at signatures and annotations; bytecode
 * listing, hardcoded-string extraction, risk scanning and the reference graph
 * all need the executable bytes, so this reader keeps them. It duplicates the
 * constant-pool walk on purpose: one reader stays small and stable, the other
 * grows with the analyzers.
 */

import { DecompileError } from './errors.js'

/* -------------------------------------------------------------------------- */
/* types                                                                      */
/* -------------------------------------------------------------------------- */

export interface MemberRef {
  owner: string
  name: string
  descriptor: string
  kind: 'field' | 'method' | 'interface'
  /** Constant-pool index, so a disassembler can render the operand. */
  index: number
}

export interface ExceptionHandler {
  startPc: number
  endPc: number
  handlerPc: number
  catchType?: string
}

export interface LineNumber {
  startPc: number
  line: number
}

export interface CodeAttribute {
  maxStack: number
  maxLocals: number
  bytes: Buffer
  exceptionTable: ExceptionHandler[]
  lineNumbers: LineNumber[]
}

export interface MethodCode {
  name: string
  descriptor: string
  access: number
  native: boolean
  abstract: boolean
  /** Absent for native/abstract methods, and for code stripped by a packer. */
  code?: CodeAttribute
}

export interface ResolvedPool {
  /** `utf8[i]` is '' when the slot is not a Utf8 entry. */
  utf8: string[]
  /** `classNames[i]` is '' when the slot is not a Class entry. */
  classNames: string[]
  /** `strings[i]` is '' when the slot is not a String entry. */
  strings: string[]
  refs: Array<MemberRef | undefined>
}

export interface ClassCode {
  internalName: string
  name: string
  superName?: string
  interfaces: string[]
  majorVersion: number
  access: number
  /** Interned string literals (`ldc` of a String constant). */
  strings: string[]
  /** Every class referenced by the pool, in slash form, deduplicated. */
  classRefs: string[]
  memberRefs: MemberRef[]
  methods: MethodCode[]
  sourceFile?: string
  /** Resolved constant pool, so a disassembler can render operands by index. */
  pool: ResolvedPool
}

/* -------------------------------------------------------------------------- */
/* constants                                                                  */
/* -------------------------------------------------------------------------- */

const ACC_STATIC = 0x0008
const ACC_NATIVE = 0x0100
const ACC_ABSTRACT = 0x0400

const T_UTF8 = 1
const T_INTEGER = 3
const T_FLOAT = 4
const T_LONG = 5
const T_DOUBLE = 6
const T_CLASS = 7
const T_STRING = 8
const T_FIELDREF = 9
const T_METHODREF = 10
const T_INTERFACE_METHODREF = 11
const T_NAME_AND_TYPE = 12
const T_METHOD_HANDLE = 15
const T_METHOD_TYPE = 16
const T_DYNAMIC = 17
const T_INVOKE_DYNAMIC = 18
const T_MODULE = 19
const T_PACKAGE = 20

/* -------------------------------------------------------------------------- */
/* reader                                                                     */
/* -------------------------------------------------------------------------- */

class Reader {
  position = 0

  constructor(private readonly buffer: Buffer) {}

  get remaining(): number {
    return this.buffer.length - this.position
  }

  u1(): number {
    this.need(1)
    return this.buffer[this.position++]
  }

  u2(): number {
    this.need(2)
    const value = this.buffer.readUInt16BE(this.position)
    this.position += 2
    return value
  }

  u4(): number {
    this.need(4)
    const value = this.buffer.readUInt32BE(this.position)
    this.position += 4
    return value
  }

  sub(count: number): Buffer {
    this.need(count)
    const slice = this.buffer.subarray(this.position, this.position + count)
    this.position += count
    return slice
  }

  skip(count: number): void {
    this.need(count)
    this.position += count
  }

  private need(count: number): void {
    if (this.position + count > this.buffer.length) {
      throw new DecompileError('E_CLASSFILE_INVALID', `Class file ended early at byte ${this.position} (needed ${count} more).`)
    }
  }
}

interface Pool {
  utf8: Array<string | undefined>
  classNames: Array<string | undefined>
  refs: Array<MemberRef | undefined>
  strings: Array<string | undefined>
  nameAndType: Array<{ name: string; descriptor: string } | undefined>
}

function readPool(reader: Reader): Pool {
  const count = reader.u2()
  // `new Array(n)` creates holes, and `Array.prototype.map` skips holes, so the
  // resolved pool below would be sparse: `pool.utf8[i]` returns undefined for
  // any non-Utf8 slot, `!== ''` guards pass, and rendering an `ldc` of an
  // Integer or InvokeDynamic entry crashed on `.replace` of undefined. Filling
  // with an explicit undefined keeps every slot present, so the maps run over
  // the whole pool and produce the documented '' for "not this kind".
  const pool: Pool = {
    utf8: new Array<string | undefined>(count).fill(undefined),
    classNames: new Array<string | undefined>(count).fill(undefined),
    refs: new Array<MemberRef | undefined>(count).fill(undefined),
    strings: new Array<string | undefined>(count).fill(undefined),
    nameAndType: new Array<{ name: string; descriptor: string } | undefined>(count).fill(undefined),
  }

  for (let index = 1; index < count; index += 1) {
    const tag = reader.u1()
    switch (tag) {
      case T_UTF8:
        pool.utf8[index] = reader.sub(reader.u2()).toString('utf8')
        break
      case T_INTEGER:
      case T_FLOAT:
        reader.skip(4)
        break
      case T_LONG:
      case T_DOUBLE:
        reader.skip(8)
        index += 1 // longs and doubles take two slots
        break
      case T_CLASS:
        pool.classNames[index] = reader.u2().toString()
        break
      case T_STRING:
        pool.strings[index] = reader.u2().toString()
        break
      case T_FIELDREF:
      case T_METHODREF:
      case T_INTERFACE_METHODREF:
        pool.refs[index] = {
          owner: '',
          name: '',
          descriptor: '',
          kind: tag === T_FIELDREF ? 'field' : tag === T_INTERFACE_METHODREF ? 'interface' : 'method',
          index,
        }
        ;(pool.refs[index] as MemberRef & { classIndex: number; ntIndex: number }).classIndex = reader.u2()
        ;(pool.refs[index] as MemberRef & { classIndex: number; ntIndex: number }).ntIndex = reader.u2()
        break
      case T_NAME_AND_TYPE:
        pool.nameAndType[index] = { name: reader.u2().toString(), descriptor: reader.u2().toString() }
        break
      case T_METHOD_HANDLE:
        reader.skip(3)
        break
      case T_METHOD_TYPE:
      case T_MODULE:
      case T_PACKAGE:
        reader.skip(2)
        break
      case T_DYNAMIC:
      case T_INVOKE_DYNAMIC:
        reader.skip(4)
        break
      default:
        throw new DecompileError('E_CLASSFILE_INVALID', `Unknown constant-pool tag ${tag} at index ${index}.`)
    }
  }

  // Resolve the indirections once, after the whole pool is available.
  for (let index = 1; index < count; index += 1) {
    const raw = pool.refs[index] as (MemberRef & { classIndex?: number; ntIndex?: number }) | undefined
    if (raw === undefined || raw.classIndex === undefined || raw.ntIndex === undefined) continue
    const ownerIndex = Number(raw.classIndex)
    const ntIndex = Number(raw.ntIndex)
    const ownerName = pool.utf8[Number(pool.classNames[ownerIndex])]
    const nt = pool.nameAndType[ntIndex]
    if (ownerName === undefined || nt === undefined) continue
    raw.owner = ownerName
    raw.name = pool.utf8[Number(nt.name)] ?? ''
    raw.descriptor = pool.utf8[Number(nt.descriptor)] ?? ''
  }

  return pool
}

/* -------------------------------------------------------------------------- */
/* attributes                                                                 */
/* -------------------------------------------------------------------------- */

function parseCodeAttribute(reader: Reader, pool: Pool): CodeAttribute {
  const maxStack = reader.u2()
  const maxLocals = reader.u2()
  const codeLength = reader.u4()
  const bytes = Buffer.from(reader.sub(codeLength))

  const exceptionCount = reader.u2()
  const exceptionTable: ExceptionHandler[] = []
  for (let index = 0; index < exceptionCount; index += 1) {
    const startPc = reader.u2()
    const endPc = reader.u2()
    const handlerPc = reader.u2()
    const catchIndex = reader.u2()
    const catchName = catchIndex === 0 ? undefined : pool.utf8[Number(pool.classNames[catchIndex])]
    exceptionTable.push({ startPc, endPc, handlerPc, catchType: catchName?.replace(/\//g, '.') })
  }

  const lineNumbers: LineNumber[] = []
  const attributeCount = reader.u2()
  for (let index = 0; index < attributeCount; index += 1) {
    const name = pool.utf8[reader.u2()] ?? ''
    const length = reader.u4()
    const end = reader.position + length
    if (name === 'LineNumberTable') {
      const count = reader.u2()
      for (let line = 0; line < count; line += 1) {
        lineNumbers.push({ startPc: reader.u2(), line: reader.u2() })
      }
    }
    if (reader.position < end) reader.skip(end - reader.position)
  }

  return { maxStack, maxLocals, bytes, exceptionTable, lineNumbers }
}

/* -------------------------------------------------------------------------- */
/* public API                                                                 */
/* -------------------------------------------------------------------------- */

export function readClassCode(buffer: Buffer): ClassCode {
  const reader = new Reader(buffer)
  if (buffer.length < 10 || buffer.readUInt32BE(0) !== 0xcafebabe) {
    throw new DecompileError('E_CLASSFILE_INVALID', 'Not a class file (missing CAFEBABE magic).')
  }

  reader.position = 4
  const minorVersion = reader.u2()
  const majorVersion = reader.u2()
  void minorVersion

  const pool = readPool(reader)
  const access = reader.u2()
  const thisClass = pool.utf8[Number(pool.classNames[reader.u2()])] ?? ''
  const superIndex = reader.u2()
  const superName = superIndex === 0 ? undefined : pool.utf8[Number(pool.classNames[superIndex])]

  const interfaceCount = reader.u2()
  const interfaces: string[] = []
  for (let index = 0; index < interfaceCount; index += 1) {
    const name = pool.utf8[Number(pool.classNames[reader.u2()])]
    if (name !== undefined) interfaces.push(name)
  }

  const fieldCount = reader.u2()
  for (let index = 0; index < fieldCount; index += 1) {
    reader.skip(6) // access, name_index, descriptor_index
    skipAttributes(reader)
  }

  const methodCount = reader.u2()
  const methods: MethodCode[] = []
  for (let index = 0; index < methodCount; index += 1) {
    const methodAccess = reader.u2()
    const name = pool.utf8[reader.u2()] ?? ''
    const descriptor = pool.utf8[reader.u2()] ?? ''
    let code: CodeAttribute | undefined
    const attributeCount = reader.u2()
    for (let attribute = 0; attribute < attributeCount; attribute += 1) {
      const attributeName = pool.utf8[reader.u2()] ?? ''
      const length = reader.u4()
      const end = reader.position + length
      if (attributeName === 'Code') code = parseCodeAttribute(reader, pool)
      if (reader.position < end) reader.skip(end - reader.position)
    }
    methods.push({
      name,
      descriptor,
      access: methodAccess,
      native: (methodAccess & ACC_NATIVE) !== 0,
      abstract: (methodAccess & ACC_ABSTRACT) !== 0,
      code,
    })
  }

  let sourceFile: string | undefined
  const classAttributeCount = reader.u2()
  for (let index = 0; index < classAttributeCount; index += 1) {
    const name = pool.utf8[reader.u2()] ?? ''
    const length = reader.u4()
    const end = reader.position + length
    if (name === 'SourceFile') sourceFile = pool.utf8[reader.u2()]
    if (reader.position < end) reader.skip(end - reader.position)
  }

  const strings = new Set<string>()
  for (const value of pool.strings) {
    if (value === undefined) continue
    const text = pool.utf8[Number(value)]
    if (text !== undefined && text.length > 0) strings.add(text)
  }

  const classRefs = new Set<string>()
  for (const value of pool.classNames) {
    if (value === undefined) continue
    const text = pool.utf8[Number(value)]
    if (text !== undefined && text !== thisClass) classRefs.add(text)
  }

  const memberRefs: MemberRef[] = []
  for (const ref of pool.refs) {
    if (ref !== undefined && ref.owner !== '') memberRefs.push(ref)
  }

  const resolved: ResolvedPool = {
    utf8: pool.utf8.map((value) => (value === undefined ? '' : value)),
    classNames: pool.classNames.map((value) => (value === undefined ? '' : pool.utf8[Number(value)] ?? '')),
    strings: pool.strings.map((value) => (value === undefined ? '' : pool.utf8[Number(value)] ?? '')),
    refs: pool.refs,
  }

  return {
    pool: resolved,
    internalName: thisClass,
    name: thisClass.replace(/\//g, '.'),
    superName,
    interfaces,
    majorVersion,
    access,
    strings: [...strings],
    classRefs: [...classRefs],
    memberRefs,
    methods,
    sourceFile,
  }
}

function skipAttributes(reader: Reader): void {
  const count = reader.u2()
  for (let index = 0; index < count; index += 1) {
    reader.skip(2)
    reader.skip(reader.u4())
  }
}

export function isStatic(access: number): boolean {
  return (access & ACC_STATIC) !== 0
}
