/**
 * Cross-file rename: one name, every place it appears.
 *
 * The four targets cover what a mod actually renames — a Java type, the package
 * that contains it, a registry id (which fans out into lang keys, asset file
 * names and recipes) and a single translation key. Every run is planned first,
 * conflicts are reported instead of half-applied, and `dryRun` defaults to true
 * because a rename that misses one file still compiles and breaks at runtime.
 */

import { mkdir, rename as moveFile, rm } from 'node:fs/promises'
import path from 'node:path'

import { DecompileError } from '../core/errors.js'
import { readTextFile, walkFiles, writeTextFile } from './javasource.js'
import { scanProject } from './splitmerge.js'
import { buildSymbolIndex, type SymbolIndex, type TypeSymbol } from './symbols.js'
import type { Finding, WrittenFile } from './types.js'

export type RenameKind = 'class' | 'method' | 'field' | 'package' | 'registryId' | 'langKey'

export interface RenameOptions {
  root: string
  kind: RenameKind
  from: string
  to: string
  dryRun: boolean
  maxFiles?: number
  signal?: AbortSignal
}

export interface RenamePatch {
  file: string
  line: number
  before: string
  after: string
  /** Which rule produced the change, shown in the report table. */
  code: string
}

export interface RenameResult {
  kind: RenameKind
  from: string
  to: string
  applied: boolean
  patches: RenamePatch[]
  renames: Array<{ from: string; to: string }>
  writes: WrittenFile[]
  conflicts: Finding[]
  findings: Finding[]
  warnings: string[]
}

const JAVA_IDENTIFIER = /^[A-Za-z_$][\w$]*$/
const PACKAGE_NAME = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/
const RESOURCE_ID = /^[a-z0-9_][a-z0-9_./-]*$/
const LANG_KEY = /^[a-z0-9_.-]+$/

function normalize(relative: string): string {
  return relative.split(path.sep).join('/')
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function validate(kind: RenameKind, from: string, to: string): void {
  if (from === to) {
    throw new DecompileError('E_BAD_ARGUMENT', 'renameFrom and renameTo are identical; nothing would change.')
  }
  const identifier = kind === 'class' || kind === 'method' || kind === 'field'
  const pattern = identifier ? JAVA_IDENTIFIER : kind === 'package' ? PACKAGE_NAME : kind === 'registryId' ? RESOURCE_ID : LANG_KEY
  if (!pattern.test(to)) {
    throw new DecompileError('E_BAD_ARGUMENT', `"${to}" is not a valid ${kind === 'package' ? 'package name' : kind === 'registryId' ? 'resource id' : kind === 'langKey' ? 'translation key' : 'Java identifier'}.`, {
      hint:
        identifier
          ? 'Type and member names are letters, digits, `_` or `$`, and cannot start with a digit.'
          : kind === 'package'
            ? 'Package names are dot-separated lowercase identifiers, e.g. com.example.mymod.machines.'
            : kind === 'registryId'
              ? 'Registry ids are lowercase letters, digits, `_`, `/`, `.` and `-` (Minecraft rejects uppercase).'
              : 'Translation keys are lowercase letters, digits, `_`, `.` and `-`.',
    })
  }
}

/** Rewrite every line matching `pattern`; returns the new text plus patch rows. */
function rewrite(
  text: string,
  file: string,
  code: string,
  pattern: () => RegExp,
  replacement: string,
  patches: RenamePatch[],
): string | undefined {
  const lines = text.split(/\r?\n/)
  let changed = false
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string
    const next = line.replace(pattern(), replacement)
    if (next === line) continue
    lines[index] = next
    changed = true
    if (patches.length < 400) {
      patches.push({
        file,
        line: index + 1,
        before: line.trim().slice(0, 160),
        after: next.trim().slice(0, 160),
        code,
      })
    }
  }
  return changed ? lines.join('\n') : undefined
}

