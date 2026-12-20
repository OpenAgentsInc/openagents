import { VirtualList, VirtualListScrollTarget } from "effect/ui/kit"
import type { Html } from "effect/ui/html"
import { hasMultipleMessageAuthors } from "@openagentsinc/shared/cloud-wire.ts"
import { stripInternalCoordinatorPreamble } from "@openagentsinc/shared/project-chats.ts"
import type { ActivityLogDisplayMode } from "@openagentsinc/shared/thread-hygiene.ts"
import type { CapabilityProvenanceItem } from "@openagentsinc/shared/plugin-vnext.ts"
import type { ChatMessage, InferenceStats } from "@openagentsinc/shared/wire.ts"
import { AssistantSelectionToolbar } from "./AssistantSelectionToolbar.ts"
import { EmptyChat } from "./EmptyChat.ts"
import { type McpElicitationResolvedState } from "./McpElicitationCard.ts"
import { formatTurnInfoText } from "./Message.ts"
import {
  renderMessageRow,
  type McpAppDisplayModePayload,
  type McpAppMessagePayload,
  type McpAppOpenLinkPayload,
  type McpAppToolCallPayload,
  type McpElicitationDecisionPayload,
  type MessageRowOptions
} from "./MessageRow.ts"

const shortModelLabel = (raw: string | undefined): string | undefined => {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  return trimmed.includes("/") ? trimmed.slice(trimmed.indexOf("/") + 1) : trimmed
}

/**
 * The empty chat above the vertically centered composer: the orb and no words.
 */
export const renderEmptyHero = <Msg>(
  h: Html.H<Msg>,
  _options?: {
    readonly projectName?: string | null | undefined
  }
) =>
  EmptyChat(h)

