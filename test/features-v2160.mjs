/**
 * v2.16.0 — one bracket primitive.
 *
 * Four modules each carried their own loop over brackets, and each one disagreed
 * with the others about what a bracket is: `branchtests.ts` counted raw text and
 * lost any method whose body held a `}` inside a literal, `rename.ts` skipped
 * comments and quotes twice in one file, `mixin-analysis.ts` walked parentheses
 * to split an argument list, and `javasource.ts` counted braces per line.
 *
 * `src/toolkit/scan.ts` is the one answer now: mask first, then count. This
 * suite pins the primitive and the four call sites that moved onto it.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
process.env.MC_WORKSPACE_HOME ??= path.join(tmpdir(), 'mc-workspace-v2160')

async function load(relative) {
  return import(new URL(`../lib/${relative}`, import.meta.url).href)
}

const scan = await load('toolkit/scan.js')
const branchtests = await load('forward/branchtests.js')
const javasource = await load('toolkit/javasource.js')
const rename = await load('core/rename.js')
const mixin = await load('core/mixin-analysis.js')

let passed = 0
let failed = 0

function assert(condition, message) {
  if (condition) {
    passed += 1
    process.stdout.write(`  ok   ${message}\n`)
    return
  }
  failed += 1
  process.stdout.write(`  FAIL ${message}\n`)
}

function check(message, actual, expected) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${message} — got ${JSON.stringify(actual)}`)
}

const workDir = await mkdtemp(path.join(tmpdir(), 'v2160-'))
try {
  void here

  process.stdout.write('\n[1] the primitive\n')
  check('matchingIndex finds the close of a paren', scan.matchingIndex('f(a, b)', 1), 6)
  check('matchingIndex finds the close of a bracket', scan.matchingIndex('a[0] + b[1]', 1), 3)
  check('matchingIndex finds the close of a brace', scan.matchingIndex('{ x }', 0), 4)
  check('matchingIndex skips a close inside a literal', scan.matchingIndex('f(")")', 1), 5)
  check('matchingIndex skips a close inside a comment', scan.matchingIndex('f(/* ) */ 1)', 1), 11)
  check('matchingIndex reports an unclosed bracket', scan.matchingIndex('f(', 1), -1)
  check('matchingIndex rejects a non-bracket', scan.matchingIndex('f(a)', 0), -1)
  check('braceDelta counts a plain body', scan.braceDelta('{ { } }'), 0)
  check('braceDelta ignores a brace in a literal', scan.braceDelta('{ String s = "{"; }'), 0)
  check('braceDelta ignores a brace in a comment', scan.braceDelta('{ // }\n}'), 0)
  check('splitAtTopLevel splits on a top-level comma', scan.splitAtTopLevel('a, b, c', ','), ['a', ' b', ' c'])
  check('splitAtTopLevel keeps a comma inside parens', scan.splitAtTopLevel('a(x, y), b', ','), ['a(x, y)', ' b'])
  check('splitAtTopLevel keeps a comma inside a literal', scan.splitAtTopLevel('"a,b", c', ','), ['"a,b"', ' c'])

  process.stdout.write('\n[2] branch-tests keeps a method whose body holds a brace\n')
  const clean = 'public void m(String s) {\n  if (s.equals("fast")) { a(); }\n  if (s.equals("slow")) { b(); }\n}\n'
  check('two branches, nothing unusual', branchtests.findMethods(clean).map((entry) => entry.conditions.length), [2])
  const literalBrace = 'public void m(String s) {\n  if (s.equals("}")) { a(); }\n  if (s.equals("slow")) { b(); }\n}\n'
  check(
    'a "}" inside a literal no longer cuts the body',
    branchtests.findMethods(literalBrace).map((entry) => entry.conditions.length),
    [2],
  )
  const commentBrace = 'public void m(String s) {\n  // a closing brace here used to end the body: }\n  if (s.equals("slow")) { b(); }\n}\n'
  check(
    'a "}" inside a comment no longer cuts the body',
    branchtests.findMethods(commentBrace).map((entry) => entry.conditions.length),
    [1],
  )

  process.stdout.write('\n[3] the java outline still counts the same braces\n')
  const java = 'package demo;\npublic class A {\n  void m() { String s = "{"; }\n}\n'
  check('braceBalance of a balanced class', javasource.parseJava('a/A.java', java).braceBalance, 0)
  check(
    'braceBalance of a class that never closes',
    javasource.parseJava('a/A.java', 'package demo;\npublic class A {\n  int f;\n').braceBalance,
    1,
  )
  check('the old per-line stripper is still the oracle tests compare against', javasource.stripStringsAndComments('a "b" c'), 'a     c')

  process.stdout.write('\n[4] rename walks three lexers, not four\n')
  const members = new Map([
    ['m_20_', 'tick'],
    ['m_6081_', 'canEnchant'],
  ])
  const mixinSource = [
    '@Inject(method = "m_20_", at = @At("HEAD"))',
    'private void hook() { }',
    '@Inject(method = {"m_20_", "m_6081_"}, at = @At("RETURN"))',
    'private void hook2() { }',
  ].join('\n')
  check('every annotation literal is rewritten', rename.rewriteMixinAnnotationStrings(mixinSource, members, new Map()).replacements, 3)
  check(
    'a ")" inside a literal does not end the argument list',
    rename.rewriteMixinAnnotationStrings(mixinSource.replace('"HEAD"', '"HE)AD"'), members, new Map()).replacements,
    3,
  )
  check(
    'a literal outside an annotation is left alone',
    rename.rewriteMixinAnnotationStrings('String key = "m_20_";', members, new Map()).replacements,
    0,
  )
  check(
    'a "=" inside a literal is not read as a key',
    rename.rewriteMixinAnnotationStrings('@Inject(method = "m_20_", at = @At("a=b"))', members, new Map()).replacements,
    1,
  )

  process.stdout.write('\n[5] a flattened @At is split on its own commas only\n')
  const at = mixin.parseAt('@At(INVOKE, Lfoo/Bar;baz(II)V, ordinal=2)')
  check('parseAt reads the point', at.point, 'INVOKE')
  check('parseAt reads the target', at.target, 'Lfoo/Bar;baz(II)V')
  check('parseAt reads the ordinal', at.ordinal, '2')

  await rm(workDir, { recursive: true, force: true })
  process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exitCode = 1
} catch (error) {
  await rm(workDir, { recursive: true, force: true })
  process.stdout.write(`\n0 passed, 1 failed\n${String(error)}\n`)
  process.exitCode = 1
}