/**
 * Report rendering.
 *
 * The structured value is what the model gets to reason over; this text is the
 * human-readable projection of it, tuned so that a successful run reads like a
 * short dossier: what the jar is, what it patches, where the sources went, and
 * what (if anything) needs fixing next.
 */

import type { DecompileReport } from '../types.js'

const MAX_WARNINGS = 12
const MAX_NEXT_STEPS = 8
const MAX_AUTHORS = 4
const MAX_MIXIN_CLASSES = 12
const MAX_TARGETS = 10
const MAX_LOG_LINES = 12

export const reportSchema: Record<string, unknown> = {
  type: 'object',
  additionalProperties: true,
  properties: {
    toolVersion: { type: 'string', description: 'The plugin version that produced this report (v3.0.0 contract).' },
    tool: { type: 'string', description: 'The tool that produced this report (v3.0.0 contract).' },
    summary: { type: 'string', description: 'One line: what this run did (v3.0.0 contract).' },
    findings: { type: 'array', description: 'Normalised findings: severity, code, message, and where it applies (v3.0.0 contract).' },
    data: { type: 'object', description: 'Reserved room for a tool-specific payload; empty on the decompiler (its sections stay top-level).' },
    ok: { type: 'boolean', description: 'True when the requested work completed.' },
    mode: {
      type: 'string',
      enum: [
        'decompile',
        'inspect',
        'search',
        'structure',
        'preflight',
        'resources',
        'diff',
        'preview',
        'batch',
        'batch-status',
        'batch-control',
        'dependencies',
        'uml',
        'metadata',
        'package',
        'history',
        'mixin',
        'bytecode',
        'strings',
        'risks',
        'signature',
        'graph',
        'changelog',
        'gradle',
      ],
    },
    copyrightNotice: { type: 'string' },
    meta: ROUTING_META_SCHEMA,
    nestedJarResults: {
      type: 'array',
      description: 'Jar-in-Jar payloads analysed under includeNestedJars.',
      items: {
        type: 'object',
        additionalProperties: true,
        properties: {
          entry: { type: 'string' },
          fileName: { type: 'string' },
          sizeBytes: { type: 'number' },
          sha256: { type: 'string' },
          mode: { type: 'string' },
          ok: { type: 'boolean' },
          classCount: { type: 'number' },
          outputDir: { type: 'string' },
          filesWritten: { type: 'number' },
          warnings: { type: 'array', items: { type: 'string' } },
          error: { type: 'string' },
        },
      },
    },
    jar: {
      type: 'object',
      additionalProperties: true,
      properties: {
        path: { type: 'string' },
        sizeBytes: { type: 'number' },
        sha256: { type: 'string' },
        entryCount: { type: 'number' },
        classCount: { type: 'number' },
        resourceCount: { type: 'number' },
        nestedJarCount: { type: 'number' },
        nestedJars: { type: 'array', items: { type: 'string' } },
        roots: { type: 'array', items: { type: 'string' } },
      },
    },
    loader: {
      type: 'object',
      additionalProperties: true,
      properties: {
        type: { type: 'string', enum: ['fabric', 'quilt', 'forge', 'neoforge', 'unknown'] },
        confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
        evidence: { type: 'array', items: { type: 'string' } },
        alsoDetected: { type: 'array', items: { type: 'string' } },
      },
    },
    metadata: { type: 'object', additionalProperties: true },
    mixins: { type: 'object', additionalProperties: true },
    environment: { type: 'object', additionalProperties: true },
    mappings: { type: 'object', additionalProperties: true },
    structure: { type: 'object', additionalProperties: true },
    search: { type: 'object', additionalProperties: true },
    preflight: { type: 'object', additionalProperties: true },
    resources: { type: 'object', additionalProperties: true },
    diff: { type: 'object', additionalProperties: true },
    preview: { type: 'object', additionalProperties: true },
    batch: { type: 'object', additionalProperties: true },
    decompiler: { type: 'object', additionalProperties: true },
    vanilla: { type: 'object', additionalProperties: true },
    cache: { type: 'object', additionalProperties: true },
    compliance: { type: 'object', additionalProperties: true },
    dependencies: { type: 'object', additionalProperties: true },
    encryption: { type: 'object', additionalProperties: true },
    uml: { type: 'object', additionalProperties: true },
    metadataView: { type: 'object', additionalProperties: true },
    package: { type: 'object', additionalProperties: true },
    history: { type: 'object', additionalProperties: true },
    slim: { type: 'object', additionalProperties: true },
    mixinAnalysis: { type: 'object', additionalProperties: true },
    bytecode: { type: 'object', additionalProperties: true },
    strings: { type: 'object', additionalProperties: true },
    risks: { type: 'object', additionalProperties: true },
    signature: { type: 'object', additionalProperties: true },
    graph: { type: 'object', additionalProperties: true },
    changelog: { type: 'object', additionalProperties: true },
    gradle: { type: 'object', additionalProperties: true },
    output: { type: 'object', additionalProperties: true },
    warnings: { type: 'array', items: { type: 'string' } },
    nextSteps: { type: 'array', items: { type: 'string' } },
    notes: { type: 'array', items: { type: 'string' } },
  },
  required: ['ok', 'mode', 'warnings', 'nextSteps'],
}

