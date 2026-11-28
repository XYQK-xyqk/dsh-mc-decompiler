# 测试报告 · v1.0.1（第二次维护巡检 + 真实开源模组回测）

## 1. 环境

| 项 | 值 |
| --- | --- |
| 版本 | 1.0.1（`package.json` + `lib/` 同步） |
| Node / TypeScript | v26.10.0 / 5.7.3 |
| 测试入口 | `test/regressions-v100.mjs`（24 → 47 checks）、`npm test`（15 套件） |
| 新增夹具 | `test/fixtures/demo-encoded.jar`（真实 base64 blob + `decode()`）、`demo-nested.jar`（只含 `inner.jar`）、`demo-deep.jar` 增 `LiteralShapes`（Integer 常量 / 长驼峰标识符 / SHA-1 摘要 / 长度守卫 / lambda） |
| 真实模组（不进 CI） | AppleSkin 47KB / Mod Menu 721KB / JEI 6.6MB / Create 19.2MB |

> 追溯说明：本报告依据 `CHANGELOG.md` 的 `[1.0.1]` 段与 `docs/maintenance/2026-11-24.md` 整理，撰写于仓库 v1.1.0 时期；数值为当时记录值。
>
> 复核（2026-11-28）：在 git 首个快照 `d6f9392`（v1.0.1）的 worktree 里重跑 `tsc` 与 15 套件，**637 / 0 完全复现**（37 + 92 + 70 + 42 + 48 + 28 + 32 + 29 + 41 + 31 + 41 + 50 + 47 + 24 + 25）。

## 2. 本轮的方法论

**无新增功能、无新增模式、无破坏性接口变更**（工具 7 / 模式 102 / 配置 37 / order 115–121 全不变）。这一轮的主要价值来自**拿真实开源模组跑**：四个真实 jar 把三个测试固件测不出的假象全部暴露了出来——自造固件「无空洞常量池、无正常文档字符串、无长度守卫」，恰好避开了下面每一类 BUG 的触发条件。

## 3. 修复清单（7 项，按严重度）

| 级别 | 缺陷 | 影响 | 修复 |
| --- | --- | --- | --- |
| 高 | 8 个深度模式（`interpret` / `semantic-rules` / `taint-flow` / `flatten-recover` / `reachability` / `bytecode-rules` / `encrypted-constants` / `dataflow`）在真实 jar 上**全部崩溃** | 报 `Cannot read properties of undefined (reading 'replace')`，任何真实模组的深挖都不可用；自造固件（无空洞常量池）永远测不出来 | `src/core/code-reader.ts` 的 `readPool` 用 `new Array(count)` 建数组，`resolvePool` 的 `.map()` **跳过空洞**，于是 `pool.utf8[i]` 是 `undefined`。改为 `new Array(count).fill(undefined)`；`src/core/bytecode.ts` 的 `constantComment` 补越界保护与逐槽 `undefined` 判断 |
| 高 | `strings` 模式把**普通代码**判成加密 | AppleSkin / Mod Menu 报 `STRINGS_ENCRYPTED`（0 个解密器却有 11 / 4 个「加密字面量」），JEI 报 8 个 `STRING_DECRYPTOR`（`unquote`、`sanitizePath`、`bytesRefToString`）。任何带长驼峰标识符或文档字符串的正常 jar 都会被误判 | 判定从「16 位字母数字就当 base64」换成 `looksEncodedBlob()`（≥20 字符、无空白、`%4==0`、大小写与数字配比、熵 ≥4）；解密器判定从「static + String→String + 类里碰过 String」换成「名字命中 `decrypt`/`decode`/`deobf`/`unxor`… 或类里真的 import 了 `javax/crypto`、`MessageDigest`、`Base64`、`BigInteger` 且方法名 ≤3 字符」；SHA/MD5 摘要单独归 `kind:"hash"`，不计入加密证据 |
| 中 | `reachability` 把**长度守卫**报成不透明谓词 | 任何 `value.length() >= 2` 这类守卫都会得到 `OPAQUE_PREDICATE`，混淆判定噪声化 | 新增 `isOpaqueBranch()`：`if_icmp*` 要求**两个**操作数都是常量（旧逻辑只看前一个），`if_acmp*` / `ifnull` / `ifnonnull` 一律不算 |
| 中 | 取消（AbortSignal）语义不一致 | 6 个深模式与 `semantic-rules` / `mixin-trace` 被取消时**返回一份看起来干净的报告**（部分类集），把「没扫完」伪装成「没发现问题」 | `src/core/errors.ts` 新增 `throwIfAborted()`，`runAudit` 入口、`withScan`、全部深模式与两个顶层模式统一抛 `E_CANCELLED`；11 个模式实测 0ms 抛错 |
| 中 | 缓存键漏掉挂载的 classpath | 自动挂载 vanilla jar 或改 `extraLibs`、`exclude` 后仍命中旧条目，拿到按另一套 classpath 反编译的结果 | `CacheKeyParts` 增 `extraLibs`，`taskCacheKey` 把它排序后进 canonical JSON |
| 中 | 只有嵌套 jar 的打包 jar（JiJ）报告 0 类且无解释 | 用户以为工具坏了（Fabric API 这类 jar 的类全在 `META-INF/jars/` 里） | `buildInspectNextSteps` 增一条：`No top-level classes: N nested jar(s) hold them (…). Extract one and run the tool on that file.` |
| 低 | `src/audit/run.ts` 的 `withScan` 里 `return noteTruncation(...)` 后还有一行 `return report` | 死代码，读起来像两条不同路径 | 合并成一行 |

