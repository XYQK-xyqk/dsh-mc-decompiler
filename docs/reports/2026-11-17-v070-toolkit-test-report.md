# v0.7.0 功能测试报告：`mc_mod_toolkit`（12 个模式）

- 日期：2026-11-17
- 版本：0.7.0（新增第三个工具；前两个工具行为不变）
- 环境：Windows / Node v26.10.0 / TypeScript 5.7.3 / Java 25（本组用例除 `decompile` 外均不需要 Java）
- 结论：**397 checks 全绿**（新增 `features-v7` 32 项），`tsc -p tsconfig.json` exit 0

## 1. 需求对照

| # | 用户需求 | 模式 | 状态 | 说明 |
| --- | --- | --- | --- | --- |
| 1 | 模组版本迁移助手 | `migrate` | ✅ | 11 条 Forge→NeoForge 规则 + 4 条版本规则；逐行补丁含 before/after/理由；`apply` 默认 false |
| 2 | 代码拆分/合并 | `splitmerge` | ✅ | 拆包复制、合并前查重（重复类/注册 id/modId/包重叠），冲突拒绝覆盖 |
| 3 | JUnit + 游戏测试模板 | `junittest` | ✅ | JUnit 5 `assertNotNull` 骨架 + `@GameTest`，mixin 跳过 |
| 4 | 日志解析诊断 | `logs` | ✅ | 10 条规则，含类版本、Mixin 注入失败、依赖范围、OOM、native、坏 jar 等 |
| 5 | 资产生成 | `assets` | ✅ | blockstate/模型/lang/配方/标签；1.21+ 单数目录；配方为占位并提示替换 |
| 6 | 材质扫描 | `textures` | ✅ | 缺失贴图/缺失父模型/未引用贴图 |
| 7 | API 提取 | `api` | ✅ | public/protected 类型 + Markdown；`iOwnTheRights` 闸门 |
| 8 | 代码格式化 | `format` | ✅ | 缩进/import 排序去重/删未用/折叠空行；跳过字符串与文本块 |
| 9 | toml 校验与补全 | `toml` | ✅ | 18 条规则 + 只追加注释的补全建议 |
| 10 | 源码 changelog | `changelog` | ✅ | Added/Changed/Removed Markdown + 行数增减 |
| 11 | 打包预检 | `packcheck` | ✅ | 重复注册/缺资源/占位符/元数据/MC 范围 |
| 12 | Gradle 依赖图 | `gradledeps` | ✅ | Mermaid `graph LR` + 分层清单 + 标记 |

## 2. 测试套件

| 套件 | 检查数 | 结果 |
| --- | --- | --- |
| smoke | 37 | ✅ |
| features | 92 | ✅ |
| features-advanced | 70 | ✅ |
| features-v4 | 42 | ✅ |
| features-v5 | 48 | ✅ |
| features-v6 | 28 | ✅ |
| **features-v7（新增）** | **32** | ✅ |
| maintenance | 24 | ✅ |
| load | 24 | ✅ |
| **合计** | **397** | **0 failed** |

`features-v7` 覆盖 6 组：闸门与 schema、scaffold+assets+textures+packcheck、toml+format+junittest、migrate+splitmerge+changelog、logs+api+gradledeps、工具注册与端到端 execute/render。

## 3. 测试期间修掉的 8 个真问题

| # | 现象 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | 资产写进 `assets/minecraft/` | `readModIds` 把 `[[dependencies.x]] modId="minecraft"` 当项目 id | 改用 `parseLoaderToml().mods` |
| 2 | BlockItem 行被算作 block 注册 | `registryKindFor` 只看整行文本 | `findRegisterCalls` 捕获 receiver，`BLOCKS.`/`ITEMS.` 优先 |
| 3 | 日志诊断断言拿不到规则码 | `LogDiagnosis` 没有 `code` 字段 | 补 `code`，fallback `UNKNOWN` |
| 4 | 单 tab 的 mod 列表解析不到 | `MOD_LINE` 要求 `\s{2,}` | 改 `^\s+` |
| 5 | `migrateText` 不传 rules 时崩溃 | 参数是必填 | 给默认规则集；`assets` 加入需要 target 的模式 |
| 6 | 1.21 项目明明有配方，`packcheck` 报 `NO_RECIPE` | 只查复数 `recipes/` | 单数 `recipe/` 与复数都接受 |
| 7 | 生成的 `mods.toml` 被报「`${file.jarVersion}` 未解析」 | 该占位符由加载器 processResources 填充 | 从占位符列表中排除 |
| 8 | 零问题时 next steps 仍说「warnings 通常指向缺失资源」 | 文案没分支 | 清零时改说「没有需要修的项」并提示跑构建 |

## 4. 复现

```bash
cd D:/works/dsh-mc-decompiler
mv ../.tools/mc-decompiler-node_modules ./node_modules
npm test
node test/features-v7.mjs       # 只看新工具集
```

## 5. 活体验证（真实 DSH 会话）

| 调用 | 结果 |
| --- | --- |
| `mc_mod_toolkit` `gradledeps`（`gradle dependencies` 文本） | 5 nodes / 2 edges，Mermaid 正确 |
| `author_mc_mod_code` `scaffold` neoforge 1.21.1 → `D:\works\.v7live` | 9 个文件 |
| `mc_mod_toolkit` `assets` 同一项目 | 13 个资产文件，写进 `assets/livedemo/`（不是 `assets/minecraft/`），`data/livedemo/tags/block`（1.21 单数） |
| `mc_mod_toolkit` `packcheck` 同一项目 | 修复后 **0 error / 0 warning / 0 info** |

## 6. 限制（与 README §12.4 一致）

迁移是正则级改写；资产配方是占位、`zh_cn` 照抄英文；`textures` 不解析 `.mcmeta`/动画帧；`api` 只吃源码目录；`gradledeps` 只解析文本、不跑 Gradle、不联网。
