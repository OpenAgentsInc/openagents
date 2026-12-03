import { UiSchema } from "effect/ui"
import { Menu as KitMenu } from "effect/ui/kit"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Icon, IconName } from "./Icon.ts"
import { shouldSuppressOutsidePressOnWindowRefocus } from "./dom/outsidePressGuard.ts"
import { ButtonVariant, ControlSize, SemanticColor } from "./types.ts"

export const MenuActionItem = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  disabled: Schema.optional(Schema.Boolean),
  separatorBefore: Schema.optional(Schema.Boolean)
})
export type MenuActionItem = typeof MenuActionItem.Type

export const MenuProps = Schema.Struct({
  triggerLabel: Schema.String,
  items: Schema.Array(MenuActionItem),
  triggerIcon: Schema.optional(IconName),
  triggerColor: Schema.optional(SemanticColor),
  triggerVariant: Schema.optional(ButtonVariant),
  triggerSize: Schema.optional(ControlSize),
  disabled: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type MenuProps = typeof MenuProps.Type

export const MenuEvents = UiSchema.TaggedEnum({
  Picked: { value: Schema.String }
})
export type MenuEvents = typeof MenuEvents.Type

const MenuModel = Schema.Struct({
  open: Schema.Boolean
})

const MenuMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  PickedItem: { value: Schema.String }
})

export const Menu = Html.component({
  name: "Menu",
  props: MenuProps,
  model: MenuModel,
  message: MenuMessage,
  events: MenuEvents,
  restore: false
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    PickedItem: ($, { value }) =>
      $.evolve({ open: false }).emit(MenuEvents.Picked({ value }))
  },
  view: (h, model) => {
    const props = h.props
    return KitMenu(h, {
      props: {
        open: model.open,
        items: props.items.map((item) => ({
          value: item.value,
          label: item.label,
          ...(item.disabled !== undefined ? { disabled: item.disabled } : {})
        })),
        side: "bottom",
        align: "start",
        sideOffset: 4,
        ...(props.disabled !== undefined ? { disabled: props.disabled } : {})
      },
      onEmit: {
        RequestedOpen: () => MenuMessage.RequestedOpen(),
        RequestedClose: () =>
          shouldSuppressOutsidePressOnWindowRefocus() ? undefined : MenuMessage.RequestedClose(),
        Picked: ({ value }) => MenuMessage.PickedItem({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined
      },
      view: (menu) =>
        h.div.class("inline-block").children(
          menu
            .trigger({
              element: h.button.class("oa-btn").attrs({
                "data-color": props.triggerColor ?? "secondary",
                "data-variant": props.triggerVariant ?? "outline",
                "data-size": props.triggerSize ?? "sm",
                "data-testid": props.testId
              })
            })
            .children(
              h.span.class("oa-btn-inner").children(
                props.triggerIcon ? Icon(h, { name: props.triggerIcon, size: 14 }) : null,
                h.span(props.triggerLabel),
                Icon(h, { name: "chevron-down", size: 14 })
              )
            ),
          menu.positioner(h.div.class("oa-positioner")).children(
            menu.popup(h.div.class("oa-menu-popup")).children(
              props.items.flatMap((item) => [
                item.separatorBefore
                  ? menu.separator(h.div.class("oa-menu-separator").key(`sep-${item.value}`))
                  : null,
                menu
                  .item({
                    element: h.div.class("oa-menu-item"),
                    value: item.value
                  })
                  .children(item.label)
              ])
            )
          )
        )
    })
  }
})
