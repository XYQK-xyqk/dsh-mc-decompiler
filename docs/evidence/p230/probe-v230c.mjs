import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..', '..', '..')
const libUrl = pathToFileURL(path.join(repo, 'lib') + path.sep).href
const a = await import(new URL('forward/engineering/apisurface.js', libUrl).href)
const show = (t) => `${t.padEnd(14)} canonical(box=true)=${String(a.canonicalType(t, true)).padEnd(10)} canonical(default)=${a.canonicalType(t)} comparable=${a.comparableType(a.canonicalType(t, true))}`
for (const t of ['Int', 'Int?', 'int', 'Integer', 'Boolean', 'Boolean?', 'String', 'String?', 'Meter', 'Meter?', 'Unit']) {
  console.log(show(t))
}
console.log('\ndiffer:')
const d = (x, y) => a.typesDiffer(x, y)
for (const [x, y] of [['Int?', 'Int'], ['Int?', 'int'], ['Boolean?', 'Boolean'], ['Int?', 'Integer'], ['String?', 'String'], ['Unit', 'void'], ['Int?', 'Integer?']]) {
  console.log(`  ${x.padEnd(12)} vs ${y.padEnd(12)} -> ${d(x, y)}`)
}
