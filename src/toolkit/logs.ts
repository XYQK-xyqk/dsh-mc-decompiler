/**
 * Minecraft log parser + crash diagnosis.
 *
 * Reads `latest.log`, `crash-*.txt` or a pasted stack trace and turns it into a
 * structure (description, exception chain, stack frames, mod list) plus a
 * ranked list of known causes. Every diagnosis quotes the evidence line it was
 * derived from, so a wrong guess is easy to spot.
 */

import path from 'node:path'

import { readTextFile } from './javasource.js'
import type { Finding } from './types.js'

export interface StackFrame {
  at: string
  causedBy: boolean
}

export interface LogDiagnosis {
  /** Stable rule code (CLASS_VERSION, MIXIN_APPLY, …); UNKNOWN for the fallback. */
  code: string
  category: string
  summary: string
  confidence: 'high' | 'medium' | 'low'
  evidence: string[]
  suggestions: string[]
}

export interface LogReport {
  source: string
  lines: number
  description?: string
  crashTime?: string
  exception?: string
  exceptionMessage?: string
  frames: StackFrame[]
  causedBy: string[]
  mods: Array<{ id: string; version: string }>
  signals: Array<{ code: string; line: number; text: string }>
  diagnoses: LogDiagnosis[]
  findings: Finding[]
  warnings: string[]
}

const CRASH_HEADER = '---- Minecraft Crash Report ----'
const DESCRIPTION = /^Description:\s*(.+)$/
const CRASH_TIME = /^Time:\s*(.+)$/
const FRAME = /^\s*at\s+(.+)$/
const CAUSED_BY = /^Caused by:\s*(.+)$/
const EXCEPTION_HEAD = /^(?:[a-zA-Z_$][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error|Throwable)\b:?\s*(.*)$/
const MOD_LINE = /^\s+([a-z0-9_.-]+)\{([^}]*)\}\s*(?:FORGE|NEOFORGE|FABRIC_LOADER|QUILT|JAVA)?/

interface Rule {
  code: string
  category: string
  pattern: RegExp
  summary: string
  confidence: LogDiagnosis['confidence']
  suggestions: string[]
}

const RULES: Rule[] = [
  {
    code: 'CLASS_VERSION',
    category: 'java-version',
    pattern: /UnsupportedClassVersionError|class file version (\d+)/,
    summary: 'The mod (or a dependency) was compiled for a newer Java than the one launching the game.',
    confidence: 'high',
    suggestions: [
      'Run the game on the Java version the mod targets (Forge 1.20.1 = 17, NeoForge 1.20.5+ = 21).',
      'In the launcher, point the profile at the matching JDK instead of the bundled runtime.',
    ],
  },
  {
    code: 'MIXIN_APPLY',
    category: 'mixin',
    pattern: /MixinApplyError|Mixin apply failed|InvalidInjectionException|Critical injection failure|Redirector was not found/,
    summary: 'A Mixin could not be applied: the target class or member does not exist in this Minecraft/loader version.',
    confidence: 'high',
    suggestions: [
      'Check the mixin target against the exact Minecraft version (obfuscated names differ per version and mapping).',
      'Update the refmap (recompile the mod) or set remap = false only for members that really are stable.',
    ],
  },
  {
    code: 'DEPENDENCY_RANGE',
    category: 'dependencies',
    pattern: /ModResolutionException|Missing or unsupported mandatory dependencies|Incompatible mod set|requires .* of .* which is missing/,
    summary: 'The mod set does not satisfy a declared dependency range.',
    confidence: 'high',
    suggestions: [
      'Read the "Missing or unsupported mandatory dependencies" block: it names the mod and the accepted range.',
      'Install a version inside the range, or widen the range in mods.toml if the older/newer build really works.',
    ],
  },
  {
    code: 'DUPLICATE_MOD',
    category: 'install',
    pattern: /DuplicateModsFoundException|Found a duplicate mod|duplicate modid/,
    summary: 'The same mod id is present twice (often a jar plus its "-sources" or an older copy).',
    confidence: 'high',
    suggestions: ['Keep exactly one jar per mod id in the mods folder and restart.'],
  },
  {
    code: 'OUT_OF_MEMORY',
    category: 'memory',
    pattern: /OutOfMemoryError: Java heap space|OutOfMemoryError: Metaspace/,
    summary: 'The JVM heap (or metaspace) is exhausted.',
    confidence: 'high',
    suggestions: [
      'Raise -Xmx (e.g. 4G for a large modpack) and -XX:MaxMetaspaceSize for modded clients.',
      'Rule out a leak by removing mods in halves; a single mod allocating in a tick loop can exhaust any heap.',
    ],
  },
  {
    code: 'NO_CLASS_DEF',
    category: 'classpath',
    pattern: /NoClassDefFoundError|NoSuchMethodError|NoSuchFieldError|ClassNotFoundException/,
    summary: 'A class/member was referenced but is absent at runtime: dependency or version mismatch.',
    confidence: 'high',
    suggestions: [
      'The frame below the error names the class; find which mod ships it and whether the versions match.',
      'For a development run, re-run `./gradlew build` so the classpath is regenerated.',
    ],
  },
  {
    code: 'NATIVE_LIBRARY',
    category: 'native',
    pattern: /UnsatisfiedLinkError|java\.lang\.UnsatisfiedLinkError|GLFW error|Pixel format not accelerated|Failed to create window/,
    summary: 'A native library or OpenGL context could not be created.',
    confidence: 'medium',
    suggestions: [
      'Update the graphics driver; on Linux install the GL/GLFW packages.',
      'Remove mods that bundle their own LWJGL/native libraries.',
    ],
  },
  {
    code: 'REGISTRY_NULL',
    category: 'registry',
    pattern: /NullPointerException.*(?:Registry|Registries|Holder)|Registry Object not present|Trying to access unbound value/,
    summary: 'A registry object was used before it was bound (class-load order or a static initialiser).',
    confidence: 'medium',
    suggestions: [
      'Do not touch registry values in static initialisers; move the access into the mod constructor or a lazy supplier.',
      'Check that the DeferredRegister is attached to the mod event bus of the right mod id.',
    ],
  },
  {
    code: 'CORRUPT_JAR',
    category: 'install',
    pattern: /Failed to load mod file|zip END header not found|invalid LOC header|Error reading|I\/O error/,
    summary: 'A jar could not be read: truncated download or a non-mod file in the mods folder.',
    confidence: 'high',
    suggestions: ['Re-download the jar; verify its size/hash; remove extracted folders and .part files from mods/.'],
  },
  {
    code: 'GRADLE_RUN',
    category: 'development',
    pattern: /Could not find or load main class|Unsupported class file major version|Could not resolve all (?:files|dependencies)/,
    summary: 'The development run configuration or Gradle classpath is broken.',
    confidence: 'medium',
    suggestions: [
      'Run `./gradlew --refresh-dependencies build` and use the IDE run configuration generated by the loader plugin.',
      'Match the Gradle JVM with the mod Java version (17 for 1.20.1, 21 for 1.20.5+).',
    ],
  },
]

