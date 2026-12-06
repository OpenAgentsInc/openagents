// Firm reason: 6 (Approved @openagentsinc/ui monochrome Effect v4 workbench component for Project-scoped Interactions, [ASK] digest dispatch, and reply-ready session resume).
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  InteractionDeliveryChannel,
  InteractionRecord,
  InteractionResumeMode,
  type InteractionExternalBinding
} from "@openagentsinc/shared/interactions.ts"
import type { WorkflowQuestionView } from "@openagentsinc/shared/workflows.ts"
import { Icon } from "../icons/index.ts"
import {
  Badge,
  Button,
  Input,
  Textarea
} from "../primitives/index.ts"

export const ProjectInteractionsPanelProps = Schema.Struct({
  interactions: Schema.Array(InteractionRecord),
  busyInteractionId: Schema.optional(Schema.NullOr(Schema.String)),
  creatingAsk: Schema.optional(Schema.Boolean),
  defaultTargetConversationId: Schema.optional(Schema.NullOr(Schema.String))
})
export type ProjectInteractionsPanelProps = typeof ProjectInteractionsPanelProps.Type

export const ProjectInteractionsPanelModel = Schema.Struct({
  composerOpen: Schema.Boolean,
  channel: InteractionDeliveryChannel,
  recipientRef: Schema.String,
  prompt: Schema.String,
  resumeMode: InteractionResumeMode,
  showResolved: Schema.Boolean,
  noteOpenById: Schema.Record(Schema.String, Schema.Boolean),
  noteDraftById: Schema.Record(Schema.String, Schema.String)
})
export type ProjectInteractionsPanelModel = typeof ProjectInteractionsPanelModel.Type

export const ProjectInteractionsPanelMessage = UiSchema.TaggedEnum({
  ToggledComposer: {},
  PickedChannel: { channel: InteractionDeliveryChannel },
  UpdatedRecipient: { value: Schema.String },
  UpdatedPrompt: { value: Schema.String },
  PickedResumeMode: { mode: InteractionResumeMode },
  SubmittedNewAsk: {},
  ToggledShowResolved: {},
  ToggledNoteInput: { interactionId: Schema.String },
  UpdatedNoteDraft: { interactionId: Schema.String, value: Schema.String },
  ClickedChoice: { interactionId: Schema.String, choiceId: Schema.String },
  SubmittedFreeformNote: { interactionId: Schema.String },
  ClickedFeedExternalReply: { interactionId: Schema.String },
  ClickedWithdraw: { interactionId: Schema.String },
  ClickedOpenSession: { conversationId: Schema.String }
})
export type ProjectInteractionsPanelMessage = typeof ProjectInteractionsPanelMessage.Type

export const ProjectInteractionsPanelEvents = UiSchema.TaggedEnum({
  RequestedCreateInteraction: {
    channel: InteractionDeliveryChannel,
    recipientRef: Schema.optional(Schema.String),
    prompt: Schema.String,
    resumeMode: InteractionResumeMode,
    targetId: Schema.optional(Schema.String)
  },
  RequestedResolveInteraction: {
    interactionId: Schema.String,
    choiceId: Schema.optional(Schema.String),
    freeformText: Schema.optional(Schema.String),
    injectIntoSession: Schema.Boolean
  },
  RequestedWithdrawInteraction: {
    interactionId: Schema.String
  },
  RequestedOpenSession: {
    conversationId: Schema.String
  }
})
export type ProjectInteractionsPanelEvents = typeof ProjectInteractionsPanelEvents.Type

const formatBindingLabel = (binding: InteractionExternalBinding | undefined): string => {
  if (!binding) return "In-App"
  const channelLabel =
    binding.channel === "email"
      ? "Email"
      : binding.channel === "slack"
        ? "Slack"
        : binding.channel === "sms"
          ? "SMS"
          : "In-App"
  return binding.recipient && binding.recipient !== "in_app"
    ? `${channelLabel} · ${binding.recipient}`
    : channelLabel
}

