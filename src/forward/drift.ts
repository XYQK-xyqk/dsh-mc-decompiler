/**
 * `config-drift` — compare the config keys the code declares with the ones a
 * sample TOML (or a docs table) advertises.
 *
 * Config drift does not crash anything; it makes users report bugs that are
 * really "the documented default is not the real default". Three shapes of drift
 * are checked: a key declared in code but absent from the sample, a key the
 * sample keeps but the code deleted, and a default/range/type that disagrees.
 */

import { join } from 'node:path'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { walkFiles } from '../toolkit/javasource.js'
import type { ForwardToolArgs } from './schema.js'
import { pathExists, readTextFileSafe } from './util.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

interface CodeKey {
  path: string
  type: 'boolean' | 'int' | 'double' | 'string' | 'enum' | 'unknown'
  defaultValue: string
  min?: number
  max?: number
  comment?: string
  file: string
  line: number
}

interface SampleKey {
  path: string
  value: string
  range?: { min: number; max: number }
  line: number
}

const PUSH = /\.\s*push\s*\(\s*"([^"]+)"\s*\)/g
const POP = /\.\s*pop\s*\(\s*\)/g
const COMMENT = /\.\s*comment\s*\(\s*"((?:[^"\\]|\\.)*)"(?:\s*,\s*"((?:[^"\\]|\\.)*)")*\s*\)/g
const DEFINE_RANGE = /\.\s*defineInRange\s*\(\s*"([^"]+)"\s*,\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*([^)]+?)\s*\)/g
const DEFINE = /\.\s*define\s*\(\s*"([^"]+)"\s*,\s*([^)]+?)\s*\)/g
const DEFINE_ENUM = /\.\s*defineEnum\s*\(\s*"([^"]+)"\s*,\s*([^,]+?)\s*\)/g

function literalValue(raw: string): { type: CodeKey['type']; value: string } {
  const trimmed = raw.trim()
  if (/^(true|false)$/i.test(trimmed)) return { type: 'boolean', value: trimmed.toLowerCase() }
  if (/-?\d+[dDfF]$/.test(trimmed)) return { type: 'double', value: trimmed.replace(/[dDfF]$/, '').trim() }
  if (/-?\d+\.\d+/.test(trimmed)) return { type: 'double', value: trimmed }
  if (/^-?\d+$/.test(trimmed)) return { type: 'int', value: trimmed }
  const quoted = /^"((?:[^"\\]|\\.)*)"$/.exec(trimmed)
  if (quoted !== null) return { type: 'string', value: quoted[1] }
  return { type: 'unknown', value: trimmed }
}

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

