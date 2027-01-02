# v4.7.0 多模块 `projectSources` 与 `recipe-audit` 扫描验收报告

- 日期：2027-01-02（Asia/Shanghai）
- 版本：v4.7.0
- 结论：**通过验收。** 共享 `projectSources()` 与 `recipe-audit` 已复用 `discoverModuleDirs(root)` 覆盖 Gradle 子模块，单模块根路径与输出保持向后兼容。真实复测中 JEI（`neoforge 26.1`）的 `recipe-audit` 命中 `Debug/src/main/resources/data/jei/recipe/` 下 **2 个**配方 JSON，`RECIPE_NONE_FOUND` 消失；Cloth Config（`fabric 1.21.1`）扫描 **150** 个 `.java` 后不再报 `COMPAT_NO_SOURCES`；JEI 的 `cross-platform-precheck` 扫描 **854** 个 `src/main` 源码文件，**0 hazards**，不再报 `COMPAT_NO_SOURCES` / `COMPAT_NEOFORGE_LEAK`。Cloth Config 因显式 1.21.1 目标下旧 `ResourceLocation` 构造器的真实规则命中报告 12 条 `COMPAT_RESOURCELOCATION_CTOR` error（v4.6 因未扫描到源码而漏报），属于本次修复暴露的真实结果而非新误报。未移除任何 v3.x 别名，未改动 `FORWARD_TARGETS`。

## 1. 验收环境与样本

- 工作区：`D:\works\dsh-mc-decompiler`；基线 `9c4c123`（v4.6.0，开工时工作区干净）。
- 运行时：Windows / Node.js v26.10.0；`node node_modules/typescript/bin/tsc -p tsconfig.json` exit 0。
- 真实样本位于 `%TEMP%\v460-regression`（v4.6.0 验收已解压，本轮直接复用）：

| 样本 | 本地路径 | 来源/版本 | 结构 |
|---|---|---|---|
| Cloth Config | `%TEMP%\v460-regression\cloth-config\cloth-config-23892946cc3a0d82065fe7b515ed1d257c8ee804` | commit `23892946cc3a0d82065fe7b515ed1d257c8ee804` | 4 个模块条目（根、`common`、`fabric`、`forge`）；4 个 Groovy `build.gradle`；**150 个 `.java`**（根无 `src/main/java`）；0 个 recipe JSON；无 `gradle/libs.versions.toml` |
| JustEnoughItems | `%TEMP%\v460-regression\jei\JustEnoughItems-7ddc4983ab7375ef5b4a4625fa1f09cfe2dacb9a` | commit `7ddc4983ab7375ef5b4a4625fa1f09cfe2dacb9a` | 10 个模块条目（根、`Changelog`、`Common`、`Fabric`、`NeoForge`、`VanillaServer`、`Library`、`Debug`、`Gui`、`buildSrc`）；10 个 Kotlin `build.gradle.kts`；**1286 个 `.java`**；2 个 recipe JSON（都在 `Debug/src/main/resources/data/jei/recipe/`）；无 `gradle/libs.versions.toml` |

计数口径：JEI 的 `projectSources()` 只收集 `src/main/java` 与 `src/main/kotlin`（本次命中 **854** 个文件）；`semantic-migrate` 递归收集所有 `.java`（含 `src/api`、`src/clientTestFixtures` 等自定义 source set，共 **1296** 个文件），两者不必相等。Cloth 的 150 个 `.java` 在两种口径下一致。

## 2. 目标要求 → 验证方式

| 目标 | 实现位置 | 验证方式 |
|---|---|---|
| 多模块 `projectSources()` | `src/forward/engineering/shared.ts` 的 `projectSources` | `test/v470-multimodule-scan.mjs` 检查 1、4；真实 Cloth/JEI `migration-check` 的 `cross-platform-precheck` |
| 根模块优先与单模块兼容 | `shared.ts`（根模块先扫并保持包内相对路径；子模块 `<module>/<relative>`）；`compat.ts` 平台模块过滤 | 合成单模块测试（顺序、`relative`、无 `module`、对象键、`maxFiles`）；既有 `features-v2240` / `features-v2250` / `features-v2320` 等全部套件通过 `npm test` |
| `COMPAT_NO_SOURCES` 文案与平台子模块 | `src/forward/engineering/compat.ts` | 合成多模块/空工程断言文案与无泄漏；真实 JEI/Cloth 复测 |
| 多模块资源与源码扫描 | `src/forward/recipes.ts` 的 `scanProject`、`TAG_PATH`、`POTION_PATH`、`displayResourcePath`、`RECIPE_NONE_FOUND` | `test/v470-multimodule-scan.mjs` 检查 3、4；真实 JEI/Cloth `recipe-audit` |
| 约束：无 v3.x 别名移除、不改 `FORWARD_TARGETS` | 本轮 diff 仅涉及 3 个 `src/forward` 文件、1 个新测试与版本文档 | `git diff` 审查 |
| 版本与文档 | `package.json`、`src/common/version.ts`、`CHANGELOG.md`、`README.md`、`docs/maintenance/checklist.md`、`docs/reports/README.md`、`docs/FULL-SOURCE.md` | `tsc`、`npm test`、`node scripts/gen-full-source.mjs --check` |

