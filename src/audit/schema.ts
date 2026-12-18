/**
 * Argument schema for `mc_mod_audit`.
 *
 * Every mode is read-only except `rules` (which can export a rule file) and
 * `risk-report` (which can write the markdown dossier), so the two writing
 * switches default to off and are named explicitly.
 */

import { DecompileError } from '../core/errors.js'
import { expandPath } from '../tool/schema.js'
import { COPYRIGHT_REMINDER } from '../copyright.js'
import { AUDIT_MODES, isDeepMode, type AuditMode } from './types.js'
import { asBoolean, asNumber, asString, deprecationNotes, resolveCompareTarget, resolveTarget } from '../common/coerce.js'
import { COMMON_DESCRIPTIONS, DEPRECATED_ALIAS_DESCRIPTION } from '../common/coerce.js'
import { asReportTier, REPORT_TIERS, type ReportTier } from '../common/tiers.js'

export const AUDIT_TOOL_NAME = 'mc_mod_audit'

export interface AuditToolArgs {
  mode: AuditMode
  cwd: string
  jarPath: string
  compareJarPath?: string
  rulesPath?: string
  outputDir?: string
  maxClasses?: number
  maxClassBytes?: number
  minStringLength: number
  exportRules: boolean
  writeReport: boolean
  /** cfg / constants / callchain: class to inspect (dot or slash form). */
  className?: string
  /** cfg: restrict the graph to one method (name, or name+descriptor substring). */
  method?: string
  /** constants: the literal to trace. */
  value?: string
  /** dataflow view: `chains` (default) or the absorbed constants `usages` view. */
  view?: 'chains' | 'usages'
  /** semantic-rules dialect: semantic (default), pattern (absorbed `rules`) or sequence (absorbed `bytecode-rules`). */
  dialect?: 'semantic' | 'pattern' | 'sequence'
  /** constants: match the literal exactly instead of as a substring. */
  exact: boolean
  /** callchain: start class (falls back to className). */
  fromClass?: string
  /** callchain: target class; when set, up to five paths are reported. */
  toClass?: string
  /** callchain: hop limit. */
  depth: number
  /** cfg / callchain: node cap. */
  maxNodes: number
  /** locate: the trace text to analyse. */
  sample?: string
  /** locate: a file holding the trace, when sample is not given. */
  samplePath?: string
  /** Resumable sweeps: a checkpoint key to write under (v0.12 item 15). */
  checkpoint?: string
  /** Resumable sweeps: continue from a reusable checkpoint instead of starting over. */
  resume: boolean
  /** How much of the report the caller wants back (v0.12 item 16). */
  reportTier: ReportTier
  /** Jar-in-Jar (v1.1.0): audit every META-INF/jars payload as well. */
  includeNestedJars: boolean
  /** Jar-in-Jar: a glob limiting which payloads run, e.g. "fabric-api-*.jar". */
  nestedJarFilter?: string
  /** v3.0.0: deprecation notes, carried into the report so the caller learns the new spelling. */
  notes: string[]
}

export interface ParseAuditOptions {
  cwd: string
  enabled: boolean
  /** v0.12: deep static-analysis modes are gated separately (`enableDeepAnalysis`). */
  deep?: boolean
}

function resolvePath(value: string | undefined, cwd: string): string | undefined {
  if (value === undefined) return undefined
  return expandPath(value, cwd)
}

