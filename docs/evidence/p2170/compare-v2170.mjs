// Before/after probe for v2.17.0: prints the numbers the changelog quotes.
// Run from D:/works/dsh-mc-decompiler:  node docs/evidence/p2170/compare-v2170.mjs
const scan = await import('../../../lib/toolkit/scan.js')
const license = await import('../../../lib/audit/license.js')

console.log('scan exports:', ['blockBody', 'blockBodyMasked', 'braceBalance', 'splitAtTopLevelMatch']
  .map((name) => `${name}=${typeof scan[name]}`).join(' '))

const cases = ['(MIT OR Apache-2.0)', 'MIT OR (Apache-2.0 AND GPL-2.0-only)', 'MIT) OR GPL-2.0', '(MIT OR Apache-2.0']
for (const text of cases) {
  const result = license.classifyDeclaration(text)
  console.log(`licence ${JSON.stringify(text)} -> family=${result.family} copyleft=${result.copyleft} label=${JSON.stringify(result.label)}`)
}