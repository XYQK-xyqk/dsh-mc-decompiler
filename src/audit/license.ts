/**
 * `license-audit` — what a mod jar, and every library it embeds, is licensed under.
 *
 * A mod is rarely one artefact: Jar-in-Jar puts a dozen libraries inside
 * `META-INF/jars/`, and each one keeps its own licence. Shipping a GPL payload
 * inside an MIT mod, or a closed "all rights reserved" library inside anything,
 * is a distribution problem the author has to know about before publishing.
 *
 * The audit reads only metadata and text: the declared `license` field of each
 * `fabric.mod.json` / `mods.toml` / `neoforge.mods.toml`, and the first
 * `LICENSE*` / `COPYING*` / `UNLICENSE*` file in each archive. It never
 * inspects or judges the code itself, and its compatibility verdicts are a
 * policy table, not legal advice.
 *
 * A declaration is not always one identifier. `MIT OR Apache-2.0` is a dual
 * licence: the consumer picks one arm, so the bundle is held to the most
 * permissive one — reading the first arm instead turned `GPL-2.0 OR MIT` into a
 * conflict that does not exist. A GNU licence followed by the Classpath
 * Exception covers linking, so it does not infect the bundle the way plain
 * copyleft does. A Creative Commons `NonCommercial` licence is not OSI open
 * source and forbids the monetised distribution most mods rely on, so it gets
 * its own tier instead of being folded into `weak`.
 *
 * Since 2.7.0 the declaration is read as the expression SPDX defines rather than
 * as "whichever rule matched first": `A OR B` may pick either arm, so the more
 * permissive one decides, while `A AND B` has to satisfy both, so the stricter
 * one does. `AND` binds tighter than `OR`, which is why the text is split on
 * `OR` first. A part that is not a licence makes the whole expression `custom`
 * instead of silently dropping it — `MIT AND All Rights Reserved` used to read as
 * a permissive payload inside an MIT bundle, the exact opposite of the truth.
 * The version suffixes are part of the identity too: `GPL-2.0-only` cannot join a
 * GPL-3.0 bundle, `GPL-2.0-or-later` may be taken under version 3, and a bare
 * `GPL-2.0` says neither, so it stays a review. `license: 'dual'` now means "more
 * than one arm" for both operators, and `combination` says which one joined them.
 *
 * Since 2.8.0 `WITH` is part of the grammar, so `GPL-2.0 WITH
 * Classpath-exception-2.0` stops reading as plain strong copyleft. An exception
 * relaxes one specific obligation, so it never replaces the licence: `license`
 * keeps the family, `copyleft` moves, and `exception` names what did it. Three are
 * modelled — the classpath and OpenJDK-assembly exceptions drop a GPL to weak,
 * the LLVM exception only confirms that linking does not trigger Apache-2.0. An
 * exception this audit cannot name, or one written on a licence it was not
 * written for, leaves the tier where it was and returns a review rather than an
 * answer nobody can check. `WITH` binds tighter than `AND`, which is why the text
 * is split on the operators loosest-first and `WITH` last.
 *
 * Since 2.9.0 an exception also records *what* it relaxes. The GPL's linking
 * exceptions (classpath, OpenJDK assembly) and its output exceptions
 * (`GCC-exception-3.1`, `Autoconf-exception-3.0`, `Bison-exception-2.2`) all drop
 * the tier to weak, but they answer different questions: one says the payload may
 * be linked into the bundle, the other says what the tool generates or ships
 * beside it carries no terms of its own. Reporting the second as "covers linking"
 * is a true tier under a false sentence, which is worse than the false review it
 * replaced — so `kind` decides the wording, and the label is canonicalised from
 * the rule rather than copied from however the author spelled it.
 */

import { throwIfAborted } from '../core/errors.js'
import { detectLoader, readModMetadata } from '../core/loader.js'
import { withNestedJars, type NestedJarPayload } from '../core/nested-jars.js'
import type { ZipArchive } from '../core/zip.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { openJar, type AuditScan } from './scan.js'
import type { AuditToolArgs } from './schema.js'

/** The licence families this audit can tell apart. */
export type LicenseFamily =
  | 'mit'
  | 'apache-2.0'
  | 'bsd'
  | 'mpl-2.0'
  | 'unlicense'
  | 'lgpl-3.0'
  | 'lgpl-2.1'
  | 'gpl-3.0'
  | 'gpl-2.0'
  | 'gpl-ce'
  | 'cc-by-nc'
  | 'dual'
  | 'arr'
  | 'custom'
  | 'unknown'
  | 'none'

export type Copyleft = 'none' | 'weak' | 'noncommercial' | 'strong' | 'proprietary' | 'unknown'

/** The SPDX licence exceptions this audit can apply. */
export type LicenseException = 'classpath' | 'llvm' | 'openjdk-assembly'

/** One component of the bundle: the mod itself or one embedded jar. */
export interface LicenseComponent {
  name: string
  /** Jar-in-Jar entry name, when the component came from a payload. */
  entry?: string
  license: LicenseFamily
  /** Display label, e.g. `MIT` or `GPL-3.0`. */
  label: string
  copyleft: Copyleft
  /** Where the label came from: metadata field or licence file name. */
  evidence: string
  /** True when the label was read from a declared metadata field. */
  declared: boolean
  /** The arms of a multi-arm declaration, most permissive first. */
  arms?: LicenseFamily[]
  /**
   * The operator that joined those arms. `A OR B` lets a consumer pick one arm;
   * `A AND B` applies every arm at once, which is why the tier goes the other way.
   */
  combination?: 'and' | 'or'
  /** The `-only` / `-or-later` suffix written on the arm that decided the tier. */
  suffix?: 'only' | 'or-later'
  /** The arm whose tier decided this component, when several arms were given. */
  governing?: LicenseFamily
  /**
   * The exception written after `WITH`, as it was identified. An exception does
   * not replace the licence, so `license` keeps the family and only the tier moves.
   */
  exception?: string
  /**
   * True when that exception was understood and lowered the tier. False means it
   * named an exception this audit does not apply to this licence, so the tier was
   * left alone and a human has to read the terms.
   */
  exceptionRelaxed?: boolean
  /** What the exception relaxes, so the reason can say the right thing. */
  exceptionKind?: 'linking' | 'output'
  /**
   * The `LicenseRef-…` name the declaration carried, exactly as it was written.
   *
   * Kept apart from `label` because the two answer different questions: the label is
   * how the report refers to the licence, and this is the string a reader can search
   * for in the metadata it came from.
   */
  licenseRef?: string
}

export type Verdict = 'ok' | 'review' | 'no' | 'unknown'

export interface LicenseMatrixRow {
  component: string
  license: string
  copyleft: Copyleft
  verdict: Verdict
  reason: string
}