/** Run the rename. */
export async function renameInProject(options: RenameOptions): Promise<RenameResult> {
  const { root, kind, from, to } = options
  validate(kind, from, to)
  if (kind === 'class' || kind === 'method' || kind === 'field') return renameSymbol(options)

  const patches: RenamePatch[] = []
  const findings: Finding[] = []
  const warnings: string[] = []
  const conflicts: Finding[] = []
  const renames: Array<{ from: string; to: string }> = []
  /** original relative path -> rewritten text */
  const edits = new Map<string, string>()
  const walkOptions = { maxFiles: options.maxFiles, signal: options.signal }

  const javaFiles = (await walkFiles(root, (relative) => /\.java$/i.test(relative), walkOptions)).map(normalize)
  const resourceJson = (await walkFiles(
    root,
    (relative) => /\.json$/i.test(relative) && normalize(relative).startsWith('src/main/resources/'),
    walkOptions,
  )).map(normalize)
  const resourceFiles = (await walkFiles(
    root,
    (relative) => /\.(json|png|mcmeta)$/i.test(relative) && /^src\/main\/resources\/(assets|data)\//.test(normalize(relative)),
    walkOptions,
  )).map(normalize)

  const isLangFile = (relative: string): boolean => /\/lang\/[^/]+\.json$/i.test(relative)

  if (kind === 'package') {
    const fromPath = from.split('.').join('/')
    const toPath = to.split('.').join('/')
    const declPattern = (): RegExp => new RegExp(`\\bpackage\\s+${escapeRegExp(from)}(?=[.;])`, 'g')
    const importPattern = (): RegExp => new RegExp(`(\\bimport\\s+(?:static\\s+)?)${escapeRegExp(from)}(?=\\.)`, 'g')
    for (const relative of javaFiles) {
      const text = await readTextFile(path.join(root, relative))
      if (text === undefined) continue
      let next = rewrite(text, relative, 'PACKAGE_DECL', declPattern, `package ${to}`, patches)
      const importChanged = rewrite(next ?? text, relative, 'PACKAGE_IMPORT', importPattern, `$1${to}`, patches)
      if (importChanged !== undefined) next = importChanged
      if (next !== undefined) edits.set(relative, next)
      const marker = `src/main/java/${fromPath}/`
      if (!relative.startsWith(marker)) continue
      const target = `src/main/java/${toPath}/${relative.slice(marker.length)}`
      if ((await readTextFile(path.join(root, target))) !== undefined) {
        conflicts.push({
          file: target,
          severity: 'error',
          code: 'RENAME_CONFLICT',
          message: `${target} already exists; moving the package would overwrite it`,
          suggestion: 'Choose another package name, or delete/merge the destination first.',
        })
        continue
      }
      renames.push({ from: relative, to: target })
    }
  }

  if (kind === 'registryId' || kind === 'langKey') {
    const scan = await scanProject(root, walkOptions)
    const namespaces = new Set<string>(scan.modIds)
    /*
     * Loader metadata is not always where we expect it, but `assets/<namespace>/`
     * is a reliable second source: every id reference points at a namespace folder.
     */
    for (const relative of resourceFiles) {
      const match = /^src\/main\/resources\/assets\/([a-z0-9_]+)\//.exec(relative)
      if (match?.[1] !== undefined) namespaces.add(match[1])
    }
    if (namespaces.size === 0) namespaces.add('minecraft')
    const namespace = [...namespaces].map(escapeRegExp).join('|')

    if (kind === 'registryId') {
      /* A registry id lives in Java literals, `modid:id` references and file names. */
      const literal = (): RegExp => new RegExp(`"${escapeRegExp(from)}"`, 'g')
      const scoped = (): RegExp => new RegExp(`((?:${namespace}):)${escapeRegExp(from)}\\b`, 'g')
      /* Models and blockstates point at an id behind a folder: `modid:item/id`. */
      const resourceRef = (): RegExp => new RegExp(`((?:${namespace}):(?:[a-z0-9_.-]+/)*)${escapeRegExp(from)}\\b`, 'g')
      for (const relative of javaFiles) {
        const text = await readTextFile(path.join(root, relative))
        if (text === undefined) continue
        let next = rewrite(text, relative, 'REGISTRY_ID', literal, `"${to}"`, patches)
        const scopedNext = rewrite(next ?? text, relative, 'REGISTRY_REF', scoped, `$1${to}`, patches)
        if (scopedNext !== undefined) next = scopedNext
        if (next !== undefined) edits.set(relative, next)
      }

      const langKey = (): RegExp => new RegExp(`(\\.)${escapeRegExp(from)}("\\s*:)`, 'g')
      for (const relative of resourceJson) {
        if (!isLangFile(relative)) continue
        const text = await readTextFile(path.join(root, relative))
        if (text === undefined) continue
        const next = rewrite(text, relative, 'LANG_KEY', langKey, `$1${to}$2`, patches)
        if (next !== undefined) edits.set(relative, next)
      }

      /* Asset and data files are named after the id, so they move too. */
      for (const relative of resourceFiles) {
        if (!/\/(models|blockstates|textures|recipe|recipes|loot_tables|advancements)\//.test(relative)) continue
        const base = relative.split('/').pop() ?? ''
        if (!base.startsWith(`${from}.`)) continue
        const target = relative.replace(/[^/]+$/, base.replace(`${from}.`, `${to}.`))
        if ((await readTextFile(path.join(root, target))) !== undefined) {
          conflicts.push({
            file: target,
            severity: 'error',
            code: 'RENAME_CONFLICT',
            message: `${target} already exists; renaming the ${from} asset would overwrite it`,
            suggestion: 'Pick another id, or delete the destination file first.',
          })
          continue
        }
        renames.push({ from: relative, to: target })
      }

      /* Rewrite `modid:from` and `modid:item/from` references inside models, blockstates and recipes. */
      for (const relative of resourceJson) {
        if (isLangFile(relative)) continue
        const text = await readTextFile(path.join(root, relative))
        if (text === undefined) continue
        const next = rewrite(text, relative, 'RESOURCE_REF', resourceRef, `$1${to}`, patches)
        if (next !== undefined) edits.set(relative, next)
      }

      if (scan.registrations.some((registration) => registration.id === to)) {
        conflicts.push({
          severity: 'error',
          code: 'RENAME_CONFLICT',
          message: `Registry id "${to}" is already registered`,
          suggestion: 'Two registrations with one id crash at load time; choose an unused id.',
        })
      }
    } else {
      const keyPattern = (): RegExp => new RegExp(`(")${escapeRegExp(from)}("\\s*:)`, 'g')
      for (const relative of resourceJson) {
        if (!isLangFile(relative)) continue
        const text = await readTextFile(path.join(root, relative))
        if (text === undefined) continue
        if (text.includes(`"${to}"`)) {
          conflicts.push({
            file: relative,
            severity: 'error',
            code: 'RENAME_CONFLICT',
            message: `"${to}" already exists in ${relative}`,
            suggestion: 'Merging two strings silently loses one value; pick a free key or edit the file by hand.',
          })
          continue
        }
        const next = rewrite(text, relative, 'LANG_KEY', keyPattern, `$1${to}$2`, patches)
        if (next !== undefined) edits.set(relative, next)
      }
      const literal = (): RegExp => new RegExp(`"${escapeRegExp(from)}"`, 'g')
      for (const relative of javaFiles) {
        const text = await readTextFile(path.join(root, relative))
        if (text === undefined) continue
        const lines = text.split(/\r?\n/)
        let changed = false
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index] as string
          if (!/\b(?:translatable|translate|getTranslation)\s*\(/.test(line)) continue
          const next = line.replace(literal(), `"${to}"`)
          if (next === line) continue
          lines[index] = next
          changed = true
          if (patches.length < 400) {
            patches.push({ file: relative, line: index + 1, before: line.trim().slice(0, 160), after: next.trim().slice(0, 160), code: 'LANG_KEY' })
          }
        }
        if (changed) edits.set(relative, lines.join('\n'))
      }
    }
  }

  if (patches.length === 0 && renames.length === 0) {
    findings.push({
      severity: 'info',
      code: 'NO_MATCH',
      message: `"${from}" does not appear anywhere a ${kind} rename looks`,
      suggestion: 'Check the spelling and that root points at the project that owns the name.',
    })
  }

  const applied = options.dryRun !== true && conflicts.length === 0
  const writes: WrittenFile[] = []
  const movedFrom = new Set(renames.map((entry) => entry.from))

  if (applied) {
    for (const [relative, text] of edits) {
      if (movedFrom.has(relative)) continue
      const outcome = await writeTextFile(path.join(root, relative), text, { overwrite: true })
      writes.push({ path: relative, bytes: outcome.bytes, action: outcome.action })
    }
    for (const rename of renames) {
      const text = edits.get(rename.from)
      if (text !== undefined) {
        const outcome = await writeTextFile(path.join(root, rename.to), text, { overwrite: true })
        writes.push({ path: rename.to, bytes: outcome.bytes, action: outcome.action })
        await rm(path.join(root, rename.from), { force: true })
        continue
      }
      /* Binary assets only move; reading them as text would corrupt the PNG. */
      await mkdir(path.dirname(path.join(root, rename.to)), { recursive: true })
      await moveFile(path.join(root, rename.from), path.join(root, rename.to))
      writes.push({ path: rename.to, bytes: 0, action: 'updated' })
    }
  } else {
    for (const [relative, text] of edits) {
      if (movedFrom.has(relative)) continue
      writes.push({ path: relative, bytes: Buffer.byteLength(text, 'utf8'), action: 'skipped' })
    }
    for (const rename of renames) writes.push({ path: rename.to, bytes: 0, action: 'skipped' })
  }

  if (conflicts.length > 0) {
    warnings.push(`${conflicts.length} conflict(s) found; nothing was written even though dryRun was false.`)
  }
  if (renames.length > 0) {
    warnings.push(`${renames.length} file(s) move as well: a Java type must live in a file named after it, and assets are named after the registry id.`)
  }
  if (options.dryRun !== false) {
    warnings.push('dryRun is on: this report lists the plan, nothing was written. Pass dryRun: false to apply it.')
  }

  return {
    kind,
    from,
    to,
    applied,
    patches: patches.slice(0, 400),
    renames,
    writes,
    conflicts,
    findings,
    warnings,
  }
}

