# v4.1.0 真实开源样本回归（autoProbe / action:"route" / 三个自动预设）

本次回归用 **7 个公开开源 JAR + 3 个真实开源 Gradle 工程**实跑 v4.0.0 引入的自动探测、意图路由和三个自动预设。被测功能在 v4.0.0 后未改动，但工作树已含 v4.1.0 变更，因此记录的环境版本为 **4.1.0（基于 `0e9003a` + v4.1.0 未提交改动）**。本轮只做测量和记录，**没有修改产品代码**；下文的误判均保留为待修项，未擅自“顺手修绿”。

所有样本的许可证都明确允许为兼容性研究阅读/分析源码与构建产物；所有下载、解压与克隆都在 `%TEMP%` 下完成，未向仓库提交任何样本或反编译产物。

## 1. 测试环境

| 项 | 值 |
| --- | --- |
| 仓库 / 基线 / 版本 | `D:\works\dsh-mc-decompiler`，`git rev-parse --short HEAD` = `0e9003a`（v4.0.0），`package.json` = `4.1.0` |
| OS | Windows（`win32`） |
| Node | `v26.10.0` |
| Java | `25` LTS（build `25+37-LTS-3491`） |
| 被测库 | 编译产物 `lib/workspace/{schema,run,autoprobe}.js`（ESM 直接 import） |
| 测试入口 | 临时脚本 `.tmp-regression.mjs`（被 `.gitignore` 的 `.tmp-*` 忽略，位于仓库、跑完删除）；直接调用 `autoProbe`、`publicProbe`、`runWorkspace`（`mode:"workspace", action:"route"`；`mode:"pipeline"`） |
| workspace store | `MC_WORKSPACE_HOME=%TEMP%\v410-regression\store-regression`，不污染真实 profile |
| 原始证据 | `%TEMP%\v410-regression\results\*.json` 与 `%TEMP%\v410-regression\{probes,routes,security,migration,reverse}.log` |
| 全量单测 | `npm test`：**73 套件 / 2358 checks，0 failed**（v4.1.0 工作树，含新增 19 + 11 项） |

### 1.1 样本

| 样本 | 类型 | 许可证 | 版本 / 标识 | SHA256 前 16 位 / 提交 |
| --- | --- | --- | --- | --- |
| Inventory Profiles Next Forge | 混淆 JAR | AGPL-3.0-or-later（源码在 Codeberg） | `InventoryProfilesNext-forge-1.20-1.10.20.jar`（目标 MC 1.20.1，1.46 MB） | `2F664F23ED031F6C` |
| FerriteCore | 洁净 JAR | MIT | `ferritecore-7.0.3-fabric.jar` | `98C3AB1D5AAB8F14` |
| ModMenu | 洁净 JAR | MIT | `modmenu-11.0.5.jar` | `AFA55FE4E7C48560` |
| Cloth Config | 洁净 JAR | LGPL-3.0-only | `cloth-config-15.0.166-neoforge.jar` | `A9E5A11956B9E160` |
| Litematica | 洁净 JAR | LGPL-3.0-only | `litematica-fabric-1.21-0.19.61.jar` | `81B66009D4E0868E` |
| Malilib | 洁净 JAR | LGPL-3.0-only | `malilib-fabric-1.21-0.21.10.jar` | `FED24701279ED7D5` |
| MiniHUD | 洁净 JAR | LGPL-3.0-only | `minihud-fabric-1.21-0.32.60.jar` | `3326DB5C049A7347` |
| ModMenu 工程 | Gradle 工程（Fabric） | MIT | `TerraformersMC/ModMenu` commit `c59c559`，`gradle.properties` `minecraft_version=26.3`，`fabric.mod.json` `id=modmenu` | `c59c559` |
| Cloth Config 工程 | Gradle 工程（多加载器根目录） | LGPL-3.0-only | `shedaniel/ClothConfig` commit `2389294`，根 `minecraft_version=1.19.1`，子工程 `common/fabric/forge` | `2389294` |
| Just Enough Items（JEI）工程 | Gradle 工程（NeoForge） | MIT | `mezz/JustEnoughItems` commit `7ddc498`，`minecraftVersion=26.4`，`modId=jei`，子工程 `Common/Fabric/NeoForge` | `7ddc498` |

