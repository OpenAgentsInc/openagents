import { UiSchema } from "effect/ui"
import { Menu as KitMenu } from "effect/ui/kit"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Icon, IconName } from "./Icon.ts"
import { shouldSuppressOutsidePressOnWindowRefocus } from "./dom/outsidePressGuard.ts"
import { checkWordBudget } from "./WordBudget.ts"

/**
 * The `···` menu (docs/design/DESIGN-BIBLE.md §5.1, DESIGN-SYSTEM.md §3.3).
 *
 * Layer 1 of a surface: every action that isn't the one action. The trigger is
 * icon-only, so it always carries a name. Each item is at most 3 words. An
 * item may show a quiet value at the right (`Jobs  2`), and the one item that
 * is on carries `aria-checked`.
 */
export const OVERFLOW_MENU_ITEM_WORDS = 3

export const OverflowMenuItem = Schema.Struct({
  value: Schema.String,
  /** At most 3 words. */
  label: Schema.String,
  icon: Schema.optional(IconName),
  /** A quiet value at the right, such as a count or a shortcut. */
  detail: Schema.optional(Schema.String),
  /** Marks a toggle that is on. */
  checked: Schema.optional(Schema.Boolean),
  disabled: Schema.optional(Schema.Boolean),
  danger: Schema.optional(Schema.Boolean),
  separatorBefore: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type OverflowMenuItem = typeof OverflowMenuItem.Type

export const OverflowMenuProps = Schema.Struct({
  /** The accessible name of the trigger. */
  label: Schema.String,
  items: Schema.Array(OverflowMenuItem),
  /** `bottom` (default) or `top`, for a trigger at the foot of a column. */
  side: Schema.optional(Schema.Literals(["bottom", "top"])),
  align: Schema.optional(Schema.Literals(["start", "end"])),
  /** 36px (default), or 24px inside a 32px row. Touch targets stay 44px. */
  size: Schema.optional(Schema.Literals(["target", "row"])),
  disabled: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type OverflowMenuProps = typeof OverflowMenuProps.Type

export const OverflowMenuEvents = UiSchema.TaggedEnum({
  Picked: { value: Schema.String }
})
export type OverflowMenuEvents = typeof OverflowMenuEvents.Type

const OverflowMenuModel = Schema.Struct({ open: Schema.Boolean })

const OverflowMenuMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  PickedItem: { value: Schema.String }
})

export const OverflowMenu = Html.component({
  name: "OverflowMenu",
  props: OverflowMenuProps,
  model: OverflowMenuModel,
  message: OverflowMenuMessage,
  events: OverflowMenuEvents,
  restore: false
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    PickedItem: ($, { value }) => $.evolve({ open: false }).emit(OverflowMenuEvents.Picked({ value }))
  },
  view: (h, model) => {
    const props = h.props
    for (const item of props.items) {
      checkWordBudget("OverflowMenu", "item", item.label, OVERFLOW_MENU_ITEM_WORDS)
    }
    return KitMenu(h, {
      props: {
        open: model.open,
        items: props.items.map((item) => ({
          value: item.value,
          label: item.label,
          ...(item.disabled !== undefined ? { disabled: item.disabled } : {})
        })),
        side: props.side ?? "bottom",
        align: props.align ?? "end",
        sideOffset: 4,
        ...(props.disabled !== undefined ? { disabled: props.disabled } : {})
      },
      onEmit: {
        RequestedOpen: () => OverflowMenuMessage.RequestedOpen(),
        RequestedClose: () =>
          shouldSuppressOutsidePressOnWindowRefocus() ? undefined : OverflowMenuMessage.RequestedClose(),
        Picked: ({ value }) => OverflowMenuMessage.PickedItem({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined
      },
      view: (menu) =>
        h.span.class("oa-overflow").attrs({ "data-size": props.size ?? "target" }).children(
          menu
            .trigger({
              element: h.button.class("oa-overflow-trigger").attrs({
                type: "button",
                "aria-label": props.label,
                "data-testid": props.testId
              })
            })
            .children(Icon(h, { name: "more-horizontal", size: 16 })),
          menu.positioner(h.div.class("oa-positioner")).children(
            menu.popup(h.div.class("oa-menu-popup oa-overflow-popup")).children(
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
                    h.span.class("oa-overflow-item-main").children(
                      item.icon !== undefined ? Icon(h, { name: item.icon, size: 14 }) : null,
                      h.span.class("oa-overflow-item-label").children(item.label)
                    ),
                    item.detail !== undefined && item.detail.length > 0
                      ? h.span.class("oa-overflow-item-detail").children(item.detail)
                      : item.checked
                      ? Icon(h, { name: "check", size: 14 })
                      : null
                  )
              ])
            )
          )
        )
    })
  }
})
