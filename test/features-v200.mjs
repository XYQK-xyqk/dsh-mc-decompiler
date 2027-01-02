/**
 * v2.0.0 — four capabilities that all answer "what does a consumer see?".
 *
 * 1. A published jar can be the older side of `api-compat` / `semver`. The bytes
 *    are read with the repository's own zip and classfile readers, so the jar
 *    side needs no compiler and no third-party library: public and protected
 *    types only, synthetic and bridge members left out, enum scaffolding ignored.
 * 2. Every report can be exported as SARIF 2.1.0, and `fix-loop` runs three
 *    read-only checks and hands their findings to `refactor-patch`, which writes
 *    the hunks a person reviews.
 * 3. Four more targets: NeoForge 1.21.4, and Fabric 1.20.1 / 1.21.1 / 1.21.4 with
 *    a full registration surface (entry point, registry, events, network, datagen).
 *    NeoForge 1.21.1+ is generated with ModDevGradle.
 * 4. Two autofix rules for the security findings (deserialisation allowlist, zip
 *    entry traversal) plus an import block for the types a rewrite introduces.
 *
 * The jars this suite compares against are built here from classes this file
 * writes and compiles with the local JDK; no third-party jar is opened and no
 * source is copied into the repository.
 */

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v200-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const forwardSchema = await load('forward/schema.js')
const forwardRun = await load('forward/run.js')
const apisurface = await load('forward/engineering/apisurface.js')
const forward = await load('forward/index.js')
const tiers = await load('common/tiers.js')
const workspaceSchema = await load('workspace/schema.js')
const workspaceRun = await load('workspace/run.js')
const workspaceTypes = await load('workspace/types.js')
const authorSchema = await load('author/schema.js')
const authorRun = await load('author/run.js')
const targets = await load('author/targets.js')
const zipper = await load('core/zipper.js')

const forwardArgs = (raw) => forwardSchema.parseForwardArgs({ ...raw }, { cwd: base, enabled: true, engineering: true })

let passed = 0
let failed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write('  ok   ' + name + '\n')
  } catch (error) {
    failed += 1
    process.stdout.write('  FAIL ' + name + ' — ' + (error && error.message ? error.message : String(error)) + '\n')
  }
}

let projectCounter = 0

async function project(files) {
  projectCounter += 1
  const root = path.join(base, 'p' + String(projectCounter))
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, 'gradle.properties'), 'mod_id=demo\nmod_version=1.0.0\n', 'utf8')
  for (const [name, text] of Object.entries(files)) {
    const target = path.join(root, name)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, text, 'utf8')
  }
  return root
}

async function compat(older, current) {
  const report = await forwardRun.runForward(forwardArgs({ mode: 'api-compat', root: current, compareTarget: older }))
  const rows = report.data?.tables?.find((table) => table.title === 'Breaking changes')?.rows ?? []
  return { report, rows, breaking: Number(report.data?.breaking ?? 0) }
}

async function nextVersion(older, current) {
  const report = await forwardRun.runForward(forwardArgs({ mode: 'semver', root: current, compareTarget: older }))
  return report.data?.next
}

/** Compile the Java sources of a project and pack the classes into a jar. */
async function buildJar(root, jarPath) {
  const sourceRoot = path.join(root, 'src', 'main', 'java')
  const classes = path.join(base, 'classes' + String(projectCounter += 1))
  await mkdir(classes, { recursive: true })
  const files = []
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.name.endsWith('.java')) files.push(full)
    }
  }
  await walk(sourceRoot)
  const javac = process.env.JAVA_HOME === undefined
    ? 'C:/Program Files/Java/jdk-25/bin/javac.exe'
    : path.join(process.env.JAVA_HOME, 'bin', 'javac.exe')
  await run(existsSync(javac) ? javac : 'javac', ['-d', classes, ...files], { windowsHide: true })
  const entries = []
  async function pack(directory, prefix) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      const name = prefix === '' ? entry.name : prefix + '/' + entry.name
      if (entry.isDirectory()) await pack(full, name)
      else if (entry.name.endsWith('.class')) entries.push({ name, data: await readFile(full) })
    }
  }
  await pack(classes, '')
  await zipper.writeZip(jarPath, entries)
  return jarPath
}

const CORE = `package demo;

import java.util.ArrayList;
import java.util.List;

public class Api {
    public int count() { return 0; }

    public String boxed(Integer value) { return String.valueOf(value); }

    public List<String> wrap(List<String> input) { return new ArrayList<>(input); }

    public static class Inner {
        public int depth() { return 1; }
    }
}
`

