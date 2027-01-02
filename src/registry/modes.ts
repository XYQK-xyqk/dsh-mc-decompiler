/**
 * v4.0.0 mode registry — the single inventory of the 7 tools × 105 modes.
 *
 * Every entry answers three routing questions before any middleware exists:
 *   - `inputKind`      what target the mode consumes: a compiled jar, a project
 *                      workspace, or either side (decompiled trees count as
 *                      workspace input).
 *   - `analysisLayer`  what evidence the mode reads: `bytecode` = compiled/jar
 *                      side (class files, jar metadata and jar resources);
 *                      `ast-source` = project/source side (Java/Kotlin sources,
 *                      config, lang, logs, resource files); `hybrid` = reads
 *                      both sides, or accepts either side.
 *   - `overlaps`       which other modes answer (part of) the same question.
 *                      Each overlap names a cluster in `OVERLAP_CLUSTERS`; the
 *                      cluster records the one suggested authoritative owner.
 *
 * This file is pure data: no imports from tool internals, so both the routing
 * middleware and the tools can import it without creating a cycle. The v3
 * mode arrays stay where they are until phase 2 wires them to this registry.
 */

export const TOOL_NAMES = [
  'decompile_mc_mod_jar',
  'author_mc_mod_code',
  'mc_mod_toolkit',
  'mc_mod_audit',
  'mc_mod_forward',
  'mc_mod_bridge',
  'mc_mod_workspace',
] as const

export type ToolName = (typeof TOOL_NAMES)[number]

/** What a mode consumes. Decompiled source trees count as `workspace`. */
export type InputKind = 'jar' | 'workspace' | 'both'

/**
 * What evidence a mode reads.
 * - `bytecode`: compiled artifacts — class files, and the metadata/resources a jar carries.
 * - `ast-source`: a project tree — Java/Kotlin source, config, lang, logs, resource files.
 * - `hybrid`: reads both sides, or accepts either side (e.g. `diff`, `api-compat`).
 */
export type AnalysisLayer = 'bytecode' | 'ast-source' | 'hybrid'

/**
 * How two modes overlap:
 * - `duplicate`      same question, same layer, comparable depth → one owner.
 * - `subset`         this mode is a narrower view of the counterpart.
 * - `superset`       this mode includes the counterpart's question.
 * - `complementary`  different steps of one workflow; both stay, boundaries documented.
 * - `shared-engine`  different outputs over one engine/parser; not a functional duplicate.
 * - `distinct-layer` adjacent name or question, but jar side vs source side; both stay.
 */
export type OverlapRelation = 'duplicate' | 'subset' | 'superset' | 'complementary' | 'shared-engine' | 'distinct-layer'

export type ModeRef = `${ToolName}/${string}`

export interface ModeOverlap {
  /** Id of the cluster in {@link OVERLAP_CLUSTERS}; the cluster names the single authority. */
  cluster: string
  /** The other modes this entry overlaps with inside that cluster. */
  with: readonly ModeRef[]
  relation: OverlapRelation
  /** One sentence stating what the overlap is and the boundary that stays. */
  note: string
}

export interface ModeEntry {
  name: string
  tool: ToolName
  inputKind: InputKind
  analysisLayer: AnalysisLayer
  overlaps: readonly ModeOverlap[]
  /** Optional caveat that does not fit the matrix (e.g. a mode needs no target argument). */
  note?: string
}

export type DispositionAction =
  | 'authority' // the one suggested owner of the cluster question
  | 'keep' // stays as a distinct step or its own layer
  | 'narrow' // stays, but scope is narrowed to what the owner does not cover
  | 'redirect' // compatibility name routed to the owner (phase 2 middleware)
  | 'alias' // kept as an alias / output view of the owner
  | 'absorb' // folded into the owner

export interface ClusterDisposition {
  mode: ModeRef
  action: DispositionAction
  note: string
}

export interface OverlapCluster {
  id: string
  /** The shared question in one line. */
  question: string
  /**
   * The suggested single authoritative owner. `null` means the cluster is only a
   * boundary note (distinct layers or different phases) and both sides stay.
   */
  authority: ModeRef | null
  dispositions: readonly ClusterDisposition[]
}

/**
 * The v3 → v4 convergence map. Every id referenced by `MODE_REGISTRY[].overlaps`
 * appears here once. `authority` is the single owner we suggest; the remaining
 * entries say whether they stay, narrow, or become redirects/aliases in phase 2.
 */
