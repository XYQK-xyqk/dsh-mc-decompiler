# Changelog 6

## [4.2.0] — 2026-12-20

主题：**真实开源样本回归验收 —— v4.1.0 四类误判的修复确认、前后对比与遗留观测**。

本次验收使用 v4.1.0 回归报告（[docs/reports/2026-12-18-v410-real-sample-regression.md](docs/reports/2026-12-18-v410-real-sample-regression.md)）中的同一批 **7 个开源 JAR** 与 **3 个 Gradle 工程**，在 v4.2.0 工作区重新运行 `autoProbe`、`mc_mod_workspace action="route"` 以及 `reverse-inspect`、`security-audit`、`migration-check` 三个自动预设。v4.1.0 没有保存原始运行日志，因此 route 场景的意图文本按旧报告描述重建，前后对比按场景类别与读数核对；旧报告未跑过的样本标为「未测」。

### 验收环境与样本

- 仓库：`D:\works\dsh-mc-decompiler`，基线 `1e5fa64`（v4.1.0）叠加未提交的 v4.2.0 修改；`tsc -p tsconfig.json` 编译通过。
- 运行时：Windows，Node.js v26.10.0，Java 25 LTS；临时目录 `%TEMP%\v420-regression`，`MC_WORKSPACE_HOME=%TEMP%\v420-regression\store-regression` 隔离，不写入仓库产物。
- 7 个 JAR（均从 Modrinth CDN 下载，SHA256 前缀与 v4.1.0 报告一致）：

| 样本 | 文件 | SHA256 前缀 |
| --- | --- | --- |
| Inventory Profiles Next（Forge，真实混淆样本） | `InventoryProfilesNext-forge-1.20-1.10.20.jar` | `2F664F23ED031F6C` |
| FerriteCore | `ferritecore-7.0.3-fabric.jar` | `98C3AB1D5AAB8F14` |
| ModMenu | `modmenu-11.0.5.jar` | `AFA55FE4E7C48560` |
| Cloth Config | `cloth-config-15.0.166-neoforge.jar` | `A9E5A11956B9E160` |
| Litematica | `litematica-fabric-1.21-0.19.61.jar` | `81B66009D4E0868E` |
| Malilib | `malilib-fabric-1.21-0.21.10.jar` | `FED24701279ED7D5` |
| MiniHUD | `minihud-fabric-1.21-0.32.60.jar` | `3326DB5C049A7347` |

- 3 个 Gradle 工程（按旧报告的 commit 浅克隆检出）：

| 工程 | 仓库 | HEAD | 检出文件数 |
| --- | --- | --- | --- |
| ModMenu | TerraformersMC/ModMenu | `c59c5591d8e3e3f45fc6bcf5dca213ebc5749a1d` | 182 |
| Cloth Config | shedaniel/ClothConfig | `23892946cc3a0d82065fe7b515ed1d257c8ee804` | 200 |
| Just Enough Items | mezz/JustEnoughItems | `7ddc4983ab7375ef5b4a4625fa1f09cfe2dacb9a` | 1474 |

### 本次 [4.2.0] 修复内容回顾

1. **前置混淆探测与 `obfuscation-pipeline` 对齐**：`assessObfuscation` 遍历全部类名（不再采样前 800 类），新增单字符类名信号；名字分数处于 `[0.10, 0.25)` 边界时调用 `confirmBoundaryWithPipeline` 获取 pipeline 二次意见，`moderate` 及以上升为 `lightly-obfuscated` / `heavily-obfuscated`，`light` 保持 `clean`。
2. **`migration-check` target 透传**：`migration-check` 的 `recipe-audit`、`semantic-migrate`、`cross-platform-precheck`（以及 release-full / fix-loop 中对应阶段）声明 `usesForwardTarget`；探测到的 loader/mcVersion 缺失或组合不在 `FORWARD_TARGETS` 时，这些阶段以 `skipTerminal` 跳过并给出 `PIPELINE_FORWARD_TARGET_UNSUPPORTED`，不再回退默认 `neoforge 1.21.1`。
3. **`autoProbe` 元数据增强**：新增 `src/core/minecraft-version.ts`，从全部 loader 元数据、manifest、JAR 内 `gradle.properties` / Maven 属性收集版本证据并区分精确版本、范围推断、上下界；`src/forward/util.ts` 的 `inspectProjectMetadata` 支持 Fabric/Quilt 元数据、`settings.gradle(.kts)` 与多模块目录发现，聚合 `loaders` 并推导 `modId`。
4. **`route` 意图推荐与前提检查**：`src/registry/intent.ts` 提升反向/反编译/迁移意图的 pipeline 推荐并选择正确 preset；`preconditionsFor` 在已有有效目标时不再误报缺 `target`，`iOwnTheRights` 仍只提示、不代填。

