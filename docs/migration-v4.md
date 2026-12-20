# 迁移到 v4.0.0

> v4.0.0「跨工具路由与声明式工作流引擎」在 v3.1.0（7 工具 / 105 模式）之上新增意图路由层、DAG 工作流与统一入口转发。**工具名、模式名与 105 个模式的注册表没有删除或改名**；v3.x 的调用方式仍可用，但有一批旧参数别名与旧模式入口进入了明确的弃用路径。

## 1. 一句话摘要

| 你原来这样做 | v4.0.0 里推荐这样做 | 是否仍可用 |
| --- | --- | --- |
| 自己猜该调 7 个工具里的哪个、哪个模式 | `mc_mod_workspace` `mode:"workspace"` `action:"route"` `text:"…"`（可选 `target:"…"`） | 新功能 |
| `decompile_mc_mod_jar` `mode:"risks"` | `mc_mod_audit` `mode:"risk-report"` | 仍可用；入口自动转发并在 `meta.redirectedFrom` 记录 |
| `decompile_mc_mod_jar` `mode:"strings"` | `mc_mod_audit` `mode:"strings"` | 仍可用；自动转发（`minLength` → `minStringLength`） |
| `mc_mod_bridge` `mode:"version-diff"` 比较两棵源码树 | `mc_mod_forward` `mode:"api-compat"` | 仍可用；自动转发（`sourceDir` → `compareWith`，`libraryDir` → `root`） |
| `mc_mod_bridge` `mode:"version-diff"` 比较两个 jar | `mc_mod_audit` `mode:"bytecode-diff"` | 仍可用（需 `iOwnTheRights: true`）；自动转发（`sourceDir` → `compareJarPath`，`libraryDir` → `target`） |
| `mc_mod_toolkit` `mode:"changelog"` 比较两棵源码树 | `decompile_mc_mod_jar` `mode:"diff"` | 带 `iOwnTheRights: true` 时自动转发（`left` / `leftPath` → `target`，`right` / `rightPath` → `compareTarget`）；`diff` 的 `target` 现在可以是源码目录，未带同意时照旧在 `mc_mod_toolkit` 内执行 |
| 对目录调 `mc_mod_audit` `mode:"arch-map"` | `mc_mod_toolkit` `mode:"arch"` | 自动转发（需 `iUnderstandOriginality: true`） |
| 对 jar 调 `mc_mod_toolkit` `mode:"arch"` | `mc_mod_audit` `mode:"arch-map"` | 自动转发（需 `iOwnTheRights: true`） |
| 手写多步调用串起预检 / 反编译 / 审计 | `mc_mod_workspace` `mode:"pipeline"` + 内置预设或自定义 `workflow` | 新功能；旧预设 `audit-full` / `release-full` / `fix-loop` 不变 |
| `jarPath` / `compareWith` / `apply:false` / `dryRun:true` | `target` / `compareTarget` / `write:false`（`write` 是 `apply` 的反面） | **4.x 仍接受**；计划在 5.0.0 移除 |

## 2. 破坏性变更边界

v4.0.0 是主版本，但为了不破坏 v3.x 的调用方，本版**没有删除任何旧的参数别名**，只做了三件事：

1. **弃用文案改期**：所有 `jarPath` / `compareWith` / `apply` / `dryRun` 等别名从「v4.0.0 移除」改为「**4.x 期间继续接受，计划 5.0.0 移除**」。传入别名时报告 `notes` 里会出现 `… keeps working through 4.x and is scheduled for removal in 5.0.0.`。
2. **工具入口多了一个可选的 `meta` 字段**：只有发生路由转发时才出现（`meta.redirectedFrom`）。所有报告 schema 的 `additionalProperties` / 属性列表已声明该键，SARIF 导出忽略它。未发生转发的响应与 v3.1.0 **逐字段一致**。
3. **`workspace` 工具多了一个 action `route` 与 `pipeline` 的 `workflow` 形参**，`WORKSPACE_ACTIONS` 由 12 个变为 13 个；工具总数（7）与模式总数（105）不变。

除此之外没有改名、没有删模式、没有改既有模式的默认行为。

### 2.1 参数别名对照（4.x 仍接受）

| 规范名（v3.0.0+ 推荐） | 仍接受的旧别名 | 备注 |
| --- | --- | --- |
| `target` | `jarPath`、`root`、`sourceDir`、`path`（按工具/模式取用） | 两个别名同时给出不同值时报 `E_BAD_ARGUMENT` |
| `compareTarget` | `compareWith`、`compareJarPath`、`libraryDir`（以及 forward 的 `right`/`rightPath`） | 同上 |
| `write`（默认 `true`） | `apply`（等价于 `write: true`）、`dryRun`（`true` 等价于 `write: false`） | `write` 与 `dryRun` 矛盾时报 `E_BAD_ARGUMENT` |

