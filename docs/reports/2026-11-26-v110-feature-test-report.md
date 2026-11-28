# 测试报告 · v1.1.0（功能升级轮：JiJ / refmap / recipe-audit / 运维）

## 1. 环境

| 项 | 值 |
| --- | --- |
| 版本 | 1.1.0（`package.json` + `lib/` 同步） |
| Node / TypeScript | v26.10.0 / 5.7.3 |
| Java | JDK 25（`C:/Program Files/Java/jdk-25/bin/java.exe`），`spawnSync('java')` 可用 |
| 测试入口 | `test/features-v110.mjs`（新，24 checks）、`test/regressions-v110.mjs`（新，14 checks）、`npm test`（17 套件） |
| 夹具 | 既有六个 + `demo-nested.jar` / `demo-encoded.jar` / `demo-deep.jar`；JiJ 用 `META-INF/jars/` 现做 |
| 网络 | **无外网**（`maven.neoforged.net`、Modrinth 不可达），版本适配只做仓库内部一致性校验 |

> 追溯说明：本报告与工程同期产出（v1.1.0 交付时），数值为交付前实测值。
>
> 复核（2026-11-28）：在 tag `v1.1.0` 的 worktree 里重跑 `tsc` 与 17 套件，**675 / 0 逐套件复现**（37 / 92 / 70 / 42 / 48 / 28 / 32 / 29 / 41 / 31 / 41 / 50 / 24 / 14 / 47 / 24 / 25）；`node scripts/gen-full-source.mjs --check` 打印 `current (184 files / 55959 lines)`，与 §5 一致。

## 2. 需求 → 变更 对照

**新增 1 个模式（102 → 103），无破坏性接口变更**：工具名、模式名、既有参数名、错误码、finding 码一个都没改，新增字段全部可选，`required` 约束不变——**升级不需要改调用方式**。

| 任务 | 变更 | 检查点 |
| --- | --- | --- |
| 一、JiJ | `decompile_mc_mod_jar` 与 `mc_mod_audit` 新增可选 `includeNestedJars`（默认 false）+ `nestedJarFilter`（glob）；`META-INF/jars/*.jar` 与 `META-INF/jarjar/*.jar` 解到受控 scratch 目录后逐个分析，结果按 payload 汇总，审计 finding 带 `sourceJar` | 关闭时 v1.0.1 的手动提示原样保留；payload 失败只记 `nestedJarResults` 不致命；全部 payload 失败才 `ok:false` |
| 二、refmap + 配方 | `mixin-conflict` / `mixin-trace` 在比对 `@Inject`/`@Redirect`/`@Overwrite` 目标前用 refmap 把混淆名归一，并报 `MIXIN_REMAP_APPLIED`；新增第 103 个模式 `mc_mod_forward` · `recipe-audit`（扫 `data/*/recipe(s)/`，查 1.20.5+ 的 `result.item` 未迁移、未知 tag/物品 id、1.21 目录单复数，输出合成链 Mermaid） | `recipe-audit` 11 个 `RECIPE_*` finding 码（§5 的 14 个新码还含 2 个 `NESTED_JAR_*` 与 `MIXIN_REMAP_APPLIED`）；坏 JSON 只报 `RECIPE_UNPARSEABLE` 不中断整轮 |
| 三、运维 | 合规日志按新配置 `auditLogMaxMb`（默认 10 MB，1–1024）轮转并保留 5 代；`vendor/manifest.json` 记录 4 个反编译器 jar 的版本与 SHA-256，`scripts/check-vendor.mjs`（`npm run vendor-check`）做完整性核对；`batch-control` 新增 `batchAction:"recover"` | `vendor-check` 四 jar 全 `ok`；`recover` 只重置状态、之后仍需重新 `mode:"batch"` 起跑（已在文档写明） |
| 四、测试与文档 | 新增两个套件；模式数断言 102 → 103、forward 23 → 24；`docs/FULL-SOURCE.md` 重新生成 | 见 §4 / §5 |

## 3. 顺带修掉的两个真实 BUG

