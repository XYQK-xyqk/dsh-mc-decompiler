# v3 → v4 模式收敛对照表（4.0.0-alpha.1 · 第 1 步盘点）

- 日期：2026-12-15 · 基线：v3.0.1 工作树 · 数据源：`src/registry/modes.ts`（本表由 `scripts/gen-mode-convergence.mjs` 生成，改注册表后重跑即可同步）。
- 范围：**本文件只做盘点与归属建议，不改任何工具实现。** 第 2 步的路由中间件与第 3 步的声明式 pipeline 待确认后再实施。
- 校验：`npm run build && node scripts/check-mode-registry.mjs` —— 注册表与 7 个工具 schema 的 `*_MODES` 逐项、逐序对拍。

## 1. 口径

| 字段 | 取值 | 含义 |
| --- | --- | --- |
| `inputKind` | `jar` | 消费编译产物 jar（含其内 class 与元数据/资源） |
| | `workspace` | 消费工程/源码侧目录：Java/Kotlin 源码、反编译后的源码树、配置/资源/日志文件 |
| | `both` | 两种目标都能吃，或一次调用同时需要两侧 |
| `analysisLayer` | `bytecode` | 读取的证据来自编译产物侧（class 文件、jar 内元数据与资源） |
| | `ast-source` | 读取的证据来自工程/源码侧（源码文本与配置/资源/日志） |
| | `hybrid` | 两侧证据都读，或接受任一侧（如 `diff`、`api-compat`） |

`overlaps[].relation`：`duplicate` 同层同问重复 · `subset` 本模式是对方子集 · `superset` 本模式包含对方问题 · `complementary` 同一工作流的不同步骤 · `shared-engine` 共引擎不同输出 · `distinct-layer` 名字/问题相邻但 jar 侧与源码侧不同层。

## 2. 盘点总览

| 工具 | 模式数 | jar | workspace | both | bytecode | ast-source | hybrid |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `decompile_mc_mod_jar` | 24 | 20 | 2 | 2 | 20 | 2 | 2 |
| `author_mc_mod_code` | 4 | 0 | 4 | 0 | 0 | 4 | 0 |
| `mc_mod_toolkit` | 15 | 0 | 15 | 0 | 0 | 15 | 0 |
| `mc_mod_audit` | 26 | 26 | 0 | 0 | 26 | 0 | 0 |
| `mc_mod_forward` | 24 | 0 | 24 | 0 | 0 | 23 | 1 |
| `mc_mod_bridge` | 6 | 0 | 6 | 0 | 0 | 6 | 0 |
| `mc_mod_workspace` | 6 | 0 | 5 | 1 | 1 | 1 | 4 |
| **合计** | **105** | 46 | 56 | 3 | 47 | 51 | 7 |

要点：

- **jar 侧**：`decompile_mc_mod_jar`（24 = 20 jar + 2 workspace（`search`/`preview`）+ 2 both（`diff`/`package`））与 `mc_mod_audit`（26，全部 jar/bytecode）。
- **工程/源码侧**：`author_mc_mod_code`（4）、`mc_mod_toolkit`（15）、`mc_mod_forward`（24 = 23 ast-source + `api-compat` hybrid，旧侧可读 jar）、`mc_mod_bridge`（6）。
- **工作区侧**：`mc_mod_workspace`（6 = 5 workspace + `pipeline` both；按证据：`checkpoint` 读字节码审计断点 → bytecode，`explain` → ast-source，`workspace`/`context`/`reports`/`pipeline` → hybrid）。
- 无目标的模式：`decompile_mc_mod_jar/history`、`batch-status`、`batch-control`；注册表按 jar 家族归类仅为路由分组，第 2 步中间件不应要求它们带目标。

## 3. 全量模式清单（105）

