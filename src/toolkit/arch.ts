/**
 * Package architecture report: who depends on whom, which packages are tangled
 * into a cycle, and which classes have grown into the god class everyone is
 * afraid of.
 *
 * Java has no header-level dependency map, so the graph is derived from imports:
 * an import that resolves to a project package becomes an edge, everything else
 * is counted as an external dependency (reported, not drawn).
 */

import path from 'node:path'

import { parseJava, readTextFile, walkFiles } from './javasource.js'
import type { Finding } from './types.js'

export interface ArchOptions {
  root: string
  maxFiles?: number
  signal?: AbortSignal
  /** Also report classes above this many lines as GOD_CLASS (0 disables). */
  godClassLines?: number
}

export interface ArchResult {
  packages: Array<{ name: string; classes: number; lines: number }>
  edges: Array<{ from: string; to: string; weight: number }>
  cycles: string[][]
  topClasses: Array<{ className: string; file: string; lines: number }>
  external: Array<{ prefix: string; imports: number }>
  mermaid: string
  findings: Finding[]
  warnings: string[]
}

function normalize(relative: string): string {
  return relative.split(path.sep).join('/')
}

function nodeId(packageName: string): string {
  return `p${packageName.replace(/[^A-Za-z0-9]/g, '_')}`
}

/** Tarjan strongly-connected components, iterative so deep graphs cannot overflow. */
function stronglyConnected(nodes: string[], edges: Map<string, Set<string>>): string[][] {
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const components: string[][] = []
  let counter = 0

  const visit = (start: string): void => {
    type Frame = { node: string; edges: string[]; cursor: number }
    const work: Frame[] = [{ node: start, edges: [...(edges.get(start) ?? [])], cursor: 0 }]
    index.set(start, counter)
    low.set(start, counter)
    counter += 1
    stack.push(start)
    onStack.add(start)

    while (work.length > 0) {
      const frame = work[work.length - 1] as Frame
      if (frame.cursor < frame.edges.length) {
        const next = frame.edges[frame.cursor] as string
        frame.cursor += 1
        if (!index.has(next)) {
          index.set(next, counter)
          low.set(next, counter)
          counter += 1
          stack.push(next)
          onStack.add(next)
          work.push({ node: next, edges: [...(edges.get(next) ?? [])], cursor: 0 })
        } else if (onStack.has(next)) {
          low.set(frame.node, Math.min(low.get(frame.node) ?? 0, index.get(next) ?? 0))
        }
        continue
      }
      work.pop()
      const parent = work[work.length - 1]
      if (parent !== undefined) {
        low.set(parent.node, Math.min(low.get(parent.node) ?? 0, low.get(frame.node) ?? 0))
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: string[] = []
        for (;;) {
          const popped = stack.pop() as string
          onStack.delete(popped)
          component.push(popped)
          if (popped === frame.node) break
        }
        components.push(component)
      }
    }
  }

  for (const node of nodes) if (!index.has(node)) visit(node)
  return components
}

