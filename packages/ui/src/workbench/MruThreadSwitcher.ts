import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { EmptyMessage } from "../EmptyMessage.ts"
import { PanelHeader } from "../PanelHeader.ts"
import { Button, Kbd } from "../primitives/index.ts"
import { RingGlyph } from "../RingGlyph.ts"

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
 * The MRU thread switcher (`Ctrl+Tab` / `Ctrl+Shift+Tab`): a `PanelHeader`
 * and one row per thread, a ring and its title. The current thread has a
 * bright ring. Renders zero DOM when closed.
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
          .class("fixed inset-0 bg-black/85")
          .attrs({
            "aria-hidden": "true",
            "data-testid": "mru-thread-switcher-backdrop"
          })
          .on("click", MruThreadSwitcherMessage.ClickedBackdrop()),
        h.div
          .class(
            "relative z-10 w-full max-w-md overflow-hidden rounded-xl border border-default bg-surface-elevated"
          )
          .attrs({
            role: "dialog",
            "aria-modal": "true",
            "aria-label": "Recent threads",
            "data-testid": "mru-thread-switcher"
          })
          .children(
            h.div.class("border-b border-subtle px-3.5 py-2.5").children(
              PanelHeader(h, {
                icon: "layers",
                title: "Recent",
                onClose: MruThreadSwitcherMessage.ClickedBackdrop()
              })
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
                        .attrs({ "data-testid": "mru-thread-switcher-empty" })
                        .children(EmptyMessage(h, { title: "No threads", size: "sm", fill: "none" }))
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
                          "aria-current": item.active ? "true" : undefined,
                          "data-testid": `mru-thread-item-${item.id}`,
                          "data-mru-index": String(idx),
                          "data-highlighted": isHighlighted ? "true" : undefined
                        },
                        onClick: MruThreadSwitcherMessage.ClickedItem({ id: item.id }),
                        children: [
                          h.span.class("flex min-w-0 items-center gap-2.5 flex-1").children(
                            RingGlyph(h, {
                              state: item.active ? "active" : "idle",
                              activeForm: "ring",
                              label: item.active ? "Current thread" : undefined,
                              decorative: !item.active
                            }),
                            h.span.class("truncate text-[13px] text-primary").children(item.title)
                          ),
                          item.shortcutSlot !== undefined && item.shortcutSlot >= 1 && item.shortcutSlot <= 9
                            ? Kbd(h, `⌘${item.shortcutSlot}`)
                            : null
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
