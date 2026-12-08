/**
 * `registry-graph` — what each registered object depends on, and what depends on it.
 *
 * A mod's registry is a web of references: a block item needs its block, a
 * spawn egg needs its entity type, a block entity needs its block, and the
 * cross-references decide static-initialisation order. This mode reconstructs
 * that web from the source, draws it, and flags the three things that go wrong
 * in practice: registrations nobody references, reference cycles between static
 * initialisers, and registered objects with no model behind them.
 */

import { join } from 'node:path'
import { readFile } from 'node:fs/promises'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { walkFiles } from '../toolkit/javasource.js'
import type { ForwardToolArgs } from './schema.js'
import { detectModId, pathExists } from './util.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

interface RegistrationNode {
  id: string
  kind: string
  field: string
  /** The `DeferredRegister` constant this id went through, e.g. `BLOCKS`. */
  registry: string
  /** The type that declares that constant; registrations cross files through it. */
  registryOwner?: string
  file: string
  line: number
  outgoing: string[]
  incoming: string[]
  hasModel: boolean
  hasLang: boolean
}

/** `DeferredRegister.create(BuiltInRegistries.BLOCK, MODID)` and its 1.20 variant. */
const DEFERRED = /DeferredRegister\.\s*create\s*\(\s*([^,]+?)\s*,\s*(?:[A-Za-z_$][\w$]*|"[^"]*")\s*\)/g
/** `Registry.register(BuiltInRegistries.ITEM, new ResourceLocation(...), value)` */
const DIRECT = /Registry\.\s*register\s*\(\s*([^,]+?)\s*,\s*(?:new\s+ResourceLocation\s*\([^)]*\)|"([^"]+)")\s*,/g
/** `SOMETHING.register("id", () -> ...)` on a DeferredRegister receiver. */
const DEFERRED_CALL = /([A-Za-z_$][\w$]*)\s*\.\s*register\s*\(\s*"([^"]+)"/g
/** A registry constant name to a coarse kind. */
const REGISTRY_KINDS: Array<[RegExp, string]> = [
  [/BLOCKS?\b/, 'block'],
  [/ITEMS?\b/, 'item'],
  [/BLOCK_ENTITY_TYPES?\b|BLOCK_ENTITY_TYPE\b/, 'block_entity'],
  [/ENTITY_TYPES?\b/, 'entity'],
  [/FLUID/i, 'fluid'],
  [/SOUND_EVENTS?\b/, 'sound'],
  [/PARTICLE_TYPES?\b/, 'particle'],
  [/MENU_TYPES?\b|MENUS?\b/, 'menu'],
  [/RECIPE_SERIALIZERS?\b/, 'recipe'],
  [/CREATIVE_MODE_TABS?\b/, 'tab'],
  [/MOB_EFFECTS?\b/, 'effect'],
  [/ENCHANTMENTS?\b/, 'enchantment'],
  [/ATTRIBUTES?\b/, 'attribute'],
  [/DATA_COMPONENT_TYPES?\b/, 'data_component'],
  [/ARMOR_MATERIALS?\b/, 'armor_material'],
  [/TRIM_MATERIALS?\b/, 'trim_material'],
  [/LOOT_MODIFIER/i, 'loot_modifier'],
]

/** Registry kind implied by the Java type parameter of a `DeferredRegister<T>`. */
const TYPE_KINDS: Array<[RegExp, string]> = [
  [/^Block$/i, 'block'],
  [/^Item$/i, 'item'],
  [/BlockEntityType$/i, 'block_entity'],
  [/^EntityType$/i, 'entity'],
  [/^Fluid$/i, 'fluid'],
  [/^SoundEvent$/i, 'sound'],
  [/^ParticleType$/i, 'particle'],
  [/^MenuType$/i, 'menu'],
  [/^RecipeSerializer$/i, 'recipe'],
  [/^CreativeModeTab$/i, 'tab'],
  [/^MobEffect$/i, 'effect'],
  [/^Enchantment$/i, 'enchantment'],
  [/^Attribute$/i, 'attribute'],
  [/^DataComponentType$/i, 'data_component'],
  [/^ArmorMaterial$/i, 'armor_material'],
  [/^TrimMaterial$/i, 'trim_material'],
  [/LootModifier/i, 'loot_modifier'],
]

