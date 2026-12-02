# 维护清单（dsh-mc-decompiler）

> 合规前提：本插件只用于分析**自己拥有版权**、或**作者明确授权 / 许可证允许**的模组。
> 禁止破解、盗用、二次分发他人闭源模组；每次维护与每次调用都必须保留这道闸门。

维护 Agent 每一轮按下面 7 组逐项过一遍，并在 `docs/maintenance/<日期>.md` 留一份五段式记录
（①摘要 ②风险/BUG 清单（低/中/高）③修复补丁 ④测试结果 ⑤下次维护重点）。

## 1. 依赖巡检

- [ ] Vineflower 是否有新版本：`curl -s https://repo1.maven.org/maven2/org/vineflower/vineflower/maven-metadata.xml | grep -E 'latest|release'`
- [ ] CFR / Fernflower / Procyon 是否仍可从 `vendor/` 解析，`file size ≥ 200 KB`、能当 zip 打开、含主类
- [ ] Java 版本：`java -version`（要求 ≥ 17；实测 Java 25 可用）
- [ ] Node 版本：`node -v`（`engines: >=22`）
- [ ] TypeScript / `@types/node` 能否编译（`npm run typecheck`）
- [ ] peerDeps 版本区间是否仍匹配宿主：`@deepseek-ai/dsh-tools`、`@deepseek-ai/schemastery`、`cordis`
- [ ] 本机镜像可达性：`repo1.maven.org`、`maven.minecraftforge.net`、`maven.fabricmc.net`、`meta.fabricmc.net`
      （`maven.neoforged.net` 在部分网络不可达，属已知回退项）

## 2. 兼容性适配

- [ ] Mojang 最新版本号与其 `downloads.client_mappings` 是否存在（26.1+ 已停发）
- [ ] Forge `mcp_config` / Fabric `intermediary` / `yarn` 对新版本是否 200
- [ ] 四个 fixture 全部可跑：`demo-fabric` / `demo-forge` / `demo-quilt` / 无加载器
- [ ] 真实开源模组抽样（MIT / Unlicense 等）：`inspect` + `preflight` + 一次 `decompile`
- [ ] 带 mixin、带 `accesswidener`、未声明 accesswidener、多版本打包 jar 各跑一次
- [ ] 加固/商业混淆（Allatori/Zelix/Stringer 等）→ **【不支持】**，只报告不破解

## 3. 功能与稳定性

- [ ] 边界 jar：0 字节、截断、空 jar、仅嵌套 jar、超大 jar（`maxJarMb` 闸门）
- [ ] 错误码与 hint 是否仍能穿过宿主边界（`Error: … Hint: …`）
- [ ] 长任务超时、取消（`AbortSignal`）、内存上限（`maxHeapMb`）
- [ ] 临时目录与产物清理：`test/.build`、`.live-*`、`decompile` 的 `only` 预建目录
- [ ] 批量队列暂停/取消/重启后状态是否如实（不假装还在跑）

## 4. 配置与缓存

- [ ] `Config` schema 与 `PluginConfig` 字段一一对应，`normalizeConfig` 对非法值有钳制
- [ ] 映射缓存：30 天 / 512 MB，可自定义目录；`pruneCache` 有测试
- [ ] 任务缓存：14 天 / 4096 MB，目录默认 `~/.dsh/cache/dsh-mc-decompiler/tasks`
- [ ] 缓存 key 覆盖所有影响输出的选项（新增选项必须进 `taskCacheKey`）
- [ ] 缓存命中报告仍带 `mappings`/`output` 统计
- [ ] 日志分级：默认不打印逐类解析；报告只保留 `logLines` 行

## 5. DSH 适配

- [ ] `apply(ctx)`：`ctx.tools.register` + `systemPrompt.section`，全部包在 `ctx.effect` 内
- [ ] `iOwnTheRights` 为必填且严格 `=== true`
- [ ] 审计 JSONL 每次调用都写（含 allowed/denied）
- [ ] `tsc` 后 `plugin_manager set_plugin` false→true 重载，`cordis_inspect_query Tool.listTools` 能看到新参数
  - **不是自动的**：HMR 只覆盖 client bundle，服务端工具模块在会话开始时已实例化。build 完直接调工具仍跑旧代码；必须 toggle `include:dsh-mc-decompiler`（或重启桌面端）。只想验逻辑就 `node` 直接调 `lib/`
- [ ] 活体至少跑一个新模式（`preflight` / `resources` / `decompile` + `cfr`）
- [ ] `package.json` 的 `files` 含 `lib`、`vendor`、`cordis.patch.yml`、README、LICENSE、CHANGELOG

## 6. 文档与变更记录

- [ ] README：模式一览、参数表、配置项、错误码、限制
- [ ] `CHANGELOG.md`：本轮新增/变更/修复/测试计数
- [ ] `docs/maintenance/<日期>.md`：五段式维护记录（同一窗口里的多轮写进一份，命名 `<起>-to-<止>.md`，别逐日切文件——v1.2.0 → v1.6.0 就是这样并在收尾时合并过）
- [ ] `docs/reports/<日期>-feature-test-report.md`：功能测试报告（功能轮次才需要）
- [ ] `docs/FULL-SOURCE.md` 重新生成：`node scripts/gen-full-source.mjs`（`--check` 判过期；生成器已排除 `lib/`、`node_modules/`、`vendor/`、`docs/` 与二进制固件）

