/**
 * `encrypted-constants`: find constants that were only hidden behind arithmetic.
 *
 * String encryption in the wild is rarely AES. It is a `char[]` filled by a
 * hundred `bipush`/`bastore` pairs, or a `"abc" + "def"` split whose halves look
 * innocent, or a base64 literal decoded a line later. All of those are constants
 * the compiler was willing to write down, so they can be recovered statically:
 *
 *  - **array split** — a `newarray` followed by immediate stores; the values are
 *    read back in order and reassembled into text;
 *  - **xor** — the same array, with one `ixor` against a constant key; the key is
 *    read from the instruction before the xor and applied to every element;
 *  - **segmented base64** — two or more literals joined by `append` / `concat`
 *    and decoded in the same method, plus any single literal that decodes to text.
 *
 * What it will not do is treat a string decryptor as a puzzle to solve at
 * runtime: when the key is itself computed (a VM interpreter, a method call, a
 * field read), the constant is reported as `ENC_UNRESOLVED` with the reason, and
 * nothing is guessed. That is the honest boundary — this mode never unpacks a
 * class and never runs code.
 */

import type { ClassCode } from '../../core/code-reader.js'
import { throwIfAborted } from '../../core/errors.js'
import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { BASE64_LIKE, HEX_LIKE } from '../scan.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../../common/module.js'
import { clip, intConstOf, isInvoke, memberRefOf, opsOf, stringConstOf, type Op } from './ir.js'
import type { AuditScan } from '../scan.js'
import type { AuditToolArgs } from '../schema.js'

/* -------------------------------------------------------------------------- */
/* decoded constant model                                                     */
/* -------------------------------------------------------------------------- */

export interface DecodedConstant {
  entry: string
  className: string
  method: string
  /** How the constant was hidden. */
  technique: 'array-split' | 'array-xor' | 'base64-split' | 'base64-literal' | 'hex-literal'
  /** Offsets involved, in instruction order. */
  offsets: number[]
  /** Recovered text, or undefined when the bytes were not printable. */
  text?: string
  /** Raw values before decoding (for xor / arrays). */
  values?: number[]
  /** The xor key, when one was applied. */
  key?: number
  /** Literal fragments when the constant was split. */
  fragments?: string[]
  /** Size of the recovered payload in characters. */
  length: number
}

export interface UnresolvedConstant {
  entry: string
  className: string
  method: string
  reason: string
  offsets: number[]
}

/* -------------------------------------------------------------------------- */
/* small decoding helpers                                                     */
/* -------------------------------------------------------------------------- */

const STORE_OPS = new Set(['bastore', 'castore', 'sastore', 'iastore'])

function isPrintable(text: string): boolean {
  if (text.length === 0) return false
  let printable = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if ((code >= 0x20 && code <= 0x7e) || code === 0x0a || code === 0x09 || code === 0x0d || code >= 0xa0) printable += 1
  }
  return printable / text.length >= 0.9
}

function fromCharCodes(values: number[]): string | undefined {
  if (values.length === 0) return undefined
  const text = String.fromCharCode(...values.slice(0, 240))
  return isPrintable(text) ? text : undefined
}

function fromBytes(values: number[]): string | undefined {
  if (values.length === 0) return undefined
  const text = Buffer.from(values.slice(0, 240)).toString('utf8')
  return isPrintable(text) ? text : undefined
}

function xorValues(values: number[], key: number): number[] {
  return values.map((value) => (value ^ key) & 0xff)
}

function base64Decode(text: string): string | undefined {
  if (!BASE64_LIKE.test(text) || text.length < 8) return undefined
  try {
    const decoded = Buffer.from(text, 'base64').toString('utf8')
    return isPrintable(decoded) && decoded.length >= 4 ? decoded : undefined
  } catch {
    return undefined
  }
}

function hexDecode(text: string): string | undefined {
  if (!HEX_LIKE.test(text) || text.length < 16 || text.length % 2 !== 0) return undefined
  try {
    const decoded = Buffer.from(text, 'hex').toString('utf8')
    return isPrintable(decoded) && decoded.length >= 4 ? decoded : undefined
  } catch {
    return undefined
  }
}

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

/* -------------------------------------------------------------------------- */
/* array recovery                                                             */
/* -------------------------------------------------------------------------- */

interface ArrayFill {
  values: number[]
  offsets: number[]
  end: number
  wide: boolean
}

/**
 * Read the immediate stores that follow a `newarray`. Both the index and the
 * value are constants in this idiom, so the array is fully known at this point.
 */
