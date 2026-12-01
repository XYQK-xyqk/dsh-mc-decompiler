/**
 * v2.8.0 — a licence can carry an exception, and the exception only moves the tier.
 *
 * `GPL-2.0 WITH Classpath-exception-2.0` used to be invisible: the operator was
 * not part of the grammar, so the string fell through to the identifier rules,
 * matched `GPL-2.0`, and came out as strong copyleft — an error on every Java
 * library that uses the exception precisely so it can be linked into anything.
 * The three exceptions modelled here are the ones the Java and compiler world
 * actually writes; anything else is reported as a review rather than guessed at.
 *
 * Every archive here is written by this suite from plain strings; no third-party
 * jar is opened and nothing is redistributed.
 */

import { mkdir, mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v280-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const zipper = await load('core/zipper.js')
const auditSchema = await load('audit/schema.js')
const auditRun = await load('audit/run.js')
const license = await load('audit/license.js')

const auditArgs = (raw) => auditSchema.parseAuditArgs({ ...raw, iOwnTheRights: true }, { cwd: base, enabled: true })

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

/* ------------------------------------------- [1] the three exceptions */

process.stdout.write('\n[1] the three exceptions\n')

await check('the classpath exception stops a GPL payload from infecting the bundle', async () => {
  const got = M('GPL-2.0 WITH Classpath-exception-2.0')
  assert(got.license === 'gpl-ce', 'family is ' + got.license)
  assert(got.copyleft === 'weak', 'copyleft is ' + got.copyleft)
  assert(got.exception === 'Classpath-exception-2.0', 'exception is ' + got.exception)
  assert(got.exceptionRelaxed === true, 'the exception was not applied')
  const verdict = verdictOf('GPL-2.0 WITH Classpath-exception-2.0')
  assert(verdict.verdict === 'review', 'verdict is ' + verdict.verdict)
  assert(verdict.reason.includes('Classpath Exception'), 'the reason does not name the exception: ' + verdict.reason)
})

await check('the OpenJDK assembly exception also drops to weak', async () => {
  const got = M('GPL-2.0 WITH OpenJDK-assembly-exception-1.0')
  assert(got.license === 'gpl-2.0', 'family is ' + got.license)
  assert(got.copyleft === 'weak', 'copyleft is ' + got.copyleft)
  assert(got.exceptionRelaxed === true, 'the exception was not applied')
  assert(verdictOf('GPL-2.0 WITH OpenJDK-assembly-exception-1.0').verdict === 'review', 'the verdict is not a review')
})

await check('the LLVM exception leaves a permissive licence permissive', async () => {
  const got = M('Apache-2.0 WITH LLVM-exception')
  assert(got.license === 'apache-2.0', 'family is ' + got.license)
  assert(got.copyleft === 'none', 'copyleft is ' + got.copyleft)
  assert(got.exception === 'LLVM-exception', 'exception is ' + got.exception)
  assert(verdictOf('Apache-2.0 WITH LLVM-exception').verdict === 'ok', 'the verdict is not ok')
})

await check('an exception this audit does not know keeps the tier and asks for a human', async () => {
  const got = M('GPL-2.0 WITH Foo-exception')
  assert(got.copyleft === 'strong', 'the tier moved without knowing what was relaxed: ' + got.copyleft)
  assert(got.exceptionRelaxed === false, 'an unknown exception was reported as applied')
  const verdict = verdictOf('GPL-2.0 WITH Foo-exception')
  assert(verdict.verdict === 'review', 'verdict is ' + verdict.verdict)
  assert(verdict.reason.includes('Foo-exception'), 'the reason does not name the exception: ' + verdict.reason)
})

await check('the exception spelling is not case sensitive', async () => {
  const got = M('gpl-2.0 with classpath-exception-2.0')
  assert(got.exception === 'Classpath-exception-2.0', 'exception is ' + got.exception)
  assert(got.copyleft === 'weak', 'copyleft is ' + got.copyleft)
})

/* -------------------------------- [2] the licence keeps its identity */

process.stdout.write('\n[2] the licence keeps its identity\n')

await check('the label keeps the licence, the exception and the version suffix', async () => {
  const got = M('GPL-2.0-only WITH Classpath-exception-2.0')
  assert(got.label === 'GPL-2.0-only WITH Classpath-exception-2.0', 'label is ' + got.label)
  assert(got.suffix === 'only', 'the version suffix was lost: ' + got.suffix)
  assert(got.governing === 'gpl-2.0', 'governing is ' + got.governing)
})

await check('a bound licence is not a dual licence', async () => {
  const got = M('GPL-2.0 WITH Classpath-exception-2.0')
  assert(got.arms === undefined, 'the exception invented arms: ' + JSON.stringify(got.arms))
  assert(got.combination === undefined, 'the exception invented an operator: ' + got.combination)
})

await check('a licence file and the shorthand still land on one family', async () => {
  // The three spellings the ecosystem writes have to agree, or one payload reads
  // two ways depending on which field the author filled in.
  for (const spelling of ['GPL-2.0 with Classpath Exception', 'GPLv2+CE', 'GPL-2.0 WITH Classpath-exception-2.0']) {
    const got = M(spelling)
    assert(got.license === 'gpl-ce', spelling + ' reads as ' + got.license)
    assert(got.copyleft === 'weak', spelling + ' has copyleft ' + got.copyleft)
  }
  assert(license.classifyText('GNU GENERAL PUBLIC LICENSE\nVersion 2, June 1991\nClasspath Exception\n') === 'gpl-ce', 'a licence body lost the family')
})

await check('the version axis still runs on the bound licence', async () => {
  const verdict = verdictOf('GPL-2.0-only WITH Classpath-exception-2.0', 'GPL-3.0')
  assert(verdict.verdict === 'review', 'verdict is ' + verdict.verdict)
  assert(verdict.reason.includes('Classpath Exception'), 'the reason lost the exception: ' + verdict.reason)
})

/* ----------------------------------- [3] precedence and odd shapes */

process.stdout.write('\n[3] precedence and odd shapes\n')

await check('WITH binds tighter than AND', async () => {
  const left = M('GPL-2.0 WITH Classpath-exception-2.0 AND MIT')
  assert(left.combination === 'and', 'combination is ' + left.combination)
  assert(left.label === 'GPL-2.0 WITH Classpath-exception-2.0 AND MIT', 'label is ' + left.label)
  assert(left.copyleft === 'weak', 'the exception was not applied inside the conjunction: ' + left.copyleft)
  const right = M('MIT AND GPL-2.0 WITH Classpath-exception-2.0')
  assert(right.label === 'MIT AND GPL-2.0 WITH Classpath-exception-2.0', 'label is ' + right.label)
  assert(right.copyleft === 'weak', 'the exception was not applied inside the conjunction: ' + right.copyleft)
})

await check('a conjunction of a bound licence is still a conjunction', async () => {
  const got = M('GPL-2.0 WITH Classpath-exception-2.0 AND MIT')
  const verdict = license.compatibility(M('MIT'), got)
  assert(verdict.verdict === 'review', 'verdict is ' + verdict.verdict)
  assert(verdict.reason.includes('exception attaches to a single licence'), 'the reason does not say why: ' + verdict.reason)
})

await check('an exception on a group is a review, not a guess', async () => {
  const got = M('(GPL-2.0 OR MIT) WITH Classpath-exception-2.0')
  const verdict = license.compatibility(M('MIT'), got)
  assert(verdict.verdict === 'review', 'verdict is ' + verdict.verdict)
  assert(got.arms !== undefined, 'the group was flattened into a single licence')
})

await check('an exception named on the wrong licence is reported, not applied', async () => {
  const got = M('Apache-2.0 WITH OpenJDK-assembly-exception-1.0')
  assert(got.copyleft === 'none', 'the tier moved: ' + got.copyleft)
  assert(got.exceptionRelaxed === false, 'an inapplicable exception was reported as applied')
  assert(M('GPL-2.0 WITH Classpath-exception-2.0').exceptionRelaxed === true, 'the applicable case stopped applying')
})

/* --------------------------------------------- [4] through a real jar */

process.stdout.write('\n[4] payloads through a real jar\n')

const cePayload = await payloadJar('lic/ce-lib.jar', 'GPL-2.0 WITH Classpath-exception-2.0')
const llvmPayload = await payloadJar('lic/llvm-lib.jar', 'Apache-2.0 WITH LLVM-exception')
const conjPayload = await payloadJar('lic/conj-lib.jar', 'MIT AND GPL-3.0')
const hostJar = path.join(base, 'lic', 'host.jar')
await zipper.writeZip(hostJar, [
  { name: 'META-INF/MANIFEST.MF', data: MANIFEST },
  { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: 'lichost', version: '1.0.0', license: 'MIT' }) },
  { name: 'LICENSE', data: MIT_TEXT },
  { name: 'META-INF/jars/ce-lib.jar', data: new Uint8Array(await (await import('node:fs/promises')).readFile(cePayload)) },
  { name: 'META-INF/jars/llvm-lib.jar', data: new Uint8Array(await (await import('node:fs/promises')).readFile(llvmPayload)) },
  { name: 'META-INF/jars/conj-lib.jar', data: new Uint8Array(await (await import('node:fs/promises')).readFile(conjPayload)) },
])

