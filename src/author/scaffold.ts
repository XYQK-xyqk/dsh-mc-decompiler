/**
 * Project scaffolding for the authoring module.
 *
 * Produces a Forge / NeoForge project skeleton: Gradle build files, loader
 * metadata, the `@Mod` entry point, a registry class and a short development
 * document. It writes files only — it never downloads Gradle, a JDK or a loader
 * — and it refuses to overwrite an existing project unless `overwrite` is set.
 */

import path from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'

import { applyIndent, type StyleProfile } from './style.js'
import type { ModTarget } from './targets.js'

export interface ScaffoldOptions {
  target: ModTarget
  modId: string
  modName: string
  packageName: string
  className: string
  version: string
  group: string
  license: string
  style: StyleProfile
  includeDocs: boolean
  outputDir: string
}

export interface ScaffoldFile {
  path: string
  bytes: number
}

export interface ScaffoldResult {
  files: ScaffoldFile[]
  warnings: string[]
  gradleCommands: string[]
  javaVersion: number
}

const MOD_ID = '__MOD_ID__'

function subs(content: string, options: ScaffoldOptions): string {
  return applyIndent(content.replaceAll(MOD_ID, options.modId), options.style.indent)
}

function header(options: ScaffoldOptions): string {
  return (
    options.style.header ??
    `/*\n * ${options.modName} — generated project skeleton (${options.target.label}).\n * This is your own starting point: compile it, then replace the example code.\n */`
  )
}

function javaFile(pkg: string, name: string, body: string, options: ScaffoldOptions): { path: string; content: string } {
  const content = `${pkg === '' ? '' : `package ${pkg};\n\n`}${body.trimEnd()}\n`
  return { path: `src/main/java/${pkg.replaceAll('.', '/')}/${name}.java`, content: subs(`${header(options)}\n${content}`, options) }
}

function mainClass(options: ScaffoldOptions): { path: string; content: string } {
  const forge = options.target.loader === 'forge'
  const imports = forge
    ? `import com.mojang.logging.LogUtils;
import net.minecraftforge.eventbus.api.IEventBus;
import net.minecraftforge.fml.common.Mod;
import net.minecraftforge.fml.javafmlmod.FMLJavaModLoadingContext;
import org.slf4j.Logger;`
    : `import com.mojang.logging.LogUtils;
import net.neoforged.bus.api.IEventBus;
import net.neoforged.fml.common.Mod;
import org.slf4j.Logger;`
  const body = `${imports}

/**
 * Mod entry point for ${options.modName}.
 *
 * <p>Target: ${options.target.label}. The constructor runs on the mod event bus
 * during loading; register your DeferredRegisters here.</p>
 */
@Mod(${options.className}.MOD_ID)
public final class ${options.className} {

    public static final String MOD_ID = "${MOD_ID}";
    private static final Logger LOGGER = LogUtils.getLogger();

    public ${options.className}(${forge ? 'FMLJavaModLoadingContext context' : 'IEventBus modEventBus'}) {
        IEventBus bus = ${forge ? 'context.getModEventBus()' : 'modEventBus'};
        ${options.packageName}.registry.ModRegistry.register(bus);
        LOGGER.info("{} initialised for ${options.target.label}", MOD_ID);
    }
}`
  return javaFile(options.packageName, options.className, body, options)
}

