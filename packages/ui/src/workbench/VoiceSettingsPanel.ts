import type { Html } from "effect/ui/html"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { Input } from "../Input.ts"
import { SegmentedControl } from "../SegmentedControl.ts"
import { Select } from "../Select.ts"
import { Switch } from "../Switch.ts"
import { SettingsAdvanced, SettingsRow, SettingsSection } from "./SettingsSection.ts"

export interface VoiceMicDeviceOption {
  readonly value: string
  readonly label: string
}

export type VoiceMicTestPhase = "idle" | "starting" | "recording" | "ready" | "error"

export const DEFAULT_VOICE_DICTIONARY_SUGGESTIONS: ReadonlyArray<string> = [
  "Effect",
  "Confect",
  "oa-worker",
  "libghostty"
]

export interface VoiceSettingsPanelProps {
  readonly microphoneDeviceId: string
  readonly micDevices: ReadonlyArray<VoiceMicDeviceOption>
  readonly micEnumerating: boolean
  readonly micTestPhase: VoiceMicTestPhase
  readonly micTestElapsedSec: number
  readonly micTestMaxSec?: number | undefined
  readonly micTestLevel: number
  readonly micTestPlaying: boolean
  readonly micTestStatus: string | null
  readonly silenceFiltering: boolean
  readonly removeFillerWords: boolean
  readonly customDictionary: ReadonlyArray<string>
  readonly dictionaryDraft: string
  readonly suggestedTerms?: ReadonlyArray<string> | undefined
  readonly autoSpeak: boolean
  readonly speechRate: number
  readonly vadSilenceMs: number
  /** Optional provider key status for deep-linking from the voice panel. */
  readonly providerKeyStatus?: string | undefined
  /** The ids of the open `Advanced` folds on the host surface. */
  readonly advancedOpen: ReadonlyArray<string>
}

export interface VoiceSettingsPanelCallbacks<Msg> {
  readonly onSelectMicrophone: (deviceId: string) => Msg
  readonly onRefreshMicrophones: Msg
  readonly onStartMicTest: Msg
  readonly onStopMicTest: Msg
  readonly onToggleMicPlayback: Msg
  readonly onDiscardMicTest: Msg
  readonly onToggleSilenceFiltering: (enabled: boolean) => Msg
  readonly onToggleRemoveFillerWords: (enabled: boolean) => Msg
  readonly onChangeDictionaryDraft: (value: string) => Msg
  readonly onAddDictionaryTerms: Msg
  readonly onAddSuggestedTerm: (term: string) => Msg
  readonly onRemoveDictionaryTerm: (term: string) => Msg
  readonly onToggleAutoSpeak: (enabled: boolean) => Msg
  readonly onSelectSpeechRate: (rate: string) => Msg
  readonly onSelectVadSilence: (ms: string) => Msg
  readonly onToggleAdvanced: (id: string, open: boolean) => Msg
  readonly onOpenProviderKey?: Msg | undefined
}

/** The id of the voice section's `Advanced` fold. */
export const VOICE_ADVANCED_ID = "voice"

const iconButton = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly icon: "refresh" | "x" | "plus" | "play" | "square"
    readonly label: string
    readonly testId: string
    readonly onClick: Msg
    readonly loading?: boolean | undefined
    readonly disabled?: boolean | undefined
  }
) =>
  Button(h, {
    color: "secondary",
    variant: "ghost",
    size: "xs",
    uniform: true,
    loading: options.loading,
    disabled: options.disabled,
    attrs: { "aria-label": options.label, "data-testid": options.testId },
    onClick: options.onClick,
    children: Icon(h, { name: options.icon, size: 14 })
  })

/**
 * The voice settings section (docs/design/COMPONENT-LIBRARY.md §4.28).
 *
 * Flat rows, one control each, explanation as hints. Device ids, the pause in
 * milliseconds, suggested words and the shortcuts sit in one `Advanced` fold.
 */
