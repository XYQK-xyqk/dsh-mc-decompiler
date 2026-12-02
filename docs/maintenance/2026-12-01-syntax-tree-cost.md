# 真语法树前端：成本评估（2026-12-01）

本轮**不动代码**。目标只有一件事：把「现在靠正则与括号平衡扫描」的地方列清、把已知错位风险实测出来、把换成语法树的成本算成三个可比较的数字，然后给一个能据以决定的结论。

---

## 0. 结论先说

| 问题 | 数字 |
| --- | --- |
| 结构性扫描代码有多大 | `src/forward/engineering/apisurface.ts` 共 2840 行，其中 20 个结构性函数占 **1272 行（45%）** |
| 正则有多密 | 该文件 **83 条正则字面量**；全 `src/` 745 条 / 120 个文件（但其中多数是许可证、路径、JSON，不是语法） |
| 换前端会碰多少断言 | 20 个 API 读取套件共 **608 项**，占全量 1425 的 **43%** |
| 能不能装个现成的解析器 | **不能**。`dependencies` 是空的（只有 `@types/node` 与 `typescript` 两个 devDep），本机无外网 —— 任何第三方 Kotlin/Java 解析器都要把源码 vendored 进仓库，而 `vendor/` 是放第三方 jar 的、明确不许改 |

**建议：分三档，只有中间那档值得做。**

- **A 档（词法层）**：把「逐行抹字符串/注释」换成「整文件 token 化 + 掩码」。约 1 轮，能收掉 2 类实测缺陷，不动解析结构，608 项断言零风险。
- **B 档（声明级 parser）**：在 A 之上把行扫描换成 token 流扫。约 3–4 轮，能收掉 5–6 类，是真正的终点。
- **C 档（完整表达式前端）**：**不要做**。下游没有任何地方需要表达式语义，唯一需要的是「从初始化器猜类型」，而它是故意做浅的（见 §1.4）。

判据一句话：**A 档的收益与成本比最高，但 A 档只买时间；真正消掉「每轮都要补一个特例」这个循环的是 B 档。**

---

## 1. 现状清单：哪些地方靠正则与括号扫描

### 1.1 括号平衡扫描（7 个，全是朴素字符循环）

| 函数 | 位置 | LOC | 调点 | 输入 | 它能看见字面量吗 |
| --- | --- | --- | --- | --- | --- |
| `matchingBrace` | `apisurface.ts:554` | 14 | 2 | 已抹过的行 | 否 |
| `matchingParen` | `apisurface.ts:1594` | 13 | 9 | 已抹过的行 | 否 |
| `matchingAngle` | `apisurface.ts:822` | 18 | 6 | 类型字符串（`->` 要跳过） | 否（类型串里没有字面量，见 §1.3） |
| `splitTopLevel` | `apisurface.ts:775` | 19 | 24（含 `license.ts`、`core/mixin-analysis.ts` 各一份同名实现） | 任意 | 否 |
| `parenBalance` | `apisurface.ts:1607` | 17 | 1 | 声明行起 | 否 |
| `bracketBalance` | `apisurface.ts:1715` | 10 | 1 | 单行 | 否 |
| `topLevelEquals` / `topLevelArrow` / `topLevelElse` | `apisurface.ts:1725` / `:527` / `:539` | 16 / 12 / 15 | 各 1 | 单行 | 否 |

它们之所以**大多数情况下正确**，是因为每个调用点上游都先跑了一遍 `stripStringsAndComments()`（`toolkit/javasource.ts:129`）。这个函数是真正的地基，也是唯一一处已经做对的词法工作。

### 1.2 语法正则（9 条 + 4 个修饰符表）

`KT_TYPE_DECL:296` / `KT_FUN_START:302` / `KT_PROPERTY_START:308` / `KT_ANNOTATION:312` / `KT_CONSTRUCTOR_CALL:315` / `KT_TYPEALIAS:318` / `ENUM_CONSTANT:754` / `TYPE_DECL:249`（Java），以及 `MODIFIERS:252`、`KT_MODIFIERS:270` 两个 `Set`。

这 9 条正则**每一条都在描述一门语言的声明语法**，而它们都不认识字符串（§2.2 实测）。

### 1.3 类型串归一化（不动，与前端无关）

`canonicalType:1007`（62 行）、`canonicalArgument:882`、`canonicalArray:927`、`splitCallableType:962`、`sameType:2361`、`foldValueClass:2452` 这一族吃的是**已经被摘出来的类型字符串**（`List<? extends Foo>`、`[Ldemo/Foo;`），里面不可能出现字面量、注释或语句。**换语法树不会让它们变简单一行**，它们不该被算进这一轮的账。

