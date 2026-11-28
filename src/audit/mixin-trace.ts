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
import type { MixinClassAnalysis } from '../core/mixin-analysis.js'
import { mergeRefmaps, normalizeClassName, normalizeMemberName, type RefmapTable } from '../core/refmap.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { collectJarMixins, type JarMixins } from './mixin-conflict.js'
import { closeScan, scanJar, type AuditClass, type AuditScan } from './scan.js'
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
  /** Traceable in the scope: present in the audited jar or in the partner jar. */
  internal: boolean
  /** Present only in the partner jar (compareJarPath). */
  partner?: boolean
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
  /** True when the hook itself was declared by the partner jar. */
  fromPartner?: boolean
}

const INVOKE = /^Method (.+)\.([^.:]+):(.+)$/

/**
 * The classes a trace may walk: the audited jar, plus the partner jar when one
 * was passed. A partner class is traceable — the call did not leave the pair —
 * but the edge says which side it came from, so "leaves the jar" keeps meaning
 * "outside both halves".
 */
interface TraceScope {
  byName: Map<string, { cls: AuditClass; partner: boolean }>
  partnerClasses: number
}

function buildScope(primary: AuditScan, partner: AuditScan | undefined): TraceScope {
  const scope: TraceScope = { byName: new Map(), partnerClasses: 0 }
  const sides: Array<[AuditScan | undefined, boolean]> = [[primary, false], [partner, true]]
  for (const [scan, isPartner] of sides) {
    if (scan === undefined) continue
    for (const cls of scan.classes) {
      // The audited jar wins a collision: that copy is the one under review.
      if (scope.byName.has(cls.name)) continue
      scope.byName.set(cls.name, { cls, partner: isPartner })
      scope.byName.set(cls.internalName, { cls, partner: isPartner })
      if (isPartner) scope.partnerClasses += 1
    }
  }
  return scope
}

function findClass(scope: TraceScope, className: string): { cls: AuditClass; partner: boolean } | undefined {
  return scope.byName.get(className) ?? scope.byName.get(className.split('.').join('/'))
}

function callsOf(scope: TraceScope, className: string, methodName: string, table?: RefmapTable): TraceCall[] {
  const found = findClass(scope, className)
  if (found === undefined) return []
  const owner = found.cls
  // A method may be stored under a different name than the hook calls it;
  // compare through the refmap so either spelling finds the same body.
  const wanted = table === undefined ? methodName : normalizeMemberName(methodName, table).value
  const method = owner.code.methods.find((candidate) =>
    candidate.name === methodName
      || (table !== undefined && normalizeMemberName(candidate.name, table).value === wanted),
  )
  if (method === undefined || method.code === undefined) return []
  const calls: TraceCall[] = []
  for (const instruction of disassemble(method.code, owner.code.pool).instructions) {
    if (!instruction.mnemonic.startsWith('invoke')) continue
    const match = INVOKE.exec(instruction.comment ?? '')
    if (match === null) continue
    const target = findClass(scope, match[1])
    calls.push({
      owner: match[1],
      name: match[2],
      descriptor: match[3],
      at: instruction.offset,
      internal: target !== undefined,
      partner: target?.partner === true,
    })
  }
  return calls
}