| 工具 | 模式 | inputKind | analysisLayer | 重叠（集群 · 关系 → 对方） | 备注 |
| --- | --- | --- | --- | --- | --- |
| `decompile_mc_mod_jar` | `decompile` | jar | bytecode | — | 检查 jar + 调反编译器写出 .java（目录或 jar）；本表按它读取的证据归 bytecode 层，产物是源码树。 |
| `decompile_mc_mod_jar` | `inspect` | jar | bytecode | `jar-risk` · subset → `decompile_mc_mod_jar/preflight` |  |
| `decompile_mc_mod_jar` | `search` | workspace | ast-source | `source-search` · subset → `mc_mod_bridge/search` | 消费此前 decompile 产出的源码目录（outputDir）；当前实现仍需 jarPath 过闸并做信封。 |
| `decompile_mc_mod_jar` | `structure` | jar | bytecode | `class-inspection` · complementary → `decompile_mc_mod_jar/bytecode`、`mc_mod_audit/cfg` |  |
| `decompile_mc_mod_jar` | `preflight` | jar | bytecode | `jar-risk` · superset → `decompile_mc_mod_jar/inspect`<br>`jar-risk` · complementary → `mc_mod_audit/risk-report`、`decompile_mc_mod_jar/risks`<br>`obfuscation` · complementary → `mc_mod_audit/obfuscation`、`mc_mod_audit/obfuscation-pipeline` |  |
| `decompile_mc_mod_jar` | `resources` | jar | bytecode | — |  |
| `decompile_mc_mod_jar` | `diff` | both | hybrid | `source-diff` · superset → `mc_mod_toolkit/changelog`<br>`source-diff` · distinct-layer → `mc_mod_bridge/version-diff`、`mc_mod_bridge/semantic-diff`<br>`compiled-diff` · distinct-layer → `mc_mod_audit/bytecode-diff` |  |
| `decompile_mc_mod_jar` | `preview` | workspace | ast-source | — | 把反编译源码渲染成自包含高亮 HTML；消费 previewPath/outputDir 指向的源码树。 |
| `decompile_mc_mod_jar` | `batch` | jar | bytecode | — | 多 jar 排队后台跑（jobs 携带队列）。 |
| `decompile_mc_mod_jar` | `batch-status` | jar | bytecode | — | 查询/续跑队列状态；不需要目标 jar 参数。 |
| `decompile_mc_mod_jar` | `batch-control` | jar | bytecode | — | 暂停/恢复/取消/恢复中断的批处理；不需要目标 jar 参数。 |
| `decompile_mc_mod_jar` | `dependencies` | jar | bytecode | `dependency-info` · distinct-layer → `mc_mod_forward/dependency-check` |  |
| `decompile_mc_mod_jar` | `uml` | jar | bytecode | `class-graph` · subset → `decompile_mc_mod_jar/graph` |  |
| `decompile_mc_mod_jar` | `metadata` | jar | bytecode | `license` · complementary → `mc_mod_audit/license-audit` |  |
| `decompile_mc_mod_jar` | `package` | both | hybrid | — | 把源码树（outputDir，可选）+ jar 内资源/元信息打成固定三层 zip。 |
| `decompile_mc_mod_jar` | `history` | jar | bytecode | — | 读工具本地 JSONL 运行日志，不需要任何目标参数；归入 jar 家族仅用于路由分组。 |
| `decompile_mc_mod_jar` | `mixin` | jar | bytecode | `mixin` · complementary → `mc_mod_audit/mixin-conflict`、`mc_mod_audit/mixin-trace` |  |
| `decompile_mc_mod_jar` | `bytecode` | jar | bytecode | `class-inspection` · complementary → `decompile_mc_mod_jar/structure`、`mc_mod_audit/cfg` |  |
| `decompile_mc_mod_jar` | `strings` | jar | bytecode | `strings` · subset → `mc_mod_audit/strings`<br>`strings` · complementary → `mc_mod_audit/encrypted-constants`、`mc_mod_audit/interpret` |  |
| `decompile_mc_mod_jar` | `risks` | jar | bytecode | `jar-risk` · subset → `mc_mod_audit/risk-report`<br>`reflection-scan` · subset → `mc_mod_audit/reflection`<br>`classloader-scan` · subset → `mc_mod_audit/classloader`<br>`native-scan` · subset → `mc_mod_audit/native` |  |
| `decompile_mc_mod_jar` | `signature` | jar | bytecode | — |  |
| `decompile_mc_mod_jar` | `graph` | jar | bytecode | `class-graph` · superset → `decompile_mc_mod_jar/uml`<br>`class-graph` · complementary → `mc_mod_audit/callchain`、`mc_mod_audit/impl-graph`<br>`class-graph` · complementary → `mc_mod_audit/arch-map` |  |
| `decompile_mc_mod_jar` | `changelog` | jar | bytecode | `compiled-diff` · complementary → `mc_mod_audit/bytecode-diff` | compareWith 是一个更旧的 jar（不是源码树）。 |
| `decompile_mc_mod_jar` | `gradle` | jar | bytecode | `gradle-scaffold` · complementary → `mc_mod_forward/build-matrix`、`mc_mod_forward/multiloader` |  |
| `author_mc_mod_code` | `scaffold` | workspace | ast-source | `multiloader` · complementary → `mc_mod_forward/multiloader` |  |
| `author_mc_mod_code` | `snippet` | workspace | ast-source | — |  |
| `author_mc_mod_code` | `check` | workspace | ast-source | `author-check` · complementary → `mc_mod_forward/cross-platform-precheck` |  |
| `author_mc_mod_code` | `docs` | workspace | ast-source | `project-docs` · complementary → `mc_mod_forward/mkdocs` |  |
| `mc_mod_toolkit` | `migrate` | workspace | ast-source | `migration` · complementary → `mc_mod_forward/semantic-migrate`、`mc_mod_forward/cross-platform-precheck` |  |
| `mc_mod_toolkit` | `splitmerge` | workspace | ast-source | `module-split` · complementary → `mc_mod_forward/split-modules` |  |
| `mc_mod_toolkit` | `junittest` | workspace | ast-source | `test-generation` · duplicate → `mc_mod_forward/branch-tests` |  |
| `mc_mod_toolkit` | `logs` | workspace | ast-source | `crash-triage` · complementary → `mc_mod_workspace/explain`、`mc_mod_audit/locate` |  |
| `mc_mod_toolkit` | `assets` | workspace | ast-source | `registry-integrity` · complementary → `mc_mod_forward/registry-graph` |  |
| `mc_mod_toolkit` | `textures` | workspace | ast-source | `assets` · complementary → `mc_mod_forward/pack-optimize` |  |
| `mc_mod_toolkit` | `api` | workspace | ast-source | `api-surface` · duplicate → `mc_mod_forward/api-compat`、`mc_mod_forward/mkdocs` | 需要 iOwnTheRights:true（只用于自有或授权源码）。 |
| `mc_mod_toolkit` | `format` | workspace | ast-source | — |  |
| `mc_mod_toolkit` | `toml` | workspace | ast-source | `release-readiness` · complementary → `mc_mod_toolkit/packcheck`、`mc_mod_forward/release-check` |  |
| `mc_mod_toolkit` | `changelog` | workspace | ast-source | `source-diff` · subset → `decompile_mc_mod_jar/diff` |  |
| `mc_mod_toolkit` | `packcheck` | workspace | ast-source | `release-readiness` · subset → `mc_mod_forward/release-check`<br>`registry-integrity` · complementary → `mc_mod_forward/dependency-check`、`mc_mod_forward/registry-graph`<br>`release-readiness` · complementary → `mc_mod_toolkit/toml` |  |
| `mc_mod_toolkit` | `gradledeps` | workspace | ast-source | — |  |
| `mc_mod_toolkit` | `rename` | workspace | ast-source | `rename` · distinct-layer → `mc_mod_bridge/cleanup` |  |
| `mc_mod_toolkit` | `langcheck` | workspace | ast-source | `locale` · complementary → `mc_mod_forward/translate` |  |
| `mc_mod_toolkit` | `arch` | workspace | ast-source | `architecture` · distinct-layer → `mc_mod_audit/arch-map` |  |
| `mc_mod_audit` | `obfuscation` | jar | bytecode | `obfuscation` · subset → `mc_mod_audit/obfuscation-pipeline`<br>`jar-risk` · complementary → `mc_mod_audit/risk-report`、`decompile_mc_mod_jar/preflight` |  |
| `mc_mod_audit` | `strings` | jar | bytecode | `strings` · superset → `decompile_mc_mod_jar/strings`<br>`strings` · complementary → `mc_mod_audit/encrypted-constants`、`mc_mod_audit/interpret` |  |
| `mc_mod_audit` | `native` | jar | bytecode | `native-scan` · superset → `decompile_mc_mod_jar/risks` |  |
| `mc_mod_audit` | `reflection` | jar | bytecode | `reflection-scan` · superset → `decompile_mc_mod_jar/risks` |  |
| `mc_mod_audit` | `rules` | jar | bytecode | `rules` · subset → `mc_mod_audit/semantic-rules`、`mc_mod_audit/bytecode-rules`、`mc_mod_bridge/guard` |  |
| `mc_mod_audit` | `bytecode-diff` | jar | bytecode | `compiled-diff` · distinct-layer → `decompile_mc_mod_jar/changelog`、`decompile_mc_mod_jar/diff`、`mc_mod_bridge/version-diff` | 需要 compareJarPath（更旧的 jar）。 |
| `mc_mod_audit` | `risk-report` | jar | bytecode | `jar-risk` · superset → `decompile_mc_mod_jar/risks`、`decompile_mc_mod_jar/preflight`、`decompile_mc_mod_jar/inspect` |  |
| `mc_mod_audit` | `classloader` | jar | bytecode | `classloader-scan` · superset → `decompile_mc_mod_jar/risks` |  |
| `mc_mod_audit` | `cfg` | jar | bytecode | `class-inspection` · complementary → `decompile_mc_mod_jar/bytecode`、`decompile_mc_mod_jar/structure` |  |
| `mc_mod_audit` | `locate` | jar | bytecode | `crash-triage` · complementary → `mc_mod_workspace/explain`、`mc_mod_toolkit/logs` |  |
| `mc_mod_audit` | `constants` | jar | bytecode | `dataflow` · subset → `mc_mod_audit/dataflow` |  |
| `mc_mod_audit` | `callchain` | jar | bytecode | `class-graph` · complementary → `decompile_mc_mod_jar/graph`、`mc_mod_audit/mixin-trace` |  |
| `mc_mod_audit` | `mixin-conflict` | jar | bytecode | `mixin` · complementary → `decompile_mc_mod_jar/mixin`、`mc_mod_audit/mixin-trace` | compareJarPath 可选：作为 partner jar 参与跨 jar 同名类冲突检查。 |
| `mc_mod_audit` | `dataflow` | jar | bytecode | `dataflow` · superset → `mc_mod_audit/constants`<br>`dataflow` · complementary → `mc_mod_audit/taint-flow`、`mc_mod_audit/semantic-rules` |  |
| `mc_mod_audit` | `obfuscation-pipeline` | jar | bytecode | `obfuscation` · superset → `mc_mod_audit/obfuscation`、`decompile_mc_mod_jar/preflight`、`mc_mod_audit/flatten-recover` |  |
| `mc_mod_audit` | `mixin-trace` | jar | bytecode | `mixin` · complementary → `decompile_mc_mod_jar/mixin`、`mc_mod_audit/callchain` | compareJarPath 可选：作为 partner mod 一起追踪其 hook。 |
| `mc_mod_audit` | `interpret` | jar | bytecode | `strings` · complementary → `mc_mod_audit/strings`、`mc_mod_audit/encrypted-constants` |  |
| `mc_mod_audit` | `arch-map` | jar | bytecode | `architecture` · distinct-layer → `mc_mod_toolkit/arch`<br>`class-graph` · complementary → `decompile_mc_mod_jar/graph`、`decompile_mc_mod_jar/uml` |  |
| `mc_mod_audit` | `semantic-rules` | jar | bytecode | `rules` · superset → `mc_mod_audit/rules`、`mc_mod_audit/bytecode-rules`、`mc_mod_bridge/guard`<br>`dataflow` · complementary → `mc_mod_audit/taint-flow`、`mc_mod_audit/dataflow` |  |
| `mc_mod_audit` | `taint-flow` | jar | bytecode | `dataflow` · complementary → `mc_mod_audit/dataflow`、`mc_mod_audit/semantic-rules`<br>`workspace-orchestration` · complementary → `mc_mod_workspace/checkpoint` |  |
| `mc_mod_audit` | `flatten-recover` | jar | bytecode | `obfuscation` · complementary → `mc_mod_audit/obfuscation-pipeline` |  |
| `mc_mod_audit` | `reachability` | jar | bytecode | — |  |
| `mc_mod_audit` | `impl-graph` | jar | bytecode | `class-graph` · complementary → `decompile_mc_mod_jar/graph`、`decompile_mc_mod_jar/uml` |  |
| `mc_mod_audit` | `bytecode-rules` | jar | bytecode | `rules` · subset → `mc_mod_audit/rules`、`mc_mod_audit/semantic-rules` |  |
| `mc_mod_audit` | `encrypted-constants` | jar | bytecode | `strings` · complementary → `mc_mod_audit/strings`、`mc_mod_audit/interpret` |  |
| `mc_mod_audit` | `license-audit` | jar | bytecode | `license` · superset → `decompile_mc_mod_jar/metadata` |  |
| `mc_mod_forward` | `translate` | workspace | ast-source | `locale` · complementary → `mc_mod_toolkit/langcheck` |  |
| `mc_mod_forward` | `jei` | workspace | ast-source | — |  |
| `mc_mod_forward` | `datapack` | workspace | ast-source | — |  |
| `mc_mod_forward` | `config` | workspace | ast-source | — |  |
| `mc_mod_forward` | `dependency-check` | workspace | ast-source | `release-readiness` · complementary → `mc_mod_toolkit/packcheck`、`mc_mod_forward/release-check`<br>`registry-integrity` · complementary → `mc_mod_forward/registry-graph`<br>`dependency-info` · distinct-layer → `decompile_mc_mod_jar/dependencies` |  |
| `mc_mod_forward` | `update-check` | workspace | ast-source | — |  |
| `mc_mod_forward` | `multiloader` | workspace | ast-source | `multiloader` · complementary → `mc_mod_forward/build-matrix`、`mc_mod_forward/platform-wrapper`、`author_mc_mod_code/scaffold`<br>`gradle-scaffold` · complementary → `decompile_mc_mod_jar/gradle` |  |
| `mc_mod_forward` | `release-check` | workspace | ast-source | `release-readiness` · superset → `mc_mod_toolkit/packcheck`、`mc_mod_toolkit/toml`、`mc_mod_forward/dependency-check`、`mc_mod_forward/recipe-audit`、`mc_mod_forward/cross-platform-precheck` |  |
| `mc_mod_forward` | `registry-graph` | workspace | ast-source | `registry-integrity` · superset → `mc_mod_toolkit/packcheck`、`mc_mod_toolkit/assets`、`mc_mod_forward/dependency-check` |  |
| `mc_mod_forward` | `config-drift` | workspace | ast-source | — |  |
| `mc_mod_forward` | `platform-wrapper` | workspace | ast-source | `multiloader` · complementary → `mc_mod_forward/multiloader` |  |
| `mc_mod_forward` | `semantic-migrate` | workspace | ast-source | `migration` · complementary → `mc_mod_toolkit/migrate`、`mc_mod_forward/cross-platform-precheck` |  |
| `mc_mod_forward` | `branch-tests` | workspace | ast-source | `test-generation` · superset → `mc_mod_toolkit/junittest` |  |
| `mc_mod_forward` | `perf-scan` | workspace | ast-source | — |  |
| `mc_mod_forward` | `pack-optimize` | workspace | ast-source | `assets` · complementary → `mc_mod_toolkit/textures` |  |
| `mc_mod_forward` | `build-matrix` | workspace | ast-source | `multiloader` · complementary → `mc_mod_forward/multiloader`、`mc_mod_forward/platform-wrapper`<br>`gradle-scaffold` · complementary → `decompile_mc_mod_jar/gradle` |  |
| `mc_mod_forward` | `ci-pipeline` | workspace | ast-source | — |  |
| `mc_mod_forward` | `semver` | workspace | ast-source | `api-surface` · complementary → `mc_mod_forward/api-compat` |  |
| `mc_mod_forward` | `split-modules` | workspace | ast-source | `module-split` · complementary → `mc_mod_toolkit/splitmerge` |  |
| `mc_mod_forward` | `api-compat` | workspace | hybrid | `api-surface` · superset → `mc_mod_forward/mkdocs`、`mc_mod_toolkit/api`、`mc_mod_forward/semver`、`mc_mod_bridge/version-diff` | compareWith 旧侧可以是源码树或编译好的 jar（extractJarSurface），故归 hybrid。 |
| `mc_mod_forward` | `mkdocs` | workspace | ast-source | `api-surface` · superset → `mc_mod_toolkit/api`<br>`project-docs` · complementary → `author_mc_mod_code/docs` |  |
| `mc_mod_forward` | `refactor-patch` | workspace | ast-source | — | 消费审计 findings 报告 JSON，产出可审阅补丁建议；不重复任何审计模式，只决定改哪几行。 |
| `mc_mod_forward` | `cross-platform-precheck` | workspace | ast-source | `author-check` · complementary → `author_mc_mod_code/check`<br>`migration` · complementary → `mc_mod_toolkit/migrate`、`mc_mod_forward/semantic-migrate`<br>`release-readiness` · complementary → `mc_mod_forward/release-check` |  |
| `mc_mod_forward` | `recipe-audit` | workspace | ast-source | `release-readiness` · complementary → `mc_mod_forward/release-check` |  |
| `mc_mod_bridge` | `cleanup` | workspace | ast-source | `rename` · distinct-layer → `mc_mod_toolkit/rename` |  |
| `mc_mod_bridge` | `search` | workspace | ast-source | `source-search` · superset → `decompile_mc_mod_jar/search` |  |
| `mc_mod_bridge` | `guard` | workspace | ast-source | `rules` · complementary → `mc_mod_audit/semantic-rules`、`mc_mod_audit/rules`、`mc_mod_audit/bytecode-rules` |  |
| `mc_mod_bridge` | `version-diff` | workspace | ast-source | `api-surface` · duplicate → `mc_mod_forward/api-compat`<br>`source-diff` · distinct-layer → `decompile_mc_mod_jar/diff` |  |
| `mc_mod_bridge` | `extract-logic` | workspace | ast-source | — | 从授权源码里挑出只依赖 JDK 的类复制成模板（强版权头 + TEMPLATE.md），需要 iOwnTheRights。 |
| `mc_mod_bridge` | `semantic-diff` | workspace | ast-source | `source-diff` · complementary → `decompile_mc_mod_jar/diff` |  |
| `mc_mod_workspace` | `workspace` | workspace | hybrid | — | 工作区是 project 或 library 两类，既可能指向工程也可能指向 jar 目录 → hybrid。 |
| `mc_mod_workspace` | `context` | workspace | hybrid | — | 回读工作区记住的 root/loader/mcVersion/modId/facts，目标可以是工程或 jar 库 → hybrid。 |
| `mc_mod_workspace` | `explain` | workspace | ast-source | `crash-triage` · superset → `mc_mod_toolkit/logs`、`mc_mod_audit/locate` |  |
| `mc_mod_workspace` | `checkpoint` | workspace | bytecode | `workspace-orchestration` · complementary → `mc_mod_audit/taint-flow` |  |
| `mc_mod_workspace` | `reports` | workspace | hybrid | `workspace-orchestration` · shared-engine → `mc_mod_audit/risk-report` |  |
| `mc_mod_workspace` | `pipeline` | both | hybrid | `workspace-orchestration` · complementary → `mc_mod_audit/obfuscation-pipeline`、`mc_mod_audit/risk-report`、`mc_mod_audit/license-audit`、`mc_mod_forward/dependency-check`、`mc_mod_forward/recipe-audit`、`mc_mod_forward/cross-platform-precheck`、`mc_mod_forward/release-check`、`mc_mod_forward/refactor-patch` | audit-full 目标为 jarPath；release-full / fix-loop 目标为工程 root → both。 |

