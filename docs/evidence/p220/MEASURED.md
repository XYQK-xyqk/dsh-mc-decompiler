# v2.2.0 前置：类内属性读成 getter，影响面实测（2026-11-30）

仓库 `D:/works/dsh-mc-decompiler`，基线 tag `v2.1.0`（`78baf03`），工作树干净。

## 一、问题有多大（探针 `probe-v220.mjs`）

一个 8 个公开属性、0 个函数的 Kotlin 类：

| | 现在的读法（源码侧） | 消费方真正链接到（javac 打的 jar） |
|---|---|---|
| 成员数 | 8，全是 `kind: 'field'` | 11：2 个字段 + 9 个方法 |
| 字段 | `field:id` `field:count` `field:isOpen` `field:isReady` `field:name` `field:tag` `field:remoteId` `field:MAX` | `field:tag`（`@JvmField`） `field:MAX`（`const`） |
| 方法 | 0 | `getId()` `getCount()` `setCount(int)` `isOpen()` `isReady()` `setReady(boolean)` `getName()` `setName(String)` `fetchId()`（`@get:JvmName`） |

**把这份 Kotlin 源码和它自己编译出的 jar 比：`breaking = 9`。** 9 条全是假阳性——
同一个类，同一个版本，报「9 处破坏」。

改成访问器读法后（实验补丁）：同一对比较 **`breaking = 0`**，且修好后手推的 11 个 key 与 jar 的 11 个 key
**11/11 全中**，无一例外。

## 二、真实爆炸半径（不是 grep 估的，是打进去跑出来的）

方法：把改动直接打进 `src/forward/engineering/apisurface.ts`（脚本 `docs/evidence/p220/apply-member-accessors.mjs`），
`npm run build`，然后**逐套件**跑全部 33 个测试文件（`npm test` 链在第一个红处就停，测不全）。
测完 `git checkout -- src/forward/engineering/apisurface.ts && npm run build` 复原，工作树已回到干净状态。

结果：**15 条断言红，散在 10 个套件**（总数 1199 → 15 条受影响）。

### A. 写死了旧模型，必须重新论证（5 条）

| 套件:行 | 断言 | 改成访问器后 |
|---|---|---|
| `test/features-v190.mjs:115` | `a top-level property lands on the facade as a static final field` | 顶层 `val` → `UtilsKt.getVERSION()` 静态方法 |
| `test/features-v190.mjs:438` | `a static field rewritten as a top-level property stays comparable` → `breaking 1 ["demo.Utils","field:VERSION","removed"]` | 字段→方法本来就换了链接目标，报破坏是对的 |
| `test/features-v1170.mjs:296` | `a Java int field matches a value class field`：`public int width;` 对 `val width: Meter` | 现在是 `field:width` vs `getWidth()`，报破坏是对的 |
| `test/features-v1180.mjs:211` | `a plain property is still a field`（断言 `kind === 'field'`） | 直接作废 |
| `test/features-v1190.mjs:199` | `@get:JvmName on a field-modelled property keeps the Kotlin name`（断言 `name === 'name'`） | 变成 `title`——`@get:JvmName` 本就只作用于访问器，这才是对的名字 |

### B. 只是按旧名字取成员，改名即可（10 条）

| 套件:行 | 断言读到的东西 |
|---|---|
| `test/features-v170.mjs:175` | `the Kotlin val was not read as a field`——其实判的是 `member.name === 'label'`，新模型下叫 `getLabel` |
| `test/features-v180.mjs:381` | `member Widget.name was not read`（字面量推断类型） |
| `test/features-v190.mjs:372` | `member demo.Branch.label was not read`（`when` 推断） |
| `test/features-v190.mjs:388` | `member demo.Prop.computed was not read`（读不出的初始化式 → 未知） |
| `test/features-v1140.mjs:152` | `member demo.api.Api.current was not read (read: getCurrent)` |
| `test/features-v1150.mjs:143` | `member demo.Api.name was not read (read: getName, setName)` |
| `test/features-v1150.mjs:222` | `member demo.Api.handler was not read (read: getHandler, setHandler)` |
| `test/features-v1160.mjs:171` | `member demo.Api.starProp was not read (read: starReturn, getStarProp, setStarProp)` |
| `test/features-v1180.mjs:273` | `member demo.Holder.id was not read (read: getId)`（扩展属性遮蔽那条——改完两侧都是 `getId`，只差参数个数，语义反而更清楚） |
| `test/features-v1200.mjs:190` | `member demo.ConstsKt.plain was not read (read: … getPlain)` |

`features-v1200` 那条同时给了正面证据：同一 fixture 里 `VERSION` `MAX` `NEG` `CH` `FLAG` `DERIVED`
仍被读成字段（都是 `const val`），只有 `plain` 变成 `getPlain()`——**const 保持字段这条推断被实测确认**。

## 三、顺手挖出来的真缺陷：9 个套件失败不改退出码

逐套件跑时发现，有的套件报 `1 failed` 但 `rc=0`。检查：

```
for f in test/*.mjs; do grep -q "process.exitCode = 1" "$f" || echo "NO-EXITPROP $f"; done
```

**9 个套件没有 `if (failed > 0) process.exitCode = 1`**：
`test/features-v4.mjs`、`test/features-v1100.mjs`、`test/features-v1110.mjs`、`test/features-v1120.mjs`、
`test/features-v1130.mjs`、`test/features-v1140.mjs`、`test/features-v1150.mjs`、`test/features-v1160.mjs`、
`test/maintenance.mjs`。

意味着 `npm test`（`&&` 链）和任何 CI 在这 9 个套件红的时候**照样通过**。
这次实验里 `features-v1140` / `features-v1150` / `features-v1160` 正是 rc=0 带红。
这条独立于 v2.2.0，应该单独修（加一行、计数不变）。

## 四、改法（已验证可行）

`src/forward/engineering/apisurface.ts` 的成员属性分支（`receiver === ''`，约 `:1355`）：

- `const` / `@JvmField` → 保持 `kind: 'field'`（`jvmStatic: true`，`value` 照旧保留）。
- 其余 → 复用 `accessorNames(signature.name)` 与 `jvmNameOf(annotations, 'get'|'set')`：
  getter `kind: 'method'`、`params: []`；`var` 再加 setter `params: [type]`、返回 `'void'`。
- `private` / `internal` 照旧被可见性过滤掉，不产生任何输出（实验里未产生误报）。

## 五、仍不确定 / 需要注意

1. **顶层属性也一起变**（`UtilsKt.getVERSION()` 而非 `field:VERSION`），影响 README 里
   「顶层属性是静态 final 字段」的说明和 `features-v190` 两条断言。
2. **`internal` 的真实字节码是 public + 名字改写**（`getCache$modulename`），现在被整体丢掉。
   丢掉不会误报，但也不是「消费方看不到」——是已知边界，不在本轮范围内。
3. `is` 前缀（`isOpen()` 保持原名、setter 叫 `setOpen`）与 `lateinit var`（getter + setter）实测都与 jar 一致。
4. 探针只覆盖一个类；多字母类型参数、`@set:JvmName`、`@JvmStatic` 在 object/companion 里的属性组合未逐一验。