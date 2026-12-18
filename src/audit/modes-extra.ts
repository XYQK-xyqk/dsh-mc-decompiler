/**
 * Reverse-audit modes 5–8: rule library, bytecode diff, graded report and
 * custom ClassLoader detection.
 *
 * `rules` is the only mode that can write, and only when `exportRules` is set;
 * `risk-report` writes its dossier unless `writeReport: false`. Everything else
 * is read-only.
 */

import { createHash } from 'node:crypto'
import path from 'node:path'
import { writeFile, mkdir, readFile } from 'node:fs/promises'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { DecompileError } from '../core/errors.js'
import type { EncryptionReport } from '../core/encryption.js'
import type { RiskReport } from '../core/risks.js'
import type { ObfuscationAnalysis } from './modes-core.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { closeScan, scanJar, type AuditClass, type AuditScan } from './scan.js'
import type { AuditToolArgs } from './schema.js'

/* -------------------------------------------------------------------------- */
/* shared helpers                                                             */
/* -------------------------------------------------------------------------- */

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

function outputRootFor(args: AuditToolArgs): string {
  return args.outputDir ?? path.dirname(args.jarPath)
}

async function writeText(target: string, text: string): Promise<number> {
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, text, 'utf8')
  return Buffer.byteLength(text, 'utf8')
}

/* -------------------------------------------------------------------------- */
/* 5. rule library                                                            */
/* -------------------------------------------------------------------------- */

export type RuleScope = 'string' | 'member' | 'class'

export interface AuditRule {
  code: string
  severity: ModuleFinding['severity']
  scope: RuleScope
  pattern: string
  message: string
  flags?: string
}

export interface RuleLibrary {
  version: number
  rules: AuditRule[]
}

export const BUILTIN_RULES: RuleLibrary = {
  version: 1,
  rules: [
    { code: 'SHELL_COMMAND', severity: 'error', scope: 'string', pattern: '(?:cmd(?:\\.exe)?\\s+/c|powershell|bash\\s+-c|/bin/sh)', message: 'literal looks like a shell command' },
    { code: 'HTTP_LITERAL', severity: 'warning', scope: 'string', pattern: '^https?://', message: 'hardcoded HTTP(S) endpoint' },
    { code: 'IP_ADDRESS', severity: 'warning', scope: 'string', pattern: '\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b', message: 'hardcoded IP address' },
    { code: 'BASE64_BLOB', severity: 'info', scope: 'string', pattern: '^[A-Za-z0-9+/]{64,}={0,2}$', message: 'long base64-shaped literal' },
    { code: 'CLASS_FOR_NAME', severity: 'warning', scope: 'member', pattern: 'java\\.lang\\.Class\\.forName', message: 'class loaded by runtime name' },
    { code: 'RUNTIME_EXEC', severity: 'error', scope: 'member', pattern: 'java\\.lang\\.Runtime\\.exec', message: 'starts an external process' },
    { code: 'UNSAFE_CLASS', severity: 'warning', scope: 'class', pattern: '^sun[./]misc[./]Unsafe$', message: 'uses sun.misc.Unsafe' },
  ],
}

function validateRule(value: unknown, index: number): AuditRule {
  if (typeof value !== 'object' || value === null) {
    throw new DecompileError('E_BAD_ARGUMENT', `rule #${index} is not an object`)
  }
  const raw = value as Record<string, unknown>
  const code = typeof raw.code === 'string' && raw.code.trim() !== '' ? raw.code.trim() : undefined
  const pattern = typeof raw.pattern === 'string' && raw.pattern !== '' ? raw.pattern : undefined
  if (code === undefined || pattern === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', `rule #${index} needs both "code" and "pattern"`)
  }
  const severity = raw.severity === 'error' || raw.severity === 'warning' || raw.severity === 'info' ? raw.severity : 'warning'
  const scope = raw.scope === 'string' || raw.scope === 'member' || raw.scope === 'class' ? raw.scope : 'string'
  try {
    new RegExp(pattern, typeof raw.flags === 'string' ? raw.flags : '')
  } catch (error) {
    throw new DecompileError('E_BAD_ARGUMENT', `rule ${code} has an invalid pattern: ${(error as Error).message}`)
  }
  return {
    code,
    severity,
    scope,
    pattern,
    message: typeof raw.message === 'string' && raw.message !== '' ? raw.message : code,
    flags: typeof raw.flags === 'string' ? raw.flags : undefined,
  }
}

