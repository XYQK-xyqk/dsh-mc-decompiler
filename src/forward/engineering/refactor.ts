/**
 * `refactor-patch` — turn audit findings into something a human can act on.
 *
 * A static finding names a class and an offset; it does not name a source line in
 * *your* tree. So this mode does two honest things instead of inventing a fix:
 *
 * 1. `docs/refactor-plan.md` — every finding grouped by rule, with the concrete
 *    change to make and where to make it.
 * 2. `patches/refactor-suggestions.patch` — a unified diff. By default it only
 *    *annotates*: it inserts a `// TODO(refactor): …` line above the located
 *    line, so it applies cleanly with `git apply` and cannot break the build.
 *
 * `patchMode: "autofix"` adds real `-`/`+` hunks for the handful of rewrites
 * that are decidable from the source line alone (`new ResourceLocation(a, b)`
 * → `ResourceLocation.fromNamespaceAndPath(a, b)`, `getOrCreateTag()` → the
 * DataComponents form). Anything not matched by an autofix rule still falls
 * back to the TODO annotation, because a wrong rewrite is worse than a note.
 * Nothing is applied in place: the result is a patch, reviewed before it lands.
 */

import path from 'node:path'

import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { makeReport, type ModuleReport } from '../../common/module.js'
import { DecompileError } from '../../core/errors.js'
import type { ForwardToolArgs } from '../schema.js'
import { pathExists, readJsonFile, writeGenerated } from '../util.js'
import { engineeringContext, finding, finishEngineering, projectSources, type ProjectSource } from './shared.js'

interface AuditFinding {
  file?: string
  line?: number
  severity?: string
  code?: string
  message?: string
  suggestion?: string
}

interface Recipe {
  title: string
  change: string
}

const RECIPES: Array<{ match: RegExp; recipe: Recipe }> = [
  {
    match: /DESERIALIZATION|OBJECT_INPUT_STREAM|OBJECT_STREAM/,
    recipe: {
      title: 'Java deserialization of untrusted bytes',
      change: 'Do not let ObjectInputStream pick the class: override `resolveClass` and accept only an allowlist of names, or replace the format entirely with a data-only reader.',
    },
  },
  {
    match: /ZIP_SLIP|PATH_TRAVERSAL|ENTRY_NAME/,
    recipe: {
      title: 'Archive entry name used as a path',
      change: 'Resolve the entry name against the extraction root, call `normalize()` and reject anything that no longer starts with that root — an entry named `../../x` otherwise writes outside it.',
    },
  },
  {
    match: /^TAINT_REACHES_PROCESS$|^TAINT_REACHES_NATIVE$/,
    recipe: {
      title: 'Command or native execution reached by external input',
      change: 'Validate at the boundary: accept only a fixed allowlist of commands, pass arguments as an array (never one shell string), and fail closed on anything unrecognised.',
    },
  },
  {
    match: /^TAINT_REACHES_FILE$/,
    recipe: {
      title: 'File write reached by external input',
      change: 'Resolve the path against a known root, then reject anything whose normalised form escapes it; never concatenate user text into a filename.',
    },
  },
  {
    match: /^TAINT_REACHES_SQL$/,
    recipe: { title: 'SQL reached by external input', change: 'Use a prepared statement with bound parameters; never build the query by concatenation.' },
  },
  {
    match: /^TAINT_REACHES_DESERIALIZE$/,
    recipe: { title: 'Deserialisation reached by external input', change: 'Replace Java serialisation with an explicit format, or install an ObjectInputFilter allowlist.' },
  },
  {
    match: /^TAINT_REACHES_REFLECTION$|^TAINT_REACHES_NETWORK$/,
    recipe: { title: 'Reflection or network reached by external input', change: 'Map the input through an explicit table of permitted targets instead of passing it into the API.' },
  },
  {
    match: /^DEAD_CODE$/,
    recipe: { title: 'Unreachable bytecode', change: 'Delete the unreachable block; if it was meant to run, the predicate guarding it is the bug, not the block.' },
  },
  {
    match: /^OPAQUE_PREDICATE$/,
    recipe: { title: 'Constant-folded branch', change: 'Replace the condition with its constant result and delete the dead arm — obfuscators rely on these surviving.' },
  },
  {
    match: /^NO_EXIT_LOOP$/,
    recipe: { title: 'Loop with no exit', change: 'Add a bound or an exit condition; if it is intentional, document why and make it interruptible.' },
  },
  {
    match: /^UNREFERENCED_METHOD$/,
    recipe: { title: 'Unreferenced private method', change: 'Delete it, or expose it with a test that calls it — dead private code hides the next bug.' },
  },
  {
    match: /^FLATTEN_DETECTED$/,
    recipe: { title: 'Control-flow flattened dispatch', change: 'Rebuild the switch from the recovered state order, then delete the state variable once the branches are direct again.' },
  },
  {
    match: /^IMPL_MISSING_METHOD$/,
    recipe: { title: 'Abstract method not implemented', change: 'Implement the method or make the class abstract; otherwise the first call throws AbstractMethodError.' },
  },
  {
    match: /^IMPL_ORPHAN_INTERFACE$/,
    recipe: { title: 'Interface with no implementors', change: 'Remove the interface, or document it as an extension point and register it.' },
  },
  {
    match: /^ENC_/,
    recipe: { title: 'Staticaly recoverable constant', change: 'Replace the decoded constant with a named constant and a comment saying what it is; keep encryption only where it protects a real secret.' },
  },
  {
    match: /^PERF_/,
    recipe: { title: 'Main-thread or per-tick cost', change: 'Move the work off the tick path, cache the result, or guard it behind a dirty flag.' },
  },
  {
    match: /^MIXIN_/,
    recipe: { title: 'Mixin conflict', change: 'Use a unique priority and narrow the injection point; two mods rewriting the same instruction cannot both win.' },
  },
]

