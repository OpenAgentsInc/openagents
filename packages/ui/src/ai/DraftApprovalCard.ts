import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { EmailDraftRecord, type EmailPriority } from "@openagentsinc/shared/consumer-oauth.ts"
import { Alert } from "../Alert.ts"
import { Badge } from "../Badge.ts"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { Textarea } from "../Textarea.ts"

export const DraftApprovalCardProps = Schema.Struct({
  draft: EmailDraftRecord,
  submitting: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  testId: Schema.optional(Schema.String)
})
export type DraftApprovalCardProps = typeof DraftApprovalCardProps.Type

export const DraftApprovalCardModel = Schema.Struct({
  editing: Schema.Boolean,
  editedBody: Schema.String
})
export type DraftApprovalCardModel = typeof DraftApprovalCardModel.Type

export const DraftApprovalCardMessage = UiSchema.TaggedEnum({
  ClickedToggleEdit: {},
  UpdatedDraftBody: { value: Schema.String },
  ClickedSaveEdit: {},
  ClickedCancelEdit: {},
  ClickedApproveAndSend: {},
  ClickedSnooze: {},
  ClickedArchive: {}
})
export type DraftApprovalCardMessage = typeof DraftApprovalCardMessage.Type

export const DraftApprovalCardEvents = UiSchema.TaggedEnum({
  RequestedApproveAndSend: {
    draftId: Schema.String,
    body: Schema.String
  },
  RequestedSaveEdit: {
    draftId: Schema.String,
    body: Schema.String
  },
  RequestedSnooze: {
    draftId: Schema.String
  },
  RequestedArchive: {
    draftId: Schema.String
  }
})
export type DraftApprovalCardEvents = typeof DraftApprovalCardEvents.Type

const priorityBadgeMeta = (
  priority: EmailPriority
): {
  readonly label: string
  readonly color: "warning" | "secondary"
  readonly variant: "soft" | "outline"
} => {
  switch (priority) {
    case "vip":
      return { label: "VIP", color: "warning", variant: "soft" }
    case "actionable":
      return { label: "Actionable", color: "secondary", variant: "outline" }
    case "fyi":
      return { label: "FYI", color: "secondary", variant: "soft" }
  }
}

/**
 * Compact monochrome inline Email Draft-for-Approval Card (#51 / ADE-3).
 *
 * Safety & UX invariants:
 *  - Shows recipient (`To` / optional `Cc`), subject, priority badge (`VIP` / `Actionable` / `FYI`),
 *    inline editable draft textarea toggle, and 4 clean actions:
 *    **Approve & Send**, **Edit draft**, **Snooze**, **Archive**.
 *  - Strictly built from `src/ui/` primitives and semantic monochrome tokens.
 *  - Sending ONLY occurs on explicit user click of `Approve & Send`.
 */
