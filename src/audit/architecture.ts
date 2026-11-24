/**
 * `arch-map` — the shape of a mod jar, at two zoom levels.
 *
 * The toolkit's `arch` mode draws a *source project*: packages, cycles, god
 * classes. This one draws a *compiled jar*, where there are no files, no line
 * counts and often no sources — only classes and the references between them in
 * the constant pool. It folds those references up into a multi-level picture:
 * top-level group → sub-group → class count, with the entry points marked.
 *
 * Mermaid subgraphs nest, which is why the level structure survives the export.
 */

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

function clip(value: string, limit = 48): string {
  const single = value.replace(/\s+/g, ' ').trim()
  return single.length <= limit ? single : `${single.slice(0, limit - 3)}...`
}

export interface ArchGroup {
  id: string
  /** Package prefix this group stands for. */
  prefix: string
  classes: number
  bytes: number
  children: string[]
  parent?: string
}

export interface ArchAnalysis {
  rootPrefix: string
  groups: ArchGroup[]
  edges: Array<{ from: string; to: string; weight: number }>
  entryPoints: string[]
  depth: number
  orphanGroups: string[]
}

const ENTRY_NAME = /(?:^|\.)(?:[A-Za-z0-9_]*(?:Mod|Registry|Initializer|Plugin|Main|Client|Proxy|EntryPoint))$/

function commonPrefix(packages: string[]): string {
  if (packages.length === 0) return ''
  const split = packages.map((name) => name.split('.'))
  const first = split[0]
  const shared: string[] = []
  for (let index = 0; index < first.length; index += 1) {
    const segment = first[index]
    if (split.every((parts) => parts[index] === segment)) shared.push(segment)
    else break
  }
  // Keep at least two segments so a single-package mod still shows a hierarchy.
  if (shared.length >= 2) return shared.join('.')
  return packages.length === 1 ? '' : shared.join('.')
}

