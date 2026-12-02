import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..', '..', '..')
const libUrl = pathToFileURL(path.join(repo, 'lib') + path.sep).href
const load = (r) => import(new URL(r, libUrl).href)
const apisurface = await load('forward/engineering/apisurface.js')
const base = await mkdtemp(path.join(os.tmpdir(), 'probe-b-'))

async function surfaceOf(text) {
  const root = path.join(base, 'p')
  await mkdir(path.join(root, 'src/main/kotlin/demo'), { recursive: true })
  const file = path.join(root, 'src/main/kotlin/demo/X.kt')
  await writeFile(file, text, 'utf8')
  return apisurface.extractApi([{ relative: 'src/main/kotlin/demo/X.kt', text, language: 'kotlin' }])
}

const KOTLIN = `package demo

@JvmInline value class Meter(val value: Int)
@JvmInline value class Maybe(val value: Int?)
@JvmInline value class Named(val text: String)
@JvmInline value class Wrapped<T>(val value: T)
class Wide<T>(val item: T)
class Holder<T>(val item: T)
class Api {
    fun takeMeter(m: Meter) {}
    fun takeMaybe(m: Maybe) {}
    fun takeNamed(n: Named) {}
    fun takeWrapped(w: Wrapped<String>) {}
    fun retMeter(): Meter = Meter(1)
    fun retMaybe(): Maybe = Maybe(null)
    val propMeter: Meter = Meter(1)
    val propMaybe: Maybe = Maybe(null)
}
`
const types = await surfaceOf(KOTLIN)
const vc = apisurface.valueClassUnderlyings(types)
console.log('value class table:', [...vc.entries()].map(([k, v]) => k + '=>' + v).join('  '))
const d = (a, b) => apisurface.typesDiffer(a, b, vc)
const rows = [
  ['Meter vs int', d('Meter', 'int'), false],
  ['Maybe vs Integer', d('Maybe', 'Integer'), false],
  ['Maybe vs int', d('Maybe', 'int'), true],
  ['Maybe? vs Maybe', d('Maybe?', 'Maybe'), false],
  ['Named vs String', d('Named', 'String'), false],
  ['Wrapped<String> vs Object', d('Wrapped<String>', 'Object'), true],
  ['Wrapped<String> vs String', d('Wrapped<String>', 'String'), true],
  ['Wide<Meter> vs Wide<Meter>', d('Wide<Meter>', 'Wide<Meter>'), false],
  ['Wide<Meter> vs Wide<Int>', d('Wide<Meter>', 'Wide<Int>'), true],
]
console.log('\nmatrix:')
let bad = 0
for (const [label, got, expect] of rows) {
  const ok = String(got) === String(expect)
  if (!ok) bad += 1
  console.log(`  ${ok ? '  ' : '! '}${label.padEnd(34)} ${got}${ok ? '' : '   (expect ' + expect + ')'}`)
}
console.log('\nmismatches:', bad)
