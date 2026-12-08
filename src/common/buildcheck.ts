/**
 * `verifyBuild`: a syntax pass over generated or edited Java sources.
 *
 * The generators emit code that references Minecraft and loader classes, and those
 * are not on any classpath this process can see — a full `javac` run therefore
 * reports hundreds of "cannot find symbol" errors that say nothing about the
 * template. What a template *can* be held to is its own syntax: unbalanced
 * braces, a stray token, a broken declaration. This module compiles the sources
 * with no classpath and keeps only the diagnostics that come from the parser,
 * so the finding a user sees is always about the text we wrote.
 *
 * `./gradlew` is detected but never run: a Gradle build downloads a toolchain and
 * a Minecraft artifact set, which is the user's call, not a tool call's.
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { ModuleFinding } from './module.js'

export interface BuildCheckResult {
  status: 'clean' | 'syntax-errors' | 'skipped'
  /** Which compiler answered; `undefined` when nothing could be found. */
  compiler?: string
  /** Java files handed to the compiler. */
  checked: number
  findings: ModuleFinding[]
  notes: string[]
}

export interface BuildCheckOptions {
  root: string
  /** Explicit files; when omitted every `.java` under `root` is used (capped). */
  files?: string[]
  javaVersion?: number
  maxFiles?: number
  timeoutMs?: number
  signal?: AbortSignal
}

/** `JAVA_HOME` first, because PATH often holds a different JDK than the project's. */
export function detectJavac(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const home = env.JAVA_HOME?.trim()
  if (home !== undefined && home !== '') {
    for (const name of ['javac.exe', 'javac']) {
      const candidate = path.join(home, 'bin', name)
      if (existsSync(candidate)) return candidate
    }
  }
  for (const name of ['javac.exe', 'javac']) {
    const probe = spawnSync(name, ['-version'], { encoding: 'utf8' })
    if (probe.error === undefined && probe.status === 0) return name
  }
  return undefined
}

/** The wrapper a project would build with; reported, never executed. */
export function detectGradleWrapper(root: string): string | undefined {
  for (const name of ['gradlew.bat', 'gradlew']) {
    const candidate = path.join(root, name)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

/**
 * Diagnostics that come from the parser rather than from a missing classpath.
 * Everything else is a resolution failure and is counted, not reported.
 */
const SYNTAX_DIAGNOSTIC =
  /expected|illegal start|illegal character|not a statement|reached end of file|unclosed|invalid method declaration|class, interface, enum, or record expected/i

const DIAGNOSTIC_LINE = /^(.+?):(\d+): (?:error|warning): (.*)$/

async function javaFilesUnder(root: string, maxFiles: number): Promise<string[]> {
  const found: string[] = []
  const walk = async (dir: string): Promise<void> => {
    if (found.length >= maxFiles) return
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (found.length >= maxFiles) return
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'build' || entry.name === '.git' || entry.name === 'node_modules') continue
        await walk(full)
        continue
      }
      if (entry.isFile() && entry.name.endsWith('.java')) found.push(full)
    }
  }
  await walk(root)
  return found
}

/**
 * Compile the given sources with no classpath and keep only parser diagnostics.
 *
 * A missing `javac` is not an error: the report says the check was skipped and
 * why, because a machine without a JDK has said nothing about the code.
 */
