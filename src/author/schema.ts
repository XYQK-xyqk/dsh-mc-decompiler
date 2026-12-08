/**
 * Authoring tool parameters: the JSON Schema handed to the harness plus the
 * validating parser. Every mode needs an explicit originality acknowledgement —
 * the gate is a required parameter, not a UI modal, because the harness has no
 * modal API.
 */

import path from 'node:path'

import { DecompileError } from '../core/errors.js'
import type { ComponentKind } from './snippets.js'
import { COMPONENT_KINDS } from './snippets.js'
import { resolveTarget, SUPPORTED_TARGETS, supportedTargetsText, type AuthorLoader, type ModTarget } from './targets.js'

export const AUTHOR_MODES = ['scaffold', 'snippet', 'check', 'docs'] as const
export type AuthorMode = (typeof AUTHOR_MODES)[number]

const LOADERS: readonly AuthorLoader[] = ['forge', 'neoforge', 'fabric']

export const authorParameters = {
  type: 'object',
  additionalProperties: false,
  required: ['iUnderstandOriginality', 'mode', 'loader', 'mcVersion'],
  properties: {
    iUnderstandOriginality: {
      type: 'boolean',
      description:
        'Required acknowledgement: the code you generate is your own original work. This tool writes new mod code; it does not copy code from someone else\'s jar.',
    },
    mode: { type: 'string', enum: [...AUTHOR_MODES], description: 'scaffold = whole project, snippet = one component, check = static review, docs = registry + development notes.' },
    loader: { type: 'string', enum: [...LOADERS], description: 'Target mod loader: forge, neoforge or fabric.' },
    mcVersion: { type: 'string', description: `Minecraft version. Supported: ${SUPPORTED_TARGETS.map((target) => target.label).join(', ')}.` },
    modId: { type: 'string', description: 'Mod id (lowercase letters, digits, underscores).' },
    modName: { type: 'string', description: 'Display name in mods.toml.' },
    packageName: { type: 'string', description: 'Java package, e.g. com.example.mymod.' },
    className: { type: 'string', description: 'Main class name. Defaults to the PascalCase mod id + "Mod".' },
    version: { type: 'string', description: 'Mod version. Default 0.1.0.' },
    group: { type: 'string', description: 'Maven group id. Defaults to packageName.' },
    license: { type: 'string', description: 'License name written into mods.toml. Default MIT.' },
    outputDir: { type: 'string', description: 'Absolute or cwd-relative destination. Defaults per mode under <cwd>/mods or <cwd>.' },
    overwrite: { type: 'boolean', description: 'Allow writing into an existing project directory.' },
    component: { type: 'string', enum: [...COMPONENT_KINDS], description: 'snippet mode: which component to generate.' },
    referenceDir: { type: 'string', description: 'Optional directory with existing .java files; indentation and header comment are copied from it.' },
    includeDocs: { type: 'boolean', description: 'scaffold mode: also write docs/DEVELOPMENT.md and docs/REGISTRY.md. Default true.' },
    verifyBuild: {
      type: 'boolean',
      description:
        'Compile the generated sources after writing them (scaffold and check) and report syntax errors as BUILD_COMPILE_ERROR. Default false. Uses the local javac; a machine without a JDK reports the check as skipped, not as a failure. The build is a syntax pass with no classpath, so unresolved Minecraft and loader symbols are counted, not reported.',
    },
  },
} as const

export interface AuthorToolArgs {
  iUnderstandOriginality: true
  mode: AuthorMode
  loader: AuthorLoader
  mcVersion: string
  target: ModTarget
  modId: string
  modName: string
  packageName: string
  className: string
  /** True when the user named the main class explicitly; snippets then reuse it. */
  classNameExplicit: boolean
  version: string
  group: string
  license: string
  outputDir: string
  overwrite: boolean
  component?: ComponentKind
  referenceDir?: string
  includeDocs: boolean
  /** Compile the generated sources with the local javac and report parser diagnostics. */
  verifyBuild: boolean
}

export interface ParseAuthorOptions {
  cwd: string
  enabled: boolean
  maxEntryMb?: number
}

const MOD_ID_PATTERN = /^[a-z][a-z0-9_]{1,63}$/
const PACKAGE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/

function expandPath(input: string, baseDir: string): string {
  const trimmed = input.trim()
  if (trimmed === '') return baseDir
  const expanded = trimmed === '~' ? (process.env.USERPROFILE ?? process.env.HOME ?? baseDir) : trimmed.startsWith('~/') || trimmed.startsWith('~\\') ? path.join(process.env.USERPROFILE ?? process.env.HOME ?? baseDir, trimmed.slice(2)) : trimmed
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(baseDir, expanded)
}

function pascalCase(value: string): string {
  return value
    .split(/[^a-zA-Z0-9]+/)
    .filter((part) => part !== '')
    .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
    .join('')
}

function badArgument(message: string, hint?: string): never {
  throw new DecompileError('E_BAD_ARGUMENT', message, hint === undefined ? undefined : { hint })
}

