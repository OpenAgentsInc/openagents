/**
 * Round-level compaction preflight, stream error recovery, zero-tool continuation recovery,
 * and post-batch corpus/watchdog/steering transitions for `ChatSession` turns driven by
 * `TurnLoopService` (`TC-03` / `#14956`).
 */
import { forwardPsionicQwen4WorkspaceContext } from "@openagentsinc/agent/providers/qwen4WorkspaceContext.ts"
import type {
  EngineDrivenRoundStepResult,
  EngineRoundSynthesisMode,
  EngineTurnError
} from "@openagentsinc/agent/psionic-engine/index.ts"
import * as Effect from "effect/Effect"
import type { TurnId } from "../../contracts/ids.ts"
import { isStrictLoopbackUrl } from "../../runtime/loopback.ts"
import { formatTaskNotificationsBlock } from "../../runtime/taskRuntime.ts"
import {
  AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES,
  isContextOverflowError,
  parseExplicitContextLimitFromError,
  runMidTurnCompaction,
  runSpeculativeCutover,
  runTurnCompaction,
  type RoundCompactionPlan,
  type TurnCompactionMutableState
} from "../compaction.ts"
import type { ConsumedLiveSteeringMessage, LiveSteeringChannel } from "../liveSteering.ts"
import {
  ChatProviderError,
  ChatTurnEvent,
  isInterruptedStreamError,
  isLocalPsionicGlimmerEndpoint,
  stripLegacyStreamInterruptedUserAdvice,
  type ChatEndpoint,
  type ChatMessage,
  type ProviderRecoveryMode,
  type ReasoningEffortProfile
} from "../provider.ts"
import type { StreamTurnOptions } from "../sessionTypes.ts"
import type { StallWatchdog } from "../stallWatchdog.ts"
import type { SessionTranscriptWriter } from "../transcript.ts"
import type { TtsrEvaluationDecision } from "../ttsrRules.ts"
import type { PrefixAwareTurnLoopHost } from "../turnSystemOne.ts"
import type { ExecutedToolCallRecord } from "../turnToolExecutor.ts"
import { hasProbedExternalCorpusCapability } from "../workspaceCorpusManager.ts"
import { toEngineProviderError } from "@openagentsinc/agent/psionic-engine/turn/chatTurnEventProjection.ts"
export { evaluateDrivenZeroToolRecovery } from "@openagentsinc/agent/psionic-engine/turn/zeroToolContinuationRecovery.ts"

export function runRoundCompactionPreflightEffect(ctx: {
  readonly host: PrefixAwareTurnLoopHost
  readonly round: number
  readonly compactionPlan: RoundCompactionPlan
  readonly turnMessages: Array<ChatMessage>
  readonly editCountsByFile: Readonly<Record<string, number>>
  readonly stallWatchdog: StallWatchdog
  readonly getCompactionMutableState: () => TurnCompactionMutableState
  readonly getMidTurnCompactsThisTurn: () => number
  readonly noteMidTurnCompacted: () => void
  readonly noteAutoCompacted: () => void
  readonly emitChatEvent: (ev: ChatTurnEvent) => void
}): Effect.Effect<void> {
  const { host, round, compactionPlan, turnMessages, stallWatchdog } = ctx
  return Effect.gen(function* () {
    if (compactionPlan.shouldAttemptMidTurnCompact) {
      const midRes = yield* runMidTurnCompaction(
        host.compactionHost,
        ctx.getCompactionMutableState(),
        {
          reportedBeforeTokens: compactionPlan.activeMidTurnPromptTokens,
          keepRecentRounds: compactionPlan.midTurnKeepRecentRounds,
          editCountsByFile: ctx.editCountsByFile
        }
      )
      if (midRes.compacted) {
        ctx.noteMidTurnCompacted()
        stallWatchdog.recordCompaction()
        if (midRes.notice) {
          ctx.emitChatEvent(midRes.notice as ChatTurnEvent)
        }
        return
      }
      if (
        compactionPlan.shouldProactivelyCompact &&
        ctx.getMidTurnCompactsThisTurn() === 0 &&
        round > compactionPlan.midTurnKeepRecentRounds
      ) {
        host.compactionHost.speculativeCompaction.clearSession(host.workspaceSessionId)
        ctx.noteAutoCompacted()
        const fallbackRes = yield* runTurnCompaction(
          host.compactionHost,
          ctx.getCompactionMutableState(),
          "auto_compact",
          false
        )
        if (fallbackRes.compacted && host.getEffectiveContextWindowTokens() > 8_192) {
          stallWatchdog.recordCompaction()
        }
        if (fallbackRes.notice) {
          ctx.emitChatEvent(fallbackRes.notice as ChatTurnEvent)
        }
      }
      return
    }

    if (compactionPlan.pendingSpeculativeCutover && turnMessages[0]) {
      const specOutcome = compactionPlan.pendingSpeculativeCutover
      const cutoverRes = yield* runSpeculativeCutover(
        host.compactionHost,
        ctx.getCompactionMutableState(),
        specOutcome
      )
      if (!cutoverRes.compacted) return
      ctx.noteAutoCompacted()
      if (host.getEffectiveContextWindowTokens() > 8_192) {
        stallWatchdog.recordCompaction()
      }
      if (cutoverRes.notice) {
        ctx.emitChatEvent(cutoverRes.notice as ChatTurnEvent)
      }
      return
    }

    if (compactionPlan.shouldProactivelyCompact) {
      host.compactionHost.speculativeCompaction.clearSession(host.workspaceSessionId)
      ctx.noteAutoCompacted()
      const res = yield* runTurnCompaction(
        host.compactionHost,
        ctx.getCompactionMutableState(),
        "auto_compact",
        false
      )
      if (res.compacted && host.getEffectiveContextWindowTokens() > 8_192) {
        stallWatchdog.recordCompaction()
      }
      if (res.notice) {
        ctx.emitChatEvent(res.notice as ChatTurnEvent)
      }
    }
  })
}

