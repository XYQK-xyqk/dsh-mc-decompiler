/**
 * v1.12.0 — the `typealias` a file reaches through an `import`.
 *
 * Until 1.11.0 an alias was only followed when it lived in the file or in the same
 * package, so `import demo.types.RegistryRef` left `RegistryRef<Block>` standing and
 * an equivalent rename across packages read as a breaking change. This suite pins the
 * resolution order Kotlin itself uses — own file, own package, explicit import, then a
 * single `.*` — and the guards that keep it honest: no import means no resolution, two
 * star imports offering the name stay unresolved, and a real argument change still breaks.
 *
 * Every project tree here is written by this suite from plain strings; no
 * third-party source is copied and nothing is redistributed.
 */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : libRoot + path.sep).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v1120-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const forwardSchema = await load('forward/schema.js')
const forwardRun = await load('forward/run.js')
const apisurface = await load('forward/engineering/apisurface.js')
const shared = await load('forward/engineering/shared.js')

const forwardArgs = (raw) => forwardSchema.parseForwardArgs({ ...raw }, { cwd: base, enabled: true, engineering: true })

let passed = 0
let failed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    process.stdout.write('  ok   ' + name + '\n')
  } catch (error) {
    failed += 1
    process.stdout.write('  FAIL ' + name + ' — ' + (error && error.message ? error.message : String(error)) + '\n')
  }
}

let projectCounter = 0

async function project(relative, files) {
  const root = path.join(base, relative)
  await mkdir(root, { recursive: true })
  for (const [name, text] of Object.entries(files)) {
    const target = path.join(root, name)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, text, 'utf8')
  }
  return root
}

const GRADLE = 'mod_id=demo\nmod_version=1.0.0\n'
const lines = (...rows) => rows.join('\n')

/** The surface read from a whole project tree of Kotlin sources. */
async function surfaceOf(files) {
  projectCounter += 1
  const root = await project('surface-' + String(projectCounter), { 'gradle.properties': GRADLE, ...files })
  const sources = await shared.projectSources(root, 100, undefined)
  return apisurface.extractApi(sources)
}

function typeOf(types, fqn) {
  const found = types.find((type) => type.fqn === fqn)
  assert(found !== undefined, 'type ' + fqn + ' was not read (read: ' + types.map((type) => type.fqn).join(', ') + ')')
  return found
}

function memberOf(types, fqn, name) {
  const type = typeOf(types, fqn)
  const found = type.members.find((entry) => entry.name === name)
  assert(found !== undefined, 'member ' + fqn + '.' + name + ' was not read (read: ' + type.members.map((entry) => entry.name).join(', ') + ')')
  return found
}

/** api-compat and semver between two written project trees. */
async function compat(older, current) {
  projectCounter += 1
  const suffix = String(projectCounter)
  const oldRoot = await project('cmp-' + suffix + '-old', { 'gradle.properties': GRADLE, ...older })
  const newRoot = await project('cmp-' + suffix + '-new', { 'gradle.properties': GRADLE, ...current })
  const report = await forwardRun.runForward(forwardArgs({ mode: 'api-compat', root: newRoot, compareTarget: oldRoot, write: false }))
  const semver = await forwardRun.runForward(forwardArgs({ mode: 'semver', root: newRoot, compareTarget: oldRoot, write: false }))
  const rows = (report.data.tables ?? []).find((table) => table.title === 'Breaking changes')?.rows ?? []
  return { report, semver, rows, breaking: Number(report.data.breaking ?? 0), next: semver.data.next, bump: semver.data.bump }
}

const typesFile = (pkg, body) => ({ ['src/main/kotlin/' + pkg.replace(/\./g, '/') + '/Types.kt']: lines('package ' + pkg, '', body, '') })
const apiKt = (body, pkg = 'demo.api', imports = []) => ({
  ['src/main/kotlin/' + pkg.replace(/\./g, '/') + '/Api.kt']: lines('package ' + pkg, '', ...imports.flatMap((entry) => (entry === '' ? [''] : ['import ' + entry])), ...body, ''),
})

// ---------------------------------------------------------------------------
// 1. what a name means: the resolution order Kotlin uses
// ---------------------------------------------------------------------------

