/**
 * Tool argument contract.
 *
 * One JSON Schema (handed to the model so it knows exactly what it may pass)
 * and one strict runtime parser (so a bad call fails with a precise message
 * instead of a stack trace halfway through a decompile).
 */

import { homedir } from 'node:os'
import path from 'node:path'

import { deprecationNotes, resolveCompareTarget, resolveTarget } from '../common/coerce.js'
import { DecompileError } from '../core/errors.js'
import { OWNERSHIP_DENIED_MESSAGE } from '../copyright.js'

export type ToolMode =
  | 'decompile'
  | 'inspect'
  | 'search'
  | 'structure'
  | 'preflight'
  | 'resources'
  | 'diff'
  | 'preview'
  | 'batch'
  | 'batch-status'
  | 'batch-control'
  | 'dependencies'
  | 'uml'
  | 'metadata'
  | 'package'
  | 'history'
  | 'mixin'
  | 'bytecode'
  | 'strings'
  | 'risks'
  | 'signature'
  | 'graph'
  | 'changelog'
  | 'gradle'

export const TOOL_MODES: readonly ToolMode[] = [
  'decompile',
  'inspect',
  'search',
  'structure',
  'preflight',
  'resources',
  'diff',
  'preview',
  'batch',
  'batch-status',
  'batch-control',
  'dependencies',
  'uml',
  'metadata',
  'package',
  'history',
  'mixin',
  'bytecode',
  'strings',
  'risks',
  'signature',
  'graph',
  'changelog',
  'gradle',
]

export type ToolOutputFormat = 'directory' | 'jar'
export type MappingSourceArg = 'mojang' | 'srg' | 'intermediary' | 'yarn' | 'file'
export type DecompilerArg = 'auto' | 'vineflower' | 'fernflower' | 'cfr' | 'procyon'
export type BatchAction = 'pause' | 'resume' | 'cancel' | 'status' | 'recover'
export type ResourceKindArg = 'json' | 'lang' | 'model' | 'texture' | 'shader' | 'sound' | 'structure' | 'text' | 'other'

export interface DecompileToolArgs {
  /**
   * Absolute path of the mod jar to study. Empty only for batch modes, where
   * `jobs` carries the queue and the jar is not inspected up front.
   */
  jarPath: string
  /** Explicit ownership confirmation; required by the copyright gate. */
  iOwnTheRights: true
  /** v3.0.0: deprecation notes, carried into the report so the caller learns the new spelling. */
  notes: string[]
  mode: ToolMode
  outputFormat: ToolOutputFormat
  /** Output directory (decompile) or archive path (`outputFormat: "jar"`). */
  outputDir?: string
  only?: string[]
  extraLibs?: string[]
  threads?: number
  timeoutMs?: number
  maxHeapMb?: number
  includeResources?: boolean
  /** Also unpack META-INF/jars payloads (Jar-in-Jar) and analyse each one. */
  includeNestedJars?: boolean
  /** Glob filter for those payloads; comma-separated patterns are allowed. */
  nestedJarFilter?: string
  overwrite?: boolean
  javaPath?: string
  vineflowerPath?: string
  /** Minecraft version used to download mappings. */
  mcVersion?: string
  mappingsSource?: MappingSourceArg | 'auto'
  mappingsPath?: string
  /** Rename decompiled files using the mapping table. Default true when mappings are loaded. */
  rename?: boolean
  /** Also rewrite qualified names inside the sources. Default false. */
  renameContent?: boolean
  /** Rewrite SRG names inside mixin annotation strings. Default `auto`. */
  rewriteMixinStrings?: 'auto' | 'always' | 'never'
  /** mode="search": text or pattern to find in the decompiled tree. */
  query?: string
  regex?: boolean
  caseSensitive?: boolean
  pathFilter?: string
  /** mode="structure": class-name filter (dot form, case-insensitive substring). */
  className?: string
  limit?: number
  /** Decompiler backend for mode="decompile" (default `auto`). */
  decompiler?: DecompilerArg
  /** Explicit jar path for the selected backend. */
  decompilerPath?: string
  /** mode="diff": the other decompiled tree to compare against. */
  compareWith?: string
  diffMaxFiles?: number
  diffContext?: number
  /** mode="resources": which resource kinds to extract. */
  resourceTypes?: ResourceKindArg[]
  /** mode="resources": list matches without writing files. */
  listOnly?: boolean
  /** mode="batch": jars to queue. */
  jobs?: string[]
  batchId?: string
  batchAction?: BatchAction
  batchConcurrency?: number
  /** Reuse (and fill) the task cache. Default true. */
  useCache?: boolean
  /** Ignore an existing cache entry and decompile again. */
  force?: boolean
  /** mode="preview": source directory (default: outputDir). */
  previewPath?: string
  previewMaxFiles?: number
  /** mode="uml": which renderings to write. */
  umlFormat?: 'plantuml' | 'markdown' | 'both'
  /** mode="package": destination zip (default <root>/packages/<jarBase>.zip). */
  packagePath?: string
  /** Remove information-free files from a fresh decompile output. */
  slim?: boolean
  /** mode="history": how many records to show (default 20). */
  historyLimit?: number
  /** Glob-ish blacklist for classes/resources (com/example/**, *.accesswidener). */
  exclude?: string[]
  /** mode="graph": which renderings to write (default both). */
  graphFormat?: 'mermaid' | 'markdown' | 'both'
  /** mode="strings": minimum length of a collected literal (default 4). */
  minLength?: number
  /** Write a Gradle project next to a decompile output (default true when configured). */
  gradle?: boolean
}

