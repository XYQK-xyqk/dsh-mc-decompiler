/**
 * Mixin deep analysis.
 *
 * Reading `mixins.json` only tells you which classes are mixins. The useful
 * part — which method is injected where, into which target — lives in the
 * annotations on the mixin members: `@Inject(method = ..., at = @At(...))`,
 * `@Redirect`, `@ModifyArg`, `@Accessor` and friends. This module joins the two
 * views into one hook list.
 */

import { ZipArchive } from './zip.js'
import { parseClassFile, type AnnotationInfo, type ClassStructure } from './classfile.js'
import { parseJsonLoose } from '../util/text.js'
import { compileFilters } from './filters.js'

export type HookKind =
  | 'inject'
  | 'redirect'
  | 'modify-arg'
  | 'modify-args'
  | 'modify-variable'
  | 'modify-constant'
  | 'accessor'
  | 'invoker'
  | 'overwrite'
  | 'shadow'

export interface MixinHook {
  kind: HookKind
  /** Member that carries the annotation. */
  member: string
  /** `@Inject` / `@Redirect` / ... in short form. */
  annotation: string
  /** Target method signature from `method = ...`. */
  target?: string
  /** Injection point (`HEAD`, `RETURN`, `INVOKE`, ...) from `@At`. */
  at?: string
  /** Atom target of the `@At` (`Lnet/...;foo()V`). */
  atTarget?: string
  ordinal?: string
  cancellable?: boolean
  /** Extra knobs that were present (`index`, `name`, `constant`, ...). */
  extra: Record<string, string>
}

export interface MixinClassAnalysis {
  className: string
  targets: string[]
  priority?: string
  hooks: MixinHook[]
  warnings: string[]
}

export interface MixinConfigAnalysis {
  file: string
  package?: string
  required?: boolean
  refmap?: string
  compatibilityLevel?: string
  plugins: string[]
  common: string[]
  client: string[]
  server: string[]
}

export interface MixinAnalysisReport {
  configs: MixinConfigAnalysis[]
  classes: MixinClassAnalysis[]
  totalHooks: number
  totalTargets: number
  unresolved: Array<{ config: string; reason: string }>
  /** Where the relationship report was written, when an output directory was used. */
  markdownPath?: string
  warnings: string[]
}

export interface MixinAnalysisOptions {
  exclude?: readonly string[]
  maxHooks?: number
  signal?: AbortSignal
  /** Optional readable-name resolver for target classes. */
  remapTarget?: (internalName: string) => string | undefined
}

const HOOK_ANNOTATIONS: Array<{ suffix: string; kind: HookKind }> = [
  { suffix: '.Inject', kind: 'inject' },
  { suffix: '.Redirect', kind: 'redirect' },
  { suffix: '.ModifyArg', kind: 'modify-arg' },
  { suffix: '.ModifyArgs', kind: 'modify-args' },
  { suffix: '.ModifyVariable', kind: 'modify-variable' },
  { suffix: '.ModifyConstant', kind: 'modify-constant' },
  { suffix: '.Accessor', kind: 'accessor' },
  { suffix: '.Invoker', kind: 'invoker' },
  { suffix: '.Overwrite', kind: 'overwrite' },
  { suffix: '.Shadow', kind: 'shadow' },
]

export async function analyzeMixins(
  archive: ZipArchive,
  declaredConfigs: readonly string[],
  options: MixinAnalysisOptions = {},
): Promise<MixinAnalysisReport> {
  const filters = compileFilters(options.exclude)
  const maxHooks = options.maxHooks ?? 2000
  const warnings: string[] = []
  const unresolved: Array<{ config: string; reason: string }> = []
  const configs: MixinConfigAnalysis[] = []
  const classNames = new Set<string>()

  for (const configFile of declaredConfigs) {
    const text = await archive.readText(configFile)
    if (text === undefined) {
      unresolved.push({ config: configFile, reason: 'file not found in the jar' })
      continue
    }
    let json: Record<string, unknown>
    try {
      json = parseJsonLoose(text) as Record<string, unknown>
    } catch (error) {
      unresolved.push({ config: configFile, reason: `invalid JSON: ${(error as Error).message}` })
      continue
    }

    const pkg = typeof json.package === 'string' ? json.package : undefined
    const config: MixinConfigAnalysis = {
      file: configFile,
      package: pkg,
      required: typeof json.required === 'boolean' ? json.required : undefined,
      refmap: typeof json.refmap === 'string' ? json.refmap : undefined,
      compatibilityLevel: typeof json.compatibilityLevel === 'string' ? json.compatibilityLevel : undefined,
      plugins: asStringArray(json.plugin),
      common: asStringArray(json.mixins),
      client: asStringArray(json.client),
      server: asStringArray(json.server),
    }
    configs.push(config)

    for (const name of [...config.common, ...config.client, ...config.server]) {
      classNames.add(pkg === undefined ? name : `${pkg.replace(/\./g, '/')}/${name.replace(/\./g, '/')}`)
    }
  }

  const classes: MixinClassAnalysis[] = []
  let totalHooks = 0
  const targets = new Set<string>()

  for (const internalName of classNames) {
    if (options.signal?.aborted === true) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    if (filters.matches(`${internalName}.class`)) continue
    const entry = archive.find(`${internalName}.class`)
    if (entry === undefined) {
      unresolved.push({ config: internalName, reason: 'declared mixin class is missing from the jar' })
      continue
    }

    let structure: ClassStructure
    try {
      structure = parseClassFile(await archive.read(entry))
    } catch (error) {
      unresolved.push({ config: `${internalName}.class`, reason: (error as Error).message })
      continue
    }

    const analysis: MixinClassAnalysis = {
      className: structure.name,
      targets: readMixinTargets(structure, options.remapTarget),
      priority: singleValue(findAnnotation(structure.annotations, 'Mixin'), 'priority'),
      hooks: [],
      warnings: [],
    }
    for (const target of analysis.targets) targets.add(target)

    for (const member of [...structure.methods, ...structure.fields]) {
      for (const annotation of member.annotations) {
        const rule = matchHookAnnotation(annotation.type)
        if (rule === undefined) continue
        if (totalHooks >= maxHooks) continue
        const hook = buildHook(annotation, rule.kind, member.name)
        analysis.hooks.push(hook)
        totalHooks += 1
      }
    }
    if (analysis.hooks.length === 0) analysis.warnings.push('no hook/injection annotation found on this mixin class')
    classes.push(analysis)
  }

  if (configs.length === 0) warnings.push('no mixin configuration was declared by the jar metadata')

  return {
    configs,
    classes,
    totalHooks,
    totalTargets: targets.size,
    unresolved,
    warnings,
  }
}