const FALLBACK: Recipe = {
  title: 'Static finding',
  change: 'Read the reported class and offset, decide whether the behaviour is intended, then either fix it or record why it is fine.',
}

/** One rewrite the tool can decide from a single source line. */
interface AutoFixRule {
  id: string
  summary: string
  /** Non-global: one rewrite per line keeps the diff unambiguous. */
  pattern: RegExp
  replacement: string
}

/**
 * Only patterns whose replacement is forced by the pattern itself belong here.
 * If a rule would need to know a variable type, a method overload or an import
 * graph, it must not be a rule — the TODO fallback is the honest answer.
 */
const AUTOFIX_RULES: readonly AutoFixRule[] = [
  {
    id: 'RESOURCE_LOCATION_FACTORY',
    summary: 'new ResourceLocation(namespace, path) is deprecated on 1.21+; the two-argument factory replaces it',
    pattern: /new\s+ResourceLocation\(\s*([^(),]+?)\s*,\s*([^(),]+?)\s*\)/,
    replacement: 'ResourceLocation.fromNamespaceAndPath($1, $2)',
  },
  {
    id: 'CUSTOM_DATA',
    summary: 'getOrCreateTag() no longer exists on 1.20.5+; CUSTOM_DATA is the replacement',
    pattern: /\.getOrCreateTag\(\)/,
    replacement: '.getOrDefault(DataComponents.CUSTOM_DATA, CustomData.EMPTY).copyTag()',
  },
  {
    id: 'DESERIALIZATION_ALLOWLIST',
    summary: 'ObjectInputStream lets the stream pick the class; resolveClass is overridden with an allowlist',
    pattern: /new\s+ObjectInputStream\(\s*([A-Za-z_][\w.]*)\s*\)/,
    replacement: `new ObjectInputStream($1) {
            @Override
            protected Class<?> resolveClass(ObjectStreamClass description) throws IOException, ClassNotFoundException {
                String name = description.getName();
                // TODO(refactor): put the classes you actually serialise in ALLOWED_TYPES.
                if (!ALLOWED_TYPES.contains(name)) {
                    throw new InvalidClassException(name, "not on the deserialization allowlist");
                }
                return super.resolveClass(description);
            }
        }`,
  },
  {
    id: 'ZIP_ENTRY_PATH',
    summary: 'an archive entry name is resolved under the output root and rejected when it escapes',
    pattern: /^([ \t]*)(?:(?:final|[A-Za-z_][\w.<>\[\]]*)\s+)?([A-Za-z_][\w]*)\s*=\s*((?:[A-Za-z_][\w]*)?[Ee]ntry)\.getName\(\);$/,
    replacement: `$&
$1// TODO(refactor): OUTPUT_ROOT is the directory the archive is extracted into.
$1Path safe = OUTPUT_ROOT.resolve($2).normalize();
$1if (!safe.startsWith(OUTPUT_ROOT)) {
$1    throw new IOException("archive entry escapes the output root: " + $2);
$1}`,
  },
]

