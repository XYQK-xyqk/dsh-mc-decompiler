/**
 * Static checks for authored mod sources.
 *
 * This is a heuristic reviewer, not a compiler: it looks for the mistakes that
 * come up most often when hand-editing generated Forge / NeoForge code (stale
 * API for the selected target, imports from the wrong loader, a missing import,
 * unbalanced braces, file/class/package mismatches) and it always explains how
 * to fix them. It never claims a project compiles.
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import type { ModTarget } from './targets.js'
import { braceBalance } from '../toolkit/scan.js'

export type CheckSeverity = 'error' | 'warning' | 'info'

export interface CheckFinding {
  file: string
  line: number
  severity: CheckSeverity
  code: string
  message: string
  suggestion: string
}

export interface CheckReport {
  /** v4.1: authoring `check` is the structural scaffold checker only. */
  scope: 'structural'
  filesChecked: number
  errors: number
  warnings: number
  infos: number
  findings: CheckFinding[]
  skipped: string[]
  notes: string[]
}

export interface CheckOptions {
  maxFiles?: number
  maxBytes?: number
  signal?: AbortSignal
}

const JAVA_LANG = new Set([
  'Object', 'String', 'Integer', 'Long', 'Float', 'Double', 'Boolean', 'Byte', 'Short', 'Character',
  'Class', 'Enum', 'Record', 'Override', 'Deprecated', 'SuppressWarnings', 'SafeVarargs', 'FunctionalInterface',
  'System', 'Math', 'Iterable', 'Comparable', 'Runnable', 'Thread', 'Exception', 'RuntimeException',
  'IllegalArgumentException', 'IllegalStateException', 'NullPointerException', 'StringBuilder', 'Number',
  'AutoCloseable', 'Cloneable', 'Void', 'package-info',
])

interface FileState {
  relative: string
  packageName: string
  text: string
  stripped: string
  lines: string[]
}

function stripCommentsAndStrings(source: string): string {
  let out = ''
  let index = 0
  while (index < source.length) {
    const char = source[index] ?? ''
    const next = source[index + 1] ?? ''
    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        out += source[index] === '\n' ? '\n' : ' '
        index += 1
      }
      index += 2
      continue
    }
    if (char === '"' || char === "'") {
      const quote = char
      const triple = quote === '"' && source.startsWith('"""', index)
      if (triple) {
        index += 3
        while (index < source.length && !source.startsWith('"""', index)) {
          out += source[index] === '\n' ? '\n' : ' '
          index += 1
        }
        index += 3
        continue
      }
      out += ' '
      index += 1
      while (index < source.length && source[index] !== quote) {
        if (source[index] === '\\') index += 1
        index += 1
      }
      index += 1
      continue
    }
    out += char
    index += 1
  }
  return out
}

function lineOf(source: string, offset: number): number {
  return source.slice(0, offset).split('\n').length
}

/**
 * Collect every identifier declared or imported, so the "missing import" rule
 * only fires for names that are actually used but nowhere reachable.
 */
function collectImports(stripped: string): { imports: Map<string, string>; starImports: string[] } {
  const imports = new Map<string, string>()
  const starImports: string[] = []
  const pattern = /^\s*import\s+(static\s+)?([\w.$]+)(\.\*)?\s*;/gm
  let match: RegExpExecArray | null
  while ((match = pattern.exec(stripped)) !== null) {
    const qualified = match[2] ?? ''
    if (match[3] !== undefined) {
      starImports.push(qualified)
      continue
    }
    const simple = qualified.slice(qualified.lastIndexOf('.') + 1)
    imports.set(simple, qualified)
  }
  return { imports, starImports }
}

