/**
 * Source preview.
 *
 * Builds one self-contained HTML page from decompiled `.java` files with Java
 * syntax colouring, so a human (or a browser-opening agent) can read the result
 * without an IDE. No external CSS/JS: the page works offline and can be shipped
 * as a single artefact.
 */

import path from 'node:path'
import { readdir, readFile, writeFile } from 'node:fs/promises'

import type { PreviewReport } from '../types.js'
import { DecompileError } from './errors.js'
import { ensureDir } from '../util/fsx.js'

const KEYWORDS = new Set([
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue',
  'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float', 'for', 'goto', 'if',
  'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new', 'package', 'private',
  'protected', 'public', 'return', 'short', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this',
  'throw', 'throws', 'transient', 'try', 'void', 'volatile', 'while', 'true', 'false', 'null', 'var', 'record',
  'sealed', 'permits', 'yield',
])

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Colour Java source. One left-to-right scan; strings and comments are copied
 * verbatim so regexes inside them are never treated as code.
 */
export function highlightJava(code: string): string {
  const out: string[] = []
  let index = 0
  const push = (className: string, text: string): void => {
    out.push(`<span class="${className}">${escapeHtml(text)}</span>`)
  }

  while (index < code.length) {
    const char = code[index] ?? ''
    const next = code[index + 1] ?? ''

    if (char === '/' && next === '/') {
      const end = code.indexOf('\n', index)
      const stop = end === -1 ? code.length : end
      push('c', code.slice(index, stop))
      index = stop
      continue
    }
    if (char === '/' && next === '*') {
      const end = code.indexOf('*/', index + 2)
      const stop = end === -1 ? code.length : end + 2
      push('c', code.slice(index, stop))
      index = stop
      continue
    }
    if (char === '"' && code.startsWith('"""', index)) {
      const end = code.indexOf('"""', index + 3)
      const stop = end === -1 ? code.length : end + 3
      push('s', code.slice(index, stop))
      index = stop
      continue
    }
    if (char === '"' || char === '\'') {
      let cursor = index + 1
      while (cursor < code.length) {
        const current = code[cursor]
        if (current === '\\') {
          cursor += 2
          continue
        }
        if (current === char) {
          cursor += 1
          break
        }
        if (current === '\n') break
        cursor += 1
      }
      push('s', code.slice(index, cursor))
      index = cursor
      continue
    }
    if (char === '@') {
      let cursor = index + 1
      while (cursor < code.length && /[A-Za-z0-9_.]/.test(code[cursor] ?? '')) cursor += 1
      push('a', code.slice(index, cursor))
      index = cursor
      continue
    }
    if (/[0-9]/.test(char)) {
      let cursor = index + 1
      while (cursor < code.length && /[0-9a-fA-FxX._lLfFdD]/.test(code[cursor] ?? '')) cursor += 1
      push('n', code.slice(index, cursor))
      index = cursor
      continue
    }
    if (/[A-Za-z_$]/.test(char)) {
      let cursor = index + 1
      while (cursor < code.length && /[A-Za-z0-9_$]/.test(code[cursor] ?? '')) cursor += 1
      const word = code.slice(index, cursor)
      push(KEYWORDS.has(word) ? 'k' : 'i', word)
      index = cursor
      continue
    }
    out.push(escapeHtml(char))
    index += 1
  }
  return out.join('')
}

const STYLE = `
body{font:13px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;background:#0f1115;color:#d4d4d4;margin:0}
header{position:sticky;top:0;background:#161b22;border-bottom:1px solid #262c36;padding:10px 16px;z-index:2}
header h1{font-size:15px;margin:0;color:#9cdcfe;font-weight:600}
nav{font-size:12px;margin-top:6px}nav a{color:#7ee787;text-decoration:none;margin-right:12px}
section{padding:0 16px 28px}h2{font-size:13px;color:#d2a8ff;margin:22px 0 6px;border-bottom:1px solid #262c36;padding-bottom:4px}
pre{margin:0;white-space:pre-wrap;word-break:break-word}
.k{color:#ff7b72}.s{color:#a5d6ff}.c{color:#8b949e;font-style:italic}.n{color:#79c0ff}.a{color:#d2a8ff}.i{color:#d4d4d4}
`

export interface PreviewFile {
  /** Display name (relative path). */
  name: string
  text: string
}

export interface BuildPreviewOptions {
  title?: string
  /** Where to write the HTML. */
  outputPath: string
  maxFiles?: number
  maxLines?: number
}

/** Render files into one HTML document and write it. */
export async function buildPreview(files: PreviewFile[], options: BuildPreviewOptions): Promise<PreviewReport> {
  const maxFiles = Math.max(1, options.maxFiles ?? 40)
  const maxLines = Math.max(20, options.maxLines ?? 2500)
  if (files.length === 0) {
    throw new DecompileError('E_PREVIEW_EMPTY', 'No .java sources were found to preview.', {
      hint: 'Run mode="decompile" first, or pass previewPath pointing at a directory that contains .java files.',
    })
  }

  const selected = files.slice(0, maxFiles)
  const title = options.title ?? 'Decompiled sources'
  const parts: string[] = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    `<title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>`,
    `<header><h1>${escapeHtml(title)}</h1><nav>`,
    ...selected.map((file, index) => `<a href="#f${index}">${escapeHtml(file.name)}</a>`),
    '</nav></header>',
  ]

  let totalBytes = 0
  let snippet = ''
  for (const [index, file] of selected.entries()) {
    const lines = file.text.split(/\r?\n/)
    const clipped = lines.length > maxLines
    const body = clipped ? lines.slice(0, maxLines).join('\n') : file.text
    totalBytes += body.length
    parts.push(
      `<section id="f${index}"><h2>${escapeHtml(file.name)}${clipped ? ` (first ${maxLines} of ${lines.length} lines)` : ''}</h2><pre>`,
      highlightJava(body),
      '</pre></section>',
    )
    if (index === 0) snippet = lines.slice(0, 24).join('\n')
  }
  parts.push('</body></html>')

  const html = parts.join('\n')
  const target = path.resolve(options.outputPath)
  await ensureDir(path.dirname(target))
  await writeFile(target, html, 'utf8')

  return {
    source: selected.length === 1 ? selected[0]?.name ?? '' : `${selected.length} files`,
    htmlPath: target,
    files: selected.length,
    bytes: totalBytes,
    snippet,
  }
}

export interface CollectOptions {
  maxFiles?: number
}

/** Collect `.java` files under a directory (depth-first, stable order). */
export async function collectJavaFiles(root: string, options: CollectOptions = {}): Promise<PreviewFile[]> {
  const maxFiles = Math.max(1, options.maxFiles ?? 40)
  const out: PreviewFile[] = []
  const walk = async (dir: string): Promise<void> => {
    if (out.length >= maxFiles) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= maxFiles) return
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.name.toLowerCase().endsWith('.java')) {
        try {
          out.push({ name: path.relative(root, full).split(path.sep).join('/'), text: await readFile(full, 'utf8') })
        } catch {
          // Skip unreadable files.
        }
      }
    }
  }
  await walk(root)
  return out
}
