import { agentEnvRuntime } from "@openagentsinc/agent/agentEnvConfig.ts"
import { allocateSessionUniqueToolCallId, evaluateDuplicateRoundGuard, responseAsksConfirmationForDeferredEdits, responseAsksConfirmationToCommitOrPush, userPromptForbidsCommitOrPush, userPromptRequestsDirectAction, workspaceInstructionsRequireAutoCommitPush, type DuplicateRoundGuardInput, type DuplicateRoundGuardResult } from "@openagentsinc/agent/psionic-engine/turn/turnHelpers.ts"
import { evaluateZeroToolContinuationRecovery, runPostBatchCorpusWatchdogAndSteering, handleRoundStreamError, runRoundWithCompactionPreflight, wrapTurnStreamWithHooksAndSystemOne } from "./turn/turnStreamWrapper.ts"
export { allocateSessionUniqueToolCallId, evaluateDuplicateRoundGuard, responseAsksConfirmationForDeferredEdits, responseAsksConfirmationToCommitOrPush, userPromptForbidsCommitOrPush, userPromptRequestsDirectAction, workspaceInstructionsRequireAutoCommitPush, type DuplicateRoundGuardInput, type DuplicateRoundGuardResult }
/**
 * Multi-round `streamTurn` execution engine: round-by-round compaction triggers, parallel
 * read-only vs serial mutating tool batch execution, continuation recovery, passive diagnostics,
 * SystemOne routing/briefing integration, and aborted-turn history commit.
 */
