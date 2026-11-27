/**
 * Batch queue.
 *
 * `mode: "batch"` takes a list of jars and works through them in the background
 * at a bounded concurrency, while the tool call returns immediately with a batch
 * id. `batch-control` pauses, resumes or cancels that batch, and `batch-status`
 * reports progress — all three read the same on-disk state file, so a later tool
 * call (or a restarted plugin) can pick the queue back up.
 *
 * The queue lives in memory for the running process and in JSON for everything
 * else. Jobs are executed by a callback supplied from `tool/execute.ts`, which
 * keeps this module free of the decompile pipeline (no import cycle).
 */

import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import { readdir, readFile, rm, stat } from 'node:fs/promises'

import { DecompileError } from './errors.js'
import type { BatchJob, BatchState, BatchSummary } from '../types.js'
import { ensureDir, writeJsonAtomic, writeJsonAtomicSync } from '../util/fsx.js'

export interface BatchExecutor {
  (job: BatchJob, signal: AbortSignal): Promise<{ filesWritten?: number }>
}

export interface CreateBatchOptions {
  jarPaths: string[]
  outputRoot: string
  cwd: string
  decompiler?: BatchJob['decompiler']
  mappingsSource?: string
  mcVersion?: string
  concurrency?: number
  executor: BatchExecutor
}

interface Controller {
  paused: boolean
  cancelled: boolean
  abort: AbortController
}

/** Live controllers for batches running in this process. */
const RUNNING = new Map<string, Controller>()

function batchDirFor(outputRoot: string): string {
  return path.join(outputRoot, '.dsh-batches')
}

function statePathFor(outputRoot: string, id: string): string {
  return path.join(batchDirFor(outputRoot), `${id}.json`)
}

/**
 * Global pointer so `batch-status` / `batch-control` can find a batch by id
 * alone, even when it was created under a custom output directory.
 */
function registryFile(id: string): string {
  return path.join(os.homedir(), '.dsh', 'cache', 'dsh-mc-decompiler', 'batches', `${id}.json`)
}

/** Directory holding the global batch-id registry, one JSON per batch. */
function registryDir(): string {
  return path.join(os.homedir(), '.dsh', 'cache', 'dsh-mc-decompiler', 'batches')
}

const REGISTRY_MAX_AGE_DAYS = 30
const REGISTRY_MAX_FILES = 500

/**
 * Drop stale batch pointers so the registry does not grow forever. The state
 * files themselves live under the output directory and are the user's to keep;
 * only the `~/.dsh/cache` pointers are pruned, and a missing directory is fine.
 */
export async function pruneBatchRegistry(
  options: { maxAgeDays?: number; keep?: number; now?: number; dir?: string } = {},
): Promise<{ removed: number }> {
  const dir = options.dir ?? registryDir()
  const maxAgeDays = options.maxAgeDays ?? REGISTRY_MAX_AGE_DAYS
  const keep = options.keep ?? REGISTRY_MAX_FILES
  let names: string[]
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith('.json'))
  } catch {
    return { removed: 0 }
  }
  const entries: Array<{ file: string; mtime: number }> = []
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      entries.push({ file, mtime: (await stat(file)).mtimeMs })
    } catch {
      // Ignore entries that vanished.
    }
  }
  entries.sort((a, b) => b.mtime - a.mtime)
  const now = options.now ?? Date.now()
  const maxAgeMs = Math.max(0, maxAgeDays) * 86_400_000
  let removed = 0
  for (const [index, entry] of entries.entries()) {
    const tooOld = maxAgeMs > 0 && now - entry.mtime > maxAgeMs
    if (!tooOld && index < keep) continue
    try {
      await rm(entry.file, { force: true })
      removed += 1
    } catch {
      // Ignore.
    }
  }
  return { removed }
}

function registerBatch(id: string, statePath: string): void {
  try {
    writeJsonAtomicSync(registryFile(id), { statePath })
  } catch {
    // The registry is a convenience; the batch itself still works without it.
  }
}

function lookupRegisteredBatch(id: string): string | undefined {
  const file = registryFile(id)
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { statePath?: string }
    return parsed.statePath !== undefined && existsSync(parsed.statePath) ? parsed.statePath : undefined
  } catch {
    return undefined
  }
}

export function summarize(state: BatchState): BatchSummary {
  const count = (status: BatchJob['status']): number => state.jobs.filter((job) => job.status === status).length
  return {
    id: state.id,
    statePath: state.statePath,
    total: state.jobs.length,
    pending: count('pending'),
    running: count('running'),
    done: count('done'),
    failed: count('failed'),
    cancelled: count('cancelled'),
    paused: state.paused,
    cancelledAll: state.cancelled,
    workerPid: state.workerPid,
    jobs: state.jobs,
  }
}

async function persist(state: BatchState): Promise<void> {
  state.updatedAt = new Date().toISOString()
  await writeJsonAtomic(state.statePath, state)
  registerBatch(state.id, state.statePath)
}