export const OVERLAP_CLUSTERS: readonly OverlapCluster[] = [
  {
    id: 'jar-risk',
    question: '这个 jar 风险多大，值不值得反编译',
    authority: 'mc_mod_audit/risk-report',
    dispositions: [
      { mode: 'mc_mod_audit/risk-report', action: 'authority', note: '分级风险结论的唯一权威：scanRisks + 加密 + 混淆评级 → A–F / 0–100 + Markdown 档案。' },
      { mode: 'decompile_mc_mod_jar/risks', action: 'redirect', note: '未分级的子集，risk-report 已复用同一 scanRisks；v4 重定向到 runAudit(risk-report)。' },
      { mode: 'decompile_mc_mod_jar/preflight', action: 'keep', note: '保留为反编译前的 go/no-go 闸门（zip/loader/加密拦截），不再承担分级结论。' },
      { mode: 'decompile_mc_mod_jar/inspect', action: 'keep', note: '保留为轻量身份卡；preflight 返回其全部字段再附加风险。' },
      { mode: 'mc_mod_audit/obfuscation', action: 'keep', note: '混淆分类作为 risk-report 的输入项保留。' },
    ],
  },
  {
    id: 'obfuscation',
    question: '混淆/加固到了什么程度、由哪些层组成',
    authority: 'mc_mod_audit/obfuscation-pipeline',
    dispositions: [
      { mode: 'mc_mod_audit/obfuscation-pipeline', action: 'authority', note: '逐层拆解 + 0–100 加固评分 + 难点清单。' },
      { mode: 'mc_mod_audit/obfuscation', action: 'narrow', note: '保留为快速单值分类/难度分；结论以 pipeline 为准，可成为其摘要视图。' },
      { mode: 'mc_mod_audit/flatten-recover', action: 'keep', note: '控制流层还原阶段（检测后的反转），VM dispatch 明确不支持。' },
      { mode: 'decompile_mc_mod_jar/preflight', action: 'keep', note: '只做闸门级加固/加密初筛。' },
    ],
  },
  {
    id: 'native-scan',
    question: '哪些代码触达 native / JNI',
    authority: 'mc_mod_audit/native',
    dispositions: [
      { mode: 'mc_mod_audit/native', action: 'authority', note: 'JNI 签名、调用类、System.load、捆绑 .dll/.so 的全量清单。' },
      { mode: 'decompile_mc_mod_jar/risks', action: 'narrow', note: 'risks 中 native 类别仅是初筛，被 risk-report/native 取代。' },
    ],
  },
  {
    id: 'reflection-scan',
    question: '哪些代码使用反射 / 动态成员访问',
    authority: 'mc_mod_audit/reflection',
    dispositions: [
      { mode: 'mc_mod_audit/reflection', action: 'authority', note: 'Class.forName、Method.invoke、setAccessible、MethodHandles 全量调用点与按类动态链。' },
      { mode: 'decompile_mc_mod_jar/risks', action: 'narrow', note: 'risks 中 reflection 类别仅是初筛。' },
    ],
  },
  {
    id: 'classloader-scan',
    question: '哪些代码自定义类加载 / 动态注入',
    authority: 'mc_mod_audit/classloader',
    dispositions: [
      { mode: 'mc_mod_audit/classloader', action: 'authority', note: '自定义 ClassLoader 子类、defineClass、动态注入链全量清单。' },
      { mode: 'decompile_mc_mod_jar/risks', action: 'narrow', note: 'risks 中 classloader 类别仅是初筛。' },
    ],
  },
  {
    id: 'strings',
    question: 'jar 里有哪些字符串、哪些被隐藏了',
    authority: 'mc_mod_audit/strings',
    dispositions: [
      { mode: 'mc_mod_audit/strings', action: 'authority', note: '静态字符串解析：解密方法调用点、加密字面量样本、明文线索；并吸收完整字面量清单。' },
      { mode: 'decompile_mc_mod_jar/strings', action: 'redirect', note: '只列常量池字面量（去重排序、可导出），是 audit.strings 的子集；v4 重定向/并入审计。' },
      { mode: 'mc_mod_audit/encrypted-constants', action: 'keep', note: '恢复阶段：数组拆分、常量 key xor、分段 base64，计算 key 只报 ENC_UNRESOLVED。' },
      { mode: 'mc_mod_audit/interpret', action: 'keep', note: '恢复阶段：简单解密器有界静态模拟；强保护只标不支持。' },
    ],
  },
  {
    id: 'mixin',
    question: 'Mixin 注入了什么、是否冲突、链路怎么走',
    authority: 'decompile_mc_mod_jar/mixin',
    dispositions: [
      { mode: 'decompile_mc_mod_jar/mixin', action: 'authority', note: '注入清单（目标类、@At、Hook 方法、优先级、cancellable）的权威；冲突与追踪共用这份抽取结果。' },
      { mode: 'mc_mod_audit/mixin-conflict', action: 'keep', note: '冲突判定：同目标同 @At、@Overwrite 压钩子、跨 jar 同名 mixin 类。' },
      { mode: 'mc_mod_audit/mixin-trace', action: 'keep', note: '四泳道链路追踪（vanilla 目标→注入→mod 逻辑→出 jar 调用）。' },
    ],
  },
  {
    id: 'class-graph',
    question: '类之间是什么关系（继承/实现/调用/契约）',
    authority: 'decompile_mc_mod_jar/graph',
    dispositions: [
      { mode: 'decompile_mc_mod_jar/graph', action: 'authority', note: '整 jar 的继承/实现/调用/构造四类边，Mermaid 输出。' },
      { mode: 'decompile_mc_mod_jar/uml', action: 'absorb', note: '只画继承/实现边（PlantUML + Markdown）；v4.1 已吸收为 graph 的 umlFormat 输出（graph 同时返回 uml 视图），旧 mode 保留为兼容别名。' },
      { mode: 'mc_mod_audit/callchain', action: 'keep', note: '单类出发的类级调用图（含出 jar 边），是其问题的权威视图。' },
      { mode: 'mc_mod_audit/impl-graph', action: 'keep', note: '接口/抽象类实现契约图（含未实现抽象方法检查），是其问题的权威视图。' },
      { mode: 'mc_mod_audit/arch-map', action: 'keep', note: '按包折叠的多层级架构图，见 architecture 集群。' },
    ],
  },
  {
    id: 'class-inspection',
    question: '只读查看一个类/方法的结构与字节码',
    authority: null,
    dispositions: [
      { mode: 'decompile_mc_mod_jar/structure', action: 'keep', note: '成员级大纲（常量池/签名/父类/接口/@Mixin），不需要 Java。' },
      { mode: 'decompile_mc_mod_jar/bytecode', action: 'keep', note: '指令级 javap 形清单，反编译失败时定位。' },
      { mode: 'mc_mod_audit/cfg', action: 'keep', note: '方法级 CFG（基本块/分支/异常边/圈复杂度）。' },
    ],
  },
  {
    id: 'architecture',
    question: '包/模块级架构图（按层）',
    authority: null,
    dispositions: [
      { mode: 'mc_mod_audit/arch-map', action: 'keep', note: '字节码层权威：jar 的包级多层级 Mermaid、入口点、孤立包。' },
      { mode: 'mc_mod_toolkit/arch', action: 'keep', note: '源码层权威：包依赖图 + 包环 + 过大（god）类。' },
    ],
  },
  {
    id: 'api-surface',
    question: '公共 API 表面是什么、跨版本是否破坏调用方、如何出文档',
    authority: 'mc_mod_forward/api-compat',
    dispositions: [
      { mode: 'mc_mod_forward/api-compat', action: 'authority', note: 'API 表面模型与破坏性变更判定的唯一权威，基于共享 apisurface.ts（Java/Kotlin，旧侧可读 jar）。' },
      { mode: 'mc_mod_bridge/version-diff', action: 'redirect', note: '同为跨版本 API 破坏判定，但用自带粗解析器；v4 重定向/别名为 api-compat。' },
      { mode: 'mc_mod_forward/mkdocs', action: 'keep', note: 'API 文档站点（Javadoc→MkDocs，每导出类型一页）的权威，消费 apisurface.extractApi。' },
      { mode: 'mc_mod_toolkit/api', action: 'narrow', note: 'v4.1 已收窄：改为复用 forward engineering apisurface 提取器，只保留扁平表单 API.md 输出格式；旧 parseJava 路径不再主导。' },
      { mode: 'mc_mod_forward/semver', action: 'keep', note: '下游消费者：按 surface 差异推荐 SemVer 升级并查跨文件版本冲突。' },
    ],
  },
  {
    id: 'source-diff',
    question: '两棵源码树改了什么（文本/形状）',
    authority: 'decompile_mc_mod_jar/diff',
    dispositions: [
      { mode: 'decompile_mc_mod_jar/diff', action: 'authority', note: '逐文件逐行 hunk + HTML 的源码文本差异权威。' },
      { mode: 'mc_mod_toolkit/changelog', action: 'alias', note: '按内容哈希统计增删行并渲染 Keep-a-Changelog Markdown；收敛为 diff 引擎的 Markdown 视图。' },
      { mode: 'mc_mod_bridge/semantic-diff', action: 'keep', note: '按方法形状判 identical/rewrite/modified/logic-changed，是其问题权威。' },
    ],
  },
  {
    id: 'compiled-diff',
    question: '两个编译产物/版本之间变了什么',
    authority: 'mc_mod_audit/bytecode-diff',
    dispositions: [
      { mode: 'mc_mod_audit/bytecode-diff', action: 'authority', note: '常量池/成员/方法体摘要/访问标志/major version 的字节码级差异。' },
      { mode: 'decompile_mc_mod_jar/changelog', action: 'keep', note: '读 jar 内 CHANGELOG 或两 jar 条目级增删的结构性变更记录，与字节码级 diff 互补。' },
      { mode: 'mc_mod_bridge/version-diff', action: 'keep', note: '目标其实是 jar 时的跨层落点（更旧树的 sourceDir→compareTarget，较新树的 target 保持 target，转发到字节码 diff）；目标为源码树时仍归 api-surface 的 api-compat。' },
    ],
  },
  {
    id: 'rules',
    question: '用 JSON 规则描述“什么是问题代码”并执行',
    authority: 'mc_mod_audit/semantic-rules',
    dispositions: [
      { mode: 'mc_mod_audit/semantic-rules', action: 'authority', note: '单一规则评估权威：requires/forbids/tainted/sequence + 自定义 rulesPath/exportRules。' },
      { mode: 'mc_mod_audit/rules', action: 'narrow', note: 'string/member/class 作用域的模式规则，收敛为 semantic-rules dialect="pattern"（v4.1 已落地，旧 mode 兼容保留）。' },
      { mode: 'mc_mod_audit/bytecode-rules', action: 'narrow', note: '多步调用序列 DSL，收敛为 semantic-rules dialect="sequence"（v4.1 已落地，旧 mode 兼容保留）。' },
      { mode: 'mc_mod_bridge/guard', action: 'keep', note: '同一规则库的源码侧投影（写 mc-mod-guard-rules.json 并 lint 工程）。' },
    ],
  },
  {
    id: 'dataflow',
    question: '一个值从种子传播到哪里 / 外部输入是否到危险汇点',
    authority: 'mc_mod_audit/dataflow',
    dispositions: [
      { mode: 'mc_mod_audit/dataflow', action: 'authority', note: '字面量种子跨方法跨类的实参传播图（线性栈效应模型，遇不可建模指令记账不猜）。' },
      { mode: 'mc_mod_audit/constants', action: 'absorb', note: '字面量全部使用点 + 调用方方法；v4.1 已收敛为 dataflow view="usages"，旧 mode 兼容保留。' },
      { mode: 'mc_mod_audit/taint-flow', action: 'keep', note: 'source→sink 污点链（区分已验证/未验证）的问题权威，与 dataflow 共享线性抽象解释骨架。' },
      { mode: 'mc_mod_audit/semantic-rules', action: 'keep', note: '规则检测层，复用 scanMethodFlow。' },
    ],
  },
  {
    id: 'crash-triage',
    question: '从错误样本/日志定位原因',
    authority: 'mc_mod_workspace/explain',
    dispositions: [
      { mode: 'mc_mod_workspace/explain', action: 'authority', note: '错误样本的统一分诊入口与根因链权威（observation→hypothesis→check→fix + 工程内符号定位）。' },
      { mode: 'mc_mod_toolkit/logs', action: 'keep', note: 'latest.log / crash report 解析与 10 条规则，作为 explain 的日志阶段。' },
      { mode: 'mc_mod_audit/locate', action: 'keep', note: '把堆栈帧/locale 样本匹配到 jar 内候选类/方法/字面量，作为 explain 的字节码阶段。' },
    ],
  },
  {
    id: 'release-readiness',
    question: '这个模组现在能不能发版',
    authority: 'mc_mod_forward/release-check',
    dispositions: [
      { mode: 'mc_mod_forward/release-check', action: 'authority', note: '发布就绪的总闸门与唯一发布结论；已调用 precheckPack，应统一编排其余阶段而非复制规则。' },
      { mode: 'mc_mod_toolkit/packcheck', action: 'keep', note: '打包完整性预检（重复注册/缺 lang/model/recipe/占位符/元数据/MC 范围），作为 release-check 的一个 stage 保留。' },
      { mode: 'mc_mod_toolkit/toml', action: 'keep', note: 'mods.toml / neoforge.mods.toml 结构校验的权威，被 release-check/packcheck 复用。' },
      { mode: 'mc_mod_forward/dependency-check', action: 'keep', note: 'Gradle 坐标/loader 混用/MC 版本/重复 registry id 冲突的权威。' },
      { mode: 'mc_mod_forward/recipe-audit', action: 'keep', note: '配方 JSON 合法性权威。' },
      { mode: 'mc_mod_forward/cross-platform-precheck', action: 'keep', note: '多目标共享源码线级危害权威。' },
    ],
  },
  {
    id: 'registry-integrity',
    question: '注册项之间的引用与配套资源是否完整',
    authority: 'mc_mod_forward/registry-graph',
    dispositions: [
      { mode: 'mc_mod_forward/registry-graph', action: 'authority', note: '注册引用事实权威：节点/引用边/孤立注册/静态初始化环/无模型。' },
      { mode: 'mc_mod_toolkit/assets', action: 'keep', note: '从注册声明生成 blockstate/model/lang/recipe，消费注册事实。' },
      { mode: 'mc_mod_forward/dependency-check', action: 'keep', note: '保留并作为“跨文件重复 registry id”冲突规则的权威。' },
      { mode: 'mc_mod_toolkit/packcheck', action: 'narrow', note: 'v4.1 已收窄：仍作为合并打包 gate/stage，overlap 委托记录到 data.delegatedOverlaps：DUPLICATE_REGISTRATION→dependency-check、lang→langcheck、model→registry-graph。' },
    ],
  },
  {
    id: 'locale',
    question: '多语言键是否齐全/一致，如何补全',
    authority: 'mc_mod_toolkit/langcheck',
    dispositions: [
      { mode: 'mc_mod_toolkit/langcheck', action: 'authority', note: '缺失键、locale parity、占位符不匹配、未用键审计的权威。' },
      { mode: 'mc_mod_forward/translate', action: 'keep', note: '按源 locale + 翻译表补全/同步并逐条统计回退；应消费 langcheck 的 parity 结果。' },
    ],
  },
  {
    id: 'assets',
    question: '贴图/模型资源是否完整、是否该优化体积',
    authority: 'mc_mod_toolkit/textures',
    dispositions: [
      { mode: 'mc_mod_toolkit/textures', action: 'authority', note: '贴图/模型引用完整性（缺失贴图/父模型、未引用贴图）的权威。' },
      { mode: 'mc_mod_forward/pack-optimize', action: 'keep', note: '体积优化权威（无损 PNG 再压缩、重复、过大、缺失/孤立模型报告）；应复用 textures 的引用检查。' },
    ],
  },
  {
    id: 'test-generation',
    question: '从现有源码生成 JUnit 测试',
    authority: 'mc_mod_forward/branch-tests',
    dispositions: [
      { mode: 'mc_mod_forward/branch-tests', action: 'authority', note: 'JUnit 边界用例生成权威：真实比较/null/switch 分支 → 边界三元组 → 反射调用真实方法，断言留 TODO。' },
      { mode: 'mc_mod_toolkit/junittest', action: 'narrow', note: 'v4.1 已收窄为 @GameTest 骨架角色（data.role="game-test-skeleton"）；JUnit 用例角色归 forward branch-tests，旧 JUnit 模板为 4.x 兼容保留。' },
    ],
  },
  {
    id: 'module-split',
    question: '单体模组拆成多模块',
    authority: 'mc_mod_forward/split-modules',
    dispositions: [
      { mode: 'mc_mod_forward/split-modules', action: 'authority', note: '拆分方案 + settings.gradle/每模块构建脚本（只提案、不动文件）。' },
      { mode: 'mc_mod_toolkit/splitmerge', action: 'keep', note: '物理执行：split 复制包到新树 / merge 导入其他工程并报冲突；split-modules 应调用它落盘。' },
    ],
  },
  {
    id: 'multiloader',
    question: '多 loader / 多版本工程的 Gradle 布局布线',
    authority: 'mc_mod_forward/build-matrix',
    dispositions: [
      { mode: 'mc_mod_forward/build-matrix', action: 'authority', note: '多版本 × 多 loader Gradle 矩阵布线的权威（已有工程）。' },
      { mode: 'mc_mod_forward/multiloader', action: 'keep', note: '新工程多 loader 初始骨架（common/+forge/+neoforge/+IPlatform）的权威。' },
      { mode: 'mc_mod_forward/platform-wrapper', action: 'keep', note: 'IPlatform seam + 每 loader 实现 + META-INF/services 的权威；multiloader 复用。' },
      { mode: 'author_mc_mod_code/scaffold', action: 'keep', note: '单 loader/单目标可导入工程骨架的权威。' },
    ],
  },
  {
    id: 'migration',
    question: '升级 loader / MC 版本要改什么',
    authority: null,
    dispositions: [
      { mode: 'mc_mod_toolkit/migrate', action: 'keep', note: '机械补丁权威：import/API 规则 + 版本规则，逐行 before/after 补丁，write:true 才落盘。' },
      { mode: 'mc_mod_forward/semantic-migrate', action: 'keep', note: '行为变化权威：重命名看不见的语义变更 + 重构方案与工作量排序。' },
      { mode: 'mc_mod_forward/cross-platform-precheck', action: 'keep', note: '多目标共享源码的线级危害权威。' },
    ],
  },
  {
    id: 'author-check',
    question: '源码里有没有目标 API / loader import / Java 级别的坑',
    authority: 'mc_mod_forward/cross-platform-precheck',
    dispositions: [
      { mode: 'mc_mod_forward/cross-platform-precheck', action: 'authority', note: '多目标共享源码的线级危害权威（loader import 泄漏、moved API、Java 级别）。' },
      { mode: 'author_mc_mod_code/check', action: 'narrow', note: 'v4.1 已收窄：报告 scope="structural"，专注脚手架结构问题（括号、类/包/文件不一致、残留 __MOD_ID__、缺失 import）；过期 API/错 loader import 以 cross-platform-precheck 为权威，旧检查项保留为兼容提示。' },
    ],
  },
  {
    id: 'source-search',
    question: '在源码树里搜内容 / 两棵树重叠了什么',
    authority: 'mc_mod_bridge/search',
    dispositions: [
      { mode: 'mc_mod_bridge/search', action: 'authority', note: '同一 query 同搜反编译库与当前工程，出 both/only-library/only-project 重叠报告。' },
      { mode: 'decompile_mc_mod_jar/search', action: 'keep', note: '单棵反编译树的 grep 快捷方式（regex/caseSensitive/pathFilter）；更大能力只在 bridge.search 扩展。' },
    ],
  },
  {
    id: 'dependency-info',
    question: '依赖信息（产物声明 vs 工程构建）',
    authority: null,
    dispositions: [
      { mode: 'decompile_mc_mod_jar/dependencies', action: 'keep', note: '读 jar 元数据内声明的 Fabric/Quilt/Forge 依赖 ranges（产物侧权威）。' },
      { mode: 'mc_mod_forward/dependency-check', action: 'keep', note: '查工程 Gradle 坐标冲突/loader 混用/MC 版本不一致（源码侧权威）。' },
    ],
  },
  {
    id: 'rename',
    question: '批量重命名（工程重构 vs 反编译产物派生）',
    authority: null,
    dispositions: [
      { mode: 'mc_mod_toolkit/rename', action: 'keep', note: '工程内 class/package/registryId/langKey 跨 Java、lang、assets 的重命名。' },
      { mode: 'mc_mod_bridge/cleanup', action: 'keep', note: '把反编译树复制成模板：去残留、按映射重命名文件、输入树不动。' },
    ],
  },
  {
    id: 'project-docs',
    question: '从工程生成文档',
    authority: 'mc_mod_forward/mkdocs',
    dispositions: [
      { mode: 'mc_mod_forward/mkdocs', action: 'authority', note: 'API 文档站点权威：Javadoc → MkDocs，每导出类型一页 + 按包 nav，缺注释只报不编。' },
      { mode: 'author_mc_mod_code/docs', action: 'keep', note: '脚手架入门文档 REGISTRY.md + DEVELOPMENT.md（注册清单与开发说明）。' },
    ],
  },
  {
    id: 'license',
    question: '许可证是什么、能否随包分发',
    authority: 'mc_mod_audit/license-audit',
    dispositions: [
      { mode: 'mc_mod_audit/license-audit', action: 'authority', note: '许可证分类与 JiJ 捆绑判定权威：mod 本体 + 每个 payload 的 LICENSE/LICENSE_CONFLICT/LICENSE_ARR_EMBEDDED。' },
      { mode: 'decompile_mc_mod_jar/metadata', action: 'keep', note: '元数据可视化（license 字段只是其中一项），不做法律分类。' },
    ],
  },
  {
    id: 'workspace-orchestration',
    question: '工作区侧的编排、报告分档与断点查看',
    authority: 'mc_mod_workspace/pipeline',
    dispositions: [
      { mode: 'mc_mod_workspace/pipeline', action: 'authority', note: '跨工具编排器：audit-full（jar）/ release-full、fix-loop（工程），阶段复用各工具 runner。' },
      { mode: 'mc_mod_workspace/reports', action: 'keep', note: '对已挂载报告重导出分档/SARIF，与各工具自带的 reportTier 共用分档引擎。' },
      { mode: 'mc_mod_workspace/checkpoint', action: 'keep', note: '只 list/show/clear 断点；断点的写入/续跑归 audit 的 checkpoint/resume 参数（如 taint-flow）。' },
    ],
  },
  {
    id: 'gradle-scaffold',
    question: '反向生成可打开的 Gradle 工程',
    authority: null,
    dispositions: [
      { mode: 'decompile_mc_mod_jar/gradle', action: 'keep', note: '从 jar 元数据生成单工程 Gradle 骨架（settings/build/gradle.properties/README）。' },
      { mode: 'mc_mod_forward/build-matrix', action: 'keep', note: '已有工程的多版本 × 多 loader 矩阵布线。' },
      { mode: 'mc_mod_forward/multiloader', action: 'keep', note: '新工程的多 loader 骨架。' },
    ],
  },
]

