/**
 * A small Java/Kotlin API surface reader used by `api-compat`, `semver` and
 * `mkdocs`.
 *
 * It reads declarations only — visibility, parameters, return type, supertypes —
 * because that is exactly what decides whether a consumer's compiled call site
 * still links. Method bodies are ignored, so a refactor inside a body never shows
 * up as a breaking change.
 *
 * It is a declaration reader, not a compiler front end: annotations are dropped
 * and nested types are read one level deep, and a type it cannot name stays empty. Since 1.7.0 it joins a signature that spans several lines
 * (the common one-parameter-per-line style) and it reads Kotlin sources with the
 * same vocabulary, so a Kotlin mod project gets an api-compat and semver answer
 * instead of an empty one.
 *
 * Since 1.8.0 the Kotlin reading follows what a Java caller actually compiles
 * against: a `typealias` resolves to the type it stands for, `@JvmStatic` (and
 * `const` / `@JvmField` in a companion object) also appears on the enclosing type
 * the way the compiler emits it, and an expression body is read for the return
 * type when the body settles it — a literal or a constructor call. Where the type
 * cannot be known it stays empty, and the comparator treats an empty type as
 * unknown rather than as a change: a signature this reader could not see must
 * never look like a breaking change. `api-compat` states those limits in its
 * report rather than guessing.
 *
 * Since 1.9.0 three more shapes follow the same rule. A top-level declaration is
 * read on the facade class the compiler gives its file (`Utils.kt` is `UtilsKt`,
 * and `@file:JvmName("X")` renames it) as a static member, because that is the
 * owner a Java caller links against. A `typealias` is resolved across the files
 * of one package, so moving an alias into a `Types.kt` sibling stops reading as a
 * type change; another package never sees it. A `when` or an `if` is read only
 * when every branch settles the *same* type — one disagreeing branch, a branch
 * continued by a call chain, or two branches sharing a line leaves it unknown.
 * An initializer the reader cannot type is now empty rather than `Any`, which was
 * the last place this file guessed.
 *
 * Since 1.12.0 an alias also resolves through the file's `import` statements: an
 * explicit `import a.b.Ref`, a renamed `import a.b.Ref as R`, and a `.*` import
 * when only one imported package offers that name. The body of an alias is read in
 * the scope of the file that declares it, so a chain that hops through another
 * package still lands on a real type. A name with no import behind it stays
 * unresolved on purpose — guessing there would trade a missed change for a
 * reported one, and two `.*` imports offering the same name is exactly the case
 * Kotlin itself refuses to compile.
 *
 * Since 1.13.0 an array is compared by its shape rather than by its spelling.
 * `ByteArray` and Java's `byte[]` are one descriptor, `Array<String>` is
 * `String[]`, a Kotlin `Array<Int>` is `Integer[]` while `IntArray` is `int[]`,
 * and a `vararg` is an array — so a signature that only crossed the language
 * boundary no longer reads as a change, and a primitive array never collapses
 * onto its boxed counterpart. The surface itself still shows the spelling that
 * was written; the folding happens at comparison time, like boxing does.
 *
 * Since 1.10.0 an extension receiver is the first parameter, because that is the
 * descriptor a Java caller links against: `fun Block.reset(n: Int)` is read as
 * `reset(Block, int)`. A return type written as a declared type parameter is
 * unknown, and two old members that would land on one current member are both
 * reported removed rather than merged.
 *
 * Since 1.11.0 a generic argument survives the parse (`List<String>` is not
 * `List`), and the comparison is where JVM equivalence is applied: `Integer` and
 * `Int` compare equal inside an argument, a raw type and a wildcard accept any
 * parameterisation, and a declared type parameter matches anything. Boxing lives
 * there and not in the parse because `int` and `Integer` are two distinct
 * parameter types at the call site, and collapsing them would merge overloads.
 *
 * Since 1.14.0 a name written out with its package (`demo.types.RegistryRef`) is
 * resolved in that package, because that is exactly what it names — imports play
 * no part there. The written text survives until the lookup happens, so the
 * resolver takes the type as it was typed and canonicalises what comes back; an
 * argument is followed too, so `List<demo.types.RegistryRef<X>>` resolves too.
 * A qualifier that is not a package (a nested class) resolves to nothing, which
 * is why a nested type still reads as its simple name.
 *
 * Since 1.16.0 a type that carries a generic inside a function type survives
 * whole: `(List<String>) -> Unit` used to be cut at the `>` of `List<String>`,
 * because the resolver rebuilt `Name<args>` and dropped what followed. A function
 * type is now resolved as one — parameters and result separately, brackets left
 * where they were. Star projections already read as `?` (`List<*>` and
 * `List<out Any?>` are `List<?>`), same as a Java wildcard, so `Foo<*>` and
 * `Foo<Any?>` are one type here; `?` accepts any argument, which is the loose
 * side of that decision and is stated in the boundary.
 *
 * Since 1.17.0 a Kotlin value class stands for the type it wraps where the
 * compiler passes it by value: `@JvmInline value class Meter(val value: Int)`
 * makes `take(Meter)` and a Java `take(int)` one signature. The class itself is
 * read with its underlying type when it has exactly one `val` on the primary
 * constructor, and the folding happens at comparison time on a whole type only —
 * inside `List<Meter>`, an array or a function type the compiler boxes the value
 * class, so those keep the class name. A name two packages define over different
 * types is not folded at all. Kotlin's name mangling of a function that takes a
 * value class used to make every such function read as removed; since 2.3.0 a
 * name that differs only before the first dash is matched, and two value-class
 * overloads of one name still are not.
 *
 * Since 1.18.0 an extension property is the accessor it compiles to — a `val` is
 * `getId(Block)` and a `var` also gives `setLabel(Block, value)`, with the
 * receiver as the first parameter — because an extension property has no field
 * for a Java caller to read. An accessor clause (`get() = …`) and a `by`
 * delegation are not part of its type.
 *
 * Since 1.19.0 an annotation's argument is read, not just its name: `@JvmName`
 * decides the name a Java caller links against, on a function and through a
 * `@get:` / `@set:` target on an extension property. The declaration line and the
 * lines above it are both read, and the annotation is taken off the unstripped
 * line, because string literals are blanked before the parser sees a line.
 *
 * Since 1.20.0 the two compile-time shapes a Java caller can observe are read as
 * what the compiler emits. A `@JvmOverloads` function also produces one entry
 * point per trailing parameter that has a default (`build(a: Int = 1, b: String =
 * "x")` is also `build()` and `build(int)`), so a Java overload set rewritten as
 * one such function no longer reads as removed methods; without the annotation a
 * default produces no entry point at all and the synthetic `$default` bridges are
 * never part of the surface. A `const val` initialised with a plain literal keeps
 * its value, because the compiler inlines that value into every call site — the
 * comparator lists a changed value on its own rather than calling it breaking.
 *
 * Since 2.0.0 the same surface can be read from a compiled jar. Bytecode is the
 * honest side of this reader: the compiler has already applied every rule the
 * source parser approximates, so a value class is inlined, a facade class exists,
 * a `@JvmOverloads` entry point is a real method and a `const` is a literal.
 * Counting every synthetic or bridge member would invent API that nobody
 * declared, so those are skipped; the mandated `values()` / `valueOf` of an enum
 * and the supertypes the compiler adds (`Enum`, `Record`, `Annotation`) are
 * skipped too, because a source reader never sees them.
 *
 * Since 2.1.0 a projection is part of the signature instead of a `?`. `List<out
 * Foo>` is `List<? extends Foo>` to a Java caller and `List<in Foo>` is
 * `List<? super Foo>`, so the two are written out that way and compared by
 * direction and bound — changing one into the other, or moving the bound, is now
 * a reported change, where before every spelling collapsed onto `?` and nothing
 * was ever reported. What still reads as `?` is what carries no information: a
 * star projection, an unbounded wildcard, and a projection whose bound this
 * reader cannot name (`out T` for a type parameter, `out Any?`, `in Nothing`).
 * A projection is compared only against another projection: one side projected
 * and the other plain is left alone, because a Kotlin `List<Foo>` reaches the JVM
 * as `List<? extends Foo>` and calling that a change would report every Kotlin
 * upgrade. An array drops the projection, because a signature writes `[L…;` and
 * no projection survives compilation.
 *
 * Since 2.2.0 a property is read as the member a consumer actually links
 * against. Only `const val` and `@JvmField` leave a field behind; every other
 * property compiles to `getX()` / `setX(v)` (`isX()` for a property called
 * `isX`), and a `var` is two methods. Before this the reader modelled a body
 * property as a field, so a Kotlin source compared against its own jar reported
 * every property twice — the field removed and the accessor added. A member
 * property differs from an extension property only in having no receiver, so
 * both now share one path. A top-level property goes to the facade class the
 * same way, as `UtilsKt.getX()`.
 *
 * Since 2.3.0 the two things a value class does to a signature are stated where
 * they are used. A value class is boxed whenever it is used as another type, so
 * `Box<Meter>`, `List<Meter>`, `Array<Meter>` and `Meter?` keep the class name
 * and stay different from `Int` — only a whole type folds to the underlying one,
 * and a nullable type is refused by name instead of falling out of the lookup.
 * A function that takes a value class by value is renamed by the compiler to
 * `take-<hashcode>`, which made every such function read as removed when a
 * Kotlin source was compared against its own jar; a member whose name differs
 * only before the first dash now matches, after every same-name candidate has
 * been tried. The hash is not reproducible, so two value-class overloads of one
 * name still read as removed rather than guessed.
 *
 * Since 2.4.0 a function type is the interface the compiler writes into the
 * signature. The readable spelling stays on the surface — `(Int) -> String` is
 * what a person reads in a report and what the source was written in — but a
 * comparison folds it to `FunctionN<..., R>`, because that is the type a
 * consumer's call site links against. Two pieces ride along: a receiver is the
 * interface's first parameter, so `String.(Int) -> Unit` is
 * `Function2<String,Int,Unit>`, and a `suspend` function type carries one extra
 * parameter, `Continuation<? super R>`, with `Object` in the result slot. Both
 * were read off real coroutine signatures. Before this the receiver was dropped
 * (the reader took `String.` for a package qualifier) and `suspend` was swallowed
 * as a modifier, so changing either was invisible.
 *
 * Since 2.5.0 the underlying type of a value class is read the way the compiler
 * inlines it. The chain is followed to its end, so `value class Outer(val inner:
 * Meter)` is `int` rather than `Meter`; and a class declared over a type
 * parameter is read as that parameter's bound, or as `Object` when it has none,
 * because a type parameter is erased — `kotlin.Result<T>` carries `Object` and
 * `throwOnFailure(Result<T>)` is compiled as `throwOnFailure(java.lang.Object)`.
 * A value class used as another type is boxed, so nothing inside a generic
 * argument, an array, a function type or a nullable is folded: `(Meter) -> Unit`
 * reaches the signature as `Function1<Ldemo/Meter;Lkotlin/Unit;>` and a change of
 * Meter's own underlying type is invisible there. Which representation a nullable
 * value class over a reference type takes was not settled from artefacts, so it
 * stays as it was rather than being guessed.
 *
 * A `val` or `var` in a primary constructor is a property like any other, and
 * since this version it is read as its accessors. It used to be read as a field,
 * and only when the class had no body, so a project comparing itself against its
 * own jar saw `getCount()` removed for every class that carried its state in the
 * constructor.
 *
 * Since 2.11.0 the file is masked once, before any line is read, instead of
 * being stripped line by line with the caller guessing the comment state from
 * `endsWith('/*')`. That guess holds only while no literal spans a line; a
 * Kotlin raw string and a Java text block both do, and a brace inside one was
 * counted as code — a lone `{` opened a body that never closed and the
 * declarations after it disappeared, a lone `}` closed the type early and its
 * members surfaced on the file facade. The mask keeps the length of the file and
 * the number of lines, so line numbers, `indexOf` and `slice` still line up with
 * the raw text.
 *
 * Since 2.13.0 the two things that stayed wrong are read, from tokens rather
 * than from a pattern over the line. An annotation is scanned token by token:
 * the dotted name after `@`, an optional use-site target after `:`, and an
 * argument list closed by counting `(` and `)` — so `@JvmName("a)b")` names
 * `a)b` instead of being dropped at the `)` inside the string. A type whose
 * braces open and close on the declaring line reports the members between them,
 * split at top-level `;` (a Java method ends at its closing brace, so a brace
 * returning the depth to zero ends a piece too). The same reading fixed a defect
 * that had nothing to do with one-line bodies: a Java scope pushed the depth it
 * held *after* its opening brace, so a type opened and closed on one line never
 * popped and every later type was filed inside it (`public class A { }` followed
 * by `public class B` gave `demo.A.B`).
 *
 * Since 2.14.0 the Kotlin side walks declarations instead of lines. One question
 * is answered first — where does this declaration end — and the span it gets is
 * classified afterwards. A declaration ends where its grammar ends: at the brace
 * that closes a body, at a `;` at the top level, or at a newline with nothing
 * left open. "Nothing left open" is decided from the written text, not the mask,
 * because a line whose initialiser was a literal must not look unfinished; an
 * `import` or a `package` never continues, however it ends. Because the span is
 * now whole, `val label = when (value) { … }`, a signature written over four
 * lines and a class head that carries its properties over three of them all read
 * as one declaration, and the recursion into a body makes a nested type a type of
 * its own (`demo.Outer.Inner`) rather than a member of its enclosing one. Seven
 * special cases that had accumulated since v1.10.0 were removed with the line
 * walk: the continuation heuristic, the receiver split, the bracket unwrap, the
 * alias tail, `withoutAccessor`'s placement, the one-line-body pop, and the
 * type-parameter list.
 *
 * This is still not a parser. A type declared inside a function body is not read
 * at all, because only a type or companion body is recursed into; an annotation
 * contributes only its first string argument; and where a declaration could both
 * continue and end, the shape of the text decides — a line ending in an operator
 * continues, anything else does not.
 *
 * Since 2.15.0 the Java side answers the same question the same way, so both
 * readers now ask where a declaration ends before deciding what it is. Two
 * details are Java's own: a declaration ends at a `;` outside every bracket, or
 * at the brace that closes the body it opened — and when that closing brace is
 * followed by a `;` (an anonymous class assigned to a local), the `;` belongs to
 * the same declaration, or the initialiser would be cut in two. An `=` that
 * appears before the first `(` is an initialiser rather than a parameter list,
 * which is what tells a field holding a lambda apart from a method.
 *
 * Since 2.16.0 the bracket loops do not live here at all. `toolkit/scan.ts` owns
 * the one rule they all needed — mask first, then count — and `maskSource` keeps
 * the length of the text, so an index into the mask is an index into the source.
 * The call sites that had grown their own copy (the per-line brace counter in
 * `javasource.ts`, the comment-and-quote skipping in `rename.ts`, the comma
 * split in `mixin-analysis.ts`) now call it, and `branchtests.ts` — which had
 * counted braces over raw text — stopped losing any method whose body held a `}`
 * inside a literal or a comment.
 */

import { maskSource, maskSourceLines } from '../../toolkit/mask.js'
import { matchingIndex, splitAtTopLevel, topLevelIndexOf } from '../../toolkit/scan.js'
import { isCodeToken, tokenizeSource, type Token } from '../../toolkit/tokens.js'
import type { ProjectSource } from './shared.js'
import { parseClassFile, type ClassMember, type ClassStructure } from '../../core/classfile.js'
import {
  KOTLIN_METADATA_ANNOTATION,
  decodeKotlinMetadata,
  isInternalOnly,
  type KotlinMetadata,
} from '../../core/kotlin-metadata.js'
import { ZipArchive } from '../../core/zip.js'

export type ApiVisibility = 'public' | 'protected' | 'package' | 'private'

export interface ApiMember {
  kind: 'method' | 'field'
  name: string
  /** Raw parameter types, in order. */
  params: string[]
  /** Raw return type for methods, declared type for fields. */
  type: string
  visibility: ApiVisibility
  modifiers: string[]
  line: number
  /** Declaration text, whitespace-collapsed, for messages. */
  text: string
  /**
   * A Kotlin member the compiler also emits on the enclosing type: `@JvmStatic`
   * on a function, `const` or `@JvmField` on a property. The bridge member that
   * lands on the enclosing type carries the `static` modifier instead.
   */
  jvmStatic?: boolean
  /**
   * Kotlin nullability, which a descriptor cannot show: `String?` and `String`
   * compile to the same `Ljava/lang/String;`, so the mark is read from the
   * declaration and kept beside the canonical type rather than inside it. Kept
   * out of `type` and `params` on purpose — the JVM does not distinguish them,
   * and every comparison in this reader is about what a compiled caller links
   * against. `undefined` means the declaration did not say (a body-typed
   * function, a Java member), and unknown is never read as "not nullable".
   */
  nullability?: { type?: boolean; params?: boolean[] }
  /**
   * The constant a `const val` was initialised with, normalised, when the
   * initialiser is a plain literal. A `const val` is inlined into every compiled
   * call site, so its value — not just its type — is part of what a caller sees.
   * Left unset when the initialiser is an expression: unknown is not different.
   */
  value?: string
}

export interface ApiType {
  fqn: string
  name: string
  kind: 'class' | 'interface' | 'enum' | 'record' | 'annotation' | 'typealias'
  visibility: ApiVisibility
  modifiers: string[]
  supertypes: string[]
  members: ApiMember[]
  line: number
  relative: string
  /**
   * The type a Kotlin value class (`@JvmInline value class Meter(val value: Int)`)
   * wraps. The compiler inlines it into every signature that takes the class by
   * value, so `Meter` and `Int` are one descriptor at such a call site — while a
   * generic argument (`List<Meter>`) and a nullable one stay boxed. Set only when
   * the primary constructor has exactly one readable `val`.
   */
  valueClass?: string
}