export const renderTranscript = <Msg>(
  h: Html.H<Msg>,
  messages: ReadonlyArray<ChatMessage>,
  options?: {
    readonly sessionId?: string | undefined
    readonly projectId?: string | null | undefined
    readonly multiplayer?: boolean | undefined
    readonly roomMode?: boolean | undefined
    readonly currentAccountId?: string | null | undefined
    readonly running?: boolean | undefined
    readonly providerLabel?: string | undefined
    readonly theme?: "dark" | "light" | undefined
    readonly modelLabel?: string | undefined
    readonly lastStats?: InferenceStats | null | undefined
    readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
    readonly capabilityProvenanceByMessageId?:
      | Readonly<Record<string, ReadonlyArray<CapabilityProvenanceItem>>>
      | undefined
    readonly phase?: string | null | undefined
    readonly phaseDetail?: string | null | undefined
    readonly extraBottomClearance?: boolean | undefined
    readonly speakingMessageId?: string | null | undefined
    readonly resolvedMcpElicitations?: Readonly<Record<string, McpElicitationResolvedState>> | undefined
    readonly submittingMcpElicitationKey?: string | null | undefined
    readonly mcpElicitationErrors?: Readonly<Record<string, string>> | undefined
    readonly activityLogMode?: ActivityLogDisplayMode | undefined
    readonly findOpen?: boolean | undefined
    readonly findQuery?: string | undefined
    readonly findCaseSensitive?: boolean | undefined
    readonly findMatchedMessageIds?: ReadonlySet<string> | undefined
    readonly activeFindMessageId?: string | null | undefined
    readonly activeFindOccurrenceIndex?: number | null | undefined
    readonly detailsCardVisible?: boolean | undefined
    readonly scrollToMessageIndex?: number | null | undefined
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
    readonly onMcpAppDisplayModeChange?: ((payload: McpAppDisplayModePayload) => Msg) | undefined
    readonly onSelectSubagent?: ((id: string) => Msg) | undefined
    readonly onStopSubagent?: ((id: string) => Msg) | undefined
    readonly selectedRsiCapMicrosByLoopId?: MessageRowOptions<Msg>["selectedRsiCapMicrosByLoopId"]
    readonly selectingRsiCapMicrosByLoopId?: MessageRowOptions<Msg>["selectingRsiCapMicrosByLoopId"]
    readonly startingRsiLoopIds?: MessageRowOptions<Msg>["startingRsiLoopIds"]
    readonly busyRsiLoopIds?: MessageRowOptions<Msg>["busyRsiLoopIds"]
    readonly onSelectRsiCapMicros?: MessageRowOptions<Msg>["onSelectRsiCapMicros"]
    readonly onStartRsiLoop?: MessageRowOptions<Msg>["onStartRsiLoop"]
    readonly onAdjustRsiInChat?: MessageRowOptions<Msg>["onAdjustRsiInChat"]
    readonly onOpenRsiArtifact?: MessageRowOptions<Msg>["onOpenRsiArtifact"]
    readonly onRaiseRsiCap?: MessageRowOptions<Msg>["onRaiseRsiCap"]
    readonly onResumeRsiLoop?: MessageRowOptions<Msg>["onResumeRsiLoop"]
  }
) => {
  const keys = messages.map((m) => m.id)
  const showUserAuthors = Boolean(options?.multiplayer || hasMultipleMessageAuthors(messages))

  let lastAssistantIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === "assistant") {
      lastAssistantIndex = i
      break
    }
  }

  const prevUserByIndex: Array<string | undefined> = new Array(messages.length)
  let lastUserText: string | undefined = undefined
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!
    if (m.role === "user") {
      lastUserText = stripInternalCoordinatorPreamble(m.text)
      prevUserByIndex[i] = undefined
    } else {
      prevUserByIndex[i] = lastUserText
    }
  }

  const scrollTarget =
    typeof options?.scrollToMessageIndex === "number" &&
    options.scrollToMessageIndex >= 0 &&
    options.scrollToMessageIndex < messages.length
      ? VirtualListScrollTarget.Index({ index: options.scrollToMessageIndex })
      : VirtualListScrollTarget.End()

  return h.div
    .class("relative flex min-h-0 flex-1")
    .attrs({
      "data-slot": "transcript-wrap",
      "data-workspace-landmark": "timeline",
      tabindex: "-1"
    })
    .children(
      AssistantSelectionToolbar(h, {
        key: "assistant-selection-toolbar",
        props: {}
      }),
      VirtualList(h, {
        key: options?.sessionId ? `transcript-list-${options.sessionId}` : "transcript-list",
        props: {
          itemSize: 96,
          keys,
          contentAlignment: "start",
          followEnd: { threshold: 80, behavior: "smooth" },
          scrollTo: { target: scrollTarget }
        },
        view: (vl) =>
          vl.viewport(
            h.div
              .attrs({ "data-testid": "transcript-viewport", role: "log", "aria-live": "polite" })
              .class("min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pt-6 pb-0 sm:px-6 sm:pt-8")
          ).children(
            vl.list(h.ol.class("mx-auto flex max-w-[var(--oa-chat-content-max-width,45rem)] flex-col gap-3")).children(
              vl.items.map((index) => {
                const msg = messages[index]!
                const isLast = index === messages.length - 1
                const msgModel = shortModelLabel(msg.model) ?? options?.modelLabel
                const msgProvider = msg.providerLabel ?? options?.providerLabel
                const msgStats =
                  msg.stats ?? (index === lastAssistantIndex ? options?.lastStats : undefined)
                const msgAttachedProvenance = (
                  msg as ChatMessage & {
                    readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
                  }
                ).capabilityProvenance
                const msgProvenance =
                  options?.capabilityProvenanceByMessageId?.[msg.id] ??
                  msgAttachedProvenance ??
                  (index === lastAssistantIndex ? options?.capabilityProvenance : undefined)
                const infoText = formatTurnInfoText({
                  providerLabel: msgProvider,
                  modelLabel: msgModel,
                  stats: msgStats,
                  ending: msg.ending
                })
                const hasFindMatch = options?.findMatchedMessageIds?.has(msg.id) ?? false
                const isActiveFindMatch = options?.activeFindMessageId === msg.id
                return vl.item({
                  // Bottom clearance lives on the last <li> itself because VirtualList sets
                  // inline padding-block-end on <ol>, which would override padding classes on <ol>.
                  element: h.li
                    .attrs({
                      "data-transcript-last": isLast ? "true" : undefined,
                      "data-extra-clearance":
                        isLast && options?.extraBottomClearance ? "true" : undefined
                    })
                    .class(index === 0 ? "flex flex-col pt-1" : "flex flex-col")
                    .key(msg.id),
                  index
                }).children(
                  renderMessageRow(h, msg, {
                    projectId: options?.projectId,
                    running: options?.running,
                    theme: options?.theme,
                    prevUserText: prevUserByIndex[index],
                    infoText,
                    verification: msg.verification,
                    capabilityProvenance: msgProvenance,
                    phase: msg.streaming ? options?.phase : undefined,
                    phaseDetail: msg.streaming ? options?.phaseDetail : undefined,
                    speakingMessageId: options?.speakingMessageId,
                    resolvedMcpElicitations: options?.resolvedMcpElicitations,
                    submittingMcpElicitationKey: options?.submittingMcpElicitationKey,
                    mcpElicitationErrors: options?.mcpElicitationErrors,
                    activityLogMode: options?.activityLogMode,
                    findOpen: options?.findOpen,
                    findQuery: options?.findQuery,
                    findCaseSensitive: options?.findCaseSensitive,
                    hasFindMatch,
                    isActiveFindMatch,
                    activeFindOccurrenceIndex: isActiveFindMatch
                      ? options?.activeFindOccurrenceIndex
                      : null,
                    showUserAuthor: showUserAuthors,
                    roomMode: options?.roomMode,
                    currentAccountId: options?.currentAccountId,
                    onForkFromMessage: options?.onForkFromMessage,
                    onEditPrompt: options?.onEditPrompt,
                    onRetryPrompt: options?.onRetryPrompt,
                    onToggleSpeak: options?.onToggleSpeak,
                    onMcpElicitationDecision: options?.onMcpElicitationDecision,
                    onMcpAppToolCall: options?.onMcpAppToolCall,
                    onMcpAppMessage: options?.onMcpAppMessage,
                    onMcpAppOpenLink: options?.onMcpAppOpenLink,
                    onMcpAppDisplayModeChange: options?.onMcpAppDisplayModeChange,
                    onSelectSubagent: options?.onSelectSubagent,
                    onStopSubagent: options?.onStopSubagent,
                    selectedRsiCapMicrosByLoopId: options?.selectedRsiCapMicrosByLoopId,
                    selectingRsiCapMicrosByLoopId: options?.selectingRsiCapMicrosByLoopId,
                    startingRsiLoopIds: options?.startingRsiLoopIds,
                    busyRsiLoopIds: options?.busyRsiLoopIds,
                    onSelectRsiCapMicros: options?.onSelectRsiCapMicros,
                    onStartRsiLoop: options?.onStartRsiLoop,
                    onAdjustRsiInChat: options?.onAdjustRsiInChat,
                    onOpenRsiArtifact: options?.onOpenRsiArtifact,
                    onRaiseRsiCap: options?.onRaiseRsiCap,
                    onResumeRsiLoop: options?.onResumeRsiLoop
                  })
                )
              })
            )
          )
      })
    )
}
