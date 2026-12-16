# v2 → v3 迁移指南

v3.0.0 是主版本：**参数名、报告形状、三处读取行为**变了。旧调用绝大多数仍然能跑 —— 旧参数名会被解析并在报告的 `notes` 里告诉你新写法 —— 但下面四类调用需要看一眼。

---

## 1. 参数名：旧的还能用，新的才是契约

| 旧写法 | v3 规范名 | 状态 |
| --- | --- | --- |
| `jarPath`（`decompile_mc_mod_jar`） | `target` | 旧名 deprecated，仍解析 |
| `jarPath` / `root` / `sourceDir`（`mc_mod_audit`） | `target` | 旧名 deprecated，仍解析 |
| `root`（`mc_mod_bridge`） | `target` | 旧名 deprecated，仍解析 |
| `compareWith` | `compareTarget` | 旧名 deprecated，仍解析 |
| `compareJarPath` | `compareTarget` | 旧名 deprecated，仍解析 |
| `libraryDir` | `compareTarget` | 旧名 deprecated，仍解析 |
| `right` / `rightPath`（`mc_mod_toolkit`） | `compareTarget` | 旧名 deprecated，仍解析 |
| `apply: true` | `write: true` | 同义，旧名 deprecated |
| `dryRun: true` | `write: false` | **取反**，旧名 deprecated |
| `dryRun: false` | `write: true` | **取反**，旧名 deprecated |

两条硬规则：

- **规范名与别名给不同值 → `E_BAD_ARGUMENT`**，不猜你要哪个。例如 `{ target: 'a.jar', jarPath: 'b.jar' }` 直接报错。
- **`write` 与 `dryRun` 互相矛盾 → `E_BAD_ARGUMENT`**。例如 `{ write: true, dryRun: true }`。

`mc_mod_forward` 与 `mc_mod_toolkit` 保留 `root` 作为路径参数，**没有** `target`：这两个工具的 `target` 早就是 loader/MC 版本枚举（`'neoforge 1.21.1'`），再当路径用会产生歧义。它们只接 `compareTarget` 与 `write`。

`mc_mod_workspace` 保留 `root` / `jarPath`，因为它的 `path` 按 `action` 有不同含义（报告、日志、要导出的 JSON）。

### 迁移动作

```diff
- { mode: 'preflight', jarPath: 'D:/mods/mymod.jar', dryRun: true }
+ { mode: 'preflight', target: 'D:/mods/mymod.jar' }
```

```diff
- { mode: 'api-compat', root: 'D:/proj', compareWith: 'D:/old-src', dryRun: true }
+ { mode: 'api-compat', root: 'D:/proj', compareTarget: 'D:/old-src', write: false }
```

如果下游代码读报告里的 `notes`，v2 里它只在少数模式下出现；v3 里它是「你把旧名字用了一次」的唯一回执。

---

## 2. 报告形状：七个工具共用一份信封

每个工具的返回值现在都有一组相同的顶层字段：

```
toolVersion   '3.0.0'
tool          'decompile_mc_mod_jar' | 'mc_mod_audit' | ... （7 个之一）
ok            布尔；包着哪些错误算致命
mode          模式名
summary       一句话
findings      归一化的 ModuleFinding[]
data          工具自己的结构化数据
nextSteps     建议的下一步
```

另外保留 `copyrightNotice` 与 `notes`。

**要动的两种调用方：**

1. **自己拼 `ModuleReport` 的**（测试、脚本、外部集成）：`toolVersion` 现在是必填字段，`makeReport()` 已经帮你填，手写对象会编译失败或 schema 校验失败。
2. **解析 `decompile_mc_mod_jar` 返回值的**：原生段落（`jar`、`preflight`、`output`、`mappings`……）**仍在顶层**，没有挪进 `data`。信封是套上去的，不是重写的 —— `data` 是空对象，理由是整份反编译报告有几百 KB，复制进 `data` 等于在 JSON 里存两遍。

