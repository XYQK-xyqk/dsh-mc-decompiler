/** Argument parsing for `mc_mod_workspace` (seventh tool). */

import { COPYRIGHT_REMINDER } from '../copyright.js'
import { DecompileError } from '../core/errors.js'
import {
  asBoolean,
  asNumber,
  asString,
  COMMON_DESCRIPTIONS,
  deprecationNotes,
  oneOf,
  resolveWrite,
} from '../common/coerce.js'
import { WORKSPACE_ACTIONS, WORKSPACE_MODES, type WorkspaceAction, type WorkspaceMode } from './types.js'
import { normalizeWorkflowDefinition, PIPELINE_PRESETS, type PipelinePreset, type WorkflowDefinition } from './workflows.js'

export const WORKSPACE_TOOL_NAME = 'mc_mod_workspace'

const MAPPING_SOURCES = ['auto', 'mojang', 'srg', 'intermediary', 'yarn', 'file'] as const

export interface WorkspaceToolArgs {
  mode: WorkspaceMode
  action: WorkspaceAction
  cwd: string
  /** Workspace name or slug; defaults to the active workspace. */
  name?: string
  /** Project root to bind on create. */
  root?: string
  kind: 'project' | 'library'
  loader?: string
  mcVersion?: string
  modId?: string
  /** add-report / add-draft: file to copy in. explain: a log file to read. */
  path?: string
  /** remember: fact key. add-draft: draft title. */
  label?: string
  /** remember: fact value. add-draft: inline draft text. */
  note?: string
  /** explain: the error text. */
  error?: string
  /** explain: what you were doing, to focus the chain. */
  question?: string
  /** checkpoint: which saved sweep to inspect or clear. */
  key?: string
  /** reports export: where the three tier files go (default: next to the source report). */
  outputDir?: string
  /** pipeline: which preset chain to run. */
  preset: PipelinePreset
  /** pipeline: a custom declarative DAG (v4.0.0); takes precedence over `preset`. */
  workflow?: WorkflowDefinition | string | Record<string, unknown>
  /** pipeline auto-probed presets: the jar file or the mod project directory to probe. */
  target?: string
  /** pipeline audit-full: the jar to audit. */
  jarPath?: string
  /** pipeline: local mapping file, used as-is when a jar turns out to be obfuscated. */
  mappingsPath?: string
  /** pipeline: mapping source for an obfuscated jar (default: suggested by the probe for the detected loader). */
  mappingsSource?: string
  /** pipeline audit-full: ownership confirmation, required by the audit stages. */
  iOwnTheRights?: boolean
  /** workspace action=route: the natural-language goal to classify. */
  text?: string
  /** pipeline (v4.1.0): save stage results + trace under this key for a later resume. */
  checkpoint?: string
  /** pipeline: continue from the saved checkpoint with the same key. */
  resume: boolean
  /** pipeline: also write the merged workflow findings as a SARIF 2.1.0 log at this path. */
  sarifPath?: string
  dryRun: boolean
  /** v3.0.0: deprecation notes, carried into the report so the caller learns the new spelling. */
  notes: string[]
  maxFiles: number
}

export interface ParseWorkspaceOptions {
  cwd: string
  enabled: boolean
}

