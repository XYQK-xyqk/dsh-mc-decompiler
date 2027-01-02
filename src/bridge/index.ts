/**
 * `mc_mod_bridge` — the sixth tool: the seam between audit and authoring.
 *
 * Six modes, and each one moves work in a single direction:
 *   cleanup      — decompiled library  →  readable template
 *   search       — library ⇄ project   →  where does this symbol live
 *   guard        — audit rules         →  source-level guard rules
 *   version-diff — old tree vs new tree →  is this API change breaking
 *   extract-logic — decompiled tree →  the classes that port, with a licence banner
 *   semantic-diff — old tree vs new tree →  rewrite, small edit, or logic change
 */

import type { ToolDefinition } from '../types.js'
import { toLossless } from '../util/json.js'
import { moduleReportSchema, renderModuleReport } from '../common/module.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { BRIDGE_TOOL_NAME, bridgeParameters, parseBridgeArgs } from './schema.js'
import { runBridge } from './run.js'
import { BRIDGE_MODES, BRIDGE_MODE_SUMMARY } from './types.js'
import type { PluginConfig } from '../config.js'

export { BRIDGE_TOOL_NAME }

const MODE_TABLE = BRIDGE_MODES.map((mode) => `  ${mode.padEnd(12)} — ${BRIDGE_MODE_SUMMARY[mode]}`).join('\n')

export const BRIDGE_DESCRIPTION = [
  '⚠️ COPYRIGHT — READ FIRST. This tool moves code between a decompiled mod library and a project you are writing. Cleaning a decompiled class is fine only for jars you wrote or are explicitly licensed to study; never republish another author\'s source or ship a template derived from it without checking their licence.',
  '',
  'Bridge between the audit side (compiled jars) and the authoring side (your sources). It never runs the mod, never downloads anything, and never touches the input tree in place.',
  '',
  'MODES (the `mode` parameter):',
  MODE_TABLE,
  '',
  'What each mode answers:',
  '  cleanup — removes decompiler residue (`// $VF: synthetic method`, `/* synthetic */`, `/* compiled code */`) into a new template tree and, when mappings are given, renames obfuscated classes, methods and fields so the result reads like source.',
  '  search  — one query over two trees: the decompiled library and your project. Reports whether the symbol exists, where, and whether both sides already have it.',
  '  guard   — derives source-level guard rules from an audit rule library (or the built-in baseline), scans every Java line, and writes `mc-mod-guard-rules.json` so the rule set travels with the project.',
  '  version-diff — compares two decompiled trees at the signature level (classes, methods, fields, descriptors, visibility) and grades the change: same / compatible / review / breaking. Method bodies, comments and local names are ignored, so a re-decompiled tree compares clean.',
  '  extract-logic — copies only the classes that compile against the JDK alone (no platform import) into a template, reports the pure-looking methods inside glue classes as candidates, and stamps every output file with a copyright banner. Requires iOwnTheRights: true.',
  '  semantic-diff — compares two trees by method shape: structural tokens, literals and identifiers separately, so "reformatted" (rewrite) is distinguishable from "one comparison flipped" (logic-changed).',
  '',
  'BOUNDARIES: cleanup copies, never edits in place; mappings are applied only to the copy. Guard matches lines of source text — it is a lint, not a proof, and it does not replace audit mode="rules" on the built jar. version-diff reads source signatures only: it cannot see a change that keeps the signature but alters behaviour. extract-logic copies whole classes only — it never cuts a method out of one, because a half-copied class is worse than none — and it does not deobfuscate, so run cleanup first. semantic-diff compares shapes, not meaning: two genuinely different implementations of the same idea can share a shape, and a renamed constant can look like a rewrite. Nothing here decompiles, downloads or executes.',
  '',
  'Args: sourceDir (cleanup/extract-logic: the decompiled tree; version-diff/semantic-diff: the older tree), target (search/version-diff/semantic-diff: the newer tree or project; defaults to cwd), compareTarget (search/version-diff/semantic-diff: the newer tree or project), query (search), mappingsSource + mcVersion / mappingsPath (cleanup), rulesPath (guard), outputDir, regex, caseSensitive, writeRules, write, overwrite, maxFiles, iOwnTheRights (extract-logic).',
  `Allowed modes: ${BRIDGE_MODES.join(', ')}.`,
  '',
  '> ' + COPYRIGHT_NOTICE,
].join('\n')

export interface AuditlikeConfig {
  enableBridge: boolean
}

function resolveCwd(cwd: string | undefined, fallback: string): string {
  return cwd === undefined || cwd === '' ? fallback : cwd
}

export function makeBridgeTool(config: PluginConfig, cwd = process.cwd()): ToolDefinition {
  const tool = {
    name: BRIDGE_TOOL_NAME,
    description: BRIDGE_DESCRIPTION,
    parameters: bridgeParameters,
    output: {
      schema: moduleReportSchema(BRIDGE_MODES),
      render: renderModuleReport,
    },
    timeoutMs: 600_000,
    async execute(raw: Record<string, unknown>, context: { signal?: AbortSignal } = {}) {
      const args = parseBridgeArgs(raw, { cwd: resolveCwd(undefined, cwd), enabled: config.enableBridge })
      const report = await runBridge(args, { signal: context.signal })
      return toLossless(report)
    },
  }
  return tool as unknown as ToolDefinition
}
