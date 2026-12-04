import type { Html } from "effect/ui/html"
import { resolveMessageActivity } from "@openagentsinc/shared/activity-fold.ts"
import {
  formatGoalVerificationSummary,
  type GoalVerificationReport
} from "@openagentsinc/shared/goal-verification.ts"
import {
  extractMessageMcpApps,
  extractMessageMcpElicitations
} from "@openagentsinc/shared/mcp-chat-extract.ts"
import { extractHtmlRenderBlocks } from "@openagentsinc/shared/preview.ts"
import { stripInternalCoordinatorPreamble } from "@openagentsinc/shared/project-chats.ts"
import {
  filterActivityItemsForMode,
  type ActivityLogDisplayMode
} from "@openagentsinc/shared/thread-hygiene.ts"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import { ActivityGroup } from "./ActivityGroup.ts"
import { UserMessageContextChips } from "./ContextChip.ts"
import { HtmlRenderFrame } from "./HtmlRenderFrame.ts"
import { MessageAttachmentGallery } from "./ImageAttachments.ts"
import { McpAppFrame } from "./McpAppFrame.ts"
import { McpElicitationCard, type McpElicitationResolvedState } from "./McpElicitationCard.ts"
import { Bubble, BubbleContent, Message, MessageContent, MessageCopyAction, MessageFooter, MessageInfoToggle, MessageLaneButton, WorkingRow } from "./Message.ts"
import { Badge } from "../Badge.ts"
import { Icon } from "../Icon.ts"
import {
  MarkdownView,
  renderHighlightedTextNodes
} from "../primitives/index.ts"

export interface McpElicitationDecisionPayload {
  readonly messageId: string
  readonly requestKey: string
  readonly mode: "form" | "url" | "oauth"
  readonly action: "accept" | "decline" | "cancel"
  readonly contentJson?: string | undefined
  readonly connectorId?: string | undefined
  readonly toolName?: string | undefined
  readonly requestState?: string | undefined
  readonly toolArgumentsJson?: string | undefined
}

export interface McpAppToolCallPayload {
  readonly messageId: string
  readonly appId: string
  readonly connectorId?: string | undefined
  readonly toolName: string
  readonly argumentsJson: string
}

export interface McpAppMessagePayload {
  readonly messageId: string
  readonly appId: string
  readonly text: string
}

export interface McpAppOpenLinkPayload {
  readonly messageId: string
  readonly appId: string
  readonly url: string
}

export interface MessageRowOptions<Msg> {
  readonly projectId?: string | null | undefined
  readonly running?: boolean | undefined
  readonly theme?: "dark" | "light" | undefined
  readonly prevUserText?: string | undefined
  readonly infoText?: string | undefined
  readonly verification?: GoalVerificationReport | undefined
  readonly phase?: string | null | undefined
  readonly phaseDetail?: string | null | undefined
  readonly speakingMessageId?: string | null | undefined
  readonly resolvedMcpElicitations?: Readonly<Record<string, McpElicitationResolvedState>> | undefined
  readonly submittingMcpElicitationKey?: string | null | undefined
  readonly mcpElicitationErrors?: Readonly<Record<string, string>> | undefined
  readonly activityLogMode?: ActivityLogDisplayMode | undefined
  readonly findOpen?: boolean | undefined
  readonly findQuery?: string | undefined
  readonly findCaseSensitive?: boolean | undefined
  readonly hasFindMatch?: boolean | undefined
  readonly isActiveFindMatch?: boolean | undefined
  readonly activeFindOccurrenceIndex?: number | null | undefined
  readonly showUserAuthor?: boolean | undefined
  readonly currentAccountId?: string | null | undefined
  readonly roomMode?: boolean | undefined
  readonly onForkFromMessage?:
    | ((args: { readonly messageId: string; readonly turn: number }) => Msg)
    | undefined
  readonly onEditPrompt?: ((text: string) => Msg) | undefined
  readonly onRetryPrompt?: ((text: string) => Msg) | undefined
  readonly onToggleSpeak?: ((args: { readonly messageId: string; readonly text: string }) => Msg) | undefined
  readonly onMcpElicitationDecision?: ((payload: McpElicitationDecisionPayload) => Msg) | undefined
  readonly onMcpAppToolCall?: ((payload: McpAppToolCallPayload) => Msg) | undefined
  readonly onMcpAppMessage?: ((payload: McpAppMessagePayload) => Msg) | undefined
  readonly onMcpAppOpenLink?: ((payload: McpAppOpenLinkPayload) => Msg) | undefined
}

