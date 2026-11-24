/**
 * `branch-tests` — boundary tests derived from the branches that already exist.
 *
 * The generated test does not pretend to know your intent. It takes every
 * comparison, null check, string equality and switch arm it can see, derives the
 * *boundary triple* around it (just below / exactly at / just above), and calls the
 * real method reflectively with those inputs.
 *
 * That buys one specific regression net: a refactor that starts throwing on an
 * off-by-one input fails a test instead of a player's tick handler. Assertions
 * about return values are left as TODO — only you know what "correct" is.
 */

import { join } from 'node:path'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { normalizeSlashes, packageToPath, pathExists, readTextFileSafe, writeGenerated } from './util.js'
import { walkFiles } from '../toolkit/javasource.js'
import type { ForwardToolArgs } from './schema.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

interface Param {
  name: string
  type: string
}

interface Condition {
  /** Human label, e.g. "count > 10". */
  label: string
  param?: string
  /** Values to try for `param`, in order. */
  values: string[]
}

interface MethodUnderTest {
  name: string
  params: Param[]
  conditions: Condition[]
}

const DEFAULT_BY_TYPE: Record<string, string> = {
  int: '0',
  Integer: '0',
  long: '0L',
  Long: '0L',
  short: '(short) 0',
  byte: '(byte) 0',
  double: '0.0',
  Double: '0.0',
  float: '0.0f',
  Float: '0.0f',
  boolean: 'false',
  Boolean: 'false',
  char: `'a'`,
  Character: `'a'`,
  String: '""',
}

function defaultFor(type: string): string | undefined {
  const clean = type.replace(/<.*>/, '').trim()
  if (DEFAULT_BY_TYPE[clean] !== undefined) return DEFAULT_BY_TYPE[clean]
  return undefined
}

function literalFor(type: string, value: number | string): string | undefined {
  const clean = type.replace(/<.*>/, '').trim()
  if (clean === 'String') return JSON.stringify(String(value))
  if (clean === 'char' || clean === 'Character') return `'${String(value).slice(0, 1) || 'a'}'`
  if (clean === 'boolean' || clean === 'Boolean') return value === 1 ? 'true' : 'false'
  if (clean === 'long' || clean === 'Long') return `${String(value)}L`
  if (clean === 'double' || clean === 'Double') return `${String(value)}.0`
  if (clean === 'float' || clean === 'Float') return `${String(value)}.0f`
  if (clean === 'short') return `(short) ${String(value)}`
  if (clean === 'byte') return `(byte) ${String(value)}`
  if (clean === 'int' || clean === 'Integer') return String(value)
  return undefined
}

/** Parse `Type name` pairs out of a parameter list. */
export function parseParams(raw: string): Param[] {
  const params: Param[] = []
  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (trimmed === '') continue
    const match = /^(?:final\s+)?([\w$.<>\[\], ?]+?)\s+([A-Za-z_$][\w$]*)$/.exec(trimmed.replace(/@\w+(?:\([^)]*\))?\s*/g, ''))
    if (match === null) continue
    params.push({ type: (match[1] ?? '').trim(), name: match[2] ?? '' })
  }
  return params
}

