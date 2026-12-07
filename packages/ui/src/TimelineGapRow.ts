/**
 * Quiet monochrome `@effect/ui` `TimelineGapRow` component (`#14418`, Wave T3-N3).
 *
 * Renders skipped ordinal timeline spans (`[Load N earlier turns]`) when opening a long
 * thread around an unread cursor, search hit, or Slack unfurl (`#48561`, `#49827`).
 * Provides both:
 *   1. `renderTimelineGapRow(h, options)` — stateless view helper composable inside any parent `Html.H<Msg>`.
 *   2. `TimelineGapRow` — standalone `Html.component` emitting `LoadRequested` events.
 */
import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { TimelineGapItem } from "@openagentsinc/shared/timeline-gaps.ts"
import { Button } from "./Button.ts"
import { Icon } from "./Icon.ts"

export const formatTimelineGapLabel = (
  omittedCount: number,
  loading = false
): string => {
  const n = Math.max(1, Math.trunc(omittedCount))
  const noun = n === 1 ? "earlier turn" : "earlier turns"
  return loading ? `Loading ${n.toLocaleString("en-US")} ${noun}…` : `Load ${n.toLocaleString("en-US")} ${noun}`
}

export interface TimelineGapRowOptions<Msg> {
  readonly gap: TimelineGapItem
  readonly loading?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly error?: string | null | undefined
  readonly pageSize?: number | undefined
  readonly testId?: string | undefined
  readonly onLoadMore?: Msg | ((gap: TimelineGapItem) => Msg | undefined) | undefined
}

export const renderTimelineGapRow = <Msg>(
  h: Html.H<Msg>,
  options: TimelineGapRowOptions<Msg>
) => {
  const { gap } = options
  const isLoading = options.loading === true
  const isDisabled = options.disabled === true || isLoading
  const label = formatTimelineGapLabel(gap.omittedCount, isLoading)
  const testId = options.testId ?? "timeline-gap-row"
  const rangeLabel =
    gap.startOrdinal === gap.endOrdinal
      ? `Turn ${gap.startOrdinal + 1}`
      : `Turns ${gap.startOrdinal + 1}–${gap.endOrdinal + 1}`

  const onClick =
    options.onLoadMore === undefined
      ? undefined
      : typeof options.onLoadMore === "function"
        ? () => (options.onLoadMore as (g: TimelineGapItem) => Msg | undefined)(gap)
        : options.onLoadMore

  return h.div
    .key(gap.id)
    .attrs({
      role: "region",
      "aria-label": `${gap.omittedCount} omitted ${gap.omittedCount === 1 ? "turn" : "turns"} (${rangeLabel})`,
      "aria-busy": isLoading ? "true" : "false",
      "data-testid": testId,
      "data-gap-cursor": gap.cursor,
      "data-start-ordinal": String(gap.startOrdinal),
      "data-end-ordinal": String(gap.endOrdinal),
      "data-omitted-count": String(gap.omittedCount),
      "data-loading": isLoading ? "true" : "false"
    })
    .class("mx-auto my-2 flex w-full max-w-3xl flex-col items-center gap-1.5 py-1")
    .children(
      h.div.class("flex w-full items-center gap-3").children(
        h.div.attrs({ "aria-hidden": "true" }).class("h-px flex-1 bg-border-subtle"),
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "xs",
          pill: true,
          loading: isLoading,
          disabled: isDisabled,
          attrs: {
            "data-testid": `${testId}-button`,
            "aria-label": `${label} (${rangeLabel})`
          },
          onClick,
          children: [
            !isLoading ? Icon(h, { name: "chevron-up", size: 12 }) : null,
            h.span.class("font-medium text-primary").children(label),
            h.span.class("font-mono text-[11px] text-tertiary").children(rangeLabel)
          ]
        }),
        h.div.attrs({ "aria-hidden": "true" }).class("h-px flex-1 bg-border-subtle")
      ),
      options.error
        ? h.p
            .attrs({
              role: "alert",
              "data-testid": `${testId}-error`
            })
            .class("text-xs text-danger")
            .children(options.error)
        : null
    )
}

export const TimelineGapRowProps = Schema.Struct({
  gap: TimelineGapItem,
  loading: Schema.optional(Schema.Boolean),
  disabled: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.NullOr(Schema.String)),
  testId: Schema.optional(Schema.String)
})
export type TimelineGapRowProps = typeof TimelineGapRowProps.Type

export const TimelineGapRowModel = Schema.Struct({
  requestCount: Schema.Number
})
export type TimelineGapRowModel = typeof TimelineGapRowModel.Type

export const TimelineGapRowMessage = UiSchema.TaggedEnum({
  ClickedLoad: {}
})
export type TimelineGapRowMessage = typeof TimelineGapRowMessage.Type

export const TimelineGapRowEvents = UiSchema.TaggedEnum({
  LoadRequested: {
    id: Schema.String,
    startOrdinal: Schema.Number,
    endOrdinal: Schema.Number,
    omittedCount: Schema.Number,
    cursor: Schema.String
  }
})
export type TimelineGapRowEvents = typeof TimelineGapRowEvents.Type

export const TimelineGapRow = Html.component({
  name: "OpenAgentsTimelineGapRow",
  props: TimelineGapRowProps,
  model: TimelineGapRowModel,
  message: TimelineGapRowMessage,
  events: TimelineGapRowEvents,
  restore: false
}).make({
  init: () => ({ requestCount: 0 }),
  update: {
    ClickedLoad: ($) => {
      if ($.props.loading || $.props.disabled) return $.model
      return $.evolve({ requestCount: $.model.requestCount + 1 }).emit(
        TimelineGapRowEvents.LoadRequested({
          id: $.props.gap.id,
          startOrdinal: $.props.gap.startOrdinal,
          endOrdinal: $.props.gap.endOrdinal,
          omittedCount: $.props.gap.omittedCount,
          cursor: $.props.gap.cursor
        })
      )
    }
  },
  view: (h) => {
    const props = h.props
    return renderTimelineGapRow(h, {
      gap: props.gap,
      loading: props.loading,
      disabled: props.disabled,
      error: props.error,
      testId: props.testId,
      onLoadMore: TimelineGapRowMessage.ClickedLoad()
    })
  }
})