export const parameters: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    iOwnTheRights: {
      type: 'boolean',
      description:
        'REQUIRED. Must be true. Confirms you are the author, or hold a licence that permits reverse engineering, of this jar. The call is refused otherwise.',
    },
    target: {
      type: 'string',
      description:
        'Path to the Minecraft Java Edition mod jar (Fabric / Quilt / Forge / NeoForge). Relative paths resolve against the session working directory. Required for every mode except batch / batch-status / batch-control.\n\nv3.0.0 spelling: `target`. The old `jarPath` still works and is reported back in notes.',
    },
    jarPath: {
      type: 'string',
      description: 'Path to the mod jar. Deprecated in v3.0.0 — use `target`.',
    },
    mode: {
      type: 'string',
      enum: [...TOOL_MODES],
      default: 'decompile',
      description:
        'Operation. decompile = inspect + run the decompiler and write .java files. dependencies = declared Fabric/Quilt/Forge prerequisites. uml = class hierarchy as PlantUML + Markdown. metadata = readable view of fabric.mod.json / mods.toml / mcmod.info. package = one zip with sources/ resources/ meta/. history = previous runs of this tool. inspect = metadata/loader/mixin/environment only, nothing written. preflight = read-only risk scan (obfuscation, integrity, Java version, MC version) before spending time on a decompile. search = grep an already-decompiled tree. structure = class/method outline straight from the jar. resources = extract assets (json/lang/models/textures/shaders/sounds). diff = compare two decompiled trees. preview = build a highlighted HTML page. batch = queue several jars in the background; batch-status / batch-control observe and steer it.',
    },
    query: {
      type: 'string',
      description: 'mode="search" only: text (or regex with regex=true) to find in the decompiled sources.',
    },
    regex: {
      type: 'boolean',
      description: 'mode="search" only: treat query as a JavaScript regular expression. Default false (literal match).',
    },
    caseSensitive: {
      type: 'boolean',
      description: 'mode="search" only: case-sensitive match. Default false.',
    },
    pathFilter: {
      type: 'string',
      description: 'mode="search" only: only search files whose relative path contains this fragment (e.g. "mixin/").',
    },
    className: {
      type: 'string',
      description: 'mode="structure" only: class filter, dot form and case-insensitive substring (e.g. "examplemod.client"). Omit for the first classes in the jar.',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 200,
      description: 'mode="structure" only: how many matching classes to outline. Default 25.',
    },
    mcVersion: {
      type: 'string',
      description: 'Minecraft version used to download deobfuscation mappings, e.g. "1.20.1". Required when mappingsSource is not "file".',
    },
    mappingsSource: {
      type: 'string',
      enum: ['auto', 'mojang', 'srg', 'intermediary', 'yarn', 'file'],
      description:
        'Mapping set for deobfuscation. auto picks srg for Forge/NeoForge, yarn for Fabric/Quilt, mojang otherwise. "file" needs mappingsPath. Omit to skip deobfuscation entirely.',
    },
    mappingsPath: {
      type: 'string',
      description: 'Local mapping file for mappingsSource="file": ProGuard .txt, .tsrg, .tiny, or a zip/jar containing one.',
    },
    rename: {
      type: 'boolean',
      description: 'Rename decompiled .java files/folders using the mapping table. Default true when a mapping table is loaded; ignored otherwise.',
    },
    renameContent: {
      type: 'boolean',
      description: 'Also rewrite qualified obfuscated class names inside the sources. Default false (file renames only).',
    },
    rewriteMixinStrings: {
      type: 'string',
      enum: ['auto', 'always', 'never'],
      default: 'auto',
      description:
        'Rewrite SRG member names inside mixin annotation strings (`@Inject(method = {"m_1_"})`). auto = rewrite, except when the annotation sets remap = false (Mixin then resolves the literal verbatim); always = rewrite regardless; never = leave every string alone. Requires renameContent=true.',
    },
    outputDir: {
      type: 'string',
      description:
        'Decompile output. Directory (default ./decompiled/<jar-name>/) or, with outputFormat="jar", a path ending in .jar. Must be empty unless overwrite=true.',
    },
    outputFormat: {
      type: 'string',
      enum: ['directory', 'jar'],
      default: 'directory',
      description: 'Write sources into a directory tree (`--folder`) or back into a .jar (`--file`).',
    },
    only: {
      type: 'array',
      items: { type: 'string' },
      description: 'Class-name filters passed as repeated --only=<pattern>, e.g. ["com/example/mymod/client"]. Leave unset to decompile everything.',
    },
    extraLibs: {
      type: 'array',
      items: { type: 'string' },
      description: 'Extra classpath jars/directories for resolving referenced classes (Minecraft jar, loader jar, dependency mods), passed as -e=<path>.',
    },
    threads: {
      type: 'integer',
      minimum: 1,
      maximum: 32,
      description: 'Vineflower --thread-count (default from plugin config, 4).',
    },
    timeoutMs: {
      type: 'integer',
      minimum: 5_000,
      maximum: 3_600_000,
      description: 'Hard timeout for the Vineflower process (default from plugin config, 5 minutes).',
    },
    maxHeapMb: {
      type: 'integer',
      minimum: 0,
      maximum: 65_536,
      description: 'JVM -Xmx in MB for the decompiler (0 = JVM default). Raise it for large jars.',
    },
    includeResources: {
      type: 'boolean',
      description: 'Also copy non-class files (assets, lang, models) into the output. Default false.',
    },
    includeNestedJars: {
      type: 'boolean',
      description:
        'Also unpack Jar-in-Jar payloads (META-INF/jars or META-INF/jarjar) and run the same mode on each one. Default false.',
    },
    nestedJarFilter: {
      type: 'string',
      description:
        'Glob filter for those payloads, matched against the entry name and the file name (for example "*.jar" or "api-*"). Comma-separated patterns are allowed.',
    },
    overwrite: {
      type: 'boolean',
      description: 'Allow writing into a non-empty output directory. Default false.',
    },
    javaPath: {
      type: 'string',
      description: 'Java 17+ executable to use for this call. Overrides plugin config, JAVA_HOME and PATH.',
    },
    vineflowerPath: {
      type: 'string',
      description: 'vineflower.jar to use for this call. Overrides plugin config, DSH_VINEFLOWER_JAR and the vendored jar.',
    },
    decompiler: {
      type: 'string',
      enum: ['auto', 'vineflower', 'fernflower', 'cfr', 'procyon'],
      default: 'auto',
      description:
        'Decompiler backend. auto prefers Vineflower, then Fernflower, CFR and Procyon (whichever jar is installed under vendor/). An explicit choice fails if that jar is missing instead of silently switching.',
    },
    decompilerPath: {
      type: 'string',
      description: 'Jar for the explicitly requested backend, overriding config and vendor/. Ignored when decompiler="auto".',
    },
    compareTarget: {
      type: 'string',
      description:
        'mode="diff": the other decompiled source directory (the left side is outputDir). Both trees are compared file by file.\n\nv3.0.0 spelling: `compareTarget`. The old `compareWith` still works and is reported back in notes.',
    },
    compareWith: {
      type: 'string',
      description: 'mode="diff": the other tree. Deprecated in v3.0.0 — use `compareTarget`.',
    },
    diffMaxFiles: {
      type: 'integer',
      minimum: 1,
      maximum: 5000,
      description: 'mode="diff": stop after this many .java files per side. Default 1200.',
    },
    diffContext: {
      type: 'integer',
      minimum: 0,
      maximum: 10,
      description: 'mode="diff": unchanged lines kept around each change when counting hunks. Default 3.',
    },
    resourceTypes: {
      type: 'array',
      items: { type: 'string', enum: ['json', 'lang', 'model', 'texture', 'shader', 'sound', 'structure', 'text', 'other'] },
      description: 'mode="resources": which kinds to extract. Default all of them.',
    },
    listOnly: {
      type: 'boolean',
      description: 'mode="resources": list matching entries without writing anything. Default false.',
    },
    jobs: {
      type: 'array',
      items: { type: 'string' },
      description: 'mode="batch": jar paths to queue. Each job writes to <outputRoot>/<jar-name>/ and runs in the background.',
    },
    batchId: {
      type: 'string',
      description: 'mode="batch-status"/"batch-control": the batch id (or the statePath returned by mode="batch").',
    },
    batchAction: {
      type: 'string',
      enum: ['pause', 'resume', 'cancel', 'status', 'recover'],
      description:
        'mode="batch-control": pause the queue, resume it, cancel it, recover an interrupted batch (failed/cancelled jobs back to pending, pause and cancel cleared), or just report status. Default status.',
    },
    batchConcurrency: {
      type: 'integer',
      minimum: 1,
      maximum: 4,
      description: 'mode="batch": how many jobs may decompile at once. Default from plugin config (1).',
    },
    useCache: {
      type: 'boolean',
      description: 'Reuse a previous decompile of the same jar + options from the task cache. Default true.',
    },
    force: {
      type: 'boolean',
      description: 'Ignore an existing cache entry (and refresh downloaded mappings) for this call.',
    },
    previewPath: {
      type: 'string',
      description: 'mode="preview": directory with .java sources. Defaults to outputDir.',
    },
    previewMaxFiles: {
      type: 'integer',
      minimum: 1,
      maximum: 200,
      description: 'mode="preview": how many .java files to embed in the HTML page. Default 40.',
    },
    umlFormat: {
      type: 'string',
      enum: ['plantuml', 'markdown', 'both'],
      description: 'mode="uml": write a PlantUML diagram, a Markdown outline, or both. Default both.',
    },
    packagePath: {
      type: 'string',
      description: 'mode="package": destination zip. Default <outputRoot>/packages/<jar-name>.zip.',
    },
    slim: {
      type: 'boolean',
      description: 'After a decompile, remove information-free files (package-info, module-info, empties, duplicates) and report what was dropped.',
    },
    historyLimit: {
      type: 'integer',
      minimum: 1,
      maximum: 200,
      description: 'mode="history": how many recorded runs to show. Default 20.',
    },
    exclude: {
      type: 'array',
      items: { type: 'string' },
      description: 'Glob-ish blacklist applied to classes and resources, e.g. ["com/example/**", "*.accesswidener"]. Excluded entries are reported but never decompiled or exported.',
    },
    graphFormat: {
      type: 'string',
      enum: ['mermaid', 'markdown', 'both'],
      description: 'mode="graph": write a Mermaid diagram, a Markdown outline, or both. Default both.',
    },
    minLength: {
      type: 'integer',
      minimum: 1,
      maximum: 200,
      description: 'mode="strings": minimum length of a collected string literal. Default 4.',
    },
    gradle: {
      type: 'boolean',
      description: 'After a directory decompile, write a small Gradle project (settings.gradle, build.gradle, README) so the sources open in an IDE. Default: the generateGradleProject config value.',
    },
  },
  required: ['iOwnTheRights'],
}