export function handleDrivenRoundStreamError(ctx: {
  readonly err: ChatProviderError
  readonly host: PrefixAwareTurnLoopHost
  readonly turnId: TurnId
  readonly turnNumber: number
  readonly round: number
  readonly synthesisMode: EngineRoundSynthesisMode
  readonly effectiveOptions: StreamTurnOptions
  readonly effectiveEffort: ReasoningEffortProfile | undefined
  readonly compactionPlan: RoundCompactionPlan
  readonly turnMessages: Array<ChatMessage>
  readonly wireToolsCount: number
  readonly stallWatchdog: StallWatchdog
  readonly roundExecutor: {
    size(): number
    discard(reason: string): Promise<void>
    discardEffect(reason: string): Effect.Effect<void>
  }
  readonly roundToolRunner: { stopAllTools(aborted: boolean): Effect.Effect<void> }
  readonly ttsrStreamDecision:
    | Extract<TtsrEvaluationDecision, { readonly kind: "interrupt_and_retry" }>
    | undefined
  readonly roundCommitted: boolean
  readonly getConsecutiveOverflow: () => number
  readonly incConsecutiveOverflow: () => number
  readonly getTotalReactive: () => number
  readonly incTotalReactive: () => void
  readonly getStreamInterruptedRetries: () => number
  readonly incStreamInterruptedRetries: () => number
  readonly getMidStreamToolRetries: () => number
  readonly incMidStreamToolRetries: () => void
  readonly clearInFlightPartials: () => void
  readonly setRetryOverrides: (effort: ReasoningEffortProfile, mode: ProviderRecoveryMode) => void
  readonly stepDownEffort: (cur: ReasoningEffortProfile | undefined) => ReasoningEffortProfile
  readonly appendRecoveryNudgeToTurnMessages: (nudge: string) => void
  readonly recoveryNudgeText: string
  readonly makeRoundResetNotice: (kind: "round_discard" | "round_advance") => ChatTurnEvent
  readonly getCompactionMutableState: () => TurnCompactionMutableState
  readonly emitChatEvent: (ev: ChatTurnEvent) => void
  readonly onUnrecoverableTurnError: (err: ChatProviderError) => void
}): Effect.Effect<EngineDrivenRoundStepResult, EngineTurnError> {
  const {
    err,
    host,
    round,
    synthesisMode,
    effectiveOptions,
    compactionPlan,
    turnMessages,
    stallWatchdog
  } = ctx
  return Effect.gen(function* () {
    yield* ctx.roundExecutor.discardEffect("stream_error").pipe(Effect.timeoutOption("1500 millis"))
    yield* ctx.roundToolRunner.stopAllTools(Boolean(effectiveOptions.signal?.aborted))

    if (ctx.ttsrStreamDecision && !effectiveOptions.signal?.aborted) {
      const caughtTtsr = ctx.ttsrStreamDecision
      ctx.clearInFlightPartials()
      host.getTranscript()?.recordTtsrTrigger?.({
        turn: ctx.turnNumber,
        turnId: ctx.turnId,
        round: caughtTtsr.triggerEvent.round,
        ruleId: caughtTtsr.triggerEvent.ruleId,
        action: caughtTtsr.triggerEvent.action,
        matchedPreview: caughtTtsr.triggerEvent.matchedPreview
      })
      ctx.appendRecoveryNudgeToTurnMessages(caughtTtsr.reminderBlock)
      ctx.emitChatEvent(ctx.makeRoundResetNotice("round_discard"))
      ctx.emitChatEvent(
        ChatTurnEvent.cases.SystemOneNotice.make({
          component: "ttsr",
          summary: caughtTtsr.statusSummary,
          latencyMs: 0,
          fallback: false
        })
      )
      return {
        kind: "continue",
        nextRound: round + 1,
        nextSynthesisMode: "normal"
      } satisfies EngineDrivenRoundStepResult
    }

    if (
      isContextOverflowError(err) &&
      !effectiveOptions.signal?.aborted &&
      ctx.getConsecutiveOverflow() < 4 &&
      ctx.getTotalReactive() < 24 &&
      host.compactionHost.getConsecutiveCompactionFailures() <
        AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES &&
      turnMessages.length >= 2
    ) {
      const attemptNum = ctx.incConsecutiveOverflow()
      ctx.incTotalReactive()
      const explicitLimit = parseExplicitContextLimitFromError(err.message)
      const observedCeiling =
        explicitLimit ??
        Math.max(
          2_048,
          Math.floor(
            Math.min(compactionPlan.estimatedTurnTokens, compactionPlan.activeMidTurnPromptTokens) *
              0.78
          )
        )
      const prevLearned = host.compactionHost.getLearnedContextWindowTokens()
      host.compactionHost.setLearnedContextWindowTokens(
        prevLearned !== undefined ? Math.min(prevLearned, observedCeiling) : observedCeiling
      )
      const res = yield* runTurnCompaction(
        host.compactionHost,
        ctx.getCompactionMutableState(),
        "reactive_compact",
        true,
        attemptNum
      )
      const canRetryWithLeanTools = attemptNum === 3 && ctx.wireToolsCount > 6
      if (!res.compacted && !canRetryWithLeanTools) {
        ctx.onUnrecoverableTurnError(err)
        return yield* Effect.fail(toEngineProviderError(err, host.getEndpoint().provider))
      }
      if (res.compacted && host.getEffectiveContextWindowTokens() > 8_192) {
        stallWatchdog.recordCompaction()
      }
      if (res.notice) {
        ctx.emitChatEvent(res.notice as ChatTurnEvent)
      }
      ctx.emitChatEvent(ctx.makeRoundResetNotice("round_discard"))
      return {
        kind: "continue",
        nextRound: round,
        nextSynthesisMode: synthesisMode
      } satisfies EngineDrivenRoundStepResult
    }

    if (
      !ctx.roundCommitted &&
      !effectiveOptions.signal?.aborted &&
      isInterruptedStreamError(err) &&
      ctx.getStreamInterruptedRetries() < 3
    ) {
      const attempt = ctx.incStreamInterruptedRetries()
      ctx.setRetryOverrides(
        ctx.stepDownEffort(ctx.effectiveEffort),
        attempt === 1 ? "escape-attractor" : "fresh-prefill"
      )
      ctx.appendRecoveryNudgeToTurnMessages(ctx.recoveryNudgeText)
      ctx.emitChatEvent(ctx.makeRoundResetNotice("round_discard"))
      ctx.emitChatEvent(
        ChatTurnEvent.cases.SystemOneNotice.make({
          component: "provider_retry",
          summary: "Stream interrupted mid-turn; continuing automatically in incremental steps…",
          latencyMs: 0,
          fallback: false
        })
      )
      return {
        kind: "continue",
        nextRound: round,
        nextSynthesisMode: synthesisMode
      } satisfies EngineDrivenRoundStepResult
    }

    if (
      ctx.roundExecutor.size() > 0 &&
      !ctx.roundCommitted &&
      !effectiveOptions.signal?.aborted &&
      err.status === undefined &&
      ctx.getMidStreamToolRetries() < 1
    ) {
      ctx.incMidStreamToolRetries()
      ctx.emitChatEvent(ctx.makeRoundResetNotice("round_discard"))
      ctx.emitChatEvent(
        ChatTurnEvent.cases.SystemOneNotice.make({
          component: "provider_retry",
          summary:
            "Mid-stream SSE failed after speculative tool start; discarded in-flight tools and retrying round.",
          latencyMs: 0,
          fallback: false
        })
      )
      return {
        kind: "continue",
        nextRound: round,
        nextSynthesisMode: synthesisMode
      } satisfies EngineDrivenRoundStepResult
    }

    const cleanedErr =
      err instanceof ChatProviderError
        ? new ChatProviderError({
            message: stripLegacyStreamInterruptedUserAdvice(err.message) || err.message,
            ...(err.status !== undefined ? { status: err.status } : {}),
            ...(err.provider !== undefined ? { provider: err.provider } : {}),
            ...(err.code !== undefined ? { code: err.code } : {})
          })
        : err
    ctx.onUnrecoverableTurnError(cleanedErr)
    return yield* Effect.fail(toEngineProviderError(cleanedErr, host.getEndpoint().provider))
  })
}

