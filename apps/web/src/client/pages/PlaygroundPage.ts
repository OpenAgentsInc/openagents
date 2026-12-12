import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  ModelPlaygroundView,
  PLAYGROUND_MAX_TOKEN_LEVELS,
  PLAYGROUND_REASONING_LEVELS,
  PlaygroundErrorSchema,
  PlaygroundTurnSchema,
  type PlaygroundProps
} from "@openagentsinc/ui/showcase"
import playgroundContent from "../content/playground.json" with { type: "json" }
import {
  streamLivePlaygroundCompletion,
  type PlaygroundChatMessage
} from "../lib/playgroundStream.ts"

const PLAYGROUND_PROPS = playgroundContent as PlaygroundProps

const PlaygroundPageModelSchema = Schema.Struct({
  leftOpen: Schema.Boolean,
  rightOpen: Schema.Boolean,
  sourceTab: Schema.Literals(["base", "checkpoint"]),
  selectedModelId: Schema.String,
  modelMenuOpen: Schema.Boolean,
  reasoningLevel: Schema.Number,
  maxTokensLevel: Schema.Number,
  webSearch: Schema.Boolean,
  systemPrompt: Schema.String,
  draft: Schema.String,
  viewCodeOpen: Schema.Boolean,
  codeLang: Schema.Literals(["ts", "py", "curl"]),
  messages: Schema.Array(PlaygroundTurnSchema),
  streaming: Schema.Boolean,
  activeRunId: Schema.Number,
  activeAssistantId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(PlaygroundErrorSchema)
})

const PlaygroundPageMessage = UiSchema.TaggedEnum({
  ToggleLeft: {},
  ToggleRight: {},
  ToggleModelMenu: {},
  SetSourceTab: { tab: Schema.Literals(["base", "checkpoint"]) },
  SelectModel: { id: Schema.String },
  SetReasoning: { level: Schema.Number },
  SetMaxTokens: { level: Schema.Number },
  SetWebSearch: { enabled: Schema.Boolean },
  SetSystemPrompt: { value: Schema.String },
  SetDraft: { value: Schema.String },
  SendPrompt: { text: Schema.String },
  StopStream: {},
  ClearChat: {},
  ToggleViewCode: {},
  SetCodeLang: { lang: Schema.Literals(["ts", "py", "curl"]) },
  ReceivedHeaders: {
    runId: Schema.Number,
    backendId: Schema.optional(Schema.String),
    tee: Schema.Boolean
  },
  ReceivedDelta: {
    runId: Schema.Number,
    content: Schema.optional(Schema.String),
    reasoning: Schema.optional(Schema.String),
    ttftMs: Schema.optional(Schema.Number),
    tokensPerSec: Schema.optional(Schema.Number)
  },
  CompletedStream: {
    runId: Schema.Number,
    ttftMs: Schema.optional(Schema.Number),
    tokensPerSec: Schema.optional(Schema.Number),
    backendId: Schema.optional(Schema.String),
    tee: Schema.Boolean
  },
  FailedStream: {
    runId: Schema.Number,
    message: Schema.String,
    actionLabel: Schema.optional(Schema.String),
    actionHref: Schema.optional(Schema.String)
  }
})