/** A field/constant declaration whose initialiser may reference other ids. */
const DECLARATION = /(?:^|\n)[ \t]*(?:(?:public|private|protected|static|final|transient|volatile)[ \t]+)*(?:@[\w.]+(?:\([^)]*\))?[ \t]*)*[\w$.<>\[\], ?]+?[ \t]+([A-Z][A-Z0-9_]+)[ \t]*=\s*([\s\S]*?);/g

/** `val RUBY_BLOCK = BLOCKS.register("ruby_block") { … }` — Kotlin has no semicolon to stop at. */
const KT_DECLARATION = /(?:^|\n)[ \t]*(?:(?:public|private|protected|internal|override|lateinit|const|open|final)[ \t]+)*val[ \t]+([A-Za-z_$][\w$]*)[ \t]*(?::[^=\n]+)?(?:by|=)[ \t]*([^\n]*)/g

export function kindOfRegistry(expression: string): string {
  for (const [pattern, kind] of REGISTRY_KINDS) {
    if (pattern.test(expression)) return kind
  }
  return 'other'
}

/**
 * `DeferredRegister.create(BLOCKS_KEY, "demo")` carries no readable type name,
 * so fall back to the declaration's type argument: `DeferredRegister<Block> BLOCKS`.
 */
export function kindFromDeclaration(text: string, at: number): string {
  const before = text.slice(0, at)
  const java = /DeferredRegister\s*<\s*([\w$.,\s<>\[\]]+?)\s*>\s*[A-Za-z_$][\w$]*\s*=\s*$/.exec(before)
  // Kotlin puts the name first: `val BLOCKS: DeferredRegister<Block> = DeferredRegister.create(...)`
  // or delegates it: `val BLOCKS by DeferredRegister.create(...)`.
  const kotlin = /(?:val|var)\s+[A-Za-z_$][\w$]*\s*:\s*DeferredRegister\s*<\s*([\w$.,\s<>\[\]]+?)\s*>\s*(?:by|=)\s*$/.exec(before)
  const match = java ?? kotlin
  if (match === null) return 'other'
  const type = match[1].split(/[<>,]/).map((part) => part.trim()).filter((part) => part !== '').pop() ?? ''
  const simple = (type.split('.').pop() ?? '').trim()
  if (simple === '') return 'other'
  for (const [pattern, kind] of TYPE_KINDS) {
    if (pattern.test(simple)) return kind
  }
  return 'other'
}

/**
 * The field or property that owns the expression starting at `at`.
 *
 * Java is `DeferredRegister<Block> BLOCKS = …`; Kotlin is `val BLOCKS: DeferredRegister<Block> =`
 * or `val BLOCKS by …`. Kotlin is checked first because its pattern is the more
 * specific one and a Java capture would otherwise never fire on it.
 */
export function declaredFieldBefore(text: string, at: number): string | undefined {
  const window = text.slice(Math.max(0, at - 200), at)
  const kotlin = /(?:val|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=\n]+?)?(?:by|=)\s*$/.exec(window)
  if (kotlin?.[1] !== undefined) return kotlin[1]
  const java = /([A-Za-z_$][\w$]*)\s*=\s*$/.exec(window)
  return java?.[1]
}

/** A name inside a regex, with nothing left to interpret. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The type declared most recently before `at` — the owner of a field. */
function enclosingTypeName(text: string, at: number): string | undefined {
  const window = text.slice(0, at)
  const pattern = /\b(?:class|object|interface|record)\s+([A-Za-z_$][\w$]*)/g
  let name: string | undefined
  let match = pattern.exec(window)
  while (match !== null) {
    name = match[1]
    match = pattern.exec(window)
  }
  return name
}

