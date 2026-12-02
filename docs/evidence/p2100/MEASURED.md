# v2.10.0 实测：`LicenseRef-*` 现在是什么样

探针：`node docs/evidence/p2100/probe-v2100.mjs`（从仓库根跑，只读）
日期：2026-12-01 · 仓库：`D:/works/dsh-mc-decompiler` @ `v2.9.0`

---

## 1. 现实里多久碰到一次：**本机 0 次**

| 数 | 值 |
| --- | --- |
| 扫到的 jar | 77 |
| 带 loader 元数据的条目 | 83 |
| 有 licence 字段的 jar | 9 |
| 出现 `LicenseRef` 的次数 | **0** |

语料是这台机器上装的东西：`D:/tool/YunX-Desktop/app/` 的桌面应用加它的库，加本仓库的 fixture。**没有 `.minecraft`、没有 Modrinth 缓存**，所以这里量到的是「库 jar」，不是「模组 jar」；0 是下界，不是生态里的比例。

结论：**不能靠频次决定**。要定就靠规范与误报代价定。

## 2. 现在读成什么：同一个事实三种答案

| 写法 | license | copyleft | label | verdict（主包 MIT） |
| --- | --- | --- | --- | --- |
| `LicenseRef-proprietary` | `arr` | proprietary | **All Rights Reserved** | **`no`** |
| `LicenseRef-gpl-3.0` | `gpl-3.0` | strong | GPL-3.0 | review |
| `LicenseRef-apache-2.0` | `apache-2.0` | none | Apache-2.0 | ok |
| `LicenseRef-proprietary-source-available` | `arr` | proprietary | All Rights Reserved | **`no`** |
| `LicenseRef-Custom` / `LicenseRef-my-terms` / `LicenseRef-My.Terms-2` | `custom` | unknown | **Custom** | `unknown` |
| `LicenseRef-scancode-unknown-license-reference` | `custom` | unknown | Custom | `unknown` |
| `DocumentRef-spdx-tool-1.2:LicenseRef-MIT-Style-2` | `custom` | unknown | Custom | `unknown` |
| `MIT AND LicenseRef-proprietary` | `dual` | proprietary | **MIT AND All Rights Reserved** | **`no`** |
| `MIT OR LicenseRef-proprietary` | `dual` | none | MIT OR All Rights Reserved | ok |
| `GPL-2.0 WITH LicenseRef-exception` | `gpl-2.0` | strong | GPL-2.0 WITH LicenseRef-exception | review |
| `MIT AND LicenseRef-foo OR Apache-2.0` | `unknown` | unknown | Unknown | unknown |
| `LicenseRef-` / `LicenseRef-My Terms`（非法 idstring） | `custom` | unknown | Custom | unknown |

### 两个具体的病

1. **名字被改写。** `LicenseRef-proprietary` 在报告里变成 `All Rights Reserved`，`MIT AND LicenseRef-proprietary` 变成 `MIT AND All Rights Reserved`。作者写的名字在报告里消失了 —— 用户拿这份报告去核对 `fabric.mod.json` 会对不上。
2. **子串决定族名。** `DECLARED` 的前缀规则在 idstring 上照样开火：`LicenseRef-gpl-3.0` 读成 GPL-3.0，`LicenseRef-apache-2.0` 读成 Apache-2.0，`LicenseRef-proprietary-source-available` 读成 All Rights Reserved。这和 v2.7.0 杀掉的那个「按表序取第一个命中」是同一类错误，只是换到了 LicenseRef 这条路上。

### 一个不能忽略的好消息

`LicenseRef-scancode-*`、`DocumentRef-…:LicenseRef-…`、非法 idstring（`LicenseRef-`、带空格）现在都是 `custom`/`unknown`，**没有崩、没有误判成具体许可证**。这三个形状是安全的。

## 3. 判定后果

- 读成 `arr` 的拼法 → `verdict: no`，出 `LICENSE_ARR_EMBEDDED`（error），报告说「a closed payload cannot be redistributed inside anything」。
- 其余 → `verdict: unknown`，出 `LICENSE_UNKNOWN`（warning），报告说「the payload licence could not be identified」。

也就是：**同一个事实（作者声明了一个 SPDX 列表里没有的名字），今天会因为 idstring 怎么拼而在「硬报错」和「我不知道」之间跳**。

## 4. 规范怎么说（写下来的，不是测出来的）

- 不在 SPDX 列表上的许可写成 `LicenseRef-` + idstring；idstring 允许字母、数字、`.`、`-`。
- 可以带文档作用域：`DocumentRef-<idstring>:LicenseRef-<idstring>`。
- **`LicenseRef` 是一个名字，不是一个分类** —— 规范不提它带什么条款。
- ScanCode 把一大批名字发布成 `LicenseRef-scancode-*`；那仍是名字，SPDX 不给它们定档。

这四条来自规范原文的记忆，本机抓不到 SPDX 文件（`spdx.github.io` 要 key、`gnu.org` 返回空、`web_fetch` 404），所以**标注为非实测**。

## 5. 待定

1. 认不认 `LicenseRef-<idstring>` 这个**形状**。
2. 认了之后，idstring 里的 `proprietary` 这类词还算不算数。
3. `LicenseRef` 出现在表达式里时，按 v2.7.0 的「一臂认不出 → 整条 unknown」办，还是单独给一条理由。