const formatTtft = (ms: number | undefined): string | undefined => {
  if (ms === undefined || !Number.isFinite(ms)) return undefined
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s TTFT` : `${Math.round(ms)}ms TTFT`
}

const buildOutgoingMessages = (
  systemPrompt: string,
  messages: ReadonlyArray<typeof PlaygroundTurnSchema.Type>,
  activeAssistantId: string | null
): ReadonlyArray<PlaygroundChatMessage> => {
  const out: Array<PlaygroundChatMessage> = []
  const sys = systemPrompt.trim()
  if (sys.length > 0) {
    out.push({ role: "system", content: sys })
  }
  for (const turn of messages) {
    if (turn.id === activeAssistantId) continue
    if (turn.text.trim().length === 0) continue
    out.push({ role: turn.role, content: turn.text })
  }
  return out
}

export const PlaygroundPage = Html.component({
  name: "PlaygroundPage",
  props: Schema.Struct({}),
  model: PlaygroundPageModelSchema,
  message: PlaygroundPageMessage
}).make({
  init: () => ({
    leftOpen: true,
    rightOpen: true,
    sourceTab: "base" as const,
    selectedModelId: PLAYGROUND_PROPS.models[0]?.id ?? "confidential/psionic-qwen4",
    modelMenuOpen: false,
    reasoningLevel: 4,
    maxTokensLevel: 4,
    webSearch: false,
    systemPrompt: PLAYGROUND_PROPS.defaultSystemPrompt,
    draft: "",
    viewCodeOpen: false,
    codeLang: "ts" as const,
    messages: [],
    streaming: false,
    activeRunId: 0,
    activeAssistantId: null,
    error: null
  }),
  subscriptions: ({ model }) => {
    if (typeof window === "undefined" || !model.streaming || model.activeRunId <= 0) {
      return []
    }
    const runId = model.activeRunId
    const activeModel =
      PLAYGROUND_PROPS.models.find((m) => m.id === model.selectedModelId) ??
      PLAYGROUND_PROPS.models[0]!
    const reasoning =
      PLAYGROUND_REASONING_LEVELS[model.reasoningLevel] ?? PLAYGROUND_REASONING_LEVELS[4]!
    const maxTok =
      PLAYGROUND_MAX_TOKEN_LEVELS[model.maxTokensLevel] ?? PLAYGROUND_MAX_TOKEN_LEVELS[4]!
    const outgoing = buildOutgoingMessages(
      model.systemPrompt,
      model.messages,
      model.activeAssistantId
    )
    return [
      Subscription.make(
        `playground/live-stream:${runId}`,
        streamLivePlaygroundCompletion({
          model: activeModel.id,
          messages: outgoing,
          reasoningEffort: activeModel.supportsReasoning ? reasoning.effort : undefined,
          maxTokens: maxTok.value,
          webSearch: model.webSearch
        }).pipe(
          Stream.map((ev) => {
            if (ev._tag === "Headers") {
              return PlaygroundPageMessage.ReceivedHeaders({
                runId,
                backendId: ev.backendId,
                tee: ev.tee
              })
            }
            if (ev._tag === "Delta") {
              return PlaygroundPageMessage.ReceivedDelta({
                runId,
                content: ev.content,
                reasoning: ev.reasoning,
                ttftMs: ev.ttftMs,
                tokensPerSec: ev.tokensPerSec
              })
            }
            if (ev._tag === "Done") {
              return PlaygroundPageMessage.CompletedStream({
                runId,
                ttftMs: ev.ttftMs,
                tokensPerSec: ev.tokensPerSec,
                backendId: ev.backendId,
                tee: ev.tee
              })
            }
            return PlaygroundPageMessage.FailedStream({
              runId,
              message: ev.message,
              actionLabel: ev.actionLabel,
              actionHref: ev.actionHref
            })
          })
        )
      )
    ]
  },
  update: {
    ToggleLeft: ($) => $.evolve({ leftOpen: !$.model.leftOpen }),
    ToggleRight: ($) => $.evolve({ rightOpen: !$.model.rightOpen }),
    ToggleModelMenu: ($) => $.evolve({ modelMenuOpen: !$.model.modelMenuOpen }),
    SetSourceTab: ($, { tab }) => {
      const first = PLAYGROUND_PROPS.models.find((m) => m.source === tab)
      return $.evolve({
        sourceTab: tab,
        selectedModelId: first?.id ?? $.model.selectedModelId,
        modelMenuOpen: false,
        error: null
      })
    },
    SelectModel: ($, { id }) =>
      $.evolve({
        selectedModelId: id,
        modelMenuOpen: false,
        error: null
      }),
    SetReasoning: ($, { level }) =>
      $.evolve({
        reasoningLevel: Math.max(
          0,
          Math.min(PLAYGROUND_REASONING_LEVELS.length - 1, Math.round(level))
        )
      }),
    SetMaxTokens: ($, { level }) =>
      $.evolve({
        maxTokensLevel: Math.max(
          0,
          Math.min(PLAYGROUND_MAX_TOKEN_LEVELS.length - 1, Math.round(level))
        )
      }),
    SetWebSearch: ($, { enabled }) => $.evolve({ webSearch: enabled }),
    SetSystemPrompt: ($, { value }) => $.evolve({ systemPrompt: value }),
    SetDraft: ($, { value }) => $.evolve({ draft: value }),
    SendPrompt: ($, { text }) => {
      const clean = text.trim()
      if (clean.length === 0 || $.model.streaming) return $.model
      const activeModel =
        PLAYGROUND_PROPS.models.find((m) => m.id === $.model.selectedModelId) ??
        PLAYGROUND_PROPS.models[0]!
      const reasoning =
        PLAYGROUND_REASONING_LEVELS[$.model.reasoningLevel] ?? PLAYGROUND_REASONING_LEVELS[4]!
      const nextRunId = $.model.activeRunId + 1
      const userId = `u-${nextRunId}`
      const assistantId = `a-${nextRunId}`
      return $.evolve({
        draft: "",
        modelMenuOpen: false,
        streaming: true,
        activeRunId: nextRunId,
        activeAssistantId: assistantId,
        error: null,
        messages: [
          ...$.model.messages,
          { id: userId, role: "user" as const, text: clean },
          {
            id: assistantId,
            role: "assistant" as const,
            text: "",
            modelId: activeModel.id,
            reasoningLabel: activeModel.supportsReasoning ? reasoning.label : undefined,
            streaming: true
          }
        ]
      })
    },
    StopStream: ($) => {
      if (!$.model.streaming) return $.model
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        messages: $.model.messages.map((turn) =>
          turn.id === $.model.activeAssistantId ? { ...turn, streaming: false } : turn
        )
      })
    },
    ClearChat: ($) =>
      $.evolve({
        messages: [],
        draft: "",
        streaming: false,
        activeAssistantId: null,
        error: null
      }),
    ToggleViewCode: ($) => $.evolve({ viewCodeOpen: !$.model.viewCodeOpen }),
    SetCodeLang: ($, { lang }) => $.evolve({ codeLang: lang }),
    ReceivedHeaders: ($, { runId, backendId, tee }) => {
      if (runId !== $.model.activeRunId || $.model.activeAssistantId === null) return $.model
      return $.evolve({
        messages: $.model.messages.map((turn) =>
          turn.id === $.model.activeAssistantId
            ? {
                ...turn,
                ...(backendId !== undefined ? { backendId } : {}),
                tee
              }
            : turn
        )
      })
    },
    ReceivedDelta: ($, { runId, content, reasoning, ttftMs, tokensPerSec }) => {
      if (runId !== $.model.activeRunId || $.model.activeAssistantId === null) return $.model
      const ttftLabel = formatTtft(ttftMs)
      return $.evolve({
        messages: $.model.messages.map((turn) =>
          turn.id === $.model.activeAssistantId
            ? {
                ...turn,
                text: content !== undefined ? `${turn.text}${content}` : turn.text,
                thinking:
                  reasoning !== undefined
                    ? `${turn.thinking ?? ""}${reasoning}`
                    : turn.thinking,
                ...(ttftLabel !== undefined ? { ttftLabel } : {}),
                ...(tokensPerSec !== undefined ? { speed: `${tokensPerSec} tok/s` } : {})
              }
            : turn
        )
      })
    },
    CompletedStream: ($, { runId, ttftMs, tokensPerSec, backendId, tee }) => {
      if (runId !== $.model.activeRunId) return $.model
      const ttftLabel = formatTtft(ttftMs)
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        messages: $.model.messages.map((turn) =>
          turn.id === $.model.activeAssistantId
            ? {
                ...turn,
                streaming: false,
                tee: turn.tee === true || tee,
                ...(backendId !== undefined ? { backendId } : {}),
                ...(ttftLabel !== undefined ? { ttftLabel } : {}),
                ...(tokensPerSec !== undefined ? { speed: `${tokensPerSec} tok/s` } : {})
              }
            : turn
        )
      })
    },
    FailedStream: ($, { runId, message, actionLabel, actionHref }) => {
      if (runId !== $.model.activeRunId) return $.model
      const assistantId = $.model.activeAssistantId
      const nextMessages = $.model.messages
        .map((turn) => (turn.id === assistantId ? { ...turn, streaming: false } : turn))
        .filter(
          (turn) =>
            !(
              turn.id === assistantId &&
              turn.text.trim().length === 0 &&
              (turn.thinking ?? "").trim().length === 0
            )
        )
      return $.evolve({
        streaming: false,
        activeAssistantId: null,
        messages: nextMessages,
        error: {
          message,
          ...(actionLabel !== undefined ? { actionLabel } : {}),
          ...(actionHref !== undefined ? { actionHref } : {})
        }
      })
    }
  },
  view: (h, model) =>
    ModelPlaygroundView(h, {
      props: PLAYGROUND_PROPS,
      state: model,
      handlers: {
        onToggleLeft: () => PlaygroundPageMessage.ToggleLeft(),
        onToggleRight: () => PlaygroundPageMessage.ToggleRight(),
        onToggleModelMenu: () => PlaygroundPageMessage.ToggleModelMenu(),
        onSetSourceTab: (tab) => PlaygroundPageMessage.SetSourceTab({ tab }),
        onSelectModel: (id) => PlaygroundPageMessage.SelectModel({ id }),
        onSetReasoning: (level) => PlaygroundPageMessage.SetReasoning({ level }),
        onSetMaxTokens: (level) => PlaygroundPageMessage.SetMaxTokens({ level }),
        onSetWebSearch: (enabled) => PlaygroundPageMessage.SetWebSearch({ enabled }),
        onSetSystemPrompt: (value) => PlaygroundPageMessage.SetSystemPrompt({ value }),
        onSetDraft: (value) => PlaygroundPageMessage.SetDraft({ value }),
        onSendPrompt: (text) => PlaygroundPageMessage.SendPrompt({ text }),
        onStopStream: () => PlaygroundPageMessage.StopStream(),
        onClearChat: () => PlaygroundPageMessage.ClearChat(),
        onToggleViewCode: () => PlaygroundPageMessage.ToggleViewCode(),
        onSetCodeLang: (lang) => PlaygroundPageMessage.SetCodeLang({ lang })
      }
    })
})
