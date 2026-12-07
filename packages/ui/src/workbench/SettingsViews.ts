import { Html } from "effect/ui/html"
import { Badge } from "../Badge.ts"
import { Button, ButtonLink } from "../Button.ts"
import { Icon, type IconName } from "../Icon.ts"
import { Input } from "../Input.ts"
import { SegmentedControl } from "../SegmentedControl.ts"
import { Select } from "../Select.ts"
import { Switch } from "../Switch.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle
} from "../ai/Confirmation.ts"

export const SettingsSectionHeader = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly title: string
    /** Off by default: a section needs a subtitle only when the title can't say it. */
    readonly description?: string | undefined
  }
) =>
  h.div.class("flex flex-col gap-1").children(
    h.h2.class("text-heading font-medium text-primary").children(options.title),
    options.description !== undefined && options.description !== ""
      ? h.p.class("text-xs text-secondary").children(options.description)
      : null
  )

export interface SettingsAccountCardOptions<Msg> {
  readonly initials: string
  readonly label: string
  readonly description?: string | null | undefined
  readonly signedIn: boolean
  readonly showSignInWhenSignedOut?: boolean | undefined
  readonly signInLabel?: string | undefined
  readonly signInIcon?: IconName | undefined
  readonly signInHref?: string | undefined
  readonly signInTestId?: string | undefined
  readonly onSignIn?: Msg | undefined
  readonly signOutLabel?: string | undefined
  readonly signOutIcon?: IconName | undefined
  readonly signOutTestId?: string | undefined
  readonly onSignOut?: Msg | undefined
  readonly testId?: string | undefined
}

export const SettingsAccountCard = <Msg>(
  h: Html.H<Msg>,
  options: SettingsAccountCardOptions<Msg>
) =>
  Item(h, {
    variant: "outline",
    ...(options.testId !== undefined ? { attrs: { "data-testid": options.testId } } : {})
  }).children(
    h.span.class("oa-sidebar-avatar").children(options.initials),
    ItemContent(h, [
      ItemTitle(h, options.label),
      options.description ? ItemDescription(h, options.description) : null
    ]),
    options.signedIn && options.onSignOut !== undefined
      ? ItemActions(h, [
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "xs",
            attrs: {
              ...(options.signOutTestId !== undefined
                ? { "data-testid": options.signOutTestId }
                : {})
            },
            onClick: options.onSignOut,
            children: options.signOutIcon
              ? [
                  Icon(h, { name: options.signOutIcon, size: 12 }),
                  h.span(options.signOutLabel ?? "Log out")
                ]
              : (options.signOutLabel ?? "Log out")
          })
        ])
      : !options.signedIn &&
          options.showSignInWhenSignedOut !== false &&
          (options.onSignIn !== undefined || options.signInHref !== undefined)
        ? ItemActions(h, [
            options.signInHref !== undefined
              ? ButtonLink(h, {
                  href: options.signInHref,
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  attrs: {
                    ...(options.signInTestId !== undefined
                      ? { "data-testid": options.signInTestId }
                      : {})
                  },
                  children: options.signInIcon
                    ? [
                        Icon(h, { name: options.signInIcon, size: 12 }),
                        h.span(options.signInLabel ?? "Log in")
                      ]
                    : (options.signInLabel ?? "Log in")
                })
              : Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  attrs: {
                    ...(options.signInTestId !== undefined
                      ? { "data-testid": options.signInTestId }
                      : {})
                  },
                  ...(options.onSignIn !== undefined ? { onClick: options.onSignIn } : {}),
                  children: options.signInIcon
                    ? [
                        Icon(h, { name: options.signInIcon, size: 12 }),
                        h.span(options.signInLabel ?? "Log in")
                      ]
                    : (options.signInLabel ?? "Log in")
                })
          ])
        : null
  )

export interface SettingsCreditsSummaryCardOptions<Msg> {
  readonly title?: string | undefined
  readonly layout?: "inline" | "hero" | undefined
  readonly showUsdBadge?: boolean | undefined
  readonly usdBadgeActive?: boolean | undefined
  readonly amountDisplay: string
  readonly description: string
  readonly amountTestId: string
  readonly canClaim?: boolean | undefined
  readonly claimLabel?: string | undefined
  readonly claimTestId?: string | undefined
  readonly onClaim?: Msg | undefined
  readonly showRefresh?: boolean | undefined
  readonly refreshWithIcon?: boolean | undefined
  readonly refreshTestId?: string | undefined
  readonly refreshAriaLabel?: string | undefined
  readonly onRefresh?: Msg | undefined
}

