/**
 * v2.17.0 — the rest of the hand-written scans move onto `scan.ts`.
 *
 * v2.16.0 made one bracket primitive and moved four modules onto it. It missed
 * the two in `src/bridge/`: `extract-logic.ts` and `semanticdiff.ts` each kept a
 * `sliceBody()` that counted braces **on the raw text**, which is the same bug
 * `branchtests.ts` had just been cured of — a `}` inside a literal or a comment
 * ended the body early. The consequences were worse than a lost method:
 *
 *   - `semantic-diff` reported a one-character literal edit as "the whole body
 *     was deleted", and a newly added `// }` comment made a method vanish.
 *   - `extract-logic` cut the body at the literal, never saw the platform type
 *     below it, and offered the method as a portable candidate.
 *
 * This suite pins the three new primitives (`blockBody`, `braceBalance`,
 * `splitAtTopLevelMatch`), the four call sites that moved onto them, and the
 * licence reader, which is the one caller whose verdicts must not move at all.
 */

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

process.env.MC_WORKSPACE_HOME ??= path.join(tmpdir(), 'mc-workspace-v2170')

async function load(relative) {
  return import(new URL(`../lib/${relative}`, import.meta.url).href)
}

const scan = await load('toolkit/scan.js')
const mask = await load('toolkit/mask.js')
const branchtests = await load('forward/branchtests.js')
const semanticdiff = await load('bridge/semanticdiff.js')
const extractLogic = await load('bridge/extract-logic.js')
const license = await load('audit/license.js')
const checker = await load('author/checker.js')
const targets = await load('author/targets.js')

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

