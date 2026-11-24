/**
 * `guard` — audit findings become source-level rules.
 *
 * The audit tool reads compiled jars; this mode reads the sources being
 * written. It derives a rule set from an audit rule library (or the built-in
 * baseline) and checks every Java line against it, so the dangerous construct
 * is caught while it is still a diff-sized change rather than after packaging.
 */

import { stat } from 'node:fs/promises'
import path from 'node:path'

import { DecompileError } from '../core/errors.js'
import { finishReport, makeReport, type ModuleReport, type ModuleSeverity } from '../common/module.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import { walkFiles } from '../toolkit/javasource.js'
import { readTextFileSafe, writeGenerated } from '../forward/util.js'
import type { AuditRule, RuleLibrary } from '../audit/modes-extra.js'
import type { BridgeToolArgs } from './schema.js'

/**
 * Source-level baseline. The audit baseline targets constant-pool entries; a
 * source tree needs the call shape instead, so the patterns differ on purpose.
 */
export const GUARD_RULES: AuditRule[] = [
  {
    code: 'GUARD_RUNTIME_EXEC',
    severity: 'error',
    scope: 'member',
    pattern: 'Runtime\\.getRuntime\\(\\s*\\)\\s*\\.\\s*exec\\s*\\(',
    message: 'Runtime.exec() from mod code can run arbitrary commands — never ship it in a released mod',
  },
  {
    code: 'GUARD_PROCESS_BUILDER',
    severity: 'warning',
    scope: 'member',
    pattern: 'new\\s+ProcessBuilder\\s*\\(',
    message: 'ProcessBuilder spawns an external process; mods should almost never do this',
  },
  {
    code: 'GUARD_SYSTEM_EXIT',
    severity: 'warning',
    scope: 'member',
    pattern: 'System\\s*\\.\\s*exit\\s*\\(',
    message: 'System.exit() in a mod kills the client/server process',
  },
  {
    code: 'GUARD_FOR_NAME',
    severity: 'info',
    scope: 'member',
    pattern: 'Class\\s*\\.\\s*forName\\s*\\(',
    message: 'Reflective class loading: verify the target is a constant, or it will fail in a obfuscated environment',
  },
  {
    code: 'GUARD_ACCESS_OVERRIDE',
    severity: 'warning',
    scope: 'member',
    pattern: '\\.\\s*setAccessible\\s*\\(\\s*true\\s*\\)',
    message: 'setAccessible(true) breaks under the module system on Java 17+ for non-opened packages',
  },
  {
    code: 'GUARD_URL_OPEN',
    severity: 'info',
    scope: 'member',
    pattern: 'new\\s+URL\\s*\\(',
    message: 'URL construction is blocking I/O; prefer HttpClient and run it off the render thread',
  },
  {
    code: 'GUARD_FILE_OUTSIDE_CONFIG',
    severity: 'info',
    scope: 'string',
    pattern: 'new\\s+File\\s*\\(\\s*"(?:[A-Za-z]:\\\\|/)',
    message: 'Absolute filesystem path: write under FabricLoader/ModList config dirs instead',
  },
  {
    code: 'GUARD_THREAD_SLEEP',
    severity: 'info',
    scope: 'member',
    pattern: 'Thread\\s*\\.\\s*sleep\\s*\\(',
    message: 'Sleeping on a game thread stalls the tick loop',
  },
]

const SEVERITY_ORDER: Record<ModuleSeverity, number> = { error: 0, warning: 1, info: 2 }

export interface GuardViolation {
  rule: string
  severity: ModuleSeverity
  file: string
  line: number
  text: string
  message: string
}

function compile(rule: AuditRule): RegExp | undefined {
  try {
    return new RegExp(rule.pattern, rule.flags ?? '')
  } catch {
    return undefined
  }
}

async function loadRules(args: BridgeToolArgs, report: ModuleReport): Promise<AuditRule[]> {
  if (args.rulesPath === undefined) return GUARD_RULES
  const target = path.resolve(args.cwd, args.rulesPath)
  const text = await readTextFileSafe(target)
  if (text === null) {
    throw new DecompileError('E_JAR_NOT_FOUND', `rule library not found: ${target}`, {
      hint: 'Pass rulesPath to a JSON rule library, or omit it to use the built-in guard baseline.',
    })
  }
  try {
    const parsed = JSON.parse(text) as unknown
    const library = (Array.isArray(parsed) ? parsed : (parsed as RuleLibrary).rules) as AuditRule[] | undefined
    if (!Array.isArray(library) || library.length === 0) {
      throw new Error('no rules array')
    }
    const usable = library.filter((rule) => typeof rule?.pattern === 'string' && typeof rule?.code === 'string')
    if (usable.length === 0) throw new Error('no usable rule')
    report.notes.push(`loaded ${usable.length} rule(s) from ${target}`)
    return usable
  } catch (error) {
    throw new DecompileError('E_BAD_ARGUMENT', `rule library is not usable JSON: ${(error as Error).message}`, {
      hint: 'Expected `{"version":1,"rules":[{code,severity,scope,pattern,message}]}` or a bare array.',
    })
  }
}

