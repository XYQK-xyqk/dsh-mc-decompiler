// v2.8.0 探针：license-audit 现在把 `X WITH Y`（例外）归到哪个族、判成什么。
// 只读：不写仓库、不联网。
//
// 地面真值（SPDX 许可证表达式规范，Annex: license exceptions）：
//   - `A WITH E` 表示「许可 A，附带例外 E」。例外只放宽 A 的某一项具体义务，
//     不换掉 A 本身，所以它不改 A 的身份（版本、署名要求都还在）。
//   - 优先级 `WITH` > `AND` > `OR`：`A AND B WITH E` = `A AND (B WITH E)`。
//   - `WITH` 右边必须是 SPDX 例外表里的标识符（Listed License Exception），
//     不能是另一个许可证。
//   - 三个与 Java/MC 生态最相关的例外：
//       Classpath-exception-2.0      附于 GPL-2.0：链接独立模块不传染
//       OpenJDK-assembly-exception-1.0 附于 GPL-2.0：允许组装成更大作品
//       LLVM-exception               附于 Apache-2.0（旧 UIUC/NCSA）：链接不触发许可义务
//   - 后果：GPL+链接例外对**打包**这件事从「整包被 GPL 拉走」降到「只约束 payload 自身」
//     —— 与本仓库 v2.6.0 对 `gpl-ce` 的处理一致（review，不是 no）。
// 本机抓不到 spdx.github.io（firecrawl 要 key）与 gnu.org（keenable 返回空），
// 以上契约按规范写，非下载实测。

import { classifyDeclaration, compatibility } from '../../../lib/audit/license.js'

const M = (s) => classifyDeclaration(s)

const cases = [
  // [声明, 主包, 期望 family, 期望 copyleft, 期望 verdict, 说明]
  ['GPL-2.0 WITH Classpath-exception-2.0', 'MIT', '?', 'weak', 'review', '最常见的 Java 写法：链接例外，只约束 payload 自身'],
  ['GPL-2.0-only WITH Classpath-exception-2.0', 'MIT', '?', 'weak', 'review', '带版本轴，结论应与上一条相同'],
  ['GPLv2+ with the Classpath Exception', 'MIT', 'gpl-ce', 'weak', 'review', 'v2.6.0 已经认的散文写法，不得被改坏'],
  ['GPL-2.0 WITH OpenJDK-assembly-exception-1.0', 'MIT', '?', 'weak', 'review', '组装例外，作用域更窄但同样不是整包传染'],
  ['Apache-2.0 WITH LLVM-exception', 'MIT', '?', 'none', 'ok', '本就不传染，例外只确认这一点'],
  ['GPL-3.0 WITH Classpath-exception-2.0', 'MIT', '?', 'weak', 'review', '例外标称附于 GPL-2.0，但放宽的意图一致'],
  ['GPL-2.0 WITH Foo-exception', 'MIT', '?', 'strong', 'review', '认不出的例外不该当成强传染直接判 no，也不该判 ok'],
  ['MIT AND GPL-2.0 WITH Classpath-exception-2.0', 'MIT', '?', 'weak', 'review', 'WITH 比 AND 紧：合取里有一臂是弱传染'],
  ['(GPL-2.0 OR MIT) WITH Classpath-exception-2.0', 'MIT', '?', 'none', 'review', 'SPDX 只允许例外挂到单个许可上，挂整组属非法语法 -> review'],
  ['GPL-2.0 WITH Classpath-exception-2.0 AND MIT', 'MIT', '?', 'weak', 'review', '另一侧写法：例外先后缀到 GPL 臂'],
  ['gpl-2.0 with classpath-exception-2.0', 'MIT', '?', 'weak', 'review', '小写'],
  ['Apache-2.0 WITH LLVM-exception', 'GPL-3.0', '?', 'none', 'ok', '主包是强传染也不影响：宽松 payload 可以进'],
  // 不该被 WITH 改动的既有行为
  ['GPL-2.0 with Classpath Exception', 'MIT', 'gpl-ce', 'weak', 'review', 'v2.6.0 的短横版本文案'],
  ['GPL-2.0-or-later', 'GPL-3.0', 'gpl-2.0', 'strong', 'ok', 'v2.7.0 版本轴，不得被改坏'],
  ['MIT AND GPL-3.0', 'MIT', 'dual', 'strong', 'no', 'v2.7.0 合取，不得被改坏'],
]

console.log('=== [0] 判定契约（规范，本机无从实测）===\n')
console.log('A WITH E = A + 例外 E；WITH 比 AND 比 OR 紧；例外只放宽某一项义务，不改 A 的身份\n')

let miss = 0
console.log('=== [1] 逐条现状 ===\n')
console.log('声明'.padEnd(48), '主包'.padEnd(8), 'family'.padEnd(10), 'copyleft'.padEnd(13), 'verdict'.padEnd(8), '期望', '判定')
console.log('-'.repeat(122))
for (const [decl, main, expectFamily, expectCopyleft, expectVerdict, note] of cases) {
  const c = M(decl)
  const v = compatibility(M(main), c)
  const good = v.verdict === expectVerdict
  if (!good) miss++
  console.log(
    decl.padEnd(48),
    main.padEnd(8),
    c.license.padEnd(10),
    c.copyleft.padEnd(13),
    v.verdict.padEnd(8),
    expectVerdict.padEnd(8),
    good ? 'OK' : 'MISS',
  )
  console.log('    label=' + c.label + ' | 期望 family=' + expectFamily + '/' + expectCopyleft + ' | ' + note)
  console.log('    reason=' + v.reason.slice(0, 110))
}

console.log('\n=== [2] 汇总 ===\n')
console.log('共', cases.length, '条；verdict 不符预期', miss, '条')

console.log('\n=== [3] WITH 现在被谁吃掉了 ===\n')
for (const decl of ['GPL-2.0 WITH Classpath-exception-2.0', 'Apache-2.0 WITH LLVM-exception', 'GPL-2.0 WITH Foo-exception', 'GPL-2.0 WITH OpenJDK-assembly-exception-1.0']) {
  const c = M(decl)
  console.log(decl.padEnd(46), '->', c.license.padEnd(10), '|', c.copyleft.padEnd(12), '|', c.label.padEnd(28), '|', c.evidence)
}

console.log('\n=== [4] 三种例外在现有实现里的落点（gpl-ce 是唯一被单列的一族）===\n')
for (const decl of ['GPL-2.0 with Classpath Exception', 'GPLv2+CE', 'GPL-2.0 with the OpenJDK Assembly Exception', 'Apache-2.0 with LLVM exception']) {
  const c = M(decl)
  console.log(decl.padEnd(46), '->', c.license.padEnd(10), '|', c.copyleft.padEnd(12), '|', c.label)
}