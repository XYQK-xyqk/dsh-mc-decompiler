/**
 * Supported authoring targets.
 *
 * This module is deliberately separate from the decompiler pipeline: it only
 * knows Forge / NeoForge project shapes and the API eras we can generate code
 * for. Anything outside the table is refused instead of guessed, because a
 * "close enough" template that mixes 1.20.1 and 1.21.1 imports is worse than a
 * clear error.
 */

export type AuthorLoader = 'forge' | 'neoforge' | 'fabric'

/**
 * Which Gradle plugin shapes the project. `forgegradle` and `userdev` are the old
 * Forge / NeoForge lines; from NeoForge 1.21.1 on, ModDevGradle (`moddev`) is the
 * supported plugin; Fabric always uses `loom`.
 */
export type GradleDsl = 'forgegradle' | 'userdev' | 'moddev' | 'loom'

export interface ModTarget {
  loader: AuthorLoader
  /** Exact Minecraft version this target was written for. */
  mcVersion: string
  /** Java language level required by that Minecraft version. */
  javaVersion: number
  /** Loader artifact version used in build.gradle / mods.toml. */
  loaderVersion: string
  /** Fabric API version pinned in gradle.properties (Fabric targets only). */
  fabricApiVersion?: string
  /** Gradle wrapper version written into the scaffold, when the toolchain requires one. */
  gradleWrapperVersion?: string
  /** Gradle plugin id and version. */
  gradlePluginId: string
  gradlePluginVersion: string
  /** Which build script shape this target uses (see `GradleDsl`). */
  gradleDsl: GradleDsl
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
  configType: 'ForgeConfigSpec' | 'ModConfigSpec' | 'none'
  /**
   * Whether the shipped jar is obfuscated and therefore needs a mapping table.
   * Minecraft 26.x-era artifacts ship unobfuscated, so the answer is no.
   */
  obfuscated: boolean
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
    gradleDsl: 'forgegradle',
    tomlFile: 'META-INF/mods.toml',
    modLoader: 'javafml',
    loaderVersionRange: '[47,)',
    usesDeferredHolder: false,
    resourceLocationFactory: false,
    registryPackage: 'net.minecraftforge.registries',
    eventPackage: 'net.minecraftforge.eventbus.api',
    configType: 'ForgeConfigSpec',
    obfuscated: true,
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
    gradleDsl: 'userdev',
    tomlFile: 'META-INF/neoforge.mods.toml',
    modLoader: 'javafml',
    loaderVersionRange: '[20.4,)',
    usesDeferredHolder: true,
    resourceLocationFactory: false,
    registryPackage: 'net.neoforged.neoforge.registries',
    eventPackage: 'net.neoforged.bus.api',
    configType: 'ModConfigSpec',
    obfuscated: true,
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
    gradleDsl: 'userdev',
    tomlFile: 'META-INF/neoforge.mods.toml',
    modLoader: 'javafml',
    loaderVersionRange: '[20.6,)',
    usesDeferredHolder: true,
    resourceLocationFactory: true,
    registryPackage: 'net.neoforged.neoforge.registries',
    eventPackage: 'net.neoforged.bus.api',
    configType: 'ModConfigSpec',
    obfuscated: true,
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
    gradlePluginId: 'net.neoforged.moddev',
    gradlePluginVersion: '2.0.78',
    gradleDsl: 'moddev',
    tomlFile: 'META-INF/neoforge.mods.toml',
    modLoader: 'javafml',
    loaderVersionRange: '[21.1,)',
    usesDeferredHolder: true,
    resourceLocationFactory: true,
    registryPackage: 'net.neoforged.neoforge.registries',
    eventPackage: 'net.neoforged.bus.api',
    configType: 'ModConfigSpec',
    obfuscated: true,
    label: 'NeoForge 1.21.1 (Java 21)',
    notes: [
      'Java 21 toolchain, ModDevGradle (net.neoforged.moddev) since 1.21.1.',
      '`ResourceLocation.fromNamespaceAndPath` is the only supported constructor path.',
      'Data pack folders use the singular `tags/block`, `tags/item` names from 1.21 on.',
    ],
  },
  {
    loader: 'neoforge',
    mcVersion: '1.21.11',
    javaVersion: 21,
    loaderVersion: '21.11.48',
    gradlePluginId: 'net.neoforged.moddev',
    gradlePluginVersion: '2.0.78',
    gradleDsl: 'moddev',
    tomlFile: 'META-INF/neoforge.mods.toml',
    modLoader: 'javafml',
    loaderVersionRange: '[21.11,)',
    usesDeferredHolder: true,
    resourceLocationFactory: true,
    registryPackage: 'net.neoforged.neoforge.registries',
    eventPackage: 'net.neoforged.bus.api',
    configType: 'ModConfigSpec',
    obfuscated: true,
    label: 'NeoForge 1.21.11 (Java 21)',
    notes: [
      'NeoForge 21.11.x line (21.11.48); Java 21 toolchain.',
      'API shape matches 1.21.1 (`DeferredHolder`, `ResourceLocation.fromNamespaceAndPath`, singular tag folders).',
      'ModDevGradle is pinned to 2.0.78 in the generated buildscript; bump it if your IDE asks for a newer plugin.',
    ],
  },
  {
    loader: 'neoforge',
    mcVersion: '1.21.4',
    javaVersion: 21,
    loaderVersion: '21.4.121',
    gradlePluginId: 'net.neoforged.moddev',
    gradlePluginVersion: '2.0.78',
    gradleDsl: 'moddev',
    tomlFile: 'META-INF/neoforge.mods.toml',
    modLoader: 'javafml',
    loaderVersionRange: '[21.4,)',
    usesDeferredHolder: true,
    resourceLocationFactory: true,
    registryPackage: 'net.neoforged.neoforge.registries',
    eventPackage: 'net.neoforged.bus.api',
    configType: 'ModConfigSpec',
    obfuscated: true,
    label: 'NeoForge 1.21.4 (Java 21)',
    notes: [
      'ModDevGradle (net.neoforged.moddev) 2.x; Java 21 toolchain.',
      'API shape matches 1.21.1 (`DeferredHolder`, `ResourceLocation.fromNamespaceAndPath`, singular tag folders).',
    ],
  },
  {
    loader: 'fabric',
    mcVersion: '1.20.1',
    javaVersion: 17,
    loaderVersion: '0.16.10',
    gradlePluginId: 'fabric-loom',
    gradlePluginVersion: '1.9.2',
    gradleDsl: 'loom',
    tomlFile: 'fabric.mod.json',
    modLoader: 'fabric',
    loaderVersionRange: '[0.16,)',
    usesDeferredHolder: false,
    resourceLocationFactory: false,
    registryPackage: 'net.minecraft.core.registries.Registries',
    eventPackage: 'net.fabricmc.fabric.api.event',
    configType: 'none',
    obfuscated: true,
    label: 'Fabric 1.20.1 (Java 17)',
    notes: [
      'Fabric Loom with the `fabric-loom` plugin and `fabric.mod.json` metadata.',
      'Registration has no DeferredRegister equivalent in the loader itself: entries are registered eagerly with `Registry.register`, and the Fabric API supplies the event, networking and datagen hooks.',
      '`new ResourceLocation(ns, path)` is still the constructor on 1.20.1.',
    ],
  },
  {
    loader: 'fabric',
    mcVersion: '1.21.1',
    javaVersion: 21,
    loaderVersion: '0.16.10',
    gradlePluginId: 'fabric-loom',
    gradlePluginVersion: '1.9.2',
    gradleDsl: 'loom',
    tomlFile: 'fabric.mod.json',
    modLoader: 'fabric',
    loaderVersionRange: '[0.16,)',
    usesDeferredHolder: false,
    resourceLocationFactory: true,
    registryPackage: 'net.minecraft.core.registries.Registries',
    eventPackage: 'net.fabricmc.fabric.api.event',
    configType: 'none',
    obfuscated: true,
    label: 'Fabric 1.21.1 (Java 21)',
    notes: [
      'Java 21 toolchain; `ResourceLocation.fromNamespaceAndPath(...)` replaces the constructor.',
      'Data pack folders use the singular `tags/block`, `tags/item` names from 1.21 on.',
    ],
  },
  {
    loader: 'fabric',
    mcVersion: '1.21.4',
    javaVersion: 21,
    loaderVersion: '0.16.10',
    gradlePluginId: 'fabric-loom',
    gradlePluginVersion: '1.10.1',
    gradleDsl: 'loom',
    tomlFile: 'fabric.mod.json',
    modLoader: 'fabric',
    loaderVersionRange: '[0.16,)',
    usesDeferredHolder: false,
    resourceLocationFactory: true,
    registryPackage: 'net.minecraft.core.registries.Registries',
    eventPackage: 'net.fabricmc.fabric.api.event',
    configType: 'none',
    obfuscated: true,
    label: 'Fabric 1.21.4 (Java 21)',
    notes: [
      'Java 21 toolchain; item components replace the old NBT item tags in this era.',
    ],
  },
  {
    loader: 'neoforge',
    mcVersion: '26.1',
    javaVersion: 25,
    loaderVersion: '26.1.0',
    gradlePluginId: 'net.neoforged.moddev',
    gradlePluginVersion: '2.0.148',
    gradleWrapperVersion: '9.4.0',
    gradleDsl: 'moddev',
    tomlFile: 'META-INF/neoforge.mods.toml',
    modLoader: 'javafml',
    loaderVersionRange: '[26.1,)',
    usesDeferredHolder: true,
    resourceLocationFactory: true,
    registryPackage: 'net.neoforged.neoforge.registries',
    eventPackage: 'net.neoforged.bus.api',
    configType: 'ModConfigSpec',
    obfuscated: false,
    label: 'NeoForge 26.1 (Java 25, unobfuscated)',
    notes: [
      'Minecraft 26.1 is the first era whose artifacts ship unobfuscated: class names are already readable and no mapping table exists or is needed.',
      'ModDevGradle (net.neoforged.moddev) 2.0.148 is the official MDK-26.1-ModDevGradle plugin; `mods.toml` is `neoforge.mods.toml` and Java 25 is the required toolchain.',
      'The toolchain is Java 25 and the Gradle wrapper is pinned to 9.4.0.',
    ],
  },
  {
    loader: 'fabric',
    mcVersion: '26.1',
    javaVersion: 25,
    loaderVersion: '0.18.4',
    fabricApiVersion: '0.144.1+26.1',
    gradleWrapperVersion: '9.4.0',
    gradlePluginId: 'net.fabricmc.fabric-loom',
    gradlePluginVersion: '1.15-SNAPSHOT',
    gradleDsl: 'loom',
    tomlFile: 'fabric.mod.json',
    modLoader: 'fabric',
    loaderVersionRange: '[0.18,)',
    usesDeferredHolder: false,
    resourceLocationFactory: true,
    registryPackage: 'net.minecraft.core.registries.Registries',
    eventPackage: 'net.fabricmc.fabric.api.event',
    configType: 'none',
    obfuscated: false,
    label: 'Fabric 26.1 (Java 25, unobfuscated)',
    notes: [
      'Minecraft 26.1 ships unobfuscated, so Loom (`net.fabricmc.fabric-loom` 1.15-SNAPSHOT) needs no intermediary/yarn mapping step and the decompiler needs no mapping table for it.',
      'Registration stays eager (`Registry.register`); the Fabric API supplies the event and datagen hooks.',
      'Fabric Loader 0.18.4, Fabric API 0.144.1+26.1, Java 25 toolchain and Gradle wrapper 9.4.0; the build uses standard `implementation` and the `jar` task (no `modImplementation`, no `remapJar`).',
    ],
  },
]

export const SUPPORTED_TARGETS: ReadonlyArray<Pick<ModTarget, 'loader' | 'mcVersion' | 'javaVersion' | 'label'>> = TARGETS.map(
  (target) => ({ loader: target.loader, mcVersion: target.mcVersion, javaVersion: target.javaVersion, label: target.label }),
)

/** Fabric has a different registration and event model, so several generators branch on this. */
export function isFabric(target: ModTarget): boolean {
  return target.loader === 'fabric'
}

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
  const year = Number.parseInt(parts[0] ?? '0', 10)
  /* From 26.1 on the version string is `year.minor`, so the first number is the era. */
  if (year >= 26) return true
  const minor = Number.parseInt(parts[1] ?? '0', 10)
  return minor >= 21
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
