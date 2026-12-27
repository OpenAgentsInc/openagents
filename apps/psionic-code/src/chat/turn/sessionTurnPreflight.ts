/**
 * Pre-turn hooks (`SessionStart`, `UserPromptSubmit`), `<relevant-memories>` (`<= 50ms`) prefetch,
 * and SystemOne pre-turn routing/briefing/model-switch context recalibration for `ChatSession`
 * turns executed via `TurnLoopService` (`TC-03` / `#14956`).
 */
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import type {
  EngineRoundSynthesisMode,
  EngineTurnError
} from "@openagentsinc/agent/psionic-engine/index.ts"
import * as Effect from "effect/Effect"
import type { TurnId } from "../../contracts/ids.ts"
import { resolveTurnMemoryPrefetchSection, type MemoryPrefetchHandle } from "../../memory/index.ts"
import type { WorkspaceTool, toWireToolDefinitions } from "../../tools/workspaceTools.ts"
import {
  estimateTurnPromptTokensConservative,
  planProgressiveShakeCompaction,
  resolveEffectiveEndpointContextWindow
} from "../compaction.ts"
import {
  ChatProviderError,
  ChatTurnEvent,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type ChatEndpoint,
  type ChatMessage,
  type ReasoningEffortProfile
} from "../provider.ts"
import {
  resolveRoundReasoningEffort,
  type StreamTurnOptions
} from "../sessionTypes.ts"
import type { SessionDrivenTurnMutableState } from "./sessionRoundPostModel.ts"
import { detectSecretsOrPii, isLocalEndpoint } from "../../systemone/router.ts"
import { prepareSystemOnePreTurn, type PrefixAwareTurnLoopHost } from "../turnSystemOne.ts"
import { upsertOrPrependLeadingSystemBlock } from "../zeroCoreWireHelpers.ts"
import { toEngineProviderError } from "@openagentsinc/agent/psionic-engine/turn/chatTurnEventProjection.ts"

