import { UiSchema } from "@effect/ui"
import { Tooltip as KitTooltip } from "@effect/ui-kit"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { ButtonVariant, ControlSize, SemanticColor } from "./types.ts"

export const TooltipProps = Schema.Struct({
  triggerLabel: Schema.String,
  content: Schema.String,
  side: Schema.optional(Schema.Literals(["top", "bottom", "left", "right"])),
  compact: Schema.optional(Schema.Boolean),
  delay: Schema.optional(Schema.Number),
  triggerColor: Schema.optional(SemanticColor),
  triggerVariant: Schema.optional(ButtonVariant),
  triggerSize: Schema.optional(ControlSize),
  testId: Schema.optional(Schema.String)
})
export type TooltipProps = typeof TooltipProps.Type

const TooltipModel = Schema.Struct({
  open: Schema.Boolean
})

const TooltipMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {}
})

export const Tooltip = Html.component({
  name: "Tooltip",
  props: TooltipProps,
  model: TooltipModel,
  message: TooltipMessage,
  restore: false
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false })
  },
  view: (h, model) => {
    const props = h.props
    const compact = props.compact !== false
    return KitTooltip(h, {
      props: {
        open: model.open,
        side: props.side ?? "top",
        sideOffset: 6,
        delay: props.delay ?? 200,
        describesTrigger: true
      },
      onEmit: {
        RequestedOpen: () => TooltipMessage.RequestedOpen(),
        RequestedClose: () => TooltipMessage.RequestedClose()
      },
      view: (tooltip) =>
        h.span.class("inline-block").children(
          tooltip
            .trigger(
              h.button.class("oa-btn").attrs({
                type: "button",
                "data-color": props.triggerColor ?? "secondary",
                "data-variant": props.triggerVariant ?? "outline",
                "data-size": props.triggerSize ?? "sm",
                "data-testid": props.testId
              })
            )
            .children(h.span.class("oa-btn-inner").children(props.triggerLabel)),
          tooltip.positioner(h.div.class("oa-positioner")).children(
            tooltip
              .popup(
                h.div
                  .class("oa-tooltip-popup")
                  .attr("data-compact", compact ? "true" : "false")
              )
              .children(props.content)
          )
        )
    })
  }
})
