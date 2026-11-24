/**
 * Argument schema for the `mc_mod_toolkit` tool.
 *
 * Validation happens before any file work, so an unsupported target or a missing
 * gate produces one clear error instead of a half-written project.
 */

import { DecompileError } from '../core/errors.js'
import { expandPath } from '../tool/schema.js'
import { TOOLKIT_NOTICE } from '../copyright.js'
import { resolveTarget, supportedTargetsText, type ModTarget } from '../author/targets.js'
import type { RenameKind } from './rename.js'
import { TOOLKIT_MODES, type ToolkitMode } from './types.js'

export const TOOLKIT_TOOL_NAME = 'mc_mod_toolkit'

export interface ToolkitToolArgs {
  mode: ToolkitMode
  cwd: string
  root: string
  outputDir?: string
  dryRun: boolean
  overwrite: boolean
  maxFiles?: number
  /* migrate */
  fromLoader?: 'forge' | 'neoforge'
  fromMcVersion?: string
  target?: ModTarget
  /* splitmerge */
  action?: 'split' | 'merge'
  packages?: string[]
  sources?: string[]
  /* junittest */
  className?: string
  testKind?: 'unit' | 'game' | 'both'
  /* logs */
  logPath?: string
  /* assets / textures */
  includeRecipes: boolean
  includeTags: boolean
  reportUnused: boolean
  /* changelog */
  left?: string
  right?: string
  title?: string
  version?: string
  /* format / toml */
  organizeImports: boolean
  removeUnusedImports: boolean
  autocomplete: boolean
  /* gradledeps */
  gradleText?: string
  maxNodes?: number
  /* rename */
  renameKind?: RenameKind
  renameFrom?: string
  renameTo?: string
  /* langcheck */
  defaultLocale?: string
  /* arch */
  godClassLines?: number
}

export interface ParseToolkitOptions {
  cwd: string
  enabled: boolean
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function asNumber(value: unknown, fallback: number | undefined, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').map((entry) => entry.trim())
  if (typeof value === 'string') {
    return value
      .split(/[,\n]/)
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '')
  }
  return []
}

/** Expand `~` and resolve relative paths against the tool cwd. */
function resolvePath(value: string | undefined, cwd: string): string | undefined {
  if (value === undefined) return undefined
  return expandPath(value, cwd)
}

