/**
 * `api-compat` — what a consumer compiled against the old tree stops being able
 * to link against after the new one.
 *
 * "Breaking" is a narrow, mechanical definition here: something public or
 * protected disappeared, changed its shape, or lost visibility. New members are
 * additive and are reported as info, because they never break an existing call
 * site (they can break implementors of an interface, which is called out
 * separately).
 */

import path from 'node:path'

import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { makeReport, type ModuleFinding, type ModuleReport } from '../../common/module.js'
import { DecompileError } from '../../core/errors.js'
import type { ForwardToolArgs } from '../schema.js'
import { pathExists, writeGenerated } from '../util.js'
import {
  ambiguousFallbacks,
  extractApi,
  extractJarSurface,
  isExported,
  matchMember,
  memberKey,
  typesDiffer,
  valueClassUnderlyings,
  type ApiMember,
  type ApiType,
} from './apisurface.js'
import { engineeringContext, finding, finishEngineering, projectSources } from './shared.js'

/**
 * The nullability a Kotlin declaration lost, if it lost one.
 *
 * `String?` and `String` are one descriptor, so nothing else in this file can see
 * the change; both sides have to be Kotlin sources for the mark to exist at all,
 * which is why a jar side never reports one. The comparison is on the base type
 * after the marks are removed: a narrowing is the same base type, one `?` fewer.
 */
function nullabilityNarrowed(old: ApiMember, current: ApiMember): string | undefined {
  const before = old.nullability
  const after = current.nullability
  // Both sides must have said something. A jar side reports no marks at all, and
  // a function with a body-typed result says nothing either — reading silence as
  // "not nullable" would report every such pair as narrowed.
  if (before === undefined || after === undefined) return undefined
  const shaped = (type: string): string => type.replace(/\?/g, '').trim()
  if (before.type === true && after.type === false && shaped(old.type) === shaped(current.type)) {
    return old.kind === 'field'
      ? `type ${old.type}? → ${current.type}`
      : `returns ${old.type}? → ${current.type}`
  }
  const limit = Math.min(before.params?.length ?? 0, after.params?.length ?? 0, old.params.length, current.params.length)
  for (let index = 0; index < limit; index += 1) {
    if (before.params?.[index] !== true || after.params?.[index] !== false) continue
    const oldType = old.params[index] as string
    const newType = current.params[index] as string
    if (shaped(oldType) !== shaped(newType)) continue
    return `parameter ${index + 1} ${oldType}? → ${newType}`
  }
  return undefined
}

interface Breaking {
  type: string
  member: string
  change: string
  severity: 'error' | 'warning'
}

