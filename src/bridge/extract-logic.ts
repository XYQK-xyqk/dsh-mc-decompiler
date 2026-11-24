/**
 * `extract-logic` — lift the portable part out of a decompiled tree.
 *
 * A decompiled mod is mostly glue: mixin classes, loader entry points, registry
 * calls, `@SubscribeEvent` handlers that forward to something else. The valuable
 * part is the few classes that compute something without touching the platform —
 * a format parser, a pathfinder, a cost model. Those are the ones that port.
 *
 * This mode separates the two, copies only classes that have **no platform import
 * at all**, and reports the pure-looking methods hiding inside glue classes as
 * candidates for manual lifting. It never invents code and never rewrites a body.
 *
 * Copyright: this reads a decompiled tree, so it requires an explicit ownership
 * confirmation (`iOwnTheRights`). The output carries a banner saying the template
 * is derived from that tree, is not a re-licence of it, and must not be
 * redistributed against the original licence.
 */

import { join, resolve } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { normalizeSlashes, readTextFileSafe } from './../forward/util.js'
import { walkFiles } from '../toolkit/javasource.js'
import { stripResidue } from './cleanup.js'
import type { BridgeToolArgs } from './schema.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

/** Packages that mean "this file talks to the game, not to your problem". */
const PLATFORM_IMPORT = /^\s*import\s+(?:static\s+)?(?:net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|com\.mojang|org\.spongepowered|com\.google\.gson|io\.netty)\b/m
const GLUE_PATH = /(?:^|\/)(?:mixin|mixins|client|proxy|platform|compat|integration|datagen)(?:\/|$)/i

const BANNER = `/*
 * ============================================================================
 *  DERIVED TEMPLATE — READ THE LICENCE OF THE SOURCE BEFORE YOU SHIP THIS
 * ============================================================================
 *  Extracted from a decompiled mod tree by dsh-mc-decompiler "extract-logic".
 *  This file is a derived work of that mod. It is NOT relicensed by this tool:
 *  the original mod's licence (MIT / LGPL / All Rights Reserved / ...) still
 *  governs what you may do with it.
 *
 *  Safe: studying it, measuring it, writing your own version after understanding it.
 *  Not safe: publishing it as your own, or shipping it where the original licence
 *  does not allow redistribution.
 * ============================================================================
 */
`

export interface ExtractCandidate {
  file: string
  className: string
  packageName: string
  methods: number
  lines: number
}

export interface GlueFile {
  file: string
  reason: string
  pureMethods: string[]
}

