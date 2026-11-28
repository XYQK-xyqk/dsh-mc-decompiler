/**
 * v0.11.0 — deep modes across the three extension tools plus the seventh tool.
 *
 * Every fixture used here is authored by this repository (test/build-fixtures.mjs and the
 * throwaway project trees written below), so the copyright rules are satisfied: no
 * third-party jar is opened and nothing is redistributed.
 */

import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseAuditArgs } from '../lib/audit/schema.js'
import { runAudit } from '../lib/audit/run.js'
import { AUDIT_MODES } from '../lib/audit/types.js'
import { parseForwardArgs } from '../lib/forward/schema.js'
import { runForward } from '../lib/forward/run.js'
import { FORWARD_MODES } from '../lib/forward/types.js'
import { parseBridgeArgs } from '../lib/bridge/schema.js'
import { runBridge } from '../lib/bridge/run.js'
import { BRIDGE_MODES } from '../lib/bridge/types.js'
import { parseWorkspaceArgs, WORKSPACE_TOOL_NAME } from '../lib/workspace/schema.js'
import { runWorkspace } from '../lib/workspace/run.js'
import { WORKSPACE_MODES } from '../lib/workspace/types.js'
import { normalizeConfig } from '../lib/config.js'
import { renderModuleReport } from '../lib/common/module.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixtures = path.join(here, 'fixtures')
const deepJar = path.join(fixtures, 'demo-deep.jar')
const forgeJar = path.join(fixtures, 'demo-forge.jar')
const mixinJar = path.join(fixtures, 'demo-mixins.jar')

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v11-'))

let passed = 0
let failed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write(`  ok   ${name}\n`)
  } catch (error) {
    failed += 1
    process.stdout.write(`  FAIL ${name}\n       ${error instanceof Error ? error.message : String(error)}\n`)
  }
}

const auditArgs = (raw) => parseAuditArgs({ mode: raw.mode, jarPath: raw.jarPath, iOwnTheRights: true, ...raw }, { cwd: base, enabled: true })
const forwardArgs = (raw) => parseForwardArgs({ ...raw }, { cwd: base, enabled: true })
const bridgeArgs = (raw) => parseBridgeArgs({ ...raw }, { cwd: base, enabled: true })
const workspaceArgs = (raw) => parseWorkspaceArgs({ ...raw }, { cwd: base, enabled: true })
/** The shared renderer returns rich text parts, not a single string. */
const renderText = (report) => renderModuleReport({}, report).map((part) => part.text).join('\n')

const codes = (report) => report.findings.map((finding) => finding.code)
const has = (report, code) => codes(report).includes(code)

async function writeTree(root, files) {
  for (const [relative, text] of Object.entries(files)) {
    const absolute = path.join(root, relative)
    await mkdir(path.dirname(absolute), { recursive: true })
    await writeFile(absolute, text, 'utf8')
  }
}

process.stdout.write('\n[1] audit — dataflow, interpret, pipeline, mixin-trace, arch-map, semantic-rules\n')

await check('dataflow traces a literal across methods and draws it', async () => {
  const report = await runAudit(auditArgs({ mode: 'dataflow', jarPath: deepJar, value: 'demo' }))
  assert(report.ok, `expected ok, got ${codes(report).join(',')}`)
  assert(report.data.chains >= 1, `expected at least one chain, got ${report.data.chains}`)
  assert(has(report, 'DATAFLOW_PATH'), 'DATAFLOW_PATH missing')
  assert(String(report.data.mermaid).includes('flowchart'), 'mermaid diagram missing')
  assert(report.data.seed === 'demo', `seed was ${report.data.seed}`)
  assert(report.data.edges >= 1, 'no edges recorded')
})

