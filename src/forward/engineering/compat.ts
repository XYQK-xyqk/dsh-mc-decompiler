/**
 * `cross-platform-precheck` — the mistakes that only show up on one row of the
 * build matrix.
 *
 * Two kinds are worth checking statically: code that has leaked a loader into the
 * shared source set (it will not compile on the other loader at all), and API
 * usage that only exists on some Minecraft versions (it compiles on the version it
 * was written for and nowhere else). Both are read off imports and call shapes,
 * so the report says which target fails and why.
 */

import path from 'node:path'

import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { makeReport, type ModuleFinding, type ModuleReport } from '../../common/module.js'
import { profileFor, type ForwardTarget } from '../types.js'
import type { ForwardToolArgs } from '../schema.js'
import { engineeringContext, finding, finishEngineering, projectSources, targetSlug, type ProjectSource } from './shared.js'

interface CompatRule {
  id: string
  /** Matched against a single line of source. */
  match: RegExp
  message: string
  /** Why it breaks, and which side to move it to. */
  fix: string
  severity: 'error' | 'warning'
  /** Targets on which this is a problem. */
  applies: (mcVersion: string, javaVersion: 17 | 21 | 25) => boolean
}

function isPlatformSource(source: ProjectSource): boolean {
  const module = source.module ?? ''
  if (/^platforms[\\/]/i.test(module) || /^(?:forge|neoforge)(?:$|[-_.])/i.test(module)) return true
  return /platforms[\\/]|\/src\/main\/java\/.*\/(forge|neoforge)[\\/]/i.test(source.relative)
}

function versionAtLeast(version: string, floor: string): boolean {
  const a = version.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const b = floor.split('.').map((part) => Number.parseInt(part, 10) || 0)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index] ?? 0
    const right = b[index] ?? 0
    if (left !== right) return left > right
  }
  return true
}

