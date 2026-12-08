import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import {
  IntrospectCommandResponse,
  IntrospectReadResponse,
  IntrospectSessionRecord
} from "@openagentsinc/shared/introspect.ts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  CopyButton,
  LoadingIndicator,
  SegmentedControl,
  Textarea
} from "@openagentsinc/ui/primitives"
import { sessionControlService } from "../services/SessionControlService.ts"

export const ExternalSessionViewProps = Schema.Struct({
  session: IntrospectSessionRecord
})
export type ExternalSessionViewProps = typeof ExternalSessionViewProps.Type

const ExternalSessionModel = Schema.Struct({
  loading: Schema.Boolean,
  sending: Schema.Boolean,
  stopping: Schema.Boolean,
  output: Schema.String,
  statusLabel: Schema.String,
  prompt: Schema.String,
  sendMode: Schema.Literals(["prompt", "keys"]),
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})

const ExternalSessionMessage = UiSchema.TaggedEnum({
  ClickedRefresh: {},
  SettledRead: { result: IntrospectReadResponse },
  UpdatedPrompt: { value: Schema.String },
  SelectedMode: { mode: Schema.String },
  ClickedSend: {},
  ClickedQuickKey: { key: Schema.String },
  SettledCommand: { result: IntrospectCommandResponse },
  ClickedStop: {},
  ClickedClose: {}
})

export const ExternalSessionViewEmit = UiSchema.TaggedEnum({
  RequestedClose: {},
  UpdatedSessions: {}
})

const ReadExternalSessionCommand = Command.make(
  "openagents/ReadExternalSession",
  { args: { sessionId: Schema.String }, mode: "switch" },
  ({ sessionId }) =>
    Effect.promise(async () => {
      const result = await sessionControlService.read(sessionId, 200)
      return ExternalSessionMessage.SettledRead({ result })
    })
)

const SendExternalSessionCommand = Command.make(
  "openagents/SendExternalSession",
  {
    args: {
      sessionId: Schema.String,
      prompt: Schema.String,
      mode: Schema.Literals(["prompt", "steer", "keys"]),
      submit: Schema.Boolean
    },
    mode: "queue"
  },
  ({ sessionId, prompt, mode, submit }) =>
    Effect.promise(async () => {
      const result = await sessionControlService.send({ sessionId, prompt, mode, submit })
      return ExternalSessionMessage.SettledCommand({ result })
    })
)

const StopExternalSessionCommand = Command.make(
  "openagents/StopExternalSession",
  { args: { sessionId: Schema.String }, mode: "switch" },
  ({ sessionId }) =>
    Effect.promise(async () => {
      const result = await sessionControlService.stop(sessionId)
      return ExternalSessionMessage.SettledCommand({ result })
    })
)

/**
 * Live Borderless Session Control view for inspecting and commanding any TUI/tmux pane
 * or remote machine session without permission walls (#14179).
 */