## 7. 性能

- [ ] 大 jar（>2000 类）全量反编译耗时与内存；建议 `threads: 4`、`maxHeapMb: 6144`
- [ ] 预检/结构预览只解析采样类，不读全部字节码
- [ ] diff 行级 LCS 上限（1M 格）与文件数上限（`diffMaxFiles`）
- [ ] preview 单文件大小与文件数上限（`previewMaxFiles`）
- [ ] 任务缓存命中应接近 0 耗时（只做目录复制）

## 8. v0.4.0 新增能力（每轮抽检 2–3 项）

- [ ] 加密 jar：`preflight` 应给 `encrypted` + `[high] ENCRYPTED_CLASSES`；`decompile` 应抛 `E_JAR_PROTECTED` 且 `Hint:` 可见
- [ ] `mode="dependencies"`：Fabric 至少含 `minecraft` 与 `fabricloader`；Forge 含 `forge`/`minecraft`
- [ ] `mode="uml"`：产出 `.puml`（含 `@startuml`/`@enduml`）与 `.md`
- [ ] `mode="metadata"`：`metadataView.markdownPath` 存在且是表格
- [ ] `mode="package"`：zip 含 `sources/`、`resources/`、`meta/` 与 `meta/metadata.md`
- [ ] `mode="history"`：返回最近记录且不需要 `jarPath`
- [ ] `slim: true`：删掉 `package-info.java`/空文件/重复文件，`bytesFreed > 0`
- [ ] `compareWith` 指向第二个 jar 时能自动反编译再 diff

## 9. v0.5.0 新增能力（每轮抽检 2–3 项）

- [ ] `mode="mixin"`：至少一个 config，hook 的 `kind`/`at`/`target` 有值，写出 `mixin-report.md`
- [ ] `mode="bytecode"`：输出含 `aload_0` 与常量池注释，`instructionCount > 0`（Java 17 类应出现 `invokedynamic`）
- [ ] `mode="strings"`：`uniqueStrings > 0`，`minLength` 生效，`.json`/`.txt` 已写
- [ ] `mode="risks"`：合成 risky jar 应命中 `command`/`network`/`reflection`/`native`，`highest` 为 `high`
- [ ] `mode="signature"`：无签名 fixture 为 `unsigned`；篡改 fixture 为 `modified` 且 `modifiedEntries.length > 0`
- [ ] `decompile` 后输出目录含 `build.gradle`/`settings.gradle`；`"gradle": false` 时不写
- [ ] 缓存命中也补写 Gradle（同一 jar 连跑两次都应有 `gradle.projectDir`）
- [ ] `mode="graph"`：Mermaid 首行 `graph LR`，`.mmd` 已写，`graphFormat` 生效
- [ ] `mode="changelog"`：jar 内无日志时与 `compareWith` 旧 jar 做结构 diff 并给出 `added/removedClasses`
- [ ] `exclude: ["com/example/**"]`：被命中的类不产出；`only` 全被拦时返回 0 文件 + warning
- [ ] `exclude` 变化会改变缓存 key（同名 jar 不同黑名单不应命中同一缓存）

## 10. v0.6.0 撰写模块（每轮抽检 2–3 项）

- [ ] `author_mc_mod_code` 出现在工具表，描述含「ORIGINALITY」与四个模式；`enableAuthoring:false` 时只剩逆向工具
- [ ] `scaffold`（forge 1.20.1 与 neoforge 1.21.1 各一次）：主类、`registry/ModRegistry.java`、toml、`build.gradle`、`gradle.properties` 都存在
- [ ] toml 文件名随加载器变化：forge → `META-INF/mods.toml`，neoforge → `META-INF/neoforge.mods.toml`
- [ ] `snippet` 十类组件都能生成；1.20.6/1.21.1/1.21.11 的产物用 `ResourceLocation.fromNamespaceAndPath`，1.20.1/1.20.4 用 `new ResourceLocation`
- [ ] 版本矩阵：forge 1.20.1→47.4.28、neoforge 1.21.1→21.1.217、neoforge 1.21.11→21.11.48（`resolveTarget()` 与 `gradle.properties`、toml 的 `loaderVersion` 三处一致）
- [ ] `snippet` 不指定 `className` 时文件名是 `<Pascal>Config.java` 这类组件名，不是主类名
- [ ] `referenceDir` 指向 tab 缩进源码时，生成文件用 tab；版权头被继承
- [ ] `check` 在干净 scaffold 上 0 error；手工插入 `new ResourceLocation`（1.21 目标）与 `net.minecraftforge.**` import 后应分别报 `STALE_RESOURCELOCATION`、`LOADER_IMPORT_MISMATCH`
- [ ] `docs` 重生成 `docs/REGISTRY.md` + `docs/DEVELOPMENT.md`
- [ ] 闸门：`iUnderstandOriginality:false` → `E_ORIGINALITY_NOT_CONFIRMED`；`mcVersion:"1.19.2"` → `E_TARGET_UNSUPPORTED`（hint 列出矩阵）
- [ ] 生成物不含 `__MOD_ID__` 残留；两个工具互不影响（写完代码后 `decompile_mc_mod_jar` 的 `inspect` 仍正常）