## 4. v3 → v4 功能重叠与唯一权威归属（32 个集群）

| # | 集群 | 共享问题 | 建议唯一权威 | 收敛动作（非保留项） |
| ---: | --- | --- | --- | --- |
| 1 | `jar-risk` | 这个 jar 风险多大，值不值得反编译 | `mc_mod_audit/risk-report` | `mc_mod_audit/risk-report`（权威归属）；`decompile_mc_mod_jar/risks`（重定向） |
| 2 | `obfuscation` | 混淆/加固到了什么程度、由哪些层组成 | `mc_mod_audit/obfuscation-pipeline` | `mc_mod_audit/obfuscation-pipeline`（权威归属）；`mc_mod_audit/obfuscation`（收窄） |
| 3 | `native-scan` | 哪些代码触达 native / JNI | `mc_mod_audit/native` | `mc_mod_audit/native`（权威归属）；`decompile_mc_mod_jar/risks`（收窄） |
| 4 | `reflection-scan` | 哪些代码使用反射 / 动态成员访问 | `mc_mod_audit/reflection` | `mc_mod_audit/reflection`（权威归属）；`decompile_mc_mod_jar/risks`（收窄） |
| 5 | `classloader-scan` | 哪些代码自定义类加载 / 动态注入 | `mc_mod_audit/classloader` | `mc_mod_audit/classloader`（权威归属）；`decompile_mc_mod_jar/risks`（收窄） |
| 6 | `strings` | jar 里有哪些字符串、哪些被隐藏了 | `mc_mod_audit/strings` | `mc_mod_audit/strings`（权威归属）；`decompile_mc_mod_jar/strings`（重定向） |
| 7 | `mixin` | Mixin 注入了什么、是否冲突、链路怎么走 | `decompile_mc_mod_jar/mixin` | `decompile_mc_mod_jar/mixin`（权威归属） |
| 8 | `class-graph` | 类之间是什么关系（继承/实现/调用/契约） | `decompile_mc_mod_jar/graph` | `decompile_mc_mod_jar/graph`（权威归属）；`decompile_mc_mod_jar/uml`（吸收合并） |
| 9 | `class-inspection` | 只读查看一个类/方法的结构与字节码 | 不合并（按层/按阶段分工） | 按层/按阶段分工，各自保留 |
| 10 | `architecture` | 包/模块级架构图（按层） | 不合并（按层/按阶段分工） | 按层/按阶段分工，各自保留 |
| 11 | `api-surface` | 公共 API 表面是什么、跨版本是否破坏调用方、如何出文档 | `mc_mod_forward/api-compat` | `mc_mod_forward/api-compat`（权威归属）；`mc_mod_bridge/version-diff`（重定向）；`mc_mod_toolkit/api`（收窄） |
| 12 | `source-diff` | 两棵源码树改了什么（文本/形状） | `decompile_mc_mod_jar/diff` | `decompile_mc_mod_jar/diff`（权威归属）；`mc_mod_toolkit/changelog`（别名/输出视图） |
| 13 | `compiled-diff` | 两个编译产物/版本之间变了什么 | `mc_mod_audit/bytecode-diff` | `mc_mod_audit/bytecode-diff`（权威归属） |
| 14 | `rules` | 用 JSON 规则描述“什么是问题代码”并执行 | `mc_mod_audit/semantic-rules` | `mc_mod_audit/semantic-rules`（权威归属）；`mc_mod_audit/rules`（收窄）；`mc_mod_audit/bytecode-rules`（收窄） |
| 15 | `dataflow` | 一个值从种子传播到哪里 / 外部输入是否到危险汇点 | `mc_mod_audit/dataflow` | `mc_mod_audit/dataflow`（权威归属）；`mc_mod_audit/constants`（吸收合并） |
| 16 | `crash-triage` | 从错误样本/日志定位原因 | `mc_mod_workspace/explain` | `mc_mod_workspace/explain`（权威归属） |
| 17 | `release-readiness` | 这个模组现在能不能发版 | `mc_mod_forward/release-check` | `mc_mod_forward/release-check`（权威归属） |
| 18 | `registry-integrity` | 注册项之间的引用与配套资源是否完整 | `mc_mod_forward/registry-graph` | `mc_mod_forward/registry-graph`（权威归属）；`mc_mod_toolkit/packcheck`（收窄） |
| 19 | `locale` | 多语言键是否齐全/一致，如何补全 | `mc_mod_toolkit/langcheck` | `mc_mod_toolkit/langcheck`（权威归属） |
| 20 | `assets` | 贴图/模型资源是否完整、是否该优化体积 | `mc_mod_toolkit/textures` | `mc_mod_toolkit/textures`（权威归属） |
| 21 | `test-generation` | 从现有源码生成 JUnit 测试 | `mc_mod_forward/branch-tests` | `mc_mod_forward/branch-tests`（权威归属）；`mc_mod_toolkit/junittest`（收窄） |
| 22 | `module-split` | 单体模组拆成多模块 | `mc_mod_forward/split-modules` | `mc_mod_forward/split-modules`（权威归属） |
| 23 | `multiloader` | 多 loader / 多版本工程的 Gradle 布局布线 | `mc_mod_forward/build-matrix` | `mc_mod_forward/build-matrix`（权威归属） |
| 24 | `migration` | 升级 loader / MC 版本要改什么 | 不合并（按层/按阶段分工） | 按层/按阶段分工，各自保留 |
| 25 | `author-check` | 源码里有没有目标 API / loader import / Java 级别的坑 | `mc_mod_forward/cross-platform-precheck` | `mc_mod_forward/cross-platform-precheck`（权威归属）；`author_mc_mod_code/check`（收窄） |
| 26 | `source-search` | 在源码树里搜内容 / 两棵树重叠了什么 | `mc_mod_bridge/search` | `mc_mod_bridge/search`（权威归属） |
| 27 | `dependency-info` | 依赖信息（产物声明 vs 工程构建） | 不合并（按层/按阶段分工） | 按层/按阶段分工，各自保留 |
| 28 | `rename` | 批量重命名（工程重构 vs 反编译产物派生） | 不合并（按层/按阶段分工） | 按层/按阶段分工，各自保留 |
| 29 | `project-docs` | 从工程生成文档 | `mc_mod_forward/mkdocs` | `mc_mod_forward/mkdocs`（权威归属） |
| 30 | `license` | 许可证是什么、能否随包分发 | `mc_mod_audit/license-audit` | `mc_mod_audit/license-audit`（权威归属） |
| 31 | `workspace-orchestration` | 工作区侧的编排、报告分档与断点查看 | `mc_mod_workspace/pipeline` | `mc_mod_workspace/pipeline`（权威归属） |
| 32 | `gradle-scaffold` | 反向生成可打开的 Gradle 工程 | 不合并（按层/按阶段分工） | 按层/按阶段分工，各自保留 |

