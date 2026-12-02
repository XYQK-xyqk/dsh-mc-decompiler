/**
 * v2.22.0 — the class reader records which methods the compiler wrote for the
 * class, so a record's `equals`, `hashCode` and `toString` stop reading as
 * members the author declared.
 *
 * v2.20.0 gave a record its component accessors on the source side, which left
 * the jar side three members ahead: the trio above. Dropping them by name would
 * be wrong — an author may write any of the three, and `Pr` in this suite does
 * write `toString`. So the reader follows the bootstrap method instead: a
 * record's generated trio each compile to `invokedynamic` against
 * `java.lang.runtime.ObjectMethods.bootstrap`, and a hand-written override does
 * not.
 *
 * Everything here is a class file this file writes byte by byte, so the suite
 * needs no JDK and no third-party jar.
 */

import os from 'node:os'
import path from 'node:path'
import { mkdtemp } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libRoot = process.env.DSH_MC_LIB === undefined
  ? path.join(here, '..', 'lib')
  : path.resolve(process.env.DSH_MC_LIB)
const libUrl = pathToFileURL(libRoot.endsWith(path.sep) ? libRoot : `${libRoot}${path.sep}`).href
const load = (relative) => import(new URL(relative, libUrl).href)

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v2220-'))
process.env.MC_WORKSPACE_HOME = path.join(base, 'home')

const classfile = await load('core/classfile.js')
const apisurface = await load('forward/engineering/apisurface.js')
const zipper = await load('core/zipper.js')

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

/* --------------------------------------------------- class file byte builder */

const u1 = (value) => Buffer.from([value & 0xff])
const u2 = (value) => {
  const buffer = Buffer.alloc(2)
  buffer.writeUInt16BE(value & 0xffff)
  return buffer
}
const u4 = (value) => {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32BE(value >>> 0)
  return buffer
}
const i4 = (value) => {
  const buffer = Buffer.alloc(4)
  buffer.writeInt32BE(value)
  return buffer
}

class Pool {
  constructor() {
    this.entries = []
    this.next = 1
    this.utf8s = new Map()
    this.classes = new Map()
    this.pairs = new Map()
  }

  push(buffer) {
    this.entries.push(buffer)
    this.next += 1
    return this.next - 1
  }

  utf8(text) {
    const known = this.utf8s.get(text)
    if (known !== undefined) return known
    const index = this.push(Buffer.concat([u1(1), u2(Buffer.byteLength(text)), Buffer.from(text, 'utf8')]))
    this.utf8s.set(text, index)
    return index
  }

  classRef(name) {
    const known = this.classes.get(name)
    if (known !== undefined) return known
    const index = this.push(Buffer.concat([u1(7), u2(this.utf8(name))]))
    this.classes.set(name, index)
    return index
  }

  nameAndType(name, descriptor) {
    const key = `${name}\u0000${descriptor}`
    const known = this.pairs.get(key)
    if (known !== undefined) return known
    const index = this.push(Buffer.concat([u1(12), u2(this.utf8(name)), u2(this.utf8(descriptor))]))
    this.pairs.set(key, index)
    return index
  }

  methodRef(owner, name, descriptor) {
    return this.push(Buffer.concat([u1(10), u2(this.classRef(owner)), u2(this.nameAndType(name, descriptor))]))
  }

  methodHandle(kind, reference) {
    return this.push(Buffer.concat([u1(15), u1(kind), u2(reference)]))
  }

  invokeDynamic(bootstrap, name, descriptor) {
    return this.push(Buffer.concat([u1(18), u2(bootstrap), u2(this.nameAndType(name, descriptor))]))
  }

  toBuffer() {
    return Buffer.concat([u2(this.next), ...this.entries])
  }
}

const BOOTSTRAP_DESCRIPTOR =
  '(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/TypeDescriptor;' +
  'Ljava/lang/Class;Ljava/lang/String;[Ljava/lang/invoke/MethodHandle;)Ljava/lang/Object;'

function codeAttribute(nameIndex, code) {
  return Buffer.concat([
    u2(nameIndex),
    u4(12 + code.length),
    u2(4), // max_stack — generous, nothing executes this
    u2(4), // max_locals
    u4(code.length),
    code,
    u2(0), // exception table
    u2(0), // nested attributes
  ])
}

function methodEntry(access, nameIndex, descriptorIndex, attributes) {
  return Buffer.concat([u2(access), u2(nameIndex), u2(descriptorIndex), u2(attributes.length), ...attributes])
}

