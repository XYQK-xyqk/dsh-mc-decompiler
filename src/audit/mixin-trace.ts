/**
 * `mixin-trace` — the whole chain, not just the hook.
 *
 * A mixin audit usually stops at "class X injects into Y". That is the least
 * interesting half: what matters is what the injected handler then *does* —
 * which mod methods it reaches, and which calls leave the jar. This mode walks
 * that tree and draws it in four lanes: vanilla target, injection, mod logic,
 * external calls.
 *
 * The vanilla lane is symbolic. The game jar is normally not part of the scan,
 * so the target class is reported by name and marked "not in this jar" rather
 * than invented. When the target *is* in the scanned jar (a mod patching its own
 * class) the lane is walked like any other.
 */

import { throwIfAborted } from '../core/errors.js'
import { disassemble } from '../core/bytecode.js'
import { detectLoader, readModMetadata } from '../core/loader.js'
import { analyzeMixins, type MixinClassAnalysis } from '../core/mixin-analysis.js'
import { loadRefmap, normalizeClassName, normalizeMemberName, type RefmapTable } from '../core/refmap.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import type { AuditScan } from './scan.js'
import type { AuditToolArgs } from './schema.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

function clip(value: string, limit = 60): string {
  const single = value.replace(/\s+/g, ' ').trim()
  return single.length <= limit ? single : `${single.slice(0, limit - 3)}...`
}

export interface TraceCall {
  owner: string
  name: string
  descriptor: string
  at: number
  internal: boolean
}

export interface TraceNode {
  lane: 'vanilla' | 'inject' | 'logic' | 'external'
  id: string
  label: string
}

export interface TraceEdge {
  from: string
  to: string
  label: string
}

export interface MixinTrace {
  mixinClass: string
  targetClass: string
  targetMethod: string
  at: string
  atTarget: string
  nodes: TraceNode[]
  edges: TraceEdge[]
  /** Deepest internal walk, in hops. */
  depth: number
  external: string[]
}

const INVOKE = /^Method (.+)\.([^.:]+):(.+)$/

function callsOf(scan: AuditScan, className: string, methodName: string, table?: RefmapTable): TraceCall[] {
  const owner = scan.classes.find((entry) => entry.name === className || entry.internalName === className.split('.').join('/'))
  if (owner === undefined) return []
  // A method may be stored under a different name than the hook calls it;
  // compare through the refmap so either spelling finds the same body.
  const wanted = table === undefined ? methodName : normalizeMemberName(methodName, table).value
  const method = owner.code.methods.find((candidate) =>
    candidate.name === methodName
      || (table !== undefined && normalizeMemberName(candidate.name, table).value === wanted),
  )
  if (method === undefined || method.code === undefined) return []
  const internal = new Set(scan.classes.map((entry) => entry.name))
  const calls: TraceCall[] = []
  for (const instruction of disassemble(method.code, owner.code.pool).instructions) {
    if (!instruction.mnemonic.startsWith('invoke')) continue
    const match = INVOKE.exec(instruction.comment ?? '')
    if (match === null) continue
    calls.push({ owner: match[1], name: match[2], descriptor: match[3], at: instruction.offset, internal: internal.has(match[1]) })
  }
  return calls
}

