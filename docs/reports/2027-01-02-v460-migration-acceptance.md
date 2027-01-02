# v4.6.0 真实多加载器 migration-check 验收报告

- 日期：2027-01-02（Asia/Shanghai）
- 版本：v4.6.0
- 结论：**通过验收并记录一项既有多模块扫描限制。** Forge 发布线已核对至 `'68'`（`26.4.1`），暂无新增唯一映射；`MC_VERSION_COARSE` 文案与 `recommendation` 联动已更新并有离线回归；Cloth Config 与 JEI 两个真实多加载器工程跑通了 `migration-check`：autoProbe 默认目标不在 `FORWARD_TARGETS` 时如实 1/4 跳过，显式传入受支持的 `loader + mcVersion` 后四次均 4/4 完成。未修改 `migration-check` 业务代码；未移除任何 v3.x 别名。

## 1. 验收环境与样本

- 工作区：`D:\works\dsh-mc-decompiler`；基线 `b7b9de3`（v4.5.0 改动已提交并推送，开工时工作区干净）。
- 运行时：Windows / Node.js v26.10.0 / TypeScript 编译通过（`tsc -p tsconfig.json`）。
- 真实样本（本地已解压，位于 `%TEMP%\v460-regression`）：

| 样本 | 本地路径 | 来源/版本 | 结构 |
|---|---|---|---|
| Cloth Config | `%TEMP%\v460-regression\cloth-config\cloth-config-23892946cc3a0d82065fe7b515ed1d257c8ee804` | commit `23892946cc3a0d82065fe7b515ed1d257c8ee804` | 4 个模块条目（根、`common`、`fabric`、`forge`）；4 个 Groovy `build.gradle`；150 个 `.java`（根下无 `src/main/java`；`common`/`fabric`/`forge` 下共 150 个）；0 个 recipe JSON；无 `gradle/libs.versions.toml` |
| JustEnoughItems | `%TEMP%\v460-regression\jei\JustEnoughItems-7ddc4983ab7375ef5b4a4625fa1f09cfe2dacb9a` | commit `7ddc4983ab7375ef5b4a4625fa1f09cfe2dacb9a` | 10 个模块条目（根、`Changelog`、`Common`、`Fabric`、`NeoForge`、`VanillaServer`、`Library`、`Debug`、`Gui`、`buildSrc`）；10 个 Kotlin `build.gradle.kts`；1286 个 `.java`；2 个 recipe JSON（均在 `Debug/src/main/resources/data/jei/recipe/`）；无 `gradle/libs.versions.toml` |

- 说明：两个工程均没有 `gradle/libs.versions.toml`，因此真实样本只覆盖 Groovy 与 Kotlin DSL 的 `dependency-check` 解析；version catalog 解析仍由离线合成套件 `test/v430-gradle-deps.mjs`（7 项）覆盖。semantic-migrate 统计的 154 个文件是它遍历到的 `.java` 与 Gradle 脚本总数，大于纯 `.java` 计数 150，口径不同。

## 2. 目标要求 → 验证方式

| 目标 | 改动/核对位置 | 验证方式 |
|---|---|---|
| 维护 `FORGE_MAJOR_MINECRAFT` | `src/core/minecraft-version.ts:226–270`（本次**未改表**） | 2027-01-02 核对官方 `https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json` 与 `https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml`；`test/v460-polish.mjs` 断言 `67→26.4`、`68→26.4.1`、`69` 不猜测 |
| `MC_VERSION_COARSE` 用户引导 | `src/core/preflight.ts` 的 `runPreflight` | `test/v460-polish.mjs` 5 项 + `test/v450-version-hints.mjs` 8 项兼容性回归；合成 JAR 检查 `message` 与首条 `recommendation` |
| 真实多加载器 `migration-check` | `src/workspace/workflows.ts` 的 `migration-check` 预设与 `src/audit/pipeline.ts` 透传逻辑（本次验收未改业务代码） | 直接 `runWorkspace` 调 `migration-check`：2 个工程各跑 auto 默认 + 2 组显式受支持目标，共 6 次；另直接 `runForward` 跑 `dependency-check` 核对模块/构建文件/依赖口径 |
| 收尾与约束 | `package.json`、`src/common/version.ts`、`CHANGELOG.md`、`README.md`、`docs/FULL-SOURCE.md`、`docs/maintenance/checklist.md`、`docs/reports/README.md` | `npm test`、`node scripts/gen-full-source.mjs --check`、`git diff --check`；保留 v3.x 别名，不做业务范围外重构 |

