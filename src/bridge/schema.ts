/**
 * Argument parsing for `mc_mod_bridge` (sixth tool).
 */

import { DecompileError } from '../core/errors.js'
import {
  asBoolean,
  asNumber,
  asString,
  COMMON_DESCRIPTIONS,
  DEPRECATED_ALIAS_DESCRIPTION,
  deprecationNotes,
  resolveCompareTarget,
  resolveTarget,
  resolveWrite,
} from '../common/coerce.js'
import { BRIDGE_MODES, type BridgeMode } from './types.js'

export const BRIDGE_TOOL_NAME = 'mc_mod_bridge'

export const MAPPING_SOURCES = ['file', 'mojang', 'srg', 'intermediary', 'yarn'] as const

export type BridgeMappingSource = (typeof MAPPING_SOURCES)[number]

export interface BridgeToolArgs {
  mode: BridgeMode
  cwd: string
  /** Project root (search / guard). */
  root: string
  /** Decompiled source tree (cleanup) or library tree (search). */
  sourceDir?: string
  /** Second tree for search: the working project sources. */
  libraryDir?: string
  outputDir?: string
  query?: string
  /** Mappings for cleanup: a local file or a published source + mcVersion. */
  mappingsSource?: BridgeMappingSource
  mappingsPath?: string
  mcVersion?: string
  rewriteContent: boolean
  rulesPath?: string
  writeRules: boolean
  regex: boolean
  caseSensitive: boolean
  dryRun: boolean
  overwrite: boolean
  maxFiles: number
  /** extract-logic: explicit confirmation that deriving from this tree is permitted. */
  iOwnTheRights: boolean
  /** v3.0.0: deprecation notes for arguments spelled the old way. */
  notes: string[]
}

export interface ParseBridgeOptions {
  cwd: string
  enabled: boolean
}

export function parseBridgeArgs(raw: Record<string, unknown>, options: ParseBridgeOptions): BridgeToolArgs {
  if (options.enabled !== true) {
    throw new DecompileError('E_BRIDGE_DISABLED', 'the bridge module is disabled', {
      hint: 'Set `enableBridge: true` in the dsh-mc-decompiler plugin config and reload the plugin.',
    })
  }
  const mode = asString(raw.mode) as BridgeMode | undefined
  if (mode === undefined || !BRIDGE_MODES.includes(mode)) {
    throw new DecompileError('E_BAD_ARGUMENT', `unsupported mode; expected one of: ${BRIDGE_MODES.join(', ')}`, {
      hint: 'Pass `mode` exactly as listed.',
    })
  }

  const target = resolveTarget(raw, { aliases: ['root'], label: 'the project directory' })
  const compareTarget = resolveCompareTarget(raw, { aliases: ['libraryDir'] })
  const writeResolved = resolveWrite(raw, { defaultWhenOmitted: true })
  const notes = [
    ...(target === undefined ? [] : deprecationNotes(target, 'target')),
    ...(compareTarget === undefined ? [] : deprecationNotes(compareTarget, 'compareTarget')),
    ...deprecationNotes(writeResolved, 'write'),
  ]

  const args: BridgeToolArgs = {
    mode,
    notes,
    cwd: options.cwd,
    root: target?.value ?? options.cwd,
    sourceDir: asString(raw.sourceDir),
    libraryDir: compareTarget?.value,
    outputDir: asString(raw.outputDir),
    query: asString(raw.query),
    mappingsSource: asString(raw.mappingsSource) as BridgeMappingSource | undefined,
    mappingsPath: asString(raw.mappingsPath),
    mcVersion: asString(raw.mcVersion),
    rewriteContent: asBoolean(raw.rewriteContent, true),
    rulesPath: asString(raw.rulesPath),
    writeRules: asBoolean(raw.writeRules, true),
    regex: asBoolean(raw.regex, false),
    caseSensitive: asBoolean(raw.caseSensitive, false),
    dryRun: !writeResolved.value,
    overwrite: asBoolean(raw.overwrite, false),
    maxFiles: asNumber(raw.maxFiles, 20_000, 1, 200_000) ?? 20_000,
    iOwnTheRights: raw.iOwnTheRights === true,
  }

  if (args.mode === 'cleanup' && args.sourceDir === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'cleanup needs `sourceDir` (the decompiled tree)', {
      hint: 'Point sourceDir at the output directory of a previous decompile run.',
    })
  }
  if (args.mode === 'version-diff' && args.sourceDir === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'version-diff needs `sourceDir` (the older decompiled tree)', {
      hint: 'Decompile the old version first, then pass that output directory as sourceDir and the new one as libraryDir.',
    })
  }
  if (args.mode === 'extract-logic' && args.sourceDir === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'extract-logic needs `sourceDir` (the decompiled tree)', {
      hint: 'Run cleanup first and pass its output directory here; a raw jar is not a source tree.',
    })
  }
  if (args.mode === 'semantic-diff' && args.sourceDir === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'semantic-diff needs `sourceDir` (the older tree)', {
      hint: 'Pass the previous version as sourceDir and the current one as libraryDir (or root).',
    })
  }
  if (args.mode === 'search' && (args.query ?? '').trim() === '') {
    throw new DecompileError('E_BAD_ARGUMENT', 'search needs `query`', {
      hint: 'Pass a class name, method name or registry id, e.g. "AttackGoal" or "minecraft:diamond_sword".',
    })
  }
  if (args.mappingsSource !== undefined && args.mappingsSource !== 'file' && args.mcVersion === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', `mappingsSource="${args.mappingsSource}" needs mcVersion`, {
      hint: 'Pass mcVersion (e.g. "1.20.1") so the right mapping table can be resolved.',
    })
  }

  return args
}

