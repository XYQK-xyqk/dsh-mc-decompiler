# 测试报告 · v0.11.0（深挖十六模式 + 第 7 个工具）

## 1. 环境

| 项 | 值 |
| --- | --- |
| 版本 | 0.11.0（`package.json` + `lib/` 同步） |
| Node / TypeScript | v26.10.0 / 5.7.3 |
| 测试入口 | `test/features-v11.mjs`（新）、`npm test`（13 套件） |
| 夹具 | `test/fixtures/demo-deep.jar`（本轮新增，自研）：`com.example.demo.deep.Secrets`，`decode` 用 `StringBuilder` 逐字符 +1、`bootstrap` 调用它、`runDangerous` 调 `Runtime.exec` |

> 追溯说明：本报告依据 `CHANGELOG.md` 的 `[0.11.0]` 段与 `docs/maintenance/2026-11-20-v0110.md` 整理，撰写于仓库 v1.1.0 时期；数值为当时记录值。
>
> 复核（2026-11-28）：该版本早于 git 首次纳管，**无法重跑**；已对齐 CHANGELOG 的 540 checks 分解式（13 套件）与 `features-v11` 41 项、`load` 25 项（0.10.0 的 24 → 25）的变化，无出入。

## 2. 需求 → 模式 对照

模式数 70 → 86。第 14–16 项是**跨会话项目记忆与失败归因**，塞进任何既有工具都会破坏「模块独立」，因此单独成第 7 个工具 `mc_mod_workspace`，并新增第 7 个开关 `enableWorkspace` 与 system prompt section（order **121**）；其余六个工具的开关与 order 不变。分工具：audit 13 → 19、forward 10 → 15、bridge 4 → 6、workspace 新增 3。

| # | 需求 | 工具 · 模式 | 检查点 |
| --- | --- | --- | --- |
| 1 | 跨方法跨类数据流 | `audit` · `dataflow` | Mermaid `flowchart LR` + 边表；未建模 opcode / 条件分支一律清栈并 `gaps += 1`（`DATAFLOW_GAPS`） |
| 2 | 混淆流水线 + 加固评分 | `audit` · `obfuscation-pipeline` | 8 类层逐层拆解；加权和截到 100 后分 `light/moderate/heavy/hardened` |
| 3 | Mixin 完整调用链路 | `audit` · `mixin-trace` | 四泳道图：原版目标 → 注入 → mod 逻辑 → 出 jar 调用 |
| 4 | 轻量字节码解释器 | `audit` · `interpret` | 恢复出明文；建模不了报 `INTERPRET_UNSUPPORTED`；强保护只标 `INTERPRET_STRONG_PROTECTION` |
| 5 | 完整包类架构图 | `audit` · `arch-map` | 多层级嵌套 `subgraph`、入口点、孤立包、最重边 |
| 6 | 语义级漏洞模式 | `audit` · `semantic-rules` | 先给每个方法算事实（引用清单 / 字面量 / 分支数 / 污点），再让规则匹配事实（`requires`/`any`/`forbids`/`sequence`/`minBranches`/`tainted`/`minLiterals`）；规则可导出 |
| 7 | 多加载器 Wrapper | `forward` · `platform-wrapper` | `IPlatform` seam + 每 loader 实现 + `META-INF/services/<FQCN>` + `docs/PLATFORM.md`；`Platform.override()` 留给单测 |
| 8 | 迁移语义修复 | `forward` · `semantic-migrate` | 知识库命中的 before→after / 原因 / 方案；**finding 最高只到 warning**，真实严重度留在「Changes by rule」表 |
| 9 | 多分支边界 JUnit | `forward` · `branch-tests` | 边界来自 `bound-1`/`bound`/`bound+1`、`switch` 各臂、null 检查、`equals` 反例；断言用 `assertDoesNotThrow`，期望值留 TODO |
| 10 | 开发期性能静态扫描 | `forward` · `perf-scan` | 8 条规则 + 0–100 分与 A–F |
| 11 | 资源打包优化 | `forward` · `pack-optimize` | PNG 无损 re-deflate、重复资源、缺失/孤立模型、未引用贴图、体积计划 |
| 12 | 授权源码提炼 | `bridge` · `extract-logic` | 只整类复制、产物带强版权头、`TEMPLATE.md` |
| 13 | 语义级代码比对 | `bridge` · `semantic-diff` | identical / rewrite / modified / logic-changed 分档 + 兼容性判定 |
| 14 | 多 Workspace 持久化 | `workspace` · `workspace` | 9 个 action；`index.json` + 按 slug 的报告/草稿目录；**不复制源码** |
| 15 | 上下文感知交互 | `workspace` · `context` | 记住的 loader / MC 版本 / 目标 + `arguments.{forward,audit,toolkit,bridge}` + `readyCalls` |
| 16 | 错误根因推理链 | `workspace` · `explain` | 14 条知识库匹配 → 观察 / 假设 / 怎么验 / 怎么修 + 符号定位；未命中给通用三段排查 |

