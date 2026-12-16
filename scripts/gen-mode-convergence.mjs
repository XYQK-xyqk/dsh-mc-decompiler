/**
 * Render `docs/design/v400-mode-convergence.md` from the compiled registry.
// Build first: `npm run build`, then `node scripts/gen-mode-convergence.mjs`.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  MODE_COUNTS,
  MODE_REGISTRY,
  OVERLAP_CLUSTERS,
  TOOL_NAMES,
  TOTAL_MODE_COUNT,
} from '../lib/registry/modes.js'
import { CONVERGENCE_REDIRECTS, KIND_COUNTERPARTS } from '../lib/registry/routes.js'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const outPath = path.join(root, 'docs', 'design', 'v400-mode-convergence.md')

const ACTION_LABEL = {
  authority: '权威归属',
  keep: '保留',
  narrow: '收窄',
  redirect: '重定向',
  alias: '别名/输出视图',
  absorb: '吸收合并',
}

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ')
const code = (text) => `\`${text}\``

const kindCounts = (entries, key) => {
  const counts = {}
  for (const entry of entries) counts[entry[key]] = (counts[entry[key]] ?? 0) + 1
  return counts
}

const allKinds = kindCounts(MODE_REGISTRY, 'inputKind')
const allLayers = kindCounts(MODE_REGISTRY, 'analysisLayer')
const lines = []

lines.push('# v3 → v4 模式收敛对照表（4.0.0-alpha.1 · 第 1 步盘点）')
lines.push('')
lines.push('- 日期：2026-12-15 · 基线：v3.0.1 工作树 · 数据源：`src/registry/modes.ts`（本表由 `scripts/gen-mode-convergence.mjs` 生成，改注册表后重跑即可同步）。')
lines.push('- 范围：**本文件只做盘点与归属建议，不改任何工具实现。** 第 2 步的路由中间件与第 3 步的声明式 pipeline 待确认后再实施。')
lines.push('- 校验：`npm run build && node scripts/check-mode-registry.mjs` —— 注册表与 7 个工具 schema 的 `*_MODES` 逐项、逐序对拍。')
lines.push('')
lines.push('## 1. 口径')
lines.push('')
lines.push('| 字段 | 取值 | 含义 |')
lines.push('| --- | --- | --- |')
lines.push('| `inputKind` | `jar` | 消费编译产物 jar（含其内 class 与元数据/资源） |')
lines.push('| | `workspace` | 消费工程/源码侧目录：Java/Kotlin 源码、反编译后的源码树、配置/资源/日志文件 |')
lines.push('| | `both` | 两种目标都能吃，或一次调用同时需要两侧 |')
lines.push('| `analysisLayer` | `bytecode` | 读取的证据来自编译产物侧（class 文件、jar 内元数据与资源） |')
lines.push('| | `ast-source` | 读取的证据来自工程/源码侧（源码文本与配置/资源/日志） |')
lines.push('| | `hybrid` | 两侧证据都读，或接受任一侧（如 `diff`、`api-compat`） |')
lines.push('')
lines.push('`overlaps[].relation`：`duplicate` 同层同问重复 · `subset` 本模式是对方子集 · `superset` 本模式包含对方问题 · `complementary` 同一工作流的不同步骤 · `shared-engine` 共引擎不同输出 · `distinct-layer` 名字/问题相邻但 jar 侧与源码侧不同层。')
lines.push('')
lines.push('## 2. 盘点总览')
lines.push('')
lines.push('| 工具 | 模式数 | jar | workspace | both | bytecode | ast-source | hybrid |')
lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
for (const tool of TOOL_NAMES) {
  const entries = MODE_REGISTRY.filter((entry) => entry.tool === tool)
  const k = kindCounts(entries, 'inputKind')
  const l = kindCounts(entries, 'analysisLayer')
  lines.push(`| ${code(tool)} | ${MODE_COUNTS[tool]} | ${k.jar ?? 0} | ${k.workspace ?? 0} | ${k.both ?? 0} | ${l.bytecode ?? 0} | ${l['ast-source'] ?? 0} | ${l.hybrid ?? 0} |`)
}
lines.push(`| **合计** | **${TOTAL_MODE_COUNT}** | ${allKinds.jar ?? 0} | ${allKinds.workspace ?? 0} | ${allKinds.both ?? 0} | ${allLayers.bytecode ?? 0} | ${allLayers['ast-source'] ?? 0} | ${allLayers.hybrid ?? 0} |`)
lines.push('')
lines.push('要点：')
lines.push('')
lines.push('- **jar 侧**：`decompile_mc_mod_jar`（24 = 20 jar + 2 workspace（`search`/`preview`）+ 2 both（`diff`/`package`））与 `mc_mod_audit`（26，全部 jar/bytecode）。')
lines.push('- **工程/源码侧**：`author_mc_mod_code`（4）、`mc_mod_toolkit`（15）、`mc_mod_forward`（24 = 23 ast-source + `api-compat` hybrid，旧侧可读 jar）、`mc_mod_bridge`（6）。')
lines.push('- **工作区侧**：`mc_mod_workspace`（6 = 5 workspace + `pipeline` both；按证据：`checkpoint` 读字节码审计断点 → bytecode，`explain` → ast-source，`workspace`/`context`/`reports`/`pipeline` → hybrid）。')
lines.push('- 无目标的模式：`decompile_mc_mod_jar/history`、`batch-status`、`batch-control`；注册表按 jar 家族归类仅为路由分组，第 2 步中间件不应要求它们带目标。')
lines.push('')
lines.push(`## 3. 全量模式清单（${TOTAL_MODE_COUNT}）`)
lines.push('')
lines.push('| 工具 | 模式 | inputKind | analysisLayer | 重叠（集群 · 关系 → 对方） | 备注 |')
lines.push('| --- | --- | --- | --- | --- | --- |')
for (const tool of TOOL_NAMES) {
  for (const entry of MODE_REGISTRY.filter((item) => item.tool === tool)) {
    const overlaps = entry.overlaps.length === 0
      ? '—'
      : entry.overlaps.map((overlap) => `${code(overlap.cluster)} · ${overlap.relation} → ${overlap.with.map(code).join('、')}`).join('<br>')
    lines.push(`| ${code(tool)} | ${code(entry.name)} | ${entry.inputKind} | ${entry.analysisLayer} | ${overlaps} | ${cell(entry.note ?? '')} |`)
  }
}
lines.push('')
lines.push(`## 4. v3 → v4 功能重叠与唯一权威归属（${OVERLAP_CLUSTERS.length} 个集群）`)
lines.push('')
lines.push('| # | 集群 | 共享问题 | 建议唯一权威 | 收敛动作（非保留项） |')
lines.push('| ---: | --- | --- | --- | --- |')
OVERLAP_CLUSTERS.forEach((cluster, index) => {
  const actions = cluster.dispositions.filter((entry) => entry.action !== 'keep')
  const summary = actions.length === 0
    ? '按层/按阶段分工，各自保留'
    : actions.map((entry) => `${code(entry.mode)}（${ACTION_LABEL[entry.action]}）`).join('；')
  const authority = cluster.authority === null ? '不合并（按层/按阶段分工）' : code(cluster.authority)
  lines.push(`| ${index + 1} | ${code(cluster.id)} | ${cell(cluster.question)} | ${authority} | ${summary} |`)
})
lines.push('')
lines.push('### 逐集群处置明细')
lines.push('')
for (const cluster of OVERLAP_CLUSTERS) {
  lines.push(`#### ${code(cluster.id)} — ${cluster.question}`)
  lines.push('')
  lines.push(cluster.authority === null
    ? '**建议唯一权威**：不设单一权威——这是边界说明，按层/按阶段各自保留。'
    : `**建议唯一权威**：${code(cluster.authority)}`)
  lines.push('')
  lines.push('| 模式 | 处置 | 说明 |')
  lines.push('| --- | --- | --- |')
  for (const entry of cluster.dispositions) {
    lines.push(`| ${code(entry.mode)} | ${ACTION_LABEL[entry.action]} | ${cell(entry.note)} |`)
  }
  lines.push('')
}
lines.push('## 5. 第 2 步路由中间件（v4.0.0-alpha.1 已实现）')
lines.push('')
lines.push('路由在统一工具入口执行：`src/registry/middleware.ts` 包装全部 7 个工具，`src/registry/routing.ts` 做纯决策，`src/registry/routes.ts` 是路由表。命中转发的响应在顶层带 `meta.redirectedFrom`（出处、去向、原因、依据集群、目标类型与声明类型、参数对齐记录、被丢弃的参数、说明），并在 `notes` 末尾追加一行 `[routing] …`；未命中的调用原样执行，响应里不出现 `meta` 键。')
lines.push('')
lines.push('### 5.1 同层收敛转发（convergence-redirect / convergence-alias）')
lines.push('')
lines.push('调用的主目标类型与模式声明的 `inputKind` 一致（或目标无法归类）时生效；重定向类规则的调用方已被要求给出 `iOwnTheRights: true`，别名类规则只在调用方已带 `iOwnTheRights: true` 时转发，否则原样执行旧模式。`alias` 的 `mc_mod_toolkit/changelog` → `decompile_mc_mod_jar/diff` 已接通：`diff` 的主目标可以是源码目录（不经 jar 门）。')
lines.push('')
lines.push('| v3 调用 | v4 去向 | 参数对齐（旧名 → 新名） | 依据集群 |')
lines.push('| --- | --- | --- | --- |')
for (const rule of CONVERGENCE_REDIRECTS) {
  const align = rule.align.length === 0 ? '—' : rule.align.map((mapping) => `${mapping.from.join(' / ')} → ${mapping.to}`).join('；')
  lines.push(`| ${code(rule.from)} | ${code(rule.to)} | ${cell(align)} | ${code(rule.cluster)} |`)
}
lines.push('')
lines.push('### 5.2 目标类型不符时的跨层对口（input-kind-mismatch）')
lines.push('')
lines.push('主目标在磁盘上的真实类型与模式声明的 `inputKind` 冲突、且存在接受该类型的权威模式时生效。')
lines.push('')
lines.push('| v3 调用 | 实际目标 | v4 去向 | 参数对齐（旧名 → 新名） | 调用方必须已给出 |')
lines.push('| --- | --- | --- | --- | --- |')
for (const rule of KIND_COUNTERPARTS) {
  const align = rule.align.length === 0 ? '—' : rule.align.map((mapping) => `${mapping.from.join(' / ')} → ${mapping.to}`).join('；')
  const consent = [
    rule.requiresOwnershipConfirmation === true ? '`iOwnTheRights: true`' : null,
    rule.requiresOriginalityConfirmation === true ? '`iUnderstandOriginality: true`' : null,
  ].filter((item) => item !== null).join(' + ') || '—'
  const consentNote = rule.from.startsWith('mc_mod_audit/') && rule.requiresOwnershipConfirmation !== true
    ? `${consent}（来源审计工具本身还要求 \`iOwnTheRights: true\`）`
    : consent
  lines.push(`| ${code(rule.from)} | ${rule.when} | ${code(rule.to)} | ${cell(align)} | ${consentNote} |`)
}
lines.push('')
lines.push('### 5.3 其余非保留处置（尚未接入自动转发）')
lines.push('')
lines.push('下表是收敛表里除已接通的 `redirect` / `alias` 以外的非保留处置。`absorb` / `narrow` 要先做能力合并或引擎统一，之后才谈转发；`authority === null` 的集群只是边界说明。')
lines.push('')
lines.push('| 模式 | 处置 | 说明 | 依据集群 |')
lines.push('| --- | --- | --- | --- |')
for (const cluster of OVERLAP_CLUSTERS) {
  for (const entry of cluster.dispositions) {
    if (entry.action === 'keep' || entry.action === 'authority') continue
    const routed = CONVERGENCE_REDIRECTS.some((rule) => rule.from === entry.mode) || KIND_COUNTERPARTS.some((rule) => rule.from === entry.mode)
    const isRedirectOrAlias = entry.action === 'redirect' || entry.action === 'alias'
    if (isRedirectOrAlias && routed) continue
    lines.push(`| ${code(entry.mode)} | ${ACTION_LABEL[entry.action]} | ${cell(entry.note)} | ${code(cluster.id)} |`)
  }
}
lines.push('')
lines.push('`mc_mod_toolkit/changelog` 的 `alias`（去 `decompile_mc_mod_jar/diff`）已接入自动转发：`decompile_mc_mod_jar` 的 `diff` 模式接受源码目录作为主目标 `target`，此时不经 jar 门、不做 jar 检查；`left` / `leftPath` 对齐为 `target`，`right` / `rightPath` 对齐为 `compareTarget`。调用方未带 `iOwnTheRights: true` 时中间件不替其补同意，`changelog` 保持原样执行。')
lines.push('')
lines.push('任何转发都必须先校验调用方是否真的具备目标工具所需的目标类型与确认标志（`iOwnTheRights` / `iUnderstandOriginality`）：类型不符的对口转发在缺同意时报 `E_TARGET_KIND_MISMATCH` 并在 hint 里点名对口模式与所需标志，同层收敛转发在缺同意时留在旧模式；绝不猜或替调用方补上同意。目的地模块在本 profile 里未注册时，报该模块自己的禁用码（如 `E_AUDIT_DISABLED`）并提示启用标志。完整说明见 `docs/design/v400-routing.md`。')
lines.push('')

mkdirSync(path.dirname(outPath), { recursive: true })
writeFileSync(outPath, lines.join('\n'), 'utf8')
console.log(`wrote ${path.relative(root, outPath)} (${lines.length} lines, ${TOTAL_MODE_COUNT} modes, ${OVERLAP_CLUSTERS.length} clusters)`)
