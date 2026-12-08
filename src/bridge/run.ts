/** Mode dispatch for `mc_mod_bridge` (sixth tool). */

import { DecompileError } from '../core/errors.js'
import type { ModuleReport } from '../common/module.js'
import type { BridgeToolArgs } from './schema.js'
import { runCleanup } from './cleanup.js'
import { runSearch } from './search.js'
import { runGuard } from './guard.js'
import { runVersionDiff } from './versiondiff.js'
import { runExtractLogic } from './extract-logic.js'
import { runSemanticDiff } from './semanticdiff.js'

export interface RunBridgeContext {
  signal?: AbortSignal
}

/**
 * v3.0.0 envelope: the dispatch below returns a report from every branch, so the
 * deprecated-spelling notes are appended once, here, instead of in each mode.
 */
export async function runBridge(args: BridgeToolArgs, context: RunBridgeContext = {}): Promise<ModuleReport> {
  const report = await dispatchBridge(args, context)
  if (args.notes.length > 0) report.notes.push(...args.notes)
  return report
}

async function dispatchBridge(args: BridgeToolArgs, context: RunBridgeContext = {}): Promise<ModuleReport> {
  const signal = context.signal
  switch (args.mode) {
    case 'cleanup':
      return runCleanup(args)
    case 'search':
      return runSearch(args)
    case 'guard':
      return runGuard(args)
    case 'version-diff':
      return runVersionDiff(args, signal)
    case 'extract-logic':
      return runExtractLogic(args, signal)
    case 'semantic-diff':
      return runSemanticDiff(args, signal)
    default:
      throw new DecompileError('E_BAD_ARGUMENT', `unsupported bridge mode: ${String(args.mode)}`)
  }
}
