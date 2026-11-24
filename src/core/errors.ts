/**
 * Error taxonomy.
 *
 * Every failure the tool can produce carries a stable `code`, a one-line
 * `message` the model can act on, and an optional `hint` with the concrete fix
 * (download URL, expected path, command to run). Codes are stable API: the
 * smoke test asserts on them.
 */

export type ErrorCode =
  | 'E_OWNERSHIP_NOT_CONFIRMED'
  | 'E_BAD_ARGUMENT'
  | 'E_JAR_NOT_FOUND'
  | 'E_JAR_NOT_A_FILE'
  | 'E_JAR_INVALID'
  | 'E_JAR_TOO_LARGE'
  | 'E_JAR_PROTECTED'
  | 'E_ORIGINALITY_NOT_CONFIRMED'
  | 'E_AUTHORING_DISABLED'
  | 'E_TOOLKIT_DISABLED'
  | 'E_AUDIT_DISABLED'
  | 'E_FORWARD_DISABLED'
  | 'E_BRIDGE_DISABLED'
  | 'E_WORKSPACE_DISABLED'
  | 'E_DEEP_ANALYSIS_DISABLED'
  | 'E_ENGINEERING_DISABLED'
  | 'E_TARGET_UNSUPPORTED'
  | 'E_JAVA_MISSING'
  | 'E_JAVA_TOO_OLD'
  | 'E_VINEFLOWER_MISSING'
  | 'E_VINEFLOWER_INVALID'
  | 'E_DECOMPILER_MISSING'
  | 'E_DECOMPILER_INVALID'
  | 'E_BATCH_NOT_FOUND'
  | 'E_BATCH_INVALID'
  | 'E_PREVIEW_EMPTY'
  | 'E_OUTPUT_EXISTS'
  | 'E_OUTPUT_NOT_WRITABLE'
  | 'E_DECOMPILE_FAILED'
  | 'E_DECOMPILE_TIMEOUT'
  | 'E_CLASSFILE_INVALID'
  | 'E_MAPPINGS_MISSING'
  | 'E_MAPPINGS_INVALID'
  | 'E_MAPPINGS_UNAVAILABLE'
  | 'E_CANCELLED'
  | 'E_INTERNAL'

export class DecompileError extends Error {
  readonly code: ErrorCode
  readonly hint?: string
  /** Extra structured facts for the report (`path`, `found`, ...). */
  readonly detail?: Record<string, unknown>

  constructor(code: ErrorCode, message: string, options?: { hint?: string; detail?: Record<string, unknown>; cause?: unknown }) {
    super(message)
    this.name = 'DecompileError'
    this.code = code
    this.hint = options?.hint
    this.detail = options?.detail
    if (options?.cause !== undefined) {
      // Keep the original error reachable for logging without leaking it into
      // the serialised report.
      ;(this as unknown as { cause?: unknown }).cause = options.cause
    }
  }
}

/**
 * Throw `E_CANCELLED` when the host already aborted this call.
 *
 * A cancelled scan must never fall through to a verdict: a partial class set
 * reads exactly like a clean jar, so a cancellation that only `break`ed out of a
 * loop used to turn into "no findings" instead of an error.
 */
export function throwIfAborted(signal: AbortSignal | undefined, what = 'The call'): void {
  if (signal?.aborted === true) {
    throw new DecompileError('E_CANCELLED', `${what} was cancelled before it finished.`, {
      hint: 'Nothing was written; run the call again when you want the result.',
    })
  }
}

/** Convert any thrown value into a DecompileError, preserving known codes. */
export function toDecompileError(error: unknown): DecompileError {
  if (error instanceof DecompileError) return error
  if (error instanceof Error) {
    return new DecompileError('E_INTERNAL', error.message || String(error), { cause: error })
  }
  return new DecompileError('E_INTERNAL', String(error))
}

/** True when `error` is the given code. */
export function isCode(error: unknown, code: ErrorCode): boolean {
  return error instanceof DecompileError && error.code === code
}
