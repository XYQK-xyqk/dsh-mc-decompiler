# 测试报告索引

本目录存放每一轮交付的功能测试报告。每份报告回答同一个问题：**这一版交付了什么、怎么证明它是好的、还有哪些没覆盖**。

## 1. 报告结构（六段式）

| 段 | 内容 |
| --- | --- |
| 1. 测试环境 | 机器、Node / Java 版本、夹具来源、测试入口 |
| 2. 需求 → 模式对照 | 这一版的需求点，各自落到哪个工具 / 模式 / 文件 |
| 3. 覆盖矩阵 | 需求 × 测试套件，标出「直接覆盖 / 间接覆盖 / 未覆盖」 |
| 4. 首跑踩坑 | 第一遍跑红的原因与修法（写给下一轮看） |
| 5. 全量结果 | 逐套件 checks 与全量合计、`tsc` 结果、FULL-SOURCE 状态 |
| 6. 已知未覆盖 | 明确写出没测到的部分，不写「应该没问题」 |

## 2. 索引

checks 一列是该版本全量 `npm test` 的合计；「复核」一列是 2026-11-28 那次回看的结论。

| 日期 | 报告 | 版本 | checks | 复核 |
| --- | --- | --- | --- | --- |
| 2026-11-15 | [feature-test-report](2026-11-15-feature-test-report.md) | v0.3.0 | 236 | 历史实测，未重跑 |
| 2026-11-15 | [v040-feature-test-report](2026-11-15-v040-feature-test-report.md) | v0.4.0 | 278 | 历史实测，未重跑 |
| 2026-11-16 | [v050-feature-test-report](2026-11-16-v050-feature-test-report.md) | v0.5.0 | 326 | 历史实测，未重跑 |
| 2026-11-16 | [v060-authoring-test-report](2026-11-16-v060-authoring-test-report.md) | v0.6.0 | 362 | 历史实测，未重跑 |
| 2026-11-17 | [v070-toolkit-test-report](2026-11-17-v070-toolkit-test-report.md) | v0.7.0 | 397 | 历史实测，未重跑 |
| 2026-11-18 | [v080-toolkit-test-report](2026-11-18-v080-toolkit-test-report.md) | v0.8.0 | 426 | 历史实测，未重跑 |
| 2026-11-18 | [v090-extension-test-report](2026-11-18-v090-extension-test-report.md) | v0.9.0 | 467 | 历史实测，未重跑 |
| 2026-11-19 | [v0100-structure-test-report](2026-11-19-v0100-structure-test-report.md) | v0.10.0 | 498 | 追溯报告：无 git 历史，已对齐 CHANGELOG 分解式 |
| 2026-11-20 | [v0110-deep-workspace-test-report](2026-11-20-v0110-deep-workspace-test-report.md) | v0.11.0 | 540 | 追溯报告：无 git 历史，已对齐 CHANGELOG 分解式 |
| 2026-11-20 | [v0120-extension-test-report](2026-11-20-v0120-extension-test-report.md) | v0.12.0 | 590（推算） | 追溯报告：当时沙箱 `spawn java` 被拦，实跑 277；590 = 540 + 50 已复算 |
| 2026-11-20 | [v100-maintenance-test-report](2026-11-20-v100-maintenance-test-report.md) | v1.0.0 | 614 | 追溯报告：无 git 历史，已对齐 CHANGELOG 分解式 |
| 2026-11-24 | [v101-maintenance-test-report](2026-11-24-v101-maintenance-test-report.md) | v1.0.1 | 637 | **已重跑复现**（`d6f9392` worktree，637 / 0） |
| 2026-11-26 | [v110-feature-test-report](2026-11-26-v110-feature-test-report.md) | v1.1.0 | 675 | **已重跑复现**（tag `v1.1.0` worktree，675 / 0 + FULL-SOURCE 184 files / 55959 lines） |
| 2026-12-18 | [v410-real-sample-regression](2026-12-18-v410-real-sample-regression.md) | v4.1.0 | 2358（73 套件） | 本轮实测：7 个开源 JAR + 3 个开源 Gradle 工程，记录 autoProbe / route / 三个预设的读数与误判；无产品代码改动 |
| 2026-12-20 | [v420-real-sample-regression](2026-12-20-v420-real-sample-regression.md) | v4.2.0 | 2395（76 套件） | 本轮实测：同批 7 个开源 JAR + 3 个开源 Gradle 工程；autoProbe、route、reverse-inspect、security-audit、migration-check 逐项对照 v4.1.0，记录 SRG 成员引用等遗留 |
| 2027-01-01 | [v450-real-sample-regression](2027-01-01-v450-real-sample-regression.md) | v4.5.0 | 2430（81 套件） | 本轮实测：IPN / Cloth Config / AppleSkin / Trinkets / KubeJS / Fabric API 综合复测，Cloth Config 与 JEI 多模块 dependency-check，checkpoint/resume、DAG、SARIF 回归；无产品代码改动 |
| 2027-01-02 | [v460-migration-acceptance](2027-01-02-v460-migration-acceptance.md) | v4.6.0 | 2435（82 套件） | 本轮实测：Cloth Config 与 JEI 的 `migration-check`（auto + 4 组显式 target），记录 auto 跳过原因、逐阶段耗时与依赖读数；附 Forge 68 发布线核对与 `MC_VERSION_COARSE` 文案验收 |
| 2027-01-02 | [v470-multimodule-scan](2027-01-02-v470-multimodule-scan.md) | v4.7.0 | 2439（83 套件） | 本轮实测：多模块 `projectSources` 与 `recipe-audit` 扫描修复；Cloth Config / JEI 显式目标前后对照，JEI 命中 2 个 `Debug/...` 配方 JSON，两工程 `COMPAT_NO_SOURCES` 误报消失 |

