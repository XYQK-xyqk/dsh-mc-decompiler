# 测试报告 · v0.12.0（深度静态分析 + 大型工程化 + 双向联动）

## 1. 环境

| 项 | 值 |
| --- | --- |
| 版本 | 0.12.0（`package.json` + `lib/` 同步） |
| Node / TypeScript | v26.10.0 / 5.7.3 |
| 测试入口 | `test/features-v12.mjs`（新，7 段 50 checks）、`npm test`（14 套件） |
| 夹具 | `demo-deep.jar`（v0.11.0 引入，本轮扩建）、`demo-mixins*.jar`；工程化八个模式用 `mkdtemp` 现造临时工程 |
| **环境限制** | 本轮测试跑在**受限沙箱**里：`spawnSync('java')` 为 `EPERM`，凡依赖 java 子进程的套件跑不了（详见 §5） |

> 追溯说明：本报告依据 `CHANGELOG.md` 的 `[0.12.0]` 段与 `docs/maintenance/2026-11-20-v0120.md` 整理，撰写于仓库 v1.1.0 时期；数值为当时记录值。
>
> 复核（2026-11-28）：该版本早于 git 首次纳管，**无法重跑**；已对齐 CHANGELOG 的「本机可跑部分」清单（v6–v12 + load）与 590 = 540 + 50 的推算，并核对 242 与 277 的差额来源（见 §5），无出入。

## 2. 需求 → 模式 对照

模式数 86 → 102（audit 19 → 25、forward 15 → 23、workspace 3 → 5）。16 项按「输入是什么」落到三个已有工具：**jar → `mc_mod_audit`**、**工程目录 → `mc_mod_forward`**、**分析状态 → `mc_mod_workspace`**。没有新增工具、没有新增 section（order 115–121 不变）；新增两个**分组开关** `enableDeepAnalysis`（管 audit 的 6 个深度模式）与 `enableEngineering`（管 forward 的 8 个工程化模式），都是二级闸门——关掉时只有对应分组抛 `E_DEEP_ANALYSIS_DISABLED` / `E_ENGINEERING_DISABLED`。

| # | 需求 | 工具 · 模式 | 检查点 |
| --- | --- | --- | --- |
| 1 | 污点传播分析 | `audit` · `taint-flow` | 污点 Mermaid 链路、泄点表、`TAINT_GAPS` 与 `validated` 计数、`checkpoint`/`resume` round-trip |
| 2 | 控制流平坦化还原 | `audit` · `flatten-recover` | dispatcher 状态表 + 还原出的 case 顺序；VM 派发只给 `FLATTEN_UNSUPPORTED` |
| 3 | 分支可达性 & 死代码 | `audit` · `reachability` | 不可达块、opaque predicate、无出口循环、未引用 private 方法 + 最差方法 CFG |
| 4 | 跨库实现关系图谱 | `audit` · `impl-graph` | jar / 外部两段 subgraph、`IMPL_MISSING_METHOD`、孤儿接口 |
| 5 | 字节码序列 DSL | `audit` · `bytecode-rules` | 多步序列命中（带行号）、4 条基线规则、export 出的模板可被 import 回来 |
| 6 | 统一加密常量识别 | `audit` · `encrypted-constants` | 数组拆分 / 异或 / Base64 字面量与分段拼接的还原；运行时算出的键报 `ENC_UNRESOLVED` |
| 7 | 多版本多加载器矩阵 | `forward` · `build-matrix` | `settings.gradle.kts` + 根 / common / 每平台 `build.gradle.kts`；平台依赖图 |
| 8 | CI 流水线生成 | `forward` · `ci-pipeline` | `.github/workflows/build.yml` 或 `.gitlab-ci.yml`（矩阵 + 缓存 + 单测 + 产物） |
| 9 | SemVer 辅助 | `forward` · `semver` | 版本声明交叉校验、改动足迹、推荐 bump 与证据 |
| 10 | 单体拆子模块 | `forward` · `split-modules` | 分组表 + `settings.gradle.kts` + `modules/<name>/build.gradle.kts` + 依赖图与搬迁顺序 |
| 11 | 对外 API 兼容 | `forward` · `api-compat` | 七类破坏清单 + `build/reports/api-compat.md` |
| 12 | Javadoc → MkDocs | `forward` · `mkdocs` | `mkdocs.yml`（Material）+ 每类型一页 + 按包 nav + 缺注释清单 |
| 13 | 发现 → 重构补丁 | `forward` · `refactor-patch` | `docs/refactor-plan.md` + **只插注释**的 `patches/refactor-suggestions.patch` |
| 14 | 跨平台静态预检 | `forward` · `cross-platform-precheck` | 10 条规则的逐 target 风险矩阵 |
| 15 | 长任务断点续跑 | `workspace` · `checkpoint` | `list` / `show`（含 resume 提示）/ `clear`；`mode+target` 复用条件 |
| 16 | 报告三层导出 | `workspace` · `reports` + 全工具 `reportTier` | `summary`/`detailed`/`raw` 裁剪与全量计数；`export` 落三份文件；非报告 JSON 报 `REPORT_NOT_A_REPORT` |

