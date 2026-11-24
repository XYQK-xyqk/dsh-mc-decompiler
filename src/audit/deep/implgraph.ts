/**
 * `impl-graph`: who implements what, across the jar and beyond it.
 *
 * A mod is mostly glue: its own classes implement Minecraft's interfaces, extend
 * a loader's base class and hang a handful of internal abstractions between
 * them. This mode rebuilds that web from three class-file facts — `interfaces`,
 * `superName` and the access flags — and separates the two halves honestly:
 *
 *   * an in-jar interface can be followed to its implementors, and every
 *     implementor's method set can be checked against the interface's abstract
 *     methods, so a stub that would blow up with `AbstractMethodError` is a
 *     finding rather than a footnote;
 *   * a referenced library type (vanilla Minecraft, a loader, another mod) is
 *     drawn as an external node: the jar tells us *that* a class implements it,
 *     never what the interface contains, and the report says so.
 */

import type { ClassCode } from '../../core/code-reader.js'
import { throwIfAborted } from '../../core/errors.js'
import { COPYRIGHT_NOTICE } from '../../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../../common/module.js'
import { ACC_ABSTRACT, ACC_INTERFACE, ACC_PUBLIC, classDisplay } from './ir.js'
import type { AuditScan } from '../scan.js'
import type { AuditToolArgs } from '../schema.js'

interface ClassNode {
  internalName: string
  display: string
  entry: string
  superName?: string
  interfaces: string[]
  isInterface: boolean
  isAbstract: boolean
  abstractMethods: string[]
  methodNames: Set<string>
}

interface InterfaceRow {
  name: string
  display: string
  external: boolean
  implementors: string[]
  abstractMethods: string[]
}

function nodeOf(code: ClassCode, entry: string): ClassNode {
  const abstractMethods: string[] = []
  const methodNames = new Set<string>()
  for (const method of code.methods) {
    methodNames.add(method.name)
    const isAbstract = (method.access & ACC_ABSTRACT) !== 0 && method.code === undefined
    if (isAbstract) abstractMethods.push(`${method.name}${method.descriptor}`)
  }
  return {
    internalName: code.internalName,
    display: code.name,
    entry,
    superName: code.superName,
    interfaces: code.interfaces,
    isInterface: (code.access & ACC_INTERFACE) !== 0,
    isAbstract: (code.access & ACC_ABSTRACT) !== 0,
    abstractMethods,
    methodNames,
  }
}

/** All interfaces a class is bound to, following in-jar superclasses. */
function allInterfaces(node: ClassNode, index: Map<string, ClassNode>, seen = new Set<string>()): string[] {
  if (seen.has(node.internalName)) return []
  seen.add(node.internalName)
  const collected = [...node.interfaces]
  const parent = node.superName === undefined ? undefined : index.get(node.superName)
  if (parent !== undefined) {
    for (const entry of allInterfaces(parent, index, seen)) if (!collected.includes(entry)) collected.push(entry)
  }
  return collected
}

function allMethodNames(node: ClassNode, index: Map<string, ClassNode>, seen = new Set<string>()): Set<string> {
  if (seen.has(node.internalName)) return new Set()
  seen.add(node.internalName)
  const names = new Set(node.methodNames)
  const parent = node.superName === undefined ? undefined : index.get(node.superName)
  if (parent !== undefined) for (const name of allMethodNames(parent, index, seen)) names.add(name)
  return names
}

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

const SAN = (value: string): string => `n_${value.replace(/[^A-Za-z0-9]/g, '_').slice(0, 40)}`

function graphMermaid(rows: InterfaceRow[], index: Map<string, ClassNode>, limit = 28): string {
  const lines = ['graph LR']
  const drawn = rows.filter((row) => row.implementors.length > 0).slice(0, limit)
  if (drawn.length === 0) return 'graph LR\n  none["no interface implementation in this jar"]'
  lines.push('  subgraph jar["this jar"]')
  const jarTypes = new Set<string>()
  for (const row of drawn) {
    if (!row.external) jarTypes.add(row.name)
    for (const implementor of row.implementors) jarTypes.add(implementor)
  }
  for (const type of [...jarTypes].slice(0, 40)) {
    const node = index.get(type)
    const label = node === undefined ? classDisplay(type) : node.display
    lines.push(`    ${SAN(type)}["${label.slice(0, 44)}"]`)
  }
  lines.push('  end')
  const externals = drawn.filter((row) => row.external)
  if (externals.length > 0) {
    lines.push('  subgraph lib["library / vanilla"]')
    for (const row of externals.slice(0, 12)) lines.push(`    ${SAN(row.name)}["${row.display.slice(0, 44)}"]`)
    lines.push('  end')
  }
  for (const row of drawn) {
    for (const implementor of row.implementors.slice(0, 6)) lines.push(`  ${SAN(implementor)} -.->|implements| ${SAN(row.name)}`)
  }
  return lines.join('\n')
}

