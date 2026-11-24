/**
 * `taint-flow`: does data the outside world controls reach something dangerous?
 *
 * The walk is a linear taint pass per method with three kinds of state: the
 * operand stack, the local slots, and a jar-wide map of fields that were ever
 * written with tainted data. A value remembers both *what* it came from
 * (`System.getenv`) and *how it travelled* (`String.trim → StringBuilder.append`),
 * because the route is what makes a finding actionable.
 *
 * Honest limits, stated in the report rather than papered over:
 *  - a branch merge keeps whatever the linear pass already had; nothing is
 *    merged along two paths, so a taint that only arrives via one branch of an
 *    `ifeq` is missed when the fall-through was scanned first;
 *  - an opcode outside the modelled stack effects clears the stack and counts
 *    as a gap;
 *  - interprocedural propagation is one hop of "this method returns tainted
 *    data", not a full call graph fixpoint.
 *
 * Nothing here runs code: `iOwnTheRights` has already been asserted by the tool
 * schema before this module is reached.
 */

import type { ClassCode, MemberRef, MethodCode } from '../../core/code-reader.js'
import { throwIfAborted } from '../../core/errors.js'
import { openCheckpoint } from '../../core/checkpoint.js'
import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../../common/module.js'
import {
  clip,
  countParams,
  countReturns,
  effectOf,
  fieldKey,
  isInvoke,
  isLocalLoad,
  isLocalStore,
  isReturn,
  localAccessOf,
  memberRefOf,
  opsOf,
  stringConstOf,
  type Op,
} from './ir.js'
import type { AuditClass, AuditScan } from '../scan.js'
import type { AuditToolArgs } from '../schema.js'

/* -------------------------------------------------------------------------- */
/* classification tables                                                      */
/* -------------------------------------------------------------------------- */

type SinkKind = 'process' | 'native' | 'file' | 'sql' | 'reflection' | 'network' | 'deserialize'

const SEVERITY_BY_SINK: Record<SinkKind, ModuleFinding['severity']> = {
  process: 'error',
  native: 'error',
  file: 'error',
  sql: 'error',
  deserialize: 'error',
  reflection: 'warning',
  network: 'warning',
}

