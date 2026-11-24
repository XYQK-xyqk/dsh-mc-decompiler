#!/usr/bin/env node
/**
 * Headless smoke test for the dsh-mc-decompiler plugin.
 *
 * Runs the compiled tool entry point against the self-authored fixture jars in
 * test/fixtures (build them first with `npm run fixtures`). Uses the real tool
 * code path — argument parsing, copyright gate, env probe, Vineflower run —
 * so a green run means the plugin actually works, not just that it imports.
 */

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { makeTool, TOOL_NAME } from '../lib/index.js'
import { normalizeConfig } from '../lib/config.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const fabricJar = path.join(here, 'fixtures', 'demo-fabric.jar')
const forgeJar = path.join(here, 'fixtures', 'demo-forge.jar')

const config = normalizeConfig({})
const tool = makeTool(config, pluginRoot)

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

async function expectError(name, args, code) {
  try {
    await tool.execute(args, { cwd: pluginRoot })
    check(name, false, 'expected the call to throw')
  } catch (error) {
    check(name, error?.code === code, `got code ${String(error?.code)}: ${error?.message}`)
  }
}

async function collectJavaFiles(dir) {
  const out = []
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.name.endsWith('.java')) out.push(full)
    }
  }
  await walk(dir)
  return out
}

async function main() {
  process.stdout.write(`tool: ${TOOL_NAME}\nplugin root: ${pluginRoot}\n\n`)

  process.stdout.write('[1] argument and copyright guards\n')
  check('tool name is registered as decompile_mc_mod_jar', tool.name === 'decompile_mc_mod_jar', tool.name)
  check('parameters require iOwnTheRights (jarPath is mode-dependent)', JSON.stringify(tool.parameters.required) === '["iOwnTheRights"]')
  await expectError('missing iOwnTheRights is rejected', { jarPath: fabricJar }, 'E_OWNERSHIP_NOT_CONFIRMED')
  await expectError('iOwnTheRights: false is rejected', { jarPath: fabricJar, iOwnTheRights: false }, 'E_OWNERSHIP_NOT_CONFIRMED')
  await expectError('missing jar is reported', { jarPath: path.join(here, 'nope.jar'), iOwnTheRights: true, mode: 'inspect' }, 'E_JAR_NOT_FOUND')
  await expectError('bad mode is reported', { jarPath: fabricJar, iOwnTheRights: true, mode: 'explode' }, 'E_BAD_ARGUMENT')

  process.stdout.write('\n[2] inspect a Fabric jar\n')
  const fabric = await tool.execute(
    { jarPath: fabricJar, iOwnTheRights: true, mode: 'inspect' },
    { cwd: pluginRoot },
  )
  check('ok', fabric.ok === true)
  check('loader is fabric', fabric.loader.type === 'fabric', fabric.loader.type)
  check('loader evidence is non-empty', fabric.loader.evidence.length > 0)
  check('mod id parsed', fabric.metadata?.modId === 'demo_decompiler_fixture', fabric.metadata?.modId)
  check('entrypoint parsed', JSON.stringify(fabric.metadata?.entrypoints?.main) === '["com.example.demo.DemoMod"]')
  check('minecraft dependency recorded', fabric.metadata?.dependencies?.minecraft === '>=1.20')
  check('one mixin config', fabric.mixins.configurations.length === 1, String(fabric.mixins.configurations.length))
  check('mixin class resolved', fabric.mixins.configurations[0]?.classes?.[0]?.binaryName === 'com.example.demo.mixin.ServerPlayerMixin')
  check('mixin side recorded as common', fabric.mixins.configurations[0]?.classes?.[0]?.side === 'common', fabric.mixins.configurations[0]?.classes?.[0]?.side)
  check('refmap target resolved', fabric.mixins.targets[0]?.targetClass === 'net.minecraft.server.level.ServerPlayer', fabric.mixins.targets[0]?.targetClass)
  check('java detected', fabric.environment.java !== undefined)
  check('vineflower detected', fabric.environment.vineflower !== undefined)
  check('java major >= 17', (fabric.environment.java?.major ?? 0) >= 17, String(fabric.environment.java?.major))
  check('inspect writes nothing', fabric.output === undefined)

  process.stdout.write('\n[3] inspect a Forge jar\n')
  const forge = await tool.execute({ jarPath: forgeJar, iOwnTheRights: true, mode: 'inspect' }, { cwd: pluginRoot })
  check('loader is forge', forge.loader.type === 'forge', forge.loader.type)
  check('mods.toml mod id parsed', forge.metadata?.modId === 'demo_forge_fixture', forge.metadata?.modId)
  check('loaderVersion parsed', forge.metadata?.loaderVersion === '[47,)', forge.metadata?.loaderVersion)
  check('toml [[mixins]] config honoured', JSON.stringify(forge.metadata?.declaredMixinConfigs) === '["demo.forge.mixins.json"]')
  check('mixin config found in jar', forge.mixins.configurations.some((c) => c.file === 'demo.forge.mixins.json'))
  check('forge dependency range parsed', forge.metadata?.dependencies?.minecraft === '[1.20,1.21)')

  process.stdout.write('\n[4] decompile the Fabric jar to a directory\n')
  const workspace = await mkdtemp(path.join(tmpdir(), 'mc-decompiler-smoke-'))
  const outputDir = path.join(workspace, 'src')
  try {
    const result = await tool.execute(
      { jarPath: fabricJar, iOwnTheRights: true, mode: 'decompile', outputDir, threads: 2 },
      { cwd: pluginRoot },
    )
    check('ok', result.ok === true)
    check('output reported', result.output !== undefined)
    check('files written', (result.output?.filesWritten ?? 0) >= 2, String(result.output?.filesWritten))
    const javaFiles = await collectJavaFiles(outputDir)
    check('java sources emitted', javaFiles.length >= 2, String(javaFiles.length))
    const demo = javaFiles.find((file) => file.endsWith('DemoMod.java'))
    check('DemoMod.java exists', demo !== undefined)
    if (demo !== undefined) {
      const source = await readFile(demo, 'utf8')
      check('source contains the class', source.includes('class DemoMod'))
      check('source keeps the switch expression', source.includes('switch'))
      check('source keeps the string literal', source.includes('demo_decompiler_fixture'))
    }
    const mixin = javaFiles.find((file) => file.endsWith('ServerPlayerMixin.java'))
    check('ServerPlayerMixin.java exists', mixin !== undefined)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }

  process.stdout.write('\n[5] failure modes\n')
  await expectError(
    'missing vineflower is reported',
    { jarPath: fabricJar, iOwnTheRights: true, mode: 'decompile', outputDir: path.join(tmpdir(), 'mc-nope'), vineflowerPath: path.join(here, 'missing-vineflower.jar') },
    'E_VINEFLOWER_MISSING',
  )
  await expectError(
    'non-empty output dir without overwrite is refused',
    { jarPath: fabricJar, iOwnTheRights: true, mode: 'decompile', outputDir: pluginRoot },
    'E_OUTPUT_EXISTS',
  )

  process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exitCode = 1
}

main().catch((error) => {
  process.stderr.write(`smoke test crashed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exitCode = 1
})
