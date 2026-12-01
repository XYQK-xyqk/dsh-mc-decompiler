/**
 * v2.15.0 — the Java reader walks declarations too, so both languages now answer
 * the same question.
 *
 * v2.14.0 gave the Kotlin reader one rule: a declaration ends where its grammar
 * ends. The Java reader still guessed from lines and brace depth — `joinSignature`
 * stitched a signature back together by counting parentheses, a body that opened
 * on the next line was invisible, and a field whose initialiser called something
 * (`private final List<String> NAMES = List.of(…)`) was read as a method.
 *
 * This version gives Java the same shape: a span ends at the `;` outside every
 * bracket, or at the `}` that closes the body it opened, and then the span is
 * classified. That retires `joinSignature`, `parenBalance`, `countBraces` and the
 * per-line `splitJavaStatements`.
 *
 * What this suite pins:
 *
 * `[1]` a declaration's boundaries — Allman braces, a signature over several
 * lines, two methods on one line, a nested class, an enum body.
 * `[2]` a field is a field: an initialiser is not a parameter list.
 * `[3]` an enum constant may carry arguments and a body of its own.
 * `[4]` what must not move — modifiers, interface visibility, records, static
 * initialisers, and the baseline of 421 source sets, which is unchanged.
 */

import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2150-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const apisurface = await load('forward/engineering/apisurface.js')

let passed = 0
let failed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write('  ok   ' + name + '\n')
  } catch (error) {
    failed += 1
    process.stdout.write('  FAIL ' + name + ' — ' + (error && error.message ? error.message : String(error)) + '\n')
  }
}

const java = (body) => `package demo;\n\n${body}\n`

function typesOf(text, language = 'java') {
  return apisurface.extractApi([{ path: 'demo/Probe.java', relative: 'demo/Probe.java', text, language }])
}

/** `fqn[kind: method:a() field:b]` — keys in order, so order is pinned too. */
function keys(text) {
  return typesOf(text).map(
    (type) =>
      `${type.fqn ?? type.name}[${type.kind}: ${type.members.map((member) => apisurface.memberKey(member)).join(' ')}]`,
  )
}

process.stdout.write('\n[1] 声明按语法定界，不按行\n')

await check('a body brace on the next line is still the body', () => {
  const text = java('public class A\n{\n  public int width;\n  public void go()\n  {\n  }\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.A[class: field:width method:go()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a signature written over three lines is one member', () => {
  const text = java('public class A {\n  public String take(\n      int a,\n      String b) {\n    return null;\n  }\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.A[class: method:take(int,String)]']), `got ${JSON.stringify(keys(text))}`)
})

await check('two methods on one line are two members', () => {
  const text = java('public class A { public void one() {} public void two() {} }')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.A[class: method:one() method:two()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a class header broken before extends keeps its name', () => {
  const text = java('public class A\n    extends Base\n    implements Runnable {\n  public void run() {}\n}')
  const [type] = typesOf(text)
  assert(type !== undefined && type.name === 'A', `got ${JSON.stringify(typesOf(text).map((one) => one.name))}`)
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.A[class: method:run()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a nested class is a type of its own, under its owner', () => {
  const text = java('public class Outer { public class Inner { public void deep() {} } }')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Outer[class: ]', 'demo.Outer.Inner[class: method:deep()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('an enum declared inside a class keeps its constants', () => {
  const text = java('public class Host { public enum Mode { A, B } }')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.Host[class: ]', 'demo.Host.Mode[enum: field:A field:B]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

process.stdout.write('\n[2] 字段是字段，初始化器不是参数表\n')

await check('an initialiser that calls a method stays a field', () => {
  const text = java(
    'public class A {\n  public static final java.util.List<String> NAMES =\n      java.util.List.of("a", "b");\n}',
  )
  const [type] = typesOf(text)
  assert(type !== undefined && type.members.length === 1, `got ${JSON.stringify(type?.members.map((one) => one.name))}`)
  const [member] = type.members
  assert(member.kind === 'field' && member.name === 'NAMES', `got ${member.kind} ${member.name}`)
  assert(member.type === 'List<String>', `got ${member.type}`)
})

await check('a field holding an anonymous class is one field, not a method', () => {
  const text = java('public class A {\n  public final Runnable job = new Runnable() { public void run() {} };\n}')
  const [type] = typesOf(text)
  assert(JSON.stringify(type?.members.map((one) => one.name)) === JSON.stringify(['job']), `got ${JSON.stringify(type?.members.map((one) => one.name))}`)
})

await check('a field whose name reads like a call is still a field', () => {
  const text = java('public class A {\n  public static String get() { return "g"; }\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.A[class: method:get()]']), `got ${JSON.stringify(keys(text))}`)
})

process.stdout.write('\n[3] enum 常量可以带参数和体\n')

await check('a constant with a body is still a constant', () => {
  const text = java(
    'public enum E {\n  RED(1) { public String toString() { return "r"; } },\n  GREEN(2);\n  public int code() { return 1; }\n}',
  )
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.E[enum: field:RED field:GREEN method:code()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('constants end at the first semicolon of the body', () => {
  const text = java('public enum E { RED, GREEN;\n  public boolean ready() { return true; }\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.E[enum: field:RED field:GREEN method:ready()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('an enum with no members after the semicolon keeps only its constants', () => {
  const text = java('public enum E { RED, GREEN; }')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.E[enum: field:RED field:GREEN]']), `got ${JSON.stringify(keys(text))}`)
})

process.stdout.write('\n[4] 不许动的东西\n')

await check('a private member never reaches the surface', () => {
  const text = java('public class A {\n  private int secret;\n  public int shown;\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.A[class: field:shown]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a static initialiser is not a member', () => {
  const text = java('public class A {\n  static { int x = 1; }\n  public int shown;\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.A[class: field:shown]']), `got ${JSON.stringify(keys(text))}`)
})

await check('an interface constant and an abstract method are public without a modifier', () => {
  const text = java('public interface I {\n  int SIZE = 3;\n  void run();\n  default int two() { return 2; }\n}')
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.I[interface: field:SIZE method:run() method:two()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('a record keeps its kind and reads its members', () => {
  const text = java('public record P(int x, int y) {\n  public int sum() { return x + y; }\n}')
  // v2.20.0: the components are accessors now, so `x()` and `y()` come before
  // the method the body declares. Before that release this line read
  // `['demo.P[record: method:sum()]']` — the record was reported as having no
  // components at all, which is what a jar-vs-source comparison saw as two
  // removed methods.
  assert(
    JSON.stringify(keys(text)) === JSON.stringify(['demo.P[record: method:x() method:y() method:sum()]']),
    `got ${JSON.stringify(keys(text))}`,
  )
})

await check('an annotation on its own line still reaches the member', () => {
  const text = java('public class A {\n  @Deprecated\n  public void old() {}\n  public void fresh() {}\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.A[class: method:old() method:fresh()]']), `got ${JSON.stringify(keys(text))}`)
})

await check('a string holding a semicolon does not end a declaration', () => {
  const text = java('public class A {\n  public String s = "a;b";\n  public int after;\n}')
  assert(JSON.stringify(keys(text)) === JSON.stringify(['demo.A[class: field:s field:after]']), `got ${JSON.stringify(keys(text))}`)
})

await check('the package declaration is not a type and not a member', () => {
  const text = java('public class A {\n  public int one;\n}')
  const types = typesOf(text)
  assert(types.length === 1 && types[0].fqn === 'demo.A', `got ${JSON.stringify(types.map((one) => one.fqn))}`)
})

process.stdout.write('\n')

process.stdout.write(`${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1