// Probe: the two remaining `sliceBody()` copies count braces on raw text.
// Run from D:/works/dsh-mc-decompiler:  node docs/evidence/p2170/probe-v2170.mjs
import { fileShape } from '../../../lib/bridge/semanticdiff.js'
import { pureMethods } from '../../../lib/bridge/extract-logic.js'

let pass = 0
let fail = 0
function check(label, ok, detail) {
  if (ok) { pass += 1; console.log(`  ok   ${label}`) }
  else { fail += 1; console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`) }
}

// ---------- 1. semanticdiff.fileShape ----------
// Same method, two spellings. A `}` inside a string literal must not end the body,
// so the two shapes must be IDENTICAL.
const clean = `package a;
public class A {
  public boolean isClose(String s) {
    if (s.equals("x")) { return true; }
    return false;
  }
}
`
const hostile = `package a;
public class A {
  public boolean isClose(String s) {
    if (s.equals("}")) { return true; }
    return false;
  }
}
`

console.log('semanticdiff.fileShape')
const shapeClean = fileShape('a/A.java', clean)
const shapeHostile = fileShape('a/A.java', hostile)
const mClean = shapeClean.methods[0]
const mHostile = shapeHostile.methods[0]
check('both parsed one method', shapeClean.methods.length === 1 && shapeHostile.methods.length === 1,
  `${shapeClean.methods.length}/${shapeHostile.methods.length}`)
console.log(`     clean   tokens=${JSON.stringify(mClean?.tokens)}`)
console.log(`     hostile tokens=${JSON.stringify(mHostile?.tokens)}`)
// The literal itself differs on purpose, so the token streams are not expected
// to match; what must match is the *shape* (structure only, literals excluded),
// and the body must reach its end rather than stopping inside the literal.
check('same structure', JSON.stringify(mClean?.structural) === JSON.stringify(mHostile?.structural))
check('body not truncated', mClean?.tokens.length === mHostile?.tokens.length)

// The `// }` spelling: same requirement.
const lineComment = `package a;
public class A {
  public boolean isClose(String s) {
    // } the closing brace of this method is not on this line
    if (s.equals("x")) { return true; }
    return false;
  }
}
`
const shapeComment = fileShape('a/A.java', lineComment)
console.log(`     comment tokens=${JSON.stringify(shapeComment.methods[0]?.tokens)}`)
check('line comment does not truncate',
  JSON.stringify(shapeComment.methods[0]?.tokens) === JSON.stringify(mClean?.tokens))

// ---------- 2. extract-logic.pureMethods ----------
// A body that names a platform type must never be called pure. The `}` inside the
// string literal must not hide the statement that follows it.
const glue = `package a;
public class Glue {
  public int x() {
    String s = "}";
    net.minecraft.core.BlockPos p = null;
    return p.getX();
  }
}
`
console.log('extract-logic.pureMethods')
const pure = pureMethods(glue)
console.log(`     pureMethods=${JSON.stringify(pure)}`)
check('platform-touching method is not pure', !pure.includes('x'))

// Control: with no literal brace the same method is correctly rejected — so the
// harness itself works and the failure above is the truncation, not the regexp.
const glueClean = glue.replace('"}"', '"y"')
const pureClean = pureMethods(glueClean)
console.log(`     control   =${JSON.stringify(pureClean)}`)
check('control: rejected without the literal brace', !pureClean.includes('x'))

console.log(`\n${pass}/${pass + fail} passed`)
if (fail > 0) process.exitCode = 1