export function parseAuditArgs(raw: Record<string, unknown>, options: ParseAuditOptions): AuditToolArgs {
  if (options.enabled !== true) {
    throw new DecompileError('E_AUDIT_DISABLED', 'The reverse-audit module is disabled in this profile.', {
      hint: 'Set `enableAudit: true` in the plugin config (cordis.patch.yml) and reload the plugin.',
    })
  }
  if (raw.iOwnTheRights !== true) {
    throw new DecompileError('E_OWNERSHIP_NOT_CONFIRMED', COPYRIGHT_REMINDER, {
      hint: 'Pass iOwnTheRights: true only for jars you wrote or are licensed to analyse.',
    })
  }

  const mode = asString(raw.mode) as AuditMode | undefined
  if (mode === undefined || !(AUDIT_MODES as readonly string[]).includes(mode)) {
    throw new DecompileError('E_BAD_ARGUMENT', `mode must be one of: ${AUDIT_MODES.join(', ')}`)
  }
  if (isDeepMode(mode) && options.deep !== true) {
    throw new DecompileError('E_DEEP_ANALYSIS_DISABLED', `The deep static-analysis mode "${mode}" is disabled in this profile.`, {
      hint: 'Set `enableDeepAnalysis: true` in the plugin config (cordis.patch.yml) and reload the plugin.',
    })
  }

  const target = resolveTarget(raw, {
    aliases: ['jarPath', 'root', 'sourceDir'],
    required: true,
    label: 'the mod jar to analyse, e.g. jarPath: "D:/mods/mymod-1.0.0.jar"',
  }) as ReturnType<typeof resolveTarget> & { value: string }
  const jarRaw = target.value

  const compareTarget = resolveCompareTarget(raw, { aliases: ['compareJarPath', 'compareWith', 'libraryDir'] })
  const compareRaw = compareTarget === undefined ? undefined : compareTarget.value
  if (mode === 'bytecode-diff' && compareRaw === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'compareJarPath is required for bytecode-diff.', {
      hint: 'Pass the older jar as compareJarPath; `jarPath` is the newer side.',
    })
  }

  const className = asString(raw.className)
  const fromClass = asString(raw.fromClass)
  const value = asString(raw.value)
  const viewRaw = asString(raw.view)
  if (viewRaw !== undefined && viewRaw !== 'chains' && viewRaw !== 'usages') {
    throw new DecompileError('E_BAD_ARGUMENT', 'view must be one of: chains, usages')
  }
  const dialectRaw = asString(raw.dialect)
  if (dialectRaw !== undefined && dialectRaw !== 'semantic' && dialectRaw !== 'pattern' && dialectRaw !== 'sequence') {
    throw new DecompileError('E_BAD_ARGUMENT', 'dialect must be one of: semantic, pattern, sequence')
  }
  const dialect = dialectRaw ?? (mode === 'rules' ? 'pattern' : mode === 'bytecode-rules' ? 'sequence' : mode === 'semantic-rules' ? 'semantic' : undefined)
  if ((mode === 'semantic-rules' || mode === 'rules' || mode === 'bytecode-rules') && dialect === 'sequence' && options.deep !== true) {
    throw new DecompileError('E_DEEP_ANALYSIS_DISABLED', 'The sequence rule dialect is disabled in this profile.', {
      hint: 'Set `enableDeepAnalysis: true` in the plugin config (cordis.patch.yml) and reload the plugin.',
    })
  }
  const sample = asString(raw.sample)
  const samplePath = asString(raw.samplePath)
  if (mode === 'cfg' && className === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'className is required for cfg.', {
      hint: 'Pass the class to graph, e.g. className: "com.example.mymod.TickHandler". A simple name works too.',
    })
  }
  if ((mode === 'constants' || mode === 'dataflow') && value === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'value is required for constants.', {
      hint: 'Pass the literal to trace, e.g. value: "minecraft:diamond_sword". dataflow takes the same seed and follows it across methods.',
    })
  }
  if (mode === 'callchain' && fromClass === undefined && className === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'fromClass is required for callchain.', {
      hint: 'Pass the class to start from, e.g. fromClass: "com.example.mymod.ServerEvents".',
    })
  }
  if (mode === 'locate' && sample === undefined && samplePath === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'locate needs a sample: pass `sample` (trace text) or `samplePath` (a file).', {
      hint: 'Paste the `at …` frames or the `Caused by:` line; more context gives a sharper ranking.',
    })
  }

  const notes = [
    ...deprecationNotes(target, 'target'),
    ...(compareTarget === undefined ? [] : deprecationNotes(compareTarget, 'compareTarget')),
  ]

  const cwd = options.cwd
  return {
    mode,
    notes,
    cwd,
    jarPath: expandPath(jarRaw, cwd),
    compareJarPath: resolvePath(compareRaw, cwd),
    rulesPath: resolvePath(asString(raw.rulesPath), cwd),
    outputDir: resolvePath(asString(raw.outputDir), cwd),
    maxClasses: asNumber(raw.maxClasses, 5000, 1, 50_000) ?? 5000,
    maxClassBytes: asNumber(raw.maxClassBytes, 8 * 1024 * 1024, 1024, 256 * 1024 * 1024) ?? 8 * 1024 * 1024,
    minStringLength: asNumber(raw.minStringLength, 6, 1, 512) ?? 6,
    exportRules: asBoolean(raw.exportRules),
    writeReport: asBoolean(raw.writeReport, true),
    className,
    method: asString(raw.method),
    value,
    view: viewRaw,
    dialect,
    exact: asBoolean(raw.exact),
    fromClass,
    toClass: asString(raw.toClass),
    depth: asNumber(raw.depth, 4, 1, 12) ?? 4,
    maxNodes: asNumber(raw.maxNodes, 0, 0, 5000) ?? 0,
    sample,
    samplePath: resolvePath(samplePath, cwd),
    checkpoint: asString(raw.checkpoint),
    resume: asBoolean(raw.resume),
    reportTier: asReportTier(raw.reportTier),
    includeNestedJars: asBoolean(raw.includeNestedJars),
    nestedJarFilter: asString(raw.nestedJarFilter),
  }
}

