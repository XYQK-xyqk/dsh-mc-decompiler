#!/usr/bin/env node
/**
 * v0.5.0 feature tests: deep mixin analysis, bytecode listing, string/risk scan,
 * signature check, call graph, changelog, Gradle scaffold, the blacklist and the
 * concurrency gate.
 *
 * Every jar here is compiled from source written by this repository: that is the
 * only use case the tool permits. Requires a JDK 17+ (`javac` + `jar`) like the
 * other suites.
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const jar0 = path.join(here, 'fixtures/demo-fabric.jar')

const { executeDecompileTool } = await import('../lib/tool/execute.js')
const { normalizeConfig } = await import('../lib/config.js')
const { withConcurrencyLimit, laneStats } = await import('../lib/util/limit.js')

let passed = 0
const failures = []
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1
  } else {
    failures.push(`${name}${detail === '' ? '' : ` — ${detail}`}`)
  }
}
function eq(name, actual, expected) {
  check(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.stdout}`)
  }
}

async function writeTree(root, files) {
  for (const [relative, text] of Object.entries(files)) {
    const target = path.join(root, relative)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, text, 'utf8')
  }
}

const HOOK_MIXIN = `package com.example.hook;
import java.lang.annotation.*;
@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.TYPE)
public @interface Mixin { String[] value() default {}; int priority() default 1000; }
`

const HOOK_AT = `package com.example.hook;
import java.lang.annotation.*;
@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.METHOD)
public @interface At { String value(); String target() default ""; int ordinal() default -1; }
`

const HOOK_INJECT = `package com.example.hook;
import java.lang.annotation.*;
@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.METHOD)
public @interface Inject { String method(); At at(); boolean cancellable() default false; }
`

const DEEP_MIXIN = `package com.example.demo.mixin;

import com.example.hook.At;
import com.example.hook.Inject;
import com.example.hook.Mixin;

@Mixin({"net.minecraft.server.level.ServerPlayer"})
public class DeepMixin {
   private int ticks;

   @Inject(method = "tick", at = @At(value = "HEAD"))
   public void onTick() {
      this.ticks++;
   }

   @Inject(method = "hurt", at = @At(value = "INVOKE", target = "Lnet/minecraft/world/entity/Entity;hurt(Lnet/minecraft/world/damagesource/DamageSource;F)Z", ordinal = 2), cancellable = true)
   public boolean onHurt() {
      return this.ticks > 0;
   }
}
`

const RISKY_MOD = `package com.example.risky;

import java.io.FileInputStream;
import java.io.IOException;
import java.net.URL;

/** Deliberately does the risky things the scanner looks for; test-only fixture. */
public class RiskyMod {
   public static final String MOD_ID = "demo_risky_fixture";

   public String runCommand() throws IOException {
      Process process = Runtime.getRuntime().exec(new String[]{"cmd", "/c", "echo", "demo_risky_fixture"});
      return String.valueOf(process.pid());
   }

   public int readFile() throws IOException {
      try (FileInputStream stream = new FileInputStream("demo.config")) {
         return stream.read();
      }
   }

   public URL openUrl() throws IOException {
      return new URL("http://127.0.0.1/demo").openConnection().getURL();
   }

   public Class<?> reflect() throws ClassNotFoundException {
      return Class.forName("com.example.risky.RiskyMod");
   }