export const ProjectInteractionsPanel = Html.component({
  name: "ProjectInteractionsPanel",
  props: ProjectInteractionsPanelProps,
  model: ProjectInteractionsPanelModel,
  message: ProjectInteractionsPanelMessage,
  events: ProjectInteractionsPanelEvents,
  restore: false
}).make({
  init: () => ({
    composerOpen: false,
    channel: "email" as const,
    recipientRef: "",
    prompt: "",
    resumeMode: "confirm" as const,
    showResolved: false,
    noteOpenById: {},
    noteDraftById: {}
  }),

  update: {
    ToggledComposer: ($) => $.evolve({ composerOpen: !$.model.composerOpen }),

    PickedChannel: ($, { channel }) =>
      $.evolve({
        channel,
        resumeMode: channel === "in_app" ? "auto" : $.model.resumeMode
      }),

    UpdatedRecipient: ($, { value }) => $.evolve({ recipientRef: value }),

    UpdatedPrompt: ($, { value }) => $.evolve({ prompt: value }),

    PickedResumeMode: ($, { mode }) => $.evolve({ resumeMode: mode }),

    SubmittedNewAsk: ($) => {
      const prompt = $.model.prompt.trim()
      const recipientRef = $.model.recipientRef.trim()
      const needsRecipient = $.model.channel === "email" || $.model.channel === "slack"
      if (prompt.length === 0 || (needsRecipient && recipientRef.length === 0)) {
        return $.model
      }
      const defaultTarget = $.props.defaultTargetConversationId ?? undefined
      return $.evolve({
        composerOpen: false,
        prompt: ""
      }).emit(
        ProjectInteractionsPanelEvents.RequestedCreateInteraction({
          channel: $.model.channel,
          ...(recipientRef.length > 0 ? { recipientRef } : {}),
          prompt,
          resumeMode: $.model.resumeMode,
          ...(defaultTarget ? { targetId: defaultTarget } : {})
        })
      )
    },

    ToggledShowResolved: ($) => $.evolve({ showResolved: !$.model.showResolved }),

    ToggledNoteInput: ($, { interactionId }) =>
      $.evolve({
        noteOpenById: {
          ...$.model.noteOpenById,
          [interactionId]: !$.model.noteOpenById[interactionId]
        }
      }),

    UpdatedNoteDraft: ($, { interactionId, value }) =>
      $.evolve({
        noteDraftById: {
          ...$.model.noteDraftById,
          [interactionId]: value
        }
      }),

    ClickedChoice: ($, { interactionId, choiceId }) => {
      const note = ($.model.noteDraftById[interactionId] ?? "").trim()
      return $.evolve({
        noteOpenById: { ...$.model.noteOpenById, [interactionId]: false },
        noteDraftById: { ...$.model.noteDraftById, [interactionId]: "" }
      }).emit(
        ProjectInteractionsPanelEvents.RequestedResolveInteraction({
          interactionId,
          choiceId,
          ...(note.length > 0 ? { freeformText: note } : {}),
          injectIntoSession: true
        })
      )
    },

    SubmittedFreeformNote: ($, { interactionId }) => {
      const note = ($.model.noteDraftById[interactionId] ?? "").trim()
      if (note.length === 0) return $.model
      return $.evolve({
        noteOpenById: { ...$.model.noteOpenById, [interactionId]: false },
        noteDraftById: { ...$.model.noteDraftById, [interactionId]: "" }
      }).emit(
        ProjectInteractionsPanelEvents.RequestedResolveInteraction({
          interactionId,
          freeformText: note,
          injectIntoSession: true
        })
      )
    },

    ClickedFeedExternalReply: ($, { interactionId }) =>
      $.emit(
        ProjectInteractionsPanelEvents.RequestedResolveInteraction({
          interactionId,
          injectIntoSession: true
        })
      ),

    ClickedWithdraw: ($, { interactionId }) =>
      $.emit(
        ProjectInteractionsPanelEvents.RequestedWithdrawInteraction({ interactionId })
      ),

    ClickedOpenSession: ($, { conversationId }) =>
      $.emit(
        ProjectInteractionsPanelEvents.RequestedOpenSession({ conversationId })
      )
  },

  view: (h, model) => {
    const { interactions, busyInteractionId, creatingAsk } = h.props
    const activeItems = interactions.filter(
      (i) => i.state === "open" || i.state === "viewed" || i.state === "draft"
    )
    const resolvedItems = interactions.filter((i) => i.state === "resolved")
    const replyReadyCount = activeItems.filter((i) => i.hasPendingExternalReply).length
    const needsRecipient = model.channel === "email" || model.channel === "slack"
    const canSubmitAsk =
      !creatingAsk &&
      model.prompt.trim().length > 0 &&
      (!needsRecipient || model.recipientRef.trim().length > 0)

    return h.div
      .attrs({ "data-testid": "project-interactions-panel" })
      .class("flex flex-col gap-2.5")
      .children(
        h.div.class("flex items-center justify-between gap-2 px-0.5").children(
          h.div.class("flex items-center gap-1.5").children(
            h.span
              .class("text-[11px] font-semibold uppercase tracking-wide text-tertiary")
              .children("Asks & Decisions"),
            activeItems.length > 0
              ? Badge(h, {
                  color: replyReadyCount > 0 ? "info" : "secondary",
                  variant: replyReadyCount > 0 ? "solid" : "soft",
                  size: "sm",
                  pill: true,
                  attrs: { "data-testid": "project-interactions-active-badge" },
                  children:
                    replyReadyCount > 0
                      ? `${replyReadyCount} reply ready`
                      : String(activeItems.length)
                })
              : null
          ),
          h.div.class("flex items-center gap-1").children(
            resolvedItems.length > 0
              ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "3xs",
                  attrs: { "data-testid": "toggle-resolved-interactions-btn" },
                  onClick: ProjectInteractionsPanelMessage.ToggledShowResolved(),
                  children: model.showResolved
                    ? "Hide resolved"
                    : `Resolved (${resolvedItems.length})`
                })
              : null,
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "3xs",
              attrs: { "data-testid": "new-interaction-toggle-btn" },
              onClick: ProjectInteractionsPanelMessage.ToggledComposer(),
              children: [
                Icon(h, { name: "plus", size: 11 }),
                h.span(model.composerOpen ? "Close" : "Ask")
              ]
            })
          )
        ),

        model.composerOpen
          ? h.div
              .attrs({ "data-testid": "new-interaction-form" })
              .class("flex flex-col gap-2 rounded-xl border border-default bg-surface p-3")
              .children(
                h.div.class("flex flex-wrap items-center justify-between gap-1.5").children(
                  h.div.class("flex items-center gap-1").children(
                    ...(
                      [
                        { id: "email" as const, label: "Email [ASK]" },
                        { id: "slack" as const, label: "Slack [ASK]" },
                        { id: "in_app" as const, label: "In-App" }
                      ] as const
                    ).map((ch) =>
                      Button(h, {
                        key: `ask-ch-${ch.id}`,
                        color: model.channel === ch.id ? "primary" : "secondary",
                        variant: model.channel === ch.id ? "solid" : "ghost",
                        size: "3xs",
                        attrs: { "data-testid": `ask-channel-${ch.id}` },
                        onClick: ProjectInteractionsPanelMessage.PickedChannel({
                          channel: ch.id
                        }),
                        children: ch.label
                      })
                    )
                  ),
                  model.channel !== "in_app"
                    ? Button(h, {
                        color: "secondary",
                        variant: "ghost",
                        size: "3xs",
                        attrs: { "data-testid": "ask-resume-mode-toggle" },
                        onClick: ProjectInteractionsPanelMessage.PickedResumeMode({
                          mode: model.resumeMode === "auto" ? "confirm" : "auto"
                        }),
                        children:
                          model.resumeMode === "auto"
                            ? "Auto-feed reply"
                            : "Review before feed"
                      })
                    : null
                ),
                needsRecipient
                  ? Input(h, {
                      value: model.recipientRef,
                      placeholder:
                        model.channel === "email"
                          ? "Recipient email (e.g. reviewer@company.com)"
                          : "Slack channel or webhook (#product or @handle)",
                      size: "xs",
                      ariaLabel: "Ask recipient",
                      testId: "ask-recipient-input",
                      onInput: (value) =>
                        ProjectInteractionsPanelMessage.UpdatedRecipient({ value })
                    })
                  : null,
                Textarea(h, {
                  value: model.prompt,
                  placeholder:
                    "Pointed question or numbered options (e.g. Should we use lazy backfill or dual-write?)…",
                  rows: 2,
                  size: "sm",
                  attrs: {
                    "aria-label": "Ask question",
                    "data-testid": "ask-prompt-input"
                  },
                  onInput: (value) =>
                    ProjectInteractionsPanelMessage.UpdatedPrompt({ value })
                }),
                h.div.class("flex items-center justify-between gap-2").children(
                  h.span
                    .class("text-[11px] text-tertiary")
                    .children("Tip: also available in chat via /email, /slack, or /ask"),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "2xs",
                    loading: Boolean(creatingAsk),
                    disabled: !canSubmitAsk,
                    attrs: { "data-testid": "ask-submit-btn" },
                    onClick: ProjectInteractionsPanelMessage.SubmittedNewAsk(),
                    children: [Icon(h, { name: "send", size: 11 }), h.span("Send [ASK]")]
                  })
                )
              )
          : null,

        ...activeItems.map((ixn) => {
          const isBusy = busyInteractionId === ixn.interactionId
          const primaryBinding = ixn.externalBindings[0]
          const pendingReply = ixn.pendingExternalReply
          const noteOpen = Boolean(model.noteOpenById[ixn.interactionId])
          const noteDraft = model.noteDraftById[ixn.interactionId] ?? ""

          return h.div
            .key(`ixn-card-${ixn.interactionId}`)
            .attrs({ "data-testid": `interaction-card-${ixn.interactionId}` })
            .class(
              ixn.hasPendingExternalReply
                ? "flex flex-col gap-2 rounded-xl border border-strong bg-surface-elevated p-3"
                : "flex flex-col gap-2 rounded-xl border border-subtle bg-surface p-3"
            )
            .children(
              h.div.class("flex items-start justify-between gap-2").children(
                h.div.class("flex min-w-0 flex-wrap items-center gap-1.5").children(
                  Badge(h, {
                    color: ixn.hasPendingExternalReply ? "info" : "secondary",
                    variant: ixn.hasPendingExternalReply ? "solid" : "outline",
                    size: "sm",
                    children: ixn.hasPendingExternalReply
                      ? "Reply ready"
                      : ixn.state === "draft"
                        ? "Draft (confirm taint)"
                        : formatBindingLabel(primaryBinding)
                  }),
                  primaryBinding && !ixn.hasPendingExternalReply
                    ? Badge(h, {
                        color: "secondary",
                        variant: "soft",
                        size: "sm",
                        children: primaryBinding.deliveryStatus
                      })
                    : null
                ),
                h.div.class("flex shrink-0 items-center gap-1").children(
                  ixn.targetKind === "conversation"
                    ? Button(h, {
                        color: "secondary",
                        variant: "ghost",
                        size: "3xs",
                        attrs: {
                          "data-testid": `interaction-open-session-${ixn.interactionId}`
                        },
                        onClick: ProjectInteractionsPanelMessage.ClickedOpenSession({
                          conversationId: ixn.targetId
                        }),
                        children: [
                          h.span("Session"),
                          Icon(h, { name: "chevron-right", size: 11 })
                        ]
                      })
                    : null,
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "3xs",
                    disabled: isBusy,
                    attrs: {
                      "aria-label": "Withdraw ask",
                      "data-testid": `interaction-withdraw-${ixn.interactionId}`
                    },
                    onClick: ProjectInteractionsPanelMessage.ClickedWithdraw({
                      interactionId: ixn.interactionId
                    }),
                    children: Icon(h, { name: "x", size: 11 })
                  })
                )
              ),

              h.div.class("text-xs font-semibold text-primary").children(ixn.title),
              ixn.prompt !== ixn.title
                ? h.p
                    .class("line-clamp-3 whitespace-pre-wrap text-xs text-secondary")
                    .children(ixn.prompt)
                : null,

              pendingReply
                ? h.div
                    .attrs({ "data-testid": `interaction-pending-reply-${ixn.interactionId}` })
                    .class("flex flex-col gap-2 rounded-lg border border-default bg-surface p-2.5")
                    .children(
                      h.div.class("flex items-center justify-between gap-2 text-[11px] text-secondary").children(
                        h.span
                          .class("font-medium text-primary")
                          .children(`Response from ${pendingReply.respondentLabel}`),
                        h.span.children(`via ${pendingReply.channel}`)
                      ),
                      pendingReply.choiceLabel
                        ? h.div.class("text-xs font-medium text-primary").children(
                            `Selected: ${pendingReply.choiceLabel}`
                          )
                        : null,
                      pendingReply.freeformText
                        ? h.p
                            .class("whitespace-pre-wrap text-xs text-secondary")
                            .children(pendingReply.freeformText)
                        : null,
                      h.div.class("flex items-center justify-end gap-1.5").children(
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "2xs",
                          loading: isBusy,
                          disabled: isBusy,
                          attrs: {
                            "data-testid": `interaction-feed-btn-${ixn.interactionId}`
                          },
                          onClick: ProjectInteractionsPanelMessage.ClickedFeedExternalReply({
                            interactionId: ixn.interactionId
                          }),
                          children: [
                            Icon(h, { name: "check", size: 11 }),
                            h.span("Feed into Session")
                          ]
                        })
                      )
                    )
                : h.div.class("flex flex-col gap-1.5").children(
                    ixn.choices.length > 0
                      ? h.div.class("flex flex-wrap items-center gap-1.5").children(
                          ...ixn.choices.map((choice) =>
                            Button(h, {
                              key: `${ixn.interactionId}-${choice.id}`,
                              color: choice.recommended ? "primary" : "secondary",
                              variant: choice.recommended ? "solid" : "outline",
                              size: "2xs",
                              disabled: isBusy,
                              loading: isBusy,
                              attrs: {
                                "data-testid": `interaction-choice-${ixn.interactionId}-${choice.id}`
                              },
                              onClick: ProjectInteractionsPanelMessage.ClickedChoice({
                                interactionId: ixn.interactionId,
                                choiceId: choice.id
                              }),
                              children: choice.label
                            })
                          ),
                          ixn.allowFreeform
                            ? Button(h, {
                                key: `${ixn.interactionId}-note-toggle`,
                                color: "secondary",
                                variant: "ghost",
                                size: "2xs",
                                disabled: isBusy,
                                attrs: {
                                  "data-testid": `interaction-note-toggle-${ixn.interactionId}`
                                },
                                onClick: ProjectInteractionsPanelMessage.ToggledNoteInput({
                                  interactionId: ixn.interactionId
                                }),
                                children: noteOpen ? "Hide note" : "Reply…"
                              })
                            : null
                        )
                      : null,
                    noteOpen || ixn.choices.length === 0
                      ? h.div.class("flex items-center gap-1.5").children(
                          Input(h, {
                            value: noteDraft,
                            placeholder: "Add decision note or custom answer…",
                            size: "xs",
                            disabled: isBusy,
                            className: "flex-1",
                            ariaLabel: "Interaction decision note",
                            testId: `interaction-note-input-${ixn.interactionId}`,
                            onInput: (value) =>
                              ProjectInteractionsPanelMessage.UpdatedNoteDraft({
                                interactionId: ixn.interactionId,
                                value
                              }),
                            onKeyDown: ({ key, shift, composing }) =>
                              key === "Enter" && !shift && !composing
                                ? ProjectInteractionsPanelMessage.SubmittedFreeformNote({
                                    interactionId: ixn.interactionId
                                  })
                                : undefined
                          }),
                          Button(h, {
                            color: "primary",
                            variant: "solid",
                            size: "2xs",
                            loading: isBusy,
                            disabled: isBusy || noteDraft.trim().length === 0,
                            attrs: {
                              "data-testid": `interaction-note-send-${ixn.interactionId}`
                            },
                            onClick: ProjectInteractionsPanelMessage.SubmittedFreeformNote({
                              interactionId: ixn.interactionId
                            }),
                            children: [Icon(h, { name: "send", size: 11 }), h.span("Feed")]
                          })
                        )
                      : null
                  )
            )
        }),

        model.showResolved && resolvedItems.length > 0
          ? h.div
              .attrs({ "data-testid": "resolved-interactions-list" })
              .class("flex flex-col gap-1.5 pt-1")
              .children(
                ...resolvedItems.slice(0, 6).map((ixn) =>
                  h.div
                    .key(`ixn-resolved-${ixn.interactionId}`)
                    .class(
                      "flex items-center justify-between gap-2 rounded-lg border border-subtle bg-surface px-2.5 py-1.5 text-[11px]"
                    )
                    .children(
                      h.span.class("truncate text-secondary").children(ixn.title),
                      Badge(h, {
                        color: "secondary",
                        variant: "soft",
                        size: "sm",
                        children:
                          ixn.resolution?.choiceLabel ??
                          ixn.resolvedByLabel ??
                          "Resolved"
                      })
                    )
                )
              )
          : null
      )
  }
})