export const auditParameters = {
  type: 'object',
  additionalProperties: false,
  required: ['mode'],
  properties: {
    mode: {
      type: 'string',
      enum: [...AUDIT_MODES],
      description: 'Which audit to run. Inspect the jar metadata first (decompile_mc_mod_jar mode="inspect") when unsure.',
    },
    target: { type: 'string', description: COMMON_DESCRIPTIONS.target },
    compareTarget: { type: 'string', description: COMMON_DESCRIPTIONS.compareTarget },
    jarPath: { type: 'string', description: `Mod jar to analyse. ${DEPRECATED_ALIAS_DESCRIPTION}` },
    compareJarPath: { type: 'string', description: `A second jar: bytecode-diff's older side, or the partner mod for mixin-conflict / mixin-trace. ${DEPRECATED_ALIAS_DESCRIPTION}` },
    compareWith: { type: 'string', description: DEPRECATED_ALIAS_DESCRIPTION },
    rulesPath: {
      type: 'string',
      description: 'rules mode: JSON rule file to load. Omit to scan with the built-in baseline; pass exportRules to write a template.',
    },
    outputDir: {
      type: 'string',
      description: 'Where rules export and the risk-report markdown are written. Defaults to the jar directory.',
    },
    maxClasses: {
      type: 'number',
      description: 'Cap on analysed classes (default 5000). Raise it for large mods, lower it for a quick pass.',
    },
    maxClassBytes: {
      type: 'number',
      description: 'Skip class entries larger than this many bytes (default 8 MiB).',
    },
    minStringLength: {
      type: 'number',
      description: 'Ignore literals shorter than this when looking for plaintext clues (default 6).',
    },
    exportRules: {
      type: 'boolean',
      description: 'rules mode: also write the built-in baseline rules to outputDir/mc-mod-audit-rules.json.',
    },
    writeReport: {
      type: 'boolean',
      description: 'risk-report mode: write the markdown dossier next to the jar (default true).',
    },
    className: {
      type: 'string',
      description: 'cfg (required), constants / callchain (optional): the class to inspect. Dot or slash form; a bare simple name also resolves.',
    },
    method: {
      type: 'string',
      description: 'cfg: graph only this method. Accepts a method name or a name+descriptor substring.',
    },
    value: {
      type: 'string',
      description: 'constants / dataflow (required): the literal to trace — e.g. "minecraft:diamond_sword", "net.example.api", "64".',
    },
    view: {
      type: 'string',
      enum: ['chains', 'usages'],
      description: 'dataflow: `chains` (default) follows a seed across methods; `usages` is the absorbed constants literal-usage view.',
    },
    dialect: {
      type: 'string',
      enum: ['semantic', 'pattern', 'sequence'],
      description: 'semantic-rules: `semantic` (default), `pattern` (absorbed rules dictionary dialect) or `sequence` (absorbed bytecode-rules multi-step dialect).',
    },
    exact: {
      type: 'boolean',
      description: 'constants: match the literal exactly instead of as a substring (default false).',
    },
    fromClass: {
      type: 'string',
      description: 'callchain (required): the start class. Falls back to className.',
    },
    toClass: {
      type: 'string',
      description: 'callchain: target class. When set, up to five shortest call paths are reported; a target outside the jar is treated as external.',
    },
    depth: {
      type: 'number',
      description: 'callchain: hop limit (default 4, max 12).',
    },
    maxNodes: {
      type: 'number',
      description: 'cfg / callchain: node cap (cfg default 80 blocks per method, callchain default 120 classes).',
    },
    sample: {
      type: 'string',
      description: 'locate: the failure text — stack frames, a Caused-by line, or a log tail.',
    },
    samplePath: {
      type: 'string',
      description: 'locate: a file to read the failure text from, when sample is not given (e.g. a crash report).',
    },
    iOwnTheRights: {
      type: 'boolean',
      description: 'Required acknowledgement: you wrote the jar or hold a licence that permits analysing it.',
    },
    checkpoint: {
      type: 'string',
      description: 'Resumable sweep: a name for the checkpoint to write under (e.g. "mymod-taint"). Omit to run without progress saving.',
    },
    resume: {
      type: 'boolean',
      description: 'Resumable sweep: continue from a checkpoint with the same name and the same jar instead of starting over (default false).',
    },
    reportTier: {
      type: 'string',
      enum: [...REPORT_TIERS],
      description: 'How much of the report to return: summary (verdict + worst findings), detailed (default), raw (nothing trimmed).',
    },
    includeNestedJars: {
      type: 'boolean',
      description: 'Jar-in-Jar: also run this mode over every META-INF/jars payload and merge the findings, each tagged with the payload it came from (default false).',
    },
    nestedJarFilter: {
      type: 'string',
      description: 'Jar-in-Jar: which payloads to run, as a glob on the entry name (e.g. "fabric-api-*.jar" or "^META-INF/jars/fabric-.*"). Omit for all of them.',
    },
  },
} as const
