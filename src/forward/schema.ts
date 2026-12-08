/**
 * Argument parsing for `mc_mod_forward` (fifth tool).
 *
 * Generators default to `dryRun: true` — writing Java into someone else's
 * source tree is the one irreversible thing this tool must not do by accident.
 */

import { DecompileError } from '../core/errors.js'
import {
  asBoolean,
  asNumber,
  asString,
  asStringArray,
  deprecationNotes,
  oneOf,
  resolveCompareTarget,
  resolveWrite,
} from '../common/coerce.js'
import { COMMON_DESCRIPTIONS, DEPRECATED_ALIAS_DESCRIPTION } from '../common/coerce.js'
import { asReportTier, REPORT_TIERS, type ReportTier } from '../common/tiers.js'
import {
  FORWARD_MODES,
  FORWARD_TARGETS,
  FORWARD_LOADERS,
  isEngineeringMode,
  profileFor,
  type ForwardLoader,
  type ForwardMode,
  type ForwardTarget,
} from './types.js'

export const FORWARD_TOOL_NAME = 'mc_mod_forward'

export interface ForwardToolArgs {
  mode: ForwardMode
  /** Session cwd, used to resolve relative paths. */
  cwd: string
  /** Project root that the generator writes into. */
  root: string
  modId?: string
  target: ForwardTarget
  loader: ForwardLoader
  /** Resource namespace; defaults to modId. */
  namespace?: string
  /** Entry being generated (`loot_table`, `plugin`, `main`, ...). */
  name?: string
  /** Source locale of translations. */
  locale: string
  /** Target locales to complete. */
  locales: string[]
  translationTablePath?: string
  exportPath?: string
  outputDir?: string
  dryRun: boolean
  overwrite: boolean
  integration: 'jei' | 'emi'
  updateSource: 'modrinth' | 'github'
  datapackKind: 'loot-table' | 'advancement' | 'predicate' | 'dimension'
  maxFiles?: number
  /** config-drift: the config source to read; auto-discovered when omitted. */
  configPath?: string
  /** config-drift: the sample TOML or docs table to compare against. */
  samplePath?: string
  /** platform-wrapper: which loaders to write an implementation for. */
  loaders: string[]
  /** branch-tests / semantic-migrate: restrict to one class (simple or full name). */
  className?: string
  /** pack-optimize: rewrite textures in place instead of only planning. */
  apply: boolean
  /** build-matrix / ci-pipeline / cross-platform-precheck: the versions to cover. */
  targets: ForwardTarget[]
  /** ci-pipeline: which CI provider to write a pipeline for. */
  ci: 'github' | 'gitlab'
  /** semver: the version currently declared in the project. */
  version?: string
  /** semver: the version to diff against; defaults to the declared one. */
  baseVersion?: string
  /** split-modules: name of the module being planned. */
  moduleName?: string
  /** api-compat / semver: an older source tree to compare against. */
  compareWith?: string
  /** v3.0.0: deprecation notes, carried into the report so the caller learns the new spelling. */
  notes: string[]
  /** refactor-patch: the audit report JSON to turn into suggestions. */
  reportPath?: string
  /**
   * refactor-patch: `comment` (default) only annotates; `autofix` also emits
   * real -/+ hunks for rewrites decided by the source line itself.
   */
  patchMode: 'comment' | 'autofix'
  /** recipe-audit: a vanilla id snapshot (see `scripts/gen-vanilla-ids.mjs`). */
  vanillaIdsPath?: string
  /** How much of every report to return. */
  reportTier: ReportTier
  /**
   * v3.0.0: compile the project after a rewriting mode (refactor-patch,
   * semantic-migrate) and report parser diagnostics as BUILD_COMPILE_ERROR.
   */
  verifyBuild: boolean
}

export interface ParseForwardOptions {
  cwd: string
  enabled: boolean
  /** `enableEngineering`: gates the eight engineering modes. */
  engineering?: boolean
}