## 3. 覆盖矩阵

| 样本/场景 | loader 与 mcVersion | `migration-check` 结果 | 备注 |
|---|---|---|---|
| Cloth Config auto | `fabric 1.19.1`（来自 `gradle.properties`） | `ok:true`，1/4 阶段（dependency-check 完成；其余 3 阶段跳过） | autoProbe `loaders=[fabric, forge]`、`modId=cloth-config` |
| JEI auto | `neoforge 26.4`（来自 `gradle.properties`） | `ok:true`，1/4 阶段（同上） | autoProbe `loaders=[neoforge, fabric]`、`modId=jei` |
| Cloth 显式 `fabric 1.21.1` | `fabric 1.21.1`（override） | `ok:true`，4/4 阶段 | dependency-check + recipe-audit + semantic-migrate + cross-platform-precheck |
| Cloth 显式 `forge 1.20.1` | `forge 1.20.1`（override） | `ok:true`，4/4 阶段 | 同上；recipe-audit 额外给出 `RECIPE_LOADER_MISMATCH` info |
| JEI 显式 `neoforge 26.1` | `neoforge 26.1`（override） | `ok:true`，4/4 阶段 | 同上；semantic-migrate 识别 1296 个文件 |
| JEI 显式 `neoforge 1.21.1` | `neoforge 1.21.1`（override） | `ok:true`，4/4 阶段 | 同上 |
| `dependency-check`（Cloth/JEI） | 与 `migration-check` 相同工程 | `ok:true`，0 冲突 | Cloth 4 个 Groovy 构建文件 / 16 条声明；JEI 10 个 Kotlin 构建文件 / 8 条声明 |
| `test/v460-polish.mjs` | — | 5/5 通过 | Forge 映射边界、粗版本文案、recommendation 三分支 |
| `test/v450-version-hints.mjs` | — | 8/8 通过 | 新文案未破坏旧断言 |
| `test/v430-gradle-deps.mjs` | — | 7/7 通过 | catalog/Groovy/Kotlin 合成回归（本次未改） |

## 4. 首跑中的现象与定位

1. **autoProbe 目标不在 `FORWARD_TARGETS`，后 3 阶段为设计内跳过。**
   - Cloth 的 `gradle.properties` 给出 `minecraft_version=1.19.1`（支持 1.19–1.19.2），autoProbe 因此得到 `fabric 1.19.1`；JEI 的 `gradle.properties` 给出 `minecraftVersion=26.4`，autoProbe 得到 `neoforge 26.4`。
   - `pipeline.ts` 仅在探测结果精确匹配 `FORWARD_TARGETS` 时构造 forward target（Cloth 的 `fabric 1.19.1` 与 JEI 的 `neoforge 26.4` 均不在表内），所以 recipe-audit、semantic-migrate、cross-platform-precheck 被跳过，并各给出一条 warning `PIPELINE_FORWARD_TARGET_UNSUPPORTED`，summary 如实显示 `1/4 stage(s) ran`。这是当前契约的保守行为，不是崩溃，也不应伪造探测结果；验收通过显式传入受支持目标验证完整链路。
2. **显式覆盖后全部阶段可运行。** 给 `runWorkspace` 传 `args.mcVersion` 与 `args.loader` 后，autoProbe 的 `mcVersionSource` 显示 `override`，`loaders` 仍保留扫描到的多加载器集合（Cloth `[fabric, forge]`、JEI `[neoforge, fabric]`），`modId` 不变；4 个阶段的路由 target 与传参一致，无报错。
3. **多模块工程的“根目录扫描”缺口（已记录，本版未修）。**
   - 现象：Cloth 与 JEI 都没有根目录 `src/main/java`；JEI 在 `Debug/src/main/resources/data/jei/recipe/` 下确有 2 个配方 JSON（`diamond_shield_decoration.json`、`gold_shield_decoration.json`），但 recipe-audit 报告 `0 recipe file(s)` 并给 warning `RECIPE_NONE_FOUND`；cross-platform-precheck 两个工程都报告 `nothing to check — 0 error(s), 1 warning(s)` / `COMPAT_NO_SOURCES`。
   - 原因：recipe-audit 的 `scanProject` 用根目录相对路径谓词匹配 `src/main/resources/data/`；cross-platform-precheck 的 `projectSources(context.root, ...)` 只扫根部 `src/main/java`。它们的递归遍历若从子模块进入，相对路径带模块前缀，谓词匹配不上；无根 `src/main/java` 时直接无可扫源码。semantic-migrate 递归遍历整个工程，因此能看到 154 / 1296 个文件。
   - 影响：对真实多模块工程的 recipe-audit 与 cross-platform-precheck 会产生假阴性（漏报）与 `RECIPE_NONE_FOUND` / `COMPAT_NO_SOURCES` 提示；dependency-check 与 semantic-migrate 不受此点影响。修复需要统一多模块扫描根或改造共享 `projectSources`，会触及 recipe-audit、cross-platform-precheck 乃至其他工程模式，超出本轮“最小 polish”范围，留待后续版本评估，不在 v4.6.0 擅自扩大改动。

