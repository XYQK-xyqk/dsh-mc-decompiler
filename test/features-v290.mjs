/**
 * v2.9.0 — a GPL exception does not always mean "linking".
 *
 * `GCC-exception-3.1`, `Autoconf-exception-3.0` and `Bison-exception-2.2` are
 * written for the GPL and all drop it to weak, exactly like the classpath
 * exception. What they relax is different though: not a link into the bundle, but
 * what the tool generates or ships beside it. Before this round they were
 * unrecognised, so a payload that legitimately carries one was reported as "not an
 * exception this audit applies to GPL-3.0" — a false sentence under a defensible
 * verdict. The tier and the sentence are what this suite pins.
 *
 * Every archive is written by this suite from plain strings; no third-party jar is
 * opened and nothing is redistributed.
 */

import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v290-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const zipper = await load('core/zipper.js')
const auditSchema = await load('audit/schema.js')
const auditRun = await load('audit/run.js')
const license = await load('audit/license.js')

const auditArgs = (raw) => auditSchema.parseAuditArgs({ ...raw, iOwnRights: undefined, iOwnTheRights: true }, { cwd: base, enabled: true })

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

const M = (declaration) => license.classifyDeclaration(declaration)
const verdictOf = (declaration, mainDeclaration = 'MIT') =>
  license.compatibility(M(mainDeclaration), M(declaration))
const byCode = (report, code) => report.findings.filter((entry) => entry.code === code)

const MANIFEST = 'Manifest-Version: 1.0\nCreated-By: dsh-mc-decompiler tests\n'
const MIT_TEXT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n'

async function payloadJar(relative, declaration) {
  const target = path.join(base, relative)
  await mkdir(path.dirname(target), { recursive: true })
  await zipper.writeZip(target, [
    { name: 'META-INF/MANIFEST.MF', data: MANIFEST },
    { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: path.basename(relative, '.jar'), version: '1.0.0', license: declaration }) },
  ])
  return target
}

const OUTPUT_EXCEPTIONS = [
  ['GPL-3.0-only WITH GCC-exception-3.1', 'GCC-exception-3.1', 'gpl-3.0'],
  ['GPL-3.0-only WITH Autoconf-exception-3.0', 'Autoconf-exception-3.0', 'gpl-3.0'],
  ['GPL-3.0-only WITH Bison-exception-2.2', 'Bison-exception-2.2', 'gpl-3.0'],
]

/* ------------------------------- [1] the three output exceptions */

process.stdout.write('\n[1] the three output exceptions\n')

await check('a compiler runtime exception drops the tier to weak', async () => {
  const got = M('GPL-3.0-only WITH GCC-exception-3.1')
  assert(got.license === 'gpl-3.0', 'family is ' + got.license)
  assert(got.copyleft === 'weak', 'copyleft is ' + got.copyleft)
  assert(got.exception === 'GCC-exception-3.1', 'exception is ' + got.exception)
  assert(got.exceptionRelaxed === true, 'the exception was not applied')
})

await check('a generated configure script exception does too', async () => {
  const got = M('GPL-3.0-only WITH Autoconf-exception-3.0')
  assert(got.license === 'gpl-3.0', 'family is ' + got.license)
  assert(got.copyleft === 'weak', 'copyleft is ' + got.copyleft)
  assert(got.exceptionRelaxed === true, 'the exception was not applied')
})

await check('a generated parser exception does too, on both GPL versions', async () => {
  for (const declaration of ['GPL-3.0-only WITH Bison-exception-2.2', 'GPL-2.0-only WITH Bison-exception-2.2']) {
    const got = M(declaration)
    assert(got.copyleft === 'weak', declaration + ' has copyleft ' + got.copyleft)
    assert(got.exceptionRelaxed === true, declaration + ' was not applied')
  }
})