export async function runApiCompat(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const context = await engineeringContext(args)
  const report = makeReport('api-compat', context.root, '', COPYRIGHT_NOTICE)

  if (args.compareWith === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'api-compat needs `compareTarget`: the older source tree to compare against', {
      hint: 'Pass `compareTarget` as the path to a checkout of the previous release (its `src/main/java` is read).',
    })
  }
  const compareRoot = path.resolve(args.cwd, args.compareWith)
  if (!(await pathExists(compareRoot))) {
    throw new DecompileError('E_BAD_ARGUMENT', `compareTarget does not exist: ${compareRoot}`, {
      hint: 'Pass the previous release: either a source checkout or its compiled jar.',
    })
  }

  // A published jar is what consumers actually linked against, so it is the most
  // faithful "older" side; a source checkout is read exactly as it always was.
  const compareIsJar = /\.jar$/i.test(compareRoot)

  const currentSources = await projectSources(context.root, args.maxFiles, signal)
  const currentRead = extractApi(currentSources)
  const currentTypes = new Map(currentRead.map((type) => [type.fqn, type]))

  let oldTypes: ApiType[]
  if (compareIsJar) {
    oldTypes = await extractJarSurface(compareRoot)
    report.notes.push(
      'The older side was read from a compiled jar: its members are exactly what a compiled consumer linked against.',
    )
    report.notes.push(
      'A jar side is read from bytecode: synthetic and bridge members are compiler scaffolding and stay out of it, and a descriptor that cannot be named is left empty rather than guessed.',
    )
  } else {
    const oldSources = await projectSources(compareRoot, args.maxFiles, signal)
    if (oldSources.length === 0) {
      report.findings.push(
        finding('warning', 'API_NO_OLD_SOURCES', `no Java sources under ${path.join(compareRoot, 'src/main/java')}`, {
          suggestion: 'Point `compareTarget` at a source checkout or at the release jar.',
        }),
      )
      report.summary = 'no sources to compare'
      return finishEngineering(report, args)
    }
    oldTypes = extractApi(oldSources)
  }
  // A value class stands for its underlying type at every call site that takes it
  // by value, so the two spellings have to compare equal. Each side keeps its own
  // table: a value class whose body changed folds to two different types, which is
  // exactly the change worth reporting.
  const currentValueClasses = valueClassUnderlyings(currentRead)
  const oldValueClasses = valueClassUnderlyings(oldTypes)

  const breaking: Breaking[] = []
  const added: string[] = []
  // A `const val` is inlined into every compiled call site, so a changed value
  // reaches new code only. That is a behaviour change, not a link error: it is
  // listed on its own instead of counting as breaking.
  const constants: { type: string; member: string; change: string }[] = []
  const findings: ModuleFinding[] = []

  for (const oldType of oldTypes) {
    if (signal?.aborted === true) break
    if (!isExported(oldType)) continue
    const currentType = currentTypes.get(oldType.fqn)
    if (currentType === undefined) {
      // A typealias is erased before anything links: a class's members are
      // read expanded, so a caller never references the alias by name. Moving an
      // alias is therefore a source-level rename (the Kotlin file that used it
      // stops compiling) rather than a link error, and it is listed as a warning
      // instead of counted as breaking — which is also what a jar-side comparison
      // sees, since no jar records an alias at all.
      if (oldType.kind === 'typealias') {
        findings.push(
          finding('warning', 'API_TYPEALIAS_REMOVED', `${oldType.fqn} is no longer declared`, {
            file: oldType.relative,
            line: oldType.line,
            suggestion:
              'An alias is erased at compile time, so nothing that already compiled breaks. Redeclare it if Kotlin sources reference it by this name.',
          }),
        )
        continue
      }
      breaking.push({ type: oldType.fqn, member: '', change: 'type removed', severity: 'error' })
      findings.push(
        finding('error', 'API_TYPE_REMOVED', `${oldType.fqn} was removed`, {
          file: oldType.relative,
          line: oldType.line,
          suggestion: 'Keep the type (deprecated is fine) or bump the major version.',
        }),
      )
      continue
    }
    if (currentType.kind !== oldType.kind) {
      breaking.push({ type: oldType.fqn, member: '', change: `${oldType.kind} became ${currentType.kind}`, severity: 'error' })
      findings.push(
        finding('error', 'API_TYPE_KIND_CHANGED', `${oldType.fqn} changed from ${oldType.kind} to ${currentType.kind}`, {
          file: currentType.relative,
          line: currentType.line,
        }),
      )
    }
    if (oldType.visibility === 'public' && currentType.visibility !== 'public') {
      breaking.push({ type: oldType.fqn, member: '', change: `visibility ${currentType.visibility}`, severity: 'error' })
      findings.push(
        finding('error', 'API_TYPE_VISIBILITY_REDUCED', `${oldType.fqn} is no longer public`, {
          file: currentType.relative,
          line: currentType.line,
        }),
      )
    }

    const currentMembers = new Map(currentType.members.map((member) => [memberKey(member), member]))
    const oldMembers = new Map(oldType.members.map((member) => [memberKey(member), member]))
    const matched = new Set<string>()
    const blocked = ambiguousFallbacks(oldMembers, currentMembers, oldValueClasses, currentValueClasses)
    for (const [key, oldMember] of oldMembers) {
      const currentMember = blocked.has(key) ? undefined : matchMember(currentMembers, oldMember, oldValueClasses, currentValueClasses)
      if (currentMember === undefined) {
        breaking.push({ type: oldType.fqn, member: key, change: 'removed', severity: 'error' })
        findings.push(
          finding('error', 'API_MEMBER_REMOVED', `${oldType.fqn} lost ${oldMember.text}`, {
            file: currentType.relative,
            line: oldMember.line,
            suggestion: 'Keep the old signature as a deprecated overload that delegates to the new one.',
          }),
        )
        continue
      }
      matched.add(memberKey(currentMember))
      if (oldMember.kind === 'method' && typesDiffer(oldMember.type, currentMember.type, oldValueClasses, currentValueClasses)) {
        const change = `returns ${oldMember.type} → ${currentMember.type}`
        breaking.push({ type: oldType.fqn, member: key, change, severity: 'error' })
        findings.push(
          finding('error', 'API_RETURN_CHANGED', `${oldType.fqn}.${oldMember.name} ${change}`, {
            file: currentType.relative,
            line: currentMember.line,
            suggestion: 'Binary-incompatible: the descriptor changed. Add a new method and deprecate the old one.',
          }),
        )
      }
      if (oldMember.kind === 'field' && typesDiffer(oldMember.type, currentMember.type, oldValueClasses, currentValueClasses)) {
        const change = `type ${oldMember.type} → ${currentMember.type}`
        breaking.push({ type: oldType.fqn, member: key, change, severity: 'error' })
        findings.push(
          finding('error', 'API_FIELD_TYPE_CHANGED', `${oldType.fqn}.${oldMember.name} ${change}`, {
            file: currentType.relative,
            line: currentMember.line,
          }),
        )
      }
      // Kotlin's `String?` and `String` share one descriptor, so a narrowed
      // nullability is invisible to every check above — and it breaks callers:
      // they were written against a nullable result, or allowed to pass null.
      // Only a source carries the mark, so this needs both sides to have one. A
      // jar side has none, and "unknown" is not "narrowed".
      const narrowed = nullabilityNarrowed(oldMember, currentMember)
      if (narrowed !== undefined) {
        findings.push(
          finding('warning', 'API_NULLABILITY_NARROWED', `${oldType.fqn}.${oldMember.name} ${narrowed}`, {
            file: currentType.relative,
            line: currentMember.line,
            suggestion:
              'Kotlin callers compiled against the nullable type may pass or expect null. Keep the `?` and reject null inside the body, or announce it as a major change.',
          }),
        )
      }
      if (
        oldMember.kind === 'field' &&
        oldMember.value !== undefined &&
        currentMember.value !== undefined &&
        oldMember.value !== currentMember.value
      ) {
        const change = `value ${oldMember.value} → ${currentMember.value}`
        constants.push({ type: oldType.fqn, member: key, change })
        findings.push(
          finding('warning', 'API_CONSTANT_VALUE_CHANGED', `${oldType.fqn}.${oldMember.name} ${change}`, {
            file: currentType.relative,
            line: currentMember.line,
            suggestion:
              'A `const val` is inlined into every compiled call site, so old callers keep the old value until they are recompiled. Announce the change; do not ship it as a silent patch.',
          }),
        )
      }
    }

    for (const [key, currentMember] of currentMembers) {
      if (oldMembers.has(key) || matched.has(key)) continue
      added.push(`${oldType.fqn}#${key}`)
      if (oldType.kind === 'interface' && currentMember.kind === 'method' && !currentMember.modifiers.includes('default') && !currentMember.modifiers.includes('static')) {
        breaking.push({ type: oldType.fqn, member: key, change: 'abstract method added', severity: 'error' })
        findings.push(
          finding('error', 'API_ABSTRACT_METHOD_ADDED', `${oldType.fqn} gained abstract method ${currentMember.text}`, {
            file: currentType.relative,
            line: currentMember.line,
            suggestion: 'Every external implementor now fails to compile: give it a `default` body instead.',
          }),
        )
      }
    }

    for (const oldSuper of oldType.supertypes) {
      if (currentType.supertypes.includes(oldSuper)) continue
      breaking.push({ type: oldType.fqn, member: `extends ${oldSuper}`, change: 'supertype removed', severity: 'warning' })
      findings.push(
        finding('warning', 'API_SUPERTYPE_REMOVED', `${oldType.fqn} no longer extends ${oldSuper}`, {
          file: currentType.relative,
          line: currentType.line,
        }),
      )
    }
  }

  report.findings.push(...findings.slice(0, 200))
  const errors = breaking.filter((entry) => entry.severity === 'error').length
  report.summary = `${breaking.length} breaking change(s) (${errors} hard), ${added.length} addition(s), ${oldTypes.length} → ${currentTypes.size} exported type(s)`
  if (breaking.length === 0) {
    report.findings.push(
      finding('info', 'API_COMPAT_CLEAN', `no breaking change found across ${oldTypes.length} exported type(s)`, {
        suggestion: 'A patch or minor bump is defensible; see the semver mode for the recommendation.',
      }),
    )
  }
  report.notes.push(
    'Breaking means: removed, reshaped (descriptor changed) or visibility reduced — the things that stop an existing call site from linking.',
    'Annotations are dropped: reordering or adding one does not register as a change.',
    'Constructors, enum constants and multi-line signatures are read only when they fit the single-line declaration form.',
    'On Kotlin sources a `typealias` is resolved to the type it stands for — in the same file, the same package, through an explicit `import`, through a `.*` import that is the only one offering the name, or when it is written out with its own package qualifier (`demo.types.RegistryRef`), which then names that package alone and ignores imports — `@JvmStatic` (and `const` / `@JvmField`) is also reported on the enclosing type, and an expression body is read for its return type when the body is a literal or a constructor call.',
    'A type this reader could not see is empty, and an empty type is never reported as a change: unknown is not different.',
    'Nullability is not part of a JVM descriptor: a Kotlin `String?`, a Kotlin `String` and a Java platform type read as one type, so a change that only adds or removes the mark is not reported.',
    'A top-level Kotlin declaration is read on the facade class its file compiles to (`Utils.kt` -> `UtilsKt`, `@file:JvmName` renames it) as a static member, and a `when` or `if` body is read only when every branch settles the same type.',
    'The receiver of a Kotlin extension function is read as its first parameter, because that is the descriptor a Java caller links against (`fun Block.reset(n: Int)` is `reset(Block, int)`); a signature that matches only after that is taken as the same member, unless two old members would land on one current member — then both are reported removed rather than guessing.',
    'Types are compared across languages through a fixed table (`int`/`Integer`/`Int`, `void`/`Void`/`Unit`, `Any`/`Object`), so a Java-only signature that switches between a primitive and its box is not reported. An array is compared by its shape: `ByteArray` is `byte[]`, `Array<String>` is `String[]`, `IntArray` is `int[]` while `Array<Int>` is `Integer[]` and a vararg is an array — so two spellings of one descriptor are not reported, and a primitive array never collapses onto its boxed counterpart. A generic argument is compared (`List<String>` is not `List`), while a raw type and a wildcard accept any parameterisation and a type parameter is unknown. A variance is compared by the bound it compiles to: a Kotlin `List<out Foo>` and a Java `List<? extends Foo>` are one argument, and so are `List<in Foo>` and `List<? super Foo>`, while flipping the direction or moving the bound is reported. One side projected and the other plain is not reported, because a Kotlin `List<Foo>` reaches the JVM as `List<? extends Foo>` and calling that a change would mark every Kotlin upgrade breaking. `?` is kept for the spellings that carry no bound at all — a star projection (`List<*>`), an unbounded wildcard (`List<?>`), an `out` projection of `Any?` and an `in` projection of `Nothing` — and `?` accepts any argument, so none of them is ever the reason a change is reported. A projection on an array element is dropped rather than reported, because a signature writes `Array<out Foo>` and `Foo[]` as the same `[Ldemo/Foo;`. A Kotlin value class stands for its underlying type where the compiler passes it by value, so `take(Meter)` and `take(int)` are one signature and a changed underlying type is reported on the class itself; the chain is followed to its end (`value class Outer(val inner: Meter)` is `int`, not `Meter`), a value class declared over a type parameter is read as that parameter bound or as `Object` when it has none because the parameter is erased (`kotlin.Result<T>` carries `Object`), and inside a generic argument, an array, a function type or a nullable the value class is boxed and keeps its name. A Kotlin function type is the interface the compiler writes into the signature: `(Int) -> String` is `Function1<Int,String>`, a receiver is the first parameter of that interface (`String.(Int) -> Unit` is `Function2<String,Int,Unit>`), and a `suspend` function type carries one extra parameter, `Continuation<? super R>`, with `Object` in the result slot — so changing a receiver, or suspending one, is reported as a changed descriptor while the readable spelling stays on the surface. A Kotlin property is the accessor method the compiler emits, not a field: a member `val count` is `getCount()`, a `val` or `var` in a primary constructor is that same accessor pair and a `var` also gives `setCount(int)`, a `val isOpen` is `isOpen()`, a top-level property lands on the file facade class as a static accessor, and an extension property carries the receiver as the first parameter (`val Block.id` is `getId(Block)`, a `var` also gives `setLabel(Block, value)`). Only a `const val` and a `@JvmField` keep a field, because the compiler leaves one. A Kotlin extension property has no field either: it is the same accessor with the receiver as the first parameter (`val Block.id` is `getId(Block)`, a `var` also gives `setLabel(Block, value)`). So a Java getter and a Kotlin property of the same shape are one signature, while a Java field and a Kotlin property are two different link targets and rewriting one into the other is reported. `@JvmName` renames what a Java caller links against, including a `@get:` / `@set:` target on an extension property, so a renamed declaration is compared under the annotated name rather than reported as a removal. A `@JvmOverloads` function also emits one Java entry point per trailing parameter that has a default, and those entry points are compared as methods; the synthetic `$default` bridges are not part of the surface, so adding or removing a default value alone is not a change. A `const val` initialised with a plain literal carries its value, and a changed value is listed under changed constants instead of breaking changes — it is inlined into compiled callers, but it does not stop one from linking. A declaration is read from tokens rather than from a pattern over the line: an annotation argument closes by counting brackets, so a name holding a closing bracket names what it says, and a type whose braces open and close on the declaring line reports the members between them.',
  )

  const markdown = compatMarkdown(report.summary, breaking, added)
  const reportFile = path.join(args.outputDir ?? path.join(context.root, 'build', 'reports'), 'api-compat.md')
  const file = await writeGenerated(reportFile, markdown, { dryRun: args.dryRun, overwrite: true })
  report.files.push(file)
  if (args.dryRun) report.notes.push('dryRun is on: the markdown checklist was not written.')
  report.nextSteps.push('Run `semver` with the same `compareTarget` to turn this into a version bump recommendation.')
  report.nextSteps.push('Run `refactor-patch` if the audit side already produced findings worth a patch.')

  report.data = {
    tables: [
      {
        title: 'Breaking changes',
        headers: ['type', 'member', 'change'],
        rows: breaking.slice(0, 60).map((entry) => [entry.type, entry.member, entry.change]),
      },
      {
        title: 'Additions',
        headers: ['member'],
        rows: added.slice(0, 30).map((entry) => [entry]),
      },
      {
        title: 'Changed constants',
        headers: ['type', 'member', 'change'],
        rows: constants.slice(0, 30).map((entry) => [entry.type, entry.member, entry.change]),
      },
    ],
    highlights: breaking.slice(0, 8).map((entry) => ({
      label: entry.type,
      detail: `${entry.member} — ${entry.change}`,
      severity: entry.severity,
    })),
    breaking: breaking.length,
    constants: constants.length,
    hard: errors,
    added: added.length,
    oldTypes: oldTypes.length,
    currentTypes: currentTypes.size,
    markdownPath: file.path,
    compareWith: compareRoot,
    dryRun: args.dryRun,
  }
  return finishEngineering(report, args)
}

function compatMarkdown(summary: string, breaking: readonly Breaking[], added: readonly string[]): string {
  const lines = ['# API compatibility', '', summary, '', '## Breaking changes', '']
  if (breaking.length === 0) lines.push('_None._')
  for (const entry of breaking) {
    lines.push(`- [${entry.severity}] \`${entry.type}\`${entry.member === '' ? '' : ` — \`${entry.member}\``}: ${entry.change}`)
  }
  lines.push('', '## Additions', '')
  if (added.length === 0) lines.push('_None._')
  for (const entry of added.slice(0, 200)) lines.push(`- ${entry}`)
  lines.push('')
  return lines.join('\n')
}
