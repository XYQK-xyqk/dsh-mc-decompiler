/**
 * Minimal Java class-file reader.
 *
 * Only what this plugin needs: the declared name/super/interfaces, the member
 * tables, `Signature`/`SourceFile`, and the mixin-relevant annotations. The
 * constant pool is parsed in full because everything else indexes into it.
 *
 * No external dependency: the format is stable and the reader is ~300 lines.
 */

import { DecompileError } from './errors.js'

/* -------------------------------------------------------------------------- */
/* types                                                                      */
/* -------------------------------------------------------------------------- */

export interface AnnotationValue {
  /** Annotation element name (`value`, `targets`, `at`, ...). */
  name: string
  /** Rendered scalar/array values; class values keep their slash form. */
  values: string[]
}

export interface AnnotationInfo {
  /** Annotation type in dot form, e.g. `org.spongepowered.asm.mixin.Mixin`. */
  type: string
  values: AnnotationValue[]
}

export interface ClassMember {
  name: string
  descriptor: string
  access: number
  signature?: string
  annotations: AnnotationInfo[]
}

export interface ClassStructure {
  /** Binary name in slash form (`a/b/c`). */
  internalName: string
  /** Binary name in dot form (`a.b.c`). */
  name: string
  access: number
  modifiers: string[]
  superName?: string
  interfaces: string[]
  fields: ClassMember[]
  methods: ClassMember[]
  /**
   * Methods the compiler wrote for the class rather than the author: today that
   * means a record's `equals`, `hashCode` and `toString`, whose bodies are each
   * one `java.lang.runtime.ObjectMethods` call.
   */
  compilerGenerated: string[]
  annotations: AnnotationInfo[]
  sourceFile?: string
  majorVersion: number
  minorVersion: number
}

/* -------------------------------------------------------------------------- */
/* constants                                                                  */
/* -------------------------------------------------------------------------- */

const CONSTANT_Utf8 = 1
const CONSTANT_Integer = 3
const CONSTANT_Float = 4
const CONSTANT_Long = 5
const CONSTANT_Double = 6
const CONSTANT_Class = 7
const CONSTANT_String = 8
const CONSTANT_Fieldref = 9
const CONSTANT_Methodref = 10
const CONSTANT_InterfaceMethodref = 11
const CONSTANT_NameAndType = 12
const CONSTANT_MethodHandle = 15
const CONSTANT_MethodType = 16
const CONSTANT_Dynamic = 17
const CONSTANT_InvokeDynamic = 18
const CONSTANT_Module = 19
const CONSTANT_Package = 20

const ACC_PUBLIC = 0x0001
const ACC_PRIVATE = 0x0002
const ACC_PROTECTED = 0x0004
const ACC_STATIC = 0x0008
const ACC_FINAL = 0x0010
// 0x0020 is ACC_SUPER on a class and ACC_SYNCHRONIZED on a method; 0x0040 is
// ACC_BRIDGE on a method and ACC_VOLATILE on a field; 0x0800 (ACC_STRICT) only
// ever appears on methods, so it has no alias above.
const ACC_SYNCHRONIZED = 0x0020
const ACC_VOLATILE = 0x0040
const ACC_TRANSIENT = 0x0080
const ACC_VARARGS = 0x0080
const ACC_NATIVE = 0x0100
const ACC_INTERFACE = 0x0200
const ACC_ABSTRACT = 0x0400
const ACC_SYNTHETIC = 0x1000
const ACC_ANNOTATION = 0x2000
const ACC_ENUM = 0x4000
const ACC_MODULE = 0x8000

/* -------------------------------------------------------------------------- */
/* reader                                                                     */
/* -------------------------------------------------------------------------- */

class Reader {
  private offset = 0

  constructor(private readonly buffer: Buffer) {}

  get position(): number {
    return this.offset
  }

  remaining(): number {
    return this.buffer.length - this.offset
  }

  u1(): number {
    this.need(1)
    return this.buffer[this.offset++]
  }

  u2(): number {
    this.need(2)
    const value = this.buffer.readUInt16BE(this.offset)
    this.offset += 2
    return value
  }

  u4(): number {
    this.need(4)
    const value = this.buffer.readUInt32BE(this.offset)
    this.offset += 4
    return value
  }

  i4(): number {
    this.need(4)
    const value = this.buffer.readInt32BE(this.offset)
    this.offset += 4
    return value
  }

