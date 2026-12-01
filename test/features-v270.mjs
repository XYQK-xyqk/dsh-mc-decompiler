/**
 * v2.7.0 — a licence declaration is an expression, and a licence has a version.
 *
 * Two things used to be invisible. `A AND B` was read as "whichever rule matched
 * first", so `MIT AND All Rights Reserved` came out as a permissive payload
 * inside an MIT bundle — the exact opposite of the truth. And `GPL-2.0-only`,
 * `GPL-2.0-or-later` and a bare `GPL-2.0` all collapsed into the same family, so
 * the one distinction that decides whether two GNU licences can be combined was
 * thrown away before the policy table ever saw it.
 *
 * Every archive here is written by this suite from plain strings; no third-party
 * jar is opened and nothing is redistributed.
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

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v270-'))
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
const verdictOf = (declaration, mainDeclaration = 'MIT') =>
  license.compatibility(license.classifyDeclaration(mainDeclaration), license.classifyDeclaration(declaration))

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

/* ------------------------------------------------ [1] the two operators */

process.stdout.write('\n[1] conjunctions and disjunctions\n')

await check('a conjunction is held to its strictest arm', async () => {
  const got = license.classifyDeclaration('MIT AND GPL-3.0')
  assert(got.license === 'dual', 'family is ' + got.license)
  assert(got.combination === 'and', 'combination is ' + got.combination)
  assert(got.copyleft === 'strong', 'copyleft is ' + got.copyleft)
  assert(got.governing === 'gpl-3.0', 'governing is ' + got.governing)
  assert(got.label === 'MIT AND GPL-3.0', 'label is ' + got.label)
  assert(got.evidence.includes('conjunction'), 'the evidence does not say it is a conjunction: ' + got.evidence)
})

await check('a disjunction is held to its most permissive arm', async () => {
  const got = license.classifyDeclaration('MIT OR Apache-2.0')
  assert(got.combination === 'or', 'combination is ' + got.combination)
  assert(got.copyleft === 'none', 'copyleft is ' + got.copyleft)
  assert(Array.isArray(got.arms) && got.arms[0] === 'mit', 'the arms are ' + JSON.stringify(got.arms))
})

await check('the arms are sorted by tier, not by how they were written', async () => {
  const got = license.classifyDeclaration('GPL-3.0 AND MIT')
  assert(got.arms[0] === 'mit' && got.arms[1] === 'gpl-3.0', 'the arms are ' + JSON.stringify(got.arms))
  assert(got.label === 'GPL-3.0 AND MIT', 'the label lost the authored order: ' + got.label)
})

await check('AND binds tighter than OR', async () => {
  const got = license.classifyDeclaration('MIT OR GPL-2.0 AND GPL-3.0')
  assert(got.combination === 'or', 'the top-level operator is ' + got.combination)
  assert(got.copyleft === 'none', 'copyleft is ' + got.copyleft + ' — the AND group leaked into the disjunction')
  assert(got.label === 'MIT OR GPL-2.0 AND GPL-3.0', 'label is ' + got.label)
})

await check('parentheses are kept where the operator changes', async () => {
  const got = license.classifyDeclaration('MIT AND (Apache-2.0 OR GPL-3.0)')
  assert(got.label === 'MIT AND (Apache-2.0 OR GPL-3.0)', 'label is ' + got.label)
  assert(got.copyleft === 'none', 'copyleft is ' + got.copyleft)
  assert(got.evidence.includes('MIT'), 'the evidence dropped the MIT arm: ' + got.evidence)
})

await check('a conjunction with a closed arm cannot ship', async () => {
  const got = license.classifyDeclaration('MIT AND All Rights Reserved')
  assert(got.copyleft === 'proprietary', 'copyleft is ' + got.copyleft)
  assert(verdictOf('MIT AND All Rights Reserved').verdict === 'no', 'the conjunction is not a conflict')
})

await check('a lowercase operator is still an operator', async () => {
  const got = license.classifyDeclaration('MIT and Apache-2.0')
  assert(got.combination === 'and', 'combination is ' + got.combination)
  assert(got.copyleft === 'none', 'copyleft is ' + got.copyleft)
})

await check('an arm that is not a licence makes the whole expression unknown', async () => {
  const got = license.classifyDeclaration('MIT AND SomeCustomLicense')
  assert(got.license === 'unknown', 'family is ' + got.license)
  assert(got.copyleft === 'unknown', 'copyleft is ' + got.copyleft)
  assert(verdictOf('MIT AND SomeCustomLicense').verdict === 'unknown', 'the expression was judged anyway')
  assert(got.evidence.includes('not a licence this audit can name'), 'the evidence does not explain itself: ' + got.evidence)
})

/* ------------------------------------------------------- [2] the version */

process.stdout.write('\n[2] version suffixes\n')

await check('-only is fixed to its version', async () => {
  const got = license.classifyDeclaration('GPL-2.0-only')
  assert(got.license === 'gpl-2.0', 'family is ' + got.license)
  assert(got.suffix === 'only', 'suffix is ' + got.suffix)
  assert(got.label === 'GPL-2.0-only', 'label is ' + got.label)
})

