/**
 * Verify the decompiler jars in `vendor/` against `vendor/manifest.json`.
 *
 * Run with `npm run vendor-check` (or `node scripts/check-vendor.mjs`). It never
 * downloads anything: a jar that does not match, or that is not listed, is
 * reported so an accidental swap is visible before it changes an output.
 *
 * Exit codes: 0 all listed jars match · 1 a jar is missing or mismatched.
 */

import { createHash } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const vendorDir = path.join(pluginRoot, 'vendor')
const manifestPath = path.join(vendorDir, 'manifest.json')
const asJson = process.argv.includes('--json')

async function sha256Of(filePath) {
  const buffer = await readFile(filePath)
  return createHash('sha256').update(buffer).digest('hex')
}

async function main() {
  let manifest
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  } catch (error) {
    const message = `Cannot read ${path.relative(pluginRoot, manifestPath)}: ${error.code ?? error.message}`
    if (asJson) process.stdout.write(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`)
    else process.stderr.write(`${message}\n`)
    return 1
  }
  const listed = Array.isArray(manifest.jars) ? manifest.jars : []
  const present = (await readdir(vendorDir).catch(() => []))
    .filter((name) => name.toLowerCase().endsWith('.jar'))
    .sort()

  const results = []
  for (const entry of listed) {
    const filePath = path.join(vendorDir, entry.file)
    const info = await stat(filePath).catch(() => undefined)
    if (info === undefined) {
      results.push({ file: entry.file, status: 'missing', version: entry.version })
      continue
    }
    const digest = await sha256Of(filePath)
    const digestOk = typeof entry.sha256 !== 'string' || entry.sha256.toLowerCase() === digest
    const sizeOk = typeof entry.bytes !== 'number' || entry.bytes === info.size
    results.push({
      file: entry.file,
      status: digestOk && sizeOk ? 'ok' : 'mismatch',
      version: entry.version,
      bytes: info.size,
      expectedBytes: entry.bytes,
      sha256: digest,
      expectedSha256: entry.sha256,
    })
  }

  const known = new Set(listed.map((entry) => entry.file))
  const unlisted = present.filter((name) => !known.has(name))

  const bad = results.filter((result) => result.status !== 'ok')
  const ok = bad.length === 0

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ok, results, unlisted, manifestVersion: manifest.version }, null, 2)}\n`)
  } else {
    for (const result of results) {
      const size = result.bytes === undefined ? '' : ` (${result.bytes} bytes)`
      process.stdout.write(`  ${result.status === 'ok' ? 'ok       ' : result.status.padEnd(9)}${result.file} ${result.version ?? ''}${size}\n`)
      if (result.status === 'mismatch') {
        if (result.expectedSha256 !== undefined && result.expectedSha256 !== result.sha256) {
          process.stdout.write(`            sha256 ${result.sha256}\n            wanted ${result.expectedSha256}\n`)
        }
        if (result.expectedBytes !== undefined && result.expectedBytes !== result.bytes) {
          process.stdout.write(`            size ${result.bytes}, wanted ${result.expectedBytes}\n`)
        }
      }
    }
    for (const name of unlisted) process.stdout.write(`  unlisted ${name} (not in the manifest; add it or delete it)\n`)
    process.stdout.write(ok ? '\nvendor/ matches the manifest.\n' : `\n${bad.length} jar(s) need attention.\n`)
  }
  return ok ? 0 : 1
}

process.exitCode = await main()