选样说明：先对约 **116 个开源 release JAR**（Fabric 1.21.1、Forge 1.20.1、NeoForge 1.21.1）扫描中央目录，筛查自定义/ARR 许可证后，只有 Inventory Profiles Next 一个样本的**模组自身类**显示出真实混淆特征；其余命中仅是内嵌库（如 XZ）。因此真正混淆的 JAR 回归只有 1 个样本，其余 6 个是洁净对照。

## 2. 需求 → 模式对照

任务 3 的要求是：用许可证允许分析的公开开源 mod（含混淆 JAR 和真实 Gradle 工程），对 v4.0.0 的 `autoProbe`、`action:"route"` 和 `reverse-inspect` / `security-audit` / `migration-check` 做真实样本回归，汇总误判与读数。

| 需求点 | 入口 | 落点（代码 / 产物） |
| --- | --- | --- |
| 自动识别 JAR / 工程（kind、loader、mcVersion、modId、混淆状态、映射建议） | `autoProbe(target, {cwd})` + `publicProbe(result)` | `src/workspace/autoprobe.ts`、`src/core/preflight.ts`、`src/forward/util.ts`，原始 JSON `results\probes.json` |
| 自然语言目标 → 推荐工具 / 模式 / 预设 / 缺失前提 | `mc_mod_workspace` `mode:"workspace"` `action:"route"`（`text` + `target`） | `src/registry/intent.ts` `routeIntent`、`src/workspace/run.ts` `runIntentRoute`，原始 JSON `results\routes.json` |
| 混淆 / 反编译工作流（探测、映射挂载、反编译、字符串） | `mode:"pipeline"` `preset:"reverse-inspect"` `iOwnTheRights:true` `write:true` | `src/workspace/workflows.ts`、`src/workspace/pipeline.ts`，日志 `reverse.log` / JSON `reverse-*.json` |
| 安全审计工作流（预检、混淆分层、风险报告、字符串、污点、许可证） | `mode:"pipeline"` `preset:"security-audit"` `iOwnTheRights:true`，`deepEnabled:true` | 同上，日志 `security.log` |
| 迁移检查工作流（依赖、配方、语义迁移、跨平台预检） | `mode:"pipeline"` `preset:"migration-check"` `write:false` | 同上，日志 `migration.log` |

## 3. 覆盖矩阵

| 维度 | 样本 / 用例 | 覆盖状态 |
| --- | --- | --- |
| `autoProbe`：洁净 JAR | FerriteCore、ModMenu、Cloth Config、Litematica、Malilib、MiniHUD（6 个） | 直接覆盖 |
| `autoProbe`：混淆 JAR | Inventory Profiles Next Forge 1.20.1（1 个） | 直接覆盖（误判见 §4.1） |
| `autoProbe`：真实 Gradle 工程 | ModMenu、Cloth Config、JEI（单模块、多模块、多加载器根目录） | 直接覆盖（2 个字段缺失，见 §4.1） |
| `action:"route"`：安全/许可证/污点/配方等单目标 | security-intent、license-intent、taint-intent、recipe-intent、route-no-consent（5 个目标） | 直接覆盖 |
| `action:"route"`：逆向 / 反混淆目标 | reverse-intent-obf（IPN 混淆 JAR）、reverse-intent-clean（FerriteCore）（2 个） | 直接覆盖（未推荐 `reverse-inspect`，见 §4.2） |
| `action:"route"`：迁移目标 | migration-intent-jei、migration-intent-modmenu、migration-intent-cloth（3 个） | 直接覆盖（2/3 推荐单阶段，见 §4.2） |
| `reverse-inspect` 预设 | IPN 混淆 JAR、FerriteCore 洁净 JAR（2 个） | 直接覆盖；大体积/多版本 JAR 未覆盖 |
| `security-audit` 预设 | FerriteCore、ModMenu（2 个），`deepEnabled:true` | 直接覆盖；`deepEnabled:false` 分支由单测覆盖 |
| `migration-check` 预设 | ModMenu、Cloth Config、JEI 三个工程（3 个），`deepEnabled:true` | 直接覆盖（目标回退到 `neoforge 1.21.1`，见 §4.3） |
| 缺少 `iOwnTheRights` 时拒绝 / 不伪造同意 | route-no-consent；security-audit 回归中未带该标志的路径由 `test/v400-workflow.mjs` 覆盖 | 路由直接覆盖；预设由单测直接覆盖 |
| DAG 自定义工作流、checkpoint 续跑、SARIF 导出 | 不在任务 3 真实样本范围内，由 `test/v400-features.mjs` / `test/v400-resume.mjs` 覆盖 | 本轮未用真实样本重跑 |

