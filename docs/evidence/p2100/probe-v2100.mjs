#!/usr/bin/env node
/**
 * v2.10.0 probe — `LicenseRef-*`, read-only.
 *
 * Three questions, in order:
 *   1. What does the classifier do today with the spellings people actually write?
 *   2. How often does the thing show up on this machine at all?
 *   3. If it shows up, what does the report end up saying?
 *
 * Run from `D:/works`:  node docs/evidence/p2100/probe-v2100.mjs
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { ZipArchive } from '../../../lib/core/zip.js'
import { classifyDeclaration, compatibility } from '../../../lib/audit/license.js'

const REPO = 'D:/works/dsh-mc-decompiler'
const CORPUS = 'D:/tool/YunX-Desktop/app'

function line(text = '') {
  process.stdout.write(`${text}\n`)
}

function head(text) {
  line()
  line(`=== ${text} ===`)
}

/* ------------------------------------------------------------------ contract -- */

head('§0 what the SPDX spec says a LicenseRef is')
const CONTRACT = [
  'A licence identifier not on the SPDX list is written `LicenseRef-` + an idstring.',
  'The idstring is letters, digits, `.` and `-` — so `LicenseRef-My.Terms-2` is legal and `LicenseRef-My Terms` is not.',
  'An idstring can also be scoped to a document: `DocumentRef-<idstring>:LicenseRef-<idstring>`.',
  'A LicenseRef is a NAME, not a classification: the spec says nothing about what terms it carries.',
  'ScanCode publishes a large family as `LicenseRef-scancode-*`; those are named licences, still not classified by SPDX.',
  'These four lines are written from the specification, NOT measured — no SPDX file is reachable from this machine.',
]
for (const item of CONTRACT) line(`  · ${item}`)

/* --------------------------------------------------------- §1 current reading -- */

head('§1 what classifyDeclaration() does today')

const SPELLINGS = [
  'LicenseRef-proprietary',
  'LicenseRef-Custom',
  'LicenseRef-my-terms',
  'LicenseRef-My.Terms-2',
  'LicenseRef-scancode-unknown-license-reference',
  'DocumentRef-spdx-tool-1.2:LicenseRef-MIT-Style-2',
  'licenseref-proprietary',
  'MIT AND LicenseRef-proprietary',
  'MIT OR LicenseRef-proprietary',
  'LicenseRef-proprietary OR MIT',
  'LicenseRef-proprietary AND GPL-3.0',
  'GPL-2.0 WITH LicenseRef-exception',
  'MIT AND LicenseRef-foo OR Apache-2.0',
  'LicenseRef-',
  'LicenseRef-My Terms',
  // does a rule fire on the idstring itself?
  'LicenseRef-mit',
  'LicenseRef-gpl',
  'LicenseRef-gpl-3.0',
  'LicenseRef-lgpl',
  'LicenseRef-apache-2.0',
  'LicenseRef-noncommercial',
  'LicenseRef-proprietary-source-available',
  'LicenseRef-all-rights-reserved',
  'LicenseRef-classpath-exception',
]

const rows = []
for (const spelling of SPELLINGS) {
  const component = classifyDeclaration(spelling)
  rows.push({
    spelling,
    family: component.license,
    copyleft: component.copyleft,
    label: component.label,
    combination: component.combination,
    arms: component.arms === undefined ? '' : component.arms.join('|'),
    governing: component.governing ?? '',
    evidence: component.evidence,
  })
}

const header = ['spelling', 'license', 'copyleft', 'label', 'evidence']
const widths = header.map((h) => h.length)
for (const row of rows) {
  const cells = [row.spelling, row.family, row.copyleft, row.label, row.evidence]
  cells.forEach((cell, index) => {
    widths[index] = Math.max(widths[index], String(cell).length)
  })
}
line(widths.map((w, i) => header[i].padEnd(w)).join('  '))
for (const row of rows) {
  const cells = [row.spelling, row.family, row.copyleft, row.label, row.evidence]
  line(cells.map((cell, i) => String(cell).padEnd(widths[i])).join('  '))
}

