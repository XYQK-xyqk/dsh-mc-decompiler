/**
 * v2.35.0 — two things a real jar was allowed to lie to us about:
 * a dependency's `type` was ignored, and a mixin config was guessed from the
 * filename alone.
 *
 * 1. Forge / NeoForge metadata declares `type = "incompatible"` (and
 *    `discouraged`) next to `mandatory`. The reader only understood
 *    `type = "optional"`, so a block that says "this mod must not be installed
 *    next to mine" was reported as `required` — the exact opposite claim. The
 *    author's `reason` was dropped as well. Type now decides the kind, and an
 *    unknown type is called out instead of being silently read as required.
 *
 * 2. Mixin configs were discovered with `/[^/]*mixins?[^/]*\.json$/`, which
 *    matches any filename *containing* `mixin` — and Create ships datapack
 *    recipes named `mud_by_mixing.json`, because `mixing` starts with `mixin`.
 *    Each was parsed as a mixin config and produced a "not declared by the mod
 *    metadata" warning plus follow-up noise. The token must now be a whole
 *    dot-separated segment, and an undeclared file only counts when its JSON
 *    actually looks like a config.
 */

import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeConfig } from '../lib/config.js'
import { writeZip } from '../lib/core/zipper.js'
import { looksLikeMixinConfigName } from '../lib/core/mixin.js'
import { executeDecompileTool } from '../lib/tool/execute.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')

let passed = 0
let failed = 0

function check(name, condition, detail) {
  if (condition) {
    passed += 1
    process.stdout.write(`  ok   ${name}\n`)
  } else {
    failed += 1
    process.stdout.write(`  FAIL ${name}${detail === undefined ? '' : ` — ${detail}`}\n`)
  }
}

const NEOFORGE_TOML = `modLoader="javafml"
loaderVersion="[4,)"
license="MIT"

[[mods]]
modId="demo_neo"
version="1.0.0"
displayName="NeoForge Fixture"
description='''Self-authored fixture jar for the v2.35.0 dependency-type test.'''
authors="DSH"

[[dependencies.demo_neo]]
    modId="neoforge"
    mandatory=true
    versionRange="[4,)"
    ordering="NONE"
    side="BOTH"

[[dependencies.demo_neo]]
    modId="optional_neighbour"
    type="optional"
    ordering="NONE"
    side="BOTH"

[[dependencies.demo_neo]]
    modId="discouraged_neighbour"
    type="discouraged"
    ordering="NONE"
    side="BOTH"

[[dependencies.demo_neo]]
    modId="radium"
    type="incompatible"
    ordering="NONE"
    side="BOTH"
    reason='''Radium rewrites the same render paths; running both crashes on startup.'''

[[dependencies.demo_neo]]
    modId="broken_neighbour"
    type="sometimes"
    ordering="NONE"
    side="BOTH"

[[mixins]]
config="demo.mixins.json"
`

const MIXIN_CONFIG = {
  required: true,
  minVersion: '0.8',
  package: 'com.example.demo.mixin',
  compatibilityLevel: 'JAVA_17',
  mixins: ['ServerPlayerMixin'],
  injectors: { defaultRequire: 1 },
}

/** A datapack recipe: a JSON object that happens to live under a `mixing` folder. */
const DECOY_RECIPE = {
  type: 'demo:mixing',
  ingredients: [{ item: 'minecraft:dirt' }],
  results: [{ item: 'minecraft:mud' }],
}

/** Named like a mixin config, but its content is a recipe — the shape gate must drop it. */
const DECOY_SHAPED = {
  type: 'demo:mixing',
  results: [{ item: 'minecraft:dough' }],
}

