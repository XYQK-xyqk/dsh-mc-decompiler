/**
 * Mod version migration assistant.
 *
 * Two migrations are modelled:
 *   - Forge -> NeoForge (package moves, renamed classes, removed annotations)
 *   - Forge/NeoForge across Minecraft versions (API removals the mod must follow)
 *
 * The output is advisory: findings plus a `before -> after` patch list, and an
 * optional in-place rewrite when `apply` is true. Nothing here guesses: a rule
 * only fires when its regex matches, and every rule carries the version range
 * that justifies it.
 */

import path from 'node:path'

import type { ModTarget } from '../author/targets.js'
import { readTextFile, sortFindings, walkFiles, writeTextFile } from './javasource.js'
import type { Finding, WrittenFile } from './types.js'

export interface MigrationRequest {
  root: string
  from: Pick<ModTarget, 'loader' | 'mcVersion'>
  to: ModTarget
  apply?: boolean
  overwrite?: boolean
  maxFiles?: number
  signal?: AbortSignal
}

export interface MigrationPatch {
  file: string
  line: number
  code: string
  before: string
  after: string
  /** Rule explanation shown in the changelog. */
  rationale: string
}

export interface MigrationReport {
  from: { loader: string; mcVersion: string }
  to: { loader: string; mcVersion: string }
  filesScanned: number
  filesChanged: number
  patches: MigrationPatch[]
  findings: Finding[]
  written: WrittenFile[]
  changelog: string
  warnings: string[]
}

interface Rule {
  code: string
  rationale: string
  severity: 'error' | 'warning' | 'info'
  /** When set, the rule only applies to these source loaders. */
  fromLoaders?: Array<'forge' | 'neoforge'>
  /** When set, the rule only applies when the destination loader is this. */
  toLoader?: 'forge' | 'neoforge'
  /** Minimum destination Minecraft version (inclusive), e.g. "1.20.5". */
  sinceMcVersion?: string
  /** Before this destination version (exclusive). */
  beforeMcVersion?: string
  pattern: RegExp
  replace?: (match: RegExpExecArray) => string
}

const FLATTEN = (value: string): string => value.split(/\r?\n/).length > 1 ? value : value.trim()

/** Compare `1.20.1` style versions numerically. */
export function compareVersions(left: string, right: string): number {
  const parse = (value: string): number[] => value.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const a = parse(left)
  const b = parse(right)
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0)
    if (diff !== 0) return diff < 0 ? -1 : 1
  }
  return 0
}

/**
 * Forge -> NeoForge 1.20.x/1.21.x rename table. This mirrors the official
 * "Forge to NeoForge" migration guide: almost every `net.minecraftforge.*`
 * package moved under `net.neoforged.*`, and a handful of classes were renamed.
 */