await check('-or-later may be taken under a newer version', async () => {
  const got = license.classifyDeclaration('GPL-2.0-or-later')
  assert(got.suffix === 'or-later', 'suffix is ' + got.suffix)
  assert(got.label === 'GPL-2.0-or-later', 'label is ' + got.label)
})

await check('a bare plus sign is the deprecated spelling of -or-later', async () => {
  const got = license.classifyDeclaration('GPL-2.0+')
  assert(got.suffix === 'or-later', 'suffix is ' + got.suffix)
  assert(got.label === 'GPL-2.0-or-later', 'label is ' + got.label)
})

await check('a suffix on a licence without versions is dropped', async () => {
  const got = license.classifyDeclaration('MIT+')
  assert(got.license === 'mit', 'family is ' + got.license)
  assert(got.suffix === undefined, 'MIT grew a version suffix: ' + got.suffix)
  assert(got.label === 'MIT', 'label is ' + got.label)
})

await check('the suffix survives on every GNU family', async () => {
  const got = license.classifyDeclaration('LGPL-2.1-only')
  assert(got.license === 'lgpl-2.1', 'family is ' + got.license)
  assert(got.label === 'LGPL-2.1-only', 'label is ' + got.label)
})

/* ------------------------------------------------- [3] the version matrix */

process.stdout.write('\n[3] versions against each other\n')

await check('-only cannot join a newer bundle', async () => {
  const got = verdictOf('GPL-2.0-only', 'GPL-3.0')
  assert(got.verdict === 'no', 'verdict is ' + got.verdict)
  assert(got.reason.includes('fixed to that version'), 'reason is ' + got.reason)
})

await check('-or-later may join a newer bundle', async () => {
  const got = verdictOf('GPL-2.0-or-later', 'GPL-3.0')
  assert(got.verdict === 'ok', 'verdict is ' + got.verdict)
  assert(got.reason.includes('may be taken'), 'reason is ' + got.reason)
})

await check('a bare version says neither, so it stays a review', async () => {
  const got = verdictOf('GPL-2.0', 'GPL-3.0')
  assert(got.verdict === 'review', 'verdict is ' + got.verdict)
  assert(got.reason.includes('bare identifier'), 'reason is ' + got.reason)
})

await check('the same version adds no further terms', async () => {
  const got = verdictOf('GPL-3.0-only', 'GPL-3.0')
  assert(got.verdict === 'ok', 'verdict is ' + got.verdict)
  assert(got.reason.includes('no further terms'), 'reason is ' + got.reason)
})

await check('a version axis does not outrank the copyleft tier', async () => {
  const got = verdictOf('GPL-2.0-or-later', 'MIT')
  assert(got.verdict === 'no', 'a GPL payload inside an MIT bundle is ' + got.verdict)
})

await check('different roots fall back to the tier table', async () => {
  const got = verdictOf('LGPL-2.1-only', 'GPL-3.0')
  assert(got.verdict === 'review', 'verdict is ' + got.verdict + ' — the weak tier branch should own this')
})

await check('a versioned arm inside a conjunction keeps its suffix', async () => {
  const got = license.classifyDeclaration('MIT AND GPL-2.0-only')
  assert(got.copyleft === 'strong', 'copyleft is ' + got.copyleft)
  assert(got.suffix === 'only', 'suffix is ' + got.suffix)
  assert(verdictOf('MIT AND GPL-2.0-only', 'GPL-3.0').verdict === 'no', 'the conjunction version was not judged')
})

/* --------------------------------------------------- [4] through a real jar */

process.stdout.write('\n[4] through a jar\n')

const hostJar = path.join(base, 'bundle', 'host.jar')
const conjunctionPayload = await payloadJar('bundle/and-lib.jar', 'MIT AND GPL-3.0')
const fixedPayload = await payloadJar('bundle/fixed-lib.jar', 'GPL-2.0-only')
const choicePayload = await payloadJar('bundle/choice-lib.jar', 'GPL-2.0 OR MIT')

await zipper.writeZip(hostJar, [
  { name: 'META-INF/MANIFEST.MF', data: MANIFEST },
  { name: 'fabric.mod.json', data: JSON.stringify({ schemaVersion: 1, id: 'v270host', version: '1.0.0', license: 'MIT' }) },
  { name: 'LICENSE', data: MIT_TEXT },
  { name: 'META-INF/jars/and-lib.jar', data: await readFile(conjunctionPayload) },
  { name: 'META-INF/jars/fixed-lib.jar', data: await readFile(fixedPayload) },
  { name: 'META-INF/jars/choice-lib.jar', data: await readFile(choicePayload) },
])

const bundle = await auditRun.runAudit(auditArgs({ mode: 'license-audit', jarPath: hostJar }))
const rowOf = (fragment) => bundle.data.matrix.find((row) => row.component.includes(fragment))