### 1. 回归前后对比：autoProbe（JAR）

| 样本 | v4.1.0 | v4.2.0 | 判定 |
| --- | --- | --- | --- |
| Inventory Profiles Next | forge / MC `1.20` / clean，score 0.22 / `needsMapping:false` / suggested `null` | forge / MC **`1.20.1`**（由 `[1.20,1.20.2)` 窄区间推断）/ **`lightly-obfuscated`**，全量名字分数 0.18 / pipeline 二次意见 3 层 `rename, metadata-strip, synthetic-noise`、difficulty 26/100 `moderate` / **`needsMapping:true`** / suggested **`srg`** | 误判消除 |
| FerriteCore | fabric / `1.21.1` / ferritecore / clean，score 0 | 相同；精确版本证据来自 `META-INF/MANIFEST.MF` 的 `Build-On-Minecraft: "1.21.1"` | 正常 JAR 未受影响 |
| ModMenu | fabric / `1.21` / modmenu / clean，score 0 | fabric / `1.21` / modmenu / clean，score 0；元数据仅声明 `>=1.21-beta.2`，manifest `Fabric-Minecraft-Version: 1.21` | 仍为粗粒度（遗留，见 §4） |
| Cloth Config | neoforge / `null` / cloth_config / clean，score 0 | neoforge / `null` / cloth_config / clean，score 0；`neoforge.mods.toml` 只有 neoforge 依赖，`MANIFEST.MF` 仅 `Manifest-Version` | 仍为空（遗留，见 §4） |
| Litematica | fabric / `1.21` / litematica / clean，score 0 | fabric / `1.21` / litematica / clean，score 0；元数据声明 `>=1.21 <=1.21.1`，manifest 给出 `Fabric-Minecraft-Version: 1.21` | 仍为粗粒度（遗留） |
| Malilib | fabric / `1.21` / malilib / clean，score 0 | 同左（同 Litematica 的声明形态） | 仍为粗粒度（遗留） |
| MiniHUD | fabric / `1.21` / minihud / clean，score 0 | 同左（同 Litematica 的声明形态） | 仍为粗粒度（遗留） |

- 7 个 JAR 的 loader 与 modId 均正确；6 个 clean JAR 全部保持 `clean / score 0 / needsMapping:false / suggestedMappingSource:null`，没有被边界二次校验误升为需要映射。
- IPN 的 preflight 读取到 986 类、46 资源，名字分数由旧版 179/800（0.22）改为全量 179/986（0.18），并识别出 146 个单字符类名，pipeline 二次校验把它提升为 `lightly-obfuscated`。
- IPN 的 `autoProbe()` 返回摘要中 `obfuscation.signals` 保留了二次校验说明，但结构化的 `obfuscation.pipeline` 字段在摘要对象中缺失（完整 `preflight.obfuscation.pipeline` 存在）。这是观测性遗留，不影响 `needsMapping` 与映射挂载（见 §4）。

### 2. 回归前后对比：autoProbe（Gradle 工程）

| 工程 | v4.1.0 | v4.2.0 | 判定 |
| --- | --- | --- | --- |
| ModMenu | workspace / fabric / MC 26.3 / **modId `null`** / nativeEra true | workspace / loader fabric，`loaders:["fabric"]` / MC 26.3 / **modId `modmenu`**（来源 `src/main/resources/fabric.mod.json`） | modId 已补齐 |
| Cloth Config | workspace / **loader `null`** / MC 1.19.1 / **modId `null`** | workspace / **loader `fabric`，`loaders:["fabric","forge"]`** / MC 1.19.1（`gradle.properties`）/ **modId `cloth-config`**（来源 `fabric/src/main/resources/fabric.mod.json`） | loader、modId 已补齐，多加载器聚合生效 |
| Just Enough Items | workspace / neoforge / MC 26.4 / modId `jei` | workspace / loader `neoforge`，`loaders:["neoforge","fabric"]` / MC 26.4 / modId `jei`（`gradle.properties`） | 主 loader 与 modId 保持正确，补充了完整 `loaders` 列表 |