const LABELS: Record<LicenseFamily, string> = {
  mit: 'MIT',
  'apache-2.0': 'Apache-2.0',
  bsd: 'BSD',
  'mpl-2.0': 'MPL-2.0',
  unlicense: 'Unlicense',
  'lgpl-3.0': 'LGPL-3.0',
  'lgpl-2.1': 'LGPL-2.1',
  'gpl-3.0': 'GPL-3.0',
  'gpl-2.0': 'GPL-2.0',
  'gpl-ce': 'GPL + Classpath Exception',
  'cc-by-nc': 'CC-BY-NC',
  dual: 'Dual',
  arr: 'All Rights Reserved',
  custom: 'Custom',
  unknown: 'Unknown',
  none: 'No licence',
}

const COPYLEFT_OF: Record<LicenseFamily, Copyleft> = {
  mit: 'none',
  'apache-2.0': 'none',
  bsd: 'none',
  'mpl-2.0': 'none',
  unlicense: 'none',
  'lgpl-3.0': 'weak',
  'lgpl-2.1': 'weak',
  'gpl-3.0': 'strong',
  'gpl-2.0': 'strong',
  'gpl-ce': 'weak',
  'cc-by-nc': 'noncommercial',
  // A dual licence takes the tier of its most permissive arm: `dualComponent`
  // decides it from the arms, so this value is only a fallback.
  dual: 'none',
  arr: 'proprietary',
  custom: 'unknown',
  unknown: 'unknown',
  none: 'unknown',
}

/** From least to most restrictive, used to pick the arm a dual licence allows. */
const RESTRICTION: Record<Copyleft, number> = {
  none: 0,
  weak: 1,
  noncommercial: 2,
  unknown: 3,
  strong: 4,
  proprietary: 5,
}

/**
 * The GS/LGPL Classpath Exception, as metadata or as a licence body writes it:
 * `GPL-2.0 with Classpath Exception`, `GPLv2+CE`, `GPLv2 only with the ... CE`.
 * `\bCE\b` is how the short form spells it, so a bare `GPL` has to be present
 * as well before this rule is allowed to fire.
 */
const CLASS_PATH_EXCEPTION = /class\s*path\s+exception|\bCE\b/i
const GPL_ANYWHERE = /\bgpl|\bgnu\s+(?:lesser\s+|affero\s+)?general\s+public/i
/** Creative Commons NonCommercial, in either the metadata or the legal code form. */
const NON_COMMERCIAL = /cc[\s_-]*by[\s_-]*nc\b|attribution[\s-]*non-?commercial|creative\s+commons[\s\S]{0,80}?non-?commercial/i
/** How an SPDX `OR` expression, or the common mod-metadata shorthand, joins arms. */
const DUAL_SEPARATORS = [/\s+(?:or|and\/or)\s+/i, /\s*\|\s*/, /\s*\/\s*/]

/**
 * `WITH` joins a licence to an exception, and binds tighter than `AND`, so
 * `A AND B WITH E` reads as `A AND (B WITH E)`. Whole-word only: `and/or` and a
 * slash are shorthand, not this operator.
 */