function asStringArray(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string')
  return []
}

function matchHookAnnotation(type: string): { suffix: string; kind: HookKind } | undefined {
  return HOOK_ANNOTATIONS.find((rule) => type.endsWith(rule.suffix))
}

function buildHook(annotation: AnnotationInfo, kind: HookKind, member: string): MixinHook {
  const annotationName = annotation.type.slice(annotation.type.lastIndexOf('.') + 1)
  const values = new Map<string, string[]>()
  for (const entry of annotation.values) values.set(entry.name, entry.values)

  const atRaw = singleValue(annotation, 'at')
  const parsedAt = atRaw === undefined ? {} : parseAt(atRaw)
  const hook: MixinHook = {
    kind,
    member,
    annotation: annotationName,
    target: firstValue(values.get('method')) ?? firstValue(values.get('value')),
    at: parsedAt.point,
    atTarget: parsedAt.target,
    ordinal: parsedAt.ordinal ?? firstValue(values.get('ordinal')),
    cancellable: firstValue(values.get('cancellable')) === 'true',
    extra: {},
  }
  if (parsedAt.shift !== undefined) hook.extra.shift = parsedAt.shift
  for (const key of ['index', 'name', 'constant', 'require', 'expect', 'slice']) {
    const value = firstValue(values.get(key))
    if (value !== undefined) hook.extra[key] = value
  }
  return hook
}

function firstValue(values: string[] | undefined): string | undefined {
  return values === undefined ? undefined : values.find((value) => value.length > 0)
}

function singleValue(annotation: AnnotationInfo | undefined, key: string): string | undefined {
  if (annotation === undefined) return undefined
  const entry = annotation.values.find((value) => value.name === key)
  return entry === undefined ? undefined : firstValue(entry.values)
}

function findAnnotation(annotations: readonly AnnotationInfo[], suffix: string): AnnotationInfo | undefined {
  return annotations.find((annotation) => annotation.type.endsWith(suffix))
}

function readMixinTargets(structure: ClassStructure, remap: MixinAnalysisOptions['remapTarget']): string[] {
  const annotation = findAnnotation(structure.annotations, '.Mixin')
  if (annotation === undefined) return []
  const raw = [
    ...(annotation.values.find((entry) => entry.name === 'value')?.values ?? []),
    ...(annotation.values.find((entry) => entry.name === 'targets')?.values ?? []),
  ]
  const result = new Set<string>()
  for (const value of raw) {
    const internal = value.replace(/^L/, '').replace(/;$/, '').replace(/\./g, '/')
    if (internal.length === 0) continue
    const readable = remap?.(internal)
    result.add((readable ?? internal).replace(/\//g, '.'))
  }
  return [...result]
}

/**
 * `@At` arrives flattened from the annotation reader, e.g.
 * `@org.spongepowered.asm.mixin.injection.At(INVOKE,Lnet/minecraft/Foo;bar()V)`.
 */
export function parseAt(raw: string): { point?: string; target?: string; ordinal?: string; shift?: string } {
  const match = /@([\w.$]+)\(([\s\S]*)\)\s*$/.exec(raw.trim())
  const body = match === null ? raw.trim() : match[2]
  const tokens = splitTopLevel(body)
  const result: { point?: string; target?: string; ordinal?: string; shift?: string } = {}
  for (const token of tokens) {
    const trimmed = token.trim()
    if (trimmed === '') continue
    if (trimmed.startsWith('shift=')) {
      result.shift = trimmed.slice('shift='.length)
      continue
    }
    if (trimmed.startsWith('ordinal=')) {
      result.ordinal = trimmed.slice('ordinal='.length)
      continue
    }
    if (result.point === undefined && /^[A-Z][A-Z0-9_]*$/.test(trimmed)) {
      result.point = trimmed
      continue
    }
    if (result.target === undefined && (trimmed.includes('/') || trimmed.includes('(') || trimmed.startsWith('L'))) {
      result.target = trimmed
    }
  }
  return result
}

function splitTopLevel(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const char of value) {
    if (char === '(' || char === '[') depth += 1
    if (char === ')' || char === ']') depth -= 1
    if (char === ',' && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  parts.push(current)
  return parts
}

export function describeMixinsDeep(report: MixinAnalysisReport): string {
  return `${report.configs.length} config(s), ${report.classes.length} mixin class(es), ${report.totalHooks} hook(s), ${report.totalTargets} target(s)`
}
