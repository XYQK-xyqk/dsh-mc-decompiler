/**
 * Consistency check for `src/registry/modes.ts` (build first: `npm run build`).
 *
 * Verifies that the registry covers every mode each tool's schema declares, in
 * the same order, and that every overlap reference resolves.
 */
import { MODE_REGISTRY, MODE_BY_REF, OVERLAP_CLUSTERS, MODE_COUNTS, TOTAL_MODE_COUNT } from '../lib/registry/modes.js'
import { TOOL_MODES } from '../lib/tool/schema.js'
import { AUTHOR_MODES } from '../lib/author/schema.js'
import { TOOLKIT_MODES } from '../lib/toolkit/types.js'
import { AUDIT_MODES } from '../lib/audit/types.js'
import { FORWARD_MODES } from '../lib/forward/types.js'
import { BRIDGE_MODES } from '../lib/bridge/types.js'
import { WORKSPACE_MODES } from '../lib/workspace/types.js'

const expected = {
  decompile_mc_mod_jar: [...TOOL_MODES],
  author_mc_mod_code: [...AUTHOR_MODES],
  mc_mod_toolkit: [...TOOLKIT_MODES],
  mc_mod_audit: [...AUDIT_MODES],
  mc_mod_forward: [...FORWARD_MODES],
  mc_mod_bridge: [...BRIDGE_MODES],
  mc_mod_workspace: [...WORKSPACE_MODES],
}

const errors = []
const ok = (condition, message) => {
  if (!condition) errors.push(message)
}

const RELATIONS = new Set(['duplicate', 'subset', 'superset', 'complementary', 'shared-engine', 'distinct-layer'])
const ACTIONS = new Set(['authority', 'keep', 'narrow', 'redirect', 'alias', 'absorb'])

for (const [tool, names] of Object.entries(expected)) {
  const declared = MODE_REGISTRY.filter((entry) => entry.tool === tool).map((entry) => entry.name)
  ok(declared.length === names.length, `${tool}: registry has ${declared.length}, schema declares ${names.length}`)
  const missing = names.filter((name) => !declared.includes(name))
  const extra = declared.filter((name) => !names.includes(name))
  ok(missing.length === 0, `${tool}: missing ${missing.join(', ')}`)
  ok(extra.length === 0, `${tool}: extra ${extra.join(', ')}`)
  ok(JSON.stringify(declared) === JSON.stringify(names), `${tool}: order differs from the schema declaration`)
  ok(MODE_COUNTS[tool] === names.length, `${tool}: MODE_COUNTS says ${MODE_COUNTS[tool]}`)
}
ok(TOTAL_MODE_COUNT === 105, `total is ${TOTAL_MODE_COUNT}, expected 105`)
ok(MODE_BY_REF.size === MODE_REGISTRY.length, 'duplicate tool/name refs')

const clusterIds = new Set()
for (const cluster of OVERLAP_CLUSTERS) {
  ok(!clusterIds.has(cluster.id), `duplicate cluster id ${cluster.id}`)
  clusterIds.add(cluster.id)
  const authorities = cluster.dispositions.filter((entry) => entry.action === 'authority')
  if (cluster.authority === null) {
    ok(authorities.length === 0, `cluster ${cluster.id} has no authority but lists an authority disposition`)
  } else {
    ok(MODE_BY_REF.has(cluster.authority), `cluster ${cluster.id}: unknown authority ${cluster.authority}`)
    ok(authorities.length === 1 && authorities[0].mode === cluster.authority, `cluster ${cluster.id}: authority disposition mismatch`)
  }
  for (const entry of cluster.dispositions) {
    ok(MODE_BY_REF.has(entry.mode), `cluster ${cluster.id}: unknown disposition mode ${entry.mode}`)
    ok(ACTIONS.has(entry.action), `cluster ${cluster.id}: bad action ${entry.action}`)
  }
}

