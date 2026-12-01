/**
 * v2.6.0 — the licence policy table learns three families.
 *
 * A declared licence is not always one identifier: `MIT OR Apache-2.0` is a
 * choice, a GNU licence can carry the Classpath Exception, and a Creative
 * Commons NonCommercial licence forbids the monetised distribution most mods
 * rely on. Every archive here is written by this suite from plain strings; no
 * third-party jar is opened and nothing is redistributed.
 */

import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v260-'))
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

const codes = (report) => report.findings.map((entry) => entry.code)
const byCode = (report, code) => report.findings.filter((entry) => entry.code === code)

const MANIFEST = 'Manifest-Version: 1.0\nCreated-By: dsh-mc-decompiler tests\n'
const MIT_TEXT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n'
const GPL_TEXT = 'GNU GENERAL PUBLIC LICENSE\nVersion 2, June 1991\n'
const CE_TEXT = 'GNU GENERAL PUBLIC LICENSE\nVersion 2, June 1991\n\nClasspath Exception\nLinking this library statically or dynamically with other modules is making a combined work.\n'
const CC_NC_TEXT = 'Creative Commons Attribution-NonCommercial 4.0 International Public License\n'

/** One JiJ payload with a declared licence and an optional licence file. */
async function payloadJar(relative, declaration, licenseText) {
  const target = path.join(base, relative)
  await mkdir(path.dirname(target), { recursive: true })
  const entries = [
    { name: 'META-INF/MANIFEST.MF', data: MANIFEST },
    { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: path.basename(relative, '.jar'), version: '1.0.0', license: declaration }) },
  ]
  if (licenseText !== undefined) entries.push({ name: 'LICENSE', data: licenseText })
  await zipper.writeZip(target, entries)
  return target
}

/* ------------------------------------------- [1] declared licence families */

process.stdout.write('\n[1] declared licence families\n')

await check('a dual licence keeps both arms and the permissive tier', async () => {
  const got = license.classifyDeclaration('MIT OR Apache-2.0')
  assert(got.license === 'dual', 'family is ' + got.license)
  assert(got.copyleft === 'none', 'copyleft is ' + got.copyleft)
  assert(got.label === 'MIT OR Apache-2.0', 'label is ' + got.label)
  assert(Array.isArray(got.arms) && got.arms.length === 2, 'arms are ' + JSON.stringify(got.arms))
  assert(got.arms[0] === 'mit', 'the least restrictive arm should come first: ' + JSON.stringify(got.arms))
})

await check('a strong-first dual is not a conflict, because one arm may be chosen', async () => {
  const got = license.classifyDeclaration('GPL-2.0 OR MIT')
  assert(got.license === 'dual', 'family is ' + got.license)
  assert(got.copyleft === 'none', 'copyleft is ' + got.copyleft)
  const verdict = license.compatibility(license.classifyDeclaration('MIT'), got)
  assert(verdict.verdict === 'ok', 'verdict is ' + verdict.verdict + ' — ' + verdict.reason)
  assert(verdict.reason.includes('MIT'), 'the reason does not name the chosen arm: ' + verdict.reason)
})

await check('a slash-joined and a parenthesised dual are both read as dual', async () => {
  const slash = license.classifyDeclaration('MIT/Apache-2.0')
  assert(slash.license === 'dual', 'slash form family is ' + slash.license)
  assert(slash.arms.join(',') === 'mit,apache-2.0', 'slash arms are ' + slash.arms.join(','))
  const parens = license.classifyDeclaration('(MIT OR GPL-3.0)')
  assert(parens.license === 'dual', 'parenthesised family is ' + parens.license)
  assert(parens.copyleft === 'none', 'parenthesised copyleft is ' + parens.copyleft)
})

await check('a dual whose arms are all strong copyleft stays strong', async () => {
  const got = license.classifyDeclaration('GPL-2.0 OR GPL-3.0')
  assert(got.license === 'dual', 'family is ' + got.license)
  assert(got.copyleft === 'strong', 'copyleft is ' + got.copyleft)
  const verdict = license.compatibility(license.classifyDeclaration('MIT'), got)
  assert(verdict.verdict === 'no', 'verdict is ' + verdict.verdict)
  assert(verdict.reason.includes('every arm'), 'the reason should say every arm is copyleft: ' + verdict.reason)
})

await check('the Classpath Exception is its own family and does not infect the bundle', async () => {
  const got = license.classifyDeclaration('GPL-2.0 with Classpath Exception')
  assert(got.license === 'gpl-ce', 'family is ' + got.license)
  assert(got.copyleft === 'weak', 'copyleft is ' + got.copyleft)
  const verdict = license.compatibility(license.classifyDeclaration('MIT'), got)
  assert(verdict.verdict === 'review', 'verdict is ' + verdict.verdict)
  assert(verdict.reason.includes('Classpath Exception'), 'the reason does not mention the exception: ' + verdict.reason)
})

await check('the short form GPLv2+CE is recognised', async () => {
  const got = license.classifyDeclaration('GPLv2+CE')
  assert(got.license === 'gpl-ce', 'family is ' + got.license)
  assert(got.copyleft === 'weak', 'copyleft is ' + got.copyleft)
})

