import { Effect, Schema, Stream } from "effect"
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import {
  TuiCapturedFrameSchema,
  TuiFrame,
  TuiFrameEvents,
  type TuiCapturedFrame
} from "@openagentsinc/ui"
import { tuiSnapshots } from "virtual:oa-tui-snapshots"
import type { TuiRpcRequest, TuiRpcSceneResponse } from "./types.ts"

const FALLBACK_FRAME: TuiCapturedFrame = {
  cols: 64,
  rows: 3,
  lines: [
    { spans: [{ text: "Psionic TUI scene loading..." }] },
    { spans: [{ text: "" }] },
    { spans: [{ text: "" }] }
  ]
}

const makeClientSessionId = (sceneId: string): string =>
  `${sceneId}-${Math.random().toString(36).slice(2, 9)}`

const callTuiRpc = async (req: TuiRpcRequest): Promise<TuiRpcSceneResponse | null> => {
  if (typeof fetch !== "function") return null
  try {
    const encoded = encodeURIComponent(JSON.stringify(req))
    const res = await fetch(`/__oa_tui/rpc?q=${encoded}`, {
      method: "GET",
      headers: { accept: "application/json" }
    })
    if (!res.ok) return null
    const contentType = res.headers.get("content-type") ?? ""
    if (!contentType.includes("application/json")) return null
    return (await res.json()) as TuiRpcSceneResponse
  } catch {
    return null
  }
}

export const TuiSceneStageProps = Schema.Struct({
  sceneId: Schema.String,
  title: Schema.optional(Schema.String),
  interactive: Schema.optional(Schema.Boolean),
  showCursor: Schema.optional(Schema.Boolean),
  themeLabel: Schema.optional(Schema.String),
  argsJson: Schema.String
})
export type TuiSceneStageProps = typeof TuiSceneStageProps.Type

const TuiSceneStageModel = Schema.Struct({
  sessionId: Schema.String,
  frame: TuiCapturedFrameSchema,
  liveConnected: Schema.Boolean,
  interactionCount: Schema.Number,
  lastKey: Schema.NullOr(Schema.String),
  syncedArgsJson: Schema.String
})

const TuiSceneStageMessage = UiSchema.TaggedEnum({
  LiveFrameRendered: {
    frame: TuiCapturedFrameSchema,
    argsJson: Schema.String
  },
  LiveUnavailable: {
    argsJson: Schema.String
  },
  InteractionApplied: {
    frame: TuiCapturedFrameSchema,
    keyLabel: Schema.String
  },
  InteractionIgnored: {},
  ChildTuiEvent: {
    event: TuiFrameEvents
  }
})

const SendTuiInput = Command.make(
  "storybook/SendTuiInput",
  {
    args: {
      sessionId: Schema.String,
      sceneId: Schema.String,
      argsJson: Schema.String,
      kind: Schema.Literals(["key", "rowClick"]),
      key: Schema.String,
      code: Schema.String,
      ctrl: Schema.Boolean,
      alt: Schema.Boolean,
      shift: Schema.Boolean,
      meta: Schema.Boolean,
      row: Schema.Number,
      button: Schema.Number
    },
    mode: "switch"
  },
  (input) =>
    Effect.gen(function* () {
      let parsedArgs: Record<string, unknown> = {}
      try {
        parsedArgs = JSON.parse(input.argsJson) as Record<string, unknown>
      } catch {
        parsedArgs = {}
      }
      const req: TuiRpcRequest =
        input.kind === "key"
          ? {
              op: "key",
              sessionId: input.sessionId,
              sceneId: input.sceneId,
              args: parsedArgs,
              key: input.key,
              code: input.code,
              ctrl: input.ctrl,
              alt: input.alt,
              shift: input.shift,
              meta: input.meta
            }
          : {
              op: "rowClick",
              sessionId: input.sessionId,
              sceneId: input.sceneId,
              args: parsedArgs,
              row: input.row,
              button: input.button
            }
      const response = yield* Effect.promise(() => callTuiRpc(req))
      if (response !== null && response.ok) {
        return TuiSceneStageMessage.InteractionApplied({
          frame: response.frame,
          keyLabel: input.kind === "key" ? input.key : `row:${input.row}`
        })
      }
      return TuiSceneStageMessage.InteractionIgnored()
    })
)