await check('dataflow without a seed is an argument error', async () => {
  let code
  try {
    await runAudit(auditArgs({ mode: 'dataflow', jarPath: deepJar }))
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_BAD_ARGUMENT', `expected E_BAD_ARGUMENT, got ${code}`)
})

await check('interpret actually runs a static decryptor and recovers the plaintext', async () => {
  const report = await runAudit(auditArgs({ mode: 'interpret', jarPath: deepJar }))
  assert(report.ok, 'expected ok')
  assert(report.data.candidates >= 1, `expected candidates, got ${report.data.candidates}`)
  assert(report.data.recovered >= 1, `expected a recovered literal, got ${report.data.recovered}`)
  assert(has(report, 'INTERPRET_DECRYPTED'), 'INTERPRET_DECRYPTED missing')
  const decrypted = report.data.decrypted[0]
  assert(decrypted.ciphertext === 'demo' && decrypted.plaintext === 'efnp', `unexpected pair ${JSON.stringify(decrypted)}`)
})

await check('obfuscation-pipeline scores layers and hard points', async () => {
  const report = await runAudit(auditArgs({ mode: 'obfuscation-pipeline', jarPath: deepJar }))
  assert(report.ok, 'expected ok')
  assert(Array.isArray(report.data.layerIds), 'layerIds must be an array')
  assert(typeof report.data.difficulty === 'number' && report.data.difficulty >= 0 && report.data.difficulty <= 100, `difficulty was ${report.data.difficulty}`)
  assert(['light', 'moderate', 'heavy', 'hardened'].includes(report.data.band), `band was ${report.data.band}`)
  assert(codes(report).some((code) => code.startsWith('PIPELINE_')), `no PIPELINE_* code in ${codes(report).join(',')}`)
})

await check('mixin-trace walks vanilla → injection → logic → external', async () => {
  const report = await runAudit(auditArgs({ mode: 'mixin-trace', jarPath: mixinJar, depth: 3 }))
  assert(report.ok, `expected ok, got ${codes(report).join(',')}`)
  assert(report.data.traces >= 1, `expected traces, got ${report.data.traces}`)
  assert(has(report, 'TRACE_CHAIN'), 'TRACE_CHAIN missing')
  assert(String(report.data.mermaid).includes('flowchart'), 'mermaid diagram missing')
  const chain = report.data.chains[0]
  assert(typeof chain.target === 'string', 'chain.target missing')
  assert(Array.isArray(report.data.chains[0].logic) || Array.isArray(chain.external), 'chain has neither logic nor external nodes')
})

await check('arch-map groups packages and names entry points', async () => {
  const report = await runAudit(auditArgs({ mode: 'arch-map', jarPath: forgeJar }))
  assert(report.ok, `expected ok, got ${codes(report).join(',')}`)
  assert(report.data.groups >= 1, 'no groups')
  assert(String(report.data.mermaid).includes('flowchart'), 'mermaid diagram missing')
  assert(typeof report.data.rootPrefix === 'string', 'rootPrefix missing')
})

await check('semantic-rules finds a tainted exec on its own', async () => {
  const report = await runAudit(auditArgs({ mode: 'semantic-rules', jarPath: deepJar }))
  assert(has(report, 'SEM_EXEC_TAINTED'), `expected SEM_EXEC_TAINTED, got ${codes(report).join(',')}`)
  assert(report.data.matches >= 1, 'no matches recorded')
  assert(report.data.source.includes('built-in'), `source was ${report.data.source}`)
})

await check('semantic-rules accepts a custom ruleset', async () => {
  const rulesPath = path.join(base, 'semantic-rules.json')
  await writeFile(rulesPath, JSON.stringify({ version: 1, rules: [{ id: 'HOUSE_NO_PRINTLN', severity: 'warning', message: 'house style: no println', any: ['PrintStream.println'] }] }), 'utf8')
  const report = await runAudit(auditArgs({ mode: 'semantic-rules', jarPath: deepJar, rulesPath }))
  assert(report.ok, 'expected ok')
  assert(report.data.rules === 1, `expected 1 rule, got ${report.data.rules}`)
  assert(has(report, 'HOUSE_NO_PRINTLN'), `custom rule did not fire: ${codes(report).join(',')}`)
})

await check('semantic-rules exports its library', async () => {
  const outputDir = path.join(base, 'semantic-export')
  await mkdir(outputDir, { recursive: true })
  await runAudit(auditArgs({ mode: 'semantic-rules', jarPath: deepJar, exportRules: true, outputDir }))
  const written = path.join(outputDir, 'mc-mod-semantic-rules.json')
  assert(existsSync(written), 'rule library was not written')
  const parsed = JSON.parse(await readFile(written, 'utf8'))
  assert(parsed.version === 1 && Array.isArray(parsed.rules) && parsed.rules.length >= 10, 'exported library looks wrong')
})

await check('cfg draws a method as basic blocks', async () => {
  const report = await runAudit(auditArgs({ mode: 'cfg', jarPath: deepJar, className: 'Secrets', method: 'decode' }))
  assert(report.ok, `expected ok, got ${codes(report).join(',')}`)
  assert(has(report, 'CFG_METHOD'), 'CFG_METHOD missing')
  assert(String(report.data.mermaid).includes('flowchart TD'), 'mermaid flowchart missing')
  assert(report.data.methods[0].blocks >= 3, `only ${report.data.methods[0].blocks} block(s)`)
})

await check('constants traces a literal to its use', async () => {
  const report = await runAudit(auditArgs({ mode: 'constants', jarPath: deepJar, value: 'demo' }))
  assert(report.ok, 'expected ok')
  assert(has(report, 'CONSTANT_HIT'), `expected CONSTANT_HIT, got ${codes(report).join(',')}`)
  assert(report.data.hits.length >= 1, 'no hits')
})

await check('callchain reports the jar boundary', async () => {
  const report = await runAudit(auditArgs({ mode: 'callchain', jarPath: deepJar, fromClass: 'Secrets', depth: 3 }))
  assert(report.ok, 'expected ok')
  assert(report.data.edges >= 1, 'no edges')
  assert(Array.isArray(report.data.boundary) && report.data.boundary.length >= 1, 'no boundary crossings')
})

await check('locate maps a stack trace back to a class', async () => {
  const report = await runAudit(auditArgs({ mode: 'locate', jarPath: deepJar, sample: 'java.lang.NullPointerException\n\tat com.example.demo.deep.Secrets.decode(Secrets.java:8)' }))
  assert(report.ok, 'expected ok')
  assert(has(report, 'LOCATE_CANDIDATE'), `expected LOCATE_CANDIDATE, got ${codes(report).join(',')}`)
  assert(report.data.candidates[0].className === 'com.example.demo.deep.Secrets', `top candidate was ${report.data.candidates[0].className}`)
})

await check('deep modes still refuse a missing ownership confirmation', async () => {
  let code
  try {
    parseAuditArgs({ mode: 'semantic-rules', jarPath: deepJar }, { cwd: base, enabled: true })
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_OWNERSHIP_NOT_CONFIRMED', `expected E_OWNERSHIP_NOT_CONFIRMED, got ${code}`)
})

process.stdout.write('\n[2] forward — platform wrapper, semantic migrate, branch tests, perf, packing\n')

const project = path.join(base, 'project')
await writeTree(project, {
  'gradle.properties': 'mod_id=demo\nmod_group_id=com.example.demo\nmod_version=1.0.0\nminecraft_version=1.21.1\n',
  'build.gradle': "plugins { id 'net.neoforged.moddev' version '2.0.78' }\n",
  'src/main/java/com/example/demo/DemoMod.java': 'package com.example.demo;\n\npublic class DemoMod {\n   public int bucket(int value) {\n      if (value < 0) {\n         return -1;\n      }\n      if (value == 0) {\n         return 0;\n      }\n      if (value > 100) {\n         return 100;\n      }\n      return value;\n   }\n}\n',
  'src/main/java/com/example/demo/ClientTickHandler.java': 'package com.example.demo;\n\nimport java.io.IOException;\nimport java.nio.file.Files;\nimport java.nio.file.Path;\n\npublic class ClientTickHandler {\n   public void tick() {\n      try {\n         Thread.sleep(10);\n      } catch (InterruptedException error) {\n         Thread.currentThread().interrupt();\n      }\n      try {\n         byte[] marker = Files.readAllBytes(Path.of("/tmp/demo.marker"));\n         System.out.println("tick " + marker.length);\n      } catch (IOException error) {\n         // ignore\n      }\n   }\n}\n',
  'src/main/java/com/example/demo/Legacy.java': 'package com.example.demo;\n\nimport net.minecraft.resources.ResourceLocation;\n\npublic class Legacy {\n   public ResourceLocation id() {\n      return new ResourceLocation("demo", "ingot");\n   }\n}\n',
})

await check('platform-wrapper writes the seam and both service files', async () => {
  const report = await runForward(forwardArgs({ mode: 'platform-wrapper', root: project, loaders: ['forge', 'neoforge'], target: 'neoforge 1.21.1', dryRun: false }))
  assert(has(report, 'PLATFORM_WRAPPER_GENERATED'), `expected PLATFORM_WRAPPER_GENERATED, got ${codes(report).join(',')}`)
  const platform = path.join(project, 'common/src/main/java/com/example/demo/platform/IPlatform.java')
  assert(existsSync(platform), 'IPlatform.java was not written')
  const text = await readFile(platform, 'utf8')
  assert(text.includes('interface IPlatform'), 'IPlatform.java looks wrong')
  const services = path.join(project, 'forge/src/main/resources/META-INF/services/com.example.demo.platform.IPlatform')
  assert(existsSync(services), 'forge service file missing')
  const impl = await readFile(path.join(project, 'neoforge/src/main/java/com/example/demo/platform/NeoForgePlatform.java'), 'utf8')
  assert(impl.includes('net.neoforged.fml.ModList'), 'neoforge implementation does not use the neo API')
})

await check('semantic-migrate reports the API change a rename cannot see', async () => {
  const report = await runForward(forwardArgs({ mode: 'semantic-migrate', root: project, target: 'neoforge 1.21.1', loader: 'neoforge' }))
  assert(report.ok, `expected ok, got ${codes(report).join(',')}`)
  assert(Array.isArray(report.data.patches), 'patches must be an array')
  assert(report.data.patches.length >= 1, 'no patch found for `new ResourceLocation(...)`')
  assert(report.data.patches.some((patch) => patch.rule === 'SEM_RESOURCELOCATION_CTOR' || patch.code === 'SEM_RESOURCELOCATION_CTOR' || String(patch.rule ?? '').includes('RESOURCELOCATION')), `unexpected patch rules: ${JSON.stringify(report.data.patches.map((patch) => patch.rule ?? patch.code))}`)
})

await check('semantic-migrate exports a migration plan', async () => {
  const exportPath = path.join(base, 'migration-plan.md')
  const report = await runForward(forwardArgs({ mode: 'semantic-migrate', root: project, target: 'neoforge 1.21.1', loader: 'neoforge', exportPath }))
  assert(report.ok, 'expected ok')
  assert(existsSync(exportPath), 'plan was not exported')
  const text = await readFile(exportPath, 'utf8')
  assert(text.includes('Order of work'), 'plan is missing the work order section')
})

await check('branch-tests generates a parameterised JUnit test', async () => {
  const report = await runForward(forwardArgs({ mode: 'branch-tests', root: project, className: 'DemoMod', dryRun: false }))
  assert(has(report, 'BRANCH_TESTS_GENERATED'), `expected BRANCH_TESTS_GENERATED, got ${codes(report).join(',')}`)
  const testFile = path.join(project, 'src/test/java/com/example/demo/DemoModBranchTest.java')
  assert(existsSync(testFile), 'test file was not written')
  const text = await readFile(testFile, 'utf8')
  assert(text.includes('@ParameterizedTest') && text.includes('@MethodSource'), 'test is not parameterised')
  assert(/Arguments\.of\(/.test(text), 'no argument rows')
})

await check('perf-scan flags main-thread IO and blocking sleep', async () => {
  const report = await runForward(forwardArgs({ mode: 'perf-scan', root: project }))
  // A blocking sleep is an error-level finding, so ok is false by design here.
  assert(report.errors >= 1, 'expected at least one error-level risk')
  assert(has(report, 'PERF_BLOCKING_SLEEP'), `expected PERF_BLOCKING_SLEEP, got ${codes(report).join(',')}`)
  assert(has(report, 'PERF_MAIN_THREAD_IO'), `expected PERF_MAIN_THREAD_IO, got ${codes(report).join(',')}`)
  assert(typeof report.data.score === 'number' && report.data.score <= 100, `score was ${report.data.score}`)
  assert(/^[A-F]$/.test(report.data.grade), `grade was ${report.data.grade}`)
})

await check('pack-optimize reports a blockstate pointing at a missing model', async () => {
  await writeTree(project, {
    'src/main/resources/assets/demo/blockstates/ore.json': '{"variants":{"":{"model":"demo:block/ore_missing"}}}\n',
    'src/main/resources/assets/demo/lang/en_us.json': '{"block.demo.ore":"Ore"}\n',
  })
  const report = await runForward(forwardArgs({ mode: 'pack-optimize', root: project }))
  // A blockstate pointing nowhere is an error-level finding, so ok is false.
  assert(report.errors >= 1, 'expected at least one error-level packing issue')
  assert(has(report, 'PACK_MODEL_MISSING'), `expected PACK_MODEL_MISSING, got ${codes(report).join(',')}`)
})

await check('pack-optimize is quiet on a project with no resources', async () => {
  const empty = path.join(base, 'empty-pack')
  await mkdir(path.join(empty, 'src/main/java'), { recursive: true })
  const report = await runForward(forwardArgs({ mode: 'pack-optimize', root: empty }))
  assert(has(report, 'PACK_NO_RESOURCES'), `expected PACK_NO_RESOURCES, got ${codes(report).join(',')}`)
})

process.stdout.write('\n[3] bridge — extract-logic, semantic-diff\n')

const library = path.join(base, 'library')
await writeTree(library, {
  'logic/MathUtil.java': 'package logic;\n\npublic final class MathUtil {\n   public static int clamp(int value, int low, int high) {\n      if (value < low) {\n         return low;\n      }\n      if (value > high) {\n         return high;\n      }\n      return value;\n   }\n}\n',
  'client/Screen.java': 'package com.example.demo.client;\n\nimport net.minecraft.client.Minecraft;\n\npublic class Screen {\n   public void open() {\n      Minecraft.getInstance().execute(() -> { });\n   }\n}\n',
})

await check('extract-logic copies only platform-free classes, with a banner', async () => {
  const outputDir = path.join(base, 'extracted')
  const report = await runBridge(bridgeArgs({ mode: 'extract-logic', sourceDir: library, outputDir, iOwnTheRights: true }))
  assert(has(report, 'EXTRACT_CORE_CLASS'), `expected EXTRACT_CORE_CLASS, got ${codes(report).join(',')}`)
  const copied = path.join(outputDir, 'logic/MathUtil.java')
  assert(existsSync(copied), 'MathUtil.java was not copied')
  const text = await readFile(copied, 'utf8')
  assert(text.includes('package logic;'), 'package was not rewritten')
  assert(/derived work|licence/i.test(text), 'copyright banner missing')
  assert(!existsSync(path.join(outputDir, 'logic/Screen.java')), 'a platform class was copied')
  assert(!existsSync(path.join(outputDir, 'client/Screen.java')), 'a glue class was copied')
})

await check('extract-logic refuses without the ownership confirmation', async () => {
  const report = await runBridge(bridgeArgs({ mode: 'extract-logic', sourceDir: library, outputDir: path.join(base, 'not-allowed') }))
  assert(has(report, 'EXTRACT_OWNERSHIP_REQUIRED'), `expected EXTRACT_OWNERSHIP_REQUIRED, got ${codes(report).join(',')}`)
  assert(!existsSync(path.join(base, 'not-allowed/logic/MathUtil.java')), 'it wrote files anyway')
})

const oldTree = path.join(base, 'old-tree')
const newTree = path.join(base, 'new-tree')
await writeTree(oldTree, {
  'demo/Foo.java': 'package demo;\n\npublic class Foo {\n   public int sample(int value) {\n      int total = value * 2;\n      return total + 1;\n   }\n}\n',
  'demo/Bar.java': 'package demo;\n\npublic class Bar {\n   public boolean check(int value) {\n      if (value > 0) {\n         return true;\n      }\n      return false;\n   }\n}\n',
})
await writeTree(newTree, {
  'demo/Foo.java': 'package demo;\n\npublic class Foo {\n   public int sample(int value)\n   {\n      int total = value * 2;\n\n      return total + 1;\n   }\n}\n',
  'demo/Bar.java': 'package demo;\n\npublic class Bar {\n   public boolean check(int value) {\n      if (value >= 0) {\n         return true;\n      }\n      return false;\n   }\n}\n',
})

await check('semantic-diff separates reformatting from a logic edit', async () => {
  const report = await runBridge(bridgeArgs({ mode: 'semantic-diff', sourceDir: oldTree, libraryDir: newTree }))
  assert(report.ok, `expected ok, got ${codes(report).join(',')}`)
  assert(typeof report.data.counts === 'object', 'counts missing')
  assert(report.data.counts.identical + report.data.counts.rewrite >= 1, `reformatting was not recognised: ${JSON.stringify(report.data.counts)}`)
  assert(report.data.counts.changed + report.data.counts.modified >= 1, `the flipped comparison was not noticed: ${JSON.stringify(report.data.counts)}`)
  assert(['compatible', 'review', 'breaking'].includes(report.data.compatibility), `compatibility was ${report.data.compatibility}`)
})

process.stdout.write('\n[4] workspace — the seventh tool\n')

const storeHome = path.join(base, 'store')
process.env.MC_WORKSPACE_HOME = storeHome

const workspaceProject = path.join(base, 'ws-project')
await writeTree(workspaceProject, {
  'gradle.properties': 'mod_id=wstest\nmod_version=0.1.0\nminecraft_version=1.21.1\n',
  'build.gradle': "plugins { id 'net.neoforged.moddev' version '2.0.78' }\n",
  'src/main/java/com/example/ws/WsMod.java': 'package com.example.ws;\n\npublic class WsMod {\n   public String name() {\n      return "ws";\n   }\n}\n',
})

await check('workspace create fills in loader, mcVersion and modId', async () => {
  const report = await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'create', name: 'wstest', root: workspaceProject }))
  assert(has(report, 'WORKSPACE_CREATED'), `expected WORKSPACE_CREATED, got ${codes(report).join(',')}`)
  const saved = report.data.workspace
  assert(saved.mcVersion === '1.21.1', `mcVersion was ${saved.mcVersion}`)
  assert(saved.modId === 'wstest', `modId was ${saved.modId}`)
  assert(saved.loader === 'neoforge', `loader was ${saved.loader}`)
  assert(existsSync(path.join(storeHome, 'index.json')), 'index.json was not written')
})