v0.1.0 / v0.2.0 / v0.5.1 / v0.6.1 / v0.9.1 没有单独报告：它们是补丁版或附属在本目录相邻两版之间，改动记在 `CHANGELOG.md` 与 `docs/maintenance/` 里。v1.2.0 之后的各轮同样只有 `docs/maintenance/` 记录，没有新开功能测试报告。

## 3. checks 链（用来交叉验算）

```
236 → 278 → 326 → 362 → 397 → 426 → 467 → 498 → 540 → 590 → 614 → 637 → 675 → 687 → 689 → 691 → 695 → 697 → 711 → 748 → 787 → 814 → 853 → 878 → 904 → 930 → 964 → 995 → 1031 → 1065 → 1094 → 1126 → 1156 → 1199 → 1218 → 1239 → 1271 → 1305 → 1324 → 1354 → 1374 → 1394 → 1425 → 1440 → 1458 → 1482 → 1501 → 1520 → 1546 → 1589 → 1616 → 1639 → 1658 → 1678 → 1692 → 1723 → 1739 → 1761 → 1781 → 1809 → 1850 → 1873 → 1901 → 1921 → 1943 → 1970 → 2001 → 2035 → 2145 → 2157 → 2276 → 2328 → 2358 → 2395 → 2401 → 2405 → 2412 → 2422 → 2430 → 2435 → 2439 → 2445 → 2452
0.3.0  0.4.0  0.5.0  0.6.0  0.7.0  0.8.0  0.9.0  0.10.0 0.11.0 0.12.0 1.0.0  1.0.1  1.1.0  1.2.0  1.3.0  1.4.0  1.5.0  1.6.0  1.7.0  1.8.0  1.9.0  1.10.0 1.11.0 1.12.0 1.13.0 1.14.0 1.15.0  1.16.0  1.17.0  1.18.0  1.19.0  1.20.0  2.0.0   2.1.0   2.2.0   2.3.0   2.4.0   2.5.0   2.6.0   2.7.0   2.8.0   2.9.0   2.10.0  2.11.0  2.12.0  2.13.0  2.14.0 2.15.0 2.16.0 2.17.0 2.18.0 2.19.0 2.20.0 2.21.0 2.22.0 2.23.0 2.24.0 2.25.0 2.26.0  2.27.0  2.28.0  2.29.0  2.30.0  2.31.0  2.32.0  2.33.0  2.34.0  2.35.0  3.0.0   3.0.1   3.1.0   4.0.0   4.1.0   4.2.0   4.2.1   4.2.2   4.3.0   4.4.0   4.5.0   4.6.0   4.7.0   4.8.0   5.0.0
```

几处容易看错的地方，写在这里省下一次重算：