function makeJob(jarPath: string, outputRoot: string, index: number, options: CreateBatchOptions): BatchJob {
  const base = path.basename(jarPath).replace(/\.jar$/i, '')
  return {
    id: `job-${String(index + 1).padStart(3, '0')}-${base}`,
    jarPath,
    outputDir: path.join(outputRoot, base),
    decompiler: options.decompiler as BatchJob['decompiler'],
    mappingsSource: options.mappingsSource,
    mcVersion: options.mcVersion,
    status: 'pending',
  }
}

/**
 * Create a batch and start it. Returns as soon as the queue is registered, so
 * the tool call does not block on a 30-jar decompile.
 */
export async function createBatch(options: CreateBatchOptions): Promise<BatchSummary> {
  if (options.jarPaths.length === 0) {
    throw new DecompileError('E_BATCH_INVALID', 'jobs is empty: pass at least one jar path.', {
      hint: 'Example: jobs: ["D:/mods/a.jar", "D:/mods/b.jar"].',
    })
  }
  const id = `batch-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`
  const outputRoot = path.resolve(options.outputRoot)
  await ensureDir(batchDirFor(outputRoot))
  await pruneBatchRegistry().catch(() => undefined)
  const now = new Date().toISOString()
  const state: BatchState = {
    id,
    createdAt: now,
    updatedAt: now,
    paused: false,
    cancelled: false,
    concurrency: Math.max(1, Math.min(4, options.concurrency ?? 1)),
    jobs: options.jarPaths.map((jarPath, index) => makeJob(path.resolve(jarPath), outputRoot, index, options)),
    statePath: statePathFor(outputRoot, id),
  }
  await persist(state)

  const controller: Controller = { paused: false, cancelled: false, abort: new AbortController() }
  RUNNING.set(state.statePath, controller)
  void pump(state, controller, options.executor)
  return summarize(state)
}

async function pump(state: BatchState, controller: Controller, executor: BatchExecutor): Promise<void> {
  let active = 0
  const done = new Set<string>()

  const launch = (job: BatchJob): void => {
    active += 1
    job.status = 'running'
    job.startedAt = new Date().toISOString()
    void (async () => {
      try {
        const result = await executor(job, controller.abort.signal)
        job.status = controller.cancelled ? 'cancelled' : 'done'
        job.filesWritten = result.filesWritten
      } catch (error) {
        job.status = controller.cancelled ? 'cancelled' : 'failed'
        job.error = error instanceof Error ? error.message : String(error)
      } finally {
        job.finishedAt = new Date().toISOString()
        active -= 1
        done.add(job.id)
        await persist(state)
      }
    })()
  }

  // Poll rather than event-drive: the queue is small and this keeps pause/cancel
  // responsive without extra plumbing.
  while (true) {
    if (controller.cancelled) {
      for (const job of state.jobs) {
        if (job.status === 'pending') {
          job.status = 'cancelled'
          job.finishedAt = new Date().toISOString()
        }
      }
      state.cancelled = true
      await persist(state)
      break
    }
    if (!controller.paused) {
      while (active < state.concurrency) {
        const next = state.jobs.find((job) => job.status === 'pending')
        if (next === undefined) break
        launch(next)
      }
    }
    const pending = state.jobs.some((job) => job.status === 'pending')
    if (!pending && active === 0) break
    await new Promise((resolve) => setTimeout(resolve, 120))
  }

  RUNNING.delete(state.statePath)
  await persist(state)
}

/* -------------------------------------------------------------------------- */
/* control + status                                                           */
/* -------------------------------------------------------------------------- */

function resolveStatePath(batchId: string, options: {batchDir?: string; outputRoot?: string; cwd: string}): string {
  if (batchId.includes('/') || batchId.includes('\\') || batchId.endsWith('.json')) {
    return path.resolve(batchId.replace(/^~(?=$|[\\/])/, process.env.HOME ?? ''))
  }
  const roots = [options.batchDir, options.outputRoot, path.join(options.cwd, 'batches'), path.join(options.cwd, 'decompiled')]
    .filter((value): value is string => value !== undefined && value.trim() !== '')
  if (roots.length === 0) {
    throw new DecompileError('E_BATCH_NOT_FOUND', `Cannot locate batch "${batchId}" without a batch directory.`, {
      hint: 'Pass batchId as the statePath .json returned by mode="batch".',
    })
  }
  const candidates = roots.map((root) => {
    const dir = root.endsWith('.dsh-batches') ? path.resolve(root) : batchDirFor(path.resolve(root))
    return path.join(dir, `${batchId}.json`)
  })
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  const registered = lookupRegisteredBatch(batchId)
  if (registered !== undefined) return registered
  return candidates[0] as string
}

/** Public wrapper so callers do not re-implement batch id -> state file mapping. */
export function locateBatchState(batchId: string, options: {batchDir?: string; outputRoot?: string; cwd: string}): string {
  return resolveStatePath(batchId, options)
}

