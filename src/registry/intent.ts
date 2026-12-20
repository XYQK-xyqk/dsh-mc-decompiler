/**
 * v4.0.0 intent routing — turn a natural-language goal, a jar path, a project
 * directory or a crash sample into ranked tool/mode candidates with the
 * arguments to pass and the preconditions still missing.
 *
 * Read-only and side-effect free: it never calls a tool and never fills a
 * consent flag such as iOwnTheRights on the caller's behalf.
 */

import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'

import { getMode, type InputKind, type ModeRef } from './modes.js'
import { detectTargetKind } from './routing.js'

export interface IntentRoutingRequest {
  text?: string
  target?: string
  cwd?: string
}

export interface IntentCandidate {
  tool: string
  mode: string
  ref: ModeRef
  score: number
  reasons: string[]
  inputKind: InputKind
  missingPreconditions: string[]
  suggestedArgs: Record<string, unknown>
}

export interface IntentRoutingResult {
  intent: string
  targetKind: 'jar' | 'workspace' | 'unknown'
  target: string | null
  candidates: IntentCandidate[]
  recommended: IntentCandidate | null
  missingPreconditions: string[]
  nextSteps: string[]
}

interface IntentRule {
  ref: ModeRef
  keywords: readonly string[]
  label: string
}

const RULES: readonly IntentRule[] = [
  { ref: 'mc_mod_workspace/explain', keywords: ['崩溃', 'crash', '报错', '错误', 'exception', 'stack trace', '异常', '堆栈', '根因', '原因'], label: 'explain an error sample' },
  { ref: 'mc_mod_toolkit/logs', keywords: ['日志', 'latest.log', 'crash report', '崩溃报告', 'log 分析', '解析日志'], label: 'parse logs' },
  { ref: 'mc_mod_audit/locate', keywords: ['定位崩溃', '定位类', 'locate', '堆栈定位'], label: 'locate a crash frame in bytecode' },
  { ref: 'decompile_mc_mod_jar/decompile', keywords: ['反编译', 'decompile', '源码', '拆包', '反解'], label: 'decompile the jar' },
  { ref: 'decompile_mc_mod_jar/structure', keywords: ['结构', 'structure', 'outline', '类列表', '类清单'], label: 'outline classes' },
  { ref: 'decompile_mc_mod_jar/bytecode', keywords: ['字节码', 'bytecode', '指令', 'javap'], label: 'list bytecode' },
  { ref: 'decompile_mc_mod_jar/graph', keywords: ['调用图', 'class graph', '继承图', 'graph', '类图'], label: 'class graph' },
  { ref: 'mc_mod_audit/risk-report', keywords: ['风险', 'risk report', '安全吗', '值不值得', '风险评估'], label: 'graded risk dossier' },
  { ref: 'mc_mod_audit/obfuscation-pipeline', keywords: ['混淆', 'obfuscation', 'obfuscated', '加固'], label: 'obfuscation layers' },
  { ref: 'mc_mod_audit/strings', keywords: ['字符串', 'strings', '静态解密'], label: 'strings and decryption' },
  { ref: 'mc_mod_audit/license-audit', keywords: ['许可证', 'license', 'licence', '版权', '协议'], label: 'licence audit' },
  { ref: 'mc_mod_audit/taint-flow', keywords: ['污点', 'taint', '数据流', 'dataflow', 'sink'], label: 'taint flow' },
  { ref: 'mc_mod_audit/bytecode-diff', keywords: ['字节码对比', 'bytecode diff', '字节码差异', '编译产物对比'], label: 'bytecode diff' },
  { ref: 'decompile_mc_mod_jar/diff', keywords: ['源码对比', '源码差异', 'source diff', 'diff 源码'], label: 'source diff' },
  { ref: 'mc_mod_forward/api-compat', keywords: ['api 兼容', 'api-compat', 'api兼容', '破坏性变更', '兼容性检查', 'api 对比'], label: 'API compatibility' },
  { ref: 'mc_mod_forward/semantic-migrate', keywords: ['迁移', 'migrate', 'migration', '升级到', '跨版本'], label: 'semantic migration' },
  { ref: 'mc_mod_toolkit/migrate', keywords: ['机械迁移', '导入迁移', '批量替换'], label: 'mechanical migration patches' },
  { ref: 'mc_mod_forward/dependency-check', keywords: ['依赖', 'dependency', 'gradle 依赖', '坐标冲突'], label: 'dependency check' },
  { ref: 'mc_mod_forward/release-check', keywords: ['发布', 'release', '发版', '上线检查', '发布前检查'], label: 'release preflight' },
  { ref: 'mc_mod_forward/cross-platform-precheck', keywords: ['跨平台', '平台兼容', 'platform precheck'], label: 'cross-platform precheck' },
  { ref: 'mc_mod_forward/recipe-audit', keywords: ['配方', 'recipe'], label: 'recipe audit' },
  { ref: 'mc_mod_forward/perf-scan', keywords: ['性能', 'perf', '卡顿', '优化性能'], label: 'performance scan' },
  { ref: 'mc_mod_forward/build-matrix', keywords: ['构建矩阵', 'build-matrix', '多版本构建', '矩阵'], label: 'build matrix' },
  { ref: 'mc_mod_forward/ci-pipeline', keywords: ['ci', 'github actions', 'gitlab ci', '持续集成'], label: 'CI pipeline' },
  { ref: 'mc_mod_forward/mkdocs', keywords: ['mkdocs', 'javadoc', 'api 文档', '文档站'], label: 'MkDocs site' },
  { ref: 'mc_mod_forward/branch-tests', keywords: ['单元测试', '测试用例', 'branch-tests', '生成测试'], label: 'branch tests' },
  { ref: 'mc_mod_toolkit/langcheck', keywords: ['语言文件', 'langcheck', '本地化', 'i18n', '翻译检查', '语言键'], label: 'language key check' },
  { ref: 'mc_mod_forward/translate', keywords: ['翻译', 'translate', '汉化', '本地化补全'], label: 'translate language files' },
  { ref: 'mc_mod_toolkit/textures', keywords: ['贴图', 'texture', '材质'], label: 'texture references' },
  { ref: 'mc_mod_toolkit/assets', keywords: ['资源', 'assets', '模型生成', 'blockstate'], label: 'assets generation' },
  { ref: 'mc_mod_toolkit/arch', keywords: ['架构', '包依赖', '循环依赖', '包结构'], label: 'source architecture' },
  { ref: 'mc_mod_audit/arch-map', keywords: ['架构', 'jar 架构', '包结构'], label: 'jar architecture' },
  { ref: 'mc_mod_toolkit/format', keywords: ['格式化', 'format', '代码风格'], label: 'format sources' },
  { ref: 'mc_mod_toolkit/rename', keywords: ['重命名', 'rename'], label: 'rename identifiers' },
  { ref: 'mc_mod_forward/pack-optimize', keywords: ['包体积', '压缩资源', 'optimize', '优化包'], label: 'pack optimize' },
  { ref: 'mc_mod_workspace/pipeline', keywords: ['流水线', 'pipeline', '工作流', 'workflow', '全流程', '一条龙', '安全审计', '审计', 'audit', 'security audit', '迁移', '迁移风险', '升级', 'migrate', 'migration', 'upgrade', '反编译', 'decompile', '反混淆', '逆向', 'reverse', '字符串', 'strings', '检查依赖'], label: 'declared workflow' },
  { ref: 'author_mc_mod_code/scaffold', keywords: ['脚手架', 'scaffold', '新建模组', '创建模组', '建工程'], label: 'scaffold a mod' },
  { ref: 'author_mc_mod_code/snippet', keywords: ['代码片段', 'snippet', '模板代码'], label: 'snippet' },
  { ref: 'author_mc_mod_code/check', keywords: ['脚手架检查', 'author check'], label: 'author check' },
  { ref: 'author_mc_mod_code/docs', keywords: ['开发文档', 'registry.md', 'development.md'], label: 'author docs' },
  { ref: 'mc_mod_audit/mixin-conflict', keywords: ['mixin 冲突', 'mixin-conflict', '混入冲突'], label: 'mixin conflicts' },
  { ref: 'mc_mod_audit/cfg', keywords: ['控制流图', '基本块', 'cfg'], label: 'control-flow graph' },
  { ref: 'mc_mod_audit/callchain', keywords: ['调用链', 'callchain'], label: 'call chain' },
  { ref: 'mc_mod_forward/refactor-patch', keywords: ['自动修复', 'autofix', '补丁', 'patch'], label: 'refactor patch' },
]

