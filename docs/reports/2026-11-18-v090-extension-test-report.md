# 测试报告 · v0.9.0（审计 / 正向开发 / 双向联动）

## 1. 环境

| 项 | 值 |
| --- | --- |
| 版本 | 0.9.0（`package.json` + `lib/` 同步） |
| Node / TypeScript | v26.10.0 / 5.7.3 |
| 测试入口 | `test/features-v9.mjs`（新）、`npm test`（11 套件） |
| 夹具 | `test/fixtures/demo-forge.jar`、`demo-fabric.jar`（`npm run fixtures` 现造），临时工程用 `mkdtemp` |

## 2. 需求 → 模式 对照

| 需求 | 用例组 | 检查点 |
| --- | --- | --- |
| 1 混淆类型识别 | [1] | `metrics.classes === 3`、`verdict` 四选一、难度 0–100、置信度枚举、三类得分存在、finding 前缀 `OBFUSCATION_` |
| 2 字符串加密 | [1] | `verdict` 三选一、`samples`/`decryptors` 为数组、finding 前缀 `STRINGS_` |
| 3 native | [1] | `methods`/`loads` 数组、finding 前缀 `NATIVE_` |
| 4 反射链 | [1] | `calls`/`chains` 数组、finding 前缀 `REFLECTION_` |
| 5 规则库 | [1] | 内置规则 ≥7、命中码可解释、`exportRules` 写出 `mc-mod-audit-rules.json`（version 1） |
| 6 字节码 diff | [1] | 2-class 老包 vs 3-class 新包：`counts.added === 1` + `CLASS_ADDED`；同包自比全 0 |
| 7 分级报告 | [1] | `grade` 匹配 `[A-F]`、`score` 为数字、Markdown 含 `# Audit report`、`writeReport:false` 不落盘 |
| 8 ClassLoader | [1] | data 三个数组存在、finding 前缀 `CLASS_LOADER`/`CLASSLOADER_` |
| 9 翻译 | [2] | 默认 dryRun 不写 zh_cn；apply 后生效值 + 回退计数 + `TRANSLATION_FALLBACK` |
| 10 JEI/EMI | [2] | `@JeiPlugin` + `mezz.jei.api`；`@EmiEntrypoint` + `dev.emi.emi.api` |
| 11 数据包 | [2] | 1.21.1 → `data/demo/advancement/root.json`；1.20.1 → `loot_tables` 复数 |
| 12 配置 | [2] | `ModConfigSpec` + `defineInRange` + `extends Screen` |
| 13 依赖/ID 预检 | [2] | `DEP_VERSION_CONFLICT`、`DEP_LOADER_MIX` |
| 14 更新检测 | [2] | `<Pkg>/update/<Mod>UpdateChecker.java`，含 `HttpClient` 与 `api.github.com` |
| 15 多加载器 | [2] | `settings.gradle` / `common/build.gradle` / `neoforge/build.gradle`，files ≥7 |
| 16 发布预检 | [2] | items ≥8、清单含 `Release checklist`、item id 为 `mod-metadata` |
| 17 清洗 | [3] | `stripResidue` 内存删除、副本无残留且原树未动 |
| 18 跨库检索 | [3] | 重叠 → `SEARCH_OVERLAP`；只在库 → `SEARCH_LIBRARY_ONLY` |
| 19 规则同步 | [3] | `Runtime.exec` → `GUARD_RUNTIME_EXEC`(error) + `mc-mod-guard-rules.json`，自定义规则 1 条生效 |

## 3. 覆盖矩阵

| 组 | 检查数 | 覆盖 |
| --- | --- | --- |
| audit | 14 | 8 个模式的正常路径 + `E_OWNERSHIP_NOT_CONFIRMED` + `E_BAD_ARGUMENT`（缺 `compareJarPath`）+ `E_AUDIT_DISABLED` |
| forward | 14 | 8 个模式 + 两个 target 差异（1.20.1 / 1.21.1）+ 默认值（target/dryRun/loader）+ `E_FORWARD_DISABLED` |
| bridge | 12 | 3 个模式 + 缺参错误 + 自定义规则 + `E_BRIDGE_DISABLED` |
| wiring | 1 | 三个工具名/模式数、`normalizeConfig` 三开关、渲染输出、报告 schema enum |

## 4. 首跑踩坑（复现时注意）

1. **测试 import `../lib/`**：改了 `src/` 必须先 `npm run build`，否则跑的是旧产物（本仓库 0.8.0 时踩过 26 条失败）。
2. **路径分隔符**：`walkFiles` 返回 OS 分隔符相对路径，断言前要 `rel.split(path.sep).join('/')`。
3. **bridge 默认 `dryRun: false`**：与 forward 相反；测 `cleanup` 的「计划阶段」必须显式传 `dryRun: true`。
4. **`writeZip` + `ZipArchive` 造子集 jar**：`bytecode-diff` 的老包直接从夹具 jar 取 2 个条目写新 zip，比手写 class 文件稳。
5. **`renderModuleReport` 的版权断言**：断言 `report.copyrightNotice` 前 30 个字，不要断言字面 "copyright"（不同工具用的声明不同）。

## 5. 全量结果

```
smoke 37 | features 92 | features-advanced 70 | v4 42 | v5 48 | v6 28
| v7 32 | v8 29 | v9 41 | maintenance 24 | load 24
= 467 passed, 0 failed
```

`npx tsc -p tsconfig.json --noEmit` → exit 0。

## 6. 已知未覆盖

- 真实混淆 jar（Allatori/Zelix）上的判定准确率没有样本，只有合成夹具。
- `guard` 的间接调用（先赋给变量再 `exec`）不命中，属已知边界，未写用例。
- `multiloader` 生成物没有在真实 Gradle 里跑过（本插件不执行 Gradle）。
- 三个新工具的渲染在 GUI 里的展示未做人工点检（只断言文本结构）。