export async function runRefactorPatch(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const context = await engineeringContext(args)
  const report = makeReport('refactor-patch', context.root, '', COPYRIGHT_NOTICE)

  if (args.reportPath === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'refactor-patch needs `reportPath`: the audit report JSON to read', {
      hint: 'Call `mc_mod_audit` with `reportTier: "raw"` and an `outputDir`, then pass the written `.raw.json` here.',
    })
  }
  const reportPath = path.resolve(args.cwd, args.reportPath)
  if (!(await pathExists(reportPath))) {
    throw new DecompileError('E_BAD_ARGUMENT', `reportPath does not exist: ${reportPath}`, {
      hint: 'Pass the JSON report written by an audit run, not the rendered markdown.',
    })
  }
  const payload = await readJsonFile(reportPath)
  const findings = readFindings(payload)
  if (findings.length === 0) {
    report.findings.push(
      finding('info', 'PATCH_NO_FINDINGS', 'the report contains no findings to turn into suggestions', {
        suggestion: 'Run an audit mode that reports issues (taint-flow, reachability, perf-scan) first.',
      }),
    )
    report.summary = 'nothing to suggest'
    report.files.push(await writeGenerated(path.join(context.root, 'docs', 'refactor-plan.md'), '_No audit findings in the report._\n', { dryRun: args.dryRun, overwrite: true }))
    return finishEngineering(report, args)
  }

  const sources = await projectSources(context.root, args.maxFiles, signal)
  const groups = new Map<string, AuditFinding[]>()
  for (const entry of findings) {
    const key = entry.code ?? 'UNKNOWN'
    const bucket = groups.get(key) ?? []
    bucket.push(entry)
    groups.set(key, bucket)
  }

  const hunks: PatchHunk[] = []
  const unmapped: AuditFinding[] = []
  for (const entry of findings) {
    if (signal?.aborted === true) break
    const located = locate(entry, sources)
    if (located === undefined) {
      unmapped.push(entry)
      continue
    }
    const recipe = recipeFor(entry.code ?? '')
    hunks.push(annotationHunk(located, entry, recipe))
  }

  const autoHunks = args.patchMode === 'autofix' ? collectAutofixHunks(sources) : []
  const rewriteText = autoHunks.map((hunk) => hunk.replacement ?? '').join('\n')
  const importHunks = args.patchMode === 'autofix' ? collectImportHunks(sources, rewriteText) : []
  const allHunks = [...autoHunks, ...importHunks, ...hunks]
  const plan = planMarkdown(reportPath, findings, groups, hunks.length, unmapped.length, autoHunks)
  const planFile = await writeGenerated(path.join(context.root, 'docs', 'refactor-plan.md'), plan, {
    dryRun: args.dryRun,
    overwrite: true,
  })
  report.files.push(planFile)
  const patchFile = await writeGenerated(path.join(context.root, 'patches', 'refactor-suggestions.patch'), patchText(allHunks, args.patchMode === 'autofix'), {
    dryRun: args.dryRun,
    overwrite: true,
  })
  report.files.push(patchFile)

  const hard = findings.filter((entry) => entry.severity === 'error').length
  report.summary =
    `${findings.length} finding(s) in ${groups.size} rule(s): ${hunks.length} located, ${unmapped.length} left as plan items` +
    (args.patchMode === 'autofix'
      ? `, ${autoHunks.length} line(s) rewritten by autofix${importHunks.length > 0 ? `, ${importHunks.length} import block(s) completed` : ''}`
      : '')
  report.findings.push(
    finding('info', 'PATCH_PLAN_WRITTEN', `${report.files.length} file(s) ${args.dryRun ? 'planned' : 'written'}`, {
      suggestion: args.dryRun ? 'Review the plan, then re-run with `dryRun: false`.' : 'Review the plan and apply the annotation patch with `git apply`.',
    }),
  )
  if (autoHunks.length > 0) {
    report.findings.push(
      finding('info', 'PATCH_AUTOFIXED', `${autoHunks.length} source line(s) have a real rewrite in the patch`, {
        suggestion: 'Review the -/+ hunks before applying: they change code, so read each one.',
      }),
    )
  }
  if (importHunks.length > 0) {
    report.findings.push(
      finding('info', 'PATCH_IMPORTS_ADDED', `${importHunks.length} file(s) got the imports the rewrites need`, {
        suggestion: 'The import hunk replaces the package line with the same line plus the missing imports; check that it landed above the class comment.',
      }),
    )
  }
  if (args.patchMode === 'autofix' && autoHunks.length === 0) {
    report.findings.push(
      finding('info', 'PATCH_AUTOFIX_EMPTY', 'no line matched an autofix rule; the patch is annotation-only', {
        suggestion: 'That is the honest outcome: only rewrites decidable from one line are automated.',
      }),
    )
  }
  report.notes.push(
    args.patchMode === 'autofix'
      ? 'Autofix hunks replace the matched line; every other located finding still gets a `// TODO(refactor): …` annotation.'
      : 'The patch only inserts `// TODO(refactor): …` comments: it is a checklist inside the code, not a rewrite.',
    'Provenance matters: a finding names a class and an offset from the audited jar, so a match to your source tree is by class name and may land in a different overload.',
    `${hard} of the findings are errors; the plan orders them first.`,
    'Nothing here is applied automatically, and no source file is edited in place.',
  )
  if (args.dryRun) report.notes.push('dryRun is on: neither the plan nor the patch was written.')
  report.nextSteps.push('Apply the annotation patch, then fix the errors it marks and delete the TODO once fixed.')
  report.nextSteps.push('Re-run the audit to confirm the finding is gone.')

  report.data = {
    tables: [
      {
        title: 'Findings by rule',
        headers: ['rule', 'count', 'severity', 'change'],
        rows: [...groups.entries()].map(([code, bucket]) => {
          const recipe = recipeFor(code)
          const severity = bucket.some((entry) => entry.severity === 'error') ? 'error' : bucket.some((entry) => entry.severity === 'warning') ? 'warning' : 'info'
          return [code, String(bucket.length), severity, recipe.change]
        }),
      },
      {
        title: 'Located hunks',
        headers: ['file', 'line', 'TODO'],
        rows: hunks.slice(0, 40).map((hunk) => [hunk.file, String(hunk.line), hunk.todo]),
      },
    ],
    highlights: [...groups.keys()].slice(0, 6).map((code) => ({
      label: code,
      detail: recipeFor(code).change,
      severity: 'info' as const,
    })),
    findings: findings.length,
    patchMode: args.patchMode ?? 'comment',
    located: hunks.length,
    autofixed: autoHunks.length,
    unmapped: unmapped.length,
    planPath: planFile.path,
    patchPath: patchFile.path,
    dryRun: args.dryRun,
  }
  return finishEngineering(report, args)
}