SARIF 现在两种报告都吃得下（`toSarifLog(report | envelope)`），驱动名带上工具名（`dsh-mc-decompiler/mc_mod_audit`），版本只有一个源（`src/common/version.ts`）。

---

## 3. 行为变化：四处会改变读数

### 3.1 `typealias` 现在是一条类型条目

v2 把 `typealias RegistryRef = RegistryObject<Block>` 无条件展开成 `RegistryObject<Block>`，源码侧与 jar 侧都看不见这条声明。v3 里它是一条 `kind: 'typealias'`、**成员为空**的类型条目，使用时仍然展开（`Holder.get` 的类型还是 `RegistryObject<Block>`）。

- 别名**搬家**或**删除**不算 breaking（`API_TYPEALIAS_REMOVED` 是 warning）；
- 三条 v2 断言因此翻转：`features-v180`「typealias 不产生自己的类型」、`features-v190`「typealias 声明本身不是类型」、`features-v2230`「只有 typealias，没有 class 文件载体」。

### 3.2 Kotlin 可空性只在两侧都声明时才报

`String? → String` 现在报 `API_NULLABILITY_NARROWED`（warning），但只在**两侧都有标记**时。可空性存在 `member.nullability`，**不在** `member.type` / `member.params` —— 描述符看不见它，`canonicalType()` 也一直故意抹掉它，因为 Java↔Kotlin 的每一次比较都是关于「编译后的调用方链接到什么」。表达类型的函数、jar 侧没有标记的成员，都不报。

### 3.3 `rename` 只改解析到那个声明的地方

v2 的 class 改名是**全项目文本替换**：项目里有两个 `Helper` 时，改一个会连着改另一个包的。v3 建符号索引（包名、显式/通配 `import`、声明与作用域），只改「声明它的文件」与「`import` / 同包 / 通配解析到它的文件」，同名的其他类不动并进警告列表。方法名与字段名也进了 `renameKind`。

### 3.4 `registry-graph` 认跨文件常量

`ModItems.ITEMS` 这类常量在另一个文件里声明时，v2 的节点会因为「本文件没有 `DeferredRegister`」被丢掉。v3 建项目级常量表，跨文件常量不再丢节点，`ModBlocks.RUBY_BLOCK` 这样的引用连出跨类边。

---

## 4. 新能力（不迁移也能用）

- **26.1 目标**：`neoforge 26.1` / `fabric 26.1`，Java 25，`obfuscated: false`；v3.1.0 起工具链校准为 NeoForge ModDevGradle `2.0.148`（loader `26.1.0`）、Fabric Loom `net.fabricmc.fabric-loom` `1.15-SNAPSHOT`（loader `0.18.4`、Fabric API `0.144.1+26.1`）、Gradle wrapper `9.4.0`。26.1 起产物不再混淆，`preflight` 给 `NATIVE_UNOBFUSCATED` 而不是让你去找 client mappings，`obfuscation-pipeline` 给 `PIPELINE_NATIVE_UNOBFUSCATED`。
- **`verifyBuild`**：`author_mc_mod_code`（scaffold·check）与 `mc_mod_forward`（refactor-patch·semantic-migrate）的可选参数，默认 false。开它且确实写了盘时，用本机 `javac` 编一遍，**只报解析器诊断**（`BUILD_COMPILE_ERROR` 带 `file:line`），`cannot find symbol` 只计数进 notes；没有 JDK 是 `BUILD_CHECK_SKIPPED`（info），不是失败。

---

## 5. 一句话检查表

- [ ] 还在用 `jarPath` / `compareWith` / `apply` / `dryRun` 的地方，换成 `target` / `compareTarget` / `write`。
- [ ] 自己构造 `ModuleReport` 的地方，补 `toolVersion`。
- [ ] 断言 `typealias` 不产生类型的测试，改成断言它产生一条无成员条目。
- [ ] 依赖 `rename` 改全项目文本的测试，改成断言「同名但解析到别的类的文件没动」。
- [ ] 依赖「26.1 要 client mappings」的流水线，去掉映射表这一步。