const bundle = await auditRun.runAudit(auditArgs({ mode: 'license-audit', jarPath: hostJar }))
const rowOf = (fragment) => bundle.data.matrix.find((row) => row.component.includes(fragment))

await check('a bound payload is not a conflict', async () => {
  const errors = byCode(bundle, 'LICENSE_CONFLICT').filter((entry) => String(entry.sourceJar).includes('ce-lib'))
  assert(errors.length === 0, 'the exception payload was reported as a conflict')
  const row = rowOf('ce-lib')
  assert(row !== undefined, 'the ce row is missing')
  assert(row.verdict === 'review', 'ce row verdict is ' + row.verdict)
  assert(row.copyleft === 'weak', 'ce row copyleft is ' + row.copyleft)
  assert(row.reason.includes('Classpath Exception'), 'the row does not explain the exception: ' + row.reason)
})

await check('a permissive payload with an exception stays a no-op', async () => {
  const row = rowOf('llvm-lib')
  assert(row !== undefined, 'the llvm row is missing')
  assert(row.verdict === 'ok', 'llvm row verdict is ' + row.verdict)
  assert(row.reason.includes('LLVM-exception'), 'the row does not name the exception: ' + row.reason)
})

await check('the report data carries the exception', async () => {
  const ce = bundle.data.license.embedded.find((entry) => String(entry.name).includes('ce-lib'))
  assert(ce !== undefined, 'the embedded entry is missing')
  assert(ce.exception === 'Classpath-exception-2.0', 'the data lost the exception: ' + ce.exception)
  assert(ce.family === 'gpl-ce', 'the data family is ' + ce.family)
  assert(bundle.data.license.main.exception === undefined, 'the host invented an exception')
})

