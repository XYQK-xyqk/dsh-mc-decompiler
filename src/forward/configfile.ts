/**
 * `config` — generate a TOML config spec plus a client config screen.
 *
 * The spec uses the loader's own builder (`ForgeConfigSpec` / `ModConfigSpec`)
 * so values are written to `config/<modid>-common.toml` with comments and range
 * validation. The screen sticks to vanilla widgets on purpose: loader-specific
 * screen factories move between versions, vanilla `Screen` API does not.
 */

import path from 'node:path'

import { DecompileError } from '../core/errors.js'
import { finishReport, makeReport, type ModuleReport } from '../common/module.js'
import { COPYRIGHT_NOTICE } from '../copyright.js'
import type { ForwardToolArgs } from './schema.js'
import { detectModId, detectPackageFromTree, javaSourcePath, normalizeSlashes, pathExists, toPascalCase, writeGenerated } from './util.js'

interface FieldSpec {
  name: string
  type: 'int' | 'boolean' | 'double' | 'string'
  fallback: string
  min?: number
  max?: number
  comment: string
}

/** The generated config values; a real mod edits this table later. */
export const DEFAULT_FIELDS: FieldSpec[] = [
  { name: 'enableFeature', type: 'boolean', fallback: 'true', comment: 'Master switch for the feature this mod adds.' },
  { name: 'maxItems', type: 'int', fallback: '64', min: 1, max: 4096, comment: 'Largest stack size the feature will process.' },
  { name: 'efficiency', type: 'double', fallback: '1.0', min: 0.1, max: 10.0, comment: 'Speed multiplier, clamped so the game stays stable.' },
]

function specType(loader: 'forge' | 'neoforge'): { builder: string; spec: string; imports: string[]; pkg: string } {
  return loader === 'forge'
    ? {
        builder: 'ForgeConfigSpec',
        spec: 'ForgeConfigSpec',
        imports: ['net.minecraftforge.common.ForgeConfigSpec'],
        pkg: 'net.minecraftforge',
      }
    : {
        builder: 'ModConfigSpec',
        spec: 'ModConfigSpec',
        imports: ['net.neoforged.neoforge.common.ModConfigSpec'],
        pkg: 'net.neoforged.neoforge',
      }
}

function configSource(options: { pkg: string; className: string; loader: 'forge' | 'neoforge'; fields: FieldSpec[] }): string {
  const spec = specType(options.loader)
  const builder = spec.builder
  const declarations = options.fields
    .map((field) => {
      const typeName =
        field.type === 'int'
          ? `${builder}.IntValue`
          : field.type === 'boolean'
            ? `${builder}.BooleanValue`
            : field.type === 'double'
              ? `${builder}.DoubleValue`
              : `${builder}.ConfigValue<String>`
      return `        public final ${typeName} ${field.name};`
    })
    .join('\n')

  const initialisers = options.fields
    .map((field) => {
      const value = `builder.comment("${field.comment}")`
      switch (field.type) {
        case 'int':
          return `            this.${field.name} = ${value}.defineInRange("${field.name}", ${field.fallback}, ${field.min ?? 0}, ${field.max ?? 1000});`
        case 'double':
          return `            this.${field.name} = ${value}.defineInRange("${field.name}", ${field.fallback}, ${field.min ?? 0}, ${field.max ?? 100});`
        case 'boolean':
          return `            this.${field.name} = ${value}.define("${field.name}", ${field.fallback});`
        default:
          return `            this.${field.name} = ${value}.define("${field.name}", ${field.fallback});`
      }
    })
    .join('\n')

  return `package ${options.pkg};

import ${spec.imports[0]};

/**
 * Config for ${options.className.replace(/Config$/, '')}.
 *
 * <p>The spec alone is not enough: register it in the mod constructor with
 * <pre>{@code
 * ${options.loader === 'forge' ? 'ModLoadingContext.get().registerConfig(ModConfig.Type.COMMON, ' : 'modContainer.registerConfig(ModConfig.Type.COMMON, '}${options.className}.SPEC);
 * }</pre>
 * Both loaders then render this file in the in-game config screen.
 */
public final class ${options.className} {
    public static final ${spec.spec} SPEC;
    public static final Common COMMON;

    static {
        final org.apache.commons.lang3.tuple.Pair<Common, ${spec.spec}> pair =
            new ${builder}().configure(Common::new);
        COMMON = pair.getLeft();
        SPEC = pair.getRight();
    }

    private ${options.className}() {
    }

    public static final class Common {
${declarations}

        Common(${builder} builder) {
            builder.comment("General settings").push("general");
${initialisers}
            builder.pop();
        }
    }
}
`
}

