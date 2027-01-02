# dsh-mc-decompiler

DSH / Cordis 工具插件：反编译 **Minecraft Java 版模组 jar**，反编译器用 [Vineflower](https://vineflower.org) 1.12.0，支持 Fabric / Quilt / Forge / NeoForge 元数据与 Mixin 提取。

v1.1.0 起共注册 **7 个工具、105 个模式**（各自独立开关，可只开需要的）。v1.0.0 / v1.0.1 是维护轮（**不新增模式**，只做缺陷修复、版本适配与文档校准）；v1.1.0 是功能升级轮，新增 1 个模式（`recipe-audit`）并为反编译与审计加了 Jar-in-Jar 联合分析、为 Mixin 两个模式加了 refmap 归一（详见 CHANGELOG 的 `[1.1.0]` 段）。

| # | 工具 | 模式数 | 干什么 | 章节 |
| --- | --- | --- | --- | --- |
| 1 | `decompile_mc_mod_jar` | 24 | 反编译、预检、结构/字节码/字符串/风险/Mixin/签名审计、资源与打包、批量 | §6 / §7 |
| 2 | `author_mc_mod_code` | 4 | 生成 Forge / NeoForge 工程骨架与组件片段，静态检查与文档 | §11 |
| 3 | `mc_mod_toolkit` | 15 | 迁移、拆分合并、JUnit、日志诊断、资产/材质、改名、文案审计、包架构、发布预检 | §12 |
| 4 | `mc_mod_audit` | 26 | 混淆识别与分层、字符串加密、native、反射链、规则库、字节码 diff、分级报告、ClassLoader、CFG、样本定位、常量追踪、调用链、Mixin 冲突、数据流图、Mixin 全链路、字节码解释器、包类架构图、语义规则、**许可证审计**，以及**深度静态分析六项**（污点传播、控制流平坦化还原、可达性/死代码、实现关系图谱、字节码序列 DSL、加密常量识别） | §13 / §14 / §15 / §16 |
| 5 | `mc_mod_forward` | 24 | 批量翻译、JEI/EMI、数据包、配置与界面、依赖预检、更新检测、多加载器、发布检查、注册表依赖图、配置漂移、平台 Wrapper、语义迁移、分支 JUnit、性能扫描、资源打包优化，以及**大型工程化八项**（构建矩阵、CI 流水线、SemVer、子模块拆分、API 兼容、MkDocs、重构补丁、跨平台预检） | §13 / §14 / §15 / §16 |
| 6 | `mc_mod_bridge` | 6 | 反编译产物清洗成模板、跨库检索、审计规则同步为源码 lint、多版本签名对比、授权源码提炼、语义级比对 | §13 / §14 / §15 |
| 7 | `mc_mod_workspace` | 6 | 命名工作区（项目/库/报告/草稿）、解析调用上下文、失败根因推理链、**分析断点续跑**、**报告三层导出**、**意图路由（`action="route"`）**、**声明式 DAG 流水线（6 条内置预设 + 自定义 `workflow`，含 `needs` / `when` / `onFailure` / `inputs` 与执行轨迹）** | §15 / §17 |

> # ⚠️ 版权与合规（请先读）
>
> 本插件**只允许**用于反编译以下 jar：
> 1. 你自己编写、拥有完整版权的模组；
> 2. 你获得了作者明确授权（含书面/邮件/工单许可）的模组；
> 3. 其开源许可证**明确允许**反编译与阅读源码（如 MIT / Apache-2.0 / LGPL 等；注意 GPL 系列要求衍生作品同样开源）。
>
> **禁止**用于：逆向、破解、盗用他人的闭源 / 声明 All Rights Reserved 的模组；绕过授权验证；把反编译产物重新分发、商用或声称原创。未经许可的反编译可能违反《中华人民共和国著作权法》《计算机软件保护条例》、DMCA 及模组作者 EULA，并可能构成侵权。
>
> 工具本身带有**强制版权闸门**：`iOwnTheRights` 必须显式为 `true`，否则直接拒绝执行（`E_OWNERSHIP_NOT_CONFIRMED`）。Agent 在调用前还必须向用户口头提示风险。反编译产物仅供**个人学习与研究**。

---

## 1. 功能

> **从 v2 升级到 v3？** 参数名、报告形状与四处读取行为变了，大多数旧调用仍能跑（旧名会解析并在报告的 `notes` 里提示新写法）。一页看完：[docs/migration-v3.md](docs/migration-v3.md)。

> **从 v4 升级到 v5？** 7 个工具与 105 个模式不变，`meta.redirectedFrom` 与报告信封结构不变；v3.x 弃用参数别名已按契约移除：`target`/`compareTarget`/`compareJarPath`/`libraryDir`/`dryRun` 等改用规范名 `target` / `compareTarget` / `write`。`mc_mod_forward` 与 `mc_mod_toolkit` 的路径参数 `root` 保留（forward 的 `target` 是 loader + MC 版本枚举）；bridge 的 `sourceDir` 与 toolkit 的 `left` 也保留。旧别名会得到 `E_BAD_ARGUMENT` 迁移提示。一页看完：[docs/migration-v5.md](docs/migration-v5.md)；v3→v4 历史见 [docs/migration-v4.md](docs/migration-v4.md)。

| 能力 | 说明 |
| --- | --- |
| 反编译 | 调用 Vineflower 把 jar 内 class 反编译成可读 `.java`，可输出目录或 jar |
| 加载器识别 | 依据 `fabric.mod.json`、`quilt.mod.json`、`META-INF/mods.toml`、`META-INF/neoforge.mods.toml`、`mcmod.info`、`MANIFEST.MF` 加权打分，给出 `loader` + `confidence` + **证据列表** |
| 元数据解析 | id / name / version / authors / license / description / entrypoints / dependencies / accessWidener / loaderVersion / environment |
| Mixin 提取 | 收集 `fabric.mod.json` 的 `mixins[]`、`mods.toml` 的 `[[mixins]] config=`、MANIFEST 的 `MixinConfigs`、jar 内 `*mixins*.json` 兜底；解析 package / client / server / common / compatibilityLevel / refmap；从 refmap（含 `data.named` 等命名空间）还原 **mixin 类 → 目标类** 边 |
| Mixin 增强 | 除 refmap 外，还直接从 `.class` 的 `@Mixin(value/targets)` 读目标类；refmap 缺失时不再误报 |
| 结构预览 | `mode="structure"`：零依赖读 class 常量池/成员/签名，输出类的修饰符、父类/接口、字段、方法、`@Mixin` 目标；不需要 Java 与 Vineflower |
| 反混淆 | `mcVersion` + `mappingsSource`（`auto`/`mojang`/`srg`/`intermediary`/`yarn`/`file`）自动下载映射表，按 obf → 可读名重命名产物文件、改写 `package`/类名，并按「owner + 描述符」精确改写成员名（Forge 的 `m_/f_` SRG 名 → `texOffs` 这类可读名），连 mixin 注解里的成员字符串一起处理；支持本地 ProGuard/TSRG/TINY 离线 |
| 源码搜索 | `mode="search"`：在已反编译目录里按字面量/正则 grep，返回 `file:line` 命中，可用 `pathFilter` 限定 |
| Quilt | 读 `quilt.mod.json`（`quilt_loader.metadata` / `depends[].versions`），与 Fabric/Forge/NeoForge 同等对待 |
| 环境自检 | 启动前探测 Java 与 vineflower.jar，缺什么直接报错并列出**所有尝试过的路径**与安装命令 |
| `inspect` 模式 | 只做分析、不写任何文件、不需要 Java 与 vineflower，适合"先看看这是什么模组" |
| 结构化报告 | 工具返回可序列化 JSON（schema 已声明）+ 渲染成 Markdown 档案，末尾固定附版权声明 |
| 预检扫描 | `mode="preflight"`：一次给出 zip 健康度、加载器、MC 版本候选、字节码目标版本、混淆/加固评估（clean / lightly / heavily / protected）、完整性风险与建议；坏 jar、空 jar、嵌套 JiJ、签名 jar 都能识别 |
| 多后端反编译 | `decompiler` 可选 `vineflower`（默认）/`fernflower`/`cfr`/`procyon`；`auto` 按可用性挑；每个后端的限制（如 Fernflower 忽略 `only`）写进报告 |
| 原版依赖挂载 | 扫描 `.minecraft/versions`、`%APPDATA%\.minecraft`、`~/.minecraft`、`MC_JAR`/`MINECRAFT_JAR`，按 `mcVersion` 匹配原版 jar 并自动并入 `-e=` 类路径；找不到只给 warning（可选联网下载，默认关） |
| 资源提取 | `mode="resources"`：按 `json`/`lang`/`model`/`texture`/`shader`/`sound`/`structure`/`text` 分类解包 mod 资源，`listOnly` 只列不写 |
| Diff 对比 | `mode="diff"`：两个源码树逐文件比对（added/removed/changed/unchanged + 行级 hunk），可输出单文件 HTML；主目标 `target` 可以是已解包的源码目录或 jar（jar 会先反编译），`mc_mod_toolkit` 的 `changelog`（带 `iOwnTheRights: true`）自动转到这里 |
| 在线预览 | `mode="preview"`：把反编译产物渲染成自包含 HTML，Java 语法高亮（关键字/字符串/注释/数字/注解） |
| 批量队列 | `mode="batch"`：多 jar 排队后台跑，`batch-status`/`batch-control` 查询、暂停、取消；状态落盘可续 |
| 任务缓存 | 相同 jar + 相同选项直接复用上次产物（key = sha256 + 全部影响输出的选项），按天/按大小自动清理 |
| 加密/加固拦截 | `preflight` 会判定 `clean`/`suspicious`/`encrypted`：类文件魔数不是 `CAFEBABE`、熵异常、命中 Allatori/Zelix/Stringer 等标记即判加密；此类 jar 的 `decompile` 直接拒绝（`E_JAR_PROTECTED`），除非显式 `force:true` |
| 依赖识别 | `mode="dependencies"`：读 Fabric `depends/recommends/breaks/conflicts`、Quilt、Forge `[[dependencies.…]]`、`mcmod.info`，按 required/optional/incompatible 分类并带版本范围与 side |
| UML 导出 | `mode="uml"`：扫描全部类，导出 PlantUML（`.puml`，继承/实现关系）与 Markdown 包分组清单，`umlFormat` 可选其一或两者 |
| 元数据可视化 | `mode="metadata"`：把 `fabric.mod.json` / `mods.toml` / `mcmod.info` 渲染成 Markdown 表格（字段、entrypoints、依赖、mixin 配置、accessWidener、未知顶层键、原文截断） |
| 分层打包 | `mode="package"`：把源码、资源、元信息打成 zip，固定 `sources/`、`resources/`、`meta/`（含 `meta/metadata.md`）三层 |
| 任务历史 | 每次调用追加一行 JSONL 到 `~/.dsh/cache/dsh-mc-decompiler/history.jsonl`（4 MB 自动轮转），`mode="history"` 查询最近记录 |
| 冗余精简 | `slim:true`：反编译后删除 `package-info.java`、`module-info.java`、空文件、只有包声明/import 的文件、内容完全相同的重复文件 |
| 合规审计 | 每次调用写 JSONL 审计（时间、模式、jar、sha256、所用反编译器、输出目录、允许/拒绝），报告内附 `compliance` 段 |
| Mixin 深度解析 | `mode="mixin"`：读 mixins.json + 类文件注解，逐条列出注入点（`@Inject` 的 `At` 目标）、Hook 方法、目标类、优先级、`cancellable`，并按配置归类 common/client/server，输出 Markdown 清单 |
| 字节码预览 | `mode="bytecode"`：零依赖反汇编器逐条列出指令（含常量池注释、行号、异常表），用于反编译失败时定位问题；输出与 `javap -c` / ASM `TraceClassVisitor` 同形 |
| 字符串清单 | `mode="strings"`：扫描全部 class 常量池，汇总硬编码字符串（去重、按出现次数排序、丢描述符/纯符号），可导出 `.json` + `.txt` |
| 风险代码扫描 | `mode="risks"`：识别命令执行、文件 IO、网络请求、反射、类加载、native 调用，按 severity 分级并给出证据（类#方法） |
| 数字签名校验 | `mode="signature"`：解析 `META-INF/*.SF` 与 `MANIFEST.MF` 的 `*-Digest`，逐条校验 sha1/256/384/512，检测被篡改条目；有 `keytool` 时解析签名者证书 |
| Gradle 工程 | 反编译成功后自动生成 `settings.gradle`/`build.gradle`/`gradle.properties`/`.gitignore`/`README.md`，直接 `Open` 进 IDEA；也可 `mode="gradle"` 单独生成 |
| 类引用 Mermaid | `mode="graph"`：扫描全 jar 的继承/实现/调用/构造边，输出 Mermaid `graph LR`（`.mmd` + `.md`） |
| 资源限额 | `maxEntryMb`（单条目上限）、`maxConcurrentTasks`（反编译并发闸门）、`maxJarMb`、`maxHeapMb` 四层保护，防大 jar 打爆内存 |
| 过滤黑名单 | `exclude` 参数 + `excludePatterns` 配置（glob，`com/example/**`、`**/*Mixin`、尾部 `/` 表示子树），被命中的类/资源不反编译、不参与分析 |
| **撰写**·脚手架 | 第二个工具 `author_mc_mod_code`（`mode="scaffold"`）：按加载器 + MC 版本生成可导入 IDEA 的工程骨架（主类、`ModRegistry`、toml、Gradle 五件套、开发文档与注册清单） |
| **撰写**·组件片段 | `mode="snippet"`：方块 / 物品 / 自定义实体 / 方块实体 / 配方 / 标签 / 事件 / 配置 / 网络包 / JEI 十类模板，按目标版本切换 API（`RegistryObject` vs `DeferredHolder`、`ForgeConfigSpec` vs `ModConfigSpec`、`new ResourceLocation` vs `fromNamespaceAndPath`、1.21 单数标签目录） |
| **撰写**·参考风格 | 传 `referenceDir`（例如反编译输出目录），缩进与版权头从用户既有源码推断，新文件与老工程同风格 |
| **撰写**·静态检查 | `mode="check"`：过期 API、错加载器的 import、缺失 import、括号不平衡、文件名/类名/包路径不一致、残留 `__MOD_ID__`，逐条给 `file:line` 与修改建议 |
| **撰写**·文档与开关 | `mode="docs"` 重新生成 `docs/REGISTRY.md` + `docs/DEVELOPMENT.md`（构建/运行命令、版本边界、限制）；`enableAuthoring:false` 时第二个工具完全不注册，逆向工具不受影响 |
| **工具集**·迁移 | 第三个工具 `mc_mod_toolkit`（`mode="migrate"`）：Forge→NeoForge 与跨版本迁移，11 条 import/API 规则 + 4 条版本规则，输出逐行补丁（文件、行号、before/after、理由）与变更清单；`apply:true` 才落盘 |
| **工具集**·拆分合并 | `mode="splitmerge"`：`split` 把指定包复制到新树，`merge` 合并两棵树；先检测重复类、注册 id 冲突、modId 冲突、包重叠，冲突时拒绝覆盖 |
| **工具集**·JUnit | `mode="junittest"`：给现有类生成 JUnit 5 单元测试与 `@GameTest` 游戏测试骨架（mixin 类自动跳过） |
| **工具集**·日志诊断 | `mode="logs"`：解析 crash report / latest.log，提取异常链、堆栈帧、mod 列表，10 条规则命中即给诊断、证据与修复建议 |
| **工具集**·资产生成 | `mode="assets"`：从 `DeferredRegister` 注册的方块/物品生成 blockstate、方块/物品模型、`en_us`/`zh_cn` lang、占位配方与标签（1.21+ 自动用单数目录） |
| **工具集**·材质审计 | `mode="textures"`：比对模型/blockstate 引用的贴图与实际文件，报缺失贴图、缺失父模型、未被引用的贴图 |
| **工具集**·API 文档 | `mode="api"`：从已反编译源码提取 public/protected 类型与成员，生成 Markdown API 文档（需 `iOwnTheRights:true`，只用于自有或授权代码） |
| **工具集**·格式化 | `mode="format"`：统一 4 空格缩进、整理并去重 import、删未用 import、折叠空行；跳过字符串与文本块 |
| **工具集**·toml 校验 | `mode="toml"`：校验 mods.toml / neoforge.mods.toml 的必填项、versionRange 语法、loaderVersion、是否声明 minecraft 依赖，并可给出补全建议 |
| **工具集**·源码 changelog | `mode="changelog"`：对比两个源码树，按 Added/Changed/Removed 生成 Markdown 变更记录，附行数增减 |
| **工具集**·打包预检 | `mode="packcheck"`：重复注册、缺失 lang/model/配方、未解析占位符、缺元数据、MC 版本范围不覆盖目标，一次性列出 |
| **工具集**·依赖图 | `mode="gradledeps"`：解析 `gradle dependencies` 文本，输出 Mermaid `graph LR` 与分层清单，标注 `(*)`/`(c)`/`(n)` 与被替换依赖 |
| **审计**·混淆与字符串 | 第四个工具 `mc_mod_audit`（`mode="obfuscation"` / `"strings"`）：按短类名比、缺 SourceFile、解密方法数、加密字面量比、异常处理器密度算 ProGuard / Allatori / 自定义控制流三类难度分与置信度，并叠加归档里的加固标记；`strings` 列出解密方法调用点、抽取 base64/hex/高熵样本与明文线索，AES/RC4 级强加密只标记不支持 |
| **审计**·原生 / 反射 / 类加载 | `mode="native"`：native 方法签名、调用它们的类、`System.load*`、jar 内 `.dll/.so`；`mode="reflection"`：`Class.forName`、`Method.invoke`、`getDeclaredMethod`、`Constructor.newInstance`、`setAccessible`、`MethodHandles` 的调用点与按类动态链；`mode="classloader"`：自定义 `ClassLoader`、`defineClass` 与动态注入链 |
| **审计**·规则库 / 字节码 diff / 分级报告 | `mode="rules"`：JSON 规则（`string/member/class` 三种作用域，可 `exportRules` 导出模板）扫常量池；`mode="bytecode-diff"`：比常量池常量、成员集合、方法体 sha1、访问标志与 major version，给 `CLASS_ADDED/REMOVED/CHANGED`；`mode="risk-report"`：汇总风险、加密与混淆结论，算 A–F 等级与 0–100 分并写出 `<jar>-audit.md` |
| **正向**·翻译 / 集成 / 数据包 | 第五个工具 `mc_mod_forward`：`translate` 按翻译表（可导入导出）补全多语言，逐条统计回退；`jei` 生成 `@JeiPlugin` 或 `@EmiEntrypoint` 插件（两套 API 分别适配）；`datapack` 生成战利品表/进度/谓词/维度，1.21+ 自动用 `loot_table`/`advancement`/`predicate` 单数目录 |
| **正向**·配置 / 预检 / 发布 | `config`：`ForgeConfigSpec`/`ModConfigSpec` 生成 `defineInRange` 范围校验 + 逐项注释 + 注册片段，并生成原版 widget 的 `Screen` 配置界面；`dependency-check`：坐标版本冲突、重复声明、Forge+NeoForge 混用、MC 版本不一致、跨文件 ID 冲突；`release-check`：9 项清单输出 Markdown 发布清单；另有 `update-check`（opt-in 更新检测）与 `multiloader`（Forge+NeoForge 共用 `common` 源码的三工程布局） |
| **联动**·清洗 / 检索 / 规则同步 | 第六个工具 `mc_mod_bridge`：`cleanup` 把反编译产物复制成模板并清掉 8 类残留（可接映射表重命名，输入树不动）；`search` 同一 query 同时搜反编译库与当前工程，判定「两处都有 / 只在库 / 只在工程」；`guard` 把审计规则库变成源码级 lint，逐行扫描并写出随工程走的 `mc-mod-guard-rules.json` |
| **结构**·CFG / 常量 / 调用链 | `mode="cfg"`：把任一方法画成 Mermaid 流程图（基本块、跳转/分支/异常边、圈复杂度）；`mode="constants"`：把一个字符串或数字字面量追到所有使用点与调用方；`mode="callchain"`：从某个类出发的类级调用图，越出 jar 的边单独列出 |
| **结构**·定位 / Mixin 冲突 | `mode="locate"`：把崩溃堆栈或日志片段换成「最可能出事的类 + 方法 + 共享字面量」排序；`mode="mixin-conflict"`：找出互相打架的注入（同目标同 `@At`、`@Overwrite` 压住别的钩子、跨 jar 同名 mixin 类） |
| **结构**·注册表与配置 | `mode="registry-graph"`：每个注册项当作节点，画出引用边，报孤立项、引用环、没有模型/lang 的注册；`mode="config-drift"`：把代码里声明的配置键与样例 TOML/文档表逐键比对（未记录、过期、默认值/范围/类型漂移） |
| **深挖**·数据流 / 解释器 | `mode="dataflow"`：从一个种子常量出发，跨方法、跨类追踪它落到哪些参数，输出 Mermaid 链路（遇不可建模指令即记账不猜）；`mode="interpret"`：内置迷你字节码解释器静态模拟简单解密器，恢复出明文字符串，强保护只标 `INTERPRET_STRONG_PROTECTION`、绝不脱壳 |
| **深挖**·混淆栈 / Mixin 链路 / 架构 | `mode="obfuscation-pipeline"`：把重命名/去元数据/字符串加密/控制流/synthetic/类加密/native/水印逐层拆开，给 0–100 加固评分与难点清单；`mode="mixin-trace"`：原版目标 → 注入点 → mod 逻辑 → 出 jar 调用的四泳道 Mermaid；`mode="arch-map"`：多层级包类架构图 + 入口点 + 孤立包 |
| **深挖**·语义规则 | `mode="semantic-rules"`：不再只看字符串/签名，而是匹配「污点来源、调用序列（forName→getDeclaredMethod→invoke）、分支数、字面量参数」等语义条件，支持 `rulesPath` 自定义并 `exportRules` 导出 |
| **正向**·平台 / 迁移 / 测试 | `platform-wrapper`：生成 `IPlatform` seam + Forge/NeoForge/Fabric 三份实现 + `META-INF/services`；`semantic-migrate`：10 条「行为/生命周期变了」的语义变更知识库（DataComponents、`ResourceLocation` 构造、tick 事件拆分…），给逻辑重构方案与工作量排序，不只改包名；`branch-tests`：从方法里的比较/switch/null 条件反推边界入参，生成 JUnit5 `@ParameterizedTest` |
| **正向**·性能 / 体积 | `perf-scan`：行级扫描主线程 IO、冗余 tick、循环内查询/分配/日志、`Thread.sleep`、同步加载区块、循环内字符串拼接，给 0–100 分与 A–F 等级；`pack-optimize`：PNG 无损重压缩、重复资源、过大贴图、缺失/孤立模型，输出 jar 体积优化计划（`apply:true` 才写回） |
| **联动**·提炼 / 语义比对 | `extract-logic`：从授权源码里挑出「不含平台依赖、不在 glue 路径」的类复制成抽象模板，附强版权头与 `TEMPLATE.md`，glue 里可搬的纯方法只报告；`semantic-diff`：按 token 形状把改动分成 identical / rewrite / modified / logic-changed，回答「是重写还是真改了逻辑」 |
| **工作区**·持久 / 上下文 / 归因 | 第七个工具 `mc_mod_workspace`：`workspace` 建/切/看/删命名工作区并挂报告与草稿、记事实（`MC_WORKSPACE_HOME` 可重定向）；`context` 记住项目的 loader / MC 版本 / 目标，直接吐下一次调用要用的 `arguments` 与 `readyCalls`，省掉重复参数；`explain` 用 14 条失败知识库（缺符号、mixin 应用失败、注册表冻结、映射缺失、class 版本、资源缺失…）分步给出排查链，并把报错里的符号定位到工程文件 |

零运行时依赖：ZIP 解析（含 ZIP64）、MANIFEST 解析、TOML 子集解析、refmap 解析都是自己实现的，只 `import` Node 内置模块和 peer 依赖 `@deepseek-ai/schemastery`。

## 2. 目录结构

```
dsh-mc-decompiler/
├── package.json           # 包信息、exports、dsh.bundle.patch、scripts
├── tsconfig.json          # NodeNext + strict，src → lib，声明文件 → lib/types
├── cordis.patch.yml       # bundle patch（即"cordis.yml"注册文件，见 §5）
├── README.md
├── LICENSE                # MIT（不含模组与 Vineflower 的授权）
├── .gitignore
├── vendor/
│   ├── vineflower.jar     # Vineflower 1.12.0（1.6 MB，原样分发，Apache-2.0）
│   ├── cfr.jar            # CFR 0.152（2.1 MB，MIT）
│   ├── fernflower.jar     # Fernflower 2.5.0.Final（0.6 MB，Apache-2.0）
│   └── procyon.jar        # Procyon 0.6.0（2.0 MB，Apache-2.0）
├── src/
│   ├── index.ts           # 插件入口：name / inject / Config / apply；构造并注册工具
│   ├── config.ts          # Schema 配置项 + 默认值 + 防御式归一化
│   ├── copyright.ts       # 版权系统提示、报告内版权声明、拒绝文案
│   ├── types.ts           # 全部对外类型（报告/环境/元数据/工具定义…）
│   ├── shims.d.ts         # schemastery 的最小环境声明（无需装依赖即可编译）
│   ├── core/
│   │   ├── zip.ts         # 自写 ZIP 中央目录解析（stored/deflate/ZIP64/UTF-8 名）
│   │   ├── errors.ts      # DecompileError + 26 个错误码
│   │   ├── env.ts         # Java / Vineflower 定位、版本校验、环境探测
│   │   ├── loader.ts      # 加载器识别 + 四种元数据解析 + jar 概览 + sha256
│   │   ├── mixin.ts       # mixin 配置、refmap、@Mixin 注解目标类
│   │   ├── classfile.ts   # 零依赖 class 解析（常量池/成员/注解）
│   │   ├── mappings.ts    # ProGuard/TSRG/TINY 解析 + Mojang/Forge/Fabric 下载与缓存
│   │   ├── rename.ts      # 产物文件改名 + package/类名改写
│   │   ├── search.ts      # 源码搜索 + 类结构预览
│   │   ├── backends.ts    # 四后端解析/校验/命令行拼装
│   │   ├── preflight.ts   # 预检：健康度、混淆评估、风险
│   │   ├── encryption.ts  # 加密/加固判定（魔数、熵、packer 标记）
│   │   ├── dependencies.ts# 依赖清单（Fabric/Quilt/Forge/NeoForge）
│   │   ├── uml.ts         # 类继承 UML（PlantUML + Markdown）
│   │   ├── metadata-view.ts # 元文件 → Markdown 表格
│   │   ├── zipper.ts      # 自研 zip 写入
│   │   ├── packaging.ts   # 分层打包 sources/resources/meta
│   │   ├── history.ts     # 任务历史 JSONL
│   │   ├── slim.ts        # 冗余源码精简
│   │   ├── code-reader.ts # class 的 Code 属性读全（指令/异常表/行号）
│   │   ├── bytecode.ts    # 零依赖反汇编器（javap -c 同形）
│   │   ├── mixin-analysis.ts # Mixin 深度解析（注入点/Hook/目标类）
│   │   ├── strings.ts     # 常量池字符串清单
│   │   ├── risks.ts       # 风险 API 扫描
│   │   ├── signature.ts   # jar 签名与摘要校验
│   │   ├── gradle.ts      # Gradle 工程脚手架
│   │   ├── graph.ts       # 类引用 Mermaid 图
│   │   ├── filters.ts     # glob 黑名单
│   │   ├── changelog.ts   # 模组 changelog（无则用结构 diff 生成）
│   │   ├── batch.ts       # 批量队列状态机
│   │   ├── diff.ts / preview.ts / resources.ts / task-cache.ts / vanilla.ts
│   │   ├── checkpoint.ts  # v0.12.0：长任务断点续跑状态（`<storeRoot>/checkpoints/*.json`）
│   │   ├── nested-jars.ts # v1.1.0：JiJ 选择/解压/scratch 生命周期（`withNestedJars`）
│   │   ├── refmap.ts      # v1.1.0：refmap 类名/成员名等价类（供两个 Mixin 模式归一）
│   │   └── decompile.ts   # 输出目录准备、命令行拼装、进程执行、产物统计
│   ├── tool/
│   │   ├── schema.ts      # 模型可见的 JSON Schema + 严格运行时参数解析
│   │   ├── execute.ts     # 主流程编排（校验→分析→环境→反编译→报告）
│   │   └── render.ts      # 报告 JSON Schema + Markdown 渲染
│   └── util/
│       ├── text.ts        # MANIFEST/TOML/JSON 容错解析、字符串工具
│       ├── fsx.ts         # 原子写、安全路径拼接
│       ├── limit.ts       # 命名并发闸门（withConcurrencyLimit）
│       ├── json.ts        # toLossless（报告可无损序列化）
│       └── spawn.ts       # 无 shell 子进程执行、超时强杀、输出限流
│   ├── author/            # v0.6.0：MC Mod 撰写模块（与 core/ 逆向模块零耦合）
│   │   ├── targets.ts     # 加载器 × MC 版本矩阵（forge 1.20.1 / neoforge 1.20.4·1.20.6·1.21.1·1.21.11）
│   │   ├── style.ts       # 参考现有源码推断缩进与版权头；applyIndent
│   │   ├── snippets.ts    # 10 类组件片段（方块/物品/实体/方块实体/配方/标签/事件/配置/网络/JEI）
│   │   ├── scaffold.ts    # 完整工程骨架（主类、ModRegistry、toml、gradle 五件套、文档）
│   │   ├── checker.ts     # 启发式静态检查（过期 API/错加载器 import/缺 import/括号/命名）
│   │   ├── schema.ts      # author_mc_mod_code 的参数 Schema 与严格校验
│   │   ├── run.ts         # 四种模式的分派与落盘
│   │   ├── render.ts      # 撰写报告 Markdown
│   │   └── index.ts       # 第二个工具的注册（makeAuthoringTool）
│   ├── common/
│   │   ├── module.ts      # 三个扩展工具共用的报告结构 + Markdown 渲染 + 报告 schema
│   │   ├── tiers.ts       # v0.12.0：报告三层导出（summary / detailed / raw）的裁剪与落盘
│   │   └── args.ts        # 参数强制转换（严格校验留在各工具自己的 schema.ts）
│   ├── audit/             # mc_mod_audit：26 个模式（19 个 v0.11 及以前的逆向/结构模式 + 6 个 v0.12.0 深度静态分析模式 + v1.7.0 的 license-audit）
│   │   ├── scan.ts        # jar 扫描：ClassCode 汇总、资源清单、限额与截断
│   │   ├── modes-core.ts  # 模式 1–4（混淆、字符串加密、native、反射链）
│   │   ├── modes-extra.ts # 模式 5–8（规则库、字节码 diff、分级报告、ClassLoader）
│   │   ├── modes-flow.ts  # 模式 9–11（CFG、常量追踪、调用链）
│   │   ├── locate.ts      # 模式 12（失败样本 → 类/方法回指）
│   │   ├── mixin-conflict.ts # 模式 13（同名注入点冲突）
│   │   ├── dataflow.ts    # 模式 14（跨方法常量传递图，线性扫栈）
│   │   ├── pipeline.ts    # 模式 15（多层混淆拆解 + 加固评分 + 水印）
│   │   ├── mixin-trace.ts # 模式 16（原版目标 → 注入 → mod 逻辑 → 出 jar）
│   │   ├── modes-deep.ts  # 模式 14/17 的运行器（dataflow、interpret）
│   │   ├── architecture.ts# 模式 18（包类多层级架构图）
│   │   ├── semantic.ts    # 模式 19（语义规则：污点/调用顺序/分支数）
│   │   ├── license.ts     # v1.7.0：许可证审计——主 jar 与每个 JiJ payload 的声明/许可文本 + 兼容矩阵
│   │   ├── nested.ts      # v1.1.0：JiJ 合并——逐 payload 跑同一模式，findings 打 sourceJar
│   │   ├── deep/          # v0.12.0：6 个深度静态分析模式（共享 ir.ts 指令视图）
│   │   │   ├── ir.ts      # 指令级共享层：后继/栈效果/常量取用，未建模即 undefined
│   │   │   ├── taint.ts   # taint-flow：source→sink 两遍扫描 + 链路图
│   │   │   ├── reach.ts   # reachability：正反图 BFS，死代码与 opaque predicate
│   │   │   ├── flatten.ts # flatten-recover：local dispatcher 还原；VM 只标记
│   │   │   ├── implgraph.ts # impl-graph：jar/外部两段实现图，缺实现即 error
│   │   │   ├── rulesdsl.ts# bytecode-rules：多步字节码序列 DSL + 规则导出
│   │   │   └── encrypted.ts # encrypted-constants：数组拆分/异或/Base64 静态还原
│   │   ├── schema.ts      # 参数 Schema（`iOwnTheRights` 必填）与严格校验
│   │   ├── run.ts         # 打开/关闭 jar 的分派骨架
│   │   └── index.ts       # 第四个工具的注册（makeAuditTool）
│   ├── forward/           # mc_mod_forward：24 个模式（16 个正向开发模式 + 8 个 v0.12.0 工程化模式；v1.1.0 加 recipe-audit）
│   │   ├── types.ts       # 目标矩阵：forge 1.20.1、neoforge 1.20.4/1.20.6/1.21.4/1.21.1/1.21.11、fabric 1.20.1/1.21.1/1.21.4 → Java 17/21
│   │   ├── util.ts        # 读工程：modId、加载器、MC 版本、主包名、路径约定 + 写盘
│   │   ├── translate.ts · jei.ts · datapack.ts · configfile.ts · checks.ts · update.ts · multiloader.ts
│   │   ├── registry.ts · drift.ts     # 注册表依赖图、配置漂移
│   │   ├── platform.ts · semantic-migrate.ts · branchtests.ts · perf.ts · packing.ts
│   │   ├── recipes.ts    # v1.1.0：recipe-audit——配方/标签字段迁移、未知 id、合成链图
│   │   ├── engineering/   # v0.12.0：8 个工程化模式（共享 shared.ts 的工程上下文与 finding 构造）
│   │   │   ├── shared.ts  # 工程上下文（root/modId/pkg/targets）+ projectSources + finishEngineering
│   │   │   ├── matrix.ts  # build-matrix：settings/根/common/每平台 gradle.kts + 依赖图
│   │   │   ├── ci.ts      # ci-pipeline：GitHub Actions / GitLab CI 矩阵流水线
│   │   │   ├── semver.ts  # semver：声明版本 vs 改动足迹 → 推荐 bump
│   │   │   ├── split.ts   # split-modules：按包拆子模块 + settings.gradle.kts
│   │   │   ├── apisurface.ts # 轻量 Java/Kotlin 公开面解析器（跨行签名、enum 常量、文件门面类、扩展函数接收者、泛型参数、跨包别名、数组形状、完全限定写法、空安全与括号、值类、类内属性与扩展属性按访问器读取、注解改名；api-compat/semver/mkdocs 共用）
│   │   │   ├── apicompat.ts  # api-compat：破坏性 API 变更清单 + markdown 报告
│   │   │   ├── mkdocs.ts  # mkdocs：Javadoc → MkDocs 站点骨架 + mkdocs.yml
│   │   │   ├── refactor.ts# refactor-patch：审计 findings → patch（默认为只插注释；autofix 对可判定行给真 -/+）
│   │   │   └── compat.ts  # cross-platform-precheck：10 条跨版本/跨加载器规则
│   │   ├── schema.ts · run.ts · index.ts
│   ├── bridge/            # mc_mod_bridge：6 个模式（清洗 / 跨库检索 / 规则同步 / 签名对比 / 逻辑提炼 / 语义比对）
│   │   ├── cleanup.ts     # 反编译残留清理 + 映射表重命名
│   │   ├── search.ts      # 库 ↔ 工程双树检索与重叠判定
│   │   ├── guard.ts       # 审计规则 → 源码级 lint 规则
│   │   ├── versiondiff.ts # 两棵源码树的签名级差异
│   │   ├── extract-logic.ts # 授权源码 → 剥离平台胶水后的抽象模板（附强版权头）
│   │   ├── semanticdiff.ts# 形状级比对：重写 / 改写 / 逻辑变更
│   │   └── schema.ts · run.ts · index.ts
│   ├── workspace/         # mc_mod_workspace：第 7 个工具（6 模式：工作区 / 上下文 / 失败推理链 / 断点续跑 / 三层导出 / 流水线）
│   │   ├── store.ts       # 索引与文件仓库（`MC_WORKSPACE_HOME` 可重定向，测试用）
│   │   ├── pipeline.ts    # v1.7.0：预设流水线——按顺序跑只读阶段，合并成一份总览并挂进工作区
│   │   ├── explain.ts     # 14 条失败模式知识库 → 分步推理链
│   │   ├── types.ts · schema.ts · run.ts · index.ts
├── lib/                   # 构建产物（tsc 生成，进包）
├── scripts/
│   ├── gen-full-source.mjs # 把 src/ + 文档拼成 docs/FULL-SOURCE.md（`--check` 只判过期）
│   ├── snapshot-parser.mjs # 把 test/fixtures/parser/corpus.jsonl 重读一遍，与 baseline.json 逐成员对拍（B 档解析器的回归基线）
│   └── check-vendor.mjs   # v1.1.0：核对 vendor/ 四个反编译器 jar 的存在性与 SHA-256
├── vendor/                # cfr / fernflower / procyon / vineflower 四个 jar
│   └── manifest.json      # v1.1.0：名称、版本、字节数、SHA-256（`npm run vendor-check` 用）
├── test/
│   ├── build-fixtures.mjs # 用 JDK 现造六个自研测试 jar（Fabric / Forge / Quilt / mixins ×2 / deep）
│   ├── smoke.mjs          # 37 项端到端检查（真跑 Vineflower）
│   ├── features.mjs       # 92 项功能检查（Quilt/structure/映射/改名/search）
│   ├── features-advanced.mjs # 70 项检查（预检/资源/四后端/缓存/diff/预览/批处理/审计）
│   ├── features-v4.mjs    # 42 项检查（加密拦截/依赖/UML/元数据/打包/历史/精简）
│   ├── features-v5.mjs    # 48 项检查（mixin/字节码/字符串/风险/签名/Gradle/图/黑名单/changelog）
│   ├── features-v6.mjs    # 28 项检查（撰写模块：脚手架/10 组件/版本差异/检查/文档/开关/版本矩阵）
│   ├── features-v7.mjs    # 32 项检查（工具集 12 模式）
│   ├── features-v8.mjs    # 29 项检查（改名 / 文案审计 / 包架构）
│   ├── features-v9.mjs    # 41 项检查（审计 / 正向开发 / 双向联动 / 接线）
│   ├── features-v10.mjs   # 31 项检查（CFG / 定位 / 常量 / 调用链 / Mixin 冲突 / 注册表图 / 配置漂移 / 版本对比）
│   ├── features-v11.mjs   # 41 项检查（数据流 / 混淆流水线 / Mixin 链路 / 解释器 / 架构图 / 语义规则 / 五正向模式 / 双 bridge / 工作区）
│   ├── features-v12.mjs   # 50 项检查（深度分析六模式 / 工程化八模式 / 两开关 / 断点续跑 / 三层导出 / 五 workspace 模式）
│   ├── regressions-v100.mjs # 47 项回归（常量池稠密性 / 字符串启发式 / 不透明谓词 / 取消语义 / JiJ 提示 / vendor 清单）
│   ├── regressions-v110.mjs # 14 项回归（procedures 里踩过的坑：文件名 glob / JSON 抛错 / skipped 双义 / 行尾 / 产物新鲜度 / 计数同步 / 坏配方 / 配置夹取 / 补丁定位）
│   ├── features-v110.mjs  # 46 项检查（JiJ 两侧与缓存 / refmap 跨 jar 合并 / mixin-trace 跨 jar 追踪（含 partner 侧钩子） / recipe-audit + vanilla 快照（七类 id、标签条目、药水效果 id）/ 日志轮转 / 批处理 recover / 版权提示可配 / vendor 清单）
│   ├── features-v170.mjs  # 14 项检查（v1.7.0：Java 跨行签名与 enum 常量 / Kotlin 公开面 / registry 与 config-drift 收 .kt / license-audit 三口径 / workspace pipeline / refactor autofix）
│   ├── features-v180.mjs  # 37 项检查（v1.8.0：Kotlin 注解与 @JvmStatic 桥接 / 表达式体返回类型 / typealias / Java↔Kotlin 类型归一）
│   ├── features-v190.mjs  # 39 项检查（v1.9.0：顶层声明与文件门面类 / @file:JvmName / 跨文件 typealias 按包隔离 / when·if 全分支同型）
│   ├── features-v1100.mjs # 27 项检查（v1.10.0：扩展函数接收者成为第一个参数 / 声明类型参数算未知 / 跨语言成员匹配与重载不合并）
│   ├── features-v1110.mjs # 39 项检查（v1.11.0：泛型参数不再拍平 / 装箱与 raw·通配符按等价比较 / typealias 参数替换）
│   ├── features-v1120.mjs # 25 项检查（v1.12.0：跨包 typealias 按 import 跟随 / 解析顺序与歧义 / 作用域传递）
│   ├── features-v1130.mjs # 26 项检查（v1.13.0：数组按形状比较到 Array<元素> / 基础类型数组与装箱数组不合并 / vararg 即数组）
│   ├── features-v1140.mjs # 26 项检查（v1.14.0：完全限定写法解析 typealias / 限定符只看那个包 / 泛型参数内也跟随）
│   ├── features-v1150.mjs # 34 项检查（v1.15.0：空安全标记在读到时丢掉 / 可空函数类型连着括号一起剥 / 只改空安全不报差异）
│   ├── features-v1160.mjs # 31 项检查（v1.16.0：星投影与 Java 通配符都读成 `?` / 函数类型里带泛型不再被截断 / 别名在函数类型里跟随）
│   ├── features-v1170.mjs # 37 项检查（v1.17.0：值类按底层类型比较 / 泛型参数与数组与函数类型里保持装箱 / 同名不同底层不折 / 换底层仍报）
│   ├── features-v1180.mjs # 35 项检查（v1.18.0：扩展属性按访问器读取 / 接收者作第一参数 / getter·setter 命名与 is 前缀 / Java getter 与扩展属性同签名）
│   ├── features-v1190.mjs # 29 项检查（v1.19.0：@JvmName 与 @get: / @set: 决定 Java 链接名 / 单行花括号体的作用域 / 改名不报移除）
│   ├── features-v1200.mjs # 32 项检查（v1.20.0：const val 的值是被内联的契约 / @JvmOverloads 每个尾部默认值一个入口点 / $default 桥不属于表面）
│   ├── features-v200.mjs  # 30 项检查（v2.0.0：编译 jar 作旧侧 / SARIF 2.1.0 / fix-loop 自动补丁 / fabric 与 neoforge 1.21.4 目标）
│   ├── features-v210.mjs  # 43 项检查（v2.1.0：变型按它编译到的上界比较 / 方向反转与换界报出 / 投影对普通类型不报 / 数组丢投影）
│   ├── features-v220.mjs  # 17 项检查（v2.2.0：类内属性读成访问器 / const 与 @JvmField 保持字段 / 顶层属性落在文件门面类上）
│   ├── features-v230.mjs  # 21 项检查（v2.3.0：值类装箱位置表 / 名字 mangling 两轮匹配 / 两个值类重载不猜）
│   ├── features-v240.mjs  # 32 项检查（v2.4.0：函数类型归一成 FunctionN / 接收者作第一参数 / suspend 的多一个 Continuation）
│   ├── features-v250.mjs  # 34 项检查（v2.5.0：值类在函数类型里保持装箱 / 底层链跟随到底 / 泛型底层按上界擦除 / 构造器属性是访问器）
│   ├── features-v260.mjs  # 19 项检查（v2.6.0：双许可取最宽松的那一臂 / Classpath Exception 自成 weak 一族 / CC-BY-NC 一档 noncommercial）
│   ├── features-v270.mjs  # 30 项检查（v2.7.0：AND 各臂取最严 / OR 取最宽松 / AND 比 OR 更紧 / -only 与 -or-later 的版本轴 / 认不出的臂让整条变 unknown）
│   ├── features-v280.mjs  # 20 项检查（v2.8.0：WITH 是语法的一部分 / 三个例外只动传染档位不换许可证 / 例外只能挂单许可 / 认不出的例外保持档位报 review）
│   ├── features-v290.mjs  # 18 项检查（v2.9.0：GCC / Autoconf / Bison 三条工具产出例外 / 理由句分「覆盖链接」与「覆盖工具产出」两类 / 例外名归一到规则里的写法）
│   ├── features-v2100.mjs # 31 项检查（v2.10.0：`LicenseRef-…` 只认形状不认子串 / 名字原样保留可回查 / 只有 proprietary 等四个 idstring 按约定读成闭源 / 非法 idstring 仍落回 custom）
│   ├── features-v2110.mjs # 15 项检查（v2.11.0：整文件掩码，Kotlin raw string 与 Java text block 里的花括号不再被当成代码 / 掩码逐字符等长所以行号与 indexOf 一律不动 / 嵌套块注释按 Kotlin 规则、Java 仍按第一个 */ 结束）
│   ├── features-v2120.mjs # 18 项检查（v2.12.0：token 流，本轮无人引用所以读法一行未改 / 无损且坐标指向原文 / 抹掉 comment·string·char 三类即重建出掩码 / 拿套件自己用过的 554 个文件当语料逐一对拍）
│   ├── features-v2130.mjs # 24 项检查（v2.13.0：注解按 token 读，`@JvmName("a)b")` 不再被字符串里的 `)` 截断 / 单行体按花括号读成员，`class One { fun a() = 1 }` 不再读成空壳 / Java 同形状一并收，且修掉「一行开合的类型永不弹栈」导致后面类型被嵌套进去 / 13 条守卫钉住仍不支持的形状）
│   ├── features-v2140.mjs # 19 项检查（v2.14.0：Kotlin 侧改按声明读——先定「这个声明到哪结束」再分类；嵌套类型成为独立类型 `demo.Outer.Inner`；`when` / lambda / `by lazy` 初始化器跨行时属性不再消失；跨行签名与跨行类头按语法定界；通配 `import` 不再吞掉后面的声明）
│   ├── features-v2150.mjs # 19 项检查（v2.15.0：Java 侧也改按声明读——声明结束在括号外的 `;` 或关掉自己那个体的 `}`，开在下一行的体、跨行签名、一行两方法都读得出；字段的初始化器不再被当成参数表（`List<String> NAMES = List.of(…)` 是字段）；enum 常量可以带参数与体；基线 421 组源码集合一行不变）
│   ├── features-v2160.mjs # 26 项检查（v2.16.0：四个模块各写一遍的「数括号」收进 `src/toolkit/scan.ts`——`matchingIndex`/`braceDelta`/`splitAtTopLevel` 先在掩码上配对、再切原文；`branchtests` 因此不再丢掉「方法体里有字面量 `}`」的方法）
│   ├── features-v2170.mjs # 43 项检查（v2.17.0：`scan.ts` 补上 `blockBody`/`braceBalance`/`splitAtTopLevelMatch`；`bridge/` 里漏掉的两份 `sliceBody` 收进——字面量 `}` 不再截断方法体，`semantic-diff` 不再把一个字的改动报成「整个体被删」，`extract-logic` 不再把碰平台类型的方法判成纯方法）
│   ├── features-v2180.mjs # 27 项检查（v2.18.0：`apisurface.ts` 自己那份 `splitTopLevel` 收进 `scan.ts`，尖括号改成显式开关；`implements A, B` 不再只剩第一个接口，`fun <K : Comparable<K>, V>` 不再整个成员消失）
│   ├── features-v2190.mjs # 23 项检查（v2.19.0：父类型子句的边界改从 token 流读——类型参数表与 record 组件表不再当成子句，`extends`/`implements` 只在角度深度零算是关键字；Kotlin 侧按配对跳过类型参数与主构造器，`Base<T>()`、`Map<String, Int>()`、`Base by helper` 不再丢父类型）
│   ├── features-v2200.mjs # 19 项检查（v2.20.0：record 的组件读成访问器——`record R(int a, String b)` 的 `a()`、`b()` 从此出现在成员里，源码读器不再与 jar 读器互相报移除与新增；紧凑构造器与体里的语句不再冒充成员；注解类型的元素按接口一样隐式 public）
│   ├── features-v2210.mjs # 20 项检查（v2.21.0：带体的声明在开那个体的 `{` 处读作结束，体里的语句再也到不了成员读取器——`public Compact { validate(a); }` 不再冒出一个返回类型叫 `Compact {` 的方法；`NON_MEMBER_WORDS` 缩回四个类型关键字）
│   ├── features-v2220.mjs # 14 项检查（v2.22.0：class 文件读器记下 `ObjectMethods` 引导方法——record 的 `equals`/`hashCode`/`toString` 从此按字节码认、不按名字猜，作者手写的 `toString` 留下；顺手修掉 jar 里每个 record 都被报成普通 class 的比较错误）
│   ├── features-v2230.mjs # 31 项检查（v2.23.0：门面类按 fqn 合并——`@file:JvmName("Utils") @file:JvmMultifileClass` 的几个文件共享一个 JVM 类，此前读成几个同 fqn 的类型各带一半成员；顺带把「什么时候没有门面」钉住：`private`/`internal`/`typealias`/空文件）
│   ├── features-v2240.mjs # 16 项检查（v2.24.0：多文件类的合并顺序——`@file:JvmMultifileClass` 的几个文件按调用方给的顺序合并，同一份源码换个文件顺序读出不同的成员顺序、不同的 `relative`，两份文件声明同一签名时连答案都不同；现在按 `relative` 排序后再合并）
│   ├── features-v2250.mjs # 22 项检查（v2.25.0：返回列表的顺序——`extractApi()` 以前按「调用方列文件的顺序」排类型，同一份源码换个列法读出另一种排列；现在整份列表按每个类型来自的文件路径排，同一文件内仍是书写顺序）
│   ├── features-v2260.mjs # 20 项检查（v2.26.0：Kotlin 的 `internal` 两侧对得上——class 文件里它是 public 加 `$<module>` 后缀，源码侧却按 package 不发布，于是一对未改动的代码只要有一处 `internal` 就报新增成员；现在 Kotlin 类上名字含 `$` 的成员一律不报，`@PublishedApi internal` 反过来按 public 读，因为编译器把它按原名发出去）
│   ├── features-v2270.mjs # 28 项检查（v2.27.0：`typealias` 是类型的名字，不是类型——别名折行时收集器逐行读、参数表用 `[^<>]*` 切，于是带上界或折了行的别名漏收或参数丢失，类型停在别名名上（`take(Ref)` 而 jar 侧是 `take(String)`），一对未改动的代码就报成改了一个成员；现在按 `matchingAngle()` 配对读参数表、跨行累加到声明写完为止，`out T` / `T : Comparable<T>` / `where` 子句都读对，`Ref?` 里的空安全标记不挡查找；别名仍不产 `ApiType`，因为它不产任何 class 文件描述符）
│   ├── features-v2280.mjs # 41 项检查（v2.28.0：枚举常量区按括号走法读——旧的常量正则假设实参里没有括号，于是 `A(1 > 2 ? 1 : 0)`、`A(x -> x + 1)`、`A(Math.max(1, 2))`、`A(new String[]{"a"}[0])`、`@Deprecated A` 这些常量的整片都对不上，常量从答案里消失而 jar 侧一直报它；现在常量区按 `splitAtTopLevel` 切、体按 `topLevelIndexOf(piece, '{')` 找，`scan.ts` 多了只在深度零处回答字符下标的 `topLevelIndexOf()`）
│   ├── features-v2290.mjs # 23 项检查（v2.29.0：花括号另起一行也属于上面那条声明——`class C` 换行 `{` 曾被切成两条声明，成员落在没有主人可挂的位置，整类读成零成员而 jar 侧列着每一个成员；`declarationSpans()` 在换行处多一次向前看，下一个非空白字符是 `{` 就不结束，`:` 则只在已写出类型关键字时才把下一行拉进来，于是另起一行的父类型子句也不再丢）
│   ├── features-v2300.mjs # 28 项检查（v2.30.0：换行写出来的类型属于上面那条声明——`val x` 换行 `: Int` 曾被切成两条声明，成员保住名字与种类却把类型读成 `Any`，`fun f()` 换行写返回类型读成空；`nextBelongs` 的 `:` 分支从「类型头部」扩成「类型头部或成员头部」，`MEMBER_HEADER_SO_FAR` 认 `val` / `var` / `fun`，于是换行写与一行写读出同一个答案）
│   ├── features-v2310.mjs # 20 项检查（v2.31.0：`mask.ts` 与 `tokens.ts` 曾各写一份同样五种形状的词法、各 85 行，只靠一条测试对齐；读法收进新 `toolkit/spans.ts`，掩码与 token 都由 `scanSpans()` 驱动，570 个文本逐字段相同、吞吐 0.95–0.98×）
│   ├── features-v2320.mjs # 22 项检查（v2.32.0：一条路径上的两份文件按各自的来源文本区分先后，`orderBySource()` 与 `mergeFacades()` 不再只看 `relative`）
│   ├── features-v2340.mjs # 31 项检查（v2.34.0：缓存的载荷只到「反编译 + 反混淆」为止——`slim` 与 Gradle 脚手架每次自己跑，命中路径也跑 slim；`compressedSize` 与本地头偏移在读之前按文件长度与上限判，2 GiB 的声明给可读的 `E_JAR_INVALID` 而不是 RangeError；反编译器的版本进缓存键，升级 jar 不再命中上一版产出的源码）
│   ├── features-v300.mjs # 136 项检查（v3.1.0：26.1 工具链校准 + HAS_DEFAULT_VALUE 位；v3.0.0 契约层：七个工具共用一个信封 `toolVersion`/`tool`/`ok`/`mode`/`summary`/`findings`/`data`/`nextSteps`，SARIF 两种报告都吃且驱动名带工具名，`target`/`compareTarget`/`write` 的规范名与旧别名的迁移提示进报告的 notes，两个别名不同值与 `write` 冲突 `dryRun` 都报 `E_BAD_ARGUMENT`，七个入参 schema 的 JSON 字节上限 55 KB 与 `compareTarget`/`write` 的可发现性；模块一：`kotlin.Metadata` 的 7-bit + protobuf 解码、jar 侧的 `typealias` 条目与 `@file:JvmName` 空门面过滤、可空性收窄报 `API_NULLABILITY_NARROWED`；模块二：符号索引、`rename` 的 class/method/field 只在解析到这个声明的地方改写、`registry-graph` 跨文件认常量与跨类引用边；模块四：`neoforge 26.1` / `fabric 26.1` 目标与 `obfuscated` 标记、无混淆 era 的 preflight 判定与 `PIPELINE_NATIVE_UNOBFUSCATED`、`verifyBuild` 用本机 javac 只报解析器诊断）
│   ├── features-v2350.mjs # 34 项检查（v2.35.0：`type` 是依赖的权威字段——`type = "incompatible"` 的 Create 两条依赖曾读成 required，作者写的 `reason` 整条丢弃，GeckoLib 的 `geckoanimfix` 同样读反；现在 kind 由 `type` 决定（`discouraged` 与 `optional` 同归 optional），`reason` 进条目并按 80 字截断显示，格式未定义的 `type` 记一条 note 而不是静默当 required。mixin 配置曾按「文件名含 mixin」发现，Create 的两张数据包配方 `mud_by_mixing.json` 被当成配置解析并告警；现在要求 `mixin` / `mixins` 是 basename 的完整点分段，未声明的候选还要过内容形状闸门（有 `package` 或 `mixins`/`client`/`server` 字符串数组），Create 的配置数从 3 回到 1、警告从一串回到 0）
│   ├── features-v2330.mjs # 27 项检查（v2.33.0：映射表带着自己那段文本的摘要进缓存键——换一份类数相同的 `mappingsPath` 不再命中旧条目；resources 的大小上限从 `resources.ts` 导出给调用方，条目按 `uncompressedSize` 在读之前判；一份 `readAt` 收成一份，一次调用只解析一遍中央目录）
│   ├── maintenance.mjs    # 41 项边界与诊断检查
│   ├── v400-routing.mjs   # 78 项检查（v4.0.0 路由中间件：kind 路由、参数对齐、meta.redirectedFrom、源码目录 target 的 diff、changelog→diff 收敛别名）
│   ├── v400-workflow.mjs  # 31 项检查（v4.0.0 工作流引擎：autoProbe、声明式工作流、映射自动挂载；v4.2.0 补 forward target 透传与 unsupported 跳过）
│   ├── v400-features.mjs  # 36 项检查（v4.0.0：意图路由 routeIntent / action="route"、DAG 工作流 needs·when·onFailure·inputs、执行轨迹 trace、enableIntentRouting 与系统提示词引导、别名兼容政策）
│   ├── v400-resume.mjs    # 30 项检查（v4.1.0：pipeline 断点续跑、checkpoint 工作区查询、workflow findings 导出 SARIF 2.1.0）
│   ├── v410-convergence.mjs # 13 项检查（v4.1.0：uml→graph、constants→dataflow、规则方言、toolkit.api/junittest/packcheck 与 author.check 收窄）
│   ├── v420-obfuscation.mjs # 6 项检查（v4.2.0：混淆边界分数用 obfuscation-pipeline 二次校验，moderate 升为需映射、light 保持 clean；v4.2.1：autoProbe 透传 pipeline 摘要并防御性拷贝）
│   ├── v420-autoprobe.mjs # 7 项检查（v4.2.0：autoProbe 的 JAR 精确 mcVersion，以及 Gradle 单/多加载器工程的 loader 列表与 modId 聚合）
│   ├── v420-route.mjs   # 10 项检查（v4.2.0：action="route" 的反混淆/反编译推荐、短迁移目标排序与 target 前提检查）
│   ├── v421-fixes.mjs   # 4 项检查（v4.2.1：挂载映射时 decompile 默认改写成员引用、保留 remap=false Mixin 字符串、显式关闭与无映射不开启）
│   ├── v422-string-noise.mjs # 4 项检查（v4.2.2：shaded 库与零调用点解码 helper 降噪，pipeline 只统计有效解密器）
│   ├── v430-gradle-deps.mjs # 7 项检查（v4.3.0：多模块 Gradle、Kotlin/Groovy DSL、libs.versions.toml 与跨模块冲突降级）
│   ├── v440-mapping-chain.mjs # 10 项检查（v4.4.0：Fabric intermediary + yarn 链式映射改写类与成员名）
│   ├── v450-version-hints.mjs # 8 项检查（v4.5.0：Forge/NeoForge 加载器版本推导、粗下界提示与 MC_VERSION_COARSE）
│   ├── v460-polish.mjs    # 5 项检查（v4.6.0：Forge 发布线截止校验、MC_VERSION_COARSE 指引与 recommendation 联动）
│   ├── v470-multimodule-scan.mjs # 4 项检查（v4.7.0：多模块 projectSources 与 recipe-audit 扫描、单模块兼容守卫）
│   ├── v480-target-suggest.mjs # 6 项检查（v4.8.0：PIPELINE_FORWARD_TARGET_UNSUPPORTED 最近受支持目标推荐与可执行覆盖提示）
│   ├── v500-contract.mjs # 7 项检查（v5.0.0：移除 v3.x 参数别名、schema 瘦身与规范名路由/DAG 契约）
│   ├── load.mjs           # 25 项加载契约检查（模拟 Cordis ctx，含七工具注册）
│   └── fixtures/          # build-fixtures 生成的 demo-fabric / demo-forge / demo-quilt / demo-mixins(-b) / demo-deep.jar
```

v0.3.0 / v0.4.0 新增的核心模块（均在 `src/core/`，零运行时依赖）：

| 文件 | 作用 |
| --- | --- |
| `backends.ts` | 四个反编译器的解析、校验、命令行拼装（含各自限制） |
| `preflight.ts` | 预检扫描：zip 健康度、字节码版本、混淆/加固评估、风险清单 |
| `vanilla.ts` | 原版 jar 发现（版本目录、环境变量、常见安装路径） |
| `resources.ts` | 资源分类与安全解包（防路径穿越） |
| `diff.ts` / `preview.ts` | 行级 diff + HTML；Java 高亮 HTML |
| `task-cache.ts` / `audit.ts` | 任务缓存与 JSONL 合规审计 |
| `batch.ts` | 批量队列（状态落盘、暂停/取消、后台推进） |

v0.5.0 新增的核心模块（同样零运行时依赖）：

| 文件 | 作用 |
| --- | --- |
| `code-reader.ts` | 把 class 的 `Code` 属性完整读出来（指令字节、异常表、行号表、常量池解析视图） |
| `bytecode.ts` | 反汇编器：opcode 表 0x00–0xc9，`tableswitch`/`lookupswitch`/`wide`/`invokedynamic` 都支持，输出与 `javap -c` 同形 |
| `mixin-analysis.ts` | 读 mixins.json + `@Inject/@Redirect/@ModifyArg(s)/@ModifyVariable/@ModifyConstant/@Accessor/@Invoker/@Overwrite/@Shadow`，解析 `@At` 的注入点 |
| `strings.ts` | 常量池字符串聚合（去重、计数、按长度/可读性过滤） |
| `risks.ts` | 危险 API 规则表 + 严重度分级 |
| `signature.ts` | MANIFEST 分节摘要校验 + `keytool -printcert` 证书解析 |
| `gradle.ts` | 生成可导入 IDEA 的最小 Gradle 工程（按加载器给依赖坐标） |
| `graph.ts` | 继承/实现/调用/构造边 → Mermaid |
| `filters.ts` | glob → 正则，黑名单匹配（类路径与资源路径共用） |
| `changelog.ts` | jar 内 CHANGELOG 提取；没有时用两份 jar 的类集合 diff 生成摘要 |

v0.6.0 新增的撰写模块（`src/author/`，与 `src/core/` 逆向模块零耦合，零运行时依赖）：

| 文件 | 作用 |
| --- | --- |
| `targets.ts` | 目标矩阵九项：forge 1.20.1（Java 17）、neoforge 1.20.4（17）、1.20.6（21）、1.21.4（21）、1.21.1（21）、1.21.11（21）、fabric 1.20.1（17）、fabric 1.21.1（21）、fabric 1.21.4（21）；每项带 loader 版本、Gradle 插件（`forgegradle` / `userdev` / `moddev` / `loom`）、元数据文件、`RegistryObject`/`DeferredHolder`/`Registry.register` 与 `ResourceLocation` 的 API 形态 |
| `style.ts` | 从 `referenceDir` 的 `.java` 推断缩进（tab / 4 空格）与版权头，让新文件与既有工程同一风格 |
| `snippets.ts` | 10 类组件模板，按目标版本切换 API：`ResourceLocation`、注册持有者、配置 spec、事件总线包、1.21 单数标签目录 |
| `scaffold.ts` | 主类 + `ModRegistry` + `mods.toml`/`neoforge.mods.toml` + `build.gradle`/`settings.gradle`/`gradle.properties`/`.gitignore` + `docs/DEVELOPMENT.md`、`docs/REGISTRY.md` |
| `checker.ts` | 启发式检查：过期 API、错加载器的 import、缺失 import、括号不平衡、文件名/类名/包路径不一致、残留 `__MOD_ID__`、两个 toml 同时存在 |
| `run.ts` / `render.ts` / `schema.ts` / `index.ts` | 四模式分派与落盘、Markdown 报告、参数 Schema 与严格校验、注册 `author_mc_mod_code` |

v0.12.0 新增的模块（深度静态分析 + 工程化 + 断点续跑，仍零运行时依赖）：

| 文件 | 作用 |
| --- | --- |
| `audit/deep/ir.ts` | 指令级共享层：把反汇编器的字符串注释解析成结构化后继、栈效果、常量取用；**未建模即 `undefined`**，让六个深度模式统一「宁可忘记」 |
| `audit/deep/taint.ts` | 污点传播：source/sink/sanitizer 固定表 + 两遍扫描（先建方法返回摘要，再在调用点传播），输出链路 Mermaid 与 `validated`/`gaps` 计数 |
| `audit/deep/reach.ts` | 可达性与死代码：正向 BFS 求可达、反图 BFS 判出口，异常边只在受保护区可达时加入；另报 opaque predicate 与未引用 private 方法 |
| `audit/deep/flatten.ts` | 控制流平坦化还原：只认 `switch(state)` + case 内 `const → istore` 的 local dispatcher，还原 case 顺序；VM/解释器型只标记 |
| `audit/deep/implgraph.ts` | 实现关系图谱：jar 内接口/抽象类 + 外部超类型两段 subgraph，具体类缺抽象方法是 error |
| `audit/deep/rulesdsl.ts` | 字节码序列 DSL：`invoke/ldc/branch/new/field/load/store/any` 步骤 + `minGap..maxGap`，内置 4 条基线规则，规则可导出 |
| `audit/deep/encrypted.ts` | 加密常量识别：数组填充重放、异或键、Base64/hex 字面量、分段拼接，解出可打印文本才报，运行时键 → 未解决 |
| `forward/engineering/shared.ts` | 工程上下文（root / modId / 主包 / targets）+ 源码枚举 + 统一 finding 构造与 tier 收尾 |
| `forward/engineering/matrix.ts` | 构建矩阵：`settings.gradle.kts`、根/common/每平台 `build.gradle.kts`，版本号均带 `// TODO: pin` |
| `forward/engineering/ci.ts` | CI 流水线：GitHub Actions 与 GitLab CI 两套矩阵模板（setup-java / setup-gradle / 产物上传 / 缓存） |
| `forward/engineering/semver.ts` | SemVer：多来源版本声明交叉校验 + 改动足迹 → 推荐 bump（带证据 finding） |
| `forward/engineering/split.ts` | 子模块拆分：按包分组、扫 import 建模块依赖、环告警，生成子模块脚本与搬迁顺序 |
| `forward/engineering/apisurface.ts` | 轻量 Java/Kotlin 公开面解析器（行 + 花括号深度）：跨行签名、enum 常量、Kotlin 注解与 @JvmStatic 桥接、表达式体返回类型、typealias 解析（同包与跨包按 `import` 跟随）、顶层声明按文件门面类读取、`when`/`if` 全分支同型推断、扩展函数接收者作为第一个参数、声明类型参数算未知、泛型参数保留（`List<String>` 不再落到 `List`）、数组按形状比较（`ByteArray`/`byte[]`、`Array<String>`/`String[]`、`IntArray`/`int[]`、vararg）、完全限定别名与参数内递归、空安全标记与多余括号在读到时归一、值类记录底层类型并按值传递位置折叠（泛型参数 / 数组 / 函数类型保持装箱）、属性按它编译出的访问器读取（`val Block.id` 即 `getId(Block)`，`var` 还有 `setLabel`；类内 `val count` 即 `getCount()`，只有 `const val`/`@JvmField` 留字段；顶层落到门面类的静态方法上）、注解带 use-site target 与第一个字符串字面量（`@JvmName` 改方法名，`@get:` / `@set:` 分别改 getter 与 setter）、`valueClassUnderlyings` 底层类型表、`matchMember`/`ambiguousFallbacks` 跨语言成员匹配、`comparableType`/`typesDiffer` 类型归一；api-compat / semver / mkdocs 共用，边界写进 §10 |
| `forward/engineering/apicompat.ts` | API 兼容检查：类型/成员/返回类型/可见性/新增抽象方法七类破坏 + markdown 报告 |
| `forward/engineering/mkdocs.ts` | Javadoc → MkDocs：每公开类型一页、按包分组 nav、缺注释清单 |
| `forward/engineering/refactor.ts` | 审计 → 重构补丁：按类名定位源文件，只生成插入 `// TODO(refactor)` 的 unified diff（不假装改逻辑） |
| `forward/engineering/compat.ts` | 跨平台预检：10 条规则（loader import 泄漏、`new ResourceLocation`、加载上下文、pattern switch…）逐行匹配并折算到每个 target |
| `common/tiers.ts` | 报告三层导出：在同一份 `ModuleReport` 上裁剪并把**全量计数**写回，`writeTierFiles` 落三份文件 |
| `core/checkpoint.ts` | 断点续跑状态：`openCheckpoint` 按 `mode + target` 判可复用，每 20 条 `mark` 落盘，`list/clear` 供 workspace 模式查询 |

## 3. 外部依赖

### 3.1 Java（必需，仅 `decompile` 模式）

- 版本：**JDK 17 及以上**。Vineflower 1.12.0 自身要求 Java 17+；本机实测 Java 25 可用。
- 只需要 `java` 可执行文件；`javac`/`jar` 仅测试脚本造 fixture 时才用。
- 探测顺序：`javaPath` 参数 → 插件配置 `javaPath` → `JAVA_HOME/bin/java(.exe)` → `PATH` 中的 `java`。会真实执行 `java -version` 解析主版本号，`< 17` 报 `E_JAVA_TOO_OLD`。

### 3.2 Vineflower 1.12.0（必需，仅 `decompile` 模式）

| 来源 | 地址 |
| --- | --- |
| Maven Central（推荐） | <https://repo1.maven.org/maven2/org/vineflower/vineflower/1.12.0/vineflower-1.12.0.jar> |
| GitHub Releases（备选） | <https://github.com/Vineflower/vineflower/releases/download/1.12.0/vineflower-1.12.0.jar> |

- 大小约 1,633,863 字节（1.6 MB）。仓库内已放好一份：`vendor/vineflower.jar`，**开箱即用**。
- 自行下载：

```bash
# Linux / macOS
mkdir -p vendor && curl -L -o vendor/vineflower.jar \
  https://repo1.maven.org/maven2/org/vineflower/vineflower/1.12.0/vineflower-1.12.0.jar

# Windows PowerShell
New-Item -ItemType Directory -Force vendor | Out-Null
Invoke-WebRequest -Uri "https://repo1.maven.org/maven2/org/vineflower/vineflower/1.12.0/vineflower-1.12.0.jar" -OutFile "vendor\vineflower.jar"
```

- 探测顺序：`vineflowerPath` 参数 → 插件配置 `vineflowerPath` → 环境变量 `DSH_VINEFLOWER_JAR` → `VINEFLOWER_JAR` → `<插件目录>/vendor/vineflower.jar` → `<插件目录>/vineflower.jar` → `<会话工作目录>/vineflower.jar` → `~/.dsh/tools/vineflower.jar`。

### 3.2b 其他三个反编译器（可选）

四个 jar 都已放在 `vendor/`，`decompiler` 不写时 `auto` 默认用 Vineflower。

| 后端 | 版本 | 下载 | 主类 | 注意 |
| --- | --- | --- | --- | --- |
| Vineflower（默认） | 1.12.0 | Maven Central 如上 | `org.jetbrains.java.decompiler.main.decompiler.ConsoleDecompiler` | 支持 `only`/`extraLibs`，体验最好 |
| Fernflower | 2.5.0.Final | `https://repo1.maven.org/maven2/org/jboss/windup/decompiler/fernflower/fernflower/2.5.0.Final/fernflower-2.5.0.Final.jar` | 同上 | **忽略 `only`**；输出是一个 `<输入名>.jar`，本插件会自动解包 |
| CFR | 0.152 | `https://repo1.maven.org/maven2/org/benf/cfr/0.152/cfr-0.152.jar` | `org.benf.cfr.reader.Main` | 不支持只反编译某些类；会附带资源文件 |
| Procyon | 0.6.0 | `https://github.com/mstrobel/procyon/releases/download/v0.6.0/procyon-decompiler-0.6.0.jar` | `com.strobel.decompiler.DecompilerDriver` | 无 `only`，无额外类路径 |

三个 jar 的 MANIFEST 都没有 `Main-Class`，所以插件统一用 `java -cp <jar> <主类>` 调用（Vineflower 有 `Main-Class`，用 `-jar`）。
探测顺序：`decompilerPath` 参数（写 `decompiler` 时有效）→ 配置项（`vineflowerPath`/`fernflowerPath`/`cfrPath`/`procyonPath`）→ 环境变量 `DSH_<KIND>_JAR`/`<KIND>_JAR` → `<插件目录>/vendor/<name>.jar` → 会话工作目录 → `~/.dsh/tools/`。
显式指定 `decompiler` 但对应 jar 不存在时**直接失败**（`E_DECOMPILER_MISSING`），不会偷偷换一个反编译器。
- 校验：文件 ≥ 200 KB、能当 ZIP 打开、含 `org/jetbrains/java/decompiler/main/decompiler/ConsoleDecompiler.class`；读 `META-INF/MANIFEST.MF` 的 `Implementation-Version` 作为版本号。伪造/损坏会报 `E_VINEFLOWER_INVALID`。
- `vineflowerPath` 是**权威路径**：你显式指错了，不会静默回退到 vendor 版本，而是直接报错。

### 3.3 Node / 包管理器（构建期）

- Node **≥ 22**（`package.json` 的 `engines`；本机实测 v26.10.0）。
- 只在构建/测试期需要 TypeScript：`npm i` 或 `pnpm i`（devDeps：`typescript@5.7.3`、`@types/node`）。
- 运行期插件本身不依赖这些包，peer 依赖 `@deepseek-ai/schemastery` / `cordis` / `@deepseek-ai/dsh-tools` 由 DSH profile 提供。

## 4. 构建与测试

```bash
cd D:/works/dsh-mc-decompiler
npm install          # 装 typescript + @types/node
npm run build        # tsc -p tsconfig.json  → lib/
npm run typecheck    # 只做类型检查
npm run fixtures     # 用 JDK 现造 test/fixtures/*.jar（需要 javac + jar）
npm run smoke        # 37 项端到端检查（真跑 Vineflower，约 1 秒）
node test/features.mjs            # 92 项功能检查
node test/features-advanced.mjs   # 70 项（预检/资源/四后端/缓存/diff/预览/批处理/审计）
node test/features-v4.mjs         # 42 项（加密拦截/依赖/UML/元数据/打包/历史/精简）
node test/features-v5.mjs         # 48 项（mixin/字节码/字符串/风险/签名/Gradle/图/黑名单/changelog）
node test/features-v6.mjs         # 28 项（撰写模块：脚手架/10 组件/版本差异/检查/文档/开关/版本矩阵）
node test/features-v7.mjs         # 32 项（工具集：迁移/拆分合并/JUnit/日志/资产/材质/API/格式化/toml/changelog/预检/依赖图）
node test/features-v8.mjs         # 29 项（改名/文案审计/包架构）
node test/features-v9.mjs         # 41 项（审计/正向开发/双向联动/接线）
node test/features-v10.mjs        # 31 项（CFG/定位/常量/调用链/Mixin 冲突/注册表图/配置漂移/版本对比）
node test/features-v11.mjs        # 41 项（数据流/混淆流水线/Mixin 链路/解释器/架构图/语义规则/五正向/双 bridge/工作区）
node test/features-v12.mjs        # 50 项（深度静态分析六模式/工程化八模式/两开关/断点续跑/三层导出/五 workspace）
node test/regressions-v100.mjs    # 47 项回归（常量池/字符串启发式/谓词/取消/JiJ 提示）
node test/regressions-v110.mjs    # 14 项回归（踩过的坑逐条钉住，见 procedures/）
node test/features-v110.mjs       # 46 项（JiJ 两侧+缓存/refmap 跨 jar 合并/mixin-trace 跨 jar 追踪含 partner 侧钩子/recipe-audit+vanilla 快照七类/标签条目/药水效果 id/日志轮转/批处理 recover/版权提示/vendor 清单）
node test/features-v170.mjs       # 14 项（v1.7.0：跨行签名+enum/Kotlin 解析与 registry·drift/kotlin/license-audit 三口径/workspace 流水线/refactor autofix）
node test/features-v180.mjs       # 37 项（v1.8.0：Kotlin 注解与 @JvmStatic 桥接/表达式体返回类型/typealias/Java↔Kotlin 类型归一）
node test/features-v190.mjs       # 39 项（v1.9.0：顶层声明与文件门面类/@file:JvmName/跨文件 typealias 按包隔离/when·if 全分支同型）
node test/features-v1100.mjs      # 27 项（v1.10.0：扩展函数接收者作为第一个参数/声明类型参数算未知/跨语言成员匹配与重载不合并）
node test/features-v1110.mjs      # 39 项（v1.11.0：泛型参数不再拍平/装箱与 raw·通配符按等价比较/typealias 参数替换）
node test/features-v1120.mjs      # 25 项（v1.12.0：跨包 typealias 按 import 跟随/解析顺序与歧义/作用域传递）
node test/features-v1130.mjs      # 26 项（v1.13.0：数组按形状比较到 Array<元素>/基础类型数组与装箱数组不合并/vararg 即数组）
node test/features-v1140.mjs      # 26 项（v1.14.0：完全限定写法解析 typealias/限定符只看那个包/泛型参数内也跟随）
node test/features-v1150.mjs      # 34 项（v1.15.0：空安全标记在读到时丢掉/可空函数类型连着括号一起剥/只改空安全不报差异）
node test/features-v1160.mjs      # 31 项（v1.16.0：星投影与通配符都读成 ?/函数类型里带泛型不再被截断/别名在函数类型里跟随）
node test/features-v1170.mjs      # 37 项（v1.17.0：值类按底层类型比较/装箱位置保持类名/同名不同底层不折/换底层仍报）
node test/features-v1180.mjs      # 35 项（v1.18.0：扩展属性按访问器读取/接收者作第一参数/is 前缀/getter 与扩展属性同签名）
node test/features-v1190.mjs      # 29 项（v1.19.0：@JvmName 与 @get: / @set: 决定 Java 链接名/单行花括号体作用域/改名不报移除）
node test/features-v1200.mjs      # 32 项（v1.20.0：const val 的值 / @JvmOverloads 入口点 / $default 桥不算表面）
node test/features-v200.mjs       # 30 项（v2.0.0：jar 作旧侧 / SARIF / fix-loop / fabric 与 neoforge 1.21.4）
node test/features-v210.mjs       # 43 项（v2.1.0：泛型变型与上下界 / out·in 就是 ? extends·? super / 数组丢投影）
node test/features-v220.mjs       # 17 项（v2.2.0：类内属性读成 getX()·setX() / const 与 @JvmField 保持字段）
node test/features-v230.mjs       # 21 项（v2.3.0：值类装箱表 / jar 里 take-<hash> 认回 take / 两个值类重载仍报）
node test/features-v240.mjs       # 32 项（v2.4.0：(A) -> B 归一成 FunctionN / 接收者是第一参数 / suspend 多一个 Continuation）
node test/features-v250.mjs       # 34 项（v2.5.0：函数类型里的值类是装箱的 / 底层链与泛型上界 / 构造器属性是 getX()）
node test/features-v260.mjs       # 19 项（v2.6.0：MIT OR Apache-2.0 取最宽松臂 / GPL+Classpath Exception / CC-BY-NC）
node test/features-v270.mjs       # 30 项（v2.7.0：MIT AND All Rights Reserved 是冲突 / GPL-2.0-only 对 GPL-3.0 是冲突 / GPL-2.0-or-later 是 ok）
node test/features-v280.mjs       # 20 项（v2.8.0：GPL-2.0 WITH Classpath-exception-2.0 不再是冲突 / LLVM 例外对 Apache 是 ok / 认不出的例外只报 review）
node test/features-v290.mjs       # 18 项（v2.9.0：GCC-exception-3.1 等三条降到 weak 且理由说「覆盖工具产出」/ Bison-exception 归一成 Bison-exception-2.2 / classpath 仍说「覆盖链接」）
node test/features-v2100.mjs      # 31 项（v2.10.0：LicenseRef-gpl-3.0 不再读成 GPL-3.0 / LicenseRef-proprietary 仍是闭源硬报但理由承认是按名字 / 报告与 data 保留作者写的名字）
node test/features-v2110.mjs      # 15 项（v2.11.0：跨行 raw string 里的孤立花括号不再吞掉后面的声明 / Java text block 同理 / 普通代码的掩码与旧的逐行实现逐字相同）
node test/features-v2120.mjs      # 18 项（v2.12.0：token 流，只说「这是什么」不说「这意味什么」/ 无损与坐标 / 与掩码同一套分类 / 语料 554 文件全对）
node test/features-v2130.mjs      # 24 项（v2.13.0：注解按 token 扫描、单行体按花括号读成员，Kotlin 与 Java 双端 / 守卫钉住仍不支持的形状）
node test/features-v2140.mjs      # 19 项（v2.14.0：Kotlin 读器按声明递归，嵌套类型与跨行声明都读得出；行扫描本来读对的形状由 7 条守卫钉住）
node test/features-v2150.mjs      # 19 项（v2.15.0：Java 读器同形状改造，`joinSignature`/`countBraces`/按行读成员全部退休；字段与方法靠「`=` 在 `(` 之前」分开，enum 常量带体也读得出）
node test/features-v2160.mjs      # 26 项（v2.16.0：一个括号原语——`scan.ts` 的 `matchingIndex`/`braceDelta`/`splitAtTopLevel`，四份手写扫描退休；`branchtests` 里字面量 `}` 截断方法体的缺陷已修）
node test/features-v2170.mjs      # 43 项（v2.17.0：括号原语第二批——`blockBody`/`braceBalance`/`splitAtTopLevelMatch`，`bridge/` 两份漏掉的 `sliceBody` 收进，`license.ts` 与 `checker.ts` 的两处纯去重；`semantic-diff` 把字面量改动判回 `identical`，`extract-logic` 不再复制碰平台类型的方法）
node test/features-v2180.mjs      # 27 项（v2.18.0：`splitAtTopLevel` 的 `angles` 开关与掩码，`apisurface.ts` 十六个调用点收进；`implements Runnable, Comparable<Wide>` 三个父类型都读得出，`fun <T : Comparable<T>> maxOf` 不再被丢掉）
node test/features-v2190.mjs      # 23 项（v2.19.0：父类型子句边界交给 token 流——Java 头部的类型参数表与 record 组件表按配对跳过，两个关键字只在角度深度零匹配；Kotlin 头部的类型参数与主构造器按配对跳过，父类型列表改用带尖括号的切分，`Base<T>()` 与 `Map<String, Int>()` 与 `Base by helper` 都读得出）
node test/features-v2200.mjs      # 19 项（v2.20.0：record 组件即访问器，`record R(int a, String b)` 的 `a()`/`b()` 进 members；紧凑构造器不是成员，体里的 `if (…)` 不再读成叫 `if` 的方法；注解类型的元素隐式 public；编译器写的 equals/hashCode/toString 仍不补，作为已知差额写进限制）
node test/features-v2210.mjs      # 20 项（v2.21.0：带体的声明在开那个体的 `{` 处结束，体里的语句到不了成员读取器——`validate(a);`、`new Object();`、`try { … }` 里的调用都不再发明成员；匿名类字段、lambda 字段、数组初始化仍按 `;` 走，仍是字段；`NON_MEMBER_WORDS` 回到 `class`/`interface`/`enum`/`record` 四个词）
node test/features-v2220.mjs      # 14 项（v2.22.0：class 文件读器从引导方法表认「编译器写的方法」——`invokedynamic` 绑在 `ObjectMethods.bootstrap` 上的记名，作者手写的 `toString` 不记；解码 `Code` 时 `tableswitch`/`lookupswitch` 按对齐跳过跳转表，没建模的 opcode 停止扫描）
node test/features-v2230.mjs      # 31 项（v2.23.0：顶层声明落在文件门面上、没有门面的六种文件、曾被自引用上界吃掉的泛型头、门面名字的来源、多文件共享一个门面时合并成一个类型、门面与 jar 侧同形）
node test/features-v2240.mjs      # 16 项（v2.24.0：合并结果与文件顺序无关——两个文件的两种顺序、三个文件的六种顺序都只得到一种结果；合并后的类型自称的 `relative` 是路径最靠前的那个文件；成员按路径排序而不是到达顺序；两份文件声明同一签名时答案不再随顺序翻；单个门面逐字不变；位置仍跟着规范文件在输入里的位置）
node test/features-v2250.mjs      # 22 项（v2.25.0：列表顺序是源码集合的函数——四个文件的 24 种列法只得到一种答案、门面落在它自己那个文件的路径位置上、一个文件里仍按书写顺序、`src/main/java` 排在 `src/main/kotlin` 前、成员顺序与行号不受影响）
node test/features-v2260.mjs      # 20 项（v2.26.0：`$` 名不是成员——`$<module>` 内部名、Compose 的 `$stable` 与 `$lambda$1`、`$delegate` 全不报；`@PublishedApi internal` 两侧都报原名；空门面类不报；Java 类上含 `$` 的成员照旧报）
node test/features-v2270.mjs      # 28 项（v2.27.0：别名的两种漏收——折行的别名与带界参数的别名——都把类型停在 `Ref` 上；改写后参数表按尖括号配对、声明跨行读完、`where` 子句剥掉、`Ref?` 仍找得到别名，五个位置（参数 / 返回 / 属性 / 父类型 / 泛型实参）与写开的类型逐字相同；别名本身仍不产类型）
node test/features-v2280.mjs      # 41 项（v2.28.0：常量区是括号走法——实参里的 `>`、`<`、`->`、嵌套括号、菱形、数组初始化器、注解都不再吃掉常量；带体的常量与 Kotlin 的多行常量区读得出；Kotlin 枚举里没写 `;` 时不再是「整段常量表」而是按体内首个顶层 `;` 切开，表达式体的方法不再被吃；`topLevelIndexOf()` 自己的九种边界）
node test/features-v2290.mjs      # 23 项（v2.29.0：Allman 花括号与换行父类型子句——class / object / interface / enum / data class 五种头部、`:` 另起一行、构造器·父类型·体三行分开、嵌套仍是嵌套、同行花括号与 Allman 字段方法不变、向前看不吞掉后面的属性与类型）
node test/features-v2300.mjs      # 28 项（v2.30.0：换行写出来的类型属于上面那条声明——一行与换行五组对照逐字相同、五种属性头部（getter / setter / lateinit / override / 两个连写）、向前看不凭空造类型、相邻形状不变）
node test/features-v2310.mjs      # 20 项（v2.31.0：一份词法三个问题——五种形状各归其位、两层读同一份词法、554 个语料文件答案不变、`scan.ts` 仍只认掩码且与 `tokens.ts` 互不 import）
node test/features-v2320.mjs      # 22 项（v2.32.0：一条路径两条声明、一个名字两批成员、两个门面、Java 与 Kotlin 抢同一路径）
node test/features-v2340.mjs      # 31 项（v2.34.0：`gradle: true` 那一跑之后 `gradle: false` 不再拿到 `build.gradle`、`slim: true` 命中时确实跑过一次 slim 且它删掉的文件在 `slim: false` 那一跑里还在、声明 2 GiB 压缩尺寸的条目给 `E_JAR_INVALID` 而不是崩溃、头偏移越过文件尾与载荷越界各有自己的消息、两个 vineflower 构建的键不同）
node test/features-v300.mjs       # 136 项（v3.1.0：26.1 工具链校准 + HAS_DEFAULT_VALUE 位；v3.0.0 四批：契约层、`kotlin.Metadata`、符号索引、26.1 与 `verifyBuild`；v3.0.0 契约层：七个工具共用一个信封 `toolVersion`/`tool`/`ok`/`mode`/`summary`/`findings`/`data`/`nextSteps`、SARIF 两种报告都吃且驱动名带工具名、`target` 与 `compareTarget` 与 `write` 的规范名与旧别名迁移提示、两个别名不同值报错、`write` 与 `dryRun` 相反也报错、七个入参 schema 的 JSON 字节上限与 `compareTarget`/`write` 的可发现性、`kotlin.Metadata` 解码与 typealias·可空性接入、符号索引与作用域化改名、跨文件注册边、26.1 目标与无混淆判定、`verifyBuild` 的语法诊断）
node test/features-v2350.mjs      # 34 项（v2.35.0：`incompatible` 不再报成 required 且 `reason` 跟着回来、`discouraged` 归 optional、未知 `type` 有 note、`mud_by_mixing.json` 这类配方不再当 mixin 配置、真未声明的配置仍告警仍解析、名字判定十个形状（`mixins.json` / `mixins.dev.json` / `foo.mixins.client.json` / `mixing.json` / `MixinHelper.java` / `*.class`）各归其位、pipeline 把「没有活跃 workspace」与「`name` 指名的那个不在库里」分开说、活跃时概览真写进 `reports/`）
node test/features-v2330.mjs      # 27 项（v2.33.0：类数相同的两份映射不再共用一个缓存键、同一份文本换路径仍命中、17 MiB 的条目按 32 MiB 上限提取、声明的尺寸在读之前判、读后仍兜一次、同一个归档借两次是同一个、关池后借抛错）
node test/maintenance.mjs         # 41 项边界与诊断检查
node test/v400-routing.mjs        # 78 项路由中间件检查
node test/v400-workflow.mjs       # 31 项工作流引擎检查
node test/v400-features.mjs       # 36 项（v4.0.0：意图路由 / DAG 工作流 / 执行轨迹 / 配置开关与提示词引导）
node test/v400-resume.mjs         # 30 项（v4.1.0：pipeline checkpoint/resume + SARIF 导出）
node test/v410-convergence.mjs    # 13 项（v4.1.0：剩余 absorb/narrow 处置落地）
node test/v420-obfuscation.mjs    # 6 项（v4.2.0：混淆边界分数二次校验，moderate 需映射、light 保持 clean；v4.2.1：autoProbe pipeline 摘要）
node test/v420-autoprobe.mjs      # 7 项（v4.2.0：JAR 精确 mcVersion 与 Gradle 单/多加载器 autoProbe 元数据）
node test/v420-route.mjs          # 10 项（v4.2.0：route 意图推荐打分与前提检查，中英文用例）
node test/v421-fixes.mjs          # 4 项（v4.2.1：decompileStage 默认内容改写、remap=false Mixin 字符串保留、显式关闭与无映射不开启）
node test/v422-string-noise.mjs   # 4 项（v4.2.2：shaded 库 / 未使用解码 helper 降噪，pipeline 不误加 string-encryption 层）
node test/v430-gradle-deps.mjs    # 7 项（v4.3.0：多模块 Gradle + Kotlin/Groovy DSL + libs.versions.toml）
node test/v440-mapping-chain.mjs  # 10 项（v4.4.0：Fabric 链式映射类与成员改写）
node test/v450-version-hints.mjs  # 8 项（v4.5.0：加载器版本推导与 MC_VERSION_COARSE）
node test/v460-polish.mjs         # 5 项（v4.6.0：Forge 发布线、MC_VERSION_COARSE 文案与 recommendation 联动）
node test/v470-multimodule-scan.mjs # 4 项（v4.7.0：多模块 projectSources、cross-platform-precheck 与 recipe-audit 扫描）
node test/v480-target-suggest.mjs # 6 项（v4.8.0：最近受支持目标推荐、未知/空版本候选与 migration-check 跳过建议）
node test/v500-contract.mjs      # 7 项（v5.0.0：7 个 schema 移除旧别名/体积下降、规范名与路由/DAG 端到端）
node test/load.mjs                # 25 项加载契约检查（模拟 Cordis ctx，含七工具注册）
npm test             # 以上全部，共 2452 项检查
本机实测结果：**2452 checks, 0 failed**（37 + 92 + 70 + 42 + 48 + 28 + 32 + 29 + 41 + 31 + 41 + 50 + 46 + 14 + 37 + 39 + 27 + 39 + 25 + 26 + 26 + 34 + 31 + 37 + 35 + 29 + 32 + 30 + 43 + 17 + 21 + 32 + 34 + 19 + 30 + 20 + 18 + 31 + 15 + 18 + 24 + 19 + 19 + 26 + 43 + 27 + 23 + 19 + 20 + 14 + 31 + 16 + 22 + 20 + 28 + 41 + 23 + 28 + 20 + 22 + 27 + 31 + 34 + 136 + 14 + 47 + 41 + 78 + 31 + 36 + 30 + 13 + 6 + 7 + 10 + 4 + 4 + 7 + 10 + 8 + 5 + 4 + 6 + 7 + 25；`features-v110` 是 v1.1.0 新增、v1.2.0 补齐到 36 项、v1.3.0 到 38 项、v1.4.0 到 40 项、v1.5.0 到 44 项、v1.6.0 到 46 项；`features-v170` 是 v1.7.0 新增的 14 项、`features-v180` 是 v1.8.0 新增的 37 项（Kotlin 注解与 @JvmStatic 桥接、表达式体返回类型、typealias、Java↔Kotlin 类型归一）、`features-v190` 是 v1.9.0 新增的 39 项（顶层声明与文件门面类、`@file:JvmName`、跨文件 typealias 按包隔离、when·if 全分支同型）、`features-v1100` 是 v1.10.0 新增的 27 项（扩展函数接收者、声明类型参数、跨语言成员匹配）、`features-v1110` 是 v1.11.0 新增的 39 项（泛型参数不再拍平、装箱与 raw·通配符等价、typealias 参数替换）、`features-v1120` 是 v1.12.0 新增的 25 项（跨包 typealias 按 import 跟随、解析顺序与歧义、作用域传递）、`features-v1130` 是 v1.13.0 新增的 26 项（数组按形状比较、基础类型数组与装箱数组不合并、vararg 即数组）、`features-v1140` 是 v1.14.0 新增的 26 项（完全限定写法解析 typealias、限定符只看那个包、泛型参数内也跟随）、`features-v1150` 是 v1.15.0 新增的 34 项（空安全标记在读到时丢掉、可空函数类型连着括号一起剥、只改空安全不报差异），`features-v1160` 是 v1.16.0 新增的 31 项（星投影与 Java 通配符都读成 `?`、函数类型里带泛型不再被截断），`features-v1170` 是 v1.17.0 新增的 37 项（值类按底层类型比较、泛型参数与数组与函数类型里保持装箱、同名不同底层不折、换底层仍报），`features-v1180` 是 v1.18.0 新增的 35 项（扩展属性按访问器读取、接收者作第一参数、getter 与 setter 命名与 is 前缀、Java getter 与扩展属性同签名）、`features-v1190` 是 v1.19.0 新增的 29 项（`@JvmName` 与 `@get:` / `@set:` 决定 Java 调用方链接的名字、单行花括号体后的作用域、改名不报成移除），`features-v1200` 是 v1.20.0 新增的 32 项（`const val` 的字面量值被记下并在变化时单列、`@JvmOverloads` 每个尾部默认值产出一 个 Java 入口点、合成 `$default` 桥不属于表面），`features-v200` 是 v2.0.0 新增的 30 项（编译 jar 可以当 `compareTarget` 的旧侧、SARIF 2.1.0 导出、fix-loop 端到端补丁、fabric 与 neoforge 1.21.4 的 scaffold·build-matrix·check）、`features-v210` 是 v2.1.0 新增的 43 项（变型按它编译到的上界比较、方向反转与换界报出、投影对普通类型不报、数组丢投影、jar 侧 `+`/`-` 读回上界）、`features-v220` 是 v2.2.0 新增的 17 项（类内属性读成访问器、`const` 与 `@JvmField` 保持字段、顶层属性落在文件门面类上、空安全与值类折叠仍在访问器上成立），`features-v230` 是 v2.3.0 新增的 21 项（值类在泛型实参·数组元素·可空·函数类型里保持装箱、按值的位置才折成底层类型、jar 里 `take-<hashcode>` 认回 `take`、两个同底层值类重载仍不猜），`features-v240` 是 v2.4.0 新增的 32 项（函数类型归一成 `FunctionN`、接收者是第一个类型实参、`suspend` 多一个 `Continuation<? super R>` 且结果槽是 `Object`、改接收者与改 suspend 从此报出、源码对自己 jar 全形状 0 报），`features-v250` 是 v2.5.0 新增的 34 项（值类在函数类型·泛型实参·数组·可空里保持装箱、底层链跟随到底、泛型底层按上界擦除·无界用 `Object`、构造器属性读成访问器、源码对自己 jar 0 报），`features-v260` 是 v2.6.0 新增的 19 项（`MIT OR Apache-2.0` 这类声明按「可任选一臂」处理、取最宽松那一臂判传染性、GPL + Classpath Exception 自成 weak 一族、CC-BY-NC 一档 `noncommercial` 且只报 warning、许可文本里也能认出这两族），`features-v270` 是 v2.7.0 新增的 30 项（声明按 SPDX 表达式求值：`AND` 各臂取最严、`OR` 取最宽松、`AND` 比 `OR` 更紧、括号只在需要时补；`-only` 与 `-or-later` 的版本轴决定能不能与 GPL-3.0 组合；认不出的臂让整条声明变 `unknown` 而不是被悄悄丢掉；`MIT/Apache-2.0` 与 `and/or` 仍走斜杠简写），`features-v280` 是 v2.8.0 新增的 20 项（`WITH` 进入语法：`GPL-2.0 WITH Classpath-exception-2.0` 不再读成 plain strong copyleft；三个例外只把传染档位往下挪、不替换许可证本身；例外只能挂单个许可证，挂在合取或整组上只报 `review`；认不出或挂错许可证的例外保持原档位并请人读条款），`features-v290` 是 v2.9.0 新增的 18 项（GCC-exception-3.1 / Autoconf-exception-3.0 / Bison-exception 三条是**工具产出**例外而不是链接例外，所以理由句必须说「覆盖工具生成或随附的东西」而不能说 covers linking；例外名归一到规则里的写法，作者写 `Bison-exception` 或被写成散文的 `GCC Runtime Library Exception` 都落到同一名字），`features-v2100` 是 v2.10.0 新增的 31 项（`LicenseRef-<idstring>` 只认规范允许的字母数字点横线，所以 `LicenseRef-` 与带空格的**不是**引用；命中后不再让前缀规则在 idstring 上开火，`LicenseRef-gpl-3.0` 不再是 GPL-3.0；报告与 `report.data` 保留作者写的原名可回查；只有 `proprietary` / `proprietary-license` / `arr` / `all-rights-reserved` 四个确切 idstring 仍按约定读成闭源，理由写明是按名字读的），`features-v2110` 是 v2.11.0 新增的 15 项（词法改成整文件一次扫：Kotlin raw string 与 Java text block 都是跨行字面量，里面的孤立 `{` 曾让后面的声明消失、孤立 `}` 曾把成员搬到文件门面类上，现在都被抹平；掩码逐字符等长、行数不变，所以行号与 `indexOf`/`slice`/`fromColumn` 一律不动；嵌套块注释按 Kotlin 规则处理，Java 仍按第一个 `*/` 结束），`features-v2130` 是 v2.13.0 新增的 24 项（注解的边界从「第一个 `)`」改成按 token 数括号，所以 `@JvmName("a)b")` 给出 `a)b` 而不是落回原名；类型的边界从「行尾」改成花括号，声明行上开合的体也读出成员，单行 `enum`/`object`/`interface` 一并收；同一形状在 Java 读器里也补了，并修掉一个更深的老缺陷——一行开合的类型把 `bodyDepth` 记成花括号之后的深度，于是永不弹栈、后面的类型被塞进它），`features-v2140` 是 v2.14.0 新增的 19 项（Kotlin 侧从行扫描改成声明级递归：先答「这个声明到哪结束」再分类，`class Outer { class Inner }` 里的 `Inner` 从此是独立类型、`val label = when (…) { … }` 与跨四行的签名与跨三行的类头都读得出、通配 `import` 不再吞掉紧随的类；行扫描本来读对的 7 个形状由守卫钉住，回归基线的 421 组源码集合从 596 个类型变成 614 个而既有成员一个没变），`features-v2150` 是 v2.15.0 新增的 19 项（Java 侧也改成声明级递归：声明结束在括号外的 `;` 或关掉自己那个体的 `}`，开在下一行的 `{`、跨三行的签名、一行里的两个方法都读得出；`(` 之前出现 `=` 就是初始化器而不是参数表，所以 `List<String> NAMES = List.of(…)` 与匿名类字段都仍是字段；enum 常量区结束在体内第一个 `;`，常量可以带参数与体；回归基线 421 组源码集合一行都没变，这一版改的是读法不是答案），`features-v2160` 是 v2.16.0 新增的 26 项（四个模块各写了一遍「数括号」，而各自对「括号」的定义不同：`branchtests` 直接在原文上数，方法体里一个 `}` 就让该方法整个消失；`rename.ts` 一个文件里带了两份「跳注释、跳引号」；`mixin-analysis` 自己走括号切逗号；`javasource` 按行数。现在统一收进 `scan.ts`——先掩码再计数，掩码与原文等长，所以掩码里的下标就是原文里的下标），`features-v2170` 是 v2.17.0 新增的 43 项（v2.16.0 说收掉了四份手写扫描，可 `bridge/` 里还留着两份一模一样的 `sliceBody()`，都在原文上数花括号：`semantic-diff` 于是把一个字的字面量改动报成「整个方法体被删除」、新加一行 `// }` 让方法消失；`extract-logic` 在字面量处截断 body，看不见下面的平台类型，把碰 `net.minecraft.*` 的方法判成纯方法复制进模板。`scan.ts` 补 `blockBody`/`blockBodyMasked`/`braceBalance`/`splitAtTopLevelMatch`，两份 `sliceBody` 收进；`license.ts` 两个计数器与 `checker.ts` 的花括号平衡一并收，这两处是纯去重、四条许可声明前后对拍逐字相同），`features-v2180` 是 v2.18.0 新增的 27 项（`apisurface.ts` 里最后一份手写 `splitTopLevel` 收进 `scan.ts`，十六个调用点全部改道；尖括号从「谁想数谁自己数」变成 `splitAtTopLevel(text, ",", { angles: true })` 一个显式开关，`>` 在开关里夹零所以 `->` 与 `>=` 不会把深度打成负数。收的过程中掉出两个真缺陷，都不是这次重构带来的：`extends Base<String, Integer> implements Runnable, Comparable<Wide>` 的父类型只读出两个——`implements` 那段被第一个类型一起吞了，丢接口等于漏报破坏性变更；`fun <K : Comparable<K>, V> pairOf(…)` 整个成员消失，因为 `/^<[^>]*>/` 在自引用上界里那个 `>` 处截断，残渣 `, V>` 被当成接收者。两处都修了，回归基线只有一个源码集合变了：`demo.ExtKt maxOf(> T)` → `maxOf(T)`，那个 `>` 本来就是残渣），`features-v2190` 是 v2.19.0 新增的 23 项（父类型子句的边界不再来自文本搜索：v2.18.0 用一条正则把整段里的 `extends` / `implements` 换成逗号，而 Java 头部还有两组括号根本不是子句——类型参数表 `<T extends Comparable<T>>` 与 record 组件表 `(int a, String b)`，后者被原样报成父类型。现在 `supertypeClauseText()` 用 `tokenizeSource()` 走一遍，两组括号按配对整组跳过，两个关键字只在角度深度零、且 token 是 word 时才算分隔。Kotlin 读器是同一个病的另一面：它按**最后一个** `)` 切头、父类型列表用裸逗号切，于是 `class K<T : Comparable<T>> : Base<T>(), Other` 只剩 `Other`、`class G : Map<String, Int>(), Other` 只剩 `Other`、`class D : Base by helper, Other()` 一个都没有；改成 `kotlinSupertypeTail()` 按配对依次跳过类型参数与主构造器（先吃掉 `private constructor`），列表改用 `splitAtTopLevel(tail, ",", { angles: true })`，每个条目再去掉尾部的构造调用与 `by` 委托。定向探针 11 个形状里 5 处读数改变、6 处不变；回归基线 421 组源码集合 / 614 个类型改前改后 digest 相同——语料里没有这两种头部，所以这次修复的证据是探针不是语料），`features-v2200` 是 v2.20.0 新增的 19 项（record 的组件从此是 API：`record R(int a, String b)` 声明的是两个 private final 字段和两个 public 访问器，另一个类只能叫 `a()` 与 `b()`，而读 class 文件的那一侧一直就是这样报的——源码侧却报「没有成员」，于是两侧就每一个 record 互相报两个移除加两个新增。组件从头部读，类型参数表按配对跳过，`String... xs` 读成 `String[]`，注解不算类型，泛型实参整段保留；写出来的访问器与隐含的按「种类 + 名字 + 参数表」去重，只留一条。顺手掉出两个同族的旧伤：紧凑构造器没有参数表，声明跨度跑过它到第一个 `;`，体里的 `if (…)` 被读成一个叫 `if`、返回类型叫 `Compact {` 的方法；注解类型的元素 `int value();` 在「缺省可见性按接口一样是 public」这条上被漏掉，整个注解类型从源码侧读成零成员。两处都修了，回归基线 421 组源码集合 / 614 个类型改前改后 digest 相同——语料里没有这两种形状，证据是探针与真实 javac 编出的 jar），`features-v2220` 是 v2.22.0 新增的 14 项（record 的 `equals`/`hashCode`/`toString` 是编译器写进 class 文件的，源码里一个字都没有：v2.20.0 把组件访问器补上之后，一对未改动的源码与 jar 仍差这三个成员。按名字丢会把作者手写的 `toString` 一起丢掉，所以判据改从字节码来——引导方法表里指向 `java.lang.runtime.ObjectMethods.bootstrap` 的条目成集合，某方法的 `invokedynamic` 落在集合里就记名，`compiledType()` 跳过它们；顺手修掉一处同族旧伤：record 判定拿斜杠形 `java/lang/Record` 比点号形的 `structure.superName`，所以 jar 里每个 record 都被报成普通 class。该套件自己按字节写 class 文件，不需要 JDK；回归基线 421 组源码集合 / 614 个类型改前改后 digest 相同——解析器只读 `.java`，证据是真 javac 25 编出的 jar 对拍），`features-v2230` 是 v2.23.0 新增的 31 项（v2.18.0 交接里留的那句「只有顶层函数的 `.kt` 文件返回空数组」这一版查清了：它记的是当时正在修的缺陷的中间态——自引用上界 `fun <K : Comparable<K>, V>` 把成员吃掉，成员没了门面自然也没有；语料自己判了这一点，421 组里 60 组「只有顶层声明」的 Kotlin 用例有 53 组带门面。真正剩下的是`@file:JvmMultifileClass`：几个文件共享一个 JVM 类，按文件名读就得到几个同 fqn 的类型、各带一半成员，jar 侧是一个类带全部——每一半都被报成一半移除一半新增。现在 `extractApi()` 收集门面、按 fqn 合并成员并去重；只合门面，门面撞真类那种非法写法仍报两个）`features-v2240` 是 v2.24.0 新增的 16 项（v2.23.0 把共享一个 JVM 类的几个文件合并成一个门面，可合并在**到达顺序**上做：谁先被列出来，它的成员就排在前面、`relative` 就是它、`line` 也从它来。`extractApi()` 是导出函数，五个模块把它交给自己走目录得到的那份顺序，而同一份源码集合换个顺序就能读出另一种结果——本仓库自己的 `walkFiles` 结尾有 `found.sort()`，所以真实报告里一次都没翻过，可这个函数的答案不是它输入的纯函数，这本身就是缺陷。现在合并前先按 `relative` 排序：成员顺序、自称的 `relative`、以及两份文件声明同一签名时活下来的那一条，都只取决于源码本身；仍跟着调用方的只有合并后类型在返回列表里的位置，因为那个列表里每一个类型的顺序都是调用方的，单独给门面定第二套排法比现在更难读），
`features-v2340` 是 v2.34.0 新增的 31 项（三件事，都是「缓存或读取器信了一个不该信的数」。`slim` 与 `gradle` 不在缓存键里，这本身没问题 —— 前提是载荷里别装它们派生的东西。可填充跑在 slim 删完文件、Gradle 脚手架写完**之后**，命中路径又把 `gradle` 重放一遍而完全不跑 `slim`：于是 `slim: true` 命中一次之后 `slim: false` 拿到的是删过 `package-info` / `module-info` 的树，`slim: true` 一旦命中就等于没打开，`gradle: false` 凭空得到 `build.gradle` 且 `filesWritten` 虚高。填充现在挪到第 5 步反混淆之后、`slim` 与 Gradle 之前 —— 载荷只放「反编译 + 反混淆」这一层，两个派生物在两条路径上都各自算一次，键仍然不必认识它们。第二件：`read()` 直接拿中央目录里的 `compressedSize` 分配缓冲区，而上限只管 `uncompressedSize`，所以声明 2 GiB 压缩尺寸的条目炸成 `RangeError` 或干脆 OOM，用户拿不到可读的错误。现在压缩尺寸按「上限 + 64 KiB」判（deflate 在不可压数据上只涨零点几个百分点，真正的理由是分配发生在解压之前），本地头偏移与「数据偏移 + 压缩尺寸」都必须落在文件长度之内，三处都抛 `E_JAR_INVALID` 并说明是谁越界。第三件：键里记的是 `decompiler.kind`，而 `vineflower` 是后端名不是构建 —— 升级一次 jar，所有热条目继续喂上一版产出的源码。现在版本跟着进键，取不到版本时空串自成一档）。
`features-v2350` 是 v2.35.0 新增的 34 项（两处都是**把真实 jar 里写明白的字读反了**，起因是从 Modrinth 拉了 11 个开源模组跑全部只读模式。第一处：Forge / NeoForge 的 `[[dependencies.<modId>]]` 里 `type` 是权威字段（`required` / `optional` / `incompatible` / `discouraged`），读取器只认 `type = "optional"`，其余一律落进 `required` —— Create 的 `radium`、`palladium` 挂着 `type = "incompatible"` 和一段 `reason`（作者明说同时装会崩），报告写成「6 required / 4 optional / 0 incompatible」，两条冲突依赖变成「必须装」，`reason` 被整条丢掉。现在 `type` 决定 kind、`incompatible` 优先、`discouraged` 与 `optional` 同归 optional、`reason` 进 `DependencyEntry` 并在渲染时截到 80 字，格式未定义的 `type` 值记一条 note 而不是静默当 required；Create 变成 4 required / 4 optional / 2 incompatible，GeckoLib 的 `geckoanimfix` 从 required 变成 incompatible。第二处：mixin 配置的发现用 `/[^/]*mixins?[^/]*\.json$/`，只要文件名**含有** `mixin` 就算 —— Create 的 `data/create/recipe/mixing/mud_by_mixing.json`、`dough_by_mixing.json` 是两张数据包配方，`mixing` 以 `mixin` 开头，于是被当成配置解析，各刷一条「未声明」警告再带出「无 package」「无 mixin 类」的连带噪声。现在 `mixin` / `mixins` 必须是 basename 里完整的点分段，并且对**未被元数据声明**的候选再加一道形状闸门：JSON 里既没有 `package` 字符串、也没有 `mixins` / `client` / `server` 字符串数组的静默跳过，「未声明」警告移到闸门之后。Create 的配置数 3 → 1、inspect 警告一串 → 0，而真未声明的配置仍照旧告警并解析；第三处是 pipeline 归档时的提示：收不进 workspace 有「没有活跃的」与「`name` 指名的那个不在库里」两种原因，报告曾把后者也写成前者——活跃 workspace 明明在，报告却说没有；现在两种分开说，指名的那个不存在时点名它、并指出当前活跃的是谁）
`features-v2330` 是 v2.33.0 新增的 27 项（两处都是**不看输出就看不见**的失败。`taskCacheKey()` 把映射表描述成 `${source}:${classes}`，`args.mappingsPath` 从不进 key：换一份类数相同的 `.tsrg` —— 调试映射时最常做的事 —— key 逐字节相同，缓存把上一次的 rename 结果 `cp` 回输出目录，审计日志写 `cache hit`、`logTail` 写 `Restored from task cache`，一个字都不提示；被 `refresh` 更新过的官方映射同理。现在 `MappingTable` 记着自己那段文本的 sha256 前 16 位（合成表记 `a+b`，`chainTables()` 与 `buildSrgReadable()` 各记一次），缓存键改成 `${source}:${classes}:${digest ?? origin}`，于是「同一张表换个路径」仍命中、「同名路径换了内容」不再命中。另一处 `mode: "resources"` 开归档时不传 `maxEntryBytes`，走归档默认的 16 MiB，而 `extractResources()` 是先读后判 32 MiB —— 16–32 MiB 的条目在 `read()` 里抛 `E_JAR_INVALID`，一张 17 MiB 的贴图让整单失败，尽管提取器本来就打算跳过超限条目；`resources.ts` 自己开归档时设的却是 32 MiB，行为随「谁开的归档」分叉。现在上限导出、调用方传同一个数，大小判断提到 `read()` 之前用 `entry.uncompressedSize`，读后的长度检查留作头尺寸骗人时的第二道防线。第三、四处不是失败、是同一件事做了两遍：`zip.ts` 里 `readAt` 写了两份逐字相同（私有方法给 `read()` 用，模块级那份给中央目录解析用），而一次调用会把同一个 jar 的中央目录解析两遍 —— 第一遍 inspect，第二遍是各自分支自己开的归档（`preflight` / `resources` / `metadata` / `mixin` / `bytecode` 各开一次，`decompile` 是加密扫描那次），每遍都要重找 EOCD 再整段读出目录（上限 64 MiB 分配）。现在 `ZipArchivePool` 在一次工具调用里只开一个归档（键是「路径 + 条目上限」，失败不缓存），`executeDecompileTool` 建池、在 `finally` 里一次性关掉所有句柄，八处开归档的地方改成 `borrowArchive()` 借用，借来的归档由池子关；借第三次仍是同一个对象，关池之后再借抛 `E_JAR_INVALID`），
`features-v2320` 是 v2.32.0 新增的 22 项（v2.24.0 起合并前先按 `relative` 排序、v2.25.0 起整份返回列表也按 `relative` 排序，两处都默认「`relative` 相同」只有一个来源 —— 同一个文件被列了两次。同一条路径上其实可以有两份不同内容的文件（不同目录映射到同一相对路径、同名不同扩展名），那时成员顺序、`line` 与同签名冲突的存活者仍跟着调用方走。现在 `extractApi()` 把每个类型产自哪份文本记进 `WeakMap`，比较器在 `relative` 相同时按来源文本定先后：九个形状的全排列各自收敛成一种答案，而同文件内的类型共享同一份文本、比较返回 0，书写顺序原样保住），
`features-v2310` 是 v2.31.0 新增的 20 项（v2.11.0 给掩码加了一层词法、v2.12.0 又给 token 加了一层，两层各写了一份同样五个形状的循环——行注释、块注释（Kotlin 允许嵌套）、三引号字面量、引号字面量、字符字面量——各 85 行，只靠一条测试保证「掩码抹掉的正好是 token 说不是代码的」。重复在两次分家时就注定了会分道扬镳。这一版把读法收进 `toolkit/spans.ts`：`scanSpans()` 一遍读完五种形状，只回答「代码从哪继续」，掩码与 token 都由它驱动，code run 的细分边界逐字保留（换行与制表符仍是两个 space token）。570 个文本（554 语料 + 16 对抗）token 差异 0、掩码差异 0；吞吐 0.95–0.98×。「让掩码改走 token 层」那个更省事的方向仍关着：小文件 2.68× 慢、415KB 文件 4.08× 慢。`scan.ts` 一行未改——它消费掩码，问的是「括号在哪闭合」，与词法不是一层），
`features-v2300` 是 v2.30.0 新增的 28 项（v2.29.0 给换行处加的向前看只认两种「下一行还属于这条声明」：下一个非空白是 `{`，或者下一个是 `:` 且已写出的部分已经是**类型**头部。属性的类型也是 `:` 写的，而 `val x` 不是类型头部，于是同一条声明仍被切成两条 —— `val x` 一条有名字没类型，`: Int = 1` 另一条什么也不是。成员保住名字与种类、丢掉类型：`getX` 读成 `Any`、`fun f()` 换行写返回类型读成空、`const val` 读成 `Any`，而写成一行就都对。这一处特别难看见，因为从来没有多出 `demo.Int` 这种类型，成员数量与名字全对，只有**比类型**时才露出来。修法是同一个向前看里加第二个判据 `MEMBER_HEADER_SO_FAR`（`val` / `var` / `fun`，前置修饰符任意）：下一个是 `:` 且已写出的是类型头部**或**成员头部，就把下一行拉进来。14 个形状 13 处改变、1 处不变（Java 字段走另一条读器），11 组一行对换行的对照改后逐字相同；回归基线 421 组 / 614 个类型改前改后都在——语料里没有这个形状，证据是探针），
`features-v2290` 是 v2.29.0 新增的 23 项（v2.28.0 交接里记下的那条既有缺陷：Kotlin 把左花括号写在下一行时，整类成员读不出来。根在 `declarationSpans()` —— 它按「换行处没有未闭合的东西就结束一条声明」切分，而 `class C` 换行 `{ … }` 于是成了两条声明：一条没有体，一条装着体，成员落在没有主人可挂的位置，类型读成空而 jar 侧列着每个成员，一对未改动的代码报成「把所有成员都删了」。修在切分这一层：换行处多一次向前看，下一个非空白字符是 `{` 就不结束；下一个是 `:` 时还要多一个条件，已写出的部分必须已经有类型关键字，否则属性 `val x` 换行写 `: Int` 会被误判成新类型。一处改动，class / object / interface / enum / data class 与嵌套类型一起好，另起一行的父类型子句也回来了。12 个形状 8 处改变、4 处不变；回归基线 421 组 / 614 个类型改前改后都在——语料里没有 Allman 风格的 Kotlin 类型，证据是探针），
`features-v2280` 是 v2.28.0 新增的 41 项（枚举常量区是最后一处自己数括号的地方。它用一条正则逐片认常量，而实参是表达式：`A(1 > 2 ? 1 : 0)` 里的 `>`、`A(x -> x + 1)` 里的 `->`、`A(Math.max(1, 2))` 里的嵌套括号、`A(new String[]{"a"}[0])` 里的花括号、`@Deprecated A` 里的注解——任何一处都让整片对不上，那个常量就从答案里消失，而 jar 侧一直报它，未改动的一对于是报成移除一个成员。现在 `scan.ts` 有 `topLevelIndexOf()`（先掩码，再一遍走完，只在深度零处回答字符下标），常量区按 `splitAtTopLevel(statement, ',')` 切、每片用深度零的 `{` 找体、名字前允许注解；Kotlin 枚举的常量区结束在体内第一个顶层 `;`，其后按声明级递归读，于是「没写 `;` 就整段当常量表」和「表达式体方法被吃掉」这两件事由同一个走法解决。定向探针 38 个形状 15 处读数改变、23 处逐字相同；回归基线 421 组 / 614 个类型改前改后都在——语料里没有这些形状，证据是探针。顺带记下一条既有缺陷并写进限制：Kotlin 类型左花括号写在下一行（Allman）时整类成员仍读不出来，v2.27.0 的读数与本版逐字相同），
`features-v2270` 是 v2.27.0 新增的 28 项（`typealias` 到底算不算 API，这一版给了答案：不算条目、必须展开。编译器把它擦掉，任何描述符都不会提到它，所以 jar 侧永远看不到；把它读成一条 `ApiType`，每一对源码与 jar 都会多出一条 jar 根本没有的「新增类型」——判据和 v2.26.0 一致，class 文件表达不出来的东西不进两侧共用的表面（名字确实还留在 `kotlin.Metadata` 这个不解码的 protobuf 里，将来若解码才可能报别名改名）。真正坏掉的是**展开**：别名会折行，收集器逐行读，于是 `typealias Ref =` 换行再写 `String` 的那种根本没被收进来；参数表用 `[^<>]*` 切，而 `<T : Comparable<T>>` 自带尖括号，参数被丢、`Ref<String>` 一个都不展开。两处合起来让类型停在别名名上——`take(Ref)` 对 jar 的 `take(String)`，一对未改动的代码报成「改了一个成员」。现在参数表按 `matchingAngle()` 配对切、每项只取前导名字（`out T` / `in T` / `T : Comparable<T>` 都读成 `T`），声明从名字后一直累加到 `typeAliasComplete()` 说写完为止，`where` 子句剥掉，`Ref?` 这种空安全标记在查找前剥掉（标记属于使用处，不属于名字）。语料里 25 处 `typealias` 全是单行无上界，回归基线因此一行没动，证据是九个形状的前后对拍），
`features-v2260` 是 v2.26.0 新增的 20 项（Kotlin 的 `internal` 在 class 文件里是 public 加 `$<module>` 后缀，源码侧却按 package 不发布，一对未改动的代码只要有一处 `internal` 就报新增成员；判据只能从改名来，因为 class 文件不记录「这是 internal」，而 `@PublishedApi internal` 恰好保留原名——它就是为了让 public inline 能调用才存在，所以源码侧反过来按 public 读。这条规则比 `internal` 更宽：Compose 的 `$stable`、`$lambda$1`、`$delegate`、`$0` 都是编译器的脚手架，一个 Compose jar 里有 6439 个。真实 jar 上 `$` 名从 235 / 73 / 1085 / 6439 全部归零，三个对照组逐字不变；回归基线 421 组没有这两种形状，证据是真 jar 与手搓 class 文件），`features-v2250` 是 v2.25.0 新增的 22 项（v2.24.0 把多文件类的**内容**变成了源码的函数，只把「合并后类型在返回列表里的位置」留给调用方，理由是「那个列表里每一个类型的顺序都是调用方的」——这恰好就是问题本身。`extractApi()` 是导出函数，五个模块各交一份自己走目录得到的顺序，同一份源码集合换个列法就得到另一种排列；本仓库自己的 `walkFiles` 结尾有 `found.sort()`，所以真实报告一次都没翻过，可答案仍不是它输入的纯函数。这一版在列表这一层修：按每个类型来自的文件路径做稳定排序，同一文件的声明仍是书写顺序（那是源码自己带的唯一一种顺序），文件之间按路径排；门面不另立第二套规则），`regressions-v110` 是 14 项「踩过的坑」回归）。
改完源码后若更新了 `docs/FULL-SOURCE.md`，用 `node scripts/gen-full-source.mjs`（`--check` 只判是否过期）。

**解析器回归基线**（v2.11.0 起，为「换掉行扫描」准备）：`test/fixtures/parser/corpus.jsonl` 收了 421 组源码集合 —— 就是把 API 套件真实喂给 `extractApi` 的那些输入抓下来去重，`baseline.json` 记的是当时的完整输出（v2.14.0 起 614 个类型）。`node scripts/snapshot-parser.mjs` 会把 corpus 重读一遍、与 baseline 逐成员对拍：一致时只打一行摘要，不一致时按「类型增删 / 成员增删 / 成员改名与类型变化 / 类型顺序」列出来并以 1 退出。`--write` 接受当前读法为新基线，`--only <id>` 只看一组，`--report <file>` 把差异写成 Markdown。

为什么要它：608 项 API 断言只会说「这个成员叫 `getCount` 且返回 `Int`」，说不出「除此之外什么都没变」。哪天解析器重写顺手丢了 40 个没人断言过的成员，所有套件照样全绿；这份基线是唯一能看见那 40 个成员的地方。

> 发布/安装前建议 `rm -rf node_modules package-lock.json`：插件运行期不需要它们，留着会让 profile 的 `node_modules` 里多出一份 `cordis`/`schemastery`，可能造成双实例解析问题。

## 5. 安装、加载与启动

### 5.1 安装（推荐：plugin_manager）

在 DSH 会话里让 agent 执行，或等价地调用 `plugin_manager` 工具：

```jsonc
{ "action": "install_bundle", "target": "D:/works/dsh-mc-decompiler" }
```

`target` 必须是**包目录的绝对路径**（含 `package.json` 的目录）。安装器会读取 `package.json` 的 `dsh.bundle.patch`，把本插件写入 profile 的依赖与 `dsh.profile.bundles`，并创建 `node_modules` 链接。**不要手写 profile 的 `package.json` / `cordis.patch.yml`。**

### 5.2 注册文件（即 `cordis.yml`）

Cordis bundle 的注册入口文件名是 **`cordis.patch.yml`**（`cordis.yml` 是本 profile 根部的空入口表，由 bundle 层层 patch 组装，不要往里写东西）。本插件的内容：

```yaml
# cordis.patch.yml
- insert:
    - id: dsh-mc-decompiler
      name: dsh-mc-decompiler
      config: {}
```

可选配置项（全部有默认值，写 `config` 里即可）：

```yaml
- insert:
    - id: dsh-mc-decompiler
      name: dsh-mc-decompiler
      config:
        vineflowerPath: "C:/tools/vineflower.jar"  # 留空则自动查找
        javaPath: "C:/Program Files/Java/jdk-21/bin/java.exe"
        outputRoot: ""          # 反编译产物默认根目录，空=会话工作目录
        threads: 4              # Vineflower --thread-count
        timeoutMs: 300000       # 单次反编译硬超时
        maxHeapMb: 2048         # -Xmx，0 = JVM 默认
        includeResources: false # 是否把 assets/lang 等非 class 文件一起复制
        logLines: 40            # 报告里保留的日志行数
        cacheDir: ""            # 映射缓存目录，空=~/.dsh/cache/dsh-mc-decompiler/mappings
        cacheMaxAgeDays: 30     # 超过天数的缓存自动清理，0=不按时间清
        cacheMaxMb: 512         # 缓存目录软上限（MB），超出按最旧清理，0=不限
        maxJarMb: 2048          # 超过该大小的 jar 直接拒绝（防超大文件卡死），0=不限制
        # ---- v0.3.0 新增 ----
        decompiler: auto        # auto | vineflower | fernflower | cfr | procyon
        fernflowerPath: ""      # 空 = 自动查找 vendor/fernflower.jar、环境变量、~/.dsh/tools
        cfrPath: ""
        procyonPath: ""
        minecraftJarsDir: ""    # 额外的原版 jar 目录（除了 .minecraft/versions）
        autoMountVanilla: true  # 反编译时自动把匹配的原版 jar 并入 -e= 类路径
        downloadVanillaJar: false  # 预留开关（当前只提示，不自动下载）
        taskCacheDir: ""        # 空 = ~/.dsh/cache/dsh-mc-decompiler/tasks
        taskCacheMaxAgeDays: 14 # 任务缓存保留天数，0 = 不按时间清
        taskCacheMaxMb: 4096    # 任务缓存软上限（MB），0 = 不限
        batchConcurrency: 1     # 批量队列默认并发
        auditLogPath: ""        # 空 = ~/.dsh/logs/dsh-mc-decompiler/audit.jsonl
        auditLogMaxMb: 10       # 合规日志超过这个大小就轮转（保留 5 代）
        historyLogPath: ""      # 空 = ~/.dsh/cache/dsh-mc-decompiler/history.jsonl
        # ---- v1.2.0 新增 ----
        copyrightNotice: ""     # 空 = 内建版权提示；填了就替换每份报告里的版权提示文本
        # ---- v0.5.0 新增 ----
        excludePatterns: []     # 全局黑名单：命中路径的类不反编译、不参与分析
        maxEntryMb: 64          # 单个 jar 条目的解析上限（MB），超出的 class/资源被跳过
        maxConcurrentTasks: 2   # 反编译并发闸门（同一进程内同时跑几个后端）
        generateGradleProject: true  # 反编译成功后自动写 Gradle 工程
        # ---- v0.9.0 新增：三个扩展工具的开关 ----
        enableAuthoring: true   # author_mc_mod_code（v0.6.0 起）
        enableToolkit: true     # mc_mod_toolkit（v0.7.0 起）
        enableAudit: true       # mc_mod_audit   —— 逆向审计 26 模式（含 v0.10/v0.11 深挖 + v0.12 深度分析 + v1.7.0 许可证审计）
        enableForward: true     # mc_mod_forward —— 正向开发 24 模式（含 v0.12 工程化）
        enableBridge: true      # mc_mod_bridge  —— 双向联动 6 模式
        enableWorkspace: true   # mc_mod_workspace —— 工作区 / 上下文 / 失败推理链 / 断点 / 三层导出（v0.11.0+）
        # ---- v0.12.0 新增：两个分组开关 ----
        enableDeepAnalysis: true  # audit 的 6 个深度静态分析模式（taint-flow … encrypted-constants）
        enableEngineering: true   # forward 的 8 个工程化模式（build-matrix … cross-platform-precheck）
        enableIntentRouting: true # v4.0.0：意图路由（workspace action="route"）+ 系统提示词引导（order 122）
```

> 工具注册次序与 system prompt 段 order 一致：`decompile_mc_mod_jar`(115) → `author_mc_mod_code`(116) → `mc_mod_toolkit`(117) → `mc_mod_audit`(118) → `mc_mod_forward`(119) → `mc_mod_bridge`(120) → `mc_mod_workspace`(121)；v4.0.0 起再追加一段非工具引导 `tool:v4-intent-routing`(122)，受 `enableIntentRouting` 控制。任一开关为 `false` 只少注册那一个工具，其余照常。两个分组开关是**二级闸门**：`enableAudit` 关掉时深度模式一并不可用；`enableAudit: true` 而 `enableDeepAnalysis: false` 时只有那 6 个深度模式抛 `E_DEEP_ANALYSIS_DISABLED`，其余 20 个模式照常（`enableEngineering` 与 forward 同理）。

#### 映射与缓存的版本注意事项（2026-11 实测）

| 版本区间 | 官方 Mojang 映射（`mappingsSource: "mojang"`） | Forge `mcp_config`（`srg`） | Fabric `yarn` |
| --- | --- | --- | --- |
| 1.14 – 1.21.x | ✅ 有 `client_mappings` | ✅ 有（1.17+ 无 MCP CSV，工具会自动叠 Mojang 表把 SRG 名变成可读名） | ✅ 有 |
| **26.1 及以上** | ❌ **已停止发布**（version json 里没有 `downloads.client_mappings`） | ✅ 有（26.1 / 26.3 均实测 200） | ✅ 有（`meta.fabricmc.net` 对 26.3 返回 yarn 构建） |

- 对 26.1+ 用 `mappingsSource: "yarn"`；Forge 端 `srg` 仍可用，但 **成员名只能是 SRG 名**（`m_/f_`），因为缺 Mojang 表拼不出 `SRG → 可读名`。此时工具会在 `warnings` 里明确写「Mojang mappings are unavailable…」，不会静默产出满屏 `m_`。
- `maven.neoforged.net` 在部分网络下不可达（本机实测超时）：NeoForge 镜像只是**回退项**，失败时报错会列出实际尝试过的 URL，可改用 `mappingsSource: "mojang"`/`"file"`。
- 缓存默认 30 天过期、512 MB 上限，超出按 mtime 从最旧开始删；`refresh: true` 可强制重下。

### 5.3 生效

- 安装后**新开的会话**会带上该工具；已开的会话按 DSH 的 bundle 变更策略生效（通常需要重载 profile 或重启桌面端）。
- **改了插件源码后不会自动生效**：DSH 的 HMR 只覆盖 client 插件 bundle，服务端工具模块在会话开始时已实例化。`npm run build` 之后需要 `plugin_manager` 把 `include:dsh-mc-decompiler` 置 `enabled:false` 再置 `enabled:true`（或重启桌面端）；只想验证逻辑时，直接用 `node` 调 `lib/` 里的函数更快。
- 加载成功的标志：工具列表里出现 `decompile_mc_mod_jar`（全开时共 7 个工具）；系统提示中出现 `tool:decompile-mc-mod-jar` 版权段落（order 115–121）。
- 校验方式（只读）：`cordis_inspect_list` → 找到 host 侧的 tools provider → `cordis_inspect_query` 看已注册工具名。

### 5.4 本地联调备用方案（不经过 pnpm）

若 profile 的 pnpm 策略挡住了安装（见 §9 第 4 条），可在**明确知情**的前提下手动注册：

1. 删掉插件自身的 `node_modules`（避免双份 `cordis`）：
   ```bash
   cd D:/works/dsh-mc-decompiler && rm -rf node_modules package-lock.json
   ```
2. 在 profile 的 `node_modules` 里建目录联接（junction，Windows 无需管理员）：
   ```bat
   mklink /J "C:\Users\<you>\.dsh\profiles\desktop\node_modules\dsh-mc-decompiler" "D:\works\dsh-mc-decompiler"
   ```
3. 编辑 `~/.dsh/profiles/desktop/package.json`：`dependencies` 加 `"dsh-mc-decompiler": "file:D:/works/dsh-mc-decompiler"`，`dsh.profile.bundles` 数组末尾加 `"dsh-mc-decompiler"`。
4. 重启 DSH 桌面端。

> 手动注册会绕过 profile 的依赖管理，下次执行 `pnpm install` 时可能被清理；正式使用请走 `plugin_manager`。

## 6. 工具参数

> 本节只列逆向工具 `decompile_mc_mod_jar`。另外五个工具的必填项、默认值与模式表分别见 §11（`author_mc_mod_code`）、§12（`mc_mod_toolkit`）、§13（`mc_mod_audit` / `mc_mod_forward` / `mc_mod_bridge`）；v0.10.0 的 8 个结构分析模式见 §14。

工具名：`decompile_mc_mod_jar`。`required: ["iOwnTheRights"]`（除 `batch` 三个模式外 `target` 也必填），`additionalProperties: false`。

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `iOwnTheRights` | boolean | **必填** | 版权闸门。必须为 `true`；缺失或 `false` → `E_OWNERSHIP_NOT_CONFIRMED` |
| `target` | string | **必填** | 模组 jar 路径（也可为源码目录，用于 `diff`）。相对路径按会话工作目录解析；`~` 会展开 |
| `includeNestedJars` | boolean | `false` | v1.1.0：把 `META-INF/jars/*.jar`（JiJ）与 `META-INF/jarjar/*.jar` 解到受控临时目录后逐个分析，结果写进 `nestedJarResults`；`decompile` 时每个 payload 输出到父目录下的同名子目录（`outputFormat=jar` 时是 `<父名>-nested/`）。默认关闭，行为与 v1.0.x 完全一致 |
| `nestedJarFilter` | string | — | v1.1.0：只分析匹配该 glob 的 payload（逗号分隔多个模式，如 `api-*.jar,fabric-*.jar`）；被滤掉的条目会在 `warnings` 里说明原因 |
| `mode` | `decompile` \| `inspect` \| `structure` \| `search` \| `preflight` \| `resources` \| `diff` \| `preview` \| `dependencies` \| `metadata` \| `uml` \| `package` \| `history` \| `mixin` \| `bytecode` \| `strings` \| `risks` \| `signature` \| `graph` \| `changelog` \| `gradle` \| `batch` \| `batch-status` \| `batch-control` | `decompile` | 共 24 个模式，见下方「模式一览」；除 `decompile` / `batch` 外都不需要 Java |
| `outputDir` | string | `./decompiled/<jar名>/` | 输出目录；`outputFormat=jar` 时是 `.jar` 路径（自动补后缀） |
| `mcVersion` | string | 从元数据推断 | 映射表对应的 Minecraft 版本，如 `1.20.1` |
| `mappingsSource` | `auto` \| `mojang` \| `srg` \| `intermediary` \| `yarn` \| `file` | `auto` | 映射表来源；`auto`：Forge/NeoForge→srg，Fabric/Quilt→yarn，其它→mojang |
| `mappingsPath` | string | — | 本地映射文件（ProGuard `.txt` / `.tsrg` / `.tiny`，或含其中一个的 zip/jar），用于离线反混淆 |
| `rename` | boolean | `true` | 反编译后按映射表重命名产物文件与类声明；`false` 保留混淆名 |
| `renameContent` | boolean | `false` | 除类声明外，还改写源码里出现的完整限定名 |
| `rewriteMixinStrings` | `auto` \| `always` \| `never` | `auto` | 改写 mixin 注解里的 SRG 成员字符串：`auto` 跳过 `remap = false` 的注解（Mixin 会逐字解析这些字符串），`always` 一并改写，`never` 完全不动 |
| `query` | string | — | `search` 模式必填，搜索词或正则 |
| `regex` | boolean | `false` | `query` 按正则解释 |
| `caseSensitive` | boolean | `false` | 搜索是否区分大小写 |
| `pathFilter` | string | — | 只搜索相对路径包含该片段的文件，如 `mixin/` |
| `className` | string | — | `structure` 模式只显示名称包含该片段的类 |
| `limit` | integer 1–200 | `25` | `structure` 模式最多显示多少个类 |
| `outputFormat` | `directory` \| `jar` | `directory` | 目录树（`--folder`）或归档（`--file`） |
| `only` | string[] | — | 只反编译匹配的类，逐个传 `--only=<pattern>`，如 `["com/example/mymod/client"]` |
| `extraLibs` | string[] | — | 额外 classpath（Minecraft/加载器/依赖模组 jar），逐个传 `-e=<path>` |
| `threads` | integer 1–32 | 配置的 4 | Vineflower `--thread-count` |
| `timeoutMs` | integer 5000–3600000 | 配置的 300000 | 子进程硬超时，超时强杀并报 `E_DECOMPILE_TIMEOUT` |
| `maxHeapMb` | integer 0–65536 | 配置的 2048 | JVM `-Xmx`，0 表示 JVM 默认 |
| `includeResources` | boolean | 配置的 false | 是否带 `--skip-extra-files` 的反面，即把资源文件也复制到输出 |
| `overwrite` | boolean | `false` | 输出目录非空时是否允许覆盖（`outputFormat=jar` 时为覆盖已有文件） |
| `javaPath` | string | — | 本次调用使用的 Java 17+ 可执行文件，优先级最高 |
| `vineflowerPath` | string | — | 本次调用使用的 vineflower.jar，优先级最高（指错即报错，不回退） |
| `decompiler` | `auto` \| `vineflower` \| `fernflower` \| `cfr` \| `procyon` | 配置值（默认 `auto`） | 选反编译器；`auto` 按 vineflower→fernflower→cfr→procyon 顺序挑第一个可用的 |
| `decompilerPath` | string | — | 仅当 `decompiler` 为具体后端时有效，覆盖该 jar 路径 |
| `compareTarget` | string | — | `diff` 模式必填：另一棵源码目录，或第二个 jar（会先反编译再比对）；左侧由 `target` 给源码目录或 jar |
| `diffMaxFiles` | integer 1–10000 | `1200` | diff 最多比较多少个 `.java` |
| `diffContext` | integer 0–20 | `3` | diff 输出保留的上下文行数 |
| `resourceTypes` | string[] | 全部 | `resources` 模式只提取这些类别（`json`/`lang`/`model`/`texture`/`shader`/`sound`/`structure`/`text`/`other`） |
| `listOnly` | boolean | `false` | `resources` 模式只列清单、不写文件 |
| `jobs` | string[] | `[target]` | `batch` 模式的 jar 列表 |
| `batchAction` | `status` \| `pause` \| `resume` \| `cancel` \| `recover` | `status` | `batch-control` 模式的动作；`recover` 把上个进程遗留的 failed/cancelled 任务重置为 pending 并解除暂停（v1.1.0），v1.2.0 起还会**自动把 worker 重新挂上继续跑**，无需第二次调用 |
| `batchId` | string | — | `batch-status`/`batch-control` 必填：队列 id（也接受状态文件路径） |
| `batchConcurrency` | integer 1–4 | 配置值 `1` | `batch` 模式同时跑几个任务 |
| `auditLogMaxMb` | integer 1–1024 | `10` | v1.1.0：合规日志达到这个大小就轮转成 `audit.jsonl.1`，最多保留 5 代 |
| `useCache` | boolean | `true` | `decompile` 是否复用任务缓存 |
| `force` | boolean | `false` | 忽略缓存并刷新映射表 |
| `previewPath` | string | 输出目录 | `preview` 模式要预览的源码目录（默认用 `outputDir`） |
| `previewMaxFiles` | integer 1–200 | `40` | `preview` 最多渲染多少个文件 |
| `umlFormat` | `plantuml` \| `markdown` \| `both` | `both` | `uml` 模式导出哪种格式 |
| `packagePath` | string | `./packages/<jar名>.zip` | `package` 模式的 zip 输出路径 |
| `slim` | boolean | `false` | `decompile` 输出目录时，反编译后自动删除冗余 `.java` |
| `historyLimit` | integer 1–200 | `20` | `history` 模式返回多少条最近记录 |
| `exclude` | string[] | 配置的 `excludePatterns` | 黑名单 glob：命中的类不反编译、不参与 strings/risks/graph/mixin 分析。例：`["com/example/**", "**/*Mixin.class"]` |
| `minLength` | integer 1–200 | `4` | `strings` 模式忽略短于该长度的字符串 |
| `graphFormat` | `mermaid` \| `markdown` \| `both` | `both` | `graph` 模式输出哪种格式 |
| `gradle` | boolean | `true` | `decompile` 结束后是否写 Gradle 工程；`false` 跳过 |

### 模式一览

| 模式 | 需要 Java？ | 写文件？ | 用途 |
| --- | --- | --- | --- |
| `inspect` | 否 | 否 | 识别加载器/元数据/Mixin，只看结构 |
| `preflight` | 否 | 否 | 预检报告：健康度、混淆评估、MC 版本、风险与建议 |
| `structure` | 否 | 否 | 类结构预览（修饰符、父类/接口、字段、方法、`@Mixin` 目标） |
| `resources` | 否 | 可选 | 提取 json/lang/模型/贴图/音效等资源 |
| `search` | 否 | 否 | 在反编译产物里按字面量/正则搜索 |
| `diff` | 否 | HTML 可选 | 两棵源码树对比 |
| `preview` | 否 | HTML | 生成带 Java 高亮的自包含预览页 |
| `decompile` | 是 | 是 | 真正反编译（可选四后端、反混淆、缓存、原版挂载） |
| `dependencies` | 否 | 否 | 依赖清单：required / optional / incompatible，带版本范围 |
| `metadata` | 否 | Markdown | 把模组元文件渲染成可视化表格（`metadataView.markdownPath`） |
| `uml` | 否 | `.puml` / `.md` | 类继承 UML（PlantUML + Markdown） |
| `package` | 否 | zip | 分层打包：`sources/` + `resources/` + `meta/` |
| `history` | 否 | 否 | 读取任务历史（不需要 `target`） |
| `batch` / `batch-status` / `batch-control` | 是（后台 worker 里） | 是 | 多 jar 排队、查询、暂停/取消/重启后恢复（`batchAction: "recover"`） |
| `mixin` | 否 | Markdown | Mixin 关系清单：配置、注入点、Hook 方法、目标类 |
| `bytecode` | 否 | 可选 | 单类字节码反汇编（反编译失败时看原始指令） |
| `strings` | 否 | 可选 | 全部硬编码字符串清单（`.json` + `.txt`） |
| `risks` | 否 | 否 | 风险代码扫描（命令/IO/网络/反射/类加载/native） |
| `signature` | 否 | 否 | 签名与摘要校验、证书信息 |
| `graph` | 否 | `.mmd` + `.md` | 类引用关系 Mermaid 图 |
| `changelog` | 否 | Markdown | 提取/生成版本变更摘要 |
| `gradle` | 否 | Gradle 工程 | 单独生成 Gradle 脚手架 |

## 7. 调用示例

> 本节示例全部针对逆向工具。审计 / 正向开发 / 联动的调用示例见 §13.2；结构分析（cfg / constants / callchain / locate / mixin-conflict / registry-graph / config-drift / version-diff）见 §14.2。

### 7.1 先侦察（推荐第一步）

```jsonc
{
  "target": "D:/mods/my-awesome-mod-1.0.0.jar",
  "iOwnTheRights": true,
  "mode": "inspect"
}
```

只读分析：加载器（含证据与置信度）、模组元数据、mixin 配置与 `mixin → target` 映射、Java/Vineflower 是否就绪、以及 `warnings`/`nextSteps`。不写盘、不需要 Java。

### 7.2 完整反编译到目录

```jsonc
{
  "target": "D:/mods/my-awesome-mod-1.0.0.jar",
  "iOwnTheRights": true,
  "mode": "decompile",
  "outputDir": "D:/works/out/my-awesome-mod",
  "threads": 8,
  "maxHeapMb": 4096
}
```

### 7.3 只反编译客户端相关类，并带依赖

```jsonc
{
  "target": "D:/mods/my-awesome-mod-1.0.0.jar",
  "iOwnTheRights": true,
  "only": ["com/example/awesome/client", "com/example/awesome/mixin/client"],
  "extraLibs": [
    "C:/Users/me/.minecraft/versions/1.21/1.21.jar",
    "C:/Users/me/.minecraft/libraries/net/fabricmc/fabric-loader/0.15.11/fabric-loader-0.15.11.jar"
  ]
}
```

### 7.4 输出成 jar（便于整体拷走）

```jsonc
{
  "target": "D:/mods/my-awesome-mod-1.0.0.jar",
  "iOwnTheRights": true,
  "outputFormat": "jar",
  "outputDir": "D:/works/out/my-awesome-mod-src.jar",
  "overwrite": true
}
```

### 7.5 典型返回（Markdown 摘要）

```text
### decompile_mc_mod_jar · decompile · ok · demo_decompiler_fixture

**Jar** D:\mods\demo-fabric.jar — 4.1 KB, 15 entries, 2 classes, 5 resources, sha256 49c455537c9d…
**Loader** fabric · confidence high
**Evidence** found fabric.mod.json
**Mod** demo_decompiler_fixture 1.0.0 by DSH · via fabric.mod.json
**Minecraft** >=1.20
**Entrypoints** main: com.example.demo.DemoMod
**Mixins** 1 config(s), 1 class(es), 1 refmap(s), 1 target class(es)
- demo.mixins.json · package com.example.demo.mixin refmap=demo-refmap.json
  com.example.demo.mixin.ServerPlayerMixin [common]
**Mixin targets** com.example.demo.mixin.ServerPlayerMixin -> net.minecraft.server.level.ServerPlayer
**Environment** java 25 (25) at java.exe · vineflower 1.12.0 at ...\vendor\vineflower.jar
**Output** D:\works\out\demo — 2 files, 1.0 KB, 0.5s, exit 0
**Next steps**
- Wrote 2 file(s) into D:\works\out\demo.
- Start at entrypoint(s): com.example.demo.DemoMod (main).
- Mixin targets (1 distinct): ... -> net.minecraft.server.level.ServerPlayer.

> 版权提示：本工具仅允许用于反编译你自己编写、或你已获得作者明确授权……
```

### 7.6 类结构预览（不需要 Java）

```jsonc
{
  "target": "D:/mods/my-awesome-mod-1.0.0.jar",
  "iOwnTheRights": true,
  "mode": "structure",
  "className": "mixin",
  "limit": 10
}
```

只读 class 文件：输出每个类的修饰符（`public final class`）、父类/接口、字段、方法（含参数与返回类型）以及 `@Mixin` 目标。不写盘、不需要 Java。

### 7.7 反编译 + 自动反混淆（在线下载映射）

```jsonc
{
  "target": "D:/mods/my-awesome-mod-1.0.0.jar",
  "iOwnTheRights": true,
  "mode": "decompile",
  "mcVersion": "1.20.1",
  "mappingsSource": "auto",
  "renameContent": true
}
```

`auto` 会按加载器挑映射：Forge/NeoForge → SRG（mcp_config，失败退回 Maven 官方映射），Fabric/Quilt → Yarn（与 Intermediary 链式），其它 → Mojang 官方映射。映射表下载后缓存在 `~/.dsh/cache/dsh-mc-decompiler/mappings`，第二次起离线可用。

Fabric 的 refmap 里写的是 **intermediary** 名（`net/minecraft/class_310`），而 tiny 表以 official 名（`a`）为键；工具会把 intermediary 拼写一并索引，所以给了映射后 `inspect` 的 **Mixin targets** 会直接显示可读名（`class_310` → `net.minecraft.client.MinecraftClient`），不会只剩一串 `class_1234`。

Forge 的生产 jar 里方法/字段是 **SRG 名**（`m_233381_` / `f_232229_`），而 `mcp_config` 的 `joined.tsrg` 只给「obf → SRG」；工具会再叠一层 Mojang 官方表，得到「SRG → 可读名」，并用**描述符**消歧（同一个 `a` 可能是 6 个重载）。实测 Goety 2.5.60.6（MIT，91 MB、2304 个 class）全量反编译后，残留的 `m_/f_` 名从 78841 处降到 **1 处**——这一处是 mixin 注解里的字符串 `{"canEnchant", "m_6081_"}`。加上 `rewriteMixinStrings: "always"` 后这一处也被改写（`{"canEnchant"}`，重复项自动去重），全树残留 **0 处**。

Mixin 用字符串点名成员（`@Inject(method = ...)`、`@Accessor("...")`、`@At(target = ...)`），这些字面量默认被词法改写刻意跳过（反射键必须保持运行时名字），所以单独有 `rewriteMixinStrings` 这一层：只处理注解参数里的 `method` / `field` / `target` / `value`，且要求整个字面量长得像 SRG 引用（`m_6081_`、`m_6081_(I)V`、`Lowner;m_6081_(...)`）。`remap = false` 的注解默认**不改**——Mixin 会逐字解析这些字符串，改了在 SRG 运行时反而打不中目标。

### 7.8 离线反混淆（自带映射文件）

```jsonc
{
  "target": "D:/mods/my-awesome-mod-1.0.0.jar",
  "iOwnTheRights": true,
  "mode": "decompile",
  "mappingsSource": "file",
  "mappingsPath": "D:/mappings/1.20.1-joined.tsrg",
  "renameContent": true
}
```

支持 ProGuard（Mojang `client.txt`）、TSRG（Forge `joined.tsrg`）、TINY v1/v2（Fabric Yarn/Intermediary），也可以直接给一个包含这些文件的 zip/jar。

### 7.9 在反编译产物里搜索

```jsonc
{
  "target": "D:/mods/my-awesome-mod-1.0.0.jar",
  "iOwnTheRights": true,
  "mode": "search",
  "outputDir": "D:/decompiled/my-awesome-mod-1.0.0",
  "query": "ServerPlayer|@Inject",
  "regex": true,
  "pathFilter": "mixin/"
}
```

在已反编译目录里 grep（默认字面量，`regex: true` 走正则），返回 `file:line — 命中文本`。默认最多 100 条、扫 3000 个文件、单文件 2 MB 上限。

### 7.10 预检：先判断这个 jar 值不值得反编译

```json
{ "iOwnTheRights": true, "mode": "preflight",
  "target": "D:/mods/example.jar" }
```

返回 `**Preflight** zip=ok, 3 classes, loader=fabric (high)`、`obfuscation: clean (score 0.00)`、`bytecode target: Java 17`、`Minecraft candidate(s): 1.20`，以及 `risks[]` 与 `recommendation[]`。加固/商业混淆会报 `protected` 并在 risks 里标 `COMMERCIAL_PROTECTION`（**不支持**继续破解）。

### 7.11 换反编译器

```json
{ "iOwnTheRights": true, "mode": "decompile", "decompiler": "cfr",
  "target": "D:/mods/example.jar", "outputDir": "D:/out-cfr" }
```

`decompiler` 可选 `vineflower` / `fernflower` / `cfr` / `procyon`；报告里 `**Decompiler** CFR 0.152 at …/vendor/cfr.jar` 告诉你实际用的是谁。Fernflower 的输出会被自动从它生成的 jar 里解包出来。

### 7.12 提取资源

```json
{ "iOwnTheRights": true, "mode": "resources",
  "target": "D:/mods/example.jar", "outputDir": "D:/res",
  "resourceTypes": ["lang", "json", "model", "texture"] }
```

`listOnly: true` 只看清单不落盘。解包走 `safeJoin`，jar 里的 `../` 路径不会被写到输出目录之外。

### 7.13 两次版本对比

```json
{ "iOwnTheRights": true, "mode": "diff",
  "target": "D:/mods/v1.jar",
  "outputDir": "D:/out-v1",
  "compareTarget": "D:/out-v2" }
```

返回每个文件 added/removed/changed/unchanged 与 hunk 数；`outputDir` 以 `.html` 结尾时写一份带高亮的对比页。

### 7.14 生成在线预览

```json
{ "iOwnTheRights": true, "mode": "preview",
  "target": "D:/mods/example.jar",
  "previewPath": "D:/out-v1/preview",
  "previewMaxFiles": 20 }
```

产出一个自包含 HTML（无外部 JS/CSS），Java 关键字/字符串/注释/注解上色；返回 `htmlPath` 与首屏 `snippet`。

### 7.15 批量队列

```json
{ "iOwnTheRights": true, "mode": "batch",
  "jobs": ["D:/mods/a.jar", "D:/mods/b.jar", "D:/mods/c.jar"],
  "outputDir": "D:/batch-out", "batchConcurrency": 2 }
```

返回 `id` 与 `statePath`。之后：

```json
{ "iOwnTheRights": true, "mode": "batch-status", "batchId": "<id>" }
{ "iOwnTheRights": true, "mode": "batch-control", "batchId": "<id>", "batchAction": "pause" }
```

队列在插件进程内后台推进，状态 JSON 落盘；取消后已完成的产物保留。

进程重启后遗留的 `running` 会被标成 failed 并置为 paused。`batchAction: "recover"` 把 failed/cancelled 的 job 重新排成 `pending` 并解除暂停（返回 `recovery.requeued`、可复用的 `jobs` 与 `recovery.started`）；v1.2.0 起它同时**把 worker 重新挂上**，队列自己继续跑——除非没有剩余 pending 任务（`recovery.reason` 会说明），或用了一个没带执行器的调用方（库内部用法），那才退回「只改状态、返回 jobs 让你自己重排」的旧行为。

### 7.16 缓存与审计

第二次用同样的 jar + 同样的选项调用 `decompile`，报告会显示 `**Cache** hit <key>`、`durationMs: 0`（`force: true` 可绕过）。每次调用都会追加一行 JSONL：

```json
{"ts":"2026-11-15T03:0:0.000Z","tool":"decompile_mc_mod_jar","mode":"decompile","decision":"allowed",
 "target":"D:/mods/example.jar","sha256":"…","decompiler":"vineflower","outputDir":"D:/out"}
```

### 7.17 依赖清单（不需要 Java）

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "dependencies" }
```

返回 `**Dependencies**` 段：`minecraft — required · >=1.20.1 (fabric.mod.json)`、`fabricloader — required · >=0.15.0`，以及 optional / incompatible 条目。

### 7.18 类继承 UML

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "uml",
  "outputDir": "./uml", "umlFormat": "both" }
```

产出 `uml/<jar名>.puml`（`@startuml` … `@enduml`，含 `A <|-- B`）与 `.md`（按包分组的类型清单）。

### 7.19 元数据可视化 + 分层打包

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "metadata", "outputDir": "./meta" }
```

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "package",
  "outputDir": "./decompiled/mymod", "packagePath": "./mymod-src.zip", "includeResources": true }
```

zip 内固定三层：`sources/…`（反编译源码，slim 之后）、`resources/assets/…`、`meta/fabric.mod.json` + `meta/metadata.md`。

### 7.20 加密 jar 会被直接拦下

```json
{ "iOwnTheRights": true, "target": "./locked.jar", "mode": "decompile" }
```

```text
E_JAR_PROTECTED: Refusing to decompile: class files are encrypted or packed (1 bad class magic, 0 packer marker(s)). …
Hint: pass force:true only if you are certain you may analyse this jar; the output will be incomplete.
```

### 7.21 精简 + 历史

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "decompile", "slim": true }
```

```json
{ "iOwnTheRights": true, "mode": "history", "historyLimit": 10 }
```

`history` 不需要 `target`，返回 `**History** 12 record(s)` 与最近条目（时间 / 模式 / 是否成功 / 耗时 / 文件数）。

### 7.22 Mixin 关系清单（不需要 Java）

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "mixin" }
```

返回 `**Mixin analysis** 1 config(s), 3 class(es), 12 hook(s)`，每条 hook 带 `kind`（inject/redirect/modify-arg/…）、`member`、`target`、`at`（如 `INVOKE net.minecraft.client.gui.Screen#init`），同时写 `mixin-report.md`。被 `exclude` 命中的 mixin 类会跳过。

### 7.23 反编译失败时看字节码

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "bytecode", "className": "com.example.DemoMod", "limit": 3 }
```

`**Bytecode** com.example.DemoMod — 2 method(s), 96 instruction(s)`，正文逐条列出 `0: aload_0`、`invokedynamic #12 // StringConcatFactory` 这类指令，并带行号注释；这就是 `javap -c` 的输出形态（本插件不依赖 ASM，见 §10）。

### 7.24 字符串清单与风险扫描

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "strings", "minLength": 6 }
```

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "risks" }
```

`strings` 返回唯一字符串数与前 20 条（重复次数、出现类数），并写 `strings.json`/`strings.txt`；`risks` 按 `command|file-io|network|reflection|classloading|native` 分类，每条带 `severity` 与 `ClassName#method` 证据。

### 7.25 签名校验与类引用图

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "signature" }
```

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "graph", "graphFormat": "both" }
```

签名校验返回 `unsigned` / `valid` / `modified`（列出被篡改的条目，因为 `.SF` 是签在 manifest 摘要上的，单改条目必然失配）；有 `keytool` 时附带 Owner / Issuer / 有效期。`graph` 输出 `<jar>-graph.mmd` 与 `.md`。

### 7.26 Gradle 工程（可直接开进 IDEA）

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "decompile", "outputDir": "./out/demo" }
```

反编译成功后自动在 `out/demo` 写 `settings.gradle`、`build.gradle`（`sourceSets.main.java.srcDirs = ['.']`、`resources.srcDirs = ['resources']`、UTF-8、`-nowarn`）、`gradle.properties`、`.gitignore`、`README.md`。用 IDEA「Open」选中该目录即可索引源码；不需要时传 `"gradle": false`。缓存命中时同样会补写（缓存只存源码树）。

### 7.27 黑名单与 changelog

```json
{ "iOwnTheRights": true, "target": "./mymod.jar", "mode": "decompile", "exclude": ["com/example/internal/**", "**/*Mixin.class"] }
```

```json
{ "iOwnTheRights": true, "target": "./mymod-v2.jar", "mode": "changelog", "compareTarget": "./mymod-v1.jar" }
```

`exclude` 支持 `**`（跨目录）、`*`（单段）、尾部 `/`（整个子树）、点号写法（`com.example.*`）。若 `only` 里的类全被黑名单命中，工具会直接返回 0 文件并给出明确 warning，不会偷偷反编译整包。`changelog` 优先读 jar 内 `CHANGELOG*/CHANGES*/HISTORY*/NEWS*`；没有则与 `compareTarget` 旧 jar 做类集合 diff，生成「新增/删除类 + 条目数变化」摘要。

## 8. 报告字段

> 本节是逆向工具 `decompile_mc_mod_jar` 的报告。另外三个扩展工具（`mc_mod_audit` / `mc_mod_forward` / `mc_mod_bridge`）共用一套精简报告结构，见 §13.5；v0.10.0 的 8 个模式沿用同一结构，`data.mermaid` 与 `data.tables` 是主要可视化入口。

| 字段 | 说明 |
| --- | --- |
| `ok` / `mode` | 是否成功、调用的模式 |
| `copyrightNotice` | 固定版权声明（中英，随报告返回） |
| `jar` | `path`、`sizeBytes`、`sha256`、`entryCount`、`classCount`、`resourceCount`、`nestedJarCount`（`META-INF/jars/` 下每一个 payload）、`nestedJars`（最多 25 个名字）、`roots`（包名前缀） |
| `loader` | `type`（fabric/quilt/forge/neoforge/unknown）、`confidence`（high/medium/low）、`evidence`、`alsoDetected` |
| `metadata` | `modId`、`name`、`version`、`authors`、`description`、`license`、`environment`、`entrypoints`、`dependencies`、`accessWidener`、`loaderVersion`、`minecraftVersion`、`declaredMixinConfigs`、`manifest`、`notes` |
| `mixins` | `configurations`（file/package/compatibilityLevel/refmap/required/minVersion/injectorsDefaultRequire/classes[{name,binaryName,side}]）、`targets`（mixinClass→targetClass）、`targetClasses`、`totalMixinClasses`、`refmaps`、`warnings` |
| `environment` | `java{path,major,version,source}`、`vineflower{path,version,sizeBytes,source,hasMainClass}`、`issues[]`（探测失败原因，`inspect` 模式下不抛异常而是列在这里） |
| `mappings` | `source`、`format`、`mcVersion`、`origin`、`classes/fields/methods` 统计、`renamedFiles`、`rewrittenFiles`、`samples[{from,to}]` |
| `structure` | `className`、`matched`、`classes[{name,kind,modifiers,superName,interfaces,mixinTargets,fields,methods,totalFields,totalMethods,majorVersion}]`、`truncated` |
| `search` | `query`、`regex`、`caseSensitive`、`directory`、`filesScanned`、`matches`、`truncated`、`hits[{file,line,text}]` |
| `output` | `directory`、`filesWritten`、`totalBytes`、`durationMs`、`exitCode`、`command`、`logTail` |
| `warnings` / `nextSteps` | 提醒与建议（例如没有 refmap、没有 class、产物为 0 文件等） |
| `preflight` | `zipOk`、`entryCount`、`classCount`、`resourceCount`、`classMajorVersion`、`inferredJavaVersion`、`declaredMinecraftVersion`、`mcVersionCandidates`、`loader`、`obfuscation{verdict,score,signals,samples}`、`integrity{zeroByteEntries,signed,nestedJars,duplicateEntries,unsafeEntries}`、`risks[{level,code,message}]`、`recommendation[]` |
| `resources` | `outputDir`、`totalEntries`、`matched`、`written`、`totalBytes`、`types`、`entries[{path,sizeBytes,kind}]`、`truncated` |
| `diff` | `left`、`right`、`filesCompared`、`added/removed/changed/unchanged`、`entries[{file,status,addedLines,removedLines,hunks}]`、`htmlPath` |
| `preview` | `source`、`htmlPath`、`files`、`bytes`、`snippet` |
| `batch` | `id`、`statePath`、`total/pending/running/done/failed/cancelled`、`paused`、`cancelledAll`、`jobs[{id,jarPath,outputDir,status,error,filesWritten}]` |
| `decompiler` | `kind`、`label`、`path`、`version` |
| `vanilla` | `mounted[]`、`searched[]`、`warnings[]` |
| `cache` | `enabled`、`hit`、`key`、`reason` |
| `compliance` | `policy: "own-work-only"`、`confirmed`、`auditLog` |
| `mixinAnalysis` | `configs[{file,package,required,refmap,compatibilityLevel,plugins,common,client,server}]`、`classes[{className,targets,priority,hooks[{kind,member,annotation,target,at,ordinal,cancellable}],warnings}]`、`totalHooks`、`totalTargets`、`unresolved`、`markdownPath` |
| `bytecode` | `className`、`methods`、`methodsWithCode`、`instructionCount`、`text`（指令清单）、`warnings` |
| `strings` | `classesScanned`、`totalStrings`、`uniqueStrings`、`entries[{value,classes,occurrences}]`、`outputPath` |
| `risks` | `classesScanned`、`findings[{severity,category,className,method,evidence}]`、`counts`、`bySeverity`、`highest` |
| `signature` | `status`、`signed`、`signers[{owner,issuer,validFrom,validTo}]`、`entriesChecked`、`modifiedEntries[]`、`missingEntries[]` |
| `graph` | `nodes`、`edges`、`packages`、`mermaid`、`mermaidPath`、`markdownPath` |
| `changelog` | `source`（jar/diff/none）、`file`、`text`、`diff{addedClasses,removedClasses,summary}`、`markdownPath` |
| `gradle` | `projectDir`、`files`、`skipped`、`name`、`languageLevel` |

## 9. 故障排查

### 9.1 错误码

> 工具抛错时，宿主的可见文本只有 message，因此插件会把 `hint` 以 `Hint: …` 追加到 message 末尾（错误码 `code` 保持不变，供程序判断）。看到 `Hint:` 直接照做即可。

| 错误码 | 含义 | 处理 |
| --- | --- | --- |
| `E_OWNERSHIP_NOT_CONFIRMED` | 未声明拥有版权/授权 | 确认是自己的模组后传 `iOwnTheRights: true`；否则停止 |
| `E_BAD_ARGUMENT` | 参数类型/取值非法 | 按报错里的字段名修正 |
| `E_JAR_NOT_FOUND` | jar 路径不存在 | 检查路径；相对路径基于会话工作目录，建议用绝对路径 |
| `E_JAR_NOT_A_FILE` | 路径是目录 | 指向 `.jar` 文件 |
| `E_JAR_INVALID` | 不是合法 ZIP/jar（或被加密/分割） | 用 `unzip -t` 复核；按报错 hint 重新下载该 jar |
| `E_JAR_PROTECTED` | jar 的 class 被商业加固/加密（`preflight` 判 `encrypted`），默认拒绝反编译 | 确认你有权分析后传 `force:true`；否则删除该 jar。工具不提供任何解密能力 |
| `E_JAR_TOO_LARGE` | 超过配置 `maxJarMb`（默认 2048 MB） | 确认 jar 合法后调大 `maxJarMb`（0 关闭上限）；或只打包/解压需要的子集 |
| `E_CLASSFILE_INVALID` | 不是合法 Java class 文件 | 确认 `structure`/mixin 读到的是 class 而不是资源；必要时先 `inspect` 看 `classCount` |
| `E_MAPPINGS_MISSING` | 需要映射但没给/下不到 | 传 `mappingsPath`（离线）或 `mcVersion` + `mappingsSource` |
| `E_MAPPINGS_INVALID` | 映射文件解析失败 | 换官方 ProGuard/TSRG/TINY 文件；确认没有下成 HTML |
| `E_MAPPINGS_UNAVAILABLE` | 下载映射表失败（网络/版本不存在） | `auto` 模式下，Forge 没有 mcp_config 的版本会自动降级为 Maven 官方映射。若加 `mappingsSource=auto` 仍失败，显式改成 `mojang`，或 `mappingsSource=file` + `mappingsPath` 离线提供 |
| `E_JAVA_MISSING` | 找不到 Java | 装 JDK 17+，设 `JAVA_HOME` 或用 `javaPath` 指定绝对路径 |
| `E_JAVA_TOO_OLD` | Java 主版本 < 17 | 升级 JDK，或 `javaPath` 指向 17+ |
| `E_VINEFLOWER_MISSING` | 找不到 vineflower.jar | 按报错 hint 下载到 `<plugin>/vendor/vineflower.jar`，或传 `vineflowerPath` |
| `E_VINEFLOWER_INVALID` | 文件存在但不是 Vineflower | 重新下载（约 1.6 MB）；检查是否下成了 HTML 页面 |
| `E_OUTPUT_EXISTS` | 输出目录非空且未允许覆盖 | 换目录、清空目录，或 `overwrite: true` |
| `E_OUTPUT_NOT_WRITABLE` | 输出路径不可写/是文件 | 换可写目录；`outputFormat=jar` 时目标不应是已存在的目录 |
| `E_DECOMPILE_FAILED` | Vineflower 退出码非 0，或产出 0 文件 | 看 `logTail`，对照 9.2 |
| `E_DECOMPILE_TIMEOUT` | 超过 `timeoutMs`（已强杀进程树） | 调大 `timeoutMs` / `maxHeapMb`，或缩小范围（`only`） |
| `E_CANCELLED` | 调用被取消（`exec.signal` 触发） | 重新调用 |
| `E_INTERNAL` | 未预期异常 | 带 `detail` 反馈 |
| `E_DECOMPILER_MISSING` | 指定/解析不到反编译器 jar | 按提示下载到 `vendor/`，或改用 `decompiler: "vineflower"` |
| `E_DECOMPILER_INVALID` | 该 jar 不是有效反编译器（太小、不是 zip、缺主类） | 重新下载官方产物 |
| `E_BATCH_NOT_FOUND` | `batch-status`/`batch-control` 找不到队列状态 | 检查 `batchId` 或状态文件路径 |
| `E_BATCH_INVALID` | 批量参数不合法（`jobs` 为空、并发超范围等） | 检查 `jobs` 与 `maxConcurrentTasks` 配置 |
| `E_PREVIEW_EMPTY` | `preview` 找不到任何 `.java` | 先运行 `decompile`，或用 `outputDir` 指向已有源码树 |
| `E_AUDIT_DISABLED` | `enableAudit: false` 时调用了 `mc_mod_audit` | 在 profile 配置里打开 `enableAudit`，或别调这个工具 |
| `E_FORWARD_DISABLED` | `enableForward: false` 时调用了 `mc_mod_forward` | 打开 `enableForward` |
| `E_BRIDGE_DISABLED` | `enableBridge: false` 时调用了 `mc_mod_bridge` | 打开 `enableBridge` |
| `E_WORKSPACE_DISABLED` | `enableWorkspace: false` 时调用了 `mc_mod_workspace` | 打开 `enableWorkspace` |
| `E_DEEP_ANALYSIS_DISABLED` | `enableDeepAnalysis: false` 时调用了 audit 的 6 个深度模式（`taint-flow` / `flatten-recover` / `reachability` / `impl-graph` / `bytecode-rules` / `encrypted-constants`） | 打开 `enableDeepAnalysis`；或改用非深度模式（其余 20 个不受影响） |
| `E_ENGINEERING_DISABLED` | `enableEngineering: false` 时调用了 forward 的 8 个工程化模式（`build-matrix` … `cross-platform-precheck`） | 打开 `enableEngineering`；或改用非工程化模式（其余 16 个不受影响） |

### 9.2 常见现象 → 处理

| 现象（`logTail` 关键词） | 原因 | 处理 |
| --- | --- | --- |
| `java.lang.OutOfMemoryError` | 堆不足 | `maxHeapMb` 调到 4096 / 8192 |
| `UnsupportedClassVersionError` | Vineflower 的 Java 版本低于 class 版本 | 换更高版本 JDK（如模组是 Java 21 编译，用 JDK 21+） |
| `ClassNotFoundException` / `Cannot find class` | 缺少依赖 | 把 Minecraft jar、加载器 jar、依赖模组加入 `extraLibs` |
| 源码里全是 `var10000` / 一堆 `switch` | 原始 jar 已被混淆（ProGuard/Allatori） | 反编译只能还原控制流；这属于混淆对抗，须确认授权，且不要用于他人闭源模组 |
| `filesWritten: 0` | `only` 模式写错、jar 内没有 class | 去掉 `only` 先用 `inspect` 看 `classCount` |
| 报告 `loader.type = unknown` 且 `confidence = low` | 不是标准模组结构 / 极老版本 | 看 `warnings` 与 `jar.roots` 人工判断 |
| `refmaps: []` / `warnings: refmap ... yielded no mixin targets` | refmap 缺失或不在 jar 内（生产 jar 常见） | 直接读 mixin 源码里的 `@Mixin(Target.class)` |

### 9.3 本机装不上的特例：pnpm 供应链策略拦截

在本机（DSH desktop profile）执行 `install_bundle` 时，pnpm 在**校验既有 lockfile** 阶段失败：

```text
[ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION] 4 lockfile entries failed verification:
  @michengai/dsh-pua@1.0.8
  @michengai/dsh-skills-manager@1.2.35
  dsh-ops@0.5.0
  dshmarket@1.73.12
```

这与本插件无关（4 个包都是 profile 里**已安装**的第三方插件），是 profile 的 `minimumReleaseAge` 策略拒绝"太新"的版本。两种修法（任选其一，前者由工具日志建议）：

1. 重建 lockfile：`cd ~/.dsh/profiles/desktop && pnpm clean --lockfile && pnpm install`，再重试 `install_bundle`；
2. 把上述 4 个**精确版本**加进 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude`（该文件已有一长串同类豁免），再重试 `install_bundle`。

> 这两步都会改动 profile 的依赖策略/锁文件，属于用户决策，插件不会自动执行。插件本身的正确性已由 `test/smoke.mjs`（真跑 Vineflower）与 `test/load.mjs`（真实 `apply()` 注册路径）覆盖。

> **本机实测结论（2026-11-06，pnpm 11.28.5）**：修法 1 **无效**——删掉 `pnpm-lock.yaml` 后重建，产出的锁文件与原文件**逐字节相同**（4690 行、0 处 diff），仍然报同样 4 个包违规。原因是 pnpm 在**解析阶段**就会选中这些新版本，`minimumReleaseAge` 只做**事后校验**，所以光重建锁文件改变不了结果。最终采用修法 2（4 个精确版本豁免）后 `pnpm install --lockfile-only` 通过（`✓ Lockfile passes supply-chain policies (499 entries)`），`install_bundle` 随即成功：`stage:enable, enabled:true, changed:true`。

### 9.4 安装成功后的实际形态

- profile `package.json` 里出现 `"dsh-mc-decompiler": "link:D:/works/dsh-mc-decompiler"`，`dsh.profile.bundles` 末尾追加 `dsh-mc-decompiler`；
- `~/.dsh/profiles/desktop/node_modules/dsh-mc-decompiler` 是指向本仓库的 **symlink**，所以**重新 `npm run build` 后改动立刻落到 profile**，但宿主已把模块缓存进内存；
- 让新代码生效要重新加载插件（无需重启整个应用）：

  ```text
  plugin_manager { action: "set_plugin", target: "include:dsh-mc-decompiler", enabled: false }
  plugin_manager { action: "set_plugin", target: "include:dsh-mc-decompiler", enabled: true }
  ```

  注意 `target` 必须写 **`include:dsh-mc-decompiler`**（带 `include:` 前缀的 entryId）；只写包名会报 `unknown-plugin`。

## 10. 已知限制

- **只反编译 jar 里真实存在的类**；`extraLibs` 只用于解析引用，不会把 Minecraft 源码一并产出。
- **不解析 Java 源码**：`inspect` 只读元数据/配置，外加 mixin 类上的 `@Mixin` 注解；要看类结构用 `mode="structure"`，它读 `.class` 常量池但不依赖 Java/Vineflower。
- **不展开 jar-in-jar**：Fabric 的 `META-INF/jars/*.jar` 只列在 `jar.nestedJars` 里，需要时单独反编译。
- Vineflower 对 Kotlin/Scala 产物、混淆产物、record/sealed 等新语法的还原质量不如 javap 精确，属工具固有限制。
- 映射表是**可选**能力：不传 `mappingsSource`/`mcVersion`/`mappingsPath` 时不会联网，行为与旧版一致。
- 联网只发生在映射表下载（Mojang piston-meta、Forge/NeoForge Maven、Fabric Maven），不会下载 Minecraft/加载器 jar，也不会自动更新 Vineflower；下载缓存在 `~/.dsh/cache/dsh-mc-decompiler/mappings`，可用 `refresh: true` 强制重下。
- 反混淆只改**名字**，不改字节码语义：普通字符串里的类名/成员名（日志文案、资源键、反射键）一律保留；只有 mixin 注解参数里的成员引用会按 `rewriteMixinStrings` 处理（默认跳过 `remap = false`，因为那串名字是运行时逐字匹配的目标）。
- 重命名后注解数组里可能出现同一个成员的两种拼写（`{"canEnchant", "m_6081_"}` → `{"canEnchant", "canEnchant"}`），工具会自动去重成一项，因为这属于重复声明而不是「注入两个目标」。
- 成员改写只做**能确定**的那部分：同一个 SRG 名在不同 owner 下对应多个可读名、或映射目标是编译器合成名（`lambda$…$0`、`access$100`）时跳过不改——宁可留原 SRG 名，也不写出编译不过的代码。
- SRG 映射只对 Forge/NeoForge 的 1.17+ 版本准确；更老的版本请用 MCP/TSRG 本地文件（`mappingsSource: "file"`）。
- 报告与日志有长度上限（如 `logTail` 40 行、列表截断），完整输出看 `outputDir` 里的文件。
- **默认拒绝超过 2048 MB 的 jar**（配置 `maxJarMb`，0 关闭）：这是防「超大文件卡死 Agent」的护栏，不是能力限制。
- **映射缓存有 TTL 与容量上限**（`cacheMaxAgeDays` 30 天、`cacheMaxMb` 512 MB，0 关闭），清理发生在每次 `loadMappings` 前，按 mtime 从最旧删起。
- **Minecraft 26.1+ 不再发布官方映射**：`mappingsSource: "mojang"` 会报 `E_MAPPINGS_MISSING`；`srg` 还能拿 `mcp_config`，但没有 Mojang 表时只能在 `warnings` 里提示「成员名仍是 SRG」，不会静默成功。
- **空 jar / 截断 jar / 纯嵌套 jar 有专门诊断**：`E_JAR_INVALID` 带「重新下载」hint；只有 JiJ 子包时报告会写「N 个嵌套 jar，请单独解出反编译」。
- **未在 `fabric.mod.json` 里声明的 accesswidener** 会从条目列表兜底识别，并在 `metadata.notes` 里注明来源。

### v0.3.0 追加限制

- **合规"确认弹窗"**：DSH 工具没有模态弹窗 API，因此合规确认实现为：①`iOwnTheRights` 为必填参数，缺失/`false` 直接拒绝；②每次调用写 JSONL 审计日志（默认 `~/.dsh/logs/dsh-mc-decompiler/audit.jsonl`）；③报告里返回 `compliance` 段。它是一道"看得见、留得下"的闸门，不是 UI 弹窗。
- **原版 jar 自动下载默认关闭**：`downloadVanillaJar: true` 目前只做提示；原版 jar 体积大且版权敏感，请自行放入 `.minecraft/versions` 或用 `extraLibs` 指定。
- **Fernflower 忽略 `only`**、**CFR/Procyon 不支持 `only`**：这三家会把整 jar 都反编译，只有 Vineflower 能只处理指定类。
- **批量队列**在插件进程内后台推进，DSH 重启后未完成的 job 在下次 `batch-status` 时会被标记为 failed 并置为 paused（不会假装还在跑）。
- **diff 与 preview 只处理 `.java`**；资源差异请用 `mode="diff"` 之外的目录工具，或先 `mode="resources"` 解包再比。
- **任务缓存只缓存源码产物**，不缓存 jar 本身；默认目录 `~/.dsh/cache/dsh-mc-decompiler/tasks`，按 `taskCacheMaxAgeDays`/`taskCacheMaxMb` 自动清理。

### v0.4.0 追加限制

- **加密/加固只识别不解密**：命中 `encrypted` 的 jar 默认拒绝反编译（`E_JAR_PROTECTED`），`force:true` 也只得到残缺产物；商业保护方案不在支持范围。
- **混淆判定是启发式**：短类名与 `class_123` 占比只是提示，可能把混淆严重的正常模组判成 `lightly-obfuscated`，不阻断。
- **`slim` 不分析引用关系**：只删空文件、`package-info`、只有 import 的文件和字节级重复文件，可能留下未被引用的类。
- **UML 只表达继承/实现**：不画字段关联，默认最多 4000 个类。
- **依赖只读元数据**：不解析字节码引用，JiJ 内嵌依赖写在 `notes`。
- **`package` 的 `sources/` 依赖已有反编译目录**：目录不存在时 zip 只有资源与元信息（带 warning）。
- **历史日志 best-effort**：写盘失败不影响调用，极少数情况下会缺记录。
- **`history` 模式不需要 `target`**，其余模式（除 `batch` 三兄弟）仍必填。

### v0.5.0 追加限制

- **不使用 ASM**：字节码预览是自写反汇编器（`src/core/bytecode.ts`，opcode 全表 + switch/wide/invokedynamic），输出与 `javap -c`/`ASM TraceClassVisitor` 同形，但**不输出 StackMapTable / 调试局部变量表**，也不做常量池重排。
- **签名校验的边界**：只校验 manifest 里声明的摘要（`*.SF` → `MANIFEST.MF` → 条目），能发现"改条目"和"改 manifest"；不做完整 PKCS#7 验签（需要 BouncyCastle 级别的 ASN.1 解析），证书信息靠 `keytool`，没有 JDK 时只有一个 `certificateTool` 说明。
- **Gradle 工程是脚手架**：只含 java 插件、目录映射与依赖注释；不含模组开发所需的 ForgeGradle/Architectury Loom 插件版本锁定，第一次 `gradlew build` 前需要自行补全（脚手架 README 里写了每个加载器的坐标）。
- **Mixin 注入点解析基于注解字面量**：`@At` 被 classfile 拍平后是字符串数组（如 `"INVOKE"`、`"Lnet/minecraft/...;method()V"`），`@At constant = @Constant(...)` 这类嵌套注解只保留外层的 `INVOKE`/字段名，不做逐参数还原。
- **黑名单只作用于本工具的行为**：`exclude` 影响反编译、strings/risks/graph/mixin 分析；不会改动 jar 本身，也不影响 `inspect` 的元数据读取。
- **并发闸门是进程内**：`maxConcurrentTasks` 限制同一 DSH 进程内同时运行的后端数量；批量队列用了独立 worker 文件，实际并发仍受 `batchConcurrency` 控制。

### v0.6.0 追加限制（撰写模块）

- **不保证一次编译通过**：模板对齐目标版本的 API 形态（注册持有者、`ResourceLocation` 工厂、配置 spec、事件总线包、1.21 单数标签目录），但注册链、事件优先级、配方格式仍需按你的模组实际情况调整；请在本地 IDE 里 `gradlew build` 后按报错修。
- **目标矩阵刻意很窄**：v2.0.0 起支持 forge 1.20.1、neoforge 1.20.4 / 1.20.6 / 1.21.4 / 1.21.1 / 1.21.11、fabric 1.20.1 / 1.21.1 / 1.21.4。其它版本直接报 `E_TARGET_UNSUPPORTED` 并列出支持矩阵——不猜测 API 差异，避免生成"看起来对、编译不过"的代码。Fabric 的 loader / yarn / fabric-api 版本在本机无外网，按已知版本写进模板并标注需自行核对。
- **不生成资源**：`assets/<modid>/models`、`blockstates`、`lang` 需要自行补，报告里的 next steps 会提醒。
- **不下载 Gradle / JDK / Minecraft / 加载器**：脚手架只写文本文件，`gradlew` 需要你本地已有；插件不会联网拉取构建工具链。
- **`check` 是启发式**：基于正则与符号表，能抓错加载器 import、过期 API、缺 import、括号不平衡、命名不一致；不做完整语法树解析，也不保证"0 error = 能编译"。
- **`referenceDir` 只借鉴风格**：读取缩进与版权头，不复制类、不复制方法体（原创闸门 `iUnderstandOriginality` 必填为 `true`）。
- **撰写与逆向相互独立**：`enableAuthoring:false` 时撰写工具不注册，其余工具照常；撰写模块不依赖 Java、不读 jar、不写审计日志（审计只记逆向调用）。

### v0.9.0 追加限制（审计 / 正向开发 / 联动）

- **审计不反编译、不执行、不联网**：只读 `.class` 常量池与 Code 属性；混淆判定、字符串加密判定、反射链都是**带信号的启发式**，报告里给出置信度与命中信号，不是证明。
- **强加密不支持静态还原**：命中 `Cipher`/`SecretKeySpec`/RC4/AES 时只判 `strong-encryption` 并提示需动态方案，不尝试模拟解密。
- **原生库只报告**：`native` 模式列签名、调用点、`System.load*` 与 jar 内库文件，不审计 `.so/.dll` 内部实现。
- **正向工具默认 `write: false`**：一个文件都不写，需要显式 `write: true`；它也不跑 Gradle、不装依赖、不访问网络（`update-check` 只生成代码，生成的代码才是 opt-in 的网络调用）。
- **生成物是起点不是成品**：JEI/EMI 模板、配置界面、数据包 JSON、多加载器脚手架都留 `TODO`；`multiloader` 的加载器插件版本、`update-check` 的仓库 slug 是占位符，需对照官方 MDK 与你的仓库改。
- **`cleanup` 只写副本**：输出到 `<sourceDir>-template`，输入树永不被改；映射表重命名沿用逆向工具的 `loadMappings`，离线可传 `mappingsPath`。
- **`guard` 是逐行 lint**：识别 exec/ProcessBuilder/exit/forName/setAccessible/URL/绝对路径/sleep 等基线写法，不做数据流分析；规则可在 `mc-mod-guard-rules.json` 里改，成品仍建议用 `audit mode="rules"` 复核。
- **三个新工具各自独立注册**：`enableAudit`/`enableForward`/`enableBridge` 单独关任何一个，其余工具（含既有逆向/撰写/维护）都不受影响。

### v0.10.0 追加限制（结构分析）

- **`cfg` / `callchain` 只读字节码**：`invokedynamic` 里的 lambda 目标、反射调用、接口动态分派都不在图上；`cfg` 每个方法默认最多 80 个基本块（`maxNodes` 可提到 120），`callchain` 默认最多 120 个类。
- **`locate` 是符号匹配**：崩溃报告里若是混淆名，只能靠 simple name 与字面量去凑；分数只用于排序候选类，不是崩溃归因。
- **`constants` 只认真实 push**：字符串认 `ldc`，数字认 `const_*`/`bipush`/`sipush`。javac 把 `"a"+x` 编成 `makeConcatWithConstants` 的配方串，单独 `ldc` 不到就不会命中（会明说）。
- **`mixin-conflict` 只比声明期钩子**：运行期拼出来的目标、refmap 重映射后的真实目标不追；**同 jar 内冲突降级为 warning**（作者自己安排的顺序可能有意），跨 jar 才 error。
- **`registry-graph` / `config-drift` 是正则 + 栈**：不是 Java 解析器，跨文件的 `DeferredRegister` 传递、循环里批量 `register`、Kotlin 源码都不覆盖。
- **`version-diff` 是签名级**：方法体全改但签名不变时**不报**（那属于行为变化，用 `bytecode-diff`）；注解变化、包私有类内部重排也看不到。
- **8 个新模式不新增工具与开关**：它们挂在已有三个工具下（audit 8→13、forward 8→10、bridge 3→4），开关与 system prompt order 均未变。

### v0.11.0 追加限制（深挖与工作区）

- **`dataflow` / `interpret` 共用一个迷你解释器**：long/double 按单栈槽建模（`dup2`/`pop2` 等同 `dup`/`pop`），数组按值拷贝，`ldc` 数字常量在反汇编里是 `constant #n` 因而不模拟；dataflow 遇未建模 opcode 或条件分支就清栈并记 `DATAFLOW_GAPS`（宁可忘记也不留错来源）。
- **`interpret` 宁拒不猜**：只跑「全 opcode 可建模」的静态方法（参数 ≤2），`athrow`/`monitorenter` 或任何未支持指令立即 `INTERPRET_UNSUPPORTED`；命中 `javax.crypto`/`Cipher`/`AES` 等只标 `INTERPRET_STRONG_PROTECTION`，**绝不脱壳、不解密强保护**。
- **`obfuscation-pipeline` 的难度分是启发式加权**（各层权重相加后截到 100），用于横向比较「谁更难」，不是可复现的破解成本；水印只认 12 种已知 packer 的字符串/资源名。
- **`mixin-trace` 的 vanilla 侧只做标签**：目标类不在 jar 里时节点标 `(not in this jar)`，不假装读过原版；`@Overwrite` 没有 `method=` 时成员名可能显示 `?`。给 `compareJarPath`（v1.4.0 起）时另一半 jar 的类会并入同一张索引，调用边标 `(partner jar)`，只有出了两个 jar 才算 external；v1.6.0 起 partner 自己的 mixin 钩子也一起追踪（注入节点标 `(partner jar)`、`TRACE_CHAIN` 前缀 `[partner]`）。
- **`arch-map` 按包名分组，不是声明模块**：`module-info`、Gradle 子项目边界不参与；引用边只来自常量池里直接出现的类引用。
- **`semantic-rules` 只推理「值从哪来」**：污点标志来自「该引用的参数含非字面量」；不推理「值变成什么」，也不做路径敏感分析；自定义规则匹配的是 `owner.name` 子串。
- **`platform-wrapper` 只写 seam**：`IPlatform` + 每个 loader 的实现 + `META-INF/services` 注册 + 文档，不写注册表、不碰网络；合并 source set 的方式取决于你的构建脚本。
- **`semantic-migrate` 只报告不重写**：10 条知识库规则命中后给出 before→after 片段与工作量排序，代码改动由你确认（`exportPath` 可导出 markdown 计划）；规则库按 `loader` 与 `mcVersion` 过滤，未知版本不猜。
- **`branch-tests` 的期望值是 TODO**：只从字节码可见的条件（比较边界、`switch` 分支、null 检查）反推入参，断言用 `assertDoesNotThrow`；「正确结果」只有你知道。
- **`perf-scan` 是行级扫描**：靠 `{`/`}` 栈判断「在哪个方法、是否在循环里」，同名 POJO 方法也会被算作 hot；`PERF_BLOCKING_SLEEP` / `PERF_MAIN_THREAD_IO` 是 error 级，所以有命中时 `ok` 为 `false` 属设计。
- **`pack-optimize` 只做无损**：PNG 仅重压缩 IDAT（像素不变），缩放/调色板只给建议；`apply: true` 才写回文件。
- **`extract-logic` 只整类复制**：先跑 `cleanup` 去残留；glue 类里的纯方法只报告不自动剪切；产物带强版权头，原 licence 仍管辖。
- **`semantic-diff` 比形状不比语义**：靠 token 形状的 Jaccard 分档（identical / rewrite / modified / logic-changed），不是证明；两棵树都必须有源码。
- **`mc_mod_workspace` 是本地存储**：索引与文件落在 `MC_WORKSPACE_HOME`（默认 `~/.dsh/mc-workspace`），只存路径、名称与笔记，**不复制源码**，除非你显式 `add-draft`；`explain` 的 14 条知识库覆盖常见崩溃与 mixin/注册表/映射问题，未命中时给通用三段排查而不是编造原因。
- **第 7 个工具带来第 7 个开关 `enableWorkspace`**：关掉只少这一个工具；其余六个的开关与 order 不变。

### v0.12.0 追加限制（深度静态分析 + 大型工程化）

- **深度六模式都在「静态可见」范围内**：不脱壳、不做运行时动态调试、不反编译 VM 虚拟机的自定义字节码。超出能力时给明确的 `*_UNSUPPORTED` / `FLATTEN_UNSUPPORTED` / `ENC_UNRESOLVED` 而不是猜。
- **`taint-flow` 的 source/sink 是固定表 + 线性扫描**：表覆盖 `System.getenv/getProperty`、`Reader/Scanner/InputStream`、`Files.read*`、`FriendlyByteBuf#read*`、`net/minecraft/network/protocol/*#get*`、servlet 与常见 sink（exec / `ProcessBuilder.start` / `System.load` / 文件写 / SQL / 反射 / 网络 / 反序列化 / `Cipher`）；不做路径敏感分析，`String.equals("allowlist")`、`Integer.parseInt` 之类只当作「被校验过」的一次计数（`validated`），不证明校验正确；未建模 opcode 清栈并计 `TAINT_GAPS`。
- **`flatten-recover` 只还原 local-variable dispatcher**：识别「`switch(state)` + case 内 `const → istore <stateVar>`」这一种平坦化；case 数 >64 或 state 来自方法调用/算术时判定为 VM/解释器并 `FLATTEN_UNSUPPORTED`。还原出的 `order` 是控制流顺序提示，**不重写你的字节码**。
- **`reachability` 把未建模 opcode 当 fallthrough**：`jsr`/`ret`、部分 `invokedynamic` 语义不建模；异常边只在「受保护区可达」时加入；`UNREFERENCED_METHOD` 只对 private 且名字不出现在任何字符串常量里的方法报——反射/`MethodHandles` 调用看不到，可能有假阳性。
- **`impl-graph` 只看 jar 内声明**：外部接口（原版 MC、依赖库）只作标签节点，不读它们的字节码；反射、`ServiceLoader`、运行时生成的实现类不在图上。
- **`bytecode-rules` 证明的是指令顺序，不是数据流语义**：规则里 `any` 步骤按 `minGap..maxGap` 跳，普通步骤允许隐式 gap（末尾步骤必须相邻）；它不能证明「这个参数确实来自那条指令」，那要 `taint-flow`。
- **`encrypted-constants` 只解指令流里看得见的常量**：数组拆分（`newarray` + index/value 常量对）、异或（`ixor` 前 5 条内的常量键）、Base64/hex 字面量、Base64 分段拼接；键在运行时计算（`System.currentTimeMillis`、`getClass().getName()` 之类）就 `ENC_UNRESOLVED`，不解密 AES/RC4 级保护。
- **`build-matrix` / `ci-pipeline` 的版本号是占位符**：NeoForge / Forge / Gradle 插件版本带 `// TODO: pin` 注释，`gradlew` 是否存在只做提醒（`CI_NO_GRADLE_WRAPPER`），不下载也不执行 Gradle。
- **`semver` / `api-compat` / `mkdocs` 共用同一个轻量解析器**（`apisurface.ts`）：按声明递归（v2.14.0 起 Kotlin 侧、v2.15.0 起 Java 侧），先定「这个声明到哪结束」再分类，类型体里的嵌套类型也读；注解、泛型被压平成 simple name，构造器链只部分可见。**认不出的类型一律留空，空类型不参与比较**（未知 ≠ 已知）：这样「表达式体改写成显式返回类型」这类等价改写不会被当成破坏，代价是真正的类型改动若恰好落在读不出的一侧就会被漏报——`api-compat` 报的是**保守的破坏清单**（漏报可能，误报较少）。v1.9.0 起顶层声明按它编译到的文件门面类读（`Utils.kt` → `UtilsKt`），`when`/`if` 只在全部分支落成同一类型时才给类型；v1.10.0 起扩展函数的接收者按 JVM 规则算作第一个参数（`fun Block.reset(n: Int)` 就是 `reset(Block, int)`），写成声明类型参数的返回类型算未知；v1.11.0 起泛型参数不再拍平（`List<String>` 不会读成 `List`），比较期把装箱、raw 类型与通配符当作等价；v1.12.0 起 `typealias` 按 Kotlin 的名字解析顺序跟随（本文件 → 本包 → 显式 `import` → 唯一的 `.*` 导入），别名 body 用**声明文件**的作用域，跨包别名链也能收敛；v1.13.0 起数组按形状比较（`ByteArray` 就是 `byte[]`、`Array<String>` 就是 `String[]`），但 `IntArray` 与 `Array<Int>` 仍是两个类型；v1.14.0 起写成 `demo.types.RegistryRef` 的限定名也会在它那个包里解析，import 不参与；空安全标记在读到时丢掉（`String?` 与 `String`、Java 的平台类型是同一个类型），类型外面多写的括号也一并剥掉。v1.16.0 起函数类型里带泛型不再被截断（`(List<String>) -> Unit` 整条读出来，改前截在 `>`），星投影（`Foo<*>`）与 Java 通配符（`Foo<?>`）都读成 `?`，`?` 接受任何参数，所以 `Foo<*>` 与 `Foo<Any?>` 同格。v1.17.0 起值类按它包住的类型参与比较（`@JvmInline value class Meter(val value: Int)` 的 `take(Meter)` 与 Java `take(int)` 是一个签名），但只在按值传递的位置折：泛型参数、数组、函数类型里 JVM 会装箱，类名保持不动；两个包用不同底层类型声明同一个名字时不折。v1.19.0 起注解的参数会被读：`@JvmName("takeNow")` 的方法按 `takeNow` 入表，扩展属性上的 `@get:` / `@set:` 分别改 getter 与 setter 的 JVM 名 —— 这些正是 Java 调用方链接的名字，所以改名不会被报成移除。v1.20.0 起 `const val` 的字面量值也会被记下（值被编译器内联进每个调用点，改值比改类型更隐蔽），值变化列进 `changed constants` 而不是 breaking；`@JvmOverloads` 的每个尾部默认值产出一个 Java 入口点，合成 `$default` 桥不进表面，单独加或删默认值不算变化。v2.0.0 起 `compareTarget` 可以指向一个编译好的 jar：旧侧直接读字节码（public / protected、去掉 synthetic 与 bridge、保留泛型的 `Signature` 信息、按 `comparableType` 归一），比的是「编译过的消费者真正链接到的东西」。v2.1.0 起泛型变型按它编译到的上界参与比较：Kotlin 的 `List<out Foo>` 就是 Java 的 `List<? extends Foo>`、`List<in Foo>` 就是 `List<? super Foo>`，方向反过来或换一个上界都报破坏；`?` 只留给不携带信息的写法（星投影、无界通配符、`out T` 这种上界本身读不出的投影），一方有投影而另一方没有则不报（Kotlin 的 `List<Foo>` 参数到 JVM 可能就带 `? extends`），数组丢掉元素上的投影（签名里本来就是 `[L…;`）。v2.2.0 起类内属性也按它编译出的访问器读：`val count` 是 `getCount()`、`var` 再加 `setCount(int)`、`val isOpen` 是 `isOpen()`，只有 `const val` 与 `@JvmField` 仍是字段（它们真的有字段），顶层 `val` 落在文件门面类的静态访问器上 —— 这条让「Kotlin 源码 vs 它自己编出的 jar」不再报出一堆假破坏，代价是 Java 的 `public int width` 与 Kotlin 的 `val width: Int` 从此是两个链接目标，改写会被报成破坏。v2.3.0 起值类的装箱位置写成显式规则并被测试钉住：泛型实参、数组元素、可空类型、函数类型里都是包装类（`Box<Meter>` 不等于 `Box<Int>`、`Meter?` 不等于 `Meter`），只有按值传递的位置（参数、返回、接收者）才折成底层类型；同时 jar 里被 Kotlin 改名成 `take-<hashcode>` 的函数能认回源码的 `take`——`-` 不可能是作者写的标识符，所以只比第一个 `-` 之前的部分，而两个同底层值类的重载看起来一样，仍报为移除。v2.4.0 起函数类型也按它编译出的接口比：表面仍写 `(Int) -> String`，比较时折成 `Function1<Int,String>`；接收者是第一个类型实参（`String.(Int) -> Unit` 即 `Function2<String,Int,Unit>`），`suspend` 多一个 `Continuation<? super R>` 且结果槽是 `Object` —— 于是改接收者、改 suspend 从此都报，而源码对自己 jar 不再报描述符变更。v2.5.0 起值类的底层类型按编译器内联的样子读：链跟随到底（`value class Outer(val inner: Meter)` 就是 `int`，不是 `Meter`），声明在类型参数上的值类读成那个参数的上界、没有上界就是 `Object`（`kotlin.Result<T>` 的字段是 `Object`，`throwOnFailure(Result<T>)` 编成 `throwOnFailure(java.lang.Object)`），而值类一旦被当作另一种类型使用就装箱 —— 泛型实参、数组、函数类型、可空里都保留类名，所以 `(Meter) -> Unit` 里 `Meter` 的底层改了不报（那是对的），`StrId?` 这类可空引用型底层保持旧行为。同一版把主构造器里的 `val` / `var` 也按访问器读：它此前被读成字段，而且只在类没有花括号体时读得到，于是「Kotlin 源码 vs 它自己编出的 jar」对每个把状态放在构造器里的类都报 `getCount()` 被移除。v2.11.0 起词法改成整文件一次扫（`toolkit/mask.ts`）：Kotlin 的 raw string 与 Java 的 text block 都是跨行字面量，此前按行抹字符串、再让调用方用 `endsWith('/*')` 猜块注释状态，字面量里的孤立 `{` 会让后面的声明消失、孤立 `}` 会让成员出现在文件门面类上；掩码现在逐字符等长、行数不变，所以行号与 `indexOf`/`slice`/`fromColumn` 的算术一行都不用改。v2.12.0 起词法又多了一层可供下游用的产物（`toolkit/tokens.ts`）：`tokenizeSource()` 把文件切成带种类与坐标的 token，`space` / `comment` / `string` / `char` / `word` / `number` / `punct` 七类，只说「这是什么」不说「这意味什么」，并且**无损**（依次拼接即原文，`line` 从 1 起、`column` 从 0 起）—— 更重要的一条是它与掩码同一套分类：把三类文本 token 抹成空格就重建出 `maskSource`，这条在套件自己用过的 554 个文件上逐一对拍过。这一版没有任何调用点引用它，所以读法没有任何变化；它是把行扫描换成语法判断的地基。v2.14.0 起 Kotlin 侧换成声明级递归：声明结束在关掉体的 `}`、顶层 `;` 或「顶层换行且什么都没开着」，于是嵌套类型（任意深度）、`when`/lambda/`by lazy` 初始化器、跨行签名与跨行类头都读得出，v1.10.0 以来为这一类形状加的七条特例随之退休。v2.15.0 起 Java 侧同形状：声明结束在括号外的 `;` 或关掉自己那个体的 `}`（紧跟其后的 `;` 也归这一段，所以 `Runnable r = new Runnable() { … };` 仍是一条字段），`joinSignature` 与 `countBraces` 退休；`parseMember` 不再把每个 `(` 当参数表——`=` 在 `(` 之前就是初始化器，方法名不成立时退回字段（`Logger LOG = LoggerFactory.get();` 是字段），enum 常量区结束在体内第一个 `;`，常量可以带参数与体。两侧都仍不是 parser：只递归类型体，函数体里的类型不读。
- **`split-modules` 只按包分组**：不读模块化 `module-info`，不移动任何文件，只生成 `settings.gradle.kts` / 子模块脚本 / README；环依赖只告警（`SPLIT_CYCLE`）。
- **`refactor-patch` 生成的是注释补丁，不改逻辑**：审计 finding 只有类名 + 字节码偏移，没有你的源码行号，所以按「类名匹配源文件 + 行号夹紧」定位，补丁只插入 `// TODO(refactor): …` 注释，可 `git apply` 后人工改。
- **`cross-platform-precheck` 是文本规则**：10 条已知坑（loader import 泄漏、`new ResourceLocation`、`FMLJavaModLoadingContext`、`@Mod.EventBusSubscriber`、pattern switch 等）逐行匹配；`platforms/` 目录下的命中不计入共性风险（平台目录允许 import 自己的 loader）。
- **断点续跑是「已处理条目」清单，不是可回滚事务**：`mc_mod_audit` 的 `taint-flow` 通过 `checkpoint` + `resume` 每 20 条落盘一次；同名 mode+target 才续跑，中途改参数会新建而不是复用。
- **报告三层导出只裁剪、不重算**：`reportTier: summary` 截断 findings/files/tables 但保留全量计数；`raw` 只是原对象加上（可选）三份落盘文件（`.summary.md` / `.detailed.md` / `.raw.json`），不会重新跑分析。
- **两个新开关 `enableDeepAnalysis` / `enableEngineering`**：分别管 audit 的 6 个深度模式和 forward 的 8 个工程化模式；关掉时调用返回 `E_DEEP_ANALYSIS_DISABLED` / `E_ENGINEERING_DISABLED`，其余既有模式完全不受影响（版权闸门 `iOwnTheRights` 仍在最前面）。

### v1.0.1 维护轮修正后的边界（这些以前是缺陷，现在是明确行为）

- **常量池空洞不再让深模式崩**：`readPool` 里 `.map()` 会跳过稀疏数组的空洞，旧代码因此把 `undefined` 当字符串处理。现在数组稠密，且 `constantComment` 对越界 / `undefined` / 空串都做了判断——列表里出现的是 `// constant #27`、`// "text"` 这类真实注释，**不会再出现 `// undefined`**。
- **`strings` 的「像不像加密」被重新定义**：只有同时满足「≥20 字符、无空白、字符集是 base64 表、`%4==0`、大小写与数字配比合理、熵 ≥4」的字面量才算加密证据；SHA/MD5 摘要归 `kind:"hash"` 单独列出（`STRINGS_DIGEST_LITERALS`），不计入 verdict。解密方法要求**名字**像解密器（`decrypt`/`decode`/`deobf`/`unxor`…）或**类真的引用了 crypto 库**且方法名 ≤3 字符——普通 `unquote` / `sanitizePath` 不再被误报。代价是：熵很高但可读的长串（内嵌许可证、长驼峰标识符）现在一律不算，宁可少报。
- **`reachability` 的不透明谓词要求「两个操作数都是常量」**：`if_icmp*` 旧逻辑只看前一条指令，于是 `value.length() >= 2` 这类守卫被误报。现在双操作数都必须是常量，`if_acmp*` / `ifnull` / `ifnonnull` 一律不算。
- **取消一律抛 `E_CANCELLED`，不再返回部分报告**：6 个深模式原先 `break` 出循环后照常出报告，`semantic-rules` / `mixin-trace` 返回 summary 为 `aborted before scanning` 的报告——两者都让「没扫完」看起来像「没发现问题」。现在入口、`withScan` 与全部深模式统一抛错。
- **缓存键包含实际挂载的 classpath**：自动挂载的 vanilla jar 与 `extraLibs` 参与 `taskCacheKey`，`exclude` 本来就在键内；改任一项都会拿到新条目，不再复用按另一套 classpath 产出的源码。
- **只有嵌套 jar 的打包 jar 会被解释**：`classCount === 0` 且存在 `nestedJars` 时，`nextSteps` 直接说明「类在 N 个嵌套 jar 里，取一个再跑」，而不是让人怀疑工具坏了。

### v1.0.0 维护轮修正后的边界（这些以前是缺陷，现在是明确行为）

- **`outputFormat: "jar"` 只由 Vineflower / Fernflower 提供**：CFR 与 Procyon 只写源码目录，插件没有内置 zip 写入器，所以这两个后端遇到 jar 目标会**在启动前**报 `E_BAD_ARGUMENT`（旧版会先写出一堆文件再报「reported success but produced no files」）。要 jar 产物请用 `decompiler: "vineflower"`，或把 `outputFormat` 留在 `directory`。
- **jar 目标路径上已有目录时按内容区分**：空目录会被清掉后重写；非空目录报 `E_OUTPUT_EXISTS` 并保留原内容（旧版一律报「Output jar already exists」）。
- **扫描被上限截断会显式告警**：`maxClasses` / `maxClassBytes` 触发时报告里会出现 `SCAN_TRUNCATED`（含已扫 / 已跳过的类数），「没发现问题」的结论不再可能基于半个 jar。
- **`jei` / `emi` 生成的 `ResourceLocation` 随 target 变化**：1.20.1 / 1.20.4 用 `new ResourceLocation(ns, path)`，1.20.6 及以后用 `ResourceLocation.fromNamespaceAndPath(...)`；旧版对所有 target 都写工厂方法，1.20.1 / 1.20.4 的生成结果直接编译不过。
- **数据包目录的单复数按 1.21 切分**：`recipes/`→`recipe/`、`tags/blocks/`→`tags/block/` 是 1.21 的变化；1.20.5 / 1.20.6 仍是复数。作者模式的 `tagFolder` / `dataFolder` 与 forward 的 `usesSingularFolders` 现在用同一阈值（旧版作者模式误用 1.20.5）。
- **`build-matrix` 的 NeoForge 版本是显式表，不是三元链**：`NEOFORGE_PLUGIN` / `NEOFORGE_LOADER` 只列出 1.20.4 / 1.20.6 / 1.21.1 / 1.21.11；未列出的版本会拿占位值并报 `MATRIX_UNPINNED_LOADER`，不再静默套用最新 loader。
- **`bytecode-rules` 导出的文件可以原样导入**：裸 `ldc` / `branch` / `new` 步骤合法（匹配器本来就把它当「任意字面量」），只有裸 `invoke` 会被校验器记 `RULES_PROBLEM`。旧版校验器比匹配器严，导出即不可导入。
- **批处理队列重启后不会自己续跑**：状态落在 `<outputRoot>/.dsh-batches/<id>.json`，上个进程残留的 `running` 会被标成 failed 并置为 paused，恢复需要再次调用 `batch-control` 的 `resume`（runner 在内存里，不跨进程存活）。
- **合规日志只记反编译**：`~/.dsh/logs/dsh-mc-decompiler/audit.jsonl` 由 `decompile_mc_mod_jar` 写入（含 sha256 与后端），audit / codegen / migrate 不写。

### v1.1.0 新增能力与修正后的边界

- **JiJ 是显式可选**：`includeNestedJars` 默认 `false`，不开时报告、输出目录、提示文案与 v1.0.x 一模一样；开了才解包。payload 解压到父输出目录旁边的 `.nested-*` 临时目录，`try/finally` 保证后端超时、被取消、子 jar 损坏时也会删除。
- **父 jar 依然单独分析**：payload 是「追加」，不是「替换」。只有顶层真的 0 个 class 且父级反编译因此失败时，失败才被降级成 warning 并继续跑 payload——**有自己 class 的 jar 失败照旧抛错**。
- **审计侧合并成一份报告**：payload 的 findings 打上 `sourceJar`（渲染为 `(from META-INF/jars/x.jar)`），由父报告统一算计数、统一按 `reportTier` 导出，不会为每个 payload 各写一套文件。
- **合规日志现在会轮转**：`auditLogMaxMb`（默认 10，范围 1–1024）触发后归档成 `.1`…`.5`（保留 5 代）。轮转失败**不会吞掉当条记录**，日志继续追加。
- **refmap 只读 jar 内的**：`mixin-conflict` / `mixin-trace` 会加载 jar 里的 `*.refmap.json`（含 `data.<ns>.mappings` 嵌套形状），把混淆类名/成员名归一后比较，并在报告里报 `MIXIN_REMAP_APPLIED` 与实际生效的 pair 数。构建目录里的外部 refmap 不读。两个 jar 各自的 refmap 以前各认各的拼写（a 说 `tick`、b 说 `method_5773` 就永远匹配不上）；v1.2.0 起 `mixin-conflict` 先把两表并成一张等价类表再比较，v1.4.0 起 `mixin-trace` 也这么做，并报 `MIXIN_TRACE_REMAP_MERGED`。
- **`recipe-audit` 的原版 ID 靠快照核对，不靠内建库**：本模组命名空间的 id 直接对 `register("...")` 核对；`minecraft:` id 只有在传入 `vanillaIdsPath` 时才核对——先用 `node scripts/gen-vanilla-ids.mjs <client.jar>` 从**你自己拥有的客户端 jar** 里抽出 id（只读条目名、语言文件、标签文件与配方文件这三类小 JSON，不解包代码、不联网、不外传，产物只有裸 id），再把生成的 JSON 传回去。不给快照时这类引用报 `RECIPE_VANILLA_UNCHECKED`（「没查」而不是「没问题」）；快照缺某一类 id 时那一类同样算没查，缺失的 id 逐条报 `RECIPE_UNKNOWN_VANILLA_ID` / `_TAG` / `_TYPE` / `_TAG_ENTRY` / `_EFFECT`（同一条 id 只报一次）；快照覆盖哪几类见下方 v1.3.0 段。1.20.5 之前的目标报 `RECIPE_RESULT_ID_UNSUPPORTED` 而不是「字段过时」。
- **`batchAction: "recover"` 会自己把队列跑起来（v1.2.0 修正）**：v1.1.0 只把状态文件里的 failed/cancelled 重置成 pending 并解除暂停，返回的 `jobs` 必须再调一次 `mode: "batch"` 才真跑——「恢复」看上去成功、实际什么都没跑。现在 recover 重置后直接重新挂上 worker 继续推队列，不需要第二次调用；只有无剩余 pending 任务时才不启动（`recovery.started === false`，`recovery.reason` 说明原因）。正在本进程运行的队列仍不能 recover（`E_BAD_ARGUMENT`）。
- **`vendor/manifest.json` 只是记录，不是闸门**：`npm run vendor-check`（`scripts/check-vendor.mjs`）会核对 4 个反编译器 jar 的存在性与 SHA-256，不一致只报 warning，不阻断运行。
### v1.2.0 修正与新增（沿用 v1.1.0 的接口，只加可选参数）

- **跨 jar 的 Mixin 冲突现在真能对上**：v1.1.0 每个 jar 用自己的 refmap 归一自己的 hook 键，所以「A 带 refmap 把 `tick` 归一成 `method_5773`、B 没有 refmap 仍写 `tick`」时两边永远不相等，真正的跨 jar 冲突被漏掉；`byMember` / `byPoint` 桶合并后还会把跨 jar 冲突按「同 jar 警告」报。现在两个 jar 的 refmap 用并查集合并成一张等价类表，两侧再用同一张表重算键，报告里出 `MIXIN_REMAP_MERGED`（含 `data.refmapMerged.tables/crossLinked/pairs`）；`MIXIN_OVERWRITE_CONFLICT` / `MIXIN_OVERWRITE_DUPLICATE` / `MIXIN_REDIRECT_CONFLICT` 的 severity 也改成「跨 jar = error，同 jar = warning」。
- **`recipe-audit` 的 `minecraft:` id 靠快照核对**（详见上面 v1.1.0 段落的同一句）：不给 `vanillaIdsPath` 时报 `RECIPE_VANILLA_UNCHECKED`，给了却缺某一类 id 时那一类仍算没查——**没查不等于没问题**。
- **`batchAction: "recover"` 会自己把队列跑起来**（详见上面的修正条目）：`recovery.started` / `recovery.reason` 说明到底有没有 worker 接手。
- **JiJ 与任务缓存各自独立**：父 jar 命中缓存时仍会重跑 payload（payload 走自己的缓存键），所以「父源码没变」不会让新加的 payload 被跳过；`cache.hit === true` 与 `nestedJarResults` 同时出现是正常行为。
- **版权提示的文案可以换**：`copyrightNotice` 为**非空**时，每份报告（反编译 / 审计 / 正向 / 双向 / 工作区）的 `copyrightNotice` 字段换成这段文本，用于换法域、换公司合规口径；留空（默认）时用内建文本。`iOwnTheRights` / `iUnderstandOriginality` 闸门与工具描述里的提醒**不受影响**——换的是报告措辞，不是准入条件。
### v1.3.0 新增：快照从四类扩到七类，并核对标签文件里的 id

- **快照现在带七类 id**：物品 `item`、方块 `block`、标签 `tag`、配方类型 `recipe_type`、实体 `entity`、附魔 `enchantment`、药水效果 `potion_effect`。后三类同样只从 `assets/minecraft/lang/en_us.json` 的 `entity.minecraft.*` / `enchantment.minecraft.*` / `effect.minecraft.*` 读出；语言文件里挂在同一前缀下的**后缀标签**（`entity.minecraft.villager.farmer`、`enchantment.minecraft.sharpness.desc`、`item.minecraft.tipped_arrow.effect.poison`）不是注册名，按「注册名只含小写字母/数字/下划线」过滤掉，不会混进名单造成误判。
- **标签文件里的 id 也核对了**：`data/<ns>/tags/{item,items,block,blocks,entity_type,entity_types,enchantment,enchantments}/**` 的 `values` 现在会被读出来（字符串与 `{id, required}` 两种写法都认），`minecraft:` 条目对上快照里**同类**的名单核对；不匹配报 `RECIPE_UNKNOWN_VANILLA_TAG_ENTRY`。`#other:tag` 是标签引用而不是注册名，跳过不查。
- **药水效果当时只随快照携带、没有检查点**（v1.5.0 补上了检查点，见下一节）：配方 JSON 与四类标签文件夹里不会出现效果 id，所以 v1.3.0 的 `potion_effect` 只进快照与覆盖行，不报 finding。
- **只在给了 `vanillaIdsPath` 时生效**：不给快照时以上新增检查一条都不会出现，老用法行为不变。

### v1.5.0 新增：数据驱动药水里的效果 id 也核对了

- **读哪些文件**：`src/main/resources/data/<namespace>/potion/*.json`（1.21.2 起药水是数据驱动的，效果写在文件里）。
- **只读 id，不验形状**：扫描只认三类键——`id`（列表写法）、`effect` / `hidden_effect`（旧写法）——取它们指向的字符串。文件其余字符串（`name`、模型路径等）不会被当成注册名，文件的字段结构也不做校验：形状属于目标版本，不属于这次审计。
- **对什么比**：只比 `minecraft:` 的效果 id，比的是快照里的 `potion_effect` 一类；本模组自己注册的效果 id 不拿去和原版比。不匹配报 `RECIPE_UNKNOWN_VANILLA_EFFECT`（同一条 id 只报一次，`file` 指向那个药水文件）。
- **没查 ≠ 没问题**：没有快照、或快照没带 `potion_effect` 一类时，效果 id 计入 `RECIPE_VANILLA_UNCHECKED` 的条数里（文案明写 `potion effect id(s)`），`data.vanilla.effectReferences` 照常计数，`unknownEffects` 保持 0。
- **报告里多了什么**：`data.vanilla.potionFiles` / `effectReferences` / `unknownEffects`，一张 `Potions` 表（文件 / 效果 id / 未知数），一条 `Potions` highlight；summary 里出现 `N potion file(s) / M effect id(s)`。药水文件 JSON 写坏时报 `RECIPE_UNPARSEABLE`，但**不会**被算进 recipe 计数。

### v1.6.0 新增：partner 自己的 mixin 钩子也参与追踪

- **另一半的钩子进图了**：v1.4.0 给 `mixin-trace` 加 `compareJarPath` 时，只把 partner 的**类**并进同一张索引——它的 mixin 从不参与。于是「addon 把钩子写在另一半、被审计 jar 只有目标类」这种组合里，报告是空的。v1.6.0 起两侧都用 `mixin-conflict` 的同一个收集器（`collectJarMixins`）读，partner 的钩子与本 jar 的钩子一起追踪：注入节点标 `(partner jar)`，`TRACE_CHAIN` 前缀 `[partner]`，`data.chains[].from` 为 `primary` / `partner`，并报 `MIXIN_TRACE_PARTNER_HOOKS`（info）。
- **重复声明只算一次**：两个 jar 里出现同名 mixin 类的同名钩子（打包时把库又抄了一份）时，按「类名 | kind | target | 成员」去重，只追踪一次；被跳过的条数写在 `MIXIN_TRACE_PARTNER_HOOKS` 的说明里，或单列一条 note。
- **读不出 partner 的 mixin 不影响类走查**：partner 归档能扫、但它的 mixin 读不了时，报 `MIXIN_TRACE_PARTNER_MIXINS_UNREADABLE`（warning），类索引照旧合并，只是没有它的钩子。
- **「没有 mixin 配置」按两侧合计**：只有两侧都没有配置才报 `TRACE_NO_MIXIN_CONFIG`；partner 有配置、被审计 jar 没有时不再误报。
- **报告字段**：`data.partner` 增 `hooks` / `mixins` / `configs`；summary 追加 `N hook(s) from it`。

### v1.7.0 新增：跨行签名、Kotlin 工程、许可证审计、流水线与 autofix

- **Java 签名跨行也算一个成员**：`apisurface.ts` 原来一行一个成员，`public int compute(` 后面两行参数会被整条丢掉；现在按圆括号/泛型层级把后续行接到括号平衡为止（最多 40 行），多行方法/构造器签名、`enum` 常量声明（`RED,` / `GREEN(1, 2)`）都读得出来。
- **Kotlin 工程能答 api-compat / semver / mkdocs**：`projectSources` 同时收 `src/main/kotlin/**/*.kt`，解析器认 `class` / `object` / `interface` / `enum class` / `fun` / `val` / `var` 与 `public`（默认）/ `private` / `internal` / `protected`；`registry-graph` 认 `val BLOCKS: DeferredRegister<T> = DeferredRegister.create(...)` 与 `val X by DeferredRegister.create(...)`，`config-drift` 对 `.kt` 里的 `define` / `defineInRange` 使用同一套文本规则。
- **`mc_mod_audit` 新增 `license-audit`（审计模式 25 → 26，总 103 → 105）**：只读元数据与许可文本（`fabric.mod.json` / `mods.toml` / `neoforge.mods.toml` 的 `license`，以及归档内 `LICENSE*` / `COPYING*`），对主 jar 与每个 JiJ payload（`META-INF/jars/*.jar`）分别判定，输出主模组 vs 内嵌依赖的兼容矩阵。语义冲突报 `LICENSE_CONFLICT`（error）、闭源 payload 报 `LICENSE_ARR_EMBEDDED`（error）、识别不出报 `LICENSE_UNKNOWN`（warning）、弱传染只报 `LICENSE_REVIEW`（info）。v2.6.0 起声明按 `OR` / Classpath Exception / CC-BY-NC 三族读（`LICENSE_DUAL` info、`LICENSE_NONCOMMERCIAL` warning），v2.7.0 起再按 SPDX 表达式求值（`AND` 取最严、`OR` 取最宽松）并认 `-only` / `-or-later` 的版本轴。v2.8.0 起 `WITH` 进入语法：三个例外（`Classpath-exception-2.0`、`OpenJDK-assembly-exception-1.0`、`LLVM-exception`）只把传染档位往下挪、不替换许可证本身，认不出或挂错许可证的例外保持原档位并报 `review`。v2.9.0 起例外分两类：`Classpath` / `OpenJDK-assembly` / `LLVM` 是**链接**例外，`GCC-exception-3.1` / `Autoconf-exception-3.0` / `Bison-exception` 是**工具产出**例外（覆盖编译器运行时、生成的 `configure`、生成的 parser），两类降到同一个 weak 档但理由句必须说明是哪种。v2.10.0 起 `LicenseRef-*` 按名字读：形状（含 `DocumentRef-…:` 前缀）认得出来，但**名字不构成分类** —— 报告保留作者写的原名，只有四个约定 idstring 仍读成闭源。**判定来自策略表，不是法律意见**；它不反编译、不读 class。
- **`mc_mod_workspace` 新增 `pipeline`（工作区模式 5 → 6）**：`preset: "audit-full"` 依次跑 preflight → obfuscation-pipeline → risk-report → license-audit；`preset: "release-full"` 跑 dependency-check → recipe-audit → cross-platform-precheck → release-check。每个阶段都走与独立工具相同的解析器与 runner，全部只读；结果合并成一份总览（分阶段 summary + 带前缀的 findings）并自动挂到当前工作区的 `reports`。`audit-full` 要 `target` + `iOwnTheRights: true`，`release-full` 要 `root`；单阶段失败不会吞掉其它阶段（`PIPELINE_STAGE_FAILED` 记下原因）。
- **`refactor-patch` 可选 `patchMode: "autofix"`（默认 `comment`，与 v0.12.0 完全一致）**：`autofix` 对能由源码行本身决定的重写生成真 `-`/`+` hunk（`new ResourceLocation(ns, path)` → `ResourceLocation.fromNamespaceAndPath(ns, path)`、`getOrCreateTag()` → `getOrDefault(DataComponents.CUSTOM_DATA, CustomData.EMPTY).copyTag()`），其余仍降级成 `// TODO(refactor):` 注释。**它只写 patch 文件，不在原地改源码**；需要新 import 的行仍要你审一遍。
- **计数**：工具 7、模式 105（audit 26 / forward 24 / workspace 6 / 其余不变）、检查 697 → **711**。
### v1.8.0 追加限制：Kotlin 解析补强

- **注解只看声明所在的那几行**：`@JvmStatic` / `@JvmField` / `const` 与声明同行或紧邻上一行都能认；隔了空行、写在别处、或带复杂参数的注解（`@JvmStatic @JvmName("x")`）只取名字，其余参数忽略。
- **表达式体只认「唯一答案」的形状**：字符串/字符/整型/小数/布尔字面量、三引号字符串、`Foo(...)` 构造调用（含跨行）。`listOf(...)` / 链式调用 `Foo().bar()` / 名字引用留空，**不猜**——猜错会把重构报成破坏；`when` / `if` 从 v1.9.0 起按「全部分支同型」再判（见下）。
- **`typealias` 只解析源码里能看到的**：同一包的其他 Kotlin 文件从 v1.9.0 起也认（见下），别的包、依赖库里的别名解析不出来，成员类型保留别名本身；别名链最多跟 8 跳，环状别名停在闭环处。
- **`@JvmStatic` 桥接只覆盖 companion**：`class X { companion object { … } }` 里的 `@JvmStatic` / `const val` / `@JvmField` 会在 `X` 上补一个 `static` 副本（可见性取成员与 companion 的较窄者）；`object` 自己的成员、顶层函数、`@JvmStatic` 写在非 companion 处都不补。
- **顶层声明从 v1.9.0 起按文件门面类读**：`Utils.kt` 的顶层 `fun` / `val` 归到 `UtilsKt` 的 static 成员（见下）；顶层扩展函数仍不读——它的第一个参数（接收者）不在源码里显式出现，读出来会把签名算错。
- **类型归一是一张固定表**：`int/Integer↔Int`、`long/Long`、`short/Short`、`byte/Byte`、`char/Character↔Char`、`float/Float`、`double/Double`、`boolean/Boolean`、`void/Void↔Unit`、`Any↔Object`，外加去掉结尾的 `?`；数组后缀、泛型参数仍被拍平，`List<String>` 与 `List<Int>` 依旧不可区分。

### v1.9.0 追加限制：Kotlin 承载与分支

- **门面类名按编译器规则推**：`Utils.kt` 的顶层声明归到 `UtilsKt`，包名照源码里的 `package` 拼；文件名里不是 `[A-Za-z0-9_]` 的字符换成 `_`。`@file:JvmName("X")` 会改名（只认字符串字面量那一形），写成变量或常量表达式时按文件名推。默认包（没有 `package` 行）也能推，得到没有前缀的 `UtilsKt`。
- **只有真有顶层声明才造门面类**：文件里全是类、或只有一个 `@file:` 注解时不造，免得公开面里多出一个空类型。
- **门面类上的成员是 static**：方法 `['static']`、字段 `['static','final']`，`text` 里也带 `static`，与 Java 调用方看到的形态一致。`@JvmStatic` 之类在顶层没有额外含义，不重复标注。
- **跨文件别名按包隔离**：同一个 `package` 的 Kotlin 文件共享别名表，两个包各有一个同名别名时互不串味；同一个包内同名别名先到先得（按源文件顺序），文件自己定义的优先于包内其他文件的。
- **`when` / `if` 只在全分支同型时给类型**：每个分支都过一遍表达式体推断，全部非空且字面量相同才返回那个类型；有一个分支不同意、有一个分支读不出、或两个分支挤在同一行（`1 -> "a" 2 -> "b"` 这种写法本就读不出来）就整条留空。
- **分支body必须自己带头**：`->` 之后跨行时，续行必须是括号内的（`Widget(\n)` 这样算同一个表达式）；续行若是一个新表达式（例如 `Widget()\n  .build()`），因为读不到下一行的箭头而被判为读不出，留空。
- **表达式跨度最多 30 行**：从 `=` 往后按 `{}` `()` `[]` 配平吞行，超过 30 行就放弃，留空。
- **属性初始化推断不出就是空**：v1.8.0 曾经兜成 `Any`，那是猜；v1.9.0 起留空，与「未知 ≠ 已知」一致。写显式类型（`val x: Widget = build()`）仍然照显式类型读。

### v1.10.0 追加限制：扩展函数的接收者

- **接收者是第一个参数**：`fun Block.reset(n: Int)` 读成 `reset(Block, int)`，因为这是 Java 调用方链接的描述符。可空接收者去问号（`Block?` → `Block`），全限定接收者只留简单名（`demo.Owner` → `Owner`），经 `typealias` 的接收者按别名解析。
- **接收者上的泛型从 v1.11.0 起保留**：`List<T>.` 读成 `List<?>`、`Map<String, List<Int>>.` 读成 `Map<String,List<Int>>`；只有声明类型参数 `T` 仍算未知。
- **函数类型接收者原样保留**：`fun (Int) -> String.describe()` 的接收者是 `(Int) -> String`；参数列表由扫描器定位（跟着 `->` 的那对括号不算参数列表），不会把接收者的括号误认成签名。
- **声明的类型参数算未知**：`fun <T> List<T>.second(): T` 的返回类型写成 `T` 时留空 —— `T` 由调用点决定，这一侧读不出；`<K, V>`、带界 `<T : Comparable<T>>` 同理。
- **跨语言匹配只在唯一候选时成立**：先按签名精确匹配，再退到「同名同 arity、参数逐个类型等价」的唯一候选，这让「Java 两个参数」对上「Kotlin 接收者 + 一个参数」；两个旧成员会落到同一新成员时（`f(int)` 与 `f(Integer)` 对 `f(Int)`）不合并，两个都报 `removed`。
- **类型归一表的代价延伸到参数**：`int`/`Integer`/`Int` 被当作同一格，所以 Java-only 工程里只换装箱不改语义的参数变化不报（v1.8.0 起对返回值与字段就是这样，这一轮轮到参数）。
- **扩展属性仍不读**：`val Block.id` / `var Block.label` 不产生成员。把属性读成 `getId(Block)` 会把属性公开面和 Java 字段写法混在一起，宁可漏读也不猜。

### v1.11.0 追加限制：泛型参数

- **参数保留，名字简化**：`List<String>`、`Map<String,List<Int>>`、`List<Integer>` 都照写读出来，只把全限定名压成简单名（`java.util.List<Integer>` → `List<Integer>`）；可空标记、`out`/`in` 投影不影响记录。
- **装箱只在比较期做**：解析期 `int` 与 `Integer` 是两个不同的 `memberKey`（否则 Java 的两个真重载会被合并成一条），比较期才通过归一表把 `Integer` 认成 `Int`、`Void` 认成 `Unit`。
- **raw 与通配符算「都接受」**：`List` 与 `List<?>`/`List<? extends Number>` 对任何参数化都视为等价，所以「从 raw 收紧成 `List<String>`」不报变化；通配符里的边界不比较。
- **参数个数不一致时按不认识处理**：一侧有参数、一侧没有个数可比，走 raw 规则；个数相同才逐个比，任一参数是 `?`（类型参数或通配符）就跳过该位。
- **typealias 连参数一起替换**：`typealias RegistryRef<T> = RegistryObject<T>`，用在 `RegistryRef<Block>` 上读出 `RegistryObject<Block>`；链式别名最多 8 跳，参数个数对不上退回归一化掉参数的目标（`RegistryRef` → `RegistryObject`），环状别名停在原地而不递归爆栈。
- **表里仍不知道的东西**：泛型变型/上下界（`out T`、`? super X`）不参与比较；数组嵌套 `List<String>[]` 只保留一层方括号；类型参数 `T` 在参数与返回值里都算未知。

### v1.12.0 追加限制：跨包别名

- **完全限定写法不跟**：`fun get(): demo.types.RegistryRef<Block>` 没写 `import` 时仍读成 `RegistryRef<Block>` —— 类型串在解析期就只留最后一段简单名，限定信息已丢；要补得让 resolve 拿到未简化的原文。
- **只用声明文件自己的作用域**：别名 body 在声明它的文件里解析，所以 `RegistryRef<T> = Names<T>`、`Names<T> = List<T>` 都在 `demo.types` 时，从第三个包用也能收敛到 `List<String>`；但声明文件靠它自己的 import 才看见的名字，只有那条 import 指向的包也在场时才追得到。
- **两个 `.*` 导入同名就留未解析**：Kotlin 本身会拒绝这种调用点，这里不猜；代价是跨语言比较会把这一侧当作不同名而报差异（保守方向）。
- **没有 import 就不解析**：同包以外、又没有显式导入的名字照原样保留，`api-compat` 于是看不到「这是同一个类型」——宁可漏一点，也不把猜的结果写成等价。
- **同包内仍以本文件优先**：`typealias` 在同文件与同包各有一份时取本文件那份，与 v1.11.0 一致。

### v1.13.0 追加限制：数组

- **只在比较期折叠**：表面里仍是写下来的写法（`ByteArray`、`byte[]`、`Array<String>`），折叠成 `Array<元素>` 只发生在 `typesDiffer` 内部，与 v1.11.0 的装箱同一处理。
- **基础类型数组 ≠ 装箱数组**：`IntArray` 折成 `Array<int>`、`Array<Int>` 折成 `Array<Int>`，两者不相等；Java 的 `int[]` 与 `Integer[]` 同理。
- **vararg / `...` 都是数组**：`fun take(vararg rows: String)` 与 `void take(String... rows)` 都读成 `String[]`；改前 Java 的 `String...` 沉成空串，等于这一位从未参与比较。
- **无符号数组不折**：`UByteArray` 等实验性内联类保留原名，与任何 Java 写法都不等价（宁可报也不猜）。
- **投影与 raw**：`Array<*>` / `Array<out Foo>` 折成 `Array<?>`（匹配任何元素），裸 `Array` 按 raw 规则接受任何参数化。

### v1.14.0 追加限制：完全限定写法

- **只有别名吃这条规则**：`demo.other.Widget` 这类普通类型照旧读成简单名 `Widget`，报告里的类型串不变。
- **限定符必须是包**：`demo.types.Outer.Inner` 里 `Outer` 是类不是包，所以不参与别名查找，结果仍是 `Inner`（嵌套类型本来就只读一层）。
- **写错包名不猜**：`demo.nowhere.RegistryRef<Block>` 保持未解析；若另一侧解析得出，就会如实报差异。
- **限定名忽略 import**：同文件即使 `import demo.other.RegistryRef`，写全限定 `demo.types.RegistryRef` 时也只在 `demo.types` 里找。
- **参数跟随但深度有限**：`List<demo.types.RegistryRef<Block>>` 会解析内层；递归上限 8 跳，环状别名不会死循环。

### v1.15.0 追加限制：空安全与括号

- **空安全不进比较**：`String?`、`String` 与 Java 的平台类型读出来是同一个类型。代价是只改空安全（`String?` → `String` 这种收窄）**不会报差异**，而这在 Kotlin 调用方看来是有意义的改动；要看出来只能读 Kotlin 元数据，那已不是行级解析器能做的事。
- **`Int?` 与 `Integer` 等价、与 `int` 也等价**：前者是 JVM 事实，后者是 v1.11.0 装箱表的既定代价（`Int`/`Integer`/`int` 在比较期同一格），空安全继承了这个代价。
- **括号只在整串被包住时剥**：`(String) -> Unit` 里那对括号是函数类型语法的一部分，不会被剥；只有整串形如 `(X)` 才脱壳，`()` 保持为 `()`。
- **不判 `suspend` 函数类型**：`suspend (String) -> Unit` 与 `(String) -> Unit` 仍被视为不同（Kotlin 编译成多一个 `Continuation` 参数，行级解析器不去展开）。
- **不读 `@Nullable` 之外的空安全注解**：JSr-305 / AndroidX 的注解只是被丢掉，不参与判定。

### v1.16.0 追加限制：星投影与函数类型

- **`?` 接受任何参数，这是有意的宽松**：`Foo<*>`、`Foo<?>` 与 `Foo<out Any?>` 都读成 `Foo<?>`，而 `?` 与任何参数等价，所以把星投影收窄成一个具体参数（`List<*>` → `List<String>`）**不报差异**。这是 v1.11.0 定下的取舍：这一族里等价改写最多，收紧它换来的误报比漏报贵。
- **变型不参与比较**：`? extends X` 与 `? super X` 都压成 `?`，`out`/`in` 也一样 —— 仍是「泛型变型」那条待办。
- **函数类型只读一层**：参数列表与返回类型各自解析（所以 `(List<RegistryRef<Block>>) -> Unit` 里的别名会跟随），但 `suspend` 与接收者函数类型（`String.(Int) -> Unit`）不展开。
- **平台类型没有标记**：Java 侧读到什么就是什么，与 Kotlin 的等价靠装箱表与 `?` 的宽松规则在比较期完成，解析期不猜。
- **`Array<*>` 与 `Object[]` 等价**：`canonicalArray()` 把星投影元素折成 `Array<?>`，与 Java 的可变对象数组同格；`Array<Int>` 仍与 `IntArray` 分开（后者是 `int[]`）。

### v1.17.0 追加限制：值类

- **只在按值传递的位置折叠**：参数、返回类型、字段里的 `Meter` 折成它包住的类型；`List<Meter>`、`Array<Meter>`、`(Meter) -> Unit` 保持类名，因为 JVM 在这些位置装箱——所以 `List<Meter>` 与 `List<Int>` 仍报差异。
- **两个 `val` 或参数不是 `val` 就不折**：值类只在主构造器恰有一个可读属性时记下底层类型；否则当普通类处理，宁可漏掉一次等价也不猜错。
- **同名不同底层不折**：两个包各自声明 `Meter` 且底层类型不同时，裸 `Meter` 指哪个无法判断，底层类型表里删掉，按未解析处理。
- **可空位置继承旧边界**：`Meter?` 与 `Meter` 读成同一个名字，二者互转不报差异（与 v1.15.0「只改空安全不报」同一条）。
- **函数名改写不建模**：Kotlin 对取值类的函数做 name mangling（`take` → `take-<hash>`）。名字相同才可比，名字不同按 `removed` 报，取保守的一侧。

### v1.18.0 追加限制：扩展属性

- **扩展属性没有字段**：`val Block.id` 只产出访问器方法 `getId(Block)`，`var` 再产出一个 `setLabel(Block, value)`；顶层声明落在文件门面类上还是 `static`，所以在 Java 侧它就是普通 getter / setter。
- **访问器名按 Kotlin 规则**：`isReady` 保持原名（不改成 `getIsReady`），`set` 侧用 `setReady`；其余按 `get` / `set` + 首字母大写。
- **普通属性仍是字段**：只有带接收者的才是访问器。类里的 `val count: Int` 仍是 field，这是 v1.x 一贯的建模，改成 getter 会把已有比较全部改写。（**v2.2.0 起已改**：类内属性也按访问器读，见下。）
- **访问器与委托子句不算类型**：`val Block.doubled: Int get() { … }` 读成 `Int`，`by lazy { … }` 也剥掉后取声明类型；两者都没写又没有初始化器时记未知。
- **注解改名不建模**：`@get:JvmName("title")` 的参数在解析时被丢掉，属性按 Kotlin 名读，所以 Java 侧叫 `title()` 时会对不上——这一条与「注解语义」那条待办同源。
- **门面类仍只在文件真有顶层声明时存在**：文件里只剩 `@file:JvmName` 与 package 时不会造出空门面类，删掉最后一个顶层声明会被报成 `type removed`，而不是 `method removed`。

### v1.19.0 追加限制：注解与 use-site target

- **只认 `JvmName` 一个注解名**：其余注解（`@Deprecated` / `@Suppress` / 自定义注解）只记录名字，不改变任何比较结果；注解增删、注解值改动都不报。
- **只认第一个字符串字面量**：`@JvmName("takeNow")` 读得到，`@JvmName(NAME_CONSTANT)` 这种常量参数读不到，那样的声明按 Kotlin 名入表。
- **use-site target 只有 `get` / `set` / 空**：`@get:JvmName` 改 getter、`@set:JvmName` 改 setter、无 target 改方法本身；`@file:JvmName` 改文件门面类名（v1.9.0 起就生效）。写在字段建模的成员属性上不改变任何东西 —— 这类属性这里仍是字段。（**v2.2.0 起已改**：成员属性一律是访问器，`@get:JvmName` / `@set:JvmName` 在它们身上开始生效。）
- **单行花括号体只修了作用域**：`class Api { }` 之后的顶层声明回到门面类、两个单行类不再嵌套；但 `{ fun inside() }` 这种同一行里既有花括号又有成员的写法仍读不到那个成员（花括号里的内容从不解析）。
- **注解参数只在声明所在的那几行可见**：注解写在上一行或同一行都能读到；写在更远的地方（中间隔了空行与别的声明）不会跟过来。

### v1.20.0 追加限制：常量与默认参数

- **`const val` 只认字面量**：`= "1.0"`、`= 10`、`= -1`、`= 'x'`、`= true` 会记下值；`= 1 + 2`、`= BASE.size` 这类表达式留空（未知），所以表达式改成另一表达式不报、改字面量到字面量才比。
- **只在两侧都读得到值时才比**：一侧未知（老版本改成表达式、或值来自别的常量）就不报，宁可漏报不猜。
- **`@JvmOverloads` 只对尾部默认值产入口点**：`f(a: Int = 1, b: Int)` 只产 `f(Int,Int)`；中间有默认值而后面是必填参数时，那一段不折。
- **`$default` 合成方法不读**：`build$default(...)` 是编译器的桥，不是给人调的表面；加或删默认值本身不算变化，只是可能的入口点增减。
- **构造函数没有建模**：构造器上的 `@JvmOverloads` 无从验证（本解析器只读类型成员，不读构造器重载集）。
- **值里不含类型信息**：`const val X: Int = 1` 改成 `const val X: Long = 1` 两侧都能读出 `1`，类型变化仍由 `type` 那条报，不会因为值相同而吞掉。

### v2.0.0 追加限制：编译 jar 作旧侧、SARIF 与 fix-loop

- **jar 侧只看能命名的成员**：描述符里出现读不出的类型（自造的泛型签名、不存在于 jar 里的外部类型）时该类型留空，空类型不参与比较；类型变量 `T` 作返回类型留空，作参数记 `?`。
- **合成成员不是表面**：`ACC_SYNTHETIC` / 桥方法 / `<init>` / `<clinit>` / 匿名与局部类（`Outer$1`）/ 枚举编译器强制的 `values()` 与 `valueOf(String)` 都不读；协变覆盖因此只留一个真实方法。
- **Kotlin 源码 ↔ jar 未经真机验证**：本机没有 `kotlinc`，`features-v200` 用 `javac` 生成的字节码验证读取器与对齐逻辑；Kotlin 编译器生成的 `Companion`、`INSTANCE`、`$default`、值类 mangling 名字不在 jar 侧建模，Kotlin 源码对 jar 的比较比 Java 对 Java 保守。
- **SARIF 的 `fixes` 故意空着**：finding 只有一句散文建议，没有「替换哪几行、换成什么」的确定文本；编一个 `artifactChanges` 就是造假，所以建议放在 `properties.suggestion`，真正的补丁由 `refactor-patch` 生成。
- **fix-loop 的补丁是起点不是成品**：`ObjectInputStream` 白名单留 `ALLOWED_TYPES` 让人自己填，ZIP 守卫假设 `OUTPUT_ROOT` 已存在；补丁与 `docs/refactor-plan.md` 需要逐块 review，`git apply --check` 只能证明能贴上，不能证明贴对了。
- **Fabric 的版本矩阵**：v3.1.0 起 26.1 模板钉在 Loom `net.fabricmc.fabric-loom` 1.15-SNAPSHOT、Fabric Loader 0.18.4、Fabric API `0.144.1+26.1`（Java 25、Gradle wrapper 9.4.0；无混淆 era 不写 mappings / modImplementation / remapJar，统一用 `implementation` 与 `jar` 任务）；1.20.1 / 1.21.1 / 1.21.4 仍沿用 yarn 映射与 `modImplementation` 的旧模板。Fabric 没有 `DeferredRegister` 等价物，注册走 `Registry.register`，事件与网络 API 在 1.20.1 与 1.21+ 是两套写法（生成时按目标分支）。

### v2.1.0 追加限制：泛型变型与上下界

- **只比使用处（use-site）的投影**：`interface Source<out T>` 这样的声明处变型、`<T : Foo>` 这样的上界都不进签名（`kotlinTypeParameters` 只取类型参数的名字），JVM 签名里也看不到，因此不参与比较——改它们不会被报成破坏。
- **一方有投影、另一方没有时不报**：Kotlin 的 `List<Foo>` 参数在 JVM 签名里可能就是 `List<? extends Foo>`，本机没有 `kotlinc` 无法实测，所以这一对沿用旧的宽松行为（不报），宁可漏报也不把每次 Kotlin 升级都报成主版本。方向反转、上界变化这些两侧都带投影的情况照报。
- **数组丢掉元素上的投影**：`Array<out Foo>` 与 `Foo[]` 在签名里都是 `[Ldemo/Foo;`，投影根本不存在于字节码，所以两者相等；换元素类型仍然报。
- **多字母类型参数的上界**：全库只把单个大写字母当类型参数，`List<out TValue>` 会留下 `? extends TValue`；与 jar 侧的 `?` 比对时仍匹配（`?` 接受任何参数），不会误报，但两侧都写成 `out TValue` 之外的改法读不出来。

### v2.2.0 追加限制：类内属性

- **只有 `const val` 与 `@JvmField` 留字段**：其余成员属性一律读成 JVM 里真实存在的访问器 —— `val count: Int` 是 `getCount()`、`var` 再加 `setCount(int)`、`val isOpen: Boolean` 是 `isOpen()`（不改成 `getIsOpen`）。这条取代 v1.18.0 节的「普通属性仍是字段」与 v1.19.0 节的「写在字段建模的成员属性上不改变任何东西」。理由：Kotlin 源码的 `val` 与 Java 的 `public int` 是两个不同的链接目标，把它读成字段会让「Kotlin 源码 vs 它自己编出的 jar」这条最常见的比较报出一堆假破坏（本仓库实测：8 个属性 → 源码侧 8 个字段 vs jar 侧 9 个方法 + 2 个字段，`breaking 9` 全是假的）。
- **顶层属性落在文件门面类上是静态访问器**：`val VERSION` → `UtilsKt.getVERSION()`（static、无参），`var counter` → `getCounter()` + `setCounter(int)`；`const val MAX = 3` 仍是门面类上的 `static final` 字段并把值记下来。所以顶层 `val` 与 Java 的 `public static final` 字段不再视为同一件事，改成属性会被报成真变化。
- **表达式体与委托的推断不变**：`val doubled: Int get() = …` 读 `Int`、`by lazy { … }` 剥掉委托取声明类型；没有显式类型也没有初始化器时记未知 —— 只是承载从字段换成了访问器。
- **改法不影响已有语义**：值类折叠（`take(Meter)` 对上 `take(int)`）、空安全归一（`String?` 与 `String`）、`@get:JvmName` / `@set:JvmName` 改名都照旧，只是发生在访问器上；`private` / `internal` 属性仍整条不进表面（`internal` 在字节码里是 public + 名字被 mangled，读不到真名，宁可漏读）。

### v2.3.0 追加限制：值类装箱与名字 mangling

- **装箱位置清单**：值类在泛型实参（`Box<Meter>`）、数组元素（`Array<Meter>` / `Meter[]`）、可空类型（`Meter?`）、函数类型（`(Meter) -> Unit`）里都是包装类，保持类名不动；只有按值传递的位置（参数、返回类型、接收者）才折成底层类型。依据是 Kotlin 文档 "As a rule of thumb, inline classes are boxed whenever they are used as another type"。装箱位置内部 `Meter?` 与 `Meter` 相同（两边都已是包装类）。
- **hash 不重算，两个值类重载仍报**：mangling 后缀是编译器按签名算出的稳定 hash，文档没给算法、本机也没有 `kotlinc` 可实测，所以只比 `-` 之前的部分。后果是同一个方法名的两个值类重载（`take(Meter)` / `take(Size)`，底层都是 `Int`）分不开，报为 removed —— 宁可报也不猜。
- **`-` 一定是编译器写的**：Java 与 Kotlin 的标识符都不允许 `-`，所以名字里出现 `-` 只可能来自编译器的值类 mangling，按前缀匹配不会吞掉作者手写的名字。第一轮仍先按全名匹配，同名候选不会被 mangled 候选挤掉。
- **可空底层照旧归一**：`@JvmInline value class Maybe(val value: Int?)` 的底层记成 `Int`（可空标记在读取时就丢了），与全库「可空标记一律丢弃」是同一条决定 —— 意味着底层从 `Int` 改成 `Int?` 不报。

### v2.4.0 追加限制：函数类型

- **一个类型两种拼写**：表面（`member.params`、报告正文）保留源码写的可读形式 `(Int) -> String`，比较时折成 `FunctionN<...>` —— 即 jar 签名里那个接口。所以「源码对自己 jar」不再报描述符变更，而报告里仍读得懂。
- **接收者是第一个类型实参**：`String.(Int) -> Unit` 编译成 `Function2<String,Int,Unit>`，与手写折叠形式 `(String, Int) -> Unit` 是同一个描述符，两者互比不报。改接收者类型会报。
- **`suspend` 多一个参数、结果槽是 `Object`**：`suspend () -> R` 是 `Function1<Continuation<? super R>, Object>`，`suspend (A) -> R` 是 `Function2<A, Continuation<? super R>, Object>`；带接收者时接收者排最前。依据是本机 7 个真 Kotlin jar / 4313 个类里读到的真实签名（`CoroutineScope.() -> Unit` → `Function2<CoroutineScope, Continuation<? super Unit>, Object>`，命中 176 次），本机没有 `kotlinc` 可对照源码侧。
- **一处仍不报、两处已知缺口**：一侧带投影另一侧普通时照旧不报（2.1.0 的对称性放宽，对函数类型的类型实参同样生效）；`List<suspend () -> Unit>` 这种把 suspend 塞进泛型实参的写法不认（只认参数表开头那个 `suspend`）；`suspend` 函数的**名字** mangling 仍未建模（本轮只归一类型）。

### v2.5.0 追加限制：值类的底层与构造器属性

- **装箱位置是硬的**：值类按值传递时折成底层类型，一旦被当作「另一种类型」使用就是包装类 —— 泛型实参、数组元素、函数类型（含接收者与 suspend 的 `Continuation`）、可空类型。所以 `(Meter) -> Unit` 里改 `Meter` 的底层类型**不报**，改 `Meter` 自己的声明才报。
- **底层链跟随到底，泛型底层按擦除读**：`value class A(val b: B)`、`value class B(val c: Int)` 让 `A` 读成 `Int`；`value class UserId<T>(val value: T)` 读成 `Object`，`<T : Number>` 读成 `Number`。依据是真 stdlib 的 `Result<T>`（字段 `Ljava/lang/Object;`）与 KEEP-0104 的传递内联规则，本机没有 `kotlinc` 可对照源码侧。
- **可空引用型底层不动**：`value class StrId(val value: String)` 的 `StrId` 与 `String` 是同一个签名（不报），而 `StrId?` 对 `String` 仍报 —— 引用型底层的可空到底写成 `String` 还是包装类，本轮没有从产物里定论，所以保持原样而不是猜。底层是基础类型时 `Meter?` 一定保留包装类，这一条是确定的。
- **构造器属性与 `int`/`Integer` 的近亲**：主构造器里的 `val` / `var` 现在是访问器（`class Holder(val count: Int)` 是 `getCount()`），类有没有花括号体都一样；因为全仓库把 `int`、`Integer`、`Int` 归一成一个类型，值类折到 `Int` 之后也接受一个装箱的 `Integer` 槽位 —— 这是既有的少报，不是本轮引入。

### v2.6.0 追加限制：许可证家族

- **双许可按「可任选一臂」判**：声明里出现 `OR`（也接受 `/`、`|`、`and/or`，括号被忽略）且**两侧都能识别成许可**时，读成 `dual` 一族，传染性取最宽松的那一臂 —— `GPL-2.0 OR MIT` 因此是 `ok`，`GPL-2.0 OR GPL-3.0` 仍是 `no`（每一臂都是强传染）。新增 `LICENSE_DUAL`（info）把可选臂列出来，并提醒署名义务不会因为选了另一臂而消失。**必须两侧都识别才算双许可**，否则 `MIT/Apache-2.0` 这种单个标识会被误拆。
- **Classpath Exception 不是强传染**：`gpl-ce` 自成一族、传染性 `weak`（`review` 而不是 `error`），理由是例外只覆盖「链接」这件事，payload 自己的义务（源码可得、声明保留、修改公开）照旧随包发出。许可文本里同时出现 GPL 与 Classpath Exception 时按这一族读，不再读成 `gpl-2.0`。
- **CC-BY-NC 是一档，不是 OSI 开源**：`noncommercial` 介于 `weak` 与 `unknown` 之间，判定 `review` 并新增 `LICENSE_NONCOMMERCIAL`（warning）—— 它会挡掉付费下载、广告与付费托管，但不阻止免费分发。`-SA` / `-ND` 这些修饰不改变这一档。
- **只建模这些形状**：`AND` 组合、`-only` / `-or-later` 的区别、完整 SPDX 表达式语法、专利与商标条款都不读；许可文本靠签名正则匹配，不是全文解析。判定仍来自策略表，不是法律意见。**其中 `AND` 组合与版本后缀已在 v2.7.0 补上，见下一节**。

### v2.7.0 追加限制：许可证表达式与版本轴

- **声明是表达式，不是标识**：按 SPDX 求值 —— `A AND B` 要同时满足，取最严的那一臂；`A OR B` 可任选一臂，取最宽松的那一臂。优先级 `AND` 比 `OR` 紧（所以 `MIT OR GPL-2.0 AND GPL-3.0` 是「MIT 或 GPL」而不是「(MIT 或 GPL-2.0) 且 GPL-3.0」），标签按原顺序重建、只在「析取嵌在合取里」时补括号。
- **认不出的臂不吞掉**：出现运算符但有一臂不是本工具能命名的许可时，整条读成 `unknown` —— `MIT AND SomeCustomLicense` 不能因为前半截像 MIT 就当成 MIT。旧的「按规则表顺序取第一个命中」正好在这里说反话（`MIT AND All Rights Reserved` 曾读成 `MIT`）。
- **版本属于身份**：`-only` 固定在该版本，`-or-later` 与裸 `+` 可升版，裸写两者都不承诺（保持 `review`）。版本轴只在 GPL / LGPL 两族之间有定义，根不同（GPL vs LGPL）落回档位表；从许可**正文**识别出来的族没有后缀信息，所以「文件说 2.0、声明说 3.0」仍是 `review`。
- **`WITH` 不建模**：`GPL-2.0 WITH Classpath-exception-2.0` 这类例外组合仍靠文本签名正则，优先级只实现到 `AND` > `OR`；专利与商标条款、`-SA` / `-ND` 的差别照旧不读。**`WITH` 已在 v2.8.0 补上，见下一节**。

### v2.8.0 追加限制：许可证例外

- **例外只动档位，不换许可证**：`GPL-2.0 WITH Classpath-exception-2.0` 的 `license` 仍是那个 GPL（classpath 落到 `gpl-ce` 一族），只有 `copyleft` 从 `strong` 降到 `weak`，`exception` 记下是哪个例外降的。问「这是不是 GPL」必须继续答是 —— 例外放宽的是一条具体义务，不是整个许可。
- **只建模三个例外**：`Classpath-exception-2.0`、`OpenJDK-assembly-exception-1.0`、`LLVM-exception`。其余一律「档位不动 + `review`」，理由写明「不是本审计认识、应用到这个许可证上的例外，它放宽了什么无法在不读条款的情况下排除」—— 不认识就猜 `no` 会误报，猜 `ok` 会漏报。
- **例外只能挂单个许可证**：`(A OR B) WITH E` 按 SPDX 语法非法，报 `review` 而不是替用户挑一条臂去挂；`MIT AND GPL-2.0 WITH Classpath-exception-2.0` 里例外只作用于 GPL 那一臂，整个合取仍是 `review`。
- **不看例外全文**：只认例外名称的几种常见拼法（`Classpath-exception-2.0` / `Classpath Exception` / `GPLv2+CE` 的简写路径），三者落到同一族；从许可**正文**识别出来的族带族名但不带 `exception` 字段，因为它只知道「这是个 GPL + 例外」。

### v2.9.0 追加限制：例外分两类

- **链接例外与产出例外回答问题不同**：`GPL-2.0 WITH Classpath-exception-2.0` 说的是「这个库可以链进任何 bundle」，`GPL-3.0 WITH GCC-exception-3.1` 说的是「编译器自己跑出来的东西不带 GPL 条款」。两者都降到 `weak`，但报告里的理由句按 `exceptionKind` 分开写 —— 用同一句「covers linking」回答后者会给用户一个查不到的条款。
- **加这三条例外不会让任何判定变 `ok`**：它们的 verdict 在任何主包组合下都仍是 `review`（探针逐对实测）。本轮买到的是正确的理由、正确的档位（`strong` → `weak`）和归一的例外名，不是更少的 `review`。
- **例外名归一到规则写法**：作者写 `Bison-exception`（无版本）、`gpl-3.0 with gcc-exception-3.1`（小写）或散文 `GCC Runtime Library Exception`，label 都变成 `GCC-exception-3.1` / `Bison-exception-2.2` 这类规范写法，同一个 payload 不会因为拼法不同读成两种。
- **仍然不读例外全文**：只认名称的常见拼法；例外挂错许可证（如 `MIT WITH GCC-exception-3.1`）仍是「档位不动 + `review`」，不去猜它放宽了什么。

### v2.10.0 追加限制：`LicenseRef` 是一个名字

- **名字不构成分类**：`LicenseRef-gpl-3.0` 不是 GPL 的证据，是某人起的名字。除四个约定 idstring 外一律 `custom` / `unknown`，理由写明「a name no SPDX list defines」。
- **只有四个 idstring 有约定**：`proprietary`、`proprietary-license`、`arr`、`all-rights-reserved` 读成闭源（`LICENSE_ARR_EMBEDDED`），理由承认「closed by its idstring alone」。确切匹配，`LicenseRef-proprietary-ish` 不在此列。
- **不读条款**：`LicenseRef` 指向的文本不在 jar 里，所以报告只能请你去找作者要原文，不能替你判兼容。
- **`DocumentRef-…:` 只认形状**：同一个 idstring 在两个文档里不是同一个许可，这一点没有建模；非法 idstring（`LicenseRef-`、带空格）仍落回 `custom`、label `Custom`。

### v2.11.0 追加限制：词法只到词法

- **只做词法，不做语法**：`@get:JvmName("a)b")` 这种注解字符串里的 `)` 当时会让注解被静默丢弃、名字回落成属性名；`class One { fun a(): Int = 1 }` 这种整行写完的类型当时读成没有成员。**这两条已在 v2.13.0 由 token 流收掉**（见下一条），`docs/maintenance/2026-12-01-syntax-tree-cost.md` 里记的成本与三档方案仍是后续依据。
- **不懂 Kotlin 字符串插值**：`"${...}"` 与字面量一起被抹掉。插值里不可能出现声明，所以不影响这一层的用途；但也就别指望从掩码里读到插值内容。
- **块注释的嵌套是参数**：Kotlin 允许 `/* a /* b */ c */`，Java 不允许（第一个 `*/` 就结束）。调用点必须按语言传 `nestedBlockComments` —— 给 Java 传 true 会吞掉后面的真代码。
- **未闭合的字符串只抹到它自己那一行**：一行少一个引号不会让整个文件变成字面量，后面的声明照常读出；孤立的 `'` 不当字符字面量处理。
- **旧的单行函数仍在**：`stripStringsAndComments()` 继续导出给外部调用者，但仓库里已经没有调用点，doc 里写明了它读不了跨行字面量。

### v2.12.0 追加限制：token 流还没接上

- **这一版还没有调用点**：`toolkit/tokens.ts` 当时是加法，解析仍走行扫描，`@JvmName("a)b")` 与单行体两条语法边界仍不认（`features-v2120` 里当边界钉着，`features-v2110` 里当「仍不支持」钉着）。**两条已在 v2.13.0 接上**，`features-v2110` 的那两条断言也翻面成「现在支持」。
- **没有语法层**：`{` 就是一个 `punct` token，「它开了一个类型体」是下一层的判断。这一层刻意保持无知，才便宜到能单测；配对、嵌套、语句边界仍是下游自己数。
- **不报错**：不配对的括号、未闭合的注解字符串都不会让 tokenizer 失败，它只负责切分。诊断留给上层。
- **语料基线只覆盖套件用过的输入**：`test/fixtures/parser/` 那 421 组 / 614 个类型之外的真实项目没进基线；第一次跑在别处时，`--report` 的差异仍要人工看一遍。
- **`maskViaTokens()` 是等价性工具，不是替代品**：仓库里仍是 `maskSource` 在被调用，两条路并存正是为了让它们能互相对拍。

### v2.13.0 追加限制：两条语法边界已收，但仍不是 parser

- **单行体里嵌套的类型不读成它的成员**：`class A { class B { fun f() = 1 } }` 当时只读出 `A`，`B` 与 `f` 都不出现。体里按顶层 `;` 切片，切片里的花括号只用于算深度。**v2.14.0 起已收**：Kotlin 侧改成声明级递归，同形状现在读出 `demo.A[]` 与 `demo.A.B[method:f()]`（见下面 v2.14.0 那条）。
- **注解只取第一个 `string` 参数**：`@Suppress("a", "b")` 仍只记下 `a`；命名参数（`@JvmName(name = "x")`）也不算——要支持得给注解建一个小语法，而当前只有 `JvmName` 的 `value` 被真正用到。
- **Java 一个行里多个成员靠「返回深度 0 的 `}`」切**：`public int a() { return 1; } public int b() { return 2; }` 在同一行合法且能切开，但**跨多行**的花括号体仍走原来的行扫描，行内的 `}` 不是配对的依据。
- **跨行但没有花括号的声明仍按行拼**：`joinSignature` 没动，`fun veryLongName(\n    a: Int,\n)` 这类仍靠续行启发式。**Kotlin 侧已在 v2.14.0 改成按声明分界**（`declarationSpans` 用原文判续行）；`joinSignature` 现在只剩 Java 读器在用。

### v2.14.0 追加限制：按声明读，但还不是 parser

- **只递归类型体**：`class` / `interface` / `object` / `companion object` 的花括号里会被继续找声明，**函数体里不会** —— `fun f() { class Local }` 里的 `Local` 不读。
- **续行靠文本形状**：行尾是 `, = : ( + - * / | & . < [` 或以 `->` 结尾就续行，下一行以 `.` `,` `)` `]` `?:` `&&` `||` 开头也续行；`import` / `package` 一律单行。写成别的形状（例如把运算符写在行首而没有上一行收尾）会切断声明。
- **头部要压平才能分类**：类型头在跑 `KT_TYPE_DECL` 之前把换行压成空格，因为 `(.*)$` 里的 `.` 不匹配换行。主构造器参数同样只从压平后的头部取 —— 从体里取会把体内部第一个括号（比如嵌套 `value class Id(val raw: Int)`）当成外层的构造器参数。
- **基线不是正确答案**：`test/fixtures/parser/baseline.json` 记的是本版读器的输出，换读法必然有差异；v2.14.0 的 18 行差异（596 → 614 个类型，全是嵌套类型）是逐条核对后接受的。

### v2.15.0 追加限制：Java 侧同样不是 parser

- **方法体里的东西不读**：`new Runnable() { … }` 里的 `run()` 不是外层的成员，`void f() { class Local {} }` 里的 `Local` 不是类型。
- **enum 常量区按「体内第一个 `;`」切**：常量本身带 `;` 的写法（不合法）会切错；常量区之前的注解与注释按掩码处理，不受影响。
- **字段与方法靠文本形状分开**：`(` 之前出现 `=` 就是初始化器；没有 `=` 而名字又不是合法标识符时退回字段 —— 这条能吃掉 `List.of(…)`，但挡不住「一个字段的类型本身写成 `Map<String, Integer>` 又是构造器调用式初始化」这类既有形状的误读。
- **基线不是正确答案**：`test/fixtures/parser/baseline.json` 干净，说明这一版在 421 组源码集合上改了读法没改答案；但它仍然只覆盖套件用过的输入。

### v2.16.0 追加限制：括号原语只回答「配到哪」

- **只数 `()`、`[]`、`{}`**：`splitAtTopLevel()` 不数尖括号 —— `<` 既是泛型开头也是小于号，要不要当括号由调用方决定。
- **每次调用都重新掩码整段文本**：`matchingIndex()` 适合配一两个括号；同一段里成批配对要用 `matchingIndexMasked()`，先掩一次。
- **它不是 parser 也不是 tokenizer**：不判断声明边界（那是 `apisurface.ts`），不产出 token（那是 `tokens.ts`），只回答「这个括号在哪闭合」。
- **`stripStringsAndComments()` 仍逐行**：它现在只作为测试的对拍基准存在，读不了跨行字面量；新代码一律用 `maskSourceLines()`。

### v2.17.0 追加限制：切分只在深度恰好为零时发生

- **`blockBody()` 每次调用都重新掩码**：它适合配一两个括号；一段里成批配对用 `blockBodyMasked(text, masked, open)`，先 `maskSource()` 一次。
- **`braceBalance()` 只报第一个多出来的 `}`**：一段里连出两个 `}` 时 `unmatchedClose` 是第一个的偏移；第二个要靠修掉第一个之后再看，`delta` 与它不联合表示「多两个」。
- **`splitAtTopLevelMatch()` 不认纯空白匹配**：`/\s*,\s*/` 这类正则能匹配空串，空串不算分隔符，否则每个字符之间都会被切开。
- **深度转负后整段不再切**：`splitAtDepthZero()` 照抄 `license.ts` 旧实现的 `depth === 0`（不是 `<=`），所以 `MIT) OR GPL-2.0` 仍然整条落回解析。代价是 `splitAtTopLevel()` 自己的旧循环是 `depth <= 0`，合并后对失衡文本变严 —— 这是 v2.17.0 唯一一处对旧行为的收紧。
- **仍未数尖括号**：`<` 与小于号同形，泛型要由调用方自己处理（同 v2.16.0）。

### v3.0.0 追加限制：改名看作用域，注册看常量

- **改名只改解析得到的那个声明。** 一个简单名在某个文件里指向哪个类型，由「文件自己的包 → 单类型 import → 通配 import」三层决定；解析不到这个声明的文件一律不动，并在报告的 `warnings` 里列出来。
- **类改名会连文件名一起改，成员改名不会。** Java 要求公开类与文件名一致，所以 `Helper.java` 改名后旧路径就不存在了；方法、字段改名只改文本。
- **与成员同名的参数会保留。** `this.label = label` 改成 `this.title = label` 之后语义不变；把参数也一起改，会让 `this.title = title` 变得可疑。
- **项目里根本没声明这个名字时退回文本重写**，并警告 `nothing could be scoped`。这是给「名字来自依赖包」的情形留的路，不是静默成功。
- **符号索引读的是写法，不是类型系统。** 没有 classpath、没有继承链推导：`import static` 只用来绑定名字，通配 import 只有在「项目内恰好一个候选」时才敢指认。
- **注册边跨文件的条件**：字段名在项目内唯一时认裸名，写成 `Owner.NAME` 时总认。两个文件各有一个 `BLOCKS` 且都用裸名引用时，宁可不连边也不猜。
- **文件只读一次。** 节点扫描与边扫描共用同一份文本，所以一边看到的字节就是另一边看到的字节。
- **改名不碰资源**：`class` 改名不会跟着改 `assets/` 里的模型或 lang 键；那些要用 `renameKind: "registryId"` / `"langKey"`。

### v3.0.0 追加限制：26.1 无混淆，编译校验只听解析器

- **26.1 是 `year.minor` 命名**：`usesSingularDataFolders()` / `usesSingularFolders()` 先看第一位数字，`>= 26` 直接返回 true；旧的 `minor >= 21` 规则会把 `26.0` 读成「还没到 1.21」。
- **26.1 起产物无混淆**：`ModTarget` / `TargetProfile` 加了 `obfuscated`，26.1 是 `false`，所以模板不再写 reobf、不再索取映射表。其余九个目标仍是 `true`。
- **无混淆判定是证据不是声明**：必须同时满足「没有短名类」「没有 `class_12345`」「`net/minecraft` 下有至少三个可读类」才算 era 成立；少一条就退回旧判断，宁可多说一句也不误判成「干净所以没问题」。
- **`verifyBuild` 默认关**：开它意味着本机跑一个子进程，不该是生成代码的默认代价。
- **只报解析器诊断**：编译没有 classpath，`cannot find symbol` 是模板之外的噪声，只计数进 notes；进入 findings 的 `BUILD_COMPILE_ERROR` 一定是语法级的。
- **javac 强制英文诊断**：`-J-Duser.language=en -J-Duser.country=US`。中文 JDK 打印「错误: 需要 `;`」，只认 `error:` 的正则会把它读成「干净」。退出码非零又解析不出诊断时，报一条说「输出无法解析」的 error，不冒充成功。
- **`./gradlew` 只探测不执行**：Gradle 会下载工具链与 Minecraft 产物，这是用户的决定，不是工具调用的副作用。
- **无 JDK 是 skip 不是 fail**：`BUILD_CHECK_SKIPPED`（info）并说明原因 —— 机器没有 JDK，对代码什么都没说。

### v3.0.0 追加限制：Kotlin 的别名与可空性来自注解，而不是常量池

- **`typealias` 有一个条目，但没有成员。** 它是一个名字，不是一个能调用的面；`members` 恒为空不是漏读，是这个东西的定义。
- **`internal` 别名会出现在表面上，可见性是 `package`。** 与 `internal` 函数同一档：Kotlin 侧可见，Java 侧不在公共面上。
- **别名在包之间搬家不算 breaking。** 它编译期就被抹掉，没有调用方链接过它；现在报 warning。同理，**别名被删**也不计入 `breaking`。
- **可空性收窄只在两侧都声明类型时报。** 函数体推断的返回类型不携带可空性，未知不当成「不空」——否则每一次带表达式体的改动都会被报成收窄。
- **可空性存在 `member.nullability` 里，不在 `type` / `params` 里。** 描述符不区分 `String?` 与 `String`，把它们塞回类型字符串会污染每一处既有比较。
- **类文件字符串按修改版 UTF-8 解。** `C0 80` 是 `U+0000`，代理对合成一个字符；这不是宽松，是 class 文件的规范。以前用 `toString('utf8')`，类名从没暴露过问题，因为只有 `d1` 这种打包数据里才有 NUL。
- **默认参数位没解。** 需求里的 `HAS_DEFAULT_VALUE` 无法用本机可造的固件验证（没有 `kotlinc`，也没有 `kotlin-stdlib`），所以没有猜位号；默认值仍按源码里的 `=` 与 `@JvmOverloads` 读。这是模块一唯一没交付的一条。
- **`d2` 不读。** 它只是显示用的字符串表，可链接的名字都在 `d1` 里。
- **7-bit 只收 `≤ 0x7f`。** 多字节形态的 `d1` 直接放弃，当作「没有元数据」，不猜半条。

### v3.0.0 追加限制：一次调用一份契约，载荷仍在顶上

- **信封是套上去的，不是重写的。** `decompile_mc_mod_jar` 有 24 个模式分支，逐个改成返回信封会把「反编译能不能跑」和「报告长什么样」搅在一起。所以信封在**工具边界**加：`envelopDecompileReport(native)` 摊开原生报告，补上 `toolVersion` / `tool` / `summary` / `findings` / `data`。代价是**顶层字段变多了，没有变少** —— 模型读到的仍是原来那些段落，只是前面多了五行。
- **`data` 是空的，这不是漏了。** 设计稿里写的是 `data.native` 装原生报告，实现时改了：原生段落本来就在顶层，再嵌一层等于把几百 KB 的报告在 JSON 里复制两遍，而渲染器与 26 处既有调用都读顶层。`data` 留给将来真有独立载荷的工具，空对象比重复一份更诚实。
- **`target` 没有铺到全部七个工具。** `mc_mod_forward` 与 `mc_mod_toolkit` 的 `target` 是 loader + MC 版本枚举（`neoforge 1.21.1` 这类），再拿它当路径用会撞名。这两个工具保留 `root` 作路径参数，并接 `compareTarget` / `write`；`mc_mod_workspace` 同理（它的 `path` 按 action 已经是三义）。真正接 `target` 路径参数的是 `decompile_mc_mod_jar`、`mc_mod_audit` 与 `mc_mod_bridge`；`mc_mod_bridge` 的旧侧目录参数 `sourceDir` 与 `mc_mod_toolkit` 的 `left` 仍是规范名。
- **v5.0.0 起旧别名一律拒绝，不压制也不猜。** `target`、`compareTarget`、`compareJarPath`、`libraryDir`、`dryRun` 等已移除别名（含内部解析层曾接受的 `root`/`sourceDir`/`path` 作为 `target` 的旧写法）传入即抛 `E_BAD_ARGUMENT`；即使同时给出规范名也拒绝。需要写盘统一用 `write`，需要对比目标统一用 `compareTarget`。
- **旧名字不再解析，也不再写入 `notes`。** v3.x 迁移期已结束；报告的 `notes` 仍为空数组保留在信封中，但不再生成弃用提示。迁移表见 [docs/migration-v5.md](docs/migration-v5.md)。
- **schema 的指标是按 JSON 字节算的，不是文件字节。** 设计稿里「81 KB → 55 KB」量的是七个 `schema.ts` 的**文件**（含注释与缩进）；模型实际看到的入参 JSON 在 v3.0.0 是 **34.6 KB**，v4.8.0 实测 **39916 字节（39.0 KiB）**，v5.0.0 移除旧别名后降到 **36389 字节（35.5 KiB，−3527 字节）**。上限仍写成 `≤ 55000` 字节守卫（`features-v300`）；7 个工具逐项字节见 [docs/migration-v5.md](docs/migration-v5.md) 与 `test/v500-contract.mjs`。
- **`ModuleReport` 多了一个必填字段。** `toolVersion` 进了 `required`，每个用 `makeReport()` 造报告的工具自动带上；authoring 的报告结构与别人不同（`ok: true` 字面量、warnings 是字符串），没有改它的类型，而是在边界上摊进信封 —— 原生字段（`target`、`files`）留在顶层，因为 `renderAuthorReport` 与骨架测试读的就是它们。
- **SARIF 两种报告都吃。** `toSarifLog()` 接受 `ModuleReport` 与信封，判据是 `tool` 字段（`ModuleReport` 也有 `toolVersion` 与 `findings`，用它们判会把每份模块报告都读成信封，这一版的实际教训）。信封进来的驱动名是 `dsh-mc-decompiler/<tool>`，版本取 `toolVersion`；`SARIF_DRIVER_VERSION` 不再是第二个字面量，直接取 `common/version.ts` 的 `PLUGIN_VERSION`。
### v2.34.0 追加限制：载荷停在反混淆，声明的尺寸先要过账

- 缓存载荷只有「反编译 + 反混淆」这一层。`slim` 与 Gradle 脚手架在命中路径上也从头算一遍，所以它们的耗时不会因为命中而消失 —— 省的是反编译器，不是它们。
- `slim` 是否命中不改变载荷，但改变**这一次**的写盘结果：同一份载荷，`slim: true` 与 `slim: false` 写出的是两棵不同的树。
- 压缩尺寸的上界是「条目上限 + 64 KiB」。这个余量对 deflate 的膨胀来说极宽，它的存在只是为了不让一次解压前的分配听命于中央目录；真正的判据仍是 `uncompressedSize`。
- 头偏移与载荷范围都按**文件长度**校验，所以截断的 jar 会在 `read()` 里拿到可读的 `E_JAR_INVALID`，而不是 `RangeError`、短读或半截数据。
- 版本进键意味着**升级反编译器会让所有旧条目失效**。这是有意的：同一份输入换个构建，输出会变。要沿用旧条目，把 `decompilerPath` 指回原来那个 jar。
- 取不到版本时（路径名里没有、manifest 也没有）用空串参与哈希，与任何具体版本都不同档 —— 未知构建既不复用已知构建的条目，也不在彼此之间复用。
- 键里仍然不记反编译器 jar 的**路径**：同一个版本换一份拷贝仍命中。版本相同而内容不同（自编译的 fork）不在这一版的处理范围里。

### v2.33.0 追加限制：缓存键认文本，资源上限只有一个，归档一次调用开一个

- **摘要按字节算，不按解析结果算**：同一张表换个文件编码/行尾就换了摘要，代价是多跑一次，不会用错缓存。反过来，表尾多一个换行也算另一张表。
- **摘要不是完整性校验**：只取 sha256 前 16 位，只拿来分键，不进报告、不回显、不做信任判断。
- **没有文本的表回落到 `origin`**：手工构造的 `MappingTable` 走这条；五个装载器产出的表都带摘要。
- **官方映射被 `refresh` 重下也会换键**：摘要来自缓存文件的内容，文件变了键就变 —— 这是顺带的好处，不是新机制。
- **资源上限仍是 32 MiB**：17–32 MiB 现在能提取，是因为调用方与提取器用同一个数，不是因为放宽；33 MiB 以上照旧跳过（跳过，不是失败）。
- **`entry.uncompressedSize` 来自中央目录**：它可以撒谎，所以读之后的长度检查没删；撒谎只会让那一条被跳过。
- **`listOnly` 不受上限影响**：列目录不读内容。
- **池子是每次工具调用一个**：batch 的每个 job 各自建池关池，所以不会把一整批 jar 同时开在手上；Jar-in-Jar 的 payload 属于同一次调用，共用一个池。
- **借用方不得关闭借来的归档**：池子统一在 `finally` 里关；关池之后再借会抛 `E_JAR_INVALID` —— 走到那里说明代码有 bug，不是输入问题。
- **池子的前提是「一次调用里同一个 jar 不会被改写」**：现在唯一的写入目标是输出 jar，且总是新路径；将来若有原地改写的路径，必须先关池。
- **归档句柄活到调用结束**：`decompile` 期间 vineflower 的 JVM 在读同一个 jar（只读共享），七个模式实测都通过。
- **解析次数只减到 1，不能到 0**：不给 `--format` 之类的选项时仍要读一遍目录才知道有什么；这一版保证的是「同一个文件在一次调用里只读一遍」。

### v2.32.0 追加限制：一条路径上的两份文件按各自的文本区分

- **先后只由文本字典序决定**：不看 mtime、不看大小、不做内容语义判断，码位序就是答案。
- **同一份文本列两次仍是平手**：稳定排序保留调用方顺序 —— 这种平手看不见，因为两份输入本就相同。
- **同一文件内的类型仍按书写顺序**：它们共享同一份来源文本，比较返回 0，排序因此不动它们。
- **来源文本不进报告**：它记在 `WeakMap` 里，`ApiType` 的形状与序列化输出一个字符没变。
- **合并后的落位没变**：门面仍落在自己那个文件的路径位置上（v2.25.0 的约定）。

### v2.31.0 追加限制：一份词法，三个问题

- **只合成一层，不是合成一个文件**：`spans.ts` 只说「这一段是代码还是文本」，`scan.ts` 仍只认掩码，`tokens.ts` 仍是唯一产出 token 的地方；三者互不越界，测试直接读源码断言 import 关系。
- **`scan.ts` 不吃 token**：括号配对只需要「这段是不是文本」，不需要「这是什么种类的 token」，走 token 层实测 2.7–4.1× 慢。
- **不宣称变快**：改后吞吐 0.95–0.98×，三次重复都在噪声内；文件头写的是「不花钱」，不是「更快」。
- **code run 的细分粒度是钉住的**：换行与制表符是两个 space token，`1_000` 与 `0x1FL` 的规则照旧；重构不许顺手「优化」这些边界。
- **未闭合的 `'` 仍留在 code run 里**：这是旧掩码的形状，改成「一个字符 token」会让同一份源码的掩码与 token 再次分家。

### v2.30.0 追加限制：换行写出来的类型属于上面那条声明

1. 向前看认的是**已写出的文字**：`val x` / `var x` / `fun f()` 之后一行以 `:` 开头就拉进来。Kotlin 里那种写法只能是类型，所以不会误接；反过来若真有别的东西以 `:` 起头，也会被当成类型。
2. 只认 `val` / `var` / `fun` 三种头部（前置修饰符任意，含 `lateinit` / `override` / `const` / `suspend` / `operator`）。类型头部走另一个判据（v2.29.0）。
3. 属性、函数、`const val`、接口里的抽象属性、顶层属性都吃这条规则；它们只是在不同的主人身上落地。
4. 一条声明只有**第一个**换行处会这样连接：类型自己再折行时靠原有规则（行末的 `,` `=` `:` 或未闭合的括号）继续。
5. 没有凭空造出类型这件事仍然是硬的：这条规则只让类型落回它该在的那条声明，不会把 `Int` 读成一个新类型。

### v2.29.0 追加限制：花括号另起一行属于上面那条声明

- 这条向前看只在**换行处**生效。行内怎么切仍然由「有没有未闭合的括号、逗号、等号、算符」决定。
- 下一个字符是 `:` 时，只有已写出的部分已经是类型头（`class` / `interface` / `object`，可带修饰符）才会把下一行拉进来。属性 `val x` 换行写 `: Int` 走的是原来那条续行规则，不会被当成新类型。
- Java 侧不受影响：`declarationSpans()` 只服务 Kotlin 的声明边界，Java 有自己的读器。
- 花括号另起一行、中间夹一行注释时仍然认得出来（注释先被掩码）。
- 同一条规则对函数也生效（`fun f()` 换行 `{`），但成员读法不变——带体的声明只读头部。
- 一条声明如果在文件末尾、下一行什么都没有，仍按原来的规则结束。

### v2.28.0 追加限制：常量区按括号走法读，不按正则读

- 实参里出现 `<` / `>` 不再被当成括号，因为常量实参按 `splitAtTopLevel(statement, ',')` 切时**尖括号开关是关的**——那里是表达式，不是类型表。
- `topLevelIndexOf()` 不夹零：深度转负时返回 `-1`，也就是「找不到」。只有配平的文本才有顶层字符。
- Kotlin 常量区结束在体内第一个顶层 `;`。`;` 之前的一切都算常量，包括带体的常量。
- 注解只认常量名前面那一段；写在实参里的注解不改变边界。
- ~~Kotlin 类型的左花括号写在**下一行**（Allman 风格）时整类成员仍然读不出来~~ —— v2.29.0 起不再成立：`declarationSpans()` 在换行处向前看，`{` 与类型头后的 `:` 都会把下一行拉进同一条声明。
- Java 枚举没有 `;` 时整段都是常量；有 `;` 时其后照旧按声明级递归读。

### v2.27.0 追加限制：别名是名字，不是类型

1. **别名不进表面。** class 文件的描述符里没有它，读成 `ApiType` 会让每一对源码与 jar 都多一条 jar 永远没有的条目；判据与 v2.26.0 相同：两侧必须能对齐的东西才算 API。
2. 名字还活在 `kotlin.Metadata` 里（protobuf），本工具不解码它——所以「别名改了名」这件事现在报不出来，这是取舍不是遗漏。
3. 自引用的别名（`typealias A = A`）原样保留，不循环展开。
4. 只展开同文件与同包按 `import` 跟随得到的别名；依赖里的别名无从得知，仍按未知名字报。
5. `typealias` 折行时以「括号闭合且末字符不在 `[=,.:(&|-]` 里」判断写完，所以一行写 `=` 后面什么都没有会继续吃下一行——宁可多吃一行，也不要在类型中途停下。
6. 一个只有 `typealias` 的文件什么也不发布：既没有类型，也没有门面类（与 v2.23.0 钉住的「什么时候没有门面」一致）。

### v2.26.0 追加限制：美元符是编译器的，不是作者的

- 判据是成员名里有美元符，不是「可见性是 internal」——class 文件不记录后者，只记录了改名。
- 反引号名与 `@JvmName("a$b")` 是作者唯一能故意写美元符的两种写法，它们会被一起丢掉。
- 只有 Kotlin 类受影响。Java 类上含美元符的成员照旧报，类名里的美元符也一向不动。
- Kotlin 判定先看 `SourceFile`（`.kt` 才算），没有才看 `kotlin.Metadata` 注解；两者冲突时明确证据赢。
- 「整类都是被改名的成员就不报」只认 `X.kt` → `XKt`；`@file:JvmName("Utils")` 那种门面名与文件名无关，仍会读成一个空类型。
- 这条空门面规则在测过的七个真 jar 上都没有见证（`emptyFacades=0`），它由手搓的 class 文件钉住。

### v2.25.0 追加限制：列表按文件排序，文件内按书写顺序

- **排序键只有一个：`relative`**。不是包名、不是类型名、不是目录深度。`src/main/java/…` 排在 `src/main/kotlin/…` 前面是码位比较的直接结果，不是特意按语言分档。
- **文件内不排序**：稳定排序保留同一文件里类型的书写顺序，`class Helper` 写在 `fun helper()` 前面就先出现，反过来就后出现。读过源码那一行就知道答案该长什么样。
- **合成的门面落在它自己那个文件的路径位置上**，`line` 仍是 1（`@file:JvmName` 那一行），所以它与同文件的其他类型谁先出现由书写顺序决定，不会因为它是合成类型就被提前。
- **成员顺序、`relative`、`line`、去重结果一概不动**：这一版动的只有类型在列表里的先后。
- **只承诺「同一集合、同一读器 → 同一答案」**，不承诺跨版本一致：v2.24.0 及更早的调用方如果刻意按自己的顺序列文件来排报告，升级后顺序会变成路径序。
- **jar 侧不参与排序**：`extractJarSurface()` 的顺序仍是 zip 里的条目顺序，两侧配对按 fqn 做，不靠位置。

### v2.24.0 追加限制：合并按路径排，位置仍按调用方的顺序（v2.25.0 起整份列表按文件排序，末两条只保留到那一版）

- **只有真正共享一个 JVM 类的文件才进合并组**，判据仍是 v2.23.0 那条：同一个 fqn、且每一份都是门面。门面撞真类那样的非法写法照旧报两个类型。
- **合并前按 `relative` 做一次码位比较**（不是本地化比较，也不看目录深度）。`One.kt` < `Three.kt` < `Two.kt` 是码位顺序，不是人眼里的字母顺序。
- **合并后的类型自称的 `relative`/`line` 来自路径最靠前的那个文件**，所以它的成员行号只有第一个文件在对得上；其余文件贡献的成员，行号是那几个文件里的行号。这是合成类型的固有代价，不是这次的取舍。
- **它在返回列表里的位置曾跟着调用方**：合并后落在「规范文件在输入里的那个位置」。输入顺序换了，这个位置也会换，跟列表里其他每一个类型一样 —— v2.25.0 把整份列表改成按文件路径排，这条从那时起不再成立。
- **两份文件声明同一签名（名字与参数表都相同、返回类型不同）时只留一条**，留的是路径最靠前的那一份。这写法 Kotlin 本身就拒绝（同一个类里同签名两个函数），读器只是把答案固定下来，不替你纠错。
- **同一个文件在输入里列两次**时，两份贡献的相对路径相同，稳定排序保留调用方顺序，成员去重后与只列一次相同。

### v2.23.0 追加限制：门面按 fqn 合并，只合门面

- **合并的是成员，不是声明**：同 fqn 的门面按文件出现顺序拼接成员，重名的（种类 + 名字 + 参数表都相同）只留第一条。
- **只合门面**：`@file:JvmName("Box")` 撞上一个真类 `Box` 是非法 Kotlin（`Duplicate JVM class name`），读器仍报两个同 fqn 的类型 —— 折进去等于用宽容掩盖编译错误。
- **合并后的门面记第一个文件的 `relative`**：成员各自带 `line`，但没有文件字段，第二个文件的成员行号只在那一个文件里有意义。
- **`internal` 仍然不算发布表面**：字节码里它是 public static、名字带 `$module` 修饰，两侧本来就对不上名字；这条是 v1.9.0 定的口径，这一版只在注释里写清代价。
- **`typealias` 仍然不产出类型**：class 文件里没有载体，补上只会制造反向偏差。

### v2.22.0 追加限制：编译器写的方法按引导方法认，不按名字认

- **只认 `ObjectMethods.bootstrap`。** 记录里存的是「哪些方法的 `invokedynamic` 绑在某条引导方法上」，而这条引导方法必须由 `java/lang/runtime/ObjectMethods` 的 `bootstrap` 提供。换别的引导方法（`StringConcatFactory` 之类）不会被认成编译器写的。
- **名字不参与判断。** `equals` / `hashCode` / `toString` 三个名字本身没有特殊待遇：作者手写的 `toString` 有成员、编译器生成的没有，区别只在那条 `invokedynamic`。
- **字节码解码只走到「长度对不对」这一层。** 不解操作数、不建控制流；`tableswitch` / `lookupswitch` 按四字节对齐跳过跳转表，`wide` 分 4 / 6 字节，遇到没有建模的 opcode 立即停止扫描该方法的 `Code`——宁可漏记一条，也不把偏移读错。
- **`compilerGenerated` 是标签，不是删除。** `ClassStructure.methods` 里它们照旧在，跳过发生在 `compiledType()`；直接读 `parseClassFile()` 的调用方看到的是带标签的全集。
- **record 的种类判定只有这一次比较。** `compiledType()` 用点号形的 `java.lang.Record` 比 `structure.superName`，此前写成斜杠形所以永不成立；这一条与「丢掉三个方法」是两个独立的病，同一个 jar 上都能看到。
- **语料零漂移。** 421 组源码集合 / 614 个类型改前改后 digest 相同——解析器只读 `.java`，不读 class 文件。这一版的证据是定向探针（真 javac 25 编的 `R` 从 5 个成员降到 2、`Pr` 的 jar 侧从 4 降到 2、两侧完全对齐）与 `test/features-v2220.mjs` 的 14 项（该套件自己按字节写 class 文件，不需要 JDK）。

### v2.21.0 追加限制：体在边界处就被切掉，不是事后过滤

- **声明跨度没换，边界只是多了一条。** `javaDeclarationSpans()` 仍按括号外的 `;` 与关掉自己那个体的 `}` 定界；这一版加的是「带体的声明在开那个体的 `{` 处读作结束」，然后再交给成员读取器。所以 span 本身照样覆盖整个体——任何还要看体的调用方（比如 `bodyBrace()`）行为不变。
- **以 `;` 结尾的声明保留全文。** `Runnable job = new Runnable() { … };` 也是带花括号的字段，切在 `{` 会把它的类型读丢；判据是 `bodyOpen >= 0 && !body.trimEnd().endsWith(';')`。
- **`NON_MEMBER_WORDS` 回到四个词：`class` / `interface` / `enum` / `record`。** 语句关键字（`if` / `for` / `new` / `validate` …）不再需要名单，因为语句到不了成员读取器；留着那份名单只会掩盖真正的范围错误——它挡住的从来不是「语句」，而是「读错了地方」的症状。
- **方法体里的局部类型仍不读。** 这不是这一版的范围：`public Object make() { class Local { … } }` 里那句 `class Local` 被切在方法体的 `{` 处，`Local` 不出现。要读它得先读方法体，那是 parser 的活。
- **匿名类、lambda、数组初始化仍按 `;` 走。** 它们以 `;` 结尾，所以仍整段交给成员读取器；成员读取器的「`(` 之前出现 `=` 就是初始化器」那条判断在这一版没改，也正是它让这三种形状仍是字段。
- **语料零漂移。** 421 组源码集合 / 614 个类型改前改后 digest 相同——语料里没有紧凑构造器，也没有体里的调用语句。这一版的证据是定向探针（12 个形状不变、8 个紧凑构造器体里 3 处发明成员消失）与 `test/features-v2210.mjs` 的 20 项。

### v2.20.0 追加限制：组件读成访问器，构造器不读，编译器写的那三个方法也不读

- **组件是访问器，不是字段。** `record R(int a)` 里 `a` 是 private final 字段，另一个类只能叫 `a()`。记成字段会让源码侧与 jar 侧天天对不上（jar 侧字段 private、根本不出现）。
- **构造器不属于表面，这一版也没加。** `compiledMember()` 本来就跳过 `<init>`，两侧早已一致；在这里补一个等于制造新的不一致。紧凑构造器 `public Compact { … }` 同理不是成员。
- **编译器写的 `equals` / `hashCode` / `toString` 没有补。** 源码没声明过它们，class 文件里有；而读 class 文件的这一侧不保留方法体，分不出「编译器写的」与「作者写的」。所以一个普通 record 跨两侧比较仍会多出这三条 —— 这是已知差额，不是没修完的 bug（作者亲手写的那份在源码侧照样读出，两侧也对得上）。
- **写出来的访问器与隐含的是同一个。** `record Override(int a) { public int a() { … } }` 只出一条 `a()`；去重按「种类 + 名字 + 参数表」。
- **注解类型的元素按接口一样隐式 `public`。** `int value();` 以前在这里被丢掉，而 jar 侧一直报 `public abstract int value()`。
- **跨进体的语句不再冒充成员。** 紧凑构造器没有参数表，声明跨度会跑过它到第一个 `;`，于是体里的 `if (…)` 曾被读成一个叫 `if` 的方法、返回类型叫 `Compact {`。语句关键字开头的声明现在直接丢弃。

### v2.19.0 追加限制：子句边界来自 token，头部两组括号是跳过而不是解析

- **关键字只在角度深度零才算**：`extends` / `implements` 必须是 `word` token 且不在任何 `<…>` 里才当分隔符。代价是：如果源码写成 `class A extends Base /* implements X */ implements Y`，注释被掩码抹平，两个关键字都能看见——这仍然对；但 `<T extends Foo>` 里的那个 `extends` 现在**不**换逗号，如果某天需要读上界，得另开一条路，不能指望 `supertypeClauseText()` 的产物。
- **record 的组件表整组丢掉**：`record R(int a, String b)` 的组件不是父类型，所以 `supertypes` 是空数组（之前是 `["int a, String b"]`）。但组件本身也没被建模成 API——record 的访问器 `a()` / `b()` 不在 `members` 里，这一版没补（v2.20.0 补上了）。
- **Kotlin 侧只认前两组括号**：类型参数 `<…>` 与主构造器 `(…)`，构造器前的 `private` / `public` / `protected` / `internal` 与 `constructor` 关键词会被吃掉；写在类名前的注解不在这个函数的视野里（那由 `stripLeadingAnnotations()` 处理）。`where` 子句没建模：它落在最后一段里，由 `simpleType()` 过滤掉而不是被识别。
- **`by` 之后的委托表达式不进 API**：`class D : Base by helper` 的父类型是 `Base`，`helper` 不出现——委托目标本来也不是类型面的一部分。
- **语料零漂移**：421 组源码集合 / 614 个类型改前改后 digest 相同，因为语料里既没有 record 组件表，也没有 Kotlin 构造调用形式的父类型。这一版的证据是定向探针（11 个形状，5 处读数改变），不是回归基线。

### v2.18.0 追加限制：尖括号是一个开关，不是一层推断

- **`angles` 默认关闭**：`<` 与小于号同形，猜错一次就把一串类型切碎。只有已经知道是类型或参数表的文本才该开 —— `apisurface.ts` 十六个调用点全部是这种文本。
- **开关里 `>` 夹零、`<` 直接加一**：所以 `(a) -> b, c` 与 `x >= 1, y` 仍然在逗号处切开；代价是文本失衡时不再是「整段不切」而是继续切 —— 这一档和 `)` 的规则相反，因为箭头与比较号在类型表里到处都是。
- **`implements` 与 `extends` 在切之前被换成逗号**：`extends Base<…> implements A, B` 里只有最后一组逗号是分隔符，不先换关键字的话第一个父类型会把后面的接口一起吞掉。代价是 `implements` 出现在泛型实参里的写法（不合法但源码里见过）会被误切。
- **类型参数列表按括号截断，不再用正则**：`fun <K : Comparable<K>, V>` 的上界里有 `>`，`/^<[^>]*>/` 会截在那里。代价是 `matchingAngle()` 找不到闭合时整段当没有类型参数处理，成员仍按无泛型的形状读。
- **`>>` 不是词法记号**：`Map<String, List<Foo>>` 靠两个 `>` 各自减一，间距被掩码抹平后 `> >` 与 `>>` 不可区分。
## 11. MC Mod 撰写模块（`author_mc_mod_code`）

v0.6.0 起插件注册**第二个工具**，用于编写你自己的 Forge / NeoForge 模组代码。它与逆向工具完全解耦：独立的 `src/author/` 目录、独立参数、独立报告，`enableAuthoring: false` 时不会注册。

> ⚠️ 原创提示：本模块只生成**新**代码与工程骨架，不会从任何人（包括你自己反编译的产物）中复制代码。请确保生成结果属于你的原创作品；参考第三方项目时遵守其许可协议，不要重新分发他人的模组或源码。

### 11.1 目标矩阵

| 加载器 | MC | Java | 加载器版本 | Gradle 插件 | 元数据文件 | 注册持有者 | `ResourceLocation` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| forge | 1.20.1 | 17 | 47.4.28 | `net.minecraftforge.gradle` `[6.0,6.2)` | `META-INF/mods.toml` | `RegistryObject` | `new ResourceLocation(...)` |
| neoforge | 1.20.4 | 17 | 20.4.237 | `net.neoforged.gradle.userdev` 7.0.85 | `META-INF/neoforge.mods.toml` | `DeferredHolder` | `new ResourceLocation(...)` |
| neoforge | 1.20.6 | 21 | 20.6.119 | `net.neoforged.gradle.userdev` 7.0.145 | `META-INF/neoforge.mods.toml` | `DeferredHolder` | `fromNamespaceAndPath(...)` |
| neoforge | 1.21.4 | 21 | 21.4.121 | `net.neoforged.moddev` 2.0.78 | `META-INF/neoforge.mods.toml` | `DeferredHolder` | `fromNamespaceAndPath(...)` |
| neoforge | 1.21.1 | 21 | 21.1.217 | `net.neoforged.moddev` 2.0.78 | `META-INF/neoforge.mods.toml` | `DeferredHolder` | `fromNamespaceAndPath(...)` |
| neoforge | 1.21.11 | 21 | 21.11.48 | `net.neoforged.moddev` 2.0.78 | `META-INF/neoforge.mods.toml` | `DeferredHolder` | `fromNamespaceAndPath(...)` |
| fabric | 1.20.1 | 17 | 0.16.10 | `fabric-loom` 1.9.2 | `fabric.mod.json` | `Registry.register` | `new ResourceLocation(...)` |
| fabric | 1.21.1 | 21 | 0.16.10 | `fabric-loom` 1.9.2 | `fabric.mod.json` | `Registry.register` | `fromNamespaceAndPath(...)` |
| fabric | 1.21.4 | 21 | 0.16.10 | `fabric-loom` 1.10.1 | `fabric.mod.json` | `Registry.register` | `fromNamespaceAndPath(...)` |
| neoforge | 26.1 | 25 | 26.1.0 | `net.neoforged.moddev` 2.0.148 | `META-INF/neoforge.mods.toml` | `DeferredHolder` | `fromNamespaceAndPath(...)` |
| fabric | 26.1 | 25 | 0.18.4 | `net.fabricmc.fabric-loom` 1.15-SNAPSHOT | `fabric.mod.json` | `Registry.register` | `fromNamespaceAndPath(...)` |

> 26.1 行（v3.1.0 校准）：Java 25、Gradle wrapper 9.4.0；Fabric API `0.144.1+26.1`。Fabric 26.1 模板用标准 `implementation` 与 `jar` 任务，不写 `mappings loom.officialMojangMappings()`、`modImplementation` 或 `remapJar`。

### 11.2 模式与参数

`mode` 四选一：`scaffold`（整工程）· `snippet`（单个组件）· `check`（静态检查）· `docs`（重生成文档）。

| 参数 | 适用模式 | 说明 |
| --- | --- | --- |
| `iUnderstandOriginality` | 全部（必填） | 必须 `true`，否则 `E_ORIGINALITY_NOT_CONFIRMED` |
| `loader` / `mcVersion` | 全部（必填） | 必须在矩阵内，否则 `E_TARGET_UNSUPPORTED` |
| `modId` / `packageName` | scaffold / snippet | 小写 mod id 与 Java 包名，均有严格正则校验 |
| `modName` / `className` / `version` / `group` / `license` | scaffold | 展示名、主类名（默认 `<Pascal>Mod`）、版本（0.1.0）、Maven group、许可证名（MIT） |
| `component` | snippet（必填） | `block`/`item`/`entity`/`block-entity`/`recipe`/`tag`/`event`/`config`/`network`/`jei` |
| `referenceDir` | scaffold / snippet | 参考你现有源码的缩进与版权头 |
| `includeDocs` | scaffold | 是否写 `docs/DEVELOPMENT.md` + `docs/REGISTRY.md`，默认 true |
| `outputDir` / `overwrite` | 全部 | 默认 `<cwd>/mods/<modId>-<mcVersion>`（check/docs 默认 `<cwd>`） |

### 11.3 示例

```jsonc
// 生成一个 NeoForge 1.21.1 工程骨架
{ "iUnderstandOriginality": true, "mode": "scaffold", "loader": "neoforge",
  "mcVersion": "1.21.1", "modId": "livedemo", "modName": "Live Demo",
  "packageName": "com.example.livedemo", "outputDir": "D:/mods/livedemo" }
```

```jsonc
// 生成一个方块类 + 方块实体，风格跟随反编译输出目录
{ "iUnderstandOriginality": true, "mode": "snippet", "loader": "forge",
  "mcVersion": "1.20.1", "modId": "livedemo", "packageName": "com.example.livedemo",
  "component": "block-entity", "referenceDir": "D:/decompiled/MyOldMod" }
```

```jsonc
// 检查刚生成/刚写完的工程
{ "iUnderstandOriginality": true, "mode": "check", "loader": "neoforge",
  "mcVersion": "1.21.1", "outputDir": "D:/mods/livedemo" }
```

```jsonc
// 重新生成注册清单与开发文档
{ "iUnderstandOriginality": true, "mode": "docs", "loader": "neoforge",
  "mcVersion": "1.21.1", "outputDir": "D:/mods/livedemo" }
```

### 11.4 生成物布局与命令

```
livedemo/
├── build.gradle / settings.gradle / gradle.properties / .gitignore
├── src/main/java/com/example/livedemo/
│   ├── LiveDemoMod.java          # @Mod 入口，注册到 mod 事件总线
│   ├── registry/ModRegistry.java # DeferredRegister(BLOCKS/ITEMS) + 示例方块/物品
│   └── ...                       # snippet 生成的组件
├── src/main/resources/META-INF/neoforge.mods.toml
└── docs/DEVELOPMENT.md · docs/REGISTRY.md
```

报告里的 Gradle 命令固定为 `./gradlew build` / `./gradlew runClient` / `./gradlew runServer`，先 `build` 让编译器指出还需要什么。

## 12. Mod 维护工具集（`mc_mod_toolkit`）

第三个工具，15 个模式与「日常维护一件 mod 需要做的事」一一对应（第四到第六个工具见 §13，结构分析模式见 §14）。与逆向模块完全解耦：不读写 `decompile_mc_mod_jar` 的状态，只吃「一个源码目录」或「一段文本」。

```yaml
# profile 的 cordis.patch.yml
- insert:
    - id: dsh-mc-decompiler
      name: dsh-mc-decompiler
      config:
        enableToolkit: true        # 关掉即整个工具不注册
```

### 12.1 模式与必填参数

| mode | 需要的输入 | 产出 |
| --- | --- | --- |
| `migrate` | `root`、`fromLoader`/`fromMcVersion`、`loader`/`mcVersion`（目标）、`write` | 补丁清单 + 变更记录；`write: true` 才写盘 |
| `splitmerge` | `root`、`action:split` + `packages[]`，或 `action:merge` + `sources[]` | 复制/合并后的目录树 + 冲突清单 |
| `junittest` | `root`（+ `testKind`、`className`） | `<Class>Test.java`、`<Class>GameTests.java` |
| `logs` | `logPath` 或 `text` | 诊断、证据、修复建议 |
| `assets` | `root`、`loader`、`mcVersion` | blockstates/models/lang/配方/标签 |
| `textures` | `root` | 缺失贴图、缺失父模型、未引用贴图 |
| `api` | `root`（+ `iOwnTheRights:true`） | Markdown API 文档 |
| `format` | `root`（`write: false` 可只看不写） | 格式化后的源码 |
| `toml` | `root` 或 `text` | 校验结果与补全建议 |
| `changelog` | `left`、`right` 两个源码目录 | Markdown 变更记录 |
| `packcheck` | `root` | 打包前风险清单 |
| `gradledeps` | `text`（`gradle dependencies` 的输出） | Mermaid 依赖图 + 清单 |
| `rename` | `root`、`renameKind`（`class`/`package`/`registryId`/`langKey`）、`renameFrom`、`renameTo` | `file:line` 补丁表 + 移动清单；默认 dry run，`write: true` 才写盘 |
| `langcheck` | `root`（+ `defaultLocale`，默认 `en_us`） | 缺键 / 缺 locale / 占位符不一致 / 未使用键 |
| `arch` | `root`（+ `godClassLines`，默认 `600`） | 包依赖 Mermaid 图、包级循环、类规模排行、外部依赖 |

所有模式都要求 `iUnderstandOriginality: true`（原创闸门），`api` 额外要求 `iOwnTheRights: true`。

### 12.2 示例

```jsonc
// 1) Forge 1.20.1 项目迁到 NeoForge 1.21.1（只看补丁，不写盘）
{ "iUnderstandOriginality": true, "mode": "migrate",
  "root": "D:/mods/ruby", "fromLoader": "forge", "fromMcVersion": "1.20.1",
  "loader": "neoforge", "mcVersion": "1.21.1" }

// 2) 解析崩溃日志
{ "iUnderstandOriginality": true, "mode": "logs",
  "logPath": "C:/Users/me/AppData/Roaming/.minecraft/crash-reports/crash-2026-11-17.txt" }

// 3) 从已有注册生成资产（1.21.1，单数目录）
{ "iUnderstandOriginality": true, "mode": "assets",
  "root": "D:/mods/ruby", "loader": "neoforge", "mcVersion": "1.21.1" }

// 4) 打包前全量自查
{ "iUnderstandOriginality": true, "mode": "packcheck", "root": "D:/mods/ruby", "loader": "neoforge", "mcVersion": "1.21.1" }

// 5) 把一个方块从 ruby_block 改名为 crimson_block（先看计划）
{ "iUnderstandOriginality": true, "mode": "rename", "root": "D:/mods/ruby",
  "renameKind": "registryId", "renameFrom": "ruby_block", "renameTo": "crimson_block" }

// 6) 文案一致性：代码用到的键是否都有 en_us / zh_cn
{ "iUnderstandOriginality": true, "mode": "langcheck", "root": "D:/mods/ruby", "defaultLocale": "en_us" }

// 7) 包依赖图与循环
{ "iUnderstandOriginality": true, "mode": "arch", "root": "D:/mods/ruby", "godClassLines": 600 }
```

### 12.3 版本知识边界

`migrate`、`junittest`、`assets` 需要目标版本，只接受与撰写模块相同的五个组合：forge 1.20.1；neoforge 1.20.4 / 1.20.6 / 1.21.1 / 1.21.11。其余版本报 `E_TARGET_UNSUPPORTED`，不会瞎猜。

### 12.4 限制

- 迁移规则是**正则级**的：能改 import、`RegistryObject`→`DeferredHolder`、`ResourceLocation` 构造、`modId` 读取方式等高频点，但不会理解复杂泛型或自定义事件总线封装，改完必须在 IDE 里编译。
- `assets` 生成的配方是自引用占位（1 进 1 出），必须手工替换；`zh_cn` 暂时照抄英文。
- `textures` 只认 `assets/**/*.json` 里的引用，`.mcmeta`、动画帧、着色器里的贴图路径不解析。
- `api` 只接受源码目录，不直接吃 jar；反编译源码会丢掉注解与注释，文档里会标注。
- `gradledeps` 依赖 `gradle dependencies` 的文本输出，不自己跑 Gradle（不联网、不下载）。
- `rename` 是文本级改写，不做类型解析：同名不同义的符号会被一起改；`registryId` 依赖 `mods.toml`/`assets/<ns>/` 推断命名空间，非常规布局可能漏改。
- `langcheck` 只认 `translatable`/`translate`/`getTranslation` 三种写法，自定义 `I18n` 封装会被误报为「未使用」。
- `arch` 只看 `import`：同包内依赖、反射、`Class.forName` 不产生边；循环按包粒度报告，不展开到类。
- 所有模式都是进程内同步文件操作，没有后台队列；大目录请用 `maxFiles` 限流。

## 13. 逆向审计 / 正向开发 / 双向联动（0.9.0）

三个新工具，与既有逆向 / 撰写 / 维护工具零耦合：各自一份参数 Schema、分派、渲染；共享层只有 `src/common/`（报告结构与参数强制转换）。任一开关关掉，其余工具照常注册。

### 13.1 工具与模式

| 工具 | 模式 | 输入 | 产出 |
| --- | --- | --- | --- |
| `mc_mod_audit` | `obfuscation` | `target`（`iOwnTheRights: true`） | 混淆类型（ProGuard / Allatori / 自定义控制流 / 无）、0–100 难度、置信度、三类得分、信号、指标 |
| | `strings` | `target`、`minStringLength` | 解密方法 + 调用点数、加密字面量样本、明文线索；或 `strong-encryption` 判定 |
| | `native` | `target` | native 方法与签名、调用类、`System.load*`、jar 内原生库 |
| | `reflection` | `target` | 反射调用点（按 code 分）、动态目标、按类调用链 |
| | `rules` | `target`、可选 `rulesPath`、`exportRules` | 命中规则明细；`exportRules: true` 写出规则模板 JSON |
| | `bytecode-diff` | `target` + `compareJarPath` | 新增/删除/变化类，常量池、成员、方法体 sha1、访问标志级差异 |
| | `risk-report` | `target`、`writeReport`、`outputDir` | A–F 等级 + 分数 + Markdown 审计报告（可落盘） |
| | `classloader` | `target` | 自定义 ClassLoader、`defineClass` 调用、动态注入链 |
| `mc_mod_forward` | `translate` | `root`、`locale`、`locales`、`translationTablePath`、`exportPath` | 补全后的 lang JSON（按需写出翻译表），回退条数 |
| | `jei` | `root`、`integration`（`jei`/`emi`）、`target` | 插件类源码（`@JeiPlugin` 或 `@EmiEntrypoint`） |
| | `datapack` | `root`、`datapackKind`、`name`、`target` | `data/<ns>/<folder>/<name>.json` |
| | `config` | `root`、`name`、`loader` | 配置 spec 类 + 原版 widget 配置界面 |
| | `dependency-check` | `root` | 坐标冲突、加载器混用、MC 版本不一致、ID 冲突 |
| | `update-check` | `root`、`updateSource`、`target` | 更新检测类源码（HttpClient + Modrinth/GitHub） |
| | `multiloader` | `root`、`target` | Forge + NeoForge 三工程布局与公共源码 |
| | `release-check` | `root`、`exportPath` | 9 项发布清单 + Markdown 检查表 |
| | `recipe-audit` | `root`、`target`（决定 1.20.5 前后的字段方向）、可选 `vanillaIdsPath` | 配方/标签审计：`result.item` 未迁移、`result.id` 用在旧版本、1.21 目录单复数、未知 tag/物品 id（含原版快照核对：配方引用 + item/block/entity_type/enchantment 标签条目 + 药水文件里的效果 id，快照可带七类 id）、id 冲突、坏 JSON；输出合成链 Mermaid |
| `mc_mod_bridge` | `cleanup` | `sourceDir`、`outputDir`、可选映射参数 | 清理残留后的模板目录（输入树不动） |
| | `search` | `sourceDir`（反编译库）、`root`（工程）、`query` | 两侧 `file:line` 命中与重叠判定 |
| | `guard` | `root`、可选 `rulesPath`、`writeRules` | 源码级违规行；`mc-mod-guard-rules.json` |

> 上表是 v0.9.0 的 19 个模式。v0.10.0 追加的 8 个（`cfg` `locate` `constants` `callchain` `mixin-conflict` `registry-graph` `config-drift` `version-diff`）见 §14；v0.11.0 追加的 16 个模式与第 7 个工具 `mc_mod_workspace` 见 §15。

### 13.2 示例

```jsonc
// 1) 混淆与加固评估
{ "mode": "obfuscation", "target": "mods/example.jar", "iOwnTheRights": true }

// 2) 字节码级 diff：看常量池与合成成员变化
{ "mode": "bytecode-diff", "target": "mods/example-1.2.jar", "compareTarget": "mods/example-1.1.jar", "iOwnTheRights": true }

// 3) 分级审计报告（写 <jar>-audit.md）
{ "mode": "risk-report", "target": "mods/example.jar", "iOwnTheRights": true, "writeReport": true }

// 4) 自定义规则库扫描
{ "mode": "rules", "target": "mods/example.jar", "iOwnTheRights": true, "rulesPath": "audit-rules.json" }

// 5) 补全中文翻译（先看计划，再落盘）
{ "mode": "translate", "root": "D:/repo/mymod", "locale": "en_us", "locales": ["zh_cn"] }
{ "mode": "translate", "root": "D:/repo/mymod", "locale": "en_us", "locales": ["zh_cn"], "write": true }

// 6) EMI 插件模板
{ "mode": "jei", "root": "D:/repo/mymod", "integration": "emi", "target": "neoforge 1.21.1" }

// 7) 1.21 进度 JSON
{ "mode": "datapack", "root": "D:/repo/mymod", "datapackKind": "advancement", "name": "root", "target": "neoforge 1.21.1" }

// 8) 发布前 9 项预检
{ "mode": "release-check", "root": "D:/repo/mymod", "exportPath": "docs/release-checklist.md" }

// 9) 反编译产物 → 开发模板（顺带按映射表改名）
{ "mode": "cleanup", "sourceDir": "decompiled/example", "mappingsSource": "srg", "mcVersion": "1.20.1" }

// 10) 跨库查 "ItemStack"
{ "mode": "search", "sourceDir": "decompiled", "root": "D:/repo/mymod", "query": "ItemStack" }

// 11) 写代码时先过一遍高危写法
{ "mode": "guard", "root": "D:/repo/mymod", "writeRules": true }
```

### 13.3 与既有工具的关系

- **逆向 → 联动**：`decompile` 产出的源码树直接喂给 `cleanup`（清残留、按映射改名），`search` 用 `sourceDir` 指向同一个库。
- **审计 → 联动**：`audit mode="rules" exportRules=true` 导出的规则 JSON 就是 `guard` 的 `rulesPath`，同一条规则先验成品、再约束新代码。
- **正向 → 维护**：`release-check` 内部调用 `mc_mod_toolkit` 的 `precheckPack`，所以打包级问题（重复注册、缺 lang、缺模型）在发布检查里也会出现。
- **互不影响**：三个新开关默认 `true`，任一关掉只少一个工具；`decompile_mc_mod_jar`、`author_mc_mod_code`、`mc_mod_toolkit` 的行为与参数完全没有改动。

### 13.4 版本边界

| 模式 | 版本相关行为 |
| --- | --- |
| `datapack` | 1.21+ 用 `loot_table`/`advancement`/`predicate` 单数目录；1.20.x 用 `loot_tables`/`advancements`/`predicates`；进度 `icon` 在 1.20.5+ 是 `id`，更早是 `item` |
| `jei` | 1.21+ 用 `ResourceLocation.fromNamespaceAndPath`；EMI 在 Forge/NeoForge 走 `@EmiEntrypoint`（Fabric 才用 `fabric.mod.json` 的 `emi` entrypoint） |
| `config` | forge → `ForgeConfigSpec`（`net.minecraftforge.common`）；neoforge → `ModConfigSpec`（`net.neoforged.neoforge.common`） |
| `multiloader` | Forge 侧 `net.minecraftforge.gradle [6.0.24,6.2)`，NeoForge 侧 `net.neoforged.moddev`；两者版本号都是占位符 |
| 目标矩阵 | 与撰写模块一致：forge 1.20.1（Java 17）、neoforge 1.20.4（17）、1.20.6（21）、1.21.4（21）、1.21.1（21）、1.21.11（21）、fabric 1.20.1（17）、1.21.1（21）、1.21.4（21）；矩阵外直接 `E_TARGET_UNSUPPORTED` |

### 13.5 三个扩展工具的报告结构

`mc_mod_audit` / `mc_mod_forward` / `mc_mod_bridge` 共用 `src/common/module.ts` 的一套结构（与逆向工具的报告字段不同，字段更少、渲染统一）：

| 字段 | 说明 |
| --- | --- |
| `ok` / `mode` | 是否无 error、调用的模式 |
| `copyrightNotice` | 版权声明（渲染时作为引用块附在末尾） |
| `summary` | 一句话结论（如 `3 edit(s) applied, 1 file move(s)`） |
| `root` / `files` | 本次作用的目录；写出/计划写出的文件（`path`、`bytes`、`action` 为 `created`/`updated`/`unchanged`/`skipped`） |
| `findings` | `{file?, line?, severity, code, message, suggestion?}`，按 severity → file:line → code 排序 |
| `errors` / `warnings` / `infos` | findings 的计数（`ok` 即 `errors === 0`） |
| `notes` | 补充说明（占位符提醒、注册片段、后续步骤等） |
| `nextSteps` | 建议的下一步动作 |
| `data` | 模式专属数据：`mermaid`（原样渲染成图）、`tables[{title, headers, rows}]`（渲染成表）、`highlights[{label, detail, severity}]`、`markdownPath`（落盘的 Markdown 报告） |

渲染规则：`### <mode> · ok|issues found` → `Root:` → findings（最多 24 条）→ Files（最多 16 条）→ Details（Mermaid / 表格最多 12 行 / highlights）→ Notes → Next steps → 引用块形式的版权声明。

## 14. 结构分析模式（0.10.0）

8 个模式按「读什么」分进三个已有工具 —— 读字节码的进 `mc_mod_audit`，读工程源码的进 `mc_mod_forward`，读两棵源码树的进 `mc_mod_bridge`。没有新增工具，所以没有新增开关和 system prompt section，order 仍是 115–120。

### 14.1 模式表

| 工具 | 模式 | 必填 | 产出 | 一句话 |
| --- | --- | --- | --- | --- |
| `mc_mod_audit` | `cfg` | `target`、`className`（+ `method`、`maxNodes`） | Mermaid `flowchart` + 基本块表 + 边表 | 方法拆成基本块，标分支 / goto / fall-through / catch 四类边与圈复杂度 |
| | `locate` | `target`、`sample` 或 `samplePath` | 候选类排行 + 命中原因 | 读崩溃报告，按栈帧、类名、`SourceFile` 行号、方法归属给候选类打分 |
| | `constants` | `target`、`value`（+ `exact`） | 命中清单 + 上一层调用者 | 一个字符串或数字字面量出现在哪个类 / 方法 / 偏移，谁调用了它们 |
| | `callchain` | `target`、`fromClass`（+ `toClass`、`depth`） | Mermaid 调用图 + 出界清单 + 路径 | 类级调用图，单列「目标不在本 jar 里」的边 —— 版本升级先断这些 |
| | `mixin-conflict` | `target`（+ `compareJarPath`） | 冲突清单（按目标方法 / 注入点分组） | 同名 mixin 类、@Overwrite 吞钩子、同点双 @Redirect、可取消 @Inject 先后、priority 离群 |
| `mc_mod_forward` | `registry-graph` | `root` | Mermaid 图 + 注册表表 + 环 | 注册项引用关系、静态初始化环、缺模型 / 缺文案 / 孤立项 |
| | `config-drift` | `root`（+ `configPath`、`samplePath`） | 漂移表 + 声明键表 | 代码里的 `define*` 与随包示例 TOML / 文档表格比对：缺键、旧键、默认值、范围、类型 |
| `mc_mod_bridge` | `version-diff` | `sourceDir`（旧树）、`compareTarget`（新树） | 变更清单 + 兼容性判定 | 签名级对比（类 / 方法 / 字段 / 可见性 / static），不做文本 hunk |

### 14.2 示例

```jsonc
// 1) 看 run() 的控制流图与圈复杂度
{ "mode": "cfg", "target": "mods/example.jar", "className": "com.example.demo.DemoMod", "iOwnTheRights": true }

// 2) 只画一个方法，并把块数上限放到 120
{ "mode": "cfg", "target": "mods/example.jar", "className": "DemoMod", "method": "run", "maxNodes": 120, "iOwnTheRights": true }

// 3) 崩溃报告里到底该先看哪个类
{ "mode": "locate", "target": "mods/example.jar", "samplePath": "crash-reports/crash-2026-11-19.txt", "iOwnTheRights": true }

// 4) 追踪一个翻译键或注册 id 的全部使用点
{ "mode": "constants", "target": "mods/example.jar", "value": "minecraft:diamond_sword", "iOwnTheRights": true }

// 5) 子串匹配（默认就是子串；exact: true 才是全等）
{ "mode": "constants", "target": "mods/example.jar", "value": "config", "exact": false, "iOwnTheRights": true }

// 6) 从入口类出发的调用图，找它怎么走到某个目标类
{ "mode": "callchain", "target": "mods/example.jar", "fromClass": "com.example.demo.DemoMod", "toClass": "com.example.demo.DemoMap", "depth": 4, "iOwnTheRights": true }

// 7) 两个 mixin 模组能不能共存
{ "mode": "mixin-conflict", "target": "mods/core-1.4.jar", "compareTarget": "mods/addon-0.9.jar", "iOwnTheRights": true }

// 8) 注册表依赖图（谁会因为删掉 ORE_BLOCK 而崩）
{ "mode": "registry-graph", "root": "D:/repo/mymod" }

// 9) 代码与随包配置是否已经不同步
{ "mode": "config-drift", "root": "D:/repo/mymod", "configPath": "src/main/java/com/example/demo/config/DemoConfig.java", "samplePath": "config/demo-common.toml" }

// 10) 两个版本之间的 API 兼容性
{ "mode": "version-diff", "sourceDir": "decompiled/example-1.1", "compareTarget": "decompiled/example-1.2" }
```

### 14.3 实现选择（为什么这样算）

- **CFG 不猜语义**：leader 集只取四类位置（首指令、分支目标、终结符后继、异常处理入口）；边只从指令注释里的**绝对偏移**（`-> 42`）与 `exceptionTable` 的 `startPc..endPc` 重叠推出；圈复杂度就是 `E − N + 2`。
- **Mermaid 一图多法**：一个 `flowchart` 只能有一个图，所以同类多方法用 `subgraph` 并列。边的画法：`-->` fall-through、`==>` goto、`-->|true|` 分支、`-.->|catch|` 异常处理。
- **常量只认真实 push**：字符串认 `ldc` 的 `String "…"`，数字认 `const_*` / `bipush` / `sipush`。算出来的值不在覆盖内 —— javac 把 `"many:"+x` 编成 `makeConcatWithConstants` 的配方串，单独 `ldc` 不到，`CONSTANT_NOT_FOUND` 的 suggestion 会直说。
- **locate 的分数只用来排序**：帧命中 50、simple name 命中 35、声明了帧里的方法 8、共享字面量每次 2（上限 3 次）。它回答「先看哪个类」，不回答「为什么崩」。
- **mixin-conflict 分两段分组**：先按「目标类#目标方法」判 @Overwrite（它无视 @At 杀掉整方法），再按「目标方法 + @At + ordinal」判 @Redirect / @Inject 先后。**同 jar 内降级为 warning**（作者自己安排的顺序可能是有意的），跨 jar 才 error。
- **registry-graph 的引用边来自声明体**：正则先吃掉修饰符与泛型类型，再抓 `[A-Z][A-Z0-9_]+` 与其初始化表达式，然后在同文件的注册项字段名里找引用，因此 `Registration<Item> ORE_ITEM = ITEMS.register("ore_item", () -> new BlockItem(ORE_BLOCK.get()))` 能连出 `ore_item → ore_block`。环用迭代 Tarjan。
- **config-drift 的路径靠 push/pop 栈**：`builder.push("general")` 与 `pop()` 之间的 `defineInRange("maxItems", …)` 得到 `general.maxItems`；`.comment(…)` 挂到下一个键，与示例 TOML 的 `# Range:` 对齐。
- **version-diff 按签名配对**：成员归一成 `method:name:signature` 这类键再比。方法体全改但签名不变时**不报** —— 那属于行为变化，交给 `bytecode-diff`。

### 14.4 版本边界

- `cfg` / `callchain` 只读字节码：`invokedynamic` 的 lambda 目标、反射调用、接口动态分派都不在图上。
- `locate` 是符号匹配，不是运行时状态；栈帧里若是混淆名，只能靠 simple name 与字面量凑。
- `mixin-conflict` 比的是**声明期**钩子：运行期拼出来的目标、refmap 重映射后的真实目标都不追。
- `registry-graph` / `config-drift` 是源码正则 + 栈，不是 Java 解析器：跨文件传递的 `DeferredRegister`、循环里批量 `register`、Kotlin 源码都不覆盖。
- `version-diff` 是签名级：同签名的行为变化、注解变化、包私有类内部重排都看不到。

## 15. 深挖模式与工作区（0.11.0）

0.11.0 把三个扩展工具各加厚一层，并新增第 7 个工具处理「跨会话的项目记忆与失败归因」——这些都不需要新的外部依赖，仍然零运行时依赖。

### 15.1 新增模式总表

| 工具 | 模式 | 输入 | 输出要点 |
| --- | --- | --- | --- |
| `mc_mod_audit` | `dataflow` | `target` + `value`（种子常量） | 常量跨方法/类传递的 Mermaid 链路 + `DATAFLOW_GAPS` |
| `mc_mod_audit` | `obfuscation-pipeline` | `target` | 逐层拆解的混淆栈、0–100 加固评分、band、水印 |
| `mc_mod_audit` | `mixin-trace` | `target`（+`depth` / `compareJarPath`） | 原版目标 → 注入点 → mod 逻辑 → 出 jar 调用的四泳道图；给 `compareJarPath` 时合作模组的类、refmap 与它自己的钩子一并合入 |
| `mc_mod_audit` | `interpret` | `target` | 静态模拟简单解密器；恢复的字符串；强保护只标记 |
| `mc_mod_audit` | `arch-map` | `target` | 多层级包/类架构图、入口点、孤立包 |
| `mc_mod_audit` | `semantic-rules` | `target`（+`rulesPath`/`exportRules`） | 语义级命中（污点来源、调用序列、分支数）；可导出规则 |
| `mc_mod_forward` | `platform-wrapper` | `root` + `loaders` | `IPlatform` seam + 每 loader 实现 + `META-INF/services` + 文档 |
| `mc_mod_forward` | `semantic-migrate` | `root` + `target`/`loader` | 10 条语义变更的命中、before→after、工作量排序、计划导出 |
| `mc_mod_forward` | `branch-tests` | `root`（+`className`） | JUnit5 `@ParameterizedTest` 边界用例 |
| `mc_mod_forward` | `perf-scan` | `root` | 主线程 IO / 冗余 tick / 循环内查询等 8 条风险 + 评分等级 |
| `mc_mod_forward` | `pack-optimize` | `root`（+`apply`/`exportPath`） | PNG 无损重压缩、重复资源、缺失/孤立模型、体积计划 |
| `mc_mod_forward` | `recipe-audit` | `root` + `target`（+可选 `vanillaIdsPath`） | 1.20.5 配方字段迁移、未知 tag/id（含原版快照核对：配方、标签条目、药水效果 id；快照带物品/方块/标签/配方类型/实体/附魔/药水效果七类）、1.21 目录单复数、合成链图 |
| `mc_mod_bridge` | `extract-logic` | `sourceDir` + `iOwnTheRights` | 平台无关类复制成抽象模板（带强版权头）+ `TEMPLATE.md` |
| `mc_mod_bridge` | `semantic-diff` | `sourceDir`（旧）+ `compareTarget`（新） | identical / rewrite / modified / logic-changed 分档 |
| `mc_mod_workspace` | `workspace` | `action` + `name`/`path` | 命名工作区：建/切/看/删、挂报告与草稿、记事实 |
| `mc_mod_workspace` | `context` | 无（或 `name`） | 该项目的 loader / MC 版本 / 目标 + 可直接复用的 `arguments` 与 `readyCalls` |
| `mc_mod_workspace` | `explain` | `error` 或 `path` | 14 条知识库匹配出的分步推理链 + 符号在工程里的位置 |

### 15.2 示例

```jsonc
// 常量从哪来、到哪去
{ "mode": "dataflow", "target": "mods/foo.jar", "value": "net.example.api", "iOwnTheRights": true }

// 这个 jar 到底套了几层壳
{ "mode": "obfuscation-pipeline", "target": "mods/foo.jar", "iOwnTheRights": true }

// 我的 mixin 注入之后调到了哪里（深度 3）
{ "mode": "mixin-trace", "target": "mods/addon-0.9.jar", "compareTarget": "mods/core-1.4.jar", "depth": 3, "iOwnTheRights": true }

// 试着读出一个简单解密器（强保护会直接说不支持）
{ "mode": "interpret", "target": "mods/foo.jar", "iOwnTheRights": true }

// 整套包类结构图
{ "mode": "arch-map", "target": "mods/foo.jar", "iOwnTheRights": true }

// 语义规则：内置 10 条 + 自定义
{ "mode": "semantic-rules", "target": "mods/foo.jar", "exportRules": true, "iOwnTheRights": true }

// 一套业务代码适配三个加载器
{ "mode": "platform-wrapper", "root": "D:/mods/my-mod", "loaders": ["forge", "neoforge", "fabric"] }

// 迁移时哪些改动是「包名换了但语义也变了」
{ "mode": "semantic-migrate", "root": "D:/mods/my-mod", "target": "neoforge 1.21.1", "exportPath": "docs/migration-plan.md" }

// 给带分支的方法造边界用例
{ "mode": "branch-tests", "root": "D:/mods/my-mod", "className": "BucketLogic" }

// 开发期性能体检
{ "mode": "perf-scan", "root": "D:/mods/my-mod" }

// 资源瘦身（先看计划，再 apply）
{ "mode": "pack-optimize", "root": "D:/mods/my-mod", "exportPath": "docs/jar-size-plan.md" }
{ "mode": "pack-optimize", "root": "D:/mods/my-mod", "apply": true }

// 从授权源码里提炼能搬走的那部分
{ "mode": "extract-logic", "sourceDir": "D:/decompiled/foo", "iOwnTheRights": true }

// 两次改写到底哪个动了逻辑
{ "mode": "semantic-diff", "sourceDir": "D:/trees/v1", "compareTarget": "D:/trees/v2" }
```

工作区（第 7 个工具）：

```jsonc
{ "mode": "workspace", "action": "create", "name": "my-mod", "root": "D:/mods/my-mod" }
{ "mode": "workspace", "action": "remember", "label": "target", "note": "neoforge 1.21.1" }
{ "mode": "context" }                     // → arguments.forward / audit / toolkit / bridge + readyCalls
{ "mode": "explain", "error": "java.lang.NoSuchMethodError: net.minecraft.world.item.ItemStack.getOrCreateTag()" }
{ "mode": "explain", "path": "run/logs/latest.log" }
```

### 15.3 实现选择（为什么这样算）

- **一个迷你解释器服务两个模式**：`src/core/bytecode-sim.ts` 是共享层，`interpret` 用它跑候选解密器，`dataflow` 用它判断「这个参数是不是字面量」。遇到建模不了的东西就 `unsupported`，而不是猜一个值——强保护因此总能得到明确的「不支持」。
- **`StringBuilder` 必须原地改写**：真实字节码是 `aload_1; invokevirtual append; pop`，返回新对象的写法会让每次 `append` 都丢失（本项目实测踩过，见 `docs/maintenance/2026-11-20-v0110.md`）。
- **加固评分是加权和，不是破解成本**：`rename 12 / metadata-strip 6 / string-encryption 22–26 / control-flow 24 / synthetic-noise 8 / class-encryption 18 / native-payload 12 / watermark 6`，截到 100 后分 `light / moderate / heavy / hardened` 四档，用来横向比较。
- **迁移命中不把报告打成 `ok: false`**：那是「待办清单」而不是产物缺陷，所以最高只到 warning，真实严重度留在「Changes by rule」表里。
- **`platform-wrapper` 用 `ServiceLoader`**：seam 定义在 `common/`，各 loader 提供实现与 `META-INF/services` 文件；这样业务代码只依赖 `IPlatform`，不需要 `DistExecutor` 之类的加载器专用胶水。
- **工作区只存路径与笔记**：索引是 `index.json`，报告/草稿按 slug 分目录；`MC_WORKSPACE_HOME` 可以把整个仓库指到别处（测试就是这么隔离的）。

### 15.4 版本边界

- 目标矩阵从 v0.10.0 的五项扩到 v2.0.0 的九项：forge 1.20.1、neoforge 1.20.4 / 1.20.6 / 1.21.4 / 1.21.1 / 1.21.11、fabric 1.20.1 / 1.21.1 / 1.21.4（Java 21 的项用 21 toolchain；NeoForge 1.21.1 起改用 ModDevGradle）。
- `platform-wrapper` 额外支持 `fabric` 作为第三个 loader（`FabricLoader` + `EnvType`）；`forge` / `neoforge` 的实现按各自官方 API 生成，**插件版本号是占位符**。
- `semantic-migrate` 的知识库止于 1.21.1；再新的版本会「没有已知变更」而不是瞎猜。
- `pack-optimize`、`branch-tests`、`perf-scan` 都是纯文本/字节级分析，不依赖 JDK。

## 16. 深度静态分析与大型工程化（0.12.0）

16 项需求按「输入是什么」拆到三个已有工具：**jar 输入 → `mc_mod_audit`**（深度静态分析 6 项）、**工程目录输入 → `mc_mod_forward`**（大型工程化 6 项 + A/B 联动 2 项）、**分析状态输入 → `mc_mod_workspace`**（断点续跑 + 三层导出 2 项）。新增两个开关 `enableDeepAnalysis`（管 audit 的 6 个新模式）与 `enableEngineering`（管 forward 的 8 个新模式）；workspace 的两个新模式复用 `enableWorkspace`。order 115–121 不变。

### 16.1 新增模式总表

| # | 需求 | 工具 · 模式 | 输入 | 产出 |
| --- | --- | --- | --- | --- |
| 1 | 污点传播分析 | `mc_mod_audit` · `taint-flow` | jar（+ `checkpoint`/`resume`） | 污点 Mermaid 链路图 + 泄点表 + `TAINT_GAPS` / `validated` 计数 |
| 2 | 控制流平坦化静态还原 | `audit` · `flatten-recover` | jar（+ `className` 过滤） | dispatcher 状态表、还原出的 case 顺序、`FLATTEN_UNSUPPORTED`（VM/非 local dispatch） |
| 3 | 分支可达性 & 死代码 | `audit` · `reachability` | jar | 不可达指令块、opaque predicate、无出口循环、未引用 private 方法 + 最差方法的 CFG 图 |
| 4 | 跨库实现关系全图谱 | `audit` · `impl-graph` | jar | jar/外部两段 `subgraph` 的实现图、缺实现（`IMPL_MISSING_METHOD`）、孤儿接口 |
| 5 | 字节码序列 DSL 规则引擎 | `audit` · `bytecode-rules` | jar（+ `rulesPath` / `exportRules`） | 多步调用序列命中（行号 + 上下文）、可导出的规则模板 |
| 6 | 统一加密常量识别 | `audit` · `encrypted-constants` | jar | 数组拆分/异或/Base64 字面量与分段拼接的**已还原字符串**，运行时键 → `ENC_UNRESOLVED` |
| 7 | 多版本多加载器构建矩阵 | `mc_mod_forward` · `build-matrix` | 工程根 + `targets` | `settings.gradle.kts`、根/common/每平台 `build.gradle.kts`、平台依赖图 |
| 8 | CI 流水线生成 | `forward` · `ci-pipeline` | 工程根 + `ci` / `targets` | `.github/workflows/build.yml` 或 `.gitlab-ci.yml`（矩阵 + 缓存 + 单测 + 产物上传） |
| 9 | SemVer 辅助 | `forward` · `semver` | 工程根（+ `compareTarget`） | 声明版本 vs 基线、改动足迹、推荐 bump 与原因、版本冲突告警 |
| 10 | 单体拆子模块 | `forward` · `split-modules` | 工程根 | 按包的分组表、`settings.gradle.kts` + `modules/<name>/build.gradle.kts`、依赖图与搬迁顺序 |
| 11 | 对外 API 兼容检查 | `forward` · `api-compat` | 工程根 + `compareTarget` | 破坏清单（类型/成员/返回类型/抽象方法/可见性）+ `build/reports/api-compat.md` |
| 12 | Javadoc → MkDocs 站点 | `forward` · `mkdocs` | 工程根 | `mkdocs.yml`（Material）+ 每公开类型一页 + 按包分组的 nav + 缺 Javadoc 清单 |
| 13 | 审计发现 → 重构补丁 | `forward` · `refactor-patch` | 工程根 + `reportPath`（v0.12 审计 JSON） | `docs/refactor-plan.md` + 只插注释的 `patches/refactor-suggestions.patch` |
| 14 | 多版本跨平台静态预检 | `forward` · `cross-platform-precheck` | 工程根 + `targets` | 逐 target 的风险矩阵（10 条规则：loader 泄漏、API 消失、版本硬编码…） |
| 15 | 长任务断点续跑 | `mc_mod_workspace` · `checkpoint` | 工作区存储 | `list` / `show`（含 resume 提示）/ `clear`；底层 `src/core/checkpoint.ts` |
| 16 | 报告三层导出 | `mc_mod_workspace` · `reports`（+ 所有扩展工具的 `reportTier`） | 报告 JSON / `outputDir` | `summary` / `detailed` / `raw` 三档，`export` 落盘 `.summary.md` / `.detailed.md` / `.raw.json` |

### 16.2 示例

深度静态分析（六项都在 `mc_mod_audit`，都需要版权确认）：

```jsonc
{ "mode": "taint-flow", "target": "mods/mymod.jar", "iOwnTheRights": true,
  "checkpoint": "mymod-taint", "resume": true }

{ "mode": "flatten-recover", "target": "mods/mymod.jar", "iOwnTheRights": true,
  "className": "com.example.mymod.Core" }

{ "mode": "reachability",  "target": "mods/mymod.jar", "iOwnTheRights": true }
{ "mode": "impl-graph",    "target": "mods/mymod.jar", "iOwnTheRights": true }

{ "mode": "bytecode-rules", "target": "mods/mymod.jar", "iOwnTheRights": true,
  "rulesPath": "audit-rules.json", "exportRules": true }

{ "mode": "encrypted-constants", "target": "mods/mymod.jar", "iOwnTheRights": true }
```

工程化（`mc_mod_forward`，`write` 默认 `false`，要写盘需显式 `write: true`）：

```jsonc
{ "mode": "build-matrix", "root": "D:/works/mymod",
  "targets": ["neoforge 1.21.1", "forge 1.20.1"], "write": true }

{ "mode": "ci-pipeline", "root": "D:/works/mymod", "ci": "github",
  "targets": ["neoforge 1.21.1"], "write": true }

{ "mode": "semver", "root": "D:/works/mymod", "compareTarget": "D:/works/mymod-v1.2.0" }
{ "mode": "split-modules", "root": "D:/works/mymod", "write": true }
{ "mode": "api-compat", "root": "D:/works/mymod", "compareTarget": "D:/works/mymod-v1.2.0" }
{ "mode": "mkdocs", "root": "D:/works/mymod", "write": true }
{ "mode": "refactor-patch", "root": "D:/works/mymod", "reportPath": "out/taint.raw.json" }
{ "mode": "cross-platform-precheck", "root": "D:/works/mymod",
  "targets": ["forge 1.20.1", "neoforge 1.21.11"] }
```

断点续跑与三层导出（`mc_mod_workspace`）：

```jsonc
{ "mode": "checkpoint", "action": "list" }
{ "mode": "checkpoint", "action": "show", "key": "mymod-taint" }
{ "mode": "checkpoint", "action": "clear", "key": "mymod-taint" }

{ "mode": "reports", "action": "list" }
{ "mode": "reports", "action": "export", "path": "out/taint.raw.json",
  "outputDir": "out/taint-report" }
```

任何扩展工具都可以直接用 `reportTier` 选档：`{"mode":"taint-flow","reportTier":"summary", …}` 只回摘要与全量计数；`raw` 且给了 `outputDir` 时另写三份文件。

### 16.3 实现选择（为什么这样算）

- **深度六项共用 `src/audit/deep/ir.ts` 这一层指令视图**：`opsOf` 把 `disassemble` 的字符串注释（`-> 42`、`key: 42`）解析成结构化后继与栈效果；未建模的 opcode 一律 `undefined`，调用方清栈并计 gap。**宁可忘记，也不留错来源**——这是 v0.11 `dataflow` 的教训，六项统一沿用。
- **污点是两遍扫描**：第一遍只建「哪些方法会把污点返回出去」的摘要（`owner#name+desc → labels`），第二遍才在调用点用摘要传播。一遍扫描会让「helper 返回外部输入」这类链路整段丢失。
- **可达性用反图判出口**：从 return / athrow 反向 BFS 求出「能正常结束」的集合，再从入口正向 BFS；两者之差的指令块就是死代码。异常处理器边只在受保护区可达时加入，否则 try 块里的 handler 会被误判可达。
- **平坦化只认 local dispatcher**：`switch` 前的 state 必须来自局部变量装载；状态转移靠 case 内的 `const → istore <同一个槽>`。state 来自方法调用/算术就是 VM 解释器——直接 `FLATTEN_UNSUPPORTED`，不猜。
- **DSL 的匹配模型是「顺序 + 间隙」**：普通步骤允许中间夹任意指令（隐式 gap），末尾步骤必须相邻，`any` 步骤按 `minGap..maxGap` 显式跳。这样一条规则能同时命中「`getenv` 之后隔着几行算 `Runtime.exec`」，又不会在文件里任意位置瞎配。
- **加密常量只做「看得见就能算」的**：数组填充按 index/value 常量对重放，异或键取 `ixor` 前的字面量，Base64 分段按 `StringBuilder.append` / `invokedynamic concat` 链收集后拼接再解码；解出来要求可打印率 ≥0.9 才报，避免把二进制垃圾当「解密成功」。
- **`api-compat` / `semver` / `mkdocs` 共用 `apisurface.ts`**：一个按行 + 花括号深度的轻量解析器，只取顶层类型与单行成员签名。三处需求都要「公开面」，与其各写一个不如共用一个，**并把它的解析边界写进限制**（§10）。
- **`semver` 的推荐是有证据的**：`compareSurfaces` 先算 removed/reshaped/added，再 `removed+reshaped>0 → major`、`added>0 → minor`、否则 `patch`，并把证据放进 findings（`SEMVER_MAJOR_EVIDENCE`），不是拍一个数字。
- **`refactor-patch` 只插注释**：审计 finding 只带类名 + 字节码偏移，没有你的源码行号；硬改逻辑会产出错误补丁，所以只生成可 `git apply` 的 `// TODO(refactor): …` 注释，把「改什么」写清楚，改不改由人决定。
- **`build-matrix` 与 `split-modules` 都写 `settings.gradle.kts`**：两者是同一份文件的两种视图（平台矩阵 vs 子模块），生成时保留注释说明「另一侧要合并进来」，避免互相覆盖后不知情。
- **断点续跑按 `mode + target` 判可复用**：换了 jar 或换了参数就新建，绝不复用半截状态；每 20 条 `mark` 落盘一次，成本远低于重跑整包。
- **三层导出只裁剪不重算**：`applyReportTier` 在同一份 `ModuleReport` 上截断数组并把**全量计数**写回 summary，所以摘要里看到的 `3 error(s)` 仍是整包的数，不会因为只显示 10 条而变小。

### 16.4 版本边界

- 深度六项全部是**静态**分析：不脱壳、不做运行时动态调试、不执行被分析代码；VM/解释器型保护只标记 `FLATTEN_UNSUPPORTED` / `ENC_UNRESOLVED` / `INTERPRET_STRONG_PROTECTION`。
- `taint-flow` 的 source/sink 表按 2026-11 的常见写法整理，原版侧覆盖 `FriendlyByteBuf` 与 `net/minecraft/network/protocol/*` 的读方法；自定义网络层需要你补 `bytecode-rules` 规则。
- 工程化八项的 Gradle / NeoForge / Forge 插件版本是**占位符**（带 `// TODO: pin`）；目标矩阵 v2.0.0 起是九项（forge 1.20.1，neoforge 1.20.4 / 1.20.6 / 1.21.4 / 1.21.1 / 1.21.11，fabric 1.20.1 / 1.21.1 / 1.21.4；Java 21 项用 21 toolchain）。
- `api-compat` 的旧树必须是**源码目录**（不是 jar）；两棵树的包名与类名要能对上，重命名会被当成「删除 + 新增」。
- `refactor-patch` 消费的是本插件 v0.12 之后的审计报告 JSON（顶层有 `findings[]`）；其它工具的其它 JSON 会被拒绝（`REPORT_NOT_A_REPORT`）。
- `ci-pipeline` 只生成 YAML，不建仓库、不配 secrets；GitLab 的 `parallel: matrix` 需要 GitLab 14.10+。

## 17. 许可证

插件代码 MIT（见 [LICENSE](./LICENSE)）。`vendor/vineflower.jar` 为 [Vineflower](https://vineflower.org) 原样分发包，遵循 Apache-2.0。反编译产物不属于本插件，其版权与授权归对应模组作者所有。
