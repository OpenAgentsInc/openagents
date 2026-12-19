import { Effect, Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import { MarkdownView } from "../Markdown.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"
import {
  Trace,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle
} from "./Trace.ts"

export const REASONING_AUTO_COLLAPSE_DELAY = "2 seconds" as const

export const ReasoningProps = Schema.Struct({
  text: Schema.String,
  streaming: Schema.Boolean,
  durationSeconds: Schema.optional(Schema.Number),
  defaultOpen: Schema.optional(Schema.Boolean)
})
export type ReasoningProps = typeof ReasoningProps.Type

const ReasoningModel = Schema.Struct({
  userOpen: Schema.NullOr(Schema.Boolean),
  sawStreaming: Schema.Boolean,
  autoCollapsed: Schema.Boolean
})

const ReasoningMessage = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean },
  ObservedStreaming: {},
  AutoCollapseFired: {}
})

export const formatReasoningTickerText = (raw: string): string =>
  raw.replace(/\s+/g, " ").trim()

const resolveReasoningOpen = (
  props: ReasoningProps,
  model: typeof ReasoningModel.Type
): boolean => {
  if (model.userOpen !== null) return model.userOpen
  if (props.defaultOpen !== undefined) return props.defaultOpen
  if (props.streaming) return true
  if (model.sawStreaming && !model.autoCollapsed) return true
  return false
}

/**
 * OpenAgents `Reasoning` disclosure:
 * Expands automatically while thinking tokens stream (`streaming: true`),
 * pauses for 2 seconds after thinking completes, then fades and slowly
 * collapses along the Trace rail unless the user manually toggled it.
 * Historical completed messages (`streaming: false` from mount) start collapsed.
 */
export const Reasoning = Html.component({
  name: "Reasoning",
  props: ReasoningProps,
  model: ReasoningModel,
  message: ReasoningMessage
}).make({
  init: ($) => ({
    userOpen: $.props.defaultOpen !== undefined ? $.props.defaultOpen : null,
    sawStreaming: $.props.streaming,
    autoCollapsed: false
  }),
  subscriptions: ($) => {
    const { model, props } = $
    const subs: Array<Subscription.Subscription<typeof ReasoningMessage.Type>> = []
    if (props.streaming && (!model.sawStreaming || model.autoCollapsed)) {
      subs.push(
        Subscription.make(
          "reasoning/observe-streaming",
          Stream.succeed(ReasoningMessage.ObservedStreaming())
        )
      )
    } else if (
      model.sawStreaming &&
      !props.streaming &&
      !model.autoCollapsed &&
      model.userOpen === null &&
      props.defaultOpen === undefined
    ) {
      subs.push(
        Subscription.make(
          "reasoning/auto-collapse",
          Stream.fromEffect(
            Effect.sleep(REASONING_AUTO_COLLAPSE_DELAY).pipe(
              Effect.as(ReasoningMessage.AutoCollapseFired())
            )
          )
        )
      )
    }
    return subs
  },
  update: {
    Toggled: ($, { open }) => $.evolve({ userOpen: open }),
    ObservedStreaming: ($) => $.evolve({ sawStreaming: true, autoCollapsed: false }),
    AutoCollapseFired: ($) => $.evolve({ autoCollapsed: true })
  },
  view: (h, model) => {
    const props = h.props
    const running = props.streaming
    const open = resolveReasoningOpen(props, model)
    const title = running ? "Thinking" : "Thought"
    const hasBody = props.text.trim().length > 0
    const duration =
      !running && props.durationSeconds !== undefined && props.durationSeconds > 0
        ? `${props.durationSeconds}s`
        : undefined

    const line = TraceLine(h, {
      status: running ? "running" : undefined,
      children: [
        TraceIcon(h, {
          name: running ? "loader" : "brain",
          size: 14,
          spin: running
        }),
        TraceTitle(h, title),
        duration ? TraceDescription(h, duration) : null
      ]
    })

    if (!hasBody && !running) {
      return h.div.attrs({ hidden: "" })
    }

    return Trace(h).children(
      h.div
        .attrs({
          "data-slot": "trace-collapsible",
          "data-testid": "ai-reasoning",
          "data-open": open ? "true" : "false",
          "data-streaming": running ? "true" : "false"
        })
        .children(
          primitiveButton(h)
            .attrs({
              type: "button",
              "data-slot": "trace-collapsible-trigger",
              "aria-expanded": open ? "true" : "false"
            })
            .on("click", ReasoningMessage.Toggled({ open: !open }))
            .children(
              line,
              h.span
                .attrs({ "data-slot": "trace-chevron", "aria-hidden": "true" })
                .children(Icon(h, { name: "chevron-right", size: 14 }))
            ),
          h.div
            .attrs({
              "data-slot": "reasoning-panel",
              "data-open": open ? "true" : "false",
              "aria-hidden": open && hasBody ? undefined : "true",
              inert: open && hasBody ? undefined : ""
            })
            .children(
              h.div.attrs({ "data-slot": "reasoning-panel-clip" }).children(
                hasBody
                  ? h.div
                      .attrs({ "data-slot": "trace-collapsible-content-inner" })
                      .children(
                        MarkdownView(h, {
                          content: props.text,
                          streaming: running,
                          copyKey: "reasoning",
                          className: "oa-reasoning-prose"
                        })
                      )
                  : null
              )
            )
        )
    )
  }
})
