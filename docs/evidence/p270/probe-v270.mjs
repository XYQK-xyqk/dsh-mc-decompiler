// v2.7.0 探针：license-audit 现在怎么读「AND 组合」与「-only / -or-later」。
// 只读：不写仓库，不联网。
//
// 地面真值（SPDX 表达式，见 spdx.github.io/spdx-spec 的 Annex：license expressions）：
//   - `A AND B`：许可证持有人必须同时满足两个许可 -> 传染性取**最严**那一臂。
//   - `A OR B` ：任选其一满足 -> 取**最宽松**那一臂（v2.6.0 已按此实现）。
//   - 优先级：`WITH` > `AND` > `OR`，即 `A AND B OR C` = `(A AND B) OR C`。
//   - `-only` / `-or-later`：只此版本 / 此版本或任何更高版本；裸 `+` 是 `-or-later` 的旧写法。
//   - 具体后果（GPL）：`GPL-2.0-only` 与 GPL-3.0 代码**不能**合并；`GPL-2.0-or-later` 可以（就选 v3）。
// 本机没有联网抓取能力（firecrawl 被挡），以上是按规范写的判定契约，不是从网上下载的文本。

import { classifyDeclaration, compatibility } from '../../../lib/audit/license.js'

const M = (s) => classifyDeclaration(s)
const row = (decl, mainText, expectVerdict, expectState, note = '') => {
  const embedded = M(decl)
  const main = M(mainText)
  const v = compatibility(main, embedded)
  const ok = v.verdict === expectVerdict
  return {
    decl,
    main: mainText,
    family: embedded.license,
    copyleft: embedded.copyleft,
    label: embedded.label,
    verdict: v.verdict,
    expect: expectVerdict,
    state: expectState,
    ok,
    note,
    reason: v.reason,
  }
}

console.log('=== [0] 判定契约（规范，本机无从实测）===\n')
console.log('A AND B -> 取最严臂；A OR B -> 取最宽松臂；-only 只此版本，-or-later 可升版；裸 + = or-later\n')

const cases = [
  // ---- AND：必须同时满足 -> 传染性应取最严 ----
  ['MIT AND GPL-3.0', 'MIT', 'no', 'verdict', 'AND 里有强传染臂，整包必须 GPL'],
  ['GPL-3.0 AND MIT', 'MIT', 'no', 'verdict', '同上，只是顺序不同'],
  ['Apache-2.0 AND MIT', 'MIT', 'ok', 'verdict', '两臂都宽松'],
  ['MIT AND LGPL-2.1', 'MIT', 'review', 'verdict', '弱传染臂要求保持可替换'],
  ['MIT AND CC-BY-NC-4.0', 'MIT', 'review', 'verdict', '非商业臂禁商用'],
  ['MIT AND (Apache-2.0 OR GPL-3.0)', 'MIT', 'ok', 'verdict', 'OR 组里可选宽松臂，整体仍宽松'],
  ['(MIT AND GPL-3.0)', 'MIT', 'no', 'verdict', '加括号不该改变语义'],
  ['MIT AND SomeCustomLicense', 'MIT', 'unknown', 'verdict', '有一臂认不出就不该报 ok'],
  ['MIT AND MIT', 'MIT', 'ok', 'verdict', '同族重复'],
  ['MIT AND All Rights Reserved', 'MIT', 'no', 'verdict', 'ARR 在表里排在最后，MIT 抢先命中'],
  ['All Rights Reserved AND MIT', 'MIT', 'no', 'verdict', '换个顺序结论就对了 —— 说明现在靠表序'],
  ['Unlicense AND GPL-2.0', 'MIT', 'no', 'verdict', '强传染臂'],
  ['BSD AND MPL-2.0', 'MIT', 'ok', 'verdict', '都是宽松（MPL 在本仓库按 none 处理）'],
  ['MIT AND GPL-2.0-only', 'GPL-3.0', 'no', 'verdict', 'AND 撞上版本不兼容'],

  // ---- -only / -or-later：同一个 GPL-2.0 的两种写法，对 GPL-3.0 主包结论相反 ----
  ['GPL-2.0-only', 'GPL-3.0', 'no', 'verdict', 'v2-only 与 v3 不兼容'],
  ['GPL-2.0-or-later', 'GPL-3.0', 'ok', 'verdict', '可升到 v3'],
  ['GPL-2.0+', 'GPL-3.0', 'ok', 'verdict', '裸 + 是 or-later 的旧写法'],
  ['GPL-3.0-only', 'GPL-3.0', 'ok', 'verdict', '同版本'],
  ['GPL-2.0', 'GPL-3.0', 'review', 'verdict', '裸 GPL-2.0 有歧义，保持 review，但理由应点明'],

  // ---- 标签精度：判对判错之外，报告里能不能看出是哪种写法 ----
  ['GPL-2.0-or-later', 'MIT', 'no', 'label', 'label 应写出 or-later'],
  ['GPL-2.0-only', 'MIT', 'no', 'label', 'label 应写出 only'],
  ['MIT OR Apache-2.0', 'GPL-3.0', 'ok', 'verdict', '（我原先写 review，实测 ok 才对：宽松臂放强传染包里没问题）'],
]

