/**
 * `build-matrix` — generate a multi-version × multi-loader Gradle build.
 *
 * The generated layout keeps every loader-free class in `:common` and puts the
 * loader-specific entry point, resources and dependencies in one project per
 * target under `platforms/`. That is the shape most large mods converge on, and
 * it is the only shape where a single `./gradlew build` can produce one jar per
 * platform without duplicated source trees.
 */

import path from 'node:path'

import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { makeReport, type ModuleReport } from '../../common/module.js'
import { profileFor, type ForwardTarget } from '../types.js'
import type { ForwardToolArgs } from '../schema.js'
import { packageToPath, writeGenerated } from '../util.js'
import { engineeringContext, finding, finishEngineering, gradleString, targetSlug } from './shared.js'

export async function runBuildMatrix(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const context = await engineeringContext(args)
  const report = makeReport(
    'build-matrix',
    context.root,
    `${context.targets.length} platform project(s) across ${new Set(context.targets.map((target) => profileFor(target).loader)).size} loader(s)`,
    COPYRIGHT_NOTICE,
  )

  if (signal?.aborted === true) return finishEngineering(report, args)

  const duplicates = args.targets.length - context.targets.length
  if (duplicates > 0) {
    report.findings.push(
      finding('warning', 'MATRIX_TARGET_DUPLICATE', `${duplicates} duplicate target(s) were collapsed into one project each`, {
        suggestion: 'Pass each loader × version pair once; duplicates would otherwise include the same directory twice.',
      }),
    )
  }
  if (context.guessedModId) {
    report.findings.push(
      finding('info', 'MATRIX_GUESSED_MOD_ID', `mod id was not found in metadata; using "${context.modId}"`, {
        suggestion: 'Write `mod_id` into gradle.properties so every generated file agrees on the id.',
      }),
    )
  }
  if (context.loader === undefined) {
    report.findings.push(
      finding('info', 'MATRIX_NO_LOADER', 'the project does not declare a loader yet; the matrix will be the source of truth', {
        suggestion: 'Once the matrix exists, build each platform project instead of the root.',
      }),
    )
  }

  const write = async (absolute: string, text: string): Promise<void> => {
    const file = await writeGenerated(absolute, text, { dryRun: args.dryRun, overwrite: args.overwrite })
    report.files.push(file)
    if (file.action === 'skipped' && args.dryRun !== true) {
      report.findings.push(
        finding('warning', 'MATRIX_SKIPPED_EXISTING', `existing file left alone: ${file.path}`, {
          file: file.path,
          suggestion: 'Pass `overwrite: true` to replace generated build scripts, or move local edits out of the way.',
        }),
      )
    }
  }

  const slugs = context.targets.map((target) => targetSlug(target))
  const commonJava = Math.max(21, ...context.targets.map((target) => profileFor(target).javaVersion))
  await write(path.join(context.root, 'settings.gradle.kts'), settingsScript(context.modId, slugs))
  await write(path.join(context.root, 'build.gradle.kts'), rootScript(context.modId, context.pkg))
  const wrapperVersion = context.targets
    .map((target) => profileFor(target).gradleWrapperVersion)
    .filter((version): version is string => typeof version === 'string')
    .sort()
    .at(-1)
  if (wrapperVersion !== undefined) {
    await write(path.join(context.root, 'gradle', 'wrapper', 'gradle-wrapper.properties'), wrapperProperties(wrapperVersion))
  }
  await write(path.join(context.root, 'common', 'build.gradle.kts'), commonScript(context.modId, commonJava))
  await write(
    path.join(context.root, 'common', 'src', 'main', 'java', packageToPath(context.pkg), 'package-info.java'),
    packageInfo(
      context.pkg,
      'Loader-free code. Nothing in this source set may import a loader or Minecraft class;',
      'platform projects depend on it, and a single leaked import breaks every platform at once.',
    ),
  )

  for (const target of context.targets) {
    const slug = targetSlug(target)
    const platformRoot = path.join(context.root, 'platforms', slug)
    const profile = profileFor(target)
    if (profile.loader === 'neoforge' && !isNeoForgePinned(profile.mcVersion)) {
      report.findings.push(
        finding('warning', 'MATRIX_UNPINNED_LOADER', `no NeoForge version is pinned for ${profile.mcVersion}; the script borrows the newest known one`, {
          file: `platforms/${slug}/build.gradle.kts`,
          suggestion: 'Check the NeoForge version list and add the pair to NEOFORGE_PLUGIN / NEOFORGE_LOADER in src/forward/engineering/matrix.ts.',
        }),
      )
    }
    await write(path.join(platformRoot, 'build.gradle.kts'), platformScript(target, context.pkg, context.modId))
    await write(
      path.join(platformRoot, 'src', 'main', 'java', packageToPath(context.pkg), 'package-info.java'),
      packageInfo(
        context.pkg,
        `Loader-specific code for ${target}.`,
        'Keep this set to the entry point, events and anything that names a loader type directly.',
      ),
    )
  }

  report.summary = `${context.targets.length} platform project(s), 1 common project, ${report.files.length} file(s) ${args.dryRun ? 'planned' : 'written'}`
  report.notes.push(
    'The matrix keeps shared code in `:common` and one project per platform under `platforms/<mcVersion>-<loader>`.',
    'Loader and Minecraft versions in the generated platform scripts are placeholders — pin the ones your project actually builds against.',
    '`./gradlew build` builds every platform; `./gradlew :platforms:<slug>:build` builds one.',
    'Move the current `src/main/java` tree into `common/src/main/java`, then keep only loader wiring in each platform project.',
  )
  if (args.dryRun) {
    report.notes.push('dryRun is on: nothing was written. Pass `dryRun: false` once the plan looks right.')
  }
  report.nextSteps.push(
    'Run `ci-pipeline` to generate a workflow that builds every platform in the matrix.',
    'Run `split-modules` when `common` grows too large for one source set.',
  )

  report.data = {
    mermaid: matrixMermaid(context.targets, context.modId),
    tables: [
      {
        title: 'Platforms',
        headers: ['target', 'project', 'java', 'source set'],
        rows: context.targets.map((target) => {
          const profile = profileFor(target)
          return [target, `:platforms:${targetSlug(target)}`, String(profile.javaVersion), `platforms/${targetSlug(target)}/src/main/java`]
        }),
      },
    ],
    highlights: [
      { label: 'common', detail: `:common — ${packageToPath(context.pkg)}`, severity: 'info' },
      ...context.targets.map((target) => ({
        label: targetSlug(target),
        detail: `:platforms:${targetSlug(target)} depends on :common`,
        severity: 'info' as const,
      })),
    ],
    targets: context.targets,
    dryRun: args.dryRun,
    filesPlanned: report.files.length,
  }
  return finishEngineering(report, args)
}

