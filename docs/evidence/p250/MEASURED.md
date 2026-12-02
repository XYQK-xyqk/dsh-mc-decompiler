# v2.5.0 前置实测：值类在函数类型里，以及顺手捞出来的两个家族

日期：2026-12-01
探针：`docs/evidence/p250/probe-v250.mjs`（只读，从 `D:/works` 跑 `node docs/evidence/p250/probe-v250.mjs`）
地面真值扫描：`docs/evidence/p250/nested-scan.mjs`（`javap` 读 69 个真 jar 里 131 个 `@JvmInline` 类）

---

## 一、你问的那件事：函数类型里的值类，现在就是对的

`fun takesFunction(f: (Meter) -> Unit)` 在 JVM 上是 `Function1<Ldemo/Meter;Lkotlin/Unit;>` —— 值类**当作类型实参用，装箱，写的是包装类名**，底层类型根本不进签名。

所以：

- `Meter` 的底层从 `Int` 改成 `Long` → 函数类型里**不报**，这是对的（字节码一字未变）。
- 但 `(Meter) -> Unit` 换成 `(Int) -> Unit` → **要报**，因为那是包装类 vs 原始类型。

**§2 的 17 行矩阵全部符合预期（17/17）**，一条都不用改。读数（`typesDiffer`，双向都测）：

| 形状 | differ |
| --- | --- |
| `(Meter)->Unit` vs `Function1<Meter,Unit>` | false（同一个签名两种拼写） |
| `(Meter)->Unit` vs `Function1<Int,Unit>` | true（包装类 vs 原始类型） |
| `(Meter)->Unit` vs `Function1<Integer,Unit>` | true（包装类 vs 装箱 Int，仍是两个类） |
| `() -> Meter` vs `Function0<Meter>` / `Function0<Int>` | false / true |
| `Meter.(Int)->Unit` vs `Function2<Meter,Int,Unit>` | false（接收者作第一个类型实参） |
| `suspend (Meter)->Meter` vs `Function2<Meter,Continuation<? super Meter>,Object>` | false |
| `List<(Meter)->Unit>` vs `List<Function1<Meter,Unit>>` | false（套在泛型里也一样） |
| `Meter` vs `Meter`，底层 Int→Long | **true**（直接取值时才折，才该报） |
| `(Meter)->Unit` vs `(Meter)->Unit`，底层 Int→Long | **false**（装箱，签名不变） |

真 jar 普查（foundation / animation / lifecycle / core-common 等）：**41 个成员的签名同时提到 `FunctionN` 与一个已知值类**，签名里一律写包装类名（`Offset`，不是 `long`）；`77` 个 mangled 名字里有 `9` 个签名含 `Function`。典型样本：

```
OverscrollEffect.applyToScroll-Rhakbz0(long, int, Function1<? super Offset,Offset>): long
OverscrollEffect.applyToFling-BMRW4eQ(long, Function2<? super Velocity,? super Continuation<? super Velocity>,?>, Continuation<? super Unit>): Object
```

第一行是**同一个值类在两种位置同时出现**：直接取值时是 `long`（内联），当类型实参时是 `Offset`（装箱）。本仓库对这两种位置的处理各自都对 —— 它的 mangling 由 v2.3.0 的两轮名字匹配兜住。

## 二、探针顺手捞出来的两个家族（这才是本轮真正能修的东西）

`valueClassUnderlyings()` 记的是**声明里写的那个类型**，不是编译器最终的表示。两种情况它就不是终态：

### 家族 1：值类的底层是另一个值类（传递内联）

```kotlin
@JvmInline value class Meter(val value: Int)
@JvmInline value class Outer(val inner: Meter)
```

`take(o: Outer)` 在字节码里是 `take(int)` —— 传递内联。表里记 `Outer=Meter`，折叠只跳一层 → 停在 `Meter` → 与 jar 的 `int` 不等 → **假报**。

实测 `2/7 as intended`（§5），其中：

| 比较 | 字节码事实 | 现在 |
| --- | --- | --- |
| `Outer` vs `int` | 同一个 | ❌ 报 |
| `Outer` vs `Meter` | 两个都erase成 `int` | ❌ 报 |
| `Outer` vs `Integer` | 包装类 vs 原始 | ✅ 报（对） |

依据：[KEEP-0104](https://github.com/Kotlin/KEEP/blob/main/proposals/KEEP-0104-inline-classes.md) 明写 `IC2`（底层是 `IC`）的映射规则是「→ mapped type of `IC`」，即一路映射到底。

### 家族 2：底层是类型参数 → 擦成 `Object`（或上界）

```kotlin
@JvmInline value class UserId<T>(val value: T)
```

表里记 `UserId=T`，而 `T` 根本不是类型名。`UserId<String>` 带 `<>` 又被 `foldValueClass` 的 `includes('<')` 短路 → 原样留着 → 与 jar 的 `Object` 不等 → **假报**。

**这是实测的，不是推的**：真 stdlib 里 `kotlin.Result<T>` 的字段描述符是 `Ljava/lang/Object;`，而 Kotlin 声明 `fun <T> throwOnFailure(result: Result<T>)` 编译出来是：

```
public static final void throwOnFailure(java.lang.Object);
    descriptor: (Ljava/lang/Object;)V
```

有上界时按文档走：「maps it to `Any?` or, generally, to the upper bound」。所以 `Bounded<Int>`（`T : Number`）应折成 `Number`，现在是原样留着 → 假报。

这个家族在野外**真实存在**：69 个 jar / 131 个 `@JvmInline` 类里，字段是 `Object` 的 7 个 —— `kotlin.Result`、`kotlinx.coroutines.channels.ChannelResult`、`InlineList`、`SegmentOrClosed`、`AtomicfuKt` 里的 `StableValue` 等。

### 家族 3（不确定，建议不动）：可空 + 引用型底层

`value class StrId(val value: String)` 的 `StrId?` 到底写成 `String` 还是包装类 `Ldemo/StrId;`？KEEP 只给了「底层也是值类」那种嵌套情形的规则，普通情形没有一句能直接引用的话，本机也没有 `kotlinc` 可以实测。§6 里这条是唯一一条不确定的，建议**保持现状（`?` 一律不折）并写进边界**。

## 三、现状汇总

| 段落 | 内容 | 读数 |
| --- | --- | --- |
| §2 | 值类在函数类型里（17 行） | **17/17 对**，无需改动 |
| §4 | 表里出现的四种底层 | 3/6 |
| §5 | 传递内联 + 泛型底层（7 行） | 2/7 |
| §6 | 可空值类（5 行） | 4/5，剩一条不确定 |

## 四、修法草案（若要开工）

1. `foldValueClass()`：改成**循环到不动点**（带 visited 防环），并对带 `<>` 的类型先剥实参再查表（泛型底层的擦除与实参无关）。
2. `declared.valueClass` 的取值处（`apisurface.ts` 的 `extractKotlin`，约 `:1985`）：底层若是本类型的类型参数，改记它的**上界**，无上界记 `Object`。
3. 可空保持不折，写进文件头与 README 的「追加限制」。
4. 新增 `test/features-v250.mjs`：§2 的 17 行（钉住已有的正确行为）+ §5 的 5 行（钉住新修）+ 一条源码对自己 jar 的端到端（Java fixture 写擦除后的描述符，0 breaking）。

改动面很小：`foldValueClass` 一个函数 + 一处记表 + 新套件，不动任何工具名 / 模式名 / 参数名 / 错误码。