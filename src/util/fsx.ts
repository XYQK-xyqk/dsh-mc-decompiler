/**
 * Small filesystem helpers shared by the cache, batch queue and audit log.
 *
 * Everything here is deliberately boring: no watchers, no retries. The only
 * subtlety is that JSON state files are written through a temp file and renamed, so
 * a crashed writer never leaves a half-written queue behind — and that one file is
 * only ever written by one writer at a time, because two renames onto the same path
 * is a race Windows resolves with EPERM.
 */

import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { appendFile, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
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

/**
 * A counter, because `Date.now()` is not enough to keep two temp names apart.
 *
 * Two writers in the same process can reach this function in the same millisecond.
 * The pid is the same by definition, so a timestamp-only suffix gives both of them
 * the same temp path: the first rename consumes it and the second fails with
 * ENOENT. That surfaced as a batch-queue test that failed about once every few full
 * runs, which is exactly the shape of a bug that gets written off as a flaky test.
 */
let tempSerial = 0

/**
 * The tail of the write queue for each file.
 *
 * Unique temp names alone are not enough. Two writers renaming onto the same
 * destination still collide, and on Windows the loser gets EPERM ("operation not
 * permitted") while the winner's file is being replaced — a queue that fails about
 * one full test run in five, which reads exactly like a flaky test and is not one.
 * Serialising per file costs nothing here: these are a handful of small state files.
 */
const writeQueues = new Map<string, Promise<void>>()

/** Run `work` after every earlier write to the same key has settled. */
function inOrder(key: string, work: () => Promise<void>): Promise<void> {
  const previous = writeQueues.get(key) ?? Promise.resolve()
  const next = previous.then(work, work)
  const settled = next.then(
    () => undefined,
    () => undefined,
  )
  writeQueues.set(key, settled)
  void settled.then(() => {
    if (writeQueues.get(key) === settled) writeQueues.delete(key)
  })
  return next
}

/** How many times a refused rename is retried before the failure is real. */
const REPLACE_ATTEMPTS = 5

/**
 * Rename `temp` onto `file`, retrying a refusal that is not about our own code.
 *
 * Serialising writers fixes our own collisions, but Windows can still refuse to
 * replace a file because something else — an antivirus scanner, a reader that has
 * the file open for a moment — is holding it. That arrives as EPERM or ENOENT and
 * clears on its own within a few milliseconds; retrying is what turns it from a test
 * that fails twice a week into one that does not fail at all.
 */
async function replace(temp: string, file: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(temp, file)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= REPLACE_ATTEMPTS || (code !== 'EPERM' && code !== 'ENOENT')) throw error
      await new Promise((resolve) => setTimeout(resolve, attempt * 10))
    }
  }
}

/** Write JSON atomically (temp file in the same directory, then rename). */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  return inOrder(file, async () => {
    await ensureDir(path.dirname(file))
    tempSerial += 1
    const temp = `${file}.${process.pid}.${tempSerial.toString(36)}.${Date.now().toString(36)}.tmp`
    try {
      await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
      await replace(temp, file)
    } catch (error) {
      // A failed write should not leave a temp file behind for the next scan to find.
      await unlink(temp).catch(() => undefined)
      throw error
    }
  })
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
