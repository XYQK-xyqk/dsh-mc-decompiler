# v4.0.0-alpha.1 路由中间件（第 2 步）

> 对应第 1 步的《[v3 → v4 模式收敛对照表](v400-mode-convergence.md)》：第 1 步只做了 105 个模式的盘点与收敛建议，本文记录第 2 步落地的**统一入口路由校验**——目标类型不符（或调用已被收敛的旧模式）时自动转发到权威模式，并把出处写进响应的 `meta.redirectedFrom`。

## 1. 做了什么

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 路由表 | `src/registry/routes.ts` | 纯数据：`CONVERGENCE_REDIRECTS`（同层收敛转发：`redirect` 重定向 + `alias` 别名）、`KIND_COUNTERPARTS`（目标类型不符时的跨层对口）、`ROUTE_TARGET_MODULES`（各目的地工具的启用标志与禁用码）、`ROUTING_META_SCHEMA` 与 `RedirectProvenance` 类型 |
| 决策 | `src/registry/routing.ts` | 纯函数 `decideRouting(tool, rawArgs, options)`：识别主目标在磁盘上的真实类型，对照 `MODE_BY_REF` 里该模式声明的 `inputKind`，给出 `pass` / `redirect` / 抛错 |
| 包装 | `src/registry/middleware.ts` | `createRoutedTools(definitions)`：把 7 个工具包的 `execute` 包一层；命中转发时调用**目的地原始** `execute`（单跳，不递归），成功后 `annotateRoutedResult` 写入 `meta.redirectedFrom` 并在 `notes` 追加 `[routing] …` |
| 接线 | `src/index.ts` `apply()` | 7 个工具改为先收集 `{definition, label}`，再用 `createRoutedTools` 统一包装后逐个 `ctx.tools.register`；注册顺序、`effect` 标签不变 |
| 错误码 | `src/core/errors.ts` | 新增 `E_TARGET_KIND_MISMATCH` |
| 输出模式 | `src/common/module.ts`、`src/toolkit/render.ts`、`src/tool/render.ts`、`src/author/render.ts`、`src/common/envelope.ts` | 顶层新增可选 `meta`（`ROUTING_META_SCHEMA`），原有 `additionalProperties: false` 的 schema 不再拒绝带溯源的结果 |

原有的 `run*` / `execute*Tool` / `parse*` 函数和各自的 CLI 脚本**没有改动**，直接调用它们不走路由；只有经过 `apply()` 注册给模型的 7 个工具入口才走中间件。

## 2. 一次调用怎么被判定

```
rawArgs ──► mode（decompile 工具缺省 "decompile"）──► MODE_BY_REF
                 │ 查不到 / 参数不是对象 / 模式 inputKind === "both" ──► pass（原样交给原 execute）
                 ▼
          probePrimaryTarget(tool, mode, raw, cwd)   ← 每种工具/模式的主目标参数
                 │ 取不到字符串 / 路径不存在 / 不是目录也不是 .jar ──► pass（让原工具自己报错）
                 ▼
          detectTargetKind(abs)  目录 → workspace；.jar 文件 → jar；其它文件 → null
                 │
     kind === 声明的 inputKind ──► 查 CONVERGENCE_REDIRECTS ──► 命中则 redirect，否则 pass
                 │
     kind !== 声明的 inputKind ──► 先看同层收敛的目的地是否接受该 kind；
                                  再看 KIND_COUNTERPARTS（from + when 匹配）；
                                  都没有 → 抛 E_TARGET_KIND_MISMATCH
```

### 2.1 主目标探测表（`probePrimaryTarget`）

| 工具 | 模式 → 主目标参数 |
| --- | --- |
| `decompile_mc_mod_jar` | `search` → `outputDir`；`preview` → `previewPath ?? outputDir`；`diff`（`inputKind: both`，主目标接受源码树或 jar）/ `package` / `history` / `batch` / `batch-status` / `batch-control` → 不探测；其余 → `target / jarPath / root / sourceDir` 中第一个非空字符串 |
| `mc_mod_audit` | `target / jarPath / root / sourceDir` |
| `mc_mod_forward` | `root` |
| `mc_mod_toolkit` | `logs` → `logPath`；`changelog` → `left / leftPath`，再看 `root`；其余 → `root` |
| `mc_mod_bridge` | `cleanup` / `version-diff` / `extract-logic` / `semantic-diff` → `sourceDir`；`search` → `sourceDir` 否则 `target / root`；其余 → `target / root` |
| `mc_mod_workspace` | `workspace` → `root`；`explain` → `path`；其余不探测 |
| `author_mc_mod_code` | 从不探测（没有文件系统目标） |

