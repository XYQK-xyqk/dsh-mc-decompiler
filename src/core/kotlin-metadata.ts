/**
 * `kotlin.Metadata` without a Kotlin compiler.
 *
 * The annotation holds the only record of what the author wrote: which
 * declarations were `internal`, which top-level functions a file published, and
 * the names of its `typealias`es — all of it erased from the descriptors the
 * class file actually contains. `d1` is that record, bit-packed and then
 * protobuf-encoded; `d2` is the string table it refers to.
 *
 * Two small decoders are enough for what the API surface needs:
 *
 * 1. {@link unpackBitEncoding} — the 7-bits-per-character packing `d1` uses. Kotlin
 *    writes it so the literal survives as ASCII; every character carries seven
 *    bits of the stream, low bits first, and the high bit is unused.
 * 2. {@link readProtoFields} — the protobuf wire format, which is all this file
 *    needs. No schema compiler, no runtime: a field is a varint tag, and the
 *    four wire types are read by hand.
 *
 * The field numbers below come from the Kotlin metadata schema (`KmClass`,
 * `KmPackage`, `KmFunction`, `KmProperty`, `KmTypeAlias`). They are the one part
 * of this file that cannot be derived from first principles, so they are named
 * constants instead of magic numbers, and {@link KOTLIN_METADATA_FIELDS} is the
 * single place to correct.
 *
 * What this decoder deliberately does not do: resolve `d2` names, decode
 * nullability or type shapes, or understand the JVM extension block. The surface
 * needs names and visibilities; anything finer would be a promise the fixtures
 * cannot keep.
 */

/** The annotation whose `d1` payload this file reads. */
export const KOTLIN_METADATA_ANNOTATION = /(^|\.)Metadata$/

/** One `kind` value of the annotation, in the order the Kotlin compiler numbers them. */
export type KotlinClassKind =
  | 'class'
  | 'file-facade'
  | 'synthetic-class'
  | 'multi-file-class-facade'
  | 'multi-file-class-part'
  | 'unknown'

const KIND_NAMES: readonly KotlinClassKind[] = [
  'class',
  'file-facade',
  'synthetic-class',
  'multi-file-class-facade',
  'multi-file-class-part',
]

/**
 * Visibility as the metadata records it. The class file cannot: an `internal`
 * declaration is compiled `public` and renamed with a `$<module>` suffix.
 */
export type KotlinVisibility = 'internal' | 'private' | 'protected' | 'public' | 'private-to-this' | 'local'

const VISIBILITIES: readonly KotlinVisibility[] = [
  'internal',
  'private',
  'protected',
  'public',
  'private-to-this',
  'local',
]

/** A declaration the metadata names: a function, a property or a type alias. */
export interface KotlinDeclaration {
  name: string
  flags: number
  visibility: KotlinVisibility
}

/** The parts of `kotlin.Metadata` the API surface uses. */
export interface KotlinMetadata {
  kind: KotlinClassKind
  packageName: string
  /** `typealias` declarations, in the order the compiler wrote them. */
  typeAliases: KotlinDeclaration[]
  /** Top-level or member functions; empty for a class with no functions in `d1`. */
  functions: KotlinDeclaration[]
  properties: KotlinDeclaration[]
  /** True when `d1` was present and unpacked — an empty result then means "nothing declared". */
  decoded: boolean
}

/**
 * Field numbers, by message. Named rather than inlined so a schema change is a
 * one-line correction in one place.
 */
export const KOTLIN_METADATA_FIELDS = {
  class: { flags: 1, name: 2, function: 7, property: 8, typeAlias: 9 },
  package: { function: 3, property: 4, typeAlias: 5 },
  function: { flags: 1, name: 2 },
  property: { flags: 1, name: 2 },
  typeAlias: { flags: 1, name: 2 },
} as const

/** Bit offset and width of the visibility field inside a declaration's flags. */
const VISIBILITY_SHIFT = 1
const VISIBILITY_MASK = 0b111

