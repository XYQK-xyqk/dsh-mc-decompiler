// v2.5.0 probe — a value class inside a function type.
//
// Question: `fun takesFunction(f: (Meter) -> Unit)` — the JVM writes
// `Function1<Ldemo/Meter;Lkotlin/Unit;>`, so Meter is *boxed* there and its
// underlying type never reaches the signature. What does this reader do today,
// and does anything need to change?
//
// Read-only. Run from D:/works:  node docs/evidence/p250/probe-v250.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  extractApi,
  extractJarSurface,
  canonicalType,
  typesDiffer,
  valueClassUnderlyings,
} from '../../../lib/forward/engineering/apisurface.js'

const RULE = '-'.repeat(78)
const say = (s = '') => process.stdout.write(`${s}\n`)

/* ---------------------------------------------------------------- §0 rules */
say(RULE)
say('§0  the compiler-side rules this probe is testing against')
say(RULE)
say('  value class in a generic type argument  -> BOXED, the wrapper class is')
say('    written by name: Function1<Ldemo/Meter;Lkotlin/Unit;>  (no `int` here)')
say('  value class taken by value directly     -> INLINED: take(m: Meter) is take(int)')
say('  the two are different link targets, so `(Meter) -> Unit` vs `(Int) -> Unit`')
say('    is a real change while a change of Meter\'s own underlying type is')
say('    invisible inside a function type — the wrapper class keeps its name.')

/* ------------------------------------------------- §1 source-side reading */
const KOTLIN = {
  relative: 'demo/Api.kt',
  text: `
package demo

import kotlin.jvm.JvmInline

@JvmInline
value class Meter(val value: Int)

@JvmInline
value class Tag(val text: String)

class Api {
    val plain: String = "x"

    fun direct(m: Meter): Meter = m
    fun directNullable(m: Meter?): Meter? = m

    fun takesFunction(f: (Meter) -> Unit) {}
    fun returnsFunction(): () -> Meter = { Meter(1) }
    fun takesFunctionOfNullable(f: (Meter?) -> Unit) {}
    fun takesGenericOfFunction(list: List<(Meter) -> Unit>) {}
    fun takesExplicit(f: Function1<Meter, Unit>) {}
    fun takesReceiver(f: Meter.(Int) -> Unit) {}
    fun takesSuspend(f: suspend (Meter) -> Meter) {}
    fun takesPair(f: (Meter, Tag) -> Unit) {}
    fun takesFunctionReturningList(f: (Meter) -> List<Meter>) {}
}
`,
}

const source = extractApi([KOTLIN])
const valueClasses = valueClassUnderlyings(source)
const api = source.find((t) => t.name === 'Api')

say()
say(RULE)
say('§1  what the source reader stores, and what the comparator folds it to')
say(RULE)
say(`  value classes seen: ${[...valueClasses].map(([n, u]) => `${n}=${u}`).join(', ')}`)
for (const member of api?.members ?? []) {
  const readable = member.params.length === 0 && member.name.startsWith('get')
    ? `${member.name}(): ${member.type}`
    : `${member.name}(${member.params.join(', ')}): ${member.type}`
  const folded = canonicalType(member.type, true)
  const foldedParams = member.params.map((p) => canonicalType(p, true)).join(', ')
  const differs = folded !== member.type || foldedParams !== member.params.join(', ')
  say(`  ${differs ? '~' : ' '} ${readable}`)
  if (differs) say(`      folded: ${member.name}(${foldedParams}): ${folded}`)
}

/* ------------------------------------------------------ §2 compare matrix */
const INT = new Map([['Meter', 'Int'], ['Tag', 'String']])
const LONG = new Map([['Meter', 'Long'], ['Tag', 'String']])

const rows = [
  ['direct use, underlying Int->Long', 'Meter', 'Meter', INT, LONG, true],
  ['function type, underlying Int->Long', '(Meter) -> Unit', '(Meter) -> Unit', INT, LONG, false],
  ['function result slot, underlying Int->Long', '() -> Meter', '() -> Meter', INT, LONG, false],
  ['List<Meter>, underlying Int->Long', 'List<Meter>', 'List<Meter>', INT, LONG, false],
  ['(Meter)->Unit vs the jar spelling', '(Meter) -> Unit', 'Function1<Meter,Unit>', INT, INT, false],
  ['(Meter)->Unit vs Function1<Int,Unit>', '(Meter) -> Unit', 'Function1<Int,Unit>', INT, INT, true],
  ['(Meter)->Unit vs Function1<Integer,Unit>', '(Meter) -> Unit', 'Function1<Integer,Unit>', INT, INT, true],
  ['() -> Meter vs Function0<Meter>', '() -> Meter', 'Function0<Meter>', INT, INT, false],
  ['() -> Meter vs Function0<Int>', '() -> Meter', 'Function0<Int>', INT, INT, true],
  ['receiver is a value class', 'Meter.(Int) -> Unit', 'Function2<Meter,Int,Unit>', INT, INT, false],
  ['suspend with a value class', 'suspend (Meter) -> Meter', 'Function2<Meter,Continuation<? super Meter>,Object>', INT, INT, false],
  ['two value classes', '(Meter, Tag) -> Unit', 'Function2<Meter,Tag,Unit>', INT, INT, false],
  ['value class swapped for the other', '(Meter) -> Unit', '(Tag) -> Unit', INT, INT, true],
  ['value class vs its boxed twin', '(Meter) -> Unit', 'Function1<Meter,Unit>', INT, LONG, false],
  ['function type nested in a generic', 'List<(Meter) -> Unit>', 'List<Function1<Meter,Unit>>', INT, INT, false],
  ['nullable argument, as everywhere else', '(Meter?) -> Unit', '(Meter) -> Unit', INT, INT, false],
  ['function type argument, Int->Long', 'Function1<Meter,Unit>', 'Function1<Meter,Unit>', INT, LONG, false],
]

