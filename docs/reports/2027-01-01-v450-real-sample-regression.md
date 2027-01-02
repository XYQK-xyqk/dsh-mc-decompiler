# v4.5.0 综合真实样本回归验收报告

- **日期**：2027-01-01
- **被测版本**：v4.5.0（`package.json` version `4.5.0`；`src/common/version.ts` `4.5.0`；基线 HEAD `a9e6dc8`）
- **对照报告**：[2026-12-20-v420-real-sample-regression.md](2026-12-20-v420-real-sample-regression.md)（v4.2.0）
- **结论**：本轮只做回归验证、报告落盘和 README 漂移清理，**未改动业务代码、测试代码，也未移除任何 v3.x 弃用参数别名**。v4.2.1 的 IPN SRG 成员引用残留从 v4.2.0 的 `m_` 1037 处 / `f_` 371 处降到 **0 / 0**（932 个 `.java` 文件不变）；v4.2.2 的 Cloth Config clean JAR 字符串误报已消除（`strings` 为 `plaintext`，pipeline 仅 8 分 `synthetic-noise`，无 `STRINGS_ENCRYPTED` / `PIPELINE_STRING_ENCRYPTION`，原两个解码 helper 仍以 info 输出并带 `suppressedReason`）；v4.3.0 多模块依赖解析在真实 Cloth Config 工程识别 4 个模块条目 / 16 条声明，在 JEI 工程识别 10 个模块条目 / 8 条声明且 0 冲突；v4.4.0 / v4.5.0 的 AppleSkin 3.0.6 Fabric、Trinkets 3.10.0（显式 pin 1.21.1）、KubeJS NeoForge 2101.7.2-build.381 与 Fabric API 0.116.19 均得到预期指标；`node test/v400-resume.mjs` 30/30、`node test/v400-features.mjs` 36/36 通过，全量 `npm test` 为 **81 套件 / 2430 checks，0 failed**。局部缺口（AppleSkin 3.0.6 Forge、真实 `libs.versions.toml` 工程、旧 `%TEMP%\v420-regression` 样本目录）已在第 1、6 节明确标出。

## 1. 测试环境与样本

