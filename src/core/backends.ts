/**
 * Decompiler backends.
 *
 * Four Java decompilers are supported behind one interface: Vineflower (the
 * default), Fernflower (2.5.0.Final), CFR and Procyon. Each is located the same
 * way (call argument -> config -> environment -> vendor -> cwd) and validated
 * the same way (exists, is a zip, contains its main class), so a broken or
 * half-downloaded jar fails with a precise message instead of a JVM stack
 * trace halfway through a run.
 *
 * The invocation shapes differ enough that each backend owns its argv:
 *   - Vineflower: `-jar vf.jar --folder|-file <src> <dst>` (dir or archive)
 *   - Fernflower: `-cp ff.jar <main> ... -e=<lib> <src> <dstDir>` and it always
 *     writes a jar *inside* dstDir, so the caller extracts it afterwards
 *   - CFR:        `<src> --outputdir <dst> --silent true [--extraclasspath <cp>]`
 *   - Procyon:    `-o <dst> <src>`
 */

import { homedir } from 'node:os'
import path from 'node:path'
import { stat } from 'node:fs/promises'

import { DecompileError, type ErrorCode } from './errors.js'
import type { DecompilerInfo, DecompilerKind, DecompilerSource } from '../types.js'
import { ZipArchive } from './zip.js'
import { parseManifest } from '../util/text.js'

export const DECOMPILER_KINDS: readonly DecompilerKind[] = ['vineflower', 'fernflower', 'cfr', 'procyon']

interface KindSpec {
  label: string
  mainClass: string
  envNames: string[]
  vendorFile: string
  configKey: 'vineflowerPath' | 'fernflowerPath' | 'cfrPath' | 'procyonPath'
  /** Minimum plausible size; anything smaller is a 404 page saved as .jar. */
  minBytes: number
  /** Used when neither the manifest nor the file name carries a version. */
  fallbackVersion?: string
  limitations: string[]
}

const SPECS: Record<DecompilerKind, KindSpec> = {
  vineflower: {
    label: 'Vineflower',
    mainClass: 'org.jetbrains.java.decompiler.main.decompiler.ConsoleDecompiler',
    envNames: ['DSH_VINEFLOWER_JAR', 'VINEFLOWER_JAR'],
    vendorFile: 'vineflower.jar',
    configKey: 'vineflowerPath',
    minBytes: 200_000,
    fallbackVersion: '1.12.0',
    limitations: [],
  },
  fernflower: {
    label: 'Fernflower',
    mainClass: 'org.jetbrains.java.decompiler.main.decompiler.ConsoleDecompiler',
    envNames: ['DSH_FERNFLOWER_JAR', 'FERNFLOWER_JAR'],
    vendorFile: 'fernflower.jar',
    configKey: 'fernflowerPath',
    minBytes: 200_000,
    fallbackVersion: '2.5.0.Final',
    // 2.5.0.Final writes one archive per input and ignores -only.
    limitations: ['only (ignored by Fernflower 2.5.0)', 'output is extracted from its jar'],
  },
  cfr: {
    label: 'CFR',
    mainClass: 'org.benf.cfr.reader.Main',
    envNames: ['DSH_CFR_JAR', 'CFR_JAR'],
    vendorFile: 'cfr.jar',
    configKey: 'cfrPath',
    minBytes: 200_000,
    fallbackVersion: '0.152',
    limitations: ['only (no class-prefix filter)'],
  },
  procyon: {
    label: 'Procyon',
    mainClass: 'com.strobel.decompiler.DecompilerDriver',
    envNames: ['DSH_PROCYON_JAR', 'PROCYON_JAR'],
    vendorFile: 'procyon.jar',
    configKey: 'procyonPath',
    minBytes: 200_000,
    fallbackVersion: '0.6.0',
    limitations: ['only (no class-prefix filter)', 'extraLibs (Procyon resolves only the input jar)'],
  },
}

export interface ResolveDecompilerOptions {
  requested: DecompilerKind | 'auto'
  /** `decompilerPath` argument, applied only to the explicitly requested kind. */
  argumentPath?: string
  config: Partial<Record<'vineflowerPath' | 'fernflowerPath' | 'cfrPath' | 'procyonPath', string>>
  pluginRoot: string
  cwd: string
}


/** Vineflower keeps its historical error code; the other backends share the generic one. */
function codeFor(kind: DecompilerKind, severity: 'missing' | 'invalid'): ErrorCode {
  if (kind === 'vineflower') return severity === 'missing' ? 'E_VINEFLOWER_MISSING' : 'E_VINEFLOWER_INVALID'
  return severity === 'missing' ? 'E_DECOMPILER_MISSING' : 'E_DECOMPILER_INVALID'
}

