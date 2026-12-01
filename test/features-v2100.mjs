/**
 * v2.10.0 — a `LicenseRef` is a name, and a name is not a classification.
 *
 * Before this round the idstring decided everything, because the `DECLARED` rules
 * fired on it: `LicenseRef-gpl-3.0` read as GPL-3.0, `LicenseRef-apache-2.0` as
 * Apache-2.0, `LicenseRef-proprietary-source-available` as All Rights Reserved.
 * The label was rewritten too, so the report said "All Rights Reserved" where the
 * metadata said `LicenseRef-proprietary` and a reader could not match the two.
 *
 * Now the shape is recognised (`LicenseRef-<idstring>`, optionally document-scoped)
 * and only four idstrings that are conventions rather than inventions are read as
 * closed terms. Everything else is `custom` / `unknown`, carrying the name it was
 * given. This suite pins both halves, plus the four that must not drift.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2100-'))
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

/* --------------------------------------- [1] the shape and the name it keeps */

process.stdout.write('\n[1] a LicenseRef keeps the name it was given\n')

await check('a LicenseRef is not renamed into whatever it looks like', async () => {
  const component = M('LicenseRef-proprietary')
  assert(component.label === 'LicenseRef-proprietary', 'the label was rewritten: ' + component.label)
  assert(component.licenseRef === 'LicenseRef-proprietary', 'the name was not recorded: ' + component.licenseRef)
})

await check('a custom idstring survives verbatim', async () => {
  const component = M('LicenseRef-My.Terms-2')
  assert(component.label === 'LicenseRef-My.Terms-2', 'the label is ' + component.label)
  assert(component.license === 'custom', 'the family is ' + component.license)
  assert(component.copyleft === 'unknown', 'the tier is ' + component.copyleft)
  assert(component.evidence.includes('no SPDX list defines'), 'the evidence does not say why: ' + component.evidence)
})

await check('a document-scoped reference is recognised', async () => {
  const component = M('DocumentRef-spdx-tool-1.2:LicenseRef-MIT-Style-2')
  assert(component.label === 'DocumentRef-spdx-tool-1.2:LicenseRef-MIT-Style-2', 'the label is ' + component.label)
  assert(component.license === 'custom', 'the family is ' + component.license)
  assert(component.licenseRef === 'DocumentRef-spdx-tool-1.2:LicenseRef-MIT-Style-2', 'the name was not recorded')
})

await check('a scan-code name is a name, not a licence', async () => {
  const component = M('LicenseRef-scancode-unknown-license-reference')
  assert(component.license === 'custom', 'the family is ' + component.license)
  assert(component.label === 'LicenseRef-scancode-unknown-license-reference', 'the label is ' + component.label)
})

/* ------------------------------- [2] the idstring does not classify anything */

process.stdout.write('\n[2] the idstring no longer decides the family\n')

const NOT_CLASSIFIED = [
  ['LicenseRef-gpl-3.0', 'gpl-3.0'],
  ['LicenseRef-gpl', 'gpl-2.0'],
  ['LicenseRef-lgpl', 'lgpl'],
  ['LicenseRef-apache-2.0', 'apache-2.0'],
  ['LicenseRef-mit', 'mit'],
  ['LicenseRef-noncommercial', 'cc-by-nc'],
  ['LicenseRef-proprietary-source-available', 'arr'],
  ['LicenseRef-classpath-exception', 'gpl-ce'],
]

for (const [spelling, trap] of NOT_CLASSIFIED) {
  await check(`${spelling} is not read as ${trap}`, async () => {
    const component = M(spelling)
    assert(component.license === 'custom', 'the family is ' + component.license + ', which is the trap')
    assert(component.copyleft === 'unknown', 'the tier is ' + component.copyleft)
    assert(component.label === spelling, 'the label is ' + component.label)
  })
}

/* --------------------------------------- [3] the four conventions still work */

process.stdout.write('\n[3] the idstrings that are conventions, not inventions\n')