await check('workspace create rejects a root that does not exist', async () => {
  const report = await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'create', name: 'ghost', root: path.join(base, 'nope') }))
  assert(has(report, 'WORKSPACE_ROOT_MISSING'), `expected WORKSPACE_ROOT_MISSING, got ${codes(report).join(',')}`)
  assert(!report.ok, 'a missing root should not be ok')
})

await check('context hands back the arguments the next call needs', async () => {
  const report = await runWorkspace(workspaceArgs({ mode: 'context' }))
  assert(has(report, 'CONTEXT_READY'), `expected CONTEXT_READY, got ${codes(report).join(',')}`)
  assert(report.data.root === workspaceProject, `root was ${report.data.root}`)
  assert(report.data.loader === 'neoforge', `loader was ${report.data.loader}`)
  assert(report.data.arguments.forward.target === 'neoforge 1.21.1', `target was ${report.data.arguments.forward.target}`)
  assert(report.data.readyCalls.length >= 1 && report.data.readyCalls[0].includes('packcheck'), 'readyCalls missing')
})

await check('remember overrides what detection said', async () => {
  const report = await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'remember', label: 'mcVersion', note: '1.20.1' }))
  assert(has(report, 'WORKSPACE_REMEMBERED'), `expected WORKSPACE_REMEMBERED, got ${codes(report).join(',')}`)
  const context = await runWorkspace(workspaceArgs({ mode: 'context' }))
  assert(context.data.mcVersion === '1.20.1', `remembered version was ignored: ${context.data.mcVersion}`)
  assert(has(context, 'CONTEXT_STALE'), `expected CONTEXT_STALE, got ${codes(context).join(',')}`)
  await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'forget', label: 'mcVersion' }))
})