say()
say(RULE)
say('§2  typesDiffer, both directions, with the value-class table supplied')
say(RULE)
let misses = 0
for (const [label, left, right, oldVC, newVC, expect] of rows) {
  const forward = typesDiffer(left, right, oldVC, newVC)
  const backward = typesDiffer(right, left, newVC, oldVC)
  const ok = forward === expect && backward === expect
  if (!ok) misses += 1
  say(`  ${ok ? 'ok  ' : 'MISS'} ${label}`)
  say(`        ${left}  vs  ${right}  -> ${forward}/${backward}  expect ${expect}`)
}
say(`  ${rows.length - misses}/${rows.length} as intended`)

/* ------------------------------------------------ §3 real compiler artefacts */
const DIR = 'D:/tool/YunX-Desktop/app'
const JARS = [
  'foundation-desktop-1.7.3.jar',
  'animation-core-desktop-1.7.3.jar',
  'lifecycle-common-jvm-2.8.5.jar',
  'core-common-2.2.0.jar',
]
const VALUE_CLASSES = ['Offset', 'Dp', 'DpOffset', 'TextUnit', 'Color', 'Velocity']
const mentions = (text, name) => new RegExp(`\\b${name}\\b`).test(text)

say()
say(RULE)
say('§3  what the Kotlin compiler actually writes (real jars, no kotlinc needed)')
say(RULE)
let boxed = 0
let mangledWithFunction = 0
let mangledTotal = 0
const samples = []
for (const jar of JARS) {
  const full = path.join(DIR, jar)
  if (!fs.existsSync(full)) continue
  let surface
  try {
    surface = await extractJarSurface(full)
  } catch (error) {
    say(`  (skipped ${jar}: ${String(error)}`)
    continue
  }
  for (const type of surface) {
    for (const member of type.members) {
      const text = [...member.params, member.type].join(', ')
      if (!text.includes('Function')) continue
      const hasValueClass = VALUE_CLASSES.some((name) => mentions(text, name))
      if (hasValueClass) {
        boxed += 1
        if (samples.length < 6) samples.push(`${type.name}.${member.name}(${member.params.join(', ')}): ${member.type}`)
      }
      if (member.name.includes('-')) {
        mangledTotal += 1
        if (hasValueClass) mangledWithFunction += 1
      }
    }
  }
}

say(`  members whose signature mentions FunctionN AND a known value class: ${boxed}`)
say(`  mangled names (containing "-") with a Function in the signature: ${mangledWithFunction}`)
say(`  mangled names seen at all in these jars: ${mangledTotal}`)
for (const sample of samples) say(`    · ${sample}`)
say()
say('  The value class reaches the signature by name (`Offset`, not `long`), which is')
say('  exactly what the reader keeps. Anything else would be a false report.')
/* --------------------------------------------- §4 nested value classes, etc */
const NESTED = {
  relative: 'demo/Nested.kt',
  text: `
package demo

import kotlin.jvm.JvmInline

@JvmInline
value class Meter(val value: Int)

@JvmInline
value class Outer(val inner: Meter)

@JvmInline
value class MaybeInt(val value: Int?)

@JvmInline
value class Wrapped(val list: List<Int>)

@JvmInline
value class UserId<T>(val value: T)

class Nested {
    fun takeOuter(o: Outer) {}
    fun takeMeter(m: Meter) {}
    fun takeMaybeInt(m: MaybeInt) {}
    fun takeWrapped(w: Wrapped) {}
    fun takeUserId(u: UserId<String>) {}
}
`,
}
const nested = extractApi([NESTED])
const nestedTable = valueClassUnderlyings(nested)