## 4. 首跑踩坑：误判与根因

### 4.1 `autoProbe` 的误判

| 严重度 | 现象 | 根因 / 证据 | 下游影响 |
| --- | --- | --- | --- |
| **高** | 真正的混淆 JAR（IPN Forge）被判为 `obfuscation.status:"clean"`、`score:0.22`、`needsMapping:false`、`suggestedMappingSource:null` | `src/core/preflight.ts` L27–66：只抽前 800 个类（`MAX_OBFUSCATION_SAMPLE=800`），`score = obf/total + intermediary/total*0.35`，`lightly-obfuscated` 阈值是 `score >= 0.25`。IPN 为 `179/800 = 0.22375`，刚好低于阈值；但同一条记录的 `signals` 已写明“179/800 sampled classes use 1-2 character names”“no SourceFile attribute”（元数据被剥离）。后续 `obfuscation-pipeline` 阶段独立判为 **3 层、difficulty 26/100（moderate）**，与探测结论直接矛盾 | `reverse-inspect` 因 `needsMapping:false` 完全不尝试挂映射：`mapping {needed:false, attempted:false, mounted:false}`；反编译产出 932 个文件，包名/类名仍是 `org/anti_ad/a/a/a/a/a.java` 一类混淆名。即使检测修好，`mcVersion:"1.20"` 仍需先修准（见下一行） |
| **中** | JAR 的 `mcVersion` 粒度偏粗或为空：Litematica / Malilib / MiniHUD / ModMenu JAR 全报 `1.21`，而构建是 1.21.1；IPN 报 `1.20`（候选 `["1.20","1.20.2"]`），实际文件对应 1.20.1；Cloth Config 15.0.166 NeoForge JAR 报 `null` | `versionCandidates` 从 `versionRange` 等元数据字段提取，取到的是范围端点而非精确构建版本；`Cloth Config` 的元数据未声明可识别版本 | 映射挂载按 `mcVersion` 选映射表；粗粒度版本会挂错表或触发 `PIPELINE_MAPPING_UNAVAILABLE`。洁净 JAR 的 `obfuscation.status` 不受影响 |
| **中** | ModMenu 工程 `modId:null` | 工程探测走 `src/workspace/autoprobe.ts` L150–182 的 `detectFlavor` / `detectModId`（`src/forward/util.ts`）；该布局的 `src/main/resources/fabric.mod.json` 有 `"id":"modmenu"`，但 `detectModId` 没读到 | 该工程后续阶段拿不到默认 modId，依赖推理 / 脚手架补齐能力下降 |
| **中** | Cloth Config 多加载器根目录 `loader:null`、`modId:null` | 根 `gradle.properties` 无 `mod_id`、根 `build.gradle` 不声明 `fabric-loom` / `neoforge` 插件，插件声明在子工程里；探测只看根工程 | 下游 `migration-check` 拿不到 loader 与 modId，无法解析出受支持的 forward target（见 §4.3） |

对照组：JEI 工程探测正确（`loader:"neoforge"`、`mcVersion:"26.4"`、`modId:"jei"`）；FerriteCore JAR 是唯一拿到精确 `1.21.1` 的 JAR（`clean`、score 0）；`Cloth Config` NeoForge JAR 的 loader / modId（`neoforge` / `cloth_config`）正确，只是 mcVersion 为空。

