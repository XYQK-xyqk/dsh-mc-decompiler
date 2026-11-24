/**
 * `datapack` — generate loot tables, advancements, predicates or dimensions
 * with the folder names and JSON shape the selected Minecraft version expects.
 *
 * The 1.21 flattening (`loot_tables` → `loot_table`, …) and the 1.20.5 icon key
 * rename (`item` → `id`) are the two places where a copy-pasted template breaks.
 */

import path from 'node:path'

import { DecompileError } from '../core/errors.js'
import { finishReport, makeReport, type ModuleReport } from '../common/module.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import type { ForwardToolArgs } from './schema.js'
import { dataPath, detectModId, jsonText, normalizeSlashes, pathExists, writeGenerated } from './util.js'
import { usesSingularFolders } from './types.js'

type DatapackKind = ForwardToolArgs['datapackKind']

/** Folder for a kind on the target version. */
export function folderFor(kind: DatapackKind, mcVersion: string): string {
  const singular = usesSingularFolders(mcVersion)
  switch (kind) {
    case 'loot-table':
      return singular ? 'loot_table' : 'loot_tables'
    case 'advancement':
      return singular ? 'advancement' : 'advancements'
    case 'predicate':
      return singular ? 'predicate' : 'predicates'
    case 'dimension':
      return 'dimension'
    default:
      return singular ? 'loot_table' : 'loot_tables'
  }
}

/** `1.20.5` renamed the display icon key to `id`. */
function iconKey(mcVersion: string): 'id' | 'item' {
  const parts = mcVersion.split('.').map((part) => Number.parseInt(part, 10))
  const [major = 1, minor = 20, patch = 0] = parts
  if (major > 1 || minor > 20 || (minor === 20 && patch >= 5)) return 'id'
  return 'item'
}

function lootTable(namespace: string, name: string): Record<string, unknown> {
  return {
    type: 'minecraft:block',
    pools: [
      {
        rolls: 1,
        bonus_rolls: 0,
        entries: [{ type: 'minecraft:item', name: `${namespace}:${name}` }],
        conditions: [{ condition: 'minecraft:survives_explosion' }],
      },
    ],
  }
}

function advancement(namespace: string, name: string, mcVersion: string): Record<string, unknown> {
  const modernItems = usesSingularFolders(mcVersion)
  return {
    display: {
      icon: { [iconKey(mcVersion)]: `${namespace}:${name}` },
      title: { translate: `advancements.${namespace}.${name}.title` },
      description: { translate: `advancements.${namespace}.${name}.description` },
      frame: 'task',
      show_toast: true,
      announce_to_chat: true,
      hidden: false,
    },
    criteria: {
      has_item: {
        trigger: 'minecraft:inventory_changed',
        conditions: {
          items: [{ items: modernItems ? `${namespace}:${name}` : [`${namespace}:${name}`] }],
        },
      },
    },
  }
}

function predicate(namespace: string, name: string): Record<string, unknown> {
  void namespace
  void name
  return {
    condition: 'minecraft:location_check',
    predicate: { biome: 'minecraft:plains' },
  }
}

function dimension(namespace: string, name: string): Record<string, unknown> {
  void namespace
  void name
  return {
    type: 'minecraft:overworld',
    generator: {
      type: 'minecraft:noise',
      biome_source: { type: 'minecraft:fixed', biome: 'minecraft:plains' },
      settings: 'minecraft:overworld',
    },
  }
}

export async function runDatapack(args: ForwardToolArgs): Promise<ModuleReport> {
  const modId = args.modId ?? (await detectModId(args.root))
  if (modId === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', `cannot derive the mod id under ${args.root}`, {
      hint: 'Pass modId explicitly, or add `mod_id=` to gradle.properties.',
    })
  }
  const namespace = args.namespace ?? modId
  const name = args.name ?? 'example'
  const mcVersion = args.target.split(' ')[1] ?? '1.21.1'
  const kind = args.datapackKind
  const report = makeReport('datapack', args.root, '', COPYRIGHT_NOTICE)

  const folder = folderFor(kind, mcVersion)
  const file = dataPath(args.root, namespace, folder, `${name}.json`)
  if (!args.overwrite && (await pathExists(file))) {
    report.findings.push({
      file,
      severity: 'warning',
      code: 'FILE_EXISTS',
      message: `${normalizeSlashes(path.relative(args.root, file))} already exists`,
      suggestion: 'Pass overwrite: true to replace it, or use a different `name`.',
    })
    return finishReport(report)
  }

  let value: Record<string, unknown>
  switch (kind) {
    case 'loot-table':
      value = lootTable(namespace, name)
      break
    case 'advancement':
      value = advancement(namespace, name, mcVersion)
      break
    case 'predicate':
      value = predicate(namespace, name)
      break
    case 'dimension':
      value = dimension(namespace, name)
      break
    default:
      throw new DecompileError('E_BAD_ARGUMENT', `unsupported datapack kind: ${String(kind)}`)
  }

  const outcome = await writeGenerated(file, jsonText(value), { dryRun: args.dryRun, overwrite: args.overwrite })
  report.files.push(outcome)
  report.summary = `${kind} ${namespace}:${name} ${args.dryRun ? 'planned' : 'written'} → data/${namespace}/${folder}/${name}.json`

  report.findings.push({
    file,
    severity: 'info',
    code: 'DATAPACK_GENERATED',
    message: `${kind} JSON generated for ${args.target} (folder: ${folder})`,
  })
  if (kind === 'advancement') {
    report.notes.push(
      `Add the two lang keys to assets/${namespace}/lang/${args.locale}.json: ` +
        `advancements.${namespace}.${name}.title and advancements.${namespace}.${name}.description.`,
    )
  }
  if (kind === 'dimension') {
    report.notes.push('A custom dimension type needs its own data/<ns>/dimension_type/<id>.json and a portal/dimension key; this file reuses minecraft:overworld.')
  }
  report.nextSteps.push('Reload with /reload (datapacks) or restart the client to validate the JSON in-game.')
  report.data = {
    kind,
    namespace,
    name,
    folder,
    mcVersion,
    path: outcome.path,
    dryRun: args.dryRun,
    json: value,
  }
  return finishReport(report)
}
