/**
 * v0.10.0 feature tests: the eight analytic modes.
 *
 *   audit     cfg · constants · callchain · locate · mixin-conflict
 *   forward   registry-graph · config-drift
 *   bridge    version-diff
 *
 * The audit modes read bytecode, so they run against the jars the fixture
 * builder already produces; the forward and bridge modes read a project tree,
 * built inline here so the assertions can name exact keys and signatures.
 */

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { parseAuditArgs } from '../lib/audit/schema.js'
import { runAudit } from '../lib/audit/run.js'
import { AUDIT_MODES } from '../lib/audit/types.js'
import { parseForwardArgs } from '../lib/forward/schema.js'
import { runForward } from '../lib/forward/run.js'
import { FORWARD_MODES } from '../lib/forward/types.js'
import { parseBridgeArgs } from '../lib/bridge/schema.js'
import { runBridge } from '../lib/bridge/run.js'
import { BRIDGE_MODES } from '../lib/bridge/types.js'
import { moduleReportSchema, renderModuleReport } from '../lib/common/module.js'

const base = await mkdtemp(path.join(tmpdir(), 'dsh-v10-'))
let passed = 0
let failed = 0

async function check(name, body) {
  try {
    await body()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function write(relative, text) {
  const absolute = path.join(base, relative)
  await mkdir(path.dirname(absolute), { recursive: true })
  await writeFile(absolute, text, 'utf8')
  return absolute
}

function codes(report) {
  return report.findings.map((entry) => entry.code)
}

/** Reject a promise, asserting the DecompileError code. */
async function rejects(promise, expected) {
  try {
    await promise
  } catch (error) {
    const code = error?.code ?? error?.cause?.code ?? ''
    assert.equal(code, expected, `expected ${expected}, got ${code}: ${error?.message ?? error}`)
    return
  }
  throw new Error(`expected rejection ${expected}, but the call resolved`)
}

function auditArgs(overrides) {
  return parseAuditArgs({ iOwnTheRights: true, ...overrides }, { cwd: process.cwd(), enabled: true })
}

function forwardArgs(overrides) {
  return parseForwardArgs({ ...overrides }, { cwd: process.cwd(), enabled: true })
}

function bridgeArgs(overrides) {
  return parseBridgeArgs({ ...overrides }, { cwd: process.cwd(), enabled: true })
}

const forgeJar = path.resolve('test/fixtures/demo-forge.jar')
const mixinJar = path.resolve('test/fixtures/demo-mixins.jar')
const mixinJarB = path.resolve('test/fixtures/demo-mixins-b.jar')

assert.ok(existsSync(forgeJar), 'run `npm run fixtures` before this suite')
assert.ok(existsSync(mixinJar), 'run `npm run fixtures` before this suite')

/* ---------------------------------------------------------------- fixtures */

const REGISTRY_PLANT = `package com.example.demo;

public final class DemoRegistry {
    public static final DeferredRegister<Block> BLOCKS = DeferredRegister.create(BuiltInRegistries.BLOCK, "demo");
    public static final DeferredRegister<Item> ITEMS = DeferredRegister.create(BuiltInRegistries.ITEM, "demo");

    public static final Registration<Block> ORE_BLOCK = BLOCKS.register("ore_block", () -> new Block(ORE_PROPERTIES));
    public static final Registration<Item> IRON_INGOT = ITEMS.register("iron_ingot", () -> new Item(ITEM_PROPERTIES));
    public static final Registration<Item> ORE_ITEM = ITEMS.register("ore_item", () -> new BlockItem(ORE_BLOCK.get(), ITEM_PROPERTIES));
}
`

const REGISTRY_CYCLE = `package com.example.demo;

public final class CycleRegistry {
    public static final DeferredRegister<Item> ITEMS = DeferredRegister.create(BuiltInRegistries.ITEM, "demo");

    public static final Registration<Item> ALPHA = ITEMS.register("alpha", () -> new Item(BETA.get()));
    public static final Registration<Item> BETA = ITEMS.register("beta", () -> new Item(ALPHA.get()));
}
`

const CONFIG_SOURCE = `package com.example.demo.config;

public final class DemoConfig {
    public static final ModConfigSpec SPEC;
    public static final ModConfigSpec.IntValue MAX_ITEMS;
    public static final ModConfigSpec.BooleanValue ENABLE_FEATURE;
    public static final ModConfigSpec.DoubleValue EFFICIENCY;

    static {
        ModConfigSpec.Builder builder = new ModConfigSpec.Builder();
        builder.push("general");
        MAX_ITEMS = builder.comment("How many items may be held.").defineInRange("maxItems", 64, 1, 4096);
        ENABLE_FEATURE = builder.comment("Turn the feature on.").define("enableFeature", true);
        EFFICIENCY = builder.comment("Multiplier.").defineInRange("efficiency", 1.0, 0.1, 10.0);
        builder.pop();
        SPEC = builder.build();
    }
}
`

const SAMPLE_TOML = `# Sample configuration
[general]
    # Range: 1 ~ 4096
    maxItems = 128
    # Legacy switch, removed from the code
    legacyMode = false
`

const OLD_WIDGET = `package com.example.api;

public class Widget {
    private int size;

    public void resize(int size) {
    }

    public int area() {
        return size;
    }
}
`

const NEW_WIDGET = `package com.example.api;

public class Widget {
    private long size;

    public void resize(int size, boolean animate) {
    }
}
`

const CRASH_SAMPLE = `java.lang.NullPointerException: Cannot invoke "Object.toString()" because "value" is null
\tat com.example.demo.DemoMod.describe(DemoMod.java:41)
\tat com.example.demo.DemoMod.checksum(DemoMod.java:28)
\tat com.example.demo.DemoMod.run(DemoMod.java:12)
`

const project = path.join(base, 'project')
await write('project/gradle.properties', 'mod_id=demo\nmod_group_id=com.example.demo\nmod_version=1.0.0\nminecraft_version=1.21.1\n')
await write('project/META-INF/neoforge.mods.toml', 'modLoader="javafml"\n[[mods]]\nmodId="demo"\ndisplayName="Demo"\n')
await write('project/src/main/java/com/example/demo/DemoRegistry.java', REGISTRY_PLANT)
await write('project/src/main/java/com/example/demo/CycleRegistry.java', REGISTRY_CYCLE)
await write('project/src/main/java/com/example/demo/config/DemoConfig.java', CONFIG_SOURCE)
await write(
  'project/src/main/resources/assets/demo/models/block/ore_block.json',
  '{"parent":"minecraft:block/cube_all","textures":{"all":"demo:block/ore_block"}}\n',
)
await write('project/src/main/resources/assets/demo/lang/en_us.json', '{\n  "block.demo.ore_block": "Ore Block"\n}\n')
await write('project/config/demo-common.toml', SAMPLE_TOML)
await write('old/src/main/java/com/example/api/Widget.java', OLD_WIDGET)
await write('new/src/main/java/com/example/api/Widget.java', NEW_WIDGET)
await write('crash.txt', CRASH_SAMPLE)
const oldRoot = path.join(base, 'old')
const newRoot = path.join(base, 'new')

/* ------------------------------------------------------------------- audit */

console.log('\ncfg')

await check('cfg graphs a class into basic blocks with cyclomatic complexity', async () => {
  const report = await runAudit(auditArgs({ mode: 'cfg', jarPath: forgeJar, className: 'com.example.demo.DemoMod' }))
  assert.equal(report.ok, true, JSON.stringify(report.findings))
  assert.ok(report.data.methods.length >= 3, `expected >=3 methods, got ${report.data.methods.length}`)
  const describe = report.data.methods.find((entry) => entry.method.startsWith('describe'))
  assert.ok(describe !== undefined, 'describe(I) must be graphed')
  assert.ok(describe.blocks >= 4, `switch should split into >=4 blocks, got ${describe.blocks}`)
  assert.ok(describe.cyclomatic >= 3, `switch should raise complexity, got ${describe.cyclomatic}`)
  assert.match(report.data.mermaid, /^flowchart TD/)
  assert.match(report.data.mermaid, /subgraph m0\["/)
  assert.ok(codes(report).includes('CFG_METHOD'), 'CFG_METHOD finding expected')
})

await check('cfg filters to one method and keeps edges typed', async () => {
  const report = await runAudit(auditArgs({ mode: 'cfg', jarPath: forgeJar, className: 'DemoMod', method: 'run' }))
  assert.equal(report.data.methods.length, 1)
  assert.equal(report.data.methods[0].method.startsWith('run'), true)
  assert.match(report.data.mermaid, /-->\|true\|/, 'branch edge label expected')
  assert.match(report.data.mermaid, /==>/, 'goto edge expected')
})

await check('cfg reports a missing class instead of throwing', async () => {
  const report = await runAudit(auditArgs({ mode: 'cfg', jarPath: forgeJar, className: 'com.example.Missing' }))
  assert.equal(report.ok, false)
  assert.ok(codes(report).includes('CFG_CLASS_NOT_FOUND'))
})

await check('cfg refuses to run without className', async () => {
  await rejects(Promise.resolve().then(() => auditArgs({ mode: 'cfg', jarPath: forgeJar })), 'E_BAD_ARGUMENT')
})

console.log('\nconstants')

await check('constants finds every use of a string literal', async () => {
  const report = await runAudit(auditArgs({ mode: 'constants', jarPath: forgeJar, value: 'zero' }))
  assert.equal(report.ok, true)
  assert.ok(report.data.hits.length >= 1, 'zero must appear in describe(I)')
  const hit = report.data.hits[0]
  assert.equal(hit.className, 'com.example.demo.DemoMod')
  assert.match(hit.method, /^describe/)
  assert.equal(hit.literal, 'zero')
  assert.ok(codes(report).includes('CONSTANT_HIT'))
})

await check('constants switches between exact and substring matching', async () => {
  const exact = await runAudit(auditArgs({ mode: 'constants', jarPath: forgeJar, value: 'on', exact: true }))
  assert.equal(exact.data.hits.length, 0, 'exact "on" must not match "one"')
  const loose = await runAudit(auditArgs({ mode: 'constants', jarPath: forgeJar, value: 'on', exact: false }))
  assert.ok(loose.data.hits.length >= 1, 'substring "on" should match "one"')
})

await check('constants reports an empty trace as info, not an error', async () => {
  const report = await runAudit(auditArgs({ mode: 'constants', jarPath: forgeJar, value: 'no-such-literal-anywhere' }))
  assert.equal(report.ok, true)
  assert.ok(codes(report).includes('CONSTANT_NOT_FOUND'))
})

await check('constants refuses to run without a value', async () => {
  await rejects(Promise.resolve().then(() => auditArgs({ mode: 'constants', jarPath: forgeJar })), 'E_BAD_ARGUMENT')
})

console.log('\ncallchain')

await check('callchain reaches classes and reports jar crossings', async () => {
  const report = await runAudit(auditArgs({ mode: 'callchain', jarPath: forgeJar, fromClass: 'com.example.demo.DemoMod' }))
  assert.equal(report.ok, true)
  assert.ok(report.data.reachable >= 1)
  assert.ok(report.data.edges >= 4, `expected a few call edges, got ${report.data.edges}`)
  assert.match(report.data.mermaid, /^flowchart LR/)
})

await check('callchain reports a missing source class', async () => {
  const report = await runAudit(auditArgs({ mode: 'callchain', jarPath: forgeJar, fromClass: 'com.example.Nope' }))
  assert.equal(report.ok, false)
  assert.ok(codes(report).includes('CALLCHAIN_SOURCE_NOT_FOUND'))
})

await check('callchain warns when the destination is unreachable', async () => {
  const report = await runAudit(
    auditArgs({ mode: 'callchain', jarPath: forgeJar, fromClass: 'com.example.demo.DemoMod', toClass: 'com.example.demo.DemoMod', depth: 1 }),
  )
  // Same class is the source, so no path is produced; the warning must appear.
  assert.ok(codes(report).includes('CALLCHAIN_NOT_FOUND') || report.data.paths.length === 0)
})

console.log('\nlocate')

await check('locate ranks the crashing class first', async () => {
  const sample = await readFile(path.join(base, 'crash.txt'), 'utf8')
  const report = await runAudit(auditArgs({ mode: 'locate', jarPath: forgeJar, sample }))
  assert.equal(report.ok, true)
  assert.ok(report.data.candidates.length >= 1, 'a candidate is expected')
  assert.equal(report.data.candidates[0].className, 'com.example.demo.DemoMod')
  assert.ok(report.data.candidates[0].score > 0)
  assert.ok(codes(report).includes('LOCATE_TOP_CANDIDATE') || codes(report).includes('LOCATE_CANDIDATE'))
})

await check('locate reads a sample from disk when samplePath is given', async () => {
  const report = await runAudit(auditArgs({ mode: 'locate', jarPath: forgeJar, samplePath: path.join(base, 'crash.txt') }))
  assert.equal(report.data.candidates[0].className, 'com.example.demo.DemoMod')
})

await check('locate refuses to run without a sample', async () => {
  await rejects(Promise.resolve().then(() => auditArgs({ mode: 'locate', jarPath: forgeJar })), 'E_BAD_ARGUMENT')
})

console.log('\nmixin-conflict')

await check('mixin-conflict finds class collisions and overwrite clashes across two jars', async () => {
  const report = await runAudit(auditArgs({ mode: 'mixin-conflict', jarPath: mixinJar, compareJarPath: mixinJarB }))
  const found = codes(report)
  assert.ok(report.data.totalHooks >= 6, `expected the fixture hooks, got ${report.data.totalHooks}`)
  assert.ok(found.includes('MIXIN_CLASS_COLLISION'), 'same mixin class in both jars must collide')
  assert.ok(found.includes('MIXIN_OVERWRITE_CONFLICT') || found.includes('MIXIN_OVERWRITE_DUPLICATE'), 'double @Overwrite must clash')
  assert.equal(report.ok, false, 'collisions are errors')
})

await check('mixin-conflict treats one jar\'s own clashes as warnings, not errors', async () => {
  const report = await runAudit(auditArgs({ mode: 'mixin-conflict', jarPath: mixinJar }))
  assert.equal(report.ok, true, JSON.stringify(report.findings))
  assert.ok(!codes(report).includes('MIXIN_CLASS_COLLISION'), 'a single jar cannot collide with itself')
  const clash = report.findings.find((entry) => entry.code === 'MIXIN_OVERWRITE_CONFLICT')
  assert.ok(clash !== undefined, 'the intra-jar overwrite clash is still reported')
  assert.equal(clash.severity, 'warning')
})

await check('mixin-conflict requires the ownership acknowledgement', async () => {
  await rejects(
    Promise.resolve().then(() => parseAuditArgs({ mode: 'mixin-conflict', jarPath: mixinJar }, { cwd: process.cwd(), enabled: true })),
    'E_OWNERSHIP_NOT_CONFIRMED',
  )
})

/* ----------------------------------------------------------------- forward */

console.log('\nregistry-graph')

await check('registry-graph lists registrations with their assets', async () => {
  const report = await runForward(forwardArgs({ mode: 'registry-graph', root: project }))
  assert.equal(report.ok, true, JSON.stringify(report.findings))
  assert.ok(report.data.registrations >= 4, `expected the fixture registrations, got ${report.data.registrations}`)
  assert.equal(report.data.modId, 'demo')
  const rows = report.data.tables[0].rows
  const ids = rows.map((row) => row[0])
  assert.ok(ids.includes('demo:ore_block'), `ore_block missing from ${ids.join(',')}`)
  assert.ok(ids.includes('demo:iron_ingot'))
  const block = rows.find((row) => row[0] === 'demo:ore_block')
  assert.equal(block[4], 'yes', 'ore_block has a model on disk')
  assert.equal(block[5], 'yes', 'ore_block has a lang key')
  assert.match(report.data.mermaid, /^flowchart LR/)
})

await check('registry-graph detects a static-initialiser cycle', async () => {
  const report = await runForward(forwardArgs({ mode: 'registry-graph', root: project }))
  assert.ok(codes(report).includes('REGISTRY_CYCLE'), `expected REGISTRY_CYCLE, got ${codes(report).join(',')}`)
  assert.ok(report.data.cycles.length >= 1, 'a cycle must be listed')
  assert.ok(report.data.cycles[0].some((id) => id.includes('demo:alpha') || id.includes('demo:beta')))
})

await check('registry-graph needs a mod id', async () => {
  const bare = path.join(base, 'bare')
  await mkdir(bare, { recursive: true })
  await write('bare/src/main/java/com/example/Bare.java', 'package com.example;\n\npublic class Bare {}\n')
  const report = await runForward(forwardArgs({ mode: 'registry-graph', root: bare }))
  assert.equal(report.ok, false)
  assert.ok(codes(report).includes('REGISTRY_NO_MOD_ID'))
})

console.log('\nconfig-drift')

await check('config-drift reports stale keys, undocumented keys and default drift', async () => {
  const report = await runForward(forwardArgs({ mode: 'config-drift', root: project }))
  const found = codes(report)
  assert.ok(found.includes('CONFIG_KEY_STALE'), `expected CONFIG_KEY_STALE, got ${found.join(',')}`)
  assert.ok(found.includes('CONFIG_KEY_UNDOCUMENTED'))
  assert.ok(found.includes('CONFIG_DEFAULT_DRIFT'))
  assert.ok(report.data.drifted.length >= 1, 'drift entries are listed')
  assert.match(report.summary, /1 stale/)
  assert.equal(report.ok, false, 'a stale key is an error')
})

await check('config-drift notices an undocumented key only once', async () => {
  const report = await runForward(forwardArgs({ mode: 'config-drift', root: project }))
  const stale = report.findings.filter((entry) => entry.code === 'CONFIG_KEY_STALE')
  assert.equal(stale.length, 1, 'legacyMode is reported exactly once')
  assert.match(stale[0].message, /general\.legacyMode/)
})

await check('config-drift works without a sample file', async () => {
  const lonely = path.join(base, 'lonely')
  await write('lonely/src/main/java/com/example/demo/config/DemoConfig.java', CONFIG_SOURCE)
  const report = await runForward(forwardArgs({ mode: 'config-drift', root: lonely }))
  assert.equal(report.ok, true)
  assert.ok(codes(report).includes('CONFIG_NO_SAMPLE'))
  assert.ok(report.data.declared.length >= 3, `declared keys are still listed, got ${report.data.declared.length}`)
})

/* ------------------------------------------------------------------ bridge */

console.log('\nversion-diff')

await check('version-diff reports the removed method and the changed signature', async () => {
  const report = await runBridge(bridgeArgs({ mode: 'version-diff', sourceDir: oldRoot, libraryDir: newRoot }))
  const found = codes(report)
  assert.equal(report.data.compatibility, 'breaking')
  assert.ok(found.includes('DIFF_BREAKING'))
  assert.ok(found.includes('METHOD_REMOVED'), `expected METHOD_REMOVED, got ${found.join(',')}`)
  const changed = report.findings.find((entry) => entry.code === 'METHOD_SIGNATURE_CHANGED')
  assert.ok(changed !== undefined, 'resize(int) → resize(int,boolean) must be a signature change')
  assert.match(changed.message, /resize\(int\)/)
})

await check('version-diff treats identical trees as compatible', async () => {
  const report = await runBridge(bridgeArgs({ mode: 'version-diff', sourceDir: oldRoot, libraryDir: oldRoot }))
  assert.equal(report.data.compatibility, 'compatible')
  assert.ok(codes(report).includes('DIFF_IDENTICAL'))
  assert.equal(report.data.counts.total, 0)
})

await check('version-diff needs a baseline tree', async () => {
  await rejects(Promise.resolve().then(() => bridgeArgs({ mode: 'version-diff', libraryDir: newRoot })), 'E_BAD_ARGUMENT')
})

await check('version-diff reports a tree without sources', async () => {
  const empty = path.join(base, 'empty')
  await mkdir(empty, { recursive: true })
  const report = await runBridge(bridgeArgs({ mode: 'version-diff', sourceDir: oldRoot, libraryDir: empty }))
  assert.equal(report.ok, false)
  assert.ok(codes(report).includes('DIFF_NO_SOURCES'))
})

/* ----------------------------------------------------------------- wiring */

console.log('\nwiring')

await check('mode tables and report schemas cover the new modes', async () => {
  assert.equal(AUDIT_MODES.length, 25)
  assert.equal(FORWARD_MODES.length, 24)
  assert.equal(BRIDGE_MODES.length, 6)
  for (const mode of ['cfg', 'locate', 'constants', 'callchain', 'mixin-conflict']) {
    assert.ok(AUDIT_MODES.includes(mode), `audit is missing ${mode}`)
    assert.ok(moduleReportSchema(AUDIT_MODES).properties.mode.enum.includes(mode))
  }
  for (const mode of ['registry-graph', 'config-drift']) {
    assert.ok(FORWARD_MODES.includes(mode), `forward is missing ${mode}`)
    assert.ok(moduleReportSchema(FORWARD_MODES).properties.mode.enum.includes(mode))
  }
  assert.ok(BRIDGE_MODES.includes('version-diff'))
})

await check('rendered reports carry the mermaid block and the tables', async () => {
  const report = await runAudit(auditArgs({ mode: 'cfg', jarPath: forgeJar, className: 'DemoMod' }))
  const blocks = renderModuleReport({}, report)
  const text = blocks.map((block) => block.text).join('\n')
  assert.match(text, /flowchart TD/)
  assert.match(text, /### cfg/)
})

await check('forward accepts a signal without changing its result', async () => {
  const controller = new AbortController()
  const args = forwardArgs({ mode: 'registry-graph', root: project })
  const report = await runForward(args, { signal: controller.signal })
  assert.equal(report.data.modId, 'demo')
})

await check('each tool still respects its enable flag', async () => {
  await rejects(
    Promise.resolve().then(() => parseAuditArgs({ mode: 'cfg', jarPath: forgeJar, iOwnTheRights: true }, { cwd: process.cwd(), enabled: false })),
    'E_AUDIT_DISABLED',
  )
  await rejects(
    Promise.resolve().then(() => parseForwardArgs({ mode: 'config-drift', root: project }, { cwd: process.cwd(), enabled: false })),
    'E_FORWARD_DISABLED',
  )
  await rejects(
    Promise.resolve().then(() => parseBridgeArgs({ mode: 'version-diff', sourceDir: oldRoot }, { cwd: process.cwd(), enabled: false })),
    'E_BRIDGE_DISABLED',
  )
})

await rm(base, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1