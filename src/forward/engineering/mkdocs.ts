/**
 * `mkdocs` — build a documentation site out of the Javadoc that is already in the
 * source, without asking anyone to write a second copy.
 *
 * Every exported type becomes one page, grouped by package into the nav. Missing
 * Javadoc is reported rather than invented: an empty page teaches nothing, so the
 * page is still written with a stub heading the author can fill in.
 */

import path from 'node:path'

import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { makeReport, type ModuleReport } from '../../common/module.js'
import type { ForwardToolArgs } from '../schema.js'
import { writeGenerated } from '../util.js'
import { extractApi, isExported, type ApiType } from './apisurface.js'
import { engineeringContext, finding, finishEngineering, projectSources } from './shared.js'

interface DocPage {
  type: ApiType
  pkg: string
  simpleName: string
  slug: string
  doc: string
  members: Array<{ signature: string; doc: string }>
}

export async function runMkdocs(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const context = await engineeringContext(args)
  const report = makeReport('mkdocs', context.root, '', COPYRIGHT_NOTICE)

  const sources = await projectSources(context.root, args.maxFiles, signal)
  const texts = new Map(sources.map((source) => [source.relative, source.text]))
  const types = extractApi(sources).filter(isExported)
  const pages = buildPages(types, texts)

  if (pages.length === 0) {
    report.findings.push(
      finding('info', 'MKDOC_NO_PUBLIC_TYPES', 'no public or protected types found; close to nothing would be documented', {
        suggestion: 'Point `root` at the mod project, or widen visibility on the types worth documenting.',
      }),
    )
    report.summary = 'no public types'
    return finishEngineering(report, args)
  }

  const undocumented = pages.filter((page) => page.doc.trim() === '').length
  if (undocumented > 0) {
    report.findings.push(
      finding('info', 'MKDOC_MISSING_JAVADOC', `${undocumented} of ${pages.length} exported type(s) have no Javadoc`, {
        suggestion: 'Add one sentence per type; the site regenerates from source, so it never goes stale.',
      }),
    )
  }

  const docsRoot = path.join(args.outputDir ?? path.join(context.root, 'docs'), '')
  const write = async (absolute: string, text: string): Promise<void> => {
    const file = await writeGenerated(absolute, text, { dryRun: args.dryRun, overwrite: args.overwrite })
    report.files.push(file)
    if (file.action === 'skipped' && args.dryRun !== true) {
      report.findings.push(
        finding('warning', 'MKDOC_SKIPPED_EXISTING', `existing page left alone: ${file.path}`, {
          file: file.path,
          suggestion: 'Pass `overwrite: true` to regenerate documentation pages.',
        }),
      )
    }
  }

  for (const page of pages) {
    await write(path.join(docsRoot, page.slug), pageMarkdown(page))
  }
  await write(path.join(docsRoot, 'index.md'), indexMarkdown(context.modId, pages))
  await write(path.join(context.root, 'mkdocs.yml'), mkdocsYaml(context.modId, pages))

  report.summary = `${pages.length} page(s) over ${new Set(pages.map((page) => page.pkg)).size} package(s), ${report.files.length} file(s) ${args.dryRun ? 'planned' : 'written'}`
  report.notes.push(
    'One page per exported type; the nav is grouped by package.',
    'Pages are generated from Javadoc, so the site is only as good as the comments — the missing-Javadoc count above is the to-do list.',
    '`mkdocs.yml` uses the Material theme and `mkdocstrings` is deliberately not required: the pages are plain Markdown.',
    'Serve locally with `mkdocs serve`; publish with `mkdocs gh-deploy`.',
  )
  if (args.dryRun) report.notes.push('dryRun is on: nothing was written.')
  report.nextSteps.push('Add the one-line Javadoc summaries, then re-run with `dryRun: false`.')

  report.data = {
    tables: [
      {
        title: 'Packages',
        headers: ['package', 'pages'],
        rows: [...new Set(pages.map((page) => page.pkg))].map((pkg) => [pkg, String(pages.filter((page) => page.pkg === pkg).length)]),
      },
      {
        title: 'Pages without Javadoc',
        headers: ['type'],
        rows: pages.filter((page) => page.doc.trim() === '').slice(0, 20).map((page) => [page.type.fqn]),
      },
    ],
    highlights: [
      { label: 'mkdocs.yml', detail: 'site config with the package-grouped nav', severity: 'info' },
      { label: 'docs/index.md', detail: 'landing page listing every package', severity: 'info' },
    ],
    pageCount: pages.length,
    undocumented,
    docsRoot,
    dryRun: args.dryRun,
  }
  return finishEngineering(report, args)
}