### 逐集群处置明细

#### `jar-risk` — 这个 jar 风险多大，值不值得反编译

**建议唯一权威**：`mc_mod_audit/risk-report`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_audit/risk-report` | 权威归属 | 分级风险结论的唯一权威：scanRisks + 加密 + 混淆评级 → A–F / 0–100 + Markdown 档案。 |
| `decompile_mc_mod_jar/risks` | 重定向 | 未分级的子集，risk-report 已复用同一 scanRisks；v4 重定向到 runAudit(risk-report)。 |
| `decompile_mc_mod_jar/preflight` | 保留 | 保留为反编译前的 go/no-go 闸门（zip/loader/加密拦截），不再承担分级结论。 |
| `decompile_mc_mod_jar/inspect` | 保留 | 保留为轻量身份卡；preflight 返回其全部字段再附加风险。 |
| `mc_mod_audit/obfuscation` | 保留 | 混淆分类作为 risk-report 的输入项保留。 |

#### `obfuscation` — 混淆/加固到了什么程度、由哪些层组成

**建议唯一权威**：`mc_mod_audit/obfuscation-pipeline`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_audit/obfuscation-pipeline` | 权威归属 | 逐层拆解 + 0–100 加固评分 + 难点清单。 |
| `mc_mod_audit/obfuscation` | 收窄 | 保留为快速单值分类/难度分；结论以 pipeline 为准，可成为其摘要视图。 |
| `mc_mod_audit/flatten-recover` | 保留 | 控制流层还原阶段（检测后的反转），VM dispatch 明确不支持。 |
| `decompile_mc_mod_jar/preflight` | 保留 | 只做闸门级加固/加密初筛。 |

