/**
 * Supported authoring targets.
 *
 * This module is deliberately separate from the decompiler pipeline: it only
 * knows Forge / NeoForge project shapes and the API eras we can generate code
 * for. Anything outside the table is refused instead of guessed, because a
 * "close enough" template that mixes 1.20.1 and 1.21.1 imports is worse than a
 * clear error.
 */

export type AuthorLoader = 'forge' | 'neoforge'

export interface ModTarget {
  loader: AuthorLoader
  /** Exact Minecraft version this target was written for. */
  mcVersion: string
  /** Java language level required by that Minecraft version. */
  javaVersion: number
  /** Loader artifact version used in build.gradle / mods.toml. */
  loaderVersion: string
  /** Gradle plugin id and version. */
  gradlePluginId: string
  gradlePluginVersion: string
  /** Metadata file the loader reads. */
  tomlFile: string
  /** `modLoader` value inside that metadata file. */
  modLoader: string
  /** `loaderVersion` range inside that metadata file. */
  loaderVersionRange: string
  /** NeoForge 1.20.5+ replaced RegistryObject with DeferredHolder. */
  usesDeferredHolder: boolean
  /** 1.21+ removed the public ResourceLocation constructor. */
  resourceLocationFactory: boolean
  /** Event bus / registration packages differ between the two loaders. */
  registryPackage: string
  eventPackage: string
  configType: 'ForgeConfigSpec' | 'ModConfigSpec'
  /** Short human sentence, also embedded in generated files. */
  label: string
  notes: string[]
}

const TARGETS: ModTarget[] = [
  {
    loader: 'forge',
    mcVersion: '1.20.1',
    javaVersion: 17,
    loaderVersion: '47.4.28',
    gradlePluginId: 'net.minecraftforge.gradle',
    gradlePluginVersion: '[6.0,6.2)',
    tomlFile: 'META-INF/mods.toml',
    modLoader: 'javafml',
    loaderVersionRange: '[47,)',
    usesDeferredHolder: false,
    resourceLocationFactory: false,
    registryPackage: 'net.minecraftforge.registries',
    eventPackage: 'net.minecraftforge.eventbus.api',
    configType: 'ForgeConfigSpec',
    label: 'Forge 1.20.1 (Java 17)',
    notes: [
      'Uses ForgeGradle 6 and the Forge 47.4.x line (47.4.28).',
      'ResourceLocation is still constructed with `new ResourceLocation(ns, path)`.',
      'Registry entries are wrapped in `RegistryObject`.',
    ],
  },
  {
    loader: 'neoforge',
    mcVersion: '1.20.4',
    javaVersion: 17,
    loaderVersion: '20.4.237',
    gradlePluginId: 'net.neoforged.gradle.userdev',
    gradlePluginVersion: '7.0.85',
    tomlFile: 'META-INF/neoforge.mods.toml',
    modLoader: 'javafml',
    loaderVersionRange: '[20.4,)',
    usesDeferredHolder: true,
    resourceLocationFactory: false,
    registryPackage: 'net.neoforged.neoforge.registries',
    eventPackage: 'net.neoforged.bus.api',
    configType: 'ModConfigSpec',
    label: 'NeoForge 1.20.4 (Java 17)',
    notes: [
      'NeoGradle userdev 7.x, NeoForge 20.4.x line.',
      'DeferredRegister moved to `net.neoforged.neoforge.registries`; `DeferredHolder` replaces `RegistryObject`.',
      'Config uses `ModConfigSpec` instead of `ForgeConfigSpec`.',
    ],
  },
  {
    loader: 'neoforge',
    mcVersion: '1.20.6',
    javaVersion: 21,
    loaderVersion: '20.6.119',
    gradlePluginId: 'net.neoforged.gradle.userdev',
    gradlePluginVersion: '7.0.145',
    tomlFile: 'META-INF/neoforge.mods.toml',
    modLoader: 'javafml',
    loaderVersionRange: '[20.6,)',
    usesDeferredHolder: true,
    resourceLocationFactory: true,
    registryPackage: 'net.neoforged.neoforge.registries',
    eventPackage: 'net.neoforged.bus.api',
    configType: 'ModConfigSpec',
    label: 'NeoForge 1.20.6 (Java 21)',
    notes: [
      'Java 21 toolchain is required starting with 1.20.5.',
      '`new ResourceLocation(...)` is gone; use `ResourceLocation.fromNamespaceAndPath(...)`.',
    ],
  },
  {
    loader: 'neoforge',
    mcVersion: '1.21.1',
    javaVersion: 21,
    loaderVersion: '21.1.217',
    gradlePluginId: 'net.neoforged.gradle.userdev',
    gradlePluginVersion: '7.0.171',
    tomlFile: 'META-INF/neoforge.mods.toml',
    modLoader: 'javafml',
    loaderVersionRange: '[21.1,)',
    usesDeferredHolder: true,
    resourceLocationFactory: true,
    registryPackage: 'net.neoforged.neoforge.registries',
    eventPackage: 'net.neoforged.bus.api',
    configType: 'ModConfigSpec',
    label: 'NeoForge 1.21.1 (Java 21)',
    notes: [
      'Java 21 toolchain, NeoGradle userdev 7.x.',
      '`ResourceLocation.fromNamespaceAndPath` is the only supported constructor path.',
      'Data pack folders use the singular `tags/block`, `tags/item` names from 1.21 on.',
    ],
  },
  {
    loader: 'neoforge',
    mcVersion: '1.21.11',
    javaVersion: 21,
    loaderVersion: '21.11.48',
    gradlePluginId: 'net.neoforged.gradle.userdev',
    gradlePluginVersion: '7.0.171',
    tomlFile: 'META-INF/neoforge.mods.toml',
    modLoader: 'javafml',
    loaderVersionRange: '[21.11,)',
    usesDeferredHolder: true,
    resourceLocationFactory: true,
    registryPackage: 'net.neoforged.neoforge.registries',
    eventPackage: 'net.neoforged.bus.api',
    configType: 'ModConfigSpec',
    label: 'NeoForge 1.21.11 (Java 21)',
    notes: [
      'NeoForge 21.11.x line (21.11.48); Java 21 toolchain.',
      'API shape matches 1.21.1 (`DeferredHolder`, `ResourceLocation.fromNamespaceAndPath`, singular tag folders).',
      'NeoGradle is pinned to 7.0.171 in the generated buildscript; bump it if your IDE asks for a newer userdev.',
    ],
  },
]

