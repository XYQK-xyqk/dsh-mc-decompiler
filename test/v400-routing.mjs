#!/usr/bin/env node
/**
 * v4.0.0 — the unified tool-entry routing middleware.
 *
 * Covers the two kinds of automatic route (same-kind convergence redirects /
 * aliases, and cross-layer kind counterparts), the provenance written to
 * `meta.redirectedFrom`, the per-tool output schemas accepting `meta`, the
 * consent rules (never fabricated), the disabled-module error, and pass-through
 * for calls that already match their declared input kind.
 *
 * Self-authored fixture jar (test/fixtures/demo-fabric.jar) + temp source trees;
 * no network.
 */

import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply, makeTool } from '../lib/index.js'
import { makeAuthoringTool } from '../lib/author/index.js'
import { makeToolkitTool } from '../lib/toolkit/index.js'
import { makeAuditTool } from '../lib/audit/index.js'
import { makeForwardTool } from '../lib/forward/index.js'
import { makeBridgeTool } from '../lib/bridge/index.js'
import { makeWorkspaceTool } from '../lib/workspace/index.js'
import { normalizeConfig } from '../lib/config.js'
import { annotateRoutedResult, createRoutedTools } from '../lib/registry/middleware.js'
import { decideRouting, detectTargetKind } from '../lib/registry/routing.js'
import { CONVERGENCE_REDIRECTS, KIND_COUNTERPARTS, ROUTING_META_SCHEMA } from '../lib/registry/routes.js'
import { MODE_BY_REF } from '../lib/registry/modes.js'
import { moduleReportSchema } from '../lib/common/module.js'
import { toolkitReportSchema } from '../lib/toolkit/render.js'
import { reportSchema } from '../lib/tool/render.js'
import { authorReportSchema } from '../lib/author/render.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const fixtureJar = path.join(here, 'fixtures', 'demo-fabric.jar')

let passed = 0
let failed = 0

