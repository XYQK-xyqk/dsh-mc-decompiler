# v0.6.0 功能测试报告 · MC Mod 撰写模块

- 日期：2026-11-16（Asia/Shanghai）
- 版本：`dsh-mc-decompiler@0.6.0`
- 工具：`author_mc_mod_code`（新增第二个工具）+ `decompile_mc_mod_jar`（既有 24 模式，未改动参数与错误码）
- 环境：Windows · Node v26.10.0 · Java 25（LTS）· TypeScript 5.7.3 · DSH desktop profile

> ⚠️ 合规声明：撰写模块只生成**新的**示例代码与工程骨架，不复制任何人（含反编译产物）的代码。使用时必须传 `iUnderstandOriginality: true`，表示生成结果属于你自己的原创作品。逆向工具仍受 `iOwnTheRights` 约束。

## 1. 需求对照

| # | 需求 | 落地 | 验证方式 |
| --- | --- | --- | --- |
| 1 | 脚手架（加载器 + MC 版本 → 主类 / mods.toml / gradle.properties / build.gradle） | `mode="scaffold"`，7 基础文件 + 可选 2 份文档 | `features-v6` scaffold 段；活体 neoforge 1.21.1 写出 9 个文件 |
| 2 | 10 类组件片段，按版本区分 API | `mode="snippet"`，`ComponentKind` 十值 | 十类逐个生成断言；两处版本差异断言（`ResourceLocation` / 注册持有者） |
| 3 | 双向联动（参考反编译输出风格） | `referenceDir` → `detectStyle()` → `applyIndent()` | tab 缩进 fixture 断言生成文件为 tab、版权头被继承 |
| 4 | 静态检查（过期 API / 缺失 import / 语法错误 + 建议） | `mode="check"`，10 条规则 | 干净 scaffold 0 error；注入 4 类问题后逐条命中 |
| 5 | Javadoc / 注册清单 / 开发文档 | 模板内置 `javadoc()`；`docs/REGISTRY.md` + `docs/DEVELOPMENT.md` | scaffold 与 docs 模式断言文件存在且内容含类型表 |
| 6 | Gradle 配置 + runClient/build | `build.gradle` 按加载器给插件与坐标；报告与文档给命令 | 断言 `build.gradle` 含插件 id 与 loader 依赖行 |
| — | 每次生成前版权提示 | `AUTHORING_NOTICE` 进报告 + 工具描述 + systemPrompt 段 | render 末尾断言含「原创提示」 |
| — | 模块可开关 | 配置 `enableAuthoring` | `load.mjs [2b]`：关闭后只剩 1 个工具、1 个 section |
| — | 标注版本限制、需 IDE 编译 | 目标矩阵 4 条；每文件 Javadoc 写目标与 skeleton 说明 | 越界目标断言 `E_TARGET_UNSUPPORTED` |
| — | 不自动下载 Gradle/JDK | 只写文本文件，无网络调用 | 代码审查 + 测试无网络依赖 |

## 2. 测试套件结果

| 套件 | checks | 结果 | 覆盖 |
| --- | --- | --- | --- |
| `test/smoke.mjs` | 37 | passed | 逆向主链路回归（未受新工具影响） |
| `test/features.mjs` | 92 | passed | Quilt / structure / 映射 / 改名 / search |
| `test/features-advanced.mjs` | 70 | passed | 预检 / 资源 / 四后端 / 缓存 / diff / 批处理 / 审计 |
| `test/features-v4.mjs` | 42 | passed | 加密拦截 / 依赖 / UML / 元数据 / 打包 / 历史 / 精简 |
| `test/features-v5.mjs` | 48 | passed | Mixin / 字节码 / 字符串 / 风险 / 签名 / Gradle / 图 / 黑名单 / changelog |
| `test/features-v6.mjs` | 26 | passed | **撰写模块**（原创闸门、目标矩阵、脚手架、10 组件、版本差异、参考风格、检查、文档、注册开关） |
| `test/maintenance.mjs` | 24 | passed | 坏 jar / 坏元数据 / 缓存预算 / 配置字符串 |
| `test/load.mjs` | 23 | passed | Cordis 加载契约（双工具、双 section、4 effects、开关） |
| **合计** | **362** | **0 failed** | `./node_modules/.bin/tsc -p tsconfig.json` exit 0 |