## 11. v0.7.0 工具集 `mc_mod_toolkit`（每轮抽检 2–3 项）

- [ ] 三个工具都在工具表里；`enableToolkit:false` 只让第三个消失，前两个仍注册
- [ ] 原创闸门：`iUnderstandOriginality:false` → `E_ORIGINALITY_NOT_CONFIRMED`；`mode:"api"` 缺 `iOwnTheRights` 也被拒
- [ ] `migrate`：Forge 项目里 `net.minecraftforge.eventbus.api` → `net.neoforged.bus.api`，`RegistryObject<Block>` → `DeferredHolder<Block, Block>`；默认 `apply` 为 false 不写盘
- [ ] `splitmerge`：拆包只复制指定包；合并时重复类/注册 id 冲突要报 `DUPLICATE_CLASS`/`REGISTRY_ID_CONFLICT`，不得静默覆盖
- [ ] `junittest`：生成 `<Class>Test.java` 与 `<Class>GameTests.java`，mixin 类进 skipped
- [ ] `logs`：`UnsupportedClassVersionError` → 诊断 `CLASS_VERSION`；`-- Mods --` 区块（单 tab 缩进）能解析出 mod 列表
- [ ] `assets`：写 `assets/<modId>/…`（**不能是 `assets/minecraft/…`**），blockstate/model/lang/配方齐全
- [ ] `textures`：删掉一张被引用的贴图 → `MISSING_TEXTURE`
- [ ] `format`：tab 缩进源码 → 4 空格；未用 import 被删；字符串里的空白不动
- [ ] `toml`：`loaderVersion="latest"` → `TOML_LOADER_VERSION_FORMAT`；干净 scaffold 的 toml 0 error
- [ ] `changelog`：两棵树差异按 Added/Changed/Removed 分节，行数增减非零
- [ ] `packcheck`：干净 scaffold 0 error；删掉 lang 后报 `MISSING_LANG`
- [ ] `gradledeps`：4 节点/2 边（neoforge 带 guava、slf4j 两个子节点），Mermaid 首行 `%% gradle dependency graph`

## 12. v0.8.0 新增能力（每轮抽检 2–3 项）

- [ ] `TOOLKIT_MODES.length === 15`，工具描述含 `rename` / `langcheck` / `arch`
- [ ] `rename` 未传 `dryRun` 时默认 `true`：磁盘不变，报告含 `dryRun is on`
- [ ] `rename` `class`：文件移动 + 引用改写；目标类型已存在 → `RENAME_CONFLICT` 且两侧都不动
- [ ] `rename` `registryId`：Java 字面量、`modid:item/id` 引用、lang 键、模型/blockstate 文件名一起改；`to` 已被注册则拒绝
- [ ] `rename` 非法名（`123Bad`、`from === to`）→ `E_BAD_ARGUMENT`
- [ ] `langcheck`：代码有、lang 无 → `MISSING_LANG_KEY` 且带 `file:line`；locale 少键 → `MISSING_LOCALE_KEY`
- [ ] `langcheck`：`%s` 个数不同 → `LANG_PLACEHOLDER_MISMATCH`；`block.*` / `item.*` 不误报未使用
- [ ] `arch`：两包互引 → 恰好 1 条 `PACKAGE_CYCLE`；Mermaid 首行 `graph LR` 且不含 `net.minecraft`
- [ ] `arch`：`godClassLines` 调小 → `GOD_CLASS`；空目录 → `NO_SOURCES`

## 收尾检查（每轮必做）

```bash
cd dsh-mc-decompiler
mv ../.tools/mc-decompiler-node_modules ./node_modules   # 仅构建时需要（工程内已就位时跳过）
npm test                                                 # 1809 checks 目前应全绿
./node_modules/.bin/tsc -p tsconfig.json
mv ./node_modules ../.tools/mc-decompiler-node_modules   # 交付包内不留依赖
```

- [ ] 工作区无 `.goety*`、`.live-*`、`.adv-check.mjs`、`.maint` 等临时产物
- [ ] 插件版本与 CHANGELOG 顶部一致

## 13. v0.9.0 新增能力（每轮抽检 2–3 项）

- [ ] `mc_mod_audit` 四种 verdict 与难度分：对同一 jar 连跑两次结果一致（启发式必须确定性）。
- [ ] `audit mode="rules" exportRules=true` 导出的 JSON 能被 `mc_mod_bridge mode="guard" rulesPath=` 原样加载（同一份规则两种用法）。
- [ ] `audit mode="bytecode-diff"` 同 jar 自比：added/removed/changed 全 0，且不出 `CLASS_*` finding。
- [ ] `forward mode="translate"` 默认 `dryRun:true` 不写任何文件；`dryRun:false` 后既有译名不被覆盖。
- [ ] `forward mode="datapack"` 在 1.20.1 与 1.21.1 下的目录名（复数 / 单数）与进度 `icon` 字段（`item` / `id`）各自正确。
- [ ] `forward mode="multiloader"` 生成的三工程里 `common` 源码被两个 loader 子项目共用（`sourceSets` 行存在）。
- [ ] `bridge mode="cleanup"` 输入树 mtime 不变，输出在 `<sourceDir>-template`。
- [ ] `bridge mode="search"` 在「只在库」与「只在工程」两种情形下给不同 finding 码。
- [ ] 六个开关（`enableAuthoring`/`enableToolkit`/`enableAudit`/`enableForward`/`enableBridge`/`enableWorkspace`）逐个关掉：工具数 7→6，其余工具与既有检查不受影响。
- [ ] 两个**分组**开关（v0.12.0 起）：`enableDeepAnalysis:false` 只让 6 个深度模式抛 `E_DEEP_ANALYSIS_DISABLED`（其余 19 个 audit 模式照常）；`enableEngineering:false` 只让 8 个工程化模式抛 `E_ENGINEERING_DISABLED`（其余 15 个 forward 模式照常）。
- [ ] `load.mjs` 的七工具/七 section/十四 effect 断言与 `src/index.ts` 的 order 115–121 一致。

