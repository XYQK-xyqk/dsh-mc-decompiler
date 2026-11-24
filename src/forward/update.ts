/**
 * `update-check` — generate a version-check service for Modrinth or GitHub.
 *
 * The class only performs the lookup and returns the newest tag; wiring it to a
 * keybind, command or config screen is the mod's decision. It never phones home
 * on its own, and the URL, user agent and current version are all constants the
 * author edits (or the generator fills from `version` in gradle.properties).
 */

import path from 'node:path'

import { DecompileError } from '../core/errors.js'
import { finishReport, makeReport, type ModuleReport } from '../common/module.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import type { ForwardToolArgs } from './schema.js'
import { detectModId, detectPackageFromTree, javaSourcePath, normalizeSlashes, pathExists, readTextFileSafe, toPascalCase, writeGenerated } from './util.js'

function currentVersionFrom(gradleProperties: string | null): string {
  if (gradleProperties === null) return '0.1.0'
  return /^\s*(?:mod_version|version)\s*=\s*([\w.+-]+)\s*$/m.exec(gradleProperties)?.[1] ?? '0.1.0'
}

function modrinthEndpoint(slug: string, loader: string, mcVersion: string): string {
  const loaders = encodeURIComponent(`["${loader === 'forge' ? 'forge' : 'neoforge'}"]`)
  const games = encodeURIComponent(`["${mcVersion}"]`)
  return `https://api.modrinth.com/v2/project/${slug}/version?loaders=${loaders}&game_versions=${games}`
}

function updateSource(options: {
  pkg: string
  className: string
  modId: string
  currentVersion: string
  endpoint: string
  source: 'modrinth' | 'github'
}): string {
  const parse =
    options.source === 'modrinth'
      ? `            final JsonElement element = JsonParser.parseString(body);
            if (!element.isJsonArray() || element.getAsJsonArray().isEmpty()) {
                return Optional.empty();
            }
            return Optional.ofNullable(element.getAsJsonArray().get(0).getAsJsonObject())
                .map(version -> version.get("version_number").getAsString());`
      : `            final JsonElement element = JsonParser.parseString(body);
            if (!element.isJsonObject()) {
                return Optional.empty();
            }
            final JsonElement tag = element.getAsJsonObject().get("tag_name");
            return tag == null ? Optional.empty() : Optional.of(tag.getAsString().replaceFirst("^v", ""));`

  return `package ${options.pkg};

import com.google.gson.JsonElement;
import com.google.gson.JsonParser;
import net.minecraft.network.chat.Component;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;

/**
 * Update lookup for ${options.modId}.
 *
 * <p>It performs one GET and returns the newest published version. Nothing calls
 * it automatically: hook it to a command, a keybind or a config-screen button so
 * players only check when they ask.
 *
 * <p>The request carries a User-Agent (Modrinth and GitHub both reject requests
 * without one) and a timeout, and every failure path returns empty rather than
 * throwing into the game thread.
 */
public final class ${options.className} {
    /** Edit this to match the project slug / owner+repo. */
    private static final String ENDPOINT = "${options.endpoint}";

    /** Bumped by hand or generated from gradle.properties. */
    private static final String CURRENT_VERSION = "${options.currentVersion}";

    private static final HttpClient CLIENT = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(10))
        .build();

    private ${options.className}() {
    }

    /** Empty means "no answer" (offline, rate limited, or no release yet). */
    public static CompletableFuture<Optional<String>> latestVersion() {
        final HttpRequest request = HttpRequest.newBuilder(URI.create(ENDPOINT))
            .timeout(Duration.ofSeconds(10))
            .header("User-Agent", "${options.modId}/update-check")
            .header("Accept", "application/json")
            .GET()
            .build();

        return CLIENT.sendAsync(request, HttpResponse.BodyHandlers.ofString())
            .thenApply(response -> {
                if (response.statusCode() != 200) {
                    return Optional.<String>empty();
                }
                return parse(response.body());
            })
            .exceptionally(error -> Optional.empty());
    }

    private static Optional<String> parse(String body) {
        try {
${parse}
        } catch (RuntimeException error) {
            return Optional.empty();
        }
    }

    /** True when the published version is newer than the one in this build. */
    public static boolean isNewer(String latest) {
        return compare(latest, CURRENT_VERSION) > 0;
    }

    public static Component message(String latest) {
        return Component.translatable("update.${options.modId}.available", latest, CURRENT_VERSION);
    }

    /** Numeric-aware compare: 1.10 beats 1.9, missing parts count as zero. */
    static int compare(String left, String right) {
        final String[] a = left.split("[.+-]");
        final String[] b = right.split("[.+-]");
        final int length = Math.max(a.length, b.length);
        for (int index = 0; index < length; index += 1) {
            final int x = index < a.length ? parsePart(a[index]) : 0;
            final int y = index < b.length ? parsePart(b[index]) : 0;
            if (x != y) {
                return Integer.compare(x, y);
            }
        }
        return 0;
    }

    private static int parsePart(String part) {
        try {
            return Integer.parseInt(part);
        } catch (NumberFormatException error) {
            return 0;
        }
    }
}
`
}