export function parseForwardArgs(raw: Record<string, unknown>, options: ParseForwardOptions): ForwardToolArgs {
  if (options.enabled !== true) {
    throw new DecompileError('E_FORWARD_DISABLED', 'the forward mod-development module is disabled', {
      hint: 'Set `enableForward: true` in the dsh-mc-decompiler plugin config and reload the plugin.',
    })
  }

  const mode = oneOf(raw, 'mode', FORWARD_MODES, undefined) as ForwardMode | undefined
  if (mode === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', `unsupported mode; expected one of: ${FORWARD_MODES.join(', ')}`, {
      hint: 'Pass `mode` exactly as listed; see the tool description for what each one generates.',
    })
  }

  const root = asString(raw.root) ?? options.cwd
  const target = oneOf(raw, 'target', FORWARD_TARGETS, 'neoforge 1.21.1') as ForwardTarget

  if (isEngineeringMode(mode) && options.engineering !== true) {
    throw new DecompileError('E_ENGINEERING_DISABLED', `${mode} belongs to the engineering module, which is disabled`, {
      hint: 'Set `enableEngineering: true` in the dsh-mc-decompiler plugin config and reload the plugin.',
    })
  }

  const targetsRaw = asStringArray(raw.targets)
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value !== '')
  for (const candidate of targetsRaw) {
    if (!(FORWARD_TARGETS as readonly string[]).includes(candidate)) {
      throw new DecompileError('E_BAD_ARGUMENT', `unsupported target in targets: ${candidate}`, {
        hint: `Use any of: ${FORWARD_TARGETS.join(', ')}.`,
      })
    }
  }
  const targets = targetsRaw.length > 0 ? (targetsRaw as ForwardTarget[]) : [target]
  const loader = oneOf(raw, 'loader', FORWARD_LOADERS, profileFor(target).loader) as ForwardLoader
  const loadersRaw = asStringArray(raw.loaders).map((value) => value.trim().toLowerCase()).filter((value) => value !== '')
  const loaders = loadersRaw.length > 0 ? loadersRaw : [loader, ...(['forge', 'neoforge', 'fabric'] as const).filter((candidate) => candidate !== loader)]
  for (const candidate of loaders) {
    if (candidate !== 'forge' && candidate !== 'neoforge' && candidate !== 'fabric') {
      throw new DecompileError('E_BAD_ARGUMENT', `unsupported loader in loaders: ${candidate}`, {
        hint: 'Use any of forge, neoforge, fabric.',
      })
    }
  }
  const integration = oneOf(raw, 'integration', ['jei', 'emi'] as const, 'jei') as 'jei' | 'emi'
  const updateSource = oneOf(raw, 'updateSource', ['modrinth', 'github'] as const, 'modrinth') as 'modrinth' | 'github'
  const datapackKind = oneOf(
    { datapackKind: raw.datapackKind ?? raw.kind },
    'datapackKind',
    ['loot-table', 'advancement', 'predicate', 'dimension'] as const,
    'loot-table',
  ) as ForwardToolArgs['datapackKind']

  // v3.0.0 contracts. `root` stays the path argument here, because in this
  // tool `target` already names a loader and Minecraft version.
  const compareTarget = resolveCompareTarget(raw, { aliases: ['compareWith', 'right', 'rightPath'] })
  // Generators default to not writing: this tool must not put Java into
  // someone else's source tree by accident, so an omitted  means no.
  const write = resolveWrite(raw, { defaultWhenOmitted: false })
  const notes = [
    ...(compareTarget === undefined ? [] : deprecationNotes(compareTarget, 'compareTarget')),
    ...deprecationNotes(write, 'write'),
  ]

  const locales = asStringArray(raw.locales).map((value) => value.trim().toLowerCase()).filter((value) => /^[a-z]{2,3}(?:_[a-z0-9]{2,8})?$/.test(value))

  return {
    mode,
    cwd: options.cwd,
    root,
    modId: asString(raw.modId),
    target,
    loader,
    namespace: asString(raw.namespace) ?? asString(raw.modId),
    name: asString(raw.name),
    locale: (asString(raw.locale) ?? 'en_us').toLowerCase(),
    locales,
    translationTablePath: asString(raw.translationTablePath),
    exportPath: asString(raw.exportPath),
    outputDir: asString(raw.outputDir),
    dryRun: !write.value,
    overwrite: asBoolean(raw.overwrite, false),
    integration,
    updateSource,
    datapackKind,
    maxFiles: asNumber(raw.maxFiles, 20_000, 1, 200_000) ?? 20_000,
    configPath: asString(raw.configPath),
    samplePath: asString(raw.samplePath),
    loaders,
    className: asString(raw.className),
    apply: asBoolean(raw.apply),
    targets,
    ci: oneOf(raw, 'ci', ['github', 'gitlab'] as const, 'github') as ForwardToolArgs['ci'],
    version: asString(raw.version),
    baseVersion: asString(raw.baseVersion),
    moduleName: asString(raw.moduleName),
    compareWith: compareTarget?.value,
    notes,
    reportPath: asString(raw.reportPath),
    patchMode: oneOf(raw, 'patchMode', ['comment', 'autofix'] as const, 'comment') as ForwardToolArgs['patchMode'],
    vanillaIdsPath: asString(raw.vanillaIdsPath),
    reportTier: asReportTier(raw.reportTier),
    verifyBuild: raw.verifyBuild === true,
  }
}

