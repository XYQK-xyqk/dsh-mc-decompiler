/**
 * Shared types for the mod toolkit (third tool).
 *
 * Everything here is plain JSON-serialisable data: the report crosses the DSH
 * boundary, which rejects values that do not survive `JSON.parse(JSON.stringify())`.
 */

export type ToolkitMode =
  | 'migrate'
  | 'splitmerge'
  | 'junittest'
  | 'logs'
  | 'assets'
  | 'textures'
  | 'api'
  | 'format'
  | 'toml'
  | 'changelog'
  | 'packcheck'
  | 'gradledeps'
  | 'rename'
  | 'langcheck'
  | 'arch'

export const TOOLKIT_MODES: ToolkitMode[] = [
  'migrate',
  'splitmerge',
  'junittest',
  'logs',
  'assets',
  'textures',
  'api',
  'format',
  'toml',
  'changelog',
  'packcheck',
  'gradledeps',
  'rename',
  'langcheck',
  'arch',
]

export type Severity = 'error' | 'warning' | 'info'

/** One problem found by any toolkit mode. */
export interface Finding {
  file?: string
  line?: number
  severity: Severity
  code: string
  message: string
  suggestion?: string
}

/** A file the toolkit wrote or wants to write. */
export interface WrittenFile {
  path: string
  bytes: number
  action: 'created' | 'updated' | 'unchanged' | 'skipped'
}

/** Common envelope every mode returns. */
export interface ToolkitResult {
  files: WrittenFile[]
  findings: Finding[]
  warnings: string[]
  nextSteps: string[]
  /** Free-form, mode specific payload (already flattened by the mode). */
  data?: Record<string, unknown>
}
