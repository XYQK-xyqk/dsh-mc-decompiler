// Probe: what happens when two sources claim the same `relative`?
// Run from the repo root: node docs/evidence/p2320/probe-same-relative.mjs
const entry = 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'
const { extractApi } = await import(entry)

const kt = (relative, body) => ({ relative, language: 'kotlin', text: body })
const java = (relative, body) => ({ relative, language: 'java', text: body })

const render = (types) => types.map((type) => `${type.fqn}[${type.kind}|${(type.supertypes || []).join('&')}|${type.members.map((m) => `${m.kind}:${m.name}(${m.params.join(',')}):${m.type}`).join(' ')}]@${type.relative}:${type.line}`)

const permutations = (items) => {
  if (items.length <= 1) return [items]
  const out = []
  items.forEach((item, index) => {
    const rest = items.slice(0, index).concat(items.slice(index + 1))
    for (const tail of permutations(rest)) out.push([item, ...tail])
  })
  return out
}

const distinct = (sources) => {
  const seen = new Map()
  for (const order of permutations(sources)) {
    const answer = render(extractApi(order)).join(' | ')
    seen.set(answer, (seen.get(answer) || 0) + 1)
  }
  return { outcomes: [...seen.entries()], count: seen.size, permutations: permutations(sources).length }
}

const shapes = []

shapes.push(['A. two plain types, same path, different names', [
  kt('src/Main.kt', 'class One { fun a(): Int = 1 }'),
  kt('src/Main.kt', 'class Two { fun b(): Int = 2 }'),
]])

shapes.push(['B. same path, same name, different members (two files, one path)', [
  kt('src/Main.kt', 'class Same { fun a(): Int = 1 }'),
  kt('src/Main.kt', 'class Same { fun b(): Int = 2 }'),
]])

shapes.push(['C. two facades, same path, split members', [
  kt('src/Utils.kt', '@file:JvmName("Utils")\n@file:JvmMultifileClass\nfun one(): Int = 1'),
  kt('src/Utils.kt', '@file:JvmName("Utils")\n@file:JvmMultifileClass\nfun two(): Int = 2'),
]])

shapes.push(['D. two facades, same path, clashing signature, different types', [
  kt('src/Utils.kt', '@file:JvmName("Utils")\n@file:JvmMultifileClass\nfun pick(): Int = 1'),
  kt('src/Utils.kt', '@file:JvmName("Utils")\n@file:JvmMultifileClass\nfun pick(): String = "x"'),
]])

shapes.push(['E. same path, facade plus a real type elsewhere', [
  kt('src/Utils.kt', '@file:JvmName("Utils")\n@file:JvmMultifileClass\nfun one(): Int = 1'),
  kt('src/Box.kt', 'class Box { fun c(): Int = 3 }'),
  kt('src/Utils.kt', '@file:JvmName("Utils")\n@file:JvmMultifileClass\nfun two(): Int = 2'),
]])

shapes.push(['F. case-differing paths (A.kt vs a.kt)', [
  kt('src/A.kt', 'class Upper { fun a(): Int = 1 }'),
  kt('src/a.kt', 'class Lower { fun b(): Int = 2 }'),
]])

shapes.push(['G. the same entry listed twice, verbatim', [
  kt('src/Main.kt', 'class Same { fun a(): Int = 1 }'),
  kt('src/Main.kt', 'class Same { fun a(): Int = 1 }'),
]])

shapes.push(['H. three entries, two share a path', [
  kt('src/Main.kt', 'class One { fun a(): Int = 1 }'),
  kt('src/Other.kt', 'class Two { fun b(): Int = 2 }'),
  kt('src/Main.kt', 'class Three { fun c(): Int = 3 }'),
]])

shapes.push(['I. Java and Kotlin claiming the same path', [
  java('src/Main.kt', 'public class Mixed { public int a() { return 1; } }'),
  kt('src/Main.kt', 'class Mixed { fun b(): Int = 2 }'),
]])

for (const [name, sources] of shapes) {
  const result = distinct(sources)
  console.log(`--- ${name} (${result.permutations} orders, ${result.count} distinct)`)
  for (const [answer, times] of result.outcomes) console.log(`  x${times}  ${answer}`)
}