export function executeSessionTurnPreflightHooksAndSystemOne(ctx: {
  readonly host: PrefixAwareTurnLoopHost
  readonly turnId: TurnId
  readonly turnNumber: number
  readonly userPrompt: string
  readonly expandedPromptForModel: string
  readonly attachedPaths: ReadonlyArray<string>
  readonly dynamicToolCandidates: ReadonlyArray<WorkspaceTool>
  readonly wireTools: Array<ReturnType<typeof toWireToolDefinitions>[number]>
  readonly turnMessages: Array<ChatMessage>
  readonly newHistoryEntries: Array<ChatMessage>
  readonly effectiveOptions: StreamTurnOptions
  readonly memoryPrefetch: MemoryPrefetchHandle | undefined
  readonly skillsPreFlightNotices: ReadonlyArray<ChatTurnEvent>
  readonly injectBriefingIntoTurn: (block: string) => void
  readonly appendSuffixToCurrentUserTurn: (suffix: string) => void
  readonly getActiveTurnEndpoint: () => ChatEndpoint
  readonly setActiveTurnEndpoint: (ep: ChatEndpoint) => void
  readonly setActiveDecisionEndpoint: (ep: DecisionEndpoint) => void
  readonly setRoutedEffortOverride: (eff: ReasoningEffortProfile) => void
  readonly emitChatEvent: (ev: ChatTurnEvent) => void
  readonly onUnrecoverableTurnError: (err: ChatProviderError) => void
}): Effect.Effect<void, EngineTurnError> {
  const {
    host,
    turnId,
    turnNumber,
    userPrompt,
    turnMessages,
    newHistoryEntries,
    effectiveOptions
  } = ctx

  return Effect.gen(function* () {
    const hookOverrides = {
      endpoint: ctx.getActiveTurnEndpoint(),
      fetchImpl: effectiveOptions.fetchImpl,
      signal: effectiveOptions.signal
    }
    const hooksRulesOn =
      host.getActivePluginSnapshot?.().isPluginEnabled("psionic/core-hooks-rules") !== false

    const sessionStartRes = hooksRulesOn
      ? yield* host.hooks.emitSessionStartIfNeeded(
          {
            turnId,
            mode: host.getMode(),
            model: host.getEndpoint().model,
            permissionMode: host.getPermissionMode()
          },
          hookOverrides
        )
      : undefined
    if (sessionStartRes?.composed.additionalContext) {
      const sessionStartBlock = `<session_start_hook_context>\n${sessionStartRes.composed.additionalContext}\n</session_start_hook_context>`
      if (host.getFrozenSystemPrompt?.() !== undefined) {
        ctx.appendSuffixToCurrentUserTurn(sessionStartBlock)
      } else {
        upsertOrPrependLeadingSystemBlock(
          turnMessages,
          sessionStartBlock,
          PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY
        )
      }
    }

    const promptHookRes = hooksRulesOn
      ? yield* host.hooks.emitUserPromptSubmit(
          { turnId, prompt: userPrompt, turn: turnNumber },
          hookOverrides
        )
      : {
          composed: {
            continue: true,
            decision: undefined,
            reason: undefined,
            additionalContext: undefined
          }
        }
    if (promptHookRes.composed.decision === "deny" || !promptHookRes.composed.continue) {
      const blockedErr = new ChatProviderError({
        message: promptHookRes.composed.reason ?? "Prompt blocked by UserPromptSubmit hook.",
        provider: "hook"
      })
      ctx.onUnrecoverableTurnError(blockedErr)
      return yield* Effect.fail(toEngineProviderError(blockedErr, "hook"))
    }
    if (promptHookRes.composed.additionalContext) {
      const hookSuffix = `\n\n<hook_context>\n${promptHookRes.composed.additionalContext}\n</hook_context>`
      const userMsgIdx = turnMessages.length - 1
      if (userMsgIdx >= 0 && turnMessages[userMsgIdx]?.role === "user") {
        turnMessages[userMsgIdx] = {
          ...turnMessages[userMsgIdx]!,
          content: `${turnMessages[userMsgIdx]!.content}${hookSuffix}`
        }
      }
      if (newHistoryEntries[0]?.role === "user") {
        newHistoryEntries[0] = {
          ...newHistoryEntries[0],
          content: `${newHistoryEntries[0].content}${hookSuffix}`
        }
      }
    }

    const prefetchedMemorySection = ctx.memoryPrefetch
      ? yield* Effect.promise(() =>
          resolveTurnMemoryPrefetchSection(ctx.memoryPrefetch!, {
            query: userPrompt,
            budgetMs: 50,
            memoryStore: host.memoryStore
          })
        )
      : ""
    if (prefetchedMemorySection.length > 0) {
      ctx.appendSuffixToCurrentUserTurn(prefetchedMemorySection)
    }

    const pendingModelSwitchNotice = host.consumeModelSwitchRecalibrationNotice?.()
    if (pendingModelSwitchNotice) {
      ctx.emitChatEvent(
        ChatTurnEvent.cases.SystemOneNotice.make({
          component: "model_switch_shake",
          summary: pendingModelSwitchNotice,
          latencyMs: 0,
          fallback: false
        })
      )
    }
    for (const notice of ctx.skillsPreFlightNotices) {
      ctx.emitChatEvent(notice)
    }

    host.beginTurnProvenance?.()
    const systemOneOn =
      host.getActivePluginSnapshot?.().isPluginEnabled("psionic/core-system-one") !== false
    const activePreflightEndpoint = ctx.getActiveTurnEndpoint()
    const isZeratulCraftedTurn =
      activePreflightEndpoint.executionStrategy === "zeratul-crafted" &&
      activePreflightEndpoint.model !== "openagents"
    const shouldPrepareSystemOne =
      host.depth === 0 &&
      !isZeratulCraftedTurn &&
      (systemOneOn ||
        ctx.dynamicToolCandidates.length > 0 ||
        host.getEndpoint().model === "openagents")
    if (!shouldPrepareSystemOne) {
      const currentEp = ctx.getActiveTurnEndpoint()
      if (!isLocalEndpoint(currentEp)) {
        const secretHits = detectSecretsOrPii(
          `${userPrompt}\n${ctx.attachedPaths.length > 0 ? ctx.expandedPromptForModel : ""}`
        )
        if (secretHits.length > 0) {
          const blockedErr = new ChatProviderError({
            message: `Blocked cloud egress: prompt/context contains secrets_or_pii (${secretHits.join(", ")}).`,
            provider: "systemone-security-wall"
          })
          ctx.onUnrecoverableTurnError(blockedErr)
          return yield* Effect.fail(toEngineProviderError(blockedErr, currentEp.provider))
        }
      }
      return
    }

    const shouldBriefTurn =
      systemOneOn &&
      host.depth === 0 &&
      host.getContainerBinding() === null &&
      host.getDecisionSettings().enabled &&
      (turnNumber === 1 || host.getHistory().length === 0)
    const admittedPlugins = host.getAdmittedPlugins?.()
    const epochPinnedSnapshotA = host.isInHistorySelectToolsEnabled?.() === true

    const prep = yield* prepareSystemOnePreTurn(host, {
      userPrompt,
      expandedPromptForModel: ctx.expandedPromptForModel,
      attachedPaths: ctx.attachedPaths,
      shouldBriefTurn,
      dynamicToolCandidates: ctx.dynamicToolCandidates,
      wireTools: ctx.wireTools,
      turnMessages,
      injectBriefingIntoTurn: ctx.injectBriefingIntoTurn,
      admittedPlugins,
      epochPinnedSnapshotA,
      appendUserTurnSuffix: ctx.appendSuffixToCurrentUserTurn
    })
    if (prep.activeDecisionEndpoint) {
      ctx.setActiveDecisionEndpoint(prep.activeDecisionEndpoint)
    }
    if (prep.blockedError) {
      ctx.onUnrecoverableTurnError(prep.blockedError)
      return yield* Effect.fail(
        toEngineProviderError(prep.blockedError, host.getEndpoint().provider)
      )
    }

    const extraPreEvents: Array<ChatTurnEvent> = []
    if (prep.activeTurnEndpoint.model !== ctx.getActiveTurnEndpoint().model) {
      const routedWin = resolveEffectiveEndpointContextWindow(
        prep.activeTurnEndpoint,
        host.compactionHost.contextWindowTokensOverride
      )
      const currentTurnTok = estimateTurnPromptTokensConservative(turnMessages)
      if (turnMessages.length > 2 && currentTurnTok > Math.floor(0.7 * routedWin)) {
        const shakenRouted = planProgressiveShakeCompaction(turnMessages, {
          targetTokens: Math.max(256, Math.floor(0.45 * routedWin)),
          budgetTokens: routedWin,
          keepRecentRounds: routedWin <= 36_000 ? 2 : 3,
          protectActiveUserPrompt: true,
          activeUserPrompt: userPrompt,
          preferInPlaceStages: true,
          contextNotesBlock: host.contextNotesStore?.formatBlock(),
          activeWorktree: host.compactionHost.getActiveWorktreePath?.()
        })
        if (shakenRouted.compacted && shakenRouted.compactedMessages.length > 0) {
          const sys = turnMessages[0]?.role === "system" ? turnMessages[0] : undefined
          turnMessages.length = 0
          if (sys) {
            turnMessages.push(sys)
          }
          turnMessages.push(...shakenRouted.compactedMessages)
          host.setHistory([...shakenRouted.compactedMessages])
          newHistoryEntries.length = 0
          extraPreEvents.push(
            ChatTurnEvent.cases.SystemOneNotice.make({
              component: "model_switch_shake",
              summary: `Recalibrated context for ${prep.activeTurnEndpoint.model}: ${(shakenRouted.beforeTokens / 1000).toFixed(1)}K → ${(shakenRouted.afterTokens / 1000).toFixed(1)}K tok`,
              latencyMs: 0,
              fallback: false
            })
          )
        }
      }
    }

    ctx.setActiveTurnEndpoint(prep.activeTurnEndpoint)
    if (prep.routedEffortOverride !== undefined) {
      ctx.setRoutedEffortOverride(prep.routedEffortOverride)
    }
    for (const ev of prep.preEvents) {
      ctx.emitChatEvent(ev)
    }
    for (const ev of extraPreEvents) {
      ctx.emitChatEvent(ev)
    }
  })
}

