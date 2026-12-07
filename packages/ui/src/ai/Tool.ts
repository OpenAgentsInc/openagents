import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { ToolCallEntry } from "@openagentsinc/shared/wire.ts"
import { Badge } from "../Badge.ts"
import { CopyButton } from "../Button.ts"
import {
  TraceCollapsible,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle
} from "./Trace.ts"

export const TerminalBlock = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly keyPrefix: string
    readonly command?: string | undefined
    readonly output: string
    readonly exit?: number | null | undefined
    readonly timedOut?: boolean | undefined
    readonly destructive?: boolean | undefined
  }
) => {
  const nonZero =
    (options.exit !== undefined && options.exit !== null && options.exit !== 0) ||
    Boolean(options.timedOut)
  const variant = options.destructive
    ? "destructive"
    : nonZero
      ? "notice"
      : "default"
  return h.div
    .attrs({
      "data-slot": "terminal-block",
      "data-variant": variant
    })
    .children(
      options.command
        ? h.div.attrs({ "data-slot": "terminal-header" }).children(
          h.span.class("truncate").children(`$ ${options.command}`),
          h.div.class("flex shrink-0 items-center gap-1.5").children(
            nonZero
              ? Badge(h, {
                color: options.timedOut ? "warning" : "secondary",
                variant: "soft",
                size: "sm",
                className: "tabular-nums",
                children: options.timedOut ? "timeout" : `exit ${options.exit ?? "?"}`
              })
              : null,
            CopyButton(h, {
              key: `${options.keyPrefix}-copy`,
              props: {
                copyValue: options.output || options.command,
                size: "2xs",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                ariaLabel: "Copy output"
              }
            })
          )
        )
        : null,
      h.pre
        .attrs({ "data-slot": "terminal-body" })
        .children(options.output.length > 0 ? options.output : "(no output)")
    )
}

export const ToolStepProps = Schema.Struct({
  tool: ToolCallEntry,
  defaultOpen: Schema.optional(Schema.Boolean)
})
export type ToolStepProps = typeof ToolStepProps.Type

const ToolStepModel = Schema.Struct({
  open: Schema.Boolean
})

const ToolStepMessage = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean }
})

const formatToolLabel = (
  tool: ToolCallEntry
): { title: string; detail?: string | undefined; status: "warning" | undefined } => {
  if (tool.kind === "view") {
    return {
      title: tool.found ? `Read ${tool.path}` : `Checked ${tool.path}`,
      detail: tool.found ? undefined : "not found",
      status: undefined
    }
  }
  const nonZero = tool.timedOut || (tool.exit !== null && tool.exit !== 0)
  const compactCmd = tool.command.length > 84 ? `${tool.command.slice(0, 81)}…` : tool.command
  return {
    title: `Ran ${compactCmd}`,
    detail: tool.timedOut ? "timeout" : nonZero ? `exit ${tool.exit ?? "?"}` : undefined,
    status: tool.timedOut ? "warning" : undefined
  }
}

/**
 * shadcn AI Elements `Tool` (Base):
 * Renders a single agent tool call as a quiet `Trace` line with an optional
 * expandable `TerminalBlock` output rail. Routine non-zero shell exit codes
 * remain calm and non-alarming (muted exit badge, readable neutral output).
 */
export const ToolStep = Html.component({
  name: "ToolStep",
  props: ToolStepProps,
  model: ToolStepModel,
  message: ToolStepMessage
}).make({
  init: ($) => ({
    open: $.props.defaultOpen ?? false
  }),
  update: {
    Toggled: ($, { open }) => $.evolve({ open })
  },
  view: (h, model) => {
    const tool = h.props.tool
    const { title, detail, status } = formatToolLabel(tool)
    const iconName = tool.kind === "view" ? "file-text" : "terminal"

    const line = TraceLine(h, {
      status,
      children: [
        TraceIcon(h, { name: iconName, size: 14 }),
        TraceTitle(h, title),
        detail ? TraceDescription(h, detail) : null
      ]
    })

    if (tool.output.length === 0) {
      return line
    }

    return TraceCollapsible(h, {
      open: model.open,
      onOpenChange: (open) => ToolStepMessage.Toggled({ open }),
      testId: `ai-tool-${tool.id}`,
      trigger: line,
      children: TerminalBlock(h, {
        keyPrefix: `term-${tool.id}`,
        command: tool.kind === "command" ? tool.command : undefined,
        output: tool.output,
        exit: tool.exit,
        timedOut: tool.timedOut
      })
    })
  }
})