新增共享基建：`src/audit/deep/ir.ts`（六个深度模式共用的指令视图）、`src/forward/engineering/apisurface.ts`（api-compat / semver / mkdocs 共用）、`src/common/tiers.ts`（三层导出）、`src/core/checkpoint.ts`（断点状态）。

## 3. 覆盖矩阵

`test/features-v12.mjs` 50 checks，7 段：

| 段 | 覆盖 |
| --- | --- |
| 模式面 | 三工具模式数 25 / 23 / 5 |
| 开关 | 两个分组开关两侧 + 错误码优先级 |
| tiers | 三层导出裁剪与全量计数一致 |
| checkpoint | 断点续跑 round-trip、`mode+target` 复用条件 |
| 深度六模式 | 六个模式各跑 `demo-deep.jar` |
| 工程化八模式 | 八个模式各跑临时工程（`mkdtemp`），默认 `dryRun` 不落盘 |
| workspace | 两个新模式的 list / show / clear / export |

## 4. 首跑踩坑（复现时注意）

1. **`finishEngineering` 从不调用 `finishReport`**：8 个工程化模式的报告恒为 `ok: true`、errors/warnings/infos 恒 0，破坏清单永远「干净」——最危险的一类 BUG，测试必须断言 errors 字段本身而不是只断言「跑通」。改为 `applyReportTier(finishReport(report), tier)`。
2. **`refactor-patch` 定位不到任何源文件**：路径按 `/[./]/` 切分时 `.java` 的点号也被当分隔符，最后一段变成 `"java"`，所有 finding 都算「需手工映射」，补丁为空。改为按路径分隔符切分后去掉扩展名。
3. **`reports export` 对任意 JSON 都「导出成功」**：加报告形状校验，非报告 JSON 报 `REPORT_NOT_A_REPORT` 并在 `data` 里给出顶层键。
4. **`spawnSync java` 在沙箱内是 `EPERM`**：`E_JAVA_MISSING` 在这种环境下是**假阴性**，不要据此改代码（v1.0.1 起在同一台机器上 `java` 已可用）。
5. 新增 audit/forward 模式的标准动作：`types.ts` 加名字与摘要 → `schema.ts` 若有新参数就三处都改 → `run.ts` 加 case → `index.ts` 描述补 BOUNDARIES → 三处计数断言一起改。

## 5. 全量结果

**当时实跑（受限沙箱，可跑的 8 个套件全绿）**：

```
v6 28 | v7 32 | v8 29 | v9 41 | v10 31 | v11 41 | v12 50 | load 25
= 277 checks, 0 failed
（维护记录 §3 写的是 242，算法为「v6–v12 求和 252 − 10 重复计」且未加 load 的 25；但这 10 项「重复计」实际不存在——各套件互不相交——逐项加总就是 252 + 25 = 277）
```

**未跑**：`smoke` / `features` / `features-advanced` / `v4` / `v5` / `maintenance` —— 都依赖 `spawn java`，在本轮沙箱内 `EPERM`。

**应有总数**：540（v0.11.0）+ 50（features-v12）= **590**。此推算可被下一版反证：v1.0.0 实测 614 = 590 + `regressions-v100` 的 24，两者吻合。

`tsc -p tsconfig.json --noEmit` → exit 0。

## 6. 已知未覆盖

- 深度六项全部静态：不脱壳、不做运行时调试、不执行被分析代码。
- 工程化八项的 Gradle / 加载器插件版本是占位符（`// TODO: pin`），不下载也不执行 Gradle，生成物没在真实 Gradle 里跑过。
- `api-compat` 的旧树必须是源码目录，重命名算「删除 + 新增」。
- `taint-flow` 用固定 source / sink / sanitizer 表 + 每条方法线性遍历，自定义包装要退回 `bytecode-rules`。
- `flatten-recover` 只读局部变量派发，VM 解释器报 `unsupported` 且不解包。
- `reachability` 把未建模 opcode 当作 fall-through，被判死的块只是「在该模型下死」。
- `encrypted-constants` 只解指令流里可见的常量，运行时算出的键停止恢复并列为 unresolved。