/* -------------------------------------------------------------------------- */
/* parsing                                                                    */
/* -------------------------------------------------------------------------- */

function readString(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new DecompileError('E_BAD_ARGUMENT', `Argument "${key}" must be a string.`, {
      detail: { received: typeof value },
    })
  }
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function readBoolean(raw: Record<string, unknown>, key: string): boolean | undefined {
  const value = raw[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') {
    throw new DecompileError('E_BAD_ARGUMENT', `Argument "${key}" must be a boolean.`, {
      detail: { received: typeof value },
    })
  }
  return value
}

const MIXIN_STRING_MODES = ['auto', 'always', 'never'] as const

function parseMixinStringMode(value: unknown): 'auto' | 'always' | 'never' | undefined {
  if (value === undefined || value === null) return undefined
  if (value === 'auto' || value === 'always' || value === 'never') return value
  throw new DecompileError('E_BAD_ARGUMENT', `Argument "rewriteMixinStrings" must be one of: ${MIXIN_STRING_MODES.join(', ')}.`, {
    detail: { received: value },
  })
}

function readInteger(raw: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const value = raw[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new DecompileError('E_BAD_ARGUMENT', `Argument "${key}" must be an integer.`, {
      detail: { received: value },
    })
  }
  if (value < min || value > max) {
    throw new DecompileError('E_BAD_ARGUMENT', `Argument "${key}" must be between ${min} and ${max} (got ${value}).`)
  }
  return value
}

