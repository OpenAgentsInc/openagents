import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { QueuedTurnItem } from "@openagentsinc/shared/wire.ts"
import { Icon } from "../Icon.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

const COLLAPSED_VISIBLE_COUNT = 3

const summarizeQueuedItem = (item: QueuedTurnItem): string => {
  const trimmed = item.text.trim()
  if (trimmed.length > 0) return trimmed
  const parts: Array<string> = []
  const imgCount = item.attachments?.length ?? 0
  const fileCount = item.fileAttachments?.length ?? 0
  const chipCount = item.contextChips?.length ?? 0
  if (imgCount > 0) parts.push(`${imgCount} image${imgCount === 1 ? "" : "s"}`)
  if (fileCount > 0) parts.push(`${fileCount} file${fileCount === 1 ? "" : "s"}`)
  if (chipCount > 0) parts.push(`${chipCount} context chip${chipCount === 1 ? "" : "s"}`)
  return parts.length > 0 ? `(${parts.join(", ")})` : "(empty follow-up)"
}

export const QueuedRunsBarProps = Schema.Struct({
  items: Schema.Array(QueuedTurnItem),
  editingId: Schema.optional(Schema.NullOr(Schema.String)),
  running: Schema.optional(Schema.Boolean)
})
export type QueuedRunsBarProps = typeof QueuedRunsBarProps.Type

export const QueuedRunsBarEvents = UiSchema.TaggedEnum({
  RequestedSendNow: { id: Schema.String },
  RequestedEdit: { id: Schema.String },
  RequestedCancelEdit: {},
  RequestedRemove: { id: Schema.String }
})
export type QueuedRunsBarEvents = typeof QueuedRunsBarEvents.Type

const QueuedRunsBarModel = Schema.Struct({
  expanded: Schema.Boolean
})

export const QueuedRunsBarMessage = UiSchema.TaggedEnum({
  ToggledExpanded: {},
  ClickedSendNow: { id: Schema.String },
  ClickedEdit: { id: Schema.String },
  ClickedCancelEdit: {},
  ClickedRemove: { id: Schema.String }
})
export type QueuedRunsBarMessage = typeof QueuedRunsBarMessage.Type

/**
 * Monochrome follow-up queue bar rendered directly above the composer surface
 * whenever one or more follow-up turns are queued.
 */
export const QueuedRunsBar = Html.component({
  name: "QueuedRunsBar",
  props: QueuedRunsBarProps,
  model: QueuedRunsBarModel,
  message: QueuedRunsBarMessage,
  events: QueuedRunsBarEvents,
  restore: false
}).make({
  init: () => ({ expanded: false }),
  update: {
    ToggledExpanded: ($) => $.evolve({ expanded: !$.model.expanded }),
    ClickedSendNow: ($, { id }) => $.emit(QueuedRunsBarEvents.RequestedSendNow({ id })),
    ClickedEdit: ($, { id }) => $.emit(QueuedRunsBarEvents.RequestedEdit({ id })),
    ClickedCancelEdit: ($) => $.emit(QueuedRunsBarEvents.RequestedCancelEdit()),
    ClickedRemove: ($, { id }) => $.emit(QueuedRunsBarEvents.RequestedRemove({ id }))
  },
  view: (h, model) => {
    const items = h.props.items
    if (items.length === 0) return h.div.class("hidden")
    const editingId = h.props.editingId ?? null
    const running = Boolean(h.props.running)
    const canCollapse = items.length > COLLAPSED_VISIBLE_COUNT
    const visibleItems =
      canCollapse && !model.expanded ? items.slice(0, COLLAPSED_VISIBLE_COUNT) : items
    const hiddenCount = items.length - visibleItems.length

    return h.div
      .class("oa-queued-bar")
      .attrs({
        role: "region",
        "aria-label": "Queued follow-up messages",
        "data-testid": "queued-runs-bar"
      })
      .children(
        h.div.class("oa-queued-list").children(
          ...visibleItems.map((item, idx) => {
            const isEditing = editingId === item.id
            const summary = summarizeQueuedItem(item)
            const extraCount =
              (item.attachments?.length ?? 0) +
              (item.fileAttachments?.length ?? 0) +
              (item.contextChips?.length ?? 0)
            return h.div
              .class("oa-queued-row")
              .key(item.id)
              .attrs({
                "data-testid": "queued-run-item",
                "data-queued-id": item.id,
                "data-editing": isEditing ? "true" : undefined
              })
              .children(
                h.div.class("oa-queued-bubble").children(
                  h.div.class("oa-queued-bubble-main").children(
                    h.span.class("oa-queued-index").children(`#${idx + 1}`),
                    h.span.class("oa-queued-text").children(summary),
                    extraCount > 0
                      ? h.span
                          .class("oa-queued-meta")
                          .children(`+${extraCount} attached`)
                      : null
                  ),
                  isEditing
                    ? h.div.class("oa-queued-actions").children(
                        h.span
                          .class("oa-queued-editing-label")
                          .attrs({ "data-testid": "queued-editing-status" })
                          .children("Editing in the composer"),
                        primitiveButton(h)
                          .class("oa-queued-action-btn")
                          .attrs({
                            type: "button",
                            "aria-label": "Cancel editing queued message",
                            "data-testid": "queued-cancel-edit-btn"
                          })
                          .on("click", () => QueuedRunsBarMessage.ClickedCancelEdit())
                          .children("Cancel")
                      )
                    : h.div.class("oa-queued-actions").children(
                        primitiveButton(h)
                          .class("oa-queued-action-btn oa-queued-action-btn--primary")
                          .attrs({
                            type: "button",
                            "aria-label": running
                              ? `Send now as steer: ${summary}`
                              : `Send now: ${summary}`,
                            title: running ? "Interrupt / steer now" : "Send now",
                            "data-testid": "queued-send-now-btn"
                          })
                          .on("click", () => QueuedRunsBarMessage.ClickedSendNow({ id: item.id }))
                          .children(
                            Icon(h, { name: "corner-down-left", size: 11 }),
                            h.span("Send now")
                          ),
                        primitiveButton(h)
                          .class("oa-queued-action-btn")
                          .attrs({
                            type: "button",
                            "aria-label": `Edit queued message ${idx + 1}`,
                            title: "Edit in composer (Alt+Up for latest)",
                            "data-testid": "queued-edit-btn"
                          })
                          .on("click", () => QueuedRunsBarMessage.ClickedEdit({ id: item.id }))
                          .children(
                            Icon(h, { name: "square-pen", size: 11 }),
                            h.span("Edit")
                          ),
                        primitiveButton(h)
                          .class("oa-queued-action-btn")
                          .attrs({
                            type: "button",
                            "aria-label": `Remove queued message ${idx + 1}`,
                            title: "Remove from queue",
                            "data-testid": "queued-remove-btn"
                          })
                          .on("click", () => QueuedRunsBarMessage.ClickedRemove({ id: item.id }))
                          .children(Icon(h, { name: "x", size: 12 }))
                      )
                )
              )
          })
        ),
        canCollapse
          ? h.div.class("oa-queued-collapse-row").children(
              primitiveButton(h)
                .class("oa-queued-collapse-btn")
                .attrs({
                  type: "button",
                  "data-testid": "queued-toggle-expand-btn"
                })
                .on("click", () => QueuedRunsBarMessage.ToggledExpanded())
                .children(
                  model.expanded
                    ? "Show fewer"
                    : `Show all ${items.length} queued (+${hiddenCount} more)`
                )
            )
          : null
      )
  }
})