说明：
- 只看**主目标**。次要目标（如 `compareJarPath`、`libraryDir`、`compareTarget`）的类型不在中间件里判断，交给目的地解析器。
- `both` 模式（`decompile/diff`、`decompile/package`、`workspace/pipeline`、`forward/api-compat`）不探测、不因类型不符而拒绝。
- 路径先按调用方的 `cwd` 展开（`~` 与相对路径），支持测试注入 `detectKind`。
- 无目标模式（`history`、`batch-status`、`batch-control`、`context`、`reports`、`checkpoint`）不会触发类型校验。

## 3. 路由表

### 3.1 同层收敛转发（`convergence-redirect` / `convergence-alias`）

调用方对**类型正确**的主目标调用了收敛表里处置为 `redirect` 或 `alias` 的旧模式时生效。`redirect` 的来源本来就被这些模式要求携带 `iOwnTheRights: true`；`alias` 只有在调用方已带 `iOwnTheRights: true` 时才转发，否则保持原工具执行（旧行为与旧报错不变）。中间件原样传下去，不补、不改。

| v3 调用 | v4 去向 | 依据集群 | 参数对齐（旧名 → 新名） | 备注 |
| --- | --- | --- | --- | --- |
| `decompile_mc_mod_jar/risks` | `mc_mod_audit/risk-report` | `jar-risk` | 无 | `risk-report` 复用同一套 `scanRisks`，再叠加加密与混淆评级；`writeReport` 等原始参数原样带过去 |
| `decompile_mc_mod_jar/strings` | `mc_mod_audit/strings` | `strings` | `minLength` → `minStringLength` | `minLength` 从转发后的参数里删除，在 `droppedArgs` 里可查；数值类参数同样参与对齐（`minLength: 3` 会被搬到 `minStringLength: 3`） |
| `mc_mod_bridge/version-diff`（目标是源码树） | `mc_mod_forward/api-compat` | `api-surface` | `sourceDir` → `compareWith`；`libraryDir / compareTarget / root / target` → `root` | `sourceDir`（旧树）变成 `compareWith`（旧侧），`libraryDir`（新树）变成 `root`（新侧）；`sourceDir`、`libraryDir`、`compareWith`、`compareTarget`、`compareJarPath`、`root`、`target` 从转发参数里清掉后重新按目的地参数名写入 |
| `mc_mod_toolkit/changelog` | `decompile_mc_mod_jar/diff` | `source-diff` | `left / leftPath` → `target`；`right / rightPath` → `compareTarget` | 收敛**别名**（`convergence-alias`）。`diff` 模式现在接受源码目录作为主目标 `target`（不再过 jar 门，报告不含 `jar` / `loader` / `metadata`），两份源码树直接走 diff 引擎；`title` / `version` 等只属于 toolkit 的参数被丢弃并列在 `droppedArgs`。调用方需已带 `iOwnTheRights: true`；未带时 `changelog` 照旧在 `mc_mod_toolkit` 内执行 |

### 3.2 目标类型不符时的跨层对口（`input-kind-mismatch`）

主目标在磁盘上的真实类型与模式声明的 `inputKind` 冲突，且存在**同一问题在另一层的权威模式**时生效。目前共 3 条：

| v3 调用 | 实际目标 | v4 去向 | 依据集群 | 参数对齐（旧名 → 新名） | 调用方必须已给出 |
| --- | --- | --- | --- | --- | --- |
| `mc_mod_audit/arch-map` | 目录（`workspace`） | `mc_mod_toolkit/arch` | `architecture` | `target / jarPath / root / sourceDir` → `root`；其余比较类参数丢弃 | `iUnderstandOriginality: true`（toolkit 解析器的原创确认）以及 `iOwnTheRights: true`（审计解析器本身要求） |
| `mc_mod_toolkit/arch` | `.jar`（`jar`） | `mc_mod_audit/arch-map` | `architecture` | `root` → `target` | `iOwnTheRights: true` |
| `mc_mod_bridge/version-diff` | `.jar`（`jar`） | `mc_mod_audit/bytecode-diff` | `compiled-diff` | `sourceDir` → `compareJarPath`（旧 jar）；`libraryDir / compareTarget / root / target` → `target`（新 jar） | `iOwnTheRights: true` |

