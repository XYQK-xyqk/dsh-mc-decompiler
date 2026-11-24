/**
 * The decompilation step itself.
 *
 * Command construction, output preparation, and turning a Vineflower run into
 * either a structured result or an error that says what to change. Vineflower
 * is invoked as `java [jvm] -jar vineflower.jar --opts <source> <dest>`; no
 * shell is involved, so paths with spaces and non-ASCII characters are safe.
 */

import { mkdir, readdir, rm, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { DecompileError } from './errors.js'
import type { JavaInfo, VineflowerInfo } from '../types.js'
import type { DecompileResult } from '../types.js'
import type { DecompilerInfo } from '../types.js'
import { buildInvocation } from './backends.js'
import { ZipArchive } from './zip.js'
import { ensureDir, safeJoin } from '../util/fsx.js'
import { formatCommand, run } from '../util/spawn.js'
import { tailLines } from '../util/text.js'

export type OutputFormat = 'directory' | 'jar'

/**
 * Vineflower 1.12 does not create the package folders of its `--folder` output
 * when `-only=` is used: `DirectoryResultSaver.saveClassEntry` throws
 * `NoSuchFileException` for `out/com/example/Foo.java` if `out/com/example`
 * does not exist yet. Pre-creating the folders of the candidate classes keeps
 * `only` usable on every platform, and is a no-op otherwise.
 */
export async function preparePackageDirectories(
  outputDir: string,
  classNames: Iterable<string>,
): Promise<number> {
  const dirs = new Set<string>()
  for (const name of classNames) {
    const normalized = name.replace(/\.class$/i, '')
    const slash = normalized.lastIndexOf('/')
    if (slash <= 0) continue
    dirs.add(path.join(outputDir, normalized.slice(0, slash)))
  }
  await Promise.all([...dirs].map((dir) => mkdir(dir, { recursive: true })))
  return dirs.size
}

export interface DecompileOptions {
  jarPath: string
  outputDir: string
  outputFormat: OutputFormat
  /** Class-name filters, one `--only=` per entry. */
  only?: string[]
  extraLibs?: string[]
  threads?: number
  /** Copy non-class resources into the output. */
  includeResources?: boolean
  maxHeapMb?: number
  timeoutMs: number
  signal?: AbortSignal
  logLines?: number
}

/** Reject output directories that already hold content, unless told otherwise. */
export async function prepareOutputDirectory(outputDir: string, overwrite: boolean): Promise<void> {
  let info
  try {
    info = await stat(outputDir)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') {
      throw new DecompileError('E_OUTPUT_NOT_WRITABLE', `Cannot inspect output directory ${outputDir}: ${code ?? String(error)}`)
    }
    try {
      await mkdir(outputDir, { recursive: true })
    } catch (mkdirError) {
      throw new DecompileError(
        'E_OUTPUT_NOT_WRITABLE',
        `Cannot create output directory ${outputDir}: ${(mkdirError as Error).message}`,
        { hint: 'Pick a directory inside your workspace, e.g. `./decompiled/<modname>`, and pass it as `outputDir`.' },
      )
    }
    return
  }

  if (!info.isDirectory()) {
    throw new DecompileError('E_OUTPUT_NOT_WRITABLE', `Output path ${outputDir} exists and is not a directory.`)
  }

  let entries: string[]
  try {
    entries = await readdir(outputDir)
  } catch (error) {
    throw new DecompileError('E_OUTPUT_NOT_WRITABLE', `Cannot read output directory ${outputDir}: ${(error as Error).message}`)
  }

  if (entries.length > 0 && !overwrite) {
    throw new DecompileError('E_OUTPUT_EXISTS', `Output directory ${outputDir} is not empty (${entries.length} entries).`, {
      hint: 'Pass `overwrite: true` to merge into it, or choose a fresh `outputDir`.',
      detail: { outputDir, entries: entries.slice(0, 10) },
    })
  }
}

/** Build the full argv for a run, JVM flags first. */
export function buildCommand(_java: JavaInfo, vineflower: VineflowerInfo, options: DecompileOptions): string[] {
  const args: string[] = []
  if (options.maxHeapMb !== undefined && options.maxHeapMb > 0) args.push(`-Xmx${options.maxHeapMb}m`)
  args.push('-jar', vineflower.path)

  args.push(`--log-level=INFO`)
  if (options.threads !== undefined && options.threads > 0) args.push(`--thread-count=${options.threads}`)
  if (options.includeResources !== true) args.push('--skip-extra-files')

  const format: OutputFormat = options.outputFormat
  args.push(format === 'jar' ? '--file' : '--folder')

  for (const only of options.only ?? []) {
    if (only.trim() !== '') args.push(`-only=${only.trim()}`)
  }
  for (const library of options.extraLibs ?? []) {
    if (library.trim() !== '') args.push(`-e=${path.resolve(library)}`)
  }

  args.push(path.resolve(options.jarPath))
  args.push(path.resolve(options.outputDir))
  return args
}