await check('an alias in the same file is followed', async () => {
  const types = await surfaceOf(apiKt(['typealias RegistryRef<T> = RegistryObject<T>', '', 'class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}']))
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryObject<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('an alias in the same package is followed without an import', async () => {
  const types = await surfaceOf({ ...typesFile('demo.api', 'typealias RegistryRef<T> = RegistryObject<T>'), ...apiKt(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}']) })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryObject<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('a file alias wins over a same-package one', async () => {
  const types = await surfaceOf({
    ...typesFile('demo.api', 'typealias RegistryRef<T> = FromPackage<T>'),
    ...apiKt(['typealias RegistryRef<T> = FromFile<T>', '', 'class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}']),
  })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'FromFile<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('an explicit import is followed', async () => {
  const types = await surfaceOf({ ...typesFile('demo.types', 'typealias RegistryRef<T> = RegistryObject<T>'), ...apiKt(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], 'demo.api', ['demo.types.RegistryRef']) })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryObject<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('a star import is followed when only one package offers the name', async () => {
  const types = await surfaceOf({ ...typesFile('demo.types', 'typealias Blob = ByteArray'), ...apiKt(['class Api {', '    fun blob(): Blob = TODO()', '}'], 'demo.api', ['demo.types.*']) })
  assert(memberOf(types, 'demo.api.Api', 'blob').type === 'ByteArray', 'type is ' + memberOf(types, 'demo.api.Api', 'blob').type)
})

await check('a renamed import binds the new name', async () => {
  const types = await surfaceOf({ ...typesFile('demo.types', 'typealias RegistryRef<T> = RegistryObject<T>'), ...apiKt(['class Api {', '    fun get(): Ref<Block> = TODO()', '}'], 'demo.api', ['demo.types.RegistryRef as Ref']) })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryObject<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('a renamed import does not also bind the original name', async () => {
  const types = await surfaceOf({ ...typesFile('demo.types', 'typealias RegistryRef<T> = RegistryObject<T>'), ...apiKt(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], 'demo.api', ['demo.types.RegistryRef as Ref']) })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryRef<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('without an import the alias stays unresolved', async () => {
  const types = await surfaceOf({ ...typesFile('demo.types', 'typealias RegistryRef<T> = RegistryObject<T>'), ...apiKt(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], 'demo.api') })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryRef<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('an explicit import wins over a star import', async () => {
  const types = await surfaceOf({
    ...typesFile('demo.types', 'typealias RegistryRef<T> = FromStar<T>'),
    ...typesFile('demo.other', 'typealias RegistryRef<T> = FromImport<T>'),
    ...apiKt(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], 'demo.api', ['demo.other.RegistryRef', 'demo.types.*']),
  })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'FromImport<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('two star imports offering the name stay unresolved', async () => {
  const types = await surfaceOf({
    ...typesFile('demo.types', 'typealias RegistryRef<T> = FromA<T>'),
    ...typesFile('demo.other', 'typealias RegistryRef<T> = FromB<T>'),
    ...apiKt(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], 'demo.api', ['demo.types.*', 'demo.other.*']),
  })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryRef<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('an alias chain inside the declaring package follows from a third package', async () => {
  const types = await surfaceOf({
    ...typesFile('demo.types', lines('typealias Names<T> = List<T>', 'typealias RegistryRef<T> = Names<T>')),
    ...apiKt(['class Api {', '    fun get(): RegistryRef<String> = TODO()', '}'], 'demo.api', ['demo.types.RegistryRef']),
  })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'List<String>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

await check('an alias used as a parameter is followed too', async () => {
  const types = await surfaceOf({ ...typesFile('demo.types', 'typealias RegistryRef<T> = RegistryObject<T>'), ...apiKt(['class Api {', '    fun put(value: RegistryRef<Block>) {}', '}'], 'demo.api', ['demo.types.RegistryRef']) })
  assert(memberOf(types, 'demo.api.Api', 'put').params.join(',') === 'RegistryObject<Block>', 'params are ' + memberOf(types, 'demo.api.Api', 'put').params.join(','))
})

await check('a star import of one package does not leak into another package', async () => {
  const types = await surfaceOf({
    ...typesFile('demo.types', 'typealias RegistryRef<T> = RegistryObject<T>'),
    ...apiKt(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], 'demo.api', ['demo.types.*']),
    ...apiKt(['class Other {', '    fun get(): RegistryRef<Block> = TODO()', '}'], 'demo.web'),
  })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryObject<Block>', 'the importing file resolved to ' + memberOf(types, 'demo.api.Api', 'get').type)
  assert(memberOf(types, 'demo.web.Other', 'get').type === 'RegistryRef<Block>', 'the other file resolved to ' + memberOf(types, 'demo.web.Other', 'get').type)
})

await check('an import written inside a comment does not count', async () => {
  const types = await surfaceOf({ ...typesFile('demo.types', 'typealias RegistryRef<T> = RegistryObject<T>'), ...apiKt(['// import demo.types.RegistryRef', 'class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], 'demo.api') })
  assert(memberOf(types, 'demo.api.Api', 'get').type === 'RegistryRef<Block>', 'type is ' + memberOf(types, 'demo.api.Api', 'get').type)
})

// ---------------------------------------------------------------------------
// 2. what a caller sees: the comparison
// ---------------------------------------------------------------------------

const javaApi = (body) => ({ 'src/main/java/demo/api/Api.java': lines('package demo.api;', '', 'public class Api {', body, '}') })
const kotlinApi = (body, imports = []) => apiKt(body, 'demo.api', imports)
const registryTypes = typesFile('demo.types', 'typealias RegistryRef<T> = RegistryObject<T>')

await check('an imported alias between languages is not breaking', async () => {
  const result = await compat(javaApi('    public RegistryObject<Block> get() { return null; }'), { ...registryTypes, ...kotlinApi(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], ['demo.types.RegistryRef']) })
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.bump === 'patch', 'bump is ' + String(result.bump))
})

await check('moving an alias to another package is not breaking', async () => {
  const result = await compat(
    { ...typesFile('demo.types', 'typealias RegistryRef<T> = RegistryObject<T>'), ...kotlinApi(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], ['demo.types.RegistryRef']) },
    { ...typesFile('demo.shared', 'typealias RegistryRef<T> = RegistryObject<T>'), ...kotlinApi(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], ['demo.shared.RegistryRef']) },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

await check('a renamed import between languages is not breaking', async () => {
  const result = await compat(javaApi('    public RegistryObject<Block> get() { return null; }'), { ...registryTypes, ...kotlinApi(['class Api {', '    fun get(): Ref<Block> = TODO()', '}'], ['demo.types.RegistryRef as Ref']) })
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

await check('a star import between languages is not breaking', async () => {
  const result = await compat(javaApi('    public RegistryObject<Block> get() { return null; }'), { ...registryTypes, ...kotlinApi(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], ['demo.types.*']) })
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

await check('a real argument change through an imported alias still breaks', async () => {
  const result = await compat(
    { ...registryTypes, ...kotlinApi(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], ['demo.types.RegistryRef']) },
    { ...registryTypes, ...kotlinApi(['class Api {', '    fun get(): RegistryRef<Item> = TODO()', '}'], ['demo.types.RegistryRef']) },
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
  assert(result.bump === 'major', 'bump is ' + String(result.bump))
  assert(result.rows.join(' ').includes('RegistryObject<Block>'), 'the row does not name the old type: ' + result.rows.join(' | '))
  assert(result.rows.join(' ').includes('RegistryObject<Item>'), 'the row does not name the new type: ' + result.rows.join(' | '))
})

await check('a removed member behind an imported alias is still reported', async () => {
  const result = await compat(
    { ...registryTypes, ...kotlinApi(['class Api {', '    fun gone(): RegistryRef<Block> = TODO()', '}'], ['demo.types.RegistryRef']) },
    { ...registryTypes, ...kotlinApi(['class Api {', '}'], ['demo.types.RegistryRef']) },
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking))
  assert(result.rows.join(' ').includes('removed'), 'the row does not say removed: ' + result.rows.join(' | '))
})

await check('a new member behind an imported alias is not breaking', async () => {
  const result = await compat(
    { ...registryTypes, ...kotlinApi(['class Api {', '}'], ['demo.types.RegistryRef']) },
    { ...registryTypes, ...kotlinApi(['class Api {', '    fun added(): RegistryRef<Block> = TODO()', '}'], ['demo.types.RegistryRef']) },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

await check('an unresolved alias on both sides is not breaking', async () => {
  const result = await compat(
    { ...registryTypes, ...kotlinApi(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}']) },
    { ...registryTypes, ...kotlinApi(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}']) },
  )
  assert(result.breaking === 0, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

await check('a star-import ambiguity is reported rather than guessed', async () => {
  const result = await compat(
    javaApi('    public RegistryObject<Block> get() { return null; }'),
    {
      ...typesFile('demo.types', 'typealias RegistryRef<T> = RegistryObject<T>'),
      ...typesFile('demo.other', 'typealias RegistryRef<T> = OtherRef<T>'),
      ...kotlinApi(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], ['demo.types.*', 'demo.other.*']),
    },
  )
  assert(result.breaking === 1, 'breaking is ' + String(result.breaking) + ' rows: ' + result.rows.join(' | '))
})

// ---------------------------------------------------------------------------
// 3. the contract states the new rule
// ---------------------------------------------------------------------------

await check('the boundary mentions the import', async () => {
  const { FORWARD_DESCRIPTION } = await load('forward/index.js')
  const description = String(FORWARD_DESCRIPTION)
  assert(description.includes('import'), 'the boundary does not mention imports: ' + description.slice(0, 200))
})

await check('the api-compat notes state where aliases are looked up', async () => {
  const result = await compat({ ...registryTypes, ...kotlinApi(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], ['demo.types.RegistryRef']) }, { ...registryTypes, ...kotlinApi(['class Api {', '    fun get(): RegistryRef<Block> = TODO()', '}'], ['demo.types.RegistryRef']) })
  const notes = (result.report.notes ?? []).join(' ')
  assert(notes.includes('import'), 'notes are ' + notes)
})

process.stdout.write('\n' + String(passed) + ' passed, ' + String(failed) + ' failed\n')
if (failed > 0) process.exit(1)