export const SettingsCreditsSummaryCard = <Msg>(
  h: Html.H<Msg>,
  options: SettingsCreditsSummaryCardOptions<Msg>
) => {
  const isHero = options.layout === "hero"
  return Item(h, { variant: "outline" }).children(
    isHero ? ItemMedia(h, { icon: "credit-card", size: 16 }) : null,
    ItemContent(h, [
      ItemTitle(
        h,
        options.showUsdBadge
          ? h.span.class("inline-flex flex-wrap items-center gap-2").children(
              h.span(options.title ?? "OpenAgents Credits"),
              Badge(h, {
                color: options.usdBadgeActive ? "success" : "secondary",
                variant: "soft",
                size: "sm",
                children: "USD"
              })
            )
          : (options.title ?? "Usage & Credits")
      ),
      isHero
        ? h.div
            .class(
              "mt-1 text-2xl font-semibold tracking-tight text-primary tabular-nums"
            )
            .attrs({ "data-testid": options.amountTestId })
            .children(options.amountDisplay)
        : null,
      ItemDescription(h, options.description)
    ]),
    ItemActions(h, [
      !isHero
        ? h.span
            .class("text-sm font-semibold text-primary tabular-nums")
            .attrs({ "data-testid": options.amountTestId })
            .children(options.amountDisplay)
        : null,
      options.canClaim && options.onClaim !== undefined
        ? Button(h, {
            color: "primary",
            variant: "solid",
            size: "xs",
            attrs: {
              ...(options.claimTestId !== undefined
                ? { "data-testid": options.claimTestId }
                : {})
            },
            onClick: options.onClaim,
            children: options.claimLabel ?? "Claim $100"
          })
        : null,
      options.showRefresh !== false && options.onRefresh !== undefined
        ? Button(h, {
            color: "secondary",
            variant: "outline",
            size: "xs",
            attrs: {
              ...(options.refreshTestId !== undefined
                ? { "data-testid": options.refreshTestId }
                : {}),
              ...(options.refreshAriaLabel !== undefined
                ? { "aria-label": options.refreshAriaLabel }
                : {})
            },
            onClick: options.onRefresh,
            children: options.refreshWithIcon
              ? [Icon(h, { name: "refresh", size: 12 }), h.span("Refresh")]
              : "Refresh"
          })
        : null
    ])
  )
}

export interface SettingsProviderEndpointCardOptions<Msg> {
  readonly cardKey: string
  readonly testId: string
  readonly title: string
  readonly description: string
  readonly statusLabel: string
  readonly statusColor: "secondary" | "success" | "warning" | "danger" | "info"
  readonly statusBadgeTestId: string
  readonly inputValue: string
  readonly inputPlaceholder: string
  readonly inputType?: "password" | "url" | "text" | undefined
  readonly inputAriaLabel: string
  readonly inputTestId: string
  readonly onInput: (value: string) => Msg
  readonly saveLabel: string
  readonly saveDisabled: boolean
  readonly saveTestId: string
  readonly onSave: Msg
  readonly testLabel: string
  readonly testDisabled: boolean
  readonly testTestId: string
  readonly onTest: Msg
  readonly showClear?: boolean | undefined
  readonly clearDisabled?: boolean | undefined
  readonly clearTestId?: string | undefined
  readonly onClear?: Msg | undefined
  readonly metaText?: string | null | undefined
  readonly metaTestId: string
  readonly errorText?: string | null | undefined
  readonly errorTestId: string
}