## 3. 覆盖矩阵

`test/features-v11.mjs` 41 checks；`test/load.mjs` 与 `test/features-v7.mjs` 的计数断言按 **7 工具 / 7 section / 14 effect** 更新，并新增 `enableWorkspace:false` → 6 工具；`features-v9` / `features-v10` 的模式数断言更新为 19 / 15 / 6。

| 组 | 覆盖 |
| --- | --- |
| 深度六模式 | 六个模式各跑一次 `demo-deep.jar`，断言报告形状与 finding 前缀 |
| 工程化六模式 | 六个模式各跑一次临时工程（`mkdtemp`），断言生成物路径与 dry-run 语义 |
| workspace 三模式 | `MC_WORKSPACE_HOME` 指向临时目录后跑 workspace / context / explain |
| wiring | 7 工具、7 section、14 effect、`enableWorkspace` 开关两侧 |

## 4. 首跑踩坑（复现时注意）

1. **`StringBuilder.append` 必须原地改写 receiver**：真实字节码是 `aload_1; invokevirtual append; pop`；shim 若返回新对象，局部变量仍指向原 builder，每次 append 都丢——表现为 `interpret` 一直「成功但返回空串」。`(C)` 参数还要按 `String.fromCharCode` 转，不能当数字拼。
2. **`writeGenerated` 的 `skipped` 同时表示 dry-run 与「文件已存在」**：`platform.ts` / `branchtests.ts` 据此一路报 `PLATFORM_FILE_EXISTS` / `BRANCH_FILE_EXISTS` 且永远报不出「已生成」。改为写前 `pathExists` 判定，dry-run 的 `skipped` 计入「计划内文件」。
3. **`packing.ts` 三处路径口径不一致**：`files` 相对 `src/main/resources`（带 `assets/` 前缀）、`modelFiles` 的键带 `models/` 而 `collectReferences` 不带、`LOCAL_MODEL` 正则不认 `demo:block/ore` 的冒号（只捕到 `demo`）——三者叠加让**「模型缺失 / 孤立模型 / 贴图未引用」三项全部静默失效**。
4. **`branchtests.ts` 用了 `javaSourcePath`**（固定拼 `src/main/java`），测试文件被写到 `src/test/java/src/main/java/...`。
5. **`semanticdiff.ts` 的 `counts.identical` 用「总数 − 变更 − 新增」反算**，而变更里含删除项，于是出现 `identical: -1`；改为比较时直接累加。
6. **`explain.ts` 的类名正则 `[\w/$]+\.[\w$<>]+` 在第一个点就满足**：`net.minecraft.world.item.ItemStack.getOrCreateTag` 只捕到 `net.minecraft`。改为 `([\w/$]+(?:\.[\w$]+)+)`。
7. `pruneCache` 在 `maxBytes` 小于单个文件时会清空整个缓存；改为**永远保留 mtime 最新的那一项**。
8. `detectFlavor` 只认 `META-INF/*.mods.toml` / `fabric.mod.json`，纯 Gradle 工程被读成 `loader: null`；补 build 脚本回退（`net.neoforged`/`neoForge` → neoforge，`net.minecraftforge` → forge，`fabric-loom`/`fabric-loader` → fabric，`quilt-loom` → quilt）。

## 5. 全量结果

```
smoke 37 | features 92 | advanced 70 | v4 42 | v5 48 | v6 28
| v7 32 | v8 29 | v9 41 | v10 31 | v11 41 | maintenance 24 | load 25
= 540 passed, 0 failed   （13 套件，features-v11 为新增）
```

`tsc -p tsconfig.json --noEmit` → exit 0。

## 6. 已知未覆盖

- `dataflow` / `interpret` 共用一个迷你解释器：`athrow` / `monitorenter` / 任何未支持 opcode 立即返回 `unsupported`，**宁拒不猜**；AES/RC4 逐类加密的 jar 本就不在静态恢复范围。
- `obfuscation-pipeline` 的分数是启发式加权，用来横向比较「谁更难」，不是可复现的破解成本。
- `mixin-trace` 的 vanilla 侧只做标签；`arch-map` 按包名分组而非声明模块。
- `platform-wrapper` 只写 seam 不写注册表 / 网络，loader 插件版本是占位符；`semantic-migrate` 只报告不重写，知识库止于 1.21.1；`branch-tests` 的期望值是 TODO；`perf-scan` 是行级扫描（同名 POJO 方法也会算 hot）；`pack-optimize` 只做无损 re-deflate。
- `extract-logic` 只整类复制、不 deobfuscate（要先跑 `cleanup`）；`semantic-diff` 比形状不比语义。
- `mc_mod_workspace` 只存路径 / 名称 / 笔记，不复制源码；`explain` 未命中时给通用排查，不编造原因。
- 六个工程化模式都没有在真实 Gradle 工程里跑过（本插件不执行 Gradle）。