/** Parse a log/crash text into a structured report (no diagnosis yet). */
export function parseLog(source: string, text: string): Omit<LogReport, 'diagnoses' | 'findings' | 'warnings'> {
  const lines = text.split(/\r?\n/)
  const frames: StackFrame[] = []
  const causedBy: string[] = []
  const mods: LogReport['mods'] = []
  const signals: LogReport['signals'] = []
  let description: string | undefined
  let crashTime: string | undefined
  let exception: string | undefined
  let exceptionMessage: string | undefined
  let inMods = false

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string
    const lineNumber = index + 1

    if (line.startsWith(CRASH_HEADER)) signals.push({ code: 'CRASH_REPORT', line: lineNumber, text: line })
    const descriptionMatch = DESCRIPTION.exec(line)
    if (descriptionMatch?.[1] !== undefined && description === undefined) description = descriptionMatch[1].trim()
    const timeMatch = CRASH_TIME.exec(line)
    if (timeMatch?.[1] !== undefined && crashTime === undefined) crashTime = timeMatch[1].trim()

    const causedByMatch = CAUSED_BY.exec(line)
    if (causedByMatch?.[1] !== undefined) {
      causedBy.push(causedByMatch[1].trim())
      frames.push({ at: causedByMatch[1].trim(), causedBy: true })
      continue
    }

    const frameMatch = FRAME.exec(line)
    if (frameMatch?.[1] !== undefined) {
      frames.push({ at: frameMatch[1].trim(), causedBy: false })
      continue
    }

    if (exceptionMessage === undefined) {
      const headMatch = EXCEPTION_HEAD.exec(line)
      if (headMatch !== null) {
        exception = line.split(':')[0]?.trim()
        exceptionMessage = (headMatch[1] ?? '').trim()
        signals.push({ code: 'EXCEPTION', line: lineNumber, text: line.slice(0, 200) })
      }
    }

    if (/^-- (?:Mods|Mod List|FML Mod Discover(?:y|ies)|System Details|System Details) --/.test(line)) {
      inMods = /Mods|Mod List|FML Mod/.test(line)
      continue
    }
    if (inMods) {
      const modMatch = MOD_LINE.exec(line)
      if (modMatch?.[1] !== undefined) mods.push({ id: modMatch[1], version: (modMatch[2] ?? '').trim() })
      continue
    }

    for (const rule of RULES) {
      if (rule.pattern.test(line)) {
        signals.push({ code: rule.code, line: lineNumber, text: line.trim().slice(0, 240) })
        break
      }
    }
  }

  return { source, lines: lines.length, description, crashTime, exception, exceptionMessage, frames, causedBy, mods, signals }
}