### 4.2 `action:"route"` 的误判

1. **逆向类目标不推荐 `reverse-inspect` 预设（高）**。`reverse-intent-obf`（IPN，文本含“混淆 jar 反混淆 / 字符串 / 逆向”）的推荐是 `mc_mod_audit/obfuscation-pipeline`（0.65），候选中只有 `strings`（0.65），没有 `mc_mod_workspace/pipeline`，也就不会指向 `reverse-inspect`。`reverse-intent-clean`（FerriteCore，“反编译成源码 / 混淆 / 字符串”）推荐 `decompile_mc_mod_jar/decompile`（0.77），备选 `obfuscation-pipeline` / `strings`（各 0.65），同样没有 `reverse-inspect`。根因在 `src/registry/intent.ts`：`pipeline` 只在 L86 的关键词命中时加分（`流水线 / pipeline / 工作流 / workflow / 全流程 / 一条龙 / 安全审计 / 审计 / security audit / 迁移 / 检查依赖`），没有“反混淆 / 反编译 / 逆向 / 字符串 / 安全”到预设感知候选的映射；L153 的 `reverse-inspect` 预设选择逻辑因此没有机会执行。
2. **短迁移目标输给单阶段（中）**。“升级这个 Fabric 工程前检查迁移风险”（ModMenu）和“多加载器工程迁移”（Cloth Config）都推荐 `mc_mod_forward/semantic-migrate`（0.65），`mc_mod_workspace/pipeline` 仅 0.57 排在其后；只有 JEI 那条同时点到“依赖、配方、API 迁移、跨平台风险”的完整句子才把 `pipeline` 推到 0.69 并带出 `migration-check`。关键词覆盖偏向单阶段 `迁移`，缺少“迁移风险 / 升级工程 / 兼容检查”等整体迁移意图词。
3. **workspace 目标的缺失前提误报（中）**。JEI 的 `pipeline` 候选以及 ModMenu / Cloth Config 的 `pipeline` 备选都附带 `target pointing at the mod project directory for migration-check / release-full`，尽管调用已经传入真实工程目录。根因在 `src/registry/intent.ts` L143–145：`kind === 'workspace'` 时无条件 `missing.push(...)`，没有检查 `target !== null`。这会诱导调用方重复补一个已经满足的前提。
4. **正确行为（防回归记录）**：`security-intent` 推荐 `mc_mod_workspace/pipeline` 0.69，预设 `security-audit`，备选 `risk-report / strings / license-audit / taint-flow`（各 0.65），同时把 `iOwnTheRights` 列为缺失前提；`license-intent` → `license-audit` 0.65（缺失 `iOwnTheRights`）；`taint-intent` → `taint-flow` 0.65；`recipe-intent` → `recipe-audit` 0.65；`route-no-consent`（文本要求反编译 `C:/tmp/unknown.jar`）→ `decompile_mc_mod_jar/decompile` 0.65 并列出缺失 `iOwnTheRights`，**没有代填同意标志**。

### 4.3 `migration-check`：探测结果未进入 forward 阶段，全部回退 `neoforge 1.21.1`（高）

三个真实工程都 **4/4 阶段 ok**，但 `recipe-audit` 与 `semantic-migrate` 的摘要一律是 `for neoforge 1.21.1`：

| 样本 | 探测结果 | 实际生效的 forward target | 可见矛盾 |
| --- | --- | --- | --- |
| JEI 工程 | neoforge / 26.4 / jei | `neoforge 1.21.1` | 26.4 工程按 1.21.1 的规则做迁移检查，436 条“语义变化”不能直接采信为真实迁移清单 |
| ModMenu 工程 | fabric / 26.3 / modId null | `neoforge 1.21.1` | `recipe-audit` 自己产出 `RECIPE_LOADER_MISMATCH`：“the project looks like a fabric mod but target is neoforge 1.21.1”，却仍计为阶段 ok |
| Cloth Config 工程 | loader null / 1.19.1 / modId null | `neoforge 1.21.1` | 多加载器根工程被强行套上单一 loader 与版本，`SEM_*` findings 同样按错误目标计算 |