const referencedClusters = new Set()
for (const entry of MODE_REGISTRY) {
  const self = `${entry.tool}/${entry.name}`
  ok(['jar', 'workspace', 'both'].includes(entry.inputKind), `${self}: bad inputKind ${entry.inputKind}`)
  ok(['bytecode', 'ast-source', 'hybrid'].includes(entry.analysisLayer), `${self}: bad analysisLayer ${entry.analysisLayer}`)
  for (const overlap of entry.overlaps) {
    ok(clusterIds.has(overlap.cluster), `${self}: unknown cluster ${overlap.cluster}`)
    referencedClusters.add(overlap.cluster)
    ok(RELATIONS.has(overlap.relation), `${self}: bad relation ${overlap.relation}`)
    for (const other of overlap.with) {
      ok(MODE_BY_REF.has(other), `${self}: unknown overlap target ${other}`)
      ok(other !== self, `${self}: overlaps itself`)
      // Overlap lists are intentionally one-sided where useful: an orchestrator
      // (workspace/pipeline) names its stages without every stage naming it back.
    }
  }
}
for (const id of clusterIds) ok(referencedClusters.has(id), `cluster ${id} is never referenced by a mode`)

/* -------------------------------------------------------------------------- */
/* v4.0.0 routing tables                                                      */
/* -------------------------------------------------------------------------- */

const clusterById = new Map(OVERLAP_CLUSTERS.map((cluster) => [cluster.id, cluster]))
const OWNERSHIP_GATED_TOOLS = new Set(['decompile_mc_mod_jar', 'mc_mod_audit'])
const toolOf = (ref) => ref.split('/')[0]
const acceptsKind = (ref, kind) => {
  const entry = MODE_BY_REF.get(ref)
  return entry !== undefined && (entry.inputKind === 'both' || entry.inputKind === kind)
}

const seenConvergence = new Set()
for (const rule of CONVERGENCE_REDIRECTS) {
  const label = `route ${rule.from} -> ${rule.to}`
  ok(!seenConvergence.has(rule.from), `${label}: duplicate convergence rule for ${rule.from}`)
  seenConvergence.add(rule.from)
  ok(rule.from !== rule.to, `${label}: routes to itself`)
  const source = MODE_BY_REF.get(rule.from)
  const dest = MODE_BY_REF.get(rule.to)
  ok(source !== undefined, `${label}: unknown source mode`)
  ok(dest !== undefined, `${label}: unknown destination mode`)
  if (source === undefined || dest === undefined) continue
  ok(rule.reason === 'convergence-redirect' || rule.reason === 'convergence-alias', `${label}: bad reason ${rule.reason}`)
  ok(dest.inputKind === 'both' || dest.inputKind === source.inputKind, `${label}: destination ${rule.to} (${dest.inputKind}) does not accept the source kind ${source.inputKind}`)
  const expectedAction = rule.reason === 'convergence-redirect' ? 'redirect' : 'alias'
  const cluster = clusterById.get(rule.cluster)
  ok(cluster !== undefined, `${label}: unknown cluster ${rule.cluster}`)
  if (cluster !== undefined) {
    ok(cluster.authority === rule.to, `${label}: cluster authority is ${cluster.authority}, expected the destination`)
    const disposition = cluster.dispositions.find((entry) => entry.mode === rule.from)
    ok(disposition !== undefined && disposition.action === expectedAction, `${label}: cluster ${rule.cluster} disposition for ${rule.from} is not ${expectedAction}`)
  }
  if (rule.requiresOwnershipConfirmation === true) {
    ok(OWNERSHIP_GATED_TOOLS.has(toolOf(rule.to)), `${label}: requiresOwnershipConfirmation set but ${toolOf(rule.to)} is not ownership-gated`)
  }
  ok(correctlyGated(rule), `${label}: destination tool is ownership-gated and the source tool is not; set requiresOwnershipConfirmation: true`)
  ok(Array.isArray(rule.align) && Array.isArray(rule.drop), `${label}: align/drop must be arrays`)
  for (const mapping of rule.align) {
    ok(typeof mapping.to === 'string' && mapping.to.length > 0, `${label}: mapping without destination`)
    ok(Array.isArray(mapping.from) && mapping.from.length > 0 && mapping.from.every((name) => typeof name === 'string' && name.length > 0), `${label}: mapping without source candidates`)
  }
  ok(ROUTE_TARGET_MODULES[toolOf(rule.to)] !== undefined, `${label}: no disabled-module metadata for ${toolOf(rule.to)}`)
}

function correctlyGated(rule) {
  if (rule.requiresOwnershipConfirmation === true) return true
  return !(OWNERSHIP_GATED_TOOLS.has(toolOf(rule.to)) && !OWNERSHIP_GATED_TOOLS.has(toolOf(rule.from)))
}

