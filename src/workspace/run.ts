/** Mode dispatch for `mc_mod_workspace` (seventh tool). */

import { join, dirname, basename } from 'node:path'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'

import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { toSarifLog, writeTierFiles } from '../common/tiers.js'
import { checkpointDir, clearCheckpoint, listCheckpoints, loadCheckpoint } from '../core/checkpoint.js'
import { detectFlavor, detectModId, normalizeSlashes, pathExists, readJsonFile } from '../forward/util.js'
import { walkFiles } from '../toolkit/javasource.js'
import { firstFrame, explainSample } from './explain.js'
import {
  findWorkspace,
  listStored,
  readIndex,
  removeWorkspace,
  slugify,
  storeFile,
  storeText,
  writeIndex,
  storeRoot,
  type WorkspaceIndex,
  type WorkspaceRecord,
} from './store.js'
import { runPipeline, type PipelineContext } from './pipeline.js'
import type { WorkspaceToolArgs } from './schema.js'
import { routeIntent } from '../registry/intent.js'
import { DecompileError } from '../core/errors.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

const NOTICE = 'Workspaces live under the DSH home directory and hold paths, names and notes only — no source code is copied in unless you attach it.'

function savedTable(index: WorkspaceIndex): Array<{ title: string; headers: string[]; rows: string[][] }> {
  return [
    {
      title: 'Workspaces',
      headers: ['name', 'kind', 'root', 'reports', 'drafts', 'updated'],
      rows: index.workspaces.slice(0, 12).map((entry) => [
        entry.slug === index.active ? `${entry.slug} *` : entry.slug,
        entry.kind,
        entry.root === '' ? '—' : entry.root,
        String(entry.reports.length),
        String(entry.drafts.length),
        entry.updatedAt.slice(0, 16).replace('T', ' '),
      ]),
    },
  ]
}

async function saveIndex(index: WorkspaceIndex, dryRun: boolean): Promise<void> {
  if (dryRun) return
  await writeIndex(index)
}

function touch(record: WorkspaceRecord): void {
  record.updatedAt = new Date().toISOString()
}

