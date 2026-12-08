# v3.0.0 架构设计与文件改动清单

日期：2026-12-08 · 基线：`d5a7479`（v2.35.0）· 全量 **2035 checks / 67 套件 / 0 failed**（本机实测，`npm test` rc=0）

本文是 v3.0.0 的设计底稿。代码按第 6 节的清单落地，按第 8 节切成五次提交，每节的门禁见第 7 节。

---

## 0. 前提与硬约束

- **零外部重型运行时依赖**：只用 `node:*` 与 `@deepseek-ai/schemastery`。v3.0.0 新增的三块能力（ProtoBuf、符号索引、编译探测）全部手写，不引入 kotlinx-metadata、tree-sitter、java 解析器。
- **本机工具链**：`javac` 1.25.0 存在（fixtures 与 `verifyBuild` 都靠它）；**没有 `kotlinc`**，也没有任何 Kotlin 编译产物可对拍 —— 这一条决定了模块一的验证策略（见 2.5）。
- **契约窗口**：`CHANGELOG.md:3` 已约定「工具名、模式名、参数名、错误码、finding 码只在主版本号变更时移除或改名」。v3.0.0 是唯一可以改参数名与信封形状的窗口，之后 v3.x 只增不改。
- **分层**：`forward` 已经单向依赖 `toolkit`（`src/forward/branchtests.ts:19-21`、`src/forward/checks.ts:15-16`），所以模块二新建的 `toolkit/symbols.ts` 可以被 `forward/registry.ts` 直接复用，不需要为 forward 再写一份索引。

---

## 1. 横切契约层（三件基建，先做）

三个模块都要落在这层上，先立骨架再填肉。

### 1.1 `src/common/coerce.ts` —— 唯一入口的参数规范化

现在 `src/common/args.ts` 只有 4 个原语（`asString` / `asBoolean` / `asNumber` / `asStringArray`）+ 2 个校验（`requiredString` / `oneOf`），每个工具的 `schema.ts` 各自把 `raw.jarPath`、`raw.root`、`raw.sourceDir` 拆开读。v3 把 `args.ts` **并入** `coerce.ts`（删掉 `args.ts`，改 21 处 import），并新增：

```ts
export interface ResolvedArg<T> { value: T; from: string; deprecated: string[] }
export function resolveTarget(raw, spec): ResolvedArg<string>      // target | jarPath | root | sourceDir | path
export function resolveCompareTarget(raw, spec): ResolvedArg<string> // compareTarget | compareWith | compareJarPath | libraryDir
export function resolveWrite(raw, spec): ResolvedArg<boolean>      // write | apply | dryRun(取反)
```

三条规则，写死在代码里也写进文档：

1. **优先级**：规范名 > 旧别名；同一优先级有多个旧别名同时出现在且值不同时 —— **报错不猜**（`E_BAD_ARGUMENT`，message 列出两个字段与两个值，`hint` 指向推荐写法）。静默取一个正是 v2 里两次数据错的来源。
2. **弃用留痕**：走旧别名时把字段名压进 `deprecated[]`，各工具把它拼成一条 `notes`：「`jarPath` is deprecated since 3.0.0 — use `target`」。这样 Agent 读一次报告就知道该改。
3. **默认值归工具**：`resolveWrite` 只做归一（`dryRun` 取反、`apply` 直通），「省略时默认写还是不写」由每个工具的 spec 决定 —— `toolkit.rename` 省略 = 不写（沿用 `src/toolkit/schema.ts:254-256` 的保守默认），`forward.datapack` 沿用 `src/forward/schema.ts:161` 的 `dryRun=true`。

### 1.2 `src/common/envelope.ts` —— 统一报告信封

**决定：用包装器，不重写每个产出点。** `src/tool/execute.ts` 有 3685 行、24 个 mode 分支，逐个改产出形状的风险远大于收益；信封只要求「读报告的人看到的顶层字段一致」，不要求内部代码用同一种形状。

```ts
export interface ReportEnvelope {
  toolVersion: string          // PLUGIN_VERSION
  tool: ToolName               // 7 个工具之一
  ok: boolean
  mode: string
  summary: string
  findings: ModuleFinding[]    // 统一 severity/code/message/file/line/suggestion
  data: Record<string, unknown> // 原生报告（反编译器那份 DecompileReport、或 ModuleReport 的 files/data）
  nextSteps: string[]
  copyrightNotice: string
  notes: string[]
}
export function toEnvelope(report: DecompileReport | ModuleReport, tool: ToolName): ReportEnvelope
```

