#!/usr/bin/env node
/**
 * Regression baseline for the Kotlin/Java reader.
 *
 * `test/fixtures/parser/corpus.jsonl` holds every distinct source set the API
 * suites feed to `extractApi` (421 of them, harvested from a real test run);
 * `baseline.json` holds what the reader produced for each at v2.11.0.
 *
 * Why this exists: the 608 API assertions say "this member is named getCount
 * and returns Int". They cannot say "and nothing else changed". A parser
 * rewrite that quietly drops 40 members from fixtures nobody asserted on would
 * keep every suite green. This compares whole surfaces, so the diff is the
 * thing you review — not a pass/fail.
 *
 * Usage:
 *   node scripts/snapshot-parser.mjs             verify, print a digest, exit 1 on any difference
 *   node scripts/snapshot-parser.mjs --report f  same, and write the markdown diff to f
 *   node scripts/snapshot-parser.mjs --write     accept the current reader as the new baseline
 *   node scripts/snapshot-parser.mjs --only 1a2b3c   one corpus entry, full detail
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const corpusPath = path.join(root, 'test', 'fixtures', 'parser', 'corpus.jsonl')
const baselinePath = path.join(root, 'test', 'fixtures', 'parser', 'baseline.json')

const { extractApi } = await import(
  pathToFileURL(path.join(root, 'lib', 'forward', 'engineering', 'apisurface.js')).href
)

const args = process.argv.slice(2)
const write = args.includes('--write')
const onlyIndex = args.indexOf('--only')
const only = onlyIndex === -1 ? undefined : args[onlyIndex + 1]
const reportIndex = args.indexOf('--report')
const reportPath = reportIndex === -1 ? undefined : args[reportIndex + 1]

/** Stable identity for a type, independent of the order it was read in. */
const typeKey = (type) => type.fqn ?? type.name

/** Stable identity for a member: the link target, not the display text. */
function memberKey(member) {
  return member.kind === 'method'
    ? `method:${member.name}(${member.params.join(',')})`
    : `field:${member.name}`
}

/** A one-line description of a member, so a diff line is readable on its own. */
function describe(member) {
  const modifiers = member.modifiers.length === 0 ? '' : `${member.modifiers.join(' ')} `
  const returns = member.kind === 'method' ? `: ${member.type}` : `: ${member.type}`
  return `${member.kind === 'method' ? 'fun' : 'val'} ${modifiers}${member.name}(${member.params.join(',')})${returns}`
}

/**
 * A type flattened into comparable rows. Fields are listed in a fixed order so
 * that two readers printing the same surface produce the same text even if they
 * happen to fill the object in a different order.
 */
function rowsOfType(type) {
  const rows = new Map()
  for (const field of ['kind', 'visibility', 'modifiers', 'superTypes', 'typeParameters', 'valueClass', 'enumConstants', 'origin']) {
    const value = type[field]
    if (value === undefined) continue
    const text = Array.isArray(value) ? value.join(',') : String(value)
    if (text === '') continue
    rows.set(field, text)
  }
  for (const member of type.members) {
    rows.set(memberKey(member), describe(member) + ` [${member.visibility}]`)
  }
  return rows
}

function diffSurfaces(before, after) {
  const changes = []
  const beforeTypes = new Map(before.map((t) => [typeKey(t), t]))
  const afterTypes = new Map(after.map((t) => [typeKey(t), t]))

  for (const [key, type] of beforeTypes) {
    if (!afterTypes.has(key)) changes.push({ kind: 'removed type', where: key, detail: describeType(type) })
  }
  for (const [key] of afterTypes) {
    if (!beforeTypes.has(key)) changes.push({ kind: 'added type', where: key, detail: describeType(afterTypes.get(key)) })
  }
  for (const [key, beforeType] of beforeTypes) {
    const afterType = afterTypes.get(key)
    if (afterType === undefined) continue
    const beforeRows = rowsOfType(beforeType)
    const afterRows = rowsOfType(afterType)
    for (const [row, value] of beforeRows) {
      if (!afterRows.has(row)) changes.push({ kind: 'removed', where: `${key} ${row}`, detail: value })
      else if (afterRows.get(row) !== value) {
        changes.push({ kind: 'changed', where: `${key} ${row}`, detail: `${value}  →  ${afterRows.get(row)}` })
      }
    }
    for (const [row, value] of afterRows) {
      if (!beforeRows.has(row)) changes.push({ kind: 'added', where: `${key} ${row}`, detail: value })
    }
  }
  // Reading order is part of the output too: a report lists types in this order.
  const beforeOrder = before.map(typeKey).join('>')
  const afterOrder = after.map(typeKey).join('>')
  if (beforeOrder !== afterOrder) changes.push({ kind: 'order', where: 'types', detail: `${beforeOrder}  →  ${afterOrder}` })

  return changes
}

function describeType(type) {
  return `${type.kind} ${type.visibility} ${typeKey(type)} (${type.members.length} members)`
}

const corpus = (await readFile(corpusPath, 'utf8'))
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line))
const baseline = JSON.parse(await readFile(baselinePath, 'utf8'))

const selected = only === undefined ? corpus : corpus.filter((entry) => entry.id === only)
if (selected.length === 0) {
  console.error(`no corpus entry with id ${only}`)
  process.exit(2)
}

const report = []
let differing = 0
let changedRows = 0
const next = {}

for (const entry of selected) {
  const types = extractApi(
    entry.sources.map((s) => ({
      relative: s.relative,
      absolute: s.relative,
      text: s.text,
      ...(s.language === undefined ? {} : { language: s.language }),
    })),
  )
  next[entry.id] = types
  const before = baseline[entry.id]
  if (before === undefined) {
    differing += 1
    report.push(`### ${entry.id} — no baseline entry`)
    continue
  }
  const changes = diffSurfaces(before, types)
  if (changes.length === 0) continue
  differing += 1
  changedRows += changes.length
  const files = entry.sources.map((s) => s.relative).join(', ')
  report.push(`### ${entry.id} (${files})`)
  for (const change of changes) {
    report.push(`- **${change.kind}** \`${change.where}\` — ${change.detail}`)
  }
  report.push('')
}

const digest = [
  `corpus: ${selected.length} source sets`,
  `types: ${selected.reduce((n, e) => n + (baseline[e.id]?.length ?? 0), 0)} baseline`,
  differing === 0
    ? 'reader output matches the baseline'
    : `${differing} source sets differ (${changedRows} rows)`,
].join(' / ')
console.log(digest)

if (reportPath !== undefined && report.length > 0) {
  await writeFile(reportPath, `# Parser baseline diff\n\n${digest}\n\n${report.join('\n')}\n`, 'utf8')
  console.log(`wrote ${reportPath}`)
}

if (write) {
  const merged = only === undefined ? next : { ...baseline, ...next }
  const ordered = Object.fromEntries(Object.keys(merged).sort().map((id) => [id, merged[id]]))
  await writeFile(baselinePath, JSON.stringify(ordered) + '\n', 'utf8')
  console.log(`baseline rewritten: ${Object.keys(ordered).length} entries`)
  process.exit(0)
}

if (differing > 0) {
  console.log(report.slice(0, 40).join('\n'))
  if (report.length > 40) console.log(`... ${report.length - 40} more lines (use --report)`)
  process.exit(1)
}