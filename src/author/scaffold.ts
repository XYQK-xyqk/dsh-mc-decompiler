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
  if (options.target.loader === 'fabric') return fabricMainClass(options)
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
  if (options.target.loader === 'fabric') return fabricRegistryClass(options)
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
  if (options.target.loader === 'fabric') return fabricMetadata(options)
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
  if (options.target.loader === 'fabric') return fabricGradleBuild(options)
  const target = options.target
  const forge = target.loader === 'forge'
  const moddev = target.gradleDsl === 'moddev'
  const pluginBlock = forge
    ? `plugins {
    id 'eclipse'
    id 'idea'
    id 'maven-publish'
    id 'net.minecraftforge.gradle' version '${target.gradlePluginVersion}'
}`
    : moddev
      ? `plugins {
    id 'java-library'
    id 'eclipse'
    id 'idea'
    id 'net.neoforged.moddev' version '${target.gradlePluginVersion}'
}`
      : `plugins {
    id 'java-library'
    id 'eclipse'
    id 'idea'
    id 'net.neoforged.gradle.userdev' version '${target.gradlePluginVersion}'
}`
  const minecraftBlock = forge
    ? `minecraft {
    mappings channel: 'official', version = minecraft_version

    runs {
        client {
            workingDirectory project.file('run')
        }
        server {
            workingDirectory project.file('run')
        }
    }
}`
    : moddev
      ? `// ModDevGradle reads the NeoForge version from neo_version and creates the run
// configurations itself. Run them with: ./gradlew runClient / ./gradlew runServer
neoForge {
    version = neo_version
}`
      : `// NeoGradle creates the client/server run configurations from the plugin itself.
// Run them with: ./gradlew runClient / ./gradlew runServer`
  const dependencyBlock = forge
    ? `dependencies {
    minecraft "net.minecraftforge:forge:\${minecraft_version}-\${forge_version}"
}`
    : moddev
      ? `// ModDevGradle puts NeoForge on the compile classpath from neoForge.version above.
dependencies {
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
${target.obfuscated ? '' : `
// Minecraft 26.1 ships unobfuscated: standard jar task, no remapping.
tasks.jar {
    manifest {
        attributes(
            'Specification-Title': mod_id,
            'Implementation-Version': project.version,
        )
    }
}
`}`
  return { path: 'build.gradle', content: subs(content, options) }
}

