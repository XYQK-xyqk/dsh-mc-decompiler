/**
 * Environment discovery: the Java runtime and the Vineflower jar.
 *
 * Neither is bundled. This module finds them (in a documented order), proves
 * they actually work — `java -version` is executed, the Vineflower archive is
 * opened and its manifest read — and produces errors that name every path it
 * tried plus the exact fix. Guessing from `which java` is not enough: a stale
 * JRE 8 on PATH is the single most common cause of a failed decompile.
 */

import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

import { DecompileError } from './errors.js'
import { ZipArchive } from './zip.js'
import { formatCommand, run } from '../util/spawn.js'
import { parseManifest } from '../util/text.js'
import type { EnvProbe, JavaInfo, VineflowerInfo, VineflowerSource } from '../types.js'

/** Vineflower 1.12.0 requires Java 17 or newer. */
export const MIN_JAVA_MAJOR = 17

export const VINEFLOWER_VERSION = '1.12.0'
export const VINEFLOWER_MAVEN_URL =
  'https://repo1.maven.org/maven2/org/vineflower/vineflower/1.12.0/vineflower-1.12.0.jar'
export const VINEFLOWER_GITHUB_URL =
  'https://github.com/Vineflower/vineflower/releases/download/1.12.0/vineflower-1.12.0.jar'

const VINEFLOWER_MAIN_CLASS = 'org/jetbrains/java/decompiler/main/decompiler/ConsoleDecompiler.class'
/** Real Vineflower jars are ~1.5 MB; anything far smaller is a download error page. */
const MIN_VINEFLOWER_BYTES = 200_000

export type JavaSource = 'argument' | 'config' | 'JAVA_HOME' | 'PATH'

export interface JavaCandidate {
  path: string
  source: JavaSource
}

export interface EnvResolveOptions {
  /** `javaPath` tool argument — wins over everything. */
  javaPath?: string
  /** `vineflowerPath` tool argument — wins over everything. */
  vineflowerPath?: string
  configJavaPath?: string
  configVineflowerPath?: string
  /** Directory of the installed plugin package (holds `vendor/`). */
  pluginRoot?: string
  cwd?: string
  env?: NodeJS.ProcessEnv
}

function javaExecutableName(): string {
  return process.platform === 'win32' ? 'java.exe' : 'java'
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const raw = env[name]
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  return trimmed === '' ? undefined : trimmed
}

async function isFile(candidate: string): Promise<boolean> {
  try {
    const info = await stat(candidate)
    return info.isFile()
  } catch {
    return false
  }
}

/* -------------------------------------------------------------------------- */
/* Java                                                                        */
/* -------------------------------------------------------------------------- */

/** Every location that will be tried, in order, with where it came from. */
export function javaCandidates(options: EnvResolveOptions = {}): JavaCandidate[] {
  const env = options.env ?? process.env
  const seen = new Set<string>()
  const out: JavaCandidate[] = []

  const push = (candidate: string | undefined, source: JavaSource): void => {
    if (candidate === undefined || candidate === '') return
    const key = process.platform === 'win32' ? candidate.toLowerCase() : candidate
    if (seen.has(key)) return
    seen.add(key)
    out.push({ path: candidate, source })
  }

  push(options.javaPath, 'argument')
  push(options.configJavaPath, 'config')

  const javaHome = envValue(env, 'JAVA_HOME')
  if (javaHome !== undefined) push(path.join(javaHome, 'bin', javaExecutableName()), 'JAVA_HOME')

  push(javaExecutableName(), 'PATH')
  return out
}

export interface ParsedJavaVersion {
  version: string
  major: number
  versionLine: string
}

/**
 * Parse `java -version` output. Java 8 reports `1.8.0_x`; everything newer
 * reports a bare `21.0.2`.
 */
export function parseJavaVersion(output: string): ParsedJavaVersion | undefined {
  const match = /(?:\bjava|openjdk|java runtime)\s+version\s+"([^"]+)"/i.exec(output)
  if (match === null) return undefined

  const version = match[1] as string
  const withoutPrefix = version.startsWith('1.') ? version.slice(2) : version
  const major = Number.parseInt(withoutPrefix.split(/[.+-]/)[0] ?? '', 10)
  if (!Number.isFinite(major)) return undefined

  const versionLine =
    output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => /version\s+"/i.test(line)) ?? (output.split(/\r?\n/)[0] ?? '').trim()

  return { version, major, versionLine }
}