function traceOne(
  scan: AuditScan,
  mixin: MixinClassAnalysis,
  hook: MixinClassAnalysis['hooks'][number],
  maxDepth: number,
  table: RefmapTable,
): MixinTrace & { remapped: boolean } {
  const declaredTarget = mixin.targets[0] ?? 'unknown'
  // The refmap can name the same class in another mapping set; normalise before
  // asking whether the jar contains it, or a local target looks external.
  const classKey = normalizeClassName(declaredTarget, table)
  const targetClass = classKey.value
  const targetInternal = targetClass.split('.').join('/')
  const targetMethod = (hook.target ?? '').trim()
  const methodKey = normalizeMemberName(targetMethod.split('(')[0], table)
  const handler = hook.member
  const nodes: TraceNode[] = []
  const edges: TraceEdge[] = []
  const external = new Set<string>()
  const seen = new Set<string>()

  const vanillaId = `vanilla:${targetClass}#${targetMethod}`
  const vanillaInJar = scan.classes.some(
    (entry) => entry.internalName === targetInternal || entry.name === targetClass,
  )
  nodes.push({
    lane: 'vanilla',
    id: vanillaId,
    label: `${targetClass.split('/').pop() ?? targetClass}.${targetMethod === '' ? '?' : targetMethod.split('(')[0]}${vanillaInJar ? '' : ' (not in this jar)'}`,
  })

  const injectId = `inject:${mixin.className}.${handler}`
  nodes.push({ lane: 'inject', id: injectId, label: `${mixin.className}.${handler}` })
  edges.push({ from: vanillaId, to: injectId, label: `${hook.kind}${hook.at === undefined ? '' : ` @${hook.at}`}` })

  let depth = 0
  const walk = (className: string, methodName: string, parentId: string, hops: number): void => {
    if (hops > maxDepth) return
    for (const call of callsOf(scan, className, methodName, table)) {
      const id = call.internal ? `logic:${call.owner}.${call.name}` : `ext:${call.owner}.${call.name}`
      if (!seen.has(id)) {
        seen.add(id)
        nodes.push({
          lane: call.internal ? 'logic' : 'external',
          id,
          label: call.internal ? `${call.owner.split('.').pop() ?? call.owner}.${call.name}` : `${call.owner}.${call.name}`,
        })
      }
      edges.push({ from: parentId, to: id, label: call.internal ? 'calls' : 'leaves the jar' })
      if (!call.internal) {
        external.add(`${call.owner}.${call.name}`)
        continue
      }
      depth = Math.max(depth, hops)
      if (hops + 1 <= maxDepth) walk(call.owner, call.name, id, hops + 1)
    }
  }

  walk(mixin.className, handler, injectId, 1)
  // The mode promises that a target living in this jar is walked like any other
  // class; without this the chain stopped at the handler every time.
  if (vanillaInJar && targetMethod !== '') {
    const plainMethod = targetMethod.split('(')[0]
    // The body is found through the refmap equivalence, so the name the hook
    // wrote and the name the jar stored both resolve to the same method.
    walk(targetClass, plainMethod, vanillaId, 1)
  }

  return {
    remapped: classKey.mapped || methodKey.mapped,
    mixinClass: mixin.className,
    targetClass,
    targetMethod,
    at: hook.at ?? '',
    atTarget: hook.atTarget ?? '',
    nodes,
    edges,
    depth,
    external: [...external],
  }
}

export function traceMermaid(traces: MixinTrace[]): string {
  const lines: string[] = ['flowchart LR']
  const lanes: Array<{ key: TraceNode['lane']; title: string }> = [
    { key: 'vanilla', title: 'vanilla target' },
    { key: 'inject', title: 'injection' },
    { key: 'logic', title: 'mod logic' },
    { key: 'external', title: 'external' },
  ]
  const ids = new Map<string, string>()
  const idOf = (nodeId: string): string => {
    const existing = ids.get(nodeId)
    if (existing !== undefined) return existing
    const id = `t${ids.size}`
    ids.set(nodeId, id)
    return id
  }
  for (const lane of lanes) {
    const members = new Map<string, TraceNode>()
    for (const trace of traces) for (const node of trace.nodes) if (node.lane === lane.key) members.set(node.id, node)
    if (members.size === 0) continue
    lines.push(`  subgraph ${lane.key}["${lane.title}"]`)
    for (const node of members.values()) lines.push(`    ${idOf(node.id)}["${node.label.replace(/"/g, "'")}"]`)
    lines.push('  end')
  }
  const edgeKeys = new Set<string>()
  for (const trace of traces) {
    for (const edge of trace.edges) {
      const key = `${edge.from}|${edge.to}`
      if (edgeKeys.has(key)) continue
      edgeKeys.add(key)
      lines.push(`  ${idOf(edge.from)} -->|${edge.label.replace(/\|/g, '/')}| ${idOf(edge.to)}`)
    }
  }
  return lines.join('\n')
}

