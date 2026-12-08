/**
 * `mc_mod_forward` dispatcher — one function per generator, no shared state.
 */

import { DecompileError } from '../core/errors.js'
import type { ModuleReport } from '../common/module.js'
import type { ForwardToolArgs } from './schema.js'
import { runTranslate } from './translate.js'
import { runJei } from './jei.js'
import { runDatapack } from './datapack.js'
import { runConfig } from './configfile.js'
import { runDependencyCheck, runReleaseCheck } from './checks.js'
import { runUpdateCheck } from './update.js'
import { runMultiloader } from './multiloader.js'
import { runConfigDrift } from './drift.js'
import { runRegistryGraph } from './registry.js'
import { runPlatformWrapper } from './platform.js'
import { runSemanticMigrate } from './semantic-migrate.js'
import { runBranchTests } from './branchtests.js'
import { runPerfScan } from './perf.js'
import { runPackOptimize } from './packing.js'
import { runBuildMatrix } from './engineering/matrix.js'
import { runCiPipeline } from './engineering/ci.js'
import { runSemver } from './engineering/semver.js'
import { runSplitModules } from './engineering/split.js'
import { runApiCompat } from './engineering/apicompat.js'
import { runMkdocs } from './engineering/mkdocs.js'
import { runRefactorPatch } from './engineering/refactor.js'
import { runCrossPlatformPrecheck } from './engineering/compat.js'
import { runRecipeAudit } from './recipes.js'

export interface RunForwardContext {
  signal?: AbortSignal
}

/**
 * The forward tool's entry point.
 *
 * v3.0.0: the parsed arguments may carry deprecation notes (an old spelling that
 * still worked). They are appended to the report so the caller learns the new
 * name from the thing it already reads, instead of from a doc it will not open.
 */
export async function runForward(args: ForwardToolArgs, context: RunForwardContext = {}): Promise<ModuleReport> {
  const report = await dispatchForward(args, context)
  if (args.notes.length > 0) report.notes.push(...args.notes)
  return report
}

async function dispatchForward(args: ForwardToolArgs, context: RunForwardContext = {}): Promise<ModuleReport> {
  const signal = context.signal
  switch (args.mode) {
    case 'translate':
      return runTranslate(args)
    case 'jei':
      return runJei(args)
    case 'datapack':
      return runDatapack(args)
    case 'config':
      return runConfig(args)
    case 'dependency-check':
      return runDependencyCheck(args)
    case 'update-check':
      return runUpdateCheck(args)
    case 'multiloader':
      return runMultiloader(args)
    case 'release-check':
      return runReleaseCheck(args)
    case 'registry-graph':
      return runRegistryGraph(args, signal)
    case 'config-drift':
      return runConfigDrift(args, signal)
    case 'platform-wrapper':
      return runPlatformWrapper(args, signal)
    case 'semantic-migrate':
      return runSemanticMigrate(args, signal)
    case 'branch-tests':
      return runBranchTests(args, signal)
    case 'perf-scan':
      return runPerfScan(args, signal)
    case 'pack-optimize':
      return runPackOptimize(args, signal)
    case 'build-matrix':
      return runBuildMatrix(args, signal)
    case 'ci-pipeline':
      return runCiPipeline(args, signal)
    case 'semver':
      return runSemver(args, signal)
    case 'split-modules':
      return runSplitModules(args, signal)
    case 'api-compat':
      return runApiCompat(args, signal)
    case 'mkdocs':
      return runMkdocs(args, signal)
    case 'refactor-patch':
      return runRefactorPatch(args, signal)
    case 'cross-platform-precheck':
      return runCrossPlatformPrecheck(args, signal)
    case 'recipe-audit':
      return runRecipeAudit(args, signal)
    default:
      throw new DecompileError('E_BAD_ARGUMENT', `unsupported forward mode: ${String(args.mode)}`)
  }
}
