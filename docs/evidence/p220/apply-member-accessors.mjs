// One-off experiment for the v2.2.0 explosion-radius measurement: it patched the
// reader in place so the accessor model could be run against every suite before
// the change was committed. The anchors below belong to the v2.1.0 source, so on
// today's tree it exits with "markers not found" — that is the expected result,
// not a break. The measurement it produced is in MEASURED.md.
import { readFileSync, writeFileSync } from 'node:fs'
const p = 'src/forward/engineering/apisurface.ts'
const src = readFileSync(p, 'utf8')
const start = src.indexOf("    if (receiver === '') {")
const end = src.indexOf('    // An extension property has no backing field:')
if (start < 0 || end < 0) {
  console.error('markers not found: this patch targets the v2.1.0 reader, not the current source.')
  process.exit(2)
}
const replacement = `    const isJvmField = modifiers.includes('const') || annotationNames(annotations).includes('JvmField')
    if (receiver === '' && isJvmField) {
      const constant = modifiers.includes('const') && initializer !== undefined ? constantLiteral(rawInitializer) : undefined
      return [
        {
          kind: 'field',
          name: signature.name,
          params: [],
          type,
          visibility,
          modifiers,
          line: index + 1,
          text: \`\${visibility} val \${signature.name}\${type === '' ? '' : \`: \${type}\`}\`,
          jvmStatic: true,
          value: constant === '' ? undefined : constant,
        },
      ]
    }
    if (receiver === '') {
      const memberNames = accessorNames(signature.name)
      const memberGetter = jvmNameOf(annotations, 'get') ?? memberNames.getter
      const memberSetter = jvmNameOf(annotations, 'set') ?? memberNames.setter
      const getterMember: ApiMember = {
        kind: 'method',
        name: memberGetter,
        params: [],
        type,
        visibility,
        modifiers,
        line: index + 1,
        text: \`\${visibility} fun \${memberGetter}()\${type === '' ? '' : \`: \${type}\`}\`,
      }
      if (keyword === 'val') return [getterMember]
      return [
        getterMember,
        {
          kind: 'method',
          name: memberSetter,
          params: [type],
          type: 'void',
          visibility,
          modifiers,
          line: index + 1,
          text: \`\${visibility} fun \${memberSetter}(\${type})\`,
        },
      ]
    }
`
writeFileSync(p, src.slice(0, start) + replacement + src.slice(end), 'utf8')
console.log('patched', start, '->', end)
