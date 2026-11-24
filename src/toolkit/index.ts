/**
 * Third tool: `mc_mod_toolkit`.
 *
 * It lives beside `decompile_mc_mod_jar` and `author_mc_mod_code` but shares no
 * state with them: the reverse-engineering modules stay readable on their own, and
 * turning this tool off (`enableToolkit: false`) leaves the other two untouched.
 */

import type { PluginConfig } from '../config.js'
import type { ToolDefinition, ToolExec } from '../types.js'
import { toLossless } from '../util/json.js'
import { renderToolkitReport, toolkitReportSchema } from './render.js'
import { parseToolkitArgs, toolkitParameters, TOOLKIT_TOOL_NAME } from './schema.js'
import { runToolkit, type ToolkitReport } from './run.js'
import { TOOLKIT_MODES } from './types.js'

export { TOOLKIT_TOOL_NAME }

export const TOOLKIT_DESCRIPTION = [
  'Offline mod-project maintenance toolkit: version migration, split/merge, JUnit templates, log diagnosis, asset generation, texture audit, API extraction, formatting, loader-metadata validation, Markdown changelogs, pre-package checks, Gradle dependency graphs, cross-file renames, lang audits and package architecture graphs.',
  '',
  'ORIGINALITY: every call must pass `iUnderstandOriginality: true`. The tool generates and rewrites code: use it only on projects you wrote, or are licensed to modify. Mode "api" reads decompiled sources and additionally requires `iOwnTheRights: true`.',
  '',
  'MODES (the `mode` parameter):',
  '  migrate     — Forge/NeoForge version and loader migration; emits patches plus MIGRATION-CHANGELOG.md.',
  '  splitmerge  — action "split" copies selected packages into a new tree; action "merge" imports other projects and reports conflicts.',
  '  junittest   — generates JUnit 5 tests and @GameTest skeletons for real classes.',
  '  logs        — parses latest.log/crash reports, matches known crash signatures, suggests fixes.',
  '  assets      — writes blockstates/models/item models/lang/tags/recipes for registered blocks and items.',
  '  textures    — reports missing, broken and unused texture references.',
  '  api         — extracts public API into Markdown (requires iOwnTheRights).',
  '  format      — normalizes indentation, organizes imports, trims blank lines.',
  '  toml        — validates mods.toml / neoforge.mods.toml, optional commented autocomplete.',
  '  changelog   — compares two source trees into a Markdown changelog.',
  '  packcheck   — duplicate registrations, missing assets, unresolved placeholders, range mismatches.',
  '  gradledeps  — turns `./gradlew dependencies` text into a Mermaid graph.',
  '  rename      — renames a class, package, registry id or lang key across Java, lang files and assets (dry-run by default).',
  '  langcheck   — audits lang keys: missing, locale parity, `%s` mismatches and unused entries.',
  '  arch        — package dependency graph as Mermaid, plus package cycles and oversized classes.',
  '',
  'BOUNDARIES: no network access, no JDK/Gradle/IDE download, and no Gradle execution — paste dependency output instead. Generated files are skeletons: compile them in your IDE. Java only; behaviour differs per Minecraft version, and unsupported loader/version pairs fail with E_TARGET_UNSUPPORTED instead of guessing.',
  '',
  `Supported targets: forge 1.20.1; neoforge 1.20.4, 1.20.6, 1.21.1, 1.21.11. Allowed modes: ${TOOLKIT_MODES.join(', ')}.`,
].join('\n')

function resolveCwd(exec: ToolExec | undefined, config: PluginConfig): string {
  const fromExec = (exec as unknown as { cwd?: unknown } | undefined)?.cwd
  if (typeof fromExec === 'string' && fromExec.trim() !== '') return fromExec
  if (typeof process.cwd === 'function' && process.cwd() !== undefined) return process.cwd()
  return config.outputRoot
}

export function makeToolkitTool(config: PluginConfig): ToolDefinition {
  return {
    name: TOOLKIT_TOOL_NAME,
    description: TOOLKIT_DESCRIPTION,
    parameters: toolkitParameters as unknown as Record<string, unknown>,
    output: {
      schema: toolkitReportSchema as unknown as Record<string, unknown>,
      render: renderToolkitReport,
    },
    timeoutMs: 900_000,
    execute: async (rawArgs: unknown, exec: ToolExec) => {
      const cwd = resolveCwd(exec, config)
      const args = parseToolkitArgs((rawArgs ?? {}) as Record<string, unknown>, { cwd, enabled: config.enableToolkit })
      const report: ToolkitReport = await runToolkit(args, { signal: exec?.signal })
      return toLossless(report)
    },
  }
}
