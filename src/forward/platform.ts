/**
 * `platform-wrapper` — one business layer, three loaders.
 *
 * The generated shape is a service-loaded seam, not a big `if (loader)` switch:
 *
 *   common  platform/IPlatform.java   the interface the business code calls
 *   common  platform/Platform.java    the holder that resolves one implementation
 *   forge   platform/ForgePlatform.java
 *   neoforge platform/NeoForgePlatform.java
 *   fabric  platform/FabricPlatform.java
 *   <loader>/src/main/resources/META-INF/services/<pkg>.platform.IPlatform
 *
 * `ServiceLoader` is deliberate: it needs no registry API from any loader, so the
 * common source set stays free of loader imports — which is the only way a single
 * business class can be compiled against all three.
 */

import { join } from 'node:path'

import { COPYRIGHT_NOTICE } from '../copyright.js'
import { finishReport, makeReport, type ModuleFinding, type ModuleReport } from '../common/module.js'
import { detectModId, detectPackageFromTree, pathExists, toPascalCase, writeGenerated } from './util.js'
import type { ForwardToolArgs } from './schema.js'

function finding(
  severity: ModuleFinding['severity'],
  code: string,
  message: string,
  extra: Partial<ModuleFinding> = {},
): ModuleFinding {
  return { severity, code, message, ...extra }
}

const LOADER_NAMES: Record<string, string> = {
  forge: 'Forge',
  neoforge: 'NeoForge',
  fabric: 'Fabric',
}

function interfaceSource(pkg: string, modId: string): string {
  return `package ${pkg}.platform;

import java.nio.file.Path;

/**
 * The only platform surface the business code may touch.
 *
 * Everything else — registries, events, network channels, config screens — stays
 * in the loader-specific module. Implementations are discovered with
 * {@link java.util.ServiceLoader}, so this interface must not import any loader
 * class: that is what lets one source set compile against all of them.
 */
public interface IPlatform {
    /** Human-readable loader name, for logs and the F3 debug line. */
    String loaderName();

    /** True when the given mod id is present at runtime. */
    boolean isModLoaded(String modId);

    /** The loader's config directory. */
    Path configDirectory();

    /** True on a dedicated server. */
    boolean isDedicatedServer();

    /** The id this mod was built for. */
    default String modId() {
        return "${modId}";
    }
}
`
}

function holderSource(pkg: string): string {
  return `package ${pkg}.platform;

import java.util.ServiceLoader;

/**
 * Resolves the single {@link IPlatform} implementation for the current loader.
 *
 * The instance is found once and cached: which loader is running cannot change
 * after launch, and a service lookup on every call would be a needless cost in
 * tick code.
 */
public final class Platform {
    private static volatile IPlatform instance;

    private Platform() {
    }

    public static IPlatform get() {
        IPlatform local = instance;
        if (local == null) {
            synchronized (Platform.class) {
                local = instance;
                if (local == null) {
                    local = ServiceLoader.load(IPlatform.class)
                            .findFirst()
                            .orElseThrow(() -> new IllegalStateException(
                                    "No IPlatform implementation on the classpath: the loader module's "
                                            + "META-INF/services entry is missing."));
                    instance = local;
                }
            }
        }
        return local;
    }

    /** For tests: install a fake platform, or pass null to reset. */
    public static void override(IPlatform platform) {
        instance = platform;
    }
}
`
}