根因在两层：

- `src/workspace/workflows.ts` 的 `MIGRATION_CHECK_STAGES` 只给 `semantic-migrate` 与 `cross-platform-precheck` 标了 `usesForwardTarget:true`，**`recipe-audit` 没有标**；即使探测出受支持的组合，`recipe-audit` 仍会走默认 target。
- `src/workspace/pipeline.ts` L838–843 仅当 `${loader} ${mcVersion}` 在 `FORWARD_TARGETS` 里才设置 `forwardTarget`（且要求 loader / mcVersion 都非 null）；否则不传 `target`。`src/forward/schema.ts` L124 对缺失 `target` 一律默认 **`'neoforge 1.21.1'`**。因此三个高于/早于支持范围的版本或 loader 为空的工程，全部静默落回默认值，报告里也没有 `PIPELINE_*` 警告提示目标被替换。

另一个多项目布局问题是 `cross-platform-precheck` 对 JEI 与 Cloth Config 报 `COMPAT_NO_SOURCES`（“no Java under root `src/main/java`”），而它们的源码在子工程目录；ModMenu 的源码在根 `src/main/java`，所以得到 `COMPAT_CLEAN`（65 files）。这属于“探测/检查器不懂多模块布局”，不是工程真的没有源码。`dependency-check` 对 JEI、Cloth Config 报 0 个依赖声明也偏保守（两个都是 Gradle 多项目 / Kotlin DSL；ModMenu 读到 2 个依赖声明）。这些均未被包装成失败，阶段状态看起来全绿，容易让使用者高估结果可信度。

### 4.4 `reverse-inspect` / `security-audit` 的读数解读

- `reverse-inspect` 在 IPN 混淆 JAR 上 4/4 阶段“ran/ok”，但**未挂任何映射表、反编译产物是混淆名**，这不是“跑完就可用”的反编译结果；同时阶段本身 `ok:true` 且仅有 1 条 warning，说明“阶段成功”只代表执行完成，不代表产物可读。
- `DECOMPILE_WARNING`（“vanilla jar not found，net.minecraft.* missing”）在两个 JAR 上都出现，是本机未挂 vanilla 客户端依赖导致的环境限制；它不影响对本轮 `autoProbe` / 路由 / 映射判断的结论，但会使反编译结果在游戏类节点上不完整。
- `security-audit` 的 `RISK_MEDIUM` 把多条中危项折叠进一条 warning finding（FerriteCore 10 条、ModMenu 17 条），并可能再叠加 `RISK_PACKED`（ModMenu）；阅读顶部 finding 计数时不能只看“1 条 warning”。ModMenu 的许可证阶段还把内嵌 `06-placeholder-api-2.4.0-pre.2_1.21.jar` 标为 LGPL-3.0 “可能为嵌入，需人工阅读条款”；`license-audit` 最后仍以主许可 MIT 给出结论，保留 `LICENSE_REVIEW` info 是合理的，不应把它当作误报。
- 污点阶段在 FerriteCore 报 `TAINT_GAPS`（80 条指令无已建模栈效应），在 ModMenu 也报 240 条 gaps 但总体 `TAINT_CLEAN`；`0 tainted path` 是“在已建模范围内未发现”，不等于穷尽证明。

## 5. 全量结果

### 5.1 `autoProbe` 逐样本读数

