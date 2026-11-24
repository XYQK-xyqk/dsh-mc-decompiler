# v0.8.0 功能测试报告：`mc_mod_toolkit` 新增 3 个模式（12 → 15）

- 日期：2026-11-18
- 版本：0.8.0（工具集扩到 15 个模式；前两个工具与既有 12 个模式行为不变）
- 环境：Windows / Node v26.10.0 / TypeScript 5.7.3 / Java 25（本组用例不需要 Java）
- 结论：**426 checks 全绿**（新增 `features-v8` 29 项），`tsc -p tsconfig.json` exit 0

## 1. 需求对照

| # | 需求 | 模式 | 状态 | 说明 |
| --- | --- | --- | --- | --- |
| 13 | 跨文件改名 | `rename` | ✅ | 四类目标：`class` / `package` / `registryId` / `langKey`；默认 dry run 出补丁表与移动清单，`dryRun:false` 才落盘；目标已存在即 `RENAME_CONFLICT` |
| 14 | 文案一致性审计 | `langcheck` | ✅ | 代码键 vs `assets/*/lang/*.json`；`MISSING_LANG_KEY` / `MISSING_LOCALE_KEY` / `LANG_PLACEHOLDER_MISMATCH` / `UNUSED_LANG_KEY` / `LANG_INVALID_JSON` / `NO_LANG_FILES` |
| 15 | 包架构图 | `arch` | ✅ | import → 包依赖 Mermaid、包级循环（Tarjan SCC）、类规模排行、外部依赖聚合、`GOD_CLASS` |

本轮只加工具集模式，`decompile_mc_mod_jar`（24 模式）与 `author_mc_mod_code`（4 模式）未改一行。

## 2. 测试套件

| 套件 | 检查数 | 结果 |
| --- | --- | --- |
| smoke | 37 | ✅ |
| features | 92 | ✅ |
| features-advanced | 70 | ✅ |
| features-v4 | 42 | ✅ |
| features-v5 | 48 | ✅ |
| features-v6 | 28 | ✅ |
| features-v7 | 32 | ✅ |
| **features-v8（新增）** | **29** | ✅ |
| maintenance | 24 | ✅ |
| load | 24 | ✅ |
| **合计** | **426** | **0 failed** |

`features-v8`（`test/features-v8.mjs`，486 行）分 4 组：

| 组 | 项数 | 覆盖 |
| --- | --- | --- |
| `langcheck` | 7 | 代码用、lang 无（定位到 `file:line`）；locale 缺键；`%s` 数量不符；引擎键不算未使用；坏 JSON；无 lang 目录；汇总计数 |
| `rename` | 12 | dry run 默认值；class 计划 / 落盘 / 冲突拒绝；registryId（lang 键 + 模型 + Java 字面量，以及无元数据时的命名空间推断）；langKey；package 移动树；非法名与同名；无命中 |
| `arch` | 5 | 包与依赖边；循环只报一次；Mermaid 内容；类排行与 `GOD_CLASS`；空目录 `NO_SOURCES` |
| 渲染与注册 | 5 | 三个报告头、Mermaid 代码块、补丁表、`TOOLKIT_MODES.length === 15`、`rename` 参数校验 |

## 3. 测试期间修掉的 2 个真问题

| # | 现象 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | `registryId` 改名后模型里的 `demo:item/old_thing` 没有跟着改（lang 键与 Java 字面量已改对） | 只匹配 `modid:id`，id 前带目录段（`item/`、`block/`）就匹配不到 | `rename.ts:218` 新增 `resourceRef()`，允许 id 前任意目录段；资源 JSON 统一走 `RESOURCE_REF`（`rename.ts:261`） |
| 2 | 元数据不在 `src/main/resources/META-INF/` 时，所有 `modid:` 引用静默不改（报告 0 error） | 命名空间只从 loader 元数据读 | `rename.ts:201-211` 用 Set 汇总：元数据 modId → `assets/<ns>/` 推断 → 兜底 `minecraft` |

两条都有独立断言兜底（`registryId rename applies and rewrites the texture path`、`registryId rename derives the namespace from assets when metadata is absent`），改回去会立刻红。

