// Ground truth for §4: does the compiler inline a value class through *another*
// value class, and what does a generic underlying erase to?
//
// Method: find every class annotated @JvmInline in the real jars, read its single
// field type with javap, then find a method that takes one of those classes and
// read the erased descriptor it actually wrote. Read-only.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { ZipArchive } from '../../../lib/core/zip.js'

const DIR = 'D:/tool/YunX-Desktop/app'
const JARS = fs.readdirSync(DIR).filter((n) => n.endsWith('.jar'))
const JAVAP = 'C:/Program Files/Java/jdk-25/bin/javap.exe'
const MARK = 'Lkotlin/jvm/JvmInline;'

/** class name (a/b/C) -> { fieldType, jar, entry } */
const inline = new Map()
const classToJar = new Map()

for (const jar of JARS) {
  let archive
  try {
    archive = await ZipArchive.open(path.join(DIR, jar))
  } catch {
    continue
  }
  for (const entry of archive.entries) {
    if (!entry.name.endsWith('.class') || entry.name.includes('$')) continue
    let buffer
    try {
      buffer = await archive.read(entry)
    } catch {
      continue
    }
    const text = buffer.toString('latin1')
    const name = entry.name.slice(0, -6)
    classToJar.set(name, jar)
    if (text.includes(MARK)) inline.set(name, { jar, fieldType: undefined })
  }
  await archive.close()
}

process.stdout.write(`@JvmInline classes found: ${inline.size} (across ${JARS.length} jars)\n`)

function javap(jar, name) {
  const out = execFileSync(
    JAVAP,
    ['-p', '-s', '-cp', path.join(DIR, jar), name.replace(/\//g, '.')],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 24 },
  )
  return out
}

let nested = 0
const pairs = []
for (const [name, info] of inline) {
  let out
  try {
    out = javap(info.jar, name)
  } catch {
    continue
  }
  // The one instance field of a value class; javap -s prints its descriptor next.
  const field = /^\s+(?:private|public|protected)\s+final\s+([\w.$[\]]+)\s+\w+;\s*\n\s+descriptor:\s*(\S+)/m.exec(out)
  if (field === null) continue
  info.fieldType = field[2]
  const inner = /^L(.+);$/.exec(field[2])?.[1]
  if (inner !== undefined && inline.has(inner)) {
    nested += 1
    pairs.push([name, inner, info.jar, field[2]])
  }
}

process.stdout.write(`value classes whose underlying is another value class: ${nested}\n`)
for (const [outer, inner, jar, desc] of pairs.slice(0, 8)) {
  process.stdout.write(`  ${outer} (${jar}) -> ${inner}  field descriptor ${desc}\n`)
}

// And the generic-underlying family: the field erases to Object.
let generic = 0
for (const [name, info] of inline) {
  if (info.fieldType === 'Ljava/lang/Object;') {
    generic += 1
    if (generic <= 5) process.stdout.write(`  generic underlying: ${name} (${info.jar})\n`)
  }
}
process.stdout.write(`value classes with an Object field (generic underlying): ${generic}\n`)

// Now: a method that takes a nested value class — what descriptor did the compiler write?
async function findTakers(target, jarHint) {
  const found = []
  for (const [name, jar] of classToJar) {
    if (found.length >= 6) break
    if (jarHint !== undefined && jar !== jarHint) continue
    let archive
    try {
      archive = await ZipArchive.open(path.join(DIR, jar))
    } catch {
      continue
    }
    for (const entry of archive.entries) {
      if (!entry.name.endsWith('.class')) continue
      let buffer
      try {
        buffer = await archive.read(entry)
      } catch {
        continue
      }
      const text = buffer.toString('latin1')
      // A method descriptor naming the wrapper class is a boxed use; the nested
      // wrapper appearing *by name* is what we want to rule out.
      if (text.includes(`L${target};`)) {
        found.push(`${jar}:${entry.name.slice(0, -6)}`)
        if (found.length >= 6) break
      }
    }
    await archive.close()
  }
  return found
}

for (const [outer, inner, jar] of pairs.slice(0, 2)) {
  const takers = await findTakers(outer, jar)
  process.stdout.write(`\ntakers of ${outer} (should erase to ${inner}'s own representation):\n`)
  for (const t of takers) process.stdout.write(`  ${t}\n`)
  for (const t of takers.slice(0, 2)) {
    const [, cls] = t.split(':')
    let out
    try {
      out = javap(jar, cls)
    } catch {
      continue
    }
    const lines = out.split('\n').filter((l, i, all) => all[i + 1]?.trim().startsWith('descriptor:') && l.includes(outer.split('/').pop()))
    for (const line of lines.slice(0, 4)) process.stdout.write(`    ${line.trim()}\n`)
  }
}