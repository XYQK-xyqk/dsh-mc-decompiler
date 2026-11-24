/**
 * `jei` — generate a recipe-viewer plugin class for JEI or EMI.
 *
 * Both viewers discover plugins by annotation on Forge/NeoForge
 * (`@JeiPlugin`, `@EmiEntrypoint`), so the class is the whole registration.
 * The generated body is a compile-ready starting point: the hooks are empty and
 * marked with TODOs rather than filled with invented recipe code.
 */

import path from 'node:path'

import { DecompileError } from '../core/errors.js'
import { finishReport, makeReport, type ModuleReport } from '../common/module.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import type { ForwardToolArgs } from './schema.js'
import { detectModId, detectPackageFromTree, javaSourcePath, normalizeSlashes, pathExists, resourceLocationExpr, toPascalCase, writeGenerated } from './util.js'

function jeiTemplate(options: { pkg: string; className: string; modId: string; mcVersion: string; displayName: string }): string {
  // The plugin id expression follows the target: 1.20.1/1.20.4 still construct a
  // ResourceLocation, 1.20.5+ uses the factory.
  const loc = resourceLocationExpr(options.mcVersion, options.modId, 'jei_plugin')
  return `package ${options.pkg};

import mezz.jei.api.IModPlugin;
import mezz.jei.api.JeiPlugin;
import mezz.jei.api.registration.IRecipeRegistration;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;

/**
 * JEI integration for ${options.displayName}.
 *
 * <p>JEI finds this class by scanning for {@code @JeiPlugin}; there is nothing
 * else to register. Add this mod to the {@code jei} dependency in
 * {@code META-INF/mods.toml} / {@code neoforge.mods.toml} so JEI loads first.
 */
@JeiPlugin
public final class ${options.className} implements IModPlugin {
    private static final ResourceLocation UID = ${loc};

    @Override
    public ResourceLocation getPluginUid() {
        return UID;
    }

    @Override
    public void registerRecipes(IRecipeRegistration registration) {
        // TODO: describe items that have no crafting path in JEI.
        registration.addIngredientInfo(
            new ItemStack(Items.STONE),
            Component.translatable("jei.${options.modId}.example"));
    }
}
`
}

function emiTemplate(options: { pkg: string; className: string; modId: string; displayName: string; mcVersion: string }): string {
  const categoryId = resourceLocationExpr(options.mcVersion, options.modId, 'example')
  return `package ${options.pkg};

import dev.emi.emi.api.EmiEntrypoint;
import dev.emi.emi.api.EmiPlugin;
import dev.emi.emi.api.EmiRegistry;
import dev.emi.emi.api.recipe.EmiRecipeCategory;
import dev.emi.emi.api.stack.EmiStack;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.world.item.Items;

/**
 * EMI integration for ${options.displayName}.
 *
 * <p>On Forge and NeoForge EMI scans for {@code @EmiEntrypoint}, so the
 * annotation below is the registration. A Fabric build needs the same class
 * name in the {@code emi} entrypoint of {@code fabric.mod.json} instead.
 */
@EmiEntrypoint
public final class ${options.className} implements EmiPlugin {
    public static final ResourceLocation CATEGORY_ID = ${categoryId};

    public static final EmiRecipeCategory EXAMPLE_CATEGORY =
        new EmiRecipeCategory(CATEGORY_ID, EmiStack.of(Items.CRAFTING_TABLE));

    @Override
    public void register(EmiRegistry registry) {
        registry.addCategory(EXAMPLE_CATEGORY);
        registry.addWorkstation(EXAMPLE_CATEGORY, EmiStack.of(Items.CRAFTING_TABLE));

        // TODO: iterate your recipe type and call registry.addRecipe(new MyEmiRecipe(...)).
    }
}
`
}

export async function runJei(args: ForwardToolArgs): Promise<ModuleReport> {
  const modId = args.modId ?? (await detectModId(args.root))
  if (modId === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', `cannot derive the mod id under ${args.root}`, {
      hint: 'Pass modId explicitly, or add `mod_id=` to gradle.properties.',
    })
  }
  const mainPackage = (await detectPackageFromTree(args.root)) ?? `com.example.${modId}`
  const pkg = `${mainPackage}.compat`
  const suffix = args.integration === 'emi' ? 'EmiPlugin' : 'JeiPlugin'
  const className = `${toPascalCase(modId)}${suffix}`
  const displayName = toPascalCase(modId)

  if (args.target.startsWith('forge') && args.integration === 'emi') {
    // EMI ships for Forge too; keep the note instead of refusing.
  }

  const report = makeReport('jei', args.root, '', COPYRIGHT_NOTICE)
  if (args.target.startsWith('fabric')) {
    report.findings.push({
      severity: 'error',
      code: 'TARGET_UNSUPPORTED',
      message: 'fabric targets are not supported by this generator',
      suggestion: 'Pick one of the Forge/NeoForge targets.',
    })
    return finishReport(report)
  }

  const file = javaSourcePath(args.root, pkg, className)
  if (!args.overwrite && (await pathExists(file))) {
    report.findings.push({
      file,
      severity: 'warning',
      code: 'FILE_EXISTS',
      message: `${normalizeSlashes(path.relative(args.root, file))} already exists`,
      suggestion: 'Pass overwrite: true to replace it, or name a different integration.',
    })
    return finishReport(report)
  }

  const mcVersion = args.target.split(' ')[1] ?? '1.21.1'
  const source =
    args.integration === 'emi'
      ? emiTemplate({ pkg, className, modId, displayName, mcVersion })
      : jeiTemplate({ pkg, className, modId, mcVersion, displayName })

  const outcome = await writeGenerated(file, source, { dryRun: args.dryRun, overwrite: args.overwrite })
  report.files.push(outcome)
  report.summary = `${args.integration.toUpperCase()} plugin ${className} ${args.dryRun ? 'planned' : 'written'}`

  report.findings.push({
    file,
    severity: 'info',
    code: args.integration === 'emi' ? 'EMI_PLUGIN_GENERATED' : 'JEI_PLUGIN_GENERATED',
    message:
      args.integration === 'emi'
        ? 'EMI plugin generated with @EmiEntrypoint; Forge/NeoForge discover it by annotation.'
        : 'JEI plugin generated with @JeiPlugin; JEI discovers it by annotation.',
  })
  report.notes.push(
    args.integration === 'emi'
      ? 'Add a compile-only EMI dependency (modApi) and declare EMI as optional in your mod metadata.'
      : 'Add a compile-only JEI dependency (modApi) and declare JEI as optional in your mod metadata.',
  )
  report.nextSteps.push('Replace the TODO block with real recipe categories/descriptions for your content.')
  report.data = {
    integration: args.integration,
    className,
    package: pkg,
    path: outcome.path,
    dryRun: args.dryRun,
    target: args.target,
  }
  return finishReport(report)
}
