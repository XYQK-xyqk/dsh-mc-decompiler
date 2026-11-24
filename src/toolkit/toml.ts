/**
 * `mods.toml` / `neoforge.mods.toml` validation and autocompletion.
 *
 * The file is parsed with the same tolerant TOML subset reader the inspector
 * uses, so validation never fails on a file the game would accept. Every check
 * names the exact key and the line it came from.
 */

import path from 'node:path'

import type { ModTarget } from '../author/targets.js'
import { readTextFile } from './javasource.js'
import type { Finding } from './types.js'

export interface TomlCheckOptions {
  /** When known, the loader is used to flag e.g. mods.toml on a NeoForge project. */
  target?: ModTarget
  /** File name, used for the mods.toml vs neoforge.mods.toml check. */
  fileName?: string
  /** Produce a completed document with the missing keys appended as comments. */
  autocomplete?: boolean
}

export interface TomlCheckResult {
  valid: boolean
  findings: Finding[]
  summary: {
    modLoader?: string
    loaderVersion?: string
    modIds: string[]
    dependencies: Array<{ modId: string; versionRange?: string; mandatory?: boolean; side?: string }>
    hasLicense: boolean
    hasDisplayName: boolean
    hasDescription: boolean
  }
  completed?: string
}

const RANGE = /^\[?\s*([0-9][^,\s)]*)?\s*,?\s*([0-9][^)\s]*)?\s*\)?$/