export const SettingsProviderEndpointCard = <Msg>(
  h: Html.H<Msg>,
  options: SettingsProviderEndpointCardOptions<Msg>
) =>
  h.section
    .key(options.cardKey)
    .class("oa-app-local-card")
    .attrs({ "data-testid": options.testId })
    .children(
      h.div.class("oa-app-local-header").children(
        h.div.class("flex flex-col gap-0.5 min-w-0").children(
          h.div.class("flex items-center gap-2").children(
            h.h3.class("text-sm font-semibold text-primary").children(options.title),
            Badge(h, {
              color: options.statusColor,
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": options.statusBadgeTestId },
              children: options.statusLabel
            })
          ),
          h.p.class("text-xs text-secondary").children(options.description)
        )
      ),
      h.div.class("flex flex-col gap-2 pt-1").children(
        h.div.class("flex items-center gap-2").children(
          h.div.class("flex-1 min-w-0").children(
            Input(h, {
              value: options.inputValue,
              placeholder: options.inputPlaceholder,
              type: options.inputType ?? "password",
              size: "sm",
              variant: "outline",
              ariaLabel: options.inputAriaLabel,
              testId: options.inputTestId,
              onInput: options.onInput
            })
          ),
          Button(h, {
            color: "primary",
            variant: "solid",
            size: "sm",
            disabled: options.saveDisabled,
            attrs: { "data-testid": options.saveTestId },
            onClick: options.onSave,
            children: options.saveLabel
          }),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            disabled: options.testDisabled,
            attrs: { "data-testid": options.testTestId },
            onClick: options.onTest,
            children: options.testLabel
          }),
          options.showClear && options.onClear !== undefined
            ? Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "sm",
                disabled: Boolean(options.clearDisabled),
                attrs: {
                  ...(options.clearTestId !== undefined
                    ? { "data-testid": options.clearTestId }
                    : {})
                },
                onClick: options.onClear,
                children: "Clear"
              })
            : null
        ),
        options.metaText
          ? h.div
              .class("text-xs text-secondary")
              .attrs({ "data-testid": options.metaTestId })
              .children(options.metaText)
          : null,
        options.errorText
          ? h.div
              .class("text-xs text-danger")
              .attrs({ "data-testid": options.errorTestId })
              .children(options.errorText)
          : null
      )
    )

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
}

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
    : [
        ...props.micDevices,
        { value: currentMicId, label: `Saved device (${currentMicId.slice(0, 12)})` }
      ]
  const dictionaryTerms = props.customDictionary
  const dictionaryLower = new Set(dictionaryTerms.map((term) => term.toLowerCase()))
  const suggestions = props.suggestedTerms ?? DEFAULT_VOICE_DICTIONARY_SUGGESTIONS
  const remainingSuggestions = suggestions.filter(
    (term) => !dictionaryLower.has(term.toLowerCase())
  )
  const maxSec = props.micTestMaxSec ?? 10
  const levelPct = Math.min(100, Math.max(4, Math.round(props.micTestLevel * 100)))

  return h.div
    .class("flex flex-col gap-3")
    .attrs({ "data-testid": "account-voice-panel" })
    .children(
      Item(h, {
        variant: "outline",
        attrs: { "data-testid": "voice-mic-section" }
      }).children(
        ItemMedia(h, { icon: "mic", size: 15 }),
        ItemContent(h, [
          ItemTitle(h, "Microphone input"),
          ItemDescription(
            h,
            "Choose which audio input device OpenAgents uses for voice dictation and Live Duplex."
          ),
          h.div.class("mt-2.5 flex flex-wrap items-center gap-2").children(
            h.div.class("min-w-48 flex-1 sm:max-w-xs").children(
              Select(h, {
                key: "voice-mic-select",
                props: {
                  value: currentMicId,
                  items: micItems,
                  size: "sm",
                  block: true,
                  ariaLabel: "Microphone input device",
                  testId: "voice-mic-select"
                },
                onEmit: {
                  Picked: ({ value }) => cb.onSelectMicrophone(value)
                }
              })
            ),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              loading: props.micEnumerating,
              attrs: {
                "aria-label": "Refresh microphones",
                "data-testid": "voice-mic-refresh-btn"
              },
              onClick: cb.onRefreshMicrophones,
              children: [
                Icon(h, { name: "refresh", size: 12 }),
                h.span(props.micEnumerating ? "Scanning…" : "Refresh")
              ]
            })
          )
        ])
      ),

      Item(h, {
        variant: "outline",
        attrs: { "data-testid": "voice-mic-test-section" }
      }).children(
        ItemMedia(h, { icon: "radio", size: 15 }),
        ItemContent(h, [
          ItemTitle(h, "Test microphone"),
          ItemDescription(
            h,
            "Record up to 10 seconds locally to check input level and play back on this device. Audio never leaves your browser."
          ),
          props.micTestPhase !== "idle" || props.micTestStatus !== null
            ? h.div
                .attrs({ "data-testid": "voice-mic-test-status" })
                .class(
                  "mt-2.5 flex flex-col gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2.5"
                )
                .children(
                  h.div.class("flex flex-wrap items-center justify-between gap-2 text-xs").children(
                    h.span
                      .class(props.micTestPhase === "error" ? "text-danger" : "text-secondary")
                      .children(
                        props.micTestStatus ??
                          (props.micTestPhase === "recording"
                            ? `Recording (${props.micTestElapsedSec}s / ${maxSec}s)…`
                            : "Ready")
                      ),
                    props.micTestPhase === "recording"
                      ? h.span
                          .class("text-xs text-primary tabular-nums")
                          .children(`${props.micTestElapsedSec}s / ${maxSec}s`)
                      : null
                  ),
                  props.micTestPhase === "recording"
                    ? h.div
                        .attrs({
                          "data-testid": "voice-mic-level-bar",
                          role: "progressbar",
                          "aria-label": "Microphone input level",
                          "aria-valuemin": "0",
                          "aria-valuemax": "100",
                          "aria-valuenow": String(levelPct)
                        })
                        .class("h-1.5 w-full overflow-hidden rounded-full bg-surface-tertiary")
                        .children(
                          h.div
                            .class("h-full rounded-full bg-primary transition-[width] duration-100")
                            .style({ width: `${levelPct}%` })
                        )
                    : null,
                  props.micTestPhase === "ready"
                    ? h.div.class("flex flex-wrap items-center gap-2").children(
                        Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "xs",
                          attrs: { "data-testid": "voice-mic-play-btn" },
                          onClick: cb.onToggleMicPlayback,
                          children: [
                            Icon(h, {
                              name: props.micTestPlaying ? "square" : "volume-2",
                              size: 12
                            }),
                            h.span(props.micTestPlaying ? "Pause" : "Play back")
                          ]
                        }),
                        Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "xs",
                          attrs: { "data-testid": "voice-mic-discard-btn" },
                          onClick: cb.onDiscardMicTest,
                          children: "Discard"
                        })
                      )
                    : null
                )
            : null
        ]),
        ItemActions(h, [
          props.micTestPhase === "recording" || props.micTestPhase === "starting"
            ? Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                disabled: props.micTestPhase === "starting",
                attrs: { "data-testid": "voice-mic-stop-btn" },
                onClick: cb.onStopMicTest,
                children: [Icon(h, { name: "square", size: 11 }), h.span("Stop")]
              })
            : Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                attrs: { "data-testid": "voice-mic-test-btn" },
                onClick: cb.onStartMicTest,
                children: [
                  Icon(h, {
                    name: props.micTestPhase === "ready" ? "rotate-ccw" : "mic",
                    size: 12
                  }),
                  h.span(props.micTestPhase === "ready" ? "Test again" : "Test microphone")
                ]
              })
        ])
      ),

      h.section
        .attrs({ "data-testid": "voice-cleanup-section" })
        .class("flex flex-col gap-2")
        .children(
          h.span
            .class("text-xs font-medium text-tertiary")
            .children("Transcription & Cleanup"),
          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Silence filtering"),
              ItemDescription(
                h,
                "Skip background noise and low-energy silence before transcribing speech."
              )
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: props.silenceFiltering,
                ariaLabel: "Silence filtering",
                testId: "voice-silence-filtering-switch",
                onCheckedChange: cb.onToggleSilenceFiltering
              })
            ])
          ),
          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Remove filler words"),
              ItemDescription(
                h,
                "Automatically strip spoken hesitation fillers like \"um\" and \"uh\" from transcripts."
              )
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: props.removeFillerWords,
                ariaLabel: "Remove filler words",
                testId: "voice-remove-filler-words-switch",
                onCheckedChange: cb.onToggleRemoveFillerWords
              })
            ])
          )
        ),

      Item(h, {
        variant: "outline",
        attrs: { "data-testid": "voice-dictionary-section" }
      }).children(
        ItemContent(h, [
          ItemTitle(h, "Custom dictionary"),
          ItemDescription(
            h,
            "Add project names, frameworks, and technical identifiers so speech cleanup preserves their exact spelling."
          ),
          h.div.class("mt-2.5 flex items-center gap-2").children(
            h.div.class("min-w-0 flex-1").children(
              Input(h, {
                value: props.dictionaryDraft,
                size: "sm",
                placeholder: "Effect, Confect, oa-worker, libghostty",
                ariaLabel: "Add custom dictionary terms",
                testId: "voice-dictionary-input",
                onInput: cb.onChangeDictionaryDraft,
                onKeyDown: ({ key, composing }) =>
                  key === "Enter" && !composing ? cb.onAddDictionaryTerms : undefined
              })
            ),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "sm",
              disabled: props.dictionaryDraft.trim().length === 0,
              attrs: { "data-testid": "voice-dictionary-add-btn" },
              onClick: cb.onAddDictionaryTerms,
              children: [Icon(h, { name: "plus", size: 12 }), h.span("Add")]
            })
          ),
          dictionaryTerms.length > 0
            ? h.div
                .attrs({ "data-testid": "voice-dictionary-terms" })
                .class("mt-2.5 flex flex-wrap gap-1.5")
                .children(
                  ...dictionaryTerms.map((term) =>
                    h.span
                      .key(`dict-${term}`)
                      .attrs({ "data-testid": `voice-dictionary-term-${term}` })
                      .class(
                        "inline-flex items-center gap-1 rounded-md border border-default bg-surface-secondary py-0.5 pr-1 pl-2 text-xs text-primary"
                      )
                      .children(
                        h.span(term),
                        Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "3xs",
                          uniform: true,
                          attrs: {
                            "aria-label": `Remove ${term}`,
                            "data-testid": `voice-dictionary-remove-${term}`
                          },
                          onClick: cb.onRemoveDictionaryTerm(term),
                          children: Icon(h, { name: "x", size: 11 })
                        })
                      )
                  )
                )
            : h.p
                .class("mt-2 text-xs text-tertiary")
                .children("No custom dictionary terms added yet."),
          remainingSuggestions.length > 0
            ? h.div.class("mt-2 flex flex-wrap items-center gap-1.5").children(
                h.span.class("text-xs text-tertiary").children("Quick add:"),
                ...remainingSuggestions.map((term) =>
                  Button(h, {
                    key: `suggest-${term}`,
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    attrs: { "data-testid": `voice-dictionary-suggest-${term}` },
                    onClick: cb.onAddSuggestedTerm(term),
                    children: [Icon(h, { name: "plus", size: 10 }), h.span(term)]
                  })
                )
              )
            : null
        ])
      ),

      Item(h, { variant: "outline" }).children(
        ItemMedia(h, { icon: "volume-2", size: 15 }),
        ItemContent(h, [
          ItemTitle(h, "Auto-speak replies"),
          ItemDescription(
            h,
            "Automatically read assistant replies aloud during voice and Live Duplex sessions."
          )
        ]),
        ItemActions(h, [
          Switch(h, {
            checked: props.autoSpeak,
            ariaLabel: "Auto-speak replies",
            label: "Auto-speak",
            testId: "voice-autospeak-switch",
            onCheckedChange: cb.onToggleAutoSpeak
          })
        ])
      ),

      h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
        Item(h, { variant: "outline" }).children(
          ItemContent(h, [
            ItemTitle(h, "Speech rate"),
            ItemDescription(h, "Playback speed for spoken assistant replies."),
            h.div.class("pt-2").children(
              SegmentedControl(h, {
                key: "voice-rate-control",
                value: String(props.speechRate),
                size: "sm",
                ariaLabel: "Voice speech rate",
                testId: "voice-rate-control",
                options: [
                  { value: "0.85", label: "0.85×" },
                  { value: "1", label: "1.0×" },
                  { value: "1.15", label: "1.15×" },
                  { value: "1.3", label: "1.3×" }
                ],
                onChange: cb.onSelectSpeechRate
              })
            )
          ])
        ),
        Item(h, { variant: "outline" }).children(
          ItemContent(h, [
            ItemTitle(h, "Silence commit"),
            ItemDescription(
              h,
              "Pause duration before Live Voice submits your spoken turn."
            ),
            h.div.class("pt-2").children(
              SegmentedControl(h, {
                key: "voice-vad-control",
                value: String(props.vadSilenceMs),
                size: "sm",
                ariaLabel: "Live Voice silence timeout",
                testId: "voice-vad-control",
                options: [
                  { value: "800", label: "0.8s" },
                  { value: "1200", label: "1.2s" },
                  { value: "1800", label: "1.8s" }
                ],
                onChange: cb.onSelectVadSilence
              })
            )
          ])
        )
      ),

      Item(h, { variant: "muted" }).children(
        ItemMedia(h, { icon: "radio", size: 15 }),
        ItemContent(h, [
          ItemTitle(h, "Keyboard shortcuts"),
          ItemDescription(
            h,
            "Press ⌥Space in any conversation to toggle voice dictation, or ⌥⇧Space to start a Live Voice Duplex session."
          )
        ])
      )
    )
}