const CHILD = `package demo;

public class Child extends Api {
    @Override
    public String boxed(Integer value) { return "child"; }
}
`

const SHAPE = `package demo;

public interface Shape {
    default String describe() { return "shape"; }
    static int sides() { return 0; }
}
`

const COLOR = `package demo;

public enum Color {
    RED, GREEN
}
`

const JAVA_PROJECT = {
  'src/main/java/demo/Api.java': CORE,
  'src/main/java/demo/Child.java': CHILD,
  'src/main/java/demo/Shape.java': SHAPE,
  'src/main/java/demo/Color.java': COLOR,
}

console.log('\n[1] a jar is a readable older side')

const jarRoot = await project(JAVA_PROJECT)
const jarPath = await buildJar(jarRoot, path.join(base, 'demo.jar'))

await check('the jar surface reads types, members and generic signatures', async () => {
  const types = await apisurface.extractJarSurface(jarPath)
  const api = types.find((type) => type.fqn === 'demo.Api')
  assert(api !== undefined, 'demo.Api missing from the jar surface')
  const wrap = api.members.find((member) => member.name === 'wrap')
  assert(wrap !== undefined, 'wrap(List) missing')
  assert(wrap.params.join(',') === 'List<String>', `wrap params read as ${wrap.params.join(',')}`)
  assert(wrap.type === 'List<String>', `wrap return read as ${wrap.type}`)
})

await check('a nested class is its own dotted type', async () => {
  const types = await apisurface.extractJarSurface(jarPath)
  assert(types.some((type) => type.fqn === 'demo.Api.Inner'), 'demo.Api.Inner missing')
})

await check('the compiler bridge of a covariant override is not a member', async () => {
  const types = await apisurface.extractJarSurface(jarPath)
  const child = types.find((type) => type.fqn === 'demo.Child')
  const boxed = child.members.filter((member) => member.name === 'boxed')
  assert(boxed.length === 1, `expected one boxed member, got ${String(boxed.length)}`)
})

await check('enum scaffolding stays out of the surface', async () => {
  const types = await apisurface.extractJarSurface(jarPath)
  const color = types.find((type) => type.fqn === 'demo.Color')
  const names = color.members.map((member) => member.name)
  assert(!names.includes('values'), 'values() should be ignored')
  assert(!names.includes('valueOf'), 'valueOf() should be ignored')
})

await check('an interface default and static member keep their shape', async () => {
  const types = await apisurface.extractJarSurface(jarPath)
  const shape = types.find((type) => type.fqn === 'demo.Shape')
  const describe = shape.members.find((member) => member.name === 'describe')
  const sides = shape.members.find((member) => member.name === 'sides')
  assert(describe.modifiers.includes('default'), 'describe should be default')
  assert(sides.modifiers.includes('static'), 'sides should be static')
})

await check('the same source compared with its own jar is not a breaking change', async () => {
  const { breaking, report } = await compat(jarPath, jarRoot)
  assert(breaking === 0, `expected 0 breaking, got ${String(breaking)}: ${report.summary}`)
  assert((await nextVersion(jarPath, jarRoot)) === '1.0.1', 'a compatible change should be a patch')
})

await check('a change made after the jar was published is reported', async () => {
  const changed = await project({
    ...JAVA_PROJECT,
    'src/main/java/demo/Api.java': CORE.replace('public int count() { return 0; }', 'public long count() { return 0L; }'),
  })
  const { rows, breaking } = await compat(jarPath, changed)
  assert(breaking === 1, `expected 1 breaking, got ${String(breaking)}`)
  assert(rows.some((row) => row.join(' ').includes('returns')), 'the row should name the return type change')
  assert((await nextVersion(jarPath, changed)) === '2.0.0', 'a narrowing change should be a major bump')
})

await check('a jar path that does not exist is rejected with a clear message', async () => {
  let message = ''
  try {
    await compat(path.join(base, 'missing.jar'), jarRoot)
  } catch (error) {
    message = error && error.message ? error.message : String(error)
  }
  assert(message.includes('compareTarget does not exist'), `unexpected message: ${message}`)
})

console.log('\n[2] SARIF')