const OPERATOR_WITH = /(?:^|[\s)])WITH(?=[\s(]|$)/i
const SPLIT_WITH = /\s+WITH\s+/i

interface ExceptionRule {
  label: string
  /**
   * What the exception relaxes. A linking exception says the payload may be linked
   * into the bundle without pulling it under the licence; an output exception says
   * what the tool generates or ships alongside it carries no terms of its own.
   * The two answer different questions, so the reason text has to say which.
   */
  kind: 'linking' | 'output'
  /** The families this exception is written for. Applied elsewhere, it is reported, not trusted. */
  applies: readonly LicenseFamily[]
  /** The tier the payload falls to once the exception is understood. */
  tier: Copyleft
  /**
   * The family to report the result as, when it already has a name of its own.
   * The classpath exception does: a licence file, the `GPLv2+CE` shorthand and the
   * SPDX form all have to land on one name, or the same payload reads two ways
   * depending on how the author spelled it.
   */
  family?: LicenseFamily
}

/**
 * The exceptions this audit models, all three of which answer the same question:
 * does linking or assembling turn the bundle into a derivative work?
 *
 * `Classpath-exception-2.0` and `OpenJDK-assembly-exception-1.0` are written for
 * the GPL and drop it to weak: the bundle is not pulled in, but the payload's own
 * terms still apply. `LLVM-exception` is written for Apache-2.0 and only restates
 * that linking does not trigger the licence, so the tier stays permissive.
 *
 * The three added in 2.9.0 relax something else: what the tool emits. `GCC-
 * exception-3.1` covers the runtime library a compiler links in and what it
 * compiles, `Autoconf-exception-3.0` covers the generated `configure` script, and
 * `Bison-exception-2.2` covers the parser Bison generates. They are all written
 * for the GPL and all drop it to weak — but the sentence that explains them must
 * not say "covers linking", because nothing is being linked into the bundle.
 */
const EXCEPTIONS: Array<{ pattern: RegExp; rule: ExceptionRule }> = [
  {
    pattern: /^classpath[\s-]*exception(?:[\s-]*2(?:[.\s-]?0)?)?$/i,
    rule: {
      label: 'Classpath-exception-2.0',
      applies: ['gpl-2.0', 'gpl-3.0', 'lgpl-2.1', 'lgpl-3.0', 'gpl-ce'],
      tier: 'weak',
      kind: 'linking',
      family: 'gpl-ce',
    },
  },
  {
    pattern: /^openjdk[\s-]*assembly[\s-]*exception(?:[\s-]*1(?:[.\s-]?0)?)?$/i,
    rule: { label: 'OpenJDK-assembly-exception-1.0', applies: ['gpl-2.0'], tier: 'weak', kind: 'linking' },
  },
  {
    pattern: /^llvm[\s-]*exception$/i,
    rule: { label: 'LLVM-exception', applies: ['apache-2.0', 'bsd', 'mit', 'unlicense'], tier: 'none', kind: 'linking' },
  },
  {
    // The SPDX id is `GCC-exception-3.1`; the prose form the FSF writes is
    // "GCC Runtime Library Exception", and both have to land on one name.
    pattern: /^gcc[\s-]*(?:runtime[\s-]*library[\s-]*)?exception(?:[\s-]*3(?:[.\s-]?1)?)?$/i,
    rule: { label: 'GCC-exception-3.1', applies: ['gpl-2.0', 'gpl-3.0'], tier: 'weak', kind: 'output' },
  },
  {
    pattern: /^autoconf[\s-]*exception(?:[\s-]*3(?:[.\s-]?0)?)?$/i,
    rule: { label: 'Autoconf-exception-3.0', applies: ['gpl-2.0', 'gpl-3.0'], tier: 'weak', kind: 'output' },
  },
  {
    pattern: /^bison[\s-]*exception(?:[\s-]*2(?:[.\s-]?2)?)?$/i,
    rule: { label: 'Bison-exception-2.2', applies: ['gpl-2.0', 'gpl-3.0'], tier: 'weak', kind: 'output' },
  },
]

/** One arm of a declaration. Never re-enters the dual check. */
function classifyArm(raw: string): LicenseFamily | undefined {
  const text = raw.trim()
  if (text === '') return undefined
  if (CLASS_PATH_EXCEPTION.test(text) && GPL_ANYWHERE.test(text)) return 'gpl-ce'
  if (NON_COMMERCIAL.test(text)) return 'cc-by-nc'
  for (const rule of DECLARED) {
    if (rule.pattern.test(text)) return rule.family
  }
  return undefined
}

/**
 * The arms of a dual licence, or `undefined` when the declaration is one
 * identifier. Two arms have to be recognised before a separator counts: a slash
 * is also how some authors write `MIT/Apache-2.0`, and a loose split would
 * invent arms out of a single unrecognised string.
 */
function dualArms(text: string): LicenseFamily[] | undefined {
  const cleaned = text.replace(/[()]/g, ' ').trim()
  for (const separator of DUAL_SEPARATORS) {
    const parts = cleaned
      .split(separator)
      .map((part) => part.trim())
      .filter((part) => part !== '')
    if (parts.length < 2) continue
    const arms = parts.map((part) => classifyArm(part)).filter((arm): arm is LicenseFamily => arm !== undefined)
    if (arms.length >= 2) return arms
  }
  return undefined
}

/** A dual licence, with the tier of the arm a consumer may choose. */
function dualComponent(raw: string, arms: LicenseFamily[]): LicenseComponent {
  const declared = [...new Set(arms)]
  const byRestriction = [...declared].sort((left, right) => RESTRICTION[COPYLEFT_OF[left]] - RESTRICTION[COPYLEFT_OF[right]])
  const chosen: LicenseFamily = byRestriction[0] ?? 'custom'
  return {
    name: 'declared',
    license: 'dual',
    // The label keeps the order the author wrote; only the tier is decided by
    // which arm is the least restrictive.
    label: declared.map((arm) => LABELS[arm]).join(' OR '),
    copyleft: COPYLEFT_OF[chosen],
    evidence: `declared "${raw.trim()}" — a dual licence, so the bundle may pick ${LABELS[chosen]}`,
    declared: true,
    arms: byRestriction,
    combination: 'or',
    governing: chosen,
  }
}

/**
 * The GNU families carry a version, and that version decides whether two of them
 * can be combined: `GPL-2.0-only` cannot join a GPL-3.0 bundle, while
 * `GPL-2.0-or-later` may be taken under version 3. Every other family here has a
 * single version, so it never enters this table.
 */
const VERSIONED: Partial<Record<LicenseFamily, { root: 'gpl' | 'lgpl'; major: number; minor: number }>> = {
  'gpl-2.0': { root: 'gpl', major: 2, minor: 0 },
  'gpl-3.0': { root: 'gpl', major: 3, minor: 0 },
  'lgpl-2.1': { root: 'lgpl', major: 2, minor: 1 },
  'lgpl-3.0': { root: 'lgpl', major: 3, minor: 0 },
}

/** `-only` / `-or-later`, and the deprecated bare `+` that means the latter. */
const SUFFIX_ONLY = /-only$/i
const SUFFIX_OR_LATER = /-or-later$/i
const SUFFIX_PLUS = /\+$/

/**
 * An operator only counts as one when it stands as a whole word: `and/or` and
 * `MIT/Apache-2.0` are shorthand for a choice, not expressions.
 */
const OPERATOR_AND = /(?:^|[\s(])AND(?=[\s)]|$)/i
const OPERATOR_OR = /(?:^|[\s(])OR(?=[\s)]|$)/i
/** Splitting on `OR` first is what puts `AND` at the tighter precedence. */
const SPLIT_AND = /\s+AND\s+/i
const SPLIT_OR = /\s+OR\s+/i

/** One leaf of an expression: a family plus the version suffix it was written with. */
interface ParsedArm {
  family: LicenseFamily
  suffix?: 'only' | 'or-later'
  label: string
  /** Why this arm is not simply its family, when it is worth saying. */
  note?: string
}

/**
 * A name the SPDX list does not define, written the way the specification asks for
 * it: `LicenseRef-<idstring>`, optionally scoped to a document. The idstring allows
 * letters, digits, `.` and `-` — which is what makes `LicenseRef-My Terms` not a
 * LicenseRef at all, and why a fail here means "an invention", not "a typo".
 */
const LICENSE_REF = /^(?:DocumentRef-[A-Za-z0-9.-]+:)?LicenseRef-([A-Za-z0-9.-]+)$/i

/**
 * The idstrings that are conventions rather than inventions.
 *
 * `LicenseRef-proprietary` is how a closed mod says it is closed, and answering
 * `unknown` there would turn this audit's one hard error into a warning for the most
 * common way a closed payload declares itself. Everything outside this list stays
 * unclassified, because a name is not a classification: `LicenseRef-gpl-3.0` is not
 * evidence of the GPL, it is a name someone chose.
 */
const LICENSE_REF_CONVENTIONS: ReadonlyMap<string, LicenseFamily> = new Map([
  ['proprietary', 'arr'],
  ['proprietary-license', 'arr'],
  ['arr', 'arr'],
  ['all-rights-reserved', 'arr'],
])

type LicenceExpression =
  | { kind: 'arm'; arm: ParsedArm }
  | { kind: 'and' | 'or'; left: LicenceExpression; right: LicenceExpression }
  | { kind: 'with'; base: LicenceExpression; exception: string; rule?: ExceptionRule }

/** Drop the parentheses that wrap the whole expression, one layer at a time. */
function stripOuterParens(text: string): string {
  let body = text.trim()
  while (body.startsWith('(') && body.endsWith(')')) {
    let depth = 0
    let wraps = true
    for (let index = 0; index < body.length; index += 1) {
      const character = body[index]
      if (character === '(') depth += 1
      else if (character === ')') {
        depth -= 1
        // The opening parenthesis closes before the end: two expressions, not one.
        if (depth === 0 && index < body.length - 1) {
          wraps = false
          break
        }
      }
    }
    if (!wraps) break
    body = body.slice(1, -1).trim()
  }
  return body
}

/** Split on an operator only where it sits outside every parenthesis. */
function splitTopLevel(text: string, separator: RegExp): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  let index = 0
  while (index < text.length) {
    const character = text[index]
    if (character === '(') depth += 1
    else if (character === ')') depth -= 1
    if (depth === 0) {
      const match = text.slice(index).match(separator)
      if (match !== null && match.index === 0 && match[0].trim() !== '') {
        parts.push(text.slice(start, index))
        index += match[0].length
        start = index
        continue
      }
    }
    index += 1
  }
  parts.push(text.slice(start))
  return parts.map((part) => part.trim()).filter((part) => part !== '')
}

