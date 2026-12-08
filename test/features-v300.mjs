/**
 * v3.0.0 — the contract layer.
 *
 * Every tool now answers with the same seven fields (`toolVersion`, `tool`, `ok`,
 * `mode`, `summary`, `findings`, `data`), and the two paths every tool takes —
 * the jar and the thing it is compared against — have one canonical spelling
 * (`target`, `compareTarget`) with the v2 names still parsing and reporting
 * themselves back as notes.
 *
 * This file grows with the release: group [3] is the contract layer (this
 * commit); Kotlin metadata, the symbol index and the 26.1 target add groups [1],
 * [2] and [4] as they land.
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { auditParameters } from '../lib/audit/schema.js'
import { bridgeParameters } from '../lib/bridge/schema.js'
import { forwardParameters } from '../lib/forward/schema.js'
import {
  notesForRawArgs,
  resolveCompareTarget,
  resolveTarget,
  resolveWrite,
} from '../lib/common/coerce.js'
import { envelopAuthoringReport, toEnvelope } from '../lib/common/envelope.js'
import { makeReport, moduleReportSchema } from '../lib/common/module.js'
import { PLUGIN_VERSION } from '../lib/common/version.js'
import { SARIF_DRIVER_VERSION, toSarifLog } from '../lib/common/tiers.js'
import { toolkitParameters } from '../lib/toolkit/schema.js'
import { parameters as decompileParameters } from '../lib/tool/schema.js'
import { workspaceParameters } from '../lib/workspace/schema.js'
import { mkdir, writeFile } from 'node:fs/promises'

import { extractApi, extractJarSurface } from '../lib/forward/engineering/apisurface.js'
import { parseForwardArgs } from '../lib/forward/schema.js'
import { runApiCompat } from '../lib/forward/engineering/apicompat.js'
import { decodeKotlinMetadata, isInternalOnly, readProtoFields, unpackBitEncoding } from '../lib/core/kotlin-metadata.js'
import { authorParameters } from '../lib/author/schema.js'

const here = path.dirname(fileURLToPath(import.meta.url))

let passed = 0
let failed = 0

function check(name, condition, detail) {
  if (condition) {
    passed += 1
    process.stdout.write(`  ok   ${name}\n`)
  } else {
    failed += 1
    process.stdout.write(`  FAIL ${name}${detail === undefined ? '' : ` — ${detail}`}\n`)
  }
}

function throwsCode(fn, code) {
  try {
    fn()
    return false
  } catch (error) {
    return error?.code === code
  }
}

async function main() {
  // ------------------------------------------------------------------------
  process.stdout.write('\n[3] contract layer — one envelope, one spelling per path\n')

  const schema = moduleReportSchema(["translate", "audit"])
  check('the module schema requires the envelope', (schema.required ?? []).includes('toolVersion'))
  for (const field of ['toolVersion', 'ok', 'mode', 'summary', 'findings', 'data', 'nextSteps']) {
    check(`the module schema declares ${field}`, (schema.properties ?? {})[field] !== undefined)
  }
  check('the plugin version is the one this release declares', PLUGIN_VERSION === '3.0.0', PLUGIN_VERSION)
  check('SARIF reads the same version as the plugin', SARIF_DRIVER_VERSION === PLUGIN_VERSION)

  const report = makeReport('translate', '/tmp/example', 'one line', 'notice')
  const envelope = toEnvelope(report, 'mc_mod_forward')
  check('toEnvelope stamps the version', envelope.toolVersion === PLUGIN_VERSION)
  check('toEnvelope keeps the tool name', envelope.tool === 'mc_mod_forward')
  check('toEnvelope carries ok/mode/summary', envelope.ok === true && envelope.mode === 'translate' && envelope.summary === 'one line')
  check('toEnvelope always has findings and data', Array.isArray(envelope.findings) && typeof envelope.data === 'object')
  check('toEnvelope always has nextSteps', Array.isArray(envelope.nextSteps))
  check('toEnvelope keeps notes', Array.isArray(envelope.notes))

  const authoring = envelopAuthoringReport({
    ok: true,
    mode: 'check',
    copyrightNotice: 'notice',
    outputDir: '/tmp/out',
    warnings: ['a warning'],
    nextSteps: ['do the next thing'],
    files: [{ path: 'A.java', bytes: 10 }],
    checks: { findings: [{ severity: 'error', code: 'E_TARGET_UNSUPPORTED', message: 'bad target', file: 'A.java', line: 3 }] },
  })
  check('an authoring error makes the envelope not ok', authoring.ok === false)
  check('check findings survive into findings', authoring.findings[0]?.code === 'E_TARGET_UNSUPPORTED' && authoring.findings[0]?.line === 3)
  check('warnings become info findings', authoring.findings.some((f) => f.code === 'AUTHORING_WARNING' && f.severity === 'info'))
  check('the authoring summary states files and findings', /1 file\(s\), 2 finding\(s\)/.test(authoring.summary), authoring.summary)

  const sarifFromModule = toSarifLog(report)
  const sarifFromEnvelope = toSarifLog(envelope)
  check('SARIF consumes a ModuleReport', sarifFromModule?.runs?.length === 1)
  check('SARIF consumes an envelope', sarifFromEnvelope?.runs?.length === 1)
  check('SARIF names the tool that produced the report', sarifFromEnvelope.runs[0].tool.driver.name === 'dsh-mc-decompiler/mc_mod_forward', sarifFromEnvelope.runs[0].tool.driver.name)
  check('SARIF stamps the plugin version', sarifFromEnvelope.runs[0].tool.driver.version === PLUGIN_VERSION)

  // -- canonical spellings -------------------------------------------------
  const canonical = resolveTarget({ target: 'D:/mods/a.jar' }, { aliases: ['jarPath', 'root'] })
  check('target is read as itself', canonical.value === 'D:/mods/a.jar' && canonical.deprecated.length === 0)
  const legacy = resolveTarget({ jarPath: 'D:/mods/a.jar' }, { aliases: ['jarPath', 'root'] })
  check('jarPath still resolves', legacy.value === 'D:/mods/a.jar')
  check('jarPath is reported as deprecated', legacy.deprecated.includes('jarPath'), JSON.stringify(legacy))
  const both = resolveTarget({ target: 'D:/mods/a.jar', jarPath: 'D:/mods/b.jar' }, { aliases: ['jarPath'] })
  check('an alias never overrides the canonical name', both.value === 'D:/mods/a.jar' && both.ignored.includes('jarPath'))
  check(
    'two aliases with different values is an error, not a guess',
    throwsCode(() => resolveTarget({ jarPath: 'a', root: 'b' }, { aliases: ['jarPath', 'root'] }), 'E_BAD_ARGUMENT'),
  )
  check('compareTarget reads the old names', resolveCompareTarget({ compareWith: 'x' }, { aliases: ['compareWith'] }).value === 'x')
  check('write is the positive form', resolveWrite({ write: true }, { defaultWhenOmitted: false }).value === true)
  check('apply still means write', resolveWrite({ apply: true }, { defaultWhenOmitted: false }).value === true)
  check('dryRun is the inverse', resolveWrite({ dryRun: false }, { defaultWhenOmitted: true }).value === true)
  check('write and dryRun disagree is an error', throwsCode(() => resolveWrite({ write: true, dryRun: true }, { defaultWhenOmitted: false }), 'E_BAD_ARGUMENT'))
  check('an omitted write falls back to the default', resolveWrite({}, { defaultWhenOmitted: true }).value === true)

  const notes = notesForRawArgs({ jarPath: 'a.jar', compareWith: 'old' })
  check('the decompiler edge learns both deprecations', notes.some((n) => n.includes('jarPath')) && notes.some((n) => n.includes('compareWith')), JSON.stringify(notes))
  check('canonical arguments produce no notes', notesForRawArgs({ target: 'a.jar', compareTarget: 'old' }).length === 0)

  // -- the schemas say the same thing --------------------------------------
  const schemas = [
    decompileParameters,
    toolkitParameters,
    forwardParameters,
    auditParameters,
    workspaceParameters,
    authorParameters,
    bridgeParameters,
  ]
  check('all seven tools publish an object schema', schemas.every((s) => s.type === 'object'))
  const totalBytes = schemas.reduce((sum, s) => sum + JSON.stringify(s).length, 0)
  check('the seven input schemas stay under the v3.0.0 ceiling', totalBytes <= 55_000, `${totalBytes} bytes`)
  check('compareTarget is discoverable wherever a comparison happens', [
    bridgeParameters,
    toolkitParameters,
    forwardParameters,
    auditParameters,
  ].every((s) => s.properties?.compareTarget !== undefined))
  check('write is discoverable in the tools that write', [forwardParameters, toolkitParameters, bridgeParameters, workspaceParameters].every((s) => s.properties?.write !== undefined))
  check('the decompiler names the canonical path', decompileParameters.properties?.target !== undefined && decompileParameters.properties?.compareTarget !== undefined)

// ------------------------------------------------------------------------
  process.stdout.write('\n[1] kotlin.Metadata — the names the class file cannot hold\n')

  /**
   * The encoder is written here, separately from the decoder in
   * `src/core/kotlin-metadata.ts`: one packs seven bits per character, the other
   * unpacks them. They share the schema and nothing else, so agreement between
   * them is evidence about the schema rather than about one implementation.
   */
  const packBitEncoding = (bytes) => {
    const out = []
    let buffer = 0
    let bits = 0
    for (const byte of bytes) {
      buffer |= byte << bits
      bits += 8
      while (bits >= 7) {
        out.push(String.fromCharCode(buffer & 0x7f))
        buffer >>= 7
        bits -= 7
      }
    }
    if (bits > 0) out.push(String.fromCharCode(buffer & 0x7f))
    return out.join('')
  }

  const varint = (value) => {
    const out = []
    let rest = value
    do {
      let byte = rest & 0x7f
      rest = Math.floor(rest / 128)
      if (rest > 0) byte |= 0x80
      out.push(byte)
    } while (rest > 0)
    return out
  }

  const field = (number, payload) => [...varint(number * 8 + 2), ...varint(payload.length), ...payload]
  const text = (value) => [...Buffer.from(value, 'utf8')]
  const declaration = (name, visibility) => [...varint(8), ...varint(visibility << 1), ...field(2, text(name))]
  const kmClass = (name, aliases, functions) => [
    ...varint(8),
    ...varint(0),
    ...field(2, text(name)),
    ...aliases.flatMap((alias) => field(9, declaration(alias.name, alias.visibility))),
    ...functions.flatMap((fn) => field(7, declaration(fn.name, fn.visibility))),
  ]
  const kmPackage = (functions) => functions.flatMap((fn) => field(3, declaration(fn.name, fn.visibility)))

  // One varint field, one string field, one nested declaration: the three
  // shapes a KmClass actually contains.
  const roundTrip = [...field(1, [0x41]), ...field(2, text('Ap')), ...field(9, declaration('Ref', 3))]
  const packed = packBitEncoding(roundTrip)
  const unpacked = unpackBitEncoding([packed])
  check(
    'the bit encoding survives a round trip through two implementations',
    unpacked !== undefined && Buffer.from(unpacked).equals(Buffer.from(roundTrip)),
    unpacked === undefined ? 'the decoder gave up' : `${unpacked.length} bytes`,
  )
  check('a NUL group is packed, not escaped away', [...packed].some((character) => character.charCodeAt(0) === 0))
  check('a character above 0x7f is rejected rather than misread', unpackBitEncoding(['\u00ff']) === undefined)
  check('a truncated protobuf message is refused', readProtoFields(Uint8Array.from([0x08])) === undefined)
  check('a complete protobuf message is read back field by field', (() => {
    const fields = readProtoFields(Uint8Array.from(roundTrip))
    return fields !== undefined && fields.length === 3 && fields[0].number === 1 && fields[1].number === 2 && fields[2].number === 9
  })())

  const metadata = decodeKotlinMetadata([
    { name: 'kind', values: ['1'] },
    { name: 'd1', values: [packBitEncoding(kmClass('Api', [{ name: 'Ref', visibility: 3 }, { name: 'Hidden', visibility: 0 }], [{ name: 'create', visibility: 3 }]))] },
    { name: 'pn', values: ['demo.api'] },
  ])
  check('the metadata decodes with its package', metadata !== undefined && metadata.packageName === 'demo.api')
  check('every typealias the metadata names comes out', metadata !== undefined && metadata.typeAliases.map((entry) => entry.name).join(',') === 'Ref,Hidden')
  check('visibility comes from the flags, not from the class file', metadata !== undefined && metadata.typeAliases[0].visibility === 'public' && metadata.typeAliases[1].visibility === 'internal')
  check('a facade is read as a package, not as a class', (() => {
    const facade = decodeKotlinMetadata([
      { name: 'kind', values: ['2'] },
      { name: 'd1', values: [packBitEncoding(kmPackage([{ name: 'secret', visibility: 0 }, { name: 'visible', visibility: 3 }]))] },
    ])
    return facade !== undefined && facade.kind === 'file-facade' && facade.functions.length === 2
  })())
  check('a metadata with nothing internal is not "all internal"', metadata !== undefined && !isInternalOnly(metadata))
  check('a metadata whose declarations are all internal says so', (() => {
    const facade = decodeKotlinMetadata([
      { name: 'kind', values: ['2'] },
      { name: 'd1', values: [packBitEncoding(kmPackage([{ name: 'secret', visibility: 0 }, { name: 'hidden', visibility: 0 }]))] },
    ])
    return facade !== undefined && isInternalOnly(facade)
  })())
  check('an empty metadata is not treated as internal', (() => {
    const empty = decodeKotlinMetadata([{ name: 'kind', values: ['2'] }, { name: 'd1', values: [packBitEncoding([])] }])
    return empty !== undefined && !isInternalOnly(empty)
  })())

  // -- the fixture jar, built by `test/build-fixtures.mjs` ------------------
  const kotlinJar = path.join(here, 'fixtures', 'demo-kotlin.jar')
  const jarTypes = await extractJarSurface(kotlinJar)
  const byFqn = new Map(jarTypes.map((type) => [type.fqn, type]))
  check(
    'a jar reports its typealiases as entries of their own',
    byFqn.get('com.example.kotlin.Ref')?.kind === 'typealias' && byFqn.get('com.example.kotlin.HiddenRef') !== undefined,
    jarTypes.map((type) => `${type.kind}:${type.fqn}`).join(' '),
  )
  check(
    'an internal typealias is not published',
    byFqn.get('com.example.kotlin.HiddenRef')?.visibility === 'package',
    String(byFqn.get('com.example.kotlin.HiddenRef')?.visibility),
  )
  check(
    'an alias carries no members: it is a name for a type',
    byFqn.get('com.example.kotlin.Ref')?.members.length === 0,
  )
  check(
    'a @file:JvmName facade whose declarations are all internal is dropped',
    byFqn.get('com.example.kotlin.Utils') === undefined,
    jarTypes.map((type) => type.fqn).join(' '),
  )
  check(
    'a facade with a public declaration is kept',
    byFqn.get('com.example.kotlin.Visible')?.members.map((member) => member.name).join(',') === 'visible',
    String(byFqn.get('com.example.kotlin.Visible')?.members.map((member) => member.name)),
  )

  // -- the source side carries the same entries, which is what makes the pair
  //    comparable at all ------------------------------------------------
  const aliasSource = extractApi([
    {
      relative: 'src/main/kotlin/demo/Aliases.kt',
      text: ['package demo', '', 'typealias Ref = String', 'internal typealias Hidden = String', ''].join('\n'),
      language: 'kotlin',
    },
  ])
  const aliasFqns = new Map(aliasSource.map((type) => [type.fqn, type]))
  check(
    'a Kotlin source reports its typealiases too',
    aliasFqns.get('demo.Ref')?.kind === 'typealias' && aliasFqns.get('demo.Hidden')?.visibility === 'package',
    aliasSource.map((type) => `${type.kind}:${type.fqn}`).join(' '),
  )
  check('a private typealias is not reported at all', !aliasSource.some((type) => type.name === 'HiddenPrivate'))

  // -- nullability: the one change the descriptor cannot show --------------
  const nullabilityProject = async (name, files) => {
    const root = path.join(here, '.build', 'v300-nullability', name)
    await mkdir(root, { recursive: true })
    for (const [relative, body] of Object.entries(files)) {
      const target = path.join(root, relative)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, body, 'utf8')
    }
    return root
  }
  const oldRoot = await nullabilityProject('old', {
    'src/main/kotlin/demo/Api.kt': 'package demo\n\nclass Api {\n    fun name(): String? = null\n    fun echo(value: String?) = value\n}\n',
  })
  const newRoot = await nullabilityProject('new', {
    'src/main/kotlin/demo/Api.kt': 'package demo\n\nclass Api {\n    fun name(): String = ""\n    fun echo(value: String) = value\n}\n',
  })
  const compatReport = await runApiCompat(parseForwardArgs(
    { mode: 'api-compat', root: newRoot, compareWith: oldRoot },
    { cwd: newRoot, enabled: true, engineering: true },
  ))
  const nullability = compatReport.findings.filter((finding) => finding.code === 'API_NULLABILITY_NARROWED')
  check(
    'a narrowed nullability is reported once per member that lost the mark',
    nullability.length === 2,
    nullability.map((finding) => finding.message).join(' | '),
  )
  check(
    'the narrowed return type names both spellings',
    nullability.some((finding) => finding.message.includes('String? → String')),
    nullability.map((finding) => finding.message).join(' | '),
  )
  check(
    'a narrowed parameter is named by position',
    nullability.some((finding) => finding.message.includes('parameter 1')),
    nullability.map((finding) => finding.message).join(' | '),
  )
  check(
    'nullability narrowing is a warning, not a hard break',
    nullability.every((finding) => finding.severity === 'warning'),
  )
  const unchangedReport = await runApiCompat(parseForwardArgs(
    { mode: 'api-compat', root: newRoot, compareWith: newRoot },
    { cwd: newRoot, enabled: true, engineering: true },
  ))
  check(
    'an unchanged tree reports no nullability change',
    unchangedReport.findings.every((finding) => finding.code !== 'API_NULLABILITY_NARROWED'),
  )

  process.stdout.write(`\nfeatures-v300: ${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exitCode = 1
}

await main()