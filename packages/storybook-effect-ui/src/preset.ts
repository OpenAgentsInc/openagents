import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import type { Indexer, Options, PresetProperty } from "storybook/internal/types"
import type { InlineConfig } from "vite"
import {
  defineStoriesIndexer,
  defineStoriesVitePlugin,
  parseDefineStoriesSource,
  transformDefineStoriesModule
} from "./defineStoriesIndexer.ts"

export {
  defineStoriesIndexer,
  defineStoriesVitePlugin,
  parseDefineStoriesSource,
  transformDefineStoriesModule
}
import type { EffectUiFrameworkOptions } from "./types.ts"

declare const require: NodeJS.Require | undefined

const resolvePackageDir = (pkg: string): string => {
  const resolver =
    typeof require === "function" ? require.resolve : createRequire(import.meta.url).resolve
  return dirname(resolver(join(pkg, "package.json")))
}

export const core: PresetProperty<"core"> = async (config, options) => {
  const framework = await options.presets.apply("framework")
  const frameworkOptions: EffectUiFrameworkOptions | undefined =
    typeof framework === "object" && framework !== null
      ? (framework as { options?: EffectUiFrameworkOptions }).options
      : undefined

  return {
    ...config,
    builder: {
      name: resolvePackageDir("@storybook/builder-vite"),
      options: {
        ...frameworkOptions?.builder
      }
    },
    renderer: resolvePackageDir("@openagentsinc/storybook-effect-ui")
  }
}

export const previewAnnotations: PresetProperty<"previewAnnotations"> = async (
  input = [],
  options
) => {
  const docsConfig = await options.presets.apply("docs", {}, options)
  const docsEnabled = Object.keys(docsConfig ?? {}).length > 0
  const rendererDir = resolvePackageDir("@openagentsinc/storybook-effect-ui")
  const result: Array<string> = []

  return result
    .concat(input as Array<string>)
    .concat([join(rendererDir, "dist/entry-preview.js")])
    .concat(docsEnabled ? [join(rendererDir, "dist/entry-preview-docs.js")] : [])
}

export const experimental_indexers: PresetProperty<"experimental_indexers"> = async (
  existingIndexers = []
): Promise<Array<Indexer>> => [defineStoriesIndexer, ...existingIndexers]

export const viteFinal = async (
  config: InlineConfig,
  options: Options
): Promise<InlineConfig> => {
  const framework = await options.presets.apply("framework")
  const frameworkOptions: EffectUiFrameworkOptions | undefined =
    typeof framework === "object" && framework !== null
      ? (framework as { options?: EffectUiFrameworkOptions }).options
      : undefined

  const enableDefineStories = frameworkOptions?.enableDefineStories ?? true
  const plugins = [...(config.plugins ?? [])]
  if (enableDefineStories) {
    plugins.push(defineStoriesVitePlugin())
  }

  return {
    ...config,
    plugins
  }
}