await check('drafts are stored beside the workspace, not in it', async () => {
  const report = await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'add-draft', label: 'plan', note: '# plan\n\n- one step\n' }))
  assert(has(report, 'WORKSPACE_DRAFT_ADDED'), `expected WORKSPACE_DRAFT_ADDED, got ${codes(report).join(',')}`)
  const drafts = await readdir(path.join(storeHome, 'wstest', 'drafts'))
  assert(drafts.includes('plan.md'), `drafts were ${drafts.join(',')}`)
  const text = await readFile(path.join(storeHome, 'wstest', 'drafts', 'plan.md'), 'utf8')
  assert(text.includes('one step'), 'draft content was not copied')
})

await check('explain turns a mixin failure into a reasoning chain', async () => {
  const report = await runWorkspace(workspaceArgs({ mode: 'explain', error: 'org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Injection error\n\tat com.example.ws.mixin.PlayerMixin.tick(PlayerMixin.java:12)' }))
  assert(has(report, 'EXPLAIN_MIXIN_APPLY'), `expected EXPLAIN_MIXIN_APPLY, got ${codes(report).join(',')}`)
  assert(report.data.chain.length >= 2, 'the chain is too short to be a chain')
  assert(report.data.chain.every((step) => typeof step.hypothesis === 'string' && typeof step.check === 'string'), 'a step is missing hypothesis or check')
  assert(report.data.frame === 'com.example.ws.mixin.PlayerMixin.tick', `frame was ${report.data.frame}`)
})