export function parseRuleLibrary(value: unknown): RuleLibrary {
  const raw = value as { version?: unknown; rules?: unknown } | unknown[] | null
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { rules?: unknown } | null)?.rules) ? (raw as { rules: unknown[] }).rules : undefined
  if (list === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'rule file must be an array of rules, or { version, rules: [...] }', {
      hint: 'Pass exportRules: true once to write a valid starting file.',
    })
  }
  return { version: 1, rules: list.map((entry, index) => validateRule(entry, index)) }
}

function classEvidence(cls: AuditClass): string {
  return cls.name
}

export function runRules(scan: AuditScan, _args: AuditToolArgs, library: RuleLibrary): ModuleReport {
  const report = makeReport(
    'rules',
    scan.jarPath,
    `${library.rules.length} rule(s) over ${scan.classes.length} class(es)`,
    COPYRIGHT_NOTICE,
  )
  const compiled = library.rules.map((rule) => ({ rule, regex: new RegExp(rule.pattern, rule.flags ?? '') }))
  let matches = 0

  for (const cls of scan.classes) {
    for (const { rule, regex } of compiled) {
      if (rule.scope === 'class') {
        if (regex.test(classEvidence(cls)) || regex.test(cls.internalName)) {
          matches += 1
          report.findings.push(finding(rule.severity, rule.code, rule.message, { file: cls.entry }))
        }
        continue
      }
      if (rule.scope === 'string') {
        for (const literal of cls.code.strings) {
          if (regex.test(literal)) {
            matches += 1
            if (matches > 400) break
            report.findings.push(finding(rule.severity, rule.code, `${rule.message}: ${literal.slice(0, 80)}`, { file: cls.entry }))
          }
        }
        continue
      }
      for (const ref of cls.code.memberRefs) {
        const member = `${ref.owner.replace(/\//g, '.')}.${ref.name}${ref.descriptor}`
        if (regex.test(member)) {
          matches += 1
          report.findings.push(finding(rule.severity, rule.code, `${rule.message}: ${member.slice(0, 120)}`, { file: cls.entry }))
        }
      }
    }
  }

  if (matches === 0) report.findings.push(finding('info', 'RULES_NO_MATCH', 'No rule matched this jar.'))
  report.data = {
    rules: library.rules,
    matchCount: matches,
    tables: [
      {
        title: 'Rules applied',
        headers: ['code', 'severity', 'scope', 'pattern'],
        rows: library.rules.slice(0, 20).map((rule) => [rule.code, rule.severity, rule.scope, rule.pattern]),
      },
    ],
  }
  report.notes.push('Rules are plain regexes over literals, member references or class names; import/export keeps them portable between projects.')
  return finishReport(report)
}

export async function exportRuleLibrary(args: AuditToolArgs, library: RuleLibrary): Promise<{ path: string; bytes: number }> {
  const target = path.join(outputRootFor(args), 'mc-mod-audit-rules.json')
  const bytes = await writeText(target, `${JSON.stringify(library, null, 2)}\n`)
  return { path: target, bytes }
}

/** Resolve the pattern-dialect ruleset (`rulesPath` or the builtin baseline). */
export async function loadRuleLibrary(args: AuditToolArgs): Promise<RuleLibrary> {
  if (args.rulesPath === undefined) return BUILTIN_RULES
  let text: string
  try {
    text = await readFile(args.rulesPath, 'utf8')
  } catch {
    throw new DecompileError('E_JAR_NOT_FOUND', `rule file does not exist: ${args.rulesPath}`, {
      hint: 'Pass rulesPath to a JSON rule file, or omit it to scan with the builtin baseline.',
    })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new DecompileError('E_BAD_ARGUMENT', `rule file is not valid JSON: ${(error as Error).message}`)
  }
  return parseRuleLibrary(parsed)
}