const CONVENTIONS = ['LicenseRef-proprietary', 'LicenseRef-proprietary-license', 'LicenseRef-arr', 'LicenseRef-all-rights-reserved']
for (const spelling of CONVENTIONS) {
  await check(`${spelling} is still closed terms`, async () => {
    const component = M(spelling)
    assert(component.license === 'arr', 'the family is ' + component.license)
    assert(component.copyleft === 'proprietary', 'the tier is ' + component.copyleft)
    assert(component.label === spelling, 'the label is ' + component.label)
    assert(component.evidence.includes('closed by its idstring'), 'the evidence does not admit the inference: ' + component.evidence)
  })
}

await check('the convention is exact, not a prefix', async () => {
  const component = M('LicenseRef-proprietary-ish')
  assert(component.license === 'custom', 'a longer idstring was accepted as proprietary: ' + component.license)
})

await check('case does not change the answer', async () => {
  const component = M('licenseref-PROPRIETARY')
  assert(component.license === 'arr', 'the family is ' + component.license)
})

/* --------------------------------------------- [4] shapes that stay unparsed */

process.stdout.write('\n[4] an illegal idstring is not a LicenseRef\n')

await check('a bare LicenseRef- is not a reference', async () => {
  const component = M('LicenseRef-')
  assert(component.license === 'custom', 'the family is ' + component.license)
  assert(component.licenseRef === undefined, 'a name was recorded for an empty idstring: ' + component.licenseRef)
})

await check('a space in the idstring is not a reference', async () => {
  const component = M('LicenseRef-My Terms')
  assert(component.license === 'custom', 'the family is ' + component.license)
  assert(component.licenseRef === undefined, 'a name was recorded for an illegal idstring: ' + component.licenseRef)
})

/* ---------------------------------------------- [5] inside an SPDX expression */

process.stdout.write('\n[5] a reference inside an expression\n')

await check('a conjunction with a closed reference is still a hard no', async () => {
  const component = M('MIT AND LicenseRef-proprietary')
  assert(component.copyleft === 'proprietary', 'the tier is ' + component.copyleft)
  assert(component.label === 'MIT AND LicenseRef-proprietary', 'the label is ' + component.label)
  assert(component.licenseRef === 'LicenseRef-proprietary', 'the name was not recorded: ' + component.licenseRef)
  assert(verdictOf('MIT AND LicenseRef-proprietary').verdict === 'no', 'the verdict is not no')
})

await check('a disjunction with a closed reference lets MIT decide', async () => {
  const component = M('MIT OR LicenseRef-proprietary')
  assert(component.copyleft === 'none', 'the tier is ' + component.copyleft)
  assert(verdictOf('MIT OR LicenseRef-proprietary').verdict === 'ok', 'the verdict is not ok')
})

await check('an unclassified reference no longer voids the whole expression', async () => {
  const component = M('MIT AND LicenseRef-foo OR Apache-2.0')
  assert(component.license === 'dual', 'the family is ' + component.license)
  assert(component.copyleft === 'none', 'the tier is ' + component.copyleft)
  assert((component.arms ?? []).includes('custom'), 'the custom arm is missing: ' + component.arms)
})

await check('a reference after WITH is an exception this audit cannot name', async () => {
  const component = M('GPL-2.0 WITH LicenseRef-exception')
  assert(component.license === 'gpl-2.0', 'the family is ' + component.license)
  assert(component.exceptionRelaxed === false, 'an unknown exception moved the tier')
  assert(component.copyleft === 'strong', 'the tier is ' + component.copyleft)
})

/* ------------------------------------------------------- [6] through a jar */

process.stdout.write('\n[6] a payload through a real jar\n')

const customPayload = await payloadJar('ref/custom-lib.jar', 'LicenseRef-Custom')
const closedPayload = await payloadJar('ref/closed-lib.jar', 'LicenseRef-proprietary')
const hostJar = path.join(base, 'ref', 'host.jar')
await zipper.writeZip(hostJar, [
  { name: 'META-INF/MANIFEST.MF', data: MANIFEST },
  { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: 'ref-host', version: '1.0.0', license: 'MIT' }) },
  { name: 'LICENSE', data: MIT_TEXT },
  { name: 'META-INF/jars/custom-lib.jar', data: new Uint8Array(await readFile(customPayload)) },
  { name: 'META-INF/jars/closed-lib.jar', data: new Uint8Array(await readFile(closedPayload)) },
])

