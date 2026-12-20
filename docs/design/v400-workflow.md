# v4.0.0-alpha.1 第 3 步：autoProbe 与声明式 pipeline 工作流

对应需求（v4.0.0-alpha.1 第 3 步）：

- 实现 `autoProbe(target)`：识别目标路径是 JAR 还是工程目录、MC 版本（兼容 26.1+ 无混淆）、Loader 类型及混淆状态。
- 内置 3 条开箱即用的标准流水线：`reverse-inspect`、`migration-check`、`security-audit`；检测到混淆 JAR 时先自动挂载可用映射表，再执行下游分析。

改动范围：`src/workspace/`（模式名仍是 `pipeline`，模式注册表 `src/registry/modes.ts` 不变；第 2 步的路由中间件对 `pipeline` 原样透传）。

## 1. 新增/修改的文件

| 文件 | 说明 |
| --- | --- |
| `src/workspace/autoprobe.ts`（新） | `autoProbe()` 探测实现、`publicProbe()` 输出裁剪、探测相关类型 |
| `src/workspace/workflows.ts`（新） | 声明式工作流 DSL 与 6 条内置工作流（3 条旧 + 3 条新） |
| `src/workspace/pipeline.ts`（重写为通用引擎） | 按 `WORKFLOWS` 执行；`mountMapping()` 负责映射挂载；新增 `Probe` / `Mapping` 输出 |
| `src/workspace/schema.ts`、`index.ts`、`types.ts`、`run.ts` | 新预设枚举与参数、上下文透传（`deepEnabled` / `engineeringEnabled` / `config` / `pluginRoot`）、描述更新、`pluginRoot` 传给 workspace 工具 |
| `src/index.ts` | `makeWorkspaceTool(config, process.cwd(), pluginRoot)` |
| `test/v400-workflow.mjs`（新） | 28 项测试 |
| `package.json` | 新增 `features-v400-workflow` 脚本，并把测试挂进 `npm test` 链 |

## 2. `autoProbe(target, options?)`

```ts
autoProbe(target: string, options?: { cwd?: string; signal?: AbortSignal; mcVersion?: string; loader?: string }): Promise<AutoProbeResult>
```

`target` 相对路径按 `options.cwd` 解析（支持 `~`）。既不是目录也不是 `.jar` 文件时抛 `E_BAD_ARGUMENT`（消息 `autoProbe: <target> is neither a .jar file nor a project directory (...)`）。

### 2.1 返回结构（`AutoProbeResult`）

| 字段 | 含义 |
| --- | --- |
| `target` | 绝对路径 |
| `kind` | `'jar' \| 'workspace'` |
| `loader` | `fabric / quilt / forge / neoforge`，未识别为 `null` |
| `loaders` | 多加载器工程的完整 loader 列表（按发现顺序去重，`loader` 为首个）；单加载器工程为单元素列表 |
| `loaderConfidence` | 仅 jar：`detectLoader` 的置信度 |
| `mcVersion` / `mcVersionSource` | 版本与来源：`metadata`（`fabric.mod.json` / `mods.toml` 声明的版本）\| `candidates`（manifest 等候选）\| `gradle.properties`（工程目录）\| `override`（调用方传入）\| `null` |
| `mcVersionCandidates` | 仅 jar：所有候选版本 |
| `modId` / `modName` | 来自元数据 / 工程配置 |
| `obfuscation` | `ProbeObfuscation`，见下 |
| `suggestedMappingSource` | 需要映射时的建议来源：`forge/neoforge → srg`，`fabric/quilt → yarn`，其余 `mojang`；不需要映射时为 `null` |
| `evidence` | 人类可读的判定依据行（loader、版本来源、混淆信号等） |
| `preflight` | 内部字段：jar 的完整 `PreflightReport`，供 `preflight` 阶段复用，不进入报告回包（`publicProbe()` 会剥离） |

`ProbeObfuscation`：`status`（`clean | lightly-obfuscated | heavily-obfuscated | protected | unobfuscated-era | not-applicable`）、`nativeEra`、`score?`、`signals[]`、`needsMapping`。

### 2.2 探测规则