| 缺陷 | 机制 | 修复 |
| --- | --- | --- |
| `mixin-trace` 把 jar 内的目标误判为「不在这个 jar 里」 | `vanillaInJar` 拿**点号形式**的 `internalName` 和**斜杠形式**的 `targetClass` 比较，永不相等，于是任何 jar 内目标都被标 `(not in this jar)` 且 `deepest` 恒 0 | 同时比较 `entry.internalName` 与 `entry.name`，并在目标位于本 jar 时真的往下走一跳 |
| `recipe-audit` 的 `parseJsonLoose` 用法 | 该函数在解析失败时**抛异常**而不是返回 `undefined`，直接解构会让一份坏 JSON 中断整轮审计 | 每个配方文件单独 `try/catch`，坏文件报 `RECIPE_UNPARSEABLE` |

## 4. 新增回归（`regressions-v110`，14 checks / 10 段）

把 `procedures/` 里踩过的坑钉成断言，其中两段是**自维护**的：

- `[6]` 从 7 个 `MODES` 数组现场求和，断言 README / checklist / CHANGELOG / `package.json` 的数字彼此一致；
- `[10]` 扫 `test/*.mjs` 里所有 `MODES.length, N`，N 必须等于真实数组长度。

→ 意义：**以后改模式数，只要漏改一处，这两个套件会红并点名文件**。

## 5. 全量结果

```
smoke 37 | features 92 | advanced 70 | v4 42 | v5 48 | v6 28
| v7 32 | v8 29 | v9 41 | v10 31 | v11 41 | v12 50
| features-v110 24 | regressions-v110 14 | regressions-v100 47
| maintenance 24 | load 25
= 675 passed, 0 failed   （17 套件；上一轮 637）
```

其余度量：

| 命令 | 结果 |
| --- | --- |
| `node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` | exit 0，无输出 |
| 同上 + `--noUnusedLocals --noUnusedParameters` | exit 0（本轮把 `src/forward/recipes.ts` 的死参数 `floor` 清掉） |
| `npm run smoke` | 37 / 0（真 Java 链路：inspect + Vineflower 反编译 + 失败模式） |
| `npm run vendor-check` | 4 jar 全 `ok`，`vendor/ matches the manifest.` |
| `node scripts/gen-full-source.mjs --check` | `current (184 files / 55959 lines)` |

**计数**：工具 7 · 模式 **103**（audit 25 / forward **24** / workspace 5 / toolkit 15 / authoring 4 / bridge 6 / decompile 24）· 配置 **38**（新增 `auditLogMaxMb`）。

**新增 finding 码（14）**：`NESTED_JAR_WARNING`、`NESTED_JARS_FAILED`、`MIXIN_REMAP_APPLIED`、`RECIPE_NONE_FOUND`、`RECIPE_DEPRECATED_RESULT_ITEM`、`RECIPE_RESULT_ID_UNSUPPORTED`、`RECIPE_LEGACY_FOLDER`、`RECIPE_UNKNOWN_ID`、`RECIPE_UNKNOWN_TAG`、`RECIPE_UNPARSEABLE`、`RECIPE_REGISTRY_UNSCANNED`、`RECIPE_CLEAN`、`RECIPE_ID_COLLISION`、`RECIPE_LOADER_MISMATCH`。

## 6. 已知未覆盖 / 待确认

- `batchAction:"recover"` **不启动 worker**：只重置状态，之后要重新 `mode:"batch"` 起跑（交接第 5 节第 5 项）。
- JiJ payload 与任务缓存的交互**未验证**：payload 输出目录是否命中或污染缓存，属「待确认」而非已知 BUG（交接第 5 节第 6 项）。
- `refmap` 跨 jar 等价类**未合并**：每个 jar 单独 `loadRefmap`，两个模组各自 refmap 描述同一官方方法时不会并成同一等价类。
- `recipe-audit` **无原版 id 快照**：`RECIPE_UNKNOWN_ID` 只在「本模组命名空间 + 工程已注册」时敢报。
- `docs/FULL-SOURCE.md` 的 `--check` 比对**内容**而非行数：`.gitignore` 这类根文件变动行数不变但内容变了，也要重新生成。
- `docs/reports/` 当时**仍缺 v0.10.0 之后的报告**（本报告即该缺口的一部分，其余版本见同目录）。