const TYPE_DECL =
  /^\s*((?:(?:public|protected|private|final|abstract|static|sealed|non-sealed|strictfp)\s+)*)(class|interface|enum|record|@interface)\s+([A-Za-z_$][\w$]*)([^{]*)/

const MODIFIERS = new Set([
  'public',
  'protected',
  'private',
  'static',
  'final',
  'abstract',
  'native',
  'synchronized',
  'transient',
  'volatile',
  'default',
  'strictfp',
  'sealed',
  'non-sealed',
])

/** Kotlin modifiers that may sit in front of a declaration. */
const KT_MODIFIERS = new Set([
  'public',
  'protected',
  'private',
  'internal',
  'open',
  'abstract',
  'sealed',
  'data',
  'value',
  'inline',
  'annotation',
  'inner',
  'companion',
  'override',
  'suspend',
  'operator',
  'infix',
  'tailrec',
  'external',
  'lateinit',
  'const',
  'final',
  'enum',
])

const KT_TYPE_DECL =
  /^\s*((?:(?:public|protected|private|internal|open|abstract|sealed|data|value|inline|annotation|inner|override|final)\s+)*)(enum\s+class|class|interface|object)\s+([A-Za-z_]\w*)(.*)$/

/** The modifiers in front of `fun`. The signature itself comes from a scanner:
 * a receiver can carry generics (`List<T>.`) or a nullability mark (`Block?.`),
 * and a single pattern that takes those in also swallows the name. */
const KT_FUN_START =
  /^\s*((?:(?:public|protected|private|internal|open|abstract|override|suspend|inline|operator|infix|tailrec|external|final)\s+)*)fun\b/

/** The modifiers and keyword in front of a Kotlin `val` / `var`. The declarator
 * itself is scanned, because an extension property writes a receiver in front of
 * its name (`val Block.id: String`) and that receiver is a parameter on the JVM. */
const KT_PROPERTY_START =
  /^\s*((?:(?:public|protected|private|internal|open|override|lateinit|const|abstract|final)\s+)*)(val|var)\b\s*([\s\S]+)$/

/** `Foo(…)`, `Foo<T>(…)` — a constructor call, and the only call shape read as a type. */
const KT_CONSTRUCTOR_CALL = /^([A-Z][A-Za-z0-9_]*)\s*(?:<[^()]*>)?\s*\(/

/**
 * The head of `typealias RegistryRef<T> = RegistryObject<T>`, at file level.
 *
 * Only the name is taken from the line: the parameter list and the body are read
 * from the text that follows, because a `typealias` may wrap (`typealias Ref =`
 * on one line, the type on the next) and a long body may span several lines.
 * Reading it line by line left the alias uncollected, and an uncollected alias
 * is worse than an unsupported one: the member keeps the name (`Ref`) where the
 * class file has the expanded type (`String`).
 */
const KT_TYPEALIAS = /^\s*(?:(?:public|internal|private|protected)\s+)?typealias\s+([A-Za-z_]\w*)/

/**
 * One annotation in front of a declaration, with the two parts that change what
 * the JVM sees: the use-site target (`@get:` on a property) and the first string
 * literal (the name `@JvmName` gives).
 */
interface KotlinAnnotation {
  readonly name: string
  readonly target: string
  readonly argument: string
}

/** Annotation names, for the flags that only ask whether one is present. */
function annotationNames(annotations: readonly KotlinAnnotation[]): string[] {
  return annotations.map((annotation) => annotation.name)
}

/**
 * The name `@JvmName` gives a declaration, when the annotation is there with a
 * string literal and the wanted use-site target. A `@get:JvmName("title")` on a
 * property renames only the getter; `@JvmName("takeNow")` on a function renames
 * the function itself, which is why the target is empty for that case.
 */
function jvmNameOf(annotations: readonly KotlinAnnotation[], target: string): string | undefined {
  for (const annotation of annotations) {
    if (annotation.name === 'JvmName' && annotation.target === target && annotation.argument !== '') return annotation.argument
  }
  return undefined
}

/**
 * Read the dotted name at `from` — `JvmName`, `kotlin.jvm.JvmName` — as tokens.
 */
function readDottedName(tokens: readonly Token[], from: number): { text: string; next: number } | undefined {
  let index = from
  let text = ''
  for (;;) {
    const token = tokens[index]
    if (token === undefined || token.kind !== 'word') break
    text += token.text
    index += 1
    const dot = tokens[index]
    const after = tokens[index + 1]
    if (dot !== undefined && dot.text === '.' && after !== undefined && after.kind === 'word') {
      text += '.'
      index += 1
      continue
    }
    break
  }
  return text === '' ? undefined : { text, next: index }
}

/** The text a string literal carries, without its quotes. */
function stringLiteralValue(token: Token): string {
  const text = token.text
  if (text.startsWith('"""')) {
    const body = text.slice(3)
    return body.endsWith('"""') ? body.slice(0, -3) : body
  }
  const body = text.slice(1)
  return body.endsWith('"') ? body.slice(0, -1) : body
}

/**
 * Read one annotation that starts with the `@` token at `at`.
 *
 * The argument list is closed by counting `(`/`)` tokens, so a parenthesis
 * inside an annotation's string is text: `@get:JvmName("a)b")` names the getter
 * `a)b`, and a pattern that stopped at the first `)` read it as no argument at
 * all — the declaration then kept its Kotlin name.
 */
function readAnnotationToken(
  tokens: readonly Token[],
  at: number,
): { name: string; target: string; argument: string; next: number } | undefined {
  const first = readDottedName(tokens, at + 1)
  if (first === undefined) return undefined
  let identifier = first.text
  let index = first.next
  let target = ''
  if (tokens[index]?.text === ':' && tokens[index + 1]?.kind === 'word') {
    target = identifier.split('.').pop() ?? ''
    const second = readDottedName(tokens, index + 1)
    if (second !== undefined) {
      identifier = second.text
      index = second.next
    }
  }
  let argument = ''
  if (tokens[index]?.text === '(') {
    let depth = 0
    let cursor = index
    while (cursor < tokens.length) {
      const token = tokens[cursor] as Token
      if (token.kind === 'string' && argument === '') argument = stringLiteralValue(token)
      if (token.text === '(') {
        depth += 1
      } else if (token.text === ')') {
        depth -= 1
        cursor += 1
        if (depth === 0) break
        continue
      }
      cursor += 1
    }
    index = cursor
  }
  return { name: identifier.split('.').pop() ?? '', target, argument, next: index }
}

/**
 * Split the annotations that share a declaration line off the declaration.
 *
 * `@JvmStatic fun make(): Api = Api()` is one line in real Kotlin sources, and a
 * pattern anchored on `fun` cannot see past the annotation — the member was
 * dropped instead of read. The offset is returned as well, because the text after
 * it is where string literals have to be recovered from the unstripped line.
 *
 * The scan is by token rather than by pattern, because an annotation's argument
 * is a string and a `)` in it is not the end of the annotation.
 *
 * The argument is kept, not just the name: `@get:JvmName("title")` decides what a
 * Java caller has to call, and dropping the argument made that declaration read
 * under its Kotlin name.
 */
function stripLeadingAnnotations(text: string): {
  annotations: KotlinAnnotation[]
  names: string[]
  body: string
  offset: number
} {
  const annotations: KotlinAnnotation[] = []
  const names: string[] = []
  // Most lines carry no annotation at all; not splitting them into tokens is what
  // keeps the extra pass cheap.
  if (!text.includes('@')) return { annotations, names, body: text, offset: 0 }
  const tokens = tokenizeSource(text)
  const skipSpace = (from: number): number => {
    let index = from
    while (index < tokens.length && (tokens[index] as Token).kind === 'space') index += 1
    return index
  }
  let cursor = skipSpace(0)
  let guard = 0
  while (cursor < tokens.length && (tokens[cursor] as Token).text === '@' && guard < 32) {
    guard += 1
    const read = readAnnotationToken(tokens, cursor)
    if (read === undefined) break
    if (read.name !== '') {
      names.push(read.name)
      annotations.push({ name: read.name, target: read.target, argument: read.argument })
    }
    cursor = skipSpace(read.next)
  }
  let offset = 0
  for (let index = 0; index < cursor; index += 1) offset += (tokens[index] as Token).text.length
  return { annotations, names, body: text.slice(offset), offset }
}

/**
 * The type an expression evaluates to, for the shapes that have exactly one
 * answer. A Kotlin expression body carries its return type in the expression, and
 * a Java caller sees that type in the descriptor, so reading it is what keeps
 * `fun name() = "widget"` comparable with `String name()`.
 *
 * A `when` or an `if` is read only when **every branch settles the same type**
 * (see `inferBranchType`); a stdlib factory such as `listOf(...)`, a name
 * reference or a branch that disagrees is left unknown on purpose: inventing a
 * type there would report a refactor as a breaking change, which is the failure
 * this reader is trying to avoid.
 */
function inferExpressionType(expression: string): string {
  const body = expression.trim().replace(/;$/, '').trim()
  if (body === '') return ''
  // A triple-quoted body is a String even when the closing quotes are on a later line.
  if (body.startsWith('"""')) return 'String'
  if (/^"(?:[^"\\]|\\.)*"$/.test(body)) return 'String'
  if (/^'(?:[^'\\]|\\.)'$/.test(body)) return 'Char'
  if (body === 'true' || body === 'false') return 'Boolean'
  if (/^-?0[xX][0-9a-fA-F_]+L$/.test(body)) return 'Long'
  if (/^-?0[xX][0-9a-fA-F_]+$/.test(body)) return 'Int'
  if (/^-?\d[\d_]*L$/.test(body)) return 'Long'
  if (/^-?\d[\d_]*(?:\.\d[\d_]*)?[eE][-+]?\d+[fF]$/.test(body)) return 'Float'
  if (/^-?\d[\d_]*(?:\.\d[\d_]*)?[fF]$/.test(body)) return 'Float'
  if (/^-?\d[\d_]*\.\d[\d_]*(?:[eE][-+]?\d+)?$/.test(body)) return 'Double'
  if (/^-?\d[\d_]*[eE][-+]?\d+$/.test(body)) return 'Double'
  if (/^-?\d[\d_]*$/.test(body)) return 'Int'
  const construct = KT_CONSTRUCTOR_CALL.exec(body)
  if (construct?.[1] !== undefined) {
    // Only a constructor call that *is* the expression: `Widget().build()` returns
    // whatever build returns, not a Widget.
    const open = body.indexOf('(', Math.max(0, (construct[0]?.length ?? 1) - 1))
    if (open >= 0 && matchingParen(body, open) === body.length - 1) return construct[1]
  }
  return inferBranchType(body)
}

/**
 * A `when` or an `if` settles nothing on its own — only its branches do, and only
 * when all of them agree. `when (v) { 1 -> "one"; else -> "many" }` is a String;
 * a branch returning a Widget next to one returning a String stays unknown, which
 * is what keeps a branch edit from reading as a changed return type.
 */
function inferBranchType(body: string): string {
  if (/^when\b/.test(body)) {
    const open = body.indexOf('{')
    if (open < 0) return ''
    const close = matchingBrace(body, open)
    if (close < 0) return ''
    const branches = splitWhenBranches(body.slice(open + 1, close))
    if (branches.length === 0) return ''
    return sameBranchType(branches)
  }
  if (/^if\s*\(/.test(body)) {
    const open = body.indexOf('(')
    const close = matchingParen(body, open)
    if (close < 0) return ''
    const rest = body.slice(close + 1).trim()
    const otherwise = topLevelElse(rest)
    if (otherwise < 0) return ''
    return sameBranchType([rest.slice(0, otherwise), rest.slice(otherwise + 'else'.length)])
  }
  return ''
}

function sameBranchType(branches: readonly string[]): string {
  let settled = ''
  for (const branch of branches) {
    const value = inferExpressionType(branch.trim())
    if (value === '') return ''
    if (settled !== '' && value !== settled) return ''
    settled = value
  }
  return settled
}

/**
 * The branch expressions of a `when` body. A continuation line that is not
 * inside brackets is a call chain (`Widget()` on one line, `.build()` on the
 * next) this reader cannot follow, so that branch is left unknown rather than
 * guessed from its first line.
 */
function splitWhenBranches(inner: string): string[] {
  const branches: string[] = []
  let depth = 0
  let expression: string | undefined
  let poisoned = false
  const close = (): void => {
    if (expression === undefined) return
    branches.push(poisoned ? '' : expression)
    expression = undefined
    poisoned = false
  }
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index] as string
    if (char === '(' || char === '[' || char === '{') depth += 1
    else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1)
    if (depth === 0 && char === '-' && inner[index + 1] === '>') {
      if (expression !== undefined) {
        // Two branches on one line mix a condition into the previous expression,
        // so neither of them is read.
        poisoned = true
        close()
        expression = ''
        poisoned = true
      } else {
        expression = ''
      }
      index += 1
      continue
    }
    if (char === '\n') {
      // A newline inside brackets is part of the expression, not a branch end.
      if (depth > 0) {
        if (expression !== undefined) expression += '\n'
        continue
      }
      if (expression !== undefined) {
        const rest = inner.slice(index + 1).trimStart()
        const nextLine = rest.split('\n')[0] ?? ''
        // A continuation line carries no arrow of its own: a call chain this
        // reader cannot follow, so the branch is left unknown.
        if (rest !== '' && topLevelArrow(nextLine, 0) < 0) poisoned = true
      }
      close()
      continue
    }
    if (expression !== undefined) expression += char
  }
  close()
  return branches
}

/** The index of a `->` that belongs to this line, not to a nested expression. */
function topLevelArrow(line: string, startDepth: number): number {
  let depth = startDepth
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index] as string
    if (char === '(' || char === '[' || char === '{') depth += 1
    else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1)
    else if (depth === 0 && char === '-' && line[index + 1] === '>') return index
  }
  return -1
}

/** The `else` that belongs to this `if`, skipping one nested inside brackets. */
function topLevelElse(text: string): number {
  let depth = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string
    if (char === '(' || char === '[' || char === '{') depth += 1
    else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1)
    else if (depth === 0 && text.slice(index, index + 4) === 'else') {
      const previous = text[index - 1] ?? ' '
      const next = text[index + 4] ?? ' '
      if (!/[A-Za-z0-9_$]/.test(previous) && !/[A-Za-z0-9_$]/.test(next)) return index
    }
  }
  return -1
}