## 14. v0.10.0 新增能力（每轮抽检 2–3 项）

- [ ] `audit mode="cfg"` 对同一类的同一方法连跑两次，块数、边数、圈复杂度完全一致（字节码是确定的，不应有抖动）。
- [ ] `audit mode="cfg"` 的 mermaid 里每个方法各占一个 `subgraph`，边符号只有 `-->` / `==>` / `-->|true|` / `-.->|catch|` 四种。
- [ ] `audit mode="constants"` 对一个拼接出来的字符串（`"a" + x`）返回 `CONSTANT_NOT_FOUND`，且 suggestion 明说它没被单独 push。
- [ ] `audit mode="callchain"` 的 `paths` 与 `boundary` 互不矛盾：`toClass` 在本 jar 内时路径非空。
- [ ] `audit mode="mixin-conflict"` 单 jar 跑出 `ok: true` 且 @Overwrite 冲突是 warning；传两个同名类 jar 才出 `MIXIN_CLASS_COLLISION` error。
- [ ] `audit mode="locate"` 对空样本不崩，且 `candidates` 为空时有解释性 finding。
- [ ] `forward mode="registry-graph"` 对 `Registration<Item> X = ITEMS.register("x", () -> new BlockItem(Y.get()))` 能连出 `x → y` 引用边。
- [ ] `forward mode="config-drift"` 的 `declared` 键名是 `general.maxItems` 这样的全路径，不是 `general.`。
- [ ] `bridge mode="version-diff"` 同树自比（`sourceDir === libraryDir`）报 `DIFF_IDENTICAL`，不出任何 `DIFF_BREAKING`。
- [ ] `bridge mode="version-diff"` 里 public 方法签名变化必须报 `METHOD_SIGNATURE_CHANGED`（曾因跨行正则被读成 package 可见而漏报）。
- [ ] 三个模式都响应 AbortSignal：传一个已 abort 的 signal，`runForward` / `runBridge` 的模式函数应尽早返回。

## 15. v0.11.0 新增能力（每轮抽检 2–3 项）

- [ ] `audit mode="interpret"` 在 `demo-deep.jar` 上恢复出 `demo → efnp`；`INTERPRET_DECRYPTED` 的 `plaintext` 与输入不同。
- [ ] `audit mode="interpret"` 对含 `javax/crypto` 引用的 jar 报 `INTERPRET_STRONG_PROTECTION`，且**不**尝试脱壳（报告里没有「已解密」字样）。
- [ ] `audit mode="dataflow" value=<字面量>`：有传播时出 `DATAFLOW_PATH` + 非空 `mermaid`；遇不可建模指令必须在 `gaps` 计数里体现（出 `DATAFLOW_GAPS`）。
- [ ] `audit mode="obfuscation-pipeline"`：`difficulty` 等于各层 weight 之和（截到 100），`band` 与分档边界（20 / 45 / 70）一致。
- [ ] `audit mode="mixin-trace"`：mermaid 含四个 `subgraph`（vanilla / injection / logic / external），出 jar 的边单独可数。
- [ ] `audit mode="arch-map"`：`packages`/`groups` 层级 ≥ 2，`entryPoints` 非空时出 `ARCHMAP_ENTRY`，空 jar 出 `ARCHMAP_NO_CLASSES`。
- [ ] `audit mode="semantic-rules" exportRules=true` 导出的 JSON 能被 `rulesPath=` 原样加载，`data.rules` 数量一致。
- [ ] `forward mode="platform-wrapper" loaders=["forge","neoforge","fabric"]`：每个 loader 各一份实现类 + `META-INF/services`；**默认 dryRun 下不报 `PLATFORM_FILE_EXISTS`**（曾把 dry-run 的 skipped 误判成已存在）。
- [ ] `forward mode="semantic-migrate"`：命中项 finding 最高 warning，`ok` 仍为 `true`；`exportPath` 写出按 change 分节的计划。
- [ ] `forward mode="branch-tests"`：测试文件落在 `src/test/java/<pkg>/`，不是 `src/test/java/src/main/java/`；断言是 `assertDoesNotThrow` + TODO。
- [ ] `forward mode="perf-scan"`：`score`/`grade` 与 `penalty = error*12 + warning*5 + info*1` 一致；error 级 finding 使 `ok:false` 属设计。
- [ ] `forward mode="pack-optimize"`：`demo:block/ore` 这类带命名空间的模型引用必须能被认出（曾只捕到 `demo`），并报 `PACK_MODEL_MISSING`；`apply:false` 不动任何 PNG。
- [ ] `bridge mode="extract-logic"` 无 `iOwnTheRights:true` → `E_OWNERSHIP_REQUIRED`；产物 `logic/*.java` 头部有强版权 BANNER 且包名改为 `logic`。
- [ ] `bridge mode="semantic-diff"`：`counts.identical + counts.rewrite` 不等于负数（曾出现 `-1`），且同树自比全 identical。
- [ ] `workspace`：`MC_WORKSPACE_HOME` 指到临时目录后 list/create/switch/show/delete/add-report/add-draft/remember/forget 全部 ok，且**不写真实 `~/.dsh`**。
- [ ] `workspace mode="context"`：`arguments` 与 `readyCalls` 里的 root/target 一致可复制；工程 loader 变更后出 `CONTEXT_STALE`。
- [ ] `workspace mode="explain"`：mixin 报错 → `EXPLAIN_MIXIN_APPLY`；完全陌生样本 → `EXPLAIN_UNKNOWN` + 三条通用 TRIAGE 步骤（不编造原因）。
- [ ] `load.mjs` 的七工具/七 section/十四 effect 断言与 `src/index.ts` 的 order 115–121 一致；`enableWorkspace:false` → 6 工具。