const METHOD_DECL = /(?:^|\n)[ \t]*(?:(?:public|protected|private|static|final|synchronized|default)[ \t]+)*(?:[\w$.<>\[\], ?]+?)[ \t]+([A-Za-z_$][\w$]*)[ \t]*\(([^)]*)\)[ \t]*(?:throws[^{]*)?\{/g

/** Find conditions in one method body and turn them into boundary inputs. */
export function deriveConditions(body: string, params: Param[]): Condition[] {
  const conditions: Condition[] = []
  const known = new Map(params.map((param) => [param.name, param.type]))

  // Numeric comparison: `count > 10`, `size <= 0`, `rate != 1.5`
  const numeric = /([A-Za-z_$][\w$]*)\s*(>=|<=|==|!=|>|<)\s*(-?\d+(?:\.\d+)?)/g
  for (const match of body.matchAll(numeric)) {
    const name = match[1] ?? ''
    const operator = match[2] ?? '>'
    const bound = Number.parseFloat(match[3] ?? '0')
    const type = known.get(name)
    if (type === undefined) continue
    const below = literalFor(type, bound - 1)
    const at = literalFor(type, bound)
    const above = literalFor(type, bound + 1)
    if (below === undefined || at === undefined || above === undefined) continue
    const values = operator === '==' || operator === '!=' ? [at, above] : [below, at, above]
    conditions.push({ label: `${name} ${operator} ${String(bound)}`, param: name, values })
  }

  // Null check: `value == null` / `value != null`
  for (const match of body.matchAll(/([A-Za-z_$][\w$]*)\s*(==|!=)\s*null/g)) {
    const name = match[1] ?? ''
    if (!known.has(name)) continue
    conditions.push({ label: `${name} ${match[2] ?? '=='} null`, param: name, values: ['null', '(Object) new Object()'] })
  }

  // String equality: `mode.equals("fast")` / `"fast".equals(mode)`
  for (const match of body.matchAll(/([A-Za-z_$][\w$]*)\s*\.\s*equals\s*\(\s*"([^"]*)"\s*\)/g)) {
    const name = match[1] ?? ''
    if (known.get(name) !== 'String') continue
    const value = match[2] ?? ''
    conditions.push({ label: `${name}.equals("${value}")`, param: name, values: [JSON.stringify(value), JSON.stringify(`${value}_other`)] })
  }

  // Switch arms: every case label plus one value no arm matches.
  const switchBody = /switch\s*\(([^)]*)\)\s*\{([\s\S]*?)\n[ \t]*\}/.exec(body)
  if (switchBody !== null) {
    const scrutinee = (switchBody[1] ?? '').trim()
    const type = known.get(scrutinee)
    const cases: string[] = []
    for (const arm of (switchBody[2] ?? '').matchAll(/case\s+([^:]+):/g)) {
      const raw = (arm[1] ?? '').trim()
      const quoted = /^"(.*)"$/.exec(raw)
      const numericArm = Number.parseFloat(raw)
      if (quoted !== null && type === 'String') cases.push(JSON.stringify(quoted[1] ?? ''))
      else if (Number.isFinite(numericArm) && type !== undefined) {
        const value = literalFor(type, numericArm)
        if (value !== undefined) cases.push(value)
      }
    }
    if (cases.length > 0 && type !== undefined) {
      const fallback = type === 'String' ? JSON.stringify('__no_arm__') : literalFor(type, 999)
      if (fallback !== undefined) cases.push(fallback)
      conditions.push({ label: `switch ${scrutinee} (${cases.length} arms)`, param: scrutinee, values: [...new Set(cases)] })
    }
  }

  // Boolean parameter: both sides, because a flag that is only ever true in tests is a lie.
  for (const param of params) {
    if (param.type !== 'boolean' && param.type !== 'Boolean') continue
    if (conditions.some((condition) => condition.param === param.name)) continue
    conditions.push({ label: `${param.name} flag`, param: param.name, values: ['true', 'false'] })
  }

  return conditions.slice(0, 6)
}

export function findMethods(text: string): Array<MethodUnderTest & { start: number }> {
  const methods: Array<MethodUnderTest & { start: number }> = []
  for (const match of text.matchAll(METHOD_DECL)) {
    const name = match[1] ?? ''
    if (name === 'if' || name === 'for' || name === 'while' || name === 'switch' || name === 'catch') continue
    const params = parseParams(match[2] ?? '')
    const open = match.index + match[0].length - 1
    const body = sliceBody(text, open)
    const conditions = deriveConditions(body, params)
    if (conditions.length === 0) continue
    methods.push({ name, params, conditions, start: match.index })
  }
  return methods
}

function sliceBody(text: string, openBrace: number): string {
  let depth = 0
  for (let index = openBrace; index < text.length; index += 1) {
    const character = text[index]
    if (character === '{') depth += 1
    else if (character === '}') {
      depth -= 1
      if (depth === 0) return text.slice(openBrace + 1, index)
    }
  }
  return text.slice(openBrace + 1)
}

function testSource(pkg: string, className: string, methods: MethodUnderTest[]): string {
  const lines: string[] = []
  lines.push(`package ${pkg};`)
  lines.push('')
  lines.push('import java.lang.reflect.Constructor;')
  lines.push('import java.lang.reflect.Method;')
  lines.push('import java.util.stream.Stream;')
  lines.push('')
  lines.push('import org.junit.jupiter.api.Assumptions;')
  lines.push('import org.junit.jupiter.api.DisplayName;')
  lines.push('import org.junit.jupiter.params.ParameterizedTest;')
  lines.push('import org.junit.jupiter.params.provider.Arguments;')
  lines.push('import org.junit.jupiter.params.provider.MethodSource;')
  lines.push('')
  lines.push('import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;')
  lines.push('')
  lines.push('/**')
  lines.push(` * Boundary cases for {@link ${className}}, derived by mc_mod_forward mode="branch-tests".`)
  lines.push(' *')
  lines.push(' * <p>Each case is a real input taken from a branch in the source: just below, exactly at and')
  lines.push(' * just above the compared value. The assertion is deliberately weak — the method may not')
  lines.push(' * throw. Filling in {@code // TODO} with the expected value is the part only you can do.')
  lines.push(' */')
  lines.push(`class ${className}BranchTest {`)
  lines.push('')
  {
    lines.push('    private static Object instance;')
    lines.push('')
    lines.push(`    private static synchronized Object instance() {`)
    lines.push(`        if (instance == null) {`)
    lines.push(`            try {`)
    lines.push(`                Constructor<${className}> constructor = ${className}.class.getDeclaredConstructor();`)
    lines.push('                constructor.setAccessible(true);')
    lines.push('                instance = constructor.newInstance();')
    lines.push('            } catch (ReflectiveOperationException error) {')
    lines.push('                Assumptions.abort("no accessible no-arg constructor for ' + className + '");')
    lines.push('            }')
    lines.push('        }')
    lines.push('        return instance;')
    lines.push('    }')
    lines.push('')
  }
  lines.push('    private static Object invoke(String name, Class<?>[] types, Object[] args) throws Throwable {')
  lines.push(`        Method method = ${className}.class.getDeclaredMethod(name, types);`)
  lines.push('        method.setAccessible(true);')
  lines.push('        Object target = java.lang.reflect.Modifier.isStatic(method.getModifiers()) ? null : instance();')
  lines.push(`        try {`)
  lines.push(`            return method.invoke(target, args);`)
  lines.push('        } catch (java.lang.reflect.InvocationTargetException error) {')
  lines.push('            throw error.getCause() == null ? error : error.getCause();')
  lines.push('        }')
  lines.push('    }')
  lines.push('')
  for (const method of methods) {
    const provider = `${method.name}Cases`
    lines.push(`    static Stream<Arguments> ${provider}() {`)
    lines.push('        return Stream.of(')
    const rows: string[] = []
    for (const condition of method.conditions) {
      for (const value of condition.values) {
        const args = method.params.map((param) => {
          if (param.name === condition.param) return value
          return defaultFor(param.type) ?? 'null'
        })
        const types = method.params.map((param) => classLiteralFor(param.type))
        rows.push(`                Arguments.of(${JSON.stringify(`${method.name} — ${condition.label} = ${value}`)}, new Class<?>[] { ${types.join(', ')} }, new Object[] { ${args.join(', ')} })`)
      }
    }
    lines.push(rows.join(',\n'))
    lines.push('        );')
    lines.push('    }')
    lines.push('')
    lines.push(`    @ParameterizedTest(name = "{0}")`)
    lines.push(`    @MethodSource("${provider}")`)
    lines.push(`    @DisplayName("${className}#${method.name} boundaries")`)
    lines.push(`    void ${method.name}Boundaries(String label, Class<?>[] types, Object[] args) {`)
    lines.push('        assertDoesNotThrow(() -> invoke(' + JSON.stringify(method.name) + ', types, args), label);')
    lines.push('        // TODO: assert the value, not just the absence of a throw.')
    lines.push('    }')
    lines.push('')
  }
  lines.push('}')
  lines.push('')
  return lines.join('\n')
}

function classLiteralFor(type: string): string {
  const clean = type.replace(/<.*>/, '').trim()
  switch (clean) {
    case 'int':
      return 'int.class'
    case 'long':
      return 'long.class'
    case 'short':
      return 'short.class'
    case 'byte':
      return 'byte.class'
    case 'char':
      return 'char.class'
    case 'boolean':
      return 'boolean.class'
    case 'double':
      return 'double.class'
    case 'float':
      return 'float.class'
    case 'Integer':
      return 'Integer.class'
    case 'Long':
      return 'Long.class'
    case 'Double':
      return 'Double.class'
    case 'Float':
      return 'Float.class'
    case 'Boolean':
      return 'Boolean.class'
    case 'Character':
      return 'Character.class'
    case 'String':
      return 'String.class'
    default:
      return 'Object.class'
  }
}

const PACKAGE_DECL = /^\s*package\s+([\w.]+)\s*;/m

export async function runBranchTests(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const root = args.root
  const report = makeReport('branch-tests', root, '', COPYRIGHT_NOTICE)
  const files = (await walkFiles(root, (relative) => relative.endsWith('.java') && !/[\\/](?:build|out|target)[\\/]/.test(relative) && !/[\\/]src[\\/]test[\\/]/.test(relative), { maxFiles: args.maxFiles, signal })).map(normalizeSlashes)
  if (files.length === 0) {
    report.findings.push(finding('error', 'BRANCH_NO_SOURCES', 'no main Java source under this root', { suggestion: 'Point root at the mod project that contains src/main/java.' }))
    report.summary = 'no sources'
    report.data = { classes: 0, methods: 0, cases: 0, files: 0, tables: [] }
    return finishReport(report)
  }

  const written: Array<{ className: string; file: string; methods: number; cases: number }> = []
  const skipped: string[] = []
  for (const relative of files) {
    if (signal?.aborted === true) break
    if (args.className !== undefined && !relative.includes(args.className)) continue
    const text = await readTextFileSafe(join(root, relative))
    if (text === null) continue
    const className = relative.replace(/\\/g, '/').split('/').pop()?.replace(/\.java$/, '') ?? ''
    if (className === '' || /^(?:package-info|module-info)$/.test(className)) continue
    const methods = findMethods(text)
    if (methods.length === 0) {
      skipped.push(relative)
      continue
    }
    const pkgMatch = PACKAGE_DECL.exec(text)
    const pkg = pkgMatch?.[1] ?? ''
    const source = testSource(pkg, className, methods.slice(0, 6))
    // Tests belong under src/test/java, so the path cannot come from javaSourcePath
    // (which always builds src/main/java).
    const target = join(root, 'src', 'test', 'java', packageToPath(pkg), `${className}BranchTest.java`)
    // `skipped` from writeGenerated means plan mode; only a real file on disk is a conflict.
    if ((await pathExists(target)) && args.overwrite !== true) {
      report.findings.push(finding('warning', 'BRANCH_FILE_EXISTS', `left the existing test alone: ${target}`, {
        file: target,
        suggestion: 'Pass overwrite: true to regenerate it, or delete the stale test first.',
      }))
      continue
    }
    const outcome = await writeGenerated(target, source, { dryRun: args.dryRun, overwrite: args.overwrite })
    if (outcome.action !== 'unchanged') {
      report.files.push(outcome)
      const cases = methods.slice(0, 6).reduce((total, method) => total + method.conditions.reduce((sum, condition) => sum + condition.values.length, 0), 0)
      written.push({ className, file: target, methods: Math.min(6, methods.length), cases })
    }
  }

  if (written.length === 0) {
    report.findings.push(finding('info', 'BRANCH_NO_METHODS', `no method with a branch was found (${skipped.length} file(s) had none)`, {
      suggestion: 'Pure setters and getters have no boundary; widen className to reach classes with real conditions.',
    }))
  } else {
    report.findings.push(finding('info', 'BRANCH_TESTS_GENERATED', `${written.length} test class(es) covering ${written.reduce((total, entry) => total + entry.cases, 0)} boundary case(s)`, {
      suggestion: 'Replace the // TODO in each test with the expected value — that is the only part that knows your intent.',
    }))
  }

  const totalCases = written.reduce((total, entry) => total + entry.cases, 0)
  report.summary = `${written.length} test class(es), ${totalCases} boundary case(s) ${args.dryRun ? '(plan)' : 'written'}`
  report.data = {
    classes: written.length,
    methods: written.reduce((total, entry) => total + entry.methods, 0),
    cases: totalCases,
    files: report.files.length,
    tables: [
      { title: 'Test classes', headers: ['class', 'methods', 'cases'], rows: written.slice(0, 12).map((entry) => [entry.className, String(entry.methods), String(entry.cases)]) },
      { title: 'Files without a branch', headers: ['file'], rows: skipped.slice(0, 8).map((file) => [file]) },
    ],
  }
  report.nextSteps.push('The generated assertion only proves "does not throw": the boundary that returns a wrong value still passes until you fill in the TODO.')
  report.nextSteps.push('Run `./gradlew test` before trusting the output — a reflective invoke on a record or an inner class may need a different constructor.')
  return finishReport(report)
}