/**
 * Unpack the `d1` payload: seven bits per character, low bits first, into bytes.
 *
 * Each character of the encoded string stores one seven-bit group of the byte
 * stream. A group that would cross a byte boundary is split across two
 * characters, so the decoder keeps a bit cursor rather than a byte cursor.
 * Characters outside the plain ASCII range cannot occur in a well-formed payload;
 * a high bit set means the string was re-encoded or mangled, and the decoder
 * gives up rather than shifting every later bit by an unknown amount.
 */
export function unpackBitEncoding(parts: readonly string[]): Uint8Array | undefined {
  const groups: number[] = []
  for (const part of parts) {
    for (const character of part) {
      const code = character.codePointAt(0) ?? 0
      if (code > 0x7f) return undefined
      groups.push(code)
    }
  }
  const out = new Uint8Array(Math.floor((groups.length * 7) / 8))
  let bit = 0
  for (const group of groups) {
    for (let index = 0; index < 7; index += 1) {
      const value = (group >> index) & 1
      const position = bit + index
      const target = position >> 3
      if (target >= out.length) break
      if (value === 1) out[target] = (out[target] as number) | (1 << (position & 7))
    }
    bit += 7
  }
  return out
}

/** One protobuf field, already split out of the stream. */
export interface ProtoField {
  number: number
  wire: 0 | 1 | 2 | 5
  /** A varint's value, or the payload bytes of a length-delimited field. */
  value: number | Uint8Array
}

/**
 * Walk a protobuf message. Returns `undefined` on a truncated stream: a partial
 * message is not a smaller message, and reading one would invent declarations.
 */
export function readProtoFields(buffer: Uint8Array): ProtoField[] | undefined {
  const fields: ProtoField[] = []
  let at = 0
  const varint = (): number | undefined => {
    let result = 0
    let shift = 0
    for (let index = 0; index < 10; index += 1) {
      if (at >= buffer.length) return undefined
      const byte = buffer[at] as number
      at += 1
      result += (byte & 0x7f) * 2 ** shift
      if ((byte & 0x80) === 0) return result
      shift += 7
    }
    return undefined
  }
  while (at < buffer.length) {
    const tag = varint()
    if (tag === undefined || tag === 0) return undefined
    const number = Math.floor(tag / 8)
    const wire = tag % 8
    if (wire === 0) {
      const value = varint()
      if (value === undefined) return undefined
      fields.push({ number, wire, value })
    } else if (wire === 1 || wire === 5) {
      const length = wire === 1 ? 8 : 4
      if (at + length > buffer.length) return undefined
      fields.push({ number, wire, value: buffer.subarray(at, at + length) })
      at += length
    } else if (wire === 2) {
      const length = varint()
      if (length === undefined || at + length > buffer.length) return undefined
      fields.push({ number, wire, value: buffer.subarray(at, at + length) })
      at += length
    } else {
      // Group wire types (3 and 4) never appear in metadata, and an unknown wire
      // type means the stream is not what it claims: stop.
      return undefined
    }
  }
  return fields
}

function utf8(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('utf8')
}

function fieldOf(fields: readonly ProtoField[], number: number): ProtoField | undefined {
  return fields.find((field) => field.number === number)
}

function messageOf(fields: readonly ProtoField[], number: number): ProtoField[] | undefined {
  const field = fields.find((entry) => entry.number === number && entry.wire === 2)
  if (field === undefined || typeof field.value === 'number') return undefined
  return readProtoFields(field.value)
}

function messagesOf(fields: readonly ProtoField[], number: number): ProtoField[][] {
  const out: ProtoField[][] = []
  for (const field of fields) {
    if (field.number !== number || field.wire !== 2 || typeof field.value === 'number') continue
    const parsed = readProtoFields(field.value)
    if (parsed !== undefined) out.push(parsed)
  }
  return out
}

/** Visibility of a declaration from its flags word. */
export function ktVisibility(flags: number): KotlinVisibility {
  const code = (flags >> VISIBILITY_SHIFT) & VISIBILITY_MASK
  return VISIBILITIES[code] ?? 'local'
}

