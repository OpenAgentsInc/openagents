import { UiSchema } from "@effect/ui"
import { Collapsible as KitCollapsible } from "@effect/ui-kit"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { Icon } from "./Icon.ts"
import type { UiSlot } from "./types.ts"

export const CollapsiblePanelProps = Schema.Struct({
  title: Schema.String,
  content: Schema.String,
  defaultOpen: Schema.optional(Schema.Boolean),
  mono: Schema.optional(Schema.Boolean),
  preformatted: Schema.optional(Schema.Boolean),
  disabled: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type CollapsiblePanelProps = typeof CollapsiblePanelProps.Type

const CollapsiblePanelModel = Schema.Struct({
  open: Schema.Boolean
})

const CollapsiblePanelMessage = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean }
})

export const CollapsiblePanel = Html.component({
  name: "CollapsiblePanel",
  props: CollapsiblePanelProps,
  model: CollapsiblePanelModel,
  message: CollapsiblePanelMessage
}).make({
  init: ($) => ({ open: Boolean($.props.defaultOpen) }),
  update: {
    Toggled: ($, { open }) => $.evolve({ open })
  },
  view: (h, model) => {
    const props = h.props
    return KitCollapsible(h, {
      props: {
        open: model.open,
        ...(props.disabled !== undefined ? { disabled: props.disabled } : {})
      },
      onEmit: {
        Toggled: ({ open }) => CollapsiblePanelMessage.Toggled({ open }),
        Settled: () => undefined
      },
      view: (collapsible) =>
        collapsible
          .root(
            h.div
              .class("oa-collapsible")
              .attrs({ "data-testid": props.testId })
          )
          .children(
            collapsible
              .trigger(
                h.button.class(
                  props.mono ? "oa-collapsible-trigger font-mono" : "oa-collapsible-trigger"
                )
              )
              .children(
                h.span.class("truncate").children(props.title),
                Icon(h, {
                  name: model.open ? "chevron-up" : "chevron-down",
                  size: 14
                })
              ),
            collapsible.panel(
              h.div.class("oa-collapsible-panel").children(
                props.preformatted
                  ? h.pre
                    .class("max-h-60 overflow-auto whitespace-pre-wrap font-mono text-xs text-secondary")
                    .children(props.content)
                  : h.p.class("text-xs text-secondary").children(props.content)
              )
            )
          )
    })
  }
})

export interface CollapsibleOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly open: boolean
  readonly title: string
  readonly mono?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly testId?: string | undefined
  readonly onOpenChange: (open: boolean) => Msg | undefined
  readonly children: UiSlot<Msg, R>
}

export const Collapsible = <Msg, R = never>(
  h: Html.H<Msg>,
  options: CollapsibleOptions<Msg, R>
) =>
  KitCollapsible(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      open: options.open,
      ...(options.disabled !== undefined ? { disabled: options.disabled } : {})
    },
    onEmit: {
      Toggled: ({ open }) => options.onOpenChange(open),
      Settled: () => undefined
    },
    view: (collapsible) =>
      collapsible
        .root(
          h.div
            .class("oa-collapsible")
            .attrs({ "data-testid": options.testId })
        )
        .children(
          collapsible
            .trigger(
              h.button.class(
                options.mono ? "oa-collapsible-trigger font-mono" : "oa-collapsible-trigger"
              )
            )
            .children(
              h.span.class("truncate").children(options.title),
              Icon(h, {
                name: options.open ? "chevron-up" : "chevron-down",
                size: 14
              })
            ),
          collapsible.panel(
            h.div.class("oa-collapsible-panel").children(options.children)
          )
        )
  })