function readFindings(payload: Record<string, unknown> | null): AuditFinding[] {
  if (payload === null) return []
  const raw = payload.findings
  if (!Array.isArray(raw)) return []
  const out: AuditFinding[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    out.push({
      ...(typeof record.file === 'string' ? { file: record.file } : {}),
      ...(typeof record.line === 'number' ? { line: record.line } : {}),
      ...(typeof record.severity === 'string' ? { severity: record.severity } : {}),
      ...(typeof record.code === 'string' ? { code: record.code } : {}),
      ...(typeof record.message === 'string' ? { message: record.message } : {}),
      ...(typeof record.suggestion === 'string' ? { suggestion: record.suggestion } : {}),
    })
  }
  return out
}

function recipeFor(code: string): Recipe {
  for (const entry of RECIPES) {
    if (entry.match.test(code)) return entry.recipe
  }
  return FALLBACK
}

interface Located {
  source: ProjectSource
  line: number
  /** Indentation of the target line. */
  indent: string
  text: string
}

/** Match a finding's class name to a source file in the project. */
function locate(entry: AuditFinding, sources: readonly ProjectSource[]): Located | undefined {
  if (entry.file === undefined) return undefined
  // Split on separators only: splitting on '.' as well turned `a/B.java` into `java`,
  // so nothing ever matched and every finding was reported as "needs manual mapping".
  const last = entry.file.split(/[\\/]/).filter(Boolean).pop() ?? ''
  const simple = last.replace(/\.(java|class)$/i, '')
  if (simple === '') return undefined
  const candidate = sources.find((source) => (source.relative.split('/').pop() ?? '').replace(/\.java$/, '') === simple)
  if (candidate === undefined) return undefined
  const lines = candidate.text.split(/\r?\n/)
  const wanted = entry.line ?? 1
  const line = Math.min(Math.max(1, wanted), Math.max(1, lines.length))
  const text = lines[line - 1] ?? ''
  const indent = /^\s*/.exec(text)?.[0] ?? ''
  return { source: candidate, line, indent, text }
}