const NORMAL_TURN_ENDINGS = new Set([
  "finished",
  "end_turn",
  "stop",
  "completed",
  "complete",
  "done",
  "normal"
])

export const formatAbnormalEndingLabel = (ending: string | null | undefined): string | null => {
  const normalized = ending?.trim().toLowerCase() ?? ""
  if (normalized.length === 0 || NORMAL_TURN_ENDINGS.has(normalized)) return null
  if (normalized === "stopped" || normalized === "interrupted") return null
  if (normalized === "max_tokens" || normalized === "length") return "Reached token limit"
  if (normalized === "cancelled" || normalized === "canceled") return "Cancelled"
  if (normalized === "error" || normalized === "failed") return "Ended with error"
  if (normalized === "timeout" || normalized === "timed_out") return "Timed out"
  if (normalized === "content_filter" || normalized === "refusal") return "Response filtered"
  return ending!.trim()
}

const makeElicitationStateKey = (messageId: string, requestKey: string): string =>
  `${messageId}:${requestKey}`

const buildMcpAppResourceFetchUrl = (
  projectId: string | null | undefined,
  connectorId: string | undefined,
  resourceUri: string
): string | undefined => {
  const pid = projectId?.trim() ?? ""
  const cid = connectorId?.trim() ?? ""
  const uri = resourceUri.trim()
  if (pid.length === 0 || cid.length === 0 || uri.length === 0) return undefined
  return `/api/projects/${encodeURIComponent(pid)}/mcp/resource?connectorId=${encodeURIComponent(cid)}&uri=${encodeURIComponent(uri)}`
}

/**
 * OpenAgents Desktop-aligned message row built with Effect UI AI primitives:
 * - User turn: right-aligned #141414 Bubble (16px radius, 10x14px pad, 80% max)
 *   + reserved 32px hover action lane underneath (Edit & resend + Copy).
 * - Assistant turn: unified chronological ActivityGroup tree interleaving
 *   inline thoughts, interim agent messages, file reads, edits/diffs, searches,
 *   and commands, followed by inline MCP Apps (`_meta.ui.resourceUri`),
 *   inline MCP Elicitation / OAuth sign-in cards (`input_required` / `auth_required`),
 *   unboxed 15/24 editorial Markdown, Desktop live WorkingRow while streaming,
 *   calm "Stopped" meta line when interrupted, and reserved 32px footer lane.
 */
const formatAuthorInitials = (name: string): string => {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0)
  if (parts.length === 0) return "?"
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase()
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase()
}

