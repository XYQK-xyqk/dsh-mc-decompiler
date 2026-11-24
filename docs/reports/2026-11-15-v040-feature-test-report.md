# v0.4.0 功能测试报告 — 12 项扩展

- 版本：`dsh-mc-decompiler@0.4.0`
- 日期：2026-11-15（Asia/Shanghai）
- 环境：Windows 11 · Node v26.10.0 · Java 25 (2025-09-16 LTS) · Vineflower 1.12.0 / Fernflower 2.5.0.Final / CFR 0.152 / Procyon 0.6.0
- 测试对象：全部为**自行编写**的 fixture jar（`test/fixtures/demo-fabric.jar`、`demo-forge.jar`、`demo-quilt.jar`）以及本次现场生成的合成 jar（含伪 `.class` 的 `locked.jar`）。未使用任何第三方模组。

> 合规声明：本插件仅用于分析自己拥有版权或已获明确授权的 mod jar；反编译产物仅供个人学习，不得二次分发。测试中所有产物都在临时目录内生成并在结束时删除。

## 1. 需求对照

| # | 需求 | 实现 | 证据 |
| --- | --- | --- | --- |
| 1 | Jar 预检：识别加密、混淆、损坏，输出风险报告，**拦截无效任务** | `core/encryption.ts` + `core/preflight.ts`；`mode="preflight"` 返回 `encryption` 与 `risks`；`decompile` 前扫 jar，`shouldBlockDecompile()` 为真则抛 `E_JAR_PROTECTED`（`force:true` 可越过） | 活体 preflight：`encrypted — 1 bad magic`、`[high] ENCRYPTED_CLASSES`；活体 decompile 被拒并显示 `Hint:` 行 |
| 2 | 多 Jar 批量队列，暂停、继续 | 0.3.0 的 `core/batch.ts` 状态机 + `batch-control` 的 `pause`/`resume`/`cancel` | `features-v4.mjs` [2]：建队列 → pause → resume 均被接受；状态文件落盘 |
| 3 | 识别模组依赖（Forge/Fabric 前置 mod） | 新增 `core/dependencies.ts`（Fabric `depends/recommends/suggests/breaks/conflicts`、Quilt `quilt_loader.*`、Forge/NeoForge `[[dependencies.*]]`、`mcmod.info`），`mode="dependencies"` | 活体：`fabricloader — required · >=0.15.0`、`minecraft — required · >=1.20`；Forge fixture 解析出 `forge`/`minecraft` |
| 4 | 加载 tiny/srg/mcp 映射，还原混淆名称 | 0.3.0 已有 TINY(v1/v2) / TSRG / ProGuard；本次补 MCP CSV 别名（`parseCsvAliases` + `applyAliases`）测试 | `features-v4.mjs` [4]：csv alias → `f_10_ → thing` 并落到表；离线 `.tiny` 文件被接受（`mappings.format === 'tiny'`） |
| 5 | 双版本 mod 代码差异对比，高亮改动 | 0.3.0 `core/diff.ts`（行级 LCS + HTML）；本次让 `compareWith` 支持第二个 **jar**（先用当前后端反编译再比） | `features-v4.mjs` [5]：同一 fixture 复制后改一行 → `changed ≥ 1`，HTML 已写出；两个 jar 的 diff 也会自动落树 |
| 6 | 导出类继承 UML（PlantUML/Markdown） | 新增 `core/uml.ts`（`collectTypes` / `renderPlantUml` / `renderMarkdown` / `exportUml`），`mode="uml"` | 活体：`3 type(s), 5 inheritance edge(s), 2 package(s)`，产出 `.puml` 与 `.md`；测试断言 `@startuml`、`DemoMod` |
| 7 | 全源码全局关键词搜索 | 0.3.0 `core/search.ts`，`mode="search"` | `features-v4.mjs` [7]：`DemoMod` → `matches > 0` |
| 8 | 单独提取贴图、模型、语言、配置资源 | 0.3.0 `core/resources.ts`，`mode="resources"`（`resourceTypes`/`listOnly`） | `features-v4.mjs` [8]：`lang`+`json` → `matched > 0` |
| 9 | 可视化解析 mod 元文件 | 新增 `core/metadata-view.ts`（`buildMetadataView` + `renderMetadataMarkdown`），`mode="metadata"` | 活体：`metadataView.loader=fabric`，写 `metadata.md`（表格）；测试断言 Markdown 含 `|` |
| 10 | 输出打包 zip，分层：源码 / 资源 / 元信息 | 新增 `core/zipper.ts`（自研写 zip）+ `core/packaging.ts`，`mode="package"` | 活体：`11 entries (sources 3, resources 5, meta 3)`；测试断言存在 `sources/`、`resources/`、`meta/`、`meta/metadata.md` |
| 11 | 持久化任务日志，保存历史记录 | 新增 `core/history.ts`（JSONL，4 MB 轮转）+ `index.ts` 每次调用 best-effort 追加，`mode="history"` | 活体：`27 recorded run(s)`，最近 6 条含 preflight/dependencies/uml/decompile/package |
| 12 | 自动过滤冗余文件，精简反编译结果 | 新增 `core/slim.ts`，`slim:true` 在 rename 之后执行 | `features-v4.mjs` [12]：`package-info.java`、空文件、重复文件 → `removed ≥ 3`、`bytesFreed > 0` |