#### `native-scan` — 哪些代码触达 native / JNI

**建议唯一权威**：`mc_mod_audit/native`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_audit/native` | 权威归属 | JNI 签名、调用类、System.load、捆绑 .dll/.so 的全量清单。 |
| `decompile_mc_mod_jar/risks` | 收窄 | risks 中 native 类别仅是初筛，被 risk-report/native 取代。 |

#### `reflection-scan` — 哪些代码使用反射 / 动态成员访问

**建议唯一权威**：`mc_mod_audit/reflection`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_audit/reflection` | 权威归属 | Class.forName、Method.invoke、setAccessible、MethodHandles 全量调用点与按类动态链。 |
| `decompile_mc_mod_jar/risks` | 收窄 | risks 中 reflection 类别仅是初筛。 |

#### `classloader-scan` — 哪些代码自定义类加载 / 动态注入

**建议唯一权威**：`mc_mod_audit/classloader`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_audit/classloader` | 权威归属 | 自定义 ClassLoader 子类、defineClass、动态注入链全量清单。 |
| `decompile_mc_mod_jar/risks` | 收窄 | risks 中 classloader 类别仅是初筛。 |

#### `strings` — jar 里有哪些字符串、哪些被隐藏了

**建议唯一权威**：`mc_mod_audit/strings`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_audit/strings` | 权威归属 | 静态字符串解析：解密方法调用点、加密字面量样本、明文线索；并吸收完整字面量清单。 |
| `decompile_mc_mod_jar/strings` | 重定向 | 只列常量池字面量（去重排序、可导出），是 audit.strings 的子集；v4 重定向/并入审计。 |
| `mc_mod_audit/encrypted-constants` | 保留 | 恢复阶段：数组拆分、常量 key xor、分段 base64，计算 key 只报 ENC_UNRESOLVED。 |
| `mc_mod_audit/interpret` | 保留 | 恢复阶段：简单解密器有界静态模拟；强保护只标不支持。 |

#### `mixin` — Mixin 注入了什么、是否冲突、链路怎么走

**建议唯一权威**：`decompile_mc_mod_jar/mixin`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `decompile_mc_mod_jar/mixin` | 权威归属 | 注入清单（目标类、@At、Hook 方法、优先级、cancellable）的权威；冲突与追踪共用这份抽取结果。 |
| `mc_mod_audit/mixin-conflict` | 保留 | 冲突判定：同目标同 @At、@Overwrite 压钩子、跨 jar 同名 mixin 类。 |
| `mc_mod_audit/mixin-trace` | 保留 | 四泳道链路追踪（vanilla 目标→注入→mod 逻辑→出 jar 调用）。 |

#### `class-graph` — 类之间是什么关系（继承/实现/调用/契约）