function check(name, condition, detail) {
  if (condition) {
    passed++
    console.log(`  ok   ${name}`)
  } else {
    failed++
    console.error(`  FAIL ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

async function expectCode(promise, code) {
  try {
    await promise
    return { threw: false, code: undefined, error: undefined }
  } catch (error) {
    return { threw: true, code: error?.code, error }
  }
}

const tmp = await mkdtemp(path.join(tmpdir(), 'v400-routing-'))
const oldTree = path.join(tmp, 'old-src')
const newTree = path.join(tmp, 'new-src')
const apiPackage = path.join('src', 'main', 'java', 'com', 'example', 'demo')
await mkdir(path.join(oldTree, apiPackage), { recursive: true })
await mkdir(path.join(newTree, apiPackage), { recursive: true })
await mkdir(path.join(newTree, 'src', 'main', 'java', 'com', 'example', 'demo', 'util'), { recursive: true })
await writeFile(
  path.join(oldTree, apiPackage, 'Api.java'),
  ['package com.example.demo;', '', 'public class Api {', '    public void alpha() {', '    }', '', '    public void beta() {', '    }', '}', ''].join('\n'),
)
await writeFile(
  path.join(newTree, apiPackage, 'Api.java'),
  ['package com.example.demo;', '', 'public class Api {', '    public void alpha() {', '    }', '}', ''].join('\n'),
)
await writeFile(
  path.join(newTree, apiPackage, 'util', 'Helper.java'),
  ['package com.example.demo.util;', '', 'public class Helper {', '    public static void help() {', '    }', '}', ''].join('\n'),
)

const config = normalizeConfig({})
const definitions = [
  makeTool(config, pluginRoot),
  makeAuthoringTool(config),
  makeToolkitTool(config),
  makeAuditTool(config),
  makeForwardTool(config),
  makeBridgeTool(config),
  makeWorkspaceTool(config, tmp),
]
const routed = createRoutedTools(definitions)
const byName = Object.fromEntries(routed.map((definition) => [definition.name, definition]))
const exec = { cwd: tmp }

try {
  /* [1] classification ---------------------------------------------------- */
  console.log('[1] target classification')
  check('directory -> workspace', detectTargetKind(newTree) === 'workspace')
  check('jar -> jar', detectTargetKind(fixtureJar) === 'jar')
  check('missing path -> null', detectTargetKind(path.join(tmp, 'missing.jar')) === null)
  check('ordinary file -> null', detectTargetKind(path.join(newTree, apiPackage, 'Api.java')) === null)

  /* [2] pass-through ------------------------------------------------------ */
  console.log('[2] pass-through')
  const inspect = await byName.decompile_mc_mod_jar.execute({ mode: 'inspect', target: fixtureJar, iOwnTheRights: true }, exec)
  check('decompile inspect on a jar runs unchanged', inspect.mode === 'inspect' && inspect.ok === true)
  check('pass-through result carries no meta key', !('meta' in inspect), JSON.stringify(Object.keys(inspect)))
  const auditNative = await byName.mc_mod_audit.execute({ mode: 'native', target: fixtureJar, iOwnTheRights: true }, exec)
  check('audit native on a jar runs unchanged', auditNative.mode === 'native' && auditNative.ok === true && !('meta' in auditNative))
  const passMissing = decideRouting('mc_mod_audit', { mode: 'strings', jarPath: path.join(tmp, 'nope.jar'), iOwnTheRights: true }, { cwd: tmp })
  check('missing target passes to the tool parser', passMissing.kind === 'pass' && passMissing.targetKind === null)
  const passUnknown = decideRouting('mc_mod_audit', { mode: 'bogus-mode', jarPath: newTree }, { cwd: tmp })
  check('unknown mode passes to the tool parser', passUnknown.kind === 'pass')
  const passOtherTool = decideRouting('author_mc_mod_code', { mode: 'check', root: fixtureJar }, { cwd: tmp })
  check('author modes are never kind-routed', passOtherTool.kind === 'pass')

  /* [3] convergence: decompile.risks -> audit.risk-report ---------------- */
  console.log('[3] convergence redirect: decompile_mc_mod_jar/risks')
  const risks = await byName.decompile_mc_mod_jar.execute(
    { mode: 'risks', target: fixtureJar, iOwnTheRights: true, writeReport: false },
    exec,
  )
  const risksMeta = risks?.meta?.redirectedFrom
  check('risks runs as mc_mod_audit/risk-report', risks.mode === 'risk-report' && risks.ok === true, JSON.stringify(risks?.summary ?? risks?.error))
  check(
    'meta.redirectedFrom records the origin and destination',
    risksMeta?.from === 'decompile_mc_mod_jar/risks' && risksMeta?.to === 'mc_mod_audit/risk-report' && risksMeta?.reason === 'convergence-redirect',
    JSON.stringify(risksMeta),
  )
  check('meta records cluster, kinds and declared input kind', risksMeta?.cluster === 'jar-risk' && risksMeta?.targetKind === 'jar' && risksMeta?.declaredInputKind === 'jar')
  check('no argument was renamed for risks', Array.isArray(risksMeta?.parameterAlignment) && risksMeta.parameterAlignment.length === 0)
  check('a routing note is appended to notes', Array.isArray(risks.notes) && risks.notes.some((line) => line.startsWith('[routing] decompile_mc_mod_jar/risks was routed to mc_mod_audit/risk-report')))

  /* [4] convergence with argument re-spelling: decompile.strings ------- */
  console.log('[4] convergence redirect: decompile_mc_mod_jar/strings with parameter alignment')
  const strings = await byName.decompile_mc_mod_jar.execute(
    { mode: 'strings', target: fixtureJar, iOwnTheRights: true, minLength: 3 },
    exec,
  )
  const stringsMeta = strings?.meta?.redirectedFrom
  check('strings runs as mc_mod_audit/strings', strings.mode === 'strings' && strings.ok === true)
  check('minLength is re-spelled as minStringLength', stringsMeta?.parameterAlignment?.some((pair) => pair.from === 'minLength' && pair.to === 'minStringLength'), JSON.stringify(stringsMeta?.parameterAlignment))
  check('minLength is recorded as dropped from the routed call', Array.isArray(stringsMeta?.droppedArgs) && stringsMeta.droppedArgs.includes('minLength'), JSON.stringify(stringsMeta?.droppedArgs))

  /* [5] convergence: bridge.version-diff -> forward.api-compat ---------- */
  console.log('[5] convergence redirect: mc_mod_bridge/version-diff -> mc_mod_forward/api-compat')
  const compat = await byName.mc_mod_bridge.execute(
    { mode: 'version-diff', root: newTree, sourceDir: oldTree, libraryDir: newTree },
    exec,
  )
  const compatMeta = compat?.meta?.redirectedFrom
  check('version-diff runs as forward api-compat', compat.mode === 'api-compat' && typeof compat.ok === 'boolean', JSON.stringify(compat?.summary ?? compat?.error))
  check(
    'sourceDir becomes compareWith and libraryDir becomes root',
    compatMeta?.from === 'mc_mod_bridge/version-diff' &&
      compatMeta?.to === 'mc_mod_forward/api-compat' &&
      compatMeta?.reason === 'convergence-redirect' &&
      compatMeta?.cluster === 'api-surface' &&
      compatMeta?.parameterAlignment?.some((pair) => pair.from === 'sourceDir' && pair.to === 'compareWith') &&
      compatMeta?.parameterAlignment?.some((pair) => pair.from === 'libraryDir' && pair.to === 'root'),
    JSON.stringify(compatMeta),
  )
  check('aligned-away arguments are listed as dropped', ['sourceDir', 'libraryDir'].every((key) => compatMeta?.droppedArgs?.includes(key)), JSON.stringify(compatMeta?.droppedArgs))
  check('the comparison actually saw the removed method', JSON.stringify(compat).includes('beta'), 'api-compat report does not mention beta')

  /* [6] convergence alias: toolkit.changelog -> decompile.diff ---------- */
  console.log('[6] toolkit.changelog routes to decompile.diff when the caller carries iOwnTheRights')
  const sourcedChangelog = await byName.mc_mod_toolkit.execute(
    { mode: 'changelog', root: tmp, left: oldTree, right: newTree, iUnderstandOriginality: true, iOwnTheRights: true },
    exec,
  )
  const changelogMeta = sourcedChangelog?.meta?.redirectedFrom
  check(
    'toolkit changelog with iOwnTheRights runs as decompile diff',
    sourcedChangelog.mode === 'diff' && sourcedChangelog.ok === true,
    JSON.stringify(sourcedChangelog?.summary ?? sourcedChangelog?.error ?? Object.keys(sourcedChangelog ?? {})),
  )
  check(
    'alias provenance names the source-diff cluster and convergence-alias',
    changelogMeta?.from === 'mc_mod_toolkit/changelog' &&
      changelogMeta?.to === 'decompile_mc_mod_jar/diff' &&
      changelogMeta?.reason === 'convergence-alias' &&
      changelogMeta?.cluster === 'source-diff' &&
      changelogMeta?.targetKind === 'workspace' &&
      changelogMeta?.declaredInputKind === 'workspace',
    JSON.stringify(changelogMeta),
  )
  check(
    'left becomes target and right becomes compareTarget',
    changelogMeta?.parameterAlignment?.some((pair) => pair.from === 'left' && pair.to === 'target') &&
      changelogMeta?.parameterAlignment?.some((pair) => pair.from === 'right' && pair.to === 'compareTarget'),
    JSON.stringify(changelogMeta?.parameterAlignment),
  )
  check(
    'toolkit-only arguments are listed as dropped',
    ['root', 'left', 'right'].every((key) => changelogMeta?.droppedArgs?.includes(key)),
    JSON.stringify(changelogMeta?.droppedArgs),
  )
  check(
    'the routed diff saw the changed and added files',
    sourcedChangelog.diff !== undefined && sourcedChangelog.diff.filesCompared >= 1 && sourcedChangelog.diff.changed >= 1 && sourcedChangelog.diff.added >= 1,
    JSON.stringify(sourcedChangelog.diff === undefined ? null : { filesCompared: sourcedChangelog.diff.filesCompared, added: sourcedChangelog.diff.added, changed: sourcedChangelog.diff.changed }),
  )
  check(
    'the routed diff wrote its HTML report',
    typeof sourcedChangelog.diff?.htmlPath === 'string' && existsSync(sourcedChangelog.diff.htmlPath),
    String(sourcedChangelog.diff?.htmlPath),
  )
  check(
    'a directory target carries no jar / loader / metadata summary',
    sourcedChangelog.jar === undefined && sourcedChangelog.loader === undefined && sourcedChangelog.metadata === undefined,
    JSON.stringify({ jar: sourcedChangelog.jar !== undefined, loader: sourcedChangelog.loader !== undefined }),
  )
  check(
    'the routing note is appended to the diff envelope',
    Array.isArray(sourcedChangelog.notes) && sourcedChangelog.notes.some((note) => typeof note === 'string' && note.startsWith('[routing] mc_mod_toolkit/changelog was routed to decompile_mc_mod_jar/diff')),
    JSON.stringify(sourcedChangelog.notes),
  )
  const legacyChangelog = await byName.mc_mod_toolkit.execute(
    { mode: 'changelog', root: tmp, left: oldTree, right: newTree, iUnderstandOriginality: true },
    exec,
  )
  check('toolkit changelog without iOwnTheRights stays on the legacy path', legacyChangelog.mode === 'changelog' && legacyChangelog.ok === true && !('meta' in legacyChangelog), JSON.stringify(Object.keys(legacyChangelog ?? {})))

  /* [6b] direct decompile diff on two source directories ---------------- */
  console.log('[6b] decompile_mc_mod_jar diff accepts two source directories as target')
  const directDiff = await byName.decompile_mc_mod_jar.execute(
    { mode: 'diff', target: oldTree, compareTarget: newTree, iOwnTheRights: true },
    exec,
  )
  check(
    'diff runs without a jar target and reports ok',
    directDiff.ok === true && directDiff.mode === 'diff' && directDiff.tool === 'decompile_mc_mod_jar',
    JSON.stringify(directDiff?.summary ?? directDiff?.error ?? Object.keys(directDiff ?? {})),
  )
  check('directory-target diff has no jar summary', directDiff.jar === undefined && directDiff.loader === undefined && directDiff.metadata === undefined, JSON.stringify(Object.keys(directDiff ?? {})))
  check(
    'directory-target diff compares both trees and records the added and changed files',
    directDiff.diff !== undefined && directDiff.diff.filesCompared >= 2 && directDiff.diff.changed >= 1 && directDiff.diff.added >= 1,
    JSON.stringify(directDiff.diff === undefined ? null : { filesCompared: directDiff.diff.filesCompared, added: directDiff.diff.added, changed: directDiff.diff.changed }),
  )
  check('directory-target diff writes the HTML report', typeof directDiff.diff?.htmlPath === 'string' && existsSync(directDiff.diff.htmlPath), String(directDiff.diff?.htmlPath))
  check('directory-target diff carries the ownership compliance block', directDiff.compliance?.policy === 'own-work-only' && directDiff.compliance?.confirmed === true, JSON.stringify(directDiff.compliance))
  const diffNoConsent = await expectCode(byName.decompile_mc_mod_jar.execute({ mode: 'diff', target: oldTree, compareTarget: newTree }, exec))
  check('directory-target diff without iOwnTheRights is refused', diffNoConsent.threw && diffNoConsent.code === 'E_OWNERSHIP_NOT_CONFIRMED', `${diffNoConsent.code}: ${diffNoConsent.error?.message}`)

  /* [7] kind counterpart: toolkit.arch on a jar -------------------------- */
  console.log('[7] kind mismatch: mc_mod_toolkit/arch handed a jar')
  const archNeedsConsent = await expectCode(
    byName.mc_mod_toolkit.execute({ mode: 'arch', root: fixtureJar, iUnderstandOriginality: true }, exec),
  )
  check('jar target without iOwnTheRights is refused', archNeedsConsent.threw && archNeedsConsent.code === 'E_TARGET_KIND_MISMATCH', `${archNeedsConsent.code}: ${archNeedsConsent.error?.message}`)
  check(
    'the error names expected kind, actual kind and the counterpart + consent',
    /expects a project \/ source directory/.test(archNeedsConsent.error?.message ?? '') &&
      /mod jar \(\.jar\)/.test(archNeedsConsent.error?.message ?? '') &&
      /mc_mod_audit\/arch-map/.test(archNeedsConsent.error?.hint ?? '') &&
      /iOwnTheRights: true/.test(archNeedsConsent.error?.hint ?? ''),
    `${archNeedsConsent.error?.message} | ${archNeedsConsent.error?.hint}`,
  )
  const archFromToolkit = await byName.mc_mod_toolkit.execute(
    { mode: 'arch', root: fixtureJar, iUnderstandOriginality: true, iOwnTheRights: true },
    exec,
  )
  const archFromToolkitMeta = archFromToolkit?.meta?.redirectedFrom
  check('with consent the call runs as mc_mod_audit/arch-map', archFromToolkit.mode === 'arch-map' && archFromToolkit.ok === true, JSON.stringify(archFromToolkit?.summary ?? archFromToolkit?.error))
  check(
    'meta records input-kind-mismatch, cluster architecture, root -> target',
    archFromToolkitMeta?.from === 'mc_mod_toolkit/arch' &&
      archFromToolkitMeta?.to === 'mc_mod_audit/arch-map' &&
      archFromToolkitMeta?.reason === 'input-kind-mismatch' &&
      archFromToolkitMeta?.cluster === 'architecture' &&
      archFromToolkitMeta?.targetKind === 'jar' &&
      archFromToolkitMeta?.declaredInputKind === 'workspace' &&
      archFromToolkitMeta?.parameterAlignment?.some((pair) => pair.from === 'root' && pair.to === 'target') &&
      archFromToolkitMeta?.droppedArgs?.includes('root'),
    JSON.stringify(archFromToolkitMeta),
  )

  /* [8] kind counterpart: audit.arch-map on a source directory ---------- */
  console.log('[8] kind mismatch: mc_mod_audit/arch-map handed a source directory')
  const archNoOriginality = await expectCode(
    byName.mc_mod_audit.execute({ mode: 'arch-map', jarPath: newTree, iOwnTheRights: true }, exec),
  )
  check('routing into the toolkit does not fabricate iUnderstandOriginality', archNoOriginality.threw && archNoOriginality.code === 'E_TARGET_KIND_MISMATCH', `${archNoOriginality.code}: ${archNoOriginality.error?.message}`)
  check(
    'the hint names the toolkit flag and the counterpart',
    /mc_mod_toolkit\/arch/.test(archNoOriginality.error?.hint ?? '') && /iUnderstandOriginality: true/.test(archNoOriginality.error?.hint ?? ''),
    archNoOriginality.error?.hint,
  )
  const archFromAudit = await byName.mc_mod_audit.execute(
    { mode: 'arch-map', jarPath: 'new-src', iOwnTheRights: true, iUnderstandOriginality: true },
    exec,
  )
  const archFromAuditMeta = archFromAudit?.meta?.redirectedFrom
  check('relative directory path is classified and routed to mc_mod_toolkit/arch', archFromAudit.mode === 'arch' && archFromAudit.ok === true, JSON.stringify(archFromAudit?.summary ?? archFromAudit?.error))
  check(
    'meta records workspace target, jarPath -> root',
    archFromAuditMeta?.from === 'mc_mod_audit/arch-map' &&
      archFromAuditMeta?.to === 'mc_mod_toolkit/arch' &&
      archFromAuditMeta?.reason === 'input-kind-mismatch' &&
      archFromAuditMeta?.targetKind === 'workspace' &&
      archFromAuditMeta?.declaredInputKind === 'jar' &&
      archFromAuditMeta?.parameterAlignment?.some((pair) => pair.from === 'jarPath' && pair.to === 'root') &&
      archFromAuditMeta?.droppedArgs?.includes('jarPath'),
    JSON.stringify(archFromAuditMeta),
  )

  /* [9] kind counterpart: audit.bytecode-diff on source directories ----- */
  /* [9] kind counterpart: mc_mod_bridge/version-diff handed jars -------- */
  console.log('[9] kind mismatch: mc_mod_bridge/version-diff handed jars')
  const secondJar = path.join(here, 'fixtures', 'demo-forge.jar')
  const versionDiffNoConsent = await expectCode(
    byName.mc_mod_bridge.execute({ mode: 'version-diff', sourceDir: fixtureJar, libraryDir: secondJar }, exec),
  )
  check('jar target without iOwnTheRights is refused', versionDiffNoConsent.threw && versionDiffNoConsent.code === 'E_TARGET_KIND_MISMATCH', `${versionDiffNoConsent.code}: ${versionDiffNoConsent.error?.message}`)
  check(
    'the hint names bytecode-diff and consent',
    /mc_mod_audit\/bytecode-diff/.test(versionDiffNoConsent.error?.hint ?? '') && /iOwnTheRights: true/.test(versionDiffNoConsent.error?.hint ?? ''),
    versionDiffNoConsent.error?.hint,
  )
  const bytecodeFromVersionDiff = await byName.mc_mod_bridge.execute(
    { mode: 'version-diff', sourceDir: fixtureJar, libraryDir: secondJar, iOwnTheRights: true },
    exec,
  )
  const bytecodeMeta = bytecodeFromVersionDiff?.meta?.redirectedFrom
  check('with consent the call runs as mc_mod_audit/bytecode-diff', bytecodeFromVersionDiff.mode === 'bytecode-diff', JSON.stringify(bytecodeFromVersionDiff?.summary ?? bytecodeFromVersionDiff?.error))
  check(
    'meta records compiled-diff cluster, jar target and both re-spellings',
    bytecodeMeta?.from === 'mc_mod_bridge/version-diff' &&
      bytecodeMeta?.to === 'mc_mod_audit/bytecode-diff' &&
      bytecodeMeta?.reason === 'input-kind-mismatch' &&
      bytecodeMeta?.cluster === 'compiled-diff' &&
      bytecodeMeta?.targetKind === 'jar' &&
      bytecodeMeta?.declaredInputKind === 'workspace' &&
      bytecodeMeta?.parameterAlignment?.some((pair) => pair.from === 'sourceDir' && pair.to === 'compareJarPath') &&
      bytecodeMeta?.parameterAlignment?.some((pair) => pair.from === 'libraryDir' && pair.to === 'target'),
    JSON.stringify(bytecodeMeta),
  )
  check('sourceDir and libraryDir are dropped from the routed call', ['sourceDir', 'libraryDir'].every((key) => bytecodeMeta?.droppedArgs?.includes(key)), JSON.stringify(bytecodeMeta?.droppedArgs))

  const bytecodeOnDirs = await expectCode(
    byName.mc_mod_audit.execute({ mode: 'bytecode-diff', jarPath: oldTree, compareJarPath: newTree, iOwnTheRights: true }, exec),
  )
  check('audit bytecode-diff handed source directories is refused', bytecodeOnDirs.threw && bytecodeOnDirs.code === 'E_TARGET_KIND_MISMATCH', String(bytecodeOnDirs.code))
  check('the hint says there is no automatic counterpart for that pair', /no automatic counterpart/.test(bytecodeOnDirs.error?.hint ?? ''), bytecodeOnDirs.error?.hint)

  /* [10] mismatch with no counterpart ------------------------------------ */
  console.log('[10] mismatch with no automatic counterpart')
  const noCounterpart = await expectCode(
    byName.mc_mod_audit.execute({ mode: 'reflection', jarPath: newTree, iOwnTheRights: true }, exec),
  )
  check('audit reflection on a source directory is refused', noCounterpart.threw && noCounterpart.code === 'E_TARGET_KIND_MISMATCH')
  check(
    'message names tool/mode, expected and actual kind',
    /mc_mod_audit\/reflection expects a mod jar \(\.jar\)/.test(noCounterpart.error?.message ?? '') && /project \/ source directory/.test(noCounterpart.error?.message ?? ''),
    noCounterpart.error?.message,
  )
  check('hint says no automatic counterpart', /no automatic counterpart/.test(noCounterpart.error?.hint ?? ''), noCounterpart.error?.hint)
  const workspaceDirAsJar = await expectCode(
    byName.mc_mod_bridge.execute({ mode: 'guard', root: fixtureJar }, exec),
  )
  check('bridge guard on a jar is refused', workspaceDirAsJar.threw && workspaceDirAsJar.code === 'E_TARGET_KIND_MISMATCH', String(workspaceDirAsJar.code))

  /* [11] disabled destination module ------------------------------------- */
  console.log('[11] destination module disabled in the profile')
  const decompileOnly = createRoutedTools([definitions[0]])
  const unavailable = await expectCode(
    decompileOnly[0].execute({ mode: 'risks', target: fixtureJar, iOwnTheRights: true }, exec),
  )
  check('risks in a decompile-only profile fails with E_AUDIT_DISABLED', unavailable.threw && unavailable.code === 'E_AUDIT_DISABLED', `${unavailable.code}: ${unavailable.error?.message}`)
  check('the error hint names the enabling flag', /enableAudit/.test(unavailable.error?.hint ?? ''), unavailable.error?.hint)
  const auditOnly = createRoutedTools([definitions[3]])
  const unavailableToolkit = await expectCode(
    auditOnly[0].execute({ mode: 'arch-map', jarPath: newTree, iOwnTheRights: true, iUnderstandOriginality: true }, exec),
  )
  check('arch-map on a dir in an audit-only profile fails with E_TOOLKIT_DISABLED', unavailableToolkit.threw && unavailableToolkit.code === 'E_TOOLKIT_DISABLED', String(unavailableToolkit.code))

  /* [12] apply() registers wrapped tools through the middleware ---------- */
  console.log('[12] apply() integration')
  const registered = []
  const fakeCtx = {
    tools: {
      register(tool) {
        registered.push(tool)
        return () => {}
      },
    },
    effect(fn) {
      return fn()
    },
    get() {
      return undefined
    },
  }
  apply(fakeCtx, {})
  check(
    'all seven tools are registered in the documented order',
    JSON.stringify(registered.map((tool) => tool.name)) ===
      JSON.stringify(['decompile_mc_mod_jar', 'author_mc_mod_code', 'mc_mod_toolkit', 'mc_mod_audit', 'mc_mod_forward', 'mc_mod_bridge', 'mc_mod_workspace']),
    JSON.stringify(registered.map((tool) => tool.name)),
  )
  const registeredDecompile = registered.find((tool) => tool.name === 'decompile_mc_mod_jar')
  const viaApply = await registeredDecompile.execute({ mode: 'strings', target: fixtureJar, iOwnTheRights: true, minLength: 2 }, exec)
  check('a tool registered through apply() is routed', viaApply.mode === 'strings' && viaApply.meta?.redirectedFrom?.to === 'mc_mod_audit/strings', JSON.stringify(viaApply?.meta?.redirectedFrom))

  const partial = []
  apply(
    {
      tools: {
        register(tool) {
          partial.push(tool)
          return () => {}
        },
      },
      effect(fn) {
        return fn()
      },
      get() {
        return undefined
      },
    },
    { enableAudit: true, enableToolkit: true, enableAuthoring: false, enableForward: false, enableBridge: false, enableWorkspace: false },
  )
  check('disabled modules are not registered', JSON.stringify(partial.map((tool) => tool.name)) === JSON.stringify(['decompile_mc_mod_jar', 'mc_mod_toolkit', 'mc_mod_audit']), JSON.stringify(partial.map((tool) => tool.name)))
  const partialDecompile = partial.find((tool) => tool.name === 'decompile_mc_mod_jar')
  const partialRisks = await partialDecompile.execute({ mode: 'risks', target: fixtureJar, iOwnTheRights: true, writeReport: false }, exec)
  check('apply() with the audit module enabled routes risks', partialRisks.mode === 'risk-report' && partialRisks.meta?.redirectedFrom?.to === 'mc_mod_audit/risk-report', JSON.stringify(partialRisks?.meta?.redirectedFrom ?? partialRisks?.error))

  /* [13] schemas accept meta; annotateRoutedResult is conservative -------- */
  console.log('[13] output schemas and annotation')
  check('moduleReportSchema declares meta', moduleReportSchema(['inspect']).properties.meta?.properties?.redirectedFrom !== undefined)
  check('toolkitReportSchema declares meta', toolkitReportSchema.properties.meta?.properties?.redirectedFrom !== undefined)
  check('decompile reportSchema declares meta', reportSchema.properties.meta?.properties?.redirectedFrom !== undefined)
  check('authorReportSchema declares meta', authorReportSchema.properties.meta?.properties?.redirectedFrom !== undefined)
  // DSH's tool registry validates every schema against a strict subset: `type`
  // must be one string, never an array (nullable values use `oneOf` instead).
  const collectTypeArrays = (node, at, found) => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => collectTypeArrays(item, `${at}[${index}]`, found))
      return found
    }
    if (node === null || typeof node !== 'object') return found
    for (const [key, value] of Object.entries(node)) {
      if (key === 'type' && Array.isArray(value)) found.push(at)
      collectTypeArrays(value, `${at}.${key}`, found)
    }
    return found
  }
  const dshSchemas = [
    ['ROUTING_META_SCHEMA', ROUTING_META_SCHEMA],
    ['moduleReportSchema', moduleReportSchema(['inspect'])],
    ['toolkitReportSchema', toolkitReportSchema],
    ['reportSchema', reportSchema],
    ['authorReportSchema', authorReportSchema],
    ...registered.flatMap((tool) => [
      [`${tool.name}.parameters`, tool.parameters],
      [`${tool.name}.output`, tool.output?.schema],
    ]),
  ]
  const typeArrayOffenders = dshSchemas.flatMap(([label, schema]) => collectTypeArrays(schema, label, []))
  check('no tool or report schema uses a union type array', typeArrayOffenders.length === 0, typeArrayOffenders.join(', '))
  const nullableKinds = ROUTING_META_SCHEMA.properties.redirectedFrom.properties.targetKind
  check(
    'targetKind stays nullable through a single-type oneOf',
    nullableKinds.oneOf?.length === 2 &&
      nullableKinds.oneOf[0]?.type === 'string' &&
      JSON.stringify(nullableKinds.oneOf[0]?.enum) === JSON.stringify(['jar', 'workspace']) &&
      nullableKinds.oneOf[1]?.type === 'null',
    JSON.stringify(nullableKinds),
  )
  const annotated = annotateRoutedResult({ ok: true, notes: ['existing'], meta: { keep: 1 } }, { from: 'a/b', to: 'c/d', reason: 'convergence-redirect', cluster: 'x', targetKind: 'jar', declaredInputKind: 'jar', parameterAlignment: [], droppedArgs: [], note: 'n' })
  check('annotateRoutedResult keeps prior notes and meta keys', annotated.notes.length === 2 && annotated.notes[0] === 'existing' && annotated.meta.keep === 1 && annotated.meta.redirectedFrom.to === 'c/d')
  check('annotateRoutedResult leaves non-objects alone', annotateRoutedResult(null, {}) === null && annotateRoutedResult('text', {}) === 'text')

  /* [14] route table invariants ------------------------------------------ */
  console.log('[14] route table invariants')
  for (const rule of CONVERGENCE_REDIRECTS) {
    const source = MODE_BY_REF.get(rule.from)
    const dest = MODE_BY_REF.get(rule.to)
    check(`${rule.from} -> ${rule.to} resolves and the destination accepts the source kind`, source !== undefined && dest !== undefined && (dest.inputKind === 'both' || dest.inputKind === source.inputKind))
  }
  for (const rule of KIND_COUNTERPARTS) {
    const source = MODE_BY_REF.get(rule.from)
    const dest = MODE_BY_REF.get(rule.to)
    check(`${rule.from} [${rule.when}] -> ${rule.to} resolves with a real kind mismatch`, source !== undefined && dest !== undefined && source.inputKind !== 'both' && source.inputKind !== rule.when && (dest.inputKind === 'both' || dest.inputKind === rule.when))
  }
} finally {
  await rm(tmp, { recursive: true, force: true }).catch(() => {})
}

console.log(`\nv4.0.0 routing: ${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
