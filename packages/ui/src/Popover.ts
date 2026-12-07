import { UiSchema } from "effect/ui"
import { Popover as KitPopover } from "effect/ui/kit"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { DimBehind } from "./DimBehind.ts"
import { Icon } from "./Icon.ts"
import { shouldSuppressOutsidePressOnWindowRefocus } from "./dom/outsidePressGuard.ts"
import { ButtonVariant, ControlSize, SemanticColor, type UiSlot } from "./types.ts"

export const PopoverProps = Schema.Struct({
  triggerLabel: Schema.String,
  triggerColor: Schema.optional(SemanticColor),
  triggerVariant: Schema.optional(ButtonVariant),
  triggerSize: Schema.optional(ControlSize),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  body: Schema.optional(Schema.String),
  side: Schema.optional(Schema.Literals(["top", "bottom", "left", "right"])),
  align: Schema.optional(Schema.Literals(["start", "center", "end"])),
  testId: Schema.optional(Schema.String)
})
export type PopoverProps = typeof PopoverProps.Type

const PopoverModel = Schema.Struct({
  open: Schema.Boolean
})

const PopoverMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {}
})

export const Popover = Html.component({
  name: "Popover",
  props: PopoverProps,
  model: PopoverModel,
  message: PopoverMessage,
  restore: false
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false })
  },
  view: (h, model) => {
    const props = h.props
    return KitPopover(h, {
      props: {
        open: model.open,
        side: props.side ?? "bottom",
        align: props.align ?? "start",
        sideOffset: 6
      },
      onEmit: {
        RequestedOpen: () => PopoverMessage.RequestedOpen(),
        RequestedClose: () =>
          shouldSuppressOutsidePressOnWindowRefocus() ? undefined : PopoverMessage.RequestedClose(),
        Settled: () => undefined
      },
      view: (popover) =>
        h.div.class("inline-block").children(
          DimBehind(h, model.open),
          popover
            .trigger({
              element: h.button.class("oa-btn").attrs({
                "data-color": props.triggerColor ?? "secondary",
                "data-variant": props.triggerVariant ?? "outline",
                "data-size": props.triggerSize ?? "sm",
                "data-testid": props.testId
              })
            })
            .children(h.span.class("oa-btn-inner").children(props.triggerLabel)),
          popover.portal(h.div.class("oa-dialog-portal"))?.children(
            popover.positioner(h.div.class("oa-positioner")).children(
              popover.popup(h.div.class("oa-popover-popup")).children(
                props.title !== undefined
                  ? h.div.class("mb-2 flex items-center justify-between gap-3").children(
                    popover.title(h.h3.class("heading-xs text-primary")).children(props.title),
                    popover
                      .close(
                        h.button.class("oa-btn").attrs({
                          "data-color": "secondary",
                          "data-variant": "ghost",
                          "data-size": "2xs",
                          "data-uniform": "",
                          "aria-label": "Close popover"
                        })
                      )
                      .children(
                        h.span
                          .class("oa-btn-inner")
                          .children(Icon(h, { name: "x", size: 14 }))
                      )
                  )
                  : null,
                props.description !== undefined
                  ? popover
                    .description(h.p.class("mb-2 text-xs text-secondary"))
                    .children(props.description)
                  : null,
                props.body !== undefined
                  ? h.div.class("text-xs text-secondary").children(props.body)
                  : null
              )
            )
          )
        )
    })
  }
})

export interface ControlledPopoverOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly open: boolean
  readonly triggerLabel: string
  readonly triggerColor?: SemanticColor | undefined
  readonly triggerVariant?: ButtonVariant | undefined
  readonly triggerSize?: ControlSize | undefined
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly side?: "top" | "bottom" | "left" | "right" | undefined
  readonly align?: "start" | "center" | "end" | undefined
  readonly testId?: string | undefined
  readonly onOpenChange: (open: boolean) => Msg | undefined
  readonly children: UiSlot<Msg, R>
}

export const ControlledPopover = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ControlledPopoverOptions<Msg, R>
) =>
  KitPopover(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      open: options.open,
      side: options.side ?? "bottom",
      align: options.align ?? "start",
      sideOffset: 6
    },
    onEmit: {
      RequestedOpen: () => options.onOpenChange(true),
      RequestedClose: () =>
        shouldSuppressOutsidePressOnWindowRefocus() ? undefined : options.onOpenChange(false),
      Settled: () => undefined
    },
    view: (popover) =>
      h.div.class("inline-block").children(
        DimBehind(h, options.open),
        popover
          .trigger({
            element: h.button.class("oa-btn").attrs({
              "data-color": options.triggerColor ?? "secondary",
              "data-variant": options.triggerVariant ?? "outline",
              "data-size": options.triggerSize ?? "sm",
              "data-testid": options.testId
            })
          })
          .children(h.span.class("oa-btn-inner").children(options.triggerLabel)),
        popover.portal(h.div.class("oa-dialog-portal"))?.children(
          popover.positioner(h.div.class("oa-positioner")).children(
            popover.popup(h.div.class("oa-popover-popup")).children(
              options.title !== undefined
                ? h.div.class("mb-2 flex items-center justify-between gap-3").children(
                  popover.title(h.h3.class("heading-xs text-primary")).children(options.title),
                  popover
                    .close(
                      h.button.class("oa-btn").attrs({
                        "data-color": "secondary",
                        "data-variant": "ghost",
                        "data-size": "2xs",
                        "data-uniform": "",
                        "aria-label": "Close popover"
                      })
                    )
                    .children(
                      h.span
                        .class("oa-btn-inner")
                        .children(Icon(h, { name: "x", size: 14 }))
                    )
                )
                : null,
              options.description !== undefined
                ? popover
                  .description(h.p.class("mb-2 text-xs text-secondary"))
                  .children(options.description)
                : null,
              options.children
            )
          )
        )
      )
  })