export function resolveDrivenRoundReasoningEffort(input: {
  readonly isLocalQwen4: boolean
  readonly isLocalNemochonk: boolean
  readonly isLocalGlimmer: boolean
  readonly isContainerBound: boolean
  readonly isZeratulActive: boolean
  readonly baseReasoningEffort: ReasoningEffortProfile
  readonly round: number
  readonly synthesisMode: EngineRoundSynthesisMode
  readonly roundElapsedFraction: number | undefined
  readonly state: SessionDrivenTurnMutableState
}): ReasoningEffortProfile | undefined {
  const {
    isLocalQwen4,
    isLocalNemochonk,
    isLocalGlimmer,
    isContainerBound,
    isZeratulActive,
    baseReasoningEffort,
    round,
    synthesisMode,
    roundElapsedFraction,
    state
  } = input
  const effectiveEffort: ReasoningEffortProfile | undefined = isLocalNemochonk
    ? baseReasoningEffort === "auto"
      ? "low"
      : baseReasoningEffort
    : isLocalGlimmer
      ? baseReasoningEffort === "auto"
        ? "medium"
        : baseReasoningEffort === "off"
          ? "low"
          : baseReasoningEffort
      : baseReasoningEffort === "off"
        ? "off"
        : state.retryEffortOverride
          ? state.retryEffortOverride
          : state.loopBreakEffortOverride && isLocalQwen4
            ? isContainerBound || isZeratulActive
              ? roundElapsedFraction !== undefined && roundElapsedFraction >= 0.45
                ? "low"
                : "medium"
              : state.loopBreakEffortOverride
            : state.nemotronEffortOverride && isContainerBound
              ? state.nemotronEffortOverride
              : isLocalQwen4
                ? resolveRoundReasoningEffort({
                    baseEffort:
                      baseReasoningEffort === "auto" &&
                      state.routedEffortOverride !== undefined &&
                      !isContainerBound
                        ? state.routedEffortOverride
                        : baseReasoningEffort,
                    round,
                    synthesisMode,
                    consecutiveToolErrors: state.consecutiveToolErrors,
                    lastRoundHadReadOrSearch: isContainerBound
                      ? false
                      : state.lastRoundHadReadOrSearch,
                    lastRoundMutated: state.lastRoundMutated,
                    lastRoundBashFailed: state.lastRoundBashFailed,
                    elapsedFraction: roundElapsedFraction
                  })
                : baseReasoningEffort === "auto"
                  ? state.routedEffortOverride
                  : baseReasoningEffort

  if (state.nemotronEffortOverride !== undefined) {
    state.nemotronEffortOverride = undefined
  }
  if (state.loopBreakEffortOverride !== undefined) {
    state.loopBreakEffortOverride = undefined
  }
  return effectiveEffort
}