/**
 * Pattern dialect of `semantic-rules` (the absorbed `rules` mode). The legacy
 * report shape and its export filename are kept for 4.x compatibility.
 */
export async function runPatternRulesDialect(scan: AuditScan, args: AuditToolArgs): Promise<ModuleReport> {
  const library = await loadRuleLibrary(args)
  const report = runRules(scan, args, library)
  if (args.mode === 'semantic-rules') report.mode = 'semantic-rules'
  report.data = { ...(report.data as object | undefined), dialect: 'pattern', absorbedMode: 'rules' }
  report.notes = [...report.notes, 'pattern dialect: absorbed `rules` mode; kept compatible through 4.x']
  if (args.exportRules === true) {
    const written = await exportRuleLibrary(args, library)
    report.files.push({ path: written.path, bytes: written.bytes, action: 'created' })
    report.notes.push(`rule library exported to ${written.path}`)
  }
  return report
}

/* -------------------------------------------------------------------------- */
/* 6. bytecode diff                                                           */
/* -------------------------------------------------------------------------- */

interface ClassDigest {
  internalName: string
  access: number
  majorVersion: number
  sourceFile?: string
  constants: string[]
  members: string[]
  methods: Map<string, string>
}

function digestClass(cls: AuditClass): ClassDigest {
  const constants = [...new Set(cls.code.strings)].sort()
  const members = cls.code.methods.map((method) => `${method.name}${method.descriptor}#${method.access}`).sort()
  const methods = new Map<string, string>()
  for (const method of cls.code.methods) {
    const key = `${method.name}${method.descriptor}`
    if (method.code === undefined) {
      methods.set(key, 'no-code')
      continue
    }
    methods.set(key, createHash('sha1').update(method.code.bytes).digest('hex').slice(0, 16))
  }
  return {
    internalName: cls.internalName,
    access: cls.code.access,
    majorVersion: cls.code.majorVersion,
    sourceFile: cls.code.sourceFile,
    constants,
    members,
    methods,
  }
}

function diffSets(left: readonly string[], right: readonly string[]): { added: string[]; removed: string[] } {
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  return {
    added: right.filter((entry) => !leftSet.has(entry)),
    removed: left.filter((entry) => !rightSet.has(entry)),
  }
}

