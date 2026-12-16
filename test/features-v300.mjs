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
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'

import { extractApi, extractJarSurface } from '../lib/forward/engineering/apisurface.js'
import { parseForwardArgs } from '../lib/forward/schema.js'
import { runApiCompat } from '../lib/forward/engineering/apicompat.js'
import { runRegistryGraph } from '../lib/forward/registry.js'
import { renameInProject } from '../lib/toolkit/rename.js'
import { buildSymbolIndex } from '../lib/toolkit/symbols.js'
import {
  HAS_DEFAULT_VALUE_MASK,
  HAS_DEFAULT_VALUE_SHIFT,
  decodeKotlinMetadata,
  isInternalOnly,
  ktDeclaresDefaultValue,
  readProtoFields,
  unpackBitEncoding,
} from '../lib/core/kotlin-metadata.js'
import { kotlinDefaultMaskOfMetadata } from '../lib/forward/engineering/apisurface.js'
import { authorParameters } from '../lib/author/schema.js'
import { resolveTarget as resolveAuthorTarget, usesSingularDataFolders } from '../lib/author/targets.js'
import { scaffoldProject } from '../lib/author/scaffold.js'
import { defaultStyle } from '../lib/author/style.js'
import { FORWARD_TARGETS, profileFor } from '../lib/forward/types.js'
import { runForward } from '../lib/forward/run.js'
import { closeScan, openJar, scanJar } from '../lib/audit/scan.js'
import { detectLoader, summarizeJar } from '../lib/core/loader.js'
import { scanPreflight } from '../lib/core/preflight.js'
import { parseAuditArgs } from '../lib/audit/schema.js'
import { runObfuscationPipeline } from '../lib/audit/pipeline.js'
import { detectGradleWrapper, verifySources } from '../lib/common/buildcheck.js'
import { writeZip } from '../lib/core/zipper.js'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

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
  // Read the version instead of pinning it: a literal here would have to be
  // edited on every release, and `version.ts` already promises `package.json`
  // is the single source of truth.
  const pkgVersion = JSON.parse(await readFile(path.join(here, '..', 'package.json'), 'utf8')).version
  check('the plugin version is the one this release declares', PLUGIN_VERSION === pkgVersion, `${PLUGIN_VERSION} vs ${pkgVersion}`)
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

  // ----------------------------------------------------------------------
  // HAS_DEFAULT_VALUE: bit 1 of ProtoBuf.ValueParameter.flags.
  //
  // Verified against kotlinc 2.4.10: `fun greet(name: String = "world",
  // times: Int = 1)` stores flags = 2 (bit 1) on each defaulted parameter;
  // `fun onlySecond(a: Int, b: String = "x")` stores flags = 0 on `a` and 2
  // on `b`; `@JvmOverloads fun overloaded(a: Int = 1, b: String = "x")`
  // stores 2 on both. The two checks below pin the bit and decode a real
  // 2.4.10 payload (base64 of the raw d1 code units plus its d2 table).
  // ----------------------------------------------------------------------
  check(
    'HAS_DEFAULT_VALUE is bit 1 (mask 0b10) of ValueParameter.flags',
    HAS_DEFAULT_VALUE_SHIFT === 1 && HAS_DEFAULT_VALUE_MASK === 2
      && ktDeclaresDefaultValue(0) === false
      && ktDeclaresDefaultValue(1) === false
      && ktDeclaresDefaultValue(2) === true
      && ktDeclaresDefaultValue(3) === true,
    `shift=${HAS_DEFAULT_VALUE_SHIFT} mask=${HAS_DEFAULT_VALUE_MASK}`,
  )
  check('the legacy packed layout decodes value-parameter default flags too', (() => {
    const valueParam = (name, declaresDefault) => [
      ...varint(8), ...varint(declaresDefault ? 2 : 0), ...field(2, text(name)),
    ]
    const fn = [
      ...varint(8), ...varint(6),
      ...field(2, text('mix')),
      ...field(6, valueParam('a', false)),
      ...field(6, valueParam('b', true)),
    ]
    const decoded = decodeKotlinMetadata([
      { name: 'kind', values: ['2'] },
      { name: 'd1', values: [packBitEncoding([...field(3, fn)])] },
    ])
    const params = decoded?.functions[0]?.valueParameters
    return decoded?.functions[0]?.name === 'mix'
      && decoded.functions[0].visibility === 'public'
      && params !== undefined && params.length === 2
      && params[0].name === 'a' && params[0].flags === 0 && !params[0].declaresDefaultValue
      && params[1].name === 'b' && params[1].flags === 2 && params[1].declaresDefaultValue
  })())
  const REAL_D1_BASE64 = 'ACAKAhgCCgIQAAoCCAMKAhAOCgIIAgoCEAgKAggGCgIYAhgAMgIwAUIHogYECAIQA0oaEAQaAjAFMggIAhAGGgIwBTIICAIQBxoCMAhKGBAJGgIwBTIGEAoaAjAIMggIAhALGgIwBUoOEAwaAjAIMgYQDRoCMAhKIBAOGgIwBTIICAIQChoCMAgyCAgCEAsaAjAFSAdiAggP'
  const REAL_D2 = ['Ldemo/Greeter;', '', '<init>', '()V', 'greet', '', 'name', 'times', '', 'onlySecond', 'a', 'b', 'plain', 'x', 'overloaded', 'Lkotlin/jvm/JvmOverloads;']
  const realD1 = [...Buffer.from(REAL_D1_BASE64, 'base64')].map((byte) => String.fromCharCode(byte)).join('')
  const realMetadata = decodeKotlinMetadata([
    { name: 'mv', values: ['2', '4', '0'] },
    { name: 'k', values: ['1'] },
    { name: 'xi', values: ['48'] },
    { name: 'd1', values: [realD1] },
    { name: 'd2', values: REAL_D2 },
  ])
  const realFn = (name) => realMetadata?.functions.find((fn) => fn.name === name)
  check(
    'a real kotlinc 2.4.10 kotlin.Metadata decodes (k element, raw d1 bytes, d2 indices)',
    realMetadata !== undefined && realMetadata.decoded && realMetadata.kind === 'class'
      && realMetadata.functions.map((fn) => fn.name).join(',') === 'greet,onlySecond,plain,overloaded',
    realMetadata === undefined ? 'undefined' : realMetadata.functions.map((fn) => fn.name).join(','),
  )
  check(
    'a real function with omitted flags defaults to public, ValueParameter flags decode per parameter',
    realFn('greet')?.visibility === 'public'
      && realFn('greet')?.flags === 6
      && JSON.stringify(kotlinDefaultMaskOfMetadata(realMetadata, 'greet')) === '[true,true]'
      && JSON.stringify(kotlinDefaultMaskOfMetadata(realMetadata, 'onlySecond')) === '[false,true]'
      && JSON.stringify(kotlinDefaultMaskOfMetadata(realMetadata, 'plain')) === '[false]'
      && JSON.stringify(kotlinDefaultMaskOfMetadata(realMetadata, 'overloaded')) === '[true,true]',
    JSON.stringify({
      greet: kotlinDefaultMaskOfMetadata(realMetadata, 'greet'),
      onlySecond: kotlinDefaultMaskOfMetadata(realMetadata, 'onlySecond'),
      plain: kotlinDefaultMaskOfMetadata(realMetadata, 'plain'),
      overloaded: kotlinDefaultMaskOfMetadata(realMetadata, 'overloaded'),
    }),
  )
  check(
    'real value parameter names and flags are kept: only the second parameter declares a default',
    (() => {
      const params = realFn('onlySecond')?.valueParameters
      return params !== undefined && params.length === 2
        && params[0].name === 'a' && params[0].flags === 0 && !params[0].declaresDefaultValue
        && params[1].name === 'b' && params[1].flags === 2 && params[1].declaresDefaultValue
    })(),
  )
  check(
    'the source-text heuristic stays available when metadata carries no parameters',
    kotlinDefaultMaskOfMetadata(metadata, 'create') === undefined
      && kotlinDefaultMaskOfMetadata(undefined, 'create') === undefined,
  )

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


  /* ------------------------------------------------------------------ [2] symbols */
  console.log('\n[2] symbol index, scoped rename, cross-file registrations')
  const symbolsRoot = path.join(here, '.build', 'v300-symbols')
  await rm(symbolsRoot, { recursive: true, force: true })
  const write = async (relative, text) => {
    const target = path.join(symbolsRoot, relative)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, text)
  }
  const read = async (relative) => readFile(path.join(symbolsRoot, relative), 'utf8')

  await write('gradle.properties', 'mod_id=demomod\n')
  await write(
    'src/main/java/com/example/util/Helper.java',
    [
      'package com.example.util;',
      '',
      'public class Helper {',
      '  private final String label;',
      '',
      '  public Helper(String label) {',
      '    this.label = label;',
      '  }',
      '',
      '  public static Helper of(String label) {',
      '    return new Helper(label);',
      '  }',
      '',
      '  public String getLabel() {',
      '    return this.label;',
      '  }',
      '}',
      '',
    ].join('\n'),
  )
  await write(
    'src/main/java/com/example/client/Helper.java',
    [
      'package com.example.client;',
      '',
      'public class Helper {',
      '  public static String render() {',
      '    return "client";',
      '  }',
      '}',
      '',
    ].join('\n'),
  )
  await write(
    'src/main/java/com/example/app/Main.java',
    [
      'package com.example.app;',
      '',
      'import com.example.util.Helper;',
      '',
      'public class Main {',
      '  public void run() {',
      '    Helper helper = Helper.of("main");',
      '    System.out.println(helper.getLabel());',
      '  }',
      '}',
      '',
    ].join('\n'),
  )
  await write(
    'src/main/java/com/example/app/User.java',
    [
      'package com.example.app;',
      '',
      'import com.example.client.*;',
      '',
      'public class User {',
      '  public String name() {',
      '    return Helper.render();',
      '  }',
      '}',
      '',
    ].join('\n'),
  )

  const index = await buildSymbolIndex(symbolsRoot)
  const mainFile = 'src/main/java/com/example/app/Main.java'
  const userFile = 'src/main/java/com/example/app/User.java'
  const utilFile = 'src/main/java/com/example/util/Helper.java'

  const imported = index.resolve(mainFile, 'Helper')
  check('an explicit import decides what a simple name means', imported.fqn === 'com.example.util.Helper', JSON.stringify(imported))
  const wildcard = index.resolve(userFile, 'Helper')
  check(
    'a wildcard import resolves to the one type it could bind',
    wildcard.sort === 'wildcard' && wildcard.fqn === 'com.example.client.Helper',
    JSON.stringify(wildcard),
  )
  const declared = index.resolve(utilFile, 'Helper')
  check('a declaration resolves to itself', declared.sort === 'declare' && declared.fqn === 'com.example.util.Helper', JSON.stringify(declared))
  const nowhere = index.resolve(mainFile, 'Nothing')
  check('a name nobody declares resolves as unknown', nowhere.sort === 'unknown', JSON.stringify(nowhere))
  check(
    'the index lists both packages',
    index.packages().includes('com.example.util') && index.packages().includes('com.example.app'),
    index.packages().join(','),
  )
  const ofMembers = index.members('of')
  check(
    'members are indexed with the type that owns them',
    ofMembers.length === 1 && ofMembers[0].owner.fqn === 'com.example.util.Helper' && ofMembers[0].member.sort === 'method',
    JSON.stringify(ofMembers.map((entry) => entry.owner.fqn)),
  )
  const fieldMembers = index.members('label')
  check(
    'a field is indexed with its declared type',
    fieldMembers.length === 1 && fieldMembers[0].member.sort === 'field' && fieldMembers[0].member.type === 'String',
    JSON.stringify(fieldMembers.map((entry) => entry.member.name)),
  )

  const classRename = await renameInProject({
    root: symbolsRoot,
    kind: 'class',
    from: 'com.example.util.Helper',
    to: 'Tool',
    dryRun: false,
  })
  const renamedMain = await read(mainFile)
  const renamedUser = await read(userFile)
  /* A class rename moves the file too, so the old path is gone from here on. */
  const renamedUtilFile = 'src/main/java/com/example/util/Tool.java'
  const renamedUtil = await read(renamedUtilFile)
  check(
    'a class rename follows the import that binds the name',
    renamedMain.includes('import com.example.util.Tool;') && renamedMain.includes('Tool.of("main")'),
    renamedMain,
  )
  check('a class rename rewrites its own declaration', renamedUtil.includes('public class Tool {'), renamedUtil)
  check(
    'a same-named class in another package is left alone',
    renamedUser.includes('Helper.render()') &&
      classRename.warnings.some((text) => text.includes('left alone') && text.includes('User.java')),
    `${renamedUser}\n${classRename.warnings.join(' | ')}`,
  )

  const methodRename = await renameInProject({
    root: symbolsRoot,
    kind: 'method',
    from: 'Tool.of',
    to: 'create',
    dryRun: false,
  })
  const methodText = await read(renamedUtilFile)
  const methodCall = await read(mainFile)
  check('a member rename rewrites the declaration', methodText.includes('public static Tool create(String label)'), methodText)
  check('a member rename rewrites the qualified call', methodCall.includes('Tool.create("main")'), methodCall)
  check('the rename reports the patches it wrote', methodRename.patches.length >= 2, String(methodRename.patches.length))

  await renameInProject({ root: symbolsRoot, kind: 'field', from: 'Tool.label', to: 'title', dryRun: false })
  const fieldText = await read(renamedUtilFile)
  check(
    'a field rename rewrites the declaration and `this.` accesses',
    fieldText.includes('private final String title;') && fieldText.includes('this.title = label') && fieldText.includes('return this.title;'),
    fieldText,
  )
  check(
    'a constructor parameter that shares the old name keeps its name',
    fieldText.includes('public Tool(String label)') && fieldText.includes('this.title = label'),
    fieldText,
  )

  const unscoped = await renameInProject({ root: symbolsRoot, kind: 'class', from: 'Nobody', to: 'Someone', dryRun: true })
  check(
    'renaming a name no file declares warns instead of rewriting text blindly',
    unscoped.warnings.some((text) => text.includes('nothing could be scoped')),
    unscoped.warnings.join(' | '),
  )

  /* Two files, one registry constant per file: the item is built from the block. */
  await write(
    'src/main/java/com/example/reg/ModBlocks.java',
    [
      'package com.example.reg;',
      '',
      'import net.neoforged.neoforge.registries.DeferredRegister;',
      'import net.minecraft.world.level.block.Block;',
      '',
      'public class ModBlocks {',
      '  public static final DeferredRegister<Block> BLOCKS = DeferredRegister.create(Block.class, "demomod");',
      '  public static final Object RUBY_BLOCK = BLOCKS.register("ruby_block", () -> null);',
      '}',
      '',
    ].join('\n'),
  )
  await write(
    'src/main/java/com/example/reg/ModItems.java',
    [
      'package com.example.reg;',
      '',
      'import net.neoforged.neoforge.registries.DeferredRegister;',
      'import net.minecraft.world.item.Item;',
      '',
      'public class ModItems {',
      '  public static final DeferredRegister<Item> ITEMS = DeferredRegister.create(Item.class, "demomod");',
      '  public static final Object RUBY_BLOCK_ITEM = ITEMS.register("ruby_block_item", () -> make(ModBlocks.RUBY_BLOCK));',
      '',
      '  private static Item make(Object block) {',
      '    return null;',
      '  }',
      '}',
      '',
    ].join('\n'),
  )
  const registryReport = await runRegistryGraph(parseForwardArgs({ mode: 'registry-graph', root: symbolsRoot }, { cwd: symbolsRoot, enabled: true }))
  const registrations = registryReport.data.tables[0].rows
  const edges = registryReport.data.tables[1].rows
  check('both files contribute a registration', registryReport.data.registrations === 2, JSON.stringify(registrations))
  check(
    'kinds come from the registry constant, not the file name',
    registrations.some((row) => row[0] === 'demomod:ruby_block' && row[1] === 'block') &&
      registrations.some((row) => row[0] === 'demomod:ruby_block_item' && row[1] === 'item'),
    JSON.stringify(registrations),
  )
  check(
    'a registration made through a constant from another file keeps its kind',
    !registryReport.findings.some((entry) => entry.code === 'REGISTRY_ISOLATED' && entry.message.includes('ruby_block_item')),
    JSON.stringify(registryReport.findings.map((entry) => entry.code)),
  )
  check(
    'the item is drawn as depending on the block across files',
    edges.some((row) => row[0] === 'demomod:ruby_block_item' && row[1] === 'demomod:ruby_block'),
    JSON.stringify(edges),
  )
  check('the graph reports its edge count', registryReport.data.edges === 1, String(registryReport.data.edges))


  process.stdout.write('\n[4] 26.1 targets, an unobfuscated era, and a build that can answer\n')

  const neoforge26 = resolveAuthorTarget('neoforge', '26.1')
  const fabric26 = resolveAuthorTarget('fabric', '26.1')
  check('neoforge 26.1 is a target', neoforge26 !== undefined)
  check('fabric 26.1 is a target', fabric26 !== undefined)
  check('a 26.1 target is marked unobfuscated', neoforge26?.obfuscated === false && fabric26?.obfuscated === false)
  check('a 26.1 target asks for Java 25', neoforge26?.javaVersion === 25 && fabric26?.javaVersion === 25)
  check('the forward 26.1 profiles ask for Java 25', profileFor('neoforge 26.1').javaVersion === 25 && profileFor('fabric 26.1').javaVersion === 25)
  check(
    'neoforge 26.1 pins ModDevGradle 2.0.148 and Gradle 9.4.0',
    neoforge26?.gradlePluginId === 'net.neoforged.moddev' && neoforge26?.gradlePluginVersion === '2.0.148' && neoforge26?.gradleWrapperVersion === '9.4.0',
  )
  check(
    'fabric 26.1 pins the unobfuscated toolchain',
    fabric26?.gradlePluginId === 'net.fabricmc.fabric-loom' &&
      fabric26?.gradlePluginVersion === '1.15-SNAPSHOT' &&
      fabric26?.loaderVersion === '0.18.4' &&
      fabric26?.fabricApiVersion === '0.144.1+26.1' &&
      fabric26?.gradleWrapperVersion === '9.4.0',
  )
  check(
    'a pre-26 target is still obfuscated',
    resolveAuthorTarget('neoforge', '1.20.4')?.obfuscated === true && resolveAuthorTarget('neoforge', '1.21.1')?.obfuscated === true,
  )
  check(
    'the singular-folder rule reads 26.1 as an era, not a minor version',
    usesSingularDataFolders(neoforge26) && !usesSingularDataFolders(resolveAuthorTarget('neoforge', '1.20.4')) && usesSingularDataFolders(resolveAuthorTarget('neoforge', '1.21.1')),
  )
  check('forward knows both 26.1 targets', FORWARD_TARGETS.includes('neoforge 26.1') && FORWARD_TARGETS.includes('fabric 26.1'))
  check('the forward profile marks 26.1 unobfuscated', profileFor('neoforge 26.1').obfuscated === false && profileFor('fabric 26.1').obfuscated === false)
  check('a 26.1 forward run parses with the same target vocabulary', parseForwardArgs({ mode: 'release-check', target: 'neoforge 26.1', root: here }, { cwd: here, enabled: true, engineering: true }).target === 'neoforge 26.1')
  check('verifyBuild is off unless asked for', parseForwardArgs({ mode: 'release-check', root: here }, { cwd: here, enabled: true, engineering: true }).verifyBuild === false)
  check('verifyBuild is a documented parameter of both tools', 'verifyBuild' in forwardParameters.properties && 'verifyBuild' in authorParameters.properties)

  const calWork = await mkdtemp(path.join(tmpdir(), 'v300-calibrate-'))
  try {
    const scaffoldOptions = (target, modId) => ({
      target,
      modId,
      modName: 'Calibrate',
      packageName: `com.example.${modId}`,
      className: 'CalibrateMod',
      version: '0.1.0',
      group: 'com.example',
      license: 'MIT',
      style: defaultStyle(),
      includeDocs: true,
      outputDir: path.join(calWork, modId),
    })
    const fabricScaffold = await scaffoldProject(scaffoldOptions(fabric26, 'fabric26'))
    const fBuild = await readFile(path.join(calWork, 'fabric26', 'build.gradle'), 'utf8')
    const fProps = await readFile(path.join(calWork, 'fabric26', 'gradle.properties'), 'utf8')
    const fMeta = await readFile(path.join(calWork, 'fabric26', 'src/main/resources/fabric.mod.json'), 'utf8')
    const fWrapper = await readFile(path.join(calWork, 'fabric26', 'gradle/wrapper/gradle-wrapper.properties'), 'utf8')
    check(
      'the fabric 26.1 build uses the non-remapping Loom plugin id',
      fBuild.includes("id 'net.fabricmc.fabric-loom' version '1.15-SNAPSHOT'") && !fBuild.includes('fabric-loom-remap'),
    )
    check(
      'the fabric 26.1 build has no mappings, modImplementation or remapJar',
      !/loom\.officialMojangMappings|net\.fabricmc:yarn|modImplementation|remapJar/.test(fBuild),
      fBuild,
    )
    check(
      'the fabric 26.1 build uses standard implementation and the jar task with Java 25',
      fBuild.includes('implementation "net.fabricmc:fabric-loader:${loader_version}"') &&
        fBuild.includes('implementation "net.fabricmc.fabric-api:fabric-api:${fabric_api_version}"') &&
        /tasks\.jar\s*\{/.test(fBuild) &&
        fBuild.includes('JavaLanguageVersion.of(25)'),
    )
    check(
      'the fabric 26.1 gradle.properties carry the calibrated versions and no yarn mappings',
      fProps.includes('loader_version=0.18.4') &&
        fProps.includes('fabric_api_version=0.144.1+26.1') &&
        fProps.includes('java_version=25') &&
        !fProps.includes('yarn_mappings'),
      fProps,
    )
    check(
      'the fabric 26.1 metadata asks for the calibrated loader and Java',
      fMeta.includes('"fabricloader": ">=0.18.4"') && fMeta.includes('"java": ">=25"') && fMeta.includes('"minecraft": "~26.1"'),
      fMeta,
    )
    check(
      'the fabric 26.1 scaffold writes the Gradle 9.4.0 wrapper properties',
      fabricScaffold.files.some((file) => file.path === 'gradle/wrapper/gradle-wrapper.properties') && fWrapper.includes('gradle-9.4.0-bin.zip'),
      fWrapper,
    )
    const neoScaffold = await scaffoldProject(scaffoldOptions(neoforge26, 'neoforge26'))
    const nBuild = await readFile(path.join(calWork, 'neoforge26', 'build.gradle'), 'utf8')
    const nMeta = await readFile(path.join(calWork, 'neoforge26', 'src/main/resources/META-INF/neoforge.mods.toml'), 'utf8')
    check(
      'the neoforge 26.1 build pins ModDevGradle 2.0.148, Java 25 and the standard jar task',
      nBuild.includes("id 'net.neoforged.moddev' version '2.0.148'") &&
        nBuild.includes('JavaLanguageVersion.of(25)') &&
        /tasks\.jar\s*\{/.test(nBuild) &&
        !/modImplementation|remapJar|loom\.officialMojangMappings/.test(nBuild),
      nBuild,
    )
    check(
      'the neoforge 26.1 scaffold writes the Gradle 9.4.0 wrapper properties',
      neoScaffold.files.some((file) => file.path === 'gradle/wrapper/gradle-wrapper.properties') &&
        (await readFile(path.join(calWork, 'neoforge26', 'gradle/wrapper/gradle-wrapper.properties'), 'utf8')).includes('gradle-9.4.0-bin.zip'),
    )
    check('the neoforge 26.1 metadata targets the 26.1 loader range', nMeta.includes('[26.1,)'), nMeta)
    const legacyFabric = resolveAuthorTarget('fabric', '1.21.1')
    await scaffoldProject(scaffoldOptions(legacyFabric, 'fabric1211'))
    const lBuild = await readFile(path.join(calWork, 'fabric1211', 'build.gradle'), 'utf8')
    const lProps = await readFile(path.join(calWork, 'fabric1211', 'gradle.properties'), 'utf8')
    check(
      'the pre-26.1 fabric scaffold still uses yarn mappings and modImplementation',
      lBuild.includes("id 'fabric-loom' version '1.9.2'") &&
        lBuild.includes('mappings "net.fabricmc:yarn:') &&
        lBuild.includes('modImplementation "net.fabricmc:fabric-loader:') &&
        lProps.includes('fabric_api_version=0.110.0+1.21.1') &&
        lProps.includes('yarn_mappings=1.21.1+build.1'),
      `${lBuild}\n${lProps}`,
    )
    let legacyWrapperExists = true
    try {
      await readFile(path.join(calWork, 'fabric1211', 'gradle/wrapper/gradle-wrapper.properties'), 'utf8')
    } catch {
      legacyWrapperExists = false
    }
    check('pre-26.1 scaffolds do not write a Gradle wrapper properties file', !legacyWrapperExists)

    const matrixRoot = path.join(calWork, 'matrix')
    await mkdir(matrixRoot, { recursive: true })
    const matrixReport = await runForward(
      parseForwardArgs(
        { mode: 'build-matrix', root: matrixRoot, targets: ['neoforge 26.1', 'fabric 26.1'], dryRun: false, overwrite: true },
        { cwd: calWork, enabled: true, engineering: true },
      ),
      { cwd: calWork },
    )
    const neoPlatform = await readFile(path.join(matrixRoot, 'platforms', '26.1-neoforge', 'build.gradle.kts'), 'utf8')
    const fabricPlatform = await readFile(path.join(matrixRoot, 'platforms', '26.1-fabric', 'build.gradle.kts'), 'utf8')
    const matrixCommon = await readFile(path.join(matrixRoot, 'common', 'build.gradle.kts'), 'utf8')
    check('the 26.1 build matrix generates', matrixReport.ok === true, JSON.stringify(matrixReport.findings.map((finding) => finding.code)))
    check(
      'the 26.1 build matrix has no unpinned NeoForge loader warning',
      !matrixReport.findings.some((finding) => finding.code === 'MATRIX_UNPINNED_LOADER'),
      JSON.stringify(matrixReport.findings.map((finding) => finding.code)),
    )
    check(
      'the neoforge 26.1 platform script pins ModDevGradle 2.0.148, loader 26.1.0 and Java 25',
      neoPlatform.includes('id("net.neoforged.moddev") version "2.0.148"') &&
        neoPlatform.includes('26.1.0') &&
        neoPlatform.includes('JavaLanguageVersion.of(25)'),
      neoPlatform,
    )
    check(
      'the fabric 26.1 platform script is unobfuscated: Loom 1.15-SNAPSHOT, loader 0.18.4, API 0.144.1+26.1, standard implementation',
      fabricPlatform.includes('id("net.fabricmc.fabric-loom") version "1.15-SNAPSHOT"') &&
        fabricPlatform.includes('implementation("net.fabricmc:fabric-loader:${loaderVersion}")') &&
        fabricPlatform.includes('implementation("net.fabricmc.fabric-api:fabric-api:${fabricApiVersion}")') &&
        fabricPlatform.includes('0.18.4') &&
        fabricPlatform.includes('0.144.1+26.1') &&
        !/modImplementation|remapJar|net\.fabricmc:yarn|loom\.officialMojangMappings/.test(fabricPlatform),
      fabricPlatform,
    )
    check('the 26.1 matrix common module targets Java 25', matrixCommon.includes('JavaLanguageVersion.of(25)'), matrixCommon)
    const matrixWrapper = await readFile(path.join(matrixRoot, 'gradle', 'wrapper', 'gradle-wrapper.properties'), 'utf8')
    check('the 26.1 build matrix writes the Gradle 9.4.0 wrapper properties', matrixWrapper.includes('gradle-9.4.0-bin.zip'), matrixWrapper)
  } finally {
    await rm(calWork, { recursive: true, force: true })
  }

  const nativeWork = await mkdtemp(path.join(tmpdir(), 'v300-native-'))
  try {
    const sourceRoot = path.join(nativeWork, 'src')
    const classRoot = path.join(nativeWork, 'classes')
    await mkdir(path.join(sourceRoot, 'net/minecraft/items'), { recursive: true })
    await mkdir(path.join(sourceRoot, 'com/example'), { recursive: true })
    await mkdir(classRoot, { recursive: true })
    const javaFiles = []
    for (const name of ['Items', 'Blocks', 'Tags']) {
      const file = path.join(sourceRoot, `net/minecraft/items/${name}.java`)
      await writeFile(file, `package net.minecraft.items;\npublic class ${name} { public static void register() {} }\n`)
      javaFiles.push(file)
    }
    const modFile = path.join(sourceRoot, 'com/example/Mod.java')
    await writeFile(modFile, 'package com.example;\npublic class Mod { public static void main(String[] a) {} }\n')
    javaFiles.push(modFile)
    const compiled = spawnSync('javac', ['-d', classRoot, ...javaFiles], { encoding: 'utf8' })
    check('the native fixture compiles', compiled.status === 0, compiled.stderr?.slice(0, 200))
    const collected = []
    const walk = async (dir, base = '') => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const rel = base === '' ? entry.name : `${base}/${entry.name}`
        if (entry.isDirectory()) await walk(path.join(dir, entry.name), rel)
        else collected.push([rel, path.join(dir, entry.name)])
      }
    }
    await walk(classRoot)
    const jarPath = path.join(nativeWork, 'native.jar')
    const entries = []
    for (const [name, file] of collected) entries.push({ name, data: await readFile(file) })
    await writeZip(jarPath, entries)

    const archive = await openJar(jarPath)
    const summary = await summarizeJar(archive, jarPath, (await readFile(jarPath)).length, 'x'.repeat(64))
    const loader = await detectLoader(archive)
    const preflightReport = await scanPreflight({ summary, loader, archive })
    await archive.close()
    const codes = preflightReport.risks.map((risk) => risk.code)
    check('preflight recognises an unobfuscated era', preflightReport.obfuscation?.native === true, JSON.stringify(preflightReport.obfuscation))
    check('preflight says so by name', codes.includes('NATIVE_UNOBFUSCATED'), JSON.stringify(codes))
    check('preflight no longer asks for a mapping table', !codes.includes('MAPPINGS_MISSING') && codes.filter((code) => code.includes('MAPPING')).length === 0, JSON.stringify(codes))

    const scan = await scanJar(jarPath)
    const pipelineReport = runObfuscationPipeline(scan, parseAuditArgs({ mode: 'obfuscation-pipeline', target: jarPath, iOwnTheRights: true }, { cwd: nativeWork, enabled: true }))
    await closeScan(scan)
    check(
      'the pipeline reports the era instead of an empty result',
      pipelineReport.findings.some((finding) => finding.code === 'PIPELINE_NATIVE_UNOBFUSCATED'),
      JSON.stringify(pipelineReport.findings.map((f) => f.code)),
    )
    check('the pipeline flags the era in its data', pipelineReport.data.nativeEra === true && Array.isArray(pipelineReport.data.nativeEvidence))

    const cleanRoot = path.join(nativeWork, 'clean')
    await mkdir(cleanRoot)
    await writeFile(path.join(cleanRoot, 'Ok.java'), 'public class Ok { void run() { int a = 1; } }\n')
    const clean = await verifySources({ root: cleanRoot, javaVersion: 21 })
    check('a clean source compiles clean', clean.status === 'clean' && clean.checked === 1, JSON.stringify(clean))
    const brokenRoot = path.join(nativeWork, 'broken')
    await mkdir(brokenRoot)
    await writeFile(path.join(brokenRoot, 'Bad.java'), 'public class Bad { void run() { int a = 1 } }\n')
    const broken = await verifySources({ root: brokenRoot, javaVersion: 21 })
    const brokenFinding = broken.findings.find((finding) => finding.code === 'BUILD_COMPILE_ERROR')
    check('a syntax error comes back as BUILD_COMPILE_ERROR', broken.status === 'syntax-errors' && brokenFinding !== undefined, JSON.stringify(broken.findings))
    check('the finding names the file and the line', brokenFinding?.file === 'Bad.java' && brokenFinding?.line === 1, JSON.stringify(brokenFinding))
    check('the build note counts files and syntax errors', broken.notes.some((note) => note.includes('1 syntax error(s)')), JSON.stringify(broken.notes))
    const missing = await verifySources({ root: path.join(nativeWork, 'nope') })
    check('a missing root is skipped, not failed', missing.status === 'skipped' && missing.findings.some((finding) => finding.code === 'BUILD_CHECK_SKIPPED'))
    await writeFile(path.join(cleanRoot, 'gradlew.bat'), '')
    check('the Gradle wrapper is detected without being run', detectGradleWrapper(cleanRoot) !== undefined)
  } finally {
    await rm(nativeWork, { recursive: true, force: true })
  }

  process.stdout.write(`\nfeatures-v300: ${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exitCode = 1
}

await main()