/** `rewrite`, restricted to one span — a member rename must not leave the class body. */
function rewriteSpan(
  text: string,
  start: number,
  end: number,
  file: string,
  code: string,
  pattern: () => RegExp,
  replacement: string,
  patches: RenamePatch[],
): string | undefined {
  const head = text.slice(0, start)
  const body = text.slice(start, end)
  const tail = text.slice(end)
  const nextBody = body.replace(pattern(), replacement)
  if (nextBody === body) return undefined
  const lineBase = head.split(/\r?\n/).length - 1
  const before = body.split(/\r?\n/)
  const after = nextBody.split(/\r?\n/)
  for (let index = 0; index < before.length; index += 1) {
    const was = before[index] as string
    const now = after[index] ?? ''
    if (was === now) continue
    if (patches.length >= 400) break
    patches.push({
      file,
      line: lineBase + index + 1,
      before: was.trim().slice(0, 160),
      after: now.trim().slice(0, 160),
      code,
    })
  }
  return head + nextBody + tail
}

/** Byte offset where `line` starts (1-based). */
function lineOffset(text: string, line: number): number {
  let offset = 0
  let current = 1
  while (current < line) {
    const next = text.indexOf('\n', offset)
    if (next < 0) return text.length
    offset = next + 1
    current += 1
  }
  return offset
}