## 16. v0.12.0 新增能力（每轮抽检 2–3 项）

深度静态分析（`mc_mod_audit`，6 模式，须 `enableDeepAnalysis` + `iOwnTheRights`）：

- [ ] `audit mode="taint-flow"` 在含「`System.getenv` → `Runtime.exec`」的样本上出 `TAINT_REACHES_PROCESS`，且 `data.mermaid` 非空；`String.equals("allowlist")` 之类只增加 `validated` 计数，**不**把泄点消掉。
- [ ] `audit mode="taint-flow"` 带 `checkpoint` 连跑两次：第二次 `resumed > 0` 且结果与首跑一致；换 `jarPath` 后不继承（`isReusable` 要求 mode+target 同时匹配）。
- [ ] `audit mode="flatten-recover"`：local dispatcher 样本给 `FLATTEN_DETECTED` 且 `order` 是从 entryState 链式推出的顺序；case >64 或 state 来自方法调用 → `FLATTEN_UNSUPPORTED`（**报告里不得出现「已去除平坦化」这类话**）。
- [ ] `audit mode="reachability"`：无条件 `return` 之后的指令块算死代码；`if (false)` 前的常量分支算 `OPAQUE_PREDICATE`；try 块内的 handler 在受保护区可达时**不**被误判死代码。
- [ ] `audit mode="impl-graph"`：具体类缺 jar 内接口的抽象方法 → `IMPL_MISSING_METHOD`(error，`ok:false`)；外部超类型只作 `lib` 子图标签，不读其字节码。
- [ ] `audit mode="bytecode-rules"`：`rulesPath` 指向不存在的文件 → 回退基线并出 `RULES_REJECTED`（不是崩）；`exportRules=true` 导出的 JSON 能原样被 `rulesPath=` 加载，`data.rules` 数量一致。
- [ ] `audit mode="encrypted-constants"`：数组拆分 + 异或的样本还原出可读文本；键由 `System.currentTimeMillis()` 之类算出时给 `ENC_UNRESOLVED`（**不猜、不解密 AES/RC4**）。
- [ ] 六个深度模式对 `test/fixtures/demo-deep.jar` 都返回 `ok:true` 且各有 findings/tables（空报告说明漏跑）。

大型工程化（`mc_mod_forward`，8 模式，须 `enableEngineering`）：

- [ ] `forward mode="build-matrix"`：`settings.gradle.kts` 含 `:common` 与每个 `:platforms:<mc>-<loader>`；Forge 脚本用 `net.minecraftforge.gradle`、NeoForge 用 `net.neoforged.gradle.userdev`；重复运行只出 `skipped`/`unchanged` + `MATRIX_SKIPPED_EXISTING`。
- [ ] `forward mode="ci-pipeline" ci="github"` 含 matrix / setup-java / upload-artifact；`ci="gitlab"` 含 `parallel: matrix`；工程没有 `gradlew` 时出 `CI_NO_GRADLE_WRAPPER`（只是提醒，不阻止）。
- [ ] `forward mode="semver"`：gradle.properties / package.json / CHANGELOG 三处版本不一致 → `SEMVER_VERSION_CONFLICT`(warning)；带 `compareWith` 且有成员删除 → `bump==="major"` + `SEMVER_MAJOR_EVIDENCE`。
- [ ] `forward mode="split-modules"`：`settings.gradle.kts` 含 `:modules:`；双向 import 出 `SPLIT_CYCLE`(warning)；**不移动任何源文件**。
- [ ] `forward mode="api-compat"`：缺 `compareWith` → `E_BAD_ARGUMENT`；删成员 → `API_MEMBER_REMOVED`(error, `ok:false`) 且写出 `build/reports/api-compat.md`。多行签名/泛型是已知盲区（README §10）。
- [ ] `forward mode="mkdocs"`：每公开类型一页 + `mkdocs.yml` 含 `material`；无 Javadoc 的出 `MKDOC_MISSING_JAVADOC`(info)，不阻止生成。
- [ ] `forward mode="refactor-patch"`：`reportPath` 非报告 JSON → `REPORT_NOT_A_REPORT`；正常路径下 patch 含 `--- a/`、`@@`、`TODO(refactor)`，且**只有新增的注释行**（没有 `-` 删除行）。
- [ ] `forward mode="cross-platform-precheck"`：`new ResourceLocation(…)` 对 1.21+ 目标出 `COMPAT_RESOURCELOCATION_CTOR`(error)；`platforms/` 目录下的 loader import **不**计入共性风险。