/** One identifier, with its version suffix taken off before classification. */
function parseLeaf(text: string): ParsedArm | undefined {
  const body = stripOuterParens(text)
  if (body === '') return undefined
  const reference = LICENSE_REF.exec(body)
  if (reference !== null) {
    const idstring = reference[1] ?? ''
    const family = LICENSE_REF_CONVENTIONS.get(idstring.toLowerCase()) ?? 'custom'
    // The name is kept exactly as written. It is the only thing the declaration
    // actually says, and a report that renames `LicenseRef-proprietary` to
    // "All Rights Reserved" cannot be checked against the file it came from.
    return {
      family,
      label: body,
      note:
        family === 'arr'
          ? `a LicenseRef name, closed by its idstring "${idstring}" alone`
          : 'a LicenseRef name, which no SPDX list defines',
    }
  }
  let rest = body
  let suffix: 'only' | 'or-later' | undefined
  if (SUFFIX_ONLY.test(rest)) {
    suffix = 'only'
    rest = rest.replace(SUFFIX_ONLY, '')
  } else if (SUFFIX_OR_LATER.test(rest)) {
    suffix = 'or-later'
    rest = rest.replace(SUFFIX_OR_LATER, '')
  } else if (SUFFIX_PLUS.test(rest)) {
    suffix = 'or-later'
    rest = rest.replace(SUFFIX_PLUS, '')
  }
  const family = classifyArm(rest) ?? classifyArm(body)
  if (family === undefined) return undefined
  // A suffix only means something on a licence that has versions: `MIT+` is not
  // a choice of versions, so it is dropped rather than reported.
  const kept = VERSIONED[family] === undefined ? undefined : suffix
  return { family, suffix: kept, label: LABELS[family] + (kept === undefined ? '' : `-${kept}`) }
}

/** The exception after `WITH`, canonicalised when this audit knows it. */
function parseException(text: string): { rule: ExceptionRule } | undefined {
  const body = stripOuterParens(text).replace(/^the\s+/i, '').trim()
  if (body === '') return undefined
  for (const candidate of EXCEPTIONS) {
    if (candidate.pattern.test(body)) return { rule: candidate.rule }
  }
  return undefined
}

function joinChain(kind: 'and' | 'or', parts: readonly string[]): LicenceExpression | undefined {
  let left: LicenceExpression | undefined
  for (const part of parts) {
    const right = parseExpression(part)
    if (right === undefined) return undefined
    left = left === undefined ? right : { kind, left, right }
  }
  return left
}

/** A full SPDX expression, or `undefined` when a part of it is not a licence. */
function parseExpression(text: string): LicenceExpression | undefined {
  const body = stripOuterParens(text)
  if (body === '') return undefined
  // Loosest operator first, so what is left of the text is the tighter one:
  // `OR` then `AND` then `WITH`. Splitting `WITH` first would read
  // `GPL-2.0 WITH CE AND MIT` as one licence bound to an exception named "CE AND MIT".
  const alternatives = splitTopLevel(body, SPLIT_OR)
  if (alternatives.length > 1) return joinChain('or', alternatives)
  const requirements = splitTopLevel(body, SPLIT_AND)
  if (requirements.length > 1) return joinChain('and', requirements)
  const bound = splitTopLevel(body, SPLIT_WITH)
  if (bound.length > 1) {
    const base = parseExpression(bound[0] ?? '')
    if (base === undefined) return undefined
    const spelled = bound.slice(1).join(' WITH ')
    const known = parseException(spelled)
    return known === undefined
      ? { kind: 'with', base, exception: spelled }
      : { kind: 'with', base, exception: known.rule.label, rule: known.rule }
  }
  const arm = parseLeaf(body)
  return arm === undefined ? undefined : { kind: 'arm', arm }
}

interface EvaluatedExpression {
  tier: Copyleft
  governing: ParsedArm
  arms: LicenseFamily[]
  /** Set by a `WITH` node: the exception's own name, and whether it moved the tier. */
  exception?: string
  relaxed?: boolean
  /** And what it relaxed, so the reason does not call an output exception a link. */
  exceptionKind?: 'linking' | 'output'
}

function evaluateExpression(node: LicenceExpression): EvaluatedExpression {
  if (node.kind === 'arm') {
    return { tier: COPYLEFT_OF[node.arm.family], governing: node.arm, arms: [node.arm.family] }
  }
  if (node.kind === 'with') {
    const base = evaluateExpression(node.base)
    // An exception relaxes one specific obligation of one specific licence. Named
    // on a licence it was not written for, it is reported rather than applied: the
    // tier stays where it was and a human reads the terms.
    if (node.rule === undefined || !node.rule.applies.includes(base.governing.family)) {
      return { ...base, exception: node.exception, exceptionKind: node.rule?.kind, relaxed: false }
    }
    return { ...base, tier: node.rule.tier, exception: node.exception, exceptionKind: node.rule.kind, relaxed: true }
  }
  const left = evaluateExpression(node.left)
  const right = evaluateExpression(node.right)
  const rank = (evaluated: EvaluatedExpression): number => RESTRICTION[evaluated.tier]
  // `A AND B` has to satisfy both, so the stricter arm governs; `A OR B` may pick
  // either, so the more permissive one does. A tie keeps the left arm, so the
  // label and the evidence do not move when only the arms swap places.
  const leftWins = node.kind === 'and' ? rank(left) >= rank(right) : rank(left) <= rank(right)
  const governing = leftWins ? left : right
  return {
    tier: governing.tier,
    governing: governing.governing,
    arms: [...left.arms, ...right.arms],
    exception: governing.exception,
    relaxed: governing.relaxed,
  }
}

/**
 * Rebuild the expression with the parentheses it actually needs.
 *
 * `A AND B OR C` already reads as `(A AND B) OR C`, so a conjunction nested in a
 * disjunction needs none; a disjunction nested in a conjunction does, or the text
 * would read back as `A AND B OR C`. `WITH` binds tighter than both, so a bound
 * licence never needs parentheses of its own.
 */
function renderExpression(node: LicenceExpression, parent?: 'and' | 'or'): string {
  if (node.kind === 'arm') return node.arm.label
  if (node.kind === 'with') return `${renderExpression(node.base)} WITH ${node.exception}`
  const operator = node.kind === 'and' ? 'AND' : 'OR'
  const text = `${renderExpression(node.left, node.kind)} ${operator} ${renderExpression(node.right, node.kind)}`
  return parent === 'and' && node.kind === 'or' ? `(${text})` : text
}

/** A multi-arm declaration, with the tier its operator earns. */
function expressionComponent(raw: string, node: LicenceExpression, combination: 'and' | 'or'): LicenseComponent {
  const evaluated = evaluateExpression(node)
  const ordered = [...new Set(evaluated.arms)].sort(
    (left, right) => RESTRICTION[COPYLEFT_OF[left]] - RESTRICTION[COPYLEFT_OF[right]],
  )
  const joined =
    combination === 'and'
      ? 'a conjunction: every arm applies at once'
      : 'a disjunction: any one arm may be chosen'
  return {
    name: 'declared',
    license: 'dual',
    combination,
    label: renderExpression(node),
    copyleft: evaluated.tier,
    evidence: `declared "${raw.trim()}" — ${joined}, so ${evaluated.governing.label} decides the terms`,
    declared: true,
    arms: ordered,
    governing: evaluated.governing.family,
    suffix: evaluated.governing.suffix,
    ...(evaluated.exception === undefined ? {} : { exception: evaluated.exception }),
    ...(evaluated.relaxed === undefined ? {} : { exceptionRelaxed: evaluated.relaxed }),
    ...(evaluated.exceptionKind === undefined ? {} : { exceptionKind: evaluated.exceptionKind }),
    ...(evaluated.governing.note === undefined ? {} : { licenseRef: evaluated.governing.label }),
  }
}