export function parseToolkitArgs(raw: Record<string, unknown>, options: ParseToolkitOptions): ToolkitToolArgs {
  if (options.enabled !== true) {
    throw new DecompileError('E_TOOLKIT_DISABLED', 'The mod toolkit is disabled in this profile.', {
      hint: 'Set `enableToolkit: true` in the plugin config (cordis.patch.yml) and reload the plugin.',
    })
  }
  if (raw.iUnderstandOriginality !== true) {
    throw new DecompileError('E_ORIGINALITY_NOT_CONFIRMED', TOOLKIT_NOTICE, {
      hint: 'Pass iUnderstandOriginality: true only for code you wrote or are licensed to modify.',
    })
  }

  const mode = asString(raw.mode) as ToolkitMode | undefined
  if (mode === undefined || !TOOLKIT_MODES.includes(mode)) {
    throw new DecompileError('E_BAD_ARGUMENT', `mode must be one of: ${TOOLKIT_MODES.join(', ')}`)
  }

  const cwd = options.cwd
  const rootRaw = asString(raw.root) ?? (mode === 'logs' || mode === 'gradledeps' ? cwd : undefined)
  if (rootRaw === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'root is required for this mode.', {
      hint: 'Pass the mod project directory, e.g. root: "D:/projects/mymod".',
    })
  }
  const root = expandPath(rootRaw, cwd)

  const args: ToolkitToolArgs = {
    mode,
    cwd,
    root,
    outputDir: resolvePath(asString(raw.outputDir), cwd),
    dryRun: asBoolean(raw.dryRun),
    overwrite: asBoolean(raw.overwrite),
    maxFiles: asNumber(raw.maxFiles, undefined, 1, 200_000),
    includeRecipes: asBoolean(raw.includeRecipes, true),
    includeTags: asBoolean(raw.includeTags, true),
    reportUnused: asBoolean(raw.reportUnused, true),
    organizeImports: asBoolean(raw.organizeImports, true),
    removeUnusedImports: asBoolean(raw.removeUnusedImports, true),
    autocomplete: asBoolean(raw.autocomplete),
    maxNodes: asNumber(raw.maxNodes, undefined, 1, 5000),
  }

  if (mode === 'migrate' || mode === 'junittest' || mode === 'assets') {
    const loader = asString(raw.loader) ?? asString(raw.toLoader)
    const mcVersion = asString(raw.mcVersion) ?? asString(raw.toMcVersion)
    if (loader !== 'forge' && loader !== 'neoforge') {
      throw new DecompileError('E_BAD_ARGUMENT', 'loader must be "forge" or "neoforge".')
    }
    if (mcVersion === undefined) {
      throw new DecompileError('E_BAD_ARGUMENT', 'mcVersion is required for this mode.')
    }
    const target = resolveTarget(loader, mcVersion)
    if (target === undefined) {
      throw new DecompileError('E_TARGET_UNSUPPORTED', `No template for ${loader} ${mcVersion}.`, {
        hint: `Supported targets: ${supportedTargetsText()}`,
      })
    }
    args.target = target
    if (mode === 'migrate') {
      const fromLoader = asString(raw.fromLoader)
      if (fromLoader !== 'forge' && fromLoader !== 'neoforge') {
        throw new DecompileError('E_BAD_ARGUMENT', 'fromLoader must be "forge" or "neoforge".')
      }
      args.fromLoader = fromLoader
      args.fromMcVersion = asString(raw.fromMcVersion) ?? mcVersion
    }
  }

  if (mode === 'splitmerge') {
    const action = asString(raw.action) ?? 'split'
    if (action !== 'split' && action !== 'merge') {
      throw new DecompileError('E_BAD_ARGUMENT', 'action must be "split" or "merge".')
    }
    args.action = action
    args.packages = asStringArray(raw.packages)
    args.sources = asStringArray(raw.sources).map((entry) => expandPath(entry, cwd))
    if (action === 'split' && (args.packages ?? []).length === 0) {
      throw new DecompileError('E_BAD_ARGUMENT', 'packages is required when action is "split".', {
        hint: 'Example: packages: ["com.example.mymod.machines"].',
      })
    }
    if (action === 'merge' && (args.sources ?? []).length === 0) {
      throw new DecompileError('E_BAD_ARGUMENT', 'sources is required when action is "merge".')
    }
  }

  if (mode === 'api' && raw.iOwnTheRights !== true) {
    throw new DecompileError(
      'E_OWNERSHIP_NOT_CONFIRMED',
      'Refusing to extract an API: mode "api" reads source code you must own or be licensed to analyse. ' +
        'Confirm ownership and pass iOwnTheRights: true; never publish extracted API docs from someone else\'s mod.',
      {
      hint: 'The API extractor reads decompiled sources. Pass iOwnTheRights: true only for mods you own or are licensed to analyse.',
    })
  }

  if (mode === 'logs') {
    const logPath = resolvePath(asString(raw.logPath), cwd)
    if (logPath === undefined) {
      throw new DecompileError('E_BAD_ARGUMENT', 'logPath is required for mode "logs".', {
        hint: 'Point it at latest.log, e.g. "%APPDATA%/.minecraft/logs/latest.log".',
      })
    }
    args.logPath = logPath
  }

  if (mode === 'changelog') {
    const left = resolvePath(asString(raw.left) ?? asString(raw.leftPath), cwd)
    const right = resolvePath(asString(raw.right) ?? asString(raw.compareWith) ?? asString(raw.rightPath), cwd)
    if (left === undefined || right === undefined) {
      throw new DecompileError('E_BAD_ARGUMENT', 'left and right are required for mode "changelog".', {
        hint: 'Both should be source directories (or use compareWith for the right side).',
      })
    }
    args.left = left
    args.right = right
    args.title = asString(raw.title)
    args.version = asString(raw.version)
  }

  if (mode === 'gradledeps') {
    const text = typeof raw.gradleText === 'string' ? raw.gradleText : undefined
    if (text === undefined || text.trim() === '') {
      throw new DecompileError('E_BAD_ARGUMENT', 'gradleText is required for mode "gradledeps".', {
        hint: 'Paste the output of `./gradlew dependencies` (text form); the plugin does not run Gradle itself.',
      })
    }
    args.gradleText = text
  }

  if (mode === 'junittest') {
    args.className = asString(raw.className)
    const kind = asString(raw.testKind) ?? 'both'
    if (kind !== 'unit' && kind !== 'game' && kind !== 'both') {
      throw new DecompileError('E_BAD_ARGUMENT', 'testKind must be "unit", "game" or "both".')
    }
    args.testKind = kind
  }

  if (mode === 'rename') {
    const kind = asString(raw.renameKind)
    if (kind !== 'class' && kind !== 'package' && kind !== 'registryId' && kind !== 'langKey') {
      throw new DecompileError('E_BAD_ARGUMENT', 'renameKind must be "class", "package", "registryId" or "langKey".', {
        hint: 'Example: { mode: "rename", renameKind: "class", renameFrom: "CopperOre", renameTo: "TinOre" }.',
      })
    }
    const from = asString(raw.renameFrom)
    const to = asString(raw.renameTo)
    if (from === undefined || to === undefined) {
      throw new DecompileError('E_BAD_ARGUMENT', 'renameFrom and renameTo are required for mode "rename".')
    }
    args.renameKind = kind
    args.renameFrom = from
    args.renameTo = to
    // A rename is destructive and easy to get wrong, so an omitted dryRun means
    // "show me the plan"; the caller has to opt in explicitly to writing.
    if (raw.dryRun === undefined) args.dryRun = true
  }

  if (mode === 'langcheck') {
    args.defaultLocale = asString(raw.defaultLocale) ?? 'en_us'
  }

  if (mode === 'arch') {
    args.godClassLines = asNumber(raw.godClassLines, 600, 0, 100_000)
  }

  return args
}

