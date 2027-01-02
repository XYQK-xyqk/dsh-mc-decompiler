/** Forward mod-development modes (`mc_mod_forward`, fifth tool). */

export const FORWARD_MODES = [
  'translate',
  'jei',
  'datapack',
  'config',
  'dependency-check',
  'update-check',
  'multiloader',
  'release-check',
  'registry-graph',
  'config-drift',
  'platform-wrapper',
  'semantic-migrate',
  'branch-tests',
  'perf-scan',
  'pack-optimize',
  'build-matrix',
  'ci-pipeline',
  'semver',
  'split-modules',
  'api-compat',
  'mkdocs',
  'refactor-patch',
  'cross-platform-precheck',
  'recipe-audit',
] as const

export type ForwardMode = (typeof FORWARD_MODES)[number]

export const FORWARD_MODE_SUMMARY: Record<ForwardMode, string> = {
  translate: 'complete and sync lang files across locales; import/export a translation table',
  jei: 'generate a JEI or EMI plugin class for the selected loader',
  datapack: 'generate loot table, advancement, predicate or dimension JSON',
  config: 'generate a ForgeConfigSpec / ModConfigSpec config plus a message-based screen',
  'dependency-check': 'flag dependency, loader and registration-id collisions before they bite',
  'update-check': 'generate a Modrinth or GitHub update-check service',
  multiloader: 'scaffold a shared Forge + NeoForge source set',
  'release-check': 'run the full release preflight and write a publish checklist',
  'registry-graph': 'draw what each registered object depends on, and flag isolated entries, reference cycles and missing models',
  'config-drift': 'compare the config keys the code declares with a sample TOML or docs table: missing, stale, default/range/type drift',
  'platform-wrapper': 'generate a loader-agnostic IPlatform seam plus one implementation and service file per loader',
  'semantic-migrate': 'flag behaviour changes a rename cannot see, each with why it breaks and the refactor plan',
  'branch-tests': 'derive boundary JUnit cases from real branches and call the method with them',
  'perf-scan': 'find main-thread IO, unguarded ticks, per-loop world queries and loop-time logging',
  'pack-optimize': 'losslessly re-deflate textures, find duplicates and report jar-size decisions',
  'build-matrix': 'generate a multi-version × multi-loader Gradle matrix and wire per-platform source sets',
  'ci-pipeline': 'generate a GitHub Actions or GitLab CI pipeline: build matrix, tests, artifact upload and caches',
  semver: 'recommend the next SemVer bump from the change footprint and flag version conflicts across files',
  'split-modules': 'propose a submodule split for a monolith and generate settings.gradle plus per-module build scripts',
  'api-compat': 'diff the public API of two source trees and list the breaking changes',
  mkdocs: 'turn Javadoc into a MkDocs site skeleton with mkdocs.yml and per-package pages',
  'refactor-patch': 'turn audit findings into reviewable refactor suggestions with unified-diff hunks, rewriting the decidable lines with patchMode autofix',
  'cross-platform-precheck': 'flag logic that is likely to break on some matrix targets: loader leaks, moved APIs, Java level',
  'recipe-audit': 'check every recipe JSON against the selected target: pre-1.20.5 fields, folder renaming, unknown ids and tags, and minecraft: ids — in recipes, in item/block/entity_type/enchantment tag files, and in data-driven potion effect ids — against a vanilla snapshot',
}

/** Modes owned by the engineering module; `enableEngineering` gates them. */
export const ENGINEERING_MODES = [
  'build-matrix',
  'ci-pipeline',
  'semver',
  'split-modules',
  'api-compat',
  'mkdocs',
  'refactor-patch',
  'cross-platform-precheck',
] as const

export function isEngineeringMode(mode: ForwardMode): boolean {
  return (ENGINEERING_MODES as readonly string[]).includes(mode)
}

/** Supported generation targets; kept narrow on purpose — every entry is a shape this module models. */
export const FORWARD_TARGETS = [
  'forge 1.20.1',
  'neoforge 1.20.4',
  'neoforge 1.20.6',
  'neoforge 1.21.1',
  'neoforge 1.21.4',
  'neoforge 1.21.11',
  'fabric 1.20.1',
  'fabric 1.21.1',
  'fabric 1.21.4',
  'neoforge 26.1',
  'fabric 26.1',
] as const