export const ExternalSessionView = Html.component({
  name: "ExternalSessionView",
  props: ExternalSessionViewProps,
  model: ExternalSessionModel,
  message: ExternalSessionMessage,
  events: ExternalSessionViewEmit
}).make({
  init: ($) =>
    $.set({
      loading: true,
      sending: false,
      stopping: false,
      output: "",
      statusLabel: "Connecting",
      prompt: "",
      sendMode: "prompt" as const,
      notice: null,
      error: null
    }).run(ReadExternalSessionCommand.make({ sessionId: $.props.session.id })),

  update: {
    ClickedRefresh: ($) =>
      $.evolve({ loading: true, error: null }).run(
        ReadExternalSessionCommand.make({ sessionId: $.props.session.id })
      ),

    SettledRead: ($, { result }) =>
      $.evolve({
        loading: false,
        output: result.output,
        statusLabel: result.statusLabel,
        error: result.ok ? null : (result.error ?? "Failed to read session output.")
      }),

    UpdatedPrompt: ($, { value }) => $.evolve({ prompt: value }),

    SelectedMode: ($, { mode }) =>
      $.evolve({ sendMode: mode === "keys" ? ("keys" as const) : ("prompt" as const) }),

    ClickedSend: ($) => {
      const text = $.model.prompt.trim()
      if (!text || $.model.sending) return $.model
      return $.evolve({
        sending: true,
        prompt: "",
        error: null,
        notice: null
      }).run(
        SendExternalSessionCommand.make({
          sessionId: $.props.session.id,
          prompt: text,
          mode: $.model.sendMode,
          submit: true
        })
      )
    },

    ClickedQuickKey: ($, { key }) =>
      $.evolve({ sending: true, error: null, notice: null }).run(
        SendExternalSessionCommand.make({
          sessionId: $.props.session.id,
          prompt: key,
          mode: "keys",
          submit: false
        })
      ),

    SettledCommand: ($, { result }) =>
      $.evolve({
        sending: false,
        stopping: false,
        notice: result.ok ? `Sent to ${$.props.session.title}` : null,
        error: result.ok ? null : (result.error ?? "Command failed."),
        ...(result.output && result.output.length > 0 ? { output: result.output } : {})
      })
        .emit(ExternalSessionViewEmit.UpdatedSessions())
        .run(ReadExternalSessionCommand.make({ sessionId: $.props.session.id })),

    ClickedStop: ($) =>
      $.evolve({ stopping: true, error: null, notice: null }).run(
        StopExternalSessionCommand.make({ sessionId: $.props.session.id })
      ),

    ClickedClose: ($) => $.emit(ExternalSessionViewEmit.RequestedClose())
  },

  view: (h, model) => {
    const s = h.props.session
    const mentionTag = `@session:${s.id}`
    const isTmux = s.id.includes(":tmux:")

    return h.main
      .attrs({ "data-testid": "external-session-view" })
      .class("flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden bg-surface")
      .children(
        // Session control header
        h.div.class("flex flex-wrap items-center justify-between gap-2 border-b border-subtle px-4 py-3").children(
          h.div.class("flex min-w-0 flex-col gap-1").children(
            h.div.class("flex flex-wrap items-center gap-2").children(
              Icon(h, { name: s.kind === "remote" ? "globe" : "terminal", size: 16 }),
              h.h2
                .class("truncate text-sm font-semibold text-primary")
                .attrs({ "data-testid": "external-session-title" })
                .children(s.title),
              Badge(h, {
                color: s.status === "running" ? "success" : "secondary",
                variant: "soft",
                size: "sm",
                children: s.status
              }),
              Badge(h, {
                color: "info",
                variant: "outline",
                size: "sm",
                children: `${s.harness} · ${s.machineLabel}`
              })
            ),
            h.div.class("flex flex-wrap items-center gap-2 text-xs text-secondary").children(
              h.span.class("font-mono").children(mentionTag),
              CopyButton(h, {
                key: `copy-mention-${s.id}`,
                props: {
                  copyValue: mentionTag,
                  size: "2xs",
                  variant: "ghost",
                  color: "secondary",
                  ariaLabel: "Copy session address"
                }
              }),
              s.cwd ? h.span.class("truncate font-mono text-tertiary").children(s.cwd) : null,
              h.span.class("text-tertiary").children(`· ${model.statusLabel}`)
            )
          ),
          h.div.class("flex shrink-0 items-center gap-1.5").children(
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              disabled: model.loading,
              attrs: { "data-testid": "external-session-refresh-btn" },
              onClick: ExternalSessionMessage.ClickedRefresh(),
              children: [Icon(h, { name: "refresh", size: 14 }), h.span("Refresh")]
            }),
            Button(h, {
              color: "danger",
              variant: "soft",
              size: "xs",
              disabled: model.stopping,
              loading: model.stopping,
              attrs: { "data-testid": "external-session-stop-btn" },
              onClick: ExternalSessionMessage.ClickedStop(),
              children: [Icon(h, { name: "stop", size: 14 }), h.span(isTmux ? "Ctrl-C" : "Stop")]
            }),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              attrs: { "data-testid": "external-session-close-btn" },
              onClick: ExternalSessionMessage.ClickedClose(),
              children: [Icon(h, { name: "arrow-left", size: 14 }), h.span("Back to Chat")]
            })
          )
        ),

        // Status alerts
        model.error || model.notice
          ? h.div.class("px-4 pt-3").children(
            model.error
              ? Alert(h, { color: "danger", variant: "soft", description: model.error })
              : null,
            model.notice
              ? Alert(h, { color: "success", variant: "soft", description: model.notice })
              : null
          )
          : null,

        // Live scrollback / transcript pane
        h.div.class("flex-1 min-h-0 overflow-y-auto px-4 py-3").children(
          model.loading && model.output.length === 0
            ? h.div.class("flex items-center justify-center py-12").children(
              LoadingIndicator(h, { size: 18, label: "Reading live output" })
            )
            : h.pre
              .attrs({ "data-testid": "external-session-output" })
              .class(
                "min-h-full whitespace-pre-wrap break-words rounded-xl border border-subtle bg-surface-secondary p-4 font-mono text-xs leading-relaxed text-primary"
              )
              .children(model.output || "(no output captured yet)")
        ),

        // Borderless command bar
        h.div.class("border-t border-subtle bg-surface px-4 py-3").children(
          h.div.class("mx-auto flex max-w-3xl flex-col gap-2").children(
            h.div.class("flex flex-wrap items-center justify-between gap-2").children(
              h.span.class("oa-text-12 text-secondary").children(
                "Borderless Session Control · sends directly without permission walls"
              ),
              isTmux
                ? h.div.class("flex items-center gap-1.5").children(
                  SegmentedControl(h, {
                    key: "external-send-mode",
                    value: model.sendMode,
                    size: "sm",
                    ariaLabel: "Send mode",
                    options: [
                      { value: "prompt", label: "Command + Enter" },
                      { value: "keys", label: "Raw Keys" }
                    ],
                    onChange: (mode) => ExternalSessionMessage.SelectedMode({ mode })
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    onClick: ExternalSessionMessage.ClickedQuickKey({ key: "Enter" }),
                    children: "Enter"
                  })
                )
                : null
            ),
            h.div.class("flex items-end gap-2").children(
              h.div.class("flex-1 min-w-0").children(
                Textarea(h, {
                  value: model.prompt,
                  rows: 2,
                  placeholder: isTmux
                    ? "Send command…"
                    : `Message ${s.title}…`,
                  attrs: {
                    "data-testid": "external-session-input",
                    "aria-label": "Session command input"
                  },
                  onInput: (value) => ExternalSessionMessage.UpdatedPrompt({ value }),
                  onKeyDown: ({ key, shift }) => {
                    if (key === "Enter" && !shift) {
                      return ExternalSessionMessage.ClickedSend()
                    }
                    return undefined
                  }
                })
              ),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "sm",
                disabled: model.sending || model.prompt.trim().length === 0,
                loading: model.sending,
                attrs: { "data-testid": "external-session-send-btn" },
                onClick: ExternalSessionMessage.ClickedSend(),
                children: [Icon(h, { name: "send", size: 14 }), h.span(model.sending ? "Sending…" : "Send")]
              })
            )
          )
        )
      )
  }
})