反编译器侧 `findings` 的合成规则（这是本节的实质）：`warnings[]` 每条 → `severity:"info"`；`preflight.risks`、`risks.findings`、`dependencies.conflicts`、`signature.mismatches` 各自已有的结构化条目 → 逐条映射成 `ModuleFinding`（`code` 沿用各自现有码，不新造）；`output.exitCode !== 0 || timedOut` → 一条 `severity:"error"`、`code:"DECOMPILE_FAILED"`。原生报告整体塞进 `data.native`，一个字段都不丢。

`src/common/tiers.ts:137` 的 `toSarifLog()` 改成接受 `ReportEnvelope`（保留 `ModuleReport` 重载），于是 7 个工具的报告都能直接进 SARIF。

### 1.3 `src/common/version.ts` —— 版本单一源

现在版本号硬编码在 `package.json`、`src/common/tiers.ts`（SARIF `driver.version`）、以及 README/checklist/reports 的 checks 链里，改一次要动五处（v2.33、v2.34 各漏过一次）。v3 只留 `PLUGIN_VERSION = '3.0.0'` 一个常量，`tiers.ts` 引用它，`features-v300.mjs` 断言它与 `package.json` 一致 —— 断言失败即门禁失败。

---

## 2. 模块一：零依赖 `kotlin.Metadata` 解码器

### 2.1 数据流

```
<class bytes>                                   src/core/classfile.ts（不改）
  → ClassStructure.annotations: AnnotationInfo[]        { type, values: [{name, values: string[]}] }
  → findAnnotation(a, 'kotlin.Metadata')
        values 里 k / mv / d1 / d2 / xs / xi 都已在（d1、d2 按数组元素分开，不拼接）
  → readKotlinMetadata(annotation)                      src/core/kotlin-metadata.ts（新）
        d1.join('')  --BitEncoding.decode-->  Buffer
                      --ProtoReader-->  KmClass | KmPackage
                      --NameResolver(d2)-->  可读名字
  → KotlinClassView { kind, typeAliases, functions, properties, constructors, ... }
  → compiledType() / compiledMember() / emptyKotlinFacade()   apisurface.ts（改）
```

`src/core/classfile.ts` **不用改**：`readAnnotation` 已经把数组型元素拆成多个 `values` 条目（`AnnotationValue.values: string[]`），`d1` 的每个字符串片段都拿得到。

### 2.2 `src/core/kotlin-metadata.ts` 的形状（约 520 行）

```ts
export type KotlinMetadataKind = 1|2|3|4|5   // Class|FileFacade|SyntheticClass|MultiFileClassFacade|MultiFileClassPart

export const BitEncoding = {
  decodeBytes(text: string): Buffer,        // 8 个 7-bit 字符 → 7 个字节；char > 0x7f 即报 E_KOTLIN_METADATA_INVALID
  encodeBytes(bytes: Uint8Array): string,   // 只给 fixtures 与自测用
}

export interface KmTypeRef { name: string; nullable: boolean; arguments: KmTypeRef[]; isFunctionType: boolean }
export interface KmTypeAlias { name: string; jvmSignatureName: string; visibility: KmVisibility; expanded: KmTypeRef }
export interface KmFunction { name: string; jvmName?: string; visibility: KmVisibility; hasDefault: boolean; parameters: KmValueParameter[]; returnType: KmTypeRef }
export interface KmValueParameter { name: string; type: KmTypeRef; declaresDefault: boolean }
export interface KmProperty { name: string; jvmGetterName?: string; visibility: KmVisibility; hasDefault: boolean; returnType: KmTypeRef }
export interface KotlinClassView {
  kind: KotlinMetadataKind
  metadataVersion: string
  classPath: string            // kmClass.name，点分
  typeAliases: KmTypeAlias[]
  functions: KmFunction[]
  properties: KmProperty[]
  constructors: KmFunction[]
  isInternalOnly: boolean      // 门面过滤用：所有声明都是 internal（或只有 synthetic）
}

export function readKotlinMetadata(annotation: AnnotationInfo): KotlinClassView | undefined
export function kotlinMetadataOf(structure: ClassStructure): KotlinClassView | undefined
```