export type SettingsGpuVendor = "apple" | "nvidia" | "amd" | "intel" | "unknown"
export type SettingsGpuMemoryType = "discrete" | "unified" | "none"
export type SettingsGpuDiagnosticCode =
  | "driver_too_old"
  | "windows_driver_update_required"
  | "amd_unified_apu_detected"
  | "amd_discrete_detected"
  | "intel_arc_detected"
  | null

export interface SettingsLocalGpuDeviceView {
  readonly index: number
  readonly vendor: SettingsGpuVendor
  readonly name: string
  readonly pciDeviceId?: string | undefined
  readonly memoryType: SettingsGpuMemoryType
  readonly vramTotalMB: number
  readonly vramFreeMB: number
  readonly vramUsedByOthersMB: number
  readonly contentionWarning: boolean
  readonly smMajor: number
  readonly smMinor: number
  readonly appleFamily: number
  readonly integratedIgpu: boolean
  readonly interconnectRank: number
  readonly supportedByEngine: boolean
  readonly diagnosticCode: SettingsGpuDiagnosticCode
}

export const formatGpuVramTelemetry = (device: {
  readonly memoryType: SettingsGpuMemoryType
  readonly vramTotalMB: number
  readonly vramFreeMB: number
  readonly vramUsedByOthersMB?: number | undefined
}): string => {
  if (device.vramTotalMB <= 0) {
    return "0.0 / 0.0 GB VRAM"
  }
  const freeGB = (Math.max(0, device.vramFreeMB) / 1024).toFixed(1)
  const totalGB = (device.vramTotalMB / 1024).toFixed(1)
  if (device.memoryType === "unified") {
    return `${freeGB} / ${totalGB} GB unified`
  }
  return `${freeGB} / ${totalGB} GB VRAM free`
}