function matchingBrace(text: string, open: number): number {
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/** `= expression` → the type of that expression; anything else is unknown. */
function inferBodyType(after: string): string {
  const trimmed = after.trim()
  if (!trimmed.startsWith('=') || trimmed.startsWith('==')) return ''
  return inferExpressionType(trimmed.slice(1))
}

/**
 * Resolve the file-local `typealias` names, so a member never carries a name that
 * only exists in this project. A chain (`typealias A = B`, `typealias B = C`) is
 * followed, a cycle stops where it closes.
 */
/** One `typealias`: its parameters and the type it stands for, as written. */
interface TypeAlias {
  readonly params: readonly string[]
  readonly body: string
  /**
   * The file that declares it. A name inside the body belongs to *that* file's
   * scope, not to the file that uses the alias, so following a cross-package
   * alias has to carry it along.
   */
  readonly scope?: AliasScope
}

/** What a name means in one Kotlin file: its package, its imports, its aliases. */
interface AliasScope {
  readonly packageName: string
  /** Simple names an `import` binds, mapped to the package and name they stand for. */
  readonly imports: ReadonlyMap<string, { readonly pkg: string; readonly name: string }>
  /** Packages imported with `.*`. */
  readonly starImports: readonly string[]
  readonly fileAliases: ReadonlyMap<string, TypeAlias>
}

/** Where an alias name resolved to. */
interface AliasHit {
  readonly alias: TypeAlias
  readonly pkg: string
}

/**
 * Does the text after the alias name already hold the whole declaration?
 *
 * `typealias` has no body, so the declaration ends where the type ends: the
 * brackets are closed and the last character is not one that promises more
 * (`=`, `,`, `.`, `(`, `:` for a trailing bound, `&` / `|` for an intersection,
 * `-` for an arrow split across lines).
 */
function typeAliasComplete(text: string): boolean {
  const equals = text.indexOf('=')
  if (equals < 0) return false
  const body = text.slice(equals + 1).trimEnd()
  if (body === '') return false
  let depth = 0
  for (const character of body) {
    if (character === '<' || character === '(' || character === '[') depth += 1
    else if (character === '>' || character === ')' || character === ']') depth = Math.max(0, depth - 1)
  }
  if (depth > 0) return false
  return !/[=,.:(&|-]$/.test(body)
}

/**
 * Read one `typealias` from the text that follows its name.
 *
 * The parameter list is cut by angle brackets, not by a regular expression: a
 * bound carries its own angle brackets (`<T : Comparable<T>>`), and the old
 * `[^<>]*` stopped at the first one, which dropped the parameter and left every
 * use of the alias unexpanded. Only the leading name of each entry is taken, so
 * `out T` and `T : Comparable<T>` both read as `T`.
 */
function parseTypeAlias(text: string): TypeAlias | undefined {
  let rest = text.trimStart()
  let params: readonly string[] = []
  if (rest.startsWith('<')) {
    const close = matchingAngle(rest, 0)
    if (close < 0) return undefined
    params = splitTopLevel(rest.slice(1, close))
      .map((part) => /^\s*(?:in\s+|out\s+)?([A-Za-z_]\w*)/.exec(part)?.[1] ?? '')
      .filter((name) => /^[A-Za-z_]\w*$/.test(name))
    rest = rest.slice(close + 1).trimStart()
  }
  if (!rest.startsWith('=')) return undefined
  const written = rest
    .slice(1)
    .replace(/\s+/g, ' ')
    .replace(/\s*([<>])\s*/g, '$1')
    .replace(/\s*,\s*/g, ',')
    .trim()
  // A `where` clause constrains the parameters; it is not part of the type.
  const body = written.replace(/\s+where\s[\s\S]*$/, '').trim()
  if (body === '') return undefined
  return { params, body }
}

function collectTypeAliases(masked: readonly string[]): Map<string, TypeAlias> {
  const collected = new Map<string, TypeAlias>()
  for (let index = 0; index < masked.length; index += 1) {
    const line = masked[index] as string
    const match = KT_TYPEALIAS.exec(line)
    if (match?.[1] === undefined) continue
    const start = (match.index ?? 0) + match[0].length
    let text = line.slice(start)
    let cursor = index
    while (!typeAliasComplete(text) && cursor + 1 < masked.length) {
      cursor += 1
      text += `\n${masked[cursor] as string}`
    }
    index = cursor
    const parsed = parseTypeAlias(text)
    if (parsed === undefined || parsed.body === match[1]) continue
    collected.set(match[1], parsed)
  }
  return collected
}

/**
 * Follow an alias, substituting its arguments: `RegistryRef<Block>` with
 * `typealias RegistryRef<T> = RegistryObject<T>` is `RegistryObject<Block>`.
 * Without the substitution the alias would read as its raw target, so a change
 * of argument (`RegistryRef<Block>` → `RegistryRef<Item>`) would be invisible.
 */
function resolveAliasType(
  type: string,
  lookup: (name: string, scope: AliasScope) => AliasHit | undefined,
  scope: AliasScope,
  depth = 0,
): string {
  if (depth >= 8 || type === '') return type
  // A function type is not `Name<...>`: its `<` sits inside the parameter list,
  // so it is resolved on its own terms — parameters and result separately, with
  // the brackets left where they are.
  if (type.startsWith('(')) {
    const paren = matchingParen(type, 0)
    if (paren > 0) {
      const tail = type.slice(paren + 1).trimStart()
      if (tail.startsWith('->')) {
        const parameters = splitTopLevel(type.slice(1, paren)).map((part) => resolveAliasType(part.trim(), lookup, scope, depth + 1))
        const result = resolveAliasType(tail.slice(2).trim(), lookup, scope, depth + 1)
        return `(${parameters.join(',')}) -> ${result}`
      }
    }
  }
  const open = type.indexOf('<')
  const close = open < 0 ? -1 : matchingAngle(type, open)
  const name = (close < 0 ? type : type.slice(0, open)).trim()
  // Everything after the closing `>` belongs to the type too: `Foo<Bar>[]`, or
  // the `) -> Unit` that ends a function type.
  const rest = close < 0 ? '' : type.slice(close + 1)
  // A nullability mark belongs to the use, not to the name: `Ref?` still names
  // the alias `Ref`. The mark is dropped when the type is rendered, so it must
  // not decide whether the alias is found.
  const looked = name.endsWith('?') ? name.slice(0, -1).trim() : name
  const hit = /^[A-Za-z_][A-Za-z0-9_.]*$/.test(looked) ? lookup(looked, scope) : undefined
  if (hit === undefined) {
    // Not an alias itself, but an argument may be one: `List<RegistryRef<Block>>`.
    if (close < 0) return type
    const nested = splitTopLevel(type.slice(open + 1, close)).map((part) => resolveAliasType(part.trim(), lookup, scope, depth + 1))
    return `${name}<${nested.join(',')}>${rest}`
  }
  const alias = hit.alias
  // The body was written in the declaring file, so its names are read there.
  const inner = alias.scope ?? scope
  const args = close < 0 ? [] : splitTopLevel(type.slice(open + 1, close)).map((part) => part.trim())
  if (alias.params.length !== args.length) {
    // Fewer arguments than parameters: the target keeps its parameters, which
    // this reader cannot fill, so only the raw target is knowable.
    const raw = alias.body.replace(/<[^<>]*(?:<[^<>]*>[^<>]*)*>/g, '')
    return resolveAliasType(raw.trim(), lookup, inner, depth + 1)
  }
  let substituted = alias.body
  alias.params.forEach((parameter, index) => {
    const argument = args[index] ?? '?'
    substituted = substituted.replace(new RegExp(`(^|[^A-Za-z0-9_])${parameter}(?![A-Za-z0-9_])`, 'g'), `$1${argument}`)
  })
  return resolveAliasType(substituted, lookup, inner, depth + 1)
}

/** The `import` statements of one Kotlin file, as a name table and a star list. */
function importsOf(masked: readonly string[]): { exact: Map<string, { pkg: string; name: string }>; star: string[] } {
  const exact = new Map<string, { pkg: string; name: string }>()
  const star: string[] = []
  for (const maskedLine of masked) {
    const line = maskedLine.trim()
    if (!line.startsWith('import ')) continue
    let path = line.slice('import '.length).trim()
    let renamed: string | undefined
    const asMatch = /\s+as\s+([A-Za-z_]\w*)$/.exec(path)
    if (asMatch?.[1] !== undefined) {
      renamed = asMatch[1]
      path = path.slice(0, asMatch.index).trim()
    }
    if (path === '') continue
    if (path.endsWith('.*')) {
      const pkg = path.slice(0, -2)
      if (pkg !== '') star.push(pkg)
      continue
    }
    const segments = path.split('.')
    const declared = segments[segments.length - 1] ?? ''
    const simple = renamed ?? declared
    const pkg = segments.slice(0, -1).join('.')
    if (simple !== '' && pkg !== '' && declared !== '') exact.set(simple, { pkg, name: declared })
  }
  return { exact, star }
}

/**
 * Resolve an alias name the way Kotlin does: a declaration in this file wins, then
 * the file's own package, then an explicit `import`, then a `.*` import that is the
 * only one offering the name. Two star imports offering it is an ambiguity Kotlin
 * would reject at the call site, so the name stays unresolved here as well.
 */
function aliasInScope(
  name: string,
  scope: AliasScope,
  packages: ReadonlyMap<string, ReadonlyMap<string, TypeAlias>>,
): AliasHit | undefined {
  if (name.includes('.')) {
    // `demo.types.RegistryRef` names its package, so imports play no part. A
    // qualifier that is not a package (a nested class) simply does not resolve.
    const segments = name.split('.')
    const simple = segments[segments.length - 1] ?? ''
    const qualifier = segments.slice(0, -1).join('.')
    const found = packages.get(qualifier)?.get(simple)
    return found === undefined ? undefined : { alias: found, pkg: qualifier }
  }
  const own = scope.fileAliases.get(name)
  if (own !== undefined) return { alias: own, pkg: scope.packageName }
  const same = packages.get(scope.packageName)?.get(name)
  if (same !== undefined) return { alias: same, pkg: scope.packageName }
  const imported = scope.imports.get(name)
  if (imported !== undefined) {
    const found = packages.get(imported.pkg)?.get(imported.name)
    if (found !== undefined) return { alias: found, pkg: imported.pkg }
  }
  const offered: AliasHit[] = []
  for (const pkg of scope.starImports) {
    const found = packages.get(pkg)?.get(name)
    if (found !== undefined) offered.push({ alias: found, pkg })
  }
  return offered.length === 1 ? offered[0] : undefined
}

/** Attach a file scope to every alias it declares, so a use site can follow it. */
function scopeAliases(aliases: ReadonlyMap<string, TypeAlias>, scope: AliasScope): Map<string, TypeAlias> {
  const scoped = new Map<string, TypeAlias>()
  for (const [name, alias] of aliases) scoped.set(name, alias.scope === undefined ? { ...alias, scope } : alias)
  return scoped
}

/**
 * The name an enum constant carries: everything up to its arguments or its body.
 *
 * The pattern stops at the identifier on purpose. The previous one required the
 * whole constant to match `name` or `name(<no parentheses inside>)`, so a
 * constant whose arguments held a call (`A(Math.max(1, 2))`, `A(maxOf(1, 2))`),
 * a cast with a generic (`A(List.<String>of("a"))`) or an annotation
 * (`@Deprecated A,`) lost its name entirely — the jar lists such a constant and
 * the source did not, which reads as a removal.
 */
const ENUM_CONSTANT_HEAD = /^\s*([A-Za-z_$][\w$]*)/

/** `RED`, `RED(1, 2)`, `@Deprecated RED(1) { … }` — the name of one constant. */
function enumConstantName(text: string): string | undefined {
  const stripped = stripLeadingAnnotations(text).body.trim()
  const head = ENUM_CONSTANT_HEAD.exec(stripped)
  if (head === null || head[1] === undefined) return undefined
  const rest = stripped.slice(head[0].length).trim()
  if (rest === '') return head[1]
  // Arguments are an expression list: their commas, parentheses and angle
  // brackets are the expression's business. All that matters is that the group
  // is balanced and nothing follows it.
  if (!rest.startsWith('(')) return undefined
  return matchingIndex(rest, 0) === rest.length - 1 ? head[1] : undefined
}

function visibilityOf(modifiers: readonly string[]): ApiVisibility {
  if (modifiers.includes('public')) return 'public'
  if (modifiers.includes('protected')) return 'protected'
  if (modifiers.includes('private')) return 'private'
  return 'package'
}

/**
 * Kotlin has no package-private: a declaration without a modifier is public, and
 * `internal` is the module-wide one. `internal` is mapped to `package` because
 * neither is part of the published API surface, which is what this reader is for.
 *
 * `@PublishedApi internal` is the exception, and it is not a small one: the
 * annotation exists so that a public `inline` function may call the declaration,
 * which means the compiler emits it as an ordinary public member under its own
 * name — no `$<module>` mangling. Reading it as unpublished makes the source side
 * of an unchanged pair lose a member the class file still has.
 */
function kotlinVisibilityOf(
  modifiers: readonly string[],
  annotations: readonly KotlinAnnotation[] = [],
): ApiVisibility {
  if (modifiers.includes('private')) return 'private'
  if (modifiers.includes('protected')) return 'protected'
  if (annotations.some((annotation) => annotation.name === 'PublishedApi')) return 'public'
  if (modifiers.includes('internal')) return 'package'
  return 'public'
}

/**
 * Split a type or parameter list on its commas.
 *
 * Masked and split by `scan.ts`, with angles counted: this reader only ever
 * hands in text it already knows is a list of types (`Map<String, Integer>`, a
 * type-parameter list, a signature's parameters), so a `<` here opens a generic
 * rather than comparing. The shared loop also masks first, which the old local
 * copy did not — a `,` inside a string literal used to split a one-line
 * statement in two.
 *
 * The tail rule is kept: a list written with a trailing comma (`f(a,)`,
 * `enum E { A, B, }`) produces no blank last part.
 */
function splitTopLevel(text: string): string[] {
  const parts = splitAtTopLevel(text, ',', { angles: true })
  if (parts.length > 0 && (parts[parts.length - 1] as string).trim() === '') parts.pop()
  return parts
}

/** Drop generic arguments: `Map<String, List<Foo>>` → `Map`. */
export function rawType(type: string): string {
  const trimmed = type.replace(/@\w+(?:\([^)]*\))?/g, '').trim()
  let out = ''
  let depth = 0
  for (const char of trimmed) {
    if (char === '<') {
      depth += 1
      continue
    }
    if (char === '>') {
      if (depth > 0) {
        depth -= 1
        continue
      }
      // A `>` that closes nothing is part of the type: `(Int) -> String`.
      out += char
      continue
    }
    if (depth > 0) continue
    out += char
  }
  return out.replace(/\s+/g, ' ').trim()
}

/**
 * The `>` that closes the `<` at `open`, skipping the `>` of a `->` so a function
 * type inside a generic argument does not close the argument list.
 */
function matchingAngle(text: string, open: number): number {
  let depth = 0
  for (let cursor = open; cursor < text.length; cursor += 1) {
    const char = text[cursor]
    if (char === '<') depth += 1
    else if (char === '>' && text[cursor - 1] !== '-') {
      depth -= 1
      if (depth === 0) return cursor
    }
  }
  return -1
}

/**
 * The text after a Java type's name, with the parts that can never be a
 * supertype dropped and the two clause keywords turned into commas.
 *
 * A head is `Name [<type params>] [(record components)] [extends A]
 * [implements B, C]`, and only the last two parts describe supertypes. The
 * bracketed groups are found by matching rather than by a pattern, so a bound
 * such as `<T extends Comparable<T>>` cannot be read as a clause. The record
 * component list is dropped for the same reason: `record R(int a, String b)`
 * used to report `int a, String b` as its supertype, because a fragment that is
 * not a type is still a fragment.
 *
 * Tokens decide the rest: a keyword only counts when it is a word at angle
 * depth zero, so nothing inside a type argument or a type parameter's bound can
 * start a clause. This is the boundary the previous release approximated by
 * replacing every `extends` / `implements` in the whole clause text.
 */
function supertypeClauseText(afterName: string): string {
  const parts: string[] = []
  let angle = 0
  let skip: '' | '<' | '(' = ''
  let skipDepth = 0
  let inClause = false
  for (const token of tokenizeSource(afterName)) {
    const text = token.text
    if (skip === '<' || skip === '(') {
      if (text === skip) skipDepth += 1
      else if (skip === '<' ? text === '>' : text === ')') {
        skipDepth -= 1
        if (skipDepth === 0) skip = ''
      }
      continue
    }
    if (isCodeToken(token)) {
      if (!inClause && (text === '<' || text === '(')) {
        skip = text
        skipDepth = 1
        continue
      }
      if (angle === 0 && token.kind === 'word' && (text === 'extends' || text === 'implements')) {
        inClause = true
        parts.push(',')
        continue
      }
    }
    if (text === '<') angle += 1
    else if (text === '>') angle = Math.max(0, angle - 1)
    parts.push(text)
  }
  return parts.join('')
}

/**
 * One entry of a Kotlin supertype list. `Base<T>()` calls a supertype
 * constructor and `Foo by delegate` delegates to it; neither spelling is part of
 * the type's name, and a constructor call left in place made the entry read as
 * no type at all.
 */
function supertypeEntry(entry: string): string {
  const trimmed = entry.replace(/\bby\b.*$/, '').trim()
  if (!trimmed.endsWith(')')) return trimmed
  let depth = 0
  for (let index = trimmed.length - 1; index >= 0; index -= 1) {
    const char = trimmed[index]
    if (char === ')') depth += 1
    else if (char === '(') {
      depth -= 1
      if (depth === 0) return trimmed.slice(0, index).trim()
    }
  }
  return trimmed
}

/**
 * The supertype list of a Kotlin type declaration, with the type parameters, the
 * primary constructor and the leading `:` taken off.
 *
 * A Kotlin head is `Name [<type params>] [constructor] [(primary params)]
 * [: A, B]`, and every group carries the character the naive search looks for: a
 * bound contains `>`, and a supertype call contains `)`. Matching each group in
 * order is what keeps `class K<T : Comparable<T>> : Base<T>(), Other` from
 * losing `Base<T>`.
 */
function kotlinSupertypeTail(afterName: string): string {
  const cleaned = afterName.replace(/^\s*(?:(?:public|private|protected|internal)\s+)?constructor\b/, '')
  let cursor = 0
  for (;;) {
    const rest = cleaned.slice(cursor).trimStart()
    cursor = cleaned.length - rest.length
    const group = rest.startsWith('<') ? '<' : rest.startsWith('(') ? '(' : ''
    if (group === '') return rest.replace(/^\s*:\s*/, '')
    const close = group === '<' ? matchingAngle(cleaned, cursor) : matchingParen(cleaned, cursor)
    if (close < 0) return rest.replace(/^\s*:\s*/, '')
    cursor = close + 1
  }
}

/**
 * `java.util.Map` and `Map` are the same type, `int` and `Int` are the same
 * descriptor. A bare single capital is a type parameter: at a call site it is
 * whatever the caller passed, so it is not a type this reader can name.
 */
function simpleBase(head: string, box: boolean): string {
  const bare = head.replace(/\?\s*$/, '').trim()
  if (bare === '') return ''
  const simple = bare.split('.').pop() ?? bare
  // Boxing is a comparison-time idea only: `int` and `Integer` are two different
  // overloads of one Java class, so the surface keeps them apart.
  if (!box) return simple
  const equivalent = TYPE_EQUIVALENTS.get(simple)
  if (equivalent !== undefined) return equivalent
  if (/^[A-Z]$/.test(simple)) return ''
  return simple
}

/**
 * A bound that says nothing at all. `out Any?` is the star projection written
 * out (`List<*>` and `List<out Any?>` are one signature) and `in Nothing` is its
 * contravariant shadow; both compile to a bare `?`.
 */
const WILDCARD_ANY_BOUND = new Set(['Any', 'Object', 'java.lang.Object'])
const WILDCARD_NOTHING_BOUND = new Set(['Nothing', 'kotlin.Nothing'])

/** `? extends X` for an `out` projection, `? super X` for an `in` one. */
function wildcardOf(direction: 'out' | 'in', bound: string): string {
  const trimmed = bound.trim()
  // An empty or unknown bound is not `? extends <something>`: the class file
  // holds a bare `?` for it, because the caller picks the argument.
  if (trimmed === '' || trimmed === '?') return '?'
  if (direction === 'out') return WILDCARD_ANY_BOUND.has(trimmed) ? '?' : `? extends ${trimmed}`
  return WILDCARD_NOTHING_BOUND.has(trimmed) ? '?' : `? super ${trimmed}`
}

/**
 * One generic argument.
 *
 * A projection is part of what a consumer compiles against, not decoration:
 * `List<out Foo>` is `List<? extends Foo>` in the class file and `List<in Foo>`
 * is `List<? super Foo>`, so the direction and the bound are written out and
 * compared. What stays `?` is what carries no information either way — a star
 * projection, an unbounded wildcard, and a projection whose bound is itself
 * unknown (`out T` for a type parameter `T`) — because a caller chooses all of
 * those and none of them constrains it.
 */
function canonicalArgument(part: string, box: boolean): string {
  const trimmed = part.trim()
  if (trimmed === '' || trimmed === '*' || trimmed === '?') return '?'
  const projected = /^(?:(out)\s+|(in)\s+|\?\s*(extends)\s+|\?\s*(super)\s+)(.+)$/.exec(trimmed)
  if (projected !== null) {
    const direction = projected[1] !== undefined || projected[3] !== undefined ? 'out' : 'in'
    return wildcardOf(direction, canonicalType((projected[5] ?? '').trim(), box))
  }
  // A `?` that carries something this pattern cannot read is still unbounded as
  // far as this reader is concerned.
  if (trimmed.startsWith('?')) return '?'
  const canonical = canonicalType(trimmed, box)
  if (canonical === '') return '?'
  // A type parameter stands for whatever the caller passed; the same mark as a
  // wildcard keeps it from ever reading as a change.
  if (/^[A-Z]$/.test(canonical)) return '?'
  return canonical
}

/** The Kotlin spelling of a JVM primitive array: `ByteArray` is `byte[]`. */
const PRIMITIVE_ARRAYS = new Map<string, string>([
  ['ByteArray', 'byte'],
  ['ShortArray', 'short'],
  ['IntArray', 'int'],
  ['LongArray', 'long'],
  ['FloatArray', 'float'],
  ['DoubleArray', 'double'],
  ['CharArray', 'char'],
  ['BooleanArray', 'boolean'],
])

/** The primitive spellings Java writes, which are never boxed inside an array. */
const JAVA_PRIMITIVES = new Set(['byte', 'short', 'int', 'long', 'float', 'double', 'char', 'boolean'])

/**
 * Fold an array spelling onto `Array<element>` at comparison time.
 *
 * `ByteArray`, `byte[]` and `Array<Byte>`… are three different things to read but
 * only two descriptors: `IntArray` is `int[]`, `Array<Int>` is `Integer[]`, and a
 * Kotlin `Array<String>` is a Java `String[]`. Writing all of them as `Array<…>`
 * lets the ordinary structural comparison decide, so the element type still has to
 * match and a primitive array never collapses onto its boxed counterpart.
 *
 * Returns undefined when the spelling is not an array, so the caller falls through.
 */
function canonicalArray(text: string): string | undefined {
  let element: string | undefined
  if (text.endsWith('[]')) element = text.slice(0, -2)
  else {
    const open = text.indexOf('<')
    const close = open < 0 ? -1 : matchingAngle(text, open)
    const head = (close < 0 ? text : text.slice(0, open)).trim()
    const name = head.split('.').pop() ?? head
    const primitive = PRIMITIVE_ARRAYS.get(name)
    if (primitive !== undefined && close < 0) return `Array<${primitive}>`
    if (name !== 'Array' || close < 0) return undefined
    const inner = text.slice(open + 1, close).trim()
    if (inner === '' || inner === '*' || inner === '?') return 'Array<?>'
    // An array carries no type argument in a signature — `Array<out Foo>` and
    // `Foo[]` are both `[Ldemo/Foo;` — so a projection on the element cannot
    // survive compilation and is dropped rather than reported as a change. The
    // same holds for the Java spelling the source reader already folded it into.
    element = inner.replace(/^(?:in\s+|out\s+|\?\s*(?:extends|super)\s+)/, '')
    if (element === '' || element === '?') return 'Array<?>'
  }
  if (element === undefined) return undefined
  const trimmed = element.trim()
  if (JAVA_PRIMITIVES.has(trimmed)) return `Array<${trimmed}>`
  const canonical = canonicalType(trimmed, true)
  return canonical === '' ? 'Array<?>' : `Array<${canonical}>`
}

/**
 * Split a Kotlin function type into the pieces the JVM actually records: an
 * optional `suspend` mark, the receiver written before the parameter list, the
 * parameters and the result. A callable type is the one shape whose meaning
 * depends on where a `.` sits — `String.(Int) -> Unit` is a receiver and one
 * parameter, not a member of `String` — so it is parsed before any name is
 * simplified.
 */
function splitCallableType(
  type: string,
): { parameters: string[]; receiver: string; result: string; suspend: boolean } | undefined {
  let text = type.trim()
  let suspend = false
  if (/^suspend\s/.test(text)) {
    suspend = true
    text = text.slice('suspend'.length).trim()
  }
  if (text === '') return undefined
  // The parameter list is the first top-level `(` whose matching `)` is followed
  // by `->`; a receiver can only sit to its left.
  let open = -1
  let close = -1
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '(') continue
    const candidate = matchingParen(text, index)
    if (candidate < 0) return undefined
    if (text.slice(candidate + 1).trimStart().startsWith('->')) {
      open = index
      close = candidate
      break
    }
    index = candidate
  }
  if (open < 0 || close < 0) return undefined
  let receiver = ''
  const before = text.slice(0, open).trim()
  if (before !== '') {
    if (!before.endsWith('.')) return undefined
    receiver = before.slice(0, -1).trim()
    if (receiver === '') return undefined
  }
  const result = text.slice(close + 1).trimStart().slice(2).trim()
  if (result === '') return undefined
  return { parameters: splitTopLevel(text.slice(open + 1, close)), receiver, result, suspend }
}

/**
 * The canonical spelling of one type. `java.util.Map<String, java.util.List<Integer>>`
 * and `Map<String,List<Int>>` become the same string, a nullable mark is
 * dropped, and a generic argument is kept — that is the whole point: `List<String>`
 * and `List<Int>` are different descriptors, so a reader that flattens both to
 * `List` cannot see a change between them.
 */