// The rule table above uses a display-only author tool alias; the registry name is canonical.
function canonicalRef(ref: string): ModeRef {
  return ref.replace('mc_mod_author/', 'author_mc_mod_code/') as ModeRef
}

function classifyTarget(target: string | undefined, cwd: string): { path: string | null; kind: 'jar' | 'workspace' | 'unknown' } {
  if (target === undefined || target.trim() === '') return { path: null, kind: 'unknown' }
  let expanded = target.trim()
  if (expanded === '~') expanded = homedir()
  else if (expanded.startsWith('~/') || expanded.startsWith('~\\')) expanded = resolve(homedir(), expanded.slice(2))
  const absolute = isAbsolute(expanded) ? expanded : resolve(cwd, expanded)
  const kind = detectTargetKind(absolute)
  return { path: absolute, kind: kind ?? 'unknown' }
}

function extractJarPath(text: string, cwd: string): string | null {
  const matches = text.match(/["'`]([^"'`]+\.jar)["'`]|[\w:.\-\\/]+\.jar\b/gi) ?? []
  for (const raw of matches) {
    const token = raw.replace(/^["'`]|["'`]$/g, '')
    const absolute = isAbsolute(token) ? token : resolve(cwd, token)
    if (existsSync(absolute) && statSync(absolute).isFile()) return token
  }
  return matches.length > 0 ? (matches[0]?.replace(/^["'`]|["'`]$/g, '') ?? null) : null
}

function fallbackRefs(kind: 'jar' | 'workspace' | 'unknown'): readonly ModeRef[] {
  if (kind === 'jar') return ['mc_mod_workspace/pipeline', 'decompile_mc_mod_jar/decompile', 'mc_mod_audit/risk-report']
  if (kind === 'workspace') return ['mc_mod_workspace/pipeline', 'mc_mod_forward/release-check', 'mc_mod_toolkit/langcheck']
  return ['mc_mod_workspace/explain', 'mc_mod_workspace/pipeline', 'decompile_mc_mod_jar/decompile']
}

function preconditionsFor(
  ref: ModeRef,
  tool: string,
  mode: string,
  kind: 'jar' | 'workspace' | 'unknown',
  targetKind: InputKind | undefined,
  hasTarget: boolean,
): string[] {
  const missing: string[] = []
  if (tool === 'decompile_mc_mod_jar' || tool === 'mc_mod_audit') missing.push('iOwnTheRights: true — only for a jar you wrote or are licensed to study')
  if (tool === 'mc_mod_toolkit' && ['migrate', 'splitmerge', 'rename', 'api'].includes(mode)) missing.push('iUnderstandOriginality: true for generated/rewritten code')
  if ((tool === 'mc_mod_forward' && mode === 'api-compat') || (tool === 'mc_mod_bridge' && mode === 'version-diff')) missing.push('compareWith / compareTarget — the older source tree to compare against')
  if (tool === 'mc_mod_audit' && mode === 'bytecode-diff') missing.push('compareJarPath — the second jar to diff')
  if (tool === 'decompile_mc_mod_jar' && (mode === 'search' || mode === 'preview')) missing.push('outputDir / previewPath — the decompiled source tree from a decompile run')
  if (tool === 'mc_mod_bridge' && ['cleanup', 'version-diff', 'extract-logic', 'semantic-diff'].includes(mode)) missing.push('sourceDir — a decompiled source tree (run decompile with outputDir first)')
  if (targetKind !== undefined && kind !== 'unknown' && targetKind !== 'both' && targetKind !== kind) {
    missing.push(
      targetKind === 'jar'
        ? 'this mode reads a jar, but the target is a project directory — pick a workspace-layer counterpart or decompile/build a jar first'
        : 'this mode reads a source tree, but the target is a jar — run decompile with outputDir first, or pick a jar-layer counterpart',
    )
  }
  if (tool === 'mc_mod_workspace' && mode === 'pipeline') {
    if (kind === 'jar') missing.push('iOwnTheRights: true for the jar presets (reverse-inspect / security-audit / audit-full)')
    if (!hasTarget) {
      missing.push(
        kind === 'workspace'
          ? 'target pointing at the mod project directory for migration-check / release-full'
          : 'target — the jar file or mod project directory to analyze',
      )
    }
  }
  return missing
}

interface ReverseIntent {
  requested: boolean
  strong: boolean
}

interface MigrationIntent {
  requested: boolean
  explicitSemantic: boolean
}

const REVERSE_WORD = /(反混淆|去混淆|脱壳|逆向|deobfuscat\w*|unobfuscat\w*|reverse\b|unpack\w*)/
const REVERSE_OUTLINE = /(结构|\bstructure\b|\boutline\b|类列表|类清单)/
const REVERSE_DECOMPILE = /(反编译|decompile\w*|拆包|反解|源码|\bsource\b)/
const REVERSE_STRINGS = /(字符串|\bstrings?\b)/
const REVERSE_CONTEXT = /(混淆|obfusc\w*|加固|脱壳|反混淆|去混淆|逆向|reverse|字节码|bytecode)/
const REVERSE_INSPECT = /(查看|分析|inspect\w*|analy[sz]\w*|dump\w*)/
const SECURITY_INTENT = /(安全审计|security\s+audit|安全评估|security\s+(?:assessment|review)|安全|security|审计|\baudit\b)/
const MIGRATION_INTENT = /(迁移|升级|跨版本|新版本|新版|更新到|更新至|migrat\w*|upgrade|port(?:ing|ed)?\b|move to|switch to|new version|version bump)/
const SEMANTIC_MIGRATION = /(语义(?:级)?迁移|semantic[\s-]*migrat\w*)/

function analyzeReverseIntent(lower: string): ReverseIntent {
  const reverseWord = REVERSE_WORD.test(lower)
  const decompile = REVERSE_DECOMPILE.test(lower)
  const strings = REVERSE_STRINGS.test(lower)
  const context = REVERSE_CONTEXT.test(lower)
  const inspect = REVERSE_INSPECT.test(lower)
  const outline = REVERSE_OUTLINE.test(lower)
  const requested = reverseWord || decompile || strings || (context && inspect)
  const strong =
    reverseWord ||
    (decompile && (context || strings)) ||
    (strings && (context || inspect)) ||
    (decompile && !outline) ||
    (context && inspect)
  return { requested, strong }
}

function analyzeMigrationIntent(lower: string): MigrationIntent {
  return { requested: MIGRATION_INTENT.test(lower), explicitSemantic: SEMANTIC_MIGRATION.test(lower) }
}

function choosePipelinePreset(kind: 'jar' | 'workspace' | 'unknown', text: string): string {
  const lower = text.toLowerCase()
  if (kind === 'workspace') return 'migration-check'
  if (SECURITY_INTENT.test(lower)) return 'security-audit'
  if (kind === 'jar') return 'reverse-inspect'
  const reverse = analyzeReverseIntent(lower)
  if (reverse.requested) return 'reverse-inspect'
  const migration = analyzeMigrationIntent(lower)
  if (migration.requested && !migration.explicitSemantic) return 'migration-check'
  return 'audit-full'
}

function suggestedArgsFor(ref: ModeRef, tool: string, mode: string, kind: 'jar' | 'workspace' | 'unknown', target: string | null, text: string): Record<string, unknown> {
  if (tool === 'mc_mod_workspace' && mode === 'explain') return { mode: 'explain', ...(text.trim() === '' ? {} : { error: text.trim() }) }
  if (tool === 'mc_mod_workspace' && mode === 'pipeline') {
    const preset = choosePipelinePreset(kind, text)
    return { mode: 'pipeline', preset, ...(target === null ? {} : { target }) }
  }
  const base: Record<string, unknown> = { mode }
  if (tool === 'mc_mod_forward' || tool === 'mc_mod_toolkit' || tool === 'mc_mod_bridge') {
    if (target !== null) base.root = target
    if (target !== null && tool === 'mc_mod_bridge') base.sourceDir = target
  } else if (tool === 'author_mc_mod_code') {
    // authoring takes loader + mcVersion + mode, not a target path
  } else if (target !== null) {
    base.target = target
  }
  return base
}

const CRASH_PATTERN = /exception|stack ?trace|caused by|crash report|\bat\s+[\w.$]+\([\w$]+\.java:\d+\)/i

export function routeIntent(request: IntentRoutingRequest): IntentRoutingResult {
  const text = (request.text ?? '').trim()
  const cwd = request.cwd ?? process.cwd()
  const explicit = classifyTarget(request.target, cwd)
  const textJar = explicit.kind === 'unknown' ? extractJarPath(text, cwd) : null
  const fromText = textJar === null ? { path: null, kind: 'unknown' as const } : classifyTarget(textJar, cwd)
  const kind: 'jar' | 'workspace' | 'unknown' = explicit.kind !== 'unknown' ? explicit.kind : textJar !== null ? 'jar' : fromText.kind
  const targetPath = explicit.path ?? (textJar !== null ? classifyTarget(textJar, cwd).path : null)
  const hasTarget = kind !== 'unknown' && targetPath !== null

  const crash = CRASH_PATTERN.test(text)
  const intent = crash ? 'crash-triage' : kind === 'jar' ? 'jar-analysis' : kind === 'workspace' ? 'project-task' : text === '' ? 'general' : 'goal'

  const scored: Array<{ rule: IntentRule; score: number; reasons: string[]; order: number }> = []
  const lower = text.toLowerCase()
  const reverseIntent = analyzeReverseIntent(lower)
  const migrationIntent = analyzeMigrationIntent(lower)
  const securityIntent = SECURITY_INTENT.test(lower)
  let pipelineBoost: { score: number; reason: string } | null = null
  if (kind === 'workspace') {
    if (migrationIntent.requested && !migrationIntent.explicitSemantic) {
      pipelineBoost = { score: 0.88, reason: 'migration/upgrade intent — recommends the migration-check workflow' }
    }
  } else if (securityIntent) {
    pipelineBoost = { score: 0.84, reason: 'security intent — recommends the security-audit workflow' }
  } else if (reverseIntent.requested) {
    pipelineBoost = reverseIntent.strong
      ? { score: 0.88, reason: 'reverse/deobfuscation intent — recommends the reverse-inspect workflow' }
      : { score: 0.62, reason: 'decompile goal — reverse-inspect workflow candidate' }
  } else if (kind === 'unknown' && migrationIntent.requested && !migrationIntent.explicitSemantic) {
    pipelineBoost = { score: 0.8, reason: 'migration/upgrade intent — recommends the migration-check workflow' }
  }
  for (const [ruleIndex, rule] of RULES.entries()) {
    const ref = canonicalRef(rule.ref)
    const meta = getMode(ref.split('/')[0] as never, ref.split('/')[1] as string)
    if (meta === undefined) continue
    const matched = rule.keywords.filter((keyword) => lower.includes(keyword.toLowerCase()))
    let score = 0
    const reasons: string[] = []
    if (matched.length > 0) {
      score = Math.min(0.95, 0.45 + 0.12 * matched.length)
      reasons.push(`keyword: ${matched.join(', ')}`)
    }
    if (crash && (ref === 'mc_mod_workspace/explain' || ref === 'mc_mod_toolkit/logs' || ref === 'mc_mod_audit/locate')) {
      score = Math.max(score, ref === 'mc_mod_workspace/explain' ? 0.9 : 0.6)
      reasons.push('crash sample text detected')
    }
    if (ref === 'mc_mod_workspace/pipeline' && pipelineBoost !== null) {
      score = Math.max(score, pipelineBoost.score)
      reasons.push(pipelineBoost.reason)
    }
    if (score === 0) continue
    if (kind !== 'unknown') {
      if (meta.inputKind === kind) {
        score += 0.08
        reasons.push(`target is a ${kind}`)
      } else if (meta.inputKind !== 'both') {
        score -= 0.3
        reasons.push(`target kind mismatch: mode expects ${meta.inputKind}`)
      }
    }
    scored.push({ rule, score: Math.max(0.01, Math.round(score * 100) / 100), reasons, order: ruleIndex })
  }
  if (scored.length === 0) {
    for (const [fallbackIndex, ref] of fallbackRefs(kind).entries()) {
      const [tool, mode] = ref.split('/') as [string, string]
      const meta = getMode(tool as never, mode)
      if (meta === undefined) continue
      const reasons = [kind === 'unknown' ? 'no explicit target or keyword — common entry points' : `target is a ${kind} and no keyword matched — common entry points`]
      scored.push({ rule: { ref, keywords: [], label: `${tool}/${mode}` }, score: 0.4, reasons, order: fallbackIndex })
    }
  }
  // Ties keep declaration order: rules are written most-important first, and the
  // fallback lists are ordered by preference. An alphabetical tie-break would
  // let `decompile_*` win every equal-score tie over `mc_mod_workspace/explain`.
  scored.sort((a, b) => b.score - a.score || a.order - b.order)
  const candidates: IntentCandidate[] = scored.slice(0, 6).map(({ rule, score, reasons }) => {
    const ref = canonicalRef(rule.ref)
    const [tool, mode] = ref.split('/') as [string, string]
    const meta = getMode(tool as never, mode)
    const inputKind = meta?.inputKind ?? 'both'
    return {
      tool,
      mode,
      ref,
      score,
      reasons: [...reasons],
      inputKind,
      missingPreconditions: preconditionsFor(ref, tool, mode, kind, inputKind, hasTarget),
      suggestedArgs: suggestedArgsFor(ref, tool, mode, kind, targetPath, text),
    }
  })
  const recommended = candidates[0] ?? null
  const missingPreconditions = recommended?.missingPreconditions ?? []
  const nextSteps: string[] = []
  if (recommended !== null) {
    nextSteps.push(`Call ${recommended.tool} with mode="${recommended.mode}"${Object.keys(recommended.suggestedArgs).length > 0 ? ` — suggested args: ${JSON.stringify(recommended.suggestedArgs)}` : ''}.`)
    if (missingPreconditions.length > 0) nextSteps.push(`Before calling, satisfy: ${missingPreconditions.join('; ')}.`)
    if (candidates.length > 1) nextSteps.push(`Alternatives: ${candidates.slice(1, 4).map((c) => `${c.ref} (${c.score})`).join(', ')}.`)
  } else {
    nextSteps.push('No built-in mode matched; describe the goal with a few more words or pass the target path.')
  }
  return { intent, targetKind: kind, target: targetPath, candidates, recommended, missingPreconditions, nextSteps }
}

export const INTENT_ROUTING_PROMPT = [
  'v4.0.0 routing guide — pick the tool and mode before calling:',
  '- 7 tools / 105 modes share one entry contract: `target` (jar or project dir), `compareTarget`, `write`. When a mode is called on the wrong target kind the middleware either forwards to the authority (see docs/design/v400-routing.md) and records `meta.redirectedFrom`, or rejects with E_TARGET_KIND_MISMATCH and a hint.',
  '- Not sure which mode fits a natural-language goal, a path or a crash sample? Call `mc_mod_workspace` with mode="workspace", action="route", text="..." (and optional target="...") to get ranked candidates, suggested args and missing preconditions.',
  '- Multi-step work: `mc_mod_workspace` mode="pipeline" runs built-in presets (reverse-inspect, security-audit, migration-check, audit-full, release-full, fix-loop) or a custom declarative DAG passed as `workflow` with needs/when/onFailure/inputs; obfuscated jars get their mapping table mounted before decompile.',
  '- Never assert iOwnTheRights / iUnderstandOriginality unless the user confirmed them: the router only lists them as missing preconditions.',
].join('\n')
