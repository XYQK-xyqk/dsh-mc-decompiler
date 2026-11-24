/**
 * Execution-flow audit modes: `cfg`, `constants` and `callchain`.
 *
 * All three read what the audit already scans — a `Code` attribute plus the
 * resolved constant pool — so none of them needs a decompiler. That is the
 * point: they answer behavioural questions about a jar whose sources the user
 * may not be allowed to read.
 *
 *   cfg       basic blocks, branches, exception edges, cyclomatic complexity
 *   constants where one literal (string or number) is used, and who calls in
 *   callchain class-level call graph, including calls that leave the jar
 */

import { disassemble, type Instruction } from '../core/bytecode.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import type { AuditClass, AuditScan } from './scan.js'
import type { AuditToolArgs } from './schema.js'

/* -------------------------------------------------------------------------- */
/* small helpers                                                              */
/* -------------------------------------------------------------------------- */

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

function truncate(value: string, limit = 72): string {
  const single = value.replace(/\s+/g, ' ').trim()
  return single.length <= limit ? single : `${single.slice(0, limit - 3)}...`
}

/** Accept `com.example.Foo`, `com/example/Foo` or a bare simple name. */
export function findClass(scan: AuditScan, wanted: string): AuditClass | undefined {
  const trimmed = wanted.trim().replace(/\.class$/i, '')
  const internal = trimmed.split('.').join('/')
  const exact = scan.classes.find((candidate) => candidate.internalName === internal)
  if (exact !== undefined) return exact
  const slashless = trimmed.split('/').join('.')
  const byName = scan.classes.find((candidate) => candidate.name === slashless)
  if (byName !== undefined) return byName
  return scan.classes.find((candidate) => candidate.name.endsWith(`.${slashless}`) || candidate.name === trimmed)
}

function jarOwnedNames(scan: AuditScan): Set<string> {
  return new Set(scan.classes.map((candidate) => candidate.name))
}

interface ParsedRef {
  kind: 'method' | 'field'
  owner: string
  name: string
  descriptor: string
}

/** `Method com.example.Foo.bar:(I)V` → structured ref (constant-pool comments). */
function parseRefComment(comment: string | undefined): ParsedRef | undefined {
  if (comment === undefined) return undefined
  const match = /^(Method|Field) ([^\s.]+)\.([^.:]+):(.+)$/.exec(comment)
  if (match === null) return undefined
  return {
    kind: match[1] === 'Method' ? 'method' : 'field',
    owner: match[2],
    name: match[3],
    descriptor: match[4],
  }
}

function literalOf(instruction: Instruction): string | undefined {
  const comment = instruction.comment
  if (comment === undefined) return undefined
  const match = /^String "([\s\S]*)"$/.exec(comment)
  return match === null ? undefined : match[1]
}

const CONST_PUSH = /^(?:iconst|bistore|lconst|fconst|dconst)_(m1|\d)$/

