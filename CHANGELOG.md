# Changelog

所有日期为本地时间（Asia/Shanghai）。**1.0.0 起**工具名、模式名、参数名、错误码、finding 码按稳定 API 处理：只在主版本号变更时移除或改名，新增一律向后兼容。

## [5.0.0] — 2027-01-02

主题：**按 `docs/migration-v4.md` 的契约移除 v3.x 弃用参数别名，并瘦身 7 个工具的 JSON Schema**。工具名（7）、模式名（105）、跨工具路由的 `meta.redirectedFrom` 与报告顶层信封结构均不变；`mc_mod_forward` / `mc_mod_toolkit` 的路径参数 `root`、`mc_mod_bridge` 的 `sourceDir`、`mc_mod_toolkit` 的 `left` 是规范名，全部保留。

### Breaking Changes

- `src/common/coerce.ts` 不再解析别名：删除 `DEPRECATED_ALIAS_DESCRIPTION`、`deprecationNotes`、`notesForRawArgs` 与 `apply`/`dryRun` 与 `write` 的双向/反向兼容；规范名固定为 `target`、`compareTarget`、`write`。传入已移除旧别名时抛 `E_BAD_ARGUMENT`（例如 `` `jarPath` was removed in v5.0.0. ``），提示改用规范名；规范名与旧别名同时给也直接拒绝，不再静默压制或计算 `notes`。
- 报告 `notes` 保留为空数组以维持信封结构；`index.ts` 不再从 raw args 生成弃用提示。
- `write` 取代旧的 `dryRun` 反向开关：需要写盘传 `write: true`，只看不写传 `write: false`；各工具 `write` 的默认值保持 v4 行为（decompile/toolkit/workspace/bridge 默认 true，forward 默认 false，audit/author 无 `write` 开关）。`mc_mod_forward` 的 `mode: "pack-optimize"` 仍保留规范参数 `apply: true` 表示就地写回（它同时满足写盘语义）。

### 旧 → 新对照（按工具）

| 工具 | 移除的弃用别名（schema / 解析层） | 规范名 / 保留例外 |
| --- | --- | --- |
| `decompile_mc_mod_jar` | `jarPath`、`compareWith`（解析层同时拒绝 `root`/`sourceDir`/`path`、`compareJarPath`/`libraryDir` 等旧别名） | `target`、`compareTarget`；内部历史记录字段 `jarPath` 保留 |
| `author_mc_mod_code` | 无 | schema 不变 |
| `mc_mod_toolkit` | `dryRun`、`right`、`compareWith`；解析层同时拒绝 `leftPath`/`rightPath`/`apply` | `write`、`compareTarget`；保留 `root`、`left` |
| `mc_mod_audit` | `jarPath`、`compareJarPath`、`compareWith`（解析层同时拒绝 `root`/`sourceDir`/`path`、`libraryDir`/`right`/`rightPath`） | `target`、`compareTarget` |
| `mc_mod_forward` | `dryRun`、`compareWith`（解析层同时拒绝 `right`/`rightPath`） | `write`、`compareTarget`；保留 `root` 与 loader+MC 枚举 `target`；保留 `apply`（pack-optimize） |
| `mc_mod_bridge` | `root`、`libraryDir`、`dryRun` | `target`、`compareTarget`、`write`；保留 `sourceDir` |
| `mc_mod_workspace` | `dryRun` | `write`；保留 `root`、`jarPath`、`path` |

### 路由、工作流与代码清理

- `src/registry/routes.ts` 的转发对齐目标改为规范键（例如 bridge `version-diff` → forward `api-compat` 把旧侧 `sourceDir` 对到 `compareTarget`，新侧对到 `root`；bridge → audit `bytecode-diff` 使用 `target`/`compareTarget`；toolkit `changelog` → decompile `diff` 使用 `target`/`compareTarget`）；`routing.ts` 的目标探测只识别各工具规范路径键；`intent.ts` 的缺失前置条件与建议改用规范名。
- `src/workspace/pipeline.ts` 的内部阶段入参改用 `target`/`write`；`src/tool/execute.ts` 的嵌套 JAR / inspect 回退在再次进入解析器前把内部字段 `jarPath`/`compareWith` 转回 `target`/`compareTarget`；工具描述、registry 模式备注与用户可见错误/提示同步清理旧别名措辞。内部数据结构字段（如 `args.jarPath`、`args.dryRun`）按下游兼容需要保留，不属于外部参数契约。
- schema 体积（`JSON.stringify(parameters)` 字节）：decompile `10498 → 10076`、author `2736 → 2736`、toolkit `4643 → 3914`、audit `5375 → 4667`、forward `6238 → 5702`、bridge `3345 → 2429`、workspace `7081 → 6865`；合计 `39916 → 36389`（`−3527` 字节）。

### 测试与文档

- 新增 `test/v500-contract.mjs`（7 项，`features-v500-contract`）：7 个工具 schema 不含已移除别名且体积下降；`forward`/`toolkit` 保留 `root`（`forward` 的 `target` 仍为 11 项加载器+MC 枚举，`toolkit` 的加载器/版本参数不受影响）；规范名 `target`/`compareTarget`/`write` 在 7 个工具解析与关键路径可用、旧别名抛 `E_BAD_ARGUMENT`；路由转发与 `migration-check` / `reverse-inspect` / `security-audit` 三条 DAG 预设无旧别名端到端通过。
- 既有测试批量迁移到规范名；`features-v300` 的 coerce 契约改为规范名成功 + 旧别名拒绝；`v400-features` / `v400-routing` 的仍接受别名/旧转发目标断言改为 v5 契约；新增 `docs/migration-v5.md`，更新 README、维护清单与 checks 链；`docs/FULL-SOURCE.md` 重新生成。

## [4.8.0] — 2027-01-02

主题：**`PIPELINE_FORWARD_TARGET_UNSUPPORTED` 的跳过提示现在能直接照着改**。不扩 `FORWARD_TARGETS`、不静默回退，只新增纯函数推荐并升级 `suggestion`。

### 1. 纯函数 `suggestForwardTarget`（`src/forward/types.ts`）

- 直接从 `FORWARD_TARGETS` 派生解析，不重复硬编码目标列表；导出 `suggestForwardTarget(loader, mcVersion)` 与 `ForwardTargetSuggestion { knownLoader, choices, nearest }`，无副作用、不改 probe、不扩 `FORWARD_TARGETS` 的 11 项。
- `loader` 命中受支持加载器且版本可解析时，只在同加载器候选里挑最近目标：优先同大版本时代（`26.x` 对 `26.x`、`1.x` 对 `1.x`），再按 `.` 分段的 `major`/`minor`/`patch` 数值距离最小；平局保持 `FORWARD_TARGETS` 顺序。实测 `fabric 1.19.1` → `fabric 1.20.1`，`neoforge 26.4` → `neoforge 26.1`。
- `mcVersion` 为 `null`（或非纯点分数字）：返回该加载器的全部 `choices`，`nearest` 为 `null`；`loader` 未知：返回全部 `FORWARD_TARGETS`，`nearest` 为 `null`。

### 2. 提示文案升级（`src/workspace/pipeline.ts`）

- 探测到的 `loader + mcVersion` 不在 `FORWARD_TARGETS` 时仍保守跳过所有 `usesForwardTarget` 阶段，保留 `PIPELINE_FORWARD_TARGET_UNSUPPORTED` finding 码与原有跳过原因；`forwardTargetProblem` 在原文后追加最近推荐与覆盖参数，`suggestion` 改为可执行提示：
  - 最近目标：`nearest supported target: "fabric 1.20.1"; pass loader="fabric", mcVersion="1.20.1" to override autoProbe (other supported fabric targets in FORWARD_TARGETS: "fabric 1.21.1", "fabric 1.21.4", "fabric 26.1"); or run the stage without usesForwardTarget and pass an explicit supported target in args.target.`
  - 单候选加载器（如 Forge）：说明这是 `FORWARD_TARGETS` 里该加载器唯一支持目标。
  - `loader` 已知但 `mcVersion` 为 `null`：列出该加载器全部目标与逐对 `loader="…", mcVersion="…"` 覆盖参数，不声称某个最近版本。
  - `loader` 与 `mcVersion` 均未知（或加载器未建模）：列出全部 `FORWARD_TARGETS` 及可复制的 `loader`/`mcVersion` 示例。
- 非 `workspace` probe 与 `probe.kind` 不匹配分支保持原行为；未移除任何 v3.x 弃用参数别名。

### 3. 回归测试

- 新增 `test/v480-target-suggest.mjs`（6 项离线合成检查）：`fabric 1.19.1` 推荐 `fabric 1.20.1` 且 `FORWARD_TARGETS` 仍为 11 项；`neoforge 26.4` 推荐 `neoforge 26.1`（优先 `26.x`）；已知加载器 + `null` 版本列出该加载器目标；未知加载器/版本列出全部 `FORWARD_TARGETS`；完整多加载器 `migration-check` 仍以 `PIPELINE_FORWARD_TARGET_UNSUPPORTED` 跳过 `recipe-audit` / `semantic-migrate` / `cross-platform-precheck`（1/4 阶段运行），并验证 `suggestion` 含 `loader="fabric", mcVersion="1.20.1"` 与其它可用目标；`loader` 或版本无法解析时验证显式组合列表。
- `test/v400-workflow.mjs`（31 项）、`test/v420-autoprobe.mjs`（7 项）、`test/v400-features.mjs`（36 项）继续全部通过。

### 4. 版本与文档

- `package.json` 与 `src/common/version.ts` 升至 `4.8.0`；`scripts.test` 接入 `test/v480-target-suggest.mjs` 并新增 `features-v480-target-suggest` 独立脚本。
- 全量实测 **2445 checks, 0 failed**（84 套件）；README 目录树、测试命令/求和式、`docs/maintenance/checklist.md` 与 `docs/reports/README.md` checks 链同步为 2445，`docs/FULL-SOURCE.md` 重新生成。

## [4.7.0] — 2027-01-02

主题：**多模块 Gradle 工程的共享源码扫描与配方审计不再只看工程根目录**。修复 v4.6.0 真实多加载器验收暴露的 `projectSources` / `recipe-audit` 假阴性；不改变 v3.x 别名策略，不改动 `FORWARD_TARGETS`。

### 1. `projectSources()` 支持 Gradle 子模块（`src/forward/engineering/shared.ts`）

- 复用 `discoverModuleDirs(root)`（来自 `src/forward/util.ts`）并按模块遍历 `src/main/java` 与 `src/main/kotlin`。根模块始终先扫，`relative` 保持原来的包内相对路径，单模块工程输出与旧版逐字节一致；子模块的 `relative` 为 `<module>/<包内相对路径>`（例如 `common/com/example/Shared.java`），避免不同模块同名包/文件冲突并保留定位能力。
- `ProjectSource` 增加可选 `module?: string`（仅子模块设置）；用 `Set` 按绝对路径去重；所有模块共享 `maxFiles` 总预算并在 `signal` 中止时返回已收集结果。下游 `apicompat` / `semver` / `mkdocs` / `refactor` / `split` 按包声明或 basename 消费，单模块路径不变，`compareRoot` 与 `currentRoot` 规则对称。
- `COMPAT_NO_SOURCES`（`src/forward/engineering/compat.ts`）文案改为提示根模块与 Gradle 子模块的 `<module>/src/main/{java,kotlin}`，不再只写死根 `src/main/java`；同时把平台专用模块（`NeoForge/`、`Forge/`、`platforms/...`）纳入泄漏过滤规则，并让 `perTarget` / `COMPAT_TARGET_RISK` 只统计过滤后的共享命中，避免把在平台子模块里的 `NeoForge` 合法引用误判为泄漏。

### 2. `recipe-audit` 扫描多模块资源与注册表（`src/forward/recipes.ts`）

- `scanProject()` 复用 `discoverModuleDirs(root)`：根模块保留原来的递归遍历与相对路径/表格短路径（单模块行为与 finding 不变），每个子模块额外扫描自己的 `<module>/src/main/resources/data/**` JSON（Java 注册表源码由根递归遍历覆盖，模块 Java 也参与 ID 扫描），绝对路径去重并共享 `maxFiles`。
- `TAG_PATH` / `POTION_PATH` 兼容可选模块前缀；`displayResourcePath()` 仅剥离根路径前缀 `src/main/resources/data/`，子模块表格行保留完整可追溯路径（如 `Debug/src/main/resources/data/jei/recipe/diamond_shield_decoration.json`）。
- `RECIPE_NONE_FOUND` 文案兼容根与 `<module>/src/main/resources/data/<namespace>/recipe/` 写法。

### 3. 真实样本复测（Cloth Config / JEI，显式 `fabric 1.21.1` / `neoforge 26.1`）

- **JEI `neoforge 26.1`**：`recipe-audit` 由 v4.6 的 `0 recipe file(s)` / `RECIPE_NONE_FOUND` 变为 **2 个**（`Debug/src/main/resources/data/jei/recipe/diamond_shield_decoration.json`、`gold_shield_decoration.json`），目标格式 `RECIPE_CLEAN` + `RECIPE_VANILLA_UNCHECKED`，0 error / 0 warning；`cross-platform-precheck` 由 `COMPAT_NO_SOURCES` 的 `nothing to check` 变为覆盖 **854** 个 `projectSources`（`src/main/{java,kotlin}`；semantic-migrate 统计全部 1296 个 `.java`，含自定义 source set）且 **0 hazards**，无 `COMPAT_NO_SOURCES` / `COMPAT_NEOFORGE_LEAK`。
- **Cloth Config `fabric 1.21.1`**：`cross-platform-precheck` 由 `COMPAT_NO_SOURCES` 变为实际扫描 **150** 个 `.java` 并报告 12 条 `COMPAT_RESOURCELOCATION_CTOR`（均在 `common/src/main/java/...`，是 `ResourceLocation` 旧构造器在显式 1.21.1 目标下的真实规则命中，不是扫描误报）；`recipe-audit` 仍为 0 个配方并给 `RECIPE_NONE_FOUND`（该工程确实无配方 JSON，属正确结果）；整体 `ok:false`（4/4 阶段跑完，1 个阶段有 error issue），不再是 v4.6 的假阴性 `ok:true`。
- `dependency-check` / `semantic-migrate` 数字保持不变；复测未见新的 semantic 异常。完整前后对照见 `docs/reports/2027-01-02-v470-multimodule-scan.md`。

### 4. 回归测试与版本文档

- 新增 `test/v470-multimodule-scan.mjs`（4 项离线合成检查）：多模块 `projectSources`（java/kotlin、去重、`maxFiles`、abort）、多模块 `cross-platform-precheck`（无 `COMPAT_NO_SOURCES` 且平台模块不泄漏）、多模块 `recipe-audit`（命中 `Debug/...` 配方路径且无 `RECIPE_NONE_FOUND`）、纯单模块 `projectSources` 与 `recipe-audit` 的 `relative` / findings 回归守卫。
- `package.json` 与 `src/common/version.ts` 升至 `4.7.0`；`scripts.test` 接入新套件并增加 `features-v470-multimodule-scan` 独立脚本。
- 全量实测 **2439 checks, 0 failed**（83 套件）；README 目录树、测试命令/求和式、`docs/maintenance/checklist.md` 与 `docs/reports/README.md` 索引/checks 链同步为 2439。

## [4.6.0] — 2027-01-02

主题：**Forge 发布线核对、粗版本提示可执行化，以及真实多加载器 Gradle 工程的 migration-check 验收**。这一版没有扩大工具契约，也没有移除任何 v3.x 弃用参数别名；只优化引导文案并用真实工程钉住行为。

### 1. `FORGE_MAJOR_MINECRAFT` 发布线核对（`src/core/minecraft-version.ts`）

- 2027-01-02 核对官方 `files.minecraftforge.net/.../promotions_slim.json` 与 `maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml`：**已核对至 `'68'` (`26.4.1`)，暂无新增唯一映射**，本次不增表项。
- 现有表末项 `'68': '26.4.1'` 与官方最新 `26.4.1` 发布线（`68.0.4`）一致；`26.4-latest` 为 `67.0.8`；Maven 元数据共 5140 个版本，没有已发布主版本号大于 `68`。歧义线 `'49'`（同时服务 1.20.3 与 1.20.4）继续故意留空，未知主版本号仍由调用方显式传 `mcVersion`。
- `test/v460-polish.mjs` 增加黑盒守卫：`67 → 26.4`、`68 → 26.4.1`，而尚未发布的 `69` 不猜测版本。

### 2. `MC_VERSION_COARSE` 用户引导文案（`src/core/preflight.ts`）

- `message` 保留 `selectedVersion.value`、`constraint` 与 `source`，明确写出这是 "a lower bound or coarse range rather than a target version"，并直接提示 `pass mcVersion explicitly to mode="decompile"`，否则映射可能过旧、之后新增的成员仍保持混淆。
- 同一条检查结果里的 `recommendation` 联动：当存在 `MC_VERSION_COARSE` 且 `!obfuscation.native` 且 `obfuscation.verdict !== 'clean'` 时，第一条建议升级为 `with mappingsSource (auto) and an explicit mcVersion … do not rely on the lower bound`；clean 与非混淆 native 分支保持原建议。
- `test/v460-polish.mjs` 覆盖非干净混淆 JAR、洁净 JAR 与 native 不可混淆 JAR 三种分支；`test/v450-version-hints.mjs` 8 项继续全绿。

### 3. 真实多加载器 `migration-check` 验收（`docs/reports/2027-01-02-v460-migration-acceptance.md`）

- 用 Cloth Config（commit `23892946…`，4 个模块 / 4 个 `build.gradle` / 16 条依赖声明）与 JustEnoughItems（commit `7ddc4983…`，10 个模块 / 10 个 `build.gradle.kts` / 8 条依赖声明）实测 `migration-check`。两者都没有 `gradle/libs.versions.toml`，catalog 解析继续由 `test/v430-gradle-deps.mjs` 的 7 项合成验收覆盖。
- autoProbe 对 Cloth 得到 `loaders=[fabric, forge]` / `modId=cloth-config` / `mcVersion=1.19.1`，对 JEI 得到 `loaders=[neoforge, fabric]` / `modId=jei` / `mcVersion=26.4`；这些默认目标不在 `FORWARD_TARGETS`，auto 模式如实只跑 `dependency-check`（1/4），其余三阶段以 `PIPELINE_FORWARD_TARGET_UNSUPPORTED` 跳过。
- 显式传入受支持的 `loader + mcVersion` 后，Cloth（`fabric 1.21.1`、`forge 1.20.1`）与 JEI（`neoforge 26.1`、`1.21.1`）四次运行均 **4/4 阶段完成**，`target` 透传到 recipe-audit / semantic-migrate / cross-platform-precheck，无报错；逐阶段耗时与 findings 见验收报告。
- 验收发现一处范围较大的既有限制并如实记录：recipe-audit 与 cross-platform-precheck 的扫描谓词只匹配工程根下的 `src/main/...`，不会进入多模块子目录。JEI 的 `Debug/src/main/resources/data/jei/recipe/` 有 2 个配方 JSON、子模块共有 1286 个 `.java`，但两者分别报 `RECIPE_NONE_FOUND` / `COMPAT_NO_SOURCES`；本版不扩大修改范围，留待后续版本处理。

### 4. 版本、测试与文档

- `package.json` 与 `src/common/version.ts` 均为 `4.6.0`；新增 `test/v460-polish.mjs`（5 项检查，含 `features-v460-polish` 独立脚本），接在 `scripts.test` 的 `v450-version-hints` 之后。
- 全量实测 **2435 checks, 0 failed**（82 套件）。README 目录树、测试命令/求和式、`docs/maintenance/checklist.md` 与 `docs/reports/README.md` 的索引/checks 链同步为 2435；验收报告写入 `docs/reports/2027-01-02-v460-migration-acceptance.md`。

## [4.5.0] — 2026-12-30

主题：**只有加载器声明的 Forge / NeoForge 包认不出游戏版本，Fabric 链式表的成员名只链上一半，无类 jar 被报成后端故障**。三项缺陷来自 10 个明确开源许可的 mod JAR 的实测（AppleSkin / JEI / KubeJS / Trinkets / ModMenu / EMI / Cloth Config / Architectury / Farmer's Delight / Fabric API）；工具名、模式名、参数名不变，只新增一个错误码 `E_NO_CLASSES` 与一个 finding 码 `MC_VERSION_COARSE`。

### 1. Fabric 链式表的成员名只链上一半（`src/core/mappings.ts`）

- `chainTables` 的 `chainMembers` 只遍历 `base.methods` / `base.fields`，键是混淆短名（Mojang official `a`、`b`…），同一类里互相覆盖，`putMember` 只留最后一条：intermediary 1.21.1 的 `mappings.tiny` 有 41243 行方法记录，解析出来的表只剩 20188 个键，约 51% 的行被吃掉。补齐的 alias 因此永远只覆盖一半成员，Trinkets 3.10.0（fabric 1.21.1）反编译产出里 `method_` 残留 400 处（55 个文件），且 `table.methods` 里一个都查不到。
- 新增 `harvestOverlay(overlayMembers, kind)`：overlay（yarn）表本身以中间名为键（形如 `net/minecraft/class_1799.method_7909`）且完整，只需把 owner 用 `overlay.classes.get(middleOwner) ?? overlay.aliases.get(middleOwner) ?? middleOwner` 翻成可读名，再 `putMemberAlias(base, readableOwner, member, named, kind)` 补进 alias。`chainMembers(base.fields, overlay.fields, 'field')` 与 `chainMembers(base.methods, overlay.methods, 'method')` 之后调用两次。跳过名字含 `$` 的条目；SRG 链不受影响。
- 实测：Trinkets 3.10.0 的 `method_` 残留 **400 → 2**，`class_`、`field_` 均为 0。剩下 2 处是 `@ModifyReturnValue(method = {"method_5260", "method_5236"}, …)`，两个 id 在 intermediary 与 yarn 1.21.1 里都不存在，是 jar 自己指向的陈旧 id。

### 2. 只写了加载器依赖的 Forge / NeoForge 包读不出游戏版本（`src/core/minecraft-version.ts`）

- `collectMinecraftVersionHints` 只认 `minecraft` 依赖、manifest 里的 Minecraft 标题、gradle 属性等；AppleSkin 2.5.1 的 `mods.toml` 只声明 `forge = "[47.0.12,)"`，KubeJS 2101.7.2 只声明 `neoforge = "[21.1.199,)"`，于是 `declaredMinecraftVersion` 为空、`MC_VERSION_UNKNOWN`，`mappingsSource: "auto"` 因算不出 mcVersion 而跳过映射，源码里留着 152 处 `m_` / 43 处 `f_`（AppleSkin 19 个文件）。同 jar 显式传 `mcVersion: "1.20.1"` 时 152/43 → **0/0**，说明 srg 链本身是好的，坏的是版本推断。
- `MinecraftVersionHintKind` 新增 `'loader-derived'`。新增 `FORGE_MAJOR_MINECRAFT` 表（Forge 主版本号 → 游戏版本：47→1.20.1、48→1.20.2、50→1.20.6、52→1.21.1、61→1.21.11、68→26.4.1……数据取自 Forge `promotions_slim.json`）；**刻意不收 49**（同时服务 1.20.3 与 1.20.4）以及 ≤14 的多义行——宁可报 unknown 也不拉错映射。
- 新增 `loaderDerivedHints(loader, constraint, source)`：NeoForge 按版本号构造（20/21 时代 `21.1.199` → `1.21.1`、minor 为 0 时 `1.21`；26.x 时代取前三段并去尾零，`26.4.1.7-beta` → `26.4.1`、`26.1.0.0-alpha.1` → `26.1`）；Forge 查表；Fabric 不从 fabricloader 推。`parseMetadataToml` 现在读 `loaderVersion` 以及 `dependencies` 里字符串或表形式的 `forge` / `neoforge`（`versionRange` / `version` / `version_range`）。
- 打分为 `70 + numericParts(value).length * 10`：高于 `>1.20` 这类粗下界，低于任何显式 minecraft pin / 区间。第一版给 82 压过了显式区间，`test/v420-autoprobe.mjs` 两条断言因此失败，降到 70 后恢复。
- 实测：AppleSkin `declaredMinecraftVersion` 由 undefined 变 `"1.20.1"`、KubeJS 变 `"1.21.1"`，两者的 `MC_VERSION_UNKNOWN` 消失；`mappingsSource: "auto"` 且不传 mcVersion 反编译 AppleSkin 19 个文件 `m_`/`f_` 152/43 → **0/0**，KubeJS 877 个文件三类残留全 0。

### 3. 「下界」不能再冒充「目标版本」

- `isCoarseMinecraftVersionHint(kind)`：`exact`、`loader-derived`、`range-inferred` 之外的提示（如 `lower-bound-exclusive`）视为粗下界。Trinkets 的 `minecraft = ">1.18"` 是作者容忍的最低版本，直接当目标会给 1.21.1 的包下载 1.18 映射。
- `src/core/preflight.ts` 在选中提示为粗下界时追加 low 级 risk `MC_VERSION_COARSE`：`Minecraft … comes from "…" (…), which is a bound rather than a target; mappings downloaded for it may be older than the jar.`
- `src/tool/execute.ts`：`InspectedJar` 增加 `versionHints`，`resolveMcVersion` 优先用 `selectMinecraftVersion(versionHints)` 而不是用正则重解析字符串；未传 `mcVersion` 且选中的是粗下界时，映射加载后追加 warning，说明之后的成员会留在混淆态、建议显式 pin。
- 实测：Trinkets 的 findings 增加 `MC_VERSION_COARSE`；AppleSkin、Farmer's Delight 不受影响。

### 4. 无类 jar 不再被报成后端故障（`src/core/errors.ts`、`src/tool/execute.ts`）

- Fabric API 0.116.19 这类 JiJ 聚合包自己不含 `.class`，Vineflower 空跑 exit 0，之前落成 `E_DECOMPILE_FAILED: Vineflower reported success but produced no files.`，让人去查坏掉的工程；而且空跑前还会先下载一次映射。
- 错误码联合类型新增 `E_NO_CLASSES`。`mode: "decompile"` 在 `classCount === 0` 时直接抛出它，hint 分两支：有 JiJ 载荷时 `It carries N Jar-in-Jar payload(s): pass includeNestedJars: true, or extract one payload and run the tool on it.`，否则建议 `mode="resources"`。`package` 与 `preview` 不触发（它们本来就不依赖宿主的类）；带 `includeNestedJars: true` 时外层捕获后照旧转去处理载荷。
- `test/maintenance.mjs` 中「无类宿主 decompile」的两条断言同步改为期望 `E_NO_CLASSES` 与引用载荷数的 hint（原来钉的是 `E_DECOMPILE_FAILED` 与后端 `` `only` `` hint）。

### 5. 文档与测试

- `src/index.ts` 的 `renameContent` 措辞改为「by passing renameContent=true (default false)」，与 `schema.ts` 一致（原文写 `renameContent=true` 易读成默认开启）。
- 新增 `test/v450-version-hints.mjs`（8 checks，全离线：`zipper.writeZip` 手造 jar）：Forge 47 线 → 1.20.1；显式 minecraft pin 压过 loader 推导；NeoForge 21.1.199 → 1.21.1；NeoForge 26.4.1.7-beta → 26.4.1；Forge 49 线返回 undefined；Fabric 不从 fabricloader 推；`isCoarseMinecraftVersionHint` 对七种 kind 的判定；preflight 对 `>1.18` 报 `MC_VERSION_COARSE`。接入 `package.json` 的 `scripts.test`，并加 `features-v450-version-hints` 脚本。
- 全量实测 **2430 checks, 0 failed**（81 套件）。README、`docs/maintenance/checklist.md`、`docs/reports/README.md` 的 checks 计数同步为 2430（求和式补 `+ 8`）。

## [4.4.0] — 2026-12-22

主题：**反编译改写在 Fabric / Intermediary 场景下从未真正生效**。这一版把 `decompile` 的类名与成员名改写链路修通，并顺手补上两处真实 JAR 暴露的读取缺口。缺陷由 17 个开源 mod JAR 的交叉验证发现：AppleSkin 3.0.6（fabric 1.21）用 `mappingsSource: auto` + `rename: true` 反编译，报告写着映射表已加载 8245 个类、372 项改写，产出却是 `net.minecraft.class_329` 这样的原样 intermediary 名。

### 1. 限定名索引漏掉 alias 拼写

- `src/core/rename.ts` 的 `buildQualifiedMap` 只遍历 `table.classes`，而那张表的键是 Mojang official 拼写（`a`、`b`，全表仅 25 条含 `/`）；Fabric JAR 里出现的是 intermediary 拼写（`net/minecraft/class_329`），它们躺在 `table.aliases`（7788 条）里。于是限定名表只剩 50 条，`net.minecraft.class_329` 查不到，改写静默成 0。
- `buildQualifiedMap` 现在同时索引 alias（新助手 `put(obf, named)` 走两遍），`renameDecompiledSources` 决定文件名时也改成 `table.classes.get(internal) ?? table.aliases?.get(internal)`。

### 2. 只改 import、不改裸用点会产出编译不过的源码

- 修好第 1 项后 import 被改写（`rewrittenFiles=21`），但 `@Mixin(class_329.class)`、`private void renderFoodPre(class_332 context, …)` 仍是混淆名——Vineflower 在方法体与注解里写裸 simple 名，不在 import 里。
- 新增 `rewriteImportedSimpleNames(source, map)`：先从 `^import\s+(?:static\s+)?([\w.$]+);` 收集 simple→可读名对照，用 `maskSource` 屏蔽字符串与注释后按整词替换，并跳过 `import` / `package` 行（否则会把 `import net.minecraft.class_329;` 改成 `import net.minecraft.InGameHud;` 而丢掉限定名）。
- `rewriteSourceFile` 的次序固定为「先裸用点、后限定名」：第一遍时 import 还是混淆态，第二遍才把 import 本身改写成可读名；顺序反了第一遍就没有对照可用。
- 冲突不外溢：可读 simple 名已被另一个 import 占用时（例如 jar 自己也 import 了 `com.other.InGameHud`），该文件保留混淆拼写并记 warning，同时把那个 obf 全名放进新的 `exclude` 列表，靠新助手 `withoutKeys(map, keys)` 从该文件的限定名表里剔除——只警告不剔除的话，第二遍仍会改出两个同 simple 名的 import。

### 3. 链式表的成员名全部没链上

- `src/core/mappings.ts` 的 `chainTables` 先就地覆写 `base.classes`（intermediary→readable），再由 `chainMembers` 用 `base.classes.get(owner)` 去拼 `overlayMembers` 的键——拿到的已经是可读名，而 overlay 的键还是中间名，于是所有链式表的成员改写一律 miss（yarn 1.21 的 20188 条方法里 0 条被链上）。
- 覆写前先留一份 `middleOf = new Map(base.classes)`，`chainMembers` 用 `middleOf.get(owner)` 反查中间名。
- `MappingTable` 新增可选 `fieldAliases` / `methodAliases`（成员版别名字典，键形如 `net/minecraft/class_329.method_1738`），由 `putMemberAlias(table, owner, obf, named, kind)` 在链成功时填充；`rename.ts` 的 `buildMemberMap` / `buildOwnerMemberMap` 一并遍历这两张表，`SRG_MEMBER_NAME` 从 `/^(?:m|f|func|field)_\d+_$/` 扩到 `/^(?:m|f|func|field|method)_\d+_?$/`，因此 Fabric 场景下不再误报 "Mapping table has no SRG-style member names"。

### 4. 实测

- AppleSkin 3.0.6（29 个 `.java`，`useCache: false` 递归统计）：`class_` 353 → **0**，`method_` 156 → 85；剩下 31 个唯一名（`method_1738` 等）经查在 `methodAliases` 里 0 条，是 yarn 本身没给名字，不是漏改。
- 产出可读：`import net.minecraft.client.gui.hud.InGameHud;` / `@Mixin(InGameHud.class)` / `private void renderFoodPre(DrawContext context, PlayerEntity player, int top, int right, CallbackInfo info)`，`ctx.getTicks()` 也一并改写。
- 方法名链接上后 `methodAliases=14586`、`fieldAliases=34409`（20188 个方法里约 72% 有 yarn 名，其余上游未命名）——这个 72% 是上游数据的上限，不是插件的缺口。

### 5. preflight 的 `declaredMinecraftVersion` 读不到 MANIFEST 里的版本

- `src/core/preflight.ts` 只取 `metadata?.minecraftVersion`，而该类字段只在加载器把依赖写成 `depends.minecraft` 一类时才有；AppleSkin / Fabric-Language-Kotlin / EMI 只在 `META-INF/MANIFEST.MF` 的 `Fabric-Minecraft-Version` 里写，KubeJS 的 neoforge 1.21.1 只在 `Implementation-Title` 里带。
- 新增 `declaredMinecraftVersion(metadata, versionHints)`：`metadata?.minecraftVersion` 缺失时回退到 `selectMinecraftVersion(versionHints)?.value`（提示已由 `collectMinecraftVersionHints` 全量采集，之前只是没用上）。`mcVersionCandidates` 与 autoProbe 的行为不变。

### 6. 映射下载失败的原因不再被吞掉

- `src/core/mappings.ts` 的 `fetchBuffer` 把所有传输错误都写成 Node 的 `fetch failed`，真实原因（`ECONNRESET`、`ENOTFOUND`、代理握手超时）藏在 `error.cause` 里——一次代理瞬断看起来和「该版本没发布这套映射」一模一样，排查时无法区分。
- 新增 `networkReason(error)`：递归读取 `cause.code` / `cause.message` / `cause.errors[]`（AggregateError 的每一臂），去重后附在消息里，例如 `Could not download …: fetch failed (ECONNRESET)`。错误码与 hint 不变。

### 7. 测试与版本

- 新增 `test/v440-mapping-chain.mjs`（10 checks，纯离线：`mkdtemp` + 手造 `MappingTable`，不联网）：`chainTables` 成员链接通并写 alias、`buildMemberMap` 解得开 intermediary 成员名、同一个中间名挂两个 owner 时不猜、`buildQualifiedMap` 索引 alias 拼写、`renameDecompiledSources` 改文件名并改写声明、import 与裸用点与成员名三处一致、链上之后不再报 SRG-only 警告、可读 simple 名撞已有 import 时保持原样并报 warning、`rewriteImportedSimpleNames` 跳过 import 与 package 行。接入 `package.json` 的 `scripts.test`（`v430-gradle-deps` 之后、`load.mjs` 之前）与独立 `features-v440-mapping-chain`。
- 全量实测 **2422 checks, 0 failed**（80 套件）。顺带校准了文档计数：`test/v422-string-noise.mjs`（4 项）与 `test/v430-gradle-deps.mjs`（7 项）进了 `scripts.test` 却没进那条求和式，README 的「共 2401 项检查」因此一直偏低；现在 README 两处、`docs/maintenance/checklist.md`、`docs/reports/README.md` 的 checks 链（尾 2422）与实测一致。
- 版本升到 `4.4.0`（`package.json`、`src/common/version.ts`）。

## [4.3.0] — 2026-12-20

主题：**`dependency-check` 支持多模块工程、Kotlin DSL 与 Version Catalog**。只扩展依赖声明的发现、解析、展示与测试；`release-check` 与多模块 `inspectProjectMetadata` 的既有行为保持不变。解决 2026-12-20 真实样本回归报告第 5.3 / 第 6 节遗留项 #6（Cloth Config 与 JustEnoughItems 多子工程读出 `0 dependency declaration(s)`）。

### 1. 多模块构建脚本发现

- 复用并最小导出 `src/forward/util.ts` 的 `discoverModuleDirs`：从 `settings.gradle(.kts)` 的 `include`、`projectDir` 重定向与常见子模块目录（`common` / `fabric` / `forge` / `neoforge` / `quilt` / `api` / `modules/*` / `subprojects/*` 等）BFS 发现全部子模块；跳过 `build`、`.gradle`、`node_modules`、`run` 等产物目录。
- `runDependencyCheck` 扫描根目录及发现的全部子模块的 `build.gradle` / `build.gradle.kts`；每个依赖记录保留所属模块目录 `module` 与相对来源文件 `file`（如 `fabric/build.gradle`、`NeoForge/build.gradle.kts`），报告表格增加 `source` 列，`data` 增加 `modules` / `buildFiles`。

### 2. Kotlin DSL / Groovy 变体与 Version Catalog

- 新增保留换行的注释剥离与轻量 token 扫描，不执行 Gradle：支持 `implementation("g:a:v")`、命名参数 `group = "…", name = "…", version = "…"`（含 Groovy `group: '…'`）、括号与无括号写法、单/双引号、多行参数、`//` 与 `/* */` 注释；配置集对齐并扩展为 `implementation` / `api` / `compileOnly` / `compileOnlyApi` / `runtimeOnly` / `mod*` / `test*` / `annotationProcessor` / `kapt` / `ksp` / `include` / `localRuntime` / `jarJar` / `shadow` / `bundle`。
- 支持 `platform(...)`、`enforcedPlatform(...)`、`project(...)`、`libs.<alias>`、`libs.bundles.<alias>`；`${property}` / `$property` 结合根目录与子模块 `gradle.properties` 插值，未解析的占位符原样保留。
- 新增 `parseVersionCatalog` 解析 `gradle/libs.versions.toml` 的 `[versions]`、`[libraries]`（字符串与内联对象 `module` / `group` + `name` / `version.ref` / 字面 `version`）与 `[bundles]`；别名按 Gradle 规范化规则把 `.` / `-` / `_` 归一化后匹配。子模块可继承根 catalog 或在自身 `gradle/libs.versions.toml` 覆盖；`libs.*` 无法解析时保留 `symbol` 为原始符号名（`kind: 'unresolved'`），不会静默丢弃；损坏 catalog 发出 `DEP_CATALOG_INVALID` warning 并继续扫描。

### 3. 兼容边界与保守告警

- 所有既有 finding 码与报告结构保持向后兼容；已解析的外部依赖坐标仍以 `group` / `artifact` / `version` 输出；`project(...)` 与未解析符号单独归入 `kind: 'project'` / `kind: 'unresolved'`，不参与 `DEP_VERSION_CONFLICT` / `DEP_LOADER_MIX` 误报。
- 同一模块内不同显式版本仍是 error 级 `DEP_VERSION_CONFLICT`；同一 `group:artifact` 仅在**不同子模块**出现不同版本时降级为 warning（附模块列表），避免多加载器/多 MC 目标工程被误判为冲突 error；`DEP_DUPLICATE` 仅在同一个模块内重复声明时报告。
- `DEP_LOADER_MIX` 改为按模块判定：同一模块同时含 Forge 与 NeoForge 构件仍报 error，而不同子模块各自使用一种加载器不再误报；`DEP_MC_MISMATCH` / `DEP_RANGE_MISMATCH` / `ID_CONFLICT` 等既有检查逻辑不变。仅改动 `src/forward/checks.ts`、`src/forward/util.ts` 的导出、测试与版本/文档同步，未改其他无关模块。

### 4. 测试与版本

- 新增 `test/v430-gradle-deps.mjs`（7 checks，无外网）接入 `package.json` 的 `scripts.test` 与独立 `features-v430-gradle-deps`：覆盖单模块 Kotlin DSL（命名参数/`modImplementation`/注释忽略）、Version Catalog（`[versions]` + 字符串与对象 libraries + bundles + 未知符号保留）、Cloth 风格多加载器 Groovy 根目录（子模块汇总/来源文件/跨模块版本差异降级 warning）、JEI 风格 Kotlin 多子工程（`settings.gradle.kts` 大驼峰 include + `projectDir` 重定向 + `project(":Common")` 不误报）、既有 Groovy 单模块回归、损坏 catalog 与空子模块容错、单模块版本冲突仍为 error。
- 版本升到 `4.3.0`（`package.json`、`src/common/version.ts`）。

## [4.2.2] — 2026-12-20

主题：**clean JAR 字符串加密启发式降噪（shaded 第三方库与未使用编解码 helper 不再误报）**。解决 2026-12-20 真实样本回归报告第 6 节遗留项 #5（Cloth Config 15.0.166 NeoForge JAR 因 shaded SnakeYAML 的 `Base64Coder.decodeString` / `UriEncoder.decode` 触发 `STRINGS_ENCRYPTED` 与 `PIPELINE_STRING_ENCRYPTION`）。

### 1. `analyzeStrings` / `runStrings` 降权未使用与 shaded 库 helper

- `src/audit/modes-core.ts` 新增 `SHADED_LIBRARY_PATTERN` / `isShadedLibraryClass`，识别常见 shaded / relocated / 第三方工具库包（`.shadowed.` / `.shaded.` / `.repackage.` / `.relocated.` / `.libs.` / `org.yaml.snakeyaml.` / `org.apache.commons.` / `com.google.common.` / `com.google.gson.` / `io.netty.` / `org.slf4j.` 等）。
- `StringDecryptor` 新增可选字段 `shaded?: boolean` 与 `suppressedReason?: 'unused' | 'shaded-library'`；所有候选仍保留在 `analysis.decryptors` 并输出 `STRING_DECRYPTOR` info（被降权项附 `[unused]` 或 `[shaded library]` 后缀以便审计）。
- 降权边界保守，不漏报真混淆：
  - 若存在 `strongMarkers`（`javax/crypto/Cipher`、`SecretKeySpec`、`RC4`、`AES`），绝不降权，仍判 `strong-encryption`。
  - `usesCrypto && method.name.length <= 3` 的混淆短名解密器绝不降权。
  - 仅在无 `strongMarkers` 时，将「0 调用点且无加密字面量」标为 `unused`，将「shaded 包内调用点 ≤ 5 且加密字面量占比 < 15%」标为 `shaded-library`。
- `verdict === 'plaintext'` 且存在被降权项时，新增 info finding `STRINGS_DECRYPTOR_SUPPRESSED` 说明仅命中未使用/shaded 库 helper。

### 2. `analyzePipeline` 对齐有效解密器

- `src/audit/pipeline.ts` 的 `string-encryption` 层改为仅由 `activeDecryptors.length > 0`（未降权）、`encryptedRatio >= 0.15` 或 `strings.verdict === 'strong-encryption'` 触发，避免单个零调用点或低使用率的 shaded 库 helper 给洁净 JAR 加上 weight 22 的 `string-encryption` 层。

### 3. 测试与版本

- 新增 `test/v422-string-noise.mjs`（4 项，无外网），接入 `package.json` 的 `scripts.test`（覆盖 shaded SnakeYAML 0/2 调用点降噪、非 shaded 未使用 helper 降噪、非 shaded 活跃解密器仍触发、shaded 包下强加密 API 仍触发）。
- 版本升到 `4.2.2`（`package.json`、`src/common/version.ts`）。

## [4.2.1] — 2026-12-20

主题：**挂载映射的 `decompile` 阶段默认改写 SRG 成员引用 + `autoProbe()` 透传 `obfuscation.pipeline` 摘要**。只包含 2026-12-20 真实样本回归报告第 6 节的两个最小修复；Cloth Config 字符串启发式噪声、多模块依赖解析等其他遗留不在本版范围内。

### 1. `decompileStage` 在挂载映射时默认 `renameContent: true`

- `src/workspace/pipeline.ts` 的 `decompileStage` 在 `spec.usesMapping === true` 且本轮 `mappingArgs` 非空时，在 `...mappingArgs` 之后、`...spec.args` 之前默认注入 `renameContent: true`。`reverse-inspect` 等挂载了映射的工作流因此会实际改写反编译源码中的 SRG 成员引用（`m_\d+_` / `f_\d+_`），不再只重命名文件与类型声明；`spec.args` 仍可显式传入 `renameContent: false` 关闭；未挂载映射（`mappingArgs` 为空）的 clean JAR 不会开启。
- 不覆盖 `rewriteMixinStrings`，保持 `src/core/rename.ts` 的 `'auto'` 默认：带 `remap = false` 的 Mixin 注解字符串按原样保留并继续给出 warning，其余 `@Inject` 成员字面量正常改写。`decompileStage` 改为导出，供回归测试直接驱动。

### 2. `autoProbe()` 透传 `obfuscation.pipeline`

- `src/workspace/autoprobe.ts` 的 `ProbeObfuscation` 新增可选 `pipeline?: ObfuscationPipelineSummary`（复用 `src/types.ts` 的现有类型）。`probeJar` 在 `assessment.pipeline` 存在时透传摘要并浅拷贝 `layerIds`（`{ ...assessment.pipeline, layerIds: [...assessment.pipeline.layerIds] }`），`nativeEra` 与非 `nativeEra` 两个分支一致处理，外部修改返回值不会污染 `preflight`；零分 clean JAR 仍不产生 `pipeline`；`probeWorkspace` 保持不添加。

### 3. 测试与版本

- `test/v420-obfuscation.mjs` 由 4 项增至 6 项：断言边界混淆 JAR 的 `autoProbe().obfuscation.pipeline` 与 `preflight.obfuscation.pipeline` 的 `layers / layerIds / difficulty / band` 一致，且副本的 `layerIds` 独立；零分 `demo-fabric.jar` 的 `obfuscation.pipeline` 保持 `undefined`。
- 新增 `test/v421-fixes.mjs`（4 项，无外网）：用本套件自写并用本机 `javac --release 17` 编译的 Java 注解/类与最小 TSRG 映射表驱动 `decompileStage`，验证挂载映射默认改写成员调用与字段引用（并保留 `remap = false` Mixin 字符串、改写其余 `@Inject` 字面量且给出 warning）、`spec.args: { renameContent: false }` 显式关闭、以及未挂载 `mappingArgs` 时不改写。接入 `package.json` 的 `scripts.test`（`features-v421-fixes`）。
- 版本升到 `4.2.1`（`package.json`、`src/common/version.ts`、README / checklist / 报告索引 checks 链与 `docs/FULL-SOURCE.md` 同步）。**测试**：全量 77 套件 / 2401 checks 全绿。

## [4.2.0] — 2026-12-20

主题：**修复混淆 JAR 前置探测误判 + `migration-check` 的 forward target 透传 + `autoProbe` 元数据精度与多加载器工程识别 + `action:"route"` 意图推荐与前提检查**。7 个工具、105 个模式不变；`autoProbe` 的 `needsMapping` 不再把 moderate 级混淆的模组误判为 `clean`，自动探测的 Gradle 工程也不会再静默回退到 `neoforge 1.21.1`，JAR 的 `mcVersion` 与 Gradle 工程的 `loader` / `modId` 不再粗粒度或为空；`route` 对反混淆/反编译目标优先推荐 `reverse-inspect`，短迁移目标优先 `migration-check`，且不再对已有工程目录误报缺少 target。

### 1. 前置混淆探测与 `obfuscation-pipeline` 信号对齐

- `src/core/preflight.ts` 的 `assessObfuscation` 不再只采样前 800 个类（移除 `MAX_OBFUSCATION_SAMPLE`），改为统计 JAR 内全部类名：短名占比（`a`、`aa`、`class_123` 等）按全部类计算，`score >= 0.25` 仍为 `lightly-obfuscated`、`>= 0.60` 仍为 `heavily-obfuscated`；同时新增「单字符类名」信号，它对应 `obfuscation-pipeline` 的 rename 层判据。无短名的洁净 JAR 分数仍为 0，不受影响。
- 新增边界二次校验（`confirmBoundaryWithPipeline`）：当名字分数判 `clean`、非 26.1+ 无混淆 era、且 `0.10 <= score < 0.25` 时，`scanPreflight` 用 audit 侧同一个 `obfuscation-pipeline` 加权层模型（rename / 元数据剥离 / 字符串加密 / 控制流 / synthetic 噪声等，0–100）复核：
  - pipeline 判 `moderate`（20–44）或更重 → 从 `clean` 升为 `lightly-obfuscated`（`heavy`/`hardened` 升为 `heavily-obfuscated`），`autoProbe` 的 `needsMapping` 随之为 `true`，`suggestedMappingSource` 按加载器给出（Forge/NeoForge → `srg`），工作流据此挂载映射表；Inventory Profiles Next 的 `179/800` 短名（整体约 18%）+ 3 层 / 26 分 moderate 正属此列。
  - 只有 `light`（<20，例如仅 `synthetic-noise` 一层）的边界样本保持 `clean`、`needsMapping:false`，避免把正常的洁净开源模组误判为需要映射。
  - 二次校验结果写入 `obfuscation.pipeline`（`{ layers, layerIds, difficulty, band }`，类型 `ObfuscationPipelineSummary` 定义在 `src/types.ts`），`signals` 同时带名字分数与 pipeline 的证据；复核自身失败时只追加 `obfuscation-pipeline second opinion unavailable: …` 信号，不改原 verdict。
- 新增 `test/v420-obfuscation.mjs`（4 项）：18% 短名（含 4 个单字符名）+ 元数据剥离 + synthetic 的合成 Forge JAR 在 score 0.18 下被 pipeline 复核升为 `lightly-obfuscated`、`autoProbe` 给 `needsMapping:true` / `srg`；同样 score 0.18 但保留 `SourceFile`、仅 synthetic-noise 的洁净边界样本保持 `clean` / `needsMapping:false`；零分 `demo-fabric.jar` 不触发全量复核。

### 2. `migration-check` 透传 forward target，不再静默回退

- `src/workspace/workflows.ts` 补全依赖 forward target 的阶段声明：`migration-check` 的 `recipe-audit`、`semantic-migrate`、`cross-platform-precheck` 均标 `usesForwardTarget: true`；`release-full` 标 `recipe-audit`、`cross-platform-precheck`、`release-check`；`fix-loop` 标 `cross-platform-precheck`、`recipe-audit`。不读取 target 的 `dependency-check`、`perf-scan`、`refactor-patch` 不标。修复了 `recipe-audit` 漏标导致的 `RECIPE_LOADER_MISMATCH`（fabric 工程却按 `target is neoforge 1.21.1` 审）以及后续 `cross-platform-precheck` 的 `COMPAT_NO_SOURCES` 误导性读数。
- `src/workspace/pipeline.ts` 对自动探测的 workspace 记录 `forwardTargetProblem`：`loader` / `mcVersion` 未解析、或 `${loader} ${mcVersion}` 不在 `FORWARD_TARGETS` 时，不再静默省略 target 让 forward schema 落到默认 `neoforge 1.21.1`；声明 `usesForwardTarget` 的 forward 阶段在 gate 之后直接终止跳过（`skipped: true, skipTerminal: true`），reason 写明探测值/缺失项、不在支持范围且未回退默认值，并追加 warning `PIPELINE_FORWARD_TARGET_UNSUPPORTED`（suggestion 提示传 `loader` / `mcVersion` 覆盖或改用受支持 target）。这些阶段不会调用 forward，因此不会产生误导性的 `RECIPE_LOADER_MISMATCH` / `RECIPE_CLEAN` / `COMPAT_NO_SOURCES`；`dependency-check` 仍照常运行，报告 `ok: true`。旧 checkpoint 中这些阶段的结果不能绕过当前 unsupported 判定。fixed 预设（`release-full` / `fix-loop` 等不做 autoProbe）保持原行为。
- `test/v400-workflow.mjs` 由 28 项增至 31 项：断言内置预设的 `usesForwardTarget` 声明、`recipe-audit` 与自定义工作流收到探测到的 `fabric 1.21.1` target；`fabric 26.3` 不受支持组合和 `loader` / `mcVersion` 均缺失的工程都跳过后三个 target 相关阶段、给出 `PIPELINE_FORWARD_TARGET_UNSUPPORTED` 与清晰原因、不出现默认 `neoforge 1.21.1` 的配方/兼容性 findings。

### 3. `autoProbe` 的 JAR 精确版本与 Gradle 单/多加载器元数据

- 新增 `src/core/minecraft-version.ts`：`collectMinecraftVersionHints` 从 JAR 内全部 loader 元数据（`fabric.mod.json`、`quilt.mod.json`、`META-INF/mods.toml`、`META-INF/neoforge.mods.toml`）、`MANIFEST.MF` 的 Minecraft 属性与 `Implementation-Title` / `Implementation-Version`、打包的 `gradle.properties` 与 Maven `pom.properties` 收集版本约束；`parseMinecraftVersionConstraint` 区分精确版本、下界/上界、通配符与区间，对窄区间 `[1.20,1.20.2)` 推断出其中唯一的补丁版本 `1.20.1`，`selectMinecraftVersion` 按证据强度选出最精确版本（裸精确 > 推断 > 下界 > 上界，约束里的 `${…}` 占位符跳过）。
- `src/core/preflight.ts` 的 `versionCandidates` 接入上述 hints：manifest 的 `Implementation-Version` 只有看起来像 Minecraft 版本时才采纳（不再把 Mod 自身的 `15.0.166-neoforge` 当成 MC 版本），`mcVersionCandidates` 保留全部候选。
- `src/forward/util.ts` 新增 `inspectProjectMetadata`（`detectFlavor` / `detectModId` 保持旧签名并复用它）：单工程会读取 `src/main/resources/{fabric.mod.json,quilt.mod.json,META-INF/{mods.toml,neoforge.mods.toml}}` 与 `src/client/resources` 变体，`modId` 不再漏掉 Fabric 工程的 `fabric.mod.json`；多加载器根目录解析 `settings.gradle(.kts)` 的 `include`（含 `projectDir` 重定向）并 BFS 发现 `subprojects/common/fabric/forge/neoforge` 等子模块，按模块元数据与构建脚本聚合出去重后的 `loaders` 列表，同时从根 `gradle.properties`、子模块 `gradle.properties` 与全部元数据里确定 `mcVersion` / `modId` / `mainPackage`。
- `src/workspace/autoprobe.ts`：`AutoProbeResult` 新增可选 `loaders`（多加载器工程的完整列表，`loader` 为首个），workspace 的 `mcVersionSource` 区分 `gradle.properties`、`metadata` 与 `override`，JAR 的 `pickJarVersion` 优先用版本 hints 并把证据（值、来源、约束类型）写入 `evidence`。
- 新增 `test/v420-autoprobe.mjs`（7 项）：单加载器 Fabric 工程（无 `mod_id`，`modId` 取自 `fabric.mod.json`）；`settings.gradle` 多加载器根目录聚合 `fabric + forge` 与 `multi_loader`；无 `settings.gradle` 的 `subprojects/` 布局聚合 `fabric + neoforge`；Fabric 依赖数组选 `1.21.1`；Forge 窄区间 `[1.20,1.20.2)` 推断 `1.20.1`；NeoForge 元数据为占位符时从 `MANIFEST.MF` 取 `1.21.1`；检测 loader 为 Fabric 但另一个元数据文件含更精确约束时从全部元数据合并选版本。

### 4. `action="route"` 意图推荐与前提检查

- `src/registry/intent.ts` 扩充 pipeline 的反编译/反混淆/逆向/字符串/安全审计/迁移/升级/跨版本等关键词，并新增意图判定：`analyzeReverseIntent` 将反混淆、去混淆、逆向、字符串静态查看，以及带混淆/字符串上下文的纯反编译视为强反向意图，把 `mc_mod_workspace/pipeline` 提到 0.88 并建议 `preset:"reverse-inspect"`；仅询问类结构大纲时 `decompile_mc_mod_jar/decompile` 仍保持第一、reverse-inspect 留在备选。安全审计类 JAR 目标仍推荐 `security-audit`（0.84）。
- `analyzeMigrationIntent` + `choosePipelinePreset`：短迁移/升级/跨版本/port 目标在工程目录上把 pipeline 提到 0.88、`preset:"migration-check"`，不再被 `semantic-migrate` 反超；只有明确出现“语义迁移 / semantic-migrate”时 `semantic-migrate` 仍排第一，pipeline 作为较低分备选保留。
- `preconditionsFor` 接收 `hasTarget`：已提供有效 JAR 或工程目录时不再提示缺少 `target`（修复“已给工程目录仍报缺 target”）；仅在确实没有可用输入路径时列出对应提示。JAR 管线的 `iOwnTheRights` 前提仍保留且不代填。
- 新增 `test/v420-route.mjs`（10 项，中英文）：反混淆/逆向/反编译/结构大纲/安全审计推荐；短迁移多表述（含 migrate / upgrade / port / 跨版本）以及显式语义迁移的排序；同时断言缺失前提中不再出现已满足的 target、且 consent 不被代填。

**测试**：新增 `test/v420-obfuscation.mjs`（4 项）、`test/v420-autoprobe.mjs`（7 项）与 `test/v420-route.mjs`（10 项），`test/v400-workflow.mjs` 增至 31 项；接入 `npm test` 后全量 76 套件 / 2395 checks 全绿。版本升到 `4.2.0`。

## [4.1.0] — 2026-12-18

主题：**pipeline 断点续跑与 SARIF 导出、剩余收敛处置落地、真实开源样本回归**。7 个工具、105 个模式不变；`mc_mod_workspace` 的 `pipeline` 新增可落盘的阶段级检查点与结果导出。

### 1. pipeline 断点续跑（`checkpoint` / `resume`）

- 运行 `mode="pipeline"` 时传入 `checkpoint="<key>"`：每个阶段结束后把已完成阶段的结果与执行轨迹写入 `<storeRoot>/checkpoints/<key>.json`（`mode:"pipeline"`，`payload` 含版本、fingerprint、target、workflow 摘要、`results` 与 `trace`）；`write:false` / dryRun 不落盘。
- 再次调用同一 `checkpoint` 并设 `resume:true`：只恢复成功且未跳过、仍属当前定义的阶段（`ok===true && !skipped`），标记 `resumed:true`、`durationMs:0`，trace 状态为 `resumed`，下游 `inputs` 可从恢复后的 `$stages.<id>.data` 取值；成功后继续执行其余阶段。
- 身份校验：fingerprint 覆盖规范化工作流定义、目标身份（路径 / 类型 / loader / mcVersion / modId / sha256）与运行选项（cwd、mappingsPath、mappingsSource、mcVersion、loader、modId、outputDir）；不同工作流或目标 resume 时返回 `PIPELINE_CHECKPOINT_MISMATCH`（summary `checkpoint not reusable`）且**不覆盖**原检查点。缺键 resume → 警告 `PIPELINE_CHECKPOINT_MISSING` 从头跑；`resume:true` 缺 `checkpoint` → `E_BAD_ARGUMENT`；写盘失败 → `PIPELINE_CHECKPOINT_WRITE_FAILED`（不致命）。
- `mc_mod_workspace` 的 `checkpoint` 动作（list/show/clear）识别 pipeline 检查点：`show` 报告剩余阶段并提示 `mode="pipeline", checkpoint=..., resume=true`；原有 taint-flow sweep 检查点语义不变。

### 2. workflow findings 导出 SARIF（`sarifPath`）

- `pipeline` 接受 `sarifPath`（相对 cwd 或绝对路径）：在合并各阶段 findings 后、追加导出 finding 之前调用 `toSarifLog(report)` 生成 SARIF 2.1.0（driver `dsh-mc-decompiler`，版本取 `PLUGIN_VERSION`），写入文件并记入 `report.files`（action `created`）；finding `PIPELINE_SARIF_WRITTEN`，`data.sarif` 给出 `{requested,path,written,dryRun,results,rules}` 与计数。
- `write:false` / dryRun 不写文件，只报告 `PIPELINE_SARIF_DRY_RUN` 与将写入的结果/规则数；目标不可写时 `PIPELINE_SARIF_WRITE_FAILED`，阶段结果与报告状态不受影响；`sarifPath` 仅 pipeline 模式可用。

### 3. 剩余 absorb / narrow 处置落地（兼容保留）

- `decompile` 的 `graph` 视图在 Mermaid 图之外同时输出 `uml`（可由 `umlFormat` 选 `plantuml` / `markdown` / `both`），旧 `uml` 模式作为兼容别名保留；`audit` 的 `dataflow` 新增 `view:"usages"`，旧 `constants` 模式行为与输出保持不变；`rules` / `bytecode-rules` 收归 `semantic-rules` 的 `pattern` / `sequence` 方言（旧模式仍可用，报告附 `data.dialect` 与 `absorbedMode`）。
- `toolkit.api` 复用 forward engineering 的 `apisurface` 提取器（仍输出 `API.md`）；`toolkit.junittest` 定位为 `@GameTest` 骨架（JUnit 用例交由 `branch-tests`），`toolkit.packcheck` 将重复注册 / lang / model 类检查分别指向 `dependency-check` / `langcheck` / `registry-graph`；`author.check` 收窄为结构检查，`scope:"structural"`，陈旧 API / loader import 检查复用 `cross-platform-precheck`。
- 新增 `test/v410-convergence.mjs`（11 项兼容与行为检查），并重新生成 `docs/design/v400-mode-convergence.md`。

### 4. 真实开源样本回归（任务 3）

- 用 **7 个公开开源 JAR**（6 个洁净对照 + 1 个真正混淆的 Inventory Profiles Next Forge 1.20.1，AGPL-3.0-or-later）与 **3 个真实开源 Gradle 工程**（ModMenu MIT、Cloth Config LGPL-3.0-only、JEI MIT），实跑 `autoProbe`、`mc_mod_workspace` 的 `action:"route"` 与 `reverse-inspect` / `security-audit` / `migration-check` 三个自动预设。本轮只测量并记录误判，不改产品代码。报告：[docs/reports/2026-12-18-v410-real-sample-regression.md](reports/2026-12-18-v410-real-sample-regression.md)。
- 主要误判：混淆 JAR 探测得分 0.22 低于 `lightly-obfuscated` 阈值 0.25 被判 `clean`、`needsMapping:false`（后续 `obfuscation-pipeline` 阶段却判 3 层 / moderate 26/100），未挂映射导致 932 个反编译文件仍是混淆名；JAR 的 `mcVersion` 粗粒度（1.21 / 1.20）或为空；ModMenu 工程 `modId` 为 null，Cloth Config 多加载器根目录 `loader` / `modId` 均为 null；`route` 对“反混淆 / 反编译”类目标不推荐 `reverse-inspect`，对短迁移目标偏向 `semantic-migrate`，且已给工程目录时仍误报缺少 target 前提；`migration-check` 三个工程全部回退到 `neoforge 1.21.1`（`recipe-audit` 未标 `usesForwardTarget`，不在 `FORWARD_TARGETS` 的探测组合不传 target、forward 默认 `neoforge 1.21.1`），出现 `RECIPE_LOADER_MISMATCH` / `COMPAT_NO_SOURCES`。
- 正向读数：`security-audit` 在 FerriteCore（约 71 ms，6/6 阶段）与 ModMenu（约 178 ms，6/6 阶段）通过；`route` 对安全、许可证、污点、配方目标命中正确，且缺失 `iOwnTheRights` 时从不代填。
**测试**：新增 `test/v400-resume.mjs`（19 项：schema 校验、失败后保存、恢复续跑、fingerprint 不匹配保护、缺键/干跑、checkpoint show/list/clear、SARIF 结构/干跑/写入失败）与 `test/v410-convergence.mjs`（11 项）。版本升到 `4.1.0`；`package.json` 增 `features-v400-resume`、`features-v410-convergence` 并接入 `npm test`。73 套件 / 2358 checks，全绿（`npm test`）。


## [4.0.0] — 2026-12-16

主题：**跨工具路由与声明式工作流引擎**。在 v3.1.0 之上把入口路由（kind 校验 + 收敛转发 + 意图路由）、可编排的 DAG 工作流引擎与 4.x 契约边界收成正式版。7 个工具、105 个模式不变。

### 1. 入口路由中间件（第 2 步资产转正）

- `src/registry/routes.ts`、`routing.ts`、`middleware.ts`：`createRoutedTools()` 把 7 个工具的 `execute` 各包一层。主目标的真实 kind（`.jar` / 目录）与 `MODE_BY_REF` 声明的 `inputKind` 不符，或命中已收敛的旧模式时，自动转发到目的地**原始** `execute`（单跳，不递归），并把出处写入响应 `meta.redirectedFrom`（`from` / `to` / `reason` / `cluster` / `targetKind` / `declaredInputKind` / `parameterAlignment` / `droppedArgs` / `note`），同时在 `notes` 追加 `[routing] …`。
- 3 条收敛重定向 + 1 条收敛别名：`decompile_mc_mod_jar/risks` → `mc_mod_audit/risk-report`；`decompile_mc_mod_jar/strings` → `mc_mod_audit/strings`（`minLength` → `minStringLength`）；`mc_mod_bridge/version-diff` → `mc_mod_forward/api-compat`（`sourceDir` → `compareWith`，`libraryDir` → `root`）；`mc_mod_toolkit/changelog` → `decompile_mc_mod_jar/diff`（`alias`，需调用方已带 `iOwnTheRights: true`；`left` / `leftPath` → `target`，`right` / `rightPath` → `compareTarget`）。
- 3 条跨层对口：`mc_mod_audit/arch-map`（目标为目录）→ `mc_mod_toolkit/arch`（需 `iUnderstandOriginality: true`）；`mc_mod_toolkit/arch`（目标为 jar）→ `mc_mod_audit/arch-map`（需 `iOwnTheRights: true`）；`mc_mod_bridge/version-diff`（两侧为 jar）→ `mc_mod_audit/bytecode-diff`（需 `iOwnTheRights: true`）。
- 新增错误码 `E_TARGET_KIND_MISMATCH`；目的地工具未启用时返回该工具的禁用码（`E_AUDIT_DISABLED` 等）与开启 `enableXXX: true` 的提示。中间件从不代填 `iOwnTheRights` / `iUnderstandOriginality`。
- 四个报告 schema（decompile / authoring / module / toolkit）与 `DecompileReport` / `ModuleReport` / `ReportEnvelope` 声明可选 `meta`（`ROUTING_META_SCHEMA`）。
- `ROUTING_META_SCHEMA` 的可空 `targetKind` 用 `oneOf: [{ type: "string", enum: ["jar", "workspace"] }, { type: "null" }]` 表达：真实 DSH 0.3.0-rc.2 的工具注册表只接受单一 `type` 字符串，`type: ["string", "null"]` 会让插件整条挂载失败（`JsonSchemaError`）；`test/v400-routing.mjs` 增加 2 项回归检查，扫描 7 个工具的参数 / 输出 schema 与四份报告 schema 不得再出现 `type` 数组。
- 为了接上收敛别名，`decompile_mc_mod_jar` 的 `diff` 模式现在接受**源码目录**作为主目标 `target`：目录直接作为左树（不再过 jar 门，报告不含 `jar` / `loader` / `metadata`），右侧仍由 `compareWith` / `compareTarget` 给源码树或 jar；两份源码树直接走同一套 diff 引擎与 HTML 输出，jar 作目标时的旧行为与报告形状保持不变。未带 `iOwnTheRights: true` 的 `changelog` 调用保持原样在 `mc_mod_toolkit` 内执行，不转发。

### 2. 意图路由层（`mc_mod_workspace` action="route"）

- 新模块 `src/registry/intent.ts`：`routeIntent({ text?, target?, cwd? })` 按用户输入（JAR 路径、工程目录、崩溃日志、自然语言目标）与关键词/崩溃栈规则打分，结合目标 kind 调整候选，返回 `intent`、`targetKind`、`target`、最多 6 个 `candidates`（含 `score` / `reasons` / `inputKind` / `missingPreconditions` / `suggestedArgs`）、`recommended`、`missingPreconditions`、`nextSteps`。从不把 `iOwnTheRights` / `iUnderstandOriginality` 写进建议参数。
- 规则对 `安全审计` / `迁移` 等目标给出 `pipeline` 预设建议：JAR 安全/混淆类 → `security-audit`，其它 JAR → `reverse-inspect`，工程目录 → `migration-check`；崩溃文本建议 `explain` 并回填 `error`。
- `mc_mod_workspace` 新增第 13 个 action `route`（mode 仍为 `workspace`）：报告 `summary` / `data`（`intent` / `targetKind` / `target` / `recommended` / `candidates` / `missingPreconditions` / `Route candidates` 表）与 `INTENT_ROUTED` / `INTENT_NO_MATCH` finding；`workspaceParameters` 新增 `text`。
- 配置新增 `enableIntentRouting`（默认 `true`）：开启时 `apply()` 注册 system prompt 段 `tool:v4-intent-routing`（order **122**，排在 7 个工具段 115–121 之后）；关闭时不注册该段，且 `action="route"` 抛新错误码 `E_INTENT_ROUTING_DISABLED`。

### 3. 声明式 DAG 工作流引擎

- `src/workspace/workflows.ts`：6 条内置预设不变（`audit-full` / `release-full` / `fix-loop` / `reverse-inspect` / `migration-check` / `security-audit`）；stage 的 `tool` 扩为 `decompiler | audit | forward | bridge`；新导出 `FAILURE_POLICIES`、`MAX_WORKFLOW_STAGES = 32`、`normalizeWorkflowDefinition()`。
- `pipeline` 新增 `workflow` 参数（对象或 JSON 字符串）：最多 32 个 stage；每步 `{ id?, tool, mode, needs?, when?, onFailure?, targets?, deep?, usesMapping?, usesForwardTarget?, patchFromFindings?, args?, inputs? }`。`id` 缺省为 mode，重复拒绝；`needs` 缺省为上一个 stage，显式 `[]` 为根；未知依赖与环报 `E_BAD_ARGUMENT`。`accepts` 缺省 `["jar","workspace"]`；含 decompiler/audit stage 或显式 `requiresOwnership: true` 时按 JAR 所有权闸门校验 `iOwnTheRights`。
- 新模块 `src/workspace/conditions.ts`：不依赖 `eval` 的递归下降条件求值器，`when` 支持 `||` `&&` `!` `==` `!=` `>=` `<=` `>` `<`、括号、字符串/数字/布尔/null 与点路径；作用域为 `target`、`targetKind`、`probe`、`mapping`、`preset`、`stages.<id>.{ok,skipped,degraded,reason,summary,findings,findingCount,data}`。
- 跨阶段输入 `inputs`：值以 `$$` 开头为字面量（去掉一个 `$`），以 `$` 开头按作用域解析（如 `"$probe.modId"`、`"$stages.<id>.data.<field>"`）；解析不到的输入使该 stage 跳过并记 warning `PIPELINE_INPUT_UNAVAILABLE`（`data.missingInputs`）。
- 失败策略 `onFailure`：`continue`（默认，记 `PIPELINE_STAGE_FAILED` 后继续）、`skip`（传递性跳过下游并注明原因）、`degrade`（stage 标 `degraded: true` 并记 `PIPELINE_STAGE_DEGRADED`，下游照常运行）、`abort`（其余 stage 以 `skipped` 记录原因 `aborted after stage "<id>" failed`）。
- 执行轨迹 `trace`：每步记录 `step`、`id`、`tool`、`mode`、`status`（`ran` / `failed` / `degraded` / `skipped`）、`ok`、`skipped`、`degraded`、`reason`、`needs`、`onFailure`、`when`、`durationMs`、`summary`、`startedAt`；写入 `data.trace`、挂接报告 payload，并在自定义工作流的 `data.tables` 中追加 `Execution trace` 表（内置预设的表结构保持兼容）。`data.workflow` 记录定义快照，`data.stages` 按声明顺序、`stage` 字段为 stage id，findings 前缀为 `[<id>] `。
- 开关闸门：audit/forward/bridge 阶段分别受 `enableAudit` / `enableForward` / `enableBridge` 控制；深度阶段需 `enableDeepAnalysis`；工程化 forward 阶段需 `enableEngineering`；不满足时以 skipped 记录原因。`autoProbe` 探测与混淆 JAR 的映射自动挂载保持第 3 步行为，并在下游 `usesMapping` 阶段注入挂载结果。

### 4. 契约与兼容性（4.x）

- 新增 `docs/migration-v4.md`：一页列清 v3 → v4 的新增能力、别名政策与升级检查表。
- v4.0.0 对 v3 调用保持向后兼容：`jarPath` / `root` / `sourceDir` / `path`、`compareWith` / `compareJarPath` / `libraryDir`、`apply` 与反向 `dryRun` 等弃用别名在整个 4.x 继续接受，计划到 **5.0.0** 才移除（`src/common/coerce.ts` 的提示文案同步改写）。
- 一个最小破坏性边界：`mc_mod_workspace` 的 prompt/描述与 action 集合扩充（新增 `route`），`package.json`、`PLUGIN_VERSION`、SARIF driver version 统一升到 `4.0.0`；`meta.redirectedFrom` 与 `data.probe` / `data.mapping` / `data.workflow` / `data.trace` 均为增量字段。

### 测试

71 套件 / 2328 checks，全绿（`npm test`）。新增 `test/v400-features.mjs`（36 项：条件求值器、工作流规范化、意图路由、`action="route"`、四种失败策略、跨阶段输入、所有权闸门、配置开关与 prompt 段、别名政策）；`test/v400-routing.mjs` 62 → 78 项（收敛别名转发、`diff` 源码目录 target、无授权回落与授权缺失边界 14 项，真实 DSH 暴露的 `type` 数组 schema 回归 2 项）、`test/v400-workflow.mjs` 28 项保持全绿；`test/features-v7.mjs` 与 `test/load.mjs` 的 system prompt 段数（8 段，含 order 122 引导）与 effect 数（15）断言同步更新。`test/features-v300.mjs` 136 项不变。

### 真实 DSH 验收（0.3.0-rc.2，headless 隔离 profile `headless`，链接本仓库 4.0.0）

- 修复 schema 后 `dsh --profile headless` 启动无 `warning: entry did not activate`，7 个工具注册成功。
- Prompt 段：新会话零工具调用下，模型原样复述 `v4.0.0 routing guide` 的 6 个内置预设、`action="route"`、`meta.redirectedFrom`、`needs/when/onFailure/inputs` 与两条 consent 禁令，证明 `tool:v4-intent-routing`（order 122）已进入真实系统提示。
- `action="route"`：对 `demo-fabric.jar` + 「许可证/开源协议风险」推荐 `mc_mod_audit/license-audit`（0.77，缺 `iOwnTheRights: true`，2 个候选）；对工程目录 + 「迁移到 NeoForge 1.21.1」推荐 `mc_mod_forward/semantic-migrate`（0.65，与 `dependency-check` 同分，3 个候选），顶层均无 `meta`（未发生转发）。
- 自定义 DAG（`perf-check → dep-check → recipe-check → never-jar`，`when` 分别判 workspace/jar，`needs` 显式声明）：真实会话只调用一次 `mc_mod_workspace`，报告 `custom: 3/4 stage(s) ran`，`never-jar` 因 `condition not met: targetKind == 'jar'` 被跳过；`Execution trace` 表 4 行状态依次 `ran/ran/ran/skipped`，`autoProbe` 识别 `fabric / 1.21.1 / demo_proj`。

## [3.1.0] — 2026-12-16

维护轮 + 工具链校准：**遗留边界修补与 26.1 工具链校准**。四件事：`structure` 在「类全在嵌套 jar 里」的包上与 `bytecode` / `uml` / `decompile` 对齐了引导；26.1 的目标常量与脚手架模板换成校准后的 Java 25 / ModDevGradle 2.0.148 / `net.fabricmc.fabric-loom` 1.15-SNAPSHOT 工具链；Kotlin `@Metadata` `d1` 解码从合成格式扩到真实 Kotlin 2.4.10 字节，并按真机字节验证 `HAS_DEFAULT_VALUE` 位；全量测试与文档计数收尾。

### 1. `structure`：JiJ-only 包的引导与 `notes`

- `structure` 在命中 0 个顶层类且 `nestedJarCount > 0` 时，现在返回 `notes`（说明 jar 自身没有顶层类、代码在 N 个 JiJ payload 里，并给出两条出口：`includeNestedJars: true` 或解出一个 payload）和一致的 `nextSteps`。`ok: true` 与「matched 0」的返回形态不变。
- `DecompileReport` 新增可选 `notes`，`reportSchema` 声明该键；envelope 的解压分支改为合并报告自带的 `notes` 与调用方附注（此前会覆盖掉报告侧 `notes`）。
- 带 `includeNestedJars: true` 实际展开 payload 时，`notes` / `nextSteps` 中指向 `includeNestedJars` 的提示会被过滤掉，避免已经展开还叫人去开关。
- 测试：`test/maintenance.mjs` `[11]` 新增 3 项断言（41 passed）。

### 2. MC 26.1 工具链校准

| 项 | 校准后 |
| --- | --- |
| Java Toolchain | `25`（NeoForge 26.1 与 Fabric 26.1 均为 25） |
| NeoForge 26.1 | `net.neoforged.moddev` `2.0.148`（原 `2.0.107`），Loader `26.1.0` |
| Fabric 26.1 插件 | `net.fabricmc.fabric-loom` `1.15-SNAPSHOT`（非混淆版，不是 `fabric-loom-remap`） |
| Fabric 26.1 Loader / API | `0.18.4` / `0.144.1+26.1`（原 `0.17.2` / 旧模板） |
| Gradle Wrapper | `9.4.0`（`gradle/wrapper/gradle-wrapper.properties`） |

- `src/author/targets.ts`：`ModTarget` 新增可选 `fabricApiVersion`、`gradleWrapperVersion`；26.1 常量与 `label` / `notes` 更新；移除「版本未联网核实」类备注。
- `src/author/scaffold.ts`：Fabric 26.1 脚手架使用 `net.fabricmc.fabric-loom` 与标准 `implementation` / `compileOnly` 依赖和标准 `jar` 任务；不生成 `mappings loom.officialMojangMappings()`、`modImplementation`、`remapJar`，不写 `yarn_mappings`。NeoForge 26.1 脚手架使用 `moddev 2.0.148`、Java 25 与标准 `jar` 任务。两个 26.1 目标都写出 `gradle/wrapper/gradle-wrapper.properties`（Gradle 9.4.0）。旧版本目标模板保持不变。
- `src/forward/types.ts`：`TargetProfile.javaVersion` 扩为 `17 | 21 | 25`，26.1 profile 带上校准后的插件、Loader、API 与 Wrapper 常量。
- `src/forward/engineering/matrix.ts`：`NEOFORGE_PLUGIN` / `NEOFORGE_LOADER` 新增 `26.1`；平台脚本不再硬编码旧版本；26.1 Fabric 平台脚本走无混淆模板（`implementation` + `jar`）；`common` 的 Java toolchain 取矩阵内最大版本；写出根 `gradle/wrapper/gradle-wrapper.properties`。
- `src/forward/engineering/compat.ts`：`applies` 的 `javaVersion` 参数类型同步放宽。
- 文档：`README.md` 目标矩阵与限制说明、`docs/migration-v3.md` 的 26.1 行更新；`src/workspace/explain.ts` 的提示提到 26.1 需要 Java 25。历史 `CHANGELOG.md` 的 v3.0.0 段落与旧交接记录作为历史原样保留。
- 测试：`test/features-v300.mjs` `[4]` 更新 Java 25 断言，并新增两套 26.1 脚手架与 build-matrix 的校准断言（无 `officialMojangMappings` / `modImplementation` / `remapJar`，版本号逐项核对）。

### 3. Kotlin `@Metadata` `d1` 与 `HAS_DEFAULT_VALUE`

- 在真机样本（IntelliJ 自带 `kotlinc-jvm 2.4.10`，JRE 25）上对照编译器 `JvmProtoBufUtil.readClassDataFrom` / `readPackageDataFrom` 的规范解码验证：`ProtoBuf.ValueParameter.flags` 的 **`HAS_DEFAULT_VALUE` 位是 bit 1（`flags & 2`，即 `(flags >>> 1) & 1`）**。样本：`greet(name: String = "world", times: Int = 1)` 两个参数 flags 均为 2；`onlySecond(a: Int, b: String = "x")` 的 `a` 为 0、`b` 为 2；普通参数为 0。
- `src/core/kotlin-metadata.ts` 现在先按真实 Kotlin 2.x 布局解码（`d1` 为单字符串原始字节：`0` + varint 头长度 + JVM string-table 头 + `Class`/`Package` protobuf；名字是 `d2` 的索引；注解元素 `k/mv/xi/d1/d2`），失败再回退旧的 7-bit 合成布局（`kind/pn/d1`）。函数/属性/类型别名 flags 缺省按旧 flags 规则取 6；函数 flags 有字段 9 时优先。
- 新增导出：`KotlinValueParameter { name, flags, declaresDefaultValue }`、`KotlinDeclaration.valueParameters`、`KOTLIN_PROTO_FIELDS`、`HAS_DEFAULT_VALUE_SHIFT = 1`、`HAS_DEFAULT_VALUE_MASK = 2`、`ktDeclaresDefaultValue(flags)`、`unwrapModernD1`；旧合成布局也解码函数字段 6 的 `ValueParameter`。
- `src/forward/engineering/apisurface.ts`：新增 `kotlinDefaultMaskOfMetadata(metadata, functionName)`；源码侧 `kotlinDefaultMask` 保留为无元数据时的兜底（`@JvmOverloads` 源码启发式行为不变）。
- 测试：`test/features-v300.mjs` 新增 6 项，覆盖 bit 位、旧布局函数参数、真实 kotlinc 2.4.10 载荷（153 字节 base64 固定样本）、`kotlinDefaultMaskOfMetadata` 与源码兜底；`test/features-v1200.mjs` 32 passed。

### 测试

70 套件 / 2276 checks，全绿（`npm test`）。`test/features-v300.mjs` 110 → 136 项，`test/maintenance.mjs` 38 → 41 项；工作树里的 `test/v400-routing.mjs`（62 项）与 `test/v400-workflow.mjs`（28 项）首次计入本版总账。

## [3.0.1] — 2026-12-15

维护轮。四个缺陷都在**报告说的话与实际做的事之间**：一个把采样上限当成了总数，三个在「类全在嵌套 jar 里」的包上让人去找一个不存在的类，还有一个把 `outputDir` 忘了。另有一处测试断言把版本号写死，这一版顺手改掉。

### 病根

`src/core/loader.ts` 的循环里，`nestedJars` 同时充当**采样**与**计数**：

```ts
if (/\.jar$/i.test(entry.name) && nestedJars.length < 25) nestedJars.push(entry.name)
```

第 25 个名字之后不再 push，于是 `length` 永远停在 25。Fabric API 这种把代码全放进 `META-INF/jars/` 的包有 45 个 payload，报告里写的是 `25 nested jar(s) were found` —— 一个没有任何东西能校验、而 jar 自己直接否掉的数。这个数被四处引用：`inspect` 的警告、`nextSteps`、`preflight.integrity.nestedJars`、以及文本渲染的 `**Nested jars**` 行。同一份报告里 `entryCount` 是准的，只有这一处不对，因为那一个走的是独立计数器。

第二个缺陷是上一轮遗留的第一优先级：`bytecode` 在 jar 里找不到类时抛 `E_BAD_ARGUMENT`，hint 只有 `Pass className (dot or slash form).`；`uml` 抛 `E_JAR_INVALID: No parseable class entries were found; nothing to export as a UML diagram.`；`decompile` 抛 `E_DECOMPILE_FAILED: Vineflower reported success but produced no files.`，hint 只有「如果设了 `only`，检查它匹配到类」。对一个顶层 0 类的包，这三句话都指向一个不存在的动作 —— 它没有类可选，真正该做的是 `includeNestedJars: true` 或先解出一个 payload。

第三个是噪音：`includeNestedJars` + `nestedJarFilter` 只选 1 个 payload 时，另外 44 个各推一条 `nested: … skipped — filtered out by nestedJarFilter`。选择是一次决定，不是 44 个问题。

第四个顺手撞上的：`mode="package"` 的默认落点是 `path.join(context.cwd, 'packages', …)`，而 schema 那句写的是「Default `<outputRoot>/packages/<jar-name>.zip`」。传了 `outputDir` 也不看 —— 探针把它写进了插件仓库根，才发现的。

### 改了什么

| 文件 | 改动 |
| --- | --- |
| `src/core/loader.ts:48`、`:60`、`:70-71`、`:94` | 新增 `NESTED_JAR_SAMPLE = 25` 与 `nestedJarCount` 计数器：采样停在 25，计数走满 |
| `src/types.ts`（`JarSummary`） | 新增 `nestedJarCount: number`；`nestedJars` 的注释写明「最多 25 个名字」 |
| `src/core/preflight.ts:190`、`:194`、`:227`、`:251` | 风险行、建议行与 `integrity.nestedJars` 都改用 `nestedJarCount` |
| `src/tool/render.ts:185-187` | jar 段渲染 `**Nested jars** N payload(s) — …`，N 取 `nestedJarCount`（schema 同步加这个键） |
| `src/tool/execute.ts:423-426` | 顶层 0 类的警告补上出口：「… or pass includeNestedJars: true to run this mode over every payload」 |
| `src/tool/execute.ts:1913` | `buildInspectNextSteps` 的计数与 `+N more` 按真数算，名字仍取前 3 个 |
| `src/tool/execute.ts:611`、`:1808` `describeMissingClass()` | `bytecode` 的 hint 按 jar 形状分三种：普通 jar 仍是 `Pass className`，JiJ-only 包直说「45 个 payload 装着代码」 |
| `src/tool/execute.ts:868`、`:1826` `withJijHint()` | `uml` 等路径的错误在「0 类 + 有 payload」时补一条 JiJ 提示（见下），`E_CANCELLED` 与 `E_DECOMPILE_TIMEOUT` 原样穿过 |
| `src/tool/execute.ts:1328` | `decompile` 的后端错误也过 `withJijHint`；原本有 hint 的（如 `only` 那条）保留在前，JiJ 那句接在后面 |
| `src/tool/execute.ts:238-247` | 被 filter 跳过的 payload 合成一条；size/count 上限仍逐条，但最多 3 条 + 一条合计 |
| `src/tool/execute.ts:897` | `package` 的默认落点改为 `path.join(args.outputDir ?? context.cwd, 'packages', …)`，与 schema 那句话对齐 |
| `test/maintenance.mjs` | 新增 `[11]`：27 个 payload 的假宿主，钉住计数、采样上限、警告、`nextSteps`，以及 `bytecode` / `uml` / `decompile` 的 code 与 hint、`package` 的落点 |
| `test/features-v300.mjs:90` | 版本断言不再写死 `'3.0.0'`，改读 `package.json` —— 这正是 `version.ts` 注释里说的那句「asserts this constant equals package.json」 |
| `test/load.mjs:110` | 测试夹具的 `JarSummary` 补 `nestedJarCount` |

### 行为变化

| 改前 | 改后 |
| --- | --- |
| Fabric API：`25 nested jar(s) were found` | `45 nested jar(s) were found` |
| `bytecode`：`Pass className` / `No class matched "x"` | JiJ-only 包：`This jar holds no classes of its own: 45 Jar-in-Jar payload(s) hold the code…` |
| `uml`：只有 `No parseable class entries were found…` | 同一句，另附 `Hint: … includeNestedJars: true …` |
| `decompile`：`Vineflower reported success but produced no files.` + 「检查 `only`」 | 同一句，hint 变成「检查 `only`」+「这个 jar 自己没有类，45 个 payload 装着代码」 |
| 选 1 个 payload → 44 条 skip 警告 | 1 条 `nested: 44 payload(s) skipped — filtered out by nestedJarFilter (1 selected).` |
| `package` 传 `outputDir` 仍写到 `<cwd>/packages/` | 写到 `<outputDir>/packages/`；不传 `outputDir` 才回落到 cwd |

`jar.nestedJarCount` 是新增字段；`jar.nestedJars` 的语义从「全部（其实最多 25）」收紧为「最多 25 个名字」。依赖报告、mixin 计数、`entryCount`、`preflight.integrity` 里其余字段一个都没动。

### 没有新增

没有新工具、没有新模式、没有新参数、没有新依赖。`includeNestedJars` 仍是显式开关，默认行为不变。

### 边界

- 25 这个数字仍在，它现在是纯采样上限，不影响任何计数。
- `withJijHint` 只动 hint，不改错误码与 message；自带 hint 的错误保留原句，JiJ 那句接在后面。
- `structure` 在同一类包上返回 `ok: true, matched 0`，与 `bytecode` 抛错不对称。这一版没动它 —— 它不报错，也就没有误导性的 hint 要改。
- 本轮真机样本是 10 个 Modrinth 开源模组（Jade / AppleSkin / GeckoLib / JEI / ModMenu / Fabric API，Forge + NeoForge + Fabric，1.20.1 与 26.x）：119 次只读调用里只有 `fabric-api` 的 `bytecode` 一条 ERR，正是这里第一个缺陷；`decompile`（Forge 1.20.1，srg，200 文件 / 17.6s）与 `decompile` + `includeNestedJars`（fabric-api-base，30 类）都成功；mixin 类数与 `mixins.json` 声明逐条一致（geckolib 的「refmap 声明了但缺失」是真话）；依赖报告与 `mods.toml` / `fabric.mod.json` / `neoforge.mods.toml` 的地面真值逐条一致。

### 测试

68 套件 / 2157 checks，全绿（`npm test`）。`test/maintenance.mjs` 26 → 38 项，新增的 12 项覆盖上表最后几行。

## [3.0.0] — 2026-12-08

主版本一轮，四件事：**七个工具说同一种话，两条路径各有一个名字**（契约层）；**Kotlin 的名字活在注解里，不在常量池里**（模块一）；**改名看作用域，注册看常量**（模块二）；**26.1 无混淆，编译校验只听解析器**（模块四）。

v2 的每个工具都自己长大，报告形状随之分叉 —— `decompile_mc_mod_jar` 是一份近乎字典的 `DecompileReport`，四个扩展工具是 `ModuleReport`，authoring 又是第三种（`ok: true` 字面量、warnings 是字符串数组、没有 `summary` 也没有 `findings`）。同一个「要不要写盘」在三个工具里写成 `apply`、`dryRun`、`write`，同一个「另一侧」写成 `compareWith`、`compareJarPath`、`libraryDir`、`right`。这些差异不是缺陷，是各自演进留下的形状；v3.0.0 是唯一允许把它们收拢的窗口。

### 契约层（本版第一批）

| 改了什么 | 位置 |
| --- | --- |
| 版本只有一个源：`PLUGIN_VERSION`，SARIF 的 `driver.version` 不再是自己那份字面量 | `src/common/version.ts`、`src/common/tiers.ts:191` |
| `args.ts` 并入 `coerce.ts`，并新增 `resolveTarget` / `resolveCompareTarget` / `resolveWrite` / `deprecationNotes` / `notesForRawArgs` | `src/common/coerce.ts` |
| 规范名与旧名：`target`（别名 `jarPath`）、`compareTarget`（别名 `compareWith`/`compareJarPath`/`libraryDir`/`right`）、`write`（同义 `apply`，取反 `dryRun`） | 七个 `schema.ts` |
| 别名给了不同值、或 `write` 与 `dryRun` 相反 → `E_BAD_ARGUMENT`，不猜 | `src/common/coerce.ts:150-220` |
| 旧名仍解析，迁移提示进报告的 `notes` | `notesForRawArgs()`、各 `run.ts` 的入口包装 |
| 七个工具共用的信封：`toolVersion` / `tool` / `ok` / `mode` / `summary` / `findings` / `data` / `nextSteps` | `src/common/envelope.ts` |
| `ModuleReport` 加必填 `toolVersion`；authoring 在边界上摊进信封，原生 `target`/`files` 留在顶层 | `src/common/module.ts:34`、`src/common/envelope.ts` |
| `toSarifLog()` 两种报告都吃，判据是 `tool`；信封的驱动名是 `dsh-mc-decompiler/<tool>` | `src/common/tiers.ts:162-200` |
| toolkit 里与 coerce 逐字节相同的四个私有 `asString`/`asBoolean`/… 删除 | `src/toolkit/schema.ts` |

**行为变化**

- `decompile_mc_mod_jar` 的报告顶层多了 `toolVersion`、`tool`、`summary`、`findings`、`data` 五个字段；原生段落一个都没挪。
- `data` 是空对象。设计稿里的 `data.native` 没有采用：原生段落本来就在顶层，再嵌一层是把整份报告在 JSON 里复制一遍。
- `mc_mod_forward` / `mc_mod_toolkit` 的 `target` **仍是** loader 与 MC 版本枚举，没有被当成路径参数 —— 同名两义比不统一更糟。它们的路径参数仍是 `root`。
- 旧写法一律仍可用：`jarPath`、`compareWith`、`apply`、`dryRun` 全都解析，只在报告的 `notes` 里提示新写法。v3.x 全程保留。
- 七个入参 schema 的 JSON 合计 31.6 KB → 34.6 KB（规范参数是新增字段，不是替换）；去重做在文案上：跨 schema 重复的描述只剩两条 `COMMON_DESCRIPTIONS`。
- SARIF 的 `driver.name` 在信封输入时带工具名，`invocations.properties.tool` 记下是哪个工具产生的。

**没有新增**：没有新工具、没有新模式、没有新依赖。仍然只有 Node 内置模块与 `@deepseek-ai/schemastery`。

**边界**

- 信封是套的，不是改的：`decompile_mc_mod_jar` 的 24 个模式分支仍返回原生 `DecompileReport`，包装只在 `src/index.ts` 的工具边界发生。历史记录存的也是原生报告。
- `resolveTarget` 只认路径义；`target` 在 `mc_mod_forward` / `mc_mod_toolkit` 里是枚举，所以那两个工具不接这个规范名。
- `notesForRawArgs()` 会在**反编译器没有解析成功**的情况下也算一遍（它只读原始参数），所以拼错的调用报的是解析错误，不是迁移提示。
- schema 的 55 KB 守卫量的是入参 JSON 字节（`JSON.stringify` 的长度），不是文件字节；设计稿里那组 81 KB 是文件字节，已在 README 里更正。

### 模块一（本版第二批）：Kotlin 的名字活在注解里，不在常量池里

Kotlin 编译器把两件事从 class 文件里抹掉了。第一件是 `typealias`：`typealias Ref = String` 在字节码里不留任何痕迹，凡是写了 `Ref` 的地方都已经是 `String`。第二件是可空性：`String?` 与 `String` 编译出同一个描述符 `Ljava/lang/String;`。所以只看常量池与描述符的读器，永远读到的都是「展开之后」的样子 —— 源码侧则两件事都在，于是 `api-compat` 拿源码比 jar 时，一条**从未被比较过**的边就那样留着：改名一个 `typealias` 不报，把一个返回值从 `String?` 收窄成 `String` 也不报。

两件事都被 `kotlin.Metadata` 注解记着，只是写法绕：`d1` 是一个 protobuf 报文，**每个字符装 7 位**（`BitEncoding`），解包之后才是 `KmClass` / `KmPackage` 的字段号。所以这一版手写了两个东西：7-bit 解包，和一个只认 varint 与 length-delimited 的最小 protobuf 读取器。没有新依赖 —— 报文小到不值得引入一个 protobuf 库，而「小到不值得」正是能自己写的前提。

解出 `d1` 之前还踩了一个更深的坑：`src/core/classfile.ts` 解字符串用的是 `Buffer.toString('utf8')`，而 class 文件里用的是**修改版 UTF-8** —— `U+0000` 存成 `C0 80`，Node 按 overlong 编码把它替换成 `\uFFFD`。7-bit 打包平均每 16 个字符就产生一个 NUL 组，所以 `d1` 解出来是一串替换符。这个缺陷从 v1 起就在，一直没被发现，因为**类名、方法名、描述符里从来不会有 NUL** —— 有 NUL 的只有这种打包数据。

### 模块一：改了什么

| 改了什么 | 位置 |
| --- | --- |
| 新增零依赖解码器：7-bit 解包 + 最小 protobuf 读取，解 `kind` / `d1` / `pn`，读 `KmClass` 与 `KmPackage` 的 typeAlias·function·property 及 flags 里的可见性 | `src/core/kotlin-metadata.ts` |
| 类文件字符串改用**修改版 UTF-8** 解码（`C0 80` 是 `U+0000`，代理对自然合成，非法 lead byte 记 `U+FFFD` 不抛） | `src/core/classfile.ts` 的 `utf8()` |
| `ApiType.kind` 增 `'typealias'`；jar 侧按元数据补条目，源码侧按声明补条目 | `src/forward/engineering/apisurface.ts` |
| `@file:JvmName` 的空门面：元数据里**全是 internal** 才丢弃（没有声明不等于全 internal） | `emptyKotlinFacade()` |
| 可空性单独记在 `member.nullability`，不塞回 `type`/`params`（描述符不区分，塞回去会污染每一处比较） | `ApiMember.nullability` |
| 新增 `API_NULLABILITY_NARROWED`（warning）：返回值或某个参数丢了 `?` | `src/forward/engineering/apicompat.ts` |
| 新增 `API_TYPEALIAS_REMOVED`（warning，**不计 breaking**） | 同上 |
| 固件 `test/fixtures/demo-kotlin.jar`：javac `-g:none` + 手写的 `kotlin.Metadata` stub；测试侧另写一份**独立编码器**，与解码器只共享 schema | `test/build-fixtures.mjs` |

**行为变化**

- jar 侧的报告里会出现 `kind: "typealias"` 的条目，成员为空 —— 别名是一个名字，不是一个可以调用的面。
- `internal` 的别名进表面但可见性是 `package`，与 `internal` 函数同一处理。
- 一个 `@file:JvmName("Utils")` 文件如果只有 internal 声明，其门面类整条消失。v2 里它是一条「有名字、没成员」的公开类。
- 三处 v2 的断言被这一版**明确翻转**（`features-v180` / `features-v190` / `features-v2230` / `features-v2240` 里的别名条目、`features-v2270` 的表面形状过滤）：v2 说「别名不产出类型」，v3 说「别名产出一个条目，但不产出成员」。
- alias 在包之间搬家不再计 breaking：它编译期就被抹掉，谁都没有链接过它。现在报一条 warning。
- 可空性收窄只在**两侧都声明了类型**时报。函数体推断出的返回类型不说可空性，未知不当成「不空」。

**没有新增**：没有新依赖，没有新工具，没有新模式。仍然是 Node 内置模块与 `@deepseek-ai/schemastery`。

**边界**

- **默认参数位没做。** 需求里列的 `HAS_DEFAULT_VALUE` 没有解出来：这一位在 `d1` 里的位置无法用「javac + stub 注解」造出的固件验证，而本机没有任何 Kotlin 编译器（`kotlinc` 不存在、`kotlin-stdlib` 也没有），拿位号去猜比不做更糟。默认值仍按 v2 的路子读：源码里的 `=` 与 `@JvmOverloads`。这是模块一唯一没交付的一条，写在这里而不是留在收尾里。
- 只解 `d1` 与 `pn`，`d2` 不读：`d2` 是显示用的字符串表，可链接的名字都在 `d1` 里。
- 7-bit 只接受 `≤ 0x7f` 的字符；UTF-8 形态的 `d1`（多字节）直接放弃并返回 `undefined`，调用方当「没有元数据」处理。
- 可见性只分四档（`internal` / `private` / `protected` / `public`）；`private-to-this` 与 `local` 归到 `private` 档，因为对外都不可见。
- Java 侧的 `@Nullable` / `@NotNull` 注解不看。可空性这一版只认 Kotlin 元数据。
- 损坏的 `d1`（长度越界、未知 wire type）让整条元数据作废，不猜半个。

**测试**：新建 `test/features-v300.mjs`（87 项）覆盖信封形状、SARIF 互通、规范名与别名冲突、schema 字节与可发现性，以及模块一的 Kotlin 元数据解码（两份独立实现的 bit 编码往返、逐字段读回、固件 jar 的 alias 条目与空门面过滤、可空性收窄），模块二的符号索引、作用域化改名与跨文件注册边（两文件两注册、kind 取自常量、`ModBlocks.RUBY_BLOCK` 引用连出跨文件边），以及模块四的 26.1 目标与 `obfuscated` 标记、无混淆 era 的 preflight 与 pipeline 判定、`verifySources` 的干净·语法错·跳过三条路径与 `gradlew` 探测。三处 v2 断言随本版翻转。`npm test` 共 2145 项。

### 模块二（本版第三批）：改名看作用域，注册看常量

两个工具都在猜名字的含义：`rename` 把「同名」当作「同一个东西」，所以改 `com.example.util.Helper` 时把 `com.example.client.Helper` 一起改了，项目从能编译变成不能；`registry-graph` 把「同一个文件」当作「同一个项目」，所以 `BLOCKS` 声明在 `ModBlocks` 里、`BLOCKS.register` 写在别处时，那个注册条目根本不会出现（kind 落成 `other` 被当作非注册跳过），跨类的依赖边也从来不画。

### 模块二：改了什么

| 文件 | 改动 |
| --- | --- |
| `src/toolkit/symbols.ts`（新增） | 轻量符号索引：每个文件的包名、显式/静态/通配 import、类型声明（kind、可见性、行号、体范围）、字段与方法（类型、参数、静态、final）。`resolve(relative, name)` 按「声明 → 本包 → 单类型 import → 通配 import」给出归属，通配有多候选时返回带 `rivals` 的 `unknown` |
| `src/toolkit/rename.ts` | `RenameKind` 增 `method` / `field`；三种改名走 `renameSymbol()`：只改「声明它的文件」与「解析到它的文件」，其余进 `warnings`；成员改名支持 `Owner.name` 写法、保留同名参数；类改名连带改文件名 |
| `src/forward/registry.ts` | 边扫描前先建**项目级常量表**（`DeferredRegister` 常量 → kind / 声明文件 / 行号 / 所属类型），注册节点的 kind 改为「本文件常量 → 项目常量 → 文件名兜底」；文件只读一次，节点与边共用文本；边改为跨文件：裸名在项目内唯一时连边，`Owner.NAME` 总连边 |

### 行为变化

- 改一个包里的 `Helper` 不再动另一个包里的同名类；被跳过的文件在 `warnings` 里点名（最多列 4 个）。
- `renameKind: "class"` / `"method"` / `"field"` 现在要求 `from` 能解析到唯一声明；同简单名多处声明时抛 `E_BAD_ARGUMENT` 并列出全部候选 fqn，不再任选其一。
- `renameKind: "package"` / `"registryId"` / `"langKey"` 行为不变（仍是文本与资源层的改名）。
- 注册常量声明在别的类里时，注册条目不再消失，kind 取常量的类型而不是对文件名的猜测。
- `registry-graph` 的边可以跨文件，报告里新增说明；同一个字段名在两个文件里各有一份时，裸名引用不连边（qualified 引用照连）。

### 模块二：边界

- 索引是**写法级**的：不读 classpath、不做继承链推导，`import static` 只用于绑定名字。
- 通配 import 只有一个候选时才指认；多个候选一律 `unknown`，改名不会因此误伤。
- 类改名连带改文件名，这是 Java 的硬要求；资源（模型、lang 键）不在改名范围内。
- 成员改名不碰反射与字符串里的名字，也不改 `@JvmName` 之外的名字。
- 注册边只看字段初始化器里的**名字**，方法内部拼出来的引用不画（报告 notes 里写明）。
- 文件上限沿用 `maxFiles`（默认 20000），超过就只索引前 20000 个。

### 模块四（本版第四批）：26.1 无混淆，编译校验只听解析器

3.0.0 之前，`neoforge 1.21.11` 是矩阵的最后一项，而 26.1 起 Minecraft 的产物**不再混淆**：名字就是 `net.minecraft.items.Items`，没有 `a.class`，也没有 client mappings 可下载。旧代码不知道这件事，于是面对一个 26.1 的 jar 会照旧去要映射表 —— 对一个无混淆的 jar 这是纯粹的噪音，对一条流水线则是一次无谓的失败。

同一批里补的 `verifyBuild` 是另一面：生成的代码从来没有被任何编译器看过。它不能假装自己编得过（Minecraft 的类不在 classpath 上），能做的是把「我们自己写的这段文本有没有语法错」问清楚。

#### 改了什么

| 改了什么 | 位置 |
| --- | --- |
| `ModTarget` / `TargetProfile` 加 `obfuscated`；26.1 是 `false`，前九个目标都是 `true` | `src/author/targets.ts`、`src/forward/types.ts` |
| 新增 `neoforge 26.1`（moddev `2.0.107`、`[26.1,)`、`ModConfigSpec`）与 `fabric 26.1`（loom `1.11.0`、`[0.17,)`、`configType none`），都标 Java 21 与 unobfuscated | `src/author/targets.ts:150-210`、`src/forward/types.ts:100-125` |
| `usesSingularDataFolders()` / `usesSingularFolders()` 先看年份：`>= 26` 直接 true（26.1 是 `year.minor` 命名，旧的 `minor >= 21` 会把它读成「没到 1.21」） | `src/author/targets.ts:352`、`src/forward/types.ts:146` |
| `ObfuscationAssessment` 加 `native`；`assessObfuscation()` 用「无短名类 + 无 `class_12345` + `net/minecraft` 下至少三个可读类」三条同时成立来判 era | `src/types.ts`、`src/core/preflight.ts:37-120` |
| preflight 在该条件下推 `NATIVE_UNOBFUSCATED`（low）并改写 recommendation：不要带 `mappingsSource` | `src/core/preflight.ts:230-250` |
| `obfuscation-pipeline` 新增 `nativeEraEvidence()` 与 `PIPELINE_NATIVE_UNOBFUSCATED`，`data.nativeEra` / `data.nativeEvidence`，`nextSteps` 改成「没有要剥的层」 | `src/audit/pipeline.ts:150-200` |
| 新增 `src/common/buildcheck.ts`：`detectJavac` / `detectGradleWrapper` / `verifySources` | `src/common/buildcheck.ts` |
| `verifyBuild` 参数：`author_mc_mod_code`（scaffold·check）与 `mc_mod_forward`（refactor-patch·semantic-migrate），默认 false | `src/author/schema.ts`、`src/forward/schema.ts` |
| authoring 跑完生成/检查后编译一次，`BUILD_COMPILE_ERROR` 并入 `checks.findings` 并抬 `checks.errors`（信封 `ok` 随之为 false） | `src/author/run.ts:345-395` |
| forward 在 `dryRun: false` 的改写后编译一次，findings 直接进报告；`dryRun: true` 只留一条「没有改过文件，没什么可编」的 note | `src/forward/run.ts:60-110` |

#### 行为变化

- 26.1 的 jar 在 `preflight` 里得到 `NATIVE_UNOBFUSCATED`（low），不再被告知去拿 client mappings；`obfuscation-pipeline` 给出 `PIPELINE_NATIVE_UNOBFUSCATED` 而不是空手而归。
- 26.1 目标生成的项目不写 reobf、不索取映射表；`build.gradle` 走 moddev / loom 各自的 DSL。
- `verifyBuild: true` 时，语法错误变成 `ok: false` 加一条带 `file:line` 的 `BUILD_COMPILE_ERROR`，这是这两个工具第一次可能因为「我写的代码编不过」而失败。
- 没有 JDK 的机器上 `verifyBuild` 是 `BUILD_CHECK_SKIPPED`（info），报告仍然 `ok: true` —— 缺一把尺子不等于量出来的结果是零。

#### 没有新增

- 没有新增任何运行时依赖：`buildcheck.ts` 只用 `node:child_process` / `node:fs` / `node:os`，javac 是本机已有的进程。
- 没有新增模式；`verifyBuild` 是新参数，旧调用一个都不受影响（默认 false）。

#### 边界

- **26.1 的版本号未联网核实**：`moddev 2.0.107`、`loom 1.11.0`、fabric loader `0.17.2` 是按记忆钉的，targets 的 notes 里写明了这一点。生成的项目第一次 `./gradlew build` 时若版本被拒，改 `gradle.properties` 即可，模板本身不依赖具体补丁号。
- **`obfuscated: false` 只影响模板与提示**，不影响任何以 `jarPath` 为输入的读取路径 —— 反编译器读什么 jar 都照旧。
- **无混淆判定宁严不宽**：三条证据缺一条就退回旧判断。误判成「无混淆」会让用户跳过映射表而看不懂名字，代价比多问一次大。
- **`verifyBuild` 只报解析器诊断**：`cannot find symbol` 与 `package does not exist` 只计数进 `notes`。所以「clean」的含义是「没有语法错」，不是「能编译通过」。
- **javac 强制英文诊断**：`-J-Duser.language=en -J-Duser.country=US`。中文 locale 的 JDK 打印「错误: 需要 `;`」，只认 `error:` 的正则会把坏文件读成干净的；退出码非零又解析不出诊断时，报一条「输出无法解析」的 error，不冒充成功。
- **`./gradlew` 只探测不执行**：Gradle 会下载工具链与 Minecraft 产物，那是用户的决定。
- **`buildcheck` 不建 classpath**：即使项目里有 `gradle` 缓存也不去拼，拼错的一半 classpath 会产出比不拼更多的假错误。

## [2.35.0] — 2026-12-08

**三处读数与事实不符：`type = "incompatible"` 的依赖被报成 required、mixin 配置按文件名猜、`name` 指向不存在的 workspace 时报告说「没有活跃 workspace」**

这一版没有新功能，三处都是**报告说了与事实不符的话**。前两处的起因是从 Modrinth 拉了 11 个真实开源模组（fabric / quilt / forge / neoforge 各覆盖，含 Create、JEI、GeckoLib、Fabric API、Sodium、Jade、ModMenu 等）跑了一遍全部只读模式，报告里有两条读数和 jar 里写明的字对不上；第三处是照维护清单 §20 抽检 pipeline 串联时发现的，报告把两件不同的事说成了同一句。

第一处是**依赖的方向记反了**。Forge / NeoForge 的 `[[dependencies.<modId>]]` 里 `type` 是权威字段，可取 `required` / `optional` / `incompatible` / `discouraged`。读取器只认 `type = "optional"`，其余一律落进 `required`：Create 声明 10 条依赖，其中 `radium`、`palladium` 挂着 `type = "incompatible"` 和一段长 `reason`（作者明说同时装会崩），报告写成「6 required / 4 optional / 0 incompatible」，两条冲突依赖变成「必须装」；GeckoLib 的 `geckoanimfix` 同样从 `incompatible` 变成 `required`。`reason` 字段整条丢弃，用户看不到作者为什么禁它。现在 `type` 决定 kind（`incompatible` 优先，`discouraged` 与 `optional` 同归 optional），`mandatory` 只作后备；`reason` 进 `DependencyEntry` 并在渲染时截到 80 字跟在条目后面；出现格式未定义的 `type` 值会记一条 note，而不是静默当 required 读。

第二处是**文件名被当成了内容**。mixin 配置的发现用 `/(^|\/)[^/]*mixins?[^/]*\.json$/i` —— 只要文件名里**含有** `mixin` 就算。Create 的 jar 里有 `data/create/recipe/mixing/mud_by_mixing.json`、`dough_by_mixing.json` 两张数据包配方，`mixing` 以 `mixin` 开头，于是两张配方被当成 mixin 配置解析，各刷一条「is not declared by the mod metadata but was parsed as a mixin config」，还带出「declares no package」「lists no mixin classes」的连带噪声。现在 `looksLikeMixinConfigName()` 要求 `mixin` / `mixins` 是 basename 里**完整的点分段**（`jade.mixins.json`、`mixins.json`、`mixins.dev.json`、`foo.mixins.client.json` 通过，`mud_by_mixing.json`、`MixinHelper.java`、`ItemStackMixin.class` 不过），并且对**未被元数据声明**的候选再加一道形状闸门：JSON 里既没有 `package` 字符串、也没有 `mixins` / `client` / `server` 字符串数组的，静默跳过；「未声明」那条警告移到闸门之后。Create 的配置数从 3 回到 1，警告从一串回到 0。

第三处是**把「没写进去」的两个原因合成了一句**。`pipeline` 跑完会把整份概览收进当前 workspace，收不进去时报告写「No workspace is active, so this run was not attached」。但这条路径上有两种互不相同的情况：一种是确实没有活跃 workspace；另一种是调用方自己传了 `name`，而库里没有这个 workspace —— 此时活跃 workspace 明明存在，报告却断言它不存在。抽检时就是这么撞上的：先 `workspace create` 再 `switch`，然后带 `name` 跑 pipeline，得到的仍是那句「没有活跃 workspace」。现在 `attachReport()` 返回三种结果（写成了 / 没有活跃的 / 指名的不在库里），指名的那个不存在时报告说「Workspace "X" is not in the store」，并告诉你怎么走：传了活跃 workspace 就点名它、没有活跃的就让你先建一个。`data.attached` 的形状没变，失败时它仍然缺席；原因只落在 note 里。

| 改了什么 | 位置 |
| --- | --- |
| `DependencyEntry` 新增可选 `reason` | `src/core/dependencies.ts:29` |
| 新增 `FORGE_DEPENDENCY_TYPES`（格式定义的四类） | `src/core/dependencies.ts:35` |
| `type` 先归一到小写，未知值收进 `unknownTypes` | `src/core/dependencies.ts:120-127` |
| kind 由 `type` 决定，`incompatible` 优先 | `src/core/dependencies.ts:137` |
| 未定义的 `type` 记一条 note | `src/core/dependencies.ts:146-148` |
| 渲染时把 `reason` 压成一行、截 80 字 | `src/tool/render.ts:159-162`、`:363` |
| 新增 `looksLikeMixinConfigName()`（点分段判定） | `src/core/mixin.ts:23-33` |
| 新增 `looksLikeMixinShape()`（内容形状闸门） | `src/core/mixin.ts:38-45` |
| 发现阶段只按名字收候选，警告延后 | `src/core/mixin.ts:85-93` |
| 未声明候选过闸门，不过就静默跳过 | `src/core/mixin.ts:121-125` |
| forward 的 `target` 枚举改为从 `FORWARD_TARGETS` 生成（原来手写漏了 4 个） | `src/forward/index.ts:16`、`:57` |
| README / 清单模式计数校准（forward 23→24、非深度 19→20、非工程化 15→16） | `README.md:601`、`:609`、`:1145`、`:1146`、`docs/maintenance/checklist.md:163` |
| `attachReport()` 改为三态返回（`ok` / `no-active` / `not-found` + 活跃 workspace 名） | `src/workspace/pipeline.ts:239-262` |
| 收不进去时的 note 按原因分开说，「不在库里」点名 workspace 并给出下一步 | `src/workspace/pipeline.ts:425-436` |
| 新建 `test/features-v2350.mjs` | 34 项 |

| 形状 | 改前 | 改后 |
| --- | --- | --- |
| Create 的 `radium` / `palladium`（`type = "incompatible"`） | `required`，`versionRange *` | `incompatible`，附带作者的 `reason` |
| Create 依赖汇总 | `10 total / 6 required / 4 optional / 0 incompatible` | `10 total / 4 required / 4 optional / 2 incompatible` |
| GeckoLib 的 `geckoanimfix` | `3 / 3 required / 0 / 0` | `3 / 2 required / 0 / 1 incompatible` |
| `type = "discouraged"` | 当作 required | 当作 optional |
| `type = "sometimes"`（格式里没有的值） | 静默当 required | required + 一条 note |
| Create 的 mixin 配置数 | 3（含两张数据包配方） | 1 |
| Create 的 inspect 警告 | 一串「未声明 / 无 package / 无 mixin 类」 | 0 |
| `data/x/recipe/mixing/mud_by_mixing.json` | 当 mixin 配置解析并告警 | 不参与发现 |
| 真未声明的 `demo.mixins.json` | 告警并解析 | 仍然告警并解析（行为不变） |
| `pipeline` 带 `name` 指向不存在的 workspace | 「No workspace is active」 | 「Workspace "X" is not in the store … 活跃的是 "Y"」 |
| 真的没有活跃 workspace | 「No workspace is active」 | 同一句（行为不变） |

**没有新增**：没有新模式、新参数、新错误码；`DependencyEntry.reason` 是可选字段，SARIF 和 `assertDependencyReport` 的形状不变；同一份已声明的 jar（JEI、Appleskin、Jade、ModMenu 等）读出来的配置列表与警告数量一个没变。

**边界**

- `type` 只认格式定义的四类；写别的值不会被猜成某一类，而是 required + note —— 宁可多说一句，不替作者猜。
- `discouraged` 归到 optional 是本工具的取舍：它在加载器的语义里是「能装但作者劝你别装」，与「可选」共享「不是硬性前提」这一条。
- 形状闸门只对**未被元数据声明**的候选生效。已声明的配置照旧严格解析（缺 `package` 仍告警），因为那是作者自己写进 toml 的承诺。
- 名字判定只认 `mixin` / `mixins` 整段，所以 `mixinhook.json`、`data/x/mixing.json` 这类名字不会被发现 —— 这类命名本来也不是任何加载器的约定。
- 依赖的 `side` / `ordering` 语义没有跟进 `incompatible` 做额外推断：一条 incompatible 依赖照样带上它声明的 side，报告只是把 kind 说对。
- `name` 在不存在的 workspace 上仍然不让整单失败：概览照常产出，只是没写进库里 —— 一次巡检不该因为归档失败就丢掉四段读数。`data.attached` 仍只在真的写进去时出现。

**测试**：新建 `test/features-v2350.mjs` 34 项；`npm test` 共 2035 项。

## [2.34.0] — 2026-12-02

**缓存与读取器各信了一个不该信的数：载荷里装了 slim 和 Gradle 的产物、`compressedSize` 没有上界、反编译器的版本没进键**

第一处是**缓存存多了一层**。`slim` 与 `gradle` 都不在 `taskCacheKey()` 里，这本身是设计：它们是从一份源码树派生的，不该改变「这份 jar + 这套选项 = 这份源码」的判断。可填充跑在 slim 删完文件、Gradle 脚手架写完**之后**，而命中路径重放 `gradle`、完全不跑 `slim`。于是三种行为错位：`slim: true` 填过之后 `slim: false` 的调用拿到删过 `package-info` / `module-info` 的树；`slim: true` 一旦命中就静默 no-op；`gradle: true` 把 `build.gradle` / `settings.gradle` 当源码缓存，`gradle: false` 凭空得到 Gradle 工程，`filesWritten` 与 `bytes` 也跟着虚高。`execute.ts:1227` 那句「project scaffolding is not part of the cache payload」写的是意图，代码做的是反面。现在填充挪到第 5 步反混淆之后、slim 与 Gradle 之前：载荷只放「反编译 + 反混淆」这一层，两个派生在两条路径上都各自算一次，键仍然不必认识它们。

第二处是**分配听命于中央目录**。`read()` 用 `entry.compressedSize` 直接 `Buffer.alloc()`，而上限只管 `uncompressedSize` —— 声明 2 GiB 压缩尺寸的条目在分配处炸成 `RangeError`，严重时 OOM，用户拿不到可读的错误。现在三处校验，全部抛 `E_JAR_INVALID`：压缩尺寸不得超过「条目上限 + 64 KiB」（deflate 在不可压数据上只涨零点几个百分点，这个余量只是不让分配听命于声明值）；本地头必须落在文件内；`dataOffset + compressedSize` 也必须落在文件内。顺带把 `30` 这个字面量收成 `LOCAL_HEADER_SIZE`。

第三处是**键记的是后端名，不是构建**。`vineflower` 只是名字，升级一次 jar，同一个输入会产出不同的源码，而所有热条目继续服务。现在 `decompiler.version`（manifest 或文件名猜出，取不到就是空串）进键，也记进缓存条目的 meta。

| 改了什么 | 位置 |
| --- | --- |
| 缓存填充从 Gradle 之后挪到 rename 之后、slim 之前 | `src/tool/execute.ts:1332-1358` |
| 命中路径补跑 slim（原来只重放 Gradle） | `src/tool/execute.ts:1227-1243` |
| 报告里补 `slim`，与 `gradle` 对齐 | `src/tool/execute.ts:1242` |
| 新增 `COMPRESSED_SLACK`（64 KiB）与 `LOCAL_HEADER_SIZE` | `src/core/zip.ts:40-43` |
| `ZipArchive` 记住文件长度 | `src/core/zip.ts:70`、`:105-108` |
| `read()` 三道边界校验 | `src/core/zip.ts:126-156` |
| `CacheKeyParts.decompilerVersion` 进 canonical JSON | `src/core/task-cache.ts:28`、`:82` |
| 缓存键与 meta 带上 `decompiler.version` | `src/tool/execute.ts:1179`、`:1347`、`:1357` |
| 新建 `test/features-v2340.mjs` | 31 项 |

| 形状 | 改前 | 改后 |
| --- | --- | --- |
| `gradle: true` 填过缓存，再跑 `gradle: false` | 输出目录里出现 `build.gradle` | 没有脚手架 |
| `slim: true` 命中缓存 | 静默不跑 slim（`report.slim` 缺失） | 跑一次，`report.slim` 有读数 |
| `slim: true` 之后 `slim: false` | 拿到删过 `package-info` 的树 | 完整树 |
| 声明 `compressedSize = 2 GiB` 的条目 | `RangeError` / OOM | `E_JAR_INVALID`，消息说明声明值与上限 |
| 本地头偏移越过文件尾 | 读到错位字节后报「header 损坏」 | `E_JAR_INVALID`，消息说明偏移与文件长度 |
| 载荷范围越过文件尾 | 短读后按损坏处理 | `E_JAR_INVALID`，消息说明需要多少字节、文件多大 |
| 升级 vineflower jar 后再跑同一份 jar | 命中旧条目，喂上一版的源码 | 键不同，重跑 |

**没有新增**：报告、SARIF、`parser-snapshot` 的输出没有新增字段或改变形状（421 组 / 614 个类型不变）；`compressedSize` 的余量只影响拒绝的阈值，正常条目一个字节都没变。

**边界**

- 载荷是「反编译 + 反混淆」，所以 `slim` 与 Gradle 的耗时不会因命中而消失 —— 省的是反编译器。
- 压缩尺寸的上界是「条目上限 + 64 KiB」，不是精确的体积校验：CRC 不验，解压后仍按 `uncompressedSize` 上限截。
- 版本取不到时用空串参与哈希：未知构建与任何具体版本不同档，也不用彼此之间的条目。
- 键里不记反编译器的路径，同一个版本换一份拷贝仍命中；版本相同而内容不同（自编译 fork）不在这一版处理。
- 升级反编译器会让旧条目全部失效 —— 这是有意的，要沿用就把 `decompilerPath` 指回原来的 jar。

**测试**：新建 `test/features-v2340.mjs` 31 项（`gradle` 那一跑之后 `gradle: false` 不再拿到 `build.gradle`、`slim: true` 命中时确实跑过一次且它删掉的文件在 `slim: false` 那一跑里还在、声明 2 GiB 压缩尺寸给 `E_JAR_INVALID` 而不是崩溃、头偏移越界与载荷越界各有自己的消息、两个 vineflower 构建的键不同、未知版本自成一档）；`npm test` 共 2001 项。
## [2.33.0] — 2026-12-02

**两处静默失败，外加同一段路上的两处重复：缓存键不认识映射表、资源提取按错了上限、一个 jar 的中央目录被解析两遍**

第一处是**缓存命中一件不该命中的事**。`taskCacheKey()` 把映射表描述成 `${source}:${classes}` —— 来源名加类数，`args.mappingsPath` 本身不进 key。换一份类数相同的 `.tsrg`（调试映射时最常做的事）key 逐字节相同，`readTaskCache()` 于是把上一次的 rename 结果 `cp` 回输出目录，审计日志写 `cache hit`、`logTail` 写 `Restored from task cache`，一个字都不提示。被 `refresh` 更新过的官方映射同理。现在映射表自己记着它是从哪段文本读出来的（sha256 前 16 位；合成表把两半都记上），缓存键改用这个摘要。

第二处是**设计要跳过的条目变成了整单失败**。`mode: "resources"` 开归档时不传 `maxEntryBytes`，走 `zip.ts` 默认的 16 MiB；而 `extractResources()` 是**先读后判**——`buffer.length > 32 MiB` 才 `continue`。于是 16–32 MiB 的条目在 `read()` 里抛 `E_JAR_INVALID`，一张大贴图就能让整个调用失败，尽管提取器本来就打算跳过它。`resources.ts:61` 自己开归档时设的是 32 MiB，行为随「谁开的归档」分叉。现在上限从 `resources.ts` 导出、调用方传同一个数，大小判断提到 `read()` 之前用 `entry.uncompressedSize`。

第三处不是失败，是**同一件事做了两遍**（审查报告里的两处 P3，同一条调用链上）。`zip.ts` 里的 `readAt` 写了两份、逐字相同：私有方法给 `read()` 用，模块级那份给中央目录解析用。而一次调用会把同一个 jar 的中央目录解析两遍——第一遍是 inspect，第二遍是各自分支自己开的归档（`preflight` / `resources` / `metadata` / `mixin` / `bytecode` 各开一次，`decompile` 则是加密扫描那一次）。解析一遍要重找 EOCD 再把整段目录读出来（上限 64 MiB 分配），两遍就付两遍。现在 `ZipArchivePool` 在一次工具调用里只开一个归档：`executeDecompileTool` 建池、在 `finally` 里一次性关掉所有句柄，八处开归档的地方全部改成 `borrowArchive()` 借用；借来的归档由池子关，借用方不关。

| 改了什么 | 位置 |
| --- | --- |
| `MappingTable` 新增 `digest?: string`：解析所用文本的 sha256 前 16 位，合成表记 `a+b` | `src/core/mappings.ts:64` |
| 新增 `digestOf()` / `combineDigests()` | `src/core/mappings.ts:114`、`:119` |
| 五个装载器都登记摘要：Mojang、SRG、intermediary、yarn、本地文件（含 CSV 别名分支） | `src/core/mappings.ts:773`、`:790`、`:836`、`:859`、`:864-885`（`loadFromFile`） |
| `chainTables()` 与 `buildSrgReadable()` 把两半合成一个摘要 | `src/core/mappings.ts:262`、`:329` |
| 缓存键改用 `${source}:${classes}:${digest ?? origin}` | `src/tool/execute.ts:1130` |
| `MAX_ENTRY_BYTES` 改为导出，`extractResources()` 里先算 `entryLimit` | `src/core/resources.ts:66`、`:69` |
| 大小判断提到 `read()` 之前（按 `entry.uncompressedSize`），读后的长度检查留作第二道防线 | `src/core/resources.ts:101`、`:103` |
| resources 模式开归档时传同一个上限 | `src/tool/execute.ts:488` |
| `zip.ts` 的两份 `readAt` 合成一份：`read()` 改走模块级那一份 | `src/core/zip.ts:111`、`:122`、`:243` |
| 新增 `ZipArchivePool`：按「路径 + 条目上限」借出同一个归档，失败不缓存 | `src/core/zip.ts:191-232` |
| `ExecuteContext.archives?` 与 `borrowArchive()`：有池就借、没池就自己开并且自己关 | `src/tool/execute.ts:102`、`:117-128` |
| `executeDecompileTool` 建池并在 `finally` 关闭，原函数体改名 `runDecompileTool` | `src/tool/execute.ts:174-190` |
| 八处 `ZipArchive.open` 改成借用：嵌套后处理、inspect、preflight、resources、mixin、bytecode、metadata、加密扫描 | `src/tool/execute.ts:214`、`:395`、`:438`、`:488`、`:550`、`:586`、`:812`、`:1940` |
| `resources` 模式下 inspect 那次也用 32 MiB 上限，免得为不同上限再解析一遍 | `src/tool/execute.ts:394` |
| `scanJarEncryption()` 改收 context（它原来自己开一次归档） | `src/tool/execute.ts:1933` |

**行为变化**

| 形状 | 改前 | 改后 |
| --- | --- | --- |
| 换一份类数相同的 `mappingsPath` | 命中旧条目、rename 结果回滚、日志写 `cache hit` | key 不同，重跑 |
| 同一份映射换个路径/文件名 | 重跑一次（`origin` 变了） | 命中旧条目（摘要只认文本） |
| 表尾多一个换行 | 重跑 | 重跑（摘要按字节；表内容相同不影响结果） |
| resources 里 17 MiB 的贴图（归档默认 16 MiB） | 整单抛 `E_JAR_INVALID` | 正常提取（在上限 32 MiB 之内） |
| resources 里 33 MiB 的条目 | 抛 `E_JAR_INVALID` | 跳过，其余照常写出 |
| entry 头声明的尺寸小于实际 | 读后按实际长度跳过 | 同（`read()` 后仍检查一次） |
| 一次调用里同一个 jar 的中央目录解析次数（五种只读模式） | 2 | 1 |
| 同上，`decompile` | 2（inspect + 加密扫描） | 1 |
| 同上，`decompile` + `includeNestedJars` | 3 | 1 |

**没有新增**：`MappingTable.digest` 是可选字段，只在缓存键里用；`ZipArchivePool` 是内部结构，报告、SARIF、`parser-snapshot` 的输出一个字符没变（421 组 / 614 个类型）。摘要不是完整性校验（不做逐字节比对，也不写进审计日志）。

**边界**

- 摘要按**文本字节**算：换行、编码、行尾空白不同就是另一张表，即使解析出的映射一模一样 —— 这只会多跑一次，不会用错缓存。
- 手上没有文本的表（手工构造的 `MappingTable`）回落到 `origin`；五个装载器产出的表都带摘要，所以这条回落只为将来留着。
- 资源上限仍是 32 MiB，没有变大：17–32 MiB 现在能提取，是因为上限一致了，不是因为放宽了。
- `listOnly` 不受影响：列目录本来就不读内容，也不受上限约束。
- 池子是**每次工具调用**一个：batch 的每个 job 各自跑一次 `executeDecompileTool`，建池关池都跟着自己的调用走，不会把一整批 jar 同时开在手上；Jar-in-Jar 的 payload 属于同一次调用，共用一个池。
- 借用方不得关闭借来的归档；池关掉之后再借会抛 `E_JAR_INVALID`（走到这里说明代码有 bug，不是输入问题）。
- 池子的前提是「一次调用里同一个 jar 不会被改写」：现在唯一的写入目标是输出 jar，且总是新路径。将来若有原地改写的路径，必须先关池。
- 归档句柄现在活到调用结束，`decompile` 期间 JVM 在读同一个 jar（只读共享）。七个模式（含 `decompile`，`modmenu-7.2.2.jar` 写出 40 个文件）实测全部通过。

**测试**：新建 `test/features-v2330.mjs` 27 项（映射表的身份是文本 / 缓存键跟着摘要走 / 17 MiB 不再整单失败 / 尺寸在读之前读出来 / 一个 jar 在一次调用里只解析一次中央目录）；`npm test` 共 1970 项。

## [2.32.0] — 2026-12-02

**同一条路径上的两份文件，谁排前面不取决于调用方**

`mergeFacades()` 的桶内排序与 `orderBySource()` 都只比 `relative`，注释里写着「平手只可能因为同一个文件被列了两次，稳定排序保留调用方顺序」。这句话是错的：同一条路径上可以有两个内容不同的文件（不同目录映射到同一相对路径、同名不同扩展名、调用方把两份源码塞进同一个 relative），这时先后仍由调用方列文件的顺序决定 —— 于是成员顺序、`line`、以及两份文件声明同一签名时活下来的那一条，都跟着输入走。而 `extractApi()` 是导出函数，五个模块各交一份自己走目录得到的顺序。

| 改了什么 | 位置 |
| --- | --- |
| 新增 `sourceTexts: WeakMap<ApiType, string>`，在 `extractApi()` 读完一个 `source` 后把它产出的类型逐个登记到该 source 的文本上 | `apisurface.ts:1902` |
| 新增 `compareSourceEntries()`：先比 `relative`，相同再比**来源文本**（字典序），都相同才返回 0 | `apisurface.ts:1938` |
| `orderBySource()` 改用 `compareSourceEntries` | `apisurface.ts:1951` |
| `mergeFacades()` 的桶内排序改用 `compareSourceEntries`，并把「平手只可能是同一个文件列两次」那段注释整段改写 | `apisurface.ts:1988` |
| 删掉第一版试过的 `memberSignature()`（它按内容键排序，会重排同一个文件里的类型） | 已删除 |

**行为变化**

| 形状 | 改前 | 改后 |
| --- | --- | --- |
| 一条路径两条声明 | 两种列法两种答案 | 一种答案（按文本序） |
| 一条路径一个名字两批成员 | 成员顺序跟调用方 | 成员顺序由文本定 |
| 一条路径两个门面、签名冲突 `pick():Int` / `pick():String` | 存活者跟调用方 | 存活者固定 |
| 门面与真类抢同一路径 | 六种列法两种答案 | 一种答案 |
| Java 与 Kotlin 抢同一路径 | 两种答案 | 一种答案 |
| 同一文件里的 `fun helper` 与 `class Helper` | 书写顺序 | **书写顺序（未变）** |

**没有新增**：`ApiType` 上没有加字段（来源文本放 `WeakMap`，它是关于读法的事实，不是 API 的一份，绝不进报告或 SARIF）；`parser-snapshot` 的答案是 421 组源码集合 / 614 个类型，与改前一致，语料里没有同路径的两份文件，证据是探针不是语料。

**边界**

- 只按文本字典序定先后：不看 mtime、不看大小、不看内容语义。
- 同一份文本列两次是真正的平手，稳定排序保留调用方顺序 —— 这条看不见，也不会被这条规则改变。
- 同一文件内的所有类型共享同一份文本，比较返回 0，因此文件内仍是**书写顺序**（v2.25.0 的承诺没被破坏；第一版按 `fqn` 排序时就是在这里翻的）。
- 合并后的门面仍落在自己那个文件的路径位置上，位置约定与 v2.25.0 相同。
- 文本比较是码位序，不是人眼字母序。

**测试**：新建 `test/features-v2320.mjs` 22 项（一条路径两条声明 / 一个名字两批成员 / 两个门面 / 与其他文件 / 剩下的平手 / 别的都没动）。

**一并入库：交接记录与实测报告**

每一轮的交接记录（32 份，v2.0.0→v2.32.0）与 4 份 `MEASURED.md` 一直放在仓库外的 `D:/works/.scratch/`，而且**没有任何文档引用过它们** —— 也就是说，按「只留被引用的」这条标准整理中间文件时，它们会一起进垃圾桶。它们记的恰恰是 `CHANGELOG` 里没有的那部分：这一版在回答什么问题、病根在哪个函数、试过什么没成、下一版还剩什么。这次收进仓库：

| 收了什么 | 去处 |
| --- | --- |
| 32 份交接记录 + 版本索引 | `docs/handoff/`（`README.md` 里是 v2.0.0→v2.32.0 清单） |
| 4 份实测报告（p2100 / p220 / p250 / p270） | `docs/evidence/<轮>/MEASURED.md` |
| 13 个只被裸文件名引用的探针（`probe-order.mjs` 这类） | `docs/evidence/<轮>/` |

判定标准：**能自己打印读数**的才留 —— 探针、实测报告、改前改后的原始输出。一次性补丁脚本、文档片段、二分中间探针（`probe2…probe8`）、构建日志，内容都已落进本文件或 `docs/maintenance/`，随 `.scratch` 一起删除；`p2200`/`p2220` 的测试 jar 与 java 样本不留（测试里会临时重建）。

裸文件名原来根本对不上文件，现在有对照表（`docs/evidence/README.md`）；92 处 `docs/evidence/…` 引用全部落地，唯一两处「缺失」是 `p250/run-suites.sh` 自己写出的 `suites.txt` / `red.txt`，运行时产物不算悬空。`p220/apply-member-accessors.mjs` 是对 v2.1.0 源码打锚点的实验脚本，对今天的源码会报 `markers not found` 后 `exit 2` —— 预期结果，不是坏。

**核验**：代码无改动，`npm test` 64 个套件 1943 passed / 0 failed，`gen-full-source --check` 与 `tsc --noEmit` 均通过。

## [2.31.0] — 2026-12-02

**一份词法，三个问题**（次版本：`mask.ts` 与 `tokens.ts` 各自手写的同一份读法收进新的 `toolkit/spans.ts`）。

### 病根

`maskSource()` 与 `tokenizeSource()` 各写了一份同样五个形状的循环 —— 行注释、块注释（Kotlin 允许嵌套）、三引号字面量、引号字面量（含转义）、字符字面量（含未闭合兜底）—— 各 85 行，只靠 `features-v2120` 的一条测试保证「掩码抹掉的东西正好是 token 说不是代码的东西」。这份重复是 v2.11.0 与 v2.12.0 分两次长出来的：一份改了嵌套块注释、另一份没跟，掩码与 token 就会给出两种答案，而下游的 `scan.ts` 与 `apisurface.ts` 会分别相信其中一个。

### 改了什么

| 文件 | 变化 |
| --- | --- |
| `src/toolkit/spans.ts`（新） | `scanSpans(text, options, onSpan)` 一遍读完五种形状，只回答「代码从哪继续」；`SpanKind` 是 code / comment / string / char |
| `src/toolkit/mask.ts` | `maskSource()` 改由 `scanSpans()` 驱动，`blank()` 与 `isNewline()` 原样保留 |
| `src/toolkit/tokens.ts` | `tokenizeSource()` 改由 `scanSpans()` 驱动，code run 内联细分成 space / word / number / punct |
| `src/toolkit/scan.ts` | 一行未改（它消费掩码，问的是「括号在哪闭合」） |

### 行为变化

| 形状 | 改前 | 改后 |
| --- | --- | --- |
| 554 个语料文件的 token 流 | — | 逐字段相同 |
| 554 个语料文件的掩码 | — | 逐字符相同 |
| 16 个对抗形状（嵌套块注释、未闭合引号、CRLF、`1_000`、`$` 与 unicode 标识符…） | — | 逐字段相同 |
| 小文件掩码吞吐 | — | 0.95–0.98× |

没有新增任何模式、参数、错误码。

### 边界

- 只合成一层，不是合成一个文件：`scan.ts` 仍只认掩码，`tokens.ts` 仍是唯一产出 token 的地方，两者互不 import（测试直接读源码断言）。
- 「让掩码走 token 层」这条路仍然关着：实测小文件 2.68× 慢、415KB 文件 4.08× 慢（每 KB 417.7 个 token 对象）。文件头写明了这个数，将来想改先看它。
- 未闭合的 `'` 留在 code run 里（与旧掩码一致），未闭合的字符串停在行尾。
- code run 的细分边界与旧 `tokenizeSource()` 逐字相同：换行与制表符是两个 space token，这个粒度没有被顺手「优化」。
- 吞吐差异在噪声内，本版不宣称变快。

### 测试

`test/features-v2310.mjs`，20 项。零行为变化的证据是 `../docs/evidence/p2310/compare-layers.mjs`：把 HEAD 版两个文件单独编译成 `old-lib/`，与新 `lib/` 在 570 个文本上逐字段对拍 —— token 差异 0、掩码差异 0。

## [2.30.0] — 2026-12-02

**换行写出来的类型属于上面那条声明**（次版本：`declarationSpans()` 的向前看多认一种头部）。

### 病根

v2.29.0 给换行处加了向前看：下一个非空白是 `{` 就把下一行拉进这条声明，或者下一个是 `:` 且已写出的部分已经是**类型**头部（`class` / `interface` / `object`）时也拉进来。属性的类型恰好也是用 `:` 写的，而 `val x` 不是类型头部，于是同一条声明被切成两条：

```
val x            一条声明：名字有了，类型没有
  : Int = 1      另一条声明：什么也不是
```

成员保住了名字与种类，丢掉了类型 —— `getX` 读成 `Any`；`fun f()` 换行写返回类型读成空；`const val` 读成 `Any`。写成一行就都对。没有任何东西被凭空造出来（从来没有多出 `demo.Int` 这种类型），所以这处只有在**比类型**的时候才看得见，比名字时一切正常。

### 改了什么

| 文件 | 改动 |
|---|---|
| `src/forward/engineering/apisurface.ts` | 新增 `MEMBER_HEADER_SO_FAR`：已写出的部分是不是属性或函数（`val` / `var` / `fun`，前置修饰符任意） |
| `src/forward/engineering/apisurface.ts` | `nextBelongs` 的 `:` 分支从「类型头部」扩成「类型头部**或**成员头部」 |

两行改动，一行规则。

### 行为变化

| 形状 | 改前 | 改后 |
|---|---|---|
| `val x` 换行 `: Int = 1` | `getX:Any` | `getX:Int` |
| `val items` 换行 `: List<String>` | `getItems:Any` | `getItems:List<String>` |
| `fun f()` 换行 `: Int = 1` | `f:` | `f:Int` |
| `const val LIMIT` 换行 `: Int = 3` | `LIMIT:Any` | `LIMIT:Int` |
| `interface I { val v` 换行 `: Int }` | `getV:Any` | `getV:Int` |

一行写与换行写从此是同一个答案；Java 侧不变（走另一条读器），换行父类型子句、Allman 花括号、多行参数表、默认值另起一行都不受影响。

### 没有新增

没有新函数、没有新开关、没有新的读取阶段 —— `MEMBER_HEADER_SO_FAR` 是同一个向前看里的第二个判据。

### 边界

- 判据看的是**已写出的文字**：`val x` 之后一行以 `:` 开头的表达式在 Kotlin 里不合法，所以这条不会误接；但反过来，`val x` 之后若真是别的东西以 `:` 开头，也会被当成类型。
- 只认 `val` / `var` / `fun` 三种头部；`typealias A` 换行写 `= …` 走的是原有规则（`=` 在行末不可能，所以本来就靠下一行 `=` 连接）。
- 顶部属性与 `const val` 落在文件门面类上，规则相同，只是主人不同。
- 组件表、参数表、父类型子句的边界一概没动。

### 测试

`test/features-v2300.mjs` 28 项：一行与换行的五组对照（属性 / 泛型属性 / 函数返回 / `const val` / 接口属性，逐字相同才算过）

### 顺带修正：reports 的 checks 链少了三个数

`docs/reports/README.md` 的 checks 链是一行数字、一行版本，靠上下对齐做交叉验算。它少了 **1354（2.7.0）、1482（2.13.0）、1501（2.14.0）** 三个数，于是链只有 60 项而版本列有 63 项，从 2.15.0 起两行错位 3 —— 拿 `1873` 去对 `2.27.0` 会得到错答案。三个数已按各 tag 的 `README.md` 实测值补回，现在 63 对 63 一一对齐；`test/regressions-v110.mjs` 的「README, CHANGELOG and checklist agree with the code」里加了两条断言盯着「两行项数相等」与「链尾等于声明总数」，不新增检查项（总计数仍是 1901）。、五种属性头部（getter / setter / `lateinit` / `override` / 两个属性连写）、向前看不凭空造东西（类型没多出来、Java 不受影响、父类型子句仍归位、块体函数返回类型）、相邻形状不变（Allman 类里的属性、多行参数表、默认值另起一行、类型与 getter 同行的属性）。

## [2.29.0] — 2026-12-02

花括号另起一行也属于上面那条声明（补丁版本：修掉 `declarationSpans()` 的换行切分）。

### 病根

`declarationSpans()` 按「换行处没有未闭合的东西就结束一条声明」切分，这条规则本身是语法。但花括号写在下一行时它把一条声明切成了两条：

```
class C            一条声明，没有体
{  fun f() {} }    另一条声明，体在里面
```

体里的成员于是落在一个没有主人可挂的位置上，整个类型读成空 —— 而 jar 侧一直列着它的每个成员，一对未改动的代码报成「把所有成员都删了」。同一个病也吃掉另起一行的父类型子句（`class C` 换行 `: Base()`），而那正是长父类型列表常见的位置，于是连 `supertypes` 一起丢。

### 改了什么

| 位置 | 改动 |
|---|---|
| `apisurface.ts` `declarationSpans()` | 换行处多一次向前看：下一个非空白字符是 `{` 时，这条声明不结束 |
| `apisurface.ts` `TYPE_HEADER_SO_FAR` | 下一个字符是 `:` 且已写出的部分已经是类型头（`class` / `interface` / `object`，前面可以带修饰符）时，也不结束 |

只有一条规则、一个位置：`declarationSpans()` 是 Kotlin 侧的声明边界，Java 侧有自己的读器，未被触碰。

### 行为变化

| 形状 | 改前 | 改后 |
|---|---|---|
| `class C` / `{ fun f() {} }` | `C:`（零成员） | `C: f` |
| `object O` + 下一行 `{` | `O:`（零成员） | `O: g` |
| `interface I` + 下一行 `{` | `I:`（零成员） | `I: h` |
| `enum class E` + 下一行 `{` | `E:`（零成员，常量也没有） | `E: A B f` |
| `class S` / `: Base()` / `{` | `S:`（成员与父类型全丢） | `S: f`，父类型 `Base` |
| `class T(` 参数 `)` / `: Base()` / `{` | `T: getA`（父类型与体全丢） | `T: getA f`，父类型 `Base` |
| 嵌套的 `class NB` 也另起一行 | 内层整个不见 | `demo.NA.NB: f` |

不变：同行花括号、Allman 字段与方法、Kotlin 缩进 `get()`、空体类型、Java 侧的 Allman（`apisurface.ts` 的 Java 读器本来就走另一条路）。

### 没有新增

没有新的工具、模式、参数、错误码或 finding 码。

### 边界

- 这条向前看只在换行处生效；行内已经由「有没有未闭合的东西」决定。
- `:` 只在已写出类型关键字时才把下一行拉进来；属性 `val x` 换行写 `: Int` 仍算同一条声明（那是原来就有的续行规则），不会被误判成新类型。
- Java 侧不受影响：`declarationSpans()` 只服务 Kotlin 的声明边界。
- 花括号另起一行、且中间夹着注释时，注释已被掩码，仍然认得出来。
- 同一条规则对函数也生效（`fun f()` 换行 `{`），但成员的读法不变 —— 带体的声明本来就只读头部。

### 测试

`test/features-v2290.mjs` 23 项：花括号另起一行（5）、父类型另起一行（3）、构造器+父类型+体三行分开（3）、嵌套仍是嵌套（4）、别的都没动（4）、向前看不吞掉后面（4）。纯源码读器，不需要 JDK，也不需要 jar。

## [2.28.0] — 2026-12-02

枚举常量区按括号走法读（次版本：`apisurface.ts` 最后一处手写扫描收进 `scan.ts`）。

### 病根

常量区以前用一条正则逐片匹配：`^\s*(名字)\s*(?:\(([^)]*)\))?\s*[,;{]?\s*$`。这条正则假设常量的实参是一段没有括号的文本，而实参是表达式——

- `A(1 > 2 ? 1 : 0)`、`A(x -> x + 1)`：`>` 与 `->` 让后面的括号看起来是多余的；
- `A(Math.max(1, 2))`、`A(maxOf(1, 2))`、`A(java.util.List.<String>of("a"))`：`[^)]*` 在第一个 `)` 就停，剩下的 `)` 让整片对不上；
- `A(new String[]{"a", "b"}[0].trim())`：切常量体用的又是「第一个 `{`」，于是在数组初始化器处截断；
- `@Deprecated A, B;`：注解让整片对不上。

一整片对不上，那个常量就从答案里消失，而 jar 侧一直报它 —— 一对未改动的代码于是报成「移除一个成员」。同一个病的另一面在 Kotlin：枚举里 `;` 可以省略，于是整个体被当常量表；体里的表达式方法（`fun f(): Int = 1`）没有花括号，被一起吃进常量名。

### 改了什么

| 位置 | 改动 |
|---|---|
| `src/toolkit/scan.ts` | 新增 `topLevelIndexOf(text, character, options)`——先掩码，再一遍走完，只在括号深度零处回答某个字符的下标；`TopLevelOptions` 带 `from` / `to` 窗口与 `angles` 开关 |
| `apisurface.ts` `topLevelSemicolon()` | 14 行手写循环改成一行委托（旧版在原文上数，字符串里的 `;` 或 `{` 会把深度带偏） |
| `apisurface.ts` `readEnumConstants()` | 常量区按 `splitAtTopLevel(statement, ',')` 切；每片用 `topLevelIndexOf(piece, '{')` 找体，只有深度零的 `{` 才算 |
| `apisurface.ts` `enumConstantName()` | 替掉那条正则：先剥注解，取前导标识符，余下要么为空、要么是一对配平括号（`matchingIndex`） |
| `apisurface.ts` Kotlin 枚举 | 常量区结束在体内第一个**顶层** `;`，其后的声明照旧按声明级递归读 |
| `apisurface.ts` | 删掉「枚举 span 里没有花括号就整段当常量表」的分支——它把表达式体的方法吃掉了 |

### 行为变化

定向探针 38 个形状里 15 处读数改变，其余逐字相同：

| 形状 | 改前 | 改后 |
|---|---|---|
| `A(1 > 2 ? 1 : 0), B;` | 常量全丢 | `A B` |
| `A(x -> x + 1), B;` | 常量全丢 | `A B` |
| `A(Math.max(1, 2)), B;` | `A` 丢 | `A B` |
| `A(new ArrayList<>()), B;` | `A` 丢 | `A B` |
| `A(new String[]{"a"}[0]), B;` | `A` 丢 | `A B` |
| `@Deprecated A, B;` | `A` 丢 | `A B` |
| Kotlin `A(maxOf(1, 2)), B;` | `A` 丢 | `A B` |
| Kotlin `A {\n fun g() {}\n }` | `A` 丢 | `A` 带体 |
| Kotlin 表达式体方法 | 被当常量吃掉 | 读成成员 |

### 没有新增

没有新的工具、模式、参数、错误码或 finding 码。

### 边界

- `topLevelIndexOf()` **不夹零**：深度转负的文本没有「顶层字符」可指，返回 `-1`。
- 常量实参按 `splitAtTopLevel(statement, ',')` 切时 `angles` 是**关**的——实参是表达式，`<` 与 `>` 是比较而不是泛型。
- Kotlin 常量区只到体内第一个顶层 `;`；`;` 之前出现的 `{ … }` 全算常量体。
- 注解只认名字前面的那一段；写在实参里的注解不影响边界。
- Kotlin 类型的左花括号如果写在**下一行**（Allman 风格），整类成员仍然读不出来——这是既有缺陷（v2.27.0 逐字相同），不属于本版。
- Java 常量区仍以体内第一个顶层 `;` 结束；没有 `;` 时整段都是常量。

### 测试

`test/features-v2280.mjs` 41 项：`topLevelIndexOf()` 的九种边界、实参是表达式（10）、常量可以带体（4）、常量区之后照旧（6）、Kotlin 同两条规则（8）、整文件（4）。纯源码读器，不需要 JDK，也不需要 jar。

## [2.27.0] — 2026-12-02

**The alias was a name for a type, and the reader read it as one.** 源码侧的 `typealias` 只用来展开，本身不产 `ApiType` —— 这是对的，class 文件里没有别名的位置，编译器早把它擦掉了，调用方链接的是展开后的类型。错的是**收集**：别名会折行，收集器却逐行读；参数表用 `[^<>]*` 切，而一个带上界的参数自带尖括号。两处都让别名漏收或参数丢失，于是类型停在别名名上：`fun take(a: Ref)` 读成 `take(Ref)`，jar 侧是 `take(String)`，一对未改动的源码与 jar 就报成「改了一个成员」。

| 文件 | 改了什么 |
| --- | --- |
| `src/forward/engineering/apisurface.ts` | `KT_TYPEALIAS` 只抓名字，参数表与类型体改由 `parseTypeAlias()` 从后续文本读；新增 `typeAliasComplete()` 判断声明是否已经写完（括号闭合、末字符不在 `[=,.:(&\|-]` 里），`collectTypeAliases()` 因此可以跨行累加；参数表用 `matchingAngle()` 配对切分，每项只取前导名字，所以 `out T`、`T : Comparable<T>` 都读成 `T`；`where` 子句在展开前剥掉 |
| 同上，`resolveAliasType()` | 查找前先剥掉名字尾部的 `?`：空安全标记属于使用处，不属于名字，`Ref?` 仍然指向别名 `Ref` |
| 同上，`ensureFacade()` 注释 | 原句「a `typealias` has no class file carrier at all」说得太满，改成「描述符里没有；名字还留在 `kotlin.Metadata` 这个本工具不解码的 protobuf 里」 |

**行为变化**（`probe-alias2.mjs` 十个形状，改前 → 改后）

| 形状 | 改前 | 改后 |
| --- | --- | --- |
| 折行的别名当父类型 | `Impl[Alias]` | `Impl[Base]` |
| 折行的别名当属性类型 | `getName():Ref` | `getName():String` |
| 折行的别名当泛型实参 | `take(List<Ref>):Int` | `take(List<String>):Int` |
| 两个别名串联、第一个折行 | `take(A):A` | `take(String):String` |
| 折行的别名在另一个文件里 | `take(Ref):Int` | `take(String):Int` |
| 折行 + 上界 + 实参 | `take(Ref<Int>):Ref<Int>` | `take(Map<String,List<Int>>):Map<String,List<Int>>` |
| 带上界的别名当父类型 | `Impl[Alias<String>]` | `Impl[Base<String>]` |
| 同一文件两个折行别名 | `take(Two):Two` | `take(String):String` |
| 可空标记挡在别名名前（`Ref?`） | `take(Ref):Int` | `take(String):Int` |

**没有新增。** 没有新的 `ApiType` 种类，没有新的导出，也没有新的文件。别名仍然不产类型 —— 这一版修的是「它作为名字没被展开」。

**边界**

1. **别名不是 API 条目。** 编译器把 `typealias` 擦掉，任何描述符都不会提到它；把它读成 `ApiType` 会让每一对源码与 jar 都多出一条 jar 永远没有的「新增类型」。判据和 v2.26.0 一致：class 文件表达不出来的东西，就不进两侧共用的表面。
2. 名字确实还活在 `kotlin.Metadata` 里（protobuf）。将来若解码它，才可能报「别名改名」；代价是源码侧多一条 jar 对不上的条目。
3. 自引用的别名（`typealias A = A`）原样保留，不循环展开。
4. 别名只在**同一个文件**或**同包按 `import` 跟随**时展开；跨模块的别名（例如依赖里的别名）无从得知。
5. `typealias` 折行时，一行里有 `=` 但后面什么都没有也算「没写完」，会继续吃下一行 —— 直到括号闭合、末字符不像还要接东西为止。
6. 一个只有 `typealias` 的文件什么也不发布（既没有类型，也没有门面类），这和 v2.23.0 钉住的「什么时候没有门面」一致。

**测试**：`test/features-v2270.mjs`，28 项。语料里 25 处 `typealias` 全是单行无上界，所以 `parser-snapshot` 改前改后都 matches —— 这一版的证据是探针，不是基线。

## [2.26.0] — 2026-12-02

**`internal` 有名字了**（次版本：Kotlin 的 `internal` 声明两侧终于对得上，`@PublishedApi` 按 public 读）

Kotlin 的 `internal` 在 class 文件里不是 private，也不是 package-private —— 它是 public，名字后面加 `$<module>`（`kotlin-stdlib` 编出来是 `kotlin_stdlib`）。所以同一个文件的两侧读数是这样分的：源码侧 `kotlinVisibilityOf()` 把 `internal` 映射成 `package`，不发布、连文件门面类都不给；jar 侧 `compiledMember()` 只看访问标志，public 就收，把 `hidden$demo` 当成一个成员。一对未改动的源码与 jar，只要有一处 `internal`，就报「新增一个成员」。

判据只能从字节码来，因为 class 文件不记录「这是 internal」这件事 —— 但它记录了改名。反过来，`@PublishedApi internal` 是**保留原名**的：注解存在的意义就是让 public inline 函数能调用它，编译器因此按普通 public 成员发出去（`kotlin.ResultKt :: createFailure` 就是它，public static 且没有 `$`）。所以判据是「改了名」，不是「可见性低」。源码侧对应地把 `@PublishedApi` 按 public 算。

顺手发现的第二件事让这条规则比原来的设想更宽：Compose 模块里编译器的脚手架全是带 `$` 的名字 —— `$stable` 稳定性字段、`$lambda$1` lambda 体、`$delegate` 委托访问器、`$0` 捕获序号。它们和 `$<module>` 一样不是 API，源码里也没有任何东西读作这些名字。一个 Compose jar 里这样的成员有 6439 个，改前全部被报成成员。

### 改了什么

| 文件 | 改动 |
| --- | --- |
| `apisurface.ts` | `kotlinVisibilityOf()` 多收注解：出现 `@PublishedApi` 就返回 `public`；四个调用点都补上 |
| `apisurface.ts` | `compiledMember()` 多收一个 `kotlin: boolean`，Kotlin 类上成员名含 `$` 就跳过 |
| `apisurface.ts` | `compiledType()` 判 Kotlin：有 `SourceFile` 时由它独占决定（`.kt` 才算），没有时退回 `kotlin.Metadata` 注解 |
| `apisurface.ts` | 新增 `emptyKotlinFacade()`：`X.kt` → `XKt` 且全部成员都是被丢掉的 `$` 名时，整个类型不报 |
| `test/features-v2260.mjs` | 新增 20 项 |

### 行为变化

| 之前 | 之后 |
| --- | --- |
| 源码侧 `internal fun hidden()` 不发布，jar 侧报 `hidden$demo()` | 两侧都不报 |
| 源码侧 `@PublishedApi internal fun visible()` 不发布 | 两侧都报 `visible()` |
| Kotlin 类上 `$stable` / `$lambda$1` / `$delegate` / `$0` 被报成成员 | 不报 |
| 只有 `internal` 声明的 `.kt` 文件在 jar 侧读出一个空门面类 | 整个类型不报 |
| Java 类上名字含 `$` 的成员 | 照旧报，`kotlin` 只对 Kotlin 类成立 |
| 类名里的 `$`（`Outer$Inner` 之类） | 照旧不动，只有成员名受影响 |

真实 jar 上的读数（`mangled` = 成员名含 `$` 的个数，改前 → 改后）：`kotlin-stdlib-2.1.20` 235 → 0（类型数 612 不变，77 个文件门面全留）· `collection-jvm-1.4.0` 73 → 0 · `foundation-desktop-1.7.3` 1085 → 0 · `desktop.jar` 6439 → 0；对照组 `annotation-jvm-1.8.0`、`atomicfu-jvm-0.23.2`、`core-bundle-desktop-1.0.1` 都是 0 → 0，逐字不变。

### 没有新增

没有新参数、没有新导出、没有新工具，`ApiType` 与 `ApiMember` 的形状不变。

### 边界

- 判据是「名字里有 `$`」，不是「可见性是 internal」—— class 文件里没有后者。
- 唯一能让作者故意写 `$` 的写法是反引号名与 `@JvmName("a$b")`；这两种会被一起丢掉。
- Kotlin 判定先看 `SourceFile`（明确证据），没有才看 `kotlin.Metadata` 注解（兜底）。
- 空门面只认 `X.kt` → `XKt` 这一种形状；`@file:JvmName("Utils")` 让类名与文件名无关，那种空门面仍会读成一个空类型。
- 空门面这条规则在测过的七个真 jar 上都没有见证（`emptyFacades=0`），它由手搓的 class 文件钉住。
- `internal class` 本身两侧一致，受影响的只有 `internal` 的成员与顶层声明。

### 测试

`test/features-v2260.mjs` 20 项全绿，自带 class 文件字节构造器（写 `SourceFile` 属性与 `Lkotlin/Metadata;` 注解），不需要 JDK。回归基线 421 组源码集合 / 614 个类型改前改后一致 —— 语料里既没有 `@PublishedApi internal`，也没有「只有 internal 声明」的 Kotlin 文件，所以这次修复的证据是真 jar 与手搓 class 文件，不是语料。

## [2.25.0] — 2026-12-02

**列表的顺序也是答案**（次版本：`extractApi()` 的返回顺序按文件排，不再按调用方列文件的顺序）

`extractApi()` 一个文件一个文件地读，读到谁就先 push 谁的类型，所以返回列表的先后完全等于调用方交进来的顺序。五个模块（`apicompat` / `semver` / `mkdocs` / `versiondiff` / `api` 工具）各交一份自己走目录得到的顺序，同一份源码集合换个列法就得到另一种排列 —— 这个函数的答案不是它输入的纯函数。这和 v2.24.0 修的是同一个病，只是那一版停在「内容」这一层，把「位置」留给了调用方。

v2.24.0 的理由是「那个列表里每一个类型的顺序都是调用方的，单独给门面定第二套排法比现在更难读」。这话对着门面说成立，对着整份列表说就自相矛盾：如果每一处位置都是调用方的，那这份列表就没有一处是源码的函数。所以这一版在列表这一层修，而不是在门面那一层。

### 改了什么

| 文件 | 改动 |
| --- | --- |
| `apisurface.ts` | `extractApi()` 返回前多一道 `orderBySource(mergeFacades(...))` |
| `apisurface.ts` | 新增 `orderBySource()`：按 `relative` 稳定排序，文件内顺序原样保留 |
| `test/features-v2240.mjs` | 两条把旧规则（位置跟着调用方）钉住的检查改写为新规则，不是删掉 |
| `test/features-v2250.mjs` | 新增 22 项 |
| `test/fixtures/parser/baseline.json` | 一组源码集合的类型顺序变了 |

### 行为变化

| 之前 | 之后 |
| --- | --- |
| 同一份源码换个列法，返回列表的排列跟着变 | 24 种列法一种答案 |
| 门面落在「规范文件在输入里的槽位」 | 门面落在它自己那个文件的路径位置上 |
| —— | 语料 421 组里有 1 组的类型顺序变了：`demo.Helper` > `demo.Block` → `demo.Block` > `demo.Helper`（那份语料的文件不是按路径列的） |
| 文件内声明顺序 | 不变，仍是书写顺序 |

### 没有新增

没有新参数、没有新导出、没有新工具，`ApiType` 的形状不变。

### 边界

- 排序键只有一个：`relative`。不是包名、不是类型名、不是目录深度。
- 文件内不排序：稳定排序保住书写顺序。
- 合成的门面 `line` 仍是 1，所以它与同文件其他类型谁先出现由书写顺序决定。
- 成员顺序、`relative`、`line`、去重结果一概不动。
- 只承诺「同一集合、同一读器 → 同一答案」，不承诺跨版本一致。
- jar 侧不排序，两侧配对按 fqn。

### 测试

`test/features-v2250.mjs` 22 项全绿；`test/features-v2240.mjs` 两条改写后 16 项仍全绿。回归基线 421 组里那一组的顺序变化已用 `--write` 接受，差报告留在 `docs/evidence/p2250/snapshot-diff.md`。

## [2.24.0] — 2026-12-02

### 多文件类的合并只看源码，不看调用方列文件的顺序（次版本：把 v2.23.0 那处「按到达顺序合并」改成按路径合并）

病根一句话：**v2.23.0 的合并在到达顺序上做** —— 谁先被列出来，它的成员就排前面、合并后的类型就自称是它、`line` 也从它来；于是同一份源码集合换个文件顺序，读出的成员顺序、`relative`，乃至两份文件声明同一签名时活下来的那一条，全都跟着换。

`extractApi()` 是导出函数，五个模块（`apicompat` / `semver` / `mkdocs` / `versiondiff` / `api` 工具）把它交给自己走目录得到的那份顺序。本仓库自己的 `walkFiles()` 结尾有一句 `found.sort()`，所以真实报告里一次都没翻过 —— **但这个函数的答案不是它输入的纯函数，这本身就是缺陷**，只是运气好没撞上。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| `apisurface.ts` | `mergeFacades()` 改两趟：先按 fqn 分组、每组按 `relative` 做码位排序，再按这个顺序拼成员并去重；返回列表里只保留每个 fqn 的规范那一个 |
| `test/features-v2240.mjs` | 新增 16 项（本身不依赖 JDK，纯源码读器） |

### 行为变化

| 读数 | 之前 | 现在 |
| --- | --- | --- |
| 两个文件，两种输入顺序 | 两种结果（成员顺序与 `relative` 都换） | 一种结果 |
| 三个文件，六种输入顺序 | 六种结果 | 一种结果 |
| 两个文件（`One.kt` / `Two.kt`）与两个真类交错的 24 种顺序 | 合并后的类型有 **2** 种内容 | **1** 种 |
| 两份文件声明 `pick(): Int` 与 `pick(): String` | 先列 Alpha 得 `Int`，先列 Beta 得 `String` | 都是 `Int`（路径最靠前的声明） |
| 单个门面 | 原样通过 | 原样通过（`ordered.length === 1` 时连 `dedupeMembers()` 都不调，逐字不变） |
| 同一个文件列两次 | 一个类型、成员去重 | 一个类型、成员去重（不变） |

合并后类型在返回列表里的**位置**仍跟着调用方：它落在「规范文件在输入里的那个位置」，跟列表里其他每一个类型一样。

### 没有新增

工具、模式、参数、错误码、finding 码一个都没动。`ApiType` 的形状没变，回归基线 421 组源码集合 / 614 个类型一行不改（语料里没有多文件类用例）。

### 边界

- **判据仍是 v2.23.0 那条**：同一个 fqn、且每一份都是门面。门面撞真类那种非法写法照旧报两个类型。
- **排序是码位比较**，不是本地化比较、也不看目录深度：`One.kt` < `Three.kt` < `Two.kt` 是码位顺序，不是人眼里的字母顺序。
- **合并后的类型自称路径最靠前的那个文件**，它贡献的成员行号对得上；其余文件贡献的成员，行号是那几个文件里的行号 —— 合成类型的固有代价。
- **两份文件声明同一签名只留一条**，留路径最靠前的那一份。这写法 Kotlin 本身就拒绝（同一个类里同签名两个函数），读器只是把答案固定下来，不替你纠错。
- **同一个文件列两次**：相对路径相同，稳定排序保留调用方顺序，去重后与只列一次相同。
- **位置仍按调用方**：输入顺序换了，合并后类型在列表里的位置也会换。给门面单独定第二套排法比现在更难读，所以没做。

### 测试

`test/features-v2240.mjs` 16 项：合并内容与文件顺序无关（7）· 单个门面不被碰（3）· 位置跟着规范文件（3）· 合并周围的边界不变（3）。计数 1723 → **1739**。

## [2.23.0] — 2026-12-02

### 门面类是按文件造的，而多文件类不是（次版本：清掉 v2.18.0 留下的那个疑问，并把 `@file:JvmMultifileClass` 收进来）

病根一句话：**门面类是「一个文件一个」造出来的，可 `@file:JvmName("Utils") @file:JvmMultifileClass` 让几个文件共享同一个 JVM 类** —— 于是两个同 fqn 的类型，各自只拿着自己那一半成员。

这一版本来是在查另一个问题。v2.18.0 的交接里留了一句「`extractApi` 对『只有顶层函数、没有任何类型声明』的 `.kt` 文件返回空数组」，这一版先把这句查清楚了：**它已经不成立了**，那句记的是一个当时正在修的缺陷的中间态 —— v2.18.0 自己修掉的第二号缺陷（`fun <K : Comparable<K>, V> pairOf(…)` 的自引用上界把成员整个吃掉）就是它的全部原因，成员没了，落在门面上的东西自然也没了。语料能自己证明这一点：421 组源码集合里 60 组是「只有顶层声明」的 Kotlin 文件，其中 **53 组**的答案里就有门面类型。

真正剩下的是三件事：门面什么时候该有（有 public 顶层声明）、什么时候不该有（`private` / `internal` / `typealias` / 空文件 —— 前两者不是发布表面，`internal` 在字节码里是带 `$module` 名字修饰的 public static，源码侧无从对上；`typealias` 根本没有 class 文件载体），以及**多文件类**。只有最后一件是缺陷。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| `apisurface.ts` | `extractApi()` 收集门面类型（`extractKotlin()` 多一个 `facades` 出参，`ensureFacade()` 里登记），返回前交给新的 `mergeFacades()` |
| `apisurface.ts` | 新增 `mergeFacades(types, facades)`：同 fqn 的门面按出现顺序合并成员（先文件的在前），合并后按「种类 + 名字 + 参数表」去重，复用 `dedupeMembers()`；**只合门面** |
| `apisurface.ts` | `ensureFacade()` 的注释补上「什么时候没有门面」与 `internal` 的 `$module` 修饰 |
| `test/features-v2230.mjs` | 新增 31 项 |

### 行为变化

| 读数（`@file:JvmName("Utils") @file:JvmMultifileClass` 的文件） | 之前 | 现在 |
| --- | --- | --- |
| 两个文件各声明一个顶层函数 | 两个类型 `demo.Utils[one]`、`demo.Utils[two]` | 一个类型 `demo.Utils[one two]` |
| 三个文件 | 三个类型，各一个成员 | 一个类型，三个成员 |
| 两个文件声明同名函数 | 两个类型 | 一个类型，成员一条（去重） |
| 门面 `@file:JvmName("Box")` 与真类 `Box` 同名 | 两个 `demo.Box` | 两个 `demo.Box`（**不变**，见边界） |

两个同 fqn 的类型是比对里最坏的一种噪声：jar 侧是一个类带全部成员，源码侧是两个类各带一半，于是每一半都被报成「这一半被移除、另一半被新增」。

### 没有新增

工具、模式、参数、错误码、finding 码一个都没动。`ApiType` 的形状没变（没有为门面加标记字段，否则 421 组回归基线的每一行都会变）。

### 边界

- **只合并门面，不合并门面与真类**：`@file:JvmName("Box")` 撞上同文件的 `class Box` 不是合法 Kotlin（`Duplicate JVM class name`），读器仍报两个同 fqn 的类型 —— 把它悄悄折进那个类里，等于用读器的宽容掩盖一个编译错误。两个 `@file:JvmName` 指向同一个名字同理，只是合并对它们无害。
- **合并后的门面记的是第一个文件的 `relative`**：成员各自带自己的 `line`，但没有文件字段，所以第二个文件的成员行号只在那一个文件里有意义。
- **`internal` 仍然不算发布表面**：这条是 v1.9.0 定下的口径（`kotlinVisibilityOf()` 把 `internal` 映射成 `package`），这一版没有推翻它，只在注释里写清代价 —— 字节码里它是 public static，名字还带 `$module` 修饰，两侧本来就对不上名字。
- **`typealias` 仍然不产出类型**：它在 class 文件里没有载体，补上反而制造反向偏差（源码有、jar 永远没有）。它的作用仍体现在被别处解析掉的类型名上。
- **语料零漂移**：`scripts/snapshot-parser.mjs` 的 421 组源码集合 / 614 个类型改前改后 digest 相同 —— 语料里没有一个 `@file:JvmMultifileClass` 用例。证据是定向探针（`probe-merge.mjs` 四个形状的前后对拍）与 `test/features-v2230.mjs` 的 31 项。

### 测试

`test/features-v2230.mjs` 31 项：顶层声明落在门面上（7）· 什么时候没有门面（7）· 曾经读成空的那一类形状（3）· 门面的名字从哪来（4）· 多文件共享一个门面（6）· 门面与 jar 侧同形（4）。

## [2.22.0] — 2026-12-02

### 编译器写的那三个方法有名字了（次版本：`classfile.ts` 记下 ObjectMethods 引导方法）

病根一句话：**record 的 `equals` / `hashCode` / `toString` 是编译器写进 class 文件的，源码里一个字都没有** —— v2.20.0 补上组件访问器之后，一对未改动的源码与 jar 仍差三个成员，而且只差这三条。按名字丢掉是最省事的做法，也是最错的做法：作者完全可以自己写 `toString`（本套件里的 `Pr` 就写了），按名字丢会把作者的实现一起丢掉。

判据只能来自字节码：编译器写的那三个方法，方法体都是一次 `invokedynamic`，它绑定的引导方法是 `java.lang.runtime.ObjectMethods.bootstrap`；作者手写的方法体里没有这条指令。这一版让 class 文件读器把这条链路记下来 —— 引导方法表 → 方法句柄 → 被点名的方法，再从每个方法的 `Code` 回到它用到的 `invokedynamic` —— 于是「编译器写的」第一次是一个可判的事实，而不是名字猜测。

顺手掉出一处同族旧伤：`compiledType()` 用 `structure.superName === 'java/lang/Record'` 认 record，而这个字段在读器里是点号形（`java.lang.Record`），比较永远不成立 —— **jar 里的每个 record 都被报成普通 class**。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| `classfile.ts` | `readConstantPool()` 记下 `Methodref` / `InterfaceMethodref` / `NameAndType` / `MethodHandle` / `InvokeDynamic` 五类条目（此前一律按长度跳过），并返回 `bootstrapIndex(index)` 与 `handleTarget(index)` 两个解析器 |
| `classfile.ts` | 新增 `collectInvokeDynamic(code)` 与 `instructionLength(code, offset)`：解码 `Code` 字节码，收集每条 `invokedynamic` 用到的常量池下标；`tableswitch` / `lookupswitch` 按四字节对齐跳过跳转表，`wide` 分 4 / 6 字节；**遇到没有建模的 opcode 就停止扫描而不是猜长度** |
| `classfile.ts` | `readAttributes()` 新增 `Code`（取 `code_length` 与其后的字节）与类级 `BootstrapMethods`（每条引导方法的 `MethodHandle` 下标 + 静态参数） |
| `classfile.ts` | 新增 `compilerGeneratedMethods()`：引导方法表里指向 `java/lang/runtime/ObjectMethods.bootstrap` 的条目成集合，某方法的 `invokedynamic` 落在集合里就记名；`ClassStructure` 新增 `compilerGenerated: string[]` |
| `apisurface.ts` | `compiledType()` 跳过 `structure.compilerGenerated` 里的方法（与 enum 的 `values` / `valueOf` 同一处） |
| `apisurface.ts` | record 判定 `'java/lang/Record'` → `'java.lang.Record'` |
| `test/features-v2220.mjs` | 新增 14 项 |

### 行为变化

| 读数（真 javac 25 编译的 record） | 之前 | 现在 |
| --- | --- | --- |
| `record R(int a, String b) { }` 的 jar 侧成员 | `a()` `b()` + `equals` `hashCode` `toString` | `a()` `b()` |
| 同一个 `R` 的 jar 侧种类 | `class` | `record` |
| `record Pr(int a) { @Override public String toString() { return "Pr!"; } }` | `a()` + `equals` `hashCode` + 作者写的 `toString` | `a()` + 作者写的 `toString` |
| 源码侧与 jar 侧的 `R` | 差三个成员 | 完全一致 |

`Pr` 那一行是这一版的分水岭：它的 `toString` 是作者写的，**必须留下**；丢掉的三条只有 `equals` 与 `hashCode`。

### 没有新增

工具、模式、参数、错误码、finding 码一个都没动。`ClassStructure` 多一个字段（`compilerGenerated`）；`readConstantPool()` 与 `readMembers()` 的返回值只在 `classfile.ts` 内部消费，不是对外 API。

### 边界

- **只认 `ObjectMethods.bootstrap` 这一条引导方法**：别的引导方法（`StringConcatFactory` 之类）不会让方法被当成编译器写的 —— 名字对不上，集合就是空的。要认别的得往判据里加，不能改成「有 `invokedynamic` 就算」。
- **字节码解码只到「走对长度」这一层**：不解操作数、不建控制流，`tableswitch` / `lookupswitch` 的跳转表按对齐跳过；遇到没建模的 opcode 立即停止扫描该方法的 `Code`，宁可漏记（保守）也不误记。
- **`compilerGenerated` 是方法名列表，不是「这些方法不存在」**：`ClassStructure.methods` 里它们照旧在，跳过发生在 `compiledType()`。直接读 `parseClassFile()` 的调用方看到的是带标签的全集。
- **只影响 record 的这三条**：`values` / `valueOf` 仍由 enum 那条规则处理，`<init>` / `<clinit>` / synthetic / bridge 的过滤也没有变化。
- **语料零漂移**：`scripts/snapshot-parser.mjs` 的 421 组源码集合 / 614 个类型改前改后 digest 相同 —— 解析器只读 `.java`，不读 class 文件。证据是定向探针（真 javac 编译的 `R` 从 5 个成员降到 2 个、`Pr` 的 jar 侧从 4 降到 2、两侧完全对齐）与 `test/features-v2220.mjs` 的 14 项 —— 后者自己按字节写 class 文件，不依赖 JDK。

### 测试

`test/features-v2220.mjs` 14 项：认定（5）· 读出但不丢（3）· 开关在指引致不跑偏（3）· jar 侧不再发明（2）· 源码侧照旧（1）。

## [2.21.0] — 2026-12-01

### 体在边界处就切掉（次版本：成员读取器不再看见体）

病根一句话：**v2.20.0 用一份 27 个语句关键字组成的黑名单挡住了「体里的语句冒充成员」，那挡住的是症状** —— `readDeclarations` 把整个声明跨度（连体一起）交给成员读取器，黑名单只是在读错地方之后再猜「这一条看着像语句」。

黑名单一定会漏，因为它要猜的是「哪些词开头的不是成员」，而正确答案是「体里的东西都不是成员」。漏的第一例就在 v2.20.0 的限制里写着：`public record C(int a) { public C { validate(a); } }` 的紧凑构造器体里那句 `validate(a);`，`validate` 不是关键字，于是**发明成员又回来了** —— 一个叫 `validate`、返回类型叫 `C {` 的方法。**凭空多出的成员比漏掉的更坏：没有任何源码能匹配它。**

这一版改的是范围，不是名单：带体的声明在开那个体的 `{` 处读作结束。体到不了成员读取器，语句开头的词是什么就不重要了，`NON_MEMBER_WORDS` 于是缩回它本来的四个类型关键字。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| `apisurface.ts` | `readDeclarations()` 的非类型分支：`const headerOnly = bodyOpen >= 0 && !body.trimEnd().endsWith(';')`，带体的声明只把 `body.slice(0, bodyOpen)` 交给 `parseMember()`；以 `;` 结尾的仍交全文 |
| `apisurface.ts` | `NON_MEMBER_WORDS` 从 27 个词缩回 `new Set(['class', 'interface', 'enum', 'record'])` |
| `test/features-v2210.mjs` | 新增 20 项 |

以 `;` 结尾的保留全文，是因为 `Runnable job = new Runnable() { … };` 也是带花括号的字段 —— 切在 `{` 会把它的类型读丢。判据不是「有没有花括号」，而是「这个声明的结束符是不是 `;`」。

### 行为变化

| 形状（紧凑构造器体内） | 之前 | 现在 |
| --- | --- | --- |
| `validate(a);` | `a():int` + 发明成员 `validate(a):C {` | `a():int` |
| `new Object();` | `a():int` + 发明成员 `Object():C { new` | `a():int` |
| `try { validate(a); } catch (RuntimeException e) { } finally { }` | `a():int` + 发明成员 `validate(a):C { try {` | `a():int` |
| `if (a < 0) throw new IllegalArgumentException("neg");` | `a():int`（被黑名单挡住） | `a():int` |
| `for` / `while` / `switch` / `synchronized` 块 | `a():int`（被黑名单挡住） | `a():int` |

上表最后两行是这一版的意义所在：它们以前对，是名单恰好命中；现在对，是因为语句根本到不了那里。

带体声明本身一条没变（`Everything` 那个 100 行大文件改前改后读数逐字相同）：构造器仍是空返回类型的成员、`throws` 不妨碍、varargs 与数组返回 `grow(int[]):int[]`、`abstract` 与接口 `default` 仍读、匿名类字段与 lambda 字段与数组初始化仍是字段、静态块与实例块仍不产出成员、方法体里的局部类仍不读。

### 没有新增

工具、模式、参数、错误码、finding 码一个都没动。改的是 `apisurface.ts` 里的三行范围判断与一个集合；`scan.ts`、`tokens.ts`、`classfile.ts`、`javaDeclarationSpans()` 本身无改动。

### 边界

- **声明跨度没换，只是多了一条边界**：`javaDeclarationSpans()` 仍按括号外的 `;` 与关掉自己那个体的 `}` 定界。这一版加的是「带体的声明在开那个体的 `{` 处读作结束」，span 本身照样覆盖整个体，任何还要看体的调用方（如 `bodyBrace()`）行为不变。
- **以 `;` 结尾的声明保留全文**：字段的初始化器可能带花括号，切掉会丢类型。
- **`NON_MEMBER_WORDS` 回到四个类型关键字**：它现在挡的是「整条声明根本不是成员」（比如被误当成声明跨度的类型头），不再是「这条看着像语句」。若哪天又出现发明成员，先怀疑范围，别往这份名单里加词。
- **方法体里的局部类型仍不读**：`public Object make() { class Local { … } }` 里的 `class Local` 被切在方法体的 `{`，`Local` 不出现。这不是这一版的范围 —— 要读它得先读方法体。
- **语料零漂移**：`scripts/snapshot-parser.mjs` 的 421 组源码集合 / 614 个类型改前改后 digest 相同 —— 语料里没有紧凑构造器，也没有体里的调用语句。证据是定向探针（12 个形状逐字不变；8 个紧凑构造器体里 3 处发明成员消失）与 `test/features-v2210.mjs` 的 20 项，不是回归基线。

## [2.20.0] — 2026-12-01

### 组件就是访问器（次版本：record 的组件第一次进入 `members`）

病根一句话：**`record R(int a, String b)` 声明的是两个 private final 字段和两个 public 访问器，而源码读器只走体** —— 体里没有方法，于是这个 record 被报成「零成员」。读 class 文件的那一侧读的是文件里的方法表，`a()` 与 `b()` 一直在，`equals` / `hashCode` / `toString` 也在。于是一对**一个字都没改**的源码与 jar，报告里是「两个方法被移除、三个方法被新增」。

这不是少报一个成员：`compareWith` 拿 jar 当旧侧时，每一个 record 都会凭空产生破坏性变更。而另一个类能叫到的只有访问器 —— private final 字段在两侧都不出现，所以补的必须是访问器，不是字段。

顺手掉出两个同族的旧伤，都不是这一版引入的：

- **紧凑构造器里的语句冒充成员。** `public record Compact(int a) { public Compact { if (a < 0) throw …; } }` 的紧凑构造器没有参数表，声明跨度跑过它到第一个 `;`，于是体里的 `if (…)` 被读成一个叫 `if`、返回类型叫 `Compact {` 的方法。**凭空多出的成员比漏掉的更坏：没有任何源码能匹配它。**
- **注解类型的元素全部丢失。** 「接口成员不写修饰符也算 public」这条规则只认 `kind === 'interface'`，而注解类型的元素同样是隐式 `public abstract`，于是 `int value();` 在源码侧被丢掉、在 jar 侧报成 `public abstract int value()` —— 整个注解类型读出来是零成员。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| `apisurface.ts` | 新增 `recordAccessorMembers(afterName, line)`：从头部读组件表（类型参数表按配对跳过），逐条按顶层逗号切（带 `{ angles: true }`），去掉注解、`...` 读成 `[]`，每个组件产出一个无参访问器 |
| `apisurface.ts` | 新增 `dedupeMembers(type)`：按「种类 + 名字 + 参数表」去重，作者写出来的那个访问器与隐含的那个是同一个成员 |
| `apisurface.ts` | Java 类型分支：`kind === 'record'` 时先压入组件访问器，读完体后再去重一次 |
| `apisurface.ts` | 新增 `NON_MEMBER_WORDS`：`if` / `for` / `return` / `throw` / `new` / `class` … 开头的声明直接丢弃（原先只挡了 `record` / `class` / `interface` / `enum` 四个字面量） |
| `apisurface.ts` | 缺省可见性按 public 处理的范围从 `interface` 扩到 `annotation` |
| `test/features-v2200.mjs` | 新增 19 项 |
| `test/features-v2150.mjs` | 「a record keeps its kind and reads its members」的期望跟着改：`method:sum()` → `method:x() method:y() method:sum()`（该测试原本钉住的就是错答案） |

### 行为变化

| 形状 | 之前 | 现在 |
| --- | --- | --- |
| `public record R(int a, String b)` | `members: []` | `a():int`、`b():String` |
| `public record P<T>(T first, T second)` | `[]` | `first():T`、`second():T` |
| `public record V(String... xs)` | `[]` | `xs():String[]` |
| `public record Box(List<String> items, Map<String, Integer> spans)` | `[]` | `items():List<String>`、`spans():Map<String,Integer>` |
| `public record Anno(@Deprecated int x)` | `[]` | `x():int`（注解不进类型） |
| `public record Override(int a) { public int a() { … } }` | `a():int` | `a():int`（一条，不是两条） |
| `public record Compact(int a) { public Compact { … } public int twice() … }` | `if():Compact {`、`twice():int` | `a():int`、`twice():int` |
| `public record Printed(int a) { public String toString() … }` | `toString():String` | `a():int`、`toString():String` |
| `public @interface Ann { int value(); }` | `[]` | `value():int` |
| `public class Holder<T> { public T value; }` | `field:value:T` | 不变 |
| `public enum Kind { RED, GREEN }` | 两个常量字段 | 不变 |

### 两侧对拍（真 javac，非推断）

用 JDK 25 编了四个类型再读 jar：`R`（普通 record）、`Box`（泛型组件）、`Pr`（自己写了 `toString`）、`Ann`（注解类型）。

| 类型 | 源码侧 | jar 侧 | 只在 jar 侧 |
| --- | --- | --- | --- |
| `R` | 2 | 5 | `equals(Object)`、`hashCode()`、`toString()` |
| `Box` | 2 | 5 | 同上三条 |
| `Pr` | 2 | 4 | `equals(Object)`、`hashCode()`（`toString` 两侧都有） |
| `Ann` | 2 | 2 | 无 —— 这一版起完全对齐 |

组件访问器在四个类型上两侧逐字相同，泛型实参照样保留（`List<String>` / `Map<String,Integer>`）。

### 没有新增

工具、模式、参数、错误码、finding 码一个都没动。`recordAccessorMembers()`、`dedupeMembers()`、`NON_MEMBER_WORDS` 全是 `apisurface.ts` 内部的东西；`scan.ts`、`tokens.ts`、`classfile.ts` 无改动。

### 边界

- **组件读成访问器，不读成字段**：private final 字段在两侧都不出现，记成字段只会制造新的不对称。
- **构造器不进表面**：`compiledMember()` 跳过 `<init>`，两侧早已一致；紧凑构造器同理。这一版没有把规范构造器补成成员。
- **编译器写的 `equals` / `hashCode` / `toString` 没有补**：源码侧没声明过它们，class 文件里有；而读 class 文件的这一侧不保留方法体，分不出「编译器写的」与「作者写的」。所以普通 record 跨两侧比较仍会多出那几条 —— 已知差额，不是漏修（自己写了 `toString` 的 `Pr` 只剩两条，说明写入的那份两侧对得上）。
- **去重按「种类 + 名字 + 参数表」**：`record Override(int a) { public int a() }` 只出一条；若作者改名或改参数，两条都会留下 —— 那是真的两个成员。
- **语句关键字开头的声明一律丢弃**：`NON_MEMBER_WORDS` 是一个黑名单，不是语法分析。它与「紧凑构造器没有参数表」这个已知的度量方式绑在一起；哪天声明跨度改成按括号配对定界，这份名单就该缩回只挡类型关键字。
- **语料零漂移**：`scripts/snapshot-parser.mjs` 的 421 组源码集合 / 614 个类型，改前改后 digest 相同 —— 语料里没有 record、也没有从源码读的注解类型。这一版的证据是真 javac 编出来的 jar 与源码侧对拍，不是回归基线。

## [2.19.0] — 2026-12-01

### 子句边界来自 token 流（次版本：`apisurface.ts` 的父类型切分不再靠搜索关键字）

病根一句话：**v2.18.0 修「丢接口」的办法是一条正则，把整段头部里的 `extends` / `implements` 都换成逗号** —— 那是一次文本替换，不是一次边界判断。而一个 Java 头部里还有两组括号**根本不是子句**：

- **类型参数表**：`class Repo<T extends Comparable<T>> implements Store<T>` 里的 `extends` 是上界的写法，换掉它只是恰好没坏事（残片会被 `simpleType()` 丢掉）。
- **record 组件表**：`public record R(int a, String b)` 一个父类型都没有，却报出 `supertypes: ["int a, String b"]` —— 因为括号里的东西不是类型，但它照样是一段非空文本。**一个 record 凭空多出一个父类型**，`compareWith` 会把它当成真实存在的关系。

Kotlin 读器是同一个病的另一面，两处都是既有的：

- 它按**最后一个** `)` 切头。`class K<T : Comparable<T>> : Base<T>(), Other` 结尾是父类型的构造调用，于是切在 `Base<T>()` 的右括号上，`tail` 只剩 `, Other` —— **`Base<T>` 整个消失**。
- 父类型列表用**裸 `split(',')`**。`class G : Map<String, Int>(), Other` 于是被切成 `Map<String` 与 `Int>()` 两片，两片都读不成类型 —— **两个父类型一起消失**。
- `class D : Base by helper, Other()` 与 `class P private constructor(val x: Int) : Base(x)` 直接读出空数组。

丢父类型不是少写一行注释：一个类从 `Base` 上摘下来，报告里什么都不说。

现在边界由 `tokenizeSource()` 给出：`supertypeClauseText()` 走一遍 token，头部两组括号按配对整组跳过，`extends` / `implements` 只在**角度深度零**且 token 是 `word` 时才换成逗号。Kotlin 侧 `kotlinSupertypeTail()` 按配对依次跳过类型参数与主构造器，父类型列表改用 `splitAtTopLevel(tail, ',', { angles: true })`，每个条目再由 `supertypeEntry()` 去掉尾部构造调用与 `by` 委托。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| `apisurface.ts` | 新增 `supertypeClauseText(afterName)`：token 流上跳过 `<…>` / `(…)` 两组头部括号，只在角度深度零把两个关键字换成逗号。**修掉「record 组件表被当成父类型」** |
| `apisurface.ts` | 新增 `kotlinSupertypeTail(afterName)`：按配对依次跳过 `<…>` 与 `(…)`（先吃掉 `private constructor` 这类修饰），返回 `:` 之后的列表。删掉 `lastIndexOf(')')` |
| `apisurface.ts` | 新增 `supertypeEntry(entry)`：去掉条目尾部的构造调用 `(…)` 与 `by …` 委托；父类型列表的切分带上 `{ angles: true }` |
| `apisurface.ts` | 父类型子句不再用 `.replace(/\b(?:extends\|implements)\b/g, ',')`，改用上面那个函数；`isCodeToken` 进 import |
| `test/features-v2190.mjs` | 新增 23 项 |

### 行为变化

| 形状 | 之前 | 现在 |
| --- | --- | --- |
| Java `public record R(int a, String b) {}` | `["int a, String b"]` | `[]` |
| Java `public record P<T>(T a, T b) implements Comparable<P<T>>` | `["Comparable<P<?>>"]` | 不变 |
| Java `class Repo<T extends Comparable<T>> implements Store<T>` | `["Store<?>"]` | 不变 |
| Java `class A extends Base<List<String>> implements Tagged` | `["Base<List<String>>","Tagged"]` | 不变 |
| Kotlin `class K<T : Comparable<T>> : Base<T>(), Other` | `["Other"]` | `["Base<?>","Other"]` |
| Kotlin `class G : Map<String, Int>(), Other` | `["Other"]` | `["Map<String,Int>","Other"]` |
| Kotlin `class D : Base by helper, Other()` | `[]` | `["Base","Other"]` |
| Kotlin `class E : Base by helper(), Other` | `[]` | `["Base","Other"]` |
| Kotlin `interface I<T> : Base<T>, Other` | `["Other"]` | `["Base<?>","Other"]` |
| Kotlin `class P private constructor(val x: Int) : Base(x)` | `[]` | `["Base"]` |

### 没有新增

工具、模式、参数、错误码、finding 码一个都没动。`supertypeClauseText()`、`kotlinSupertypeTail()`、`supertypeEntry()` 全是 `apisurface.ts` 的私有函数；`scan.ts`、`tokens.ts` 无改动。

### 边界

- **关键字只在角度深度零才算**：`extends` / `implements` 必须是 `word` token 且不在任何 `<…>` 里才当分隔符。如果哪天需要读类型参数的**上界**，`supertypeClauseText()` 的产物里没有它——那个 `extends` 被整组跳过了。
- **record 组件整组丢掉**：`supertypes` 因此不再有假父类型，但组件的访问器（`a()` / `b()`）也没被建模进 `members`，这一版没补。
- **Kotlin 只认前两组括号**：类型参数与主构造器；构造器前的 `private` / `public` / `protected` / `internal` 与 `constructor` 会被吃掉，写在类名前的注解由 `stripLeadingAnnotations()` 处理。`where` 子句没建模，落在最后一段里由 `simpleType()` 过滤掉而不是被识别。
- **`by` 之后的委托表达式不进 API**：`Base by helper` 的父类型是 `Base`，`helper` 不出现（委托目标本来也不是类型面的一部分）。
- **语料零漂移**：`scripts/snapshot-parser.mjs` 的 421 组源码集合 / 614 个类型，改前改后 digest 相同，因为语料里既没有 record 组件表，也没有 Kotlin 构造调用形式的父类型。这次修复的证据是定向探针（11 个形状，5 处读数改变、6 处不变），不是回归基线。

### 测试

`test/features-v2190.mjs` 新增 23 项：头部两组括号不是子句 5（record 无子句、record 带一个接口、只有上界、上界与子句并存、泛型实参里的上界）、两个关键字就是关键字 5（extends+implements、只 extends、只 implements、interface 的父列表、enum 的两个接口）、Kotlin 头是「类型参数然后构造器」7（构造调用、泛型列表、两种委托、私有构造器、interface、无子句）、声明其余部分不动 6（唯一性、修饰符、成员、两个父类型、enum 的父类型、常量仍为字段）。全量 1616 → **1639**。

## [2.18.0] — 2026-12-01

### 最后一份手写切分（次版本：`apisurface.ts` 收进 `scan.ts`，顺手掉出两个真缺陷）

病根一句话：**`apisurface.ts` 还留着自己那份 `splitTopLevel()`** —— 它是全库最后一份「按深度切逗号」的手写循环，十六个调用点全靠它（`extends`/`implements` 后缀、类型参数表、函数参数、构造实参、enum 常量表、typealias 参数与实参）。与 v2.16.0 / v2.17.0 收掉的六份不同，这一份**不掩码**（字面量与注释里的逗号一样会切），而且**自己数尖括号**（`<` 加一、`>` 夹零减一），和 `scan.ts` 的规则各写一遍。

把十六个调用点改道到 `scan.ts` 的过程中掉出两个缺陷，两个都是**改前改后都存在**的既有缺陷，不是这次重构带来的：

- **`implements` 后面的接口被吞掉**：`splitTopLevel(suffix)` 把 `extends Base<String, Integer> implements Runnable, Comparable<Wide>` 整段按逗号切，于是第一片是 `extends Base<…> implements Runnable`，`simpleType()` 只认开头那个类型，`Runnable` 消失。**丢一个接口等于漏报一次破坏性变更** —— 一个类把 `implements Runnable` 去掉，报告里什么都不说。
- **带上下界的类型参数让整个成员消失**：`fun <K : Comparable<K>, V> pairOf(…)` 在读器里返回空数组。`withoutGenerics` 用 `/^<[^>]*>/` 截类型参数表，而 `K : Comparable<K>` 自带一个 `>`，正则截在 `Comparable<K` 后的那个 `>`，残渣 `, V> pairOf` 被当成接收者，签名解析失败 —— 成员被丢掉。同样，丢掉成员就是漏报。

尖括号因此不再由调用方各数一遍，而是 `splitAtTopLevel(text, ',', { angles: true })` 上**一个显式开关**：`<` 是类型参数的开头还是小于号，只有调用方知道；而 `>` 在开关里**夹零**，因为同一段文本里 `->` 与 `>=` 到处都是。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| `scan.ts` | 新增 `SplitOptions extends MaskOptions { angles?: boolean }`；私有核心 `splitAtDepthZero()` 多一个 `angles` 参数（开时 `<` 加一、`>` 夹零减一），`splitAtTopLevel()` 与 `splitAtTopLevelMatch()` 都透传。默认关闭，`splitAtTopLevelMatch()` 的行为对许可一侧完全不变 |
| `apisurface.ts` | 私有 `splitTopLevel()` 删除（44 行变 11 行薄委托），十六个调用点不动；委托带 `{ angles: true }`，并保住旧的尾规则 —— `f(a,)`、`enum E { A, B, }` 不产出空片 |
| `apisurface.ts` | 父类型子句在切之前把 `extends` / `implements` 换成逗号，**修掉丢接口** |
| `apisurface.ts` | 类型参数表改按 `matchingAngle()` 截断，不再用 `/^<[^>]*>/`，**修掉成员消失** |
| `tokens.ts` | 文件头「nothing imports it yet」是过时注释（v2.13.0 起 `apisurface.ts` 已在读注解 token），改为写明唯一调用方与仍未改行的部分。**只改注释，无代码变化** |
| `test/fixtures/parser/baseline.json` | 因「成员消失」修好后答案变好而重写：421 组源码集合里**只有 1 组变了**（`demo.ExtKt method:maxOf(> T)` → `maxOf(T)`，那个 `>` 本来就是正则截断留下的残渣） |

### 行为变化

| 形状 | 之前 | 现在 |
| --- | --- | --- |
| Java `class Wide extends Base<String,Integer> implements Runnable, Comparable<Wide>` | `["Base<String,Integer>","Comparable<Wide>"]`（`Runnable` 消失） | `["Base<String,Integer>","Runnable","Comparable<Wide>"]` |
| Kotlin `fun <K : Comparable<K>, V> pairOf(first: K, second: V)` | 成员不存在 | `public fun pairOf(K, V)` |
| Kotlin `fun <T : Comparable<T>> maxOf(a: T, b: T)` | `public fun static maxOf(> T)`（残渣成了参数） | `public fun maxOf(T, T)` |
| `splitAtTopLevel()` 默认参数 | 只数 `()[]{}` | 不变（`angles` 默认关） |
| `splitAtTopLevelMatch()` | 只数 `()[]{}` | 不变（许可表达式四条前后对拍一致） |

### 没有新增

工具、模式、参数、错误码、finding 码一个都没动。`scan.ts` 与 `tokens.ts` 仍是内部模块。

### 边界

- **`angles` 默认关闭**：`<` 与小于号同形，猜错一次就把一串类型切碎，所以只有已经知道是类型表的文本才开。`apisurface.ts` 的十六个调用点全部是这种文本。
- **开关里 `>` 夹零、`<` 直接加一**：`(a) -> b, c` 与 `x >= 1, y` 因此仍在逗号处切开；代价是失衡文本不会被判成「整段不可读」，这一点与 `)` 的规则相反，因为类型表里箭头与比较号太常见。
- **`extends` / `implements` 在切之前换成逗号**：`implements` 若出现在泛型实参里（不合法但源码里见过）会被误切；这是用「丢接口」换来的取舍。
- **类型参数表按括号截断**：`matchingAngle()` 找不到闭合时当作没有类型参数，成员仍按无泛型的形状读 —— 比整段解析失败、成员消失要好。
- **`>>` 仍不是词法记号**：`Map<String, List<Foo>>` 靠两个 `>` 各自减一；间距被掩码抹平后 `> >` 与 `>>` 不可区分。

### 测试

`test/features-v2180.mjs` 新增 27 项：`angles` 关闭时三种形状 3、开启后四种 4、箭头与比较号三种 3、掩码在先三种 3、十六个调用点五个端到端 5、父类型四种（多接口、单接口、无子句、只有 `extends`）4、自引用上界 2、许可一侧不变 2。回归基线 `scripts/snapshot-parser.mjs` 的 421 组源码集合 / 614 个类型，改后只有 1 组、2 行差异（即上面那条 `maxOf`），已按其结果重写。全量 1589 → **1616**。
## [2.17.0] — 2026-12-01

### 括号原语的第二批（次版本：v2.16.0 漏掉的四处收进来）

病根一句话：**v2.16.0 说「四份手写扫描合成一份」，可 `src/bridge/` 里还留着两份一模一样的** —— `extract-logic.ts` 与 `semanticdiff.ts` 各有一个私有 `sliceBody()`，与刚被修掉的 `branchtests.sliceBody()` 逐字相同，都在**原文**上数花括号。所以「字面量里一个 `}` 就截断方法体」这个缺陷在 v2.16.0 里只是换了个入口继续活着，而且后果更重：

- `semantic-diff` 把一个字的字面量改动报成「整个方法体被删除」（`s.equals("}")` 让 body 只剩 `if (s.equals(`）；新加一行 `// }` 注释会让方法直接消失（body 变空串）。
- `extract-logic` 在字面量处截断 body，于是**看不见下面的平台类型**，把一个碰 `net.minecraft.core.BlockPos` 的方法判成「纯方法」复制进模板 —— 那正是这个模块第一句承诺（只搬不依赖平台的东西）反着做。

顺带把剩下两处「自己数一遍」也收了：`license.ts` 的 `stripOuterParens()` 与 `splitTopLevel()`、`checker.ts` 的花括号平衡（后者要的是**失衡位置**而不是差值，所以 `scan.ts` 新增了一个同时给两者的 `braceBalance()`）。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| `scan.ts` | 新增 `blockBody()` / `blockBodyMasked()`（在掩码上配对、拿答案切原文，成批配对时只掩一次）、`braceBalance()`（一遍同时给「第一个多出来的 `}` 的偏移」与净差值，`-1` 表示没有多出来的）、`splitAtTopLevelMatch()`（分隔符可以是正则，sticky 拷贝使 `g`/`y` 不污染调用方）；`braceDelta()` 改为 `braceBalance().delta` |
| `scan.ts` | 私有核心 `splitAtDepthZero()` 抽出，`splitAtTopLevel()` 与 `splitAtTopLevelMatch()` 共用；分隔符只在**深度恰好为 0** 时切（见「边界」） |
| `extract-logic.ts` | 私有 `sliceBody()` 删除，`pureMethods()` 改 `maskSource()` 一次 + `blockBodyMasked()` —— 修掉「平台类型看不见」的真缺陷 |
| `semanticdiff.ts` | 私有 `sliceBody()` 删除，`fileShape()` 同样改 `blockBodyMasked()` —— 修掉「注释让方法消失」的真缺陷 |
| `branchtests.ts` | 自己的 `sliceBody()` 已在 v2.16.0 换掉，这一版把它顺手改成「掩一次、配多处」（行为不变，少 n-1 次掩码） |
| `license.ts` | `stripOuterParens()` 改 `matchingIndex()`（只在首括号确实配到末字符时才剥）；`splitTopLevel()` 删除，改 `splitAtTopLevelMatch()`。两处**都是纯去重，行为不变** —— 旧实现本来就只在 `depth === 0` 处切、本来就要求首括号配到末字符 |
| `checker.ts` | 花括号平衡改 `braceBalance()`：删掉自己那 11 行循环（**纯去重，行为不变** —— 旧实现也记了第一个多出来的 `}` 的偏移，这一点在改之前先对拍确认过） |

### 行为变化

| 形状 | 之前 | 现在 |
| --- | --- | --- |
| `semantic-diff`，方法体里 `s.equals("}")` 改成 `s.equals("x")` | 「整个体被删」 | `identical`（只有字面量变了，结构相同） |
| `semantic-diff`，方法体里新加 `// }` | 该方法消失 | 与加注释前 `identical` |
| `extract-logic`，方法体里有字面量 `}`、下面用 `net.minecraft.*` | 判成纯方法、会被复制进模板 | 不算纯方法 |
| `license`，声明写 `(MIT OR Apache-2.0)` | 已正确 | 不变（四条表达式前后对拍完全一致） |
| `license`，声明写 `MIT) OR GPL-2.0`（括号不配） | 整条不切，落回解析整条 | 不变（`splitAtDepthZero()` 照抄旧的 `depth === 0`，深度转负后不再切） |
| `checker`，文件里多一个 `}` | 偏移停在那个 `}` 上 | 不变（`braceBalance()` 复现了旧循环挑「第一个」的规则） |

### 没有新增

工具、模式、参数、错误码、finding 码一个都没动。`scan.ts` 仍是内部模块，不进逐工具文档。

### 边界

- **`splitAtDepthZero()` 只在深度恰好为 0 时切**：这段是从 `license.ts` 旧实现逐字搬来的（旧实现也是 `depth === 0`，不是 `<=`），所以一段文本里多出一个 `)` 之后整段都不再切、`MIT) OR GPL-2.0` 仍然整条落回解析 —— 许可这一侧**没有收紧任何既有行为**，改之前的四条表达式前后对拍逐字相同。
- **`splitAtTopLevel()` 对失衡文本变严了**：它自己的旧循环是 `depth <= 0` 才切，合并后跟着 `license.ts` 的规则走 `=== 0`，所以文本里多出一个 `)` 之后不再切分。受影响的是 `mixin-analysis.parseAt()` 这类只切格式良好输入的调用方；收紧方向是「宁可整条不切也不给半截」，并由 `features-v2170` 第 3 节钉住。
- **`splitAtTopLevelMatch()` 不认纯空白匹配**：`/\s*,\s*/` 这类正则能匹配空串，空串不算分隔符，否则每个字符都会被切开。
- **`blockBody()` 每次调用都重新掩码**：一次要配多个括号时用 `blockBodyMasked()`。
- **`braceBalance()` 的偏移是「第一个」多出来的 `}`**：一段里连出两个 `}` 只报第一个，第二个靠 `delta` 与 `unmatchedClose` 的关系看不出来 —— 实际报错场景里修掉第一个就能看见下一个。
- **仍未数尖括号**：`<` 与小于号同形，泛型要由调用方自己处理（见 v2.16.0 的边界）。

### 测试

`test/features-v2170.mjs` 新增 43 项：`blockBody`/`blockBodyMasked` 7（普通体、嵌套体、字面量 `}`、注释 `}`、未闭合、与未掩码版一致、一次掩码配多处）、`braceBalance` 7（平衡、多开、偏移、两者同时、字面量不计、注释不计、`braceDelta` 仍在）、两种分隔符形态 9（字面量逗号、括号内不切、正则分隔符、括号内不切、字面量内不切、正则的 stray `)` 停止、字符串分隔符的 stray `)` 也停止、`g` 不被污染、同 pattern 跑两遍同答案）、branch-tests 2、semantic-diff 5（结构相同、体未截断、注释不缩短、注释改动判 `identical`、两侧都读到一个方法）、extract-logic 2、license 5（剥括号、双许可仍 permissive、双括号、stray `)` 仍 strong、平台类型子句仍 none）、checker 端到端 6（stray `}` 报一次且行号是 7、消息点名缺开口、未闭合块报一次且数出 1）。全量 1546 → **1589**。

## [2.16.0] — 2026-12-01

### 一个括号原语（次版本：四份手写扫描合成一份）

病根一句话：**四个模块各写了一遍「数括号」，而且各自对「括号」的定义不一样** —— `branchtests.ts` 直接在原文上数，字符串或注释里一个 `}` 就把方法体截断，该方法的每个分支都被切掉、于是整个方法从报告里消失；`rename.ts` 一个文件里带了两份同样的「跳注释、跳引号」；`mixin-analysis.ts` 自己走一遍括号来切逗号；`javasource.ts` 按行数。

这一版把这条规则收进 `src/toolkit/scan.ts`：**先掩码，再数**。`maskSource` 的长度与行数都与原文相同，所以掩码里的下标就是原文里的下标，调用方在掩码上配对、拿答案切原文。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 新文件 | `src/toolkit/scan.ts`：`matchingIndex()`（`()[]{}` 通用，`-1` 表示没配到）、`matchingIndexMasked()`、`braceDelta()`、`splitAtTopLevel()` |
| `branchtests.ts` | `sliceBody()` 改走 `matchingIndex()` —— 修掉「体里有字面量 `}` 就丢方法」这个真缺陷 |
| `rename.ts` | `findClosingParen()` 改为委托 `matchingIndex()`；`annotationKeys()` 改在掩码上走（少一份词法），`=` 与键名照旧从原文取 |
| `mixin-analysis.ts` | 私有 `splitTopLevel()` 删除，`parseAt()` 改用 `splitAtTopLevel()` |
| `javasource.ts` | 私有 `countBraces()` 删除，`parseJava()` 改用 `braceDelta()`；`stripStringsAndComments()` 保留（`features-v2110` 用它当旧实现的对拍基准） |

### 行为变化

| 形状 | 之前 | 现在 |
| --- | --- | --- |
| 方法体里有 `s.equals("}")` | 该方法从 branch-tests 报告里消失 | 两个分支都在 |
| 方法体里有 `// }` 注释 | 同上 | 分支数正确 |
| 注解参数里的字符串含 `)` | 已是正确（`rename.ts` 本来就跳引号） | 不变，加了回归断言 |
| `parseAt()` 切 `@At(...)` 的参数 | 私有实现，行为相同 | 行为相同，实现合一 |

### 没有新增

工具、模式、参数、错误码、finding 码一个都没动。`scan.ts` 是内部模块，不进逐工具文档。

### 边界

- `splitAtTopLevel()` 只数 `()`、`[]`、`{}`，**不数尖括号** —— `<` 和小于号同形，要泛型的调用方自己负责。
- `matchingIndex()` 每次调用都会重新掩码一次整段文本；只配一两个括号时够用，成批配对要用 `matchingIndexMasked()`。
- 这三个函数不判断「声明到哪结束」，也不产出 token —— 前者归 `apisurface.ts`，后者归 `tokens.ts`。
- `stripStringsAndComments()` 仍是逐行的、仍读不了跨行字面量；它现在只作为测试的对拍基准存在。

### 测试

`test/features-v2160.mjs` 新增 26 项：原语 13（配对、未闭合、非括号、掩码下的字面量与注释、逗号切分）、branch-tests 3（无异常 / 字面量 `}` / 注释 `}`）、Java 大纲 3（`braceBalance` 两道、旧剥串函数仍在）、rename 4（三处注解字面量、`)` 在字符串里、注解外的字面量不动、`=` 在字符串里不当键）、`parseAt` 3。全量 1520 → **1546**。

## [2.15.0] — 2026-12-01

### 按声明读 Java（次版本：两侧读器同一形状）

病根一句话：**Kotlin 侧的循环换成声明级之后，Java 侧还在按行猜** —— `joinSignature` 靠数括号把签名拼回来、开在下一行的体看不见、字段的初始化器里一有括号就被读成一个方法（`private final List<String> NAMES = List.of(…)` 读成方法 `of`）。两侧读器问的问题不同，同一个形状就要修两遍。

这一版把 v2.14.0 的形状搬到 Java：先答「这个声明到哪结束」，再给拿到的整段分类。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 分界 | 新增 `javaDeclarationSpans()`：声明结束在**括号外**的 `;`，或结束在关掉它自己那个体的 `}`；`}` 之后紧跟的 `;` 一并收进这一段（`Runnable r = new Runnable() { … };` 的 `;` 属于这条字段） |
| 递归 | `readDeclarations(from, to, owner)` 与 Kotlin 侧同名同形：类型头建 `ApiType` 并递归进体，其余交给 `parseMember` |
| enum | 常量区结束在体内第一个 `;`（新增 `topLevelSemicolon()`），常量可以带参数与体（`RED(1) { … }`），体之后才是成员 |
| 头部压平 | 类型头压成一行再跑 `TYPE_DECL`，`extends` / `implements` 写在下一行也读得到 |
| 字段与方法 | `parseMember()` 不再把 `(` 一律当参数表：`=` 出现在 `(` 之前就是初始化器；方法名不成立时退回字段（`Logger LOG = LoggerFactory.get();` 是字段，不是方法 `get`） |
| 删掉的死代码 | `joinSignature`、`parenBalance`、`countBraces`、Java 侧的 `splitJavaStatements` 与按行读成员的整段循环（`depth` / `pending` / `stack` / `readInlineBody`） |

### 行为变化

| 形状 | 之前 | 现在 |
| --- | --- | --- |
| `public class A\n{\n  public int w;\n}`（体的 `{` 在下一行） | 成员一个都读不到 | `A[field:w]` |
| 签名写跨三行 | 靠 `joinSignature` 补，界不稳 | 一条成员 |
| `public int x = List.of(1);` | 读成方法 `of` 或直接丢 | 字段 `x` |
| `public Runnable r = new Runnable() { … };` | 读成方法 `Runnable` | 字段 `r` |
| `enum E { RED(1) { … }, GREEN(2); }` | `RED` 丢 | 两个常量都在 |
| 一行里两个方法 | 只读第一个 | 两个都在 |

没有新增工具、模式、参数、错误码或 finding 码。回归基线（`test/fixtures/parser/`）**一行都没变**：421 组源码集合、614 个类型，成员逐条相同 —— 这一版改的是读法，不是答案，除非上面那几行原本读错。

### 边界

- 仍然不是 parser：只递归类型体；方法体里的匿名类不被当成成员读，函数体里的本地类不读。
- enum 常量区按「体内第一个 `;`」切，常量本身带 `;` 的写法（不合法）会切错。
- 注解只取第一个 string 参数（两侧同一条规则）。
- 基线是「上一版的输出」，不是「正确答案」；这一版基线无差异，所以没有可接受的差异清单。

### 测试

新增 `test/features-v2150.mjs` 19 项：按语法定界 6（Allman 体、跨行签名、一行两方法、跨行 `extends`、嵌套类、类中 enum）／字段是字段 3（初始化器带括号、匿名类字段、名字像调用的字段）／enum 常量 3（带体、`;` 之后是成员、只有常量）／不许动 7（私有成员、静态初始化块、接口默认可见性、record、独行注解、字符串里的 `;`、`package` 不算类型）。
全量 46 个套件 **1501 → 1520 项检查**，全绿。

## [2.14.0] — 2026-12-01

### 按声明读 Kotlin（次版本：行扫描换成声明级递归）

病根一句话：**Kotlin 侧的循环问的是「这一行的深度对不对」，而不是「这个声明到哪结束」** —— 于是每个对不上的形状都要一条特例：v1.10.0 的跨行签名、v1.11.0 的接收者切分、v1.15.0 的括号脱壳、v1.14→1.15 的别名尾巴、v1.18.0 的 `withoutAccessor`、v1.19.0 的单行体不弹栈、v2.5.0 的类型参数表，七条全是同一个病。这一版把顺序反过来：先答「声明到哪结束」，再给拿到的整段分类。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 分界 | 新增 `declarationSpans()`：`} ` 回到顶层且后面不是 `else`/`catch`/`finally`/`while`/`.` 之类就结束；顶层 `;` 结束；顶层换行结束，除非行尾是 `, = : ( + - * / \| & . < [` 或以 `->` 结尾，或下一行以 `.` `,` `)` `]` `?:` `&&` `\|\|` 开头 |
| 续行判定读原文 | 掩码后的行若以字面量收尾会留下 `=`，看着像没写完——所以续行判定用未掩码的原文；`import` / `package` 一律单行，不以字符判断 |
| 递归 | `readDeclarations(from, to, owner)` 对每个 span 分类：类型头 → 建 `ApiType` 并递归进它的体；`companion object` 同样；其余交给 `parseKotlinMember` |
| 嵌套类型 | 递归的直接结果：`class Outer { class Inner }` 里 `Inner` 现在是一个类型（`demo.Outer.Inner`），不再是外层的一个成员 |
| 头部压平 | 类型头在跑 `KT_TYPE_DECL` 之前把换行压成空格——`(.*)$` 里的 `.` 不匹配 `\n`，否则多行类会一个都读不出来；主构造器参数从压平后的头部取，不从体里取（`value class Id(val raw: Int)` 曾因此被记成外层的 `getRaw()`） |
| 属性正则 | `KT_PROPERTY_START` 的尾巴从 `(.+)$` 改为 `([\s\S]+)$`，`when` / lambda / `by lazy` 初始化器跨行时属性不再丢失 |
| 删掉的死代码 | `spanExpression`、`readMember`、`flushBodyless`、行循环状态（`depth` / `awaitingBody` / `pendingAnnotations` / `stack`）、`splitStatements`、`bracketBalance` |

### 行为变化

| 形状 | 之前 | 现在 |
| --- | --- | --- |
| `class Outer { class Inner { … } }` | `Inner` 不是类型 | `demo.Outer.Inner`，成员在它自己身上 |
| `val label = when (…) { … }` | 属性消失 | `getLabel()` |
| `val h: () -> Unit = { … }` | 属性消失 | `getH()` |
| `val x by lazy { … }` | 属性消失 | `getX()` |
| `fun take(a: Int, b: String)` 写跨四行 | 签名读错 | `take(Int, String)` |
| 类头跨行带 `val a` / `val b` | 少一个属性 | 两个都在 |
| `import kotlin.math.*` 紧接类声明 | 类被并进 import，整型丢失 | 正常读 |

没有新增工具、模式、参数、错误码或 finding 码。回归基线（`test/fixtures/parser/`）的 421 组源码集合从 596 个类型变成 614 个，**每个既有类型的成员一个都没变** —— 增长的 18 个全是嵌套类型。

### 边界

- 仍然不是 parser：只有类型体与 companion 体被递归进去，函数体里的类型不读。
- 注解只取第一个 string 参数。
- 一个声明既能续行又能结束时，按文本形状判：行尾是运算符就续，否则不续。
- 基线是「上一版的输出」，不是「正确答案」；这一版把 18 行差异逐条核对过才接受。

### 测试

新增 `test/features-v2140.mjs` 19 项：嵌套类型 6（类中类、三层、object 里、companion 里、类中 enum、空嵌套类）／按语法定界 6（`when`、lambda、`by lazy`、跨行签名、跨行类头、通配 import）／不变 7（单行体、独行体、顶层函数的门面、扩展属性、单行体后的成员、字符串里的 `{`、独行注解）。
全量 45 个套件 **1482 → 1501 项检查**，全绿。

## [2.13.0] — 2026-12-01

### 两条语法边界（次版本：注解与单行体，Kotlin 与 Java 双端）

病根一句话：**注解的边界是「第一个 `)`」，类型的边界是「行尾」** —— `KT_ANNOTATION` 用正则找收尾括号，遇到 `@JvmName("a)b")` 就在字符串里那个 `)` 上收尾，名字被截断后落回原名；主循环只在「当前深度等于体深度」时读一行，`class One { fun a(): Int = 1 }` 因此没有一行满足条件，类型读成空壳。

探针 22 条（19 条原有 + 3 条 Java），改前 8 条符合期望。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 注解 | 删掉 `KT_ANNOTATION` 正则；改为 `tokenizeSource` 后按 token 走：`@` 之后的 dotted 名、`:` 之后的 use-site target、参数表靠 `(`/`)` 计数闭合，表内第一个 `string` token 的值即参数 |
| 单行体 | `bodyBrace()` 找参数表外的第一个 `{`，`matchingBrace()` 找配对；Kotlin 按顶层 `;` 切（`splitStatements`），Java 另加「返回深度 0 的 `}` 且后面还有内容」也切（`splitJavaStatements`，Java 方法不带 `;`） |
| Java 深度修正 | 一个类型的 `bodyDepth` 原来是**花括号之后**的深度，于是同一行开合的类型永不弹栈，后面的类型被塞进它（`public class A { }` + `public class B` 读出 `demo.A.B`）；改为 `depth + 1 - delta` |
| 共用 | `readEnumConstants()` 从 `extractKotlin` 提到模块级，Kotlin 与 Java 共用一个 enum 常量读法 |

### 行为变化

| 场景 | 改前 | 改后 |
| --- | --- | --- |
| `@get:JvmName("a)b") val x` | 名字落回 `getName`（假报） | `a)b` |
| `class One { fun a(): Int = 1 }` | 成员为空（假报） | 读到 `a` |
| 单行 `enum class` / 单行 `object` / 单行 `interface` | 成员为空 | 常量与成员都读到 |
| Java `public class A { public int s() { return 1; } }` | `demo.A[]`，且 `B` 被判成 `demo.A.B` | `demo.A[s]`，`B` 独立 |

`scripts/snapshot-parser.mjs` 对拍的差异恰好是上表：4 组源码集合、6 行（`getName` → `a)b`，三个类型各补回成员）。

### 兼容性

工具名、模式名、参数名、错误码、finding 码一律未动，没有新增参数。`apisurface.ts` 的 `stripLeadingAnnotations` 仍导出同名函数，调用点不变。

### 边界

- **仍不是 parser**：单行体里嵌套的类型不读成它的成员；注解只取第一个 `string` 参数（`@Suppress("a", "b")` 仍只记一个值，虽然现在没人用它）。
- **跨行但无花括号的声明**仍按行拼（`joinSignature` 没动）。
- **一个 Java 行里多个方法**靠「返回深度 0 的 `}`」切；写成 `int a() { } int b() { }` 在同一行是合法的，但多行花括号体仍走原来的行扫描。
- **单行体的判定是「声明行上同时出现 `{` 与 `}`」**：写在行尾以外、跨两行的短体仍不读。

## [2.12.0] — 2026-12-01

### token 流（次版本：为换掉行扫描打地基，不改行为）

病根一句话：**结构判断全都发生在「行」上** —— `parseKotlinMember` 切签名、`extractKotlin` 认行首的 `fun`、`joinSignature` 猜声明是否续行。语法问题拿文本形状去问，就必然在两处失手：注解字符串里有 `)`、类型体写在一行里。v2.11.0 只修了词法；这一版把词法换成**带种类与坐标的 token 流**，作为下一轮替换行扫描的地基。

**这一版不改任何读法的输出。** 没有任何调用点引用 `tokens.ts`，`scripts/snapshot-parser.mjs` 的 421 组源码集合逐成员对拍后与 v2.11.0 完全一致。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 新文件 | `src/toolkit/tokens.ts`：`tokenizeSource()` 一次扫完，产出 `{ kind, text, line, column }`；`maskFromTokens()` / `maskViaTokens()` 用 token 重建掩码；`isCodeToken()` |
| 种类 | `space` / `comment` / `string` / `char` / `word` / `number` / `punct` —— 只说「这是什么」，不说「这意味什么」 |
| 不变量一 | **无损**：token 依次拼接即原文，逐字符一致；`line` 从 1 起、`column` 从 0 起，坐标指向原始文件 |
| 不变量二 | **与掩码同一套分类**：把 `comment` / `string` / `char` 三类抹成空格，重建结果与 `maskSource` 逐字符相同（两种块注释规则都测） |
| 回归基线 | `test/fixtures/parser/corpus.jsonl` + `baseline.json`：把 API 套件真实喂给 `extractApi` 的 421 组输入抓下来，连同当时的完整输出（596 类型 / 600 成员）一起入库；`scripts/snapshot-parser.mjs` 重读并逐成员对拍，`--write` 接受新基线 |

### 为什么先做基线

608 项 API 断言只会说「这个成员叫 `getCount` 且返回 `Int`」，说不出「除此之外什么都没变」。解析器重写顺手丢掉 40 个没人断言过的成员，所有套件照样全绿 —— 这份基线是唯一能看见那 40 个成员的地方，也是下一轮判定「行为没变」的唯一证据。

### 行为变化

无。工具名、模式名、参数名、错误码、finding 码一律未动；`stripStringsAndComments` 仍导出。

### 边界

- **token 流还没接上任何调用点**：解析仍走行扫描，`@JvmName("a)b")` 与单行体两条语法边界仍不认（测试里作为边界钉着）。
- **没有语法层**：`{` 就是一个 `punct` token，「它开了一个类型体」是下一层的判断；这一层保持无知，才便宜到能单测。
- **token 不带嵌套与语句边界**；`{ }` 不配对也不会报错，配对仍是下游自己数。
- **语料基线只覆盖套件用过的输入**：596 个类型之外的真实项目没进基线，第一次跑在别处时仍要靠 `--report` 人工看差异。

## [2.11.0] — 2026-12-01

### 词法只做一次（次版本：整文件掩码 + 跨行字面量）

病根一句话：**词法分析是按行做的，而 Kotlin 的 raw string 与 Java 的 text block 都跨行** —— 每处理一行都让调用方用 `endsWith('/*')` 猜一次块注释状态。只要字面量不跨行，这个猜测成立；一旦跨行，字面量里的每一行都被当成代码读，里面的括号照数。

探针实测 13 条，改前 8 条符合期望：

| # | 构造 | 改前 |
| --- | --- | --- |
| R1 | `val open = """` 里单独一个 `{` | 后面的 `after()` 直接消失（raw string 把类体拽开了，永不闭合） |
| R2 | 同一个字面量里单独一个 `}` | 不只是丢成员，是**搬家**：`after()` 出现在文件门面类 `ProbeKt` 上 |
| G9 | Java text block 里单独一个 `{` | 同一个病，Java 侧一样 |

三条根同一个：词法按行做、块注释状态靠猜。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 新文件 | `src/toolkit/mask.ts`：`maskSource()` / `maskSourceLines()`，一次扫完整文件，认行注释、块注释（Kotlin 可嵌套、Java 不可）、字符串（含转义）、`"""` 原始串与 text block、字符字面量 |
| 不变量 | 掩码**逐字符等长、行数不变**，所以下游的 `indexOf`、`slice`、`fromColumn` 与行号全部不必改 |
| 调用点 | `extractKotlin` / `extractJava` / `collectPackageAliases` / `packageOf` / `joinSignature` / `spanExpression` / `parseJava` 一律改读掩码数组；`state.inBlockComment = line.endsWith('/*') …` 这行猜测整个删掉 |
| 旧函数 | `stripStringsAndComments` 仍导出（外部可能直接调它），文档改成「只处理一行，新代码请用 `maskSourceLines`」 |

### 行为变化

| 构造 | 改前 | 改后 |
| --- | --- | --- |
| raw string 里的孤立 `{` | 后面的声明消失 | 正常读出 |
| raw string 里的孤立 `}` | 成员跑到文件门面类上 | 正常读出 |
| Java text block 里的孤立 `{` | 成员消失 | 正常读出 |
| Kotlin 嵌套块注释 `/* a /* b */ c */` | 内层 `*/` 之后当代码（碰巧没崩） | 整段当注释 |
| 普通代码 | — | 掩码与逐行实现**逐字相同**（测试钉住） |

无新增工具、模式、参数、错误码或 finding 码。

### 边界（这一版只到词法）

- **注解字符串里的 `)` 仍会丢注解**：`@get:JvmName("a)b")` 的名字读不回来，回落成属性名。这是正则当语法，不是词法。
- **单行类体仍读成没有成员**：`class One { fun a(): Int = 1 }`。这是「行 = 声明」，也不是词法。
- **不懂 Kotlin 插值**：`"${...}"` 与字面量一起被抹掉 —— 插值里不可能有声明，所以不影响这一层的用途。
- **未闭合的字符串只抹到行尾**，不吞掉后面的文件；孤立的 `'` 不当字符字面量。

### 测试

`test/features-v2110.mjs` 15 项：跨行字面量 4（raw string 的 `{` / `}` / 成对括号守卫 / Java text block）、注释语义 4（Kotlin 嵌套 / Java 不嵌套 / 字符串里的 `//` 与 `/*` / 插值）、掩码不变量 5（行数与等长 / 普通代码与旧实现逐字相同 / 未闭合字符串 / 孤立引号 / 旧函数仍导出）、语法边界 2（注解字符串、单行体 —— 钉住「仍不支持」，免得下一轮以为已支持）。

全量从 1425 项增至 **1440 项**。

## [2.10.0] — 2026-12-01

### `LicenseRef` 是一个名字，不是一种分类（次版本：名字归位 + 子串规则收手）

病根一句话：**`LicenseRef-*` 被当成普通字符串走进了 `DECLARED` 的前缀规则**，于是两件事同时错位 —— `LicenseRef-proprietary` 在报告里被改写成 `All Rights Reserved`（作者写的名字消失了，报告和 `fabric.mod.json` 对不上），而 `LicenseRef-gpl-3.0`、`LicenseRef-apache-2.0`、`LicenseRef-proprietary-source-available` 被子串读成 GPL-3.0 / Apache-2.0 / All Rights Reserved（这是 v2.7.0 杀掉的「按表序取第一个命中」换了个路口重演）。同一个事实（作者声明了一个 SPDX 列表里没有的名字）会因为 idstring 怎么拼，在 `no`（硬报错）与 `unknown`（我不知道）之间跳。

频次先说清楚：**本机 77 个 jar、9 个带 licence 字段，`LicenseRef` 出现 0 次**。所以这一轮不是靠频次决定的，是靠规范与误报代价决定的 —— 语料里量不到，就把猜测限制到最小。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 形状 | 新增 `LICENSE_REF = /^(?:DocumentRef-[A-Za-z0-9.-]+:)?LicenseRef-([A-Za-z0-9.-]+)$/i`：只认规范允许的 idstring（字母、数字、`.`、`-`），所以 `LicenseRef-` 与 `LicenseRef-My Terms` **不是** LicenseRef |
| 约定 | 新增 `LICENSE_REF_CONVENTIONS` 四个确切 idstring —— `proprietary`、`proprietary-license`、`arr`、`all-rights-reserved` —— 读成 `arr`/proprietary，理由写明「closed by its idstring alone」；**确切匹配，不是前缀**，`LicenseRef-proprietary-ish` 仍是 unknown |
| 解析 | `parseLeaf()` 在跑任何 `DECLARED` 规则**之前**先认形状：命中就返回 `custom`（或约定的 `arr`）、label 用作者写的原文、`note` 记录为什么 |
| 身份 | `LicenseComponent` 新增 `licenseRef?`（作者写的那串，可回查）；`ParsedArm` 新增 `note?`；新增 `declaredArm()` 统一构造单臂组件 |
| 表达式 | `expressionComponent()` 的 evidence 改用 `governing.label`（原来用 `LABELS[family]`，会把 `LicenseRef-Custom` 说成 `Custom`）；臂里带 note 时把名字提到 `licenseRef`；`boundComponent()` 同样带上 |
| 判定 | `compatibility()` 的两条既有理由带上名字：closed → 「— `LicenseRef-proprietary` is closed by its name, not by a licence text this audit read」；unknown → 「declares … , a name no SPDX list defines, so its terms have to be read from the payload」 |
| 报告 | `LICENSE_UNKNOWN` 与 `LICENSE_ARR_EMBEDDED` 的 message 点名 `licenseRef`；`report.data.license.main` / `.embedded` 带 `licenseRef` |

### 行为变化

- **名字不再被改写**：`LicenseRef-proprietary` 的 label 就是 `LicenseRef-proprietary`（以前是 `All Rights Reserved`），`MIT AND LicenseRef-proprietary` 就是 `MIT AND LicenseRef-proprietary`。
- **子串规则不再在 idstring 上开火**：`LicenseRef-gpl-3.0`、`LicenseRef-gpl`、`LicenseRef-lgpl`、`LicenseRef-apache-2.0`、`LicenseRef-mit`、`LicenseRef-noncommercial`、`LicenseRef-proprietary-source-available`、`LicenseRef-classpath-exception` 从具体族变成 `custom` / `unknown`（其中 `-proprietary-source-available` 原本是 `arr`，这是**少报**，为的是不再用子串猜条款）。
- **四个约定 idstring 仍是闭源硬报**：`LicenseRef-proprietary` 及其三个同义写法保持 `arr` / `no` / `LICENSE_ARR_EMBEDDED`，理由承认这是按名字读的。
- **表达式里不再整条作废**：`MIT AND LicenseRef-foo OR Apache-2.0` 以前整条 `unknown`（一臂认不出），现在按臂参与求值（`custom` 是最宽松一档，`Apache-2.0` 决定），label 完整保留。
- `GPL-2.0 WITH LicenseRef-exception` 不变：例外认不出 → 档位不动、`review`。

### 没有新增工具、模式、参数、finding 码

7 个工具 / 105 个模式不变；没有新 finding 码 —— `LicenseRef` 仍走 `LICENSE_UNKNOWN` / `LICENSE_ARR_EMBEDDED`，只是文案带上了名字。

### 兼容性与边界

- 只有四个 idstring 有约定。其余一律 `custom` / `unknown`，因为一个名字不构成分类：`LicenseRef-gpl-3.0` 不是 GPL 的证据，是某人起的名字。
- 不读 `LicenseRef` 指向的条款 —— 条款不在 jar 里。`LICENSE_ARR_EMBEDDED` 的建议会写「ask the author for the text」。
- `DocumentRef-<idstring>:LicenseRef-<idstring>` 只认形状，不解析文档作用域：同一个 idstring 在两个文档里不是同一个许可，这一点没有建模。
- 非法 idstring（`LicenseRef-`、带空格）落回旧路径：`custom`、label `Custom`、没有 `licenseRef`。

### 测试

`test/features-v2100.mjs` 新增 31 项（形状与原名保留 4 / 子串不再分类 8 / 四个约定与「确切匹配」3 / 非法 idstring 2 / 表达式里四种位置 4 / 过真 jar 3 / 周边守卫 4 / 其他）。全量 1394 → **1425 项**。

## [2.9.0] — 2026-12-01

### 例外分两类：链接与工具产出（次版本：一句假话 + 一次真修）

病根一句话：**理由句写死成「覆盖链接」** —— `GCC-exception-3.1`、`Autoconf-exception-3.0`、`Bison-exception` 三条根本不认识，于是落到「`X` is not an exception this audit applies to GPL-3.0」这句**假话**上：它们正是为 GPL 写的。探针实测这三条的 verdict 在 GPL-3.0 / GPL-2.0 / MIT / Apache-2.0 / 闭源五种主包下**全是 `review`，加规则不会翻转任何一条判定** —— 所以本轮买到的不是更少的 `review`，而是**正确的理由**、正确的档位（strong → weak）、和归一的 label。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 例外表 | `ExceptionRule` 加 `kind: 'linking' \| 'output'`；新增三条 `output` 规则：`GCC-exception-3.1`（含 `GCC Runtime Library Exception` 散文写法）、`Autoconf-exception-3.0`、`Bison-exception-2.2`（`Bison-exception` 无版本也认），均挂 gpl-2.0 / gpl-3.0、降到 weak；原三条 classpath / openjdk-assembly / llvm 标为 `linking` |
| 求值 | `evaluateExpression()` 把 `rule.kind` 传成 `exceptionKind`；`EvaluatedExpression` 与 `LicenseComponent` 都加 `exceptionKind?` |
| 身份 | `boundComponent()` 的 label 与 exception 都改用 `rule.label`，作者怎么拼都归一到同一名字（`gpl-3.0 with gcc-exception-3.1` → `GPL-3.0 WITH GCC-exception-3.1`） |
| 判定 | `compatibility()` 的弱档理由按 kind 分句：`output` 说「覆盖工具生成或随附的东西，不是写给它的代码，所以 GPL 的强制力不经那条产出到达 bundle」；`linking` 仍说「覆盖链接」 |
| 报告 | `report.data.license` 的 main 与 embedded 都带 `exceptionKind` |
| 文档 | `license.ts` 文件头加 `Since 2.9.0` 段 |

判定为什么必须分两类：这三个例外放松的是**工具的产出**（GCC 运行时库与编译产物、Autoconf 生成的 `configure`、Bison 生成的 parser），不是「把库链进 bundle」。用同一句「covers linking」回答两个不同问题，会在报告里给用户一个查不到对应条款的理由。

### 行为变化

- `GPL-3.0 WITH GCC-exception-3.1`、`GPL-2.0 WITH Autoconf-exception-3.0`、`GPL-2.0 WITH Bison-exception`：档位 strong → weak，`exceptionRelaxed` 由 false → true，理由从「不是本审计认识的例外」变成「覆盖工具产出」，verdict 仍是 `review`（弱档本来就 review）。
- label 归一：`Bison-exception` → `Bison-exception-2.2`；散文 `GCC Runtime Library Exception` → `GCC-exception-3.1`；小写拼法也一样。
- `MIT WITH GCC-exception-3.1` 仍拒绝（例外不挂 MIT），`MIT AND GPL-3.0 WITH GCC-exception-3.1` 仍只 `review`（例外不能挂合取）。
- classpath 的措辞与 `gpl-ce` 族名一字未动。

### 顺手修掉的：一个被当成 flaky 的真缺陷

`npm test` 连续两轮红在 `test/features-v110.mjs` 的 batch recovery 上，报 `ENOENT: rename '…batchrecover02.json.<pid>.<ts>.tmp' -> '…batchrecover02.json'`。复现脚本用 200 个并发 `writeJsonAtomic()` 打同一个文件：**132/200 失败**。两层根因，都不是「偶发」：

1. 临时文件名是 `${file}.${pid}.${Date.now().toString(36)}.tmp` —— 同一个进程里同一毫秒的两个写入者拿到**同一个临时路径**，先到者把它 rename 走了，后到者于是 ENOENT。
2. 补上自增序号后仍有 **43/200 EPERM**，并留下 43 个 `.tmp` 残骸：Windows 不允许把 rename 落到另一个写入者正在替换的同一目标上。

修法（`src/util/fsx.ts`）：按目标文件串行（`writeQueues` + `inOrder()`，一个文件同时只有一个写入者）、临时名加进程内自增序号、rename 对 EPERM/ENOENT 做五次退避重试（杀软或短暂读者持句柄时会自己清掉）、失败时尽力删掉临时文件。验证：200 并发 × 5 轮 **0 失败、0 残骸、结果仍是合法 JSON**；batch recovery 套件连跑 8 次全绿。`test/maintenance.mjs` 新增一节「one writer per state file」两条断言把这个行为钉住。

### 没有新增工具、模式、参数、finding 码

7 个工具 / 105 个模式不变；没有新 finding 码 —— 三条新例外只影响已有 `LICENSE_CONFLICT` 的理由与档位。

### 兼容性与边界

- 例外表只多三条，仍不解析例外全文，只认名称的常见拼法。
- 输出例外只降档到 weak，不会让 `GPL-2.0-only` 与 `GPL-3.0` 变成兼容 —— 版本轴照旧先跑。
- `exceptionKind` 只对认得出来的例外有值；正文里识别出的族仍没有例外信息。
- fsx 的串行只在本进程内成立；两个 CLI 进程同时写同一个状态文件仍可能撞上重试预算，只是概率从「每次都能撞上」降到「重试五次之后才放弃」。

### 测试

`test/features-v290.mjs` 新增 18 项（三个输出例外各降 weak 且理由含 `generates` 与 `not the code written against it`、且**不含** `covers linking` / 拼法归一 / 链接与产出两类句子分开 / 身份与版本轴仍在 / 过真 jar / v2.8.0 三条守卫）。`test/maintenance.mjs` 24 → 26 项。全量 1374 → **1394 项**。

## [2.8.0] — 2026-12-01

### 许可证例外：`WITH` 进入语法（次版本：九条假报收口）

病根一句话：**`WITH` 不是语法的一部分** —— `GPL-2.0 WITH Classpath-exception-2.0` 整条被 `DECLARED` 的 `\bgpl` 规则吃到，读成 `gpl-2.0` / strong，于是每一个「用了例外就是为了能链接进任何地方」的 Java 库都被报成 `LICENSE_CONFLICT`。探针 15 条里 9 条是这一类假报；另外 6 条本来碰巧对：v2.6.0 的散文写法（`GPL-2.0 with Classpath Exception`、`GPLv2+CE`）走的是专用分支，`Apache-2.0 WITH LLVM-exception` 则因为 Apache 本来就是 none。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 语法 | `LicenceExpression` 加第三支 `with`；新增 `OPERATOR_WITH` / `SPLIT_WITH`；`parseExpression()` 改为**最松的算符先切**（`OR` → `AND` → `WITH` → leaf），这就是 `WITH` 最紧的优先级 |
| 例外表 | 新增 `EXCEPTIONS` 三条：classpath（挂 gpl-2.0 / gpl-3.0 / lgpl-2.1 / lgpl-3.0 / gpl-ce，降到 weak，**族仍记 `gpl-ce`**）、openjdk-assembly（挂 gpl-2.0，降到 weak）、llvm（挂 apache-2.0 / bsd / mit / unlicense，档位 none 不变） |
| 求值 | `evaluateExpression()` 的 `with` 分支：例外不认识或挂错许可证 → 档位不动、`exceptionRelaxed: false`；认得 → `tier: rule.tier`、`exceptionRelaxed: true`。`and`/`or` 把 governing 侧的 `exception` / `relaxed` 传上去 |
| 身份 | 新增 `boundComponent()`：`license` 保持原族（classpath 落 `gpl-ce`，其余保持自身），`label` 写成 `GPL-2.0 WITH Classpath-exception-2.0` 并保留版本后缀，`governing` / `suffix` 不动 |
| 判定 | `compatibility()` 在 proprietary 之后、`versionVerdict()` 之前插入例外分支：挂在多臂声明上 → `review`（例外只能挂单个许可证）；`exceptionRelaxed` 且档位 `none` → `ok`；弱档 → `review` 并说明「覆盖链接但 payload 自身条款仍生效」；`exceptionRelaxed === false` → `review`，「不知道它放宽了什么」 |
| 报告 | `LicenseComponent` 加 `exception` / `exceptionRelaxed`；`report.data.license` 的 main 与 embedded 都带 `exception` |
| 文档 | `license.ts` 文件头加 `Since 2.8.0` 段：例外不替换许可证只动档位、三个例外、认不出就 review、`WITH` 最紧所以最松的算符先切 |

顺带给 gpl / lgpl 的 `DECLARED` 正则加了 `v?`：`GPLv2`（无点）原来靠 `+CE` 的快捷分支命中，拆出 `WITH` 之后就认不出了。

### 行为变化（九条假报收口）

- `GPL-2.0 WITH Classpath-exception-2.0`、`GPL-2.0-only WITH Classpath-exception-2.0`、`GPL-3.0 WITH Classpath-exception-2.0`、`GPL-2.0 WITH OpenJDK-assembly-exception-1.0`、`MIT AND GPL-2.0 WITH Classpath-exception-2.0`、`(GPL-2.0 OR MIT) WITH Classpath-exception-2.0`、小写 `with` 写法：从 strong / `no` 变成可以带例外的答案（前四条降到 weak / `review`，合取与整组挂例外是 `review`）。
- `GPL-2.0 WITH Foo-exception`：从 strong / `no` 变成 `review`，理由点名「不是本审计认识的例外」，档位保持 strong。
- `MIT AND All Rights Reserved` 这类不受影响：v2.7.0 的表达式求值照旧生效。

### 没有新增工具、模式、参数、finding 码

7 个工具 / 105 个模式不变，`license-audit` 的参数集不变；没有新 finding 码 —— 例外只改变已有 `LICENSE_CONFLICT` 是否触发与理由文案。

### 兼容性与边界

- 只建模三个例外（classpath / openjdk-assembly / llvm）。其余一律「档位不动 + review」，不猜它放宽了什么。
- 例外只能挂单个许可证。`(A OR B) WITH E` 按 SPDX 语法非法，报 `review` 而不是替用户拆开。
- 从许可证**正文**识别出来的族没有例外信息：文件里写着 Classpath Exception 会落到 `gpl-ce`，但 `exception` 字段为空。
- 不解析例外全文，只认例外名称的三种常见拼法（`Classpath-exception-2.0`、`Classpath Exception`、`GPLv2+CE` 的简写路径）。

## [2.7.0] — 2026-12-01

### 许可证表达式与版本轴：`AND` / `OR` 求值，`-only` / `-or-later`（次版本：两处假报收口 + 一处漏报收口）

病根一句话：**声明的 license 字段被当成「一个标识」按规则表顺序取第一个命中，而许可的版本后缀在分类前就被丢掉了** —— 于是 `MIT AND All Rights Reserved` 读成 `MIT`，报告会说「permissive payload inside a MIT bundle」，正好说反；`MIT AND SomeCustomLicense` 里认不出的那臂被整条丢掉，结论变成可以发布；`GPL-2.0` / `-only` / `-or-later` / `+` 四种写法塌成同一个 `gpl-2.0`，而它们能不能与 GPL-3.0 组合恰恰是这一层唯一要回答的问题。

判定契约按 SPDX 写的，**不是本机实测**：`AND` 各臂取最严、`OR` 取最宽松、优先级 `WITH` > `AND` > `OR`、`-only` 只此版本而 `-or-later` 与裸 `+` 可升版。外部规范这次抓不到（`spdx.github.io` 需要 key、`gnu.org` 返回空、`web_fetch` 404），本机也没有 SPDX 解析器，所以契约写在探针 §0 并标注「非实测」。可验证的那一半来自产物：本机 69 个真 jar 的签名里两种投影写法并存（`Function1<X,R>` 71 次与 `Function1<-X,R>` 77 次），归一与投影放宽互不冲突。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 表达式 | 新增 `parseExpression()`：先按 `OR` 切、再按 `AND` 切（这就是 `AND` 更紧的优先级），`stripOuterParens()` 与 `splitTopLevel()` 按括号深度走，`WITH` 暂不建模 |
| 求值 | 新增 `evaluateExpression()`：`AND` 取 `RESTRICTION` 大的臂、`OR` 取小的，平手保持左臂；`renderExpression()` 只在「析取嵌在合取里」时补括号，所以 `A AND (B OR C)` 保留括号、`A OR B AND C` 不加多余括号 |
| 后缀 | 新增 `VERSIONED` 表（只有 `gpl-2.0` / `gpl-3.0` / `lgpl-2.1` / `lgpl-3.0`）与 `parseLeaf()`：`-only` → `only`、`-or-later` 与裸 `+` → `or-later`，**没有版本的许可（`MIT+`）直接丢掉后缀**，label 保留后缀 |
| 判定 | 新增 `versionVerdict()`，插在 proprietary 之后、强传染之前：版本相同 → `ok`；`-or-later` 且更旧 → `ok`；`-only` 且不同版本 → `no`；`-or-later` 且更新 → `no`；裸写 → `review`；根不同（GPL vs LGPL）→ 落回档位表 |
| 报告 | `LicenseComponent` 加 `combination` / `suffix` / `governing`；`LICENSE_DUAL` 按运算符分两句（合取写「requires every one of its terms」，句式与建议都用 `and` 连接）；强传染合取的 `LICENSE_CONFLICT` 建议里说明「合取一次全部生效」；`report.data.license` 的 main 与 embedded 都带 `combination` 与 `suffix` |
| 文档 | `license.ts` 文件头加 `Since 2.7.0` 段：表达式求值、`AND` 更紧、认不出的臂让整条成为 `custom`、版本后缀属于身份 |

### 行为变化（两处假报收口，一处漏报收口）

- **假报收口（合取）**：`MIT AND All Rights Reserved` 从 `ok` 变成 `proprietary` / `no`；`MIT AND GPL-3.0` 从「按规则表序取到 GPL」变成明确的 `strong` / `no`，并在建议里说明合取全部生效；`MIT AND SomeCustomLicense` 从 `ok` 变成 `unknown`。
- **假报收口（后缀）**：`GPL-2.0-only` 对 GPL-3.0 主包从 `review` 变成 `no`，措辞说「固定在这个版本」；`GPL-3.0-only` 对同版本主包从 `review` 变成 `ok`。
- **漏报收口（可升版）**：`GPL-2.0-or-later` 与 `GPL-2.0+` 对 GPL-3.0 主包从 `review` 变成 `ok`，措辞说「可以按主包已在用的更新版本取得」。
- **仍报 `review`**：裸 `GPL-2.0` 对 GPL-3.0 —— 裸标识没说能不能升版，不替用户猜。

### 没有新增工具、模式、参数、finding 码

7 个工具 / 105 个模式不变，`license-audit` 的参数集不变；`LICENSE_DUAL` 的严重度仍是 `info`，只是文案按运算符分岔。

### 兼容性与边界

- 单许可的 `arms` 仍是 `undefined`，`MIT/Apache-2.0` 与 `and/or` 仍走斜杠简写，只认整词运算符（`and/or` 不会被当成表达式）。
- `WITH`（`GPL-2.0 WITH Classpath-exception-2.0`）不建模，所以 SPDX 的完整优先级只实现到 `AND` > `OR`。
- 版本轴只覆盖 GPL / LGPL 两族；`MIT`、`Apache-2.0` 这类没有版本后缀的许可即使写了 `-only` 也会被丢掉。
- `versionVerdict()` 需要两侧都有 `governing`：从许可**正文**识别出来的族没有后缀信息，所以「文件说 GPL-2.0、声明说 GPL-3.0」仍落到 `review`。
- 判定仍来自策略表，不是法律意见。

## [2.6.0] — 2026-12-01

### 许可证家族：双许可、Classpath Exception、CC-BY-NC（次版本：三族 + 两个新 finding 码）

病根一句话：**`license-audit` 把声明的 license 字段当成「一个标识」来读** —— 于是 `MIT OR Apache-2.0` 被当成以 `MIT` 开头的字符串去撞规则表、撞不上就落到 `custom`，而 `(MIT OR GPL-3.0)` 撞上的却是 `gpl-3.0`，一个可以任选 MIT 的依赖被判成 `LICENSE_CONFLICT`（error）。同一处还有两个洞：`GPL-2.0 with Classpath Exception` 读成 `gpl-2.0` 的强传染，而例外恰恰就是「链接不受 GPL 约束」；`CC-BY-NC-*` 不属任何已知族，落到 `unknown`，可它对「带广告 / 付费下载」的模组是硬约束。

不猜的地方才是关键：双许可只有**两侧都识别成许可**时才成立，否则 `MIT/Apache-2.0` 这种单个标识会被 `/` 拆坏。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 家族表 | `LicenseFamily` 加 `gpl-ce` / `cc-by-nc` / `dual`；`Copyleft` 加一档 `noncommercial`（none / weak / noncommercial / strong / proprietary / unknown） |
| 声明解析 | 新增 `classifyArm()`（单标识规则）、`dualArms()`（`OR` / `\|` / `/` / `and/or`，先去括号，必须认出 ≥2 臂）、`dualComponent()`（label 保留作者顺序，arms 按限制强弱排，copyleft 取最宽松臂） |
| 文本识别 | `TEXT` 表加两条带前瞻的签名正则：GPL 正文 + `Classpath Exception` → `gpl-ce`；`Attribution-NonCommercial` / `Creative Commons … NonCommercial` → `cc-by-nc` |
| 策略表 | `compatibility()` 新增 `gpl-ce` 分支（`review`，说明例外只覆盖链接、payload 自己的义务照旧）与 `noncommercial` 分支（`review`，说明它挡付费下载·广告·付费托管）；`dual` 全强传染时给专属措辞 |
| 报告 | 新增 `LICENSE_DUAL`（info，列出可选臂 + 提醒署名义务还在）与 `LICENSE_NONCOMMERCIAL`（warning）；`report.data.license` 的 main 与 embedded 都带 `arms`（单许可时 `undefined`） |
| 文档 | `license.ts` 文件头加一段：不是单一标识的声明、`OR` 取最宽松臂、例外只覆盖链接、CC-BY-NC 自带一档 |

### 行为变化（两处假报收口，一处漏报收口）

- **假报收口（双许可）**：`MIT OR Apache-2.0`、`GPL-2.0 OR MIT`、`(MIT OR GPL-3.0)` 从此读成 `dual` / `none`，对内嵌于 MIT 模组是 `ok` 而不是 error；`GPL-2.0 OR GPL-3.0` 仍是 `no`（每臂都强传染），但措辞改成「选哪一臂都还是要 GPL」。
- **假报收口（例外）**：`GPL-2.0 with Classpath Exception` 与 `GPLv2+CE` 是 `gpl-ce` / `weak` / `review`；带例外的 GPL 正文也不再读成 `gpl-2.0`。
- **漏报收口（非商业）**：`CC-BY-NC-4.0`、`CC BY-NC-SA 4.0` 从 `unknown` 变成 `cc-by-nc` / `noncommercial` / `review`，并单独出 `LICENSE_NONCOMMERCIAL` warning。
- **不变**：`MIT`、`Apache-2.0`、`GPL-3.0`、`All Rights Reserved`、空字段的判定逐字不变；纯 GPL 与闭源 payload 仍是 error。

### 新增两个 finding 码（向后兼容的新增）

`LICENSE_DUAL`（info）与 `LICENSE_NONCOMMERCIAL`（warning）。既有四个码（`LICENSE_CONFLICT` / `LICENSE_ARR_EMBEDDED` / `LICENSE_UNKNOWN` / `LICENSE_REVIEW`）的语义与严重度不变。

### 没有新增工具、模式、参数

7 个工具 / 105 个模式不变，`license-audit` 的参数集不变。

### 兼容性与边界

- 判定仍来自策略表，不是法律意见；这一轮把「三族」补进表里，没有把策略本身做细。
- 只认 `OR` 家族的分隔符与括号：`AND` 组合、`-only` / `-or-later` 的区别、完整 SPDX 表达式语法、专利与商标条款都不读。
- 许可文本靠签名正则匹配，不是全文解析：例外与 CC-NC 两条都要求正文里出现对应词组，个别许可文件如果没有这段措辞仍会落回 `unknown`。
- `-SA` / `-ND` 修饰不改变档位（都是 `noncommercial`），所以 CC-BY-ND 与 CC-BY-NC-SA 在这一层不可区分。

## [2.5.0] — 2026-12-01

### 值类的底层类型：链跟随到底、泛型按擦除读（次版本：两处少报收口 + 一处假报收口）

病根一句话：**值类只在「按值传递」时等于它的底层类型，而读取器只折一层、也不擦除类型参数** —— `value class Outer(val inner: Meter)` 被读成 `Meter`，编译器却一路内联到 `int`；`value class UserId<T>(val value: T)` 被读成 `T`，编译器写的是上界、没有上界就是 `Object`。于是「Kotlin 源码 vs 它自己编出的 jar」在这两类值类上都会报出一堆描述符变更。同一轮的端到端断言还撞出一个更常见的假报：**主构造器里的 `val` / `var` 被读成字段，而且只在类没有花括号体时读得到** —— 每个把状态放在构造器里的类，`getCount()` 都被报成移除。

坐实这件事的不是文档而是产物：`kotlin.Result<T>` 的字段描述符是 `Ljava/lang/Object;`，`fun <T> throwOnFailure(result: Result<T>)` 编成 `throwOnFailure(java.lang.Object)`；KEEP-0104 写明嵌套内联值类的映射是「→ mapped type of `IC`」（传递内联）。本机 69 个真 jar / 131 个 `@JvmInline` 类里，签名同时含 `FunctionN` 与已知值类的成员 41 个，**无一例外写包装类名** —— 也就是说「函数类型里的值类」这一问，答案本来就是「装箱、保持类名」，本轮把它钉住而已。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 底层链 | `foldValueClass()` 改成循环到不动点（`seen` 防环、上限 8 步）：先取 `<` 前的 head 查表，命中就替换整条再查下一层 |
| 泛型底层 | 新增 `kotlinTypeParameterBounds()`（`<T : Number>` → `T -> Number`）与 `erasedUnderlying()`（有界用界、无界 `Object`，只对声明里真写出的参数名生效）；`typeParameterList()` 用 `matchingAngle` 平衡扫描，替掉 `/^<([^>]*)>/` |
| 构造器属性 | 抽出 `accessorMembers()`，类内属性与主构造器属性共用同一条访问器路径；构造器属性不再读成字段，也不再看类有没有花括号体 |
| 文档 | `apisurface.ts` 文件头新增 `Since 2.5.0` 段；`apicompat.ts` 的 types notes 补底层链、擦除与构造器属性三句 |

### 行为变化（两处少报收口，一处假报收口）

- **少报（传递）**：`value class Outer(val inner: Meter)` 现在按 `int` 比；`take(Outer)` 对上 jar 里的 `take(int)` 不再报。
- **少报（擦除）**：`UserId<String>` 按 `Object` 比、`Bounded<Int>` 按 `Number` 比；`UserId<String>` 与 `UserId<Int>` 是同一个签名（实参不影响擦除），而 `UserId<String>` 与 `String` 仍是不同类型。
- **假报（构造器属性）**：`class Holder(val count: Int)` 的成员从此是 `getCount()`，类带不带 `{}` 都一样；此前不带体时读成 `field:count`、带体时**什么都不读**。
- **仍不报**：函数类型里的值类保持包装类名，所以 `(Meter) -> Unit` 里改 `Meter` 的底层类型不报（那是对的）；可空 + 引用型底层（`StrId?` 对 `String`）保持原行为 —— 引用型底层的可空到底写成 `String` 还是包装类，本轮没有产物可对照，选择不猜。
- 三条旧断言按新模型改写（`test/features-v1170.mjs` 的构造器属性、`test/features-v180.mjs` 的 bodyless data class、`test/features-v190.mjs` 的 bodyless class），其余 36 个套件逐字不动。

### 没有新增工具、模式、参数或 finding 码

7 个工具 / 105 个模式不变，无新参数、无新 finding 码。

### 兼容性与边界

- 只改读取与比较，报告结构与 finding 码不变。
- 可空 + 引用型底层不折也不报，保持 v2.3.0 的行为；基础类型底层的 `Meter?` 一定保留包装类（这条是确定的）。
- 构造器参数上的注解（`@JvmField val x`）不读；`vararg` 构造器参数不是属性，不产出成员。
- 嵌套值类在采样到的 131 个真值类里 0 例，传递链只在本地 fixture 上验过。

### 测试

新增 `test/features-v250.mjs`（34 项）：装箱表 17 行双向、底层链与擦除 12 项、源码对自己 jar 1 项、边界 2 项、契约 2 项。全量 36 个套件 1271 项 → **37 个套件 1305 项**，0 failed。

## [2.4.0] — 2026-12-01

### 函数类型归一：`(Int) -> String` 读成它编译出的那个接口（次版本：新增能力 + 两处少报收口）

病根一句话：**Kotlin 源码里的函数类型被原样存成 `(Int) -> String`，而编译器在签名里写的是 `Function1<Integer,String>`** —— 两个拼写永远对不上，于是「Kotlin 源码 vs 它自己编出的 jar」里每一个吃函数类型的成员都被报成改了描述符。同一个探针还量到两件更严重的事：带接收者的函数类型**连接收者都丢了**（`String.(Int) -> Unit` 被读成 `(Int) -> Unit`，因为读取器把 `String.` 当成包名剥掉），`suspend` 则被当成修饰符**静默吞掉** —— 也就是说改接收者、改 suspend 这两类真破坏，此前完全看不见。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 解析 | `apisurface.ts` 新增 `splitCallableType(type)`：先剥可选的 `suspend` 前缀，再找「匹配的 `)` 后面紧跟 `->`」的那个顶层 `(` 作为参数表，它左边的 `X.` 就是接收者，右边是结果 |
| 归一（比较期） | `canonicalType(type, box)` 的箭头分支改为走 `splitCallableType`：`box = true` 时产出 `FunctionN<...>` —— 接收者作为第一个类型实参，`suspend` 额外插入 `Continuation<? super R>` 并把结果槽写成 `Object` |
| 存留（读取期） | `box = false` 时仍产出可读拼写 `(A,B) -> C`，但**保留接收者与 `suspend` 前缀**（`String.(Int) -> Unit`、`suspend (Int) -> String`），否则比较时无处可看 |
| 参数解析 | `kotlinParamsOf()` 记住 `suspend` 这个词（它在 `KT_MODIFIERS` 里，原本被当修饰符丢掉），把它放回类型前缀；`vararg` 与它不叠加 |
| 文档 | `apisurface.ts` 文件头新增 `Since 2.4.0` 段；`apicompat.ts` 的 types notes 补一句函数类型的三条规则 |

### 行为变化（两处少报收口，一处仍是边界）

- **少报**：`fun plain(f: (Int) -> String)` 对上一份声明 `plain(Function1<Integer,String>)` 的 jar，从此是 0 breaking（此前报描述符变更）。`Function1<? super Integer, ? extends String>` 这种编译器可能写的投影形式同样不报。
- **少报（新能力）**：改接收者（`String.(Int) -> Unit` → `Int.(Int) -> Unit`）从此**报**；加/去 `suspend` 从此**报**。此前两者都不报。
- **仍不报**：一侧带投影、另一侧是普通类型时照旧不报 —— 这是 2.1.0 的对称性放宽，对函数类型的类型实参同样生效（`(Int) -> String` 对 `Function1<? super String, ? extends String>` 不报）；两侧都带投影时比得上界。
- 没有一条旧断言被改写：35 个既有套件逐字不动，全绿。

### 没有新增工具、模式、参数或 finding 码

7 个工具 / 105 个模式不变，无新参数、无新 finding 码。

### 兼容性与边界

- **地面真值来自真产物**：`-`/`+` 两种投影写法并存（71 次无标记 / 77 次 `-`）、suspend 的 `Function(N+1)<..., Continuation<? super R>, Object>` 形状（带接收者 176 次），都是从本机 7 个真 Kotlin jar / 4313 个类的签名里读出来的，不是推测。本机没有 `kotlinc` 可以对照源码侧。
- **元数与接口名**：`(A,B) -> C` 写成 `Function2<A,B,C>`，`FunctionN` 的 N 是参数个数 + 1（结果也在类型实参里）。Kotlin 只在 N ≤ 22 有 `FunctionN`，超出部分本仓库仍产出 `FunctionN<...>` 这个稳定拼写 —— 源码对源码仍可比，对 jar 则不比（那边是 `kotlin.jvm.functions.FunctionN` 之前的老名字）。
- **`suspend` 只认参数表开头那个词**：`List<suspend () -> Unit>` 这种把 suspend 函数类型塞进泛型实参的写法不认（`suspend` 在里面不在开头），仍按普通类型处理。
- **`Continuation` 的投影不参与比较**：源码侧写的是 `Continuation<? super R>`，jar 侧有时再套一层 `? super`，被 2.1.0 的一侧投影放宽吸收。
- **`suspend` 名字 mangling 仍未建模**：Kotlin 也会给 suspend 函数改名，与值类不同一处；本轮只归一类型，函数名仍只按 `-` 前缀兜。

### 测试

新增 `test/features-v240.mjs` 32 项（两种拼写 9 条 / 比较表 18 条双向 / 源码对自己 jar 1 条 / 新能力 3 条 / 契约 1 条），全量 **1271 checks / 0 failed**（1239 → 1271）。守卫探针 `docs/evidence/p240/probe-v240.mjs` 与 `scan2.mjs`（读真 Kotlin jar 签名）。

## [2.3.0] — 2026-12-01

### 值类在泛型位置：把「装箱」写成规则，并收掉名字 mangling 的假报（次版本：新增能力 + 一处少报）

病根一句话：**Kotlin 给每个吃值类的函数改名成 `take-<hashcode>`，而源码侧只知道它叫 `take`** —— 于是「Kotlin 源码 vs 它自己编出的 jar」里，每一个按值吃值类的函数都被报成 removed。同一个探针量到的另一件事是：值类在泛型实参位置（`Box<Meter>` vs `Box<Int>`）本来就该保持类名，而现有实现已经是这个行为，只是这条规则靠「查表查不到」偶然成立。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 比较（匹配） | `apisurface.ts` 的 `matchMember()` 分两轮：第一轮只认同名候选（原有的重载兜底），第二轮才允许名字只差编译器那个 `-<hashcode>` 后缀 —— 新增 `mangledBaseName(name)`，取第一个 `-` 之前的部分来比。同名候选永不被 mangled 候选挤掉 |
| 折叠规则 | `foldValueClass()` 显式拒绝带 `?` 的类型（`bare.endsWith('?')`），与已有的「带 `<` / `[` 不折」并列，注释写明依据是文档那句 "inline classes are boxed whenever they are used as another type" |
| 文档 | `apisurface.ts` 文件头新增 `Since 2.3.0` 段；1.17.0 段里「mangling 没有建模」改成「2.3.0 起只差后缀的名字能对上，两个同底层值类的重载仍对不上」 |

### 行为变化（一处少报）

- **少报**：`fun take(m: Meter)` 对上一份含 `take-abc1234(int)` 的 jar，从此是 0 breaking（此前报 1 条 removed + 1 条 added）。同一份改动也覆盖属性 —— 返回/接收值类的 getter 同样被改名（`getProp-abc1234()`），现在也对得上。
- 同一个名字的两个值类重载（`take(Meter)` / `take(Size)`，底层都是 `Int`）**仍然报**：hash 不可复现，两个候选看起来一样，宁可报也不猜。
- 没有一条旧断言被改写：34 个既有套件逐字不动，全绿。

### 没有新增工具、模式、参数或 finding 码

7 个工具 / 105 个模式不变，无新参数、无新 finding 码。

### 兼容性与边界

- **hash 不重算**：Kotlin 的 mangling 后缀是编译器按签名算出的稳定 hash，文档没有给算法，本机也没有 `kotlinc` 可以实测，所以只比 `-` 之前的部分。后果是同底层的两个值类重载分不开，报为 removed。
- **`-` 一定是编译器写的**：Java 与 Kotlin 的标识符都不允许 `-`，所以名字里出现 `-` 只可能是编译器改的名，按前缀匹配不会误吞一个作者手写的名字。
- **装箱位置**：泛型实参、数组元素、可空类型、函数类型里，值类都是包装类 —— `Box<Meter>` 不等于 `Box<Int>`、`Meter?` 不等于 `Meter`；按值的位置（参数、返回、接收者）才是底层类型。装箱位置内部 `Meter?` 与 `Meter` 相同，因为两边都已经是包装类。
- **可空底层照旧归一**：`value class Maybe(val value: Int?)` 的底层记成 `Int`（可空标记在读取时就丢了），与全仓库「可空标记一律丢弃」是同一条决定 —— 意味着底层从 `Int` 改成 `Int?` 不报。

### 测试

新增 `test/features-v230.mjs` 21 项（装箱表 14 条 / 源码对自己 jar 2 条 / mangling 3 条 / 重载不猜 2 条），全量 **1239 checks / 0 failed**（1218 → 1239）。守卫探针 `docs/evidence/p230/probe-v230.mjs`（含 `$`→`-` 就地改字节模拟真实 mangled 名字）：改前 `breaking = 1`（`method:take-abc1234(int)` removed），改后 `breaking = 0`。

## [2.2.0] — 2026-11-30

### 类内属性读成访问器（次版本：新增能力 + 15 处旧断言按新语义改写）

病根一句话：**Kotlin 的 `val count: Int` 在源码侧被读成一个字段 `field:count`，而编译器实际产出的是 `getCount()`** —— 于是「Kotlin 源码 vs 它自己编出的 jar」这条最常见的比较报出一堆假破坏。实测一个 8 个属性的类：源码侧 8 个字段、jar 侧 2 个字段 + 9 个方法，`breaking = 9`，**全是假的**。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 源码侧读取 | `apisurface.ts` 的成员属性分支不再直接产出 `field`，改为走与扩展属性同一条访问器路径：`accessorNames()` 定名（`isX` 保持原名）、`jvmNameOf(annotations, 'get'\|'set')` 覆盖、getter 无参数、`var` 再加一个 setter。只有 `const val` 与 `@JvmField` 保持 `field`（这两个编译器真的留了字段） |
| 顶层属性 | 落在文件门面类上：`val VERSION` → `UtilsKt.getVERSION()`（static 无参）、`var counter` → `getCounter()` + `setCounter(int)`；`const val MAX = 3` 仍是 static final 字段并记下值 |
| 比较 | `memberKey()` 不变，于是 `field:count` 与 `method:getCount()` 从此是两个 key —— 语义由「字段等价」变成「访问器等价」，值类折叠、空安全归一、`@get:JvmName` 改名都照旧，只是发生在访问器上 |

### 行为变化（15 处旧断言按新语义改写）

重新论证 5 条（旧模型写死的）：

- `test/features-v190.mjs:115`「顶层属性是 static final 字段」→ `a top-level property lands on the facade as a static accessor`：读 `getVERSION`、`kind === 'method'`、`modifiers === 'static'`。
- `test/features-v190.mjs:438`「字段改属性不报」→ `a static field rewritten as a top-level property is a real change`：`breaking === 1` 且 rows 含 `field:VERSION` —— Java 字段与 Kotlin 属性是两个链接目标。
- `test/features-v1170.mjs:296`「Java int 字段对值类属性等价」→ `a Java int field does not match a value class property`（报 `field:width`），并新增 `a Java int getter matches a value class property`（`getWidth()` 对上 `val width: Meter`，证明值类折叠仍在，只是落在访问器上）。
- `test/features-v1180.mjs:211`「普通属性仍是字段」→ `a plain property is its accessor, not a field`，并新增 `a const property is a field, because the compiler leaves one`。
- `test/features-v1190.mjs:199`「`@get:JvmName` 在字段建模的属性上不改名」→ `@get:JvmName names the accessor a consumer links against`：成员名变成 `title`。

换名 10 条（只按旧名字取成员）：`test/features-v170.mjs:175`、`test/features-v180.mjs:381`、`test/features-v190.mjs:372`、`test/features-v190.mjs:388`、`test/features-v1140.mjs:152`、`test/features-v1150.mjs:143`、`test/features-v1150.mjs:222`、`test/features-v1160.mjs:171`、`test/features-v1180.mjs:273`、`test/features-v1200.mjs:190`。

### 没有新增工具、模式、参数或 finding 码

7 个工具 / 105 个模式不变，无新参数、无新 finding 码；`api-compat` 报告里那句「Kotlin 扩展属性没有字段」的说明扩成「属性就是编译器产出的访问器，只有 `const val` 与 `@JvmField` 留字段」。

### 兼容性与边界

- **`const val` 与 `@JvmField` 例外**：这两个编译器真的留了字段，读成字段才与字节码一致；`const val` 的字面量值继续被记下并在变化时单列。
- **Java 字段与 Kotlin 属性不再等价**：`public int width` 与 `val width: Int` 是两种链接目标，互相改写会被报成破坏 —— 这是本轮**故意收紧**的判断，与「Kotlin 源码对自己编出的 jar 不许假报」是同一件事的两面。
- **`private` / `internal` 仍整条不进表面**：`internal` 在字节码里是 public + 名字被 mangled，读不到真名，宁可漏读。
- **`@JvmStatic` 桥、`companion` 的 `const` 照旧**：companion 里 `@JvmStatic` / `const val` / `@JvmField` 仍在宿主类上补一个 static 副本；`const` 那座桥已经是字段。

### 测试

新增 `test/features-v220.mjs` 17 项（成员属性 11 个 key 全等 / jar 对拍 0 breaking / 顶层属性 / 比较语义 / 契约），全量 **1218 checks / 0 failed**（1199 → 1218）。守卫探针 `docs/evidence/p220/probe-v220.mjs` 改前 `breaking = 9`、改后 `breaking = 0` 且 11 个 key 全中。顺手修掉 `test/features-v1140.mjs`、`test/features-v1150.mjs`、`test/features-v1160.mjs` 三个套件「红了但退出码仍是 0」的漏洞。

## [2.1.0] — 2026-11-30

### Kotlin 泛型变型与上下界参与比较（次版本：新增能力 + 三处有意的行为变化）

病根一句话：**`List<out Foo>`、`List<in Foo>`、`List<? extends Foo>`、`List<? super Foo>` 在比较里全是同一个 `List<?>`** —— 把 `out` 改成 `in`、把上界从 `Foo` 换成 `Bar`，`api-compat` 都报 0 breaking。而这个工具的全部价值就在「换错方向要报告」。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 源码侧读取 | `apisurface.ts` 的 `canonicalArgument()` 认出 `out X` / `in X` / `? extends X` / `? super X`，交新的 `wildcardOf(direction, bound)` 写成 `? extends X` / `? super X`；`List<out Foo>` 与 `List<? extends Foo>` 折成同一个串（在 class file 里它们本来就是同一条签名） |
| 编译 jar 侧 | `readCompiledType()` 的 `+` / `-` 标记不再一律读成 `?`，按方向读成 `? extends X` / `? super X` |
| 比较 | `sameType()` 逐参数比较：`?` 仍接受任何参数；两侧都是投影时才比方向与上界；**一侧没有投影不报**（见「兼容性与边界」） |
| 数组 | `canonicalArray()` 剥掉元素上的 `in` / `out` / `? extends` / `? super`：`Array<out Foo>` 在字节码里就是 `[Ldemo/Foo;`，投影不可能存活；换元素类型仍然报 |

### 行为变化（三处旧断言按新语义改写）

- `test/features-v1110.mjs:144`「a wildcard argument is unknown」→ 改名 `a wildcard argument keeps the bound it was written with`：`List<? extends Number>` 不再折成 `List<?>`。
- `test/features-v1130.mjs:170`→ 改名 `a star projection stays unknown and a variance marker is dropped`：`Array<*>` 仍是 `Array<?>`，`Array<out Foo>` 改成 `Array<Foo>`（与 `Foo[]` 同格）。
- `test/features-v210.mjs` 里「dropping the projection is breaking」改成 `a plain argument against a projection is not reported`：一侧有投影、另一侧没有 → 0 breaking。

### 没有新增工具、模式、参数或 finding 码

7 个工具 / 105 个模式不变，无新参数、无新 finding 码；`api-compat` 与 `semver` 报告里那句「star projection 与 wildcard 都读作 `?`」的说明按新语义重写。不涉及这些类型时，比较结果与 v2.0.0 一致。

### 兼容性与边界

- **`?` 只留给「没有信息」**：星投影、无界通配符、`out T`（上界本身读不出）、`List<out Any?>`、`List<in Nothing>` 都仍是 `?` —— 一个调用方可以塞进任何东西，本来就不约束它。
- **一侧有投影、一侧没有 → 不报**：Kotlin 的 `List<Foo>` 参数到 JVM 可能就写成 `List<? extends Foo>`，此时 jar 侧读到 `+Foo`、源码侧读到 `Foo`；若按「不同就报」，每次 Kotlin 升级都会被判成主版本。本机没有 `kotlinc`，无从实测，宁可漏报。理由写在 `sameType()` 的注释里：a side that says nothing is not evidence of a change。
- **声明处变型不进签名**：`interface Source<out T>` 的 `out` 与 `<T : Foo>` 的上界从不进 JVM 描述符（与 `kotlinTypeParameters` 只取名字一致），因此不参与比较。
- **多字母类型参数**：`List<out TValue>` 写成 `? extends TValue`，对 jar 侧的 `?` 仍匹配、不误报。

### 测试

新增 `test/features-v210.mjs` 43 项（拼写矩阵 17 / 源码与 jar 对照 7 / `typesDiffer` 矩阵 17 行双向 / 契约 2），全量 **1199 checks / 0 failed**（1156 → 1199）。守卫探针 `docs/evidence/p210/probe-v210.mjs` 改前 10/14、改后 17/17。

## [2.0.0] — 2026-11-29

### 编译 jar 作旧侧、SARIF、fix-loop、四个新目标（主版本：新增能力，不改既有行为）

病根一句话：**这个工具一直只读源码，可发布出去的模组是字节码**。`api-compat` 比较两棵源码树，而真正需要升级的人手里只有上一版的 jar；报告只能对着终端看，没有能被 CI 或编辑器消费的形式；发现了能自动修的问题还得逐个模式手动跑一遍。v2.0.0 把这三处补齐，同时把目标矩阵从 5 个扩到 9 个（含 Fabric）。

### 改了什么

| 模块 | 变化 |
| --- | --- |
| 跨介质 API | `apisurface.ts` 新增 `extractJarSurface(jarPath)` 与 `type ApiSurface`：读 jar 内 public / protected 类型与成员，过滤 `ACC_SYNTHETIC` 与桥方法，保留泛型 `Signature`，按 `comparableType` 归一；`api-compat` / `semver` 的 `compareWith` 指向 `.jar` 时自动走它 |
| 报告 | `common/tiers.ts` 新增 `toSarifLog(report)` 与 `sarif` 档位（SARIF 2.1.0，rule 按 code 去重，建议放 `properties.suggestion`）；`mc_mod_workspace` 的 `reports` 新增 `action: "sarif"` |
| fix-loop | `pipeline.ts` 新增 `preset: "fix-loop"`：`cross-platform-precheck` → `recipe-audit` → `perf-scan` → 落成临时 findings → `refactor-patch(patchMode: "autofix")`，补丁与计划挂回工作区 |
| 目标矩阵 | `author/targets.ts` 与 `forward/types.ts` 加 `neoforge 1.21.4`、`fabric 1.20.1 / 1.21.1 / 1.21.4`；NeoForge 1.21.1 起改用 ModDevGradle（`net.neoforged.moddev`），Fabric 用 `fabric-loom` |
| Fabric | 完整注册体系：`fabric.mod.json`、`ModInitializer`、`Registry.register` 注册、事件回调（`ServerLifecycleEvents` / `ServerPlayConnectionEvents`）、网络 channel（1.21+ payload 与 1.20.1 `FriendlyByteBuf` 两套）、datagen 入口 |
| 自动修复 | `refactor.ts` 新增 `ObjectInputStream` 反序列化白名单改造、`ZipEntry#getName()` 路径穿越守卫；rewrite 引入的新类型缺 `import` 时生成插入 import 的 hunk；`patchText` 支持多行 replacement 与同文件多个不重叠 hunk |

### 没有新增工具、模式或 finding 码

7 个工具 / 105 个模式不变，没有新的 finding 码；新增的都是**可选**参数值与枚举成员（`reportTier: "sarif"`、`preset: "fix-loop"`、`reports.action: "sarif"`、四个目标），不传时行为与 v1.20.0 一致。

### 兼容性与边界

- **jar 侧只看能命名的成员**：读不出的类型留空，空类型不参与比较；类型变量作返回类型留空、作参数记 `?`。
- **合成成员不是表面**：synthetic / bridge / `<init>` / `<clinit>` / 匿名与局部类 / 枚举强制成员都不读。
- **Kotlin 源码 ↔ jar 未真机验证**：本机无 `kotlinc`，`features-v200` 用 `javac` 字节码验证；Kotlin 编译器生成的 `Companion`、`$default`、值类 mangling 名字不在 jar 侧建模。
- **SARIF 的 `fixes` 空着**：finding 只有散文建议，编替换区域就是造假；补丁由 `refactor-patch` 生成。
- **fix-loop 的补丁是起点**：白名单与 `OUTPUT_ROOT` 留给人填，`git apply --check` 只证明能贴上。
- **Fabric 版本未联网核实**：`fabric-loom` / yarn / loader / fabric-api 版本按已知版本写进模板并在 `notes` 标注；Fabric 没有 `DeferredRegister` 等价物。

### 测试

新增 `test/features-v200.mjs` 30 项（jar 作旧侧 8 / SARIF 7 / fix-loop 5 / 目标与模板 8 / 契约 2），全量 **1156 checks / 0 failed**（1126 → 1156）。`features-v6` 与 `features-v12` 里两处 userdev 断言按 ModDevGradle 更新。

## [1.20.0] — 2026-11-29

### 常量折叠与默认参数（全部向后兼容）

病根一句话：**`const val` 的值和 `@JvmOverloads` 的入口点都是编译器生成的，按行读声明看不见它们**。`const val VERSION = "1.0"` 只读出类型，值一改调用方仍拿着旧值，报告沉默；`@JvmOverloads fun build(a: Int = 1, b: String = "x")` 只读出 `build(Int,String)`，而 Java 侧的三个重载 (`build()` / `build(int)` / `build(int, String)`) 改写成这一个函数就报 **breaking 2 + major** —— 这条假阳性恰好盖住了一条真破坏：把 `@JvmOverloads` 删掉时同样报 2 条 removed，而那次是真的调不到了。

### 改了什么

| 位置 | 改动 |
| --- | --- |
| `ApiMember` | 新增可选 `value`：`const val` 的字面量值（表达式初始器留空 = 未知） |
| `constantLiteral()` | 只认字面量：`true` / `false`、数字（经 `Number()` 规范化，含符号、小数、指数、`fFdDlL` 后缀）、`0x` / `0b`、双引号与单引号字符串 |
| `kotlinDefaultMask()` | 按顶层 `=` 判断每个参数是否有默认值（括号与泛型内的 `=` 不算） |
| `parseKotlinMember()` fun 分支 | 带 `@JvmOverloads` 时按**尾部连续默认值**个数逐个丢掉尾部参数生成入口点，扩展函数每个入口都保留接收者 |
| `bridgeStaticMember()` | 桥接时把 `value` 一起带到 owner（companion 的 `const val` 两边都能比值） |
| `api-compat` | 新增 `API_CONSTANT_VALUE_CHANGED`（warning）、`Changed constants` 表、`data.constants` 计数 |
| `forward/index.ts` BOUNDARIES | 说明 `@JvmOverloads` 的入口点、`$default` 桥不属于表面、`const val` 的值参与比较 |
| `test/features-v1200.mjs` | 新增 32 项（常量值 9 / 入口点 10 / 消费者 10 / 契约 3），总计 1094 → 1126 |

### 新增 finding 码一枚（向后兼容）

`API_CONSTANT_VALUE_CHANGED` 是 **warning** 级别：编译不会失败，但旧调用方内联的是旧值。它不进 `breaking` 计数，也不影响 `data.compatibility`。

### 兼容性与边界（写进 README §10）

- `const val` 只认字面量初始器；`= 1 + 2`、`= BASE.size` 留空（未知），所以表达式改表达式不报。
- 值只在两侧都读得到时才比；一侧未知就不报，宁可漏报。
- `@JvmOverloads` 只折**尾部**默认值：`f(a: Int = 1, b: Int)` 不产零参入口点。
- `$default` 合成方法不读；单独加或删一个默认值本身不算变化。
- 构造函数没有建模，构造器上的 `@JvmOverloads` 无从验证。

### 测试

新增 `test/features-v1200.mjs` 32 项，全部通过；全量 31 个套件 1126 项检查，0 失败。

## [1.19.0] — 2026-11-29

### 注解的参数决定 Java 调用方链接的名字（全部向后兼容）

病根一句话：**注解只读了名字，没读参数**。`stripLeadingAnnotations()` 一直只收集注解的标识符，`@JvmName("takeNow") fun Api.take()` 读出来仍是 `take`，`@get:JvmName("title") val Api.name` 读出来仍是 `getName`。可 Kotlin 编译器正是按注解里的字符串生成 JVM 方法名的 —— 一个库把 Kotlin 侧改名、Java 侧签名保持不变，`api-compat` 就报 `method removed` + major，纯属假阳性。

先量后改：改前探针里五种写法（方法上的 `@JvmName`、属性上的 `@get:` / `@set:`、两个 target 同时、多注解并存）**全部按 Kotlin 名读出**，改名完全无效。顺带发现两个 bug：写在声明**同一行**的注解连名字都读不到（`line` 已被 `stripStringsAndComments` 把字符串换成等长空格，注解参数到解析时已经是空的），以及单行花括号体 `class Api { }` 之后的作用域不弹栈。

### 改了什么

| 位置 | 改动 |
| --- | --- |
| `stripLeadingAnnotations()` | 返回 `{ annotations, names, body, offset }`，每条注解带 `name` / `target` / `argument`（第一个字符串字面量） |
| `parseKotlinMember()` | 注解从**未剥字符串的原始行**读，与上一行的注解合并；方法名取 `jvmNameOf(annotations, '')`，扩展属性的 getter / setter 分别取 `@get:` / `@set:` 的 target |
| `extractKotlin()` | `pendingAnnotations` 改存整个 `KotlinAnnotation`；作用域栈 `bodyDepth` 改成 `depth + 1 - delta`，单行花括号体不再留在栈上 |
| `forward/index.ts` BOUNDARIES | 说明 `@JvmName`（含 `@get:` / `@set:`）决定 Java 调用方链接的名字 |
| `api-compat` notes | 同上，并说明改名按注解名比较、不报成移除 |
| `test/features-v1190.mjs` | 新增 29 项（注解语义 12 / 单行括号体 6 / 消费者 8 / 契约 3），总计 1065 → 1094 |

### 没有新增 finding 码

没有新 finding 码，没有新参数，工具名 / 模式名 / 参数名 / 错误码都不变。不传新参数的调用与 v1.18.0 行为一致 —— 唯一的行为差异是「带 `@JvmName` 的声明现在按注解名入表」，这本来就是它编译出来的名字。

### 兼容性与边界（写进 README §10）

- 只认 `JvmName` 一个注解名，且只认它的**第一个字符串字面量**；`@JvmName(NAME_CONSTANT)` 这种常量参数读不到，按 Kotlin 名记。
- use-site target 只认 `get` / `set`（扩展属性的两个访问器）与空 target（方法本身）；写在字段建模的成员属性上（`@get:JvmName` 改的是 getter，而这类属性这里按字段建模）不改变任何东西。
- 单行花括号体修正后，`class Api { }` 之后的顶层声明回到门面类；但 `{ fun inside() }` 这种**同一行里既有花括号又有成员**的写法仍读不到那个成员（花括号内的内容从不解析）。
- 注解本身不参与比较：`@Deprecated` 增删、注解值改动都不报。这一轮只让注解里那句「这个名字」生效。

### 测试

新增 `test/features-v1190.mjs` 29 项，全部通过；全量 30 个套件 1094 项检查，0 失败。

## [1.18.0] — 2026-11-29

### 扩展属性按它编译出的访问器参与比较（全部向后兼容）

病根一句话：**不是读错，是根本没读**。`val Block.id: String` 在 JVM 上没有字段、也不是 `Block` 的成员：对 Java 调用方它就是 `getId(Block)`，`var` 是 `getId` + `setLabel(Block, String)`。但旧的正则把属性名一段写成 `([A-Za-z_]\w*)`，接不住 `Block.id` 这种带接收者的声明，于是整条在解析阶段被静默丢弃 ——「Java 库改写成 Kotlin 扩展属性」这种等价重构被报成 `method removed` + major，而且报告里连一行说明都没有。

先量后改：改前探针里 `val Block.id` / `var Block.label` / 成员扩展属性 / 顶层扩展属性全部**不产生任何成员**，`getId(Block)` 与 Java 的 `public static String getId(demo.Block b)` 互相比出 `removed`。顺带发现 `val Block.c: Int by lazy { 3 }` 的声明类型会被 `by` 子句污染。

工具名、模式名、参数名、错误码、finding 码一个没改，没有新增模式（7 个工具 105 个模式），不传新参数时行为与 v1.17.0 一致。

| 项 | 变更 |
| --- | --- |
| 声明识别 | `KT_PROPERTY` 换成 `KT_PROPERTY_START`（只认修饰符 + `val`/`var`，声明部分交给扫描器），带接收者的属性不再被名字组挡掉 |
| 声明切分 | 新增 `splitKotlinDeclarator()`：在 `<>`/`()`/`[]` 之外找第一个 `:` 与第一个 `=`（跳过 `::`、`==` 与 `=!<>` 相邻），拆成声明符 / 声明类型 / 初始化器 |
| 尾部子句 | 新增 `withoutAccessor()`：`get() = …` / `set(value) { … }` 与 `by lazy { … }` 都不属于声明类型，先剥掉 |
| 访问器命名 | 新增 `accessorNames()`：`isReady` 保持原名、set 侧 `setReady`，其余 `get` / `set` + 首字母大写 |
| 产出形状 | 扩展属性产出**方法**：getter `getId(Block)`，`var` 再加 `setLabel(Block, String) : void`；顶层落到文件门面类上仍是 `static` |
| 普通属性不变 | 类里的 `val count: Int` 仍是 field（v1.x 一贯建模），只有带接收者的才转成访问器 |
| 返回值形状 | `parseKotlinMember` 改为返回 `ApiMember[]`：一条声明可以产出 getter 与 setter 两个成员，空数组表示什么都没读到 |
| 契约文案 | `forward` 的 BOUNDARIES 与 `api-compat` 的 notes 说明扩展属性就是带接收者的访问器、接收者是第一个参数、顶层是静态方法 |
| 计数 | 工具 7 不变 · 模式 **105 不变** · 配置 39 不变 · 测试 **1031 → 1065**（新增 `test/features-v1180.mjs` 34 项） |

### 没有新增 finding 码

判定仍是 `API_MEMBER_REMOVED` / `API_RETURN_CHANGED`（属性换类型时报的是 getter 的 `API_RETURN_CHANGED`，`var` 去掉 setter 时报 `API_MEMBER_REMOVED`）。

### 兼容性与边界（写进 README §10）

- **普通属性仍是字段**：只有带接收者的才是访问器；把类内属性也改成 getter 会重写全部既有比较，留给单独一轮决定。
- **注解改名不建模**：`@get:JvmName("title")` 的参数在解析时被丢掉，属性按 Kotlin 名读，所以 Java 侧叫 `title()` 时会对不上（与「注解语义」那条待办同源）。
- **无类型又无初始化器记未知**：`val Block.anything get() = 1` 的返回类型不推断（访问器体不在声明行上），按空类型处理、不参与比较。
- **门面类只在文件真有顶层声明时存在**：文件里只剩 `@file:JvmName` 与 package 时不会造出空门面类，删掉最后一个顶层声明会被报成 `type removed` 而不是 `method removed`。
- **可空接收者**：`val Block?.safe` 读成 `Block`，与 v1.15.0「空安全标记在读到时丢掉」同一条。

### 测试

- 新增 `test/features-v1180.mjs` 34 项：读取 15 项（静态 getter、接收者首参数、声明类型即返回类型、`var` 的 setter 与 `void`、`is` 前缀、泛型接收者 `List<?>`、声明类型参数算未知、可空接收者、成员扩展非静态、普通属性仍是字段、跨行访问器、`by` 委托、无类型无初始化器、函数与属性共存、两名属性、`internal` 不入公开面、别名接收者、不遮蔽类内同名属性）、消费者 9 项（四种等价 + 五种守卫）、契约 4 项。
- 全量 **29 个套件 1065 checks / 0 failed**。

## [1.17.0] — 2026-11-29

### 值类（inline class）按它包住的类型参与比较（全部向后兼容）

病根一句话：**读得到，但比不出「同一个描述符」**。`@JvmInline value class Meter(val value: Int)` 从 v1.5.0 的 Kotlin 读取器起就能读出来（`KT_TYPE_DECL` 的修饰符组里本来就有 `value` 与 `inline`），缺的是比较期不知道 `Meter` 与 `int` 是同一个 JVM 描述符：Kotlin 按值传递时把它内联成底层类型，Java 调用方写的是 `take(int)`，于是「Java 库改写成 Kotlin 值类」这种等价重构被报成 `removed` + major。

先量后改：改前探针里 `take(int)` ↔ `take(m: Meter)`、`give(): int` ↔ `give(): Meter`、`public int width` ↔ `val width: Meter`、以及同语言内的 `Meter` ↔ `Int` 全部报 1 breaking / major；同时确认 `List<Meter>`、`Array<Meter>`、`(Meter) -> Unit` 在 JVM 上**确实是装箱的**，这三处必须保持不折。

工具名、模式名、参数名、错误码、finding 码一个没改，没有新增模式（7 个工具 105 个模式），不传新参数时行为与 v1.16.0 一致。

| 项 | 变更 |
| --- | --- |
| 值类读取 | `ApiType` 新增可选 `valueClass`：`value class` / `@JvmInline value class` 的主构造器**恰有一个** `val` 时记下它包装的类型（经 `typealias` 也解析到真类型）；两个 `val`、或参数不是 `val`、`data class`、`enum class` 都不设 |
| 底层类型表 | 新增导出 `valueClassUnderlyings(types)`：按简单名建表；同名但不同底层类型的两包同时出现时**不折**（删表，不猜） |
| 折叠 | 新增 `foldValueClass()`：只有**整串是裸名字**才折，`List<Meter>`、`Array<Meter>`、`Meter[]`、`(Meter) -> Unit` 一律保持类名（与 JVM 一致） |
| 比较 | `typesDiffer` / `matchMember` / `ambiguousFallbacks` 新增可选的两套底层类型表（old 与 current 分开传），所以「值类换了底层类型」仍会报出来 |
| 跨语言匹配 | 跨语言时签名 key 不同（`take(int)` vs `take(Meter)`），走的正是 `matchMember` 的唯一候选回退 —— 这条路径也带上了两张表，否则仍报 `removed` |
| 契约文案 | `forward` 的 BOUNDARIES 与 `api-compat` 的 notes 说明值类在按值传递位置代表底层类型、在泛型参数 / 数组 / 函数类型里保持类名 |
| 计数 | 工具 7 不变 · 模式 **105 不变** · 配置 39 不变 · 测试 **995 → 1031**（新增 `test/features-v1170.mjs` 36 项） |

### 没有新增 finding 码

判定仍是 `API_MEMBER_REMOVED` / `API_RETURN_CHANGED` / `API_FIELD_TYPE_CHANGED`（值类换底层类型时，报的是那个 `val` 字段的 `API_FIELD_TYPE_CHANGED`）。

### 兼容性与边界（写进 README §10）

- **泛型参数、数组、函数类型里不折**：`List<Meter>` 与 `List<Int>` 仍是不同签名 —— JVM 上值类在这些位置装箱。
- **可空位置继承旧边界**：`Meter?` 与 `Meter` 读成同一个名字，所以二者互转不报（v1.15.0「只改空安全不报」的既定边界）。
- **函数名改写不建模**：Kotlin 对取值类的函数做 name mangling（`take` → `take-<hash>`）。名字相同才可比，名字不同就按 `removed` 报 —— 保守的一侧。
- **同名不同底层不折**：两个包各自声明 `Meter` 且底层类型不同时，裸 `Meter` 指哪个无法判断，表里删掉、按未解析处理。

### 测试

- 新增 `test/features-v1170.mjs` 36 项：值类读取与 `valueClass` 元数据 12 项（含 `@JvmInline` 与旧写法、两个 `val`、非 `val` 参数、嵌套值类、`data class`、`enum class`、经别名、同名歧义删表）、折叠与不折的边界 9 项（原始 / 装箱底层、换底层仍报、泛型参数 / 数组 / 函数类型不折、无表时不等、空类型不算变化、old 与 current 两套表）、跨语言等价 6 项与守卫 6 项、契约 3 项。
- 全量 **28 个套件 1031 checks / 0 failed**。

## [1.16.0] — 2026-11-29

### 星投影归一，函数类型里的泛型不再被截断（全部向后兼容）

病根一句话：**重建 `Name<args>` 时把闭合 `>` 之后的内容丢了**。`resolveAliasType()` 在名字不是别名时会把这个类型重新拼出来 —— 拼的是 `名字<参数>`，于是 `(List<String>) -> Unit` 只剩 `(List<String>`：那个 `<` 在括号里，`name` 成了 `(List`，`) -> Unit` 整段消失。两个只在参数列表里不同的签名因此双双被报 `removed`。这是 v1.14.0 给参数加递归查找时带进来的回归，v1.15.0 的括号脱壳用的是 `(String) -> Unit`，正好没踩到。

星投影本身（`Foo<*>` ↔ `Foo<Any?>`）的归一在 v1.11.0 就已经成立，这一轮先量了一遍才动手：`List<*>`、`List<out Any?>`、`Map<*, *>`、`Array<*>`、`typealias AnyList = List<*>` 全都读成带 `?` 的形式，与 Java 的 `List<?>`、裸 `List` 互相比都不报差异。所以这一轮的实质是把**函数类型这一条漏口补上**，并用测试把星投影的等价关系钉住。

工具名、模式名、参数名、错误码、finding 码一个没改，没有新增模式（7 个工具 105 个模式），不传新参数时行为与 v1.15.0 一致。

| 项 | 变更 |
| --- | --- |
| 函数类型 | `(List<String>) -> Unit`、`(Map<String, *>) -> Unit`、`(List<String>, List<Int>) -> Unit` 现在整条读出来（改前都截断在 `>`） |
| 函数类型的解析 | `resolveAliasType()` 先认函数类型：参数列表与返回类型各自递归，括号位置不动；其余类型在重建时保留闭合 `>` 之后的尾巴（`Foo<Bar>[]`、`) -> Unit`） |
| 别名查找 | 只在头名像类型名（`[A-Za-z_][A-Za-z0-9_.]*`）时才查，`(List<...` 这种拼出来的头不再进别名表 |
| 星投影 | 复核确认 `List<*>` / `List<out Any?>` / `Map<*, *>` / `Array<*>` / 别名 body 里的 `*` 全部读成 `?`，与 `Any?`、Java `List<?>`、裸 `List` 同格 |
| 泛型参数里的别名 | `(List<RegistryRef<Block>>) -> Unit` 读成 `(List<RegistryObject<Block>>) -> Unit`（函数类型里的参数也走别名解析） |
| 契约文案 | `api-compat` 的 notes 说明星投影与通配符都读成 `?`、`?` 接受任何参数；`forward` 的 BOUNDARIES 补同一句 |
| 计数 | 工具 7 不变 · 模式 **105 不变** · 配置 39 不变 · 测试 **964 → 995**（新增 `test/features-v1160.mjs` 31 项） |

### 没有新增 finding 码

判定仍是 `API_MEMBER_REMOVED` / `API_RETURN_CHANGED` / `API_FIELD_TYPE_CHANGED`。

### 兼容性与边界（写进 README §10）

- **`?` 接受任何参数，这是有意的宽松**：`List<*>` → `List<String>` 不报差异（v1.11.0 的既定设计）。收紧它会把「从一个未知参数收窄到一个具体参数」误报成破坏，而这一族里恰恰是等价改写最多。
- `? extends X` 与 `? super X` 都压成 `?`，变型不参与比较 —— 仍是「泛型变型」那条待办。
- 函数类型只保留「参数列表 → 返回类型」这一层，`suspend` / 接收者函数类型（`String.(Int) -> Unit`）不展开。
- 平台类型没有单独标记：Java 侧读到什么就是什么，等价关系在比较期用那张固定表与 `?` 的宽松规则完成。

### 测试

- 新增 `test/features-v1160.mjs` 31 项：星投影读入形状 9 项、函数类型携带泛型不再截断 7 项（含别名在函数类型里、函数类型嵌在数组里）、跨语言等价 9 项与守卫 3 项（函数类型里的真改动 / 未知收窄到已知 / 星投影收窄不报）、契约与直调 3 项。
- 全量 **27 个套件 995 checks / 0 failed**。

## [1.15.0] — 2026-11-29

### 空安全标记与多余括号在读到时归一（全部向后兼容）

病根一句话：**可空函数类型必须写成 `((String) -> Unit)?`，剥掉问号之后那对括号还在**。空安全标记本来就在读的时候丢掉（`String?` 读成 `String`，泛型参数里的 `String?` 也一样），所以 `String?` 与 `String`、与 Java 的平台类型一直是同一个类型 —— 唯一的漏洞是函数类型：Kotlin 要给它加一层括号才能挂上问号，于是 `((String) -> Unit)?` 读出来是 `((String) -> Unit)`，与 `(String) -> Unit` 不是同一个字符串，同一个签名被报成 `removed` 并建议升 major。

这一轮把**整串被括号包住的类型脱壳**（任意层数、`()` 保持不动），并把空安全的等价关系用测试钉住，免得以后有人把它改回去。

工具名、模式名、参数名、错误码、finding 码一个没改，没有新增模式（7 个工具 105 个模式），不传新参数时行为与 v1.14.0 一致。

| 项 | 变更 |
| --- | --- |
| 空安全 | 复核后确认标记在读入时就丢掉：参数、返回类型、属性、泛型参数（含嵌套两层）、数组元素、可空接收者、`typealias` 的可空 body 全部读到不带问号，这一轮补测试钉住 |
| 可空函数类型 | `((String) -> Unit)?` 现在读成 `(String) -> Unit` —— 与不写的那个是同一个类型（改前报 `removed`） |
| 脱壳规则 | `canonicalType()` 在剥掉问号之后、按 `[]`/泛型分派之前，整串被一对括号包住就脱一层并继续，任意层数；`()` 不脱（它是 Unit 的写法，脱了就成空串） |
| 函数类型语法 | `(String) -> Unit` 里那对括号是函数类型自身的语法，只有**整串**被包住时才脱壳，所以它不受影响 |
| 消费者 | `api-compat` / `semver` 都变绿：可空形参 ↔ 非空形参、Java 平台类型 ↔ Kotlin 可空、泛型里可空 ↔ 非空、可空函数类型 ↔ 普通函数类型，全部 0 / patch |
| 契约文案 | `api-compat` 的 notes 增一条「空安全不是 JVM 描述符的一部分，只改问号不报差异」；`forward` 的 BOUNDARIES 补「可空标记在读到时丢掉、多余括号忽略」 |
| 计数 | 工具 7 不变 · 模式 **105 不变** · 配置 39 不变 · 测试 **930 → 964**（新增 `test/features-v1150.mjs` 34 项） |

### 没有新增 finding 码

判定仍是 `API_MEMBER_REMOVED` / `API_RETURN_CHANGED` / `API_FIELD_TYPE_CHANGED`。

### 兼容性与边界（写进 README §10）

- **只改空安全不报差异**：`String?` → `String`（收窄）在 Kotlin 调用方看来是有意义的改动，但 JVM 描述符一样，行级解析器看不出来 —— 这条写进边界，不假装能报。
- `Int?` 既等价于 `Integer`（JVM 事实）也等价于 `int`（v1.11.0 装箱表的既定代价），空安全继承后者。
- `suspend (String) -> Unit` 与 `(String) -> Unit` 仍算不同：前者编译后多一个 `Continuation` 参数，行级解析器不去展开。
- JSr-305 / AndroidX 的空安全注解只是被丢掉，不参与判定。
- 脱壳只认整串包住：`List<((String) -> Unit)?>` 里内层会被参数递归处理，不会误吞外层的 `List<…>`。

### 测试

- 新增 `test/features-v1150.mjs` 34 项：空安全在读入时丢掉 10 项（参数/返回/属性/泛型参数/嵌套两层/数组元素/可空接收者/别名可空 body/声明类型参数）、括号脱壳 8 项（一层/可空/四层/泛型内/数组内/返回类型/属性/`()` 不动）、消费者 12 项（九条等价 0/patch + 函数类型元素改动/major + 类型改动/major + 泛型参数改动/major + 删成员/major）、契约文案 3 项。
- 全量 **26 个套件 964 checks / 0 failed**。

## [1.14.0] — 2026-11-28

### 完全限定写法也能解析 typealias（全部向后兼容）

病根一句话：**别名查找发生在化简之后**。`canonicalType()` 先用最后一段简单名把 `demo.types.RegistryRef<Block>` 变成 `RegistryRef<Block>`，然后才去查别名表 —— 可文件里没有 `import`，查不到，于是这个名字保持未解析。结果是同一个签名的两种写法（`import demo.types.RegistryRef` 后写 `RegistryRef`，或者直接写 `demo.types.RegistryRef`）互相比出差异，`api-compat` 报 `returns RegistryObject<Block> → RegistryRef<Block>` 并建议升 major。

这一轮改成：**先把原文交给解析器，查完再化简**。带包名限定符的名字只在它自己那个包里查，import 完全不参与 —— Kotlin 也是这个语义。

工具名、模式名、参数名、错误码、finding 码一个没改，没有新增模式（7 个工具 105 个模式），不传新参数时行为与 v1.13.0 一致。

| 项 | 变更 |
| --- | --- |
| 保留原文 | `resolve` 现在收到**写下来的类型**（`demo.types.RegistryRef<Block>`），`resolveAlias` 在末尾才调 `simpleType`，所以表面里仍是简单名 |
| 限定符查找 | `aliasInScope()` 遇到带 `.` 的名字时直接按限定符取包：命中即返回，未命中就是未解析（不回退到 import，也不回退到简单名） |
| 参数跟随 | 头名不是别名时也进参数递归：`List<demo.types.RegistryRef<Block>>` 现在解析成 `List<RegistryObject<Block>>`（改前内层也不解析） |
| 参数位置 | `kotlinParamsOf()` 收一个 resolver，参数类型不再在提取时就化简成简单名，所以限定符能一路带到查找处 |
| 接收者与属性 | 扩展接收者、`val`/`var` 的声明类型同样走「原文进、规范化出」，`fun demo.types.RegistryObject<Block>.each()` 读成 `each(RegistryObject<Block>)` |
| 嵌套类不当包 | `demo.types.Outer.Inner` 的限定符不是包，查不到别名即保持简单名 `Inner`（与 v1.13.0 一致） |
| 契约文案 | `api-compat` 的 notes 与 `forward` 的 BOUNDARIES 写上「限定名只看那个包」，README §2 / §10 与 `docs/FULL-SOURCE.md` 同步 |
| 计数 | 工具 7 不变 · 模式 **105 不变** · 配置 39 不变 · 测试 **904 → 930**（新增 `test/features-v1140.mjs` 26 项） |

### 没有新增 finding 码

判定仍是 `API_MEMBER_REMOVED` / `API_RETURN_CHANGED` / `API_FIELD_TYPE_CHANGED`；这一轮只是让同一个别名的两种写法不再互相比出差异。

### 兼容性与边界（写进 README §10）

- 只有**别名**吃这条规则：普通类型（`demo.other.Widget`）照旧读成简单名 `Widget`，报告里的类型串不变。
- 限定符必须是真的包：`demo.types.Outer.Inner` 里 `Outer` 是类不是包，因此不参与别名查找，结果仍是 `Inner`（嵌套类型本来就只读一层）。
- 写错包名不猜：`demo.nowhere.RegistryRef<Block>` 保持未解析；若另一侧能解析，就会如实报出差异（宁可报，也不假装相等）。
- 别名的参数个数对不上时仍按 v1.11.0 的处理取裸目标，限定符不改变这条。
- 参数递归有深度上限（8 跳），环状别名不会死循环。

### 测试

- 新增 `test/features-v1140.mjs` 26 项：限定名解析 12 项（返回/参数/接收者/属性/泛型内/双参数/同包/未知包/非别名/嵌套/别名链/Java 侧）、限定符与 import 的关系 3 项、消费者 9 项（等价 0/patch、参数改动 1/major、泛型内参数改动、Java 对侧 0、未知包仍报、真改动仍报、删成员仍报、两侧各自无变化）、契约文案 2 项。
- 全量 **25 个套件 930 checks / 0 failed**。

## [1.13.0] — 2026-11-28

### 数组按形状比，不按写法比（全部向后兼容）

病根一句话：**两边写法不同，描述符却相同**。Kotlin 的 `ByteArray` 就是 JVM 的 `byte[]`，`Array<String>` 就是 `String[]`，`Array<Int>` 是 `Integer[]`；而 `IntArray` 是 `int[]`、`Array<Int>` 是 `Integer[]`，这两个必须分开。改前比较的是**写下来的字符串**，于是同一份 API 从 Java 迁到 Kotlin（或反过来）时，六个等价改写全部报成 `returns byte[] → ByteArray` 并建议升 major。

这一轮顺着 v1.11.0 定下的老规矩办：**解析期照写，比较期才折叠**。表面里仍然是 `ByteArray` / `byte[]` / `Array<String>`，报告也照写显示；只有 `typesDiffer` 那一侧把它们折成 `Array<元素>` 再按 v1.11.0 的结构比较（元素仍要判等、raw 与 `?` 仍放宽），因此 `IntArray` 与 `Array<Int>` 依然是两个类型。

工具名、模式名、参数名、错误码、finding 码一个没改，没有新增模式（7 个工具 105 个模式），不传新参数时行为与 v1.12.0 一致。

| 项 | 变更 |
| --- | --- |
| 折叠函数 | 新增 `canonicalArray()`（只在 `box === true` 时启用）：`X[]`、`X...`、`ByteArray…BooleanArray`、`Array<元素>` 四种写法一律折成 `Array<元素>` |
| 基础类型表 | 新增 `PRIMITIVE_ARRAYS`（8 个 Kotlin 数组名 → JVM 基础类型）与 `JAVA_PRIMITIVES`：基础类型元素不装箱，所以 `IntArray` 折成 `Array<int>`、`Array<Int>` 折成 `Array<Int>`，两者**不相等** |
| 变长参数 | `vararg rows: String` 与 Java 的 `String...` 都读成 `String[]`：Kotlin 侧 `kotlinParamsOf()` 记住 `vararg` 再补方括号，Java 侧 `canonicalType()` 把结尾 `...` 当 `[]`。改前 Java 的 `String...` 整个沉成空串（`split('.')` 把 `String...` 切成空段），等于这一位从来没人比过 |
| 嵌套与泛型内 | 递归折叠：`Array<Array<Double>>` 与 `Double[][]` 同形、`Array<IntArray>` 与 `int[][]` 同形、`List<ByteArray>` 与 `List<byte[]>` 同形 |
| 投影 | `Array<*>`、`Array<out Foo>` 折成 `Array<?>`，与 v1.11.0 的通配符规则一致（匹配任何元素）；裸 `Array` 仍按 raw 规则接受任何参数化 |
| 报告与契约文案 | `api-compat` 的 notes 增一条数组形状规则；`forward` 的 BOUNDARIES 同步；README §2 / §10 与 `docs/FULL-SOURCE.md` 同步 |
| 计数 | 工具 7 不变 · 模式 **105 不变** · 配置 39 不变 · 测试 **878 → 904**（新增 `test/features-v1130.mjs` 26 项） |

### 没有新增 finding 码

判定仍是 `API_MEMBER_REMOVED` / `API_RETURN_CHANGED` / `API_FIELD_TYPE_CHANGED`；这一轮只是让同一个描述符的两种写法不再互相报破坏。

### 兼容性与边界（写进 README §10）

- 报告里的类型串没变（仍是 `ByteArray` / `byte[]`），折叠只发生在比较期——和 v1.11.0 的装箱规则同一处理。
- **基础类型数组与装箱数组不合并**：`IntArray`（`int[]`）与 `Array<Int>`（`Integer[]`）是不同描述符，互相替换仍然报破坏。
- 无符号数组（`UByteArray` 等）不折：它们是实验性内联类，读出来仍是各自的类型名，与任何 Java 写法都不等价（宁可报出来，也不猜）。
- `Array<out T>` / `Array<*>` 折成 `Array<?>`，因此「从 `Array<String>` 改成 `Array<*>`」不会报——与通配符规则同源，属保守取舍。
- 嵌套深度不受限（递归折叠）；只有「元素本身读不出」时才退化成 `Array<?>`。

### 测试

- 新增 `test/features-v1130.mjs` 26 项：解析期照写（5）、比较期折叠与 raw·投影（9）、跨语言等价与三条守卫（10）、契约文案（2）。
- 全量 **24 个套件 904 checks / 0 failed**。

## [1.12.0] — 2026-11-28

### 跨包 typealias：名字从哪儿来，就回哪儿去查（全部向后兼容）

病根一句话：**别名只在「本文件 + 本包」里找过，`import` 完全没读**。`import demo.types.RegistryRef` 之后写 `RegistryRef<Block>`，解析器照原样留下这个字符串，于是「把 `typealias` 挪到另一个包、import 跟着改」被报成 `returns RegistryObject<Block> → RegistryRef<Block>` 并建议升 major；星号导入的 `Blob`、重命名导入的 `Ref` 同样读不出。

这一轮把 Kotlin 自己的名字解析顺序补上：**本文件 → 本包 → 显式导入 → 唯一提供该名字的 `.*` 导入**。另一件必须一起做对的事是作用域归属：别名的 body 是在**声明它的文件**里写的，跟进去时要用那个文件的 import 表，而不是使用处的 —— 否则跨两层包的别名链会在半路断掉。

工具名、模式名、参数名、错误码、finding 码仍然一个没改，没有新增模式（7 个工具 105 个模式），不传新参数时行为与 v1.11.0 一致。

| 项 | 变更 |
| --- | --- |
| 文件作用域 | 新增 `AliasScope`（包名 / 显式导入表 / 星号导入表 / 本文件别名表）与 `AliasHit`；`TypeAlias` 增可选 `scope`，记住「这个 body 属于哪个文件」 |
| 读 import | 新增 `importsOf()`：`import a.b.C` → `C → { pkg: 'a.b', name: 'C' }`，`import a.b.C as R` 把新名字 `R` 绑到同一个目标，`import a.b.*` 进星号表；注释里的 import 不计（先过 `stripStringsAndComments`） |
| 解析顺序 | 新增 `aliasInScope()`：本文件 → 同包 → 显式导入（按导入前的名字查声明包）→ 遍历星号导入，**恰好一个**提供该名字才采用 |
| 作用域传递 | `resolveAliasType()` 增加 `scope` 参数，跟进去时用 `alias.scope ?? scope`；raw 回退与参数替换两条递归都带它，所以 `RegistryRef<T> = Names<T>` 且 `Names<T> = List<T>` 的链从第三个包用也收敛到 `List<String>` |
| 打包 | `collectPackageAliases()` 为每个文件先算 import 与别名，再 `scopeAliases()` 把 scope 贴在别名上，按包存；`extractKotlin()` 建 `fileScope` 并把 `resolveAlias` 绑到它 |
| 歧义不猜 | 两个 `.*` 导入都提供同名别名时留未解析（Kotlin 本身会拒绝这种调用点）；没有 import 就照原样保留，宁可保守也不把「读不出」当成「没变化」 |
| 报告与契约文案 | `api-compat` 的 notes 把 typealias 那条扩成「本文件 / 本包 / 显式 import / 唯一 `.*` import」；`forward` 的 BOUNDARIES 同步；README §2 / §10 与 `docs/FULL-SOURCE.md` 同步 |
| 计数 | 工具 7 不变 · 模式 **105 不变** · 配置 39 不变 · 测试 **853 → 878**（新增 `test/features-v1120.mjs` 25 项） |

### 没有新增 finding 码

判定仍是 `API_MEMBER_REMOVED` / `API_RETURN_CHANGED` / `API_FIELD_TYPE_CHANGED`；这一轮只是让一个名字能落到它真正指的那个类型上。

### 兼容性与边界（写进 README §10）

- 完全限定写法（`fun get(): demo.types.RegistryRef<Block>`）仍读成 `RegistryRef<Block>`：类型在解析期就只留最后一段简单名，限定信息已经丢了，要补就得让 resolve 拿未简化的原文。
- 跟进去只用**声明文件**的作用域；别名目标若在声明文件里靠它自己的 import 才可见、而那个 import 指向的包又没被使用处导入，那一步就不再往下追（该别名在自己的包里仍然可见）。
- 两个 `.*` 导入同名时两侧都留未解析，于是跨语言比较会报差异——这是保守方向：宁可让人看一眼，也不猜成等价。
- 同一包内仍以「本文件别名优先」，与 v1.11.0 一致。

### 测试

- 新增 `test/features-v1120.mjs` 25 项：解析顺序与作用域（14）、跨语言比较与守卫（9）、契约文案（2）。
- 全量 **23 个套件 878 checks / 0 failed**。

## [1.11.0] — 2026-11-28

### 泛型参数：`List<String>` 不再是 `List`（全部向后兼容）

病根一句话：**解析器在记录类型的同一行里把 `<...>` 删掉了**，于是 `List<String>`、`List<Int>`、`List<Integer>`、`Map<String, List<Int>>` 全部落到 `List` / `Map`。这既让真改动失明（元素类型从 `String` 换成 `Int` 报 0 个破坏），又让 `typealias RegistryRef<T> = RegistryObject<T>` 在使用处丢掉 `T`。修法必须同时照顾两头：parse 期保留参数，比较期才知道哪些差异不算差异（JVM 上 `List<Integer>` 与 `List<Int>` 是同一个类）。

工具名、模式名、参数名、错误码、finding 码仍然一个没改，没有新增模式（7 个工具 105 个模式），不传新参数时行为与 v1.10.0 一致。

| 项 | 变更 |
| --- | --- |
| 泛型参数进表面 | `simpleType()` 改为 `canonicalType()` 的别名：不再先 `rawType()` 删掉参数，而是拆出 `base` 与 `args` 后拼回；`matchingAngle()` 负责匹配尖括号，`>` 前一个字符是 `-` 时跳过，函数类型里的 `->` 不会被当闭合 |
| 参数本身的规范化 | `canonicalArgument()` 把空、`?…`、`*`、`in`/`out` 投影、单个大写字母（声明类型参数）统一记作 `?`，比较时匹配任何参数；`List<? extends Number>` 因此是 `List<?>`，raw `List` 仍是 `List` |
| 装箱只在比较期 | 第一版让解析期也装箱，Java 的 `f(int)` 与 `f(Integer)` 立刻得到同一个 `memberKey`，v1.10.0 刚立的「两个真重载不合并」当场失效。改成解析期照写（`int`、`Integer` 各自成 key），`comparableType()`（`box = true`）才走归一表 |
| 比较规则 | `typesDiffer()` 加 `sameType()`：base 相同、任一侧没有参数（raw）就算等价、`?` 匹配任何、否则逐个递归；两侧都归一成空串（未知名/类型参数）直接判「不构成改动」 |
| typealias 带参数替换 | `KT_TYPEALIAS` 改成三捕获组（名字/参数表/目标），`collectTypeAliases()` 存原始目标文本与参数名，`resolveAliasType()` 按 `(^|[^A-Za-z0-9_])P(?![A-Za-z0-9_])` 逐个替换后递归；最多 8 跳，参数个数对不上就退回归一化掉参数的目标，环状别名停在原地 |
| 跨包别名按包共享 | `collectPackageAliases()` 让 `extractApi()` 先扫全部 Kotlin 源、按 package 建别名表，`extractKotlin()` 用「文件内别名优先、其次同包」的查找；把 `typealias` 挪到同包的兄弟文件不再算类型变化 |
| 报告与契约文案 | `api-compat` 的 notes 改写两条（注解仍丢弃 / 泛型参数改为比较，raw 与通配符等价、类型参数未知）；`forward` 的 BOUNDARIES 同步；README §2 / §10 与 `docs/FULL-SOURCE.md` 同步 |
| 计数 | 工具 7 不变 · 模式 **105 不变** · 配置 39 不变 · 测试 **814 → 853**（新增 `test/features-v1110.mjs` 39 项） |

### 没有新增 finding 码

判定仍走 `API_MEMBER_REMOVED` / `API_RETURN_CHANGED` / `API_FIELD_TYPE_CHANGED`；这一轮只是让类型串带上了参数，并让比较知道哪些参数差异在 JVM 上不存在。

### 兼容性与边界（写进 README §10）

- 报告里的类型串变长了（`List<String>` 而不是 `List`），这是**行为变化中最显眼的一处**：字段文案与 markdown 表格会照此显示。
- 解析期不装箱，所以 `int` 与 `Integer` 仍是两个不同的签名；跨语言等价只在比较期成立。
- raw 与通配符一律「都接受」，所以「从 raw 收紧成 `List<String>`」不报破坏——这是保守方向的取舍，反过来「`List<String>` 放松成 raw」也不报。
- 泛型变型与上下界不参与比较；`List<String>[]` 只保留一层方括号；嵌套别名超过 8 跳放弃。
- 声明类型参数 `T` 在参数与返回值里都算未知，与 v1.10.0 的返回值规则一致。

### 测试

- 新增 `test/features-v1110.mjs` 39 项：解析期保留（11）、比较期归一与 raw·通配符（10）、typealias 参数替换与链式·环（5）、消费者含守卫（11）、契约文案（2）。
- 既有四个套件按新类型串更新断言（项数不变）：`features-v170` 14 项、`features-v180` 37 项、`features-v190` 39 项、`features-v1100` 27 项。
- 全量 **22 个套件 853 checks / 0 failed**。

## [1.10.0] — 2026-11-28

### Kotlin 扩展函数的接收者：它本来就是第一个参数（全部向后兼容）

病根一句话：**接收者是函数的第一个参数，旧解析器却把它当语法装饰丢掉了**。`fun Block.reset(n: Int)` 编译出来是 `reset(Block, int)`；旧正则把接收者写成非捕获组，匹配上了也把 `Block` 丢掉，而接收者带泛型或可空标记时（`List<T>.`、`Block?.`、`Map<String, List<Int>>.`）整条声明根本匹配不上、**静默消失**。两个方向都算错：签名凭空少一个参数，于是「Java 静态方法 → Kotlin 扩展函数」这种等价改写报成 `removed` 并建议升 major。

工具名、模式名、参数名、错误码、finding 码仍然一个没改，没有新增模式（7 个工具 105 个模式），不传新参数时行为与 v1.9.0 一致。

| 项 | 变更 |
| --- | --- |
| 接收者成为第一个参数 | `KT_FUN` 换成 `KT_FUN_START`（只认修饰符 + `fun`），签名本身改由扫描器读：`kotlinParameterListOpen()` 定位参数列表的左括号（函数类型接收者 `fun (Int) -> String.f()` 里那对括号跟着 `->`，跳过不算），`splitKotlinSignatureHead()` 在 `<>` 与 `()` 之外找最后一个 `.` 切出名字与接收者 |
| 各种接收者形状 | 简单类型、可空（`Block?` → `Block`，与 Java 参数写法一致）、泛型（`List<T>` → `List`）、嵌套泛型（`Map<String, List<Int>>` → `Map`）、全限定（`demo.Owner` → `Owner`）、函数类型（`(Int) -> String` 原样保留）、经 `typealias` 的接收者都读得出；成员的声明文本也写成 `fun Block.reset(...)`，报告里看得见接收者 |
| 成员扩展同样处理 | 类里的 `fun Block.wrap(n: Int)` 现在是 `wrap(Block, int)`，与 Java 实例方法可比；它仍不是 `static` |
| 声明的类型参数算未知 | 新增 `kotlinTypeParameters()`：`fun <T> List<T>.second(): T` 的返回类型写成 `T` 时留空（`T` 由调用点决定）；`<K, V>`、带界 `<T : Comparable<T>>` 同理；`<T> List<T>.f(): Widget` 这类显式类类型照旧读出 |
| 跨语言成员匹配 | 新增 `matchMember()`：先按 `memberKey` 精确匹配，失败后在同名同 arity、参数逐个 `typesDiffer` 相等的候选里取**唯一**一个 —— 「Java 两个参数」对「Kotlin 接收者 + 一个参数」因此算同一个成员 |
| 不合并重载 | 新增 `ambiguousFallbacks()`：两个旧成员会落到同一个新成员时（`f(int)` 与 `f(Integer)` 对 `f(Int)`），两个都按 `removed` 报，不猜 |
| 新增成员不再误报 | `api-compat` 与 `semver` 都记下这一轮被 fallback 匹配到的成员，避免同一成员既算「匹配上」又算「新增」 |
| 扩展属性仍不读 | `val Block.id` / `var Block.label` 依旧不产生成员（读成 getter/setter 会把属性公开面与 Java 字段写法混在一起），写进 README §10 |
| 报告与契约文案 | `api-compat` 的 notes 增两条（接收者是第一个参数 / 类型归一表的代价）；`forward` 的 BOUNDARIES 同步；README §2 / §10 与 `docs/FULL-SOURCE.md` 同步 |
| 计数 | 工具 7 不变 · 模式 **105 不变** · 配置 39 不变 · 测试 **787 → 814**（新增 `test/features-v1100.mjs` 27 项） |

### 没有新增 finding 码

破坏性判定仍走 `API_MEMBER_REMOVED` / `API_RETURN_CHANGED` / `API_FIELD_TYPE_CHANGED` 等既有码；这一轮只是让「接收者在一边、不在另一边」的签名对上号。

### 兼容性与边界（写进 README §10）

- 接收者按 JVM 规则当第一个参数：`Block?` 去问号后是 `Block`，泛型参数仍被拍平（`List<T>` 与 `List<Int>` 都是 `List`）。
- 函数类型接收者原样保留成 `(Int) -> String`；参数列表由扫描器定位，接收者里的括号不会被误认。
- 声明的类型参数算未知；未知永不报变化，所以 `<T> … : T` 改成别的写法不会被当成破坏。
- 跨语言匹配只在**唯一**候选时成立；两个旧成员落到同一新成员时，两个都报 `removed`。
- 类型归一的表是固定的（`int`/`Integer`/`Int` 同一格），因此 Java-only 里只换装箱不换语义的签名变化不报 —— 这是 v1.8.0 起的既有约定，这一轮把它延伸到参数。
- 扩展属性仍不读：`val Block.id` 不产生成员，`var` 的 setter 也不产生。

### 测试

新增 `test/features-v1100.mjs` 27 项：接收者 10 项（首个参数、可空、泛型、嵌套泛型、全限定、函数类型、普通函数不长参数、成员扩展仍是实例方法、经 typealias、扩展属性仍不读）/ 类型参数 5 项 / 消费者 8 项（Java 静态 ↔ Kotlin 扩展、两参数 ↔ 接收者 + 一参数、成员扩展 ↔ Java 实例方法、换接收者仍报、接收者挪进参数表不算变、泛型扩展对 Java 擦除不报、重载不合并、删扩展仍报）/ 契约 4 项。

## [1.9.0] — 2026-11-28

### Kotlin 公开面二轮：顶层声明、同包 typealias、when·if 分支（全部向后兼容）

v1.8.0 修掉「未知被当成已知」之后，还有三类声明是**有承载却没读**：顶层 `fun` / `val`（编译到文件门面类）、别的文件里的 `typealias`、`when` / `if` 的表达式体；另有一处仍在**猜**——属性初始化推断不出时兜成 `Any`。这一轮把四处一起收口。工具名、模式名、参数名、错误码、finding 码仍然一个没改，没有新增模式（7 个工具 105 个模式），不传新参数时行为与 v1.8.0 一致。

仍然是一个纯解析轮：只改 `apisurface.ts` 与它的两个消费者（`api-compat`、`semver`）的判定口径。

| 项 | 变更 |
| --- | --- |
| 顶层声明按门面类读 | 新增 `fileFacadeName()` / `packageOf()` / `ensureFacade()`：`Utils.kt` 的顶层 `fun` / `val` 归到 `UtilsKt` 的 **static** 成员，包名照 `package` 行拼；`@file:JvmName("X")` 改名；文件里没有顶层声明就不造门面类，避免公开面里多出空类型 |
| 同包 typealias | 新增 `collectPackageAliases()`：`extractApi` 先按 `package` 把全部 Kotlin 源的别名分组，再交给 `extractKotlin`；同包其他文件的别名可见，跨包不串味，文件内别名优先，链仍最多 8 跳 |
| when / if 分支体 | `inferExpressionType()` 末尾接 `inferBranchType()`：`when` 的每个 `->` 分支、`if` 的 then 与 else 各过一遍推断，**全部非空且同型**才返回那个类型；分支持续行靠新增的 `spanExpression()`（按 `{}` `()` `[]` 配平吞行，上限 30 行）取全 |
| 分支解析的保守处 | `splitWhenBranches()` 是字符级状态机：同一行出现第二个 `->`（`1 -> "a" 2 -> "b"`）、分支后跟一个没有箭头的新表达式（`Widget()` 换行 `.build()`）都把整条 `when` 标成读不出；括号内的换行算同一个表达式（`Widget(\n)` 仍能读出） |
| 不再猜 `Any` | 属性初始化存在但推断不出时，v1.8.0 兜成 `Any`；现在留空（未知），与「未知 ≠ 已知」一致。显式类型（`val x: Widget = build()`）照旧按声明读 |
| 报告与契约文案 | `api-compat` 的 notes 把「顶层函数不读」换成「顶层声明按门面类读、`when`/`if` 只在全分支同型时读」；`forward` 的 BOUNDARIES 同步；README §2 / §10 与 `docs/FULL-SOURCE.md` 同步 |
| 计数 | 工具 7 不变 · 模式 **105 不变** · 配置 39 不变 · 测试 **748 → 787**（新增 `test/features-v190.mjs` 39 项；`features-v180` 的 `when` 检查改写成同型/异型两条 assert，仍是 37 项） |

### 没有新增 finding 码

破坏性判定仍走 `API_RETURN_CHANGED` / `API_FIELD_TYPE_CHANGED` / `API_MEMBER_REMOVED` / `API_TYPE_REMOVED` 等既有码；这一轮只是让它们少报假阳性。

### 兼容性与边界（写进 README §10）

- 门面类名按编译器规则推：`Utils.kt` → `UtilsKt`，非 `[A-Za-z0-9_]` 换 `_`；`@file:JvmName("X")` 只认字符串字面量那一形，写成表达式时按文件名推；默认包也能推。
- 只在真有顶层声明时造门面类；门面上方法 `['static']`、字段 `['static','final']`。
- 跨文件别名按 `package` 隔离，同包同名先到先得；跨包、依赖库里的别名仍解析不出。
- `when` / `if` 只认全分支同型；一个分支不同意、一个分支读不出、或两分支挤在同一行，整条留空。
- 分支 body 的续行必须是括号内的；`Widget()` 换行接 `.build()` 这种读不出，留空。
- 表达式跨度最多 30 行，超出放弃。
- 顶层扩展函数仍不读：接收者在源码里不显式出现，读出来会把签名算错。
- 泛型参数仍被拍平，`List<String>` 与 `List<Int>` 依旧不可区分。

### 测试

新增 `test/features-v190.mjs` 39 项：顶层声明 11 项（门面名、`@file:JvmName`、static 修饰、默认包、无顶层声明不造门面、可见性）/ 跨文件 `typealias` 7 项（同包可见、跨包隔离、文件内优先、链、环）/ `when`·`if` 9 项（同型、异型、`listOf`、单行双箭头、跨行构造调用、链式调用留空、属性初始化）/ 消费者 12 项（门面名不同算真破坏、`@file:JvmName` 对齐后不破坏、静态字段、别名搬家、`when` 体改类型仍报 `returns`、删顶层函数报 `removed`、改 private 仍报、新增不破坏）。

## [1.8.0] — 2026-11-28

### Kotlin 公开面读得更全：注解、表达式体、typealias、跨语言类型归一（全部向后兼容）

一个纯解析轮：`apisurface.ts` 与它下游的两个消费者（`api-compat`、`semver`）修掉四处「Kotlin 源码被误判成破坏性变更」的假阳性，并补一个数据丢失 bug。工具名、模式名、参数名、错误码、finding 码**一个都没改**，也没有新增模式（仍是 7 个工具 105 个模式），不传新参数时行为与 v1.7.0 一致。

修的是同一个病根：**未知被当成了已知**。旧解析器读不出 Kotlin 的返回类型时留空串，比较侧又把空串当成一种类型去比，于是「加一个显式返回类型」「用 typealias 起个新名字」「把静态工厂挪进 companion」这类等价改写全部报成 `error` 级破坏并建议升 major。

| 项 | 变更 |
| --- | --- |
| 注解不再吃掉成员 | 新增 `stripLeadingAnnotations()`：`@JvmStatic fun make() = Api()` 写在同一行时，旧代码在**带注解的原始行**上跑 `KT_FUN`，匹配不上就把整个成员静默丢掉（`extractJava` 没这问题，它先剥注解）。现在成员解析与类型声明两处都先剥注解，并把注解名收集下来 |
| 表达式体返回类型 | 新增 `inferExpressionType()` / `inferBodyType()`：`fun name() = "x"` 读出 `String`，`= 3` → `Int`、`= 3L` → `Long`、`= 1.5` → `Double`、`= 1.5f` → `Float`、`= true` → `Boolean`、`= 'c'` → `Char`、三引号字符串 → `String`、`= Foo(...)` → `Foo`（**跨行**也算）。`when` / `if` / `listOf(...)` / 链式调用 / 名字引用一律留空，不猜 |
| `typealias` | 新增 `collectTypeAliases()`：文件级预扫 + 链式解析（最多 8 跳，环状停在闭环处），返回类型与参数类型都换成别名指向的真类型；别名本身不产出类型 |
| `@JvmStatic` 桥接 | 新增 `bridgeStaticMember()`：companion 里的 `@JvmStatic` 成员、`const val`、`@JvmField` 属性在**外层类型**上补一个 `static` 副本（可见性取成员与 companion 的较窄者，`private companion` 不补）。这就是 Java `public static Api create()` 改写成 Kotlin 后不再报 `removed` 的原因 |
| 跨语言类型归一 | 新增 `comparableType()` / `typesDiffer()`（`apisurface.ts` 导出，`apicompat.ts` 与 `semver.ts` 共用）：`int/Integer↔Int`、`long/Long`、`short/Short`、`byte/Byte`、`char/Character↔Char`、`float/Float`、`double/Double`、`boolean/Boolean`、`void/Void↔Unit`、`Any↔Object`，并去掉结尾 `?`；**空类型不参与比较**（未知 ≠ 已知） |
| 函数类型不再断箭头 | `rawType()` 原来把 depth 0 的 `>` 也当泛型闭合吞掉，`(Int) -> String` 会变成 `(Int) - String`；现在只在 depth > 0 时当闭合，depth 0 保留 |
| 报告与契约文案 | `api-compat` 的 notes 增两条（Kotlin 读到了什么、空类型不比较、顶层函数不读）；`forward` 工具的 BOUNDARIES 补一句同一口径；README §2 / §10 与 `docs/FULL-SOURCE.md` 同步 |
| 计数 | 工具 7 不变 · 模式 **105 不变** · 配置 39 不变 · 测试 **711 → 748**（新增 `test/features-v180.mjs` 37 项） |

### 没有新增 finding 码

破坏性判定仍走 `API_RETURN_CHANGED` / `API_FIELD_TYPE_CHANGED` / `API_MEMBER_REMOVED` 等既有码；本次只是让它们**少报**假阳性，没有新增、改名或删除任何码。

### 兼容性与边界（写进 README §10）

- 注解只看声明所在的那几行；隔空行或带复杂参数的注解只取名字，参数忽略。
- 表达式体只认唯一答案的字面量与构造调用形状；`when` / `if` / `listOf` / 链式调用 / 名字引用留空，**不猜**。
- `typealias` 只在**文件内**解析：跨文件、跨模块、依赖库里的别名解析不出，成员类型保留别名本身；链最多 8 跳。
- `@JvmStatic` 桥接只覆盖 companion；`object` 自己的成员、顶层函数、非 companion 处的 `@JvmStatic` 都不补。
- 顶层函数（含顶层扩展函数）不读：没有类承载，公开面里无处安放。
- 类型归一是一张固定表；泛型参数仍被拍平，`List<String>` 与 `List<Int>` 依旧不可区分。
- 认不出的类型留空且**不参与比较**，所以真正落在读不出那一侧的类型改动会被漏报——`api-compat` 仍是**保守的破坏清单**（漏报可能，误报较少）。

### 测试

新增 `test/features-v180.mjs` 37 项：注解（同行/上一行/companion 桥接/`const val`/`@JvmField`/可见性/无桥接）/ 表达式体 11 项（含跨行构造调用、链式调用留空、`when` 留空、声明类型优先）/ `typealias` 5 项（返回、参数、链、环、不产出类型）/ 跨语言比较 11 项（等价改写不破坏、真改动仍破坏、`Int`↔`int`、桥接成员的改动仍报、未知不比、函数类型箭头、notes 文案）。

全量 `npm test`：**748 checks, 0 failed**（19 个套件全绿，`features-v10` / `features-v11` / `features-v170` 里既有的 breaking 断言未受影响）。

## [1.7.0] — 2026-11-28

### 源码解析打破单行限制（Java 跨行签名 + Kotlin 工程）+ 两个新模式 + refactor autofix（全部向后兼容）

四件独立的事一起交付：解析器能读跨行 Java 签名与 Kotlin 工程；`mc_mod_audit` 多一个 `license-audit`；`mc_mod_workspace` 多一个 `pipeline`；`refactor-patch` 多一个可选 `patchMode: "autofix"`。工具名、模式名、既有参数名、错误码、既有 finding 码一个都没改，新增参数与字段全部可选，不传时行为与 v1.6.0 一致。

| 项 | 变更 |
| --- | --- |
| Java 跨行签名 | `apisurface.ts` 原来一行一个成员，`public int compute(` 后面几行参数会被整条丢掉；新增 `joinSignature()` + `parenBalance()`，按圆括号/泛型层级把后续行接到括号平衡为止（最多 40 行），多行方法/构造器签名与 `enum` 常量声明（`RED,` / `GREEN(1, 2)`）都可读 |
| Kotlin 公开面 | 新增 `parseKotlinMember()` / `kotlinParamsOf()` / `kotlinVisibilityOf()` 与 `extractKotlin()`：认 `class` / `object` / `interface` / `enum class` / `fun` / `val` / `var` 与可见性（默认 public，识别 private / internal / protected）；`projectSources` 同时收 `src/main/kotlin/**/*.kt` 并标 `language` |
| Kotlin 注册与配置 | `registry.ts` 认 `val BLOCKS: DeferredRegister<T> = DeferredRegister.create(...)` 与 `val X by DeferredRegister.create(...)`（新增 `KT_DECLARATION` 与 `declaredFieldBefore()`）；`drift.ts` 的 `walkFiles` 也收 `.kt`（Kotlin 用同一套 ForgeConfigSpec / ModConfigSpec builder，文本正则原样适用） |
| `license-audit`（audit 25 → 26） | 新文件 `src/audit/license.ts`：只读元数据与许可文本（`fabric.mod.json` / `mods.toml` / `neoforge.mods.toml` 的 `license`，归档内 `LICENSE*` / `COPYING*` / `UNLICENSE*` / `COPYRIGHT*`，单文件上限 96 KiB），主 jar 与每个 JiJ payload 分别判定，出兼容矩阵；不反编译、不读 class |
| `pipeline`（workspace 5 → 6） | 新文件 `src/workspace/pipeline.ts`：`preset: "audit-full"` 跑 preflight → obfuscation-pipeline → risk-report → license-audit，`preset: "release-full"` 跑 dependency-check → recipe-audit → cross-platform-precheck → release-check；各阶段走同一套解析器与 runner，合并成一份总览（分阶段 highlights + 带 `[stage]` 前缀的 findings）并自动挂进当前工作区 `reports` |
| `refactor-patch` autofix | 新增可选 `patchMode: "comment" \| "autofix"`（默认 `comment`，与 v0.12.0 完全一致）。`autofix` 对能由源码行本身决定的重写生成真 `-`/`+` hunk：`new ResourceLocation(ns, path)` → `ResourceLocation.fromNamespaceAndPath(ns, path)`、`getOrCreateTag()` → `getOrDefault(DataComponents.CUSTOM_DATA, CustomData.EMPTY).copyTag()`；其余仍降级成 `// TODO(refactor):` 注释，仍只写 patch 文件、不原地改源码 |
| 计数 | 工具 7 · 模式 **103 → 105**（audit 26 / forward 24 / workspace 6 / toolkit 15 / author 1 / bridge 6 / 其余不变）· 配置 39 不变 · 测试 **697 → 711** |

### 新增 finding 码（新增，未改名未删除）

- `LICENSE_AUDIT`（info）：许可证审计总览，message 带上主模组许可与 payload 条数。
- `LICENSE_UNKNOWN`（warning）：主模组没有可识别许可，或某个 payload 识别不出（`custom` / `unknown` / 无许可）。
- `LICENSE_ARR_EMBEDDED`（error）：把一个 All Rights Reserved / proprietary 的 payload 打进自己的包（带 `sourceJar`）。
- `LICENSE_CONFLICT`（error）：传染性冲突——payload 是 strong copyleft 而主模组不是（例如 MIT 主体内嵌 GPL 子包）。
- `LICENSE_REVIEW`（info）：弱传染（LGPL / MPL）需要人读一遍，不算错误。
- `LICENSE_ATTRIBUTION`（info）：宽松许可的 payload 落在闭源包里，需要保留声明。
- `PIPELINE_STAGE_FAILED`（error）：流水线某阶段抛错，记下 `code: message`，其余阶段继续。
- `PIPELINE_TARGET_MISSING`（error）：`audit-full` 没给 `jarPath`、`release-full` 没给 `root`。
- `PATCH_AUTOFIXED`（info）/ `PATCH_AUTOFIX_EMPTY`（info）：本轮改写了 N 行 / 开了 autofix 但一行都没匹配上。

### 兼容性与边界（写进 README §10）

- `license-audit` 的判定来自一张策略表（proprietary → no；strong copyleft 进非 strong → no；双方 strong → review；weak → review；unknown → unknown），**不是法律意见**，也不校验 `LICENSE` 正文与声明的版本是否真的一致。
- `pipeline` 不新增任何能力，只是把已有模式按固定顺序跑一遍；`audit-full` 走审计闸门（要 `iOwnTheRights: true`，否则 `E_OWNERSHIP_NOT_CONFIRMED`），`release-full` 只要 `root`。dry-run 时报告照样生成，只是不落盘。
- `refactor autofix` 只处理「这一行本身就能判定」的重写；需要配 import 或跨行改造的仍只插 TODO。生成的 patch 是建议，不自动应用。
- Kotlin 解析仍是轻量文本解析：注解丢弃、泛型拍平、表达式体（`fun x() = ...`）的返回类型取自源码文本，不解析 Kotlin 语法树。

### 测试

- 新增 `test/features-v170.mjs` 14 项：跨行签名合成一个成员 / api-compat 把被删的多行方法报 breaking / Kotlin `class`+`object`+`fun`+`val` 且 private 不外泄 / semver 把 Kotlin 成员新增判 minor / mkdocs 为 Kotlin 包写页 / `registry-graph` 读 Kotlin `DeferredRegister` / `config-drift` 读 Kotlin `define`·`defineInRange` / license-audit 的 GPL 冲突与 ARR payload 与 LICENSE 正文回退 / pipeline 端到端串联与工作区落盘 / 无 `iOwnTheRights` 被闸门拦住 / refactor autofix 真 `-`/`+` / 默认 `comment` 模式不出现 autofix 行。
- 计数断言同步：`features-v9` / `features-v10` / `features-v11` / `features-v12` 的 audit 25 → 26、workspace 5 → 6（`features-v12` 另有 Set 去重断言同步）。

### 踩过的坑（写进 procedures/inbox）

- 往模板字符串里嵌反引号（`` lines.push(`${'- '}...`) `` 那种写法）会把字符串提前截断，报错点落在后面几十行；改回字符串拼接才过。
- 探针里的 `workspace create` 要求 `root` 目录**已存在**（用 `/tmp/xxx` 这种临时路径会报 `root missing`），要么先建目录，要么换成真实工程路径。
## [1.6.0] — 2026-11-28

### 追踪跨模组（第二刀）：**`mixin-trace` 连 partner jar 自己的 mixin 钩子也一起走**（无破坏性接口变更）

v1.4.0 让 `mixin-trace` 吃 `compareJarPath`，但只把另一半的**类**并进索引——它的 mixin 从不参与。于是「addon 把钩子写在另一半、被审计 jar 只有目标类」这种组合里，报告是空的（0 injection chain），最需要看链路的场景恰好没有链路。本轮让两侧用 `mixin-conflict` 的同一个收集器读；工具名、模式名、参数名、错误码、既有 finding 码一个都没改，不传 `compareJarPath` 时行为与 1.5.0 一致。

| 项 | 变更 |
| --- | --- |
| 收集器复用 | `mixin-conflict.ts` 导出 `JarMixins` / `MixinCollectOptions` / `collectJarMixins(archive, jar, options)`；`mixin-conflict` 自己的两处调用也换成它——两个模式对「什么算钩子」只剩一套判定 |
| 两侧钩子合并 | partner 的 `hooks` 与本 jar 的 hooks 一起追踪；注入节点标 `(partner jar)`，`TRACE_CHAIN` 前缀 `[partner]`，`data.chains[].from` 为 `primary` / `partner` |
| 重复声明去重 | 按「类名 / kind / target / 成员」去重，同名钩子只追一次；跳过条数写进 `MIXIN_TRACE_PARTNER_HOOKS` 的说明或单列一条 note |
| 读不出不影响 | partner 归档能扫、mixin 读不了 → `MIXIN_TRACE_PARTNER_MIXINS_UNREADABLE`（warning），类索引照旧合并，只是没有它的钩子 |
| 没有配置的口径 | 只有两侧合计 0 才报 `TRACE_NO_MIXIN_CONFIG`（partner 存在时文案 `neither jar declares a mixin configuration`） |
| 报告 | `data.partner` 增 `hooks` / `mixins` / `configs`（保留 `jar` / `classes` / `calls`）；summary 追加 `N hook(s) from it`；Chains 表首列带 `[partner] ` 前缀 |

### 新增 finding 码（新增，未改名未删除）

- `MIXIN_TRACE_PARTNER_HOOKS`（info）：partner jar 声明的钩子也进了追踪，message 里带条数。
- `MIXIN_TRACE_PARTNER_MIXINS_UNREADABLE`（warning）：partner 归档的 mixin 读不了，只有它的类被走查。

### 文档与脚本（不影响接口与计数）

- `scripts/gen-full-source.mjs` 现在顺带核对 `docs/reports/README.md` 与 `docs/reports/` 是否一一对应：目录里有报告却没进表格、表格里的链接指向不存在的文件，`--check` 都会 exit 1 并逐条点名；普通运行只告警，不阻塞重生成。起因是这份索引靠手工维护，而 `docs/` 被生成器整目录排除，缺一行没有任何检查会碰它。
- `docs/reports/README.md` 的 checks 链补到 v1.6.0（… → 687 → 689 → 691 → 695 → 697），并写清「1.2.0 之后没有新报告时这条链怎么用」。
- `procedures/` 新增两张卡：「TS 文案里插撇号报一串 TS1005」「等长修改被 git stat cache 当成没改」，inbox 里对应条目已转出。
- 维护记录不再逐日切文件：`docs/maintenance/2026-11-27.md` 与 `2026-11-28.md` 合并成 `docs/maintenance/2026-11-27-to-2026-11-28.md`（两天的内容本是一个连续窗口，v1.2.0 的「下一轮重点」逐条被 v1.3.0–v1.6.0 接下）。原文各部分按轮次保留，只改标题层级、补完成状态、把两处「下一轮重点」并到文末。

### 计数

- 工具 7 · 模式 **103** 不变 · 配置 **39** 不变。
- 测试：**695 → 697 checks**（`features-v110` 44 → 46 项：新增「partner 自己的钩子被追踪」与「partner 没有 mixin 配置就不贡献钩子」两条；夹具从 `demo-mixins.jar` 条目现场拼成 host / addon 一对）。

## [1.5.0] — 2026-11-28

### 补齐药水效果的真实检查点：**`recipe-audit` 现在读行为数据驱动药水里的效果 id**（只加读取，接口不变）

v1.3.0 把快照扩到七类时，`potion_effect` 是唯一没有检查点的一类：本模式当时读的文件（配方 JSON、四类标签文件夹）里不会出现效果 id，所以它只进快照与覆盖行。1.21.2 起药水是数据驱动的——效果写在 `data/<namespace>/potion/*.json` 里——于是这一类终于有了可以核对的地方。工具名、模式名、参数名、错误码、既有 finding 码一个都没改，不给 `vanillaIdsPath` 时行为与 1.4.0 一致。

| 项 | 变更 |
| --- | --- |
| 读哪些文件 | `src/main/resources/data/<namespace>/potion/*.json`，与配方同一次遍历 |
| 只读 id，不验形状 | 只认三类键：`id`（列表写法）、`effect` / `hidden_effect`（旧写法）。文件其余字符串（`name`、模型路径等）不会被当成注册名，字段结构也不校验——形状属于目标版本 |
| 对什么比 | 只比 `minecraft:` 的效果 id，比快照里的 `potion_effect` 一类；本模组自己注册的效果 id 不拿去和原版比；同一条 id 只报一次 |
| 没查 ≠ 没问题 | 无快照或快照缺 `potion_effect` 时，效果 id 计入 `RECIPE_VANILLA_UNCHECKED` 的条数（文案明写 `potion effect id(s)`），`unknownEffects` 保持 0 |
| 报告 | `data.vanilla.potionFiles` / `effectReferences` / `unknownEffects`；`Potions` 表（文件 / 效果 id / 未知数）与 `Potions` highlight；summary 出现 `N potion file(s) / M effect id(s)` |
| 坏文件 | 药水 JSON 写坏报 `RECIPE_UNPARSEABLE`（`file` 指向药水文件），**不**被算进 recipe 计数 |

### 新增 finding 码（新增，未改名未删除）

- `RECIPE_UNKNOWN_VANILLA_EFFECT`（warning）：药水文件里的 `minecraft:` 效果 id 不在快照的 `potion_effect` 名单里。

### 计数

- 工具 7 · 模式 **103** 不变 · 配置 **39** 不变。
- 测试：**691 → 695 checks**（`features-v110` 40 → 44 项：新增 `[5c] potion effect ids` 四条——只读效果 id 且不误判、坏药水文件不计入配方数、无快照计入未查、快照缺该类仍算未查）。

## [1.4.0] — 2026-11-28

### 追踪跨模组：**`mixin-trace` 也吃 `compareJarPath`，两个 jar 的 refmap 并成一张表**（无破坏性接口变更）

交接文档「可选的下一步」第一条：`mixin-trace` 只看一个 jar，`mergeRefmaps()` 只有 `mixin-conflict` 在用。于是最常见的组合——addon 的 mixin 注入核心模组的类——链路走到 jar 边界就断成 external，refmap 也只认自己那一份拼写。本轮让 `mixin-trace` 复用 `mergeRefmaps()` 并把 `compareJarPath` 接进来；工具名、模式名、参数名、错误码、既有 finding 码一个都没改，不传 `compareJarPath` 时行为与 1.3.0 一致。

| 项 | 变更 |
| --- | --- |
| refmap 合并 | 两侧各自的 `*.refmap.json` 先 `mergeRefmaps()` 成一张等价类表，再用它归一目标类名与成员名——a 说 `tick`、b 说 `method_5773` 现在能相遇；生效时发 `MIXIN_TRACE_REMAP_MERGED`，`data.refmapMerged = { tables, crossLinked, pairs }` |
| 跨 jar 类索引 | `compareJarPath` 指向的 jar 也扫进来（同一 `maxClasses` / `maxClassBytes` 上限），两个 jar 的类合进一张索引；同名类以被审计的那个 jar 为准，partner 侧只补空缺 |
| 边标签 | 调用 partner jar 里的类不再标 `leaves the jar`，改标 `calls (partner jar)`，节点名后缀 `(partner jar)`；`leaves the jar` 恢复本义「两个 jar 之外」 |
| 目标位置 | 目标类只在 partner 里时节点标 `(in the partner jar)`，不再误标 `(not in this jar)` |
| 报告 | `data.partner = { jar, classes, calls }`；summary 追加「N call(s) into the partner jar」；partner 无可扫类时留一条 note 说明只合并了 refmap |
| 读不到 partner | `MIXIN_TRACE_COMPARE_UNREADABLE`（warning）后继续用单 jar 追踪，不中断 |
| 范围 | 只是把第二个 jar 的类并进索引，不解包原版、不合并权限；partner 归档在成功与异常路径都会关闭 |

### 新增 finding 码（新增，未改名未删除）

- `MIXIN_TRACE_REMAP_MERGED`（info）：两张 refmap 表被合成一张，附 pair 数与跨 jar 重拼写的名字数。
- `MIXIN_TRACE_COMPARE_UNREADABLE`（warning）：`compareJarPath` 打不开（例如指到目录），追踪退回单 jar。

### 计数

- 工具 7 · 模式 **103** 不变 · 配置 **39** 不变。
- 测试：**689 → 691 checks**（`features-v110` 38 → 40 项：新增「目标在另一个 jar 时只标缺失」与「给 partner 后走进去并把 refmap 合并」两条）。

### 文档：复核 `docs/reports/` 六份追溯报告（仅文档，无代码变更）

交接文档「可选的下一步」第二条：v0.10.0–v1.1.0 那六份报告是事后依据 CHANGELOG 整理的，数字是否站得住需要回看一遍。已在两个可复现的历史点重跑，并修掉 4 处口径错误。

| 项 | 结果 |
| --- | --- |
| v1.1.0 复现 | tag `v1.1.0` 的 worktree：17 套件 **675 / 0** 逐套件复现；`gen-full-source --check` 打印 `current (184 files / 55959 lines)`，与报告一致 |
| v1.0.1 复现 | `d6f9392` 的 worktree：15 套件 **637 / 0**（`regressions-v100` 47 项） |
| v0.10.0–v1.0.0 | 早于 git 首次纳管（历史起点就是 v1.0.1 快照），**无法重跑**；改为逐项对齐 CHANGELOG 分解式：498 / 540 / 590 = 540 + 50 / 614 = 540 + 50 + 24 |
| 修错一 | 0.12.0 报告的模式数拆分写错方向：应为 forward 15 → 23、workspace 3 → 5 |
| 修错二 | 0.12.0 报告把 242 与 277 的差额归给「漏加 load」，实际维护记录 §3 的 242 是「v6–v12 求和 252 − 10 重复计」且未加 load；那 10 项「重复计」并不存在，逐项加总就是 252 + 25 = 277 |
| 修错三 | 1.0.0 报告的夹具行含混（「新增 demo-encoded 之前的既有集合」）：本轮无新增夹具，`demo-encoded.jar` 与 `demo-nested.jar` 是 v1.0.1 才加的 |
| 修错四 | 1.1.0 报告写 `recipe-audit` 有 12 个 finding 码：实际 11 个 `RECIPE_*`，§5 的 14 个新码还含 2 个 `NESTED_JAR_*` 与 `MIXIN_REMAP_APPLIED` |
| 索引 | 新建 `docs/reports/README.md`：13 份报告一览（含复核状态列）、checks 链 236 → 691、重跑方法与两个易错点（`spawn java` 被拦导致 0.12.0 只有 277、Windows 上建 junction 才行） |

计数不变：工具 7 · 模式 **103** · 配置 **39** · 测试 **691**。

## [1.3.0] — 2026-11-27

### 快照扩容：**vanilla 快照 4 类 → 7 类，标签文件里的 id 也核对**（无破坏性接口变更）

交接文档「可选的下一步」第一条：`recipe-audit` 的 vanilla 快照只覆盖物品 / 方块 / 标签 / 配方类型，实体、附魔、药水效果仍属未核对。本轮把 `VANILLA_KINDS` 扩到七类，并为其中两类找到真实检查点——项目自己的标签文件。工具名、模式名、参数名、错误码、既有 finding 码一个都没改，快照文件名与 `vanillaIdsPath` 用法不变，**旧快照仍可读**（缺的类目照旧算「未覆盖」）。

| 项 | 变更 |
| --- | --- |
| 快照七类 | `VanillaKind` 新增 `entity` / `enchantment` / `potion_effect`，快照文件新增 `entities` / `enchantments` / `potion_effects`；三类同样只从 `assets/minecraft/lang/en_us.json` 的 `entity.minecraft.*` / `enchantment.minecraft.*` / `effect.minecraft.*` 读出 |
| 后缀标签过滤 | 语言文件挂在同一前缀下的标签名（`entity.minecraft.villager.farmer`、`enchantment.minecraft.sharpness.desc`、`item.minecraft.tipped_arrow.effect.poison`）不是注册名，按「注册名只含小写字母 / 数字 / 下划线」过滤，不混进名单 |
| 标签条目核对 | 扫描器现在读 `data/<ns>/tags/{item,items,block,blocks,entity_type,entity_types,enchantment,enchantments}/**` 的 `values`（字符串与 `{id, required}` 两种写法），`minecraft:` 条目对同类名单核对，新 finding `RECIPE_UNKNOWN_VANILLA_TAG_ENTRY`；`#other:tag` 是标签引用，跳过 |
| 药水效果 | 只随快照携带并出现在覆盖行：本模式读的文件类型里没有效果 id 的入口，据此报 finding 会是凭空的 |
| 生效条件 | 以上检查只在传入 `vanillaIdsPath` 时出现；不给快照的老用法行为不变 |

### 新增 finding 码（新增，未改名未删除）

- `RECIPE_UNKNOWN_VANILLA_TAG_ENTRY`（warning）：标签文件里列出的 `minecraft:` 条目不在快照的同类名单中。

### 计数

- 工具 7 · 模式 **103** 不变 · 配置 **39** 不变。
- 测试：**687 → 689 checks**（`features-v110` 36 → 38 项）。

## [1.2.0] — 2026-11-27

### 收尾轮：**7 项遗留问题全部落地，无破坏性接口变更**

v1.1.0 交接文档列出的 7 条待办按序做完：补历史测试报告、全库行尾统一、跨 jar refmap 合并、`recipe-audit` 原版 id 快照、`batchAction: "recover"` 自动起 worker、JiJ 与任务缓存交互验证、版权提示可配置。工具名、模式名、既有参数名、错误码、finding 码一个都没改，新增参数 `vanillaIdsPath` / 配置项 `copyrightNotice` 全为可选。详细记录见 `docs/maintenance/2026-11-27-to-2026-11-28.md`。

| 项 | 变更 |
| --- | --- |
| 一、历史测试报告 | `docs/reports/` 补 6 份（v0.10.0 / v0.11.0 / v0.12.0 / v1.0.0 / v1.0.1 / v1.1.0），每份照既有六段式，并注明「追溯整理、无法在 v1.1.0 重跑」 |
| 二、行尾统一 | 58 个受控文本文件由 CRLF 转 LF，新增 `.gitattributes`（`* text=auto eol=lf` + 二进制白名单，vendor 下 jar 有 sha256 清单不得被当文本改写） |
| 三、跨 jar refmap | `src/core/refmap.ts` 新增 `mergeRefmaps()`（并查集合并两张表的类名/成员名等价类）；`mixin-conflict` 两侧改用同一张合并表重算键，新 finding `MIXIN_REMAP_MERGED`，跨 jar 冲突的 severity 改为 error |
| 四、原版 id 快照 | 新增 `src/forward/vanilla-ids.ts` + `scripts/gen-vanilla-ids.mjs`；`recipe-audit` 新增可选参数 `vanillaIdsPath`，核对 `minecraft:` 物品/方块/标签/配方类型，新 finding 码 7 个（见下） |
| 五、批处理 recover | `recoverBatch()` 接受 `executor`，重置队列后直接重新挂上 worker（`BatchRecovery.started` / `reason` 说明结果），不再需要第二次 `mode: "batch"` |
| 六、JiJ × 缓存 | 不需要改代码：JiJ 步骤在 `executeDecompileCore` 之外，父 jar 命中缓存后 payload 仍会跑、且各有自己的缓存条目。新增 `test/features-v110.mjs` 的 `[2b]` 段把这条行为钉住 |
| 七、版权提示可配 | `src/copyright.ts` 拆出 `DEFAULT_COPYRIGHT_NOTICE` + 可变的 `COPYRIGHT_NOTICE`（ESM 活绑定，40+ 调用点不改）+ `setCopyrightNotice()` / `currentCopyrightNotice()`；配置项 `copyrightNotice`（默认 `""` = 内建文本），`apply()` 在注册任何工具前生效 |

### 新增 finding 码（全部为新增，未改名未删除）

- refmap 合并：`MIXIN_REMAP_MERGED`（info）。
- vanilla 快照：`RECIPE_UNKNOWN_VANILLA_ID` / `RECIPE_UNKNOWN_VANILLA_TAG` / `RECIPE_UNKNOWN_VANILLA_TYPE`（warning）、`RECIPE_VANILLA_UNCHECKED` / `RECIPE_VANILLA_COVERAGE` / `RECIPE_VANILLA_SNAPSHOT_STALE` / `RECIPE_VANILLA_SNAPSHOT_UNREADABLE`（info/warning）。

### 计数

- 工具 7 · 模式 **103**（audit 25 / forward 24 / workspace 5 / toolkit 15 / authoring 4 / bridge 6 / decompile 24）· 配置 **39**（新增 `copyrightNotice`）。
- 测试：**675 → 687 checks**（`features-v110` 24 → 36 项）。

## [1.1.0] — 2026-11-26

### 功能升级轮：**新增 1 个模式（102 → 103），无破坏性接口变更**

四项任务全部落地：JiJ 嵌套 jar 联合分析、Mixin refmap 归一、`recipe-audit` 新模式、运维健壮性（日志轮转 / vendor 清单 / 批处理 recover）。工具名、模式名、既有参数名、错误码、finding 码一个都没改，新增字段全部可选，`required` 约束不变——**升级不需要改调用方式**。详细记录见 `docs/maintenance/2026-11-26-v110.md`。

| 任务 | 变更 |
| --- | --- |
| 一、JiJ | `decompile_mc_mod_jar` 与 `mc_mod_audit` 新增可选 `includeNestedJars`（默认 false）+ `nestedJarFilter`（glob）；`META-INF/jars/*.jar` 与 `META-INF/jarjar/*.jar` 解到受控 scratch 目录后逐个分析，结果按 payload 汇总，审计 finding 带 `sourceJar`；关闭时 v1.0.1 的手动提示原样保留 |
| 二、refmap + 配方 | `mixin-conflict` / `mixin-trace` 在比对 `@Inject` / `@Redirect` / `@Overwrite` 目标前用 refmap 把混淆名归一，并报 `MIXIN_REMAP_APPLIED`；新增第 103 个模式 `mc_mod_forward` · `recipe-audit`（扫 `data/*/recipe(s)/`，查 1.20.5+ 的 `result.item` 未迁移、未知 tag/物品 id、1.21 目录单复数，输出合成链 Mermaid） |
| 三、运维 | 合规日志按新配置 `auditLogMaxMb`（默认 10 MB，1–1024）轮转并保留 5 代；`vendor/manifest.json` 记录 4 个反编译器 jar 的版本与 SHA-256，`scripts/check-vendor.mjs`（`npm run vendor-check`）做完整性核对；`batch-control` 新增 `batchAction: "recover"` |
| 四、测试与文档 | 新增 `test/features-v110.mjs`（24 项）与 `test/regressions-v110.mjs`（14 项，把 `procedures/` 里踩过的坑钉成断言）；模式数断言 102 → 103、forward 23 → 24；全量 **675 checks, 0 failed**；`tsc --noEmit` exit 0 |

### 顺带修掉的两个真实 BUG

- **`mixin-trace` 把 jar 内的目标误判为「不在这个 jar 里」**：`vanillaInJar` 拿点号形式的 `internalName` 和斜杠形式的 `targetClass` 比较，永不相等，于是任何 jar 内目标都会被标 `(not in this jar)` 且 `deepest` 恒 0。改为同时比较 `entry.internalName` 与 `entry.name`，并在目标位于本 jar 时真的往下走一跳。
- **`recipe-audit` 的 `parseJsonLoose` 用法**：该函数在解析失败时**抛异常**而不是返回 `undefined`，直接解构会让一份坏 JSON 中断整轮审计；现在每个配方文件单独 `try/catch`，坏文件报 `RECIPE_UNPARSEABLE`。

### 计数

- 工具 7 · 模式 **103**（audit 25 / forward **24** / workspace 5 / toolkit 15 / authoring 4 / bridge 6 / decompile 24）· 配置 **38**（新增 `auditLogMaxMb`）。
- 新增 finding 码：`NESTED_JAR_WARNING`、`NESTED_JARS_FAILED`、`MIXIN_REMAP_APPLIED`、`RECIPE_NONE_FOUND`、`RECIPE_DEPRECATED_RESULT_ITEM`、`RECIPE_RESULT_ID_UNSUPPORTED`、`RECIPE_LEGACY_FOLDER`、`RECIPE_UNKNOWN_ID`、`RECIPE_UNKNOWN_TAG`、`RECIPE_UNPARSEABLE`、`RECIPE_REGISTRY_UNSCANNED`、`RECIPE_CLEAN`、`RECIPE_ID_COLLISION`、`RECIPE_LOADER_MISMATCH`。
## [1.0.1] — 2026-11-24

### 维护轮：**无新增功能、无新增模式、无破坏性接口变更**

第二次全量维护巡检（`docs/maintenance/checklist.md` §1–§17）。工具数 7、模式数 102、配置项 37、system prompt section order 115–121 全部不变；错误码只沿用不新增（`E_CANCELLED` 早已存在，本轮只是让更多路径用它），参数名不变。**升级无需改调用方式**。这一轮的主要价值来自「拿真实开源模组跑」，四个真实 jar（AppleSkin 47KB / Mod Menu 721KB / JEI 6.6MB / Create 19.2MB）把三个测试固件测不出的假象全部暴露了出来。

### 修复（按严重度）

| 级别 | 缺陷 | 影响 | 修复 |
| --- | --- | --- | --- |
| 高 | 8 个深度模式（`interpret` / `semantic-rules` / `taint-flow` / `flatten-recover` / `reachability` / `bytecode-rules` / `encrypted-constants` / `dataflow`）在真实 jar 上**全部崩溃** | 报 `Cannot read properties of undefined (reading 'replace')`，任何真实模组的深挖都不可用；自造固件（无空洞常量池）永远测不出来 | `src/core/code-reader.ts` 的 `readPool` 用 `new Array(count)` 建数组，`resolvePool` 的 `.map()` **跳过空洞**，于是 `pool.utf8[i]` 是 `undefined`。改为 `new Array(count).fill(undefined)`；`src/core/bytecode.ts` 的 `constantComment` 补越界保护与逐槽 `undefined` 判断 |
| 高 | `strings` 模式把**普通代码**判成加密 | AppleSkin / Mod Menu 报 `STRINGS_ENCRYPTED`（0 个解密器却有 11 / 4 个「加密字面量」），JEI 报 8 个 `STRING_DECRYPTOR`（`unquote`、`sanitizePath`、`bytesRefToString`）。任何带长驼峰标识符或文档字符串的正常 jar 都会被误判 | 判定从「16 位字母数字就当 base64」换成 `looksEncodedBlob()`（≥20 字符、无空白、`%4==0`、大小写与数字配比、熵 ≥4）；解密器判定从「static + String→String + 类里碰过 String」换成「名字命中 `decrypt`/`decode`/`deobf`/`unxor`… 或类里真的 import 了 `javax/crypto`、`MessageDigest`、`Base64`、`BigInteger` 且方法名 ≤3 字符」；SHA/MD5 摘要单独归 `kind: "hash"`，不计入加密证据 |
| 中 | `reachability` 把**长度守卫**报成不透明谓词 | 任何 `value.length() >= 2` 这类守卫都会得到 `OPAQUE_PREDICATE`，混淆判定噪声化 | 新增 `isOpaqueBranch()`：`if_icmp*` 要求**两个**操作数都是常量（旧逻辑只看前一个），`if_acmp*` / `ifnull` / `ifnonnull` 一律不算 |
| 中 | 取消（AbortSignal）语义不一致 | 6 个深模式与 `semantic-rules` / `mixin-trace` 被取消时**返回一份看起来干净的报告**（部分类集），把「没扫完」伪装成「没发现问题」 | `src/core/errors.ts` 新增 `throwIfAborted()`，`runAudit` 入口、`withScan`、全部深模式与两个顶层模式统一抛 `E_CANCELLED`；11 个模式实测 0ms 抛错 |
| 中 | 缓存键漏掉挂载的 classpath | 自动挂载 vanilla jar 或改 `extraLibs`、`exclude` 后仍命中旧条目，拿到按另一套 classpath 反编译的结果 | `CacheKeyParts` 增 `extraLibs`，`taskCacheKey` 把它排序后进 canonical JSON |
| 中 | 只有嵌套 jar 的打包 jar（JiJ）报告 0 类且无解释 | 用户以为工具坏了（Fabric API 这类 jar 的类全在 `META-INF/jars/` 里） | `buildInspectNextSteps` 增一条：`No top-level classes: N nested jar(s) hold them (…). Extract one and run the tool on that file.` |
| 低 | `src/audit/run.ts` 的 `withScan` 里 `return noteTruncation(...)` 后还有一行 `return report` | 死代码，读起来像两条不同路径 | 合并成一行 |

### 测试

- 全量：`npm test` → **637 checks, 0 failed**（37 + 92 + 70 + 42 + 48 + 28 + 32 + 29 + 41 + 31 + 41 + 50 + **47** + 24 + 25；上一轮 614，`regressions-v100` 由 24 增至 47）。
- 新增 23 项回归（`test/regressions-v100.mjs` §8、§9）：
  - 常量池：数组必须稠密、class 槽必须是空串、Integer 常量按索引渲染、列表里不出现 `// undefined`；
  - 字符串启发式：可读配置文本与 SHA-1 摘要不算加密证据、普通 String 工具方法不算解密器、真实编码 blob 仍被报出来并归类为 `base64`；
  - 谓词：长度守卫不算不透明谓词、`reachability` 仍能给出 `REACHABILITY_CLEAN`，外加 `isOpaqueBranch` 四条真值表；
  - JiJ：只有嵌套 jar 的 jar 在 `nextSteps` 里得到解释；
  - 缓存与钳制：挂载的 classpath 进缓存键、`exclude` 仍在键内、`extraLibs` 为空与默认键一致、`threads`/`timeout`/`logLines`/缓存上限的钳制。
- 新增固件：`test/fixtures/demo-encoded.jar`（真实 base64 blob + `decode()`）、`test/fixtures/demo-nested.jar`（只含 `inner.jar`）、`demo-deep.jar` 增 `LiteralShapes`（Integer 常量 / 长驼峰标识符 / SHA-1 摘要 / 长度守卫 / lambda）。
- 真实 jar 复测（不进 CI）：AppleSkin / Mod Menu / JEI / Create 的**全部 audit 模式 0 崩溃**；`strings` 三个模组全判 `plaintext`，Create 的唯一命中是 `CreateBuildInfo` 的 40 位 hex（熵 3.57，归 `kind:"hash"`）。
- 性能（JEI 6.6MB / 3669 类，threads 4，maxHeapMb 3072）：冷启动写 2042 个文件 **10.7s**，同 key 命中缓存 **1.8s**（约 5.9×，剩余耗时是拷贝缓存产物而非反编译）。

### 文档与工程

- `docs/FULL-SOURCE.md` 重新生成（`179 files / 53355 行`），并新增 `scripts/gen-full-source.mjs`：上一版文件头还写着 v0.11.0，两轮没更；现在 `node scripts/gen-full-source.mjs --check` 可判过期（生成器同时排除了二进制固件）。
- `docs/maintenance/2026-11-24.md`：本轮五段式记录；`docs/maintenance/checklist.md` 的测试计数由 614 校正为 637，并新增 §18 抽检项（本轮每条修复的一句话验法）与「插件代码热重载」的正确姿势。

### 已知边界（新增两条）

- **插件代码改动不经热重载**：DSH 的 HMR 只覆盖 client 插件 bundle；服务端工具模块在会话开始时就已实例化。改完 `src/` 后必须 `plugin_manager set_plugin` 把 `include:dsh-mc-decompiler` 置 false 再置 true（或重启桌面端），否则工具仍跑旧代码——本轮实测：重新 build 后活体工具的 `nextSteps` 仍是旧文案，toggle 一次后才出现新文案。
- **`strings` 宁可少报**：熵与字符配比都达标的「看起来像密钥」的可读英文（如打包进去的许可证片段）现在不再计入加密证据；反过来，真正由 AES/RC4 逐类加密的 jar 本来就不在静态恢复范围内（见 `E_JAR_PROTECTED` 与 `strong-encryption`）。

## [1.0.0] — 2026-11-20

### 维护轮：**无新增功能、无新增模式、无破坏性接口变更**

v1.0.0 是对 0.12.0 的一次**全量维护巡检**（7 类任务：依赖与 SDK 兼容、全模块回归、稳定性与资源运维、版本适配、架构与配置、规则库/模板/文档、UX）。工具数 7、模式数 102（audit 25 / forward 23 / workspace 5 / toolkit 15 / authoring 4 / bridge 6 / decompile 24）、配置项 37、system prompt section order 115–121 全部不变；错误码只沿用不新增，参数名不变。**升级无需改调用方式**，但下列行为变化请留意。

### 修复（按严重度）

| 级别 | 缺陷 | 影响 | 修复 |
| --- | --- | --- | --- |
| 高 | Vineflower + `outputFormat: "jar"` 从未成功 | `ensureDir` 把 jar 路径建成**目录**，Vineflower 直接抛 `IllegalStateException: Trying to save … as a file but there's a directory there already`，任何"要一个 jar"的用法都失败 | 新增 `prepareJarTarget()`：只建父目录，目标为空目录则清掉、非空目录报 `E_BAD_ARGUMENT` |
| 高 | CFR / Procyon + `outputFormat: "jar"` 从未成功，且报错误导 | 两个后端只写源码目录，旧逻辑先解压再 `rm` 掉暂存目录，最后 `measureOutput` 看不到文件，恒报 `E_DECOMPILE_FAILED "reported success but produced no files"` | 在启动后端**之前**拒绝：`E_BAD_ARGUMENT` + hint 指向 vineflower/fernflower（不新增 zip 打包功能） |
| 高 | `bytecode-rules` 导出的规则文件无法导入 | 基线规则里的裸 `ldc` 步骤过不了 `parseStep` 校验，export→import 必报 `RULES_PROBLEM`；匹配器本身支持裸 `ldc`，是校验器比匹配器严 | 校验器只对裸 `invoke` 记 problem；`ldc` / `branch` / `new` 视为合法 |
| 高 | `jei` / `emi` 模板在 1.20.1 / 1.20.4 生成不可编译代码 | 模板恒用 `ResourceLocation.fromNamespaceAndPath(...)`（1.20.5 才有），旧 target 生成的插件编译不过 | 新增 `resourceLocationExpr(mcVersion, ns, path)`，按 1.20.5 阈值在构造器与工厂之间切换 |
| 中 | `ctx.tools.register(tool, {})` 与 `@deepseek-ai/dsh-tools` 0.1.0-rc.8 的签名不符 | rc.8 的 `register(definition)` 只接受一个参数，7 个工具都多传了一个 `{}` | `src/index.ts` 7 处改为 `register(tool)` |
| 中 | 反编译暂存目录在失败路径泄漏 | `${outputDir}.work-<pid>` 只在成功末尾清理，超时 / 取消 / 后端非零退出都会留下目录 | 主体包进 `try/finally`，失败路径同样清理 |
| 中 | 扫描被 `maxClasses` / `maxClassBytes` 截断却静默 | `truncated` 只置位不计数、不报告，"没发现问题"的结论可能只覆盖半个 jar | `classesSkipped` 累加 + 全模式统一 `SCAN_TRUNCATED` 告警 |
| 中 | `build-matrix` 的 NeoForge 版本是三元链 | 未列出的 MC 版本静默套用最新 loader / 插件版本，产物不可用却无提示 | 改显式表 `NEOFORGE_PLUGIN` / `NEOFORGE_LOADER` + `isNeoForgePinned`，未 pin 的平台报 `MATRIX_UNPINNED_LOADER` |
| 中 | 作者模式与 forward 的数据包目录阈值分叉 | 作者模式按 1.20.5 切单数（`recipe/`），forward 按 1.21；同一 target 两个模块给出不同路径 | 统一为 1.21（`usesSingularDataFolders` + `dataFolder`）；recipe JSON 形状变化的文案保留"1.20.5+" |
| 中 | `src/core/mappings.ts` 两处裸 `JSON.parse` | 代理或门户页返回 HTML 时抛裸 `SyntaxError`，顶层降级成 `E_INTERNAL`，用户看不到"映射文件下坏了" | 统一走 `parseJsonFile()`，报 `E_MAPPINGS_INVALID` + 清缓存 hint |
| 低 | jar 路径上是目录时文案误导 | 一律报 `Output jar already exists`，用户不知道那是个目录 | 区分空目录（清掉重写）/ 非空目录（`E_OUTPUT_EXISTS` + 条目数） |
| 低 | 49 处未使用局部变量 / 参数 / 导入 | 死代码，掩盖真实信号 | `--noUnusedLocals --noUnusedParameters` 归零；共享位别名（`ACC_SUPER/ACC_BRIDGE/ACC_STRICT`）保留并加注释 |
| 低 | `scripts` 缺 `features-v10` 单独入口 | 只能跑整条 `test` 链，无法单跑该套件 | 补 `features-v10` 与 `regressions-v100` 两个入口 |

### 测试

- 新增 `test/regressions-v100.mjs`（24 项）：bytecode 规则 round trip、semantic 规则 round trip、`SCAN_TRUNCATED` 告警与不告警两侧、`resourceLocationExpr` 四版本 + `mcVersionAtLeast`、数据包目录阈值（含 recipe 片段路径）、JEI 在 `forge 1.20.1` 落构造器、`build-matrix` 的 1.21.11 平台用 `21.11.30` 且不报 `MATRIX_UNPINNED_LOADER`。
- 全量：**614 checks, 0 failed**（37 + 92 + 70 + 42 + 48 + 28 + 32 + 29 + 41 + 31 + 41 + 50 + 24 + 24 + 25）。
- 手工探针（不进 CI）：`outputFormat:"jar"` 对 vineflower 成功、对 CFR 报 `E_BAD_ARGUMENT`；损坏 jar 无 `.work-*` 残留；1200 类大 jar（984669B）的 4 个模式 + 解压 + 无残留；空 jar / 非 zip / 缺失 / 目录四种异常输入均为结构化错误。

### 依赖与工具链

- 运行期依赖仍为零；peerDeps 不变（`@deepseek-ai/dsh-tools >=0.1.0-rc.7 <2`、`@deepseek-ai/schemastery ^3.18.1`、`cordis >=4.0.0-rc.8 <5`）。本机实测组合：dsh-tools 0.1.0-rc.8 / cordis 4.0.0-rc.12 / schemastery 3.19.0 / TS 5.7.3 / Node 26.10.0 / Java 25。
- `vendor/` 四个反编译器 jar 无 MANIFEST 版本信息（运行期自报 CFR 0.152、Vineflower 1.12.0），**版本不可审计**——已记入下次维护重点。

### 已知边界（详见 README §10 `v1.0.0 维护轮修正后的边界`）

- `outputFormat: "jar"` 只由 Vineflower / Fernflower 提供。
- 批处理队列重启后不会自己续跑（runner 在内存里）。
- 合规日志只记反编译，且不轮转。

## [0.12.0] — 2026-11-20

### 新增：16 项（深度静态分析 6 + 大型工程化 6 + 双向联动 2 + 体验 2），模式 86 → 102

16 项按「输入是什么」落到三个已有工具：**jar → `mc_mod_audit`**、**工程目录 → `mc_mod_forward`**、**分析状态 → `mc_mod_workspace`**。没有新增工具，工具数与 system prompt section（order 115–121）都不变；新增两个**分组开关** `enableDeepAnalysis`（管 audit 的 6 个深度模式）与 `enableEngineering`（管 forward 的 8 个工程化模式），两者都是二级闸门——关掉时只有对应分组抛错，其余模式不受影响。

| # | 需求 | 工具 · 模式 | 输入 | 产出 |
| --- | --- | --- | --- | --- |
| 1 | 污点传播分析 | `mc_mod_audit` · `taint-flow` | jar（+ `checkpoint`/`resume`） | 污点 Mermaid 链路图、泄点表、`TAINT_GAPS` 与 `validated` 计数 |
| 2 | 控制流平坦化静态还原 | `audit` · `flatten-recover` | jar（+ `className`） | dispatcher 状态表 + 还原出的 case 顺序；VM 只给 `FLATTEN_UNSUPPORTED` |
| 3 | 分支可达性 & 死代码 | `audit` · `reachability` | jar | 不可达块、opaque predicate、无出口循环、未引用 private 方法 + 最差方法 CFG |
| 4 | 跨库实现关系全图谱 | `audit` · `impl-graph` | jar | jar/外部两段 subgraph、`IMPL_MISSING_METHOD`、孤儿接口 |
| 5 | 字节码序列 DSL 规则引擎 | `audit` · `bytecode-rules` | jar（+ `rulesPath` / `exportRules`） | 多步序列命中（带行号）、4 条基线规则、可导出模板 |
| 6 | 统一加密常量识别 | `audit` · `encrypted-constants` | jar | 数组拆分/异或/Base64 字面量与分段拼接的还原结果；运行时键 → `ENC_UNRESOLVED` |
| 7 | 多版本多加载器构建矩阵 | `mc_mod_forward` · `build-matrix` | 工程根 + `targets` | `settings.gradle.kts`、根/common/每平台 `build.gradle.kts`、平台依赖图 |
| 8 | CI 流水线生成 | `forward` · `ci-pipeline` | 工程根 + `ci` / `targets` | `.github/workflows/build.yml` 或 `.gitlab-ci.yml`（矩阵 + 缓存 + 单测 + 产物） |
| 9 | SemVer 辅助 | `forward` · `semver` | 工程根（+ `compareWith`） | 版本声明交叉校验、改动足迹、推荐 bump 与证据 |
| 10 | 单体拆子模块 | `forward` · `split-modules` | 工程根 | 分组表、`settings.gradle.kts` + `modules/<name>/build.gradle.kts`、依赖图与搬迁顺序 |
| 11 | 对外 API 兼容检查 | `forward` · `api-compat` | 工程根 + `compareWith` | 七类破坏清单 + `build/reports/api-compat.md` |
| 12 | Javadoc → MkDocs 站点 | `forward` · `mkdocs` | 工程根 | `mkdocs.yml`（Material）+ 每类型一页 + 按包 nav + 缺注释清单 |
| 13 | 审计发现 → 重构补丁 | `forward` · `refactor-patch` | 工程根 + `reportPath` | `docs/refactor-plan.md` + 只插注释的 `patches/refactor-suggestions.patch` |
| 14 | 多版本跨平台静态预检 | `forward` · `cross-platform-precheck` | 工程根 + `targets` | 10 条规则的逐 target 风险矩阵 |
| 15 | 长任务断点续跑 | `mc_mod_workspace` · `checkpoint` | 工作区存储 | `list` / `show`（含 resume 提示）/ `clear` |
| 16 | 报告三层导出 | `mc_mod_workspace` · `reports` + 所有扩展工具的 `reportTier` | 报告 JSON / `outputDir` | `summary` / `detailed` / `raw`，`export` 落三份文件 |

同时新增共享基建：`src/audit/deep/ir.ts`（六个深度模式共用的指令视图）、`src/forward/engineering/apisurface.ts`（api-compat / semver / mkdocs 共用的公开面解析器）、`src/common/tiers.ts`（三层导出）、`src/core/checkpoint.ts`（断点状态）。

### 修复（本轮新写代码里自查出的三个真 BUG）

- **`finishEngineering` 从不调用 `finishReport`**：8 个工程化模式的报告恒为 `ok: true`、errors/warnings/infos 恒 0，破坏清单永远"干净"。改为 `applyReportTier(finishReport(report), tier)`。
- **`refactor-patch` 定位不到任何源文件**：路径按 `/[./]/` 切分时 `.java` 的点号也被当分隔符，最后一段变成 `"java"`，所有 finding 都算「需手工映射」，补丁为空。改为按路径分隔符切分后去掉扩展名。
- **`reports export` 对任意 JSON 都"导出成功"**：加报告形状校验，非报告 JSON 报 `REPORT_NOT_A_REPORT` 并在 data 里给出顶层键。

### 测试

- 新增 `test/features-v12.mjs`（50 项）：模式面（25/23/5）、两个分组开关与错误码优先级、三层导出裁剪与全量计数、断点续跑 round-trip 与 `mode+target` 复用条件、6 个深度模式跑 `demo-deep.jar`、8 个工程化模式跑临时工程、workspace 两个新模式的 list/show/clear/export。
- 既有套件因模式数变化更新计数（v9 / v10 / v11）：audit 19→25、forward 15→23、workspace 3→5。
- 本机可跑部分：v6 28、v7 32、v8 29、v9 41、v10 31、v11 41、v12 50、load 25 全绿；依赖 `java` 子进程的套件（smoke / features / v4 / v5 / advanced / maintenance）在受限沙箱里因 `spawn java EPERM` 无法运行，属环境限制（`E_JAVA_MISSING` 是误报路径，非回归）。

### 已知边界（详见 README §10 v0.12.0 段）

- 深度六项全部静态：不脱壳、不做运行时调试、不执行被分析代码。
- 工程化八项的 Gradle / 加载器插件版本是占位符（`// TODO: pin`），不下载也不执行 Gradle。
- `api-compat` 的旧树必须是源码目录，重命名算「删除 + 新增」。

## [0.11.0] — 2026-11-20

### 新增：16 个深挖模式 + 第 7 个工具（模式 70 → 86）

前 13 项按「输入是什么」落到已有的三个扩展工具里；第 14–16 项是**跨会话的项目记忆与失败归因**，塞进任何一个已有工具都会破坏「模块独立」，因此单独成第 7 个工具 `mc_mod_workspace`，并新增第 7 个开关 `enableWorkspace` 与 system prompt section（order **121**）。其余六个工具的开关与 order 不变。

| # | 需求 | 工具 · 模式 | 输入 | 产出 |
| --- | --- | --- | --- | --- |
| 1 | 跨方法跨类过程间数据流（常量传递图） | `mc_mod_audit` · `dataflow` | jar + `value` 种子 | Mermaid `flowchart LR` 链路 + 边表 + `DATAFLOW_GAPS` |
| 2 | 多层混淆流水线识别 + 加固评分 | `audit` · `obfuscation-pipeline` | jar | 逐层拆解（8 类层）、0–100 难度、`light/moderate/heavy/hardened`、水印、难点清单 |
| 3 | Mixin 完整调用链路 | `audit` · `mixin-trace` | jar（+ `depth`） | 四泳道图：原版目标 → 注入 → mod 逻辑 → 出 jar 调用 |
| 4 | 轻量字节码虚拟解释器 | `audit` · `interpret` | jar | 恢复出的明文字符串；建模不了就 `INTERPRET_UNSUPPORTED`；强保护只标记 |
| 5 | 完整包类架构图 | `audit` · `arch-map` | jar | 多层级嵌套 `subgraph`、入口点、孤立包、最重边 |
| 6 | 语义级漏洞模式匹配 | `audit` · `semantic-rules` | jar（+ `rulesPath` / `exportRules`） | 污点来源 / 调用序列 / 分支数 / 字面量参数级命中，规则可导出 |
| 7 | 多加载器 Wrapper 层生成 | `mc_mod_forward` · `platform-wrapper` | 工程根 + `loaders` | `IPlatform` seam + 每 loader 实现 + `META-INF/services` + `docs/PLATFORM.md` |
| 8 | 迁移语义修复（不止包名） | `forward` · `semantic-migrate` | 工程根 + `target` / `loader` | 10 条知识库命中的 before→after、原因、重构方案、工作量排序、可导出计划 |
| 9 | 业务逻辑多分支边界 JUnit | `forward` · `branch-tests` | 工程根（+ `className`） | JUnit5 `@ParameterizedTest` + `@MethodSource` 边界用例 |
| 10 | 开发期性能静态扫描 | `forward` · `perf-scan` | 工程根 | 8 条规则（主线程 IO / 冗余 tick / 循环内查询 / 分配 / 日志 / sleep / 同步加载 / 串拼接）+ 0–100 分与 A–F |
| 11 | 资源打包优化 | `forward` · `pack-optimize` | 工程根（+ `apply` / `exportPath`） | PNG 无损重压缩、重复资源、超大贴图、缺失/孤立模型、体积计划 |
| 12 | 授权源码提炼可复用模板 | `mc_mod_bridge` · `extract-logic` | `sourceDir` + `iOwnTheRights` | 平台无关类复制成 `logic/` 模板（强版权头）+ `TEMPLATE.md` |
| 13 | 语义级代码比对 | `bridge` · `semantic-diff` | `sourceDir`（旧）+ `libraryDir`（新） | identical / rewrite / modified / logic-changed 分档 + 兼容性判定 |
| 14 | 多独立 Workspace 持久化 | `mc_mod_workspace` · `workspace` | `action` + `name` / `path` | `index.json` + 按 slug 的报告/草稿目录，9 个 action |
| 15 | 上下文感知交互 | `workspace` · `context` | 无（或 `name`） | 记住的 loader / MC 版本 / 目标 + `arguments.{forward,audit,toolkit,bridge}` + `readyCalls` |
| 16 | 错误根因推理链 | `workspace` · `explain` | `error` 或 `path` | 14 条知识库匹配 → 分步推理链（观察 / 假设 / 怎么验 / 怎么修）+ 符号定位 |

模式数变化：`mc_mod_audit` 13 → 19，`mc_mod_forward` 10 → 15，`mc_mod_bridge` 4 → 6；新增 `mc_mod_workspace` 3 个模式。工具数 6 → 7。

### 值得记下来的实现选择

- **一个迷你解释器，两个模式共用**：`src/core/bytecode-sim.ts`（约 700 行）既是 `interpret` 的执行引擎，也是 `dataflow` 判断「这个参数是不是字面量」的依据。它只建模能确定的东西：long/double 按单栈槽、数组按值拷贝、`ldc` 的数字常量（反汇编里是 `constant #n`）一律 unknown；遇到 `athrow` / `monitorenter` / 任何未支持 opcode 立即返回 `unsupported`。**宁拒不猜**是解析强保护的正确姿势：`INTERPRET_STRONG_PROTECTION` 只说明「看起来是 AES/RC4 那一类」，不做脱壳。
- **`StringBuilder.append` 必须原地改写 receiver**：真实字节码是 `aload_1; invokevirtual append; pop`，如果 shim 返回新对象，局部变量仍指向原 builder，每次 append 都丢失 —— 这是实测踩到的 bug（`interpret` 一直「成功但返回空串」）。同时 `(C)` 参数要按 `String.fromCharCode` 转，不能当数字拼。
- **dataflow 的清栈策略**：未建模 opcode 或条件分支一律清栈并 `gaps += 1`。丢一条链好过给一条错链 —— 报告里 `DATAFLOW_GAPS` 就是在替用户记住「这里我放弃了」。
- **加固评分是加权和**：`rename 12 / metadata-strip 6 / string-encryption 22–26 / control-flow 24 / synthetic-noise 8 / class-encryption 18 / native-payload 12 / watermark 6`，相加截到 100，再分四档。它用来横向比较「谁更难」，不是可复现的破解成本。
- **语义规则不是特征库**：`semantic.ts` 先给每个方法算事实（引用清单、字面量、分支数、是否污点），再让规则匹配**事实**（`requires` / `any` / `forbids` / `sequence` / `minBranches` / `tainted` / `minLiterals`）。所以「forName → getDeclaredMethod → setAccessible → invoke」这种跨指令序列才算命中，而不是看见 `Class.forName` 就报。
- **迁移命中不改写成 `ok:false`**：`semantic-migrate` 的产物是**待办清单**，不是缺陷，所以 finding 最高只到 warning，真实严重度留在「Changes by rule」表里；否则一次正常的迁移扫描会把报告标成「有问题」，用户就不看了。
- **`platform-wrapper` 用 `ServiceLoader` 做 seam**：`common/` 定义 `IPlatform`，各 loader 目录给实现类和 `META-INF/services/<FQCN>` 一行注册。业务代码只 import `Platform.get()`，不需要 `DistExecutor` 之类的加载器胶水；seam 同时留了 `Platform.override()` 给单元测试。
- **`branch-tests` 只写能证伪的用例**：条件从字节码/源码可见的比较边界（`bound-1` / `bound` / `bound+1`）、`switch` 各臂、null 检查、`equals` 反例来，断言用 `assertDoesNotThrow`，期望值留 TODO —— 猜期望值比不生成更糟。
- **工作区只存路径与笔记**：`store.ts` 的索引里只有 root、loader、mcVersion、modId、报告/草稿的相对路径与 facts，**不复制源码**；`MC_WORKSPACE_HOME` 可以把整个仓库指到临时目录（测试就是这么隔离的，不会污染真实 `~/.dsh`）。

### 修复

- `src/core/bytecode-sim.ts`：`StringBuilder.<init>` / `append` / `toString` 三个 shim 的语义（见上），否则 `interpret` 永远恢复不出明文。
- `src/forward/platform.ts` / `src/forward/branchtests.ts`：把 `writeGenerated` 的 `skipped`（= dry-run）误判成「文件已存在」，于是计划模式一路报 `PLATFORM_FILE_EXISTS` / `BRANCH_FILE_EXISTS` 且永远报不出「已生成」。改为写前 `pathExists` 判定，dry-run 的 `skipped` 计入「计划内文件」。
- `src/forward/packing.ts` 三处路径不一致：`files` 是相对 `src/main/resources` 的（带 `assets/` 前缀），而命名空间循环假设已剥掉；`modelFiles` 的键带了 `models/` 而 `collectReferences` 给的键不带；`LOCAL_MODEL` 正则不认 `demo:block/ore` 里的冒号（只捕到 `demo`），导致 **模型缺失/孤立/贴图未引用三项全部静默失效**。
- `src/forward/branchtests.ts`：测试文件路径错误地走了 `javaSourcePath`（它固定拼 `src/main/java`），结果写到 `src/test/java/src/main/java/...` 下。
- `src/bridge/semanticdiff.ts`：`counts.identical` 用「总数 − 变更数 − 新增数」反算，而变更里包含删除项，于是出现 `identical: -1`。改为在比较时直接累加。
- `src/core/mappings.ts`：`pruneCache` 在 `maxBytes` 小于单个文件时会清空整个缓存（下次调用只能重新下载）。改为**永远保留 mtime 最新的那一项**。
- `src/forward/semantic-migrate.ts`：命中项的 finding severity 直接沿用 `change.severity`（多条是 error），把一次正常扫描标成 `ok:false`；改为最高 warning。
- `src/forward/util.ts` 的 `detectFlavor`：只认 `META-INF/*.mods.toml` / `fabric.mod.json`，纯 Gradle 工程（还没生成元数据）被读成 `loader: null`。加 build 脚本回退（`net.neoforged`/`neoForge` → neoforge，`net.minecraftforge` → forge，`fabric-loom`/`fabric-loader` → fabric，`quilt-loom` → quilt）。
- `src/workspace/explain.ts`：`MISSING_SYMBOL` 的类名捕获正则 `[\w/$]+\.[\w$<>]+` 在第一个点就满足，`net.minecraft.world.item.ItemStack.getOrCreateTag` 只捕到 `net.minecraft`。改为 `([\w/$]+(?:\.[\w$]+)+)`。

### 边界（写进工具描述与 README §10）

- `dataflow` / `interpret` 共用上面的解释器限制；`obfuscation-pipeline` 的分数是启发式；`mixin-trace` 的 vanilla 侧只做标签；`arch-map` 按包名分组而非声明模块；`semantic-rules` 只推理「值从哪来」。
- `platform-wrapper` 只写 seam 不写注册表/网络，loader 插件版本是占位符；`semantic-migrate` 只报告不重写，知识库止于 1.21.1；`branch-tests` 的期望值是 TODO；`perf-scan` 是行级扫描（同名 POJO 方法也会算 hot）；`pack-optimize` 只做无损 re-deflate。
- `extract-logic` 只整类复制、不 deobfuscate（先跑 `cleanup`），产物带强版权头、原 licence 仍管辖；`semantic-diff` 比形状不比语义。
- `mc_mod_workspace` 只存路径/名称/笔记，不复制源码；`explain` 未命中时给通用三段排查，不编造原因。

### 测试

`test/features-v11.mjs`（41 项）+ `test/build-fixtures.mjs` 新增自研 fixture `demo-deep.jar`（`com.example.demo.deep.Secrets`：`decode` 用 `StringBuilder` 逐字符 +1，`bootstrap` 调用它，`runDangerous` 调 `Runtime.exec`）。全量 `npm test`：**540 checks, 0 failed**（37 + 92 + 70 + 42 + 48 + 28 + 32 + 29 + 41 + 31 + 41 + 24 + 25），`tsc -p tsconfig.json --noEmit` exit 0。

`test/load.mjs` 与 `test/features-v7.mjs` 的计数断言已按 **7 工具 / 7 section / 14 effect** 更新，并新增 `enableWorkspace:false` → 6 工具；`features-v9` / `features-v10` 的模式数断言更新为 19 / 15 / 6。

### 文档

- README：开头 7 工具总表；§1 追加 12 行能力；§2 目录树补 `src/workspace/` 与 audit/forward/bridge 新文件、`test/features-v11.mjs`、`demo-deep.jar`；§4 计数 498 → 540；§5.2 配置补 `enableWorkspace` 与 order 121；§10 追加「v0.11.0 追加限制」14 条；新增 §15「深挖模式与工作区（0.11.0）」（模式总表 + 13 个示例 + 实现选择 + 版本边界），许可证顺延 §16。
- `docs/maintenance/2026-11-20-v0110.md`：维护记录（含上面 10 条修复的定位与验证方式）。
- `docs/maintenance/checklist.md`：计数 498 → 540，新增 §15「v0.11.0 新增能力」抽检项（18 条），开关清单改六个、order 改 115–121。
- `docs/FULL-SOURCE.md` 重生成：约 160 files / 4.55 万行 / 1.94 MB。

## [0.10.0] — 2026-11-19

### 新增：8 个分析模式（工具仍是 6 个，模式 62 → 70）

需求里的「功能」分别落在最贴合的那一个工具里：读字节码的进 `mc_mod_audit`，读工程源码的进 `mc_mod_forward`，读两棵源码树的进 `mc_mod_bridge`。没有新增工具，因此没有新增开关、没有新增 system prompt section，order 仍是 115–120。

| 需求 | 工具 · 模式 | 输入 | 产出 | 一句话 |
| --- | --- | --- | --- | --- |
| 1 反编译 CFG 可视化 | `mc_mod_audit` · `cfg` | jar + `className`（+ `method`） | Mermaid `flowchart` + 基本块表 + 边表 | 把方法拆成基本块，标出分支 / goto / fall-through / catch 四类边与圈复杂度 |
| 2 失败样本反向定位 | `audit` · `locate` | jar + 崩溃报告（`sample` 或 `samplePath`） | 候选类排行 + 命中原因 | 按栈帧、类名、`SourceFile` 行号与方法归属给候选类打分，指出最该先看的那一个 |
| 3 常量追踪 | `audit` · `constants` | jar + `value`（+ `exact`） | 命中清单 + 上一层调用者 | 字符串或数字字面量出现在哪些类、哪个方法、哪个偏移，以及谁调用了它们 |
| 4 跨模组调用链 | `audit` · `callchain` | jar + `fromClass`（+ `toClass` / `depth`） | Mermaid 调用图 + 出界清单 + 路径 | 类级调用图，并单列「调用目标不在本 jar 里」的边 —— 版本升级最先断的就是这些 |
| 5 Mixin 冲突检测 | `audit` · `mixin-conflict` | jar（+ `compareJarPath`） | 冲突清单（按目标方法与注入点分组） | 同名 mixin 类、@Overwrite 吞掉其它钩子、同点双 @Redirect、可取消 @Inject 的先后风险、priority 离群 |
| 6 注册表依赖图 | `mc_mod_forward` · `registry-graph` | 工程根 | Mermaid 图 + 注册表表 + 环 | 注册项之间的引用关系、静态初始化环、缺模型 / 缺文案 / 无人引用的孤立项 |
| 7 配置漂移检测 | `forward` · `config-drift` | 工程根（+ `configPath` / `samplePath`） | 漂移表 + 声明键表 | 代码里的 `define*` 与随包示例 TOML / 文档表格比对：缺键、删不掉的旧键、默认值、范围、类型 |
| 8 多版本源码对比 | `mc_mod_bridge` · `version-diff` | `sourceDir` 旧树 + `libraryDir` 新树 | 变更清单 + 兼容性判定 | 签名级对比（类 / 方法 / 字段 / 可见性 / static），不做文本 hunk —— 文本 diff 反编译产物全是噪声 |

模式数变化：`mc_mod_audit` 8 → 13，`mc_mod_forward` 8 → 10，`mc_mod_bridge` 3 → 4。

### 值得记下来的实现选择

- **CFG 不猜语义**：`buildBlocks` 的 leader 集只取四类位置（首指令、分支目标、终结符后继、异常处理入口），边只从 `Instruction.comment` 里的**绝对偏移**（`-> 42`）与 `CodeAttribute.exceptionTable` 的 `startPc..endPc` 重叠推出。圈复杂度就是 `E − N + 2`，没有别的解释。
- **Mermaid 的一图多法**：Mermaid 一个 `flowchart` 只能有一个图，所以同一类的多个方法用 `subgraph` 并列，而不是拼多张图。
- **常量匹配只认真实 push**：字符串只认 `ldc` 的 `String "…"` 注释；数字只认 `const_*` / `bipush` / `sipush`。算出来的值不在覆盖范围内，`CONSTANT_NOT_FOUND` 的 suggestion 会直说这一点（拼串常量在 javac 下是 `makeConcatWithConstants` 的配方串，看不见就说明它没被单独 push）。
- **locate 的分数是排序用的，不是判决**：帧命中 50、simple name 命中 35、声明了帧里的方法 8、共享字面量每次 2（上限 3 次）。它回答「先看哪个类」，不回答「崩溃原因是什么」。
- **mixin-conflict 分两段分组**：先按「目标类#目标方法」判 @Overwrite（它会无视 @At 杀掉整方法），再按「目标方法 + @At + ordinal」判 @Redirect / @Inject 先后。**同 jar 内的冲突降级为 warning**——作者自己写下的两个钩子可能是有意的优先级安排；跨 jar 才是 error，因为两边互相看不见。
- **registry-graph 的引用边来自字段声明体**：`DECLARATION` 正则先吃掉修饰符与类型，再抓 `[A-Z][A-Z0-9_]+` 与其初始化表达式，然后在同一文件的注册项字段名里找引用，因此 `Registration<Item> ORE_ITEM = ITEMS.register("ore_item", () -> new BlockItem(ORE_BLOCK.get()))` 能连出 `ore_item → ore_block`。环用迭代 Tarjan 找强连通分量。
- **config-drift 的路径靠 push/pop 栈**：`builder.push("general")` 与 `builder.pop()` 之间的 `defineInRange("maxItems", …)` 得到全路径 `general.maxItems`；`.comment(…)` 挂到下一个键上，与示例 TOML 的 `# Range:` 注释对齐。
- **version-diff 按签名配对，不按位置**：成员先归一成 `method:name:signature` 这类键再比，所以方法体全改但签名不变时**不报**（这是有意的：那属于行为变化，得靠 `bytecode-diff`）。

### 修复

- `src/bridge/versiondiff.ts` 的成员正则 `MEMBER` 允许 `\s*` 跨行，导致一条声明可以从前一行空行开始匹配、把 `public` 吃进返回类型，于是**所有 public 方法都被读成 package 可见**、方法签名变更也只报 `info`。改为所有间隙都是 `[ \t]`（不跨行）后，`resize(int)` → `resize(int,boolean)` 正确判为 `METHOD_SIGNATURE_CHANGED`（breaking）。
- `src/forward/registry.ts` 的 `DECLARATION` 正则不能跳过泛型类型（`Registration<Block> ORE_BLOCK`），所以引用边与环完全扫不出来；同时 `DeferredRegister.create(…, "modid")` 里的字面量 modId 不被接受，导致整份注册表被当成空。两处都已修。

### 加固

- **注册表类型推断**：`DeferredRegister.create(BLOCKS_KEY, "demo")` 的键名不带可读类型，原来一律判成 `other`；现在回退读声明处的类型参数（`DeferredRegister<Block> BLOCKS`），把 `Block` / `Item` / `EntityType` / `Fluid` / `SoundEvent` 等映射到对应注册表类型。模型列在非 block/item 类型上显示 `—` 而不是 `yes`（不当「有模型」算）。
- **早退也有 `data`**：`version-diff` 的三条错误出口（缺 `sourceDir`、某侧无源码、调用前已 abort）过去不带 `data`，调用方读 `data.compatibility` 会炸；现在统一填一份空的结构化结果。`registry-graph` / `config-drift` / `version-diff` 也都在入口检查 `signal.aborted`，直接返回「aborted before scanning」，不再把已中止的扫描误报成 `REGISTRY_NO_ENTRIES` / `CONFIG_NO_DEFINITIONS`。

### 边界（明确不做的事）

- `cfg` / `callchain` 只读字节码，没有源码语义：`invokedynamic` 里的 lambda 目标、反射调用、接口动态分派都不在图上。
- `locate` 拿的是**符号**匹配，不是运行时状态；栈帧里若是混淆名，只能靠 simple name 与字面量去凑。
- `mixin-conflict` 比的是**声明期**钩子：运行期才拼出来的目标、以及 refmap 重映射后的真实目标都不追。
- `registry-graph` 与 `config-drift` 是源码级正则 + 栈，不是 Java 解析器：跨文件的 `DeferredRegister` 传递、`for` 循环里批量 `register`、以及 Kotlin 源码都不覆盖。
- `version-diff` 是签名级：同签名的行为变化、注解变化、以及包私有类内部的重排都看不到。

### 测试

`test/features-v10.mjs` 新增 31 checks（audit 17 / forward 6 / bridge 4 / wiring 4），fixture 侧新增 `test/fixtures/demo-mixins.jar` 与 `demo-mixins-b.jar`（10 个 stub 注解 + 4 个 mixin 类，两 jar 类名相同以便测碰撞）。

全量 `npm test`：**498 checks, 0 failed** —— 37 + 92 + 70 + 42 + 48 + 28 + 32 + 29 + 41 + **31** + 24 + 24（新增第 12 套件 `features-v10`）。`npx tsc -p tsconfig.json --noEmit` exit 0。

`test/features-v9.mjs` 的硬编码模式数同步更新（audit 8→13、forward 8→10、bridge 3→4）。

### 顺带解决

- v0.9.1 维护记录里的遗留项⑤「三个扩展工具 AbortSignal 传递」：`runForward` 与 `runBridge` 现在把 `context.signal` 下传进每个模式函数，`registry-graph` / `config-drift` / `version-diff` 都逐文件检查 `signal.aborted`。

### 文档

- `README.md`：开头工具表加模式数列并指向 §14；新增 `## 14. 结构分析模式（0.10.0）`（14.1 模式表、14.2 十条示例、14.3 实现选择、14.4 版本边界），许可证顺延 `## 15.`；§2 目录树补 `features-v10.mjs` 与新 fixture；§4 计数 467 → 498；§10 追加「v0.10.0 追加限制」7 条；§6 / §7 / §8 / §12 的交叉引用补 §14。
- `docs/maintenance/2026-11-19-v0100.md`：本轮变更记录（需求映射、6 条 bug、补丁摘录、实现选择、测试表、下次维护重点）。
- `docs/maintenance/checklist.md`：计数 467 → 498，新增 `## 14. v0.10.0 新增能力（每轮抽检 2–3 项）` 11 条。
- `docs/FULL-SOURCE.md` 重生成：**134 files / 38410 行 / 1.56 MB**。

## [0.9.1] — 2026-11-18

### 修复

- `bridge mode="cleanup"` 的 `stripResidue` 三元表达式两个分支均返回空字符串，导致全行标记（`// $VF:` / `// $FF:` / `/* synthetic */` / `/* bridge */` / `/* package */` / `/* compiled code */` / `// line N`）替换后偏移一个空行。修复为非内联分支返回 `\n` 保留行号稳定性（[`src/bridge/cleanup.ts:53`](src/bridge/cleanup.ts#L53)）。

### 维护巡检（2026-11-18）

- 依赖：Vineflower 1.12.0 / CFR 0.152 / Fernflower 2.5.0.Final / Procyon 0.6.0 均为上游最新；Java 25 LTS；Node v26.10.0；4 个 Maven / Fabric 镜像均 200 OK。
- 测试：467 checks, 0 failed；`tsc -p tsconfig.json` exit 0。
- 文档：`docs/maintenance/2026-11-18-v091.md`（五段式维护记录）。

## [0.9.0] — 2026-11-18

### 新增：三个独立工具（3 → 6），19 项需求全部落地

三个新工具与既有逆向 / 撰写 / 维护工具**完全解耦**：各自一份 schema、run、render，共享层只有 `src/common/`（报告结构与参数强制转换）。任何一个开关关掉，其余工具不受影响。

插件现在共 6 个工具、62 个模式：

| # | 工具 | 模式数 | 开关 | system prompt | 一句话 |
| --- | --- | --- | --- | --- | --- |
| 1 | `decompile_mc_mod_jar` | 24 | 始终注册 | `tool:decompile-mc-mod-jar`（order 115） | 反编译、审计、资源提取、批量与打包 |
| 2 | `author_mc_mod_code` | 4 | `enableAuthoring` | order 116 | 脚手架、组件片段、静态检查、文档 |
| 3 | `mc_mod_toolkit` | 15 | `enableToolkit` | order 117 | 迁移、拆分合并、JUnit、日志、资产、改名、架构… |
| 4 | `mc_mod_audit` | 8 | `enableAudit` | order 118 | 混淆、字符串加密、native、反射、规则库、字节码 diff、风险报告、类加载 |
| 5 | `mc_mod_forward` | 8 | `enableForward` | order 119 | 翻译、JEI/EMI、数据包、配置、依赖预检、更新检测、多加载器、发布预检 |
| 6 | `mc_mod_bridge` | 3 | `enableBridge` | order 120 | 反编译清洗、跨库检索、审计规则同步为源码 lint |

19 项需求与模式的对应：

| 需求 | 工具 · 模式 | 实现 |
| --- | --- | --- |
| 1 混淆类型识别 | `mc_mod_audit` · `obfuscation` | 从常量池与字节码统计短类名比、缺 SourceFile 比、解密方法数、加密字面量比、异常处理器密度，算出 ProGuard / Allatori / 自定义控制流 / 无混淆四类得分（0–100 难度、置信度、命中的信号），并叠加归档里的加固标记（Allatori、Zelix、Stringer、Skidfuscator…） |
| 2 静态字符串加密分析 | `strings` | 找「静态 + 描述符形如 `String→String` / `byte[]→String` / `String,int→String` + 触碰 `String.getBytes`/`StringBuilder`」的解密方法并列出调用点；抽取 base64/hex/高熵字面量样本与可读明文线索；AES/RC4 级强加密标 `strong-encryption` 并明说不支持静态还原 |
| 3 JNI native 审计 | `native` | 列出全部 `native` 方法与签名、调用它们的类、`System.load/loadLibrary` 调用点、jar 内 `.dll/.so/.dylib/.jnilib`；原生库只报告不审计 |
| 4 反射调用链 | `reflection` | `Class.forName`、`Method.invoke`、`getDeclaredMethod`、`Constructor.newInstance`、`Field.set/get`、`setAccessible`、`MethodHandles.Lookup.find*` 的调用点与按类的动态链；`forName` 目标不是常量时报 `REFLECTION_OPAQUE_TARGETS` |
| 5 自定义审计规则库 | `rules` | JSON 规则（`code/severity/scope/pattern/message/flags`，scope 为 `string` / `member` / `class`）扫描常量池；`exportRules: true` 写出可再加载的模板；坏 JSON 直接 `E_BAD_ARGUMENT` |
| 6 字节码级 diff | `bytecode-diff` | 比常量池常量、成员集合、方法体 sha1、类访问标志与 major version：`CLASS_ADDED/REMOVED/CHANGED`，能看出源码 diff 看不出的常量与合成成员变化 |
| 7 分级风险报告 | `risk-report` | 汇总风险扫描（命令/文件/网络/反射/类加载/native）、加密判定与混淆结论，算 A–F 等级与 0–100 分，写出 `<jar>-audit.md`（`writeReport: false` 只返回不落盘） |
| 8 自定义 ClassLoader | `classloader` | 直接或间接继承 `ClassLoader` 的类、`defineClass` 调用、动态注入链（`defineClass` + `forName` 同时出现） |
| 9 lang 批量翻译 | `mc_mod_forward` · `translate` | 以源 locale 为基准补全目标 locale：已有值 > 翻译表 > 源语言回退，逐条统计回退数；支持导入/导出翻译表 |
| 10 JEI / EMI 模板 | `jei` | `integration: "jei"` 生成 `@JeiPlugin` + `IModPlugin`；`"emi"` 生成 `@EmiEntrypoint` + `EmiPlugin` 与 `EmiRecipeCategory`；坐标按 1.21+ 用 `ResourceLocation.fromNamespaceAndPath` |
| 11 datapack 生成 | `datapack` | 战利品表 / 进度 / 谓词 / 维度四类 JSON；1.21+ 自动用 `loot_table/advancement/predicate` 单数目录，1.20.x 用复数；进度的 `icon` 按 1.20.5 前后切 `id`/`item` |
| 12 配置 + 配置界面 | `config` | 生成 `ForgeConfigSpec`/`ModConfigSpec` 规格类（`defineInRange` 范围校验 + 逐项注释 + 注册片段）与原版 widget 的 `Screen` 配置界面（布尔按钮、数值滑块） |
| 13 依赖与 ID 冲突预检 | `dependency-check` | Gradle 坐标版本冲突、重复声明、Forge 与 NeoForge 混用、`gradle.properties` 与元数据 MC 版本不一致、`versionRange` 不覆盖目标、跨文件重复注册 id |
| 14 更新检测模板 | `update-check` | 生成 opt-in 的 `HttpClient` 检查器（Modrinth 版本列表 / GitHub releases），含超时、User-Agent、版本号比较与「不阻塞主线程」的注释 |
| 15 多加载器脚手架 | `multiloader` | Forge + NeoForge 共用 `common` 源码的三工程布局（settings/gradle.properties/两个 build.gradle/`IPlatformHelper`/README），版本号留占位 |
| 16 发布预检 | `release-check` | 9 项清单（构建脚本、版本非 SNAPSHOT、许可证、README、CHANGELOG、元数据、URL、lang、打包预检），逐项给结论并生成 Markdown 发布清单 |
| 17 反编译类清洗为模板 | `mc_mod_bridge` · `cleanup` | 复制到新目录并删掉 8 类反编译残留（`$VF:`/`$FF:` 指令行、`synthetic`/`bridge`/`package`/`compiled code` 标记、CFR `// line N`），可接 `mappingsSource` 按映射表重命名类/成员；输入树永不被改 |
| 18 跨库检索 | `search` | 同一 query 同时搜反编译库与当前工程，判定「两处都有 / 只在库 / 只在工程」，各自给 `file:line` 命中 |
| 19 审计特征同步到正向检查 | `guard` | 把审计规则库转成源码级规则（内置 exec/ProcessBuilder/exit/forName/setAccessible/URL/绝对路径/sleep 基线），逐行扫描并写出 `mc-mod-guard-rules.json`，让规则随工程走 |

### 变更

- 新增 `src/common/`（`ModuleReport` + `renderModuleReport` + `moduleReportSchema` + 参数强制转换），三个新工具只共用这一层，不 import `toolkit/*`。
- 新增 `src/audit/`（`types/schema/scan/modes-core/modes-extra/run/index`）、`src/forward/`（`types/util/schema/translate/jei/datapack/configfile/checks/update/multiloader/run/index`）、`src/bridge/`（`types/schema/cleanup/search/guard/run/index`）。
- `src/config.ts` 新增 `enableAudit` / `enableForward` / `enableBridge`（默认 `true`）；`src/index.ts` 按开关注册第四到第六个工具，system prompt 段 order 118/119/120（前三个仍是 115/116/117）。
- 错误码新增 `E_AUDIT_DISABLED` / `E_FORWARD_DISABLED` / `E_BRIDGE_DISABLED`。
- `package.json` 0.9.0，新增 `features-v9`；`npm test` 链路 11 个套件。
- `test/load.mjs`、`test/features-v7.mjs` 的工具数与 section 数断言按 6 个工具更新（3 → 6 工具、3 → 6 section、6 → 12 effect）。
- 文档：README 新增 §13（13.1 工具与模式表 / 13.2 十一条示例 / 13.3 与既有工具的关系 / 13.4 版本边界 / 13.5 扩展工具的报告结构），§1 能力表补 6 行（第二到第六个工具按序），§2 目录树加 `src/common/`、`src/audit/`、`src/forward/`、`src/bridge/` 与 `test/features-v9.mjs`，§4 测试清单与 `npm test` 计数更新为 467，§5.3 加载标志改为 6 个工具，§6 / §7 / §8 三节各加「本节只讲逆向工具」的跨节指引，§9.1 补 `E_AUDIT_DISABLED` / `E_FORWARD_DISABLED` / `E_BRIDGE_DISABLED` 并修掉 5 行两列错行，§10 加「v0.9.0 追加限制」，§12 导语加交叉引用，许可证节顺延为 §14；开头新增「6 个工具」一览表，§5.2 配置样例补齐 `enableAuthoring`/`enableToolkit`/`enableAudit`/`enableForward`/`enableBridge` 五项与 order 对照；`cordis.patch.yml` 的注册注释从「two tools」改为六个工具及各自开关。
- 文档：维护记录 `docs/maintenance/2026-11-18-v090.md`、测试报告 `docs/reports/2026-11-18-v090-extension-test-report.md`、`docs/maintenance/checklist.md` 加 §13 十条抽检项；`docs/FULL-SOURCE.md` 重生成（98 → 130 files，28966 行 → 约 3.49 万行，含本节与 README 全文）。

### 边界（有意为之）

- 审计只读 class 文件，不反编译、不执行、不联网；结论是**带信号的启发式**，不是证明。
- 原生库只报告不审计；强加密字符串只标记不支持，不模拟解密。
- `mc_mod_forward` 默认 `dryRun: true`（一个文件都不写），且不跑 Gradle、不装依赖、不访问网络；multiloader 的加载器插件版本与 update-check 的仓库 slug 都是显式占位符。
- `mc_mod_bridge` 的 `cleanup` 只写副本；`guard` 是逐行 lint，不能替代对成品的 `audit` 扫描。

### 测试

`features-v9.mjs` 41 项检查（审计 14 / 正向 14 / 联动 12 / 接线 1），全量：

| 套件 | 检查数 |
| --- | --- |
| smoke | 37 |
| features | 92 |
| features-advanced | 70 |
| features-v4 | 42 |
| features-v5 | 48 |
| features-v6 | 28 |
| features-v7 | 32 |
| features-v8 | 29 |
| features-v9 | 41 |
| maintenance | 24 |
| load | 24 |
| **合计** | **467 passed, 0 failed** |

## [0.8.0] — 2026-11-18

### 新增：`mc_mod_toolkit` 三个模式（12 → 15）

| # | 需求 | 模式 | 实现 |
| --- | --- | --- | --- |
| 13 | 跨文件改名 | `rename` | 四类目标：`class` / `package` / `registryId` / `langKey`。默认 **dry run**，先出 `file:line` 补丁表与文件移动清单；`dryRun: false` 才落盘。目标已存在即 `RENAME_CONFLICT` 拒绝写入 |
| 14 | 文案一致性审计 | `langcheck` | 代码里的 `translatable` / `translate` / `getTranslation` 键 vs `assets/*/lang/*.json`：缺键、缺 locale、占位符顺序不同、未使用键、坏 JSON |
| 15 | 包架构图 | `arch` | import 推导包依赖 → Mermaid `graph LR`、包级循环（Tarjan 强连通）、类规模排行、外部依赖聚合 |

**`rename` 细节**

- `class`：改声明与所有引用，`Old.java` 移到 `New.java`；另一类文件名不动。
- `package`：改 `package` / `import` 声明，并把 `src/main/java/<路径>/` 整棵树移到新包路径。
- `registryId`：Java 字符串字面量、`modid:id` 与 `modid:item/id` 引用、`models|blockstates|textures|recipe|recipes|loot_tables|advancements` 下的文件名、lang 键一并改；已注册的 `to` id 视为冲突。
- `langKey`：lang 文件键 + 含 `translatable`/`translate`/`getTranslation` 的调用行；同文件里其它键的调用保持不动。

**`arch` 细节**

- 依赖只从 `import` 推（源码级，不需要编译）；`import x.*` 与最长前缀包名匹配都支持。
- 循环按强连通分量报告，每个包只出现一次；外部库（如 `net.minecraft`）按前两段聚合进 `external`，画图时刻意省略。
- `godClassLines`（默认 600，`0` 关闭）超过即报 `GOD_CLASS`；`topClasses` 取前 15。

### 变更

- `src/toolkit/` 新增 `rename.ts` / `langcheck.ts` / `arch.ts`；`types.ts` 模式 15 个，`schema.ts` 新增 `renameKind` / `renameFrom` / `renameTo` / `defaultLocale` / `godClassLines`（`rename` 未显式传 `dryRun` 时默认 `true`）。
- `render.ts` 报告 schema 的 mode enum 补三值；`data.patches` 已有的补丁表与 `data.mermaid` 的代码块直接复用于新报告。
- `index.ts` 工具描述与 MODES 清单补三行。
- `package.json` 0.8.0，新增 `features-v8`；`npm test` 链路 10 个套件。

### 修复（测试期间发现）

1. `rename` 的 `registryId` 只认 `modid:id`，模型里常见的 `modid:item/id`（id 前带目录）匹配不到 → 新增 `resourceRef` 规则，允许 id 前有任意目录段。
2. 命名空间只从 loader 元数据读，元数据不在预期路径时静默不匹配任何引用 → 增加从 `assets/<namespace>/` 目录推断的兜底。

### 测试

| 套件 | 结果 |
| --- | --- |
| smoke | 37 |
| features | 92 |
| features-advanced | 70 |
| features-v4 | 42 |
| features-v5 | 48 |
| features-v6 | 28 |
| features-v7 | 32 |
| features-v8 | 29 |
| maintenance | 24 |
| load | 24 |
| **合计** | **426 passed, 0 failed** |

`tsc -p tsconfig.json` exit 0。

### 已知限制

- `rename` 是文本级改写，不做类型解析：同名不同义的符号会被一起改；生成代码/注解处理器产物不在扫描范围内。
- `langcheck` 只认三种组件键调用写法，自定义 `I18n` 封装会漏报为「未使用」。
- `arch` 只看 `import`，同包内依赖、反射与 `Class.forName` 不产生边；循环按包粒度，不展开到类。
- 其余承 0.7.0：迁移为规则改写、`assets` 配方占位、`textures` 不解析 `.mcmeta`、`api` 只吃源码目录、`gradledeps` 只解析文本。

## [0.7.0] — 2026-11-17

### 新增：第三个工具 `mc_mod_toolkit`（12 个模式）

| # | 需求 | 模式 | 实现 |
| --- | --- | --- | --- |
| 1 | 版本迁移助手 | `migrate` | 11 条 Forge→NeoForge 规则 + 4 条版本规则，逐行补丁（file/line/before/after/理由）与变更清单；`apply` 开关 |
| 2 | 代码拆分/合并 | `splitmerge` | `split` 复制指定包、`merge` 合并树；先查重复类、注册 id、modId、包重叠，冲突拒绝覆盖 |
| 3 | JUnit / 游戏测试模板 | `junittest` | JUnit 5 单元测试 + `@GameTest` 骨架，mixin 类跳过 |
| 4 | 日志解析诊断 | `logs` | 解析 crash report / latest.log；10 条规则（类版本、Mixin 注入失败、依赖范围、mod 重复、OOM、NoClassDefFound、native、注册 null、坏 jar、Gradle 运行）给证据与建议 |
| 5 | 资产 JSON 生成 | `assets` | 从注册项生成 blockstate、方块/物品模型、`en_us`/`zh_cn`、占位配方与标签；1.21+ 自动单数目录 |
| 6 | 材质扫描 | `textures` | 引用 vs 实际文件，报缺失贴图 / 缺失父模型 / 未引用贴图 |
| 7 | API 提取器 | `api` | public/protected 类型与成员 → Markdown；需 `iOwnTheRights` |
| 8 | 代码格式化 | `format` | 4 空格缩进、import 排序去重删未用、折叠空行；跳过字符串与文本块 |
| 9 | toml 校验/补全 | `toml` | modLoader、loaderVersion、modId、versionRange、minecraft 依赖、license 等 18 条规则 + 补全建议（只追加注释） |
| 10 | 源码 changelog | `changelog` | 两棵树按 Added/Changed/Removed 生成 Markdown，带行数增减 |
| 11 | 打包预检 | `packcheck` | 重复注册、缺 lang/model/配方、未解析占位符、缺元数据、MC 范围不覆盖目标 |
| 12 | Gradle 依赖图 | `gradledeps` | 解析 `gradle dependencies` 文本 → Mermaid `graph LR` + 分层清单，标注 `(*)`/`(c)`/`(n)`/被替换 |

### 变更

- `src/toolkit/` 新目录 14 个模块（types / javasource / migrate / splitmerge / junittest / logs / assets / textures / api / format / toml / changelogmd / packcheck / gradledeps + schema/run/render/index）。
- `src/config.ts` 新增 `enableToolkit`（默认 `true`），字段 27 个；`src/core/errors.ts` 新增 `E_TOOLKIT_DISABLED`。
- `src/index.ts` 注册第三工具与第三段 system prompt（`tool:mc_mod_toolkit`，order 117）；关闭开关即完全不注册，前两个工具不受影响。
- `package.json` 0.7.0，新增 `features-v7`；`npm test` 链路 9 个套件。

### 修复（测试期间发现）

1. `findRegisterCalls` 只回 context → BlockItem 行同时含 block/item 被判成 block；新增 `receiver` 捕获，`registryKindFor` 以 `BLOCKS.`/`ITEMS.` 为准。
2. `readModIds` 把 `[[dependencies.x]] modId="minecraft"` 当成项目 id（导致资产写进 `assets/minecraft/`）→ 改用 `parseLoaderToml().mods`。
3. `LogDiagnosis` 缺 `code`，测试无法断言规则命中 → 补 `code`（fallback `UNKNOWN`）。
4. `MOD_LINE` 要求 2 个以上空白，单 tab 的 mod 列表解析不到 → 改 `^\s+`。
5. `migrateText` 的 `rules` 参数变可选默认；`assets` 加入需要 target 的模式列表。
6. `packcheck` 只认 `data/<mod>/recipes`（复数），1.21 的单数 `recipe/` 被判成「没有配方」→ 两种拼写都接受。
7. `packcheck` 把 `mods.toml` 里的 `${file.jarVersion}` 报成未解析占位符 → 该占位符由加载器的 processResources 填充，现已排除，只报真正残留的 `${...}`。
8. `packcheck` 零问题时 next steps 仍提示「warnings 通常会指向缺失资源」→ 改为「没有需要修的项」，并提示跑 `./gradlew build`。

### 测试

| 套件 | 结果 |
| --- | --- |
| smoke | 37 |
| features | 92 |
| features-advanced | 70 |
| features-v4 | 42 |
| features-v5 | 48 |
| features-v6 | 28 |
| features-v7 | 32 |
| maintenance | 24 |
| load | 24 |
| **合计** | **397 passed, 0 failed** |

`tsc -p tsconfig.json` exit 0。

### 已知限制

- 迁移是正则级文本改写，不解析泛型/注解结构，改完必须编译。
- `assets` 配方为占位、`zh_cn` 照抄英文。
- `textures` 不解析 `.mcmeta` 动画帧与着色器贴图路径。
- `api` 只吃源码目录；反编译源码丢注解与注释。
- `gradledeps` 只解析文本，不执行 Gradle、不联网。

## [0.6.1] — 2026-11-16

版本矩阵更新（按用户给定的当前构建号）。工具名、参数、错误码与逆向模块均未变化。

### 变更

| 目标 | 原 | 现 |
| --- | --- | --- |
| forge 1.20.1 | 47.2.0 | **47.4.28** |
| neoforge 1.21.1 | 21.1.80 | **21.1.217** |
| neoforge 1.21.11 | — | **21.11.48**（新增，Java 21，`loaderVersion="[21.11,)"`） |

- `src/author/targets.ts`：三条矩阵项更新；1.21.11 沿用 1.21.1 的 API 形态（`DeferredHolder`、`ResourceLocation.fromNamespaceAndPath`、单数标签目录 `tags/block`），Gradle 插件仍钉 `net.neoforged.gradle.userdev 7.0.171`（若你的 IDE 要求更新的 userdev，改 `gradle.properties` 旁的插件版本即可）。
- `src/author/index.ts`：工具描述的支持矩阵补 `1.21.11`。
- 测试：`features-v6` 新增「版本矩阵钉住当前构建号」（三组 loader/MC/Java 断言）与「neoforge 1.21.11 脚手架」两项 → 26 → **28 checks**；总套件 362 → **364 checks**。
- 文档：README §11.1 矩阵表、第 11 章限制、维护清单第 10 组与收尾期望值同步。

### 测试

smoke 37 / features 92 / features-advanced 70 / features-v4 42 / features-v5 48 / **features-v6 28** / maintenance 24 / load 23 = **364 checks, 0 failed**；`tsc -p tsconfig.json` exit 0。

## [0.6.0] — 2026-11-16

新增**第二个工具** `author_mc_mod_code`：在同一个插件里写 Forge / NeoForge 模组代码，与逆向工具完全解耦（独立目录 `src/author/`、独立参数与报告；`enableAuthoring: false` 时不注册）。逆向工具的 24 个模式、参数、错误码均未变化。

### 需求对照

| # | 需求 | 落地 |
| --- | --- | --- |
| 1 | 脚手架生成（加载器 + MC 版本 → 主类 / mods.toml / gradle.properties / build.gradle） | `mode="scaffold"`：主类 + `ModRegistry` + toml + `build.gradle` / `settings.gradle` / `gradle.properties` / `.gitignore` |
| 2 | 组件片段（方块/物品/实体/方块实体/配方/标签/事件/配置/网络/JEI，按版本区分 API） | `mode="snippet"`，10 个 `ComponentKind`，按目标切换 `RegistryObject`/`DeferredHolder`、`ForgeConfigSpec`/`ModConfigSpec`、`ResourceLocation` 工厂、事件总线包、1.21 单数标签目录 |
| 3 | 双向联动（读反编译输出参考风格） | `referenceDir` → `detectStyle()` 推断缩进与版权头，`applyIndent()` 套到模板 |
| 4 | 静态检查（过期 API / 缺失 import / 语法错误 + 建议） | `mode="check"`：`STALE_RESOURCELOCATION`、`LOADER_IMPORT_MISMATCH`、`HOLDER_API`、`MISSING_IMPORT`、`BRACE_BALANCE`、`FILE_CLASS_NAME`、`PACKAGE_PATH`、`MOD_ENTRY`、`TEMPLATE_PLACEHOLDER`、`MISSING_TOML` |
| 5 | Javadoc / 注册清单 / 开发文档 | 每个模板带 `javadoc()`；scaffold 与 `mode="docs"` 写 `docs/REGISTRY.md` + `docs/DEVELOPMENT.md` |
| 6 | Gradle 配置 + runClient/build 命令 | `build.gradle` 按加载器给插件与依赖坐标，报告与开发文档给出 `./gradlew build` / `runClient` / `runServer` |
| — | 每次生成前版权提示 | `AUTHORING_NOTICE` 进报告的 `copyrightNotice`，工具描述与 systemPrompt 段各一段；`iUnderstandOriginality` 必填为 `true` |
| — | 模块可开关、不影响逆向 | 配置 `enableAuthoring`（默认 true）；测试 `[2b]` 验证关闭后只剩一个工具 |
| — | 标注版本限制、需 IDE 编译 | 版本矩阵只含 4 个目标，越界 `E_TARGET_UNSUPPORTED`；每个生成文件头部 Javadoc 写明目标与「skeleton only」 |
| — | 不自动下载 Gradle/JDK | 只写文本文件，不联网、不调用构建工具 |

### 新增

- `src/author/targets.ts`：`ModTarget` 矩阵 + `resolveTarget()` / `supportedTargetsText()` / `tagFolder()`。
- `src/author/style.ts`：`detectStyle()`、`defaultStyle()`、`applyIndent()`。
- `src/author/snippets.ts`：`generateSnippet()` 与 10 个组件的模板生成器。
- `src/author/scaffold.ts`：`scaffoldProject()`（7 基础文件 + 可选 2 份文档）。
- `src/author/checker.ts`：`checkProject()` 启发式检查。
- `src/author/{schema,run,render,index}.ts`：参数 Schema、四模式分派、Markdown 报告、`makeAuthoringTool()`。
- 配置项 `enableAuthoring`（26 个字段）；错误码 `E_ORIGINALITY_NOT_CONFIRMED`、`E_AUTHORING_DISABLED`、`E_TARGET_UNSUPPORTED`。
- `test/features-v6.mjs`（26 checks）与 `test/load.mjs` 的双工具契约（23 checks）。

### 变更

- `cordis.patch.yml` 的 `config` 从 `{}` 改为显式 `enableAuthoring: true`（附注释）；`package.json` → 0.6.0，`test` 链路加入 `features-v6`。
- 工具描述、README（新增第 11 章 + v0.6.0 限制）、维护清单（第 10 组）同步。

### 测试

| 套件 | checks | 结果 |
| --- | --- | --- |
| smoke | 37 | passed |
| features | 92 | passed |
| features-advanced | 70 | passed |
| features-v4 | 42 | passed |
| features-v5 | 48 | passed |
| features-v6（新） | 26 | passed |
| maintenance | 24 | passed |
| load | 23 | passed |
| **合计** | **362** | **0 failed** |

`tsc -p tsconfig.json` exit 0。活体验证：`scaffold` neoforge 1.21.1 写出 9 个文件、`check` 对同一工程 `0 error / 0 warning`、`snippet config` 写出 `config/LivedemoConfig.java`（未被主类名污染）；同时 `decompile_mc_mod_jar` 的 `inspect` 仍正常返回（两工具互不影响）。

### 已知限制

见 README 第 11 章与「v0.6.0 追加限制」：模板不保证一次编译通过、只支持 4 个目标组合、不生成 assets、不下载 JDK/Gradle、`check` 是启发式、`referenceDir` 只借鉴风格。

## [0.5.1] — 2026-11-16

维护轮次，主题：**坏输入不炸、缓存有上限**。工具名、24 个模式、参数与错误码均未变化，只修健壮性与资源边界。

### 修复

| 优先级 | 问题 | 修复 | 验证 |
| --- | --- | --- | --- |
| 高 | `fabric.mod.json` / `mods.toml` 被截断时整个 `inspect` 直接抛 `E_JAR_INVALID`，而加载器识别、Mixin 提取、反编译都不依赖它 | `readModMetadata` 增加降级包装：JSON/TOML 解析失败变成 `metadata.notes` + warning，继续用「无元数据」跑完 | `[7]` 截断元数据仍能 inspect，note 与 warning 都在 |
| 高 | `pruneTaskCache()` 写好了但**从未被调用**，`taskCacheMaxAgeDays` / `taskCacheMaxMb` 形同虚设，任务缓存无限增长 | 反编译前按配置清理（默认 14 天 / 4096 MB），失败静默 | `[8]` 回拨到 2020 年的缓存目录会被删除 |
| 中 | 批量任务注册表 `~/.dsh/cache/.../batches/*.json` 只增不减 | 新增 `pruneBatchRegistry()`（30 天 / 500 条），建批时调用 | `[8]` 过期指针被删除 |
| 低 | `excludePatterns` 配成逗号分隔字符串时被静默丢弃，等于关闭黑名单 | `asStringArray()` 支持数组或逗号/换行字符串 | `[9]` 字符串拆成两项 |
| 低 | `risks` 模式无命中时 next steps 文案自相矛盾 | 改为「No command / file-io / network / reflection / native call sites were found…」 | 活体 `mode="risks"` |

### 巡检结论（外部依赖）

- Vineflower `1.12.0`、CFR `0.152`、Fernflower `2.5.0.Final`、Procyon `0.6.0` 均为当前最新，无需升级；ASM 最新 `9.11.1` 但本项目零运行时依赖、自带反汇编器，故不引入。
- `@deepseek-ai/schemastery` 宿主已升至 `3.19.0`，落在 peer 范围 `^3.18.1` 内，`Config({})` 与 `normalizeConfig` 实测正常；`cordis` / `@deepseek-ai/dsh-tools` 由 DSH 宿主内提供，插件仅用 `tools.register` / `effect` / `systemPrompt.section` 三个稳定接口。
- `npm audit`：0 漏洞（dev 依赖仅 typescript 5.7.3 与 @types/node 22.20.5）。评估过 `@types/node@26`（Node 运行时为 26.10），编译同样 0 error，但 `engines.node >=22` 声明下保持 22 更诚实，故不动。
- Java 25 环境下四个后端均可反编译 Java 21 class 文件（`javac --release 21` 实造样本）。

### 测试

`npm test`：**334 checks, 0 failed**（smoke 37 / features 92 / features-advanced 70 / features-v4 42 / features-v5 48 / maintenance 24 / load 21）。maintenance 套件从 16 增至 24，新增坏元数据、缓存预算、注册表清理、配置字符串四组断言。

### 已知限制（不变）

商业加固 / 加密 jar 仍按 `E_JAR_PROTECTED` 拒绝，不做破解；签名只做摘要校验；Gradle 只是脚手架；字节码预览是自写反汇编器而非 ASM。

## [0.5.0] — 2026-11-16

功能轮次，主题：**能读能审能出工程**。工具名、`iOwnTheRights` 闸门与 0.4.0 的 16 个模式全部保持兼容，只做增量：新增 8 个模式（`mixin`/`bytecode`/`strings`/`risks`/`signature`/`graph`/`changelog`/`gradle`）、10 个核心模块、4 个配置项、4 个参数；`decompile` 结束后自动补 Gradle 工程。

### 需求对照（10 项）

| # | 能力 | 入口 | 验证方式 |
| --- | --- | --- | --- |
| 1 | Mixin 专项解析（注入点/目标类/Hook 方法） | `mode="mixin"`（读 mixins.json + 类注解，写 `mixin-report.md`） | 自动化 6 条：config 计数、`@Inject` 的 `at` 目标、`@Redirect`、`@Overwrite`、目标类、markdown 生成 |
| 2 | 字节码预览（反编译失败兜底） | `mode="bytecode"`（自写反汇编器，无 ASM 依赖） | 自动化 4 条：指令文本含 `aload_0`/`invokedynamic`、方法数、行号、`className` 过滤 |
| 3 | 批量提取硬编码字符串 | `mode="strings"`（`minLength`、导出 `.json`+`.txt`） | 自动化 4 条：唯一字符串数、去重计数、短串过滤、文件写出 |
| 4 | 风险代码扫描 | `mode="risks"`（命令/IO/网络/反射/类加载/native） | 自动化 6 条：`command`/`file-io`/`network`/`reflection`/`native` 各自命中、`highest` 分级 |
| 5 | 数字签名校验与篡改检测 | `mode="signature"`（MANIFEST 分节摘要 + `keytool` 证书） | 自动化 4 条：无签名 jar = `unsigned`；伪造摘要失配 = `modified` 且列出条目；签名文件数；`entriesChecked` |
| 6 | 反编译后自动生成 Gradle 工程 | `decompile` 自动写 5 个文件；也可 `mode="gradle"` | 自动化 4 条：`build.gradle`/`settings.gradle` 存在、含 `srcDirs`、`gradle:false` 跳过、缓存命中也补写 |
| 7 | 类引用 Mermaid 图 | `mode="graph"`（继承/实现/调用/构造边） | 自动化 4 条：`graph LR`、节点/边计数、`.mmd` 写出、`graphFormat` 生效 |
| 8 | 资源限制配置 | `maxEntryMb` / `maxConcurrentTasks` / `maxJarMb` / `maxHeapMb` | 自动化 2 条：配置归一化钳制、并发闸门（`withConcurrencyLimit`）不超限 |
| 9 | 自定义过滤黑名单 | `exclude` 参数 + `excludePatterns` 配置（glob） | 自动化 4 条：`com/example/**` 命中、资源跳过、`only` 全被拦时返回 0 文件并警告、缓存 key 随黑名单变化 |
| 10 | changelog 提取 / 无日志时用 diff 生成 | `mode="changelog"`（优先 jar 内文件，否则与 `compareWith` 旧 jar 做结构 diff） | 自动化 4 条：读 jar 内 CHANGELOG、fallback 到 diff、新增/删除类计数、markdown 写出 |

### 新增

- **class Code 读取** `core/code-reader.ts`：补 `classfile.ts` 不保留的 `Code` 属性（指令字节、异常表、行号表），解析出 `ClassCode{strings,classRefs,memberRefs,methods,pool}`，供反汇编/字符串/风险/图四个能力复用。
- **零依赖反汇编器** `core/bytecode.ts`：opcode 表 0x00–0xc9，支持 `tableswitch`/`lookupswitch`/`wide`/`invokedynamic`，常量池与行号作注释，输出与 `javap -c` / ASM `TraceClassVisitor` 同形（不引入 ASM，见「已知限制」）。
- **Mixin 深度解析** `core/mixin-analysis.ts`：读 mixins.json 拼 `package + class`，解析 `@Inject/@Redirect/@ModifyArg(s)/@ModifyVariable/@ModifyConstant/@Accessor/@Invoker/@Overwrite/@Shadow`，把被拍平的 `@At` 还原成 `{point, target, ordinal, shift}`。
- **字符串清单** `core/strings.ts`：常量池字符串聚合（去重、出现次数、出现类数），过滤描述符/纯符号，写 `strings.json` + `strings.txt`。
- **风险扫描** `core/risks.ts`：规则表（`Runtime.exec`/`ProcessBuilder`、文件流与 `Files`、`URL`/`Socket`/`HttpClient`、`Class.forName`/`Method.invoke`/`setAccessible`/`MethodHandles`、`ClassLoader.defineClass`、`System.load*`）+ 命令/URL 字面量启发式，按 severity 排序。
- **签名校验** `core/signature.ts`：`META-INF/*.SF` 判定 signed，`MANIFEST.MF` 每节摘要（sha1/256/384/512）逐条校验，`*.SF` 的 `*-Digest-Manifest` 校验 manifest 本身；`keytool -printcert -jarfile` 解析签名者。
- **Gradle 工程** `core/gradle.ts`：`settings.gradle` / `build.gradle`（java 插件、`srcDirs=['.']`、resources 映射、UTF-8、`-nowarn`、按加载器注释依赖坐标）/ `gradle.properties` / `.gitignore` / `README.md`；已存在且未 `overwrite` 时进 `skipped`。
- **类引用图** `core/graph.ts`：继承/实现边来自 class 头，调用/构造边来自常量池 `Methodref`，输出 Mermaid `graph LR`（`.mmd` + `.md`）。
- **黑名单** `core/filters.ts`：glob → 正则（`**` 跨段、`*` 单段、尾部 `/` 表示子树、点号按包分隔），类路径与资源路径共用。
- **changelog** `core/changelog.ts`：优先读 jar 内 `CHANGELOG*/CHANGES*/HISTORY*/NEWS*`；没有则与旧 jar 做类集合 + 条目 diff，生成 Markdown 摘要。
- **并发闸门** `util/limit.ts`：命名 lane + 队列 + finally 释放，`decompile` 走 `withConcurrencyLimit('decompile', maxConcurrentTasks, …)`。
- **配置**：`excludePatterns`、`maxEntryMb`、`maxConcurrentTasks`、`generateGradleProject`。
- **参数**：`exclude`、`minLength`、`graphFormat`、`gradle`。

### 修复

1. **缓存命中的 Gradle 与黑名单**：任务缓存 key 不含 `exclude`，且命中分支在 `onlyClasses` 过滤与 Gradle 生成之前就 return，导致「同一 jar 第二次调用时既没有黑名单警告、也没有 Gradle 工程」。修复：`CacheKeyParts` 增加 `exclude`（排序后参与 key）；把 Gradle 生成抽成 `generateGradleIfEnabled()`，在**新建**与**缓存命中**两条路径都调用。
2. **`only` 全被黑名单命中时仍然反编译整包**：原实现把 `only: onlyClasses.length === 0 ? undefined : onlyClasses` 传给后端，等于放开过滤。修复：直接返回 0 文件报告（`cache.reason='blacklist-filtered'`），并给出「删掉 `exclude` 里对应规则」的 next steps。
3. **`maxEntryMb` 未接进解析链路**：`strings`/`risks`/`graph`/`mixin` 统一用 `maxEntryBytes = maxEntryMb * 1MiB`，超过的 class 计入 `warnings` 而不是整次失败。

### 测试

| 套件 | 检查数 | 结果 |
| --- | --- | --- |
| `smoke.mjs` | 37 | 37 passed |
| `features.mjs` | 92 | 92 passed |
| `features-advanced.mjs` | 70 | 70 passed |
| `features-v4.mjs` | 42 | 42 passed |
| `features-v5.mjs` | 48 | 48 passed |
| `maintenance.mjs` | 16 | 16 passed |
| `load.mjs` | 21 | 21 passed |
| **合计** | **326** | **326 passed, 0 failed** |

`tsc -p tsconfig.json`：exit 0。测试用 5 个现造 fixture（deep mixin jar、risky jar、signed-tampered jar、changelog jar、复用 demo-fabric），全部由 `javac`/`jar` 在测试时生成，无二进制入库。

### 维护清单抽检（第 8 组 + v0.5.0 新增）

| 项 | 结果 |
| --- | --- |
| 四后端仍可解析（auto→vineflower；cfr/fernflower/procyon 版本非空） | ✅ 保持 |
| 加密 jar 仍被拦（`E_JAR_PROTECTED`） | ✅ 保持（v4 套件） |
| 缓存 key 稳定性（同参数同 key、不同 `exclude` 不同 key） | ✅ 新增断言 |
| Gradle 工程在缓存命中时补写 | ✅ 新增断言 |
| 黑名单命中 `only` 时返回 0 文件 | ✅ 新增断言 |
| 签名伪 jar 判 `modified` | ✅ 新增断言 |
| 历史记录不因分析模式刷屏（mode=history 不写） | ✅ 代码路径保留 |
| 反汇编器对 Java 17 `invokedynamic` 正确 | ✅ 断言 `invokedynamic` 出现 |

### 已知限制（v0.5.0）

1. 不使用 ASM：自写反汇编器不输出 `StackMapTable`、不重排常量池、不还原局部变量名表（`javap -l` 那部分）。
2. 签名只做摘要校验，不做完整 PKCS#7 验签；证书信息依赖本机 `keytool`。
3. Gradle 脚手架不含 ForgeGradle/Archimedes Loom 的版本锁定，需按 README 中给出的坐标自行补全一次。
4. `@At` 的嵌套注解（`@Constant(...)`）只保留外层注入点与字段名，不做逐参数还原。
5. `exclude` 只影响本工具的行为，不改 jar，也不影响 `inspect` 的元数据读取。
6. `maxConcurrentTasks` 是进程内闸门；批量队列的并发由 `batchConcurrency` 单独控制。

### 兼容性

- 新增模式全部是**追加**，原有 16 个模式的参数、返回字段、错误码不变。
- `mode` 的 JSON Schema enum 从 16 值扩到 24 值；`required` 仍为 `["iOwnTheRights"]`。
- 新增报告字段均为可选（`mixinAnalysis`/`bytecode`/`strings`/`risks`/`signature`/`graph`/`changelog`/`gradle`），旧调用方按需读取即可。
- `decompile` 默认会多写 5 个 Gradle 文件到输出目录；如需保持 0.4.0 的产物形态，传 `"gradle": false` 或在配置里关 `generateGradleProject`。

## [0.4.0] — 2026-11-15

功能轮次，主题：**能判能不能编、能看依赖、能出图、能打包、能留痕**。工具名、`iOwnTheRights` 闸门与 0.3.0 的 11 个模式全部保持兼容，只做增量：新增 5 个模式（`dependencies`/`uml`/`metadata`/`package`/`history`）、1 个错误码、1 个配置项、4 个参数。

### 需求对照（12 项）

| # | 能力 | 入口 | 验证方式 |
| --- | --- | --- | --- |
| 1 | 加密/混淆/损坏预检，**拦截无效任务** | `mode="preflight"`（含 `encryption` + `[high] ENCRYPTED_CLASSES`）；`decompile` 默认拒绝并抛 `E_JAR_PROTECTED` | 活体：合成加密 jar 预检 `encrypted`、反编译被拒；自动化 3 条 |
| 2 | 多 Jar 队列，暂停/继续 | `mode="batch"` + `batch-control`（`pause`/`resume`/`cancel`） | 自动化：建 2 job → pause → resume |
| 3 | 识别模组依赖（Forge/Fabric） | `mode="dependencies"` | 活体：Fabric 出 `fabricloader`/`minecraft`；自动化：Forge 出 `minecraft` |
| 4 | tiny / srg / mcp 映射还原名称 | `mappingsSource` + `mappingsPath`（TINY v1/v2、TSRG、ProGuard、MCP CSV） | 自动化：`f_10_ → thing` 套用、离线 `.tiny` 被接受 |
| 5 | 双版本代码差异 | `mode="diff"`，`compareWith` 支持目录**或第二个 jar** | 自动化：改一行 → `changed≥1`；活体脚本：jar-vs-jar 比较 3 文件、HTML 已写 |
| 6 | 类继承 UML（PlantUML/Markdown） | `mode="uml"` + `umlFormat` | 活体：3 类型 / 5 关系 / 2 包，`.puml` + `.md` |
| 7 | 全源码关键词搜索 | `mode="search"` | 自动化：`DemoMod` 命中 > 0 |
| 8 | 单独提取贴图/模型/语言/配置 | `mode="resources"` + `resourceTypes`/`listOnly` | 自动化：`lang`+`json` 命中 > 0 |
| 9 | 元文件可视化解析 | `mode="metadata"` | 活体脚本：`loader=fabric`、9 个字段、写出 Markdown |
| 10 | 分层 zip（源码/资源/元信息） | `mode="package"` + `packagePath` | 活体：11 entries（sources 3 / resources 5 / meta 3） |
| 11 | 持久化任务日志 | 自动写 JSONL（每次调用），`mode="history"` 查询 | 活体：27 条记录、最近 6 条；自动化：total/entry 断言 |
| 12 | 自动过滤冗余文件 | `slim: true` | 自动化：合成树删 3 个（`package-info`/空文件/重复）；活体：干净 fixture 删 0（无可删项，符合预期） |

### 新增

- **加密/加固判定** `core/encryption.ts`：类文件魔数不是 `CAFEBABE` 记为 `badClassMagic`；类 >2 KB 熵 >7.75、资源 >4 KB 熵 >7.6 记为高熵；命中 Allatori/Zelix/Stringer/Skidfuscator/qProtect/Branchlock/Binshield/DashO/Excelsior 标记记为 `packerSignals`；结果分 `clean`/`suspicious`/`encrypted`，`shouldBlockDecompile()` 决定是否拦截。
- **依赖清单** `core/dependencies.ts`：Fabric `depends`/`recommends`/`suggests`/`breaks`/`conflicts`、Quilt `quilt_loader.*`、Forge/NeoForge `[[dependencies.<ownId>]]`、`mcmod.info` 的 `dependencies[]`，统一成 required/optional/incompatible，带版本范围、side、ordering、来源。
- **UML 导出** `core/uml.ts`：`collectTypes`（跳过 `META-INF`、`module-info`、`package-info`）+ PlantUML（`@startuml`、按包分组、`A <|-- B` / `I <|.. C`）+ Markdown 清单。
- **元数据可视化** `core/metadata-view.ts`：字段表、entrypoints、依赖、mixin 配置、accessWidener、未知顶层键、原文截断，写 `metadataView.markdownPath`。
- **分层打包** `core/zipper.ts` + `core/packaging.ts`：自研 zip 写入（deflate，压缩不划算时 store，UTF-8 名）；布局固定 `sources/`、`resources/`、`meta/`，自带 `meta/metadata.md`。
- **任务历史** `core/history.ts`：JSONL 追加、4 MB 轮转为 `.1`、`readHistory` 容忍坏行；写入包在 try/catch 里，失败不影响工具调用。
- **冗余精简** `core/slim.ts`：删 `package-info.java`、`module-info.java`、空文件、只有包声明/import 的文件、内容相同的重复文件（保留路径较短者），报告 `removed`/`bytesFreed`/样本。
- **diff 支持两个 jar**：`compareWith` 指向 jar 时先用当前后端反编译到临时树再比对，并在 warnings 里说明用了哪个后端、写了多少文件。
- **配置**：`historyLogPath`（空 = `~/.dsh/cache/dsh-mc-decompiler/history.jsonl`）。
- **参数**：`umlFormat`、`packagePath`、`slim`、`historyLimit`。
- **错误码**：`E_JAR_PROTECTED`。

### 修复

- `packageMod` 用 `readModMetadata(archive, 'unknown')`，导致 `meta/metadata.md` 永远不生成；改为先 `detectLoader` 再按真实加载器解析。
- `diff` 左树缺省时要求调用方手工准备目录；改为 `outputDir` 以 `.html` 结尾时视为 HTML 目标，否则左树缺失就先反编译 `jarPath`。
- 预检报告的 `risks` 不含加密阻断项；现补 `ENCRYPTED_CLASSES`（high）并同步 `recommendation`，与 `encryption` 段一致。

### 测试

| 套件 | checks | 结果 |
| --- | --- | --- |
| `test/smoke.mjs` | 37 | 全绿 |
| `test/features.mjs` | 92 | 全绿 |
| `test/features-advanced.mjs` | 70 | 全绿 |
| `test/features-v4.mjs`（新增） | 42 | 全绿 |
| `test/maintenance.mjs` | 16 | 全绿 |
| `test/load.mjs` | 21 | 全绿 |
| **合计** | **278** | **0 failed** |

- `tsc -p tsconfig.json`：exit 0，无告警。
- 新增 `test/features-v4.mjs` 覆盖：加密 jar 拦截、batch 暂停/恢复、Fabric/Forge 依赖、MCP CSV 别名、离线 TINY、双树 diff + HTML、UML 双格式、搜索、资源、元数据 Markdown、分层 zip 四层断言、历史追加与 `history` 模式、slim 三类冗余。
- 活体验证（插件重载后真实调用）：`preflight` 判 `encrypted`；`decompile` 被 `E_JAR_PROTECTED` 拦下且 `Hint:` 可见；`dependencies` 2 条 required；`uml` 3 类型/5 关系/2 包；`decompile` 命中缓存 3 files/1.4 KB；`package` 11 entries；`history` 27 条。
- 详细记录：[docs/reports/2026-11-15-v040-feature-test-report.md](docs/reports/2026-11-15-v040-feature-test-report.md)。

### 维护清单（`docs/maintenance/checklist.md` 第 8 组）结果

| 抽检项 | 结果 |
| --- | --- |
| 加密 jar：`preflight` 出 `encrypted` + high 风险 | ✅ 活体 |
| 加密 jar：`decompile` 抛 `E_JAR_PROTECTED` 且 `Hint:` 可见 | ✅ 活体 |
| `dependencies`：Fabric 含 `minecraft`/`fabricloader`，Forge 含 `minecraft` | ✅ 活体 + 自动化 |
| `uml`：`.puml` 含 `@startuml`/`@enduml`，另有 `.md` | ✅ 活体 |
| `metadata`：`markdownPath` 存在且是表格 | ✅ 脚本（9 字段） |
| `package`：zip 含 `sources/`、`resources/`、`meta/`、`meta/metadata.md` | ✅ 活体 + 自动化 |
| `history`：返回最近记录，无需 `jarPath` | ✅ 活体（27 条） |
| `slim`：删除冗余且 `bytesFreed > 0` | ✅ 自动化（合成树删 3）；干净 fixture 删 0 属预期 |
| `compareWith` 指向第二个 jar 能自动反编译再 diff | ✅ 脚本（比较 3 文件） |

收尾检查：`npm test` 278 全绿 ✅；`tsc` exit 0 ✅；包内 `node_modules` 已移出 ✅；工作区无 `.v4live`/`.probe` 等临时产物 ✅。

### 已知限制

1. 加密/加固**只识别不解密**；`force:true` 也只会得到残缺产物，商业保护不在支持范围。
2. 混淆判定是类名形态启发式，可能把混淆严重的正常模组判成 `lightly-obfuscated`（只提示，不阻断）。
3. `slim` 只处理明显冗余，不做跨文件引用分析。
4. UML 只画继承/实现，不画字段关联；默认最多 4000 个类。
5. `package` 的 `sources/` 取指定反编译目录；目录不存在时 zip 只有资源与元信息（带 warning）。
6. 依赖只读元数据，不解析字节码引用；JiJ 内嵌依赖归到 `notes`。
7. 历史日志是 best-effort，写盘失败不影响调用，偶尔会缺记录。
8. `downloadVanillaJar` 仍为预留开关（默认关）。

### 兼容性

- 参数只增不改；`required` 仍是 `["iOwnTheRights"]`，除 `batch` 三模式与 `history` 外 `jarPath` 仍必填。
- 0.3.0 的 11 个模式、四后端、缓存与审计行为未变；新增字段全部可选，旧报告消费方不受影响。

## [0.3.0] — 2026-11-15

功能轮次，主题：**从"能反编译"扩展到"能评估、能换刀、能批量、能留痕"**。原有工具名、`iOwnTheRights` 闸门与既有模式全部保持兼容。

### 新增

- **预检** `mode: "preflight"`：zip 健康度、条目/类/资源计数、加载器与置信度、字节码主版本 → 推断 Java 版本、MC 版本候选、混淆评估（`clean`/`lightly-obfuscated`/`heavily-obfuscated`/`protected`）、完整性风险（0 字节条目、重复条目、签名、路径穿越、嵌套 jar）与建议列表。不需要 Java。
- **四后端**：`decompiler` = `auto`/`vineflower`/`fernflower`/`cfr`/`procyon`，`decompilerPath` 可覆盖单个后端；`vendor/` 内置四份 jar。Fernflower 的 jar 输出会自动解包；每家后端的限制写进 `DecompilerInfo.limitations`。
- **原版依赖挂载**：`findVanillaJars` 扫描 `MC_JAR`/`MINECRAFT_JAR`、`.minecraft/versions`、`%APPDATA%\.minecraft`、`~/.minecraft`、macOS 路径与配置的 `minecraftJarsDir`，按 `mcVersion` 匹配后并入 `-e=`；缺失只 warning。`downloadVanillaJar` 预留（默认关）。
- **资源提取** `mode: "resources"`：`json`/`lang`/`model`/`texture`/`shader`/`sound`/`structure`/`text`/`other` 分类，`listOnly` 只列不写，`safeJoin` 防路径穿越。
- **源码 diff** `mode: "diff"`：行级 LCS（先裁公共前后缀，超 1M 格退回整段替换），输出 added/removed/changed/unchanged 与 hunk 数，可写 HTML。
- **在线预览** `mode: "preview"`：单文件自包含 HTML，Java 词法高亮（关键字/字符串/注释/数字/注解），空输入报 `E_PREVIEW_EMPTY`。
- **批量队列** `mode: "batch"` + `batch-status`/`batch-control`：状态 JSON 原子落盘并注册到 `~/.dsh/cache/dsh-mc-decompiler/batches/`，支持暂停、取消、按 id 查询；进程重启后未跑完的 job 会被如实标为 failed 并暂停。
- **任务缓存**：key = sha256 + 模式 + 后端 + 输出格式 + 映射来源/摘要 + MC 版本 + `only` + 改名选项 + `includeResources`；命中直接复制产物并标记 `durationMs: 0`；按 `taskCacheMaxAgeDays`/`taskCacheMaxMb` 清理。
- **合规审计**：每次调用追加 JSONL（时间、工具、模式、jar、sha256、反编译器、输出目录、allowed/denied）；`auditSummary()` 返回统计；报告内新增 `compliance` 段。
- 配置新增 12 项：`decompiler`、`fernflowerPath`、`cfrPath`、`procyonPath`、`minecraftJarsDir`、`autoMountVanilla`、`downloadVanillaJar`、`taskCacheDir`、`taskCacheMaxAgeDays`、`taskCacheMaxMb`、`batchConcurrency`、`auditLogPath`。
- 错误码新增：`E_DECOMPILER_MISSING`、`E_DECOMPILER_INVALID`、`E_BATCH_NOT_FOUND`、`E_BATCH_INVALID`、`E_PREVIEW_EMPTY`。

### 变更

- `required` 从 `["iOwnTheRights","jarPath"]` 改为 `["iOwnTheRights"]`：`batch` 三个模式用 `jobs`，其余模式仍要求 `jarPath`（解析器校验）。
- 报告字段 `jar`/`loader`/`environment` 变为可选（批量报告没有单个 jar 的事实）；`mode` 扩到 11 值。
- 默认任务缓存目录从会话工作目录改为 `~/.dsh/cache/dsh-mc-decompiler/tasks`，避免在用户工作区里生成 `.dsh-cache`。

### 修复

- 缓存命中时补齐 `mappings` 段（含 `renamedFiles`/`rewrittenFiles`/`samples`），此前命中会丢掉反混淆统计。
- `resolveDecompiler` 接受部分配置对象（测试只传 `{}` 不再抛 `undefined.trim()`）。
- 三个无 `Main-Class` 的 jar 一律用 `java -cp <jar> <mainClass>` 调用。
- Procyon 的版本号在 manifest 与文件名都缺失时回退到 `0.6.0`（同理 CFR `0.152`、Fernflower `2.5.0.Final`）。
- 报告里 `**Environment**` 不再在没有 Java/反编译器时输出一行 `*`；后端名与版本不重复显示（`CFR 0.152` 而不是 `CFR 0.152 0.152`）。

### 测试

- 新增 `test/features-advanced.mjs`（70 checks）：预检、资源、四后端解析与三种真反编译、任务缓存（miss/hit/force/prune）、diff+preview、vanilla 发现、批量队列、审计。
- 全量：`smoke 37 + features 92 + features-advanced 70 + maintenance 16 + load 21 = 236 checks, 0 failed`；`tsc -p tsconfig.json` exit 0。

## [0.2.0] — 2026-11-08

维护巡检轮次，主题：**可诊断、有上限、跟随 MC 26.x 的映射现实**。

### 新增

- 配置项 `maxJarMb`（默认 2048，0 关闭）：超过上限的 jar 在 `stat` 之后、`hashFile` 之前直接拒绝，错误码 `E_JAR_TOO_LARGE`，避免超大文件把解析/哈希拖死。
- 配置项 `cacheDir`、`cacheMaxAgeDays`（默认 30）、`cacheMaxMb`（默认 512）：映射缓存目录可自定义，并按 mtime LRU 自动清理。
- `pruneCache(cacheDir, { maxAgeDays, maxBytes, now })`：公开 API，返回 `{ removed, bytesFreed }`。
- `MappingTable.warning`：映射降级时的结构化提示，由 `execute` 升级为报告 `warnings`。
- 空 jar / 截断 jar 的 `E_JAR_INVALID` 增加可操作 hint（重新下载、检查 `.part`/解包目录）。
- 未在 `fabric.mod.json` 声明的 `.accesswidener` 从条目列表兜底识别，并在 `metadata.notes` 注明来源。
- 只有嵌套 jar（JiJ）的包，warning 改为「N 个嵌套 jar，请单独解出反编译」。
- 测试套件 `test/maintenance.mjs`（16 checks）与 npm script `maintenance`。

### 修复

- **Minecraft 26.1+ 停止发布官方 `client_mappings`**：`E_MAPPINGS_MISSING` 的 hint 由「pre-1.14 才没有」改为「26.1+ 已停发，改用 yarn 或本地 mappingsPath」，避免对 26.x 用户误导。
- **SRG 静默降级**：`loadSrg` 在拿不到 Mojang 表时不再静默返回 obf→SRG，而是写入 `warning`：「成员名仍是 SRG（m_/f_），类名仍会映射」，并建议 `yarn` 或 `mappingsPath`。
- **错误 hint 在宿主边界丢失**：宿主只渲染 `Error: <message>`，`DecompileError.hint` 之前到不了模型。现在 `makeTool` 的 execute 统一包装，message 追加 `Hint: …`，同时保留 `code`（活体复验：空 jar 报错后能看到「重新下载」提示）。

### 变更

- `ErrorCode` 新增 `E_JAR_TOO_LARGE`（稳定 API，测试断言依赖该字符串）。
- `LoadMappingsOptions` 新增 `cacheMaxAgeDays`、`cacheMaxBytes`（均可选，缺省不清理）。
- `test` 脚本链路：`build → fixtures → smoke → features → maintenance → load`。

### 文档

- README 补「映射与缓存的版本注意事项」矩阵（1.14–1.21.x vs 26.1+，Mojang/Forge/Fabric 三列可用性）。
- README 配置块补 4 个新配置项；错误码表补 `E_JAR_TOO_LARGE`；已知限制补 5 条（缓存 TTL、`maxJarMb`、26.1+ 映射、空/截断/嵌套 jar、accesswidener 兜底）。
- 新增 `docs/maintenance/2026-11-08.md`：合规声明 + 11 项风险清单 + 补丁表 + 164 checks 结果 + 下次重点。

### 测试

`tsc` exit 0；smoke 37 / features 92 / maintenance 16 / load 21 = **166 passed, 0 failed**。

## [0.1.0] — 2026-11-06

首个可用版本：`decompile_mc_mod_jar` 工具（inspect / decompile / structure / search 四模式）、Fabric/Quilt/Forge/NeoForge 识别、Mixin 与 refmap 解析、Vineflower 1.12.0 集成、映射下载与反混淆（ProGuard/TSRG/TINY，含 owner 限定成员改写与 mixin 注解字符串改写）。