`architecture` 集群本身不设单一权威（`authority === null`）：`arch-map` 是字节码侧的对口，`arch` 是源码树侧的对口，两侧各自保留。`version-diff` 收到 jar 时先去 `bytecode-diff`（编译产物差异），收到源码树时去 `api-compat`（同一集群 `api-surface` 的权威）。

### 3.3 为什么其它模式不自动转发

- **`alias` 已全部接入，只剩 `absorb` / `narrow` 未转发。** `mc_mod_toolkit/changelog` → `decompile_mc_mod_jar/diff` 是唯一一条`convergence-alias`（见 3.1）：`diff` 的 jar 门已放开到「主目标是源码目录也可以」，`left` 作左树、`right` 作右树；没有 `iOwnTheRights: true` 时仍留在原工具内执行。
- `decompile_mc_mod_jar/uml`（`absorb`）、`mc_mod_audit/constants`（`absorb`）及其它 `narrow` 处置：先做能力合并/引擎统一（第 3 步及以后），不在这一步转发。
- `authority === null` 的集群（`architecture`、`class-inspection`、`dependency-info`、`rename`、`migration`、`gradle-scaffold`）只记录边界，不设转发。

## 4. 溯源：`meta.redirectedFrom`

命中转发的响应在顶层多出 `meta`（未命中的调用没有这个键）：

```jsonc
{
  "ok": true,
  "mode": "arch",
  "notes": ["…原有 notes…", "[routing] mc_mod_audit/arch-map was routed to mc_mod_toolkit/arch (input-kind-mismatch; cluster architecture). Origin is recorded in meta.redirectedFrom."],
  "meta": {
    "redirectedFrom": {
      "from": "mc_mod_audit/arch-map",        // 调用方要的 tool/mode
      "to": "mc_mod_toolkit/arch",            // 实际执行并产出这份报告的 tool/mode；顶层 mode 也是它
      "reason": "input-kind-mismatch",        // input-kind-mismatch | convergence-redirect | convergence-alias
      "cluster": "architecture",              // 收敛表里的集群 id
      "targetKind": "workspace",              // 主目标在磁盘上的真实类型
      "declaredInputKind": "jar",             // 调用方模式声明的 inputKind
      "parameterAlignment": [                  // 被改名的参数，按应用顺序
        { "from": "jarPath", "to": "root" }
      ],
      "droppedArgs": ["jarPath"],             // 入参里有、转发后没有保留的键
      "note": "…路由表里的说明文字…"
    }
  }
}
```

- 顶层 `toolVersion` / `mode` 等字段由目的地工具自己产出，中间件只做浅拷贝并追加 `notes` 一行、写 `meta`；不修改 `findings` / `data`。
- 非对象结果（`null`、数组、字符串）原样返回；已有 `notes` 数组时追加而不是覆盖，已有 `meta` 的其它键保留。
- 单跳：中间件调的是目的地工具的**原始** `execute`，不会再次进入路由决策。

## 5. 同意与门禁（不替调用方表态）

- 中间件**从不**补写 `iOwnTheRights: true` 或 `iUnderstandOriginality: true`。
- 跨层对口需要确认而调用方没给：抛 `E_TARGET_KIND_MISMATCH`，消息说明「`from` 期望什么类型、实际 `参数名` 指向什么类型、路径是什么」，hint 点名对口模式与需要补的标志（`iOwnTheRights: true` / `iUnderstandOriginality: true`）。`detail` 里带 `{tool, mode, expected, actual, arg, path, counterpart}`。
- 同层收敛规则若标注了 `requiresOwnershipConfirmation` 而调用方未确认：**不转发**，回落到原工具自己的解析路径（保持旧行为与旧报错）。
- 类型不符且**没有**对口模式：抛 `E_TARGET_KIND_MISMATCH`，hint 说明把正确类型作为哪个参数传入，并说明这一对没有自动对口。例：`mc_mod_audit/bytecode-diff` 收到两个源码目录（没有可用的源码侧落点）、`mc_mod_audit/reflection` 收到源码目录、`mc_mod_bridge/guard` 收到 jar。
- 目的地模块在当前 profile 未注册：抛目的地自己的禁用码并提示启用标志——`mc_mod_audit` → `E_AUDIT_DISABLED` / `enableAudit`，`mc_mod_toolkit` → `E_TOOLKIT_DISABLED` / `enableToolkit`，`mc_mod_forward` → `E_FORWARD_DISABLED` / `enableForward`，`mc_mod_bridge` → `E_BRIDGE_DISABLED` / `enableBridge`，`mc_mod_workspace` → `E_WORKSPACE_DISABLED` / `enableWorkspace`，`author_mc_mod_code` → `E_AUTHORING_DISABLED` / `enableAuthoring`；`decompile_mc_mod_jar` 始终注册（标志位为 `null`，码 `E_INTERNAL`）。
- 目标路径不存在或不是 `.jar`/目录：中间件不表态，交给目的地解析器自己的报错（例如 decompile 的 `E_JAR_NOT_A_FILE`）。