/** `aload_0; invokedynamic <constant>, 0; areturn` */
const indyBody = (constant) => Buffer.concat([u1(0x2a), u1(0xba), u2(constant), u2(0), u1(0xb0)])

/** `iconst_0; ireturn` — a hand-written body with no indy at all. */
const plainIntBody = Buffer.concat([u1(0x03), u1(0xac)])

/**
 * The same code, but with a `tableswitch` in front of the `invokedynamic`: the
 * switch pads to a four-byte boundary and carries a jump table, and a decoder
 * that walks bytes one at a time would read jump offsets as opcodes.
 */
function tableSwitchBody(constant) {
  const parts = [u1(0x1b)] // iload_1, so the switch has a selector
  const padding = (4 - ((1 + 1) % 4)) % 4
  const body = [
    u1(0xaa),
    Buffer.alloc(padding),
    i4(0), // default
    i4(0), // low
    i4(1), // high
    i4(0), // jump table[0]
    i4(0), // jump table[1]
  ]
  parts.push(Buffer.concat(body))
  parts.push(indyBody(constant))
  return Buffer.concat(parts)
}

/** The same, with `lookupswitch`: default, a pair count, then that many pairs. */
function lookupSwitchBody(constant) {
  const parts = [u1(0x1b)]
  const padding = (4 - ((1 + 1) % 4)) % 4
  parts.push(
    Buffer.concat([
      u1(0xab),
      Buffer.alloc(padding),
      i4(0), // default
      i4(2), // npairs
      i4(0), i4(0),
      i4(1), i4(0),
    ]),
  )
  parts.push(indyBody(constant))
  return Buffer.concat(parts)
}

/**
 * Build one class.
 *
 * `objectMethods: false` points the bootstrap handle at a different class, which
 * is the case that must not be recognised: an invokedynamic exists, but it is
 * not the record trio.
 */
function buildClass({
  internalName = 'demo/Sample',
  superName = 'java/lang/Object',
  access = 0x0021, // public super
  methods = [],
  bootstrap = true,
  objectMethods = true,
} = {}) {
  const pool = new Pool()
  const thisClass = pool.classRef(internalName)
  const superClass = pool.classRef(superName)

  const handle = bootstrap
    ? pool.methodHandle(
        6, // REF_invokeStatic
        objectMethods
          ? pool.methodRef('java/lang/runtime/ObjectMethods', 'bootstrap', BOOTSTRAP_DESCRIPTOR)
          : pool.methodRef('java/lang/invoke/StringConcatFactory', 'makeConcat', BOOTSTRAP_DESCRIPTOR),
      )
    : -1

  const planned = methods.map((method) => {
    const nameIndex = pool.utf8(method.name)
    const descriptorIndex = pool.utf8(method.descriptor)
    const constant =
      method.body === undefined
        ? -1
        : pool.invokeDynamic(0, method.name, method.descriptor)
    return { ...method, nameIndex, descriptorIndex, constant }
  })

  const codeName = pool.utf8('Code')
  const entries = planned.map((method) => {
    const attributes = []
    if (method.body !== undefined) {
      const code = method.body(method.constant)
      attributes.push(codeAttribute(codeName, code))
    }
    return methodEntry(0x0001, method.nameIndex, method.descriptorIndex, attributes)
  })

  const classAttributes = []
  if (bootstrap) {
    classAttributes.push(
      Buffer.concat([
        u2(pool.utf8('BootstrapMethods')),
        u4(4),
        u2(1), // one bootstrap method
        u2(handle),
        u2(0), // no static arguments
      ]),
    )
  }

  return Buffer.concat([
    u4(0xcafebabe),
    u2(0),
    u2(61),
    pool.toBuffer(),
    u2(access),
    u2(thisClass),
    u2(superClass),
    u2(0), // interfaces
    u2(0), // fields
    u2(entries.length),
    ...entries,
    u2(classAttributes.length),
    ...classAttributes,
  ])
}

const parse = (options) => classfile.parseClassFile(buildClass(options))

/* ------------------------------------------------------------------- checks */