export function runPostBatchCorpusWatchdogAndSteeringEffect(ctx: {
  readonly host: PrefixAwareTurnLoopHost
  readonly emitChatEvent: (ev: ChatTurnEvent) => void
  readonly turnId: TurnId
  readonly turnNumber: number
  readonly round: number
  readonly userPrompt: string
  readonly workspaceDirty: boolean
  readonly activeEndpoint: ChatEndpoint
  readonly activeTurnEndpoint: ChatEndpoint
  readonly effectiveOptions: StreamTurnOptions
  readonly liveSteeringChannel: LiveSteeringChannel | undefined
  readonly stallWatchdog: StallWatchdog
  readonly results: ReadonlyArray<ExecutedToolCallRecord>
  readonly activeTranscript: SessionTranscriptWriter | undefined
  readonly duplicateLoopDetected: boolean
  readonly turnMessages: Array<ChatMessage>
  readonly newHistoryEntries: Array<ChatMessage>
  readonly getNextSynthesisMode: () => EngineRoundSynthesisMode
  readonly resetOnSteer: () => void
  readonly markLimitNoticeSent: () => void
  readonly makeRoundResetNotice: (kind: "round_discard" | "round_advance") => ChatTurnEvent
  readonly appendToLastToolMsg: (note: string) => void
  readonly commitConsumedSteeringMessages: (
    msgs: ReadonlyArray<ConsumedLiveSteeringMessage>
  ) => void
}): Effect.Effect<
  | { readonly pausedByWatchdog: true; readonly checkpointReport: string }
  | { readonly pausedByWatchdog: false }