await check('CC-BY-NC is noncommercial rather than unidentified', async () => {
  const hyphenated = license.classifyDeclaration('CC-BY-NC-4.0')
  assert(hyphenated.license === 'cc-by-nc', 'family is ' + hyphenated.license)
  assert(hyphenated.copyleft === 'noncommercial', 'copyleft is ' + hyphenated.copyleft)
  const spaced = license.classifyDeclaration('CC BY-NC-SA 4.0')
  assert(spaced.license === 'cc-by-nc', 'spaced form family is ' + spaced.license)
  const verdict = license.compatibility(license.classifyDeclaration('MIT'), hyphenated)
  assert(verdict.verdict === 'review', 'verdict is ' + verdict.verdict)
  assert(verdict.reason.includes('commercial'), 'the reason does not mention commercial use: ' + verdict.reason)
})

await check('single identifiers are unchanged', async () => {
  assert(license.classifyDeclaration('MIT').license === 'mit', 'MIT changed')
  assert(license.classifyDeclaration('MIT').arms === undefined, 'a single licence grew arms')
  assert(license.classifyDeclaration('GPL-3.0').copyleft === 'strong', 'GPL-3.0 changed')
  assert(license.classifyDeclaration('All Rights Reserved').copyleft === 'proprietary', 'All Rights Reserved changed')
  assert(license.classifyDeclaration('').license === 'unknown', 'the empty field changed')
  assert(license.classifyDeclaration('WTFPL').license === 'custom', 'an unknown id should stay custom')
})

/* ------------------------------------------------- [2] payloads in a matrix */

process.stdout.write('\n[2] payloads through a real jar\n')

const dualPayload = await payloadJar('lic/dual-lib.jar', 'GPL-2.0 OR MIT')
const cePayload = await payloadJar('lic/ce-lib.jar', 'GPL-2.0 with Classpath Exception')
const ncPayload = await payloadJar('lic/nc-lib.jar', 'CC-BY-NC-4.0')
const gplPayload = await payloadJar('lic/gpl-lib.jar', 'GPL-3.0')
const arrPayload = await payloadJar('lic/closed-lib.jar', 'All Rights Reserved')
const mitPayload = await payloadJar('lic/mit-lib.jar', 'MIT')

const hostJar = path.join(base, 'lic', 'host.jar')
await zipper.writeZip(hostJar, [
  { name: 'META-INF/MANIFEST.MF', data: MANIFEST },
  { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: 'lichost', version: '1.0.0', license: 'MIT' }) },
  { name: 'LICENSE', data: MIT_TEXT },
  { name: 'META-INF/jars/dual-lib.jar', data: await readFile(dualPayload) },
  { name: 'META-INF/jars/ce-lib.jar', data: await readFile(cePayload) },
  { name: 'META-INF/jars/nc-lib.jar', data: await readFile(ncPayload) },
  { name: 'META-INF/jars/gpl-lib.jar', data: await readFile(gplPayload) },
  { name: 'META-INF/jars/closed-lib.jar', data: await readFile(arrPayload) },
  { name: 'META-INF/jars/mit-lib.jar', data: await readFile(mitPayload) },
])

const bundle = await auditRun.runAudit(auditArgs({ mode: 'license-audit', jarPath: hostJar }))
const rowOf = (fragment) => bundle.data.matrix.find((row) => row.component.includes(fragment))

await check('a dual payload is not a conflict and is reported as a choice', async () => {
  const conflicts = byCode(bundle, 'LICENSE_CONFLICT').filter((entry) => String(entry.sourceJar).includes('dual-lib'))
  assert(conflicts.length === 0, 'the dual payload was reported as a conflict')
  const dual = byCode(bundle, 'LICENSE_DUAL')
  assert(dual.length === 1 && dual[0].severity === 'info', 'expected one LICENSE_DUAL info, got ' + dual.length)
  assert(dual[0].message.includes('GPL-2.0 OR MIT'), 'the finding does not carry the arms: ' + dual[0].message)
  const row = rowOf('dual-lib')
  assert(row !== undefined && row.verdict === 'ok', 'dual row verdict is ' + (row && row.verdict))
})

await check('a classpath-exception payload is a review, not an error', async () => {
  const errors = byCode(bundle, 'LICENSE_CONFLICT').filter((entry) => String(entry.sourceJar).includes('ce-lib'))
  assert(errors.length === 0, 'the exception payload was reported as a conflict')
  const row = rowOf('ce-lib')
  assert(row !== undefined, 'the ce row is missing')
  assert(row.verdict === 'review', 'ce row verdict is ' + row.verdict)
  assert(row.copyleft === 'weak', 'ce row copyleft is ' + row.copyleft)
  assert(row.reason.includes('Classpath Exception'), 'the row does not explain the exception: ' + row.reason)
})