function wrapperProperties(version: string): string {
  return `distributionBase=GRADLE_USER_HOME
distributionPath=wrapper/dists
distributionUrl=https\\://services.gradle.org/distributions/gradle-${version}-bin.zip
networkTimeout=10000
validateDistributionUrl=true
zipStoreBase=GRADLE_USER_HOME
zipStorePath=wrapper/dists
`
}

function settingsScript(modId: string, slugs: readonly string[]): string {
  const includes = [':common', ...slugs.map((slug) => `:platforms:${slug}`)]
    .map((entry) => `include("${entry}")`)
    .join('\n')
  return `// Generated by mc_mod_forward (build-matrix). Loader plugin versions are placeholders.
pluginManagement {
    repositories {
        gradlePluginPortal()
        maven("https://maven.neoforged.net/releases")
        maven("https://maven.minecraftforge.net/")
        mavenCentral()
    }
}

rootProject.name = "${gradleString(modId)}-matrix"

${includes}
`
}

function rootScript(modId: string, pkg: string): string {
  return `// Generated by mc_mod_forward (build-matrix). Loader plugin versions are placeholders.
plugins {
    java
}

allprojects {
    group = "${gradleString(pkg)}"
    version = providers.gradleProperty("mod_version").getOrElse("0.1.0")
}

subprojects {
    apply(plugin = "java")

    repositories {
        mavenCentral()
        maven("https://maven.neoforged.net/releases")
        maven("https://maven.minecraftforge.net/")
    }

    tasks.withType<JavaCompile>().configureEach {
        options.encoding = "UTF-8"
    }

    tasks.withType<Test>().configureEach {
        useJUnitPlatform()
    }
}

// The mod id every platform resource file must agree on.
extra["mod_id"] = "${gradleString(modId)}"
`
}

