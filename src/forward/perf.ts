/**
 * `perf-scan` — the stutter bugs a static reader can actually see.
 *
 * A profiler tells you which frame was slow. This tells you which line *will* be
 * slow, from four shapes that are almost always mistakes:
 *
 *   1. blocking IO reached from a tick / render path
 *   2. a tick handler with no interval guard (it runs 20 times a second forever)
 *   3. a world query inside a loop (one query per block, per tick)
 *   4. allocation or logging inside a loop
 *
 * The scan is line-based with a small brace stack: it knows which method a line
 * belongs to and whether that line is inside a loop. It does not do type
 * resolution, so a method named `tick` on a POJO is reported too — the finding
 * says which context triggered it, so a false positive is one glance away.
 */

import { join } from 'node:path'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { normalizeSlashes, readTextFileSafe } from './util.js'
import { walkFiles } from '../toolkit/javasource.js'
import type { ForwardToolArgs } from './schema.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

const HOT_METHOD = /(?:^|_)(?:tick|render|update|draw|frame|animate|onTick|onRender|onUpdate)/i
const HOT_CLASS = /(?:Tick|Render|Update|Frame|Animation|Hud|Overlay|Particle)/i

interface Rule {
  id: string
  severity: ModuleFinding['severity']
  pattern: RegExp
  message: string
  fix: string
  /** Only report when the line is inside a loop. */
  inLoop?: boolean
  /** Only report from a hot path (tick/render method or class). */
  hot?: boolean
  /** Only report outside a hot path (e.g. sleep belongs nowhere, but is worse here). */
  anyContext?: boolean
}