## 4. 新增回归（`regressions-v100` 24 → 47，`§8` / `§9`）

| 主题 | 断言 |
| --- | --- |
| 常量池 | 数组必须稠密、class 槽必须是空串、Integer 常量按索引渲染、列表里不出现 `// undefined` |
| 字符串启发式 | 可读配置文本与 SHA-1 摘要不算加密证据；普通 String 工具方法不算解密器；真实编码 blob 仍被报出来并归类为 `base64` |
| 谓词 | 长度守卫不算不透明谓词；`reachability` 仍能给出 `REACHABILITY_CLEAN`；`isOpaqueBranch` 四条真值表 |
| JiJ | 只有嵌套 jar 的 jar 在 `nextSteps` 里得到解释 |
| 缓存与钳制 | 挂载的 classpath 进缓存键；`exclude` 仍在键内；`extraLibs` 为空与默认键一致；`threads`/`timeout`/`logLines`/缓存上限的钳制 |

## 5. 全量结果

```
smoke 37 | features 92 | advanced 70 | v4 42 | v5 48 | v6 28
| v7 32 | v8 29 | v9 41 | v10 31 | v11 41 | v12 50
| regressions-v100 47 | maintenance 24 | load 25
= 637 passed, 0 failed   （15 套件；上一轮 614）
```

**真实 jar 复测（不进 CI）**：AppleSkin / Mod Menu / JEI / Create 的**全部 audit 模式 0 崩溃**；`strings` 三个模组全判 `plaintext`，Create 的唯一命中是 `CreateBuildInfo` 的 40 位 hex（熵 3.57，归 `kind:"hash"`）。

**性能**（JEI 6.6MB / 3669 类，`threads 4`、`maxHeapMb 3072`）：冷启动写 2042 个文件 **10.7s**，同 key 命中缓存 **1.8s**（约 5.9×；剩余耗时是拷贝缓存产物而非反编译）。

## 6. 已知边界（本轮新增两条）

- **插件代码改动不经热重载**：DSH 的 HMR 只覆盖 client 插件 bundle；服务端工具模块在会话开始时就已实例化。改完 `src/` 后必须 `plugin_manager set_plugin` 把 `include:dsh-mc-decompiler` 置 false 再置 true（或重启桌面端），否则工具仍跑旧代码——本轮实测：重新 build 后活体工具的 `nextSteps` 仍是旧文案，toggle 一次后才出现新文案。
- **`strings` 宁可少报**：熵与字符配比都达标的「看起来像密钥」的可读英文（如打包进去的许可证片段）现在不再计入加密证据；反过来，真正由 AES/RC4 逐类加密的 jar 本来就不在静态恢复范围内（见 `E_JAR_PROTECTED` 与 `strong-encryption`）。
