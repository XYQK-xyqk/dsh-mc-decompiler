/**
 * Class reference graph rendered as Mermaid.
 *
 * Edges come from three places, so the diagram answers "what touches what"
 * even when the source is unreadable: `extends`/`implements` from the class
 * header, and `calls`/`new` from the constant pool. Only classes inside the jar
 * become nodes by default; external references are counted, not drawn, to keep
 * the diagram readable.
 */

import path from 'node:path'
import { writeFile } from 'node:fs/promises'
import { ZipArchive } from './zip.js'
import { readClassCode, type ClassCode } from './code-reader.js'
import { compileFilters } from './filters.js'
import { ensureDir } from '../util/fsx.js'

export type GraphNodeKind = 'class' | 'interface' | 'enum' | 'annotation'
export type GraphEdgeKind = 'extends' | 'implements' | 'calls' | 'creates'

export interface GraphNode {
  id: string
  name: string
  kind: GraphNodeKind
  package: string
}

export interface GraphEdge {
  from: string
  to: string
  kind: GraphEdgeKind
  weight: number
}

export interface GraphReport {
  title: string
  nodes: number
  edges: number
  packages: number
  truncated: boolean
  skippedClasses: number
  mermaidPath?: string
  markdownPath?: string
  /** First part of the diagram, echoed into the tool report. */
  mermaid: string
  warnings: string[]
}

export interface GraphOptions {
  outputDir?: string
  title?: string
  maxNodes?: number
  maxEdges?: number
  includeCalls?: boolean
  exclude?: readonly string[]
  signal?: AbortSignal
  archive?: ZipArchive
}

const ACC_INTERFACE = 0x0200
const ACC_ENUM = 0x4000
const ACC_ANNOTATION = 0x2000

export async function buildClassGraph(jarPath: string, options: GraphOptions = {}): Promise<GraphReport> {
  const filters = compileFilters(options.exclude)
  const maxNodes = options.maxNodes ?? 200
  const maxEdges = options.maxEdges ?? 800
  const includeCalls = options.includeCalls !== false
  const own = options.archive === undefined
  const archive = options.archive ?? (await ZipArchive.open(jarPath, {}))

  const warnings: string[] = []
  const structures: ClassCode[] = []
  let skippedClasses = 0

  try {
    for (const entry of archive.filter((item) => item.name.toLowerCase().endsWith('.class'))) {
      if (options.signal?.aborted === true) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      if (entry.uncompressedSize > 8 * 1024 * 1024) {
        warnings.push(`skipped ${entry.name}: too large`)
        continue
      }
      let structure: ClassCode
      try {
        structure = readClassCode(await archive.read(entry))
      } catch (error) {
        warnings.push(`skipped ${entry.name}: ${(error as Error).message}`)
        continue
      }
      if (filters.matches(entry.name)) continue
      if (structures.length >= maxNodes) {
        skippedClasses += 1
        continue
      }
      structures.push(structure)
    }
  } finally {
    if (own) await archive.close()
  }

  const byName = new Map<string, ClassCode>()
  for (const structure of structures) byName.set(structure.internalName, structure)

  const nodes: GraphNode[] = structures.map((structure, index) => ({
    id: `n${index}`,
    name: structure.name,
    kind: kindOf(structure.access),
    package: structure.name.includes('.') ? structure.name.slice(0, structure.name.lastIndexOf('.')) : '(default)',
  }))
  const idByName = new Map<string, string>()
  structures.forEach((structure, index) => idByName.set(structure.internalName, `n${index}`))

  const edgeCounts = new Map<string, GraphEdge>()
  const addEdge = (from: string, to: string, kind: GraphEdgeKind): void => {
    if (from === to) return
    const key = `${from}|${to}|${kind}`
    const existing = edgeCounts.get(key)
    if (existing !== undefined) {
      existing.weight += 1
      return
    }
    if (edgeCounts.size >= maxEdges) return
    edgeCounts.set(key, { from, to, kind, weight: 1 })
  }

  for (const structure of structures) {
    const from = idByName.get(structure.internalName)
    if (from === undefined) continue
    if (structure.superName !== undefined) {
      const to = idByName.get(structure.superName)
      if (to !== undefined) addEdge(from, to, 'extends')
    }
    for (const iface of structure.interfaces) {
      const to = idByName.get(iface)
      if (to !== undefined) addEdge(from, to, 'implements')
    }
    if (!includeCalls) continue
    for (const ref of structure.memberRefs) {
      const to = idByName.get(ref.owner)
      if (to === undefined) continue
      if (ref.kind === 'method' && ref.name === '<init>') addEdge(from, to, 'creates')
      else addEdge(from, to, 'calls')
    }
  }

  const edges = [...edgeCounts.values()]
  const packages = new Set(nodes.map((node) => node.package)).size
  const title = options.title ?? path.parse(path.basename(jarPath)).name
  const mermaid = renderMermaid(title, nodes, edges)

  const report: GraphReport = {
    title,
    nodes: nodes.length,
    edges: edges.length,
    packages,
    truncated: skippedClasses > 0 || edgeCounts.size >= maxEdges,
    skippedClasses,
    mermaid: mermaid.split('\n').slice(0, 40).join('\n'),
    warnings,
  }

  if (options.outputDir !== undefined) {
    const { mkdir } = await import('node:fs/promises')
    const dir = path.resolve(options.outputDir)
    await ensureDir(dir)
    await mkdir(dir, { recursive: true })
    const base = path.join(dir, `${sanitizeFileName(title)}-graph`)
    await writeFile(`${base}.mmd`, `${mermaid}\n`, 'utf8')
    await writeFile(`${base}.md`, renderMarkdown(title, report, edges, nodes), 'utf8')
    report.mermaidPath = `${base}.mmd`
    report.markdownPath = `${base}.md`
  }

  return report
}