await check('a CC-BY-NC payload is a warning, not an error', async () => {
  const nc = byCode(bundle, 'LICENSE_NONCOMMERCIAL')
  assert(nc.length === 1 && nc[0].severity === 'warning', 'expected one LICENSE_NONCOMMERCIAL warning, got ' + nc.length)
  assert(nc[0].message.includes('CC-BY-NC'), 'the warning does not name the licence: ' + nc[0].message)
  const row = rowOf('nc-lib')
  assert(row !== undefined && row.copyleft === 'noncommercial', 'nc row copyleft is ' + (row && row.copyleft))
  assert(row.verdict === 'review', 'nc row verdict is ' + row.verdict)
})

await check('the matrix carries the new tiers side by side with the old ones', async () => {
  assert(bundle.data.license.conflicts === 1, 'conflict count is ' + bundle.data.license.conflicts)
  assert(bundle.data.license.arrEmbedded === 1, 'arrEmbedded is ' + bundle.data.license.arrEmbedded)
  assert(bundle.data.license.unknown === 0, 'unknown count is ' + bundle.data.license.unknown)
  const dual = bundle.data.license.embedded.find((entry) => entry.name.includes('dual-lib'))
  assert(dual !== undefined && dual.family === 'dual', 'the payload entry lost its family')
  assert(Array.isArray(dual.arms) && dual.arms.length === 2, 'the payload entry lost its arms')
  const table = bundle.data.tables.find((entry) => entry.title === 'Licence matrix')
  assert(table !== undefined && table.rows.some((row) => row.join(' ').includes('noncommercial')), 'the matrix table has no noncommercial row')
})

/* ------------------------------------------------------ [3] licence bodies */

process.stdout.write('\n[3] licence files\n')

await check('a GPL body carrying the classpath exception reads as gpl-ce', async () => {
  assert(license.classifyText(CE_TEXT) === 'gpl-ce', 'the exception body read as ' + license.classifyText(CE_TEXT))
  assert(license.classifyText(GPL_TEXT) === 'gpl-2.0', 'the plain GPL body changed')
})

await check('a CC-BY-NC legal code reads as cc-by-nc', async () => {
  assert(license.classifyText(CC_NC_TEXT) === 'cc-by-nc', 'the legal code read as ' + license.classifyText(CC_NC_TEXT))
})

await check('a payload without a declared licence falls back to its file', async () => {
  const target = path.join(base, 'lic', 'text-lib.jar')
  await mkdir(path.dirname(target), { recursive: true })
  await zipper.writeZip(target, [
    { name: 'META-INF/MANIFEST.MF', data: MANIFEST },
    { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: 'textlib', version: '1.0.0' }) },
    { name: 'LICENSE', data: CC_NC_TEXT },
  ])
  const host = path.join(base, 'lic', 'text-host.jar')
  await zipper.writeZip(host, [
    { name: 'META-INF/MANIFEST.MF', data: MANIFEST },
    { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: 'texthost', version: '1.0.0', license: 'MIT' }) },
    { name: 'META-INF/jars/text-lib.jar', data: await readFile(target) },
  ])
  const report = await auditRun.runAudit(auditArgs({ mode: 'license-audit', jarPath: host }))
  const row = report.data.matrix.find((entry) => entry.component.includes('text-lib'))
  assert(row !== undefined && row.copyleft === 'noncommercial', 'the file fallback did not reach the noncommercial tier: ' + (row && row.copyleft))
  assert(byCode(report, 'LICENSE_NONCOMMERCIAL').length === 1, 'the file-only payload produced no warning')
})

/* ------------------------------------------------------------- [4] guards */

process.stdout.write('\n[4] what must not change\n')

await check('a plain GPL payload is still a conflict', async () => {
  const conflicts = byCode(bundle, 'LICENSE_CONFLICT').filter((entry) => String(entry.sourceJar).includes('gpl-lib'))
  assert(conflicts.length === 1 && conflicts[0].severity === 'error', 'the plain GPL payload is no longer an error')
  assert(rowOf('gpl-lib').verdict === 'no', 'the GPL row verdict is ' + rowOf('gpl-lib').verdict)
})

await check('a closed payload is still a hard error', async () => {
  const closed = byCode(bundle, 'LICENSE_ARR_EMBEDDED')
  assert(closed.length === 1 && closed[0].severity === 'error', 'the closed payload is no longer an error')
})

await check('a permissive payload is still ok', async () => {
  assert(rowOf('mit-lib').verdict === 'ok', 'the MIT row verdict is ' + rowOf('mit-lib').verdict)
  assert(byCode(bundle, 'LICENSE_AUDIT').length === 1, 'the overview finding is missing')
  assert(bundle.data.mainLicense === 'MIT', 'the main licence is ' + bundle.data.mainLicense)
})

/* ------------------------------------------------------------ [5] contract */

process.stdout.write('\n[5] contract\n')

await check('the report keeps its shape and gains arms only for a dual licence', async () => {
  assert(bundle.data.license.main.arms === undefined, 'a single-licence mod grew arms')
  assert(typeof bundle.data.license.main.evidence === 'string' && bundle.data.license.main.evidence.includes('declared'), 'the evidence is missing')
  assert(bundle.summary.includes('main MIT'), 'the summary lost its shape: ' + bundle.summary)
  assert(bundle.nextSteps.some((step) => step.includes('policy table')), 'the legal-advice disclaimer is gone')
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1
