/**
 * dsh-mc-decompiler — a DSH tool plugin.
 *
 * Registers one model tool, `decompile_mc_mod_jar`, backed by Vineflower, and
 * installs a copyright reminder into the agent's system prompt so the rule is
 * present before the tool is ever considered.
 *
 * Loader contract (same shape as the shipped `dsh-context7` plugin):
 *   export const name, export const inject = ['tools'], export const Config,
 *   export function apply(ctx, config)
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { makeAuthoringTool, AUTHORING_TOOL_NAME } from './author/index.js'
import { makeToolkitTool, TOOLKIT_TOOL_NAME } from './toolkit/index.js'
import { makeAuditTool, AUDIT_TOOL_NAME } from './audit/index.js'
import { makeForwardTool, FORWARD_TOOL_NAME } from './forward/index.js'
import { makeBridgeTool, BRIDGE_TOOL_NAME } from './bridge/index.js'
import { makeWorkspaceTool, WORKSPACE_TOOL_NAME } from './workspace/index.js'
import { AUTHORING_NOTICE } from './copyright.js'
import { Config, normalizeConfig, type PluginConfig } from './config.js'
import { COPYRIGHT_REMINDER, setCopyrightNotice } from './copyright.js'
import { toDecompileError } from './core/errors.js'
import { appendHistory, resolveHistoryPath } from './core/history.js'
import { notesForRawArgs } from './common/coerce.js'
import { envelopDecompileReport } from './common/envelope.js'
import { createRoutedTools } from './registry/middleware.js'
import { INTENT_ROUTING_PROMPT } from './registry/intent.js'
import { executeDecompileTool } from './tool/execute.js'
import { renderReport, reportSchema } from './tool/render.js'
import { parameters } from './tool/schema.js'
import type { PluginContext, ToolDefinition, ToolExec } from './types.js'

/** Cordis plugin name; must match the package name used in the bundle patch. */
export const name = 'dsh-mc-decompiler'

/** Services requested from the Cordis context. */
export const inject = ['tools']

/** The model-facing tool name. */
export const TOOL_NAME = 'decompile_mc_mod_jar'

export { Config }
export { AUTHORING_TOOL_NAME }
export { TOOLKIT_TOOL_NAME }
export { AUDIT_TOOL_NAME }
export { FORWARD_TOOL_NAME }
export { BRIDGE_TOOL_NAME }
export { WORKSPACE_TOOL_NAME }

/**
 * System-prompt nudge for the workspace tool: it only pays off if the model reads the
 * context before typing arguments, so the reminder says exactly that.
 */
export const WORKSPACE_NOTICE = [
  'mc_mod_workspace is the memory for the other tools: a named workspace records a project root, loader, Minecraft version and mod id once, and mode="context" reads them back.',
  'Prefer it over retyping root/target/loader in every call: run mode="context" first (it needs no arguments), then pass the returned values to mc_mod_audit, mc_mod_forward, mc_mod_toolkit or mc_mod_bridge.',
  'When a build or launch fails, paste the first exception line or a log path into mode="explain": it returns a reasoning chain (hypothesis, check, fix) and names the tool that settles each step.',
  'Workspaces hold paths and notes, never your source code (only files you explicitly attach), and are isolated per name.',
].join('\n')