interface WrittenStats {
  files: number
  bytes: number
}

async function measureOutput(target: string): Promise<WrittenStats> {
  let info
  try {
    info = await stat(target)
  } catch {
    return { files: 0, bytes: 0 }
  }
  if (info.isFile()) return { files: 1, bytes: info.size }
  if (!info.isDirectory()) return { files: 0, bytes: 0 }

  let files = 0
  let bytes = 0
  const stack = [target]
  while (stack.length > 0) {
    const current = stack.pop() as string
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
        continue
      }
      if (!entry.isFile()) continue
      files += 1
      try {
        const fileInfo = await stat(full)
        bytes += fileInfo.size
      } catch {
        /* vanished between listing and stat */
      }
      if (files > 200_000) return { files, bytes }
    }
  }
  return { files, bytes }
}

/** Run Vineflower and translate its outcome into a result or a DecompileError. */
export async function decompileJar(
  java: JavaInfo,
  vineflower: VineflowerInfo,
  options: DecompileOptions,
): Promise<DecompileResult> {
  const argv = buildCommand(java, vineflower, options)
  const commandLine = formatCommand(java.path, argv)

  if (options.signal?.aborted === true) {
    throw new DecompileError('E_CANCELLED', 'Decompilation was cancelled before it started.')
  }

  const result = await run(java.path, argv, {
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  })

  const log = [result.stdout, result.stderr].filter((part) => part.trim() !== '').join('\n')
  const logTail = tailLines(log, options.logLines ?? 40)

  if (result.spawnErrorCode !== undefined) {
    throw new DecompileError(
      'E_JAVA_MISSING',
      `Cannot start ${java.path}: ${result.spawnErrorMessage ?? result.spawnErrorCode}`,
      { hint: 'Check `javaPath` / JAVA_HOME; the file must be the java executable, not a directory.' },
    )
  }

  if (result.timedOut) {
    throw new DecompileError(
      'E_DECOMPILE_TIMEOUT',
      `Vineflower did not finish within ${Math.round(options.timeoutMs / 1000)}s.`,
      {
        hint: 'Raise `timeoutMs` (e.g. 900000), lower `threads`, or narrow the run with `only: ["com/example/mymod"]`.',
        detail: { commandLine, logTail },
      },
    )
  }

  if (result.code !== 0) {
    const hint = hintForLog(log)
    const reason = lastLogLines(log, 6)
    throw new DecompileError(
      'E_DECOMPILE_FAILED',
      `Vineflower exited with code ${String(result.code)}${result.signal ? ` (signal ${result.signal})` : ''}.` +
        (reason === '' ? '' : `\nLog tail:\n${reason}`),
      { hint, detail: { commandLine, logTail } },
    )
  }

  const stats = await measureOutput(options.outputDir)
  if (stats.files === 0) {
    throw new DecompileError('E_DECOMPILE_FAILED', 'Vineflower reported success but produced no files.', {
      hint: 'If `only` was set, check that the pattern matches classes actually present in the jar.',
      detail: { commandLine, logTail },
    })
  }

  return {
    exitCode: result.code,
    timedOut: false,
    durationMs: result.durationMs,
    filesWritten: stats.files,
    totalBytes: stats.bytes,
    logTail,
    commandLine,
  }
}

/**
 * Last few non-blank log lines, so a failed run explains itself in the error
 * text instead of hiding the reason inside a structured `detail` field the
 * caller may never render.
 */
function lastLogLines(log: string, count: number): string {
  return tailLines(log, count * 3)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(-count)
    .join('\n')
}