同理，`readCompiledType:2555`、`declaredTypeParameters:2619`、`readMemberTypes:2654` 读的是 class 文件的 `Signature` 属性——机器生成、语法极小且无歧义。这是**唯一一处正则比解析器更合适**的地方。

### 1.4 逐行推断（行扫描的真正代价）

| 函数 | LOC | 干什么 | 为什么它决定了「行扫描」这件事 |
| --- | --- | --- | --- |
| `stripLeadingAnnotations:361` | 43 | 剥掉前导注解 | 注解里出现字符串里的 `)` 就失效（§2.2） |
| `inferExpressionType:404` | 32 | 从 `= ...` 猜类型 | 故意只做浅推断，不解析表达式 |
| `inferBranchType:436` / `sameBranchType:458` / `splitWhenBranches:475` | 22 / 17 / 52 | `when` 全分支同型 | 需要按 `->` 切分支，而 `->` 也在函数类型里 |
| `splitKotlinDeclarator:1310` | 28 | 切 `名字: 类型 = 初始化器` | 三者都在一行里，靠位置判断 |
| `withoutAccessor:1297` / `constantLiteral:1353` / `kotlinDefaultMask:1372` | 13 / 19 / 26 | 剥 `get(){}` / `by`、记 `const` 值、`@JvmOverloads` 掩码 | 全部依赖「声明在一行内写完」 |
| `parseMember:1218` / `parseKotlinMember:1438` | 64 / 156 | 单个成员 | 行内解析的入口 |
| `extractJava:1741` / `extractKotlin:1861` | 120 / 316 | 文件级扫描 | 用 `depth` 栈把成员挂到类型上 |

**这一族是行扫描真正的债**：`parseKotlinMember` 156 行 + `extractKotlin` 316 行 = 472 行，占结构代码的 37%，而它们处理的是「一行里有几个语法元素、这一行是续行还是新声明」——这件事用 token 流做是平凡的，用行做则每轮都能发现一个新反例。

### 1.5 另外还有 4 个模块各自扫文本

| 模块 | LOC | 自己实现的扫描 |
| --- | --- | --- |
| `src/toolkit/javasource.ts` | 299 | 自己的 `countBraces:181`（与 `apisurface.ts:2177` **重名重复**）、自己的 Java 声明扫描、导出的 `stripStringsAndComments` |
| `src/forward/branchtests.ts` | 397 | 自己的 `{`/`}` 深度循环（`:191`） |
| `src/core/rename.ts` | 866 | 自己的括号深度扫描（`:594`、`:626`） |
| `src/toolkit/rename.ts` | 376 | 调用了上面那些，但有自己的正则表 |

**这带来第二个问题：真做前端就必须同一份。** 否则修好一处、另外三处继续按旧规则错，而且测试各自钉各自的假设。

---

## 2. 已知错位风险：实测，不是推测

探针：`docs/evidence/p290a/probe-scanners.mjs` 与 `probe-scanners2.mjs`（只读，直接调 `lib/` 的 `extractApi` / `canonicalType`）。下面每条都是跑出来的。

### 2.1 已经被抹字符串挡住的（6 类，实测正确）

| 构造 | 结果 |
| --- | --- |
| one-line body 里的 `"}"` 字符串 | 正确 |
| 默认参数里的 `"("` 字符串 | 正确 |
| 字符字面量 `'{'` | 正确 |
| 跨行 raw string，括号数量**成对** | 正确 |
| 行注释里的 `)` 与 `{` | 正确 |
| 块注释里的 `<` | 正确 |

结论：`stripStringsAndComments` 挡住了多数冲击，**这解释了为什么前四轮补丁「每轮只崩一两个用例」而不是全线崩**。

### 2.2 实测仍然错的（4 类）

| # | 构造 | 实测结果 | 根因 |
| --- | --- | --- | --- |
| R1 | 跨行 raw string 里**单独一个 `{`** | `after()` 直接消失（`-1` 净额把后面的声明吞进类体） | `stripStringsAndComments` 是**逐行**的，不跟踪 `"""` 跨行状态；`countBraces` 于是把 raw string 当代码 |
| R2 | 跨行 raw string 里**单独一个 `}`** | 同上 | 同上 |
| R3 | `@JvmName("a)b")` | 名字落回 `renamed`，注解被静默丢弃 | `KT_ANNOTATION` 的正则 `(?:\((?:[^()]|\([^()]*\))*\))?` 不认字符串，括号数不平就整条不匹配 |
| R4 | `class One { fun a(): Int = 1 }` 单行体 | **成员为空**（`demo.One []`，两个单行类都空） | 成员只在「声明之后的下一行」被解析；单行体内的一切都被当成行尾 |