/**
 * Rename a member inside its own class body, leaving shadowing parameters alone.
 *
 * Only `this.name`, `.name` and the declaration identifier move; a bare `name`
 * is also moved because a field is usually read as `name`, but matches that fall
 * inside a parameter list carrying the same name are skipped.
 */
function rewriteMemberBody(
  text: string,
  start: number,
  end: number,
  name: string,
  to: string,
  shielded: ReadonlyArray<{ start: number; end: number }>,
  file: string,
  code: string,
  patches: RenamePatch[],
): string | undefined {
  const pattern = new RegExp(`(\\bthis\\s*\\.\\s*|\\b[A-Za-z_$][\\w$]*\\s*\\.\\s*)?\\b${escapeRegExp(name)}\\b`, 'g')
  let out = ''
  let last = 0
  let changed = false
  let match = pattern.exec(text)
  while (match !== null) {
    /* Advance before any branch can `continue`; a skipped match must not re-enter. */
    const at = match.index
    const whole = match[0]
    pattern.lastIndex = at + whole.length
    if (at < start || at + whole.length > end) {
      match = pattern.exec(text)
      continue
    }
    const exposed = whole.startsWith('this') || /\.\s*$/.test(whole)
    const hidden = !exposed && shielded.some((range) => at >= range.start && at < range.end)
    if (hidden) {
      match = pattern.exec(text)
      continue
    }
    const head = whole.slice(0, whole.length - name.length)
    out += text.slice(last, at) + head + to
    last = at + whole.length
    changed = true
    if (patches.length < 400) {
      const line = text.slice(0, at).split('\n').length
      const lineEnd = text.indexOf('\n', at)
      const source = text.slice(text.lastIndexOf('\n', at) + 1, lineEnd < 0 ? text.length : lineEnd + 1)
      patches.push({ file, line, before: source.trim().slice(0, 160), after: `${head}${to}`, code })
    }
    match = pattern.exec(text)
  }
  if (!changed) return undefined
  return out + text.slice(last)
}