function commonScript(modId: string, javaVersion: number = 21): string {
  return `// Generated by mc_mod_forward (build-matrix).
// Loader-free code only: no Minecraft and no loader classes may be imported here.
plugins {
    java
}

java {
    toolchain.languageVersion.set(JavaLanguageVersion.of(${javaVersion}))
}

dependencies {
    testImplementation("org.junit.jupiter:junit-jupiter:5.10.2")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

tasks.processResources {
    // Every platform jar gets the shared assets; per-platform metadata lives in the platform project.
    inputs.property("mod_id", project.extra["mod_id"] ?: "${gradleString(modId)}")
}
`
}

function platformScript(target: ForwardTarget, _pkg: string, modId: string): string {
  const profile = profileFor(target)
  const slug = targetSlug(target)
  if (profile.loader === 'forge') {
    return `// Generated by mc_mod_forward (build-matrix) for ${target}.
// TODO: pin the loader plugin and Forge versions your project builds against.
plugins {
    id("net.minecraftforge.gradle") version "[6.0,6.2)"
}

val minecraftVersion = "${profile.mcVersion}"
val forgeVersion = "47.2.0"

java {
    toolchain.languageVersion.set(JavaLanguageVersion.of(${profile.javaVersion}))
}

minecraft {
    mappings("official", minecraftVersion)
}

dependencies {
    minecraft("net.minecraftforge:forge:\${minecraftVersion}-\${forgeVersion}")
    implementation(project(":common"))
}

tasks.jar {
    manifest {
        attributes(
            "Specification-Title" to "${gradleString(modId)}",
            "Implementation-Version" to project.version,
        )
    }
}

// Group: ${slug}
`
  }
  if (profile.gradleDsl === 'loom') {
    const loomPlugin = profile.gradlePluginId ?? 'fabric-loom'
    const loomVersion = profile.gradlePluginVersion ?? '1.9.2'
    const loaderVersion = profile.loaderVersion ?? '0.16.10'
    const fabricApiVersion = profile.fabricApiVersion ?? `0.110.0+${profile.mcVersion}`
    if (profile.obfuscated === false) {
      return `// Generated by mc_mod_forward (build-matrix) for ${target}.
// Unobfuscated era: Loom ${loomVersion}, Fabric Loader ${loaderVersion}, Fabric API ${fabricApiVersion}, Java ${profile.javaVersion}.
// Dependencies use standard implementation and the jar task ships the mod directly.
plugins {
    id("${loomPlugin}") version "${loomVersion}"
}

val loaderVersion = "${loaderVersion}"
val fabricApiVersion = "${fabricApiVersion}"

java {
    toolchain.languageVersion.set(JavaLanguageVersion.of(${profile.javaVersion}))
}

repositories {
    maven { url = uri("https://maven.fabricmc.net/") }
}

dependencies {
    implementation("net.fabricmc:fabric-loader:\${loaderVersion}")
    implementation("net.fabricmc.fabric-api:fabric-api:\${fabricApiVersion}")
    implementation(project(":common"))
}

tasks.jar {
    manifest {
        attributes(
            "Specification-Title" to "${gradleString(modId)}",
            "Implementation-Version" to project.version,
        )
    }
}

// Group: ${slug}
`
    }
    return `// Generated by mc_mod_forward (build-matrix) for ${target}.
// TODO: pin Loom, the loader and the Fabric API version your project builds against.
plugins {
    id("${loomPlugin}") version "${loomVersion}"
}

val minecraftVersion = "${profile.mcVersion}"
val loaderVersion = "${loaderVersion}"
val fabricApiVersion = "${fabricApiVersion}"

java {
    toolchain.languageVersion.set(JavaLanguageVersion.of(${profile.javaVersion}))
}

repositories {
    maven { url = uri("https://maven.fabricmc.net/") }
}

dependencies {
    minecraft("com.mojang:minecraft:\${minecraftVersion}")
    mappings("net.fabricmc:yarn:\${minecraftVersion}+build.1:v2")
    modImplementation("net.fabricmc:fabric-loader:\${loaderVersion}")
    modImplementation("net.fabricmc.fabric-api:fabric-api:\${fabricApiVersion}")
    implementation(project(":common"))
}

tasks.jar {
    manifest {
        attributes(
            "Specification-Title" to "${gradleString(modId)}",
            "Implementation-Version" to project.version,
        )
    }
}

// Group: ${slug}
`
  }
  const pluginVersion = profile.gradlePluginVersion ?? neoforgePluginFor(profile.mcVersion)
  const loaderVersion = profile.loaderVersion ?? neoforgeLoaderFor(profile.mcVersion)
  if (profile.gradleDsl === 'moddev') {
    return `// Generated by mc_mod_forward (build-matrix) for ${target}.
// ModDevGradle ${pluginVersion}, NeoForge ${loaderVersion}, Java ${profile.javaVersion}.
plugins {
    id("${profile.gradlePluginId ?? 'net.neoforged.moddev'}") version "${pluginVersion}"
}

neoForge {
    version = "${loaderVersion}"
}

java {
    toolchain.languageVersion.set(JavaLanguageVersion.of(${profile.javaVersion}))
}

dependencies {
    implementation(project(":common"))
}

tasks.jar {
    manifest {
        attributes(
            "Specification-Title" to "${gradleString(modId)}",
            "Implementation-Version" to project.version,
        )
    }
}

// Group: ${slug}
`
  }
  return `// Generated by mc_mod_forward (build-matrix) for ${target}.
// TODO: pin the loader plugin and NeoForge versions your project builds against.
plugins {
    id("net.neoforged.gradle.userdev") version "${pluginVersion}"
}

val minecraftVersion = "${profile.mcVersion}"
val neoForgeVersion = "${loaderVersion}"

java {
    toolchain.languageVersion.set(JavaLanguageVersion.of(${profile.javaVersion}))
}

dependencies {
    implementation("net.neoforged:neoforge:\${neoForgeVersion}")
    implementation(project(":common"))
}

tasks.jar {
    manifest {
        attributes(
            "Specification-Title" to "${gradleString(modId)}",
            "Implementation-Version" to project.version,
        )
    }
}

// Group: ${slug}
`
}

