import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  OAControlSize,
  OAEditorEngine,
  OAEffortLevel,
  OARuntimeMode
} from "@openagentsinc/ui/composer"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { UiThemeMode } from "@openagentsinc/ui/contracts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  Switch
} from "@openagentsinc/ui/primitives"
import { ThemeToggle } from "@openagentsinc/ui/tokens"

export const UiComposerPageProps = Schema.Struct({
  theme: UiThemeMode
})
export type UiComposerPageProps = typeof UiComposerPageProps.Type

export const UiComposerPageEvents = UiSchema.TaggedEnum({
  RequestedToggleTheme: {}
})
export type UiComposerPageEvents = typeof UiComposerPageEvents.Type

const SubmittedEntry = Schema.Struct({
  prompt: Schema.String,
  model: Schema.String,
  effort: OAEffortLevel,
  runtimeMode: OARuntimeMode
})

const UiComposerPageModel = Schema.Struct({
  controlSize: OAControlSize,
  editorEngine: OAEditorEngine,
  compactNotch: Schema.Boolean,
  showContextStrip: Schema.Boolean,
  running: Schema.Boolean,
  submissions: Schema.Array(SubmittedEntry)
})

const UiComposerPageMessage = UiSchema.TaggedEnum({
  ClickedToggleTheme: {},
  ToggledControlSize: {},
  ToggledEditorEngine: {},
  ToggledCompactNotch: { checked: Schema.Boolean },
  ToggledContextStrip: { checked: Schema.Boolean },
  ToggledRunning: { checked: Schema.Boolean },
  ComposerSubmitted: {
    prompt: Schema.String,
    model: Schema.String,
    effort: OAEffortLevel,
    runtimeMode: OARuntimeMode
  },
  ComposerStopped: {},
  ClearedLog: {}
})

const DEMO_MENTION_FILES = [
  { path: "web/src/ui/ai/OAComposer.ts", name: "OAComposer.ts", kind: "file" as const, size: 32000 },
  { path: "web/src/shared/composer.ts", name: "composer.ts", kind: "file" as const, size: 28000 },
  { path: "web/src/styles/oa-composer.css", name: "oa-composer.css", kind: "file" as const, size: 42000 }
]

const DEMO_PROMPT_SUGGESTIONS = [
  "Refactor OAComposer to use headless ProseMirror in effect/ui",
  "Audit paste security and atomic inline chip two-stage Backspace"
]

export const UiComposerPage = Html.component({
  name: "UiComposerPage",
  props: UiComposerPageProps,
  model: UiComposerPageModel,
  message: UiComposerPageMessage,
  events: UiComposerPageEvents,
  restore: false
}).make({
  init: () => ({
    controlSize: "sm" as const,
    editorEngine: "prosemirror" as const,
    compactNotch: false,
    showContextStrip: true,
    running: false,
    submissions: []
  }),
  update: {
    ClickedToggleTheme: ($) => $.emit(UiComposerPageEvents.RequestedToggleTheme()),
    ToggledControlSize: ($) =>
      $.evolve({ controlSize: $.model.controlSize === "sm" ? "xs" : "sm" }),
    ToggledEditorEngine: ($) =>
      $.evolve({
        editorEngine: $.model.editorEngine === "prosemirror" ? "textarea" : "prosemirror"
      }),
    ToggledCompactNotch: ($, { checked }) => $.evolve({ compactNotch: checked }),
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
      .attrs({ "data-testid": "ui-composer-page" })
      .class("mx-auto w-full max-w-5xl flex-1 space-y-6 px-4 py-8")
      .children(
        // Header
        h.div.class("flex flex-wrap items-center justify-between gap-4 border-b border-default pb-6").children(
          h.div.children(
            h.div.class("mb-2 flex items-center gap-2").children(
              Badge(h, { color: "info", variant: "soft", pill: true, children: "Composer Surface" }),
              Badge(h, { color: "success", variant: "outline", pill: true, children: "Effect UI" })
            ),
            h.h1.class("heading-xl text-primary").children("OA Composer Input Bar"),
            h.p.class("mt-1 text-sm text-secondary").children(
              "OpenAgents ComposerSurface, ProviderModelPicker, and Permissions controls in pure effect/ui."
            )
          ),
          h.div.class("flex items-center gap-2").children(
            ThemeToggle(h, {
              theme,
              showLabel: true,
              testId: "ui-composer-theme-toggle",
              onToggle: UiComposerPageMessage.ClickedToggleTheme()
            }),
            ButtonLink(h, {
              href: "/ui/desktop-kit",
              color: "secondary",
              variant: "outline",
              size: "sm",
              pill: true,
              children: [
                Icon(h, { name: "monitor", size: 14 }),
                h.span("Desktop Kit")
              ]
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
                checked: model.compactNotch,
                label: "Text notch",
                testId: "oa-toggle-text-notch",
                onCheckedChange: (checked) => UiComposerPageMessage.ToggledCompactNotch({ checked })
              }),
              Switch(h, {
                checked: model.showContextStrip,
                label: "Context strip",
                testId: "oa-toggle-context-strip",
                onCheckedChange: (checked) => UiComposerPageMessage.ToggledContextStrip({ checked })
              }),
              Switch(h, {
                checked: model.running,
                label: "Running state",
                testId: "oa-toggle-running",
                onCheckedChange: (checked) => UiComposerPageMessage.ToggledRunning({ checked })
              }),
              Button(h, {
                size: "xs",
                variant: "outline",
                color: "secondary",
                attrs: { "data-testid": "oa-toggle-engine-btn" },
                onClick: UiComposerPageMessage.ToggledEditorEngine(),
                children: `Engine: ${model.editorEngine}`
              }),
              Button(h, {
                size: "xs",
                variant: "outline",
                color: "secondary",
                onClick: UiComposerPageMessage.ToggledControlSize(),
                children: `Controls: ${model.controlSize}`
              })
            )
          ),

          // Stage surface showing frosted glass over subtle background
          h.div.class("relative rounded-xl border border-subtle bg-surface px-4 py-12 sm:px-8").children(
            OAComposer(h, {
              key: `oa-composer-demo-${model.editorEngine}`,
              props: {
                editorEngine: model.editorEngine,
                compactNotch: model.compactNotch,
                placeholder: "Ask anything… (@file, /plan, !bash, **bold**, ```ts)",
                mentionFiles: DEMO_MENTION_FILES,
                promptSuggestions: DEMO_PROMPT_SUGGESTIONS,
                controlSize: model.controlSize,
                showContextStrip: model.showContextStrip,
                running: model.running,
                environmentLabel: "openagents.com",
                branchLabel: "main",
                testId: "oa-composer-demo"
              },
              onEmit: {
                Submitted: ({ prompt, model, effort, runtimeMode }) =>
                  UiComposerPageMessage.ComposerSubmitted({ prompt, model, effort, runtimeMode }),
                SubmittedMultiModel: () => undefined,
                RequestedTargetHandoff: () => undefined,
                ChangedDraft: () => undefined,
                Stopped: () => UiComposerPageMessage.ComposerStopped(),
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
                onClick: UiComposerPageMessage.ClearedLog(),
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