ProtoBuf 读取器只做 wire-format 层（`varint`、`length-delimited`、`packed repeated`、`skip`），**不引入 schema 生成**；字段号集中在一张表里，并在注释注明来源与版本（Kotlin `metadata.proto`，字段号随 `mv` 稳定多年）。字段号缺失或越界一律返回 `undefined` / 空集合，**不抛** —— 一个解码器不认识的新 kind 不该让整次 `api-compat` 失败。

名字解析：`d2` 是字符串表，proto 里的名字字段存的是 **1-based 索引**，`0` 表示「名字紧跟一个 inline string」。`NameResolver.getString(index)` 就是这两条规则，实现时单独一个函数，便于单测。

### 2.3 接入 `apisurface.ts` 的三处 + `apicompat.ts` 的一处

1. **`compiledMember()`（:3476）**：新增入参 `metadata: KotlinClassView | undefined`。`visibility === 'internal'` 的成员在 metadata 里能看到（字节码里它们是 `public`），据此**丢弃**，而不是靠名字猜。同理 `$` 名字的后处理已有（:3497），保持不变。
2. **`emptyKotlinFacade()`（:3553）**：现在的判据是 `members.length === 0`，它把「`@file:JvmName("Utils")` 下只有 internal 声明」的门面当成空门面丢掉，把「有 internal 成员的门面」当成有内容。新版判据：`kind === 2 (FileFacade)` **且** `metadata.isInternalOnly` **且** 过滤后无公开成员 —— 三者同时成立才算空门面；metadata 缺失时退回旧判据。
3. **`extractJarSurface()`（:3666）**：每个 class 解码后，把 `typeAliases` 合成进返回值：

```ts
{ fqn: '<pkg>.<aliasName>', name, kind: 'typealias', aliasTarget: expanded, visibility, modifiers: [], supertypes: [], members: [], line: 0, relative: entryName }
```

`ApiType.kind` 的联合多加一个 `'typealias'`，并加可选 `aliasTarget?: string`。源码侧的 `typealias` 已经由 `extractApi()` 产出（`KT_TYPEALIAS` 正则 :389，`collectTypeAliases()` :2129），只是过去 jar 侧没有对应物 —— 这正是「单边盲区」。

4. **`apicompat.ts`**：新增三个 finding 码，方向全部按「只报收紧」：
   - `API_TYPEALIAS_REMOVED`（error）：旧侧有、新侧没有的 alias。
   - `API_TYPEALIAS_CHANGED`（error）：同名 alias 展开成了不同类型（`comparableType()` 比较）。
   - `API_NULLABILITY_NARROWED`（**warning**）：旧侧 `String?`、新侧 `String`。反向（放宽）不报 —— 加宽对调用方不是破坏。两侧任一侧没有可空性证据时不报（jar 侧无 metadata、源码侧没写 `?`），规则沿用 `sameType()` 那条注释的立场：**一侧没说话，不构成变更证据**。

### 2.4 固件与验证（没有 kotlinc 时的诚实做法）

三段，缺一不可：

1. **javac 造真 class**：`test/build-fixtures.mjs` 里加 `kotlin/Metadata.java`（`@Retention(CLASS)` 的 stub 注解，元素 `k:int, mv:int[], d1:String[], d2:String[], xs:String, xi:int`）与 `demo/kt/KtUtils.java`（用编码后的 `d1`/`d2` 字面量标注）。这样 `d1` 是**真数组型注解元素**，走的是 classfile reader 的真实路径，而不是我手搓的假数据。
2. **独立编码器**：`d1` 的字节由 `build-fixtures.mjs` 里**另写一份** encoder（自己的 BitEncoding + proto writer，约 80 行）生成，不复用 `kotlin-metadata.ts` 的 `encodeBytes` —— 解码器与编码器由两份独立实现互相印证，而不是同义反复。
3. **黄金向量**：把第 2 步产物的一次输出以十六进制常量固化进 `features-v300.mjs`，断言「解码这段固定字节得到这段固定视图」。这样两份实现同时跑偏也会被固定向量挡住。

**已知边界（要写进 CHANGELOG）**：本机无 `kotlinc`，无法证明与真实 Kotlin 编译器输出一致。`features-v300.mjs` 支持 `KOTLIN_JAR=<path>`：给了就额外对真实 jar 断言（真实 Kotlin 类库反解出非空 alias/函数集合），不给就跳过并打一条 note。

---

## 3. 模块二：`src/toolkit/symbols.ts` 与两个使用方

### 3.1 索引结构（约 560 行）

