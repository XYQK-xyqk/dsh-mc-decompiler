/**
 * Fourth tool: `mc_mod_audit` — static audit over a compiled jar.
 *
 * It is independent from `decompile_mc_mod_jar`: turning `enableAudit` off
 * leaves reverse engineering, authoring and the toolkit untouched, and the
 * audit never decompiles, so it stays usable on jars whose sources cannot be
 * redistributed.
 */

import type { PluginConfig } from '../config.js'
import type { ToolDefinition, ToolExec } from '../types.js'
import { toLossless } from '../util/json.js'
import { moduleReportSchema, renderModuleReport } from '../common/module.js'
import { AUDIT_TOOL_NAME, auditParameters, parseAuditArgs } from './schema.js'
import { runAudit } from './run.js'
import { AUDIT_MODES, AUDIT_MODE_SUMMARY } from './types.js'

export { AUDIT_TOOL_NAME }

function modeLines(): string[] {
  return AUDIT_MODES.map((mode) => `  ${mode.padEnd(14)} — ${AUDIT_MODE_SUMMARY[mode]}`)
}

export const AUDIT_DESCRIPTION = [
  '⚠️ COPYRIGHT — READ FIRST. This tool analyses compiled Minecraft mod jars (constant pool, bytecode, entries) without decompiling them. Use it ONLY on jars you wrote yourself, or that you are explicitly licensed (or whose open-source licence permits it) to study. Never use it on third-party closed-source mods, never help redistribute what it extracts, and respect the mod\'s own licence (MIT/ARR/etc.). Confirm ownership with the user before calling it, then pass iOwnTheRights: true.',
  '',
  'What it does: reads the jar like a class-file auditor — constant pool, member references, method bytecode digests, entry entropy — and answers security / readability questions about the artifact. It never runs the mod, never downloads anything, and never needs a JDK.',
  '',
  'MODES (the `mode` parameter):',
  ...modeLines(),
  '',
  'What each mode answers:',
  '  obfuscation    — ProGuard / Allatori / custom control-flow, with difficulty 0–100 and the signals behind it.',
  '  strings        — decryptor methods, encrypted literal samples (base64/hex/high entropy), readable plaintext clues; AES/RC4 grade encryption is flagged unsupported instead of guessed.',
  '  native         — every native method with its descriptor, the classes that call it, System.load calls and bundled .dll/.so files.',
  '  reflection     — Class.forName / Method.invoke / setAccessible call sites, per-class density and dynamic target candidates.',
  '  rules          — user rule library (JSON: code, severity, scope string|member|class, regex pattern) over literals, member refs and class names; pass exportRules to write a valid template.',
  '  bytecode-diff  — constant / member / method-digest diff between two jars; catches changes that survive recompilation and source-level diffing misses.',
  '  risk-report    — graded dossier (A–F) combining risk, entry-encryption and obfuscation scans; writes `<jar>-audit.md` next to the jar unless writeReport: false.',
  '  classloader    — custom ClassLoader subclasses, defineClass calls, URLClassLoader construction and dynamic injection chains.',
  '  cfg            — one method as a Mermaid flowchart: basic blocks, branch/goto/catch edges, and cyclomatic complexity per method.',
  '  locate         — a crash trace in, ranked classes out: frame matches, declared methods and shared literals, with the evidence per candidate.',
  '  constants      — one literal (string or number) to every use, plus the methods that call the owners — follow a protocol key or a magic value.',
  '  callchain      — class-level call graph from a start class up to `depth` hops, with the edges that leave the jar listed separately.',
  '  mixin-conflict — hooks that collide: same target + same @At, @Overwrite shadowing a hook, duplicate @Redirect, class-name collisions across two jars.',
  '  dataflow — follow one literal across methods and classes (literal → argument → parameter) and draw the chain.',
  '  obfuscation-pipeline — split stacked protections into layers, score the hardening 0–100 and list what is hard to undo.',
  '  mixin-trace — walk a hook outward: vanilla target → injection point → mod logic → calls that leave the jar (pass compareJarPath to trace through a partner mod, whose own mixin hooks are traced too).',
  '  interpret — statically interpret a simple decryptor with the arguments found at its call sites; strong protection is marked unsupported, never unpacked.',
  '  arch-map — draw the whole jar as nested Mermaid groups by package, plus entry points and orphan groups.',
  '  semantic-rules — rules that need meaning: taint origin, call order, branch count, literal-less arguments. Custom rules load from rulesPath.',
  '  taint-flow — walk a value from an external source to a dangerous sink, and say whether a parser or allow-list stood in between; draws the chain.',
  '  flatten-recover — rebuild the state order of a control-flow-flattened dispatcher from its switch and state variable; VM dispatch is marked unsupported.',
  '  reachability — unreachable blocks, opaque predicates (branch on a constant), loops that cannot exit, and private methods nothing references.',
  '  impl-graph — interface / abstract-class implementation map: in-jar types in one group, external library contracts in another, plus the classes that fail to implement an abstract method.',
  '  bytecode-rules — your own multi-step call sequences from a JSON rule file (`steps`, `within`, `gap`), with four working baseline rules; exportRules writes the template.',
  '  encrypted-constants — recover constants hidden by array split, xor key or segmented base64; a key computed at runtime is reported as unresolved, never guessed.',
  '  license-audit — one matrix for the mod and every META-INF/jars payload: declared licence plus LICENSE file, classified MIT / Apache-2.0 / LGPL / GPL / All Rights Reserved / Custom, with LICENSE_CONFLICT and LICENSE_ARR_EMBEDDED when the bundle cannot ship.',
  '',
  'BOUNDARIES: heuristics are reported with their signals, so a verdict can be checked rather than trusted. Native libraries are reported, not audited. Strong (AES/RC4-grade) string encryption is marked unsupported — this tool does not emulate protectors. cfg and callchain read bytecode only, so a jar with no Code attributes yields nothing; locate matches symbols, not runtime state; mixin-conflict compares declared hooks, so it cannot see a hook added by a third mod at runtime. dataflow tracks one value stack linearly, so it stops (and says so) at an unmodelled opcode or a branch; interpret only runs methods whose every opcode it models, and refuses rather than guessing — it never unpacks an encrypted class; arch-map groups by package name, not by declared module boundaries; semantic-rules matches on reference substrings plus a taint flag, so it reasons about where a value came from, not about what it becomes. taint-flow uses fixed source / sink / sanitizer tables and a linear walk per method, so a custom wrapper around either end needs bytecode-rules; flatten-recover reads only local-variable dispatch — a VM interpreter is reported unsupported and never unpacked; reachability treats an unmodelled opcode as a fall-through edge, so a block it calls dead is dead under that model only; impl-graph sees declared types, not reflection or service loaders; bytecode-rules proves order, not data flow, so the same object between two calls is not verified; encrypted-constants decodes only constants whose values are visible in the instruction stream — a computed key stops recovery and is listed as unresolved; license-audit reads declared metadata and licence text only, so its verdicts come from a policy table and are not legal advice.',
  '',
  `Args: jarPath (required), compareJarPath (bytecode-diff: the older jar; mixin-conflict / mixin-trace: the partner mod — mixin-trace reads its hooks too), rulesPath (rules, bytecode-rules), outputDir (rules export / report / raw tier), maxClasses, maxClassBytes, minStringLength, className / method (cfg, flatten-recover), value / exact (constants, dataflow), fromClass / toClass / depth (callchain), sample / samplePath (locate), maxNodes, exportRules (rules, bytecode-rules), writeReport, checkpoint / resume (taint-flow), reportTier (summary | detailed | raw), includeNestedJars / nestedJarFilter (Jar-in-Jar), iOwnTheRights (required). Allowed modes: ${AUDIT_MODES.join(', ')}.`,
  'Jar-in-Jar: a Fabric host jar may hold no classes of its own and put everything in META-INF/jars/*.jar. Pass includeNestedJars true to run the same mode over each payload as well; the merged findings carry a sourceJar field naming the payload, and a Nested jars table lists what each one contributed. nestedJarFilter narrows the payloads by glob (for example "fabric-api-*.jar"). A payload that fails is reported, not fatal; only a run where every payload failed drops ok.',
  'Jar-in-Jar boundaries: payloads are extracted one at a time to a scratch directory that is removed afterwards, so nothing is left behind and no result depends on that directory. The parent jar is still audited on its own — includeNestedJars adds payloads, it never replaces the parent scan. Each payload is capped by the same maxClasses / maxClassBytes as the parent, so a payload whose scan was capped says so through SCAN_TRUNCATED.',
].join('\n')

function resolveCwd(exec: ToolExec | undefined, config: PluginConfig): string {
  const fromExec = (exec as unknown as { cwd?: unknown } | undefined)?.cwd
  if (typeof fromExec === 'string' && fromExec.trim() !== '') return fromExec
  if (typeof process.cwd === 'function' && process.cwd() !== undefined) return process.cwd()
  return config.outputRoot
}

export function makeAuditTool(config: PluginConfig): ToolDefinition {
  return {
    name: AUDIT_TOOL_NAME,
    description: AUDIT_DESCRIPTION,
    parameters: auditParameters as unknown as Record<string, unknown>,
    output: {
      schema: moduleReportSchema(AUDIT_MODES),
      render: renderModuleReport,
    },
    timeoutMs: 900_000,
    execute: async (rawArgs: unknown, exec: ToolExec) => {
      const cwd = resolveCwd(exec, config)
      const args = parseAuditArgs((rawArgs ?? {}) as Record<string, unknown>, {
        cwd,
        enabled: config.enableAudit,
        deep: config.enableDeepAnalysis,
      })
      const report = await runAudit(args, { signal: exec?.signal })
      return toLossless(report)
    },
  }
}