> {
  const {
    host,
    round,
    activeEndpoint,
    effectiveOptions,
    stallWatchdog,
    turnMessages,
    newHistoryEntries
  } = ctx
  return Effect.gen(function* () {
    if (ctx.workspaceDirty) {
      if (
        hasProbedExternalCorpusCapability(activeEndpoint.baseUrl) ||
        (isLocalPsionicGlimmerEndpoint(activeEndpoint) &&
          isStrictLoopbackUrl(activeEndpoint.baseUrl))
      ) {
        yield* Effect.promise(() =>
          host.workspaceCorpus
            .sync(activeEndpoint.baseUrl, {
              fetchImpl: effectiveOptions.fetchImpl,
              apiKey: activeEndpoint.apiKey,
              extraHeaders: activeEndpoint.headers,
              signal: effectiveOptions.signal,
              timeoutMs: 2_500
            })
            .catch(() => undefined)
        )
      } else {
        const snippets = host.workspaceContext.getSnippets(host.workspaceSessionId)
        if (snippets.length > 0) {
          yield* Effect.promise(() =>
            forwardPsionicQwen4WorkspaceContext(activeEndpoint.baseUrl, snippets, {
              fetchImpl: effectiveOptions.fetchImpl,
              timeoutMs: 120
            }).catch(() => undefined)
          )
        }
      }
    }

    const boundarySteered = ctx.liveSteeringChannel
      ? ctx.liveSteeringChannel.drainRoundBoundary(round + 1)
      : []
    if (boundarySteered.length > 0) {
      stallWatchdog.resetOnUserSteering(round + 1)
      ctx.resetOnSteer()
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
                  effectiveName: r.effectiveName,
                  effectiveRawArgs: r.effectiveRawArgs,
                  summary: r.summary,
                  ok: r.ok,
                  deduped: r.deduped,
                  mutated: r.mutated,
                  preview: r.preview,
                  content: r.content,
                  durationMs: r.durationMs
                })),
                mode: host.getMode(),
                activeEndpoint: ctx.activeTurnEndpoint,
                cloudAuth: host.getCloudAuth(),
                fetchImpl: effectiveOptions.fetchImpl,
                signal: effectiveOptions.signal
              }),
            catch: () => ({ action: "none" }) as const
          }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)))

    if (watchdogDecision.action !== "none") {
      for (const ev of watchdogDecision.transcriptEvents) {
        ctx.activeTranscript?.recordWatchdogIntervention?.({
          turn: ctx.turnNumber,
          turnId: ctx.turnId,
          round: ev.round,
          level: ev.level,
          reason: ev.reason,
          ...(ev.signature !== undefined ? { signature: ev.signature } : {}),
          summary: ev.summary
        })
      }
      ctx.emitChatEvent(
        ChatTurnEvent.cases.SystemOneNotice.make({
          component: "stall_watchdog",
          summary: watchdogDecision.statusSummary,
          latencyMs: 0,
          fallback: watchdogDecision.action === "pause"
        })
      )
      if (watchdogDecision.action === "pause") {
        ctx.emitChatEvent(ctx.makeRoundResetNotice("round_advance"))
        ctx.emitChatEvent(
          ChatTurnEvent.cases.Delta.make({ text: watchdogDecision.checkpointReport })
        )
        return {
          pausedByWatchdog: true as const,
          checkpointReport: watchdogDecision.checkpointReport
        }
      }
      ctx.appendToLastToolMsg(watchdogDecision.injectedBlock)
    }

    const midTurnNotifications = host.taskRuntime.drainPendingNotifications(host.agentId)
    const midTurnNotificationBlock = formatTaskNotificationsBlock(midTurnNotifications)
    const midTurnAsyncHookBlock = host.hooks.drainAsyncHookAttachment() ?? ""
    const curMode = ctx.getNextSynthesisMode()

    if (
      curMode === "notice" ||
      midTurnNotificationBlock.length > 0 ||
      midTurnAsyncHookBlock.length > 0
    ) {
      const userParts: Array<string> = []
      if (midTurnNotificationBlock.length > 0) {
        userParts.push(midTurnNotificationBlock)
      }
      if (midTurnAsyncHookBlock.length > 0) {
        userParts.push(midTurnAsyncHookBlock)
      }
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
        : midTurnNotificationBlock.length > 0 &&
            midTurnAsyncHookBlock.length === 0 &&
            curMode !== "notice"
          ? ("LocalToolObserved" as const)
          : ("SystemPolicy" as const)
      const injectedMsg: ChatMessage = {
        role: "user",
        content: userParts.join("\n\n"),
        provenance: injectedProvenance
      }
      turnMessages.push(injectedMsg)
      if (midTurnNotificationBlock.length > 0 || midTurnAsyncHookBlock.length > 0) {
        newHistoryEntries.push(injectedMsg)
      }
    }

    if (boundarySteered.length > 0) {
      ctx.commitConsumedSteeringMessages(boundarySteered)
    }
    return { pausedByWatchdog: false as const }
  })
}