- **工程目录**：`inspectProjectMetadata(root)`（`detectFlavor` / `detectModId` 复用同一实现）读取 `src/main/resources` 与 `src/client/resources` 下的 `META-INF/{neoforge.mods.toml,mods.toml}`、`fabric.mod.json`、`quilt.mod.json`，以及根目录的 `gradle.properties` / `build.gradle(.kts)`；`modId` 可从 Fabric / Quilt 元数据取得。多加载器根目录解析 `settings.gradle(.kts)` 的 `include`（含 `projectDir` 重定向）并 BFS 发现 `subprojects/` 等子模块（如 `common` / `fabric` / `forge` / `neoforge`），聚合去重后的 `loaders` 列表；`mcVersion` 优先取根 `gradle.properties`（`minecraft_version / mc_version / minecraftVersion`），再取子模块 `gradle.properties`、最后从元数据约束里选最精确值。`mcVersionSource` 为 `gradle.properties` / `metadata` / `override`（或 `null`）。目录没有混淆概念：`status = 'not-applicable'`、`needsMapping = false`；`nativeEra = mcVersion != null && mcVersion >= 26.1`（只作为时代提示）。
- **JAR**：`hashFile → ZipArchive.open → summarizeJar → detectLoader → readModMetadata → extractMixins → scanPreflight`，混淆判定沿用 `scanPreflight` 的 `obfuscation` 评估（全量类名的短名占比、intermediary `class_12345`、单字符类名、缺失 `SourceFile`、商业保护器标记）。`mcVersion` 由 `src/core/minecraft-version.ts` 从 JAR 内全部 loader 元数据、`MANIFEST.MF` 的 Minecraft 属性与 `Implementation-Title`/`Implementation-Version`、打包的 `gradle.properties` / Maven `pom.properties` 收集并比较证据强度选出最精确值（精确版本优先，窄区间如 `[1.20,1.20.2)` 推断补丁版本 `1.20.1`，占位符 `${…}` 跳过），不再只取声明字符串里的第一个版本；`evidence` 记录所选值、来源与原始约束。名字分数落在 0.10–0.25 边界且判 `clean` 时，`scanPreflight` 会用 `obfuscation-pipeline` 的加权层模型做二次校验：`moderate` 及以上升为需映射（`pipeline` 摘要写入 `obfuscation.pipeline`），只有 `light` 单层（如 `synthetic-noise`）时保持 `clean`，避免把洁净模组误判为需映射。
- **26.1+ 无混淆**：当 `obfuscation.native === true`（≥4 个采样类、≥3 个可读的 `net/minecraft/...` 类、无短名/中介名）时，`status = 'unobfuscated-era'`、`nativeEra = true`、`needsMapping = false`、`suggestedMappingSource = null`——不加载任何映射表。
- **需要映射**：非 `clean` 且非 `native` 的 jar 记 `needsMapping = true` 并给出 `suggestedMappingSource`。
- **调用方覆盖**：`options.mcVersion` / `options.loader` 优先于探测结果，`mcVersionSource = 'override'`。

## 3. 声明式工作流 DSL（`src/workspace/workflows.ts`）

```ts
interface WorkflowStageSpec {
  id?: string                          // 默认等于 mode
  tool: 'decompiler' | 'audit' | 'forward'
  mode: string                         // 必须是该工具注册表里的模式名
  targets?: readonly ('jar' | 'workspace')[]
  deep?: boolean                       // 需要 enableDeepAnalysis
  usesMapping?: boolean                // 注入已挂载的映射参数
  usesForwardTarget?: boolean          // 注入探测得到的 forward target（如 "fabric 1.21.1"）；不支持/未解析时跳过并告警，不回退默认值
  patchFromFindings?: boolean          // fix-loop：把已有 findings 交给 refactor-patch
  args?: Readonly<Record<string, unknown>>
}

interface WorkflowDefinition {
  id: PipelinePreset
  title: string
  description: string
  accepts: readonly ('jar' | 'workspace')[]
  probe: 'auto' | 'fixed'
  requiresOwnership: boolean
  stages: readonly WorkflowStageSpec[]
}
```

导出：`PIPELINE_PRESETS`（6 个）、`AUTO_PROBED_PRESETS`（3 个新预设）、`WORKFLOWS`、`workflowFor(preset)`、`presetsForKind(kind)`。

### 3.1 内置工作流