### 3. 回归前后对比：route（`mc_mod_workspace action="route"`）

| 场景（重建意图文本） | v4.1.0 | v4.2.0 | 判定 |
| --- | --- | --- | --- |
| 安全审计（FerriteCore，`这个 jar 混淆很重，做一次安全审计`） | pipeline 0.69，`security-audit`，缺 `iOwnTheRights` | pipeline **0.84**，`security-audit`，仍只提示缺 `iOwnTheRights` | 推荐正确，许可前提未被代填 |
| 混淆 JAR 反混淆（IPN，`帮我把这个混淆 jar 反混淆，提取字符串并做逆向分析`） | `obfuscation-pipeline` 0.65 居首，无 `reverse-inspect` | pipeline **0.88** `preset:"reverse-inspect"` 居首；备选 `obfuscation-pipeline` 0.65、`strings` 0.65；缺 `iOwnTheRights` | 已修复 |
| clean JAR 反编译（FerriteCore，`把这个 jar 反编译成源码，检查混淆和字符串`） | `decompile` 0.77 居首，无 `reverse-inspect` | pipeline **0.88** `reverse-inspect` 居首，`decompile` 0.77 第二；缺 `iOwnTheRights` | 已修复 |
| JEI 迁移（`检查这个工程的依赖、配方、API 迁移和跨平台风险`） | pipeline 0.69 `migration-check`，**误报缺 `target`** | pipeline **0.88** `migration-check`，`missingPreconditions:[]` | 推荐与前提检查均已修复 |
| ModMenu 迁移（`升级这个 Fabric 工程前检查迁移风险`） | `semantic-migrate` 0.65 居首；pipeline 0.57，**误报缺 `target`** | pipeline **0.88** `migration-check`，`missingPreconditions:[]`；`semantic-migrate` 0.65 备选 | 已修复 |
| Cloth Config 多加载器迁移（`多加载器工程迁移`） | `semantic-migrate` 0.65 居首；pipeline 0.57，**误报缺 `target`** | pipeline **0.88** `migration-check`，`missingPreconditions:[]`；`semantic-migrate` 0.65 备选 | 已修复 |
| 许可证（FerriteCore，`检查这个 jar 的许可证和版权`） | `license-audit` 0.65，缺 `iOwnTheRights` | `license-audit` **0.77**，唯一候选，缺 `iOwnTheRights` | 保持正确 |
| 污点流（FerriteCore，`分析这个 jar 的污点流和数据流`） | `taint-flow` 0.65，缺 `iOwnTheRights` | `taint-flow` **0.77**，唯一候选，缺 `iOwnTheRights` | 保持正确 |
| 合成配方（JEI 工程，`审计这个工程的合成配方`） | `recipe-audit` 0.65 | `recipe-audit` **0.65** 居首，`missingPreconditions:[]`；pipeline 0.57 备选 | 保持正确 |
| 无授权文本（`反编译 C:/tmp/unknown.jar 看看源码`） | `decompile` 0.65，缺 `iOwnTheRights`，未代填 | pipeline **0.88** `reverse-inspect` 居首，`decompile` 0.77 第二；仍缺 `iOwnTheRights` 且未代填 | 反编译/逆向意图提升带来的预期变化，非前提误报 |

- 三个迁移场景的 `missingPreconditions` 均为空；JAR 所有路径上 `iOwnTheRights` 仍保留为待用户确认的前提。
- 低分备选（如 `risk-report`）自身仍会携带其 jar-only 的 kind/许可提示，这是候选信息，不是顶层推荐的前提误报。

### 4. 回归前后对比：`reverse-inspect`