体验（`mc_mod_workspace` + 所有扩展工具）：

- [ ] 三层导出：`reportTier:"summary"` 只保留 10 条 findings 但 summary 里的计数仍是全量（不是 10）；`detailed`/`raw` 是 identity；`asReportTier("RAW")==="raw"`。
- [ ] `reportTier:"raw"` + `outputDir` 落三份文件（`.summary.md` / `.detailed.md` / `.raw.json`），raw 可 `JSON.parse` 且 `mode` 字段正确。
- [ ] `workspace mode="checkpoint"`：空仓库 → `CHECKPOINT_EMPTY`；有记录 → `CHECKPOINT_LISTED`；`show`/`clear` 缺 `key` 抛 `E_BAD_ARGUMENT`；`clear` 后文件确实消失（`CHECKPOINT_CLEARED`）。
- [ ] `workspace mode="reports" action="export"`：缺 `path` 抛错；`dryRun:true` 不写文件；非报告 JSON → `ok:false` + `REPORT_NOT_A_REPORT`。
- [ ] 模式数一旦变化，同步更新：README 头部表 / §4 计数 / CHANGELOG / `cordis.patch.yml` / `test/features-v9..v12.mjs` 的硬编码计数 / 本文件 / `docs/maintenance/2026-11-26-v110.md` 的计数段。

## 17. v1.0.0 维护轮新增抽检项（每轮抽检 2–3 项）

修复项都要能被一句话验回来，抽检时直接照着跑：

- [ ] `decompile_mc_mod_jar` + `outputFormat:"jar"` + `decompiler:"vineflower"` 产出的是**一个文件**（不是目录），且 `outputDir` 的父目录被自动建好。
- [ ] 同一调用换成 `decompiler:"cfr"` 在**启动前**报 `E_BAD_ARGUMENT`，hint 提到 vineflower / fernflower。
- [ ] jar 目标路径上放一个空目录 → 被清掉后成功；放一个非空目录 → `E_OUTPUT_EXISTS` 且目录内容仍在。
- [ ] 故意给一个损坏 jar：报 `E_JAR_INVALID`，且 `<outputDir>.work-*` 这类暂存目录**不存在**。
- [ ] `mc_mod_audit` `bytecode-rules` + `exportRules:true` 导出的文件，用 `rulesPath` 指回去能直接跑（`data.source` 是那个文件、无 `RULES_PROBLEM`）。
- [ ] 任意 audit 模式加 `maxClasses:1` 跑一个多类 jar，报告里出现 `SCAN_TRUNCATED` 且 message 里有 `skipped N`。
- [ ] `mc_mod_forward` `jei` / `emi` 在 `forge 1.20.1` 落 `new ResourceLocation(`，在 `neoforge 1.21.1` 落 `ResourceLocation.fromNamespaceAndPath(`。
- [ ] `author_mc_mod_code` 的 recipe 片段：`1.20.6` 在 `data/<mod>/recipes/`，`1.21.1` 在 `data/<mod>/recipe/`；tag 片段同理（`tags/blocks` vs `tags/block`）。
- [ ] `build-matrix` 生成 `platforms/1.21.11-neoforge/build.gradle.kts`（slug 是 `<mc>-<loader>`），内含 `21.11.30`，且无 `MATRIX_UNPINNED_LOADER`。
- [ ] `config.mappingsCacheDir` 里放一个 HTML 文件冒充映射表 → 报 `E_MAPPINGS_INVALID`（不是 `E_INTERNAL`）。

## 18. v1.0.1 维护轮新增抽检项（每轮抽检 2–3 项）

本轮修复都来自「真实模组」暴露的假象，抽检时优先拿真实 jar 验，别只用固件：