function collectArrayFill(ops: Op[], start: number): ArrayFill | undefined {
  const values: number[] = []
  const offsets: number[] = []
  const pending: number[] = []
  let cursor = start + 1
  let guard = 0
  while (cursor < ops.length && guard < 4096) {
    guard += 1
    const op = ops[cursor] as Op
    const value = intConstOf(op)
    if (value !== undefined) {
      pending.push(value)
      cursor += 1
      continue
    }
    if (STORE_OPS.has(op.mnemonic) && pending.length > 0) {
      // `index, value` — the value is the last push.
      values.push(pending[pending.length - 1] as number)
      offsets.push(op.offset)
      pending.length = 0
      cursor += 1
      continue
    }
    break
  }
  if (values.length < 4) return undefined
  return { values, offsets, end: cursor, wide: values.some((value) => value > 0xff) }
}

/** Find an `ixor` applied to the array and the constant key that feeds it. */
function findXorKey(ops: Op[], from: number, limit = 60): { key: number; offset: number } | undefined {
  const stop = Math.min(ops.length, from + limit)
  for (let cursor = from; cursor < stop; cursor += 1) {
    const op = ops[cursor] as Op
    if (op.mnemonic !== 'ixor') continue
    for (let back = cursor - 1; back >= Math.max(from - 6, cursor - 5); back -= 1) {
      const candidate = ops[back]
      if (candidate === undefined) continue
      const key = intConstOf(candidate)
      if (key !== undefined && key >= 0 && key <= 0xffff) return { key, offset: op.offset }
    }
  }
  return undefined
}

/** Does a `String.<init>` consume the array right after it is filled? */
function stringCtorAfter(ops: Op[], from: number, limit = 80): string | undefined {
  const stop = Math.min(ops.length, from + limit)
  for (let cursor = from; cursor < stop; cursor += 1) {
    const op = ops[cursor] as Op
    if (op.mnemonic !== 'invokespecial') continue
    const ref = op.comment ?? ''
    if (!ref.includes('java/lang/String.<init>')) continue
    if (ref.includes('([C)')) return 'char'
    if (ref.includes('([B)')) return 'byte'
  }
  return undefined
}

/* -------------------------------------------------------------------------- */
/* literal segments                                                           */
/* -------------------------------------------------------------------------- */

interface Segment {
  fragments: string[]
  offsets: number[]
  end: number
}

const JOIN_MNEMONICS = new Set(['invokevirtual', 'invokestatic', 'invokeinterface'])

function isAppendLike(classCode: ClassCode, op: Op): boolean {
  if (!JOIN_MNEMONICS.has(op.mnemonic)) return false
  const ref = memberRefOf(classCode, op)
  if (ref === undefined) return false
  if (ref.name === 'append' && (ref.owner === 'java/lang/StringBuilder' || ref.owner === 'java/lang/StringBuffer')) return true
  if (ref.name === 'concat' && ref.owner === 'java/lang/String') return true
  return false
}

function isDecodeCall(classCode: ClassCode, op: Op): boolean {
  if (!JOIN_MNEMONICS.has(op.mnemonic)) return false
  const ref = memberRefOf(classCode, op)
  if (ref === undefined) return false
  return ref.owner === 'java/util/Base64' || ref.name === 'decode' || ref.name === 'getDecoder' || ref.name === 'getUrlDecoder'
}

/** Collect a `"a" + "b" + "c"` chain: literals interleaved with append calls. */
function collectSegments(classCode: ClassCode, ops: Op[]): Segment[] {
  const segments: Segment[] = []
  for (let cursor = 0; cursor < ops.length; cursor += 1) {
    const op = ops[cursor] as Op
    const first = stringConstOf(classCode, op)
    if (first === undefined) continue
    const fragments = [first]
    const offsets = [op.offset]
    let scan = cursor + 1
    let guard = 0
    while (scan < ops.length && guard < 24) {
      guard += 1
      const next = ops[scan] as Op
      if (isAppendLike(classCode, next)) {
        scan += 1
        continue
      }
      const literal = stringConstOf(classCode, next)
      if (literal !== undefined && fragments.length < 16) {
        fragments.push(literal)
        offsets.push(next.offset)
        scan += 1
        continue
      }
      break
    }
    if (fragments.length >= 2) {
      segments.push({ fragments, offsets, end: scan })
      cursor = scan - 1
      continue
    }
    // A single literal whose value is base64/hex is worth a look on its own.
    segments.push({ fragments, offsets, end: cursor + 1 })
  }
  return segments
}

