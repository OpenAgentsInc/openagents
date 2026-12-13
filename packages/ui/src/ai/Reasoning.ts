import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { MarkdownView } from "../Markdown.ts"
import {
  Trace,
  TraceCollapsible,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle
} from "./Trace.ts"

export const ReasoningProps = Schema.Struct({
  text: Schema.String,
  streaming: Schema.Boolean,
  durationSeconds: Schema.optional(Schema.Number),
  defaultOpen: Schema.optional(Schema.Boolean)
})
export type ReasoningProps = typeof ReasoningProps.Type

const ReasoningModel = Schema.Struct({
  userOpen: Schema.NullOr(Schema.Boolean)
})

const ReasoningMessage = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean }
})

export const formatReasoningTickerText = (raw: string): string =>
  raw.replace(/\s+/g, " ").trim()

/**
 * OpenAgents `Reasoning` disclosure:
 * Stays collapsed by default as soon as thinking tokens arrive, streaming the
 * latest reasoning inline on a single horizontal line to the right of "Thinking"
 * (pinned to the tail so older text scrolls left as new tokens arrive).
 * Clicking expands the full formatted Markdown reasoning trace along the Trace rail.
 */
export const Reasoning = Html.component({
  name: "Reasoning",
  props: ReasoningProps,
  model: ReasoningModel,
  message: ReasoningMessage
}).make({
  init: ($) => ({
    userOpen: $.props.defaultOpen !== undefined ? $.props.defaultOpen : null
  }),
  update: {
    Toggled: ($, { open }) => $.evolve({ userOpen: open })
  },
  view: (h, model) => {
    const props = h.props
    const running = props.streaming
    const open = model.userOpen !== null ? model.userOpen : (props.defaultOpen ?? false)
    const title = running ? "Thinking" : "Thought"
    const tickerText = formatReasoningTickerText(props.text)
    const showTicker = running && !open && tickerText.length > 0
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
        showTicker
          ? h.span
              .attrs({
                "data-slot": "reasoning-ticker",
                "data-testid": "ai-reasoning-ticker",
                "aria-hidden": "true"
              })
              .children(
                h.span
                  .attrs({ "data-slot": "reasoning-ticker-track" })
                  .children(tickerText)
              )
          : null,
        duration ? TraceDescription(h, duration) : null
      ]
    })

    if (tickerText.length === 0) {
      return Trace(h).children(line)
    }

    return Trace(h).children(
      TraceCollapsible(h, {
        open,
        onOpenChange: (next) => ReasoningMessage.Toggled({ open: next }),
        testId: "ai-reasoning",
        trigger: line,
        children: MarkdownView(h, {
          content: props.text,
          className: "oa-reasoning-prose"
        })
      })
    )
  }
})