export const formatGpuArchitectureLabel = (
  device: Pick<
    SettingsLocalGpuDeviceView,
    "vendor" | "memoryType" | "smMajor" | "smMinor" | "appleFamily" | "integratedIgpu"
  >,
  driverVersion?: string | null
): string => {
  const parts: Array<string> = []
  if (device.vendor === "apple") {
    parts.push("Metal")
    if (device.appleFamily > 0) {
      parts.push(`Family ${device.appleFamily}`)
    }
    parts.push("Unified")
  } else if (device.vendor === "nvidia") {
    if (device.smMajor >= 12) {
      parts.push(`Blackwell · SM ${device.smMajor}.${device.smMinor}`)
    } else if (device.smMajor > 0) {
      parts.push(`CUDA · SM ${device.smMajor}.${device.smMinor}`)
    } else {
      parts.push("CUDA")
    }
    if (device.memoryType === "unified") {
      parts.push("Unified")
    }
    if (driverVersion && driverVersion.trim().length > 0) {
      parts.push(`Driver ${driverVersion.trim()}`)
    }
  } else if (device.vendor === "amd") {
    parts.push(
      device.integratedIgpu
        ? "AMD Integrated iGPU"
        : device.memoryType === "unified"
          ? "AMD Unified APU"
          : "AMD Discrete GPU"
    )
  } else if (device.vendor === "intel") {
    parts.push(device.integratedIgpu ? "Intel Integrated iGPU" : "Intel Arc Discrete GPU")
  } else {
    parts.push("GPU")
  }
  return parts.join(" · ")
}