function readStringArray(raw: Record<string, unknown>, key: string): string[] | undefined {
  const value = raw[key]
  if (value === undefined || value === null) return undefined
  const parts = typeof value === 'string' ? [value] : Array.isArray(value) ? value : undefined
  if (parts === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', `Argument "${key}" must be an array of strings.`, {
      detail: { received: typeof value },
    })
  }
  const out: string[] = []
  for (const part of parts) {
    if (typeof part !== 'string') {
      throw new DecompileError('E_BAD_ARGUMENT', `Argument "${key}" must contain only strings.`, {
        detail: { received: typeof part },
      })
    }
    const trimmed = part.trim()
    if (trimmed !== '') out.push(trimmed)
  }
  return out.length > 0 ? out : undefined
}

/** Expand `~`, then resolve relative paths against `baseDir`. */
export function expandPath(input: string, baseDir: string): string {
  let expanded = input
  if (expanded === '~') expanded = homedir()
  else if (expanded.startsWith('~/') || expanded.startsWith('~\\')) expanded = path.join(homedir(), expanded.slice(2))
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(baseDir, expanded)
}

/** Validate and normalise the raw tool arguments. */
export function parseToolArgs(
  raw: unknown,
  options: { cwd: string; defaultOutputRoot?: string; configThreads?: number; configTimeoutMs?: number; configMaxHeapMb?: number; configIncludeResources?: boolean },
): DecompileToolArgs {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new DecompileError('E_BAD_ARGUMENT', 'Arguments must be a JSON object.')
  }
  const source = raw as Record<string, unknown>

  if (source.iOwnTheRights !== true) {
    throw new DecompileError('E_OWNERSHIP_NOT_CONFIRMED', OWNERSHIP_DENIED_MESSAGE, {
      hint:
        'This tool only decompiles jars you wrote yourself or are licensed to study. Set iOwnTheRights: true only if that applies; otherwise stop and check the mod licence and your local law.',
      detail: { received: source.iOwnTheRights ?? null },
    })
  }

  // v3.0.0 contracts. `target` and `compareTarget` are the canonical spelling of
  // the two paths; `jarPath` and `compareWith` still parse, and the deprecation
  // note rides in `notes` so the caller learns the new name from the report.
  const jarTarget = resolveTarget(source, { aliases: ['jarPath', 'root', 'sourceDir'] })
  const compareTargetResolved = resolveCompareTarget(source, {
    aliases: ['compareWith', 'compareJarPath', 'libraryDir'],
  })
  const notes = [
    ...(jarTarget === undefined ? [] : deprecationNotes(jarTarget, 'target')),
    ...(compareTargetResolved === undefined ? [] : deprecationNotes(compareTargetResolved, 'compareTarget')),
  ]

  const jarPathRaw = jarTarget?.value
  const modeRaw = readString(source, 'mode') ?? 'decompile'
  if (!(TOOL_MODES as readonly string[]).includes(modeRaw)) {
    throw new DecompileError('E_BAD_ARGUMENT', `Argument "mode" must be one of ${TOOL_MODES.join(', ')}.`, {
      detail: { received: modeRaw },
    })
  }
  const mode = modeRaw as ToolMode
  const batchMode = mode === 'batch' || mode === 'batch-status' || mode === 'batch-control'
  /** Modes that describe the tool itself or a queue rather than one jar. */
  const jarOptional = batchMode || mode === 'history'

  if (jarPathRaw === undefined && !jarOptional) {
    throw new DecompileError('E_BAD_ARGUMENT', `Argument "jarPath" is required for mode="${mode}".`, {
      hint: 'Point jarPath at the mod jar you own or are licensed to study.',
    })
  }

  const outputFormatRaw = readString(source, 'outputFormat') ?? 'directory'
  if (outputFormatRaw !== 'directory' && outputFormatRaw !== 'jar') {
    throw new DecompileError('E_BAD_ARGUMENT', 'Argument "outputFormat" must be "directory" or "jar".', {
      detail: { received: outputFormatRaw },
    })
  }

  const root = options.defaultOutputRoot !== undefined && options.defaultOutputRoot !== ''
    ? expandPath(options.defaultOutputRoot, options.cwd)
    : options.cwd
  // Inputs resolve against the workspace (cwd); only generated output uses the
  // configured output root, so a relative jarPath never lands inside it.
  const jarPath = jarPathRaw === undefined ? '' : expandPath(jarPathRaw, options.cwd)

  const jarBase = jarPath === '' ? 'mod' : (path.basename(jarPath).replace(/\.jar$/i, '') || 'mod')
  const outputRaw = readString(source, 'outputDir')
  let outputDir: string | undefined
  if (outputRaw !== undefined) {
    outputDir = expandPath(outputRaw, root)
    if (outputFormatRaw === 'jar' && !/\.jar$/i.test(outputDir)) outputDir = `${outputDir}.jar`
  } else if (mode === 'decompile' || mode === 'search') {
    outputDir = path.join(root, 'decompiled', jarBase)
    if (outputFormatRaw === 'jar') outputDir = `${outputDir}.jar`
  } else if (mode === 'resources') {
    outputDir = path.join(root, 'resources', jarBase)
  } else if (mode === 'preview') {
    outputDir = path.join(root, 'preview', `${jarBase}.html`)
  } else if (mode === 'diff') {
    const other = compareTargetResolved?.value
    const otherBase = other === undefined ? 'other' : (path.basename(expandPath(other, options.cwd)) || 'other')
    outputDir = path.join(root, 'diff', `${jarBase}-vs-${otherBase}.html`)
  } else if (mode === 'batch') {
    outputDir = path.join(root, 'batches')
  } else if (mode === 'uml') {
    outputDir = path.join(root, 'uml', jarBase)
  } else if (mode === 'metadata') {
    outputDir = path.join(root, 'metadata', jarBase)
  } else if (mode === 'package') {
    // `outputDir` is the decompiled tree to package; the zip path comes from packagePath.
    outputDir = path.join(root, 'decompiled', jarBase)
  } else if (mode === 'strings') {
    outputDir = path.join(root, 'strings', jarBase)
  } else if (mode === 'bytecode') {
    outputDir = path.join(root, 'bytecode', jarBase)
  } else if (mode === 'graph') {
    outputDir = path.join(root, 'graph', jarBase)
  } else if (mode === 'changelog') {
    outputDir = path.join(root, 'changelog', jarBase)
  } else if (mode === 'gradle') {
    outputDir = path.join(root, 'gradle', jarBase)
  }

  const query = readString(source, 'query')
  if (mode === 'search' && query === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'Argument "query" is required when mode="search".', {
      hint: 'Pass the text or pattern to look for in the decompiled sources, or use mode="structure" for an outline.',
    })
  }

  const mappingsSourceRaw = readString(source, 'mappingsSource')
  const MAPPING_SOURCES: readonly string[] = ['auto', 'mojang', 'srg', 'intermediary', 'yarn', 'file']
  if (mappingsSourceRaw !== undefined && !MAPPING_SOURCES.includes(mappingsSourceRaw)) {
    throw new DecompileError('E_BAD_ARGUMENT', `Argument "mappingsSource" must be one of ${MAPPING_SOURCES.join(', ')}.`, {
      detail: { received: mappingsSourceRaw },
    })
  }

  const mappingsPathRaw = readString(source, 'mappingsPath')
  const mappingsPath = mappingsPathRaw === undefined ? undefined : expandPath(mappingsPathRaw, options.cwd)
  if (mappingsSourceRaw === 'file' && mappingsPath === undefined) {
    throw new DecompileError('E_MAPPINGS_MISSING', 'mappingsSource "file" requires mappingsPath.', {
      hint: 'Point mappingsPath at a ProGuard .txt, a .tsrg, a .tiny file, or a zip/jar containing one.',
    })
  }

  const decompilerRaw = readString(source, 'decompiler') ?? 'auto'
  const DECOMPILERS: readonly string[] = ['auto', 'vineflower', 'fernflower', 'cfr', 'procyon']
  if (!DECOMPILERS.includes(decompilerRaw)) {
    throw new DecompileError('E_BAD_ARGUMENT', `Argument "decompiler" must be one of ${DECOMPILERS.join(', ')}.`, {
      detail: { received: decompilerRaw },
    })
  }

  const compareWithRaw = compareTargetResolved?.value
  const compareWith = compareWithRaw === undefined ? undefined : expandPath(compareWithRaw, options.cwd)
  if (mode === 'diff' && compareWith === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'mode="diff" requires compareWith (the other decompiled source directory).', {
      hint: 'Decompile both jars first, then diff their output directories: outputDir = left, compareWith = right.',
    })
  }

  const jobsRaw = readStringArray(source, 'jobs')
  const jobs = jobsRaw?.map((entry) => expandPath(entry, options.cwd))
  if (mode === 'batch' && (jobs === undefined || jobs.length === 0) && jarPath === '') {
    throw new DecompileError('E_BAD_ARGUMENT', 'mode="batch" requires jobs (or a jarPath for a single-job queue).', {
      hint: 'Example: { mode: "batch", jobs: ["D:/mods/a.jar", "D:/mods/b.jar"], iOwnTheRights: true }.',
    })
  }

  const umlFormatRaw = readString(source, 'umlFormat') ?? 'both'
  const UML_FORMATS: readonly string[] = ['plantuml', 'markdown', 'both']
  if (!UML_FORMATS.includes(umlFormatRaw)) {
    throw new DecompileError('E_BAD_ARGUMENT', `Argument "umlFormat" must be one of ${UML_FORMATS.join(', ')}.`, {
      detail: { received: umlFormatRaw },
    })
  }

  const packagePathRaw = readString(source, 'packagePath')
  const packagePath = packagePathRaw === undefined ? undefined : expandPath(packagePathRaw, root)

  const slim = readBoolean(source, 'slim')
  const historyLimit = readInteger(source, 'historyLimit', 1, 200)
  const exclude = readStringArray(source, 'exclude')
  const graphFormatRaw = readString(source, 'graphFormat') ?? 'both'
  const GRAPH_FORMATS: readonly string[] = ['mermaid', 'markdown', 'both']
  if (!GRAPH_FORMATS.includes(graphFormatRaw)) {
    throw new DecompileError('E_BAD_ARGUMENT', `Argument "graphFormat" must be one of ${GRAPH_FORMATS.join(', ')}.`, {
      detail: { received: graphFormatRaw },
    })
  }
  const minLength = readInteger(source, 'minLength', 1, 200)
  const gradle = readBoolean(source, 'gradle')

  const RESOURCE_KIND_VALUES: readonly string[] = ['json', 'lang', 'model', 'texture', 'shader', 'sound', 'structure', 'text', 'other']
  const resourceTypes = readStringArray(source, 'resourceTypes')
  if (resourceTypes !== undefined) {
    for (const kind of resourceTypes) {
      if (!RESOURCE_KIND_VALUES.includes(kind)) {
        throw new DecompileError('E_BAD_ARGUMENT', `Argument "resourceTypes" may only contain: ${RESOURCE_KIND_VALUES.join(', ')}.`, {
          detail: { received: kind },
        })
      }
    }
  }

  const batchActionRaw = readString(source, 'batchAction') ?? 'status'
  const BATCH_ACTIONS: readonly string[] = ['pause', 'resume', 'cancel', 'status', 'recover']
  if (!BATCH_ACTIONS.includes(batchActionRaw)) {
    throw new DecompileError('E_BAD_ARGUMENT', `Argument "batchAction" must be one of ${BATCH_ACTIONS.join(', ')}.`, {
      detail: { received: batchActionRaw },
    })
  }

  const batchIdRaw = readString(source, 'batchId')
  const batchId = batchIdRaw ?? undefined
  if ((mode === 'batch-status' || mode === 'batch-control') && batchId === undefined && jarPath === '') {
    throw new DecompileError('E_BAD_ARGUMENT', `mode="${mode}" requires batchId (or the statePath from mode="batch").`, {
      hint: 'The batch summary returns id and statePath; pass either as batchId.',
    })
  }

  return {
    jarPath,
    iOwnTheRights: true,
    notes,
    mode,
    outputFormat: outputFormatRaw,
    outputDir,
    only: readStringArray(source, 'only'),
    extraLibs: readStringArray(source, 'extraLibs')?.map((entry) => expandPath(entry, options.cwd)),
    threads: readInteger(source, 'threads', 1, 32) ?? options.configThreads,
    timeoutMs: readInteger(source, 'timeoutMs', 5_000, 3_600_000) ?? options.configTimeoutMs,
    maxHeapMb: readInteger(source, 'maxHeapMb', 0, 65_536) ?? options.configMaxHeapMb,
    includeResources: readBoolean(source, 'includeResources') ?? options.configIncludeResources,
    includeNestedJars: readBoolean(source, 'includeNestedJars') ?? false,
    nestedJarFilter: readString(source, 'nestedJarFilter'),
    overwrite: readBoolean(source, 'overwrite') ?? false,
    javaPath: readString(source, 'javaPath'),
    vineflowerPath: readString(source, 'vineflowerPath'),
    mcVersion: readString(source, 'mcVersion'),
    mappingsSource: mappingsSourceRaw as MappingSourceArg | 'auto' | undefined,
    mappingsPath,
    rename: readBoolean(source, 'rename'),
    renameContent: readBoolean(source, 'renameContent') ?? false,
    rewriteMixinStrings: parseMixinStringMode(source.rewriteMixinStrings),
    query,
    regex: readBoolean(source, 'regex') ?? false,
    caseSensitive: readBoolean(source, 'caseSensitive') ?? false,
    pathFilter: readString(source, 'pathFilter'),
    className: readString(source, 'className'),
    limit: readInteger(source, 'limit', 1, 200),
    decompiler: decompilerRaw as DecompilerArg,
    decompilerPath: (() => {
      const raw = readString(source, 'decompilerPath')
      return raw === undefined ? undefined : expandPath(raw, options.cwd)
    })(),
    compareWith,
    diffMaxFiles: readInteger(source, 'diffMaxFiles', 1, 5_000),
    diffContext: readInteger(source, 'diffContext', 0, 10),
    resourceTypes: resourceTypes as ResourceKindArg[] | undefined,
    listOnly: readBoolean(source, 'listOnly') ?? false,
    jobs: jobs ?? (jarPath === '' ? undefined : [jarPath]),
    batchId: batchId ?? (jarPath === '' ? undefined : jarPath),
    batchAction: batchActionRaw as BatchAction,
    batchConcurrency: readInteger(source, 'batchConcurrency', 1, 4),
    useCache: readBoolean(source, 'useCache') ?? true,
    force: readBoolean(source, 'force') ?? false,
    previewPath: (() => {
      const raw = readString(source, 'previewPath')
      return raw === undefined ? undefined : expandPath(raw, options.cwd)
    })(),
    previewMaxFiles: readInteger(source, 'previewMaxFiles', 1, 200),
    umlFormat: umlFormatRaw as 'plantuml' | 'markdown' | 'both',
    packagePath,
    slim: slim ?? false,
    historyLimit: historyLimit ?? 20,
    exclude,
    graphFormat: graphFormatRaw as 'mermaid' | 'markdown' | 'both',
    minLength,
    gradle,
  }
}