**建议唯一权威**：`decompile_mc_mod_jar/graph`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `decompile_mc_mod_jar/graph` | 权威归属 | 整 jar 的继承/实现/调用/构造四类边，Mermaid 输出。 |
| `decompile_mc_mod_jar/uml` | 吸收合并 | 只画继承/实现边（PlantUML + Markdown）；v4 吸收为 graph 的 umlFormat 输出。 |
| `mc_mod_audit/callchain` | 保留 | 单类出发的类级调用图（含出 jar 边），是其问题的权威视图。 |
| `mc_mod_audit/impl-graph` | 保留 | 接口/抽象类实现契约图（含未实现抽象方法检查），是其问题的权威视图。 |
| `mc_mod_audit/arch-map` | 保留 | 按包折叠的多层级架构图，见 architecture 集群。 |

#### `class-inspection` — 只读查看一个类/方法的结构与字节码

**建议唯一权威**：不设单一权威——这是边界说明，按层/按阶段各自保留。

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `decompile_mc_mod_jar/structure` | 保留 | 成员级大纲（常量池/签名/父类/接口/@Mixin），不需要 Java。 |
| `decompile_mc_mod_jar/bytecode` | 保留 | 指令级 javap 形清单，反编译失败时定位。 |
| `mc_mod_audit/cfg` | 保留 | 方法级 CFG（基本块/分支/异常边/圈复杂度）。 |

#### `architecture` — 包/模块级架构图（按层）

**建议唯一权威**：不设单一权威——这是边界说明，按层/按阶段各自保留。

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_audit/arch-map` | 保留 | 字节码层权威：jar 的包级多层级 Mermaid、入口点、孤立包。 |
| `mc_mod_toolkit/arch` | 保留 | 源码层权威：包依赖图 + 包环 + 过大（god）类。 |

#### `api-surface` — 公共 API 表面是什么、跨版本是否破坏调用方、如何出文档

**建议唯一权威**：`mc_mod_forward/api-compat`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_forward/api-compat` | 权威归属 | API 表面模型与破坏性变更判定的唯一权威，基于共享 apisurface.ts（Java/Kotlin，旧侧可读 jar）。 |
| `mc_mod_bridge/version-diff` | 重定向 | 同为跨版本 API 破坏判定，但用自带粗解析器；v4 重定向/别名为 api-compat。 |
| `mc_mod_forward/mkdocs` | 保留 | API 文档站点（Javadoc→MkDocs，每导出类型一页）的权威，消费 apisurface.extractApi。 |
| `mc_mod_toolkit/api` | 收窄 | 自带 parseJava 的扁平 Markdown 提取；收窄为 apisurface 的输出格式或别名。 |
| `mc_mod_forward/semver` | 保留 | 下游消费者：按 surface 差异推荐 SemVer 升级并查跨文件版本冲突。 |

#### `source-diff` — 两棵源码树改了什么（文本/形状）

**建议唯一权威**：`decompile_mc_mod_jar/diff`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `decompile_mc_mod_jar/diff` | 权威归属 | 逐文件逐行 hunk + HTML 的源码文本差异权威。 |
| `mc_mod_toolkit/changelog` | 别名/输出视图 | 按内容哈希统计增删行并渲染 Keep-a-Changelog Markdown；收敛为 diff 引擎的 Markdown 视图。 |
| `mc_mod_bridge/semantic-diff` | 保留 | 按方法形状判 identical/rewrite/modified/logic-changed，是其问题权威。 |

#### `compiled-diff` — 两个编译产物/版本之间变了什么

**建议唯一权威**：`mc_mod_audit/bytecode-diff`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_audit/bytecode-diff` | 权威归属 | 常量池/成员/方法体摘要/访问标志/major version 的字节码级差异。 |
| `decompile_mc_mod_jar/changelog` | 保留 | 读 jar 内 CHANGELOG 或两 jar 条目级增删的结构性变更记录，与字节码级 diff 互补。 |
| `mc_mod_bridge/version-diff` | 保留 | 目标其实是 jar 时的跨层落点（sourceDir→compareJarPath、libraryDir→target，转发到字节码 diff）；目标为源码树时仍归 api-surface 的 api-compat。 |

#### `rules` — 用 JSON 规则描述“什么是问题代码”并执行

**建议唯一权威**：`mc_mod_audit/semantic-rules`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_audit/semantic-rules` | 权威归属 | 单一规则评估权威：requires/forbids/tainted/sequence + 自定义 rulesPath/exportRules。 |
| `mc_mod_audit/rules` | 收窄 | string/member/class 作用域的模式规则，收敛为同一引擎的 dialect。 |
| `mc_mod_audit/bytecode-rules` | 收窄 | 多步调用序列 DSL，收敛为同一引擎的 sequence dialect。 |
| `mc_mod_bridge/guard` | 保留 | 同一规则库的源码侧投影（写 mc-mod-guard-rules.json 并 lint 工程）。 |

#### `dataflow` — 一个值从种子传播到哪里 / 外部输入是否到危险汇点

**建议唯一权威**：`mc_mod_audit/dataflow`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_audit/dataflow` | 权威归属 | 字面量种子跨方法跨类的实参传播图（线性栈效应模型，遇不可建模指令记账不猜）。 |
| `mc_mod_audit/constants` | 吸收合并 | 字面量全部使用点 + 调用方方法；收敛为 dataflow 的 usages 视图。 |
| `mc_mod_audit/taint-flow` | 保留 | source→sink 污点链（区分已验证/未验证）的问题权威，与 dataflow 共享线性抽象解释骨架。 |
| `mc_mod_audit/semantic-rules` | 保留 | 规则检测层，复用 scanMethodFlow。 |

#### `crash-triage` — 从错误样本/日志定位原因

**建议唯一权威**：`mc_mod_workspace/explain`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_workspace/explain` | 权威归属 | 错误样本的统一分诊入口与根因链权威（observation→hypothesis→check→fix + 工程内符号定位）。 |
| `mc_mod_toolkit/logs` | 保留 | latest.log / crash report 解析与 10 条规则，作为 explain 的日志阶段。 |
| `mc_mod_audit/locate` | 保留 | 把堆栈帧/locale 样本匹配到 jar 内候选类/方法/字面量，作为 explain 的字节码阶段。 |

#### `release-readiness` — 这个模组现在能不能发版

**建议唯一权威**：`mc_mod_forward/release-check`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_forward/release-check` | 权威归属 | 发布就绪的总闸门与唯一发布结论；已调用 precheckPack，应统一编排其余阶段而非复制规则。 |
| `mc_mod_toolkit/packcheck` | 保留 | 打包完整性预检（重复注册/缺 lang/model/recipe/占位符/元数据/MC 范围），作为 release-check 的一个 stage 保留。 |
| `mc_mod_toolkit/toml` | 保留 | mods.toml / neoforge.mods.toml 结构校验的权威，被 release-check/packcheck 复用。 |
| `mc_mod_forward/dependency-check` | 保留 | Gradle 坐标/loader 混用/MC 版本/重复 registry id 冲突的权威。 |
| `mc_mod_forward/recipe-audit` | 保留 | 配方 JSON 合法性权威。 |
| `mc_mod_forward/cross-platform-precheck` | 保留 | 多目标共享源码线级危害权威。 |

#### `registry-integrity` — 注册项之间的引用与配套资源是否完整

**建议唯一权威**：`mc_mod_forward/registry-graph`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_forward/registry-graph` | 权威归属 | 注册引用事实权威：节点/引用边/孤立注册/静态初始化环/无模型。 |
| `mc_mod_toolkit/assets` | 保留 | 从注册声明生成 blockstate/model/lang/recipe，消费注册事实。 |
| `mc_mod_forward/dependency-check` | 保留 | 保留并作为“跨文件重复 registry id”冲突规则的权威。 |
| `mc_mod_toolkit/packcheck` | 收窄 | DUPLICATE_REGISTRATION 收敛到 dependency-check；缺失模型/语言收敛到 registry-graph/langcheck。 |