export async function runGuard(args: BridgeToolArgs): Promise<ModuleReport> {
  const root = path.resolve(args.cwd, args.root)
  const info = await stat(root).catch(() => undefined)
  if (info === undefined || !info.isDirectory()) {
    throw new DecompileError('E_BAD_ARGUMENT', `project directory does not exist: ${root}`, {
      hint: 'Pass root (or run the tool with the project as the session cwd).',
    })
  }

  const report = makeReport('guard', root, '', COPYRIGHT_NOTICE)
  const rules = await loadRules(args, report)
  const compiled = rules
    .map((rule) => ({ rule, regex: compile(rule) }))
    .filter((entry): entry is { rule: AuditRule; regex: RegExp } => entry.regex !== undefined)

  if (compiled.length === 0) {
    report.findings.push({
      severity: 'error',
      code: 'GUARD_NO_RULES',
      message: 'no rule compiled: every pattern is an invalid regular expression',
    })
    return finishReport(report)
  }

  const files = await walkFiles(
    root,
    (relative) => relative.endsWith('.java') && !relative.startsWith('build/') && !relative.includes('/build/'),
    { maxFiles: args.maxFiles },
  )

  const violations: GuardViolation[] = []
  let linesScanned = 0

  for (const relative of files) {
    const absolute = path.join(root, relative)
    const text = await readTextFileSafe(absolute)
    if (text === null) continue
    const lines = text.split('\n')
    linesScanned += lines.length
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] as string
      if (line.trim() === '' || line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) continue
      for (const entry of compiled) {
        if (!entry.regex.test(line)) continue
        entry.regex.lastIndex = 0
        violations.push({
          rule: entry.rule.code,
          severity: entry.rule.severity,
          file: relative.split(path.sep).join('/'),
          line: index + 1,
          text: line.trim().slice(0, 160),
          message: entry.rule.message,
        })
      }
    }
  }

  violations.sort((left, right) => {
    const severity = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]
    if (severity !== 0) return severity
    return left.file === right.file ? left.line - right.line : left.file.localeCompare(right.file)
  })

  const byCode = new Map<string, number>()
  for (const violation of violations) byCode.set(violation.rule, (byCode.get(violation.rule) ?? 0) + 1)

  for (const violation of violations.slice(0, 60)) {
    report.findings.push({
      severity: violation.severity,
      code: violation.rule,
      file: violation.file,
      line: violation.line,
      message: `${violation.message} — ${violation.text}`,
    })
  }
  if (violations.length > 60) {
    report.notes.push(`${violations.length - 60} further violation(s) are in the data payload only.`)
  }

  if (violations.length === 0) {
    report.findings.push({
      severity: 'info',
      code: 'GUARD_CLEAN',
      message: `${files.length} source file(s) match none of the ${compiled.length} guard rule(s)`,
    })
  }

  if (args.writeRules && !args.dryRun) {
    const target = path.join(root, 'mc-mod-guard-rules.json')
    const outcome = await writeGenerated(
      target,
      `${JSON.stringify({ version: 1, rules: rules.map((rule) => ({ ...rule })) }, null, 2)}\n`,
      { overwrite: true },
    )
    report.files.push({ path: target, bytes: outcome.bytes, action: outcome.action })
    report.notes.push(`guard ruleset written to ${target} — commit it so the rule set travels with the project.`)
  }

  report.summary = `${files.length} file(s) / ${linesScanned} line(s) checked against ${compiled.length} rule(s): ${violations.length} violation(s)`
  report.data = {
    root,
    rules: rules.length,
    files: files.length,
    linesScanned,
    violations,
    byCode: Object.fromEntries([...byCode.entries()].sort((a, b) => b[1] - a[1])),
    tables: [
      {
        title: 'Violations by rule',
        headers: ['rule', 'count'],
        rows: [...byCode.entries()].sort((a, b) => b[1] - a[1]).map(([code, count]) => [code, String(count)]),
      },
    ],
  }
  report.nextSteps.push('Re-run audit mode="rules" on the built jar to confirm the same construct did not slip through at bytecode level.')
  return finishReport(report)
}