- [ ] **深模式在真实 jar 上不崩**：任意一个真实模组（例如 JEI / Create）跑 `interpret` / `semantic-rules` / `taint-flow` / `flatten-recover` / `reachability` / `bytecode-rules` / `encrypted-constants` / `dataflow`，全部返回报告而不是 `Cannot read properties of undefined (reading 'replace')`。
- [ ] **列表里不出现 `// undefined`**：`decompile` 的 `mode:"bytecode"` 输出里，常量注释是 `// constant #27` / `// "text"` 这类真实值；出现 `// undefined` 说明常量池又变稀疏了。
- [ ] **`strings` 不误报可读文本**：拿一个正常开源模组跑 `strings`，verdict 是 `plaintext`；`samples` 里的 `kind:"hash"` 条目单独出现（`STRINGS_DIGEST_LITERALS`），不把 SHA/MD5 摘要算成加密。
- [ ] **`strings` 仍能报出真 blob**：`test/fixtures/demo-encoded.jar` 的 verdict 是 string-encryption 且 `kind:"base64"`（宁可少报，但不能把真加密也漏掉）。
- [ ] **长度守卫不是不透明谓词**：`test/fixtures/demo-deep.jar` 的 `reachability` 给 `REACHABILITY_CLEAN`（`LiteralShapes.unquote` 的 `value.length() >= 2` 不触发 `OPAQUE_PREDICATE`）。
- [ ] **取消抛错而不是给干净报告**：传一个已 `abort()` 的 signal 跑任意深模式 → `E_CANCELLED`（`dataflow` 缺 `value` 时先报 `E_BAD_ARGUMENT`，属设计）。
- [ ] **缓存键含挂载 classpath**：同一 jar 加不加 `extraLibs`（或自动挂载 vanilla jar 开/关）应得到不同 `cache.key`。
- [ ] **JiJ 打包 jar 有解释**：只含 `inner.jar` 的 jar 在 inspect 的 `nextSteps` 里出现 `No top-level classes: N nested jar(s) hold them`。
- [ ] **`docs/FULL-SOURCE.md` 与源码同步**：`node scripts/gen-full-source.mjs --check` 退出码 0，且文件头版本号等于 `package.json` 的 `version`。

## 19. v1.1.0 功能升级轮新增抽检项（每轮抽检 2–3 项）

v1.1.0 新增的是「只看真实打包方式才暴露」的能力，抽检优先用真 jar（自带 JiJ 的 Fabric API 一类最典型），固件只当兜底：

- [ ] **JiJ 默认关闭**：对含 `META-INF/jars/*.jar` 的 jar 跑 `inspect` 且不传 `includeNestedJars`，`result` 里没有 `nestedJarResults`，`nextSteps` 仍出现 `No top-level classes: N nested jar(s) hold them`（与 v1.0.x 完全一致）。
- [ ] **JiJ 开启后两侧都通**：同一 jar 传 `includeNestedJars: true`，`decompile_mc_mod_jar` 的 `nestedJarResults` 每条都有 `classCount > 0`；`mc_mod_audit` 的 findings 带 `sourceJar`（渲染成 `(from META-INF/jars/…)`），并出现 `Nested jars` 表格。
- [ ] **payload 不落脏**：上述两次调用后，父输出目录旁没有残留 `.nested-*` 目录（`ls -a` 看不到）。
- [ ] **filter 会解释自己**：`nestedJarFilter: "api-*.jar"` 只留下匹配项；一个都不匹配时报告里出现 `nested: nestedJarFilter matched none of the N …`，且仍在父 jar 上出了结果。
- [ ] **refmap 归一真的生效**：给 `test/fixtures/demo-mixins.jar` 加一份含 `method_5773()V ↔ tick()V` 的 `*.refmap.json` 重打包，`mixin-conflict` 的 key 变成 `ServerPlayer#method_5773` 并报 `MIXIN_REMAP_APPLIED`；去掉 refmap 后 key 回到 `ServerPlayer#tick`。
- [ ] **`mixin-trace` 不再误标 jar 内目标**：对 `demo-mixins.jar`，摘要行里的 `(not in this jar)` 只出现在真外部目标上；目标在本 jar 内时 `deepest ≥ 1`。
- [ ] **`recipe-audit` 方向随 target 变**：同一工程 `target: "neoforge 1.21.1"` 报 `RECIPE_DEPRECATED_RESULT_ITEM`（以及可能的 `RECIPE_LEGACY_FOLDER`），`target: "forge 1.20.1"` 报 `RECIPE_RESULT_ID_UNSUPPORTED` 且**不**报前两类。
- [ ] **`recipe-audit` 不中断**：把某个配方 JSON 写成 `{`，报告里出现 `RECIPE_UNPARSEABLE`，其他配方仍被正常评估。
- [ ] **日志轮转保留 5 代且不吃记录**：把 `auditLogMaxMb` 调到 1，反复调用反编译直到超限；`audit.jsonl.1` 出现、当次条目仍在当前文件里、`.6` 之后的代数不存在。
- [ ] **`batchAction: "recover"` 的语义**：造一个状态文件含 failed/cancelled/pending 三种 job，调 `batch-control` + `recover` → `recovery.requeued` 等于前两者数量、`jobs` 里没有 failed、状态文件里 `paused` 已清；对正在跑的批次调用 → `E_BAD_ARGUMENT`。
- [ ] **vendor 清单可核对**：`npm run vendor-check` 退出码 0 并打印 `vendor/ matches the manifest.`；把任一 jar 的字节改一位 → 该条 `mismatch` 且退出码 1（**改完记得还原**）。
- [ ] **`docs/FULL-SOURCE.md` 与源码同步**：`node scripts/gen-full-source.mjs --check` 退出码 0，文件头版本号等于 `package.json` 的 `version`；同一条命令还会核对 `docs/reports/README.md` 的表格与 `docs/reports/` 目录是否一一对应（缺行 / 死链都会让它失败）。
## 20. v1.2.0 收尾轮新增抽检项（每轮抽检 1–2 项）