export function canonicalType(type: string, box = false): string {
  let text = type.replace(/@\w+(?:\([^)]*\))?/g, ' ').trim()
  if (text === '') return ''
  while (text.endsWith('?')) text = text.slice(0, -1).trim()
  if (text === '') return ''
  if (text.endsWith('...')) text = `${text.slice(0, -3).trim()}[]`
  // Kotlin lets a type be wrapped in parentheses, and a nullable function type
  // is normally written that way: `((String) -> Unit)?`. The mark is gone by
  // now, so strip the wrapper too — otherwise the same type has two spellings.
  while (text.startsWith('(')) {
    const close = matchingParen(text, 0)
    if (close !== text.length - 1) break
    const inner = text.slice(1, -1).trim()
    if (inner === '') break
    text = inner
  }
  if (box) {
    const folded = canonicalArray(text)
    if (folded !== undefined) return folded
  }
  if (text.endsWith('[]')) {
    const element = canonicalType(text.slice(0, -2), box)
    return element === '' ? '' : `${element}[]`
  }
  const callable = splitCallableType(text)
  if (callable !== undefined) {
    // A receiver compiles into the first parameter, so it is folded in here and
    // nowhere else: the readable spelling keeps it in front of the dot.
    const parts =
      callable.receiver === '' ? callable.parameters : [callable.receiver, ...callable.parameters]
    const folded = parts.map((part) => canonicalType(part, box))
    const result = canonicalType(callable.result, box)
    if (folded.some((part) => part === '') || result === '') return ''
    if (!box) {
      // What a report prints and what the surface stores stays readable, but the
      // receiver and the `suspend` mark are kept — a comparison that cannot see
      // them cannot report a change to them.
      const prefix = callable.suspend ? 'suspend ' : ''
      const receiver = callable.receiver === '' ? '' : `${String(folded[0])}.`
      const listed = callable.receiver === '' ? folded : folded.slice(1)
      return `${prefix}${receiver}(${listed.join(',')}) -> ${result}`
    }
    // At comparison time the Kotlin spelling has to become the one the JVM
    // writes, or the two sides of a Kotlin-to-Kotlin comparison never meet. A
    // suspend function type carries one extra parameter — the `Continuation` —
    // and its result slot is `Object`, which is what was measured on real
    // coroutine signatures.
    const arguments_ = callable.suspend
      ? [...folded, `Continuation<? super ${result}>`, 'Object']
      : [...folded, result]
    return `Function${String(arguments_.length - 1)}<${arguments_.join(',')}>`
  }
  const open = text.indexOf('<')
  const close = open < 0 ? -1 : matchingAngle(text, open)
  const head = (close < 0 ? text : text.slice(0, open)).trim()
  const base = simpleBase(head, box)
  if (base === '') return ''
  if (close < 0) return base
  const args = splitTopLevel(text.slice(open + 1, close)).map((part) => canonicalArgument(part, box))
  return `${base}<${args.join(',')}>`
}

function simpleType(type: string): string {
  return canonicalType(type)
}

function paramsOf(list: string): string[] {
  const inner = list.trim()
  if (inner === '') return []
  return splitTopLevel(inner).map((part) => {
    // `final @Nonnull Foo bar` → `Foo`
    const withoutAnnotations = part.replace(/@\w+(?:\([^)]*\))?/g, ' ')
    const pieces = withoutAnnotations.trim().split(/\s+/).filter((piece) => piece !== '')
    const kept = pieces.filter((piece) => !MODIFIERS.has(piece))
    const type = kept.length >= 2 ? kept.slice(0, -1).join(' ') : kept.join(' ')
    return simpleType(type)
  })
}

/**
 * The `(` that opens a Kotlin function's parameter list. A receiver may itself
 * hold a parenthesised function type (`fun (Int) -> String.ext()`), so a `(`
 * whose group is followed by `->` belongs to the receiver and is skipped.
 */
function kotlinParameterListOpen(text: string, afterFun: number): number {
  let angle = 0
  let cursor = afterFun
  while (cursor < text.length) {
    const char = text[cursor]
    if (char === '<') angle += 1
    else if (char === '>') angle = Math.max(0, angle - 1)
    else if (char === '(' && angle === 0) {
      const close = matchingParen(text, cursor)
      if (close < 0) return -1
      if (text.slice(close + 1).trimStart().startsWith('->')) {
        cursor = close + 1
        continue
      }
      return cursor
    }
    cursor += 1
  }
  return -1
}

/**
 * The type parameters a signature declares: `fun <K, V> Map<K, V>.flip()` declares
 * `K` and `V`. What such a name stands for is decided at the call site, so a type
 * written as one of them is unknown here rather than a type of its own.
 */
/** The `<...>` of a declaration head, brackets excluded — empty when there is none. */
function typeParameterList(source: string): string {
  const trimmed = source.trim()
  if (!trimmed.startsWith('<')) return ''
  const close = matchingAngle(trimmed, 0)
  return close < 0 ? '' : trimmed.slice(1, close)
}

function kotlinTypeParameters(source: string): string[] {
  return splitTopLevel(typeParameterList(source))
    .map((part) => (part.split(':')[0] ?? '').trim())
    .filter((name) => /^[A-Za-z_]\w*$/.test(name))
}

/**
 * The bounds of a declaration's own type parameters, by name: `<T : Number>`
 * gives `T -> Number`. A parameter without a bound is absent, because the
 * difference between "bounded by nothing" and "bounded by `Any?`" is the
 * difference between `Object` and a bound this reader would have to guess.
 */
function kotlinTypeParameterBounds(source: string): ReadonlyMap<string, string> {
  const bounds = new Map<string, string>()
  for (const part of splitTopLevel(typeParameterList(source))) {
    const colon = part.indexOf(':')
    if (colon < 0) continue
    const name = part.slice(0, colon).trim()
    const bound = part
      .slice(colon + 1)
      .replace(/\bwhere\b.*$/, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (name !== '' && bound !== '') bounds.set(name, bound)
  }
  return bounds
}

/**
 * Split `Block.reset` into the name and the receiver. Kotlin compiles an
 * extension into a member whose **first parameter is the receiver**, so
 * `fun Block.reset(n: Int)` is `reset(Block, int)` to a Java caller; a signature
 * read without it looks like a changed descriptor.
 */
function splitKotlinSignatureHead(head: string): { name: string; receiver: string } | undefined {
  const trimmed = head.trim()
  if (trimmed === '') return undefined
  let angle = 0
  let paren = 0
  let dot = -1
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index]
    if (char === '<') angle += 1
    else if (char === '>') angle = Math.max(0, angle - 1)
    else if (char === '(') paren += 1
    else if (char === ')') paren = Math.max(0, paren - 1)
    else if (char === '.' && angle === 0 && paren === 0) dot = index
  }
  const name = (dot < 0 ? trimmed : trimmed.slice(dot + 1)).trim()
  if (!/^[A-Za-z_]\w*$/.test(name)) return undefined
  return { name, receiver: dot < 0 ? '' : trimmed.slice(0, dot).trim() }
}

/**
 * Kotlin parameters are `name: Type` with an optional `= default`, so the type
 * is the part after the colon. Parsing by name is what makes a Kotlin overload
 * set comparable with the Java one it replaces.
 */
/**
 * Which of a Kotlin parameter list's types carry a nullability mark.
 *
 * The type is read the same way `kotlinParamsOf` reads it — split on top-level
 * commas, cut at `=`, take what follows the colon — but nothing is canonicalised,
 * because the mark is exactly what canonicalising removes.
 */
function kotlinNullability(list: string): boolean[] {
  const inner = list.trim()
  if (inner === '') return []
  return splitTopLevel(inner).map((part) => {
    const withoutDefault = part.split('=')[0] ?? part
    const withoutAnnotations = withoutDefault.replace(/@\w+(?:\([^)]*\))?/g, ' ').trim()
    const colon = withoutAnnotations.indexOf(':')
    const type = colon < 0 ? withoutAnnotations : withoutAnnotations.slice(colon + 1)
    return type.trim().endsWith('?')
  })
}

function kotlinParamsOf(list: string, resolve: (type: string) => string = simpleType): string[] {
  const inner = list.trim()
  if (inner === '') return []
  return splitTopLevel(inner).map((part) => {
    const withoutDefault = part.split('=')[0] ?? part
    const withoutAnnotations = withoutDefault.replace(/@\w+(?:\([^)]*\))?/g, ' ')
    const pieces = withoutAnnotations.trim().split(/\s+/).filter((piece) => piece !== '')
    const variadic = pieces.includes('vararg')
    // `suspend` is a modifier to a signature parser but part of the type here:
    // `suspend (Int) -> String` compiles to a different descriptor than
    // `(Int) -> String`, so dropping the word would make a suspend signature
    // read as a plain one.
    const suspending = pieces.includes('suspend')
    const kept = pieces.filter((piece) => !KT_MODIFIERS.has(piece) && piece !== 'vararg')
    const asArray = (type: string): string => {
      // `vararg rows: String` compiles to `String[]`, exactly like Java's `String...`.
      const canonical = resolve(type)
      const marked =
        suspending && canonical !== '' && !canonical.startsWith('suspend ') ? `suspend ${canonical}` : canonical
      return variadic && marked !== '' ? marked + '[]' : marked
    }
    const colon = kept.findIndex((piece) => piece.endsWith(':'))
    if (colon >= 0) {
      // Everything after the colon is the type; the words before it are the
      // parameter name (and, in a lambda-heavy signature, nothing at all).
      const rest = kept.slice(colon + 1)
      if (rest.length > 0) return asArray(rest.join(' '))
      return asArray((kept[colon] as string).slice(0, -1))
    }
    const cleaned = kept.map((piece) => piece.replace(/:$/, '')).filter((piece) => piece !== '')
    const type = cleaned.length >= 2 ? cleaned.slice(1).join(' ') : cleaned.join(' ')
    return asArray(type)
  })
}

/**
 * Words that are never a member name, whatever the context.
 *
 * These four are the type keywords. A declaration that starts with one of them
 * is a type declaration, and the type branch above has already taken it — so a
 * member reader that still sees one here was handed the wrong range, and
 * inventing a member from it is worse than dropping it: nothing in the source
 * can ever match an invented member.
 *
 * The statement keywords (`if`, `for`, `return`, `new`, …) used to be in this
 * list. v2.21.0 made that unnecessary: a declaration that carries a body now
 * ends at the brace that opens it, so a statement can no longer reach the
 * member reader at all. Keeping them would have hidden a real range error
 * behind a longer blacklist.
 */
const NON_MEMBER_WORDS = new Set(['class', 'interface', 'enum', 'record'])

function parseMember(line: string, index: number): ApiMember | undefined {
  const withoutAnnotations = line.replace(/@[\w.]+(?:\([^)]*\))?/g, ' ').replace(/\s+/g, ' ').trim()
  if (withoutAnnotations === '' || withoutAnnotations.startsWith('}') || withoutAnnotations.startsWith('package ')) return undefined
  if (withoutAnnotations.startsWith('import ')) return undefined
  if (/^(return|throw|if|for|while|switch|case|try|catch|else|new)\b/.test(withoutAnnotations)) return undefined

  const words = withoutAnnotations.split(' ')
  const modifiers: string[] = []
  let cursor = 0
  while (cursor < words.length && MODIFIERS.has(words[cursor] as string)) {
    modifiers.push(words[cursor] as string)
    cursor += 1
  }
  const visibility = visibilityOf(modifiers)
  const rest = words.slice(cursor).join(' ')
  if (rest === '') return undefined
  if (TYPE_DECL.test(` ${rest}`)) return undefined

  const parenIndex = rest.indexOf('(')
  if (parenIndex >= 0) {
    const before = rest.slice(0, parenIndex).trim()
    const closeIndex = matchingParen(rest, parenIndex)
    // A `(` is not the start of a parameter list when an `=` came first: that is
    // an initialiser, and `List.of("a", "b")` must stay a field.
    const head = closeIndex < 0 || before.includes('=') ? [] : before.split(' ')
    const name = head[head.length - 1] as string
    const usable =
      head.length === 0
        ? undefined
        : /^[A-Za-z_$][\w$]*$/.test(name) && !NON_MEMBER_WORDS.has(name)
          ? name
          : undefined
    // A declaration that does not name a method falls through: `private final
    // Logger LOG = LoggerFactory.get();` is a field, not a method called `get`.
    if (usable === undefined && !withoutAnnotations.endsWith(';')) return undefined
    if (usable !== undefined) {
      const returnType = head.length > 1 ? head.slice(0, -1).join(' ') : ''
      // A constructor has no return type; name must equal the enclosing type, but
      // we cannot know that here, so constructors are reported with an empty type
      // and the comparator matches them by name + params.
      const params = paramsOf(rest.slice(parenIndex + 1, closeIndex))
      return {
        kind: 'method',
        name,
        params,
        type: returnType === '' ? '' : simpleType(returnType),
        visibility,
        modifiers,
        line: index + 1,
        text: `${visibility} ${name}(${params.join(', ')})`,
      }
    }
  }

  if (!withoutAnnotations.endsWith(';')) return undefined
  const declaration = rest.replace(/;$/, '').replace(/=.*$/, '').trim()
  const parts = declaration.split(' ')
  if (parts.length < 2) return undefined
  const name = parts[parts.length - 1] as string
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return undefined
  const type = parts.slice(0, -1).join(' ')
  return {
    kind: 'field',
    name,
    params: [],
    type: simpleType(type),
    visibility,
    modifiers,
    line: index + 1,
    text: `${visibility} ${simpleType(type)} ${name}`,
  }
}

interface KotlinMemberOptions {
  /** The unstripped line this member came from — string literals survive there. */
  raw?: string
  /** Resolve a file-local `typealias` name to the type it stands for. */
  resolve?: (type: string) => string
  /** Annotations written on their own line above this declaration. */
  annotations?: readonly KotlinAnnotation[]
  /** The text after `=`, already followed past the line when its brackets stay open. */
  expression?: string
}

/**
 * A trailing clause that is not part of the declared type: an accessor
 * (`get() = …`, `set(value) { … }`) or a delegation (`by lazy { … }`).
 */
function withoutAccessor(text: string): string {
  return text.replace(/\s+(?:get|set)\s*\([\s\S]*$/, '').replace(/\s+by\s+[\s\S]*$/, '')
}

/**
 * Split `Block.id: String = "x"` into its declarator, declared type and
 * initializer.
 *
 * The declarator is found by scanning rather than by a pattern, because the three
 * parts are separated by the same characters a type uses: `Map<String, Int>` has a
 * comma inside brackets, a function type has `->`, and a receiver may carry
 * generics of its own (`val <T> List<T>.second: T`).
 */
function splitKotlinDeclarator(rest: string): { declarator: string; declared: string; initializer: string | undefined } {
  let depth = 0
  let colon = -1
  let equals = -1
  for (let index = 0; index < rest.length; index += 1) {
    const char = rest[index] as string
    if (char === '<' || char === '(' || char === '[') depth += 1
    else if (char === '>' || char === ')' || char === ']') depth = Math.max(0, depth - 1)
    else if (depth === 0 && colon < 0 && char === ':' && rest[index + 1] !== ':') colon = index
    else if (depth === 0 && char === '=' && rest[index + 1] !== '=' && !'=!<>'.includes(rest[index - 1] ?? '')) {
      equals = index
      break
    }
  }
  if (equals >= 0 && colon >= 0 && equals < colon) colon = -1
  const cut = colon >= 0 ? colon : equals >= 0 ? equals : rest.length
  return {
    declarator: rest.slice(0, cut).trim(),
    declared: colon < 0 ? '' : withoutAccessor(rest.slice(colon + 1, equals >= 0 ? equals : undefined)).trim(),
    initializer: equals < 0 ? undefined : rest.slice(equals + 1),
  }
}

/**
 * The accessor name the JVM gives a Kotlin property: `id` is `getId`, and a
 * name that already reads as a question (`isOpen`) keeps it, because the Kotlin
 * convention is that its getter is `isOpen()` and its setter `setOpen(value)`.
 */
function accessorNames(name: string): { getter: string; setter: string } {
  if (/^is[A-Z]/.test(name)) {
    return { getter: name, setter: 'set' + name.slice(2) }
  }
  const capitalized = name.charAt(0).toUpperCase() + name.slice(1)
  return { getter: 'get' + capitalized, setter: 'set' + capitalized }
}

/**
 * The value of a `const val`, when it is a plain literal. A `const val` is inlined
 * at every call site, so two versions of a library that differ only in such a
 * value behave differently to code that was compiled against the older one. An
 * initialiser that is an expression (`1 + 2`, `FOO.size`) is left unknown rather
 * than compared by its spelling.
 */
function constantLiteral(text: string): string | undefined {
  const trimmed = text.trim().replace(/;$/, '').trim()
  if (trimmed === '') return undefined
  if (/^(?:true|false)$/.test(trimmed)) return trimmed
  if (/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?[fFdDlL]?$/.test(trimmed)) {
    const numeric = Number(trimmed.replace(/[fFdDlL]$/, ''))
    return Number.isFinite(numeric) ? String(numeric) : trimmed
  }
  if (/^-?0[xX][0-9a-fA-F]+[lL]?$/.test(trimmed)) return trimmed.toLowerCase()
  if (/^"(?:[^"\\\n]|\\.)*"$/.test(trimmed)) return trimmed
  if (/^'(?:[^'\\\n]|\\.)*'$/.test(trimmed)) return trimmed
  return undefined
}

/**
 * Which declared parameters carry a default value, read from the parameter-list
 * text. `@JvmOverloads` turns each trailing default into an extra Java entry
 * point, so the mask decides how many overloads the compiler emits.
 *
 * This is the no-metadata fallback: a source tree has no `kotlin.Metadata`. A
 * compiled class carries it, and the decoder exposes each function's default
 * flags as {@link KotlinDeclaration.valueParameters} (see
 * {@link kotlinDefaultMaskOfMetadata} and `ktDeclaresDefaultValue` in
 * `core/kotlin-metadata.ts`).
 */
function kotlinDefaultMask(list: string): boolean[] {
  const inner = list.trim()
  if (inner === '') return []
  return splitTopLevel(inner).map((part) => {
    const withoutAnnotations = part.replace(/@\w+(?:\([^)]*\))?/g, ' ')
    let depth = 0
    for (let index = 0; index < withoutAnnotations.length; index += 1) {
      const char = withoutAnnotations[index]
      if (char === '<' || char === '(' || char === '[' || char === '{') depth += 1
      else if (char === '>' || char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1)
      else if (char === '=' && depth === 0) {
        const previous = withoutAnnotations[index - 1]
        const next = withoutAnnotations[index + 1]
        if (previous !== '=' && previous !== '!' && previous !== '<' && previous !== '>' && next !== '=') return true
      }
    }
    return false
  })
}

/**
 * Default-value mask for one Kotlin function from its decoded `kotlin.Metadata`:
 * bit 1 of each `ValueParameter.flags` word (`HAS_DEFAULT_VALUE`, value 2).
 * Returns `undefined` when the metadata is absent or records no parameters, so
 * the caller can fall back to the source-text heuristic above.
 */
export function kotlinDefaultMaskOfMetadata(
  metadata: KotlinMetadata | undefined,
  functionName: string,
): boolean[] | undefined {
  const entry = metadata?.functions.find((fn) => fn.name === functionName)
  if (entry?.valueParameters === undefined) return undefined
  return entry.valueParameters.map((parameter) => parameter.declaresDefaultValue)
}

/**
 * The accessor pair a Kotlin property compiles to: `getX(): T`, plus `setX(v: T)`
 * for a `var`. `isX` keeps its name rather than becoming `getIsX`, and a
 * `@get:JvmName` / `@set:JvmName` renames one accessor of the pair. An extension
 * property differs only in the receiver the compiler puts in front.
 */
function accessorMembers(options: {
  name: string
  type: string
  mutable: boolean
  visibility: ApiVisibility
  modifiers: string[]
  annotations: readonly KotlinAnnotation[]
  line: number
  prefix: string[]
}): ApiMember[] {
  const names = accessorNames(options.name)
  const getterName = jvmNameOf(options.annotations, 'get') ?? names.getter
  const setterName = jvmNameOf(options.annotations, 'set') ?? names.setter
  const getter: ApiMember = {
    kind: 'method',
    name: getterName,
    params: options.prefix,
    type: options.type,
    visibility: options.visibility,
    modifiers: options.modifiers,
    line: options.line,
    text: `${options.visibility} fun ${getterName}(${options.prefix.join(', ')})${options.type === '' ? '' : `: ${options.type}`}`,
  }
  if (!options.mutable) return [getter]
  return [
    getter,
    {
      kind: 'method',
      name: setterName,
      params: [...options.prefix, options.type],
      type: 'void',
      visibility: options.visibility,
      modifiers: options.modifiers,
      line: options.line,
      text: `${options.visibility} fun ${setterName}(${[...options.prefix, options.type].join(', ')})`,
    },
  ]
}

