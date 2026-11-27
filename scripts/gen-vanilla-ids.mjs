#!/usr/bin/env node
/**
 * Write a vanilla id snapshot for `mc_mod_forward` mode `recipe-audit`.
 *
 * Why a snapshot: the audit can check ids in your own namespace against the
 * `register("...")` calls it reads, but `minecraft:` ids live in the client jar
 * that the plugin deliberately never downloads. This script distils the ids out
 * of a jar you already have, once, into a JSON file you pass back as
 * `vanillaIdsPath`.
 *
 * What it reads out of the jar — entry names and three kinds of small JSON only:
 *   - `assets/minecraft/lang/en_us.json`  → `item.minecraft.*`, `block.minecraft.*`,
 *     `entity.minecraft.*`, `enchantment.minecraft.*`, `effect.minecraft.*`
 *   - `data/minecraft/tags/{item,block}/**` → tag ids from the entry names
 *   - `data/minecraft/recipes?/*.json`      → the `type` values they use
 * It does not decompile, extract or redistribute anything: the output holds bare
 * ids, no code and no assets. Keep the jar's own licence in mind all the same —
 * this reads metadata from a copy you own.
 *
 * Usage:
 *   npm run build                                              # imports lib/
 *   node scripts/gen-vanilla-ids.mjs <client.jar> [out.json]
 *
 * Without `out.json` the snapshot lands next to the jar as
 * `<jar-name>.vanilla-ids.json`.
 */
import { writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const libRoot = join(here, '..', 'lib')
const libUrl = (relative) => pathToFileURL(join(libRoot, relative)).href

async function loadLib(relative) {
  try {
    return await import(libUrl(relative))
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') {
      process.stderr.write('lib/ is not built; run `npm run build` first.\n')
      process.exit(2)
    }
    throw error
  }
}

const jarPath = process.argv[2]
if (jarPath === undefined) {
  process.stderr.write('usage: node scripts/gen-vanilla-ids.mjs <client.jar> [out.json]\n')
  process.exit(2)
}

const { ZipArchive } = await loadLib('core/zip.js')
const { snapshotFromJar, snapshotFileFrom, describeCoverage } = await loadLib('forward/vanilla-ids.js')

const absoluteJar = resolve(jarPath)
const archive = await ZipArchive.open(absoluteJar)
try {
  const label = `${basename(absoluteJar)} (${archive.entries.length} entries)`
  const loaded = await snapshotFromJar(archive, label)
  if (loaded.ok === false) {
    process.stderr.write(`no snapshot written: ${loaded.reason}\n`)
    process.exit(1)
  }
  const file = snapshotFileFrom(loaded.snapshot)
  const outPath = process.argv[3] === undefined
    ? join(dirname(absoluteJar), `${basename(absoluteJar)}.vanilla-ids.json`)
    : resolve(process.argv[3])
  await writeFile(outPath, `${JSON.stringify(file, null, 2)}\n`)
  const counts = loaded.snapshot.kinds.map((kind) => `${kind}=${loaded.snapshot.ids.get(kind)?.size ?? 0}`).join(' ')
  process.stdout.write(`${outPath}\n  ${describeCoverage(loaded.snapshot)}${file.version === undefined ? '' : ` from Minecraft ${file.version}`} · ${counts}\n`)
} finally {
  await archive.close()
}
