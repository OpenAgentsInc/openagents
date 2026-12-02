import type { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import type { UiSlot } from "../types.ts"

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
          .class(options.streaming ? "dk-shimmer-text" : "text-xs")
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

export const DesktopThinkingDisclosure = <Msg>(
  h: Html.H<Msg>,
  options: DesktopThinkingDisclosureOptions<Msg>
) =>
  h.div
    .class("dk-disclosure")
    .attrs({
      "data-open": options.open ? "true" : "false",
      "data-testid": `dk-thinking-${options.id}`
    })
    .children(
      h.button
        .class("dk-disclosure-trigger dk-focus-ring")
        .attrs({
          type: "button",
          "aria-expanded": options.open ? "true" : "false",
          "data-testid": `dk-thinking-toggle-${options.id}`
        })
        .on("click", () => options.onToggle())
        .children(
          h.span.class("inline-flex items-center gap-2").children(
            options.streaming
              ? DesktopWorkingMark(h, { label: options.summary, streaming: true })
              : h.span.class("inline-flex items-center gap-2").children(
                  Icon(h, { name: "brain", size: 14 }),
                  h.span(options.summary)
                )
          ),
          Icon(h, { name: options.open ? "chevron-down" : "chevron-right", size: 14 })
        ),
      h.div.class("dk-disclosure-body-wrap").children(
        h.div.class("dk-disclosure-body-inner").children(
          h.div.class("dk-thinking-body").children(options.content)
        )
      )
    )

export interface DesktopToolCallDisclosureOptions<Msg> {
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly status: "running" | "done" | "error"
  readonly durationMs?: number | undefined
  readonly inputJson: string
  readonly outputText?: string | undefined
  readonly open: boolean
  readonly onToggle: () => Msg
}

export const DesktopToolCallDisclosure = <Msg>(
  h: Html.H<Msg>,
  options: DesktopToolCallDisclosureOptions<Msg>
) => {
  const statusPillClass =
    options.status === "done"
      ? "dk-pill dk-pill-success"
      : options.status === "error"
        ? "dk-pill dk-pill-danger"
        : "dk-pill dk-pill-accent"

  const statusLabel =
    options.status === "done"
      ? options.durationMs !== undefined
        ? `${options.durationMs}ms`
        : "Done"
      : options.status === "error"
        ? "Error"
        : "Running"

  return h.div
    .class("dk-disclosure")
    .attrs({
      "data-open": options.open ? "true" : "false",
      "data-testid": `dk-tool-${options.id}`
    })
    .children(
      h.button
        .class("dk-disclosure-trigger dk-focus-ring")
        .attrs({
          type: "button",
          "aria-expanded": options.open ? "true" : "false",
          "data-testid": `dk-tool-toggle-${options.id}`
        })
        .on("click", () => options.onToggle())
        .children(
          h.span.class("inline-flex items-center gap-2 min-w-0").children(
            Icon(h, { name: "terminal", size: 13 }),
            h.span.class("font-mono font-medium").children(options.name),
            h.span.class("truncate opacity-75").children(options.summary)
          ),
          h.span.class("inline-flex items-center gap-2 shrink-0").children(
            h.span.class(statusPillClass).children(statusLabel),
            Icon(h, { name: options.open ? "chevron-down" : "chevron-right", size: 14 })
          )
        ),
      h.div.class("dk-disclosure-body-wrap").children(
        h.div.class("dk-disclosure-body-inner").children(
          h.div.class("dk-tool-io").children(
            h.div.class("dk-tool-io-label").children("Input"),
            h.pre.class("dk-tool-pre").children(options.inputJson),
            options.outputText !== undefined
              ? h.div.key(`tool-out-${options.id}`).class("flex flex-col gap-1.5").children(
                  h.div.class("dk-tool-io-label").children("Output"),
                  h.pre.class("dk-tool-pre").children(options.outputText)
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
  h.div.class("dk-user-row").attrs({ "data-testid": `dk-user-bubble-${options.id}` }).children(
    h.div.class("dk-user-bubble").children(
      options.attachmentLabel !== undefined
        ? h.div.key(`att-${options.id}`).class("mb-2").children(
            h.span.class("dk-pill").children(
              Icon(h, { name: "file-code", size: 11 }),
              h.span(options.attachmentLabel)
            )
          )
        : null,
      h.div(options.text)
    ),
    options.onEdit !== undefined
      ? h.div.key(`user-act-${options.id}`).class("dk-msg-actions").children(
          h.button
            .class("dk-msg-action-btn dk-focus-ring")
            .attrs({ type: "button", "data-testid": `dk-user-edit-${options.id}` })
            .on("click", () => options.onEdit!())
            .children(Icon(h, { name: "pencil", size: 12 }), h.span("Edit"))
        )
      : null
  )

export type DesktopFeedbackVote = "none" | "up" | "down"

export interface DesktopMessageActionsOptions<Msg> {
  readonly id: string
  readonly copied: boolean
  readonly vote: DesktopFeedbackVote
  readonly meta?: string | undefined
  readonly pinned?: boolean | undefined
  readonly onCopy: () => Msg
  readonly onRetry: () => Msg
  readonly onVote: (vote: DesktopFeedbackVote) => Msg
}

export const DesktopMessageActions = <Msg>(
  h: Html.H<Msg>,
  options: DesktopMessageActionsOptions<Msg>
) =>
  h.div
    .class("dk-msg-actions")
    .attrs({
      "data-pinned": options.pinned ? "true" : "false",
      "data-testid": `dk-msg-actions-${options.id}`
    })
    .children(
      h.button
        .class("dk-msg-action-btn dk-focus-ring")
        .attrs({
          type: "button",
          "data-active": options.copied ? "true" : "false",
          "data-testid": `dk-msg-copy-${options.id}`
        })
        .on("click", () => options.onCopy())
        .children(
          Icon(h, { name: options.copied ? "check" : "copy", size: 12 }),
          h.span(options.copied ? "Copied" : "Copy")
        ),
      h.button
        .class("dk-msg-action-btn dk-focus-ring")
        .attrs({ type: "button", "data-testid": `dk-msg-retry-${options.id}` })
        .on("click", () => options.onRetry())
        .children(Icon(h, { name: "refresh", size: 12 }), h.span("Retry")),
      h.button
        .class("dk-msg-action-btn dk-focus-ring")
        .attrs({
          type: "button",
          "aria-label": "Helpful response",
          "data-active": options.vote === "up" ? "true" : "false",
          "data-testid": `dk-msg-vote-up-${options.id}`
        })
        .on("click", () => options.onVote(options.vote === "up" ? "none" : "up"))
        .children(Icon(h, { name: "arrow-up", size: 12 })),
      h.button
        .class("dk-msg-action-btn dk-focus-ring")
        .attrs({
          type: "button",
          "aria-label": "Unhelpful response",
          "data-active": options.vote === "down" ? "true" : "false",
          "data-testid": `dk-msg-vote-down-${options.id}`
        })
        .on("click", () => options.onVote(options.vote === "down" ? "none" : "down"))
        .children(Icon(h, { name: "arrow-down", size: 12 })),
      options.meta !== undefined
        ? h.span.key(`meta-${options.id}`).class("ml-2 text-[11px] opacity-60").children(options.meta)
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
    .class("dk-assistant-turn")
    .attrs({ "data-testid": `dk-assistant-turn-${options.id}` })
    .children(
      ...options.children,
      options.actions !== undefined ? DesktopMessageActions(h, options.actions) : null
    )
