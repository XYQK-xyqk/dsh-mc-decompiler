/**
 * Mode list for `mc_mod_audit` (reverse-engineering audit, requirement 1–8).
 *
 * Each mode answers one question about a compiled jar without decompiling it:
 * the audit path must work on jars whose sources the user may not redistribute.
 */

export const AUDIT_MODES = [
  'obfuscation',
  'strings',
  'native',
  'reflection',
  'rules',
  'bytecode-diff',
  'risk-report',
  'classloader',
  'cfg',
  'locate',
  'constants',
  'callchain',
  'mixin-conflict',
  'dataflow',
  'obfuscation-pipeline',
  'mixin-trace',
  'interpret',
  'arch-map',
  'semantic-rules',
  'taint-flow',
  'flatten-recover',
  'reachability',
  'impl-graph',
  'bytecode-rules',
  'encrypted-constants',
  'license-audit',
] as const

export type AuditMode = (typeof AUDIT_MODES)[number]

/**
 * Modes added in v0.12.0 — deep static program analysis. They are gated by
 * `enableDeepAnalysis` so an installation that only wants the original audit
 * surface keeps it.
 */
export const DEEP_MODES = [
  'taint-flow',
  'flatten-recover',
  'reachability',
  'impl-graph',
  'bytecode-rules',
  'encrypted-constants',
] as const satisfies readonly AuditMode[]

export type DeepMode = (typeof DEEP_MODES)[number]

const DEEP_SET: ReadonlySet<string> = new Set<string>(DEEP_MODES)

export function isDeepMode(mode: string): mode is DeepMode {
  return DEEP_SET.has(mode)
}

/** Human-readable one-liner per mode, reused by the tool description. */
export const AUDIT_MODE_SUMMARY: Record<AuditMode, string> = {
  obfuscation: 'classify ProGuard / Allatori / custom control-flow obfuscation and score how hard the jar is to read',
  strings: 'find static string decryption (XOR, base64, digest, cipher) and extract readable plaintext clues',
  native: 'JNI native method signatures, their call sites and bundled native libraries',
  reflection: 'reflective call chains: Class.forName, Method.invoke, setAccessible and friends',
  rules: 'scan with a user-supplied rule library (JSON), exportable as a starting point',
  'bytecode-diff': 'compare two jars at the constant-pool / bytecode level, not the source level',
  'risk-report': 'graded markdown audit report combining risk, encryption and obfuscation scans',
  classloader: 'custom ClassLoader subclasses, defineClass calls and dynamic class injection',
  cfg: 'control-flow graph as Mermaid: basic blocks, branch and exception edges, cyclomatic complexity',
  locate: 'turn a crash trace or log sample back into the classes, methods and literals that produced it',
  constants: 'trace one string or numeric literal to every use, plus the methods that call them',
  callchain: 'class-level call graph from one class, including the calls that leave the jar',
  'mixin-conflict': 'find injections that fight each other: same target, same @At, @Overwrite vs everything',
  dataflow: 'follow one constant across methods and classes as a Mermaid chain: literal → argument → parameter',
  'obfuscation-pipeline': 'decompose stacked protections into layers, score the hardening and list the hard points',
  'mixin-trace': 'walk a mixin hook all the way out: vanilla target → injection → mod logic → calls leaving the jar, through a partner mod when one is passed, including that mod own hooks',
  interpret: 'statically interpret a simple decryptor to recover string constants; strong protection is marked unsupported',
  'arch-map': 'draw the whole jar as a multi-level Mermaid architecture: packages, nested groups, entry points',
  'semantic-rules': 'match vulnerability patterns that need meaning, not signatures: taint origin, call order, branch count',
  'taint-flow': 'trace external input into dangerous sinks as a Mermaid chain, and separate validated from unvalidated paths',
  'flatten-recover': 'rebuild the state order of a control-flow-flattened dispatcher; VM dispatch is marked unsupported',
  reachability: 'branch reachability and dead code: unreachable blocks, opaque predicates, loops that cannot exit, unreferenced private methods',
  'impl-graph': 'interface / abstract-class implementation map across the jar, splitting in-jar types from external library contracts',
  'bytecode-rules': 'match user-defined multi-step bytecode call sequences from a JSON rule file, with a working baseline',
  'encrypted-constants': 'recover constants hidden by array split, xor or segmented base64; computed keys are reported as unresolved, never guessed',
  'license-audit': 'read the licence of the mod and of every embedded Jar-in-Jar payload, classify it and flag a bundle that cannot ship',
}
