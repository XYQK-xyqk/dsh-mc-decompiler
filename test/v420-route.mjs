/**
 * v4.2.0 — action="route" intent scoring and prerequisite checks.
 *
 * Covers reverse/decompile recommendations, short migration goals versus
 * explicit semantic migration, and target precondition accuracy.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot =
  process.env.DSH_MC_LIB === undefined ? path.join(here, '..', 'lib') : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const { routeIntent } = await load('registry/intent.js')
const fixtureJar = path.join(here, 'fixtures', 'demo-fabric.jar')
const projectDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-v420-route-'))

let passed = 0
let failed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write('  ok   ' + name + '\n')
  } catch (error) {
    failed += 1
    process.stdout.write('  FAIL ' + name + ' — ' + (error && error.message ? error.message : String(error)) + '\n')
  }
}

const refs = (result) => result.candidates.map((candidate) => candidate.ref)
const candidate = (result, ref) => result.candidates.find((entry) => entry.ref === ref)

function assertReverseRecommendation(result, target) {
  assert(result.targetKind === 'jar', `expected jar target, got ${result.targetKind}`)
  assert(result.recommended !== null, 'a candidate is recommended')
  assert(result.recommended.ref === 'mc_mod_workspace/pipeline', `recommended ${result.recommended.ref}`)
  assert(result.recommended.suggestedArgs.preset === 'reverse-inspect', `preset ${String(result.recommended.suggestedArgs.preset)}`)
  assert(result.recommended.suggestedArgs.target === target, 'target passed through')
  assert(result.recommended.score >= 0.8, `reverse score ${result.recommended.score}`)
  assert(result.recommended.suggestedArgs.iOwnTheRights === undefined, 'router never fabricates consent')
  assert(result.missingPreconditions.some((entry) => entry.includes('iOwnTheRights')), 'ownership remains a precondition')
}

function assertMigrationCheckRecommendation(result, target) {
  assert(result.targetKind === 'workspace', `expected workspace target, got ${result.targetKind}`)
  assert(result.recommended !== null, 'a candidate is recommended')
  assert(result.recommended.ref === 'mc_mod_workspace/pipeline', `recommended ${result.recommended.ref}`)
  assert(result.recommended.suggestedArgs.preset === 'migration-check', `preset ${String(result.recommended.suggestedArgs.preset)}`)
  assert(result.recommended.suggestedArgs.target === target, 'target passed through')
  assert(result.missingPreconditions.length === 0, `unexpected missing preconditions: ${result.missingPreconditions.join('; ')}`)
  assert(!result.missingPreconditions.some((entry) => /target/i.test(entry)), 'supplied project directory satisfies the target precondition')
  const semantic = candidate(result, 'mc_mod_forward/semantic-migrate')
  if (semantic !== undefined) {
    assert(result.recommended.score > semantic.score, `pipeline ${result.recommended.score} beats semantic ${semantic.score}`)
  }
}

try {
  process.stdout.write('\n[1] reverse / decompile intent\n')

  await check('Chinese deobfuscation goal recommends reverse-inspect first', async () => {
    const result = routeIntent({ text: '帮我把这个混淆 jar 反混淆，看看字符串和逆向结果', target: fixtureJar, cwd: process.cwd() })
    assertReverseRecommendation(result, fixtureJar)
    assert(result.candidates[0].reasons.some((line) => line.includes('reverse/deobfuscation')), 'reverse intent reason')
  })

  await check('English reverse-engineering goal recommends reverse-inspect first', async () => {
    const result = routeIntent({ text: 'Reverse engineer this obfuscated jar and dump strings', target: fixtureJar, cwd: process.cwd() })
    assertReverseRecommendation(result, fixtureJar)
    assert(refs(result)[0] === 'mc_mod_workspace/pipeline', 'pipeline ranked first')
  })

  await check('plain Chinese decompile goal keeps reverse-inspect at high priority', async () => {
    const result = routeIntent({ text: '反编译这个 jar 看看源码', target: fixtureJar, cwd: process.cwd() })
    assertReverseRecommendation(result, fixtureJar)
    assert(result.recommended.score > (candidate(result, 'decompile_mc_mod_jar/decompile')?.score ?? 0), 'reverse workflow beats the single stage')
  })

  await check('plain English decompile goal keeps reverse-inspect at high priority', async () => {
    const result = routeIntent({ text: 'Decompile this jar into readable source', target: fixtureJar, cwd: process.cwd() })
    assertReverseRecommendation(result, fixtureJar)
    assert(refs(result).includes('decompile_mc_mod_jar/decompile'), 'decompile remains listed as an alternative')
  })

  await check('an outline request keeps decompile first while still listing reverse-inspect', async () => {
    const result = routeIntent({ text: `请反编译 ${fixtureJar} 看看结构`, cwd: process.cwd() })
    assert(result.recommended !== null && result.recommended.ref.startsWith('decompile_mc_mod_jar/'), `recommended ${String(result.recommended?.ref)}`)
    const pipeline = candidate(result, 'mc_mod_workspace/pipeline')
    assert(pipeline !== undefined && pipeline.suggestedArgs.preset === 'reverse-inspect', 'reverse-inspect still listed at high priority')
  })

  await check('a security-audit goal still recommends the security-audit preset', async () => {
    const result = routeIntent({ text: '这个 jar 混淆很重，做一次安全审计', target: fixtureJar, cwd: process.cwd() })
    assert(result.recommended !== null && result.recommended.ref === 'mc_mod_workspace/pipeline', `recommended ${String(result.recommended?.ref)}`)
    assert(result.recommended.suggestedArgs.preset === 'security-audit', `preset ${String(result.recommended.suggestedArgs.preset)}`)
    assert(result.recommended.score >= 0.8, `security score ${result.recommended.score}`)
  })

  process.stdout.write('\n[2] short migration intent vs explicit semantic migration\n')

  await check('Chinese short migration-risk goal recommends migration-check and reports no missing target', async () => {
    const result = routeIntent({ text: '升级这个 Fabric 工程前检查迁移风险', target: projectDir, cwd: process.cwd() })
    assertMigrationCheckRecommendation(result, projectDir)
  })

  await check('English short migration goal recommends migration-check and reports no missing target', async () => {
    const result = routeIntent({ text: 'Check migration risks before upgrading this Fabric mod to 1.21.1', target: projectDir, cwd: process.cwd() })
    assertMigrationCheckRecommendation(result, projectDir)
  })

  await check('common Chinese and English short migration phrasings prefer migration-check', async () => {
    const texts = [
      '多加载器工程迁移',
      '帮我看看能不能迁移到新版并检查依赖',
      '这个工程要升级到 NeoForge 1.21.1',
      'Migrate this project to NeoForge 1.21.1',
      'Upgrade this mod to Minecraft 1.21.1',
      'Port this Fabric mod to NeoForge',
    ]
    for (const text of texts) {
      const result = routeIntent({ text, target: projectDir, cwd: process.cwd() })
      assertMigrationCheckRecommendation(result, projectDir)
    }
  })

  await check('explicit semantic migration phrasing still recommends semantic-migrate', async () => {
    for (const text of ['对这个工程做语义迁移', 'Run semantic-migrate on this project']) {
      const result = routeIntent({ text, target: projectDir, cwd: process.cwd() })
      assert(result.recommended !== null && result.recommended.ref === 'mc_mod_forward/semantic-migrate', `${text}: recommended ${String(result.recommended?.ref)}`)
      const pipeline = candidate(result, 'mc_mod_workspace/pipeline')
      assert(pipeline !== undefined && pipeline.suggestedArgs.preset === 'migration-check', `${text}: workflow remains an alternative`)
      assert(pipeline.score < result.recommended.score, `${text}: workflow is not forced above the explicit stage`)
    }
  })
} finally {
  await rm(projectDir, { recursive: true, force: true })
}

process.stdout.write(`\n${passed}/${passed + failed} passed\n`)
if (failed > 0) process.exitCode = 1
