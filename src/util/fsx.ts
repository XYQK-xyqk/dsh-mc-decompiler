/**
 * Small filesystem helpers shared by the cache, batch queue and audit log.
 *
 * Everything here is deliberately boring: no watchers, no locks, no retries.
 * The only subtlety is that JSON state files are written through a temp file
 * and renamed, so a crashed writer never leaves a half-written queue behind.
 */

import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** `mkdir -p` with a single call site. */
export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
}

/** Read and parse a JSON file, returning `undefined` for any read/parse failure. */
export async function readJsonFile<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T
  } catch {
    return undefined
  }
}

/** Write JSON atomically (temp file in the same directory, then rename). */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await ensureDir(path.dirname(file))
  const temp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temp, file)
}

/** Append one line, creating the parent directory when needed. */
export async function appendLine(file: string, line: string): Promise<void> {
  await ensureDir(path.dirname(file))
  await appendFile(file, line.endsWith('\n') ? line : `${line}\n`, 'utf8')
}

/**
 * Join a jar-relative path onto a root without allowing `..` or absolute
 * paths to escape. Returns `undefined` when the entry is unsafe.
 */
export function safeJoin(root: string, relative: string): string | undefined {
  const normalised = relative.replace(/\\/g, '/')
  if (normalised.startsWith('/') || /^[A-Za-z]:/.test(normalised)) return undefined
  if (normalised.split('/').includes('..')) return undefined
  const target = path.resolve(root, normalised)
  const base = path.resolve(root)
  if (target !== base && !target.startsWith(`${base}${path.sep}`)) return undefined
  return target
}

/** File size, or 0 when the path does not exist. */
export async function sizeOf(file: string): Promise<number> {
  try {
    return (await stat(file)).size
  } catch {
    return 0
  }
}

/** Synchronous sibling of {@link writeJsonAtomic}, for tiny registry pointers. */
export function writeJsonAtomicSync(file: string, value: unknown): void {
  const directory = path.dirname(file)
  mkdirSync(directory, { recursive: true })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(temporary, file)
}