/**
 * Shared render helper for waiting workflow questions in Project Overview
 * so `ProjectWorkspacePage.ts` stays concise and modular.
 */
export const renderWaitingWorkflowQuestionsSection = <Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly questions: ReadonlyArray<WorkflowQuestionView>
    readonly busyQuestionKey: string | null
    readonly onInspectTab: Msg
    readonly onAnswerChoice: (args: {
      readonly runId: string
      readonly stepName: string
      readonly choice: string
    }) => Msg
  }
) => {
  if (opts.questions.length === 0) return null
  return h.div
    .attrs({ "data-testid": "waiting-workflow-approvals" })
    .class("flex flex-col gap-2")
    .children(
      h.div.class("flex items-center justify-between gap-2 px-0.5").children(
        h.span
          .class("text-[11px] font-semibold uppercase tracking-wide text-tertiary")
          .children("Waiting on you · Workflows"),
        Badge(h, {
          color: "info",
          variant: "soft",
          size: "sm",
          pill: true,
          children: String(opts.questions.length)
        })
      ),
      ...opts.questions.map((q) => {
        const qKey = `${q.runId}:${q.stepName}`
        const busy = opts.busyQuestionKey === qKey
        return h.div
          .key(`waiting-wf-q-${qKey}`)
          .attrs({
            "data-testid": `waiting-workflow-question-${q.runId}-${q.stepName}`
          })
          .class("flex flex-col gap-2 rounded-xl border border-strong bg-surface p-3")
          .children(
            h.div.class("flex items-center justify-between gap-2").children(
              h.span
                .class("truncate text-[11px] font-medium text-secondary")
                .children(q.workflowName),
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "3xs",
                attrs: { "data-testid": `waiting-wf-inspect-${q.stepName}` },
                onClick: opts.onInspectTab,
                children: "Inspect run"
              })
            ),
            h.span.class("text-xs font-semibold text-primary").children(q.title),
            q.body ? h.p.class("line-clamp-2 text-xs text-secondary").children(q.body) : null,
            h.div.class("flex flex-wrap gap-1.5").children(
              ...q.choices.map((choice, idx) =>
                Button(h, {
                  key: `${qKey}-${choice.value}`,
                  color: idx === 0 ? "primary" : "secondary",
                  variant: idx === 0 ? "solid" : "outline",
                  size: "2xs",
                  disabled: busy,
                  loading: busy,
                  attrs: {
                    "data-testid": `waiting-wf-choice-${q.stepName}-${choice.value}`
                  },
                  onClick: choice.requireReason
                    ? opts.onInspectTab
                    : opts.onAnswerChoice({
                        runId: q.runId,
                        stepName: q.stepName,
                        choice: choice.value
                      }),
                  children: choice.value
                })
              )
            )
          )
      })
    )
}