async function runWorkspaceMode(args: WorkspaceToolArgs): Promise<ModuleReport> {
  const report = makeReport('workspace', storeRoot(), '', NOTICE)
  const index = await readIndex()

  switch (args.action) {
    case 'list': {
      if (index.workspaces.length === 0) {
        report.findings.push(finding('info', 'WORKSPACE_EMPTY', 'no workspace yet', {
          suggestion: 'Create one with action="create", name="my-mod", root="D:/mods/my-mod" — then every later call can omit root.',
        }))
      } else {
        report.findings.push(finding('info', 'WORKSPACE_LISTED', `${index.workspaces.length} workspace(s), active: ${index.active ?? 'none'}`))
      }
      report.summary = `${index.workspaces.length} workspace(s), active ${index.active ?? 'none'}`
      report.data = { store: storeRoot(), active: index.active ?? null, workspaces: index.workspaces.map((entry) => ({ slug: entry.slug, root: entry.root, kind: entry.kind, reports: entry.reports.length, drafts: entry.drafts.length })), tables: savedTable(index) }
      report.nextSteps.push('Switch with action="switch" name="..." — the active workspace is what `context` reads when you omit a name.')
      return finishReport(report)
    }

    case 'create': {
      const name = (args.name ?? '').trim()
      const slug = slugify(name)
      const root = args.root === undefined ? '' : args.root
      const absoluteRoot = root === '' ? '' : root.match(/^[A-Za-z]:|^\//) === null ? join(args.cwd, root) : root
      if (absoluteRoot !== '') {
        const isDirectory = await pathExists(absoluteRoot)
        if (!isDirectory) {
          report.findings.push(finding('error', 'WORKSPACE_ROOT_MISSING', `root does not exist: ${absoluteRoot}`, {
            suggestion: 'Pass a directory that exists; a workspace that points nowhere is worse than none.',
          }))
          report.summary = 'root missing'
          report.data = { store: storeRoot(), workspaces: index.workspaces.length, tables: savedTable(index) }
          return finishReport(report)
        }
      }
      const flavour = absoluteRoot === '' ? {} : await detectFlavor(absoluteRoot)
      const detectedModId = absoluteRoot === '' ? undefined : await detectModId(absoluteRoot)
      const existing = index.workspaces.find((entry) => entry.slug === slug)
      const now = new Date().toISOString()
      const record: WorkspaceRecord = existing ?? {
        slug,
        name,
        root: absoluteRoot,
        kind: args.kind,
        createdAt: now,
        updatedAt: now,
        reports: [],
        drafts: [],
        facts: {},
      }
      record.name = name
      if (absoluteRoot !== '') record.root = absoluteRoot
      record.kind = args.kind
      record.loader = args.loader ?? flavour.loader ?? record.loader
      record.mcVersion = args.mcVersion ?? flavour.mcVersion ?? record.mcVersion
      record.modId = args.modId ?? detectedModId ?? record.modId
      touch(record)
      if (existing === undefined) index.workspaces.push(record)
      index.active = slug
      await saveIndex(index, args.dryRun)
      report.findings.push(finding('info', existing === undefined ? 'WORKSPACE_CREATED' : 'WORKSPACE_UPDATED', `${slug}${absoluteRoot === '' ? ' (no root)' : ` → ${absoluteRoot}`}`, {
        suggestion: args.dryRun ? undefined : 'Later calls may omit root, target and loader: read them back with mode="context".',
      }))
      report.summary = `${existing === undefined ? 'created' : 'updated'} ${slug}, active${args.dryRun ? ' (dry run, not saved)' : ''}`
      report.data = { store: storeRoot(), active: slug, workspace: { slug, root: record.root, loader: record.loader ?? null, mcVersion: record.mcVersion ?? null, modId: record.modId ?? null }, tables: savedTable(index) }
      return finishReport(report)
    }

    case 'switch': {
      const target = findWorkspace(index, args.name)
      if (target === undefined) {
        report.findings.push(finding('error', 'WORKSPACE_NOT_FOUND', `no workspace named ${args.name ?? '(none)'}`, { suggestion: `Known: ${index.workspaces.map((entry) => entry.slug).join(', ') || 'none'}` }))
        report.summary = 'not found'
        report.data = { store: storeRoot(), workspaces: index.workspaces.length, tables: savedTable(index) }
        return finishReport(report)
      }
      index.active = target.slug
      touch(target)
      await saveIndex(index, args.dryRun)
      report.findings.push(finding('info', 'WORKSPACE_SWITCHED', `active workspace is now ${target.slug}`))
      report.summary = `active ${target.slug}${args.dryRun ? ' (dry run)' : ''}`
      report.data = { store: storeRoot(), active: target.slug, workspace: { slug: target.slug, root: target.root, loader: target.loader ?? null, mcVersion: target.mcVersion ?? null, modId: target.modId ?? null }, tables: savedTable(index) }
      return finishReport(report)
    }

    case 'show': {
      const target = findWorkspace(index, args.name)
      if (target === undefined) {
        report.findings.push(finding('info', 'WORKSPACE_NOT_FOUND', `no workspace named ${args.name ?? '(active)'}`, { suggestion: 'Run action="list" to see what exists, or action="create".' }))
        report.summary = 'not found'
        report.data = { store: storeRoot(), workspaces: index.workspaces.length, tables: savedTable(index) }
        return finishReport(report)
      }
      const facts = Object.entries(target.facts)
      report.findings.push(finding('info', 'WORKSPACE_SHOWN', `${target.slug}: ${target.loader ?? 'unknown loader'} ${target.mcVersion ?? ''}, ${target.reports.length} report(s), ${target.drafts.length} draft(s)`))
      report.summary = `${target.slug} — ${target.reports.length} report(s), ${target.drafts.length} draft(s), ${facts.length} fact(s)`
      report.data = {
        store: storeRoot(),
        active: index.active ?? null,
        workspace: { slug: target.slug, root: target.root, loader: target.loader ?? null, mcVersion: target.mcVersion ?? null, modId: target.modId ?? null, kind: target.kind, reports: target.reports, drafts: target.drafts, facts: target.facts },
        tables: [
          { title: 'Reports', headers: ['name', 'size', 'at'], rows: target.reports.slice(0, 8).map((entry) => [entry.name, `${entry.bytes} B`, entry.at.slice(0, 16).replace('T', ' ')]) },
          { title: 'Drafts', headers: ['name', 'size', 'at'], rows: target.drafts.slice(0, 8).map((entry) => [entry.name, `${entry.bytes} B`, entry.at.slice(0, 16).replace('T', ' ')]) },
          { title: 'Facts', headers: ['key', 'value'], rows: facts.slice(0, 10).map(([key, value]) => [key, value.slice(0, 70)]) },
        ],
      }
      return finishReport(report)
    }

    case 'delete': {
      const target = findWorkspace(index, args.name)
      if (target === undefined) {
        report.findings.push(finding('error', 'WORKSPACE_NOT_FOUND', `no workspace named ${args.name ?? '(none)'}`))
        report.summary = 'not found'
        report.data = { store: storeRoot(), workspaces: index.workspaces.length, tables: savedTable(index) }
        return finishReport(report)
      }
      index.workspaces = index.workspaces.filter((entry) => entry.slug !== target.slug)
      if (index.active === target.slug) index.active = index.workspaces[0]?.slug
      await saveIndex(index, args.dryRun)
      if (!args.dryRun) await removeWorkspace(target.slug)
      report.findings.push(finding('info', 'WORKSPACE_DELETED', `removed ${target.slug} and its ${target.reports.length + target.drafts.length} attached file(s)`))
      report.summary = `deleted ${target.slug}${args.dryRun ? ' (dry run)' : ''}`
      report.data = { store: storeRoot(), active: index.active ?? null, workspaces: index.workspaces.length, tables: savedTable(index) }
      return finishReport(report)
    }

    case 'add-report':
    case 'add-draft': {
      const target = findWorkspace(index, args.name)
      if (target === undefined) {
        report.findings.push(finding('error', 'WORKSPACE_NOT_FOUND', 'no workspace to attach to', { suggestion: 'Create one first (action="create"), or pass name explicitly.' }))
        report.summary = 'not found'
        report.data = { store: storeRoot(), workspaces: index.workspaces.length, tables: savedTable(index) }
        return finishReport(report)
      }
      const kind = args.action === 'add-report' ? 'reports' : 'drafts'
      let stored
      if (args.path !== undefined) {
        const absolute = args.path.match(/^[A-Za-z]:|^\//) === null ? join(args.cwd, args.path) : args.path
        if (!(await pathExists(absolute))) {
          report.findings.push(finding('error', 'WORKSPACE_FILE_MISSING', `no such file: ${absolute}`))
          report.summary = 'file missing'
          report.data = { store: storeRoot(), workspaces: index.workspaces.length, tables: savedTable(index) }
          return finishReport(report)
        }
        const info = await stat(absolute)
        if (info.isDirectory()) {
          report.findings.push(finding('error', 'WORKSPACE_FILE_MISSING', `path is a directory, not a file: ${absolute}`))
          report.summary = 'not a file'
          report.data = { store: storeRoot(), workspaces: index.workspaces.length, tables: savedTable(index) }
          return finishReport(report)
        }
        stored = args.dryRun ? { name: absolute.split(/[\\/]/).pop() ?? kind, file: join(storeRoot(), target.slug, kind, '…'), bytes: info.size, at: new Date().toISOString() } : await storeFile(target.slug, kind, absolute, args.label ?? undefined)
      } else {
        const text = args.note ?? ''
        const fileName = args.label === undefined ? `draft-${Date.now()}.md` : args.label.endsWith('.md') ? args.label : `${args.label}.md`
        stored = args.dryRun ? { name: fileName, file: join(storeRoot(), target.slug, kind, fileName), bytes: Buffer.byteLength(text), at: new Date().toISOString() } : await storeText(target.slug, kind, fileName, text)
      }
      if (kind === 'reports') target.reports.push(stored)
      else target.drafts.push(stored)
      touch(target)
      await saveIndex(index, args.dryRun)
      report.findings.push(finding('info', args.action === 'add-report' ? 'WORKSPACE_REPORT_ADDED' : 'WORKSPACE_DRAFT_ADDED', `${stored.name} (${stored.bytes} B) → ${target.slug}`))
      report.summary = `${args.action === 'add-report' ? 'report' : 'draft'} ${stored.name} attached to ${target.slug}${args.dryRun ? ' (dry run)' : ''}`
      report.data = { store: storeRoot(), active: index.active ?? null, workspace: { slug: target.slug, reports: target.reports.length, drafts: target.drafts.length }, file: stored, tables: savedTable(index) }
      return finishReport(report)
    }

    case 'remember': {
      const target = findWorkspace(index, args.name)
      if (target === undefined) {
        report.findings.push(finding('error', 'WORKSPACE_NOT_FOUND', 'no workspace to remember into', { suggestion: 'Create one first, or pass name explicitly.' }))
        report.summary = 'not found'
        report.data = { store: storeRoot(), workspaces: index.workspaces.length, tables: savedTable(index) }
        return finishReport(report)
      }
      const key = (args.label ?? '').trim()
      target.facts[key] = (args.note ?? '').trim()
      touch(target)
      await saveIndex(index, args.dryRun)
      report.findings.push(finding('info', 'WORKSPACE_REMEMBERED', `${target.slug}.${key} = ${target.facts[key]?.slice(0, 60) ?? ''}`))
      report.summary = `remembered ${key} on ${target.slug}${args.dryRun ? ' (dry run)' : ''}`
      report.data = { store: storeRoot(), workspace: { slug: target.slug, facts: target.facts }, tables: [{ title: 'Facts', headers: ['key', 'value'], rows: Object.entries(target.facts).slice(0, 12).map(([factKey, value]) => [factKey, value.slice(0, 70)]) }] }
      return finishReport(report)
    }

    case 'forget': {
      const target = findWorkspace(index, args.name)
      const key = (args.label ?? '').trim()
      if (target === undefined) {
        report.findings.push(finding('error', 'WORKSPACE_NOT_FOUND', 'no workspace to forget from'))
        report.summary = 'not found'
        report.data = { store: storeRoot(), workspaces: index.workspaces.length, tables: savedTable(index) }
        return finishReport(report)
      }
      const existed = target.facts[key] !== undefined
      delete target.facts[key]
      touch(target)
      await saveIndex(index, args.dryRun)
      report.findings.push(finding(existed ? 'info' : 'warning', existed ? 'WORKSPACE_FORGOTTEN' : 'WORKSPACE_FACT_MISSING', existed ? `dropped ${key}` : `no fact named ${key}`))
      report.summary = `${existed ? 'forgot' : 'no such fact'} ${key}${args.dryRun ? ' (dry run)' : ''}`
      report.data = { store: storeRoot(), workspace: { slug: target.slug, facts: target.facts }, tables: [{ title: 'Facts', headers: ['key', 'value'], rows: Object.entries(target.facts).slice(0, 12).map(([factKey, value]) => [factKey, value.slice(0, 70)]) }] }
      return finishReport(report)
    }

    default:
      report.summary = 'nothing to do'
      report.data = { store: storeRoot(), workspaces: index.workspaces.length, tables: savedTable(index) }
      return finishReport(report)
  }
}

async function runContextMode(args: WorkspaceToolArgs): Promise<ModuleReport> {
  const index = await readIndex()
  const report = makeReport('context', storeRoot(), '', NOTICE)
  const target = findWorkspace(index, args.name)
  if (target === undefined) {
    report.findings.push(finding('info', 'CONTEXT_EMPTY', 'no workspace to read context from', {
      suggestion: 'Create one with mode="workspace", action="create", name="my-mod", root="…". Until then every call must pass root and target explicitly.',
    }))
    report.summary = 'no workspace'
    report.data = { store: storeRoot(), active: null, arguments: {}, facts: {}, tables: savedTable(index) }
    return finishReport(report)
  }

  // A remembered fact beats a stale detection: the fact is what the user told us.
  const loader = target.facts.loader ?? target.loader
  const mcVersion = target.facts.mcVersion ?? target.mcVersion
  const modId = target.facts.modId ?? target.modId
  const rootExists = target.root === '' ? false : await pathExists(target.root)
  if (target.root !== '' && !rootExists) {
    report.findings.push(finding('warning', 'CONTEXT_ROOT_MISSING', `the recorded root no longer exists: ${target.root}`, {
      suggestion: 'Run workspace action="create" again with the current path, or pass root explicitly this time.',
    }))
  }

  const targetString = loader !== undefined && mcVersion !== undefined ? `${loader} ${mcVersion}` : undefined
  const forwardArguments: Record<string, string> = {}
  if (target.root !== '') forwardArguments.root = target.root
  if (targetString !== undefined) forwardArguments.target = targetString
  if (loader !== undefined) forwardArguments.loader = loader
  if (modId !== undefined) forwardArguments.modId = modId

  const auditArguments: Record<string, string> = {}
  if (target.root !== '') auditArguments.root = target.root

  const suffix = targetString === undefined ? '' : ` target="${targetString}"`
  const readyCalls = [
    target.root === '' ? undefined : `mc_mod_toolkit mode="packcheck" root="${target.root}"`,
    target.root === '' ? undefined : `mc_mod_forward mode="perf-scan" root="${target.root}"${suffix}`,
    target.root === '' ? undefined : `mc_mod_bridge mode="guard" root="${target.root}"`,
  ].filter((entry): entry is string => entry !== undefined)

  const facts = Object.entries(target.facts)
  report.findings.push(finding('info', 'CONTEXT_READY', `${target.slug}: ${loader ?? 'unknown loader'} ${mcVersion ?? ''}, ${target.reports.length} report(s), ${facts.length} fact(s)`, {
    suggestion: readyCalls[0] === undefined ? undefined : `Reuse verbatim: ${readyCalls[0]}`,
  }))
  if (target.root !== '' && rootExists) {
    const flavour = await detectFlavor(target.root)
    if (flavour.mcVersion !== undefined && mcVersion !== undefined && flavour.mcVersion !== mcVersion) {
      report.findings.push(finding('warning', 'CONTEXT_STALE', `the project says ${flavour.mcVersion} but this workspace remembers ${mcVersion}`, {
        suggestion: 'Run action="remember" label="mcVersion" note="…" to correct it — the remembered value is what the tools will be told.',
      }))
    }
  }

  const known = [loader ?? 'unknown loader', mcVersion ?? 'unknown version'].filter((part) => part !== '').join(' ')
  report.summary = `${target.slug} → ${known}${rootExists ? '' : ' (root missing)'}`
  report.data = {
    store: storeRoot(),
    active: index.active ?? null,
    workspace: target.slug,
    root: target.root,
    rootExists,
    loader: loader ?? null,
    mcVersion: mcVersion ?? null,
    modId: modId ?? null,
    arguments: { forward: forwardArguments, audit: auditArguments, toolkit: forwardArguments, bridge: target.root === '' ? {} : { root: target.root } },
    readyCalls,
    facts: target.facts,
    recentReports: target.reports.slice(-3).map((entry) => entry.name),
    recentDrafts: target.drafts.slice(-3).map((entry) => entry.name),
    tables: [
      { title: 'Resolved arguments', headers: ['tool', 'arguments'], rows: [['forward', JSON.stringify(forwardArguments)], ['bridge', JSON.stringify(target.root === '' ? {} : { root: target.root })], ['toolkit', JSON.stringify(forwardArguments)]] },
      { title: 'Facts', headers: ['key', 'value'], rows: facts.slice(0, 10).map(([key, value]) => [key, value.slice(0, 70)]) },
    ],
  }
  report.nextSteps.push('Pass these arguments verbatim into the next tool call: the point of the workspace is that you stop retyping them.')
  if (!rootExists) report.nextSteps.push('Fix the root first: every tool that reads the project needs a path that exists.')
  return finishReport(report)
}

async function runExplainMode(args: WorkspaceToolArgs): Promise<ModuleReport> {
  const report = makeReport('explain', args.root ?? args.cwd, '', NOTICE)
  let sample = args.error ?? ''
  if (sample.trim() === '' && args.path !== undefined) {
    const absolute = args.path.match(/^[A-Za-z]:|^\//) === null ? join(args.cwd, args.path) : args.path
    try {
      const text = await readFile(absolute, 'utf8')
      // The tail is where the failure lives; the head of a log is a material list.
      sample = text.slice(-Math.max(8_000, Math.min(200_000, text.length)))
      report.notes.push(`read ${Math.min(text.length, 200_000)} of ${text.length} bytes from ${absolute}`)
    } catch (error) {
      report.findings.push(finding('error', 'EXPLAIN_LOG_UNREADABLE', `could not read ${absolute}: ${(error as Error).message}`, {
        suggestion: 'Pass the message inline as error instead, or fix the path.',
      }))
      report.summary = 'log unreadable'
      report.data = { sample: 0, matches: [], chain: [], tables: [] }
      return finishReport(report)
    }
  }
  if (sample.trim() === '') {
    report.findings.push(finding('error', 'EXPLAIN_NO_SAMPLE', 'nothing to explain: pass error or path'))
    report.summary = 'no sample'
    report.data = { sample: 0, matches: [], chain: [], tables: [] }
    return finishReport(report)
  }

  const { matches, unknown } = explainSample(sample)
  const frame = firstFrame(sample)

  for (const match of matches.slice(0, 4)) {
    report.findings.push(finding(match.explanation.id === 'TOOL_ERROR' ? 'info' : 'warning', `EXPLAIN_${match.explanation.id}`, `${match.explanation.title} — ${match.explanation.why}`, {
      suggestion: match.symbol === undefined ? match.explanation.steps[0]?.fix : `start from: ${match.explanation.steps[0]?.fix ?? ''} (symbol: ${match.symbol})`,
    }))
  }
  if (unknown) {
    report.findings.push(finding('warning', 'EXPLAIN_UNKNOWN', 'no known failure shape matched — the chain below is the generic triage order', {
      suggestion: 'Paste the first line that is not a stack frame, or the exception class name, and try again.',
    }))
  }

  // The chain: every step of the top three matches, in order, deduplicated by observation.
  const chain: Array<{ from: string; step: number; observation: string; hypothesis: string; check: string; fix: string }> = []
  for (const match of matches.slice(0, 3)) {
    match.explanation.steps.forEach((step, index) => {
      chain.push({ from: match.explanation.id, step: index + 1, observation: step.observation, hypothesis: step.hypothesis, check: step.check, fix: step.fix })
    })
  }
  if (unknown) {
    chain.push(
      { from: 'TRIAGE', step: 1, observation: 'Something failed and the message is not one of the known shapes.', hypothesis: 'The message may be truncated, or the failure is inside a mod this plugin has no knowledge of.', check: 'Take the exception class and the first frame below it — a `NullPointerException` with no message is a different chain from a `ClassCastException`.', fix: 'Re-run with the full stack trace, or pass a log path so the tail of the log is read instead of a single line.' },
      { from: 'TRIAGE', step: 2, observation: 'The failure is inside your code rather than the loader.', hypothesis: 'The state the handler assumed was not there yet.', check: 'Read the frame below yours: it names the phase (construction, setup, tick, reload).', fix: 'Guard the assumption, or move the work to the phase where the state exists.' },
    )
  }

  // Where the symbol lives in the project, when we can cheaply find out.
  const located: Array<{ file: string; line: number; text: string }> = []
  const symbol = matches.find((match) => match.symbol !== undefined)?.symbol
  if (symbol !== undefined && args.root !== undefined && (await pathExists(args.root))) {
    const needle = symbol.split(/[.$/]/).pop() ?? symbol
    const files = (await walkFiles(args.root, (relative) => relative.endsWith('.java') && !/[\\/]build[\\/]/.test(relative), { maxFiles: args.maxFiles })).map(normalizeSlashes)
    for (const relative of files) {
      if (located.length >= 5) break
      try {
        const text = await readFile(join(args.root, relative), 'utf8')
        const index = text.indexOf(needle)
        if (index === -1) continue
        const line = text.slice(0, index).split('\n').length
        located.push({ file: relative, line, text: (text.split('\n')[line - 1] ?? '').trim().slice(0, 100) })
      } catch {
        // Unreadable file: not a reason to fail the explanation.
      }
    }
    if (located.length > 0) {
      report.findings.push(finding('info', 'EXPLAIN_SYMBOL_LOCATED', `${needle} appears in ${located.length} project file(s)`, {
        file: located[0]?.file,
        line: located[0]?.line,
        suggestion: 'Start at the first hit: it is usually the caller that compiled against the old shape.',
      }))
    }
  }

  const top = matches[0]
  report.summary = top === undefined ? 'no known shape — generic triage chain' : `${top.explanation.title}${frame === undefined ? '' : ` (at ${frame})`}${matches.length > 1 ? ` +${matches.length - 1} more` : ''}`
  report.data = {
    sampleBytes: Buffer.byteLength(sample),
    frame,
    question: args.question ?? null,
    matches: matches.map((match) => ({ id: match.explanation.id, title: match.explanation.title, symbol: match.symbol ?? null })),
    chain,
    located,
    tables: [
      { title: 'Reasoning chain', headers: ['#', 'hypothesis', 'check'], rows: chain.slice(0, 10).map((entry) => [`${entry.step}`, entry.hypothesis.slice(0, 80), entry.check.slice(0, 80)]) },
      { title: 'Where the symbol appears', headers: ['file:line', 'code'], rows: located.map((entry) => [`${entry.file}:${entry.line}`, entry.text]) },
    ],
  }
  report.nextSteps.push('Follow the chain in order and stop at the first step whose check fails: that is the branch to fix.')
  report.nextSteps.push('If the top match is wrong, the deeper ones are still printed — a truncated message often matches more than one shape.')
  return finishReport(report)
}

const CHECKPOINT_NOTICE =
  'Checkpoints record progress and the results a resume needs — for taint sweeps the archive entries already finished, for pipelines the completed stages with their findings and execution trace. No source text is stored. Deleting one costs time, never evidence.'

function progressLabel(done: number, total: number): string {
  if (total <= 0) return `${done} entries`
  const percent = Math.min(100, Math.round((done / total) * 100))
  return `${done}/${total} (${percent}%)`
}

async function runCheckpointMode(args: WorkspaceToolArgs): Promise<ModuleReport> {
  const report = makeReport('checkpoint', storeRoot(), '', CHECKPOINT_NOTICE)
  const summaries = await listCheckpoints()
  const listTable = {
    title: 'Saved checkpoints',
    headers: ['key', 'mode', 'target', 'progress', 'updated'],
    rows: summaries.slice(0, 12).map((entry) => [
      entry.key,
      entry.mode === '' ? '—' : entry.mode,
      entry.target === '' ? '—' : clipPath(entry.target),
      progressLabel(entry.done, entry.total),
      entry.updatedAt.slice(0, 16).replace('T', ' '),
    ]),
  }

  if (args.action === 'list') {
    if (summaries.length === 0) {
      report.findings.push(finding('info', 'CHECKPOINT_EMPTY', 'no checkpoint saved yet', {
        suggestion: 'Long sweeps and pipeline runs write one when you pass `checkpoint` (plus `resume: true` to continue a previous run).',
      }))
    } else {
      report.findings.push(finding('info', 'CHECKPOINT_LISTED', `${summaries.length} checkpoint(s) under ${checkpointDir()}`))
    }
    report.summary = summaries.length === 0 ? 'no checkpoints' : `${summaries.length} checkpoint(s)`
    report.data = {
      store: storeRoot(),
      dir: checkpointDir(),
      checkpoints: summaries.map((entry) => ({ key: entry.key, mode: entry.mode, target: entry.target, done: entry.done, total: entry.total, updatedAt: entry.updatedAt })),
      tables: [listTable],
    }
    if (summaries.length > 0) {
      if (summaries.some((entry) => entry.mode === 'pipeline')) {
        report.nextSteps.push('Resume a pipeline: mc_mod_workspace mode="pipeline" checkpoint="<key>" resume=true — same workflow, target and options only.')
      }
      if (summaries.some((entry) => entry.mode !== 'pipeline')) {
        report.nextSteps.push('Resume a sweep: mc_mod_audit mode="taint-flow" checkpoint="<key>" resume=true — same jar and mode only.')
      }
    }
    return finishReport(report)
  }

  const key = (args.key ?? '').trim()

  if (args.action === 'clear') {
    if (args.dryRun) {
      const existing = await loadCheckpoint(key)
      report.findings.push(finding(existing === undefined ? 'warning' : 'info', existing === undefined ? 'CHECKPOINT_NOT_FOUND' : 'CHECKPOINT_CLEARED', existing === undefined ? `no checkpoint named ${key}` : `would delete ${key} (dry run)`, {
        suggestion: existing === undefined ? 'Run action="list" to see the saved keys.' : undefined,
      }))
      report.summary = `${existing === undefined ? 'not found' : `would clear ${key}`} (dry run)`
      report.data = { store: storeRoot(), key, cleared: false, dryRun: true, tables: [listTable] }
      return finishReport(report)
    }
    const cleared = await clearCheckpoint(key)
    report.findings.push(finding(cleared ? 'info' : 'warning', cleared ? 'CHECKPOINT_CLEARED' : 'CHECKPOINT_NOT_FOUND', cleared ? `deleted ${key} — the next run starts from scratch` : `no checkpoint named ${key}`, {
      suggestion: cleared ? undefined : 'Run action="list" to see the saved keys.',
    }))
    report.summary = cleared ? `cleared ${key}` : `not found: ${key}`
    report.data = { store: storeRoot(), key, cleared, dryRun: false, tables: [listTable] }
    return finishReport(report)
  }

  // action === 'show'
  const state = await loadCheckpoint(key)
  if (state === undefined) {
    report.findings.push(finding('error', 'CHECKPOINT_NOT_FOUND', `no checkpoint named ${key}`, {
      suggestion: 'Run action="list" to see the saved keys.',
    }))
    report.summary = `not found: ${key}`
    report.data = { store: storeRoot(), key, tables: [listTable] }
    return finishReport(report)
  }

  const remaining = state.total > state.done.length ? state.total - state.done.length : 0
  const isPipeline = state.mode === 'pipeline'
  report.findings.push(finding('info', 'CHECKPOINT_SHOWN', `${key}: ${progressLabel(state.done.length, state.total)} of mode ${state.mode}`, {
    suggestion: remaining > 0
      ? isPipeline
        ? `Resume with mc_mod_workspace mode="pipeline", checkpoint="${key}", resume=true on the same workflow, target and options — ${remaining} stage(s) still open.`
        : `Resume with checkpoint="${key}" resume=true on the same mode and target — ${remaining} entry(s) still open.`
      : isPipeline
        ? 'All stages finished; the checkpoint can be cleared.'
        : 'This sweep finished; the checkpoint can be cleared.',
  }))
  report.summary = `${key} — ${progressLabel(state.done.length, state.total)}, ${state.mode}`
  report.data = {
    store: storeRoot(),
    key,
    mode: state.mode,
    kind: isPipeline ? 'pipeline' : 'sweep',
    target: state.target,
    done: state.done.length,
    total: state.total,
    remaining,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    note: state.note ?? null,
    tables: [
      {
        title: isPipeline ? 'Finished stages' : 'Finished entries',
        headers: ['#', isPipeline ? 'stage' : 'entry'],
        rows: state.done.slice(0, 12).map((entry, index) => [String(index + 1), entry]),
      },
      listTable,
    ],
  }
  return finishReport(report)
}

function clipPath(value: string, limit = 48): string {
  return value.length <= limit ? value : `…${value.slice(-(limit - 1))}`
}

/** Coerce a saved report JSON back into the report shape the renderer expects. */
function reportFromJson(payload: Record<string, unknown>, fallbackRoot: string): ModuleReport {
  const mode = typeof payload.mode === 'string' ? payload.mode : 'report'
  const root = typeof payload.root === 'string' ? payload.root : fallbackRoot
  const summary = typeof payload.summary === 'string' ? payload.summary : ''
  const notice = typeof payload.copyrightNotice === 'string' ? payload.copyrightNotice : NOTICE
  const report = makeReport(mode, root, summary, notice)
  const findings = Array.isArray(payload.findings) ? payload.findings : []
  for (const entry of findings) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    if (typeof record.code !== 'string' || typeof record.message !== 'string') continue
    const severity = record.severity === 'error' || record.severity === 'warning' ? record.severity : 'info'
    report.findings.push({
      severity,
      code: record.code,
      message: record.message,
      ...(typeof record.file === 'string' ? { file: record.file } : {}),
      ...(typeof record.line === 'number' ? { line: record.line } : {}),
      ...(typeof record.suggestion === 'string' ? { suggestion: record.suggestion } : {}),
    })
  }
  if (Array.isArray(payload.notes)) report.notes.push(...payload.notes.filter((entry): entry is string => typeof entry === 'string'))
  if (Array.isArray(payload.nextSteps)) report.nextSteps.push(...payload.nextSteps.filter((entry): entry is string => typeof entry === 'string'))
  if (typeof payload.data === 'object' && payload.data !== null) report.data = payload.data as Record<string, unknown>
  return finishReport(report)
}

async function runReportsMode(args: WorkspaceToolArgs): Promise<ModuleReport> {
  const index = await readIndex()
  const target = findWorkspace(index, args.name)
  const report = makeReport('reports', target?.root === undefined || target.root === '' ? args.cwd : target.root, '', NOTICE)

  if (args.action === 'export') {
    const raw = (args.path ?? '').trim()
    const absolute = raw.match(/^[A-Za-z]:|^[\\/]/) === null ? join(args.cwd, raw) : raw
    if (!(await pathExists(absolute))) {
      report.findings.push(finding('error', 'REPORT_FILE_MISSING', `no such report: ${absolute}`, {
        suggestion: 'Point path at a *.raw.json written by a previous run, or any mc_mod_* report JSON.',
      }))
      report.summary = 'report missing'
      report.data = { store: storeRoot(), path: absolute, tiers: {}, tables: [] }
      return finishReport(report)
    }
    const payload = await readJsonFile(absolute)
    if (payload === null) {
      report.findings.push(finding('error', 'REPORT_NOT_JSON', `could not parse ${absolute} as a report object`, {
        suggestion: 'The file must be the JSON report body (an object with mode/findings), not the markdown rendering.',
      }))
      report.summary = 'not a report'
      report.data = { store: storeRoot(), path: absolute, tiers: {}, tables: [] }
      return finishReport(report)
    }
    // Any JSON object parses; only a report has a mode or a findings list. Refusing
    // the rest is the difference between "exported nothing" and "exported garbage".
    if (typeof payload.mode !== 'string' && !Array.isArray(payload.findings)) {
      report.findings.push(finding('error', 'REPORT_NOT_A_REPORT', `${absolute} is JSON, but not a report: it has neither \`mode\` nor \`findings\``, {
        suggestion: 'Point path at the .raw.json a run wrote, or at the report JSON body a tool returned.',
      }))
      report.summary = 'not a report'
      report.data = { store: storeRoot(), path: absolute, keys: Object.keys(payload).slice(0, 10), tiers: {}, tables: [] }
      return finishReport(report)
    }

    const parsed = reportFromJson(payload, args.cwd)
    const directory = args.outputDir === undefined
      ? dirname(absolute)
      : args.outputDir.match(/^[A-Za-z]:|^[\\/]/) === null ? join(args.cwd, args.outputDir) : args.outputDir
    const stem = basename(absolute).replace(/\.(raw\.)?json$/i, '')
    const base = join(directory, stem)

    if (args.dryRun) {
      report.findings.push(finding('info', 'REPORT_EXPORT_DRY_RUN', `would write ${stem}.summary.md / .detailed.md / .raw.json into ${directory}`))
      report.summary = `${parsed.mode}: 3 tier files (dry run)`
      report.data = { store: storeRoot(), path: absolute, base, dryRun: true, tiers: {}, counts: { errors: parsed.errors, warnings: parsed.warnings, infos: parsed.infos }, tables: [] }
      return finishReport(report)
    }

    const tiers = await writeTierFiles(parsed, base)
    const written = Object.keys(tiers).filter((slot) => slot !== 'errors').length
    for (const [slot, file] of Object.entries(tiers)) {
      if (slot === 'errors' || typeof file !== 'string') continue
      report.files.push({ path: file, bytes: 0, action: 'created' })
    }
    if (tiers.errors.length > 0) {
      report.findings.push(finding('warning', 'REPORT_EXPORT_PARTIAL', `wrote ${written} of 3 tier files`, { suggestion: tiers.errors.join('; ') }))
    } else {
      report.findings.push(finding('info', 'REPORT_EXPORTED', `${parsed.mode}: ${written} tier files under ${directory}`, {
        suggestion: `Summary for a chat answer: ${tiers.summary ?? base}.summary.md — raw for a diff: ${tiers.raw ?? base}.raw.json`,
      }))
    }
    report.summary = `${parsed.mode}: exported ${written}/3 tiers to ${directory}`
    report.data = {
      store: storeRoot(),
      path: absolute,
      base,
      dryRun: false,
      tiers: { summary: tiers.summary ?? null, detailed: tiers.detailed ?? null, raw: tiers.raw ?? null },
      counts: { errors: parsed.errors, warnings: parsed.warnings, infos: parsed.infos },
      tables: [
        {
          title: 'Tier files',
          headers: ['tier', 'path'],
          rows: [
            ['summary', tiers.summary ?? '—'],
            ['detailed', tiers.detailed ?? '—'],
            ['raw', tiers.raw ?? '—'],
          ],
        },
      ],
    }
    return finishReport(report)
  }

  if (args.action === 'sarif') {
    const raw = (args.path ?? '').trim()
    const absolute = raw.match(/^[A-Za-z]:|^[\\/]/) === null ? join(args.cwd, raw) : raw
    if (!(await pathExists(absolute))) {
      report.findings.push(finding('error', 'REPORT_FILE_MISSING', `no such report: ${absolute}`, {
        suggestion: 'Point path at a *.raw.json written by a previous run, or any mc_mod_* report JSON.',
      }))
      report.summary = 'report missing'
      report.data = { store: storeRoot(), path: absolute, sarifPath: null, results: 0, rules: 0, counts: {}, tables: [] }
      return finishReport(report)
    }
    const payload = await readJsonFile(absolute)
    if (payload === null) {
      report.findings.push(finding('error', 'REPORT_NOT_JSON', `could not parse ${absolute} as a report object`, {
        suggestion: 'The file must be the JSON report body (an object with mode/findings), not the markdown rendering.',
      }))
      report.summary = 'not a report'
      report.data = { store: storeRoot(), path: absolute, sarifPath: null, results: 0, rules: 0, counts: {}, tables: [] }
      return finishReport(report)
    }
    if (typeof payload.mode !== 'string' && !Array.isArray(payload.findings)) {
      report.findings.push(finding('error', 'REPORT_NOT_A_REPORT', `${absolute} is JSON, but not a report: it has neither \`mode\` nor \`findings\``, {
        suggestion: 'Point path at the .raw.json a run wrote, or at the report JSON body a tool returned.',
      }))
      report.summary = 'not a report'
      report.data = { store: storeRoot(), path: absolute, sarifPath: null, results: 0, rules: 0, counts: {}, tables: [] }
      return finishReport(report)
    }

    const parsed = reportFromJson(payload, args.cwd)
    const directory = args.outputDir === undefined
      ? dirname(absolute)
      : args.outputDir.match(/^[A-Za-z]:|^[\\/]/) === null ? join(args.cwd, args.outputDir) : args.outputDir
    const stem = basename(absolute).replace(/\.(raw\.)?json$/i, '')
    const sarifPath = join(directory, stem + '.sarif')
    const log = toSarifLog(parsed)
    const run = log.runs[0]
    const results = run === undefined ? 0 : run.results.length
    const rules = run === undefined ? 0 : run.tool.driver.rules.length

    if (args.dryRun) {
      report.findings.push(finding('info', 'REPORT_SARIF_DRY_RUN', `would write ${sarifPath} — ${String(results)} result(s) in ${String(rules)} rule(s)`, {
        suggestion: 'Drop dryRun to write the log.',
      }))
      report.summary = `${parsed.mode}: SARIF log (dry run)`
      report.data = {
        store: storeRoot(),
        path: absolute,
        sarifPath,
        results,
        rules,
        counts: { errors: parsed.errors, warnings: parsed.warnings, infos: parsed.infos },
        dryRun: true,
        tables: [],
      }
      return finishReport(report)
    }

    try {
      await mkdir(directory, { recursive: true })
      await writeFile(sarifPath, `${JSON.stringify(log, null, 2)}\n`, 'utf8')
    } catch (error) {
      report.findings.push(finding('error', 'REPORT_SARIF_WRITE_FAILED', `${sarifPath}: ${(error as Error).message}`, {
        suggestion: 'Pick a directory you can write to with outputDir.',
      }))
      report.summary = 'sarif not written'
      report.data = { store: storeRoot(), path: absolute, sarifPath: null, results, rules, counts: {}, tables: [] }
      return finishReport(report)
    }

    report.files.push({ path: sarifPath, bytes: Buffer.byteLength(JSON.stringify(log, null, 2)) + 1, action: 'created' })
    report.findings.push(finding('info', 'REPORT_SARIF_WRITTEN', `${parsed.mode}: ${String(results)} result(s) in ${String(rules)} rule(s) → ${sarifPath}`, {
      suggestion: 'Upload it as a scan artifact, or point a SARIF-aware viewer at the file.',
    }))
    report.summary = `${parsed.mode}: SARIF ${String(results)} result(s) → ${stem}.sarif`
    report.data = {
      store: storeRoot(),
      path: absolute,
      sarifPath,
      results,
      rules,
      counts: { errors: parsed.errors, warnings: parsed.warnings, infos: parsed.infos },
      dryRun: false,
      tables: [
        {
          title: 'SARIF log',
          headers: ['property', 'value'],
          rows: [
            ['version', log.version],
            ['results', String(results)],
            ['rules', String(rules)],
            ['path', sarifPath],
          ],
        },
      ],
    }
    return finishReport(report)
  }

  // action === 'list'
  const attached = target === undefined ? [] : [...target.reports, ...target.drafts]
  if (target === undefined) {
    report.findings.push(finding('info', 'REPORTS_NO_WORKSPACE', 'no workspace to list reports from', {
      suggestion: 'Attach a report with mc_mod_workspace mode="workspace" action="add-report" path="…", or pass name explicitly.',
    }))
  } else if (attached.length === 0) {
    report.findings.push(finding('info', 'REPORTS_EMPTY', `${target.slug} has no attached report yet`, {
      suggestion: 'Attach one with action="add-report" path="docs/reports/…" — then this mode can re-export it as tiers.',
    }))
  } else {
    report.findings.push(finding('info', 'REPORTS_LISTED', `${target.slug}: ${target.reports.length} report(s), ${target.drafts.length} draft(s)`))
  }
  report.summary = target === undefined ? 'no workspace' : `${target.slug}: ${target.reports.length} report(s)`
  report.data = {
    store: storeRoot(),
    active: index.active ?? null,
    workspace: target?.slug ?? null,
    reports: target?.reports ?? [],
    drafts: target?.drafts ?? [],
    tables: [
      { title: 'Attached reports', headers: ['name', 'size', 'at'], rows: (target?.reports ?? []).slice(0, 12).map((entry) => [entry.name, `${entry.bytes} B`, entry.at.slice(0, 16).replace('T', ' ')]) },
      { title: 'Drafts', headers: ['name', 'size', 'at'], rows: (target?.drafts ?? []).slice(0, 12).map((entry) => [entry.name, `${entry.bytes} B`, entry.at.slice(0, 16).replace('T', ' ')]) },
    ],
  }
  if (attached.length > 0) {
    report.nextSteps.push('Re-export one as three tiers: action="export" path="<the attached report file>".')
  }
  return finishReport(report)
}

/**
 * The workspace tool's entry point.
 *
 * v3.0.0: deprecation notes from the argument parser ride along in the report.
 */
export async function runWorkspace(args: WorkspaceToolArgs, context: Partial<PipelineContext> = {}): Promise<ModuleReport> {
  const report = await dispatchWorkspace(args, context)
  if (args.notes.length > 0) report.notes.push(...args.notes)
  return report
}

async function dispatchWorkspace(args: WorkspaceToolArgs, context: Partial<PipelineContext> = {}): Promise<ModuleReport> {
  if (args.mode === 'pipeline') {
    return runPipeline(args, {
      signal: context.signal,
      auditEnabled: context.auditEnabled ?? true,
      forwardEnabled: context.forwardEnabled ?? true,
      deepEnabled: context.deepEnabled,
      engineeringEnabled: context.engineeringEnabled,
      bridgeEnabled: context.bridgeEnabled,
      intentRoutingEnabled: context.intentRoutingEnabled,
      config: context.config,
      pluginRoot: context.pluginRoot,
    })
  }
  if (args.mode === 'workspace' && args.action === 'route') return runIntentRoute(args, context)
  if (args.mode === 'workspace') return runWorkspaceMode(args)
  if (args.mode === 'context') return runContextMode(args)
  if (args.mode === 'checkpoint') return runCheckpointMode(args)
  if (args.mode === 'reports') return runReportsMode(args)
  return runExplainMode(args)
}

/**
 * v4.0.0 intent routing: classify a goal / path / crash sample into ranked
 * tool+mode candidates. Read-only: it never invokes a tool and never fills a
 * consent flag such as iOwnTheRights on the caller's behalf.
 */
async function runIntentRoute(args: WorkspaceToolArgs, context: Partial<PipelineContext>): Promise<ModuleReport> {
  if (context.intentRoutingEnabled === false) {
    throw new DecompileError('E_INTENT_ROUTING_DISABLED', 'intent routing is disabled in the plugin config', {
      hint: 'Set `enableIntentRouting: true` in the dsh-mc-decompiler plugin config and reload the plugin.',
    })
  }
  const targetInput = args.target ?? args.path
  const result = routeIntent({
    ...(args.text === undefined ? {} : { text: args.text }),
    ...(targetInput === undefined ? {} : { target: targetInput }),
    cwd: args.cwd,
  })
  const report = makeReport('workspace', args.cwd, '', NOTICE)
  if (result.recommended === null) {
    report.findings.push(
      finding('info', 'INTENT_NO_MATCH', 'no built-in mode matched this goal', {
        suggestion: 'Describe the goal with a few more words (or name the tool / mode), or pass the target path.',
      }),
    )
    report.summary = `no route candidate (intent: ${result.intent})`
  } else {
    const top = result.recommended
    report.findings.push(
      finding('info', 'INTENT_ROUTED', `recommended ${top.ref} (score ${top.score}, intent ${result.intent})`, {
        ...(top.missingPreconditions.length === 0 ? {} : { suggestion: `Before calling, satisfy: ${top.missingPreconditions.join('; ')}.` }),
      }),
    )
    report.summary = `${top.ref} (score ${top.score}); ${result.candidates.length} candidate(s), intent ${result.intent}`
  }
  report.nextSteps.push(...result.nextSteps)
  report.data = {
    intent: result.intent,
    targetKind: result.targetKind,
    target: result.target,
    recommended: result.recommended,
    candidates: result.candidates,
    missingPreconditions: result.missingPreconditions,
    tables: [
      {
        title: 'Route candidates',
        headers: ['#', 'tool/mode', 'score', 'input kind', 'why', 'missing preconditions'],
        rows: result.candidates.map((candidate, index) => [
          String(index + 1),
          candidate.ref,
          String(candidate.score),
          candidate.inputKind,
          candidate.reasons.join('; '),
          candidate.missingPreconditions.length === 0 ? '—' : candidate.missingPreconditions.join('; '),
        ]),
      },
    ],
  }
  return finishReport(report)
}

/** Exported for tests: the raw store directory listing. */
export async function listWorkspaceFiles(slug: string): Promise<{ reports: string[]; drafts: string[] }> {
  return { reports: await listStored(slug, 'reports'), drafts: await listStored(slug, 'drafts') }
}
