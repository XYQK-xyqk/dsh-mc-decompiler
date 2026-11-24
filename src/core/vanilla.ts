/**
 * Vanilla Minecraft jar discovery.
 *
 * Decompiling a mod without the game on the classpath produces a wall of
 * "cannot find class net/minecraft/..." errors. If the user has a normal
 * launcher install, the matching `versions/<ver>/<ver>.jar` is already on disk;
 * this module finds it and hands it to the decompiler as `-e=`.
 *
 * Pure read-only discovery: nothing is downloaded unless `download` is true and
 * the caller explicitly asked for it, and nothing outside the known launcher
 * locations is scanned.
 */

import { homedir } from 'node:os'
import path from 'node:path'
import { readdir, stat } from 'node:fs/promises'

export interface VanillaJarHit {
  path: string
  version?: string
  source: 'config' | 'env' | 'minecraft' | 'download'
}

export interface VanillaLookup {
  jars: VanillaJarHit[]
  searched: string[]
  warnings: string[]
}

export interface FindVanillaOptions {
  /** Extra game directory to scan first (config `minecraftJarsDir`). */
  configDir?: string
  /** Allow a Mojang download when nothing local matches. Off by default. */
  download?: boolean
  cacheDir?: string
  signal?: AbortSignal
}

function platformRoots(): string[] {
  const roots = [path.join(homedir(), '.minecraft'), path.join(process.cwd(), '.minecraft')]
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA
    if (appData !== undefined && appData.trim() !== '') roots.unshift(path.join(appData, '.minecraft'))
  } else if (process.platform === 'darwin') {
    roots.unshift(path.join(homedir(), 'Library', 'Application Support', 'minecraft'))
  }
  return roots
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

async function isDir(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory()
  } catch {
    return false
  }
}

/** `<root>/versions/<id>/<id>.jar` for every version folder. */
async function scanVersionsRoot(root: string, searched: string[]): Promise<VanillaJarHit[]> {
  const versionsDir = path.join(root, 'versions')
  searched.push(versionsDir)
  if (!(await isDir(versionsDir))) return []
  let entries
  try {
    entries = await readdir(versionsDir, { withFileTypes: true })
  } catch {
    return []
  }
  const hits: VanillaJarHit[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const jar = path.join(versionsDir, entry.name, `${entry.name}.jar`)
    if (await isFile(jar)) hits.push({ path: jar, version: entry.name, source: 'minecraft' })
  }
  return hits
}

function versionMatches(candidate: string | undefined, wanted: string | undefined): boolean {
  if (wanted === undefined || wanted.trim() === '') return true
  if (candidate === undefined) return false
  if (candidate === wanted) return true
  // A jar built for 1.20.4 runs on 1.20.1 with warnings; accept the series.
  const series = (value: string): string => value.split('.').slice(0, 2).join('.')
  return series(candidate) === series(wanted)
}

/**
 * Find vanilla jars. When `mcVersion` is given, exact/sub-series matches come
 * first; when nothing matches, the lookup reports that instead of silently
 * attaching an unrelated version.
 */
export async function findVanillaJars(mcVersion: string | undefined, options: FindVanillaOptions = {}): Promise<VanillaLookup> {
  const searched: string[] = []
  const warnings: string[] = []
  const hits: VanillaJarHit[] = []

  const envJar = process.env.MC_JAR ?? process.env.MINECRAFT_JAR
  if (envJar !== undefined && envJar.trim() !== '') {
    if (await isFile(envJar)) hits.push({ path: envJar, source: 'env' })
    else warnings.push(`MC_JAR/MINECRAFT_JAR points at a missing file: ${envJar}`)
  }

  if (options.configDir !== undefined && options.configDir.trim() !== '') {
    const configured = path.resolve(options.configDir.replace(/^~(?=$|[\\/])/, homedir()))
    const info = await stat(configured).catch(() => undefined)
    if (info === undefined) {
      warnings.push(`minecraftJarsDir does not exist: ${configured}`)
    } else if (info.isFile()) {
      hits.push({ path: configured, source: 'config' })
    } else {
      // A directory may be a game dir (with versions/) or hold jars directly.
      hits.push(...(await scanVersionsRoot(configured, searched)))
      const direct = path.join(configured, 'client.jar')
      if (await isFile(direct)) hits.push({ path: direct, source: 'config' })
    }
  }

  for (const root of platformRoots()) {
    if (!(await isDir(root))) continue
    searched.push(root)
    hits.push(...(await scanVersionsRoot(root, searched)))
  }

  const unique = new Map<string, VanillaJarHit>()
  for (const hit of hits) unique.set(path.resolve(hit.path), hit)
  const all = [...unique.values()]

  const matching = all.filter((hit) => versionMatches(hit.version, mcVersion))
  if (matching.length === 0 && mcVersion !== undefined) {
    warnings.push(
      all.length === 0
        ? 'No vanilla Minecraft jar was found; decompiled sources will miss net.minecraft.* classes.'
        : `No local vanilla jar matches Minecraft ${mcVersion} (found: ${all.map((hit) => hit.version ?? '?').slice(0, 8).join(', ')}).`,
    )
  }

  if (matching.length === 0 && options.download === true && mcVersion !== undefined) {
    warnings.push('Vanilla download is enabled but not implemented in this build; install the game or set minecraftJarsDir.')
  }

  // Prefer the jar whose folder name equals the requested version.
  const sorted = [...matching].sort((a, b) => {
    const exact = (hit: VanillaJarHit): number => (hit.version === mcVersion ? 0 : 1)
    return exact(a) - exact(b)
  })
  return { jars: sorted.slice(0, 4), searched, warnings }
}

/** Compact description for the report. */
export function describeVanilla(lookup: VanillaLookup): string {
  if (lookup.jars.length === 0) return 'no vanilla jar mounted'
  return lookup.jars.map((hit) => `${hit.version ?? 'unknown'}`).join(', ')
}