await check('explain names the symbol and finds it in the project', async () => {
  const report = await runWorkspace(workspaceArgs({ mode: 'explain', root: workspaceProject, error: 'java.lang.NoSuchMethodError: com.example.ws.WsMod.renamed()V\n\tat com.example.ws.WsMod.name(WsMod.java:5)' }))
  assert(has(report, 'EXPLAIN_MISSING_SYMBOL'), `expected EXPLAIN_MISSING_SYMBOL, got ${codes(report).join(',')}`)
  const symbol = report.data.matches[0].symbol
  assert(symbol === 'com.example.ws.WsMod.renamed', `symbol was ${symbol}`)
})

await check('explain reads a log file and falls back to triage when it knows nothing', async () => {
  const logPath = path.join(base, 'crash.log')
  await writeFile(logPath, 'something odd happened\n', 'utf8')
  const report = await runWorkspace(workspaceArgs({ mode: 'explain', path: logPath }))
  assert(has(report, 'EXPLAIN_UNKNOWN'), `expected EXPLAIN_UNKNOWN, got ${codes(report).join(',')}`)
  assert(report.data.chain.length >= 2, 'triage chain missing')
  assert(report.data.sampleBytes > 0, 'nothing was read from the log')
})

await check('a second workspace does not inherit the first one\'s facts', async () => {
  await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'remember', label: 'note', note: 'first' }))
  await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'create', name: 'second', root: workspaceProject, loader: 'forge', mcVersion: '1.20.1' }))
  const second = await runWorkspace(workspaceArgs({ mode: 'context', name: 'second' }))
  assert(second.data.mcVersion === '1.20.1', `second workspace borrowed a fact: ${second.data.mcVersion}`)
  assert(second.data.facts.note === undefined, 'facts leaked between workspaces')
  const list = await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'list' }))
  assert(list.data.workspaces.length === 2, `expected 2 workspaces, got ${list.data.workspaces.length}`)
})

