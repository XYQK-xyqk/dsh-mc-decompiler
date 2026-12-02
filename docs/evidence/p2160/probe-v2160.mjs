// Probe: what the hand-written text scanners do today, before any merge.
// Read-only. Run from D:/works: node docs/evidence/p2160/probe-v2160.mjs
import { parseJava } from '../../../lib/toolkit/javasource.js'
import { findMethods } from '../../../lib/forward/branchtests.js'
import { rewriteMixinAnnotationStrings } from '../../../lib/core/rename.js'

const rows = []
function row(name, actual, expected) {
  rows.push({ name, actual, expected, ok: JSON.stringify(actual) === JSON.stringify(expected) })
}

/* ---------------------------------------------------------------- javasource */
// countBraces() runs over the stripped line, so single-line literals are safe.
row(
  'parseJava braceBalance ignores "{" in a one-line literal',
  parseJava('a/A.java', 'package demo;\npublic class A {\n  void m() { String s = "{"; }\n}\n').braceBalance,
  0,
)
row(
  'parseJava braceBalance ignores a brace in a line comment',
  parseJava('a/A.java', 'package demo;\npublic class A { // }\n  int f;\n}\n').braceBalance,
  0,
)
row(
  'parseJava braceBalance ignores a brace in a block comment',
  parseJava('a/A.java', 'package demo;\n/* }\n   } */\npublic class A { int f; }\n').braceBalance,
  0,
)
// A text block spans lines: stripStringsAndComments() sees one line at a time, so
// a brace on the middle line is counted as code.
row(
  'parseJava braceBalance ignores a brace inside a text block',
  parseJava('a/A.java', 'package demo;\npublic class A {\n  String t = """\n  }\n  """;\n}\n').braceBalance,
  0,
)

/* --------------------------------------------------------------- branchtests */
// sliceBody() counts raw braces: a "}" in a literal ends the body early.
const clean = 'public void m(String s) {\n  if (s.equals("fast")) { work(); }\n  if (s.equals("slow")) { more(); }\n}\n'
row('findMethods finds both branches with no literal brace', findMethods(clean).map((m) => m.conditions.length), [2])

const braceInLiteral = 'public void m(String s) {\n  if (s.equals("}")) { work(); }\n  if (s.equals("slow")) { more(); }\n}\n'
row(
  'findMethods finds both branches when a literal holds "}"',
  findMethods(braceInLiteral).map((m) => m.conditions.length),
  [2],
)

const braceInComment = 'public void m(String s) {\n  // a closing brace in a comment: }\n  if (s.equals("slow")) { more(); }\n}\n'
row(
  'findMethods ignores a brace inside a line comment',
  findMethods(braceInComment).map((m) => m.conditions.length),
  [1],
)

/* -------------------------------------------------------------------- rename */
// Two copies of the same lexer live in this file: findClosingParen() and
// annotationKeys(). Both skip literals, so this is duplication, not a defect —
// pinned here so a merge cannot change either answer.
const mixin = [
  '@Inject(method = "m_20_", at = @At("HEAD"))',
  'private void hook() { }',
  '@Inject(method = {"m_20_", "m_6081_"}, at = @At("RETURN"))',
  'private void hook2() { }',
].join('\n')
const members = new Map([
  ['m_20_', 'tick'],
  ['m_6081_', 'canEnchant'],
])
row(
  'rename rewrites both annotation literals',
  rewriteMixinAnnotationStrings(mixin, members, new Map()).replacements,
  3,
)
row(
  'rename survives ")" inside a string',
  rewriteMixinAnnotationStrings(mixin.replace('"HEAD"', '"HE)AD"'), members, new Map()).replacements,
  3,
)
row(
  'rename leaves a literal outside an annotation alone',
  rewriteMixinAnnotationStrings('String key = "m_20_";', members, new Map()).replacements,
  0,
)

/* --------------------------------------------------------------------- print */
let pass = 0
for (const r of rows) {
  const mark = r.ok ? 'ok  ' : 'MISS'
  if (r.ok) pass += 1
  console.log(`${mark} ${r.name}`)
  if (!r.ok) console.log(`       want ${JSON.stringify(r.expected)} got ${JSON.stringify(r.actual)}`)
}
console.log(`\n${pass}/${rows.length} as expected`)