await check('a conjunction payload is a conflict and is named as one', async () => {
  const row = rowOf('and-lib')
  assert(row !== undefined, 'the conjunction row is missing')
  assert(row.verdict === 'no', 'the conjunction verdict is ' + row.verdict)
  const conflict = byCode(bundle, 'LICENSE_CONFLICT').filter((entry) => String(entry.sourceJar).includes('and-lib'))
  assert(conflict.length === 1 && conflict[0].severity === 'error', 'the conjunction produced ' + conflict.length + ' conflict(s)')
  assert(conflict[0].message.includes('MIT AND GPL-3.0'), 'the conflict does not name the expression: ' + conflict[0].message)
  assert(String(conflict[0].suggestion).includes('conjunction'), 'the conflict does not say why: ' + conflict[0].suggestion)
  // A conflict already carries the reason, so the informational dual finding is
  // only for payloads that can ship.
  const dual = byCode(bundle, 'LICENSE_DUAL').filter((entry) => String(entry.sourceJar).includes('and-lib'))
  assert(dual.length === 0, 'a conflicting conjunction also produced an info finding')
})

await check('a choice payload keeps the wording of a choice', async () => {
  const dual = byCode(bundle, 'LICENSE_DUAL').filter((entry) => String(entry.sourceJar).includes('choice-lib'))
  assert(dual.length === 1, 'the choice payload produced ' + dual.length + ' LICENSE_DUAL finding(s)')
  assert(dual[0].message.includes('offers a choice of terms'), 'the choice message changed: ' + dual[0].message)
  assert(dual[0].message.includes('GPL-2.0 OR MIT'), 'the choice message lost its arms: ' + dual[0].message)
  assert(rowOf('choice-lib').verdict === 'ok', 'the choice verdict is ' + rowOf('choice-lib').verdict)
})

await check('a -only payload against a permissive bundle is a conflict', async () => {
  const row = rowOf('fixed-lib')
  assert(row !== undefined && row.verdict === 'no', 'the -only verdict is ' + (row && row.verdict))
  assert(row.license === 'GPL-2.0-only', 'the row label lost the suffix: ' + row.license)
})

await check('the report data carries the operator and the suffix', async () => {
  const conjunction = bundle.data.license.embedded.find((entry) => entry.name.includes('and-lib'))
  assert(conjunction !== undefined && conjunction.combination === 'and', 'the operator was not reported')
  const choice = bundle.data.license.embedded.find((entry) => entry.name.includes('choice-lib'))
  assert(choice !== undefined && choice.combination === 'or', 'the choice operator was not reported')
  const fixed = bundle.data.license.embedded.find((entry) => entry.name.includes('fixed-lib'))
  assert(fixed !== undefined && fixed.suffix === 'only', 'the suffix was not reported')
  assert(fixed.combination === undefined, 'a single identifier grew an operator')
})

await check('the matrix table shows the expression as written', async () => {
  const table = bundle.data.tables.find((entry) => entry.title === 'Licence matrix')
  assert(table !== undefined, 'the licence matrix table is missing')
  assert(table.rows.some((row) => row.join(' ').includes('MIT AND GPL-3.0')), 'the conjunction is not in the table')
})

/* ------------------------------------------------------------- [5] guards */

process.stdout.write('\n[5] what must not change\n')

await check('the slash shorthand is still a choice', async () => {
  const got = license.classifyDeclaration('MIT/Apache-2.0')
  assert(got.license === 'dual', 'family is ' + got.license)
  assert(got.combination === 'or', 'combination is ' + got.combination)
  assert(got.label === 'MIT OR Apache-2.0', 'label is ' + got.label)
})

await check('a single licence still has no arms', async () => {
  assert(license.classifyDeclaration('MIT').arms === undefined, 'a single licence grew arms')
  assert(bundle.data.license.main.arms === undefined, 'the report grew arms for a single licence')
  assert(bundle.data.license.main.combination === undefined, 'the report grew an operator for a single licence')
})

await check('an unreadable declaration is still custom', async () => {
  const got = license.classifyDeclaration('Foobar Mod Licence v3')
  assert(got.license === 'custom', 'family is ' + got.license)
  assert(got.copyleft === 'unknown', 'copyleft is ' + got.copyleft)
  assert(verdictOf('Foobar Mod Licence v3').verdict === 'unknown', 'the unreadable licence was judged')
})

await check('an empty declaration is still unknown', async () => {
  const got = license.classifyDeclaration('   ')
  assert(got.license === 'unknown', 'family is ' + got.license)
})

await check('the report keeps its overview and its disclaimer', async () => {
  assert(byCode(bundle, 'LICENSE_AUDIT').length === 1, 'the overview finding is missing')
  assert(bundle.summary.includes('main MIT'), 'the summary lost its shape: ' + bundle.summary)
  assert(bundle.nextSteps.some((step) => step.includes('policy table')), 'the legal-advice disclaimer is gone')
  assert(codes(bundle).filter((code) => code === 'LICENSE_CONFLICT').length === 2, 'expected two conflicts, got ' + codes(bundle).join(','))
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exitCode = 1