| 样本 | v4.1.0 | v4.2.0 | 判定 |
| --- | --- | --- | --- |
| Inventory Profiles Next | 4/4 阶段 ok；mapping `{needed:false,attempted:false,mounted:false}`；decompile 932 文件、1 warning；5 findings（1w+4i） | 4/4 阶段 ok，summary `reverse-inspect: 4/4 stage(s) ran, mapping srg`；mapping **`{needed:true,attempted:true,mounted:true,source:"srg",format:"tsrg",mcVersion:"1.20.1",stats:{classes:7411,fields:32920,methods:60857}}`**；pipeline 3 层 / 26 分 `moderate`；decompile 932 文件、`mappings srg (7411 class(es) named)`、1 warning；7 findings（1w+6i），含 `PIPELINE_MAPPING_MOUNTED` | 混淆识别与自动挂载已生效 |
| FerriteCore | 4/4 ok；mapping 未挂载（clean）；61 文件；4 findings（1w+3i）；pipeline 1 层 / 8 分 `light` | 4/4 ok；mapping 未挂载；61 文件；4 findings（1w+3i）；pipeline 1 层 / 8 分 `light` | 与旧基线一致，未被误升格 |
| ModMenu | 未测 | 4/4 ok；mapping 未挂载；pipeline 1 层 / 8 分 `light`；decompile 53 文件；共 4 findings（1w+3i） | clean 未误伤 |
| Cloth Config | 未测 | 4/4 ok；mapping 未挂载；pipeline **2 层 / 30 分 `moderate`**（string-encryption + synthetic-noise）；decompile 332 文件；共 6 findings（2w+4i） | 探针仍判 clean，未被要求挂映射；pipeline 层信号存在噪声（见 §5） |
| Litematica | 未测 | 4/4 ok；mapping 未挂载；pipeline 1 层 / 8 分 `light`；decompile 242 文件；共 3 findings（1w+2i） | clean 未误伤 |
| Malilib | 未测 | 4/4 ok；mapping 未挂载；pipeline 1 层 / 8 分 `light`；decompile 381 文件；共 4 findings（1w+3i） | clean 未误伤 |
| MiniHUD | 未测 | 4/4 ok；mapping 未挂载；pipeline 1 层 / 8 分 `light`；decompile 221 文件；共 4 findings（2w+2i） | clean 未误伤 |

- IPN 映射挂载证据：`srg`（`tsrg`）来源为 `mcp_config-1.20.1.zip` + Mojang `client.txt`，共 7411 类 / 32920 字段 / 60857 方法；decompile finding 含 `[decompile] decompiled 932 file(s) ... mappings srg (7411 class(es) named)`，stages trace 中 decompile 标记 ok，并在 notes 写明映射在后续阶段前挂载。旧版 `needed:false` 下不会准备任何映射。
- IPN 产物抽查：`reverse-out/ipn` 共 932 个 `.java`，其中 807 个类名为可读长名；229 个文件包含可读的 `net.minecraft.*` import（如 `net.minecraft.client.gui.screens.Screen`）；`net.minecraft.class_` 未映射引用为 0。仍余 125 个 `org/anti_ad/a/...` 的短名类（第三方自混淆辅助类，不在 Minecraft 映射表内），这既非探测误判，也不是挂载失败。
- 新版其余 6 个 clean JAR 的 `mapping` 均为 `{needed:false,attempted:false,mounted:false}`，没有触发映射下载或挂载。
- 告警中 `DECOMPILE_WARNING`（vanilla Minecraft jar not found）来自验收机未安装对应版本的原版 jar，是环境限制；MiniHUD 另有一条 `accessWidener` 未在 `fabric.mod.json` 声明的警告。

### 5. 回归前后对比：`security-audit`