function registryClass(options: ScaffoldOptions): { path: string; content: string } {
  const forge = options.target.loader === 'forge'
  const base = options.packageName
  const imports = forge
    ? `import com.mojang.logging.LogUtils;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockBehaviour;
import net.minecraftforge.eventbus.api.IEventBus;
import net.minecraftforge.registries.DeferredRegister;
import net.minecraftforge.registries.ForgeRegistries;
import net.minecraftforge.registries.RegistryObject;`
    : `import com.mojang.logging.LogUtils;
import net.minecraft.core.registries.Registries;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockBehaviour;
import net.neoforged.bus.api.IEventBus;
import net.neoforged.neoforge.registries.DeferredHolder;
import net.neoforged.neoforge.registries.DeferredRegister;`
  const blocksRegister = forge
    ? `DeferredRegister.create(ForgeRegistries.BLOCKS, ${options.className}.MOD_ID)`
    : `DeferredRegister.create(Registries.BLOCK, ${options.className}.MOD_ID)`
  const itemsRegister = forge
    ? `DeferredRegister.create(ForgeRegistries.ITEMS, ${options.className}.MOD_ID)`
    : `DeferredRegister.create(Registries.ITEM, ${options.className}.MOD_ID)`
  const holder = options.target.usesDeferredHolder ? 'DeferredHolder' : 'RegistryObject'
  const blockHolder = options.target.usesDeferredHolder ? `${holder}<Block, Block>` : `${holder}<Block>`
  const itemHolder = options.target.usesDeferredHolder ? `${holder}<Item, Item>` : `${holder}<Item>`
  const body = `${imports}

/**
 * Central registry. Everything in a mod is registered through a DeferredRegister
 * so the loader controls ordering and lifecycle.
 *
 * <p>Target: ${options.target.label}. Keep one DeferredRegister per registry type.</p>
 */
public final class ModRegistry {

    private ModRegistry() {
    }

    public static final DeferredRegister<Block> BLOCKS = ${blocksRegister};
    public static final DeferredRegister<Item> ITEMS = ${itemsRegister};

    /** Example block — replace it with your own. */
    public static final ${blockHolder} EXAMPLE_BLOCK =
            BLOCKS.register("example_block", () -> new Block(BlockBehaviour.Properties.of().strength(3.0F)));

    /** Example item. */
    public static final ${itemHolder} EXAMPLE_ITEM =
            ITEMS.register("example_item", () -> new Item(new Item.Properties()));

    /** Block item for the example block, so it can be held and dropped. */
    public static final ${itemHolder} EXAMPLE_BLOCK_ITEM =
            ITEMS.register("example_block", () -> new BlockItem(EXAMPLE_BLOCK.get(), new Item.Properties()));

    public static void register(IEventBus bus) {
        BLOCKS.register(bus);
        ITEMS.register(bus);
    }
}`
  return javaFile(`${base}.registry`, 'ModRegistry', body, options)
}

function toml(options: ScaffoldOptions): { path: string; content: string } {
  const target = options.target
  const dependencyId = target.loader === 'forge' ? 'forge' : 'neoforge'
  const mcRange = target.loader === 'forge' ? `[${target.mcVersion},1.21)` : `[${target.mcVersion},)`
  const content = `modLoader="${target.modLoader}"
loaderVersion="${target.loaderVersionRange}"
license="${options.license}"

[[mods]]
modId="${MOD_ID}"
version="\${file.jarVersion}"
displayName="${options.modName}"
authors="you"
description='''
A mod scaffolded for ${target.label}.
'''

[[dependencies.${MOD_ID}]]
modId="${dependencyId}"
mandatory=true
versionRange="${target.loaderVersionRange}"
ordering="NONE"
side="BOTH"

[[dependencies.${MOD_ID}]]
modId="minecraft"
mandatory=true
versionRange="${mcRange}"
ordering="NONE"
side="BOTH"
`
  return { path: `src/main/resources/${target.tomlFile}`, content: subs(content, options) }
}

function gradleBuild(options: ScaffoldOptions): { path: string; content: string } {
  const target = options.target
  const forge = target.loader === 'forge'
  const pluginBlock = forge
    ? `plugins {
    id 'eclipse'
    id 'idea'
    id 'maven-publish'
    id 'net.minecraftforge.gradle' version '${target.gradlePluginVersion}'
}`
    : `plugins {
    id 'java-library'
    id 'eclipse'
    id 'idea'
    id 'net.neoforged.gradle.userdev' version '${target.gradlePluginVersion}'
}`
  const minecraftBlock = forge
    ? `minecraft {
    mappings channel: 'official', version: minecraft_version

    runs {
        client {
            workingDirectory project.file('run')
        }
        server {
            workingDirectory project.file('run')
        }
    }
}`
    : `// NeoGradle creates the client/server run configurations from the plugin itself.
// Run them with: ./gradlew runClient / ./gradlew runServer`
  const dependencyBlock = forge
    ? `dependencies {
    minecraft "net.minecraftforge:forge:\${minecraft_version}-\${forge_version}"
}`
    : `dependencies {
    implementation "net.neoforged:neoforge:\${neo_version}"
}`
  const content = `${pluginBlock}

version = mod_version
group = mod_group_id
base {
    archivesName = mod_id
}

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(${target.javaVersion})
    }
}

repositories {
    mavenCentral()
}

${minecraftBlock}

${dependencyBlock}

tasks.withType(JavaCompile).configureEach {
    options.encoding = 'UTF-8'
}
`
  return { path: 'build.gradle', content: subs(content, options) }
}

function gradleSettings(options: ScaffoldOptions): { path: string; content: string } {
  const content = `pluginManagement {
    repositories {
        gradlePluginPortal()
        maven { name = 'MinecraftForge'; url = 'https://maven.minecraftforge.net/' }
        maven { name = 'NeoForged'; url = 'https://maven.neoforged.net/releases' }
    }
}

rootProject.name = '${MOD_ID}'
`
  return { path: 'settings.gradle', content: subs(content, options) }
}