process.stdout.write('\n[1] the reader names the methods the compiler wrote\n')
check(
  'a body that calls ObjectMethods.bootstrap is recorded',
  parse({ methods: [{ name: 'toString', descriptor: '()Ljava/lang/String;', body: indyBody }] })
    .compilerGenerated,
  ['toString'],
)
check(
  'a hand-written body is not',
  parse({ methods: [{ name: 'equals', descriptor: '(Ljava/lang/Object;)Z', body: () => plainIntBody }] })
    .compilerGenerated,
  [],
)
check(
  'and the two are told apart inside one class',
  parse({
    methods: [
      { name: 'hashCode', descriptor: '()I', body: indyBody },
      { name: 'equals', descriptor: '(Ljava/lang/Object;)Z', body: () => plainIntBody },
      { name: 'label', descriptor: '()Ljava/lang/String;', body: indyBody },
    ],
  }).compilerGenerated,
  ['hashCode', 'label'],
)
check(
  'a class with no bootstrap method table records nothing',
  parse({
    bootstrap: false,
    methods: [{ name: 'toString', descriptor: '()Ljava/lang/String;', body: indyBody }],
  }).compilerGenerated,
  [],
)
check(
  'a bootstrap that is not ObjectMethods is not enough',
  parse({
    objectMethods: false,
    methods: [{ name: 'toString', descriptor: '()Ljava/lang/String;', body: indyBody }],
  }).compilerGenerated,
  [],
)

process.stdout.write('\n[2] the generated methods are still read, just labelled\n')
const labelled = parse({
  methods: [
    { name: 'toString', descriptor: '()Ljava/lang/String;', body: indyBody },
    { name: 'label', descriptor: '()Ljava/lang/String;', body: indyBody },
  ],
})
check(
  'the reader keeps every method in `methods`',
  labelled.methods.map((method) => method.name),
  ['toString', 'label'],
)
check(
  '`compilerGenerated` is a plain string list',
  Array.isArray(labelled.compilerGenerated) && typeof labelled.compilerGenerated[0] === 'string',
  true,
)
check('the version fields still come through', labelled.majorVersion, 61)

process.stdout.write('\n[3] a switch in front of the indy does not derail the decoder\n')
check(
  'tableswitch pads and skips its jump table',
  parse({ methods: [{ name: 'toString', descriptor: '()Ljava/lang/String;', body: tableSwitchBody }] })
    .compilerGenerated,
  ['toString'],
)
check(
  'lookupswitch pads and skips its pairs',
  parse({ methods: [{ name: 'toString', descriptor: '()Ljava/lang/String;', body: lookupSwitchBody }] })
    .compilerGenerated,
  ['toString'],
)
check(
  'a method with no code attribute at all is harmless',
  parse({
    methods: [
      { name: 'toString', descriptor: '()Ljava/lang/String;', body: indyBody },
      { name: 'abstractLike', descriptor: '()V' },
    ],
  }).compilerGenerated,
  ['toString'],
)

process.stdout.write('\n[4] the jar surface stops inventing the trio\n')
const recordJar = path.join(base, 'records.jar')
await zipper.writeZip(recordJar, [
  {
    name: 'demo/Rec.class',
    data: buildClass({
      internalName: 'demo/Rec',
      superName: 'java/lang/Record',
      access: 0x0031, // public final super
      methods: [
        { name: 'toString', descriptor: '()Ljava/lang/String;', body: indyBody },
        { name: 'hashCode', descriptor: '()I', body: indyBody },
        { name: 'equals', descriptor: '(Ljava/lang/Object;)Z', body: indyBody },
        { name: 'label', descriptor: '()Ljava/lang/String;', body: () => Buffer.concat([u1(0x2a), u1(0xb0)]) },
      ],
    }),
  },
])
const jarTypes = await apisurface.extractJarSurface(recordJar)
const record = jarTypes.find((type) => type.name === 'Rec')
check('the jar reads as a record, not a plain class', record?.kind, 'record')
check(
  'the generated trio is not a member',
  record?.members.map((member) => `${member.name}(${member.params.join(',')}):${member.type}`),
  ['label():String'],
)

process.stdout.write('\n[5] a source record still reports its components\n')
const fromSource = apisurface.extractApi([
  {
    relative: 'src/main/java/demo/Pt.java',
    language: 'java',
    text: 'package demo;\npublic record Pt(int x, int y) { }\n',
  },
])
check(
  'the accessors are members on the source side',
  fromSource.find((type) => type.name === 'Pt')?.members.map((member) => member.name),
  ['x', 'y'],
)

process.stdout.write(`\n${passed} passed, ${failed} failed\n`)
process.exit(failed === 0 ? 0 : 1)