| 预设 | 接受 | 探测 | 需要 `iOwnTheRights` | 阶段链 |
| --- | --- | --- | --- | --- |
| `audit-full`（旧） | jar | fixed | 是 | preflight → obfuscation-pipeline → risk-report → license-audit |
| `release-full`（旧） | project | fixed | 否 | dependency-check → recipe-audit → cross-platform-precheck → release-check |
| `fix-loop`（旧） | project | fixed | 否 | cross-platform-precheck → recipe-audit → perf-scan → refactor-patch（autofix，消费前面阶段的 findings） |
| `reverse-inspect`（新） | jar | auto | 是 | preflight → obfuscation-pipeline → **decompile**（`usesMapping`）→ strings |
| `migration-check`（新） | project | auto | 否 | dependency-check → recipe-audit → semantic-migrate → cross-platform-precheck（后三个 `usesForwardTarget`） |
| `security-audit`（新） | jar | auto | 是 | preflight → obfuscation-pipeline → risk-report → strings → **taint-flow**（`deep: true`）→ license-audit |

说明：`semantic-migrate` 不在 `ENGINEERING_MODES`（`forward/types.ts`）里，只有 `cross-platform-precheck` 受 `enableEngineering` 门控；`taint-flow` 受 `enableDeepAnalysis` 门控。依赖 forward target 的内置阶段都声明了 `usesForwardTarget`：`migration-check` 为 `recipe-audit` / `semantic-migrate` / `cross-platform-precheck`，`release-full` 为 `recipe-audit` / `cross-platform-precheck` / `release-check`，`fix-loop` 为 `cross-platform-precheck` / `recipe-audit`。自动探测的 workspace 若 `loader` / `mcVersion` 未解析或组合不在 `FORWARD_TARGETS`，这些 forward 阶段**不会调用 forward 回退到默认 `neoforge 1.21.1`**，而是终止跳过（`skipped: true, skipTerminal: true`）并报 `PIPELINE_FORWARD_TARGET_UNSUPPORTED` warning，reason 写明探测值/缺失项与未回退默认值；fixed 预设不做自动探测，不受影响。未声明 `usesForwardTarget` 的 forward 阶段仍使用 `args.target` 或 forward 自身默认值。

## 4. `pipeline` 执行流程与映射挂载

`runPipeline(args, context)`，`context` 扩展为：`{ signal?, auditEnabled, forwardEnabled, deepEnabled?, engineeringEnabled?, config?, pluginRoot? }`。

1. **目标解析**：旧预设保持原样（`audit-full` 用 `jarPath`；其余用 `root ?? cwd`）；新预设用 `args.target ?? args.jarPath ?? args.root`（schema 已保证非空）。
2. **探测**（仅新预设）：`autoProbe(target, { cwd, signal, mcVersion, loader })`。失败 → finding `PIPELINE_PROBE_FAILED`，`summary = 'probe failed'`，直接返回，不跑任何阶段。
3. **目标种类校验**：`probe.kind` 不在 `definition.accepts` → finding `PIPELINE_PRESET_TARGET_KIND`（消息写明该预设接受什么、目标实际是什么，suggestion 列出同 kind 可用的预设），`summary = 'target kind mismatch'`，不跑阶段。
4. **版权确认**：`requiresOwnership && kind === 'jar'` 且 `iOwnTheRights !== true` → finding `E_OWNERSHIP_NOT_CONFIRMED`，`summary = 'ownership not confirmed'`，不跑阶段（引擎从不伪造确认）。
5. **映射表自动挂载**（`mountMapping(probe, args, context)`，仅 `probe.kind === 'jar'` 且 `probe.obfuscation.needsMapping === true`）：

   | 情形 | 行为 |
   | --- | --- |
   | 提供 `mappingsPath` | `mappingsSource = 'file'`，路径按 `cwd` 解析（覆盖 `mappingsSource`） |
   | 提供 `mappingsSource`（非空且非 `auto`） | 使用该来源 |
   | 其余 | 用 `probe.suggestedMappingSource ?? 'mojang'` |
   | 版本 | `args.mcVersion ?? probe.mcVersion`；远程来源缺版本 → 不尝试，`reason = 'Minecraft version is unknown; pass mcVersion or mappingsPath'` |
   | `source === 'file'` 但无 `mappingsPath` | 不尝试，`reason = 'mappingsSource "file" needs mappingsPath'` |
   | 否则 | `loadMappings({ source, mcVersion, path?, cacheDir, cacheMaxAgeDays, cacheMaxBytes, signal })`（缓存配置来自 `PluginConfig`） |

   挂载结果 `data.mapping`：`{ needed, attempted, mounted, source?, format?, mcVersion?, origin?, stats?, reason?, error? }`。

   - 挂载成功 → info finding `PIPELINE_MAPPING_MOUNTED`；带 `usesMapping: true` 的阶段（`reverse-inspect` 的 `decompile`）收到 `{ mappingsSource: source === 'file' ? 'file' : source, mappingsPath?, mcVersion }`，走 `executeDecompileTool` 的常规映射加载/重映射路径。
   - 需要映射但未挂载 → warning finding `PIPELINE_MAPPING_UNAVAILABLE`（带原因/错误与「传 `mappingsPath` 或 `mcVersion`」建议）；下游阶段照常运行（未映射）。
   - 不需要映射（`clean` / `unobfuscated-era` 或目录）→ `mapping` 为 `{ needed: false, ... }` 或省略，不产生映射类 finding。