| 样本 | kind | loader | mcVersion | modId | obfuscation（status / score / needsMapping） | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| FerriteCore 7.0.3-fabric | jar | fabric | 1.21.1 | ferritecore | clean / 0 / false | 唯一精确版本 JAR |
| ModMenu 11.0.5 | jar | fabric | 1.21 | modmenu | clean / 0 / false | 构建实为 1.21.1 |
| Cloth Config 15.0.166-neoforge | jar | neoforge | **null** | cloth_config | clean / 0 / false | 证据：Minecraft version not declared in metadata |
| Litematica fabric 1.21 0.19.61 | jar | fabric | 1.21 | litematica | clean / 0 / false | 同上粗粒度 |
| Malilib fabric 1.21 0.21.10 | jar | fabric | 1.21 | malilib | clean / 0 / false | 同上粗粒度 |
| MiniHUD fabric 1.21 0.32.60 | jar | fabric | 1.21 | minihud | clean / 0 / false | 同上粗粒度 |
| IPN Forge 1.20-1.10.20（实际 1.20.1） | jar | forge | 1.20（候选 1.20 / 1.20.2） | inventoryprofilesnext | **clean / 0.22 / false（误判）** | signals：179/800 个 1–2 字符类名、无 SourceFile；suggestedMappingSource null |
| ModMenu 工程 `c59c559` | workspace | fabric | 26.3 | **null** | not-applicable / — / false | nativeEra true；根 `gradle.properties` |
| Cloth Config 工程 `2389294` | workspace | **null** | 1.19.1 | **null** | not-applicable / — / false | 证据：loader not declared in project metadata or build script |
| JEI 工程 `7ddc498` | workspace | neoforge | 26.4 | jei | not-applicable / — / false | nativeEra true；读数正确 |

### 5.2 `action:"route"` 逐目标读数

| 目标 | 输入目标 | 推荐（分数） | 关键备选 / 缺失前提 | 评价 |
| --- | --- | --- | --- | --- |
| security-intent | FerriteCore JAR | `mc_mod_workspace/pipeline` 0.69 → `security-audit` | risk-report / strings / license-audit / taint-flow 各 0.65；缺失 `iOwnTheRights` | 正确 |
| reverse-intent-obf | IPN 混淆 JAR | `mc_mod_audit/obfuscation-pipeline` 0.65 | 仅 strings 0.65；无 `reverse-inspect` | **误判** |
| reverse-intent-clean | FerriteCore JAR | `decompile_mc_mod_jar/decompile` 0.77 | obfuscation-pipeline 0.65 / strings 0.65；无 `reverse-inspect` | **误判（未推荐组合预设）** |
| migration-intent-jei | JEI 工程目录 | `mc_mod_workspace/pipeline` 0.69 → `migration-check` | semantic-migrate / dependency-check / cross-platform-precheck / recipe-audit 各 0.65，risk-report 0.27；pipeline 误报缺失 target 前提 | 推荐正确，前提误报 |
| migration-intent-modmenu | ModMenu 工程目录 | `mc_mod_forward/semantic-migrate` 0.65 | pipeline 0.57 且误报缺失 target 前提 | **误判** |
| migration-intent-cloth | Cloth Config 工程目录 | `mc_mod_forward/semantic-migrate` 0.65 | pipeline 0.57 且误报缺失 target 前提 | **误判** |
| license-intent | FerriteCore JAR | `mc_mod_audit/license-audit` 0.65 | 缺失 `iOwnTheRights` | 正确 |
| taint-intent | FerriteCore JAR | `mc_mod_audit/taint-flow` 0.65 | — | 正确 |
| recipe-intent | JEI 工程目录 | `mc_mod_forward/recipe-audit` 0.65 | — | 正确 |
| route-no-consent | 仅文本 `C:/tmp/unknown.jar` | `decompile_mc_mod_jar/decompile` 0.65 | 缺失 `iOwnTheRights`，未代填 | 正确 |

### 5.3 `security-audit` 预设读数（`deepEnabled:true`、`iOwnTheRights:true`、`write:true`）

| 样本 | 阶段（全部 ✓） | 总耗时 | findings | 关键读数 |
| --- | --- | --- | --- | --- |
| FerriteCore 7.0.3-fabric | preflight / obfuscation-pipeline / risk-report / strings / taint-flow / license-audit，6/6 | 约 71 ms | 7（2 warning + 5 info） | preflight 76 classes / 17 resources；混淆 1 层、difficulty 8/100；risk `RISK_MEDIUM` 10 条中危项；strings 0 decryptor / 0 encrypted-looking / 40 clues；taint `TAINT_CLEAN` 0/0/76，80 gaps；license 主 MIT，0 embedded payloads |
| ModMenu 11.0.5 | 同上，6/6 | 约 178 ms | 9（3 warning + 6 info） | preflight 70 classes / 185 resources、`NESTED_JARS` 6 个；risk `RISK_MEDIUM` 17 条中危项 + `RISK_PACKED`；strings 11 ms；taint `TAINT_CLEAN` 26 ms，240 gaps；license 主 MIT、6 embedded payloads，`LICENSE_REVIEW` 指向 placeholder-api（LGPL-3.0，需人工读条款） |

