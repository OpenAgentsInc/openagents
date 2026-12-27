/**
 * Post-model round completion for `ChatSession` turns driven by `PsionicEngine` `TurnLoopService`
 * (`TC-03` / `#14956`):
 * - Usage/KV-cache/decoder telemetry aggregation
 * - Zero-tool completion path (TTSR post-stream check, Wire v2 StallWatchdog, zero-tool recovery,
 *   container verify-repair, boundary live steering, Stop hooks)
 * - Tool-call completion path (TTSR tool-call check, speculative tool drain, batch processing,
 *   PostToolBatch hooks, read-only progress check, container tactics, post-batch watchdog/steering)
 */
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import type {
  EngineDrivenRoundStepResult,
  EngineRoundSynthesisMode,
  EngineSessionTurnDriver,
  EngineTurnError,
  EngineTurnEvent,
  SupervisedRoundToolRunner,
  ZeratulTurnController
} from "@openagentsinc/agent/psionic-engine/index.ts"
import { resolveTurnExecutionStrategy } from "@openagentsinc/agent/psionic-engine/index.ts"
import {
  reconstructChatUsageAndMetricsFromEngineDone,
  type TurnEventSideMetadataStore
} from "@openagentsinc/agent/psionic-engine/turn/chatTurnEventProjection.ts"
import {
  evaluateDuplicateRoundGuard,
  userPromptRequestsDirectAction
} from "@openagentsinc/agent/psionic-engine/turn/turnHelpers.ts"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { tbenchCapabilities } from "#capabilities/tbench"
import type { TurnId } from "../../contracts/ids.ts"
import type { ToolExecutionContext } from "../../contracts/tool.ts"
import type { VerifyJudgeDedupState } from "../../systemone/containerTactics.ts"
import type {
  toWireToolDefinitions,
  WorkspaceTool,
  WorkspaceToolContext
} from "../../tools/workspaceTools.ts"
import { estimateHistoryChars, updatePostTurnSpeculativeCompaction } from "../compaction.ts"
import { resolveActiveDecisionEndpoint } from "../decisionGate.ts"
import type { ConsumedLiveSteeringMessage, LiveSteeringChannel } from "../liveSteering.ts"
import { isMutatingToolName } from "../permissions.ts"
import {
  ChatTurnEvent,
  isLocalPsionicMetalEndpoint,
  stripTrailingRepetitionLoop,
  type ChatEndpoint,
  type ChatHarnessMetrics,
  type ChatMessage,
  type ChatToolCall,
  type ChatTurnMetrics,
  type ChatUsage,
  type ProviderRecoveryMode,
  type ReasoningEffortProfile
} from "../provider.ts"
import {
  hasMalformedToolCallLeak,
  mergeHarnessMetrics,
  sanitizeAssistantOutputText,
  stripMalformedToolCallTags,
  type StreamTurnOptions
} from "../sessionTypes.ts"
import type { StallWatchdog } from "../stallWatchdog.ts"
import type {
  StreamingToolExecutionInput,
  StreamingToolExecutionOutcome,
  StreamingToolExecutor,
  StreamingToolMetadata
} from "../streamingToolExecutor.ts"
import type { PsionicParentForkSnapshot } from "../subagent.ts"
import { parseJsonArgsStrict, resolvePermissionTarget } from "../toolSurfaceAssembler.ts"
import type { TtsrCoordinator } from "../ttsrRules.ts"
import {
  recordModelRoundTelemetry,
  runContainerInLoopTacticsAndAudit,
  runContainerPreFinishVerifyRepair,
  schedulePostTurnBackgroundTasks,
  type PrefixAwareTurnLoopHost
} from "../turnSystemOne.ts"
import {
  filterLengthTruncatedToolCalls,
  isLengthTruncatedFinishReason,
  processToolBatchResults,
  type ExecutedToolCallRecord,
  type RepeatedToolCallEntry
} from "../turnToolExecutor.ts"
import {
  hasMutatingWorkspaceTools,
  splitOptionalLeadingSystemMessage
} from "../zeroCoreWireHelpers.ts"
import {
  evaluateDrivenZeroToolRecovery,
  runPostBatchCorpusWatchdogAndSteeringEffect
} from "./sessionRoundRecovery.ts"

export interface RoundModelDonePayload {
  readonly text: string
  readonly reasoning: string
  readonly reasoningEncryptedContent?: string | undefined
  readonly reasoningItemId?: string | undefined
  readonly toolCalls: ReadonlyArray<ChatToolCall>
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
  readonly usage?: ChatUsage | undefined
  readonly metrics?: ChatTurnMetrics | undefined
  readonly finishReason?: string | undefined
  readonly truncated?: boolean | undefined
}

export interface SessionDrivenTurnMutableState {
  sawUsage: boolean
  totalInput: number
  totalOutput: number
  sawCachedInput: boolean
  totalCachedInput: number
  sawCachedDetails: boolean
  totalCachedDevice: number
  totalCachedHost: number
  totalCachedL3: number
  sawRetractions: boolean
  totalRetractions: number
  lastReportedPromptTokens: number | undefined
  charsAtLastUsageReport: number
  latestMetrics: ChatTurnMetrics | undefined
  aggregatedHarness: ChatHarnessMetrics | undefined
  lastNonEmptyText: string
  inFlightPartialText: string
  inFlightPartialReasoning: string
  inFlightPartialToolCalls: Array<ChatToolCall>
  truncatedRetries: number
  streamInterruptedRetries: number
  emptyOrMalformedRetries: number
  midStreamToolRetries: number
  lengthContinuations: number
  zeroWriteContinuations: number
  autoCommitContinuations: number
  containerFileWrites: number
  totalToolsExecuted: number
  consecutiveReadOnlyRounds: number
  consecutiveRoundOverflowAttempts: number
  totalReactiveCompactionsThisTurn: number
  autoCompactsThisTurn: number
  midTurnCompactsThisTurn: number
  lastMidTurnCompactRound: number
  retryEffortOverride: ReasoningEffortProfile | undefined
  retryRecoveryMode: ProviderRecoveryMode | undefined
  loopBreakEffortOverride: ReasoningEffortProfile | undefined
  nemotronEffortOverride: ReasoningEffortProfile | undefined
  routedEffortOverride: ReasoningEffortProfile | undefined
  stopHookActive: boolean
  limitNoticeSent: boolean
  consecutiveToolErrors: number
  consecutiveAllDedupedRounds: number
  lastRoundHadReadOrSearch: boolean
  lastRoundMutated: boolean
  lastRoundBashFailed: boolean
  hadMutationThisTurn: boolean
  hadToolErrorThisTurn: boolean
  lastToolErrorSummary: string
  containerVerifyRepairPasses: number
  midTurnAuditDone: boolean
  lastPhaseTacticRound: number
  hybridEscalated: boolean
}

