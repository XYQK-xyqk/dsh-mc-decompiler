/**
 * `kotlin.Metadata` without a Kotlin compiler.
 *
 * The annotation holds the only record of what the author wrote: which
 * declarations were `internal`, which top-level functions a file published, the
 * names of its `typealias`es, and which value parameters declare a default — all
 * of it erased from the descriptors the class file actually contains. `d1` is
 * that record, protobuf-encoded; `d2` is the string table it refers to.
 *
 * Two payload layouts exist in the wild and both are decoded here:
 *
 * - **Modern Kotlin (2.x)**: `d1` is one string holding raw bytes (one byte per
 *   UTF-16 code unit) — a `0` marker, a varint header length and the JVM string
 *   table types, then a `Class` or `Package` protobuf message. Names inside the
 *   message are integer indices into `d2`. The annotation elements are `k`
 *   (kind), `mv`, `xi`, `d1` and `d2`.
 * - **Older packed form** (also what the synthetic fixtures in this repo write):
 *   `d1` is 7-bits-per-character packed, names are UTF-8 strings inside the
 *   message, and the annotation uses `kind`/`pn`. {@link unpackBitEncoding} reads
 *   that packing; it is kept as the fallback when the modern layout does not
 *   match.
 *
 * Two small decoders do most of the work:
 *
 * 1. {@link unpackBitEncoding} — the 7-bits-per-character packing `d1` uses. Kotlin
 *    writes it so the literal survives as ASCII; every character carries seven
 *    bits of the stream, low bits first, and the high bit is unused.
 * 2. {@link readProtoFields} — the protobuf wire format, which is all this file
 *    needs. No schema compiler, no runtime: a field is a varint tag, and the
 *    four wire types are read by hand.
 *
 * The field numbers below come from the Kotlin metadata schema (`ProtoBuf.Class`,
 * `ProtoBuf.Package`, `ProtoBuf.Function`, `ProtoBuf.Property`,
 * `ProtoBuf.TypeAlias`, `ProtoBuf.ValueParameter`), read out of
 * `kotlin-compiler.jar`. They are the one part of this file that cannot be
 * derived from first principles, so they are named constants instead of magic
 * numbers: {@link KOTLIN_METADATA_FIELDS} is the synthetic/legacy layout and
 * {@link KOTLIN_PROTO_FIELDS} the real compiler protobuf layout.
 *
 * What this decoder deliberately does not do: decode nullability or type shapes,
 * or understand the JVM extension block. The surface needs names, visibilities
 * and default-value flags; anything finer would be a promise the fixtures cannot
 * keep.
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

/**
 * One value parameter of a function, as `ProtoBuf.ValueParameter` records it.
 *
 * `flags` bit 1 is the synthetic `HAS_DEFAULT_VALUE` flag (named
 * `DECLARES_DEFAULT_VALUE` in the Kotlin compiler's `Flags` table):
 * `flags = 2` declares a default, `flags = 0` does not. Verified against
 * kotlinc 2.4.10 output — see {@link ktDeclaresDefaultValue}.
 */
export interface KotlinValueParameter {
  name: string
  flags: number
  declaresDefaultValue: boolean
}

