/**
 * `semantic-migrate` — the part of a migration that package renames do not cover.
 *
 * A rename tool turns `net.minecraftforge.fml.ModList` into `net.neoforged.fml.ModList`.
 * It cannot know that `ItemStack#getOrCreateTag` stopped existing in 1.20.5, that
 * `Level#getChunk(int,int)` started blocking a chunk load in 1.17, or that
 * `ServerTickEvent` became two subclasses. Those changes break at runtime, not at
 * compile time — which is exactly the class of bug a regex migration leaves behind.
 *
 * Each entry states *why* the old shape was valid and *what* replaces it, so the
 * output is a refactor plan a human can act on, not a pile of diffs.
 */

import { join, resolve } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { normalizeSlashes, writeGenerated } from './util.js'
import { walkFiles } from '../toolkit/javasource.js'
import type { ForwardToolArgs } from './schema.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

export interface SemanticChange {
  id: string
  title: string
  /** Loaders this applies when migrating *to* them. */
  loaders: Array<'forge' | 'neoforge' | 'fabric'>
  /** First Minecraft version where the old shape breaks, e.g. "1.20.5". */
  from?: string
  pattern: RegExp
  severity: ModuleFinding['severity']
  why: string
  plan: string
  after?: string
}

export const SEMANTIC_CHANGES: readonly SemanticChange[] = [
  {
    id: 'SEM_COMPONENTS',
    title: 'ItemStack NBT tags became data components (1.20.5)',
    loaders: ['forge', 'neoforge', 'fabric'],
    from: '1.20.5',
    pattern: /\.(?:getOrCreateTag|hasTag|setTag|getTag)\s*\(/g,
    severity: 'error',
    why: 'In 1.20.5 the tag map was removed from ItemStack: the calls no longer exist, so a rename-only migration compiles against nothing and fails at runtime with NoSuchMethodError.',
    plan: 'Move the payload into a DataComponent (CUSTOM_DATA for free-form NBT), register it once, and read it with stack.get(...) instead of a tag map.',
    after: 'CustomData.update(DataComponents.CUSTOM_DATA, stack, tag -> tag.putInt("charge", n))',
  },
  {
    id: 'SEM_RESOURCELOCATION_CTOR',
    title: 'ResourceLocation constructors were removed (1.21)',
    loaders: ['forge', 'neoforge', 'fabric'],
    from: '1.21',
    pattern: /new\s+ResourceLocation\s*\(/g,
    severity: 'error',
    why: '1.21 made ResourceLocation cache its instances, so the public constructors were dropped in favour of static factories. `new ResourceLocation(...)` fails at compile time on any 1.21 upgrade.',
    plan: 'Use ResourceLocation.fromNamespaceAndPath(namespace, path) when you own both halves, and ResourceLocation.parse("ns:path") when you have one string.',
    after: 'ResourceLocation.fromNamespaceAndPath("mymod", "textures/block/ore.png")',
  },
  {
    id: 'SEM_REGISTRY_ROOT',
    title: 'Registry.ITEM and friends moved to BuiltInRegistries (1.20.2)',
    loaders: ['neoforge', 'fabric'],
    from: '1.20.2',
    pattern: /\bRegistry\.(?:ITEM|BLOCK|ENTITY_TYPE|SOUND_EVENT|FLUID|MENU|PARTICLE_TYPE)\b/g,
    severity: 'error',
    why: 'Vanilla registries moved behind BuiltInRegistries so that a modded registry can shadow them. The old static fields do not exist in NeoForge 1.20.2+ or on Fabric.',
    plan: 'Replace the field access with BuiltInRegistries.<KIND>, and use the loader registry only where you need modded entries.',
    after: 'BuiltInRegistries.ITEM.get(id)',
  },
  {
    id: 'SEM_TICK_EVENT_SPLIT',
    title: 'TickEvent became Pre/Post subclasses (NeoForge 1.20.5)',
    loaders: ['neoforge'],
    from: '1.20.5',
    pattern: /\b(?:ServerTickEvent|ClientTickEvent|LevelTickEvent|PlayerTickEvent)\b(?!\.(?:Pre|Post))/g,
    severity: 'warning',
    why: 'NeoForge split each tick event into Pre and Post so that ordering is a type, not a convention. Subscribing to the old class silently stops firing — no error, no log line, just a handler that never runs.',
    plan: 'Pick the phase you actually meant: Post for "after vanilla updated", Pre for "before". Subscribe to the nested class explicitly.',
    after: 'public void onTick(ServerTickEvent.Post event)',
  },
  {
    id: 'SEM_CHUNK_BLOCKING',
    title: 'getChunk(int,int) no longer loads a chunk (1.17)',
    loaders: ['forge', 'neoforge', 'fabric'],
    from: '1.17',
    pattern: /\.getChunk\(\s*[^,()]+,\s*[^,()]+\s*\)/g,
    severity: 'warning',
    why: 'Chunk loading moved to the ChunkSource: the two-argument getChunk only returns an already-loaded chunk on some versions and blocks on others. The same call therefore changes meaning across versions.',
    plan: 'Be explicit: level.getChunkSource().getChunkNow(x, z) for "only if loaded", or level.getChunk(x, z, ChunkStatus.FULL, true) when a load is acceptable — and say which one you meant.',
    after: 'level.getChunkSource().getChunkNow(chunkX, chunkZ)',
  },
  {
    id: 'SEM_REGISTER_CONFIG',
    title: 'Config registration moved off ModLoadingContext (NeoForge 1.20.2)',
    loaders: ['neoforge'],
    from: '1.20.2',
    pattern: /ModLoadingContext\.get\(\)\s*\.\s*registerConfig\s*\(/g,
    severity: 'error',
    why: 'NeoForge replaced the global ModLoadingContext with the mod container, so the old chain does not resolve. Configs registered after the container is built are also rejected, which is why the fix is not a one-line rename.',
    plan: 'Register through the injected ModContainer during the mod constructor: modContainer.registerConfig(ModConfig.Type.COMMON, SPEC).',
    after: 'modContainer.registerConfig(ModConfig.Type.COMMON, MyModConfig.SPEC)',
  },
  {
    id: 'SEM_DIST_EXECUTOR',
    title: 'DistExecutor is gone in NeoForge (1.20.2)',
    loaders: ['neoforge'],
    from: '1.20.2',
    pattern: /\bDistExecutor\b/g,
    severity: 'error',
    why: 'NeoForge dropped DistExecutor: side checks are a plain comparison against FMLEnvironment.dist. Keeping the old wrapper means the client-only class reference is no longer isolated the way it used to be.',
    plan: 'Compare FMLEnvironment.dist against Dist.CLIENT, and keep client-only classes behind a separate entry point or a runWhenOn/named lambda.',
    after: 'if (FMLEnvironment.dist == Dist.CLIENT) { ... }',
  },
  {
    id: 'SEM_STATIC_REGISTRATION',
    title: 'Registration in a static initialiser (modern registries)',
    loaders: ['forge', 'neoforge', 'fabric'],
    from: '1.20.5',
    pattern: /static\s+final\s+\w[\w<>\[\],\s.]*=\s*\w*Registry\s*\.\s*register\s*\(/g,
    severity: 'warning',
    why: 'Static initialisers run in class-init order, which is not registry order. It works by luck today and breaks when another mod touches the class earlier than your registries are frozen.',
    plan: 'Hold a DeferredRegister/DeferredHolder (or Fabric\'s Registry.register inside the mod initialiser) and read the value lazily instead of freezing it in a static field.',
    after: 'public static final DeferredHolder<Item, Item> ORE = ITEMS.register("ore", ...)',
  },
  {
    id: 'SEM_OLD_ITEM_HOOKS',
    title: 'Item use hooks were renamed and re-signatured (1.13+)',
    loaders: ['forge', 'neoforge', 'fabric'],
    from: '1.13',
    pattern: /\b(?:onItemRightClick|onItemUse|onUpdate)\s*\(/g,
    severity: 'error',
    why: 'The 1.13 flattening renamed these hooks and changed the arguments (hand + context). A shim that keeps the old name compiles only against a compatibility layer that modern loaders no longer ship.',
    plan: 'Override use(Level, Player, InteractionHand) and useOn(UseOnContext); return InteractionResultHolder/InteractionResult instead of ItemStack.',
  },
  {
    id: 'SEM_CLIENT_ONLY_IN_COMMON',
    title: 'Client-only API referenced from a common source set',
    loaders: ['forge', 'neoforge', 'fabric'],
    pattern: /\b(?:Minecraft\.getInstance|GuiGraphics|Screen|RenderSystem)\b/g,
    severity: 'warning',
    why: 'A dedicated server loads every class it is asked to resolve; a client-only reference in a common class is a NoClassDefFoundError waiting for the first server start. This is the semantic half of a migration that renames never catch.',
    plan: 'Move the reference behind a client entry point (FMLClientSetupEvent / ClientModInitializer) and call it through the platform seam.',
  },
]

function versionAtLeast(mcVersion: string, floor: string): boolean {
  const parse = (value: string): number[] => value.split(/[.-]/).map((part) => Number.parseInt(part, 10)).filter((part) => Number.isFinite(part))
  const left = parse(mcVersion)
  const right = parse(floor)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    if (a !== b) return a > b
  }
  return true
}

function planMarkdown(modId: string, target: string, hits: Array<{ change: SemanticChange; file: string; line: number; text: string }>): string {
  const lines = [
    `# Migration plan — ${modId} → ${target}`,
    '',
    `${hits.length} semantic change(s) detected. Each one is a place where a package rename compiles but the behaviour changes.`,
    '',
  ]
  const byChange = new Map<string, Array<{ file: string; line: number; text: string }>>()
  for (const hit of hits) {
    const list = byChange.get(hit.change.id) ?? []
    list.push({ file: hit.file, line: hit.line, text: hit.text })
    byChange.set(hit.change.id, list)
  }
  for (const change of SEMANTIC_CHANGES) {
    const list = byChange.get(change.id)
    if (list === undefined) continue
    lines.push(`## ${change.title}`, '', `- why: ${change.why}`, `- plan: ${change.plan}`, '')
    if (change.after !== undefined) lines.push('```java', change.after, '```', '')
    lines.push('| file | line | code today |', '| --- | --- | --- |')
    for (const hit of list.slice(0, 12)) lines.push(`| \`${hit.file}\` | ${hit.line} | \`${hit.text.trim().slice(0, 100).replace(/\|/g, '\\|')}\` |`)
    lines.push('')
  }
  lines.push('## Order of work', '', '1. Compile-breaking changes first (severity error): they stop the build, so nothing hides behind them.', '2. Then the silent ones (tick phases, chunk loads): add a test or a log line before and after, because the compiler will not tell you.', '3. Run the dedicated-server path at least once — most of these only fail there.', '')
  return lines.join('\n')
}

export async function runSemanticMigrate(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const root = args.root
  const report = makeReport('semantic-migrate', root, '', COPYRIGHT_NOTICE)
  const mcVersion = args.target.split(' ')[1] ?? '1.21.1'
  const modId = args.modId ?? 'mod'

  const files = (await walkFiles(root, (relative) => (relative.endsWith('.java') || relative.endsWith('build.gradle') || relative.endsWith('build.gradle.kts')) && !/[\\/](?:build|out|target)[\\/]/.test(relative), { maxFiles: args.maxFiles, signal })).map(normalizeSlashes)
  if (files.length === 0) {
    report.findings.push(finding('error', 'MIGRATE_NO_SOURCES', 'no Java or Gradle source under this root', {
      suggestion: 'Point root at the project directory that contains src/main/java.',
    }))
    report.summary = 'no sources'
    report.data = { target: args.target, hits: 0, changes: [], patches: [], tables: [] }
    return finishReport(report)
  }

  const applicable = SEMANTIC_CHANGES.filter((change) => {
    if (!change.loaders.includes(args.loader)) return false
    if (change.from !== undefined && !versionAtLeast(mcVersion, change.from)) return false
    return true
  })

  const hits: Array<{ change: SemanticChange; file: string; line: number; text: string }> = []
  for (const relative of files) {
    if (signal?.aborted === true) break
    if (args.className !== undefined && !relative.includes(args.className)) continue
    const { readTextFileSafe } = await import('./util.js')
    const text = await readTextFileSafe(join(root, relative))
    if (text === null) continue
    const lines = text.split('\n')
    for (const change of applicable) {
      // Fresh regex per file: a /g regex carries lastIndex between files otherwise.
      const scanner = new RegExp(change.pattern.source, change.pattern.flags.includes('g') ? change.pattern.flags : `${change.pattern.flags}g`)
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index] ?? ''
        if (line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) continue
        scanner.lastIndex = 0
        if (scanner.test(line)) hits.push({ change, file: relative, line: index + 1, text: line })
      }
    }
  }

  for (const hit of hits.slice(0, 24)) {
    // The plan is advisory: a hit is work to schedule, not a defect in the
    // artefact on disk, so a scan that found something still reports ok. The
    // real change severity stays visible in the "Changes by rule" table.
    report.findings.push(finding(hit.change.severity === 'error' ? 'warning' : hit.change.severity, hit.change.id, `${hit.change.title} — ${hit.file}:${hit.line}`, {
      file: hit.file,
      line: hit.line,
      suggestion: hit.change.plan,
    }))
  }
  if (hits.length === 0) {
    report.findings.push(finding('info', 'MIGRATE_CLEAN', `no semantic change of the ${applicable.length} known for ${args.target} was found`, {
      suggestion: 'A rename-only migration is still not proof of behaviour: run the dedicated server once.',
    }))
  }

  let planPath: string | undefined
  if (args.exportPath !== undefined && hits.length > 0) {
    const absolute = resolve(args.cwd, args.exportPath)
    try {
      await mkdir(join(absolute, '..'), { recursive: true })
      await writeFile(absolute, planMarkdown(modId, args.target, hits), 'utf8')
      planPath = absolute
      report.notes.push(`wrote the migration plan to ${absolute}`)
    } catch (error) {
      report.findings.push(finding('warning', 'MIGRATE_EXPORT_FAILED', `could not write the plan: ${(error as Error).message}`))
    }
  }
  void writeGenerated

  const byId = new Map<string, number>()
  for (const hit of hits) byId.set(hit.change.id, (byId.get(hit.change.id) ?? 0) + 1)

  report.summary = `${hits.length} semantic change(s) across ${files.length} file(s) for ${args.target}`
  report.data = {
    target: args.target,
    loader: args.loader,
    mcVersion,
    files: files.length,
    rules: applicable.length,
    hits: hits.length,
    byChange: Object.fromEntries([...byId.entries()].sort((left, right) => right[1] - left[1])),
    planPath,
    patches: hits.slice(0, 40).map((hit) => ({
      file: hit.file,
      line: hit.line,
      before: hit.text.trim(),
      after: hit.change.after ?? hit.change.plan.slice(0, 80),
      code: hit.change.id,
    })),
    tables: [
      { title: 'Changes by rule', headers: ['rule', 'severity', 'hits'], rows: [...byId.entries()].slice(0, 12).map(([id, count]) => [id, applicable.find((change) => change.id === id)?.severity ?? '', String(count)]) },
      { title: 'Hits', headers: ['file:line', 'rule', 'code today'], rows: hits.slice(0, 12).map((hit) => [`${hit.file}:${hit.line}`, hit.change.id, hit.text.trim().slice(0, 60)]) },
    ],
  }
  report.nextSteps.push('Do the error-severity items first: they are the ones a rename migration leaves as a build failure.')
  report.nextSteps.push('For the silent ones (tick phase, chunk load) add a log line or a test before and after — the compiler stays quiet.')
  report.nextSteps.push('Run the dedicated server once after migrating: most lifecycle regressions only surface there.')
  return finishReport(report)
}