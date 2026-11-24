/**
 * `version-diff` — compare two decompiled trees at the signature level.
 *
 * Text-level diffing of decompiled output is noise: variable numbering shifts,
 * comments move, a whole file reflows if one line changes. What decides whether
 * a mod still loads is the public surface — classes, methods, fields, their
 * descriptors and visibility. This mode extracts that surface from both trees
 * and reports only changes that can break a caller.
 */

import { join } from 'node:path'
import { readFile } from 'node:fs/promises'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { walkFiles } from '../toolkit/javasource.js'
import type { BridgeToolArgs } from './schema.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

interface Member {
  name: string
  kind: 'method' | 'field' | 'constructor'
  signature: string
  visibility: 'public' | 'protected' | 'package' | 'private'
  static: boolean
  line: number
}

interface TypeApi {
  name: string
  file: string
  kind: string
  members: Map<string, Member>
}

interface TreeApi {
  root: string
  files: number
  types: Map<string, TypeApi>
}

const TYPE_DECL = /\b(class|interface|enum|record|@interface)\s+([A-Za-z_$][\w$]*)/
const MEMBER = /^[ \t]*(?:@[\w.]+(?:\([^)]*\))?[ \t]*)*(?:(public|protected|private)[ \t]+)?(?:(static)[ \t]+)?(?:(final)[ \t]+)?(?:(synchronized)[ \t]+)?(?:(abstract)[ \t]+)?(?:(native)[ \t]+)?([\w$.[\]<>?, ]+?)[ \t]+([A-Za-z_$][\w$]*)[ \t]*(\(([^)]*)\))?[ \t]*([{;=])/gm

function visibilityOf(raw: string | undefined): Member['visibility'] {
  if (raw === 'public') return 'public'
  if (raw === 'protected') return 'protected'
  if (raw === 'private') return 'private'
  return 'package'
}

function cleanParams(params: string): string {
  if (params.trim() === '') return ''
  return params
    .split(',')
    .map((param) => {
      const trimmed = param.trim().replace(/@[\w.]+(\([^)]*\))?\s*/g, '')
      const parts = trimmed.split(/\s+/)
      const type = parts.length > 1 ? parts.slice(0, -1).join(' ') : trimmed
      return type.replace(/\bfinal\b/g, '').trim()
    })
    .join(',')
}

/**
 * Read one tree's public surface. Package-private and private members are
 * recorded too: a change from public to private is one of the breaking edits
 * this mode exists to catch, so the before/after pair must both be visible.
 */
async function extractApi(root: string, maxFiles: number, signal?: AbortSignal): Promise<TreeApi> {
  const files = await walkFiles(root, (relative) => relative.endsWith('.java') && !/[\\/]build[\\/]/.test(relative), { maxFiles, signal })
  const types = new Map<string, TypeApi>()
  for (const relative of files) {
    if (signal?.aborted === true) throw new Error('aborted')
    const normalized = relative.split('\\').join('/')
    let text: string
    try {
      text = await readFile(join(root, relative), 'utf8')
    } catch {
      continue
    }
    const packageMatch = /^\s*package\s+([\w.]+)\s*;/m.exec(text)
    const packageName = packageMatch?.[1] ?? ''
    const typeMatch = TYPE_DECL.exec(text)
    if (typeMatch === null) continue
    const simple = typeMatch[2]
    const fullName = packageName === '' ? simple : `${packageName}.${simple}`
    const api: TypeApi = { name: fullName, file: normalized, kind: typeMatch[1], members: new Map() }

    MEMBER.lastIndex = 0
    let member = MEMBER.exec(text)
    while (member !== null) {
      const [, rawVisibility, rawStatic, , , , , rawType, name, parens, params, tail] = member
      const type = rawType.trim()
      if (/^(return|new|else|case|throw|import|package)$/.test(type)) {
        member = MEMBER.exec(text)
        continue
      }
      const line = text.slice(0, member.index).split('\n').length
      if (parens !== undefined && tail === '{') {
        const isConstructor = name === simple
        const signature = isConstructor ? `${simple}(${cleanParams(params ?? '')})` : `${name}(${cleanParams(params ?? '')}):${type}`
        const key = `${isConstructor ? 'ctor' : 'method'}:${name}:${signature}`
        api.members.set(key, {
          name,
          kind: isConstructor ? 'constructor' : 'method',
          signature,
          visibility: visibilityOf(rawVisibility),
          static: rawStatic !== undefined,
          line,
        })
      } else if (tail === ';' || tail === '=') {
        if (name === simple) {
          member = MEMBER.exec(text)
          continue
        }
        const signature = `${name}:${type}`
        api.members.set(`field:${name}:${signature}`, {
          name,
          kind: 'field',
          signature,
          visibility: visibilityOf(rawVisibility),
          static: rawStatic !== undefined,
          line,
        })
      }
      member = MEMBER.exec(text)
    }
    types.set(fullName, api)
  }
  return { root, files: files.length, types }
}