export const bridgeParameters = {
  type: 'object',
  additionalProperties: false,
  required: ['mode'],
  properties: {
    mode: { type: 'string', enum: [...BRIDGE_MODES], description: 'Which bridge operation to run.' },
    target: { type: 'string', description: COMMON_DESCRIPTIONS.target },
    compareTarget: { type: 'string', description: COMMON_DESCRIPTIONS.compareTarget },
    write: { type: 'boolean', description: 'Write the result to disk (cleanup, extract-logic). Read-only modes ignore it. Deprecated spellings: apply (same meaning), dryRun (inverted).' },
    root: { type: 'string', description: `Mod project directory (search second tree / guard target). Defaults to the session cwd. ${DEPRECATED_ALIAS_DESCRIPTION}` },
    sourceDir: { type: 'string', description: 'cleanup: decompiled source tree to clean. search / version-diff / semantic-diff: the library side (version-diff and semantic-diff: the OLDER tree). extract-logic: the decompiled tree to lift classes out of.' },
    libraryDir: { type: 'string', description: `search: the working project tree to compare against sourceDir. version-diff: the NEWER tree (defaults to root/target). ${DEPRECATED_ALIAS_DESCRIPTION}` },
    outputDir: { type: 'string', description: 'cleanup: where the cleaned template is written. Defaults to <sourceDir>-template.' },
    query: { type: 'string', description: 'search: text or regex to look for in both trees.' },
    mappingsSource: { type: 'string', enum: [...MAPPING_SOURCES], description: 'cleanup: mapping table to rename obfuscated identifiers with.' },
    mappingsPath: { type: 'string', description: 'cleanup: local mapping file when mappingsSource="file".' },
    mcVersion: { type: 'string', description: 'cleanup: Minecraft version for a published mapping table.' },
    rewriteContent: { type: 'boolean', description: 'cleanup: rewrite identifiers inside files, not just file names (default true).' },
    rulesPath: { type: 'string', description: 'guard: audit rule library JSON to derive source rules from.' },
    writeRules: { type: 'boolean', description: 'guard: write the derived ruleset next to the project (default true).' },
    regex: { type: 'boolean', description: 'search: treat query as a regular expression.' },
    caseSensitive: { type: 'boolean', description: 'search: case-sensitive matching (default false).' },
    dryRun: { type: 'boolean', description: `Report what would change without writing; same as write: false. ${DEPRECATED_ALIAS_DESCRIPTION}` },
    overwrite: { type: 'boolean', description: 'Allow writing into an existing output directory.' },
    maxFiles: { type: 'number', description: 'Cap on scanned files (default 20000).' },
    iOwnTheRights: { type: 'boolean', description: 'extract-logic only: confirms you wrote the mod or hold a licence that permits deriving from it. Required for that mode; the output carries a copyright banner.' },
  },
} as const