/**
 * One licence carrying an exception: `GPL-2.0 WITH Classpath-exception-2.0`.
 *
 * The licence is still the licence — the attribution and source-availability terms
 * survive — so `license` keeps the family and only `copyleft` moves. A reader that
 * asks "is this GPL?" must keep getting GPL.
 */
function boundComponent(raw: string, node: Extract<LicenceExpression, { kind: 'with' }> & { base: Extract<LicenceExpression, { kind: 'arm' }> }): LicenseComponent {
  const arm = node.base.arm
  const evaluated = evaluateExpression(node)
  const settled =
    evaluated.relaxed === true
      ? node.rule?.kind === 'output'
        ? ', which covers what the tool generates rather than what links into the bundle'
        : ', which covers linking into the bundle'
      : ''
  return {
    name: 'declared',
    license: node.rule?.family ?? arm.family,
    label: `${arm.label} WITH ${node.rule?.label ?? node.exception}`,
    copyleft: evaluated.tier,
    evidence: `declared "${raw.trim()}" — ${arm.label} carries ${node.exception}${settled}`,
    declared: true,
    governing: arm.family,
    suffix: arm.suffix,
    exception: node.rule?.label ?? node.exception,
    ...(arm.note === undefined ? {} : { licenseRef: arm.label }),
    exceptionRelaxed: evaluated.relaxed === true,
    ...(node.rule === undefined ? {} : { exceptionKind: node.rule.kind }),
  }
}

/** Metadata strings mapped to a family. Order matters: the longest ids first. */
const DECLARED: Array<{ pattern: RegExp; family: LicenseFamily }> = [
  { pattern: /\blgpl\s*-?\s*v?\s*3(?:[.\s-]?0)?\b/i, family: 'lgpl-3.0' },
  { pattern: /\blgpl\s*-?\s*v?\s*2(?:[.\s-]?1)?\b/i, family: 'lgpl-2.1' },
  { pattern: /\bgpl\s*-?\s*v?\s*3(?:[.\s-]?0)?\b/i, family: 'gpl-3.0' },
  { pattern: /\bgpl\s*-?\s*v?\s*2(?:[.\s-]?0)?\b/i, family: 'gpl-2.0' },
  { pattern: /\bagpl\s*-?\s*3\b/i, family: 'gpl-3.0' },
  { pattern: /\bapache(?:\s+license)?\s*-?\s*2(?:[.\s-]?0)?\b/i, family: 'apache-2.0' },
  { pattern: /\bmpl\s*-?\s*2(?:[.\s-]?0)?\b/i, family: 'mpl-2.0' },
  { pattern: /\bbsd(?:\s*-?\s*(?:2|3)\s*-?\s*clause)?\b/i, family: 'bsd' },
  { pattern: /\bunlicense\b|\bcc0\b|\bpublic domain\b/i, family: 'unlicense' },
  { pattern: /^\s*mit\b|\bmit\s+licen[cs]e\b|\bexpat\b/i, family: 'mit' },
  { pattern: /\ball\s+rights\s+reserved\b|\barr\b|\bproprietary\b|\bclosed\s+source\b/i, family: 'arr' },
]

/** Text signatures, checked in order so LGPL is not swallowed by GPL. */
const TEXT: Array<{ pattern: RegExp; family: LicenseFamily }> = [
  // Look ahead for GPL so a file that only mentions the exception somewhere is
  // not classified as a GNU licence it never carried.
  { pattern: /^(?=[\s\S]*GNU\s+(?:LESSER\s+|AFFERO\s+)?GENERAL\s+PUBLIC)[\s\S]*class\s*path\s+exception/i, family: 'gpl-ce' },
  { pattern: /attribution[\s-]*non-?commercial|creative\s+commons[\s\S]{0,80}?non-?commercial/i, family: 'cc-by-nc' },
  { pattern: /GNU\s+LESSER\s+GENERAL\s+PUBLIC\s+LICENSE[\s\S]{0,400}?Version\s+3/i, family: 'lgpl-3.0' },
  { pattern: /GNU\s+LESSER\s+GENERAL\s+PUBLIC\s+LICENSE[\s\S]{0,400}?Version\s+2\.1/i, family: 'lgpl-2.1' },
  { pattern: /GNU\s+AFFERO\s+GENERAL\s+PUBLIC\s+LICENSE[\s\S]{0,400}?Version\s+3/i, family: 'gpl-3.0' },
  { pattern: /GNU\s+GENERAL\s+PUBLIC\s+LICENSE[\s\S]{0,400}?Version\s+3/i, family: 'gpl-3.0' },
  { pattern: /GNU\s+GENERAL\s+PUBLIC\s+LICENSE[\s\S]{0,400}?Version\s+2,?\s+June\s+1991/i, family: 'gpl-2.0' },
  { pattern: /Apache\s+License[\s\S]{0,160}?Version\s+2\.0/i, family: 'apache-2.0' },
  { pattern: /Mozilla\s+Public\s+License[\s\S]{0,160}?Version\s+2\.0/i, family: 'mpl-2.0' },
  { pattern: /Permission\s+is\s+hereby\s+granted,?\s+free\s+of\s+charge,?\s+to\s+any\s+person\s+obtaining\s+a\s+copy/i, family: 'mit' },
  { pattern: /Redistribution\s+and\s+use\s+in\s+source\s+and\s+binary\s+forms,?\s+with\s+or\s+without\s+modification,?\s+are\s+permitted/i, family: 'bsd' },
  { pattern: /This\s+is\s+free\s+and\s+unencumbered\s+software\s+released\s+into\s+the\s+public\s+domain/i, family: 'unlicense' },
  { pattern: /\bAll\s+rights\s+reserved\b/i, family: 'arr' },
]

function component(name: string, family: LicenseFamily, evidence: string, declared: boolean, entry?: string): LicenseComponent {
  return {
    name,
    entry,
    license: family,
    label: LABELS[family],
    copyleft: COPYLEFT_OF[family],
    evidence,
    declared,
  }
}

/**
 * Classify a declared licence string. Unrecognised values become `custom`.
 *
 * An `AND` / `OR` expression is parsed and evaluated; `MIT/Apache-2.0` and
 * `and/or` are the slash shorthand and stay on the dual path. A single
 * identifier keeps the version suffix it was written with, because `-only` and
 * `-or-later` are what make two GNU licences combinable or not.
 */
