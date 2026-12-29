/**
 * Unified Multi-Round `TurnLoopService` for `PsionicEngine` (`#14899` Slice 1).
 *
 * The SINGLE authoritative multi-round agent turn loop shared across `psionic-code`
 * (TUI, `-p`, `acp`, `remote`), `OpenAgentsEngine` / Desktop, and `apps/web` Cloud Sandboxes:
 * - Preempts single-slot background prefix prewarm (`InferenceProviderRegistry.abortPrewarm`)
 * - Captures pre-turn & pre-edit `TurnSnapshotsService` checkpoints + `FileStateCache` coherency
 * - Applies 3-tier single-slot-safe `CompactionService` (`microCompact` + `speculativeCompaction` + overflow `compact`)
 * - Holds ATEM `effectiveEffort` constant across rounds (`auto -> "medium"`, `off -> "low"`)
 * - Streams mid-round `ToolCallReady` calls into `StreamingToolExecutorService` (concurrent reads, serial writes)
 * - Streams unbuffered live `ToolCallStart` (`description` verb) + `75ms` stdout tail + `1Hz` silent-command
 *   `ToolCallProgress` (`elapsedMs`, `timeoutMs`) and registers `Ctrl+B` foreground promotion on `TaskRuntimeService`
 * - Runs every tool call through `ToolPipeline` (JSON-Schema repair -> `HookRunnerService` -> `PermissionService` -> spill)
 * - Drains mid-turn live steering & `<task-notification>` completions between rounds
 * - Commits completed rounds + repaired tool pairs uninterruptibly on `Esc` / `AbortSignal` (`buildEngineAbortedTurnHistoryCommit`)
 *
 * Pure local core — zero cloud imports, zero interior `Effect.runPromise`, zero `new Promise`.
 */
import { makeLocationNode } from "@openagentsinc/shared/effect"
import { sanitizeCapabilityProvenanceList } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Queue from "effect/Queue"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { ShellOutputWatchdog } from "../sandbox/shellOutputWatchdog.ts"
import { FileStateCache } from "../tools/fileStateCache.ts"
import { toWireToolDefinitions, type WorkspaceTool } from "../tools/workspaceTools.ts"
import { CompactionService, CompactionServiceNode } from "./CompactionService.ts"
import {
  allocateSessionUniqueToolCallId, buildEngineAbortedTurnHistoryCommit, deriveTurnCapabilityProvenance, EngineTurnEvent, estimateEngineHistoryTokens, formatTurnId, makeToolCallId, ProviderRoundStreamEvent, repairEngineToolPairInvariants, resolveTurnExecutionStrategy, WEIGHTS_ONLY_PROVENANCE_ITEM, type CapabilityProvenanceItem, type EngineChatMessage, type EngineImageAttachment, type EngineExecVmReceipt, type EngineToolCall, type EngineTurnMetrics, type EngineUsage, type TurnCapabilityInvocationRecord
} from "./contracts.ts"
import { PsionicProviderStreamError, PsionicStreamTimeoutError } from "./errors.ts"
import { makeDeadlineTracker, withProviderRoundTimeouts, type DeadlineTracker } from "../providers/streamTimeout.ts"
import { classifyEngineInterruptSource, HookRunnerService, HookRunnerNode } from "./HookRunnerService.ts"
import { GoalService } from "./goalStore.ts"
import { PermissionService, PermissionServiceNode } from "./PermissionService.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"
import { InferenceProviderRegistry, InferenceProviderRegistryNode, SessionRunner, SessionRunnerNode } from "./SessionRunner.ts"
import { DEFAULT_MAX_TOOL_CONCURRENCY, StreamingToolExecutorService, StreamingToolExecutorNode, type StreamingToolExecutionInput, type StreamingToolExecutionOutcome, type StreamingToolMetadata } from "./StreamingToolExecutor.ts"
import { formatTaskNotificationsBlock, TaskRuntimeService, TaskRuntimeNode } from "./TaskRuntimeService.ts"
import { ToolPipeline, ToolPipelineNode } from "./ToolPipeline.ts"
import { sortToolsDeterministicallyByName, TurnContextBuilder, TurnContextBuilderNode } from "./TurnContextBuilder.ts"
import { TurnSnapshotsService, TurnSnapshotsNode } from "./TurnSnapshotsService.ts"
import { TurnStepExecutor, TurnStepExecutorNode } from "./TurnStepExecutor.ts"
import { DEFAULT_ENGINE_SPILL_CHAR_LIMIT, DEFAULT_MAX_ENGINE_ROUNDS, extractToolCallCapabilityInvocation, isContextOverflowMessage, makeRoundExecuteToolEffect, normalizeConstantRoundEffort, STREAM_INTERRUPTION_NUDGE, summarizeBashStartVerb, type EngineSteerItem, type EngineTurnError, type EngineTurnExecutionInput, type EngineTurnExecutionResult, type ExecutedEngineToolRecord } from "./turnLoopToolExecutor.ts"
import { createZeratulTurnHooks } from "./zeratul/index.ts"
import { loadPersistedDayToDayState } from "./zeratul/daytodayProfile.ts"
import { executeSessionDrivenTurnStream, type EngineDrivenRoundStepResult, type EngineRoundSynthesisMode, type EngineSessionTurnDriver, type EngineSessionTurnDriverExitInfo, type EngineSessionTurnDriverServices, type PreparedEngineSessionTurn, type TurnLoopStreamInput } from "./turn/engineSessionDriver.ts"
import { filterLengthTruncatedToolCalls, isLengthTruncatedFinishReason } from "./turn/turnHelpers.ts"
import {
  buildRoundWireManifest,
  computeRoundCacheHitPct,
  resolveActiveLocalLoraSha256
} from "./transcript/transcriptTypesAndDiff.ts"

export {
  DEFAULT_ENGINE_SPILL_CHAR_LIMIT,
  DEFAULT_MAX_ENGINE_ROUNDS,
  filterLengthTruncatedToolCalls,
  isLengthTruncatedFinishReason,
  normalizeConstantRoundEffort,
  type EngineDrivenRoundStepResult,
  type EngineRoundSynthesisMode,
  type EngineSessionTurnDriver,
  type EngineSessionTurnDriverExitInfo,
  type EngineSessionTurnDriverServices,
  type EngineSteerItem,
  type EngineTurnError,
  type EngineTurnExecutionInput,
  type EngineTurnExecutionResult,
  type PreparedEngineSessionTurn,
  type TurnLoopStreamInput
}

export interface TurnLoopServiceShape {
  readonly streamTurn: (
    input: TurnLoopStreamInput
  ) => Stream.Stream<EngineTurnEvent, EngineTurnError>
  readonly runTurn: (
    input: TurnLoopStreamInput
  ) => Effect.Effect<EngineTurnExecutionResult, EngineTurnError>
}

export class TurnLoopService extends Context.Service<TurnLoopService, TurnLoopServiceShape>()(
  "@openagentsinc/agent/psionic-engine/TurnLoopService"
) {}