export type ForwardTarget = (typeof FORWARD_TARGETS)[number]

export const FORWARD_LOADERS = ['forge', 'neoforge', 'fabric'] as const

export type ForwardLoader = (typeof FORWARD_LOADERS)[number]

/** Result of suggesting a supported forward target without changing the caller's target. */
export interface ForwardTargetSuggestion {
  /** Whether `loader` appears in at least one FORWARD_TARGETS entry. */
  knownLoader: boolean
  /** Same-loader targets when the loader is known, otherwise every FORWARD_TARGETS entry. */
  choices: readonly ForwardTarget[]
  /** Nearest same-loader target by dotted numeric distance, or null when it cannot be inferred. */
  nearest: ForwardTarget | null
}

interface ParsedForwardTarget {
  target: ForwardTarget
  loader: string
  version: readonly number[]
}

function parseDottedVersion(value: string): readonly number[] | null {
  const trimmed = value.trim()
  if (!/^\d+(?:\.\d+)*$/.test(trimmed)) return null
  return trimmed.split('.').map((part) => Number.parseInt(part, 10))
}

const PARSED_FORWARD_TARGETS: readonly ParsedForwardTarget[] = FORWARD_TARGETS.map((target) => {
  const separator = target.indexOf(' ')
  return {
    target,
    loader: target.slice(0, separator),
    version: parseDottedVersion(target.slice(separator + 1)) ?? [],
  }
})

function versionDistance(left: readonly number[], right: readonly number[]): readonly number[] {
  const length = Math.max(left.length, right.length)
  const distance: number[] = []
  for (let index = 0; index < length; index += 1) {
    distance.push(Math.abs((left[index] ?? 0) - (right[index] ?? 0)))
  }
  return distance
}