export async function verifySources(options: BuildCheckOptions): Promise<BuildCheckResult> {
  const findings: ModuleFinding[] = []
  const notes: string[] = []
  const javac = detectJavac()
  if (javac === undefined) {
    findings.push({
      severity: 'info',
      code: 'BUILD_CHECK_SKIPPED',
      message: 'no javac was found (JAVA_HOME is unset and javac is not on PATH), so the sources were not compiled',
      suggestion: 'Install a JDK 21 or point JAVA_HOME at one, then run the tool again.',
    })
    return { status: 'skipped', checked: 0, findings, notes }
  }

  const maxFiles = options.maxFiles ?? 200
  let files = options.files
  if (files === undefined) {
    try {
      const info = await stat(options.root)
      if (!info.isDirectory()) {
        findings.push({
          severity: 'info',
          code: 'BUILD_CHECK_SKIPPED',
          message: `${options.root} is not a directory, so there was nothing to compile`,
        })
        return { status: 'skipped', checked: 0, findings, notes }
      }
    } catch {
      findings.push({
        severity: 'info',
        code: 'BUILD_CHECK_SKIPPED',
        message: `${options.root} does not exist, so there was nothing to compile`,
      })
      return { status: 'skipped', checked: 0, findings, notes }
    }
    files = await javaFilesUnder(options.root, maxFiles)
  }
  if (files.length === 0) {
    findings.push({
      severity: 'info',
      code: 'BUILD_CHECK_SKIPPED',
      message: `no .java file was found under ${options.root}`,
    })
    return { status: 'skipped', checked: 0, findings, notes }
  }
  if (files.length > maxFiles) {
    notes.push(`only the first ${maxFiles} of the Java files were compiled`)
    files = files.slice(0, maxFiles)
  }

  const out = await mkdtemp(path.join(tmpdir(), 'v300-javac-'))
  try {
    // Diagnostics are matched in English: a JDK running under a Chinese or German
    // locale prints 错误 / Fehler instead of error, and a regex tuned to one locale
    // silently reports a broken file as clean.
    const args = ['-J-Duser.language=en', '-J-Duser.country=US', '-proc:none', '-nowarn', '-d', out]
    if (options.javaVersion !== undefined) args.push('--release', String(options.javaVersion))
    args.push(...files)
    const run = spawnSync(javac, args, { encoding: 'utf8', timeout: options.timeoutMs ?? 120_000, maxBuffer: 8 * 1024 * 1024 })
    if (run.error !== undefined) {
      findings.push({
        severity: 'info',
        code: 'BUILD_CHECK_SKIPPED',
        message: `javac could not be run: ${run.error.message}`,
      })
      return { status: 'skipped', compiler: javac, checked: files.length, findings, notes }
    }
    const text = `${run.stdout ?? ''}\n${run.stderr ?? ''}`
    let syntax = 0
    let unresolved = 0
    for (const line of text.split(/\r?\n/)) {
      const match = DIAGNOSTIC_LINE.exec(line)
      if (match === null) continue
      const [, file, lineNumber, message] = match
      if (!SYNTAX_DIAGNOSTIC.test(message)) {
        unresolved += 1
        continue
      }
      syntax += 1
      findings.push({
        severity: 'error',
        code: 'BUILD_COMPILE_ERROR',
        message: `${message.trim()}`,
        file: path.relative(options.root, file ?? '').split(path.sep).join('/'),
        line: Number.parseInt(lineNumber ?? '0', 10),
        suggestion: 'Fix the syntax: this diagnostic comes from the parser, not from a missing classpath.',
      })
    }
    if (syntax === 0 && run.status !== 0 && unresolved === 0) {
      // A non-zero exit with nothing parseable means the compiler did complain about
      // something this reader could not read. Saying so beats reporting a clean build.
      const tail = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '').slice(0, 3).join(' | ')
      findings.push({
        severity: 'error',
        code: 'BUILD_COMPILE_ERROR',
        message: `javac exited with code ${run.status ?? 0} and its output could not be parsed: ${tail === '' ? '(no output)' : tail}`,
        suggestion: 'Read the compiler output directly; the diagnostic format was not recognised.',
      })
    }
    if (unresolved > 0) {
      notes.push(
        `${unresolved} diagnostic(s) were resolution failures (Minecraft and loader classes are not on the classpath) and were not reported as errors`,
      )
    }
    notes.push(
      `${files.length} Java file(s) parsed by ${path.basename(javac)}${options.javaVersion === undefined ? '' : ` --release ${options.javaVersion}`}; ${syntax} syntax error(s)`,
    )
    return { status: syntax === 0 ? 'clean' : 'syntax-errors', compiler: javac, checked: files.length, findings, notes }
  } finally {
    await rm(out, { recursive: true, force: true }).catch(() => undefined)
  }
}
