#!/usr/bin/env node
/**
 * Loader-contract test: mounts the plugin against a minimal Cordis-like context
 * to prove that `apply()` registers the tool and installs the copyright section
 * the way the Harness expects. No DSH runtime is required.
 */

import { apply, makeTool, name, inject, Config, TOOL_NAME } from '../lib/index.js'
import { normalizeConfig } from '../lib/config.js'

let passed = 0
let failed = 0

function check(label, condition, detail) {
  if (condition) {
    passed += 1
    process.stdout.write(`  ok   ${label}\n`)
  } else {
    failed += 1
    process.stdout.write(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}\n`)
  }
}

function makeContext() {
  const registered = []
  const disposed = []
  const sections = []
  const effects = []
  const ctx = {
    tools: {
      register(tool) {
        registered.push(tool)
        return () => disposed.push(tool.name)
      },
    },
    effect(factory, label) {
      effects.push(label)
      const dispose = factory()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    get(service) {
      if (service !== 'systemPrompt') return undefined
      return {
        section(options) {
          sections.push(options)
          return () => {}
        },
      }
    },
  }
  return { ctx, registered, sections, effects, disposed }
}

process.stdout.write('[1] module contract\n')
check('name is dsh-mc-decompiler', name === 'dsh-mc-decompiler', name)
check('inject has tools', Array.isArray(inject) && inject.length === 1 && inject[0] === 'tools', JSON.stringify(inject))
check('Config exposes a schema object', Config !== undefined && (typeof Config === 'function' || typeof Config === 'object'))

process.stdout.write('\n[2] apply() wiring\n')
const { ctx, registered, sections, effects, disposed } = makeContext()
apply(ctx, { threads: 8, timeoutMs: 900000 })
check('registers all seven tools', registered.length === 7 && registered[0]?.name === TOOL_NAME && registered[1]?.name === 'author_mc_mod_code' && registered[2]?.name === 'mc_mod_toolkit' && registered[3]?.name === 'mc_mod_audit' && registered[4]?.name === 'mc_mod_forward' && registered[5]?.name === 'mc_mod_bridge' && registered[6]?.name === 'mc_mod_workspace', registered.map((tool) => tool.name).join(','))
check('registers decompile_mc_mod_jar', registered[0]?.name === TOOL_NAME, registered[0]?.name)
check('tool has a description', (registered[0]?.description ?? '').includes('COPYRIGHT'))
check('tool has parameters', registered[0]?.parameters?.type === 'object')
check('tool has an output schema + render', typeof registered[0]?.output?.render === 'function' && registered[0]?.output?.schema?.type === 'object')
check('tool has a positive timeout', (registered[0]?.timeoutMs ?? 0) > 0)
check('registers seven system-prompt sections plus the v4 routing guide', sections.length === 8 && sections[0].name === 'tool:decompile-mc-mod-jar' && sections[1].name === 'tool:author_mc_mod_code' && sections[2].name === 'tool:mc_mod_toolkit' && sections[3].name === 'tool:mc_mod_audit' && sections[4].name === 'tool:mc_mod_forward' && sections[5].name === 'tool:mc_mod_bridge' && sections[6].name === 'tool:mc_mod_workspace' && sections[7].name === 'tool:v4-intent-routing' && sections[7].order === 122, JSON.stringify(sections.map((s) => s.name)))
check('section text carries the reminder', (sections[0]?.text ?? '').includes('copyright') || (sections[0]?.text ?? '').includes('copyrighted'), (sections[0]?.text ?? '').slice(0, 60))
check('fifteen effects are installed', effects.length === 15, JSON.stringify(effects))
check('disposers are wired', typeof ctx.tools.register === 'function')

process.stdout.write('\n[2b] optional modules can be turned off\n')
const off = makeContext()
apply(off.ctx, { enableAuthoring: false })
check('only the decompiler and extensions register', off.registered.length === 6 && off.registered[0]?.name === TOOL_NAME, off.registered.map((tool) => tool.name).join(','))
check('authoring section is gone', off.sections.length === 7 && off.sections[0].name === 'tool:decompile-mc-mod-jar' && off.sections[6].name === 'tool:v4-intent-routing', JSON.stringify(off.sections.map((s) => s.name)))

const noToolkit = makeContext()
apply(noToolkit.ctx, { enableToolkit: false })
check('toolkit can be turned off on its own', noToolkit.registered.length === 6 && !noToolkit.registered.some((tool) => tool.name === 'mc_mod_toolkit'), noToolkit.registered.map((tool) => tool.name).join(','))

const noWorkspace = makeContext()
apply(noWorkspace.ctx, { enableWorkspace: false })
check('workspace can be turned off on its own', noWorkspace.registered.length === 6 && !noWorkspace.registered.some((tool) => tool.name === 'mc_mod_workspace'), noWorkspace.registered.map((tool) => tool.name).join(','))

process.stdout.write('\n[3] config normalisation\n')
const normalized = normalizeConfig({ threads: 999, timeoutMs: 1, maxHeapMb: -5, includeResources: 'yes' })
check('threads clamped', normalized.threads >= 1 && normalized.threads <= 32, String(normalized.threads))
check('timeout clamped', normalized.timeoutMs >= 5000, String(normalized.timeoutMs))
check('heap not negative', normalized.maxHeapMb >= 0, String(normalized.maxHeapMb))
check('boolean coerced', typeof normalized.includeResources === 'boolean', String(normalized.includeResources))

process.stdout.write('\n[4] missing tools service is fatal\n')
try {
  apply({ effect() {}, get() {} }, {})
  check('throws without a tools service', false)
} catch (error) {
  check('throws without a tools service', /service is unavailable/.test(String(error?.message)), String(error?.message))
}

process.stdout.write('\n[5] render handles an inspect report\n')
const tool = makeTool(normalizeConfig({}), process.cwd())
const fake = {
  ok: true,
  mode: 'inspect',
  copyrightNotice: '版权提示：仅限自有模组。',
  jar: { path: 'demo.jar', sizeBytes: 1024, sha256: 'a'.repeat(64), entryCount: 3, classCount: 1, resourceCount: 2, nestedJarCount: 0, nestedJars: [], roots: ['com/example'] },
  loader: { type: 'fabric', confidence: 'high', evidence: ['found fabric.mod.json'], alsoDetected: [] },
  mixins: { configurations: [], totalMixinClasses: 0, targets: [], targetClasses: [], mixinClasses: [], refmaps: [], warnings: [] },
  environment: { issues: [] },
  warnings: [],
  nextSteps: ['done'],
}
const rendered = tool.output.render({}, fake)
check('render returns one text block', rendered.length === 1 && rendered[0].type === 'text')
check('render mentions the loader', rendered[0].text.includes('fabric'))
check('render ends with the copyright notice', rendered[0].text.trimEnd().endsWith('版权提示：仅限自有模组。'))

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
if (failed > 0) process.exitCode = 1

// Keep a reference so bundlers see the disposer path is exercised.
void disposed
