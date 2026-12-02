import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { ToolCallEntry } from "@openagentsinc/shared/wire.ts"
import {
  Trace,
  TraceCollapsible,
  TraceDescription,
  TraceLine,
  TraceStatusIcon,
  TraceTitle
} from "./Trace.ts"
import { ToolStep } from "./Tool.ts"

export const ChainOfThoughtProps = Schema.Struct({
  tools: Schema.Array(ToolCallEntry),
  streaming: Schema.Boolean,
  answering: Schema.Boolean,
  defaultOpen: Schema.optional(Schema.Boolean)
})
export type ChainOfThoughtProps = typeof ChainOfThoughtProps.Type

const ChainOfThoughtModel = Schema.Struct({
  userOpen: Schema.NullOr(Schema.Boolean)
})

const ChainOfThoughtMessage = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean }
})

/**
 * shadcn AI Elements `Chain of Thought` (Base):
 * Summarizes multi-step tool execution ("Working" while active, "Completed N steps"
 * once finished) and expands along a clean vertical Trace rail into individual ToolStep rows.
 * For a single tool call, renders the ToolStep directly in Trace without extra nesting.
 */
export const ChainOfThought = Html.component({
  name: "ChainOfThought",
  props: ChainOfThoughtProps,
  model: ChainOfThoughtModel,
  message: ChainOfThoughtMessage
}).make({
  init: ($) => ({
    userOpen: $.props.defaultOpen !== undefined ? $.props.defaultOpen : null
  }),
  update: {
    Toggled: ($, { open }) => $.evolve({ userOpen: open })
  },
  view: (h, model) => {
    const props = h.props
    if (props.tools.length === 0) return h.div.class("hidden")

    if (props.tools.length === 1) {
      const only = props.tools[0]!
      return Trace(h, { testId: "ai-chain-of-thought" }).children(
        ToolStep(h, {
          key: `cot-step-${only.id}`,
          props: { tool: only }
        })
      )
    }

    const running = props.streaming && !props.answering
    const nonZeroCount = props.tools.filter(
      (t) => t.timedOut || (t.exit !== null && t.exit !== 0) || (t.kind === "view" && !t.found)
    ).length
    const status = running ? "running" : undefined
    const open = model.userOpen !== null ? model.userOpen : running

    const summary = running
      ? `Working (${props.tools.length} steps)`
      : `Completed ${props.tools.length} steps`
    const detail = !running
      ? nonZeroCount > 0
        ? `${nonZeroCount} non-zero`
        : `${props.tools.length}`
      : null

    return Trace(h, { testId: "ai-chain-of-thought" }).children(
      TraceCollapsible(h, {
        open,
        onOpenChange: (next) => ChainOfThoughtMessage.Toggled({ open: next }),
        trigger: TraceLine(h, {
          status,
          children: [
            TraceStatusIcon(h, status),
            TraceTitle(h, summary),
            detail ? TraceDescription(h, detail) : null
          ]
        }),
        children: Trace(h).children(
          ...props.tools.map((tool) =>
            ToolStep(h, {
              key: `cot-step-${tool.id}`,
              props: { tool }
            })
          )
        )
      })
    )
  }
})
