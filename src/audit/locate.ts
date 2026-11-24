/**
 * `locate` — turn a failing sample (crash report, log tail, thrown message) back
 * into the classes, methods and literals that produced it.
 *
 * The user arrives with symptoms and a jar. This mode is the reverse of a
 * search: instead of "where is this string", it answers "given this trace,
 * which class in the jar is the culprit". It never runs the mod; it only reads
 * symbols, strings and method names out of the class files.
 */

import { readFile } from 'node:fs/promises'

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

/** `at com.example.Foo.bar(Foo.java:42)` — also the `(Unknown Source)` form. */
const FRAME = /^\s*at\s+([\w$.<>]+)\.([\w$<>]+)\(([^)]*)\)/gm
/** `Caused by: java.lang.NullPointerException: message here` */
const CAUSED_BY = /^\s*(?:Caused by:\s*)?([\w$.]+(?:Exception|Error))\s*:?\s*(.*)$/gm

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'have', 'has', 'was', 'were', 'null', 'true', 'false',
  'class', 'java', 'lang', 'minecraft', 'net', 'com', 'org', 'mod', 'into', 'when', 'while', 'cannot', 'could',
  'should', 'would', 'must', 'than', 'then', 'there', 'their', 'them', 'they', 'been', 'being', 'because',
])

interface Frame {
  className: string
  simpleClass: string
  method: string
  location: string
}

interface Token {
  text: string
  weight: number
}

interface Candidate {
  className: string
  score: number
  reasons: string[]
  methods: string[]
  file: string
}

