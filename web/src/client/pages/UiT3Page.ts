import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  Icon,
  Switch,
  T3Composer,
  T3ControlSize,
  T3EffortLevel,
  T3RuntimeMode,
  ThemeToggle,
  UiThemeMode
} from "../../ui/index.ts"

export const UiT3PageProps = Schema.Struct({
  theme: UiThemeMode
})
export type UiT3PageProps = typeof UiT3PageProps.Type

export const UiT3PageEvents = UiSchema.TaggedEnum({
  RequestedToggleTheme: {}
})
export type UiT3PageEvents = typeof UiT3PageEvents.Type

const SubmittedEntry = Schema.Struct({
  prompt: Schema.String,
  model: Schema.String,
  effort: T3EffortLevel,
  runtimeMode: T3RuntimeMode
})

const UiT3PageModel = Schema.Struct({
  controlSize: T3ControlSize,
  showContextStrip: Schema.Boolean,
  running: Schema.Boolean,
  submissions: Schema.Array(SubmittedEntry)
})

const UiT3PageMessage = UiSchema.TaggedEnum({
  ClickedToggleTheme: {},
  ToggledControlSize: {},
  ToggledContextStrip: { checked: Schema.Boolean },
  ToggledRunning: { checked: Schema.Boolean },
  ComposerSubmitted: {
    prompt: Schema.String,
    model: Schema.String,
    effort: T3EffortLevel,
    runtimeMode: T3RuntimeMode
  },
  ComposerStopped: {},
  ClearedLog: {}
})

