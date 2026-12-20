/**
 * v4.2.1 — decompile stage content rewriting defaults with a mounted mapping.
 *
 * The synthetic mod used here is written by this suite and compiled with javac;
 * it exists only to exercise `decompileStage` without using third-party code or
 * the network. The mapping table maps the SRG member tokens to readable names.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined ? path.join(here, '..', 'lib') : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : `${libRoot}${path.sep}`).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v421-fixes-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const pipeline = await load('workspace/pipeline.js')
const zipper = await load('core/zipper.js')

let passed = 0
let failed = 0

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

async function walk(dir, root = dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name)
    if (entry.isDirectory()) await walk(absolute, root, out)
    else if (entry.isFile()) out.push(path.relative(root, absolute).split(path.sep).join('/'))
  }
  return out
}

const INJECT_JAVA = `package demo;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.METHOD)
public @interface Inject {
   String[] method() default {};
   At[] at() default {};
   boolean remap() default false;
}
`

const AT_JAVA = `package demo;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;

@Retention(RetentionPolicy.RUNTIME)
public @interface At {
   String value();
}
`

const SUBJECT_JAVA = `package demo;

public class Subject {
   public int f_67890_ = 3;

   public void m_12345_() {
   }

   public int use() {
      this.m_12345_();
      this.f_67890_ += 1;
      return this.f_67890_;
   }

   @Inject(method = "m_12345_", at = @At("HEAD"), remap = false)
   public void keepLiteral() {
   }

   @Inject(method = "m_12345_", at = @At("HEAD"))
   public void rewriteLiteral() {
   }
}
`

const TSRG = [
  'demo/Subject demo/Subject',
  '\tm_12345_ renamedMethod ()V',
  '\tf_67890_ renamedField',
  '',
].join('\n')

const javacPath =
  process.env.JAVA_HOME === undefined
    ? 'C:/Program Files/Java/jdk-25/bin/javac.exe'
    : path.join(process.env.JAVA_HOME, 'bin', 'javac.exe')
const javac = existsSync(javacPath) ? javacPath : 'javac'

try {
  const sourceDir = path.join(base, 'src')
  const classesDir = path.join(base, 'classes')
  await mkdir(path.join(sourceDir, 'demo'), { recursive: true })
  await writeFile(path.join(sourceDir, 'demo/Inject.java'), INJECT_JAVA, 'utf8')
  await writeFile(path.join(sourceDir, 'demo/At.java'), AT_JAVA, 'utf8')
  await writeFile(path.join(sourceDir, 'demo/Subject.java'), SUBJECT_JAVA, 'utf8')
  const compiled = spawnSync(
    javac,
    ['--release', '17', '-d', classesDir, path.join(sourceDir, 'demo/Inject.java'), path.join(sourceDir, 'demo/At.java'), path.join(sourceDir, 'demo/Subject.java')],
    { encoding: 'utf8', windowsHide: true },
  )
  assert.equal(compiled.status, 0, `javac failed: ${String(compiled.stderr || compiled.stdout)}`)

  const classFiles = await walk(classesDir)
  const jarPath = path.join(base, 'synthetic.jar')
  await zipper.writeZip(
    jarPath,
    await Promise.all(classFiles.map(async (relative) => ({ name: relative, data: await readFile(path.join(classesDir, relative)) }))),
  )
  const mappingPath = path.join(base, 'fixture.tsrg')
  await writeFile(mappingPath, TSRG, 'utf8')
  const mappingArgs = { mappingsSource: 'file', mappingsPath: mappingPath, mcVersion: '1.21.1' }
  const context = { pluginRoot: path.join(here, '..') }

  async function runDecompile(spec, outputName) {
    return pipeline.decompileStage(
      { id: 'decompile', tool: 'decompiler', mode: 'decompile', usesMapping: true, ...spec },
      jarPath,
      { cwd: base, outputDir: path.join(base, outputName) },
      context,
      mappingArgs,
      {},
    )
  }

  const defaultDir = path.join(base, 'out-default')
  const defaultResult = await runDecompile({}, 'out-default')
  const defaultSource = await readFile(path.join(defaultDir, 'demo/Subject.java'), 'utf8').catch(() => '')

  const optOutDir = path.join(base, 'out-opt-out')
  const optOutResult = await runDecompile({ args: { renameContent: false } }, 'out-opt-out')
  const optOutSource = await readFile(path.join(optOutDir, 'demo/Subject.java'), 'utf8').catch(() => '')

  const unmappedDir = path.join(base, 'out-unmapped')
  const unmappedResult = await pipeline.decompileStage(
    { id: 'decompile', tool: 'decompiler', mode: 'decompile', usesMapping: true },
    jarPath,
    { cwd: base, outputDir: unmappedDir },
    context,
    {},
    {},
  )
  const unmappedSource = await readFile(path.join(unmappedDir, 'demo/Subject.java'), 'utf8').catch(() => '')

  await check('decompileStage defaults to rewriting member references when a mapping is mounted', async () => {
    assert.equal(defaultResult.ok, true, 'default decompile should succeed: ' + defaultResult.summary)
    assert.ok(defaultSource !== '', 'decompiled Subject.java missing')
    assert.ok(/this\.renamedMethod\s*\(/.test(defaultSource), 'method call was not rewritten: ' + defaultSource)
    assert.ok(/this\.renamedField/.test(defaultSource), 'field reference was not rewritten: ' + defaultSource)
    assert.ok(!/this\.m_12345_\s*\(/.test(defaultSource), 'raw SRG method call should not remain outside annotations')
    assert.ok(defaultResult.findings.some((entry) => String(entry.message).includes('remap = false')), 'mixin warning missing')
  })

  await check('default rewriteMixinStrings keeps remap = false literals and rewrites the rest', async () => {
    assert.ok(/remap\s*=\s*false/.test(defaultSource), 'remap=false annotation missing from fixture output: ' + defaultSource)
    assert.match(defaultSource, /@Inject\([^\n]*method\s*=\s*\{?"m_12345_"\}?[^\n]*remap\s*=\s*false\)/, 'remap=false literal changed')
    const withoutRemapFalse = defaultSource.replace(/@Inject\([^\n]*remap\s*=\s*false\)/g, '')
    assert.match(withoutRemapFalse, /@Inject\([^\n]*method\s*=\s*\{?"renamedMethod"\}?/, 'remap-default literal was not rewritten')
    assert.match(withoutRemapFalse, /@At\("HEAD"\)/, 'At annotation missing')
  })

  await check('spec.args.renameContent=false turns the content rewrite off', async () => {
    assert.equal(optOutResult.ok, true, 'opt-out decompile should succeed: ' + optOutResult.summary)
    assert.ok(/this\.m_12345_\s*\(/.test(optOutSource), 'raw SRG method call should remain when renameContent=false: ' + optOutSource)
    assert.ok(/this\.f_67890_/.test(optOutSource), 'raw SRG field should remain when renameContent=false')
    assert.ok(!/renamedMethod/.test(optOutSource), 'method must not be rewritten when renameContent=false')
    assert.ok(!/renamedField/.test(optOutSource), 'field must not be rewritten when renameContent=false')
  })

  await check('decompileStage does not rewrite content when no mapping args were mounted', async () => {
    assert.equal(unmappedResult.ok, true, 'unmapped decompile should succeed: ' + unmappedResult.summary)
    assert.ok(/this\.m_12345_\s*\(/.test(unmappedSource), 'raw SRG method call should remain without mapping args')
    assert.ok(/this\.f_67890_/.test(unmappedSource), 'raw SRG field should remain without mapping args')
    assert.ok(!/renamedMethod|renamedField/.test(unmappedSource), 'content must not be rewritten without mapping args')
  })
} finally {
  await rm(base, { recursive: true, force: true })
}

console.log(`\n${passed}/${passed + failed} passed`)
if (failed > 0) process.exit(1)