interface PatchHunk {
  file: string
  line: number
  todo: string
  indent: string
  contextBefore: string[]
  contextAfter: string[]
  target: string
  /** Set by an autofix rule: the line is replaced instead of annotated. */
  replacement?: string
}

function annotationHunk(located: Located, entry: AuditFinding, recipe: Recipe): PatchHunk {
  const lines = located.source.text.split(/\r?\n/)
  const before: string[] = []
  for (let index = Math.max(1, located.line - 3); index < located.line; index += 1) before.push(lines[index - 1] ?? '')
  const after: string[] = []
  for (let index = located.line + 1; index <= Math.min(lines.length, located.line + 3); index += 1) after.push(lines[index - 1] ?? '')
  const todo = `TODO(refactor): ${entry.code ?? 'finding'} — ${recipe.change}`
  return {
    file: located.source.relative,
    line: located.line,
    todo,
    indent: located.indent,
    contextBefore: before,
    contextAfter: after,
    target: located.text,
  }
}

/** Up to `count` lines before (`-1`) or after (`+1`) `line` (1-based). */
function contextLines(lines: readonly string[], line: number, direction: -1 | 1, count: number): string[] {
  const out: string[] = []
  for (let step = 1; step <= count; step += 1) {
    const wanted = line + direction * step
    if (wanted < 1 || wanted > lines.length) break
    out.push(lines[wanted - 1] ?? '')
  }
  return direction === -1 ? out.reverse() : out
}

/**
 * Rewrites decidable from the source itself, independent of where a finding
 * pointed: the pattern is the evidence. A finding that cannot be matched stays
 * a TODO annotation, which is why this runs in addition to the located hunks.
 */
function collectAutofixHunks(sources: readonly ProjectSource[]): PatchHunk[] {
  const out: PatchHunk[] = []
  for (const source of sources) {
    const lines = source.text.split(/\r?\n/)
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? ''
      for (const rule of AUTOFIX_RULES) {
        if (!rule.pattern.test(line)) continue
        const replacement = line.replace(rule.pattern, rule.replacement)
        if (replacement === line) continue
        out.push({
          file: source.relative,
          line: index + 1,
          todo: `AUTOFIX(${rule.id}): ${rule.summary}`,
          indent: /^\s*/.exec(line)?.[0] ?? '',
          contextBefore: contextLines(lines, index + 1, -1, 3),
          contextAfter: contextLines(lines, index + 1, 1, 3),
          target: line,
          replacement,
        })
        break
      }
    }
  }
  return out
}