export const UiT3Page = Html.component({
  name: "UiT3Page",
  props: UiT3PageProps,
  model: UiT3PageModel,
  message: UiT3PageMessage,
  events: UiT3PageEvents,
  restore: false
}).make({
  init: () => ({
    controlSize: "sm" as const,
    showContextStrip: true,
    running: false,
    submissions: []
  }),
  update: {
    ClickedToggleTheme: ($) => $.emit(UiT3PageEvents.RequestedToggleTheme()),
    ToggledControlSize: ($) =>
      $.evolve({ controlSize: $.model.controlSize === "sm" ? "xs" : "sm" }),
    ToggledContextStrip: ($, { checked }) => $.evolve({ showContextStrip: checked }),
    ToggledRunning: ($, { checked }) => $.evolve({ running: checked }),
    ComposerSubmitted: ($, payload) =>
      $.evolve({
        running: true,
        submissions: [payload, ...$.model.submissions].slice(0, 8)
      }),
    ComposerStopped: ($) => $.evolve({ running: false }),
    ClearedLog: ($) => $.evolve({ submissions: [] })
  },
  view: (h, model) => {
    const theme = h.props.theme
    return h.main
      .attrs({ "data-testid": "ui-t3-page" })
      .class("mx-auto w-full max-w-5xl flex-1 space-y-6 px-4 py-8")
      .children(
        // Header
        h.div.class("flex flex-wrap items-center justify-between gap-4 border-b border-default pb-6").children(
          h.div.children(
            h.div.class("mb-2 flex items-center gap-2").children(
              Badge(h, { color: "info", variant: "soft", pill: true, children: "Composer Surface" }),
              Badge(h, { color: "success", variant: "outline", pill: true, children: "Effect UI" })
            ),
            h.h1.class("heading-xl text-primary").children("T3 Composer Input Bar"),
            h.p.class("mt-1 text-sm text-secondary").children(
              "OpenAgents ComposerSurface, ProviderModelPicker, and Permissions controls in pure @effect/ui."
            )
          ),
          h.div.class("flex items-center gap-2").children(
            ThemeToggle(h, {
              theme,
              showLabel: true,
              testId: "ui-t3-theme-toggle",
              onToggle: UiT3PageMessage.ClickedToggleTheme()
            }),
            ButtonLink(h, {
              href: "/ui",
              color: "secondary",
              variant: "outline",
              size: "sm",
              pill: true,
              children: [
                Icon(h, { name: "arrow-left", size: 14 }),
                h.span("All UI Components")
              ]
            })
          )
        ),

        // Interactive Stage
        Card(h, { elevation: "secondary", className: "p-6" }).children(
          h.div.class("mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-subtle pb-4").children(
            h.div.children(
              h.h2.class("heading-sm text-primary").children("Interactive Composer"),
              h.p.class("mt-0.5 text-xs text-secondary").children(
                "Try typing a prompt, switching models & reasoning effort, previewing permission modes, or toggling compact mode."
              )
            ),
            h.div.class("flex flex-wrap items-center gap-4").children(
              Switch(h, {
                checked: model.showContextStrip,
                label: "Context strip",
                testId: "t3-toggle-context-strip",
                onCheckedChange: (checked) => UiT3PageMessage.ToggledContextStrip({ checked })
              }),
              Switch(h, {
                checked: model.running,
                label: "Running state",
                testId: "t3-toggle-running",
                onCheckedChange: (checked) => UiT3PageMessage.ToggledRunning({ checked })
              }),
              Button(h, {
                size: "xs",
                variant: "outline",
                color: "secondary",
                onClick: UiT3PageMessage.ToggledControlSize(),
                children: `Controls: ${model.controlSize}`
              })
            )
          ),

          // Stage surface showing frosted glass over subtle background
          h.div.class("relative rounded-xl border border-subtle bg-surface px-4 py-12 sm:px-8").children(
            T3Composer(h, {
              key: "t3-composer-demo",
              props: {
                placeholder: "Ask anything...",
                controlSize: model.controlSize,
                showContextStrip: model.showContextStrip,
                running: model.running,
                environmentLabel: "openagents.com",
                branchLabel: "main",
                testId: "t3-composer-demo"
              },
              onEmit: {
                Submitted: ({ prompt, model, effort, runtimeMode }) =>
                  UiT3PageMessage.ComposerSubmitted({ prompt, model, effort, runtimeMode }),
                SubmittedMultiModel: () => undefined,
                RequestedTargetHandoff: () => undefined,
                ChangedDraft: () => undefined,
                Stopped: () => UiT3PageMessage.ComposerStopped(),
                ChangedModel: () => undefined,
                ChangedEffort: () => undefined,
                ChangedRuntimeMode: () => undefined,
                ChangedDispatchMode: () => undefined,
                RequestedSendQueuedNow: () => undefined,
                RequestedRemoveQueued: () => undefined,
                SavedQueuedEdit: () => undefined,
                ExecutedSlashCommand: () => undefined,
                UpdatedStashEntries: () => undefined,
                RequestedOpenEnvironments: () => undefined,
                RequestedIngestUrl: () => undefined,
                ToggledDictation: () => undefined,
                ToggledLiveVoice: () => undefined,
                StoppedVoice: () => undefined
              }
            })
          )
        ),

        // Event log
        model.submissions.length > 0
          ? Card(h, { elevation: "secondary", className: "p-5" }).children(
            h.div.class("mb-3 flex items-center justify-between").children(
              h.h3.class("heading-xs text-primary").children("Submitted Payloads"),
              Button(h, {
                size: "2xs",
                variant: "ghost",
                color: "secondary",
                onClick: UiT3PageMessage.ClearedLog(),
                children: "Clear"
              })
            ),
            h.div.class("space-y-2").children(
              ...model.submissions.map((entry) =>
                h.div.class("flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-surface px-3 py-2 text-xs").children(
                  h.span.class("font-medium text-primary").children(entry.prompt),
                  h.div.class("flex items-center gap-1.5").children(
                    Badge(h, { color: "secondary", variant: "soft", size: "sm", children: entry.model }),
                    Badge(h, { color: "info", variant: "outline", size: "sm", children: `effort: ${entry.effort}` }),
                    Badge(h, { color: "secondary", variant: "outline", size: "sm", children: entry.runtimeMode })
                  )
                )
              )
            )
          )
          : null,

        // Token & Anatomy Reference
        Card(h, { elevation: "secondary", className: "p-5" }).children(
          h.h2.class("heading-sm text-primary mb-1").children("Composer Styling Anatomy"),
          h.p.class("text-xs text-secondary mb-4").children(
            "Direct semantic token mapping for the OpenAgents Composer Surface."
          ),
          h.div.class("grid gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs").children(
            h.div.class("rounded-lg border border-subtle bg-surface p-3 space-y-1").children(
              h.div.class("font-semibold text-primary").children("Shell & Glass Surface"),
              h.div.class("text-secondary").children("max-w: 46rem · rounded-2xl (16px)"),
              h.div.class("text-secondary").children("Light: 80% white, blur(12px), saturate(1.14)"),
              h.div.class("text-secondary").children("Dark: 80% #0a0a0a/97%, blur(16px), saturate(1.08)")
            ),
            h.div.class("rounded-lg border border-subtle bg-surface p-3 space-y-1").children(
              h.div.class("font-semibold text-primary").children("Outline & Elevation"),
              h.div.class("text-secondary").children("Light: 1px rgb(0 0 0 / 8%) + 0 1px 2px shadow"),
              h.div.class("text-secondary").children("Dark: 1px white/5% + inset top 3% highlight"),
              h.div.class("text-secondary").children("Context strip masks timeline below card")
            ),
            h.div.class("rounded-lg border border-subtle bg-surface p-3 space-y-1").children(
              h.div.class("font-semibold text-primary").children("Controls & Popovers"),
              h.div.class("text-secondary").children("Radius: 0.5rem · sm (28px) / xs (24px)"),
              h.div.class("text-secondary").children("Unified Provider + Model + Effort trigger"),
              h.div.class("text-secondary").children("Segmented Permissions radio with hover preview")
            )
          )
        )
      )
  }
})