   public native void nativeEntry();
}
`

const FABRIC_MOD_JSON = JSON.stringify(
  {
    schemaVersion: 1,
    id: 'demo_decompiler_fixture',
    version: '1.0.0',
    name: 'Decompiler Fixture',
    description: 'Fixture authored by this repository for testing only.',
    authors: ['DSH'],
    license: 'MIT',
    environment: '*',
    entrypoints: { main: ['com.example.demo.DemoMod'] },
    depends: { fabricloader: '>=0.15.0', minecraft: '>=1.20' },
    mixins: [{ config: 'deep.mixins.json' }],
  },
  null,
  2,
)

const DEEP_MIXINS_JSON = JSON.stringify(
  {
    required: true,
    package: 'com.example.demo.mixin',
    compatibilityLevel: 'JAVA_17',
    refmap: 'demo-refmap.json',
    mixins: ['DeepMixin'],
  },
  null,
  2,
)

async function buildJar(staging, target, noManifest = false) {
  await rm(target, { force: true })
  const args = noManifest ? ['--create', '--no-manifest', '--file', target, '-C', staging, '.'] : ['--create', '--file', target, '-C', staging, '.']
  run('jar', args, path.dirname(target))
  return target
}

async function main() {
  const work = await mkdtemp(path.join(tmpdir(), 'dsh-v5-'))
  const classes = path.join(work, 'classes')
  const sources = path.join(work, 'java')
  const outRoot = path.join(work, 'out')
  await mkdir(classes, { recursive: true })
  await writeTree(sources, {
    'com/example/hook/Mixin.java': HOOK_MIXIN,
    'com/example/hook/At.java': HOOK_AT,
    'com/example/hook/Inject.java': HOOK_INJECT,
    'com/example/demo/mixin/DeepMixin.java': DEEP_MIXIN,
    'com/example/risky/RiskyMod.java': RISKY_MOD,
  })
  const list = [
    'com/example/hook/Mixin.java',
    'com/example/hook/At.java',
    'com/example/hook/Inject.java',
    'com/example/demo/mixin/DeepMixin.java',
    'com/example/risky/RiskyMod.java',
  ]
  run('javac', ['--release', '17', '-d', classes, ...list], sources)

  // deep mixin jar: fabric metadata + mixin config + compiled classes
  const deepStaging = path.join(work, 'deep')
  await mkdir(path.join(deepStaging, 'META-INF'), { recursive: true })
  await writeFile(path.join(deepStaging, 'fabric.mod.json'), FABRIC_MOD_JSON, 'utf8')
  await writeFile(path.join(deepStaging, 'deep.mixins.json'), DEEP_MIXINS_JSON, 'utf8')
  await cpTree(classes, deepStaging)
  const deepJar = await buildJar(deepStaging, path.join(work, 'deep.jar'))

  // risky jar
  const riskyStaging = path.join(work, 'risky')
  await mkdir(riskyStaging, { recursive: true })
  await writeFile(path.join(riskyStaging, 'fabric.mod.json'), FABRIC_MOD_JSON, 'utf8')
  await cpTree(path.join(classes, 'com/example/risky'), path.join(riskyStaging, 'com/example/risky'))
  const riskyJar = await buildJar(riskyStaging, path.join(work, 'risky.jar'))

  // signed-but-tampered jar: digest in the manifest does not match the entry
  const signedStaging = path.join(work, 'signed')
  await mkdir(path.join(signedStaging, 'META-INF'), { recursive: true })
  await writeFile(path.join(signedStaging, 'fabric.mod.json'), FABRIC_MOD_JSON, 'utf8')
  await writeFile(
    path.join(signedStaging, 'META-INF/MANIFEST.MF'),
    [
      'Manifest-Version: 1.0',
      'Created-By: dsh-mc-decompiler test fixture',
      '',
      'Name: fabric.mod.json',
      'SHA-256-Digest: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      '',
    ].join('\r\n'),
    'utf8',
  )
  await writeFile(
    path.join(signedStaging, 'META-INF/DEMO.SF'),
    ['Signature-Version: 1.0', 'SHA-256-Digest-Manifest: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', ''].join('\r\n'),
    'utf8',
  )
  const signedJar = await buildJar(signedStaging, path.join(work, 'signed-tampered.jar'), true)

  // changelog jar
  const changelogStaging = path.join(work, 'changelog')
  await mkdir(changelogStaging, { recursive: true })
  await writeFile(path.join(changelogStaging, 'fabric.mod.json'), FABRIC_MOD_JSON, 'utf8')
  await writeFile(path.join(changelogStaging, 'CHANGELOG.md'), '# 1.0.0\n\n- demo_changelog_marker shipped\n', 'utf8')
  const changelogJar = await buildJar(changelogStaging, path.join(work, 'changelog.jar'))

  const config = normalizeConfig({ outputRoot: outRoot, generateGradleProject: true, maxConcurrentTasks: 1 })
  const ctx = { cwd: pluginRoot, pluginRoot, config }
  const call = (jarPath, args) => executeDecompileTool({ iOwnTheRights: true, target: jarPath, ...args }, ctx)

  /* ------------------------------ signature ------------------------------ */
  const unsigned = await call(jar0, { mode: 'signature' })
  eq('unsigned jar reports unsigned', unsigned.signature.status, 'unsigned')
  check('unsigned jar has no signers', unsigned.signature.signers.length === 0)

  const tampered = await call(signedJar, { mode: 'signature' })
  eq('tampered jar reports modified', tampered.signature.status, 'modified')
  check('tampered jar lists the modified entry', tampered.signature.modifiedEntries.length >= 1, JSON.stringify(tampered.signature.modifiedEntries))
  check('tampered jar recorded a signature file', tampered.signature.signatureFiles.length >= 1)

  /* -------------------------------- mixin -------------------------------- */
  const mixinDir = path.join(work, 'mixin-out')
  const mixin = await call(deepJar, { mode: 'mixin', outputDir: mixinDir })
  eq('mixin: one config parsed', mixin.mixinAnalysis.configs.length, 1)
  eq('mixin: one mixin class analysed', mixin.mixinAnalysis.classes.length, 1)
  eq('mixin: two hooks found', mixin.mixinAnalysis.totalHooks, 2)
  check('mixin: hook kind is inject', mixin.mixinAnalysis.classes[0].hooks.every((hook) => hook.kind === 'inject'))
  check('mixin: target class read from @Mixin', mixin.mixinAnalysis.classes[0].targets.includes('net.minecraft.server.level.ServerPlayer'), JSON.stringify(mixin.mixinAnalysis.classes[0].targets))
  check('mixin: @At INVOKE captured', mixin.mixinAnalysis.classes[0].hooks.some((hook) => (hook.at ?? '') === 'INVOKE' && (hook.atTarget ?? '').includes('Entity')))
  check('mixin: markdown report written', existsSync(path.join(mixinDir, 'mixin-report.md')))
  eq('mixin: report path echoed', mixin.mixinAnalysis.markdownPath, path.join(mixinDir, 'mixin-report.md'))

  /* ------------------------------- bytecode ------------------------------ */
  const bytecode = await call(jar0, { mode: 'bytecode' })
  eq('bytecode: class name resolved', bytecode.bytecode.className, 'com.example.demo.DemoMod')
  check('bytecode: listing mentions an invoke', bytecode.bytecode.text.includes('invoke'))
  check('bytecode: at least one method has code', bytecode.bytecode.methodsWithCode >= 1)
  const bytecodeDir = path.join(work, 'bytecode-out')
  const bytecodeSaved = await call(jar0, { mode: 'bytecode', className: 'com.example.demo.DemoMod', outputDir: bytecodeDir })
  check('bytecode: listing written to disk', existsSync(String(bytecodeSaved.bytecode.listingPath)))
  let bytecodeError
  try {
    await call(jar0, { mode: 'bytecode', className: 'does.not.Exist' })
  } catch (error) {
    bytecodeError = error
  }
  eq('bytecode: unknown class rejected', bytecodeError?.code, 'E_BAD_ARGUMENT')

  /* -------------------------------- strings ------------------------------ */
  const stringsReport = await call(riskyJar, { mode: 'strings' })
  check('strings: found literals', stringsReport.strings.uniqueStrings > 0, String(stringsReport.strings.uniqueStrings))
  check('strings: contains fixture marker', stringsReport.strings.entries.some((entry) => entry.value.includes('demo_risky_fixture')))
  const stringsDir = path.join(work, 'strings-out')
  const stringsSaved = await call(riskyJar, { mode: 'strings', outputDir: stringsDir })
  check('strings: txt export written', existsSync(path.join(stringsDir, 'strings.txt')), JSON.stringify(stringsSaved.strings.outputPath))
  check('strings: json export written', existsSync(path.join(stringsDir, 'strings.json')))
  const longStrings = await call(riskyJar, { mode: 'strings', minLength: 40 })
  check('strings: minLength filters short literals', longStrings.strings.uniqueStrings <= stringsReport.strings.uniqueStrings)

  /* --------------------------------- risks ------------------------------- */
  const risks = await call(riskyJar, { mode: 'risks' })
  check('risks: findings reported', risks.risks.findings.length > 0, String(risks.risks.findings.length))
  const categories = new Set(risks.risks.findings.map((finding) => finding.category))
  check('risks: command category', categories.has('command'), JSON.stringify([...categories]))
  check('risks: file IO category', categories.has('file-io'))
  check('risks: network category', categories.has('network'))
  check('risks: reflection category', categories.has('reflection'))
  check('risks: native category', categories.has('native'))
  check('risks: highest severity is set', risks.risks.highest !== 'none')

  /* --------------------------------- graph ------------------------------- */
  const graphDir = path.join(work, 'graph-out')
  const graph = await call(deepJar, { mode: 'graph', outputDir: graphDir })
  check('graph: nodes found', graph.graph.nodes >= 2, String(graph.graph.nodes))
  check('graph: mermaid file written', existsSync(String(graph.graph.mermaidPath)))
  const mermaid = await readFile(String(graph.graph.mermaidPath), 'utf8')
  check('graph: mermaid starts with graph LR', mermaid.includes('graph LR'))
  check('graph: markdown outline written', existsSync(String(graph.graph.markdownPath)))

  /* ------------------------------- changelog ----------------------------- */
  const changelog = await call(changelogJar, { mode: 'changelog' })
  eq('changelog: bundled file used', changelog.changelog.source, 'jar')
  check('changelog: body returned', (changelog.changelog.text ?? '').includes('demo_changelog_marker'))
  const changelogDiff = await call(changelogJar, { mode: 'changelog', compareTarget: jar0 })
  check('changelog: diff mode accepted', changelogDiff.changelog.source === 'jar' || changelogDiff.changelog.source === 'diff')

  /* -------------------------------- gradle ------------------------------- */
  const gradleDir = path.join(work, 'gradle-out')
  const gradle = await call(jar0, { mode: 'gradle', outputDir: gradleDir })
  check('gradle: build.gradle written', existsSync(path.join(gradleDir, 'build.gradle')))
  check('gradle: settings.gradle written', existsSync(path.join(gradleDir, 'settings.gradle')))
  check('gradle: README written', existsSync(path.join(gradleDir, 'README.md')))
  const gradleAgain = await call(jar0, { mode: 'gradle', outputDir: gradleDir })
  check('gradle: existing files are kept, not overwritten', gradleAgain.gradle.skipped.length > 0, JSON.stringify(gradleAgain.gradle.skipped))

  /* ------------------------------- blacklist ----------------------------- */
  const excludedStrings = await call(riskyJar, { mode: 'strings', exclude: ['com/example/**'] })
  check('exclude: risky package skipped', excludedStrings.strings.excludedClasses >= 1, String(excludedStrings.strings.excludedClasses))
  check('exclude: nothing found after excluding everything', excludedStrings.strings.uniqueStrings === 0)
  const excludedDecompile = await call(jar0, {
    mode: 'decompile',
    outputDir: path.join(work, 'decompile-excluded'),
    only: ['com.example.demo.DemoMod'],
    exclude: ['com/example/**'],
  })
  check('exclude: decompile warns when every class is filtered', excludedDecompile.warnings.some((warning) => warning.includes('blacklist')))

  /* ------------------------------ concurrency ---------------------------- */
  let active = 0
  let peak = 0
  const tasks = [0, 1, 2].map(() =>
    withConcurrencyLimit('selftest', 1, async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 25))
      active -= 1
    }),
  )
  await Promise.all(tasks)
  eq('limit: peak concurrency respected', peak, 1)
  eq('limit: lane drained', laneStats('selftest').active, 0)

  /* -------------------------- gradle after decompile --------------------- */
  const decompiled = await call(jar0, { mode: 'decompile', outputDir: path.join(work, 'decompile-gradle') })
  check('decompile: gradle project generated automatically', decompiled.gradle !== undefined)
  check('decompile: settings.gradle on disk', existsSync(path.join(work, 'decompile-gradle', 'settings.gradle')))

  await rm(work, { recursive: true, force: true })

  if (failures.length > 0) {
    process.stderr.write(`${failures.length} check(s) failed:\n${failures.map((line) => `  - ${line}`).join('\n')}\n`)
  }
  process.stdout.write(`features-v5: ${passed} passed, ${failures.length} failed\n`)
  process.exitCode = failures.length === 0 ? 0 : 1
}

async function cpTree(from, to) {
  const { readdir, copyFile, stat } = await import('node:fs/promises')
  await mkdir(to, { recursive: true })
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name)
    const destination = path.join(to, entry.name)
    if (entry.isDirectory()) await cpTree(source, destination)
    else if ((await stat(source)).isFile()) await copyFile(source, destination)
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`)
  process.exitCode = 1
})