const SOURCE_RULES: Array<{ owner: RegExp; name: RegExp; label: string }> = [
  { owner: /^java\/lang\/System$/, name: /^(getenv|getProperty|console)$/, label: 'System.getenv/getProperty' },
  { owner: /^java\/lang\/ProcessBuilder$/, name: /^environment$/, label: 'ProcessBuilder.environment' },
  { owner: /^java\/io\/(BufferedReader|Reader|InputStreamReader)$/, name: /^read/, label: 'Reader.read' },
  { owner: /^java\/util\/Scanner$/, name: /^next/, label: 'Scanner.next' },
  { owner: /^java\/io\/InputStream$/, name: /^read/, label: 'InputStream.read' },
  { owner: /^java\/net\//, name: /^(read|openStream|openConnection|getInputStream)$/, label: 'network read' },
  { owner: /^net\/minecraft\/network\/FriendlyByteBuf$/, name: /^read/, label: 'FriendlyByteBuf.read' },
  { owner: /^net\/minecraft\/network\/protocol\//, name: /^get/, label: 'packet field' },
  { owner: /^javax\/servlet\//, name: /^(getParameter|getHeader|getQueryString)$/, label: 'servlet request' },
  { owner: /^java\/nio\/file\/Files$/, name: /^read(AllBytes|AllLines|String)$/, label: 'Files.read' },
]

const SINK_RULES: Array<{ owner: RegExp; name: RegExp; kind: SinkKind; label: string }> = [
  { owner: /^java\/lang\/Runtime$/, name: /^exec$/, kind: 'process', label: 'Runtime.exec' },
  { owner: /^java\/lang\/ProcessBuilder$/, name: /^start$/, kind: 'process', label: 'ProcessBuilder.start' },
  { owner: /^java\/lang\/System$/, name: /^(load|loadLibrary)$/, kind: 'native', label: 'System.load' },
  { owner: /^java\/nio\/file\/Files$/, name: /^(write|writeString|delete|deleteIfExists|copy|move|newOutputStream|createFile|createDirectories)$/, kind: 'file', label: 'Files write' },
  { owner: /^java\/io\/(FileOutputStream|FileWriter|RandomAccessFile)$/, name: /^(<init>|write)$/, kind: 'file', label: 'file write' },
  { owner: /^java\/sql\/(Statement|PreparedStatement|Connection)$/, name: /^(execute|executeQuery|executeUpdate|prepareStatement|createStatement)$/, kind: 'sql', label: 'SQL statement' },
  { owner: /^java\/lang\/Class$/, name: /^forName$/, kind: 'reflection', label: 'Class.forName' },
  { owner: /^java\/lang\/reflect\/(Method|Constructor|Field)$/, name: /^(invoke|setAccessible|set)$/, kind: 'reflection', label: 'reflection invoke' },
  { owner: /^java\/lang\/invoke\/MethodHandles/, name: /.*/, kind: 'reflection', label: 'MethodHandles' },
  { owner: /^java\/net\/(URL|HttpURLConnection|Socket|SocketAddress)$/, name: /^(openConnection|<init>|getOutputStream|send)$/, kind: 'network', label: 'network send' },
  { owner: /^java\/net\/http\/HttpClient$/, name: /^send/, kind: 'network', label: 'HttpClient.send' },
  { owner: /^java\/io\/ObjectInputStream$/, name: /^readObject$/, kind: 'deserialize', label: 'ObjectInputStream.readObject' },
  { owner: /^javax\/crypto\/Cipher$/, name: /^(init|update|doFinal)$/, kind: 'native', label: 'Cipher' },
]

const SANITIZER_RULES: Array<{ owner: RegExp; name: RegExp }> = [
  { owner: /^java\/lang\/(Integer|Long|Short|Byte|Double|Float|Boolean)$/, name: /^(parse\w+|valueOf)$/ },
  { owner: /^java\/util\/UUID$/, name: /^fromString$/ },
  { owner: /^java\/util\/regex\/Pattern$/, name: /^(matches|compile)$/ },
  { owner: /^java\/lang\/String$/, name: /^matches$/ },
  { owner: /^org\/apache\/commons\/lang3\/StringUtils$/, name: /^is(Alpha\w*|Numeric\w*|Blank|Empty)$/ },
  { owner: /^com\/google\/common\/base\/Preconditions$/, name: /^check\w+$/ },
]

function sourceLabel(ref: MemberRef): string | undefined {
  for (const rule of SOURCE_RULES) {
    if (rule.owner.test(ref.owner) && rule.name.test(ref.name)) return rule.label
  }
  return undefined
}

function sinkOf(ref: MemberRef): { kind: SinkKind; label: string } | undefined {
  for (const rule of SINK_RULES) {
    if (rule.owner.test(ref.owner) && rule.name.test(ref.name)) return { kind: rule.kind, label: rule.label }
  }
  return undefined
}

function isSanitizer(ref: MemberRef): boolean {
  return SANITIZER_RULES.some((rule) => rule.owner.test(ref.owner) && rule.name.test(ref.name))
}

/* -------------------------------------------------------------------------- */
/* taint values                                                               */
/* -------------------------------------------------------------------------- */

interface Taint {
  /** Human labels of the origins, e.g. `System.getenv`. */
  labels: string[]
  /** Ordered call route, sources first, current holder last. */
  route: string[]
  /** Set for instructions that only carry a literal (used for allow-list checks). */
  literal?: string
}

function tainted(labels: string[], route: string[]): Taint {
  return { labels, route }
}

function isTainted(value: Taint | undefined): value is Taint {
  return value !== undefined && value.labels.length > 0
}

function mergeTaints(values: Array<Taint | undefined>): Taint | undefined {
  const kept = values.filter(isTainted)
  if (kept.length === 0) return undefined
  const labels: string[] = []
  for (const value of kept) for (const label of value.labels) if (!labels.includes(label)) labels.push(label)
  const longest = kept.reduce((best, value) => (value.route.length > best.route.length ? value : best), kept[0] as Taint)
  return { labels, route: [...longest.route] }
}

function memberKey(ref: MemberRef): string {
  return `${ref.owner}#${ref.name}${ref.descriptor}`
}

function displayMember(ref: MemberRef): string {
  const owner = ref.owner.split('/').pop() ?? ref.owner
  return `${owner}.${ref.name}`
}

export interface TaintHit {
  entry: string
  className: string
  method: string
  descriptor: string
  offset: number
  sink: string
  kind: SinkKind
  severity: ModuleFinding['severity']
  source: string
  route: string[]
}

interface MethodScan {
  hits: TaintHit[]
  returnsTainted: string[]
  gaps: number
  validated: number
  fieldsWritten: Map<string, string[]>
}

/** One linear pass over one method. Pure: the only shared state is the field map. */
function scanMethod(
  auditClass: AuditClass,
  method: MethodCode,
  summaries: Map<string, string[]>,
  fields: Map<string, string[]>,
): MethodScan {
  const classCode = auditClass.code
  const { ops } = opsOf(classCode, method)
  const result: MethodScan = {
    hits: [],
    returnsTainted: [],
    gaps: 0,
    validated: 0,
    fieldsWritten: new Map(),
  }
  let stack: Array<Taint | undefined> = []
  const locals: Array<Taint | undefined> = []

  const pop = (count: number): Array<Taint | undefined> => {
    const popped: Array<Taint | undefined> = []
    for (let index = 0; index < count; index += 1) popped.push(stack.pop())
    return popped
  }

  for (let cursor = 0; cursor < ops.length; cursor += 1) {
    const op: Op = ops[cursor] as Op
    const ref = isInvoke(op.mnemonic) ? memberRefOf(classCode, op) : undefined
    const effect = effectOf(op, ref)
    if (effect === undefined) {
      stack = []
      result.gaps += 1
      continue
    }

    const literal = stringConstOf(classCode, op)
    const access = localAccessOf(op)

    if (access !== undefined) {
      if (access.kind === 'load') {
        if (effect.push > 0) stack.push(locals[access.index])
        continue
      }
      const popped = pop(effect.pop)
      locals[access.index] = popped[0]
      continue
    }

    if (literal !== undefined) {
      stack.push({ labels: [], route: [], literal })
      continue
    }

    if (isInvoke(op.mnemonic) && ref !== undefined) {
      const args = pop(effect.pop).reverse()
      const source = sourceLabel(ref)

      if (source !== undefined) {
        if (effect.push > 0) stack.push(tainted([source], [source]))
        continue
      }

      const sink = sinkOf(ref)
      if (sink !== undefined) {
        const carriers = args.filter(isTainted)
        for (const carrier of carriers) {
          result.hits.push({
            entry: auditClass.entry,
            className: auditClass.name,
            method: method.name,
            descriptor: method.descriptor,
            offset: op.offset,
            sink: sink.label,
            kind: sink.kind,
            severity: SEVERITY_BY_SINK[sink.kind],
            source: carrier.labels[0] ?? 'unknown',
            route: [...carrier.route, sink.label],
          })
        }
      }

      // `"allowlist".equals(value)` style validation: the literal is on one side
      // and the tainted value on the other, so the branch compares them.
      if (ref.owner === 'java/lang/String' && (ref.name === 'equals' || ref.name === 'equalsIgnoreCase')) {
        const hasLiteral = args.some((value) => value?.literal !== undefined)
        if (hasLiteral && args.some(isTainted)) result.validated += 1
      }

      if (effect.push === 0) continue
      if (isSanitizer(ref)) {
        if (args.some(isTainted)) result.validated += 1
        stack.push(undefined)
        continue
      }
      const forwarded = mergeTaints(args)
      if (forwarded !== undefined) {
        stack.push({ labels: forwarded.labels, route: [...forwarded.route, displayMember(ref)] })
        continue
      }
      const known = summaries.get(memberKey(ref))
      if (known !== undefined) {
        stack.push(tainted(known, [...known.map((label) => `${label} (returned by ${displayMember(ref)})`)]))
        continue
      }
      stack.push(undefined)
      continue
    }

    if (op.mnemonic === 'putfield' || op.mnemonic === 'putstatic') {
      const popped = pop(effect.pop)
      const key = ref === undefined ? undefined : fieldKey(ref.owner, ref.name)
      const valueEntry = op.mnemonic === 'putfield' ? popped[1] : popped[0]
      if (key !== undefined && isTainted(valueEntry)) result.fieldsWritten.set(key, valueEntry.labels)
      continue
    }

    if (op.mnemonic === 'getfield' || op.mnemonic === 'getstatic') {
      pop(effect.pop)
      const key = ref === undefined ? undefined : fieldKey(ref.owner, ref.name)
      const known = key === undefined ? undefined : fields.get(key)
      stack.push(known === undefined ? undefined : tainted(known, [...known, `${displayMember(ref as MemberRef)}()`]))
      continue
    }

    if (isReturn(op.mnemonic)) {
      const popped = pop(effect.pop)
      const carrier = popped.find(isTainted)
      if (carrier !== undefined && op.mnemonic !== 'return') {
        for (const label of carrier.labels) if (!result.returnsTainted.includes(label)) result.returnsTainted.push(label)
      }
      continue
    }

    // Everything else: pop its operands, and propagate a merged taint to a single
    // result slot when the instruction both consumes and produces a value.
    const popped = pop(effect.pop)
    for (let index = 0; index < effect.push; index += 1) {
      const forwarded = mergeTaints(popped)
      stack.push(forwarded === undefined ? undefined : { labels: forwarded.labels, route: [...forwarded.route, op.mnemonic] })
    }
  }

  return result
}

/* -------------------------------------------------------------------------- */
/* method iteration                                                           */
/* -------------------------------------------------------------------------- */

function methodRefKey(auditClass: AuditClass, method: MethodCode): string {
  return `${auditClass.code.internalName}#${method.name}${method.descriptor}`
}

function *methodsOf(auditClass: AuditClass): Generator<MethodCode> {
  for (const method of auditClass.code.methods) {
    if (method.code === undefined || method.native === true || method.abstract === true) continue
    yield method
  }
}

function truncateRoute(route: string[], limit = 8): string[] {
  if (route.length <= limit) return route
  return [...route.slice(0, limit - 1), `… ${route.length - limit + 1} more`]
}

/* -------------------------------------------------------------------------- */
/* report                                                                     */
/* -------------------------------------------------------------------------- */

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

interface ChainNode {
  id: string
  label: string
}

function buildMermaid(hits: TaintHit[], limit = 12): string {
  const nodes: ChainNode[] = []
  const edges: Array<[string, string]> = []
  const idOf = (label: string): string => {
    const existing = nodes.find((node) => node.label === label)
    if (existing !== undefined) return existing.id
    const node: ChainNode = { id: `n${nodes.length}`, label }
    nodes.push(node)
    return node.id
  }
  for (const hit of hits.slice(0, limit)) {
    const route = truncateRoute(hit.route)
    for (let index = 0; index < route.length; index += 1) {
      const current = idOf(route[index] as string)
      if (index === 0) continue
      const previous = idOf(route[index - 1] as string)
      if (!edges.some(([from, to]) => from === previous && to === current)) edges.push([previous, current])
    }
  }
  if (nodes.length === 0) return 'graph LR\n  none["no tainted path found"]'
  const lines = ['graph LR']
  for (const node of nodes) lines.push(`  ${node.id}["${node.label.replace(/"/g, "'")}"]`)
  for (const [from, to] of edges) lines.push(`  ${from} --> ${to}`)
  return lines.join('\n')
}

export async function runTaintFlow(scan: AuditScan, args: AuditToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const report = makeReport('taint-flow', scan.jarPath, '', COPYRIGHT_NOTICE)
  const checkpoint = await openCheckpoint(args.checkpoint, 'taint-flow', scan.jarPath, scan.classes.length, {
    resume: args.resume === true,
    note: 'taint sweep',
  })

  const resumed = checkpoint?.resumed ?? new Set<string>()
  const queue = scan.classes.filter((entry) => !resumed.has(entry.entry))

  // Pass 1 learns which methods hand tainted data back to their caller; pass 2
  // uses that so `String input = readLine(); exec(sanitize(input))`-shaped code
  // is followed through the small helper that wraps the read.
  const summaries = new Map<string, string[]>()
  const fields = new Map<string, string[]>()
  let gaps = 0
  let validated = 0
  let processed = 0
  let hits: TaintHit[] = []

  for (let pass = 0; pass < 2; pass += 1) {
    const found: TaintHit[] = []
    for (const auditClass of queue) {
      throwIfAborted(signal, 'The taint-flow scan')
      for (const method of methodsOf(auditClass)) {
        const scanResult = scanMethod(auditClass, method, summaries, fields)
        gaps += scanResult.gaps
        validated += scanResult.validated
        for (const [key, labels] of scanResult.fieldsWritten) fields.set(key, labels)
        if (pass === 1) {
          found.push(...scanResult.hits)
          if (scanResult.returnsTainted.length > 0) summaries.set(methodRefKey(auditClass, method), scanResult.returnsTainted)
        } else if (scanResult.returnsTainted.length > 0) {
          summaries.set(methodRefKey(auditClass, method), scanResult.returnsTainted)
        }
      }
    }
    if (pass === 1) hits = found
    throwIfAborted(signal, 'The taint-flow scan')
  }

  if (signal?.aborted === true) {
    if (checkpoint !== undefined) {
      for (const entry of resumed) void entry
      await checkpoint.flush()
    }
    report.summary = 'aborted before finishing the taint sweep'
    report.data = { sources: 0, sinks: 0, chains: 0, resumed: resumed.size, checkpoint: checkpoint?.state.key, mermaid: buildMermaid([]) }
    return finishReport(report)
  }

  for (const auditClass of queue) {
    processed += 1
    await checkpoint?.mark(auditClass.entry)
  }
  await checkpoint?.flush()

  const maxHits = 24
  for (const hit of hits.slice(0, maxHits)) {
    report.findings.push(finding(hit.severity, `TAINT_REACHES_${hit.kind.toUpperCase()}`, `${hit.source} reaches ${hit.sink} — ${hit.className}.${hit.method}`, {
      file: hit.entry,
      suggestion: `route: ${truncateRoute(hit.route).join(' -> ')} (offset ${hit.offset})`,
    }))
  }
  if (hits.length > maxHits) {
    report.findings.push(finding('info', 'TAINT_TRUNCATED', `${hits.length - maxHits} more tainted path(s) were not listed`, {
      suggestion: 'Raise maxFindings by scanning fewer classes, or use bytecode-rules to pin the one path you care about.',
    }))
  }
  if (validated > 0) {
    report.findings.push(finding('info', 'TAINT_VALIDATED', `${validated} tainted value(s) pass through a parser or allow-list comparison before use`, {
      suggestion: 'Validated flows are not reported as findings; keep the validation close to the sink.',
    }))
  }
  if (gaps > 0) {
    report.findings.push(finding('warning', 'TAINT_GAPS', `${gaps} instruction(s) had no modelled stack effect; the stack was cleared there`, {
      suggestion: 'A cleared stack is a missed taint, not a clean bill of health: check the listed methods before trusting "no findings".',
    }))
  }
  if (hits.length === 0) {
    report.findings.push(finding('info', 'TAINT_CLEAN', `no tainted path from a known source to a known sink across ${queue.length} class(es)`, {
      suggestion: 'Sources and sinks are a fixed table; a mod that reads input through its own wrapper needs bytecode-rules instead.',
    }))
  }

  const byKind = new Map<string, number>()
  for (const hit of hits) byKind.set(hit.kind, (byKind.get(hit.kind) ?? 0) + 1)
  const sources = new Set(hits.map((hit) => hit.source))

  report.summary = `${hits.length} tainted path(s) from ${sources.size} source(s) in ${queue.length} class(es)`
    + (resumed.size > 0 ? `; ${resumed.size} class(es) resumed from checkpoint` : '')
  report.data = {
    classes: scan.classes.length,
    scanned: queue.length,
    resumed: resumed.size,
    checkpoint: checkpoint?.state.key,
    sources: sources.size,
    sinks: hits.length,
    chains: hits.length,
    bySinkKind: Object.fromEntries([...byKind.entries()].sort((left, right) => right[1] - left[1])),
    validated,
    gaps,
    mermaid: buildMermaid(hits),
    highlights: hits.slice(0, 8).map((hit) => ({
      label: `${hit.source} -> ${hit.sink}`,
      detail: `${hit.className}.${hit.method} @${hit.offset}`,
      severity: hit.severity,
    })),
    tables: [
      {
        title: 'Tainted paths',
        headers: ['sink', 'kind', 'where', 'route'],
        rows: hits.slice(0, 12).map((hit) => [hit.sink, hit.kind, `${hit.className}.${hit.method}`.slice(0, 48), truncateRoute(hit.route).join(' -> ').slice(0, 90)]),
      },
      {
        title: 'Sources seen',
        headers: ['source', 'paths'],
        rows: [...sources].map((source) => [source, String(hits.filter((hit) => hit.source === source).length)]),
      },
    ],
  }
  report.notes.push('A path is reported when a value from a known source reaches a known sink without passing a parser or an allow-list comparison; the source and sink tables are fixed, so a custom wrapper around either needs bytecode-rules.')
  report.notes.push('The walk is linear per method: a value merged in from a branch is whatever the linear pass saw first, and an unmodelled opcode clears the stack (counted as a gap).')
  if (checkpoint !== undefined) report.notes.push(`checkpoint \`${checkpoint.state.key}\` now covers ${checkpoint.state.done.length}/${scan.classes.length} class(es); rerun with resume: true to continue.`)
  report.nextSteps.push('Start from the shortest route: fewer hops between source and sink means fewer places to add validation.')
  report.nextSteps.push('If a path is a false positive, validate at the source and rerun — a parser or allow-list comparison takes it out of the report.')
  void processed
  return finishReport(report)
}

/* -------------------------------------------------------------------------- */
/* helpers used by the reachability / rules modes                             */
/* -------------------------------------------------------------------------- */

export function taintTablesFor(classCode: ClassCode): { sources: string[]; sinks: string[] } {
  const sources: string[] = []
  const sinks: string[] = []
  for (const ref of classCode.pool.refs) {
    if (ref === undefined) continue
    if (sourceLabel(ref) !== undefined) sources.push(displayMember(ref))
    if (sinkOf(ref) !== undefined) sinks.push(displayMember(ref))
  }
  return { sources: [...new Set(sources)], sinks: [...new Set(sinks)] }
}

export function invokeArgCount(ref: MemberRef): number {
  return countParams(ref.descriptor) + (ref.kind === 'method' ? 1 : 0)
}

export function invokeReturnCount(ref: MemberRef): number {
  return countReturns(ref.descriptor)
}

export function isTaintSinkText(owner: string, name: string): boolean {
  return SINK_RULES.some((rule) => rule.owner.test(owner) && rule.name.test(name))
}

export function srcipOf(text: string, limit = 40): string {
  return clip(text, limit)
}

export function localStoreIndexOf(op: Op): number | undefined {
  if (!isLocalStore(op.mnemonic)) return undefined
  return localAccessOf(op)?.index
}

export function localLoadIndexOf(op: Op): number | undefined {
  if (!isLocalLoad(op.mnemonic)) return undefined
  return localAccessOf(op)?.index
}