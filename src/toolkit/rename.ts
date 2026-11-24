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
import type { Finding, WrittenFile } from './types.js'

export type RenameKind = 'class' | 'package' | 'registryId' | 'langKey'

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
  const pattern =
    kind === 'class' ? JAVA_IDENTIFIER : kind === 'package' ? PACKAGE_NAME : kind === 'registryId' ? RESOURCE_ID : LANG_KEY
  if (!pattern.test(to)) {
    throw new DecompileError('E_BAD_ARGUMENT', `"${to}" is not a valid ${kind === 'package' ? 'package name' : kind === 'registryId' ? 'resource id' : kind === 'langKey' ? 'translation key' : 'Java identifier'}.`, {
      hint:
        kind === 'class'
          ? 'Class names are letters, digits, `_` or `$`, and cannot start with a digit.'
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

  if (kind === 'class') {
    const pattern = (): RegExp => new RegExp(`\\b${escapeRegExp(from)}\\b`, 'g')
    for (const relative of javaFiles) {
      const text = await readTextFile(path.join(root, relative))
      if (text === undefined) continue
      const next = rewrite(text, relative, 'CLASS_REF', pattern, to, patches)
      if (next !== undefined) edits.set(relative, next)
    }
    for (const relative of javaFiles) {
      const base = relative.split('/').pop() ?? ''
      if (base.replace(/\.java$/i, '') !== from) continue
      const target = relative.replace(/[^/]+$/, `${to}.java`)
      if ((await readTextFile(path.join(root, target))) !== undefined) {
        conflicts.push({
          file: target,
          severity: 'error',
          code: 'RENAME_CONFLICT',
          message: `${target} already exists; renaming ${relative} would overwrite it`,
          suggestion: 'Pick another name, or move the existing type out of the way first.',
        })
        continue
      }
      renames.push({ from: relative, to: target })
    }
  }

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