| 项 | 值 |
| --- | --- |
| 机器 / 系统 | Windows，工作目录 `D:\works\dsh-mc-decompiler` |
| Node | v26.10.0 |
| Java | Java 25 LTS |
| 基线 | HEAD `a9e6dc8`（v4.5.0），工作区起始干净 |
| 构建 | `node node_modules/typescript/bin/tsc -p tsconfig.json`，exit 0 |
| 样本根目录 | `%TEMP%\v450-regression`（`jars\`、`projects\`、`out\`、`cache\`，临时样本，不入库） |
| 旧样本根目录 | `%TEMP%\v420-regression` 在本轮开始时已不存在；旧报告引用的 JAR / 工程路径无法原样复用 |
| 验收脚本 | `%TEMP%\v450-regression\audit-checks.mjs`、`dependency-check.mjs`、`preflight-checks.mjs`、`ipn-run.mjs`、`decompile-checks.mjs`、`appleskin-pin.mjs`（均为临时脚本，不入库） |

### 1.1 本轮获取的开源 JAR

| 样本 | 实际目标 / 变体 | 大小（字节） | SHA256（前 16 位） | 来源 |
| --- | --- | --- | --- | --- |
| InventoryProfilesNext-forge-1.20-1.10.20.jar | Forge 1.20.1（本地已有） | 1457354 | `2F664F23ED031F6C` | 本地 `D:\ilusi\.minecraft\versions\凋包\mods\`；与旧报告前缀一致 |
| cloth-config-15.0.166-neoforge.jar | NeoForge，1.21.x 未精确声明 | 1164704 | `A9E5A11956B9E160` | Modrinth：`9s6osm5g` / `hKRoaPL6` |
| appleskin-fabric-mc1.21-3.0.6.jar | Fabric，3.0.6 | 1082585 | `9A19CEC1294B1BC7` | Modrinth：`EsAfCjCV` / `b5ZiCjAr` |
| trinkets-3.10.0.jar | Fabric，3.10.0 | 272944 | `349FD2AA8930B232` | Modrinth：`5aaWibi9` / `JagCscwi` |
| fabric-api-0.116.19+1.21.1.jar | Fabric，0.116.19 | 2453994 | `45EAEA339DA225D0` | Modrinth：`P7dR8mSH` / `xAFIszFy` |
| kubejs-neoforge-2101.7.2-build.381.jar | NeoForge，2101.7.2-build.381 | 2295092 | `07D8CB7AC1F7EF81` | Modrinth：`umyGl7zF` / `GDXCpKlp` |

补充本地样本（不是需求指定版本，只用来补充 Forge 变体的旁证）：

| 样本 | 实际目标 / 变体 | 大小（字节） | SHA256（前 16 位） | 来源 |
| --- | --- | --- | --- | --- |
| `[苹果皮] appleskin-forge-mc1.20.1-2.5.1.jar` | Forge 1.20.1，2.5.1 | 47428 | `E12419E43E3BABC8` | 本地 `D:\ilusi\.minecraft\versions\凋包\mods\` |
| `kubejs-forge-2001.6.5-build.26.jar` | Forge 1.20.1，2001.6.5-build.26 | 1658792 | `1769312192FBF9D7` | 本地 `D:\ilusi\.minecraft\versions\凋包\mods\` |
| `cloth-config-11.1.136-forge.jar`、`cloth-config-26.1.154.jar` | 本地其他版本对照 | — | — | 本地已有；仅用于字符串/管道对照，三份结果一致 |

### 1.2 本轮获取的开源 Gradle 工程

| 工程 | 仓库 / commit | 类型 | 本轮用途 |
| --- | --- | --- | --- |
| Cloth Config | `shedaniel/ClothConfig` `23892946cc3a0d82065fe7b515ed1d257c8ee804` | 多加载器 Groovy 工程（根 `build.gradle` + `common/`、`fabric/`、`forge/`） | `dependency-check` |
| JustEnoughItems | `mezz/JustEnoughItems` `7ddc4983ab7375ef5b4a4625fa1f09cfe2dacb9a` | NeoForge 多子工程 Kotlin DSL（`build.gradle.kts` × 10） | `dependency-check` |

### 1.3 未在本地找到 / 跳过的指定样本

| 样本 / 路径 | 状态 | 说明 |
| --- | --- | --- |
| AppleSkin 3.0.6 **Forge** JAR | **未在本地找到 / 跳过** | 本地 `%TEMP%\v420-regression\jars\` 已不存在；`D:\ilusi\.minecraft\versions\凋包\mods\` 只有 AppleSkin Forge **2.5.1**；Modrinth 的 `EsAfCjCV` 只有 Fabric 与 NeoForge 构建，没有 3.0.6 Forge 文件。已用 AppleSkin Fabric 3.0.6 与本地 Forge 2.5.1 分别实测并明确区分。 |
| 真实 `gradle/libs.versions.toml` 工程样本 | **未在本地找到 / 跳过真实工程覆盖** | Cloth Config 与 JEI 的检出目录均无 `gradle/libs.versions.toml`、无 `libs.*` 引用；版本目录解析仅由离线合成套件 `test/v430-gradle-deps.mjs`（7 项）覆盖。 |
| ModMenu 工程、旧报告其余 JAR | **未在本地找到 / 跳过** | `%TEMP%\v420-regression` 与 `%TEMP%\v420-regression\projects` 均不存在；本轮按需求只重新获取了上表列出的版本样本。 |

## 2. 需求 → 模式对照

| 验收需求 | 代码落点 | 本轮实测入口 |
| --- | --- | --- |
| v4.2.1 IPN：默认 `renameContent: true` 后 SRG 成员引用消失 | `src/workspace/pipeline.ts`、`src/core/rename.ts` | `runWorkspace` preset `reverse-inspect`（真实 IPN JAR） |
| v4.2.2 Cloth Config：shaded / 零调用点解码 helper 不再触发字符串加密误报 | `src/audit/modes-core.ts`、`src/audit/pipeline.ts` | `executeDecompileTool` `mode:"strings"` + `mode:"obfuscation-pipeline"`（真实 JAR） |
| v4.3.0 多模块 Gradle / Kotlin DSL / catalog 依赖解析 | `src/forward/checks.ts`、`src/forward/util.ts` | `runForward` / `mode:"dependency-check"`（Cloth Config、JEI 工程） |
| v4.4.0 / v4.5.0 映射链、版本提示、粗下界风险、无类 JAR 错误码 | `src/core/mappings.ts`、`src/core/minecraft-version.ts`、`src/core/preflight.ts`、`src/tool/execute.ts` | `executeDecompileTool` `mode:"preflight"` + `mode:"decompile"`（AppleSkin、Trinkets、KubeJS、Fabric API） |
| v4.x pipeline 断点续跑、DAG 分支调度、SARIF 2.1.0 导出 | `src/workspace/pipeline.ts`、`src/workspace/workflows.ts`、`src/common/tiers.ts` | `node test/v400-resume.mjs`、`node test/v400-features.mjs`（`runPipelineRaw` 临时工程端到端） |
| README 漂移清理 + 全量回归 | `README.md`、`docs/reports/README.md` | `npm test`、`node scripts/gen-full-source.mjs --check` |

## 3. 覆盖矩阵

| 样本 | preflight / 版本提示 | strings / pipeline | decompile / 映射 | dependency-check | 其他 |
| --- | --- | --- | --- | --- | --- |
| IPN Forge 1.20.1 | ✓（reverse-inspect 内） | ✓（reverse-inspect 内） | ✓（4/4 stages） | — | — |
| Cloth Config 15.0.166 NeoForge JAR | ✓ | ✓（主验收） | — | — | 另测本地 11.1.136 Forge / 26.1.154 字符串对照 |
| Cloth Config 工程 | — | — | — | ✓（16 声明） | — |
| JustEnoughItems 工程 | — | — | — | ✓（8 声明） | — |
| AppleSkin 3.0.6 Fabric | ✓ | — | ✓（auto 1.21；另 pin 1.21.1） | — | — |
| AppleSkin 3.0.6 Forge | — | — | — | — | **未找到 / 跳过**；以本地 Forge 2.5.1 作补充 |
| Trinkets 3.10.0 | ✓（含 `MC_VERSION_COARSE`） | — | ✓（显式 pin 1.21.1；另测 auto 退化） | — | — |
| KubeJS NeoForge 2101.7.2-build.381 | ✓ | — | ✓（auto） | — | 本地 Forge 2001.6.5-build.26 补充对照 |
| Fabric API 0.116.19+1.21.1 | ✓（`NO_CLASSES`） | — | 2/2 稳定 `E_NO_CLASSES` | — | — |
| 临时工程 + 合成 workflow | — | — | — | — | checkpoint/resume 30 项、DAG 36 项、SARIF 断言 |

## 4. 首跑踩坑与观察

| 问题 / 观察 | 性质 | 本轮处理与结果 |
| --- | --- | --- |
| `%TEMP%\v420-regression` 在本轮已被清理，旧报告路径无样本 | 环境变化，不是产品缺陷 | 重新从 Modrinth / GitHub 获取上表指定版本到 `%TEMP%\v450-regression`；未编造旧路径数据；缺失的 AppleSkin 3.0.6 Forge 与真实 catalog 工程在第 1、6 节明示跳过 |
| AppleSkin 3.0.6 Fabric 在 `auto` 下发布 `MC_VERSION_COARSE`（low）：manifest `Fabric-Minecraft-Version: 1.21` 是上界约束而非精确目标；但映射仍可完成，29 个文件残留全 0 | 符合 v4.5.0 粗下界规则的观察；**不是代码缺陷** | 不改代码；在 5.4 记录 `declaredMinecraftVersion: "1.21"`、low `MC_VERSION_COARSE`、auto 与显式 pin `1.21.1` 两组结果。CHANGELOG 中“AppleSkin 不受影响”对应 Forge 2.5.1 的 `loader-derived` 提示（无粗下界风险），两者变体不同；后续文档可补一句消歧 |
| Trinkets 3.10.0 不传 `mcVersion` 时 `auto` 选 `1.18`（来自 `>1.18` 下界），残留大幅增加（`class_` 236 / `method_` 136 / `field_` 62）；显式 pin `1.21.1` 后为 0 / 2 / 0 | 粗下界风险提示按设计工作；**不是代码缺陷** | 记录两组数字；验收结论以显式 pin `1.21.1` 的 `method_` 2 / `class_` 0 / `field_` 0 为准，并保留 auto 退化证据说明为何必须 pin |
| 首版临时脚本 `appleskin-pin.mjs` 忘了把 `jarPath` 传给包装函数，得到 `E_BAD_ARGUMENT: Argument "jarPath" is required for mode="decompile".` | 验收脚本错误，不是产品缺陷 | 修正临时脚本的 `jarPath: c.jarPath` 后重跑成功；未改业务代码 |
| 所有反编译都带 `DECOMPILE_WARNING: vanilla: No vanilla Minecraft jar was found; decompiled sources will miss net.minecraft.* classes.` | 环境缺 vanilla JAR | 与旧报告一致的环境限制；不影响映射挂载、版本提示、残留正则计数 |
| 统计口径 | — | Fabric 残留按 `\bclass_\d+\b`、`\bmethod_\d+_?\b`、`\bfield_\d+_?\b` 递归统计；SRG 残留按 `\bm_\d+_`、`\bf_\d+_` 统计（与旧报告 `\bm_\d+_\b` 等价，`_` 为词字符）。同时记录出现次数、所在文件数与唯一名字数（后者只在 IPN 对照表列出） |

## 5. 全量结果

### 5.1 v4.2.1 复测：IPN Forge 1.20.1 `reverse-inspect`

入口：`runWorkspace`，preset `reverse-inspect`，`iOwnTheRights:true`、`write:true`、`useCache:false`，输出 `%TEMP%\v450-regression\out\ipn`。

- 结果：`ok:true`，summary `reverse-inspect: 4/4 stage(s) ran, mapping srg`；probe 为 `forge`、`1.20.1`、`lightly-obfuscated`（score 0.18，986 classes，3 layers `rename / metadata-strip / synthetic-noise`，difficulty 26 moderate）；mapping 实际挂载 `srg`，stats `classes:7411 / fields:32920 / methods:60857`；decompile stage `932 file(s)`；strings stage `verdict plaintext: 0 decryptor method(s), 0 encrypted-looking literal(s), 40 readable clue(s)`。
- 唯一 warning 为上述缺 vanilla JAR 的 `DECOMPILE_WARNING`；无错误。

| IPN 产物统计（932 个 `.java`，递归 `out\ipn`） | v4.2.0 基线（旧报告） | v4.5.0 本轮实测 | 变化 |
| --- | --- | --- | --- |
| `m_\d+_` 出现次数 | 1037 | **0** | 清零 |
| 含 `m_\d+_` 的文件数 | 125 | **0** | 清零 |
| `m_\d+_` 唯一名字数 | 134 | **0** | 清零 |
| `f_\d+_` 出现次数 | 371 | **0** | 清零 |
| 含 `f_\d+_` 的文件数 | 57 | **0** | 清零 |
| `f_\d+_` 唯一名字数 | 52 | **0** | 清零 |
| 反编译 `.java` 文件数 | 932 | 932 | 不变 |

结论：默认 `renameContent: true` 生效，v4.2.0 报告 §6 遗留 #1 的 SRG 成员引用残留已在本轮真实样本上归零。

### 5.2 v4.2.2 复测：Cloth Config 15.0.166 NeoForge clean JAR

样本：`cloth-config-15.0.166-neoforge.jar`（SHA256 前 16 位 `A9E5A11956B9E160`，与旧报告一致）。

| 检查项 | v4.2.0 基线（旧报告） | v4.5.0 本轮实测 |
| --- | --- | --- |
| `strings` verdict | `string-encryption` | **`plaintext`** |
| `STRINGS_ENCRYPTED` warning | 有 | **无**（0 条） |
| `STRING_DECRYPTOR` info | 2 条 | **2 条保留**（仍可审计） |
| `STRINGS_DECRYPTOR_SUPPRESSED` info | 无 | **1 条**：`2 decoder helper(s) (1 unused, 1 shaded library) did not count as string-encryption evidence.` |
| `STRINGS_PLAINTEXT` info | 无 | 1 条 |
| `obfuscation-pipeline` | 2 层 / 30 分 `moderate`（`string-encryption` + `synthetic-noise`） | **1 层 / 8 分**，仅 `synthetic-noise`（weight 8） |
| `PIPELINE_STRING_ENCRYPTION` | 有 | **无**；仅 `PIPELINE_SYNTHETIC_NOISE` |
| 字符串 summary | — | `verdict plaintext: 2 decryptor method(s), 0 encrypted-looking literal(s), 40 readable clue(s)` |

两个解码器候选的实测元数据（仍全部保留在 `decryptors` 数组，info 未被删除）：

| className | method | descriptor | callSites | shaded | suppressedReason | message 标注 |
| --- | --- | --- | --- | --- | --- | --- |
| `me.shedaniel.cloth.clothconfig.shadowed.org.yaml.snakeyaml.external.biz.base64Coder.Base64Coder` | `decodeString` | `(Ljava/lang/String;)Ljava/lang/String;` | 0 | `true` | `unused` | `[unused]` |
| `me.shedaniel.cloth.clothconfig.shadowed.org.yaml.snakeyaml.util.UriEncoder` | `decode` | `(Ljava/lang/String;)Ljava/lang/String;` | 2 | `true` | `shaded-library` | `[shaded library]` |

对照：本地 `cloth-config-11.1.136-forge.jar` 与 `cloth-config-26.1.154.jar` 也得到相同 verdict `plaintext`、相同 pipeline 层（仅 `synthetic-noise`，8 分）和相同的两条降权 `suppressedReason`；未出现 `STRINGS_ENCRYPTED` 或 `PIPELINE_STRING_ENCRYPTION`。旧报告 §6 遗留 #5 已消除。

### 5.3 v4.3.0 复测：真实多模块 Gradle 工程 `dependency-check`

| 工程 | 识别的模块条目 | 解析的 build 文件 | 依赖声明数 | registrations | 冲突数 | 未解析符号 | catalogErrors | 主要 finding |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cloth Config（`2389294`，Groovy DSL） | `["", "common", "fabric", "forge"]`（4 条，含根 `""`） | `build.gradle`、`common/build.gradle`、`fabric/build.gradle`、`forge/build.gradle`（4 个） | **16**（全部 external） | 0 | **0** | 0 | `[]` | `DEP_CLEAN` info；`DEP_DUPLICATE` info：`me.shedaniel.cloth:basic-math` 在 `modApi` 与 `include` 声明 2 次（同一模块内 info，不升级为错误） |
| JustEnoughItems（`7ddc498`，Kotlin DSL） | `["", "Changelog", "Common", "Fabric", "NeoForge", "VanillaServer", "Library", "Debug", "Gui", "buildSrc"]`（10 条，含根 `""`） | 10 个 `build.gradle.kts` | **8**（全部 external） | 2 | **0** | 0 | `[]` | `DEP_CLEAN` info |

- 对照旧报告（v4.2.0）：Cloth Config 工程当时 0 dependency declarations；JEI 工程 0 dependency declarations、2 registrations。本轮实际识别为 16 与 8 条声明，多模块 + Kotlin/Groovy DSL 解析均生效。
- **真实 catalog 覆盖缺口**：两个工程均没有 `gradle/libs.versions.toml`，也没有 `libs.*` 引用；`libs.versions.toml` 的 string / object / bundles / unresolved / malformed 解析仅由离线合成套件 `test/v430-gradle-deps.mjs`（7 项）覆盖，不能算作本轮真实工程实测。
- Cloth Config 工程 `DEP_DUPLICATE` 是同一坐标在 `modApi` 与 `include` 两个配置的重复声明 info；JEI 的 2 registrations 不产生冲突。

### 5.4 v4.4.0 / v4.5.0 汇总复核

#### 5.4.1 AppleSkin 3.0.6（Fabric）与 Forge 变体

| 样本 / 变体 | preflight `declaredMinecraftVersion` 与风险 | 映射 | `.java` 文件数 | `class_` | `method_` | `field_` | `m_` | `f_` | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| AppleSkin Fabric 3.0.6，`auto`（不传 `mcVersion`） | `"1.21"`（来源 `META-INF/MANIFEST.MF Fabric-Minecraft-Version`）；risks：low `NESTED_JARS`、low `MC_VERSION_COARSE` | intermediary，mcVersion `1.21` | 29 | 0 | 0 | 0 | 0 | 0 | 映射 warning：`Minecraft 1.21 came from the constraint 1.21 ... a bound rather than a target; members added after 1.21 keep their obfuscated names. Pass mcVersion to pin the game version.` |
| AppleSkin Fabric 3.0.6，显式 pin `mcVersion:"1.21.1"` | 同上（本次 pin 只改映射参数） | intermediary，mcVersion `1.21.1` | 29 | 0 | 0 | 0 | 0 | 0 | 仅 vanilla 缺失 warning；与旧 v4.4.0 记录（`class_` 0、`method_` 85）相比，v4.5.0 链式成员表补齐后 `method_` 进一步降到 **0** |
| AppleSkin **Forge 3.0.6** | — | — | — | — | — | — | — | — | **未在本地找到 / 跳过**：本地旧样本目录缺失；Modrinth 只有 Fabric / NeoForge 构建；本地 Forge 只有 2.5.1。缺失路径：`%TEMP%\v420-regression\jars\`、`D:\ilusi\.minecraft\versions\凋包\mods\` 下的 3.0.6 Forge JAR |
| AppleSkin Forge **2.5.1**（本地补充） | `"1.20.1"`（Forge loader 版本 47 线推导，`loader-derived`）；无 `MC_VERSION_COARSE` | srg，mcVersion `1.20.1` | 19 | 0 | 0 | 0 | 0 | 0 | 补充旁证：v4.5.0 实测 `m_`/`f_` 均为 0/0（旧 v4.4.0 记录为 152/43 → 0/0）；preflight 29 classes，无风险 |

说明：CHANGELOG `[4.5.0]` 第 3 节写“AppleSkin、Farmer's Delight 不受影响”，本轮实测对应的无粗下界风险变体是 **Forge 2.5.1**；**Fabric 3.0.6** 的 manifest 是 `1.21` 上界，按 v4.5.0 新规则会得到 low `MC_VERSION_COARSE`。这是同一规则在不同变体上的预期差异，记录为文档措辞可进一步消歧的观察，不是业务代码回归。

#### 5.4.2 Trinkets 3.10.0

| 运行方式 | preflight `declaredMinecraftVersion` 与风险 | 映射 | `.java` 文件数 | `class_` | `method_`（唯一名） | `field_` | `m_` | `f_` | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 显式 pin `mcVersion:"1.21.1"`（验收口径） | `">1.18"`，候选 `["1.18","1.21"]`；risks：low `NESTED_JARS`（2 nested jars）、low **`MC_VERSION_COARSE`**（消息：`Minecraft 1.18 comes from ">1.18" (fabric.mod.json depends.minecraft), which is a bound rather than a target; mappings downloaded for it may be older than the jar.`） | intermediary，mcVersion `1.21.1` | 55 | **0** | **2**（2 个唯一名） | **0** | 0 | 0 | 与 CHANGELOG v4.5.0 的 `method_` 400 → 2、`class_`/`field_` 0 一致；剩余 2 处为 jar 内陈旧 `method_` id（旧记录为 `@ModifyReturnValue` 注解中的 `method_5260`、`method_5236`） |
| `auto` 不传 `mcVersion`（退化对照） | 同上 | intermediary，mcVersion `1.18` | 55 | 236 | 136（45 个唯一名） | 62 | 0 | 0 | 映射 warning 明确提示 `>1.18` 是下界并建议 `Pass mcVersion to pin the game version.`；证明 `MC_VERSION_COARSE` 风险提示对应真实退化，不是误报 |

结论：Trinkets 3.10.0 的 `MC_VERSION_COARSE` 风险提示存在且准确；按提示 pin `1.21.1` 后 `method_` 残留 2、`class_` 与 `field_` 均为 0。

#### 5.4.3 KubeJS

| 样本 / 变体 | preflight `declaredMinecraftVersion` 与风险 | 映射 | `.java` 文件数 | `class_` | `method_` | `field_` | `m_` | `f_` | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| KubeJS NeoForge 2101.7.2-build.381（主验收） | **`"1.21.1"`**（NeoForge 21.1.199 加载器依赖推导，`loader-derived`）；仅 low `NESTED_JARS`（3），**无** `MC_VERSION_COARSE` | srg，mcVersion `1.21.1` | 877 | 0 | 0 | 0 | 0 | 0 | CHANGELOG 记录 877 文件三类残留全 0，本轮一致；另带 8 条 `remap = false` Mixin 注解原样保留的 warning（非残留统计对象） |
| KubeJS Forge 2001.6.5-build.26（本地补充，非需求指定构建） | `"1.20.1"`（Forge 47 线推导）；low `NESTED_JARS`；另 `mixin: refmap kubejs-forge-refmap.json yielded no mixin targets` warning | srg，mcVersion `1.20.1` | 679 | 0 | 1 | 0 | 1 | 0 | 16 条 `remap = false` Mixin 注解原样保留；仅作旁证，不作为 2101.7.2 验收数字 |

结论：KubeJS NeoForge 2101.7.2-build.381 的 `declaredMinecraftVersion` 确实推导为 **`1.21.1`**，877 个反编译文件无 `class_` / `method_` / `field_` / `m_` / `f_` 残留。

#### 5.4.4 Fabric API 0.116.19（无类 JiJ 宿主）

| 检查项 | 实测结果 |
| --- | --- |
| preflight | loader `fabric`；`declaredMinecraftVersion` `">=1.21- <1.21.2-"`；0 classes；risks：medium `NO_CLASSES`、low `SIGNED_JAR`、low `NESTED_JARS`（49）；提示含 49 个 JiJ 载荷 |
| `mode:"decompile"` 第 1 次 | 拒绝，`error.code: "E_NO_CLASSES"`，`error.message: "The jar holds no .class entries of its own, so there is nothing to decompile."`，`error.hint: "It carries 49 Jar-in-Jar payload(s): pass includeNestedJars: true, or extract one payload and run the tool on it."` |
| `mode:"decompile"` 第 2 次 | 相同拒绝结果；**2/2 稳定返回 `E_NO_CLASSES`** |

### 5.5 v4.x 流水线端到端验证（离线临时工程）

两组均为 `runPipelineRaw` 端到端调用，使用临时目录工程夹具，不依赖外网；和旧报告一样，本轮没有在真实模组样本上重跑 checkpoint/resume / DAG / SARIF。

| 套件 | 命令 | 结果 | 本轮覆盖 |
| --- | --- | --- | --- |
| `test/v400-resume.mjs` | `node test/v400-resume.mjs` | **30 passed, 0 failed** | checkpoint 写入与 `PIPELINE_CHECKPOINT_RESUMED` 续跑、已完成 stage 复用、workflow 不同/缺失 key/dryRun/工作区 list·show·clear、`when:false` 视为 settled、上游失败/abort 的下游不恢复；SARIF：`sarifPath` 写出文件、`$schema` 含 `sarif`、`version === "2.1.0"`、`runs[0].tool.driver.name === "dsh-mc-decompiler"`、driver version 跟随 `PLUGIN_VERSION`、`results` 与 `tool.driver.rules` 非空且计数与 `data.sarif` 一致、invocation `executionSuccessful`/计数/摘要匹配、失败 workflow 不报成功、`write:false` 为 dry-run 不落盘、不可写路径保留 stage 结果并报错误 finding |
| `test/v400-features.mjs` | `node test/v400-features.mjs` | **36 passed, 0 failed** | `when` 条件求值与跳过 trace（不满足条件 stage `skipped:true`、trace `status:"skipped"`）、未解析 input 跳过并 warning、`onFailure` 默认 `continue` 失败后 dependents 仍运行、`onFailure:"abort"` 跳过后续 stage 且 trace reason 为 `aborted after stage "bad" failed (onFailure: "abort")`、needs 阻塞与 inputs 解析、旧别名兼容 |

### 5.6 自动化检查与文档校验

- 构建：`node node_modules/typescript/bin/tsc -p tsconfig.json` 通过，exit 0。
- 全量测试：`npm test` 通过，**81 套件 / 2430 checks，0 failed**（日志：`%TEMP%\dsh-mc-v450-acceptance-npm-test.log`；由 `package.json` 的 `scripts.test` 逐个以 Node 执行）。
- 流程套件单跑：`test/v400-resume.mjs` 30/30，`test/v400-features.mjs` 36/36。
- `docs/FULL-SOURCE.md`：因本轮 README / 报告索引更新，首次 `--check` 报 stale（expected 274 files / 98880 lines）；执行 `node scripts/gen-full-source.mjs` 重新生成（274 files / 98880 lines，v4.5.0）后再次 `--check` 通过（`docs/FULL-SOURCE.md is current (274 files / 98880 lines)`）。报告与报告索引不进入 FULL-SOURCE，但索引表格与文件一一对应会被该检查核对。
- 本轮只修改/新增 `docs/reports/2027-01-01-v450-real-sample-regression.md`、`docs/reports/README.md`、`README.md` 并同步重生成 `docs/FULL-SOURCE.md`；**未触碰业务代码、测试代码，未移除 v3.x 弃用别名**，未执行 `git commit`。

## 6. 已知未覆盖、缺口与下一步建议

### 未覆盖与缺口（真实存在）

1. **真正混淆的真实样本仍只有 IPN 一个**：其余 JAR（Cloth Config、AppleSkin、Trinkets、KubeJS、Fabric API）都是 clean / 仅含嵌套 jar 的开源构建，只能证明无假阳性或映射链有效，不能代表重度、多态或自定义 ClassLoader 混淆样本。下一步可增加第二个真实混淆模组 JAR（或公开的混淆测试样例）并覆盖更复杂的 SRG/Mixin 场景。
2. **AppleSkin 3.0.6 Forge 变体缺失**：本地旧样本目录 `%TEMP%\v420-regression` 已不存在；本地 mods 只有 AppleSkin Forge 2.5.1；Modrinth `EsAfCjCV` 无 3.0.6 Forge 文件。本轮用 Fabric 3.0.6 与 Forge 2.5.1（补充）分别验收，**不能把 Forge 2.5.1 的数字当成 Forge 3.0.6 的数字**。下一步若能找到 AppleSkin 3.0.6 Forge（其他发布渠道或旧缓存），再单独补测。
3. **真实 `gradle/libs.versions.toml` 工程未在本地样本中出现**：Cloth Config 与 JEI 两个检出目录均无该文件，版本目录的 string / object / bundles / unresolved / malformed 解析仅由离线 `test/v430-gradle-deps.mjs` 7 项覆盖；下一步可纳入带真实 `libs.versions.toml` 的开源多模块工程，验证跨模块 `libs.*` 解析与冲突降级在真实工程上的表现。
4. **旧 `%TEMP%\v420-regression` 其余样本未重测**：旧报告的 ModMenu 工程与其余 clean JAR 路径均缺失，本轮按需求只重新获取了 Cloth Config、AppleSkin、Trinkets、Fabric API、KubeJS 与 IPN；若要维持和旧报告的全样本逐项对照，需要重新下载整批样本。
5. **流程三项只在离线临时工程端到端验证**：checkpoint/resume、`when`/`onFailure`、SARIF 2.1.0 由 `test/v400-resume.mjs` 与 `test/v400-features.mjs` 覆盖，**未在真实模组 JAR 上重跑**；真实样本侧只跑了 IPN 的 `reverse-inspect`。下一步可用真实 Cloth Config / JEI 工程跑一次带 checkpoint 的 `migration-check` 和 `sarifPath` 导出，核对真实 findings 的 SARIF `results` 数量与报告计数。
6. **环境仍缺 vanilla Minecraft JAR**：所有反编译均出现 `DECOMPILE_WARNING: vanilla: No vanilla Minecraft jar was found; decompiled sources will miss net.minecraft.* classes.`；这是环境限制，不是 v4.5.0 回归。它可能影响需要继承/字节码完整性的深度分析，但不影响本轮映射挂载、版本推导与正则残留计数。
7. **文档措辞消歧（非阻断）**：CHANGELOG `[4.5.0]` 第 3 节“AppleSkin、Farmer's Delight 不受影响”对应 Forge 2.5.1 `loader-derived` 变体；本轮 AppleSkin Fabric 3.0.6 因 manifest `1.21` 上界得到 low `MC_VERSION_COARSE`（同时映射成功且残留 0）。建议下一轮文档澄清“按变体区分”，或给该变体显式 pin；本轮遵守“不改业务代码”约束，仅在本报告记录观察。
8. **Trinkets 粗下界需调用方显式 pin**：`>1.18` 在 `auto` 下会选 1.18 并产生大量残留（`class_` 236 / `method_` 136 / `field_` 62）；`MC_VERSION_COARSE` 与映射 warning 已准确提示，但若希望自动回退到较新兼容版本，需要产品策略变更；当前保持 v4.5.0 契约，不加隐式猜测。

### 下一步建议

- 保持合成回归测试作为默认门禁（离线、可重复），把本轮真实样本脚本继续留在 `%TEMP%` 作为可选验收工具，不把临时 JAR/源码入库。
- 补齐真正的第二个混淆样本与一个真实 `libs.versions.toml` 工程样本后，再更新本报告索引处的后续回归记录。
- 后续版本若更新 CHANGELOG，可补注 AppleSkin 3.0.6 Fabric 的粗下界提示与 Forge 2.5.1 的 `loader-derived` 差异；不改变任何模式、参数别名或错误码。