/** Walk the source and collect every key the builder defines, with its section path. */
export function parseCodeConfig(text: string, file: string): CodeKey[] {
  const sections: string[] = []
  const events: Array<{ index: number; kind: 'push' | 'pop'; value?: string }> = []
  for (const pattern of [PUSH]) {
    pattern.lastIndex = 0
    let match = pattern.exec(text)
    while (match !== null) {
      events.push({ index: match.index, kind: 'push', value: match[1] })
      match = pattern.exec(text)
    }
  }
  POP.lastIndex = 0
  let popMatch = POP.exec(text)
  while (popMatch !== null) {
    events.push({ index: popMatch.index, kind: 'pop' })
    popMatch = POP.exec(text)
  }
  events.sort((left, right) => left.index - right.index)

  const comments = new Map<number, string>()
  COMMENT.lastIndex = 0
  let commentMatch = COMMENT.exec(text)
  while (commentMatch !== null) {
    comments.set(commentMatch.index, commentMatch[1].replace(/\\"/g, '"'))
    commentMatch = COMMENT.exec(text)
  }

  const keys: CodeKey[] = []
  const definitions: Array<{ index: number; name: string; build: (path: string) => CodeKey }> = []

  DEFINE_RANGE.lastIndex = 0
  let rangeMatch = DEFINE_RANGE.exec(text)
  while (rangeMatch !== null) {
    const captured = rangeMatch
    const literal = literalValue(captured[2])
    definitions.push({
      index: captured.index,
      name: captured[1],
      build: (path: string) => ({
        path,
        type: literal.type === 'int' || literal.type === 'double' ? literal.type : 'int',
        defaultValue: literal.value,
        min: Number(captured[3]),
        max: Number(captured[4]),
        file,
        line: lineAt(text, captured.index),
      }),
    })
    rangeMatch = DEFINE_RANGE.exec(text)
  }
  DEFINE.lastIndex = 0
  let defineMatch = DEFINE.exec(text)
  while (defineMatch !== null) {
    const captured = defineMatch
    if (!/defineInRange/.test(text.slice(Math.max(0, captured.index - 12), captured.index))) {
      const literal = literalValue(captured[2])
      definitions.push({
        index: captured.index,
        name: captured[1],
        build: (path: string) => ({
          path,
          type: literal.type,
          defaultValue: literal.value,
          file,
          line: lineAt(text, captured.index),
        }),
      })
    }
    defineMatch = DEFINE.exec(text)
  }
  DEFINE_ENUM.lastIndex = 0
  let enumMatch = DEFINE_ENUM.exec(text)
  while (enumMatch !== null) {
    const captured = enumMatch
    const literal = literalValue(captured[2])
    definitions.push({
      index: captured.index,
      name: captured[1],
      build: (path: string) => ({
        path,
        type: 'enum',
        defaultValue: literal.value,
        file,
        line: lineAt(text, captured.index),
      }),
    })
    enumMatch = DEFINE_ENUM.exec(text)
  }

  definitions.sort((left, right) => left.index - right.index)
  const cursor = { events: 0 }
  for (const definition of definitions) {
    while (cursor.events < events.length && events[cursor.events].index < definition.index) {
      const event = events[cursor.events]
      if (event.kind === 'push' && event.value !== undefined) sections.push(event.value)
      else sections.pop()
      cursor.events += 1
    }
    const path = [...sections, definition.name].join('.')
    const key = definition.build(path)
    const nearestComment = [...comments.entries()].filter(([index]) => index < definition.index).pop()
    if (nearestComment !== undefined) key.comment = nearestComment[1]
    keys.push(key)
  }
  return keys
}

/** Forge-style TOML sample: `[general]` sections, `key = value`, `# Range: 1 ~ 64`. */
export function parseSampleToml(text: string): SampleKey[] {
  const keys: SampleKey[] = []
  const sections: string[] = []
  const lines = text.split('\n')
  let pendingRange: { min: number; max: number } | undefined
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim()
    if (line === '') continue
    if (line.startsWith('#')) {
      const range = /#\s*Range:\s*(-?\d+(?:\.\d+)?)\s*~\s*(-?\d+(?:\.\d+)?)/.exec(line)
      pendingRange = range === null ? undefined : { min: Number(range[1]), max: Number(range[2]) }
      continue
    }
    const section = /^\[([^\]]+)\]$/.exec(line)
    if (section !== null) {
      sections.length = 0
      sections.push(...section[1].split('.'))
      pendingRange = undefined
      continue
    }
    const entry = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line)
    if (entry === null) continue
    const rawValue = entry[2].replace(/\s+#.*$/, '').trim()
    keys.push({
      path: [...sections, entry[1]].join('.'),
      value: rawValue.replace(/^"(.*)"$/, '$1'),
      range: pendingRange,
      line: index + 1,
    })
    pendingRange = undefined
  }
  return keys
}