async function main() {
  const workDir = await mkdtemp(path.join(tmpdir(), 'dsh-v2350-'))
  const config = {
    ...normalizeConfig({}),
    outputRoot: path.join(workDir, 'out'),
    auditLogPath: path.join(workDir, 'audit.jsonl'),
    taskCacheDir: path.join(workDir, 'cache'),
    mappingsCacheDir: path.join(workDir, 'maps'),
    historyPath: path.join(workDir, 'history.jsonl'),
  }
  const run = (args) =>
    executeDecompileTool({ iOwnTheRights: true, ...args }, { cwd: workDir, pluginRoot, config })

  // ------------------------------------------------------------------------
  process.stdout.write('\n[1] A — the filename decides nothing on its own\n')

  check('a conventional config name is accepted', looksLikeMixinConfigName('demo.mixins.json'))
  check('a bare mixins.json is accepted', looksLikeMixinConfigName('mixins.json'))
  check('a dotted variant is accepted', looksLikeMixinConfigName('mixins.dev.json'))
  check('a side-qualified name is accepted', looksLikeMixinConfigName('foo.mixins.client.json'))
  check('a nested path is accepted', looksLikeMixinConfigName('assets/foo/mixins.json'))
  check('Create\'s datapack recipe is rejected', !looksLikeMixinConfigName('data/create/recipe/mixing/mud_by_mixing.json'))
  check('a bare mixing folder is rejected', !looksLikeMixinConfigName('data/demo/recipe/mixing.json'))
  check('a mixin-named java source is rejected', !looksLikeMixinConfigName('com/example/MixinHelper.java'))
  check('a class file is rejected', !looksLikeMixinConfigName('com/example/mixin/ItemStackMixin.class'))
  check('a prefixed word is rejected', !looksLikeMixinConfigName('data/demo/recipe/mixinsanity.json'))

  // ------------------------------------------------------------------------
  process.stdout.write('\n[2] B — a jar with an incompatible dependency and two decoys\n')

  const jarPath = path.join(workDir, 'demo-neo.jar')
  await writeZip(jarPath, [
    { name: 'META-INF/neoforge.mods.toml', data: NEOFORGE_TOML },
    { name: 'demo.mixins.json', data: JSON.stringify(MIXIN_CONFIG, null, 2) },
    { name: 'data/demo/recipe/mixing/mud_by_mixing.json', data: JSON.stringify(DECOY_RECIPE, null, 2) },
    { name: 'data/demo/recipe/mixing/dough_by_mixing.json', data: JSON.stringify(DECOY_RECIPE, null, 2) },
    // Right name, wrong payload: parsed, found not to be a mixin config, dropped quietly.
    { name: 'data/demo/recipe/fake.mixins.json', data: JSON.stringify(DECOY_SHAPED, null, 2) },
  ])

  const deps = await run({ mode: 'dependencies', target: jarPath })
  const report = deps.dependencies
  check('the jar is read as neoforge', deps.loader?.type === 'neoforge', JSON.stringify(deps.loader))
  check('every declared block is counted', report.total === 5, JSON.stringify(report.entries.map((e) => e.id)))
  check('the incompatible block is not a requirement', report.required === 2, JSON.stringify({ required: report.required }))
  check('the incompatible block is counted as incompatible', report.incompatible === 1, JSON.stringify(report))
  check('optional is still optional', report.optional === 2, JSON.stringify({ optional: report.optional }))

  const radium = report.entries.find((entry) => entry.id === 'radium')
  check('the incompatible entry keeps its kind', radium?.kind === 'incompatible', JSON.stringify(radium ?? null))
  check('the author\'s reason survives', (radium?.reason ?? '').includes('crashes on startup'), JSON.stringify(radium?.reason ?? null))

  const discouraged = report.entries.find((entry) => entry.id === 'discouraged_neighbour')
  check('a discouraged dependency is not a requirement', discouraged?.kind === 'optional', JSON.stringify(discouraged ?? null))

  const unknown = report.notes.filter((note) => note.includes('"sometimes"'))
  check('an unknown type is called out', unknown.length === 1, JSON.stringify(report.notes))

  // ------------------------------------------------------------------------
  process.stdout.write('\n[3] C — the decoys are not mixin configs\n')

  const inspect = await run({ mode: 'inspect', target: jarPath })
  const files = (inspect.mixins?.configurations ?? []).map((entry) => entry.file)
  check('exactly one config is found', files.length === 1, JSON.stringify(files))
  check('the real config is the one found', files[0] === 'demo.mixins.json', JSON.stringify(files))
  check('the mixin class is read from it', inspect.mixins?.totalMixinClasses === 1, JSON.stringify(inspect.mixins?.totalMixinClasses))

  const mixinWarnings = (inspect.warnings ?? []).filter((warning) => /mixing|fake\.mixins|not declared/.test(warning))
  check('no decoy produces a warning', mixinWarnings.length === 0, JSON.stringify(mixinWarnings))
  check(
    'the real config is not flagged as undeclared',
    !(inspect.warnings ?? []).some((warning) => warning.includes('not declared by the mod metadata')),
    JSON.stringify(inspect.warnings),
  )

  // ------------------------------------------------------------------------
  process.stdout.write('\n[4] D — a genuinely undeclared config is still reported\n')

  const strictJar = path.join(workDir, 'undeclared.jar')
  await writeZip(strictJar, [
    // The toml declares no [[mixins]] block at all.
    { name: 'META-INF/neoforge.mods.toml', data: NEOFORGE_TOML.replace(/\[\[mixins\]\][\s\S]*$/, '') },
    { name: 'demo.mixins.json', data: JSON.stringify(MIXIN_CONFIG, null, 2) },
  ])
  const undeclared = await run({ mode: 'inspect', target: strictJar })
  const flagged = (undeclared.warnings ?? []).filter((warning) => warning.includes('not declared by the mod metadata'))
  check('an undeclared but real config is still flagged', flagged.length === 1, JSON.stringify(undeclared.warnings))
  check('the undeclared config is still parsed', (undeclared.mixins?.configurations ?? []).length === 1, JSON.stringify(undeclared.mixins?.configurations))

  // A JSON object with no package and no class arrays is not a config, even
  // when it is named like one and nothing declared it.
  const emptyJar = path.join(workDir, 'not-a-config.jar')
  await writeZip(emptyJar, [
    { name: 'META-INF/neoforge.mods.toml', data: NEOFORGE_TOML.replace(/\[\[mixins\]\][\s\S]*$/, '') },
    { name: 'demo.mixins.json', data: JSON.stringify({ type: 'demo:crafting', results: [] }, null, 2) },
  ])
  const empty = await run({ mode: 'inspect', target: emptyJar })
  check('a mixin-named recipe is not flagged', !(empty.warnings ?? []).some((warning) => warning.includes('not declared')), JSON.stringify(empty.warnings))
  check('a mixin-named recipe is not a configuration', (empty.mixins?.configurations ?? []).length === 0, JSON.stringify(empty.mixins?.configurations))

  // ------------------------------------------------------------------------
  process.stdout.write('\n[5] E — "nothing attached" says which one it means\n')

  // The pipeline files its overview in a workspace. Two different things can stop
  // that: no workspace is active, or `name` points at one the store does not have.
  // Both used to come back as the same sentence — "No workspace is active" — which
  // was simply false in the second case.
  const storeHome = path.join(workDir, 'ws-store')
  const previousHome = process.env.MC_WORKSPACE_HOME
  process.env.MC_WORKSPACE_HOME = storeHome
  try {
    const { makeWorkspaceTool } = await import('../lib/workspace/index.js')
    const workspaceTool = makeWorkspaceTool(config, workDir)
    const ws = (args) => workspaceTool.execute(args, {})
    const pipelineJar = path.join(workDir, 'attach.jar')
    await writeZip(pipelineJar, [
      { name: 'META-INF/neoforge.mods.toml', data: NEOFORGE_TOML },
      { name: 'demo.mixins.json', data: JSON.stringify(MIXIN_CONFIG, null, 2) },
    ])

    const created = await ws({ mode: 'workspace', action: 'create', name: 'probe-lib', root: workDir, kind: 'library' })
    check('a library workspace is created', created?.data?.workspace?.slug === 'probe-lib', JSON.stringify(created?.data))
    await ws({ mode: 'workspace', action: 'switch', name: 'probe-lib' })

  const attachedRun = await ws({ mode: 'pipeline', preset: 'audit-full', jarPath: pipelineJar, iOwnTheRights: true })
    const attached = attachedRun?.data?.attached
    check('an active workspace receives the overview', attached?.slug === 'probe-lib' && typeof attached?.file === 'string', JSON.stringify(attached))
    const reportDir = path.join(storeHome, 'probe-lib', 'reports')
    const written = attached?.file !== undefined && existsSync(path.join(reportDir, attached.file))
    check('the attached report really exists on disk', written, reportDir)

  const bogus = await ws({ mode: 'pipeline', preset: 'audit-full', jarPath: pipelineJar, iOwnTheRights: true, name: 'no-such-workspace' })
    const notes = bogus?.notes ?? []
    check('a missing named workspace is not called "no active workspace"', !notes.some((note) => note.startsWith('No workspace is active')), JSON.stringify(notes))
    check('the note names the workspace that was not found', notes.some((note) => note.includes('"no-such-workspace"') && note.includes('not in the store')), JSON.stringify(notes))
    check('the note points at the workspace that is active', notes.some((note) => note.includes('"probe-lib"')), JSON.stringify(notes))
  } finally {
    if (previousHome === undefined) delete process.env.MC_WORKSPACE_HOME
    else process.env.MC_WORKSPACE_HOME = previousHome
  }

  // ------------------------------------------------------------------------
  process.stdout.write(`\nfeatures-v2350: ${passed} passed, ${failed} failed\n`)
  await rm(workDir, { recursive: true, force: true })
  if (failed > 0) process.exitCode = 1
}

await main()
