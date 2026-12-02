/**
 * Turn the harvest into two committed artifacts:
 *
 *   test/fixtures/parser/corpus.jsonl    the inputs the API suites really use
 *   test/fixtures/parser/baseline.json   what the v2.11.0 reader produces for them
 *
 * Records are deduplicated by their sources, and the id is derived from a hash
 * of that same key, so re-running the harvest does not reshuffle the corpus.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

// The harvest itself was a one-off dump and is not kept; pass its path.
//   node docs/evidence/p2120/build-corpus.mjs <harvest.jsonl>
const harvestPath = process.argv[2]
if (!harvestPath) {
  console.error('usage: node docs/evidence/p2120/build-corpus.mjs <harvest.jsonl>')
  console.error('the harvest dump itself was not kept in the repository.')
  process.exit(2)
}
const source = await readFile(harvestPath, 'utf8')
const outDir = 'test/fixtures/parser'

const seen = new Map()
for (const line of source.split('\n')) {
  if (line.trim() === '') continue
  const record = JSON.parse(line)
  // Order is part of the behaviour: the reader walks the list it is given, and
  // the report lists types in that order. Keep the order, key on the sorted one.
  const sources = record.sources.map((s) => ({ relative: s.relative, language: s.language, text: s.text }))
  // A source set is the key: the same files read in the same language.
  const key = JSON.stringify(sources.map((s) => [s.relative, s.language, s.text]))
  const id = createHash('sha256').update(key).digest('hex').slice(0, 12)
  if (!seen.has(id)) seen.set(id, { id, sources, types: record.types })
}

const ids = [...seen.keys()].sort()
await mkdir(outDir, { recursive: true })

const corpus = ids.map((id) => JSON.stringify(seen.get(id))).join('\n') + '\n'
const baseline = JSON.stringify(
  Object.fromEntries(ids.map((id) => [id, seen.get(id).types])),
  null,
  0,
)

await writeFile(`${outDir}/corpus.jsonl`, corpus, 'utf8')
await writeFile(`${outDir}/baseline.json`, baseline + '\n', 'utf8')

const memberCount = [...seen.values()].reduce(
  (total, r) => total + r.types.reduce((n, t) => n + t.members.length, 0),
  0,
)
const typeCount = [...seen.values()].reduce((total, r) => total + r.types.length, 0)
console.log(`${ids.length} distinct source sets, ${typeCount} types, ${memberCount} members`)
console.log(`${corpus.length} bytes corpus, ${baseline.length} bytes baseline`)