function traceOne(
  scope: TraceScope,
  mixin: MixinClassAnalysis,
  hook: MixinClassAnalysis['hooks'][number],
  maxDepth: number,
  table: RefmapTable,
  fromPartner = false,
): MixinTrace & { remapped: boolean; partner: string[] } {
  const declaredTarget = mixin.targets[0] ?? 'unknown'
  // The refmap can name the same class in another mapping set; normalise before
  // asking whether the jar contains it, or a local target looks external.
  const classKey = normalizeClassName(declaredTarget, table)
  const targetClass = classKey.value
  const targetMethod = (hook.target ?? '').trim()
  const methodKey = normalizeMemberName(targetMethod.split('(')[0], table)
  const handler = hook.member
  const nodes: TraceNode[] = []
  const edges: TraceEdge[] = []
  const external = new Set<string>()
  const seen = new Set<string>()
  const partnerCalls = new Set<string>()

  const vanillaId = `vanilla:${targetClass}#${targetMethod}`
  const targetFound = findClass(scope, targetClass)
  const vanillaInJar = targetFound !== undefined
  const place = vanillaInJar ? (targetFound.partner ? ' (in the partner jar)' : '') : ' (not in this jar)'
  nodes.push({
    lane: 'vanilla',
    id: vanillaId,
    label: `${targetClass.split('/').pop() ?? targetClass}.${targetMethod === '' ? '?' : targetMethod.split('(')[0]}${place}`,
  })

  const injectId = `inject:${mixin.className}.${handler}`
  nodes.push({
    lane: 'inject',
    id: injectId,
    label: `${mixin.className}.${handler}${fromPartner ? ' (partner jar)' : ''}`,
  })
  edges.push({ from: vanillaId, to: injectId, label: `${hook.kind}${hook.at === undefined ? '' : ` @${hook.at}`}` })

  let depth = 0
  const walk = (className: string, methodName: string, parentId: string, hops: number): void => {
    if (hops > maxDepth) return
    for (const call of callsOf(scope, className, methodName, table)) {
      const id = call.internal ? `logic:${call.owner}.${call.name}` : `ext:${call.owner}.${call.name}`
      if (!seen.has(id)) {
        seen.add(id)
        nodes.push({
          lane: call.internal ? 'logic' : 'external',
          id,
          label: call.internal
            ? `${call.owner.split('.').pop() ?? call.owner}.${call.name}${call.partner === true ? ' (partner jar)' : ''}`
            : `${call.owner}.${call.name}`,
        })
      }
      edges.push({ from: parentId, to: id, label: call.internal ? (call.partner === true ? 'calls (partner jar)' : 'calls') : 'leaves the jar' })
      if (call.partner === true) partnerCalls.add(`${call.owner}.${call.name}`)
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
    partner: [...partnerCalls],
    mixinClass: mixin.className,
    targetClass,
    targetMethod,
    at: hook.at ?? '',
    atTarget: hook.atTarget ?? '',
    nodes,
    edges,
    depth,
    external: [...external],
    fromPartner,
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

  // The audited jar and its partner go through the same collector, so a hook declared
  // by the partner is read exactly like one declared here.
  const primaryMixins = await collectJarMixins(scan.archive, scan.jarPath, { signal })
  const tables: RefmapTable[] = [primaryMixins.table]
  let partner: AuditScan | undefined
  let partnerMixins: JarMixins | undefined
  const partnerPath = args.compareJarPath
  if (partnerPath !== undefined && partnerPath !== '') {
    try {
      partner = await scanJar(partnerPath, { maxClasses: args.maxClasses, maxClassBytes: args.maxClassBytes, signal })
      try {
        partnerMixins = await collectJarMixins(partner.archive, partner.jarPath, { signal })
        tables.push(partnerMixins.table)
      } catch (inner) {
        // The class walk still works without the partner's hook list; only the hook
        // half of the picture is lost, and the finding names that half.
        report.findings.push(
          finding('warning', 'MIXIN_TRACE_PARTNER_MIXINS_UNREADABLE', `cannot read the partner jar's mixins: ${(inner as Error).message}`, {
            suggestion: 'The partner classes are still walked; only its own hooks were skipped.',
          }),
        )
      }
    } catch (error) {
      report.findings.push(
        finding('warning', 'MIXIN_TRACE_COMPARE_UNREADABLE', `cannot read compareJarPath: ${(error as Error).message}`, {
          suggestion: 'Point compareJarPath at another mod jar (not a directory); the trace carries on with the audited jar alone.',
        }),
      )
    }
  }
  try {
    return fillTrace(report, primaryMixins, partnerMixins, scan, partner, args, tables)
  } finally {
    if (partner !== undefined) await closeScan(partner)
  }
}

/**
 * Walk every hook through the merged class index, then shape the report body.
 * Split out of `runMixinTrace` so the partner archive is closed on both the
 * normal and the error path without wrapping the whole report builder.
 */
function fillTrace(
  report: ModuleReport,
  primaryMixins: JarMixins,
  partnerMixins: JarMixins | undefined,
  primary: AuditScan,
  partner: AuditScan | undefined,
  args: AuditToolArgs,
  tables: RefmapTable[],
): ModuleReport {
  // One table for both halves: a name either jar spells resolves in the other,
  // so a hook compiled against the partner's mappings still finds its target.
  const merged = tables.length > 1 ? mergeRefmaps(tables) : undefined
  const table: RefmapTable = merged ?? tables[0]
  const scope = buildScope(primary, partner)
  const maxDepth = args.depth > 0 ? args.depth : 4
  const traces: Array<MixinTrace & { partner: string[] }> = []
  let remapped = 0
  // Hooks are read from both halves. A hook the partner repeats from the audited jar
  // is one declaration that happens to sit in two files, so it is traced once.
  const declared = new Set<string>()
  let partnerHooks = 0
  let partnerMixinClasses = 0
  let repeatedHooks = 0
  const sides: Array<{ mixins: JarMixins; fromPartner: boolean }> = [{ mixins: primaryMixins, fromPartner: false }]
  if (partnerMixins !== undefined) sides.push({ mixins: partnerMixins, fromPartner: true })
  for (const side of sides) {
    for (const mixin of side.mixins.classes) {
      if (side.fromPartner) partnerMixinClasses += 1
      for (const hook of mixin.hooks) {
        const key = `${mixin.className}|${hook.kind}|${hook.target ?? ''}|${hook.member}`
        if (declared.has(key)) {
          if (side.fromPartner) repeatedHooks += 1
          continue
        }
        declared.add(key)
        const trace = traceOne(scope, mixin, hook, maxDepth, table, side.fromPartner)
        if (trace.remapped) remapped += 1
        if (side.fromPartner) partnerHooks += 1
        traces.push(trace)
      }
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
  if (merged !== undefined && merged.pairs > 0) {
    report.findings.push(
      finding('info', 'MIXIN_TRACE_REMAP_MERGED',
        `${merged.tables} refmap table(s) merged into one: ${merged.pairs} pair(s), ${merged.crossLinked} name(s) re-spelled across the jars`,
        { suggestion: 'A hook compiled against either jar\'s mappings now resolves in both; on its own each side only knew its own spellings.' }),
    )
  }
  if (partner !== undefined && partner.classes.length === 0) {
    report.notes.push('The partner jar carried no classes, so only its refmap could be merged; nothing was walked across.')
  }
  if (partnerHooks > 0) {
    report.findings.push(
      finding('info', 'MIXIN_TRACE_PARTNER_HOOKS', `${partnerHooks} hook(s) declared by the partner jar were traced too`, {
        suggestion: `The partner's own mixins are read with the same collector as this jar's, so their chains sit in this report${repeatedHooks > 0 ? `; ${repeatedHooks} repeated declaration(s) were counted once` : ''}.`,
      }),
    )
  } else if (repeatedHooks > 0) {
    report.notes.push(`${repeatedHooks} hook(s) in the partner jar repeat a declaration from the audited jar; they were traced once.`)
  }
  if (partnerMixins !== undefined && partnerMixins.unresolved.length > 0) {
    report.notes.push(`${partnerMixins.unresolved.length} mixin entr${partnerMixins.unresolved.length === 1 ? 'y' : 'ies'} in the partner jar could not be resolved; its hooks may be incomplete.`)
  }

  const configCount = primaryMixins.configs.length + (partnerMixins?.configs.length ?? 0)
  if (configCount === 0) {
    report.findings.push(finding('info', 'TRACE_NO_MIXIN_CONFIG', partner === undefined ? 'the jar declares no mixin configuration' : 'neither jar declares a mixin configuration', {
      suggestion: 'Nothing to trace unless the loader metadata is present (fabric.mod.json or mods.toml with MixinConfigs).',
    }))
  } else if (traces.length === 0) {
    report.findings.push(finding('info', 'TRACE_NO_HOOKS', `${configCount} mixin config(s) declared but no hooks were resolved`, {
      suggestion: 'Check unresolved entries in the mixin report; the config may point at classes that are not in this jar.',
    }))
  }

  const allExternal = new Set<string>()
  let partnerCalls = 0
  for (const trace of traces) {
    partnerCalls += trace.partner.length
    for (const call of trace.external) allExternal.add(call)
    const origin = trace.fromPartner === true ? '[partner] ' : ''
    report.findings.push(finding('info', 'TRACE_CHAIN', `${origin}${trace.mixinClass} → ${trace.targetClass}#${trace.targetMethod}`, {
      suggestion: `${trace.nodes.filter((node) => node.lane === 'logic').length} mod call(s), ${trace.external.length} external call(s), depth ${trace.depth}`,
    }))
  }
  const deepest = traces.reduce((best, trace) => Math.max(best, trace.depth), 0)
  if (deepest >= maxDepth) {
    report.findings.push(finding('info', 'TRACE_DEPTH_CAPPED', `the walk stopped at the depth cap (${maxDepth})`, {
      suggestion: 'Raise depth to follow the chain further.',
    }))
  }

  const across = partner === undefined ? '' : `, ${partnerCalls} call(s) into the partner jar, ${partnerHooks} hook(s) from it`
  report.summary = `${traces.length} injection chain(s), ${allExternal.size} external target(s), deepest ${deepest} hop(s)${across}`
  report.data = {
    configs: primaryMixins.configs.length,
    traces: traces.length,
    remapped,
    refmapPairs: table.pairs,
    refmapMerged: merged === undefined ? undefined : { tables: merged.tables, crossLinked: merged.crossLinked, pairs: merged.pairs },
    partner: partner === undefined ? undefined : {
      jar: partner.jarPath,
      classes: scope.partnerClasses,
      calls: partnerCalls,
      hooks: partnerHooks,
      mixins: partnerMixinClasses,
      configs: partnerMixins?.configs.length ?? 0,
    },
    external: allExternal.size,
    deepest,
    externalCalls: [...allExternal].slice(0, 40),
    chains: traces.slice(0, 20).map((trace) => ({
      from: trace.fromPartner === true ? 'partner' : 'primary',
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
        rows: traces.slice(0, 12).map((trace) => [clip(`${trace.fromPartner === true ? '[partner] ' : ''}${trace.mixinClass}`, 44), clip(`${trace.targetClass}#${trace.targetMethod}`, 46), clip(`${trace.at || '—'} ${trace.atTarget}`.trim(), 40)]),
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
  if (partner === undefined) {
    report.nextSteps.push('Pass compareJarPath to trace through the other half of a mod pair: calls into that jar stop being external.')
  }
  return finishReport(report)
}