#### `locale` — 多语言键是否齐全/一致，如何补全

**建议唯一权威**：`mc_mod_toolkit/langcheck`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_toolkit/langcheck` | 权威归属 | 缺失键、locale parity、占位符不匹配、未用键审计的权威。 |
| `mc_mod_forward/translate` | 保留 | 按源 locale + 翻译表补全/同步并逐条统计回退；应消费 langcheck 的 parity 结果。 |

#### `assets` — 贴图/模型资源是否完整、是否该优化体积

**建议唯一权威**：`mc_mod_toolkit/textures`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_toolkit/textures` | 权威归属 | 贴图/模型引用完整性（缺失贴图/父模型、未引用贴图）的权威。 |
| `mc_mod_forward/pack-optimize` | 保留 | 体积优化权威（无损 PNG 再压缩、重复、过大、缺失/孤立模型报告）；应复用 textures 的引用检查。 |

#### `test-generation` — 从现有源码生成 JUnit 测试

**建议唯一权威**：`mc_mod_forward/branch-tests`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_forward/branch-tests` | 权威归属 | JUnit 边界用例生成权威：真实比较/null/switch 分支 → 边界三元组 → 反射调用真实方法，断言留 TODO。 |
| `mc_mod_toolkit/junittest` | 收窄 | JUnit5 模板 + @GameTest 骨架；JUnit 用例角色归 branch-tests，junittest 收窄为 @GameTest 骨架或别名。 |

#### `module-split` — 单体模组拆成多模块

**建议唯一权威**：`mc_mod_forward/split-modules`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_forward/split-modules` | 权威归属 | 拆分方案 + settings.gradle/每模块构建脚本（只提案、不动文件）。 |
| `mc_mod_toolkit/splitmerge` | 保留 | 物理执行：split 复制包到新树 / merge 导入其他工程并报冲突；split-modules 应调用它落盘。 |

#### `multiloader` — 多 loader / 多版本工程的 Gradle 布局布线

**建议唯一权威**：`mc_mod_forward/build-matrix`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_forward/build-matrix` | 权威归属 | 多版本 × 多 loader Gradle 矩阵布线的权威（已有工程）。 |
| `mc_mod_forward/multiloader` | 保留 | 新工程多 loader 初始骨架（common/+forge/+neoforge/+IPlatform）的权威。 |
| `mc_mod_forward/platform-wrapper` | 保留 | IPlatform seam + 每 loader 实现 + META-INF/services 的权威；multiloader 复用。 |
| `author_mc_mod_code/scaffold` | 保留 | 单 loader/单目标可导入工程骨架的权威。 |

#### `migration` — 升级 loader / MC 版本要改什么

**建议唯一权威**：不设单一权威——这是边界说明，按层/按阶段各自保留。

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_toolkit/migrate` | 保留 | 机械补丁权威：import/API 规则 + 版本规则，逐行 before/after 补丁，apply:true 才落盘。 |
| `mc_mod_forward/semantic-migrate` | 保留 | 行为变化权威：重命名看不见的语义变更 + 重构方案与工作量排序。 |
| `mc_mod_forward/cross-platform-precheck` | 保留 | 多目标共享源码的线级危害权威。 |

#### `author-check` — 源码里有没有目标 API / loader import / Java 级别的坑

**建议唯一权威**：`mc_mod_forward/cross-platform-precheck`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_forward/cross-platform-precheck` | 权威归属 | 多目标共享源码的线级危害权威（loader import 泄漏、moved API、Java 级别）。 |
| `author_mc_mod_code/check` | 收窄 | 专注生成脚手架的结构性问题（括号、类/包/文件不一致、残留 __MOD_ID__、缺失 import）；过期的 API/错 loader import 规则应复用 cross-platform-precheck。 |

#### `source-search` — 在源码树里搜内容 / 两棵树重叠了什么

**建议唯一权威**：`mc_mod_bridge/search`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_bridge/search` | 权威归属 | 同一 query 同搜反编译库与当前工程，出 both/only-library/only-project 重叠报告。 |
| `decompile_mc_mod_jar/search` | 保留 | 单棵反编译树的 grep 快捷方式（regex/caseSensitive/pathFilter）；更大能力只在 bridge.search 扩展。 |

#### `dependency-info` — 依赖信息（产物声明 vs 工程构建）

**建议唯一权威**：不设单一权威——这是边界说明，按层/按阶段各自保留。

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `decompile_mc_mod_jar/dependencies` | 保留 | 读 jar 元数据内声明的 Fabric/Quilt/Forge 依赖 ranges（产物侧权威）。 |
| `mc_mod_forward/dependency-check` | 保留 | 查工程 Gradle 坐标冲突/loader 混用/MC 版本不一致（源码侧权威）。 |

#### `rename` — 批量重命名（工程重构 vs 反编译产物派生）

**建议唯一权威**：不设单一权威——这是边界说明，按层/按阶段各自保留。

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_toolkit/rename` | 保留 | 工程内 class/package/registryId/langKey 跨 Java、lang、assets 的重命名。 |
| `mc_mod_bridge/cleanup` | 保留 | 把反编译树复制成模板：去残留、按映射重命名文件、输入树不动。 |

#### `project-docs` — 从工程生成文档

**建议唯一权威**：`mc_mod_forward/mkdocs`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_forward/mkdocs` | 权威归属 | API 文档站点权威：Javadoc → MkDocs，每导出类型一页 + 按包 nav，缺注释只报不编。 |
| `author_mc_mod_code/docs` | 保留 | 脚手架入门文档 REGISTRY.md + DEVELOPMENT.md（注册清单与开发说明）。 |

#### `license` — 许可证是什么、能否随包分发