export const formatHardwareDiagnosticCallout = (input: {
  readonly diagnosticCode?: SettingsGpuDiagnosticCode | undefined
  readonly driverVersion?: string | null | undefined
  readonly smMajor?: number | undefined
  readonly reason?: string | null | undefined
}): { readonly tone: "warning" | "danger" | "info"; readonly text: string } | null => {
  const minDrv = (input.smMajor ?? 0) >= 12 ? 570 : 535
  switch (input.diagnosticCode) {
    case "windows_driver_update_required":
      return {
        tone: "warning",
        text:
          input.reason ??
          `NVIDIA Windows driver ${input.driverVersion ?? "installed"} is below the CUDA ${minDrv}+ floor. Update your NVIDIA driver and click Re-probe Hardware.`
      }
    case "driver_too_old":
      return {
        tone: "warning",
        text:
          input.reason ??
          `NVIDIA driver ${input.driverVersion ?? "installed"} is below the CUDA ${minDrv}+ floor. Upgrade to nvidia-driver-${minDrv}+ and click Re-probe Hardware.`
      }
    case "amd_unified_apu_detected":
      return {
        tone: "info",
        text:
          input.reason ??
          "Detected an AMD unified-memory APU. Local Psionic inference currently requires Apple Silicon Metal or NVIDIA CUDA."
      }
    case "amd_discrete_detected":
      return {
        tone: "info",
        text:
          input.reason ??
          "Detected a discrete AMD Radeon GPU. Local Psionic inference currently requires Apple Silicon Metal or NVIDIA CUDA."
      }
    case "intel_arc_detected":
      return {
        tone: "info",
        text:
          input.reason ??
          "Detected an Intel Arc discrete GPU. Local Psionic inference currently requires Apple Silicon Metal or NVIDIA CUDA."
      }
    default:
      return null
  }
}