function buildPages(types: readonly ApiType[], texts: ReadonlyMap<string, string>): DocPage[] {
  const seen = new Map<string, number>()
  return types.map((type) => {
    const pkg = type.fqn.split('.').slice(0, -1).join('.')
    const base = `${packageSlug(pkg)}/${type.name}.md`
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    const suffix = count === 1 ? '' : `-${count}`
    const text = texts.get(type.relative) ?? ''
    return {
      type,
      pkg,
      simpleName: type.name,
      slug: base.replace(/\.md$/, `${suffix}.md`),
      doc: javadocAbove(text, type.line),
      members: type.members.map((member) => ({ signature: member.text, doc: javadocAbove(text, member.line) })),
    }
  })
}

function packageSlug(pkg: string): string {
  const parts = pkg.split('.').filter(Boolean)
  return parts.length === 0 ? 'root' : parts.slice(-2).join('-')
}

/** The Javadoc block immediately above a declaration, or ''. */
export function javadocAbove(text: string, line: number): string {
  if (text === '') return ''
  const lines = text.split(/\r?\n/)
  let index = line - 2
  // Annotations may sit between the comment and the declaration.
  while (index >= 0) {
    const current = (lines[index] ?? '').trim()
    if (current === '' || current.startsWith('@')) {
      index -= 1
      continue
    }
    break
  }
  if (index < 0) return ''
  const last = (lines[index] ?? '').trim()
  if (!last.endsWith('*/')) return ''
  let start = index
  while (start >= 0 && !(lines[start] ?? '').includes('/**')) start -= 1
  if (start < 0) return ''
  const body: string[] = []
  for (let cursor = start; cursor <= index; cursor += 1) {
    let current = lines[cursor] ?? ''
    current = current.replace(/^\s*\/\*\*?/, '').replace(/\*\/\s*$/, '')
    current = current.replace(/^\s*\*\s?/, '')
    if (current.trim() === '') continue
    if (current.trim().startsWith('@')) continue
    body.push(current.trimEnd())
  }
  return body.join('\n').trim()
}

function pageMarkdown(page: DocPage): string {
  const lines = [`# ${page.simpleName}`, '', `\`${page.type.fqn}\``, '']
  if (page.doc.trim() !== '') lines.push(page.doc.trim(), '')
  else lines.push('_No description yet — add a Javadoc comment above the type declaration and regenerate._', '')
  if (page.type.supertypes.length > 0) {
    lines.push(`**Supertypes:** ${page.type.supertypes.map((supertype) => `\`${supertype}\``).join(', ')}`, '')
  }
  if (page.members.length > 0) {
    const withDocs = page.members.some((member) => member.doc.trim() !== '')
    lines.push('## Members', '')
    lines.push(withDocs ? '| signature | description |' : '| signature |')
    lines.push(withDocs ? '| --- | --- |' : '| --- |')
    for (const member of page.members) {
      const description = oneLine(member.doc).replace(/\|/g, '\\|')
      lines.push(withDocs ? `| \`${member.signature}\` | ${description} |` : `| \`${member.signature}\` |`)
    }
    lines.push('')
  }
  lines.push('---', '', '_Generated from source by `mc_mod_forward` (mkdocs). Regenerate rather than edit._', '')
  return lines.join('\n')
}

function oneLine(text: string): string {
  const first = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== '') ?? ''
  return first
}

function indexMarkdown(modId: string, pages: readonly DocPage[]): string {
  const packages = [...new Set(pages.map((page) => page.pkg))].sort()
  const lines = [`# ${modId}`, '', `${pages.length} documented type(s) across ${packages.length} package(s).`, '']
  for (const pkg of packages) {
    lines.push(`## ${pkg}`, '')
    for (const page of pages.filter((candidate) => candidate.pkg === pkg)) {
      lines.push(`- [${page.simpleName}](${page.slug})`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

function mkdocsYaml(modId: string, pages: readonly DocPage[]): string {
  const packages = [...new Set(pages.map((page) => page.pkg))].sort()
  const nav: string[] = ['  - Home: index.md']
  for (const pkg of packages) {
    nav.push(`  - ${pkg}:`)
    for (const page of pages.filter((candidate) => candidate.pkg === pkg)) {
      nav.push(`      - ${page.simpleName}: ${page.slug}`)
    }
  }
  return `# Generated by mc_mod_forward (mkdocs).
site_name: ${modId}
site_description: Documentation generated from Javadoc
docs_dir: docs

theme:
  name: material
  features:
    - navigation.sections
    - content.code.copy

markdown_extensions:
  - admonition
  - tables
  - toc:
      permalink: true
  - pymdownx.superfences
  - pymdownx.highlight

nav:
${nav.join('\n')}
`
}