export function registryKindForFile(file: string): string {
  const lowered = file.toLowerCase()
  if (/blockentity/.test(lowered)) return 'block_entity'
  if (/entity/.test(lowered)) return 'entity'
  if (/item/.test(lowered)) return 'item'
  if (/block/.test(lowered)) return 'block'
  if (/sound/.test(lowered)) return 'sound'
  if (/particle/.test(lowered)) return 'particle'
  if (/effect/.test(lowered)) return 'effect'
  if (/enchant/.test(lowered)) return 'enchantment'
  if (/menu|screen/.test(lowered)) return 'menu'
  if (/recipe/.test(lowered)) return 'recipe'
  if (/creative|tab/.test(lowered)) return 'tab'
  if (/fluid/.test(lowered)) return 'fluid'
  return 'other'
}

interface ScanResult {
  nodes: RegistrationNode[]
  files: number
  registries: Array<{ field: string; kind: string; file: string; line: number }>
}

async function scanRegistrations(root: string, modId: string, maxFiles: number, signal?: AbortSignal): Promise<ScanResult> {
  const files = await walkFiles(
    root,
    (relative) =>
      (relative.endsWith('.java') || relative.endsWith('.kt')) && !relative.includes('build' + '/') && !relative.includes('build' + '\\'),
    { maxFiles, signal },
  )
  const nodes: RegistrationNode[] = []
  const registries: ScanResult['registries'] = []
  const byId = new Map<string, RegistrationNode>()

  /* One read per file: the edge pass needs the same text the node pass used. */
  const texts = new Map<string, string>()
  for (const relative of files) {
    try {
      texts.set(relative, await readFile(join(root, relative), 'utf8'))
    } catch {
      /* A file that vanished between the walk and the read is simply not scanned. */
    }
  }

  /*
   * `BLOCKS.register(...)` is usually written in one class and used in another, so
   * the constant registry is built for the whole project before any node is made.
   */
  const constants = new Map<string, { kind: string; file: string; line: number; owner: string }>()
  for (const relative of files) {
    const text = texts.get(relative)
    if (text === undefined) continue
    const normalized = relative.split('\\').join('/')
    DEFERRED.lastIndex = 0
    let deferred = DEFERRED.exec(text)
    while (deferred !== null) {
      const kind = kindOfRegistry(deferred[1]) === 'other' ? kindFromDeclaration(text, deferred.index) : kindOfRegistry(deferred[1])
      const field = declaredFieldBefore(text, deferred.index)
      if (field !== undefined && !constants.has(field)) {
        constants.set(field, {
          kind,
          file: normalized,
          line: text.slice(0, deferred.index).split('\n').length,
          owner: enclosingTypeName(text, deferred.index) ?? field,
        })
      }
      deferred = DEFERRED.exec(text)
    }
  }

  for (const relative of files) {
    if (signal?.aborted === true) throw new Error('aborted')
    const normalized = relative.split('\\').join('/')
    const text = texts.get(relative)
    if (text === undefined) continue

    // Which DeferredRegister fields this file owns, and for which registry.
    const localRegistries = new Map<string, string>()
    DEFERRED.lastIndex = 0
    let deferred = DEFERRED.exec(text)
    while (deferred !== null) {
      const kind = kindOfRegistry(deferred[1]) === 'other' ? kindFromDeclaration(text, deferred.index) : kindOfRegistry(deferred[1])
      const line = text.slice(0, deferred.index).split('\n').length
      const field = declaredFieldBefore(text, deferred.index) ?? 'REGISTER'
      localRegistries.set(field, kind)
      registries.push({ field, kind, file: normalized, line })
      deferred = DEFERRED.exec(text)
    }
    DIRECT.lastIndex = 0
    let direct = DIRECT.exec(text)
    while (direct !== null) {
      const explicit = direct[2]
      if (explicit !== undefined && explicit !== '') {
        const line = text.slice(0, direct.index).split('\n').length
        registries.push({ field: explicit, kind: kindOfRegistry(direct[1]), file: normalized, line })
      }
      direct = DIRECT.exec(text)
    }

    DEFERRED_CALL.lastIndex = 0
    let call = DEFERRED_CALL.exec(text)
    while (call !== null) {
      const receiver = call[1]
      const id = call[2]
      const line = text.slice(0, call.index).split('\n').length
      const constant = constants.get(receiver)
      const kind = localRegistries.get(receiver) ?? constant?.kind ?? registryKindForFile(normalized)
      if (kind === 'other' && localRegistries.size === 0 && constant === undefined) {
        call = DEFERRED_CALL.exec(text)
        continue
      }
      const node: RegistrationNode = {
        id: `${modId}:${id}`,
        kind,
        field: id.toUpperCase().replace(/[^A-Z0-9_]/g, '_'),
        registry: receiver,
        file: normalized,
        line,
        registryOwner: constant?.owner,
        outgoing: [],
        incoming: [],
        hasModel: false,
        hasLang: false,
      }
      if (!byId.has(node.id)) {
        byId.set(node.id, node)
        nodes.push(node)
      }
      call = DEFERRED_CALL.exec(text)
    }
  }

  // Reference edges: a declaration whose initialiser names another registered
  // field. Field names are uniquified per file, since two modules may both have
  // a `RUBY_BLOCK` in different classes.
  const fieldToNode = new Map<string, RegistrationNode[]>()
  for (const node of nodes) {
    const bucket = fieldToNode.get(node.field) ?? []
    bucket.push(node)
    fieldToNode.set(node.field, bucket)
  }

  for (const relative of files) {
    const normalized = relative.split('\\').join('/')
    const text = texts.get(relative)
    if (text === undefined) continue
    /*
     * An initialiser may name a registered field that lives in another class:
     * `super(ModBlocks.RUBY_BLOCK.get(), …)` in the item, `RUBY_BLOCK` next to it.
     * A bare name is only trusted when the project has one field by that name;
     * a qualified `Owner.NAME` always is.
     */
    const link = (name: string, body: string): void => {
      const target = fieldToNode.get(name)?.find((node) => node.file === normalized)
      if (target === undefined) return
      for (const [other, group] of fieldToNode) {
        if (other === name) continue
        const bare = new RegExp(`\\b${escapeRegExp(other)}\\b`).test(body)
        const qualified = group.some(
          (node) =>
            node.registryOwner !== undefined &&
            new RegExp(`\\b${escapeRegExp(node.registryOwner)}\\s*\\.\\s*${escapeRegExp(other)}\\b`).test(body),
        )
        if (!bare && !qualified) continue
        if (group.length > 1 && !qualified) continue
        for (const node of group) {
          if (node === target) continue
          if (target.outgoing.includes(node.id)) continue
          target.outgoing.push(node.id)
          node.incoming.push(target.id)
        }
      }
    }
    DECLARATION.lastIndex = 0
    let declaration = DECLARATION.exec(text)
    while (declaration !== null) {
      link(declaration[1], declaration[2])
      declaration = DECLARATION.exec(text)
    }
    // Kotlin declarations have no trailing semicolon, so the Java pattern above
    // never matches them; the same edge is rebuilt from one line instead.
    KT_DECLARATION.lastIndex = 0
    let kotlinDeclaration = KT_DECLARATION.exec(text)
    while (kotlinDeclaration !== null) {
      link(kotlinDeclaration[1], kotlinDeclaration[2])
      kotlinDeclaration = KT_DECLARATION.exec(text)
    }
  }

  // Asset presence: a model file named after the registered path, and a lang key.
  const langDir = join(root, 'src/main/resources/assets', modId, 'lang')
  const langText = (await pathExists(join(langDir, 'en_us.json'))) ? await readFile(join(langDir, 'en_us.json'), 'utf8') : ''
  for (const node of nodes) {
    const path = node.id.slice(modId.length + 1)
    const folder = node.kind === 'block' ? 'block' : node.kind === 'item' ? 'item' : ''
    if (folder !== '') {
      node.hasModel = await pathExists(join(root, 'src/main/resources/assets', modId, 'models', folder, `${path}.json`))
      node.hasLang = langText.includes(`"${node.kind}.${modId}.${path}"`)
    } else {
      node.hasModel = true
      node.hasLang = langText.includes(`"${modId}.${path}"`) || langText.includes(`.${modId}.${path}"`)
    }
  }

  return { nodes, files: files.length, registries }
}

