/**
 * v2.6.0 probe — how the licence policy reads dual, classpath-exception and
 * non-commercial declarations. Read-only: it imports lib/ and prints a table.
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const libRoot = path.resolve('D:/works/dsh-mc-decompiler/lib') + path.sep
const load = (relative) => import(new URL(relative, pathToFileURL(libRoot).href).href)
const license = await load('audit/license.js')

const DECLARATIONS = [
  ['MIT', 'plain permissive'],
  ['MIT OR Apache-2.0', 'dual, both permissive'],
  ['Apache-2.0 OR MIT', 'dual, apache first'],
  ['MIT/Apache-2.0', 'dual written with a slash, no spaces'],
  ['(MIT OR GPL-3.0)', 'dual with parentheses, one strong arm'],
  ['GPL-2.0 OR MIT', 'dual, strong first'],
  ['GPL-2.0 OR GPL-3.0', 'dual, both strong'],
  ['GPL-3.0', 'plain strong'],
  ['GPL-2.0 with Classpath Exception', 'gpl plus the linking exception'],
  ['GPLv2+CE', 'the short form'],
  ['CC-BY-NC-4.0', 'non-commercial creative commons'],
  ['CC BY-NC-SA 4.0', 'non-commercial with spaces'],
  ['All Rights Reserved', 'proprietary'],
]

const TEXTS = [
  ['GNU GENERAL PUBLIC LICENSE Version 2, June 1991\n... the GNU Classpath Exception ...', 'gpl body mentioning the classpath exception'],
  ['Creative Commons Attribution-NonCommercial 4.0 International Public License', 'cc by-nc legal code'],
]

const pad = (text, width) => String(text).padEnd(width)
process.stdout.write(pad('declared', 40) + pad('family', 12) + pad('label', 34) + pad('copyleft', 15) + 'verdict inside MIT\n')
process.stdout.write('-'.repeat(120) + '\n')
const main = license.classifyDeclaration('MIT')
for (const [raw, note] of DECLARATIONS) {
  const got = license.classifyDeclaration(raw)
  const verdict = license.compatibility(main, got)
  process.stdout.write(pad(raw, 40) + pad(got.license, 12) + pad(got.label, 34) + pad(got.copyleft, 15) + `${verdict.verdict} — ${verdict.reason}\n`)
  if (note !== undefined && got.arms !== undefined) process.stdout.write(`${' '.repeat(40)}arms: ${got.arms.join(' < ')}\n`)
}
process.stdout.write('\nlicence file bodies:\n')
for (const [text, note] of TEXTS) {
  const family = license.classifyText(text)
  process.stdout.write(`  ${pad(note, 46)} -> ${family ?? '(unrecognised)'}\n`)
}