/** Render a backend as `Label x.y at path`, without repeating a version the label already carries. */
function describeBackend(label: string, version: string | undefined, jarPath: string): string {
  const named = version === undefined || label.includes(version) ? label : `${label} ${version}`
  return `${named} at ${jarPath}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unitIndex]}`
}

function truncateList(items: string[], limit: number, label: string): string {
  if (items.length <= limit) return items.join(', ')
  return `${items.slice(0, limit).join(', ')} … (+${items.length - limit} more ${label})`
}

function truncateText(value: string, limit: number): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`
}

export function renderReport(_args: unknown, value: unknown): Array<{ type: string; text: string }> {
  const report = value as DecompileReport
  const lines: string[] = []
  const title = report.metadata?.modId ?? report.metadata?.name ?? 'unknown mod'

  lines.push(`### decompile_mc_mod_jar · ${report.mode} · ${report.ok ? 'ok' : 'failed'} · ${title}`)
  lines.push('')

  const jar = report.jar
  if (jar !== undefined) {
    lines.push(
      `**Jar** ${jar.path} — ${formatBytes(jar.sizeBytes)}, ${jar.entryCount} entries, ` +
        `${jar.classCount} classes, ${jar.resourceCount} resources, sha256 ${jar.sha256.slice(0, 12)}…`,
    )
    if (jar.roots.length > 0) lines.push(`**Packages** ${truncateList(jar.roots, 6, 'roots')}`)
    const nestedCount = jar.nestedJarCount ?? jar.nestedJars.length
    if (nestedCount > 0) {
      lines.push(`**Nested jars** ${nestedCount} payload(s) — ${truncateList(jar.nestedJars, 6, 'jars')}`)
    }
  }

  const nestedRuns = report.nestedJarResults
  if (nestedRuns !== undefined && nestedRuns.length > 0) {
    const okRuns = nestedRuns.filter((item) => item.ok).length
    lines.push(`**Jar-in-Jar** ${okRuns}/${nestedRuns.length} payload(s) analysed`)
    for (const item of nestedRuns.slice(0, 6)) {
      const state = item.ok ? 'ok' : `failed${item.error === undefined ? '' : ` (${item.error})`}`
      const classes = item.classCount === undefined ? '' : `, ${item.classCount} classes`
      const where = item.outputDir === undefined ? '' : ` → ${item.outputDir}`
      lines.push(`- ${item.fileName}: ${state}${classes}${where}`)
    }
    if (nestedRuns.length > 6) lines.push(`- … ${nestedRuns.length - 6} more`)
  }

  const loader = report.loader
  if (loader !== undefined) {
    const also = loader.alsoDetected.length > 0 ? ` (also: ${loader.alsoDetected.join(', ')})` : ''
    lines.push(`**Loader** ${loader.type} · confidence ${loader.confidence}${also}`)
    if (loader.evidence.length > 0) lines.push(`**Evidence** ${truncateList(loader.evidence, 6, 'signals')}`)
  }

  const metadata = report.metadata
  if (metadata !== undefined) {
    const version = metadata.version !== undefined ? ` ${metadata.version}` : ''
    const authors = metadata.authors !== undefined ? ` by ${truncateList(metadata.authors, MAX_AUTHORS, 'authors')}` : ''
    lines.push(`**Mod** ${metadata.modId ?? '?'}${version}${authors} · via ${metadata.source}`)
    if (metadata.minecraftVersion !== undefined) lines.push(`**Minecraft** ${metadata.minecraftVersion}`)
    if (metadata.loaderVersion !== undefined) lines.push(`**Loader version** ${metadata.loaderVersion}`)
    if (metadata.license !== undefined) lines.push(`**License** ${metadata.license}`)
    // `environment: "*"` means "both sides" in every loader's metadata; printing
    // it as `**Environment** *` reads like a missing value, so spell it out.
    if (metadata.environment !== undefined) {
      const side = metadata.environment === '*' ? 'client + server' : metadata.environment
      lines.push(`**Mod side** ${side}`)
    }
    if (metadata.accessWidener !== undefined) lines.push(`**Access widener** ${metadata.accessWidener}`)
    if (metadata.description !== undefined) {
      const oneLine = metadata.description.replace(/\s+/g, ' ').trim()
      lines.push(`**Description** ${oneLine.length > 240 ? `${oneLine.slice(0, 240)}…` : oneLine}`)
    }
    const entrypoints = metadata.entrypoints
    if (entrypoints !== undefined) {
      const rendered = Object.entries(entrypoints)
        .filter(([, classes]) => classes.length > 0)
        .map(([kind, classes]) => `${kind}: ${classes.slice(0, 3).join(', ')}`)
      if (rendered.length > 0) lines.push(`**Entrypoints** ${truncateList(rendered, 6, 'groups')}`)
    }
    if (metadata.dependencies !== undefined) {
      const deps = Object.entries(metadata.dependencies).map(([id, range]) => `${id} ${range}`)
      if (deps.length > 0) lines.push(`**Dependencies** ${truncateList(deps, 10, 'deps')}`)
    }
  }

  const mixins = report.mixins
  if (mixins !== undefined) {
    if (mixins.configurations.length === 0) {
      lines.push('**Mixins** none declared')
    } else {
      lines.push(
        `**Mixins** ${mixins.configurations.length} config(s), ${mixins.totalMixinClasses} class(es), ` +
          `${mixins.refmaps.length} refmap(s), ${mixins.targetClasses.length} target class(es)`,
      )
      for (const configuration of mixins.configurations.slice(0, 4)) {
        const classes = configuration.classes.map((cls) => `${cls.binaryName} [${cls.side}]`)
        const refmap = configuration.refmapFile !== undefined ? ` refmap=${configuration.refmapFile}` : ' (no refmap)'
        lines.push(`- ${configuration.file} · package ${configuration.package || '?'}${refmap}`)
        if (classes.length > 0) lines.push(`  ${truncateList(classes, MAX_MIXIN_CLASSES, 'classes')}`)
      }
      if (mixins.configurations.length > 4) {
        lines.push(`- … (+${mixins.configurations.length - 4} more config(s))`)
      }
      if (mixins.targets.length > 0) {
        const edges = mixins.targets
          .slice(0, MAX_TARGETS)
          .map((target) => `${target.mixinClass} -> ${target.targetClassReadable ?? target.targetClass}`)
        lines.push(`**Mixin targets** ${truncateList(edges, MAX_TARGETS, 'edges')}`)
      }
    }
  }

  const environment = report.environment
  if (environment !== undefined) {
    const java = environment.java
    const backend = environment.decompiler !== undefined
      ? describeBackend(environment.decompiler.label, environment.decompiler.version, environment.decompiler.path)
      : environment.vineflower !== undefined
        ? describeBackend('vineflower', environment.vineflower.version, environment.vineflower.path)
        : undefined
    if (java !== undefined || backend !== undefined || environment.issues.length > 0) {
      const javaText = java !== undefined ? `java ${java.version} (${java.major}) at ${java.path}` : undefined
      const parts = [javaText, backend].filter((part): part is string => part !== undefined)
      lines.push(`**Environment** ${parts.length > 0 ? parts.join(' · ') : 'no decompiler resolved'}`)
      for (const issue of environment.issues) lines.push(`- ⛔ ${issue}`)
    }
  }

  const mappings = report.mappings
  if (mappings !== undefined) {
    const version = mappings.mcVersion !== undefined ? ` for ${mappings.mcVersion}` : ''
    lines.push(
      `**Mappings** ${mappings.source} (${mappings.format})${version} — ${mappings.classes} classes, ` +
        `${mappings.fields} fields, ${mappings.methods} methods`,
    )
    if (mappings.renamedFiles !== undefined) {
      const rewritten = mappings.rewrittenFiles !== undefined && mappings.rewrittenFiles > 0 ? `, rewrote ${mappings.rewrittenFiles}` : ''
      lines.push(`- renamed ${mappings.renamedFiles} file(s)${rewritten}`)
    }
    if (mappings.mixinStrings !== undefined) {
      const kept = mappings.mixinStrings.skipped > 0 ? `, ${mappings.mixinStrings.skipped} remap=false annotation(s) kept as written` : ''
      lines.push(`- mixin annotation strings: ${mappings.mixinStrings.rewritten} rewritten${kept}`)
    }
    for (const sample of (mappings.samples ?? []).slice(0, 4)) {
      lines.push(`- ${sample.from} → ${sample.to}`)
    }
  }

  const structure = report.structure
  if (structure !== undefined) {
    const filter = structure.className !== undefined ? ` matching "${structure.className}"` : ''
    const truncated = structure.truncated ? ' (truncated)' : ''
    lines.push(`**Structure** ${structure.classes.length}/${structure.matched} class(es)${filter}${truncated}`)
    for (const entry of structure.classes.slice(0, 8)) {
      const parents = [entry.superName, ...entry.interfaces].filter((parent): parent is string => parent !== undefined && parent !== '')
      const extendsClause = parents.length > 0 ? ` extends/implements ${parents.slice(0, 3).join(', ')}` : ''
      lines.push(`- ${entry.modifiers.join(' ')} ${entry.kind} ${entry.name}${extendsClause}`)
      if (entry.mixinTargets.length > 0) lines.push(`  - @Mixin targets: ${truncateList(entry.mixinTargets, 4, 'targets')}`)
      for (const method of entry.methods.slice(0, 8)) lines.push(`  - ${method}`)
      if (entry.totalMethods > 8) lines.push(`  - … (+${entry.totalMethods - 8} more methods)`)
    }
    if (structure.classes.length > 8) lines.push(`- … (+${structure.classes.length - 8} more classes)`)
  }

  const search = report.search
  if (search !== undefined) {
    const mode = search.regex ? 'regex' : 'literal'
    lines.push(`**Search** "${search.query}" (${mode}) — ${search.matches} match(es) in ${search.filesScanned} file(s)`)
    for (const hit of search.hits.slice(0, 10)) {
      lines.push(`- ${hit.file}:${hit.line} — ${hit.text.trim().slice(0, 200)}`)
    }
    if (search.hits.length > 10) lines.push(`- … (+${search.hits.length - 10} more hits)`)
  }

  const preflight = report.preflight
  if (preflight !== undefined) {
    lines.push(
      `**Preflight** zip=${preflight.zipOk ? 'ok' : 'BROKEN'}, ${preflight.classCount} classes, ` +
        `${preflight.resourceCount} resources, loader=${preflight.loader} (${preflight.loaderConfidence})`,
    )
    const obf = preflight.obfuscation
    lines.push(
      `- obfuscation: ${obf.verdict} (score ${obf.score.toFixed(2)}, ${obf.sampledClasses} classes sampled)`,
    )
    if (obf.signals.length > 0) lines.push(`- signals: ${truncateList(obf.signals, 5, 'signals')}`)
    if (preflight.inferredJavaVersion !== undefined) lines.push(`- bytecode target: ${preflight.inferredJavaVersion}`)
    if (preflight.mcVersionCandidates.length > 0) {
      lines.push(`- Minecraft candidate(s): ${truncateList(preflight.mcVersionCandidates, 5, 'versions')}`)
    }
    if (preflight.modId !== undefined) lines.push(`- mod: ${preflight.modId}${preflight.modVersion ? ` ${preflight.modVersion}` : ''}`)
    for (const risk of preflight.risks.slice(0, 6)) lines.push(`- [${risk.level}] ${risk.code}: ${risk.message}`)
    if (preflight.risks.length > 6) lines.push(`- … (+${preflight.risks.length - 6} more risk(s))`)
  }

  const encryption = report.encryption
  if (encryption !== undefined) {
    lines.push(
      `**Encryption** ${encryption.verdict} — ${encryption.classEntries} class(es) scanned, ` +
        `${encryption.badClassMagic} bad magic, ${encryption.highEntropyEntries} high-entropy entr(ies)` +
        `${encryption.packerSignals.length > 0 ? `, packer: ${encryption.packerSignals.join(', ')}` : ''}`,
    )
    for (const signal of encryption.signals.slice(0, 4)) lines.push(`- ${signal.code}: ${signal.message}`)
    if (encryption.samples.length > 0) lines.push(`- samples: ${truncateList(encryption.samples, 5, 'entries')}`)
    if (encryption.verdict === 'encrypted') lines.push('- decompile is refused unless force:true (partial output expected)')
  }

  const dependencies = report.dependencies
  if (dependencies !== undefined) {
    lines.push(
      `**Dependencies** ${dependencies.total} declared — ${dependencies.required} required, ` +
        `${dependencies.optional} optional, ${dependencies.incompatible} incompatible`,
    )
    for (const entry of dependencies.entries.slice(0, 10)) {
      const bits = [entry.kind, entry.versionRange, entry.side, entry.ordering].filter(Boolean).join(' · ')
      const reason = entry.reason !== undefined && entry.reason !== '' ? ` — ${truncateText(entry.reason, 80)}` : ''
      lines.push(`- \`${entry.id}\` — ${bits} (${entry.source})${reason}`)
    }
    if (dependencies.entries.length > 10) lines.push(`- … (+${dependencies.entries.length - 10} more)`)
    if (dependencies.notes.length > 0) lines.push(`- notes: ${truncateList(dependencies.notes, 3, 'notes')}`)
  }

  const resources = report.resources
  if (resources !== undefined) {
    lines.push(
      `**Resources** ${resources.matched}/${resources.totalEntries} entr(ies) matched, ${resources.written} written, ` +
        `${formatBytes(resources.totalBytes)}${resources.truncated ? ' (list truncated)' : ''}`,
    )
    if (resources.outputDir !== '') lines.push(`- output: ${resources.outputDir}`)
    const types = Object.entries(resources.types).map(([kind, count]) => `${kind}=${count}`)
    if (types.length > 0) lines.push(`- types: ${types.join(', ')}`)
    for (const entry of resources.entries.slice(0, 8)) lines.push(`- ${entry.kind} · ${entry.path} (${formatBytes(entry.sizeBytes)})`)
    if (resources.entries.length > 8) lines.push(`- … (+${resources.entries.length - 8} more)`)
  }

  const diff = report.diff
  if (diff !== undefined) {
    lines.push(
      `**Diff** ${diff.filesCompared} file(s): +${diff.added} added, -${diff.removed} removed, ` +
        `~${diff.changed} changed, =${diff.unchanged} unchanged${diff.truncated ? ' (truncated)' : ''}`,
    )
    for (const entry of diff.entries.filter((item) => item.status !== 'unchanged').slice(0, 8)) {
      lines.push(`- [${entry.status}] ${entry.file} (+${entry.addedLines}/-${entry.removedLines}, ${entry.hunks} hunk(s))`)
    }
    if (diff.htmlPath !== undefined) lines.push(`- HTML: ${diff.htmlPath}`)
  }

  const preview = report.preview
  if (preview !== undefined) {
    lines.push(`**Preview** ${preview.files} file(s), ${formatBytes(preview.bytes)} → ${preview.htmlPath}`)
  }

  const uml = report.uml
  if (uml !== undefined) {
    lines.push(`**UML** ${uml.classes} type(s), ${uml.relations} inheritance edge(s), ${uml.packages} package(s)`)
    if (uml.plantUmlPath !== undefined) lines.push(`- PlantUML: ${uml.plantUmlPath}`)
    if (uml.markdownPath !== undefined) lines.push(`- Markdown: ${uml.markdownPath}`)
    for (const type of uml.types.slice(0, 6)) {
      lines.push(`- ${type.kind} ${type.name}${type.superName !== undefined ? ` extends ${type.superName}` : ''}${type.interfaces.length > 0 ? ` implements ${type.interfaces.join(', ')}` : ''}`)
    }
  }

  const metadataView = report.metadataView
  if (metadataView !== undefined) {
    lines.push(`**Metadata** loader=${metadataView.loader}, ${metadataView.files.length} metadata file(s)`)
    if (metadataView.markdownPath !== undefined) lines.push(`- summary: ${metadataView.markdownPath}`)
    for (const field of metadataView.fields.filter((item) => item.value !== '—').slice(0, 8)) {
      lines.push(`- ${field.key}: ${field.value}`)
    }
    if (metadataView.extraKeys.length > 0) lines.push(`- extra keys: ${truncateList(metadataView.extraKeys, 6, 'keys')}`)
  }

  const packaged = report.package
  if (packaged !== undefined) {
    lines.push(
      `**Package** ${packaged.zipPath} — ${packaged.entries} entries, ${formatBytes(packaged.bytes)} ` +
        `(sources ${packaged.sources}, resources ${packaged.resources}, meta ${packaged.meta})`,
    )
    for (const warning of packaged.warnings.slice(0, 4)) lines.push(`- ${warning}`)
  }

  const history = report.history
  if (history !== undefined) {
    lines.push(`**History** ${history.total} recorded run(s) — ${history.path}`)
    for (const entry of history.entries.slice(-8)) {
      lines.push(`- ${entry.ts} · ${entry.mode} · ${entry.ok ? 'ok' : 'failed'} · ${entry.jarPath ?? ''}`)
    }
  }

  const batch = report.batch
  if (batch !== undefined) {
    const flags = [batch.paused ? 'paused' : 'running', batch.cancelledAll ? 'cancelled' : ''].filter(Boolean).join(', ')
    lines.push(
      `**Batch** ${batch.id} (${flags}) — ${batch.total} job(s): ${batch.done} done, ${batch.running} running, ` +
        `${batch.pending} pending, ${batch.failed} failed, ${batch.cancelled} cancelled`,
    )
    lines.push(`- state: ${batch.statePath}`)
    for (const job of batch.jobs.slice(0, 8)) {
      lines.push(`- [${job.status}] ${job.jarPath}${job.error !== undefined ? ` — ${job.error.slice(0, 160)}` : ''}`)
    }
    if (batch.jobs.length > 8) lines.push(`- … (+${batch.jobs.length - 8} more job(s))`)
  }

  const decompiler = report.decompiler
  if (decompiler !== undefined) {
    lines.push(`**Decompiler** ${describeBackend(decompiler.label, decompiler.version, decompiler.path)}`)
  }

  const vanilla = report.vanilla
  if (vanilla !== undefined && vanilla.mounted.length > 0) {
    lines.push(`**Vanilla classpath** ${truncateList(vanilla.mounted, 4, 'jars')} (searched ${vanilla.searched})`)
  }

  const cache = report.cache
  if (cache !== undefined && cache.enabled) {
    lines.push(`**Cache** ${cache.hit ? `hit ${cache.key ?? ''}` : `miss ${cache.key ?? ''}${cache.reason ? ` (${cache.reason})` : ''}`}`)
  }

  const slim = report.slim
  if (slim !== undefined) {
    lines.push(`**Slim** ${slim.removed}/${slim.scanned} file(s) removed, ${formatBytes(slim.bytesFreed)} freed`)
    for (const sample of slim.samples.slice(0, 6)) lines.push(`- ${sample.reason}: ${sample.file}`)
  }

  const mixinAnalysis = report.mixinAnalysis
  if (mixinAnalysis !== undefined) {
    lines.push(
      `**Mixin analysis** ${mixinAnalysis.configs.length} config(s), ${mixinAnalysis.classes.length} class(es), ` +
        `${mixinAnalysis.totalHooks} hook(s) on ${mixinAnalysis.totalTargets} target(s)`,
    )
    if (mixinAnalysis.markdownPath !== undefined) lines.push(`- report: ${mixinAnalysis.markdownPath}`)
    for (const klass of mixinAnalysis.classes.slice(0, 8)) {
      const targets = klass.targets.slice(0, 3).join(', ')
      lines.push(`- \`${klass.className}\` — ${klass.hooks.length} hook(s)${targets === '' ? '' : ` -> ${targets}`}`)
      for (const hook of klass.hooks.slice(0, 4)) {
        const at = hook.at === undefined ? '' : ` @ ${hook.at}`
        lines.push(`  - ${hook.kind} \`${hook.member}\`${at}`)
      }
    }
  }

  const bytecode = report.bytecode
  if (bytecode !== undefined) {
    lines.push(
      `**Bytecode** ${bytecode.className} — ${bytecode.methods} method(s), ${bytecode.methodsWithCode} with code`,
    )
    if (bytecode.listingPath !== undefined) lines.push(`- listing: ${bytecode.listingPath}`)
    const listing = bytecode.text.split(/\r?\n/)
    lines.push('~~~text')
    lines.push(...listing.slice(0, 24))
    if (listing.length > 24) lines.push(`... (${listing.length - 24} more line(s); pass className to focus)`)
    lines.push('~~~')
  }

  const strings = report.strings
  if (strings !== undefined) {
    lines.push(
      `**Strings** ${strings.uniqueStrings} unique / ${strings.totalStrings} total, ` +
        `${strings.classesWithStrings}/${strings.classesScanned} class(es) with literals`,
    )
    if (strings.outputPath !== undefined) lines.push(`- export: ${strings.outputPath}`)
    for (const entry of strings.entries.slice(0, 8)) {
      lines.push(`- ${JSON.stringify(entry.value)} (x${entry.occurrences})`)
    }
  }

  const risks = report.risks
  if (risks !== undefined) {
    lines.push(`**Risks** ${risks.findings.length} finding(s) in ${risks.classesScanned} class(es), highest: ${risks.highest ?? 'none'}`)
    for (const finding of risks.findings.slice(0, 8)) {
      lines.push(`- [${finding.severity}] ${finding.category}: ${finding.className}.${finding.method}${finding.evidence === '' ? '' : ` — ${finding.evidence}`}`)
    }
  }

  const signature = report.signature
  if (signature !== undefined) {
    const detail = signature.signed
      ? `${signature.entriesOk}/${signature.entriesChecked} entr(ies) match their digests`
      : 'no signature block'
    lines.push(`**Signature** ${signature.status} — ${detail}`)
    if (signature.signers.length > 0) {
      const signer = signature.signers[0]
      lines.push(`- signer: ${signer.subject}${signer.issuer === undefined ? '' : ` (issued by ${signer.issuer})`}`)
    }
    if (signature.modifiedEntries.length > 0) lines.push(`- ${signature.modifiedEntries.length} entr(ies) differ from the signed digest`)
  }

  const graph = report.graph
  if (graph !== undefined) {
    lines.push(`**Graph** ${graph.nodes} class(es), ${graph.edges} edge(s), ${graph.packages} package(s)`)
    if (graph.mermaidPath !== undefined) lines.push(`- mermaid: ${graph.mermaidPath}`)
    if (graph.markdownPath !== undefined) lines.push(`- outline: ${graph.markdownPath}`)
  }

  const changelog = report.changelog
  if (changelog !== undefined) {
    const source = changelog.source === 'jar' ? `bundled ${changelog.file ?? 'file'}` : changelog.source === 'diff' ? 'diff-based' : 'not found'
    lines.push(`**Changelog** ${source}${changelog.version === undefined ? '' : ` (version ${changelog.version})`}`)
    if (changelog.markdownPath !== undefined) lines.push(`- export: ${changelog.markdownPath}`)
    if (changelog.diff !== undefined) lines.push(`- ${changelog.diff.summary}`)
  }

  const gradle = report.gradle
  if (gradle !== undefined) {
    lines.push(`**Gradle** ${gradle.projectDir} — ${gradle.files.length} file(s) written${gradle.skipped.length === 0 ? '' : `, ${gradle.skipped.length} kept`}`)
  }

  const compliance = report.compliance
  if (compliance !== undefined) {
    lines.push(`**Compliance** policy=${compliance.policy}, confirmed=${String(compliance.confirmed)}, audit log: ${compliance.auditLog}`)
  }

  const output = report.output
  if (output !== undefined) {
    lines.push(
      `**Output** ${output.directory} — ${output.filesWritten} files, ${formatBytes(output.totalBytes)}, ` +
        `${(output.durationMs / 1000).toFixed(1)}s, exit ${String(output.exitCode)}`,
    )
    if (output.logTail.trim() !== '') {
      // "Loading Class: ..." lines are high-volume JDK noise, not progress.
      const tail = output.logTail
        .split(/\r?\n/)
        .filter((line) => !/Loading (?:Class|Method):/.test(line))
        .slice(-MAX_LOG_LINES)
      if (tail.length > 0) {
        lines.push('**Log tail**')
        lines.push('```')
        lines.push(...tail)
        lines.push('```')
      }
    }
  }

  if (report.warnings.length > 0) {
    lines.push('')
    lines.push(`**Warnings (${report.warnings.length})**`)
    for (const warning of report.warnings.slice(0, MAX_WARNINGS)) lines.push(`- ${warning}`)
    if (report.warnings.length > MAX_WARNINGS) {
      lines.push(`- … (+${report.warnings.length - MAX_WARNINGS} more)`)
    }
  }

  if (report.nextSteps.length > 0) {
    lines.push('')
    lines.push('**Next steps**')
    for (const step of report.nextSteps.slice(0, MAX_NEXT_STEPS)) lines.push(`- ${step}`)
  }

  lines.push('')
  lines.push(`> ${report.copyrightNotice}`)

  return [{ type: 'text', text: lines.join('\n') }]
}
import { ROUTING_META_SCHEMA } from '../registry/routes.js'
