#!/usr/bin/env node
/**
 * v4.2.2 — clean JARs with unused or low-usage shaded-library decoder helpers
 * must not trigger `STRINGS_ENCRYPTED` or the `string-encryption` pipeline layer.
 *
 * Mirrors the Cloth Config 15.0.166 false positive (shaded SnakeYAML
 * `Base64Coder.decodeString` with 0 call sites and `UriEncoder.decode` with 2
 * call sites) while confirming real decryptors and strong crypto markers still
 * fire.
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { runStrings } from '../lib/audit/modes-core.js'
import { analyzePipeline, runObfuscationPipeline } from '../lib/audit/pipeline.js'
import { closeScan, scanJar } from '../lib/audit/scan.js'
import { writeZip } from '../lib/core/zipper.js'

const base = await mkdtemp(path.join(tmpdir(), 'dsh-v422-str-'))

let passed = 0
let failed = 0

async function check(name, body) {
  try {
    await body()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name} — ${error instanceof Error ? error.message : String(error)}`)
  }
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

class Pool {
  constructor() {
    this.entries = []
    this.next = 1
    this.utf8s = new Map()
    this.classes = new Map()
    this.nameAndTypes = new Map()
    this.methodRefs = new Map()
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
    const key = `${name}:${descriptor}`
    const known = this.nameAndTypes.get(key)
    if (known !== undefined) return known
    const index = this.push(Buffer.concat([u1(12), u2(this.utf8(name)), u2(this.utf8(descriptor))]))
    this.nameAndTypes.set(key, index)
    return index
  }

  methodRef(owner, name, descriptor) {
    const key = `${owner}.${name}:${descriptor}`
    const known = this.methodRefs.get(key)
    if (known !== undefined) return known
    const index = this.push(Buffer.concat([u1(10), u2(this.classRef(owner)), u2(this.nameAndType(name, descriptor))]))
    this.methodRefs.set(key, index)
    return index
  }

  toBuffer() {
    return Buffer.concat([u2(this.next), ...this.entries])
  }
}

const ACC_PUBLIC = 0x0001
const ACC_STATIC = 0x0008
const STRING_DESC = '(Ljava/lang/String;)Ljava/lang/String;'

function codeAttribute(pool, bytecode, maxStack = 2, maxLocals = 1) {
  const code = Buffer.from(bytecode)
  const attr = Buffer.concat([
    u2(maxStack),
    u2(maxLocals),
    u4(code.length),
    code,
    u2(0), // exception_table_length
    u2(0), // attributes_count
  ])
  return Buffer.concat([u2(pool.utf8('Code')), u4(attr.length), attr])
}

function buildClass({ internalName, methods = [], classRefs = [], sourceFile = 'Demo.java' }) {
  const pool = new Pool()
  const thisClass = pool.classRef(internalName)
  const superClass = pool.classRef('java/lang/Object')
  for (const ref of classRefs) pool.classRef(ref)

  const methodBuffers = methods.map((m) => {
    const nameIdx = pool.utf8(m.name)
    const descIdx = pool.utf8(m.descriptor)
    const bytecode = []
    if (m.calls && m.calls.length > 0) {
      for (const call of m.calls) {
        const refIdx = pool.methodRef(call.owner, call.name, call.descriptor)
        // aconst_null; invokestatic #refIdx; pop
        bytecode.push(0x01, 0xb8, (refIdx >> 8) & 0xff, refIdx & 0xff, 0x57)
      }
      bytecode.push(0xb1) // return
    } else if (m.descriptor === STRING_DESC) {
      bytecode.push(0x2a, 0xb0) // aload_0; areturn
    } else {
      bytecode.push(0xb1) // return
    }
    const attr = codeAttribute(pool, bytecode)
    return Buffer.concat([u2(m.access), u2(nameIdx), u2(descIdx), u2(1), attr])
  })

  const attrs = []
  if (sourceFile !== undefined) {
    const sf = pool.utf8(sourceFile)
    attrs.push(Buffer.concat([u2(pool.utf8('SourceFile')), u4(2), u2(sf)]))
  }

  return Buffer.concat([
    u4(0xcafebabe),
    u2(0),
    u2(61),
    pool.toBuffer(),
    u2(ACC_PUBLIC | 0x0020),
    u2(thisClass),
    u2(superClass),
    u2(0), // interfaces
    u2(0), // fields
    u2(methodBuffers.length),
    ...methodBuffers,
    u2(attrs.length),
    ...attrs,
  ])
}

async function writeTestJar(fileName, entries) {
  const jarPath = path.join(base, fileName)
  await writeZip(jarPath, entries)
  return jarPath
}

async function withScan(jarPath, body) {
  const scan = await scanJar(jarPath)
  try {
    await body(scan)
  } finally {
    await closeScan(scan)
  }
}

const dummyArgs = { minStringLength: 6 }

try {
  await check('shaded SnakeYAML helpers (0 and 2 call sites) do not trigger STRINGS_ENCRYPTED or pipeline layer', async () => {
    const jarPath = await writeTestJar('cloth-like.jar', [
      {
        name: 'com/example/mod/shadowed/org/yaml/snakeyaml/external/biz/base64Coder/Base64Coder.class',
        data: buildClass({
          internalName: 'com/example/mod/shadowed/org/yaml/snakeyaml/external/biz/base64Coder/Base64Coder',
          methods: [{ access: ACC_PUBLIC | ACC_STATIC, name: 'decodeString', descriptor: STRING_DESC }],
        }),
      },
      {
        name: 'com/example/mod/shadowed/org/yaml/snakeyaml/util/UriEncoder.class',
        data: buildClass({
          internalName: 'com/example/mod/shadowed/org/yaml/snakeyaml/util/UriEncoder',
          methods: [{ access: ACC_PUBLIC | ACC_STATIC, name: 'decode', descriptor: STRING_DESC }],
        }),
      },
      {
        name: 'com/example/mod/ConfigLoader.class',
        data: buildClass({
          internalName: 'com/example/mod/ConfigLoader',
          methods: [
            {
              access: ACC_PUBLIC | ACC_STATIC,
              name: 'load',
              descriptor: '()V',
              calls: [
                { owner: 'com/example/mod/shadowed/org/yaml/snakeyaml/util/UriEncoder', name: 'decode', descriptor: STRING_DESC },
                { owner: 'com/example/mod/shadowed/org/yaml/snakeyaml/util/UriEncoder', name: 'decode', descriptor: STRING_DESC },
              ],
            },
          ],
        }),
      },
    ])

    await withScan(jarPath, async (scan) => {
      const stringsReport = runStrings(scan, dummyArgs)
      assert.equal(stringsReport.data.verdict, 'plaintext')
      assert.ok(!stringsReport.findings.some((f) => f.code === 'STRINGS_ENCRYPTED'), 'unexpected STRINGS_ENCRYPTED warning')
      assert.ok(stringsReport.findings.some((f) => f.code === 'STRINGS_DECRYPTOR_SUPPRESSED'), 'expected STRINGS_DECRYPTOR_SUPPRESSED info')
      const decFindings = stringsReport.findings.filter((f) => f.code === 'STRING_DECRYPTOR')
      assert.equal(decFindings.length, 2, 'STRING_DECRYPTOR info entries should remain auditable')
      assert.ok(decFindings.some((f) => f.message.includes('[unused]')))
      assert.ok(decFindings.some((f) => f.message.includes('[shaded library]')))

      const pipe = analyzePipeline(scan)
      assert.ok(!pipe.layers.some((l) => l.id === 'string-encryption'), 'unexpected string-encryption pipeline layer')
      assert.ok(pipe.difficulty < 20, `expected light difficulty < 20, got ${pipe.difficulty}`)
      const pipeReport = runObfuscationPipeline(scan, dummyArgs)
      assert.ok(!pipeReport.findings.some((f) => f.code === 'PIPELINE_STRING_ENCRYPTION'))
    })
  })

  await check('unused non-shaded decoder helper (0 call sites) does not trigger STRINGS_ENCRYPTED or pipeline layer', async () => {
    const jarPath = await writeTestJar('unused-helper.jar', [
      {
        name: 'com/example/mod/Helper.class',
        data: buildClass({
          internalName: 'com/example/mod/Helper',
          methods: [{ access: ACC_PUBLIC | ACC_STATIC, name: 'decode', descriptor: STRING_DESC }],
        }),
      },
    ])

    await withScan(jarPath, async (scan) => {
      const stringsReport = runStrings(scan, dummyArgs)
      assert.equal(stringsReport.data.verdict, 'plaintext')
      assert.ok(!stringsReport.findings.some((f) => f.code === 'STRINGS_ENCRYPTED'))
      assert.ok(stringsReport.findings.some((f) => f.code === 'STRING_DECRYPTOR' && f.message.includes('[unused]')))

      const pipe = analyzePipeline(scan)
      assert.ok(!pipe.layers.some((l) => l.id === 'string-encryption'))
    })
  })

  await check('active non-shaded decryptor (3 call sites) still triggers string-encryption', async () => {
    const jarPath = await writeTestJar('real-decryptor.jar', [
      {
        name: 'com/example/mod/CipherUtil.class',
        data: buildClass({
          internalName: 'com/example/mod/CipherUtil',
          methods: [{ access: ACC_PUBLIC | ACC_STATIC, name: 'decrypt', descriptor: STRING_DESC }],
        }),
      },
      {
        name: 'com/example/mod/Main.class',
        data: buildClass({
          internalName: 'com/example/mod/Main',
          methods: [
            {
              access: ACC_PUBLIC | ACC_STATIC,
              name: 'init',
              descriptor: '()V',
              calls: [
                { owner: 'com/example/mod/CipherUtil', name: 'decrypt', descriptor: STRING_DESC },
                { owner: 'com/example/mod/CipherUtil', name: 'decrypt', descriptor: STRING_DESC },
                { owner: 'com/example/mod/CipherUtil', name: 'decrypt', descriptor: STRING_DESC },
              ],
            },
          ],
        }),
      },
    ])

    await withScan(jarPath, async (scan) => {
      const stringsReport = runStrings(scan, dummyArgs)
      assert.equal(stringsReport.data.verdict, 'string-encryption')
      assert.ok(stringsReport.findings.some((f) => f.code === 'STRINGS_ENCRYPTED'))

      const pipe = analyzePipeline(scan)
      assert.ok(pipe.layers.some((l) => l.id === 'string-encryption'))
    })
  })

  await check('strong crypto markers still trigger strong-encryption even inside a shaded package', async () => {
    const jarPath = await writeTestJar('strong-shaded.jar', [
      {
        name: 'com/example/mod/shadowed/crypto/Box.class',
        data: buildClass({
          internalName: 'com/example/mod/shadowed/crypto/Box',
          classRefs: ['javax/crypto/Cipher'],
          methods: [{ access: ACC_PUBLIC | ACC_STATIC, name: 'decrypt', descriptor: STRING_DESC }],
        }),
      },
    ])

    await withScan(jarPath, async (scan) => {
      const stringsReport = runStrings(scan, dummyArgs)
      assert.equal(stringsReport.data.verdict, 'strong-encryption')
      assert.ok(stringsReport.findings.some((f) => f.code === 'STRINGS_STRONG_ENCRYPTION'))

      const pipe = analyzePipeline(scan)
      assert.ok(pipe.layers.some((l) => l.id === 'string-encryption'))
    })
  })
} finally {
  await rm(base, { recursive: true, force: true })
}

console.log(`\nv422-string-noise: ${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