await check('all three say what the tool generates, never what links in', async () => {
  for (const [declaration, name] of OUTPUT_EXCEPTIONS) {
    const verdict = verdictOf(declaration)
    assert(verdict.verdict === 'review', declaration + ' verdict is ' + verdict.verdict)
    assert(verdict.reason.includes('generates'), declaration + ' reason lost "generates": ' + verdict.reason)
    assert(verdict.reason.includes('not the code written against it'), declaration + ' reason lost the distinction')
    assert(!/covers linking/.test(verdict.reason), declaration + ' still says it covers linking: ' + verdict.reason)
    assert(verdict.reason.includes(name), declaration + ' reason does not name the exception')
  }
})

/* ------------------------------------------- [2] the spellings */

process.stdout.write('\n[2] the spellings that have to land on one name\n')

await check('the SPDX id without a version still resolves', async () => {
  const got = M('GPL-3.0-only WITH Bison-exception')
  assert(got.exception === 'Bison-exception-2.2', 'exception is ' + got.exception)
  assert(got.label === 'GPL-3.0-only WITH Bison-exception-2.2', 'label is ' + got.label)
})

await check('the prose form the FSF writes resolves to the same name', async () => {
  const got = M('GPL-3.0 with GCC Runtime Library Exception')
  assert(got.exception === 'GCC-exception-3.1', 'exception is ' + got.exception)
  assert(got.copyleft === 'weak', 'copyleft is ' + got.copyleft)
  assert(got.label === 'GPL-3.0 WITH GCC-exception-3.1', 'label is ' + got.label)
})

await check('lower case resolves and the label is canonical', async () => {
  const got = M('gpl-3.0 with gcc-exception-3.1')
  assert(got.exception === 'GCC-exception-3.1', 'exception is ' + got.exception)
  assert(got.label === 'GPL-3.0 WITH GCC-exception-3.1', 'label is ' + got.label)
})

/* ------------------------------------- [3] the two kinds differ */

process.stdout.write('\n[3] linking and output are two different sentences\n')

await check('a linking exception still says it covers linking', async () => {
  const verdict = verdictOf('GPL-2.0 WITH Classpath-exception-2.0')
  assert(verdict.reason.includes('covers linking'), 'the classpath sentence moved: ' + verdict.reason)
  assert(!verdict.reason.includes('generates'), 'the classpath sentence borrowed the output wording')
})

await check('the two kinds are recorded apart', async () => {
  const linking = M('GPL-2.0 WITH Classpath-exception-2.0')
  const output = M('GPL-3.0-only WITH GCC-exception-3.1')
  assert(linking.exceptionKind === 'linking', 'classpath kind is ' + linking.exceptionKind)
  assert(output.exceptionKind === 'output', 'GCC kind is ' + output.exceptionKind)
  assert(M('Apache-2.0 WITH LLVM-exception').exceptionKind === 'linking', 'LLVM is a linking exception')
})

await check('an exception on the wrong licence is still refused', async () => {
  for (const declaration of ['MIT WITH GCC-exception-3.1', 'Apache-2.0 WITH Bison-exception-2.2']) {
    const got = M(declaration)
    assert(got.exceptionRelaxed === false, declaration + ' was applied anyway')
    assert(got.copyleft === (declaration.startsWith('MIT') ? 'none' : 'none'), declaration + ' tier moved to ' + got.copyleft)
    const verdict = verdictOf(declaration)
    assert(verdict.reason.includes('is not an exception this audit applies to'), declaration + ' lost the refusal sentence: ' + verdict.reason)
  }
})

/* --------------------------------------------- [4] the identity */

process.stdout.write('\n[4] the licence keeps its identity\n')

await check('the family and the version suffix survive', async () => {
  const got = M('GPL-3.0-only WITH GCC-exception-3.1')
  assert(got.license === 'gpl-3.0', 'family is ' + got.license)
  assert(got.suffix === 'only', 'suffix is ' + got.suffix)
  assert(got.governing === 'gpl-3.0', 'governing is ' + got.governing)
  assert(got.arms === undefined, 'the exception invented arms')
})

await check('the version axis still runs on a bound licence', async () => {
  const verdict = verdictOf('GPL-3.0-only WITH GCC-exception-3.1', 'GPL-2.0')
  assert(verdict.verdict === 'review', 'verdict is ' + verdict.verdict)
  assert(verdict.reason.includes('generates'), 'the version axis dropped the exception sentence: ' + verdict.reason)
})