let miss = 0
const seen = { verdict: 0, label: 0 }
console.log('=== [1] 逐条现状 ===\n')
console.log('声明'.padEnd(34), '主包'.padEnd(9), 'family'.padEnd(10), 'copyleft'.padEnd(14), 'verdict'.padEnd(8), '期望', '判定')
console.log('-'.repeat(112))
for (const [decl, main, expect, state, note] of cases) {
  const r = row(decl, main, expect, state)
  const good = state === 'label'
    ? new RegExp(/(only|or-later)/i).test(r.label) === /only|or-later/i.test(decl)
    : r.ok
  if (!good) { miss++; seen[state]++ }
  console.log(
    decl.padEnd(34),
    main.padEnd(9),
    r.family.padEnd(10),
    r.copyleft.padEnd(14),
    r.verdict.padEnd(8),
    expect.padEnd(8),
    good ? 'OK' : 'MISS',
  )
  if (!good) console.log('   label=' + r.label + ' | reason=' + r.reason.slice(0, 90))
}

console.log('\n=== [2] 汇总 ===\n')
console.log('共', cases.length, '条；不符预期', miss, '条（verdict', seen.verdict, '/ label', seen.label, '）')

console.log('\n=== [3] 现状细节：AND 现在被谁吃掉了 ===\n')
for (const decl of ['MIT AND GPL-3.0', 'Apache-2.0 AND MIT', 'MIT AND CC-BY-NC-4.0', 'MIT AND (Apache-2.0 OR GPL-3.0)', 'MIT AND All Rights Reserved']) {
  const c = M(decl)
  console.log(decl.padEnd(28), '->', c.license, '|', c.copyleft, '|', c.label, '| arms=', JSON.stringify(c.arms ?? null), '|', c.evidence)
}

console.log('\n=== [4] 现状细节：-only / -or-later 现在塌成同一个 ===\n')
for (const decl of ['GPL-2.0', 'GPL-2.0-only', 'GPL-2.0-or-later', 'GPL-2.0+', 'LGPL-2.1-only', 'LGPL-2.1-or-later']) {
  const c = M(decl)
  console.log(decl.padEnd(20), '->', c.license.padEnd(10), '|', c.label.padEnd(14), '| arms=', JSON.stringify(c.arms ?? null))
}

console.log('\n=== [5] 对照：v2.6.0 已经做对的部分（不该被本轮改坏）===\n')
for (const [decl, main] of [['MIT OR Apache-2.0', 'MIT'], ['GPL-2.0 OR MIT', 'MIT'], ['(GPL-2.0 OR GPL-3.0)', 'MIT'], ['GPL-2.0 with Classpath Exception', 'MIT'], ['CC-BY-NC-4.0', 'MIT']]) {
  const c = M(decl); const v = compatibility(M(main), c)
  console.log(decl.padEnd(34), '->', c.license.padEnd(10), '|', c.copyleft.padEnd(14), '|', v.verdict.padEnd(8), '| arms=', JSON.stringify(c.arms ?? null))
}