export function analyzeArchitectureJar(scan: AuditScan, maxLevels = 2): ArchAnalysis {
  const byName = new Map<string, { name: string; bytes: number; refs: Set<string> }>()
  for (const entry of scan.classes) {
    byName.set(entry.name, { name: entry.name, bytes: entry.bytes, refs: new Set() })
  }
  for (const entry of scan.classes) {
    const record = byName.get(entry.name)
    if (record === undefined) continue
    for (const reference of entry.code.classRefs) {
      const owner = reference.split('/').join('.')
      if (owner !== entry.name && byName.has(owner)) record.refs.add(owner)
    }
    for (const member of entry.code.memberRefs) {
      const owner = member.owner.split('/').join('.')
      if (owner !== entry.name && byName.has(owner)) record.refs.add(owner)
    }
  }

  const packages = [...new Set(scan.classes.map((entry) => parentOf(entry.name)))].filter((name) => name !== '')
  const rootPrefix = commonPrefix(packages)
  const relevant = packages.map((name) => (rootPrefix !== '' && name.startsWith(rootPrefix) ? name.slice(rootPrefix.length).replace(/^\./, '') : name))

  const groupOf = (packageName: string): string[] => {
    const relative = rootPrefix !== '' && packageName.startsWith(rootPrefix) ? packageName.slice(rootPrefix.length).replace(/^\./, '') : packageName
    if (relative === '') return ['<root>']
    const segments = relative.split('.')
    const levels: string[] = []
    for (let index = 1; index <= Math.min(maxLevels, segments.length); index += 1) {
      levels.push([rootPrefix, ...segments.slice(0, index)].filter((part) => part !== '').join('.'))
    }
    return levels.length === 0 ? ['<root>'] : levels
  }

  const groups = new Map<string, ArchGroup>()
  const ensure = (id: string, parent?: string): ArchGroup => {
    const existing = groups.get(id)
    if (existing !== undefined) return existing
    const created: ArchGroup = { id, prefix: id === '<root>' ? rootPrefix : id, classes: 0, bytes: 0, children: [], parent }
    groups.set(id, created)
    if (parent !== undefined) {
      const parentGroup = groups.get(parent)
      if (parentGroup !== undefined && !parentGroup.children.includes(id)) parentGroup.children.push(id)
    }
    return created
  }

  const classGroups = new Map<string, string[]>()
  for (const entry of scan.classes) {
    const packageName = parentOf(entry.name)
    const levels = groupOf(packageName)
    classGroups.set(entry.name, levels)
    for (let index = 0; index < levels.length; index += 1) {
      const group = ensure(levels[index], index === 0 ? undefined : levels[index - 1])
      group.classes += index === levels.length - 1 ? 1 : 0
      group.bytes += index === levels.length - 1 ? entry.bytes : 0
    }
  }

  const edges = new Map<string, number>()
  for (const entry of scan.classes) {
    const source = classGroups.get(entry.name)
    const record = byName.get(entry.name)
    if (source === undefined || record === undefined) continue
    const from = source[source.length - 1]
    for (const target of record.refs) {
      const destination = classGroups.get(target)
      if (destination === undefined) continue
      const to = destination[destination.length - 1]
      if (from === to) continue
      const key = `${from}\u0000${to}`
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
  }

  const edgeList = [...edges.entries()].map(([key, weight]) => {
    const [from, to] = key.split('\u0000')
    return { from, to, weight }
  }).sort((left, right) => right.weight - left.weight)

  const entryPoints = scan.classes
    .filter((entry) => ENTRY_NAME.test(entry.name) || entry.code.methods.some((method) => method.name === 'main' || method.name === 'register' || method.name === 'onInitialize'))
    .map((entry) => entry.name)
    .slice(0, 20)

  const connected = new Set<string>()
  for (const edge of edgeList) {
    connected.add(edge.from)
    connected.add(edge.to)
  }
  const orphanGroups = [...groups.values()].filter((group) => group.children.length === 0 && !connected.has(group.id) && group.classes > 0).map((group) => group.id)

  void relevant
  const depth = Math.max(1, ...[...groups.values()].map((group) => group.id.split('.').length))
  return { rootPrefix, groups: [...groups.values()], edges: edgeList, entryPoints, depth, orphanGroups }
}

function parentOf(className: string): string {
  const dot = className.lastIndexOf('.')
  return dot < 0 ? '' : className.slice(0, dot)
}

function nodeId(id: string): string {
  return `g${id.replace(/[^A-Za-z0-9_]/g, '_')}`
}

export function architectureMermaid(analysis: ArchAnalysis, limit = 40): string {
  const groups = analysis.groups.slice(0, limit)
  const byId = new Map(groups.map((group) => [group.id, group]))
  const lines: string[] = ['flowchart LR']

  const render = (group: ArchGroup, indent: string): void => {
    const children = group.children.filter((child) => byId.has(child))
    if (children.length === 0) {
      lines.push(`${indent}${nodeId(group.id)}["${labelOf(group)}"]`)
      return
    }
    lines.push(`${indent}subgraph ${nodeId(group.id)}["${labelOf(group)}"]`)
    for (const child of children) {
      const nested = byId.get(child)
      if (nested !== undefined) render(nested, `${indent}  `)
    }
    lines.push(`${indent}end`)
  }

  for (const group of groups.filter((candidate) => candidate.parent === undefined)) render(group, '  ')

  for (const edge of analysis.edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue
    lines.push(`  ${nodeId(edge.from)} -->|${edge.weight}| ${nodeId(edge.to)}`)
  }
  return lines.join('\n')
}

function labelOf(group: ArchGroup): string {
  const name = group.id === '<root>' ? (group.prefix === '' ? 'root' : group.prefix) : shortName(group.id)
  return `${name} (${group.classes})`.replace(/"/g, "'")
}

function shortName(id: string): string {
  const segments = id.split('.')
  return segments[segments.length - 1] ?? id
}

export function runArchMap(scan: AuditScan, _args: AuditToolArgs): ModuleReport {
  const analysis = analyzeArchitectureJar(scan)
  const report = makeReport('arch-map', scan.jarPath, '', COPYRIGHT_NOTICE)

  if (scan.classes.length === 0) {
    report.findings.push(finding('error', 'ARCHMAP_NO_CLASSES', 'the jar contains no readable class', {
      suggestion: 'The jar may be encrypted or empty.',
    }))
    report.summary = 'no classes'
    return finishReport(report)
  }

  const topGroups = analysis.groups.filter((group) => group.parent === undefined)
  report.findings.push(finding('info', 'ARCHMAP_SHAPE', `${scan.classes.length} class(es) in ${topGroups.length} top-level group(s), ${analysis.depth} level(s) deep`, {
    suggestion: analysis.rootPrefix === '' ? undefined : `common prefix ${analysis.rootPrefix} is folded away`,
  }))
  for (const group of topGroups.slice(0, 6)) {
    report.findings.push(finding('info', 'ARCHMAP_GROUP', `${group.id} holds ${group.classes} class(es), ${Math.round(group.bytes / 1024)} KiB`, {
      suggestion: group.children.length === 0 ? 'flat package' : `${group.children.length} sub-group(s)`,
    }))
  }
  if (analysis.entryPoints.length > 0) {
    report.findings.push(finding('info', 'ARCHMAP_ENTRY', `${analysis.entryPoints.length} likely entry point(s)`, {
      suggestion: analysis.entryPoints.slice(0, 5).map((name) => clip(name, 40)).join(', '),
    }))
  } else {
    report.findings.push(finding('info', 'ARCHMAP_NO_ENTRY', 'no class looks like an entry point', {
      suggestion: 'No @Mod-like name, no main/register/onInitialize method: this may be a library jar.',
    }))
  }
  for (const orphan of analysis.orphanGroups.slice(0, 4)) {
    report.findings.push(finding('info', 'ARCHMAP_ORPHAN_GROUP', `${orphan} neither calls nor is called`, {
      suggestion: 'Either dead code or reached only by reflection, which a static graph cannot see.',
    }))
  }

  const busiest = analysis.edges.slice(0, 3).map((edge) => `${shortName(edge.from)} → ${shortName(edge.to)} (${edge.weight})`)
  report.summary = `${topGroups.length} top group(s), ${analysis.edges.length} edge(s), ${analysis.depth} level(s)${busiest.length > 0 ? `; busiest ${busiest[0]}` : ''}`
  report.data = {
    rootPrefix: analysis.rootPrefix,
    levels: analysis.depth,
    groups: analysis.groups.length,
    edges: analysis.edges.length,
    entryPoints: analysis.entryPoints.length,
    orphanGroups: analysis.orphanGroups,
    mermaid: architectureMermaid(analysis),
    tables: [
      {
        title: 'Groups',
        headers: ['group', 'classes', 'KiB'],
        rows: analysis.groups
          .filter((group) => group.classes > 0 || group.children.length > 0)
          .sort((left, right) => right.classes - left.classes)
          .slice(0, 12)
          .map((group) => [clip(group.id, 44), String(group.classes), String(Math.round(group.bytes / 1024))]),
      },
      {
        title: 'Heaviest edges',
        headers: ['from', 'to', 'refs'],
        rows: analysis.edges.slice(0, 12).map((edge) => [clip(shortName(edge.from), 30), clip(shortName(edge.to), 30), String(edge.weight)]),
      },
    ],
  }
  report.nextSteps.push('Feed a group with many incoming edges into callchain mode: that is where the jar couples most.')
  report.nextSteps.push('Group labels carry class counts so the picture stays readable after the jar grows.')
  return finishReport(report)
}