await check('switch and delete change the store, dry run does not', async () => {
  const dry = await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'create', name: 'third', root: workspaceProject, dryRun: true }))
  assert(has(dry, 'WORKSPACE_CREATED'), 'dry run should still report the plan')
  let listed = await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'list' }))
  assert(listed.data.workspaces.length === 2, 'dry run wrote to the store')

  const switched = await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'switch', name: 'wstest' }))
  assert(has(switched, 'WORKSPACE_SWITCHED'), `expected WORKSPACE_SWITCHED, got ${codes(switched).join(',')}`)

  const deleted = await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'delete', name: 'second' }))
  assert(has(deleted, 'WORKSPACE_DELETED'), `expected WORKSPACE_DELETED, got ${codes(deleted).join(',')}`)
  listed = await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'list' }))
  assert(listed.data.workspaces.length === 1, `expected 1 workspace, got ${listed.data.workspaces.length}`)
  assert(!existsSync(path.join(storeHome, 'second')), 'the deleted workspace directory survived')
})

await check('context with no workspace says so instead of guessing', async () => {
  const emptyHome = path.join(base, 'empty-store')
  process.env.MC_WORKSPACE_HOME = emptyHome
  const report = await runWorkspace(workspaceArgs({ mode: 'context' }))
  assert(has(report, 'CONTEXT_EMPTY'), `expected CONTEXT_EMPTY, got ${codes(report).join(',')}`)
  assert(report.ok, 'an empty store is not an error')
  process.env.MC_WORKSPACE_HOME = storeHome
})