/** Tarjan SCC over the reference graph, iterative so a long chain cannot blow the stack. */
function stronglyConnected(ids: string[], edges: Map<string, string[]>): string[][] {
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const result: string[][] = []
  let counter = 0

  for (const start of ids) {
    if (index.has(start)) continue
    const work: Array<{ node: string; edge: number }> = [{ node: start, edge: 0 }]
    index.set(start, counter)
    low.set(start, counter)
    counter += 1
    stack.push(start)
    onStack.add(start)

    while (work.length > 0) {
      const frame = work[work.length - 1]
      const neighbours = edges.get(frame.node) ?? []
      if (frame.edge < neighbours.length) {
        const next = neighbours[frame.edge]
        frame.edge += 1
        if (!index.has(next)) {
          index.set(next, counter)
          low.set(next, counter)
          counter += 1
          stack.push(next)
          onStack.add(next)
          work.push({ node: next, edge: 0 })
        } else if (onStack.has(next)) {
          low.set(frame.node, Math.min(low.get(frame.node) as number, index.get(next) as number))
        }
        continue
      }
      work.pop()
      const previous = work[work.length - 1]
      if (previous !== undefined) {
        low.set(previous.node, Math.min(low.get(previous.node) as number, low.get(frame.node) as number))
      }
      if ((low.get(frame.node) as number) === (index.get(frame.node) as number)) {
        const component: string[] = []
        for (;;) {
          const popped = stack.pop() as string
          onStack.delete(popped)
          component.push(popped)
          if (popped === frame.node) break
        }
        if (component.length > 1) result.push(component)
      }
    }
  }
  return result
}

