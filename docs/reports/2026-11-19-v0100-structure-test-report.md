# 测试报告 · v0.10.0（结构分析八模式）

## 1. 环境

| 项 | 值 |
| --- | --- |
| 版本 | 0.10.0（`package.json` + `lib/` 同步） |
| Node / TypeScript | v26.10.0 / 5.7.3 |
| 测试入口 | `test/features-v10.mjs`（新）、`npm test`（12 套件） |
| 夹具 | `test/fixtures/demo-mixins.jar`、`demo-mixins-b.jar`（本轮新增：10 个 stub 注解 + 4 个 mixin 类，两 jar 类名相同以便测碰撞）；`demo-forge.jar` 等既有夹具 |

> 追溯说明：本报告依据 `CHANGELOG.md` 的 `[0.10.0]` 段与 `docs/maintenance/2026-11-19-v0100.md` 整理，撰写于仓库 v1.1.0 时期；下列数值为**当时记录值**，不是撰写时实测。
>
> 复核（2026-11-28）：该版本早于 git 首次纳管（历史起点是 v1.0.1 快照），**无法重跑**；已逐项对齐 CHANGELOG 的 498 checks 分解式与 31 项新增分布（audit 17 / forward 6 / bridge 4 / wiring 4），无出入。

## 2. 需求 → 模式 对照

模式数 62 → 70：`mc_mod_audit` 8 → 13、`mc_mod_forward` 8 → 10、`mc_mod_bridge` 3 → 4。工具数仍为 6，未新增开关、未新增 system prompt section（order 仍 115–120）。

| # | 需求 | 工具 · 模式 | 检查点 |
| --- | --- | --- | --- |
| 1 | 反编译 CFG 可视化 | `audit` · `cfg` | Mermaid `flowchart` + 基本块表 + 边表；四类边（分支 / goto / fall-through / catch）；圈复杂度 `E − N + 2`；同类多方法用 `subgraph` 并列 |
| 2 | 失败样本反向定位 | `audit` · `locate` | 候选类排行 + 命中原因；分数构成 帧命中 50 / simple name 35 / 声明了帧内方法 8 / 共享字面量每次 2（上限 3 次） |
| 3 | 常量追踪 | `audit` · `constants` | 只认 `ldc` 的 `String "…"` 与 `const_*` / `bipush` / `sipush`；落点含类 / 方法 / 偏移；未命中报 `CONSTANT_NOT_FOUND` 并说明「算出来的值不在覆盖范围」 |
| 4 | 跨模组调用链 | `audit` · `callchain` | 类级调用图 + **出界边单列**（调用目标不在本 jar）；`toClass` 时给最多 5 条最短路 |
| 5 | Mixin 冲突检测 | `audit` · `mixin-conflict` | 两段分组（先目标类#方法判 `@Overwrite`，再 目标方法 + `@At` + ordinal 判 `@Redirect`/`@Inject`）；**同 jar 降 warning、跨 jar 才是 error**；priority 离群 |
| 6 | 注册表依赖图 | `forward` · `registry-graph` | `DECLARATION` 正则先吃修饰符与类型再抓 `[A-Z][A-Z0-9_]+`；引用边来自字段声明体；Tarjan 迭代找强连通分量；缺模型用 `—` 而非 `yes` |
| 7 | 配置漂移检测 | `forward` · `config-drift` | `push/pop` 栈拼全路径（`general.maxItems`）；`.comment(…)` 挂到下一个键；与示例 TOML 比对缺键 / 旧键 / 默认值 / 范围 / 类型 |
| 8 | 多版本源码对比 | `bridge` · `version-diff` | 成员归一成 `method:name:signature` 再配对（不按位置）；同签名行为变化**不报**；兼容性判定 same / compatible / review / breaking |

## 3. 覆盖矩阵

| 组 | 检查数 | 覆盖 |
| --- | --- | --- |
| audit | 17 | 5 个新模式的正常路径 + `className` / `value` / `fromClass` 缺参错误 + `mixin-conflict` 的双 jar 对比 |
| forward | 6 | `registry-graph` 的引用边、环、孤立项；`config-drift` 的路径拼接与漂移分类 |
| bridge | 4 | `version-diff` 的 breaking / compatible 两侧、三条错误出口均带 `data` |
| wiring | 4 | 模式数 13 / 10 / 4、`enable*` 开关、section order 未变、报告 schema enum |

## 4. 首跑踩坑（复现时注意）

1. **`versiondiff.ts` 的 `MEMBER` 正则允许 `\s*` 跨行**：一条声明能从前一行空行开始匹配、把 `public` 吃进返回类型，于是**所有 public 方法都被读成 package 可见**，签名变更也只报 `info`。改为所有间隙都是 `[ \t]` 后，`resize(int)` → `resize(int,boolean)` 才正确判成 `METHOD_SIGNATURE_CHANGED`（breaking）。
2. **`registry.ts` 的 `DECLARATION` 正则跳不过泛型**（`Registration<Block> ORE_BLOCK`），引用边与环完全扫不出来；同时 `DeferredRegister.create(…, "modid")` 里的字面量 modId 不被接受，整份注册表被当成空。两处一起修。
3. **早退路径也要有 `data`**：`version-diff` 三条错误出口（缺 `sourceDir` / 某侧无源码 / 调用前已 abort）过去不带 `data`，调用方读 `data.compatibility` 会炸；现在统一填空结构。
4. **反编译产物的文本 diff 全是噪声**：所以 `version-diff` 比的是签名而不是文本 hunk，写用例时也别拿文本行数当断言。
5. 三个新模式都在入口检查 `signal.aborted` 并返回「aborted before scanning」，不要把已中止的扫描误报成 `REGISTRY_NO_ENTRIES` / `CONFIG_NO_DEFINITIONS`。

## 5. 全量结果

```
smoke 37 | features 92 | advanced 70 | v4 42 | v5 48 | v6 28
| v7 32 | v8 29 | v9 41 | v10 31 | maintenance 24 | load 24
= 498 passed, 0 failed   （12 套件，features-v10 为新增）
```

`npx tsc -p tsconfig.json --noEmit` → exit 0。

顺带解决 v0.9.1 维护记录里的遗留项⑤：`runForward` 与 `runBridge` 现在把 `context.signal` 下传进每个模式函数。

## 6. 已知未覆盖

- `cfg` / `callchain` 只读字节码：`invokedynamic` 里的 lambda 目标、反射调用、接口动态分派都不在图上。
- `locate` 拿的是**符号**匹配，不是运行时状态；栈帧里若是混淆名，只能靠 simple name 与字面量去凑。
- `mixin-conflict` 比的是**声明期**钩子：运行期才拼出来的目标、以及 refmap 重映射后的真实目标都不追（v1.1.0 才补 refmap 归一）。
- `registry-graph` 与 `config-drift` 是源码级正则 + 栈，不是 Java 解析器：跨文件的 `DeferredRegister` 传递、`for` 循环里批量 `register`、Kotlin 源码都不覆盖。
- `version-diff` 是签名级：同签名的行为变化、注解变化、包私有类内部的重排都看不到。
- 八个模式都只跑合成夹具，没有在真实模组工程上做过人工点检。