export async function runBytecodeDiff(args: AuditToolArgs): Promise<ModuleReport> {
  const olderPath = args.compareJarPath
  if (olderPath === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', 'compareJarPath is required for bytecode-diff')
  }
  const newer = await scanJar(args.jarPath, { maxClasses: args.maxClasses, maxClassBytes: args.maxClassBytes })
  const older = await scanJar(olderPath, { maxClasses: args.maxClasses, maxClassBytes: args.maxClassBytes })
  const report = makeReport(
    'bytecode-diff',
    args.jarPath,
    `bytecode diff against ${path.basename(olderPath)}`,
    COPYRIGHT_NOTICE,
  )

  try {
    const olderMap = new Map<string, ClassDigest>()
    for (const cls of older.classes) olderMap.set(cls.internalName, digestClass(cls))
    const newerMap = new Map<string, ClassDigest>()
    for (const cls of newer.classes) newerMap.set(cls.internalName, digestClass(cls))

    const added = [...newerMap.keys()].filter((name) => !olderMap.has(name))
    const removed = [...olderMap.keys()].filter((name) => !newerMap.has(name))
    const changed: Array<{
      className: string
      constantsAdded: string[]
      constantsRemoved: string[]
      membersAdded: string[]
      membersRemoved: string[]
      methodsChanged: string[]
      accessChanged: boolean
    }> = []

    for (const [name, next] of newerMap) {
      const previous = olderMap.get(name)
      if (previous === undefined) continue
      const constants = diffSets(previous.constants, next.constants)
      const members = diffSets(previous.members, next.members)
      const methodsChanged: string[] = []
      for (const [key, digest] of next.methods) {
        const before = previous.methods.get(key)
        if (before !== undefined && before !== digest) methodsChanged.push(key)
      }
      const accessChanged = previous.access !== next.access
      if (
        constants.added.length === 0 && constants.removed.length === 0 &&
        members.added.length === 0 && members.removed.length === 0 &&
        methodsChanged.length === 0 && !accessChanged
      ) continue
      changed.push({
        className: next.internalName.replace(/\//g, '.'),
        constantsAdded: constants.added,
        constantsRemoved: constants.removed,
        membersAdded: members.added,
        membersRemoved: members.removed,
        methodsChanged,
        accessChanged,
      })
    }

    for (const name of added.slice(0, 60)) report.findings.push(finding('info', 'CLASS_ADDED', name.replace(/\//g, '.')))
    for (const name of removed.slice(0, 60)) report.findings.push(finding('warning', 'CLASS_REMOVED', name.replace(/\//g, '.')))
    for (const entry of changed.slice(0, 60)) {
      const parts = [
        entry.constantsAdded.length > 0 ? `+${entry.constantsAdded.length} constant(s)` : '',
        entry.constantsRemoved.length > 0 ? `-${entry.constantsRemoved.length} constant(s)` : '',
        entry.methodsChanged.length > 0 ? `${entry.methodsChanged.length} method(s) changed` : '',
        entry.membersAdded.length + entry.membersRemoved.length > 0 ? 'members changed' : '',
        entry.accessChanged ? 'access flags changed' : '',
      ].filter((part) => part !== '')
      report.findings.push(finding('warning', 'CLASS_CHANGED', `${entry.className}: ${parts.join(', ')}`))
    }

    report.data = {
      olderJar: olderPath,
      newerJar: args.jarPath,
      counts: { added: added.length, removed: removed.length, changed: changed.length, unchanged: newerMap.size - added.length - changed.length },
      added: added.map((name) => name.replace(/\//g, '.')),
      removed: removed.map((name) => name.replace(/\//g, '.')),
      changed: changed.slice(0, 120),
      tables: [
        {
          title: 'Changed classes',
          headers: ['class', 'constants', 'methods', 'members'],
          rows: changed.slice(0, 15).map((entry) => [
            entry.className,
            `+${entry.constantsAdded.length}/-${entry.constantsRemoved.length}`,
            String(entry.methodsChanged.length),
            `+${entry.membersAdded.length}/-${entry.membersRemoved.length}`,
          ]),
        },
      ],
    }
  } finally {
    await closeScan(older)
    await closeScan(newer)
  }

  report.notes.push('A method digest covers its bytecode bytes only; a recompiled-but-equivalent method can still differ.')
  report.nextSteps.push('For a source-level view use decompile mode="diff"; this mode catches changes that survive recompilation.')
  return finishReport(report)
}

/* -------------------------------------------------------------------------- */
/* 7. graded risk report                                                      */
/* -------------------------------------------------------------------------- */

function gradeFor(score: number): string {
  if (score >= 90) return 'A'
  if (score >= 75) return 'B'
  if (score >= 60) return 'C'
  if (score >= 40) return 'D'
  return 'F'
}

export async function runRiskReport(scan: AuditScan, args: AuditToolArgs, risks: RiskReport, encryption: EncryptionReport, obfuscation: ObfuscationAnalysis): Promise<ModuleReport> {
  const report = makeReport('risk-report', scan.jarPath, `graded dossier for ${path.basename(args.jarPath)}`, COPYRIGHT_NOTICE)
  const penalty = risks.bySeverity.high * 15 + risks.bySeverity.medium * 5 + risks.bySeverity.low * 1
  const score = Math.max(0, 100 - penalty)
  const grade = gradeFor(score)

  if (risks.bySeverity.high > 0) {
    report.findings.push(
      finding('error', 'RISK_HIGH', `${risks.bySeverity.high} high-severity risk finding(s) (${risks.highest} highest)`, {
        suggestion: 'Review the command/process findings before running or shipping this jar.',
      }),
    )
  }
  if (risks.bySeverity.medium > 0) {
    report.findings.push(finding('warning', 'RISK_MEDIUM', `${risks.bySeverity.medium} medium-severity risk finding(s)`))
  }
  if (encryption.verdict !== 'clean') {
    report.findings.push(finding('warning', 'RISK_PACKED', `entry-level scan says "${encryption.verdict}"${encryption.packerSignals.length > 0 ? ` — protectors: ${encryption.packerSignals.join(', ')}` : ''}`))
  }
  if (obfuscation.verdict !== 'none') {
    report.findings.push(finding('info', 'RISK_OBFUSCATED', `obfuscation verdict ${obfuscation.verdict} (difficulty ${obfuscation.difficulty}/100)`))
  }

  const categories = Object.entries(risks.counts).filter(([, count]) => count > 0)
  const lines: string[] = []
  lines.push(`# Audit report — ${path.basename(args.jarPath)}`, '')
  lines.push(`- Grade: **${grade}** (${score}/100)`)
  lines.push(`- Classes scanned: ${risks.classesScanned}`)
  lines.push(`- Obfuscation: ${obfuscation.verdict} (difficulty ${obfuscation.difficulty}/100, ${obfuscation.confidence} confidence)`)
  lines.push(`- Entry scan: ${encryption.verdict}${encryption.packerSignals.length > 0 ? ` (${encryption.packerSignals.join(', ')})` : ''}`, '')
  lines.push('## Risk categories', '', '| category | count |', '| --- | --- |')
  for (const [category, count] of categories) lines.push(`| ${category} | ${count} |`)
  if (categories.length === 0) lines.push('| none | 0 |')
  lines.push('', '## Findings', '')
  const top = risks.findings.slice(0, 40)
  if (top.length === 0) lines.push('- No risk finding.')
  for (const entry of top) lines.push(`- **[${entry.severity}] ${entry.category}** \`${entry.className}.${entry.method}\` — ${entry.detail} (\`${entry.evidence}\`)`)
  lines.push('', '## Obfuscation signals', '')
  if (obfuscation.signals.length === 0) lines.push('- None above threshold.')
  for (const signal of obfuscation.signals) lines.push(`- ${signal}`)
  lines.push('', '## Recommendations', '')
  lines.push(risks.bySeverity.high > 0 ? '- Treat as untrusted until the high-severity calls are explained.' : '- No high-severity call: still review medium findings before shipping.')
  lines.push(encryption.verdict === 'encrypted' ? '- Entries are encrypted/packed; decompilation will fail or produce garbage.' : '- Entry scan is clean enough for decompilation.')
  lines.push('')

  const markdown = lines.join('\n')
  let markdownPath: string | undefined
  if (args.writeReport) {
    markdownPath = path.join(outputRootFor(args), `${path.basename(args.jarPath, '.jar')}-audit.md`)
    const bytes = await writeText(markdownPath, markdown)
    report.files.push({ path: markdownPath, bytes, action: 'created' })
  }

  report.data = {
    grade,
    score,
    markdownPath,
    counts: { bySeverity: risks.bySeverity, byCategory: risks.counts },
    obfuscation: { verdict: obfuscation.verdict, difficulty: obfuscation.difficulty },
    encryption: { verdict: encryption.verdict, packerSignals: encryption.packerSignals },
    topFindings: risks.findings.slice(0, 20),
    markdown,
    tables: [
      {
        title: 'Risk categories',
        headers: ['category', 'count'],
        rows: categories.map(([category, count]) => [category, String(count)]),
      },
    ],
  }
  return finishReport(report)
}

/* -------------------------------------------------------------------------- */
/* 8. custom ClassLoader / dynamic injection                                  */
/* -------------------------------------------------------------------------- */

const LOADER_SUPERS = ['java/lang/ClassLoader', 'java/net/URLClassLoader', 'java/security/SecureClassLoader']

export interface ClassLoaderAnalysis {
  loaders: Array<{ className: string; superName?: string; defines: boolean }>
  defineCalls: Array<{ className: string; evidence: string }>
  injectionSignals: string[]
}

export function analyzeClassLoaders(scan: AuditScan): ClassLoaderAnalysis {
  const loaderNames = new Set<string>()
  const loaders: ClassLoaderAnalysis['loaders'] = []

  for (const cls of scan.classes) {
    if (cls.code.superName !== undefined && LOADER_SUPERS.includes(cls.code.superName)) {
      loaderNames.add(cls.internalName)
      loaders.push({ className: cls.name, superName: cls.code.superName, defines: false })
    }
  }
  // Second pass: project classes extending another project loader.
  for (const cls of scan.classes) {
    if (cls.code.superName !== undefined && loaderNames.has(cls.code.superName) && !loaderNames.has(cls.internalName)) {
      loaderNames.add(cls.internalName)
      loaders.push({ className: cls.name, superName: cls.code.superName.replace(/\//g, '.'), defines: false })
    }
  }

  const defineCalls: ClassLoaderAnalysis['defineCalls'] = []
  const injectionSignals = new Set<string>()
  for (const cls of scan.classes) {
    for (const ref of cls.code.memberRefs) {
      const defines =
        ref.name === 'defineClass' &&
        (LOADER_SUPERS.includes(ref.owner) || loaderNames.has(ref.owner) || ref.owner === 'sun/misc/Unsafe' || ref.owner.startsWith('java/lang/invoke'))
      if (defines) {
        defineCalls.push({ className: cls.name, evidence: `${ref.owner.replace(/\//g, '.')}.${ref.name}${ref.descriptor}` })
        if (loaderNames.has(ref.owner)) {
          const loader = loaders.find((entry) => entry.className === ref.owner.replace(/\//g, '.'))
          if (loader !== undefined) loader.defines = true
        }
      }
      if (ref.owner === 'java/net/URLClassLoader' && ref.name === '<init>') injectionSignals.add(`${cls.name} builds a URLClassLoader`)
      if (ref.owner === 'java/lang/ClassLoader' && ref.name === 'getResourceAsStream') injectionSignals.add(`${cls.name} loads bytes from the classpath`)
      if (ref.owner === 'java/lang/Class' && ref.name === 'forName') injectionSignals.add(`${cls.name} loads classes by name`)
    }
  }

  return { loaders, defineCalls, injectionSignals: [...injectionSignals] }
}

export function runClassLoader(scan: AuditScan, _args: AuditToolArgs): ModuleReport {
  const analysis = analyzeClassLoaders(scan)
  const report = makeReport(
    'classloader',
    scan.jarPath,
    `${analysis.loaders.length} custom loader(s), ${analysis.defineCalls.length} defineClass call(s), ${analysis.injectionSignals.length} injection signal(s)`,
    COPYRIGHT_NOTICE,
  )

  if (analysis.loaders.length === 0 && analysis.defineCalls.length === 0) {
    report.findings.push(finding('info', 'CLASSLOADER_NONE', 'No custom ClassLoader subclass and no defineClass call was found.'))
  }
  for (const loader of analysis.loaders.slice(0, 20)) {
    report.findings.push(
      finding(loader.defines ? 'warning' : 'info', 'CUSTOM_CLASSLOADER', `${loader.className} extends ${loader.superName ?? '?'}${loader.defines ? ' and defines classes' : ''}`),
    )
  }
  for (const call of analysis.defineCalls.slice(0, 20)) {
    report.findings.push(finding('warning', 'DYNAMIC_DEFINE', `${call.className} calls ${call.evidence}`))
  }
  if (analysis.defineCalls.length > 0 && analysis.injectionSignals.some((signal) => signal.includes('forName'))) {
    report.findings.push(
      finding('warning', 'INJECTION_CHAIN', 'defineClass + Class.forName together can load code that is not in the jar.', {
        suggestion: 'Trace the byte[] source feeding defineClass; that is the real trust boundary.',
      }),
    )
  }

  report.data = {
    loaders: analysis.loaders,
    defineCalls: analysis.defineCalls,
    injectionSignals: analysis.injectionSignals,
    tables: [
      {
        title: 'Loaders',
        headers: ['class', 'super', 'defines classes'],
        rows: analysis.loaders.slice(0, 12).map((entry) => [entry.className, entry.superName ?? '—', entry.defines ? 'yes' : 'no']),
      },
    ],
  }
  if (analysis.injectionSignals.length > 0) report.notes.push(...analysis.injectionSignals.slice(0, 10))
  report.nextSteps.push('If a loader fetches bytes over the network, treat the jar as a loader for remote code and audit the URL/HTTP literals too.')
  return finishReport(report)
}
