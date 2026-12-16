/**
 * The authoring tool: a second, independent tool registered by this plugin.
 *
 * It shares the plugin package with the decompiler tool but nothing else: no
 * import from `src/tool/` or `src/core/` except the generic error type, so the
 * reverse-engineering side keeps working when authoring is disabled.
 */

import { normalizeConfig, type PluginConfig } from '../config.js'
import { envelopAuthoringReport } from '../common/envelope.js'
import { toLossless } from '../util/json.js'
import { authorParameters, parseAuthorArgs } from './schema.js'
import { runAuthoring } from './run.js'
import { authorReportSchema, renderAuthorReport } from './render.js'
import type { ToolDefinition, ToolExec } from '../types.js'

export const AUTHORING_TOOL_NAME = 'author_mc_mod_code'

export const AUTHORING_DESCRIPTION = [
  '⚠️ ORIGINALITY — READ FIRST. This tool writes NEW Minecraft mod code (Forge / NeoForge): project scaffolds, component snippets, static checks and documentation. It never copies code out of a jar. Use it only to help the user build their own mod; respect the licence of any project they study, and pass iUnderstandOriginality: true only after they confirm the result is their own original work.',
  '',
  'Modes:',
  '  • scaffold — a complete importable Gradle project: @Mod entry point, ModRegistry with DeferredRegisters, mods.toml / neoforge.mods.toml / fabric.mod.json, build.gradle, settings.gradle, gradle.properties, .gitignore, and docs/DEVELOPMENT.md + docs/REGISTRY.md.',
  '  • snippet — one component: block, item, entity, block-entity, recipe, tag, event, config, network or jei. The template follows the selected target\'s API (RegistryObject vs DeferredHolder, ForgeConfigSpec vs ModConfigSpec, new ResourceLocation vs fromNamespaceAndPath, mods.toml vs neoforge.mods.toml, 1.21 singular tag folders).',
  '  • check — heuristic static review of a project: stale API for the selected target, imports from the wrong loader, missing imports, unbalanced braces, file/class/package mismatch, leftover __MOD_ID__, both toml files present, 1.21 tag folder rename. It reports file:line + a concrete fix, and never claims the project compiles.',
  '  • docs — regenerate docs/REGISTRY.md (from DeferredRegister usage) and docs/DEVELOPMENT.md.',
  '',
  'Supported targets (deliberately narrow; other versions fail with E_TARGET_UNSUPPORTED): forge 1.20.1; neoforge 1.20.4, 1.20.6, 1.21.1, 1.21.4, 1.21.11, 26.1; fabric 1.20.1, 1.21.1, 1.21.4, 26.1. Pick one with loader + mcVersion (for example loader: "fabric", mcVersion: "26.1"). The 26.1 targets use Java 25, Gradle wrapper 9.4.0, net.fabricmc.fabric-loom 1.15-SNAPSHOT on Fabric (no mappings, no remapJar, standard implementation) and net.neoforged.moddev 2.0.148 on NeoForge.',
  '',
  'Style: pass referenceDir pointing at the user\'s existing sources (for example a decompiled tree) and indentation plus a copyright header comment are copied from it, so new files match the project they join.',
  '',
  'What it does NOT do: it does not download Gradle, a JDK, Minecraft or loader artefacts, and it does not guarantee a first-try compile. Assets (models, blockstates, lang) are not generated. Compile in the user\'s IDE and fix what the compiler reports.',
].join('\n')

export function makeAuthoringTool(config: PluginConfig): ToolDefinition {
  return {
    name: AUTHORING_TOOL_NAME,
    description: AUTHORING_DESCRIPTION,
    parameters: authorParameters,
    output: {
      schema: authorReportSchema,
      render: renderAuthorReport,
    },
    timeoutMs: 600_000,
    execute: async (rawArgs: unknown, exec: ToolExec) => {
      const cwd = resolveCwd(exec, config)
      const args = parseAuthorArgs(rawArgs, { cwd, enabled: config.enableAuthoring })
      const native = await runAuthoring(args, { cwd, signal: exec?.signal })
      // v3.0.0 envelope: the seven fields every tool reports, derived from the
      // authoring report (its warnings become info findings, its checks become findings).
      return toLossless(envelopAuthoringReport(native))
    },
  }
}

function resolveCwd(exec: ToolExec | undefined, config: PluginConfig): string {
  const fromExec = (exec as unknown as { cwd?: unknown } | undefined)?.cwd
  if (typeof fromExec === 'string' && fromExec.trim() !== '') return fromExec
  if (config.outputRoot.trim() !== '') return config.outputRoot
  return process.cwd()
}

export { normalizeConfig }