  f4(): number {
    this.need(4)
    const value = this.buffer.readFloatBE(this.offset)
    this.offset += 4
    return value
  }

  i8(): bigint {
    this.need(8)
    const value = this.buffer.readBigInt64BE(this.offset)
    this.offset += 8
    return value
  }

  d8(): number {
    this.need(8)
    const value = this.buffer.readDoubleBE(this.offset)
    this.offset += 8
    return value
  }

  bytes(length: number): Buffer {
    this.need(length)
    const slice = this.buffer.subarray(this.offset, this.offset + length)
    this.offset += length
    return slice
  }

  skip(length: number): void {
    this.need(length)
    this.offset += length
  }

  /**
   * A constant-pool string. Not plain UTF-8: the class file format stores
   * *modified* UTF-8, where `U+0000` is `C0 80` (so no string contains a zero
   * byte) and a character outside the BMP arrives as two three-byte sequences, one
   * per UTF-16 code unit.
   *
   * Decoding it as UTF-8 reads `C0 80` as an overlong encoding and substitutes a
   * replacement character — invisible for names and descriptors, which never hold
   * a NUL, and wrong for exactly the strings that do: `kotlin.Metadata.d1` is
   * bit-packed and produces a NUL group on average once every sixteen characters.
   */
  utf8(length: number): string {
    const bytes = this.bytes(length)
    const units: number[] = []
    let at = 0
    while (at < bytes.length) {
      const byte = bytes[at] as number
      if (byte < 0x80) {
        units.push(byte)
        at += 1
        continue
      }
      if ((byte & 0xe0) === 0xc0 && at + 1 < bytes.length) {
        units.push(((byte & 0x1f) << 6) | ((bytes[at + 1] as number) & 0x3f))
        at += 2
        continue
      }
      if ((byte & 0xf0) === 0xe0 && at + 2 < bytes.length) {
        units.push(
          ((byte & 0x0f) << 12) | (((bytes[at + 1] as number) & 0x3f) << 6) | ((bytes[at + 2] as number) & 0x3f),
        )
        at += 3
        continue
      }
      // A lead byte that starts nothing: keep the length and mark the damage
      // rather than throwing, because a name is still worth reading.
      units.push(0xfffd)
      at += 1
    }
    let text = ''
    for (const unit of units) text += String.fromCharCode(unit)
    return text
  }

  private need(length: number): void {
    if (this.offset + length > this.buffer.length) {
      throw new DecompileError('E_CLASSFILE_INVALID', `Class file is truncated (needed ${length} bytes at offset ${this.offset}).`)
    }
  }
}

interface ConstantPool {
  utf8(index: number): string
  className(index: number): string
  /** Rendered value of a scalar constant (Integer/Float/Long/Double/Utf8). */
  constant(index: number): string
}

