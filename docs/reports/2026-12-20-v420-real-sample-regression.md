# v4.2.0 真实开源样本回归测试报告

- **日期**：2026-12-20
- **被测版本**：v4.2.0（`package.json` version `4.2.0`；HEAD `1e5fa64` 为 v4.1.0，本轮在未提交的 v4.2.0 改动上构建后实测）
- **基线报告**：[2026-12-18-v410-real-sample-regression.md](2026-12-18-v410-real-sample-regression.md)
- **结论**：v4.1.0 暴露的四类误判均已按预期修正。IPN 由 `clean / 0.22 / needsMapping:false` 变为 `lightly-obfuscated / 0.18 / needsMapping:true / suggestedMappingSource:"srg"`，`reverse-inspect` 实际挂载了 1.20.1 的 SRG 映射并产出 807/932 个位于可读 mod 包路径的源文件；三个 Gradle 工程的 `loader / loaders / modId` 均正确补齐，`migration-check` 对不受支持的 target 终止跳过并给出 `PIPELINE_FORWARD_TARGET_UNSUPPORTED`，不再回退到 `neoforge 1.21.1`；真实文件路径上的 `route` 推荐与缺失前提全部符合预期；6 个 clean JAR 的 `needsMapping` 全部仍为 `false`。遗留项（125 个未映射类文件、Minecraft SRG 成员引用未重写、部分 clean JAR 版本仍粗/空）记录于第 6 节。

## 1. 测试环境与样本