## 3. 覆盖矩阵

| 场景 | 输入/目标 | 结果 |
|---|---|---|
| 合成多模块 `projectSources` | 根无 `src/main`；`common`、`fabric`、`Debug`、`NeoForge`；`.java` + `.kt` | 收集全部 5 个文件；相对路径 `<module>/<包内路径>`；无重复；`maxFiles=2` 取前两个；abort 返回 `[]` |
| 合成多模块 `cross-platform-precheck` | 平台子模块 `NeoForge` + 共享模块；targets `neoforge 26.1`、`fabric 1.21.1` | `ok:true`，0 hazards / 5 files；仅 `COMPAT_CLEAN`，无 `COMPAT_NO_SOURCES` / `COMPAT_NEOFORGE_LEAK` / `COMPAT_TARGET_RISK` |
| 合成多模块 `recipe-audit` | `Debug/.../data/multi/recipe/*.json`、`fabric/.../data/multi/recipe/*.json`；模块 Java 注册表与 tag | 2 recipe files，无 `RECIPE_NONE_FOUND` / 未知 ID / 未知 tag；表格行保留完整子模块路径 |
| 合成单模块回归 | 根下 `src/main/java` 与 `src/main/kotlin`；`recipe-audit` `forge 1.20.1` | `projectSources` 顺序与旧版一致，对象键仅 `absolute/language/relative/text`；recipe 表格短路径不变，findings 仅 `RECIPE_CLEAN` |
| 真实 Cloth Config | 显式 `fabric 1.21.1` | 150 个 `.java` 被扫描；无 `COMPAT_NO_SOURCES`；12 条 `COMPAT_RESOURCELOCATION_CTOR` error |
| 真实 JEI | 显式 `neoforge 26.1` | 2 个 recipe JSON；854 个 `projectSources` 文件；0 hazards；无 `RECIPE_NONE_FOUND` / `COMPAT_NO_SOURCES` / `COMPAT_NEOFORGE_LEAK` |

## 4. 首跑中的现象与定位（均已处理或记录）

1. **子模块前缀引发的平台模块泄漏误报。** 首版把 `relative` 改成 `<module>/<relative>` 后，`NeoForge/src/main/java/...` 不再匹配 `compat.ts` 原先按 `/src/main/java/.*/(forge|neoforge)/` 写死的路径正则，JEI 出现 `COMPAT_NEOFORGE_LEAK`，且 `perTarget` 在过滤前已统计命中，产生失真的 `COMPAT_TARGET_RISK`。修复：`ProjectSource` 增加 `module?: string`，`isPlatformSource()` 识别 `platforms/...` 或 `forge`/`neoforge` 前缀模块并兼容旧相对路径；先算 `sharedHits`，再仅对共享命中累加 `perTarget`。
2. **子模块资源表格路径被压扁。** 初版 `displayResourcePath()` 剥离后得到 `Debug/jei/recipe/...`，丢失 `resources/data` 结构，不符合“准确追溯具体子模块”的要求。修复为仅当路径以工程根前缀 `src/main/resources/data/` 开头时才剥离（单模块旧短路径保持）；子模块保留完整 `<module>/src/main/resources/data/...`。
3. **新测试的初跑断言修正。** 离线测试最初把子模块源码期望写成 `Debug/src/main/java/...`，实际 `projectSources` 契约是 `<module>/<包内相对路径>`（`Debug/com/example/debug/DebugThing.java`）；配方夹具最初给两个文件用了相同 result id 触发 `RECIPE_ID_COLLISION`，改用不同输出 `demo_ingot` / `demo_gold`；并移除了对不存在 vanilla 提示的过度断言。修正后 4/4 通过。
4. **既有扫描边界记录。** 只扫描 `src/main/{java,kotlin}` 是 `projectSources` 既有契约；JEI 自定义 source set 的 `.java` 由 semantic-migrate 遍历到（1296），不纳入 `projectSources`（854）。未在 v4.7.0 扩大此边界；复跑未发现 semantic-migrate 新异常。
5. **真实规则命中不是新缺陷。** Cloth Config 在显式 `fabric 1.21.1` 下，共享模块 `common/src/main/java/...` 使用 1.21 已移除的 `new ResourceLocation(...)` 构造器，12 条 error 全部是既有 `COMPAT_RESOURCELOCATION_CTOR` 规则命中；v4.6 由于报 `COMPAT_NO_SOURCES` 直接跳过源码而漏报。本版只修复扫描范围，不改源码也不放宽规则。