function screenSource(options: { pkg: string; configClass: string; screenClass: string; fields: FieldSpec[] }): string {
  const toggles = options.fields.filter((field) => field.type === 'boolean')
  const sliders = options.fields.filter((field) => field.type !== 'boolean' && field.type !== 'string')
  const toggleWidgets = toggles
    .map(
      (field, index) => `        this.addRenderableWidget(Button.builder(
            Component.translatable("config.${options.configClass.toLowerCase().replace(/config$/, '')}.${field.name}"),
            button -> {
                final boolean next = !${options.configClass}.COMMON.${field.name}.get();
                ${options.configClass}.COMMON.${field.name}.set(next);
                ${options.configClass}.COMMON.${field.name}.save();
                button.setMessage(Component.literal("${field.name}: " + next));
            }).bounds(this.width / 2 - 100, 40 + ${index} * 26, 200, 20).build());`,
    )
    .join('\n')

  const sliderWidgets = sliders
    .map(
      (field, index) => `        this.addRenderableWidget(new Slider(this.width / 2 - 100, ${40 + (toggles.length + index) * 26}, 200, 20,
            ${options.configClass}.COMMON.${field.name}.get().doubleValue(),
            ${field.min ?? 0}, ${field.max ?? 100}, "builtin/${field.name}"));`,
    )
    .join('\n')

  return `package ${options.pkg};

import net.minecraft.client.gui.GuiGraphics;
import net.minecraft.client.gui.components.AbstractSliderButton;
import net.minecraft.client.gui.components.Button;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.network.chat.Component;

/**
 * Minimal config screen for ${options.configClass}.
 *
 * <p>Vanilla widgets only: the loader-specific screen factories are version
 * dependent, this class is not. Open it from a keybind or a command, and keep
 * it client-side.
 */
public final class ${options.screenClass} extends Screen {
    public ${options.screenClass}(Screen parent) {
        super(Component.translatable("screen.${options.configClass.toLowerCase().replace(/config$/, '')}.title"));
    }

    @Override
    protected void init() {
${toggleWidgets}
${sliderWidgets}
        this.addRenderableWidget(Button.builder(Component.translatable("gui.done"), button -> this.onClose())
            .bounds(this.width / 2 - 100, this.height - 30, 200, 20).build());
    }

    @Override
    public void render(GuiGraphics graphics, int mouseX, int mouseY, float partialTick) {
        this.renderBackground(graphics, mouseX, mouseY, partialTick);
        graphics.drawCenteredString(this.font, this.title, this.width / 2, 16, 0xFFFFFF);
        super.render(graphics, mouseX, mouseY, partialTick);
    }

    @Override
    public void onClose() {
        if (this.minecraft != null) {
            this.minecraft.setScreen(null);
        }
    }

    /** Int / double slider that writes back on release. */
    private final class Slider extends AbstractSliderButton {
        private final String labelKey;
        private final double min;
        private final double max;

        Slider(int x, int y, int width, int height, double value, double min, double max, String translationKey) {
            super(x, y, width, height, Component.translatable(translationKey), (value - min) / (max - min));
            this.labelKey = translationKey;
            this.min = min;
            this.max = max;
            this.updateMessage();
        }

        @Override
        protected void updateMessage() {
            this.setMessage(Component.literal(this.labelKey + ": " + this.displayValue()));
        }

        @Override
        protected void applyValue() {
            // TODO: write back to the config value this slider controls.
        }

        private String displayValue() {
            return String.format(java.util.Locale.ROOT, "%.2f", this.min + (this.max - this.min) * this.value);
        }
    }
}
`
}