function tokenize(text: string): Token[] {
  const counts = new Map<string, number>()
  for (const raw of text.toLowerCase().split(/[^a-z0-9_$./-]+/)) {
    const token = raw.replace(/^[./-]+|[./-]+$/g, '')
    if (token.length < 4) continue
    if (STOP_WORDS.has(token)) continue
    if (/^\d+$/.test(token)) continue
    counts.set(token, (counts.get(token) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 40)
    .map(([text, count]) => ({ text, weight: Math.min(count, 3) }))
}

export function parseFrames(sample: string): Frame[] {
  const frames: Frame[] = []
  const seen = new Set<string>()
  FRAME.lastIndex = 0
  let match = FRAME.exec(sample)
  while (match !== null) {
    const className = match[1]
    const key = `${className}.${match[2]}`
    if (!seen.has(key)) {
      seen.add(key)
      frames.push({
        className,
        simpleClass: className.split('.').pop() ?? className,
        method: match[2],
        location: match[3],
      })
    }
    match = FRAME.exec(sample)
  }
  return frames.slice(0, 40)
}

export function parseExceptions(sample: string): Array<{ type: string; message: string }> {
  const found: Array<{ type: string; message: string }> = []
  CAUSED_BY.lastIndex = 0
  let match = CAUSED_BY.exec(sample)
  while (match !== null) {
    const type = match[1]
    if (!found.some((entry) => entry.type === type)) found.push({ type, message: match[2].trim() })
    match = CAUSED_BY.exec(sample)
  }
  return found.slice(0, 8)
}

export async function runLocate(scan: AuditScan, args: AuditToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const report = makeReport('locate', scan.jarPath, '', COPYRIGHT_NOTICE)

  let sample = args.sample ?? ''
  let source = 'sample argument'
  if (sample.trim() === '' && args.samplePath !== undefined && args.samplePath !== '') {
    try {
      sample = await readFile(args.samplePath, 'utf8')
      source = args.samplePath
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      report.findings.push(
        finding('error', 'LOCATE_SAMPLE_UNREADABLE', `cannot read samplePath: ${message}`, {
          suggestion: 'Pass the crash report path directly, or paste the trace into `sample`.',
        }),
      )
      report.summary = 'locate could not read the sample'
      return finishReport(report)
    }
  }
  if (sample.trim() === '') {
    report.findings.push(
      finding('error', 'LOCATE_SAMPLE_REQUIRED', 'locate needs a sample: pass `sample` (trace text) or `samplePath` (file).', {
        suggestion: 'Paste at least the `at …` frames or the exception message; the more context, the sharper the ranking.',
      }),
    )
    report.summary = 'locate needs a sample'
    return finishReport(report)
  }
  if (signal?.aborted === true) throw new Error('aborted')

  const frames = parseFrames(sample)
  const exceptions = parseExceptions(sample)
  const tokens = tokenize(sample)

  const byName = new Map<string, Candidate>()
  for (const cls of scan.classes) {
    const simple = cls.name.split('.').pop() ?? cls.name
    const candidate: Candidate = {
      className: cls.name,
      score: 0,
      reasons: [],
      methods: cls.code.methods.map((method) => method.name),
      file: `${cls.internalName}.class`,
    }
    byName.set(cls.name, candidate)
    void simple
  }

  // 1) stack frames are the strongest signal
  for (const frame of frames) {
    const direct = byName.get(frame.className)
    if (direct !== undefined) {
      direct.score += 50
      direct.reasons.push(`frame: ${frame.method}(${frame.location})`)
      continue
    }
    for (const candidate of byName.values()) {
      const simple = candidate.className.split('.').pop() ?? ''
      if (simple !== frame.simpleClass) continue
      candidate.score += 35
      candidate.reasons.push(`simple name matches frame ${frame.className}`)
    }
  }

  // 2) a method name from the trace that also exists in the class
  for (const frame of frames) {
    for (const candidate of byName.values()) {
      if (!candidate.methods.includes(frame.method)) continue
      const already = candidate.reasons.some((reason) => reason.startsWith('frame:'))
      if (already) continue
      candidate.score += 8
      candidate.reasons.push(`declares ${frame.method}()`)
    }
  }

  // 3) literal overlap between the message and the class's constant strings
  const tokenByText = new Map(tokens.map((token) => [token.text, token.weight]))
  for (const cls of scan.classes) {
    const candidate = byName.get(cls.name)
    if (candidate === undefined) continue
    const hits: string[] = []
    for (const literal of cls.code.strings.slice(0, 400)) {
      const lowered = literal.toLowerCase()
      for (const token of tokens) {
        if (!lowered.includes(token.text)) continue
        hits.push(token.text)
      }
    }
    const unique = [...new Set(hits)].slice(0, 6)
    for (const hit of unique) {
      candidate.score += (tokenByText.get(hit) ?? 1) * 2
    }
    if (unique.length > 0) candidate.reasons.push(`shares literals: ${unique.join(', ')}`)
  }

  const ranked = [...byName.values()].filter((candidate) => candidate.score > 0).sort((left, right) => right.score - left.score).slice(0, 12)

  const resolvedFrames = frames.filter((frame) => byName.has(frame.className)).length
  const outsideFrames = frames.length - resolvedFrames
  report.summary = ranked.length === 0
    ? `no class in the jar matches this sample (${frames.length} frame(s), ${tokens.length} token(s))`
    : `${ranked.length} candidate class(es); top: ${ranked[0].className} (score ${ranked[0].score})`

  if (frames.length === 0 && tokens.length === 0) {
    report.findings.push(
      finding('warning', 'LOCATE_NO_SIGNAL', 'the sample contains no stack frames and no usable words (everything was too short or a stop word).', {
        suggestion: 'Paste the whole `Caused by:` block including the message line.',
      }),
    )
  }
  if (outsideFrames > 0) {
    report.notes.push(`${outsideFrames} stack frame(s) point outside this jar (loader, Minecraft or another mod) — normally the useful part is the first frame that does belong here.`)
  }
  if (ranked.length === 0) {
    report.findings.push(
      finding('error', 'LOCATE_NO_MATCH', 'nothing in the jar matched the sample.', {
        suggestion: 'The failure may come from a dependency, or the jar is obfuscated (check mode="obfuscation" first).',
      }),
    )
  }
  for (const candidate of ranked.slice(0, 6)) {
    report.findings.push(
      finding('info', 'LOCATE_CANDIDATE', `${candidate.className} — score ${candidate.score}; ${candidate.reasons.join('; ')}`, {
        file: candidate.file,
        suggestion: candidate.score >= 50 ? 'This class is on the trace: start with mode="cfg" on its methods.' : undefined,
      }),
    )
  }

  report.data = {
    sampleSource: source,
    sampleChars: sample.length,
    frames,
    exceptions,
    resolvedFrames,
    outsideFrames,
    tokens: tokens.map((token) => token.text),
    candidates: ranked,
    tables: [
      { title: 'Stack frames', headers: ['class', 'method', 'location', 'in jar'], rows: frames.slice(0, 20).map((frame) => [frame.className, frame.method, frame.location, byName.has(frame.className) ? 'yes' : 'no']) },
      { title: 'Candidates', headers: ['class', 'score', 'evidence'], rows: ranked.map((candidate) => [candidate.className, String(candidate.score), candidate.reasons.slice(0, 2).join('; ')]) },
    ],
  }
  report.notes.push('Scoring: frame match 50, simple-name match 35, declared method 8, each shared literal 2× its frequency (capped).')
  report.nextSteps.push('Take the top candidate into mode="callchain" to see who reaches it.')
  return finishReport(report)
}