## 4. 复现

```bash
cd D:/works/dsh-mc-decompiler
mv ../.tools/mc-decompiler-node_modules ./node_modules
npm test
node test/features-v8.mjs       # 只看三个新模式
```

首跑前的坑：`test/*.mjs` import 的是 `../lib/`，改完 `src/` 不 `npm run build` 会读到旧编译产物（症状是「mode 不在枚举里」）。

## 5. 行为抽查（实测数字）

数字取自 `features-v8` 的 fixture；标注「两包 probe」的一行来自独立的双包临时工程（脚本用后即删）。

| 场景 | 结果 |
| --- | --- |
| `rename` `class` OldThing → NewThing（默认 dry run） | 4 条 `CLASS_REF` 补丁（声明 1 + 构造器 1 + 两处 `new OldThing()`），1 次文件移动（`OldThing.java` → `NewThing.java`）；磁盘未改；note 含 `dryRun is on` |
| 同上 `dryRun:false` | 新文件写入（`created`/`updated`）后删旧文件；`NewThing` 声明与引用全改；另一类 `UsesOldThing.java` 文件名与类名不动 |
| `rename` `registryId` old_ingot → new_ingot | 5 条补丁：`REGISTRY_ID`（Java 字面量）、`REGISTRY_REF`（`demo:old_ingot`）、`LANG_KEY`、`RESOURCE_REF` ×2（模型 + blockstate）；2 次文件移动 |
| `rename` 目标类型已存在 | `RENAME_CONFLICT`，`applied:false`，两侧文件都不动 |
| `rename` 非法名 / `from === to` / 无命中 | `E_BAD_ARGUMENT`（前两种，不扫描不写盘）/ `NO_MATCH`（info + note） |
| `langcheck` 双 locale 项目（2 文件 / 5 键） | 1 条 `MISSING_LANG_KEY`（`DemoMod.java:6`）；1 条 `MISSING_LOCALE_KEY`（zh_cn 缺 `item.demo.ingot`）；1 条 `LANG_PLACEHOLDER_MISMATCH`（`gui.demo.count`：`%s of %s` vs `%s`）；2 条 `UNUSED_LANG_KEY`（`gui.demo.count`、`gui.demo.extra`）；`block.*`/`item.*` 不误报 |
| `arch` 两包 probe | 2 包、2 边、1 个包级循环；Mermaid 5 行（`graph LR` + 2 节点 + 2 边），外部 `net.minecraft.*` 不进图、只进 `external` |
| `arch` 空目录 | `NO_SOURCES`，Mermaid 为空字符串，不抛异常 |

## 6. 报告渲染抽查

用临时 fixture 走 `tool.execute(...)` → `tool.output.render(...)`，确认三个模式的 Markdown 能直接读：

| 模式 | 渲染结果 |
| --- | --- |
| `arch` | `### arch · ok` + 摘要行 + Findings + Mermaid 代码块（`graph LR` 节点与带权重的箭头边正确成图） |
| `langcheck` | `### langcheck · ok` + `N lang file(s), N key(s), ...` 摘要 + 逐条 finding（含 `file:line` 与 fix 行） |
| `rename` | `### rename · ok` + Files 列表（dry run 时 `skipped` + 字节数）+ 三列补丁表（`file:line`、`before → after`、`rule`）+ `dryRun is on` note |

抽查脚本跑完即删，项目目录无残留。

## 7. 限制（与 README §12.4 一致）

`rename` 是文本级改写，不做类型解析，同名不同义会被一起改；命名空间依赖 `mods.toml` / `assets/<ns>/` 推断，非常规布局可能漏改。`langcheck` 只认 `translatable`/`translate`/`getTranslation` 三种写法，自定义 `I18n` 封装会被报未使用。`arch` 只看 `import`，同包依赖、反射与 `Class.forName` 不产生边，循环按包粒度报告。

其余承 0.7.0：`migrate` 为规则改写、`assets` 配方是占位且 `zh_cn` 照抄英文、`textures` 不解析 `.mcmeta`、`api` 只吃源码目录、`gradledeps` 只解析文本。