export function createInitialSessionDrivenTurnMutableState(): SessionDrivenTurnMutableState {
  return {
    sawUsage: false,
    totalInput: 0,
    totalOutput: 0,
    sawCachedInput: false,
    totalCachedInput: 0,
    sawCachedDetails: false,
    totalCachedDevice: 0,
    totalCachedHost: 0,
    totalCachedL3: 0,
    sawRetractions: false,
    totalRetractions: 0,
    lastReportedPromptTokens: undefined,
    charsAtLastUsageReport: 0,
    latestMetrics: undefined,
    aggregatedHarness: undefined,
    lastNonEmptyText: "",
    inFlightPartialText: "",
    inFlightPartialReasoning: "",
    inFlightPartialToolCalls: [],
    truncatedRetries: 0,
    streamInterruptedRetries: 0,
    emptyOrMalformedRetries: 0,
    midStreamToolRetries: 0,
    lengthContinuations: 0,
    zeroWriteContinuations: 0,
    autoCommitContinuations: 0,
    containerFileWrites: 0,
    totalToolsExecuted: 0,
    consecutiveReadOnlyRounds: 0,
    consecutiveRoundOverflowAttempts: 0,
    totalReactiveCompactionsThisTurn: 0,
    autoCompactsThisTurn: 0,
    midTurnCompactsThisTurn: 0,
    lastMidTurnCompactRound: Number.NEGATIVE_INFINITY,
    retryEffortOverride: undefined,
    retryRecoveryMode: undefined,
    loopBreakEffortOverride: undefined,
    nemotronEffortOverride: undefined,
    routedEffortOverride: undefined,
    stopHookActive: false,
    limitNoticeSent: false,
    consecutiveToolErrors: 0,
    consecutiveAllDedupedRounds: 0,
    lastRoundHadReadOrSearch: false,
    lastRoundMutated: false,
    lastRoundBashFailed: false,
    hadMutationThisTurn: false,
    hadToolErrorThisTurn: false,
    lastToolErrorSummary: "",
    containerVerifyRepairPasses: 0,
    midTurnAuditDone: false,
    lastPhaseTacticRound: -4,
    hybridEscalated: false
  }
}