/** Map the most common Vineflower failures onto an actionable hint. */
function hintForLog(log: string): string {
  if (/OutOfMemoryError/i.test(log)) {
    return 'The JVM ran out of heap. Set `maxHeapMb` (e.g. 4096) or reduce `threads`.'
  }
  if (/UnsupportedClassVersionError/i.test(log)) {
    return 'The jar targets a newer class-file version than the selected JDK. Point `javaPath` at a JDK that matches (17-25 are all supported by Vineflower 1.12).'
  }
  if (/ClassNotFoundException|NoClassDefFoundError/i.test(log)) {
    return 'Missing classpath entries. Add the mod dependencies as `extraLibs` (e.g. the Minecraft/loader jars) with `-e=<path>` semantics.'
  }
  if (/No such file or directory|The system cannot find/i.test(log)) {
    return 'A path passed to Vineflower does not exist. Re-run `mode: "inspect"` to confirm `jarPath` and `outputDir`.'
  }
  return 'Inspect the log tail, then retry with `threads: 1` and a larger `timeoutMs`.'
}

/* -------------------------------------------------------------------------- */
/* multi-backend runner                                                       */
/* -------------------------------------------------------------------------- */

export interface BackendRunOptions {
  java: JavaInfo
  backend: DecompilerInfo
  jarPath: string
  outputDir: string
  outputFormat: OutputFormat
  only?: string[]
  extraLibs?: string[]
  threads?: number
  includeResources?: boolean
  maxHeapMb?: number
  timeoutMs: number
  logLines?: number
  signal?: AbortSignal
}

/** Copy the sources out of a decompiler-produced archive into a directory. */
async function extractSourcesFromArchive(archivePath: string, destination: string, includeResources: boolean): Promise<number> {
  const archive = await ZipArchive.open(archivePath, { maxEntryBytes: 64 * 1024 * 1024 })
  try {
    let written = 0
    for (const entry of archive.entries) {
      if (entry.isDirectory) continue
      const isJava = entry.name.toLowerCase().endsWith('.java')
      if (!isJava && !includeResources) continue
      const target = safeJoin(destination, entry.name)
      if (target === undefined) continue
      const buffer = await archive.read(entry.name)
      await ensureDir(path.dirname(target))
      await writeFile(target, buffer)
      written += 1
    }
    return written
  } finally {
    await archive.close()
  }
}