### 5.4 `migration-check` 预设读数（`deepEnabled:true`、`write:false`）

| 样本 | 阶段结果 | 总耗时 | findings | 主要读数（均按错误的 `neoforge 1.21.1` 目标得出） |
| --- | --- | --- | --- | --- |
| JEI 工程 | 4/4 ok | 6731 ms | 27（26 warning + 1 info） | dependency-check 5871 ms（0 依赖声明 / 2 registrations / 0 conflicts）；recipe-audit 347 ms（0 recipe files、`RECIPE_NONE_FOUND`）；semantic-migrate 510 ms（436 changes / 1296 files，24 `SEM_CLIENT_ONLY_IN_COMMON`）；cross-platform-precheck 3 ms（`COMPAT_NO_SOURCES`，根 `src/main/java` 无 Java） |
| ModMenu 工程 | 4/4 ok | 371 ms | 29（25 warning + 4 info） | dependency-check 297 ms（2 dependency declarations / 0 registrations / 0 conflicts）；recipe-audit 24 ms（`RECIPE_NONE_FOUND`、`RECIPE_LOADER_MISMATCH`、`RECIPE_REGISTRY_UNSCANNED`）；semantic-migrate 28 ms（35 changes / 66 files，24 条 client-only）；cross-platform-precheck 22 ms（`COMPAT_CLEAN`，65 files） |
| Cloth Config 工程 | 4/4 ok | 933 ms | 28（26 warning + 2 info） | dependency-check 809 ms（0 依赖声明）；recipe-audit 45 ms（`RECIPE_NONE_FOUND`、`RECIPE_REGISTRY_UNSCANNED`）；semantic-migrate 77 ms（273 changes / 154 files：10 `SEM_CLIENT_ONLY_IN_COMMON`、3 `SEM_RESOURCELOCATION_CTOR`、11 `SEM_REGISTRY_ROOT`）；cross-platform-precheck 2 ms（`COMPAT_NO_SOURCES`） |

### 5.5 `reverse-inspect` 预设读数（`deepEnabled:true`、`iOwnTheRights:true`、`write:true`）

| 样本 | 阶段结果 | 映射状态 | 总耗时 | findings | 关键读数 |
| --- | --- | --- | --- | --- | --- |
| IPN Forge 1.20.1（混淆） | 4/4 ok | `{needed:false, attempted:false, mounted:false}`（应挂而未挂） | 约 4.5 s | 5（1 warning + 4 info） | preflight 986 classes / 46 resources；obfuscation-pipeline 130 ms 判 3 层 / difficulty 26/100 / 0 error / 0 warning / 3 info（`PIPELINE_METADATA_STRIP` 置信度 95%、`PIPELINE_RENAME` 38%、`PIPELINE_SYNTHETIC_NOISE` 70%）；decompile 4289 ms，932 files，1 warning（vanilla jar 未挂载，net.minecraft.* 缺失）；strings 99 ms（0 decryptor / 0 encrypted / 40 clues）；产物包名仍是 `org/anti_ad/a/a/a/a/a.java` 等混淆名 |
| FerriteCore 7.0.3-fabric | 4/4 ok | clean，无需映射 | 约 1.2 s | 4（1 warning + 3 info） | preflight 76 classes；obfuscation 1 层 / difficulty 8/100；decompile 1187 ms、61 files、1 warning（同上 vanilla jar）；strings 7 ms、plaintext verdict、0 decryptor / 0 encrypted / 40 clues |

### 5.6 自动化检查状态