```ts
export interface TypeSymbol {
  fqn: string; name: string; packageName: string
  kind: 'class'|'interface'|'enum'|'record'|'annotation'|'object'
  file: string; visibility: string
  members: Map<string, MemberSymbol[]>   // 同名重载保留多条
  nested: string[]                        // 嵌套类型 fqn
}
export interface MemberSymbol { name: string; kind: 'method'|'field'; line: number; owner: string; static: boolean }
export interface FileScope { file: string; packageName: string; explicitImports: Map<string,string>; wildcardImports: string[]; staticImports: Map<string,string> }
export interface SymbolIndex {
  types: Map<string, TypeSymbol>
  packages: Map<string, string[]>          // package → fqn[]
  scopes: Map<string, FileScope>
  declarations: Map<string, string[]>      // 文件 → 该文件声明的类型
}
export function buildSymbolIndex(sources: readonly ProjectSource[]): SymbolIndex
export function resolveSimpleName(index: SymbolIndex, file: string, simple: string): { fqn?: string; how: 'local'|'explicit'|'samePackage'|'wildcard'|'ambiguous'|'unknown'; candidates: string[] }
export function resolveQualified(index: SymbolIndex, file: string, dotted: string): string | undefined
export function memberOwnerAt(index: SymbolIndex, file: string, offset: number): TypeSymbol | undefined
```

实现只踩已有的两个原语：`tokenizeSource()`（`toolkit/tokens.ts:100`）拿 token 流定位标识符（字符串、注释已被 mask 掉），`scan.ts` 的 `braceBalance` / `blockBody` 定声明边界。**不写语法分析器** —— 那会推翻 v2.5–v2.32 六轮「用 token 与边界，不用语法树」的判断（见 CHANGELOG 各节）。

遮蔽顺序即 Java 规则：同文件声明 > 显式 import > 同包 > 通配 import；落两条以上且不是同一个 fqn → `ambiguous`，交给调用方决定（rename 跳过并记录，不猜）。

### 3.2 `src/toolkit/rename.ts` 升维

- `RenameKind` 从 `'class'|'package'|'registryId'|'langKey'` 扩到再加 `'method'|'field'`。
- `class`：改的是「解析结果指向旧 fqn 的每一次出现」—— 声明处、`new`、类型位置、`X.class`、泛型参数、`@link` 之外的注释（注释与字符串由 token 层天然排除）。旧实现按字符串匹配（:174 一带的 `importPattern`）会连「不同包的同名类」一起改；新版逐处 `resolveSimpleName()` 校验。
- `method` / `field`：先用 `memberOwnerAt()` 定当前所在类型，只改「所属类型是目标（或目标的子类且成员是继承可见）」的调用点；同名但别的类不动。跨类调用依赖 import 解析出的 fqn。
- 结果里新增 `skipped: Array<{ file, line, reason: 'differentOwner'|'ambiguous'|'unresolved' }>`，并在 `data.skippedSummary` 给出计数 —— 让「没改」这件事可见，而不是静默少改。
- 文件改名（`class` 才做）与 import 重写沿用现有 `rewrite()` 机制，只是判定条件换成符号解析。

### 3.3 `src/forward/registry.ts` 跨文件

- 建一张项目级表：`DeferredRegister` 常量 → `{ declaringFile, registryKind, ownerType }`，扫描所有文件收集（现在只看声明所在文件，见 :183 注释）。
- `X.BLOCKS.register("id", …)` 的接收者先按 `symbols.ts` 解析到声明文件，再取该常量的 registry kind；解析不到 → `REGISTRY_UNRESOLVED_CONSTANT`（warning）而不是静默算作未知类型。
- 图边新增「跨类依赖」：注册条目 → 其构造/lambda 里引用到的、本项目声明的方块/物品类型（通过 `symbols.ts` 解析），用来回答「这个方块类型被哪些注册引用」。
- 现有 `REGISTRY_NO_ENTRIES` 等码不动。

---

## 4. 模块三：契约统一

### 4.1 规范参数与别名（7 个工具统一）

| 规范名 | 兼容的旧名 | 语义 |
| --- | --- | --- |
| `target` | `jarPath`（decompile/audit/bridge）、`root`（forward/toolkit/author/workspace）、`sourceDir`（bridge 的 library 侧） | 本次操作的主对象 |
| `compareTarget` | `compareWith`（forward/api-compat）、`compareJarPath`（audit bytecode-diff / mixin-conflict）、`libraryDir`（bridge search） | 对照侧 |
| `write` | `apply`（正向）、`dryRun`（**反向**） | 是否落盘 |

