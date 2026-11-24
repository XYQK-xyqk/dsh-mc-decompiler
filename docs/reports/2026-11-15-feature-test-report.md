# 功能测试报告 — dsh-mc-decompiler v0.3.0

- 日期：2026-11-15（Asia/Shanghai）
- 对象：`D:\works\dsh-mc-decompiler`，版本 `0.3.0`
- 工具：`decompile_mc_mod_jar`（DSH / Cordis 工具插件）
- 结论：**10 项新增功能全部落地，236 项自动检查全绿，tsc 无错误；已热重载并在真实 DSH 会话中活体验证**

> 合规声明：本报告中的所有被测 jar 均为自建 fixture（`test/fixtures/*.jar`）或明确开源许可的模组
> （MIT / The Unlicense）。反编译产物仅用于本地测试，测试结束后删除，未分发。

## 一、测试环境

| 项 | 值 |
| --- | --- |
| 操作系统 | Windows（MSYS Bash） |
| Node | v26.10.0 |
| Java | 25 (2025-09-16 LTS)，`javap` 可用 |
| TypeScript | 5.7.3（包内 devDependency，交付前移出） |
| 反编译器 | Vineflower 1.12.0 / Fernflower 2.5.0.Final / CFR 0.152 / Procyon 0.6.0（均在 `vendor/`） |
| 插件宿主 | DSH desktop profile，symlink 安装 `include:dsh-mc-decompiler` |

## 二、10 项功能对照

| # | 需求 | 实现 | 验证方式 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | Jar 预检扫描（混淆/损坏/MC 版本/预检报告） | `mode: "preflight"` + `core/preflight.ts` | `features-advanced` [1] 10 checks；活体返回 `zip=ok, 3 classes, loader=fabric, obfuscation: clean, Java 17, MC 1.20` | ✅ |
| 2 | 多文件批量队列，支持暂停/取消 | `mode: "batch" / "batch-status" / "batch-control"` + `core/batch.ts` | `features-advanced` [8] 11 checks（2 job 全 done、暂停、取消、按 id 查询） | ✅ |
| 3 | CFR / Fernflower / Procyon 切换 | `decompiler` + `decompilerPath` + `core/backends.ts` | 四后端解析 + 三家真反编译各 3 checks；`auto` 仍选 Vineflower | ✅ |
| 4 | 自动挂载原版依赖 jar | `core/vanilla.ts` + `extraLibs` 合并 | `features-advanced` [7] 3 checks（`versions/1.20.1/1.20.1.jar` 被找到；缺失只 warning） | ✅ |
| 5 | 源码 Diff 高亮 | `mode: "diff"` + `core/diff.ts` | `features-advanced` [6] 6 checks（changed≥1、hunk≥1、HTML 写出） | ✅ |
| 6 | Mojmap / Yarn 映射还原混淆名 | 既有 `mappingsSource` + v0.2 的 SRG 组合；本版接进新流程 | `features` [3][4] 既有 92 checks 仍全绿 | ✅ |
| 7 | 单独提取 json/lang/模型资源 | `mode: "resources"` + `core/resources.ts` | `features-advanced` [2] 4 checks（listOnly 不写盘、json 计数、解包到 `assets/.../lang/en_us.json`） | ✅ |
| 8 | 任务缓存 + 定时清理 | `core/task-cache.ts`，`taskCacheMaxAgeDays`/`taskCacheMaxMb` | `features-advanced` [5] 7 checks（miss→hit、命中 0 ms、force 绕过、prune 保留新条目） | ✅ |
| 9 | 内置源码在线预览 + Java 高亮 | `mode: "preview"` + `core/preview.ts` | `features-advanced` [6] 5 checks（自包含 HTML、`class="k"`、字符串不误伤、空输入 `E_PREVIEW_EMPTY`） | ✅ |
| 10 | 版权合规确认 + 操作日志 | 必填 `iOwnTheRights` + `core/audit.ts` JSONL + 报告 `compliance` 段 | `features-advanced` [9] 5 checks（JSONL 条目、sha256 64 位、`auditSummary` 统计） | ✅ |

## 三、自动化测试

命令与结果（`npm test`，串行）：

| 套件 | checks | 结果 | 覆盖 |
| --- | --- | --- | --- |
| `test/smoke.mjs` | 37 | ✅ | 参数/版权闸门、缺 jar、Fabric/Forge inspect、decompile、错误路径 |
| `test/features.mjs` | 92 | ✅ | 映射解析、改名、搜索、渲染、占位符、SRG 成员改写、mixin 注解、owner 限定 |
| `test/features-advanced.mjs` | **70** | ✅ | 本版 10 项新功能（9 组） |
| `test/maintenance.mjs` | 16 | ✅ | 缓存清理、诊断 hint、accesswidener 兜底、大小闸门、嵌套 jar |
| `test/load.mjs` | 21 | ✅ | Cordis 模块契约、`apply()` 注册、Config 归一化、渲染 |
| **合计** | **236** | **0 failed** | — |