`DEPRECATED_ALIAS_DESCRIPTION` 的文案已改为 `Deprecated since 3.0.0; still accepted through 4.x, prefer the canonical name. Scheduled for removal in 5.0.0.`

### 2.2 计划在 5.0.0 发生的变更（现在不用改，但要排期）

- 移除上表全部旧别名；届时调用方必须使用 `target` / `compareTarget` / `write`。
- 旧模式入口是否进一步收敛（`absorb` / `narrow` 项）留待 4.x 内的后续版本，按《v3 → v4 模式收敛对照表》逐步合并。

## 3. 意图路由层（Intent Routing）

新增只读路由器 `src/registry/intent.ts`，以及工具入口 `mc_mod_workspace` 的 `action: "route"`。

```jsonc
// 调用示例
{ "mode": "workspace", "action": "route", "text": "这个 jar 混淆很重，做一次安全审计", "target": "D:/mods/foo.jar" }
```

返回报告（`toolVersion`、`tool`、`ok`、`mode: "workspace"` 等信封字段照常）：

- `data.intent`：`jar-analysis | project-task | crash-triage | goal | general`
- `data.targetKind`：`jar | workspace | unknown`，`data.target` 为解析后的绝对路径或 `null`
- `data.recommended`：首选候选（可能为 `null`）
- `data.candidates[]`：最多 6 条 `{ tool, mode, ref, score, reasons[], inputKind, missingPreconditions[], suggestedArgs }`
- `data.missingPreconditions`：首选候选缺的前置条件（`iOwnTheRights: true`、`compareWith / compareTarget` 等）
- `data.tables[0]`：`Route candidates` 表

规则：

- **路由器从不伪造同意**：`suggestedArgs` 不会替你写 `iOwnTheRights: true` 或 `iUnderstandOriginality: true`，只会列进 `missingPreconditions`。
- `crash` 文本（`Exception` / `at pkg.Class(File.java:12)` 等）优先 `mc_mod_workspace/explain`，并给出 `suggestedArgs.error = <原文>`；`mc_mod_toolkit/logs` 与 `mc_mod_audit/locate` 作为次选。
- 文本里出现的 `.jar` 路径会被提取成 `target`；`target` 先按调用方 `cwd` 解析（支持 `~`）。
- 多步意图（含「安全审计 / 审计 / 迁移 / 检查依赖」等词）会把 `mc_mod_workspace/pipeline` 排进候选并带出 `preset`：jar 且提混淆/安全 → `security-audit`，其它 jar → `reverse-inspect`，源码目录 → `migration-check`。
- 没有任何命中时回落到 3 条常见入口；分数并列时按规则表声明顺序（不回退到字典序）。

### 3.1 配置开关与 system prompt

- 新配置项 `enableIntentRouting: boolean`，默认 `true`（`PluginConfig` / `DEFAULT_CONFIG` / schema 均已声明）。
- 为 `true` 时，`src/index.ts` 在 system prompt 追加一节 `tool:v4-intent-routing`（`order: 122`），内容为 `INTENT_ROUTING_PROMPT`：说明规范入口、如何调 `action:"route"`、如何用 `pipeline` 的 `workflow`、以及绝不伪造确认。
- 置为 `false`：不注入提示，`action:"route"` 抛 `E_INTENT_ROUTING_DISABLED`（hint 提示设置 `enableIntentRouting: true`）；其余工具与模式不受影响。

## 4. 声明式工作流引擎（DAG）

`mc_mod_workspace` `mode:"pipeline"` 在原有 3 个固定预设（`audit-full` / `release-full` / `fix-loop`）与 3 个自动探测预设（`reverse-inspect` / `migration-check` / `security-audit`）之外，接受调用方传入的 `workflow`（对象或 JSON 字符串），按声明式 DAG 执行。

### 4.1 `workflow` 形状

```jsonc
{
  "title": "preflight → decompile → bridge cleanup → compat",
  "accepts": ["jar", "workspace"],          // 可省，默认两者
  "stages": [
    { "id": "pre", "tool": "decompiler", "mode": "preflight", "needs": [], "onFailure": "abort" },
    { "id": "src", "tool": "decompiler", "mode": "decompile", "needs": ["pre"], "usesMapping": true,
      "when": "targetKind == \"jar\" && probe.obfuscation.needsMapping",
      "inputs": { "outputDir": "$stages.pre.data.outputDir" }, "onFailure": "degrade" },
    { "id": "clean", "tool": "bridge", "mode": "cleanup", "needs": ["src"],
      "when": "stages.src.ok", "inputs": { "sourceDir": "$stages.src.data.outputDir" } },
    { "id": "compat", "tool": "forward", "mode": "api-compat", "needs": ["clean"],
      "when": "stages.clean.ok", "onFailure": "skip",
      "inputs": { "root": "$stages.clean.data.outputDir", "compareWith": "$compareTarget" } }
  ]
}
```