/** Docs tables: `| \`general.maxItems\` | 64 | ... |`. */
export function parseSampleMarkdown(text: string): SampleKey[] {
  const keys: SampleKey[] = []
  const lines = text.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line.trim().startsWith('|')) continue
    const cells = line.split('|').map((cell) => cell.trim()).filter((cell) => cell !== '')
    if (cells.length < 2) continue
    const keyCell = /^`?([a-z][\w.-]*(?:\.[\w-]+)+)`?$/.exec(cells[0])
    if (keyCell === null) continue
    keys.push({ path: keyCell[1], value: cells[1].replace(/`/g, ''), line: index + 1 })
  }
  return keys
}

function sameValue(left: string, right: string): boolean {
  const normalize = (value: string): string => value.trim().replace(/^"(.*)"$/, '$1').replace(/[dDfF]$/, '').toLowerCase()
  return normalize(left) === normalize(right)
}

function typeOfSample(value: string): CodeKey['type'] {
  const trimmed = value.trim()
  if (/^(true|false)$/i.test(trimmed)) return 'boolean'
  if (/^-?\d+$/.test(trimmed)) return 'int'
  if (/^-?\d*\.\d+$/.test(trimmed)) return 'double'
  if (trimmed.startsWith('"') || /^[a-z_][\w-]*$/i.test(trimmed)) return 'string'
  return 'unknown'
}

async function findConfigSources(root: string, maxFiles: number, signal?: AbortSignal): Promise<string[]> {
  const files = await walkFiles(
    root,
    (relative) => relative.endsWith('.java') && !/[\\/]build[\\/]/.test(relative),
    { maxFiles, signal },
  )
  const matches: string[] = []
  for (const relative of files) {
    if (!/config/i.test(relative)) continue
    const normalized = relative.split('\\').join('/')
    const text = await readTextFileSafe(join(root, relative))
    if (text === null) continue
    if (/\bdefineInRange\s*\(|\bdefine\s*\(|\bdefineEnum\s*\(/.test(text)) matches.push(normalized)
  }
  return matches
}

async function findSample(root: string, signal?: AbortSignal): Promise<string | undefined> {
  const candidates = [
    'config/demo-common.toml',
    'run/config/demo-common.toml',
    'docs/config.md',
    'docs/CONFIG.md',
    'CONFIG.md',
  ]
  for (const candidate of candidates) {
    const absolute = join(root, candidate)
    if (await pathExists(absolute)) return absolute
  }
  const tomls = await walkFiles(root, (relative) => /\.toml$/.test(relative), { maxFiles: 400, signal })
  const configToml = tomls.find((relative) => /config/i.test(relative))
  return configToml === undefined ? undefined : join(root, configToml)
}

export async function runConfigDrift(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const root = args.root
  const report = makeReport('config-drift', root, '', COPYRIGHT_NOTICE)
  if (signal?.aborted === true) {
    report.notes.push('the call was aborted before the project was scanned')
    report.summary = 'aborted before scanning'
    return finishReport(report)
  }
  const maxFiles = args.maxFiles ?? 20_000

  const sources = args.configPath !== undefined && args.configPath !== ''
    ? [args.configPath.split('\\').join('/')]
    : await findConfigSources(root, maxFiles, signal)

  if (sources.length === 0) {
    report.findings.push(
      finding('error', 'CONFIG_NO_DEFINITIONS', 'no config class found: nothing under the project defines a config key.', {
        suggestion: 'Point configPath at the class that builds the spec, or generate one with mode="config".',
      }),
    )
    report.summary = 'no config definitions found'
    return finishReport(report)
  }

  const codeKeys: CodeKey[] = []
  for (const relative of sources) {
    const text = await readTextFileSafe(join(root, relative))
    if (text === null) {
      report.findings.push(finding('warning', 'CONFIG_SOURCE_UNREADABLE', `cannot read config source ${relative}`))
      continue
    }
    codeKeys.push(...parseCodeConfig(text, relative))
  }
  if (codeKeys.length === 0) {
    report.findings.push(
      finding('error', 'CONFIG_NO_KEYS', `config source(s) ${sources.join(', ')} contain no define/defineInRange call.`, {
        suggestion: 'A spec with no keys is legal but nothing can drift; check the builder chain.',
      }),
    )
    report.summary = 'config sources declare no keys'
    return finishReport(report)
  }

  const sampleAbsolute = args.samplePath !== undefined && args.samplePath !== ''
    ? join(root, args.samplePath)
    : await findSample(root, signal)
  let sampleKeys: SampleKey[] = []
  let sampleFile = ''
  if (sampleAbsolute !== undefined) {
    const text = (await readTextFileSafe(sampleAbsolute)) ?? ''
    sampleFile = sampleAbsolute.startsWith(root) ? sampleAbsolute.slice(root.length + 1).split('\\').join('/') : sampleAbsolute
    if (text === '') {
      report.findings.push(finding('warning', 'CONFIG_SAMPLE_EMPTY', `sample file is empty or unreadable: ${sampleFile}`))
    } else if (/^\s*\|/m.test(text)) {
      sampleKeys = parseSampleMarkdown(text)
    } else {
      sampleKeys = parseSampleToml(text)
    }
  }

  if (sampleAbsolute === undefined || sampleKeys.length === 0) {
    report.findings.push(
      finding('info', 'CONFIG_NO_SAMPLE', `no usable sample (looked for config/*.toml and docs/config.md); listing ${codeKeys.length} declared key(s) only.`, {
        suggestion: 'Generate a config sample with mode="config" and commit it, then this mode can watch it for drift.',
      }),
    )
    report.summary = `${codeKeys.length} declared key(s), no sample to compare`
    report.data = {
      sources,
      sampleFile: null,
      declared: codeKeys,
      drifted: [],
      tables: [
        {
          title: 'Declared keys',
          headers: ['key', 'type', 'default', 'range', 'file'],
          rows: codeKeys.slice(0, 24).map((key) => [
            key.path,
            key.type,
            key.defaultValue,
            key.min === undefined ? '' : `${key.min}..${key.max}`,
            `${key.file}:${key.line}`,
          ]),
        },
      ],
    }
    return finishReport(report)
  }

  const sampleByPath = new Map(sampleKeys.map((key) => [key.path, key]))
  const codeByPath = new Map(codeKeys.map((key) => [key.path, key]))
  const drifted: Array<{ path: string; kind: string; declared: string; sample: string }> = []

  for (const key of codeKeys) {
    const sample = sampleByPath.get(key.path)
    if (sample === undefined) {
      const near = sampleKeys.find((candidate) => candidate.path.endsWith(`.${key.path.split('.').pop()}`) || candidate.path === key.path.split('.').pop())
      report.findings.push(
        finding('warning', 'CONFIG_KEY_UNDOCUMENTED', `${key.path} is declared in code but missing from ${sampleFile}${near === undefined ? '' : ` (did you mean ${near.path}?)`}`, {
          file: key.file,
          line: key.line,
          suggestion: 'Add the key to the sample so users can see the default.',
        }),
      )
      continue
    }
    const driftedTypes = typeOfSample(sample.value) !== key.type && key.type !== 'unknown' && key.type !== 'enum'
    if (driftedTypes) {
      drifted.push({ path: key.path, kind: 'type', declared: key.type, sample: sample.value })
      report.findings.push(
        finding('error', 'CONFIG_TYPE_DRIFT', `${key.path}: code declares ${key.type}, sample has "${sample.value}"`, { file: key.file, line: key.line }),
      )
      continue
    }
    if (!sameValue(key.defaultValue, sample.value)) {
      drifted.push({ path: key.path, kind: 'default', declared: key.defaultValue, sample: sample.value })
      report.findings.push(
        finding('warning', 'CONFIG_DEFAULT_DRIFT', `${key.path}: code default is ${key.defaultValue}, sample says ${sample.value}`, {
          file: key.file,
          line: key.line,
          suggestion: 'Users copy the sample; a stale default is reported as a bug.',
        }),
      )
    }
    if (key.min !== undefined && key.max !== undefined && sample.range !== undefined) {
      if (key.min !== sample.range.min || key.max !== sample.range.max) {
        drifted.push({ path: key.path, kind: 'range', declared: `${key.min}..${key.max}`, sample: `${sample.range.min}..${sample.range.max}` })
        report.findings.push(
          finding('warning', 'CONFIG_RANGE_DRIFT', `${key.path}: code range ${key.min}..${key.max}, sample range ${sample.range.min}..${sample.range.max}`, { file: key.file, line: key.line }),
        )
      }
    }
  }

  for (const sample of sampleKeys) {
    if (codeByPath.has(sample.path)) continue
    report.findings.push(
      finding('error', 'CONFIG_KEY_STALE', `${sample.path} is in ${sampleFile}:${sample.line} but the code no longer declares it`, {
        file: sampleFile,
        line: sample.line,
        suggestion: 'Delete the key from the sample, or restore the declaration.',
      }),
    )
  }

  const undocumented = codeKeys.length - [...codeByPath.keys()].filter((path) => sampleByPath.has(path)).length
  report.summary = `${codeKeys.length} declared key(s) vs ${sampleKeys.length} in ${sampleFile}: ${drifted.length} value drift(s), ${undocumented} undocumented, ${sampleKeys.length - [...sampleByPath.keys()].filter((path) => codeByPath.has(path)).length} stale`
  if (drifted.length === 0 && undocumented === 0) {
    report.findings.push(finding('info', 'CONFIG_IN_SYNC', 'every declared key appears in the sample with the same default, type and range'))
  }

  report.data = {
    sources,
    sampleFile,
    declared: codeKeys,
    sample: sampleKeys,
    drifted,
    tables: [
      {
        title: 'Drift',
        headers: ['key', 'kind', 'code', 'sample'],
        rows: drifted.slice(0, 24).map((entry) => [entry.path, entry.kind, entry.declared, entry.sample]),
      },
      {
        title: 'Keys',
        headers: ['key', 'type', 'code default', 'sample value'],
        rows: codeKeys.slice(0, 24).map((key) => [key.path, key.type, key.defaultValue, sampleByPath.get(key.path)?.value ?? '—']),
      },
    ],
  }
  report.notes.push('The sample is treated as the contract: it is what users read, so drift is reported from the code outward.')
  report.nextSteps.push('Regenerate the sample with mode="config" (dryRun first) once the declarations are final.')
  return finishReport(report)
}