import { Schema } from "effect"
import { type Component, UiSchema } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { Ground, Viewport } from "@openagentsinc/ui/library"
import type { BuilderOptions, StorybookConfigVite } from "@storybook/builder-vite"
import type {
  AnnotatedStoryFn,
  Args,
  ComponentAnnotations,
  DecoratorFunction,
  LoaderFunction,
  ProjectAnnotations,
  StoryAnnotations,
  StorybookConfig as StorybookConfigBase,
  WebRenderer
} from "storybook/internal/types"

export const BridgeMsg = UiSchema.TaggedEnum({
  StoryArgChanged: { name: Schema.String, value: Schema.Unknown },
  ArgMutatedFromUi: { name: Schema.String, value: Schema.Unknown },
  StoryActionLogged: { name: Schema.String, detail: Schema.String },
  ActionLogged: { name: Schema.String, detail: Schema.String },
  ChildEventEmitted: { event: Schema.Unknown }
})
export type BridgeMsg = typeof BridgeMsg.Type

export interface EffectStoryViewContext {
  readonly storyId: string
  readonly viewport: Viewport
  readonly ground: Ground
  readonly reducedMotion: boolean
  readonly tokens: Readonly<Record<string, string>>
  readonly setArg: (name: string, value: unknown) => BridgeMsg
  readonly action: (name: string, detail?: string) => BridgeMsg
}

export type EffectStoryTarget<TArgs = Record<string, unknown>> =
  | {
      readonly kind: "view"
      readonly identity?: unknown
      readonly renderView: (
        h: Html.H<BridgeMsg>,
        args: TArgs,
        ctx: EffectStoryViewContext
      ) => unknown
    }
  | {
      readonly kind: "component"
      readonly component: Component.Any
      readonly propsFromArgs?: ((args: TArgs) => Record<string, unknown>) | undefined
    }

export type AnyEffectViewFn = (
  h: Html.H<any>,
  options: any,
  ctx?: EffectStoryViewContext
) => unknown

export interface EffectUiRenderer extends WebRenderer {
  component: Component.Any | AnyEffectViewFn
  storyResult: EffectStoryTarget<any>
  canvasElement: globalThis.HTMLElement
}

export interface EffectUiFrameworkOptions {
  readonly builder?: BuilderOptions | undefined
  readonly enableDefineStories?: boolean | undefined
}

type FrameworkName = "@openagentsinc/storybook-effect-ui"

export interface StorybookConfig
  extends Omit<StorybookConfigBase, "framework">,
    StorybookConfigVite {
  framework:
    | FrameworkName
    | {
        name: FrameworkName
        options?: EffectUiFrameworkOptions
      }
}

export type Meta<TCmpOrArgs = Args> = ComponentAnnotations<
  EffectUiRenderer,
  TCmpOrArgs extends Component.Members<any, infer Props, any, any, any, any, any, any>
    ? Props extends Record<string, any>
      ? Props
      : Args
    : TCmpOrArgs extends (h: any, options: infer Opts, ...rest: Array<any>) => any
      ? Opts extends Record<string, any>
        ? Opts
        : Args
      : TCmpOrArgs extends Record<string, any>
        ? TCmpOrArgs
        : Args
>

export type StoryObj<TMetaOrCmpOrArgs = Args> = TMetaOrCmpOrArgs extends {
  render?: ArgsStoryFnLike<infer RArgs>
  component?: infer Cmp
  args?: infer DefaultArgs
}
  ? StoryAnnotations<
      EffectUiRenderer,
      (DefaultArgs extends Record<string, any> ? DefaultArgs : {}) &
        (RArgs extends Record<string, any> ? RArgs : {}) &
        (Cmp extends Component.Members<any, infer Props, any, any, any, any, any, any>
          ? Props extends Record<string, any>
            ? Props
            : {}
          : {}),
      Partial<DefaultArgs extends Record<string, any> ? DefaultArgs : Args>
    >
  : StoryAnnotations<
      EffectUiRenderer,
      TMetaOrCmpOrArgs extends Record<string, any> ? TMetaOrCmpOrArgs : Args
    >

type ArgsStoryFnLike<TArgs> = AnnotatedStoryFn<EffectUiRenderer, TArgs>

export type StoryFn<TCmpOrArgs = Args> = AnnotatedStoryFn<
  EffectUiRenderer,
  TCmpOrArgs extends Record<string, any> ? TCmpOrArgs : Args
>

export type Decorator<TArgs = Args> = DecoratorFunction<EffectUiRenderer, TArgs>
export type Loader<TArgs = Args> = LoaderFunction<EffectUiRenderer, TArgs>
export type Preview = ProjectAnnotations<EffectUiRenderer>