## 5. 完整实测结果（改动前后对比）

运行方式：复用 `%TEMP%\v460-regression\run-migration2.mjs` 的显式目标 case，v4.6 基线读数为修复前已保存的 JSON；v4.7.0 复测保存为 `%TEMP%\v460-regression\migration-v470-cloth-fabric-1.21.1.json` 与 `migration-v470-jei-neoforge-26.1.json`（控制台副本 `rerun-v470.out`）。

### 5.1 Cloth Config — 显式 `fabric 1.21.1`

- probe：`loader=fabric`、`loaders=[fabric, forge]`、`modId=cloth-config`、`mcVersionSource=override`。
- 复测总耗时 **272 ms**（基线 209 ms）。

| 阶段 | v4.6.0 基线（复现） | v4.7.0 复测 |
|---|---|---|
| `migration-check` 总状态 | `ok:true`，4/4 阶段 | `ok:false`，4/4 阶段跑完 / 1 阶段有 error issues |
| `dependency-check` | 69 ms；16 declarations / 0 registrations / 0 conflicts；`DEP_CLEAN` + `DEP_DUPLICATE` info | 66 ms；16 / 0 / 0；`DEP_CLEAN` + `DEP_DUPLICATE`（`basic-math` 在 `modApi`、`include` 声明 2 次） |
| `recipe-audit` | 50 ms；0 recipe, 0 pre-1.20.5, 0 unknown id/tag；`0 error / 1 warning / 1 info`；`RECIPE_NONE_FOUND` + `RECIPE_REGISTRY_UNSCANNED` | 61 ms；0 recipe, 0 pre-1.20.5, 0 unknown id/tag；`0 error / 1 warning / 1 info`；同为 `RECIPE_NONE_FOUND` + `RECIPE_REGISTRY_UNSCANNED`（工程确实无配方 JSON） |
| `semantic-migrate` | 48 ms；271 semantic changes across 154 files（`fabric 1.21.1`）；`SEM_CLIENT_ONLY_IN_COMMON`×10、`SEM_REGISTRY_ROOT`×11、`SEM_RESOURCELOCATION_CTOR`×3 | 51 ms；271 changes / 154 files；同组 24 条 warning，无新异常 |
| `cross-platform-precheck` | 19 ms；`nothing to check — 0 error(s), 1 warning(s)`；finding `COMPAT_NO_SOURCES`（未扫描到源码） | 72 ms；**12 hazards (12 hard) across 150 files and 1 target**；`12 error(s), 0 warning(s), 1 info`；源码全部可读，不再 `COMPAT_NO_SOURCES` |

- v4.7.0 `cross-platform-precheck` 的直接输出：`findings = 12 × COMPAT_RESOURCELOCATION_CTOR + 1 × COMPAT_TARGET_RISK(info)`，`perTarget = {"1.21.1-fabric": 12}`，`hazards = 12`，`files = 150`。全部 error 位于 `common/src/main/java/...`（例如 `ConfigScreenProvider.java`、`ClothConfigDemo.java`、`AbstractConfigScreen.java` 等）。
- 结论：扫描范围修复后，`COMPAT_NO_SOURCES` 假阴性消失；`ok:false` 是因为旧构造器规则在显式 1.21.1 下的真实 error，而 0 配方的 `RECIPE_NONE_FOUND` 对 Cloth 是预期真实结果。

### 5.2 JustEnoughItems — 显式 `neoforge 26.1`

- probe：`loader=neoforge`、`loaders=[neoforge, fabric]`、`modId=jei`、`mcVersionSource=override`。
- 复测总耗时 **1456 ms**（基线 1193 ms）；总分状态 `ok:true`，4/4 阶段跑完。