export async function runUpdateCheck(args: ForwardToolArgs): Promise<ModuleReport> {
  const modId = args.modId ?? (await detectModId(args.root))
  if (modId === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', `cannot derive the mod id under ${args.root}`, {
      hint: 'Pass modId explicitly, or add `mod_id=` to gradle.properties.',
    })
  }
  const mainPackage = (await detectPackageFromTree(args.root)) ?? `com.example.${modId}`
  const pkg = `${mainPackage}.update`
  const className = `${toPascalCase(modId)}UpdateChecker`
  const gradleProperties = await readTextFileSafe(path.join(args.root, 'gradle.properties'))
  const currentVersion = currentVersionFrom(gradleProperties)
  const mcVersion = args.target.split(' ')[1] ?? '1.21.1'
  const report = makeReport('update-check', args.root, '', COPYRIGHT_NOTICE)

  const file = javaSourcePath(args.root, pkg, className)
  if (!args.overwrite && (await pathExists(file))) {
    report.findings.push({
      file,
      severity: 'warning',
      code: 'FILE_EXISTS',
      message: `${normalizeSlashes(path.relative(args.root, file))} already exists`,
      suggestion: 'Pass overwrite: true to replace it.',
    })
    return finishReport(report)
  }

  // The generator cannot know the project slug / repo, so it derives the URL shape
  // and leaves the slug placeholder in place of inventing one.
  const endpoint =
    args.updateSource === 'modrinth'
      ? modrinthEndpoint(modId.replace(/_/g, '-'), args.loader, mcVersion)
      : `https://api.github.com/repos/OWNER/REPO/releases/latest`

  const source = updateSource({ pkg, className, modId, currentVersion, endpoint, source: args.updateSource })
  const outcome = await writeGenerated(file, source, { dryRun: args.dryRun, overwrite: args.overwrite })
  report.files.push(outcome)

  report.summary = `${args.updateSource} update checker ${className} ${args.dryRun ? 'planned' : 'written'} (current ${currentVersion})`
  report.findings.push({
    file,
    severity: 'info',
    code: 'UPDATE_CHECK_GENERATED',
    message: `update checker generated against ${args.updateSource}`,
  })
  if (endpoint.includes('OWNER/REPO')) {
    report.findings.push({
      file,
      severity: 'warning',
      code: 'UPDATE_URL_PLACEHOLDER',
      message: 'the GitHub endpoint still contains OWNER/REPO',
      suggestion: 'Replace it with your real repository before shipping.',
    })
  }
  report.notes.push(
    'Keep the check opt-in: call it from a command or config button, never from the mod constructor — a network call at startup blocks the game thread.',
  )
  report.notes.push('Gson is already on the classpath in Forge/NeoForge, so no extra dependency is needed.')
  report.notes.push(
    'This is a runtime lookup. The loader\'s `updateJSONURL` in mods.toml is a different mechanism (it expects the loader\'s own JSON shape) — use one or the other.',
  )
  report.nextSteps.push('Add the "update.<modid>.available" lang key to every locale you ship.')
  report.data = {
    source: args.updateSource,
    className,
    package: pkg,
    endpoint,
    currentVersion,
    mcVersion,
    path: outcome.path,
    dryRun: args.dryRun,
  }
  return finishReport(report)
}