/** JSON Schema shown to the model; kept flat on purpose. */
export const toolkitParameters = {
  type: 'object',
  additionalProperties: false,
  required: ['iUnderstandOriginality', 'mode', 'root'],
  properties: {
    iUnderstandOriginality: {
      type: 'boolean',
      description: 'Required. Confirms the code you generate or modify is your own original work.',
    },
    iOwnTheRights: {
      type: 'boolean',
      description: 'Required for mode "api": confirms you own or are licensed to analyse the mod sources being read.',
    },
    mode: {
      type: 'string',
      enum: [...TOOLKIT_MODES],
      description: 'Which toolkit module to run.',
    },
    root: {
      type: 'string',
      description: 'Mod project directory (contains src/main/java). Relative paths resolve from the session cwd.',
    },
    outputDir: { type: 'string', description: 'Where generated files go. Defaults to the project directory.' },
    dryRun: { type: 'boolean', description: 'Report what would change without writing anything.' },
    overwrite: { type: 'boolean', description: 'Allow overwriting existing generated files.' },
    maxFiles: { type: 'integer', minimum: 1, maximum: 200000, description: 'Cap on files scanned.' },
    fromLoader: { type: 'string', enum: ['forge', 'neoforge'], description: 'migrate: source loader.' },
    fromMcVersion: { type: 'string', description: 'migrate: source Minecraft version.' },
    loader: { type: 'string', enum: ['forge', 'neoforge'], description: 'migrate/junittest: target loader.' },
    mcVersion: { type: 'string', description: 'migrate/junittest: target Minecraft version.' },
    action: { type: 'string', enum: ['split', 'merge'], description: 'splitmerge: which direction.' },
    packages: { type: 'array', items: { type: 'string' }, description: 'splitmerge: packages to move into the new project.' },
    sources: { type: 'array', items: { type: 'string' }, description: 'splitmerge: project directories to merge in.' },
    className: { type: 'string', description: 'junittest: generate tests for this class only.' },
    testKind: { type: 'string', enum: ['unit', 'game', 'both'], description: 'junittest: which templates to emit.' },
    logPath: { type: 'string', description: 'logs: path to latest.log or a crash report.' },
    includeRecipes: { type: 'boolean', description: 'assets: also emit placeholder recipes.' },
    includeTags: { type: 'boolean', description: 'assets: also emit block/item tags.' },
    reportUnused: { type: 'boolean', description: 'textures: also list unreferenced textures.' },
    left: { type: 'string', description: 'changelog: older source directory.' },
    right: { type: 'string', description: 'changelog: newer source directory.' },
    compareWith: { type: 'string', description: 'changelog: alias for right.' },
    title: { type: 'string', description: 'changelog: document title.' },
    version: { type: 'string', description: 'changelog: version heading.' },
    organizeImports: { type: 'boolean', description: 'format: sort and dedupe imports.' },
    removeUnusedImports: { type: 'boolean', description: 'format: drop imports whose simple name is unused.' },
    autocomplete: { type: 'boolean', description: 'toml: append commented suggestions for missing keys.' },
    gradleText: { type: 'string', description: 'gradledeps: raw `./gradlew dependencies` output.' },
    maxNodes: { type: 'integer', minimum: 1, maximum: 5000, description: 'gradledeps: node cap.' },
    renameKind: {
      type: 'string',
      enum: ['class', 'package', 'registryId', 'langKey'],
      description: 'rename: what kind of name changes (class, package, registry id, or one translation key).',
    },
    renameFrom: { type: 'string', description: 'rename: the current name.' },
    renameTo: { type: 'string', description: 'rename: the new name.' },
    defaultLocale: { type: 'string', description: 'langcheck: locale everything else is compared against (default en_us).' },
    godClassLines: { type: 'integer', minimum: 0, maximum: 100000, description: 'arch: report classes above this many lines (default 600, 0 disables).' },
  },
} as const