export async function runRegistryGraph(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const root = args.root
  const report = makeReport('registry-graph', root, '', COPYRIGHT_NOTICE)
  if (signal?.aborted === true) {
    report.notes.push('the call was aborted before the project was scanned')
    report.summary = 'aborted before scanning'
    return finishReport(report)
  }
  const modId = args.modId ?? (await detectModId(root))
  if (modId === undefined || modId === '') {
    report.findings.push(
      finding('error', 'REGISTRY_NO_MOD_ID', 'cannot determine the mod id (no gradle.properties mod_id and no mods.toml modId).', {
        suggestion: 'Pass modId explicitly.',
      }),
    )
    report.summary = 'registry-graph needs a mod id'
    return finishReport(report)
  }
  const maxFiles = args.maxFiles ?? 20_000
  const scanned = await scanRegistrations(root, modId, maxFiles, signal)
  const nodes = scanned.nodes

  if (nodes.length === 0) {
    report.findings.push(
      finding('error', 'REGISTRY_NO_ENTRIES', `no DeferredRegister.register("…") call found under ${root}`, {
        suggestion: 'The scanner looks for DeferredRegister and Registry.register; a project that registers reflectively needs mode="arch" instead.',
      }),
    )
    report.summary = `no registrations found for ${modId}`
    return finishReport(report)
  }

  const ids = nodes.map((node) => node.id)
  const edges = new Map<string, string[]>(nodes.map((node) => [node.id, node.outgoing]))
  const cycles = stronglyConnected(ids, edges)
  const kindCounts = new Map<string, number>()
  for (const node of nodes) kindCounts.set(node.kind, (kindCounts.get(node.kind) ?? 0) + 1)

  for (const node of nodes) {
    if (node.outgoing.length === 0 && node.incoming.length === 0) {
      report.findings.push(
        finding('info', 'REGISTRY_ISOLATED', `${node.id} (${node.kind}) is not referenced by and does not reference another registration`, {
          file: node.file,
          line: node.line,
          suggestion: 'Either wire it into a creative tab / block item, or delete it.',
        }),
      )
    }
    if ((node.kind === 'block' || node.kind === 'item') && !node.hasModel) {
      report.findings.push(
        finding('warning', 'REGISTRY_NO_MODEL', `${node.id} has no ${node.kind} model at assets/${modId}/models/${node.kind}/…`, {
          file: node.file,
          line: node.line,
          suggestion: 'Run the toolkit mode="assets" to emit the blockstate/model skeleton.',
        }),
      )
    }
    if (!node.hasLang) {
      report.findings.push(
        finding('info', 'REGISTRY_NO_LANG', `${node.id} has no matching en_us lang key`, { file: node.file, line: node.line }),
      )
    }
    const inbound = node.incoming.length
    if (inbound >= 3) {
      report.notes.push(`${node.id} is referenced by ${inbound} other registration(s): changing it ripples.`)
    }
  }
  for (const cycle of cycles.slice(0, 6)) {
    report.findings.push(
      finding('warning', 'REGISTRY_CYCLE', `reference cycle between ${cycle.join(' → ')}`, {
        suggestion: 'Static fields that reference each other risk a half-initialised object; move one side into a supplier (`() -> ...`).',
      }),
    )
  }

  const totalEdges = nodes.reduce((total, node) => total + node.outgoing.length, 0)
  const kindSummary = [...kindCounts.entries()].map(([kind, count]) => `${kind} ${count}`).join(', ')
  report.summary = `${nodes.length} registration(s) (${kindSummary}), ${totalEdges} reference edge(s), ${cycles.length} cycle(s)`

  const mermaidNodes = nodes.slice(0, 40)
  const mermaidLines: string[] = ['flowchart LR']
  const indexOf = new Map<string, number>()
  for (let index = 0; index < mermaidNodes.length; index += 1) {
    const node = mermaidNodes[index]
    indexOf.set(node.id, index)
    mermaidLines.push(`  r${index}["${node.id.slice(modId.length + 1)}<br/><small>${node.kind}</small>"]`)
  }
  for (const node of mermaidNodes) {
    for (const target of node.outgoing) {
      const from = indexOf.get(node.id)
      const to = indexOf.get(target)
      if (from === undefined || to === undefined) continue
      mermaidLines.push(`  r${from} --> r${to}`)
    }
  }

  const findNode = (id: string): RegistrationNode | undefined => nodes.find((node) => node.id === id)

  report.data = {
    modId,
    files: scanned.files,
    registrations: nodes.length,
    edges: totalEdges,
    cycles,
    registries: scanned.registries,
    mermaid: mermaidLines.join('\n'),
    tables: [
      {
        title: 'Registrations',
        headers: ['id', 'kind', 'references', 'referenced by', 'model', 'lang'],
        rows: nodes.slice(0, 24).map((node) => [
          node.id,
          node.kind,
          String(node.outgoing.length),
          String(node.incoming.length),
          node.hasModel ? 'yes' : node.kind === 'block' || node.kind === 'item' ? 'no' : '—',
          node.hasLang ? 'yes' : 'no',
        ]),
      },
      {
        title: 'Edges',
        headers: ['from', 'to'],
        rows: nodes.flatMap((node) => node.outgoing.map((target) => [node.id, target])).slice(0, 24).map((row) => {
          const from = findNode(row[0])
          const to = findNode(row[1])
          return [from?.id ?? row[0], to?.id ?? row[1]]
        }),
      },
    ],
  }
  report.notes.push(
    'Edges come from field initialisers that name another registered field: a bare name counts when the project has one field by that name, a qualified `Owner.NAME` always does. A reference through a helper method is not drawn.',
  )
  report.nextSteps.push('Fix any REGISTRY_CYCLE with a supplier, then run mode="release-check" to confirm the assets line up.')
  return finishReport(report)
}