6. **阶段循环**：按 `targets` 过滤；以下情况记 `skippedStage`（`ok: true, skipped: true`，不视为失败，并写入 notes `Stage <id> did not run: <reason>`）：
   - audit 阶段且 `auditEnabled === false`；
   - forward 阶段且 `forwardEnabled === false`；
   - `isEngineeringMode(mode)` 且 `engineeringEnabled === false`（如 `cross-platform-precheck`）；
   - `deep === true` 且 `deepEnabled !== true`（如 `taint-flow`）。
   阶段异常由 `guardStage` 捕获为 `ok: false` + `PIPELINE_STAGE_FAILED`。
7. **结果**：合并 findings（加 `[<stage>] ` 前缀）、附加到活动/命名 workspace（`pipeline-<preset>-<stamp>.json`；`write: false` 时只标记 dryRun）。

### 4.1 返回结构

`report.summary`：`<preset>: <ran>/<total> stage(s) ran[ , mapping <source>][ , attached to <slug>]`。

`report.data`：

- `preset`、`target`（绝对路径）、`probe?`（`publicProbe()` 结果，未探测时无）、`mapping?`（仅 jar 预设出现）、`workflow`（`{ id, title, probe, accepts, stages: [{ id, tool, mode, deep?, usesMapping?, usesForwardTarget? }] }`）
- `stages[]`：`{ stage, tool, mode, ok, skipped?, summary, findings: number, durationMs }`
- `attached`、`highlights[]`
- `tables[]`：`Stages` 恒在首位；存在探测时追加 `Probe` 表；挂载状态需要关注时追加 `Mapping` 表

`report.notes` 首行：`autoProbe: <target> is a jar|a project directory — loader <x|unknown>, Minecraft <y|unknown>, obfuscation <status>.`，随后是映射（已挂载/未挂载原因）与旧预设原有注释。

## 5. 兼容性

- 旧预设 `audit-full` / `release-full` / `fix-loop`：目标解析、阶段顺序、summary 公式、`data.preset/target/stages/attached/tables` 全部不变；`features-v170.mjs`、`features-v200.mjs`、`features-v2350.mjs` 全绿。
- 模式注册表与第 2 步路由中间件：`mc_mod_workspace/pipeline` 的 `inputKind` 仍为 `both`，路由表不变。
- `mock`/解析层：新预设不要求 `iOwnTheRights`（由引擎按目标 kind 在运行时报 `E_OWNERSHIP_NOT_CONFIRMED`），旧 `audit-full` 的解析期强制校验保留。

## 6. 验证

```text
npm run build                              # 通过
node scripts/check-mode-registry.mjs       # mode registry ok: 105 modes ...; routing ok: 3 convergence routes, 3 kind counterparts
node test/v400-workflow.mjs                # v4.0.0 workflow: 28 passed, 0 failed
node test/v400-routing.mjs                 # v4.0.0 routing: 62 passed, 0 failed
npm test                                   # 全量
```

## 7. v4.0.0 正式版增补：DAG 编排、失败策略与执行轨迹

第 3 步的 `stages` 是**有序线性列表**；v4.0.0 把它扩成声明式 DAG，同时保留全部内置预设的原阶段顺序与输出形状。

### 7.1 自定义 `workflow`

