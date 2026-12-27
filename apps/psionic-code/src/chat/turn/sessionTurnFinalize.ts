/**
 * Finalizes a `Done` event emitted by `PsionicEngine` `TurnLoopService` back into
 * `ChatSession` history, token accounting, transcript persistence, and post-turn hooks
 * (`TC-03` / `#14956`).
 */
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  resolveTurnExecutionStrategy,
  type EngineTurnEvent
} from "@openagentsinc/agent/psionic-engine/index.ts"
import {
  reconstructChatUsageAndMetricsFromEngineDone,
  type TurnEventSideMetadataStore
} from "@openagentsinc/agent/psionic-engine/turn/chatTurnEventProjection.ts"
import type { TurnId } from "../../contracts/ids.ts"
import { updatePostTurnSpeculativeCompaction } from "../compaction.ts"
import { ChatTurnEvent, type ChatEndpoint, type ChatMessage } from "../provider.ts"
import {
  schedulePostTurnBackgroundTasks,
  type PrefixAwareTurnLoopHost
} from "../turnSystemOne.ts"
import type { SessionDrivenTurnMutableState } from "./sessionRoundPostModel.ts"

export function finalizeDrivenTurnDoneEvent(ctx: {
  readonly host: PrefixAwareTurnLoopHost
  readonly doneEv: Extract<EngineTurnEvent, { readonly _tag: "Done" }>
  readonly sideStore: TurnEventSideMetadataStore
  readonly state: SessionDrivenTurnMutableState
  readonly turnId: TurnId
  readonly turnNumber: number
  readonly userPrompt: string
  readonly turnContextInitialized: boolean
  readonly turnMessagesRef: ReadonlyArray<ChatMessage>
  readonly getNewHistoryEntries: () => Array<ChatMessage>
  readonly setNewHistoryEntries: (entries: Array<ChatMessage>) => void
  readonly activeTurnEndpoint: ChatEndpoint
  readonly activeDecisionEndpointForTurn: DecisionEndpoint | undefined
  readonly editedFiles: ReadonlyArray<string>
  readonly fetchImpl: typeof fetch | undefined
}): ChatTurnEvent {
  const { host, doneEv, sideStore, state, turnId, turnNumber, userPrompt } = ctx
  const pendingMeta = sideStore.consumePendingDone()
  const finalText = doneEv.text
  const reasoning = doneEv.reasoningText ?? ""
  const hasVisibleReply = finalText.trim().length > 0
  const thoughtSignatureModelId = pendingMeta?.thoughtSignatureModelId
  const schedulePostTurnWork = pendingMeta?.schedulePostTurnWork ?? true
  const forcedSynthesis = pendingMeta?.forcedSynthesis ?? false
  const effectiveRounds =
    doneEv.roundsExecuted ?? (pendingMeta !== undefined ? pendingMeta.round + 1 : 1)

  if (!ctx.turnContextInitialized) {
    const syntheticUser: ChatMessage = {
      role: "user",
      content: userPrompt,
      provenance: "UserAuthored"
    }
    ctx.setNewHistoryEntries([syntheticUser])
  }

  const newHistoryEntries = ctx.getNewHistoryEntries()
  const assistantEntry: ChatMessage = {
    role: "assistant",
    content: finalText,
    ...(hasVisibleReply && reasoning.length > 0 ? { reasoningContent: reasoning } : {}),
    ...(hasVisibleReply && doneEv.reasoningEncryptedContent
      ? { reasoningEncryptedContent: doneEv.reasoningEncryptedContent }
      : {}),
    ...(hasVisibleReply && doneEv.reasoningId ? { reasoningItemId: doneEv.reasoningId } : {}),
    ...(doneEv.thoughtSignature ? { thoughtSignature: doneEv.thoughtSignature } : {}),
    ...(thoughtSignatureModelId ? { thoughtSignatureModelId } : {})
  }
  newHistoryEntries.push(assistantEntry)
  state.inFlightPartialText = ""
  state.inFlightPartialReasoning = ""
  state.inFlightPartialToolCalls = []

  host.getHistory().push(...newHistoryEntries)
  if (schedulePostTurnWork) {
    host.microCompactState.markTurnCompleted(Date.now())
  }
  if (ctx.turnContextInitialized && host.getActiveTurnMessages() === ctx.turnMessagesRef) {
    host.setActiveTurnTracking(undefined, undefined)
  }
  host.incrementTurns()
  if (host.depth === 0 && ctx.turnContextInitialized) {
    host.turnSnapshots.finishTurn(turnNumber)
  }
  const isZeratulCraftedTurn =
    host.depth === 0 &&
    resolveTurnExecutionStrategy({
      executionStrategy: ctx.activeTurnEndpoint.executionStrategy,
      model: ctx.activeTurnEndpoint.model,
      isSubagentTurn: host.depth > 0
    }) === "zeratul-crafted"

  if (schedulePostTurnWork && ctx.turnContextInitialized && !isZeratulCraftedTurn) {
    updatePostTurnSpeculativeCompaction(host.compactionHost, ctx.activeTurnEndpoint, {
      fetchImpl: ctx.fetchImpl
    })
  }

  const { usage, metrics, harness } = reconstructChatUsageAndMetricsFromEngineDone(
    doneEv,
    pendingMeta
  )
  if (usage !== undefined) {
    host.addTokenUsage(usage.inputTokens, usage.outputTokens, usage.cachedInputTokens)
  }

  const capabilityProvenance =
    doneEv.capabilityProvenance && doneEv.capabilityProvenance.length > 0
      ? (host.applyTurnCapabilityProvenance?.(doneEv.capabilityProvenance) ??
        doneEv.capabilityProvenance)
      : host.finalizeTurnProvenance?.()

  host.getTranscript()?.recordAssistantTurn({
    turn: turnNumber,
    turnId: doneEv.turnId ?? turnId,
    text: finalText,
    reasoning,
    rounds: effectiveRounds,
    forcedSynthesis,
    ...(doneEv.thoughtSignature ? { thoughtSignature: doneEv.thoughtSignature } : {}),
    ...(thoughtSignatureModelId ? { thoughtSignatureModelId } : {}),
    usage,
    metrics,
    harness,
    ...(capabilityProvenance ? { capabilityProvenance } : {})
  })

  if (schedulePostTurnWork && ctx.turnContextInitialized) {
    schedulePostTurnBackgroundTasks(host, {
      turnNumber,
      userPrompt,
      finalText,
      editedFiles: ctx.editedFiles,
      hadMutationThisTurn: state.hadMutationThisTurn,
      hadToolErrorThisTurn: state.hadToolErrorThisTurn,
      lastToolErrorSummary: state.lastToolErrorSummary,
      activeDecisionEndpointForTurn: ctx.activeDecisionEndpointForTurn
    })
  }

  return ChatTurnEvent.cases.Done.make({
    turnId: doneEv.turnId ?? turnId,
    text: finalText,
    reasoning,
    ...(doneEv.reasoningEncryptedContent
      ? { reasoningEncryptedContent: doneEv.reasoningEncryptedContent }
      : {}),
    ...(doneEv.reasoningId ? { reasoningItemId: doneEv.reasoningId } : {}),
    ...(usage !== undefined ? { usage } : {}),
    ...(metrics !== undefined ? { metrics } : {}),
    ...(doneEv.thoughtSignature ? { thoughtSignature: doneEv.thoughtSignature } : {}),
    ...(thoughtSignatureModelId ? { thoughtSignatureModelId } : {}),
    ...(capabilityProvenance && capabilityProvenance.length > 0
      ? { capabilityProvenance: [...capabilityProvenance] }
      : {})
  })
}