export function classifyDeclaration(raw: string): LicenseComponent {
  const text = raw.trim()
  if (text === '') return component('declared', 'unknown', 'an empty licence field', true)
  if (OPERATOR_AND.test(text) || OPERATOR_OR.test(text) || OPERATOR_WITH.test(text)) {
    const node = parseExpression(text)
    if (node !== undefined) {
      // One licence plus one exception is not a dual licence: the identity stays.
      if (node.kind === 'with' && node.base.kind === 'arm') {
        return boundComponent(text, { ...node, base: node.base })
      }
      return expressionComponent(text, node, node.kind === 'or' ? 'or' : 'and')
    }
    // An operator is present, so this is an expression, and one arm of it is not a
    // licence this audit can name. Falling through would let a prefix rule answer
    // for the whole string — `MIT AND SomeCustomLicense` read as plain MIT, which
    // is how a payload with unknown terms came out as a `none` tier.
    const what = OPERATOR_WITH.test(text) && !OPERATOR_AND.test(text) && !OPERATOR_OR.test(text)
      ? 'the exception on this licence is not one this audit can name'
      : 'an arm of this expression is not a licence this audit can name'
    return component('declared', 'unknown', `declared "${text}" — ${what}`, true)
  }
  const arms = dualArms(text)
  if (arms !== undefined) return dualComponent(text, arms)
  const arm = parseLeaf(text)
  if (arm !== undefined) return declaredArm(text, arm)
  return component('declared', 'custom', `declared "${text}"`, true)
}

/**
 * One arm of a declaration as the component the report carries.
 *
 * A `LicenseRef` arm keeps its written name in `label` and records it in `licenseRef`,
 * so the matrix row can be matched against the metadata string the author typed.
 */
function declaredArm(raw: string, arm: ParsedArm): LicenseComponent {
  const base = component(
    'declared',
    arm.family,
    `declared "${raw.trim()}"${arm.note === undefined ? '' : ` — ${arm.note}`}`,
    true,
  )
  return {
    ...base,
    label: arm.label,
    governing: arm.family,
    suffix: arm.suffix,
    ...(arm.note === undefined ? {} : { licenseRef: arm.label }),
  }
}

/** Classify a licence file body. `undefined` when no signature matched. */
export function classifyText(text: string): LicenseFamily | undefined {
  for (const rule of TEXT) {
    if (rule.pattern.test(text)) return rule.family
  }
  return undefined
}

const LICENSE_FILE = /(^|\/)(LICEN[CS]E|COPYING|UNLICENSE|COPYRIGHT)([^/]*)$/i
const MAX_LICENSE_BYTES = 96 * 1024

interface ArchiveLicence {
  name: string
  family: LicenseFamily
  evidence: string
}

/** The first licence file the archive carries, classified by its body. */
async function readLicenseFile(archive: ZipArchive): Promise<ArchiveLicence | undefined> {
  const candidates = archive.entries
    .filter((entry) => entry.isDirectory !== true && LICENSE_FILE.test(entry.name))
    .sort((left, right) => left.name.length - right.name.length || left.name.localeCompare(right.name))
  for (const entry of candidates) {
    let text: string | undefined
    try {
      text = await archive.readText(entry.name, { maxBytes: MAX_LICENSE_BYTES })
    } catch {
      text = undefined
    }
    if (text === undefined) continue
    const family = classifyText(text)
    if (family !== undefined) return { name: entry.name, family, evidence: `${entry.name} reads as ${LABELS[family]}` }
    if (/\bAll\s+rights\s+reserved\b/i.test(text)) {
      return { name: entry.name, family: 'arr', evidence: `${entry.name} reserves all rights` }
    }
    // A licence file with no recognisable body is still evidence of *something*.
    return { name: entry.name, family: 'custom', evidence: `${entry.name} carries no recognised licence text` }
  }
  return undefined
}

/** Read one archive's metadata and licence file. */
async function inspectArchive(archive: ZipArchive, name: string, entry?: string): Promise<LicenseComponent> {
  let declared: LicenseComponent | undefined
  try {
    const loader = await detectLoader(archive)
    const metadata = await readModMetadata(archive, loader.type)
    const raw = metadata?.license
    if (typeof raw === 'string' && raw.trim() !== '') {
      declared = classifyDeclaration(raw)
      declared.name = name
      declared.entry = entry
    }
  } catch {
    // metadata is best-effort: a malformed mods.toml must not sink the audit
  }
  const file = await readLicenseFile(archive)
  if (declared !== undefined) {
    if (file !== undefined && file.family !== declared.license) {
      // Declaration wins, but the disagreement is worth a note on the component.
      declared.evidence = `${declared.evidence}; ${file.evidence}`
    }
    return declared
  }
  if (file !== undefined) return component(name, file.family, file.evidence, false, entry)
  return component(name, 'none', 'no licence file and no declared licence', false, entry)
}

/**
 * The version axis, which only the GNU families have.
 *
 * `GPL-2.0-only` may not join a GPL-3.0 bundle, `GPL-2.0-or-later` may be taken
 * under version 3, and a bare `GPL-2.0` says neither, so it stays a review.
 * Anything without a version on both sides returns `undefined` and falls through
 * to the copyleft tier table.
 */
function versionVerdict(main: LicenseComponent, embedded: LicenseComponent): { verdict: Verdict; reason: string } | undefined {
  const payload = embedded.governing === undefined ? undefined : VERSIONED[embedded.governing]
  const bundle = main.governing === undefined ? undefined : VERSIONED[main.governing]
  if (payload === undefined || bundle === undefined) return undefined
  if (payload.root !== bundle.root) return undefined
  const position = payload.major - bundle.major || payload.minor - bundle.minor
  if (position === 0) {
    return { verdict: 'ok', reason: `both sides are ${embedded.label}, so the payload adds no further terms` }
  }
  const older = position < 0
  if (embedded.suffix === 'or-later' && older) {
    return { verdict: 'ok', reason: `${embedded.label} may be taken under the newer version the bundle already uses` }
  }
  if (embedded.suffix === 'only') {
    return {
      verdict: 'no',
      reason: `${embedded.label} is fixed to that version, which cannot be combined with ${main.label}`,
    }
  }
  if (embedded.suffix === 'or-later' && !older) {
    return {
      verdict: 'no',
      reason: `${embedded.label} offers only that version or later, while the bundle is ${main.label}`,
    }
  }
  return {
    verdict: 'review',
    reason: `${embedded.label} and ${main.label} differ in version, and a bare identifier does not say whether a later version may be taken`,
  }
}

/**
 * Policy table: may `embedded` travel inside `main`?
 *
 * `no` is the only verdict that becomes an error. Weak copyleft and unknown
 * licences are `review` — a human has to read them, but the report must not
 * pretend to be a lawyer. The report marks weak copyleft as `LICENSE_REVIEW`
 * (info) and unidentified payloads as `LICENSE_UNKNOWN` (warning) so a caller
 * can triage the second one first.
 */