import {
  HookRunnerService, SessionEventBus, SessionRunner, ToolPipeline, TurnContextBuilder, TurnStepExecutor, classifyEngineInterruptSource,
  type PsionicEngineServices
} from "@openagentsinc/agent/psionic-engine/index.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Match from "effect/Match"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import { tbenchCapabilities } from "#capabilities/tbench"
import { formatTurnId, makeToolCallId } from "../contracts/ids.ts"
import type { ToolExecutionContext } from "../contracts/tool.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import type { VerifyJudgeDedupState } from "../systemone/containerTactics.ts"
import { toWireToolDefinitions, type WorkspaceTool, type WorkspaceToolContext } from "../tools/workspaceTools.ts"
import { estimateHistoryChars } from "./compaction.ts"
import { evaluateRoundCompactionPlan, updatePostTurnSpeculativeCompaction, type TurnCompactionMutableState } from "./compaction.ts"
import { LiveSteeringChannel, isLiveSteeringChannel, type ConsumedLiveSteeringMessage } from "./liveSteering.ts"
import { resolveActiveDecisionEndpoint } from "./decisionGate.ts"
import { getCachedPsionicServerInfo } from "./localPsionic.ts"
import { isMutatingToolName } from "./permissions.ts"
import { ChatProviderError, ChatTurnEvent, getCachedEndpointServerInfo, isLocalPsionicGlimmerEndpoint, isLocalPsionicMetalEndpoint, isLocalPsionicNemochonkEndpoint, isLocalPsionicQwen4Endpoint, probeEndpointServerInfo, PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY, streamChatTurn, stripTrailingRepetitionLoop, type ChatHarnessMetrics, type ChatMessage, type ChatToolCall, type ChatTurnMetrics, type ChatUsage, type ProviderRecoveryMode, type ReasoningEffortProfile } from "./provider.ts"
import {
  hasMalformedToolCallLeak, mergeHarnessMetrics, resolveRoundReasoningEffort, sanitizeAssistantOutputText, stripMalformedToolCallTags,
  type StreamTurnOptions
} from "./sessionTypes.ts"
import { StreamingToolExecutor, type StreamingToolExecutionInput, type StreamingToolExecutionOutcome } from "./streamingToolExecutor.ts"
import type { PsionicParentForkSnapshot } from "./subagent.ts"
import { MAX_TOOL_CONCURRENCY } from "./toolOutputSpill.ts"
import { parseJsonArgsStrict, resolvePermissionTarget } from "./toolSurfaceAssembler.ts"
import { finalizeAbortedTurnCleanup, initializeTurnContext, recordModelRoundTelemetry, runContainerInLoopTacticsAndAudit, runContainerPreFinishVerifyRepair, schedulePostTurnBackgroundTasks, type PrefixAwareTurnLoopHost } from "./turnSystemOne.ts"
import {
  classifyToolCallForExecutor, executeSingleToolCall, processToolBatchResults, type ExecutedToolCallRecord, type RepeatedToolCallEntry
} from "./turnToolExecutor.ts"
import { StallWatchdog } from "./stallWatchdog.ts"
import { TtsrCoordinator, type TtsrEvaluationDecision } from "./ttsrRules.ts"
import { hasMutatingWorkspaceTools, splitOptionalLeadingSystemMessage, upsertOrPrependLeadingSystemBlock } from "./zeroCoreWireHelpers.ts"
export function runMultiStepTurn(
  host: PrefixAwareTurnLoopHost,
  input: {
    readonly userPrompt: string; readonly baseWireTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>;
    readonly dynamicToolCandidates: ReadonlyArray<WorkspaceTool>; readonly deferredCandidatePool: ReadonlyArray<WorkspaceTool>;
    readonly toolMap: ReadonlyMap<string, WorkspaceTool>; readonly toolContext: ToolExecutionContext & WorkspaceToolContext;
    readonly options: StreamTurnOptions;
  }
): Stream.Stream<ChatTurnEvent, ChatProviderError, PsionicEngineServices> {
  const {
    userPrompt,
    baseWireTools,
    dynamicToolCandidates,
    deferredCandidatePool,
    toolMap,
    toolContext,
    options
  } = input
  return Stream.unwrap(
    Effect.gen(function* () {
      const stepExecutor = yield* TurnStepExecutor; const contextBuilder = yield* TurnContextBuilder
      const toolPipeline = yield* ToolPipeline; const engineHooks = yield* HookRunnerService; const eventBus = yield* SessionEventBus
      const runner = yield* SessionRunner; const sessionId = host.getSessionId()
      let activeCleanupFn: ((signalAborted: boolean) => void) | undefined
      let activeTurnIdForInterrupt: ReturnType<typeof formatTurnId> | undefined; let activeTurnNumberForInterrupt = 0
      let activeRoundForInterrupt = 0; let turnCompletedNormally = false; let abortInterruptHookFired = false
      const pendingSteerInterruptFibers: Array<Fiber.Fiber<unknown, unknown>> = []
      return stepExecutor.runSerializedTurnStream<ChatTurnEvent, ChatProviderError>({
        sessionId,
        signal: options.signal,
        onTurnExit: (exitInfo) =>
          Effect.gen(function* () {
            const cleaned = activeCleanupFn; activeCleanupFn = undefined; cleaned?.(exitInfo.signalAborted || exitInfo.interrupted)
            if (pendingSteerInterruptFibers.length > 0) {
              const fibers = pendingSteerInterruptFibers.splice(0, pendingSteerInterruptFibers.length); yield* Fiber.awaitAll(fibers)
            }
            if (
              !turnCompletedNormally && !abortInterruptHookFired
                && (exitInfo.interrupted || exitInfo.signalAborted || Boolean(options.signal?.aborted))
            ) {
              abortInterruptHookFired = true
              const rawReason =
                options.signal?.aborted && options.signal.reason !== undefined
                  ? String(options.signal.reason)
                  : (exitInfo.interruptReason ?? "turn interrupted")
              const reasonText = rawReason.trim().length > 0 ? rawReason.trim() : "turn interrupted"
              const source =
                options.signal?.aborted && options.signal.reason !== undefined
                  ? classifyEngineInterruptSource(rawReason)
                  : (exitInfo.interruptSource ?? classifyEngineInterruptSource(rawReason))
              yield* engineHooks
                .runInterrupt({
                  sessionId, ...(activeTurnIdForInterrupt !== undefined ? { turnId: activeTurnIdForInterrupt } : {}),
                  ...(activeTurnNumberForInterrupt > 0 ? { turn: activeTurnNumberForInterrupt } : {}), round: activeRoundForInterrupt,
                  reason: reasonText, source, cwd: host.getCwd()
                })
                .pipe(Effect.catchCause(() => Effect.void))
              yield* host.hooks
                .emitInterrupt(
                  {
                    ...(activeTurnIdForInterrupt !== undefined ? { turnId: activeTurnIdForInterrupt } : {}),
                    ...(activeTurnNumberForInterrupt > 0 ? { turn: activeTurnNumberForInterrupt } : {}), round: activeRoundForInterrupt,
                    reason: reasonText, source
                  },
                  { endpoint: host.getEndpoint(), fetchImpl: options.fetchImpl }
                )
                .pipe(Effect.catchCause(() => Effect.void))
            }
          }),
        buildStream: ({ slot, combinedSignal }) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const effectiveOptions: StreamTurnOptions = { ...options, signal: combinedSignal }
              const wireTools: Array<ReturnType<typeof toWireToolDefinitions>[number]> = [...baseWireTools]
              const turnNumber = host.getTurns() + 1; const turnId = formatTurnId(sessionId, turnNumber); activeTurnIdForInterrupt = turnId
              activeTurnNumberForInterrupt = turnNumber; slot.setTurnId(turnId)
              const skillsPreFlight = yield* host.runSkillsTurnPreFlight({ userPrompt, options: effectiveOptions })
              if (skillsPreFlight.cancelled) {
                return Stream.fail(
                  new ChatProviderError({
                    message:
                      skillsPreFlight.cancelMessage ??
                      "Turn cancelled during skill MCP dependency onboarding.",
                    provider: host.getEndpoint().provider,
                    code: "skill_mcp_onboarding_cancelled"
                  })
                )
              }
              const { expanded, memoryPrefetch, turnMessages, newHistoryEntries } =
                yield* contextBuilder
                  .prepareTurnContext({
                    sessionId,
                    turnId,
                    turnNumber,
                    userPrompt: skillsPreFlight.effectiveUserPrompt,
                    build: () =>
                      Effect.sync(() =>
                        initializeTurnContext(host, {
                          turnNumber, turnId, userPrompt: skillsPreFlight.effectiveUserPrompt, rawUserPromptForTranscript: userPrompt,
                          preTurnSkillBlocks: skillsPreFlight.preTurnSkillBlocks, options: effectiveOptions
                        })
                      )
                  })
                  .pipe(
                    Effect.mapError(
                      (err) =>
                        new ChatProviderError({ message: err.message, provider: host.getEndpoint().provider })
                    )
                  )
              let inFlightPartialText = ""; let inFlightPartialReasoning = ""; let inFlightPartialToolCalls: Array<ChatToolCall> = []
              let turnFailedNonAbort = false; const transcriptRecordedToolCallIds = new Set<string>()
              const usedToolCallIds = new Set<string>(
                host.contentReplacementState.seenToolCallIds()
              )
              for (const rec of host.contentReplacementState.entries()) { usedToolCallIds.add(rec.toolCallId) }
              for (const id of host.microCompactState.clearedToolCallIds()) { usedToolCallIds.add(id) }
              const seedToolCallIdsFromMessages = (msgs: ReadonlyArray<ChatMessage>): void => {
                for (const msg of msgs) {
                  if (msg.toolCallId) {
                    usedToolCallIds.add(msg.toolCallId); host.contentReplacementState.markSeenToolCallId(msg.toolCallId)
                  }
                  if (msg.toolCalls) {
                    for (const tc of msg.toolCalls) {
                      if (tc.id) {
                        usedToolCallIds.add(tc.id); host.contentReplacementState.markSeenToolCallId(tc.id)
                      }
                    }
                  }
                }
              }
              seedToolCallIdsFromMessages(host.getHistory()); seedToolCallIdsFromMessages(turnMessages)
              const executedCalls = new Set<string>(); const repeatedToolCalls = new Map<string, RepeatedToolCallEntry>()
              const zeroMatchQueries = new Map<string, number>(); const exhaustiveUnfilteredGreps = new Map<string, string>()
              const liveSteeringChannel = effectiveOptions.liveSteering
                ? isLiveSteeringChannel(effectiveOptions.liveSteering)
                  ? effectiveOptions.liveSteering
                  : new LiveSteeringChannel(effectiveOptions.liveSteering, 0)
                : undefined
              const turnAmbientContext = yield* Effect.context<never>()
              const forkTurnEffect = <A, E>(eff: Effect.Effect<A, E>): Fiber.Fiber<A, E> =>
                agentEnvRuntime.runFork(Effect.provideContext(eff, turnAmbientContext) as Effect.Effect<A, E, never>)
              const commitConsumedSteeringMessages = (
                consumed: ReadonlyArray<ConsumedLiveSteeringMessage>
              ): void => {
                if (consumed.length === 0) return; const steerRound = consumed[0]?.consumedAtRound ?? activeRoundForInterrupt
                const steerFiber = forkTurnEffect(
                  Effect.all(
                    [
                      engineHooks.runInterrupt({
                        sessionId, turnId, turn: turnNumber, round: steerRound, reason: "mid-turn live steering preemption",
                        source: "steer", cwd: host.getCwd()
                      }),
                      host.hooks.emitInterrupt(
                        { turnId, turn: turnNumber, round: steerRound, reason: "mid-turn live steering preemption", source: "steer" },
                        { endpoint: host.getEndpoint(), fetchImpl: effectiveOptions.fetchImpl }
                      )
                    ],
                    { discard: true }
                  )
                )
                pendingSteerInterruptFibers.push(steerFiber); const activeTranscript = host.getTranscript()
                for (const msg of consumed) {
                  const chatMsg: ChatMessage =
                    msg.images && msg.images.length > 0
                      ? { role: "user", content: msg.text, provenance: "UserAuthored", images: [...msg.images] }
                      : { role: "user", content: msg.text, provenance: "UserAuthored" }
                  turnMessages.push(chatMsg); newHistoryEntries.push(chatMsg)
                  activeTranscript?.recordUserPrompt(turnNumber, msg.text, turnId, { steered: true, round: msg.consumedAtRound })
                }
              }
              let totalInput = 0; let totalCachedInput = 0; let sawCachedInput = false; let totalCachedDevice = 0; let totalCachedHost = 0
              let totalCachedL3 = 0; let sawCachedDetails = false; let totalRetractions = 0; let sawRetractions = false; let totalOutput = 0
              host.setIncompleteTurnSnapshot(undefined, undefined); host.setObservedContext(undefined, 0)
              host.setActiveTurnTracking(turnMessages, () => ({
                inputTokens: totalInput, outputTokens: totalOutput, ...(sawCachedInput ? { cachedInputTokens: totalCachedInput } : {})
              }))
              activeCleanupFn = (signalAborted: boolean) => {
                liveSteeringChannel?.restoreDeferredToQueue(); host.setActiveTurnFetchImpl(undefined)
                if (host.getActiveTurnMessages() === turnMessages) {
                  finalizeAbortedTurnCleanup(host, {
                    turnNumber, turnId, turnMessages, newHistoryEntries, inFlightPartialText, inFlightPartialReasoning,
                    inFlightPartialToolCalls, turnFailedNonAbort, signalAborted: signalAborted || Boolean(effectiveOptions.signal?.aborted),
                    commitPartialOnAbort: effectiveOptions.commitPartialOnAbort, totalInput, totalOutput,
                    ...(sawCachedInput ? { totalCachedInput } : {}), transcriptRecordedToolCallIds
                  })
                }
                memoryPrefetch?.dispose()
              }
  let sawUsage = false; let latestMetrics: ChatTurnMetrics | undefined; let aggregatedHarness: ChatHarnessMetrics | undefined
  let lastNonEmptyText = ""; let consecutiveToolErrors = 0; let consecutiveAllDedupedRounds = 0; let lastRoundHadReadOrSearch = false
  let lastRoundMutated = false; let lastRoundBashFailed = false; let limitNoticeSent = false; let activeTurnEndpoint = host.getEndpoint()
  if (
    options.fetchImpl === undefined && activeTurnEndpoint.protocol !== "anthropic" && isStrictLoopbackUrl(activeTurnEndpoint.baseUrl)
      && getCachedPsionicServerInfo(activeTurnEndpoint.baseUrl) === undefined
      && getCachedEndpointServerInfo(activeTurnEndpoint.baseUrl) === undefined
  ) {
    yield* Effect.promise(() =>
      probeEndpointServerInfo(activeTurnEndpoint.baseUrl, activeTurnEndpoint.apiKey, fetch, 500, activeTurnEndpoint.headers).catch(() => undefined)
    )
  }
  let routedEffortOverride: ReasoningEffortProfile | undefined; let truncatedRetries = 0; let streamInterruptedRetries = 0
  let emptyOrMalformedRetries = 0; let midStreamToolRetries = 0; let lengthContinuations = 0; let stopHookActive = false
  let autoCompactsThisTurn = 0; let midTurnCompactsThisTurn = 0; let lastMidTurnCompactRound = Number.NEGATIVE_INFINITY
  let lastReportedPromptTokens: number | undefined; let charsAtLastUsageReport = 0; let consecutiveRoundOverflowAttempts = 0
  let totalReactiveCompactionsThisTurn = 0; let zeroWriteContinuations = 0; let autoCommitContinuations = 0; let containerFileWrites = 0
  let totalToolsExecuted = 0; let consecutiveReadOnlyRounds = 0; let retryEffortOverride: ReasoningEffortProfile | undefined
  let retryRecoveryMode: ProviderRecoveryMode | undefined; let loopBreakEffortOverride: ReasoningEffortProfile | undefined
  let nemotronEffortOverride: ReasoningEffortProfile | undefined; let activeDecisionEndpointForTurn: DecisionEndpoint | undefined
  let containerVerifyRepairPasses = 0; let midTurnAuditDone = false; let lastPhaseTacticRound = -4; let hybridEscalated = false
  let hadToolErrorThisTurn = false; let hadMutationThisTurn = false; let lastToolErrorSummary = ""; const turnStartedAtMs = Date.now()
  const stallWatchdog = new StallWatchdog(host.stallWatchdogOptions)
  const hooksRulesOn = host.getActivePluginSnapshot?.().isPluginEnabled("psionic/core-hooks-rules") !== false
  const ttsrCoordinator = new TtsrCoordinator(hooksRulesOn ? host.ttsrOptions : { ...host.ttsrOptions, enabled: false })
  let pausedByWatchdog = false
  const effectiveTurnBudgetMs =
    effectiveOptions.turnBudgetMs !== undefined && Number.isFinite(effectiveOptions.turnBudgetMs) && effectiveOptions.turnBudgetMs > 0
      ? Math.round(effectiveOptions.turnBudgetMs)
      : (host.turnBudgetMs ?? tbenchCapabilities.parseTurnBudgetMsFromEnv())
  const selftestTelemetry = tbenchCapabilities.createSelftestTelemetryTracker()
  const verifyJudgeDedupState: VerifyJudgeDedupState = { auditPassesUsed: 0, maxAuditPasses: 2 }
  const recentToolLabels: Array<string> = []; const stepZeroInlined = userPrompt.includes("=== INLINE_SOURCE ===")
  const taskSummaryForTactics = (() => {
    const idx = userPrompt.indexOf("Task Instruction:")
    const raw = idx >= 0 ? userPrompt.slice(idx + "Task Instruction:".length) : userPrompt
    const cut = raw.indexOf("[Step-0 Container Snapshot]"); return (cut >= 0 ? raw.slice(0, cut) : raw).trim().slice(0, 900)
  })()
  const stepDownEffort = (current: ReasoningEffortProfile | undefined): ReasoningEffortProfile => {
    if (current === "xhigh") return "high"; if (current === "high") return "medium"; return "low"
  }
  const makeRoundResetNotice = (kind: "round_discard" | "round_advance"): ChatTurnEvent =>
    ChatTurnEvent.cases.SystemOneNotice.make({ component: kind, summary: "", latencyMs: 0, fallback: true })
  const STREAM_INTERRUPTION_RECOVERY_NUDGE =
    "[Stream Interruption Recovery] Your previous response stream was interrupted before completion (timeout or connection reset — commonly triggered when generating one or more large `write`/`edit` tool-call payloads in a single turn). Continue the user's task immediately without asking for confirmation: keep reasoning concise, and if creating or editing large files or multiple documents, write one file per turn (or create a concise initial file `<= 150` lines and expand sections incrementally with `edit`) instead of batching multiple large writes in one response."
  const appendRecoveryNudgeToTurnMessages = (nudge: string): void => {
    const lastMsg = turnMessages[turnMessages.length - 1]
    if (lastMsg && lastMsg.role === "user") {
      if (lastMsg.content.includes(nudge)) return
      turnMessages[turnMessages.length - 1] = { ...lastMsg, content: `${lastMsg.content}\n\n${nudge}` }
      return
    }
    turnMessages.push({ role: "user", content: nudge, provenance: "SystemPolicy" })
  }
  const appendSuffixToCurrentUserTurn = (suffixBlock: string): void => {
    if (suffixBlock.length === 0) return
    for (let idx = turnMessages.length - 1; idx >= 1; idx -= 1) {
      const msg = turnMessages[idx]!
      if (msg.role === "user") {
        turnMessages[idx] = { ...msg, content: `${msg.content}\n\n${suffixBlock}` }
        break
      }
    }
    if (newHistoryEntries[0]?.role === "user") {
      newHistoryEntries[0] = { ...newHistoryEntries[0], content: `${newHistoryEntries[0].content}\n\n${suffixBlock}` }
    }
  }
  let briefingApplied = false
  const injectBriefingIntoTurn = (briefingBlock: string): void => {
    if (briefingApplied || briefingBlock.length === 0) return
    if (isLocalPsionicMetalEndpoint(activeTurnEndpoint) || host.getFrozenSystemPrompt?.() !== undefined) {
      appendSuffixToCurrentUserTurn(briefingBlock); briefingApplied = true; return
    }
    upsertOrPrependLeadingSystemBlock(turnMessages, briefingBlock, PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY); briefingApplied = true
  }
  const getCompactionMutableState = (): TurnCompactionMutableState => ({
    turnId,
    userPrompt,
    activeTurnEndpoint,
    activeDecisionEndpoint: activeDecisionEndpointForTurn,
    turnMessages,
    newHistoryEntries,
    executedCalls,
    repeatedToolCalls,
    zeroMatchQueries,
    exhaustiveUnfilteredGreps,
    resetUsageCounters: () => {
      lastReportedPromptTokens = undefined; charsAtLastUsageReport = 0
    },
    fetchImpl: effectiveOptions.fetchImpl,
    signal: effectiveOptions.signal
  })
  const commitTurnDoneEvent = (doneInput: {
    readonly finalText: string; readonly reasoning: string; readonly reasoningEncryptedContent?: string | undefined;
    readonly reasoningItemId?: string | undefined; readonly round: number; readonly forcedSynthesis: boolean;
    readonly thoughtSignature?: string | undefined; readonly thoughtSignatureModelId?: string | undefined;
    readonly schedulePostTurnWork: boolean;
  }): ChatTurnEvent => {
    turnCompletedNormally = true
    for (const callKey of executedCalls) {
      const toolName = callKey.split(":", 1)[0] ?? callKey
      if (toolName.startsWith("mcp__") || toolMap.get(toolName)?.origin === "mcp") {
        host.recordCapabilityProvenance?.({ kind: "tool", pillLabel: `tool:${toolName}`, capabilityId: toolName })
      }
    }
    const capabilityProvenance = host.finalizeTurnProvenance?.(); const hasVisibleReply = doneInput.finalText.trim().length > 0
    const assistantEntry: ChatMessage = {
      role: "assistant",
      content: doneInput.finalText,
      ...(hasVisibleReply && doneInput.reasoning.length > 0
        ? { reasoningContent: doneInput.reasoning }
        : {}),
      ...(hasVisibleReply && doneInput.reasoningEncryptedContent
        ? { reasoningEncryptedContent: doneInput.reasoningEncryptedContent }
        : {}),
      ...(hasVisibleReply && doneInput.reasoningItemId
        ? { reasoningItemId: doneInput.reasoningItemId }
        : {}),
      ...(doneInput.thoughtSignature ? { thoughtSignature: doneInput.thoughtSignature } : {}),
      ...(doneInput.thoughtSignatureModelId
        ? { thoughtSignatureModelId: doneInput.thoughtSignatureModelId }
        : {})
    }
    newHistoryEntries.push(assistantEntry); inFlightPartialText = ""; inFlightPartialReasoning = ""; inFlightPartialToolCalls = []
    host.getHistory().push(...newHistoryEntries)
    if (doneInput.schedulePostTurnWork) { host.microCompactState.markTurnCompleted(Date.now()) }
    if (host.getActiveTurnMessages() === turnMessages) { host.setActiveTurnTracking(undefined, undefined) } host.incrementTurns()
    if (host.depth === 0) { host.turnSnapshots.finishTurn(turnNumber) }
    if (doneInput.schedulePostTurnWork) {
      updatePostTurnSpeculativeCompaction(host.compactionHost, activeTurnEndpoint, { fetchImpl: effectiveOptions.fetchImpl })
    }
    if (sawUsage) { host.addTokenUsage(totalInput, totalOutput, sawCachedInput ? totalCachedInput : undefined) }
    const observedContextTokens =
      lastReportedPromptTokens !== undefined && lastReportedPromptTokens > 0
        ? lastReportedPromptTokens + Math.max(0, totalOutput)
        : 0
    const usage: ChatUsage | undefined = sawUsage
      ? {
          inputTokens: totalInput,
          outputTokens: totalOutput,
          ...(sawCachedInput ? { cachedInputTokens: totalCachedInput } : {}),
          ...(sawCachedDetails
            ? { cachedTokensDetails: { device: totalCachedDevice, host: totalCachedHost, l3: totalCachedL3 } }
            : {}),
          ...(sawRetractions ? { numRetractions: totalRetractions } : {}),
          ...(observedContextTokens > 0 ? { contextTokens: observedContextTokens } : {})
        }
      : undefined
    const finalDone = {
      turnId,
      text: doneInput.finalText,
      reasoning: doneInput.reasoning,
      ...(doneInput.reasoningEncryptedContent
        ? { reasoningEncryptedContent: doneInput.reasoningEncryptedContent }
        : {}),
      ...(doneInput.reasoningItemId ? { reasoningItemId: doneInput.reasoningItemId } : {}),
      ...(usage !== undefined ? { usage } : {}),
      ...(latestMetrics !== undefined ? { metrics: latestMetrics } : {})
    }
    host.getTranscript()?.recordAssistantTurn({
      turn: turnNumber,
      turnId,
      text: doneInput.finalText,
      reasoning: doneInput.reasoning,
      rounds: doneInput.round + 1,
      forcedSynthesis: doneInput.forcedSynthesis,
      ...(doneInput.thoughtSignature ? { thoughtSignature: doneInput.thoughtSignature } : {}),
      ...(doneInput.thoughtSignatureModelId
        ? { thoughtSignatureModelId: doneInput.thoughtSignatureModelId }
        : {}),
      usage,
      metrics: latestMetrics,
      harness: latestMetrics?.harness,
      ...(capabilityProvenance ? { capabilityProvenance } : {})
    })
    if (doneInput.schedulePostTurnWork) {
      schedulePostTurnBackgroundTasks(host, {
        turnNumber, userPrompt, finalText: doneInput.finalText, editedFiles: selftestTelemetry.snapshot().filesEdited, hadMutationThisTurn,
        hadToolErrorThisTurn, lastToolErrorSummary, activeDecisionEndpointForTurn
      })
    }
    runner.forkBackgroundSync(
      "PsionicEngine.Bus.turnCompleted",
      eventBus.publish({ sessionId, turnId, kind: "turn.completed", payload: { turnNumber, rounds: doneInput.round + 1 } })
    )
    return ChatTurnEvent.cases.Done.make(finalDone)
  }
  const runRound = (
    round: number,
    synthesisMode: "normal" | "notice" | "hard-none"
  ): Stream.Stream<ChatTurnEvent, ChatProviderError> => {
    liveSteeringChannel?.beginRound(round); const lastBriefing = host.getLastTurnBriefing()
    if (
      round > 0 && !briefingApplied && !isLocalPsionicMetalEndpoint(activeTurnEndpoint) && lastBriefing?.briefingBlock
    ) { injectBriefingIntoTurn(lastBriefing.briefingBlock) }
    const compactionPlan = evaluateRoundCompactionPlan(host.compactionHost, {
      round, userPrompt, activeTurnEndpoint, turnMessages, wireToolCount: wireTools.length, lastReportedPromptTokens,
      charsAtLastUsageReport, lastMidTurnCompactRound, midTurnCompactsThisTurn, autoCompactsThisTurn, fetchImpl: effectiveOptions.fetchImpl,
      signal: effectiveOptions.signal
    })
    const executeRoundBody = (): Stream.Stream<ChatTurnEvent, ChatProviderError> =>
      Stream.unwrap(
        Effect.gen(function* () {
      let roundDone:
        | {
          readonly text: string; readonly reasoning: string; readonly reasoningEncryptedContent?: string | undefined;
          readonly reasoningItemId?: string | undefined; readonly toolCalls: ReadonlyArray<ChatToolCall>;
          readonly thoughtSignature?: string | undefined; readonly thoughtSignatureModelId?: string | undefined;
          readonly usage?: ChatUsage | undefined; readonly metrics?: ChatTurnMetrics | undefined;
          readonly finishReason?: string | undefined; readonly truncated?: boolean | undefined;
        }
        | undefined
      const toolChoice: "auto" | "none" | undefined = Match.value(synthesisMode).pipe(
        Match.when("hard-none", () => "none" as const), Match.when("notice", () => "auto" as const), Match.when("normal", () => undefined),
        Match.exhaustive
      )
      const isLocalQwen4 = isLocalPsionicQwen4Endpoint(activeTurnEndpoint)
      const isLocalNemochonk = isLocalPsionicNemochonkEndpoint(activeTurnEndpoint)
      const isLocalGlimmer = isLocalPsionicGlimmerEndpoint(activeTurnEndpoint); const isContainerBound = host.getContainerBinding() !== null
      const baseReasoningEffort = host.getReasoningEffort()
      const roundElapsedFraction =
        effectiveTurnBudgetMs !== undefined && effectiveTurnBudgetMs > 0
          ? Math.max(0, (Date.now() - turnStartedAtMs) / effectiveTurnBudgetMs)
          : undefined
      const effectiveEffort: ReasoningEffortProfile | undefined = isLocalNemochonk
        ? // Mistral 5 v15 places [MODEL_SETTINGS] in the static prefix; never mutate effort mid-turn
          baseReasoningEffort === "auto"
          ? "low"
          : baseReasoningEffort
        : isLocalGlimmer
          ? // Muse Glimmer 1.5 ATEM places `Reasoning strength: N.` inside `<|start|>system`; keep
            baseReasoningEffort === "auto"
            ? "medium"
            : baseReasoningEffort === "off"
              ? "low"
              : baseReasoningEffort
          : baseReasoningEffort === "off"
          ? "off"
          : retryEffortOverride
            ? retryEffortOverride
            : loopBreakEffortOverride && isLocalQwen4
              ? loopBreakEffortOverride
              : nemotronEffortOverride && isContainerBound
                ? nemotronEffortOverride
                : isLocalQwen4
                  ? resolveRoundReasoningEffort({
                      baseEffort:
                        baseReasoningEffort === "auto" && routedEffortOverride !== undefined && !isContainerBound
                          ? routedEffortOverride
                          : baseReasoningEffort,
                      round,
                      synthesisMode,
                      consecutiveToolErrors,
                      lastRoundHadReadOrSearch: isContainerBound ? false : lastRoundHadReadOrSearch,
                      lastRoundMutated,
                      lastRoundBashFailed,
                      elapsedFraction: roundElapsedFraction
                    })
                  : baseReasoningEffort === "auto"
                    ? routedEffortOverride
                    : baseReasoningEffort
      if (nemotronEffortOverride !== undefined) nemotronEffortOverride = undefined
      if (loopBreakEffortOverride !== undefined) loopBreakEffortOverride = undefined
      const workspaceSnippets = isLocalQwen4
        ? host.workspaceContext.getSnippets(host.workspaceSessionId)
        : undefined
      const effectiveMaxRounds = host.maxToolRounds
      const canExecuteToolsThisRound =
        synthesisMode !== "hard-none" && !limitNoticeSent && round < effectiveMaxRounds
      const currentPermMode = host.getPermissionMode(); const decisionSettings = host.getDecisionSettings()
      const decisionStore = host.decisionStore; const decisionCwd = host.getCwd(); let roundDecisionEndpoint: DecisionEndpoint | undefined
      let roundForkSnapshot: PsionicParentForkSnapshot | undefined; let roundCommitted = false; activeRoundForInterrupt = round
      const roundExecutedCalls = new Set<string>(); const roundExhaustiveUnfilteredGreps = new Map<string, string>()
      const classifyForRound = (call: ChatToolCall, idx: number) =>
        classifyToolCallForExecutor(call, idx, {
          turnNumber,
          round,
          turnId,
          toolMap,
          deferredCandidatePool,
          activeTurnEndpoint,
          worktreeRoot: host.worktreeRoot,
          evaluateToolPermission: host.evaluateToolPermission,
          isTaintedEscalationSink: (toolName, rawArgs) =>
            toolPipeline.evaluateProvenanceTaintGate({
              toolName, rawArgs, cwd: decisionCwd, permissionMode: currentPermMode, messages: turnMessages
            }).escalated
        })
      let roundTtsrForceApprovalKeys: ReadonlySet<string> | undefined
      const currentRoundSystemPrompt =
        turnMessages[0]?.role === "system" ? turnMessages[0].content : host.getSystemPrompt()
      const roundToolRunner = yield* stepExecutor.makeSupervisedRoundToolRunner<
        StreamingToolExecutionInput<ChatToolCall, ChatTurnEvent>,
        StreamingToolExecutionOutcome<ExecutedToolCallRecord, ChatTurnEvent>
      >({
        executeEffect: (execInput) =>
          executeSingleToolCall(execInput, {
            toolPipeline,
            turnNumber,
            round,
            turnId,
            depth: host.depth,
            toolMap,
            deferredCandidatePool,
            toolContext,
            activeTurnEndpoint,
            mode: host.getMode(),
            cloudAuth: host.getCloudAuth(),
            enableEditAutoRepair: host.enableEditAutoRepair,
            editAutoRepairCaller: host.editAutoRepairCaller,
            stallWatchdog,
            containerBinding: host.getContainerBinding(),
            getCwd: host.getCwd,
            getAdditionalDirs: host.getAdditionalDirs,
            fileStateCache: host.fileStateCache,
            turnSnapshots: host.turnSnapshots,
            goalStore: host.compactionHost.goalStore,
            lspBridge: host.lspBridge,
            nestedInstructionTracker: host.nestedInstructionTracker,
            turnAttachmentTracker: host.turnAttachmentTracker,
            hooks: host.hooks,
            signal: effectiveOptions.signal,
            fetchImpl: effectiveOptions.fetchImpl,
            onApprovalRequest: effectiveOptions.onApprovalRequest,
            getRoundForkSnapshot: () => roundForkSnapshot,
            getAuthorizeDeps: () => ({
              hooks: host.hooks,
              turnId,
              activeTurnEndpoint,
              fetchImpl: effectiveOptions.fetchImpl,
              signal: effectiveOptions.signal,
              cwd: decisionCwd,
              homeDir: host.homeDir,
              sessionId: host.getSessionId(),
              coordinatorMode: host.getCoordinatorMode(),
              containerBinding: host.getContainerBinding(),
              permissionMode: currentPermMode,
              worktreeRoot: host.worktreeRoot,
              recentUserPrompt: userPrompt,
              roundDecisionEndpoint,
              decisionSettings,
              decisionStore,
              onApprovalRequest: effectiveOptions.onApprovalRequest,
              onApprovalRequestEffect: effectiveOptions.onApprovalRequestEffect,
              mailboxApprovalConfig: host.mailboxApprovalConfig,
              getTrustedSkills: host.getTrustedSkills,
              ttsrCoordinator,
              round,
              systemPrompt: currentRoundSystemPrompt,
              forceTtsrApprovalKeys: roundTtsrForceApprovalKeys,
              toolPipeline,
              provenanceMessages: turnMessages,
              onTtsrTrigger: (ev) => {
                host.getTranscript()?.recordTtsrTrigger?.({
                  turn: turnNumber, turnId, round: ev.round, ruleId: ev.ruleId,
                  ...(ev.toolName !== undefined ? { toolName: ev.toolName } : {}), action: ev.action, matchedPreview: ev.matchedPreview
                })
              },
              evaluateToolPermission: host.evaluateToolPermission,
              setPermissionMode: host.setPermissionMode,
              addPermissionRule: host.addPermissionRule,
              removePermissionRule: host.removePermissionRule,
              addSessionAllowRule: host.addSessionAllowRule
            }),
            executedCalls,
            roundExecutedCalls,
            repeatedToolCalls,
            zeroMatchQueries,
            exhaustiveUnfilteredGreps,
            roundExhaustiveUnfilteredGreps,
            markTodoUpdated: () => host.setTodoUpdatedSinceLastTurn(true),
            recordCachedFileContent: host.recordCachedFileContent,
            activateMatchingPathSkills: host.activateMatchingPathSkills,
            recordImplicitSkillToolAccess: host.recordImplicitSkillToolAccess,
            recordToolCallResultMeta: host.recordToolCallResultMeta
          })
      })
      const roundExecutor = new StreamingToolExecutor<
        ExecutedToolCallRecord,
        ChatToolCall,
        ChatTurnEvent
      >({
        maxConcurrency: MAX_TOOL_CONCURRENCY,
        turnSignal: effectiveOptions.signal,
        canDispatchSpeculatively: (call) => {
          const rules = ttsrCoordinator.getActiveRules(toolContext.cwd)
          return !rules.some(
            (r) =>
              r.scope === "tool_call" && r.source !== "builtin"
                && (!r.toolNames || r.toolNames.length === 0 || r.toolNames.includes(call.name))
          )
        },
        onLiveEvent: () => { roundToolRunner.notifyProgress() },
        makeStartEvent: ({ call, index, metadata }) =>
          ChatTurnEvent.cases.ToolCallStart.make({
            id:
              metadata.callId ??
              makeToolCallId(
                call.id.trim().length > 0 ? call.id : `call_${turnNumber}_${round + 1}_${index}`
              ),
            turnId,
            name: call.name,
            summary: metadata.summary ?? "",
            rawArgs: call.arguments
          }),
        makeProgressEvent: (prog) =>
          ChatTurnEvent.cases.ToolCallProgress.make({
            id: prog.callId,
            ...(prog.turnId !== undefined ? { turnId: prog.turnId } : { turnId }),
            name: prog.name,
            detail: prog.detail,
            ...(prog.chunk !== undefined ? { chunk: prog.chunk } : {}),
            ...(prog.stream !== undefined ? { stream: prog.stream } : {}),
            ...(prog.elapsedMs !== undefined ? { elapsedMs: prog.elapsedMs } : {}),
            ...(prog.timeoutMs !== undefined ? { timeoutMs: prog.timeoutMs } : {}),
            ...(prog.totalBytes !== undefined ? { totalBytes: prog.totalBytes } : {}),
            ...(prog.totalLines !== undefined ? { totalLines: prog.totalLines } : {}),
            ...(prog.progressPercent !== undefined
              ? { progressPercent: prog.progressPercent }
              : {})
          }),
        makeCancelledOutcome: ({ call, index, metadata, reason }) => {
          const callId =
            metadata.callId ??
            makeToolCallId(
              call.id.trim().length > 0 ? call.id : `call_${turnNumber}_${round + 1}_${index}`
            )
          const summary = metadata.summary ?? ""
          const event = ChatTurnEvent.cases.ToolCallResult.make({
            id: callId, turnId, name: call.name, summary, preview: "aborted", ok: false, durationMs: 0
          })
          roundToolRunner.notifyProgress()
          return {
            events: [event],
            result: {
              call, effectiveName: call.name, effectiveRawArgs: call.arguments, summary, deduped: false, mutated: false, ok: false,
              preview: "aborted", durationMs: 0, content: `Aborted ${call.name} (${reason}).`
            }
          }
        },
        execute: (execInput) => roundToolRunner.invokeTool(execInput)
      })
      const earlyFinishedRecords: Array<ExecutedToolCallRecord> = []
      const drainEarlyFinished = (): Array<ChatTurnEvent> => {
        const out: Array<ChatTurnEvent> = [...roundExecutor.takeLiveEvents()]
        for (const finished of roundExecutor.takeFinishedResults()) {
          earlyFinishedRecords.push(finished.result); out.push(...finished.events)
        }
        return out
      }
      if (round === 0) {
        const sysMsg = turnMessages[0]?.role === "system" ? turnMessages[0].content : ""
        const resolvedSys = typeof sysMsg === "string" ? sysMsg : ""
        if (host.getFrozenSystemPrompt?.() === undefined || host.getFrozenInlineTools?.() === undefined) {
          host.freezeTurn0Prefix?.(resolvedSys, wireTools)
        }
        host.promptCacheTracker.recordTurn({
          model: activeTurnEndpoint.model, systemPrompt: resolvedSys, tools: wireTools, messages: turnMessages
        })
      }
      const effectiveWireTools =
        consecutiveRoundOverflowAttempts >= 3 && wireTools.length > 6
          ? (() => {
              const core = wireTools.filter((t) => ["bash", "read", "edit", "write", "glob", "grep"].includes(t.name))
              return core.length > 0 ? core : wireTools.slice(0, 6)
            })()
          : wireTools
      inFlightPartialText = ""; inFlightPartialReasoning = ""; inFlightPartialToolCalls = []
      const inFlightDraftToolNames = new Set<string>(); let roundWireVersion: 1 | 2 = 1
      const hasRoundStreamTtsr = ttsrCoordinator.hasStreamTextRules(toolContext.cwd)
      const ttsrStreamAbortController = hasRoundStreamTtsr ? new AbortController() : undefined
      let ttsrStreamDecision: Extract<TtsrEvaluationDecision, { readonly kind: "interrupt_and_retry" }> | undefined
      const baseRoundSignal: AbortSignal | undefined =
        host.apiTimeoutMs !== undefined && host.apiTimeoutMs > 0
          ? effectiveOptions.signal
            ? AbortSignal.any([effectiveOptions.signal, AbortSignal.timeout(host.apiTimeoutMs)])
            : AbortSignal.timeout(host.apiTimeoutMs)
          : effectiveOptions.signal
      const effectiveRoundSignal: AbortSignal | undefined = ttsrStreamAbortController
        ? baseRoundSignal
          ? AbortSignal.any([baseRoundSignal, ttsrStreamAbortController.signal])
          : ttsrStreamAbortController.signal
        : baseRoundSignal
      const currentRecoveryMode = retryRecoveryMode; retryRecoveryMode = undefined
      if (retryEffortOverride !== undefined) retryEffortOverride = undefined
      const readyToolCallsOrdered: Array<{ readonly rawId: string; readonly canonical: ChatToolCall }> = []
      const readyToolCallsByRawId = new Map<string, Array<ChatToolCall>>()
      const mintRoundToolCallId = (rawId: string, slot: number): string => {
        const canonicalId = allocateSessionUniqueToolCallId(rawId, usedToolCallIds, `t${turnNumber}_r${round + 1}_${slot}`)
        host.contentReplacementState.markSeenToolCallId(canonicalId); return canonicalId
      }
      const modelStream = streamChatTurn(activeTurnEndpoint, turnMessages, {
        tools: effectiveWireTools.length > 0 ? effectiveWireTools : wireTools, toolChoice, reasoningEffort: effectiveEffort,
        workspaceSnippets, sessionId: host.getSessionId(),
        ...(currentRecoveryMode !== undefined ? { recoveryMode: currentRecoveryMode } : {}),
        retry: host.getRetryOptionsForEndpoint(activeTurnEndpoint), signal: effectiveRoundSignal, fetchImpl: effectiveOptions.fetchImpl,
        onWireNegotiated: ({ wireVersion }) => { roundWireVersion = wireVersion }
      }).pipe(
        Stream.flatMap((event): Stream.Stream<ChatTurnEvent> => {
          if (ChatTurnEvent.guards.Delta(event)) {
            inFlightPartialText += event.text
            if (hasRoundStreamTtsr && roundWireVersion !== 2 && ttsrStreamDecision === undefined) {
              const streamCheck = ttsrCoordinator.evaluateStreamText({
                cwd: toolContext.cwd, worktreeRoot: host.worktreeRoot, systemPrompt: currentRoundSystemPrompt, userPrompt, round,
                streamText: inFlightPartialText, isPsionicWireV2: false
              })
              if (streamCheck.kind === "interrupt_and_retry") {
                ttsrStreamDecision = streamCheck; ttsrStreamAbortController?.abort("ttsr_stream_interrupt"); return Stream.empty
              }
            }
          } else if (ChatTurnEvent.guards.ReasoningDelta(event)) { inFlightPartialReasoning += event.text } else if (ChatTurnEvent.guards.ToolCallDraft(event)) {
            if (event.name.trim().length > 0) { inFlightDraftToolNames.add(event.name.trim()) }
          }
          if (ChatTurnEvent.guards.Done(event)) {
            consecutiveRoundOverflowAttempts = 0; if (!event.truncated) { streamInterruptedRetries = 0 }
            const rawToolCalls = synthesisMode === "hard-none" ? [] : (event.toolCalls ?? []); const consumedReady = new Set<ChatToolCall>()
            const canonicalToolCalls: Array<ChatToolCall> = rawToolCalls.map((tc, idx) => {
              const ordered = readyToolCallsOrdered[idx]
              if (ordered && ordered.rawId === tc.id && !consumedReady.has(ordered.canonical)) {
                consumedReady.add(ordered.canonical); return ordered.canonical.id === tc.id ? tc : { ...tc, id: ordered.canonical.id }
              }
              const bucket = readyToolCallsByRawId.get(tc.id); const matched = bucket?.find((c) => !consumedReady.has(c))
              if (matched) {
                consumedReady.add(matched); return matched.id === tc.id ? tc : { ...tc, id: matched.id }
              }
              const canonicalId = mintRoundToolCallId(tc.id, idx); return canonicalId === tc.id ? tc : { ...tc, id: canonicalId }
            })
            roundDone = {
              text: event.text, reasoning: event.reasoning, reasoningEncryptedContent: event.reasoningEncryptedContent,
              reasoningItemId: event.reasoningItemId, toolCalls: canonicalToolCalls, thoughtSignature: event.thoughtSignature,
              thoughtSignatureModelId: event.thoughtSignatureModelId, usage: event.usage, metrics: event.metrics,
              finishReason: event.finishReason, truncated: event.truncated
            }
            return Stream.empty
          }
          if (ChatTurnEvent.guards.ToolCallReady(event)) {
            const slot = readyToolCallsOrdered.length; const canonicalId = mintRoundToolCallId(event.call.id, slot)
            const canonicalCall: ChatToolCall =
              canonicalId === event.call.id ? event.call : { ...event.call, id: canonicalId }
            readyToolCallsOrdered.push({ rawId: event.call.id, canonical: canonicalCall })
            const bucket = readyToolCallsByRawId.get(event.call.id) ?? []; bucket.push(canonicalCall)
            readyToolCallsByRawId.set(event.call.id, bucket); inFlightPartialToolCalls.push(canonicalCall)
            if (canExecuteToolsThisRound) {
              const meta = classifyForRound(canonicalCall, roundExecutor.size()); roundExecutor.addTool(canonicalCall, meta)
            }
            const early = drainEarlyFinished(); return early.length > 0 ? Stream.fromIterable(early) : Stream.empty
          }
          const early = canExecuteToolsThisRound ? drainEarlyFinished() : []
          return early.length > 0 ? Stream.fromIterable([...early, event]) : Stream.make(event)
        })
      )
      const afterModel: Stream.Stream<ChatTurnEvent, ChatProviderError> = Stream.suspend(() => {
        if (ttsrStreamDecision && !effectiveOptions.signal?.aborted) {
          const caughtTtsr = ttsrStreamDecision; ttsrStreamDecision = undefined; inFlightPartialText = ""; inFlightPartialReasoning = ""
          inFlightPartialToolCalls = []
          return Stream.unwrap(
            Effect.gen(function* () {
              yield* Effect.promise(() => roundExecutor.discard("ttsr_stream_interrupt")); yield* roundToolRunner.stopAllTools(false)
              host.getTranscript()?.recordTtsrTrigger?.({
                turn: turnNumber, turnId, round: caughtTtsr.triggerEvent.round, ruleId: caughtTtsr.triggerEvent.ruleId,
                action: caughtTtsr.triggerEvent.action, matchedPreview: caughtTtsr.triggerEvent.matchedPreview
              })
              appendRecoveryNudgeToTurnMessages(caughtTtsr.reminderBlock)
              const ttsrNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                component: "ttsr", summary: caughtTtsr.statusSummary, latencyMs: 0, fallback: false
              })
              return Stream.concat(
                Stream.make(makeRoundResetNotice("round_discard"), ttsrNotice), Stream.suspend(() => runRound(round + 1, "normal"))
              )
            })
          )
        }
        const done = roundDone; if (!done) return Stream.empty
        if (done.text.trim().length > 0 && done.finishReason !== "output_loop") {
          lastNonEmptyText =
            roundWireVersion === 2 ? done.text : stripTrailingRepetitionLoop(done.text)
        }
        if (done.usage) {
          sawUsage = true; totalInput += done.usage.inputTokens; totalOutput += done.usage.outputTokens
          if (done.usage.inputTokens > 0) {
            lastReportedPromptTokens = done.usage.inputTokens; charsAtLastUsageReport = estimateHistoryChars(turnMessages)
            host.setObservedContext(done.usage.inputTokens + Math.max(0, done.usage.outputTokens), charsAtLastUsageReport)
          }
          if (done.usage.cachedInputTokens !== undefined) {
            sawCachedInput = true; totalCachedInput += done.usage.cachedInputTokens
          }
          if (done.usage.cachedTokensDetails !== undefined) {
            sawCachedDetails = true; totalCachedDevice += done.usage.cachedTokensDetails.device
            totalCachedHost += done.usage.cachedTokensDetails.host; totalCachedL3 += done.usage.cachedTokensDetails.l3
          }
          if (done.usage.numRetractions !== undefined) {
            sawRetractions = true; totalRetractions += done.usage.numRetractions
          }
          recordModelRoundTelemetry(host, { endpoint: activeTurnEndpoint, turnNumber, round, usage: done.usage })
          runner.forkBackgroundSync(
            "PsionicEngine.Telemetry.roundUsage",
            runner.recordRoundTelemetry({
              sessionId,
              turnNumber,
              round,
              model: activeTurnEndpoint.model,
              provider: activeTurnEndpoint.provider,
              inputTokens: done.usage.inputTokens,
              outputTokens: done.usage.outputTokens,
              ...(done.usage.cachedInputTokens !== undefined
                ? { cachedInputTokens: done.usage.cachedInputTokens }
                : {})
            })
          )
        }
        if (done.metrics) {
          if (done.metrics.wireVersion === 2) { roundWireVersion = 2 }
          if (
            done.metrics.wireVersion === 2 &&
            ((done.metrics.decoderHarnessEvents && done.metrics.decoderHarnessEvents.length > 0) || (done.metrics.numRetractions ?? 0) > 0
              || done.metrics.eosFallback === true || (done.metrics.jumpForwardTokens ?? 0) > 0)
          ) {
            stallWatchdog.recordDecoderTelemetry(
              {
                wireVersion: 2, harnessEvents: done.metrics.decoderHarnessEvents, numRetractions: done.metrics.numRetractions,
                jumpForwardTokens: done.metrics.jumpForwardTokens, eosFallback: done.metrics.eosFallback
              },
              round
            )
          }
          if (done.metrics.harness) { aggregatedHarness = mergeHarnessMetrics(aggregatedHarness, done.metrics.harness) }
          const prevReceipts = latestMetrics?.execVmReceipts ?? []
          const nextReceipts =
            done.metrics.execVmReceipts && done.metrics.execVmReceipts.length > 0
              ? [...prevReceipts, ...done.metrics.execVmReceipts]
              : prevReceipts
          const prevJumpForward = latestMetrics?.jumpForwardTokens
          const nextJumpForward =
            done.metrics.jumpForwardTokens !== undefined
              ? (prevJumpForward ?? 0) + done.metrics.jumpForwardTokens
              : prevJumpForward
          const nextEosFallback =
            latestMetrics?.eosFallback === true || done.metrics.eosFallback === true
              ? true
              : done.metrics.eosFallback ?? latestMetrics?.eosFallback
          const nextRetractedTokens =
            done.metrics.retractedTokens !== undefined ||
            latestMetrics?.retractedTokens !== undefined
              ? (latestMetrics?.retractedTokens ?? 0) + (done.metrics.retractedTokens ?? 0)
              : undefined
          latestMetrics = {
            ...done.metrics, ...(aggregatedHarness !== undefined ? { harness: aggregatedHarness } : {}),
            ...(sawRetractions ? { numRetractions: totalRetractions } : {}),
            ...(nextRetractedTokens !== undefined ? { retractedTokens: nextRetractedTokens } : {}),
            ...(nextJumpForward !== undefined ? { jumpForwardTokens: nextJumpForward } : {}),
            ...(nextEosFallback !== undefined ? { eosFallback: nextEosFallback } : {}),
            ...(nextReceipts.length > 0 ? { execVmReceipts: nextReceipts } : {})
          }
        }
        if (liveSteeringChannel) {
          const liveAccepted = liveSteeringChannel.takeAcceptedForRound()
          if (liveAccepted.length > 0) {
            stallWatchdog.resetOnUserSteering(round + 1); commitConsumedSteeringMessages(liveAccepted)
          }
        }
        if (done.toolCalls.length === 0 || synthesisMode === "hard-none") {
          if (
            hasRoundStreamTtsr && roundWireVersion !== 2 && done.text.length > 0 && synthesisMode === "normal"
          ) {
            const postStreamCheck = ttsrCoordinator.evaluateStreamText({
              cwd: toolContext.cwd, worktreeRoot: host.worktreeRoot, systemPrompt: currentRoundSystemPrompt, userPrompt, round,
              streamText: done.text, isPsionicWireV2: false
            })
            if (postStreamCheck.kind === "interrupt_and_retry") {
              host.getTranscript()?.recordTtsrTrigger?.({
                turn: turnNumber, turnId, round: postStreamCheck.triggerEvent.round, ruleId: postStreamCheck.triggerEvent.ruleId,
                action: postStreamCheck.triggerEvent.action, matchedPreview: postStreamCheck.triggerEvent.matchedPreview
              })
              inFlightPartialText = ""; inFlightPartialReasoning = ""; appendRecoveryNudgeToTurnMessages(postStreamCheck.reminderBlock)
              const ttsrNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                component: "ttsr", summary: postStreamCheck.statusSummary, latencyMs: 0, fallback: false
              })
              return Stream.concat(
                Stream.make(makeRoundResetNotice("round_discard"), ttsrNotice), Stream.suspend(() => runRound(round + 1, "normal"))
              )
            }
          }
          if (
            roundWireVersion === 2 && synthesisMode === "normal" && !effectiveOptions.signal?.aborted &&
            (done.metrics?.eosFallback === true || (done.metrics?.numRetractions ?? 0) > 0
              || (done.metrics?.decoderHarnessEvents?.length ?? 0) > 0)
          ) {
            if (stallWatchdog.hasReachedDecoderThreshold()) {
              return Stream.unwrap(
                Effect.gen(function* () {
                  const dec = yield* Effect.tryPromise({
                    try: () =>
                      stallWatchdog.evaluateRound({
                        round, userGoal: userPrompt, results: [], mode: host.getMode(), activeEndpoint: activeTurnEndpoint,
                        cloudAuth: host.getCloudAuth(), fetchImpl: effectiveOptions.fetchImpl, signal: effectiveOptions.signal
                      }),
                    catch: () => ({ action: "none" } as const)
                  }).pipe(Effect.catch((fb) => Effect.succeed(fb)))
                  if (dec.action === "pause") {
                    for (const ev of dec.transcriptEvents) {
                      host.getTranscript()?.recordWatchdogIntervention?.({
                        turn: turnNumber, turnId, round: ev.round, level: ev.level, reason: ev.reason,
                        ...(ev.signature !== undefined ? { signature: ev.signature } : {}), summary: ev.summary
                      })
                    }
                    const pauseNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                      component: "stall_watchdog", summary: dec.statusSummary, latencyMs: 0, fallback: true
                    })
                    return Stream.make(
                      pauseNotice,
                      makeRoundResetNotice("round_advance"),
                      ChatTurnEvent.cases.Delta.make({ text: dec.checkpointReport }),
                      commitTurnDoneEvent({
                        finalText: dec.checkpointReport, reasoning: "", round, forcedSynthesis: false, schedulePostTurnWork: true
                      })
                    )
                  }
                  if (dec.action === "inject") {
                    for (const ev of dec.transcriptEvents) {
                      host.getTranscript()?.recordWatchdogIntervention?.({
                        turn: turnNumber, turnId, round: ev.round, level: ev.level, reason: ev.reason,
                        ...(ev.signature !== undefined ? { signature: ev.signature } : {}), summary: ev.summary
                      })
                    }
                    appendRecoveryNudgeToTurnMessages(dec.injectedBlock)
                    const injectNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                      component: "stall_watchdog", summary: dec.statusSummary, latencyMs: 0, fallback: false
                    })
                    return Stream.concat(
                      Stream.make(makeRoundResetNotice("round_discard"), injectNotice), Stream.suspend(() => runRound(round + 1, "normal"))
                    )
                  }
                  return finalizeTurnAndEmitDone()
                })
              )
            }
          }
          const activeBinding = host.getContainerBinding()
          const zeroToolRecovery = evaluateZeroToolContinuationRecovery({ done, round, effectiveMaxRounds, synthesisMode, effectiveOptions, roundWireVersion, inFlightDraftToolNamesCount: inFlightDraftToolNames.size, isLocalQwen4, effectiveEffort, activeBinding, activeTurnEndpoint, userPrompt, hadMutationThisTurn, containerFileWrites, wireTools, turnMessages, newHistoryEntries, getTruncatedRetries: () => truncatedRetries, incTruncatedRetries: () => (++truncatedRetries), getEmptyOrMalformedRetries: () => emptyOrMalformedRetries, incEmptyOrMalformedRetries: () => (++emptyOrMalformedRetries), getLengthContinuations: () => lengthContinuations, incLengthContinuations: () => { lengthContinuations += 1 }, getZeroWriteContinuations: () => zeroWriteContinuations, incZeroWriteContinuations: () => { zeroWriteContinuations += 1 }, getAutoCommitContinuations: () => autoCommitContinuations, incAutoCommitContinuations: () => { autoCommitContinuations += 1 }, setRetryOverrides: (effort, mode) => { if (effort !== undefined) retryEffortOverride = effort; retryRecoveryMode = mode }, setLoopBreakLowEffort: () => { loopBreakEffortOverride = "low" }, stepDownEffort, appendRecoveryNudgeToTurnMessages, recoveryNudgeText: STREAM_INTERRUPTION_RECOVERY_NUDGE, makeRoundResetNotice, runRound })
          if (zeroToolRecovery) return zeroToolRecovery
          if (
            activeBinding !== null && done.toolCalls.length === 0 && synthesisMode === "normal" && !effectiveOptions.signal?.aborted
              && (containerFileWrites > 0 || selftestTelemetry.snapshot().filesEdited.length > 0) && containerVerifyRepairPasses < 2
              && tbenchCapabilities.tacticEnablesVerifyRepair(host.getContainerTacticProfile()) && decisionSettings.enabled
          ) {
            const assistantSnapshot = done.text.trim().length > 0 ? done.text : lastNonEmptyText
            const preFinishSnap = selftestTelemetry.snapshot()
            return Stream.unwrap(
              Effect.gen(function* () {
                const outcome = yield* runContainerPreFinishVerifyRepair(host, {
                  activeBinding, activeTurnEndpoint, activeDecisionEndpointForTurn, userPrompt, taskSummaryForTactics, assistantSnapshot,
                  filesEdited: preFinishSnap.filesEdited, latestTestOutput: preFinishSnap.latestTestOutput,
                  roundsSinceLastAppEdit: preFinishSnap.roundsSinceLastAppEdit,
                  suppressTmpSelftestUntilAppEdit: preFinishSnap.suppressTmpSelftestUntilAppEdit, containerVerifyRepairPasses,
                  hybridEscalated, verifyJudgeDedupState, effectiveTurnBudgetMs, turnStartedAtMs, signal: effectiveOptions.signal
                })
                hybridEscalated = outcome.hybridEscalated
                if (outcome.shouldRepair && outcome.repairContent) {
                  containerVerifyRepairPasses += 1; selftestTelemetry.markSuppressTmpSelftestUntilAppEdit()
                  if (assistantSnapshot.trim().length > 0) {
                    const prevAssist: ChatMessage = { role: "assistant", content: assistantSnapshot.slice(0, 2_500) }
                    turnMessages.push(prevAssist); newHistoryEntries.push(prevAssist)
                  }
                  const repairMsg: ChatMessage = { role: "user", content: outcome.repairContent, provenance: "SystemPolicy" }
                  turnMessages.push(repairMsg); newHistoryEntries.push(repairMsg); nemotronEffortOverride = "medium"
                  const nextStream = Stream.concat(
                    Stream.make(makeRoundResetNotice("round_advance")), Stream.suspend(() => runRound(round + 1, "normal"))
                  )
                  return outcome.noticeEvent
                    ? Stream.concat(Stream.make(outcome.noticeEvent), nextStream)
                    : nextStream
                }
                const doneEvent = commitTurnDoneEvent({
                  finalText: assistantSnapshot, reasoning: done.reasoning, reasoningEncryptedContent: done.reasoningEncryptedContent,
                  reasoningItemId: done.reasoningItemId, round, forcedSynthesis: false, thoughtSignature: done.thoughtSignature,
                  thoughtSignatureModelId: done.thoughtSignatureModelId, schedulePostTurnWork: false
                })
                return outcome.noticeEvent
                  ? Stream.make(outcome.noticeEvent, doneEvent)
                  : Stream.make(doneEvent)
              })
            )
          }
          const rawFinalText = done.text.trim().length > 0 ? done.text : lastNonEmptyText
          const finalText =
            roundWireVersion === 2
              ? rawFinalText
              : stripTrailingRepetitionLoop(sanitizeAssistantOutputText(rawFinalText))
          const strippedReasoning =
            roundWireVersion === 2 ? done.reasoning : stripTrailingRepetitionLoop(done.reasoning)
          const cleanFinalReasoning =
            roundWireVersion === 2
              ? strippedReasoning
              : hasMalformedToolCallLeak(strippedReasoning)
                ? stripMalformedToolCallTags(strippedReasoning)
                : strippedReasoning
          const finalizeTurnAndEmitDone = (): Stream.Stream<ChatTurnEvent, ChatProviderError> =>
            Stream.make(
              commitTurnDoneEvent({
                finalText, reasoning: cleanFinalReasoning, reasoningEncryptedContent: done.reasoningEncryptedContent,
                reasoningItemId: done.reasoningItemId, round, forcedSynthesis: synthesisMode !== "normal",
                thoughtSignature: done.thoughtSignature, thoughtSignatureModelId: done.thoughtSignatureModelId, schedulePostTurnWork: true
              })
            )
          if (
            !effectiveOptions.signal?.aborted && synthesisMode !== "hard-none" && round < effectiveMaxRounds
              && liveSteeringChannel?.hasPendingOrDeferred()
          ) {
            const boundarySteered = liveSteeringChannel.drainRoundBoundary(round + 1)
            if (boundarySteered.length > 0) {
              if (finalText.trim().length > 0) {
                const prevAssist: ChatMessage = {
                  role: "assistant",
                  content: finalText,
                  ...(cleanFinalReasoning.length > 0
                    ? { reasoningContent: cleanFinalReasoning }
                    : {}),
                  ...(done.reasoningEncryptedContent
                    ? { reasoningEncryptedContent: done.reasoningEncryptedContent }
                    : {}),
                  ...(done.reasoningItemId ? { reasoningItemId: done.reasoningItemId } : {}),
                  ...(done.thoughtSignature ? { thoughtSignature: done.thoughtSignature } : {}),
                  ...(done.thoughtSignatureModelId
                    ? { thoughtSignatureModelId: done.thoughtSignatureModelId }
                    : {})
                }
                turnMessages.push(prevAssist); newHistoryEntries.push(prevAssist)
                host.getTranscript()?.recordAssistantTurn({
                  turn: turnNumber,
                  turnId,
                  text: finalText,
                  reasoning: cleanFinalReasoning,
                  rounds: round + 1,
                  forcedSynthesis: false,
                  ...(done.thoughtSignature ? { thoughtSignature: done.thoughtSignature } : {}),
                  ...(done.thoughtSignatureModelId
                    ? { thoughtSignatureModelId: done.thoughtSignatureModelId }
                    : {})
                })
              }
              commitConsumedSteeringMessages(boundarySteered); stallWatchdog.resetOnUserSteering(round + 1); limitNoticeSent = false
              consecutiveReadOnlyRounds = 0
              return Stream.concat(Stream.make(makeRoundResetNotice("round_advance")), Stream.suspend(() => runRound(round + 1, "normal")))
            }
          }
          if (!effectiveOptions.signal?.aborted && host.hooks.hasHooksForEvent("Stop")) {
            return Stream.unwrap(
              Effect.gen(function* () {
                const stopHookRes = yield* host.hooks.emitStop(
                  { turnId, turn: turnNumber, text: finalText, stopHookActive, rounds: round + 1 },
                  { endpoint: activeTurnEndpoint, fetchImpl: effectiveOptions.fetchImpl, signal: effectiveOptions.signal }
                )
                const stopBlocked =
                  stopHookRes.composed.decision === "deny" || !stopHookRes.composed.continue
                if (stopBlocked && !stopHookActive) {
                  stopHookActive = true
                  if (finalText.trim().length > 0) {
                    const prevAssist: ChatMessage = { role: "assistant", content: finalText }
                    turnMessages.push(prevAssist)
                    newHistoryEntries.push(prevAssist)
                  }
                  const continuationPrompt =
                    stopHookRes.composed.reason ??
                    stopHookRes.composed.additionalContext ??
                    "Stop hook requested continuation before finishing."
                  const followUpMsg: ChatMessage = { role: "user", content: continuationPrompt, provenance: "SystemPolicy" }
                  turnMessages.push(followUpMsg); newHistoryEntries.push(followUpMsg)
                  return Stream.concat(
                    Stream.make(makeRoundResetNotice("round_advance")), Stream.suspend(() => runRound(round + 1, "normal"))
                  )
                }
                return finalizeTurnAndEmitDone()
              })
            )
          }
          return finalizeTurnAndEmitDone()
        }
        retryEffortOverride = undefined
        if (limitNoticeSent || round >= effectiveMaxRounds) {
          const fallbackReminder =
            "Tool calls are disabled for this final response. Write your concise final answer now in plain prose using only the evidence gathered above — do not wrap your response in <summary> or XML tags."
          const lastMsg = turnMessages[turnMessages.length - 1]
          if (lastMsg && lastMsg.role === "user") {
            turnMessages[turnMessages.length - 1] = { ...lastMsg, content: `${lastMsg.content}\n${fallbackReminder}` }
          } else { turnMessages.push({ role: "user", content: fallbackReminder, provenance: "SystemPolicy" }) }
          return Stream.concat(Stream.make(makeRoundResetNotice("round_advance")), Stream.suspend(() => runRound(round + 1, "hard-none")))
        }
        let pendingTtsrWarningBlocks: ReadonlyArray<string> = []
        const resolvedTtsrCalls = done.toolCalls.flatMap((call) => {
          const baseTool = toolMap.get(call.name); if (!baseTool) return [{ toolName: call.name, rawArgs: call.arguments }]
          const permTarget = resolvePermissionTarget(call, baseTool, deferredCandidatePool, toolMap)
          const parsed = parseJsonArgsStrict(permTarget.effectiveRawArgs)
          return [
            {
              toolName: permTarget.effectiveName, rawArgs: permTarget.effectiveRawArgs, ...(parsed.ok ? { parsedInput: parsed.value } : {})
            }
          ]
        })
        const toolTtsrDecision = ttsrCoordinator.evaluateToolCalls({
          cwd: toolContext.cwd, worktreeRoot: host.worktreeRoot, systemPrompt: currentRoundSystemPrompt, userPrompt, round,
          calls: resolvedTtsrCalls
        })
        if (toolTtsrDecision.kind === "interrupt_and_retry") {
          inFlightPartialText = ""; inFlightPartialReasoning = ""; inFlightPartialToolCalls = []
          return Stream.unwrap(
            Effect.gen(function* () {
              yield* Effect.promise(() => roundExecutor.discard("ttsr_interrupt")); yield* roundToolRunner.stopAllTools(false)
              host.getTranscript()?.recordTtsrTrigger?.({
                turn: turnNumber,
                turnId,
                round: toolTtsrDecision.triggerEvent.round,
                ruleId: toolTtsrDecision.triggerEvent.ruleId,
                ...(toolTtsrDecision.triggerEvent.toolName !== undefined
                  ? { toolName: toolTtsrDecision.triggerEvent.toolName }
                  : {}),
                action: toolTtsrDecision.triggerEvent.action,
                matchedPreview: toolTtsrDecision.triggerEvent.matchedPreview
              })
              appendRecoveryNudgeToTurnMessages(toolTtsrDecision.reminderBlock)
              const ttsrNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                component: "ttsr", summary: toolTtsrDecision.statusSummary, latencyMs: 0, fallback: false
              })
              return Stream.concat(
                Stream.make(makeRoundResetNotice("round_discard"), ttsrNotice), Stream.suspend(() => runRound(round + 1, "normal"))
              )
            })
          )
        }
        if (toolTtsrDecision.kind === "inject_warning") {
          roundTtsrForceApprovalKeys = toolTtsrDecision.approvalRequiredRuleIds
          for (const w of toolTtsrDecision.warnings) {
            host.getTranscript()?.recordTtsrTrigger?.({
              turn: turnNumber,
              turnId,
              round: w.triggerEvent.round,
              ruleId: w.triggerEvent.ruleId,
              ...(w.triggerEvent.toolName !== undefined
                ? { toolName: w.triggerEvent.toolName }
                : {}),
              action: w.triggerEvent.action,
              matchedPreview: w.triggerEvent.matchedPreview
            })
          }
          pendingTtsrWarningBlocks = toolTtsrDecision.warnings
            .filter((w) => w.triggerEvent.action === "inject_warning")
            .map((w) => w.reminderBlock)
        }
        const assistantWithCalls: ChatMessage = {
          role: "assistant",
          content: done.text,
          toolCalls: done.toolCalls,
          ...(done.reasoning.length > 0 ? { reasoningContent: done.reasoning } : {}),
          ...(done.reasoningEncryptedContent
            ? { reasoningEncryptedContent: done.reasoningEncryptedContent }
            : {}),
          ...(done.reasoningItemId ? { reasoningItemId: done.reasoningItemId } : {}),
          ...(done.thoughtSignature ? { thoughtSignature: done.thoughtSignature } : {}),
          ...(done.thoughtSignatureModelId
            ? { thoughtSignatureModelId: done.thoughtSignatureModelId }
            : {})
        }
        turnMessages.push(assistantWithCalls); newHistoryEntries.push(assistantWithCalls); inFlightPartialText = ""
        inFlightPartialReasoning = ""; inFlightPartialToolCalls = []
        let nextSynthesisMode: "normal" | "notice" =
          round + 1 >= effectiveMaxRounds ? "notice" : "normal"
        const activeTranscript = host.getTranscript(); const spillSessionId = activeTranscript?.sessionId ?? host.spillSessionId
        const activeEndpoint = host.getEndpoint(); const cloudApiKey = host.getCloudAuth()?.accessToken
        const currentEffortForGate = host.getReasoningEffort()
        const toolExecutionStream: Stream.Stream<ChatTurnEvent, ChatProviderError> =
          Stream.callback<ChatTurnEvent, ChatProviderError>((queue) =>
            Effect.forkScoped(
              Effect.gen(function* () {
                const forkSplit = splitOptionalLeadingSystemMessage(turnMessages)
                roundForkSnapshot = {
                  provider: activeTurnEndpoint.provider, model: activeTurnEndpoint.model, baseUrl: activeTurnEndpoint.baseUrl,
                  systemPrompt: forkSplit.systemMsg?.content ?? host.getSystemPrompt(),
                  messages: forkSplit.nonSystem.map((m) => ({
                    ...m, ...(m.toolCalls ? { toolCalls: m.toolCalls.map((tc) => ({ ...tc })) } : {})
                  }))
                }
                const hasMutatingCall = done.toolCalls.some((call) => {
                  const t = toolMap.get(call.name); if (!t) return false
                  const permTarget = resolvePermissionTarget(call, t, deferredCandidatePool, toolMap)
                  const parsed = parseJsonArgsStrict(permTarget.effectiveRawArgs)
                  const inputReadOnly = permTarget.effectiveTool.isReadOnly(
                    parsed.ok ? parsed.value : undefined
                  )
                  return isMutatingToolName(permTarget.effectiveName, inputReadOnly)
                })
                const activeDecisionEndpoint =
                  decisionSettings.enabled && (hasMutatingCall || consecutiveToolErrors >= 1)
                    ? yield* resolveActiveDecisionEndpoint(decisionSettings, { cloudApiKey })
                    : undefined
                if (activeDecisionEndpoint) {
                  roundDecisionEndpoint = activeDecisionEndpoint; host.setLastDecisionEndpoint(activeDecisionEndpoint)
                }
                const remainingRecords = yield* stepExecutor.drainRoundToolsMask({
                  executor: roundExecutor,
                  runner: roundToolRunner,
                  alreadyEmittedCount: earlyFinishedRecords.length,
                  toolCalls: done.toolCalls,
                  classify: classifyForRound,
                  onEvent: (ev) => { Queue.offerUnsafe(queue, ev) },
                  userInterrupted: () =>
                    Boolean(effectiveOptions.signal?.aborted) ||
                    slot.getInterruptionReason() !== undefined
                })
                const results: Array<ExecutedToolCallRecord> = [...earlyFinishedRecords, ...remainingRecords]
                for (const k of roundExecutedCalls) executedCalls.add(k)
                for (const [q, prev] of roundExhaustiveUnfilteredGreps) { exhaustiveUnfilteredGreps.set(q, prev) } roundCommitted = true
                const dedupeGuard = evaluateDuplicateRoundGuard({ prevConsecutiveAllDedupedRounds: consecutiveAllDedupedRounds, results })
                consecutiveAllDedupedRounds = dedupeGuard.nextConsecutiveAllDedupedRounds
                const duplicateLoopDetected = dedupeGuard.shouldForceNotice
                if (duplicateLoopDetected) {
                  nextSynthesisMode = "notice"; if (isLocalPsionicMetalEndpoint(activeTurnEndpoint)) { loopBreakEffortOverride = "high" }
                } else if (
                  dedupeGuard.allDeduped &&
                  isLocalPsionicMetalEndpoint(activeTurnEndpoint)
                ) { loopBreakEffortOverride = "high" }
                const currentContainerBinding = host.getContainerBinding()
                const batchOut = yield* processToolBatchResults(host, {
                  toolPipeline, results, turnNumber, turnId, round, toolCwd: toolContext.cwd, spillSessionId, activeEndpoint,
                  activeTurnEndpoint, activeDecisionEndpoint, currentEffortForGate, userPrompt, doneText: done.text,
                  doneReasoning: done.reasoning, doneThoughtSignature: done.thoughtSignature,
                  doneThoughtSignatureModelId: done.thoughtSignatureModelId, zeroMatchQueries, repeatedToolCalls,
                  transcriptRecordedToolCallIds, turnMessages, newHistoryEntries, consecutiveToolErrors, hadMutationThisTurn,
                  hadToolErrorThisTurn, lastToolErrorSummary
                })
                const workspaceDirty = batchOut.workspaceDirty; const roundHadReadOrSearch = batchOut.roundHadReadOrSearch
                const roundMutated = batchOut.roundMutated; const roundBashFailed = batchOut.roundBashFailed
                consecutiveToolErrors = batchOut.consecutiveToolErrors; hadMutationThisTurn = batchOut.hadMutationThisTurn
                hadToolErrorThisTurn = batchOut.hadToolErrorThisTurn; lastToolErrorSummary = batchOut.lastToolErrorSummary
                if (batchOut.loopBreakEffortOverride !== undefined) { loopBreakEffortOverride = batchOut.loopBreakEffortOverride }
                if (host.contextNotesStore) {
                  for (const rec of results) {
                    if (rec.ok && rec.call.name === "bash") {
                      try {
                        const parsed = JSON.parse(rec.call.arguments) as { command?: unknown }
                        if (typeof parsed.command === "string") { host.contextNotesStore.observeVerifiedCommand(parsed.command, true) }
                      } catch {
                      }
                    }
                  }
                }
                const appendToLastToolMsg = (note: string): void => {
                  const lastIdx = turnMessages.length - 1; const prevMsg = turnMessages[lastIdx]
                  if (prevMsg && prevMsg.role === "tool") {
                    turnMessages[lastIdx] = { ...prevMsg, content: `${prevMsg.content}\n\n${note}` }
                  }
                }
                ttsrCoordinator.observeRoundResults(results)
                if (pendingTtsrWarningBlocks.length > 0) { appendToLastToolMsg(pendingTtsrWarningBlocks.join("\n\n")) }
                if (results.length > 0 && host.hooks.hasHooksForEvent("PostToolBatch")) {
                  const postBatchRes = yield* host.hooks.emitPostToolBatch(
                    {
                      turnId,
                      round: round + 1,
                      results: results.map((r) => ({
                        toolName: r.call.name, toolCallId: r.call.id, ok: r.ok, preview: r.preview, mutated: r.mutated,
                        durationMs: r.durationMs
                      })),
                      totalCount: results.length,
                      failureCount: results.filter((r) => !r.ok).length
                    },
                    { endpoint: activeTurnEndpoint, fetchImpl: effectiveOptions.fetchImpl, signal: effectiveOptions.signal }
                  )
                  if (postBatchRes.composed.additionalContext) { appendToLastToolMsg(postBatchRes.composed.additionalContext) }
                }
                lastRoundHadReadOrSearch = roundHadReadOrSearch; lastRoundMutated = roundMutated; lastRoundBashFailed = roundBashFailed
                for (const r of results) {
                  totalToolsExecuted += 1; recentToolLabels.push(`${r.call.name}(${r.summary.slice(0, 48)})${r.ok ? "" : ":ERR"}`)
                  if (recentToolLabels.length > 16) recentToolLabels.shift()
                }
                const roundTelemetry = selftestTelemetry.recordRound(
                  results.map((r) => ({
                    toolName: r.call.name, rawArgs: r.call.arguments, summary: r.summary, ok: r.ok, mutated: r.mutated, content: r.content
                  }))
                )
                const telemetrySnap = selftestTelemetry.snapshot()
                if (roundMutated) {
                  containerFileWrites += 1; consecutiveReadOnlyRounds = 0
                } else { consecutiveReadOnlyRounds += 1 }
                if (currentContainerBinding === null && !hadMutationThisTurn && hasMutatingWorkspaceTools(wireTools)) {
                  const totalCompactionsThisTurn =
                    midTurnCompactsThisTurn + autoCompactsThisTurn + totalReactiveCompactionsThisTurn
                  const wantsDirectAction = userPromptRequestsDirectAction(userPrompt)
                  const approachingCap =
                    wantsDirectAction && effectiveMaxRounds >= 6 && round + 3 === effectiveMaxRounds
                  const shouldNudgeReadOnly = wantsDirectAction
                    ? consecutiveReadOnlyRounds === 6 || consecutiveReadOnlyRounds === 11 || approachingCap
                    : consecutiveReadOnlyRounds === 10 || consecutiveReadOnlyRounds === 16
                  if (shouldNudgeReadOnly) {
                    appendToLastToolMsg(
                      wantsDirectAction
                        ? `[Progress Check] ${consecutiveReadOnlyRounds} consecutive read-only tool rounds elapsed with 0 file edits/writes. ` +
                            "Stop re-reading files you already inspected and apply the requested edits right now with `edit` or `write`. Never stop to ask the user for confirmation to make changes they already requested."
                        : `[Progress Check] ${consecutiveReadOnlyRounds} consecutive read-only tool rounds elapsed with 0 file edits/writes. ` +
                            "Stop re-reading files you already inspected. If the user asked for code changes, apply the edit/write now; if they only asked a question, give your concise final answer in plain prose."
                    )
                    if (isLocalPsionicMetalEndpoint(activeTurnEndpoint)) { loopBreakEffortOverride = "low" }
                  } else if (
                    consecutiveReadOnlyRounds >= 20 && totalCompactionsThisTurn >= 3 && nextSynthesisMode === "normal"
                  ) {
                    nextSynthesisMode = "notice"; if (isLocalPsionicMetalEndpoint(activeTurnEndpoint)) { loopBreakEffortOverride = "low" }
                  }
                }
                const tacticsRes = yield* runContainerInLoopTacticsAndAudit(host, {
                  emitEvent: (ev) => { Queue.offerUnsafe(queue, ev) }, currentContainerBinding, activeTurnEndpoint,
                  activeDecisionEndpointForTurn, userPrompt, taskSummaryForTactics, stepZeroInlined, lastNonEmptyText, round,
                  effectiveMaxRounds, results, recentToolLabels, containerFileWrites, consecutiveReadOnlyRounds, consecutiveToolErrors,
                  roundBashFailed, totalToolsExecuted, lastPhaseTacticRound, midTurnAuditDone, containerVerifyRepairPasses, hybridEscalated,
                  verifyJudgeDedupState, effectiveTurnBudgetMs, turnStartedAtMs, signal: effectiveOptions.signal, telemetrySnap,
                  roundTelemetry, turnMessagesLength: turnMessages.length, appendToLastToolMsg
                })
                lastPhaseTacticRound = tacticsRes.lastPhaseTacticRound
                if (tacticsRes.nemotronEffortOverride !== undefined) { nemotronEffortOverride = tacticsRes.nemotronEffortOverride }
                midTurnAuditDone = tacticsRes.midTurnAuditDone; containerVerifyRepairPasses = tacticsRes.containerVerifyRepairPasses
                hybridEscalated = tacticsRes.hybridEscalated
                if (tacticsRes.markSuppressTmpSelftest) { selftestTelemetry.markSuppressTmpSelftestUntilAppEdit() }
                yield* runPostBatchCorpusWatchdogAndSteering({ host, queue, turnId, turnNumber, round, userPrompt, workspaceDirty, activeEndpoint, activeTurnEndpoint, effectiveOptions, liveSteeringChannel, stallWatchdog, results, activeTranscript, duplicateLoopDetected, turnMessages, newHistoryEntries, getNextSynthesisMode: () => nextSynthesisMode, resetOnSteer: () => { limitNoticeSent = false; nextSynthesisMode = "normal"; consecutiveReadOnlyRounds = 0; consecutiveAllDedupedRounds = 0 }, markLimitNoticeSent: () => { limitNoticeSent = true }, markPausedByWatchdog: () => { pausedByWatchdog = true }, makeRoundResetNotice, commitTurnDoneEvent, appendToLastToolMsg, commitConsumedSteeringMessages })
              })
            )
          )
        return Stream.concat(
          toolExecutionStream,
          Stream.suspend(() =>
            pausedByWatchdog ? Stream.empty : runRound(round + 1, nextSynthesisMode)
          )
        )
      })
      return Stream.concat(modelStream, afterModel).pipe(
        Stream.catch((err) =>
          handleRoundStreamError({ err, host, turnId, turnNumber, round, synthesisMode, effectiveOptions, effectiveEffort, compactionPlan, turnMessages, wireToolsCount: wireTools.length, stallWatchdog, roundExecutor, roundToolRunner, ttsrStreamDecision, roundCommitted, getConsecutiveOverflow: () => consecutiveRoundOverflowAttempts, incConsecutiveOverflow: () => (++consecutiveRoundOverflowAttempts), getTotalReactive: () => totalReactiveCompactionsThisTurn, incTotalReactive: () => { totalReactiveCompactionsThisTurn += 1 }, getStreamInterruptedRetries: () => streamInterruptedRetries, incStreamInterruptedRetries: () => (++streamInterruptedRetries), getMidStreamToolRetries: () => midStreamToolRetries, incMidStreamToolRetries: () => { midStreamToolRetries += 1 }, clearInFlightPartials: () => { inFlightPartialText = ""; inFlightPartialReasoning = ""; inFlightPartialToolCalls = [] }, setRetryOverrides: (effort, mode) => { retryEffortOverride = effort; retryRecoveryMode = mode }, stepDownEffort, appendRecoveryNudgeToTurnMessages, recoveryNudgeText: STREAM_INTERRUPTION_RECOVERY_NUDGE, makeRoundResetNotice, getCompactionMutableState, runRound })
        ),
        Stream.ensuring(
          roundCommitted
            ? Effect.void
            : Effect.promise(() => roundExecutor.discard("stream_ended")).pipe(
                Effect.andThen(
                  roundToolRunner.stopAllTools(Boolean(effectiveOptions.signal?.aborted))
                )
              )
        )
      )
        })
      )
    return runRoundWithCompactionPreflight({
      host,
      round,
      compactionPlan,
      turnMessages,
      editCountsByFile: selftestTelemetry.snapshot().editCountsByFile,
      stallWatchdog,
      getCompactionMutableState,
      getMidTurnCompactsThisTurn: () => midTurnCompactsThisTurn,
      noteMidTurnCompacted: () => {
        lastMidTurnCompactRound = round; midTurnCompactsThisTurn += 1
      },
      noteAutoCompacted: () => { autoCompactsThisTurn += 1 },
      executeRoundBody
    })
  }
  return wrapTurnStreamWithHooksAndSystemOne({ host, turnId, turnNumber, userPrompt, expandedPromptForModel: expanded.promptForModel, attachedPaths: expanded.attachedPaths, dynamicToolCandidates, wireTools, turnMessages, newHistoryEntries, effectiveOptions, memoryPrefetch, skillsPreFlightNotices: skillsPreFlight.notices, injectBriefingIntoTurn, appendSuffixToCurrentUserTurn, getActiveTurnEndpoint: () => activeTurnEndpoint, setActiveTurnEndpoint: (ep) => { activeTurnEndpoint = ep }, setActiveDecisionEndpoint: (ep) => { activeDecisionEndpointForTurn = ep }, setRoutedEffortOverride: (eff) => { routedEffortOverride = eff }, runRoundZero: () => runRound(0, "normal"), markTurnFailedNonAbort: () => { turnFailedNonAbort = true }, hasInFlightAssistantProgress: () => inFlightPartialText.length > 0 || inFlightPartialReasoning.length > 0 || inFlightPartialToolCalls.length > 0 || newHistoryEntries.some((m) => m.role === "assistant"), runActiveCleanup: (aborted) => { const cleaned = activeCleanupFn; activeCleanupFn = undefined; cleaned?.(aborted) } })
            })
          )
      })
    })
  )
}