const KNOWN_SIMPLE = new Map<string, string>([
  ['DeferredRegister', 'net.minecraftforge.registries.DeferredRegister / net.neoforged.neoforge.registries.DeferredRegister'],
  ['RegistryObject', 'net.minecraftforge.registries.RegistryObject'],
  ['DeferredHolder', 'net.neoforged.neoforge.registries.DeferredHolder'],
  ['Block', 'net.minecraft.world.level.block.Block'],
  ['Item', 'net.minecraft.world.item.Item'],
  ['BlockItem', 'net.minecraft.world.item.BlockItem'],
  ['BlockEntity', 'net.minecraft.world.level.block.entity.BlockEntity'],
  ['BlockEntityType', 'net.minecraft.world.level.block.entity.BlockEntityType'],
  ['ResourceLocation', 'net.minecraft.resources.ResourceLocation'],
  ['ResourceKey', 'net.minecraft.resources.ResourceKey'],
  ['Registries', 'net.minecraft.core.registries.Registries'],
  ['ForgeRegistries', 'net.minecraftforge.registries.ForgeRegistries'],
  ['IEventBus', 'net.minecraftforge.eventbus.api.IEventBus / net.neoforged.bus.api.IEventBus'],
  ['SubscribeEvent', 'net.minecraftforge.eventbus.api.SubscribeEvent / net.neoforged.bus.api.SubscribeEvent'],
  ['EventBusSubscriber', 'net.minecraftforge.fml.common.Mod.EventBusSubscriber / net.neoforged.fml.common.EventBusSubscriber'],
  ['Properties', 'net.minecraft.world.item.Item.Properties'],
  ['MobEffects', 'net.minecraft.world.effect.MobEffects'],
  ['Attribute', 'net.minecraft.world.entity.ai.attributes.Attribute'],
  ['Attributes', 'net.minecraft.world.entity.ai.attributes.Attributes'],
  ['SoundEvents', 'net.minecraft.sounds.SoundEvents'],
  ['CreativeModeTab', 'net.minecraft.world.item.CreativeModeTab'],
  ['ItemStack', 'net.minecraft.world.item.ItemStack'],
  ['Component', 'net.minecraft.network.chat.Component'],
  ['Level', 'net.minecraft.world.level.Level'],
  ['ServerLevel', 'net.minecraft.server.level.ServerLevel'],
  ['Player', 'net.minecraft.world.entity.player.Player'],
  ['ServerPlayer', 'net.minecraft.server.level.ServerPlayer'],
  ['Monster', 'net.minecraft.world.entity.monster.Monster'],
  ['EntityType', 'net.minecraft.world.entity.EntityType'],
  ['SpawnGroup', 'net.minecraft.world.entity.MobCategory'],
  ['CustomPacketPayload', 'net.neoforged.neoforge.network.handling / net.neoforged.neoforge.network'],
  ['StreamCodec', 'net.minecraft.network.codec.StreamCodec'],
  ['ByteBufCodecs', 'net.minecraft.network.codec.ByteBufCodecs'],
  ['SimpleChannel', 'net.minecraftforge.network.simple.SimpleChannel'],
  ['NetworkRegistry', 'net.minecraftforge.network.NetworkRegistry'],
  ['ForgeConfigSpec', 'net.minecraftforge.common.ForgeConfigSpec'],
  ['ModConfigSpec', 'net.neoforged.neoforge.common.ModConfigSpec'],
])

function readTarget(target: ModTarget): ModTarget {
  return target
}