export const renderMessageRow = <Msg>(
  h: Html.H<Msg>,
  msg: ChatMessage,
  options?: MessageRowOptions<Msg>
) => {
  const isRunning = Boolean(options?.running)

  if (msg.role === "user") {
    const attachments = msg.attachments ?? []
    const hasAttachments = attachments.length > 0
    const contextChips = msg.contextChips ?? []
    const fileAttachments = msg.fileAttachments ?? []
    const hasRichContext = contextChips.length > 0 || fileAttachments.length > 0
    const displayUserText = stripInternalCoordinatorPreamble(msg.text)
    const hasText = displayUserText.trim().length > 0
    const activeHighlightQuery =
      options?.findOpen && options.findQuery && options.findQuery.trim().length > 0
        ? options.findQuery
        : ""
    const author = options?.showUserAuthor || options?.roomMode ? msg.author : undefined
    const isCurrentUser =
      author !== undefined &&
      typeof options?.currentAccountId === "string" &&
      options.currentAccountId.length > 0 &&
      options.currentAccountId === author.accountId

    if (options?.roomMode) {
      const senderName = author
        ? isCurrentUser
          ? `${author.name} (you)`
          : author.name
        : "You"
      const mentionParts = displayUserText.split(/(@[A-Za-z0-9._-]+)/g)
      return Message(h, {
        align: "start",
        attrs: {
          "data-role": "user",
          "data-room-mode": "true",
          "data-msg-id": msg.id,
          "data-find-match": options?.hasFindMatch ? "true" : undefined,
          "data-find-active-match": options?.isActiveFindMatch ? "true" : undefined
        }
      }).children(
        MessageContent(h).children(
          h.div.class("flex items-start gap-3").children(
            author?.avatarUrl
              ? h.img
                  .attrs({
                    src: author.avatarUrl,
                    alt: senderName,
                    "data-testid": "user-message-avatar"
                  })
                  .class("mt-0.5 h-6 w-6 shrink-0 rounded-full object-cover border border-default")
              : h.span
                  .attrs({
                    "aria-hidden": "true",
                    "data-testid": "user-message-avatar"
                  })
                  .class(
                    "mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-default bg-surface-elevated text-[10px] font-semibold tracking-tight text-primary"
                  )
                  .children(formatAuthorInitials(author?.name ?? "You")),
            h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
              h.div
                .attrs({
                  "data-testid": "user-message-author",
                  "data-author-id": author?.accountId
                })
                .class("flex items-center gap-2")
                .children(
                  h.span.class("oa-text-13 font-medium text-primary truncate").children(senderName)
                ),
              hasRichContext
                ? UserMessageContextChips(h, {
                    chips: contextChips,
                    fileAttachments
                  })
                : null,
              hasAttachments
                ? MessageAttachmentGallery(h, {
                    key: `att-${msg.id}`,
                    props: { attachments: [...attachments] }
                  })
                : null,
              hasText
                ? h.p
                    .class("oa-text-14 leading-relaxed text-primary/90 whitespace-pre-wrap")
                    .children(
                      ...(activeHighlightQuery.length > 0
                        ? renderHighlightedTextNodes(h, displayUserText, {
                            query: activeHighlightQuery,
                            caseSensitive: options?.findCaseSensitive,
                            activeOccurrenceIndex: options?.isActiveFindMatch
                              ? options?.activeFindOccurrenceIndex
                              : null
                          })
                        : mentionParts.map((part) =>
                            part.startsWith("@") && part.length > 1
                              ? h.span
                                  .class("font-medium text-primary underline decoration-dotted underline-offset-2")
                                  .children(part)
                              : part
                          ))
                    )
                : null,
              MessageFooter(h, { align: "start" }).children(
                h.div.class("flex items-center gap-0.5").children(
                  !isRunning && options?.onEditPrompt && hasText
                    ? MessageLaneButton(h, {
                        icon: "square-pen",
                        label: "Edit & resend",
                        title: "Edit & resend",
                        onClick: options.onEditPrompt(displayUserText)
                      })
                    : null,
                  hasText
                    ? MessageCopyAction(h, {
                        key: `copy-u-${msg.id}`,
                        text: displayUserText,
                        ariaLabel: "Copy message"
                      })
                    : null
                )
              )
            )
          )
        )
      )
    }
    return Message(h, {
      align: "end",
      attrs: {
        "data-role": "user",
        "data-msg-id": msg.id,
        "data-find-match": options?.hasFindMatch ? "true" : undefined,
        "data-find-active-match": options?.isActiveFindMatch ? "true" : undefined
      }
    }).children(
      MessageContent(h).children(
        author !== undefined
          ? h.div
              .attrs({
                "data-testid": "user-message-author",
                "data-author-id": author.accountId
              })
              .class("mb-1 flex items-center justify-end gap-1.5 px-1 text-[11px] font-medium text-secondary")
              .children(
                h.span
                  .class("truncate max-w-[200px]")
                  .children(isCurrentUser ? `${author.name} (you)` : author.name),
                author.avatarUrl
                  ? h.img
                      .attrs({
                        src: author.avatarUrl,
                        alt: author.name,
                        "data-testid": "user-message-avatar"
                      })
                      .class("h-5 w-5 shrink-0 rounded-full object-cover border border-default")
                  : h.span
                      .attrs({
                        "aria-hidden": "true",
                        "data-testid": "user-message-avatar"
                      })
                      .class(
                        "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-default bg-surface-secondary text-[9px] font-semibold tracking-tight text-primary"
                      )
                      .children(formatAuthorInitials(author.name))
              )
          : null,
        Bubble(h, { align: "end", variant: "muted" }).children(
          BubbleContent(h, {
            children: h.div.class("flex flex-col gap-2").children(
              hasRichContext
                ? UserMessageContextChips(h, {
                    chips: contextChips,
                    fileAttachments
                  })
                : null,
              hasAttachments
                ? MessageAttachmentGallery(h, {
                  key: `att-${msg.id}`,
                  props: { attachments: [...attachments] }
                })
                : null,
              hasText
                ? h.p
                    .class("whitespace-pre-wrap")
                    .children(
                      ...(activeHighlightQuery.length > 0
                        ? renderHighlightedTextNodes(h, displayUserText, {
                            query: activeHighlightQuery,
                            caseSensitive: options?.findCaseSensitive,
                            activeOccurrenceIndex: options?.isActiveFindMatch
                              ? options?.activeFindOccurrenceIndex
                              : null
                          })
                        : [displayUserText])
                    )
                : null
            )
          })
        ),
        MessageFooter(h, { align: "end" }).children(
          h.div.class("flex items-center gap-0.5").children(
            !isRunning && options?.onEditPrompt && hasText
              ? MessageLaneButton(h, {
                icon: "square-pen",
                label: "Edit & resend",
                title: "Edit & resend",
                onClick: options.onEditPrompt(displayUserText)
              })
              : null,
            hasText
              ? MessageCopyAction(h, {
                key: `copy-u-${msg.id}`,
                text: displayUserText,
                ariaLabel: "Copy message"
              })
              : null
          )
        )
      )
    )
  }

  const rawActivity = resolveMessageActivity(msg)
  const activityMode = options?.activityLogMode ?? "show_all"
  const activity = filterActivityItemsForMode(rawActivity, activityMode, {
    revealForFind: Boolean(options?.findOpen)
  })
  const hasActivity = activity.length > 0
  const mcpApps = extractMessageMcpApps(msg)
  const mcpElicitations = extractMessageMcpElicitations(msg)
  const hasMcpApps = mcpApps.length > 0
  const hasMcpElicitations = mcpElicitations.length > 0
  const extractedHtmlRenders = extractHtmlRenderBlocks(msg.text)
  const visibleProse = extractedHtmlRenders.textWithoutBlocks
  const inlineHtmlRenders = extractedHtmlRenders.renders
  const hasProse = visibleProse.length > 0
  const hasInlineRenders = inlineHtmlRenders.length > 0
  const hasText = hasProse || hasInlineRenders
  const hasRunningTool = rawActivity.some(
    (item) => item.running === true && (item.kind === "command" || item.kind === "view")
  )
  const hasStartedInference =
    rawActivity.length > 0 || hasText || msg.thinking.length > 0 || hasMcpApps || hasMcpElicitations
  const activePhase =
    typeof options?.phase === "string" && options.phase.trim().length > 0
      ? options.phase.trim()
      : undefined
  const activePhaseDetail =
    activePhase !== undefined &&
    typeof options?.phaseDetail === "string" &&
    options.phaseDetail.trim().length > 0
      ? options.phaseDetail.trim()
      : undefined
  // Truthful working status: show real pre-inference warmup/resume phases (cloning/syncing
  // repos, setup, waiting for model) before model reasoning starts; show "Thinking…" only once
  // reasoning/tool activity has begun, "Working…" while a tool is in flight, and "Responding…"
  // while streaming reply prose.
  const workingWord = activePhase
    ? activePhase
    : hasText
      ? "Responding…"
      : hasRunningTool
        ? "Working…"
        : hasStartedInference
          ? "Thinking…"
          : "Waiting for model…"
  const isStopped = !msg.streaming && msg.ending === "stopped"
  const isInterrupted = !msg.streaming && msg.ending === "interrupted"
  const abnormalEndingLabel = !msg.streaming ? formatAbnormalEndingLabel(msg.ending) : null
  const isOtherEnding = abnormalEndingLabel !== null
  const activeHighlightQuery =
    options?.findOpen && options.findQuery && options.findQuery.trim().length > 0
      ? options.findQuery
      : undefined
  const verification = options?.verification ?? msg.verification
  const effectiveInfoText =
    options?.infoText ??
    (verification !== undefined ? formatGoalVerificationSummary(verification) : undefined)
  const canRetry = !isRunning && Boolean(options?.onRetryPrompt && options.prevUserText)
  const showFooter =
    !msg.streaming &&
    (hasText ||
      hasActivity ||
      hasMcpApps ||
      hasMcpElicitations ||
      Boolean(effectiveInfoText) ||
      (canRetry && (isInterrupted || isStopped || isOtherEnding)))

  return Message(h, {
    align: "start",
    attrs: {
      "data-role": "assistant",
      "data-room-mode": options?.roomMode ? "true" : undefined,
      "data-msg-id": msg.id,
      "data-streaming": String(msg.streaming),
      "data-activity-mode": activityMode,
      "data-find-match": options?.hasFindMatch ? "true" : undefined,
      "data-find-active-match": options?.isActiveFindMatch ? "true" : undefined
    }
  }).children(
    MessageContent(h).children(
      options?.roomMode
        ? h.div
            .attrs({ "data-testid": "orchestrator-message-header" })
            .class("mb-1.5 flex items-center gap-2")
            .children(
              h.span
                .class(
                  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-default bg-surface-elevated text-primary"
                )
                .children(Icon(h, { name: "sparkles", size: 12 })),
              h.span.class("oa-text-13 font-medium text-primary").children("OpenAgents"),
              Badge(h, {
                color: "secondary",
                variant: "outline",
                size: "sm",
                children: "Orchestrator"
              })
            )
        : null,
      hasActivity
        ? ActivityGroup(h, {
          key: `act-${msg.id}`,
          props: {
            items: [...activity],
            streaming: msg.streaming,
            ...(msg.durationMs !== undefined ? { durationMs: msg.durationMs } : {})
          }
        })
        : null,

      hasMcpApps
        ? h.div
          .attrs({ "data-testid": `message-mcp-apps-${msg.id}` })
          .class("flex flex-col gap-2.5")
          .children(
            ...mcpApps.map((app, idx) => {
              const fetchUrl =
                app.html === undefined
                  ? buildMcpAppResourceFetchUrl(options?.projectId, app.connectorId, app.resourceUri)
                  : undefined
              return McpAppFrame(h, {
                key: `mcp-app-${msg.id}-${app.id}`,
                props: {
                  title: app.title,
                  resourceUri: app.resourceUri,
                  ...(app.serverName !== undefined ? { serverName: app.serverName } : {}),
                  ...(app.html !== undefined ? { html: app.html } : {}),
                  ...(fetchUrl !== undefined ? { fetchUrl } : {}),
                  ...(app.csp !== undefined ? { csp: app.csp } : {}),
                  ...(app.toolResultJson !== undefined ? { toolResultJson: app.toolResultJson } : {}),
                  ...(app.prefersBorder !== undefined ? { prefersBorder: app.prefersBorder } : {}),
                  ...(app.initialHeight !== undefined ? { initialHeight: app.initialHeight } : {}),
                  confirmToolCalls: true,
                  showHeader: true,
                  testId: `message-mcp-app-${msg.id}-${idx}`
                },
                onEmit: {
                  RequestedToolCall: ({ name, argumentsJson }) =>
                    options?.onMcpAppToolCall?.({
                      messageId: msg.id,
                      appId: app.id,
                      ...(app.connectorId !== undefined ? { connectorId: app.connectorId } : {}),
                      toolName: name,
                      argumentsJson
                    }),
                  SentAppMessage: ({ text }) =>
                    options?.onMcpAppMessage?.({
                      messageId: msg.id,
                      appId: app.id,
                      text
                    }),
                  RequestedOpenLink: ({ url }) =>
                    options?.onMcpAppOpenLink?.({
                      messageId: msg.id,
                      appId: app.id,
                      url
                    })
                }
              })
            })
          )
        : null,

      hasMcpElicitations
        ? h.div
          .attrs({ "data-testid": `message-mcp-elicitations-${msg.id}` })
          .class("flex flex-col gap-2.5")
          .children(
            ...mcpElicitations.map((elicit) => {
              const stateKey = makeElicitationStateKey(msg.id, elicit.requestKey)
              const resolvedState = options?.resolvedMcpElicitations?.[stateKey]
              const isSubmitting = options?.submittingMcpElicitationKey === stateKey
              const cardError = options?.mcpElicitationErrors?.[stateKey]
              return McpElicitationCard(h, {
                key: `mcp-elicit-${msg.id}-${elicit.requestKey}`,
                props: {
                  requestKey: elicit.requestKey,
                  mode: elicit.mode,
                  message: elicit.message,
                  ...(elicit.title !== undefined ? { title: elicit.title } : {}),
                  ...(elicit.serverName !== undefined ? { serverName: elicit.serverName } : {}),
                  ...(elicit.fields !== undefined ? { fields: [...elicit.fields] } : {}),
                  ...(elicit.url !== undefined ? { url: elicit.url } : {}),
                  ...(elicit.elicitationId !== undefined ? { elicitationId: elicit.elicitationId } : {}),
                  ...(elicit.scopes !== undefined ? { scopes: [...elicit.scopes] } : {}),
                  ...(isSubmitting ? { submitting: true } : {}),
                  ...(resolvedState !== undefined ? { resolvedState } : {}),
                  ...(cardError !== undefined ? { error: cardError } : {}),
                  testId: `message-mcp-elicit-${msg.id}-${elicit.requestKey}`
                },
                onEmit: {
                  Accepted: ({ requestKey, contentJson }) =>
                    options?.onMcpElicitationDecision?.({
                      messageId: msg.id,
                      requestKey,
                      mode: elicit.mode,
                      action: "accept",
                      contentJson,
                      ...(elicit.connectorId !== undefined ? { connectorId: elicit.connectorId } : {}),
                      ...(elicit.toolName !== undefined ? { toolName: elicit.toolName } : {}),
                      ...(elicit.requestState !== undefined ? { requestState: elicit.requestState } : {}),
                      ...(elicit.toolArgumentsJson !== undefined
                        ? { toolArgumentsJson: elicit.toolArgumentsJson }
                        : {})
                    }),
                  Declined: ({ requestKey }) =>
                    options?.onMcpElicitationDecision?.({
                      messageId: msg.id,
                      requestKey,
                      mode: elicit.mode,
                      action: "decline",
                      ...(elicit.connectorId !== undefined ? { connectorId: elicit.connectorId } : {}),
                      ...(elicit.toolName !== undefined ? { toolName: elicit.toolName } : {}),
                      ...(elicit.requestState !== undefined ? { requestState: elicit.requestState } : {}),
                      ...(elicit.toolArgumentsJson !== undefined
                        ? { toolArgumentsJson: elicit.toolArgumentsJson }
                        : {})
                    }),
                  Cancelled: ({ requestKey }) =>
                    options?.onMcpElicitationDecision?.({
                      messageId: msg.id,
                      requestKey,
                      mode: elicit.mode,
                      action: "cancel",
                      ...(elicit.connectorId !== undefined ? { connectorId: elicit.connectorId } : {}),
                      ...(elicit.toolName !== undefined ? { toolName: elicit.toolName } : {}),
                      ...(elicit.requestState !== undefined ? { requestState: elicit.requestState } : {}),
                      ...(elicit.toolArgumentsJson !== undefined
                        ? { toolArgumentsJson: elicit.toolArgumentsJson }
                        : {})
                    })
                }
              })
            })
          )
        : null,

      hasProse
        ? h.div
            .attrs({ "data-assistant-citation-source": msg.id })
            .children(
              MarkdownView(h, {
                content: visibleProse,
                className: "oa-ai-prose",
                ...(activeHighlightQuery !== undefined
                  ? {
                      highlightQuery: activeHighlightQuery,
                      highlightCaseSensitive: options?.findCaseSensitive,
                      activeHighlightIndex: options?.isActiveFindMatch
                        ? options?.activeFindOccurrenceIndex
                        : null
                    }
                  : {})
              })
            )
        : null,

      ...inlineHtmlRenders.map((artifact) =>
        HtmlRenderFrame(h, {
          key: `hr-${msg.id}-${artifact.id}`,
          props: {
            artifact,
            ...(options?.theme !== undefined ? { theme: options.theme } : {})
          }
        })
      ),

      msg.streaming
        ? WorkingRow(h, {
          label: workingWord,
          detail: activePhaseDetail
        })
        : null,

      isStopped
        ? h.div.class("oa-text-12 text-tertiary").children("Stopped")
        : null,

      isInterrupted
        ? h.div
          .attrs({ "data-testid": "turn-interrupted-notice", role: "status" })
          .class("rounded-lg border border-subtle bg-surface-secondary px-3 py-2 oa-text-12 text-secondary")
          .children("Turn interrupted before finishing — sandbox restarted or disconnected.")
        : null,

      abnormalEndingLabel !== null
        ? h.div
            .attrs({ "data-testid": "turn-ending-notice", role: "status" })
            .class("oa-text-12 text-tertiary")
            .children(abnormalEndingLabel)
        : null,

      showFooter
        ? MessageFooter(h, { align: "start", alwaysVisible: true }).children(
          h.div.class("flex min-w-0 items-center gap-0.5").children(
            hasText
              ? MessageCopyAction(h, {
                key: `copy-${msg.id}`,
                text: msg.text,
                ariaLabel: "Copy response"
              })
              : null,
            hasText && options?.onToggleSpeak
              ? MessageLaneButton(h, {
                icon: options.speakingMessageId === msg.id ? "volume-x" : "volume-2",
                label: options.speakingMessageId === msg.id ? "Stop reading aloud" : "Read aloud",
                title: options.speakingMessageId === msg.id ? "Stop speaking" : "Read aloud",
                active: options.speakingMessageId === msg.id,
                testId: `message-speak-${msg.id}`,
                onClick: options.onToggleSpeak({ messageId: msg.id, text: msg.text })
              })
              : null,
            effectiveInfoText
              ? MessageInfoToggle(h, {
                key: `info-${msg.id}`,
                props: {
                  infoText: effectiveInfoText,
                  ...(verification !== undefined ? { verification } : {})
                }
              })
              : null
          ),
          h.div.class("flex shrink-0 items-center gap-0.5").children(
            !isRunning && options?.onForkFromMessage
              ? MessageLaneButton(h, {
                icon: "git-fork",
                label: "Fork from here",
                title: "Fork conversation from this message",
                testId: `message-fork-${msg.id}`,
                onClick: options.onForkFromMessage({ messageId: msg.id, turn: msg.turn })
              })
              : null,
            canRetry && options?.onRetryPrompt && options.prevUserText
              ? MessageLaneButton(h, {
                icon: "rotate-ccw",
                label: isInterrupted ? "Continue / Retry" : "Retry",
                title: isInterrupted ? "Retry interrupted turn" : "Retry turn",
                onClick: options.onRetryPrompt(options.prevUserText)
              })
              : null
          )
        )
        : null
    )
  )
}