旧名保留为 deprecated 别名（可用、会在 `notes` 里留痕），文档标注 v3.0 推荐写法，v4 再删。

### 4.2 schema 文案收敛（可度量）

现状：7 个 `schema.ts` 共 81 KB，其中大量重复句（「Report what would change without writing anything.」在 toolkit 与 forward 各写一遍，`jarPath`/`root` 的说明在 7 处各写一遍）。v3 做法：

- 共享参数只在一处定义描述常量（`coerce.ts` 旁的 `COMMON_DESCRIPTIONS`），各 schema 引常量；
- 每个模式的独有参数才写长句，公共语义一句话带过；
- 弃用别名统一写成 `DEPRECATED_ALIAS_DESCRIPTION`（一句，含「use X instead」）。

**目标**：7 个 schema 文件总字节数从 81 KB 降到 ≤ 50 KB（≈ 38% 削减），并把这条写进测试：`features-v300.mjs` 断言总量上限。这是能防止文案重新膨胀的唯一办法。

### 4.3 信封与 SARIF 互通

见 1.2。补一条测试：对 7 个工具各取一份真实报告（可复用 `features-v300.mjs` 里现造的小工程），断言 `toEnvelope` 后 8 个顶层字段齐全，`toSarifLog()` 产出 `runs[0].results.length === findings.length` 且 `tool.driver.version === '3.0.0'`。

---

## 5. 模块四：MC 26.x 与 `verifyBuild`

### 5.1 目标

- `src/author/targets.ts`：`TARGETS` 加 `neoforge 26.1`（javaVersion 21、`moddev`、`neoforge.mods.toml`）、`fabric 26.1`（javaVersion 21、`loom`、`fabric.mod.json`）。
- `src/forward/types.ts`：`FORWARD_TARGETS` 加两项；`FORWARD_TARGET_SPECS` 同步（`mappings: 'none'`）。
- 26.1 的映射语义：`src/core/mappings.ts:762-766` 已经写着「26.1+ 不再发布 client mappings」，v3 把这条从「报错提示」升级为「正常路径」——`mappingsSource` 允许 `'none'`，`preflight` 不再输出 `E_MAPPINGS_MISSING`。

### 5.2 无混淆判定（`src/core/preflight.ts`）

新增 `obfuscation: { mode: 'none'|'mapped'|'obfuscated'; evidence: string[] }`，三条证据各自独立、至少两条成立才判 `none`：

1. 存在 `net/minecraft/client/main/Main.class`（可读的包路径本身即证据）；
2. 类名中「单字母短名」（`/a.class`、`/b/c.class`）占比 < 2%；
3. jar 里存在 `META-INF/MANIFEST.MF` 的 `Implementation-Title: Minecraft*` 或 `net/minecraft/` 下类数 > 500。

`obfuscation-pipeline` 在 `mode: 'none'` 时输出一段「无混淆原生环境，无需去混淆层」的判定，而不是继续分析「层」。

### 5.3 `verifyBuild`（`src/core/build-check.ts`，约 260 行）

```
探测顺序：./gradlew（存在且可执行）→ javac
javac 路径：$JAVA_HOME/bin/javac → PATH → 常见的 C:/Program Files/Java/*/bin/javac（Windows 专用兜底，Linux 上跳过）
执行：javac -d <tmp> -proc:none -Xlint:none @<argfile>   （argfile 拼源文件路径，绕开命令行长限制）
gradle：./gradlew --offline --quiet compileJava（没有 wrapper 就不走这条路，绝不联网）
超时：120 s（可配）；收到 signal 立刻 kill 进程树
```

产出：`BuildCompileError[] { file, line, column?, message, code? }`，映射成 `severity:"error"`、`code:"BUILD_COMPILE_ERROR"` 的 finding（`file`/`line` 直填，Agent 可直接跳转）。工具不可用时不报错，只留一条 note（`javac is not on PATH; verifyBuild skipped`）——**「测不了」不等于「通过」**。

接入点：`author/run.ts`（`scaffold` / `check`）、`forward/refactor.ts`（`refactor-patch`）、`forward/engineering/semantic-migrate.ts`。参数默认 `false`，只在 `write === true` 时执行；`dryRun` 下跑编译毫无意义（什么都没写）。

