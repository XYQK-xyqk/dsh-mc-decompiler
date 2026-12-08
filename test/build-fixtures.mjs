#!/usr/bin/env node
/**
 * Builds the self-authored fixture jars used by the smoke test.
 *
 * Everything here is written by this repository, so decompiling it is the
 * permitted use case the tool is designed for. Requires a JDK 17+ on PATH
 * (`javac` + `jar`); pass --skip-build to keep the existing artifacts.
 */

import { spawnSync } from 'node:child_process'
import { mkdir, rm, writeFile, copyFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixturesDir = path.join(here, 'fixtures')
const workDir = path.join(here, '.build')

const DEMO_MOD_JAVA = `package com.example.demo;

import java.util.ArrayList;
import java.util.List;

/** Entrypoint of the fixture mod; authored by this repository for testing only. */
public final class DemoMod implements Runnable {
   public static final String MOD_ID = "demo_decompiler_fixture";

   private final List<String> log = new ArrayList<String>();

   @Override
   public void run() {
      String[] boot = new String[]{"init", "ready"};
      for (String line : boot) {
         this.log.add(line);
      }
   }

   public int checksum() {
      int total = 0;
      for (String entry : this.log) {
         total = total * 31 + entry.hashCode();
      }
      return total;
   }

   public static String describe(int code) {
      return switch (code) {
         case 0 -> "zero";
         case 1 -> "one";
         default -> "many:" + code;
      };
   }
}
`

const ENCODED_JAVA = `package com.example.demo.encoded;

/**
 * Fixture for the encoded-literal heuristic: one blob that really does look
 * encrypted (long, no whitespace, mixed case, digits) next to an ordinary helper
 * named \`decode\`. Self-authored; it decrypts nothing.
 */
public final class Payload {
   public static final String BLOB = "Qx7sP2mZ9tRb3cVd8kNw1yHj4uGa6fLe5oIr8pKq0wXz";

   public static String decode(String value) {
      StringBuilder out = new StringBuilder();
      for (int i = value.length() - 1; i >= 0; i--) {
         out.append(value.charAt(i));
      }
      return out.toString();
   }

   public static String use() {
      return decode(BLOB);
   }
}
`

const LITERALS_JAVA = `package com.example.demo.literals;

/**
 * Fixture for constant-pool and literal shapes the heuristics must survive:
 * an Integer \`ldc\` (not a String entry), an invokedynamic lambda, a long
 * camelCase identifier, a CamelCase format name, an MD5-shaped digest, and an
 * ordinary static String helper that is not a decryptor.
 */
public final class LiteralShapes {
   public static final int MAGIC = 0x7f4a3c21;
   public static final String CONFIG_KEY = "showFoodValuesInTooltip";
   public static final String FORMAT_NAME = "Lucene99ScalarQuantizedVectorsFormatMeta";
   public static final String DIGEST = "1a1a9a2819b4f89f78caec41b55ed8cb222fa24b";

   public static String unquote(String value) {
      if (value.length() >= 2 && value.startsWith(String.valueOf('"'))) {
         return value.substring(1, value.length() - 1);
      }
      return value;
   }

   public static int mix(int seed) {
      return seed * MAGIC;
   }

   public static Runnable task(int value) {
      return () -> System.out.println(value + CONFIG_KEY + FORMAT_NAME + DIGEST);
   }
}
`

/**
 * Self-authored fixture for the deep audit modes: a static decryptor whose body only
 * uses operations the bytecode interpreter models (charAt / iinc / StringBuilder.append),
 * a caller that hands it a literal, and one method with a tainted argument.
 */
const DEEP_JAVA = `package com.example.demo.deep;

public final class Secrets {
   public static final String PREFIX = "demo";

   public static String decode(String value) {
      StringBuilder out = new StringBuilder();
      for (int i = 0; i < value.length(); i++) {
         out.append((char) (value.charAt(i) + 1));
      }
      return out.toString();
   }

   public static String bootstrap() {
      String secret = decode("demo");
      log(secret);
      return secret;
   }

   private static void log(String text) {
      System.out.println(text);
   }

   public static void runDangerous(String command) throws Exception {
      Runtime.getRuntime().exec(command);
   }
}
`

const MIXIN_JAVA = `package com.example.demo.mixin;

/**
 * Looks like a Mixin but only exists to give the decompiler something to read.
 * The annotation type below is a local stand-in for Sponge's @Mixin: the jar
 * only has to carry the RuntimeVisibleAnnotations attribute, not the real API.
 */
@Mixin(targets = "net.minecraft.server.level.ServerPlayer")
public class ServerPlayerMixin {
   private int tickCount;

   public void tick() {
      this.tickCount++;
      if (this.tickCount % 20 == 0) {
         this.onSecond();
      }
   }

   private void onSecond() {
      System.out.println("fixture tick " + this.tickCount);
   }
}
`

const MIXIN_ANNOTATION_JAVA = `package com.example.demo.mixin;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/** Local stand-in for org.spongepowered.asm.mixin.Mixin, used by the fixtures only. */
@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.TYPE)
public @interface Mixin {
   String[] targets() default {};
}
`

const FABRIC_MOD_JSON = {
  schemaVersion: 1,
  id: 'demo_decompiler_fixture',
  version: '1.0.0',
  name: 'Decompiler Fixture',
  description: 'Self-authored Fabric fixture jar for the dsh-mc-decompiler smoke test.',
  authors: ['DSH'],
  contact: {},
  license: 'MIT',
  environment: '*',
  entrypoints: {
    main: ['com.example.demo.DemoMod'],
    client: ['com.example.demo.DemoMod'],
  },
  mixins: [{ config: 'demo.mixins.json' }],
  depends: {
    fabricloader: '>=0.15.0',
    minecraft: '>=1.20',
  },
}

const FABRIC_MIXINS_JSON = {
  required: true,
  minVersion: '0.8',
  package: 'com.example.demo.mixin',
  compatibilityLevel: 'JAVA_17',
  refmap: 'demo-refmap.json',
  mixins: ['ServerPlayerMixin'],
  injectors: { defaultRequire: 1 },
}

const FABRIC_REFMAP_JSON = {
  mappings: {
    'com/example/demo/mixin/ServerPlayerMixin': {
      tick: 'Lnet/minecraft/class_3222;method_5773()V',
    },
  },
  data: {
    named: {
      mappings: {
        'com/example/demo/mixin/ServerPlayerMixin': {
          tick: 'Lnet/minecraft/server/level/ServerPlayer;tick()V',
        },
      },
    },
  },
}

const QUILT_MOD_JSON = {
  schema_version: 1,
  quilt_loader: {
    group: 'com.example.demo',
    id: 'demo_quilt_fixture',
    version: '1.0.0',
    metadata: {
      name: 'Quilt Fixture',
      description: 'Self-authored Quilt fixture jar for the dsh-mc-decompiler smoke test.',
      contributors: { DSH: 'OWNER' },
      license: 'MIT',
    },
    mixin: ['demo.quilt.mixins.json'],
    depends: [
      { id: 'quilt_loader', versions: '>=0.20.0' },
      { id: 'minecraft', versions: '>=1.20.1' },
    ],
  },
}

const QUILT_MIXINS_JSON = {
  required: true,
  minVersion: '0.8',
  package: 'com.example.demo.mixin',
  compatibilityLevel: 'JAVA_17',
  mixins: ['ServerPlayerMixin'],
  injectors: { defaultRequire: 1 },
}

const FORGE_MODS_TOML = `modLoader="javafml"
loaderVersion="[47,)"
license="MIT"

[[mods]]
modId="demo_forge_fixture"
version="1.0.0"
displayName="Forge Fixture"
description='''Self-authored Forge fixture jar for the dsh-mc-decompiler smoke test.'''
authors="DSH"

[[dependencies.demo_forge_fixture]]
    modId="forge"
    mandatory=true
    versionRange="[47,)"
    ordering="NONE"
    side="BOTH"

[[dependencies.demo_forge_fixture]]
    modId="minecraft"
    mandatory=true
    versionRange="[1.20,1.21)"
    ordering="NONE"
    side="BOTH"

[[mixins]]
config="demo.forge.mixins.json"
`

const FORGE_MIXINS_JSON = {
  required: true,
  minVersion: '0.8',
  package: 'com.example.demo.mixin',
  compatibilityLevel: 'JAVA_17',
  mixins: ['ServerPlayerMixin'],
  injectors: { defaultRequire: 1 },
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', windowsHide: true })
  if (result.error !== undefined) {
    throw new Error(`failed to run ${command}: ${result.error.message}`)
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited ${String(result.status)}\n${result.stderr ?? ''}`)
  }
  return result.stdout ?? ''
}

async function writeTree(root, files) {
  for (const [relative, contents] of Object.entries(files)) {
    const target = path.join(root, relative)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, contents, 'utf8')
  }
}

async function buildFabric(classesDir) {
  const staging = path.join(workDir, 'fabric-staging')
  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true })
  await copyFileTree(classesDir, staging)
  await writeTree(staging, {
    'fabric.mod.json': `${JSON.stringify(FABRIC_MOD_JSON, null, 2)}\n`,
    'demo.mixins.json': `${JSON.stringify(FABRIC_MIXINS_JSON, null, 2)}\n`,
    'demo-refmap.json': `${JSON.stringify(FABRIC_REFMAP_JSON, null, 2)}\n`,
    'assets/demo_decompiler_fixture/lang/en_us.json': `${JSON.stringify({ 'item.demo': 'Demo' }, null, 2)}\n`,
    'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\r\nImplementation-Title: demo_decompiler_fixture\r\n\r\n',
  })
  const target = path.join(fixturesDir, 'demo-fabric.jar')
  await mkdir(fixturesDir, { recursive: true })
  await rm(target, { force: true })
  run('jar', ['--create', '--file', target, '-C', staging, '.'], workDir)
  return target
}

async function buildForge(classesDir) {
  const staging = path.join(workDir, 'forge-staging')
  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true })
  await copyFileTree(classesDir, staging)
  await writeTree(staging, {
    'META-INF/mods.toml': FORGE_MODS_TOML,
    'demo.forge.mixins.json': `${JSON.stringify(FORGE_MIXINS_JSON, null, 2)}\n`,
    'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\r\nImplementation-Title: demo_forge_fixture\r\n\r\n',
  })
  const target = path.join(fixturesDir, 'demo-forge.jar')
  await mkdir(fixturesDir, { recursive: true })
  await rm(target, { force: true })
  run('jar', ['--create', '--file', target, '-C', staging, '.'], workDir)
  return target
}

async function buildQuilt(classesDir) {
  const staging = path.join(workDir, 'quilt-staging')
  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true })
  await copyFileTree(classesDir, staging)
  await writeTree(staging, {
    'quilt.mod.json': `${JSON.stringify(QUILT_MOD_JSON, null, 2)}\n`,
    'demo.quilt.mixins.json': `${JSON.stringify(QUILT_MIXINS_JSON, null, 2)}\n`,
    'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\r\nImplementation-Title: demo_quilt_fixture\r\n\r\n',
  })
  const target = path.join(fixturesDir, 'demo-quilt.jar')
  await mkdir(fixturesDir, { recursive: true })
  await rm(target, { force: true })
  run('jar', ['--create', '--file', target, '-C', staging, '.'], workDir)
  return target
}

async function copyFileTree(from, to) {
  const { readdir, stat } = await import('node:fs/promises')
  const entries = await readdir(from, { withFileTypes: true })
  for (const entry of entries) {
    const source = path.join(from, entry.name)
    const destination = path.join(to, entry.name)
    if (entry.isDirectory()) {
      await mkdir(destination, { recursive: true })
      await copyFileTree(source, destination)
    } else if ((await stat(source)).isFile()) {
      await copyFile(source, destination)
    }
  }
}

/* ------------------------------------------------------------------------- */
/* v0.10.0 mixin fixtures                                                     */
/*                                                                            */
/* The three jars above carry a @Mixin stand-in with no injection annotations, */
/* which is enough for metadata parsing but not for hook analysis. These two   */
/* jars carry real @Inject / @At / @Overwrite / @Redirect annotations, with    */
/* CLASS retention so they land in RuntimeInvisibleAnnotations exactly like a  */
/* published mixin does. Both jars contain the same mixin class names, which is */
/* what `mixin-conflict` reports as a class collision.                         */
/* ------------------------------------------------------------------------- */

const MIXIN_SOURCES = {
  'com/example/inject/Mixin.java': `package com.example.inject;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/** Fixture stand-in for Sponge's @Mixin; written by this repository for testing. */
@Retention(RetentionPolicy.CLASS)
@Target(ElementType.TYPE)
public @interface Mixin {
   String[] value() default {};

   String[] targets() default {};

   int priority() default 1000;
}
`,
  'com/example/inject/At.java': `package com.example.inject;

import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;

@Retention(RetentionPolicy.CLASS)
public @interface At {
   String value();

   String target() default "";

   int ordinal() default -1;
}
`,
  'com/example/inject/Inject.java': `package com.example.inject;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Retention(RetentionPolicy.CLASS)
@Target(ElementType.METHOD)
public @interface Inject {
   String method() default "";

   At at();

   boolean cancellable() default false;
}
`,
  'com/example/inject/Redirect.java': `package com.example.inject;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Retention(RetentionPolicy.CLASS)
@Target(ElementType.METHOD)
public @interface Redirect {
   String method() default "";

   At at();
}
`,
  'com/example/inject/Overwrite.java': `package com.example.inject;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Retention(RetentionPolicy.CLASS)
@Target(ElementType.METHOD)
public @interface Overwrite {
}
`,
  'com/example/target/ServerPlayer.java': `package com.example.target;

/** The class the fixture mixins inject into. */
public class ServerPlayer {
   private int seconds;

   public void tick() {
      this.seconds = this.seconds + 1;
      if (this.seconds % 20 == 0) {
         this.onSecond();
      }
   }

   public void onSecond() {
      System.out.println("second " + this.seconds);
   }

   public int seconds() {
      return this.seconds;
   }
}
`,
  'com/example/mixin/AlphaMixin.java': `package com.example.mixin;

import com.example.inject.At;
import com.example.inject.Inject;
import com.example.inject.Mixin;

@Mixin(targets = "com.example.target.ServerPlayer")
public class AlphaMixin {
   @Inject(
      method = "tick()V",
      at = @At(value = "INVOKE", target = "Lcom/example/target/ServerPlayer;onSecond()V"),
      cancellable = true
   )
   public void alphaHook() {
      System.out.println("alpha");
   }
}
`,
  'com/example/mixin/BetaMixin.java': `package com.example.mixin;

import com.example.inject.At;
import com.example.inject.Inject;
import com.example.inject.Mixin;

@Mixin(targets = "com.example.target.ServerPlayer")
public class BetaMixin {
   @Inject(
      method = "tick()V",
      at = @At(value = "INVOKE", target = "Lcom/example/target/ServerPlayer;onSecond()V")
   )
   public void betaHook() {
      System.out.println("beta");
   }
}
`,
  'com/example/mixin/OverwriteMixin.java': `package com.example.mixin;

import com.example.inject.Mixin;
import com.example.inject.Overwrite;

@Mixin(targets = "com.example.target.ServerPlayer")
public class OverwriteMixin {
   @Overwrite
   public void tick() {
      System.out.println("overwritten");
   }
}
`,
  'com/example/mixin/RedirectPairMixin.java': `package com.example.mixin;

import com.example.inject.At;
import com.example.inject.Mixin;
import com.example.inject.Redirect;

/** Two redirects on the same instruction: the inner one silently disappears. */
@Mixin(targets = "com.example.target.ServerPlayer")
public class RedirectPairMixin {
   @Redirect(method = "tick()V", at = @At(value = "RETURN"))
   public void redirectA() {
   }

   @Redirect(method = "tick()V", at = @At(value = "RETURN"))
   public void redirectB() {
   }
}
`,
}

const MIXIN_CONFIG = {
  required: true,
  package: 'com.example.mixin',
  compatibilityLevel: 'JAVA_17',
  mixins: ['AlphaMixin', 'BetaMixin', 'OverwriteMixin', 'RedirectPairMixin'],
}

function mixinModJson(modId) {
  return {
    schemaVersion: 1,
    id: modId,
    version: '1.0.0',
    name: `${modId} fixture`,
    description: 'Self-authored mixin fixture for the conflict detector.',
    license: 'MIT',
    environment: '*',
    mixins: ['demo.mixins.json'],
    depends: {},
  }
}

async function buildMixinJars() {
  const sourceDir = path.join(workDir, 'mixin-java')
  const classesDir = path.join(workDir, 'mixin-classes')
  await rm(sourceDir, { recursive: true, force: true })
  await rm(classesDir, { recursive: true, force: true })
  await mkdir(classesDir, { recursive: true })
  await writeTree(sourceDir, MIXIN_SOURCES)
  run('javac', ['--release', '17', '-d', classesDir, ...Object.keys(MIXIN_SOURCES)], sourceDir)

  const built = []
  const variants = [
    { suffix: '', modId: 'demo_mixins' },
    { suffix: '-b', modId: 'demo_mixins_b' },
  ]
  for (const variant of variants) {
    const staging = path.join(workDir, `mixins${variant.suffix === '' ? '-a' : variant.suffix}-staging`)
    await rm(staging, { recursive: true, force: true })
    await mkdir(staging, { recursive: true })
    await copyFileTree(classesDir, staging)
    await writeTree(staging, {
      'fabric.mod.json': `${JSON.stringify(mixinModJson(variant.modId), null, 2)}\n`,
      'demo.mixins.json': `${JSON.stringify(MIXIN_CONFIG, null, 2)}\n`,
      'META-INF/MANIFEST.MF': `Manifest-Version: 1.0\r\nImplementation-Title: ${variant.modId}\r\n\r\n`,
    })
    const target = path.join(fixturesDir, `demo-mixins${variant.suffix}.jar`)
    await mkdir(fixturesDir, { recursive: true })
    await rm(target, { force: true })
    run('jar', ['--create', '--file', target, '-C', staging, '.'], workDir)
    built.push(target)
  }
  return built
}

async function buildDeepJar() {
  const sourceDir = path.join(workDir, 'deep-java')
  const classesDir = path.join(workDir, 'deep-classes')
  const staging = path.join(workDir, 'deep-staging')
  await rm(sourceDir, { recursive: true, force: true })
  await rm(classesDir, { recursive: true, force: true })
  await rm(staging, { recursive: true, force: true })
  await mkdir(classesDir, { recursive: true })
  await mkdir(staging, { recursive: true })
  await writeTree(sourceDir, {
    'com/example/demo/deep/Secrets.java': DEEP_JAVA,
    'com/example/demo/literals/LiteralShapes.java': LITERALS_JAVA,
  })
  run('javac', ['--release', '17', '-d', classesDir, 'com/example/demo/deep/Secrets.java', 'com/example/demo/literals/LiteralShapes.java'], sourceDir)
  await copyFileTree(classesDir, staging)
  await writeTree(staging, {
    'fabric.mod.json': `${JSON.stringify(mixinModJson('demo_deep'), null, 2)}\n`,
    'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\r\nImplementation-Title: demo_deep\r\n\r\n',
  })
  const target = path.join(fixturesDir, 'demo-deep.jar')
  await mkdir(fixturesDir, { recursive: true })
  await rm(target, { force: true })
  run('jar', ['--create', '--file', target, '-C', staging, '.'], workDir)
  return target
}

async function buildEncodedJar() {
  const sourceDir = path.join(workDir, 'encoded-java')
  const classesDir = path.join(workDir, 'encoded-classes')
  const staging = path.join(workDir, 'encoded-staging')
  await rm(sourceDir, { recursive: true, force: true })
  await rm(classesDir, { recursive: true, force: true })
  await rm(staging, { recursive: true, force: true })
  await mkdir(classesDir, { recursive: true })
  await mkdir(staging, { recursive: true })
  await writeTree(sourceDir, { 'com/example/demo/encoded/Payload.java': ENCODED_JAVA })
  run('javac', ['--release', '17', '-d', classesDir, 'com/example/demo/encoded/Payload.java'], sourceDir)
  await copyFileTree(classesDir, staging)
  await writeTree(staging, {
    'fabric.mod.json': `${JSON.stringify(mixinModJson('demo_encoded'), null, 2)}\n`,
    'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\r\nImplementation-Title: demo_encoded\r\n\r\n',
  })
  const target = path.join(fixturesDir, 'demo-encoded.jar')
  await mkdir(fixturesDir, { recursive: true })
  await rm(target, { force: true })
  run('jar', ['--create', '--file', target, '-C', staging, '.'], workDir)
  return target
}

/**
 * A JiJ (jar-in-jar) payload: one jar whose only entry is another jar. Fabric
 * API and every multi-version wrapper look like this, and an inspect that just
 * says "0 classes" looks broken, so this fixture pins the guidance.
 */
async function buildNestedJar(sourceJar) {
  const staging = path.join(workDir, 'nested-staging')
  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true })
  await copyFile(sourceJar, path.join(staging, 'inner.jar'))
  const target = path.join(fixturesDir, 'demo-nested.jar')
  await mkdir(fixturesDir, { recursive: true })
  await rm(target, { force: true })
  run('jar', ['--create', '--file', target, '-C', staging, '.'], workDir)
  return target
}

/**
 * Kotlin is not installed on the machine this repository is developed on, so the
 * `kotlin.Metadata` fixtures are built the way a Kotlin compiler would build them
 * and then checked by a decoder written separately in `test/features-v300.mjs`.
 *
 * The payload is encoded here with its own encoder (bits packed seven per
 * character, bytes assembled into protobuf by hand). The two implementations
 * share the *schema* — field numbers and flag layout — and nothing else: if the
 * encoder and the decoder agree, both are reading the schema the same way, which
 * is the half of this that a fixture can prove.
 */

/** Pack bytes into the 7-bits-per-character form `kotlin.Metadata.d1` uses. */
function packBitEncoding(bytes) {
  const out = []
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer |= byte << bits
    bits += 8
    while (bits >= 7) {
      out.push(String.fromCharCode(buffer & 0x7f))
      buffer >>= 7
      bits -= 7
    }
  }
  if (bits > 0) out.push(String.fromCharCode(buffer & 0x7f))
  return out.join('')
}

function varint(value) {
  const out = []
  let rest = value
  do {
    let byte = rest & 0x7f
    rest = Math.floor(rest / 128)
    if (rest > 0) byte |= 0x80
    out.push(byte)
  } while (rest > 0)
  return out
}

function field(number, wire, payload) {
  if (wire === 0) return [...varint(number * 8), ...varint(payload)]
  const body = [...payload]
  return [...varint(number * 8 + 2), ...varint(body.length), ...body]
}

function text(value) {
  return [...Buffer.from(value, 'utf8')]
}

const VISIBILITY = { internal: 0, private: 1, protected: 2, public: 3 }

/** One `KmFunction` / `KmProperty` / `KmTypeAlias`: flags then name. */
function declaration(name, visibility) {
  return [...field(1, 0, VISIBILITY[visibility] << 1), ...field(2, 2, text(name))]
}

/** A `KmClass`: name, then `typeAlias` (field 9), `function` (7), `property` (8). */
function kmClass(options) {
  const body = [...field(1, 0, options.flags ?? 0), ...field(2, 2, text(options.name))]
  for (const alias of options.typeAliases ?? []) body.push(...field(9, 2, declaration(alias.name, alias.visibility)))
  for (const fn of options.functions ?? []) body.push(...field(7, 2, declaration(fn.name, fn.visibility)))
  for (const property of options.properties ?? []) body.push(...field(8, 2, declaration(property.name, property.visibility)))
  return body
}

/** A `KmPackage`: `function` (3), `property` (4), `typeAlias` (5). */
function kmPackage(options) {
  const body = []
  for (const fn of options.functions ?? []) body.push(...field(3, 2, declaration(fn.name, fn.visibility)))
  for (const property of options.properties ?? []) body.push(...field(4, 2, declaration(property.name, property.visibility)))
  for (const alias of options.typeAliases ?? []) body.push(...field(5, 2, declaration(alias.name, alias.visibility)))
  return body
}

const KOTLIN_METADATA_JAVA = `package kotlin;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * A stand-in for the annotation the Kotlin compiler emits, authored here for
 * fixture purposes only. The real one is compiled into every Kotlin class; this
 * copy exists so a fixture jar can carry the same payload without a Kotlin
 * toolchain on the machine.
 */
@Retention(RetentionPolicy.RUNTIME)
@Target({ElementType.TYPE})
public @interface Metadata {
   int kind() default 1;

   int[] metadataVersion() default {};

   int[] bytecodeVersion() default {};

   String[] d1() default {};

   String[] d2() default {};

   String xs() default "";

   String pn() default "";

   int xi() default 0;
}
`

/**
 * Build `demo-kotlin.jar`: one class with a `typealias` in its metadata, one
 * file-facade whose declarations are all `internal`, and one whose declarations
 * are public. Nothing here needs a Kotlin compiler — only a stub annotation and a
 * payload written to the schema.
 */
async function buildKotlinJar() {
  const sourceDir = path.join(workDir, 'kotlin-src')
  const classesDir = path.join(workDir, 'kotlin-classes')
  await rm(sourceDir, { recursive: true, force: true })
  await rm(classesDir, { recursive: true, force: true })
  await mkdir(classesDir, { recursive: true })

  const classPayload = packBitEncoding(
    kmClass({
      name: 'Api',
      typeAliases: [
        { name: 'Ref', visibility: 'public' },
        { name: 'HiddenRef', visibility: 'internal' },
      ],
      functions: [{ name: 'create', visibility: 'public' }],
    }),
  )
  const internalFacadePayload = packBitEncoding(
    kmPackage({
      functions: [{ name: 'secret', visibility: 'internal' }],
      properties: [{ name: 'hidden', visibility: 'internal' }],
    }),
  )
  const publicFacadePayload = packBitEncoding(
    kmPackage({
      functions: [{ name: 'visible', visibility: 'public' }],
    }),
  )

  const javaFor = (packagePath, className, kind, payload, packageName, members) => `package ${packagePath};

@kotlin.Metadata(kind = ${kind}, d1 = {"${payload.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"}, pn = "${packageName}")
public final class ${className} {
${members}
}
`

  await writeTree(sourceDir, {
    'kotlin/Metadata.java': KOTLIN_METADATA_JAVA,
    'com/example/kotlin/Home.java': javaFor(
      'com.example.kotlin',
      'Home',
      1,
      classPayload,
      'com.example.kotlin',
      '   public static String create() {\n      return "created";\n   }\n',
    ),
    'com/example/kotlin/Utils.java': javaFor(
      'com.example.kotlin',
      'Utils',
      2,
      internalFacadePayload,
      'com.example.kotlin',
      '   public static String secret$demo() {\n      return "secret";\n   }\n\n   public static int hidden$demo() {\n      return 1;\n   }\n',
    ),
    'com/example/kotlin/Visible.java': javaFor(
      'com.example.kotlin',
      'Visible',
      2,
      publicFacadePayload,
      'com.example.kotlin',
      '   public static String visible() {\n      return "visible";\n   }\n',
    ),
  })

  run(
    'javac',
    [
      '--release',
      '17',
      '-g:none',
      '-d',
      classesDir,
      'kotlin/Metadata.java',
      'com/example/kotlin/Home.java',
      'com/example/kotlin/Utils.java',
      'com/example/kotlin/Visible.java',
    ],
    sourceDir,
  )

  const target = path.join(fixturesDir, 'demo-kotlin.jar')
  await mkdir(fixturesDir, { recursive: true })
  await rm(target, { force: true })
  run('jar', ['--create', '--file', target, '-C', classesDir, '.'], workDir)
  return target
}
async function main() {
  await mkdir(workDir, { recursive: true })
  const sourceDir = path.join(workDir, 'java')
  const classesDir = path.join(workDir, 'classes')
  await rm(sourceDir, { recursive: true, force: true })
  await rm(classesDir, { recursive: true, force: true })
  await mkdir(classesDir, { recursive: true })
  await writeTree(sourceDir, {
    'com/example/demo/DemoMod.java': DEMO_MOD_JAVA,
    'com/example/demo/mixin/Mixin.java': MIXIN_ANNOTATION_JAVA,
    'com/example/demo/mixin/ServerPlayerMixin.java': MIXIN_JAVA,
  })

  const sources = [
    'com/example/demo/DemoMod.java',
    'com/example/demo/mixin/Mixin.java',
    'com/example/demo/mixin/ServerPlayerMixin.java',
  ]
  run('javac', ['--release', '17', '-d', classesDir, ...sources], sourceDir)

  const fabric = await buildFabric(classesDir)
  const forge = await buildForge(classesDir)
  const quilt = await buildQuilt(classesDir)
  const mixins = await buildMixinJars()
  const deep = await buildDeepJar()
  const encoded = await buildEncodedJar()
  const nested = await buildNestedJar(forge)
  const kotlinFixture = await buildKotlinJar()
  process.stdout.write(`built ${fabric}\nbuilt ${forge}\nbuilt ${quilt}\nbuilt ${deep}\nbuilt ${encoded}\nbuilt ${nested}
built ${kotlinFixture}\n`)
  for (const jar of mixins) process.stdout.write(`built ${jar}\n`)
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