export function handleDecodeRepetitionLoopAbortEffect(ctx: {
  readonly round: number
  readonly incStreamInterruptedRetries: () => void
  readonly clearInFlightPartials: () => void
  readonly discardExecutor: (reason: string) => Effect.Effect<unknown, never, never>
  readonly stopAllTools: (graceful: boolean) => Effect.Effect<void, never, never>
  readonly appendRecoveryNudgeToTurnMessages: (text: string) => void
  readonly makeRoundResetNotice: (kind: "round_discard" | "round_advance") => ChatTurnEvent
  readonly emitChatEvent: (event: ChatTurnEvent) => void
}): Effect.Effect<EngineDrivenRoundStepResult, never, never> {
  return Effect.gen(function* () {
    ctx.incStreamInterruptedRetries()
    ctx.clearInFlightPartials()
    yield* ctx.discardExecutor("zeratul_decode_repetition_loop")
    yield* ctx.stopAllTools(false)
    ctx.appendRecoveryNudgeToTurnMessages(
      "[Decode Loop Guard] Stopped repetitive prose loop. Emit your exact next tool call (e.g. run the verification test or edit) or write your concise final answer now."
    )
    ctx.emitChatEvent(ctx.makeRoundResetNotice("round_discard"))
    ctx.emitChatEvent(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "zeratul:loop_guard",
        summary: "aborted repetitive decode loop; nudging concrete action",
        latencyMs: 0,
        fallback: true
      })
    )
    return {
      kind: "continue",
      nextRound: ctx.round + 1,
      nextSynthesisMode: "normal"
    } satisfies EngineDrivenRoundStepResult
  })
}