export function compatibility(main: LicenseComponent, embedded: LicenseComponent): { verdict: Verdict; reason: string } {
  if (embedded.copyleft === 'proprietary') {
    return {
      verdict: 'no',
      reason:
        embedded.licenseRef === undefined
          ? 'a closed payload cannot be redistributed inside anything'
          : `a closed payload cannot be redistributed inside anything — ${embedded.licenseRef} is closed by its name, not by a licence text this audit read`,
    }
  }
  if (embedded.exception !== undefined) {
    // An exception answers one question — does linking pull the bundle in — and it
    // is read before the version axis, because it can never make two versions
    // compatible with each other.
    const licence = LABELS[embedded.license]
    if (embedded.arms !== undefined) {
      // SPDX attaches an exception to one licence, never to a group. The tier is
      // still computed from the arms, but the wording is not something to guess at.
      return {
        verdict: 'review',
        reason: `an exception attaches to a single licence, but this declaration is ${embedded.combination === 'and' ? 'a conjunction' : 'a disjunction'} of several, so read the terms`,
      }
    }
    const spelled = embedded.exception === 'Classpath-exception-2.0' ? 'Classpath Exception' : embedded.exception
    if (embedded.exceptionRelaxed === true) {
      if (embedded.copyleft === 'none') {
        return {
          verdict: 'ok',
          reason: `${spelled} is written for ${licence}, whose terms are permissive already: nothing about the bundle changes`,
        }
      }
      const forced = embedded.license === 'gpl-ce' ? 'the GPL' : licence
      const relaxed =
        embedded.exceptionKind === 'output'
          ? `covers what the tool generates or ships alongside it, not the code written against it, so ${forced} does not reach the bundle through that output`
          : `covers linking, so the bundle is not forced to ${forced}`
      return {
        verdict: 'review',
        reason: `${spelled} ${relaxed}; the payload keeps its own terms — source availability, notices, published modifications`,
      }
    }
    return {
      verdict: 'review',
      reason: `${spelled} is not an exception this audit applies to ${licence}, so what it relaxes cannot be ruled out without reading the terms`,
    }
  }
  const versioned = versionVerdict(main, embedded)
  if (versioned !== undefined) return versioned
  if (embedded.copyleft === 'strong' && main.copyleft !== 'strong') {
    if (embedded.combination === 'and') {
      return {
        verdict: 'no',
        reason: `the declaration is a conjunction and ${embedded.label} is strong copyleft, so every one of its terms applies and the bundle is pulled to GPL terms, while the mod is ${main.label}`,
      }
    }
    if (embedded.combination === 'or' && (embedded.arms ?? []).every((arm) => COPYLEFT_OF[arm] === 'strong')) {
      return {
        verdict: 'no',
        reason: `every arm of ${embedded.label} is strong copyleft, so choosing between them still forces the bundle to GPL terms, while the mod is ${main.label}`,
      }
    }
    return {
      verdict: 'no',
      reason: `strong copyleft would force the whole bundle to ${embedded.label}, but the mod is ${main.label}`,
    }
  }
  if (embedded.copyleft === 'strong' && main.copyleft === 'strong') {
    return { verdict: 'review', reason: 'both sides are strong copyleft: check they are the same version and compatible' }
  }
  if (embedded.copyleft === 'weak') {
    if (embedded.license === 'gpl-ce') {
      return {
        verdict: 'review',
        reason: `the Classpath Exception covers linking, so the bundle is not forced to the GPL, but the payload's own terms — source availability, notices, published modifications — still ship`,
      }
    }
    return { verdict: 'review', reason: `${embedded.label} allows embedding, but the payload must stay replaceable` }
  }
  if (embedded.copyleft === 'noncommercial') {
    return {
      verdict: 'review',
      reason: `${embedded.label} forbids commercial use: it may ship only while the bundle stays free of paid downloads, ads and paid hosting`,
    }
  }
  if (embedded.copyleft === 'unknown') {
    return {
      verdict: 'unknown',
      reason:
        embedded.licenseRef === undefined
          ? 'the payload licence could not be identified'
          : `the payload declares ${embedded.licenseRef}, a name no SPDX list defines, so its terms have to be read from the payload`,
    }
  }
  if (main.copyleft === 'proprietary') {
    return { verdict: 'review', reason: 'the bundle is closed while this payload is open: attribution must still ship' }
  }
  if (main.copyleft === 'unknown') {
    return { verdict: 'unknown', reason: 'the mod licence could not be identified' }
  }
  return { verdict: 'ok', reason: `permissive payload inside a ${main.label} bundle` }
}

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

export interface LicenseAuditResult {
  main: LicenseComponent
  embedded: LicenseComponent[]
  matrix: LicenseMatrixRow[]
  conflicts: number
  arrEmbedded: number
  unknown: number
}

/**
 * The audit itself, over an already-open archive.
 *
 * Nested payloads are read here rather than by the generic Jar-in-Jar merge:
 * this mode wants one matrix across the whole bundle, not one report per
 * payload.
 */
export async function licenseAudit(
  archive: ZipArchive,
  jarPath: string,
  args: AuditToolArgs,
  signal: AbortSignal | undefined,
): Promise<LicenseAuditResult> {
  const main = await inspectArchive(archive, jarPath)
  const embedded: LicenseComponent[] = []
  await withNestedJars(archive, { filter: args.nestedJarFilter, parentDir: args.outputDir }, async (payloads: NestedJarPayload[]) => {
    for (const payload of payloads) {
      throwIfAborted(signal, `The licence audit of ${payload.entry}`)
      let child: ZipArchive | undefined
      try {
        child = await openJar(String(payload.path))
        embedded.push(await inspectArchive(child, payload.fileName, payload.entry))
      } catch {
        embedded.push(component(payload.fileName, 'unknown', 'the payload could not be opened', false, payload.entry))
      } finally {
        if (child !== undefined) await child.close()
      }
    }
    return payloads.length
  })

  const matrix: LicenseMatrixRow[] = []
  let conflicts = 0
  let arrEmbedded = 0
  let unknown = 0
  for (const payload of embedded) {
    const verdict = compatibility(main, payload)
    if (verdict.verdict === 'no') {
      if (payload.copyleft === 'proprietary') arrEmbedded += 1
      else conflicts += 1
    }
    if (verdict.verdict === 'unknown') unknown += 1
    matrix.push({
      component: payload.entry ?? payload.name,
      license: payload.label,
      copyleft: payload.copyleft,
      verdict: verdict.verdict,
      reason: verdict.reason,
    })
  }
  return { main, embedded, matrix, conflicts, arrEmbedded, unknown }
}

