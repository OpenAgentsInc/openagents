import type { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import type { UiSlot } from "../types.ts"
import { DesktopDiffIndicator } from "./DesktopPrimitives.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"

export interface DesktopWorkingMarkOptions {
  readonly label?: string | undefined
  readonly streaming?: boolean | undefined
}

export const DesktopWorkingMark = <Msg>(
  h: Html.H<Msg>,
  options: DesktopWorkingMarkOptions = {}
) =>
  h.span.class("inline-flex items-center gap-2").children(
    h.span.class("dk-working-mark").attrs({ "aria-hidden": "true" }),
    options.label !== undefined
      ? h.span
          .key("working-label")
          .class(options.streaming ? "dk-shimmer-text" : "text-xs opacity-75")
          .children(options.label)
      : null
  )

export interface DesktopThinkingDisclosureOptions<Msg> {
  readonly id: string
  readonly summary: string
  readonly content: string
  readonly open: boolean
  readonly streaming?: boolean | undefined
  readonly onToggle: () => Msg
}

/** Exact borderless `[data-cds=TurnStatusStep]` reasoning row with `0fr -> 1fr` CSS grid expand */
export const DesktopThinkingDisclosure = <Msg>(
  h: Html.H<Msg>,
  options: DesktopThinkingDisclosureOptions<Msg>
) => {
  const tickerText = options.content.replace(/\s+/g, " ").trim()
  const showTicker = options.streaming === true && !options.open && tickerText.length > 0
  return h.div
    .class("dk-turn-step")
    .attrs({
      "data-open": options.open ? "true" : "false",
      "data-testid": `dk-thinking-${options.id}`
    })
    .children(
      primitiveButton(h)
        .class("dk-turn-step-trigger dk-focus-ring")
        .attrs({
          type: "button",
          "aria-expanded": options.open ? "true" : "false",
          "data-testid": `dk-thinking-toggle-${options.id}`
        })
        .on("click", () => options.onToggle())
        .children(
          options.streaming
            ? DesktopWorkingMark(h, { label: options.summary, streaming: true })
            : h.span.class("inline-flex items-center gap-2").children(
                Icon(h, { name: "brain", size: 14 }),
                h.span(options.summary)
              ),
          showTicker
            ? h.span
                .attrs({
                  "data-slot": "reasoning-ticker",
                  "aria-hidden": "true"
                })
                .children(
                  h.span
                    .attrs({ "data-slot": "reasoning-ticker-track" })
                    .children(tickerText)
                )
            : null,
          Icon(h, { name: options.open ? "chevron-down" : "chevron-right", size: 14 })
        ),
      h.div.class("dk-turn-step-body-wrap").children(
        h.div.class("dk-turn-step-body-inner").children(
          h.div.class("dk-turn-step-panel").children(options.content)
        )
      )
    )
}

export interface DesktopToolCallDisclosureOptions<Msg> {
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly status: "running" | "done" | "error"
  readonly durationMs?: number | undefined
  readonly diffAdded?: number | undefined
  readonly diffRemoved?: number | undefined
  readonly inputJson: string
  readonly outputText?: string | undefined
  readonly open: boolean
  readonly onToggle: () => Msg
}

export const DesktopToolCallDisclosure = <Msg>(
  h: Html.H<Msg>,
  options: DesktopToolCallDisclosureOptions<Msg>
) => {
  const statusClass =
    options.status === "done"
      ? "dk-badge dk-badge--success"
      : options.status === "error"
        ? "dk-badge dk-badge--danger"
        : "dk-badge dk-badge--accent"

  const statusLabel =
    options.status === "done"
      ? options.durationMs !== undefined
        ? `${options.durationMs}ms`
        : "Done"
      : options.status === "error"
        ? "Error"
        : "Running"

  return h.div
    .class("dk-turn-step")
    .attrs({
      "data-open": options.open ? "true" : "false",
      "data-testid": `dk-tool-${options.id}`
    })
    .children(
      primitiveButton(h)
        .class("dk-turn-step-trigger dk-focus-ring")
        .attrs({
          type: "button",
          "aria-expanded": options.open ? "true" : "false",
          "data-testid": `dk-tool-toggle-${options.id}`
        })
        .on("click", () => options.onToggle())
        .children(
          h.span.class("inline-flex items-center gap-2 min-w-0").children(
            Icon(h, { name: "terminal", size: 14 }),
            h.span.class("font-mono font-medium").children(options.name),
            h.span.class("truncate opacity-70").children(options.summary)
          ),
          h.span.class("inline-flex items-center gap-2 shrink-0").children(
            options.diffAdded !== undefined && options.diffRemoved !== undefined
              ? DesktopDiffIndicator(h, options.diffAdded, options.diffRemoved)
              : null,
            h.span.class(statusClass).children(statusLabel),
            Icon(h, { name: options.open ? "chevron-down" : "chevron-right", size: 14 })
          )
        ),
      h.div.class("dk-turn-step-body-wrap").children(
        h.div.class("dk-turn-step-body-inner").children(
          h.div.class("dk-turn-step-panel flex flex-col gap-2").children(
            h.div.class("dk-code-block").children(
              h.div.class("dk-code-block-header").children(h.span("input"), h.span("json")),
              h.pre.children(options.inputJson)
            ),
            options.outputText !== undefined
              ? h.div.key(`tool-out-${options.id}`).class("dk-code-block").children(
                  h.div.class("dk-code-block-header").children(h.span("output"), h.span("text")),
                  h.pre.children(options.outputText)
                )
              : null
          )
        )
      )
    )
}

export interface DesktopUserBubbleOptions<Msg> {
  readonly id: string
  readonly text: string
  readonly attachmentLabel?: string | undefined
  readonly onEdit?: (() => Msg) | undefined
}

export const DesktopUserBubble = <Msg>(
  h: Html.H<Msg>,
  options: DesktopUserBubbleOptions<Msg>
) =>
  h.div
    .class("dk-message-row dk-user-message-wrap")
    .attrs({ "data-testid": `dk-user-bubble-${options.id}` })
    .children(
      h.div.class("dk-user-message").children(
        options.attachmentLabel !== undefined
          ? h.div.key(`att-${options.id}`).class("mb-2").children(
              h.span.class("dk-attachment-chip").children(
                Icon(h, { name: "file-code", size: 14 }),
                h.span(options.attachmentLabel)
              )
            )
          : null,
        h.div(options.text)
      ),
      options.onEdit !== undefined
        ? h.div.key(`user-act-${options.id}`).class("dk-msg-actions").children(
            primitiveButton(h)
              .class("dk-msg-action-btn dk-focus-ring")
              .attrs({ type: "button", "data-testid": `dk-user-edit-${options.id}` })
              .on("click", () => options.onEdit!())
              .children(Icon(h, { name: "pencil", size: 14 }), h.span("Edit"))
          )
        : null
    )

export type DesktopFeedbackVote = "none" | "up" | "down"

export interface DesktopMessageActionsOptions<Msg> {
  readonly id: string
  readonly copied: boolean
  readonly vote: DesktopFeedbackVote
  readonly meta?: string | undefined
  readonly alwaysVisible?: boolean | undefined
  readonly onCopy: () => Msg
  readonly onRetry: () => Msg
  readonly onVote: (vote: DesktopFeedbackVote) => Msg
}

/** Exact `[data-cds=MessageActions]` asymmetric hover reveal (`100ms` delay in, `60ms` crisp exit) */
export const DesktopMessageActions = <Msg>(
  h: Html.H<Msg>,
  options: DesktopMessageActionsOptions<Msg>
) =>
  h.div
    .class("dk-msg-actions")
    .attrs({
      "data-always-visible": options.alwaysVisible ? "true" : "false",
      "data-testid": `dk-msg-actions-${options.id}`
    })
    .children(
      primitiveButton(h)
        .class("dk-msg-action-btn dk-focus-ring")
        .attrs({
          type: "button",
          "data-active": options.copied ? "true" : "false",
          "data-testid": `dk-msg-copy-${options.id}`
        })
        .on("click", () => options.onCopy())
        .children(
          Icon(h, { name: options.copied ? "check" : "copy", size: 14 }),
          h.span(options.copied ? "Copied" : "Copy")
        ),
      primitiveButton(h)
        .class("dk-msg-action-btn dk-focus-ring")
        .attrs({ type: "button", "data-testid": `dk-msg-retry-${options.id}` })
        .on("click", () => options.onRetry())
        .children(Icon(h, { name: "refresh", size: 14 }), h.span("Retry")),
      primitiveButton(h)
        .class("dk-msg-action-btn dk-focus-ring")
        .attrs({
          type: "button",
          "aria-label": "Helpful response",
          "data-active": options.vote === "up" ? "true" : "false",
          "data-reveal-on-hover": "true",
          "data-testid": `dk-msg-vote-up-${options.id}`
        })
        .on("click", () => options.onVote(options.vote === "up" ? "none" : "up"))
        .children(Icon(h, { name: "arrow-up", size: 14 })),
      primitiveButton(h)
        .class("dk-msg-action-btn dk-focus-ring")
        .attrs({
          type: "button",
          "aria-label": "Unhelpful response",
          "data-active": options.vote === "down" ? "true" : "false",
          "data-reveal-on-hover": "true",
          "data-testid": `dk-msg-vote-down-${options.id}`
        })
        .on("click", () => options.onVote(options.vote === "down" ? "none" : "down"))
        .children(Icon(h, { name: "arrow-down", size: 14 })),
      options.meta !== undefined
        ? h.span
            .key(`meta-${options.id}`)
            .class("ml-2 text-xs opacity-60")
            .attrs({ "data-reveal-on-hover": "true" })
            .children(options.meta)
        : null
    )

export interface DesktopAssistantTurnOptions<Msg> {
  readonly id: string
  readonly children: ReadonlyArray<UiSlot<Msg> | null>
  readonly actions?: DesktopMessageActionsOptions<Msg> | undefined
}

export const DesktopAssistantTurn = <Msg>(
  h: Html.H<Msg>,
  options: DesktopAssistantTurnOptions<Msg>
) =>
  h.article
    .class("dk-message-row dk-assistant-message")
    .attrs({ "data-testid": `dk-assistant-turn-${options.id}` })
    .children(
      ...options.children,
      options.actions !== undefined ? DesktopMessageActions(h, options.actions) : null
    )