export const forwardParameters = {
  type: 'object',
  additionalProperties: false,
  required: ['mode'],
  properties: {
    mode: { type: 'string', enum: [...FORWARD_MODES], description: 'Which generator or check to run.' },
    root: { type: 'string', description: 'Mod project directory. Defaults to the session cwd.' },
    modId: { type: 'string', description: 'Mod id used in files, lang keys and resources. Defaults to gradle.properties / mods.toml.' },
    namespace: { type: 'string', description: 'Resource namespace for generated JSON. Defaults to modId.' },
    target: { type: 'string', enum: [...FORWARD_TARGETS], description: 'Generation target (loader + Minecraft version).' },
    loader: { type: 'string', enum: [...FORWARD_LOADERS], description: 'Loader override when target is not enough.' },
    name: { type: 'string', description: 'Entry name: generated class suffix, loot table / advancement / predicate id.' },
    locale: { type: 'string', description: 'Source locale for translations (default en_us).' },
    locales: { type: 'array', items: { type: 'string' }, description: 'Locales to complete, e.g. ["zh_cn","ja_jp"].' },
    translationTablePath: { type: 'string', description: 'translate: JSON table {locale: {key: value}} to merge in.' },
    exportPath: { type: 'string', description: 'translate: write the current table here instead of only reporting.' },
    outputDir: { type: 'string', description: 'Override the output directory for generated files.' },
    integration: { type: 'string', enum: ['jei', 'emi'], description: 'jei mode: which recipe-viewer API to target.' },
    updateSource: { type: 'string', enum: ['modrinth', 'github'], description: 'update-check mode: where releases live.' },
    datapackKind: { type: 'string', enum: ['loot-table', 'advancement', 'predicate', 'dimension'], description: 'datapack mode: which JSON to generate.' },
    write: { type: 'boolean', description: COMMON_DESCRIPTIONS.write },
    dryRun: { type: 'boolean', description: 'Report what would be written without writing (default true).' + DEPRECATED_ALIAS_DESCRIPTION + ' `write: true` is the v3.0.0 spelling.' },
    overwrite: { type: 'boolean', description: 'Allow replacing existing generated files.' },
    maxFiles: { type: 'number', description: 'Cap on scanned project files (default 20000).' },
    configPath: { type: 'string', description: 'config-drift: the config source file to read, relative to root. Auto-discovered from *config*.java when omitted.' },
    samplePath: { type: 'string', description: 'config-drift: the sample TOML or docs table to compare against, relative to root. Auto-discovered (config/*.toml, docs/config.md) when omitted.' },
    loaders: { type: 'array', items: { type: 'string', enum: ['forge', 'neoforge', 'fabric'] }, description: 'platform-wrapper: which loaders to generate an implementation and service file for. Defaults to the target loader plus the other two.' },
    className: { type: 'string', description: 'branch-tests / semantic-migrate: only touch files whose relative path contains this string.' },
    apply: { type: 'boolean', description: 'pack-optimize: write the re-deflated PNGs instead of only reporting the saving. Default false.' },
    targets: {
      type: 'array',
      items: { type: 'string', enum: [...FORWARD_TARGETS] },
      description: 'build-matrix / ci-pipeline / cross-platform-precheck: the loader × Minecraft versions to cover. Defaults to the single `target`.',
    },
    ci: { type: 'string', enum: ['github', 'gitlab'], description: 'ci-pipeline: which CI provider to write a pipeline for (default github).' },
    version: { type: 'string', description: 'semver: the version currently declared in gradle.properties / package.json. Auto-detected when omitted.' },
    baseVersion: { type: 'string', description: 'semver: the released version to base the recommendation on. Defaults to the declared version.' },
    moduleName: { type: 'string', description: 'split-modules: name of the module being planned, when the project does not already declare one.' },
    compareTarget: { type: 'string', description: COMMON_DESCRIPTIONS.compareTarget },
    compareWith: { type: 'string', description: 'api-compat / semver: an older source tree (or jar-free source checkout) to compare the current tree against.' },
    reportPath: { type: 'string', description: 'refactor-patch: the audit report JSON whose findings become refactor suggestions.' },
    patchMode: {
      type: 'string',
      enum: ['comment', 'autofix'],
      description:
        'refactor-patch: comment (default) only inserts TODO lines; autofix also emits real -/+ hunks for rewrites the source line decides by itself, and still falls back to TODO for the rest.',
    },
  vanillaIdsPath: {
    type: 'string',
    description:
      'recipe-audit: path to a vanilla id snapshot written by scripts/gen-vanilla-ids.mjs. Without it, minecraft: ids are reported as not checked rather than passed silently.',
  },
    reportTier: { type: 'string', enum: [...REPORT_TIERS], description: 'How much of the report to return: summary, detailed (default) or raw.' },
    verifyBuild: {
      type: 'boolean',
      description:
        'refactor-patch and semantic-migrate: compile the project after the rewrite and report parser diagnostics as BUILD_COMPILE_ERROR. Default false. Needs write: true to be meaningful, since an unwritten patch changes no file. Uses the local javac; a machine without a JDK reports the check as skipped, not as a failure.',
    },
  },
} as const
