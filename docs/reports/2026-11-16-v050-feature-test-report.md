# v0.5.0 功能测试报告

日期：2026-11-16（Asia/Shanghai）
插件版本：0.5.0 ｜ 工具：`decompile_mc_mod_jar` ｜ 模式数：24 ｜ 检查总数：326

> 合规前提：本插件仅用于分析**自己拥有版权**、或**作者明确授权 / 许可证允许**的模组 jar。
> 本报告的测试对象全部是测试脚本用 `javac`/`jar` 现造的 fixture，不含任何第三方模组产物。

## 1. 需求对照（10 项）

| # | 需求 | 实现 | 入口 | 自动化断言 | 结果 |
| --- | --- | --- | --- | --- | --- |
| 1 | Mixin 专项解析：注入点 / 目标类 / Hook 方法 / 关系清单 | `mixin-analysis.ts`（mixins.json + 注解，`@At` 还原） | `mode="mixin"` | 6 | ✅ |
| 2 | 原始字节码预览（反编译失败时分析类） | `bytecode.ts`（零依赖反汇编器） | `mode="bytecode"` | 4 | ✅ |
| 3 | 批量提取硬编码字符串并导出清单 | `strings.ts`（去重、计数、过滤） | `mode="strings"` | 4 | ✅ |
| 4 | 风险代码扫描（命令/IO/网络/反射/native） | `risks.ts`（规则表 + 严重度） | `mode="risks"` | 6 | ✅ |
| 5 | Jar 数字签名校验与证书信息 | `signature.ts`（MANIFEST 分节摘要 + keytool） | `mode="signature"` | 4 | ✅ |
| 6 | 反编译后自动生成 Gradle 工程 | `gradle.ts`（5 个文件，可导入 IDEA） | `decompile` 自动 / `mode="gradle"` | 4 | ✅ |
| 7 | 类引用关系 Mermaid 图 | `graph.ts`（继承/实现/调用/构造） | `mode="graph"` | 4 | ✅ |
| 8 | 资源限制配置（内存/单文件/并发） | `maxHeapMb`、`maxEntryMb`、`maxJarMb`、`maxConcurrentTasks` | 配置 + 参数 | 2 | ✅ |
| 9 | 自定义过滤黑名单 | `filters.ts`（glob）+ `exclude` 参数与 `excludePatterns` 配置 | 所有分析/反编译 | 4 | ✅ |
| 10 | 自动提取 changelog（无则用 diff 生成） | `changelog.ts`（jar 内文件 → 旧 jar 结构 diff） | `mode="changelog"` | 4 | ✅ |

## 2. 测试结果

| 套件 | 检查数 | 结果 | 覆盖 |
| --- | --- | --- | --- |
| `smoke.mjs` | 37 | 37 passed | 端到端（真跑 Vineflower）、参数闸门、错误码 |
| `features.mjs` | 92 | 92 passed | Quilt、structure、映射解析、改名、search |
| `features-advanced.mjs` | 70 | 70 passed | 预检、资源、四后端、缓存、diff、预览、批处理、审计 |
| `features-v4.mjs` | 42 | 42 passed | 加密拦截、依赖、UML、元数据、打包、历史、精简 |
| `features-v5.mjs` | 48 | 48 passed | 本次新增 8 模式 + 黑名单 + Gradle + 缓存 key |
| `maintenance.mjs` | 16 | 16 passed | 边界 jar、诊断 hint、缓存清理 |
| `load.mjs` | 21 | 21 passed | Cordis 加载契约（mock ctx） |
| **合计** | **326** | **326 passed / 0 failed** | |

构建：`tsc -p tsconfig.json` exit 0（strict + NodeNext）。

### 测试 fixture（全部运行时生成，不入库）

| fixture | 构造方式 | 用途 |
| --- | --- | --- |
| `demo-fabric.jar` / `demo-forge.jar` / `demo-quilt.jar` | `test/build-fixtures.mjs`（javac + jar） | 三加载器基础能力 |
| 深 mixin jar | `features-v5.mjs` 内联 Java（`@Inject`/`@At`/`@Redirect`/`@Overwrite`） | mixin 解析 |
| risky jar | 内联 Java（`Runtime.exec`/`FileInputStream`/`URL`/`Class.forName`/`System.load`） | 风险扫描 |
| signed-tampered jar | 手工写 `MANIFEST.MF` + `*.SF` 后再改条目 | 篡改检测 |
| changelog jar | 内联 `CHANGELOG.md` | changelog 提取 |

## 3. 活体验证（真实 DSH 会话，热重载后）

| 调用 | 输出摘要 |
| --- | --- |
| `mode="mixin"`（demo-fabric） | `Mixin analysis 1 config(s), 1 class(es), 0 hook(s) on 1 target(s)`；写出 `mixin-report.md` |
| `mode="risks"`（demo-fabric） | `Risks 0 finding(s) in 3 class(es), highest: none` |
| `mode="bytecode"`（`className=DemoMod`） | `4 method(s), 4 with code`，正文含 `aload_0`、`invokespecial #1 // Method java.lang.Object.<init>`、`ldc #18 // String "init"` |
| `mode="graph"` | `3 class(es), 0 edge(s), 2 package(s)`，写出 `.mmd` + `.md` |
| `mode="decompile"`（缓存命中） | `Cache hit 2a9c17b2…`、`Gradle … 0 file(s) written, 5 kept`、`3 files, 1.4 KB, 0.0s` |

关键回归：**缓存命中也补写 Gradle**（上表最后一行），这是本轮修掉的真实缺陷。

## 4. 本轮修复的 3 个缺陷

1. 缓存 key 不含 `exclude`，且命中分支早于黑名单过滤与 Gradle 生成 → 第二次调用既无警告也无工程。修复：`exclude` 参与 key；Gradle 抽成 `generateGradleIfEnabled()`，两条路径都调用。
2. `only` 全被黑名单命中时仍把 `only` 置空传给后端（等于反编译整包）。修复：直接返回 0 文件报告 + `cache.reason='blacklist-filtered'`。
3. `maxEntryMb` 未进入解析链路。修复：`strings`/`risks`/`graph`/`mixin` 统一用 `maxEntryBytes`，超限条目计入 warnings。

## 5. 已知限制（诚实清单）

1. **不用 ASM**：自写反汇编器不输出 `StackMapTable`、不重排常量池、不还原局部变量名表；输出形态对齐 `javap -c`。
2. **签名只做摘要校验**：能发现改条目/改 manifest；不做完整 PKCS#7 验签，证书依赖本机 `keytool`。
3. **Gradle 是脚手架**：不含 ForgeGradle/Loom 版本锁定，首次构建前需按 README 给坐标补全。
4. **`@At` 嵌套注解**只保留外层注入点与字段名（classfile 把注解拍平成字符串数组）。
5. **`exclude` 只影响本工具行为**：不改 jar、不影响 `inspect` 的元数据读取。
6. **`maxConcurrentTasks` 是进程内闸门**：批量队列并发另由 `batchConcurrency` 控制。
7. `history` 模式自身不写历史（避免刷屏）。

## 6. 复现方式

```bash
cd D:/works/dsh-mc-decompiler
npm install                     # 仅构建期需要
npm test                        # 326 checks
# 或分套件
node test/features-v5.mjs       # 48 checks
```