export function parseWorkspaceArgs(raw: Record<string, unknown>, options: ParseWorkspaceOptions): WorkspaceToolArgs {
  if (options.enabled !== true) {
    throw new DecompileError('E_WORKSPACE_DISABLED', 'the workspace module is disabled', {
      hint: 'Set `enableWorkspace: true` in the dsh-mc-decompiler plugin config and reload the plugin.',
    })
  }
  const mode = oneOf(raw, 'mode', WORKSPACE_MODES, 'context') as WorkspaceMode
  const action = oneOf(raw, 'action', WORKSPACE_ACTIONS, mode === 'workspace' ? 'show' : 'list') as WorkspaceAction

  // v3.0.0 contracts. `root` and `jarPath` stay as they are: this tool is the one
  // where `path` already means three different things depending on the action.
  const write = resolveWrite(raw, { defaultWhenOmitted: true })
  const notes = deprecationNotes(write, 'write')

  const args: WorkspaceToolArgs = {
    mode,
    action,
    notes,
    cwd: options.cwd,
    name: asString(raw.name),
    root: asString(raw.root),
    kind: oneOf(raw, 'kind', ['project', 'library'] as const, 'project') === 'library' ? 'library' : 'project',
    loader: asString(raw.loader),
    mcVersion: asString(raw.mcVersion),
    modId: asString(raw.modId),
    path: asString(raw.path),
    label: asString(raw.label),
    note: asString(raw.note),
    error: asString(raw.error) ?? asString(raw.sample),
    question: asString(raw.question),
    key: asString(raw.key),
    outputDir: asString(raw.outputDir),
    preset: oneOf(raw, 'preset', PIPELINE_PRESETS, 'audit-full'),
    target: asString(raw.target),
    jarPath: asString(raw.jarPath),
    mappingsPath: asString(raw.mappingsPath),
    mappingsSource: asString(raw.mappingsSource),
    iOwnTheRights: asBoolean(raw.iOwnTheRights, false),
    text: asString(raw.text),
    checkpoint: asString(raw.checkpoint),
    resume: asBoolean(raw.resume, false),
    sarifPath: asString(raw.sarifPath),
    dryRun: !write.value,
    maxFiles: asNumber(raw.maxFiles, 2_000, 1, 200_000) ?? 2_000,
  }

  if (mode === 'workspace') {
    if (action === 'route' && (args.text ?? '').trim() === '' && (args.target ?? args.path ?? '').trim() === '') {
      throw new DecompileError('E_BAD_ARGUMENT', 'workspace action="route" needs `text` (the goal) and/or `target` (a jar or project path)', {
        hint: 'Pass a goal such as text="把这个 jar 反编译并检查混淆", optionally with target="build/libs/my-mod.jar".',
      })
    }
    if ((action === 'create' || action === 'delete' || action === 'switch') && (args.name ?? '').trim() === '') {
      throw new DecompileError('E_BAD_ARGUMENT', `workspace ${action} needs \`name\``, {
        hint: 'Pass a short name such as "my-mod" — it becomes the directory name under the store root.',
      })
    }
    if (action === 'add-report' && (args.path ?? '').trim() === '') {
      throw new DecompileError('E_BAD_ARGUMENT', 'workspace add-report needs `path` (the report file to attach)', {
        hint: 'Point path at a report the other tools wrote, e.g. docs/reports/2026-11-20-audit.md.',
      })
    }
    if (action === 'add-draft' && (args.path ?? '').trim() === '' && (args.note ?? '').trim() === '') {
      throw new DecompileError('E_BAD_ARGUMENT', 'workspace add-draft needs `path` or `note`', {
        hint: 'Either attach an existing file with path, or pass the text inline with note (label becomes the file name).',
      })
    }
    if (action === 'remember' && ((args.label ?? '').trim() === '' || (args.note ?? '').trim() === '')) {
      throw new DecompileError('E_BAD_ARGUMENT', 'workspace remember needs `label` (the key) and `note` (the value)', {
        hint: 'e.g. label="goal", note="port the ore pipeline to 1.21.1".',
      })
    }
    if (action === 'forget' && (args.label ?? '').trim() === '') {
      throw new DecompileError('E_BAD_ARGUMENT', 'workspace forget needs `label`', {
        hint: 'Pass the fact key to drop, e.g. label="goal".',
      })
    }
  }

  if (mode === 'pipeline') {
    if (args.resume && args.checkpoint === undefined) {
      throw new DecompileError('E_BAD_ARGUMENT', 'pipeline resume=true needs `checkpoint` (the saved key to continue from)', {
        hint: 'Pass the same key a previous run saved, e.g. checkpoint="wf-resume" resume=true.',
      })
    }
    if (raw.workflow !== undefined) {
      // v4.0.0: a custom declarative DAG takes precedence over `preset`.
      // Normalise (and validate) it here so a malformed workflow fails before any stage runs.
      args.workflow = normalizeWorkflowDefinition(raw.workflow)
      const target = (args.target ?? args.jarPath ?? args.root ?? '').trim()
      if (target === '') {
        throw new DecompileError('E_BAD_ARGUMENT', 'pipeline with a custom workflow needs `target` (a .jar file or a mod project directory)', {
          hint: 'Pass target pointing at the mod jar or the mod project root — the workflow runs on that target.',
        })
      }
      args.target = target
    } else if (args.preset === 'audit-full') {
      if ((args.jarPath ?? '').trim() === '') {
        throw new DecompileError('E_BAD_ARGUMENT', 'pipeline audit-full needs `jarPath` (the jar to audit)', {
          hint: 'Pass the mod jar, e.g. jarPath="build/libs/my-mod-1.0.0.jar". release-full takes `root` instead.',
        })
      }
      if (args.iOwnTheRights !== true) {
        throw new DecompileError('E_OWNERSHIP_NOT_CONFIRMED', COPYRIGHT_REMINDER, {
          hint: 'Pass iOwnTheRights: true only for jars you wrote or are licensed to analyse.',
        })
      }
    } else if (args.preset === 'release-full' || args.preset === 'fix-loop') {
      if ((args.root ?? '').trim() === '') {
        throw new DecompileError('E_BAD_ARGUMENT', 'pipeline release-full needs `root` (the mod project directory)', {
          hint: 'Pass the project root, e.g. root="D:/mods/my-mod".',
        })
      }
    } else {
      const target = (args.target ?? args.jarPath ?? args.root ?? '').trim()
      if (target === '') {
        throw new DecompileError('E_BAD_ARGUMENT', `pipeline ${args.preset} needs \`target\` (a .jar file or a mod project directory)`, {
          hint: 'Pass target pointing at the mod jar or the mod project root — autoProbe detects which one it is and rejects the wrong kind before any stage runs.',
        })
      }
      args.target = target
    }
    if (args.mappingsSource !== undefined && !(MAPPING_SOURCES as readonly string[]).includes(args.mappingsSource)) {
      throw new DecompileError('E_BAD_ARGUMENT', `pipeline mappingsSource "${args.mappingsSource}" is not supported`, {
        hint: `Use one of: ${MAPPING_SOURCES.join(', ')}.`,
      })
    }
  } else if (args.resume || args.checkpoint !== undefined || args.sarifPath !== undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', '`checkpoint`, `resume` and `sarifPath` are only valid with mode="pipeline"', {
      hint: 'Remove them for other workspace modes; pipeline resume uses mode="pipeline", checkpoint="<key>", resume=true.',
    })
  }

  if (mode === 'explain' && (args.error ?? '').trim() === '' && (args.path ?? '').trim() === '') {
    throw new DecompileError('E_BAD_ARGUMENT', 'explain needs `error` (the message or stack trace) or `path` (a log file)', {
      hint: 'Paste the crash line as error, or point path at logs/latest.log.',
    })
  }

  if (mode === 'checkpoint') {
    if (action !== 'list' && action !== 'show' && action !== 'clear') {
      throw new DecompileError('E_BAD_ARGUMENT', `checkpoint does not support action "${action}"`, {
        hint: 'checkpoint takes action="list", "show" (needs key) or "clear" (needs key).',
      })
    }
    if (action !== 'list' && (args.key ?? '').trim() === '') {
      throw new DecompileError('E_BAD_ARGUMENT', `checkpoint ${action} needs \`key\``, {
        hint: 'Run action="list" first: every saved checkpoint is printed with its key.',
      })
    }
  }

  if (mode === 'reports') {
    if (action !== 'list' && action !== 'export' && action !== 'sarif') {
      throw new DecompileError('E_BAD_ARGUMENT', `reports does not support action "${action}"`, {
        hint: 'reports takes action="list", action="export" (three tiers) or action="sarif" (one SARIF 2.1.0 log); the last two need path to a report JSON.',
      })
    }
    if (action !== 'list' && (args.path ?? '').trim() === '') {
      throw new DecompileError('E_BAD_ARGUMENT', `reports ${action} needs \`path\` (the report JSON to convert)`, {
        hint: action === 'sarif'
          ? 'Point path at the .raw.json a previous run wrote, or at any mc_mod_* report JSON; the log lands as <name>.sarif.'
          : 'Point path at the .raw.json a previous run wrote, or at any mc_mod_* report JSON.',
      })
    }
  }

  return args
}