/** Very small TOML subset parser: enough for the loader metadata file. */
export function parseLoaderToml(text: string): {
  values: Record<string, string>
  mods: Array<Record<string, string>>
  dependencies: Array<Record<string, string>>
  tables: string[]
  lines: Map<string, number>
} {
  const values: Record<string, string> = {}
  const mods: Array<Record<string, string>> = []
  const dependencies: Array<Record<string, string>> = []
  const tables: string[] = []
  const lines = new Map<string, number>()
  let current: Record<string, string> | undefined
  let mode: 'root' | 'mods' | 'dependencies' = 'root'

  const rawLines = text.split(/\r?\n/)
  for (let index = 0; index < rawLines.length; index += 1) {
    const line = rawLines[index] as string
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue

    const arrayTable = /^\[\[([^\]]+)\]\]$/.exec(trimmed)
    if (arrayTable?.[1] !== undefined) {
      const name = arrayTable[1].trim()
      tables.push(name)
      if (name === 'mods') {
        current = {}
        mods.push(current)
        mode = 'mods'
      } else if (name.startsWith('dependencies.')) {
        current = {}
        dependencies.push(current)
        mode = 'dependencies'
      } else {
        current = undefined
        mode = 'root'
      }
      continue
    }
    const table = /^\[([^\]]+)\]$/.exec(trimmed)
    if (table?.[1] !== undefined) {
      tables.push(table[1].trim())
      current = undefined
      mode = 'root'
      continue
    }

    const assignment = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(trimmed)
    if (assignment === null) continue
    const key = assignment[1] ?? ''
    let value = (assignment[2] ?? '').trim()
    const multiline = /^'''/.test(value) || /^"""/.test(value)
    if (multiline) {
      const quote = value.slice(0, 3)
      let body = value.slice(3)
      while (!body.includes(quote) && index + 1 < rawLines.length) {
        index += 1
        body += `\n${rawLines[index] as string}`
      }
      const end = body.indexOf(quote)
      value = end >= 0 ? body.slice(0, end) : body
    } else if (!/^[[{]/.test(value)) {
      value = value.replace(/^["']|["']$/g, '')
    }
    if (mode === 'root') {
      values[key] = value
      lines.set(key, index + 1)
    } else if (current !== undefined) {
      current[key] = value
      lines.set(`${mode}.${key}`, index + 1)
    }
  }

  return { values, mods, dependencies, tables, lines }
}

/** Validate a loader metadata document. */
export function checkLoaderToml(text: string, options: TomlCheckOptions = {}): TomlCheckResult {
  const parsed = parseLoaderToml(text)
  const findings: Finding[] = []
  const fileName = options.fileName ?? 'mods.toml'

  const modLoader = parsed.values.modLoader
  const loaderVersion = parsed.values.loaderVersion
  const modIds = parsed.mods.map((mod) => mod.modId ?? '').filter((id) => id !== '')

  if (modLoader === undefined) {
    findings.push({
      file: fileName,
      severity: 'error',
      code: 'TOML_NO_MODLOADER',
      message: 'modLoader is missing; the loader cannot select a language provider',
      suggestion: 'Add modLoader="javafml" (Forge/NeoForge).',
    })
  } else if (!/^javafml$|^lowcodefml$|^minecraft$/.test(modLoader)) {
    findings.push({
      file: fileName,
      line: parsed.lines.get('modLoader'),
      severity: 'error',
      code: 'TOML_MODLOADER_VALUE',
      message: `modLoader="${modLoader}" is not a known language provider`,
      suggestion: 'Use "javafml" for a Java mod.',
    })
  }

  if (loaderVersion === undefined) {
    findings.push({
      file: fileName,
      severity: 'error',
      code: 'TOML_NO_LOADER_VERSION',
      message: 'loaderVersion is missing',
      suggestion: 'Add e.g. loaderVersion="[47,)" (Forge) or "[21.1,)" (NeoForge).',
    })
  } else if (!/^\[|^\(/.test(loaderVersion) && !/^\d+/.test(loaderVersion)) {
    findings.push({
      file: fileName,
      line: parsed.lines.get('loaderVersion'),
      severity: 'error',
      code: 'TOML_LOADER_VERSION_FORMAT',
      message: `loaderVersion="${loaderVersion}" is not a Maven version range`,
      suggestion: 'A range looks like "[47,)" or "[21.1,22)".',
    })
  }

  if (parsed.mods.length === 0) {
    findings.push({
      file: fileName,
      severity: 'error',
      code: 'TOML_NO_MODS',
      message: 'No [[mods]] block was found',
      suggestion: 'Add a [[mods]] block with modId, version and displayName.',
    })
  }

  for (const [index, mod] of parsed.mods.entries()) {
    const prefix = `mods[${index}]`
    if (mod.modId === undefined || mod.modId === '') {
      findings.push({
        file: fileName,
        severity: 'error',
        code: 'TOML_MOD_NO_ID',
        message: `${prefix}.modId is missing`,
        suggestion: 'Use a lowercase id: modId="examplemod".',
      })
    } else if (!/^[a-z][a-z0-9_]{1,63}$/.test(mod.modId)) {
      findings.push({
        file: fileName,
        line: parsed.lines.get('mods.modId'),
        severity: 'error',
        code: 'TOML_MOD_ID_FORMAT',
        message: `modId "${mod.modId}" must be lowercase letters, digits and underscores (2-64 chars)`,
        suggestion: 'Rename the mod id; it is also the resource namespace.',
      })
    }
    if (mod.version === undefined || mod.version === '') {
      findings.push({
        file: fileName,
        severity: 'warning',
        code: 'TOML_MOD_NO_VERSION',
        message: `${prefix}.version is missing`,
        suggestion: 'Use version="${file.jarVersion}" so Gradle supplies it.',
      })
    }
    if (mod.displayName === undefined || mod.displayName === '') {
      findings.push({
        file: fileName,
        severity: 'warning',
        code: 'TOML_MOD_NO_NAME',
        message: `${prefix}.displayName is missing`,
        suggestion: 'Add a human-readable displayName.',
      })
    }
  }

  for (const [index, dependency] of parsed.dependencies.entries()) {
    const prefix = `dependencies[${index}]`
    if (dependency.modId === undefined || dependency.modId === '') {
      findings.push({
        file: fileName,
        severity: 'error',
        code: 'TOML_DEP_NO_ID',
        message: `${prefix}.modId is missing`,
        suggestion: 'Every [[dependencies.<yourmod>]] entry needs a modId.',
      })
      continue
    }
    const versionRange = dependency.versionRange ?? dependency.version
    if (versionRange === undefined || versionRange === '') {
      findings.push({
        file: fileName,
        severity: 'error',
        code: 'TOML_DEP_NO_RANGE',
        message: `${prefix} (${dependency.modId}) has no versionRange`,
        suggestion: 'Ranges look like "[1.20,1.21)" or "[47,)".',
      })
    } else if (!RANGE.test(versionRange)) {
      findings.push({
        file: fileName,
        severity: 'error',
        code: 'TOML_DEP_RANGE_FORMAT',
        message: `${prefix} (${dependency.modId}) has an unparsable versionRange "${versionRange}"`,
        suggestion: 'Use a Maven range: "[1.20,1.21)", "[1.20.1,)", or "*".',
      })
    }
    if (dependency.mandatory === undefined) {
      findings.push({
        file: fileName,
        severity: 'warning',
        code: 'TOML_DEP_NO_MANDATORY',
        message: `${prefix} (${dependency.modId}) does not set mandatory`,
        suggestion: 'Set mandatory=true (required) or false (optional).',
      })
    }
    if (dependency.side === undefined) {
      findings.push({
        file: fileName,
        severity: 'info',
        code: 'TOML_DEP_NO_SIDE',
        message: `${prefix} (${dependency.modId}) does not set side`,
        suggestion: 'side="BOTH" is the usual default; use CLIENT/SERVER to restrict.',
      })
    }
  }

  if (!parsed.dependencies.some((dependency) => dependency.modId === 'minecraft')) {
    findings.push({
      file: fileName,
      severity: 'warning',
      code: 'TOML_NO_MINECRAFT_DEP',
      message: 'No dependency on "minecraft" is declared',
      suggestion: 'Add [[dependencies.<yourmod>]] modId="minecraft" versionRange="[1.21,)" mandatory=true side="BOTH".',
    })
  }

  if (options.target !== undefined) {
    const expected = options.target.tomlFile.split('/').pop() ?? 'mods.toml'
    if (path.basename(fileName) !== expected) {
      findings.push({
        file: fileName,
        severity: 'error',
        code: 'TOML_WRONG_FILE',
        message: `${options.target.label} reads ${expected}, not ${path.basename(fileName)}`,
        suggestion: `Rename the file to ${expected}.`,
      })
    }
    const target = options.target
    if (target !== undefined && !parsed.dependencies.some((dependency) => dependency.modId === (target.loader === 'forge' ? 'forge' : 'neoforge'))) {
      findings.push({
        file: fileName,
        severity: 'warning',
        code: 'TOML_NO_LOADER_DEP',
        message: `No dependency on "${target.loader}" is declared`,
        suggestion: `Add a [[dependencies.<yourmod>]] block for ${target.loader} with the loader version range.`,
      })
    }
  }

  const hasLicense = parsed.values.license !== undefined
  const hasDisplayName = parsed.mods.some((mod) => (mod.displayName ?? '') !== '')
  const hasDescription = parsed.mods.some((mod) => (mod.description ?? '') !== '')
  if (!hasLicense) {
    findings.push({
      file: fileName,
      severity: 'info',
      code: 'TOML_NO_LICENSE',
      message: 'license is missing',
      suggestion: 'Add license="MIT" (or the SPDX id you actually use).',
    })
  }

  const completed = options.autocomplete === true ? autocompleteToml(text, findings) : undefined
  return {
    valid: !findings.some((finding) => finding.severity === 'error'),
    findings,
    summary: {
      modLoader,
      loaderVersion,
      modIds,
      dependencies: parsed.dependencies.map((dependency) => ({
        modId: dependency.modId ?? '',
        versionRange: dependency.versionRange ?? dependency.version,
        mandatory: dependency.mandatory === 'true',
        side: dependency.side,
      })),
      hasLicense,
      hasDisplayName,
      hasDescription,
    },
    completed,
  }
}

/** Append commented-out fixes for every missing key (never edits existing lines). */
function autocompleteToml(text: string, findings: Finding[]): string {
  const missing = findings.filter((finding) => finding.code === 'TOML_NO_MODLOADER' || finding.code === 'TOML_NO_LOADER_VERSION' || finding.code === 'TOML_NO_LICENSE')
  if (missing.length === 0) return text
  const lines = text.replace(/\s+$/, '').split(/\r?\n/)
  lines.push('', '# ---- dsh-mc-decompiler suggestions (uncomment what applies) ----')
  if (missing.some((finding) => finding.code === 'TOML_NO_MODLOADER')) lines.push('# modLoader="javafml"')
  if (missing.some((finding) => finding.code === 'TOML_NO_LOADER_VERSION')) lines.push('# loaderVersion="[21.1,)"')
  if (missing.some((finding) => finding.code === 'TOML_NO_LICENSE')) lines.push('# license="MIT"')
  return `${lines.join('\n')}\n`
}

/** Read and validate the metadata file of a project directory. */
export async function validateProjectToml(
  root: string,
  options: { target?: ModTarget; autocomplete?: boolean } = {},
): Promise<{ fileName: string; result: TomlCheckResult } | undefined> {
  const candidates = [
    'src/main/resources/META-INF/neoforge.mods.toml',
    'src/main/resources/META-INF/mods.toml',
  ]
  for (const relative of candidates) {
    const text = await readTextFile(path.join(root, relative))
    if (text === undefined) continue
    return { fileName: relative, result: checkLoaderToml(text, { ...options, fileName: relative }) }
  }
  return undefined
}