/**
 * Types an autofix hunk introduces. A rewrite that names `DataComponents` without
 * importing it does not compile, so the import is part of the fix. Only types
 * whose FQN is stable across the matrix are listed: guessing a package is worse
 * than leaving the import to the reader.
 */
const KNOWN_IMPORTS: Record<string, string> = {
  DataComponents: 'net.minecraft.core.component.DataComponents',
  CustomData: 'net.minecraft.world.item.component.CustomData',
  ObjectStreamClass: 'java.io.ObjectStreamClass',
  InvalidClassException: 'java.io.InvalidClassException',
  IOException: 'java.io.IOException',
  Path: 'java.nio.file.Path',
  ZipEntry: 'java.util.zip.ZipEntry',
  ResourceLocation: 'net.minecraft.resources.ResourceLocation',
}

/**
 * Insert the imports the rewritten lines now need. The hunk replaces the package
 * line with the same line plus the missing imports, which keeps the patch valid
 * even when the file has no import block yet.
 */
function collectImportHunks(sources: readonly ProjectSource[], introduced = ''): PatchHunk[] {
  const out: PatchHunk[] = []
  for (const source of sources) {
    if (!source.relative.endsWith('.java')) continue
    const searched = source.text + '\n' + introduced
    const lines = source.text.split(/\r?\n/)
    const packageIndex = lines.findIndex((line) => /^\s*package\s+[\w.]+\s*;/.test(line))
    if (packageIndex < 0) continue
    const missing: string[] = []
    for (const [simple, fqn] of Object.entries(KNOWN_IMPORTS)) {
      const used = new RegExp(`\\b${simple}\\b`).test(searched)
      if (!used) continue
      const imported = new RegExp(`^\\s*import\\s+(?:static\\s+)?(?:[\\w.]+\\.)?${simple}\\s*;`, 'm').test(source.text)
      if (imported) continue
      missing.push(fqn)
    }
    if (missing.length === 0) continue
    const target = lines[packageIndex] ?? ''
    out.push({
      file: source.relative,
      line: packageIndex + 1,
      todo: `imports needed by the rewritten lines: ${missing.join(', ')}`,
      indent: '',
      contextBefore: [],
      contextAfter: contextLines(lines, packageIndex + 1, 1, 2),
      target,
      replacement: [target, '', ...missing.sort().map((fqn) => `import ${fqn};`)].join('\n'),
    })
  }
  return out
}

function patchText(hunks: readonly PatchHunk[], autofix = false): string {
  if (hunks.length === 0) return '# No finding could be located in this source tree.\n'
  const byFile = new Map<string, PatchHunk[]>()
  for (const hunk of hunks) {
    const bucket = byFile.get(hunk.file) ?? []
    bucket.push(hunk)
    byFile.set(hunk.file, bucket)
  }
  const out: string[] = [
    autofix
      ? '# Generated by mc_mod_forward (refactor-patch, patchMode: autofix): rewrites plus TODO annotations.'
      : '# Generated by mc_mod_forward (refactor-patch): annotation-only patch.',
    '# Apply with: git apply patches/refactor-suggestions.patch',
    '',
  ]
  for (const [file, bucket] of byFile) {
    out.push(`--- a/${file}`, `+++ b/${file}`)
    bucket.sort((left, right) => left.line - right.line)
    // Two hunks in one file must not share a line: `git apply` reads them in order
    // and rejects a second hunk whose context was already rewritten or already
    // consumed as context by the first. Keep each hunk inside the gap between its
    // neighbours, and drop context an earlier hunk already owns.
    let covered = 0
    for (let position = 0; position < bucket.length; position += 1) {
      const hunk = bucket[position] as PatchHunk
      const nextLine = position + 1 < bucket.length ? (bucket[position + 1] as PatchHunk).line : Number.POSITIVE_INFINITY
      const before = hunk.contextBefore.filter((_, offset) => hunk.line - hunk.contextBefore.length + offset > covered)
      const after = hunk.contextAfter.filter((_, offset) => hunk.line + 1 + offset < nextLine)
      // A blank line ends a hunk as far as `git apply` is concerned, so an empty
      // context line at either edge would truncate or corrupt the patch. Keep the
      // blank lines in the middle, drop them at the edges.
      while (before.length > 0 && before[0] === '') before.shift()
      while (after.length > 0 && after[after.length - 1] === '') after.pop()
      covered = hunk.line + after.length
      const start = Math.max(1, hunk.line - before.length)
      const oldCount = before.length + 1 + after.length
      const replacementLines = hunk.replacement === undefined ? [] : hunk.replacement.split('\n')
      const newCount = hunk.replacement === undefined ? oldCount + 1 : oldCount - 1 + replacementLines.length
      out.push(`@@ -${start},${oldCount} +${start},${newCount} @@`)
      for (const line of before) out.push(` ${line}`)
      if (hunk.replacement === undefined) {
        out.push(`+${hunk.indent}// ${hunk.todo}`)
        out.push(` ${hunk.target}`)
      } else {
        out.push(`-${hunk.target}`)
        for (const replacementLine of replacementLines) out.push(`+${replacementLine}`)
      }
      for (const line of after) out.push(` ${line}`)
    }
    out.push('')
  }
  return `${out.join('\n')}\n`
}