| 阶段 | v4.6.0 基线（复现） | v4.7.0 复测 |
|---|---|---|
| `dependency-check` | 400 ms；8 declarations / 2 registrations / 0 conflicts；`DEP_CLEAN` | 386 ms；8 / 2 / 0；`DEP_CLEAN` |
| `recipe-audit` | 323 ms；**0 recipe files**；`0 error / 1 warning`；`RECIPE_NONE_FOUND` | 383 ms；**2 recipe files**；0 pre-1.20.5 result fields；0 unknown ids；0 unknown tags；`0 error / 0 warning / 2 info`；`RECIPE_CLEAN` + `RECIPE_VANILLA_UNCHECKED`；**无 `RECIPE_NONE_FOUND`** |
| `semantic-migrate` | 415 ms；436 changes / 1296 files（`neoforge 26.1`）；`SEM_CLIENT_ONLY_IN_COMMON`×24 | 425 ms；436 changes / 1296 files；同组 24 条 warning，无新异常 |
| `cross-platform-precheck` | 34 ms；`nothing to check — 0 error(s), 1 warning(s)`；`COMPAT_NO_SOURCES` | 243 ms；**0 hazards (0 hard) across 854 files and 1 target**；`0 error(s), 0 warning(s), 1 info`；`COMPAT_CLEAN` |

- 直接 `recipe-audit` 复测的 Recipes 表两行路径（均为真实命中且可追溯）：
  - `Debug/src/main/resources/data/jei/recipe/diamond_shield_decoration.json`（`minecraft:crafting_special_shielddecoration`，`1x minecraft:diamond`）
  - `Debug/src/main/resources/data/jei/recipe/gold_shield_decoration.json`（`minecraft:crafting_special_shielddecoration`，`1x minecraft:gold_ingot`）
- JEI `cross-platform-precheck` 无 `COMPAT_NO_SOURCES`，也无此前首跑误报的 `COMPAT_NEOFORGE_LEAK` / `COMPAT_TARGET_RISK`；只输出 1 条 info `COMPAT_CLEAN`。854 为 `projectSources` 主源码范围文件数（与 semantic-migrate 的 1296 全 `.java` 口径不同，见第 1 节）。

### 5.3 合成回归测试 `test/v470-multimodule-scan.mjs`（4/4）

- 检查 1：多模块 `projectSources` 收集 `common/com/example/common/Shared.java`、`fabric/com/example/fabric/FabricEntry.kt`、`Debug/com/example/debug/DebugThing.java`、`NeoForge/...`；无重复；`maxFiles=2` 按模块与 Java→Kotlin 顺序取前两个；已中止的 `AbortSignal` 返回 `[]`。
- 检查 2：多模块 `cross-platform-precheck` 无 `COMPAT_NO_SOURCES` / 泄漏；空工程仍给出包含 `root module or its Gradle submodules` 与 `<module>/src/main/{java,kotlin}` 的提示。
- 检查 3：多模块 `recipe-audit` 命中 2 个配方与模块内 tag / Java 注册表，无 `RECIPE_NONE_FOUND` / 未知 ID / 未知 tag，表格行是完整子模块路径。
- 检查 4：纯单模块 `projectSources` 的相对路径顺序（`com/example/single/A.java`、`ModItems.java`、`K.kt`）与对象键集合不变，无 `module` 字段；单模块 `recipe-audit` findings 仅 `RECIPE_CLEAN`、表格行仍为短路径 `single/recipes/demo_block.json`。

### 5.4 自动化校验

- `node node_modules/typescript/bin/tsc -p tsconfig.json`：exit 0。
- `npm test`：exit 0，**83 套件 / 2439 checks / 0 failed**（79 条 `N passed, 0 failed` 行合计 2412 + 4 条 `6/6`、`7/7`、`10/10`、`4/4 passed` 合计 27；其中新 `v470-multimodule-scan` 4/4）。既有 `features-v2240`、`features-v2250`、`features-v2320` 等单模块基线套件全部包含在全量测试中并通过。
- `node scripts/gen-full-source.mjs --check`：首次提示 stale（expected 276 files / 99486 lines）；重新生成 `docs/FULL-SOURCE.md`（`276 files, 99486 lines, v4.7.0`）后再次 `--check` exit 0。

## 6. 未覆盖项、边界与后续建议

- `projectSources` 只认 Gradle 主源码目录 `src/main/java`、`src/main/kotlin`；JEI 的自定义 source set（`src/api`、`src/clientTestFixtures` 等）不在其中，因此兼容检查覆盖 854 个文件而非 1296 个。若未来需要把自定义 source set 纳入兼容检查，应作为独立需求评估。
- 真实 Cloth / JEI 都没有 `gradle/libs.versions.toml`，真实样本未覆盖 catalog；仍由 `test/v430-gradle-deps.mjs` 7 项离线测试覆盖。
- Cloth Config 的 12 条 `COMPAT_RESOURCELOCATION_CTOR` error 是规则在显式 1.21.1 目标下对旧 `new ResourceLocation(...)` 的真实命中；不改源码、不放宽规则，本次不将其视为待修 bug，仅记录为扫描修复后的正确新暴露。
- 未改动 `FORWARD_TARGETS`，未移除任何 v3.x 弃用别名；未自动 `git commit`。