- `pipeline` 新增 `workflow` 参数（对象或 JSON 字符串），经 `normalizeWorkflowDefinition()` 规范化：非空 `stages` 数组、最多 `MAX_WORKFLOW_STAGES = 32` 步；每步 `{ id?, tool, mode, needs?, when?, onFailure?, targets?, deep?, usesMapping?, usesForwardTarget?, patchFromFindings?, args?, inputs? }`。
- `tool` 取值扩为 `decompiler | audit | forward | bridge`；`mode` 必须在 `MODE_BY_REF` 中属于该工具；`bridge` 阶段由 `parseBridgeArgs` → `runBridge` 执行，受 `enableBridge` 闸门控制。
- `id` 缺省为该步 `mode`，重复 `id` 拒绝；`needs` 缺省为上一个 stage，显式 `[]` 表示根；未知依赖与环在解析期抛 `E_BAD_ARGUMENT`（执行顺序为稳定的 Kahn 拓扑序）。
- `accepts` 缺省 `["jar","workspace"]`；`requiresOwnership` 缺省在含 decompiler/audit 阶段或显式 `true` 时为真，在 JAR 目标上要求 `iOwnTheRights: true`（绝不代填）。

### 7.2 条件分支 `when`

`src/workspace/conditions.ts` 提供不依赖 `eval` 的递归下降求值器，支持 `||` `&&` `!` `==` `!=` `>=` `<=` `>` `<`、括号、字符串/数字/布尔/null 与点路径。作用域：`target`、`targetKind`、`probe`、`mapping`、`preset`、`stages.<id>.{ok,skipped,degraded,reason,summary,findings,findingCount,data}`。条件为假或求值出错时该 stage 记为 `skipped`（原因 `condition not met: …`）。

### 7.3 跨阶段输入 `inputs`

- 字符串值以 `$$` 开头为字面量（去掉一个 `$`）；以 `$` 开头按作用域解析（如 `"$probe.modId"`、`"$stages.compile.data.outputDir"`）；其它值为字面量。
- 解析不到引用的输入时，该 stage 直接 `skipped`，原因列为 `unresolved input(s): <arg> ← <ref>, …`，并记 warning `PIPELINE_INPUT_UNAVAILABLE`（`data.missingInputs`）。

### 7.4 失败策略 `onFailure`

| 值 | 行为 |
| --- | --- |
| `continue`（默认） | 记 error `PIPELINE_STAGE_FAILED`，记录 `status:"failed"`，后续 stage 照常按 `needs` 运行 |
| `skip` | 失败 stage 的传递性下游全部 `skipped`，原因 `upstream stage "<id>" failed and asked to skip dependents (onFailure: "skip")`；无依赖的其它 stage 照常 |
| `degrade` | 失败结果标 `degraded: true`，记 warning `PIPELINE_STAGE_DEGRADED`，下游继续运行（该 stage 的 `data` 仍为空） |
| `abort` | 记录 `abortedBy`，其余尚未执行的 stage 全部 `skipped`，原因 `aborted after stage "<id>" failed (onFailure: "abort")` |

### 7.5 执行轨迹与输出增量

- 每个 stage 在 `trace[]` 中留一条：`{ step, id, tool, mode, status, ok, skipped, degraded?, reason?, needs, onFailure, when?, durationMs, summary, startedAt }`，`status ∈ ran | failed | degraded | skipped`。
- `data.workflow` 保存定义快照（`id/title/description/custom/probe/accepts/requiresOwnership/stages[{id,tool,mode,needs,onFailure,when?,inputs?,…}]`）；`data.trace` 是轨迹；`data.stages` 按声明顺序排列且 `stage` 字段为 stage id；finding 文本前缀为 `[<id>] `。
- `attachReport` 的 payload 增加 `workflow` 与 `trace`；自定义工作流追加 `Execution trace` 表（`step/stage/status/needs/onFailure/ms/summary`），内置预设的表结构保持兼容。
- 解析期新增错误：`workflow` 形状错误、未知 tool/mode、重复 id、未知依赖、环、非法 `onFailure`/`when`/`targets` 均抛 `E_BAD_ARGUMENT`；`report.summary` 公式保持不变（自定义工作流标题为 `custom: …`）。
- 验证：`test/v400-features.mjs` `[2]`（规范化与拒绝项）、`[5]`（拓扑顺序、条件跳过、`$probe.modId` 解析、未解析输入、四种 onFailure、JAR 所有权闸门、JSON 字符串定义、内置预设兼容）；共 36 项。