export const TOOL_DESCRIPTION = [
  '⚠️ COPYRIGHT — READ FIRST. This tool decompiles Minecraft Java Edition mod jars. Use it ONLY on jars the user wrote themselves, or that they are explicitly licensed (or whose open-source licence permits it) to study. Before calling it, state the copyright risk to the user and get their confirmation that they own the jar, then pass iOwnTheRights: true. Never use it on third-party closed-source mods, and never help redistribute decompiled sources of an "All Rights Reserved" mod.',
  '',
  'What it does: opens a Fabric / Quilt / Forge / NeoForge mod jar without extracting it, parses fabric.mod.json, quilt.mod.json, META-INF/mods.toml, META-INF/neoforge.mods.toml and META-INF/MANIFEST.MF, reports the loader with the evidence that decided it, extracts every Mixin configuration plus mixin->target edges from refmaps (and reads @Mixin(targets=...) straight from the class files). Decompilation is done by Vineflower (default), Fernflower, CFR or Procyon — pick one with `decompiler` / `decompilerPath`.',
  '',
  'Modes: inspect (metadata only, no Java needed) · preflight (risk scan: corruption, obfuscation, MC version, Java target) · decompile (writes .java sources) · structure (class/method outline read from the class files) · search (grep a decompiled tree) · preview (self-contained HTML with Java syntax highlighting) · diff (compare two source trees, optional HTML) · resources (extract json/lang/models/textures/shader/sound) · batch (queue several jars, runs in the background) · batch-status / batch-control (poll, pause, resume, cancel, recover) · mixin (hooks, targets and @At points) · bytecode (javap/ASM-shaped listing for classes that fail to decompile) · strings (hard-coded literals, deduplicated per class) · risks (command exec, file IO, network, reflection, native, classloading) · signature (digest + signer check, detects tampering) · graph (Mermaid call/inheritance diagram) · changelog (bundled log, or a diff summary against an older jar) · gradle (scaffold an importable Gradle project) · metadata (rendered fabric.mod.json / mods.toml / mcmod.info) · dependencies (declared mod dependencies) · uml (PlantUML/Markdown hierarchy) · package (layered zip: sources/resources/meta) · history (recent runs) · dependencies.',
  '',
  'Deobfuscation: pass mappingsSource (auto | mojang | srg | intermediary | yarn | file) plus mcVersion to download the matching mapping table, then decompiled files are renamed to readable paths (rename=true by default) and class/member names are rewritten inside the sources by passing renameContent=true (default false; SRG members m_/f_ and mixin annotation strings are handled too). "auto" picks srg for Forge/NeoForge, yarn for Fabric/Quilt, mojang otherwise. Downloads are cached under ~/.dsh/cache/dsh-mc-decompiler/mappings; pass mappingsPath with a local ProGuard/TSRG/TINY file to stay offline.',
  '',
  'Vanilla classpath: missing net.minecraft.* classes are resolved by mounting the matching Minecraft client jar found under .minecraft/versions, %APPDATA%\\.minecraft or MC_JAR (config autoMountVanilla, default on; downloadVanillaJar stays off). Mounted jars are listed in the report.',
  '',
  'Cache and audit: identical decompile calls are served from a task cache (config taskCacheDir/taskCacheMaxAgeDays/taskCacheMaxMb; pass force:true to bypass, useCache:false to disable). Every allowed run appends one JSONL line to the compliance audit log (config auditLogPath, default ~/.dsh/logs/dsh-mc-decompiler/audit.jsonl).',
  '',
  'Recommended flow: mode="preflight" or "inspect" first (cheap, writes nothing; preflight blocks encrypted jars), then mode="decompile" with outputDir (a Gradle project is written next to the sources), then mode="search" / "structure" / "preview" / "graph" on the result, or mode="diff" to compare two versions.',

  'Jar-in-Jar: a Fabric-style jar can carry its real code inside META-INF/jars/*.jar. Pass includeNestedJars: true to unpack and process those payloads as well — each one gets its own subdirectory next to the parent output (directory format) or its own archive (jar format), and the report lists one nestedJarResults entry per payload. nestedJarFilter narrows the set by glob on the entry name. Without the flag, a class-free host jar still gets the "extract one and run the tool on that file" next step. The scratch directory used for extraction is always removed, including on failure.',
  '',
  'Environment: Java 17+ (auto-detected via javaPath argument, plugin config, JAVA_HOME, then PATH). The decompiler jar is auto-detected via the per-call *Path argument, plugin config, DSH_<NAME>_JAR / <NAME>_JAR, <plugin>/vendor/<name>.jar, ./, ~/.dsh/tools/. When missing, the error lists every path tried and how to install it.',
  '',
  'Output: a structured report (jar facts, loader detection, mod metadata, mixin report, preflight risks, mapping summary, structure/search/resources/diff/preview results, environment probe, written-file stats, warnings, next steps) rendered as a compact markdown dossier that ends with the copyright notice.',
].join('\n')

/* -------------------------------------------------------------------------- */
/* plugin wiring                                                              */
/* -------------------------------------------------------------------------- */

function resolvePluginPackageRoot(): string {
  // lib/index.js -> package root, which holds vendor/ and package.json.
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, '..')
}

interface SystemPromptService {
  section?: (options: { name: string; order: number; text: string }) => () => void
}

/**
 * Build the tool definition. Exported so the smoke test can exercise the tool
 * headlessly without a Cordis context.
 */
