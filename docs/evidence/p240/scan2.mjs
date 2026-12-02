// Ground truth, take 2: read every `Lkotlin/jvm/functions/FunctionN<...>` string out
// of real Kotlin-compiled class files, with balanced-bracket matching so nested
// generics survive. Read-only.
import fs from 'node:fs'
import path from 'node:path'
import { ZipArchive } from '../../../lib/core/zip.js'

const DIR = 'D:/tool/YunX-Desktop/app'
const WANTED = ['kotlin-stdlib-2.1.20.jar', 'kotlinx-coroutines-core-jvm-1.9.0.jar',
  'foundation-desktop-1.7.3.jar', 'animation-core-desktop-1.7.3.jar',
  'lifecycle-common-jvm-2.8.5.jar', 'core-common-2.2.0.jar', 'atomicfu-jvm-0.23.2.jar']
const jars = WANTED.map((n) => path.join(DIR, n)).filter((p) => fs.existsSync(p))

const shapes = new Map()
function note(key, jar) {
  let hit = shapes.get(key)
  if (hit === undefined) {
    hit = { count: 0, jars: new Set() }
    shapes.set(key, hit)
  }
  hit.count += 1
  hit.jars.add(path.basename(jar))
}

const MARKER = 'Lkotlin/jvm/functions/Function'
function balanced(text, start) {
  // start points at '<'; walk forward matching angle brackets.
  let depth = 0
  for (let i = start; i < text.length && i < start + 400; i++) {
    const c = text[i]
    if (c === '<') depth += 1
    else if (c === '>') {
      depth -= 1
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return undefined
}

let classes = 0
for (const jar of jars) {
  let archive
  try {
    archive = await ZipArchive.open(jar)
  } catch {
    continue
  }
  for (const entry of archive.entries.filter((e) => e.name.endsWith('.class'))) {
    let buffer
    try {
      buffer = await archive.read(entry)
    } catch {
      continue
    }
    classes += 1
    const text = buffer.toString('latin1')
    let from = 0
    for (;;) {
      const at = text.indexOf(MARKER, from)
      if (at === -1) break
      from = at + MARKER.length
      const angle = text.indexOf('<', at)
      if (angle === -1 || angle > at + 60) continue
      const shape = balanced(text, angle)
      if (shape !== undefined) note(shape, jar)
    }
  }
  await archive.close()
}

process.stdout.write(`scanned ${String(classes)} classes from ${String(jars.length)} jars; ${String(shapes.size)} distinct shapes\n`)
for (const [shape, info] of [...shapes.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 30)) {
  process.stdout.write(`  ${String(info.count).padStart(6)}  ${shape}\n`)
}
const wildcard = [...shapes.keys()].filter((s) => /[+\-]L/.test(s))
process.stdout.write(`\nwith a variance marker inside: ${String(wildcard.length)}\n`)
for (const s of wildcard.slice(0, 12)) process.stdout.write(`  ${s}\n`)
const suspend = [...shapes.keys()].filter((s) => s.includes('Continuation'))
process.stdout.write(`\nwith Continuation (suspend): ${String(suspend.length)}\n`)
for (const s of suspend.slice(0, 8)) process.stdout.write(`  ${s}\n`)
const unit = [...shapes.keys()].filter((s) => s.includes('Lkotlin/Unit;'))
process.stdout.write(`\nresult Unit: ${String(unit.length)}\n`)
for (const s of unit.slice(0, 8)) process.stdout.write(`  ${s}\n`)