## 5. 完整实测结果

### 5.1 Forge 发布线核对（未改 `FORGE_MAJOR_MINECRAFT`）

- 2027-01-02 拉取官方 `promotions_slim.json`：键含 `26.4-latest: 67.0.8`、`26.4.1-latest: 68.0.4`；历史歧义键 `1.20.3-latest: 49.0.2` 与 `1.20.4-latest: 49.2.13` 同属 49 线，仍不填入。
- 官方 Maven `maven-metadata.xml` 共 5140 个版本；`68` 线已发布 `26.4.1-68.0.0`、`26.4.1-68.0.1`、`26.4.1-68.0.2`、`26.4.1-68.0.4`；尾部唯一主版本线到 `68` 为止，**没有已发布主版本号 > 68**。
- 因此 `FORGE_MAJOR_MINECRAFT` 保持到 `'68': '26.4.1'`，结论为：**已核对至 `'68'`（`26.4.1`），暂无新增唯一映射**。未发布的 `69` 在 `test/v460-polish.mjs` 中仍返回 `undefined`，避免猜测。

### 5.2 `MC_VERSION_COARSE` 改前 / 改后

改前 `message`：

> `Minecraft ${selectedVersion.value} comes from "${selectedVersion.constraint}" (${selectedVersion.source}), which is a bound rather than a target; mappings downloaded for it may be older than the jar.`

改后 `message`：

> `Minecraft ${selectedVersion.value} comes from "${selectedVersion.constraint}" (${selectedVersion.source}), which is a lower bound or coarse range rather than a target version; pass mcVersion explicitly to mode="decompile", or mappings for this bound may be too old and members added since will stay obfuscated.`

改前 recommendation：只要非 native，第一条统一为 `Run mode="decompile"${obfuscation.verdict === 'clean' ? '' : ' with mappingsSource (auto) and mcVersion'} to write sources.`；改后新增分支：当存在 `MC_VERSION_COARSE`（即 `selectedVersion !== undefined && isCoarseMinecraftVersionHint(selectedVersion.kind)`）且 `!obfuscation.native && obfuscation.verdict !== 'clean'` 时，首条建议为：

> `Run mode="decompile" with mappingsSource (auto) and an explicit mcVersion to write sources — do not rely on the lower bound, or newer members may stay obfuscated.`

受保护、`accessWidener`、嵌套 JAR、签名等其余 recommendation 条目保留原顺序与文案；native 和 clean 分支未变。`test/v460-polish.mjs` 对 message（含 value / constraint / source / “lower bound or coarse range” / 显式 `mcVersion` / “mappings … too old” 后果）与三条 recommendation 分支共 5 项全部通过；`test/v450-version-hints.mjs` 8 项通过。

### 5.3 `migration-check` auto 运行

| 工程 | probe.loader | probe.loaders | modId | mcVersion（来源） | 总耗时 | dependency-check | recipe-audit | semantic-migrate | cross-platform-precheck | 结果 |
|---|---|---|---|---|---|---|---|---|---|---|
| Cloth Config | `fabric` | `[fabric, forge]` | `cloth-config` | `1.19.1`（`gradle.properties`） | 73 ms | 62 ms：16 decl / 0 reg / 0 conflict | 跳过 0 ms（目标 `fabric 1.19.1` 不支持） | 跳过 0 ms（同） | 跳过 0 ms（同） | `ok:true`，1/4；3×`PIPELINE_FORWARD_TARGET_UNSUPPORTED` |
| JustEnoughItems | `neoforge` | `[neoforge, fabric]` | `jei` | `26.4`（`gradle.properties`） | 438 ms | 408 ms：8 decl / 2 reg / 0 conflict | 跳过 0 ms（目标 `neoforge 26.4` 不支持） | 跳过 0 ms（同） | 跳过 0 ms（同） | `ok:true`，1/4；3×`PIPELINE_FORWARD_TARGET_UNSUPPORTED` |