const PACKAGE_DECL = /^\s*package\s+([\w.]+)\s*;/m
const METHOD_WITH_BODY = /^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|protected|private|static|final|synchronized|native|abstract|default)\s+)*(?:<[^>]+>\s+)?[\w$.<>\[\], ?]+\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*(?:throws [\w.,\s]+)?\{/gm
const PLATFORM_TYPE = /\b(?:net\.minecraft|ServerLevel|ClientLevel|Level|Player|ServerPlayer|ItemStack|MinecraftServer|BlockPos|Component|ResourceLocation|FriendlyByteBuf|CompoundTag|LevelChunk)\b/

function hasPlatformTypes(text: string): boolean {
  const { text: stripped } = stripResidue(text)
  // Comments and strings can name a platform class without using it.
  const code = stripped.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ').replace(/"(?:\\.|[^"\\])*"/g, '""')
  return PLATFORM_TYPE.test(code)
}

/** Pure methods inside a glue class: no platform type in the signature or body. */
export function pureMethods(text: string): string[] {
  const found: string[] = []
  for (const match of text.matchAll(METHOD_WITH_BODY)) {
    const name = match[1] ?? ''
    if (name === '' || name === 'if' || name === 'for' || name === 'while' || name === 'switch') continue
    const params = match[2] ?? ''
    const open = (match.index ?? 0) + match[0].length - 1
    const body = sliceBody(text, open)
    if (PLATFORM_TYPE.test(params) || PLATFORM_TYPE.test(body)) continue
    if (body.trim() === '') continue
    found.push(name)
  }
  return [...new Set(found)].slice(0, 8)
}

function sliceBody(text: string, openBrace: number): string {
  let depth = 0
  for (let index = openBrace; index < text.length; index += 1) {
    const character = text[index]
    if (character === '{') depth += 1
    else if (character === '}') {
      depth -= 1
      if (depth === 0) return text.slice(openBrace + 1, index)
    }
  }
  return text.slice(openBrace + 1)
}

function templateNotes(candidates: ExtractCandidate[], glue: GlueFile[], modName: string): string {
  const lines = [
    `# Extracted template — ${modName}`,
    '',
    '> **Copyright.** This template is derived from a decompiled mod tree. The original licence still applies to',
    '> everything here. Read it before you copy a line into a project you will publish. If that licence forbids',
    '> redistribution, treat these files as study notes, not source.',
    '',
    '## What was extracted',
    '',
    'Only classes with **no platform import at all** are copied: they compile against the JDK alone, which is the',
    'one property that makes a class portable.',
    '',
    '| class | package it came from | methods | lines |',
    '| --- | --- | --- | --- |',
  ]
  for (const candidate of candidates) lines.push(`| \`${candidate.className}\` | \`${candidate.packageName}\` | ${candidate.methods} | ${candidate.lines} |`)
  if (candidates.length === 0) lines.push('| — | nothing was portable | 0 | 0 |')

  lines.push('', '## Worth lifting by hand', '')
  if (glue.length === 0) lines.push('Every glue file was glue all the way down: no method there computes anything without the platform.')
  else {
    lines.push('These files import the platform, so they were not copied — but they contain methods whose bodies do not touch it.', '')
    lines.push('| file | why it stayed | methods to read |', '| --- | --- | --- |')
    for (const entry of glue.slice(0, 12)) lines.push(`| \`${entry.file}\` | ${entry.reason} | ${entry.pureMethods.join(', ') || '—'} |`)
  }

  lines.push(
    '',
    '## Turning this into an abstraction',
    '',
    '1. Group the extracted classes by what they compute, not by where they lived in the mod.',
    '2. For each group, write the interface the platform could implement — the seam — and move every platform',
    '   touch behind it. A class that still needs `Level` is not portable yet.',
    '3. Keep the original file names: they make it obvious later which template came from where.',
    '',
    '## What this mode does not do',
    '',
    '- It does not deobfuscate: run `cleanup` with mappings first, or the class names here are meaningless.',
    '- It does not rewrite method bodies, so a copied class keeps its original dependencies on JDK types only.',
    '- It cannot tell you whether the logic is *correct*: it only tells you it is *self-contained*.',
  )
  return `${lines.join('\n')}\n`
}

export async function runExtractLogic(args: BridgeToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const report = makeReport('extract-logic', args.sourceDir ?? args.root, '', COPYRIGHT_NOTICE)
  const sourceDir = args.sourceDir === undefined ? undefined : resolve(args.cwd, args.sourceDir)
  if (sourceDir === undefined) {
    report.findings.push(finding('error', 'EXTRACT_NO_SOURCE', 'sourceDir is required: point it at the decompiled tree', {
      suggestion: 'Run `cleanup` first, then pass its outputDir here as sourceDir.',
    }))
    report.summary = 'no source tree'
    report.data = { candidates: [], glue: [], files: 0, tables: [] }
    return finishReport(report)
  }
  if (args.iOwnTheRights !== true) {
    report.findings.push(finding('error', 'EXTRACT_OWNERSHIP_REQUIRED', 'extract-logic reads a decompiled tree, so it needs an explicit ownership confirmation', {
      suggestion: 'Confirm you wrote the mod, or hold a licence that permits deriving from it, then pass iOwnTheRights: true.',
    }))
    report.summary = 'ownership not confirmed'
    report.data = { candidates: [], glue: [], files: 0, tables: [] }
    return finishReport(report)
  }

  const outputDir = resolve(args.cwd, args.outputDir ?? join(sourceDir, '..', `${sourceDir.split(/[\\/]/).pop() ?? 'mod'}-template`))
  const files = (await walkFiles(sourceDir, (relative) => relative.endsWith('.java'), { maxFiles: args.maxFiles, signal })).map(normalizeSlashes)
  if (files.length === 0) {
    report.findings.push(finding('error', 'EXTRACT_NO_SOURCES', 'no Java files under sourceDir', { suggestion: 'Point sourceDir at the directory a `cleanup` run wrote.' }))
    report.summary = 'no sources'
    report.data = { candidates: [], glue: [], files: 0, tables: [] }
    return finishReport(report)
  }

  const candidates: ExtractCandidate[] = []
  const glue: GlueFile[] = []
  const copied: Array<{ candidate: ExtractCandidate; text: string }> = []

  for (const relative of files) {
    if (signal?.aborted === true) break
    const text = await readTextFileSafe(join(sourceDir, relative))
    if (text === null) continue
    const packageName = PACKAGE_DECL.exec(text)?.[1] ?? ''
    const className = relative.split('/').pop()?.replace(/\.java$/, '') ?? ''
    if (className === '' || className === 'package-info' || className === 'module-info') continue
    const { text: clean } = stripResidue(text)
    const platformImport = PLATFORM_IMPORT.test(clean)
    const gluePath = GLUE_PATH.test(relative)

    if (!platformImport && !gluePath && !hasPlatformTypes(clean)) {
      const candidate: ExtractCandidate = {
        file: relative,
        className,
        packageName,
        methods: [...clean.matchAll(METHOD_WITH_BODY)].length,
        lines: clean.split('\n').length,
      }
      if (candidate.methods === 0) continue
      candidates.push(candidate)
      copied.push({ candidate, text: clean })
      continue
    }

    if (platformImport || gluePath) {
      const reason = gluePath ? 'path looks like glue (mixin/client/proxy/compat)' : 'imports a platform package'
      const lift = pureMethods(clean)
      glue.push({ file: relative, reason, pureMethods: lift })
    }
  }

  const written: string[] = []
  if (candidates.length > 0) {
    for (const entry of copied) {
      if (args.dryRun) continue
      const target = join(outputDir, 'logic', `${entry.candidate.className}.java`)
      const body = entry.text.replace(PACKAGE_DECL, 'package logic;')
      try {
        await mkdir(join(target, '..'), { recursive: true })
        await writeFile(target, `${BANNER}\n${body}`, 'utf8')
        written.push(target)
        report.files.push({ path: target, bytes: Buffer.byteLength(body), action: 'created' })
      } catch (error) {
        report.findings.push(finding('warning', 'EXTRACT_WRITE_FAILED', `could not write ${target}: ${(error as Error).message}`))
      }
    }
    if (!args.dryRun) {
      const notesPath = join(outputDir, 'TEMPLATE.md')
      try {
        await mkdir(outputDir, { recursive: true })
        await writeFile(notesPath, templateNotes(candidates, glue, sourceDir.split(/[\\/]/).filter((part) => part !== '').pop() ?? 'decompiled mod'), 'utf8')
        written.push(notesPath)
        report.files.push({ path: notesPath, bytes: 0, action: 'created' })
      } catch (error) {
        report.findings.push(finding('warning', 'EXTRACT_WRITE_FAILED', `could not write TEMPLATE.md: ${(error as Error).message}`))
      }
    }
  }

  for (const candidate of candidates.slice(0, 12)) {
    report.findings.push(finding('info', 'EXTRACT_CORE_CLASS', `portable: ${candidate.className} (${candidate.methods} method(s), ${candidate.lines} lines)`, {
      file: candidate.file,
      suggestion: 'Copy it, then write the seam it needs: a class that compiles with the JDK alone is one you can test without Minecraft.',
    }))
  }
  const liftable = glue.filter((entry) => entry.pureMethods.length > 0)
  if (liftable.length > 0) {
    report.findings.push(finding('info', 'EXTRACT_PURE_METHODS', `${liftable.length} glue file(s) contain methods with no platform types`, {
      suggestion: 'Read those methods by hand: the mode does not cut methods out of a class, because a half-copied class is worse than none.',
    }))
  }
  if (glue.length > 0) report.findings.push(finding('info', 'EXTRACT_GLUE_SKIPPED', `${glue.length} file(s) left behind as glue`))
  if (candidates.length === 0) {
    report.findings.push(finding('warning', 'EXTRACT_NO_CORE', 'no class compiles against the JDK alone', {
      suggestion: 'Run `cleanup` with mappings first: obfuscated names and decompiler residue are not the same as real platform coupling.',
    }))
  }
  if (args.dryRun) report.notes.push('dryRun is on: the classification is real, nothing was written')

  const percent = files.length === 0 ? 0 : Math.round((candidates.length / files.length) * 100)
  report.summary = `${candidates.length} portable class(es) of ${files.length} (${percent}%), ${liftable.length} file(s) with liftable methods`
  report.data = {
    sourceDir,
    outputDir,
    files: files.length,
    candidates: candidates.map((candidate) => ({ class: candidate.className, file: candidate.file, methods: candidate.methods, lines: candidate.lines })),
    glue: glue.slice(0, 24).map((entry) => ({ file: entry.file, reason: entry.reason, pureMethods: entry.pureMethods })),
    written: written.length,
    tables: [
      { title: 'Portable classes', headers: ['class', 'from', 'methods', 'lines'], rows: candidates.slice(0, 12).map((candidate) => [candidate.className, candidate.packageName || '(default)', String(candidate.methods), String(candidate.lines)]) },
      { title: 'Liftable methods in glue', headers: ['file', 'methods'], rows: liftable.slice(0, 10).map((entry) => [entry.file, entry.pureMethods.join(', ')]) },
    ],
  }
  report.nextSteps.push('Run `cleanup` with mappings before extracting: obfuscated class names make a template unreadable.')
  report.nextSteps.push('Only the copied classes are licence-safe to reuse as a starting point; the glue report is for reading, not for pasting.')
  report.nextSteps.push('Add the seam yourself: a portable class plus an interface the platform implements is what makes a mod port between loaders.')
  return finishReport(report)
}