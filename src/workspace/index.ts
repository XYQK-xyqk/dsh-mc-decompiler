/**
 * `mc_mod_workspace` — the seventh tool: the memory the other six do not have.
 *
 * Six modes, all of them about carrying context between calls:
 *   workspace  — create / switch / list / delete named workspaces, attach reports and drafts
 *   context    — the arguments the next call should use, read back from the active workspace
 *   explain    — a failure sample in, a reasoning chain of hypotheses and checks out
 *   checkpoint — list / show / clear the resumable state a long deep sweep left behind
 *   reports    — list the attached reports, and re-export one as summary / detailed / raw
 *   pipeline   — run a preset chain of read-only stages and merge them into one overview
 *
 * The store is a JSON index plus a directory per workspace under the DSH home; nothing
 * is read from it except by these modes.
 */

import type { ToolDefinition } from '../types.js'
import { toLossless } from '../util/json.js'
import { moduleReportSchema, renderModuleReport } from '../common/module.js'
import { WORKSPACE_TOOL_NAME, workspaceParameters, parseWorkspaceArgs } from './schema.js'
import { runWorkspace } from './run.js'
import { WORKSPACE_MODES, WORKSPACE_MODE_SUMMARY } from './types.js'
import { storeRoot } from './store.js'
import type { PluginConfig } from '../config.js'

export { WORKSPACE_TOOL_NAME }

const MODE_TABLE = WORKSPACE_MODES.map((mode) => `  ${mode.padEnd(9)} — ${WORKSPACE_MODE_SUMMARY[mode]}`).join('\n')

export const WORKSPACE_DESCRIPTION = [
  'Remembers a project across calls: its root, loader, Minecraft version, mod id, the reports you attached and the facts you told it — then hands the next tool call its arguments instead of making you retype them.',
  '',
  `Store: ${storeRoot()} (override with MC_WORKSPACE_HOME). It holds paths, names and notes; source code is copied in only when you attach a file.`,
  '',
  'MODES (the `mode` parameter):',
  MODE_TABLE,
  '',
  'What each mode answers:',
  '  workspace — the nine `action` values: list, create, switch, show, delete, add-report, add-draft, remember, forget. `create` reads the project to fill in loader / mcVersion / modId; `remember` overrides anything it detected, because what you say beats what was guessed.',
  '  context   — the resolved arguments for the next call (root, target, loader, modId), the ready-to-paste calls, and a warning when the project on disk no longer matches what the workspace remembers.',
  '  explain   — a crash sample, log path or E_* code in, a reasoning chain out: what the shape means, what to hypothesise, what to check first, and which of the other tools settles it. Also looks up where the failing symbol appears in your sources.',
  '  checkpoint — the resumable state of long deep analyses: which entries a sweep already finished, how far it got, and how to delete it. `list` needs nothing, `show` and `clear` take a `key`. Resuming itself happens in mc_mod_audit (`checkpoint` + `resume`); this mode is the read-only window onto it.',
  '  reports   — `list` shows the reports attached to the active workspace; `export` takes the path of any report JSON and writes three files next to it: `.summary.md` for a chat answer, `.detailed.md` for a review, `.raw.json` for a diff or a dashboard.',
  '  pipeline  — one call runs a preset chain of read-only stages over a jar or a project root, merges every stage summary and finding into one overview, and attaches that overview to the active workspace. `preset="audit-full"` takes `jarPath` and chains preflight → obfuscation-pipeline → risk-report → license-audit; `preset="release-full"` takes `root` and chains dependency-check → recipe-audit → cross-platform-precheck → release-check. A stage that fails is reported as a failed stage; a module disabled in the config is listed as skipped.',
  '',
  'BOUNDARIES: this tool never reads or writes your mod — `create` detects flavour from build files and stops there. Workspaces are keyed by name, so two projects never share context, and `delete` removes the store copy, not your project. `explain` matches known failure shapes: an unknown shape gets the generic triage chain, not a guess, and it does not run your project, read a crash log it was not given, or claim a root cause it cannot check. `checkpoint` only ever sees names of finished entries — never bytecode or findings. `reports export` re-renders a saved report; it does not re-run the analysis, so an old report stays an old report.',
  '',
  'Args: mode, action, name, root, kind (project|library), loader, mcVersion, modId, path (a report to attach / a log to read / the report JSON to export), label, note, error (the failure text), question, key (checkpoint), outputDir (export target), preset (pipeline: audit-full | release-full), jarPath (pipeline audit-full), iOwnTheRights (pipeline audit-full), dryRun, maxFiles.',
  `Allowed modes: ${WORKSPACE_MODES.join(', ')}.`,
  '',
  'Example: mode="workspace" action="create" name="my-mod" root="D:/mods/my-mod" — then mode="context" returns target="neoforge 1.21.1" so later calls can omit it.',
].join('\n')

function resolveCwd(cwd: string | undefined, fallback: string): string {
  return cwd === undefined || cwd === '' ? fallback : cwd
}

export function makeWorkspaceTool(config: PluginConfig, cwd = process.cwd()): ToolDefinition {
  const tool = {
    name: WORKSPACE_TOOL_NAME,
    description: WORKSPACE_DESCRIPTION,
    parameters: workspaceParameters,
    output: {
      schema: moduleReportSchema(WORKSPACE_MODES),
      render: renderModuleReport,
    },
    timeoutMs: 120_000,
    async execute(raw: Record<string, unknown>, context: { signal?: AbortSignal } = {}) {
      const args = parseWorkspaceArgs(raw, { cwd: resolveCwd(undefined, cwd), enabled: config.enableWorkspace })
      // The store touches the filesystem, so an aborted call must not write: the three
      // runners honour dryRun, and this is the cheapest place to add the same guard.
      if (context.signal?.aborted === true) args.dryRun = true
      const report = await runWorkspace(args, {
        signal: context?.signal,
        auditEnabled: config.enableAudit,
        forwardEnabled: config.enableForward,
      })
      return toLossless(report)
    },
  }
  return tool as unknown as ToolDefinition
}