**建议唯一权威**：`mc_mod_audit/license-audit`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_audit/license-audit` | 权威归属 | 许可证分类与 JiJ 捆绑判定权威：mod 本体 + 每个 payload 的 LICENSE/LICENSE_CONFLICT/LICENSE_ARR_EMBEDDED。 |
| `decompile_mc_mod_jar/metadata` | 保留 | 元数据可视化（license 字段只是其中一项），不做法律分类。 |

#### `workspace-orchestration` — 工作区侧的编排、报告分档与断点查看

**建议唯一权威**：`mc_mod_workspace/pipeline`

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `mc_mod_workspace/pipeline` | 权威归属 | 跨工具编排器：audit-full（jar）/ release-full、fix-loop（工程），阶段复用各工具 runner。 |
| `mc_mod_workspace/reports` | 保留 | 对已挂载报告重导出分档/SARIF，与各工具自带的 reportTier 共用分档引擎。 |
| `mc_mod_workspace/checkpoint` | 保留 | 只 list/show/clear 断点；断点的写入/续跑归 audit 的 checkpoint/resume 参数（如 taint-flow）。 |

#### `gradle-scaffold` — 反向生成可打开的 Gradle 工程

**建议唯一权威**：不设单一权威——这是边界说明，按层/按阶段各自保留。

| 模式 | 处置 | 说明 |
| --- | --- | --- |
| `decompile_mc_mod_jar/gradle` | 保留 | 从 jar 元数据生成单工程 Gradle 骨架（settings/build/gradle.properties/README）。 |
| `mc_mod_forward/build-matrix` | 保留 | 已有工程的多版本 × 多 loader 矩阵布线。 |
| `mc_mod_forward/multiloader` | 保留 | 新工程的多 loader 骨架。 |

## 5. 第 2 步路由中间件（v4.0.0-alpha.1 已实现）

路由在统一工具入口执行：`src/registry/middleware.ts` 包装全部 7 个工具，`src/registry/routing.ts` 做纯决策，`src/registry/routes.ts` 是路由表。命中转发的响应在顶层带 `meta.redirectedFrom`（出处、去向、原因、依据集群、目标类型与声明类型、参数对齐记录、被丢弃的参数、说明），并在 `notes` 末尾追加一行 `[routing] …`；未命中的调用原样执行，响应里不出现 `meta` 键。

### 5.1 同层收敛转发（convergence-redirect / convergence-alias）

调用的主目标类型与模式声明的 `inputKind` 一致（或目标无法归类）时生效；重定向类规则的调用方已被要求给出 `iOwnTheRights: true`，别名类规则只在调用方已带 `iOwnTheRights: true` 时转发，否则原样执行旧模式。`alias` 的 `mc_mod_toolkit/changelog` → `decompile_mc_mod_jar/diff` 已接通：`diff` 的主目标可以是源码目录（不经 jar 门）。

| v3 调用 | v4 去向 | 参数对齐（旧名 → 新名） | 依据集群 |
| --- | --- | --- | --- |
| `decompile_mc_mod_jar/risks` | `mc_mod_audit/risk-report` | — | `jar-risk` |
| `decompile_mc_mod_jar/strings` | `mc_mod_audit/strings` | minLength → minStringLength | `strings` |
| `mc_mod_bridge/version-diff` | `mc_mod_forward/api-compat` | sourceDir → compareWith；libraryDir / compareTarget / root / target → root | `api-surface` |
| `mc_mod_toolkit/changelog` | `decompile_mc_mod_jar/diff` | left / leftPath → target；compareTarget / right / rightPath / compareWith / compareJarPath → compareTarget | `source-diff` |

### 5.2 目标类型不符时的跨层对口（input-kind-mismatch）

主目标在磁盘上的真实类型与模式声明的 `inputKind` 冲突、且存在接受该类型的权威模式时生效。

| v3 调用 | 实际目标 | v4 去向 | 参数对齐（旧名 → 新名） | 调用方必须已给出 |
| --- | --- | --- | --- | --- |
| `mc_mod_audit/arch-map` | workspace | `mc_mod_toolkit/arch` | target / jarPath / root / sourceDir → root | `iUnderstandOriginality: true`（来源审计工具本身还要求 `iOwnTheRights: true`） |
| `mc_mod_toolkit/arch` | jar | `mc_mod_audit/arch-map` | root → target | `iOwnTheRights: true` |
| `mc_mod_bridge/version-diff` | jar | `mc_mod_audit/bytecode-diff` | sourceDir → compareJarPath；libraryDir / compareTarget / root / target → target | `iOwnTheRights: true` |

### 5.3 其余非保留处置（尚未接入自动转发）

下表是收敛表里除已接通的 `redirect` / `alias` 以外的非保留处置。`absorb` / `narrow` 要先做能力合并或引擎统一，之后才谈转发；`authority === null` 的集群只是边界说明。

| 模式 | 处置 | 说明 | 依据集群 |
| --- | --- | --- | --- |
| `mc_mod_audit/obfuscation` | 收窄 | 保留为快速单值分类/难度分；结论以 pipeline 为准，可成为其摘要视图。 | `obfuscation` |
| `decompile_mc_mod_jar/risks` | 收窄 | risks 中 native 类别仅是初筛，被 risk-report/native 取代。 | `native-scan` |
| `decompile_mc_mod_jar/risks` | 收窄 | risks 中 reflection 类别仅是初筛。 | `reflection-scan` |
| `decompile_mc_mod_jar/risks` | 收窄 | risks 中 classloader 类别仅是初筛。 | `classloader-scan` |
| `decompile_mc_mod_jar/uml` | 吸收合并 | 只画继承/实现边（PlantUML + Markdown）；v4 吸收为 graph 的 umlFormat 输出。 | `class-graph` |
| `mc_mod_toolkit/api` | 收窄 | 自带 parseJava 的扁平 Markdown 提取；收窄为 apisurface 的输出格式或别名。 | `api-surface` |
| `mc_mod_audit/rules` | 收窄 | string/member/class 作用域的模式规则，收敛为同一引擎的 dialect。 | `rules` |
| `mc_mod_audit/bytecode-rules` | 收窄 | 多步调用序列 DSL，收敛为同一引擎的 sequence dialect。 | `rules` |
| `mc_mod_audit/constants` | 吸收合并 | 字面量全部使用点 + 调用方方法；收敛为 dataflow 的 usages 视图。 | `dataflow` |
| `mc_mod_toolkit/packcheck` | 收窄 | DUPLICATE_REGISTRATION 收敛到 dependency-check；缺失模型/语言收敛到 registry-graph/langcheck。 | `registry-integrity` |
| `mc_mod_toolkit/junittest` | 收窄 | JUnit5 模板 + @GameTest 骨架；JUnit 用例角色归 branch-tests，junittest 收窄为 @GameTest 骨架或别名。 | `test-generation` |
| `author_mc_mod_code/check` | 收窄 | 专注生成脚手架的结构性问题（括号、类/包/文件不一致、残留 __MOD_ID__、缺失 import）；过期的 API/错 loader import 规则应复用 cross-platform-precheck。 | `author-check` |

`mc_mod_toolkit/changelog` 的 `alias`（去 `decompile_mc_mod_jar/diff`）已接入自动转发：`decompile_mc_mod_jar` 的 `diff` 模式接受源码目录作为主目标 `target`，此时不经 jar 门、不做 jar 检查；`left` / `leftPath` 对齐为 `target`，`right` / `rightPath` 对齐为 `compareTarget`。调用方未带 `iOwnTheRights: true` 时中间件不替其补同意，`changelog` 保持原样执行。

任何转发都必须先校验调用方是否真的具备目标工具所需的目标类型与确认标志（`iOwnTheRights` / `iUnderstandOriginality`）：类型不符的对口转发在缺同意时报 `E_TARGET_KIND_MISMATCH` 并在 hint 里点名对口模式与所需标志，同层收敛转发在缺同意时留在旧模式；绝不猜或替调用方补上同意。目的地模块在本 profile 里未注册时，报该模块自己的禁用码（如 `E_AUDIT_DISABLED`）并提示启用标志。完整说明见 `docs/design/v400-routing.md`。