| 样本 | v4.1.0 | v4.2.0 | 判定 |
| --- | --- | --- | --- |
| Inventory Profiles Next | 未测 | 6/6 ok；mapping srg 已挂载；12 findings（2w+10i），含 `LIGHTLY_OBFUSCATED`、`PIPELINE_MAPPING_MOUNTED`、`RISK_OBFUSCATED`、`TAINT_VALIDATED`；risk-report 26 条 medium，taint 0 path/0 source/986 类；license-audit 报 `GPL-3.0`、0 embedded | 全阶段通过 |
| FerriteCore | 6/6 ok（约 71 ms）；7 findings（2w+5i）；license MIT | 6/6 ok（72 ms）；7 findings（2w+5i）；license MIT、0 embedded | 与旧基线一致 |
| ModMenu | 6/6 ok（约 178 ms）；9 findings（3w+6i）；主 MIT，6 个嵌入 payload，另有 LICENSE_REVIEW | 6/6 ok（196 ms）；9 findings（3w+6i）；主 MIT，6 个嵌入 payload，另有 LICENSE_REVIEW | 与旧基线一致 |
| Cloth Config | 未测 | 6/6 ok；10 findings（4w+6i）；license LGPL-3.0、0 embedded；risk-report 18 medium；taint 0 path/0 source/633 类；string-encryption 噪声见 §5 | 全阶段通过，mapping 未挂载 |
| Litematica | 未测 | 6/6 ok；6 findings（2w+4i）；license LGPL-3.0、0 embedded | 全阶段通过 |
| Malilib | 未测 | 6/6 ok；8 findings（3w+5i）；license LGPL-3.0、3 embedded | 全阶段通过 |
| MiniHUD | 未测 | 6/6 ok；6 findings（2w+4i）；license LGPL-3.0、0 embedded | 全阶段通过 |

- 7 个 JAR 的 `security-audit` 全部 `6/6 stage(s) ran`、`ok:true`、0 error；只有 IPN 的 `mapping` 为挂载状态，其余为未挂载。
- Taint 全部为 `TAINT_CLEAN`（0 条已知 source→sink 路径）；`TAINT_GAPS` 是分析器对未建模指令的既有告警，不是漏洞或误判。

### 6. 回归前后对比：`migration-check`（三个 Gradle 工程）

| 工程 | v4.1.0 | v4.2.0 | 判定 |
| --- | --- | --- | --- |
| ModMenu（probe：fabric / 26.3 / modmenu） | `4/4 stage(s) ran`；29 findings（25w+4i）；recipe-audit / semantic-migrate 按 `neoforge 1.21.1` 运行，出现 `RECIPE_LOADER_MISMATCH`（fabric mod but target neoforge 1.21.1）、`RECIPE_REGISTRY_UNSCANNED`，semantic-migrate 35 changes / 66 files，cross-platform-precheck `COMPAT_CLEAN` 65 files | summary **`migration-check: 1/4 stage(s) ran`**；ok true，4 findings（3w+1i）；`dependency-check` ok（2 dependency declarations / 0 registrations / 0 conflicts）；recipe-audit / semantic-migrate / cross-platform-precheck 均 `skipped:true, skipTerminal:true`，reason 写明 `probed target "fabric 26.3" is not in FORWARD_TARGETS (unsupported)` 且 `instead of falling back to the default "neoforge 1.21.1"`；3 条 `PIPELINE_FORWARD_TARGET_UNSUPPORTED` + `DEP_CLEAN` | 不再静默回退，误导性 `RECIPE_LOADER_MISMATCH` 消除 |
| Cloth Config（probe：fabric / 1.19.1 / cloth-config，loaders `[fabric,forge]`） | `4/4 stage(s) ran`；28 findings（26w+2i）；实际 target 同为 `neoforge 1.21.1`；recipe-audit `RECIPE_NONE_FOUND` + `RECIPE_REGISTRY_UNSCANNED`，semantic-migrate 273 changes / 154 files，cross-platform-precheck `COMPAT_NO_SOURCES` | summary **`migration-check: 1/4 stage(s) ran`**；ok true，4 findings（3w+1i）；dependency-check ok（0 / 0 / 0）；后三阶段 `skipped:true, skipTerminal:true`，reason 为 `probed target "fabric 1.19.1" is not in FORWARD_TARGETS (unsupported)`，不回退 `neoforge 1.21.1`；3 条 warning + `DEP_CLEAN` | 不再静默回退，误导性 `COMPAT_NO_SOURCES` 消除；多模块依赖声明覆盖不足仍在（见 §5） |
| Just Enough Items（probe：neoforge / 26.4 / jei，loaders `[neoforge,fabric]`） | `4/4 stage(s) ran`；27 findings（26w+1i）；target 为 `neoforge 1.21.1`；recipe-audit `RECIPE_NONE_FOUND`，semantic-migrate 436 changes / 1296 files（24 SEM_CLIENT_ONLY_IN_COMMON），cross-platform-precheck `COMPAT_NO_SOURCES` | summary **`migration-check: 1/4 stage(s) ran`**；ok true，4 findings（3w+1i）；dependency-check ok（0 / 2 / 0）；后三阶段 `skipped:true, skipTerminal:true`，reason 为 `probed target "neoforge 26.4" is not in FORWARD_TARGETS (unsupported)`，不回退 `neoforge 1.21.1`；3 条 warning + `DEP_CLEAN` | 不再静默回退，误导性 `COMPAT_NO_SOURCES` 消除；多模块依赖声明覆盖不足仍在（见 §5） |

