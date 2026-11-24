/**
 * Test scaffolding: plain JUnit 5 templates plus a loader-agnostic "game test"
 * skeleton the author is expected to finish.
 *
 * Nothing is executed here. The generated tests are a starting point that
 * compiles once the mod has a test source set and JUnit on the classpath.
 */

import path from 'node:path'

import type { ModTarget } from '../author/targets.js'
import { javaClassName, parseJava, readTextFile, walkFiles, writeTextFile } from './javasource.js'
import type { Finding, WrittenFile } from './types.js'

export interface TestGenerationResult {
  files: WrittenFile[]
  findings: Finding[]
  warnings: string[]
  /** Classes that were looked at but skipped (e.g. mixins, inner classes). */
  skipped: string[]
}

export interface TestGenerationOptions {
  root: string
  target: ModTarget
  /** Explicit class to test; when omitted the first few public classes are used. */
  className?: string
  /** `unit` = JUnit only, `game` = JUnit + game-test skeleton, `both` = both files. */
  kind?: 'unit' | 'game' | 'both'
  outputDir?: string
  maxClasses?: number
  dryRun?: boolean
  overwrite?: boolean
}

function packageDir(packageName: string): string {
  return packageName.split('.').join('/')
}

function tomlDependencyBlock(target: ModTarget): string[] {
  const lines: string[] = []
  lines.push('    // JUnit 5 — the version below is the line used by Forge/NeoForge templates.')
  lines.push('    testImplementation platform("org.junit:junit-bom:5.10.2")')
  lines.push('    testImplementation "org.junit.jupiter:junit-jupiter"')
  lines.push('    testRuntimeOnly "org.junit.platform:junit-platform-launcher"')
  lines.push('    testImplementation "org.assertj:assertj-core:3.25.3"')
  if (target.loader === 'neoforge') {
    lines.push('    // NeoForge exposes the game-test framework from the same userdev dependency.')
  }
  lines.push('    // Source set: make sure `src/test/java` exists and `test { useJUnitPlatform() }` is set.')
  return lines
}

function unitTestSource(packageName: string, className: string): string {
  return `package ${packageName};

import static org.junit.jupiter.api.Assertions.assertNotNull;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Unit tests for {@link ${className}}.
 *
 * These tests must not touch the Minecraft runtime: anything that needs a
 * server/client belongs in the game-test skeleton instead.
 */
class ${className}Test {

    @Test
    @DisplayName("placeholder: replace with a real assertion")
    void scaffoldCompiles() {
        assertNotNull(${className}.class);
    }
}
`
}

function gameTestSource(packageName: string, className: string, modId: string): string {
  return `package ${packageName};

import net.minecraft.gametest.framework.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;

/**
 * Game-test skeleton for {@link ${className}}.
 *
 * Register the test class in the loader's test configuration; the annotations
 * below are the vanilla framework's, which both Forge and NeoForge re-export.
 * Batch/template coordinates are examples and must be replaced.
 */
public final class ${className}GameTests {

    private static final String MOD_ID = "${modId}";

    private ${className}GameTests() {
    }

    @GameTest(template = MOD_ID + ":empty")
    public static void placeholder(GameTestHelper helper) {
        // Arrange: place blocks with helper.setBlock(...)
        // Act: run the code under test
        // Assert:
        helper.succeed();
    }
}
`
}

function buildGradleSnippet(target: ModTarget): string {
  return [
    '// Append to build.gradle (inside the dependencies block):',
    ...tomlDependencyBlock(target),
  ].join('\n')
}

/** Generate JUnit / game-test sources for the classes of a project. */
export async function generateTests(options: TestGenerationOptions): Promise<TestGenerationResult> {
  const kind = options.kind ?? 'both'
  const files = await walkFiles(options.root, (relative) => relative.endsWith('.java'))
  const candidates: Array<{ packageName: string; name: string; relative: string }> = []
  const skipped: string[] = []

  for (const relative of files) {
    const text = await readTextFile(path.join(options.root, relative))
    if (text === undefined) continue
    const parsed = parseJava(relative, text)
    const type = parsed.types[0]
    if (type === undefined) continue
    const fqcn = javaClassName(relative)
    if (/mixin/i.test(relative)) {
      skipped.push(fqcn)
      continue
    }
    if (type.kind !== 'class') continue
    if (!/public/.test(type.modifiers)) continue
    candidates.push({ packageName: parsed.packageName, name: type.name, relative })
  }

  const globals = candidates.filter((entry) => entry.packageName !== '')
  const target = options.className === undefined
    ? globals.slice(0, options.maxClasses ?? 3)
    : globals.filter((entry) => entry.name === options.className || entry.relative.endsWith(`${options.className}.java`))

  const findings: Finding[] = []
  const written: WrittenFile[] = []

  if (target.length === 0) {
    findings.push({
      severity: 'error',
      code: 'NO_TEST_TARGET',
      message: options.className === undefined
        ? 'No public class with a package declaration was found to test.'
        : `Class "${options.className}" was not found.`,
      suggestion: 'Pass className with the simple name of an existing public class.',
    })
    return { files: written, findings, warnings: [], skipped }
  }

  for (const entry of target) {
    const directory = options.outputDir ?? path.join(options.root, 'src/test/java', packageDir(entry.packageName))
    const testPath = path.join(directory, `${entry.name}Test.java`)
    if (kind === 'unit' || kind === 'both') {
      const outcome = await writeTextFile(testPath, unitTestSource(entry.packageName, entry.name), { overwrite: options.overwrite === true })
      written.push({ path: testPath, bytes: outcome.bytes, action: options.dryRun === true ? 'skipped' : outcome.action })
    }
    if (kind === 'game' || kind === 'both') {
      const gamePath = path.join(directory, `${entry.name}GameTests.java`)
      const modId = path.basename(path.resolve(options.root)).toLowerCase().replace(/[^a-z0-9_]/g, '_')
      const outcome = await writeTextFile(gamePath, gameTestSource(entry.packageName, entry.name, modId), { overwrite: options.overwrite === true })
      written.push({ path: gamePath, bytes: outcome.bytes, action: options.dryRun === true ? 'skipped' : outcome.action })
    }
    findings.push({
      severity: 'info',
      code: 'TEST_GENERATED',
      message: `Generated ${kind} test scaffold for ${entry.packageName}.${entry.name}`,
      suggestion: 'Replace the placeholder assertion; the scaffold only proves the test source set compiles.',
    })
  }

  return {
    files: written,
    findings,
    skipped,
    warnings: [
      'The generated tests use the vanilla game-test annotations; register them with the loader before running.',
      buildGradleSnippet(options.target),
      'No download happens here: JUnit and the loader must already be available to Gradle.',
    ],
  }
}
