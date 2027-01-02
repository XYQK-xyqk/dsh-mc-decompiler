/**
 * `semver` — recommend the next version from the change footprint, and make sure
 * the project does not declare three different versions in three files.
 *
 * The recommendation is mechanical rather than aspirational: a removed or
 * reshaped public member is a major bump, a purely additive one is minor, and
 * anything else is patch. Without an older tree to compare against there is no
 * evidence for major/minor, so the mode says so instead of guessing.
 */

import path from 'node:path'

import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { makeReport, type ModuleReport } from '../../common/module.js'
import { DecompileError } from '../../core/errors.js'
import type { ForwardToolArgs } from '../schema.js'
import { pathExists, readJsonFile, readTextFileSafe } from '../util.js'
import {
  ambiguousFallbacks,
  extractApi,
  extractJarSurface,
  isExported,
  matchMember,
  memberKey,
  typesDiffer,
  valueClassUnderlyings,
  type ApiType,
} from './apisurface.js'
import { engineeringContext, finding, finishEngineering, projectSources } from './shared.js'

interface Declaration {
  file: string
  key: string
  version: string
}

interface ChangeFootprint {
  removed: number
  reshaped: number
  added: number
  typesBefore: number
  typesAfter: number
  filesCompared: number
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export async function runSemver(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const context = await engineeringContext(args)
  const report = makeReport('semver', context.root, '', COPYRIGHT_NOTICE)

  const declarations = await readDeclarations(context.root)
  for (const declaration of declarations) {
    if (!SEMVER.test(declaration.version)) {
      report.findings.push(
        finding('error', 'SEMVER_INVALID_VERSION', `${declaration.file} declares "${declaration.version}", which is not SemVer`, {
          file: declaration.file,
          suggestion: 'Use MAJOR.MINOR.PATCH, optionally with -prerelease and +build metadata.',
        }),
      )
    }
  }

  const distinct = [...new Set(declarations.map((declaration) => declaration.version))]
  if (distinct.length > 1) {
    report.findings.push(
      finding(
        'warning',
        'SEMVER_VERSION_CONFLICT',
        `${distinct.length} different versions are declared: ${declarations.map((declaration) => `${declaration.file}=${declaration.version}`).join(', ')}`,
        {
          suggestion: 'Keep one source of truth (usually `mod_version` in gradle.properties) and reference it everywhere else.',
        },
      ),
    )
  }

  const declared = args.version ?? pickVersion(declarations) ?? undefined
  const base = args.baseVersion ?? declared
  if (declared !== undefined && base !== undefined && compareVersions(base, declared) > 0) {
    report.findings.push(
      finding('warning', 'SEMVER_BASE_AHEAD', `baseVersion ${base} is newer than the declared ${declared}`, {
        suggestion: 'Base the recommendation on the last released version, not on an unpublished one.',
      }),
    )
  }

  let footprint: ChangeFootprint | undefined
  if (args.compareWith !== undefined) {
    const compareRoot = path.resolve(args.cwd, args.compareWith)
    if (!(await pathExists(compareRoot))) {
      throw new DecompileError('E_BAD_ARGUMENT', `compareTarget does not exist: ${compareRoot}`, {
        hint: 'Pass a checkout of the previous release; its `src/main/java` is compared with the current tree.',
      })
    }
    const currentSources = await projectSources(context.root, args.maxFiles, signal)
    const currentRead = extractApi(currentSources)
    const oldTypes = /\.jar$/i.test(compareRoot)
      ? await extractJarSurface(compareRoot)
      : extractApi(await projectSources(compareRoot, args.maxFiles, signal))
    footprint = compareSurfaces(oldTypes, currentRead, currentSources.length)
  }

  const recommendation = recommend(footprint, declared ?? base ?? null)
  if (footprint === undefined) {
    report.findings.push(
      finding('info', 'SEMVER_NO_COMPARE', 'no `compareTarget` tree, so only a patch bump is evidenced', {
        suggestion: 'Pass `compareTarget` with a checkout of the previous release to detect major/minor changes.',
      }),
    )
  }

  if (footprint !== undefined && footprint.removed + footprint.reshaped > 0) {
    report.findings.push(
      finding('warning', 'SEMVER_MAJOR_EVIDENCE', `${footprint.removed} removed and ${footprint.reshaped} reshaped public member(s)`, {
        suggestion: `The next release is ${recommendation.next} (major). Announce the break in the changelog.`,
      }),
    )
  } else if (footprint !== undefined && footprint.added > 0) {
    report.findings.push(
      finding('info', 'SEMVER_MINOR_EVIDENCE', `${footprint.added} additive public member(s), nothing removed`, {
        suggestion: `The next release is ${recommendation.next} (minor).`,
      }),
    )
  }

  if (declared === undefined) {
    report.findings.push(
      finding('warning', 'SEMVER_NO_VERSION', 'no version declaration found in gradle.properties, package.json or CHANGELOG.md', {
        suggestion: 'Add `mod_version=0.1.0` to gradle.properties so every tool agrees on one number.',
      }),
    )
  }

  report.summary = declared === undefined
    ? `recommend ${recommendation.next} (${recommendation.bump}) — no current version found`
    : `${declared} → ${recommendation.next} (${recommendation.bump})`
  report.notes.push(
    'Major means a public or protected type or member was removed or reshaped; minor means purely additive; patch means neither.',
    'The comparison reads declarations only, so a behaviour change with an identical signature still reads as patch — bump by hand when that matters.',
    ...(distinct.length > 1 ? [`Versions currently declared: ${declarations.map((declaration) => `${declaration.file} (${declaration.key}) = ${declaration.version}`).join('; ')}.`] : []),
  )
  report.notes.push(`Suggested changelog heading: \`## [${recommendation.next}] — ${new Date().toISOString().slice(0, 10)}\`.`)
  if (args.compareWith !== undefined) report.nextSteps.push('Run `api-compat` with the same `compareTarget` for the itemised break list.')
  report.nextSteps.push('Run `release-check` before tagging the release.')

  report.data = {
    tables: [
      {
        title: 'Version declarations',
        headers: ['file', 'key', 'version'],
        rows: declarations.map((declaration) => [declaration.file, declaration.key, declaration.version]),
      },
      ...(footprint === undefined
        ? []
        : [
            {
              title: 'Change footprint',
              headers: ['metric', 'value'],
              rows: [
                ['types (before → after)', `${footprint.typesBefore} → ${footprint.typesAfter}`],
                ['removed members', String(footprint.removed)],
                ['reshaped members', String(footprint.reshaped)],
                ['added members', String(footprint.added)],
                ['files compared', String(footprint.filesCompared)],
              ],
            },
          ]),
    ],
    declared: declared ?? null,
    base: base ?? null,
    next: recommendation.next,
    bump: recommendation.bump,
    reason: recommendation.reason,
    footprint: footprint ?? null,
    conflicted: distinct.length > 1,
  }
  return finishEngineering(report, args)
}

async function readDeclarations(root: string): Promise<Declaration[]> {
  const out: Declaration[] = []
  const gradle = await readTextFileSafe(path.join(root, 'gradle.properties'))
  if (gradle !== null) {
    const modVersion = /^\s*mod_version\s*=\s*([^\s#]+)/m.exec(gradle)
    if (modVersion?.[1] !== undefined) out.push({ file: 'gradle.properties', key: 'mod_version', version: modVersion[1] })
    const plain = /^\s*version\s*=\s*([^\s#]+)/m.exec(gradle)
    if (plain?.[1] !== undefined && plain[1] !== modVersion?.[1]) out.push({ file: 'gradle.properties', key: 'version', version: plain[1] })
  }
  const pkg = await readJsonFile(path.join(root, 'package.json'))
  if (pkg !== null && typeof pkg.version === 'string') out.push({ file: 'package.json', key: 'version', version: pkg.version })
  const changelog = (await readTextFileSafe(path.join(root, 'CHANGELOG.md'))) ?? (await readTextFileSafe(path.join(root, 'CHANGELOG')))
  if (changelog !== null) {
    const heading = /^##\s*\[?([0-9]+\.[0-9]+\.[0-9]+[^\]\s]*)\]?/m.exec(changelog)
    if (heading?.[1] !== undefined) out.push({ file: 'CHANGELOG.md', key: 'latest heading', version: heading[1] })
  }
  return out
}

function pickVersion(declarations: readonly Declaration[]): string | null {
  const preferred = declarations.find((declaration) => declaration.key === 'mod_version')
  if (preferred !== undefined) return preferred.version
  const pkg = declarations.find((declaration) => declaration.file === 'package.json')
  if (pkg !== undefined) return pkg.version
  return declarations[0]?.version ?? null
}

/** -1 / 0 / 1, comparing SemVer precedence (build metadata ignored). */
export function compareVersions(left: string, right: string): number {
  const a = SEMVER.exec(left)
  const b = SEMVER.exec(right)
  if (a === null || b === null) return left.localeCompare(right)
  for (const index of [1, 2, 3]) {
    const diff = Number(a[index] ?? 0) - Number(b[index] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  const preA = a[4]
  const preB = b[4]
  if (preA === undefined && preB === undefined) return 0
  if (preA === undefined) return 1
  if (preB === undefined) return -1
  const partsA = preA.split('.')
  const partsB = preB.split('.')
  for (let index = 0; index < Math.max(partsA.length, partsB.length); index += 1) {
    const x = partsA[index]
    const y = partsB[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny && Number(x) !== Number(y)) return Number(x) > Number(y) ? 1 : -1
    if (nx !== ny) return nx ? -1 : 1
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

export function bumpVersion(version: string | null, bump: 'major' | 'minor' | 'patch'): string {
  const parsed = version === null ? null : SEMVER.exec(version)
  if (parsed === null) return bump === 'major' ? '1.0.0' : bump === 'minor' ? '0.1.0' : '0.0.1'
  const major = Number(parsed[1] ?? 0)
  const minor = Number(parsed[2] ?? 0)
  const patch = Number(parsed[3] ?? 0)
  if (bump === 'major') return `${major + 1}.0.0`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

function recommend(footprint: ChangeFootprint | undefined, version: string | null): { bump: 'major' | 'minor' | 'patch'; next: string; reason: string } {
  if (footprint === undefined) {
    return { bump: 'patch', next: bumpVersion(version, 'patch'), reason: 'no comparison tree: nothing proves a break or a new feature' }
  }
  if (footprint.removed + footprint.reshaped > 0) {
    return {
      bump: 'major',
      next: bumpVersion(version, 'major'),
      reason: `${footprint.removed} removed and ${footprint.reshaped} reshaped public member(s)`,
    }
  }
  if (footprint.added > 0) {
    return { bump: 'minor', next: bumpVersion(version, 'minor'), reason: `${footprint.added} additive public member(s)` }
  }
  return { bump: 'patch', next: bumpVersion(version, 'patch'), reason: 'public surface unchanged' }
}

function compareSurfaces(
  oldRead: readonly ApiType[],
  currentRead: readonly ApiType[],
  currentFiles: number,
): ChangeFootprint {
  const oldTypes = oldRead.filter(isExported)
  const currentTypes = new Map(currentRead.filter(isExported).map((type) => [type.fqn, type]))
  const currentValueClasses = valueClassUnderlyings(currentRead)
  const oldValueClasses = valueClassUnderlyings(oldTypes)
  let removed = 0
  let reshaped = 0
  let added = 0
  for (const oldType of oldTypes) {
    const currentType = currentTypes.get(oldType.fqn)
    if (currentType === undefined) {
      removed += 1 + oldType.members.length
      continue
    }
    const currentMembers = new Map(currentType.members.map((member) => [memberKey(member), member]))
    const oldMembers = new Map(oldType.members.map((member) => [memberKey(member), member]))
    const matched = new Set<string>()
    const blocked = ambiguousFallbacks(oldMembers, currentMembers, oldValueClasses, currentValueClasses)
    for (const [key, oldMember] of oldMembers) {
      const currentMember = blocked.has(key) ? undefined : matchMember(currentMembers, oldMember, oldValueClasses, currentValueClasses)
      if (currentMember === undefined) {
        removed += 1
        continue
      }
      matched.add(memberKey(currentMember))
      if (typesDiffer(oldMember.type, currentMember.type, oldValueClasses, currentValueClasses)) reshaped += 1
    }
    for (const key of currentMembers.keys()) {
      if (!oldMembers.has(key) && !matched.has(key)) added += 1
    }
  }
  return {
    removed,
    reshaped,
    added,
    typesBefore: oldTypes.length,
    typesAfter: currentTypes.size,
    filesCompared: currentFiles,
  }
}