| 项 | 值 |
| --- | --- |
| 机器 / 系统 | Windows，工作目录 `D:\works\dsh-mc-decompiler` |
| Node | v26.10.0（`D:\node\26.10\node.exe`） |
| Java | Java 25 LTS（build 25+37-LTS-3491） |
| 构建 | `node node_modules/typescript/bin/tsc -p tsconfig.json`，exit 0 |
| 被测代码 | HEAD `1e5fa64`（v4.1.0）+ 未提交 v4.2.0 改动（混淆边界二次校验、migration target 透传、autoProbe 元数据增强、route 修复） |
| 样本根目录 | `%TEMP%\v420-regression`（`jars\`、`projects\`、`store-regression\`） |
| 本轮验收输出 | `%TEMP%\v420-regression\acceptance-20261220`（`probes.json`、`routes.json`、`migration-*.json`、`reverse-ipn.json`、`reverse-ipn-out\`） |
| 验收脚本 | `%TEMP%\v420-regression\acceptance-run.mjs`（临时脚本，不入库） |

### 7 个开源 JAR（与 v4.1.0 报告同一批，SHA256 前 16 位重新校验全部一致）

| 样本 | 实际 MC 目标 | SHA256（前 16 位） | 来源 |
| --- | --- | --- | --- |
| InventoryProfilesNext-forge-1.20-1.10.20.jar | 1.20.1 | `2F664F23ED031F6C` | Modrinth：`O7RBXm3n` / `CrtAI3P9` |
| ferritecore-7.0.3-fabric.jar | 1.21.1 | `98C3AB1D5AAB8F14` | Modrinth：`uXXizFIs` / `sOzRw3CG` |
| modmenu-11.0.5.jar | 1.21.1 | `AFA55FE4E7C48560` | Modrinth：`mOgUt4GM` / `6lgOkclV` |
| cloth-config-15.0.166-neoforge.jar | 1.21.x（未声明精确版本） | `A9E5A11956B9E160` | Modrinth：`9s6osm5g` / `hKRoaPL6` |
| litematica-fabric-1.21-0.19.61.jar | 1.21.1 | `81B66009D4E0868E` | Modrinth：`bEpr0Arc` / `o7i8oi1Z` |
| malilib-fabric-1.21-0.21.10.jar | 1.21.1 | `FED24701279ED7D5` | Modrinth：`GcWjdA9I` / `C99LEy6r` |
| minihud-fabric-1.21-0.32.60.jar | 1.21.1 | `3326DB5C049A7347` | Modrinth：`UMxybHE8` / `v23Owcjb` |

### 3 个开源 Gradle 工程（与 v4.1.0 报告同一批 commit）

| 工程 | 仓库 / commit | 文件数 | 类型 |
| --- | --- | --- | --- |
| ModMenu | `TerraformersMC/ModMenu` `c59c5591d8e3e3f45fc6bcf5dca213ebc5749a1d` | 182 | Fabric 单工程；根 `minecraft_version=26.3` |
| Cloth Config | `shedaniel/ClothConfig` `23892946cc3a0d82065fe7b515ed1d257c8ee804` | 200 | 多加载器根目录（`common/fabric/forge`）；根 `minecraft_version=1.19.1` |
| JustEnoughItems | `mezz/JustEnoughItems` `7ddc4983ab7375ef5b4a4625fa1f09cfe2dacb9a` | 1474 | NeoForge 多子工程（`Common/Fabric/NeoForge`）；`minecraftVersion=26.4`、`modId=jei` |

## 2. 需求 → 模式对照

| 验收需求 | v4.2.0 代码落点 | 本轮实测入口 |
| --- | --- | --- |
| 混淆 JAR 探测与 pipeline 对齐（IPN → lightly-obfuscated / needsMapping:true / srg） | `src/core/preflight.ts`、`src/audit/pipeline.ts`、`src/types.ts` | `autoProbe` + `reverse-inspect`（真实 IPN JAR） |
| 挂载映射后反编译、核对关键类/方法可读性 | `src/workspace/pipeline.ts`、`src/core/mappings.ts`、`src/core/rename.ts` | `reverse-inspect`，`write:true`、`deepEnabled:true`、输出到 `reverse-ipn-out` |
| 工程 `loader / loaders / modId / mcVersion` 提取（ModMenu / Cloth / JEI） | `src/forward/util.ts`、`src/workspace/autoprobe.ts` | `autoProbe`（3 个真实工程目录）、`publicProbe` |
| `migration-check` 不回退默认 target，不支持组合显式跳过并告警 | `src/workspace/workflows.ts`、`src/workspace/pipeline.ts` | `pipeline` preset `migration-check`（3 个真实工程目录） |
| 真实文件路径上的 `action:"route"` 推荐与缺失前提 | `src/registry/intent.ts` | `runWorkspace` 的 `mode:"workspace", action:"route"`（10 个场景） |
| clean 对照 / 全 JAR 预设回归 | `src/core/preflight.ts`、`src/core/minecraft-version.ts`、`src/audit/*` | 7 个 JAR 的 `autoProbe`、`reverse-inspect`、`security-audit` |

## 3. 覆盖矩阵

| 样本 | autoProbe | route | reverse-inspect | security-audit | migration-check |
| --- | --- | --- | --- | --- | --- |
| IPN Forge 1.20.1 | ✓ | ✓（reverse-intent-obf） | ✓（本轮详细抽查） | ✓ | — |
| FerriteCore 7.0.3-fabric | ✓ | ✓（security / reverse-clean / license / taint） | ✓ | ✓ | — |
| ModMenu 11.0.5 JAR | ✓ | — | ✓ | ✓ | — |
| Cloth Config 15.0.166 JAR | ✓ | — | ✓ | ✓ | — |
| Litematica | ✓ | — | ✓ | ✓ | — |
| Malilib | ✓ | — | ✓ | ✓ | — |
| MiniHUD | ✓ | — | ✓ | ✓ | — |
| ModMenu 工程 | ✓ | ✓（migration-intent-modmenu） | — | — | ✓ |
| Cloth Config 工程 | ✓ | ✓（migration-intent-cloth） | — | — | ✓ |
| JEI 工程 | ✓ | ✓（migration-intent-jei、recipe-intent） | — | — | ✓ |

> v4.1.0 报告只对 IPN / FerriteCore 实跑了 `reverse-inspect`，并对 FerriteCore / ModMenu 实跑了 `security-audit`；本轮将 `reverse-inspect` 与 `security-audit` 都扩展到全部 7 个 JAR，并重跑了全部 3 个工程的 `migration-check`。

## 4. 首跑踩坑与 v4.1.0 误判修复对照

| 问题（v4.1.0 根因） | v4.2.0 修复 | 本轮验证结果 |
| --- | --- | --- |
| IPN 仅抽前 800 个类，`179/800 = 0.22375 < 0.25` 被判 `clean`；但 pipeline 独立判 3 层 / 26 分 moderate | `assessObfuscation` 统计全部类名并增加单字符类名信号；得分在 `[0.10, 0.25)` 的 clean 候选再由 `analyzePipeline(scanJar)` 二次校验：`light` 保持 clean，`moderate` 提升为 lightly-obfuscated，`heavy/hardened` 提升为 heavily-obfuscated；`SampledClasses` 变为全量 986 | IPN：`lightly-obfuscated`、`score 0.18`、`needsMapping:true`、`suggestedMappingSource:"srg"`；pipeline 3 层 `rename / metadata-strip / synthetic-noise`，26/100 moderate |
| `recipe-audit` 漏标 `usesForwardTarget`；探测 combo 不在 `FORWARD_TARGETS` 时静默丢弃 target，forward schema 默认 `neoforge 1.21.1` | 给 migration-check/release-full/fix-loop 中依赖 forward target 的阶段补标记；loader/mcVersion 缺失或 combo 不受支持时 `skipTerminal` 跳过并发 `PIPELINE_FORWARD_TARGET_UNSUPPORTED` warning，绝不回退默认 target | 三个工程均 `1/4 stage(s) ran`，后三阶段 skipped + `skipTerminal:true`，3 条 warning，无任何 `RECIPE_*` / `COMPAT_*` 误导性结果 |
| `detectModId` 不读 `fabric.mod.json`；`detectFlavor` 只看根目录；多加载器根/子模块中的 metadata 不会被发现；`pickJarVersion` 取范围中的第一个版本号 | `inspectProjectMetadata` 解析 `settings.gradle(.kts)` 的 include 并做子模块 BFS，聚合 loaders / modId / mcVersion；`collectMinecraftVersionHints` + `selectMinecraftVersion` 按约束类型/精度打分并推断窄区间 | ModMenu 工程 `modId=modmenu`；Cloth 工程 `loader=fabric`、`loaders:[fabric,forge]`、`modId=cloth-config`；IPN `mcVersion=1.20.1`（`[1.20,1.20.2)` 推断）；6 个 clean JAR 全部仍 `needsMapping:false` |
| route 对“反混淆 / 反编译 / 逆向”未提升 `reverse-inspect`；短迁移不够偏向 `migration-check`；workspace pipeline 无条件报缺 target | 增加 reverse / migration 意图识别与 pipeline 分数/预设选择；`preconditionsFor` 接收 `hasTarget`，仅真实缺 target 时才报缺失前提 | 反混淆和反编译均推荐 pipeline 0.88 → `reverse-inspect`；三个迁移场景 pipeline 0.88 → `migration-check` 且 `missing:[]`；真实 jar 仍正确缺失 `iOwnTheRights` |
| 首跑临时验收脚本漏传 `iOwnTheRights` 给 jar 预设 | 非产品缺陷：产品正确返回 `E_OWNERSHIP_NOT_CONFIRMED`（`this preset analyses a jar and needs iOwnTheRights: true`，`ok:false`，`summary:"ownership not confirmed"`）；为验收脚本补 `iOwnTheRights:true` 后全量重跑通过 | 确认 jar 预设的权限门控有效；未改动产品代码 |

## 5. 全量结果

### 5.1 `autoProbe` 逐项对照（7 JAR + 3 工程）

| 样本 | 4.1.0 实测 | 4.2.0 实测 | 结论 |
| --- | --- | --- | --- |
| IPN Forge 1.20.1 | `forge`；mc `1.20`；modId `inventoryprofilesnext`；**clean / 0.22 / needsMapping:false / suggested:null** | `forge`；mc `1.20.1`（metadata 范围推断 `[1.20,1.20.2)`）；modId `inventoryprofilesnext`；**lightly-obfuscated / 0.18 / needsMapping:true / suggested:srg**；非 native；signals 含 `179/986 classes use 1-2 character names`、`146 class(es) use single-character names`、`no SourceFile attribute`、`obfuscation-pipeline second opinion: 3 layer(s) [rename, metadata-strip, synthetic-noise], difficulty 26/100 (moderate); promoting ...` | 误判已修复 |
| FerriteCore 7.0.3-fabric | `fabric`；mc `1.21.1`；modId `ferritecore`；clean / 0 / false | `fabric`；mc `1.21.1`（manifest `Build-On-Minecraft` exact）；modId `ferritecore`；clean / 0 / false / null | 保持 clean，无假阳性 |
| ModMenu 11.0.5 JAR | `fabric`；mc `1.21`；modId `modmenu`；clean / 0 / false | `fabric`；mc 仍 `1.21`（`fabric.mod.json` `>=1.21-beta.2` lower-bound）；modId `modmenu`；clean / 0 / false / null | clean 对照通过；精确 MC 版本仍粗（遗留） |
| Cloth Config 15.0.166 JAR | `neoforge`；mc `null`；modId `cloth_config`；clean / 0 / false | `neoforge`；mc 仍 `null`、`source:null`（manifest 无 Minecraft 属性）；modId `cloth_config`；clean / 0 / false / null | clean 对照通过；MC 版本仍空（遗留） |
| Litematica | `fabric`；mc `1.21`；modId `litematica`；clean / 0 / false | `fabric`；mc `1.21`（`>=1.21 <=1.21.1` lower-bound）；modId `litematica`；clean / 0 / false / null | clean 对照通过；精确版本仍粗（遗留） |
| Malilib | `fabric`；mc `1.21`；modId `malilib`；clean / 0 / false | `fabric`；mc `1.21`（`>=1.21 <=1.21.1` lower-bound）；modId `malilib`；clean / 0 / false / null | clean 对照通过；精确版本仍粗（遗留） |
| MiniHUD | `fabric`；mc `1.21`；modId `minihud`；clean / 0 / false | `fabric`；mc `1.21`（`>=1.21 <=1.21.1` lower-bound）；modId `minihud`；clean / 0 / false / null | clean 对照通过；精确版本仍粗（遗留） |
| ModMenu 工程 | `workspace`；loader `fabric`；mc `26.3`（gradle.properties）；**modId `null`** | `workspace`；loader `fabric`；`loaders:["fabric"]`；mc `26.3`（gradle.properties）；**modId `modmenu`**（`src/main/resources/fabric.mod.json`）；nativeEra true；needsMapping false | modId 补齐，无回归 |
| Cloth Config 工程 | `workspace`；**loader `null`、modId `null`**；mc `1.19.1` | `workspace`；**loader `fabric`**；**`loaders:["fabric","forge"]`**；mc `1.19.1`（gradle.properties）；**modId `cloth-config`**（`fabric/src/main/resources/fabric.mod.json`）；evidence 含 `multi-loader project: fabric, forge` 与 `loaders aggregated from project metadata and build scripts: fabric, forge` | 多加载器根探测修复 |
| JEI 工程 | `workspace`；loader `neoforge`；mc `26.4`；modId `jei` | `workspace`；loader `neoforge`；`loaders:["neoforge","fabric"]`；mc `26.4`（gradle.properties）；modId `jei`（gradle.properties）；evidence 含 `multi-loader project: neoforge, fabric` | 保持正确并扩展 loader 列表 |

### 5.2 `action:"route"` 逐项对照（真实文件 / 目录路径）

> 文本提示按 v4.1.0 报告的 10 个场景重建并记录；4.1.0 列取自旧报告读数，4.2.0 列为本轮 `runWorkspace(action:"route")` 实测。建议预设位于 `recommended.suggestedArgs.preset`。

| 场景（真实目标） | 4.1.0 推荐 / 缺失前提 | 4.2.0 推荐 / 缺失前提 | 结论 |
| --- | --- | --- | --- |
| security-intent（FerriteCore JAR） | pipeline 0.69 → `security-audit`；缺 `iOwnTheRights` | pipeline **0.84** → `security-audit`；缺 `iOwnTheRights`（jar 预设提示） | 正确，分数提升 |
| reverse-intent-obf（IPN JAR，含“反混淆/逆向/字符串”） | `obfuscation-pipeline` 0.65；无 `reverse-inspect` | pipeline **0.88** → `reverse-inspect`；缺 `iOwnTheRights`；备选 obfuscation-pipeline 0.65 / strings 0.65 | 误判修复 |
| reverse-intent-clean（FerriteCore JAR，含“反编译成源码/混淆/字符串”） | `decompile` 0.77；无 `reverse-inspect` | pipeline **0.88** → `reverse-inspect`；缺 `iOwnTheRights`；备选 decompile 0.77 / obfuscation-pipeline 0.65 / strings 0.65 | 误判修复（反编译意图也优先 reverse-inspect） |
| migration-intent-jei（JEI 目录） | pipeline 0.69 → `migration-check`；**误报缺 target** | pipeline **0.88** → `migration-check`；`missing:[]` | 推荐正确且前提不再误报 |
| migration-intent-modmenu（ModMenu 目录） | `semantic-migrate` 0.65（pipeline 0.57）；**误报缺 target** | pipeline **0.88** → `migration-check`；`missing:[]` | 误判修复 |
| migration-intent-cloth（Cloth Config 目录） | `semantic-migrate` 0.65（pipeline 0.57）；**误报缺 target** | pipeline **0.88** → `migration-check`；`missing:[]` | 误判修复 |
| license-intent（FerriteCore JAR） | `license-audit` 0.65；缺 `iOwnTheRights` | `license-audit` **0.77**；缺 `iOwnTheRights` | 正确 |
| taint-intent（FerriteCore JAR） | `taint-flow` 0.65；缺 `iOwnTheRights` | `taint-flow` **0.77**；缺 `iOwnTheRights` | 正确 |
| recipe-intent（JEI 目录） | `recipe-audit` 0.65；无缺失 | `recipe-audit` 0.65；`missing:[]` | 正确 |
| route-no-consent（仅文本 `反编译 C:/tmp/unknown.jar 看看源码`，无 target 参数） | `decompile` 0.65；缺 `iOwnTheRights`，未代填 | pipeline **0.88** → `reverse-inspect`；缺 `iOwnTheRights`，未代填；备选 decompile 0.77 | 预期变化（反编译意图同样优先 reverse-inspect），权限门控未绕过 |

### 5.3 `migration-check` 逐项对照（3 个真实 Gradle 工程，`write:false`、`deepEnabled:true`）

| 工程 | 4.1.0 实测 | 4.2.0 实测 | 结论 |
| --- | --- | --- | --- |
| ModMenu（`c59c559`） | 4/4 ok；371 ms；29 findings（25w+4i）；recipe-audit / semantic-migrate 均按 `neoforge 1.21.1` 运行；含 `RECIPE_LOADER_MISMATCH`（looks like fabric but target neoforge 1.21.1）、`RECIPE_REGISTRY_UNSCANNED`、`COMPAT_CLEAN` | `migration-check: 1/4 stage(s) ran`，ok=true，warnings=3 / infos=1 / findings=4；stage 总耗时 35 ms；dependency-check ok（`2 dependency declaration(s), 0 registration(s), 0 conflict(s)`）；recipe-audit / semantic-migrate / cross-platform-precheck 均 `skipped:true, skipTerminal:true, resumed:false`，reason：`probed target "fabric 26.3" is not in FORWARD_TARGETS (unsupported); ... skipped instead of falling back to the default "neoforge 1.21.1"` | 不再回退；3× `PIPELINE_FORWARD_TARGET_UNSUPPORTED` warning + 1× `DEP_CLEAN`；无 `RECIPE_*` / `COMPAT_*` |
| Cloth Config（`2389294`） | 4/4 ok；933 ms；28 findings（26w+2i）；target `neoforge 1.21.1`；含 `RECIPE_REGISTRY_UNSCANNED`、`COMPAT_NO_SOURCES` | `migration-check: 1/4 stage(s) ran`，ok=true，3w+1i=4；stage 总耗时 63 ms；dependency-check ok（`0 dependency declaration(s), 0 registration(s), 0 conflict(s)`）；三后续阶段同样 skipped+skipTerminal，reason 使用 `"fabric 1.19.1"` | 同上；无误导性结果 |
| JustEnoughItems（`7ddc498`） | 4/4 ok；6731 ms；27 findings（26w+1i）；target `neoforge 1.21.1`；dependency-check 0 声明 / 2 registrations；recipe-audit `RECIPE_NONE_FOUND`；semantic-migrate 436 changes / 1296 files；cross-platform-precheck `COMPAT_NO_SOURCES` | `migration-check: 1/4 stage(s) ran`，ok=true，3w+1i=4；stage 总耗时 435 ms；dependency-check ok（`0 dependency declaration(s), 2 registration(s), 0 conflict(s)`）；三后续阶段同样 skipped+skipTerminal，reason 使用 `"neoforge 26.4"` | 同上；无误导性结果 |

`PIPELINE_FORWARD_TARGET_UNSUPPORTED` 的三个 warning 消息分别带 `[recipe-audit]`、`[semantic-migrate]`、`[cross-platform-precheck]` 前缀；三工程均没有调用依赖 target 的 forward 子检查，因此不再出现 `RECIPE_LOADER_MISMATCH`、`RECIPE_REGISTRY_UNSCANNED`、`COMPAT_NO_SOURCES` 或按错误 target 生成的迁移结论。

### 5.4 `reverse-inspect` 与 IPN 反编译产物

| 样本 | 4.1.0 实测 | 4.2.0 实测 | 结论 |
| --- | --- | --- | --- |
| IPN Forge 1.20.1（混淆） | 4/4 ok；约 4.5 s；5 findings（1w+4i）；mapping `{needed:false, attempted:false, mounted:false}`；932 files，产物仍是 `org/anti_ad/a/a/a/a/a.java` 一类混淆名 | 4/4 ok；`reverse-inspect: 4/4 stage(s) ran, mapping srg`；warnings=1 / infos=6 / findings=7；stage 耗时 preflight 0 ms、obfuscation-pipeline 108 ms、decompile 2104 ms、strings 96 ms（合计 2308 ms）；mapping `needed/attempted/mounted:true`、`source:"srg"`、`format:"tsrg"`、mcVersion `1.20.1`、stats `classes:7411 / fields:32920 / methods:60857`；decompile 932 files、`mappings srg (7411 class(es) named)`、1 warning（无 vanilla jar） | 映射实际挂载并生效；807/932 文件进入可读 mod 包路径；仍有未映射类与 SRG 成员引用（见 5.6） |
| FerriteCore 7.0.3-fabric | 4/4 ok；约 1.2 s；4 findings（1w+3i）；clean 无需映射 | 4/4 ok；4 findings；mapping 未挂载（clean） | 保持 clean，无假阳性 |
| ModMenu 11.0.5 JAR | 未跑 | 4/4 ok；4 findings；mapping 未挂载 | 新增覆盖；clean 无假阳性 |
| Cloth Config 15.0.166 JAR | 未跑 | 4/4 ok；6 findings（2w+4i）；mapping 未挂载；pipeline 2 层 / difficulty 30/100（`string-encryption` + `synthetic-noise`）；`STRINGS_ENCRYPTED`、`STRING_DECRYPTOR`（shaded `Base64Coder.decodeString`、`UriEncoder.decode`） | 首次实跑；仍 clean/needsMapping:false（见遗留） |
| Litematica | 未跑 | 4/4 ok；3 findings；mapping 未挂载 | 新增覆盖 |
| Malilib | 未跑 | 4/4 ok；4 findings；mapping 未挂载 | 新增覆盖 |
| MiniHUD | 未跑 | 4/4 ok；4 findings；mapping 未挂载 | 新增覆盖 |

IPN 的 mapping 表来源：`https://maven.minecraftforge.net/de/oceanlabs/mcp/mcp_config/1.20.1/mcp_config-1.20.1.zip + https://piston-data.mojang.com/v1/objects/6c48521eed01fe2e8ecdadbd5ae348415f3c47da/client.txt`；挂载后 `PIPELINE_MAPPING_MOUNTED` 为 info，说明 32920 字段 / 60857 方法已进入后续 stage。

IPN 反编译产物核对（`reverse-ipn-out`，932 个 `.java`）：

- 可读 mod 包路径 **807 个（86.6%）**：`org/anti_ad/mc/ipnext` 760、`org/anti_ad/mc/common` 36、`org/anti_ad/mc/ipn` 11。抽查 `org/anti_ad/mc/ipnext/access/IPNImpl.java` 的 `getContainerClicker()` / `getLockedSlots()`、`org/anti_ad/mc/ipnext/event/LockSlotsHandler.java` 的大量方法名均已可读。
- 仍位于混淆包 `org/anti_ad/a/` 下 **125 个（13.4%）**：`org/anti_ad/a/b` 121、`org/anti_ad/a/a` 4；其中 125 个里 71 个文件 basename 直接是 1-2 字符短名，其余在混淆包路径下为较长内部名。它们是 Minecraft 映射表覆盖范围之外的 mod 内部/第三方类，SRG/官方映射不包含这些类。
- 229 个文件含可读 `import net.minecraft.*`（如 `EntityKt.java` 导入 `net.minecraft.core.BlockPos`、`net.minecraft.world.entity.Entity`、`net.minecraft.world.phys.Vec3`）；`net.minecraft.class_` 类引用残留为 **0** 个文件。
- 但 Minecraft **成员引用仍保留 SRG 名**：`\bm_\d+_\b` 方法引用 1037 处、分布于 125 个文件、134 个不同名字（如 `m_41751_`×119、`m_41783_`×84、`m_41720_`×84、`m_41619_`×81、`m_7993_`×78、`m_41613_`×70）；`\bf_\d+_\b` 字段引用 371 处、分布于 57 个文件、52 个不同名字。示例：`org/anti_ad/mc/ipnext/InventoryProfilesKt$init$1.java` 中仍有 `SharedConstants.m_183709_().m_132492_();`；`org/anti_ad/mc/common/vanilla/accessors/entity/EntityKt.java` 声明 `get_uuid_()` 等可读方法名，但方法体仍调用 `var0.m_20148_()`、`m_20149_()`、`m_20182_()`、`m_20183_()`。全部 125 个含 SRG 方法引用的文件都在可读包路径下（`org/anti_ad/a/` 下短名类文件中没有 `m_`/`f_` 引用）。根因与分层判断见 5.6。

### 5.5 `security-audit` 读数（全部 7 个 JAR，`deepEnabled:true`、`write:true` 或 `write:false` 均只读分析）

| 样本 | 4.1.0 实测 | 4.2.0 实测 | 结论 |
| --- | --- | --- | --- |
| IPN Forge 1.20.1 | 未跑该预设 | 6/6 ok；findings 12（2 warning + 10 info）；mapping srg 已挂载；含 `RISK_MEDIUM`、`TAINT_GAPS`、`RISK_OBFUSCATED`、`LIGHTLY_OBFUSCATED`、`PIPELINE_MAPPING_MOUNTED`、`PIPELINE_METADATA_STRIP`、`PIPELINE_RENAME`、`PIPELINE_SYNTHETIC_NOISE`、`STRINGS_PLAINTEXT`、`TAINT_CLEAN`、`TAINT_VALIDATED`、`LICENSE_AUDIT` | 新增覆盖；映射挂载，审计通过 |
| FerriteCore 7.0.3-fabric | 6/6 ok；约 71 ms；7 findings（2w+5i）；1 层 / 8 分；`RISK_MEDIUM` 10、taint 0/0/76 80 gaps；MIT 0 embedded | 6/6 ok；7 findings（2w+5i）；mapping 未挂载；`RISK_MEDIUM`、`TAINT_GAPS`、`TAINT_CLEAN`、`SIGNED_JAR`、`STRINGS_PLAINTEXT`、`LICENSE_AUDIT`、`PIPELINE_SYNTHETIC_NOISE` | 与 4.1.0 持平，无回归 |
| ModMenu 11.0.5 JAR | 6/6 ok；约 178 ms；9 findings（3w+6i）；70 classes / `NESTED_JARS` 6、`RISK_PACKED`、`LICENSE_REVIEW` | 6/6 ok；9 findings（3w+6i）；mapping 未挂载；`RISK_MEDIUM`、`RISK_PACKED`、`TAINT_GAPS`、`LICENSE_AUDIT`、`LICENSE_REVIEW`、`NESTED_JARS`、`PIPELINE_SYNTHETIC_NOISE`、`STRINGS_PLAINTEXT`、`TAINT_CLEAN` | 与 4.1.0 持平，无回归 |
| Cloth Config 15.0.166 JAR | 未跑该预设 | 6/6 ok；10 findings（4w+6i）；mapping 未挂载；含 `PIPELINE_STRING_ENCRYPTION`、`STRINGS_ENCRYPTED`、`RISK_MEDIUM`、`TAINT_GAPS`、`STRING_DECRYPTOR`×2、`MC_VERSION_UNKNOWN` 等 | 新增覆盖；clean 未被误挂映射，但有噪声 warning（见遗留） |
| Litematica | 未跑该预设 | 6/6 ok；6 findings（2w+4i）；mapping 未挂载 | 新增覆盖 |
| Malilib | 未跑该预设 | 6/6 ok；8 findings（3w+5i）；mapping 未挂载；含 `RISK_PACKED`、`NESTED_JARS` | 新增覆盖 |
| MiniHUD | 未跑该预设 | 6/6 ok；6 findings（2w+4i）；mapping 未挂载 | 新增覆盖 |

> `security-audit` 的计数以 `results/security-*.slim.json` 的 `findings` 数组为准；IPN 的 `RISK_OBFUSCATED` 为 info，`RISK_MEDIUM` / `TAINT_GAPS` 为 warning。Cloth Config 的 2 条 `STRING_DECRYPTOR` info 指 shaded SnakeYAML `Base64Coder.decodeString`（0 call site）与 `UriEncoder.decode`（2 call sites）；它仅触发 pipeline 层统计与字符串 warning，没有改变 `autoProbe` 的 `clean / needsMapping:false`，`reverse-inspect` / `security-audit` 也均未为其挂载映射。

### 5.6 自动化检查与文档校验

- 本轮构建：`tsc -p tsconfig.json` exit 0。
- 本轮全量测试：**76 套件 / 2395 checks 全部通过，0 failed**（详细日志：`%TEMP%\dsh-mc-full-20261220-202518.log`；由 `package.json` 的 `scripts.test` 直接逐个以 `node.exe` 执行）。
- `docs/FULL-SOURCE.md`：`node scripts/gen-full-source.mjs --check` 通过（文档报告不进入 FULL-SOURCE；索引与报告文件一一对应）。
- `git diff --check`：仅有 CRLF 提示，无空白错误。
- 本轮只为验收新建报告与本索引行，未修改产品代码或测试；上轮已存在但未提交的 v4.2.0 代码/测试/文档改动仍在工作区等待确认。

## 6. 已知未覆盖、遗留与建议

### 未覆盖

- 真正混淆的样本仍只有 IPN 一个；其余 6 个 clean JAR 只能证明没有假阳性，不能代表重度/多态混淆样本。
- 本轮用真实源重新下载了同批 JAR，并用 `git fetch --depth 1 <commit>` 检出同批工程；真实样本不入库，测试仍依赖网络，默认测试用合成夹具覆盖（`test/v420-obfuscation.mjs`、`test/v420-autoprobe.mjs`、`test/v420-route.mjs`）。
- 环境仍缺 vanilla Minecraft JAR，因此所有 `reverse-inspect` 反编译都带 `DECOMPILE_WARNING: vanilla: No vanilla Minecraft jar was found; decompiled sources will miss net.minecraft.* classes.`；这是环境限制，不是 v4.2.0 回归。缺少 vanilla jar 也会影响反编译阶段对继承/字节码的完整性，但对本轮映射挂载与类名重命名判断无影响。
- 未测量内存、并发或长时间运行；耗时为单样本本机单次 `durationMs`，不是基准测试。
- 真实样本上的 checkpoint 续跑、`when`/`onFailure` 分支、SARIF 导出仍未单独验收；由单元测试覆盖。

### 遗留（真实存在，未在 v4.2.0 修复）

1. **Minecraft SRG 成员引用仍保留原样（非阻断，但影响深度逆向）**：如 5.4 所列，125 个可读包文件中仍有 1037 处 `m_\d+_` 方法引用与 371 处 `f_\d+_` 字段引用。根因已定位：`reverse-inspect` 的 decompile stage 在 `src/workspace/pipeline.ts:319-327` 组装参数时没有传 `renameContent: true`，而 `src/tool/schema.ts:732` 的默认值为 `false`；`src/tool/execute.ts:1328-1332` 把 `rewriteContent: args.renameContent === true` 传给 `renameDecompiledSources`，后者在 `src/core/rename.ts:124-128` 仅在 `rewriteContent === true` 时调用 `rewriteSourceFile`；真正负责把 `m_`/`f_` 改写为可读名的 `rewriteMemberNames` 位于 `src/core/rename.ts:805-809`，因此从未执行。当前只做了文件/类重命名与 class 声明改写，所以类名和 mod 自身方法名可读、Minecraft 方法/字段调用不可读。建议后续让 `reverse-inspect`（或所有 `usesMapping` 的 decompile stage）开启 `renameContent: true`，并补真实反编译产物断言与 mixin `remap=false` 字符串保护测试。
2. **125/932 个 mod 内部/第三方类不在任何 Minecraft 映射表内**：`org/anti_ad/a/{a,b}` 下的类名由 mod 自身混淆/内部命名决定，SRG 无法覆盖；映射只按预期重命名 Minecraft 类。807/932（86.6%）的类已进入可读 mod 包路径，满足“不再大面积保留混淆名”，但残留的 13.4% 需额外 ProGuard/自定义映射才能改名。
3. **clean JAR 的精确 `mcVersion` 仍有粗/空**：ModMenu JAR → `1.21`（元数据 `>=1.21-beta.2` + manifest `Fabric-Minecraft-Version: 1.21`）；Litematica / Malilib / MiniHUD → `1.21`（`>=1.21 <=1.21.1`）；Cloth Config JAR → `null`（只有 neoforge 依赖 `[21.0.110-beta,)`、无 MC 约束，manifest 仅 `Manifest-Version: 1.0`）。这些来源本身没有更精确信息，不是 v4.2.0 回归；IPN（`1.20`→`1.20.1`）与 FerriteCore 已正确。后续可考虑社区/构建元数据补充或保持 `mcVersionCandidates` 供上层选择。
4. **`autoProbe()` 公开返回的 `obfuscation` 缺 `pipeline` 字段**：`preflight.obfuscation.pipeline` 已包含 `{layers:3, layerIds:["rename","metadata-strip","synthetic-noise"], difficulty:26, band:"moderate"}`，且 signal 字符串保留二次意见，但 `probeJar` 手工重建返回对象时未带上 `pipeline`，影响结构化消费者。不影响 `needsMapping / verdict / suggestedMappingSource`。
5. **Cloth Config clean JAR 的 pipeline 噪声**：pipeline 判 2 层 / 30 分 moderate，security-audit 出现 `PIPELINE_STRING_ENCRYPTION` / `STRINGS_ENCRYPTED` warning，但 `autoProbe` 仍为 clean / 0 / `needsMapping:false`，未挂映射；属于字符串启发式在 shaded 库上的误报噪声，建议后续按调用点数量/可达性降权，当前未造成 clean 误判为需要映射。
6. **多模块 / Kotlin DSL 依赖解析仍覆盖不足**：Cloth / JEI 的 `dependency-check` 仍报 0 dependency declarations（JEI 有 2 registrations）；由于不受支持的 target 依赖阶段已跳过，本轮不再出现 `COMPAT_NO_SOURCES` 等误导结果，但依赖声明解析覆盖率问题仍在。