---

## 6. 文件改动清单

### 新增（7）

| 文件 | 行数（估） | 作用 |
| --- | --- | --- |
| `src/core/kotlin-metadata.ts` | ~520 | BitEncoding + ProtoReader + Km 视图 |
| `src/core/build-check.ts` | ~260 | `verifyBuild`：javac/gradlew 探测、编译、错误解析 |
| `src/toolkit/symbols.ts` | ~560 | 符号索引与名字解析 |
| `src/common/coerce.ts` | ~200 | 规范参数 + 别名 + 弃用留痕（吸收 `args.ts`） |
| `src/common/envelope.ts` | ~180 | `ReportEnvelope` + `toEnvelope` |
| `src/common/version.ts` | ~20 | `PLUGIN_VERSION` 单一源 |
| `test/features-v300.mjs` | ~900 | 五个模块的检查（第 7 节） |

### 修改（20）

| 文件 | 改动 |
| --- | --- |
| `src/forward/engineering/apisurface.ts` | `ApiType.kind` 加 `'typealias'` + `aliasTarget?`；`compiledMember` 接 metadata 丢 internal；`emptyKotlinFacade` 换判据；`extractJarSurface` 合成 alias |
| `src/forward/engineering/apicompat.ts` | `API_TYPEALIAS_REMOVED` / `API_TYPEALIAS_CHANGED` / `API_NULLABILITY_NARROWED` |
| `src/toolkit/rename.ts` | `RenameKind` 加 `method`/`field`；作用域校验替代字符串匹配；`skipped` 报告 |
| `src/toolkit/schema.ts` | rename 新 kinds；`target`/`write` 规范参数；文案收敛 |
| `src/forward/registry.ts` | 跨文件常量表；`REGISTRY_UNRESOLVED_CONSTANT`；跨类边 |
| `src/forward/types.ts` | `FORWARD_TARGETS` + specs 加 `neoforge 26.1` / `fabric 26.1` |
| `src/forward/schema.ts` | 新目标；`verifyBuild`；`target`/`compareTarget`/`write` 别名 |
| `src/forward/refactor.ts` | `verifyBuild` 调用点 |
| `src/forward/engineering/semantic-migrate.ts` | `verifyBuild` 调用点 |
| `src/author/targets.ts` | 两个 26.1 目标 |
| `src/author/schema.ts` | `verifyBuild`；`target`/`write` 别名 |
| `src/author/run.ts` | `scaffold`/`check` 的 `verifyBuild` 调用点 |
| `src/core/preflight.ts` | `obfuscation` 判定三证据 |
| `src/core/mappings.ts` | `mappingsSource: 'none'`；26.1 走正常路径 |
| `src/common/tiers.ts` | `toSarifLog` 吃 envelope；`driver.version` 用 `PLUGIN_VERSION` |
| `src/common/module.ts` | `ModuleReport.toolVersion`；`makeReport` 注入 |
| `src/tool/schema.ts`、`src/audit/schema.ts`、`src/bridge/schema.ts`、`src/workspace/schema.ts` | 规范参数 + 弃用别名 + 文案收敛 |
| `src/tool/execute.ts` | 出口处套 `toEnvelope`（不改内部 mode 分支） |
| `test/build-fixtures.mjs` | kotlin.Metadata 固件（stub 注解 + 独立编码器）；MC 26.1 无混淆 jar 固件 |
| `package.json` | `version: 3.0.0`；`features-v300` 脚本；接入 `npm test` 链 |
| 删除 `src/common/args.ts` | 并入 `coerce.ts`，改 21 处 import |

### 文档（5）

`README.md`（v3.0.0 + v2→v3 迁移指南 + 新契约表 + checks 计数）、`CHANGELOG.md`（`[3.0.0]` 完整条目）、`docs/maintenance/checklist.md`、`docs/reports/README.md`（checks 链，须同时改数字行与版本行两处）、`docs/FULL-SOURCE.md`（`node scripts/gen-full-source.mjs` 重生成）。

---

## 7. 测试计划与门禁

`test/features-v300.mjs`，五组、预计 **44 项**：