function implSource(pkg: string, loader: string, _modId: string): string {
  const className = `${LOADER_NAMES[loader] ?? loader}Platform`
  if (loader === 'fabric') {
    return `package ${pkg}.platform;

import java.nio.file.Path;

import net.fabricmc.loader.api.FabricLoader;

/** Fabric implementation of {@link IPlatform}. */
public final class ${className} implements IPlatform {
    @Override
    public String loaderName() {
        return "fabric";
    }

    @Override
    public boolean isModLoaded(String modId) {
        return FabricLoader.getInstance().isModLoaded(modId);
    }

    @Override
    public Path configDirectory() {
        return FabricLoader.getInstance().getConfigDir();
    }

    @Override
    public boolean isDedicatedServer() {
        // Fabric has no Dist enum; the environment type is the equivalent signal.
        return FabricLoader.getInstance().getEnvironmentType() == net.fabricmc.api.EnvType.SERVER;
    }
}
`
  }
  const distCall =
    loader === 'forge'
      ? 'net.minecraftforge.fml.loading.FMLLoader.getDist() == net.minecraftforge.api.distmarker.Dist.DEDICATED_SERVER'
      : 'net.neoforged.fml.loading.FMLEnvironment.dist == net.neoforged.api.distmarker.Dist.DEDICATED_SERVER'
  return `package ${pkg}.platform;

import java.nio.file.Path;

${loader === 'forge' ? 'import net.minecraftforge.fml.ModList;\nimport net.minecraftforge.fml.loading.FMLPaths;' : 'import net.neoforged.fml.ModList;\nimport net.neoforged.fml.loading.FMLPaths;'}

/** ${LOADER_NAMES[loader] ?? loader} implementation of {@link IPlatform}. */
public final class ${className} implements IPlatform {
    @Override
    public String loaderName() {
        return "${loader}";
    }

    @Override
    public boolean isModLoaded(String modId) {
        return ModList.get().isLoaded(modId);
    }

    @Override
    public Path configDirectory() {
        return FMLPaths.CONFIGDIR.get();
    }

    @Override
    public boolean isDedicatedServer() {
        return ${distCall};
    }
}
`
}

function docsSource(pkg: string, modId: string, loaders: string[], mcVersion: string): string {
  const lines = [
    `# Platform wrapper (${modId})`,
    '',
    'One business layer, three loaders. Generated by `mc_mod_forward mode="platform-wrapper"`.',
    '',
    '## What is where',
    '',
    '| path | role |',
    '| --- | --- |',
    `| \`common/src/main/java/${pkg.replace(/\./g, '/')}/platform/IPlatform.java\` | the seam: the only loader-agnostic platform surface |`,
    `| \`common/src/main/java/${pkg.replace(/\./g, '/')}/platform/Platform.java\` | resolves one implementation via \`ServiceLoader\` |`,
  ]
  for (const loader of loaders) {
    const name = `${LOADER_NAMES[loader] ?? loader}Platform`
    lines.push(`| \`${loader}/src/main/java/${pkg.replace(/\./g, '/')}/platform/${name}.java\` | ${loader} implementation |`)
    lines.push(`| \`${loader}/src/main/resources/META-INF/services/${pkg}.platform.IPlatform\` | tells \`ServiceLoader\` which class to use |`)
  }
  lines.push(
    '',
    '## Wiring',
    '',
    '1. The service file must contain exactly one line — the fully qualified implementation class:',
    '',
    '```text',
    `${pkg}.platform.${LOADER_NAMES[loaders[0]] ?? 'Forge'}Platform`,
    '```',
    '',
    '2. Every loader module must see the common sources. In a multi-project build that is',
    '   `sourceSets.main { java.srcDirs += project(":common").file("src/main/java") }`, which is already',
    '   set up by `mc_mod_forward mode="multiloader"`.',
    '',
    '3. Business code calls `Platform.get().isModLoaded("jei")` and nothing else. If a feature needs a',
    '   loader API, add a method here and implement it three times — do not import a loader class into common.',
    '',
    '4. In tests, `Platform.override(fake)` avoids needing a loader at all. That is the reason the seam',
    '   exists: unit tests of business logic must not need Minecraft.',
    '',
    '## Loaders covered',
    '',
    `- ${loaders.join('\n- ')} (Minecraft ${mcVersion})`,
    '',
    '## Not generated',
    '',
    '- Registry and event wiring per loader — those are loader-specific by nature and belong in each module.',
    '- Network channels: Forge/NeoForge use \`SimpleChannel\`, Fabric uses its own payload API. Keep the payload',
    '  classes in `common` and the channel setup in each loader module.',
  )
  return `${lines.join('\n')}\n`
}