/** Turn parsed signals into diagnoses, ordered by confidence then appearance. */
export function diagnoseLog(report: Omit<LogReport, 'diagnoses' | 'findings' | 'warnings'>): LogDiagnosis[] {
  const diagnoses: LogDiagnosis[] = []
  const seen = new Set<string>()
  for (const signal of report.signals) {
    if (seen.has(signal.code)) continue
    const rule = RULES.find((entry) => entry.code === signal.code)
    if (rule === undefined) continue
    seen.add(signal.code)
    const evidence = [signal.text]
    if (report.description !== undefined) evidence.push(`Description: ${report.description}`)
    const nextFrame = report.frames.find((frame) => !frame.causedBy)
    if (nextFrame !== undefined) evidence.push(`at ${nextFrame.at}`)
    diagnoses.push({
      code: rule.code,
      category: rule.category,
      summary: rule.summary,
      confidence: rule.confidence,
      evidence,
      suggestions: rule.suggestions,
    })
  }
  if (diagnoses.length === 0 && report.exception !== undefined) {
    diagnoses.push({
      code: 'UNKNOWN',
      category: 'unknown',
      summary: `Unrecognised ${report.exception}; the stack frames below are the best lead.`,
      confidence: 'low',
      evidence: [`${report.exception}${report.exceptionMessage !== undefined && report.exceptionMessage !== '' ? `: ${report.exceptionMessage}` : ''}`],
      suggestions: [
        'Search the first mod frame (a class that is not net.minecraft.*) for the failing call.',
        'Update that mod and the loader, then retry; if it persists open an issue with this log.',
      ],
    })
  }
  return diagnoses
}

/** Full pipeline: parse + diagnose + convert to findings. */
export function analyzeLog(source: string, text: string): LogReport {
  const parsed = parseLog(source, text)
  const diagnoses = diagnoseLog(parsed)
  const findings: Finding[] = diagnoses.map((diagnosis) => ({
    severity: diagnosis.confidence === 'high' ? 'error' : diagnosis.confidence === 'medium' ? 'warning' : 'info',
    code: `LOG_${diagnosis.category.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`,
    message: `${diagnosis.summary} (${diagnosis.category})`,
    suggestion: diagnosis.suggestions[0],
  }))
  const warnings: string[] = []
  if (parsed.frames.length === 0) warnings.push('No stack frames were found; the pasted text may be truncated.')
  if (parsed.mods.length === 0) warnings.push('No mod list was found (crash reports include one under "-- Mods --").')
  return { ...parsed, diagnoses, findings, warnings }
}

/** Read the tail of a log file (large logs are common). */
export async function readLogTail(logPath: string, maxBytes = 2 * 1024 * 1024): Promise<string | undefined> {
  const text = await readTextFile(logPath)
  if (text === undefined) return undefined
  return text.length <= maxBytes ? text : text.slice(text.length - maxBytes)
}

/** Markdown rendering shared by the tool report. */
export function renderLogReport(report: LogReport): string {
  const lines: string[] = []
  lines.push(`**Log** ${path.basename(report.source)} — ${report.lines} line(s)`)
  if (report.crashTime !== undefined) lines.push(`**Time** ${report.crashTime}`)
  if (report.description !== undefined) lines.push(`**Description** ${report.description}`)
  if (report.exception !== undefined) lines.push(`**Exception** ${report.exception}${report.exceptionMessage !== undefined && report.exceptionMessage !== '' ? `: ${report.exceptionMessage}` : ''}`)
  if (report.mods.length > 0) lines.push(`**Mods** ${report.mods.length} (e.g. ${report.mods.slice(0, 5).map((mod) => `${mod.id} ${mod.version}`).join(', ')})`)
  lines.push('')
  lines.push('**Diagnosis**')
  if (report.diagnoses.length === 0) {
    lines.push('- No known failure pattern matched.')
  } else {
    for (const diagnosis of report.diagnoses) {
      lines.push(`- [${diagnosis.confidence}] ${diagnosis.category}: ${diagnosis.summary}`)
      for (const suggestion of diagnosis.suggestions) lines.push(`  - ${suggestion}`)
    }
  }
  if (report.frames.length > 0) {
    lines.push('')
    lines.push('**First frames**')
    for (const frame of report.frames.slice(0, 8)) lines.push(`- ${frame.causedBy ? 'Caused by: ' : 'at '}${frame.at}`)
  }
  return lines.join('\n')
}