const RULES: readonly Rule[] = [
  {
    id: 'PERF_MAIN_THREAD_IO',
    severity: 'error',
    pattern: /\b(?:Files\.(?:readAllBytes|readString|write|writeString|newInputStream|newOutputStream|copy|list)|new\s+File(?:Input|Output)Stream|new\s+File(?:Reader|Writer)|new\s+BufferedReader|ImageIO\.read|Scanner\s*\()/,
    message: 'blocking file IO reached from a tick/render path',
    fix: 'Move the read into an async task and hand the result back on the main thread; a single disk stall freezes the whole server tick.',
    hot: true,
  },
  {
    id: 'PERF_REDUNDANT_TICK',
    severity: 'warning',
    pattern: /@(?:SubscribeEvent|EventHandler)\b/,
    message: 'tick handler without an interval guard',
    fix: 'Guard the body with `if (level.getGameTime() % 20 != 0) return;` (or a packet/event) so the work runs once a second, not 20 times.',
    hot: true,
  },
  {
    id: 'PERF_QUERY_IN_LOOP',
    severity: 'error',
    pattern: /\b(?:getBlockState|getBlockEntity|getEntitiesOfClass|getEntitiesWithinAABB|getNearestPlayer|getChunk|getBiome|hasBlockState)\s*\(/,
    message: 'world query inside a loop',
    fix: 'Hoist the query out of the loop, or query once around a bounding box (getEntitiesOfClass with an AABB) instead of per-block lookups.',
    inLoop: true,
  },
  {
    id: 'PERF_ALLOC_IN_LOOP',
    severity: 'info',
    pattern: /\bnew\s+(?:ArrayList|HashMap|HashSet|StringBuilder|StringBuffer|Object\[\])\s*[<(]|\.stream\s*\(\s*\)/,
    message: 'allocation inside a loop',
    fix: 'Reuse a scratch buffer owned by the caller, or size the collection once outside the loop.',
    inLoop: true,
  },
  {
    id: 'PERF_LOG_IN_LOOP',
    severity: 'warning',
    pattern: /\b(?:LOGGER|logger|LogManager\.getLogger)\s*\.\s*(?:info|warn|debug|error)\s*\(|System\.(?:out|err)\.println\s*\(/,
    message: 'logging inside a loop',
    fix: 'Log once with a count after the loop: a log line per iteration is both a disk write and a string allocation per tick.',
    inLoop: true,
  },
  {
    id: 'PERF_BLOCKING_SLEEP',
    severity: 'error',
    pattern: /\bThread\.sleep\s*\(/,
    message: 'Thread.sleep on the game thread',
    fix: 'Never sleep on the server thread: schedule the continuation (ServerTickEvent counting, or a CompletableFuture).',
  },
  {
    id: 'PERF_SYNC_CHUNK_LOAD',
    severity: 'warning',
    pattern: /\.getChunk\s*\(\s*[^,()]+,\s*[^,()]+\s*\)/,
    message: 'two-argument getChunk may force a chunk load',
    fix: 'Use getChunkSource().getChunkNow(x, z) when "only if loaded" is what you mean; loading chunks in a tick path causes the classic walk-stutter.',
  },
  {
    id: 'PERF_STRING_FORMAT_IN_LOOP',
    severity: 'info',
    pattern: /\bString\.(?:format|join)\s*\(|\+\s*"|"\s*\+/,
    message: 'string building inside a loop',
    fix: 'Accumulate into a StringBuilder declared outside the loop, or use a translatable component built once.',
    inLoop: true,
  },
]

interface Hit {
  file: string
  line: number
  rule: Rule
  method: string
  className: string
  inLoop: boolean
  hot: boolean
  text: string
}

const METHOD_START = /^\s*(?:(?:public|protected|private|static|final|synchronized|abstract|default|native)\s+)*(?:<[^>]+>\s+)?[\w$.<>\[\], ?]+\s+([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*(?:throws [\w.,\s]+)?\{/
const CLASS_START = /\b(?:class|record|enum|interface)\s+([A-Za-z_$][\w$]*)/

export interface MethodContext {
  name: string
  className: string
  depth: number
}

/**
 * Walk one file and collect rule hits.
 *
 * Exported because the tests assert on the context tracker: a wrong method name
 * makes every "hot path" verdict wrong, so it is worth testing on its own.
 */
export function scanFile(relative: string, text: string): Hit[] {
  const hits: Hit[] = []
  const lines = text.split('\n')
  let depth = 0
  let className = ''
  let method: MethodContext | undefined
  let loopDepth: number | undefined

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const trimmed = line.trim()
    const classMatch = CLASS_START.exec(line)
    if (classMatch !== null && !trimmed.startsWith('//') && !trimmed.startsWith('*')) className = classMatch[1] ?? className

    const opens = countChar(line, '{')
    const closes = countChar(line, '}')
    const depthAfter = depth + opens - closes

    const declaration = METHOD_START.exec(line)
    if (declaration !== null && !trimmed.startsWith('//') && !trimmed.startsWith('*') && !/\bnew\b/.test(trimmed)) {
      method = { name: declaration[1] ?? '', className, depth }
    }

    const loopStart = /^\s*(?:for|while|do)\s*\(|\.forEach\s*\(|\.stream\s*\(\s*\)/.test(line)
    if (loopStart) loopDepth = depth

    const inLoop = loopDepth !== undefined && depth >= (loopDepth ?? 0)
    const hot = method !== undefined && (HOT_METHOD.test(method.name) || HOT_CLASS.test(method.className))
    const context = trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed === ''

    if (!context) {
      for (const rule of RULES) {
        rule.pattern.lastIndex = 0
        if (!rule.pattern.test(line)) continue
        if (rule.inLoop === true && !inLoop) continue
        if (rule.hot === true && !hot) continue
        hits.push({ file: relative, line: index + 1, rule, method: method?.name ?? '<class body>', className, inLoop, hot, text: trimmed })
      }
    }

    depth = depthAfter
    if (method !== undefined && depth <= method.depth) method = undefined
    if (loopDepth !== undefined && depth < loopDepth) loopDepth = undefined
  }
  return hits
}

function countChar(text: string, character: string): number {
  let total = 0
  for (const candidate of text) if (candidate === character) total += 1
  return total
}

export function gradeFor(score: number): string {
  if (score >= 90) return 'A'
  if (score >= 75) return 'B'
  if (score >= 60) return 'C'
  if (score >= 40) return 'D'
  return 'F'
}

export async function runPerfScan(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const root = args.root
  const report = makeReport('perf-scan', root, '', COPYRIGHT_NOTICE)
  const files = (await walkFiles(root, (relative) => relative.endsWith('.java') && !/[\\/](?:build|out|target)[\\/]/.test(relative) && !/[\\/]src[\\/]test[\\/]/.test(relative), { maxFiles: args.maxFiles, signal })).map(normalizeSlashes)
  if (files.length === 0) {
    report.findings.push(finding('error', 'PERF_NO_SOURCES', 'no main Java source under this root', { suggestion: 'Point root at the mod project that contains src/main/java.' }))
    report.summary = 'no sources'
    report.data = { files: 0, hits: 0, score: 100, grade: 'A', tables: [] }
    return finishReport(report)
  }

  const allHits: Hit[] = []
  for (const relative of files) {
    if (signal?.aborted === true) break
    if (args.className !== undefined && !relative.includes(args.className)) continue
    const text = await readTextFileSafe(join(root, relative))
    if (text === null) continue
    allHits.push(...scanFile(relative, text))
  }

  const penalty = allHits.reduce((total, hit) => total + (hit.rule.severity === 'error' ? 12 : hit.rule.severity === 'warning' ? 5 : 1), 0)
  const score = Math.max(0, 100 - penalty)
  const grade = gradeFor(score)

  const byRule = new Map<string, number>()
  for (const hit of allHits) byRule.set(hit.rule.id, (byRule.get(hit.rule.id) ?? 0) + 1)

  for (const hit of allHits.slice(0, 24)) {
    report.findings.push(finding(hit.rule.severity, hit.rule.id, `${hit.rule.message} — ${hit.className}.${hit.method} at ${hit.file}:${hit.line}`, {
      file: hit.file,
      line: hit.line,
      suggestion: hit.rule.fix,
    }))
  }
  if (allHits.length === 0) {
    report.findings.push(finding('info', 'PERF_CLEAN', `no hot-path pattern across ${files.length} file(s)`, {
      suggestion: 'Static scanning cannot see algorithmic cost: profile before assuming a tick handler is free.',
    }))
  }

  const hotMethods = [...new Set(allHits.map((hit) => `${hit.className}.${hit.method}`))].slice(0, 12)
  report.summary = `${allHits.length} hot-path risk(s) in ${files.length} file(s), score ${score} (${grade})`
  report.data = {
    files: files.length,
    hits: allHits.length,
    score,
    grade,
    byRule: Object.fromEntries([...byRule.entries()].sort((left, right) => right[1] - left[1])),
    hotMethods,
    tables: [
      { title: 'Risk by rule', headers: ['rule', 'severity', 'hits'], rows: [...byRule.entries()].slice(0, 10).map(([id, count]) => [id, RULES.find((rule) => rule.id === id)?.severity ?? '', String(count)]) },
      { title: 'Worst spots', headers: ['file:line', 'method', 'in loop'], rows: allHits.slice(0, 10).map((hit) => [`${hit.file}:${hit.line}`, `${hit.className}.${hit.method}`, hit.inLoop ? 'yes' : 'no']) },
    ],
  }
  report.nextSteps.push('Fix error-severity hits first: they are the ones that show up as a stutter you can feel, not a number in a profile.')
  report.nextSteps.push('PERF_REDUNDANT_TICK is a shape, not proof: check whether the handler already returns early on a game-time modulo.')
  report.nextSteps.push('Confirm with a profiler (Spark) after fixing — a static scan cannot see an O(n²) loop that touches nothing it recognises.')
  return finishReport(report)
}