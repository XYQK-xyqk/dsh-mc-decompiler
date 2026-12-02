# 探针证据（evidence）

这里的脚本是历史维护记录里那些读数**怎么量出来的**。每一份都对应 `CHANGELOG.md` 或
`docs/maintenance/` 里的一节：结论写在文档里，证据留在这里。

目录名就是 `.scratch/` 当时的轮次目录（`p2320` = v2.32.0 那一轮），文件内容原样搬迁，
**只改了三种路径**，让它从仓库根跑得起来：

| 改动 | 原因 |
| --- | --- |
| `'../../dsh-mc-decompiler/lib/…'` → `'../../../lib/…'` | 从 `.scratch/<轮>/` 搬到 `docs/evidence/<轮>/`，深了一层 |
| `path.resolve(here, '..', '..', 'dsh-mc-decompiler')` → `path.resolve(here, '..', '..', '..')` | 同上，这几个是动态算仓库根的 |
| `p2310/old-lib/*.js` → `*.cjs` | 搬进仓库后受 `"type": "module"` 约束，而这两份是 CommonJS 编译产物 |

跑法与改动前一致，**都在仓库根执行**：

```bash
node docs/evidence/p2320/probe-same-relative.mjs
node docs/evidence/p2310/compare-layers.mjs
```

两点提醒：

- 这些脚本读 `lib/`（构建产物），`lib/` 变了读数就会变 —— 它们量的是**当时那一版**的行为，
  不是回归测试，也不进 CI。
- `p2250/snapshot-diff.md` 是当时的前后对照文本，不是脚本。
- `.scratch/` 里还有 `before.txt` / `after.txt` / `frag-*.md` 一类过程稿，没有被文档引用，
  留在仓库外；本目录只收**被引用过**的那些。