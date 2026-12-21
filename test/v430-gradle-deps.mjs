#!/usr/bin/env node
/**
 * v4.3.0 — dependency-check discovers multi-module Gradle projects and parses
 * Kotlin DSL + version catalogs without executing Gradle or touching the network.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { parseForwardArgs } from '../lib/forward/schema.js'
import { runForward } from '../lib/forward/run.js'

const base = await mkdtemp(path.join(os.tmpdir(), 'dsh-v430-gradle-deps-'))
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

async function project(name, files) {
  const root = path.join(base, name)
  await mkdir(root, { recursive: true })
  for (const [relative, text] of Object.entries(files)) {
    const absolute = path.join(root, relative)
    await mkdir(path.dirname(absolute), { recursive: true })
    await writeFile(absolute, text, 'utf8')
  }
  return root
}

async function dependencyCheck(root) {
  const args = parseForwardArgs({ mode: 'dependency-check', root }, { cwd: base, enabled: true })
  return runForward(args)
}

function codes(report) {
  return report.findings.map((finding) => finding.code)
}

function findDep(report, artifact, version) {
  return report.data.dependencies.find(
    (dep) => dep.artifact === artifact && (version === undefined || dep.version === version),
  )
}

try {
  await check('single-module Kotlin DSL parses parenthesized, named, modImplementation and ignores comments', async () => {
    const root = await project('kotlin-single', {
      'gradle.properties': ['namedVersion=4.5.6', 'minecraft_version=1.21.1', ''].join('\n'),
      'build.gradle.kts': [
        'plugins { id("java") }',
        '// implementation("org.example:line-comment:9.9")',
        '/* api("org.example:block-comment:9.9") */',
        'dependencies {',
        '    implementation("org.example:alpha:1.2.3")',
        '    api(',
        '        group = "org.example",',
        '        name = "named",',
        '        version = "${namedVersion}"',
        '    )',
        '    modImplementation("org.example:modded:2.0")',
        '}',
        '',
      ].join('\n'),
    })
    const report = await dependencyCheck(root)
    assert.equal(report.data.dependencies.length, 3)
    assert.equal(findDep(report, 'alpha', '1.2.3')?.configuration, 'implementation')
    assert.equal(findDep(report, 'named', '4.5.6')?.configuration, 'api')
    assert.equal(findDep(report, 'modded', '2.0')?.configuration, 'modImplementation')
    assert.equal(findDep(report, 'line-comment'), undefined)
    assert.equal(findDep(report, 'block-comment'), undefined)
    assert.equal(report.errors, 0)
  })

  await check('version catalog resolves string/object libraries, bundles and keeps unknown symbols', async () => {
    const root = await project('catalog', {
      'gradle/libs.versions.toml': [
        '[versions]',
        'bar = "1.2.3"',
        '',
        '[libraries]',
        'foo-bar = { module = "org.example:foo-bar", version.ref = "bar" }',
        'some-lib = { group = "org.example", name = "some-lib", version = "4.5.6" }',
        'other-lib = "org.example:other-lib:7.8.9"',
        '',
        '[bundles]',
        'all = ["foo-bar", "other-lib"]',
        '',
      ].join('\n'),
      'build.gradle.kts': [
        'dependencies {',
        '    implementation(libs.foo.bar)',
        '    api(libs.some.lib)',
        '    compileOnly(libs.other.lib)',
        '    implementation(libs.bundles.all)',
        '    runtimeOnly(libs.missing.dep)',
        '}',
        '',
      ].join('\n'),
    })
    const report = await dependencyCheck(root)
    assert.ok(findDep(report, 'foo-bar', '1.2.3'))
    assert.ok(findDep(report, 'some-lib', '4.5.6'))
    assert.ok(findDep(report, 'other-lib', '7.8.9'))
    assert.equal(findDep(report, 'foo-bar', '1.2.3')?.group, 'org.example')
    assert.equal(
      report.data.dependencies.filter((dep) => dep.artifact === 'foo-bar' && dep.version === '1.2.3').length,
      2,
    )
    assert.equal(
      report.data.dependencies.filter((dep) => dep.artifact === 'foo-bar' && dep.configuration === 'implementation').length,
      2,
    )
    assert.ok(
      report.data.dependencies.some(
        (dep) => dep.kind === 'unresolved' && dep.symbol === 'libs.missing.dep' && dep.configuration === 'runtimeOnly',
      ),
    )
    assert.ok(findDep(report, 'missing.dep', '') === undefined)
    assert.equal(report.errors, 0)
  })

  await check('multi-loader Groovy root aggregates subprojects and keeps source files', async () => {
    const root = await project('cloth-like', {
      'settings.gradle': [
        "rootProject.name = 'cloth-like'",
        "include 'common', 'fabric', 'forge'",
        "project(':fabric').projectDir = file('fabric')",
        '',
      ].join('\n'),
      'gradle.properties': ['minecraft_version=1.21.1', 'mod_version=1.0.0', ''].join('\n'),
      'build.gradle': [
        'allprojects {',
        '    repositories { mavenCentral() }',
        '}',
        'subprojects {',
        '    dependencies {',
        "        implementation 'org.example:shared:1.0'",
        '    }',
        '}',
        '',
      ].join('\n'),
      'common/build.gradle': [
        'dependencies {',
        "    implementation 'org.example:common-only:1.0'",
        "    implementation 'org.example:different:1.0'",
        '}',
        '',
      ].join('\n'),
      'fabric/build.gradle': [
        'dependencies {',
        "    modImplementation 'org.example:fabric-only:2.0'",
        "    implementation 'org.example:different:1.2'",
        '}',
        '',
      ].join('\n'),
      'forge/build.gradle': [
        'dependencies {',
        "    modImplementation 'org.example:forge-only:3.0'",
        '}',
        '',
      ].join('\n'),
    })
    const report = await dependencyCheck(root)
    assert.ok(report.summary.startsWith('6 dependency declaration(s)'), report.summary)
    assert.equal(report.errors, 0)
    const shared = report.data.dependencies.filter((dep) => dep.artifact === 'shared' && dep.version === '1.0')
    assert.equal(shared.length, 1)
    assert.equal(shared[0]?.file, 'build.gradle')
    assert.equal(findDep(report, 'common-only', '1.0')?.file, 'common/build.gradle')
    assert.equal(findDep(report, 'fabric-only', '2.0')?.file, 'fabric/build.gradle')
    assert.equal(findDep(report, 'forge-only', '3.0')?.file, 'forge/build.gradle')
    assert.equal(findDep(report, 'forge-only', '3.0')?.module, 'forge')
    assert.deepEqual(report.data.buildFiles, [
      'build.gradle',
      'common/build.gradle',
      'fabric/build.gradle',
      'forge/build.gradle',
    ])
    const conflict = report.findings.find((finding) => finding.code === 'DEP_VERSION_CONFLICT')
    assert.ok(conflict, 'cross-module version difference should still be reported')
    assert.equal(conflict?.severity, 'warning')
    assert.ok(!report.findings.some((finding) => finding.code === 'DEP_LOADER_MIX'))
  })

  await check('Kotlin DSL multi-subproject with CamelCase includes and projectDir redirect is detected', async () => {
    const root = await project('jei-like', {
      'settings.gradle.kts': [
        'rootProject.name = "jei-like"',
        'include("Common", "Fabric", "NeoForge")',
        'project(":Common").projectDir = file("common")',
        '',
      ].join('\n'),
      'common/build.gradle.kts': [
        'dependencies {',
        '    implementation("org.example:shared-common:1.0")',
        '}',
        '',
      ].join('\n'),
      'Fabric/build.gradle.kts': [
        'dependencies {',
        '    implementation("org.example:fabric-loader:2.0")',
        '    implementation(project(":Common"))',
        '}',
        '',
      ].join('\n'),
      'NeoForge/build.gradle.kts': [
        'dependencies {',
        '    implementation("org.example:neoforge-loader:3.0")',
        '    implementation(project(":Common"))',
        '}',
        '',
      ].join('\n'),
    })
    const report = await dependencyCheck(root)
    assert.ok(report.summary.startsWith('5 dependency declaration(s)'), report.summary)
    assert.ok(!report.summary.startsWith('0 dependency declaration(s)'))
    assert.equal(report.errors, 0)
    assert.equal(findDep(report, 'shared-common', '1.0')?.file, 'common/build.gradle.kts')
    assert.equal(findDep(report, 'fabric-loader', '2.0')?.file, 'Fabric/build.gradle.kts')
    assert.equal(findDep(report, 'neoforge-loader', '3.0')?.file, 'NeoForge/build.gradle.kts')
    const projectDeps = report.data.dependencies.filter((dep) => dep.kind === 'project')
    assert.equal(projectDeps.length, 2)
    assert.ok(projectDeps.every((dep) => dep.symbol === 'project(":Common")'))
    assert.ok(!codes(report).includes('DEP_VERSION_CONFLICT'))
    assert.ok(report.data.buildFiles.includes('common/build.gradle.kts'))
    assert.ok(report.data.buildFiles.includes('Fabric/build.gradle.kts'))
    assert.ok(report.data.buildFiles.includes('NeoForge/build.gradle.kts'))
  })

  await check('existing Groovy single-module parsing and multiline named arguments remain compatible', async () => {
    const root = await project('groovy-single', {
      'build.gradle': [
        "plugins { id 'java' }",
        'dependencies {',
        "    implementation 'com.example:legacy:1.0'",
        '    api(',
        "        group: 'com.example',",
        "        name: 'groovyNamed',",
        "        version: '2.0'",
        '    )',
        "    /* implementation 'com.example:block-comment:9.0' */",
        '}',
        '',
      ].join('\n'),
    })
    const report = await dependencyCheck(root)
    assert.equal(report.data.dependencies.length, 2)
    assert.equal(findDep(report, 'legacy', '1.0')?.group, 'com.example')
    assert.equal(findDep(report, 'groovyNamed', '2.0')?.configuration, 'api')
    assert.equal(findDep(report, 'block-comment'), undefined)
    assert.equal(report.errors, 0)
    assert.ok(codes(report).includes('DEP_CLEAN'))
  })

  await check('malformed version catalog and empty submodule degrade gracefully without dropping symbols', async () => {
    const root = await project('broken', {
      'settings.gradle': ["include 'empty'", ''].join('\n'),
      'gradle/libs.versions.toml': [
        '[libraries',
        'broken = "org.example:broken:1.0"',
        '',
      ].join('\n'),
      'build.gradle.kts': [
        'dependencies {',
        '    implementation(libs.foo.bar)',
        '}',
        '',
      ].join('\n'),
    })
    await mkdir(path.join(root, 'empty'), { recursive: true })
    const report = await dependencyCheck(root)
    assert.equal(report.errors, 0)
    assert.ok(report.findings.some((finding) => finding.code === 'DEP_CATALOG_INVALID' && finding.severity === 'warning'))
    const unresolved = report.data.dependencies.find((dep) => dep.kind === 'unresolved')
    assert.ok(unresolved)
    assert.equal(unresolved?.symbol, 'libs.foo.bar')
    assert.equal(report.data.dependencies.length, 1)
    assert.deepEqual(report.data.buildFiles, ['build.gradle.kts'])
  })

  await check('single-module version conflicts remain errors', async () => {
    const root = await project('single-conflict', {
      'build.gradle': [
        'dependencies {',
        "    implementation 'org.example:lib:1.0'",
        "    implementation 'org.example:lib:2.0'",
        '}',
        '',
      ].join('\n'),
    })
    const report = await dependencyCheck(root)
    const conflict = report.findings.find((finding) => finding.code === 'DEP_VERSION_CONFLICT')
    assert.ok(conflict)
    assert.equal(conflict?.severity, 'error')
    assert.equal(report.errors, 1)
    assert.ok(codes(report).includes('DEP_DUPLICATE'))
  })
} finally {
  await rm(base, { recursive: true, force: true })
}

console.log(`v4.3.0 gradle deps: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