export const TuiSceneStage = Html.component({
  name: "TuiSceneStage",
  props: TuiSceneStageProps,
  model: TuiSceneStageModel,
  message: TuiSceneStageMessage,
  restore: false
}).make({
  init: ($) => ({
    sessionId: makeClientSessionId($.props.sceneId),
    frame: tuiSnapshots[$.props.sceneId] ?? FALLBACK_FRAME,
    liveConnected: false,
    interactionCount: 0,
    lastKey: null,
    syncedArgsJson: ""
  }),
  subscriptions: ({ model, props }) => [
    Subscription.make(
      "tui-live-render",
      [props.sceneId, props.argsJson, model.sessionId],
      ([sceneId, argsJson, sessionId]) =>
        Stream.fromEffect(
          Effect.promise(async () => {
            let parsedArgs: Record<string, unknown> = {}
            try {
              parsedArgs = JSON.parse(argsJson) as Record<string, unknown>
            } catch {
              parsedArgs = {}
            }
            const response = await callTuiRpc({
              op: "render",
              sessionId,
              sceneId,
              args: parsedArgs
            })
            if (response !== null && response.ok) {
              return TuiSceneStageMessage.LiveFrameRendered({
                frame: response.frame,
                argsJson
              })
            }
            return TuiSceneStageMessage.LiveUnavailable({ argsJson })
          })
        )
    )
  ],
  update: {
    LiveFrameRendered: ($, { frame, argsJson }) =>
      $.evolve({
        frame,
        liveConnected: true,
        syncedArgsJson: argsJson
      }),
    LiveUnavailable: ($, { argsJson }) =>
      $.evolve({
        frame: tuiSnapshots[$.props.sceneId] ?? $.model.frame,
        liveConnected: false,
        syncedArgsJson: argsJson
      }),
    InteractionApplied: ($, { frame, keyLabel }) =>
      $.evolve({
        frame,
        liveConnected: true,
        interactionCount: $.model.interactionCount + 1,
        lastKey: keyLabel
      }),
    InteractionIgnored: ($) => $.model,
    ChildTuiEvent: ($, { event }) =>
      TuiFrameEvents.match(event, {
        KeyInput: (k) =>
          $.set($.model).run(
            SendTuiInput.make({
              sessionId: $.model.sessionId,
              sceneId: $.props.sceneId,
              argsJson: $.props.argsJson,
              kind: "key",
              key: k.key,
              code: k.code,
              ctrl: k.ctrl,
              alt: k.alt,
              shift: k.shift,
              meta: k.meta,
              row: 0,
              button: 0
            })
          ),
        RowClick: (r) =>
          $.set($.model).run(
            SendTuiInput.make({
              sessionId: $.model.sessionId,
              sceneId: $.props.sceneId,
              argsJson: $.props.argsJson,
              kind: "rowClick",
              key: "",
              code: "",
              ctrl: false,
              alt: false,
              shift: false,
              meta: false,
              row: r.row,
              button: r.button
            })
          )
      })
  },
  view: (h, model) =>
    TuiFrame(h, {
      key: `tui-frame-${h.props.sceneId}`,
      props: {
        frame: model.frame,
        title: h.props.title ?? h.props.sceneId,
        modeLabel: model.liveConnected
          ? h.props.interactive
            ? "Live Interactive"
            : "Live OpenTUI"
          : "Snapshot",
        themeLabel: h.props.themeLabel ?? "darklit",
        showHeader: true,
        showCursor: h.props.showCursor ?? false,
        interactive: h.props.interactive ?? false,
        testId: `tui-scene-${h.props.sceneId}`
      },
      onEmit: (event) => TuiSceneStageMessage.ChildTuiEvent({ event })
    })
})

export interface TuiStoryTargetOptions {
  readonly title: string
  readonly interactive?: boolean | undefined
  readonly showCursor?: boolean | undefined
  readonly fixedArgs?: Record<string, unknown> | undefined
}

export const makeTuiStoryTarget = (
  sceneId: string,
  options: TuiStoryTargetOptions
): EffectStoryTarget<Record<string, unknown>> => ({
  kind: "component",
  component: TuiSceneStage,
  propsFromArgs: (storyArgs) => {
    const merged = options.fixedArgs ? { ...storyArgs, ...options.fixedArgs } : storyArgs
    const rawClaudeTheme = merged["claudeTheme"]
    const rawCodexTheme = merged["codexTheme"]
    const rawTheme = merged["theme"]
    return {
      sceneId,
      title: options.title,
      interactive: options.interactive ?? false,
      showCursor: options.showCursor ?? false,
      themeLabel:
        typeof rawClaudeTheme === "string"
          ? rawClaudeTheme
          : typeof rawCodexTheme === "string"
            ? rawCodexTheme
            : typeof rawTheme === "string"
              ? rawTheme
              : "darklit",
      argsJson: JSON.stringify(merged)
    }
  }
})