export function makeTool(config: PluginConfig, pluginRoot: string): ToolDefinition {
  return {
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters,
    output: {
      schema: reportSchema,
      render: renderReport,
    },
    // Ceiling for the whole call. The Vineflower subprocess has its own, tighter
    // timeout, so the tool cannot hang past this bound.
    timeoutMs: 3_900_000,
    execute: async (rawArgs: unknown, exec: ToolExec) => {
      const cwd = resolveExecutionCwd(exec, config)
      const historyFile = resolveHistoryPath(config.historyLogPath)
      const startedAt = Date.now()
      const probe = rawArgs as { mode?: unknown; jarPath?: unknown } | null
      const mode = typeof probe?.mode === 'string' ? probe.mode : 'decompile'
      const jarPath = typeof probe?.jarPath === 'string' ? probe.jarPath : undefined
      try {
        const native = await executeDecompileTool(rawArgs, {
          cwd,
          pluginRoot,
          config,
          signal: exec?.signal,
        })
        // v3.0.0 envelope: the seven fields every tool reports, added at the edge
        // so the native sections stay where renderers and callers already read
        // them. History keeps the native report, which is what it summarizes.
        const report = envelopDecompileReport(native, notesForRawArgs(rawArgs))
        if (mode !== 'history') {
          await recordRun(historyFile, native, { mode, jarPath, startedAt, ok: true })
        }
        return report
      } catch (error) {
        await recordRun(historyFile, undefined, { mode, jarPath, startedAt, ok: false, error })
        throw toToolError(error)
      }
    },
  }
}

/**
 * The host renders a failed tool call as `Error: <message>` and nothing else,
 * so a `DecompileError`'s `hint` (the concrete repair step: download this jar,
 * pass this argument) would be dropped. Fold the hint into the message while
 * keeping `code` for programmatic callers.
 */
function toToolError(error: unknown): Error {
  const decompileError = toDecompileError(error)
  const parts = [decompileError.message]
  if (decompileError.hint !== undefined && decompileError.hint.trim() !== '') {
    parts.push(`Hint: ${decompileError.hint}`)
  }
  const wrapped = new Error(parts.join('\n'))
  ;(wrapped as Error & { code?: string }).code = decompileError.code
  return wrapped
}

function resolveExecutionCwd(exec: ToolExec | undefined, config: PluginConfig): string {
  const fromExec = (exec as unknown as { cwd?: unknown } | undefined)?.cwd
  if (typeof fromExec === 'string' && fromExec.trim() !== '') return fromExec
  if (config.outputRoot.trim() !== '') return config.outputRoot
  return process.cwd()
}