/* -------------------------------------------------------------------------- */
/* report                                                                     */
/* -------------------------------------------------------------------------- */

export async function runEncryptedConstants(scan: AuditScan, _args: AuditToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const report = makeReport('encrypted-constants', scan.jarPath, '', COPYRIGHT_NOTICE)
  const decoded: DecodedConstant[] = []
  const unresolved: UnresolvedConstant[] = []
  let methodsScanned = 0
  let literalsSeen = 0

  for (const auditClass of scan.classes) {
    throwIfAborted(signal, 'The encrypted-constants scan')
    const classCode = auditClass.code
    literalsSeen += classCode.strings.length

    for (const method of classCode.methods) {
      if (method.code === undefined || method.native === true || method.abstract === true) continue
      methodsScanned += 1
      const { ops } = opsOf(classCode, method)

      // 1. Arrays: values, optional xor key, then a String constructor.
      for (let cursor = 0; cursor < ops.length; cursor += 1) {
        const op = ops[cursor] as Op
        if (op.mnemonic !== 'newarray' && !(op.mnemonic === 'anewarray' && (op.operands.includes('char') || op.operands.includes('byte')))) continue
        const fill = collectArrayFill(ops, cursor)
        if (fill === undefined) continue
        const consumer = stringCtorAfter(ops, fill.end)
        const xor = findXorKey(ops, fill.end)
        const raw = xor === undefined ? fill.values : xorValues(fill.values, xor.key)
        const text = fill.wide || consumer === 'char' ? fromCharCodes(raw) : fromBytes(raw)
        if (consumer === undefined && xor === undefined) continue
        if (text === undefined) {
          if (consumer !== undefined) {
            unresolved.push({
              entry: auditClass.entry,
              className: auditClass.name,
              method: `${method.name}${method.descriptor}`,
              reason: `char/byte array of ${fill.values.length} element(s) did not decode to printable text${xor === undefined ? '' : ` (xor key ${xor.key})`}`,
              offsets: [op.offset, ...fill.offsets].slice(0, 8),
            })
          }
          continue
        }
        decoded.push({
          entry: auditClass.entry,
          className: auditClass.name,
          method: `${method.name}${method.descriptor}`,
          technique: xor === undefined ? 'array-split' : 'array-xor',
          offsets: [op.offset, ...(xor === undefined ? [] : [xor.offset]), ...fill.offsets.slice(-2)],
          text,
          values: fill.values,
          ...(xor === undefined ? {} : { key: xor.key }),
          length: text.length,
        })
        cursor = fill.end - 1
      }

      // 2. Literal chains: split fragments, then base64 / hex.
      const segments = collectSegments(classCode, ops)
      for (const segment of segments) {
        const joined = segment.fragments.join('')
        const base64 = base64Decode(joined)
        if (base64 !== undefined) {
          const nearbyDecode = ops.slice(segment.end, segment.end + 8).some((candidate) => isDecodeCall(classCode, candidate))
          decoded.push({
            entry: auditClass.entry,
            className: auditClass.name,
            method: `${method.name}${method.descriptor}`,
            technique: segment.fragments.length > 1 ? 'base64-split' : 'base64-literal',
            offsets: segment.offsets,
            text: base64,
            fragments: segment.fragments,
            length: base64.length,
          })
          if (!nearbyDecode && segment.fragments.length > 1) {
            report.findings.push(
              finding('info', 'ENC_SEGMENTS_JOINED', `${segment.fragments.length} literal fragment(s) in ${auditClass.name}.${method.name} join into a base64 payload`, {
                file: auditClass.entry,
                suggestion: `"${clip(joined, 60)}" → "${clip(base64, 40)}"`,
              }),
            )
          }
          continue
        }
        const hex = hexDecode(joined)
        if (hex !== undefined) {
          decoded.push({
            entry: auditClass.entry,
            className: auditClass.name,
            method: `${method.name}${method.descriptor}`,
            technique: segment.fragments.length > 1 ? 'base64-split' : 'hex-literal',
            offsets: segment.offsets,
            text: hex,
            fragments: segment.fragments,
            length: hex.length,
          })
        }
      }

      // 3. A literal handed to a function this mode cannot follow: say so
      //    instead of pretending there is nothing there.
      for (const op of ops) {
        if (!isInvoke(op.mnemonic)) continue
        const ref = memberRefOf(classCode, op)
        if (ref === undefined) continue
        if (ref.name !== 'decode' && ref.name !== 'decrypt' && ref.name !== 'unscramble' && ref.name !== 'd' && ref.name !== 'a') continue
        if (ref.owner.startsWith('java/')) continue
        const previous = ops[ops.indexOf(op) - 1]
        const literal = previous === undefined ? undefined : stringConstOf(classCode, previous)
        if (literal === undefined) continue
        unresolved.push({
          entry: auditClass.entry,
          className: auditClass.name,
          method: `${method.name}${method.descriptor}`,
          reason: `literal "${clip(literal, 32)}" is passed to ${ref.owner}.${ref.name}, whose key is not a constant in this jar`,
          offsets: [previous?.offset ?? op.offset, op.offset],
        })
      }
    }
  }

  const byTechnique = new Map<string, number>()
  for (const item of decoded) byTechnique.set(item.technique, (byTechnique.get(item.technique) ?? 0) + 1)

  for (const item of decoded.slice(0, 24)) {
    const severity: ModuleFinding['severity'] = item.text === undefined ? 'info' : 'warning'
    const label =
      item.technique === 'array-xor'
        ? `character array recovered with xor key ${item.key ?? '?'}`
        : item.technique === 'array-split'
          ? 'character array recovered (no xor)'
          : item.technique === 'base64-split'
            ? 'base64 payload reassembled from split fragments'
            : item.technique === 'base64-literal'
              ? 'base64 literal decodes to text'
              : 'hex literal decodes to text'
    report.findings.push(
      finding(severity, `ENC_${item.technique.replace(/-/g, '_').toUpperCase()}`, `${label} — ${item.className}.${item.method}`, {
        file: item.entry,
        suggestion: item.text === undefined ? `offsets ${item.offsets.join(' → ')}` : `"${clip(item.text, 70)}"`,
      }),
    )
  }
  for (const item of unresolved.slice(0, 8)) {
    report.findings.push(
      finding('info', 'ENC_UNRESOLVED', `constant not recoverable: ${item.reason}`, {
        file: item.entry,
        suggestion: `${item.className}.${item.method} @${item.offsets.join('/')} — keys computed at runtime or by a VM are out of scope; nothing was unpacked`,
      }),
    )
  }
  if (decoded.length === 0 && unresolved.length === 0) {
    report.findings.push(
      finding('info', 'ENC_CLEAN', `no hidden constant recovered across ${methodsScanned} method(s) and ${literalsSeen} literal(s)`, {
        suggestion: 'Absence here means the visible constants are already in plain form, not that every string in the jar is readable.',
      }),
    )
  }

  report.summary = `${decoded.length} constant(s) recovered, ${unresolved.length} unresolved across ${methodsScanned} method(s)`
  report.data = {
    methods: methodsScanned,
    literals: literalsSeen,
    decoded: decoded.length,
    unresolved: unresolved.length,
    byTechnique: Object.fromEntries([...byTechnique.entries()].sort((left, right) => right[1] - left[1])),
    tables: [
      {
        title: 'Recovered constants',
        headers: ['technique', 'where', 'key', 'text'],
        rows: decoded.slice(0, 12).map((item) => [
          item.technique,
          `${item.className}.${item.method}`.slice(0, 40),
          item.key === undefined ? '' : String(item.key),
          item.text === undefined ? `(${item.length} chars, not printable)` : clip(item.text, 70),
        ]),
      },
      {
        title: 'Unresolved constants',
        headers: ['where', 'reason'],
        rows: unresolved.slice(0, 12).map((item) => [`${item.className}.${item.method}`.slice(0, 44), clip(item.reason, 80)]),
      },
    ],
    highlights: decoded.slice(0, 6).map((item) => ({
      label: item.technique,
      detail: `${item.className}.${item.method} → ${item.text === undefined ? '(not printable)' : clip(item.text, 48)}`,
      severity: 'warning' as const,
    })),
  }
  report.notes.push('Decoding is static: array element values, xor keys and literal fragments are all read from the instruction stream, never executed.')
  report.notes.push('A key that is computed (method call, field read, VM bytecode interpreter) stops the recovery and is listed as ENC_UNRESOLVED — this mode does not unpack classes or emulate decryptors.')
  report.notes.push('Recovered text is evidence, not proof of intent: a decoded URL in a mod may be a legitimate update endpoint.')
  report.nextSteps.push('Search the recovered text for hosts, paths and command fragments before deciding whether a constant is a risk.')
  report.nextSteps.push('Feed the method offsets into `cfg` or `interpret` when you need to see what the decrypted value is used for.')
  return finishReport(report)
}