export async function readBatch(statePath: string): Promise<BatchState> {
  let text: string
  try {
    text = await readFile(statePath, 'utf8')
  } catch {
    throw new DecompileError('E_BATCH_NOT_FOUND', `Batch state not found: ${statePath}`, {
      hint: 'Use the statePath returned by mode="batch", or the batchId together with the same output root.',
    })
  }
  let state: BatchState
  try {
    state = JSON.parse(text) as BatchState
  } catch (error) {
    throw new DecompileError('E_BATCH_INVALID', `Batch state is not valid JSON: ${statePath}`, { cause: error })
  }
  if (!RUNNING.has(statePath)) {
    // A job left "running" by a previous process is stale: mark it failed so the
    // queue does not look permanently busy.
    let changed = false
    for (const job of state.jobs) {
      if (job.status === 'running') {
        job.status = 'failed'
        job.error = 'Interrupted: the process running this batch exited.'
        changed = true
      }
    }
    if (changed) {
      state.paused = true
      await persist(state)
    }
  }
  return state
}

export interface BatchControlOptions {
  batchDir?: string
  outputRoot?: string
  cwd: string
}

export async function setBatchPaused(batchId: string, paused: boolean, options: BatchControlOptions): Promise<BatchSummary> {
  const statePath = resolveStatePath(batchId, options)
  const state = await readBatch(statePath)
  state.paused = paused
  const controller = RUNNING.get(statePath)
  if (controller !== undefined) controller.paused = paused
  await persist(state)
  return summarize(state)
}

export async function cancelBatch(batchId: string, options: BatchControlOptions): Promise<BatchSummary> {
  const statePath = resolveStatePath(batchId, options)
  const state = await readBatch(statePath)
  const controller = RUNNING.get(statePath)
  if (controller !== undefined) {
    controller.cancelled = true
    controller.paused = false
    controller.abort.abort()
  } else {
    for (const job of state.jobs) {
      if (job.status === 'pending' || job.status === 'running') {
        job.status = 'cancelled'
        job.finishedAt = new Date().toISOString()
      }
    }
  }
  state.cancelled = true
  await persist(state)
  return summarize(state)
}

export interface BatchRecovery {
  summary: BatchSummary
  /** Job ids that went back to `pending` and can be run again. */
  requeued: string[]
  /** Jobs left alone, with the status that kept them. */
  kept: Array<{ id: string; status: BatchJob['status'] }>
  /** The queue as it now stands, so a fresh `batch` call can be rebuilt from it. */
  jobs: BatchJob[]
  /** True when this call put a worker back on the queue instead of only rewriting state. */
  started: boolean
  /** Why the worker was not started, when `started` is false. */
  reason?: string
}

/**
 * Put an interrupted batch back in a runnable state.
 *
 * `readBatch` already marks jobs left `running` by a dead process as failed; this
 * turns those (and any other failed job) back into `pending`, clears the pause and
 * cancel flags, and drops the stale error text.
 *
 * When an `executor` is supplied the queue is also pumped again, so the batch
 * really continues: `recover` used to only rewrite the state file, which left the
 * caller to re-queue every job by hand. Without an executor (a caller that has no
 * decompile pipeline at hand) the old behaviour is kept and `started` is false.
 */
export async function recoverBatch(
  batchId: string,
  options: BatchControlOptions & { executor?: BatchExecutor },
): Promise<BatchRecovery> {
  const statePath = resolveStatePath(batchId, options)
  const state = await readBatch(statePath)
  if (RUNNING.has(statePath)) {
    throw new DecompileError('E_BAD_ARGUMENT', `Batch ${state.id} is still running in this process; nothing to recover.`, {
      hint: 'Wait for it to finish, or cancel it first.',
    })
  }
  const requeued: string[] = []
  const kept: BatchRecovery['kept'] = []
  for (const job of state.jobs) {
    if (job.status === 'failed' || job.status === 'cancelled') {
      job.status = 'pending'
      delete job.error
      delete job.startedAt
      delete job.finishedAt
      delete job.filesWritten
      requeued.push(job.id)
    } else {
      kept.push({ id: job.id, status: job.status })
    }
  }
  state.paused = false
  state.cancelled = false

  // Re-arm the queue: without this `recover` would only rewrite the file and the
  // batch would stay exactly as dead as it was.
  const pending = state.jobs.some((job) => job.status === 'pending')
  let started = false
  let reason: string | undefined
  if (options.executor === undefined) {
    reason = 'No executor was supplied, so the queue was requeued but not restarted.'
  } else if (!pending) {
    reason = 'Every job is done; there is nothing left to run.'
  } else {
    const controller: Controller = { paused: false, cancelled: false, abort: new AbortController() }
    RUNNING.set(state.statePath, controller)
    void pump(state, controller, options.executor)
    started = true
  }

  await persist(state)
  return reason === undefined
    ? { summary: summarize(state), requeued, kept, jobs: state.jobs, started }
    : { summary: summarize(state), requeued, kept, jobs: state.jobs, started, reason }
}

/** True when this process is actively pumping the batch. */
export function isBatchLive(statePath: string): boolean {
  return RUNNING.has(path.resolve(statePath))
}