say()
say(RULE)
say('§4  a value class whose underlying is another value class (or a type parameter)')
say(RULE)
say(`  table: ${[...nestedTable].map(([n, u]) => `${n}=${u}`).join(', ')}`)
const nestedRows = [
  ['single level: take(Meter) is take(int)', 'Meter', 'int', true],
  ['two levels: take(Outer) is take(int)', 'Outer', 'int', true],
  ['two levels against Integer', 'Outer', 'Integer', true],
  ['nullable underlying: take(MaybeInt)', 'MaybeInt', 'Integer', true],
  ['generic underlying: take(UserId<String>)', 'UserId<String>', 'Object', true],
  ['a list as the underlying type', 'Wrapped', 'List', true],
]
let nestedMisses = 0
for (const [label, left, right, expectSame] of nestedRows) {
  const differ = typesDiffer(left, right, nestedTable)
  const ok = differ !== expectSame
  if (!ok) nestedMisses += 1
  say(`  ${ok ? 'ok  ' : 'MISS'} ${label}`)
  say(`        ${left} vs ${right} -> differ=${differ} (want ${expectSame ? 'false' : 'true'})`)
}
say(`  ${nestedRows.length - nestedMisses}/${nestedRows.length} as intended`)

/* -------------------------------------------------- §5 the two families of gap */
const DEEP = {
  relative: 'demo/Deep.kt',
  text: `
package demo

import kotlin.jvm.JvmInline

@JvmInline
value class Meter(val value: Int)

@JvmInline
value class Outer(val inner: Meter)

@JvmInline
value class UserId<T>(val value: T)

@JvmInline
value class Bounded<T : Number>(val value: T)

class Deep {
    fun takeOuter(o: Outer) {}
    fun takeMeter(m: Meter) {}
    fun takeUserId(u: UserId<String>) {}
    fun takeBounded(b: Bounded<Int>) {}
}
`,
}
const deep = extractApi([DEEP])
const deepTable = valueClassUnderlyings(deep)
const deepApi = deep.find((t) => t.name === 'Deep')

say()
say(RULE)
say('§5  what the bytes say versus what the reader says')
say(RULE)
say(`  table: ${[...deepTable].map(([n, u]) => `${n}=${u}`).join(', ')}`)
for (const member of deepApi?.members ?? []) {
  say(`  ${member.name}(${member.params.join(', ')}): ${member.type}`)
}
const deepRows = [
  ['Outer vs int (both are `int` in bytecode)', 'Outer', 'int', false],
  ['Outer vs Meter (both are `int` in bytecode)', 'Outer', 'Meter', false],
  ['Outer vs Integer (wrapper on the jar side)', 'Outer', 'Integer', true],
  ['UserId<String> vs Object (erased to Object)', 'UserId<String>', 'Object', false],
  ['UserId<String> vs UserId<Int> (same erase)', 'UserId<String>', 'UserId<Int>', false],
  ['UserId<String> vs String (different erase)', 'UserId<String>', 'String', true],
  ['Bounded<Int> vs Number (upper bound erases to Number)', 'Bounded<Int>', 'Number', false],
]
let deepMisses = 0
for (const [label, left, right, wantDiffer] of deepRows) {
  const differ = typesDiffer(left, right, deepTable)
  const ok = differ === wantDiffer
  if (!ok) deepMisses += 1
  say(`  ${ok ? 'ok  ' : 'MISS'} ${label}`)
  say(`        ${left} vs ${right} -> differ=${differ} (want ${wantDiffer})`)
}
say(`  ${deepRows.length - deepMisses}/${deepRows.length} as intended`)

/* ---------------------------------- §6 nullable over a reference-type underlying */
const NULLABLE = {
  relative: 'demo/Nul.kt',
  text: `
package demo

import kotlin.jvm.JvmInline

@JvmInline
value class StrId(val value: String)

@JvmInline
value class Meter(val value: Int)

@JvmInline
value class MaybeInt(val value: Int?)

class Nul {
    fun takeStr(s: StrId) {}
    fun takeStrNullable(s: StrId?) {}
    fun takeMeterNullable(m: Meter?) {}
    fun takeMaybeIntNullable(m: MaybeInt?) {}
}
`,
}
const nul = extractApi([NULLABLE])
const nulTable = valueClassUnderlyings(nul)

say()
say(RULE)
say('§6  a nullable value class: wrapper only when the representation is a primitive')
say(RULE)
say(`  table: ${[...nulTable].map(([n, u]) => `${n}=${u}`).join(', ')}`)
const nulRows = [
  ['StrId (underlying String) is take(String)', 'StrId', 'String', false],
  ['StrId? is also String — the reference holds null', 'StrId?', 'String', false],
  ['Meter? is the wrapper Meter, not int', 'Meter?', 'int', true],
  ['Meter? is the wrapper Meter, not boxed Int', 'Meter?', 'Integer', true],
  ['MaybeInt? against its own wrapper (both sides fold)', 'MaybeInt?', 'MaybeInt', true],
]
let nulMisses = 0
for (const [label, left, right, wantDiffer] of nulRows) {
  const differ = typesDiffer(left, right, nulTable)
  const ok = differ === wantDiffer
  if (!ok) nulMisses += 1
  say(`  ${ok ? 'ok  ' : 'MISS'} ${label}`)
  say(`        ${left} vs ${right} -> differ=${differ} (want ${wantDiffer})`)
}
say(`  ${nulRows.length - nulMisses}/${nulRows.length} as intended`)