/** All 105 modes, grouped by tool in the same order as each tool declares them. */
export const MODE_REGISTRY = [
  /* ───────────────────────── decompile_mc_mod_jar (24) ───────────────────────── */
  {
    name: 'decompile', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [],
    note: '检查 jar + 调反编译器写出 .java（目录或 jar）；本表按它读取的证据归 bytecode 层，产物是源码树。',
  },
  {
    name: 'inspect', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'jar-risk', with: ['decompile_mc_mod_jar/preflight'], relation: 'subset', note: 'inspect 是身份卡（元数据/loader/mixin/环境），preflight 返回同样字段再加风险与加密；inspect 保留为轻量入口。' }],
  },
  {
    name: 'search', tool: 'decompile_mc_mod_jar', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'source-search', with: ['mc_mod_bridge/search'], relation: 'subset', note: '单棵反编译树的 grep；bridge.search 同 query 搜两棵树并报重叠，是其超集。' }],
    note: '消费此前 decompile 产出的源码目录（outputDir）；当前实现仍需 jarPath 过闸并做信封。',
  },
  {
    name: 'structure', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'class-inspection', with: ['decompile_mc_mod_jar/bytecode', 'mc_mod_audit/cfg'], relation: 'complementary', note: 'structure=成员级大纲；bytecode=指令级清单；cfg=方法级 CFG；三档粒度互补。' }],
  },
  {
    name: 'preflight', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [
      { cluster: 'jar-risk', with: ['decompile_mc_mod_jar/inspect'], relation: 'superset', note: '返回 inspect 的全部身份字段，并追加风险/加密/依赖；inspect 保留为轻量版。' },
      { cluster: 'jar-risk', with: ['mc_mod_audit/risk-report', 'decompile_mc_mod_jar/risks'], relation: 'complementary', note: 'preflight 只做反编译前 go/no-go 闸门；分级风险结论归 risk-report。' },
      { cluster: 'obfuscation', with: ['mc_mod_audit/obfuscation', 'mc_mod_audit/obfuscation-pipeline'], relation: 'complementary', note: '只做加固/加密初筛；逐层评分归 obfuscation-pipeline。' },
    ],
  },
  { name: 'resources', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode', overlaps: [] },
  {
    name: 'diff', tool: 'decompile_mc_mod_jar', inputKind: 'both', analysisLayer: 'hybrid',
    overlaps: [
      { cluster: 'source-diff', with: ['mc_mod_toolkit/changelog'], relation: 'superset', note: '同为两棵源码树对比；diff 给逐行 hunk + HTML，changelog 仅按哈希累计增删行并出 Markdown → 收敛为 diff 的 Markdown 输出。' },
      { cluster: 'source-diff', with: ['mc_mod_bridge/version-diff', 'mc_mod_bridge/semantic-diff'], relation: 'distinct-layer', note: 'diff 是文本行级；version-diff/api-compat 是签名级，semantic-diff 是形状级。并存，命名带层级。' },
      { cluster: 'compiled-diff', with: ['mc_mod_audit/bytecode-diff'], relation: 'distinct-layer', note: 'diff 也可把两侧 jar 先反编译成树再比文本；字节码级差异归 bytecode-diff。' },
    ],
  },
  { name: 'preview', tool: 'decompile_mc_mod_jar', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [],
    note: '把反编译源码渲染成自包含高亮 HTML；消费 previewPath/outputDir 指向的源码树。' },
  { name: 'batch', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode', overlaps: [],
    note: '多 jar 排队后台跑（jobs 携带队列）。' },
  { name: 'batch-status', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode', overlaps: [],
    note: '查询/续跑队列状态；不需要目标 jar 参数。' },
  { name: 'batch-control', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode', overlaps: [],
    note: '暂停/恢复/取消/恢复中断的批处理；不需要目标 jar 参数。' },
  {
    name: 'dependencies', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'dependency-info', with: ['mc_mod_forward/dependency-check'], relation: 'distinct-layer', note: 'dependencies 读 jar 元数据声明的依赖；dependency-check 查工程 Gradle 坐标/loader/MC 冲突。同名不同侧。' }],
  },
  {
    name: 'uml', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'class-graph', with: ['decompile_mc_mod_jar/graph'], relation: 'subset', note: '继承/实现边与 graph 重叠，uml 只是 PlantUML+Markdown 输出形态；v4 吸收为 graph 的 umlFormat。' }],
  },
  {
    name: 'metadata', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'license', with: ['mc_mod_audit/license-audit'], relation: 'complementary', note: 'metadata 渲染 jar 元数据（含 license 字段）；许可证分类与 JiJ 捆绑判定归 license-audit。' }],
  },
  {
    name: 'package', tool: 'decompile_mc_mod_jar', inputKind: 'both', analysisLayer: 'hybrid',
    overlaps: [],
    note: '把源码树（outputDir，可选）+ jar 内资源/元信息打成固定三层 zip。',
  },
  {
    name: 'history', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [],
    note: '读工具本地 JSONL 运行日志，不需要任何目标参数；归入 jar 家族仅用于路由分组。',
  },
  {
    name: 'mixin', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'mixin', with: ['mc_mod_audit/mixin-conflict', 'mc_mod_audit/mixin-trace'], relation: 'complementary', note: 'mixin=注入清单（权威）；mixin-conflict=冲突判定；mixin-trace=跨 jar 链路追踪。共享同一份 hook/@At 抽取结果。' }],
  },
  {
    name: 'bytecode', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'class-inspection', with: ['decompile_mc_mod_jar/structure', 'mc_mod_audit/cfg'], relation: 'complementary', note: '单类指令级 javap 形清单；与 members 大纲(structure)、方法 CFG(cfg) 互补。' }],
  },
  {
    name: 'strings', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [
      { cluster: 'strings', with: ['mc_mod_audit/strings'], relation: 'subset', note: '只列常量池字面量（去重/排序/可导出 json+txt）；audit.strings 做解密分析且应吸收这份清单。' },
      { cluster: 'strings', with: ['mc_mod_audit/encrypted-constants', 'mc_mod_audit/interpret'], relation: 'complementary', note: '加密常量恢复与解密器模拟是字面量检测之后的恢复阶段。' },
    ],
  },
  {
    name: 'risks', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [
      { cluster: 'jar-risk', with: ['mc_mod_audit/risk-report'], relation: 'subset', note: 'risk-report 复用同一 scanRisks 并叠加加密/混淆评级与 A–F 分；risks 是未分级子集 → v4 重定向。' },
      { cluster: 'reflection-scan', with: ['mc_mod_audit/reflection'], relation: 'subset', note: 'risks 的反射类别只是初筛。' },
      { cluster: 'classloader-scan', with: ['mc_mod_audit/classloader'], relation: 'subset', note: 'risks 的类加载类别只是初筛。' },
      { cluster: 'native-scan', with: ['mc_mod_audit/native'], relation: 'subset', note: 'risks 的 native 类别只是初筛。' },
    ],
  },
  { name: 'signature', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode', overlaps: [] },
  {
    name: 'graph', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [
      { cluster: 'class-graph', with: ['decompile_mc_mod_jar/uml'], relation: 'superset', note: 'graph 含继承/实现/调用/构造四类边；uml 仅继承/实现 → 吸收 uml 为输出格式。' },
      { cluster: 'class-graph', with: ['mc_mod_audit/callchain', 'mc_mod_audit/impl-graph'], relation: 'complementary', note: 'graph 是整 jar 关系总览；callchain（单类出发调用链）与 impl-graph（接口/抽象契约图）是聚焦权威视图。' },
      { cluster: 'class-graph', with: ['mc_mod_audit/arch-map'], relation: 'complementary', note: 'graph 是类级关系边；arch-map 是按包折叠的多层级架构视图。' },
    ],
  },
  {
    name: 'changelog', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'compiled-diff', with: ['mc_mod_audit/bytecode-diff'], relation: 'complementary', note: '读 jar 内 CHANGELOG 或两 jar 条目级增删；bytecode-diff 做常量池/成员/方法摘要级差异。' }],
    note: 'compareTarget 是一个更旧的 jar（不是源码树）。',
  },
  {
    name: 'gradle', tool: 'decompile_mc_mod_jar', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'gradle-scaffold', with: ['mc_mod_forward/build-matrix', 'mc_mod_forward/multiloader'], relation: 'complementary', note: 'decompile.gradle 从 jar 元数据生成单工程 Gradle 骨架；build-matrix 给已有工程接多版本矩阵；multiloader 生成新工程多 loader 布局。' }],
  },

  /* ───────────────────────── author_mc_mod_code (4) ───────────────────────── */
  {
    name: 'scaffold', tool: 'author_mc_mod_code', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'multiloader', with: ['mc_mod_forward/multiloader'], relation: 'complementary', note: 'scaffold 生成单 loader/单目标可导入工程；multiloader 生成 Forge+NeoForge 共享源码的多工程布局。' }],
  },
  { name: 'snippet', tool: 'author_mc_mod_code', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [] },
  {
    name: 'check', tool: 'author_mc_mod_code', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'author-check', with: ['mc_mod_forward/cross-platform-precheck'], relation: 'complementary', note: 'check 审生成脚手架的结构性/目标 API 过期问题；cross-platform-precheck 审多目标共享源码线级危害。过期 API/错 loader import 规则应收敛到后者。' }],
  },
  {
    name: 'docs', tool: 'author_mc_mod_code', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'project-docs', with: ['mc_mod_forward/mkdocs'], relation: 'complementary', note: 'author.docs 生成工程入门文档 REGISTRY.md + DEVELOPMENT.md；mkdocs 生成 Javadoc API 站点。' }],
  },

  /* ───────────────────────── mc_mod_toolkit (15) ───────────────────────── */
  {
    name: 'migrate', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'migration', with: ['mc_mod_forward/semantic-migrate', 'mc_mod_forward/cross-platform-precheck'], relation: 'complementary', note: 'migrate 负责可机械替换的 import/API/版本补丁；semantic-migrate 负责重命名看不见的行为变化；cross-platform-precheck 负责矩阵目标危害。' }],
  },
  {
    name: 'splitmerge', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'module-split', with: ['mc_mod_forward/split-modules'], relation: 'complementary', note: 'split-modules 只出拆分方案与 Gradle 布线、不动文件；splitmerge 的 split 做物理包复制、merge 做多工程合并。' }],
  },
  {
    name: 'junittest', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'test-generation', with: ['mc_mod_forward/branch-tests'], relation: 'duplicate', note: '都从现有源码生成 JUnit 测试：branch-tests 由真实分支反推边界入参并反射调用，junittest 只给模板骨架（另含 @GameTest）。v4 建议 JUnit 用例归 branch-tests。' }],
  },
  {
    name: 'logs', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'crash-triage', with: ['mc_mod_workspace/explain', 'mc_mod_audit/locate'], relation: 'complementary', note: 'logs 解析 latest.log/crash 并跑 10 条规则；explain 是统一分诊入口；locate 把堆栈帧定位到 jar 字节码。logs 保留为解析/规则阶段。' }],
  },
  {
    name: 'assets', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'registry-integrity', with: ['mc_mod_forward/registry-graph'], relation: 'complementary', note: 'assets 从注册声明生成 blockstate/model/lang/recipe；registry-graph 检查注册引用关系与缺失模型。注册事实权威归 registry-graph。' }],
  },
  {
    name: 'textures', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'assets', with: ['mc_mod_forward/pack-optimize'], relation: 'complementary', note: 'textures 管贴图/模型引用完整性（缺失/断裂/未用）；pack-optimize 管体积（PNG 重压缩/重复/过大）并应复用 textures 的引用检查。' }],
  },
  {
    name: 'api', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'api-surface', with: ['mc_mod_forward/api-compat', 'mc_mod_forward/mkdocs'], relation: 'duplicate', note: 'toolkit.api 用自带 parseJava 抽 API 并出 Markdown；forward 的 apisurface.ts 是更完整的共享表面模型（Java+Kotlin+jar 旧侧）。v4 建议收窄为 apisurface 的扁平 Markdown 输出或别名。' }],
    note: '需要 iOwnTheRights:true（只用于自有或授权源码）。',
  },
  { name: 'format', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [] },
  {
    name: 'toml', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'release-readiness', with: ['mc_mod_toolkit/packcheck', 'mc_mod_forward/release-check'], relation: 'complementary', note: 'toml 是 mods.toml/neoforge.mods.toml 结构校验的权威；packcheck 的 NO_METADATA 与 release-check 的 mod-metadata 只检查存在性/编排，不复写 toml 规则。' }],
  },
  {
    name: 'changelog', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'source-diff', with: ['decompile_mc_mod_jar/diff'], relation: 'subset', note: '同为两棵源码树对比：changelog 按内容哈希统计增删行并渲染 Keep-a-Changelog Markdown，diff 有逐行 hunk/HTML。v4 收敛为 diff 引擎的 Markdown 视图。' }],
  },
  {
    name: 'packcheck', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [
      { cluster: 'release-readiness', with: ['mc_mod_forward/release-check'], relation: 'subset', note: 'release-check 已 import 并调用 precheckPack，把错误重发为 PACK_<code>；packcheck 是被编排的打包完整性 stage。' },
      { cluster: 'registry-integrity', with: ['mc_mod_forward/dependency-check', 'mc_mod_forward/registry-graph'], relation: 'complementary', note: 'DUPLICATE_REGISTRATION 与 dependency-check 的跨文件 registry id 冲突规则重叠 → 该规则归 dependency-check；缺失模型/语言归 registry-graph 与 langcheck。' },
      { cluster: 'release-readiness', with: ['mc_mod_toolkit/toml'], relation: 'complementary', note: 'NO_METADATA 只判存在；mods.toml 内容合法性归 toml。' },
    ],
  },
  { name: 'gradledeps', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [] },
  {
    name: 'rename', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'rename', with: ['mc_mod_bridge/cleanup'], relation: 'distinct-layer', note: 'rename 改工程内 class/package/registryId/langKey 的跨文件引用；cleanup 把反编译树复制成模板并应用映射重命名文件。上下文不同。' }],
  },
  {
    name: 'langcheck', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'locale', with: ['mc_mod_forward/translate'], relation: 'complementary', note: 'langcheck 是 locale 缺失键/parity/占位符不匹配/未用键审计的权威；translate 负责补全同步并应消费其 parity 结果。' }],
  },
  {
    name: 'arch', tool: 'mc_mod_toolkit', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'architecture', with: ['mc_mod_audit/arch-map'], relation: 'distinct-layer', note: 'arch 画源码工程包依赖图 + 环 + 过大类；arch-map 画 jar 字节码包架构。同名但层次不同，不互相重定向。' }],
  },

  /* ───────────────────────── mc_mod_audit (26) ───────────────────────── */
  {
    name: 'obfuscation', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [
      { cluster: 'obfuscation', with: ['mc_mod_audit/obfuscation-pipeline'], relation: 'subset', note: '给单值分类 + 难度分；obfuscation-pipeline 逐层拆解并给加固评分，是深度权威。' },
      { cluster: 'jar-risk', with: ['mc_mod_audit/risk-report', 'decompile_mc_mod_jar/preflight'], relation: 'complementary', note: 'risk-report 引用混淆结论做总评；preflight 仅闸门初筛。' },
    ],
  },
  {
    name: 'strings', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [
      { cluster: 'strings', with: ['decompile_mc_mod_jar/strings'], relation: 'superset', note: '静态字符串分析权威：解密方法调用点、加密字面量样本、明文线索；吸收 decompile.strings 的完整字面量清单。' },
      { cluster: 'strings', with: ['mc_mod_audit/encrypted-constants', 'mc_mod_audit/interpret'], relation: 'complementary', note: 'encrypted-constants（数组拆分/xor/分段 base64 还原）与 interpret（简单解密器模拟）是检测之后的恢复阶段。' },
    ],
  },
  {
    name: 'native', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'native-scan', with: ['decompile_mc_mod_jar/risks'], relation: 'superset', note: 'JNI 签名/调用类/System.load/捆绑 .so/.dll 全量清单；risks 只是类别初筛。' }],
  },
  {
    name: 'reflection', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'reflection-scan', with: ['decompile_mc_mod_jar/risks'], relation: 'superset', note: 'Class.forName/Method.invoke/setAccessible/MethodHandles 全量调用点与按类动态链；risks 只是类别初筛。' }],
  },
  {
    name: 'rules', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'rules', with: ['mc_mod_audit/semantic-rules', 'mc_mod_audit/bytecode-rules', 'mc_mod_bridge/guard'], relation: 'subset', note: 'JSON 规则库的 string/member/class 作用域方言；semantic-rules 补上语义与调用顺序。v4 建议单规则引擎、rules 降为 dialect/别名。' }],
  },
  {
    name: 'bytecode-diff', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'compiled-diff', with: ['decompile_mc_mod_jar/changelog', 'decompile_mc_mod_jar/diff', 'mc_mod_bridge/version-diff'], relation: 'distinct-layer', note: '字节码级（常量池/成员/方法摘要）差异权威；文本行级看 decompile.diff，API 签名级看 forward.api-compat。' }],
    note: '需要 compareTarget（更旧的 jar）。',
  },
  {
    name: 'risk-report', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'jar-risk', with: ['decompile_mc_mod_jar/risks', 'decompile_mc_mod_jar/preflight', 'decompile_mc_mod_jar/inspect'], relation: 'superset', note: '分级风险结论唯一权威：复用 scanRisks + 加密 + 混淆评级，A–F / 0–100 + Markdown 档案；decompile.risks 重定向至此。' }],
  },
  {
    name: 'classloader', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'classloader-scan', with: ['decompile_mc_mod_jar/risks'], relation: 'superset', note: '自定义 ClassLoader 子类/defineClass/动态注入链全量清单；risks 只是类别初筛。' }],
  },
  {
    name: 'cfg', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'class-inspection', with: ['decompile_mc_mod_jar/bytecode', 'decompile_mc_mod_jar/structure'], relation: 'complementary', note: '方法级 CFG/圈复杂度；bytecode 是指令清单，structure 是成员大纲；粒度不同。' }],
  },
  {
    name: 'locate', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'crash-triage', with: ['mc_mod_workspace/explain', 'mc_mod_toolkit/logs'], relation: 'complementary', note: 'locate 把崩溃样本帧匹配到 jar 内候选类/方法/字面量；统一分诊入口归 explain，日志文件解析归 logs。' }],
  },
  {
    name: 'constants', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'dataflow', with: ['mc_mod_audit/dataflow'], relation: 'subset', note: 'constants=字面量全部使用点 + 调用方方法；dataflow=同一字面量跨方法跨类的实参传播图。两者都以字面量为种子追踪去向 → v4 收敛为 dataflow 的 usages 视图。' }],
  },
  {
    name: 'callchain', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'class-graph', with: ['decompile_mc_mod_jar/graph', 'mc_mod_audit/mixin-trace'], relation: 'complementary', note: 'callchain 从单个类出发的类级调用图（含出 jar 边）是其问题权威；graph 是整 jar 关系总览；mixin-trace 复用“出 jar 调用”数据。' }],
  },
  {
    name: 'mixin-conflict', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'mixin', with: ['decompile_mc_mod_jar/mixin', 'mc_mod_audit/mixin-trace'], relation: 'complementary', note: '冲突判定权威：同目标同 @At、@Overwrite 压钩子、跨 jar 同名 mixin 类；注入清单来自 decompile.mixin。' }],
    note: 'compareTarget 可选：作为 partner jar 参与跨 jar 同名类冲突检查。',
  },
  {
    name: 'dataflow', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [
      { cluster: 'dataflow', with: ['mc_mod_audit/constants'], relation: 'superset', note: '字面量种子跨方法传播的权威；constants 并入为 usages 视图。' },
      { cluster: 'dataflow', with: ['mc_mod_audit/taint-flow', 'mc_mod_audit/semantic-rules'], relation: 'complementary', note: 'taint-flow 是 source→sink 问题权威（同一线性抽象解释骨架）；semantic-rules 是规则检测层。共享引擎，不合并语义。' },
    ],
  },
  {
    name: 'obfuscation-pipeline', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'obfuscation', with: ['mc_mod_audit/obfuscation', 'decompile_mc_mod_jar/preflight', 'mc_mod_audit/flatten-recover'], relation: 'superset', note: '逐层加固拆解与 0–100 评分权威；obfuscation 收为其摘要视图；flatten-recover 是控制流层的还原阶段（互补）；preflight 仅闸门初筛。' }],
  },
  {
    name: 'mixin-trace', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'mixin', with: ['decompile_mc_mod_jar/mixin', 'mc_mod_audit/callchain'], relation: 'complementary', note: '连通链追踪权威：vanilla 目标→注入点→mod 逻辑→出 jar 调用；注入清单来自 mixin，出 jar 边与 callchain 共享数据。' }],
    note: 'compareTarget 可选：作为 partner mod 一起追踪其 hook。',
  },
  {
    name: 'interpret', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'strings', with: ['mc_mod_audit/strings', 'mc_mod_audit/encrypted-constants'], relation: 'complementary', note: '简单解密器静态解释的权威；强保护只标不支持；字符串检测归 strings，常量算术还原归 encrypted-constants。' }],
  },
  {
    name: 'arch-map', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [
      { cluster: 'architecture', with: ['mc_mod_toolkit/arch'], relation: 'distinct-layer', note: 'compiled jar 的包级多层级架构图/入口点/孤立包；toolkit.arch 是源码工程包依赖 + 环 + god class。并存，可按 inputKind 路由区分。' },
      { cluster: 'class-graph', with: ['decompile_mc_mod_jar/graph', 'decompile_mc_mod_jar/uml'], relation: 'complementary', note: 'arch-map 按包折叠的架构层级视图；graph/uml 给类级关系边。不同缩放级别。' },
    ],
  },
  {
    name: 'semantic-rules', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [
      { cluster: 'rules', with: ['mc_mod_audit/rules', 'mc_mod_audit/bytecode-rules', 'mc_mod_bridge/guard'], relation: 'superset', note: '单一规则评估权威：requires/forbids/tainted/sequence + 自定义 rulesPath/exportRules；rules/bytecode-rules 收敛为规则 dialect；guard 消费同一规则库做源码级投影。' },
      { cluster: 'dataflow', with: ['mc_mod_audit/taint-flow', 'mc_mod_audit/dataflow'], relation: 'complementary', note: 'semantic-rules 是规则检测层，内部复用 scanMethodFlow/dataflow；taint-flow 专职 source→sink 链。' },
    ],
  },
  {
    name: 'taint-flow', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [
      { cluster: 'dataflow', with: ['mc_mod_audit/dataflow', 'mc_mod_audit/semantic-rules'], relation: 'complementary', note: 'source→sink 污点链（区分已验证/未验证）的问题权威；dataflow 是字面量种子传播；semantic-rules 是规则层。共享线性栈效应骨架。' },
      { cluster: 'workspace-orchestration', with: ['mc_mod_workspace/checkpoint'], relation: 'complementary', note: '本模式的 checkpoint/resume 参数负责写断点；workspace.checkpoint 只 list/show/clear 这些断点。' },
    ],
  },
  {
    name: 'flatten-recover', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'obfuscation', with: ['mc_mod_audit/obfuscation-pipeline'], relation: 'complementary', note: '控制流平坦化还原的权威（VM dispatch 明确不支持）；obfuscation-pipeline 负责检测与评分。' }],
  },
  { name: 'reachability', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode', overlaps: [] },
  {
    name: 'impl-graph', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'class-graph', with: ['decompile_mc_mod_jar/graph', 'decompile_mc_mod_jar/uml'], relation: 'complementary', note: '接口/抽象类实现契约图（in-jar 与外部契约分组、未实现抽象方法检查）是其问题权威；graph/uml 是通览。' }],
  },
  {
    name: 'bytecode-rules', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'rules', with: ['mc_mod_audit/rules', 'mc_mod_audit/semantic-rules'], relation: 'subset', note: '多步调用序列 DSL 是规则引擎的 sequence dialect；收归同一引擎，保留方言语法。' }],
  },
  {
    name: 'encrypted-constants', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'strings', with: ['mc_mod_audit/strings', 'mc_mod_audit/interpret'], relation: 'complementary', note: '数组拆分/xor/分段 base64 的静态恢复权威；计算出的 key 只报 ENC_UNRESOLVED；strings 负责检测、interpret 负责解密器模拟。' }],
  },
  {
    name: 'license-audit', tool: 'mc_mod_audit', inputKind: 'jar', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'license', with: ['decompile_mc_mod_jar/metadata'], relation: 'superset', note: '许可证分类权威：mod 本体 + 每个 JiJ payload + LICENSE_CONFLICT/LICENSE_ARR_EMBEDDED；metadata 只渲染 license 字段。' }],
  },

  /* ───────────────────────── mc_mod_forward (24) ───────────────────────── */
  {
    name: 'translate', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'locale', with: ['mc_mod_toolkit/langcheck'], relation: 'complementary', note: 'translate 负责按源 locale + 翻译表补全/同步并标回退；缺失键/parity/占位符审计权威归 langcheck，应复用其检查结果。' },
    ],
  },
  { name: 'jei', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [] },
  { name: 'datapack', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [] },
  { name: 'config', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [] },
  {
    name: 'dependency-check', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [
      { cluster: 'release-readiness', with: ['mc_mod_toolkit/packcheck', 'mc_mod_forward/release-check'], relation: 'complementary', note: 'Gradle 坐标冲突/重复声明/Forge+NeoForge 混用/MC 版本不一致/跨文件重复 registry id 的权威；packcheck 的 DUPLICATE_REGISTRATION 应收敛到这里；release-check 编排。' },
      { cluster: 'registry-integrity', with: ['mc_mod_forward/registry-graph'], relation: 'complementary', note: '重复 registry id 冲突规则归 dependency-check；registry-graph 负责注册引用图/环/缺模型。' },
      { cluster: 'dependency-info', with: ['decompile_mc_mod_jar/dependencies'], relation: 'distinct-layer', note: '源码侧工程构建依赖检查；jar 声明依赖清单归 decompile.dependencies。' },
    ],
  },
  { name: 'update-check', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [] },
  {
    name: 'multiloader', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [
      { cluster: 'multiloader', with: ['mc_mod_forward/build-matrix', 'mc_mod_forward/platform-wrapper', 'author_mc_mod_code/scaffold'], relation: 'complementary', note: '新建共享 Forge+NeoForge 源码布局（common/+forge/+neoforge/+IPlatform）归 multiloader；build-matrix 只给已有工程接矩阵，platform-wrapper 只生成 seam 与服务文件，author.scaffold 只给单 loader 单目标骨架。' },
      { cluster: 'gradle-scaffold', with: ['decompile_mc_mod_jar/gradle'], relation: 'complementary', note: '两个方向的 Gradle 脚手架：multiloader 从零生成新工程多 loader 布局；decompile.gradle 从已有 jar 元数据反向生成单工程骨架。' },
    ],
  },
  {
    name: 'release-check', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'release-readiness', with: ['mc_mod_toolkit/packcheck', 'mc_mod_toolkit/toml', 'mc_mod_forward/dependency-check', 'mc_mod_forward/recipe-audit', 'mc_mod_forward/cross-platform-precheck'], relation: 'superset', note: '发布就绪的总闸门与唯一发布结论权威：已调用 precheckPack，应统一编排 packcheck/toml/dependency-check/recipe-audit/cross-platform-precheck 而不是复制规则。' }],
  },
  {
    name: 'registry-graph', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'registry-integrity', with: ['mc_mod_toolkit/packcheck', 'mc_mod_toolkit/assets', 'mc_mod_forward/dependency-check'], relation: 'superset', note: '注册引用事实权威（节点/引用边/孤立注册/静态初始化环/无模型）；assets 消费它生成资源；packcheck 的缺失模型检查应收敛到此处；重复 id 归 dependency-check。' }],
  },
  { name: 'config-drift', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [] },
  {
    name: 'platform-wrapper', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'multiloader', with: ['mc_mod_forward/multiloader'], relation: 'complementary', note: 'IPlatform seam + 每 loader 实现 + META-INF/services 的生成权威；multiloader 脚手架应复用它而不是另写一份 seam。' }],
  },
  {
    name: 'semantic-migrate', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'migration', with: ['mc_mod_toolkit/migrate', 'mc_mod_forward/cross-platform-precheck'], relation: 'complementary', note: '行为变化（重命名看不见）的迁移方案权威；机械 import/API 补丁归 toolkit.migrate；目标矩阵线级危害归 cross-platform-precheck。' }],
  },
  {
    name: 'branch-tests', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'test-generation', with: ['mc_mod_toolkit/junittest'], relation: 'superset', note: 'JUnit 边界用例生成权威（真实分支→边界三元组→反射调用真实方法）；吸收 junittest 的 JUnit 模板角色，@GameTest 骨架可留 junittest。' }],
  },
  { name: 'perf-scan', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [] },
  {
    name: 'pack-optimize', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'assets', with: ['mc_mod_toolkit/textures'], relation: 'complementary', note: '体积优化权威（无损再压缩/重复/过大/缺失或孤立模型报告）；贴图引用完整性权威归 toolkit.textures，pack-optimize 应复用。' }],
  },
  {
    name: 'build-matrix', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [
      { cluster: 'multiloader', with: ['mc_mod_forward/multiloader', 'mc_mod_forward/platform-wrapper'], relation: 'complementary', note: '多版本 × 多 loader Gradle 矩阵布线的权威；multiloader 只负责新工程初始骨架，platform-wrapper 只生成 seam。' },
      { cluster: 'gradle-scaffold', with: ['decompile_mc_mod_jar/gradle'], relation: 'complementary', note: 'build-matrix 给已有工程接多版本矩阵；decompile.gradle 从 jar 元数据生成单工程骨架。' },
    ],
  },
  { name: 'ci-pipeline', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [] },
  {
    name: 'semver', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'api-surface', with: ['mc_mod_forward/api-compat'], relation: 'complementary', note: 'semver 消费 API surface 差异推荐 SemVer 升级并查跨文件版本号冲突；API 破坏判定权威归 api-compat。' }],
  },
  {
    name: 'split-modules', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'module-split', with: ['mc_mod_toolkit/splitmerge'], relation: 'complementary', note: '拆分方案与 Gradle 布线权威（只提案不动文件）；物理复制/合并由 toolkit.splitmerge 执行。' }],
  },
  {
    name: 'api-compat', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'hybrid',
    overlaps: [{ cluster: 'api-surface', with: ['mc_mod_forward/mkdocs', 'mc_mod_toolkit/api', 'mc_mod_forward/semver', 'mc_mod_bridge/version-diff'], relation: 'superset', note: 'API 表面模型与破坏性变更判定的唯一权威，基于共享 apisurface.ts（Java/Kotlin、旧侧可读 jar）。version-diff 应重定向至此；mkdocs/api 是同一表面的文档视图；semver 是下游消费者。' }],
    note: 'compareTarget 旧侧可以是源码树或编译好的 jar（extractJarSurface），故归 hybrid。',
  },
  {
    name: 'mkdocs', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [
      { cluster: 'api-surface', with: ['mc_mod_toolkit/api'], relation: 'superset', note: 'API 文档生成权威：基于 apisurface.extractApi，每导出类型一页 + mkdocs.yml nav；toolkit.api 的扁平 Markdown 提取应收敛为同一引擎的输出格式或别名。' },
      { cluster: 'project-docs', with: ['author_mc_mod_code/docs'], relation: 'complementary', note: 'mkdocs 管 Javadoc API 站点；author.docs 管脚手架入门文档（REGISTRY.md + DEVELOPMENT.md），两者互补。' },
    ],
  },
  { name: 'refactor-patch', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [],
    note: '消费审计 findings 报告 JSON，产出可审阅补丁建议；不重复任何审计模式，只决定改哪几行。' },
  {
    name: 'cross-platform-precheck', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [
      { cluster: 'author-check', with: ['author_mc_mod_code/check'], relation: 'complementary', note: '多目标共享源码的线级危害权威（loader import 泄漏/moved API/Java 级别）；author.check 专注单工程结构问题并复用这里的规则。' },
      { cluster: 'migration', with: ['mc_mod_toolkit/migrate', 'mc_mod_forward/semantic-migrate'], relation: 'complementary', note: '跨目标共享源码的线级危害扫描是迁移前检查，不替代 migrate 的补丁或 semantic-migrate 的重构方案。' },
      { cluster: 'release-readiness', with: ['mc_mod_forward/release-check'], relation: 'complementary', note: 'release-check 编排本模式作为发布前阶段；本模式只管多目标共享源码的线级危害（见 author-check 集群）。' },
    ],
  },
  {
    name: 'recipe-audit', tool: 'mc_mod_forward', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'release-readiness', with: ['mc_mod_forward/release-check'], relation: 'complementary', note: '配方 JSON 合法性权威；release-check 编排它作为发布阶段之一。' }],
  },

  /* ───────────────────────── mc_mod_bridge (6) ───────────────────────── */
  {
    name: 'cleanup', tool: 'mc_mod_bridge', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'rename', with: ['mc_mod_toolkit/rename'], relation: 'distinct-layer', note: '反编译树→模板（去残留 + 映射重命名 + 复制不改输入）；toolkit.rename 是工程内符号/注册 id/lang key 重命名。上下文不同。' }],
  },
  {
    name: 'search', tool: 'mc_mod_bridge', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'source-search', with: ['decompile_mc_mod_jar/search'], relation: 'superset', note: '两棵树（反编译库 + 当前工程）同 query 重叠检索的权威；decompile.search 是单树快捷方式。' }],
  },
  {
    name: 'guard', tool: 'mc_mod_bridge', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'rules', with: ['mc_mod_audit/semantic-rules', 'mc_mod_audit/rules', 'mc_mod_audit/bytecode-rules'], relation: 'complementary', note: '把审计规则库投射成源码级 lint 并写 mc-mod-guard-rules.json；规则库权威归 audit 规则引擎，guard 是源码侧投影。' }],
  },
  {
    name: 'version-diff', tool: 'mc_mod_bridge', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [
      { cluster: 'api-surface', with: ['mc_mod_forward/api-compat'], relation: 'duplicate', note: '同为“API 签名是否破坏调用方”的跨版本判定；version-diff 用自带粗解析器给 same/compatible/review/breaking，api-compat 的 apisurface 引擎覆盖 Java/Kotlin 且旧侧可读 jar → v4 重定向/别名为 api-compat。' },
      { cluster: 'source-diff', with: ['decompile_mc_mod_jar/diff'], relation: 'distinct-layer', note: '与 decompile.diff 是签名级 vs 文本行级，不同粒度；其重复对象是 api-compat。' },
    ],
  },
  { name: 'extract-logic', tool: 'mc_mod_bridge', inputKind: 'workspace', analysisLayer: 'ast-source', overlaps: [],
    note: '从授权源码里挑出只依赖 JDK 的类复制成模板（强版权头 + TEMPLATE.md），需要 iOwnTheRights。' },
  {
    name: 'semantic-diff', tool: 'mc_mod_bridge', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'source-diff', with: ['decompile_mc_mod_jar/diff'], relation: 'complementary', note: 'semantic-diff 按方法形状（结构 token/字面量/标识符）判 identical/rewrite/modified/logic-changed，是其问题权威；decompile.diff 是文本行级；toolkit.changelog 是增删行汇总。' }],
  },

  /* ───────────────────────── mc_mod_workspace (6) ───────────────────────── */
  { name: 'workspace', tool: 'mc_mod_workspace', inputKind: 'workspace', analysisLayer: 'hybrid', overlaps: [],
    note: '工作区是 project 或 library 两类，既可能指向工程也可能指向 jar 目录 → hybrid。' },
  { name: 'context', tool: 'mc_mod_workspace', inputKind: 'workspace', analysisLayer: 'hybrid', overlaps: [],
    note: '回读工作区记住的 root/loader/mcVersion/modId/facts，目标可以是工程或 jar 库 → hybrid。' },
  {
    name: 'explain', tool: 'mc_mod_workspace', inputKind: 'workspace', analysisLayer: 'ast-source',
    overlaps: [{ cluster: 'crash-triage', with: ['mc_mod_toolkit/logs', 'mc_mod_audit/locate'], relation: 'superset', note: '错误样本的统一分诊入口与根因链权威；logs 解析日志文件、locate 把堆栈帧匹配到 jar 字节码，二者作为其阶段。' }],
  },
  {
    name: 'checkpoint', tool: 'mc_mod_workspace', inputKind: 'workspace', analysisLayer: 'bytecode',
    overlaps: [{ cluster: 'workspace-orchestration', with: ['mc_mod_audit/taint-flow'], relation: 'complementary', note: 'taint-flow 的 checkpoint/resume 参数负责写断点；workspace.checkpoint 只 list/show/clear 这些断点。' }],
  },
  {
    name: 'reports', tool: 'mc_mod_workspace', inputKind: 'workspace', analysisLayer: 'hybrid',
    overlaps: [{ cluster: 'workspace-orchestration', with: ['mc_mod_audit/risk-report'], relation: 'shared-engine', note: '每个模块工具自带 reportTier=summary|detailed|raw|sarif；workspace.reports 仅对已挂载报告重导出/转 SARIF。同一分档引擎，reports 是工作区侧入口。' }],
  },
  {
    name: 'pipeline', tool: 'mc_mod_workspace', inputKind: 'both', analysisLayer: 'hybrid',
    overlaps: [{ cluster: 'workspace-orchestration', with: ['mc_mod_audit/obfuscation-pipeline', 'mc_mod_audit/risk-report', 'mc_mod_audit/license-audit', 'mc_mod_forward/dependency-check', 'mc_mod_forward/recipe-audit', 'mc_mod_forward/cross-platform-precheck', 'mc_mod_forward/release-check', 'mc_mod_forward/refactor-patch'], relation: 'complementary', note: '不是重复模式而是编排器：audit-full = preflight + obfuscation-pipeline + risk-report + license-audit（jar）；release-full = dependency-check + recipe-audit + cross-platform-precheck + release-check（工程）；fix-loop 追加 refactor-patch autofix。阶段实现复用各工具 runner。' }],
    note: 'audit-full 目标为 jarPath；release-full / fix-loop 目标为工程 root → both。',
  },
] as const satisfies readonly ModeEntry[]