export const renderVoiceSettingsPanel = <Msg>(
  h: Html.H<Msg>,
  props: VoiceSettingsPanelProps,
  cb: VoiceSettingsPanelCallbacks<Msg>
) => {
  const currentMicId = props.microphoneDeviceId || "default"
  const micItems: Array<VoiceMicDeviceOption> = props.micDevices.some(
    (d) => d.value === currentMicId
  )
    ? [...props.micDevices]
    : [...props.micDevices, { value: currentMicId, label: "Saved device" }]
  const dictionaryTerms = props.customDictionary
  const dictionaryLower = new Set(dictionaryTerms.map((term) => term.toLowerCase()))
  const suggestions = props.suggestedTerms ?? DEFAULT_VOICE_DICTIONARY_SUGGESTIONS
  const remainingSuggestions = suggestions.filter(
    (term) => !dictionaryLower.has(term.toLowerCase())
  )
  const maxSec = props.micTestMaxSec ?? 10
  const levelPct = Math.min(100, Math.max(4, Math.round(props.micTestLevel * 100)))
  const testing = props.micTestPhase === "recording" || props.micTestPhase === "starting"
  const showTestStatus = props.micTestPhase !== "idle" || props.micTestStatus !== null
  const statusText = props.micTestStatus ??
    (props.micTestPhase === "recording" ? `${props.micTestElapsedSec}s of ${maxSec}s` : null)

  const testControl = h.span.class("oa-settings-value").children(
    showTestStatus
      ? h.span
        .class("oa-settings-value")
        .attrs({
          "data-testid": "voice-mic-test-status",
          "data-phase": props.micTestPhase,
          role: props.micTestPhase === "error" ? "alert" : "status"
        })
        .children(
          statusText !== null
            ? h.span
              .class("oa-settings-note")
              .attrs({ "data-tone": props.micTestPhase === "error" ? "alert" : "muted" })
              .children(statusText)
            : null,
          props.micTestPhase === "recording"
            ? h.span
              .class("oa-voice-meter")
              .attrs({
                "data-testid": "voice-mic-level-bar",
                role: "progressbar",
                "aria-label": "Microphone level",
                "aria-valuemin": "0",
                "aria-valuemax": "100",
                "aria-valuenow": String(levelPct)
              })
              .children(h.span.style({ width: `${levelPct}%` }))
            : null,
          props.micTestPhase === "ready"
            ? iconButton(h, {
              icon: props.micTestPlaying ? "square" : "play",
              label: props.micTestPlaying ? "Pause" : "Play back",
              testId: "voice-mic-play-btn",
              onClick: cb.onToggleMicPlayback
            })
            : null,
          props.micTestPhase === "ready"
            ? iconButton(h, {
              icon: "x",
              label: "Discard",
              testId: "voice-mic-discard-btn",
              onClick: cb.onDiscardMicTest
            })
            : null
        )
      : null,
    testing
      ? Button(h, {
        color: "secondary",
        variant: "outline",
        size: "xs",
        disabled: props.micTestPhase === "starting",
        attrs: { "data-testid": "voice-mic-stop-btn" },
        onClick: cb.onStopMicTest,
        children: "Stop"
      })
      : Button(h, {
        color: "secondary",
        variant: "outline",
        size: "xs",
        attrs: { "data-testid": "voice-mic-test-btn" },
        onClick: cb.onStartMicTest,
        children: props.micTestPhase === "ready" ? "Test again" : "Test"
      })
  )

  const terms = dictionaryTerms.length > 0
    ? h.div
      .class("oa-voice-terms")
      .attrs({ "data-testid": "voice-dictionary-terms", "aria-label": "Dictionary", role: "list" })
      .children(
        ...dictionaryTerms.map((term) =>
          h.span
            .key(`dict-${term}`)
            .class("oa-voice-term")
            .attrs({ role: "listitem", "data-testid": `voice-dictionary-term-${term}` })
            .children(
              h.span(term),
              iconButton(h, {
                icon: "x",
                label: `Remove ${term}`,
                testId: `voice-dictionary-remove-${term}`,
                onClick: cb.onRemoveDictionaryTerm(term)
              })
            )
        )
      )
    : null

  return h.div
    .class("oa-settings-shell-section")
    .attrs({ "data-testid": "account-voice-panel" })
    .children(
      SettingsSection(h, {
        title: "Voice",
        hideTitle: true,
        rows: [
          SettingsRow(h, {
            key: "voice-row-mic",
            icon: "mic",
            label: "Microphone",
            testId: "voice-mic-section",
            hint: { id: "voice-hint-mic", sentence: "The input for dictation and live voice." },
            control: h.span.class("oa-settings-value").children(
              Select(h, {
                key: "voice-mic-select",
                props: {
                  value: currentMicId,
                  items: micItems,
                  size: "sm",
                  ariaLabel: "Microphone",
                  testId: "voice-mic-select"
                },
                onEmit: {
                  Picked: ({ value }) => cb.onSelectMicrophone(value)
                }
              }),
              iconButton(h, {
                icon: "refresh",
                label: "Refresh microphones",
                testId: "voice-mic-refresh-btn",
                loading: props.micEnumerating,
                onClick: cb.onRefreshMicrophones
              })
            )
          }),
          SettingsRow(h, {
            key: "voice-row-test",
            icon: "radio",
            label: "Test microphone",
            testId: "voice-mic-test-section",
            hint: {
              id: "voice-hint-test",
              name: "Test",
              sentence: `Records ${maxSec} seconds to play back. Audio stays in your browser.`
            },
            control: testControl
          }),
          SettingsRow(h, {
            key: "voice-row-silence",
            icon: "volume-x",
            label: "Trim silence",
            testId: "voice-cleanup-section",
            hint: {
              id: "voice-hint-silence",
              sentence: "Skips background noise and silence before transcribing."
            },
            control: Switch(h, {
              checked: props.silenceFiltering,
              ariaLabel: "Trim silence",
              testId: "voice-silence-filtering-switch",
              onCheckedChange: cb.onToggleSilenceFiltering
            })
          }),
          SettingsRow(h, {
            key: "voice-row-filler",
            icon: "audio-lines",
            label: "Remove filler words",
            hint: {
              id: "voice-hint-filler",
              name: "Filler words",
              sentence: "Drops um and uh from transcripts."
            },
            control: Switch(h, {
              checked: props.removeFillerWords,
              ariaLabel: "Remove filler words",
              testId: "voice-remove-filler-words-switch",
              onCheckedChange: cb.onToggleRemoveFillerWords
            })
          }),
          SettingsRow(h, {
            key: "voice-row-provider-key",
            icon: "key",
            label: "Provider key",
            testId: "voice-provider-key-row",
            hint: {
              id: "voice-hint-provider-key",
              sentence: "API key for cloud speech and live voice."
            },
            control: h.span.class("oa-settings-value").children(
              props.providerKeyStatus !== undefined
                ? h.span.class("oa-settings-note").children(props.providerKeyStatus)
                : null,
              cb.onOpenProviderKey !== undefined
                ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: { "data-testid": "voice-provider-key-btn" },
                  onClick: cb.onOpenProviderKey,
                  children: "Manage"
                })
                : h.a
                  .class("oa-settings-link")
                  .attrs({ href: "/settings/accounts", "data-testid": "voice-provider-key-link" })
                  .children("Manage")
            )
          }),
          SettingsRow(h, {
            key: "voice-row-dictionary",
            icon: "bookmark",
            label: "Dictionary",
            testId: "voice-dictionary-section",
            hint: {
              id: "voice-hint-dictionary",
              sentence: "Words we keep spelled exactly, like project names."
            },
            control: h.span.class("oa-settings-value").children(
              Input(h, {
                value: props.dictionaryDraft,
                size: "sm",
                placeholder: "Add a word",
                ariaLabel: "Add dictionary words",
                testId: "voice-dictionary-input",
                onInput: cb.onChangeDictionaryDraft,
                onKeyDown: ({ key, composing }) =>
                  key === "Enter" && !composing ? cb.onAddDictionaryTerms : undefined
              }),
              iconButton(h, {
                icon: "plus",
                label: "Add",
                testId: "voice-dictionary-add-btn",
                disabled: props.dictionaryDraft.trim().length === 0,
                onClick: cb.onAddDictionaryTerms
              })
            )
          })
        ],
        after: [terms]
      }),
      SettingsSection(h, {
        title: "Replies",
        rows: [
          SettingsRow(h, {
            key: "voice-row-speak",
            icon: "volume-2",
            label: "Speak replies",
            hint: { id: "voice-hint-speak", sentence: "Reads replies aloud in voice conversations." },
            control: Switch(h, {
              checked: props.autoSpeak,
              ariaLabel: "Speak replies",
              testId: "voice-autospeak-switch",
              onCheckedChange: cb.onToggleAutoSpeak
            })
          }),
          SettingsRow(h, {
            key: "voice-row-rate",
            icon: "gauge",
            label: "Speed",
            hint: { id: "voice-hint-rate", sentence: "How fast we read replies aloud." },
            control: SegmentedControl(h, {
              key: "voice-rate-control",
              value: String(props.speechRate),
              size: "sm",
              ariaLabel: "Speed",
              testId: "voice-rate-control",
              options: [
                { value: "0.85", label: "0.85×" },
                { value: "1", label: "1×" },
                { value: "1.15", label: "1.15×" },
                { value: "1.3", label: "1.3×" }
              ],
              onChange: cb.onSelectSpeechRate
            })
          }),
          SettingsRow(h, {
            key: "voice-row-pause",
            icon: "clock",
            label: "Pause before sending",
            hint: {
              id: "voice-hint-pause",
              name: "Pause",
              sentence: "How long you stay quiet before live voice sends."
            },
            control: SegmentedControl(h, {
              key: "voice-vad-control",
              value: String(props.vadSilenceMs),
              size: "sm",
              ariaLabel: "Pause before sending",
              testId: "voice-vad-control",
              options: [
                { value: "800", label: "0.8s" },
                { value: "1200", label: "1.2s" },
                { value: "1800", label: "1.8s" }
              ],
              onChange: cb.onSelectVadSilence
            })
          })
        ],
        after: [
          SettingsAdvanced(h, {
            id: VOICE_ADVANCED_ID,
            openIds: props.advancedOpen,
            onToggle: cb.onToggleAdvanced,
            rows: [
              SettingsRow(h, {
                key: "voice-adv-device",
                pair: { primary: "Device ID", muted: currentMicId },
                testId: "voice-mic-device-id"
              }),
              SettingsRow(h, {
                key: "voice-adv-pause",
                pair: { primary: "Silence timeout", muted: `${props.vadSilenceMs} ms` }
              }),
              SettingsRow(h, {
                key: "voice-adv-dictation",
                pair: { primary: "Dictation", muted: "⌥Space" }
              }),
              SettingsRow(h, {
                key: "voice-adv-live",
                pair: { primary: "Live voice", muted: "⌥⇧Space" }
              }),
              remainingSuggestions.length > 0
                ? SettingsRow(h, {
                  key: "voice-adv-suggest",
                  label: "Suggested words",
                  control: h.span.class("oa-voice-terms").children(
                    ...remainingSuggestions.map((term) =>
                      Button(h, {
                        key: `suggest-${term}`,
                        color: "secondary",
                        variant: "ghost",
                        size: "xs",
                        attrs: {
                          "aria-label": `Add ${term}`,
                          "data-testid": `voice-dictionary-suggest-${term}`
                        },
                        onClick: cb.onAddSuggestedTerm(term),
                        children: term
                      })
                    )
                  )
                })
                : null
            ]
          })
        ]
      })
    )
}