/** A Kotlin `fun`, `val` or `var` at type-body depth. */
function parseKotlinMember(line: string, index: number, options: KotlinMemberOptions = {}): ApiMember[] {
  const leading = stripLeadingAnnotations(line)
  const text = leading.body
  const resolve = options.resolve ?? ((type: string): string => type)
  const raw = options.raw ?? line
  // Annotations are read off the unstripped line whenever there is one: the
  // stripped line has its string literals blanked, so `@JvmName("takeNow")`
  // would arrive without its argument. `@JvmStatic` and friends usually sit on
  // their own line, so the caller carries those down as well.
  const literalLeading = options.raw === undefined ? leading : stripLeadingAnnotations(options.raw)
  const annotations: KotlinAnnotation[] = [...(options.annotations ?? []), ...literalLeading.annotations]
  if (text === '') return []
  if (/^(package|import|return|throw|if|for|while|when|try|catch|else)\b/.test(text)) return []

  const fun = KT_FUN_START.exec(text)
  if (fun !== null) {
    const modifiers = (fun[1] ?? '').trim().split(/\s+/).filter((piece) => piece !== '')
    const afterFun = (fun[0] ?? '').length
    const open = kotlinParameterListOpen(text, afterFun)
    if (open < 0) return []
    const head = text.slice(afterFun, open)
    const generics = kotlinTypeParameters(head)
    // The type-parameter list is cut by bracket, not by pattern: `fun <K :
    // Comparable<K>, V> pairOf(…)` has a `>` inside its own bound, and
    // `/^<[^>]*>/` stopped there — the residue `, V> pairOf` then read as a
    // receiver, the signature could not be parsed, and the member was dropped
    // from the surface entirely. A dropped member makes a breaking change
    // invisible to the diff.
    const headText = head.trim()
    const headAngle = headText.startsWith('<') ? matchingAngle(headText, 0) : -1
    const withoutGenerics = headAngle < 0 ? headText : headText.slice(headAngle + 1).trim()
    const signature = splitKotlinSignatureHead(withoutGenerics)
    if (signature === undefined) return []
    const close = matchingParen(text, open)
    if (close < 0) return []
    const after = text.slice(close + 1)
    const returnMatch = /^\s*:\s*([^{=]+)/.exec(after)
    // `text` and `raw` share their offsets, so the expression after `=` is read
    // from `raw`: the comment/string stripper has blanked it in `text`.
    const rawTail = leading.offset + close + 1 < raw.length ? raw.slice(leading.offset + close + 1) : after
    // An extension's receiver is its first parameter on the JVM.
    const receiver = signature.receiver === '' ? '' : resolve(signature.receiver)
    const declared = kotlinParamsOf(text.slice(open + 1, close), resolve)
    const params = receiver === '' ? declared : [receiver, ...declared]
    const visibility = kotlinVisibilityOf(modifiers, annotations)
    const declaredReturn = returnMatch?.[1] !== undefined ? returnMatch[1] : undefined
    const type =
      declaredReturn !== undefined
        ? generics.includes(simpleType(declaredReturn))
          ? ''
          : resolve(declaredReturn)
        : resolve(inferBodyType(options.expression ?? rawTail) || inferBodyType(after))
    // `@JvmName` renames the method itself in the class file, so the name a Java
    // caller links against is the annotated one.
    const name = jvmNameOf(annotations, '') ?? signature.name
    // The mark is read from the declaration, never from the canonical type: the
    // canonical form dropped it on purpose (the descriptor has no such bit).
    const declaredNullability = kotlinNullability(text.slice(open + 1, close))
    const base: ApiMember = {
      kind: 'method',
      name,
      params,
      type,
      visibility,
      modifiers,
      line: index + 1,
      text: `${visibility} fun ${receiver === '' ? '' : `${receiver}.`}${name}(${params.join(', ')})${type === '' ? '' : `: ${type}`}`,
      jvmStatic: annotationNames(annotations).includes('JvmStatic') ? true : undefined,
      nullability: {
        type: declaredReturn === undefined ? undefined : declaredReturn.trim().endsWith('?'),
        params: receiver === '' ? declaredNullability : [signature.receiver.trim().endsWith('?'), ...declaredNullability],
      },
    }
    // `@JvmOverloads` makes the compiler emit one extra entry point per trailing
    // parameter that has a default: `build(a: Int = 1, b: String = "x")` is also
    // `build()` and `build(int)`. Without those the rewrite from a Java overload
    // set looks like two removed methods. The synthetic `$default` bridges are not
    // part of the surface, so nothing is added for a plain default.
    if (!annotationNames(annotations).includes('JvmOverloads')) return [base]
    const defaults = kotlinDefaultMask(text.slice(open + 1, close))
    let trailing = 0
    while (trailing < defaults.length && (defaults[defaults.length - 1 - trailing] as boolean)) trailing += 1
    const overloads: ApiMember[] = []
    for (let dropped = 1; dropped <= trailing; dropped += 1) {
      const kept = declared.slice(0, declared.length - dropped)
      const shape = receiver === '' ? kept : [receiver, ...kept]
      overloads.push({
        ...base,
        params: shape,
        text: `${visibility} fun ${receiver === '' ? '' : `${receiver}.`}${name}(${shape.join(', ')})${type === '' ? '' : `: ${type}`}`,
      })
    }
    return [base, ...overloads]
  }

  const property = KT_PROPERTY_START.exec(text)
  if (property !== null) {
    const modifiers = (property[1] ?? '').trim().split(/\s+/).filter((piece) => piece !== '')
    const keyword = property[2] === 'var' ? 'var' : 'val'
    const head = withoutAccessor((property[3] ?? '').trim())
    const parts = splitKotlinDeclarator(head)
    const declarator = withoutAccessor(parts.declarator)
    const generics = kotlinTypeParameters(declarator)
    const withoutGenerics = declarator.trim().replace(/^<[^>]*>/, '')
    const signature = splitKotlinSignatureHead(withoutGenerics)
    if (signature === undefined) return []
    const declared = parts.declared
    const initializer = parts.initializer
    const visibility = kotlinVisibilityOf(modifiers, annotations)
    const equals = initializer === undefined ? -1 : text.indexOf('=')
    const rawInitializer =
      options.expression === undefined
        ? equals >= 0 && leading.offset + equals + 1 < raw.length
          ? raw.slice(leading.offset + equals + 1)
          : (initializer ?? '')
        : options.expression.replace(/^\s*=/, '')
    const receiver = signature.receiver === '' ? '' : resolve(signature.receiver)
    // An initializer this reader cannot type is unknown, not `Any` — guessing here
    // turns every unreadable property into a reported type change. A property with
    // no declared type and no initializer (`val x get() = …`) is unknown too.
    const type =
      declared !== ''
        ? generics.includes(simpleType(declared))
          ? ''
          : resolve(declared)
        : initializer === undefined
          ? receiver === ''
            ? 'Any'
            : ''
          : resolve(inferExpressionType(rawInitializer))
    // A property is a field only when the compiler leaves a field behind.
    // `const val` is a compile-time constant the compiler copies into every call
    // site, so its value is part of what a caller sees; `@JvmField` asks the
    // compiler to skip the accessors. Everything else compiles to accessor
    // methods, and those methods — not the private backing field — are what a
    // consumer links against.
    const isJvmField = modifiers.includes('const') || annotationNames(annotations).includes('JvmField')
    if (receiver === '' && isJvmField) {
      const constant = modifiers.includes('const') && initializer !== undefined ? constantLiteral(rawInitializer) : undefined
      return [
        {
          kind: 'field',
          name: signature.name,
          params: [],
          type,
          visibility,
          modifiers,
          line: index + 1,
          text: `${visibility} val ${signature.name}${type === '' ? '' : `: ${type}`}`,
          jvmStatic: true,
          value: constant === '' ? undefined : constant,
          nullability: declared === '' ? undefined : { type: declared.trim().endsWith('?') },
        },
      ]
    }
    // Every other property is the accessor pair, and a member property and an
    // extension property differ only in the receiver the extension puts in front
    // — a member property has none.
    const accessors = accessorMembers({
      name: signature.name,
      type,
      mutable: keyword === 'var',
      visibility,
      modifiers,
      annotations,
      line: index + 1,
      prefix: receiver === '' ? [] : [receiver],
    })
    // The mark lives on the property, so the getter's result and the setter's
    // single parameter carry it. A property whose type was inferred says nothing
    // and gets nothing: unknown is not "not nullable".
    const nullable = declared === '' ? undefined : declared.trim().endsWith('?')
    if (nullable !== undefined) {
      for (const member of accessors) {
        member.nullability = member.params.length > 0 ? { params: [nullable] } : { type: nullable }
      }
    }
    return accessors
  }
  return []
}

function matchingParen(text: string, open: number): number {
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}



interface TypeScope {
  type: ApiType
  bodyDepth: number
}

/** Read every top-level type and its members from a source set. */
export function extractApi(sources: readonly ProjectSource[]): ApiType[] {
  const types: ApiType[] = []
  // A `typealias` is visible to the whole package, so the aliases are gathered
  // across files before any file is read. Packages stay apart: a name aliased in
  // `demo.api` means nothing in `demo.impl`.
  const packageAliases = collectPackageAliases(sources)
  // A file's facade class usually holds that one file's top-level declarations,
  // but `@file:JvmMultifileClass` shares one JVM class between several files, so
  // the facades are collected here and merged by fully qualified name below.
  const facades = new Set<ApiType>()
  for (const source of sources) {
    const language = source.language ?? (source.relative.toLowerCase().endsWith('.kt') ? 'kotlin' : 'java')
    const before = types.length
    if (language === 'kotlin') types.push(...extractKotlin(source, packageAliases, facades))
    else types.push(...extractJava(source))
    // Remember which text each type came from: two entries can carry one path,
    // and the tie has to be settled by the sources, not by the caller (see
    // `compareSourceEntries`).
    for (let index = before; index < types.length; index += 1) sourceTexts.set(types[index], source.text)
  }
  return orderBySource(mergeFacades(types, facades))
}

/**
 * Order the answer by the file each type came from, so the list is a function of
 * the sources and not of the order the caller listed them in.
 *
 * Reading file by file inherits the caller's order, and every module hands
 * `extractApi` whatever its own directory walk produced: the same source set
 * listed another way then came back with the types in another order. Only the
 * files are sorted — the sort is stable, so the declarations of one file stay in
 * the order they are written in, which is the one order the sources themselves
 * carry. Two entries that carry the same path are told apart by
 * `compareSourceEntries()`, so even those do not fall back to the caller's order.
 */
function orderBySource(types: readonly ApiType[]): ApiType[] {
  return [...types].sort(compareSourceEntries)
}

/**
 * Which text each type was read from.
 *
 * A `WeakMap` rather than a field on `ApiType`: this is a fact about the reading,
 * not about the API, and it must not travel into reports or SARIF. It is asked
 * only when two entries claim the same path (see `compareSourceEntries`).
 */
const sourceTexts = new WeakMap<ApiType, string>()

/**
 * Order two entries of the same source set the way the sources decide it.
 *
 * `relative` alone is not a total order: two entries can carry the very same
 * path — the same file handed in twice, from two revisions, or through a caller
 * that concatenated two walks. Sorting by path alone then fell back to the
 * caller's order for those ties, so the same source set read back with the types
 * swapped, and two facades carrying one path even answered with a different
 * return type for a clashing signature.
 *
 * The keys therefore reach one level deeper: when the paths are equal, the texts
 * they were read from decide; only when those are equal too does the comparator
 * return 0. That keeps the one order that *is* the sources' own — the order the
 * declarations of one file are written in — because every type read from one
 * file carries that file's text, ties, and a stable sort leaves them where the
 * reader put them.
 */
function compareSourceEntries(left: ApiType, right: ApiType): number {
  if (left.relative !== right.relative) return left.relative < right.relative ? -1 : 1
  const leftText = sourceTexts.get(left) ?? ''
  const rightText = sourceTexts.get(right) ?? ''
  if (leftText !== rightText) return leftText < rightText ? -1 : 1
  return 0
}
/**
 * Fold facades that share a fully qualified name into the first one.
 *
 * `@file:JvmName("Utils") @file:JvmMultifileClass` in two files is legal Kotlin
 * and produces **one** class `Utils` holding both files' static members. Read
 * file by file, each facade held exactly half — two types with one name, and a
 * jar comparison that reported half of each as added and the other half as
 * removed. Only facades are merged: a facade that collides with a real class of
 * the same name is not valid Kotlin, and silently folding it into that class
 * would hide the mistake.
 */
function mergeFacades(types: readonly ApiType[], facades: ReadonlySet<ApiType>): ApiType[] {
  const groups = new Map<string, ApiType[]>()
  for (const type of types) {
    if (!facades.has(type)) continue
    const bucket = groups.get(type.fqn)
    if (bucket === undefined) groups.set(type.fqn, [type])
    else bucket.push(type)
  }
  // The contributions are ordered like the whole list is (`compareSourceEntries`),
  // not by the order the caller listed the files. `extractApi` hands its caller
  // whatever order it walked, and two files of one multifile class used to arrive
  // in that order: the same source set then read with the members in a different
  // order, took its `relative` and `line` from a different file, and — when two
  // files declared the same signature — even answered with a different return
  // type. Ordering by what the entries say makes the merge a function of the
  // sources alone, including the two entries that carry one path.
  const base = new Map<string, ApiType>()
  for (const [fqn, bucket] of groups) {
    const ordered = [...bucket].sort(compareSourceEntries)
    const first = ordered[0] as ApiType
    base.set(fqn, first)
    if (ordered.length === 1) continue
    for (const contribution of ordered) {
      if (contribution === first) continue
      first.members.push(...contribution.members)
    }
    dedupeMembers(first)
  }
  const merged: ApiType[] = []
  for (const type of types) {
    if (!facades.has(type)) {
      merged.push(type)
      continue
    }
    // One entry per facade: the one the canonical order picked, kept in the
    // place that contribution sat in the caller's list. `orderBySource()` below
    // then sorts the whole list by file, so this slot only decides where the
    // merged type sits among the declarations of its own file.
    if (base.get(type.fqn) === type) merged.push(type)
  }
  return merged
}

/** Every Kotlin `typealias` in the project, grouped by the package that owns it. */
function collectPackageAliases(sources: readonly ProjectSource[]): Map<string, Map<string, TypeAlias>> {
  const collected = new Map<string, Map<string, TypeAlias>>()
  for (const source of sources) {
    const language = source.language ?? (source.relative.toLowerCase().endsWith('.kt') ? 'kotlin' : 'java')
    if (language !== 'kotlin') continue
    // `masked` is the same line count as the file, so line numbers stay true.
    const masked = maskSourceLines(source.text, { nestedBlockComments: true })
    const plain = collectTypeAliases(masked)
    if (plain.size === 0) continue
    const packageName = packageOf(masked)
    const imports = importsOf(masked)
    const scope: AliasScope = {
      packageName,
      imports: imports.exact,
      starImports: imports.star,
      fileAliases: plain,
    }
    const aliases = scopeAliases(plain, scope)
    const existing = collected.get(packageName)
    if (existing === undefined) collected.set(packageName, new Map(aliases))
    else {
      for (const [alias, target] of aliases) if (!existing.has(alias)) existing.set(alias, target)
    }
  }
  return collected
}

/** The `package` a Kotlin file declares, or `''` for the default package. */
function packageOf(masked: readonly string[]): string {
  for (const line of masked) {
    const found = /^\s*package\s+([\w.]+)\s*$/.exec(line)
    if (found?.[1] !== undefined) return found[1]
  }
  return ''
}

/**
 * The facade class a Kotlin compiler gives this file: `Utils.kt` → `UtilsKt`, and
 * `@file:JvmName("Checks")` overrides it. Kotlin capitalises the first letter and
 * replaces characters a class name cannot hold with `_`.
 */
function fileFacadeName(relative: string, lines: readonly string[]): string {
  for (const line of lines) {
    const named = /^\s*@file\s*:\s*JvmName\s*\(\s*"([^"]+)"\s*\)/.exec(line)
    if (named?.[1] !== undefined) return named[1]
  }
  const base = relative.slice(Math.max(relative.lastIndexOf('/'), relative.lastIndexOf('\\')) + 1)
  const bare = base.replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_]/g, '_')
  const first = bare.slice(0, 1)
  return `${first === '' ? 'File' : first.toUpperCase()}${bare.slice(1)}Kt`
}

function topLevelEquals(text: string): number {
  let depth = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string
    if (char === '(' || char === '[' || char === '{') depth += 1
    else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1)
    else if (depth === 0 && char === '=') {
      const next = text[index + 1] ?? ''
      const previous = text[index - 1] ?? ''
      if (next === '=' || next === '>' || previous === '=' || previous === '!' || previous === '<' || previous === '>') continue
      return index
    }
  }
  return -1
}

/**
 * A record's components are its API, and its API is the accessor, not the field.
 *
 * `record R(int a)` declares a private final field `a` and a public accessor
 * `a()`. Another class can only reach the accessor by name, and the accessor is
 * the only one of the two that exists in the class file a caller links against.
 * A source reader that reported nothing here disagreed with the compiled reader
 * about every record it ever saw: `a()` read as an added method on one side and
 * a removed one on the other, on a pair that had not changed at all.
 *
 * The canonical constructor is deliberately not reported. `compiledMember()`
 * skips `<init>`, so both readers already agree that constructors are not part
 * of the surface; adding one here would invent the disagreement this function
 * exists to remove.
 */
function recordAccessorMembers(afterName: string, line: number): ApiMember[] {
  const head = afterName.trim()
  let at = 0
  // The type-parameter list is skipped by bracket, not by pattern:
  // `record P<T extends Comparable<T>>(T a)` carries a `>` inside its own bound.
  if (head.startsWith('<')) {
    const angleClose = matchingAngle(head, 0)
    if (angleClose < 0) return []
    at = angleClose + 1
  }
  const open = head.indexOf('(', at)
  if (open < 0) return []
  const close = matchingParen(head, open)
  // Half a header is not a component list: `record R(int a` has already failed
  // the balance check elsewhere, and reading components out of it would invent
  // members that no caller can see.
  if (close < 0) return []
  const members: ApiMember[] = []
  for (const entry of splitAtTopLevel(head.slice(open + 1, close), ',', { angles: true })) {
    // An annotation carries its own parentheses and its own commas, and none of
    // it is the component's type.
    const declaration = stripLeadingAnnotations(entry).body.trim()
    if (declaration === '') continue
    const cut = declaration.lastIndexOf(' ')
    if (cut < 0) continue
    const name = declaration.slice(cut + 1).trim()
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue
    const declared = declaration.slice(0, cut).trim()
    // A varargs component is an array accessor: `String... xs` reads as `xs()`.
    const type = simpleType(declared.endsWith('...') ? `${declared.slice(0, -3)}[]` : declared)
    if (type === '') continue
    members.push({
      kind: 'method',
      name,
      params: [],
      type,
      visibility: 'public',
      modifiers: [],
      line,
      text: `public ${name}()`,
    })
  }
  return members
}

/**
 * A record may spell out an accessor the class file would have implied, and a
 * member is one entry per name and parameter list. Without this the implied one
 * and the written one both survive and the pair reads as a duplicate.
 */
