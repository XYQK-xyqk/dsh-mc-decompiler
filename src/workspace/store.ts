/**
 * On-disk store for `mc_mod_workspace`.
 *
 * One JSON index, one directory per workspace. The index is the only file read
 * on every call, so it stays small: report and draft payloads live as files in
 * the workspace directory and the index records only name, size and time.
 *
 * Everything is plain JSON on purpose — a workspace you cannot read with `cat`
 * is a workspace you cannot debug at 2 a.m.
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'

export interface StoredFile {
  name: string
  file: string
  bytes: number
  at: string
}

export interface WorkspaceRecord {
  slug: string
  name: string
  /** Project root this workspace points at; empty when it is a jar library workspace. */
  root: string
  loader?: string
  mcVersion?: string
  modId?: string
  kind: 'project' | 'library'
  createdAt: string
  updatedAt: string
  reports: StoredFile[]
  drafts: StoredFile[]
  /** Free-form remembered facts: mcVersion override, current goal, decisions. */
  facts: Record<string, string>
}

export interface WorkspaceIndex {
  version: 1
  active?: string
  workspaces: WorkspaceRecord[]
}

/**
 * Store location. `MC_WORKSPACE_HOME` overrides it so tests never touch the
 * real home directory — a test that writes to `~` is a test that breaks the
 * next run of the tool.
 */
export function storeRoot(): string {
  const override = process.env.MC_WORKSPACE_HOME
  if (override !== undefined && override.trim() !== '') return override
  return join(homedir(), '.dsh', 'mc-workspace')
}

export function indexPath(): string {
  return join(storeRoot(), 'index.json')
}

export function slugify(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return slug === '' ? 'workspace' : slug.slice(0, 48)
}

export async function readIndex(): Promise<WorkspaceIndex> {
  try {
    const text = await readFile(indexPath(), 'utf8')
    const parsed = JSON.parse(text) as Partial<WorkspaceIndex>
    if (!Array.isArray(parsed.workspaces)) return { version: 1, workspaces: [] }
    return {
      version: 1,
      active: typeof parsed.active === 'string' ? parsed.active : undefined,
      workspaces: parsed.workspaces.filter((entry): entry is WorkspaceRecord => typeof entry === 'object' && entry !== null && typeof (entry as WorkspaceRecord).slug === 'string').map((entry) => ({
        ...entry,
        reports: Array.isArray(entry.reports) ? entry.reports : [],
        drafts: Array.isArray(entry.drafts) ? entry.drafts : [],
        facts: typeof entry.facts === 'object' && entry.facts !== null ? entry.facts : {},
        kind: entry.kind === 'library' ? 'library' : 'project',
      })),
    }
  } catch {
    // A missing index is the normal first-run state; a corrupt one must not take
    // the tool down, so both collapse to "empty".
    return { version: 1, workspaces: [] }
  }
}

export async function writeIndex(index: WorkspaceIndex): Promise<void> {
  await mkdir(storeRoot(), { recursive: true })
  await writeFile(indexPath(), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
}

export function findWorkspace(index: WorkspaceIndex, key: string | undefined): WorkspaceRecord | undefined {
  if (key === undefined) {
    if (index.active === undefined) return undefined
    return index.workspaces.find((entry) => entry.slug === index.active)
  }
  const needle = key.trim().toLowerCase()
  return index.workspaces.find((entry) => entry.slug === needle) ?? index.workspaces.find((entry) => entry.name.toLowerCase() === needle)
}

export function workspaceDir(slug: string, kind: 'reports' | 'drafts'): string {
  return join(storeRoot(), slug, kind)
}

/** Copy a file into the workspace and return what was recorded. */
export async function storeFile(slug: string, kind: 'reports' | 'drafts', sourcePath: string, name?: string): Promise<StoredFile> {
  const directory = workspaceDir(slug, kind)
  await mkdir(directory, { recursive: true })
  const base = name ?? sourcePath.split(/[\\/]/).pop() ?? `${kind}.txt`
  let target = join(directory, base)
  let counter = 1
  while (await exists(target)) {
    const dot = base.lastIndexOf('.')
    const stem = dot === -1 ? base : base.slice(0, dot)
    const extension = dot === -1 ? '' : base.slice(dot)
    target = join(directory, `${stem}-${counter}${extension}`)
    counter += 1
  }
  await copyFile(sourcePath, target)
  const info = await stat(target)
  return { name: base, file: target, bytes: info.size, at: new Date().toISOString() }
}

/** Write inline text as a draft (used when no path is given). */
export async function storeText(slug: string, kind: 'reports' | 'drafts', name: string, text: string): Promise<StoredFile> {
  const directory = workspaceDir(slug, kind)
  await mkdir(directory, { recursive: true })
  let target = join(directory, name)
  let counter = 1
  while (await exists(target)) {
    const dot = name.lastIndexOf('.')
    const stem = dot === -1 ? name : name.slice(0, dot)
    const extension = dot === -1 ? '.md' : name.slice(dot)
    target = join(directory, `${stem}-${counter}${extension}`)
    counter += 1
  }
  await writeFile(target, text, 'utf8')
  return { name, file: target, bytes: Buffer.byteLength(text), at: new Date().toISOString() }
}

export async function removeWorkspace(slug: string): Promise<void> {
  await rm(join(storeRoot(), slug), { recursive: true, force: true })
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export async function listStored(slug: string, kind: 'reports' | 'drafts'): Promise<string[]> {
  try {
    const entries = await readdir(workspaceDir(slug, kind))
    return entries.sort()
  } catch {
    return []
  }
}