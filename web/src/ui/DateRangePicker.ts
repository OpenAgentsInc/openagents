import { UiSchema } from "@effect/ui"
import { Popover as KitPopover, RangeCalendar as KitRangeCalendar } from "@effect/ui-kit"
import { Html } from "@effect/ui/html"
import { DateTime, Schema } from "effect"
import { Icon } from "./Icon.ts"
import { selectControlButton } from "./SelectControl.ts"

const toUtc = (isoDate: string): DateTime.Utc =>
  DateTime.makeUnsafe(`${isoDate}T00:00:00Z`)

const formatShortDate = (isoDate: string): string =>
  new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC"
  }).format(DateTime.toDateUtc(toUtc(isoDate)))

export const DateRangeValue = Schema.Struct({
  start: Schema.String,
  end: Schema.String
})
export type DateRangeValue = typeof DateRangeValue.Type

export const DateRangePickerProps = Schema.Struct({
  value: Schema.NullOr(DateRangeValue),
  today: Schema.String,
  placeholder: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  ariaLabel: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type DateRangePickerProps = typeof DateRangePickerProps.Type

export const DateRangePickerEvents = UiSchema.TaggedEnum({
  Picked: { range: Schema.NullOr(DateRangeValue) }
})
export type DateRangePickerEvents = typeof DateRangePickerEvents.Type

const DateRangePickerModel = Schema.Struct({
  open: Schema.Boolean,
  month: Schema.String
})

const DateRangePickerMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  PickedRange: { start: Schema.String, end: Schema.String },
  RequestedMonth: { month: Schema.String }
})

export const DateRangePicker = Html.component({
  name: "DateRangePicker",
  props: DateRangePickerProps,
  model: DateRangePickerModel,
  message: DateRangePickerMessage,
  events: DateRangePickerEvents,
  restore: false
}).make({
  init: ($) => ({
    open: false,
    month: $.props.value?.start ?? $.props.today
  }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    PickedRange: ($, { start, end }) =>
      $.evolve({ open: false, month: start }).emit(
        DateRangePickerEvents.Picked({ range: { start, end } })
      ),
    RequestedMonth: ($, { month }) => $.evolve({ month })
  },
  view: (h, model) => {
    const props = h.props
    const rangeUtc =
      props.value !== null
        ? { start: toUtc(props.value.start), end: toUtc(props.value.end) }
        : null
    const monthUtc = toUtc(model.month)
    const todayUtc = toUtc(props.today)
    const labelText =
      props.value !== null
        ? `${formatShortDate(props.value.start)} – ${formatShortDate(props.value.end)}`
        : (props.placeholder ?? "Select date range")

    return KitPopover(h, {
      props: {
        open: model.open,
        side: "bottom",
        align: "start",
        sideOffset: 6
      },
      onEmit: {
        RequestedOpen: () => DateRangePickerMessage.RequestedOpen(),
        RequestedClose: () => DateRangePickerMessage.RequestedClose(),
        Settled: () => undefined
      },
      view: (popover) =>
        h.div.class("inline-block").children(
          popover
            .trigger({
              element: selectControlButton(h, {
                variant: "outline",
                size: "sm",
                disabled: props.disabled,
                placeholder: props.value === null,
                ariaLabel: props.ariaLabel ?? "Select date range",
                testId: props.testId
              }),
              disabled: props.disabled
            })
            .children(
              Icon(h, { name: "calendar", size: 14 }),
              h.span.class("oa-select-value").children(labelText),
              h.span
                .class("oa-select-icon")
                .children(Icon(h, { name: "chevron-down", size: 14 }))
            ),
          popover.portal(h.dialog.class("oa-dialog-portal"))?.children(
            popover.positioner(h.div.class("oa-positioner")).children(
              popover.popup(h.div.class("oa-calendar-popup")).children(
                KitRangeCalendar(h, {
                  props: {
                    value: rangeUtc,
                    month: monthUtc,
                    today: todayUtc,
                    months: 2,
                    ...(props.disabled !== undefined ? { disabled: props.disabled } : {})
                  },
                  onEmit: {
                    Picked: ({ start, end }) =>
                      DateRangePickerMessage.PickedRange({
                        start: DateTime.formatIsoDateUtc(start),
                        end: DateTime.formatIsoDateUtc(end)
                      }),
                    RequestedMonth: ({ month }) =>
                      DateRangePickerMessage.RequestedMonth({
                        month: DateTime.formatIsoDateUtc(month)
                      })
                  },
                  view: (calendar) =>
                    calendar.root(h.div).children(
                      h.div.class("oa-calendar-header").children(
                        calendar
                          .previous(
                            h.button.class("oa-btn").attrs({
                              "data-color": "secondary",
                              "data-variant": "ghost",
                              "data-size": "xs",
                              "data-uniform": "",
                              "aria-label": "Previous month"
                            })
                          )
                          .children(
                            h.span
                              .class("oa-btn-inner")
                              .children(Icon(h, { name: "chevron-left", size: 14 }))
                          ),
                        h.span.class("text-xs font-medium text-secondary").children(
                          calendar.months.map((m) => m.title).join("  ·  ")
                        ),
                        calendar
                          .next(
                            h.button.class("oa-btn").attrs({
                              "data-color": "secondary",
                              "data-variant": "ghost",
                              "data-size": "xs",
                              "data-uniform": "",
                              "aria-label": "Next month"
                            })
                          )
                          .children(
                            h.span
                              .class("oa-btn-inner")
                              .children(Icon(h, { name: "chevron-right", size: 14 }))
                          )
                      ),
                      h.div.class("oa-calendar-months").children(
                        ...calendar.months.map((month) =>
                          h.div.key(month.title).class("oa-calendar-month").children(
                            month.heading(h.div.class("oa-calendar-month-title")).children(
                              month.title
                            ),
                            month.grid(h.table.class("oa-calendar-grid")).children(
                              h.thead.children(
                                h.tr.children(
                                  ...calendar.weekdays.map((wd, idx) =>
                                    calendar
                                      .weekday({
                                        element: h.th.class("oa-calendar-weekday"),
                                        index: idx
                                      })
                                      .children(wd.short.slice(0, 2))
                                  )
                                )
                              ),
                              h.tbody.children(
                                ...month.weeks.map((week, wIdx) =>
                                  h.tr.key(String(wIdx)).children(
                                    ...week.map((date) =>
                                      month
                                        .cell({
                                          element: h.td.class("oa-calendar-cell"),
                                          date
                                        })
                                        .children(
                                          month
                                            .day({
                                              element: h.button.class("oa-calendar-day"),
                                              date
                                            })
                                            .children(String(DateTime.getPartUtc(date, "day")))
                                        )
                                    )
                                  )
                                )
                              )
                            )
                          )
                        )
                      )
                    )
                })
              )
            )
          )
        )
    })
  }
})