const sampleReport = {
  ok: false,
  mode: 'perf-scan',
  copyrightNotice: 'notice',
  summary: 'two findings',
  root: 'C:/proj',
  files: [],
  findings: [
    { file: 'src/main/java/demo/A.java', line: 12, severity: 'error', code: 'PERF_MAIN_THREAD_IO', message: 'blocking read', suggestion: 'move it off the tick' },
    { file: 'src/main/java/demo/B.java', line: 3, severity: 'warning', code: 'PERF_MAIN_THREAD_IO', message: 'blocking read' },
    { file: 'src/main/java/demo/C.java', line: 7, severity: 'info', code: 'PERF_CLEAN', message: 'clean' },
  ],
  errors: [],
  warnings: [],
  infos: [],
  notes: [],
  nextSteps: [],
}

await check('the log is SARIF 2.1.0 with one driver', async () => {
  const log = tiers.toSarifLog(sampleReport)
  assert(log.$schema.includes('sarif-2.1.0'), 'schema url missing')
  assert(log.version === '2.1.0', `version read as ${String(log.version)}`)
  assert(log.runs.length === 1, 'expected one run')
})

await check('rules are deduplicated by code', async () => {
  const log = tiers.toSarifLog(sampleReport)
  const ids = log.runs[0].tool.driver.rules.map((rule) => rule.id)
  assert(ids.length === 2, `expected 2 rules, got ${String(ids.length)}`)
  assert(ids.includes('PERF_MAIN_THREAD_IO'), 'the perf rule is missing')
})

await check('severity maps to a SARIF level', async () => {
  const log = tiers.toSarifLog(sampleReport)
  const levels = log.runs[0].results.map((result) => result.level)
  assert(levels[0] === 'error', `error finding read as ${String(levels[0])}`)
  assert(levels[1] === 'warning', `warning finding read as ${String(levels[1])}`)
  assert(levels[2] === 'note', `info finding read as ${String(levels[2])}`)
})

await check('a result carries a location and a stable fingerprint', async () => {
  const first = tiers.toSarifLog(sampleReport)
  const second = tiers.toSarifLog(sampleReport)
  const result = first.runs[0].results[0]
  assert(result.locations[0].physicalLocation.artifactLocation.uri === 'src/main/java/demo/A.java', 'uri mismatch')
  assert(result.locations[0].physicalLocation.region.startLine === 12, 'startLine mismatch')
  assert(result.partialFingerprints['dshFinding/v1'] === second.runs[0].results[0].partialFingerprints['dshFinding/v1'], 'fingerprint should be stable')
})

await check('the suggestion travels as a property, not as a fabricated fix', async () => {
  const log = tiers.toSarifLog(sampleReport)
  const result = log.runs[0].results[0]
  assert(result.properties.suggestion === 'move it off the tick', 'suggestion missing')
  assert(result.fixes === undefined, 'a finding has no replacement text, so no fix should be invented')
})

await check('sarif is a report tier that fills data.sarif', async () => {
  assert(tiers.REPORT_TIERS.includes('sarif'), 'sarif should be a tier')
  assert(tiers.asReportTier('sarif') === 'sarif', 'asReportTier should accept sarif')
  const trimmed = tiers.applyReportTier({ ...sampleReport }, 'sarif')
  assert(trimmed.data !== undefined && trimmed.data.sarif.version === '2.1.0', 'data.sarif missing')
})

await check('the workspace writes a .sarif file from a stored report', async () => {
  const reportPath = path.join(base, 'perf.raw.json')
  await writeFile(reportPath, JSON.stringify(sampleReport, null, 2), 'utf8')
  const args = workspaceSchema.parseWorkspaceArgs({ mode: 'reports', action: 'sarif', path: reportPath }, { cwd: base, enabled: true })
  const report = await workspaceRun.runWorkspace(args)
  assert(report.ok === true, 'the sarif export should succeed')
  const written = report.data.sarifPath
  assert(typeof written === 'string' && written.endsWith('.sarif'), 'no .sarif path in the report')
  const text = await readFile(written, 'utf8')
  assert(text.includes('"version": "2.1.0"'), 'the written log is not SARIF 2.1.0')
})

console.log('\n[3] fix-loop')

const loopRoot = await project({
  'src/main/java/demo/Risky.java': `package demo;

import java.io.InputStream;
import java.io.ObjectInputStream;
import java.util.zip.ZipEntry;

public final class Risky {
    public static Object load(InputStream in) throws Exception {
        ObjectInputStream stream = new ObjectInputStream(in);
        return stream.readObject();
    }

    public static String name(ZipEntry entry) {
        String name = entry.getName();
        return name;
    }
}
`,
})