/** Build the report. */
export async function analyzeArchitecture(options: ArchOptions): Promise<ArchResult> {
  const findings: Finding[] = []
  const warnings: string[] = []
  const walkOptions = { maxFiles: options.maxFiles, signal: options.signal }
  const javaFiles = await walkFiles(options.root, (relative) => /\.java$/i.test(relative), walkOptions)

  const packages = new Map<string, { classes: number; lines: number }>()
  const classes = new Map<string, { packageName: string; file: string; lines: number }>()
  const classImports = new Map<string, string[]>()

  for (const relativeRaw of javaFiles) {
    const relative = normalize(relativeRaw)
    const text = await readTextFile(path.join(options.root, relativeRaw))
    if (text === undefined) continue
    const parsed = parseJava(relative, text)
    const simple = relative.split('/').pop()?.replace(/\.java$/i, '') ?? ''
    const fullName = parsed.packageName === '' ? simple : `${parsed.packageName}.${simple}`
    const lines = text.split(/\r?\n/).length
    classes.set(fullName, { packageName: parsed.packageName, file: relative, lines })
    classImports.set(relative, parsed.imports.map((entry) => entry.path))
    const bucket = packages.get(parsed.packageName) ?? { classes: 0, lines: 0 }
    bucket.classes += 1
    bucket.lines += lines
    packages.set(parsed.packageName, bucket)
  }

  if (javaFiles.length === 0) {
    findings.push({
      severity: 'error',
      code: 'NO_SOURCES',
      message: 'No .java files were found; there is nothing to draw',
      suggestion: 'Point root at the mod project directory (the one containing src/main/java).',
    })
    return { packages: [], edges: [], cycles: [], topClasses: [], external: [], mermaid: '', findings, warnings }
  }

  const packageNames = [...packages.keys()].sort()
  const packageSet = new Set(packageNames)
  const edges = new Map<string, Set<string>>()
  const weights = new Map<string, number>()
  const external = new Map<string, number>()

  /** Longest project package that is a prefix of `candidate`. */
  const resolvePackage = (candidate: string): string | undefined => {
    if (packageSet.has(candidate)) return candidate
    let best: string | undefined
    for (const name of packageNames) {
      if (candidate.startsWith(`${name}.`) && (best === undefined || name.length > best.length)) best = name
    }
    if (best !== undefined) return best
    const classEntry = classes.get(candidate)
    if (classEntry !== undefined) return classEntry.packageName
    return undefined
  }

  for (const [relative, imports] of classImports) {
    const entry = [...classes.entries()].find(([, value]) => value.file === relative)
    if (entry === undefined) continue
    const from = entry[1].packageName
    for (const raw of imports) {
      if (raw.endsWith('.*')) {
        const target = resolvePackage(raw.slice(0, -2))
        if (target !== undefined) {
          if (target !== from) {
            const set = edges.get(from) ?? new Set<string>()
            set.add(target)
            edges.set(from, set)
            weights.set(`${from}\u0000${target}`, (weights.get(`${from}\u0000${target}`) ?? 0) + 1)
          }
          continue
        }
      }
      const target = resolvePackage(raw)
      if (target !== undefined) {
        if (target === from) continue
        const set = edges.get(from) ?? new Set<string>()
        set.add(target)
        edges.set(from, set)
        weights.set(`${from}\u0000${target}`, (weights.get(`${from}\u0000${target}`) ?? 0) + 1)
        continue
      }
      const prefix = raw.split('.').slice(0, 2).join('.')
      external.set(prefix, (external.get(prefix) ?? 0) + 1)
    }
  }

  const edgeList: ArchResult['edges'] = []
  for (const [from, targets] of [...edges.entries()].sort((left, right) => left[0].localeCompare(right[0]))) {
    for (const to of [...targets].sort()) {
      edgeList.push({ from, to, weight: weights.get(`${from}\u0000${to}`) ?? 1 })
    }
  }

  /* Cycles: a package graph with no cycle draws as a clean DAG. */
  const components = stronglyConnected(packageNames, edges)
  const cycles = components.filter((component) => component.length > 1).map((component) => component.sort())
  for (const cycle of cycles) {
    findings.push({
      severity: 'warning',
      code: 'PACKAGE_CYCLE',
      message: `${cycle.length} packages import each other: ${cycle.join(' <-> ')}`,
      suggestion: 'Move the shared types into a package both sides may depend on, or invert one edge through an interface.',
    })
  }

  const topClasses = [...classes.entries()]
    .map(([className, value]) => ({ className, file: value.file, lines: value.lines }))
    .sort((left, right) => right.lines - left.lines || left.className.localeCompare(right.className))
    .slice(0, 15)

  const godClassLines = options.godClassLines ?? 600
  if (godClassLines > 0) {
    for (const entry of topClasses) {
      if (entry.lines < godClassLines) break
      findings.push({
        file: entry.file,
        severity: 'info',
        code: 'GOD_CLASS',
        message: `${entry.className} is ${entry.lines} lines long`,
        suggestion: 'Split it along the seams its methods already imply; long files hide duplicated logic.',
      })
    }
  }

  const lines = ['graph LR']
  for (const name of packageNames) {
    const bucket = packages.get(name) ?? { classes: 0, lines: 0 }
    const label = name === '' ? '(default package)' : name
    lines.push(`  ${nodeId(name)}["${label} (${bucket.classes})"]`)
  }
  for (const edge of edgeList) {
    lines.push(`  ${nodeId(edge.from)} -->|${edge.weight}| ${nodeId(edge.to)}`)
  }

  if (peaks(edges) === 0) warnings.push('No package imports another project package: the mod is a single flat package.')
  if (external.size > 0) {
    warnings.push(`External imports were not drawn: ${[...external.entries()].sort((left, right) => right[1] - left[1]).slice(0, 5).map(([prefix, count]) => `${prefix} (${count})`).join(', ')}`)
  }
  if (cycles.length > 0) warnings.push(`${cycles.length} package cycle(s) found; Gradle compiles them, but they make the module impossible to split.`)

  return {
    packages: packageNames.map((name) => ({ name, classes: packages.get(name)?.classes ?? 0, lines: packages.get(name)?.lines ?? 0 })),
    edges: edgeList,
    cycles,
    topClasses,
    external: [...external.entries()].sort((left, right) => right[1] - left[1]).map(([prefix, imports]) => ({ prefix, imports })),
    mermaid: lines.join('\n'),
    findings,
    warnings,
  }
}

function peaks(edges: Map<string, Set<string>>): number {
  let total = 0
  for (const targets of edges.values()) total += targets.size
  return total
}