export async function runPlatformWrapper(args: ForwardToolArgs, signal?: AbortSignal): Promise<ModuleReport> {
  const root = args.root
  const report = makeReport('platform-wrapper', root, '', COPYRIGHT_NOTICE)
  const modId = await detectModId(root)
  if (modId === undefined) {
    report.findings.push(
      finding('error', 'PLATFORM_NO_MOD_ID', 'no mod id found, so the wrapper cannot be named', {
        suggestion: 'Add `mod_id=your_mod` to gradle.properties (or `modId` to the mods.toml).',
      }),
    )
    report.summary = 'no mod id'
    report.data = { modId: null, loaders: args.loaders, files: 0, tables: [] }
    return finishReport(report)
  }

  const mainPackage = (await detectPackageFromTree(root)) ?? `com.example.${modId}`
  const pkg = `${mainPackage}.platform`
  const loaders = args.loaders.length > 0 ? args.loaders : ['forge', 'neoforge', 'fabric']
  const mcVersion = args.target.split(' ')[1] ?? '1.21.1'

  const writes: Array<{ path: string; text: string }> = [
    { path: join(root, 'common', 'src', 'main', 'java', ...pkg.split('.'), 'IPlatform.java'), text: interfaceSource(mainPackage, modId) },
    { path: join(root, 'common', 'src', 'main', 'java', ...pkg.split('.'), 'Platform.java'), text: holderSource(mainPackage) },
    { path: join(root, 'docs', 'PLATFORM.md'), text: docsSource(mainPackage, modId, loaders, mcVersion) },
  ]
  for (const loader of loaders) {
    const name = `${LOADER_NAMES[loader] ?? loader}Platform`
    writes.push({
      path: join(root, loader, 'src', 'main', 'java', ...pkg.split('.'), `${name}.java`),
      text: implSource(mainPackage, loader, modId),
    })
    writes.push({
      path: join(root, loader, 'src', 'main', 'resources', 'META-INF', 'services', `${pkg}.IPlatform`),
      text: `${pkg}.${name}\n`,
    })
  }

  let aborted = false
  for (const write of writes) {
    if (signal?.aborted === true) {
      aborted = true
      break
    }
    if (args.className !== undefined && !write.path.includes(args.className)) continue
    // Plan mode reports what it would write, so existence must be checked before
    // the call: `skipped` from writeGenerated means "dry run", not "already there".
    const existed = await pathExists(write.path)
    if (existed && args.overwrite !== true) {
      report.findings.push(finding('warning', 'PLATFORM_FILE_EXISTS', `left the existing file alone: ${write.path}`, {
        file: write.path,
        suggestion: 'Pass overwrite: true to replace it, or delete the stale wrapper first.',
      }))
      continue
    }
    const outcome = await writeGenerated(write.path, write.text, { dryRun: args.dryRun, overwrite: args.overwrite })
    if (outcome.action !== 'unchanged') report.files.push(outcome)
  }

  if (aborted) report.notes.push('the call was aborted part-way; files written before the abort are listed above')

  const written = report.files.length
  if (written === 0 && report.findings.length === 0) {
    report.findings.push(finding('info', 'PLATFORM_NOTHING_TO_DO', 'every wrapper file already existed; pass overwrite: true to replace them'))
  } else if (written > 0) {
    report.findings.push(finding('info', 'PLATFORM_WRAPPER_GENERATED', `${loaders.length} loader implementation(s) plus the shared seam`, {
      suggestion: 'Fill in the service files if your build merges source sets, then call Platform.get() from business code only.',
    }))
  }

  const implNames = loaders.map((loader) => `${LOADER_NAMES[loader] ?? loader}Platform`)
  report.summary = `${written} file(s) for ${implNames.join(' / ')} in ${args.dryRun ? 'plan' : 'write'} mode`
  report.data = {
    modId,
    mainPackage,
    loaders,
    interfaceFqcn: `${pkg}.IPlatform`,
    implementations: implNames,
    files: report.files.length,
    tables: [
      { title: 'Implementations', headers: ['loader', 'class', 'service file'], rows: loaders.map((loader, index) => [loader, implNames[index] ?? '', `META-INF/services/${pkg}.IPlatform`]) },
      { title: 'Seam surface', headers: ['method', 'why'], rows: [
        ['loaderName()', 'logs and F3 without a loader import'],
        ['isModLoaded(id)', 'soft dependencies'],
        ['configDirectory()', 'one config path across loaders'],
        ['isDedicatedServer()', 'side checks without Dist'],
      ] },
    ],
  }
  report.nextSteps.push('Business code must only touch Platform.get(): if a loader import appears in the common source set, the seam has leaked.')
  report.nextSteps.push('A unit test can call Platform.override(fake) — no loader and no Minecraft needed.')
  return finishReport(report)
}

/** Exported for the tests: the class name a loader maps to. */
export function platformClassName(loader: string): string {
  return `${LOADER_NAMES[loader] ?? toPascalCase(loader)}Platform`
}