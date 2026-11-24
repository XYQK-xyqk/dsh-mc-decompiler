/**
 * Small project-shape helpers shared by the forward modes.
 *
 * They only read what a mod project already has (metadata, gradle properties,
 * source layout) so a mode can act without asking the model to restate it.
 */

import { mkdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import type { ModuleFile } from '../common/module.js'
import { writeTextFile } from '../toolkit/javasource.js'

export async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

export async function readTextFileSafe(target: string): Promise<string | null> {
  try {
    return await readFile(target, 'utf8')
  } catch {
    return null
  }
}

export async function readJsonFile(target: string): Promise<Record<string, unknown> | null> {
  const text = await readTextFileSafe(target)
  if (text === null) return null
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

/** Write a generated file, honouring `dryRun` and `overwrite`. */
export async function writeGenerated(
  absolute: string,
  text: string,
  options: { dryRun?: boolean; overwrite?: boolean },
): Promise<ModuleFile> {
  await mkdir(path.dirname(absolute), { recursive: true })
  if (options.dryRun === true) {
    return { path: absolute, bytes: Buffer.byteLength(text, 'utf8'), action: 'skipped' }
  }
  const outcome = await writeTextFile(absolute, text, { overwrite: options.overwrite === true })
  return { path: absolute, bytes: outcome.bytes, action: outcome.action as ModuleFile['action'] }
}

export function normalizeSlashes(value: string): string {
  return value.split(path.sep).join('/')
}

/** `com.example.mod` → `com/example/mod`. */
export function packageToPath(pkg: string): string {
  return pkg.split('.').filter(Boolean).join('/')
}

/** Read `modId` / `mod_id` from the usual metadata files. */
export async function detectModId(root: string): Promise<string | undefined> {
  const gradle = await readTextFileSafe(path.join(root, 'gradle.properties'))
  if (gradle !== null) {
    const match = /^\s*(?:mod_id|modId|modid)\s*=\s*([A-Za-z0-9_]+)\s*$/m.exec(gradle)
    if (match?.[1] !== undefined) return match[1]
  }
  for (const relative of ['src/main/resources/META-INF/neoforge.mods.toml', 'src/main/resources/META-INF/mods.toml', 'META-INF/mods.toml']) {
    const text = await readTextFileSafe(path.join(root, relative))
    if (text === null) continue
    const match = /^\s*modId\s*=\s*"([A-Za-z0-9_]+)"/m.exec(text)
    if (match?.[1] !== undefined) return match[1]
  }
  return undefined
}

export interface ProjectFlavor {
  loader?: 'forge' | 'neoforge' | 'fabric' | 'quilt'
  mcVersion?: string
  mainPackage?: string
}

/** Work out loader + Minecraft version from metadata first, gradle second. */
export async function detectFlavor(root: string): Promise<ProjectFlavor> {
  const flavor: ProjectFlavor = {}
  if (await pathExists(path.join(root, 'src/main/resources/META-INF/neoforge.mods.toml'))) flavor.loader = 'neoforge'
  else if (await pathExists(path.join(root, 'src/main/resources/META-INF/mods.toml'))) flavor.loader = 'forge'
  else if (await pathExists(path.join(root, 'src/main/resources/fabric.mod.json'))) flavor.loader = 'fabric'
  else if (await pathExists(path.join(root, 'src/main/resources/quilt.mod.json'))) flavor.loader = 'quilt'

  const gradle = await readTextFileSafe(path.join(root, 'gradle.properties'))
  if (gradle !== null) {
    const mc = /^\s*(?:minecraft_version|mc_version|minecraftVersion)\s*=\s*([0-9][\w.-]*)\s*$/m.exec(gradle)
    if (mc?.[1] !== undefined) flavor.mcVersion = mc[1]
    const pkg = /^\s*(?:mod_group_id|group|package)\s*=\s*([A-Za-z_][\w.]*)\s*$/m.exec(gradle)
    if (pkg?.[1] !== undefined) flavor.mainPackage = pkg[1]
  }
  if (flavor.loader === undefined) {
    // No mod metadata yet (a scaffold mid-setup, or a project that generated it late):
    // the build script still names the loader plugin, and that is enough to guess.
    const build = await readTextFileSafe(path.join(root, 'build.gradle'))
    const buildKts = build ?? (await readTextFileSafe(path.join(root, 'build.gradle.kts')))
    if (buildKts !== null) {
      if (/net\.neoforged|neoForge/.test(buildKts)) flavor.loader = 'neoforge'
      else if (/net\.minecraftforge/.test(buildKts)) flavor.loader = 'forge'
      else if (/fabric-loom|fabric-loader/.test(buildKts)) flavor.loader = 'fabric'
      else if (/quilt-loom|quilt-loader/.test(buildKts)) flavor.loader = 'quilt'
    }
  }
  if (flavor.mainPackage === undefined) {
    const main = await readTextFileSafe(path.join(root, 'src/main/java'))
    void main
    flavor.mainPackage = await detectPackageFromTree(root)
  }
  return flavor
}

/** First `package` declaration under `src/main/java`, used when metadata is silent. */
export async function detectPackageFromTree(root: string): Promise<string | undefined> {
  const { readdir } = await import('node:fs/promises')
  const queue = [path.join(root, 'src', 'main', 'java')]
  while (queue.length > 0) {
    const current = queue.shift() as string
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const next = path.join(current, entry.name)
      if (entry.isDirectory()) {
        queue.push(next)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.java')) continue
      const text = await readTextFileSafe(next)
      const match = text === null ? null : /^\s*package\s+([\w.]+)\s*;/m.exec(text)
      if (match?.[1] !== undefined) return match[1]
    }
  }
  return undefined
}

/** `assets/<modId>/lang/<locale>.json` under the project resources root. */
export function langPath(root: string, modId: string, locale: string): string {
  return path.join(root, 'src', 'main', 'resources', 'assets', modId, 'lang', `${locale}.json`)
}

/** `src/main/resources/data/<modId>/...` */
export function dataPath(root: string, modId: string, ...segments: string[]): string {
  return path.join(root, 'src', 'main', 'resources', 'data', modId, ...segments)
}

/** Resolve the Java source file for a class in the main source set. */
export function javaSourcePath(root: string, pkg: string, className: string): string {
  return path.join(root, 'src', 'main', 'java', packageToPath(pkg), `${className}.java`)
}

/**
 * `ResourceLocation` construction for a Minecraft version.
 *
 * 1.20.5 deprecated the public `(namespace, path)` constructor in favour of
 * `fromNamespaceAndPath`, and 1.21 removed it outright. Emitting one form for
 * every target therefore produces code that will not compile on at least one of
 * them, so generated templates must ask this helper instead of hard-coding it.
 */
export function resourceLocationExpr(mcVersion: string, namespace: string, pathValue: string): string {
  return mcVersionAtLeast(mcVersion, '1.20.5')
    ? `ResourceLocation.fromNamespaceAndPath("${namespace}", "${pathValue}")`
    : `new ResourceLocation("${namespace}", "${pathValue}")`
}

/** Numeric comparison of two `major.minor[.patch]` version strings. */
export function mcVersionAtLeast(mcVersion: string, floor: string): boolean {
  const parse = (value: string): number[] =>
    value.split(/[.-]/).map((part) => Number.parseInt(part, 10)).filter((part) => Number.isFinite(part))
  const left = parse(mcVersion)
  const right = parse(floor)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    if (a !== b) return a > b
  }
  return true
}

/** Class name → upper camel case (`example_mod` → `ExampleMod`). */
export function toPascalCase(value: string): string {
  return value
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
}