function gradleSettings(options: ScaffoldOptions): { path: string; content: string } {
  if (options.target.loader === 'fabric') {
    const fabric = `pluginManagement {
    repositories {
        gradlePluginPortal()
        maven { name = 'FabricMC'; url = 'https://maven.fabricmc.net/' }
    }
}

rootProject.name = '${MOD_ID}'
`
    return { path: 'settings.gradle', content: subs(fabric, options) }
  }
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
  if (options.target.loader === 'fabric') {
    const target = options.target
    const fabric = `# Gradle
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
loader_version=${target.loaderVersion}
fabric_api_version=${target.fabricApiVersion ?? `0.110.0+${target.mcVersion}`}
${target.obfuscated ? `yarn_mappings=${target.mcVersion}+build.1\n` : ''}java_version=${target.javaVersion}
`
    return { path: 'gradle.properties', content: subs(fabric, options) }
  }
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
${
  options.target.gradleWrapperVersion === undefined
    ? '- Gradle is pulled by the wrapper you generate in your IDE (IntelliJ IDEA: "Import Gradle project")'
    : `- Gradle ${options.target.gradleWrapperVersion} — wrapper properties are written to \`gradle/wrapper/gradle-wrapper.properties\`; generate \`gradlew\` with your IDE or \`gradle wrapper\``
}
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

/** `ResourceLocation` constructor vs factory — the 1.21 boundary, not the loader boundary. */
function fabricId(target: { resourceLocationFactory: boolean }, field: string): string {
  return target.resourceLocationFactory
    ? `ResourceLocation.fromNamespaceAndPath(MOD_ID, "${field}")`
    : `new ResourceLocation(MOD_ID, "${field}")`
}

function fabricMainClass(options: ScaffoldOptions): { path: string; content: string } {
  const body = `import com.mojang.logging.LogUtils;
import net.fabricmc.api.ModInitializer;
import org.slf4j.Logger;

/**
 * Mod entry point for ${options.modName}.
 *
 * <p>Target: ${options.target.label}. Fabric calls {@link #onInitialize()} once,
 * on the main thread, before any registry is frozen; everything that must exist
 * in a registry is registered here (eagerly, through {@code Registry.register}).</p>
 */
public final class ${options.className} implements ModInitializer {

    public static final String MOD_ID = "${MOD_ID}";
    private static final Logger LOGGER = LogUtils.getLogger();

    @Override
    public void onInitialize() {
        ${options.packageName}.registry.ModRegistry.register();
        ${options.packageName}.event.FabricEvents.register();
        ${options.packageName}.network.FabricNetwork.registerServer();
        LOGGER.info("{} initialised for ${options.target.label}", MOD_ID);
    }
}`
  return javaFile(options.packageName, options.className, body, options)
}

function fabricRegistryClass(options: ScaffoldOptions): { path: string; content: string } {
  const body = `import com.mojang.logging.LogUtils;
import net.minecraft.core.Registry;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockBehaviour;
import org.slf4j.Logger;

/**
 * Central registry for ${options.modName}.
 *
 * <p>Fabric has no DeferredRegister of its own: every entry is registered
 * eagerly while {@code onInitialize()} runs. Keep one {@code Registry.register}
 * call per entry and give each of them a namespaced id.</p>
 */
public final class ModRegistry {

    private static final Logger LOGGER = LogUtils.getLogger();

    /** Example block — replace it with your own. */
    public static final Block EXAMPLE_BLOCK =
            Registry.register(Registries.BLOCK, ${fabricId(options.target, 'example_block')}, new Block(BlockBehaviour.Properties.of().strength(3.0F)));

    /** Example item. */
    public static final Item EXAMPLE_ITEM =
            Registry.register(Registries.ITEM, ${fabricId(options.target, 'example_item')}, new Item(new Item.Properties()));

    /** Block item for the example block, so it can be held and dropped. */
    public static final Item EXAMPLE_BLOCK_ITEM =
            Registry.register(Registries.ITEM, ${fabricId(options.target, 'example_block')}, new BlockItem(EXAMPLE_BLOCK, new Item.Properties()));

    private ModRegistry() {
    }

    public static void register() {
        LOGGER.info("registered example_block and example_item for {}", ${options.className}.MOD_ID);
    }
}`
  return javaFile(`${options.packageName}.registry`, 'ModRegistry', body, options)
}

function fabricMetadata(options: ScaffoldOptions): { path: string; content: string } {
  const target = options.target
  const content = `{
  "schemaVersion": 1,
  "id": "${MOD_ID}",
  "version": "\${version}",
  "name": "${options.modName}",
  "description": "A mod scaffolded for ${target.label}.",
  "authors": [
    "you"
  ],
  "license": "${options.license}",
  "environment": "*",
  "entrypoints": {
    "main": [
      "${options.packageName}.${options.className}"
    ],
    "fabric-datagen": [
      "${options.packageName}.datagen.FabricDatagen"
    ]
  },
  "mixins": [],
  "depends": {
    "fabricloader": ">=${target.obfuscated ? '0.16.0' : target.loaderVersion}",
    "minecraft": "~${target.mcVersion}",
    "java": ">=${target.javaVersion}",
    "fabric-api": "*"
  }
}
`
  return { path: `src/main/resources/${target.tomlFile}`, content: subs(content, options) }
}

function fabricGradleBuild(options: ScaffoldOptions): { path: string; content: string } {
  const target = options.target
  const unobfuscated = target.obfuscated === false
  const content = `plugins {
    id '${target.gradlePluginId}' version '${target.gradlePluginVersion}'
    id 'maven-publish'
}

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
    maven {
        name = 'FabricMC'
        url = 'https://maven.fabricmc.net/'
    }
}

dependencies {
${
  unobfuscated
    ? `    implementation "net.fabricmc:fabric-loader:\${loader_version}"
    implementation "net.fabricmc.fabric-api:fabric-api:\${fabric_api_version}"`
    : `    minecraft "com.mojang:minecraft:\${minecraft_version}"
    mappings "net.fabricmc:yarn:\${yarn_mappings}:v2"
    modImplementation "net.fabricmc:fabric-loader:\${loader_version}"
    modImplementation "net.fabricmc.fabric-api:fabric-api:\${fabric_api_version}"`
}
}

processResources {
    inputs.property 'version', project.version
    filesMatching('fabric.mod.json') {
        expand 'version': project.version
    }
}

tasks.withType(JavaCompile).configureEach {
    options.encoding = 'UTF-8'
}
${unobfuscated ? `
// Minecraft 26.1 ships unobfuscated: no mappings, no remapping — the standard jar task is the mod jar.
tasks.jar {
    manifest {
        attributes(
            'Specification-Title': mod_id,
            'Implementation-Version': project.version,
        )
    }
}
` : ''}`
  return { path: 'build.gradle', content: subs(content, options) }
}

function fabricEvents(options: ScaffoldOptions): { path: string; content: string } {
  const body = `import com.mojang.logging.LogUtils;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.networking.v1.ServerPlayConnectionEvents;
import org.slf4j.Logger;

/**
 * Fabric event callbacks.
 *
 * <p>Fabric has no event bus to post to: the Fabric API exposes each callback as
 * a static registry. Registering here is the whole wiring — the callbacks fire on
 * the server thread, so keep them short and hand long work to an executor.</p>
 */
public final class FabricEvents {

    private static final Logger LOGGER = LogUtils.getLogger();

    private FabricEvents() {
    }

    public static void register() {
        ServerLifecycleEvents.SERVER_STARTED.register(server ->
                LOGGER.info("{} server started", ${options.className}.MOD_ID));
        ServerLifecycleEvents.SERVER_STOPPED.register(server ->
                LOGGER.info("{} server stopped", ${options.className}.MOD_ID));
        ServerPlayConnectionEvents.JOIN.register((handler, sender, server) ->
                LOGGER.info("{} joined", handler.getPlayer().getName().getString()));
    }
}`
  return javaFile(`${options.packageName}.event`, 'FabricEvents', body, options)
}

function fabricNetwork(options: ScaffoldOptions): { path: string; content: string } {
  const modern = options.target.resourceLocationFactory
  const body = modern
    ? `import com.mojang.logging.LogUtils;
import net.fabricmc.fabric.api.networking.v1.PayloadTypeRegistry;
import net.fabricmc.fabric.api.networking.v1.ServerPlayNetworking;
import net.minecraft.network.RegistryFriendlyByteBuf;
import net.minecraft.network.codec.PacketCodec;
import net.minecraft.network.protocol.common.custom.CustomPayload;
import net.minecraft.resources.ResourceLocation;
import org.slf4j.Logger;

/**
 * A server-bound custom payload.
 *
 * <p>The 1.20.5+ networking API registers a payload *type* once (both sides) and
 * then a receiver. The codec is hand-written instead of a {@code StreamCodec}
 * record so this file needs no codec bootstrapping; replace it with a real codec
 * when the payload grows fields.</p>
 */
public final class FabricNetwork {

    private static final Logger LOGGER = LogUtils.getLogger();

    /** {@code modid:hello} — the id a client sends. */
    public static final CustomPayload.Id<HelloPayload> HELLO =
            new CustomPayload.Id<>(ResourceLocation.fromNamespaceAndPath(${options.className}.MOD_ID, "hello"));

    public static final PacketCodec<RegistryFriendlyByteBuf, HelloPayload> HELLO_CODEC =
            PacketCodec.of((value, buffer) -> buffer.writeUtf(value.message()), buffer -> new HelloPayload(buffer.readUtf(256)));

    private FabricNetwork() {
    }

    public static void registerServer() {
        PayloadTypeRegistry.playC2S().register(HELLO, HELLO_CODEC);
        ServerPlayNetworking.registerGlobalReceiver(HELLO, (payload, context) ->
                LOGGER.info("{} sent {}", context.player().getName().getString(), payload.message()));
    }

    /** One string; grow this into your real message. */
    public record HelloPayload(String message) implements CustomPayload {
        @Override
        public CustomPayload.Id<HelloPayload> getId() {
            return HELLO;
        }
    }
}`
    : `import com.mojang.logging.LogUtils;
import net.fabricmc.fabric.api.networking.v1.ServerPlayNetworking;
import net.minecraft.network.FriendlyByteBuf;
import net.minecraft.resources.ResourceLocation;
import org.slf4j.Logger;

/**
 * A server-bound packet channel.
 *
 * <p>On 1.20.1 the networking API is channel based: register a global receiver
 * for a channel id, then read the buffer. The channel has to be declared in
 * {@code fabric.mod.json} only when a client sends it, which the example does not
 * do yet.</p>
 */
public final class FabricNetwork {

    private static final Logger LOGGER = LogUtils.getLogger();

    /** {@code modid:hello} — the channel a client sends. */
    public static final ResourceLocation HELLO = new ResourceLocation(${options.className}.MOD_ID, "hello");

    private FabricNetwork() {
    }

    public static void registerServer() {
        ServerPlayNetworking.registerGlobalReceiver(HELLO, (server, player, handler, buffer, sender) -> {
            String message = buffer.readUtf(256);
            server.execute(() -> LOGGER.info("{} sent {}", player.getName().getString(), message));
        });
    }

    /** Send one string back to a player. */
    public static void send(ServerPlayer player, String message) {
        FriendlyByteBuf buffer = new FriendlyByteBuf(Unpooled.buffer());
        buffer.writeUtf(message, 256);
        ServerPlayNetworking.send(player, HELLO, buffer);
    }
}`
  const withBuffer = modern
    ? body
    : body
        .replace("import net.minecraft.network.FriendlyByteBuf;",
                 "import io.netty.buffer.Unpooled;\nimport net.minecraft.network.FriendlyByteBuf;")
        .replace("import net.minecraft.resources.ResourceLocation;",
                 "import net.minecraft.resources.ResourceLocation;\nimport net.minecraft.server.level.ServerPlayer;")
  return javaFile(`${options.packageName}.network`, 'FabricNetwork', withBuffer, options)
}

function fabricDatagen(options: ScaffoldOptions): { path: string; content: string } {
  const body = `import net.fabricmc.fabric.api.datagen.v1.DataGeneratorEntrypoint;
import net.fabricmc.fabric.api.datagen.v1.FabricDataGenerator;

/**
 * Datagen entry point (declared under {@code fabric-datagen} in fabric.mod.json).
 *
 * <p>Run it with {@code ./gradlew runDatagen}; the generated files land in
 * {@code src/main/generated}, which the build adds to the jar. Add one provider
 * per output kind (recipes, tags, loot tables, models) to the pack below.</p>
 */
public final class FabricDatagen implements DataGeneratorEntrypoint {

    @Override
    public void onInitializeDataGenerator(FabricDataGenerator generator) {
        FabricDataGenerator.Pack pack = generator.createPack();
        // TODO: pack.addProvider(ExampleRecipeProvider::new);
        // TODO: pack.addProvider(ExampleBlockTagProvider::new);
    }
}`
  return javaFile(`${options.packageName}.datagen`, 'FabricDatagen', body, options)
}

function gradleWrapperProperties(target: ModTarget): { path: string; content: string } | undefined {
  if (target.gradleWrapperVersion === undefined) return undefined
  const content = `distributionBase=GRADLE_USER_HOME
distributionPath=wrapper/dists
distributionUrl=https\\://services.gradle.org/distributions/gradle-${target.gradleWrapperVersion}-bin.zip
networkTimeout=10000
validateDistributionUrl=true
zipStoreBase=GRADLE_USER_HOME
zipStorePath=wrapper/dists
`
  return { path: 'gradle/wrapper/gradle-wrapper.properties', content }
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
  const wrapperProperties = gradleWrapperProperties(options.target)
  if (wrapperProperties !== undefined) files.push(wrapperProperties)
  if (options.target.loader === 'fabric') {
    files.push(fabricEvents(options), fabricNetwork(options), fabricDatagen(options))
  }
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