| 组 | 项数 | 覆盖 |
| --- | --- | --- |
| [1] Kotlin metadata | 12 | BitEncoding 往返与坏输入、varint/packed、`kind=2` FileFacade、typealias 还原、`HAS_DEFAULT_VALUE`、internal 过滤、空门面过滤、可空性方向、alias 双向比对、黄金向量、未知 kind 返回 undefined、`KOTLIN_JAR` 可选对拍 |
| [2] symbols / rename / registry | 10 | 同名不同包不改、通配 import、遮蔽顺序、method 改名、field 改名、ambiguous 跳过、skipped 报告、跨文件 DeferredRegister、未解析常量 finding、langKey 回归 |
| [3] 契约 | 8 | target 三别名等价、冲突报错、`write`/`apply`/`dryRun` 语义、弃用留痕进 notes、schema 总量上限、信封 8 字段、SARIF 吃 7 工具、`toolVersion` 一致 |
| [4] MC 26.1 | 5 | 目标解析、无混淆判定、不报 mappings 缺失、`obfuscation-pipeline` none、旧版行为不变 |
| [5] `verifyBuild` | 9 | javac 缺失降级、编译错误→`BUILD_COMPILE_ERROR`、成功无 finding、`write:false` 不跑、超时、gradlew 缺失走 javac、错误行号正确、多文件错误聚合、signal 中断 |

门禁（每次提交都要过）：

```
npm run typecheck && npm run vendor-check && npm test
```

期望终态：**68 套件 / 2035 + 44 = 2079 checks / 0 failed**（`set -o pipefail` 取 `npm test` 自身退出码；套件计数正则必须容前缀 `/^(?:.*?: )?(\d+) passed, (\d+) failed$/`）。

---

## 8. 提交切分

| # | 提交 | 内容 | 门禁 |
| --- | --- | --- | --- |
| 1 | `feat: v3.0.0 — envelope, canonical args` | `coerce.ts` / `envelope.ts` / `version.ts`；7 个 schema 收敛；`toSarifLog` | [3] 组 8 项 |
| 2 | `feat: v3.0.0 — kotlin metadata` | `kotlin-metadata.ts` + apisurface/apicompat + 固件 | [1] 组 12 项 |
| 3 | `feat: v3.0.0 — symbol index` | `symbols.ts` + rename + registry-graph | [2] 组 10 项 |
| 4 | `feat: v3.0.0 — mc 26.1 and verifyBuild` | targets、preflight、mappings、build-check | [4]+[5] 组 14 项 |
| 5 | `docs: v3.0.0` | README/CHANGELOG/checklist/reports + FULL-SOURCE + tag `v3.0.0` | 全量 |

`test/features-v300.mjs` 随第 1 次提交建立（先放 [3] 组，后续提交按组追加），避免最后一次提交塞 900 行测试。

---

## 9. 风险与需要拍板的点

1. **模块一的真实性边界**：本机无 `kotlinc`、无任何 Kotlin 产物，只能证「自洽 + 与真实 class 文件结构一致」，不能证「与 Kotlin 编译器输出一致」。缓解：`KOTLIN_JAR` 可选对拍 + 黄金向量 + CHANGELOG 写明边界。
2. **alias 进入 `ApiType` 会改变现有 `api-compat` 计数**：`test/features-v*.mjs` 里对 breaking/added 的若干期望值要跟着改（预计 4–6 处）。这是 v3 的预期破坏，不是回归。
3. **`write` 统一会让 `dryRun` 反向语义变得隐晦**：`dryRun: true` → `write: false` 的取反只在一处（`resolveWrite`）实现并配 4 条测试；文档给一张三者对照表。
4. **`verifyBuild` 的 120 s 超时**：CI 无 JDK 时全部跳过。是否接受「跳过而非失败」——我建议接受并留 note，否则没有 JDK 的机器永远红。
5. **schema 总量 ≤ 50 KB 的硬指标**：如果压不到，是放宽到 55 KB，还是允许某些模式保留长描述？我建议放宽到 55 KB，并把指标写成测试里的显式常量，便于将来调。

---

## 10. 不做的事（明确划界）

- 不写 Java/Kotlin 语法树解析器；符号索引仍建立在 token + 边界之上。
- 不引入任何第三方依赖，`vendor/` 仍只有四个反编译器 jar。
- 不重写 `src/tool/execute.ts` 的 24 个 mode 分支，只在出口套信封。
- 不为 v3 改任何既有的 `finding` 码语义（只新增三个 Kotlin 相关码与一个 `BUILD_COMPILE_ERROR`）。
- 不做 Kotlin 的 `@JvmOverloads` 生成入口在 metadata 侧的还原（那是编译产物，已在 v2.0.0 的注释里划界）。