/** Locate a Java 17+ runtime and prove it runs. */
export async function detectJava(options: EnvResolveOptions = {}): Promise<JavaInfo> {
  const candidates = javaCandidates(options)
  const failures: string[] = []

  for (const candidate of candidates) {
    if (path.isAbsolute(candidate.path) && !(await isFile(candidate.path))) {
      failures.push(`${candidate.path} (${candidate.source}: file not found)`)
      continue
    }

    const result = await run(candidate.path, ['-version'], { timeoutMs: 20_000, env: options.env })
    if (result.spawnErrorCode !== undefined) {
      failures.push(`${candidate.path} (${candidate.source}: ${result.spawnErrorCode})`)
      continue
    }

    const combined = `${result.stdout}\n${result.stderr}`
    const parsed = parseJavaVersion(combined)
    if (parsed === undefined) {
      failures.push(`${candidate.path} (${candidate.source}: unrecognised 'java -version' output)`)
      continue
    }

    if (parsed.major < MIN_JAVA_MAJOR) {
      throw new DecompileError(
        'E_JAVA_TOO_OLD',
        `Java ${parsed.version} at ${candidate.path} is too old; Vineflower needs Java ${MIN_JAVA_MAJOR}+.`,
        {
          hint: `Install a JDK 17 or newer (e.g. Temurin 21), then pass \`javaPath\` to the tool or set JAVA_HOME. Currently resolved from ${candidate.source}.`,
          detail: { javaPath: candidate.path, version: parsed.version, major: parsed.major, source: candidate.source },
        },
      )
    }

    return {
      path: candidate.path,
      source: candidate.source,
      versionLine: parsed.versionLine,
      version: parsed.version,
      major: parsed.major,
    }
  }

  throw new DecompileError('E_JAVA_MISSING', 'No working Java runtime was found.', {
    hint: `Install a JDK 17+ (Temurin/Adoptium, Microsoft OpenJDK, GraalVM) and make sure \`java -version\` works, or set JAVA_HOME, or pass the \`javaPath\` argument.`,
    detail: {
      tried: candidates.map((candidate) => `${candidate.path} (${candidate.source})`),
      failures,
      javaHome: envValue(options.env ?? process.env, 'JAVA_HOME') ?? null,
    },
  })
}

/* -------------------------------------------------------------------------- */
/* Vineflower                                                                  */
/* -------------------------------------------------------------------------- */

export interface VineflowerCandidate {
  path: string
  source: VineflowerSource
}

/** Every location that will be tried, in order, with where it came from. */
export function vineflowerCandidates(options: EnvResolveOptions = {}): VineflowerCandidate[] {
  const env = options.env ?? process.env
  const seen = new Set<string>()
  const out: VineflowerCandidate[] = []

  const push = (candidate: string | undefined, source: VineflowerSource): void => {
    if (candidate === undefined || candidate === '') return
    const absolute = path.resolve(options.cwd ?? process.cwd(), candidate)
    const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute
    if (seen.has(key)) return
    seen.add(key)
    out.push({ path: absolute, source })
  }

  push(options.vineflowerPath, 'argument')
  push(options.configVineflowerPath, 'config')
  push(envValue(env, 'DSH_VINEFLOWER_JAR'), 'env')
  push(envValue(env, 'VINEFLOWER_JAR'), 'env')
  if (options.pluginRoot !== undefined) {
    push(path.join(options.pluginRoot, 'vendor', 'vineflower.jar'), 'vendor')
    push(path.join(options.pluginRoot, 'vineflower.jar'), 'vendor')
  }
  push(path.join(options.cwd ?? process.cwd(), 'vineflower.jar'), 'cwd')
  push(path.join(homedir(), '.dsh', 'tools', 'vineflower.jar'), 'dsh-home')

  return out
}

async function inspectVineflower(candidate: VineflowerCandidate): Promise<VineflowerInfo> {
  const info = await stat(candidate.path)
  if (!info.isFile()) {
    throw new DecompileError('E_VINEFLOWER_INVALID', `Vineflower path is not a file: ${candidate.path}`)
  }
  if (info.size < MIN_VINEFLOWER_BYTES) {
    throw new DecompileError(
      'E_VINEFLOWER_INVALID',
      `File at ${candidate.path} is only ${info.size} bytes, which cannot be the Vineflower jar.`,
      { hint: `Download it again from ${VINEFLOWER_MAVEN_URL} (expected ~1.6 MB).` },
    )
  }

  let version: string | undefined
  let hasMainClass = false
  try {
    const archive = await ZipArchive.open(candidate.path, { maxEntryBytes: 256 * 1024 })
    try {
      const manifestText = await archive.readText('META-INF/MANIFEST.MF')
      if (manifestText !== undefined) {
        const manifest = parseManifest(manifestText)
        version = manifest.main['Implementation-Version'] ?? manifest.main['Bundle-Version']
      }
      hasMainClass = archive.has(VINEFLOWER_MAIN_CLASS)
    } finally {
      await archive.close()
    }
  } catch (error) {
    throw new DecompileError(
      'E_VINEFLOWER_INVALID',
      `File at ${candidate.path} is not a readable jar: ${(error as Error).message}`,
      { hint: `Download Vineflower again from ${VINEFLOWER_MAVEN_URL}` },
    )
  }

  return {
    path: candidate.path,
    sizeBytes: info.size,
    version,
    source: candidate.source,
    hasMainClass,
  }
}