export const makeTurnLoopService = Effect.fn("PsionicEngine.TurnLoopService.make")(function* () {
  const _bus = yield* SessionEventBus
  void _bus
  const runner = yield* SessionRunner
  const providers = yield* InferenceProviderRegistry
  const contextBuilder = yield* TurnContextBuilder
  const toolPipeline = yield* ToolPipeline
  const stepExecutor = yield* TurnStepExecutor
  const streamingExecutorSvc = yield* StreamingToolExecutorService
  const compaction = yield* CompactionService
  const snapshots = yield* TurnSnapshotsService
  const permissions = yield* PermissionService
  const hooks = yield* HookRunnerService
  const taskRuntime = yield* TaskRuntimeService

  const buildInnerTurnStream = (
    input: EngineTurnExecutionInput,
    combinedSignal: AbortSignal
  ): Stream.Stream<EngineTurnEvent, EngineTurnError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const turnScope = yield* Effect.scope
        const goalSvcOpt = yield* Effect.serviceOption(GoalService)
        const turnId = formatTurnId(input.sessionId, input.turnNumber)
        const effectiveSnapshotTurn = input.isSubagentTurn
          ? (input.parentSnapshotTurnNumber ?? snapshots.getLatestTurnNumber())
          : input.turnNumber
        const contextWindowTokens = Math.max(4_096, input.contextWindowTokens ?? 65_536)
        const maxRounds = Math.max(1, input.maxRounds ?? DEFAULT_MAX_ENGINE_ROUNDS)
        const fileStateCache = input.fileStateCache ?? new FileStateCache()
        const constantEffort = normalizeConstantRoundEffort(input.reasoningEffort)
        const effectiveStrategy = resolveTurnExecutionStrategy({
          executionStrategy: input.executionStrategy,
          model: input.model,
          isSubagentTurn: input.isSubagentTurn
        })
        const isZeratulCrafted = effectiveStrategy === "zeratul-crafted"

        // Preempt any in-flight background prefix prewarm immediately
        yield* providers.abortPrewarm(input.baseUrl)

        // 1. Run UserPromptSubmit hooks & TurnContextBuilder
        const hookSubmitted = yield* contextBuilder.prepareTurnContext({
          sessionId: input.sessionId,
          turnId,
          turnNumber: input.turnNumber,
          userPrompt: input.userPrompt,
          build: () =>
            hooks.runUserPromptSubmit({
              sessionId: input.sessionId,
              turnId,
              prompt: input.userPrompt,
              cwd: input.cwd
            })
        })

        // 2. Inject any completed background `<task-notification>` items
        const drainedNotifications = taskRuntime.drainPendingNotifications()
        const taskNoteBlock = formatTaskNotificationsBlock(drainedNotifications)
        const promptParts: Array<string> = [hookSubmitted.prompt]
        if (hookSubmitted.contextNotes.length > 0) {
          promptParts.push(...hookSubmitted.contextNotes)
        }
        if (taskNoteBlock.length > 0) {
          promptParts.push(taskNoteBlock)
        }
        const effectiveUserPrompt = promptParts.join("\n\n")

        // 3. Begin TurnSnapshots checkpoint before mutating history or disk (root turns only)
        const baseHistory: Array<EngineChatMessage> = [...input.history]
        if (!input.isSubagentTurn) {
          taskRuntime.setCurrentTurnNumber(input.turnNumber)
          snapshots.beginTurn({
            turn: input.turnNumber,
            historyLengthBefore: baseHistory.length,
            historyBefore: baseHistory,
            turnsBefore: Math.max(0, input.turnNumber - 1),
            transcriptHeadUuid: null,
            promptPreview: input.userPrompt,
            fileStateCacheBefore: fileStateCache.clone()
          })
        }

        const signalAlreadyAbortedAtStart = Boolean(input.signal?.aborted)
        const userMsg: EngineChatMessage = {
          role: "user",
          content: effectiveUserPrompt,
          provenance: input.userPromptProvenance ?? "UserAuthored",
          ...(input.images && input.images.length > 0 ? { images: input.images } : {})
        }
        const workingMessages: Array<EngineChatMessage> = [...baseHistory, userMsg]
        const newHistoryEntries: Array<EngineChatMessage> = [userMsg]

        const zeratulHooks = createZeratulTurnHooks({
          executionStrategy: input.executionStrategy, model: input.model, fileStateCache,
          isSubagentTurn: input.isSubagentTurn,
          sessionId: input.sessionId,
          turnId,
          turnNumber: input.turnNumber,
          prompt: effectiveUserPrompt,
          memory: input.zeratulWorkingMemory,
          cwd: input.cwd,
          fetchImpl: input.fetchImpl as typeof fetch | undefined,
          explicitZealotEndpoint: input.explicitZealotEndpoint,
          maxCraftedTokens: input.maxCraftedTokens,
          onTrace: input.onZeratulTrace
        })

        // Seed session-unique tool call ID set
        const usedToolCallIds = new Set<string>()
        for (const msg of workingMessages) {
          if (msg.toolCallId) usedToolCallIds.add(msg.toolCallId)
          if (msg.toolCalls) {
            for (const tc of msg.toolCalls) {
              if (tc.id) usedToolCallIds.add(tc.id)
            }
          }
        }
        for (const id of compaction.microCompactState.clearedToolCallIds()) {
          usedToolCallIds.add(id)
        }

        const sortedTools = sortToolsDeterministicallyByName(input.tools)
        const wireTools = toWireToolDefinitions(sortedTools)
        const toolMap = new Map<string, WorkspaceTool>()
        for (const t of sortedTools) {
          toolMap.set(t.name, t)
        }
        const deferredCandidates = input.deferredCandidatePool ?? []

        // Mutable abort-commit state captured by LIFO Scope finalizer
        let turnCompletedNormally = false
        let hitMaxRoundsStopCondition = false
        let interruptHookDispatched = false
        let activeRoundIndex = 0
        let inFlightPartialText = ""
        let inFlightPartialReasoning = ""
        let inFlightPartialToolCalls: Array<EngineToolCall> = []
        const releaseTurnLoop = runner.enterTurnLoopSync(input.sessionId)

        const fireTurnInterruptHookOnce = (rawReason: unknown) =>
          Effect.gen(function* () {
            if (interruptHookDispatched || turnCompletedNormally) return
            interruptHookDispatched = true
            const reasonStr =
              typeof rawReason === "string" && rawReason.trim().length > 0
                ? rawReason.trim()
                : "interrupted"
            yield* hooks
              .runInterrupt({
                sessionId: input.sessionId,
                turnId,
                turn: input.turnNumber,
                round: activeRoundIndex + 1,
                reason: reasonStr,
                source: classifyEngineInterruptSource(rawReason),
                cwd: input.cwd
              })
              .pipe(Effect.catchCause(() => Effect.void))
          })

        yield* Scope.addFinalizerExit(turnScope, (exit) =>
          Effect.uninterruptible(
            Effect.gen(function* () {
              const wasInterrupted = Exit.hasInterrupts(exit) || Boolean(combinedSignal.aborted)
              if (wasInterrupted && !turnCompletedNormally) {
                yield* fireTurnInterruptHookOnce(
                  input.signal?.aborted && input.signal.reason !== undefined
                    ? input.signal.reason
                    : combinedSignal.aborted
                      ? combinedSignal.reason
                      : "interrupted"
                )
              }
              releaseTurnLoop(
                wasInterrupted
                  ? "Aborted"
                  : hitMaxRoundsStopCondition
                    ? "StopCondition"
                    : turnCompletedNormally
                      ? "Finished"
                      : "Error"
              )
              if (turnCompletedNormally) return
              zeratulHooks.emitTelemetryOnce({
                roundsExecuted: activeRoundIndex,
                aborted: wasInterrupted,
                failed: !wasInterrupted
              })
              if (wasInterrupted) {
                const committed = buildEngineAbortedTurnHistoryCommit({
                  newHistoryEntries,
                  partialText: inFlightPartialText,
                  partialReasoning: inFlightPartialReasoning,
                  partialToolCalls: inFlightPartialToolCalls,
                  commitPartialText: input.commitPartialOnAbort,
                  includeUserInterruptNote: !signalAlreadyAbortedAtStart
                })
                if (committed.committedMessages.length > 0) {
                  input.onHistoryCommitted([...baseHistory, ...committed.committedMessages])
                  if (!input.isSubagentTurn) {
                    snapshots.finishTurn(input.turnNumber)
                  }
                } else if (!input.isSubagentTurn) {
                  snapshots.discardIfEmptyAndUncommitted(input.turnNumber)
                }
              } else if (!input.isSubagentTurn) {
                snapshots.discardIfEmptyAndUncommitted(input.turnNumber)
              }
            })
          )
        )

        const eventQueue = yield* Queue.unbounded<EngineTurnEvent, EngineTurnError | Cause.Done>()
        const emitEventSync = (ev: EngineTurnEvent): void => {
          Queue.offerUnsafe(eventQueue, ev)
        }

        const executeLoop = Effect.gen(function* () {
          let totalInputTokens = 0
          let totalOutputTokens = 0
          let totalCachedTokens = 0
          let sawCachedTokens = false
          let totalRetractions = 0
          let sawRetractions = false
          let totalRetractedTokens = 0
          let totalJumpForwardTokens = 0
          let sawGrammarMetrics = false
          let turnEosFallback = false
          let turnWireVersion: 1 | 2 | undefined
          let lastStopDetail: string | undefined
          const turnExecVmReceipts: Array<EngineExecVmReceipt> = []
          const invokedCapabilities: Array<TurnCapabilityInvocationRecord> = []
          let lastAssistantText = ""
          let lastReasoningText = ""
          let lastMetrics: EngineTurnMetrics | undefined
          let streamInterruptionRetries = 0
          let overflowCompactionCount = 0
          let completedRounds = 0
          const totalTracker = yield* makeDeadlineTracker("total", input.timeout?.total)
          const stepTrackersByRound = new Map<number, DeadlineTracker>()

          const drainAllSteersForRound = (
            targetRoundNumber: number,
            opts?: { readonly suppressInterrupt?: boolean | undefined }
          ) =>
            Effect.gen(function* () {
              let appendedCount = 0
              const runnerSteers = yield* runner.drainPendingSteers(input.sessionId)
              for (const rs of runnerSteers) {
                const steerMsg: EngineChatMessage = {
                  role: "user",
                  content: rs.prompt,
                  provenance: "UserAuthored",
                  ...(rs.images && rs.images.length > 0 ? { images: rs.images } : {})
                }
                workingMessages.push(steerMsg)
                newHistoryEntries.push(steerMsg)
                zeratulHooks.controller?.memory.addSteeringNote(rs.prompt)
                rs.settleDelivered(targetRoundNumber)
                appendedCount += 1
              }
              if (input.drainLiveSteers) {
                const callbackSteers = yield* input.drainLiveSteers()
                for (const cs of callbackSteers) {
                  const steerMsg: EngineChatMessage = {
                    role: "user",
                    content: cs.prompt,
                    provenance: "UserAuthored",
                    ...(cs.images && cs.images.length > 0 ? { images: cs.images } : {})
                  }
                  workingMessages.push(steerMsg)
                  newHistoryEntries.push(steerMsg)
                  zeratulHooks.controller?.memory.addSteeringNote(cs.prompt)
                  appendedCount += 1
                }
              }
              if (appendedCount > 0 && completedRounds > 0 && !opts?.suppressInterrupt) {
                const steerInterrupt = yield* hooks.runInterrupt({
                  sessionId: input.sessionId,
                  turnId,
                  turn: input.turnNumber,
                  round: targetRoundNumber,
                  reason: "mid-turn live steering preemption",
                  source: "steer",
                  cwd: input.cwd
                })
                if (steerInterrupt.contextNotes.length > 0) {
                  workingMessages.push({
                    role: "user",
                    content: steerInterrupt.contextNotes.join("\n\n"),
                    provenance: "SystemPolicy"
                  })
                }
              }
              return appendedCount
            })

          const ownedWatchdog =
            input.shellWatchdog ??
            new ShellOutputWatchdog({
              maxOutputBytes: 8 * 1024 * 1024,
              pollIntervalMs: 50,
              shellOutputDirs: []
            })
          const shouldDisposeOwnedWatchdog = input.shellWatchdog === undefined

          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              if (shouldDisposeOwnedWatchdog) {
                ownedWatchdog.dispose()
              }
            })
          )

          for (let round = 0; round < maxRounds; round += 1) {
            activeRoundIndex = round
            let sentRoundSystemPrompt = input.systemPrompt
            let sentRoundToolNames: ReadonlyArray<string> = wireTools.map((t) => t.name)
            if (combinedSignal.aborted) break

            // Deliver any steers already queued before this round begins
            yield* drainAllSteersForRound(round + 1)

            let stepTracker = stepTrackersByRound.get(round)
            if (stepTracker === undefined && input.timeout?.step !== undefined) {
              stepTracker = yield* makeDeadlineTracker("step", input.timeout.step)
              if (stepTracker !== undefined) {
                stepTrackersByRound.set(round, stepTracker)
              }
            }
            if (totalTracker !== undefined) {
              yield* totalTracker.checkExpired(round + 1)
            }
            if (stepTracker !== undefined) {
              yield* stepTracker.checkExpired(round + 1)
            }
            let pendingTurnLevelTimeout: PsionicStreamTimeoutError | undefined

            // Tier-1 & Tier-2 single-slot-safe compaction pass before round inference (skipped in zeratul-crafted mode)
            if (!isZeratulCrafted && input.disableEngineMicroCompact !== true) {
              const microResult = compaction.applyMicroCompact(workingMessages, {
                contextWindowTokens
              })
              if (microResult.changed) {
                workingMessages.splice(0, workingMessages.length, ...microResult.messages)
              }
              const specDecision = compaction.evaluateSpeculativeStep({
                sessionId: input.sessionId,
                historyMessages: workingMessages,
                estimatedPromptTokens: estimateEngineHistoryTokens(workingMessages),
                contextWindowTokens,
                cwd: input.cwd,
                singleSlotLocal: input.singleSlotLocal,
                foregroundTurnActive: true
              })
              if (specDecision.action === "committed_cutover") {
                workingMessages.splice(0, workingMessages.length, ...specDecision.messages)
                emitEventSync(
                  EngineTurnEvent.cases.SystemOneNotice.make({
                    turnId,
                    component: "speculative_compaction",
                    summary: `Swapped compacted context (${specDecision.beforeTokens} -> ${specDecision.afterTokens} tok)`,
                    latencyMs: specDecision.cutoverDurationMs,
                    fallback: false
                  })
                )
              }
            }

            // Scoped round tool runner + mid-stream StreamingToolExecutor
            const roundResult = yield* Effect.scoped(
              Effect.gen(function* () {
                const executeToolEffect = makeRoundExecuteToolEffect({
                  input,
                  turnId,
                  round,
                  effectiveSnapshotTurn,
                  toolMap,
                  deferredCandidates,
                  workingMessages,
                  fileStateCache,
                  ownedWatchdog,
                  stepTracker,
                  totalTracker,
                  toolPipeline,
                  contextBuilder,
                  hooks,
                  permissions,
                  snapshots,
                  taskRuntime,
                  runner,
                  goalSvcOpt,
                  onTurnLevelTimeout: (err) => {
                    pendingTurnLevelTimeout = err
                  }
                })

                const roundToolRunner = yield* stepExecutor.makeSupervisedRoundToolRunner<
                  StreamingToolExecutionInput<EngineToolCall, EngineTurnEvent>,
                  StreamingToolExecutionOutcome<ExecutedEngineToolRecord, EngineTurnEvent>
                >({
                  executeEffect: (execIn) => executeToolEffect(execIn)
                })

                const classifyCall = (call: EngineToolCall, idx: number): StreamingToolMetadata => {
                  const candidate = toolMap.get(call.name)
                  const isReadOnly = candidate
                    ? candidate.isReadOnly
                      ? candidate.isReadOnly(call.arguments)
                      : candidate.readOnly
                    : false
                  const concurrencySafe = Boolean(
                    candidate &&
                    (candidate.isConcurrencySafe
                      ? candidate.isConcurrencySafe(call.arguments)
                      : candidate.concurrencySafe) &&
                    isReadOnly
                  )
                  const rawSummary = candidate
                    ? candidate.summarizeArgs(call.arguments)
                    : call.arguments.slice(0, 80)
                  const summary =
                    call.name === "bash"
                      ? summarizeBashStartVerb(call.arguments, rawSummary)
                      : rawSummary
                  return {
                    concurrencySafe,
                    deferUntilStreamComplete: !concurrencySafe,
                    summary,
                    callId: makeToolCallId(call.id || `call_${idx}`),
                    turnId
                  }
                }

                const executor = yield* streamingExecutorSvc.makeScoped<
                  ExecutedEngineToolRecord,
                  EngineToolCall,
                  EngineTurnEvent
                >({
                  maxConcurrency: input.maxToolConcurrency ?? DEFAULT_MAX_TOOL_CONCURRENCY,
                  turnSignal: combinedSignal,
                  onLiveEvent: () => {
                    roundToolRunner.notifyProgress()
                  },
                  onProgress: () => {
                    roundToolRunner.notifyProgress()
                  },
                  execute: (execIn) => roundToolRunner.invokeToolEffect(execIn),
                  makeStartEvent: ({ call, metadata }) =>
                    EngineTurnEvent.cases.ToolCallStart.make({
                      id: metadata.callId ?? makeToolCallId(call.id),
                      turnId,
                      name: call.name,
                      summary: metadata.summary ?? call.name,
                      rawArgs: call.arguments
                    }),
                  makeCancelledOutcome: ({ call, metadata, reason }) => {
                    const cid = metadata.callId ?? makeToolCallId(call.id)
                    const msg = `Cancelled: ${reason}`
                    return {
                      result: {
                        call,
                        output: { ok: false, preview: "cancelled", content: msg },
                        messageContent: msg,
                        mutated: false
                      },
                      events: [
                        EngineTurnEvent.cases.ToolCallResult.make({
                          id: cid,
                          turnId,
                          name: call.name,
                          ok: false,
                          preview: "cancelled",
                          content: msg,
                          rawArgs: call.arguments
                        })
                      ]
                    }
                  }
                })

                let midStreamEmittedResults = 0
                const earlyRecords: Array<ExecutedEngineToolRecord> = []
                const drainMidStreamEvents = (): void => {
                  for (const liveEv of executor.takeLiveEvents()) {
                    emitEventSync(liveEv)
                  }
                  for (const finished of executor.takeFinishedResults()) {
                    midStreamEmittedResults += 1
                    for (const ev of finished.events) {
                      emitEventSync(ev)
                    }
                    earlyRecords.push(finished.result)
                  }
                }

                // Remap provider IDs to session-unique IDs deterministically within this round
                const providerIdToUniqueId = new Map<string, string>()
                const mapCallToUnique = (
                  rawCall: EngineToolCall,
                  idxHint: number
                ): EngineToolCall => {
                  const existing = providerIdToUniqueId.get(rawCall.id)
                  if (existing) {
                    return existing === rawCall.id ? rawCall : { ...rawCall, id: existing }
                  }
                  const uniqueId = allocateSessionUniqueToolCallId(
                    rawCall.id,
                    usedToolCallIds,
                    `t${input.turnNumber}r${round}_${idxHint}`
                  )
                  providerIdToUniqueId.set(rawCall.id, uniqueId)
                  return uniqueId === rawCall.id ? rawCall : { ...rawCall, id: uniqueId }
                }

                inFlightPartialText = ""
                inFlightPartialReasoning = ""
                inFlightPartialToolCalls = []

                let roundDone:
                  | Extract<ProviderRoundStreamEvent, { readonly _tag: "Done" }>
                  | undefined
                const enqueuedProviderToolIds = new Set<string>()
                let roundDecoderRetractions = 0
                let roundDecoderRetractedTokens = 0
                let roundJumpForwardTokens = 0
                let roundSawGrammar = false
                let roundEosFallback = false
                let roundWireVersion: 1 | 2 | undefined
                const roundExecVmReceipts: Array<EngineExecVmReceipt> = []

                const enqueueReadyProviderTool = (rawCall: EngineToolCall): void => {
                  const dedupKey = rawCall.id.trim()
                  if (dedupKey.length > 0 && enqueuedProviderToolIds.has(dedupKey)) {
                    return
                  }
                  if (dedupKey.length > 0) {
                    enqueuedProviderToolIds.add(dedupKey)
                  }
                  const uniqueCall = mapCallToUnique(rawCall, inFlightPartialToolCalls.length)
                  inFlightPartialToolCalls.push(uniqueCall)
                  emitEventSync(
                    EngineTurnEvent.cases.ToolCallReady.make({
                      call: uniqueCall,
                      turnId
                    })
                  )
                  executor.addTool(
                    uniqueCall,
                    classifyCall(uniqueCall, inFlightPartialToolCalls.length - 1)
                  )
                  drainMidStreamEvents()
                }

                // Per-round abort controller + pre-output steering interrupt gate (`#14925` / VAI-05)
                const roundSamplingAbort = new AbortController()
                const forwardCombinedAbort = (): void => {
                  if (!roundSamplingAbort.signal.aborted) {
                    roundSamplingAbort.abort(combinedSignal.reason ?? "turn_aborted")
                  }
                }
                if (combinedSignal.aborted) {
                  forwardCombinedAbort()
                } else {
                  combinedSignal.addEventListener("abort", forwardCombinedAbort, { once: true })
                }
                let hasEmittedRoundOutput = false
                let preOutputSteerTriggered = false
                const preOutputInterruptGate = Deferred.makeUnsafe<void>()
                const unregisterPreOutput = runner.registerPreOutputInterruptSync(
                  input.sessionId,
                  () => {
                    if (hasEmittedRoundOutput || combinedSignal.aborted) {
                      return false
                    }
                    preOutputSteerTriggered = true
                    if (!roundSamplingAbort.signal.aborted) {
                      roundSamplingAbort.abort("steer_pre_output_restart")
                    }
                    Deferred.doneUnsafe(preOutputInterruptGate, Exit.void)
                    return true
                  }
                )

                const zeratulRound = yield* zeratulHooks.prepareRoundEffect({
                  roundIndex: round,
                  baseSystemInstruction: input.systemPrompt,
                  availableTools: wireTools,
                  appendEquivalentMessages: workingMessages
                })
                if (zeratulRound) {
                  emitEventSync(
                    EngineTurnEvent.cases.SystemOneNotice.make({
                      turnId,
                      component: "zeratul:status",
                      summary: zeratulRound.prep.statusSummary,
                      latencyMs: zeratulRound.prep.s1LatencyMs,
                      fallback: zeratulRound.prep.fallback
                    })
                  )
                }
                const roundSystemPrompt = zeratulRound?.systemPrompt ?? input.systemPrompt
                const roundWireMessages = zeratulRound?.engineMessages ?? workingMessages
                const roundWireTools = zeratulRound?.selectedTools ?? wireTools
                sentRoundSystemPrompt = roundSystemPrompt
                sentRoundToolNames = roundWireTools.map((t) => t.name)
                const roundEffort =
                  zeratulRound &&
                  (input.reasoningEffort === undefined || input.reasoningEffort === "auto")
                    ? zeratulRound.recommendedEffort
                    : constantEffort

                const providerReq = {
                  sessionId: input.sessionId,
                  turnId,
                  baseUrl: input.baseUrl,
                  model: input.model,
                  provider: input.provider,
                  protocol: input.protocol,
                  apiKey: input.apiKey,
                  headers: input.headers,
                  systemPrompt: roundSystemPrompt,
                  messages: roundWireMessages,
                  tools: roundWireTools,
                  ...(zeratulRound?.toolChoice !== undefined
                    ? { toolChoice: zeratulRound.toolChoice }
                    : {}),
                  reasoningEffort: roundEffort,
                  strictTools: input.strictTools,
                  signal: roundSamplingAbort.signal,
                  fetchImpl: input.fetchImpl
                }
                const baseRoundStream = providers.streamRound
                  ? providers.streamRound(providerReq)
                  : (providers.streamRaw(providerReq) as Stream.Stream<
                      ProviderRoundStreamEvent,
                      PsionicProviderStreamError
                    >)

                const roundStream = withProviderRoundTimeouts(baseRoundStream, {
                  round: round + 1,
                  policy: input.timeout,
                  stepTracker,
                  totalTracker
                })

                const consumeRoundEffect = Stream.runForEach(roundStream, (ev) =>
                  Effect.sync(() => {
                    drainMidStreamEvents()
                    switch (ev._tag) {
                      case "Ping":
                        break
                      case "Phase":
                        emitEventSync(
                          EngineTurnEvent.cases.SystemOneNotice.make({
                            turnId,
                            component: `phase:${ev.phase}`,
                            summary: ev.detail ?? ev.phase,
                            latencyMs: 0,
                            fallback: false
                          })
                        )
                        break
                      case "DecoderPhaseTransition":
                        roundWireVersion = 2
                        break
                      case "AuthenticatedToolCall":
                        hasEmittedRoundOutput = true
                        roundWireVersion = 2
                        enqueueReadyProviderTool(ev.call)
                        break
                      case "DecoderHarnessEvent":
                        roundWireVersion = 2
                        if (ev.action === "gdn_rollback" || ev.retractedTokens > 0) {
                          roundDecoderRetractions += 1
                        }
                        roundDecoderRetractedTokens += Math.max(0, ev.retractedTokens)
                        emitEventSync(
                          EngineTurnEvent.cases.SystemOneNotice.make({
                            turnId,
                            component: "oa_decoder:harness",
                            summary: `Tier-${ev.tier} ${ev.action} (${ev.reason}, retracted=${ev.retractedTokens})`,
                            latencyMs: 0,
                            fallback: ev.action === "gdn_rollback"
                          })
                        )
                        break
                      case "ExecVmReceipt":
                        roundWireVersion = 2
                        roundExecVmReceipts.push({ receiptId: ev.receiptId, ok: ev.ok })
                        emitEventSync(
                          EngineTurnEvent.cases.SystemOneNotice.make({
                            turnId,
                            component: "oa_decoder:exec_vm",
                            summary: `exec_vm ${ev.receiptId}: ${ev.ok ? "ok" : "failed"}`,
                            latencyMs: 0,
                            fallback: !ev.ok
                          })
                        )
                        break
                      case "GrammarMetrics":
                        roundWireVersion = 2
                        roundSawGrammar = true
                        roundJumpForwardTokens += Math.max(0, ev.jumpForwardTokens)
                        if (ev.eosFallback) {
                          roundEosFallback = true
                        }
                        break
                      case "ReasoningDelta":
                        hasEmittedRoundOutput = true
                        inFlightPartialReasoning += ev.text
                        emitEventSync(
                          EngineTurnEvent.cases.ReasoningDelta.make({
                            turnId,
                            text: ev.text
                          })
                        )
                        break
                      case "Delta":
                        hasEmittedRoundOutput = true
                        inFlightPartialText += ev.text
                        emitEventSync(
                          EngineTurnEvent.cases.Delta.make({
                            turnId,
                            text: ev.text
                          })
                        )
                        break
                      case "ToolCallDraft": {
                        hasEmittedRoundOutput = true
                        const mappedId =
                          providerIdToUniqueId.get(ev.id) ??
                          allocateSessionUniqueToolCallId(
                            ev.id,
                            usedToolCallIds,
                            `t${input.turnNumber}r${round}_d`
                          )
                        providerIdToUniqueId.set(ev.id, mappedId)
                        emitEventSync(
                          EngineTurnEvent.cases.ToolCallDraft.make({
                            id: makeToolCallId(mappedId),
                            turnId,
                            name: ev.name,
                            argumentsLength: ev.argumentsLength
                          })
                        )
                        break
                      }
                      case "ToolCallReady": {
                        hasEmittedRoundOutput = true
                        enqueueReadyProviderTool(ev.call)
                        break
                      }
                      case "Done":
                        roundDone = ev
                        break
                    }
                  })
                ).pipe(Effect.as("completed" as const))

                const raceExit = yield* Effect.raceFirst(
                  consumeRoundEffect,
                  Deferred.await(preOutputInterruptGate).pipe(
                    Effect.as("pre_output_steered" as const)
                  )
                ).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      unregisterPreOutput()
                      combinedSignal.removeEventListener("abort", forwardCombinedAbort)
                    })
                  ),
                  Effect.exit
                )

                if (
                  !combinedSignal.aborted &&
                  !hasEmittedRoundOutput &&
                  (preOutputSteerTriggered ||
                    (Exit.isSuccess(raceExit) && raceExit.value === "pre_output_steered"))
                ) {
                  yield* executor.discardEffect("pre_output_steer_restart")
                  return {
                    kind: "pre_output_steer_restart" as const
                  }
                }

                if (Exit.isFailure(raceExit)) {
                  // Cleanly discard any speculative read-only tools started during failed stream!
                  yield* executor.discardEffect("mid_stream_error")
                  return {
                    kind: "stream_error" as const,
                    cause: raceExit.cause
                  }
                }

                const roundLengthTruncated = isLengthTruncatedFinishReason(
                  roundDone?.finishReason ?? roundDone?.metrics?.finishReason
                )

                if (roundLengthTruncated) {
                  // P0 Safety Guard (`rust#1512` <-> `go#922`, `#15087`):
                  // Drop ALL tool calls from any step ending with FinishReason::Length / max_tokens /
                  // model_context_window_exceeded, discard speculative tools, and omit dropped calls
                  // from subsequent conversation history!
                  yield* executor.discardEffect("length_truncated_step")
                  earlyRecords.length = 0
                  inFlightPartialToolCalls = []
                } else {
                  // Drain any live or finished items collected before final drainRoundToolsMask
                  for (const liveEv of executor.takeLiveEvents()) {
                    emitEventSync(liveEv)
                  }
                  for (const finished of executor.takeFinishedResults()) {
                    midStreamEmittedResults += 1
                    for (const ev of finished.events) {
                      emitEventSync(ev)
                    }
                    earlyRecords.push(finished.result)
                  }
                }

                const finalToolCalls = roundLengthTruncated
                  ? []
                  : (roundDone?.toolCalls ?? inFlightPartialToolCalls).map((tc, idx) =>
                      mapCallToUnique(tc, idx)
                    )

                const remainingRecords =
                  finalToolCalls.length > 0
                    ? yield* stepExecutor.drainRoundToolsMask({
                        executor,
                        toolCalls: finalToolCalls,
                        classify: classifyCall,
                        runner: roundToolRunner,
                        alreadyEmittedCount: midStreamEmittedResults,
                        userInterrupted: () => Boolean(combinedSignal.aborted),
                        onEvent: emitEventSync
                      })
                    : []

                if (pendingTurnLevelTimeout !== undefined) {
                  return yield* Effect.fail(pendingTurnLevelTimeout)
                }

                return {
                  kind: "ok" as const,
                  done: roundDone,
                  toolCalls: finalToolCalls,
                  records: [...earlyRecords, ...remainingRecords],
                  decoderTelemetry: {
                    wireVersion: roundWireVersion,
                    retractions: roundDecoderRetractions,
                    retractedTokens: roundDecoderRetractedTokens,
                    sawGrammar: roundSawGrammar,
                    jumpForwardTokens: roundJumpForwardTokens,
                    eosFallback: roundEosFallback,
                    execVmReceipts: roundExecVmReceipts
                  }
                }
              })
            )

            if (roundResult.kind === "pre_output_steer_restart") {
              const steerInterrupt = yield* hooks.runInterrupt({
                sessionId: input.sessionId,
                turnId,
                turn: input.turnNumber,
                round: round + 1,
                reason: "steer_pre_output_restart",
                source: "steer",
                cwd: input.cwd
              })
              yield* drainAllSteersForRound(round + 1, { suppressInterrupt: true })
              if (steerInterrupt.contextNotes.length > 0) {
                workingMessages.push({
                  role: "user",
                  content: steerInterrupt.contextNotes.join("\n\n"),
                  provenance: "SystemPolicy"
                })
              }
              round -= 1
              continue
            }

            if (roundResult.kind === "stream_error") {
              if (combinedSignal.aborted) break
              const squashed = Exit.failCause(roundResult.cause)
              void squashed
              // Extract underlying PsionicProviderStreamError if retryable or context overflow
              const failureOpt = roundResult.cause.reasons.find((r) => r._tag === "Fail")
              const errVal = failureOpt?._tag === "Fail" ? failureOpt.error : undefined
              if (
                errVal &&
                isContextOverflowMessage(errVal.message) &&
                overflowCompactionCount < 2
              ) {
                overflowCompactionCount += 1
                const compacted = yield* compaction.compactHistory({
                  sessionId: input.sessionId,
                  messages: workingMessages,
                  cwd: input.cwd,
                  contextWindowTokens
                })
                if (compacted.compacted) {
                  workingMessages.splice(0, workingMessages.length, ...compacted.messages)
                  round -= 1
                  continue
                }
              }
              if (
                errVal &&
                "retryable" in errVal &&
                errVal.retryable &&
                streamInterruptionRetries < 2
              ) {
                streamInterruptionRetries += 1
                workingMessages.push({
                  role: "user",
                  content: STREAM_INTERRUPTION_NUDGE,
                  provenance: "SystemPolicy"
                })
                round -= 1
                continue
              }
              return yield* Effect.failCause(roundResult.cause)
            }

            streamInterruptionRetries = 0
            completedRounds += 1
            const done = roundResult.done
            const roundTel = roundResult.decoderTelemetry
            const roundEffectiveRetractions =
              done?.usage?.numRetractions !== undefined ||
              done?.metrics?.numRetractions !== undefined ||
              roundTel.retractions > 0
                ? Math.max(
                    done?.usage?.numRetractions ?? 0,
                    done?.metrics?.numRetractions ?? 0,
                    roundTel.retractions
                  )
                : undefined
            if (roundEffectiveRetractions !== undefined) {
              sawRetractions = true
              totalRetractions += roundEffectiveRetractions
            }
            const roundEffectiveRetractedTokens = Math.max(
              done?.metrics?.retractedTokens ?? 0,
              roundTel.retractedTokens
            )
            totalRetractedTokens += roundEffectiveRetractedTokens
            if (
              roundTel.sawGrammar ||
              done?.metrics?.jumpForwardTokens !== undefined ||
              done?.metrics?.eosFallback !== undefined
            ) {
              sawGrammarMetrics = true
              totalJumpForwardTokens += Math.max(
                done?.metrics?.jumpForwardTokens ?? 0,
                roundTel.jumpForwardTokens
              )
              if (roundTel.eosFallback || done?.metrics?.eosFallback === true) {
                turnEosFallback = true
              }
            }
            const mergedRoundReceipts =
              done?.metrics?.execVmReceipts && done.metrics.execVmReceipts.length > 0
                ? done.metrics.execVmReceipts
                : roundTel.execVmReceipts
            for (const receipt of mergedRoundReceipts) {
              turnExecVmReceipts.push(receipt)
            }
            if (roundTel.wireVersion === 2 || done?.metrics?.wireVersion === 2) {
              turnWireVersion = 2
            } else if (turnWireVersion === undefined && done?.metrics?.wireVersion === 1) {
              turnWireVersion = 1
            }
            if (done?.metrics?.stopDetail !== undefined) {
              lastStopDetail = done.metrics.stopDetail
            } else if (roundTel.eosFallback && lastStopDetail === undefined) {
              lastStopDetail = "grammar_eos_fallback"
            }

            const wireManifest = buildRoundWireManifest({
              systemPrompt: sentRoundSystemPrompt ?? "",
              toolNames: sentRoundToolNames,
              model: input.model,
              loraSha256: resolveActiveLocalLoraSha256({
                provider: input.provider ?? "psionic-local",
                baseUrl: input.baseUrl
              }),
              profileId: loadPersistedDayToDayState().profile
            })

            if (done?.usage) {
              totalInputTokens += done.usage.inputTokens
              totalOutputTokens += done.usage.outputTokens
              zeratulHooks.controller?.recordRoundUsage(done.usage.inputTokens, done.usage.outputTokens)
              if (done.usage.cachedInputTokens !== undefined) {
                sawCachedTokens = true
                totalCachedTokens += done.usage.cachedInputTokens
              }
              const roundIn = Math.max(0, Math.round(done.usage.inputTokens))
              const roundCached = Math.min(
                roundIn,
                Math.max(0, Math.round(done.usage.cachedInputTokens ?? 0))
              )
              const roundOut = Math.max(0, Math.round(done.usage.outputTokens))
              const roundUsageEntry = {
                turn: input.turnNumber,
                turnId,
                round: round + 1,
                model: input.model,
                provider: input.provider ?? "psionic-local",
                inputTokens: roundIn,
                cachedInputTokens: roundCached,
                outputTokens: roundOut,
                cacheHitPct: computeRoundCacheHitPct(roundIn, roundCached),
                wireManifest
              }
              input.transcript?.recordRoundUsage?.(roundUsageEntry)
              input.onRoundUsage?.(roundUsageEntry)
              yield* runner.recordRoundTelemetry({
                sessionId: input.sessionId,
                turnNumber: input.turnNumber,
                round,
                model: input.model,
                provider: input.provider ?? "psionic-local",
                inputTokens: done.usage.inputTokens,
                outputTokens: done.usage.outputTokens,
                ...(done.usage.cachedInputTokens !== undefined
                  ? { cachedInputTokens: done.usage.cachedInputTokens }
                  : {})
              })
            } else {
              const roundUsageEntry = {
                turn: input.turnNumber,
                turnId,
                round: round + 1,
                model: input.model,
                provider: input.provider ?? "psionic-local",
                inputTokens: 0,
                cachedInputTokens: 0,
                outputTokens: 0,
                cacheHitPct: 0,
                wireManifest
              }
              input.transcript?.recordRoundUsage?.(roundUsageEntry)
              input.onRoundUsage?.(roundUsageEntry)
            }
            if (done?.metrics) {
              lastMetrics = done.metrics
            }

            const assistantText = done?.text ?? inFlightPartialText
            const assistantReasoning = done?.reasoningText ?? inFlightPartialReasoning
            if (assistantText.length > 0) lastAssistantText = assistantText
            if (assistantReasoning.length > 0) lastReasoningText = assistantReasoning

            const assistantMsg: EngineChatMessage = {
              role: "assistant",
              content: assistantText,
              provenance: "LocalToolObserved",
              ...(assistantReasoning.length > 0 ? { reasoningContent: assistantReasoning } : {}),
              ...(done?.reasoningId !== undefined ? { reasoningId: done.reasoningId } : {}),
              ...(done?.reasoningEncryptedContent !== undefined
                ? { reasoningEncryptedContent: done.reasoningEncryptedContent }
                : {}),
              ...(done?.thoughtSignature !== undefined
                ? { thoughtSignature: done.thoughtSignature }
                : {}),
              ...(done?.extraContent !== undefined ? { extraContent: done.extraContent } : {}),
              ...(roundResult.toolCalls.length > 0 ? { toolCalls: roundResult.toolCalls } : {})
            }
            workingMessages.push(assistantMsg)
            newHistoryEntries.push(assistantMsg)

            inFlightPartialText = ""
            inFlightPartialReasoning = ""
            inFlightPartialToolCalls = []

            if (roundResult.toolCalls.length === 0) {
              const verifyStop = yield* zeratulHooks.checkStopDirectiveEffect({
                assistantText,
                roundIndex: round,
                maxRounds
              })
              if (verifyStop) {
                emitEventSync(
                  EngineTurnEvent.cases.SystemOneNotice.make({
                    turnId,
                    component: "zeratul:verify",
                    summary: `${verifyStop.label}: verification required`,
                    latencyMs: verifyStop.latencyMs,
                    fallback: verifyStop.fallback
                  })
                )
                const verifyMsg: EngineChatMessage = {
                  role: "user",
                  content: verifyStop.directive,
                  provenance: "SystemPolicy"
                }
                workingMessages.push(verifyMsg)
                newHistoryEntries.push(verifyMsg)
                continue
              }

              // If mid-stream steers arrived after output already started, continue into Round N+1 when budget remains!
              if (round + 1 < maxRounds) {
                const postStreamSteers = yield* drainAllSteersForRound(round + 2)
                if (postStreamSteers > 0) {
                  continue
                }
              } else if (runner.pendingSteerCountSync(input.sessionId) > 0) {
                hitMaxRoundsStopCondition = true
              }

              // Check Stop hooks & mid-turn live steers before finishing
              const stopDecision = yield* hooks.runStop({
                sessionId: input.sessionId,
                turnId,
                finalText: assistantText,
                cwd: input.cwd
              })
              if (stopDecision.continueWithPrompt) {
                if (round + 1 >= maxRounds) {
                  hitMaxRoundsStopCondition = true
                  break
                }
                const contMsg: EngineChatMessage = {
                  role: "user",
                  content: stopDecision.continueWithPrompt,
                  provenance: "SystemPolicy"
                }
                workingMessages.push(contMsg)
                newHistoryEntries.push(contMsg)
                continue
              }
              break
            }

            // Append ordered `role: "tool"` messages
            for (const rec of roundResult.records) {
              const runtimeCaps = input.drainToolCallCapabilityInvocations?.(rec.call.id) ?? []
              if (runtimeCaps.length > 0) {
                invokedCapabilities.push(...runtimeCaps)
              } else {
                const matchedTool = toolMap.get(rec.call.name)
                const capInvocation = extractToolCallCapabilityInvocation(
                  rec.call.name,
                  rec.call.arguments,
                  matchedTool?.origin
                )
                if (capInvocation !== undefined) {
                  invokedCapabilities.push(capInvocation)
                }
              }
              const convertedImages: Array<EngineImageAttachment> | undefined =
                rec.output.images && rec.output.images.length > 0
                  ? rec.output.images.map((img) => ({
                      mediaType: (img.mediaType === "image/jpeg" ||
                      img.mediaType === "image/gif" ||
                      img.mediaType === "image/webp"
                        ? img.mediaType
                        : "image/png") as EngineImageAttachment["mediaType"],
                      base64Data: img.dataBase64
                    }))
                  : undefined
              const toolMsg: EngineChatMessage = {
                role: "tool",
                toolCallId: rec.call.id,
                toolName: rec.call.name,
                content: rec.messageContent,
                provenance: input.taintedToolCallIds?.has(rec.call.id)
                  ? "UntrustedExternal"
                  : contextBuilder.classifyToolOutputProvenance(rec.call.name, rec.call.arguments),
                ...(convertedImages ? { images: convertedImages } : {})
              }
              workingMessages.push(toolMsg)
              newHistoryEntries.push(toolMsg)
            }

            yield* zeratulHooks.ingestToolRecordsEffect(
              roundResult.records.map((rec) => ({
                toolName: rec.call.name,
                rawArgs: rec.call.arguments,
                ok: rec.output.ok,
                output: rec.output.rawOutput ?? rec.messageContent,
                preview: rec.output.preview
              }))
            )

            // Drain any live steering prompts or newly completed background task notifications at round boundary!
            if (round + 1 < maxRounds) {
              yield* drainAllSteersForRound(round + 2)
            } else {
              hitMaxRoundsStopCondition = true
            }
            const midTurnTaskNotes = taskRuntime.drainPendingNotifications()
            if (midTurnTaskNotes.length > 0) {
              const noteMsg: EngineChatMessage = {
                role: "user",
                content: formatTaskNotificationsBlock(midTurnTaskNotes),
                provenance: "LocalToolObserved"
              }
              workingMessages.push(noteMsg)
              newHistoryEntries.push(noteMsg)
            }
          }

          if (combinedSignal.aborted) {
            yield* fireTurnInterruptHookOnce(combinedSignal.reason ?? "aborted")
          }

          if (!combinedSignal.aborted) {
            turnCompletedNormally = true
            zeratulHooks.emitTelemetryOnce({
              roundsExecuted: completedRounds,
              aborted: false,
              failed: false
            })
            const repairedFinal = repairEngineToolPairInvariants(workingMessages)
            input.onHistoryCommitted(repairedFinal)
            if (!input.isSubagentTurn) {
              snapshots.finishTurn(input.turnNumber)
            }
            compaction.microCompactState.markTurnCompleted(Date.now())

            // Idle post-turn speculative compaction check (skipped in zeratul-crafted mode)
            if (!isZeratulCrafted) {
              compaction.evaluateSpeculativeStep({
                sessionId: input.sessionId,
                historyMessages: repairedFinal,
                estimatedPromptTokens: estimateEngineHistoryTokens(repairedFinal),
                contextWindowTokens,
                cwd: input.cwd,
                singleSlotLocal: input.singleSlotLocal,
                foregroundTurnActive: false
              })
            }

            const finalUsage: EngineUsage = {
              inputTokens: totalInputTokens,
              outputTokens: totalOutputTokens,
              ...(sawCachedTokens ? { cachedInputTokens: totalCachedTokens } : {}),
              ...(sawRetractions ? { numRetractions: totalRetractions } : {})
            }
            const hasDecoderTurnMetrics =
              turnWireVersion !== undefined ||
              lastStopDetail !== undefined ||
              sawRetractions ||
              totalRetractedTokens > 0 ||
              sawGrammarMetrics ||
              turnExecVmReceipts.length > 0
            const mergedFinalMetrics: EngineTurnMetrics | undefined =
              lastMetrics !== undefined || hasDecoderTurnMetrics
                ? {
                    totalMs: lastMetrics?.totalMs ?? 1,
                    ...(lastMetrics?.ttftMs !== undefined ? { ttftMs: lastMetrics.ttftMs } : {}),
                    ...(lastMetrics?.outputTokPerSec !== undefined
                      ? { outputTokPerSec: lastMetrics.outputTokPerSec }
                      : {}),
                    ...(lastMetrics?.finishReason !== undefined
                      ? { finishReason: lastMetrics.finishReason }
                      : {}),
                    ...(turnWireVersion !== undefined ? { wireVersion: turnWireVersion } : {}),
                    ...(lastStopDetail !== undefined ? { stopDetail: lastStopDetail } : {}),
                    ...(sawRetractions ? { numRetractions: totalRetractions } : {}),
                    ...(totalRetractedTokens > 0 ? { retractedTokens: totalRetractedTokens } : {}),
                    ...(sawGrammarMetrics
                      ? {
                          jumpForwardTokens: totalJumpForwardTokens,
                          eosFallback: turnEosFallback
                        }
                      : {}),
                    ...(turnExecVmReceipts.length > 0 ? { execVmReceipts: turnExecVmReceipts } : {})
                  }
                : undefined
            const derivedProvenance = sanitizeCapabilityProvenanceList(
              deriveTurnCapabilityProvenance(invokedCapabilities)
            ) ?? [WEIGHTS_ONLY_PROVENANCE_ITEM]
            emitEventSync(
              EngineTurnEvent.cases.Done.make({
                turnId,
                text: lastAssistantText,
                ...(lastReasoningText.length > 0 ? { reasoningText: lastReasoningText } : {}),
                usage: finalUsage,
                roundsExecuted: completedRounds,
                ...(mergedFinalMetrics !== undefined ? { metrics: mergedFinalMetrics } : {}),
                capabilityProvenance: [...derivedProvenance]
              })
            )
          }
        })

        yield* Effect.forkScoped(
          executeLoop.pipe(
            Effect.matchCauseEffect({
              onFailure: (cause) =>
                Effect.gen(function* () {
                  if (combinedSignal.aborted || Cause.hasInterruptsOnly(cause)) {
                    yield* fireTurnInterruptHookOnce(
                      combinedSignal.aborted ? combinedSignal.reason : "interrupted"
                    )
                  }
                  releaseTurnLoop(combinedSignal.aborted ? "Aborted" : "Error")
                  Queue.failCauseUnsafe(eventQueue, cause)
                }),
              onSuccess: () =>
                Effect.gen(function* () {
                  if (combinedSignal.aborted) {
                    yield* fireTurnInterruptHookOnce(combinedSignal.reason ?? "aborted")
                  }
                  releaseTurnLoop(
                    combinedSignal.aborted
                      ? "Aborted"
                      : hitMaxRoundsStopCondition
                        ? "StopCondition"
                        : "Finished"
                  )
                  Queue.endUnsafe(eventQueue)
                })
            })
          )
        )

        return Stream.fromQueue(eventQueue)
      })
    )

  const streamTurn = (
    input: TurnLoopStreamInput
  ): Stream.Stream<EngineTurnEvent, EngineTurnError> => {
    if (input.sessionDriver) {
      return executeSessionDrivenTurnStream(input, input.sessionDriver, {
        eventBus: _bus,
        runner,
        providers,
        contextBuilder,
        toolPipeline,
        stepExecutor,
        hooks
      })
    }
    if (input.acquireSlot === false) {
      const effectiveSignal = input.signal ?? new AbortController().signal
      return buildInnerTurnStream(input, effectiveSignal)
    }
    return stepExecutor.runSerializedTurnStream<EngineTurnEvent, EngineTurnError>({
      sessionId: input.sessionId,
      signal: input.signal,
      buildStream: ({ slot, combinedSignal }) => {
        slot.setTurnId(formatTurnId(input.sessionId, input.turnNumber))
        return buildInnerTurnStream(input, combinedSignal)
      }
    })
  }

  const runTurn = Effect.fn("PsionicEngine.TurnLoopService.runTurn")(function* (
    input: TurnLoopStreamInput
  ) {
    let finalText = ""
    let finalReasoning: string | undefined
    let finalUsage: EngineUsage = { inputTokens: 0, outputTokens: 0 }
    let finalProvenance: ReadonlyArray<CapabilityProvenanceItem> | undefined
    let toolsExecuted = 0
    let roundsExecuted = 0

    yield* Stream.runForEach(streamTurn(input), (ev) =>
      Effect.sync(() => {
        if (ev._tag === "Delta") {
          finalText += ev.text
        } else if (ev._tag === "ReasoningDelta") {
          finalReasoning = (finalReasoning ?? "") + ev.text
        } else if (ev._tag === "ToolCallResult") {
          toolsExecuted += 1
        } else if (ev._tag === "Done") {
          roundsExecuted = ev.roundsExecuted ?? roundsExecuted + 1
          finalText = ev.text || finalText
          if (ev.reasoningText) finalReasoning = ev.reasoningText
          if (ev.usage) finalUsage = ev.usage
          if (ev.capabilityProvenance && ev.capabilityProvenance.length > 0) {
            finalProvenance = ev.capabilityProvenance
          }
        }
      })
    )

    return {
      text: finalText,
      ...(finalReasoning !== undefined ? { reasoningText: finalReasoning } : {}),
      usage: finalUsage,
      roundsExecuted: Math.max(1, roundsExecuted),
      toolsExecuted,
      capabilityProvenance:
        finalProvenance && finalProvenance.length > 0
          ? finalProvenance
          : [WEIGHTS_ONLY_PROVENANCE_ITEM]
    } satisfies EngineTurnExecutionResult
  })

  return TurnLoopService.of({
    streamTurn,
    runTurn
  })
})

export const TurnLoopServiceLayer = Layer.effect(TurnLoopService, makeTurnLoopService())

export const TurnLoopServiceNode = makeLocationNode({
  service: TurnLoopService,
  layer: TurnLoopServiceLayer,
  deps: [SessionEventBusNode, SessionRunnerNode, InferenceProviderRegistryNode, TurnContextBuilderNode, ToolPipelineNode, TurnStepExecutorNode, StreamingToolExecutorNode, CompactionServiceNode, TurnSnapshotsNode, PermissionServiceNode, HookRunnerNode, TaskRuntimeNode]
})
