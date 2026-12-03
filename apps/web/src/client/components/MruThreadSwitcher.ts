import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Badge,
  Button,
  Kbd
} from "@openagentsinc/ui/primitives"

export const MruThreadSwitcherItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.optional(Schema.String),
  active: Schema.optional(Schema.Boolean),
  pinned: Schema.optional(Schema.Boolean),
  shortcutSlot: Schema.optional(Schema.Number)
})
export type MruThreadSwitcherItem = typeof MruThreadSwitcherItem.Type

export const MruThreadSwitcherProps = Schema.Struct({
  open: Schema.Boolean,
  items: Schema.Array(MruThreadSwitcherItem),
  highlightedIndex: Schema.Number
})
export type MruThreadSwitcherProps = typeof MruThreadSwitcherProps.Type

export const MruThreadSwitcherEmit = UiSchema.TaggedEnum({
  CommittedThread: { id: Schema.String },
  HighlightedIndex: { index: Schema.Number },
  Cancelled: {}
})
export type MruThreadSwitcherEmit = typeof MruThreadSwitcherEmit.Type

const MruThreadSwitcherMessage = UiSchema.TaggedEnum({
  ClickedItem: { id: Schema.String },
  HoveredItem: { index: Schema.Number },
  ClickedBackdrop: {}
})

/**
 * Quiet monochrome browser-grade MRU thread switcher (`Ctrl+Tab` / `Ctrl+Shift+Tab`).
 * Renders zero DOM when closed and uses only `src/ui/` controls and semantic tokens.
 */
export const MruThreadSwitcher = Html.component({
  name: "MruThreadSwitcher",
  props: MruThreadSwitcherProps,
  model: Schema.Struct({}),
  message: MruThreadSwitcherMessage,
  events: MruThreadSwitcherEmit,
  restore: false
}).make({
  init: () => ({}),
  update: {
    ClickedItem: ($, { id }) => $.emit(MruThreadSwitcherEmit.CommittedThread({ id })),
    HoveredItem: ($, { index }) => $.emit(MruThreadSwitcherEmit.HighlightedIndex({ index })),
    ClickedBackdrop: ($) => $.emit(MruThreadSwitcherEmit.Cancelled())
  },
  view: (h, _model) => {
    const { open, items, highlightedIndex } = h.props
    if (!open) return h.div.class("hidden")
    const safeIdx =
      items.length > 0
        ? Math.max(0, Math.min(items.length - 1, highlightedIndex))
        : 0

    return h.div
      .class("fixed inset-0 z-50 flex items-start justify-center pt-[16vh] px-4")
      .attrs({
        role: "presentation",
        "data-testid": "mru-thread-switcher-root"
      })
      .children(
        h.div
          .class("fixed inset-0 bg-black/45")
          .attrs({
            "aria-hidden": "true",
            "data-testid": "mru-thread-switcher-backdrop"
          })
          .on("click", MruThreadSwitcherMessage.ClickedBackdrop()),
        h.div
          .class(
            "relative z-10 w-full max-w-md overflow-hidden rounded-xl border border-default bg-surface-elevated shadow-2xl"
          )
          .attrs({
            role: "dialog",
            "aria-modal": "true",
            "aria-label": "Recent threads",
            "data-testid": "mru-thread-switcher"
          })
          .children(
            h.div
              .class(
                "flex items-center justify-between gap-2 border-b border-subtle px-3.5 py-2.5"
              )
              .children(
                h.div.class("flex items-center gap-2 min-w-0").children(
                  Icon(h, { name: "layers", size: 13, className: "shrink-0 text-secondary" }),
                  h.span
                    .class("text-xs font-medium text-primary truncate")
                    .children("Recent threads")
                ),
                h.div.class("flex items-center gap-1.5 shrink-0 text-[11px] text-tertiary").children(
                  Kbd(h, "⌃Tab"),
                  Kbd(h, "↵"),
                  Kbd(h, "Esc")
                )
              ),
            h.div
              .class("max-h-72 overflow-y-auto p-1.5 flex flex-col gap-0.5")
              .attrs({
                role: "listbox",
                "aria-label": "Recent thread history",
                "data-testid": "mru-thread-switcher-list"
              })
              .children(
                ...(items.length === 0
                  ? [
                      h.div
                        .class("px-3 py-6 text-center text-xs text-tertiary")
                        .attrs({ "data-testid": "mru-thread-switcher-empty" })
                        .children("No recent threads yet.")
                    ]
                  : items.map((item, idx) => {
                      const isHighlighted = idx === safeIdx
                      return Button(h, {
                        color: "secondary",
                        variant: isHighlighted ? "soft" : "ghost",
                        size: "sm",
                        block: true,
                        className: [
                          "justify-between text-left px-2.5 py-2 h-auto rounded-lg border transition-colors",
                          isHighlighted
                            ? "bg-surface-secondary text-primary border-default"
                            : "bg-transparent text-secondary border-transparent hover:bg-surface-secondary/60 hover:text-primary"
                        ].join(" "),
                        attrs: {
                          role: "option",
                          "aria-selected": String(isHighlighted),
                          "data-testid": `mru-thread-item-${item.id}`,
                          "data-mru-index": String(idx),
                          "data-highlighted": isHighlighted ? "true" : undefined
                        },
                        onClick: MruThreadSwitcherMessage.ClickedItem({ id: item.id }),
                        children: [
                          h.span.class("flex min-w-0 items-center gap-2 flex-1").children(
                            Icon(h, {
                              name: item.pinned ? "pin" : "message-square",
                              size: 13,
                              className: isHighlighted
                                ? "shrink-0 text-primary"
                                : "shrink-0 text-tertiary"
                            }),
                            h.span.class("flex min-w-0 flex-col").children(
                              h.span
                                .class("truncate text-xs font-medium text-primary")
                                .children(item.title),
                              item.detail
                                ? h.span
                                    .class("truncate text-[11px] text-tertiary")
                                    .children(item.detail)
                                : null
                            )
                          ),
                          h.span.class("flex items-center gap-1.5 shrink-0").children(
                            item.active
                              ? Badge(h, {
                                  color: "secondary",
                                  variant: "outline",
                                  size: "sm",
                                  children: "Current"
                                })
                              : null,
                            item.shortcutSlot !== undefined && item.shortcutSlot >= 1 && item.shortcutSlot <= 9
                              ? Kbd(h, `⌘${item.shortcutSlot}`)
                              : null
                          )
                        ]
                      })
                        .key(item.id)
                        .on("pointerenter", MruThreadSwitcherMessage.HoveredItem({ index: idx }))
                    }))
              )
          )
      )
  }
})
