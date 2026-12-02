# 探针证据（evidence）

这里的文件回答一个问题：`CHANGELOG.md` 与 `docs/maintenance/` 里那些读数，**是怎么量出来的**。
结论写在文档里，证据留在这里。

目录名是当时的轮次（`p2320` = v2.32.0 那一轮），所以同一个版本在 `docs/handoff/` 里还有一份
交接记录，两边对得上。三类内容：

| 文件 | 是什么 |
| --- | --- |
| `probe-*.mjs` / `*.sh` | 探针：打印读数的那支脚本 |
| `MEASURED.md` | 那一轮的实测报告（问题多大、爆炸半径多少，数字都在里面） |
| `before.txt` / `after.txt` / `snapshot-diff.md` | 改前改后的原始输出，正文表格就是从这些抄的 |
| `*.jar` + `src/`（`p2220`） | 探针要用的小样本，测试里也会临时重新构建 |

## 跑法

一律**在仓库根**执行：

```bash
node docs/evidence/p2320/probe-same-relative.mjs
node docs/evidence/p2310/compare-layers.mjs
bash docs/evidence/p250/run-suites.sh        # 逐套件跑测试，输出 suites.txt / red.txt
```

正文只写文件名（`probe-order.mjs`）的地方，按轮次到目录里找 —— 表见下。

| 正文里的名字 | 在哪 |
| --- | --- |
| `probe-v2210.mjs` / `probe-adv.mjs` / `probe-stress.mjs` | `p2210/` |
| `probe-merge.mjs` / `probe-v2230.mjs` | `p2230/` |
| `probe-order.mjs` / `probe-boundary.mjs` | `p2240/` |
| `probe-alias2.mjs` / `probe-alias.mjs` / `probe-params.mjs` | `p2270/` |
| `probe-controls.mjs` | `p2291/` |
| `probe-layers.mjs` / `probe-spans.mjs` / `compare-layers.mjs` | `p2310/` |
| `nested-scan.mjs` | `p250/` |
| `build-corpus.mjs` | `p2120/`（要传入 harvest 文件，那份转储没保留） |

## 搬进来时只改了三种路径

这些东西原先在仓库外的 `D:/works/.scratch/<轮>/`，搬进 `docs/evidence/<轮>/` 深了一层，
所以：

| 改动 | 原因 |
| --- | --- |
| `'../../dsh-mc-decompiler/lib/…'` → `'../../../lib/…'` | 深度变了 |
| `path.resolve(here, '..', '..', 'dsh-mc-decompiler')` → `path.resolve(here, '..', '..', '..')` | 这几个是自己算仓库根的，**只加 `..` 去掉那一段目录名** |
| `p2310/old-lib/*.js` → `*.cjs` | 它们是被比对的旧版 CommonJS 编译产物，进了 `"type": "module"` 的包必须换扩展名 |

核对方式：同一支脚本在旧位置和新位置各跑一遍 `diff`，除随机临时目录名与吞吐毫秒数外逐字节一致。

## 三点提醒

- 这些脚本读 `lib/`（构建产物）。`lib/` 变了读数就跟着变 —— 它们量的是**当时那一版**的行为，
  不是回归测试，也不进 CI。
- 一次性补丁脚本（改 `src/` 把改动打进去量爆炸半径的那种）只留了 `p220/apply-member-accessors.mjs`
  一份，其余随结论落地删掉了；它对今天的源码会报 `markers not found`，这是预期结果。
- 构建日志（`full2.log`、`final.log` 之类）没有保留：它们只是同一份读数的原始输出，正文里已经抄了。

## 和 `.scratch/` 的关系

原先 `D:/works/.scratch/` 里还有一批过程稿：文档片段（`frag-*.md`）、一次性打补丁的脚本
（`patch-*.mjs`、`insert-*.mjs`）、二分过程中的中间探针（`probe2…probe8`）、测试日志。
这些内容都已经落进 `CHANGELOG.md` / `docs/maintenance/`，2026-12-02 整理时删除了；
`docs/handoff/` 与这里保留的是**结论 + 能复跑的证据**。