function kindOf(access: number): GraphNodeKind {
  if ((access & ACC_ANNOTATION) !== 0) return 'annotation'
  if ((access & ACC_INTERFACE) !== 0) return 'interface'
  if ((access & ACC_ENUM) !== 0) return 'enum'
  return 'class'
}

export function renderMermaid(title: string, nodes: readonly GraphNode[], edges: readonly GraphEdge[]): string {
  const lines: string[] = [`%% ${title}: class references`, 'graph LR']
  for (const node of nodes) {
    lines.push(`  ${node.id}["${mermaidLabel(node)}"]`)
  }
  const grouped = new Map<GraphEdgeKind, GraphEdge[]>()
  for (const edge of edges) {
    const bucket = grouped.get(edge.kind) ?? []
    bucket.push(edge)
    grouped.set(edge.kind, bucket)
  }
  for (const [kind, bucket] of grouped) {
    for (const edge of bucket) {
      const weight = edge.weight > 1 ? ` ×${edge.weight}` : ''
      lines.push(`  ${edge.from} -->|${kind}${weight}| ${edge.to}`)
    }
  }
  lines.push('  classDef iface fill:#e8f0fe,stroke:#4285f4;')
  const interfaces = nodes.filter((node) => node.kind === 'interface').map((node) => node.id)
  if (interfaces.length > 0) lines.push(`  class ${interfaces.join(',')} iface`)
  return lines.join('\n')
}

function mermaidLabel(node: GraphNode): string {
  const simple = node.name.includes('.') ? node.name.slice(node.name.lastIndexOf('.') + 1) : node.name
  const name = node.name.length > 64 ? `${node.name.slice(0, 61)}...` : node.name
  void simple
  return name.replace(/"/g, "'")
}

function renderMarkdown(title: string, report: GraphReport, edges: readonly GraphEdge[], nodes: readonly GraphNode[]): string {
  const counts = new Map<GraphEdgeKind, number>()
  for (const edge of edges) counts.set(edge.kind, (counts.get(edge.kind) ?? 0) + 1)
  const lines = [
    `# Class reference graph — ${title}`,
    '',
    `- nodes: ${report.nodes}`,
    `- edges: ${report.edges} (${[...counts].map(([kind, count]) => `${kind} ${count}`).join(', ')})`,
    `- packages: ${report.packages}`,
    '',
    '```mermaid',
    renderMermaid(title, nodes, edges),
    '```',
    '',
  ]
  return lines.join('\n')
}

function sanitizeFileName(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]/g, '_') || 'graph'
}

export function describeGraph(report: GraphReport): string {
  return `${report.nodes} node(s), ${report.edges} edge(s), ${report.packages} package(s)`
}
