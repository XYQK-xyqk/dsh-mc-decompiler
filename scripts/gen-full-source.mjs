#!/usr/bin/env node
/**
 * Regenerate `docs/FULL-SOURCE.md`: every source, test and config file of this
 * plugin in one Markdown file, with a line-count table up front.
 *
 * Why a script: the file is ~46k lines and hand-maintaining it drifts silently
 * (it still said v0.11.0 two maintenance rounds later). Run it after a round
 * that touched tracked files; `--check` exits 1 when the file on disk is stale,
 * so a future round can wire it into the release preflight.
 *
 * Excluded on purpose: `lib/` (build output), `node_modules/`, `vendor/`
 * (third-party jars), `docs/` (this file would include itself), and binary
 * artefacts (`.jar`, `.png`, `.class`) that have no meaningful line count.
 *
 * Usage:
 *   node scripts/gen-full-source.mjs           # rewrite docs/FULL-SOURCE.md
 *   node scripts/gen-full-source.mjs --check   # fail when stale
 */
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const target = join(root, 'docs', 'FULL-SOURCE.md')

const SKIP_DIRS = new Set(['lib', 'node_modules', 'vendor', 'docs', '.git'])
const SKIP_EXT = new Set(['.jar', '.class', '.png', '.zip', '.jpg', '.gif', '.ico'])

const LANG = {
  '.ts': 'typescript',
  '.mjs': 'javascript',
  '.js': 'javascript',
  '.json': 'json',
  '.md': 'markdown',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.toml': 'toml',
  '.txt': '',
  '.gitignore': '',
}

/** Every tracked file, sorted, as repo-relative POSIX paths. */
async function collect(dir) {
  const found = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.gitignore') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      found.push(...(await collect(full)))
      continue
    }
    const ext = entry.name.slice(entry.name.lastIndexOf('.'))
    if (SKIP_EXT.has(ext)) continue
    found.push(relative(root, full).split(sep).join('/'))
  }
  return found.sort()
}

const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version
const files = await collect(root)
const entries = []
for (const path of files) {
  const text = await readFile(join(root, path), 'utf8')
  entries.push({ path, text, lines: text.split('\n').length })
}
const totalLines = entries.reduce((sum, entry) => sum + entry.lines, 0)

const table = entries.map((entry) => `| ${entry.path} | ${entry.lines} |`).join('\n')
const bodies = entries
  .map((entry) => {
    const ext = entry.path.slice(entry.path.lastIndexOf('.'))
    const lang = LANG[ext] ?? ''
    return `## ${entry.path}\n\n\`\`\`${lang}\n${entry.text.replace(/\n$/, '')}\n\`\`\``
  })
  .join('\n\n')

const document = `# FULL SOURCE — dsh-mc-decompiler v${version}

本文件由 \`scripts/gen-full-source.mjs\` 生成，收录插件全部源码、测试与配置（${entries.length} files，共 ${totalLines} 行）。已排除 \`lib/\`、\`node_modules/\`、\`vendor/\`、\`docs/\` 与二进制产物（\`.jar\` / \`.class\` / 图片）。改动源码后请重新运行该脚本，不要手改本文件。

| 文件 | 行数 |
| --- | --- |
${table}

${bodies}
`

const stale = await readFile(target, 'utf8').catch(() => '')
if (process.argv.includes('--check')) {
  if (stale !== document) {
    console.error(`docs/FULL-SOURCE.md is stale: run node scripts/gen-full-source.mjs (expected ${entries.length} files / ${totalLines} lines)`)
    process.exit(1)
  }
  console.log(`docs/FULL-SOURCE.md is current (${entries.length} files / ${totalLines} lines)`)
  process.exit(0)
}

await writeFile(target, document)
console.log(`wrote docs/FULL-SOURCE.md — ${entries.length} files, ${totalLines} lines, v${version}`)