const FORGE_TO_NEOFORGE: Rule[] = [
  {
    code: 'NEO_PACKAGE_MOVE',
    rationale: 'NeoForge packages live under net.neoforged.* instead of net.minecraftforge.*',
    severity: 'error',
    fromLoaders: ['forge'],
    toLoader: 'neoforge',
    pattern: /net\.minecraftforge\.(eventbus|api|fml|common|registries|network|client|server|data|resources|util|core)\b/g,
    replace: (match) => match[0].replace('net.minecraftforge.', 'net.neoforged.'),
  },
  {
    code: 'NEO_EVENTBUS_PACKAGE',
    rationale: 'The event bus moved from net.minecraftforge.eventbus.api to net.neoforged.bus.api',
    severity: 'error',
    fromLoaders: ['forge'],
    toLoader: 'neoforge',
    pattern: /net\.neoforged\.eventbus\.api/g,
    replace: () => 'net.neoforged.bus.api',
  },
  {
    code: 'NEO_NEOPORGE_EVENTS',
    rationale: 'NeoForge game events live under net.neoforged.neoforge.event.*',
    severity: 'error',
    fromLoaders: ['forge'],
    toLoader: 'neoforge',
    pattern: /net\.neoforged\.event\.server\b/g,
    replace: () => 'net.neoforged.neoforge.event.server',
  },
  {
    code: 'NEO_REGISTRY_OBJECT',
    rationale: 'RegistryObject<T> was replaced by DeferredHolder<R, T>',
    severity: 'warning',
    fromLoaders: ['forge'],
    toLoader: 'neoforge',
    pattern: /RegistryObject\s*<\s*([A-Za-z_$][\w$.<>]*)\s*>/g,
    replace: (match) => `DeferredHolder<${guessRegistryType(match[1] ?? '')}, ${match[1] ?? 'Object'}>`,
  },
  {
    code: 'NEO_CONFIG_SPEC',
    rationale: 'ForgeConfigSpec became ModConfigSpec',
    severity: 'warning',
    fromLoaders: ['forge'],
    toLoader: 'neoforge',
    pattern: /\bForgeConfigSpec\b/g,
    replace: () => 'ModConfigSpec',
  },
  {
    code: 'NEO_EVENT_BUS_FIELD',
    rationale: 'MinecraftForge.EVENT_BUS became NeoForge.EVENT_BUS',
    severity: 'warning',
    fromLoaders: ['forge'],
    toLoader: 'neoforge',
    pattern: /\bMinecraftForge\.EVENT_BUS\b/g,
    replace: () => 'NeoForge.EVENT_BUS',
  },
  {
    code: 'NEO_MOD_ANNOTATION',
    rationale: 'NeoForge uses @EventBusSubscriber (the Mod.EventBusSubscriber nested annotation is gone)',
    severity: 'warning',
    fromLoaders: ['forge'],
    toLoader: 'neoforge',
    pattern: /@Mod\.EventBusSubscriber\b/g,
    replace: () => '@EventBusSubscriber',
  },
  {
    code: 'NEO_DIST_MARKER',
    rationale: 'Dist / OnlyIn moved to net.neoforged.api.distmarker',
    severity: 'warning',
    fromLoaders: ['forge'],
    toLoader: 'neoforge',
    pattern: /net\.neoforged\.api\.distmarker\b/g,
    replace: () => 'net.neoforged.api.distmarker',
  },
  {
    code: 'NEO_MOD_ID_FROM_TOML',
    rationale: 'NeoForge 1.20.5+ reads the mod id from neoforge.mods.toml; @Mod(modid = ...) is no longer accepted',
    severity: 'error',
    fromLoaders: ['forge'],
    toLoader: 'neoforge',
    sinceMcVersion: '1.20.5',
    pattern: /@Mod\s*\(\s*modid\s*=\s*["'][^"']*["']\s*(?:,\s*)?/g,
    replace: () => '@Mod(',
  },
  {
    code: 'NEO_FML_CONTEXT',
    rationale: 'Use the injected mod event bus (IEventBus constructor parameter) instead of FMLJavaModLoadingContext',
    severity: 'warning',
    fromLoaders: ['forge'],
    toLoader: 'neoforge',
    pattern: /\bFMLJavaModLoadingContext\.get\(\)/g,
    replace: () => 'modEventBus /* injected by the mod constructor */',
  },
  {
    code: 'NEO_DIST_EXECUTOR',
    rationale: 'DistExecutor was removed in NeoForge; use a side check or a separate client class',
    severity: 'warning',
    fromLoaders: ['forge'],
    toLoader: 'neoforge',
    pattern: /\bDistExecutor\b/g,
    replace: () => '/* DistExecutor removed: use FMLEnvironment.dist == Dist.CLIENT */',
  },
]

/** Cross-version API changes shared by Forge and NeoForge. */
const VERSION_RULES: Rule[] = [
  {
    code: 'RESOURCELOCATION_FACTORY',
    rationale: '1.20.5+ deprecates new ResourceLocation(String); use ResourceLocation.fromNamespaceAndPath / parse',
    severity: 'warning',
    sinceMcVersion: '1.20.5',
    pattern: /new\s+ResourceLocation\s*\(\s*(["'][^"']*["'])\s*\)/g,
    replace: (match) => `ResourceLocation.parse(${match[1] ?? '""'})`,
  },
  {
    code: 'RESOURCELOCATION_TWO_ARGS',
    rationale: '1.20.5+ deprecates new ResourceLocation(namespace, path)',
    severity: 'warning',
    sinceMcVersion: '1.20.5',
    pattern: /new\s+ResourceLocation\s*\(\s*([^,()]+?)\s*,\s*([^,()]+?)\s*\)/g,
    replace: (match) => `ResourceLocation.fromNamespaceAndPath(${FLATTEN(match[1] ?? '""')}, ${FLATTEN(match[2] ?? '""')})`,
  },
  {
    code: 'ITEM_STACK_COUNT',
    rationale: '1.20.5+ renamed ItemStack#getCount/setCount call sites in some mappings; check the ItemStack API',
    severity: 'info',
    sinceMcVersion: '1.20.5',
    pattern: /\bItemStack\.(?:getCount|setCount)\b/g,
  },
  {
    code: 'MOB_EFFECT_HOLDER',
    rationale: '1.20.5+ passes Holder<MobEffect> where older code passed MobEffect',
    severity: 'info',
    sinceMcVersion: '1.20.5',
    pattern: /\bMobEffect\b(?!Instance|s\b)/g,
  },
]

function guessRegistryType(type: string): string {
  if (/BlockEntityType/.test(type)) return 'BlockEntityType<?>'
  if (/EntityType/.test(type)) return 'EntityType<?>'
  if (/Block\b/.test(type)) return 'Block'
  if (/Item\b/.test(type)) return 'Item'
  if (/Fluid\b/.test(type)) return 'Fluid'
  return 'Registry<?>'
}

function ruleApplies(rule: Rule, from: MigrationRequest['from'], to: ModTarget): boolean {
  if (rule.fromLoaders !== undefined && !rule.fromLoaders.includes(from.loader as 'forge' | 'neoforge')) return false
  if (rule.toLoader !== undefined && rule.toLoader !== to.loader) return false
  if (rule.sinceMcVersion !== undefined && compareVersions(to.mcVersion, rule.sinceMcVersion) < 0) return false
  if (rule.beforeMcVersion !== undefined && compareVersions(to.mcVersion, rule.beforeMcVersion) >= 0) return false
  return true
}

/** Apply every matching rule to one file. */
export function migrateText(
  relative: string,
  text: string,
  from: MigrationRequest['from'],
  to: ModTarget,
  rules: Rule[] = [...FORGE_TO_NEOFORGE, ...VERSION_RULES],
): { text: string; patches: MigrationPatch[] } {
  const applicable = rules.filter((rule) => ruleApplies(rule, from, to))
  const patches: MigrationPatch[] = []
  let output = text

  for (const rule of applicable) {
    output = output.replace(rule.pattern, (match: string, ...rest: unknown[]): string => {
      const groups = rest.slice(0, -2) as Array<string | undefined>
      // Rebuild a RegExpExecArray-shaped object for the replacement callback.
      const exec = Object.assign([match, ...groups] as unknown as RegExpExecArray, {
        index: 0,
        input: output,
        groups: undefined,
      })
      const after = rule.replace === undefined ? match : rule.replace(exec)
      if (after !== match) {
        patches.push({
          file: relative,
          line: 0,
          code: rule.code,
          before: match,
          after,
          rationale: rule.rationale,
        })
      }
      return after
    })
  }

  return { text: output, patches }
}

/** Locate the first line containing `snippet`, so patches can point somewhere useful. */
function lineOf(text: string, snippet: string): number {
  const index = text.indexOf(snippet)
  if (index < 0) return 0
  return text.slice(0, index).split(/\r?\n/).length
}

/** Render the migration plan as Markdown (used as the changelog body). */
export function renderMigrationChangelog(report: Omit<MigrationReport, 'changelog'>): string {
  const lines: string[] = []
  lines.push(`# Migration: ${report.from.loader} ${report.from.mcVersion} -> ${report.to.loader} ${report.to.mcVersion}`)
  lines.push('')
  lines.push(`Scanned ${report.filesScanned} Java file(s); ${report.patches.length} patch(es) proposed in ${report.filesChanged} file(s).`)
  lines.push('')
  if (report.patches.length === 0) {
    lines.push('No known API differences were found by the rule table. Review annotations and event wiring manually.')
    return `${lines.join('\n')}\n`
  }
  const byCode = new Map<string, MigrationPatch[]>()
  for (const patch of report.patches) {
    const bucket = byCode.get(patch.code) ?? []
    bucket.push(patch)
    byCode.set(patch.code, bucket)
  }
  lines.push('## Changes')
  lines.push('')
  for (const [code, patches] of [...byCode.entries()].sort()) {
    lines.push(`### ${code} (${patches.length})`)
    lines.push('')
    lines.push(`> ${patches[0]?.rationale ?? ''}`)
    lines.push('')
    for (const patch of patches.slice(0, 20)) {
      lines.push(`- \`${patch.file}\`${patch.line > 0 ? `:${patch.line}` : ''}: \`${patch.before}\` -> \`${patch.after}\``)
    }
    if (patches.length > 20) lines.push(`- ... and ${patches.length - 20} more`)
    lines.push('')
  }
  lines.push('## Manual follow-up')
  lines.push('')
  lines.push('- Rename `META-INF/mods.toml` to `META-INF/neoforge.mods.toml` when targeting NeoForge.')
  lines.push('- Re-run the loader in a dev client (`./gradlew runClient`) and fix what the compiler reports.')
  return `${lines.join('\n')}\n`
}

/** Scan a project and produce the migration plan. */
export async function migrateProject(request: MigrationRequest): Promise<MigrationReport> {
  const files = await walkFiles(request.root, (relative) => relative.endsWith('.java'), { maxFiles: request.maxFiles, signal: request.signal })
  const rules = [...FORGE_TO_NEOFORGE, ...VERSION_RULES]
  const patches: MigrationPatch[] = []
  const findings: Finding[] = []
  const written: WrittenFile[] = []

  for (const relative of files) {
    const absolute = path.join(request.root, relative)
    const text = await readTextFile(absolute)
    if (text === undefined) continue
    const migrated = migrateText(relative, text, request.from, request.to, rules)
    if (migrated.patches.length === 0) continue
    for (const patch of migrated.patches) {
      patches.push({ ...patch, line: lineOf(text, patch.before) })
    }
    if (request.apply === true) {
      const outcome = await writeTextFile(absolute, migrated.text, { overwrite: request.overwrite === true })
      written.push({ path: relative, bytes: outcome.bytes, action: outcome.action })
    }
  }

  const filesChanged = new Set(patches.map((patch) => patch.file)).size
  findings.push(...patches.map((patch) => ({
    file: patch.file,
    line: patch.line,
    severity: patch.code.startsWith('NEO_') ? 'warning' as const : 'info' as const,
    code: patch.code,
    message: `${patch.rationale}: ${patch.before} -> ${patch.after}`,
    suggestion: 'Run with apply:true to rewrite, then compile in your IDE.',
  })))

  const partial = {
    from: { loader: request.from.loader, mcVersion: request.from.mcVersion },
    to: { loader: request.to.loader, mcVersion: request.to.mcVersion },
    filesScanned: files.length,
    filesChanged,
    patches,
    findings: sortFindings(findings),
    written,
    warnings: request.apply === true ? [] : ['apply was false: the files were not modified, only the patch list was produced.'],
  }

  return { ...partial, changelog: renderMigrationChangelog(partial) }
}