function dedupeMembers(type: ApiType): void {
  const seen = new Set<string>()
  type.members = type.members.filter((member) => {
    const key = `${member.kind}|${member.name}|${member.params.join(',')}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function extractJava(source: ProjectSource): ApiType[] {
  const types: ApiType[] = []
  const maskedText = maskSource(source.text)
  const lineStarts: number[] = [0]
  for (let at = 0; at < maskedText.length; at += 1) {
    if (maskedText[at] === '\n') lineStarts.push(at + 1)
  }
  /** The 1-based line an offset falls on. */
  const lineAt = (offset: number): number => {
    let low = 0
    let high = lineStarts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if ((lineStarts[middle] as number) <= offset) low = middle
      else high = middle - 1
    }
    return low + 1
  }
  const packageMatch = /(?:^|[\r\n])[ \t]*package\s+([\w.]+)\s*;/.exec(maskedText)
  const packageName = packageMatch?.[1] ?? ''

  /**
   * One pass over a body, one declaration at a time.
   *
   * A Java declaration ends at a `;` outside every bracket, or at the `}` that
   * closes its body — never at the end of a line. A `{` on the next line, a
   * signature broken after the comma, and a body that opens and closes on the
   * same line are all the same thing to this reader.
   */
  const readDeclarations = (from: number, to: number, owner: TypeScope | undefined): void => {
    for (const span of javaDeclarationSpans(maskedText, from, to)) {
      const leading = stripLeadingAnnotations(maskedText.slice(span.start, span.end))
      const body = leading.body
      const bodyAt = span.start + leading.offset
      const head = body.trim()
      if (head === '' || head.startsWith('package ') || head.startsWith('import ')) continue
      const line = lineAt(bodyAt)

      const bodyOpen = bodyBrace(body)
      // The header is flattened: a class declaration may break after `extends`,
      // and every header pattern below is written for one line.
      const header = (bodyOpen < 0 ? body : body.slice(0, bodyOpen)).replace(/\s+/g, ' ').trim()
      const typeMatch = TYPE_DECL.exec(header)
      if (typeMatch !== null && typeMatch[3] !== undefined) {
        const modifiers = (typeMatch[1] ?? '').trim().split(/\s+/).filter(Boolean)
        const keyword = typeMatch[2] ?? 'class'
        const kind: ApiType['kind'] =
          keyword === '@interface'
            ? 'annotation'
            : keyword === 'class'
              ? 'class'
              : keyword === 'interface'
                ? 'interface'
                : keyword === 'enum'
                  ? 'enum'
                  : 'record'
        const name = typeMatch[3]
        // `extends Base<String, Integer> implements Runnable, Comparable<Wide>`
        // is one clause, and only the commas of the *last* list are separators
        // for the splitter: cutting the whole clause on commas kept
        // `extends Base<…> implements Runnable` as one part, so the first
        // supertype swallowed the keyword and every interface after it was lost
        // — a dropped interface is a breaking change nobody would see. The two
        // keywords become separators, but only where they really are keywords:
        // `supertypeClauseText()` reads them off the token stream at angle depth
        // zero and drops the head groups that are not supertypes at all.
        const suffix = supertypeClauseText(typeMatch[4] ?? '')
        const supertypes = splitTopLevel(suffix)
          .map((part) => simpleType(part))
          .filter((part) => part !== '')
        const ownerPrefix = owner === undefined ? packageName : owner.type.fqn
        const declared: ApiType = {
          fqn: ownerPrefix === '' ? name : `${ownerPrefix}.${name}`,
          name,
          kind,
          visibility: visibilityOf(modifiers),
          modifiers,
          supertypes,
          members: [],
          line,
          relative: source.relative,
        }
        types.push(declared)
        // `record R(int a)` has an `a()` that another class can call. Reading it
        // off the header, before the body is walked, keeps the declared position
        // of every component ahead of the methods the body spells out.
        if (declared.kind === 'record') {
          declared.members.push(...recordAccessorMembers(typeMatch[4] ?? '', line))
        }
        if (bodyOpen >= 0) {
          const bodyClose = matchingBrace(body, bodyOpen)
          const interiorEnd = bodyClose < 0 ? body.length : bodyClose
          let interiorFrom = bodyOpen + 1
          if (declared.kind === 'enum') {
            // Constants come first and end at the first `;` at that depth; a
            // constant may carry arguments and a body of its own.
            const semi = topLevelSemicolon(body, interiorFrom, interiorEnd)
            const constantsEnd = semi < 0 ? interiorEnd : semi
            readEnumConstants(declared, body.slice(interiorFrom, constantsEnd).replace(/\s+/g, ' '), line)
            interiorFrom = semi < 0 ? interiorEnd : semi + 1
          }
          readDeclarations(bodyAt + interiorFrom, bodyAt + interiorEnd, { type: declared, bodyDepth: 0 })
        }
        // A record that spells out `a()` and a record that does not are the same
        // API, so the implied accessor and the written one are one member.
        if (declared.kind === 'record') dedupeMembers(declared)
        continue
      }

      // A declaration that carries a body ends at the brace that opens it. The
      // statements inside that body are not declarations, and handing them to
      // the member reader is how `public Compact { validate(a); }` invented a
      // method called `validate` whose return type was `Compact {`. A
      // declaration that ends with `;` keeps its whole text: an initialiser with
      // an anonymous class body (`Runnable job = new Runnable() { … };`) has a
      // brace too, and the `;` is what proves it is a field rather than a
      // method.
      const headerOnly = bodyOpen >= 0 && !body.trimEnd().endsWith(';')
      const member = parseMember((headerOnly ? body.slice(0, bodyOpen) : body).replace(/\s+/g, ' '), line)
      if (member === undefined) continue
      // An interface member without a modifier is public by the JLS, and that is
      // how the compiler writes it: without this the two readers disagree about
      // every method an interface does not spell `public`. An annotation type is
      // an interface for this purpose — its elements are implicitly `public
      // abstract` too, and `int value();` was dropped here while the class file
      // reported `public abstract int value()`, so every annotation type read
      // from source lost all of its elements.
      const implicitPublic =
        owner?.type.kind === 'interface' || owner?.type.kind === 'annotation'
      const visible = member.visibility === 'package' && implicitPublic ? 'public' : member.visibility
      if (visible !== 'public' && visible !== 'protected') continue
      const placed = visible === member.visibility ? member : { ...member, visibility: visible }
      if (owner === undefined) continue
      owner.type.members.push(placed)
    }
  }

  readDeclarations(0, maskedText.length, undefined)
  return types
}

/**
 * Where each Java declaration ends.
 *
 * The rule is the grammar's, not the line's: a declaration runs to the `;` that
 * sits outside every bracket, or to the `}` that closes the body it opened. This
 * is the whole difference between reading a class and guessing at one.
 */
function javaDeclarationSpans(
  text: string,
  from: number,
  to: number,
): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = []
  let start = -1
  let braces = 0
  let brackets = 0
  let parens = 0
  for (let cursor = from; cursor < to; cursor += 1) {
    const char = text[cursor] as string
    if (start < 0) {
      if (/\s/.test(char)) continue
      start = cursor
    }
    if (char === '{') {
      braces += 1
      continue
    }
    if (char === '}') {
      braces -= 1
      if (braces <= 0 && brackets === 0 && parens === 0) {
        braces = 0
        // A `}` that closes an initialiser is not the end of the declaration:
        // `Runnable job = new Runnable() { … };` runs on to its `;`.
        let after = cursor + 1
        while (after < to && /\s/.test(text[after] as string)) after += 1
        const ends = after < to && text[after] === ';' ? after + 1 : cursor + 1
        spans.push({ start, end: ends })
        cursor = ends - 1
        start = -1
      }
      continue
    }
    if (char === '[') {
      brackets += 1
      continue
    }
    if (char === ']') {
      brackets -= 1
      continue
    }
    if (char === '(') {
      parens += 1
      continue
    }
    if (char === ')') {
      parens -= 1
      continue
    }
    if (char === ';' && braces === 0 && brackets === 0 && parens === 0) {
      spans.push({ start, end: cursor + 1 })
      start = -1
    }
  }
  if (start >= 0) spans.push({ start, end: to })
  return spans
}

/**
 * The first `;` of a body that belongs to the body itself, not to something
 * inside it — the end of an enum's constants.
 *
 * Masked and counted by `scan.ts`: the local copy walked the raw text, so a
 * brace or a semicolon inside a string literal moved its depth and the region
 * ended in the wrong place.
 */
function topLevelSemicolon(text: string, from: number, to: number): number {
  return topLevelIndexOf(text, ';', { from, to })
}

/**
 * Kotlin surface: `class` / `object` / `interface` / `enum class` plus the `fun`
 * and `val` / `var` members a consumer can call. An `object` maps to the Java
 * `class` kind because that is what a caller compiles against; `companion object`
 * becomes `Companion`, its name in the bytecode.
 *
 * A Kotlin class header may span several lines (primary constructor) before its
 * body brace, so a type is kept as `awaitingBody` until the line that opens the
 * body arrives; a header with no brace at all (a bodyless data class) is closed
 * by the next declaration or the end of the file.
 */
function extractKotlin(
  source: ProjectSource,
  packageAliases: ReadonlyMap<string, Map<string, TypeAlias>> = new Map(),
  facades: Set<ApiType> = new Set(),
): ApiType[] {
  const types: ApiType[] = []
  const lines = source.text.split(/\r?\n/)
  const maskedText = maskSource(source.text, { nestedBlockComments: true })
  const masked = maskedText.split(/\r?\n/)
  const lineStarts: number[] = [0]
  for (let at = 0; at < maskedText.length; at += 1) {
    if (maskedText[at] === '\n') lineStarts.push(at + 1)
  }
  /** The 0-based line an offset falls on. */
  const lineAt = (offset: number): number => {
    let low = 0
    let high = lineStarts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if ((lineStarts[middle] as number) <= offset) low = middle
      else high = middle - 1
    }
    return low
  }
  let packageName = packageOf(masked)
  const fileAliases = collectTypeAliases(masked)
  const fileImports = importsOf(masked)
  const fileScope: AliasScope = {
    packageName,
    imports: fileImports.exact,
    starImports: fileImports.star,
    fileAliases,
  }
  const lookupAlias = (name: string, scope: AliasScope): AliasHit | undefined => aliasInScope(name, scope, packageAliases)
  // The written text goes in (a package qualifier survives), a canonical type
  // comes out: the surface still shows a simple name.
  const resolveAlias = (type: string): string => simpleType(resolveAliasType(type, lookupAlias, fileScope))

  /**
   * Kotlin puts a top-level `fun` or `val` on a file facade class: `Utils.kt`
   * becomes `UtilsKt`, and `@file:JvmName("X")` renames it. A Java caller sees
   * them as static members, so leaving them out reads as removed the moment a
   * Java helper class is rewritten as top-level Kotlin declarations.
   *
   * The facade is only made when a top-level declaration actually lands on it,
   * so a file with nothing public outside its types gets no facade. Private and
   * `internal` declarations are not published API (`internal` compiles to a
   * public static member with a `$module` name mangling, which no source reader
   * can match to a name).
   *
   * A `typealias` is a name for a type, not a declaration of one: the compiler
   * erases it, so no descriptor mentions it and a caller links against the
   * expanded type. It is therefore not an `ApiType` of its own, and it earns no
   * facade — but every use of it must be expanded, which is what
   * `collectTypeAliases()` is for. (The name does survive in `kotlin.Metadata`,
   * the protobuf this tool does not decode; a version that did could report
   * renames, at the cost of a source-side entry no jar can match.)
   */
  const facadeName = fileFacadeName(source.relative, lines)
  let facade: ApiType | undefined
  const ensureFacade = (): ApiType => {
    if (facade !== undefined) return facade
    const fqn = packageName === '' ? facadeName : `${packageName}.${facadeName}`
    facade = {
      fqn,
      name: facadeName,
      kind: 'class',
      visibility: 'public',
      modifiers: ['final'],
      supertypes: [],
      members: [],
      line: 1,
      relative: source.relative,
    }
    types.push(facade)
    facades.add(facade)
    return facade
  }

  /** The static view a Java caller gets of a top-level declaration. */
  const asTopLevelMember = (member: ApiMember): ApiMember => ({
    ...member,
    modifiers: member.kind === 'method' ? ['static'] : ['static', 'final'],
    text:
      member.kind === 'method'
        ? `${member.visibility} static ${member.name}(${member.params.join(', ')})${member.type === '' ? '' : `: ${member.type}`}`
        : `${member.visibility} static ${member.type} ${member.name}`,
  })

  /**
   * A member the compiler also emits on the enclosing type. `@JvmStatic fun
   * create()` inside `class Api { companion object { … } }` is `Api.create()` to a
   * Java caller, and `const val` / `@JvmField` properties land there the same way;
   * without the bridge the member reads as removed the moment a Java class is
   * rewritten as Kotlin. A narrowed companion narrows the bridge with it, and a
   * companion consumers cannot see carries no bridge at all.
   */
  const bridgeStaticMember = (scope: TypeScope, member: ApiMember): void => {
    if (member.jvmStatic !== true) return
    if (!scope.type.modifiers.includes('companion')) return
    if (!scope.type.fqn.endsWith('.Companion')) return
    const owner = types.find((candidate) => candidate.fqn === scope.type.fqn.slice(0, -'.Companion'.length))
    if (owner === undefined) return
    const visibility = narrowerVisibility(member.visibility, scope.type.visibility)
    if (visibility !== 'public' && visibility !== 'protected') return
    owner.members.push({
      kind: member.kind,
      name: member.name,
      params: [...member.params],
      type: member.type,
      visibility,
      modifiers: member.kind === 'method' ? ['static'] : ['static', 'final'],
      line: member.line,
      value: member.value,
      text:
        member.kind === 'method'
          ? `${visibility} static ${member.name}(${member.params.join(', ')})${member.type === '' ? '' : `: ${member.type}`}`
          : `${visibility} static ${member.type} ${member.name}`,
    })
  }

  /** A member of `scope`, when a consumer can see it. */
  const addMember = (scope: TypeScope, member: ApiMember): void => {
    // An interface member without a modifier is public: that is what the JLS says
    // and what the compiler writes into the class file, so both readers have to
    // agree on it.
    const visible = member.visibility === 'package' && scope.type.kind === 'interface' ? 'public' : member.visibility
    if (visible !== 'public' && visible !== 'protected') return
    const entry = visible === member.visibility ? member : { ...member, visibility: visible }
    scope.type.members.push(entry)
    bridgeStaticMember(scope, entry)
  }

  /**
   * Read the declarations that live in `maskedText[from, to)`, filing them under
   * `owner` or — when there is no owner — on the file facade.
   *
   * This replaces the line walk. A line is not a declaration: a type can be
   * written on one line, a body can run past the line it starts on, and a
   * `when` branch can hold braces of its own. Deciding a declaration's extent
   * once (`declarationSpans`) and then reading a whole declaration is what makes
   * those three shapes mean what their multi-line spellings mean.
   */
  const readDeclarations = (from: number, to: number, owner: TypeScope | undefined): void => {
    let carried: KotlinAnnotation[] = []
    for (const span of declarationSpans(maskedText, source.text, from, to)) {
      const index = lineAt(span.start)
      const maskedSpan = maskedText.slice(span.start, span.end)
      const rawSpan = source.text.slice(span.start, span.end)
      const maskedLeading = stripLeadingAnnotations(maskedSpan)
      const rawLeading = stripLeadingAnnotations(rawSpan)
      const annotations = [...carried, ...rawLeading.annotations]
      if (maskedLeading.body.trim() === '') {
        // An annotation on a line of its own belongs to whatever follows it, on
        // the same line or the next one.
        if (rawLeading.annotations.length > 0) carried = annotations
        continue
      }
      carried = []
      // The masked body and the written body start at the same offset and have
      // the same length, so an index into one is an index into the other.
      const body = maskedLeading.body
      const written = rawSpan.slice(rawLeading.offset)
      const bodyAt = span.start + rawLeading.offset

      // A declaration now runs to the end of its body, so the header has to be
      // flattened before a pattern written for a single line can read it: `.`
      // does not match a newline, and a multi-line class would otherwise read as
      // no type at all. The body itself keeps its newlines, because braces and
      // the members inside them are read from it.
      const headerOpen = bodyBrace(body)
      const header = (headerOpen < 0 ? body : body.slice(0, headerOpen)).replace(/\s+/g, ' ').trim()
      const typeMatch = KT_TYPE_DECL.exec(header)
      const companion = /^((?:(?:public|private|protected|internal)\s+)*)companion\s+object\b/.exec(header)
      let declared: ApiType | undefined

      if (typeMatch !== null && typeMatch[3] !== undefined) {
        const modifiers = (typeMatch[1] ?? '').trim().split(/\s+/).filter(Boolean)
        const keyword = (typeMatch[2] ?? 'class').replace(/\s+/g, ' ')
        const kind: ApiType['kind'] = keyword === 'interface' ? 'interface' : keyword === 'enum class' ? 'enum' : 'class'
        const name = typeMatch[3] as string
        const afterName = (typeMatch[4] ?? '').split('{')[0] ?? ''
        // The head is `Name [<type params>] [(primary constructor)] [: supertypes]`.
        // Both bracketed groups are skipped by matching, in that order: a type
        // parameter's bound carries its own `>`, and a supertype call carries its
        // own `)`, so slicing the tail by searching for the last `)` or the first
        // `:` read the wrong thing and dropped whole supertypes.
        const tail = kotlinSupertypeTail(afterName)
        const supertypes = splitAtTopLevel(tail, ',', { angles: true })
          .map((part) => resolveAlias(simpleType(supertypeEntry(part))))
          .filter((part) => part !== '' && part !== 'constructor')
        const ownerPrefix = owner === undefined ? packageName : owner.type.fqn
        declared = {
          fqn: ownerPrefix === '' ? name : `${ownerPrefix}.${name}`,
          name,
          kind,
          visibility: kotlinVisibilityOf(modifiers, annotations),
          modifiers,
          supertypes,
          members: [],
          line: index + 1,
          relative: source.relative,
        }
        // A value class is one `val` in its primary constructor, and the compiler
        // inlines that property's type into every signature that takes the class
        // by value. Read it here so the comparator can fold the two spellings.
        if (kind === 'class' && (modifiers.includes('value') || modifiers.includes('inline'))) {
          const primary = /\(([^)]*)\)/.exec(header)?.[1] ?? ''
          const parameters = kotlinTypeParameters(afterName)
          const bounds = kotlinTypeParameterBounds(afterName)
          const wrapped = splitTopLevel(primary)
            .map((param) => /^\s*val\s+[A-Za-z_]\w*\s*:\s*([^=]+)/.exec(param)?.[1])
            .filter((entry): entry is string => entry !== undefined && entry.trim() !== '')
            .map((entry) => resolveAlias(simpleType(entry)))
            .filter((entry) => entry !== '')
          if (wrapped.length === 1) {
            declared.valueClass = erasedUnderlying(wrapped[0] as string, parameters, bounds)
          }
        }
        // A `val` or `var` in the primary constructor is a property like any
        // other, with the same accessors. Reading it as a field — and only when
        // the class had no body — reported `getCount()` removed for every class
        // that carried its state in the constructor, which is most of them.
        const primaryParams = /\(([^)]*)\)/.exec(header)?.[1] ?? ''
        for (const param of splitTopLevel(primaryParams)) {
          const declaredProperty = /^\s*(?:(?:public|private|protected|internal|open|override|final)\s+)*\b(val|var)\b\s+([A-Za-z_]\w*)\s*:\s*([^=]+)/.exec(param)
          if (declaredProperty === null) continue
          const propertyName = declaredProperty[2] as string
          const propertyType = resolveAlias(simpleType(declaredProperty[3] as string))
          if (propertyType === '') continue
          declared.members.push(...accessorMembers({
            name: propertyName,
            type: propertyType,
            mutable: declaredProperty[1] === 'var',
            visibility: 'public',
            modifiers: [],
            annotations: [],
            line: index + 1,
            prefix: [],
          }))
        }
      } else if (companion !== null) {
        const ownerPrefix = owner === undefined ? packageName : owner.type.fqn
        declared = {
          fqn: ownerPrefix === '' ? 'Companion' : `${ownerPrefix}.Companion`,
          name: 'Companion',
          kind: 'class',
          visibility: kotlinVisibilityOf((companion[1] ?? '').trim().split(/\s+/).filter((piece) => piece !== ''), annotations),
          modifiers: ['companion'],
          supertypes: [],
          members: [],
          line: index + 1,
          relative: source.relative,
        }
      }

      if (declared !== undefined) {
        types.push(declared)
        const open = bodyBrace(body)
        if (open >= 0) {
          const close = matchingBrace(body, open)
          const inner = { type: declared, bodyDepth: 0 }
          const interiorEnd = close < 0 ? span.end : bodyAt + close
          if (declared.kind === 'enum') {
            // A Kotlin enum's constants come first and end at the first `;` at
            // that depth, exactly like a Java one — and a constant may carry a
            // body of its own (`A { fun g() {} }`), which is why this cannot be
            // decided per line: the span that carries a constant with a body has
            // a brace in it, and reading it as a member lost the constant.
            const semi = topLevelSemicolon(maskedText, bodyAt + open + 1, interiorEnd)
            const constantsEnd = semi < 0 ? interiorEnd : semi
            readEnumConstants(declared, maskedText.slice(bodyAt + open + 1, constantsEnd).replace(/\s+/g, ' '), index)
            readDeclarations(constantsEnd === interiorEnd ? interiorEnd : constantsEnd + 1, interiorEnd, inner)
            continue
          }
          readDeclarations(bodyAt + open + 1, interiorEnd, inner)
        }
        continue
      }

      // An enum's constants were read with its body, before this walk started:
      // a span that reaches here is a member. It used to be read as a constants
      // list whenever the span held no brace, which quietly ate every Kotlin
      // enum method written with an expression body (`fun f(): Int = 1`) — no
      // brace, so it was handed to the constant reader and answered nothing.

      // An initializer that runs past its line is handed over whole: the span ends
      // where the declaration ends, so there is no line to follow.
      const equals = topLevelEquals(body)
      const expression = equals < 0 ? undefined : written.slice(equals)
      const members = parseKotlinMember(body, index, { raw: written, resolve: resolveAlias, annotations, expression })
      if (members.length === 0) continue
      if (owner !== undefined) {
        for (const member of members) addMember(owner, member)
        continue
      }
      // A declaration outside every type belongs to the file facade.
      for (const member of members) {
        if (member.visibility !== 'public' && member.visibility !== 'protected') continue
        ensureFacade().members.push(asTopLevelMember(member))
      }
    }
  }

  readDeclarations(0, maskedText.length, undefined)
  // An alias leaves no trace in the class file, so a jar can only report one by
  // decoding `kotlin.Metadata`. Emitting the source side too is what lets the two
  // be compared: without an entry here an alias renamed in the source is
  // invisible, and one removed from the jar has nothing to be removed from.
  for (const entry of kotlinAliasEntries(masked)) {
    types.push({
      fqn: packageName === '' ? entry.name : `${packageName}.${entry.name}`,
      name: entry.name,
      kind: 'typealias',
      visibility: entry.visibility,
      modifiers: [],
      supertypes: [],
      members: [],
      line: entry.line,
      relative: source.relative,
    })
  }
  return types
}