const RULES: CompatRule[] = [
  {
    id: 'FORGE_LEAK',
    match: /^\s*import\s+(?:static\s+)?net\.minecraftforge\./,
    message: 'Forge class imported outside a Forge platform project',
    fix: 'Move the file into the Forge platform source set, or hide the call behind a loader-agnostic interface.',
    severity: 'error',
    applies: () => true,
  },
  {
    id: 'NEOFORGE_LEAK',
    match: /^\s*import\s+(?:static\s+)?net\.neoforged\./,
    message: 'NeoForge class imported outside a NeoForge platform project',
    fix: 'Move the file into the NeoForge platform source set, or hide the call behind a loader-agnostic interface.',
    severity: 'error',
    applies: () => true,
  },
  {
    id: 'RESOURCELOCATION_CTOR',
    match: /new\s+ResourceLocation\s*\(\s*[A-Za-z_"']/,
    message: '`new ResourceLocation(...)` no longer exists on 1.21+',
    fix: 'Use `ResourceLocation.fromNamespaceAndPath(namespace, path)` (or `parse`) for 1.21 and later.',
    severity: 'error',
    applies: (mcVersion) => versionAtLeast(mcVersion, '1.21'),
  },
  {
    id: 'SUBSCRIBE_EVENT_FORGE',
    match: /^\s*import\s+net\.minecraftforge\.eventbus\.api\.SubscribeEvent\s*;/,
    message: 'Forge-only `SubscribeEvent` import',
    fix: 'NeoForge uses `net.neoforged.bus.api.SubscribeEvent`; keep each behind its platform project.',
    severity: 'error',
    applies: () => true,
  },
  {
    id: 'EVENTBUS_SUBSCRIBER_ANNOTATION',
    match: /@Mod\.EventBusSubscriber\b/,
    message: '`@Mod.EventBusSubscriber` is Forge-only',
    fix: 'NeoForge spells it `@EventBusSubscriber` from `net.neoforged.fml.common`; split the class per platform.',
    severity: 'error',
    applies: () => true,
  },
  {
    id: 'MOD_LOADING_CONTEXT',
    match: /FMLJavaModLoadingContext\.get\s*\(\s*\)/,
    message: '`FMLJavaModLoadingContext.get()` was removed in NeoForge 1.20.5+',
    fix: 'Take the mod bus as a constructor parameter instead of reaching for a static context.',
    severity: 'error',
    applies: (mcVersion) => versionAtLeast(mcVersion, '1.20.5'),
  },
  {
    id: 'MINECRAFTFORGE_EVENT_BUS',
    match: /\bMinecraftForge\.EVENT_BUS\b/,
    message: '`MinecraftForge.EVENT_BUS` is Forge-only',
    fix: 'NeoForge exposes `NeoForge.EVENT_BUS`; keep the reference in the platform project.',
    severity: 'error',
    applies: () => true,
  },
  {
    id: 'JAVA_21_SYNTAX',
    match: /\bcase\s+[\w<>.]+\s+[\w$]+\s*->|^\s*sealed\s+(?:class|interface)\b/,
    message: 'Java 21 syntax (pattern switch / sealed types)',
    fix: 'Targets on Java 17 will not compile this; move it behind a Java 21 platform or rewrite with if/else.',
    severity: 'warning',
    applies: (_mcVersion, javaVersion) => javaVersion === 17,
  },
  {
    id: 'HARDCODED_MC_VERSION',
    match: /"(?:1\.(?:20|21)\.\d+)"\s*(?:\.equals|==|!=\s*)/,
    message: 'Minecraft version string compared in code',
    fix: 'Compare capabilities, not version strings; the string will be wrong on every other matrix row.',
    severity: 'warning',
    applies: () => true,
  },
  {
    id: 'REFLECTIVE_MC_CLASS',
    match: /Class\.forName\s*\(\s*"[^"]*net\.minecraft/,
    message: 'Reflective lookup of a Minecraft class',
    fix: 'Reflection on obfuscated/remapped names breaks on every version change; use a stable API if one exists.',
    severity: 'warning',
    applies: () => true,
  },
]

export async function runCrossPlatformPrecheck(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const context = await engineeringContext(args)
  const report = makeReport(
    'cross-platform-precheck',
    context.root,
    `${context.targets.length} target(s), ${RULES.length} rule(s)`,
    COPYRIGHT_NOTICE,
  )

  const sources = await projectSources(context.root, args.maxFiles, signal)
  if (sources.length === 0) {
    report.findings.push(
      finding('warning', 'COMPAT_NO_SOURCES',
        `no Java or Kotlin sources under the root module or its Gradle submodules (looked for src/main/java and src/main/kotlin in ${context.root} and <module>/src/main/{java,kotlin})`, {
        suggestion: 'Point `root` at a Gradle root or module directory that contains src/main/java or src/main/kotlin.',
      }),
    )
    report.summary = 'nothing to check'
    return finishEngineering(report, args)
  }

  const hits: Array<{ rule: CompatRule; source: ProjectSource; line: number; text: string; targets: ForwardTarget[] }> = []
  const perTarget = new Map<ForwardTarget, number>(context.targets.map((target) => [target, 0]))

  for (const source of sources) {
    if (signal?.aborted === true) break
    const lines = source.text.split(/\r?\n/)
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] as string
      for (const rule of RULES) {
        if (!rule.match.test(line)) continue
        const affected = context.targets.filter((target) => {
          const profile = profileFor(target)
          return rule.applies(profile.mcVersion, profile.javaVersion)
        })
        if (affected.length === 0) continue
        hits.push({ rule, source, line: index + 1, text: line.trim(), targets: affected })
      }
    }
  }

  // Only the platform-agnostic source set can be wrong for "every" target; a file
  // already inside a platform project is allowed to name its own loader.
  const sharedHits = hits.filter((hit) => !isPlatformSource(hit.source))
  for (const hit of sharedHits) {
    for (const target of hit.targets) perTarget.set(target, (perTarget.get(target) ?? 0) + 1)
  }
  const findings: ModuleFinding[] = sharedHits.slice(0, 60).map((hit) =>
    finding(hit.rule.severity, `COMPAT_${hit.rule.id}`, `${hit.rule.message} — fails on ${hit.targets.map(targetSlug).join(', ')}`, {
      file: hit.source.absolute,
      line: hit.line,
      suggestion: hit.rule.fix,
    }),
  )
  report.findings.push(...findings)

  for (const [target, count] of perTarget) {
    if (count === 0) continue
    report.findings.push(
      finding('info', 'COMPAT_TARGET_RISK', `${targetSlug(target)}: ${count} hit(s)`, {
        suggestion: 'Build this platform first; it is the one most likely to fail.',
      }),
    )
  }

  if (sharedHits.length === 0) {
    report.findings.push(
      finding('info', 'COMPAT_CLEAN', `no cross-platform hazard found across ${sources.length} file(s)`, {
        suggestion: 'Behaviour differences between versions still need a build per platform; this only rules out the static hazards.',
      }),
    )
  }

  const errors = sharedHits.filter((hit) => hit.rule.severity === 'error').length
  report.summary = `${sharedHits.length} hazard(s) (${errors} hard) across ${sources.length} file(s) and ${context.targets.length} target(s)`
  report.notes.push(
    'A file inside `platforms/<slug>/` or a platform-specific Gradle module (forge/neoforge) is allowed to name its own loader; only shared modules are checked for leaks.',
    'The API rules cover a handful of well-known removals, not the whole Minecraft surface: a clean result means "no known hazard", not "compiles everywhere".',
    'Behaviour is not modelled — a method that exists on both versions with different semantics will not be flagged.',
  )
  report.nextSteps.push('Build the platform with the highest risk count first.')
  report.nextSteps.push('Run `build-matrix` if `platforms/` does not exist yet; these rules assume that layout.')

  report.data = {
    tables: [
      {
        title: 'Hazards',
        headers: ['rule', 'file', 'line', 'fails on'],
        rows: sharedHits.slice(0, 40).map((hit) => [
          hit.rule.id,
          hit.source.relative,
          String(hit.line),
          hit.targets.map(targetSlug).join(', '),
        ]),
      },
      {
        title: 'Risk by target',
        headers: ['target', 'hits'],
        rows: context.targets.map((target) => [targetSlug(target), String(perTarget.get(target) ?? 0)]),
      },
    ],
    highlights: sharedHits.slice(0, 6).map((hit) => ({
      label: hit.rule.id,
      detail: `${hit.source.relative}:${hit.line} — ${hit.rule.fix}`,
      severity: hit.rule.severity,
    })),
    hazards: sharedHits.length,
    errors,
    targets: context.targets,
    perTarget: Object.fromEntries(context.targets.map((target) => [targetSlug(target), perTarget.get(target) ?? 0])),
  }
  return finishEngineering(report, args)
}
