/**
 * Root-cause chains for a Minecraft mod failure.
 *
 * The point is not to name the exception — the stack trace already did that. It is
 * to state, in order, what the evidence means, what to check next, and what to
 * change. Each chain is written as observation → hypothesis → check → fix, so a
 * reader can stop as soon as the hypothesis is falsified.
 *
 * The table covers the failures that actually repeat in mod development: a symbol
 * that vanished between versions, a mixin that no longer applies, a registry that
 * was touched after it froze, a jar that was truncated by a bad download, and this
 * plugin's own error codes (which are the ones a user hits first).
 */

export interface Step {
  observation: string
  hypothesis: string
  check: string
  fix: string
}

export interface Explanation {
  id: string
  title: string
  patterns: RegExp[]
  /** A short cause statement, used as the finding message. */
  why: string
  steps: Step[]
}

export const EXPLANATIONS: readonly Explanation[] = [
  {
    id: 'MISSING_SYMBOL',
    title: 'A class or member vanished between versions',
    patterns: [/NoClassDefFoundError[:\s]+([\w/$]+)/, /ClassNotFoundException[:\s]+([\w/$]+)/, /NoSuchMethodError[:\s]+([\w/$]+(?:\.[\w$]+)+)/, /NoSuchFieldError[:\s]+([\w/$]+(?:\.[\w$]+)+)/],
    why: 'the code was compiled against a different version of the game or a mod than the one running',
    steps: [
      { observation: 'The JVM could not resolve a symbol that existed at compile time.', hypothesis: 'The runtime classpath differs from the compile classpath: a different Minecraft, loader or sibling mod version.', check: 'Read the missing name: `net/minecraft/...` means the game changed; another mod\'s package means that mod is absent or a different version.', fix: 'Pin the exact versions in build.gradle and in the mod metadata range, then rebuild — a clean recompile is required, not just a re-zip.' },
      { observation: 'A NoSuchMethodError names a method that your source calls.', hypothesis: 'The method was removed or re-signatured (very common across 1.20.1 → 1.20.5 → 1.21).', check: 'Run `mode="semantic-migrate"` from mc_mod_forward: it lists the API removals a rename migration cannot see.', fix: 'Replace the call with the documented replacement, or guard it behind a version check if you must support both.' },
      { observation: '`net/minecraft/client/...` is the missing class and this is a server run.', hypothesis: 'A client-only class was reached from common code; the dedicated server never loads it.', check: 'Find the caller with bridge `mode="search"`, query the class name; look for it in a non-client package.', fix: 'Move the reference behind a client entry point (FMLClientSetupEvent / ClientModInitializer) and call it through your platform seam.' },
    ],
  },
  {
    id: 'MIXIN_APPLY',
    title: 'A mixin no longer applies',
    patterns: [/Mixin apply failed/i, /InvalidMixinException/i, /InvalidInjectionException/i, /Critical injection failure/i, /could not find any targets/i, /No obfuscation mapping for soft target/i],
    why: 'the target method changed, moved, or the refmap/mapping does not match the running game',
    steps: [
      { observation: 'Mixin failed while transforming a vanilla class.', hypothesis: 'The target descriptor no longer matches, so the injection point is not found.', check: 'Compare the descriptor in `@Inject(method = "...")` with the real one: decompile the current game version or run audit `mode="mixin-conflict"` on the built jar.', fix: 'Update the descriptor (or use `targets` + a stable accessor) and rebuild; a stale mixin jar is never fixed by restarting.' },
      { observation: 'The error mentions a refmap or mapping.', hypothesis: 'The mixin refmap was built for a different mapping set than the runtime uses.', check: 'Confirm the build uses the same mappings as the game (official vs named) and that the refmap is actually inside the jar.', fix: 'Rebuild the refmap (clean build, not incremental) and bump `compatibilityLevel` if the error says so.' },
      { observation: 'Only some hooks fail.', hypothesis: 'An `@At` point or `ordinal` was right for the old body; a new call was added earlier in the method.', check: 'Count the matching calls in the current target method and compare with your ordinal.', fix: 'Prefer `@At("INVOKE")` + `target` over a positional ordinal: it survives edits above it.' },
    ],
  },
  {
    id: 'REGISTRY_FROZEN',
    title: 'A registry was touched after it froze',
    patterns: [/Registry is already frozen/i, /already been frozen/i, /Cannot register .* after/i, /registry.*?(?:is|was) frozen/i, /Duplicate registration/i],
    why: 'registration happened outside the registration window, or the same id was registered twice',
    steps: [
      { observation: 'Registration was attempted after the registry locked.', hypothesis: 'The registering code runs from a static initialiser, a config callback or a lazy getter reached too late.', check: 'Find who calls the register method: `mode="registry-graph"` shows every DeferredRegister and its edges; look for entries with no owner.', fix: 'Register during mod construction (DeferredRegister field + `register(modBus)`), never from a tick handler or config reload.' },
      { observation: 'The same id appears twice.', hypothesis: 'Two code paths register it — often a leftover manual `Registry.register` next to a DeferredRegister entry.', check: 'Search the id with bridge `mode="search"`; both hits are in the report.', fix: 'Keep one owner per id. Audit `mode="rules"` on the built jar flags duplicates as well.' },
    ],
  },
  {
    id: 'MOD_DEPENDENCY',
    title: 'The mod set never reached the game',
    patterns: [/Missing or unsupported mandatory dependencies/i, /requires .* which is missing/i, /Incompatible mod set/i, /Mod .* requires .* of (?:mod|minecraft)/i, /Detected incompatible/i],
    why: 'a declared dependency range excludes the version installed, or the dependency is absent',
    steps: [
      { observation: 'The loader refused to start.', hypothesis: 'A `versionRange` or `dependencies` block is narrower than the installed set.', check: 'Read the required list in the error, then compare with `META-INF/mods.toml` / `neoforge.mods.toml`.', fix: 'Widen the range deliberately (e.g. `[1.21,1.22)`) or install the required version — do not delete the dependency to silence it.' },
      { observation: 'The error names Minecraft itself.', hypothesis: 'The mod was built for a different MC version than the instance.', check: 'Compare `minecraft_version` in gradle.properties with the log header line.', fix: 'Rebuild against the right version; `mode="dependency-check"` catches a gradle/properties mismatch before launch.' },
    ],
  },
  {
    id: 'MAPPINGS',
    title: 'The build cannot see the game at all',
    patterns: [/package net\.minecraft(?:\.\w+)* does not exist/i, /cannot find symbol/i, /symbol:\s+class \w+ location:\s+class \w+/i, /Could not resolve all files for configuration/i],
    why: 'mappings or the loader plugin are not applied, so the game classes are not on the compile classpath',
    steps: [
      { observation: 'Java compilation says the game packages do not exist.', hypothesis: 'The mapping/plugin step did not run — usually a half-configured `build.gradle` or a Gradle cache from another version.', check: 'Run `./gradlew dependencies --configuration compileClasspath` and look for the mapped MC artifact.', fix: 'Fix the plugin block for the target loader, then `./gradlew --refresh-dependencies build` once.' },
      { observation: 'Only one symbol is missing, everything else compiles.', hypothesis: 'That member moved or changed signature in this version.', check: 'Search the decompiled current version for the member name.', fix: 'Use the new member; `mode="semantic-migrate"` lists the known moves for your target.' },
    ],
  },
  {
    id: 'JAR_BROKEN',
    title: 'The jar file itself is damaged',
    patterns: [/zip END header not found/i, /invalid CEN header/i, /ZipException/i, /Invalid or corrupt jarfile/i, /Unexpected end of ZLIB input stream/i],
    why: 'the jar is truncated or partially downloaded',
    steps: [
      { observation: 'Zip parsing failed on a file that should be a jar.', hypothesis: 'The download was interrupted, or something rewrote the file as text (an editor "saving" it).', check: 'Compare the file size with the published one and re-download into a different directory.', fix: 'Re-download; do not try to repair a jar byte-by-byte. For this plugin, run audit `mode="risk-report"` afterwards to confirm the file is readable end to end.' },
    ],
  },
  {
    id: 'JAVA_VERSION',
    title: 'Java version mismatch',
    patterns: [/UnsupportedClassVersionError/i, /class file version (\d+)/i, /requires Java (\d+)/i, /has been compiled by a more recent version/i],
    why: 'the class was compiled for a newer JDK than the one running the game',
    steps: [
      { observation: 'The JVM rejected a class version.', hypothesis: 'Toolchain mismatch: e.g. built with Java 21, launched on Java 17.', check: '`class file version 65` is Java 21, `61` is 17, `55` is 11. Compare with the launcher\'s Java.', fix: 'Set the Gradle toolchain and the launcher to the same major version; every supported target here states its Java version (17 for Forge 1.20.1, 21 for the older NeoForge/Fabric line, 25 for the 26.1 targets).' },
    ],
  },
  {
    id: 'RESOURCE_MISSING',
    title: 'A model or texture is missing',
    patterns: [/Missing texture/i, /Unable to load model/i, /Exception loading model/i, /Missing model/i, /Failed to load (?:texture|model)/i, /FileNotFoundException.*assets/i],
    why: 'the resource path, namespace or file name does not match what the block/item declares',
    steps: [
      { observation: 'The client could not resolve a resource.', hypothesis: 'A path case/namespace mismatch, or the JSON names a texture that was never added.', check: 'Run mc_mod_toolkit `mode="textures"` (missing/unused) and `mode="packcheck"` (lang/model coverage).', fix: 'Fix the path so it matches the registry id exactly (`assets/<modid>/textures/block/<id>.png`), then rebuild — resources are read from the jar, not the source tree.' },
    ],
  },
  {
    id: 'THREAD_VIOLATION',
    title: 'Game state touched off-thread',
    patterns: [/Accessing LegacyRandomSource from wrong thread/i, /may not be called from the wrong thread/i, /can only be called from the (?:main|server) thread/i, /Thread check failed/i],
    why: 'a callback fired on a worker thread and mutated or read world state',
    steps: [
      { observation: 'A thread assertion tripped.', hypothesis: 'Work started on a background thread (HTTP, IO, CompletableFuture) continues into world code.', check: 'Find the `CompletableFuture` / executor in the call path; the stack shows which frame crossed back.', fix: 'Hand the result back to the main thread (`server.execute(...)` or a scheduled tick) before touching level/entity state.' },
    ],
  },
  {
    id: 'CONCURRENT_MOD',
    title: 'A collection was modified while iterating',
    patterns: [/ConcurrentModificationException/i],
    why: 'a tick handler adds or removes from a list that another handler is iterating',
    steps: [
      { observation: 'Iteration detected a structural change.', hypothesis: 'Two handlers mutate the same list; or your own loop removes elements directly.', check: 'Read the stack: the top frame is usually the reader, the writer is not shown.', fix: 'Copy before iterating (`new ArrayList<>(list)`), or use an iterator\'s `remove()`, or a queue drained once per tick.' },
    ],
  },
  {
    id: 'OOM',
    title: 'Out of memory',
    patterns: [/OutOfMemoryError/i, /Java heap space/i, /Metaspace/i, /GC overhead limit exceeded/i],
    why: 'the heap or metaspace ran out — often a leak in a cache or a per-tick allocation',
    steps: [
      { observation: 'Memory exhaustion.', hypothesis: 'Unbounded cache growth, or allocation per tick that the collector cannot keep up with.', check: 'Read the message: `Metaspace` means too many classes (dynamic class loading); `Java heap space` means live objects.', fix: 'Bound the cache and profile with Spark; run mc_mod_forward `mode="perf-scan"` for the allocation-in-loop shapes first.' },
    ],
  },
  {
    id: 'TOOL_ERROR',
    title: 'This plugin rejected the call',
    patterns: [/E_(?:JAR_NOT_FOUND|DECOMPILER_MISSING|DECOMPILER_INVALID|OWNERSHIP_NOT_CONFIRMED|TARGET_UNSUPPORTED|AUDIT_DISABLED|FORWARD_DISABLED|BRIDGE_DISABLED|WORKSPACE_DISABLED|BATCH_NOT_FOUND|PREVIEW_EMPTY|BAD_ARGUMENT)/],
    why: 'the argument the tool needed was missing or contradicted the request',
    steps: [
      { observation: 'The tool answered with a machine-readable code instead of a result.', hypothesis: 'The code names the missing precondition; the `hint` field says which argument fixes it.', check: 'E_JAR_NOT_FOUND → the path is wrong; E_DECOMPILER_MISSING → no decompiler jar configured; E_TARGET_UNSUPPORTED → loader/MC pair outside the supported set.', fix: 'Pass the argument the hint names. Ownership and disabled-module codes are deliberate gates: they are never bypassed by retrying with different casing.' },
    ],
  },
  {
    id: 'NPE_GENERIC',
    title: 'Null in a handler that ran earlier than expected',
    patterns: [/NullPointerException/i],
    why: 'a field the handler assumes is set was null, usually because the handler fired before initialisation finished',
    steps: [
      { observation: 'An NPE with no useful message (common with obfuscated code).', hypothesis: 'The handler runs before mod construction finished, or a static field is read from a class that was not initialised.', check: 'Read the frame: if it is an event handler, check whether it can fire before `FMLCommonSetupEvent` (or `onInitialize`).', fix: 'Guard with a null/late-init check, or move the registration to the setup phase; do not paper over it with a static initialiser that touches registries.' },
    ],
  },
]

export interface MatchedExplanation {
  explanation: Explanation
  /** The symbol captured from the first matching pattern, when there is one. */
  symbol?: string
}

export function explainSample(sample: string): { matches: MatchedExplanation[]; unknown: boolean } {
  const matches: MatchedExplanation[] = []
  for (const explanation of EXPLANATIONS) {
    let symbol: string | undefined
    let hit = false
    for (const pattern of explanation.patterns) {
      const match = new RegExp(pattern.source, pattern.flags.replace('g', '')).exec(sample)
      if (match === null) continue
      hit = true
      if (match[1] !== undefined && match[1] !== '') symbol = match[1]
      break
    }
    if (hit) matches.push({ explanation, symbol })
  }
  return { matches, unknown: matches.length === 0 }
}

/** Best-effort class name from a stack trace, used to label the chain. */
export function firstFrame(sample: string): string | undefined {
  const match = /^\s*at\s+([\w$.]+)\.([\w$<>]+)\(/m.exec(sample)
  if (match === null) return undefined
  return `${match[1]}.${match[2]}`
}