/**
 * Whether `written` is already a type declaration, as far as it has been
 * written.
 *
 * Used to decide whether a line break in the middle of a type header continues
 * that header: `class C` followed by `: Base()` is one declaration, while
 * `val x` followed by `: Int` is a property whose type happens to start the next
 * line and must stay one declaration too — a `:` alone says nothing, so the
 * keyword in front of it decides.
 */
const TYPE_HEADER_SO_FAR =
  /^(?:(?:public|private|protected|internal|open|abstract|sealed|data|value|inline|annotation|inner|override|final|enum|fun|companion)\s+)*(?:class|interface|object)\b/

/**
 * Whether `written` is already a property or a function, as far as it has been
 * written.
 *
 * A `:` at the start of the next line after `val x` or `fun f()` is that
 * declaration's type, not the start of a new one — miss it and the member keeps
 * its name and its kind but loses its type (`getX` comes out as `Any`). Both
 * patterns are needed: the modifier list of a property starts with `val`, of a
 * function with `fun`, and either may be preceded by modifiers.
 */
const MEMBER_HEADER_SO_FAR =
  /^(?:(?:public|private|protected|internal|override|open|final|abstract|suspend|inline|operator|infix|tailrec|external|lateinit|const|annotation)\s+)*(?:val|var|fun)\b/

/**
 * The extent of every declaration in `text[from, to)`.
 *
 * Kotlin ends a declaration at a newline when nothing is left open — that is
 * grammar, not a guess — so the two real decisions are made here: a body ends
 * where its matching brace is, whatever line that is on, and a line that is
 * still open (a trailing `,` `=` `:` operator, an unclosed bracket) belongs to
 * the declaration it continues. A `}` that returns to the top level ends a
 * declaration too, unless the next token continues the same expression
 * (`else`, `catch`, `.` and friends), which is the one place a declaration body
 * is allowed to be followed by more of itself.
 *
 * A brace on its own line belongs to the declaration above it. Kotlin style
 * often writes `class C` / `{` on two lines, and closing at the newline left the
 * header as a declaration with no body: the members inside were filed against
 * nothing, so the type read as empty even though the jar side listed all of
 * them. The same lookahead keeps a `:` that starts the next line attached, which
 * is where a long supertype clause usually goes.
 */
function declarationSpans(
  text: string,
  raw: string,
  from: number,
  to: number,
): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = []
  let opened = -1
  let braces = 0
  let brackets = 0
  const close = (at: number): void => {
    if (opened >= 0 && text.slice(opened, at).trim() !== '') spans.push({ start: opened, end: at })
    opened = -1
  }
  for (let cursor = from; cursor < to; cursor += 1) {
    const char = text[cursor] as string
    if (opened < 0) {
      if (/\s/.test(char)) continue
      opened = cursor
    }
    if (char === '(' || char === '[') {
      brackets += 1
    } else if (char === ')' || char === ']') {
      brackets = Math.max(0, brackets - 1)
    } else if (char === '{') {
      braces += 1
    } else if (char === '}') {
      braces = Math.max(0, braces - 1)
      if (braces === 0 && brackets === 0) {
        const rest = text.slice(cursor + 1, to)
        if (!/^\s*(?:else\b|catch\b|finally\b|while\b|\.|\?\.|\?:|&&|\|\||[+\-*/])/.test(rest)) close(cursor + 1)
      }
    } else if (char === ';' && braces === 0 && brackets === 0) {
      close(cursor + 1)
    } else if (char === '\n' && braces === 0 && brackets === 0) {
      // The continuation test reads the raw text: a masked line ends with `=`
      // whenever its initialiser was a literal, and treating that as unfinished
      // swallows the rest of the file into one declaration.
      const written = raw.slice(opened, cursor).trimEnd()
      const last = written === '' ? '' : (written.slice(-1) as string)
      // An `import` or a `package` is one line, always — `import demo.types.*`
      // ends in an operator character and would otherwise swallow what follows.
      const alone = /^(?:import|package)\b/.test(written.trimStart())
      const continues = !alone && (/[,=:(+\-*/|&.<\[]/.test(last) || written.endsWith('->'))
      const next = /^\s*(\S)/.exec(text.slice(cursor + 1, to))?.[1] ?? ''
      const nextContinues = /\.|,|\)|\]|\?:|&&|\|\|/.test(next)
      // A body brace, a supertype clause or a type on the next line is part of
      // this declaration, not the start of a new one.
      const nextBelongs =
        next === '{' ||
        (next === ':' && (TYPE_HEADER_SO_FAR.test(written) || MEMBER_HEADER_SO_FAR.test(written)))
      if (!nextBelongs && !continues && (alone || !nextContinues)) close(cursor)
    }
  }
  close(to)
  return spans
}

/**
 * The brace that opens a declaration body: the first `{` outside a parameter
 * list. A `{` inside one is a default value or a lambda and does not open the
 * body, so counting from it would cut the body in the wrong place.
 */
function bodyBrace(text: string): number {
  let parens = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '(' || char === '[') {
      parens += 1
    } else if (char === ')' || char === ']') {
      parens = Math.max(0, parens - 1)
    } else if (char === '{') {
      if (parens === 0) return index
      const close = matchingBrace(text, index)
      if (close < 0) return -1
      index = close
    }
  }
  return -1
}

/**
 * Enum constants, written `RED` / `RED, GREEN;` / `A(1), B(2)`.
 *
 * The list is split at bracket depth zero with angle brackets **off**: a
 * constant's arguments are expressions, so `A(x < y ? 1 : 0), B` holds a
 * comparison rather than a generic, and counting it as a bracket swallowed the
 * separating comma — both constants disappeared from the surface. Strings are
 * masked, so a `,` inside one cannot split a constant either.
 */
function readEnumConstants(type: ApiType, statement: string, index: number): void {
  for (const piece of splitAtTopLevel(statement, ',')) {
    // `RED(1) { … }` is a constant with a body; the body says nothing about the
    // constant's name. The `{` is searched at depth zero, so a brace inside the
    // arguments (`A(new int[]{1, 2}[0])`) is not mistaken for the body's.
    const open = topLevelIndexOf(piece, '{')
    const name = enumConstantName((open < 0 ? piece : piece.slice(0, open)).replace(/;\s*$/, ''))
    if (name === undefined) continue
    type.members.push({
      kind: 'field',
      name,
      params: [],
      type: type.name,
      visibility: 'public',
      modifiers: ['static', 'final'],
      line: index + 1,
      text: `public ${type.name} ${name}`,
    })
  }
}



/** Stable key: the thing a consumer's call site depends on. */
export function memberKey(member: ApiMember): string {
  return member.kind === 'method' ? `method:${member.name}(${member.params.join(',')})` : `field:${member.name}`
}

/**
 * The name a class file carries for a function that takes a value class by
 * value: the compiler appends `-<hashcode>` to it, so `fun take(m: Meter)` is
 * `take-abc1234(int)` in the bytecode. `-` cannot appear in a Java or Kotlin
 * identifier, so a dash is always the compiler's and never the author's; but the
 * hash itself is not documented and is not recomputed here, which is why only
 * the part before the first dash is compared.
 */
function mangledBaseName(name: string): string {
  const dash = name.indexOf('-')
  return dash === -1 ? name : name.slice(0, dash)
}

/**
 * The member that replaces `oldMember`. An exact signature wins. Otherwise a
 * single member with the same kind, name and arity whose parameters are the same
 * types under `comparableType` is taken as the same member written in the other
 * language — `wrap(Block, int)` against `fun Block.wrap(n: Int)`, where the
 * receiver is the first parameter on one side and not the other. When two
 * candidates answer that description the lookup gives up instead of guessing, so
 * an overload set is never collapsed into one member.
 *
 * A name that only differs by the compiler's value-class suffix (`take-abc1234`
 * against `take`) is matched in a second round, after every same-name candidate
 * has been tried, so an ordinary overload is never displaced by a mangled one.
 * The hash is not reproducible, so two value-class overloads still look alike and
 * stay reported rather than guessed.
 */
export function matchMember(
  currentMembers: ReadonlyMap<string, ApiMember>,
  oldMember: ApiMember,
  oldValueClasses: ReadonlyMap<string, string> = new Map(),
  currentValueClasses: ReadonlyMap<string, string> = oldValueClasses,
): ApiMember | undefined {
  const exact = currentMembers.get(memberKey(oldMember))
  if (exact !== undefined) return exact
  const collect = (acrossNames: boolean): ApiMember[] => {
    const found: ApiMember[] = []
    for (const candidate of currentMembers.values()) {
      if (candidate.kind !== oldMember.kind) continue
      if (candidate.params.length !== oldMember.params.length) continue
      if (candidate.name !== oldMember.name) {
        if (!acrossNames) continue
        if (mangledBaseName(candidate.name) !== mangledBaseName(oldMember.name)) continue
      }
      const same = candidate.params.every(
        (type, index) => !typesDiffer(oldMember.params[index] ?? '', type, oldValueClasses, currentValueClasses),
      )
      if (same) found.push(candidate)
    }
    return found
  }
  // Round one keeps the name — an ordinary overload whose spelling changed.
  // Round two lets the compiler's value-class suffix be the only difference.
  const named = collect(false)
  if (named.length > 0) return named.length === 1 ? named[0] : undefined
  const mangled = collect(true)
  return mangled.length === 1 ? mangled[0] : undefined
}

/**
 * Old members that must not be matched by fallback: two of them would land on the
 * same current member — `f(int)` and `f(Integer)` against a single Kotlin
 * `f(Int)` — and picking either would hide a removed overload. Both read as
 * removed instead.
 */
export function ambiguousFallbacks(
  oldMembers: ReadonlyMap<string, ApiMember>,
  currentMembers: ReadonlyMap<string, ApiMember>,
  oldValueClasses: ReadonlyMap<string, string> = new Map(),
  currentValueClasses: ReadonlyMap<string, string> = oldValueClasses,
): ReadonlySet<string> {
  const claims = new Map<string, string[]>()
  for (const [key, oldMember] of oldMembers) {
    if (currentMembers.has(memberKey(oldMember))) continue
    const candidate = matchMember(currentMembers, oldMember, oldValueClasses, currentValueClasses)
    if (candidate === undefined) continue
    const target = memberKey(candidate)
    const list = claims.get(target)
    if (list === undefined) claims.set(target, [key])
    else list.push(key)
  }
  const blocked = new Set<string>()
  for (const list of claims.values()) {
    if (list.length < 2) continue
    for (const key of list) blocked.add(key)
  }
  return blocked
}

export function isExported(type: ApiType): boolean {
  return type.visibility === 'public' || type.visibility === 'protected'
}

const VISIBILITY_ORDER: readonly ApiVisibility[] = ['private', 'package', 'protected', 'public']

/** The narrower of two visibilities: a bridge cannot be wider than what carries it. */
export function narrowerVisibility(left: ApiVisibility, right: ApiVisibility): ApiVisibility {
  return VISIBILITY_ORDER.indexOf(left) <= VISIBILITY_ORDER.indexOf(right) ? left : right
}

/**
 * Java and Kotlin spell the same type two ways, and a class rewritten in the other
 * language is not a descriptor change — `int` and `Int` compile to the same one.
 */
const TYPE_EQUIVALENTS = new Map<string, string>([
  ['int', 'Int'],
  ['Integer', 'Int'],
  ['long', 'Long'],
  ['Long', 'Long'],
  ['short', 'Short'],
  ['Short', 'Short'],
  ['byte', 'Byte'],
  ['Byte', 'Byte'],
  ['char', 'Char'],
  ['Character', 'Char'],
  ['float', 'Float'],
  ['Float', 'Float'],
  ['double', 'Double'],
  ['Double', 'Double'],
  ['boolean', 'Boolean'],
  ['Boolean', 'Boolean'],
  ['void', 'Unit'],
  ['Void', 'Unit'],
  ['Unit', 'Unit'],
  ['Any', 'Object'],
  ['Object', 'Object'],
])

export function comparableType(type: string): string {
  const canonical = canonicalType(type, true)
  return canonical === '' ? type.trim() : canonical
}

/** `Map<String,List<Int>>` → `Map`; `String[]` keeps its brackets. */
function baseOfType(type: string): string {
  const open = type.indexOf('<')
  return open < 0 ? type : type.slice(0, open)
}

function splitCanonical(type: string): { base: string; args: readonly string[] } {
  const open = type.indexOf('<')
  const close = open < 0 ? -1 : matchingAngle(type, open)
  if (close < 0) return { base: type, args: [] }
  return { base: type.slice(0, open), args: splitTopLevel(type.slice(open + 1, close)) }
}

/**
 * A `? extends X` / `? super X` argument, split into its direction and its
 * bound. Anything else — including the bare `?` — returns undefined.
 */
function wildcardParts(type: string): { direction: 'out' | 'in'; bound: string } | undefined {
  const up = /^\?\s*extends\s+(.+)$/.exec(type.trim())
  if (up !== null) return { direction: 'out', bound: (up[1] ?? '').trim() }
  const down = /^\?\s*super\s+(.+)$/.exec(type.trim())
  if (down !== null) return { direction: 'in', bound: (down[1] ?? '').trim() }
  return undefined
}

/**
 * Structural equality over canonical types. Three rules keep this from turning
 * every migration into a major version bump: a raw type takes any
 * parameterisation of the same base (the descriptor is unchanged and a Java
 * caller keeps compiling), `?` — a star projection, an unbounded wildcard or a
 * type parameter — matches any argument, and a projection is compared by its
 * direction and its bound, so `? extends Foo` and `? super Foo` are a change
 * while `? extends Foo` and `out Foo` are one signature written two ways, and a
 * projection against a plain argument is no evidence at all (the plain side may
 * be the spelling the compiler projects for it).
 */
function sameType(left: string, right: string): boolean {
  if (left === right) return true
  const first = splitCanonical(left)
  const second = splitCanonical(right)
  if (first.base !== second.base) return false
  if (first.args.length === 0 || second.args.length === 0) return true
  if (first.args.length !== second.args.length) return false
  return first.args.every((argument, index) => {
    const one = argument.trim()
    const other = (second.args[index] ?? '').trim()
    if (one === '?' || other === '?') return true
    const before = wildcardParts(one)
    const after = wildcardParts(other)
    if (before !== undefined || after !== undefined) {
      // A projection is compared only against another projection. One side
      // projected and the other plain is *not* reported, because the plain side
      // may be a spelling that the compiler projects for it: a Kotlin
      // `List<Foo>` parameter reaches the JVM as `List<? extends Foo>`, so
      // reporting `List<Foo>` against `List<? extends Foo>` would call every
      // Kotlin upgrade breaking. Without a `kotlinc` to settle that by
      // measurement this reader stays on the quiet side, as it does everywhere
      // else: a side that says nothing is not evidence of a change.
      if (before === undefined || after === undefined) return true
      if (before.direction !== after.direction) return false
      return sameType(before.bound, after.bound)
    }
    return sameType(one, other)
  })
}

/**
 * Whether two declarations disagree about the type a consumer compiles against.
 *
 * An empty type means *unknown* — this reader could not see one — and neither two
 * unknowns nor an unknown against a known one is evidence of a change. Reporting
 * those as breaking is what made a switch from an expression body to a declared
 * return type look like a major version bump.
 */
/**
 * The underlying types of the value classes among `types`, by simple name. One
 * entry per name: a name declared twice with different bodies is dropped, because
 * folding to either would be a guess.
 */
export function valueClassUnderlyings(types: readonly ApiType[]): ReadonlyMap<string, string> {
  const found = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const type of types) {
    if (type.valueClass === undefined) continue
    const known = found.get(type.name)
    if (known !== undefined && known !== type.valueClass) {
      ambiguous.add(type.name)
      continue
    }
    found.set(type.name, type.valueClass)
  }
  for (const name of ambiguous) found.delete(name)
  return found
}

/**
 * What a value class over a type parameter is represented by. A type parameter
 * used as an underlying value is erased — to its bound, or to `Object` when it
 * has none: `kotlin.Result<T>` carries `private final Object value`, and
 * `fun <T> throwOnFailure(result: Result<T>)` is compiled as
 * `throwOnFailure(java.lang.Object)`, which is where this reading comes from.
 */
function erasedUnderlying(
  type: string,
  parameters: readonly string[],
  bounds: ReadonlyMap<string, string>,
): string {
  if (!parameters.includes(type)) return type
  return bounds.get(type) ?? 'Object'
}

/**
 * A value class by value is its underlying type: `fun take(m: Meter)` compiles to
 * `take(int)`. Three details decide what "its underlying type" means:
 *
 * - the chain is followed to its end, because the compiler inlines through it:
 *   `value class Outer(val inner: Meter)` is taken as `int`, not as `Meter`;
 * - a type argument is dropped before the lookup, because a value class declared
 *   over `T` erases to `Object` (or to its bound) whatever the argument was;
 * - a whole type is folded and nothing narrower. The compiler boxes a value class
 *   whenever it is used as another type, so `List<Meter>`, `Box<Meter>` and
 *   `Array<Meter>` keep the class name. `Meter?` is the wrapper too, and it is
 *   refused explicitly rather than by a table miss: folding it to `int` would
 *   hide a real change between the two. Whether a nullable value class over a
 *   reference type keeps its wrapper is not settled here — this reader does not
 *   fold it either way.
 */
function foldValueClass(type: string, valueClasses: ReadonlyMap<string, string>): string {
  const original = type.trim()
  if (original === '' || original.endsWith('?') || original.includes('[')) return original
  let current = original
  const seen = new Set<string>()
  for (let step = 0; step < 8; step += 1) {
    const open = current.indexOf('<')
    const head = (open < 0 ? current : current.slice(0, open)).trim()
    if (seen.has(head)) return original
    const target = valueClasses.get(head)
    if (target === undefined) return current
    seen.add(head)
    current = target
  }
  return original
}

