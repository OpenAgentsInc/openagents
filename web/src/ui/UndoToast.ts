import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { ThreadUndoToastState } from "../shared/thread-hygiene.ts"
import { Icon } from "./Icon.ts"
import { Kbd } from "./Kbd.ts"

export const UndoToastProps = Schema.Struct({
  toast: Schema.NullOr(ThreadUndoToastState),
  busy: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type UndoToastProps = typeof UndoToastProps.Type

export const UndoToastEvents = UiSchema.TaggedEnum({
  RequestedUndo: { toastId: Schema.String },
  RequestedDismiss: { toastId: Schema.String }
})
export type UndoToastEvents = typeof UndoToastEvents.Type

const UndoToastModel = Schema.Struct({})

const UndoToastMessage = UiSchema.TaggedEnum({
  ClickedUndo: { toastId: Schema.String },
  ClickedDismiss: { toastId: Schema.String }
})

/**
 * Monochrome 5-second Undo toast for thread lifecycle actions
 * (settle, snooze, archive, pin, delete) supporting `mod+z`.
 */
export const UndoToast = Html.component({
  name: "UndoToast",
  props: UndoToastProps,
  model: UndoToastModel,
  message: UndoToastMessage,
  events: UndoToastEvents,
  restore: false
}).make({
  init: () => ({}),
  update: {
    ClickedUndo: ($, { toastId }) => $.emit(UndoToastEvents.RequestedUndo({ toastId })),
    ClickedDismiss: ($, { toastId }) => $.emit(UndoToastEvents.RequestedDismiss({ toastId }))
  },
  view: (h) => {
    const toast = h.props.toast
    if (!toast) return h.div.class("hidden")
    const busy = Boolean(h.props.busy)
    return h.div
      .class("oa-undo-toast fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5 rounded-lg border border-strong bg-surface-elevated px-3.5 py-2 text-xs text-primary shadow-xl")
      .attrs({
        role: "status",
        "aria-live": "polite",
        "data-slot": "undo-toast",
        "data-action": toast.action,
        "data-testid": h.props.testId ?? "thread-undo-toast"
      })
      .children(
        Icon(h, { name: "undo-2", size: 13 }),
        h.span.class("max-w-[300px] truncate text-primary").children(toast.label),
        h.button
          .class("inline-flex items-center gap-1.5 rounded border border-default bg-surface-secondary px-2 py-0.5 text-xs font-medium text-primary hover:border-strong cursor-pointer")
          .attrs({
            type: "button",
            "data-testid": "thread-undo-btn"
          })
          .prop("disabled", busy)
          .on("click", UndoToastMessage.ClickedUndo({ toastId: toast.id }))
          .children(
            busy ? "Undoing…" : "Undo",
            Kbd(h, "⌘Z")
          ),
        h.button
          .class("inline-flex items-center justify-center w-5 h-5 rounded text-tertiary hover:text-primary hover:bg-surface-secondary cursor-pointer")
          .attrs({
            type: "button",
            "aria-label": "Dismiss notification",
            "data-testid": "thread-undo-dismiss"
          })
          .on("click", UndoToastMessage.ClickedDismiss({ toastId: toast.id }))
          .children(Icon(h, { name: "x", size: 12 }))
      )
  }
})
