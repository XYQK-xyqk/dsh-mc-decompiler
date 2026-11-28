# 测试报告 · v1.0.0（维护轮：七类任务 / 全域巡检）

## 1. 环境

| 项 | 值 |
| --- | --- |
| 版本 | 1.0.0（`package.json` + `lib/` 同步） |
| Node / TypeScript | v26.10.0 / 5.7.3 |
| 依赖组合 | dsh-tools 0.1.0-rc.8 / cordis 4.0.0-rc.12 / schemastery 3.19.0；运行期依赖仍为零 |
| 测试入口 | `test/regressions-v100.mjs`（新，24 checks）、`npm test`（15 套件） |
| 夹具 | 既有六个夹具（`demo-forge.jar` / `demo-mixins*.jar` 等），**本轮无新增夹具**（`demo-encoded.jar` 与 `demo-nested.jar` 是 v1.0.1 才加的）；另做手工探针（1200 类大 jar、损坏 jar、空 jar、非 zip） |

> 追溯说明：本报告依据 `CHANGELOG.md` 的 `[1.0.0]` 段与 `docs/maintenance/2026-11-20-v100.md` 整理，撰写于仓库 v1.1.0 时期；数值为当时记录值。
>
> 复核（2026-11-28）：该版本早于 git 首次纳管，**无法重跑**；已对齐 CHANGELOG 的 614 = 540 + 50 + 24 分解式、13 项修复表与 24 项新增回归，无出入。

## 2. 巡检范围（7 类任务）

**无新增功能、无新增模式、无破坏性接口变更**：工具 7、模式 102（audit 25 / forward 23 / workspace 5 / toolkit 15 / authoring 4 / bridge 6 / decompile 24）、配置 37、section order 115–121 全部不变；错误码只沿用不新增，参数名不变。

| 类 | 内容 |
| --- | --- |
| 依赖与 SDK 兼容 | 对齐 `@deepseek-ai/dsh-tools` 0.1.0-rc.8 的 `register(definition)` 单参签名 |
| 全模块回归 | `npm test` 15 套件 + 新增 `regressions-v100` 24 项 |
| 稳定性与资源运维 | 暂存目录失败路径泄漏、扫描截断静默、映射缓存清空 |
| 版本适配 | JEI/EMI 的 `ResourceLocation` 阈值、作者模式与 forward 的数据包目录阈值统一 |
| 架构与配置 | 死代码归零（`--noUnusedLocals --noUnusedParameters`）、`scripts` 补两个单套件入口 |
| 规则库 / 模板 / 文档 | bytecode-rules 规则 export → import round trip |
| UX | `outputFormat:"jar"` 的可用后端与错误文案 |

## 3. 修复清单（13 项，按严重度）