export function handleTtsrStreamInterruptEffect(ctx: {
  readonly round: number
  readonly turnNumber: number
  readonly turnId: TurnId
  readonly hardMaxRounds: number | undefined
  readonly lastNonEmptyText: string
  readonly caughtTtsr: Extract<
    TtsrEvaluationDecision,
    { readonly kind: "interrupt_and_retry" }
  >
  readonly transcript: SessionTranscriptWriter | undefined
  readonly clearInFlightPartials: () => void
  readonly discardExecutor: (reason: string) => Effect.Effect<unknown, never, never>
  readonly stopAllTools: (graceful: boolean) => Effect.Effect<void, never, never>
  readonly appendRecoveryNudgeToTurnMessages: (text: string) => void
  readonly makeRoundResetNotice: (kind: "round_discard" | "round_advance") => ChatTurnEvent
  readonly emitChatEvent: (event: ChatTurnEvent) => void
  readonly onHardMaxModelRoundsReached: (() => void) | undefined
  readonly makeDoneStep: (input: {
    readonly finalText: string
    readonly reasoning: string
    readonly round: number
    readonly forcedSynthesis: boolean
    readonly schedulePostTurnWork: boolean
  }) => EngineDrivenRoundStepResult
}): Effect.Effect<EngineDrivenRoundStepResult, never, never> {
  return Effect.gen(function* () {
    ctx.clearInFlightPartials()
    yield* ctx.discardExecutor("ttsr_stream_interrupt")
    yield* ctx.stopAllTools(false)
    ctx.transcript?.recordTtsrTrigger?.({
      turn: ctx.turnNumber,
      turnId: ctx.turnId,
      round: ctx.caughtTtsr.triggerEvent.round,
      ruleId: ctx.caughtTtsr.triggerEvent.ruleId,
      action: ctx.caughtTtsr.triggerEvent.action,
      matchedPreview: ctx.caughtTtsr.triggerEvent.matchedPreview
    })
    ctx.appendRecoveryNudgeToTurnMessages(ctx.caughtTtsr.reminderBlock)
    ctx.emitChatEvent(ctx.makeRoundResetNotice("round_discard"))
    ctx.emitChatEvent(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "ttsr",
        summary: ctx.caughtTtsr.statusSummary,
        latencyMs: 0,
        fallback: false
      })
    )
    if (ctx.hardMaxRounds !== undefined && ctx.round + 1 >= ctx.hardMaxRounds) {
      ctx.onHardMaxModelRoundsReached?.()
      return ctx.makeDoneStep({
        finalText: ctx.lastNonEmptyText,
        reasoning: "",
        round: ctx.round,
        forcedSynthesis: false,
        schedulePostTurnWork: false
      })
    }
    return {
      kind: "continue",
      nextRound: ctx.round + 1,
      nextSynthesisMode: "normal"
    } satisfies EngineDrivenRoundStepResult
  })
}