/** A declaration the metadata names: a function, a property or a type alias. */
export interface KotlinDeclaration {
  name: string
  flags: number
  visibility: KotlinVisibility
  /**
   * Present on functions whose message carries value-parameter records. Absent
   * when the payload does not record parameters (legacy synthetic fixtures), so
   * "no parameters recorded" is not confused with "zero parameters".
   */
  valueParameters?: KotlinValueParameter[]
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

/**
 * Field numbers of the real compiler protobuf messages (`kotlin-compiler.jar`,
 * `org.jetbrains.kotlin.metadata.ProtoBuf`). Names are varint indices into `d2`.
 *
 * - `Function.flags` (9) is optional: when it is absent, `old_flags` (1) carries
 *   the same flags word. The same fallback applies to `Property.flags` (11 → 1).
 * - `ValueParameter.flags` (1) bit 1 → `declaresDefaultValue`.
 */
export const KOTLIN_PROTO_FIELDS = {
  class: { flags: 1, fqName: 3, constructor: 8, function: 9, property: 10, typeAlias: 11 },
  package: { function: 3, property: 4, typeAlias: 5 },
  function: { oldFlags: 1, name: 2, valueParameter: 6, flags: 9 },
  property: { oldFlags: 1, name: 2, flags: 11 },
  typeAlias: { flags: 1, name: 2 },
  valueParameter: { flags: 1, name: 2 },
} as const

/** Bit offset and width of the visibility field inside a declaration's flags. */
const VISIBILITY_SHIFT = 1
const VISIBILITY_MASK = 0b111

/**
 * Bit position of `HAS_DEFAULT_VALUE` inside a `ValueParameter.flags` word.
 *
 * The Kotlin compiler defines this as `Flags.DECLARES_DEFAULT_VALUE` with
 * `offset = 1`, `bitWidth = 1`. A real 2.4.10 compile confirmed it: the default
 * parameter of `fun greet(name: String = "world", times: Int = 1)` carries
 * `flags = 2`, a parameter without a default carries `flags = 0`.
 */
export const HAS_DEFAULT_VALUE_SHIFT = 1
export const HAS_DEFAULT_VALUE_MASK = 1 << HAS_DEFAULT_VALUE_SHIFT

/** True when a `ProtoBuf.ValueParameter.flags` word declares a default value. */
export function ktDeclaresDefaultValue(flags: number): boolean {
  return ((flags >>> HAS_DEFAULT_VALUE_SHIFT) & 1) === 1
}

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

function numberField(fields: readonly ProtoField[], number: number): number | undefined {
  const field = fieldOf(fields, number)
  return field !== undefined && field.wire === 0 && typeof field.value === 'number' ? field.value : undefined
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

function legacyValueParametersOf(fields: readonly ProtoField[]): KotlinValueParameter[] | undefined {
  const messages = messagesOf(fields, KOTLIN_PROTO_FIELDS.function.valueParameter)
  if (messages.length === 0) return undefined
  return messages.map((message) => {
    const flags = numberField(message, KOTLIN_PROTO_FIELDS.valueParameter.flags) ?? 0
    const name = resolvedName(fieldOf(message, KOTLIN_PROTO_FIELDS.valueParameter.name), undefined) ?? ''
    return { name, flags, declaresDefaultValue: ktDeclaresDefaultValue(flags) }
  })
}

function declaration(fields: readonly ProtoField[], withValueParameters = false): KotlinDeclaration | undefined {
  const nameField = fieldOf(fields, KOTLIN_METADATA_FIELDS.function.name)
  if (nameField === undefined || nameField.wire !== 2 || typeof nameField.value === 'number') return undefined
  const flags = numberField(fields, KOTLIN_METADATA_FIELDS.function.flags) ?? 0
  const name = utf8(nameField.value)
  if (name === '') return undefined
  const entry: KotlinDeclaration = { name, flags, visibility: ktVisibility(flags) }
  if (withValueParameters) {
    const parameters = legacyValueParametersOf(fields)
    if (parameters !== undefined) entry.valueParameters = parameters
  }
  return entry
}

function declarations(fields: readonly ProtoField[], numbers: { function: number; property: number; typeAlias: number }): {
  functions: KotlinDeclaration[]
  properties: KotlinDeclaration[]
  typeAliases: KotlinDeclaration[]
} {
  const collect = (number: number, withValueParameters = false): KotlinDeclaration[] =>
    messagesOf(fields, number)
      .map((message) => declaration(message, withValueParameters))
      .filter((entry): entry is KotlinDeclaration => entry !== undefined)
  return {
    functions: collect(numbers.function, true),
    properties: collect(numbers.property),
    typeAliases: collect(numbers.typeAlias),
  }
}

/**
 * A name in a real metadata message: either an integer index into `d2` (modern
 * compiler) or, when the field is length-delimited, UTF-8 text (legacy form).
 * `d2` indices are used as-is, which matches the compiler's name resolver for
 * the ordinary declarations decoded here.
 */
function resolvedName(field: ProtoField | undefined, strings: readonly string[] | undefined): string | undefined {
  if (field === undefined) return undefined
  if (field.wire === 2 && typeof field.value !== 'number') {
    const name = utf8(field.value)
    return name === '' ? undefined : name
  }
  if (field.wire === 0 && typeof field.value === 'number') {
    const name = strings?.[field.value]
    return name === undefined || name === '' ? undefined : name
  }
  return undefined
}

function valueParametersOf(fields: readonly ProtoField[], strings: readonly string[]): KotlinValueParameter[] | undefined {
  const messages = messagesOf(fields, KOTLIN_PROTO_FIELDS.function.valueParameter)
  if (messages.length === 0) return undefined
  return messages.map((message) => {
    const flags = numberField(message, KOTLIN_PROTO_FIELDS.valueParameter.flags) ?? 0
    return {
      name: resolvedName(fieldOf(message, KOTLIN_PROTO_FIELDS.valueParameter.name), strings) ?? '',
      flags,
      declaresDefaultValue: ktDeclaresDefaultValue(flags),
    }
  })
}

/**
 * Decode the real compiler layout for one message group. `fieldNumbers` selects
 * the class (9/10/11) or package (3/4/5) declaration fields; function flags fall
 * back to `old_flags`, property flags to `old_flags`, as the schema specifies.
 */
function protoDeclarations(
  fields: readonly ProtoField[],
  strings: readonly string[],
  numbers: { function: number; property: number; typeAlias: number },
): {
  functions: KotlinDeclaration[]
  properties: KotlinDeclaration[]
  typeAliases: KotlinDeclaration[]
} {
  // In the compiler schema `flags` / `old_flags` are optional with default 6
  // (`public final`): a message that omits them is a plain public declaration,
  // not an internal one. Field 9/11 overrides field 1 only when present.
  const DEFAULT_PROTO_FLAGS = 6
  const plain = (message: ProtoField[], oldFlags: number, flags: number): KotlinDeclaration | undefined => {
    const name = resolvedName(fieldOf(message, 2), strings)
    if (name === undefined) return undefined
    const value = numberField(message, flags) ?? numberField(message, oldFlags) ?? DEFAULT_PROTO_FLAGS
    return { name, flags: value, visibility: ktVisibility(value) }
  }
  const functions: KotlinDeclaration[] = []
  for (const message of messagesOf(fields, numbers.function)) {
    const name = resolvedName(fieldOf(message, KOTLIN_PROTO_FIELDS.function.name), strings)
    if (name === undefined) continue
    const flags = numberField(message, KOTLIN_PROTO_FIELDS.function.flags)
      ?? numberField(message, KOTLIN_PROTO_FIELDS.function.oldFlags)
      ?? DEFAULT_PROTO_FLAGS
    const entry: KotlinDeclaration = { name, flags, visibility: ktVisibility(flags) }
    const parameters = valueParametersOf(message, strings)
    if (parameters !== undefined) entry.valueParameters = parameters
    functions.push(entry)
  }
  const properties: KotlinDeclaration[] = []
  for (const message of messagesOf(fields, numbers.property)) {
    const entry = plain(message, KOTLIN_PROTO_FIELDS.property.oldFlags, KOTLIN_PROTO_FIELDS.property.flags)
    if (entry !== undefined) properties.push(entry)
  }
  const typeAliases: KotlinDeclaration[] = []
  for (const message of messagesOf(fields, numbers.typeAlias)) {
    const name = resolvedName(fieldOf(message, KOTLIN_PROTO_FIELDS.typeAlias.name), strings)
    if (name === undefined) continue
    const flags = numberField(message, KOTLIN_PROTO_FIELDS.typeAlias.flags) ?? DEFAULT_PROTO_FLAGS
    typeAliases.push({ name, flags, visibility: ktVisibility(flags) })
  }
  return { functions, properties, typeAliases }
}

/**
 * Unwrap the modern `d1` layout: raw bytes (one per UTF-16 code unit), `0x00`
 * marker, a varint byte length of the JVM string-table-type header, that many
 * header bytes, then the protobuf message. Returns the message bytes, or
 * `undefined` when the payload is not in this layout.
 */
export function unwrapModernD1(parts: readonly string[]): Uint8Array | undefined {
  const codes: number[] = []
  for (const part of parts) {
    for (const character of part) {
      const code = character.codePointAt(0) ?? -1
      if (code > 0xff) return undefined
      codes.push(code)
    }
  }
  if (codes.length < 4 || codes[0] !== 0) return undefined
  let at = 1
  let headerLength = 0
  let shift = 0
  let complete = false
  for (let index = 0; index < 5; index += 1) {
    const byte = codes[at]
    if (byte === undefined) return undefined
    at += 1
    headerLength += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) {
      complete = true
      break
    }
    shift += 7
  }
  if (!complete || headerLength <= 0) return undefined
  const bodyStart = at + headerLength
  if (bodyStart >= codes.length) return undefined
  return Uint8Array.from(codes.slice(bodyStart))
}

function modernMetadata(
  d1: readonly string[],
  d2: readonly string[],
  kind: KotlinClassKind,
  packageName: string,
): KotlinMetadata | undefined {
  const body = unwrapModernD1(d1)
  if (body === undefined) return undefined
  const fields = readProtoFields(body)
  if (fields === undefined) return undefined
  const isClass = kind === 'class' || kind === 'synthetic-class'
  const classDeclarations = protoDeclarations(fields, d2, KOTLIN_PROTO_FIELDS.class)
  const packageDeclarations = protoDeclarations(fields, d2, KOTLIN_PROTO_FIELDS.package)
  return {
    kind,
    packageName,
    typeAliases: isClass ? classDeclarations.typeAliases : packageDeclarations.typeAliases,
    functions: isClass ? classDeclarations.functions : packageDeclarations.functions,
    properties: isClass ? classDeclarations.properties : packageDeclarations.properties,
    decoded: true,
  }
}

/**
 * Decode one `kotlin.Metadata` annotation.
 *
 * `values` is whatever the class reader kept: the annotation's elements, each
 * with its name and its string values. The kind element is `kind` (legacy) or
 * `k` (modern compiler), `d1` the payload, `d2` the modern string table and
 * `pn`/`packageName` the optional package name.
 *
 * The modern raw-byte layout is tried first; when the payload does not match it
 * (older compiler or synthetic fixture), the 7-bit packed layout is decoded.
 */
export function decodeKotlinMetadata(
  values: readonly { name: string; values: readonly string[] }[],
): KotlinMetadata | undefined {
  const element = (name: string): readonly string[] => values.find((entry) => entry.name === name)?.values ?? []
  const d1 = element('d1')
  if (d1.length === 0) return undefined
  const kindValue = Number(element('kind')[0] ?? element('k')[0] ?? '')
  const kind = Number.isFinite(kindValue) && kindValue >= 1 && kindValue <= KIND_NAMES.length
    ? (KIND_NAMES[kindValue - 1] as KotlinClassKind)
    : 'unknown'
  // The annotation element is `pn`; a reader that normalised the name for us
  // would hand over `packageName`, so both spellings are accepted.
  const packageName = element('pn')[0] ?? element('packageName')[0] ?? ''

  const modern = modernMetadata(d1, element('d2'), kind, packageName)
  if (modern !== undefined) return modern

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