`./node_modules/.bin/tsc -p tsconfig.json` → exit 0，无告警。

## 四、四个反编译器的实测差异（`demo-fabric.jar`，3 个 class）

| 后端 | 产物 | 耗时 | 备注 |
| --- | --- | --- | --- |
| Vineflower 1.12.0 | 3 files | 0.5 s | 唯一支持 `only` 与完整 `extraLibs` |
| CFR 0.152 | 4 files | 0.3 s | 会把 `demo-refmap.json` 当资源一起写出；不支持 `only` |
| Fernflower 2.5.0.Final | 3 files | ~0.6 s | 输出 `<input>.jar`，插件自动解包；**忽略 `only`** |
| Procyon 0.6.0 | 3 files | ~0.6 s | 无 `only`，无额外类路径 |

三个非 Vineflower 的 jar 的 MANIFEST 没有 `Main-Class`，因此一律 `java -cp <jar> <mainClass>`；Vineflower 仍用 `-jar`。

## 五、真实 DSH 活体验证

热重载：`plugin_manager set_plugin target:"include:dsh-mc-decompiler"` 先 `enabled:false` 再 `enabled:true`，两次 `application:"applied"`。

1) `mode: "preflight"`，`test/fixtures/demo-fabric.jar`：

```
**Preflight** zip=ok, 3 classes, 5 resources, loader=fabric (high)
- obfuscation: clean (score 0.00, 3 classes sampled)
- bytecode target: Java 17
- Minecraft candidate(s): 1.20
**Compliance** policy=own-work-only, confirmed=true, audit log: ~/.dsh/logs/dsh-mc-decompiler/audit.jsonl
```

2) `mode: "decompile"` + `decompiler: "cfr"`：`**Decompiler** CFR 0.152 at …\vendor\cfr.jar`、`**Cache** miss …`、`**Output** 4 files, 1.7 KB, 0.3 s, exit 0`，warning 为「vanilla: No vanilla Minecraft jar was found」。

3) 报告渲染修复后复验：不再出现 `**Environment** *` 空行，版本不再重复（`CFR 0.152` 而非 `CFR 0.152 0.152`）。

## 六、发现并修复的问题（本版）

| # | 级别 | 问题 | 修复 |
| --- | --- | --- | --- |
| 1 | 中 | `resolveDecompiler` 收到部分配置（测试传 `{}`）时 `undefined.trim()` 崩溃 | 配置改为 `Partial<Record<…>>`，读取时 `?? ''` |
| 2 | 中 | Procyon jar 无 manifest 版本、文件名无版本 → 版本为空 | 增加 `fallbackVersion`（0.6.0 / 0.152 / 2.5.0.Final / 1.12.0） |
| 3 | 高 | 缓存命中时报告缺 `mappings` 段（丢失反混淆统计与 samples） | 把 `renamedFiles`/`rewrittenFiles`/`renameSamples` 写进缓存 meta，命中时还原 |
| 4 | 中 | 默认任务缓存目录落在会话工作目录（`.dsh-cache/tasks`） | 改为 `~/.dsh/cache/dsh-mc-decompiler/tasks` |
| 5 | 低 | 资源测试断言路径写错（`assets/demo/...`） | 修正为 `assets/demo_decompiler_fixture/...` |
| 6 | 低 | 预检/无环境时渲染出 `**Environment** *`；后端版本重复 | `describeBackend()` + 空环境跳过 |

## 七、已知限制（诚实清单）

1. **没有模态弹窗**：DSH 工具 API 不提供 UI 弹窗。合规"确认"= 必填 `iOwnTheRights` + JSONL 审计 + 报告 `compliance` 段；这是可留痕的闸门，不是弹窗。
2. **原版 jar 自动下载默认关闭**：`downloadVanillaJar: true` 目前只提示；原版 jar 体积大且版权敏感，建议自行放入 `.minecraft/versions` 或 `extraLibs`。
3. **`only` 只有 Vineflower 支持**：Fernflower/CFR/Procyon 会反编译整个 jar。
4. **diff/preview 只处理 `.java`**：资源差异请先 `mode:"resources"` 再比较。
5. **批量队列在插件进程内推进**：进程重启后未完成 job 会被标 failed 并暂停，不会假装继续。
6. **加固/商业混淆不破解**：预检会报 `protected` 并给 `COMMERCIAL_PROTECTION` 风险，仅此而已。
7. **26.1+ 官方映射停发**（沿用 v0.2 结论）：`mojang` 不可用，`srg` 仍可用但成员名只能是 SRG 名，建议 `yarn` 或本地 `mappingsPath`。

## 八、下一步建议

1. 给批量队列加持久化 worker 进程（当前进程内），支持 DSH 重启后续跑。
2. 预检增加"类引用缺失统计"（依赖原版 jar 的缺口数量），为 `autoMountVanilla` 提供更准确的建议。
3. diff 支持目录级资源对比（json/lang），与 `mode:"resources"` 打通。
4. 在真实大型模组（>2000 类）上补一次性能基线，写进维护清单。