## 6. 校验方式

```bash
npm run build                              # tsc → lib/
node scripts/check-mode-registry.mjs       # 105 模式 + 32 集群 + 路由表不变量
node test/v400-routing.mjs                 # 路由中间件专项测试（78 条）
npm test                                   # 全量回归（已把 v400-routing.mjs 接在 maintenance 之后、load 之前）
```

`scripts/check-mode-registry.mjs` 对路由表额外断言：`from` / `to` 都必须在 `MODE_BY_REF` 里；不得自转发；同层收敛的目的地 `inputKind` 必须接受来源类型、对应集群的 `authority` 等于目的地且该模式在集群里的处置是 `redirect` / `alias`；跨层对口必须是一个真实的类型冲突且目的地接受 `when`；`requiresOwnershipConfirmation` 只能出现在去向是 `decompile_mc_mod_jar` / `mc_mod_audit` 的规则上，`requiresOriginalityConfirmation` 只能出现在去向是 `mc_mod_toolkit` 的规则上；每个目的地工具都要在 `ROUTE_TARGET_MODULES` 里有条目；`CONVERGENCE_REDIRECTS` 的目的地不得再是收敛重定向的来源（无链）。

`scripts/gen-mode-convergence.mjs` 会从编译产物重新渲染 `docs/design/v400-mode-convergence.md`（第 5 节即本文所述已实现的 4 + 3 条路由与未转发的说明）：

```bash
npm run build && node scripts/gen-mode-convergence.mjs
```

## 7. v4.0.0 正式版增补：意图路由层

第 2 步落地的是「参数已经写出、但目标类型不符 / 命中已收敛旧模式」时的被动转发。v4.0.0 正式版在其上补了一层**主动意图路由**，入口是 `mc_mod_workspace` 的第 13 个 action `route`（mode 仍为 `workspace`，模式注册表不变）。

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 意图路由 | `src/registry/intent.ts` | `routeIntent({ text?, target?, cwd? })`：约 44 条关键词/崩溃栈规则打分，目标 kind 加成 / 扣分，最多返回 6 个候选 `candidates`（`tool`/`mode`/`ref`/`score`/`reasons`/`inputKind`/`missingPreconditions`/`suggestedArgs`）、`recommended`、`missingPreconditions`、`nextSteps`；`INTENT_ROUTING_PROMPT` 是给模型的用法说明 |
| 工具动作 | `src/workspace/run.ts` | `runIntentRoute()`：`action="route"` 需要 `text`（目标描述）与/或 `target`（jar / 工程路径）；报告 `data.intent/targetKind/target/recommended/candidates/missingPreconditions/tables[Route candidates]` 与 `INTENT_ROUTED` / `INTENT_NO_MATCH` finding |
| 配置与提示词 | `src/config.ts`、`src/index.ts` | `enableIntentRouting`（默认 `true`）：为真时 `apply()` 注册 system prompt 段 `tool:v4-intent-routing`（order `122`，位于 7 个工具段 115–121 之后）；为假时不注册该段，且 `action="route"` 抛 `E_INTENT_ROUTING_DISABLED` |