| 级别 | 缺陷 | 影响 | 修复 |
| --- | --- | --- | --- |
| 高 | Vineflower + `outputFormat:"jar"` 从未成功 | `ensureDir` 把 jar 路径建成**目录**，Vineflower 抛 `IllegalStateException: Trying to save … as a file but there's a directory there already` | 新增 `prepareJarTarget()`：只建父目录，目标为空目录则清掉、非空目录报 `E_BAD_ARGUMENT` |
| 高 | CFR / Procyon + `outputFormat:"jar"` 从未成功且报错误导 | 两个后端只写源码目录，旧逻辑先解压再 `rm` 暂存目录，`measureOutput` 看不到文件，恒报 `E_DECOMPILE_FAILED "reported success but produced no files"` | 在启动后端**之前**拒绝：`E_BAD_ARGUMENT` + hint 指向 vineflower/fernflower |
| 高 | `bytecode-rules` 导出的规则文件无法导入 | 基线规则里的裸 `ldc` 步骤过不了 `parseStep` 校验，export → import 必报 `RULES_PROBLEM` | 校验器只对裸 `invoke` 记 problem；`ldc` / `branch` / `new` 视为合法 |
| 高 | `jei`/`emi` 模板在 1.20.1 / 1.20.4 生成不可编译代码 | 模板恒用 `ResourceLocation.fromNamespaceAndPath(...)`（1.20.5 才有） | 新增 `resourceLocationExpr(mcVersion, ns, path)`，按 1.20.5 阈值在构造器与工厂之间切换 |
| 中 | `ctx.tools.register(tool, {})` 与 rc.8 签名不符 | rc.8 的 `register(definition)` 只接受一个参数，7 个工具都多传了一个 `{}` | `src/index.ts` 7 处改为 `register(tool)` |
| 中 | 反编译暂存目录在失败路径泄漏 | `${outputDir}.work-<pid>` 只在成功末尾清理，超时 / 取消 / 后端非零退出都会留下目录 | 主体包进 `try/finally` |
| 中 | 扫描被 `maxClasses`/`maxClassBytes` 截断却静默 | 结论可能只覆盖半个 jar | `classesSkipped` 累加 + 全模式统一 `SCAN_TRUNCATED` 告警 |
| 中 | `build-matrix` 的 NeoForge 版本是三元链 | 未列出的 MC 版本静默套用最新 loader / 插件版本 | 改显式表 `NEOFORGE_PLUGIN`/`NEOFORGE_LOADER` + `isNeoForgePinned`，未 pin 报 `MATRIX_UNPINNED_LOADER` |
| 中 | 作者模式与 forward 的数据包目录阈值分叉 | 同一 target 两个模块给出不同路径 | 统一为 1.21（`usesSingularDataFolders` + `dataFolder`），recipe JSON 形状变化的文案保留「1.20.5+」 |
| 中 | `src/core/mappings.ts` 两处裸 `JSON.parse` | 代理或门户页返回 HTML 时抛裸 `SyntaxError`，顶层降级成 `E_INTERNAL` | 统一走 `parseJsonFile()`，报 `E_MAPPINGS_INVALID` + 清缓存 hint |
| 低 | jar 路径上是目录时文案误导 | 一律报 `Output jar already exists` | 区分空目录（清掉重写）/ 非空目录（`E_OUTPUT_EXISTS` + 条目数） |
| 低 | 49 处未使用局部变量 / 参数 / 导入 | 死代码掩盖真实信号 | `--noUnusedLocals --noUnusedParameters` 归零；共享位别名（`ACC_SUPER/ACC_BRIDGE/ACC_STRICT`）保留并加注释 |
| 低 | `scripts` 缺 `features-v10` 单独入口 | 无法单跑该套件 | 补 `features-v10` 与 `regressions-v100` 两个入口 |

## 4. 新增回归（`test/regressions-v100.mjs`，24 项）

bytecode 规则 round trip、semantic 规则 round trip、`SCAN_TRUNCATED` 告警与不告警两侧、`resourceLocationExpr` 四版本 + `mcVersionAtLeast`、数据包目录阈值（含 recipe 片段路径）、JEI 在 `forge 1.20.1` 落构造器、`build-matrix` 的 1.21.11 平台用 `21.11.30` 且不报 `MATRIX_UNPINNED_LOADER`。

## 5. 全量结果

```
smoke 37 | features 92 | advanced 70 | v4 42 | v5 48 | v6 28
| v7 32 | v8 29 | v9 41 | v10 31 | v11 41 | v12 50
| regressions-v100 24 | maintenance 24 | load 25
= 614 passed, 0 failed   （15 套件）
```

`tsc -p tsconfig.json --noEmit` → exit 0。

**手工探针（不进 CI）**：`outputFormat:"jar"` 对 vineflower 成功、对 CFR 报 `E_BAD_ARGUMENT`；损坏 jar 无 `.work-*` 残留；1200 类大 jar（984669B）的 4 个模式 + 解压 + 无残留；空 jar / 非 zip / 缺失 / 目录四种异常输入均为结构化错误。

## 6. 已知边界

- `outputFormat:"jar"` 只由 Vineflower / Fernflower 提供。
- 批处理队列重启后不会自己续跑（runner 在内存里）—— 这一条在 v1.1.0 仍未解决，见交接第 5 节第 5 项。
- 合规日志只记反编译，且不轮转（v1.1.0 补 `auditLogMaxMb` 轮转）。
- `vendor/` 四个反编译器 jar 无 MANIFEST 版本信息（运行期自报 CFR 0.152、Vineflower 1.12.0），**版本不可审计** —— 已记入下次维护重点（v1.1.0 用 `vendor/manifest.json` + sha256 解决版本与完整性两项）。