/** Literal pushed directly by a `const`/`push` instruction, when it is a number. */
function pushedNumber(instruction: Instruction): number | undefined {
  const match = CONST_PUSH.exec(instruction.mnemonic)
  if (match !== null) return match[1] === 'm1' ? -1 : Number(match[1])
  if (instruction.mnemonic === 'bipush' || instruction.mnemonic === 'sipush') {
    const parsed = Number(instruction.operands)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function methodKey(name: string, descriptor: string): string {
  return `${name}${descriptor}`
}

/* -------------------------------------------------------------------------- */
/* cfg — control-flow graph                                                   */
/* -------------------------------------------------------------------------- */

interface FlowEdge {
  target: number
  kind: 'branch' | 'fallthrough' | 'goto' | 'switch' | 'exception'
}

interface FlowBlock {
  offset: number
  endOffset: number
  instructions: Instruction[]
  edges: FlowEdge[]
  exits: boolean
}

interface FlowMethod {
  method: string
  blocks: number
  edges: number
  cyclomatic: number
  truncated: boolean
}

type TerminatorKind = 'goto' | 'jsr' | 'branch' | 'switch' | 'exit' | 'plain'

function terminatorKind(instruction: Instruction): TerminatorKind {
  const mnemonic = instruction.mnemonic
  if (mnemonic === 'goto' || mnemonic === 'goto_w') return 'goto'
  if (mnemonic === 'jsr' || mnemonic === 'jsr_w') return 'jsr'
  if (mnemonic === 'tableswitch' || mnemonic === 'lookupswitch') return 'switch'
  if (mnemonic === 'athrow' || mnemonic === 'ret' || /return$/.test(mnemonic)) return 'exit'
  const opcode = instruction.opcode
  if ((opcode >= 0x99 && opcode <= 0xa6) || opcode === 0xc6 || opcode === 0xc7) return 'branch'
  return 'plain'
}

function branchTarget(instruction: Instruction): number | undefined {
  const comment = instruction.comment
  if (comment === undefined) return undefined
  const match = /^-> (-?\d+)$/.exec(comment)
  return match === null ? undefined : Number(match[1])
}

function switchTargets(instruction: Instruction): number[] {
  const targets: number[] = []
  const fallback = branchTarget(instruction)
  if (fallback !== undefined) targets.push(fallback)
  for (const pair of instruction.operands.split(',')) {
    const parts = pair.split(':')
    if (parts.length !== 2) continue
    const parsed = Number(parts[1].trim())
    if (Number.isFinite(parsed)) targets.push(parsed)
  }
  return targets
}

/**
 * Split one method into basic blocks.
 *
 * Leaders are the first instruction, every branch target, every instruction
 * after a terminator and every exception handler entry — the classic set.
 */
function buildBlocks(instructions: Instruction[], handlers: Array<{ startPc: number; endPc: number; handlerPc: number }>, maxBlocks: number): { blocks: FlowBlock[]; truncated: boolean } {
  if (instructions.length === 0) return { blocks: [], truncated: false }

  const leaders = new Set<number>([instructions[0].offset])
  for (let index = 0; index < instructions.length; index += 1) {
    const instruction = instructions[index]
    const kind = terminatorKind(instruction)
    if (kind !== 'plain') {
      const next = instructions[index + 1]
      if (next !== undefined) leaders.add(next.offset)
    }
    const target = branchTarget(instruction)
    if (target !== undefined) leaders.add(target)
    if (kind === 'switch') for (const entry of switchTargets(instruction)) leaders.add(entry)
  }
  for (const handler of handlers) {
    leaders.add(handler.handlerPc)
    leaders.add(handler.startPc)
  }

  const blocks: FlowBlock[] = []
  let current: FlowBlock | undefined
  for (let index = 0; index < instructions.length; index += 1) {
    const instruction = instructions[index]
    if (current === undefined || leaders.has(instruction.offset)) {
      current = { offset: instruction.offset, endOffset: instruction.offset, instructions: [], edges: [], exits: false }
      blocks.push(current)
      if (blocks.length > maxBlocks) break
    }
    current.instructions.push(instruction)
    current.endOffset = instruction.offset
  }

  let truncated = blocks.length > maxBlocks
  if (truncated) blocks.length = maxBlocks

  const known = new Set(blocks.map((block) => block.offset))
  for (const block of blocks) {
    const last = block.instructions[block.instructions.length - 1]
    if (last === undefined) continue
    const kind = terminatorKind(last)
    const nextBlock = blocks.find((candidate) => candidate.offset > block.offset)
    const pushIfKnown = (target: number | undefined, edgeKind: FlowEdge['kind']): void => {
      if (target === undefined || !known.has(target)) return
      block.edges.push({ target, kind: edgeKind })
    }
    if (kind === 'exit') {
      block.exits = true
    } else if (kind === 'goto') {
      pushIfKnown(branchTarget(last), 'goto')
    } else if (kind === 'jsr') {
      pushIfKnown(branchTarget(last), 'goto')
      pushIfKnown(nextBlock?.offset, 'fallthrough')
    } else if (kind === 'switch') {
      for (const target of switchTargets(last)) pushIfKnown(target, 'switch')
      pushIfKnown(nextBlock?.offset, 'fallthrough')
    } else if (kind === 'branch') {
      pushIfKnown(branchTarget(last), 'branch')
      pushIfKnown(nextBlock?.offset, 'fallthrough')
    } else {
      pushIfKnown(nextBlock?.offset, 'fallthrough')
    }
  }

  for (const handler of handlers) {
    const handlerKnown = known.has(handler.handlerPc)
    if (!handlerKnown) continue
    for (const block of blocks) {
      if (block.offset >= handler.endPc) continue
      if (block.endOffset < handler.startPc) continue
      block.edges.push({ target: handler.handlerPc, kind: 'exception' })
    }
  }

  if (truncated) {
    for (const block of blocks) block.edges = block.edges.filter((edge) => edge.target < Number.MAX_SAFE_INTEGER)
  }
  void truncated
  return { blocks, truncated }
}

function blockLabel(instruction: Instruction | undefined): string {
  if (instruction === undefined) return '…'
  const operands = instruction.operands === '' ? '' : ` ${instruction.operands}`
  return truncate(`0x${instruction.offset.toString(16)} ${instruction.mnemonic}${operands}`, 56)
}

/**
 * One `flowchart` holding a subgraph per selected method. Mermaid cannot lay
 * out several independent graphs in one block, so the methods share the diagram
 * as subgraphs instead.
 */
export function runControlFlow(scan: AuditScan, args: AuditToolArgs): ModuleReport {
  const report = makeReport('cfg', scan.jarPath, '', COPYRIGHT_NOTICE)
  const wanted = args.className ?? ''
  const maxMethods = 4
  const maxBlocks = args.maxNodes > 0 ? Math.min(args.maxNodes, 120) : 80

  const target = wanted === '' ? undefined : findClass(scan, wanted)
  if (wanted === '' || target === undefined) {
    report.findings.push(
      finding('error', 'CFG_CLASS_NOT_FOUND', wanted === '' ? 'className is required for mode="cfg".' : `class not found in the jar: ${wanted}`, {
        suggestion: 'Run mode="structure" or mode="constants" first to get an exact class name, or pass the simple name.',
      }),
    )
    report.summary = wanted === '' ? 'cfg needs className' : `class not found: ${wanted}`
    return finishReport(report)
  }

  const methods = target.code.methods.filter((method) => method.code !== undefined)
  const filtered = args.method === undefined ? methods : methods.filter((method) => method.name === args.method || methodKey(method.name, method.descriptor).includes(args.method as string))
  const selected = filtered.slice(0, maxMethods)
  if (filtered.length === 0) {
    report.findings.push(
      finding('warning', 'CFG_METHOD_NOT_FOUND', `${target.name} has no method matching "${args.method ?? '*'}" with bytecode.`, {
        suggestion: 'Drop the method filter to graph every method that has code.',
      }),
    )
  }

  const lines: string[] = ['flowchart TD']
  const methodSummaries: FlowMethod[] = []
  const blockRows: string[][] = []
  const edgeRows: string[][] = []
  let anyTruncated = false

  for (let index = 0; index < selected.length; index += 1) {
    const method = selected[index]
    const code = method.code
    if (code === undefined) continue
    const disassembly = disassemble(code, target.code.pool, 4000)
    const built = buildBlocks(disassembly.instructions, code.exceptionTable, maxBlocks)
    if (built.truncated) anyTruncated = true
    const edgeCount = built.blocks.reduce((total, block) => total + block.edges.length, 0)
    const cyclomatic = built.blocks.length === 0 ? 0 : edgeCount - built.blocks.length + 2
    const label = methodKey(method.name, method.descriptor)
    methodSummaries.push({ method: label, blocks: built.blocks.length, edges: edgeCount, cyclomatic, truncated: built.truncated })

    lines.push(`  subgraph m${index}["${index}: ${truncate(label, 48).replace(/"/g, "'")}"]`)
    for (const block of built.blocks) {
      const nodeId = `m${index}_b${block.offset}`
      lines.push(`    ${nodeId}["${blockLabel(block.instructions[0]).replace(/"/g, "'")}"]`)
    }
    for (const block of built.blocks) {
      for (const edge of block.edges) {
        const from = `m${index}_b${block.offset}`
        const to = `m${index}_b${edge.target}`
        if (edge.kind === 'exception') lines.push(`    ${from} -.->|catch| ${to}`)
        else if (edge.kind === 'branch') lines.push(`    ${from} -->|true| ${to}`)
        else if (edge.kind === 'goto') lines.push(`    ${from} ==> ${to}`)
        else lines.push(`    ${from} --> ${to}`)
      }
    }
    lines.push(`    m${index}_exit(("exit"))`)
    for (const block of built.blocks) {
      if (block.exits) lines.push(`    m${index}_b${block.offset} --> m${index}_exit`)
    }
    lines.push('  end')

    for (const block of built.blocks) {
      blockRows.push([
        label,
        `0x${block.offset.toString(16)}`,
        String(block.instructions.length),
        blockLabel(block.instructions[0]),
        block.exits ? 'exit' : block.edges.map((edge) => `0x${edge.target.toString(16)}`).join(' '),
      ])
    }
    for (const block of built.blocks) {
      for (const edge of block.edges) edgeRows.push([label, `0x${block.offset.toString(16)}`, `0x${edge.target.toString(16)}`, edge.kind])
    }
  }

  const methodList = methodSummaries.map((entry) => `${entry.method} (${entry.blocks} blocks, cyclomatic ${entry.cyclomatic})`).join(', ')
  report.summary = `${target.name}: ${selected.length} method(s) graphed — ${methodList === '' ? 'no bytecode' : methodList}`

  for (const entry of methodSummaries) {
    report.findings.push(
      finding('info', 'CFG_METHOD', `${entry.method} — ${entry.blocks} block(s), ${entry.edges} edge(s), cyclomatic complexity ${entry.cyclomatic}`, {
        file: `${target.internalName}.class`,
        suggestion: entry.cyclomatic > 10 ? 'Complexity above 10: split the method before reasoning about its branches.' : undefined,
      }),
    )
  }
  const skipped = methods.length - filtered.length
  if (skipped > 0) report.notes.push(`${skipped} method(s) with bytecode were not graphed (filter or the ${maxMethods}-method cap).`)
  if (anyTruncated) {
    report.findings.push(
      finding('warning', 'CFG_TRUNCATED', `block output was capped at ${maxBlocks} basic blocks per method`, {
        suggestion: 'Raise maxNodes to see the full method.',
      }),
    )
  }
  if (selected.length === 0) {
    report.findings.push(finding('warning', 'CFG_NO_CODE', `${target.name} has no method with a Code attribute (interface, or a packer stripped it).`))
  }

  report.data = {
    className: target.name,
    classFile: `${target.internalName}.class`,
    method: args.method ?? null,
    methods: methodSummaries,
    mermaid: lines.join('\n'),
    tables: [
      { title: 'Basic blocks', headers: ['method', 'block', 'instructions', 'first instruction', 'successors'], rows: blockRows.slice(0, 40) },
      { title: 'Edges', headers: ['method', 'from', 'to', 'kind'], rows: edgeRows.slice(0, 40) },
    ],
  }
  report.notes.push('Arrows: solid = fall-through, `==>` = goto, `-->|true|` = branch taken, `-.->|catch|` = exception handler edge.')
  report.nextSteps.push('Use mode="constants" on a literal you saw here to find every other use of it.')
  return finishReport(report)
}

/* -------------------------------------------------------------------------- */
/* constants — literal tracing                                                */
/* -------------------------------------------------------------------------- */

interface ConstantHit {
  className: string
  method: string
  offset: number
  literal: string
  kind: 'string' | 'number'
}

interface ConstantCaller {
  className: string
  method: string
  at: number
}

export function runConstants(scan: AuditScan, args: AuditToolArgs): ModuleReport {
  const report = makeReport('constants', scan.jarPath, '', COPYRIGHT_NOTICE)
  const value = args.value ?? ''
  if (value === '') {
    report.findings.push(
      finding('error', 'CONSTANT_VALUE_REQUIRED', 'value is required for mode="constants".', {
        suggestion: 'Pass the literal to trace, e.g. value: "minecraft:diamond_sword" or value: "64".',
      }),
    )
    report.summary = 'constants needs a value'
    return finishReport(report)
  }

  const numeric = Number(value)
  const numericWanted = Number.isFinite(numeric) && /^-?\d+$/.test(value.trim())
  const maxHits = 200
  const hits: ConstantHit[] = []
  let scannedMethods = 0
  let hitClasses = 0

  for (const cls of scan.classes) {
    let classHit = false
    for (const method of cls.code.methods) {
      if (method.code === undefined) continue
      if (scannedMethods >= 12_000) break
      scannedMethods += 1
      const disassembly = disassemble(method.code, cls.code.pool, 4000)
      for (const instruction of disassembly.instructions) {
        if (hits.length >= maxHits) break
        const literal = literalOf(instruction)
        if (literal !== undefined) {
          const matched = args.exact ? literal === value : literal.includes(value)
          if (matched) {
            hits.push({ className: cls.name, method: methodKey(method.name, method.descriptor), offset: instruction.offset, literal, kind: 'string' })
            classHit = true
          }
          continue
        }
        if (!numericWanted) continue
        const pushed = pushedNumber(instruction)
        if (pushed === numeric && (args.exact ? true : true)) {
          hits.push({ className: cls.name, method: methodKey(method.name, method.descriptor), offset: instruction.offset, literal: String(pushed), kind: 'number' })
          classHit = true
        }
      }
    }
    if (classHit) hitClasses += 1
  }

  if (hits.length === 0) {
    report.findings.push(
      finding('info', 'CONSTANT_NOT_FOUND', `no ${numericWanted ? 'numeric push' : 'string literal'} matches "${value}"${args.exact ? '' : ' (substring)'} in ${scan.classes.length} class(es).`, {
        suggestion: numericWanted ? 'Numbers are only matched when pushed directly (const/bipush/sipush); computed values need mode="cfg".' : 'Try exact: false for a substring match, or check the literal spelling in mode="strings".',
      }),
    )
    report.summary = `no use of "${value}" found`
    report.data = { value, exact: args.exact, hits: [], callers: [], scannedMethods, classes: scan.classes.length }
    return finishReport(report)
  }

  // Who calls the methods that use the literal — one level, so a literal in a
  // helper still points back at the feature that reached it.
  const callers: ConstantCaller[] = []
  const hitMethods = new Map<string, Set<string>>()
  for (const hit of hits) {
    const simpleMethod = hit.method.slice(0, hit.method.indexOf('('))
    const key = hit.className
    const bucket = hitMethods.get(key) ?? new Set<string>()
    bucket.add(simpleMethod)
    hitMethods.set(key, bucket)
  }
  for (const [className, methodNames] of hitMethods) {
    const ownerInternal = className.split('.').join('/')
    for (const cls of scan.classes) {
      if (callers.length >= 40) break
      const relevant = cls.code.memberRefs.some((ref) => ref.kind !== 'field' && methodNames.has(ref.name) && ref.owner === ownerInternal)
      if (!relevant) continue
      for (const method of cls.code.methods) {
        if (method.code === undefined || callers.length >= 40) continue
        const disassembly = disassemble(method.code, cls.code.pool, 4000)
        for (const instruction of disassembly.instructions) {
          const ref = parseRefComment(instruction.comment)
          if (ref === undefined || ref.kind !== 'method') continue
          if (ref.owner !== ownerInternal || !methodNames.has(ref.name)) continue
          callers.push({ className: cls.name, method: methodKey(method.name, method.descriptor), at: instruction.offset })
          break
        }
      }
    }
  }

  const classList = [...new Set(hits.map((hit) => hit.className))]
  report.summary = `"${value}" appears ${hits.length} time(s) in ${classList.length} class(es); ${callers.length} caller method(s)`
  report.findings.push(
    finding('info', 'CONSTANT_HIT', `${hits.length} use(s) of "${value}" across ${classList.length} class(es)`, {
      suggestion: classList.length > 1 ? 'A literal spread across several classes is usually a protocol key or a registry id — check each owner.' : undefined,
    }),
  )
  if (callers.length === 0) {
    report.findings.push(finding('info', 'CONSTANT_NO_CALLER', 'No calling method was resolved; the literal may only be read by the loader or by reflection.'))
  }
  for (const hit of hits.slice(0, 20)) {
    report.findings.push(
      finding('info', 'CONSTANT_USE', `${hit.className}.${hit.method} @ 0x${hit.offset.toString(16)} — ${hit.literal}`, {
        file: `${hit.className.split('.').join('/')}.class`,
        line: undefined,
      }),
    )
  }

  report.data = {
    value,
    exact: args.exact,
    kind: numericWanted ? 'number' : 'string',
    hits,
    callers,
    scannedMethods,
    tables: [
      {
        title: 'Literal uses',
        headers: ['class', 'method', 'offset', 'literal'],
        rows: hits.slice(0, 20).map((hit) => [hit.className, hit.method, `0x${hit.offset.toString(16)}`, truncate(hit.literal, 48)]),
      },
      {
        title: 'Callers one level up',
        headers: ['class', 'method', 'call offset'],
        rows: callers.slice(0, 20).map((caller) => [caller.className, caller.method, `0x${caller.at.toString(16)}`]),
      },
    ],
  }
  report.notes.push(`Scanned ${scannedMethods} method(s) for literals; a jar that hides literals behind a decryptor will appear empty here (see mode="strings").`)
  report.nextSteps.push('Pass the owning class to mode="cfg" to see the branch that uses the literal.')
  return finishReport(report)
}

/* -------------------------------------------------------------------------- */
/* callchain — class-level call graph, jar boundary included                   */
/* -------------------------------------------------------------------------- */

interface ChainEdge {
  from: string
  to: string
  calls: number
  external: boolean
}

export function runCallChain(scan: AuditScan, args: AuditToolArgs): ModuleReport {
  const report = makeReport('callchain', scan.jarPath, '', COPYRIGHT_NOTICE)
  const fromWanted = args.fromClass ?? args.className ?? ''
  const fromClass = fromWanted === '' ? undefined : findClass(scan, fromWanted)
  if (fromClass === undefined) {
    report.findings.push(
      finding('error', 'CALLCHAIN_SOURCE_NOT_FOUND', fromWanted === '' ? 'fromClass is required for mode="callchain".' : `class not found in the jar: ${fromWanted}`, {
        suggestion: 'Pass fromClass as com.example.Foo (or the simple name); use mode="structure" to list classes.',
      }),
    )
    report.summary = 'callchain needs fromClass'
    return finishReport(report)
  }

  const toClass = args.toClass === undefined ? undefined : findClass(scan, args.toClass)
  if (args.toClass !== undefined && toClass === undefined) {
    report.notes.push(`toClass "${args.toClass}" is not in this jar; treating it as an external target.`)
  }
  const depth = args.depth > 0 ? args.depth : 4
  const maxNodes = args.maxNodes > 0 ? args.maxNodes : 120
  const owned = jarOwnedNames(scan)

  const adjacency = new Map<string, Map<string, ChainEdge>>()
  for (const cls of scan.classes) {
    const bucket = new Map<string, ChainEdge>()
    for (const ref of cls.code.memberRefs) {
      if (ref.kind === 'field') continue
      const target = ref.owner.split('/').join('.')
      if (target === cls.name || target === '') continue
      const edge = bucket.get(target)
      if (edge === undefined) bucket.set(target, { from: cls.name, to: target, calls: 1, external: !owned.has(target) })
      else edge.calls += 1
    }
    adjacency.set(cls.name, bucket)
  }

  // Breadth-first reachability from the source, one hop per level.
  const levels = new Map<string, number>([[fromClass.name, 0]])
  const order: string[] = [fromClass.name]
  const queue: string[] = [fromClass.name]
  const edges: ChainEdge[] = []
  while (queue.length > 0) {
    const current = queue.shift() as string
    const level = levels.get(current) ?? 0
    if (level >= depth) continue
    const bucket = adjacency.get(current)
    if (bucket === undefined) continue
    for (const edge of bucket.values()) {
      edges.push(edge)
      if (edge.external) continue
      if (levels.has(edge.to)) continue
      if (levels.size >= maxNodes) {
        report.notes.push(`reachability capped at ${maxNodes} classes`)
        continue
      }
      levels.set(edge.to, level + 1)
      order.push(edge.to)
      queue.push(edge.to)
    }
  }

  // Shortest paths to `toClass`, when asked for.
  const paths: string[][] = []
  if (toClass !== undefined) {
    const previous = new Map<string, string>()
    const seen = new Set<string>([fromClass.name])
    const walk: string[] = [fromClass.name]
    while (walk.length > 0 && paths.length < 5) {
      const current = walk.shift() as string
      if (paths.length >= 5) break
      const bucket = adjacency.get(current)
      if (bucket === undefined) continue
      for (const edge of bucket.values()) {
        if (edge.external || seen.has(edge.to)) continue
        seen.add(edge.to)
        previous.set(edge.to, current)
        if (edge.to === toClass.name) {
          const path: string[] = [edge.to]
          let cursor = current
          while (cursor !== fromClass.name) {
            path.unshift(cursor)
            const step = previous.get(cursor)
            if (step === undefined) break
            cursor = step
          }
          path.unshift(fromClass.name)
          paths.push(path)
          continue
        }
        walk.push(edge.to)
      }
    }
  }

  const boundary = [...new Map(edges.filter((edge) => edge.external).map((edge) => [edge.to, edge])).values()]
  const externalGroups = new Map<string, number>()
  for (const edge of boundary) {
    const prefix = edge.to.split('.').slice(0, 2).join('.')
    externalGroups.set(prefix, (externalGroups.get(prefix) ?? 0) + 1)
  }

  const mermaidNodes = order.slice(0, 40)
  const mermaidLines: string[] = ['flowchart LR']
  for (const name of mermaidNodes) {
    const short = name.split('.').slice(-2).join('.')
    mermaidLines.push(`  n${mermaidNodes.indexOf(name)}["${short}"]`)
  }
  for (const edge of edges.slice(0, 80)) {
    if (edge.external) continue
    const fromIndex = mermaidNodes.indexOf(edge.from)
    const toIndex = mermaidNodes.indexOf(edge.to)
    if (fromIndex < 0 || toIndex < 0) continue
    mermaidLines.push(`  n${fromIndex} -->|${edge.calls}| n${toIndex}`)
  }
  const externals = boundary.slice(0, 8)
  for (let index = 0; index < externals.length; index += 1) {
    const edge = externals[index]
    const fromIndex = mermaidNodes.indexOf(edge.from)
    if (fromIndex < 0) continue
    mermaidLines.push(`  x${index}["${edge.to.split('.').slice(-2).join('.')} ▸ external"]`)
    mermaidLines.push(`  n${fromIndex} -.-> x${index}`)
  }

  const reachable = order.length
  report.summary = `${fromClass.name}: ${reachable} reachable class(es) within ${depth} hop(s), ${edges.length} call edge(s), ${boundary.length} crossing(s) out of the jar${toClass === undefined ? '' : `, ${paths.length} path(s) to ${toClass.name}`}`

  if (toClass !== undefined && paths.length === 0) {
    report.findings.push(
      finding('warning', 'CALLCHAIN_NOT_FOUND', `no call path from ${fromClass.name} to ${toClass.name} within ${depth} hop(s).`, {
        suggestion: 'Raise depth, or the link is through an interface the jar only implements — check the interface instead.',
      }),
    )
  }
  if (toClass !== undefined && paths.length > 0) {
    report.findings.push(finding('info', 'CALLCHAIN_FOUND', `${paths.length} path(s) from ${fromClass.name} to ${toClass.name}: ${paths.map((path) => path.map((name) => name.split('.').pop()).join(' → ')).join(' | ')}`))
  }
  if (boundary.length > 0) {
    const summary = [...externalGroups.entries()].sort((left, right) => right[1] - left[1]).slice(0, 6).map(([prefix, count]) => `${prefix} (${count})`).join(', ')
    report.findings.push(
      finding('info', 'CALLCHAIN_BOUNDARY', `${boundary.length} call target(s) live outside this jar: ${summary}`, {
        suggestion: 'Calls into another mod are the ones that break on a version bump — check their descriptors first.',
      }),
    )
  }
  if (reachable >= maxNodes) report.findings.push(finding('warning', 'CALLCHAIN_TRUNCATED', `reachability capped at ${maxNodes} classes`))

  report.data = {
    fromClass: fromClass.name,
    toClass: toClass?.name ?? null,
    depth,
    reachable,
    edges: edges.length,
    boundary: boundary.map((edge) => ({ from: edge.from, to: edge.to, calls: edge.calls })),
    externalGroups: [...externalGroups.entries()].sort((left, right) => right[1] - left[1]).map(([prefix, count]) => ({ prefix, count })),
    paths,
    mermaid: mermaidLines.join('\n'),
    tables: [
      { title: 'Paths', headers: ['#', 'path'], rows: paths.map((path, index) => [String(index + 1), path.join(' → ')]) },
      {
        title: 'Leaves the jar',
        headers: ['from', 'to', 'calls'],
        rows: boundary.slice(0, 20).map((edge) => [edge.from, edge.to, String(edge.calls)]),
      },
    ],
  }
  report.notes.push('Edges are class-level: a `calls` count is the number of distinct member references, not dynamic invocations.')
  report.nextSteps.push('Feed a class from the "Leaves the jar" table into mode="mixin-conflict" when a version bump breaks it.')
  return finishReport(report)
}