- 三个工程合计：每个都是 `1/4` 阶段实际运行、`3` 条 `PIPELINE_FORWARD_TARGET_UNSUPPORTED`、`report.ok:true`、0 error；不再出现任何以 `target is neoforge 1.21.1` 为对象的 `RECIPE_LOADER_MISMATCH` / `RECIPE_CLEAN` / `COMPAT_NO_SOURCES`。
- 由于当前 `FORWARD_TARGETS` 不含 `fabric 26.3`、`fabric 1.19.1`、`neoforge 26.4`，三个真实工程的后三个 backward/migration 阶段在本版按设计跳过；这是显式不支持和原因说明，而不是静默套用默认版本。

### 7. 四类误判验收结论

| 关注点 | 结论 | 证据摘要 |
| --- | --- | --- |
| 混淆 JAR 识别与自动挂映射，且不误伤 clean JAR | **通过** | IPN 由 `clean / 0.22 / needsMapping:false` 变为 `lightly-obfuscated / 0.18 / pipeline 3 层 26 分 moderate / needsMapping:true / suggested srg`；`reverse-inspect` 与 `security-audit` 均实际挂载 1.20.1 SRG（7411 类），decompile 输出 0 处未映射 `net.minecraft.class_`；6 个 clean JAR 全部保持 `clean / 0 / needsMapping:false`，均未挂载映射 |
| 三个 Gradle 工程不再回退 `neoforge 1.21.1` | **通过** | 三工程每个均 `1/4 stage(s) ran`、3 条 `PIPELINE_FORWARD_TARGET_UNSUPPORTED`；reason 分别引用 `fabric 26.3` / `fabric 1.19.1` / `neoforge 26.4`；旧版误导性的 `RECIPE_LOADER_MISMATCH`、`COMPAT_NO_SOURCES` 不再出现 |
| mcVersion / loader / modId 提取 | **部分补齐（受样本元数据限制）** | IPN `mcVersion` 由 `1.20` 精确到 `1.20.1`，FerriteCore 为 `1.21.1`；ModMenu 工程 `modId` 由 `null` 补齐为 `modmenu`；Cloth Config 工程 `loader`/`modId` 由 `null` 补齐为 `fabric`（`[fabric,forge]`）/`cloth-config`；JEI 保持 `neoforge`/`jei` 并补全 `loaders:[neoforge,fabric]`。ModMenu / Litematica / Malilib / MiniHUD 的 JAR 仍为 `1.21`、Cloth Config JAR 仍为 `null`（见 §5 遗留 1） |
| route 推荐与前提检查 | **通过** | 反混淆/反编译意图升至 pipeline 0.88 `reverse-inspect` 首位；其他 JAR 意图保留各自顶层（security .84、license .77、taint .77、recipe .65）；三个迁移场景均由 pipeline 0.88 `migration-check` 居首且 `missingPreconditions:[]`；所有 JAR 路径仍正确提示 `iOwnTheRights` 且不代填 |

### 8. 遗留与观测（不阻断本次四类误判验收）

