import { UiSchema } from "effect/ui"
import { Menu as KitMenu } from "effect/ui/kit"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { DimBehind } from "./DimBehind.ts"
import { Icon, IconName } from "./Icon.ts"
import { shouldSuppressOutsidePressOnWindowRefocus } from "./dom/outsidePressGuard.ts"
import { ButtonVariant, ControlSize, SemanticColor } from "./types.ts"

export const MenuActionItem = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  /** A 14px glyph before the label. */
  icon: Schema.optional(IconName),
  /** A quiet value at the right, such as a count. */
  detail: Schema.optional(Schema.String),
  /** Marks a toggle that is on. */
  checked: Schema.optional(Schema.Boolean),
  danger: Schema.optional(Schema.Boolean),
  disabled: Schema.optional(Schema.Boolean),
  separatorBefore: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type MenuActionItem = typeof MenuActionItem.Type

export const MenuProps = Schema.Struct({
  triggerLabel: Schema.String,
  items: Schema.Array(MenuActionItem),
  triggerIcon: Schema.optional(IconName),
  triggerColor: Schema.optional(SemanticColor),
  triggerVariant: Schema.optional(ButtonVariant),
  triggerSize: Schema.optional(ControlSize),
  /** Shows the icon alone. `triggerLabel` becomes the accessible name. */
  iconOnly: Schema.optional(Schema.Boolean),
  /** Where the popup opens. Defaults to `bottom` and `start`. */
  side: Schema.optional(Schema.Literals(["bottom", "top"])),
  align: Schema.optional(Schema.Literals(["start", "end"])),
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
        side: props.side ?? "bottom",
        align: props.align ?? "start",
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
          DimBehind(h, model.open),
          menu
            .trigger({
              element: h.button.class("oa-btn").attrs({
                "data-color": props.triggerColor ?? "secondary",
                "data-variant": props.triggerVariant ?? "outline",
                "data-size": props.triggerSize ?? "sm",
                "data-uniform": props.iconOnly ? "" : undefined,
                "aria-label": props.iconOnly ? props.triggerLabel : undefined,
                "data-testid": props.testId
              })
            })
            .children(
              props.iconOnly
                ? h.span.class("oa-btn-inner").children(
                  Icon(h, { name: props.triggerIcon ?? "more-horizontal", size: 14 })
                )
                : h.span.class("oa-btn-inner").children(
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
                    element: h.div
                      .class(item.danger ? "oa-menu-item oa-menu-item-danger" : "oa-menu-item")
                      .attrs({
                        "data-testid": item.testId,
                        "aria-checked": item.checked === undefined ? undefined : item.checked ? "true" : "false",
                        "data-checked": item.checked ? "true" : undefined
                      }),
                    value: item.value
                  })
                  .children(
                    item.icon === undefined && item.detail === undefined && item.checked !== true
                      ? item.label
                      : [
                        h.span.class("oa-menu-item-main").children(
                          item.icon !== undefined ? Icon(h, { name: item.icon, size: 14 }) : null,
                          h.span.class("oa-menu-item-label").children(item.label)
                        ),
                        item.detail !== undefined && item.detail.length > 0
                          ? h.span.class("oa-menu-item-detail").children(item.detail)
                          : item.checked
                          ? Icon(h, { name: "check", size: 14 })
                          : null
                      ]
                  )
              ])
            )
          )
        )
    })
  }
})

/**
 * The `···` menu: every action of a row or a card except its one main action.
 * `label` is the accessible name. It is never shown.
 */
export interface MoreMenuOptions<Msg> {
  readonly key: string
  readonly label: string
  readonly items: ReadonlyArray<MenuActionItem>
  readonly onPick: (value: string) => Msg | undefined
  /** The trigger's size. `xs` (default) inside a row, `md` for a 36px header target. */
  readonly size?: ControlSize | undefined
  readonly side?: "bottom" | "top" | undefined
  readonly align?: "start" | "end" | undefined
  readonly disabled?: boolean | undefined
  readonly testId?: string | undefined
}

export const MoreMenu = <Msg>(h: Html.H<Msg>, options: MoreMenuOptions<Msg>) =>
  Menu(h, {
    key: options.key,
    props: {
      triggerLabel: options.label,
      triggerIcon: "more-horizontal",
      triggerColor: "secondary",
      triggerVariant: "ghost",
      triggerSize: options.size ?? "xs",
      iconOnly: true,
      items: [...options.items],
      ...(options.side !== undefined ? { side: options.side } : {}),
      ...(options.align !== undefined ? { align: options.align } : {}),
      ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
      ...(options.testId !== undefined ? { testId: options.testId } : {})
    },
    onEmit: { Picked: ({ value }) => options.onPick(value) }
  })