- [ ] **跨 jar refmap 合并**：给一个 jar 加 `method_5773()V ↔ tick()V` 的 refmap、另一个同名类 jar 不加，`mixin-conflict` 传两个 jar → key 出现 `method_5773`、finding 有 `MIXIN_REMAP_MERGED`，且冲突是 error（不是同 jar 那种 warning）。
- [ ] **vanilla 快照三种口径**：不给 `vanillaIdsPath` → `RECIPE_VANILLA_UNCHECKED`；给一份只含 item 的名单 → 物品外的 `minecraft:` 引用仍算未查，不误报；给全量名单 → 缺失 id 逐条报 `RECIPE_UNKNOWN_VANILLA_*`，同一条只报一次。
- [ ] **recover 真的跑起来**：造一个含 pending 的状态文件，`batch-control` + `recover` → `recovery.started === true`，无需第二次调用状态文件里的 job 变 done；无 pending 时 `started === false` 且 `reason` 说明原因。
- [ ] **父 jar 命中缓存仍解 payload**：同一 JiJ 包连跑两次（同 `taskCacheDir`）→ 第二次 `cache.hit === true` 且 `nestedJarResults` 仍每条 `ok`，payload 子目录照样写出，缓存目录不新增条目。
- [ ] **版权提示可换**：配置 `copyrightNotice: "自定义声明"` 后跑任一模式 → 报告 `copyrightNotice` 是自定义文本；留空 → 回到内建文本；`iOwnTheRights` 闸门行为不变。
- [ ] **mixin-trace 跨 jar**：拿一对「addon 装 mixin、核心模组装目标类 + refmap」的 jar，`mixin-trace` 传 `compareJarPath` → `data.refmapMerged.tables === 2`、`data.partner.calls > 0`、finding 有 `MIXIN_TRACE_REMAP_MERGED`、chains 的 `logic` 里出现 partner 方法；不传时目标标 `(not in this jar)`、`data.partner` 为空。
- [ ] **partner 自己的钩子被追踪**：造一对「host jar 只有目标类、addon jar 只有 mixin 配置与钩子」的 jar，`mixin-trace` 只传 host → 0 条链且 `TRACE_NO_MIXIN_CONFIG`；再用 `compareJarPath` 传 addon → `data.partner.hooks === 1`、`traces === 1`、finding 有 `MIXIN_TRACE_PARTNER_HOOKS`、chain 的 `from === 'partner'`、mermaid 注入节点带 `(partner jar)`。
- [ ] **药水效果 id 真能被核对**：在工程里放 `data/<ns>/potion/demo.json`，`custom_effects` 里一条写对（`minecraft:poison`）、一条写错（`minecraft:strength` 当快照只带 poison），`vanillaIdsPath` 给全量名单 → 只报错的那条 `RECIPE_UNKNOWN_VANILLA_EFFECT`、`data.vanilla.effectReferences === 2`、`unknownEffects === 1`；不给 `vanillaIdsPath` → 无该 finding，但 `RECIPE_VANILLA_UNCHECKED` 文案里出现 `potion effect id(s)`。
- [ ] **跨行签名与 Kotlin 工程真被读到**：Java 工程里写一个 `public int compute(\n  String a,\n  int b) {` 的多行方法 + 一个 `enum` 带构造参数的常量 → `api-compat` 的 Breaking/API 表把它当**一个**成员（不是丢掉）；Kotlin 工程里放 `class` + `object` + `fun` + 私有 `fun` → `extractApi` 只出公开成员、`registry-graph` 认出 `val X by DeferredRegister.create(...)`、`config-drift` 认出 `.kt` 里的 `define` / `defineInRange`。
- [ ] **license-audit 三个口径**：① 主 jar 声明 MIT + 一个 payload 声明 GPL-3.0 → 一条 error `LICENSE_CONFLICT`；② 一个 payload 声明 All Rights Reserved → 一条 error `LICENSE_ARR_EMBEDDED`，矩阵里该行 verdict 为 `no`；③ 主 jar 只有 `LICENSE` 正文、元数据没写 → `data.mainLicense` 从正文读出（如 `Apache-2.0`），不是 `none`。
- [ ] **pipeline 串联与闸门**：`preset: "audit-full"` + 一个 jar → `data.stages` 4 条都 ran、`attached.file` 在该工作区 `reports/` 下真实存在；同一个调用去掉 `iOwnTheRights` → 抛 `E_OWNERSHIP_NOT_CONFIRMED`（不是静默跳过）。
- [ ] **refactor autofix 生成真 diff**：同一份审计报告分别用默认与 `patchMode: "autofix"` 跑 → 后者 patch 里同时出现 `-new ResourceLocation("demo", "ruby")` 与 `+ResourceLocation.fromNamespaceAndPath("demo", "ruby")`、`data.autofixed >= 1`、finding 有 `PATCH_AUTOFIXED`；默认模式的 patch 里不出现 `fromNamespaceAndPath`（仍只有 `+// TODO(refactor):`）。
- [ ] **踩过的坑仍被看守**：`node test/regressions-v110.mjs` 14 项全绿。任一项变红先读该段注释——每段对应 `procedures/` 里一张卡（文件名 glob、`parseJsonLoose` 抛错、`writeGenerated` 的 `skipped` 双义、行尾混杂、产物新鲜度、计数同步、坏配方不中断、配置夹取、补丁定位）；`[6]`/`[10]` 两段是自维护的：数字从 `types.ts` 的数组长度与 README 里声明的总数现算，不再写死。
