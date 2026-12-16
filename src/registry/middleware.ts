/**
 * v4.0.0 unified tool-entry routing middleware.
 *
 * Wraps every registered tool definition: a call is first passed through
 * `decideRouting`, then either runs the original tool unchanged (pass), runs
 * exactly one raw destination tool (redirect), or throws the routing error.
 * A routed result gets `meta.redirectedFrom` plus one note appended, so an
 * agent reading either the structured field or the notes line sees the origin.
 *
 * Single hop by construction: the wrapper keeps the raw definitions in a map
 * and calls `byName.get(toTool).execute(...)`, never another wrapped definition.
 */

import { DecompileError } from '../core/errors.js'
import type { ToolDefinition, ToolExec } from '../types.js'
import { decideRouting } from './routing.js'
import type { RedirectProvenance } from './routes.js'
import type { ToolName } from './modes.js'

function resolveCwd(exec: ToolExec | undefined): string {
  const cwd = (exec as unknown as { cwd?: unknown } | undefined)?.cwd
  return typeof cwd === 'string' && cwd.trim() !== '' ? cwd : process.cwd()
}

/** Append one routing note and attach `meta.redirectedFrom` to a structured report. */
export function annotateRoutedResult(result: unknown, provenance: RedirectProvenance): unknown {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return result
  const record = result as Record<string, unknown>
  const existingMeta =
    record.meta !== null && typeof record.meta === 'object' && !Array.isArray(record.meta) ? (record.meta as Record<string, unknown>) : {}
  const note = `[routing] ${provenance.from} was routed to ${provenance.to} (${provenance.reason}; cluster ${provenance.cluster}). Origin is recorded in meta.redirectedFrom.`
  const notes = Array.isArray(record.notes) ? [...(record.notes as unknown[]), note] : [note]
  return {
    ...record,
    notes,
    meta: { ...existingMeta, redirectedFrom: provenance },
  }
}

/**
 * Wrap a profile's tool definitions with the routing middleware.
 * The returned array has the same order, names and metadata as the input.
 */
export function createRoutedTools(definitions: readonly ToolDefinition[]): ToolDefinition[] {
  const byName = new Map<string, ToolDefinition>(definitions.map((definition) => [definition.name, definition]))
  const availableTools: ReadonlySet<string> = new Set(byName.keys())
  return definitions.map((definition) => routeTool(definition, byName, availableTools))
}

function routeTool(definition: ToolDefinition, byName: ReadonlyMap<string, ToolDefinition>, availableTools: ReadonlySet<string>): ToolDefinition {
  return {
    ...definition,
    execute: async (rawArgs: unknown, exec: ToolExec): Promise<unknown> => {
      const decision = decideRouting(definition.name as ToolName, rawArgs, { cwd: resolveCwd(exec), availableTools })
      if (decision.kind === 'pass') return definition.execute(rawArgs, exec)
      const target = byName.get(decision.toTool)
      if (target === undefined) {
        throw new DecompileError('E_INTERNAL', `Routing target ${decision.to} is not registered.`, {
          hint: 'This is a routing table invariant; please report it with the tool name and mode.',
        })
      }
      const result = await target.execute(decision.alignedArgs, exec)
      return annotateRoutedResult(result, decision.provenance)
    },
  }
}