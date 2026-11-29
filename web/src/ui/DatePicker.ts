import { UiSchema } from "@effect/ui"
import { Calendar as KitCalendar, Popover as KitPopover } from "@effect/ui-kit"
import { Html } from "@effect/ui/html"
import { DateTime, Schema } from "effect"
import { Icon } from "./Icon.ts"
import { selectControlButton } from "./SelectControl.ts"

const toUtc = (isoDate: string): DateTime.Utc =>
  DateTime.makeUnsafe(`${isoDate}T00:00:00Z`)

const formatDisplayDate = (isoDate: string): string => {
  const dt = toUtc(isoDate)
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC"
  }).format(DateTime.toDateUtc(dt))
}

export const DatePickerProps = Schema.Struct({
  value: Schema.NullOr(Schema.String),
  today: Schema.String,
  placeholder: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  ariaLabel: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type DatePickerProps = typeof DatePickerProps.Type

export const DatePickerEvents = UiSchema.TaggedEnum({
  Picked: { date: Schema.NullOr(Schema.String) }
})
export type DatePickerEvents = typeof DatePickerEvents.Type

const DatePickerModel = Schema.Struct({
  open: Schema.Boolean,
  month: Schema.String
})

const DatePickerMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  PickedDate: { date: Schema.String },
  RequestedMonth: { month: Schema.String }
})

export const DatePicker = Html.component({
  name: "DatePicker",
  props: DatePickerProps,
  model: DatePickerModel,
  message: DatePickerMessage,
  events: DatePickerEvents,
  restore: false
}).make({
  init: ($) => ({
    open: false,
    month: $.props.value ?? $.props.today
  }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    PickedDate: ($, { date }) =>
      $.evolve({ open: false, month: date }).emit(DatePickerEvents.Picked({ date })),
    RequestedMonth: ($, { month }) => $.evolve({ month })
  },
  view: (h, model) => {
    const props = h.props
    const selectedUtc = props.value !== null ? toUtc(props.value) : null
    const monthUtc = toUtc(model.month)
    const todayUtc = toUtc(props.today)
    const labelText =
      props.value !== null
        ? formatDisplayDate(props.value)
        : (props.placeholder ?? "Select date")

    return KitPopover(h, {
      props: {
        open: model.open,
        side: "bottom",
        align: "start",
        sideOffset: 6
      },
      onEmit: {
        RequestedOpen: () => DatePickerMessage.RequestedOpen(),
        RequestedClose: () => DatePickerMessage.RequestedClose(),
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
                ariaLabel: props.ariaLabel ?? "Select date",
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
                KitCalendar(h, {
                  props: {
                    value: selectedUtc,
                    month: monthUtc,
                    today: todayUtc,
                    ...(props.disabled !== undefined ? { disabled: props.disabled } : {})
                  },
                  onEmit: {
                    Picked: ({ date }) =>
                      DatePickerMessage.PickedDate({
                        date: DateTime.formatIsoDateUtc(date)
                      }),
                    RequestedMonth: ({ month }) =>
                      DatePickerMessage.RequestedMonth({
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
                        calendar.months[0].heading(h.div.class("oa-calendar-month-title")).children(
                          calendar.months[0].title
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