await check('the fix-loop preset runs its three checks and the patch stage', async () => {
  const args = workspaceSchema.parseWorkspaceArgs({ mode: 'pipeline', preset: 'fix-loop', root: loopRoot }, { cwd: loopRoot, enabled: true })
  const report = await workspaceRun.runWorkspace(args)
  const stages = report.data.stages.map((stage) => stage.stage)
  assert(stages.includes('cross-platform-precheck'), 'cross-platform-precheck missing')
  assert(stages.includes('recipe-audit'), 'recipe-audit missing')
  assert(stages.includes('perf-scan'), 'perf-scan missing')
  assert(stages.includes('refactor-patch'), 'refactor-patch missing')
})

await check('a deserialisation call becomes an allowlist rewrite', async () => {
  const patch = await readFile(path.join(loopRoot, 'patches', 'refactor-suggestions.patch'), 'utf8')
  assert(patch.includes('resolveClass'), 'the allowlist override is missing')
  assert(patch.includes('ALLOWED_TYPES'), 'the allowlist name is missing')
})

await check('a zip entry name gets a traversal guard', async () => {
  const patch = await readFile(path.join(loopRoot, 'patches', 'refactor-suggestions.patch'), 'utf8')
  assert(patch.includes('normalize()'), 'the normalize call is missing')
  assert(patch.includes('startsWith(OUTPUT_ROOT)'), 'the containment check is missing')
})

await check('the imports a rewrite introduces are added', async () => {
  const patch = await readFile(path.join(loopRoot, 'patches', 'refactor-suggestions.patch'), 'utf8')
  assert(patch.includes('+import java.io.ObjectStreamClass;'), 'ObjectStreamClass import missing')
  assert(patch.includes('+import java.io.InvalidClassException;'), 'InvalidClassException import missing')
})

await check('the generated hunks agree with their own line counts', async () => {
  const patch = await readFile(path.join(loopRoot, 'patches', 'refactor-suggestions.patch'), 'utf8')
  const rows = patch.split('\n')
  for (let index = 0; index < rows.length; index += 1) {
    const header = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(rows[index] ?? '')
    if (header === null) continue
    let oldSide = 0
    let newSide = 0
    let cursor = index + 1
    while (cursor < rows.length && !String(rows[cursor]).startsWith('@@') && !String(rows[cursor]).startsWith('--- ')) {
      const line = String(rows[cursor])
      if (line.startsWith('-')) oldSide += 1
      else if (line.startsWith('+')) newSide += 1
      else if (line.startsWith(' ')) {
        oldSide += 1
        newSide += 1
      }
      cursor += 1
    }
    assert(oldSide === Number(header[2]), `hunk at line ${String(index + 1)}: header says ${header[2]} old lines, content has ${String(oldSide)}`)
    assert(newSide === Number(header[4]), `hunk at line ${String(index + 1)}: header says ${header[4]} new lines, content has ${String(newSide)}`)
  }
})

console.log('\n[4] targets')

await check('fabric 1.21.1 resolves to a Java 21 target', async () => {
  const target = targets.resolveTarget('fabric', '1.21.1')
  assert(target.javaVersion === 21, `java version read as ${String(target.javaVersion)}`)
  assert(target.gradleDsl === 'loom', `gradle dsl read as ${String(target.gradleDsl)}`)
})

await check('neoforge 1.21.4 resolves on the moddev line', async () => {
  const target = targets.resolveTarget('neoforge', '1.21.4')
  assert(target.loaderVersion === '21.4.121', `loader version read as ${target.loaderVersion}`)
  assert(target.gradleDsl === 'moddev', `gradle dsl read as ${String(target.gradleDsl)}`)
})

await check('an unknown target is refused', async () => {
  assert(targets.resolveTarget('fabric', '9.9.9') === undefined, 'an unknown target should resolve to nothing')
  let code = ''
  try {
    authorSchema.parseAuthorArgs(
      { iUnderstandOriginality: true, mode: 'scaffold', loader: 'fabric', mcVersion: '9.9.9', modId: 'demo' },
      { cwd: base, enabled: true },
    )
  } catch (error) {
    code = error && error.code ? error.code : ''
  }
  assert(code === 'E_TARGET_UNSUPPORTED', `expected E_TARGET_UNSUPPORTED, got ${code}`)
})

