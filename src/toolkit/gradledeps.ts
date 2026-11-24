/**
 * Gradle dependency tree → Mermaid graph.
 *
 * The input is the plain text you get from `./gradlew dependencies` (or a saved
 * `build/reports/...txt`). Parsing it instead of running Gradle keeps the plugin
 * offline and avoids spawning yet another JVM.
 */

export interface GradleDepNode {
  id: string
  label: string
  version?: string
  /** Tree depth: 0 is a configuration header child. */
  depth: number
  /** Raw trailing markers such as `(*)`, `(c)`, `(n)`. */
  markers: string[]
  /** Replaced by another version (`1.0 -> 2.0`). */
  replacedBy?: string
  /** `project :sub` entries. */
  project: boolean
}

export interface GradleDepEdge {
  from: string
  to: string
}

export interface GradleDepReport {
  configurations: string[]
  nodes: GradleDepNode[]
  edges: GradleDepEdge[]
  mermaid: string
  markdown: string
  truncated: boolean
  warnings: string[]
}

export interface GradleDepOptions {
  maxNodes?: number
  /** Only keep these configurations (case-insensitive substring match). */
  includeConfigurations?: string[]
}

interface Frame {
  depth: number
  id: string
}

const CONFIG_LINE = /^([A-Za-z][\w-]*)\s*(?:-\s*.+)?$/
const DEP_LINE = /^([| ]*)(?:[+\\]-{3} )(.*)$/

/** Strip the `(*)` / `(c)` / `(n)` suffixes and the `x -> y` replacement note. */
function splitDetail(raw: string): { label: string; markers: string[]; replacedBy?: string } {
  const markers: string[] = []
  let text = raw.trim()
  for (;;) {
    const match = /\s*\((?:[*cn]|!)\)\s*$/.exec(text)
    if (match === null) break
    markers.unshift(match[0].trim())
    text = text.slice(0, match.index).trim()
  }
  let replacedBy: string | undefined
  const arrow = text.split(/\s+->\s+/)
  if (arrow.length === 2) {
    text = (arrow[0] ?? '').trim()
    replacedBy = (arrow[1] ?? '').trim()
  }
  return { label: text, markers, replacedBy }
}

/** Turn one dependency coordinate into `version` + display label. */
function describeCoordinate(label: string): { version?: string; name: string } {
  if (label.startsWith('project ')) return { name: label.slice('project '.length).trim() }
  const parts = label.split(':')
  if (parts.length >= 3) {
    const version = parts.slice(2).join(':')
    return { version: version === '' ? undefined : version, name: `${parts[0] ?? ''}:${parts[1] ?? ''}` }
  }
  return { name: label }
}

function escapeMermaid(text: string): string {
  return text.replace(/"/g, '&quot;').replace(/[[\]{}()<>|]/g, (character) => `&#${character.charCodeAt(0)};`)
}

/**
 * Parse `gradlew dependencies` output.
 *
 * Unknown lines are skipped (Gradle prints banners, warnings and "No dependencies"
 * placeholders), so a partially captured log still produces a usable graph.
 */
export function parseGradleDependencies(text: string, options: GradleDepOptions = {}): GradleDepReport {
  const maxNodes = options.maxNodes ?? 400
  const include = (options.includeConfigurations ?? []).map((entry) => entry.toLowerCase())
  const warnings: string[] = []
  const nodes: GradleDepNode[] = []
  const edges: GradleDepEdge[] = []
  const configurations: string[] = []
  const seen = new Map<string, string>()
  const stack: Frame[] = []
  let current = ''
  let keep = include.length === 0
  let truncated = false

  const addNode = (label: string, version: string | undefined, depth: number, markers: string[], replacedBy: string | undefined, project: boolean): string => {
    const key = `${label}@${version ?? ''}`
    const existing = seen.get(key)
    if (existing !== undefined) return existing
    const id = `n${nodes.length}`
    nodes.push({ id, label, version, depth, markers, ...(replacedBy === undefined ? {} : { replacedBy }), project })
    seen.set(key, id)
    return id
  }

  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.trim() === '') continue

    if (!/^[| +\\]/.test(rawLine)) {
      const header = CONFIG_LINE.exec(rawLine.trim())
      if (header !== null) {
        current = header[1] ?? ''
        configurations.push(current)
        keep = include.length === 0 || include.some((entry) => current.toLowerCase().includes(entry))
        stack.length = 0
      }
      continue
    }

    if (!keep) continue
    const match = DEP_LINE.exec(rawLine)
    if (match === null) continue

    const prefix = match[1] ?? ''
    const depth = Math.floor(prefix.length / 3)
    const detail = splitDetail(match[2] ?? '')
    if (detail.label === '' || detail.label.startsWith('(')) continue

    if (nodes.length >= maxNodes) {
      truncated = true
      break
    }

    const coordinate = describeCoordinate(detail.label)
    const id = addNode(coordinate.name, coordinate.version, depth, detail.markers, detail.replacedBy, detail.label.startsWith('project '))

    while (stack.length > 0 && (stack[stack.length - 1]?.depth ?? 0) >= depth) stack.pop()
    const parent = stack[stack.length - 1]
    if (parent !== undefined) edges.push({ from: parent.id, to: id })
    stack.push({ depth, id })
  }

  if (nodes.length === 0) warnings.push('No dependency lines were recognised. Pass the output of `./gradlew dependencies` (text form), not the HTML report.')
  if (truncated) warnings.push(`Graph was capped at ${maxNodes} nodes; raise maxNodes to see the rest.`)

  const mermaid = renderMermaid(nodes, edges, current)
  const markdown = [
    '# Gradle dependencies',
    '',
    configurations.length > 0 ? `Configurations: ${configurations.join(', ')}` : 'Configurations: (none detected)',
    '',
    '```mermaid',
    mermaid,
    '```',
    '',
    `Nodes: ${nodes.length} · edges: ${edges.length}${truncated ? ' (truncated)' : ''}`,
  ].join('\n')

  return { configurations, nodes, edges, mermaid, markdown, truncated, warnings }
}

function renderMermaid(nodes: GradleDepNode[], edges: GradleDepEdge[], configuration: string): string {
  const lines: string[] = ['%% gradle dependency graph', 'graph LR']
  for (const node of nodes) {
    const label = node.version === undefined ? node.label : `${node.label}\\n${node.version}`
    const suffix = node.markers.length > 0 ? `\\n${node.markers.join(' ')}` : ''
    lines.push(`  ${node.id}["${escapeMermaid(label)}${escapeMermaid(suffix)}"]`)
  }
  for (const edge of edges) lines.push(`  ${edge.from} --> ${edge.to}`)
  if (edges.length > 0) lines.push(`  %% ${configuration === '' ? 'default' : configuration}`)
  return lines.join('\n')
}

/** Short human summary for reports and next steps. */
export function describeGradleDeps(report: GradleDepReport): string {
  const parts = [`${report.nodes.length} node(s)`, `${report.edges.length} edge(s)`]
  if (report.configurations.length > 0) parts.push(`${report.configurations.length} configuration(s)`)
  if (report.truncated) parts.push('truncated')
  return parts.join(', ')
}