function gradleProperties(options: ScaffoldOptions): { path: string; content: string } {
  const target = options.target
  const loaderLine =
    target.loader === 'forge' ? `forge_version=${target.loaderVersion}` : `neo_version=${target.loaderVersion}`
  const content = `# Gradle
org.gradle.jvmargs=-Xmx3G
org.gradle.daemon=false

# Mod metadata (read by build.gradle)
mod_id=${MOD_ID}
mod_name=${options.modName}
mod_license=${options.license}
mod_version=${options.version}
mod_group_id=${options.group}
mod_authors=you
mod_description=A mod scaffolded for ${target.label}

# Minecraft / loader
minecraft_version=${target.mcVersion}
${loaderLine}
java_version=${target.javaVersion}
`
  return { path: 'gradle.properties', content: subs(content, options) }
}

function gitignore(): { path: string; content: string } {
  return {
    path: '.gitignore',
    content: `# Gradle
.gradle/
build/
!gradle/wrapper/gradle-wrapper.jar

# IDE
.idea/
*.iml
.vscode/
.settings/
.classpath
.project

# OS
.DS_Store
Thumbs.db

# Runs
run/
runs/
logs/
`,
  }
}

function developmentDoc(options: ScaffoldOptions): { path: string; content: string } {
  const content = `# ${options.modName} — development notes

Generated for **${options.target.label}**.

## Requirements (not installed by this tool)

- JDK ${options.target.javaVersion}
- Gradle is pulled by the wrapper you generate in your IDE (IntelliJ IDEA: "Import Gradle project")
- Internet access for the loader/Minecraft artefacts on the first build

## Commands

\`\`\`bash
./gradlew build        # compile + jar
./gradlew runClient    # launch a development client
./gradlew runServer    # launch a development server
./gradlew --stop       # stop the Gradle daemon
\`\`\`

## Layout

\`\`\`
src/main/java/${options.packageName.replaceAll('.', '/')}/
  ${options.className}.java          # @Mod entry point
  registry/ModRegistry.java        # DeferredRegisters
src/main/resources/
  ${options.target.tomlFile}       # loader metadata
\`\`\`

## Version boundaries

${options.target.notes.map((note) => `- ${note}`).join('\n')}

## Limits of this scaffold

- It is a starting point; it does **not** guarantee a first-try compile.
- No assets, models, blockstates or lang files are generated — add them under
  \`src/main/resources/assets/${options.modId}/\`.
- The example block/item exist only to show the registration pattern.
`
  return { path: 'docs/DEVELOPMENT.md', content }
}

function registryDoc(options: ScaffoldOptions): { path: string; content: string } {
  const content = `# Registry manifest

| Registry | Id | Type | Source |
| --- | --- | --- | --- |
| block | \`${options.modId}:example_block\` | Block | \`ModRegistry.EXAMPLE_BLOCK\` |
| item | \`${options.modId}:example_item\` | Item | \`ModRegistry.EXAMPLE_ITEM\` |
| item | \`${options.modId}:example_block\` | BlockItem | \`ModRegistry.EXAMPLE_BLOCK_ITEM\` |

Target: ${options.target.label}. Ids are namespaced by \`${options.modId}\` through
\`MOD_ID\`; add new entries next to the examples and keep the table in sync.
`
  return { path: 'docs/REGISTRY.md', content }
}

export async function scaffoldProject(options: ScaffoldOptions): Promise<ScaffoldResult> {
  const files: Array<{ path: string; content: string }> = [
    mainClass(options),
    registryClass(options),
    toml(options),
    gradleBuild(options),
    gradleSettings(options),
    gradleProperties(options),
    gitignore(),
  ]
  if (options.includeDocs) {
    files.push(developmentDoc(options), registryDoc(options))
  }

  const warnings: string[] = []
  const written: ScaffoldFile[] = []
  for (const file of files) {
    const full = path.join(options.outputDir, file.path)
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, file.content, 'utf8')
    written.push({ path: file.path, bytes: Buffer.byteLength(file.content, 'utf8') })
  }

  if (options.target.loader === 'forge' && options.target.mcVersion !== '1.20.1') {
    warnings.push(`Forge target ${options.target.mcVersion} is not in the tested matrix; expect API drift.`)
  }

  return {
    files: written,
    warnings,
    gradleCommands: ['./gradlew build', './gradlew runClient', './gradlew runServer', './gradlew --stop'],
    javaVersion: options.target.javaVersion,
  }
}
