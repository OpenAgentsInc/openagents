import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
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

/**
 * shadcn AI Elements `Reasoning` (Base):
 * Opens with a subtle shimmer line ("Thinking") while streaming and auto-collapses
 * to a compact "Thought" line once finished, unless the user explicitly toggled it.
 * Renders reasoning as clean formatted Markdown along the 1px vertical Trace rail.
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
    const open = model.userOpen !== null ? model.userOpen : running
    const title = running ? "Thinking" : "Thought"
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

    if (props.text.trim().length === 0) {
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