## 2. 测试结果

| 套件 | checks | 结果 |
| --- | --- | --- |
| `test/smoke.mjs` | 37 | 全绿 |
| `test/features.mjs` | 92 | 全绿 |
| `test/features-advanced.mjs` | 70 | 全绿 |
| `test/features-v4.mjs`（新增） | 42 | 全绿 |
| `test/maintenance.mjs` | 16 | 全绿 |
| `test/load.mjs` | 21 | 全绿 |
| **合计** | **278** | **0 failed** |

`tsc -p tsconfig.json`：exit 0，无告警。

### 新增套件覆盖点（`test/features-v4.mjs`）

- 加密 jar：preflight `verdict=encrypted`、`badClassMagic≥1`、high 风险；decompile 抛 `E_JAR_PROTECTED`，消息含 encrypt/protected/packer。
- 批量：两个 job 建队列；`batch-control` pause / resume。
- 依赖：Fabric 含 `minecraft`、`fabricloader`；Forge 含 `minecraft`。
- 映射：MCP CSV 别名解析与套用；离线 TINY 文件加载。
- diff：复制源码树后改一行 → `changed≥1`，HTML 写出。
- UML：类型收集、两个文件落盘、`@startuml`/`@enduml`、类名出现。
- 搜索 / 资源 / 元数据 / 打包 / 历史 / 精简：各 2–4 条断言。

## 3. 活体验证（插件重载后真实调用）

| 调用 | 结果 |
| --- | --- |
| `preflight` on 合成加密 jar | `encrypted`，`[high] ENCRYPTED_CLASSES`，`Encryption` 段与 samples 齐全 |
| `decompile` on 加密 jar | `Error: Refusing to decompile: …` + `Hint:` 行（`E_JAR_PROTECTED`） |
| `dependencies` on Fabric fixture | 2 required 依赖，带版本范围与来源 |
| `uml` | 3 类型 / 5 关系 / 2 包，`.puml` + `.md` |
| `decompile` + `slim` | `Cache hit`，3 files，1.4 KB |
| `package` | 11 entries，`sources 3 / resources 5 / meta 3` |
| `history` | 27 条记录，最近 6 条 |

## 4. 已知限制（诚实声明）

1. **加密/加固只做识别，不解密**。Allatori/Zelix/Stringer 等商业保护一律标 `encrypted` 并拒绝，`force:true` 也只会得到残缺产物；工具不提供任何绕过手段。
2. `preflight` 的混淆判定是基于类名形态的启发式（短名、`class_123` 占比），可能把混淆严重的正常模组判成 `lightly-obfuscated`；它只是提示，不阻断。
3. `slim` 只处理明显冗余（空文件、`package-info`、完全重复）；不做跨文件语义分析，也不删未被引用的类。
4. UML 只表达继承/实现关系，不画字段关联；`collectTypes` 默认最多 4000 个类。
5. `package` 的 `sources/` 取的是你指定的已反编译目录；若目录不存在，zip 里只有资源与元信息（会有 warning）。
6. 依赖识别只读元数据，不解析 jar 内实际引用；`embedded`（JiJ）目前归到 `notes`。
7. 历史日志是 best-effort：写盘失败不会影响工具调用，所以极少数情况下会缺记录。
8. `downloadVanillaJar` 仍是预留开关（默认关），原版 jar 需要本机已有 `.minecraft` 或 `MC_JAR`。

## 5. 复现方式

```powershell
cd D:\works\dsh-mc-decompiler
npm test          # build → fixtures → smoke → features → features-advanced → features-v4 → maintenance → load
```

单个套件：

```powershell
node test/features-v4.mjs
```