const bundle = await auditRun.runAudit(auditArgs({ mode: 'license-audit', jarPath: hostJar }))
const rowOf = (fragment) => bundle.data.matrix.find((row) => row.component.includes(fragment))

await check('a custom reference is a warning that names it, not a guess', async () => {
  const unknowns = byCode(bundle, 'LICENSE_UNKNOWN')
  const entry = unknowns.find((one) => String(one.message).includes('LicenseRef-Custom'))
  assert(entry !== undefined, 'no LICENSE_UNKNOWN that names the payload: ' + JSON.stringify(unknowns.map((one) => one.message)))
  assert(String(entry.message).includes('no SPDX list defines'), 'the message does not say why: ' + entry.message)
  const row = rowOf('custom-lib')
  assert(row !== undefined && row.verdict === 'unknown', 'the row verdict is ' + (row === undefined ? 'missing' : row.verdict))
})

await check('a closed reference is still an error', async () => {
  const errors = byCode(bundle, 'LICENSE_ARR_EMBEDDED').filter((entry) => String(entry.sourceJar).includes('closed-lib'))
  assert(errors.length === 1, 'expected one LICENSE_ARR_EMBEDDED, got ' + errors.length)
  assert(String(errors[0].message).includes('closed by its name'), 'the message does not admit the inference: ' + errors[0].message)
  const row = rowOf('closed-lib')
  assert(row !== undefined && row.verdict === 'no', 'the row verdict is ' + (row === undefined ? 'missing' : row.verdict))
})

await check('the report data carries the name the author wrote', async () => {
  const custom = bundle.data.license.embedded.find((entry) => String(entry.name).includes('custom-lib'))
  const closed = bundle.data.license.embedded.find((entry) => String(entry.name).includes('closed-lib'))
  assert(custom !== undefined && custom.licenseRef === 'LicenseRef-Custom', 'the custom name is ' + (custom === undefined ? 'missing' : custom.licenseRef))
  assert(closed !== undefined && closed.licenseRef === 'LicenseRef-proprietary', 'the closed name is ' + (closed === undefined ? 'missing' : closed.licenseRef))
  assert(bundle.data.license.main.licenseRef === undefined, 'the main licence grew a reference')
})

/* --------------------------------------------------------------- [7] guards */

process.stdout.write('\n[7] the licences around it did not move\n')

await check('a plain licence still has no reference', async () => {
  const component = M('MIT')
  assert(component.license === 'mit', 'the family is ' + component.license)
  assert(component.licenseRef === undefined, 'a reference appeared on MIT')
})

await check('a licence nobody can name is still custom without a reference', async () => {
  const component = M('Foobar Mod Licence v3')
  assert(component.license === 'custom', 'the family is ' + component.license)
  assert(component.licenseRef === undefined, 'a reference appeared on a non-LicenseRef string')
})

await check('the dual shorthand still works', async () => {
  const component = M('MIT/Apache-2.0')
  assert(component.license === 'dual', 'the family is ' + component.license)
  assert(component.combination === 'or', 'the combination is ' + component.combination)
  assert(component.label === 'MIT OR Apache-2.0', 'the label is ' + component.label)
})

await check('the licence matrix still carries its disclaimer', async () => {
  const table = (bundle.data.tables ?? []).find((entry) => /licence matrix/i.test(entry.title))
  assert(table !== undefined, 'the matrix table is missing')
  assert(table.rows.length >= 3, 'the matrix lost its rows: ' + table.rows.length)
  const disclaimer = (bundle.nextSteps ?? []).find((step) => /policy table, not from legal review/.test(step))
  assert(disclaimer !== undefined, 'the report lost the "not legal advice" step')
})

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
process.exit(failed === 0 ? 0 : 1)