/** Cordis entry point. */
export function apply(ctx: PluginContext, rawConfig?: unknown): void {
  const config = normalizeConfig(rawConfig)
  // Before any tool is registered: the notice is read when a report is built,
  // and the wording is the operator's, not the plugin's.
  setCopyrightNotice(config.copyrightNotice)
  const pluginRoot = resolvePluginPackageRoot()

  if (ctx.tools === undefined) {
    throw new Error('dsh-mc-decompiler: the "tools" service is unavailable; is `inject = ["tools"]` honoured?')
  }

  const systemPrompt = ctx.get('systemPrompt') as SystemPromptService | undefined
  if (systemPrompt !== undefined && typeof systemPrompt.section === 'function') {
    ctx.effect(
      () =>
        systemPrompt.section?.({
          name: 'tool:decompile-mc-mod-jar',
          order: 115,
          text: COPYRIGHT_REMINDER,
        }),
      'decompile-mc-mod-jar: copyright reminder',
    )
  }

  // Tools are registered after every definition exists so the routing middleware
  // (v4.0.0) can see the whole profile: a route to a disabled module must be a
  // clear error, not an invocation of an unregistered tool.
  const registrations: Array<{ definition: ToolDefinition; label: string }> = []
  const tool = makeTool(config, pluginRoot)
  registrations.push({ definition: tool, label: 'decompile-mc-mod-jar: tool' })

  if (config.enableAuthoring) {
    if (systemPrompt !== undefined && typeof systemPrompt.section === 'function') {
      ctx.effect(
        () =>
          systemPrompt.section?.({
            name: `tool:${AUTHORING_TOOL_NAME}`,
            order: 116,
            text: AUTHORING_NOTICE,
          }),
        'author-mc-mod-code: originality reminder',
      )
    }
    const authoring = makeAuthoringTool(config)
    registrations.push({ definition: authoring, label: 'author-mc-mod-code: tool' })
  }

  if (config.enableToolkit) {
    if (systemPrompt !== undefined && typeof systemPrompt.section === 'function') {
      ctx.effect(
        () =>
          systemPrompt.section?.({
            name: `tool:${TOOLKIT_TOOL_NAME}`,
            order: 117,
            text: AUTHORING_NOTICE,
          }),
        'mc-mod-toolkit: originality reminder',
      )
    }
    const toolkit = makeToolkitTool(config)
    registrations.push({ definition: toolkit, label: 'mc-mod-toolkit: tool' })
  }

  if (config.enableAudit) {
    if (systemPrompt !== undefined && typeof systemPrompt.section === 'function') {
      ctx.effect(
        () =>
          systemPrompt.section?.({
            name: `tool:${AUDIT_TOOL_NAME}`,
            order: 118,
            text: COPYRIGHT_REMINDER,
          }),
        'mc-mod-audit: copyright reminder',
      )
    }
    const audit = makeAuditTool(config)
    registrations.push({ definition: audit, label: 'mc-mod-audit: tool' })
  }

  if (config.enableForward) {
    if (systemPrompt !== undefined && typeof systemPrompt.section === 'function') {
      ctx.effect(
        () =>
          systemPrompt.section?.({
            name: `tool:${FORWARD_TOOL_NAME}`,
            order: 119,
            text: AUTHORING_NOTICE,
          }),
        'mc-mod-forward: originality reminder',
      )
    }
    const forward = makeForwardTool(config)
    registrations.push({ definition: forward, label: 'mc-mod-forward: tool' })
  }

  if (config.enableBridge) {
    if (systemPrompt !== undefined && typeof systemPrompt.section === 'function') {
      ctx.effect(
        () =>
          systemPrompt.section?.({
            name: `tool:${BRIDGE_TOOL_NAME}`,
            order: 120,
            text: COPYRIGHT_REMINDER,
          }),
        'mc-mod-bridge: copyright reminder',
      )
    }
    const bridge = makeBridgeTool(config)
    registrations.push({ definition: bridge, label: 'mc-mod-bridge: tool' })
  }

  if (config.enableWorkspace) {
    if (systemPrompt !== undefined && typeof systemPrompt.section === 'function') {
      ctx.effect(
        () =>
          systemPrompt.section?.({
            name: `tool:${WORKSPACE_TOOL_NAME}`,
            order: 121,
            text: WORKSPACE_NOTICE,
          }),
        'mc-mod-workspace: context reminder',
      )
    }
    const workspace = makeWorkspaceTool(config, process.cwd(), pluginRoot)
    registrations.push({ definition: workspace, label: 'mc-mod-workspace: tool' })
  }

  // v4.0.0: the routing / workflow guide is injected only when the operator
  // keeps intent routing enabled; turning it off removes both the guide and
  // the workspace action="route" entry point.
  if (config.enableIntentRouting && systemPrompt !== undefined && typeof systemPrompt.section === 'function') {
    ctx.effect(
      () =>
        systemPrompt.section?.({
          name: 'tool:v4-intent-routing',
          order: 122,
          text: INTENT_ROUTING_PROMPT,
        }),
      'v4-intent-routing: routing guide',
    )
  }

  const routed = createRoutedTools(registrations.map((registration) => registration.definition))
  registrations.forEach((registration, index) => {
    const wrapped = routed[index] ?? registration.definition
    ctx.effect(() => ctx.tools.register(wrapped), registration.label)
  })
}

/** Append one history record; a failure here must never break the tool call. */
async function recordRun(
  historyFile: string,
  report: { output?: { filesWritten: number; totalBytes: number }; decompiler?: { kind: string } } | undefined,
  context: { mode: string; jarPath?: string; startedAt: number; ok: boolean; error?: unknown },
): Promise<void> {
  try {
    const note = context.error === undefined ? undefined : String((context.error as Error)?.message ?? context.error).slice(0, 300)
    await appendHistory(historyFile, {
      ts: new Date().toISOString(),
      tool: TOOL_NAME,
      mode: context.mode,
      ok: context.ok,
      jarPath: context.jarPath,
      decompiler: report?.decompiler?.kind,
      durationMs: Date.now() - context.startedAt,
      filesWritten: report?.output?.filesWritten,
      bytes: report?.output?.totalBytes,
      note,
    })
  } catch {
    // History is best-effort telemetry, never a failure mode.
  }
}

export default { name, inject, Config, apply }
