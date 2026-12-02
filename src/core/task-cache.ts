/**
 * Task cache.
 *
 * A full decompile of a large mod costs 20-60 s; repeating it for the same jar
 * with the same options is pure waste. The cache stores the produced sources
 * under a key derived from sha256 + every option that changes the output, and
 * prunes itself by age and total size so it cannot grow without bound.
 *
 * Only decompiled *sources* are cached (never the input jar), and the cache is
 * a plain directory the user can delete at any time.
 */

import { createHash } from 'node:crypto'
import path from 'node:path'
import { cp, readdir, readFile, rm, stat } from 'node:fs/promises'

import { ensureDir, writeJsonAtomic } from '../util/fsx.js'

export interface CacheKeyParts {
  sha256: string
  mode: string
  decompiler?: string
  /**
   * Version of the decompiler jar. `vineflower` names a backend, not a build:
   * upgrading the jar changes the output for the same input, so an entry made
   * by the previous build must not be served to the next one.
   */
  decompilerVersion?: string
  outputFormat?: string
  mappingsSource?: string
  mappingsDigest?: string
  mcVersion?: string
  only?: string[]
  rename?: boolean
  renameContent?: boolean
  rewriteMixinStrings?: string
  includeResources?: boolean
  /** Blacklist patterns decide which classes get written, so they are part of the key. */
  exclude?: string[]
  /**
   * Extra classpath entries change how missing supertypes are rendered, so a run
   * with the Minecraft jar mounted must not reuse the sources of a run without.
   */
  extraLibs?: string[]
}

export interface TaskCacheMeta {
  schema: 1
  createdAt: string
  key: string
  sha256: string
  mode: string
  decompiler?: string
  decompilerVersion?: string
  filesWritten?: number
  bytes?: number
  /** Deobfuscation counters, so a cache hit can still describe the run. */
  renamedFiles?: number
  rewrittenFiles?: number
  /** A few `old → new` examples, so a cache hit can still show the renames. */
  renameSamples?: Array<{ from: string; to: string }>
  options: CacheKeyParts
}

export interface TaskCacheHit {
  dir: string
  sourcesDir: string
  meta: TaskCacheMeta
}

export interface TaskCachePruneResult {
  removed: number
  bytesFreed: number
}

/** Stable key for one (jar, options) pair. */
export function taskCacheKey(parts: CacheKeyParts): string {
  const canonical = JSON.stringify({
    sha256: parts.sha256,
    mode: parts.mode,
    decompiler: parts.decompiler ?? '',
    decompilerVersion: parts.decompilerVersion ?? '',
    outputFormat: parts.outputFormat ?? 'directory',
    mappingsSource: parts.mappingsSource ?? '',
    mappingsDigest: parts.mappingsDigest ?? '',
    mcVersion: parts.mcVersion ?? '',
    only: [...(parts.only ?? [])].sort(),
    rename: parts.rename ?? true,
    renameContent: parts.renameContent ?? false,
    rewriteMixinStrings: parts.rewriteMixinStrings ?? 'auto',
    includeResources: parts.includeResources ?? false,
    exclude: [...(parts.exclude ?? [])].sort(),
    extraLibs: [...(parts.extraLibs ?? [])].sort(),
  })
  return createHash('sha256').update(canonical).digest('hex').slice(0, 24)
}

export function cacheEntryDir(cacheDir: string, key: string): string {
  return path.join(cacheDir, key)
}

/** Read a cache entry; `undefined` when absent or incomplete. */
export async function readTaskCache(cacheDir: string, key: string): Promise<TaskCacheHit | undefined> {
  const dir = cacheEntryDir(cacheDir, key)
  const metaPath = path.join(dir, 'meta.json')
  const sourcesDir = path.join(dir, 'sources')
  try {
    const meta = JSON.parse(await readFile(metaPath, 'utf8')) as TaskCacheMeta
    if (meta.schema !== 1) return undefined
    if ((await stat(sourcesDir)).isDirectory() !== true) return undefined
    return { dir, sourcesDir, meta }
  } catch {
    return undefined
  }
}

export interface WriteCacheOptions {
  sourcesDir: string
  meta: Omit<TaskCacheMeta, 'schema' | 'createdAt' | 'key'>
}

/** Copy produced sources into the cache (atomic-ish: build in .tmp then rename). */
export async function writeTaskCache(cacheDir: string, key: string, options: WriteCacheOptions): Promise<TaskCacheHit> {
  const dir = cacheEntryDir(cacheDir, key)
  const temp = `${dir}.tmp-${process.pid}`
  await rm(temp, { recursive: true, force: true })
  await ensureDir(temp)
  await cp(options.sourcesDir, path.join(temp, 'sources'), { recursive: true })
  const meta: TaskCacheMeta = { schema: 1, createdAt: new Date().toISOString(), key, ...options.meta }
  await writeJsonAtomic(path.join(temp, 'meta.json'), meta)
  await rm(dir, { recursive: true, force: true })
  const { rename } = await import('node:fs/promises')
  await rename(temp, dir)
  return { dir, sourcesDir: path.join(dir, 'sources'), meta }
}

async function directorySize(root: string): Promise<number> {
  let total = 0
  const walk = async (dir: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else {
        try {
          total += (await stat(full)).size
        } catch {
          // Ignore entries that disappear mid-walk.
        }
      }
    }
  }
  await walk(root)
  return total
}

export interface PruneCacheOptions {
  maxAgeDays?: number
  maxBytes?: number
  now?: number
}

/**
 * Drop expired entries, then the oldest entries until the cache fits `maxBytes`.
 * A missing cache directory is not an error.
 */
export async function pruneTaskCache(cacheDir: string, options: PruneCacheOptions = {}): Promise<TaskCachePruneResult> {
  const now = options.now ?? Date.now()
  const maxAgeMs = Math.max(0, options.maxAgeDays ?? 0) * 86_400_000
  const maxBytes = Math.max(0, options.maxBytes ?? 0)

  let entries
  try {
    entries = await readdir(cacheDir, { withFileTypes: true })
  } catch {
    return { removed: 0, bytesFreed: 0 }
  }

  const candidates: Array<{ dir: string; mtime: number; size: number }> = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(cacheDir, entry.name)
    try {
      const info = await stat(dir)
      candidates.push({ dir, mtime: info.mtimeMs, size: await directorySize(dir) })
    } catch {
      // Ignore.
    }
  }

  let removed = 0
  let bytesFreed = 0
  const survivors: typeof candidates = []
  for (const candidate of candidates) {
    if (maxAgeMs > 0 && now - candidate.mtime > maxAgeMs) {
      await rm(candidate.dir, { recursive: true, force: true })
      removed += 1
      bytesFreed += candidate.size
    } else {
      survivors.push(candidate)
    }
  }

  if (maxBytes > 0) {
    let total = survivors.reduce((sum, candidate) => sum + candidate.size, 0)
    survivors.sort((a, b) => a.mtime - b.mtime)
    for (const candidate of survivors) {
      if (total <= maxBytes) break
      await rm(candidate.dir, { recursive: true, force: true })
      removed += 1
      bytesFreed += candidate.size
      total -= candidate.size
    }
  }

  return { removed, bytesFreed }
}

/** Total size in bytes of the cache directory. */
export async function taskCacheSize(cacheDir: string): Promise<number> {
  return directorySize(cacheDir)
}