- `id`：缺省等于 `mode`；必须唯一；最多 32 个阶段。
- `tool`：`decompiler | audit | forward | bridge`（新增 `bridge`，对应 `mc_mod_bridge` 的 6 个模式：`cleanup` / `search` / `guard` / `version-diff` / `extract-logic` / `semantic-diff`）。
- `mode`：必须是该工具注册表（`MODE_BY_REF`）里存在的模式名，否则 `E_BAD_ARGUMENT`。
- `needs`：依赖的阶段 id 列表；省略时**默认接上一个阶段**（写 `[]` 表示显式独立）；未知 id、自依赖、环都会在解析时拒绝。
- `when`：安全条件表达式（见 4.2）；省略即恒真。
- `onFailure`：`continue | skip | degrade | abort`，默认 `continue`（见 4.3）。
- `usesMapping`：把自动挂载好的映射参数注入该 decompiler 阶段。
- `usesForwardTarget`：把 `autoProbe` 得到的 `"<loader> <mcVersion>"` 注入 forward 阶段。仅当目标为 workspace 且组合在 `FORWARD_TARGETS` 中时注入；组合不受支持、`loader` / `mcVersion` 未解析或目标不是 workspace 时，该 forward 阶段**终止跳过并报 `PIPELINE_FORWARD_TARGET_UNSUPPORTED` warning**，不再静默回退到 forward 的默认 `neoforge 1.21.1`。未声明该标志的 forward 阶段仍按 `args.target` 或 forward 默认值执行；fixed 预设不做自动探测，不受影响。
- `args`：静态附加到阶段入参；`inputs`：动态入参（见 4.4）。
- `patchFromFindings`：内部用（`fix-loop` 的 `refactor-patch`），把至今为止非 info 的 findings 交给补丁阶段。
- 任一阶段来自 `decompiler` / `audit` ⇒ 整个工作流需要 `iOwnTheRights: true`；目标为 jar 而调用方未给 → 报告 `summary: "ownership not confirmed"` + finding `E_OWNERSHIP_NOT_CONFIRMED`，`data` 不产出。引擎从不伪造确认。

### 4.2 条件表达式（`src/workspace/conditions.ts`）

- 递归下降解析，**不使用 `eval` / `Function`**；支持 `||`、`&&`、`!`、`==`、`!=`、`>=`、`<=`、`>`、`<`、括号、字符串（单/双引号）、数字、`true/false/null` 与点路径（`probe.modId`、`stages.clean.ok`）。
- 缺失的路径是 `undefined`（falsy），不是错误；`== null` 为真。
- 语法错误在 `normalizeWorkflowDefinition` 解析期（或运行期求值）抛 `E_BAD_ARGUMENT`。
- 求值作用域（只读）：

```jsonc
{
  "target": "<绝对路径>", "targetKind": "jar|workspace|unknown",
  "probe": { /* publicProbe 结果或 null */ },
  "mapping": { /* 映射挂载状态或 null */ },
  "preset": "<preset 或 custom>",
  "stages": {
    "<stageId>": { "ok": true, "skipped": false, "degraded": false, "reason": null,
                   "summary": "…", "findings": [ /* ModuleFinding[] */ ], "findingCount": 0,
                   "data": { /* 该阶段报告 data */ } }
  }
}
```

### 4.3 执行顺序、失败策略与轨迹

- 阶段按稳定的 Kahn 拓扑序执行（同层保持声明顺序）；**结果数组 `data.stages` 仍按声明顺序**输出，每条 `stage` 字段为阶段 id。
- 失败（`ok !== true` 且非 skipped）时按 `onFailure`：
  - `continue`（默认）：照常记录失败，依赖它的阶段仍会执行；
  - `skip`：传递闭包上的所有下游阶段被跳过，原因是 `upstream stage "<id>" failed and asked to skip dependents (onFailure: "skip")`；无关分支照常跑；
  - `degrade`：该阶段标 `degraded: true`，追加 warning finding `PIPELINE_STAGE_DEGRADED`，下游继续（用不到它产物时由各自的 `inputs` 失败兜底）；
  - `abort`：尚未执行的阶段全部跳过，原因 `aborted after stage "<id>" failed (onFailure: "abort")`。
