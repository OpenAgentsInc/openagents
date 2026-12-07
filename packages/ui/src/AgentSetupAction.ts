// Firm reason: 6 (Approved packages/ui @effect/ui component — minimal icon-centric AgentSetupAction handoff button, #14424).
import { Html } from "effect/ui/html"
import { Button } from "./Button.ts"
import { Icon } from "./Icon.ts"

export interface AgentSetupActionOptions<Msg> {
  readonly intentId: string
  readonly prompt: string
  readonly docsUrl?: string | undefined
  /** Crisp action label (default: "Agent setup", strictly <= 3 words). */
  readonly label?: string | undefined
  /** When true, renders icon-only with accessible aria-label + tooltip. */
  readonly iconOnly?: boolean | undefined
  readonly copied?: boolean | undefined
  readonly size?: "xs" | "sm" | "md" | undefined
  readonly onCopy?: Msg | (() => Msg | undefined) | undefined
  readonly onRunInAgentQ?: Msg | (() => Msg | undefined) | undefined
  readonly className?: string | undefined
}

/**
 * Minimal, sleek, icon-centric handoff action for Desktop, Web, and Mobile.
 * Replaces multi-paragraph setup prose with a 1-click prompt copy (and optional
 * direct Agent Q run button) pointing at `https://openagents.com/AGENTS.md`.
 */
export const AgentSetupAction = <Msg>(
  h: Html.H<Msg>,
  options: AgentSetupActionOptions<Msg>
) => {
  const baseLabel = (options.label ?? "Agent setup").trim() || "Agent setup"
  const activeLabel = options.copied ? "Copied" : baseLabel
  const size = options.size ?? "xs"

  const copyBtn = Button(h, {
    color: "secondary",
    variant: "outline",
    size,
    pill: true,
    uniform: Boolean(options.iconOnly),
    onClick: options.onCopy,
    attrs: {
      "data-testid": `agent-setup-copy-${options.intentId}`,
      "data-agent-setup-intent": options.intentId,
      "data-agent-setup-prompt": options.prompt,
      "data-agent-setup-docs": options.docsUrl,
      "data-copied": options.copied ? "true" : "false",
      "aria-label": options.copied ? "Copied" : `Copy ${baseLabel}`,
      title: options.copied ? "Copied" : baseLabel
    },
    children: [
      Icon(h, { name: options.copied ? "check" : "copy", size: 14 }),
      options.iconOnly ? null : h.span.children(activeLabel)
    ]
  })

  if (options.onRunInAgentQ === undefined) {
    return h.span
      .class(options.className ? `oa-agent-setup-action ${options.className}` : "oa-agent-setup-action")
      .attrs({ "data-testid": `agent-setup-action-${options.intentId}` })
      .children(copyBtn)
  }

  const runBtn = Button(h, {
    color: "secondary",
    variant: "ghost",
    size,
    pill: true,
    uniform: Boolean(options.iconOnly),
    onClick: options.onRunInAgentQ,
    attrs: {
      "data-testid": `agent-setup-run-${options.intentId}`,
      "aria-label": `Run ${baseLabel}`,
      title: "Run"
    },
    children: [
      Icon(h, { name: "terminal", size: 14 }),
      options.iconOnly ? null : h.span.children("Run")
    ]
  })

  return h.span
    .class(options.className ? `oa-agent-setup-action ${options.className}` : "oa-agent-setup-action")
    .attrs({ "data-testid": `agent-setup-action-${options.intentId}` })
    .children(copyBtn, runBtn)
}
