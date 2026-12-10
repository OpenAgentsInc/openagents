import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { Alert } from "@openagentsinc/ui/primitives"
import { LiveVoiceTranscript, VoiceControlDock } from "@openagentsinc/ui/voice"
import {
  GEMINI_LIVE_DEFAULT_VOICE,
  VoiceActivityState,
  VoiceConnectionStatus,
  VoiceTranscriptEntry
} from "@openagentsinc/voice"
import {
  sarahEp289Controller,
  setSarahEp289VoiceTestOverrides,
  type SarahEp289VoiceTestOverrides
} from "./sarahEp289ClientController.ts"

export {
  sarahEp289Controller,
  setSarahEp289VoiceTestOverrides,
  type SarahEp289VoiceTestOverrides
}

/**
 * Minimal voice + text chat surface at `https://openagents.com/sarah`.
 * Single chat transcript column + voice buttons + text input and nothing else.
 */

export const SarahEp289PageProps = Schema.Struct({
  sessionToken: Schema.optional(Schema.String)
})
export type SarahEp289PageProps = typeof SarahEp289PageProps.Type

const SarahEp289PageModel = Schema.Struct({
  sessionToken: Schema.NullOr(Schema.String),
  voiceStatus: VoiceConnectionStatus,
  voiceActivity: VoiceActivityState,
  voiceName: Schema.String,
  muted: Schema.Boolean,
  micNotice: Schema.NullOr(Schema.String),
  voiceError: Schema.NullOr(Schema.String),
  actionError: Schema.NullOr(Schema.String),
  transcripts: Schema.Array(VoiceTranscriptEntry),
  promptDraft: Schema.String,
  textBusy: Schema.Boolean
})
type SarahEp289PageModel = typeof SarahEp289PageModel.Type

export const SarahEp289PageMessage = UiSchema.TaggedEnum({
  RuntimePatched: { patch: Schema.Record(Schema.String, Schema.Unknown) },
  ConnectVoice: {},
  DisconnectVoice: {},
  ToggleMute: {},
  InterruptVoice: {},
  ChangePromptDraft: { value: Schema.String },
  SendPrompt: {}
})
export type SarahEp289PageMessage = typeof SarahEp289PageMessage.Type

const MODEL_KEYS = new Set<string>([
  "sessionToken",
  "voiceStatus",
  "voiceActivity",
  "voiceName",
  "muted",
  "micNotice",
  "voiceError",
  "actionError",
  "transcripts",
  "promptDraft",
  "textBusy"
])

function filterModelPatch(patch: Record<string, unknown>): Partial<SarahEp289PageModel> {
  const next: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (MODEL_KEYS.has(k) && v !== undefined) {
      next[k] = v
    }
  }
  return next as Partial<SarahEp289PageModel>
}

const makeSarahEp289RuntimeSubscription = (routeSessionToken: string | undefined) =>
  Subscription.make(
    "openagents/SarahEp289Runtime",
    routeSessionToken ?? "default",
    () =>
      Stream.callback<SarahEp289PageMessage>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            if (typeof window === "undefined") {
              return () => undefined
            }
            const unsub = sarahEp289Controller.subscribe((patch) => {
              Queue.offerUnsafe(queue, SarahEp289PageMessage.RuntimePatched({ patch }))
            })
            void sarahEp289Controller.initialize(routeSessionToken)
            return () => {
              unsub()
              void sarahEp289Controller.disconnectVoice()
            }
          }),
          (cleanup) => Effect.sync(cleanup)
        )
      )
  )

const initialSarahEp289Model = (props: SarahEp289PageProps): SarahEp289PageModel => ({
  sessionToken: props.sessionToken ?? null,
  voiceStatus: "idle",
  voiceActivity: "idle",
  voiceName: GEMINI_LIVE_DEFAULT_VOICE,
  muted: false,
  micNotice: null,
  voiceError: null,
  actionError: null,
  transcripts: [],
  promptDraft: "",
  textBusy: false
})

export const SarahEp289Page = Html.component({
  name: "SarahEp289Page",
  props: SarahEp289PageProps,
  model: SarahEp289PageModel,
  message: SarahEp289PageMessage
}).make({
  init: ({ props }) => initialSarahEp289Model(props),
  subscriptions: ({ props }) => [makeSarahEp289RuntimeSubscription(props.sessionToken)],

  update: {
    RuntimePatched: ($, { patch }) => $.evolve(filterModelPatch(patch)),
    ConnectVoice: ($) => {
      void sarahEp289Controller.connectVoice($.model.voiceName)
      return $.evolve({ voiceStatus: "connecting", voiceError: null })
    },
    DisconnectVoice: ($) => {
      void sarahEp289Controller.disconnectVoice()
      return $.evolve({ voiceStatus: "idle", voiceActivity: "idle" })
    },
    ToggleMute: ($) => {
      const nextMuted = !$.model.muted
      sarahEp289Controller.toggleMute(nextMuted)
      return $.evolve({ muted: nextMuted })
    },
    InterruptVoice: ($) => {
      sarahEp289Controller.interruptVoice()
      return $.model
    },
    ChangePromptDraft: ($, { value }) => $.evolve({ promptDraft: value }),
    SendPrompt: ($) => {
      const text = $.model.promptDraft.trim()
      if (!text) return $.model
      void sarahEp289Controller.sendPromptText(text)
      return $.evolve({ promptDraft: "" })
    }
  },

  view: (h, model) => {
    const isConnected = model.voiceStatus === "connected"
    const isConnecting = model.voiceStatus === "connecting"
    const isSpeaking = model.voiceActivity === "speaking"
    const errMsg = model.voiceError ?? model.micNotice ?? model.actionError

    return h.main
      .class("oa-sarah-chat-only")
      .attrs({ "data-testid": "sarah-ep289-page" })
      .children(
        h.div.class("oa-sarah-chat-column").children(
          errMsg
            ? Alert(h, {
                color: model.voiceError ? "danger" : "warning",
                variant: "soft",
                description: errMsg
              })
            : null,
          LiveVoiceTranscript(h, {
            transcripts: model.transcripts,
            assistantSpeakerName: "Sarah",
            emptyLabel: "",
            testIdPrefix: "sarah"
          }),
          VoiceControlDock(h, {
            isConnected,
            isConnecting,
            isSpeaking,
            muted: model.muted,
            connectLabel: isConnecting ? "Connecting" : "Talk",
            disconnectLabel: "End",
            promptDraft: model.promptDraft,
            promptPlaceholder: "Ask anything",
            allowTextWhenDisconnected: true,
            textBusy: model.textBusy,
            testIdPrefix: "sarah",
            onConnect: () => SarahEp289PageMessage.ConnectVoice(),
            onDisconnect: () => SarahEp289PageMessage.DisconnectVoice(),
            onToggleMute: () => SarahEp289PageMessage.ToggleMute(),
            onInterrupt: () => SarahEp289PageMessage.InterruptVoice(),
            onChangePromptDraft: (value) => SarahEp289PageMessage.ChangePromptDraft({ value }),
            onSendPrompt: () => SarahEp289PageMessage.SendPrompt()
          })
        )
      )
  }
})