function readConstantPool(reader: Reader): {
  pool: ConstantPool
  classNames: (index: number) => string
  /** Bootstrap-method index of an `InvokeDynamic` (or `Dynamic`) entry. */
  bootstrapIndex: (index: number) => number
  /** `owner` (slash form) and `name` of a `MethodHandle`'s target, when it points at a method. */
  handleTarget: (index: number) => { owner: string; name: string } | undefined
} {
  const count = reader.u2()
  const utf8 = new Array<string | undefined>(count)
  const scalars = new Array<string | undefined>(count)
  const classIndex = new Array<number | undefined>(count)
  // The pieces `BootstrapMethods` and `Code.invokedynamic` need: an
  // invokedynamic names a bootstrap entry, and that entry names a method handle,
  // which in turn names a method. Without these three links the reader can only
  // say "there is an invokedynamic here", not "the compiler wrote this method".
  const methodRef = new Array<{ owner: number; nameAndType: number } | undefined>(count)
  const nameAndType = new Array<{ name: number; descriptor: number } | undefined>(count)
  const handle = new Array<{ kind: number; reference: number } | undefined>(count)
  const dynamic = new Array<{ bootstrap: number; nameAndType: number } | undefined>(count)

  for (let index = 1; index < count; index += 1) {
    const tag = reader.u1()
    switch (tag) {
      case CONSTANT_Utf8: {
        const text = reader.utf8(reader.u2())
        utf8[index] = text
        scalars[index] = text
        break
      }
      case CONSTANT_Integer:
        scalars[index] = String(reader.i4())
        break
      case CONSTANT_Float:
        scalars[index] = String(reader.f4())
        break
      case CONSTANT_Long:
        scalars[index] = reader.i8().toString()
        index += 1 // takes two slots
        break
      case CONSTANT_Double:
        scalars[index] = String(reader.d8())
        index += 1 // takes two slots
        break
      case CONSTANT_Class:
        classIndex[index] = reader.u2()
        break
      case CONSTANT_String:
      case CONSTANT_MethodType:
      case CONSTANT_Module:
      case CONSTANT_Package:
        reader.skip(2)
        break
      case CONSTANT_Fieldref:
        reader.skip(4)
        break
      case CONSTANT_Methodref:
      case CONSTANT_InterfaceMethodref: {
        methodRef[index] = { owner: reader.u2(), nameAndType: reader.u2() }
        break
      }
      case CONSTANT_NameAndType: {
        nameAndType[index] = { name: reader.u2(), descriptor: reader.u2() }
        break
      }
      case CONSTANT_Dynamic:
      case CONSTANT_InvokeDynamic: {
        dynamic[index] = { bootstrap: reader.u2(), nameAndType: reader.u2() }
        break
      }
      case CONSTANT_MethodHandle: {
        handle[index] = { kind: reader.u1(), reference: reader.u2() }
        break
      }
      default:
        throw new DecompileError(
          'E_CLASSFILE_INVALID',
          `Unknown constant-pool tag ${tag} at index ${index}.`,
          { hint: 'The file is probably not a Java class file, or uses a newer format.' },
        )
    }
  }

  const resolveUtf8 = (index: number): string => {
    const value = utf8[index]
    if (value === undefined) {
      throw new DecompileError('E_CLASSFILE_INVALID', `Constant pool index ${index} is not a Utf8 entry.`)
    }
    return value
  }

  /**
   * Annotation elements only ever index scalar constants, but which *kind* is
   * decided by the element tag: `I`/`J`/`F`/`D`/`B`/`C`/`S` point at numeric
   * entries, `Z` at an Integer used as a boolean, and `s` at a Utf8. Resolving
   * every one of them as Utf8 used to fail on `@At(index = 2)`-style values.
   */
  const resolveConstant = (index: number): string => {
    const value = scalars[index]
    if (value === undefined) {
      throw new DecompileError('E_CLASSFILE_INVALID', `Constant pool index ${index} is not a scalar constant.`)
    }
    return value
  }

  const resolveClass = (index: number): string => {
    if (index === 0) return ''
    const nameIndex = classIndex[index]
    if (nameIndex === undefined) {
      throw new DecompileError('E_CLASSFILE_INVALID', `Constant pool index ${index} is not a Class entry.`)
    }
    return resolveUtf8(nameIndex)
  }

  return {
    pool: { utf8: resolveUtf8, className: resolveClass, constant: resolveConstant },
    classNames: resolveClass,
    bootstrapIndex: (index: number): number => {
      const entry = dynamic[index]
      if (entry === undefined) {
        throw new DecompileError('E_CLASSFILE_INVALID', `Constant pool index ${index} is not an InvokeDynamic entry.`)
      }
      return entry.bootstrap
    },
    handleTarget: (index: number): { owner: string; name: string } | undefined => {
      const entry = handle[index]
      if (entry === undefined) return undefined
      // Kinds 1-4 point at a field, 5-9 at a method. Only a method handle can be
      // a bootstrap method, and only its owner and name matter here.
      if (entry.kind < 5) return undefined
      const reference = methodRef[entry.reference]
      if (reference === undefined) return undefined
      const named = nameAndType[reference.nameAndType]
      if (named === undefined) return undefined
      return { owner: resolveClass(reference.owner), name: resolveUtf8(named.name) }
    },
  }
}

/* -------------------------------------------------------------------------- */
/* attributes                                                                 */
/* -------------------------------------------------------------------------- */

function readAnnotation(reader: Reader, pool: ConstantPool): AnnotationInfo {
  const typeIndex = reader.u2()
  const pairCount = reader.u2()
  const values: AnnotationValue[] = []

  for (let index = 0; index < pairCount; index += 1) {
    const name = pool.utf8(reader.u2())
    values.push({ name, values: readElementValue(reader, pool) })
  }

  return { type: normalizeTypeName(pool.utf8(typeIndex)), values }
}

/**
 * Normalize a type descriptor into the `a.b.C` form used by the rest of the
 * tool: `Lcom/example/Foo;` -> `com.example.Foo`.
 */