export async function runImplGraph(scan: AuditScan, _args: AuditToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const report = makeReport('impl-graph', scan.jarPath, '', COPYRIGHT_NOTICE)

  const index = new Map<string, ClassNode>()
  const nodes: ClassNode[] = []
  for (const auditClass of scan.classes) {
    const node = nodeOf(auditClass.code, auditClass.entry)
    index.set(node.internalName, node)
    nodes.push(node)
  }

  const rows = new Map<string, InterfaceRow>()
  const rowOf = (internalName: string): InterfaceRow => {
    const existing = rows.get(internalName)
    if (existing !== undefined) return existing
    const node = index.get(internalName)
    const row: InterfaceRow = {
      name: internalName,
      display: classDisplay(internalName),
      external: node === undefined,
      implementors: [],
      abstractMethods: node?.abstractMethods ?? [],
    }
    rows.set(internalName, row)
    return row
  }

  for (const node of nodes) {
    throwIfAborted(signal, 'The impl-graph scan')
    for (const iface of allInterfaces(node, index)) {
      const row = rowOf(iface)
      if (!row.implementors.includes(node.internalName)) row.implementors.push(node.internalName)
    }
  }

  const jarInterfaces = [...rows.values()].filter((row) => !row.external)
  const externalRows = [...rows.values()].filter((row) => row.external)

  // Concrete classes must declare every abstract method of the in-jar
  // interfaces they implement; inheriting it from a jar superclass counts.
  let missing = 0
  for (const node of nodes) {
    if (node.isInterface || node.isAbstract) continue
    const names = allMethodNames(node, index)
    for (const iface of allInterfaces(node, index)) {
      const row = index.get(iface)
      if (row === undefined) continue
      for (const signature of row.abstractMethods) {
        const name = signature.slice(0, signature.indexOf('('))
        if (names.has(name)) continue
        missing += 1
        if (missing <= 16) {
          report.findings.push(finding('error', 'IMPL_MISSING_METHOD', `${node.display} implements ${row.display} but declares no ${name}()`, {
            file: node.entry,
            suggestion: `The interface method is abstract and the class is concrete: this throws AbstractMethodError at runtime. Declare ${name}() or mark the class abstract.`,
          }))
        }
      }
    }
  }

  const orphans = jarInterfaces.filter((row) => row.implementors.length === 0)
  for (const row of orphans.slice(0, 12)) {
    report.findings.push(finding('warning', 'IMPL_ORPHAN_INTERFACE', `${row.display} has no implementor in this jar`, {
      file: index.get(row.name)?.entry,
      suggestion: 'Either the implementation lives in another artifact, or the abstraction is dead. Check the loader\'s service files before removing it.',
    }))
  }

  const abstractOrphans = nodes.filter((node) => node.isAbstract && !node.isInterface
    && !nodes.some((other) => other.superName === node.internalName))
  for (const node of abstractOrphans.slice(0, 8)) {
    report.findings.push(finding('info', 'IMPL_ABSTRACT_LEAF', `abstract class ${node.display} has no in-jar subclass`, {
      file: node.entry,
      suggestion: 'Base classes extended only by other artifacts are fine; ones extended by nobody are usually leftovers from a refactor.',
    }))
  }

  for (const row of [...externalRows].sort((left, right) => right.implementors.length - left.implementors.length).slice(0, 8)) {
    report.findings.push(finding('info', 'IMPL_EXTERNAL_TYPE', `${row.implementors.length} class(es) implement external ${row.display}`, {
      suggestion: `Implementors: ${row.implementors.slice(0, 4).map((name) => classDisplay(name)).join(', ')}${row.implementors.length > 4 ? ', …' : ''}`,
    }))
  }

  if (rows.size === 0) {
    report.findings.push(finding('info', 'IMPL_CLEAN', 'no interface or abstract supertype is referenced by this jar'))
  }

  const sortRow = (left: InterfaceRow, right: InterfaceRow): number => right.implementors.length - left.implementors.length
  const tables = [
    {
      title: 'In-jar interfaces',
      headers: ['interface', 'implementors', 'abstract methods'],
      rows: [...jarInterfaces].sort(sortRow).slice(0, 12).map((row) => [row.display.slice(0, 48), String(row.implementors.length), String(row.abstractMethods.length)]),
    },
    {
      title: 'External supertypes',
      headers: ['type', 'implementors'],
      rows: [...externalRows].sort(sortRow).slice(0, 10).map((row) => [row.display.slice(0, 56), String(row.implementors.length)]),
    },
  ]

  report.summary = `${jarInterfaces.length} in-jar interface(s), ${externalRows.length} external supertype(s), ${missing} missing implementation(s)`
  report.data = {
    classes: nodes.length,
    interfaces: jarInterfaces.length,
    external: externalRows.length,
    orphanInterfaces: orphans.length,
    missingMethods: missing,
    publicClasses: nodes.filter((node) => (node.isInterface ? false : true) && node.display.includes('.')).length,
    mermaid: graphMermaid([...jarInterfaces, ...externalRows].sort(sortRow), index),
    tables,
    highlights: [
      ...orphans.slice(0, 4).map((row) => ({ label: 'orphan interface', detail: row.display, severity: 'warning' })),
      ...[...externalRows].sort(sortRow).slice(0, 4).map((row) => ({ label: `${row.implementors.length} impl`, detail: row.display, severity: 'info' })),
    ],
  }
  report.notes.push('External nodes are drawn from the `interfaces` / `superName` entries of this jar only: the jar proves the edge, never the library\'s contents.')
  report.notes.push('Missing-method checks only run for in-jar interfaces, where the abstract method list is available; a concrete class failing them would throw AbstractMethodError.')
  report.notes.push('Implementation edges are transitive through in-jar superclasses, so a class extending a jar base still counts as an implementor of the base\'s interfaces.')
  report.nextSteps.push('An orphan interface with a loader service file is not dead: check META-INF/services before deleting it.')
  report.nextSteps.push('Run arch-map for package grouping and this mode for the type web; together they answer "who depends on whom" without a decompiler.')
  void ACC_PUBLIC
  return finishReport(report)
}