export const DraftApprovalCard = Html.component({
  name: "DraftApprovalCard",
  props: DraftApprovalCardProps,
  model: DraftApprovalCardModel,
  message: DraftApprovalCardMessage,
  events: DraftApprovalCardEvents,
  restore: false
}).make({
  init: ({ props }) => ({
    editing: false,
    editedBody: props.draft.body
  }),
  update: {
    ClickedToggleEdit: ($) => {
      if ($.props.submitting === true || $.props.draft.status !== "pending_approval") return $.model
      if ($.model.editing) {
        return $.evolve({ editing: false })
      }
      return $.evolve({
        editing: true,
        editedBody: $.model.editedBody.length > 0 ? $.model.editedBody : $.props.draft.body
      })
    },

    UpdatedDraftBody: ($, { value }) => $.evolve({ editedBody: value }),

    ClickedSaveEdit: ($) => {
      if ($.props.submitting === true || $.props.draft.status !== "pending_approval") return $.model
      const nextBody = $.model.editedBody.trim()
      if (nextBody.length === 0) return $.model
      return $.evolve({
        editing: false,
        editedBody: nextBody
      }).emit(
        DraftApprovalCardEvents.RequestedSaveEdit({
          draftId: $.props.draft.draftId,
          body: nextBody
        })
      )
    },

    ClickedCancelEdit: ($) =>
      $.evolve({
        editing: false,
        editedBody: $.props.draft.body
      }),

    ClickedApproveAndSend: ($) => {
      if ($.props.submitting === true || $.props.draft.status !== "pending_approval") return $.model
      const bodyToSend = ($.model.editing ? $.model.editedBody : $.model.editedBody || $.props.draft.body).trim()
      if (bodyToSend.length === 0) return $.model
      return $.evolve({
        editing: false,
        editedBody: bodyToSend
      }).emit(
        DraftApprovalCardEvents.RequestedApproveAndSend({
          draftId: $.props.draft.draftId,
          body: bodyToSend
        })
      )
    },

    ClickedSnooze: ($) => {
      if ($.props.submitting === true || $.props.draft.status !== "pending_approval") return $.model
      return $.evolve({ editing: false }).emit(
        DraftApprovalCardEvents.RequestedSnooze({
          draftId: $.props.draft.draftId
        })
      )
    },

    ClickedArchive: ($) => {
      if ($.props.submitting === true || $.props.draft.status !== "pending_approval") return $.model
      return $.evolve({ editing: false }).emit(
        DraftApprovalCardEvents.RequestedArchive({
          draftId: $.props.draft.draftId
        })
      )
    }
  },
  view: (h, model) => {
    const props = h.props
    const draft = props.draft
    const testId = props.testId ?? `draft-approval-card-${draft.draftId}`
    const badgeMeta = priorityBadgeMeta(draft.priority)

    // Compact single-line monochrome resolved state once approved, snoozed, archived, or rejected
    if (draft.status !== "pending_approval") {
      const iconName =
        draft.status === "approved_sent"
          ? "check"
          : draft.status === "snoozed"
            ? "clock"
            : draft.status === "archived"
              ? "archive"
              : "x"
      const statusText =
        draft.status === "approved_sent"
          ? `Sent to ${draft.to}`
          : draft.status === "snoozed"
            ? `Snoozed · ${draft.to}`
            : draft.status === "archived"
              ? `Archived · ${draft.to}`
              : `Rejected · ${draft.to}`

      return h.div
        .attrs({
          "data-testid": testId,
          "data-draft-status": draft.status,
          "data-draft-priority": draft.priority
        })
        .class(
          "flex min-w-0 items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2 text-xs text-secondary"
        )
        .children(
          h.div.class("flex min-w-0 items-center gap-2").children(
            Icon(h, { name: iconName, size: 13, className: "shrink-0 text-tertiary" }),
            h.span.class("truncate font-medium text-primary").children(draft.subject),
            h.span.class("text-tertiary").children("·"),
            h.span.class("truncate text-secondary").children(statusText)
          ),
          Badge(h, {
            color: badgeMeta.color,
            variant: badgeMeta.variant,
            size: "sm",
            children: badgeMeta.label
          })
        )
    }

    const busy = props.submitting === true
    const displayBody = model.editedBody || draft.body

    return h.section
      .attrs({
        role: "region",
        "aria-label": `Email draft to ${draft.to}: ${draft.subject}`,
        "data-testid": testId,
        "data-draft-status": "pending_approval",
        "data-draft-priority": draft.priority,
        "data-draft-editing": model.editing ? "true" : "false"
      })
      .class("flex min-w-0 flex-col gap-3 rounded-xl border border-default bg-surface-elevated p-4")
      .children(
        // Header: recipient, subject, priority badge
        h.div.class("flex min-w-0 flex-col gap-1").children(
          h.div.class("flex min-w-0 items-center justify-between gap-2").children(
            h.div.class("flex min-w-0 items-center gap-2").children(
              Icon(h, { name: "inbox", size: 14, className: "shrink-0 text-secondary" }),
              h.span
                .attrs({ "data-testid": "draft-approval-subject" })
                .class("truncate text-sm font-medium text-primary")
                .children(draft.subject)
            ),
            Badge(h, {
              color: badgeMeta.color,
              variant: badgeMeta.variant,
              size: "sm",
              attrs: { "data-testid": "draft-approval-priority-badge" },
              children: badgeMeta.label
            })
          ),
          h.div
            .attrs({ "data-testid": "draft-approval-recipient" })
            .class("flex min-w-0 flex-wrap items-center gap-1.5 font-mono text-[11px] text-secondary")
            .children(
              h.span.class("text-tertiary").children("To:"),
              h.span.class("truncate text-primary").children(draft.to),
              ...(draft.cc
                ? [
                    h.span.class("text-tertiary").children("· Cc:"),
                    h.span.class("truncate text-secondary").children(draft.cc)
                  ]
                : [])
            )
        ),

        // Draft preview or inline editable textarea
        model.editing
          ? h.div.class("flex min-w-0 flex-col gap-2").children(
              Textarea(h, {
                value: model.editedBody,
                rows: 5,
                maxRows: 12,
                autoResize: true,
                disabled: busy,
                placeholder: "Edit email reply before sending…",
                attrs: {
                  "data-testid": "draft-approval-textarea",
                  "aria-label": "Edit draft body"
                },
                onInput: (value) => DraftApprovalCardMessage.UpdatedDraftBody({ value })
              }),
              h.div.class("flex items-center justify-end gap-2").children(
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  disabled: busy,
                  attrs: { "data-testid": "draft-cancel-edit-btn" },
                  onClick: DraftApprovalCardMessage.ClickedCancelEdit(),
                  children: "Cancel"
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  disabled: busy || model.editedBody.trim().length === 0,
                  attrs: { "data-testid": "draft-save-edit-btn" },
                  onClick: DraftApprovalCardMessage.ClickedSaveEdit(),
                  children: "Save draft"
                })
              )
            )
          : h.div
              .attrs({ "data-testid": "draft-approval-body" })
              .class(
                "rounded-lg border border-subtle bg-surface-secondary px-3 py-2.5 text-xs text-primary whitespace-pre-wrap break-words"
              )
              .children(displayBody),

        // Error feedback
        props.error !== undefined && props.error !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: props.error,
              attrs: { "data-testid": "draft-approval-error" }
            })
          : null,

        // Footer: quiet safety invariant + 4 clean actions
        h.div.class("flex min-w-0 flex-wrap items-center justify-between gap-2 pt-0.5").children(
          h.span
            .attrs({ "data-testid": "draft-approval-safety-note" })
            .class("inline-flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-tertiary")
            .children(
              Icon(h, { name: "lock", size: 11, className: "shrink-0" }),
              h.span.class("truncate").children("Requires your approval · Never sent automatically")
            ),
          h.div.class("ml-auto flex flex-wrap shrink-0 items-center gap-1.5").children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              disabled: busy,
              attrs: { "data-testid": "draft-archive-btn" },
              onClick: DraftApprovalCardMessage.ClickedArchive(),
              children: [
                Icon(h, { name: "archive", size: 12 }),
                h.span("Archive")
              ]
            }),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              disabled: busy,
              attrs: { "data-testid": "draft-snooze-btn" },
              onClick: DraftApprovalCardMessage.ClickedSnooze(),
              children: [
                Icon(h, { name: "clock", size: 12 }),
                h.span("Snooze")
              ]
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              disabled: busy,
              attrs: { "data-testid": "draft-edit-btn" },
              onClick: DraftApprovalCardMessage.ClickedToggleEdit(),
              children: [
                Icon(h, { name: "pencil", size: 12 }),
                h.span(model.editing ? "Preview" : "Edit draft")
              ]
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              disabled: busy || displayBody.trim().length === 0,
              loading: busy,
              attrs: { "data-testid": "draft-approve-send-btn" },
              onClick: DraftApprovalCardMessage.ClickedApproveAndSend(),
              children: [
                Icon(h, { name: "send", size: 12 }),
                h.span("Approve & Send")
              ]
            })
          )
        )
      )
  }
})