function normalizeTypeName(raw: string): string {
  const inner = raw.startsWith('L') && raw.endsWith(';') ? raw.slice(1, -1) : raw
  return inner.replace(/\//g, '.')
}

function readElementValue(reader: Reader, pool: ConstantPool): string[] {
  const tag = String.fromCharCode(reader.u1())
  switch (tag) {
    case 'B':
    case 'C':
    case 'D':
    case 'F':
    case 'I':
    case 'J':
    case 'S':
      return [pool.constant(reader.u2())]
    case 'Z': {
      const value = pool.constant(reader.u2())
      return [value === '0' ? 'false' : 'true']
    }
    case 's':
      return [pool.utf8(reader.u2())]
    case 'e': {
      const type = pool.utf8(reader.u2())
      const name = pool.utf8(reader.u2())
      return [`${type}.${name}`]
    }
    case 'c':
      return [pool.utf8(reader.u2())]
    case '@': {
      const nested = readAnnotation(reader, pool)
      const flat = nested.values.flatMap((entry) => entry.values)
      return [`@${nested.type}(${flat.join(',')})`]
    }
    case '[': {
      const count = reader.u2()
      const values: string[] = []
      for (let index = 0; index < count; index += 1) values.push(...readElementValue(reader, pool))
      return values
    }
    default:
      throw new DecompileError('E_CLASSFILE_INVALID', `Unknown annotation element tag "${tag}".`)
  }
}

interface ParsedAttributes {
  signature?: string
  sourceFile?: string
  annotations: AnnotationInfo[]
  /** Bootstrap index of every `invokedynamic` in a `Code` attribute. */
  invokeDynamic?: number[]
  /** The `MethodHandle` constant-pool index of each class-level bootstrap method. */
  bootstrapMethods?: number[]
}

/**
 * Every `InvokeDynamic` constant this `Code` payload refers to.
 *
 * A record's compiler-written `equals`, `hashCode` and `toString` each compile to
 * `aload_0` … `invokedynamic` … `areturn`, and the bootstrap method they call is
 * `java.lang.runtime.ObjectMethods.bootstrap`. That is the only reliable way to
 * tell them from a hand-written override, which is why this decodes rather than
 * matches on names.
 */
function collectInvokeDynamic(code: Buffer): number[] {
  const found: number[] = []
  let offset = 0
  while (offset < code.length) {
    const opcode = code[offset]
    if (opcode === 0xba) {
      if (offset + 3 > code.length) break
      found.push(code.readUInt16BE(offset + 1))
      offset += 5
      continue
    }
    const length = instructionLength(code, offset)
    if (length < 1) break // an opcode this reader does not model: stop, do not guess
    offset += length
  }
  return found
}

/**
 * Byte length of the instruction at `offset`, or `0` when the opcode is not one
 * this reader models. A wrong guess would attribute an `invokedynamic` to the
 * wrong method, so an unknown opcode ends the scan instead of skipping ahead.
 */
function instructionLength(code: Buffer, offset: number): number {
  const opcode = code[offset]
  if (opcode <= 0x0f) return 1 // nop … dconst_1
  if (opcode === 0x10) return 2 // bipush
  if (opcode === 0x11) return 3 // sipush
  if (opcode === 0x12) return 2 // ldc
  if (opcode === 0x13 || opcode === 0x14) return 3 // ldc_w, ldc2_w
  if (opcode >= 0x15 && opcode <= 0x19) return 2 // iload … aload
  if (opcode >= 0x1a && opcode <= 0x35) return 1 // iload_0 … saload
  if (opcode >= 0x36 && opcode <= 0x3a) return 2 // istore … astore
  if (opcode >= 0x3b && opcode <= 0x83) return 1 // istore_0 … lxor
  if (opcode === 0x84) return 3 // iinc
  if (opcode >= 0x85 && opcode <= 0x98) return 1 // conversions and comparisons
  if (opcode >= 0x99 && opcode <= 0xa8) return 3 // if*, goto, jsr
  if (opcode === 0xa9) return 2 // ret
  if (opcode === 0xaa) return tableSwitchLength(code, offset)
  if (opcode === 0xab) return lookupSwitchLength(code, offset)
  if (opcode >= 0xac && opcode <= 0xb1) return 1 // returns
  if (opcode >= 0xb2 && opcode <= 0xb8) return 3 // getstatic … invokestatic
  if (opcode === 0xb9) return 5 // invokeinterface
  if (opcode === 0xbb) return 3 // new
  if (opcode === 0xbc) return 2 // newarray
  if (opcode === 0xbd) return 3 // anewarray
  if (opcode >= 0xbe && opcode <= 0xc3) return opcode === 0xc0 || opcode === 0xc1 ? 3 : 1
  if (opcode === 0xc4) return code[offset + 1] === 0x84 ? 6 : 4 // wide
  if (opcode === 0xc5) return 4 // multianewarray
  if (opcode === 0xc6 || opcode === 0xc7) return 3 // ifnull, ifnonnull
  if (opcode === 0xc8 || opcode === 0xc9) return 5 // goto_w, jsr_w
  if (opcode === 0xca || opcode === 0xfe || opcode === 0xff) return 1
  return 0
}

/** `tableswitch` pads to a four-byte boundary, then carries default/low/high and a jump table. */
function tableSwitchLength(code: Buffer, offset: number): number {
  const padding = (4 - ((offset + 1) % 4)) % 4
  const base = offset + 1 + padding
  if (base + 12 > code.length) return 0
  const low = code.readInt32BE(base + 4)
  const high = code.readInt32BE(base + 8)
  const entries = high - low + 1
  if (entries < 0) return 0
  return 1 + padding + 12 + entries * 4
}

/** `lookupswitch` pads the same way, then carries default, a pair count and that many pairs. */
function lookupSwitchLength(code: Buffer, offset: number): number {
  const padding = (4 - ((offset + 1) % 4)) % 4
  const base = offset + 1 + padding
  if (base + 8 > code.length) return 0
  const pairs = code.readInt32BE(base + 4)
  if (pairs < 0) return 0
  return 1 + padding + 8 + pairs * 8
}

function readAttributes(reader: Reader, pool: ConstantPool): ParsedAttributes {
  const count = reader.u2()
  const result: ParsedAttributes = { annotations: [] }

  for (let index = 0; index < count; index += 1) {
    const name = pool.utf8(reader.u2())
    const length = reader.u4()
    const end = reader.position + length
    if (end > reader.position + reader.remaining()) {
      throw new DecompileError('E_CLASSFILE_INVALID', `Attribute "${name}" claims ${length} bytes but the file ends early.`)
    }

    if (name === 'Signature') {
      result.signature = pool.utf8(reader.u2())
    } else if (name === 'SourceFile') {
      result.sourceFile = pool.utf8(reader.u2())
    } else if (name === 'RuntimeVisibleAnnotations' || name === 'RuntimeInvisibleAnnotations') {
      const annotationCount = reader.u2()
      for (let annotation = 0; annotation < annotationCount; annotation += 1) {
        result.annotations.push(readAnnotation(reader, pool))
      }
    } else if (name === 'Code') {
      reader.u2() // max_stack
      reader.u2() // max_locals
      result.invokeDynamic = collectInvokeDynamic(reader.bytes(reader.u4()))
    } else if (name === 'BootstrapMethods') {
      const bootstrapCount = reader.u2()
      const handles: number[] = []
      for (let bootstrap = 0; bootstrap < bootstrapCount; bootstrap += 1) {
        handles.push(reader.u2())
        reader.skip(reader.u2() * 2) // static arguments
      }
      result.bootstrapMethods = handles
    }

    // Trust the declared length over our own cursor: unknown attributes may be
    // nested or use a layout we do not model.
    const consumed = reader.position - (end - length)
    if (consumed !== length) reader.skip(end - reader.position)
  }

  return result
}

function readMembers(reader: Reader, pool: ConstantPool): { members: ClassMember[]; invokeDynamic: number[][] } {
  const count = reader.u2()
  const members: ClassMember[] = []
  const invokeDynamic: number[][] = []

  for (let index = 0; index < count; index += 1) {
    const access = reader.u2()
    const name = pool.utf8(reader.u2())
    const descriptor = pool.utf8(reader.u2())
    const attributes = readAttributes(reader, pool)
    members.push({
      name,
      descriptor,
      access,
      signature: attributes.signature,
      annotations: attributes.annotations,
    })
    invokeDynamic.push(attributes.invokeDynamic ?? [])
  }

  return { members, invokeDynamic }
}

/**
 * Names of the methods whose body is a single `java.lang.runtime.ObjectMethods`
 * call — the `equals`, `hashCode` and `toString` a record gets for free.
 *
 * The check runs from the bootstrap method to the method handle to the method it
 * names, and from the method's own `invokedynamic` back to that bootstrap entry.
 * It does not look at names, so an author-written `equals` is never dropped for
 * being called `equals`.
 */
function compilerGeneratedMethods(
  methods: ClassMember[],
  invokeDynamic: number[][],
  bootstrapMethods: number[] | undefined,
  bootstrapIndex: (index: number) => number,
  handleTarget: (index: number) => { owner: string; name: string } | undefined,
): string[] {
  if (bootstrapMethods === undefined) return []

  const objectMethods = new Set<number>()
  for (let bootstrap = 0; bootstrap < bootstrapMethods.length; bootstrap += 1) {
    const target = handleTarget(bootstrapMethods[bootstrap])
    if (target !== undefined && target.owner === 'java/lang/runtime/ObjectMethods' && target.name === 'bootstrap') {
      objectMethods.add(bootstrap)
    }
  }
  if (objectMethods.size === 0) return []

  const generated: string[] = []
  for (let index = 0; index < methods.length; index += 1) {
    const writesItself = (invokeDynamic[index] ?? []).some((constant) =>
      objectMethods.has(bootstrapIndex(constant)),
    )
    if (writesItself) generated.push(methods[index].name)
  }
  return generated
}

/* -------------------------------------------------------------------------- */
/* public API                                                                 */
/* -------------------------------------------------------------------------- */

/** Parse one `.class` payload. Throws `E_CLASSFILE_INVALID` on malformed input. */
export function parseClassFile(buffer: Buffer): ClassStructure {
  if (buffer.length < 10) {
    throw new DecompileError('E_CLASSFILE_INVALID', 'Class file is shorter than the minimum header.')
  }
  const magic = buffer.readUInt32BE(0)
  if (magic !== 0xcafebabe) {
    throw new DecompileError('E_CLASSFILE_INVALID', `Not a class file (magic 0x${magic.toString(16)}).`)
  }

  const reader = new Reader(buffer)
  reader.skip(4) // magic already validated
  const minorVersion = reader.u2()
  const majorVersion = reader.u2()
  const { pool, classNames, bootstrapIndex, handleTarget } = readConstantPool(reader)

  const access = reader.u2()
  const internalName = classNames(reader.u2())
  const superIndex = reader.u2()
  const superName = superIndex === 0 ? undefined : classNames(superIndex)

  const interfaceCount = reader.u2()
  const interfaces: string[] = []
  for (let index = 0; index < interfaceCount; index += 1) interfaces.push(classNames(reader.u2()))

  const fields = readMembers(reader, pool)
  const methodBlock = readMembers(reader, pool)
  const attributes = readAttributes(reader, pool)
  const methods = methodBlock.members

  return {
    internalName,
    name: internalName.replace(/\//g, '.'),
    access,
    modifiers: classModifiers(access),
    superName: superName === undefined ? undefined : superName.replace(/\//g, '.'),
    interfaces: interfaces.map((entry) => entry.replace(/\//g, '.')),
    fields: fields.members,
    methods,
    compilerGenerated: compilerGeneratedMethods(
      methods,
      methodBlock.invokeDynamic,
      attributes.bootstrapMethods,
      bootstrapIndex,
      handleTarget,
    ),
    annotations: attributes.annotations,
    sourceFile: attributes.sourceFile,
    majorVersion,
    minorVersion,
  }
}

/** Human-readable class modifiers (`public final class` style). */
export function classModifiers(access: number): string[] {
  const flags: string[] = []
  if (access & ACC_PUBLIC) flags.push('public')
  if (access & ACC_FINAL) flags.push('final')
  if (access & ACC_ABSTRACT) flags.push('abstract')
  if (access & ACC_SYNTHETIC) flags.push('synthetic')
  if (access & ACC_ANNOTATION) flags.push('@interface')
  else if (access & ACC_INTERFACE) flags.push('interface')
  else if (access & ACC_ENUM) flags.push('enum')
  else flags.push('class')
  if (access & ACC_MODULE) flags.push('module')
  return flags
}

/** Human-readable member modifiers. */
export function memberModifiers(access: number, member: 'field' | 'method'): string[] {
  const flags: string[] = []
  if (access & ACC_PUBLIC) flags.push('public')
  else if (access & ACC_PROTECTED) flags.push('protected')
  else if (access & ACC_PRIVATE) flags.push('private')
  if (access & ACC_STATIC) flags.push('static')
  if (access & ACC_FINAL) flags.push('final')
  if (member === 'method') {
    if (access & ACC_ABSTRACT) flags.push('abstract')
    if (access & ACC_NATIVE) flags.push('native')
    if (access & ACC_SYNCHRONIZED) flags.push('synchronized')
  } else {
    if (access & ACC_VOLATILE) flags.push('volatile')
    if (access & ACC_TRANSIENT) flags.push('transient')
  }
  if (access & ACC_VARARGS) flags.push('varargs')
  if (access & ACC_SYNTHETIC) flags.push('synthetic')
  return flags
}

/** `(ILjava/lang/String;)V` -> `void(int, String)`. */
export function describeDescriptor(descriptor: string): string {
  if (!descriptor.startsWith('(')) return javaTypeName(descriptor)
  const close = descriptor.indexOf(')')
  if (close < 0) return descriptor

  const params = splitParameterTypes(descriptor.slice(1, close)).map(javaTypeName)
  const returns = javaTypeName(descriptor.slice(close + 1))
  return `${returns}(${params.join(', ')})`
}

function splitParameterTypes(descriptor: string): string[] {
  const types: string[] = []
  let index = 0
  while (index < descriptor.length) {
    const start = index
    while (descriptor[index] === '[') index += 1
    if (descriptor[index] === 'L') {
      const end = descriptor.indexOf(';', index)
      index = end < 0 ? descriptor.length : end + 1
    } else {
      index += 1
    }
    types.push(descriptor.slice(start, index))
  }
  return types
}

function javaTypeName(type: string): string {
  const dimensions = (type.match(/^\[+/)?.[0].length ?? 0)
  const base = type.slice(dimensions)
  const suffix = '[]'.repeat(dimensions)
  switch (base) {
    case 'V':
      return `void${suffix}`
    case 'Z':
      return `boolean${suffix}`
    case 'B':
      return `byte${suffix}`
    case 'C':
      return `char${suffix}`
    case 'S':
      return `short${suffix}`
    case 'I':
      return `int${suffix}`
    case 'J':
      return `long${suffix}`
    case 'F':
      return `float${suffix}`
    case 'D':
      return `double${suffix}`
    default:
      if (base.startsWith('L') && base.endsWith(';')) {
        return base.slice(1, -1).replace(/\//g, '.').replace(/\$/g, '.') + suffix
      }
      return base + suffix
  }
}

/** `public void tick()` — a compact signature line for structure previews. */
export function describeMember(member: ClassMember, kind: 'field' | 'method'): string {
  const modifiers = memberModifiers(member.access, kind)
  const prefix = modifiers.length > 0 ? `${modifiers.join(' ')} ` : ''
  if (kind === 'field') return `${prefix}${describeDescriptor(member.descriptor)} ${member.name}`
  const rendered = describeDescriptor(member.descriptor)
  const close = rendered.indexOf('(')
  const returns = close < 0 ? rendered : rendered.slice(0, close)
  const params = close < 0 ? '()' : rendered.slice(close)
  return `${prefix}${returns} ${member.name}${params}`
}

/** Find an annotation by simple or qualified type name. */
export function findAnnotation(annotations: AnnotationInfo[], type: string): AnnotationInfo | undefined {
  return annotations.find((entry) => entry.type === type || entry.type.endsWith(`.${type}`))
}

/** Flattened string values of one annotation element. */
export function annotationValues(annotation: AnnotationInfo | undefined, name: string): string[] {
  if (annotation === undefined) return []
  return annotation.values.filter((entry) => entry.name === name).flatMap((entry) => entry.values)
}

/**
 * Mixin target classes declared on the class itself: `@Mixin(targets = "...")`
 * (strings) and `@Mixin(Player.class)` (class constants).
 */
export function readMixinTargets(structure: ClassStructure): string[] {
  const mixin = findAnnotation(structure.annotations, 'Mixin')
  if (mixin === undefined) return []

  const values = annotationValues(mixin, 'value')
    .concat(annotationValues(mixin, 'targets'))
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .map((entry) => (entry.startsWith('L') && entry.endsWith(';') ? entry.slice(1, -1) : entry))
    .map((entry) => entry.replace(/\//g, '.'))

  return Array.from(new Set(values))
}