function compareVersionDistance(left: readonly number[], right: readonly number[]): number {
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/**
 * Suggest the closest supported forward target for a probed loader/version pair.
 * Pure: it only reads FORWARD_TARGETS and never rewrites the probe or widens the table.
 * Same-era candidates (for example 26.x for 26.x) win over a closer numeric neighbour
 * from another era; ties keep FORWARD_TARGETS order.
 */
export function suggestForwardTarget(loader: string | null, mcVersion: string | null): ForwardTargetSuggestion {
  const normalizedLoader = loader?.trim().toLowerCase() ?? ''
  const sameLoader = PARSED_FORWARD_TARGETS.filter((entry) => entry.loader === normalizedLoader)
  if (sameLoader.length === 0) {
    return { knownLoader: false, choices: [...FORWARD_TARGETS], nearest: null }
  }
  const choices = sameLoader.map((entry) => entry.target)
  const wanted = mcVersion === null ? null : parseDottedVersion(mcVersion)
  if (wanted === null) return { knownLoader: true, choices, nearest: null }
  const sameEra = sameLoader.filter((entry) => entry.version[0] === wanted[0])
  const pool = sameEra.length > 0 ? sameEra : sameLoader
  let best = pool[0]
  if (best === undefined) return { knownLoader: true, choices, nearest: null }
  let bestDistance = versionDistance(best.version, wanted)
  for (const entry of pool.slice(1)) {
    const distance = versionDistance(entry.version, wanted)
    if (compareVersionDistance(distance, bestDistance) < 0) {
      best = entry
      bestDistance = distance
    }
  }
  return { knownLoader: true, choices, nearest: best.target }
}

/** Which Gradle plugin shape a platform project gets. */
export type ForwardGradleDsl = 'forgegradle' | 'userdev' | 'moddev' | 'loom'

export interface TargetProfile {
  target: ForwardTarget
  loader: ForwardLoader
  mcVersion: string
  javaVersion: 17 | 21 | 25
  /** Package of the loader's event bus / mod entry interfaces. */
  modAnnotation: 'Mod' | 'ModEventBus'
  /** `Mod` for Forge / NeoForge, `ModInitializer` for Fabric. */
  entrypoint: 'Mod' | 'ModInitializer'
  gradleDsl: ForwardGradleDsl
  /** Minecraft 26.x-era artifacts ship unobfuscated: no mapping table is involved. */
  obfuscated: boolean
  /** Gradle plugin id / version pinned for the build-matrix platform script. */
  gradlePluginId?: string
  gradlePluginVersion?: string
  /** Loader artifact version pinned for the build-matrix platform script. */
  loaderVersion?: string
  /** Fabric API version pinned for the build-matrix platform script (Fabric only). */
  fabricApiVersion?: string
  /** Gradle wrapper version the toolchain requires (26.1+). */
  gradleWrapperVersion?: string
}

const PROFILES: Record<ForwardTarget, TargetProfile> = {
  'forge 1.20.1': { target: 'forge 1.20.1', loader: 'forge', mcVersion: '1.20.1', javaVersion: 17, modAnnotation: 'Mod', entrypoint: 'Mod', gradleDsl: 'forgegradle', obfuscated: true },
  'neoforge 1.20.4': { target: 'neoforge 1.20.4', loader: 'neoforge', mcVersion: '1.20.4', javaVersion: 17, modAnnotation: 'Mod', entrypoint: 'Mod', gradleDsl: 'userdev', obfuscated: true },
  'neoforge 1.20.6': { target: 'neoforge 1.20.6', loader: 'neoforge', mcVersion: '1.20.6', javaVersion: 21, modAnnotation: 'Mod', entrypoint: 'Mod', gradleDsl: 'userdev', obfuscated: true },
  'neoforge 1.21.1': { target: 'neoforge 1.21.1', loader: 'neoforge', mcVersion: '1.21.1', javaVersion: 21, modAnnotation: 'Mod', entrypoint: 'Mod', gradleDsl: 'moddev', obfuscated: true },
  'neoforge 1.21.4': { target: 'neoforge 1.21.4', loader: 'neoforge', mcVersion: '1.21.4', javaVersion: 21, modAnnotation: 'Mod', entrypoint: 'Mod', gradleDsl: 'moddev', obfuscated: true },
  'neoforge 1.21.11': { target: 'neoforge 1.21.11', loader: 'neoforge', mcVersion: '1.21.11', javaVersion: 21, modAnnotation: 'Mod', entrypoint: 'Mod', gradleDsl: 'moddev', obfuscated: true },
  'fabric 1.20.1': { target: 'fabric 1.20.1', loader: 'fabric', mcVersion: '1.20.1', javaVersion: 17, modAnnotation: 'ModEventBus', entrypoint: 'ModInitializer', gradleDsl: 'loom', obfuscated: true },
  'fabric 1.21.1': { target: 'fabric 1.21.1', loader: 'fabric', mcVersion: '1.21.1', javaVersion: 21, modAnnotation: 'ModEventBus', entrypoint: 'ModInitializer', gradleDsl: 'loom', obfuscated: true },
  'fabric 1.21.4': { target: 'fabric 1.21.4', loader: 'fabric', mcVersion: '1.21.4', javaVersion: 21, modAnnotation: 'ModEventBus', entrypoint: 'ModInitializer', gradleDsl: 'loom', obfuscated: true },
  'neoforge 26.1': { target: 'neoforge 26.1', loader: 'neoforge', mcVersion: '26.1', javaVersion: 25, modAnnotation: 'Mod', entrypoint: 'Mod', gradleDsl: 'moddev', obfuscated: false, gradlePluginId: 'net.neoforged.moddev', gradlePluginVersion: '2.0.148', loaderVersion: '26.1.0', gradleWrapperVersion: '9.4.0' },
  'fabric 26.1': { target: 'fabric 26.1', loader: 'fabric', mcVersion: '26.1', javaVersion: 25, modAnnotation: 'ModEventBus', entrypoint: 'ModInitializer', gradleDsl: 'loom', obfuscated: false, gradlePluginId: 'net.fabricmc.fabric-loom', gradlePluginVersion: '1.15-SNAPSHOT', loaderVersion: '0.18.4', fabricApiVersion: '0.144.1+26.1', gradleWrapperVersion: '9.4.0' },
}

export function profileFor(target: ForwardTarget): TargetProfile {
  return PROFILES[target]
}

/** `1.21` and later moved to singular datapack folders (`recipe`, `tags/block`). */
export function usesSingularFolders(mcVersion: string): boolean {
  const parts = mcVersion.split('.')
  /* 26.1 and later are named `year.minor`, so the first number is the era. */
  if (Number.parseInt(parts[0] ?? '0', 10) >= 26) return true
  return Number.parseInt(parts[1] ?? '0', 10) >= 21
}