export function parseAuthorArgs(raw: unknown, options: ParseAuthorOptions): AuthorToolArgs {
  if (options.enabled !== true) {
    throw new DecompileError('E_AUTHORING_DISABLED', 'The authoring module is disabled in this profile.', {
      hint: 'Set config.enableAuthoring = true for the dsh-mc-decompiler bundle, then reload the plugin.',
    })
  }
  const input = (raw ?? {}) as Record<string, unknown>
  if (input.iUnderstandOriginality !== true) {
    throw new DecompileError(
      'E_ORIGINALITY_NOT_CONFIRMED',
      'Refusing to generate mod code without an originality acknowledgement.',
      {
        hint:
          'Pass iUnderstandOriginality: true to confirm that the code is your own original work. ' +
          'This module writes new code; it never copies code out of someone else\'s jar. Respect the licenses of any ' +
          'project you study, and do not redistribute other people\'s mods or code.',
      },
    )
  }

  const mode = String(input.mode ?? '') as AuthorMode
  if (!AUTHOR_MODES.includes(mode)) badArgument(`Unknown mode "${mode}".`, `Use one of: ${AUTHOR_MODES.join(', ')}.`)

  const loader = String(input.loader ?? '') as AuthorLoader
  if (!LOADERS.includes(loader)) badArgument(`Unknown loader "${loader}".`, 'Use forge, neoforge or fabric.')
  const mcVersion = String(input.mcVersion ?? '').trim()
  if (mcVersion === '') badArgument('mcVersion is required.', `Supported: ${supportedTargetsText()}`)
  const target = resolveTarget(loader, mcVersion)
  if (target === undefined) {
    throw new DecompileError('E_TARGET_UNSUPPORTED', `${loader} ${mcVersion} is not a supported target.`, {
      hint: `Supported combinations: ${supportedTargetsText()}. The version matrix is deliberately narrow: every entry is a combination whose API shape this module actually models.`,
    })
  }

  const modId = String(input.modId ?? '').trim()
  const packageName = String(input.packageName ?? '').trim()
  const needsProject = mode === 'scaffold' || mode === 'snippet'
  if (needsProject) {
    if (!MOD_ID_PATTERN.test(modId)) badArgument(`modId "${modId}" is not valid.`, 'Use lowercase letters, digits and underscores, starting with a letter (2-64 characters).')
    if (!PACKAGE_PATTERN.test(packageName)) badArgument(`packageName "${packageName}" is not a valid Java package.`, 'Example: com.example.mymod')
  }

  const componentRaw = input.component === undefined ? undefined : String(input.component)
  if (mode === 'snippet') {
    if (componentRaw === undefined || !COMPONENT_KINDS.includes(componentRaw as ComponentKind)) {
      badArgument(`component must be one of: ${COMPONENT_KINDS.join(', ')}.`)
    }
  }

  const classNameExplicit = String(input.className ?? '').trim() !== ''
  const className = classNameExplicit ? String(input.className).trim() : `${pascalCase(modId)}Mod`
  if (needsProject && !/^[A-Z][A-Za-z0-9_]*$/.test(className)) badArgument(`className "${className}" is not a valid Java class name.`, 'Example: MyMod')

  const outputDirRaw = input.outputDir === undefined ? '' : String(input.outputDir)
  const fallbackDir =
    mode === 'scaffold'
      ? path.join(options.cwd, 'mods', `${modId === '' ? 'mod' : modId}-${target.mcVersion}`)
      : mode === 'snippet'
        ? path.join(options.cwd, 'mods', `${modId === '' ? 'mod' : modId}-${target.mcVersion}`)
        : options.cwd
  const outputDir = outputDirRaw.trim() === '' ? fallbackDir : expandPath(outputDirRaw, options.cwd)

  const referenceRaw = input.referenceDir === undefined ? undefined : String(input.referenceDir)
  const referenceDir = referenceRaw === undefined || referenceRaw.trim() === '' ? undefined : expandPath(referenceRaw, options.cwd)

  return {
    iUnderstandOriginality: true,
    mode,
    loader,
    mcVersion,
    target,
    modId,
    modName: String(input.modName ?? '').trim() === '' ? (modId === '' ? 'Mod' : modId) : String(input.modName).trim(),
    packageName,
    className,
    classNameExplicit,
    version: String(input.version ?? '').trim() === '' ? '0.1.0' : String(input.version).trim(),
    group: String(input.group ?? '').trim() === '' ? packageName : String(input.group).trim(),
    license: String(input.license ?? '').trim() === '' ? 'MIT' : String(input.license).trim(),
    outputDir,
    overwrite: input.overwrite === true,
    ...(mode === 'snippet' ? { component: componentRaw as ComponentKind } : {}),
    ...(referenceDir === undefined ? {} : { referenceDir }),
    includeDocs: input.includeDocs !== false,
    verifyBuild: input.verifyBuild === true,
  }
}