function isBreaking(member: Member): boolean {
  return member.visibility === 'public' || member.visibility === 'protected'
}

interface Change {
  kind: string
  type: string
  member: string
  detail: string
  severity: ModuleFinding['severity']
}

/** Shape every exit path shares, so a caller can read `data.compatibility` unconditionally. */
function emptyDiffData(older: string, newer: string): Record<string, unknown> {
  return {
    older,
    newer,
    compatibility: 'compatible' as const,
    counts: { breaking: 0, review: 0, additive: 0, total: 0 },
    addedTypes: [],
    removedTypes: [],
    changes: [],
    tables: [],
  }
}

export async function runVersionDiff(args: BridgeToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const olderRoot = args.sourceDir ?? ''
  const newerRoot = args.libraryDir ?? args.root
  const report = makeReport('version-diff', olderRoot === '' ? args.root : olderRoot, '', COPYRIGHT_NOTICE)

  if (olderRoot === '') {
    report.findings.push(
      finding('error', 'DIFF_NO_BASELINE', 'version-diff needs sourceDir: the older decompiled tree to compare from.', {
        suggestion: 'Decompile the old version first (decompile_mc_mod_jar), then pass that output directory as sourceDir.',
      }),
    )
    report.summary = 'version-diff needs a baseline tree'
    report.data = emptyDiffData(olderRoot, newerRoot)
    return finishReport(report)
  }

  if (signal?.aborted === true) {
    report.notes.push('the call was aborted before either tree was read')
    report.summary = 'aborted before scanning'
    report.data = emptyDiffData(olderRoot, newerRoot)
    return finishReport(report)
  }

  const maxFiles = args.maxFiles ?? 20_000
  const older = await extractApi(olderRoot, maxFiles, signal)
  const newer = await extractApi(newerRoot, maxFiles, signal)

  if (older.types.size === 0 || newer.types.size === 0) {
    const empty = older.types.size === 0 ? olderRoot : newerRoot
    report.findings.push(
      finding('error', 'DIFF_NO_SOURCES', `no Java type found under ${empty}`, {
        suggestion: 'Point sourceDir/libraryDir at decompiled output directories (files named *.java).',
      }),
    )
    report.summary = 'one side has no sources'
    report.data = emptyDiffData(olderRoot, newerRoot)
    return finishReport(report)
  }

  const changes: Change[] = []
  const olderNames = new Set(older.types.keys())
  const newerNames = new Set(newer.types.keys())

  for (const name of olderNames) {
    if (newerNames.has(name)) continue
    const api = older.types.get(name) as TypeApi
    changes.push({ kind: 'CLASS_REMOVED', type: name, member: '', detail: `${api.kind} removed`, severity: 'error' })
  }
  for (const name of newerNames) {
    if (olderNames.has(name)) continue
    const api = newer.types.get(name) as TypeApi
    changes.push({ kind: 'CLASS_ADDED', type: name, member: '', detail: `${api.kind} added`, severity: 'info' })
  }

  for (const [name, newerApi] of newer.types) {
    const olderApi = older.types.get(name)
    if (olderApi === undefined) continue

    const olderMembers = new Map<string, Member>()
    for (const member of olderApi.members.values()) {
      olderMembers.set(`${member.kind}:${member.name}`, member)
    }
    const newerMembers = new Map<string, Member>()
    for (const member of newerApi.members.values()) {
      newerMembers.set(`${member.kind}:${member.name}`, member)
    }

    for (const [key, before] of olderMembers) {
      const after = newerMembers.get(key)
      if (after === undefined) {
        const severity: ModuleFinding['severity'] = isBreaking(before) ? 'error' : 'warning'
        changes.push({
          kind: before.kind === 'field' ? 'FIELD_REMOVED' : 'METHOD_REMOVED',
          type: name,
          member: before.signature,
          detail: `${before.visibility} ${before.kind} removed`,
          severity,
        })
        continue
      }
      if (before.signature !== after.signature) {
        const severity: ModuleFinding['severity'] = isBreaking(before) ? 'error' : 'info'
        changes.push({
          kind: before.kind === 'field' ? 'FIELD_TYPE_CHANGED' : 'METHOD_SIGNATURE_CHANGED',
          type: name,
          member: before.signature,
          detail: `now ${after.signature}`,
          severity,
        })
      }
      const rank = { private: 0, package: 1, protected: 2, public: 3 }
      if (rank[after.visibility] < rank[before.visibility]) {
        changes.push({
          kind: 'VISIBILITY_NARROWED',
          type: name,
          member: before.signature,
          detail: `${before.visibility} → ${after.visibility}`,
          severity: before.visibility === 'public' ? 'error' : 'info',
        })
      }
      if (before.static !== after.static) {
        changes.push({
          kind: 'STATIC_CHANGED',
          type: name,
          member: before.signature,
          detail: `${before.static ? 'static' : 'instance'} → ${after.static ? 'static' : 'instance'}`,
          severity: 'error',
        })
      }
    }
    for (const [key, after] of newerMembers) {
      if (olderMembers.has(key)) continue
      changes.push({
        kind: after.kind === 'field' ? 'FIELD_ADDED' : 'METHOD_ADDED',
        type: name,
        member: after.signature,
        detail: `${after.visibility} ${after.kind} added`,
        severity: 'info',
      })
    }
  }

  const breaking = changes.filter((change) => change.severity === 'error')
  const warnings = changes.filter((change) => change.severity === 'warning')
  const informational = changes.filter((change) => change.severity === 'info')
  const compatibility = breaking.length > 0 ? 'breaking' : warnings.length > 0 ? 'review' : 'compatible'

  report.summary = `${older.types.size} → ${newer.types.size} type(s): ${breaking.length} breaking, ${warnings.length} review, ${informational.length} additive — ${compatibility}`
  report.findings.push(
    finding(
      compatibility === 'breaking' ? 'error' : 'info',
      compatibility === 'breaking' ? 'DIFF_BREAKING' : 'DIFF_COMPATIBLE',
      `${compatibility}: ${breaking.length} breaking change(s), ${warnings.length} review item(s), ${informational.length} additive change(s)`,
      {
        suggestion: compatibility === 'breaking'
          ? 'Every public member listed below is called by someone; the mod that calls it will fail with NoSuchMethodError.'
          : undefined,
      },
    ),
  )
  for (const change of changes.filter((entry) => entry.severity !== 'info').slice(0, 16)) {
    report.findings.push(
      finding(change.severity, change.kind, `${change.type}${change.member === '' ? '' : `#${change.member}`} — ${change.detail}`, {
        file: older.types.get(change.type)?.file,
        line: older.types.get(change.type)?.members.size === 0 ? undefined : undefined,
      }),
    )
  }
  if (changes.length === 0) {
    report.findings.push(finding('info', 'DIFF_IDENTICAL', 'the two trees expose exactly the same signature surface'))
  }
  const addedTypeNames = changes.filter((change) => change.kind === 'CLASS_ADDED').map((change) => change.type)
  const removedTypeNames = changes.filter((change) => change.kind === 'CLASS_REMOVED').map((change) => change.type)
  if (removedTypeNames.length > 0) report.notes.push(`${removedTypeNames.length} type(s) disappeared; per-type member details are only reported for types present on both sides.`)

  report.data = {
    older: { root: olderRoot, files: older.files, types: older.types.size },
    newer: { root: newerRoot, files: newer.files, types: newer.types.size },
    compatibility,
    counts: { breaking: breaking.length, review: warnings.length, additive: informational.length, total: changes.length },
    addedTypes: addedTypeNames,
    removedTypes: removedTypeNames,
    changes,
    tables: [
      {
        title: 'Changes',
        headers: ['kind', 'type', 'member', 'detail'],
        rows: changes.slice(0, 24).map((change) => [change.kind, change.type, change.member, change.detail]),
      },
    ],
  }
  report.notes.push('Signature level only: method bodies, comments and local variable names are ignored by design, so a re-decompiled tree compares clean.')
  report.nextSteps.push('For a method that changed, decompile the new version and read its body; this mode tells you which one, not how.')
  return finishReport(report)
}