await check('a plain conjunction in the same bundle is still an error', async () => {
  const errors = byCode(bundle, 'LICENSE_CONFLICT').filter((entry) => String(entry.sourceJar).includes('conj-lib'))
  assert(errors.length === 1, 'expected one conflict for the conjunction, got ' + errors.length)
})

/* --------------------------------------------------- [5] guard rails */

process.stdout.write('\n[5] what v2.6.0 and v2.7.0 already decided\n')

await check('the disjunction and version behaviour is untouched', async () => {
  const or = M('MIT OR Apache-2.0')
  assert(or.combination === 'or' && or.arms[0] === 'mit', 'the OR path moved: ' + JSON.stringify(or.arms))
  assert(M('GPL-2.0-or-later').suffix === 'or-later', 'the version suffix moved')
  assert(license.compatibility(M('GPL-3.0'), M('GPL-2.0-or-later')).verdict === 'ok', 'the version axis moved')
  assert(verdictOf('GPL-2.0-only', 'GPL-3.0').verdict === 'no', 'the version axis stopped reporting a fixed version')
})

await check('a plain strong licence is still a conflict', async () => {
  assert(verdictOf('GPL-3.0').verdict === 'no', 'a plain GPL is no longer an error')
  assert(verdictOf('MIT AND GPL-3.0').verdict === 'no', 'a conjunction stopped being an error')
})

await check('an unreadable declaration is still unidentified', async () => {
  assert(M('Foobar Mod Licence v3').license === 'custom', 'an unknown declaration changed family')
  assert(M('').license === 'unknown', 'an empty declaration changed family')
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1