const seenCounterpart = new Set()
for (const rule of KIND_COUNTERPARTS) {
  const label = `counterpart ${rule.from} [${rule.when}] -> ${rule.to}`
  const key = `${rule.from}@${rule.when}`
  ok(!seenCounterpart.has(key), `${label}: duplicate rule for ${key}`)
  seenCounterpart.add(key)
  ok(rule.from !== rule.to, `${label}: routes to itself`)
  ok(rule.when === 'jar' || rule.when === 'workspace', `${label}: bad when ${rule.when}`)
  const source = MODE_BY_REF.get(rule.from)
  const dest = MODE_BY_REF.get(rule.to)
  ok(source !== undefined, `${label}: unknown source mode`)
  ok(dest !== undefined, `${label}: unknown destination mode`)
  if (source === undefined || dest === undefined) continue
  ok(source.inputKind !== 'both' && source.inputKind !== rule.when, `${label}: source mode already accepts ${rule.when} (no mismatch would occur)`)
  ok(dest.inputKind === 'both' || dest.inputKind === rule.when, `${label}: destination ${rule.to} (${dest.inputKind}) does not accept ${rule.when}`)
  const cluster = clusterById.get(rule.cluster)
  ok(cluster !== undefined, `${label}: unknown cluster ${rule.cluster}`)
  if (cluster !== undefined) {
    ok(cluster.dispositions.some((entry) => entry.mode === rule.from), `${label}: cluster ${rule.cluster} does not mention ${rule.from}`)
    ok(cluster.dispositions.some((entry) => entry.mode === rule.to), `${label}: cluster ${rule.cluster} does not mention ${rule.to}`)
  }
  if (rule.requiresOwnershipConfirmation === true) {
    ok(OWNERSHIP_GATED_TOOLS.has(toolOf(rule.to)), `${label}: requiresOwnershipConfirmation set but ${toolOf(rule.to)} is not ownership-gated`)
  }
  if (rule.requiresOriginalityConfirmation === true) {
    ok(toolOf(rule.to) === 'mc_mod_toolkit', `${label}: requiresOriginalityConfirmation set but ${toolOf(rule.to)} is not the originality-gated toolkit`)
  }
  ok(ROUTE_TARGET_MODULES[toolOf(rule.to)] !== undefined, `${label}: no disabled-module metadata for ${toolOf(rule.to)}`)
}

for (const [tool, info] of Object.entries(ROUTE_TARGET_MODULES)) {
  ok(MODE_REGISTRY.some((entry) => entry.tool === tool), `route target metadata names unknown tool ${tool}`)
  ok(info.flag === null ? tool === 'decompile_mc_mod_jar' : typeof info.flag === 'string' && info.flag.length > 0, `route target metadata for ${tool} has a bad config flag`)
  ok(typeof info.code === 'string' && info.code.startsWith('E_'), `route target metadata for ${tool} has no error code`)
}

// A convergence redirect must not form a cycle (counterparts are kind-conditioned, single-hop anyway).
const nextOf = new Map(CONVERGENCE_REDIRECTS.map((rule) => [rule.from, rule.to]))
for (const [from, to] of nextOf) {
  ok(nextOf.get(to) === undefined, `convergence routes form a chain ${from} -> ${to} -> ${nextOf.get(to)}; keep one hop`)
}

if (errors.length > 0) {
  console.error(`mode registry check FAILED (${errors.length}):`)
  for (const message of errors) console.error(' - ' + message)
  process.exit(1)
}

const counts = Object.entries(MODE_COUNTS).map(([tool, count]) => `${tool}=${count}`).join(' ')
console.log(`mode registry ok: ${TOTAL_MODE_COUNT} modes [${counts}], ${OVERLAP_CLUSTERS.length} overlap clusters, ${referencedClusters.size} referenced`)
import { CONVERGENCE_REDIRECTS, KIND_COUNTERPARTS, ROUTE_TARGET_MODULES } from '../lib/registry/routes.js'
console.log(`routing ok: ${CONVERGENCE_REDIRECTS.length} convergence routes, ${KIND_COUNTERPARTS.length} kind counterparts, ${Object.keys(ROUTE_TARGET_MODULES).length} target-module metadata entries`)