export async function runConfig(args: ForwardToolArgs): Promise<ModuleReport> {
  const modId = args.modId ?? (await detectModId(args.root))
  if (modId === undefined) {
    throw new DecompileError('E_BAD_ARGUMENT', `cannot derive the mod id under ${args.root}`, {
      hint: 'Pass modId explicitly, or add `mod_id=` to gradle.properties.',
    })
  }
  const mainPackage = (await detectPackageFromTree(args.root)) ?? `com.example.${modId}`
  const pkg = `${mainPackage}.config`
  const pascal = toPascalCase(modId)
  const configClass = args.name !== undefined ? toPascalCase(args.name) : `${pascal}Config`
  const screenClass = `${configClass}Screen`
  const report = makeReport('config', args.root, '', COPYRIGHT_NOTICE)

  const configFile = javaSourcePath(args.root, pkg, configClass)
  const screenFile = javaSourcePath(args.root, pkg, screenClass)
  const taken: string[] = []
  for (const file of [configFile, screenFile]) {
    if (!args.overwrite && (await pathExists(file))) taken.push(file)
  }
  if (taken.length > 0) {
    for (const file of taken) {
      report.findings.push({
        file,
        severity: 'warning',
        code: 'FILE_EXISTS',
        message: `${normalizeSlashes(path.relative(args.root, file))} already exists`,
        suggestion: 'Pass overwrite: true, or pass `name` to generate a differently named config class.',
      })
    }
    return finishReport(report)
  }

  const loader = args.target.startsWith('forge') ? 'forge' : 'neoforge'
  const spec = specType(loader)
  const configOutcome = await writeGenerated(configFile, configSource({ pkg, className: configClass, loader, fields: DEFAULT_FIELDS }), {
    dryRun: args.dryRun,
    overwrite: args.overwrite,
  })
  const screenOutcome = await writeGenerated(screenFile, screenSource({ pkg, configClass, screenClass, fields: DEFAULT_FIELDS }), {
    dryRun: args.dryRun,
    overwrite: args.overwrite,
  })
  report.files.push(configOutcome, screenOutcome)

  const registerSnippet =
    loader === 'forge'
      ? `ModLoadingContext.get().registerConfig(ModConfig.Type.COMMON, ${configClass}.SPEC);`
      : `modContainer.registerConfig(ModConfig.Type.COMMON, ${configClass}.SPEC);`

  report.summary = `${DEFAULT_FIELDS.length} config value(s) + screen ${args.dryRun ? 'planned' : 'written'} for ${args.target}`
  report.findings.push({
    file: configFile,
    severity: 'info',
    code: 'CONFIG_GENERATED',
    message: `config spec generated with ${spec.spec}; values land in config/${modId}-common.toml`,
  })
  report.notes.push(`Paste this in the mod constructor: ${registerSnippet}`)
  report.notes.push(
    'Every field keeps its comment and range in the TOML file, so a hand edit outside the range is rejected at load instead of corrupting a session.',
  )
  report.notes.push('The generated screen only renders vanilla widgets; the slider applyValue() has a TODO for the value you bind it to.')
  report.nextSteps.push('Edit DEFAULT_FIELDS in src/forward/configfile.ts or the generated class to match your real settings.')
  report.data = {
    loader,
    configClass,
    screenClass,
    package: pkg,
    specType: spec.spec,
    registerSnippet,
    values: DEFAULT_FIELDS,
    dryRun: args.dryRun,
  }
  report.data.tables = [
    {
      title: 'Config values',
      headers: ['name', 'type', 'default', 'range'],
      rows: DEFAULT_FIELDS.map((field) => [
        field.name,
        field.type,
        field.fallback,
        field.type === 'boolean' ? '—' : `${field.min ?? 0}..${field.max ?? '—'}`,
      ]),
    },
  ]
  return finishReport(report)
}
