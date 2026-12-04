import { UiSchema } from "effect/ui"
import { Select as KitSelect } from "effect/ui/kit"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Icon } from "./Icon.ts"
import { selectControlButton } from "./SelectControl.ts"
import { SelectControlVariant } from "./types.ts"

export const SelectOptionItem = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  disabled: Schema.optional(Schema.Boolean)
})
export type SelectOptionItem = typeof SelectOptionItem.Type

export const SelectProps = Schema.Struct({
  value: Schema.NullOr(Schema.String),
  items: Schema.Array(SelectOptionItem),
  placeholder: Schema.optional(Schema.String),
  variant: Schema.optional(SelectControlVariant),
  size: Schema.optional(Schema.Literals(["2xs", "xs", "sm", "md", "lg"])),
  pill: Schema.optional(Schema.Boolean),
  block: Schema.optional(Schema.Boolean),
  disabled: Schema.optional(Schema.Boolean),
  invalid: Schema.optional(Schema.Boolean),
  ariaLabel: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String),
  caret: Schema.optional(Schema.Literals(["chevrons-up-down", "chevron-down"])),
  className: Schema.optional(Schema.String)
})
export type SelectProps = typeof SelectProps.Type

export const SelectEvents = UiSchema.TaggedEnum({
  Picked: { value: Schema.String }
})
export type SelectEvents = typeof SelectEvents.Type

const SelectModel = Schema.Struct({
  open: Schema.Boolean
})

const SelectMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  PickedItem: { value: Schema.String }
})

export const Select = Html.component({
  name: "Select",
  props: SelectProps,
  model: SelectModel,
  message: SelectMessage,
  events: SelectEvents,
  restore: false
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    PickedItem: ($, { value }) =>
      $.evolve({ open: false }).emit(SelectEvents.Picked({ value }))
  },
  view: (h, model) => {
    const props = h.props
    return KitSelect(h, {
      props: {
        open: model.open,
        value: props.value,
        items: props.items,
        alignItemWithTrigger: false,
        side: "bottom",
        align: "start",
        sideOffset: 4,
        ...(props.placeholder !== undefined ? { placeholder: props.placeholder } : {}),
        ...(props.disabled !== undefined ? { disabled: props.disabled } : {})
      },
      onEmit: {
        RequestedOpen: () => SelectMessage.RequestedOpen(),
        RequestedClose: () => SelectMessage.RequestedClose(),
        Picked: ({ value }) =>
          typeof value === "string"
            ? SelectMessage.PickedItem({ value })
            : undefined,
        Settled: () => undefined
      },
      view: (select) =>
        h.div.class(props.block ? "w-full" : "inline-block").children(
          select
            .trigger(
              selectControlButton(h, {
                variant: props.variant,
                size: props.size,
                pill: props.pill,
                block: props.block,
                invalid: props.invalid,
                disabled: props.disabled,
                placeholder: select.placeholder,
                ariaLabel: props.ariaLabel,
                testId: props.testId,
                className: props.className
              })
            )
            .children(
              select.value(h.span.class("oa-select-value")),
              select
                .icon(h.span.class("oa-select-icon"))
                .children(
                  Icon(h, {
                    name: props.caret ?? "chevrons-up-down",
                    size: props.caret === "chevron-down" ? 12 : 14
                  })
                )
            ),
          select.positioner(h.div.class("oa-positioner")).children(
            select.popup(h.div.class("oa-select-popup")).children(
              props.items.map((item) =>
                select
                  .item({
                    element: h.div.class("oa-select-option"),
                    value: item.value
                  })
                  .children(
                    select.itemText(h.div).children(item.label),
                    select
                      .itemIndicator({
                        element: h.span.class("oa-select-icon"),
                        value: item.value
                      })
                      ?.children(Icon(h, { name: "check", size: 14 }))
                  )
              )
            )
          )
        )
    })
  }
})