/** Try one candidate; returns facts when it is a usable decompiler jar. */
async function inspectCandidate(candidate: string, source: DecompilerSource, spec: KindSpec, kind: DecompilerKind): Promise<DecompilerInfo> {
  let info
  try {
    info = await stat(candidate)
  } catch (error) {
    throw new DecompileError(codeFor(kind, 'invalid'), `${spec.label} jar not found at ${candidate}`, {
      hint: `Download it into <plugin>/vendor/${spec.vendorFile} or point ${spec.configKey} at the jar.`,
      detail: { candidate, source, code: (error as NodeJS.ErrnoException).code },
    })
  }
  if (!info.isFile()) {
    throw new DecompileError(codeFor(kind, 'invalid'), `${spec.label} path is not a file: ${candidate}`)
  }
  if (info.size < spec.minBytes) {
    throw new DecompileError(
      codeFor(kind, 'invalid'),
      `${spec.label} jar looks truncated (${info.size} bytes < ${spec.minBytes}): ${candidate}`,
      { hint: 'Re-download the jar; a 404/HTML page saved with a .jar extension has this shape.' },
    )
  }

  let archive
  try {
    archive = await ZipArchive.open(candidate)
  } catch (error) {
    throw new DecompileError(codeFor(kind, 'invalid'), `${spec.label} jar is not a readable zip: ${candidate}`, {
      hint: 'Re-download it from the upstream release page.',
      cause: error,
    })
  }

  try {
    const entry = `${spec.mainClass.replace(/\./g, '/')}.class`
    const hasMainClass = archive.find(entry) !== undefined
    if (!hasMainClass) {
      throw new DecompileError(
        codeFor(kind, 'invalid'),
        `${spec.label} jar does not contain ${spec.mainClass}: ${candidate}`,
        { hint: 'This file is not the decompiler distribution, or it is a different major version with a renamed entry point.' },
      )
    }
    const manifestText = await archive.readText('META-INF/MANIFEST.MF').catch(() => undefined)
    const manifest: Record<string, string> = manifestText === undefined ? {} : parseManifest(manifestText).main
    const rawVersion = manifest['Implementation-Version'] ?? manifest['Bundle-Version'] ?? manifest['Specification-Version']
    const version = rawVersion !== undefined && rawVersion.trim() !== ''
      ? rawVersion.trim()
      : guessVersionFromName(path.basename(candidate)) ?? spec.fallbackVersion
    return {
      kind,
      label: version !== undefined ? `${spec.label} ${version}` : spec.label,
      path: path.resolve(candidate),
      sizeBytes: info.size,
      mainClass: spec.mainClass,
      version,
      source,
      hasMainClass,
      limitations: [...spec.limitations],
    }
  } finally {
    await archive.close()
  }
}

function guessVersionFromName(fileName: string): string | undefined {
  const match = /(\d+\.\d+(?:\.\d+)?(?:\.Final)?)/.exec(fileName.replace(/-(sources|javadoc)\.jar$/i, '.jar'))
  return match?.[1]
}

interface Candidate {
  path: string
  source: DecompilerSource
}

async function exists(file: string): Promise<boolean> {
  try {
    const info = await stat(file)
    return info.isFile()
  } catch {
    return false
  }
}

function candidatesFor(kind: DecompilerKind, options: ResolveDecompilerOptions): Candidate[] {
  const spec = SPECS[kind]
  const out: Candidate[] = []
  if (options.argumentPath !== undefined && kind === options.requested) out.push({ path: options.argumentPath, source: 'argument' })
  const configured = options.config[spec.configKey] ?? ''
  if (configured.trim() !== '') out.push({ path: configured, source: 'config' })
  for (const envName of spec.envNames) {
    const value = process.env[envName]
    if (value !== undefined && value.trim() !== '') out.push({ path: value, source: 'env' })
  }
  out.push({ path: path.join(options.pluginRoot, 'vendor', spec.vendorFile), source: 'vendor' })
  out.push({ path: path.join(options.cwd, spec.vendorFile), source: 'cwd' })
  out.push({ path: path.join(homedir(), '.dsh', 'tools', spec.vendorFile), source: 'dsh-home' })
  return out
}

/**
 * Resolve the decompiler to use.
 *
 * `auto` prefers Vineflower (the best-supported backend here), then Fernflower,
 * CFR and Procyon; an explicitly requested kind is authoritative: when its jar
 * is absent the call fails instead of silently running a different decompiler.
 */