function packageInfo(pkg: string, first: string, second: string): string {
  return `/**
 * ${first}
 * ${second}
 */
package ${pkg};
`
}

/**
 * Pinned NeoForge Gradle plugin versions, keyed by Minecraft line.
 *
 * These are the values the generator stamped at authoring time; NeoForge ships a
 * new plugin with almost every Minecraft release, so a missing key is a signal to
 * check upstream rather than to guess. `neoforgeLoaderFor` falls back to the
 * newest pinned loader so the script still parses, and `runBuildMatrix` reports
 * the unpinned platform instead of hiding it.
 */
const NEOFORGE_PLUGIN: Record<string, string> = {
  '1.20.4': '7.0.100',
  '1.20.6': '7.0.100',
  '1.21.1': '2.0.78',
  '1.21.4': '2.0.78',
  '1.21.11': '2.0.78',
  '26.1': '2.0.148',
}

/** Pinned NeoForge loader versions, keyed by Minecraft version. */
const NEOFORGE_LOADER: Record<string, string> = {
  '1.20.4': '20.4.237',
  '1.20.6': '20.6.119',
  '1.21.1': '21.1.80',
  '1.21.4': '21.4.121',
  '1.21.11': '21.11.30',
  '26.1': '26.1.0',
}

function neoforgePluginFor(mcVersion: string): string {
  return NEOFORGE_PLUGIN[mcVersion] ?? NEOFORGE_PLUGIN['1.21.11']
}

function neoforgeLoaderFor(mcVersion: string): string {
  return NEOFORGE_LOADER[mcVersion] ?? NEOFORGE_LOADER['1.21.11']
}

/** True when both NeoForge coordinates for this version are pinned in the tables. */
export function isNeoForgePinned(mcVersion: string): boolean {
  return NEOFORGE_PLUGIN[mcVersion] !== undefined && NEOFORGE_LOADER[mcVersion] !== undefined
}

function matrixMermaid(targets: readonly ForwardTarget[], modId: string): string {
  const lines = ['graph TD', `  common["common (${modId})"]`]
  for (const target of targets) {
    const slug = targetSlug(target)
    lines.push(`  p_${slug.replace(/[^A-Za-z0-9]/g, '_')}["${target}"]`)
    lines.push(`  p_${slug.replace(/[^A-Za-z0-9]/g, '_')} --> common`)
  }
  return lines.join('\n')
}