- `npm test`：**73 passed 套件，0 failed**，合计 **2358 checks**（v4.1.0 工作树）。
- 本轮新增测量脚本不入库，不改动产品代码；报告和索引更新后重新生成 `docs/FULL-SOURCE.md` 并跑 `node scripts/gen-full-source.mjs --check` 与 `node test/regressions-v110.mjs` 复核文档计数。

## 6. 已知未覆盖与建议

### 未覆盖

- 真正混淆的 JAR 只有 IPN 一个样本；它同时缺少本地可用的 1.20.1 映射表，所以本次只验证了“探测 → 不挂映射 → 反编译混淆名”的失败链条，**没有验证修复检测后映射表的实际挂载与重命名效果**（该正向路径仍由 `test/v400-workflow.mjs` 的合成混淆夹具覆盖）。
- 7 个 JAR 中只有 2 个实跑了 `reverse-inspect` / `security-audit` 预设；Litematica / Malilib / MiniHUD / Cloth Config JAR 只跑了 `autoProbe`。大型 mod 和真实恶意/加壳 mod 未覆盖。
- 三个真实工程都高于或早于当前 `FORWARD_TARGETS` 支持范围（或 loader 为空），因此**真实样本上没有观察到一次“正确使用探测目标的 migration-check”**；修好目标传递后需要重跑。`dependency-check` 对多模块 / Kotlin DSL 工程的 0 声明读数只记录为覆盖不足，未深挖其解析器边界。
- 反编译阶段缺少 vanilla Minecraft jar，所有反编译产物在游戏类引用上不完整；这是环境限制，不是本轮判定的功能回归。
- 未测量内存、并发或超长运行；阶段耗时是单个样本本机单次 `durationMs`，不是基准测试。
- 本轮没有覆盖 DAG 的 `when` / `onFailure` / checkpoint 续跑 / SARIF 导出的真实样本路径；这些由 v4.1.0 单测覆盖。

### 建议（按优先级，供下一轮决定是否修）

1. **修 `autoProbe` 混淆判定**（`src/core/preflight.ts`）：`signals` 已含“无 SourceFile / 类名短”等强证据时不应因 0.22375 < 0.25 直接判 clean；可提高采样覆盖/改用更稳的分位数或加权，并让 `needsMapping` 与 `obfuscation-pipeline` 的层级结论一致。同时把 JAR 的精确 `mcVersion` 解析（如 `1.21.1` / `1.20.1`）与映射挂载失败告警做好，避免“判对了混淆却挂错映射表”。
2. **修 `migration-check` 目标传递**（`src/workspace/workflows.ts` + `src/workspace/pipeline.ts`）：给 `recipe-audit` 也传 `usesForwardTarget`；探测到的 `(loader, mcVersion)` 不被 `FORWARD_TARGETS` 接受时，不要静默回落到 `neoforge 1.21.1`，而是发出明确 warning（`PIPELINE_FORWARD_TARGET_UNSUPPORTED` 或复用映射告警风格）并在报告里标明“使用了默认目标”，避免结果被误读为已按真实版本检查。
3. **补 `action:"route"` 的预设感知**（`src/registry/intent.ts`）：给“反编译 + 混淆 / 字符串 / 逆向”类目标增加 `reverse-inspect` 组合预设候选；为“迁移风险 / 升级工程”类目标提升 `migration-check` 权重；`kind === 'workspace'` 时仅在 `target === null` 才报缺失目录前提。
4. **补工程探测**（`src/forward/util.ts` / `src/workspace/autoprobe.ts`）：识别 `src/main/resources/fabric.mod.json` 的 `id`；多加载器根工程可从 `settings.gradle(.kts)` 的 include 子工程探测 loader / modId，至少给出明确“多加载器/无法判定”而不是让下游套默认目标；`cross-platform-precheck` 对子模块源码根目录做探测。
5. **让预设阶段结果更诚实地表达可信度**：在 `security-audit` / `messages` 中保留 `RISK_MEDIUM` 折叠前的条数并醒目标出；在 `reverse-inspect` 的 summary/notes 中把“未挂映射（cleaned / needsMapping:false 但存在混淆迹象）”与“已挂映射”区分开，避免 `4/4 ok` 掩盖映射缺失。