export type RegisteredMode = (typeof MODE_REGISTRY)[number]

/** The canonical `tool/mode` reference of a registry entry. */
export function modeRef(entry: Pick<ModeEntry, 'tool' | 'name'>): ModeRef {
  return `${entry.tool}/${entry.name}` as ModeRef
}

/** Lookup by `tool/mode` (or by tool + name via {@link getMode}). */
export const MODE_BY_REF: ReadonlyMap<string, ModeEntry> = new Map(
  MODE_REGISTRY.map((entry) => [modeRef(entry), entry as ModeEntry]),
)

export function getMode(tool: ToolName, name: string): ModeEntry | undefined {
  return MODE_BY_REF.get(`${tool}/${name}`)
}

export function modesForTool(tool: ToolName): readonly ModeEntry[] {
  return MODE_REGISTRY.filter((entry) => entry.tool === tool)
}

export function modesByInputKind(kind: InputKind): readonly ModeEntry[] {
  return MODE_REGISTRY.filter((entry) => entry.inputKind === kind)
}

export function modesByLayer(layer: AnalysisLayer): readonly ModeEntry[] {
  return MODE_REGISTRY.filter((entry) => entry.analysisLayer === layer)
}

export function getCluster(id: string): OverlapCluster | undefined {
  return OVERLAP_CLUSTERS.find((cluster) => cluster.id === id)
}

export const MODE_COUNTS: Readonly<Record<ToolName, number>> = Object.fromEntries(
  TOOL_NAMES.map((tool) => [tool, MODE_REGISTRY.filter((entry) => entry.tool === tool).length]),
) as Record<ToolName, number>

export const TOTAL_MODE_COUNT = MODE_REGISTRY.length