export const SUPPORTED_TARGETS: ReadonlyArray<Pick<ModTarget, 'loader' | 'mcVersion' | 'javaVersion' | 'label'>> = TARGETS.map(
  (target) => ({ loader: target.loader, mcVersion: target.mcVersion, javaVersion: target.javaVersion, label: target.label }),
)

export function resolveTarget(loader: string, mcVersion: string): ModTarget | undefined {
  return TARGETS.find((target) => target.loader === loader && target.mcVersion === mcVersion)
}

export function describeTarget(target: ModTarget): string {
  return `${target.label} — loader ${target.loaderVersion}, metadata ${target.tomlFile}`
}

export function supportedTargetsText(): string {
  return TARGETS.map((target) => `${target.loader} ${target.mcVersion} (Java ${target.javaVersion})`).join(', ')
}

/**
 * 1.21 renamed the data pack directories from plural to singular (`tags/blocks`
 * → `tags/block`, `recipes` → `recipe`, and so on). 1.20.5/1.20.6 still use the
 * plural names, which is why this gate is 1.21 and not the `fromNamespaceAndPath`
 * gate — the datapack rename and the ResourceLocation factory change landed in
 * different releases. `usesSingularFolders` in forward/types.ts uses the same
 * boundary; keep the two in step.
 */
export function usesSingularDataFolders(target: ModTarget): boolean {
  const parts = target.mcVersion.split('.')
  const major = Number.parseInt(parts[1] ?? '0', 10)
  return major >= 21
}

/** Plural → singular data pack directory names, gated on 1.21. */
export function dataFolder(target: ModTarget, plural: string): string {
  if (!usesSingularDataFolders(target)) return plural
  const singular: Record<string, string> = {
    recipes: 'recipe',
    advancements: 'advancement',
    loot_tables: 'loot_table',
    predicates: 'predicate',
    item_modifiers: 'item_modifier',
    structures: 'structure',
    functions: 'function',
    damage_types: 'damage_type',
    tags: 'tags',
  }
  return singular[plural] ?? plural
}

/** 1.21 renamed the data pack tag directories from plural to singular. */
export function tagFolder(target: ModTarget, kind: 'blocks' | 'items' | 'entity_types' | 'fluids'): string {
  const modern = usesSingularDataFolders(target)
  if (!modern) return kind
  switch (kind) {
    case 'blocks':
      return 'block'
    case 'items':
      return 'item'
    case 'entity_types':
      return 'entity_type'
    case 'fluids':
      return 'fluid'
  }
}