/* --------------------------------------------- [5] through a jar */

process.stdout.write('\n[5] a payload through a real jar\n')

const gccPayload = await payloadJar('lic/gcc-lib.jar', 'GPL-3.0-only WITH GCC-exception-3.1')
const bisonPayload = await payloadJar('lic/bison-lib.jar', 'GPL-3.0-only WITH Bison-exception-2.2')
const hostJar = path.join(base, 'lic', 'host.jar')
await zipper.writeZip(hostJar, [
  { name: 'META-INF/MANIFEST.MF', data: MANIFEST },
  { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: 'gcc-host', version: '1.0.0', license: 'MIT' }) },
  { name: 'LICENSE', data: MIT_TEXT },
  { name: 'META-INF/jars/gcc-lib.jar', data: new Uint8Array(await readFile(gccPayload)) },
  { name: 'META-INF/jars/bison-lib.jar', data: new Uint8Array(await readFile(bisonPayload)) },
])

const bundle = await auditRun.runAudit(auditArgs({ mode: 'license-audit', jarPath: hostJar }))
const rowOf = (fragment) => bundle.data.matrix.find((row) => row.component.includes(fragment))

await check('an output exception is a review row, not a conflict', async () => {
  const errors = byCode(bundle, 'LICENSE_CONFLICT').filter((entry) => String(entry.sourceJar).includes('gcc-lib'))
  assert(errors.length === 0, 'the GCC payload was reported as a conflict')
  const row = rowOf('gcc-lib')
  assert(row !== undefined, 'the gcc row is missing')
  assert(row.verdict === 'review', 'gcc row verdict is ' + row.verdict)
  assert(row.copyleft === 'weak', 'gcc row copyleft is ' + row.copyleft)
  assert(row.reason.includes('generates'), 'the row does not explain what was relaxed: ' + row.reason)
})

await check('the bison payload reads the same way', async () => {
  const row = rowOf('bison-lib')
  assert(row !== undefined, 'the bison row is missing')
  assert(row.verdict === 'review', 'bison row verdict is ' + row.verdict)
  assert(row.reason.includes('Bison-exception-2.2'), 'the row names the wrong exception: ' + row.reason)
})

await check('the report data carries the exception and its kind', async () => {
  const gcc = bundle.data.license.embedded.find((entry) => String(entry.name).includes('gcc-lib'))
  assert(gcc !== undefined, 'the embedded entry is missing')
  assert(gcc.exception === 'GCC-exception-3.1', 'the data lost the exception: ' + gcc.exception)
  assert(gcc.exceptionKind === 'output', 'the data lost the kind: ' + gcc.exceptionKind)
  assert(bundle.data.license.main.exceptionKind === undefined, 'the host invented a kind')
})

/* ------------------------------------------------ [6] guard rails */

process.stdout.write('\n[6] what v2.8.0 already decided\n')

await check('the classpath family is still gpl-ce', async () => {
  const got = M('GPL-2.0 WITH Classpath-exception-2.0')
  assert(got.license === 'gpl-ce', 'family is ' + got.license)
  assert(got.copyleft === 'weak', 'copyleft is ' + got.copyleft)
  assert(verdictOf('GPL-2.0 WITH Classpath-exception-2.0').reason.includes('Classpath Exception'), 'the classpath sentence moved')
})

await check('an exception nobody models is still a bare review', async () => {
  const got = M('GPL-2.0 WITH Foo-exception')
  assert(got.copyleft === 'strong', 'the tier moved: ' + got.copyleft)
  assert(got.exceptionRelaxed === false, 'an unknown exception was applied')
  assert(got.exceptionKind === undefined, 'an unknown exception grew a kind')
})

await check('an exception on a conjunction is still only a review', async () => {
  const verdict = verdictOf('MIT AND GPL-3.0 WITH GCC-exception-3.1')
  assert(verdict.verdict === 'review', 'verdict is ' + verdict.verdict)
  assert(verdict.reason.includes('exception attaches to a single licence'), 'the reason moved: ' + verdict.reason)
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1