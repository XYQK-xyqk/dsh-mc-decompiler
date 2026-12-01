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
  /** The arms of a dual licence, most permissive first. */
  arms?: LicenseFamily[]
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
  }
}

/** Metadata strings mapped to a family. Order matters: the longest ids first. */
const DECLARED: Array<{ pattern: RegExp; family: LicenseFamily }> = [
  { pattern: /\blgpl\s*-?\s*3(?:[.\s-]?0)?\b/i, family: 'lgpl-3.0' },
  { pattern: /\blgpl\s*-?\s*2(?:[.\s-]?1)?\b/i, family: 'lgpl-2.1' },
  { pattern: /\bgpl\s*-?\s*3(?:[.\s-]?0)?\b/i, family: 'gpl-3.0' },
  { pattern: /\bgpl\s*-?\s*2(?:[.\s-]?0)?\b/i, family: 'gpl-2.0' },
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

/** Classify a declared licence string. Unrecognised values become `custom`. */
export function classifyDeclaration(raw: string): LicenseComponent {
  const text = raw.trim()
  if (text === '') return component('declared', 'unknown', 'an empty licence field', true)
  const arms = dualArms(text)
  if (arms !== undefined) return dualComponent(text, arms)
  const single = classifyArm(text)
  if (single !== undefined) return component('declared', single, `declared "${text}"`, true)
  return component('declared', 'custom', `declared "${text}"`, true)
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
    return { verdict: 'no', reason: 'a closed payload cannot be redistributed inside anything' }
  }
  if (embedded.copyleft === 'strong' && main.copyleft !== 'strong') {
    if (embedded.license === 'dual') {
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
    return { verdict: 'unknown', reason: 'the payload licence could not be identified' }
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
        finding('error', 'LICENSE_ARR_EMBEDDED', `${payload.name} is closed, but it ships inside ${main.label} in ${payload.entry}`, {
          sourceJar: payload.entry,
          suggestion: 'Remove the payload, get an explicit redistribution grant, or make it optional at runtime.',
        }),
      )
    } else if (payload.copyleft === 'strong' && main.copyleft !== 'strong') {
      report.findings.push(
        finding('error', 'LICENSE_CONFLICT', `${payload.name} (${payload.label}) is strong copyleft, but the mod is ${main.label}`, {
          sourceJar: payload.entry,
          suggestion: `Shipping this payload would force the bundle to ${payload.label}; replace the library, or license the mod accordingly.`,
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
      report.findings.push(
        finding('info', 'LICENSE_DUAL', `${payload.name} (${payload.label}) offers a choice of terms`, {
          sourceJar: payload.entry,
          suggestion: `Ship under one arm and comply with it (${(payload.arms ?? []).map((arm) => LABELS[arm]).join(' or ')}); attribution is still required, and the matrix compares the most permissive arm.`,
        }),
      )
    } else if (payload.copyleft === 'unknown') {
      report.findings.push(
        finding('warning', 'LICENSE_UNKNOWN', `${payload.name} (${payload.label}) has no identifiable licence`, {
          sourceJar: payload.entry,
          suggestion: compatibility(main, payload).reason,
        }),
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
      },
      embedded: embedded.map((payload) => ({
        name: payload.name,
        entry: payload.entry,
        label: payload.label,
        family: payload.license,
        copyleft: payload.copyleft,
        evidence: payload.evidence,
        arms: payload.arms,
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