/** The type a `class` rename means: one declaration, or the fully qualified name. */
function classTarget(index: SymbolIndex, from: string): TypeSymbol | undefined {
  if (from.includes('.')) {
    const direct = index.types.get(from)
    if (direct !== undefined) return direct
    throw new DecompileError('E_BAD_ARGUMENT', `No type named "${from}" is declared in this project.`, {
      hint: 'Check the package, or pass the simple name when only one type carries it.',
    })
  }
  const rivals = index.bySimpleName.get(from) ?? []
  if (rivals.length > 1) {
    throw new DecompileError('E_BAD_ARGUMENT', `"${from}" names ${rivals.length} types: ${rivals.map((type) => type.fqn).join(', ')}`, {
      hint: 'Pass the fully qualified name as renameFrom, e.g. com.example.util.Helper.',
    })
  }
  return rivals[0]
}

/**
 * Rename a type or a member with the symbol index deciding what a name reaches.
 *
 * Without the index every occurrence of `Helper` moved, including the ones that
 * resolved to another package. Files whose `Helper` is a different class are left
 * alone and listed, because a rename the reviewer cannot see is indistinguishable
 * from a rename that missed a file.
 */
async function renameSymbol(options: RenameOptions): Promise<RenameResult> {
  const { root, kind, from, to } = options
  const patches: RenamePatch[] = []
  const findings: Finding[] = []
  const warnings: string[] = []
  const conflicts: Finding[] = []
  const renames: Array<{ from: string; to: string }> = []
  const edits = new Map<string, string>()
  const walkOptions = { maxFiles: options.maxFiles, signal: options.signal }
  const sources = (await walkFiles(root, (relative) => /\.(java|kt)$/i.test(relative), walkOptions)).map(normalize)
  const index = await buildSymbolIndex(root, walkOptions)

  /** Files that mention the name but resolve it to something else. */
  const elsewhere: string[] = []

  if (kind === 'class') {
    const target = classTarget(index, from)
    const name = target === undefined ? from : target.name
    const pattern = (): RegExp => new RegExp(`\\b${escapeRegExp(name)}\\b`, 'g')
    for (const relative of sources) {
      const text = await readTextFile(path.join(root, relative))
      if (text === undefined) continue
      if (target === undefined) {
        /* Nothing declares the name, so scoping has no ground to stand on. */
        const next = rewrite(text, relative, 'CLASS_REF', pattern, to, patches)
        if (next !== undefined) edits.set(relative, next)
        continue
      }
      const resolution = index.resolve(relative, name)
      if (relative === target.file || resolution.fqn === target.fqn) {
        const next = rewrite(text, relative, 'CLASS_REF', pattern, to, patches)
        if (next !== undefined) edits.set(relative, next)
        continue
      }
      if (text.includes(target.fqn)) {
        /* Written out in full: only the qualified occurrences belong to this type. */
        const qualified = (): RegExp => new RegExp(`\\b${escapeRegExp(target.fqn)}\\b`, 'g')
        const replacement = `${target.fqn.slice(0, target.fqn.lastIndexOf('.'))}.${to}`
        const next = rewrite(text, relative, 'CLASS_QUALIFIED', qualified, replacement, patches)
        if (next !== undefined) edits.set(relative, next)
        continue
      }
      if (pattern().test(text)) elsewhere.push(relative)
    }
    if (target === undefined) {
      warnings.push(`"${from}" is not declared in this project, so every occurrence was rewritten; nothing could be scoped.`)
    }
    if (target !== undefined) {
      const declaration = target.file
      const base = declaration.split('/').pop() ?? ''
      if (base.replace(/\.(java|kt)$/i, '') === name) {
        const target2 = declaration.replace(/[^/]+$/, () => `${to}.${base.split('.').pop() ?? 'java'}`)
        if ((await readTextFile(path.join(root, target2))) !== undefined) {
          conflicts.push({
            file: target2,
            severity: 'error',
            code: 'RENAME_CONFLICT',
            message: `${target2} already exists; renaming ${declaration} would overwrite it`,
            suggestion: 'Pick another name, or move the existing type out of the way first.',
          })
        } else {
          renames.push({ from: declaration, to: target2 })
        }
      }
    }
  } else {
    const dot = from.lastIndexOf('.')
    const ownerWritten = dot > 0 ? from.slice(0, dot) : undefined
    const memberName = dot > 0 ? from.slice(dot + 1) : from
    const wanted = kind === 'method' ? 'method' : 'field'
    let candidates = index.members(memberName).filter((entry) => entry.member.sort === wanted)
    if (ownerWritten === undefined) {
      /* No owner given: every type that declares the name is a candidate. */
    } else {
      const byFqn = index.types.get(ownerWritten)
      if (byFqn !== undefined) {
        candidates = candidates.filter((entry) => entry.owner.fqn === byFqn.fqn)
      } else {
        const bySimple = candidates.filter((entry) => entry.owner.name === ownerWritten)
        if (bySimple.length === 0) {
          throw new DecompileError('E_BAD_ARGUMENT', `No type named "${ownerWritten}" declares a ${wanted} named "${memberName}".`, {
            hint: `Pass renameFrom as Owner.${memberName}, with a type this project declares.`,
          })
        }
        candidates = bySimple
      }
    }
    if (candidates.length > 1) {
      throw new DecompileError(
        'E_BAD_ARGUMENT',
        `"${memberName}" is declared in ${candidates.length} types: ${candidates.map((entry) => entry.owner.fqn).join(', ')}`,
        { hint: `Pass renameFrom as Owner.${memberName}, e.g. ${candidates[0]?.owner.fqn}.${memberName}.` },
      )
    }
    const chosen = candidates[0]
    if (chosen === undefined) {
      findings.push({
        severity: 'info',
        code: 'NO_MATCH',
        message: `No ${wanted} named "${memberName}" is declared in this project`,
        suggestion: 'The symbol index reads declarations; a member that only appears in bytecode cannot be renamed.',
      })
    } else {
      const { owner, member } = chosen
      const ownerText = await readTextFile(path.join(root, owner.file))
      if (ownerText !== undefined) {
        const bodyStart = Math.max(0, owner.bodyStart)
        const bodyEnd = owner.bodyEnd < 0 ? ownerText.length : owner.bodyEnd
        /*
         * A parameter that carries the member's name shadows it, so it keeps its
         * own name: `this.label = label` becomes `this.title = label`, which still
         * assigns the parameter to the field.
         */
        const shielded = owner.members
          .filter((other) => other.sort === 'method' && other.params.includes(memberName))
          .map((other) => ({ start: lineOffset(ownerText, other.line), end: lineOffset(ownerText, other.line + 6) }))
        const next = rewriteMemberBody(ownerText, bodyStart, bodyEnd, memberName, to, shielded, owner.file, 'MEMBER_DECL', patches)
        if (next !== undefined) edits.set(owner.file, next)
      }
      const ownerSimple = owner.name
      for (const relative of sources) {
        if (relative === owner.file) continue
        const text = await readTextFile(path.join(root, relative))
        if (text === undefined) continue
        if (index.resolve(relative, ownerSimple).fqn !== owner.fqn) continue
        let next: string | undefined
        const qualified = (): RegExp => new RegExp(`\\b${escapeRegExp(ownerSimple)}\\s*\\.\\s*${escapeRegExp(memberName)}\\b`, 'g')
        next = rewrite(text, relative, 'MEMBER_QUALIFIED', qualified, `${ownerSimple}.${to}`, patches)
        const receivers = new RegExp(`\\b${escapeRegExp(ownerSimple)}\\s+([A-Za-z_$][\\w$]*)\\b`, 'g')
        const variables = new Set<string>()
        let receiver = receivers.exec(text)
        while (receiver !== null) {
          variables.add(receiver[1] as string)
          receiver = receivers.exec(text)
        }
        for (const variable of variables) {
          const access = (): RegExp => new RegExp(`\\b${escapeRegExp(variable)}\\s*\\.\\s*${escapeRegExp(memberName)}\\b`, 'g')
          const rewritten = rewrite(next ?? text, relative, 'MEMBER_REF', access, `${variable}.${to}`, patches)
          if (rewritten !== undefined) next = rewritten
        }
        if (next !== undefined) edits.set(relative, next)
      }
    }
  }
  if (patches.length === 0 && renames.length === 0 && findings.length === 0) {
    findings.push({
      severity: 'info',
      code: 'NO_MATCH',
      message: `"${from}" does not appear anywhere a ${kind} rename looks`,
      suggestion: 'Check the spelling and that root points at the project that owns the name.',
    })
  }
  if (elsewhere.length > 0) {
    warnings.push(
      `${elsewhere.length} file(s) mention "${from}" but resolve it to another type and were left alone: ${elsewhere.slice(0, 4).join(', ')}${elsewhere.length > 4 ? ', …' : ''}`,
    )
  }

  const applied = options.dryRun !== true && conflicts.length === 0
  const writes: WrittenFile[] = []
  const movedFrom = new Set(renames.map((entry) => entry.from))
  if (applied) {
    for (const [relative, text] of edits) {
      if (movedFrom.has(relative)) continue
      const outcome = await writeTextFile(path.join(root, relative), text, { overwrite: true })
      writes.push({ path: relative, bytes: outcome.bytes, action: outcome.action })
    }
    for (const rename of renames) {
      const text = edits.get(rename.from)
      if (text === undefined) continue
      const outcome = await writeTextFile(path.join(root, rename.to), text, { overwrite: true })
      writes.push({ path: rename.to, bytes: outcome.bytes, action: outcome.action })
      await rm(path.join(root, rename.from), { force: true })
    }
  } else {
    for (const [relative, text] of edits) {
      if (movedFrom.has(relative)) continue
      writes.push({ path: relative, bytes: Buffer.byteLength(text, 'utf8'), action: 'skipped' })
    }
    for (const rename of renames) writes.push({ path: rename.to, bytes: 0, action: 'skipped' })
  }
  if (conflicts.length > 0) warnings.push(`${conflicts.length} conflict(s) found; nothing was written even though dryRun was false.`)
  if (options.dryRun !== false) warnings.push('dryRun is on: this report lists the plan, nothing was written. Pass dryRun: false to apply it.')

  return { kind, from, to, applied, patches: patches.slice(0, 400), renames, writes, conflicts, findings, warnings }
}