type DriverServices = Parameters<EngineSessionTurnDriver["prepareTurn"]>[0]
type SelftestTracker = ReturnType<typeof tbenchCapabilities.createSelftestTelemetryTracker>

export function completeDrivenModelRound(ctx: {
  readonly host: PrefixAwareTurnLoopHost
  readonly services: DriverServices
  readonly state: SessionDrivenTurnMutableState
  readonly sessionId: ReturnType<PrefixAwareTurnLoopHost["getSessionId"]>
  readonly turnId: TurnId
  readonly turnNumber: number
  readonly round: number
  readonly synthesisMode: EngineRoundSynthesisMode
  readonly userPrompt: string
  readonly effectiveOptions: StreamTurnOptions
  readonly activeTurnEndpoint: ChatEndpoint
  readonly activeDecisionEndpointForTurn: DecisionEndpoint | undefined
  readonly zeratulController?: ZeratulTurnController | undefined
  readonly effectiveEffort: ReasoningEffortProfile | undefined
  readonly isLocalQwen4: boolean
  readonly effectiveMaxRounds: number
  readonly currentRoundSystemPrompt: string
  readonly hasRoundStreamTtsr: boolean
  readonly initialRoundWireVersion: 1 | 2
  readonly inFlightDraftToolNamesCount: number
  readonly done: RoundModelDonePayload | undefined
  readonly wireTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
  readonly deferredCandidatePool: ReadonlyArray<WorkspaceTool>
  readonly toolMap: ReadonlyMap<string, WorkspaceTool>
  readonly toolContext: ToolExecutionContext & WorkspaceToolContext
  readonly turnMessages: Array<ChatMessage>
  readonly newHistoryEntries: Array<ChatMessage>
  readonly executedCalls: Set<string>
  readonly roundExecutedCalls: ReadonlySet<string>
  readonly repeatedToolCalls: Map<string, RepeatedToolCallEntry>
  readonly zeroMatchQueries: Map<string, number>
  readonly exhaustiveUnfilteredGreps: Map<string, string>
  readonly roundExhaustiveUnfilteredGreps: ReadonlyMap<string, string>
  readonly transcriptRecordedToolCallIds: Set<string>
  readonly earlyFinishedRecords: ReadonlyArray<ExecutedToolCallRecord>
  readonly settledRoundToolRecords: ReadonlyMap<string, ExecutedToolCallRecord>
  readonly recentToolLabels: Array<string>
  readonly stallWatchdog: StallWatchdog
  readonly ttsrCoordinator: TtsrCoordinator
  readonly liveSteeringChannel: LiveSteeringChannel | undefined
  readonly selftestTelemetry: SelftestTracker
  readonly verifyJudgeDedupState: VerifyJudgeDedupState
  readonly taskSummaryForTactics: string
  readonly stepZeroInlined: boolean
  readonly effectiveTurnBudgetMs: number | undefined
  readonly turnStartedAtMs: number
  readonly roundExecutor: StreamingToolExecutor<ExecutedToolCallRecord, ChatToolCall, ChatTurnEvent>
  readonly roundToolRunner: SupervisedRoundToolRunner<
    StreamingToolExecutionInput<ChatToolCall, ChatTurnEvent>,
    StreamingToolExecutionOutcome<ExecutedToolCallRecord, ChatTurnEvent>
  >
  readonly classifyForRound: (call: ChatToolCall, index: number) => StreamingToolMetadata
  readonly setRoundDecisionEndpoint: (ep: DecisionEndpoint) => void
  readonly setRoundForkSnapshot: (snap: PsionicParentForkSnapshot) => void
  readonly setRoundTtsrForceApprovalKeys: (keys: ReadonlySet<string> | undefined) => void
  readonly markRoundCommitted: () => void
  readonly stepDownEffort: (cur: ReasoningEffortProfile | undefined) => ReasoningEffortProfile
  readonly recoveryNudgeText: string
  readonly appendRecoveryNudgeToTurnMessages: (nudge: string) => void
  readonly commitConsumedSteeringMessages: (
    msgs: ReadonlyArray<ConsumedLiveSteeringMessage>
  ) => void
  readonly makeRoundResetNotice: (kind: "round_discard" | "round_advance") => ChatTurnEvent
  readonly emitChat: (ev: ChatTurnEvent) => void
  readonly makeDoneStep: (doneInput: {
    readonly finalText: string
    readonly reasoning: string
    readonly reasoningEncryptedContent?: string | undefined
    readonly reasoningItemId?: string | undefined
    readonly round: number
    readonly forcedSynthesis: boolean
    readonly thoughtSignature?: string | undefined
    readonly thoughtSignatureModelId?: string | undefined
    readonly schedulePostTurnWork: boolean
  }) => Extract<EngineDrivenRoundStepResult, { readonly kind: "done" }>
}): Effect.Effect<EngineDrivenRoundStepResult, EngineTurnError> {
  const {
    host,
    services,
    state,
    sessionId,
    turnId,
    turnNumber,
    round,
    synthesisMode,
    userPrompt,
    effectiveOptions,
    activeTurnEndpoint,
    activeDecisionEndpointForTurn,
    effectiveEffort,
    isLocalQwen4,
    effectiveMaxRounds,
    currentRoundSystemPrompt,
    hasRoundStreamTtsr,
    done,
    wireTools,
    deferredCandidatePool,
    toolMap,
    toolContext,
    turnMessages,
    newHistoryEntries,
    stallWatchdog,
    ttsrCoordinator,
    liveSteeringChannel,
    selftestTelemetry,
    emitChat,
    makeRoundResetNotice,
    makeDoneStep
  } = ctx

  return Effect.gen(function* () {
    let roundWireVersion: 1 | 2 = ctx.initialRoundWireVersion
    if (!done) {
      return makeDoneStep({
        finalText: state.lastNonEmptyText,
        reasoning: "",
        round,
        forcedSynthesis: synthesisMode !== "normal",
        schedulePostTurnWork: false
      })
    }

    host.incrementModelRounds?.(1)

    if (done.text.trim().length > 0 && done.finishReason !== "output_loop") {
      state.lastNonEmptyText =
        roundWireVersion === 2 ? done.text : stripTrailingRepetitionLoop(done.text)
    }

    if (done.usage) {
      state.sawUsage = true
      state.totalInput += done.usage.inputTokens
      state.totalOutput += done.usage.outputTokens
      ctx.zeratulController?.recordRoundUsage(done.usage.inputTokens, done.usage.outputTokens)
      if (done.usage.inputTokens > 0) {
        state.lastReportedPromptTokens = done.usage.inputTokens
        state.charsAtLastUsageReport = estimateHistoryChars(turnMessages)
        host.setObservedContext(
          done.usage.inputTokens + Math.max(0, done.usage.outputTokens),
          state.charsAtLastUsageReport
        )
      }
      if (done.usage.cachedInputTokens !== undefined) {
        state.sawCachedInput = true
        state.totalCachedInput += done.usage.cachedInputTokens
      }
      if (done.usage.cachedTokensDetails !== undefined) {
        state.sawCachedDetails = true
        state.totalCachedDevice += done.usage.cachedTokensDetails.device
        state.totalCachedHost += done.usage.cachedTokensDetails.host
        state.totalCachedL3 += done.usage.cachedTokensDetails.l3
      }
      if (done.usage.numRetractions !== undefined) {
        state.sawRetractions = true
        state.totalRetractions += done.usage.numRetractions
      }
      recordModelRoundTelemetry(host, {
        endpoint: activeTurnEndpoint,
        turnNumber,
        round,
        usage: done.usage
      })
      services.runner.forkBackgroundSync(
        "PsionicEngine.Telemetry.roundUsage",
        services.runner.recordRoundTelemetry({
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
      if (done.metrics.wireVersion === 2) {
        roundWireVersion = 2
      }
      if (
        done.metrics.wireVersion === 2 &&
        ((done.metrics.decoderHarnessEvents && done.metrics.decoderHarnessEvents.length > 0) ||
          (done.metrics.numRetractions ?? 0) > 0 ||
          done.metrics.eosFallback === true ||
          (done.metrics.jumpForwardTokens ?? 0) > 0)
      ) {
        stallWatchdog.recordDecoderTelemetry(
          {
            wireVersion: 2,
            harnessEvents: done.metrics.decoderHarnessEvents,
            numRetractions: done.metrics.numRetractions,
            jumpForwardTokens: done.metrics.jumpForwardTokens,
            eosFallback: done.metrics.eosFallback
          },
          round
        )
      }
      if (done.metrics.harness) {
        state.aggregatedHarness = mergeHarnessMetrics(state.aggregatedHarness, done.metrics.harness)
      }
      const prevReceipts = state.latestMetrics?.execVmReceipts ?? []
      const nextReceipts =
        done.metrics.execVmReceipts && done.metrics.execVmReceipts.length > 0
          ? [...prevReceipts, ...done.metrics.execVmReceipts]
          : prevReceipts
      const prevJumpForward = state.latestMetrics?.jumpForwardTokens
      const nextJumpForward =
        done.metrics.jumpForwardTokens !== undefined
          ? (prevJumpForward ?? 0) + done.metrics.jumpForwardTokens
          : prevJumpForward
      const nextEosFallback =
        state.latestMetrics?.eosFallback === true || done.metrics.eosFallback === true
          ? true
          : (done.metrics.eosFallback ?? state.latestMetrics?.eosFallback)
      const nextRetractedTokens =
        done.metrics.retractedTokens !== undefined ||
        state.latestMetrics?.retractedTokens !== undefined
          ? (state.latestMetrics?.retractedTokens ?? 0) + (done.metrics.retractedTokens ?? 0)
          : undefined
      state.latestMetrics = {
        ...done.metrics,
        ...(state.aggregatedHarness !== undefined ? { harness: state.aggregatedHarness } : {}),
        ...(state.sawRetractions ? { numRetractions: state.totalRetractions } : {}),
        ...(nextRetractedTokens !== undefined ? { retractedTokens: nextRetractedTokens } : {}),
        ...(nextJumpForward !== undefined ? { jumpForwardTokens: nextJumpForward } : {}),
        ...(nextEosFallback !== undefined ? { eosFallback: nextEosFallback } : {}),
        ...(nextReceipts.length > 0 ? { execVmReceipts: nextReceipts } : {})
      }
    }

    if (liveSteeringChannel) {
      const liveAccepted = liveSteeringChannel.takeAcceptedForRound()
      if (liveAccepted.length > 0) {
        stallWatchdog.resetOnUserSteering(round + 1)
        ctx.commitConsumedSteeringMessages(liveAccepted)
      }
    }

    const postModelLengthTruncated =
      isLengthTruncatedFinishReason(done.finishReason ?? done.metrics?.stopDetail) ||
      done.truncated === true
    if (postModelLengthTruncated && done.toolCalls.length > 0) {
      state.inFlightPartialToolCalls = []
      yield* ctx.roundExecutor
        .discardEffect("length_truncated_step")
        .pipe(Effect.timeoutOption("1500 millis"))
      yield* ctx.roundToolRunner.stopAllTools(false)
    }
    const admittedRoundToolCalls = filterLengthTruncatedToolCalls(
      done.toolCalls,
      done.finishReason ?? done.metrics?.stopDetail,
      done.truncated
    )

    if (admittedRoundToolCalls.length === 0 || synthesisMode === "hard-none") {
      if (
        hasRoundStreamTtsr &&
        roundWireVersion !== 2 &&
        done.text.length > 0 &&
        synthesisMode === "normal"
      ) {
        const postStreamCheck = ttsrCoordinator.evaluateStreamText({
          cwd: toolContext.cwd,
          worktreeRoot: host.worktreeRoot,
          systemPrompt: currentRoundSystemPrompt,
          userPrompt,
          round,
          streamText: done.text,
          isPsionicWireV2: false
        })
        if (postStreamCheck.kind === "interrupt_and_retry") {
          host.getTranscript()?.recordTtsrTrigger?.({
            turn: turnNumber,
            turnId,
            round: postStreamCheck.triggerEvent.round,
            ruleId: postStreamCheck.triggerEvent.ruleId,
            action: postStreamCheck.triggerEvent.action,
            matchedPreview: postStreamCheck.triggerEvent.matchedPreview
          })
          state.inFlightPartialText = ""
          state.inFlightPartialReasoning = ""
          ctx.appendRecoveryNudgeToTurnMessages(postStreamCheck.reminderBlock)
          emitChat(makeRoundResetNotice("round_discard"))
          emitChat(
            ChatTurnEvent.cases.SystemOneNotice.make({
              component: "ttsr",
              summary: postStreamCheck.statusSummary,
              latencyMs: 0,
              fallback: false
            })
          )
          return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
        }
      }

      const rawFinalText = done.text.trim().length > 0 ? done.text : state.lastNonEmptyText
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

      const finalizeNormalDone = () =>
        makeDoneStep({
          finalText,
          reasoning: cleanFinalReasoning,
          reasoningEncryptedContent: done.reasoningEncryptedContent,
          reasoningItemId: done.reasoningItemId,
          round,
          forcedSynthesis: synthesisMode !== "normal",
          thoughtSignature: done.thoughtSignature,
          thoughtSignatureModelId: done.thoughtSignatureModelId,
          schedulePostTurnWork: true
        })

      if (
        roundWireVersion === 2 &&
        synthesisMode === "normal" &&
        !effectiveOptions.signal?.aborted &&
        (done.metrics?.eosFallback === true ||
          (done.metrics?.numRetractions ?? 0) > 0 ||
          (done.metrics?.decoderHarnessEvents?.length ?? 0) > 0) &&
        stallWatchdog.hasReachedDecoderThreshold()
      ) {
        const dec = yield* Effect.tryPromise({
          try: () =>
            stallWatchdog.evaluateRound({
              round,
              userGoal: userPrompt,
              results: [],
              mode: host.getMode(),
              activeEndpoint: activeTurnEndpoint,
              cloudAuth: host.getCloudAuth(),
              fetchImpl: effectiveOptions.fetchImpl,
              signal: effectiveOptions.signal
            }),
          catch: () => ({ action: "none" }) as const
        }).pipe(Effect.catch((fb) => Effect.succeed(fb)))

        if (dec.action === "pause") {
          for (const ev of dec.transcriptEvents) {
            host.getTranscript()?.recordWatchdogIntervention?.({
              turn: turnNumber,
              turnId,
              round: ev.round,
              level: ev.level,
              reason: ev.reason,
              ...(ev.signature !== undefined ? { signature: ev.signature } : {}),
              summary: ev.summary
            })
          }
          emitChat(
            ChatTurnEvent.cases.SystemOneNotice.make({
              component: "stall_watchdog",
              summary: dec.statusSummary,
              latencyMs: 0,
              fallback: true
            })
          )
          emitChat(makeRoundResetNotice("round_advance"))
          emitChat(ChatTurnEvent.cases.Delta.make({ text: dec.checkpointReport }))
          return makeDoneStep({
            finalText: dec.checkpointReport,
            reasoning: "",
            round,
            forcedSynthesis: false,
            schedulePostTurnWork: true
          })
        }
        if (dec.action === "inject") {
          for (const ev of dec.transcriptEvents) {
            host.getTranscript()?.recordWatchdogIntervention?.({
              turn: turnNumber,
              turnId,
              round: ev.round,
              level: ev.level,
              reason: ev.reason,
              ...(ev.signature !== undefined ? { signature: ev.signature } : {}),
              summary: ev.summary
            })
          }
          ctx.appendRecoveryNudgeToTurnMessages(dec.injectedBlock)
          emitChat(makeRoundResetNotice("round_discard"))
          emitChat(
            ChatTurnEvent.cases.SystemOneNotice.make({
              component: "stall_watchdog",
              summary: dec.statusSummary,
              latencyMs: 0,
              fallback: false
            })
          )
          return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
        }
        return finalizeNormalDone()
      }

      const activeBinding = host.getContainerBinding()
      const decisionSettings = host.getDecisionSettings()
      const zeratulForcedSynthesis = Boolean(
        ctx.zeratulController?.shouldForcePostEscalationSynthesis()
      )
      const effectiveContainerFileWrites = Math.max(
        state.containerFileWrites,
        ctx.zeratulController?.memory.getEditEpoch() ?? 0
      )
      const effectiveHadMutationThisTurn =
        state.hadMutationThisTurn || effectiveContainerFileWrites > 0
      const zeroToolRecovery = evaluateDrivenZeroToolRecovery({
        done: postModelLengthTruncated ? { ...done, toolCalls: [] } : done,
        round,
        effectiveMaxRounds,
        synthesisMode: zeratulForcedSynthesis ? "hard-none" : synthesisMode,
        effectiveOptions,
        roundWireVersion,
        inFlightDraftToolNamesCount: ctx.inFlightDraftToolNamesCount,
        isLocalQwen4,
        effectiveEffort,
        activeBinding,
        activeTurnEndpoint,
        userPrompt,
        hadMutationThisTurn: effectiveHadMutationThisTurn,
        containerFileWrites: effectiveContainerFileWrites,
        wireTools,
        turnMessages,
        newHistoryEntries,
        getTruncatedRetries: () => state.truncatedRetries,
        incTruncatedRetries: () => ++state.truncatedRetries,
        getEmptyOrMalformedRetries: () => state.emptyOrMalformedRetries,
        incEmptyOrMalformedRetries: () => ++state.emptyOrMalformedRetries,
        getLengthContinuations: () => state.lengthContinuations,
        incLengthContinuations: () => {
          state.lengthContinuations += 1
        },
        getZeroWriteContinuations: () => state.zeroWriteContinuations,
        incZeroWriteContinuations: () => {
          state.zeroWriteContinuations += 1
        },
        getAutoCommitContinuations: () => state.autoCommitContinuations,
        incAutoCommitContinuations: () => {
          state.autoCommitContinuations += 1
        },
        setRetryOverrides: (effort, mode) => {
          if (effort !== undefined) state.retryEffortOverride = effort
          state.retryRecoveryMode = mode
        },
        setLoopBreakLowEffort: () => {
          state.loopBreakEffortOverride = "low"
        },
        stepDownEffort: ctx.stepDownEffort,
        appendRecoveryNudgeToTurnMessages: ctx.appendRecoveryNudgeToTurnMessages,
        recoveryNudgeText: ctx.recoveryNudgeText,
        makeRoundResetNotice,
        emitChatEvent: emitChat
      })
      if (zeroToolRecovery) {
        ctx.zeratulController?.memory.setPendingVerifyDirective("Invoke the required tool (`edit`, `write`, `bash`, or `read`) directly in this response instead of narrating your next step.")
        return zeroToolRecovery
      }

      if (
        ctx.zeratulController === undefined &&
        activeBinding !== null &&
        admittedRoundToolCalls.length === 0 &&
        synthesisMode === "normal" &&
        !effectiveOptions.signal?.aborted &&
        (state.containerFileWrites > 0 || selftestTelemetry.snapshot().filesEdited.length > 0) &&
        state.containerVerifyRepairPasses < 2 &&
        tbenchCapabilities.tacticEnablesVerifyRepair(host.getContainerTacticProfile()) &&
        decisionSettings.enabled
      ) {
        const assistantSnapshot = done.text.trim().length > 0 ? done.text : state.lastNonEmptyText
        const preFinishSnap = selftestTelemetry.snapshot()
        const outcome = yield* runContainerPreFinishVerifyRepair(host, {
          activeBinding,
          activeTurnEndpoint,
          activeDecisionEndpointForTurn,
          userPrompt,
          taskSummaryForTactics: ctx.taskSummaryForTactics,
          assistantSnapshot,
          filesEdited: preFinishSnap.filesEdited,
          latestTestOutput: preFinishSnap.latestTestOutput,
          roundsSinceLastAppEdit: preFinishSnap.roundsSinceLastAppEdit,
          suppressTmpSelftestUntilAppEdit: preFinishSnap.suppressTmpSelftestUntilAppEdit,
          containerVerifyRepairPasses: state.containerVerifyRepairPasses,
          hybridEscalated: state.hybridEscalated,
          verifyJudgeDedupState: ctx.verifyJudgeDedupState,
          effectiveTurnBudgetMs: ctx.effectiveTurnBudgetMs,
          turnStartedAtMs: ctx.turnStartedAtMs,
          signal: effectiveOptions.signal
        })
        state.hybridEscalated = outcome.hybridEscalated
        if (outcome.noticeEvent) {
          emitChat(outcome.noticeEvent)
        }
        if (outcome.shouldRepair && outcome.repairContent) {
          state.containerVerifyRepairPasses += 1
          selftestTelemetry.markSuppressTmpSelftestUntilAppEdit()
          if (assistantSnapshot.trim().length > 0) {
            const prevAssist: ChatMessage = {
              role: "assistant",
              content: assistantSnapshot.slice(0, 2_500)
            }
            turnMessages.push(prevAssist)
            newHistoryEntries.push(prevAssist)
          }
          const repairMsg: ChatMessage = {
            role: "user",
            content: outcome.repairContent,
            provenance: "SystemPolicy"
          }
          turnMessages.push(repairMsg)
          newHistoryEntries.push(repairMsg)
          state.nemotronEffortOverride = "medium"
          emitChat(makeRoundResetNotice("round_advance"))
          return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
        }
        return makeDoneStep({
          finalText: assistantSnapshot,
          reasoning: done.reasoning,
          reasoningEncryptedContent: done.reasoningEncryptedContent,
          reasoningItemId: done.reasoningItemId,
          round,
          forcedSynthesis: false,
          thoughtSignature: done.thoughtSignature,
          thoughtSignatureModelId: done.thoughtSignatureModelId,
          schedulePostTurnWork: false
        })
      }

      if (
        !effectiveOptions.signal?.aborted &&
        synthesisMode !== "hard-none" &&
        round < effectiveMaxRounds &&
        liveSteeringChannel?.hasPendingOrDeferred()
      ) {
        const boundarySteered = liveSteeringChannel.drainRoundBoundary(round + 1)
        if (boundarySteered.length > 0) {
          if (finalText.trim().length > 0) {
            const prevAssist: ChatMessage = {
              role: "assistant",
              content: finalText,
              ...(cleanFinalReasoning.length > 0 ? { reasoningContent: cleanFinalReasoning } : {}),
              ...(done.reasoningEncryptedContent
                ? { reasoningEncryptedContent: done.reasoningEncryptedContent }
                : {}),
              ...(done.reasoningItemId ? { reasoningItemId: done.reasoningItemId } : {}),
              ...(done.thoughtSignature ? { thoughtSignature: done.thoughtSignature } : {}),
              ...(done.thoughtSignatureModelId
                ? { thoughtSignatureModelId: done.thoughtSignatureModelId }
                : {})
            }
            turnMessages.push(prevAssist)
            newHistoryEntries.push(prevAssist)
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
          ctx.commitConsumedSteeringMessages(boundarySteered)
          stallWatchdog.resetOnUserSteering(round + 1)
          state.limitNoticeSent = false
          state.consecutiveReadOnlyRounds = 0
          emitChat(makeRoundResetNotice("round_advance"))
          return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
        }
      }

      if (ctx.zeratulController && !effectiveOptions.signal?.aborted && synthesisMode !== "hard-none" && round + 1 < effectiveMaxRounds) {
        const zVerdict = yield* ctx.zeratulController.checkStopCompletionEffect({ assistantText: finalText, roundIndex: round, maxRounds: effectiveMaxRounds })
        if (!zVerdict.allowStop && zVerdict.directive) {
          emitChat(ChatTurnEvent.cases.SystemOneNotice.make({ component: "zeratul:verify", summary: `${zVerdict.label}: verification required`, latencyMs: zVerdict.latencyMs, fallback: zVerdict.source === "layer1" }))
          if (finalText.trim().length > 0) {
            const prevAssist: ChatMessage = { role: "assistant", content: finalText }
            turnMessages.push(prevAssist)
            newHistoryEntries.push(prevAssist)
          }
          const verifyMsg: ChatMessage = { role: "user", content: zVerdict.directive, provenance: "SystemPolicy" }
          turnMessages.push(verifyMsg)
          newHistoryEntries.push(verifyMsg)
          emitChat(makeRoundResetNotice("round_advance"))
          return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
        }
      }

      if (!effectiveOptions.signal?.aborted && host.hooks.hasHooksForEvent("Stop")) {
        const stopHookRes = yield* host.hooks.emitStop(
          {
            turnId,
            turn: turnNumber,
            text: finalText,
            stopHookActive: state.stopHookActive,
            rounds: round + 1
          },
          {
            endpoint: activeTurnEndpoint,
            fetchImpl: effectiveOptions.fetchImpl,
            signal: effectiveOptions.signal
          }
        )
        const stopBlocked =
          stopHookRes.composed.decision === "deny" || !stopHookRes.composed.continue
        if (stopBlocked && !state.stopHookActive) {
          state.stopHookActive = true
          if (finalText.trim().length > 0) {
            const prevAssist: ChatMessage = { role: "assistant", content: finalText }
            turnMessages.push(prevAssist)
            newHistoryEntries.push(prevAssist)
          }
          const continuationPrompt =
            stopHookRes.composed.reason ??
            stopHookRes.composed.additionalContext ??
            "Stop hook requested continuation before finishing."
          const followUpMsg: ChatMessage = {
            role: "user",
            content: continuationPrompt,
            provenance: "SystemPolicy"
          }
          turnMessages.push(followUpMsg)
          newHistoryEntries.push(followUpMsg)
          emitChat(makeRoundResetNotice("round_advance"))
          return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
        }
      }

      return finalizeNormalDone()
    }

    state.retryEffortOverride = undefined
    if (state.limitNoticeSent || round >= effectiveMaxRounds) {
      const fallbackReminder =
        "Tool calls are disabled for this final response. Write your concise final answer now in plain prose using only the evidence gathered above — do not wrap your response in <summary> or XML tags."
      const lastMsg = turnMessages[turnMessages.length - 1]
      if (lastMsg && lastMsg.role === "user") {
        turnMessages[turnMessages.length - 1] = {
          ...lastMsg,
          content: `${lastMsg.content}\n${fallbackReminder}`
        }
      } else {
        turnMessages.push({
          role: "user",
          content: fallbackReminder,
          provenance: "SystemPolicy"
        })
      }
      emitChat(makeRoundResetNotice("round_advance"))
      return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "hard-none" }
    }

    let pendingTtsrWarningBlocks: ReadonlyArray<string> = []
    const resolvedTtsrCalls = done.toolCalls.flatMap((call) => {
      const baseTool = toolMap.get(call.name)
      if (!baseTool) return [{ toolName: call.name, rawArgs: call.arguments }]
      const permTarget = resolvePermissionTarget(call, baseTool, deferredCandidatePool, toolMap)
      const parsed = parseJsonArgsStrict(permTarget.effectiveRawArgs)
      return [
        {
          toolName: permTarget.effectiveName,
          rawArgs: permTarget.effectiveRawArgs,
          ...(parsed.ok ? { parsedInput: parsed.value } : {})
        }
      ]
    })

    const toolTtsrDecision = ttsrCoordinator.evaluateToolCalls({
      cwd: toolContext.cwd,
      worktreeRoot: host.worktreeRoot,
      systemPrompt: currentRoundSystemPrompt,
      userPrompt,
      round,
      calls: resolvedTtsrCalls
    })

    if (toolTtsrDecision.kind === "interrupt_and_retry") {
      state.inFlightPartialText = ""
      state.inFlightPartialReasoning = ""
      state.inFlightPartialToolCalls = []
      yield* ctx.roundExecutor
        .discardEffect("ttsr_interrupt")
        .pipe(Effect.timeoutOption("1500 millis"))
      yield* ctx.roundToolRunner.stopAllTools(false)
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
      ctx.appendRecoveryNudgeToTurnMessages(toolTtsrDecision.reminderBlock)
      emitChat(makeRoundResetNotice("round_discard"))
      emitChat(
        ChatTurnEvent.cases.SystemOneNotice.make({
          component: "ttsr",
          summary: toolTtsrDecision.statusSummary,
          latencyMs: 0,
          fallback: false
        })
      )
      return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
    }

    if (toolTtsrDecision.kind === "inject_warning") {
      ctx.setRoundTtsrForceApprovalKeys(toolTtsrDecision.approvalRequiredRuleIds)
      for (const w of toolTtsrDecision.warnings) {
        host.getTranscript()?.recordTtsrTrigger?.({
          turn: turnNumber,
          turnId,
          round: w.triggerEvent.round,
          ruleId: w.triggerEvent.ruleId,
          ...(w.triggerEvent.toolName !== undefined ? { toolName: w.triggerEvent.toolName } : {}),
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
    turnMessages.push(assistantWithCalls)
    newHistoryEntries.push(assistantWithCalls)
    state.inFlightPartialText = ""
    state.inFlightPartialReasoning = ""
    state.inFlightPartialToolCalls = []

    let nextSynthesisMode: "normal" | "notice" =
      round + 1 >= effectiveMaxRounds ? "notice" : "normal"
    const activeTranscript = host.getTranscript()
    const spillSessionId = activeTranscript?.sessionId ?? host.spillSessionId
    const activeEndpoint = host.getEndpoint()
    const cloudApiKey = host.getCloudAuth()?.accessToken
    const currentEffortForGate = host.getReasoningEffort()
    const decisionSettings = host.getDecisionSettings()

    const forkSplit = splitOptionalLeadingSystemMessage(turnMessages)
    ctx.setRoundForkSnapshot({
      provider: activeTurnEndpoint.provider,
      model: activeTurnEndpoint.model,
      baseUrl: activeTurnEndpoint.baseUrl,
      systemPrompt: forkSplit.systemMsg?.content ?? host.getSystemPrompt(),
      messages: forkSplit.nonSystem.map((m) => ({
        ...m,
        ...(m.toolCalls ? { toolCalls: m.toolCalls.map((tc) => ({ ...tc })) } : {})
      }))
    })

    const hasMutatingCall = done.toolCalls.some((call) => {
      const t = toolMap.get(call.name)
      if (!t) return false
      const permTarget = resolvePermissionTarget(call, t, deferredCandidatePool, toolMap)
      const parsed = parseJsonArgsStrict(permTarget.effectiveRawArgs)
      const inputReadOnly = permTarget.effectiveTool.isReadOnly(
        parsed.ok ? parsed.value : undefined
      )
      return isMutatingToolName(permTarget.effectiveName, inputReadOnly)
    })

    const activeDecisionEndpoint =
      decisionSettings.enabled && (hasMutatingCall || state.consecutiveToolErrors >= 1)
        ? yield* resolveActiveDecisionEndpoint(decisionSettings, { cloudApiKey })
        : undefined
    if (activeDecisionEndpoint) {
      ctx.setRoundDecisionEndpoint(activeDecisionEndpoint)
      host.setLastDecisionEndpoint(activeDecisionEndpoint)
    }

    const remainingRecords = yield* services.stepExecutor
      .drainRoundToolsMask({
        executor: ctx.roundExecutor,
        runner: ctx.roundToolRunner,
        alreadyEmittedCount: ctx.earlyFinishedRecords.length,
        toolCalls: done.toolCalls,
        classify: ctx.classifyForRound,
        onEvent: (ev) => {
          emitChat(ev)
        },
        userInterrupted: () =>
          Boolean(effectiveOptions.signal?.aborted) ||
          services.slot?.getInterruptionReason() !== undefined
      })
      .pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit)
            ? Effect.sync(() => {
                for (const call of done.toolCalls) {
                  const settled = ctx.settledRoundToolRecords.get(call.id)
                  if (!settled) continue
                  const toolMsg: ChatMessage = {
                    role: "tool",
                    toolCallId: call.id,
                    toolName: call.name,
                    content: settled.content,
                    provenance: settled.taintedUntrustedExternal
                      ? "UntrustedExternal"
                      : "LocalToolObserved"
                  }
                  turnMessages.push(toolMsg)
                  newHistoryEntries.push(toolMsg)
                }
              })
            : Effect.void
        )
      )

    const results: Array<ExecutedToolCallRecord> = [
      ...ctx.earlyFinishedRecords,
      ...remainingRecords
    ]
    for (const k of ctx.roundExecutedCalls) ctx.executedCalls.add(k)
    for (const [q, prev] of ctx.roundExhaustiveUnfilteredGreps) {
      ctx.exhaustiveUnfilteredGreps.set(q, prev)
    }
    ctx.markRoundCommitted()

    const dedupeGuard = evaluateDuplicateRoundGuard({
      prevConsecutiveAllDedupedRounds: state.consecutiveAllDedupedRounds,
      results
    })
    state.consecutiveAllDedupedRounds = dedupeGuard.nextConsecutiveAllDedupedRounds
    const duplicateLoopDetected = dedupeGuard.shouldForceNotice
    if (duplicateLoopDetected) {
      nextSynthesisMode = "notice"
      if (isLocalPsionicMetalEndpoint(activeTurnEndpoint)) {
        state.loopBreakEffortOverride = "high"
      }
    } else if (dedupeGuard.allDeduped && isLocalPsionicMetalEndpoint(activeTurnEndpoint)) {
      state.loopBreakEffortOverride = "high"
    }

    const currentContainerBinding = host.getContainerBinding()
    const batchOut = yield* processToolBatchResults(host, {
      toolPipeline: services.toolPipeline,
      results,
      turnNumber,
      turnId,
      round,
      toolCwd: toolContext.cwd,
      spillSessionId,
      activeEndpoint,
      activeTurnEndpoint,
      activeDecisionEndpoint,
      currentEffortForGate,
      userPrompt,
      doneText: done.text,
      doneReasoning: done.reasoning,
      doneThoughtSignature: done.thoughtSignature,
      doneThoughtSignatureModelId: done.thoughtSignatureModelId,
      zeroMatchQueries: ctx.zeroMatchQueries,
      repeatedToolCalls: ctx.repeatedToolCalls,
      transcriptRecordedToolCallIds: ctx.transcriptRecordedToolCallIds,
      turnMessages,
      newHistoryEntries,
      consecutiveToolErrors: state.consecutiveToolErrors,
      hadMutationThisTurn: state.hadMutationThisTurn,
      hadToolErrorThisTurn: state.hadToolErrorThisTurn,
      lastToolErrorSummary: state.lastToolErrorSummary
    })

    const workspaceDirty = batchOut.workspaceDirty
    const roundHadReadOrSearch = batchOut.roundHadReadOrSearch
    const roundMutated = batchOut.roundMutated
    const roundBashFailed = batchOut.roundBashFailed
    state.consecutiveToolErrors = batchOut.consecutiveToolErrors
    state.hadMutationThisTurn = batchOut.hadMutationThisTurn
    state.hadToolErrorThisTurn = batchOut.hadToolErrorThisTurn
    state.lastToolErrorSummary = batchOut.lastToolErrorSummary
    if (batchOut.loopBreakEffortOverride !== undefined) {
      state.loopBreakEffortOverride = batchOut.loopBreakEffortOverride
    }

    if (host.contextNotesStore) {
      for (const rec of results) {
        if (rec.ok && rec.call.name === "bash") {
          try {
            const parsed = JSON.parse(rec.call.arguments) as { command?: unknown }
            if (typeof parsed.command === "string") {
              host.contextNotesStore.observeVerifiedCommand(parsed.command, true)
            }
          } catch {
            // Ignore malformed bash args
          }
        }
      }
    }

    const appendToLastToolMsg = (note: string): void => {
      ctx.zeratulController?.memory.forwardWatchdogNudge(note)
      const lastIdx = turnMessages.length - 1
      const prevMsg = turnMessages[lastIdx]
      if (prevMsg && prevMsg.role === "tool") {
        turnMessages[lastIdx] = {
          ...prevMsg,
          content: `${prevMsg.content}\n\n${note}`
        }
      }
    }

    if (ctx.zeratulController && results.length > 0) {
      yield* ctx.zeratulController.ingestToolRoundEffect(
        results.map((r) => ({ toolName: r.effectiveName || r.call.name, rawArgs: r.effectiveRawArgs || r.call.arguments, ok: r.ok, output: r.content, preview: r.preview }))
      )
    }

    ttsrCoordinator.observeRoundResults(results)
    if (pendingTtsrWarningBlocks.length > 0) {
      appendToLastToolMsg(pendingTtsrWarningBlocks.join("\n\n"))
    }

    if (results.length > 0 && host.hooks.hasHooksForEvent("PostToolBatch")) {
      const postBatchRes = yield* host.hooks.emitPostToolBatch(
        {
          turnId,
          round: round + 1,
          results: results.map((r) => ({
            toolName: r.call.name,
            toolCallId: r.call.id,
            ok: r.ok,
            preview: r.preview,
            mutated: r.mutated,
            durationMs: r.durationMs
          })),
          totalCount: results.length,
          failureCount: results.filter((r) => !r.ok).length
        },
        {
          endpoint: activeTurnEndpoint,
          fetchImpl: effectiveOptions.fetchImpl,
          signal: effectiveOptions.signal
        }
      )
      if (postBatchRes.composed.additionalContext) {
        appendToLastToolMsg(postBatchRes.composed.additionalContext)
      }
    }

    state.lastRoundHadReadOrSearch = roundHadReadOrSearch
    state.lastRoundMutated = roundMutated
    state.lastRoundBashFailed = roundBashFailed
    for (const r of results) {
      state.totalToolsExecuted += 1
      ctx.recentToolLabels.push(`${r.call.name}(${r.summary.slice(0, 48)})${r.ok ? "" : ":ERR"}`)
      if (ctx.recentToolLabels.length > 16) ctx.recentToolLabels.shift()
    }

    const roundTelemetry = selftestTelemetry.recordRound(
      results.map((r) => ({
        toolName: r.call.name,
        rawArgs: r.call.arguments,
        summary: r.summary,
        ok: r.ok,
        mutated: r.mutated,
        content: r.content
      }))
    )
    const telemetrySnap = selftestTelemetry.snapshot()

    if (roundMutated) {
      state.containerFileWrites += 1
      state.consecutiveReadOnlyRounds = 0
    } else {
      state.consecutiveReadOnlyRounds += 1
    }

    if (
      currentContainerBinding === null &&
      !state.hadMutationThisTurn &&
      hasMutatingWorkspaceTools(wireTools)
    ) {
      const totalCompactionsThisTurn =
        state.midTurnCompactsThisTurn +
        state.autoCompactsThisTurn +
        state.totalReactiveCompactionsThisTurn
      const wantsDirectAction = userPromptRequestsDirectAction(userPrompt)
      const approachingCap =
        wantsDirectAction && effectiveMaxRounds >= 6 && round + 3 === effectiveMaxRounds
      const shouldNudgeReadOnly = wantsDirectAction
        ? state.consecutiveReadOnlyRounds === 6 ||
          state.consecutiveReadOnlyRounds === 11 ||
          approachingCap
        : state.consecutiveReadOnlyRounds === 10 || state.consecutiveReadOnlyRounds === 16
      if (shouldNudgeReadOnly) {
        appendToLastToolMsg(
          wantsDirectAction
            ? `[Progress Check] ${state.consecutiveReadOnlyRounds} consecutive read-only tool rounds elapsed with 0 file edits/writes. ` +
                "Stop re-reading files you already inspected and apply the requested edits right now with `edit` or `write`. Never stop to ask the user for confirmation to make changes they already requested."
            : `[Progress Check] ${state.consecutiveReadOnlyRounds} consecutive read-only tool rounds elapsed with 0 file edits/writes. ` +
                "Stop re-reading files you already inspected. If the user asked for code changes, apply the edit/write now; if they only asked a question, give your concise final answer in plain prose."
        )
        if (isLocalPsionicMetalEndpoint(activeTurnEndpoint)) {
          state.loopBreakEffortOverride = "low"
        }
      } else if (
        state.consecutiveReadOnlyRounds >= 20 &&
        totalCompactionsThisTurn >= 3 &&
        nextSynthesisMode === "normal"
      ) {
        nextSynthesisMode = "notice"
        if (isLocalPsionicMetalEndpoint(activeTurnEndpoint)) {
          state.loopBreakEffortOverride = "low"
        }
      }
    }

    const tacticsRes = yield* runContainerInLoopTacticsAndAudit(host, {
      emitEvent: emitChat,
      currentContainerBinding,
      activeTurnEndpoint,
      activeDecisionEndpointForTurn,
      userPrompt,
      taskSummaryForTactics: ctx.taskSummaryForTactics,
      stepZeroInlined: ctx.stepZeroInlined,
      lastNonEmptyText: state.lastNonEmptyText,
      round,
      effectiveMaxRounds,
      results,
      recentToolLabels: ctx.recentToolLabels,
      containerFileWrites: state.containerFileWrites,
      consecutiveReadOnlyRounds: state.consecutiveReadOnlyRounds,
      consecutiveToolErrors: state.consecutiveToolErrors,
      roundBashFailed,
      totalToolsExecuted: state.totalToolsExecuted,
      lastPhaseTacticRound: state.lastPhaseTacticRound,
      midTurnAuditDone: state.midTurnAuditDone,
      containerVerifyRepairPasses: state.containerVerifyRepairPasses,
      hybridEscalated: state.hybridEscalated,
      verifyJudgeDedupState: ctx.verifyJudgeDedupState,
      effectiveTurnBudgetMs: ctx.effectiveTurnBudgetMs,
      turnStartedAtMs: ctx.turnStartedAtMs,
      signal: effectiveOptions.signal,
      telemetrySnap,
      roundTelemetry,
      turnMessagesLength: turnMessages.length,
      appendToLastToolMsg
    })
    state.lastPhaseTacticRound = tacticsRes.lastPhaseTacticRound
    if (tacticsRes.nemotronEffortOverride !== undefined) {
      state.nemotronEffortOverride = tacticsRes.nemotronEffortOverride
    }
    state.midTurnAuditDone = tacticsRes.midTurnAuditDone
    state.containerVerifyRepairPasses = tacticsRes.containerVerifyRepairPasses
    state.hybridEscalated = tacticsRes.hybridEscalated
    if (tacticsRes.markSuppressTmpSelftest) {
      selftestTelemetry.markSuppressTmpSelftestUntilAppEdit()
    }
    if (tacticsRes.requestFinalizeNotice && nextSynthesisMode === "normal") {
      nextSynthesisMode = "notice"
    }

    const postBatch = yield* runPostBatchCorpusWatchdogAndSteeringEffect({
      host,
      emitChatEvent: emitChat,
      turnId,
      turnNumber,
      round,
      userPrompt,
      workspaceDirty,
      activeEndpoint,
      activeTurnEndpoint,
      effectiveOptions,
      liveSteeringChannel,
      stallWatchdog,
      results,
      activeTranscript,
      duplicateLoopDetected,
      turnMessages,
      newHistoryEntries,
      getNextSynthesisMode: () => nextSynthesisMode,
      resetOnSteer: () => {
        state.limitNoticeSent = false
        nextSynthesisMode = "normal"
        state.consecutiveReadOnlyRounds = 0
        state.consecutiveAllDedupedRounds = 0
      },
      markLimitNoticeSent: () => {
        state.limitNoticeSent = true
      },
      makeRoundResetNotice,
      appendToLastToolMsg,
      commitConsumedSteeringMessages: ctx.commitConsumedSteeringMessages
    })

    const isLocalReadOnlyZeratulAudit =
      Boolean(ctx.zeratulController) &&
      !currentContainerBinding &&
      !userPromptRequestsDirectAction(userPrompt) &&
      !state.hadMutationThisTurn
    if (
      isLocalReadOnlyZeratulAudit &&
      round + 1 < effectiveMaxRounds &&
      ((ctx.zeratulController!.getDuplicateProbesBlockedThisTurn() >= 3 &&
        state.consecutiveReadOnlyRounds >= 3) ||
        state.consecutiveReadOnlyRounds >= 6)
    ) {
      appendToLastToolMsg(
        "[Audit Synthesis] All required evidence is gathered in Working Memory. Tool calls are disabled for this final response — emit your complete, concise final answer now citing exact verified counts (including `0` when searches returned zero matches) and exact file paths."
      )
      return {
        kind: "continue",
        nextRound: round + 1,
        nextSynthesisMode: "hard-none"
      } satisfies EngineDrivenRoundStepResult
    }

    if (
      ctx.zeratulController &&
      !currentContainerBinding &&
      ctx.zeratulController.isVerifiedGreen() &&
      state.consecutiveReadOnlyRounds >= 2 &&
      round + 1 < effectiveMaxRounds
    ) {
      appendToLastToolMsg(
        "[Verified Synthesis] Post-edit verification already exited 0 cleanly. Tool calls are disabled for this final response — emit your concise verified final summary now."
      )
      return {
        kind: "continue",
        nextRound: round + 1,
        nextSynthesisMode: "hard-none"
      } satisfies EngineDrivenRoundStepResult
    }

    if (postBatch.pausedByWatchdog) {
      if (isLocalReadOnlyZeratulAudit && round + 1 < effectiveMaxRounds) {
        appendToLastToolMsg(
          "[Audit Synthesis] Duplicate-probe limit reached — tool calls are disabled for this final response. Synthesize your complete, concise final answer now from [RecalledFileSlices] and [VerifiedFacts] (report exact counts explicitly, including `0` for empty searches)."
        )
        return {
          kind: "continue",
          nextRound: round + 1,
          nextSynthesisMode: "hard-none"
        } satisfies EngineDrivenRoundStepResult
      }
      return makeDoneStep({
        finalText: postBatch.checkpointReport,
        reasoning: "",
        round,
        forcedSynthesis: false,
        schedulePostTurnWork: true
      })
    }

    const activeGoalAfterRound = host.getActiveGoal?.()
    if (
      activeGoalAfterRound !== undefined &&
      activeGoalAfterRound.tokenBudget !== undefined &&
      (activeGoalAfterRound.status === "active" ||
        activeGoalAfterRound.status === "pending_verification")
    ) {
      const liveGoalTokens = Math.max(
        activeGoalAfterRound.tokensUsed + state.totalInput + state.totalOutput,
        host.getGoalBudgetLiveTokens?.() ?? 0
      )
      if (liveGoalTokens >= activeGoalAfterRound.tokenBudget) {
        return makeDoneStep({
          finalText:
            state.lastNonEmptyText.trim().length > 0
              ? state.lastNonEmptyText
              : `Stopped: goal token budget reached (${liveGoalTokens.toLocaleString("en-US")} / ${activeGoalAfterRound.tokenBudget.toLocaleString("en-US")} tokens).`,
          reasoning: "",
          round,
          forcedSynthesis: false,
          schedulePostTurnWork: false
        })
      }
    }

    return {
      kind: "continue",
      nextRound: round + 1,
      nextSynthesisMode
    } satisfies EngineDrivenRoundStepResult
  })
}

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