function declaration(fields: readonly ProtoField[]): KotlinDeclaration | undefined {
  const nameField = fieldOf(fields, KOTLIN_METADATA_FIELDS.function.name)
  if (nameField === undefined || nameField.wire !== 2 || typeof nameField.value === 'number') return undefined
  const flagsField = fieldOf(fields, KOTLIN_METADATA_FIELDS.function.flags)
  const flags = flagsField !== undefined && typeof flagsField.value === 'number' ? flagsField.value : 0
  const name = utf8(nameField.value)
  if (name === '') return undefined
  return { name, flags, visibility: ktVisibility(flags) }
}

function declarations(fields: readonly ProtoField[], numbers: { function: number; property: number; typeAlias: number }): {
  functions: KotlinDeclaration[]
  properties: KotlinDeclaration[]
  typeAliases: KotlinDeclaration[]
} {
  const collect = (number: number): KotlinDeclaration[] =>
    messagesOf(fields, number)
      .map((message) => declaration(message))
      .filter((entry): entry is KotlinDeclaration => entry !== undefined)
  return {
    functions: collect(numbers.function),
    properties: collect(numbers.property),
    typeAliases: collect(numbers.typeAlias),
  }
}

/**
 * Decode one `kotlin.Metadata` annotation.
 *
 * `values` is whatever the class reader kept: the annotation's elements, each
 * with its name and its string values. `kind` is a varint element, `d1` a
 * string array, `packageName` a single string.
 */
export function decodeKotlinMetadata(
  values: readonly { name: string; values: readonly string[] }[],
): KotlinMetadata | undefined {
  const element = (name: string): readonly string[] => values.find((entry) => entry.name === name)?.values ?? []
  const d1 = element('d1')
  if (d1.length === 0) return undefined
  const kindValue = Number(element('kind')[0] ?? '')
  const kind = Number.isFinite(kindValue) && kindValue >= 1 && kindValue <= KIND_NAMES.length
    ? (KIND_NAMES[kindValue - 1] as KotlinClassKind)
    : 'unknown'
  // The annotation element is `pn`; a reader that normalised the name for us
  // would hand over `packageName`, so both spellings are accepted.
  const packageName = element('pn')[0] ?? element('packageName')[0] ?? ''

  const payload = unpackBitEncoding(d1)
  if (payload === undefined) return undefined
  const fields = readProtoFields(payload)
  if (fields === undefined) return undefined

  // A class file's metadata is a `KmClass`; a file facade's is a `KmPackage`.
  // The union is read as both: a field number that means `function` in one means
  // nothing in the other, so each read only looks at the numbers it knows.
  const asClass = declarations(fields, KOTLIN_METADATA_FIELDS.class)
  const asPackage = declarations(fields, KOTLIN_METADATA_FIELDS.package)
  const pick = <T,>(one: T[], other: T[]): T[] => (kind === 'class' || kind === 'synthetic-class' ? one : other)
  return {
    kind,
    packageName,
    typeAliases: pick(asClass.typeAliases, asPackage.typeAliases),
    functions: pick(asClass.functions, asPackage.functions),
    properties: pick(asClass.properties, asPackage.properties),
    decoded: true,
  }
}

/**
 * True when every declaration the metadata names is `internal`.
 *
 * This is the judgement the class file cannot make on its own: an internal
 * function is compiled `public` and renamed `foo$module`, so a facade whose
 * declarations are all internal looks like a public class with unmatchable
 * members. `@file:JvmName("Utils")` breaks the file-name fallback that pairs a
 * facade with its source, so before this the class read as an empty public type.
 *
 * A metadata document with no declarations is not "all internal": it publishes
 * nothing to hide, and calling it empty would be a guess.
 */
export function isInternalOnly(metadata: KotlinMetadata): boolean {
  const all = [...metadata.functions, ...metadata.properties]
  if (all.length === 0) return false
  return all.every((entry) => entry.visibility === 'internal' || entry.visibility === 'private' || entry.visibility === 'private-to-this' || entry.visibility === 'local')
}