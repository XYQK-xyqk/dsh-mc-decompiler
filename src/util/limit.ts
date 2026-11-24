/**
 * Tiny named concurrency gate.
 *
 * A decompiler run is a whole JVM process: three of them on a four-core laptop
 * is already a memory problem, not a speedup. This keeps at most `limit` runs
 * of the same lane alive and queues the rest, which is all `maxConcurrentTasks`
 * promises — no new dependency, no worker threads.
 */

interface Lane {
  active: number
  queue: Array<() => void>
}

const LANES = new Map<string, Lane>()

function laneFor(name: string): Lane {
  let lane = LANES.get(name)
  if (lane === undefined) {
    lane = { active: 0, queue: [] }
    LANES.set(name, lane)
  }
  return lane
}

function acquire(lane: Lane, limit: number): Promise<void> {
  if (lane.active < limit) {
    lane.active += 1
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    lane.queue.push(() => {
      lane.active += 1
      resolve()
    })
  })
}

function release(lane: Lane): void {
  lane.active -= 1
  const next = lane.queue.shift()
  if (next !== undefined) next()
}

export interface LaneStats {
  name: string
  active: number
  queued: number
}

/** Snapshot of one lane (diagnostics and tests). */
export function laneStats(name: string): LaneStats {
  const lane = LANES.get(name)
  return { name, active: lane?.active ?? 0, queued: lane?.queue.length ?? 0 }
}

/** Every lane that currently has work. */
export function allLaneStats(): LaneStats[] {
  return [...LANES.keys()].map(laneStats).filter((entry) => entry.active > 0 || entry.queued > 0)
}

/**
 * Run `fn` under a named gate. `limit <= 0` means unlimited (still counted).
 * The gate is released even when `fn` throws.
 */
export async function withConcurrencyLimit<T>(name: string, limit: number, fn: () => Promise<T>): Promise<T> {
  const effective = limit > 0 ? limit : Number.MAX_SAFE_INTEGER
  const lane = laneFor(name)
  await acquire(lane, effective)
  try {
    return await fn()
  } finally {
    release(lane)
  }
}