- **建议不代填同意标志**：`suggestedArgs` 只会给出 `mode`、`target` / `root`、`error` 或 `preset`，绝不写 `iOwnTheRights: true` / `iUnderstandOriginality: true`；缺少的前置条件单独列在 `missingPreconditions`。
- **典型建议**：崩溃日志/异常栈 → `mc_mod_workspace/explain`（并回填 `error`）；混淆或安全审计类 JAR 目标 → `mc_mod_workspace/pipeline` + `preset:"security-audit"`；其它 JAR → `reverse-inspect`；工程目录上的迁移/兼容检查 → `migration-check`；`author_mc_mod_code/*`、`mc_mod_toolkit/*`、`mc_mod_forward/*`、`mc_mod_bridge/*` 的候选也来自同一张规则表。
- **与中间件的关系**：意图路由只给建议（`recommended` + `suggestedArgs`），不隐藏地执行任何工具；真正调用仍走第 2 步的 `createRoutedTools` 包装，命中路由时照常写 `meta.redirectedFrom`。
- **验证**：`test/v400-features.mjs` `[2]` 覆盖条件求值器、`[3]` 覆盖 `routeIntent` 的候选排序/建议/缺条件/不代填同意标志、`[4]` 覆盖 `action="route"` 的报告形状与禁用错误、`[6]` 覆盖配置开关与 prompt 段注册；共 36 项。
- **v4.2.0 意图打分与前提检查修正**：`routeIntent` 在关键词规则之外识别反混淆/反编译/逆向/字符串查看等意图：强反向意图（反混淆、去混淆、逆向、字符串查看，以及带混淆/字符串上下文或非大纲类的纯反编译）把 `mc_mod_workspace/pipeline` 提到 0.88 并建议 `preset:"reverse-inspect"`；仅询问类结构大纲时仍让 `decompile_mc_mod_jar/decompile` 排第一且保留 reverse-inspect 备选。短迁移/升级/跨版本/port 目标在 workspace 上把 pipeline 提到 0.88、`preset:"migration-check"`，只有明确说“语义迁移 / semantic-migrate”时才让 `mc_mod_forward/semantic-migrate` 保持第一。安全审计目标仍推荐 `security-audit`（0.84）。`preconditionsFor` 改为接收 `hasTarget`：已提供有效 jar/工程目录时不再报缺 `target`，只在确实缺失时提示；jar 管线仍列出 `iOwnTheRights` 且不代填。`test/v420-route.mjs` 以 10 项中英文用例覆盖以上场景。

## 8. 真实 DSH 验收（0.3.0-rc.2）与 schema 约束

真实 DSH 的工具注册表在 `@deepseek-ai/dsh-tools` 的 `assertSupportedJsonSchema` 里校验每个工具的 `parameters` 与 `output.schema`，只接受 JSON Schema 的一个严格子集：**`type` 必须是单一字符串**（`string/number/integer/boolean/null/object/array`），可空值只能写成 `oneOf`，且 `oneOf` 旁不能再带 `properties/required/additionalProperties/items/enum/const`。此前 `ROUTING_META_SCHEMA.properties.redirectedFrom.properties.targetKind` 写成 `type: ["string", "null"]`，在 DSH 0.3.0-rc.2 下注册直接抛 `JsonSchemaError: … targetKind.type must be a single type string (type arrays are not supported)`，整条插件 entry 不激活；单元测试直接调用编译产物、不经过 DSH 注册表，所以全绿也没发现。现已改成：

```ts
targetKind: {
  description: 'The detected target kind, or null when the target could not be classified.',
  oneOf: [{ type: 'string', enum: ['jar', 'workspace'] }, { type: 'null' }],
}
```

`test/v400-routing.mjs` `[13]` 新增 2 项回归：递归扫描 7 个工具的参数 / 输出 schema 与四份报告 schema，不允许任何 `type` 数组；并断言 `targetKind` 保持两分支 `oneOf` 可空结构。真实 headless 验收（隔离 profile `headless`，`link:` 本仓库，`MC_WORKSPACE_HOME` 指向临时目录）结果：

- 启动无 `entry did not activate` 警告，7 个工具均可调用。
- 系统提示可见：新会话零工具调用下模型原样复述 `v4.0.0 routing guide` 的 6 个预设、`action="route"`、`meta.redirectedFrom`、`needs/when/onFailure/inputs` 与两条 consent 禁令。
- `action="route"`：`demo-fabric.jar` + 许可证问题 → `mc_mod_audit/license-audit`（0.77，缺 `iOwnTheRights: true`，2 个候选）；临时工程目录 + 迁移到 NeoForge 1.21.1 → `mc_mod_workspace/pipeline`（`preset:"migration-check"`，0.88，已无 target 缺失误报；v4.0.0 当时为 `semantic-migrate` 0.65，v4.2.0 修正）；两者均 `ok` 且无顶层 `meta`。
- 自定义 DAG `perf-check → dep-check → recipe-check → never-jar`（`needs` 显式、两处 `when`）在真实会话一次调用 `mc_mod_workspace` 跑通：`custom: 3/4 stage(s) ran`，`never-jar` 跳过原因 `condition not met: targetKind == 'jar'`，`Execution trace` 表 4 行状态 `ran/ran/ran/skipped`，`autoProbe` 识别 `workspace / fabric / 1.21.1 / demo_proj`。
