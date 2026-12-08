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
import { extractMessageConnectorActions } from "@openagentsinc/shared/connector-chat-extract.ts"
import { extractChatControlCards } from "@openagentsinc/shared/chat-control-tools.ts"
import { extractHtmlRenderBlocks } from "@openagentsinc/shared/preview.ts"
import { stripInternalCoordinatorPreamble } from "@openagentsinc/shared/project-chats.ts"
import {
  filterActivityItemsForMode,
  type ActivityLogDisplayMode
} from "@openagentsinc/shared/thread-hygiene.ts"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import { ActionCard } from "./ActionCard.ts"
import { ActivityGroup } from "./ActivityGroup.ts"
import { ConnectorActionCard } from "./ConnectorActionCard.ts"
import { SettingConfirmCard } from "./SettingConfirmCard.ts"
import { UserMessageContextChips } from "./ContextChip.ts"
import { HtmlRenderFrame } from "./HtmlRenderFrame.ts"
import { MessageAttachmentGallery } from "./ImageAttachments.ts"
import { McpAppFrame } from "./McpAppFrame.ts"
import { McpElicitationCard, type McpElicitationResolvedState } from "./McpElicitationCard.ts"
import {
  Message,
  MessageActions,
  MessageContent,
  MessageCopyAction,
  MessageError,
  MessageFooter,
  MessageInfoToggle,
  MessageLaneButton,
  WorkingRow
} from "./Message.ts"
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
  readonly onSelectSubagent?: ((id: string) => Msg) | undefined
  readonly onStopSubagent?: ((id: string) => Msg) | undefined
  readonly onUndoSettingChange?:
    | ((args: {
        readonly messageId: string
        readonly id: string
        readonly key: string
        readonly setting: string
        readonly previousValue: string
        readonly previousRaw?: unknown
      }) => Msg)
    | undefined
  readonly onTriggerActionCard?:
    | ((args: {
        readonly messageId: string
        readonly id: string
        readonly kind: string
        readonly actionId: string
        readonly href: string | null
        readonly provider: string | null
      }) => Msg)
    | undefined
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
 * One message in a thread.
 * - User turn: plain text at the left edge in primary ink. In a shared thread
 *   the author's name comes first in muted ink.
 * - Assistant turn: the turn's steps as an execution rail, then inline MCP
 *   apps and sign-in cards, then the reply in body ink.
 * - Copy, retry, fork and the rest sit behind one `···`.
 * - An interrupted turn shows a coral ring, one line and Retry.
 */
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

    const senderName = author
      ? isCurrentUser
        ? `${author.name} (you)`
        : author.name
      : options?.roomMode
        ? "You"
        : undefined
    const mentionParts = options?.roomMode
      ? displayUserText.split(/(@[A-Za-z0-9._-]+)/g)
      : [displayUserText]
    const userActions = [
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
    ]
    // One form for every thread: plain text at the left edge. In a shared
    // thread the author's name stacks cleanly above the text in muted micro ink.
    return Message(h, {
      align: "start",
      attrs: {
        "data-role": "user",
        "data-room-mode": options?.roomMode ? "true" : undefined,
        "data-msg-id": msg.id,
        "data-find-match": options?.hasFindMatch ? "true" : undefined,
        "data-find-active-match": options?.isActiveFindMatch ? "true" : undefined
      }
    }).children(
      MessageContent(h).children(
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
        hasText || senderName !== undefined
          ? h.div.attrs({ "data-slot": "message-user-body" }).children(
              senderName !== undefined
                ? h.div
                    .attrs({
                      "data-slot": "message-author",
                      "data-testid": "user-message-author",
                      "data-author-id": author?.accountId
                    })
                    .children(senderName)
                : null,
              hasText
                ? h.p.attrs({ "data-slot": "message-text" }).children(
                    ...(activeHighlightQuery.length > 0
                      ? renderHighlightedTextNodes(h, displayUserText, {
                          query: activeHighlightQuery,
                          caseSensitive: options?.findCaseSensitive,
                          activeOccurrenceIndex: options?.isActiveFindMatch
                            ? options?.activeFindOccurrenceIndex
                            : null
                        })
                      : mentionParts.map((part) =>
                          options?.roomMode && part.startsWith("@") && part.length > 1
                            ? h.span.attrs({ "data-slot": "message-mention" }).children(part)
                            : part
                        ))
                  )
                : null
            )
          : null,
        userActions.some((action) => action !== null)
          ? MessageFooter(h, { align: "start" }).children(
              MessageActions(h, { children: userActions })
            )
          : null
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
  const extractedConnectorActions = extractMessageConnectorActions(msg, {
    projectId: options?.projectId
  })
  const connectorActions = extractedConnectorActions.actions
  const hasMcpApps = mcpApps.length > 0
  const hasMcpElicitations = mcpElicitations.length > 0
  const hasConnectorActions = connectorActions.length > 0
  const extractedControlCards = extractChatControlCards(extractedConnectorActions.textWithoutBlocks)
  const settingChanges = extractedControlCards.settingChanges
  const actionCards = extractedControlCards.actionCards
  const hasSettingChanges = settingChanges.length > 0
  const hasActionCards = actionCards.length > 0
  const extractedHtmlRenders = extractHtmlRenderBlocks(extractedControlCards.textWithoutBlocks)
  const visibleProse = extractedHtmlRenders.textWithoutBlocks
  const inlineHtmlRenders = extractedHtmlRenders.renders
  const hasProse = visibleProse.length > 0
  const hasInlineRenders = inlineHtmlRenders.length > 0
  const hasText = hasProse || hasInlineRenders
  const hasRunningTool = rawActivity.some(
    (item) => item.running === true && (item.kind === "command" || item.kind === "view")
  )
  const hasStartedInference =
    rawActivity.length > 0 ||
    hasText ||
    msg.thinking.length > 0 ||
    hasMcpApps ||
    hasMcpElicitations ||
    hasConnectorActions ||
    hasSettingChanges ||
    hasActionCards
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
      ? "Responding"
      : hasRunningTool
        ? "Working"
        : hasStartedInference
          ? "Thinking"
          : "Waiting for model"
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
      hasConnectorActions ||
      hasSettingChanges ||
      hasActionCards ||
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
      hasActivity
        ? ActivityGroup(h, {
          key: `act-${msg.id}`,
          props: {
            items: [...activity],
            streaming: msg.streaming,
            ...(msg.durationMs !== undefined ? { durationMs: msg.durationMs } : {}),
            ...(options?.onSelectSubagent !== undefined ? { openableSubagents: true } : {})
          },
          ...(options?.onSelectSubagent !== undefined || options?.onStopSubagent !== undefined
            ? {
                onEmit: {
                  SelectedSubagent: ({ id }) => options?.onSelectSubagent?.(id),
                  StopSubagent: ({ id }) => options?.onStopSubagent?.(id)
                }
              }
            : {})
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
              options?.roomMode
                ? h.div
                    .attrs({
                      "data-slot": "message-author",
                      "data-testid": "orchestrator-message-header"
                    })
                    .children("OpenAgents")
                : null,
              MarkdownView(h, {
                content: visibleProse,
                className: "oa-ai-prose",
                copyKey: `md-${msg.id}`,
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

      hasConnectorActions
        ? h.div
            .attrs({ "data-testid": `message-connector-actions-${msg.id}` })
            .class("mt-2.5 flex flex-col gap-2.5")
            .children(
              ...connectorActions.map((action, idx) =>
                ConnectorActionCard(h, {
                  key: `conn-act-${msg.id}-${action.key}`,
                  props: {
                    action,
                    testId: `message-connector-action-${msg.id}-${idx}`
                  }
                })
              )
            )
        : null,

      hasSettingChanges
        ? h.div
            .attrs({ "data-testid": `message-setting-confirms-${msg.id}` })
            .class("mt-2 flex flex-col gap-2")
            .children(
              ...settingChanges.map((change, idx) =>
                SettingConfirmCard(h, {
                  key: `setting-chg-${msg.id}-${change.id}`,
                  props: {
                    change,
                    testId: `message-setting-confirm-${msg.id}-${idx}`
                  },
                  ...(options?.onUndoSettingChange !== undefined
                    ? {
                        onEmit: {
                          Undid: (ev) =>
                            options.onUndoSettingChange!({
                              messageId: msg.id,
                              id: ev.id,
                              key: ev.key,
                              setting: ev.setting,
                              previousValue: ev.previousValue,
                              ...(ev.previousRaw !== undefined
                                ? { previousRaw: ev.previousRaw }
                                : {})
                            })
                        }
                      }
                    : {})
                })
              )
            )
        : null,

      hasActionCards
        ? h.div
            .attrs({ "data-testid": `message-action-cards-${msg.id}` })
            .class("mt-2 flex flex-col gap-2")
            .children(
              ...actionCards.map((action, idx) =>
                ActionCard(h, {
                  key: `action-card-${msg.id}-${action.id}`,
                  props: {
                    action,
                    testId: `message-action-card-${msg.id}-${idx}`
                  },
                  ...(options?.onTriggerActionCard !== undefined
                    ? {
                        onEmit: {
                          Triggered: (ev) =>
                            options.onTriggerActionCard!({
                              messageId: msg.id,
                              id: ev.id,
                              kind: ev.kind,
                              actionId: ev.actionId,
                              href: ev.href,
                              provider: ev.provider
                            })
                        }
                      }
                    : {})
                })
              )
            )
        : null,

      // A running step on the rail already says what the turn is doing.
      msg.streaming && !activity.some((item) => item.running === true)
        ? WorkingRow(h, {
          label: workingWord,
          detail: activePhaseDetail
        })
        : null,

      isStopped
        ? h.div.attrs({ "data-slot": "message-note" }).children("Stopped")
        : null,

      isInterrupted
        ? MessageError(h, {
            text: "Interrupted before it finished.",
            detail: "The sandbox restarted or disconnected.",
            testId: "turn-interrupted-notice",
            ...(canRetry && options?.onRetryPrompt && options.prevUserText
              ? { onRetry: options.onRetryPrompt(options.prevUserText) }
              : {})
          })
        : null,

      abnormalEndingLabel !== null
        ? h.div
            .attrs({ "data-slot": "message-note", "data-testid": "turn-ending-notice", role: "status" })
            .children(abnormalEndingLabel)
        : null,

      showFooter
        ? MessageFooter(h, { align: "start" }).children(
            MessageActions(h, {
              children: [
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
                !isRunning && options?.onForkFromMessage
                  ? MessageLaneButton(h, {
                      icon: "git-fork",
                      label: "Fork from here",
                      title: "Fork from here",
                      testId: `message-fork-${msg.id}`,
                      onClick: options.onForkFromMessage({ messageId: msg.id, turn: msg.turn })
                    })
                  : null,
                canRetry && options?.onRetryPrompt && options.prevUserText
                  ? MessageLaneButton(h, {
                      icon: "rotate-ccw",
                      label: "Retry",
                      title: "Retry",
                      onClick: options.onRetryPrompt(options.prevUserText)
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
              ]
            })
          )
        : null
    )
  )
}