export interface SettingsLocalHardwareCardOptions<Msg> {
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly supported: boolean
  readonly temporarilyBlocked?: boolean | undefined
  readonly verdict?: string | undefined
  readonly reason?: string | null | undefined
  readonly backend: "metal" | "cuda" | "none"
  readonly systemRamGB: number
  readonly driverVersion?: string | null | undefined
  readonly cudaDriverFloorOk?: boolean | undefined
  readonly diagnosticCode?: SettingsGpuDiagnosticCode | undefined
  readonly devices: ReadonlyArray<SettingsLocalGpuDeviceView>
  readonly reprobing?: boolean | undefined
  readonly reprobeDisabled?: boolean | undefined
  readonly onReprobe: Msg
  readonly bootstrapEnabled: boolean
  readonly bootstrapDisabled?: boolean | undefined
  readonly bootstrapStatusText?: string | null | undefined
  readonly onToggleBootstrap: (enabled: boolean) => Msg
  readonly testId?: string | undefined
}

export const SettingsLocalHardwareCard = <Msg>(
  h: Html.H<Msg>,
  options: SettingsLocalHardwareCardOptions<Msg>
) => {
  const nonIgpuDevices = options.devices.filter((d) => !d.integratedIgpu)
  const primaryDevice =
    nonIgpuDevices.find((d) => d.supportedByEngine) ??
    nonIgpuDevices[0] ??
    options.devices[0] ??
    null
  const anyContended =
    options.temporarilyBlocked === true ||
    options.verdict === "LM_HW_VRAM_CONTENTION" ||
    options.devices.some((d) => !d.integratedIgpu && d.contentionWarning)

  const headerStatus: {
    readonly label: string
    readonly color: "secondary" | "success" | "warning" | "danger" | "info"
  } = anyContended
    ? { label: "VRAM Contention", color: "warning" }
    : options.cudaDriverFloorOk === false || options.verdict === "LM_HW_DRIVER_TOO_OLD"
      ? { label: "Driver Update Needed", color: "warning" }
      : options.verdict === "LM_HW_UNSUPPORTED_GPU_VENDOR"
        ? { label: "Unsupported GPU", color: "info" }
        : options.supported
          ? {
              label: options.backend === "metal" ? "Metal Ready" : "CUDA Ready",
              color: "success"
            }
          : { label: "No Supported GPU", color: "secondary" }

  const effectiveDiagnostic =
    options.diagnosticCode ?? primaryDevice?.diagnosticCode ?? null
  const diagnosticCallout = formatHardwareDiagnosticCallout({
    diagnosticCode: effectiveDiagnostic,
    driverVersion: options.driverVersion,
    smMajor: primaryDevice?.smMajor,
    reason: options.reason
  })

  return h.section
    .key("settings-local-hardware-card")
    .class("oa-app-local-card flex flex-col gap-3")
    .attrs({ "data-testid": options.testId ?? "local-hardware-settings-card" })
    .children(
      h.div.class("oa-app-local-header flex items-start justify-between gap-3").children(
        h.div.class("flex flex-col gap-0.5 min-w-0").children(
          h.div.class("flex flex-wrap items-center gap-2").children(
            h.h3
              .class("text-sm font-semibold text-primary")
              .children(options.title ?? "Local GPU & Memory Telemetry"),
            Badge(h, {
              color: headerStatus.color,
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "local-hw-status-badge" },
              children: headerStatus.label
            })
          ),
          h.p
            .class("text-xs text-secondary")
            .attrs({ "data-testid": "local-hw-summary-text" })
            .children(
              options.description ??
                options.reason ??
                `System RAM: ${options.systemRamGB} GB`
            )
        ),
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "xs",
          loading: Boolean(options.reprobing),
          disabled: Boolean(options.reprobeDisabled || options.reprobing),
          attrs: {
            "aria-label": "Re-probe Hardware",
            "data-testid": "local-hw-reprobe-btn"
          },
          onClick: options.onReprobe,
          children: [
            Icon(h, { name: "refresh", size: 12 }),
            h.span(options.reprobing ? "Probing…" : "Re-probe Hardware")
          ]
        })
      ),

      options.devices.length > 0
        ? h.div
            .class("flex flex-col gap-2")
            .attrs({ "data-testid": "local-hw-device-list" })
            .children(
              ...options.devices.map((dev) => {
                const isPrimary = primaryDevice !== null && primaryDevice.index === dev.index
                const archText = formatGpuArchitectureLabel(dev, options.driverVersion)
                const vramText = formatGpuVramTelemetry(dev)
                const usedGB = (dev.vramUsedByOthersMB / 1024).toFixed(1)

                return Item(h, {
                  variant: "outline",
                  attrs: {
                    "data-testid": `local-hw-device-${dev.index}`,
                    "data-primary": isPrimary && !dev.integratedIgpu ? "true" : undefined,
                    "data-igpu": dev.integratedIgpu ? "true" : undefined
                  }
                }).children(
                  ItemMedia(h, {
                    icon: dev.vendor === "apple" ? "laptop" : "monitor",
                    size: 15
                  }),
                  ItemContent(h, [
                    ItemTitle(
                      h,
                      h.span.class("inline-flex flex-wrap items-center gap-1.5").children(
                        h.span(dev.name),
                        dev.integratedIgpu
                          ? Badge(h, {
                              color: "secondary",
                              variant: "soft",
                              size: "sm",
                              pill: true,
                              attrs: {
                                "data-testid": `local-hw-device-role-${dev.index}`
                              },
                              children: "Secondary iGPU (excluded)"
                            })
                          : isPrimary && dev.supportedByEngine
                            ? Badge(h, {
                                color: "success",
                                variant: "soft",
                                size: "sm",
                                pill: true,
                                attrs: {
                                  "data-testid": `local-hw-device-role-${dev.index}`
                                },
                                children: "Primary"
                              })
                            : null,
                        dev.contentionWarning
                          ? Badge(h, {
                              color: "warning",
                              variant: "soft",
                              size: "sm",
                              pill: true,
                              attrs: {
                                "data-testid": `local-hw-device-contention-${dev.index}`
                              },
                              children: `${usedGB} GB in use`
                            })
                          : null
                      )
                    ),
                    ItemDescription(h, archText)
                  ]),
                  ItemActions(h, [
                    h.span
                      .class("text-xs text-primary tabular-nums")
                      .attrs({ "data-testid": `local-hw-device-vram-${dev.index}` })
                      .children(vramText)
                  ])
                )
              })
            )
        : null,

      diagnosticCallout
        ? h.div
            .class(
              diagnosticCallout.tone === "warning"
                ? "flex items-start gap-2 rounded-lg border border-default bg-surface-secondary px-3 py-2 text-xs text-warning"
                : "flex items-start gap-2 rounded-lg border border-default bg-surface-secondary px-3 py-2 text-xs text-secondary"
            )
            .attrs({
              role: "status",
              "data-testid": "local-hw-diagnostic-banner"
            })
            .children(
              Icon(h, {
                name: diagnosticCallout.tone === "warning" ? "warning" : "info",
                size: 14
              }),
              h.span(diagnosticCallout.text)
            )
        : anyContended && options.reason
          ? h.div
              .class(
                "flex items-start gap-2 rounded-lg border border-default bg-surface-secondary px-3 py-2 text-xs text-warning"
              )
              .attrs({
                role: "status",
                "data-testid": "local-hw-contention-banner"
              })
              .children(
                Icon(h, { name: "warning", size: 14 }),
                h.span(options.reason)
              )
          : null,

      Item(h, {
        variant: "outline",
        attrs: { "data-testid": "local-model-bootstrap-row" }
      }).children(
        ItemMedia(h, { icon: "zap", size: 15 }),
        ItemContent(h, [
          ItemTitle(
            h,
            h.span.class("inline-flex flex-wrap items-center gap-2").children(
              h.span("Instant bootstrap & background upgrade"),
              options.bootstrapStatusText
                ? Badge(h, {
                    color: "info",
                    variant: "soft",
                    size: "sm",
                    pill: true,
                    attrs: { "data-testid": "local-model-bootstrap-status" },
                    children: options.bootstrapStatusText
                  })
                : null
            )
          ),
          ItemDescription(
            h,
            "Start chatting immediately with a compact local tier while your recommended full Qwen4 checkpoint downloads and verifies in the background."
          )
        ]),
        ItemActions(h, [
          Switch(h, {
            checked: options.bootstrapEnabled,
            disabled: Boolean(options.bootstrapDisabled),
            ariaLabel: "Instant bootstrap and background upgrade",
            testId: "local-model-bootstrap-switch",
            onCheckedChange: options.onToggleBootstrap
          })
        ])
      )
    )
}

export const renderLocalModelHardwareSettingsCard = SettingsLocalHardwareCard
