/**
 * `mixin-conflict` — find the injections that will fight each other.
 *
 * Two mixins that touch the same target method at the same `@At` point are the
 * single most common cause of "works alone, breaks together". This mode reads
 * every mixin in the jar (and optionally in a second jar) and reports the pairs
 * whose keys collide, ranked by how badly they collide: an `@Overwrite` against
 * anything else loses the other hook entirely; two `@Inject`s at the same point
 * are order-dependent; an accessor that duplicates a real member is dead code.
 */

import { ZipArchive } from '../core/zip.js'
import { loadRefmap, normalizeClassName, normalizeMemberName, normalizeReference, type RefmapTable } from '../core/refmap.js'

import { detectLoader, readModMetadata } from '../core/loader.js'
import { analyzeMixins, type MixinClassAnalysis } from '../core/mixin-analysis.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import type { AuditScan } from './scan.js'
import type { AuditToolArgs } from './schema.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

/** `@Mixin(priority = 1000)` arrives as text; hooks compare numerically. */
function priorityOf(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** `tick()V` and `tick` name the same member; conflicts compare on the name. */
function memberName(raw: string): string {
  const cut = raw.indexOf('(')
  return cut < 0 ? raw.trim() : raw.slice(0, cut).trim()
}

interface ComboHook {
  jar: string
  mixinClass: string
  kind: string
  /** Target class the mixin declares, internal-name form. */
  target: string
  /** Method/field inside the target that the hook acts on (`method = ...`). */
  targetMember: string
  /** The mixin's own member carrying the annotation. */
  member: string
  at: string
  atTarget: string
  /** Comparison keys: the same names after refmap normalisation. */
  targetKey: string
  memberKey: string
  atTargetKey: string
  memberNameKey: string
  ordinal?: string
  cancellable: boolean
  priority?: number
}

interface JarMixins {
  jar: string
  loader: string
  modId: string
  configs: string[]
  classes: MixinClassAnalysis[]
  hooks: ComboHook[]
  unresolved: Array<{ config: string; reason: string }>
  warnings: string[]
  /** How many hook names the refmap let us normalise. */
  remapped: number
  refmapPairs: number
}

async function collect(archive: ZipArchive, jar: string): Promise<JarMixins> {
  let loader = 'unknown'
  let modId = ''
  let configs: string[] = []
  try {
    const detected = await detectLoader(archive)
    loader = detected.type
    const metadata = await readModMetadata(archive, detected.type)
    configs = metadata?.declaredMixinConfigs ?? []
    modId = metadata?.modId ?? ''
  } catch {
    // A jar without loader metadata can still carry mixin configs; fall through.
  }
  const analysis = await analyzeMixins(archive, configs, { maxHooks: 4000 })
  // Two jars can name the same target differently (`method_5773` vs `tick`).
  // The refmap records which names are the same, so the comparison keys are
  // normalised while the report keeps showing what each jar actually wrote.
  const table: RefmapTable = await loadRefmap(archive, { signal: undefined }).catch(() => undefined) ?? { entries: [], pairs: 0, warnings: [], classes: new Map(), members: new Map() }
  let remapped = 0
  const hooks: ComboHook[] = []
  for (const mixinClass of analysis.classes) {
    for (const hook of mixinClass.hooks) {
      const at = hook.at ?? ''
      if (at === '' && (hook.kind === 'accessor' || hook.kind === 'invoker')) continue
      if (hook.kind === 'shadow') continue
      const target = (mixinClass.targets[0] ?? '').split('.').join('/')
      const targetMember = (hook.target ?? (hook.kind === 'overwrite' ? hook.member : '')).trim()
      const atTarget = hook.atTarget ?? ''
      const classKey = normalizeClassName(target, table)
      const memberNameKey = normalizeMemberName(memberName(targetMember), table)
      // atTarget arrives as `Lowner;member(desc)`; normalising only its member
      // token would leave the whole reference unmatched, so both halves go through.
      const atTargetKey = normalizeReference(atTarget, table)
      const ownKey = normalizeMemberName(hook.member, table)
      if (classKey.mapped || memberNameKey.mapped || atTargetKey.mapped || ownKey.mapped) remapped += 1
      hooks.push({
        jar,
        mixinClass: mixinClass.className,
        kind: hook.kind,
        target,
        targetMember,
        member: hook.member,
        at,
        atTarget,
        targetKey: classKey.value,
        memberKey: memberNameKey.value,
        atTargetKey: atTargetKey.value,
        memberNameKey: ownKey.value,
        ordinal: hook.ordinal === undefined ? undefined : String(hook.ordinal),
        cancellable: hook.cancellable === true,
        priority: priorityOf(mixinClass.priority),
      })
    }
  }
  return {
    jar,
    loader,
    modId,
    configs,
    classes: analysis.classes,
    hooks,
    unresolved: analysis.unresolved,
    warnings: [...analysis.warnings, ...table.warnings],
    remapped,
    refmapPairs: table.pairs,
  }
}

interface Conflict {
  severity: ModuleFinding['severity']
  code: string
  key: string
  left: ComboHook
  right: ComboHook
  detail: string
}

function describe(hook: ComboHook): string {
  const into = hook.targetMember === '' ? '' : ` into ${hook.targetMember}`
  const at = hook.at === '' ? '' : ` at ${hook.at}${hook.atTarget === '' ? '' : ` ${hook.atTarget}`}`
  return `${hook.mixinClass} @${hook.kind}${into}${at}`
}

export async function runMixinConflict(scan: AuditScan, args: AuditToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const report = makeReport('mixin-conflict', scan.jarPath, '', COPYRIGHT_NOTICE)
  const primary = await collect(scan.archive, scan.jarPath)
  const sides: JarMixins[] = [primary]

  let second: ZipArchive | undefined
  if (args.compareJarPath !== undefined && args.compareJarPath !== '') {
    try {
      second = await ZipArchive.open(args.compareJarPath)
      sides.push(await collect(second, args.compareJarPath))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      report.findings.push(
        finding('error', 'MIXIN_COMPARE_UNREADABLE', `cannot read compareJarPath: ${message}`, {
          suggestion: 'Point compareJarPath at another mod jar (not a directory) to check cross-mod clashes.',
        }),
      )
      second = undefined
    }
  }
  if (signal?.aborted === true) {
    if (second !== undefined) await second.close()
    throw new Error('aborted')
  }

  try {
    const conflicts: Conflict[] = []
    const hooks = sides.flatMap((side) => side.hooks)

    // Same mixin class name in two jars — the JVM can only load one of them.
    const byClass = new Map<string, ComboHook[]>()
    for (const hook of hooks) {
      const bucket = byClass.get(hook.mixinClass) ?? []
      bucket.push(hook)
      byClass.set(hook.mixinClass, bucket)
    }
    for (const [mixinClass, bucket] of byClass) {
      const jars = [...new Set(bucket.map((hook) => hook.jar))]
      if (jars.length < 2) continue
      conflicts.push({
        severity: 'error',
        code: 'MIXIN_CLASS_COLLISION',
        key: mixinClass,
        left: bucket[0],
        right: bucket[1],
        detail: `the same mixin class name is packaged in ${jars.length} jars — only one copy can load`,
      })
    }

    // An @Overwrite replaces the whole body, so it silently kills every hook on
    // that method no matter which @At they chose: group by member first.
    const byMember = new Map<string, ComboHook[]>()
    for (const hook of hooks) {
      if (hook.targetMember === '') continue
      const key = `${hook.targetKey}#${hook.memberKey}`
      const bucket = byMember.get(key) ?? []
      bucket.push(hook)
      byMember.set(key, bucket)
    }
    for (const [key, bucket] of byMember) {
      const overwrites = bucket.filter((hook) => hook.kind === 'overwrite')
      if (overwrites.length === 0) continue
      const others = bucket.filter((hook) => hook.kind !== 'overwrite')
      if (others.length > 0) {
        // Inside one jar the author owns both hooks and may rely on priority;
        // across two jars neither side can see the other, so it is fatal.
        const sameJar = overwrites[0].jar === others[0].jar
        conflicts.push({
          severity: sameJar ? 'warning' : 'error',
          code: 'MIXIN_OVERWRITE_CONFLICT',
          key,
          left: overwrites[0],
          right: others[0],
          detail: sameJar
            ? '@Overwrite replaces the whole method body, so these hooks can never run (same jar: intentional?)'
            : '@Overwrite replaces the whole method body, so these hooks can never run',
        })
      }
      if (overwrites.length > 1) {
        const sameJar = overwrites[0].jar === overwrites[1].jar
        conflicts.push({
          severity: sameJar ? 'warning' : 'error',
          code: 'MIXIN_OVERWRITE_DUPLICATE',
          key,
          left: overwrites[0],
          right: overwrites[1],
          detail: 'two @Overwrite hooks on the same method; the survivor depends on priority alone',
        })
      }
    }

    const unanchored = hooks.filter((hook) => hook.targetMember === '' && hook.at !== '')
    if (unanchored.length > 0) {
      report.notes.push(`${unanchored.length} hook(s) declare an @At point but no \`method = ...\`, so they could not be grouped by target method.`)
    }

    // Everything else collides only at the same injection point.
    const byPoint = new Map<string, ComboHook[]>()
    for (const hook of hooks) {
      if (hook.kind === 'overwrite') continue
      if (hook.targetMember === '') continue
      const anchor = hook.at === '' ? 'body' : `${hook.at}${hook.atTargetKey}`
      const key = `${hook.targetKey}#${hook.memberKey}|${anchor}|${hook.ordinal ?? '-'}`
      const bucket = byPoint.get(key) ?? []
      bucket.push(hook)
      byPoint.set(key, bucket)
    }

    for (const [key, bucket] of byPoint) {
      if (bucket.length < 2) continue
      const redirects = bucket.filter((hook) => hook.kind === 'redirect')
      if (redirects.length > 1) {
        conflicts.push({
          severity: redirects[0].jar === redirects[1].jar ? 'warning' : 'error',
          code: 'MIXIN_REDIRECT_CONFLICT',
          key,
          left: redirects[0],
          right: redirects[1],
          detail: 'two @Redirect hooks on the same instruction — the inner one silently disappears',
        })
        continue
      }
      const cancellable = bucket.filter((hook) => hook.cancellable)
      conflicts.push({
        severity: cancellable.length > 0 ? 'warning' : 'info',
        code: cancellable.length > 0 ? 'MIXIN_ORDER_RISK' : 'MIXIN_ORDER_DEPENDENT',
        key,
        left: bucket[0],
        right: bucket[1],
        detail: cancellable.length > 0
          ? 'a cancellable @Inject shares this point: whichever runs first can suppress the other'
          : 'the same injection point is used twice; behaviour depends on mixin priority',
      })
    }

    // Accessors/invokers that duplicate a real member of a shadowed target.
    const accessors = new Map<string, ComboHook[]>()
    for (const hook of hooks) {
      if (hook.kind !== 'accessor' && hook.kind !== 'invoker') continue
      const key = `${hook.targetKey}#${hook.memberNameKey}`
      const bucket = accessors.get(key) ?? []
      bucket.push(hook)
      accessors.set(key, bucket)
    }
    for (const [key, bucket] of accessors) {
      if (bucket.length < 2) continue
      conflicts.push({
        severity: 'warning',
        code: 'MIXIN_ACCESSOR_DUPLICATE',
        key,
        left: bucket[0],
        right: bucket[1],
        detail: 'two accessors/invokers expose the same member; at most one is needed',
      })
    }

    // Priority outliers are not conflicts but explain surprising order.
    for (const side of sides) {
      for (const mixinClass of side.classes) {
        const priority = priorityOf(mixinClass.priority)
        if (priority === undefined) continue
        if (Math.abs(priority) <= 1000) continue
        report.findings.push(
          finding('warning', 'MIXIN_PRIORITY_OUTLIER', `${mixinClass.className} uses priority ${priority}`, {
            suggestion: '|priority| above 1000 usually means fighting another mod; prefer one injection point over priority games.',
          }),
        )
      }
    }

    // Say whether the comparison had refmap help: matching literal names across
    // jars built against different mapping sets silently misses real clashes.
    const remapped = sides.reduce((sum, side) => sum + side.remapped, 0)
    const refmapPairs = sides.reduce((sum, side) => sum + side.refmapPairs, 0)
    if (remapped > 0) {
      report.findings.push(
        finding('info', 'MIXIN_REMAP_APPLIED', `${remapped} hook name(s) normalised through ${refmapPairs} refmap pair(s) before comparing`, {
          suggestion: 'Names are shown as each jar wrote them; the comparison used the refmap-equivalent form.',
        }),
      )
    } else if (refmapPairs === 0) {
      report.notes.push(
        'No refmap name pairs were available, so hooks were compared on their literal names — a clash between jars built against different mapping sets can be missed.',
      )
    }

    const totalHooks = hooks.length
    const totalTargets = new Set(hooks.map((hook) => hook.target)).size
    const errorCount = conflicts.filter((conflict) => conflict.severity === 'error').length
    report.summary = `${totalHooks} hook(s) over ${totalTargets} target(s) in ${sides.length} jar(s): ${conflicts.length} clash(es), ${errorCount} fatal`

    for (const conflict of conflicts.slice(0, 20)) {
      report.findings.push(
        finding(conflict.severity, conflict.code, `${conflict.key} — ${conflict.detail}: ${describe(conflict.left)} vs ${describe(conflict.right)}`, {
          suggestion: conflict.severity === 'error' ? 'Move one hook to a different @At, or drop the @Overwrite for a targeted @Redirect.' : undefined,
        }),
      )
    }
    if (conflicts.length === 0) {
      report.findings.push(
        finding('info', 'MIXIN_NO_CONFLICT', `no overlapping injection points found across ${totalHooks} hook(s)`),
      )
    }
    for (const side of sides) {
      if (side.unresolved.length > 0) {
        report.notes.push(`${side.jar}: ${side.unresolved.length} mixin config could not be resolved (${side.unresolved.slice(0, 3).map((entry) => entry.config).join(', ')}) — those hooks were not compared.`)
      }
      if (side.configs.length === 0) {
        report.notes.push(`${side.jar}: no declared mixin config in the loader metadata, so only mixin classes discovered from annotations were analysed.`)
      }
      if (side.warnings.length > 0) report.notes.push(...side.warnings.slice(0, 4))
    }
    if (second === undefined && sides.length === 1) {
      report.notes.push('Only one jar was analysed: pass compareJarPath to check clashes against another mod.')
    }

    const pairRows = conflicts.slice(0, 20).map((conflict) => [
      conflict.code,
      conflict.key,
      conflict.left.mixinClass,
      conflict.right.mixinClass,
      conflict.severity,
    ])

    report.data = {
      jars: sides.map((side) => ({
        jar: side.jar,
        loader: side.loader,
        modId: side.modId,
        configs: side.configs.length,
        mixinClasses: side.classes.length,
        hooks: side.hooks.length,
        unresolved: side.unresolved.length,
      })),
      conflicts: conflicts.map((conflict) => ({
        code: conflict.code,
        severity: conflict.severity,
        key: conflict.key,
        left: describe(conflict.left),
        right: describe(conflict.right),
        detail: conflict.detail,
      })),
      totalHooks,
      totalTargets,
      remapped,
      refmapPairs,
      refmap: sides.map((side) => ({ jar: side.jar, pairs: side.refmapPairs, remapped: side.remapped })),
      tables: [
        { title: 'Clashes', headers: ['code', 'target', 'left hook', 'right hook', 'severity'], rows: pairRows },
        {
          title: 'Targets touched by several hooks',
          headers: ['target', 'hooks'],
          rows: [...new Set(hooks.map((hook) => hook.target))]
            .map((target) => [target, String(hooks.filter((hook) => hook.target === target).length)])
            .filter((row) => Number(row[1]) > 1)
            .slice(0, 12),
        },
      ],
    }
    report.nextSteps.push('Run mode="callchain" on a clashing target to see which classes in this jar depend on the same method.')
    return finishReport(report)
  } finally {
    if (second !== undefined) await second.close()
  }
}