- **0.12.0 的 590 是推算值**，不是实测值。当时只有 `features-v6`–`features-v12` 与 `load` 能跑（277 项），其余套件因为沙箱拦住 `spawn java` 跑不了。590 = 540 + 50（新增 `features-v12` 的 50 项）。
- **1.0.0 的 614、1.0.1 的 637 都包含 `regressions-v100`**（24 → 47 项），不是「上一次 + 新套件」那么简单。
- **1.2.0 之后没有再开功能测试报告**，链上的 687 / 689 / 691 / 695 / 697 / 711 / 748 / 787 / 814 / 853 / 878 / 904 / 930 / 995 / 1031 / 1065 / 1094 / 1126 / 1156 是逐版的总数：数字来自每版的 `CHANGELOG.md`「计数」小节，由全量 `npm test` 实测；条目细节见 `docs/maintenance/` 对应日期的记录。
- **v2.30.0 补回了三个漏掉的数**：1354（2.7.0）、1482（2.13.0）、1501（2.14.0）。此前这一行只有 60 个数，而下面那行有 63 个版本，于是从 2.15.0 起两行错位 3 —— 交叉验算时会拿 `1873` 去对 `2.27.0`。现在两行各 69 项一一对齐，并由 `test/regressions-v110.mjs` 盯着「两行项数相等」与「链尾等于 README 声明的总数」。（v2.35.0 补回 2.34.0 的 2001 —— 那一格在本轮编辑中一度被 2035 覆盖掉，正是这条断言报的 `67 numbers but 68 versions`。）
- **2401 从 v4.2.1 起少了 11 项，v4.4.0 已校准**：`test/v422-string-noise.mjs`（4 项）与 `test/v430-gradle-deps.mjs`（7 项）进了 `scripts.test` 却没进那条求和式，于是 2401 一直偏低。4.2.2 / 4.3.0 / 4.4.0 三格是**按各自新增套件的实测项数累加**得出的（2401 + 4 → 2405 + 7 → 2412 + 10 → 2422），4.4.0 那一格另有全量 `npm test` 实测背书；中间两格当时没跑全量，别把它们当成实测总数。
- **v4.5.0 的 2430 是全量实测**（81 套件）：2422 + `test/v450-version-hints.mjs` 的 8 项。`test/maintenance.mjs` 的 41 项保持不变（无类宿主的 decompile 断言换成 `E_NO_CLASSES`，仍是两条）。2027-01-01 的 `v450-real-sample-regression` 综合验收沿用同一 2430 / 81 套件读数，未新增套件。
- **v4.6.0 的 2435 是全量实测**（82 套件）：2430 + `test/v460-polish.mjs` 的 5 项。2027-01-02 的 `v460-migration-acceptance` 验收与全量测试共用同一 2435 / 82 套件读数。
- **v4.7.0 的 2439 是全量实测**（83 套件）：2435 + `test/v470-multimodule-scan.mjs` 的 4 项。同日 `v470-multimodule-scan` 验收沿用同一 2439 / 83 套件读数。
- **v4.8.0 的 2445 是全量实测**（84 套件）：2439 + `test/v480-target-suggest.mjs` 的 6 项。该版未新增综合验收报告，只更新 checks 链与版本行；`FORWARD_TARGETS` 仍为 11 项，未移除任何 v3.x 别名。
- **v5.0.0 的 2452 是全量实测**（85 套件）：2445 + `test/v500-contract.mjs` 的 7 项。该版移除 v3.x 弃用参数别名并按契约守卫 schema（39916 → 36389 字节）；同时新增 `docs/migration-v5.md`，未新增综合验收报告，只更新 checks 链与版本行。

## 4. 这份目录的纪律

1. **能重跑的重跑，不能重跑的标注清楚。** 报告里每个数字要么是本次实测，要么明确写「依据 CHANGELOG / maintenance 整理，无法重跑」。不把记录值写成实测值。
2. **不美化覆盖率。** 没测到的写进第 6 段，不写「应该没问题」。
3. **新增报告要同时更新本索引**的表格、checks 链和日期。这条不再靠自觉：`node scripts/gen-full-source.mjs --check` 会核对「表格里的链接 ↔ 目录里的文件」是否一一对应，缺行或链接指向不存在的文件都会 exit 1 并点名（普通运行只告警，不阻塞重生成）。
4. **推荐的重跑方式**（`test/fixtures/*.jar` 与 `node_modules/` 都不进 git）：

```bash
git worktree add /tmp/verify <ref>
cd /tmp/verify && npm run fixtures && ln -s "$OLDPWD/node_modules" node_modules
npm run build && npx tsc -p tsconfig.json --noEmit
node scripts/gen-full-source.mjs --check
npm test
```

Windows 上 `ln -s` 建不出可用链接（MSYS 会把 `mklink /J` 起成交互式 cmd），用 `node -e "require('fs').symlinkSync(src, dst, 'junction')"` 建 junction；另外 `npm run build 2>&1 | tail -3` 会把失败吞掉（管道退出码为 0），要看 tsc 自己的 exit code。