auto findings 口径：Cloth `dependency-check` 产出 `DEP_CLEAN` 与 `DEP_DUPLICATE` info（`me.shedaniel.cloth:basic-math is declared 2 times (modApi, include)`）；JEI 仅 `DEP_CLEAN` info。被跳过阶段没有 recipe/semantic/compat 明细 findings。

### 5.4 `migration-check` 显式目标（`mcVersionSource=override`）

| 工程与目标 | 总耗时 | dependency-check | recipe-audit | semantic-migrate | cross-platform-precheck | 发现码（明细） |
|---|---:|---|---|---|---|---|
| Cloth `fabric 1.21.1` | 209 ms | 69 ms；16 decl / 0 reg / 0 conflict | 50 ms；0 recipe / 0 pre-1.20.5 / 0 unknown id / 0 unknown tag；0 error / 1 warning / 1 info | 48 ms；271 changes / 154 files（fabric 1.21.1） | 19 ms；`nothing to check — 0 error(s), 1 warning(s)` | recipe：`RECIPE_NONE_FOUND`、`RECIPE_REGISTRY_UNSCANNED`；semantic：`SEM_CLIENT_ONLY_IN_COMMON`×10、`SEM_RESOURCELOCATION_CTOR`×3、`SEM_REGISTRY_ROOT`×11（共 24 条 warning，无 error）；compat：`COMPAT_NO_SOURCES` warning；dep：`DEP_CLEAN` + `DEP_DUPLICATE` info |
| Cloth `forge 1.20.1` | 184 ms | 60 ms；16 decl / 0 reg / 0 conflict | 48 ms；0 recipe / 0 unknown；0 error / 1 warning / 2 info | 49 ms；234 changes / 154 files（forge 1.20.1） | 17 ms；0 error / 1 warning | recipe：`RECIPE_NONE_FOUND`、`RECIPE_REGISTRY_UNSCANNED`、`RECIPE_LOADER_MISMATCH`（项目像 fabric，目标 forge 1.20.1）；semantic：`SEM_CLIENT_ONLY_IN_COMMON`×24；compat：`COMPAT_NO_SOURCES`；dep：`DEP_CLEAN` + `DEP_DUPLICATE` |
| JEI `neoforge 26.1` | 1193 ms | 400 ms；8 decl / 2 reg / 0 conflict | 323 ms；0 recipe / 0 unknown；0 error / 1 warning | 415 ms；436 changes / 1296 files（neoforge 26.1） | 34 ms；0 error / 1 warning | recipe：`RECIPE_NONE_FOUND`；semantic：`SEM_CLIENT_ONLY_IN_COMMON`×24；compat：`COMPAT_NO_SOURCES`；dep：`DEP_CLEAN` |
| JEI `neoforge 1.21.1` | 950 ms | 373 ms；8 decl / 2 reg / 0 conflict | 229 ms；0 recipe / 0 unknown；0 error / 1 warning | 296 ms；436 changes / 1296 files（neoforge 1.21.1） | 34 ms；0 error / 1 warning | 同上（recipe `RECIPE_NONE_FOUND`、semantic 24×`SEM_CLIENT_ONLY_IN_COMMON`、compat `COMPAT_NO_SOURCES`、dep `DEP_CLEAN`） |

四次显式目标运行均 `ok:true`，summary 为 `migration-check: 4/4 stage(s) ran`；`probe.mcVersionSource` 均为 `override`，各阶段实际 target 与传入的 `loader + mcVersion` 一致，无异常抛错；recipe-audit 输出内嵌 target（如 `for fabric 1.21.1` / `for forge 1.20.1` / `for neoforge 26.1` / `for neoforge 1.21.1`）与 semantic-migrate 输出 target 同步，证明 `target` 透传生效。

### 5.5 `dependency-check` 读数明细（v4.6.0 直接调用）

| 工程 | 模块条目（`data.modules`） | 构建文件（`data.buildFiles`） | 依赖声明 / 注册 / 冲突 | findings | `libs.versions.toml` |
|---|---|---|---|---:|---|
| Cloth Config | `["", "common", "fabric", "forge"]`（4） | `build.gradle`、`common/build.gradle`、`fabric/build.gradle`、`forge/build.gradle`（4 个 Groovy；0 个 kts） | 16 / 0 / 0 | `DEP_CLEAN`、`DEP_DUPLICATE`（basic-math 在 modApi/include 声明 2 次） | 无 |
| JustEnoughItems | `["", "Changelog", "Common", "Fabric", "NeoForge", "VanillaServer", "Library", "Debug", "Gui", "buildSrc"]`（10） | 10 个 `build.gradle.kts`（0 个 Groovy） | 8 / 2 / 0 | `DEP_CLEAN` | 无 |