export async function resolveDecompiler(options: ResolveDecompilerOptions): Promise<DecompilerInfo> {
  const order: DecompilerKind[] = options.requested === 'auto'
    ? ['vineflower', 'fernflower', 'cfr', 'procyon']
    : [options.requested]

  const failures: string[] = []
  for (const kind of order) {
    const spec = SPECS[kind]
    for (const candidate of candidatesFor(kind, options)) {
      if (!(await exists(candidate.path))) {
        if (candidate.source === 'argument' || candidate.source === 'config') {
          // An explicitly named jar that does not exist is a hard error: falling
          // back would hide a typo behind a different decompiler's output.
          throw new DecompileError(codeFor(kind, 'missing'), `${spec.label} jar not found at ${candidate.path} (from ${candidate.source}).`, {
            hint: `Fix the path${candidate.source === 'config' ? ` (config ${spec.configKey})` : ' (decompilerPath)'}, or download ${spec.vendorFile} into <plugin>/vendor/.`,
          })
        }
        continue
      }
      try {
        return await inspectCandidate(candidate.path, candidate.source, spec, kind)
      } catch (error) {
        failures.push(error instanceof DecompileError ? `${error.code}: ${error.message}` : String(error))
      }
    }
  }

  const detail = failures.length > 0 ? `\nTried:\n${failures.join('\n')}` : ''
  throw new DecompileError(
    'E_DECOMPILER_MISSING',
    options.requested === 'auto'
      ? `No decompiler jar is installed (looked for Vineflower, Fernflower, CFR and Procyon).${detail}`
      : `${SPECS[options.requested].label} is not installed.${detail}`,
    {
      hint:
        'Put vineflower.jar (default), fernflower.jar, cfr.jar or procyon.jar in <plugin>/vendor/, or set the matching config key. '
        + 'The README lists the upstream download URLs.',
    },
  )
}

/* -------------------------------------------------------------------------- */
/* invocation                                                                 */
/* -------------------------------------------------------------------------- */

export interface BackendRunOptions {
  jarPath: string
  outputDir: string
  outputFormat: 'directory' | 'jar'
  only?: string[]
  extraLibs?: string[]
  threads?: number
  includeResources?: boolean
  maxHeapMb?: number
}

export interface InvocationPlan {
  /** Arguments after the java executable. */
  argv: string[]
  /** `jar` means the backend writes an archive the caller must extract. */
  outputMode: 'directory' | 'jar'
  /** Notes worth surfacing in the report. */
  notes: string[]
}

/** Build the argv for the selected backend. */
export function buildInvocation(info: DecompilerInfo, options: BackendRunOptions): InvocationPlan {
  const notes: string[] = []
  const source = path.resolve(options.jarPath)
  const destination = path.resolve(options.outputDir)
  const libraries = (options.extraLibs ?? []).map((entry) => path.resolve(entry)).filter((entry) => entry.trim() !== '')

  if (info.kind !== 'vineflower') {
    // CFR/Fernflower/Procyon ship without a Main-Class, so -cp + main class.
    notes.push(`${info.label} is launched via -cp ${info.mainClass}.`)
  }
  if ((options.only?.length ?? 0) > 0 && info.kind !== 'vineflower') {
    notes.push(`${info.label} does not support class-prefix filters; the whole jar is decompiled and "only" is ignored.`)
  }

  const jvm: string[] = []
  if (options.maxHeapMb !== undefined && options.maxHeapMb > 0) jvm.push(`-Xmx${options.maxHeapMb}m`)

  switch (info.kind) {
    case 'vineflower': {
      const argv = [...jvm, '-jar', info.path, '--log-level=INFO']
      if (options.threads !== undefined && options.threads > 0) argv.push(`--thread-count=${options.threads}`)
      if (options.includeResources !== true) argv.push('--skip-extra-files')
      argv.push(options.outputFormat === 'jar' ? '--file' : '--folder')
      for (const only of options.only ?? []) if (only.trim() !== '') argv.push(`-only=${only.trim()}`)
      for (const library of libraries) argv.push(`-e=${library}`)
      argv.push(source, destination)
      return { argv, outputMode: options.outputFormat, notes }
    }
    case 'fernflower': {
      // Fernflower 2.5 writes `<input>.jar` into the destination directory and
      // copies resources unless told otherwise; the caller extracts `.java`.
      const argv = [...jvm, '-cp', info.path, info.mainClass]
      argv.push('-dgs=1', '-hdc=0', '-asc=1', '-rsy=1', '-lit=1', '-nls=1', '-ind=   ')
      for (const library of libraries) argv.push(`-e=${library}`)
      argv.push(source, destination)
      notes.push('Fernflower writes an archive into the output directory; the plugin extracts its sources.')
      return { argv, outputMode: 'jar', notes }
    }
    case 'cfr': {
      const argv = [...jvm, '-cp', info.path, info.mainClass, source, '--outputdir', destination, '--silent', 'true']
      if (libraries.length > 0) argv.push('--extraclasspath', libraries.join(path.delimiter))
      if (options.includeResources === true) notes.push('CFR never copies resources; use mode="resources" for assets.')
      return { argv, outputMode: 'directory', notes }
    }
    case 'procyon': {
      const argv = [...jvm, '-cp', info.path, info.mainClass, '-o', destination, source]
      if (libraries.length > 0) notes.push('Procyon ignores extraLibs: it resolves types only from the input jar.')
      return { argv, outputMode: 'directory', notes }
    }
  }
}

/** The document URL for each backend, used in error hints. */
export const DECOMPILER_HOME: Record<DecompilerKind, string> = {
  vineflower: 'https://vineflower.org/',
  fernflower: 'https://github.com/JetBrains/fernflower',
  cfr: 'https://github.com/leibnitz27/cfr',
  procyon: 'https://github.com/mstrobel/procyon',
}