export function typesDiffer(
  oldType: string,
  currentType: string,
  oldValueClasses: ReadonlyMap<string, string> = new Map(),
  currentValueClasses: ReadonlyMap<string, string> = oldValueClasses,
): boolean {
  if (oldType === '' || currentType === '') return false
  const before = canonicalType(foldValueClass(oldType, oldValueClasses), true)
  const after = canonicalType(foldValueClass(currentType, currentValueClasses), true)
  // A canvas that resolves to nothing is a type parameter or a shape this reader
  // cannot name; unknown against known is not evidence of a change.
  if (before === '' || after === '') return false
  if (before === after) return false
  // A raw type and a parameterisation of it are the same descriptor.
  const beforeBase = baseOfType(before)
  const afterBase = baseOfType(after)
  if (beforeBase === afterBase && (before === beforeBase || after === afterBase)) return false
  return !sameType(before, after)
}

/* -------------------------------------------------------------------------- */
/* compiled jars                                                              */
/* -------------------------------------------------------------------------- */

/**
 * One artifact's public surface. A source project and a compiled jar are read
 * into the same shape, so `api-compat` and `semver` compare them with a single
 * code path: the comparison never has to know which side it was given.
 *
 * The jar reader is the honest side of this reader. A compiler has already
 * applied every rule the source parser approximates — a Kotlin value class is
 * inlined, a `const val` is a literal, `@JvmStatic` produced a static member on
 * the enclosing class, `@JvmOverloads` produced one entry point per default. So
 * reading bytecode is not a shortcut around the source rules; it is the state
 * they are trying to predict.
 */
export type ApiSurface = readonly ApiType[]

const ACC_PUBLIC = 0x0001
const ACC_PROTECTED = 0x0004
const ACC_STATIC = 0x0008
const ACC_FINAL = 0x0010
const ACC_BRIDGE = 0x0040
const ACC_INTERFACE = 0x0200
const ACC_ABSTRACT = 0x0400
const ACC_SYNTHETIC = 0x1000
const ACC_ANNOTATION = 0x2000
const ACC_ENUM = 0x4000
const ACC_MODULE = 0x8000

const PRIMITIVES: Readonly<Record<string, string>> = {
  B: 'byte',
  C: 'char',
  D: 'double',
  F: 'float',
  I: 'int',
  J: 'long',
  S: 'short',
  Z: 'boolean',
  V: 'void',
}

/** The simple name a declaration would use for a binary name (`a/b/Outer$Inner` -> `Inner`). */
function compiledSimpleName(binaryName: string): string {
  const dotted = binaryName.replace(/[\/$]/g, '.')
  return dotted.slice(dotted.lastIndexOf('.') + 1)
}

/** The fqn a source reader would produce for a binary name (`a/b/Outer$Inner` -> `a.b.Outer.Inner`). */
function compiledFqn(internalName: string): string {
  return internalName.replace(/\//g, '.').replace(/\$/g, '.')
}

interface ParsedCompiledType {
  readonly type: string
  readonly next: number
}

/**
 * Read one type out of a JVM descriptor or a generic `Signature`.
 *
 * The two grammars overlap — a descriptor is a signature without type variables,
 * wildcards or type arguments — so one reader serves both. `argument` says the
 * type sits inside `<...>`, where a type variable reads as `?`, exactly the way
 * the source reader records an argument it cannot name.
 */
function readCompiledType(text: string, start: number, argument = false): ParsedCompiledType {
  let index = start
  let dimensions = 0
  while (text[index] === '[') {
    dimensions += 1
    index += 1
  }
  const suffix = '[]'.repeat(dimensions)
  const marker = text[index] ?? ''

  if (marker === 'T') {
    const end = text.indexOf(';', index)
    const name = end < 0 ? text.slice(index + 1) : text.slice(index + 1, end)
    return { type: `${argument ? '?' : name}${suffix}`, next: end < 0 ? text.length : end + 1 }
  }

  const primitive = PRIMITIVES[marker]
  if (primitive !== undefined) return { type: `${primitive}${suffix}`, next: index + 1 }

  if (marker === 'L') {
    let cursor = index + 1
    let binary = ''
    while (cursor < text.length && text[cursor] !== '<' && text[cursor] !== ';') {
      binary += text[cursor]
      cursor += 1
    }
    const arguments_: string[] = []
    if (text[cursor] === '<') {
      cursor += 1
      while (cursor < text.length && text[cursor] !== '>') {
        const kind = text[cursor]
        if (kind === '*') {
          arguments_.push('?')
          cursor += 1
          continue
        }
        if (kind === '+' || kind === '-') {
          // `+` is `? extends X` and `-` is `? super X`. The bound is what a
          // consumer compiles against, so it is kept; a bound of `Object`, and a
          // type variable whose bound this reader cannot name, land on the bare
          // `?` the source reader writes for the same shapes.
          const bound = readCompiledType(text, cursor + 1, true)
          arguments_.push(wildcardOf(kind === '+' ? 'out' : 'in', bound.type))
          cursor = bound.next
          continue
        }
        const parsed = readCompiledType(text, cursor, true)
        arguments_.push(parsed.type)
        cursor = parsed.next
      }
      if (text[cursor] === '>') cursor += 1
    }
    if (text[cursor] === ';') cursor += 1
    const base = compiledSimpleName(binary)
    const rendered = arguments_.length > 0 ? `${base}<${arguments_.join(',')}>` : base
    return { type: `${rendered}${suffix}`, next: cursor }
  }

  // A shape this reader cannot name stays empty, which the comparison treats as
  // unknown rather than as a difference.
  return { type: '', next: index + 1 }
}

/** The names declared by a signature's `<T:Ljava/lang/Object;>` prefix. */
function declaredTypeParameters(signature: string, end: number): string[] {
  if (signature[0] !== '<' || end <= 1) return []
  const inner = signature.slice(1, end - 1)
  const names: string[] = []
  let depth = 0
  let current = ''
  for (const char of `${inner},`) {
    if (char === '<') depth += 1
    else if (char === '>') depth -= 1
    if (char === ',' && depth === 0) {
      const name = current.split(':')[0]?.trim() ?? ''
      if (/^[A-Za-z_]\w*$/.test(name) && name !== '') names.push(name)
      current = ''
      continue
    }
    current += char
  }
  return names
}

/** Skip the `<T:Ljava/lang/Object;>` prefix of a generic method signature. */
function skipTypeParameters(signature: string): number {
  if (signature[0] !== '<') return 0
  let depth = 0
  for (let index = 0; index < signature.length; index += 1) {
    const char = signature[index]
    if (char === '<') depth += 1
    else if (char === '>') {
      depth -= 1
      if (depth === 0) return index + 1
    }
  }
  return signature.length
}

function readMemberTypes(text: string, from: number): { params: string[]; type: string } | undefined {
  if (text[from] !== '(') return undefined
  const params: string[] = []
  let cursor = from + 1
  while (cursor < text.length && text[cursor] !== ')') {
    const parsed = readCompiledType(text, cursor)
    params.push(parsed.type)
    if (parsed.next <= cursor) break
    cursor = parsed.next
  }
  if (text[cursor] !== ')') return undefined
  cursor += 1
  // A `Signature` may continue with `^Ljava/lang/Exception;` throws clauses.
  const returns = readCompiledType(text, cursor)
  return { params, type: returns.type }
}

function compiledVisibility(access: number): ApiVisibility {
  if ((access & ACC_PUBLIC) !== 0) return 'public'
  if ((access & ACC_PROTECTED) !== 0) return 'protected'
  return 'private'
}

function compiledModifiers(access: number, kind: 'field' | 'method', ownerIsInterface: boolean): string[] {
  const modifiers: string[] = [compiledVisibility(access)]
  if ((access & ACC_STATIC) !== 0) modifiers.push('static')
  if ((access & ACC_FINAL) !== 0) modifiers.push('final')
  if (kind === 'method') {
    if ((access & ACC_ABSTRACT) !== 0) modifiers.push('abstract')
    else if (ownerIsInterface && (access & ACC_STATIC) === 0) modifiers.push('default')
  }
  return modifiers
}

/** One `typealias` as the surface records it. */
interface AliasEntry {
  name: string
  line: number
  visibility: ApiVisibility
}

/**
 * The `typealias` declarations of one file, as surface entries.
 *
 * The compiler erases an alias: no descriptor mentions the name, and a caller
 * links against the expanded type. So an alias cannot be *used* as a type — it is
 * reported as itself, which is what makes a rename visible at all. The visibility
 * comes from the modifier in front of the keyword, because `internal` and
 * `public` compile to the same class file.
 */
function kotlinAliasEntries(masked: readonly string[]): AliasEntry[] {
  const pattern = /^\s*(?:(internal|private|protected|public)\s+)?typealias\s+([A-Za-z_]\w*)/
  const out: AliasEntry[] = []
  for (let index = 0; index < masked.length; index += 1) {
    const match = pattern.exec(masked[index] as string)
    if (match?.[2] === undefined) continue
    const modifier = match[1]
    // A `private` alias publishes nothing; the other three become API at a
    // visibility only the source records.
    if (modifier === 'private') continue
    const visibility: ApiVisibility =
      modifier === 'internal' ? 'package' : modifier === 'protected' ? 'protected' : 'public'
    out.push({ name: match[2], line: index + 1, visibility })
  }
  return out
}

/**
 * The package a jar entry belongs to, from its path. Used when `kotlin.Metadata`
 * carries no `packageName` of its own: a class in the default package, or a build
 * that stripped it.
 */
function packageOfEntry(entryName: string): string {
  const slash = entryName.lastIndexOf('/')
  if (slash <= 0) return ''
  return entryName.slice(0, slash).replace(/\//g, '.')
}

function compiledMember(
  member: ClassMember,
  kind: 'field' | 'method',
  ownerIsInterface: boolean,
  kotlin: boolean,
): ApiMember | undefined {
  // A synthetic or bridge member is compiler scaffolding: it exists so an old
  // call site links, not because an author declared it. Reading it as API would
  // invent members — and invent their removals — on every covariant override.
  if ((member.access & ACC_SYNTHETIC) !== 0) return undefined
  if (kind === 'method' && (member.access & ACC_BRIDGE) !== 0) return undefined
  if (kind === 'method' && (member.name === '<init>' || member.name === '<clinit>')) return undefined
  // Kotlin renames what it compiles: an `internal` declaration keeps its public
  // access but gains `$<module>` (`kotlin-stdlib` becomes `$kotlin_stdlib`, which
  // is how the standard library reads in a jar), and the compiler's own
  // scaffolding in a Compose module arrives as `$stable`, `$lambda$1`,
  // `$delegate` and `$0`. None of it is API, and no source reads as any of those
  // names, so taking them reports members the author never wrote — 6439 of them
  // in one Compose jar.
  //
  // A Kotlin identifier cannot contain `$`; only a backticked name or
  // `@JvmName("a$b")` puts one there on purpose. On a Kotlin class the dollar
  // sign is therefore the compiler's. `@PublishedApi internal` keeps its plain
  // name, which is why this keys on the mangling rather than on a visibility the
  // class file does not record.
  if (kotlin && member.name.includes('$')) return undefined

  const visibility = compiledVisibility(member.access)
  if (visibility === 'private') return undefined
  const modifiers = compiledModifiers(member.access, kind, ownerIsInterface)
  const signature = member.signature !== undefined && member.signature.length > 0 ? member.signature : undefined

  if (kind === 'field') {
    const parsed = readCompiledType(signature ?? member.descriptor, 0)
    return {
      kind,
      name: member.name,
      params: [],
      type: parsed.type,
      visibility,
      modifiers,
      line: 0,
      text: `${modifiers.join(' ')} ${parsed.type} ${member.name}`.trim(),
    }
  }

  const types =
    signature === undefined
      ? readMemberTypes(member.descriptor, 0)
      : readMemberTypes(signature, skipTypeParameters(signature))
  if (types === undefined) return undefined
  // A return type written as a declared type parameter is not a named type: the
  // source reader records that as unknown rather than as a concrete class.
  const unknownReturn =
    signature !== undefined && declaredTypeParameters(signature, skipTypeParameters(signature)).includes(types.type)
  return {
    kind,
    name: member.name,
    params: types.params,
    type: unknownReturn ? '' : types.type,
    visibility,
    modifiers,
    line: 0,
    text: `${modifiers.join(' ')} ${types.type} ${member.name}(${types.params.join(', ')})`.trim(),
  }
}

/**
 * A Kotlin file with nothing public in it still compiles to its facade class:
 * `Internal.kt` becomes `InternalKt`, carrying only the `$<module>` names of its
 * internal declarations. Once those are dropped there is no type left, and the
 * source reader has nothing to pair such a class with — the file published
 * nothing at all. A class that merely happens to read empty is kept: its source
 * did declare a type, and the source reader declares it too.
 *
 * Only the plain `X.kt` → `XKt` shape is recognised. `@file:JvmName("Utils")`
 * makes the class name unrelated to the file name, so a JvmName facade whose
 * declarations are all internal still reads as one empty type.
 */
/** The `kotlin.Metadata` of one class, decoded, when it has one. */
function kotlinMetadataOf(structure: ClassStructure): KotlinMetadata | undefined {
  const annotation = structure.annotations.find((entry) => KOTLIN_METADATA_ANNOTATION.test(entry.type))
  if (annotation === undefined) return undefined
  return decodeKotlinMetadata(annotation.values)
}

function emptyKotlinFacade(
  structure: ClassStructure,
  kotlin: boolean,
  members: readonly ApiMember[],
  metadata: KotlinMetadata | undefined,
): boolean {
  if (!kotlin || members.length > 0) return false
  // The metadata says so outright when every declaration it names is internal.
  // That is the only evidence a `@file:JvmName("Utils")` facade can offer: its
  // class name has nothing to do with the file name, so the pairing below cannot
  // find it, and without this it read as an empty public type.
  if (metadata !== undefined && isInternalOnly(metadata)) return true
  const base = structure.sourceFile?.replace(/\.kt$/i, '')
  if (base === undefined || base === '') return false
  const simple = structure.name.slice(structure.name.lastIndexOf('.') + 1)
  if (simple !== `${base}Kt`) return false
  const declared = [...structure.fields, ...structure.methods].filter(
    (member) =>
      (member.access & ACC_SYNTHETIC) === 0 && member.name !== '<init>' && member.name !== '<clinit>',
  )
  return declared.length > 0 && declared.every((member) => member.name.includes('$'))
}

function compiledType(structure: ClassStructure, entryName: string): ApiType | undefined {
  const access = structure.access
  if ((access & ACC_SYNTHETIC) !== 0) return undefined
  if ((access & ACC_MODULE) !== 0) return undefined

  const internal = structure.internalName
  // `Outer$1` / `Outer$1Local` are anonymous and local classes: no caller can
  // name them, so nothing about them is API.
  if (/\$\d/.test(internal)) return undefined

  const visibility = compiledVisibility(access)
  if (visibility === 'private') return undefined

  const kind: ApiType['kind'] =
    (access & ACC_ANNOTATION) !== 0
      ? 'annotation'
      : (access & ACC_INTERFACE) !== 0
        ? 'interface'
        : (access & ACC_ENUM) !== 0
          ? 'enum'
          // `ClassStructure.superName` is in dot form (the class reader resolves
          // it), so this compares against the dotted name. The slash form here
          // never matched, which read every record in a jar as a plain class.
          : structure.superName === 'java.lang.Record'
            ? 'record'
            : 'class'

  const ownerIsInterface = (access & ACC_INTERFACE) !== 0
  // Kotlin writes no marker a class file must carry. Every class it compiles
  // names the `.kt` it came from, and that attribute is explicit evidence either
  // way, so it decides on its own; the metadata annotation is the fallback for a
  // build that stripped the source file attribute.
  const kotlin =
    structure.sourceFile !== undefined
      ? structure.sourceFile.endsWith('.kt')
      : structure.annotations.some((annotation) => /(^|\.)Metadata$/.test(annotation.type))
  const members: ApiMember[] = []
  for (const field of structure.fields) {
    const member = compiledMember(field, 'field', ownerIsInterface, kotlin)
    if (member !== undefined) members.push(member)
  }
  for (const method of structure.methods) {
    // `values()` and `valueOf(String)` are generated from the enum itself: a
    // source reader does not declare them, so reading them here would invent a
    // member (and, against a source tree, invent its removal).
    if (kind === 'enum' && (method.name === 'values' || method.name === 'valueOf')) continue
    // A record's `equals`, `hashCode` and `toString` are the same story, except
    // that their names prove nothing: an author may write any of them. The class
    // reader recognised them by their `ObjectMethods` bootstrap instead, so a
    // hand-written override stays a member and a generated one does not.
    if (structure.compilerGenerated.includes(method.name)) continue
    const member = compiledMember(method, 'method', ownerIsInterface, kotlin)
    if (member !== undefined) members.push(member)
  }

  if (emptyKotlinFacade(structure, kotlin, members, kotlinMetadataOf(structure))) return undefined

  const modifiers: string[] = [visibility]
  if ((access & ACC_STATIC) !== 0) modifiers.push('static')
  if ((access & ACC_FINAL) !== 0) modifiers.push('final')
  if ((access & ACC_ABSTRACT) !== 0) modifiers.push('abstract')

  // The compiler adds an enum's `Enum`, a record's `Record` and an annotation's
  // `Annotation` itself; a source reader never sees them, so keeping them would
  // read as a removed supertype on both sides of an identical pair.
  const IMPLIED = new Set(['java.lang.Object', 'java.lang.Enum', 'java.lang.Record', 'java.lang.annotation.Annotation'])
  const supertypes: string[] = []
  const parent = structure.superName?.replace(/\//g, '.')
  if (parent !== undefined && !IMPLIED.has(parent)) supertypes.push(compiledSimpleName(parent))
  for (const entry of structure.interfaces) {
    const name = entry.replace(/\//g, '.')
    if (!IMPLIED.has(name)) supertypes.push(compiledSimpleName(name))
  }

  const fqn = compiledFqn(internal)
  const name = fqn.slice(fqn.lastIndexOf('.') + 1)
  return {
    fqn,
    name,
    kind,
    visibility,
    modifiers,
    supertypes,
    members,
    line: 0,
    relative: entryName,
  }
}

/**
 * Read the public surface of a compiled jar.
 *
 * Every non-synthetic `public`/`protected` class, interface, enum, record and
 * annotation becomes one `ApiType`, with its fields and methods in the same
 * shape a source project produces. Multi-release payloads under
 * `META-INF/versions` are skipped: the base entries are the ones a normal
 * classpath sees.
 */
export async function extractJarSurface(jarPath: string): Promise<ApiType[]> {
  const archive = await ZipArchive.open(jarPath)
  const types: ApiType[] = []
  try {
    for (const entry of archive.entries) {
      if (entry.isDirectory) continue
      if (!entry.name.endsWith('.class')) continue
      if (entry.name.startsWith('META-INF/')) continue
      if (entry.name.endsWith('module-info.class')) continue
      if (entry.name.endsWith('package-info.class')) continue
      const buffer = await archive.read(entry)
      const structure = parseClassFile(buffer)
      const type = compiledType(structure, entry.name)
      if (type !== undefined) types.push(type)
      // A `typealias` leaves no trace in the class file, but its name is in the
      // metadata: this is the one place a jar can answer "was it renamed?".
      const metadata = kotlinMetadataOf(structure)
      if (metadata !== undefined) {
        const pkg = metadata.packageName === '' ? packageOfEntry(entry.name) : metadata.packageName
        for (const alias of metadata.typeAliases) {
          types.push({
            fqn: pkg === '' ? alias.name : `${pkg}.${alias.name}`,
            name: alias.name,
            kind: 'typealias',
            visibility: alias.visibility === 'internal' ? 'package' : 'public',
            modifiers: [],
            supertypes: [],
            members: [],
            line: 0,
            relative: entry.name,
          })
        }
      }
    }
  } finally {
    await archive.close()
  }
  return types
}