export const workspaceParameters = {
  type: 'object',
  additionalProperties: false,
  required: ['mode'],
  properties: {
    mode: { type: 'string', enum: [...WORKSPACE_MODES], description: 'workspace = manage saved workspaces (or action="route" to classify a goal); context = read the active project context back; explain = root-cause chain for an error sample; checkpoint = inspect or clear resumable-analysis state; reports = list attached reports and re-export them as tiers or as one SARIF log; pipeline = run a preset or custom declarative workflow and merge the overview.' },
    action: { type: 'string', enum: [...WORKSPACE_ACTIONS], description: 'workspace mode: list | create | switch | show | delete | add-report | add-draft | remember | forget | route. checkpoint: list | show | clear. reports: list | export | sarif.' },
    name: { type: 'string', description: 'Workspace name or slug. Defaults to the active workspace.' },
    root: { type: 'string', description: 'create: the project (or jar library) directory this workspace points at.' },
    kind: { type: 'string', enum: ['project', 'library'], description: 'create: is this a mod project or a directory of jars?' },
    loader: { type: 'string', description: 'create: forge | neoforge | fabric. Detected from gradle.properties / build files when omitted.' },
    mcVersion: { type: 'string', description: 'create: Minecraft version. Detected when omitted.' },
    modId: { type: 'string', description: 'create: mod id. Detected when omitted.' },
    path: { type: 'string', description: 'add-report / add-draft: file to attach. explain: a log file to read as the sample. reports export / sarif: the report JSON to convert.' },
    label: { type: 'string', description: 'remember: the fact key. add-draft: the draft file name. forget: the key to drop.' },
    note: { type: 'string', description: 'remember: the fact value. add-draft: inline draft text (used when path is omitted).' },
    error: { type: 'string', description: 'explain: the error text, stack trace or crash excerpt.' },
    question: { type: 'string', description: 'explain: what you were trying to do, to focus the chain.' },
    key: { type: 'string', description: 'checkpoint: the saved sweep key, as printed by action="list".' },
    outputDir: { type: 'string', description: 'reports export: directory for the three tier files (default: next to the source report).' },
    preset: { type: 'string', enum: [...PIPELINE_PRESETS], description: 'pipeline: audit-full chains preflight → obfuscation-pipeline → risk-report → license-audit over a jar (jarPath); release-full chains dependency-check → recipe-audit → cross-platform-precheck → release-check over a project root; fix-loop chains cross-platform-precheck → recipe-audit → perf-scan and then runs refactor-patch in autofix mode over the findings, leaving a patch in patches/refactor-suggestions.patch. The auto-probed presets take `target`: reverse-inspect (jar: probe → preflight → obfuscation-pipeline → decompile with auto-mounted mappings → strings); security-audit (jar: probe → preflight → obfuscation-pipeline → risk-report → strings → taint-flow when deep analysis is enabled → license-audit); migration-check (project directory: probe → dependency-check → recipe-audit → semantic-migrate → cross-platform-precheck). Default audit-full.' },
    workflow: { oneOf: [{ type: 'object' }, { type: 'string' }], description: 'pipeline (v4.0.0): a custom declarative DAG, as an object or a JSON string. Shape: { id?, title?, description?, accepts?: ["jar"|"workspace"], stages: [{ id?, tool: decompiler|audit|forward|bridge, mode, needs?: [stageId], when?: "<safe expression>", onFailure?: continue|degrade|skip|abort, inputs?: { arg: "$stages.<id>.data.<field>" | literal }, args?: {...}, deep?, usesMapping?, usesForwardTarget?, patchFromFindings?, targets? }] }. Stage ids default to the mode; `needs` defaults to the previous stage. Inputs resolve against { target, targetKind, probe, mapping, preset, stages.<id>.{ok,skipped,degraded,reason,summary,findings,findingCount,data} } — prefix a literal with "$$". A custom workflow auto-probes the target and sets custom=true. Takes precedence over preset.' },
    target: { type: 'string', description: 'pipeline auto-probed presets (reverse-inspect, migration-check, security-audit): the path to the mod jar or the mod project directory. autoProbe detects kind, loader, Minecraft version and obfuscation; a wrong kind is reported before any stage runs.' },
    jarPath: { type: 'string', description: 'pipeline audit-full: the jar to audit (required for that preset).' },
    mappingsPath: { type: 'string', description: 'pipeline: path to a local mapping table (ProGuard / TSRG / TINY / CSV). When an obfuscated jar is detected it is mounted before the decompile stage; without it the probe-suggested source for the detected loader is used.' },
    mappingsSource: { type: 'string', enum: [...MAPPING_SOURCES], description: 'pipeline: mapping source to mount for an obfuscated jar. Omit or "auto" to use the probe suggestion (srg for forge/neoforge, yarn for fabric/quilt, mojang otherwise); "file" needs mappingsPath.' },
    iOwnTheRights: { type: 'boolean', description: 'pipeline: confirms you wrote the jar or hold a licence that permits analysing it. Required for the jar presets: audit-full, reverse-inspect and security-audit.' },
    text: { type: 'string', description: 'workspace action="route": a natural-language goal, a jar path, a project path or a crash sample. Returns ranked tool/mode candidates with suggested args and missing preconditions; it never calls a tool and never fills a consent flag.' },
    checkpoint: { type: 'string', description: 'pipeline (v4.1.0): save the completed stage results and execution trace under this key. A later run with the same key, workflow and target can pass resume=true to continue after the failed stage.' },
    resume: { type: 'boolean', description: 'pipeline: continue from the checkpoint named by `checkpoint` (same workflow, target and options). Completed stages are reported with status "resumed" and are not re-run; a mismatched checkpoint is rejected with PIPELINE_CHECKPOINT_MISMATCH.' },
    sarifPath: { type: 'string', description: 'pipeline: also write the merged workflow findings as a SARIF 2.1.0 log to this path (relative paths resolve against cwd). Honours write:false as a dry run (PIPELINE_SARIF_DRY_RUN).' },
    write: { type: 'boolean', description: COMMON_DESCRIPTIONS.write },
    dryRun: { type: 'boolean', description: 'Report what would be recorded without writing the store. Deprecated in v3.0.0 — use `write` (the inverse).' },
    maxFiles: { type: 'number', description: 'explain: cap on project files read while looking for the symbol (default 2000).' },
  },
} as const