两工程 `data.catalogErrors` 均为空，`DEP_VERSION_CONFLICT` / `DEP_LOADER_MIX` 均未出现。Cloth 的 `build.gradle` 多加载器声明没有产生冲突误报；JEI 的 Kotlin DSL 子工程均被发现。

### 5.6 多模块扫描缺口复现证据

- 文件系统实测：Cloth 工程根 `src/main/java` 不存在；子模块 `common`、`fabric`、`forge` 各有 `src/main/java`，工程内 `.java` 共 150 个（含少量非主源码）；recipe JSON 0 个。JEI 工程根 `src/main/java` 不存在；`Common`、`Debug`、`Fabric`、`Gui`、`Library`、`NeoForge` 有 `src/main/java`，工程内 `.java` 共 1286 个；recipe JSON 2 个，实际路径：
  - `Debug/src/main/resources/data/jei/recipe/diamond_shield_decoration.json`
  - `Debug/src/main/resources/data/jei/recipe/gold_shield_decoration.json`
- 工具实测（JEI `neoforge 26.1`）：recipe-audit 输出 `0 recipe file(s), 0 pre-1.20.5 result field(s), 0 unknown id(s), 0 unknown tag(s) for neoforge 26.1 — 0 error(s), 1 warning(s)`，finding `RECIPE_NONE_FOUND`；`cross-platform-precheck` 输出 `nothing to check — 0 error(s), 1 warning(s)`，finding `COMPAT_NO_SOURCES`。Cloth 无 recipe JSON，因此其 `RECIPE_NONE_FOUND` 属真实结果；但同样因无根 `src/main/java` 触发 `COMPAT_NO_SOURCES`，跳过对 150 个模块 Java 文件的兼容检查。semantic-migrate 则分别读取 154 / 1296 个文件，证明子目录存在且可遍历。
- 结论：这是既有的“只按工程根约定路径扫描”限制，不是 v4.6.0 改动引入的回归；数据如实记录，未在本次扩大修复。

### 5.7 自动化校验

- `node node_modules/typescript/bin/tsc -p tsconfig.json`：exit 0。
- `npm test`：exit 0，**82 套件 / 2435 checks / 0 failed**（78 条 `N passed, 0 failed` 行合计 2408，加上 4 条 `6/6`、`7/7`、`10/10`、`4/4 passed` 合计 27）；其中 `test/v460-polish.mjs` 5/5、`test/v450-version-hints.mjs` 8/8、`test/v430-gradle-deps.mjs` 7/7。
- `node scripts/gen-full-source.mjs --check`：首次报告 `docs/FULL-SOURCE.md is stale: … (expected 275 files / 99116 lines)`；执行 `node scripts/gen-full-source.mjs` 重新生成（`275 files, 99116 lines, v4.6.0`）后再次 `--check` 返回 exit 0（`current (275 files / 99116 lines)`）。

## 6. 未覆盖项、边界与后续建议

- `gradle/libs.versions.toml`：两个真实工程均无此文件，真实样本未覆盖 catalog 解析；`test/v430-gradle-deps.mjs` 的 7 项离线测试覆盖 catalog 字符串/对象/bundles/unresolved 及 malformed 容错。
- 多模块 `recipe-audit` 与 `cross-platform-precheck` 扫描范围：本轮记录假阴性现象与路径证据，**未修改** `src/forward/recipes.ts`、`src/forward/engineering/compat.ts` 或 `src/forward/engineering/shared.ts`；若要修复，建议单独立项：统一使用 `discoverModuleDirs`，明确模块相对路径匹配与根/子模块去重，再补多模块合成测试。
- Forge 发布线：仅核对“已正式发布且唯一对应单一 MC 版本”的主线到 `68`；歧义 `49` 维持故意省略；无已发布 `>68` 主线，未虚构未来版本。2027-01-02 之后的新发布需再次核对官方 promotions/maven 元数据。
- 版本契约：未移除或改名任何 v3.x 弃用参数别名；`migration-check` 的 autoProbe 不支持目标时跳过并 warning 的现有行为保持不变。
- 测试与文档校验：`npm test`、`node scripts/gen-full-source.mjs --check`、`tsc -p tsconfig.json` 结果见 5.7；本轮未自动执行 `git commit`。