await check('the workspace tool can be switched off', async () => {
  let code
  try {
    parseWorkspaceArgs({ mode: 'context' }, { cwd: base, enabled: false })
  } catch (error) {
    code = error.code
  }
  assert(code === 'E_WORKSPACE_DISABLED', `expected E_WORKSPACE_DISABLED, got ${code}`)
})

process.stdout.write('\n[5] wiring — mode counts, config, rendering\n')

await check('the seven tools expose the documented mode counts', async () => {
  assert(AUDIT_MODES.length === 26, `audit modes = ${AUDIT_MODES.length}`)
  assert(FORWARD_MODES.length === 24, `forward modes = ${FORWARD_MODES.length}`)
  assert(BRIDGE_MODES.length === 6, `bridge modes = ${BRIDGE_MODES.length}`)
  assert(WORKSPACE_MODES.length === 6, `workspace modes = ${WORKSPACE_MODES.length}`)
  assert(WORKSPACE_TOOL_NAME === 'mc_mod_workspace', `tool name was ${WORKSPACE_TOOL_NAME}`)
})

await check('the new modes are all reachable by name', async () => {
  for (const mode of ['dataflow', 'obfuscation-pipeline', 'mixin-trace', 'interpret', 'arch-map', 'semantic-rules']) {
    assert(AUDIT_MODES.includes(mode), `audit mode ${mode} missing`)
  }
  for (const mode of ['platform-wrapper', 'semantic-migrate', 'branch-tests', 'perf-scan', 'pack-optimize']) {
    assert(FORWARD_MODES.includes(mode), `forward mode ${mode} missing`)
  }
  for (const mode of ['extract-logic', 'semantic-diff']) {
    assert(BRIDGE_MODES.includes(mode), `bridge mode ${mode} missing`)
  }
})

await check('enableWorkspace defaults to true and can be disabled', async () => {
  assert(normalizeConfig({}).enableWorkspace === true, 'default was not true')
  assert(normalizeConfig({ enableWorkspace: false }).enableWorkspace === false, 'false was not honoured')
})

await check('the workspace report renders through the shared renderer', async () => {
  const report = await runWorkspace(workspaceArgs({ mode: 'workspace', action: 'list' }))
  const rendered = renderText(report)
  assert(rendered.includes('### workspace'), 'mode header missing')
  assert(rendered.includes('Findings:'), 'findings line missing')
})

await check('every new mode renders without throwing', async () => {
  const reports = [
    await runAudit(auditArgs({ mode: 'arch-map', jarPath: forgeJar })),
    await runAudit(auditArgs({ mode: 'obfuscation-pipeline', jarPath: deepJar })),
    await runWorkspace(workspaceArgs({ mode: 'context' })),
  ]
  for (const report of reports) {
    const rendered = renderText(report)
    assert(typeof rendered === 'string' && rendered.length > 20, `render failed for ${report.mode}`)
    assert(rendered.includes(`### ${report.mode}`), `header missing for ${report.mode}`)
  }
})

await rm(base, { recursive: true, force: true })
process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1