- 其它跳过原因（都不算失败）：目标种类不适用、模块/开关被禁用（audit/forward/bridge/deep/engineering）、`when` 为假（`condition not met: <expr>`）、动态入参解析不到（`unresolved input(s): <arg> ← $<ref>` + warning `PIPELINE_INPUT_UNAVAILABLE`）。
- `data.trace[]`：每条 `{ step, id, tool, mode, status: 'ran' | 'failed' | 'degraded' | 'skipped', ok, skipped, degraded, reason?, needs[], onFailure, when?, durationMs, summary, startedAt }`。`data.tables` 追加 `Execution trace` 表（仅自定义工作流）。
- 附加到 workspace 的报告 payload 含 `workflow: { id, title, custom }` 与 `trace`。
- 除 `trace` 外，`report.summary` 与旧预设计算方式一致：`<preset>: <ran>/<total> stage(s) ran[, N autofix hunk(s)][, mapping <source>][, N with issues][, attached to <slug>]`。

### 4.4 跨阶段传参

`inputs` 的值：

- 普通字面量原样传入；
- 以单个 `$` 开头的字符串按点路径在当前作用域里解析（`$probe.modId`、`$stages.<id>.data.<field>`、`$stages.<id>.findings`、`$compareTarget`、`$target`…）；
- 以 `$$` 开头表示转义的字面量（去掉一个 `$`）。
- 解析结果为 `undefined` 时**不运行该阶段**，而是跳过并给出 warning（不把半截参数传下去）。
- 解析出的值与该阶段的 `args`、`inputs` 合并后交给对应阶段执行器：`decompiler` → `executeDecompileTool`（`preflight` 复用探测时的报告；其余模式也可作为阶段，如 `decompile`、`structure`、`search`），`audit` → `auditStage`，`forward` → `forwardStage`，`bridge` → `bridgeStage`。

### 4.5 自动探测与映射挂载（沿用 v4.0.0-alpha.1）

- 自动探测的预设与自定义工作流（`probe: "auto"`）先跑 `autoProbe(target)`：识别 jar / 工程目录、loader、MC 版本（含 26.1+ 无混淆时代）、混淆状态与建议的映射来源。
- 混淆 jar 需要映射时，按 `mappingsPath`（file）→ `mappingsSource` → `probe.suggestedMappingSource ?? "mojang"` 顺序挂载；未挂载只给 `PIPELINE_MAPPING_UNAVAILABLE` warning，下游未映射照常执行。挂载成功给 `PIPELINE_MAPPING_MOUNTED` info，并把映射参数注入 `usesMapping: true` 的阶段。
- 探测失败（`PIPELINE_PROBE_FAILED`）、目标种类与 `accepts` 不符（`PIPELINE_PRESET_TARGET_KIND`）、缺版权确认（`E_OWNERSHIP_NOT_CONFIRMED`）都会提前返回且不产生 `data`。

## 5. 报告信封

- 顶层字段不变：`toolVersion`（4.1.0 起为 `4.1.0`）、`tool`、`ok`、`mode`、`summary`、`findings`、`data`、`nextSteps`、`notes`、`copyrightNotice`。
- 可选 `meta.redirectedFrom`，形状与判定见 [docs/design/v400-routing.md](design/v400-routing.md) §4。
- `mc_mod_workspace` 的 `reports` / SARIF 导出照常工作；`meta` 不参与 SARIF 映射。

## 6. 升级检查清单

- [ ] 把显式调用的旧模式改成上表的「推荐模式」（不改也会被转发，但报告 `mode` 会是目的地的模式名，依赖旧 `mode` 字段的下游需适配）。
- [ ] 依赖 `report.mode` 的脚本：转发后它是**目的地**的模式名，来源在 `meta.redirectedFrom.from`。
- [ ] 自定义 `pipeline` 调用方：确认 `README`/`docs/design/v400-workflow.md` 的 `workflow` 形状；`stages.<id>.data` 的字段取决于该阶段报告。
- [ ] 需要关掉意图提示的环境把 `enableIntentRouting` 设为 `false`。
- [ ] 计划在 5.0.0 前把所有 `jarPath` / `compareWith` / `apply` / `dryRun` 换为 `target` / `compareTarget` / `write`。

## 7. 验证

```bash
npm run build
node scripts/check-mode-registry.mjs     # 105 模式 / 32 集群 / 路由不变量
node test/v400-routing.mjs               # 78 项
node test/v400-workflow.mjs              # 28 项
node test/v400-features.mjs              # 36 项（条件、DAG、失败策略、意图路由、提示注入、别名契约）
npm test                                 # 全量
```
