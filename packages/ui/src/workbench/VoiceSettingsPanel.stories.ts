import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import { renderVoiceSettingsPanel, VOICE_ADVANCED_ID } from "./VoiceSettingsPanel.ts"

const devices = [
  { value: "default", label: "System default" },
  { value: "usb-1", label: "Studio mic" }
]

export default defineStories({
  group: "Patterns",
  title: "renderVoiceSettingsPanel",
  spec: "COMPONENT-LIBRARY.md#428-settings-section",
  status: "draft",
  tokens: ["--oa-ink-body", "--oa-ink-primary", "--oa-hairline", "--oa-radius-control"],
  args: {
    phase: control.select(["idle", "starting", "recording", "ready", "error"], "idle"),
    terms: control.boolean(true),
    advanced: control.boolean(false),
    autoSpeak: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "100%", maxWidth: "640px" }).children(
      renderVoiceSettingsPanel(
        h,
        {
          microphoneDeviceId: "default",
          micDevices: devices,
          micEnumerating: false,
          micTestPhase: args.phase,
          micTestElapsedSec: 3,
          micTestMaxSec: 10,
          micTestLevel: 0.42,
          micTestPlaying: false,
          micTestStatus: args.phase === "error" ? "Microphone blocked." : null,
          silenceFiltering: true,
          removeFillerWords: false,
          customDictionary: args.terms ? ["Effect", "Confect"] : [],
          dictionaryDraft: "",
          autoSpeak: args.autoSpeak,
          speechRate: 1,
          vadSilenceMs: 1200,
          advancedOpen: args.advanced ? [VOICE_ADVANCED_ID] : []
        },
        {
          onSelectMicrophone: (id) => ctx.action("SelectedMicrophone", id),
          onRefreshMicrophones: ctx.action("RefreshedMicrophones"),
          onStartMicTest: ctx.set("phase", "recording"),
          onStopMicTest: ctx.set("phase", "ready"),
          onToggleMicPlayback: ctx.action("ToggledPlayback"),
          onDiscardMicTest: ctx.set("phase", "idle"),
          onToggleSilenceFiltering: (on) => ctx.action("SilenceFiltering", String(on)),
          onToggleRemoveFillerWords: (on) => ctx.action("RemoveFillerWords", String(on)),
          onChangeDictionaryDraft: (value) => ctx.action("DictionaryDraft", value),
          onAddDictionaryTerms: ctx.action("AddedTerms"),
          onAddSuggestedTerm: (term) => ctx.action("AddedSuggestion", term),
          onRemoveDictionaryTerm: (term) => ctx.action("RemovedTerm", term),
          onToggleAutoSpeak: (on) => ctx.set("autoSpeak", on),
          onSelectSpeechRate: (rate) => ctx.action("SpeechRate", rate),
          onSelectVadSilence: (ms) => ctx.action("Pause", ms),
          onToggleAdvanced: (_id, open) => ctx.set("advanced", open)
        }
      )
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("voice-mic-level-bar")).toBeAbsent()
          yield* play.expect(Locator.testId("voice-mic-device-id")).toBeAbsent()
          yield* play.click(Locator.testId("voice-mic-test-btn"))
          yield* play.expect(Locator.testId("voice-mic-level-bar")).toExist()
        })
    },
    Testing: { args: { phase: "recording" } },
    Recorded: { args: { phase: "ready" } },
    Failed: { args: { phase: "error" } },
    Empty: { args: { terms: false } },
    Advanced: {
      args: { advanced: true },
      budget: { words: 60 },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("voice-mic-device-id")).toExist()
          yield* play.click(Locator.testId("voice-dictionary-suggest-oa-worker"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "AddedSuggestion oa-worker")
        })
    }
  },
  // Gap analysis §5.3 target for Voice: 40 words at rest.
  budget: { words: 40 }
})
