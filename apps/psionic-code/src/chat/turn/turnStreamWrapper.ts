import * as Queue from "effect/Queue"
import { forwardPsionicQwen4WorkspaceContext } from "@openagentsinc/agent/providers/qwen4WorkspaceContext.ts"
import { formatTaskNotificationsBlock } from "../../runtime/taskRuntime.ts"
import { isStrictLoopbackUrl } from "../../runtime/loopback.ts"
import { isLocalPsionicGlimmerEndpoint } from "../provider.ts"
import type { ConsumedLiveSteeringMessage, LiveSteeringChannel } from "../liveSteering.ts"
import type { SessionTranscriptWriter } from "../transcript.ts"
import type { ExecutedToolCallRecord } from "../turnToolExecutor.ts"
import { hasProbedExternalCorpusCapability } from "../workspaceCorpusManager.ts"
import { AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES, isContextOverflowError, parseExplicitContextLimitFromError } from "../compaction.ts"
import { isLocalPsionicMetalEndpoint, stripLegacyStreamInterruptedUserAdvice, type ProviderRecoveryMode } from "../provider.ts"
import {
  hasMalformedToolCallLeak, responseAsksConfirmationForDeferredEdits, responseAsksConfirmationToCommitOrPush, userPromptForbidsCommitOrPush,
  userPromptRequestsDirectAction, workspaceInstructionsRequireAutoCommitPush
} from "../sessionTypes.ts"
import type { TtsrEvaluationDecision } from "../ttsrRules.ts"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import { resolveTurnMemoryPrefetchSection } from "../../memory/index.ts"
import { attachConcurrentTurnMonitor } from "../../systemone/monitor.ts"
import type { WorkspaceTool, toWireToolDefinitions } from "../../tools/workspaceTools.ts"
import {
  estimateTurnPromptTokensConservative, planProgressiveShakeCompaction, resolveEffectiveEndpointContextWindow, runMidTurnCompaction,
  runSpeculativeCutover, runTurnCompaction, type RoundCompactionPlan, type TurnCompactionMutableState
} from "../compaction.ts"
import {
  ChatProviderError, ChatTurnEvent, PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY, isInterruptedStreamError, type ChatEndpoint, type ChatMessage,
  type ReasoningEffortProfile
} from "../provider.ts"
import type { StreamTurnOptions } from "../sessionTypes.ts"
import type { StallWatchdog } from "../stallWatchdog.ts"
import { prepareSystemOnePreTurn, type PrefixAwareTurnLoopHost } from "../turnSystemOne.ts"
import { hasMutatingWorkspaceTools, upsertOrPrependLeadingSystemBlock } from "../zeroCoreWireHelpers.ts"
export function runRoundWithCompactionPreflight(ctx: {
  readonly host: PrefixAwareTurnLoopHost; readonly round: number; readonly compactionPlan: RoundCompactionPlan;
  readonly turnMessages: Array<ChatMessage>; readonly editCountsByFile: Readonly<Record<string, number>>;
  readonly stallWatchdog: StallWatchdog; readonly getCompactionMutableState: () => TurnCompactionMutableState;
  readonly getMidTurnCompactsThisTurn: () => number; readonly noteMidTurnCompacted: () => void; readonly noteAutoCompacted: () => void;
  readonly executeRoundBody: () => Stream.Stream<ChatTurnEvent, ChatProviderError>;
}): Stream.Stream<ChatTurnEvent, ChatProviderError> {
  const { host, round, compactionPlan, turnMessages, stallWatchdog, executeRoundBody } = ctx
  if (compactionPlan.shouldAttemptMidTurnCompact) {
    return Stream.unwrap(
      Effect.gen(function* () {
        const midRes = yield* runMidTurnCompaction(
          host.compactionHost,
          ctx.getCompactionMutableState(),
          {
            reportedBeforeTokens: compactionPlan.activeMidTurnPromptTokens, keepRecentRounds: compactionPlan.midTurnKeepRecentRounds,
            editCountsByFile: ctx.editCountsByFile
          }
        )
        if (midRes.compacted) {
          ctx.noteMidTurnCompacted(); stallWatchdog.recordCompaction(); const body = executeRoundBody()
          return midRes.notice ? Stream.concat(Stream.make(midRes.notice), body) : body
        }
        if (
          compactionPlan.shouldProactivelyCompact && ctx.getMidTurnCompactsThisTurn() === 0
            && round > compactionPlan.midTurnKeepRecentRounds
        ) {
          host.compactionHost.speculativeCompaction.clearSession(host.workspaceSessionId); ctx.noteAutoCompacted()
          const fallbackRes = yield* runTurnCompaction(host.compactionHost, ctx.getCompactionMutableState(), "auto_compact", false)
          if (fallbackRes.compacted && host.getEffectiveContextWindowTokens() > 8_192) { stallWatchdog.recordCompaction() }
          const body = executeRoundBody(); return fallbackRes.notice ? Stream.concat(Stream.make(fallbackRes.notice), body) : body
        }
        return executeRoundBody()
      })
    )
  }
  if (compactionPlan.pendingSpeculativeCutover && turnMessages[0]) {
    const specOutcome = compactionPlan.pendingSpeculativeCutover
    return Stream.unwrap(
      Effect.gen(function* () {
        const cutoverRes = yield* runSpeculativeCutover(host.compactionHost, ctx.getCompactionMutableState(), specOutcome)
        if (!cutoverRes.compacted) return executeRoundBody(); ctx.noteAutoCompacted()
        if (host.getEffectiveContextWindowTokens() > 8_192) stallWatchdog.recordCompaction(); const body = executeRoundBody()
        return cutoverRes.notice ? Stream.concat(Stream.make(cutoverRes.notice), body) : body
      })
    )
  }
  if (compactionPlan.shouldProactivelyCompact) {
    host.compactionHost.speculativeCompaction.clearSession(host.workspaceSessionId); ctx.noteAutoCompacted()
    return Stream.unwrap(
      Effect.map(
        runTurnCompaction(host.compactionHost, ctx.getCompactionMutableState(), "auto_compact", false),
        (res) => {
          if (res.compacted && host.getEffectiveContextWindowTokens() > 8_192) stallWatchdog.recordCompaction()
          const body = executeRoundBody(); return res.notice ? Stream.concat(Stream.make(res.notice), body) : body
        }
      )
    )
  }
  return executeRoundBody()
}
export function wrapTurnStreamWithHooksAndSystemOne(ctx: {
  readonly host: PrefixAwareTurnLoopHost; readonly turnId: any; readonly turnNumber: number; readonly userPrompt: string;
  readonly expandedPromptForModel: string; readonly attachedPaths: ReadonlyArray<string>;
  readonly dynamicToolCandidates: ReadonlyArray<WorkspaceTool>;
  readonly wireTools: Array<ReturnType<typeof toWireToolDefinitions>[number]>; readonly turnMessages: Array<ChatMessage>;
  readonly newHistoryEntries: Array<ChatMessage>; readonly effectiveOptions: StreamTurnOptions; readonly memoryPrefetch: any;
  readonly skillsPreFlightNotices: ReadonlyArray<ChatTurnEvent>; readonly injectBriefingIntoTurn: (block: string) => void;
  readonly appendSuffixToCurrentUserTurn: (suffix: string) => void; readonly getActiveTurnEndpoint: () => ChatEndpoint;
  readonly setActiveTurnEndpoint: (ep: ChatEndpoint) => void; readonly setActiveDecisionEndpoint: (ep: DecisionEndpoint) => void;
  readonly setRoutedEffortOverride: (eff: ReasoningEffortProfile) => void;
  readonly runRoundZero: () => Stream.Stream<ChatTurnEvent, ChatProviderError>; readonly markTurnFailedNonAbort: () => void;
  readonly hasInFlightAssistantProgress: () => boolean; readonly runActiveCleanup: (aborted: boolean) => void;
}): Stream.Stream<ChatTurnEvent, ChatProviderError> {
  const { host, turnId, turnNumber, userPrompt, turnMessages, newHistoryEntries, effectiveOptions } = ctx
  const systemOneOn = host.getActivePluginSnapshot?.().isPluginEnabled("psionic/core-system-one") !== false
  const shouldBriefTurn =
    systemOneOn && host.depth === 0 && host.getContainerBinding() === null && host.getDecisionSettings().enabled
      && (turnNumber === 1 || host.getHistory().length === 0)
  const shouldPrepareSystemOne =
    host.depth === 0 &&
    (systemOneOn || ctx.dynamicToolCandidates.length > 0 || host.getEndpoint().model === "openagents")
  host.beginTurnProvenance?.()
  const turnStream: Stream.Stream<ChatTurnEvent, ChatProviderError> = shouldPrepareSystemOne
    ? Stream.unwrap(
        Effect.gen(function* () {
          const admittedPlugins = host.getAdmittedPlugins?.()
          const epochPinnedSnapshotA = host.isInHistorySelectToolsEnabled?.() === true
          const prep = yield* prepareSystemOnePreTurn(host, {
            userPrompt, expandedPromptForModel: ctx.expandedPromptForModel, attachedPaths: ctx.attachedPaths, shouldBriefTurn,
            dynamicToolCandidates: ctx.dynamicToolCandidates, wireTools: ctx.wireTools, turnMessages,
            injectBriefingIntoTurn: ctx.injectBriefingIntoTurn, admittedPlugins, epochPinnedSnapshotA,
            appendUserTurnSuffix: ctx.appendSuffixToCurrentUserTurn
          })
          if (prep.activeDecisionEndpoint) ctx.setActiveDecisionEndpoint(prep.activeDecisionEndpoint)
          if (prep.blockedError) return Stream.fail(prep.blockedError); const extraPreEvents: Array<ChatTurnEvent> = []
          if (prep.activeTurnEndpoint.model !== ctx.getActiveTurnEndpoint().model) {
            const routedWin = resolveEffectiveEndpointContextWindow(
              prep.activeTurnEndpoint, host.compactionHost.contextWindowTokensOverride
            )
            const currentTurnTok = estimateTurnPromptTokensConservative(turnMessages)
            if (turnMessages.length > 2 && currentTurnTok > Math.floor(0.7 * routedWin)) {
              const shakenRouted = planProgressiveShakeCompaction(turnMessages, {
                targetTokens: Math.max(256, Math.floor(0.45 * routedWin)), budgetTokens: routedWin,
                keepRecentRounds: routedWin <= 36_000 ? 2 : 3, protectActiveUserPrompt: true, activeUserPrompt: userPrompt,
                preferInPlaceStages: true, contextNotesBlock: host.contextNotesStore?.formatBlock(),
                activeWorktree: host.compactionHost.getActiveWorktreePath?.()
              })
              if (shakenRouted.compacted && shakenRouted.compactedMessages.length > 0) {
                const sys = turnMessages[0]?.role === "system" ? turnMessages[0] : undefined
                turnMessages.length = 0; if (sys) turnMessages.push(sys); turnMessages.push(...shakenRouted.compactedMessages)
                host.setHistory([...shakenRouted.compactedMessages]); newHistoryEntries.length = 0
                extraPreEvents.push(
                  ChatTurnEvent.cases.SystemOneNotice.make({
                    component: "model_switch_shake",
                    summary: `Recalibrated context for ${prep.activeTurnEndpoint.model}: ${(shakenRouted.beforeTokens / 1000).toFixed(1)}K → ${(shakenRouted.afterTokens / 1000).toFixed(1)}K tok`,
                    latencyMs: 0, fallback: false
                  })
                )
              }
            }
          }
          ctx.setActiveTurnEndpoint(prep.activeTurnEndpoint)
          if (prep.routedEffortOverride !== undefined) ctx.setRoutedEffortOverride(prep.routedEffortOverride)
          const combinedPreEvents = [...prep.preEvents, ...extraPreEvents]
          return combinedPreEvents.length > 0
            ? Stream.concat(Stream.fromIterable(combinedPreEvents), ctx.runRoundZero())
            : ctx.runRoundZero()
        })
      )
    : ctx.runRoundZero()
  const hookWrappedTurnStream: Stream.Stream<ChatTurnEvent, ChatProviderError> = Stream.unwrap(
    Effect.gen(function* () {
      const hookOverrides = {
        endpoint: ctx.getActiveTurnEndpoint(), fetchImpl: effectiveOptions.fetchImpl, signal: effectiveOptions.signal
      }
      const hooksRulesOn = host.getActivePluginSnapshot?.().isPluginEnabled("psionic/core-hooks-rules") !== false
      const sessionStartRes = hooksRulesOn
        ? yield* host.hooks.emitSessionStartIfNeeded(
            { turnId, mode: host.getMode(), model: host.getEndpoint().model, permissionMode: host.getPermissionMode() }, hookOverrides
          )
        : undefined
      if (sessionStartRes?.composed.additionalContext) {
        const sessionStartBlock = `<session_start_hook_context>\n${sessionStartRes.composed.additionalContext}\n</session_start_hook_context>`
        if (host.getFrozenSystemPrompt?.() !== undefined) { ctx.appendSuffixToCurrentUserTurn(sessionStartBlock) } else {
          upsertOrPrependLeadingSystemBlock(turnMessages, sessionStartBlock, PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
        }
      }
      const promptHookRes = hooksRulesOn
        ? yield* host.hooks.emitUserPromptSubmit({ turnId, prompt: userPrompt, turn: turnNumber }, hookOverrides)
        : { composed: { continue: true, decision: undefined, reason: undefined, additionalContext: undefined } }
      if (promptHookRes.composed.decision === "deny" || !promptHookRes.composed.continue) {
        return Stream.fail(
          new ChatProviderError({ message: promptHookRes.composed.reason ?? "Prompt blocked by UserPromptSubmit hook.", provider: "hook" })
        )
      }
      if (promptHookRes.composed.additionalContext) {
        const hookSuffix = `\n\n<hook_context>\n${promptHookRes.composed.additionalContext}\n</hook_context>`
        const userMsgIdx = turnMessages.length - 1
        if (userMsgIdx >= 0 && turnMessages[userMsgIdx]?.role === "user") {
          turnMessages[userMsgIdx] = { ...turnMessages[userMsgIdx]!, content: `${turnMessages[userMsgIdx]!.content}${hookSuffix}` }
        }
        if (newHistoryEntries[0]?.role === "user") {
          newHistoryEntries[0] = { ...newHistoryEntries[0], content: `${newHistoryEntries[0].content}${hookSuffix}` }
        }
      }
      const prefetchedMemorySection = ctx.memoryPrefetch
        ? yield* Effect.promise(() =>
            resolveTurnMemoryPrefetchSection(ctx.memoryPrefetch, { query: userPrompt, budgetMs: 50, memoryStore: host.memoryStore })
          )
        : ""
      if (prefetchedMemorySection.length > 0) ctx.appendSuffixToCurrentUserTurn(prefetchedMemorySection)
      const leadingNotices: Array<ChatTurnEvent> = []; const pendingModelSwitchNotice = host.consumeModelSwitchRecalibrationNotice?.()
      if (pendingModelSwitchNotice) {
        leadingNotices.push(
          ChatTurnEvent.cases.SystemOneNotice.make({
            component: "model_switch_shake", summary: pendingModelSwitchNotice, latencyMs: 0, fallback: false
          })
        )
      }
      if (ctx.skillsPreFlightNotices.length > 0) leadingNotices.push(...ctx.skillsPreFlightNotices)
      return leadingNotices.length > 0 ? Stream.concat(Stream.fromIterable(leadingNotices), turnStream) : turnStream
    })
  )
  const monitoredStream =
    host.depth === 0 && systemOneOn
      ? attachConcurrentTurnMonitor(hookWrappedTurnStream, {
        userPrompt, decisionEndpoint: host.getLastDecisionEndpoint(), settings: host.getDecisionSettings(), store: host.decisionStore
      })
      : hookWrappedTurnStream
  return monitoredStream.pipe(
    Stream.tapError((error) =>
      Effect.sync(() => {
        const isAbortErr =
          Boolean(effectiveOptions.signal?.aborted) ||
          (/abort|interrupt|cancel/i.test(error.message) && !isInterruptedStreamError(error))
        if (!isAbortErr) ctx.markTurnFailedNonAbort(); if (host.depth === 0) host.turnSnapshots.discardIfEmptyAndUncommitted(turnNumber)
        if (!isAbortErr || ctx.hasInFlightAssistantProgress()) { host.getTranscript()?.recordError(turnNumber, error.message, turnId) }
      })
    ),
    Stream.ensuring(
      Effect.sync(() => { ctx.runActiveCleanup(Boolean(effectiveOptions.signal?.aborted)) })
    )
  )
}
export function handleRoundStreamError(ctx: {
  readonly err: ChatProviderError; readonly host: PrefixAwareTurnLoopHost; readonly turnId: any; readonly turnNumber: number;
  readonly round: number; readonly synthesisMode: "normal" | "notice" | "hard-none"; readonly effectiveOptions: StreamTurnOptions;
  readonly effectiveEffort: ReasoningEffortProfile | undefined; readonly compactionPlan: RoundCompactionPlan;
  readonly turnMessages: Array<ChatMessage>; readonly wireToolsCount: number; readonly stallWatchdog: StallWatchdog;
  readonly roundExecutor: { size(): number; discard(reason: string): Promise<void> };
  readonly roundToolRunner: { stopAllTools(aborted: boolean): Effect.Effect<void> };
  readonly ttsrStreamDecision: Extract<TtsrEvaluationDecision, { readonly kind: "interrupt_and_retry" }> | undefined;
  readonly roundCommitted: boolean; readonly getConsecutiveOverflow: () => number; readonly incConsecutiveOverflow: () => number;
  readonly getTotalReactive: () => number; readonly incTotalReactive: () => void; readonly getStreamInterruptedRetries: () => number;
  readonly incStreamInterruptedRetries: () => number; readonly getMidStreamToolRetries: () => number;
  readonly incMidStreamToolRetries: () => void; readonly clearInFlightPartials: () => void;
  readonly setRetryOverrides: (effort: ReasoningEffortProfile, mode: ProviderRecoveryMode) => void;
  readonly stepDownEffort: (cur: ReasoningEffortProfile | undefined) => ReasoningEffortProfile;
  readonly appendRecoveryNudgeToTurnMessages: (nudge: string) => void; readonly recoveryNudgeText: string;
  readonly makeRoundResetNotice: (kind: "round_discard" | "round_advance") => ChatTurnEvent;
  readonly getCompactionMutableState: () => TurnCompactionMutableState;
  readonly runRound: (r: number, mode: "normal" | "notice" | "hard-none") => Stream.Stream<ChatTurnEvent, ChatProviderError>;
}): Stream.Stream<ChatTurnEvent, ChatProviderError> {
  const { err, host, round, synthesisMode, effectiveOptions, compactionPlan, turnMessages, stallWatchdog } = ctx
  return Stream.unwrap(
    Effect.gen(function* () {
      yield* Effect.promise(() => ctx.roundExecutor.discard("stream_error"))
      yield* ctx.roundToolRunner.stopAllTools(Boolean(effectiveOptions.signal?.aborted))
      if (ctx.ttsrStreamDecision && !effectiveOptions.signal?.aborted) {
        const caughtTtsr = ctx.ttsrStreamDecision; ctx.clearInFlightPartials()
        host.getTranscript()?.recordTtsrTrigger?.({
          turn: ctx.turnNumber, turnId: ctx.turnId, round: caughtTtsr.triggerEvent.round, ruleId: caughtTtsr.triggerEvent.ruleId,
          action: caughtTtsr.triggerEvent.action, matchedPreview: caughtTtsr.triggerEvent.matchedPreview
        })
        ctx.appendRecoveryNudgeToTurnMessages(caughtTtsr.reminderBlock)
        const ttsrNotice = ChatTurnEvent.cases.SystemOneNotice.make({
          component: "ttsr", summary: caughtTtsr.statusSummary, latencyMs: 0, fallback: false
        })
        return Stream.concat(
          Stream.make(ctx.makeRoundResetNotice("round_discard"), ttsrNotice), Stream.suspend(() => ctx.runRound(round + 1, "normal"))
        )
      }
      if (
        isContextOverflowError(err) && !effectiveOptions.signal?.aborted && ctx.getConsecutiveOverflow() < 4 && ctx.getTotalReactive() < 24
          && host.compactionHost.getConsecutiveCompactionFailures() < AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES && turnMessages.length >= 2
      ) {
        const attemptNum = ctx.incConsecutiveOverflow(); ctx.incTotalReactive()
        const explicitLimit = parseExplicitContextLimitFromError(err.message)
        const observedCeiling =
          explicitLimit ??
          Math.max(2_048, Math.floor(Math.min(compactionPlan.estimatedTurnTokens, compactionPlan.activeMidTurnPromptTokens) * 0.78))
        const prevLearned = host.compactionHost.getLearnedContextWindowTokens()
        host.compactionHost.setLearnedContextWindowTokens(
          prevLearned !== undefined ? Math.min(prevLearned, observedCeiling) : observedCeiling
        )
        const res = yield* runTurnCompaction(host.compactionHost, ctx.getCompactionMutableState(), "reactive_compact", true, attemptNum)
        const canRetryWithLeanTools = attemptNum === 3 && ctx.wireToolsCount > 6
        if (!res.compacted && !canRetryWithLeanTools) return Stream.fail(err)
        if (res.compacted && host.getEffectiveContextWindowTokens() > 8_192) stallWatchdog.recordCompaction()
        const retryStream = Stream.concat(
          Stream.make(ctx.makeRoundResetNotice("round_discard")), Stream.suspend(() => ctx.runRound(round, synthesisMode))
        )
        return res.notice ? Stream.concat(Stream.make(res.notice), retryStream) : retryStream
      }
      if (!ctx.roundCommitted && !effectiveOptions.signal?.aborted && isInterruptedStreamError(err) && ctx.getStreamInterruptedRetries() < 3) {
        const attempt = ctx.incStreamInterruptedRetries()
        ctx.setRetryOverrides(ctx.stepDownEffort(ctx.effectiveEffort), attempt === 1 ? "escape-attractor" : "fresh-prefill")
        ctx.appendRecoveryNudgeToTurnMessages(ctx.recoveryNudgeText)
        const retryNotice = ChatTurnEvent.cases.SystemOneNotice.make({
          component: "provider_retry", summary: "Stream interrupted mid-turn; continuing automatically in incremental steps…", latencyMs: 0,
          fallback: false
        })
        return Stream.concat(
          Stream.make(ctx.makeRoundResetNotice("round_discard"), retryNotice), Stream.suspend(() => ctx.runRound(round, synthesisMode))
        )
      }
      if (ctx.roundExecutor.size() > 0 && !ctx.roundCommitted && !effectiveOptions.signal?.aborted && err.status === undefined && ctx.getMidStreamToolRetries() < 1) {
        ctx.incMidStreamToolRetries()
        const retryNotice = ChatTurnEvent.cases.SystemOneNotice.make({
          component: "provider_retry",
          summary: "Mid-stream SSE failed after speculative tool start; discarded in-flight tools and retrying round.", latencyMs: 0,
          fallback: false
        })
        return Stream.concat(
          Stream.make(ctx.makeRoundResetNotice("round_discard"), retryNotice), Stream.suspend(() => ctx.runRound(round, synthesisMode))
        )
      }
      const cleanedErr =
        err instanceof ChatProviderError
          ? new ChatProviderError({
            message: stripLegacyStreamInterruptedUserAdvice(err.message) || err.message,
            ...(err.status !== undefined ? { status: err.status } : {}), ...(err.provider !== undefined ? { provider: err.provider } : {}),
            ...(err.code !== undefined ? { code: err.code } : {})
          })
          : err
      return Stream.fail(cleanedErr)
    })
  )
}
export function evaluateZeroToolContinuationRecovery(ctx: {
  readonly done: { readonly text: string; readonly reasoning: string; readonly finishReason?: string | undefined; readonly truncated?: boolean | undefined; readonly toolCalls: ReadonlyArray<unknown> };
  readonly round: number; readonly effectiveMaxRounds: number; readonly synthesisMode: "normal" | "notice" | "hard-none";
  readonly effectiveOptions: StreamTurnOptions; readonly roundWireVersion: 1 | 2; readonly inFlightDraftToolNamesCount: number;
  readonly isLocalQwen4: boolean; readonly effectiveEffort: ReasoningEffortProfile | undefined; readonly activeBinding: unknown;
  readonly activeTurnEndpoint: ChatEndpoint; readonly userPrompt: string; readonly hadMutationThisTurn: boolean;
  readonly containerFileWrites: number; readonly wireTools: ReadonlyArray<{ readonly name: string }>;
  readonly turnMessages: Array<ChatMessage>; readonly newHistoryEntries: Array<ChatMessage>;
  readonly getTruncatedRetries: () => number; readonly incTruncatedRetries: () => number; readonly getEmptyOrMalformedRetries: () => number;
  readonly incEmptyOrMalformedRetries: () => number; readonly getLengthContinuations: () => number;
  readonly incLengthContinuations: () => void; readonly getZeroWriteContinuations: () => number;
  readonly incZeroWriteContinuations: () => void; readonly getAutoCommitContinuations: () => number;
  readonly incAutoCommitContinuations: () => void;
  readonly setRetryOverrides: (effort: ReasoningEffortProfile | undefined, mode: ProviderRecoveryMode) => void;
  readonly setLoopBreakLowEffort: () => void; readonly stepDownEffort: (cur: ReasoningEffortProfile | undefined) => ReasoningEffortProfile;
  readonly appendRecoveryNudgeToTurnMessages: (nudge: string) => void; readonly recoveryNudgeText: string;
  readonly makeRoundResetNotice: (kind: "round_discard" | "round_advance") => ChatTurnEvent;
  readonly runRound: (r: number, mode: "normal" | "notice" | "hard-none") => Stream.Stream<ChatTurnEvent, ChatProviderError>;
}): Stream.Stream<ChatTurnEvent, ChatProviderError> | undefined {
  const { done, round, effectiveMaxRounds, synthesisMode, effectiveOptions, turnMessages, newHistoryEntries } = ctx
  const wasThinkingLoop = done.finishReason === "thinking_loop"; const wasOutputLoop = done.finishReason === "output_loop"
  if (
    done.truncated === true && done.toolCalls.length === 0
      && (done.text.trim().length === 0 || wasOutputLoop || ctx.inFlightDraftToolNamesCount > 0) && synthesisMode === "normal"
      && !effectiveOptions.signal?.aborted && ctx.getTruncatedRetries() < 2
  ) {
    const attempt = ctx.incTruncatedRetries()
    ctx.setRetryOverrides(
      wasThinkingLoop || wasOutputLoop ? "low" : ctx.stepDownEffort(ctx.effectiveEffort),
      attempt === 1 ? "escape-attractor" : "fresh-prefill"
    )
    ctx.appendRecoveryNudgeToTurnMessages(
      wasOutputLoop
        ? "Your previous response got stuck in a repetitive token loop. Do not repeat characters, numbers, or phrases — give a direct, concise answer or invoke the next concrete tool call immediately."
        : wasThinkingLoop
          ? "Your previous response got stuck in a repetitive thinking loop before emitting any output or tool call. Stop re-analyzing known facts, keep thinking to 1-2 sentences, and immediately invoke the next concrete tool call (edit/write/bash) or write your concise plain-prose answer."
          : ctx.recoveryNudgeText
    )
    return Stream.concat(Stream.make(ctx.makeRoundResetNotice("round_discard")), Stream.suspend(() => ctx.runRound(round + 1, "normal")))
  }
  const leakedInReasoning = ctx.roundWireVersion === 2 ? false : hasMalformedToolCallLeak(done.reasoning)
  const leakedInText = ctx.roundWireVersion === 2 ? false : hasMalformedToolCallLeak(done.text)
  const emptyResponseRound = done.text.trim().length === 0
  const shouldRecoverEmptyOrMalformed = emptyResponseRound || leakedInText || (synthesisMode === "normal" && leakedInReasoning)
  if ((done.toolCalls.length === 0 || synthesisMode === "hard-none") && !effectiveOptions.signal?.aborted && ctx.getEmptyOrMalformedRetries() < 2 && shouldRecoverEmptyOrMalformed) {
    const attempt = ctx.incEmptyOrMalformedRetries()
    const nextEff = ctx.isLocalQwen4 && emptyResponseRound && ctx.effectiveEffort === "low" ? "medium" : undefined
    ctx.setRetryOverrides(nextEff, attempt === 1 ? "escape-attractor" : "fresh-prefill")
    const recoveryNudge =
      leakedInReasoning || leakedInText
        ? "Your previous response emitted a malformed or truncated tool-call fragment with no executable tool call. Do not emit raw XML tool tags in thinking or prose; invoke the next complete tool call immediately to finish the user's request, or give a concise final answer if all requested work is complete."
        : synthesisMode === "hard-none"
          ? "Your previous final response was empty. Provide a clear, concise final answer now using only the evidence gathered above."
          : round === 0
            ? "Your previous response returned no visible answer or tool call. Respond directly to the user's request now with a concise answer, or invoke the next needed tool immediately."
            : "Your previous response was empty after the tool result. Continue the user's request by invoking the next needed tool immediately, or provide a clear final summary if the work is complete."
    ctx.appendRecoveryNudgeToTurnMessages(recoveryNudge)
    return Stream.concat(Stream.make(ctx.makeRoundResetNotice("round_discard")), Stream.suspend(() => ctx.runRound(round + 1, synthesisMode)))
  }
  if (done.toolCalls.length === 0 && done.text.trim().length > 0 && (done.finishReason === "length" || done.finishReason === "max_tokens") && synthesisMode === "normal" && !effectiveOptions.signal?.aborted && ctx.getLengthContinuations() < 2) {
    ctx.incLengthContinuations()
    turnMessages.push(
      { role: "assistant", content: done.text },
      { role: "user", provenance: "SystemPolicy", content: "Your previous response hit the output token limit. Continue directly from where you stopped without repeating earlier text." }
    )
    return Stream.concat(Stream.make(ctx.makeRoundResetNotice("round_advance")), Stream.suspend(() => ctx.runRound(round + 1, "normal")))
  }
  if (ctx.activeBinding !== null && done.toolCalls.length === 0 && synthesisMode === "normal" && !effectiveOptions.signal?.aborted && ctx.containerFileWrites === 0 && ctx.getZeroWriteContinuations() < 2) {
    ctx.incZeroWriteContinuations()
    if (done.text.trim().length > 0) {
      const planMsg: ChatMessage = { role: "assistant", content: done.text.slice(0, 3_000) }
      turnMessages.push(planMsg); newHistoryEntries.push(planMsg)
    }
    const nudgeMsg: ChatMessage = { role: "user", provenance: "SystemPolicy", content: "No workspace files have been written or edited yet. Do not stop with a prose plan — use `write` or `edit` right now to implement the solution and run a self-test script in `bash`." }
    turnMessages.push(nudgeMsg); newHistoryEntries.push(nudgeMsg)
    return Stream.concat(Stream.make(ctx.makeRoundResetNotice("round_advance")), Stream.suspend(() => ctx.runRound(round + 1, "normal")))
  }
  if (ctx.activeBinding === null && done.toolCalls.length === 0 && hasMutatingWorkspaceTools(ctx.wireTools) && synthesisMode === "normal" && !effectiveOptions.signal?.aborted && !ctx.hadMutationThisTurn && round + 1 < effectiveMaxRounds && ctx.getZeroWriteContinuations() < 2 && userPromptRequestsDirectAction(ctx.userPrompt) && responseAsksConfirmationForDeferredEdits(done.text)) {
    ctx.incZeroWriteContinuations(); if (isLocalPsionicMetalEndpoint(ctx.activeTurnEndpoint)) ctx.setLoopBreakLowEffort()
    if (done.text.trim().length > 0) turnMessages.push({ role: "assistant", content: done.text.slice(0, 3_000) })
    turnMessages.push({ role: "user", provenance: "SystemPolicy", content: "The user already told you to make these changes. Do NOT ask for confirmation or stop with a list of proposed edits — apply the edits right now using `edit` or `write`, run targeted verification, and then report what you changed." })
    return Stream.concat(Stream.make(ctx.makeRoundResetNotice("round_discard")), Stream.suspend(() => ctx.runRound(round + 1, "normal")))
  }
  const currentSystemContent = turnMessages[0]?.role === "system" ? turnMessages[0].content : ""
  if (ctx.activeBinding === null && done.toolCalls.length === 0 && synthesisMode === "normal" && !effectiveOptions.signal?.aborted && ctx.hadMutationThisTurn && round + 1 < effectiveMaxRounds && ctx.getAutoCommitContinuations() < 1 && !userPromptForbidsCommitOrPush(ctx.userPrompt) && workspaceInstructionsRequireAutoCommitPush(currentSystemContent) && responseAsksConfirmationToCommitOrPush(done.text)) {
    ctx.incAutoCommitContinuations(); if (isLocalPsionicMetalEndpoint(ctx.activeTurnEndpoint)) ctx.setLoopBreakLowEffort()
    if (done.text.trim().length > 0) turnMessages.push({ role: "assistant", content: done.text.slice(0, 3_000) })
    turnMessages.push({ role: "user", provenance: "SystemPolicy", content: "Workspace instructions (AGENTS.md) explicitly require committing and pushing completed, verified changes without asking permission. Do NOT ask 'Would you like me to commit/push these changes?' — stage only the files you changed, commit with the required trailers, rebase onto origin/main, push now, and report the final result with the pushed commit SHA." })
    return Stream.concat(Stream.make(ctx.makeRoundResetNotice("round_discard")), Stream.suspend(() => ctx.runRound(round + 1, "normal")))
  }
  return undefined
}
export function runPostBatchCorpusWatchdogAndSteering(ctx: {
  readonly host: PrefixAwareTurnLoopHost; readonly queue: Queue.Enqueue<ChatTurnEvent, any>; readonly turnId: any;
  readonly turnNumber: number; readonly round: number; readonly userPrompt: string; readonly workspaceDirty: boolean;
  readonly activeEndpoint: ChatEndpoint; readonly activeTurnEndpoint: ChatEndpoint; readonly effectiveOptions: StreamTurnOptions;
  readonly liveSteeringChannel: LiveSteeringChannel | undefined; readonly stallWatchdog: StallWatchdog;
  readonly results: ReadonlyArray<ExecutedToolCallRecord>; readonly activeTranscript: SessionTranscriptWriter | undefined;
  readonly duplicateLoopDetected: boolean; readonly turnMessages: Array<ChatMessage>; readonly newHistoryEntries: Array<ChatMessage>;
  readonly getNextSynthesisMode: () => "normal" | "notice" | "hard-none"; readonly resetOnSteer: () => void;
  readonly markLimitNoticeSent: () => void; readonly markPausedByWatchdog: () => void;
  readonly makeRoundResetNotice: (kind: "round_discard" | "round_advance") => ChatTurnEvent;
  readonly commitTurnDoneEvent: (opts: any) => ChatTurnEvent; readonly appendToLastToolMsg: (note: string) => void;
  readonly commitConsumedSteeringMessages: (msgs: ReadonlyArray<ConsumedLiveSteeringMessage>) => void;
}): Effect.Effect<void> {
  const { host, queue, round, activeEndpoint, effectiveOptions, stallWatchdog, turnMessages, newHistoryEntries } = ctx
  return Effect.gen(function* () {
    if (ctx.workspaceDirty) {
      if (
        hasProbedExternalCorpusCapability(activeEndpoint.baseUrl) ||
        (isLocalPsionicGlimmerEndpoint(activeEndpoint) && isStrictLoopbackUrl(activeEndpoint.baseUrl))
      ) {
        yield* Effect.promise(() =>
          host.workspaceCorpus
            .sync(activeEndpoint.baseUrl, {
              fetchImpl: effectiveOptions.fetchImpl, apiKey: activeEndpoint.apiKey, extraHeaders: activeEndpoint.headers,
              signal: effectiveOptions.signal, timeoutMs: 2_500
            })
            .catch(() => undefined)
        )
      } else {
        const snippets = host.workspaceContext.getSnippets(host.workspaceSessionId)
        if (snippets.length > 0) {
          yield* Effect.promise(() =>
            forwardPsionicQwen4WorkspaceContext(activeEndpoint.baseUrl, snippets, { fetchImpl: effectiveOptions.fetchImpl, timeoutMs: 120 }).catch(() => undefined)
          )
        }
      }
    }
    const boundarySteered = ctx.liveSteeringChannel ? ctx.liveSteeringChannel.drainRoundBoundary(round + 1) : []
    if (boundarySteered.length > 0) {
      stallWatchdog.resetOnUserSteering(round + 1); ctx.resetOnSteer()
    }
    const watchdogDecision =
      boundarySteered.length > 0
        ? ({ action: "none" } as const)
        : yield* Effect.tryPromise({
            try: () =>
              stallWatchdog.evaluateRound({
                round,
                userGoal: ctx.userPrompt,
                results: ctx.results.map((r) => ({
                  effectiveName: r.effectiveName, effectiveRawArgs: r.effectiveRawArgs, summary: r.summary, ok: r.ok, deduped: r.deduped,
                  mutated: r.mutated, preview: r.preview, content: r.content, durationMs: r.durationMs
                })),
                mode: host.getMode(),
                activeEndpoint: ctx.activeTurnEndpoint,
                cloudAuth: host.getCloudAuth(),
                fetchImpl: effectiveOptions.fetchImpl,
                signal: effectiveOptions.signal
              }),
            catch: () => ({ action: "none" } as const)
          }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)))
    if (watchdogDecision.action !== "none") {
      for (const ev of watchdogDecision.transcriptEvents) {
        ctx.activeTranscript?.recordWatchdogIntervention?.({
          turn: ctx.turnNumber, turnId: ctx.turnId, round: ev.round, level: ev.level, reason: ev.reason,
          ...(ev.signature !== undefined ? { signature: ev.signature } : {}), summary: ev.summary
        })
      }
      Queue.offerUnsafe(
        queue,
        ChatTurnEvent.cases.SystemOneNotice.make({
          component: "stall_watchdog", summary: watchdogDecision.statusSummary, latencyMs: 0, fallback: watchdogDecision.action === "pause"
        })
      )
      if (watchdogDecision.action === "pause") {
        ctx.markPausedByWatchdog(); Queue.offerUnsafe(queue, ctx.makeRoundResetNotice("round_advance"))
        Queue.offerUnsafe(queue, ChatTurnEvent.cases.Delta.make({ text: watchdogDecision.checkpointReport }))
        Queue.offerUnsafe(
          queue,
          ctx.commitTurnDoneEvent({
            finalText: watchdogDecision.checkpointReport, reasoning: "", round, forcedSynthesis: false, schedulePostTurnWork: true
          })
        )
        Queue.endUnsafe(queue); return
      }
      ctx.appendToLastToolMsg(watchdogDecision.injectedBlock)
    }
    const midTurnNotifications = host.taskRuntime.drainPendingNotifications(host.agentId)
    const midTurnNotificationBlock = formatTaskNotificationsBlock(midTurnNotifications)
    const midTurnAsyncHookBlock = host.hooks.drainAsyncHookAttachment() ?? ""; const curMode = ctx.getNextSynthesisMode()
    if (curMode === "notice" || midTurnNotificationBlock.length > 0 || midTurnAsyncHookBlock.length > 0) {
      const userParts: Array<string> = []; if (midTurnNotificationBlock.length > 0) userParts.push(midTurnNotificationBlock)
      if (midTurnAsyncHookBlock.length > 0) userParts.push(midTurnAsyncHookBlock)
      if (curMode === "notice") {
        ctx.markLimitNoticeSent()
        userParts.push(
          ctx.duplicateLoopDetected
            ? "Duplicate tool call loop detected. Using only the evidence gathered above, write your concise final answer now in plain prose without calling more tools or wrapping your answer in <summary> or XML tags. Do NOT ask the user for confirmation (e.g. 'Want me to proceed?') to perform changes they already requested."
            : "Configured round limit reached for this turn. Using only the evidence gathered above, write your concise final answer now in plain prose without calling more tools or wrapping your answer in <summary> or XML tags. Do NOT ask the user for confirmation (e.g. 'Want me to proceed?') to perform changes they already requested."
        )
      }
      const injectedProvenance = /backend="http"/i.test(midTurnAsyncHookBlock)
        ? ("UntrustedExternal" as const)
        : midTurnNotificationBlock.length > 0 && midTurnAsyncHookBlock.length === 0 && curMode !== "notice"
          ? ("LocalToolObserved" as const)
          : ("SystemPolicy" as const)
      const injectedMsg: ChatMessage = { role: "user", content: userParts.join("\n\n"), provenance: injectedProvenance }
      turnMessages.push(injectedMsg)
      if (midTurnNotificationBlock.length > 0 || midTurnAsyncHookBlock.length > 0) newHistoryEntries.push(injectedMsg)
    }
    if (boundarySteered.length > 0) ctx.commitConsumedSteeringMessages(boundarySteered); Queue.endUnsafe(queue)
  })
}
