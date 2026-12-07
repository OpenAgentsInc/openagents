import { Mount, UiSchema } from "effect/ui"
import { Swipe } from "effect/ui/kit"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { ThreadUndoToastState } from "@openagentsinc/shared/thread-hygiene.ts"
import { Button } from "./Button.ts"
import { Icon } from "./Icon.ts"
import { RingGlyph } from "./RingGlyph.ts"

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

const UndoToastModel = Schema.Struct({
  swiping: Schema.Boolean
})

const UndoToastMessage = UiSchema.TaggedEnum({
  ClickedUndo: { toastId: Schema.String },
  ClickedDismiss: { toastId: Schema.String },
  Swiped: { toastId: Schema.String, event: Swipe.Event }
})

/**
 * The 5-second Undo toast for thread lifecycle actions (settle, snooze,
 * archive, pin, delete): a ring, one line and `Undo`. Supports `mod+z` and horizontal
 * swipe-to-dismiss via `@effect/ui-kit`'s `Swipe.TrackSwipe`.
 */
export const UndoToast = Html.component({
  name: "UndoToast",
  props: UndoToastProps,
  model: UndoToastModel,
  message: UndoToastMessage,
  events: UndoToastEvents,
  restore: false
}).make({
  init: () => ({ swiping: false }),
  update: {
    ClickedUndo: ($, { toastId }) => $.emit(UndoToastEvents.RequestedUndo({ toastId })),
    ClickedDismiss: ($, { toastId }) =>
      $.evolve({ swiping: false }).emit(UndoToastEvents.RequestedDismiss({ toastId })),
    Swiped: ($, { toastId, event }) => {
      switch (event._tag) {
        case "Started":
          return $.evolve({ swiping: true })
        case "Cancelled":
          return $.evolve({ swiping: false })
        case "Dismissed":
          return $.evolve({ swiping: false }).emit(
            UndoToastEvents.RequestedDismiss({ toastId })
          )
      }
    }
  },
  view: (h, model) => {
    const toast = h.props.toast
    if (!toast) return h.div.class("hidden")
    const busy = Boolean(h.props.busy)
    return h.div
      .key(toast.id)
      .class("oa-undo-toast fixed bottom-4 left-4 z-50 flex items-center gap-2.5 rounded-xl border border-subtle bg-[var(--oa-surface-1,var(--color-surface-elevated))] py-1.5 pl-3.5 pr-1.5 text-[13px] text-primary")
      .attrs({
        role: "status",
        "aria-live": "polite",
        "data-slot": "undo-toast",
        "data-action": toast.action,
        "data-swiping": model.swiping ? "" : undefined,
        "data-testid": h.props.testId ?? "thread-undo-toast"
      })
      .onMount(
        Swipe.TrackSwipe({ directions: ["left", "right"] }).pipe(
          Mount.map((event) => UndoToastMessage.Swiped({ toastId: toast.id, event }))
        )
      )
      .children(
        RingGlyph(h, { decorative: true }),
        h.span.class("max-w-[300px] truncate text-primary").children(toast.label),
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "xs",
          disabled: busy,
          attrs: {
            "data-testid": "thread-undo-btn",
            "aria-keyshortcuts": "Meta+Z Control+Z"
          },
          onClick: UndoToastMessage.ClickedUndo({ toastId: toast.id }),
          children: "Undo"
        }),
        h.button
          .class("inline-flex items-center justify-center w-7 h-7 rounded-lg text-tertiary hover:text-primary cursor-pointer")
          .attrs({
            type: "button",
            "aria-label": "Dismiss notification",
            "data-testid": "thread-undo-dismiss"
          })
          .on("click", UndoToastMessage.ClickedDismiss({ toastId: toast.id }))
          .children(Icon(h, { name: "x", size: 14 }))
      )
  }
})
