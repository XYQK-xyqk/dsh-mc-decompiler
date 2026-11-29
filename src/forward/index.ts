/**
 * Fifth tool: `mc_mod_forward` — forward mod development.
 *
 * Every mode writes new code or data into a project the user owns, so the tool
 * defaults to `dryRun: true` and never runs Gradle, downloads a dependency or
 * contacts a network host. Turning `enableForward` off leaves the reverse,
 * authoring, toolkit and audit tools untouched.
 */

import type { PluginConfig } from '../config.js'
import type { ToolDefinition, ToolExec } from '../types.js'
import { toLossless } from '../util/json.js'
import { moduleReportSchema, renderModuleReport } from '../common/module.js'
import { FORWARD_TOOL_NAME, forwardParameters, parseForwardArgs } from './schema.js'
import { runForward } from './run.js'
import { FORWARD_MODES, FORWARD_MODE_SUMMARY } from './types.js'

export { FORWARD_TOOL_NAME }

function modeLines(): string[] {
  return FORWARD_MODES.map((mode) => `  ${mode.padEnd(23)} — ${FORWARD_MODE_SUMMARY[mode]}`)
}

export const FORWARD_DESCRIPTION = [
  'Forward mod development for Forge / NeoForge projects: write localisation, recipe-viewer plugins, datapack JSON, config specs and screens, run pre-flight checks, scaffold a shared Forge + NeoForge layout, and — with enableEngineering — generate the build matrix, CI pipeline, module split, API compatibility report and documentation site of a large mod.',
  '',
  'MODES (the `mode` parameter):',
  ...modeLines(),
  '',
  'What each mode answers:',
  '  translate        — complete every locale from the source locale and an optional JSON table; unfinished values are copied from English and flagged, never machine-translated.',
  '  jei              — recipe-viewer plugin class for JEI (@JeiPlugin) or EMI (@EmiEntrypoint) with the hooks stubbed.',
  '  datapack         — loot table / advancement / predicate / dimension JSON with the folder names and icon key the target version expects.',
  '  config           — ForgeConfigSpec / ModConfigSpec with comments, ranges and defaults, plus a vanilla-widget config screen.',
  '  dependency-check — Gradle coordinate conflicts, Forge+NeoForge mix, Minecraft version mismatch and duplicate registry ids.',
  '  update-check     — Modrinth or GitHub version lookup class (one GET, timeouts, failures return empty).',
  '  multiloader      — shared common/ + forge/ + neoforge/ Gradle skeleton with an IPlatformHelper seam.',
  '  release-check    — metadata, lang, licence, version and pack preflights, plus a publish checklist you can export.',
  '  registry-graph   — every registration as a node, reference edges between them, plus isolated entries, static-init cycles and registrations with no model.',
  '  config-drift     — the config keys the code declares compared with a sample TOML or docs table: undocumented, stale, and default/range/type drift.',
  '  platform-wrapper — a loader-agnostic IPlatform seam (ServiceLoader) plus one implementation and service file per loader.',
  '  semantic-migrate — behaviour changes a rename cannot see (removed API, split events, blocking chunk loads), each with why it breaks and the refactor plan.',
  '  branch-tests     — boundary JUnit cases derived from the branches that already exist, calling the real method reflectively.',
  '  perf-scan        — main-thread IO, unguarded tick handlers, per-loop world queries and loop-time logging, with a 0-100 score.',
  '  pack-optimize    — lossless PNG re-deflation, duplicate detection, model/texture reference checks and a jar-size plan.',
  '  build-matrix     — settings.gradle.kts + root/common/platforms scripts for several MC versions and loaders at once; plugin and loader versions carry a TODO pin marker.',
  '  ci-pipeline      — a complete GitHub Actions or GitLab CI yaml: matrix over the platforms, JDK 21, Gradle cache, tests, artifact upload and a tag release job.',
  '  semver           — reads the version the project declares in three places, recommends major/minor/patch from the API surface diff, and flags conflicts.',
  '  split-modules    — a settings.gradle.kts plus one build script per package group, with the package dependency graph and a move order for a monolith.',
  '  api-compat       — compares the public API of two source trees and lists every breaking change (removed type/member, narrowed visibility, changed return type, new abstract method).',
  '  mkdocs           — a MkDocs Material site skeleton generated from Javadoc: one page per exported type, nav grouped by package, mkdocs.yml included.',
  '  refactor-patch   — turns audit findings into a reviewable plan and a unified patch. The default patch only inserts TODO annotations; patchMode "autofix" also rewrites lines whose replacement the source itself decides (new ResourceLocation(ns, path) → ResourceLocation.fromNamespaceAndPath, getOrCreateTag() → DataComponents), and falls back to a TODO for everything else.',
  '  cross-platform-precheck — line-level hazards that break one target in a shared multi-version tree (loader imports in shared code, new ResourceLocation on 1.21+, Java 21 syntax on a 17 target), with the affected targets.',
  '  recipe-audit     — every recipe JSON checked against the selected target: pre-1.20.5 `result.item`, the 1.21 folder rename, ids your namespace never registers, missing tags, duplicate outputs, plus a crafting-chain graph. `minecraft:` ids — in recipes, in the item/block/entity_type/enchantment tag files it reads, and in data-driven potion files (`data/<ns>/potion/*.json`, effect ids only) — are checked only against the snapshot you pass as `vanillaIdsPath` (scripts/gen-vanilla-ids.mjs, which carries items, blocks, tags, recipe types, entities, enchantments and potion effects); without it they are reported as unchecked, not passed.',
  '',
  'BOUNDARIES: generated Java is a compiling starting point, not finished code — TODOs mark the decisions only you can make. Loader plugin versions in the multiloader skeleton are placeholders. Nothing here runs Gradle, resolves dependencies, or contacts a network host: version conflicts are read from build files, and the update checker is a template that only the mod can call. registry-graph draws references found in field initialisers only, and config-drift reads the sample as the contract rather than inferring intent. platform-wrapper writes a seam, not registries or network channels — those stay loader-specific. semantic-migrate reports known behaviour changes with the plan, it does not rewrite your code. branch-tests asserts only that a boundary input does not throw: the expected value is a TODO. perf-scan is line-based, so a method named tick on a POJO is reported too. pack-optimize re-deflates PNG data losslessly; resizing and palette quantisation are reported as decisions, never applied. The engineering modes are gated by enableEngineering. build-matrix pins nothing: every loader and plugin version is a placeholder marked TODO, because a wrong pin silently resolves to something else. ci-pipeline reads your existing wrapper and warns when it is missing — it does not create one, and it cannot know your secrets or your artifact layout. semver reads declarations and the API surface only: it cannot see behaviour changes, and it never edits a version file. split-modules proposes a package partition from the imports it can see; reflection, service files and string-built class names are invisible to it, so treat the move order as a plan to review. api-compat compares signatures from a line-based parser: annotations, generics and multi-line signatures are flattened, and a same-signature behaviour change is invisible. On Kotlin sources a typealias (in the file, a sibling file of the same package, a package the file imports by name or by .*, or written out with its own package qualifier), an expression-body return type, a when/if body whose branches all settle the same type and @JvmStatic are resolved, a top-level declaration is read on the file facade class (Utils.kt is UtilsKt, @file:JvmName renames it), the receiver of an extension function is read as its first parameter, a generic argument is kept (`List<String>` is not `List`) while a boxed argument, a raw type and a wildcard are compared as the same type, and an array is compared by its shape (ByteArray is byte[], Array<String> is String[], IntArray is int[] while Array<Int> is Integer[], and a vararg is an array); a nullable mark is dropped — a Kotlin `String?`, a Kotlin `String` and a Java platform type are one type here — and redundant parentheses around a type are ignored; a star projection and a wildcard both read as `?`, which accepts any argument, so a star projection is never the reason a change is reported; a Kotlin value class stands for the type it wraps where the compiler passes it by value (take(Meter) is take(int) for @JvmInline value class Meter(val value: Int)) while inside a generic argument, an array or a function type it keeps the class name because the compiler boxes it there; an extension property is read as the accessor it compiles to (val Block.id is getId(Block), a var also gives setLabel, and the receiver is the first parameter, on the file facade as a static method); a @JvmName (or a @get: / @set: use-site target on an extension property) decides the name a Java caller links against, so a rename is not a removal; a @JvmOverloads function also emits one entry point per trailing parameter that has a default, while the synthetic $default bridges are never part of the surface and adding a default alone is not a change; a const val initialised with a plain literal keeps its value, and a changed value is listed as a changed constant rather than a breaking one; a branch that disagrees, a body the reader cannot settle or a type written as a declared type parameter stays unknown, and an unknown type is never reported as a change. `compareWith` may point at a release jar instead of a source checkout: the older side is then read from bytecode — public and protected types and members, without synthetic or bridge scaffolding, with generic `Signature` information kept — so what is compared is what a compiled consumer actually linked against. mkdocs writes a documentation skeleton — a page without Javadoc is generated empty and flagged, not invented. refactor-patch is annotation-only by default: an audit finding names a class and a bytecode offset, not a line of your source, so the patch is a checklist you apply, not a fix — patchMode autofix adds real rewrites only for the few lines whose replacement a rule decides by itself, and never applies anything in place. recipe-audit reads the files on disk and never writes a recipe: it validates ids your own namespace registers against the register(\"...\") calls it can read, and it has no built-in vanilla database — `minecraft:` ids are compared only with the snapshot you pass as vanillaIdsPath, and without one they are reported as unchecked rather than as valid. A tag file is read for the ids it lists only in the four folders whose values are registry ids (item, block, entity_type, enchantment); `#other:tag` entries are tag references and are skipped. Potion files are read for effect ids only — the keys `id`, `effect` and `hidden_effect` — so the shape of the file is never validated and a mod-owned effect id is not compared with vanilla.',
  '',
  `Args: mode (required), root, modId, namespace, target (${['forge 1.20.1', 'neoforge 1.20.4', 'neoforge 1.20.6', 'neoforge 1.21.1', 'neoforge 1.21.11'].join(' | ')}), loader, name, locale, locales, translationTablePath, exportPath, outputDir, integration (jei|emi), updateSource (modrinth|github), datapackKind, configPath / samplePath (config-drift), loaders (platform-wrapper: forge|neoforge|fabric, default all three), className (branch-tests / semantic-migrate filter), apply (pack-optimize: write the optimized PNGs), targets (build-matrix / ci-pipeline / cross-platform-precheck: several targets at once), ci (github | gitlab), version / baseVersion (semver), moduleName (split-modules), compareWith (api-compat / semver: the older source tree), reportPath (refactor-patch: the audit report JSON), patchMode (refactor-patch: comment | autofix), vanillaIdsPath (recipe-audit: vanilla id snapshot from scripts/gen-vanilla-ids.mjs), reportTier (summary | detailed | raw), dryRun (default true), overwrite, maxFiles. Allowed modes: ${FORWARD_MODES.join(', ')}.`,
].join('\n')

function resolveCwd(exec: ToolExec | undefined, config: PluginConfig): string {
  const fromExec = (exec as unknown as { cwd?: unknown } | undefined)?.cwd
  if (typeof fromExec === 'string' && fromExec.trim() !== '') return fromExec
  if (typeof process.cwd === 'function' && process.cwd() !== undefined) return process.cwd()
  return config.outputRoot
}

export function makeForwardTool(config: PluginConfig): ToolDefinition {
  return {
    name: FORWARD_TOOL_NAME,
    description: FORWARD_DESCRIPTION,
    parameters: forwardParameters as unknown as Record<string, unknown>,
    output: {
      schema: moduleReportSchema(FORWARD_MODES),
      render: renderModuleReport,
    },
    timeoutMs: 600_000,
    execute: async (rawArgs: unknown, exec: ToolExec) => {
      const cwd = resolveCwd(exec, config)
      const args = parseForwardArgs((rawArgs ?? {}) as Record<string, unknown>, {
        cwd,
        enabled: config.enableForward,
        engineering: config.enableEngineering,
      })
      const report = await runForward(args, { signal: exec?.signal })
      return toLossless(report)
    },
  }
}
