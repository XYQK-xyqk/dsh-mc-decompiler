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

  process.stdout.write(`\nfeatures-v300: ${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exitCode = 1
}

await main()