1. **部分 JAR 的 `mcVersion` 仍偏粗或为空（元数据上限）**：ModMenu、Litematica、Malilib、MiniHUD 的 `fabric.mod.json` 只给出下界/范围（`>=1.21-beta.2` 或 `>=1.21 <=1.21.1`），打包的 `manifest` 的 `Fabric-Minecraft-Version` 也只写 `1.21`，因此无法在不猜测的前提下确定 `1.21.1`；Cloth Config 的 `neoforge.mods.toml` 只声明 neoforge 依赖 `[21.0.110-beta,)`，`MANIFEST.MF` 仅含 `Manifest-Version`，JAR 内无 Minecraft 版本证据，保持 `null` 并给 `MC_VERSION_UNKNOWN` 是诚实结果。当前可立即用 `mcVersion` 显式覆盖；若要从根上补齐，需要额外的可信来源（如对应构建元数据或 Gradle 缓存）而非从文件名猜版本。
2. **`autoProbe()` 摘要对象未透出 `obfuscation.pipeline`**：IPN 的完整 `preflight.obfuscation.pipeline` 为 `{layers:3, layerIds:["rename","metadata-strip","synthetic-noise"], difficulty:26, band:"moderate"}`，但 `autoProbe` 返回的 `obfuscation` 仅保留 status/score/signals/needsMapping，未带 `pipeline` 结构化字段（`signals` 文本仍含 3 层与 26 分的说明，分类与挂载不受影响）。属于观测性完整度遗留，可在后续在 `probeJar` 组装时透传。
3. **Cloth Config 的 pipeline 层检测存在启发式噪声**：`reverse-inspect` 与 `security-audit` 中 `obfuscation-pipeline` 对该 clean JAR 报告 `string encryption (confidence 40%)` 与 `synthetic-noise`，合计 2 层 / difficulty 30 `moderate`；`strings` 报 2 个 decryptor（`Base64Coder.decodeString`、`UriEncoder.decode`，均为 shaded 辅助工具）。由于名字分数为 0 且没有 rename 层，`preflight` 保持 `clean / needsMapping:false`，没有触发映射挂载；这是层信号的已知启发式噪声，不构成 clean JAR 被误判为需映射。若后续希望 pipeline 的 `band` 也不报 `moderate`，应降低字符串解码辅助类的误报，而放宽前置阈值会带来真实误伤风险。
4. **迁移能力本身仍有覆盖缺口**：`migration-check` 的 `dependency-check` 对 Cloth Config 与 JEI 仍报 `0 dependency declaration(s)`（旧版已有；多模块/Kotlin DSL 解析未覆盖），只是本轮不再连带出 `COMPAT_NO_SOURCES` / `RECIPE_LOADER_MISMATCH`。且因为三工程探测版本均不在 `FORWARD_TARGETS`，后三个 target 依赖阶段被跳过 —— 若未来将 26.x 纳入 target 矩阵或用户显式传受支持 target，需先扩展多模块源码根与依赖扫描能力，否则旧限制可能重新显现。
5. **范围外观测**：`security-audit` 的 `license-audit` 将 IPN 识别为 `GPL-3.0`，而 v4.1.0 报告记录其公开许可证为 `AGPL-3.0-or-later`；这属于许可证识别精度问题，不在本轮四类误判之列，建议后续单独校验 AGPL 识别。`reverse-inspect` 各 clean JAR 的 `DECOMPILE_WARNING`（vanilla jar 未安装）为验收环境限制，MiniHUD 的 `accessWidener` 未在 `fabric.mod.json` 声明为其打包元数据现状。

### 9. 测试

- 回归脚本与结果仅保存在本地 `%TEMP%\v420-regression`（结果 JSON、日志与反编译产物），未入库；临时探针脚本 `.tmp-v420-*.mjs` 已清理。
- 全量测试：**76 套件 / 2395 checks，0 failed**（`tsc -p tsconfig.json` 通过，直接以 Node v26.10.0 顺序执行 `package.json` 的 `scripts.test`；日志 `%TEMP%\dsh-mc-full-20261220-2010.log`）；`docs/FULL-SOURCE.md` 已重新生成（269 files / 96241 lines），`gen-full-source --check` 通过。其中本次相关：`v420-obfuscation.mjs` 4/4、`v420-autoprobe.mjs` 7/7、`v420-route.mjs` 10/10、`v400-workflow.mjs` 31/31、`v400-resume.mjs` 30/30、`v410-convergence.mjs` 13/13、`features-advanced.mjs` 70/70、`regressions-v110.mjs` 14/14。