R1/R2 是**同一根**（逐行词法），R3 是**同一根**（正则当语法），R4 是**同一根**（行等于声明）。三条根，一个解。

### 2.3 一处「可读拼写 vs 比较拼写」的分歧（不是前端问题）

```
canonicalType('Array<out Foo>')       → 'Array<? extends Foo>'   (可读)
canonicalType('Array<out Foo>', true) → 'Array<Foo>'             (比较)
```

v2.3.0 写下的规则是「数组元素上的投影不可能存活，丢掉」，`canonicalArray` 只在 `box === true` 时被调用，所以规则只在比较期生效，可读拼写仍显示 `? extends`。**比较结论没受影响**（`Array<out Foo>` 与 `Foo[]` 仍然等价），这属于职责拆分没写清，语法树也不会替你决定这件事。

### 2.4 历史证据：同一个失败模式已经复发 7 次

| 版本 | 那一轮补的是什么特例 |
| --- | --- |
| v1.10.0 | 跨行签名：`joinSignature()` + `parenBalance()` + `spanExpression()` |
| v1.11.0 | 函数类型接收者：`kotlinParameterListOpen()` 跳过 `->` 前的括号、`splitKotlinSignatureHead()` 在括号外找最后一个 `.` |
| v1.15.0 | 可空函数类型的多余括号：脱壳只在「整串被一对括号包住」时做 |
| v1.14.0→v1.15.0 | `resolveAliasType()` 重建时丢了 `>` 之后的尾巴 |
| v1.18.0 | `val Block.x: Int get() { … }`：新增 `withoutAccessor()` 剥 `get`/`by` 尾巴 |
| v1.19.0 | 单行花括号体不弹栈：`bodyDepth = depth + 1 - delta` |
| v2.5.0 | `typeParameterList()` 替掉 `/^<([^>]*)>/`（遇 `<T : Map<String, Int>>` 截断） |

七次都是「探针发现一个反例 → 加一条特例」，没有一次是「按语法重写」。这七条特例现在还在，互相之间没有共同不变式可依——这正是 §3 里 B 档要做的事。

---

## 3. 成本：三档

### A 档 — 词法层（tokenizer + 掩码）

**做什么**：把 `stripStringsAndComments(line, state)` 换成 `scan(source) → { masked: string, tokens: Token[] }`，一次处理整个文件：认 `//`、`/* */`（Kotlin 允许嵌套）、`"…"`（含 `\"`）、`"""…"""`（含 `${}` 里的表达式，内部可以再嵌套字符串）、`'c'`、`'\u0041'`。

**改多少处**：新增约 **180–250 行**一个文件；改 6 个 `strip(...)` 调用点（`apisurface.ts:1668/1692/1750/1754/1870/1993`）+ `javasource.ts:98`。**解析结构一行不动。**

**能收掉**：R1、R2（跨行 raw string），以及所有「字面量里出现括号」的同类（现在靠逐行近似挡着，挡不住跨行的那一半）。

**收不掉**：R3（注解正则是语法问题，不是词法问题）、R4（行=声明）、以及 §2.4 那七条特例。

**成本**：**1 轮**（含探针与回归）。风险低：608 项断言里没有一项依赖「字符串被抹成空格」这个具体形状——它们依赖的是解析结果；只要 `masked` 与原来逐行版本对普通代码等价，测试就该全绿。

**性价比判断**：单看收益/成本最高的一档，但它是**地基，不是终点**：A 做完之后 R3/R4 仍在，下一轮照样会有新反例。

### B 档 — 声明级 parser（在 A 之上）

**做什么**：用 token 流替换行扫描。只解析到**声明层**：`package` / `import` / `typealias` / 注解 / 修饰符 / `class|interface|object|enum|companion` / 构造器 / `fun`（接收者 + 类型参数 + 参数 + 返回）/ 属性（`val|var` + 访问器 + 委托）。**函数体与初始化器只做「跳到配平」**，不解析表达式。

**改多少处**：重写 `extractKotlin:1861`（316 行）、`extractJava:1741`（120 行）、`parseKotlinMember:1438`（156 行）、`parseMember:1218`（64 行），加上 `stripLeadingAnnotations`、`splitKotlinDeclarator`、`withoutAccessor`、`constantLiteral`、`kotlinDefaultMask`、`splitWhenBranches`、`inferBranchType`、`sameBranchType`、`topLevelEquals`、`topLevelArrow`、`topLevelElse`、`matchingBrace`、`parenBalance`、`bracketBalance`、`countBraces` 这一整族（约 **900 行被替换**），新增 parser 约 **500–700 行**，净增 **200–400 行**。