function checkSource(state: FileState, target: ModTarget, findings: CheckFinding[]): void {
  const { relative, text, stripped, lines } = state
  const push = (offset: number, severity: CheckSeverity, code: string, message: string, suggestion: string): void => {
    findings.push({ file: relative, line: lineOf(stripped, offset), severity, code, message, suggestion })
  }

  // 1. Loader package bleed-through.
  const forgeImport = /import\s+(?:static\s+)?net\.minecraftforge\./g
  const neoImport = /import\s+(?:static\s+)?(?:net\.neoforged|net\.neoforged\.neoforge)\./g
  let match: RegExpExecArray | null
  while ((match = forgeImport.exec(stripped)) !== null) {
    if (target.loader === 'neoforge') {
      push(
        match.index,
        'error',
        'LOADER_IMPORT_MISMATCH',
        'Forge imports cannot resolve in a NeoForge project.',
        'Replace net.minecraftforge.* with the matching net.neoforged.* type for this target.',
      )
    } else if (target.loader === 'fabric') {
      push(
        match.index,
        'error',
        'LOADER_IMPORT_MISMATCH',
        'Forge imports cannot resolve in a Fabric project.',
        'Fabric has no Forge classes: register through `Registry.register` and use the Fabric API for events and networking.',
      )
    }
  }
  while ((match = neoImport.exec(stripped)) !== null) {
    if (target.loader === 'forge') {
      push(
        match.index,
        'error',
        'LOADER_IMPORT_MISMATCH',
        'NeoForge imports cannot resolve in a Forge project.',
        'Replace net.neoforged.* with the matching net.minecraftforge.* type for this target.',
      )
    } else if (target.loader === 'fabric') {
      push(
        match.index,
        'error',
        'LOADER_IMPORT_MISMATCH',
        'NeoForge imports cannot resolve in a Fabric project.',
        'Fabric has no NeoForge classes: register through `Registry.register` and use the Fabric API for events and networking.',
      )
    }
  }

  // 2. Registry holder API.
  const deferredPattern = /\bDeferredRegister\b/g
  while ((match = deferredPattern.exec(stripped)) !== null) {
    if (target.loader === 'fabric') {
      push(
        match.index,
        'warning',
        'REGISTRY_API',
        'DeferredRegister is a Forge / NeoForge type.',
        'Fabric registers eagerly: `Registry.register(Registries.BLOCK, id, value)` from onInitialize().',
      )
    }
  }
  const holderPattern = /\bDeferredHolder\s*</g
  while ((match = holderPattern.exec(stripped)) !== null) {
    if (!target.usesDeferredHolder) {
      push(match.index, 'warning', 'HOLDER_API', 'DeferredHolder is a NeoForge type.', 'Use RegistryObject<...> on Forge 1.20.1.')
    }
  }
  const registryObject = /\bRegistryObject\s*</g
  while ((match = registryObject.exec(stripped)) !== null) {
    if (target.usesDeferredHolder) {
      push(match.index, 'warning', 'HOLDER_API', 'RegistryObject is a Forge type.', 'Use DeferredHolder<RegistryType, Value> on NeoForge.')
    }
  }

  // 3. ResourceLocation construction.
  const legacyRl = /\bnew\s+ResourceLocation\s*\(/g
  while ((match = legacyRl.exec(stripped)) !== null) {
    if (target.resourceLocationFactory) {
      push(
        match.index,
        'warning',
        'STALE_RESOURCELOCATION',
        `new ResourceLocation(...) is deprecated on ${target.label}.`,
        'Use ResourceLocation.fromNamespaceAndPath(namespace, path) (or parse(...) for a full "ns:path").',
      )
    }
  }

  // 4. Config spec API.
  if (target.loader === 'neoforge') {
    const forgeSpec = /\bForgeConfigSpec\b/g
    while ((match = forgeSpec.exec(stripped)) !== null) {
      push(match.index, 'warning', 'CONFIG_SPEC', 'ForgeConfigSpec does not exist on NeoForge.', 'Use ModConfigSpec + ModConfigSpec.Builder.')
    }
  } else {
    const modSpec = /\bModConfigSpec\b/g
    while ((match = modSpec.exec(stripped)) !== null) {
      push(match.index, 'warning', 'CONFIG_SPEC', 'ModConfigSpec does not exist on Forge 1.20.1.', 'Use ForgeConfigSpec.')
    }
  }

  // 5. Missing imports for well-known names.
  const { imports, starImports } = collectImports(stripped)
  for (const [simple, qualified] of KNOWN_SIMPLE) {
    if (imports.has(simple)) continue
    if (starImports.some((prefix) => qualified.startsWith(prefix))) continue
    if (JAVA_LANG.has(simple)) continue
    // Qualified uses (BlockBehaviour.Properties.of()) do not need an import.
    const usage = new RegExp(`(?<![.\\w])${simple}\\b`).exec(stripped)
    if (usage === null) continue
    // Declared locally (class, record, enum, interface) counts as available.
    const declared = new RegExp(`\\b(?:class|interface|enum|record|@interface)\\s+${simple}\\b`).test(stripped)
    if (declared) continue
    const offset = usage.index
    push(offset < 0 ? 0 : offset, 'error', 'MISSING_IMPORT', `${simple} is used but not imported.`, `Add: import ${qualified.split(' / ')[0]};`)
  }

  // 6. Brace balance.
  const balance = braceBalance(stripped)
  if (balance.unmatchedClose >= 0) {
    push(balance.unmatchedClose, 'error', 'BRACE_BALANCE', 'Unbalanced braces: a closing brace has no opener.', 'Check the method or class that ends just before this line.')
  } else if (balance.delta > 0) {
    push(stripped.length - 1, 'error', 'BRACE_BALANCE', `Unbalanced braces: ${balance.delta} block(s) are never closed.`, 'Close every class and method body before the end of the file.')
  }

  // 7. File name vs the public top-level type.
  const baseName = path.basename(relative, '.java')
  const publicType = new RegExp(`\\bpublic\\s+(?:final\\s+|abstract\\s+|sealed\\s+|non-sealed\\s+)*(?:class|interface|enum|record)\\s+(\\w+)`).exec(stripped)
  if (publicType !== null && publicType[1] !== baseName) {
    push(publicType.index, 'error', 'FILE_CLASS_NAME', `Public type ${publicType[1]} lives in ${baseName}.java.`, `Rename the file to ${publicType[1]}.java, or make the type package-private.`)
  }

  // 8. package declaration vs directory.
  const declaredPackage = /^\s*package\s+([\w.]+)\s*;/m.exec(stripped)
  const expectedPackage = relative
    .replace(/\\/g, '/')
    .replace(/^.*?src\/(?:main|client|server)\/(?:java|resources)\//, '')
    .replace(/\/[^/]+\.java$/, '')
    .replace(/\.java$/, '')
    .replaceAll('/', '.')
  if (declaredPackage !== null && declaredPackage[1] !== expectedPackage && relative.includes('src/')) {
    push(declaredPackage.index, 'error', 'PACKAGE_PATH', `package ${declaredPackage[1]} does not match its directory (${expectedPackage}).`, 'Move the file into the matching package directory, or fix the package statement.')
  }

  // 9. @Mod entry point sanity.
  if (/\b@Mod\s*\(/.test(stripped)) {
    if (!/public\s+(?:final\s+)?class\s+\w+/.test(stripped)) {
      push(stripped.search(/\b@Mod\s*\(/), 'error', 'MOD_ENTRY', '@Mod is present but the class is not declared public.', 'Use: public final class YourMod { ... }')
    }
  } else if (baseName === target.label.split(' ')[1]) {
    // The scaffold names its entry point after the mod; a file with that name
    // and no @Mod is probably the entry point that lost the annotation.
    findings.push({ file: relative, line: 1, severity: 'info', code: 'MOD_ENTRY_HINT', message: 'This file looks like the mod entry point but has no @Mod annotation.', suggestion: 'If it is the entry point, add @Mod(YourMod.MOD_ID).' })
  }

  // 10. Leftover template placeholders.
  const placeholder = /__MOD_ID__/g
  while ((match = placeholder.exec(text)) !== null) {
    push(match.index, 'error', 'TEMPLATE_PLACEHOLDER', 'Template placeholder __MOD_ID__ was not replaced.', 'Replace it with your mod id (lowercase, underscores).')
  }

  // Keep the unused-parameter smell away: lines is used for reporting context.
  void lines
}

async function walkJava(root: string, limit: number, signal?: AbortSignal): Promise<string[]> {
  const found: string[] = []
  const stack: string[] = [root]
  while (stack.length > 0 && found.length < limit) {
    if (signal?.aborted === true) break
    const current = stack.pop() as string
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (found.length >= limit) break
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (['build', '.git', '.gradle', 'node_modules', 'run', 'runs', 'out'].includes(entry.name)) continue
        stack.push(full)
        continue
      }
      if (entry.name.endsWith('.java')) found.push(full)
    }
  }
  return found.sort()
}

export async function checkProject(root: string, target: ModTarget, options: CheckOptions = {}): Promise<CheckReport> {
  const maxFiles = options.maxFiles ?? 400
  const maxBytes = options.maxBytes ?? 512 * 1024
  const findings: CheckFinding[] = []
  const skipped: string[] = []
  const notes: string[] = []
  notes.push('structural scope: stale loader/API import and version checks are advisories here; forward `cross-platform-precheck` is the compatible-target authority.')
  const checked = readTarget(target)

  const files = await walkJava(root, maxFiles, options.signal)
  if (files.length === 0) {
    notes.push(`No .java files were found under ${root}.`)
  }
  if (files.length >= maxFiles) {
    notes.push(`Stopped after ${maxFiles} Java files; raise the limit if the project is larger.`)
  }

  for (const file of files) {
    const info = await stat(file)
    if (info.size > maxBytes) {
      skipped.push(`${path.relative(root, file)} (${Math.round(info.size / 1024)} KB)`);
      continue
    }
    const text = await readFile(file, 'utf8')
    const stripped = stripCommentsAndStrings(text)
    const packageName = /^\s*package\s+([\w.]+)\s*;/m.exec(stripped)?.[1] ?? ''
    checkSource(
      { relative: path.relative(root, file).replaceAll('\\', '/'), text, stripped, lines: text.split('\n'), packageName },
      checked,
      findings,
    )
  }

  // Loader metadata presence / mixups.
  const toml = path.join(root, 'src/main/resources', checked.tomlFile)
  const otherToml = checked.loader === 'fabric'
    ? undefined
    : checked.tomlFile === 'META-INF/mods.toml' ? 'META-INF/neoforge.mods.toml' : 'META-INF/mods.toml'
  try {
    await stat(toml)
  } catch {
    findings.push({ file: `src/main/resources/${checked.tomlFile}`, line: 1, severity: checked.loader === 'fabric' ? 'warning' : 'error', code: checked.loader === 'fabric' ? 'MISSING_FABRIC_JSON' : 'MISSING_TOML', message: `Missing ${checked.tomlFile} for ${checked.label}.`, suggestion: 'Generate the scaffold, or copy the metadata file from a working project.' })
  }
  if (otherToml !== undefined) {
    try {
      await stat(path.join(root, 'src/main/resources', otherToml))
      notes.push(`Both ${checked.tomlFile} and ${otherToml} exist; the loader only reads ${checked.tomlFile}.`)
    } catch {
      // expected
    }
  }

  // 1.21 tag folder rename.
  const tagsDir = path.join(root, 'src/main/resources/data')
  try {
    const dataDirs = await readdir(tagsDir, { withFileTypes: true })
    if (checked.resourceLocationFactory) {
      for (const namespace of dataDirs) {
        if (!namespace.isDirectory()) continue
        const plural = path.join(tagsDir, namespace.name, 'tags/blocks')
        try {
          await stat(plural)
          findings.push({ file: `data/${namespace.name}/tags/blocks`, line: 1, severity: 'warning', code: 'TAG_FOLDER', message: `${checked.label} uses singular tag folders (tags/block).`, suggestion: 'Rename tags/blocks to tags/block, tags/items to tags/item, etc.' })
        } catch {
          // expected
        }
      }
    }
  } catch {
    // no data directory yet
  }

  findings.sort((left, right) => left.severity === right.severity ? `${left.file}:${left.line}`.localeCompare(`${right.file}:${right.line}`) : left.severity.localeCompare(right.severity))

  return {
    scope: 'structural',
    filesChecked: files.length - skipped.length,
    errors: findings.filter((finding) => finding.severity === 'error').length,
    warnings: findings.filter((finding) => finding.severity === 'warning').length,
    infos: findings.filter((finding) => finding.severity === 'info').length,
    findings,
    skipped,
    notes,
  }
}

export function describeChecks(report: CheckReport): string {
  if (report.findings.length === 0) {
    return `No issues found in ${report.filesChecked} file(s). This is a heuristic pass, not a compile.`
  }
  return `${report.errors} error(s), ${report.warnings} warning(s), ${report.infos} info in ${report.filesChecked} file(s).`
}