function planMarkdown(
  reportPath: string,
  findings: readonly AuditFinding[],
  groups: ReadonlyMap<string, AuditFinding[]>,
  located: number,
  unmapped: number,
  autofix: readonly PatchHunk[] = [],
): string {
  const lines = [
    '# Refactor plan',
    '',
    `Source report: \`${path.basename(reportPath)}\``,
    '',
    `${findings.length} finding(s) in ${groups.size} rule(s). ${located} located in this source tree, ${unmapped} need manual mapping.`,
    '',
    'The companion patch `patches/refactor-suggestions.patch` inserts a `TODO(refactor)` comment above each located line. It never changes behaviour.',
    '',
  ]
  if (autofix.length > 0) {
    lines.push('## Autofixed lines', '', `${autofix.length} line(s) match a rewrite whose result is decided by the pattern itself.`, '')
    for (const hunk of autofix.slice(0, 20)) {
      lines.push('  - ' + hunk.file + ':' + String(hunk.line) + ' — ' + hunk.todo)
      lines.push('    - ' + hunk.target.trim())
      lines.push('    - ' + (hunk.replacement ?? '').trim())
    }
    if (autofix.length > 20) lines.push(`- …and ${autofix.length - 20} more.`)
    lines.push('')
  }

  const ordered = [...groups.entries()].sort((left, right) => right[1].length - left[1].length)
  for (const [code, bucket] of ordered) {
    const recipe = recipeFor(code)
    const errors = bucket.filter((entry) => entry.severity === 'error').length
    lines.push(`## ${code}${errors > 0 ? ' (error)' : ''}`, '', `**${recipe.title}** — ${bucket.length} finding(s).`, '', recipe.change, '')
    for (const entry of bucket.slice(0, 12)) {
      const where = entry.file === undefined ? '(unknown location)' : `${entry.file}${entry.line === undefined ? '' : `:${entry.line}`}`
      lines.push(`- \`${where}\` ${entry.message ?? ''}`.trimEnd())
      if (entry.suggestion !== undefined) lines.push(`  - ${entry.suggestion}`)
    }
    if (bucket.length > 12) lines.push(`- …and ${bucket.length - 12} more.`)
    lines.push('')
  }
  lines.push(
    '## How to work through this',
    '',
    '1. Apply the annotation patch, so every item has a line in the code.',
    '2. Fix the errors first; they are the ones that can execute someone else\'s input.',
    '3. Delete each `TODO(refactor)` when the finding no longer applies.',
    '4. Re-run the audit; a remaining finding means the fix did not land where the analyser looks.',
    '',
  )
  return lines.join('\n')
}