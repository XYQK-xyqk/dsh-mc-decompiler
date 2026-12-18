/**
 * Resumable progress for long static analyses (v0.12 item 15).
 *
 * A taint sweep over a 3000-class jar takes minutes; a model call that dies at
 * minute three should not start over. The state kept here is deliberately tiny
 * — the set of entries already finished, plus what they were finished for — so
 * it can be inspected with `cat`, diffed, and thrown away without losing
 * anything but time.
 *
 * The store lives next to the `mc_mod_workspace` data (`MC_WORKSPACE_HOME`),
 * so tests never write into the real home directory. A checkpoint is keyed by
 * caller-chosen name, and it is only reusable when the mode and the analysed
 * artifact still match: resuming a sweep of a *different* jar would silently
 * report "0 findings in the classes I skipped", which is the worst possible
 * answer.
 */

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { storeRoot } from '../workspace/store.js'

export interface CheckpointState {
  version: 1
  key: string
  mode: string
  /** Absolute path of the artifact (jar or project root) the sweep covered. */
  target: string
  /** Entry names already analysed. */
  done: string[]
  /** Total entries the last run intended to cover, for a progress figure. */
  total: number
  createdAt: string
  updatedAt: string
  note?: string
  /**
   * Optional persisted payload for non-sweep checkpoints (v4.1.0: a pipeline
   * run's per-stage results and execution trace, so a failed workflow can resume
   * without re-running the stages that already succeeded). Taint sweeps leave
   * this unset and keep their tiny entry-set state.
   */
  payload?: unknown
}

export interface CheckpointSummary {
  key: string
  mode: string
  target: string
  done: number
  total: number
  updatedAt: string
  note?: string
  /** Same mode and same target as the current call, so it can be resumed. */
  reusable: boolean
}

export function checkpointDir(): string {
  return join(storeRoot(), 'checkpoints')
}

export function checkpointPath(key: string): string {
  const safe = key.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return join(checkpointDir(), `${safe === '' ? 'checkpoint' : safe.slice(0, 64)}.json`)
}

export async function loadCheckpoint(key: string): Promise<CheckpointState | undefined> {
  try {
    const text = await readFile(checkpointPath(key), 'utf8')
    const parsed = JSON.parse(text) as Partial<CheckpointState>
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const payload =
      typeof parsed.payload === 'object' && parsed.payload !== null && !Array.isArray(parsed.payload)
        ? (parsed.payload as Record<string, unknown>)
        : undefined
    return {
      version: 1,
      key: typeof parsed.key === 'string' ? parsed.key : key,
      mode: typeof parsed.mode === 'string' ? parsed.mode : '',
      target: typeof parsed.target === 'string' ? parsed.target : '',
      done: Array.isArray(parsed.done) ? parsed.done.filter((entry): entry is string => typeof entry === 'string') : [],
      total: typeof parsed.total === 'number' && Number.isFinite(parsed.total) ? parsed.total : 0,
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      note: typeof parsed.note === 'string' ? parsed.note : undefined,
      ...(payload === undefined ? {} : { payload }),
    }
  } catch {
    return undefined
  }
}

export async function saveCheckpoint(state: CheckpointState): Promise<void> {
  await mkdir(checkpointDir(), { recursive: true })
  const payload: CheckpointState = { ...state, version: 1, updatedAt: new Date().toISOString() }
  await writeFile(checkpointPath(state.key), `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
}

export async function clearCheckpoint(key: string): Promise<boolean> {
  try {
    await rm(checkpointPath(key))
    return true
  } catch {
    return false
  }
}

export async function listCheckpoints(): Promise<CheckpointSummary[]> {
  let names: string[]
  try {
    names = await readdir(checkpointDir())
  } catch {
    return []
  }
  const summaries: CheckpointSummary[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const state = await loadCheckpoint(name.slice(0, -'.json'.length))
    if (state === undefined) continue
    summaries.push({
      key: state.key,
      mode: state.mode,
      target: state.target,
      done: state.done.length,
      total: state.total,
      updatedAt: state.updatedAt,
      note: state.note,
      reusable: false,
    })
  }
  return summaries.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

/**
 * Decide whether an existing checkpoint may be resumed for this call. A
 * different mode or a different artifact means the recorded progress describes
 * something else, so it is ignored rather than half-trusted.
 */
export function isReusable(state: CheckpointState | undefined, mode: string, target: string): state is CheckpointState {
  if (state === undefined) return false
  return state.mode === mode && state.target === target && state.done.length > 0
}

export interface CheckpointWriter {
  /** Entries that were already done before this run. */
  resumed: Set<string>
  /** Record one finished entry; flushed every `flushEvery` entries. */
  mark: (entry: string) => Promise<void>
  /** Flush pending entries now (call once at the end). */
  flush: () => Promise<void>
  state: CheckpointState
}

/** Open a checkpoint for writing, seeding it from a reusable state. */
export async function openCheckpoint(
  key: string | undefined,
  mode: string,
  target: string,
  total: number,
  options: { resume?: boolean; note?: string } = {},
): Promise<CheckpointWriter | undefined> {
  if (key === undefined || key.trim() === '') return undefined
  const existing = await loadCheckpoint(key)
  const resume = options.resume === true && isReusable(existing, mode, target)
  const state: CheckpointState = {
    version: 1,
    key,
    mode,
    target,
    done: resume ? [...(existing as CheckpointState).done] : [],
    total,
    createdAt: resume ? (existing as CheckpointState).createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    note: options.note ?? (resume ? (existing as CheckpointState).note : undefined),
  }
  const seed = new Set(state.done)
  let pending = 0
  return {
    resumed: new Set(seed),
    state,
    async mark(entry: string): Promise<void> {
      if (seed.has(entry)) return
      seed.add(entry)
      state.done.push(entry)
      pending += 1
      if (pending >= 20) {
        await saveCheckpoint(state)
        pending = 0
      }
    },
    async flush(): Promise<void> {
      await saveCheckpoint(state)
      pending = 0
    },
  }
}
