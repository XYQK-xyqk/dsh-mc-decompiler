# v2.7.0 实测：license-audit 的 AND 组合与 -only / -or-later

探针：`docs/evidence/p270/probe-v270.mjs`（从仓库根跑 `node docs/evidence/p270/probe-v270.mjs`，只读）
被测对象：`D:/works/dsh-mc-decompiler` v2.6.0（commit `e64d85c`，工作树干净）的 `lib/audit/license.js`。

## 判定契约（规范写法，本机无从实测）

SPDX 表达式（spdx.github.io/spdx-spec 的 licence expressions 附录）：

- `A AND B`：必须同时满足两个许可 → 传染性取**最严**那一臂。
- `A OR B`：任选其一 → 取**最宽松**那一臂（v2.6.0 已按此实现）。
- 优先级 `WITH` > `AND` > `OR`，即 `A AND B OR C` = `(A AND B) OR C`。
- `-only`：只此版本；`-or-later`：此版本或任何更高版本；裸 `+` 是 `-or-later` 的旧写法。
- 具体后果：`GPL-2.0-only` 与 GPL-3.0 代码**不能**合并；`GPL-2.0-or-later` 可以（就选 v3）。

**说明**：本轮抓取 spdx.github.io 与 gnu.org 都被挡（firecrawl 需要 key，keenable 返回空），上面四条是按规范写的契约，不是下载来的文本。本机也没有 SPDX 解析器可对照。所以第 1 节量的是「我们的代码 vs 这份契约」，契约本身请当作待你确认的前提。

## 1. 被测 22 条，9 条不符（verdict 7 / label 2）

| # | 声明 | 主包 | 现在 | 应为 | 根因 |
| --- | --- | --- | --- | --- | --- |
| 1 | `MIT AND SomeCustomLicense` | MIT | `ok` | `unknown` | 认不出的臂直接被丢掉 |
| 2 | `MIT AND All Rights Reserved` | MIT | `ok` | `no` | 同上，且方向危险：报告会说 "permissive payload inside a MIT bundle" |
| 3 | `MIT AND GPL-2.0-only` | GPL-3.0 | `review` | `no` | 版本轴不存在 |
| 4 | `GPL-2.0-only` | GPL-3.0 | `review` | `no` | 同上 |
| 5 | `GPL-2.0-or-later` | GPL-3.0 | `review` | `ok` | 同上（该报 ok 的也报不出） |
| 6 | `GPL-2.0+` | GPL-3.0 | `review` | `ok` | `+` 与 `-or-later` 都塌成一个 family |
| 7 | `GPL-3.0-only` | GPL-3.0 | `review` | `ok` | 同版本都判不出来 |
| L1 | `GPL-2.0-or-later` | — | label `GPL-2.0` | `GPL-2.0-or-later` | 后缀没进标签 |
| L2 | `GPL-2.0-only` | — | label `GPL-2.0` | `GPL-2.0-only` | 同上 |

结论对但理由错的一条（未计入上表）：`MIT AND (Apache-2.0 OR GPL-3.0)` → verdict `ok` 恰好正确，
但 evidence 写「a dual licence, so the bundle may pick Apache-2.0」—— **MIT 那一臂被整条丢掉**，
声明根本不是 dual。人读报告时看到的是错的解释。

## 2. 现状为什么「大体上对」：靠表序，不是靠规则

`classifyArm()` 是「按 `DECLARED` 表顺序，返回**第一个**命中的规则」，不是「取 AND 各臂里最严的一个」。于是：

- `MIT AND GPL-3.0` → `gpl-3.0`（对，因为 GPL 规则排在 MIT 之前）✅ 巧合
- `MIT AND CC-BY-NC-4.0` → `cc-by-nc`（对，因为非商业正则比整张表先跑）✅ 巧合
- `MIT AND All Rights Reserved` → `mit`（错，因为 MIT 规则排在 ARR 之前）❌
- `All Rights Reserved AND MIT` → `arr`（对，因为 `^\s*mit\b` 要求开头就是 mit）✅ 只因为顺序换了

即：**表序不同，同一份语义给出相反结论**。这不是「缺一条规则」，是缺一层求值。

## 3. 现有可复用的东西

- `RESTRICTION`（none 0 / weak 1 / noncommercial 2 / unknown 3 / strong 4 / proprietary 5）
  正好是 AND→`max`、OR→`min` 需要的那把尺子，不用新造。
- `dualArms()` / `dualComponent()` 是 v2.6.0 为 OR 写的，可以长成通用的表达式求值。
- `compatibility()` 只读 `copyleft` 档，所以「版本轴」要给它一个新入参（哪一臂是决定性的）。

## 4. 三条可选范围

| 选项 | 翻几条 | 要动的东西 |
| --- | --- | --- |
| A. 两个都做（推荐） | 7 verdict + 2 label + 1 evidence | 表达式 tokenizer/parser（括号、`AND`/`OR` 优先级）+ `max`/`min` 求值 + 版本轴（`only`/`or-later`/`+`）+ `compatibility()` 按决定性臂判版本 |
| B. 只做 AND | 2 verdict + 1 evidence | 表达式求值（同上），不做版本轴；`-only`/`-or-later` 只补标签不进判定 |
| C. 只做 -only / -or-later | 5 verdict + 2 label | 只加后缀解析与版本兼容表，AND 维持表序巧合 |

## 5. 明确不在本轮范围

- 许可**正文**里的多许可（LICENSE 文件同时含两个许可文本）—— 那是 `TEXT` 表的事，与表达式语法无关。
- `WITH <exception>` 的通用形式：只认 Classpath Exception 一种（v2.6.0 已做）。
- `MPL-2.0` 在本仓库按 `none` 处理（它实际是弱传染、文件级）—— 这是既有表决策，改它会牵动历史结论，不在本轮。
- 版本兼容只做 GPL/LGPL 家族：其它家族的 `-only` 后缀在本仓库没有可比的第二个版本。