export async function runMixinTrace(scan: AuditScan, args: AuditToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const report = makeReport('mixin-trace', scan.jarPath, '', COPYRIGHT_NOTICE)
  throwIfAborted(signal, 'The mixin-trace scan')

  let configs: string[] = []
  try {
    const loader = await detectLoader(scan.archive)
    const metadata = await readModMetadata(scan.archive, loader.type)
    configs = metadata?.declaredMixinConfigs ?? []
  } catch {
    configs = []
  }

  const analysis = await analyzeMixins(scan.archive, configs, { maxHooks: 4000, signal })
  const table = await loadRefmap(scan.archive, { signal })
  const maxDepth = args.depth > 0 ? args.depth : 4
  const traces: MixinTrace[] = []
  let remapped = 0
  for (const mixin of analysis.classes) {
    for (const hook of mixin.hooks) {
      const trace = traceOne(scan, mixin, hook, maxDepth, table)
      if (trace.remapped) remapped += 1
      traces.push(trace)
    }
  }
  if (remapped > 0) {
    report.findings.push(
      finding('info', 'MIXIN_REMAP_APPLIED', `${remapped} target class(es) resolved through the refmap before tracing`,
        { suggestion: `refmap supplied ${table.pairs} name pair(s) from ${table.entries.length} file(s).` }),
    )
  } else if (table.pairs === 0) {
    report.notes.push('No refmap name pairs were usable, so targets were matched on their literal names.')
  }

  if (configs.length === 0) {
    report.findings.push(finding('info', 'TRACE_NO_MIXIN_CONFIG', 'the jar declares no mixin configuration', {
      suggestion: 'Nothing to trace unless the loader metadata is present (fabric.mod.json or mods.toml with MixinConfigs).',
    }))
  } else if (traces.length === 0) {
    report.findings.push(finding('info', 'TRACE_NO_HOOKS', `${configs.length} mixin config(s) declared but no hooks were resolved`, {
      suggestion: 'Check unresolved entries in the mixin report; the config may point at classes that are not in this jar.',
    }))
  }

  const allExternal = new Set<string>()
  for (const trace of traces) {
    for (const call of trace.external) allExternal.add(call)
    report.findings.push(finding('info', 'TRACE_CHAIN', `${trace.mixinClass} → ${trace.targetClass}#${trace.targetMethod}`, {
      suggestion: `${trace.nodes.filter((node) => node.lane === 'logic').length} mod call(s), ${trace.external.length} external call(s), depth ${trace.depth}`,
    }))
  }
  const deepest = traces.reduce((best, trace) => Math.max(best, trace.depth), 0)
  if (deepest >= maxDepth) {
    report.findings.push(finding('info', 'TRACE_DEPTH_CAPPED', `the walk stopped at the depth cap (${maxDepth})`, {
      suggestion: 'Raise depth to follow the chain further.',
    }))
  }

  report.summary = `${traces.length} injection chain(s), ${allExternal.size} external target(s), deepest ${deepest} hop(s)`
  report.data = {
    configs: configs.length,
    traces: traces.length,
    remapped,
    refmapPairs: table.pairs,
    external: allExternal.size,
    deepest,
    externalCalls: [...allExternal].slice(0, 40),
    chains: traces.slice(0, 20).map((trace) => ({
      mixin: trace.mixinClass,
      target: `${trace.targetClass}#${trace.targetMethod}`,
      at: trace.at,
      atTarget: trace.atTarget,
      logic: trace.nodes.filter((node) => node.lane === 'logic').map((node) => node.id.replace(/^logic:/, '')),
      external: trace.external,
    })),
    mermaid: traceMermaid(traces.slice(0, 12)),
    tables: [
      {
        title: 'Chains',
        headers: ['mixin', 'target', 'injection'],
        rows: traces.slice(0, 12).map((trace) => [clip(trace.mixinClass, 40), clip(`${trace.targetClass}#${trace.targetMethod}`, 46), clip(`${trace.at || '—'} ${trace.atTarget}`.trim(), 40)]),
      },
      {
        title: 'External calls reached',
        headers: ['target', 'via'],
        rows: [...allExternal].slice(0, 12).map((call) => [clip(call, 60), 'handler body']),
      },
    ],
  }
  report.nextSteps.push('Anything in the external column is a compatibility cliff: it is the part most likely to break on a game or library update.')
  report.nextSteps.push('Pass a second jar to mixin-conflict when the question is "does this collide", not "what does it reach".')
  return finishReport(report)
}