async function findProducedJar(dir: string): Promise<string | undefined> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return undefined
  }
  const jar = entries.find((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.jar'))
  return jar === undefined ? undefined : path.join(dir, jar.name)
}

/**
 * Prepare a jar-format destination.
 *
 * A jar target is a file, so only its parent directory may be created. Earlier
 * builds called `ensureDir` on the target itself, which left a *directory* at
 * the jar path and made Vineflower abort with "Trying to save ... as a file but
 * there's a directory there already!". An empty leftover directory is removed so
 * an interrupted run cannot poison the next one; a directory that still holds
 * files is refused rather than deleted.
 */
async function prepareJarTarget(target: string): Promise<void> {
  await ensureDir(path.dirname(target))
  const existing = await stat(target).catch(() => undefined)
  if (existing === undefined || existing.isFile()) return
  if (!existing.isDirectory()) {
    throw new DecompileError('E_BAD_ARGUMENT', `Cannot write the jar: ${target} exists and is not a regular file.`, {
      hint: 'Choose an outputDir that does not exist yet, or delete that path first.',
    })
  }
  const stale = await readdir(target)
  if (stale.length > 0) {
    throw new DecompileError(
      'E_BAD_ARGUMENT',
      `Cannot write the jar: a directory holding ${stale.length} entr${stale.length === 1 ? 'y' : 'ies'} already sits at ${target}.`,
      { hint: 'outputFormat "jar" writes one archive; point outputDir at a free path or remove that directory.' },
    )
  }
  await rm(target, { recursive: true, force: true })
}

/**
 * Run the selected backend and normalise its output to a source tree.
 *
 * Fernflower writes an archive *inside* the destination directory, so its output
 * is extracted and the archive removed; when the caller asked for `jar` output,
 * that archive is moved to the requested path instead.
 */
export async function runBackend(options: BackendRunOptions): Promise<DecompileResult> {
  const backend = options.backend
  const vineflowerStyle = backend.kind === 'vineflower'
  const wantsJar = options.outputFormat === 'jar'

  // Only Vineflower and Fernflower can produce an archive themselves. CFR and
  // Procyon write a source directory, and this plugin has no zip writer, so a jar
  // request used to decompile for minutes and then fail with "produced no files"
  // after deleting the scratch tree. Refuse up front instead of doing the work.
  if (wantsJar && !vineflowerStyle && backend.kind !== 'fernflower') {
    throw new DecompileError(
      'E_BAD_ARGUMENT',
      `${backend.label} writes a Java source directory, not an archive, so outputFormat "jar" cannot be served by it.`,
      { hint: 'Use decompiler "vineflower" or "fernflower" for jar output, or leave outputFormat at "directory".' },
    )
  }

  // Fernflower/CFR/Procyon always write a directory; a jar-format request is
  // served by decompiling into a scratch directory and keeping the archive.
  // Vineflower writes the archive itself, and a jar target is a *file*, so only
  // its parent directory may exist up front.
  const jarTarget = vineflowerStyle && wantsJar
  const workDir = !vineflowerStyle && wantsJar ? `${options.outputDir}.work-${process.pid}` : options.outputDir
  if (jarTarget) {
    await prepareJarTarget(options.outputDir)
  } else {
    await ensureDir(workDir)
  }

  try {
    const plan = buildInvocation(backend, {
      jarPath: options.jarPath,
      outputDir: workDir,
      outputFormat: vineflowerStyle ? options.outputFormat : 'directory',
      only: options.only,
      extraLibs: options.extraLibs,
      threads: options.threads,
      includeResources: options.includeResources,
      maxHeapMb: options.maxHeapMb,
    })

    const commandLine = formatCommand(options.java.path, plan.argv)
    if (options.signal?.aborted === true) {
      throw new DecompileError('E_CANCELLED', 'Decompilation was cancelled before it started.')
    }

    const result = await run(options.java.path, plan.argv, { timeoutMs: options.timeoutMs, signal: options.signal })
    const log = [result.stdout, result.stderr].filter((part) => part.trim() !== '').join('\n')
    const logTail = tailLines(log, options.logLines ?? 40)
    const label = backend.label

    if (result.spawnErrorCode !== undefined) {
      throw new DecompileError('E_JAVA_MISSING', `Cannot start ${options.java.path}: ${result.spawnErrorMessage ?? result.spawnErrorCode}`, {
        hint: 'Check `javaPath` / JAVA_HOME; the file must be the java executable, not a directory.',
      })
    }
    if (result.timedOut) {
      throw new DecompileError('E_DECOMPILE_TIMEOUT', `${label} did not finish within ${Math.round(options.timeoutMs / 1000)}s.`, {
        hint: 'Raise `timeoutMs`, lower `threads`, or narrow the run with `only: ["com/example/mymod"]` (Vineflower only).',
        detail: { commandLine, logTail },
      })
    }
    if (result.code !== 0) {
      throw new DecompileError(
        'E_DECOMPILE_FAILED',
        `${label} exited with code ${String(result.code)}${result.signal ? ` (signal ${result.signal})` : ''}.` +
          (lastLogLines(log, 6) === '' ? '' : `\nLog tail:\n${lastLogLines(log, 6)}`),
        { hint: hintForLog(log), detail: { commandLine, logTail } },
      )
    }

    if (backend.kind === 'fernflower') {
      const produced = await findProducedJar(workDir)
      if (produced === undefined) {
        throw new DecompileError('E_DECOMPILE_FAILED', `${label} reported success but wrote no archive.`, {
          hint: 'Fernflower 2.5 writes <input>.jar into the destination directory; check that outputDir is writable.',
          detail: { commandLine, logTail },
        })
      }
      if (wantsJar) {
        await rm(options.outputDir, { force: true })
        await rename(produced, options.outputDir)
      } else {
        await extractSourcesFromArchive(produced, options.outputDir, options.includeResources === true)
        await rm(produced, { force: true })
      }
    }

    const stats = await measureOutput(options.outputDir)
    if (stats.files === 0) {
      throw new DecompileError('E_DECOMPILE_FAILED', `${label} reported success but produced no files.`, {
        hint: 'If `only` was set, check that the pattern matches classes actually present in the jar.',
        detail: { commandLine, logTail },
      })
    }

    if (plan.notes.length > 0 && logTail !== '') {
      // Keep the backend caveats discoverable without changing the result shape.
      return {
        exitCode: result.code,
        timedOut: false,
        durationMs: result.durationMs,
        filesWritten: stats.files,
        totalBytes: stats.bytes,
        logTail: `${plan.notes.join('\n')}\n${logTail}`,
        commandLine,
      }
    }

    return {
      exitCode: result.code,
      timedOut: false,
      durationMs: result.durationMs,
      filesWritten: stats.files,
      totalBytes: stats.bytes,
      logTail,
      commandLine,
    }
  } finally {
    // A scratch directory must not survive a failed run either: the caller only
    // sees the error, so nothing else would ever clean it up.
    if (!vineflowerStyle && wantsJar) {
      await rm(workDir, { recursive: true, force: true })
    }
  }
}