/** Locate and validate the Vineflower jar. */
export async function resolveVineflower(options: EnvResolveOptions = {}): Promise<VineflowerInfo> {
  const candidates = vineflowerCandidates(options)
  const failures: string[] = []
  const invalid: string[] = []

  for (const candidate of candidates) {
    if (!(await isFile(candidate.path))) {
      // An explicit vineflowerPath is authoritative: silently falling back to a
      // vendored jar would hide the user's typo.
      if (candidate.source === 'argument') {
        throw new DecompileError(
          'E_VINEFLOWER_MISSING',
          `Vineflower jar not found at vineflowerPath: ${candidate.path}`,
          {
            hint: `Pass an absolute path to vineflower.jar, or download it from ${VINEFLOWER_MAVEN_URL}.`,
            detail: { tried: candidates.map((entry) => `${entry.path} (${entry.source})`), failures },
          },
        )
      }
      failures.push(`${candidate.path} (${candidate.source}: not found)`)
      continue
    }
    try {
      const info = await inspectVineflower(candidate)
      if (!info.hasMainClass) {
        throw new DecompileError(
          'E_VINEFLOWER_INVALID',
          `Jar at ${info.path} does not contain ${VINEFLOWER_MAIN_CLASS} (it is not Vineflower).`,
        )
      }
      return info
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (candidate.source === 'argument') throw error
      invalid.push(`${candidate.path}: ${message}`)
    }
  }

  throw new DecompileError('E_VINEFLOWER_MISSING', `Vineflower ${VINEFLOWER_VERSION} jar was not found.`, {
    hint:
      `Download it once and place it where the plugin looks:\n` +
      `  mkdir -p <plugin>/vendor && curl -L -o <plugin>/vendor/vineflower.jar ${VINEFLOWER_MAVEN_URL}\n` +
      `or pass the \`vineflowerPath\` argument / set DSH_VINEFLOWER_JAR.`,
    detail: { tried: candidates.map((candidate) => `${candidate.path} (${candidate.source})`), failures, invalid },
  })
}

/* -------------------------------------------------------------------------- */
/* combined probe                                                              */
/* -------------------------------------------------------------------------- */

/** Best-effort probe that never throws; used to enrich reports. */
export async function probeEnvironment(options: EnvResolveOptions = {}): Promise<EnvProbe> {
  const probe: EnvProbe = { issues: [] }

  try {
    probe.java = await detectJava(options)
  } catch (error) {
    const failure = error as DecompileError
    probe.issues.push(`[${failure.code ?? 'E_INTERNAL'}] ${failure.message}${failure.hint ? ` — ${failure.hint}` : ''}`)
  }

  try {
    probe.vineflower = await resolveVineflower(options)
  } catch (error) {
    const failure = error as DecompileError
    probe.issues.push(`[${failure.code ?? 'E_INTERNAL'}] ${failure.message}${failure.hint ? ` — ${failure.hint}` : ''}`)
  }

  return probe
}

/** Human-readable java/jar summary for logs and the report header. */
export function describeJava(java: JavaInfo): string {
  return `${java.path} (Java ${java.version}, ${java.source})`
}

/** Human-readable Vineflower summary. */
export function describeVineflower(info: VineflowerInfo): string {
  return `${info.path} (Vineflower ${info.version ?? 'unknown'}, ${info.source})`
}

/** Build the argv for a Vineflower run. */
export function vineflowerArgs(_java: JavaInfo, info: VineflowerInfo, options: string[]): string[] {
  return ['-jar', info.path, ...options]
}

/** One-line command rendering used in reports and errors. */
export function vineflowerCommand(java: JavaInfo, info: VineflowerInfo, options: string[]): string {
  return formatCommand(java.path, vineflowerArgs(java, info, options))
}