## 3. fixture

| 文件 | 用途 |
| --- | --- |
| `test/fixtures/demo-fabric.jar` / `demo-forge.jar` / `demo-quilt.jar` | 既有逆向测试（`build-fixtures.mjs` 现场用 JDK 生成） |
| 撰写测试的临时工程 | 每个用例 `mkdtemp` 后由 `scaffold` / `snippet` 现场生成，测完清理 |

## 4. 活体证据（真实 DSH 会话）

| 模式 | 输入 | 关键输出 |
| --- | --- | --- |
| `scaffold` | neoforge · 1.21.1 · `livedemo` | 9 文件：`LiveDemoMod.java` 929 B、`registry/ModRegistry.java` 1.9 KB、`META-INF/neoforge.mods.toml` 446 B、`build.gradle` 620 B、`settings.gradle`、`gradle.properties`、`.gitignore`、`docs/DEVELOPMENT.md`、`docs/REGISTRY.md` |
| `check` | 同一工程 | `0 error(s), 0 warning(s), 0 info in 2 file(s)` |
| `snippet` | neoforge · 1.21.1 · `component: config` | `src/main/java/com/example/livedemo/config/LivedemoConfig.java`（1.6 KB），文件名取自组件而非主类 |
| `decompile inspect` | `test/fixtures/demo-fabric.jar` | 正常返回 loader=fabric、Mixin 目标、环境探测——证明两个工具互不影响 |

## 5. 本轮修的问题

| 优先级 | 问题 | 修复 |
| --- | --- | --- |
| 中 | `snippet` 会把主类名套到每类组件上（生成 `LiveDemoMod` 而不是 `LiveDemoConfig`） | `AuthorToolArgs` 增加 `classNameExplicit`，只在用户显式传 `className` 时覆盖组件名 |
| 中 | `applyIndent` 误写在 `snippets.ts`，`scaffold.ts` 引用失败 | 移到 `style.ts` 并导出 |
| 低 | 脚手架主类的 `MOD_ID` 常量被写成无意义的三元表达式 | 改为 `public static final String MOD_ID = "<modId>";` |
| 低 | `toml()` / `gradleBuild()` 里多余的 `${` 转义会破坏 `${mod_version}` 等占位 | 删除多余 `replaceAll`，保留 gradle 变量原样 |
| 低 | `checker` 把 `Item.Properties` 这种限定用法误报为「缺 import」 | 正则改为 `(?<![.\w])Name\b` |

## 6. 已知限制

1. 模板不保证一次编译通过：注册链、事件优先级、配方格式仍需按实际模组调整。
2. 只支持 forge 1.20.1、neoforge 1.20.4/1.20.6/1.21.1；其它组合直接 `E_TARGET_UNSUPPORTED`。
3. 不生成 `assets/`（模型、blockstates、lang）。
4. 不下载 Gradle / JDK / Minecraft / 加载器；`gradlew` 需本地已有。
5. `check` 是启发式，不做完整语法树解析。
6. `referenceDir` 只借鉴缩进与版权头，不复制代码。
7. 两个工具独立：`enableAuthoring:false` 时撰写工具不注册，逆向工具不受影响；撰写调用不写逆向审计日志。

## 7. 复现

```bash
cd D:/works/dsh-mc-decompiler
mv ../.tools/mc-decompiler-node_modules ./node_modules
npm test                      # 362 checks
./node_modules/.bin/tsc -p tsconfig.json
mv ./node_modules ../.tools/mc-decompiler-node_modules
```