const workDir = await mkdtemp(path.join(tmpdir(), 'v2170-'))
try {
  process.stdout.write('\n[1] blockBody cuts where the brace closes, not where a literal does\n')
  check('a plain body', scan.blockBody('{ x }', 0), ' x ')
  check('a nested body keeps its inner braces', scan.blockBody('{ { a } }', 0), ' { a } ')
  check('a brace inside a literal does not end the body', scan.blockBody('{ s.equals("}") }', 0), ' s.equals("}") ')
  check('a brace inside a line comment does not end the body', scan.blockBody('{ // }\n  return 1\n}', 0), ' // }\n  return 1\n')
  check('an unclosed brace takes the rest of the text', scan.blockBody('{ a', 0), ' a')
  const maskedText = mask.maskSource('{ s.equals("}") }')
  check('blockBodyMasked agrees with blockBody', scan.blockBodyMasked('{ s.equals("}") }', maskedText, 0), scan.blockBody('{ s.equals("}") }', 0))
  const twoMethods = 'void a() { String s = "}"; } void b() { int n = 1; }'
  const twoMasked = mask.maskSource(twoMethods)
  check('one mask serves many pairs', [
    scan.blockBodyMasked(twoMethods, twoMasked, twoMethods.indexOf('{')),
    scan.blockBodyMasked(twoMethods, twoMasked, twoMethods.lastIndexOf('{')),
  ], [' String s = "}"; ', ' int n = 1; '])

  process.stdout.write('\n[2] braceBalance answers both questions in one pass\n')
  check('a balanced file', scan.braceBalance('{ { } }'), { unmatchedClose: -1, delta: 0 })
  check('leftover openers', scan.braceBalance('{ {').delta, 2)
  check('a stray closer is reported by offset', scan.braceBalance('} {').unmatchedClose, 0)
  check('a stray closer and a leftover opener at once', scan.braceBalance('} {'), { unmatchedClose: 0, delta: 0 })
  check('a brace inside a literal is not counted', scan.braceBalance('{ s.equals("}") }'), { unmatchedClose: -1, delta: 0 })
  check('a brace inside a comment is not counted', scan.braceBalance('// }\n{').delta, 1)
  check('braceDelta still answers the count alone', scan.braceDelta('} {'), 0)

  process.stdout.write('\n[3] one splitting loop, two separator shapes\n')
  check('a literal comma', scan.splitAtTopLevel('a, b, c', ','), ['a', ' b', ' c'])
  check('a comma inside parens is kept', scan.splitAtTopLevel('a(x, y), b', ','), ['a(x, y)', ' b'])
  check('a pattern separator', scan.splitAtTopLevelMatch('MIT OR Apache-2.0', /\s+OR\s+/i), ['MIT', 'Apache-2.0'])
  check('a pattern inside parens is kept', scan.splitAtTopLevelMatch('MIT OR (A OR B)', /\s+OR\s+/i), ['MIT', '(A OR B)'])
  check('a pattern inside a literal is kept', scan.splitAtTopLevelMatch('"MIT OR X" AND Y', /\s+OR\s+/i), ['"MIT OR X" AND Y'])
  check('a stray closer stops the split', scan.splitAtTopLevelMatch('MIT) OR GPL-2.0', /\s+OR\s+/i), ['MIT) OR GPL-2.0'])
  check('the same rule holds for a string separator', scan.splitAtTopLevel('MIT) OR GPL-2.0', ' OR '), ['MIT) OR GPL-2.0'])
  const globalSeparator = /\s+OR\s+/gi
  check('a global pattern is not mutated by the call', scan.splitAtTopLevelMatch('A OR B OR C', globalSeparator), ['A', 'B', 'C'])
  check('the same global pattern twice gives the same answer', scan.splitAtTopLevelMatch('A OR B OR C', globalSeparator), ['A', 'B', 'C'])

  process.stdout.write('\n[4] branch-tests reads the whole body\n')
  const branchSource = `package demo;

public class Guard {
    public boolean check(String s, int n) {
        if (s.equals("}")) {
            return n > 5;
        }
        return false;
    }
}
`
  const branchMethods = branchtests.findMethods(branchSource)
  check('the method survives its own literal', branchMethods.map((method) => method.name), ['check'])
  check('both conditions are derived', branchMethods[0] === undefined ? [] : branchMethods[0].conditions.map((condition) => condition.param).sort(), ['n', 's'])

  process.stdout.write('\n[5] semantic-diff compares shapes, not truncated bodies\n')
  const methodSource = (literal) => `public class A {
    public boolean f(String s) {
        if (s.equals("${literal}")) {
            return true;
        }
        return false;
    }
}
`
  const clean = semanticdiff.fileShape('demo/A.java', methodSource('x')).methods[0]
  const hostile = semanticdiff.fileShape('demo/A.java', methodSource('}')).methods[0]
  assert(clean !== undefined && hostile !== undefined, 'both versions parsed one method')
  check('the same structure despite the different literal', hostile.structural, clean.structural)
  check('the body is not cut at the literal', hostile.tokens.length, clean.tokens.length)
  const commented = semanticdiff.fileShape('demo/A.java', methodSource('x').replace('if (s.equals', '// } } }\n        if (s.equals')).methods[0]
  check('a comment does not shorten the body', commented.tokens, clean.tokens)
  check('a comment-only edit is identical', semanticdiff.classify(clean, commented), 'identical')

  process.stdout.write('\n[6] extract-logic stops offering a platform-touching method\n')
  const glueSource = `package demo;

public class Glue {
    public void touchesPlatform(String s) {
        String brace = "}";
        net.minecraft.core.BlockPos pos = new net.minecraft.core.BlockPos(0, 64, 0);
        use(pos, brace);
    }

    public int add(int a, int b) {
        return a + b;
    }
}
`
  const pure = extractLogic.pureMethods(glueSource)
  check('the control method is still offered', pure.includes('add'), true)
  check('the platform-touching method is not', pure.includes('touchesPlatform'), false)

  process.stdout.write('\n[7] the licence reader keeps every verdict it had\n')
  const dual = license.classifyDeclaration('(MIT OR Apache-2.0)')
  check('outer parens are stripped', dual.label, 'MIT OR Apache-2.0')
  check('a dual licence stays permissive', dual.copyleft, 'none')
  check('double parens are stripped', license.classifyDeclaration('((MIT))').label, 'MIT')
  check('a stray paren is not read as a permissive arm', license.classifyDeclaration('MIT) OR GPL-2.0').copyleft, 'strong')
  check('a platform type in a clause still wins', license.classifyDeclaration('MIT OR (Apache-2.0 AND GPL-2.0-only)').copyleft, 'none')

  process.stdout.write('\n[8] the project checker points at the offending line\n')
  const target = targets.resolveTarget('neoforge', '1.21.1')
  const projectWith = async (name, body) => {
    const root = path.join(workDir, name)
    const dir = path.join(root, 'src/main/java/com/example/stray')
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'Stray.java'), body, 'utf8')
    return root
  }
  const strayRoot = await projectWith('stray', 'package com.example.stray;\n\npublic class Stray {\n    public void run() {\n    }\n}\n}\n')
  const strayReport = await checker.checkProject(strayRoot, target)
  const strayFindings = strayReport.findings.filter((finding) => finding.code === 'BRACE_BALANCE')
  check('a stray closer is reported once', strayFindings.length, 1)
  check('on the line that holds it', strayFindings[0]?.line, 7)
  assert(/no opener/.test(strayFindings[0]?.message ?? ''), 'the message names the missing opener')

  const openRoot = await projectWith('open', 'package com.example.stray;\n\npublic class Stray {\n    public void run() {\n}\n')
  const openReport = await checker.checkProject(openRoot, target)
  const openFinding = openReport.findings.filter((finding) => finding.code === 'BRACE_BALANCE')
  check('an unclosed block is reported once', openFinding.length, 1)
  assert(/never closed/.test(openFinding[0]?.message ?? ''), `the message counts the open blocks — got ${openFinding[0]?.message}`)
  assert(/1 block/.test(openFinding[0]?.message ?? ''), 'exactly one block is left open')

  await rm(workDir, { recursive: true, force: true })
  process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
  if (failed > 0) process.exitCode = 1
} catch (error) {
  await rm(workDir, { recursive: true, force: true })
  process.stdout.write(`\n0 passed, 1 failed\n${String(error)}\n`)
  process.exitCode = 1
}