/** Dispatch entry: opens the archive, folds the result into a report. */
export async function runLicenseAudit(
  args: AuditToolArgs,
  signal: AbortSignal | undefined,
  remember: (scan: AuditScan) => void,
): Promise<ModuleReport> {
  const archive = await openJar(args.jarPath)
  // The audit reads metadata and text only, so no class is parsed.
  remember({
    jarPath: args.jarPath,
    archive,
    classes: [],
    resources: [...archive.entries],
    warnings: [],
    truncated: false,
    classesScanned: 0,
    classesSkipped: 0,
  })

  const result = await licenseAudit(archive, args.jarPath, args, signal)
  const report = makeReport('license-audit', args.jarPath, '', COPYRIGHT_NOTICE)
  const { main, embedded, matrix } = result

  report.findings.push(
    finding('info', 'LICENSE_AUDIT', `main licence ${main.label}, ${embedded.length} embedded payload(s)`, {
      suggestion: `evidence: ${main.evidence}`,
    }),
  )
  if (main.license === 'none') {
    report.findings.push(
      finding('warning', 'LICENSE_UNKNOWN', 'the mod declares no licence and ships no licence file', {
        suggestion: 'Add a LICENSE file and a licence field in the mod metadata: consumers cannot tell what they may do with the jar.',
      }),
    )
  } else if (main.license === 'custom' || main.license === 'unknown') {
    report.findings.push(
      finding('warning', 'LICENSE_UNKNOWN', `the mod licence could not be identified: ${main.evidence}`, {
        suggestion: 'Use an SPDX identifier (MIT, Apache-2.0, LGPL-3.0, GPL-3.0, All Rights Reserved) in the metadata so the terms are machine-readable.',
      }),
    )
  }

  for (const payload of embedded) {
    if (payload.copyleft === 'proprietary') {
      report.findings.push(
        finding(
          'error',
          'LICENSE_ARR_EMBEDDED',
          payload.licenseRef === undefined
            ? `${payload.name} is closed, but it ships inside ${main.label} in ${payload.entry}`
            : `${payload.name} is closed by its name ${payload.licenseRef}, and ships inside ${main.label} in ${payload.entry}`,
          {
            sourceJar: payload.entry,
            suggestion:
              payload.licenseRef === undefined
                ? 'Remove the payload, get an explicit redistribution grant, or make it optional at runtime.'
                : `Remove the payload, get an explicit redistribution grant, or make it optional at runtime. The terms are not in the jar: ${payload.licenseRef} is a name, so ask the author for the text.`,
          },
        ),
      )
    } else if (payload.copyleft === 'strong' && main.copyleft !== 'strong') {
      // A conjunction is stronger than a single licence: it is not "or license the
      // mod under it later", because every arm applies from the start.
      const conjunction = payload.combination === 'and'
      report.findings.push(
        finding('error', 'LICENSE_CONFLICT', `${payload.name} (${payload.label}) is strong copyleft, but the mod is ${main.label}`, {
          sourceJar: payload.entry,
          suggestion: conjunction
            ? `Shipping this payload would force the bundle to every term of ${payload.label}, because a conjunction applies them all at once; replace the library, or license the mod accordingly.`
            : `Shipping this payload would force the bundle to ${payload.label}; replace the library, or license the mod accordingly.`,
        }),
      )
    } else if (payload.copyleft === 'weak') {
      report.findings.push(
        finding('info', 'LICENSE_REVIEW', `${payload.name} (${payload.label}) may be embedded, but its terms need a human read`, {
          sourceJar: payload.entry,
          suggestion: compatibility(main, payload).reason,
        }),
      )
    } else if (payload.copyleft === 'noncommercial') {
      report.findings.push(
        finding('warning', 'LICENSE_NONCOMMERCIAL', `${payload.name} (${payload.label}) forbids commercial use`, {
          sourceJar: payload.entry,
          suggestion: compatibility(main, payload).reason,
        }),
      )
    } else if (payload.license === 'dual') {
      // A conjunction is not a choice: every arm applies, so the wording must not
      // invite the reader to pick the convenient one.
      const conjunction = payload.combination === 'and'
      const arms = (payload.arms ?? []).map((arm) => LABELS[arm])
      report.findings.push(
        finding(
          'info',
          'LICENSE_DUAL',
          conjunction
            ? `${payload.name} (${payload.label}) requires every one of its terms`
            : `${payload.name} (${payload.label}) offers a choice of terms`,
          {
            sourceJar: payload.entry,
            suggestion: conjunction
              ? `Comply with all of them (${arms.join(' and ')}); the most restrictive arm is what the bundle has to satisfy.`
              : `Ship under one arm and comply with it (${arms.join(' or ')}); attribution is still required, and the matrix compares the most permissive arm.`,
          },
        ),
      )
    } else if (payload.copyleft === 'unknown') {
      report.findings.push(
        finding(
          'warning',
          'LICENSE_UNKNOWN',
          payload.licenseRef === undefined
            ? `${payload.name} (${payload.label}) has no identifiable licence`
            : `${payload.name} declares ${payload.licenseRef}, a name no SPDX list defines`,
          {
            sourceJar: payload.entry,
            suggestion: compatibility(main, payload).reason,
          },
        ),
      )
    } else if (payload.copyleft === 'none' && main.copyleft === 'proprietary') {
      report.findings.push(
        finding('info', 'LICENSE_ATTRIBUTION', `${payload.name} (${payload.label}) ships inside a closed bundle`, {
          sourceJar: payload.entry,
          suggestion: 'The licence still requires attribution: keep its notice in the distributed jar.',
        }),
      )
    }
  }

  const verdictOf = (row: LicenseMatrixRow): string => row.verdict
  report.summary = `main ${main.label}, ${embedded.length} embedded payload(s)${result.conflicts > 0 ? `, ${result.conflicts} conflict(s)` : ''}${result.arrEmbedded > 0 ? `, ${result.arrEmbedded} closed payload(s)` : ''}`
  report.data = {
    license: {
      main: {
        label: main.label,
        family: main.license,
        copyleft: main.copyleft,
        evidence: main.evidence,
        arms: main.arms,
        combination: main.combination,
        suffix: main.suffix,
        exception: main.exception,
        exceptionKind: main.exceptionKind,
        licenseRef: main.licenseRef,
      },
      embedded: embedded.map((payload) => ({
        name: payload.name,
        entry: payload.entry,
        label: payload.label,
        family: payload.license,
        copyleft: payload.copyleft,
        evidence: payload.evidence,
        arms: payload.arms,
        combination: payload.combination,
        suffix: payload.suffix,
        exception: payload.exception,
        exceptionKind: payload.exceptionKind,
        licenseRef: payload.licenseRef,
      })),
      conflicts: result.conflicts,
      arrEmbedded: result.arrEmbedded,
      unknown: result.unknown,
      matrix,
    },
    mainLicense: main.label,
    matrix,
    tables: [
      {
        title: 'Licence matrix',
        headers: ['component', 'licence', 'copyleft', 'verdict', 'why'],
        rows: [
          [main.name, main.label, main.copyleft, '—', main.evidence],
          ...matrix.map((row) => [row.component, row.license, row.copyleft, verdictOf(row), row.reason]),
        ].map((row) => row.map((cell) => (String(cell).length > 64 ? `${String(cell).slice(0, 63)}…` : String(cell)))),
      },
    ],
  }
  if (result.conflicts > 0 || result.arrEmbedded > 0) {
    report.nextSteps.push('Resolve every LICENSE_CONFLICT / LICENSE_ARR_EMBEDDED finding before publishing: those payloads cannot ship as they are.')
  }
  if (embedded.length === 0) {
    report.nextSteps.push('No embedded payload was found; pass a Fabric host jar to see its META-INF/jars libraries in the same matrix.')
  }
  report.nextSteps.push('Verdicts come from a policy table, not from legal review: read the licence of every "review" row yourself.')
  return finishReport(report)
}
