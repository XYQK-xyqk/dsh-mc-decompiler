/**
 * v2.9.0 probe — where do the three new exceptions land today?
 *
 * Read-only. Prints, for each declaration, what the audit currently says about
 * family / tier / label / exception and what verdict it hands back against an
 * MIT bundle. Nothing is written, no third-party jar is opened.
 *
 * The three exceptions in question are the "output" family rather than the
 * "linking" family the audit models now:
 *
 *   GCC-exception-3.1     GPL-3.0 + runtime library exception: linking against
 *                         libgcc does not make your code a derivative work.
 *   Autoconf-exception-3.0 GPL-3.0 + Autoconf: the generated `configure` script
 *                         may be distributed under any licence.
 *   Bison-exception-2.2   GPL + Bison: the parser Bison generates carries no
 *                         restriction from Bison's own licence.
 *
 * The interesting part is not only the tier: today's reason text says the
 * exception "covers linking", which is the wrong sentence for a generated-output
 * exception. The probe prints the reason so that wording is visible too.
 */

import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = path.resolve(here, '..', '..', '..', 'lib')
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const license = await import(new URL('audit/license.js', libUrl).href)

const M = (declaration) => license.classifyDeclaration(declaration)
const against = (declaration, main = 'MIT') => license.compatibility(M(main), M(declaration))

const CASES = [
  // the three new exceptions, on the licence they are written for
  'GPL-3.0-only WITH GCC-exception-3.1',
  'GPL-3.0 WITH GCC-exception-3.1',
  'GPL-3.0-only WITH Autoconf-exception-3.0',
  'GPL-3.0 WITH Autoconf-exception-3.0',
  'GPL-3.0-only WITH Bison-exception-2.2',
  'GPL-2.0-only WITH Bison-exception-2.2',
  // the spelling the task used, without the version
  'GPL-3.0-only WITH Bison-exception',
  // case and the prose form
  'gpl-3.0 with gcc-exception-3.1',
  'GPL-3.0 with GCC Runtime Library Exception',
  // the ones already modelled, as a control
  'GPL-2.0 WITH Classpath-exception-2.0',
  'Apache-2.0 WITH LLVM-exception',
  // a licence the exception was not written for
  'MIT WITH GCC-exception-3.1',
  // inside a conjunction
  'MIT AND GPL-3.0 WITH GCC-exception-3.1',
]

const pad = (text, width) => (text + ' '.repeat(width)).slice(0, width)

process.stdout.write('\n§0  what the audit claims, per declaration\n\n')
process.stdout.write(
  pad('#', 3) + pad('declaration', 42) + pad('family', 12) + pad('tier', 15) +
  pad('exception', 24) + pad('relaxed', 9) + 'verdict\n',
)
process.stdout.write('-'.repeat(126) + '\n')

const rows = []
CASES.forEach((declaration, index) => {
  const got = M(declaration)
  const verdict = against(declaration)
  rows.push({ declaration, got, verdict })
  process.stdout.write(
    pad(String(index + 1), 3) +
    pad(declaration, 42) +
    pad(String(got.license), 12) +
    pad(String(got.copyleft), 15) +
    pad(String(got.exception), 24) +
    pad(String(got.exceptionRelaxed), 9) +
    verdict.verdict + '\n',
  )
})

process.stdout.write('\n§1  the labels, and whether the licence name survived\n\n')
for (const row of rows) {
  process.stdout.write('  ' + pad(row.declaration, 42) + '→ ' + row.got.label + '\n')
}

process.stdout.write('\n§2  the reason text against an MIT bundle\n\n')
for (const row of rows) {
  if (row.verdict.verdict === 'ok' && row.declaration.startsWith('GPL')) continue
  process.stdout.write('  ' + row.declaration + '\n      ' + row.verdict.verdict + ': ' + row.verdict.reason + '\n')
}

process.stdout.write('\n§3  which sentences the current code can produce\n\n')
const sentences = new Set()
for (const row of rows) sentences.add(row.verdict.reason)
for (const sentence of sentences) {
  const shape = sentence
    .replace(/"[^"]*"/g, '"…"')
    .replace(/`[^`]*`/g, '`…`')
    .replace(/\$\{[^}]*\}/g, '…')
  process.stdout.write('  - ' + shape + '\n')
}

process.stdout.write('\n§4  does a generated-output exception read as "covers linking"?\n\n')
const generated = ['GCC-exception-3.1', 'Autoconf-exception-3.0', 'Bison-exception-2.2']
for (const name of generated) {
  const sentence = rows
    .filter((row) => row.declaration.includes(name))
    .map((row) => row.verdict.reason)
  const saysLinking = sentence.some((text) => /covers linking/i.test(text))
  process.stdout.write('  ' + pad(name, 24) + (saysLinking ? 'the reason says "covers linking"' : 'no linking sentence (the exception is not applied)') + '\n')
}

process.stdout.write('\n§5  the exception table as it stands\n\n')
const table = license.EXCEPTIONS === undefined ? undefined : license.EXCEPTIONS
if (table === undefined) {
  process.stdout.write('  EXCEPTIONS is not exported; the three rules live in the module only.\n')
} else {
  for (const entry of table) {
    process.stdout.write('  ' + entry.pattern + '  →  ' + entry.rule.label + ' / ' + entry.rule.tier + '\n')
  }
}
process.stdout.write('\n')