line()
line('  grouped differently, for reading:')
for (const row of rows) {
  const extra = row.arms === '' ? '' : `  arms=${row.arms} governing=${row.governing}`
  line(`  · ${row.spelling.padEnd(52)} → ${row.family}/${row.copyleft}${extra}`)
}

/* ------------------------------------------------------------ §2 how often -- */

head('§2 how often LicenseRef appears on this machine')

const seen = []
let jars = 0
let withMetadata = 0
let withLicenseField = 0
let mentions = 0

async function scanJar(file) {
  let archive
  try {
    archive = await ZipArchive.open(file)
  } catch {
    return
  }
  try {
    jars += 1
    const entries = archive.entries.filter((entry) => entry.isDirectory !== true)
    const declared = []
    for (const entry of entries) {
      if (/^(fabric\.mod\.json|quilt\.mod\.json|META-INF\/mods\.toml|META-INF\/neoforge\.mods\.toml|META-INF\/MANIFEST\.MF)$/.test(entry.name)) {
        let text
        try {
          text = await archive.readText(entry.name, { maxBytes: 256 * 1024 })
        } catch {
          continue
        }
        if (text === undefined) continue
        withMetadata += 1
        for (const match of text.matchAll(/license\s*[=:]\s*"([^"]*)"|License:\s*(.+)/gi)) {
          const value = (match[1] ?? match[2] ?? '').trim()
          if (value !== '') declared.push(value)
        }
      }
      if (/^(LICEN[CS]E|COPYING|UNLICENSE)/i.test(entry.name)) {
        let text
        try {
          text = await archive.readText(entry.name, { maxBytes: 96 * 1024 })
        } catch {
          continue
        }
        if (text !== undefined && /\bLicenseRef-/i.test(text)) {
          mentions += 1
          seen.push(`${path.basename(file)} → ${entry.name} body`)
        }
      }
    }
    if (declared.length > 0) {
      withLicenseField += 1
      for (const value of declared) {
        if (/\bLicenseRef-/i.test(value)) {
          mentions += 1
          seen.push(`${path.basename(file)} → declared "${value}"`)
        }
      }
    }
  } finally {
    await archive.close()
  }
}

async function walk(dir, depth = 0) {
  if (depth > 2) return
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await walk(full, depth + 1)
      continue
    }
    if (!entry.name.endsWith('.jar')) continue
    try {
      const info = await stat(full)
      if (info.size > 64 * 1024 * 1024) continue
    } catch {
      continue
    }
    await scanJar(full)
  }
}

await walk(CORPUS)
await walk(path.join(REPO, 'test', 'fixtures'))

line(`  jars scanned:            ${jars}`)
line(`  with loader metadata:    ${withMetadata}`)
line(`  with a licence field:    ${withLicenseField}`)
line(`  LicenseRef occurrences:  ${mentions}`)
for (const item of seen.slice(0, 10)) line(`    · ${item}`)
line('  (corpus is what is installed on this machine: a desktop app and its library jars,')
line('   plus this repo fixture. No .minecraft and no Modrinth cache here, so this measures')
line('   "library jars", not "mod jars" — the number is a floor, not the ecosystem rate.)')

/* ------------------------------------------------------------- §3 end result -- */

head('§3 what the report would say')

const main = classifyDeclaration('MIT')
for (const spelling of [
  'LicenseRef-proprietary',
  'LicenseRef-Custom',
  'MIT AND LicenseRef-proprietary',
  'LicenseRef-scancode-unknown-license-reference',
]) {
  const payload = classifyDeclaration(spelling)
  const verdict = compatibility(main, payload)
  line(`  main MIT vs payload ${spelling}`)
  line(`    licence=${payload.license} copyleft=${payload.copyleft} label=${payload.label}`)
  line(`    verdict=${verdict.verdict}`)
  line(`    reason=${verdict.reason}`)
}

head('§4 what the tables know')
line(`  labels seen above: ${new Set(rows.map((row) => row.label)).size}`)
line(`  any label mentioning LicenseRef: ${rows.some((row) => /LicenseRef/i.test(row.label))}`)
line(`  copyleft tiers seen above: ${[...new Set(rows.map((row) => row.copyleft))].join(', ')}`)

line()
line('done (read-only; nothing was written)')