**能收掉**：R1、R2、R3、R4 全部；并且 §2.4 那七条特例会**自然消失**（它们各自对应的语法位置在 token 流里是唯一确定的）。同时把 `javasource.ts` / `branchtests.ts` / `core/rename.ts` 统一到同一份 token 源。

**收不掉**：`canonicalType` 那一族（§1.3 本来就不该动）、class 文件 `Signature` 读取器（§1.3）。

**成本**：**3–4 轮**。风险中等偏高，但有一条硬护栏：**608 项断言就是规格说明**——B 档要求「输出形状逐字不变」，这 608 项就是回归网，且它们已经存在、已经在跑、每条都写明了期望（前面五轮已经把「期望值」打磨过一遍）。

### C 档 — 完整表达式前端

**做什么**：解析表达式语法、做真正的类型推断。

**为什么不做**：下游没有任何地方需要表达式语义。唯一需要表达式的是 `inferExpressionType`（32 行），它只回答「这个初始化器能不能定位到一个构造器调用」——这个问题解析表达式也不会答得更准，只是答得更贵。**C 档是过度（over-engineering），写进不做的清单。**

---

## 4. 不改的代价：边际收益已经在掉

- 前四轮（v2.1–v2.10）一共修了 11 个「读法」bug，其中 **5 个是同一个模式的变体**（一个字面量/一种语法位置没被考虑）。
- 每一轮的成本结构都一样：写探针 → 找到一个反例 → 加一条特例 → 608 项重跑一遍。**发现成本高（要写探针才看得见），修复成本低（十几行），回归成本恒定（全量 2 分钟）。**
- 探针成本才是真成本：R4（单行体成员为空）这种缺陷，**任何人写 fixture 时只要写单行类就会撞到**，但它活了很久没被发现——因为测试 fixture 全是多行写法。这说明缺陷密度不在「已知的 4 类」里，而在「没人按那种形状写过」的地方。

**反过来看**：本工具的正确性目标是「不误报」。误报一次（把等价改写成 breaking）比漏报一次更贵。前面每一轮都在往「不误报」这个方向收紧，而**误报恰恰是最容易被冷门语法形状触发的**——这条论证支持做 B 档，而不是继续打补丁。

---

## 5. 建议

1. **别做 C 档**，写进不做的清单，避免下一轮又讨论一次。
2. **A 档随时可做**（1 轮），收益确定、风险低；但它只挡住词法这一半，不改变「每轮补特例」的循环。
3. **B 档是终点**，但要按「先 A 后 B、中间跑一次全量」的方式做，不要一次重写。判据：A 做完后 R1/R2 消失、608 项全绿；那时再开 B，回归网仍然是这张 608 项。
4. **B 档的第一件事不是写 parser，是写「等价性探针」**：拿现有 `test/` 里十几个 fixture 当语料，把「当前解析器的输出」存成快照，重写期间逐字比对。**没有这个快照，608 项会告诉你「有变化」，但不会告诉你「变化对不对」。**
5. 若真要开 B 档，先做一件事：把 `javasource.ts` / `branchtests.ts` / `core/rename.ts` 的扫描合并到一处（那是 1 轮、收益独立、可单独交付），再谈 parser。

**什么时候这条线可以不修**：如果项目的目标是「稳定在 Mod 项目常见的写法上」，那么 A 档 + 现有 608 项断言是够用的——R1/R2/R3/R4 都可以作为边界写进 README（现在只写了 R 类里的 `LicenseRef` 那类，语法边界一条没写）。**但至少要先把这四条边界写出来**，否则下一轮还会有人以为它们已经被支持。

---

## 6. 复跑方法

```bash
cd D:/works
node docs/evidence/p290a/probe-scanners.mjs    # 14 条：字面量 / 注释 / 尖括号 / 注解 / 类型串
node docs/evidence/p290a/probe-scanners2.mjs   # 13 条：跨行 raw string / 注解字符串 / 数组投影 / 单行体
```

两个探针都只读 `lib/`，不改任何文件。读数记录在本文件 §2；改前端之后应当只有 R1–R4 由「错」变「对」，其余不变。

---

## 附：本轮没有做的事

- 没有改任何 `src/` 文件（本轮是评估，不是实现）。
- 没有验证「tokenizer 写起来有多难」——§3 A 档的 180–250 行是**按 `stripStringsAndComments` 现有覆盖面量出来的**，不是实测。
- 没有评估 Kotlin 的 `expect/actual`、`inline` 值类修饰、`context receivers` 等新语法对 B 档的影响。
- 没有算 B 档对 `lib/` 体积与启动时间的影响（parser 只在 `api-compat` / `api-surface` 需要时才跑，应当可忽略，但没测）。