import type { Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import {
  BridgeMsg,
  type Decorator,
  type EffectStoryTarget,
  type EffectStoryViewContext,
  type EffectUiFrameworkOptions,
  type EffectUiRenderer,
  type Loader,
  type Meta,
  type Preview,
  type StoryFn,
  type StoryObj,
  type StorybookConfig
} from "./types.ts"

export {
  BridgeMsg,
  type Decorator,
  type EffectStoryTarget,
  type EffectStoryViewContext,
  type EffectUiFrameworkOptions,
  type EffectUiRenderer,
  type Loader,
  type Meta,
  type Preview,
  type StoryFn,
  type StoryObj,
  type StorybookConfig
}

export {
  type ActiveMountDiagnostics,
  getActiveMountDiagnostics,
  render,
  renderToCanvas
} from "./render.ts"

export {
  argTypesFromOaControls,
  argTypesFromSchemaStruct,
  effectSchemaArgTypesEnhancer,
  inferArgTypeFromOaControl,
  inferControlFromSchemaAst,
  type SchemaAstCheck,
  type SchemaAstLike,
  type SchemaFieldLike,
  type SchemaStructLike
} from "./schemaArgTypes.ts"

export {
  defineStoriesIndexer,
  defineStoriesVitePlugin,
  type DefineStoriesVitePluginOptions,
  type ParsedDefineStoriesFile,
  type ParsedDefineStoryEntry,
  parseDefineStoriesSource,
  transformDefineStoriesModule
} from "./defineStoriesIndexer.ts"

export {
  createCsfFromStoryFile,
  type SynthesizedCsfModule,
  type SynthesizedCsfStory,
  toStoryExportName
} from "./defineStoriesRuntime.ts"

export { formatEffectStorySnippet, sourceDecorator } from "./sourceDecorator.ts"

export {
  type DarklitLintReportPayload,
  type DarklitWordBudgetStatus,
  EFFECT_UI_CHANNELS,
  type EffectActionLoggedPayload,
  type EffectComponentModelSnapshot,
  type EffectEmittedEventPayload,
  type EffectMvuSnapshotPayload,
  type EffectSlowPhasePayload,
  type EffectWireBatchPayload,
  type EffectWireEntrySummary
} from "./events.ts"

export const effectView = <TArgs = Record<string, unknown>>(
  renderView: (
    h: Html.H<BridgeMsg>,
    args: TArgs,
    ctx: EffectStoryViewContext
  ) => unknown,
  identity?: unknown
): EffectStoryTarget<TArgs> => ({
  kind: "view",
  identity: identity ?? renderView,
  renderView
})

export const effectComponent = <TArgs = Record<string, unknown>>(
  component: Component.Any,
  propsFromArgs?: (args: TArgs) => Record<string, unknown>
): EffectStoryTarget<TArgs> => ({
  kind: "component",
  component,
  propsFromArgs
})
