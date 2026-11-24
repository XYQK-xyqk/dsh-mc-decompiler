/**
 * Process runner.
 *
 * Everything that shells out (java -version, vineflower) goes through here so
 * that argument arrays are never concatenated into a shell string, timeouts
 * always kill the process tree, and output is bounded before it reaches the
 * model.
 */

import { spawn } from 'node:child_process'

export interface RunResult {
  /** Exit code, or null when the process was killed by a signal. */
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
  durationMs: number
  /** errno-style code from the spawn `error` event, e.g. 'ENOENT'. */
  spawnErrorCode?: string
  /** Human-readable spawn failure, e.g. 'spawn java ENOENT'. */
  spawnErrorMessage?: string
}

export interface RunOptions {
  cwd?: string
  timeoutMs?: number
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  /** Max bytes retained per stream (default 1 MiB). */
  maxBuffer?: number
}

const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_MAX_BUFFER = 1 << 20

/**
 * Run a command and collect its output.
 *
 * Never rejects for a non-zero exit code: callers decide whether that is a
 * failure. Rejects only for genuinely unexpected internal errors.
 */
export function run(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER

  return new Promise<RunResult>((resolve) => {
    const startedAt = Date.now()
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      const err = error as NodeJS.ErrnoException
      resolve({
        code: null,
        signal: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        durationMs: Date.now() - startedAt,
        spawnErrorCode: err.code,
        spawnErrorMessage: err.message,
      })
      return
    }

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let truncatedOut = false
    let truncatedErr = false
    let timedOut = false
    let settled = false

    const append = (chunks: Buffer[], chunk: Buffer, total: number, stream: 'out' | 'err'): number => {
      if (total >= maxBuffer) {
        if (stream === 'out') truncatedOut = true
        else truncatedErr = true
        return total
      }
      const room = maxBuffer - total
      const slice = chunk.length > room ? chunk.subarray(0, room) : chunk
      chunks.push(slice)
      if (slice.length < chunk.length) {
        if (stream === 'out') truncatedOut = true
        else truncatedErr = true
      }
      return total + slice.length
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes = append(stdoutChunks, chunk, stdoutBytes, 'out')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes = append(stderrChunks, chunk, stderrBytes, 'err')
    })

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            killTree(child)
          }, timeoutMs)
        : undefined

    const onAbort = (): void => {
      killTree(child)
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    const finish = (result: Omit<RunResult, 'stdout' | 'stderr' | 'durationMs' | 'timedOut'>): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)

      const decorate = (chunks: Buffer[], truncated: boolean): string => {
        const text = Buffer.concat(chunks).toString('utf8')
        return truncated ? `${text}\n… (output truncated)` : text
      }

      resolve({
        ...result,
        stdout: decorate(stdoutChunks, truncatedOut),
        stderr: decorate(stderrChunks, truncatedErr),
        durationMs: Date.now() - startedAt,
        timedOut,
      })
    }

    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({
        code: null,
        signal: null,
        spawnErrorCode: error.code,
        spawnErrorMessage: error.message,
      })
    })

    child.on('close', (code, signal) => {
      finish({ code, signal })
    })

    // Guard against a stream that never closes on a hung child.
    child.on('exit', () => {
      setTimeout(() => finish({ code: child.exitCode, signal: null }), 250).unref()
    })

    try {
      child.stdin?.end()
    } catch {
      // stdin may already be closed; irrelevant here.
    }
  })
}

/** Terminate the child and, on Windows, its descendants. */
function killTree(child: ReturnType<typeof spawn>): void {
  if (child.pid === undefined) return
  try {
    if (process.platform === 'win32') {
      // taskkill is the only reliable way to reach a JVM's children on Windows.
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      child.kill('SIGTERM')
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* already gone */
        }
      }, 2000).unref()
    }
  } catch {
    try {
      child.kill()
    } catch {
      /* already gone */
    }
  }
}

/** Render an argv array the way a human would type it (for logs/reports). */
export function formatCommand(command: string, args: string[]): string {
  return [command, ...args]
    .map((part) => (/[\s"']/.test(part) ? `"${part.replace(/"/g, '\\"')}"` : part))
    .join(' ')
}
