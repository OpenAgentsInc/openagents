import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Icon } from "../Icon.ts"
import { primitiveButton, primitiveInput } from "../primitives/ControlPrimitives.ts"

export const ThreadFindBarProps = Schema.Struct({
  open: Schema.Boolean,
  query: Schema.String,
  caseSensitive: Schema.Boolean,
  matchCount: Schema.Number,
  activeMatchIndex: Schema.Number,
  testId: Schema.optional(Schema.String)
})
export type ThreadFindBarProps = typeof ThreadFindBarProps.Type

export const ThreadFindBarEvents = UiSchema.TaggedEnum({
  ChangedQuery: { query: Schema.String },
  ToggledCaseSensitive: {},
  RequestedNext: {},
  RequestedPrev: {},
  RequestedClose: {}
})
export type ThreadFindBarEvents = typeof ThreadFindBarEvents.Type

const ThreadFindBarModel = Schema.Struct({})

const ThreadFindBarMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { query: Schema.String },
  ClickedCaseSensitive: {},
  ClickedNext: {},
  ClickedPrev: {},
  ClickedClose: {}
})

/**
 * Monochrome in-thread find bar (`mod+f`) pinned cleanly above the transcript.
 * Supports query input, `N of M` match counter, `Enter` (Next), `Shift+Enter` (Prev),
 * `Aa` case-sensitive toggle, and `Escape` close.
 */
export const ThreadFindBar = Html.component({
  name: "ThreadFindBar",
  props: ThreadFindBarProps,
  model: ThreadFindBarModel,
  message: ThreadFindBarMessage,
  events: ThreadFindBarEvents,
  restore: false
}).make({
  init: () => ({}),
  update: {
    UpdatedQuery: ($, { query }) => $.emit(ThreadFindBarEvents.ChangedQuery({ query })),
    ClickedCaseSensitive: ($) => $.emit(ThreadFindBarEvents.ToggledCaseSensitive()),
    ClickedNext: ($) => $.emit(ThreadFindBarEvents.RequestedNext()),
    ClickedPrev: ($) => $.emit(ThreadFindBarEvents.RequestedPrev()),
    ClickedClose: ($) => $.emit(ThreadFindBarEvents.RequestedClose())
  },
  view: (h) => {
    const { open, query, caseSensitive, matchCount, activeMatchIndex } = h.props
    if (!open) return h.div.class("hidden")

    const hasQuery = query.trim().length > 0
    const countLabel = !hasQuery
      ? ""
      : matchCount === 0
        ? "No matches"
        : `${Math.min(activeMatchIndex + 1, matchCount)} of ${matchCount}`

    return h.div
      .class(
        "oa-thread-find-bar absolute top-3 right-3 z-30 flex items-center gap-1 rounded-xl border border-default bg-surface-elevated/95 backdrop-blur-md px-2 py-1 text-xs shadow-lg w-[min(22rem,calc(100%-1.5rem))]"
      )
      .attrs({
        role: "search",
        "aria-label": "Find in thread",
        "data-slot": "thread-find-bar",
        "data-floating": "true",
        "data-testid": h.props.testId ?? "thread-find-bar"
      })
      .children(
        Icon(h, { name: "search", size: 13, className: "text-tertiary shrink-0 ml-0.5" }),
        primitiveInput(h)
          .class("min-w-0 flex-1 h-7 bg-transparent border-0 px-1.5 text-xs text-primary placeholder:text-tertiary focus:outline-none")
          .attrs({
            type: "text",
            placeholder: "Find in thread…",
            "aria-label": "Find in thread",
            "data-testid": "thread-find-input"
          })
          .prop("value", query)
          .on("input", ({ value }) => ThreadFindBarMessage.UpdatedQuery({ query: value }))
          .on("keydown", ({ key, shift }) => {
            if (key === "Escape") {
              return ThreadFindBarMessage.ClickedClose()
            }
            if (key === "Enter") {
              return shift
                ? ThreadFindBarMessage.ClickedPrev()
                : ThreadFindBarMessage.ClickedNext()
            }
            return undefined
          }),
        h.span
          .class("font-mono tabular-nums text-[11px] text-tertiary shrink-0 px-1 text-right")
          .attrs({
            "aria-live": "polite",
            "data-testid": "thread-find-count"
          })
          .children(countLabel),
        primitiveButton(h)
          .class(
            [
              "inline-flex items-center justify-center h-6 px-1.5 rounded-md border font-mono text-[11px] cursor-pointer shrink-0 transition-colors",
              caseSensitive
                ? "border-strong bg-surface-secondary text-primary font-semibold"
                : "border-transparent bg-transparent text-tertiary hover:text-primary hover:bg-surface-secondary"
            ].join(" ")
          )
          .attrs({
            type: "button",
            "aria-pressed": caseSensitive ? "true" : "false",
            "aria-label": "Match case",
            title: "Match case",
            "data-testid": "thread-find-case-toggle"
          })
          .on("click", ThreadFindBarMessage.ClickedCaseSensitive())
          .children("Aa"),
        primitiveButton(h)
          .class("inline-flex items-center justify-center w-6 h-6 rounded-md text-tertiary hover:text-primary hover:bg-surface-secondary disabled:opacity-35 cursor-pointer shrink-0")
          .attrs({
            type: "button",
            "aria-label": "Previous match",
            title: "Previous match (Shift+Enter)",
            "data-testid": "thread-find-prev"
          })
          .prop("disabled", matchCount === 0)
          .on("click", ThreadFindBarMessage.ClickedPrev())
          .children(Icon(h, { name: "chevron-up", size: 13 })),
        primitiveButton(h)
          .class("inline-flex items-center justify-center w-6 h-6 rounded-md text-tertiary hover:text-primary hover:bg-surface-secondary disabled:opacity-35 cursor-pointer shrink-0")
          .attrs({
            type: "button",
            "aria-label": "Next match",
            title: "Next match (Enter)",
            "data-testid": "thread-find-next"
          })
          .prop("disabled", matchCount === 0)
          .on("click", ThreadFindBarMessage.ClickedNext())
          .children(Icon(h, { name: "chevron-down", size: 13 })),
        primitiveButton(h)
          .class("inline-flex items-center justify-center w-6 h-6 rounded-md text-tertiary hover:text-primary hover:bg-surface-secondary cursor-pointer shrink-0")
          .attrs({
            type: "button",
            "aria-label": "Close find bar",
            title: "Close (Esc)",
            "data-testid": "thread-find-close"
          })
          .on("click", ThreadFindBarMessage.ClickedClose())
          .children(Icon(h, { name: "x", size: 13 }))
      )
  }
})