const fabricRoot = path.join(base, 'fabric-project')
await check('a fabric scaffold carries its metadata, entry point and loom', async () => {
  const parsed = authorSchema.parseAuthorArgs(
    { iUnderstandOriginality: true, mode: 'scaffold', loader: 'fabric', mcVersion: '1.21.1', modId: 'demo_fabric', modName: 'Demo', packageName: 'com.example.fabric', outputDir: fabricRoot },
    { cwd: base, enabled: true },
  )
  const report = await authorRun.runAuthoring(parsed, { cwd: base })
  assert(report.ok === true, 'the scaffold should succeed')
  const metadata = await readFile(path.join(fabricRoot, 'src/main/resources/fabric.mod.json'), 'utf8')
  assert(metadata.includes('"entrypoints"'), 'fabric.mod.json has no entrypoints')
  assert(metadata.includes('fabric-datagen'), 'the datagen entry point is missing')
  const main = await readFile(path.join(fabricRoot, 'src/main/java/com/example/fabric/DemoFabricMod.java'), 'utf8')
  assert(main.includes('ModInitializer'), 'the entry point does not implement ModInitializer')
  const build = await readFile(path.join(fabricRoot, 'build.gradle'), 'utf8')
  assert(build.includes('fabric-loom'), 'fabric-loom is missing')
})

await check('a fabric scaffold also writes events, network and datagen', async () => {
  const files = await readdir(path.join(fabricRoot, 'src/main/java/com/example/fabric'), { recursive: true })
  const joined = files.join(' ')
  assert(joined.includes('FabricEvents.java'), 'events skeleton missing')
  assert(joined.includes('FabricNetwork.java'), 'network skeleton missing')
  assert(joined.includes('FabricDatagen.java'), 'datagen skeleton missing')
})

const neoRoot = path.join(base, 'neo-project')
await check('neoforge 1.21.4 is generated with ModDevGradle', async () => {
  const parsed = authorSchema.parseAuthorArgs(
    { iUnderstandOriginality: true, mode: 'scaffold', loader: 'neoforge', mcVersion: '1.21.4', modId: 'demo_neo', modName: 'Demo', packageName: 'com.example.neo', outputDir: neoRoot },
    { cwd: base, enabled: true },
  )
  await authorRun.runAuthoring(parsed, { cwd: base })
  const build = await readFile(path.join(neoRoot, 'build.gradle'), 'utf8')
  assert(build.includes('net.neoforged.moddev'), 'moddev plugin missing')
  assert(build.includes('neoForge {'), 'moddev version block missing')
  assert(!build.includes('net.neoforged.gradle.userdev'), 'the old userdev plugin is still there')
})

await check('the fabric scaffold passes its own check', async () => {
  const parsed = authorSchema.parseAuthorArgs(
    { iUnderstandOriginality: true, mode: 'check', loader: 'fabric', mcVersion: '1.21.1', modId: 'demo_fabric', packageName: 'com.example.fabric', outputDir: fabricRoot },
    { cwd: base, enabled: true },
  )
  const report = await authorRun.runAuthoring(parsed, { cwd: base })
  const errors = report.checks.findings.filter((entry) => entry.severity === 'error')
  assert(errors.length === 0, `the checker reported ${String(errors.length)} error(s): ${errors.map((entry) => entry.code).join(',')}`)
})

await check('build-matrix puts a fabric and a neoforge platform side by side', async () => {
  const matrixRoot = await project({})
  const report = await forwardRun.runForward(forwardArgs({
    mode: 'build-matrix',
    root: matrixRoot,
    targets: ['fabric 1.21.1', 'neoforge 1.21.4'],
    write: true,
  }))
  assert(report.ok === true, 'the matrix should generate')
  const settings = await readFile(path.join(matrixRoot, 'settings.gradle.kts'), 'utf8')
  assert(settings.includes('1.21.1-fabric'), 'the fabric platform is missing from settings.gradle.kts')
  assert(settings.includes('1.21.4-neoforge'), 'the neoforge platform is missing from settings.gradle.kts')
  const fabricScript = await readFile(path.join(matrixRoot, 'platforms', '1.21.1-fabric', 'build.gradle.kts'), 'utf8')
  assert(fabricScript.includes('fabric-loom'), 'the fabric platform script has no loom plugin')
})

console.log('\n[5] contract')

await check('the forward contract names the jar side', async () => {
  const description = String(forward.FORWARD_DESCRIPTION)
  assert(description.includes('compareTarget') && description.includes('jar'), 'the description does not mention a jar older side')
})

await check('sarif and fix-loop are part of the workspace vocabulary', async () => {
  assert(workspaceTypes.WORKSPACE_ACTIONS.includes('sarif'), 'sarif action missing')
  const args = workspaceSchema.parseWorkspaceArgs({ mode: 'pipeline', preset: 'fix-loop', root: base }, { cwd: base, enabled: true })
  assert(args.preset === 'fix-loop', 'fix-loop preset missing')
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1
