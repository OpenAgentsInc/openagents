/**
 * `EngineSessionTurnDriver` implementation for `ChatSession` (`TC-03` / `#14956`).
 *
 * Supplies `ChatSession`'s per-round compaction, speculative tool execution, TTSR rules,
 * SystemOne routing/tactics, StallWatchdog, and live steering onto `PsionicEngine`'s
 * single `TurnLoopService` multi-round state machine (`0` interior runtime escapes, `0` duplicate
 * outer turn loop).
 */
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import { classifyEngineInterruptSource, createZeratulTurnHooks, detectStreamDecodeRepetitionLoop, type EngineDrivenRoundStepResult, type EngineRoundSynthesisMode, type EngineSessionTurnDriver, type EngineTurnError, type EngineTurnEvent, type ZeratulTurnHooks } from "@openagentsinc/agent/psionic-engine/index.ts"
import { TurnEventSideMetadataStore, buildEngineDoneStepFromChatState, emitChatEventThroughEngine, toEngineProviderError } from "@openagentsinc/agent/psionic-engine/turn/chatTurnEventProjection.ts"
import { allocateSessionUniqueToolCallId } from "@openagentsinc/agent/psionic-engine/turn/turnHelpers.ts"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Match from "effect/Match"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchCapabilities } from "#capabilities/tbench"
import { makeToolCallId, type TurnId } from "../../contracts/ids.ts"
import type { ToolExecutionContext } from "../../contracts/tool.ts"
import { isStrictLoopbackUrl } from "../../runtime/loopback.ts"
import type { VerifyJudgeDedupState } from "../../systemone/containerTactics.ts"
import { toWireToolDefinitions, type WorkspaceTool, type WorkspaceToolContext } from "../../tools/workspaceTools.ts"
import { evaluateRoundCompactionPlan, type TurnCompactionMutableState } from "../compaction.ts"
import { LiveSteeringChannel, isLiveSteeringChannel, type ConsumedLiveSteeringMessage } from "../liveSteering.ts"
import { getCachedPsionicServerInfo } from "../localPsionic.ts"
import { ChatProviderError, ChatTurnEvent, PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY, getCachedEndpointServerInfo, hasNegativeEndpointServerInfoCache, isInterruptedStreamError, isLocalPsionicGlimmerEndpoint, isLocalPsionicMetalEndpoint, isLocalPsionicNemochonkEndpoint, isLocalPsionicQwen4Endpoint, probeEndpointServerInfo, psionicCodeProviderRuntime, streamChatTurn, type ChatMessage, type ChatToolCall, type ReasoningEffortProfile } from "../provider.ts"
import { resolveRoundReasoningEffort, type StreamTurnOptions } from "../sessionTypes.ts"
import { StallWatchdog } from "../stallWatchdog.ts"
import { StreamingToolExecutor, type StreamingToolExecutionInput, type StreamingToolExecutionOutcome } from "../streamingToolExecutor.ts"
import type { PsionicParentForkSnapshot } from "../subagent.ts"
import { MAX_TOOL_CONCURRENCY } from "../toolOutputSpill.ts"
import { TtsrCoordinator, type TtsrEvaluationDecision } from "../ttsrRules.ts"
import { finalizeAbortedTurnCleanup, initializeTurnContext, type PrefixAwareTurnLoopHost } from "../turnSystemOne.ts"
import { classifyToolCallForExecutor, executeSingleToolCall, filterLengthTruncatedToolCalls, isLengthTruncatedFinishReason, type ExecutedToolCallRecord, type RepeatedToolCallEntry } from "../turnToolExecutor.ts"
import { upsertOrPrependLeadingSystemBlock } from "../zeroCoreWireHelpers.ts"
import { completeDrivenModelRound, finalizeDrivenTurnDoneEvent, type RoundModelDonePayload } from "./sessionRoundPostModel.ts"
import { handleDrivenRoundStreamError, runRoundCompactionPreflightEffect } from "./sessionRoundRecovery.ts"
import { createInitialSessionDrivenTurnMutableState, executeSessionTurnPreflightHooksAndSystemOne } from "./sessionTurnPreflight.ts"
import { maybeRunZeratulProactiveEscalationEffect, resolveZeratulExecutorInfo } from "../../systemone/zeratulEscalation.ts"

const STREAM_INTERRUPTION_RECOVERY_NUDGE =
  "[Stream Interruption Recovery] Your previous response stream was interrupted before completion (timeout or connection reset — commonly triggered when generating one or more large `write`/`edit` tool-call payloads in a single turn). Continue the user's task immediately without asking for confirmation: keep reasoning concise, and if creating or editing large files or multiple documents, write one file per turn (or create a concise initial file `<= 150` lines and expand sections incrementally with `edit`) instead of batching multiple large writes in one response."

function stepDownEffort(current: ReasoningEffortProfile | undefined): ReasoningEffortProfile {
  if (current === "xhigh") return "high"
  if (current === "high") return "medium"
  return "low"
}

function makeRoundResetNotice(kind: "round_discard" | "round_advance"): ChatTurnEvent {
  return ChatTurnEvent.cases.SystemOneNotice.make({ component: kind, summary: "", latencyMs: 0, fallback: true })
}

export interface ChatSessionTurnDriverBundle {
  readonly driver: EngineSessionTurnDriver
  readonly sideStore: TurnEventSideMetadataStore
  readonly commitDoneFromEngine: (
    doneEv: Extract<EngineTurnEvent, { readonly _tag: "Done" }>
  ) => ChatTurnEvent
  readonly handleEscapedTurnError: (err: ChatProviderError) => void
  readonly runFallbackCleanup: (signalAborted: boolean) => void
}

export function createChatSessionTurnDriver(
  host: PrefixAwareTurnLoopHost,
  input: {
    readonly turnId: TurnId; readonly turnNumber: number; readonly userPrompt: string
    readonly baseWireTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
    readonly dynamicToolCandidates: ReadonlyArray<WorkspaceTool>; readonly deferredCandidatePool: ReadonlyArray<WorkspaceTool>
    readonly toolMap: ReadonlyMap<string, WorkspaceTool>; readonly toolContext: ToolExecutionContext & WorkspaceToolContext
    readonly options: StreamTurnOptions
  }
): ChatSessionTurnDriverBundle {
  const { turnId, turnNumber, userPrompt, baseWireTools, dynamicToolCandidates, deferredCandidatePool, toolMap, toolContext, options } = input
  const sessionId = host.getSessionId()
  const sideStore = new TurnEventSideMetadataStore()

  let activeCleanupFn: ((signalAborted: boolean) => void) | undefined
  let turnContextInitialized = false
  let turnErrorRecorded = false
  let turnDoneCommitted = false
  let abortInterruptHookFired = false
  let activeRoundForInterrupt = 0
  const pendingSteerInterruptFibers: Array<Fiber.Fiber<unknown, unknown>> = []

  let turnMessagesRef: Array<ChatMessage> = []
  let newHistoryEntriesRef: Array<ChatMessage> = []
  let turnFailedNonAbort = false
  let activeTurnEndpoint = host.getEndpoint()
  let activeDecisionEndpointForTurn: DecisionEndpoint | undefined
  let selftestFilesEditedSnapshot: () => ReadonlyArray<string> = () => []
  let zeratulHooks: ZeratulTurnHooks | undefined

  const state = createInitialSessionDrivenTurnMutableState()

  const hasInFlightAssistantProgress = (): boolean =>
    state.inFlightPartialText.length > 0 ||
    state.inFlightPartialReasoning.length > 0 ||
    state.inFlightPartialToolCalls.length > 0 ||
    newHistoryEntriesRef.some((m) => m.role === "assistant")

  const handleEscapedTurnError = (error: ChatProviderError): void => {
    if (!turnContextInitialized || turnErrorRecorded) return
    turnErrorRecorded = true
    const isAbortErr =
      Boolean(options.signal?.aborted) ||
      (/abort|interrupt|cancel/i.test(error.message) && !isInterruptedStreamError(error))
    if (!isAbortErr) {
      turnFailedNonAbort = true
    }
    if (host.depth === 0) {
      host.turnSnapshots.discardIfEmptyAndUncommitted(turnNumber)
    }
    if (!isAbortErr || hasInFlightAssistantProgress()) {
      host.getTranscript()?.recordError(turnNumber, error.message, turnId)
    }
  }

  const runFallbackCleanup = (signalAborted: boolean): void => {
    const cleaned = activeCleanupFn
    activeCleanupFn = undefined
    cleaned?.(signalAborted)
  }

  const commitDoneFromEngine = (
    doneEv: Extract<EngineTurnEvent, { readonly _tag: "Done" }>
  ): ChatTurnEvent => {
    turnDoneCommitted = true
    zeratulHooks?.emitTelemetryOnce({
      roundsExecuted: doneEv.roundsExecuted ?? activeRoundForInterrupt + 1,
      aborted: false,
      failed: false
    })
    return finalizeDrivenTurnDoneEvent({
      host,
      doneEv,
      sideStore,
      state,
      turnId,
      turnNumber,
      userPrompt,
      turnContextInitialized,
      turnMessagesRef,
      getNewHistoryEntries: () => newHistoryEntriesRef,
      setNewHistoryEntries: (entries) => {
        newHistoryEntriesRef = entries
      },
      activeTurnEndpoint,
      activeDecisionEndpointForTurn,
      editedFiles: selftestFilesEditedSnapshot(),
      fetchImpl: options.fetchImpl
    })
  }

  const driver: EngineSessionTurnDriver = {
    onTurnExit: (exitInfo) =>
      Effect.gen(function* () {
        if (!turnDoneCommitted) {
          zeratulHooks?.emitTelemetryOnce({
            roundsExecuted: activeRoundForInterrupt,
            aborted: exitInfo.signalAborted || exitInfo.interrupted,
            failed: !exitInfo.signalAborted && !exitInfo.interrupted
          })
        }
        runFallbackCleanup(exitInfo.signalAborted || exitInfo.interrupted)
        if (pendingSteerInterruptFibers.length > 0) {
          const fibers = pendingSteerInterruptFibers.splice(0, pendingSteerInterruptFibers.length)
          yield* Fiber.awaitAll(fibers)
        }
        if (
          !turnDoneCommitted &&
          !exitInfo.turnCompletedNormally &&
          !abortInterruptHookFired &&
          (exitInfo.interrupted || exitInfo.signalAborted || Boolean(options.signal?.aborted))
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
          yield* host.hooks
            .emitInterrupt(
              {
                turnId,
                turn: turnNumber,
                round: activeRoundForInterrupt,
                reason: reasonText,
                source
              },
              { endpoint: host.getEndpoint(), fetchImpl: options.fetchImpl }
            )
            .pipe(Effect.catchCause(() => Effect.void))
        }
      }),

    prepareTurn: (services) =>
      Effect.gen(function* () {
        const effectiveOptions: StreamTurnOptions = {
          ...options,
          signal: services.combinedSignal
        }
        const wireTools: Array<ReturnType<typeof toWireToolDefinitions>[number]> = [
          ...baseWireTools
        ]

        const skillsPreFlight = yield* host.runSkillsTurnPreFlight({
          userPrompt,
          options: effectiveOptions
        })
        if (skillsPreFlight.cancelled) {
          const cancelErr = new ChatProviderError({
            message:
              skillsPreFlight.cancelMessage ??
              "Turn cancelled during skill MCP dependency onboarding.",
            provider: host.getEndpoint().provider,
            code: "skill_mcp_onboarding_cancelled"
          })
          return yield* Effect.fail(toEngineProviderError(cancelErr, host.getEndpoint().provider))
        }

        const { expanded, memoryPrefetch, turnMessages, newHistoryEntries } =
          yield* services.contextBuilder
            .prepareTurnContext({
              sessionId,
              turnId,
              turnNumber,
              userPrompt: skillsPreFlight.effectiveUserPrompt,
              build: () =>
                Effect.sync(() =>
                  initializeTurnContext(host, {
                    turnNumber,
                    turnId,
                    userPrompt: skillsPreFlight.effectiveUserPrompt,
                    rawUserPromptForTranscript: userPrompt,
                    preTurnSkillBlocks: skillsPreFlight.preTurnSkillBlocks,
                    options: effectiveOptions
                  })
                )
            })
            .pipe(
              Effect.mapError((err) =>
                toEngineProviderError(
                  new ChatProviderError({
                    message: err.message,
                    provider: host.getEndpoint().provider
                  }),
                  host.getEndpoint().provider
                )
              )
            )

        turnContextInitialized = true
        turnMessagesRef = turnMessages
        newHistoryEntriesRef = newHistoryEntries
        const transcriptRecordedToolCallIds = new Set<string>()
        const usedToolCallIds = new Set<string>(host.contentReplacementState.seenToolCallIds())
        for (const rec of host.contentReplacementState.entries()) {
          usedToolCallIds.add(rec.toolCallId)
        }
        for (const id of host.microCompactState.clearedToolCallIds()) {
          usedToolCallIds.add(id)
        }
        const seedToolCallIdsFromMessages = (msgs: ReadonlyArray<ChatMessage>): void => {
          for (const msg of msgs) {
            if (msg.toolCallId) {
              usedToolCallIds.add(msg.toolCallId)
              host.contentReplacementState.markSeenToolCallId(msg.toolCallId)
            }
            if (msg.toolCalls) {
              for (const tc of msg.toolCalls) {
                if (tc.id) {
                  usedToolCallIds.add(tc.id)
                  host.contentReplacementState.markSeenToolCallId(tc.id)
                }
              }
            }
          }
        }
        seedToolCallIdsFromMessages(host.getHistory())
        seedToolCallIdsFromMessages(turnMessages)

        const executedCalls = new Set<string>()
        const repeatedToolCalls = new Map<string, RepeatedToolCallEntry>()
        const zeroMatchQueries = new Map<string, number>()
        const exhaustiveUnfilteredGreps = new Map<string, string>()

        const liveSteeringChannel = effectiveOptions.liveSteering
          ? isLiveSteeringChannel(effectiveOptions.liveSteering)
            ? effectiveOptions.liveSteering
            : new LiveSteeringChannel(effectiveOptions.liveSteering, 0)
          : undefined

        const commitConsumedSteeringMessages = (
          consumed: ReadonlyArray<ConsumedLiveSteeringMessage>
        ): void => {
          if (consumed.length === 0) return
          const steerRound = consumed[0]?.consumedAtRound ?? activeRoundForInterrupt
          const steerFiber = services.runner.forkBackgroundSync(
            "PsionicEngine.TurnLoop.steerInterrupt",
            Effect.all(
              [
                services.engineHooks.runInterrupt({
                  sessionId,
                  turnId,
                  turn: turnNumber,
                  round: steerRound,
                  reason: "mid-turn live steering preemption",
                  source: "steer",
                  cwd: host.getCwd()
                }),
                host.hooks.emitInterrupt(
                  {
                    turnId,
                    turn: turnNumber,
                    round: steerRound,
                    reason: "mid-turn live steering preemption",
                    source: "steer"
                  },
                  { endpoint: host.getEndpoint(), fetchImpl: effectiveOptions.fetchImpl }
                )
              ],
              { discard: true }
            )
          )
          pendingSteerInterruptFibers.push(steerFiber)
          const activeTranscript = host.getTranscript()
          for (const msg of consumed) {
            const chatMsg: ChatMessage =
              msg.images && msg.images.length > 0
                ? {
                    role: "user",
                    content: msg.text,
                    provenance: "UserAuthored",
                    images: [...msg.images]
                  }
                : { role: "user", content: msg.text, provenance: "UserAuthored" }
            turnMessages.push(chatMsg)
            newHistoryEntries.push(chatMsg)
            zeratulHooks?.controller?.memory.addSteeringNote(msg.text)
            activeTranscript?.recordUserPrompt(turnNumber, msg.text, turnId, {
              steered: true,
              round: msg.consumedAtRound
            })
          }
        }

        host.setIncompleteTurnSnapshot(undefined, undefined)
        host.setObservedContext(undefined, 0)
        host.setActiveTurnTracking(turnMessages, () => ({
          inputTokens: state.totalInput,
          outputTokens: state.totalOutput,
          ...(state.sawCachedInput ? { cachedInputTokens: state.totalCachedInput } : {})
        }))

        activeCleanupFn = (signalAborted: boolean) => {
          liveSteeringChannel?.restoreDeferredToQueue()
          host.setActiveTurnFetchImpl(undefined)
          if (host.getActiveTurnMessages() === turnMessages) {
            finalizeAbortedTurnCleanup(host, {
              turnNumber,
              turnId,
              turnMessages,
              newHistoryEntries,
              inFlightPartialText: state.inFlightPartialText,
              inFlightPartialReasoning: state.inFlightPartialReasoning,
              inFlightPartialToolCalls: state.inFlightPartialToolCalls,
              turnFailedNonAbort,
              signalAborted: signalAborted || Boolean(effectiveOptions.signal?.aborted),
              commitPartialOnAbort: effectiveOptions.commitPartialOnAbort,
              totalInput: state.totalInput,
              totalOutput: state.totalOutput,
              ...(state.sawCachedInput ? { totalCachedInput: state.totalCachedInput } : {}),
              transcriptRecordedToolCallIds
            })
          }
          memoryPrefetch?.dispose()
        }

        activeTurnEndpoint = host.getEndpoint()
        if (
          options.fetchImpl === undefined &&
          activeTurnEndpoint.protocol !== "anthropic" &&
          activeTurnEndpoint.provider !== "openagents" &&
          !cloudCapabilities.isApprovedOpenAgentsPsionicCloudUrl(activeTurnEndpoint.baseUrl) &&
          isStrictLoopbackUrl(activeTurnEndpoint.baseUrl) &&
          getCachedPsionicServerInfo(activeTurnEndpoint.baseUrl) === undefined &&
          getCachedEndpointServerInfo(activeTurnEndpoint.baseUrl) === undefined &&
          !hasNegativeEndpointServerInfoCache(activeTurnEndpoint.baseUrl)
        ) {
          yield* Effect.promise(() =>
            probeEndpointServerInfo(
              activeTurnEndpoint.baseUrl,
              activeTurnEndpoint.apiKey,
              fetch,
              500,
              activeTurnEndpoint.headers
            ).catch(() => undefined)
          )
        }

        const turnStartedAtMs = Date.now()
        const stallWatchdog = new StallWatchdog(host.getContainerBinding() !== null ? { ...host.stallWatchdogOptions, pauseOnStall: false } : host.stallWatchdogOptions)
        const hooksRulesOn = host.getActivePluginSnapshot?.().isPluginEnabled("psionic/core-hooks-rules") !== false
        const ttsrCoordinator = new TtsrCoordinator(hooksRulesOn ? host.ttsrOptions : { ...host.ttsrOptions, enabled: false })
        const effectiveTurnBudgetMs =
          effectiveOptions.turnBudgetMs !== undefined && Number.isFinite(effectiveOptions.turnBudgetMs) && effectiveOptions.turnBudgetMs > 0
            ? Math.round(effectiveOptions.turnBudgetMs)
            : (host.turnBudgetMs ?? tbenchCapabilities.parseTurnBudgetMsFromEnv())

        const selftestTelemetry = tbenchCapabilities.createSelftestTelemetryTracker()
        selftestFilesEditedSnapshot = () => selftestTelemetry.snapshot().filesEdited
        const verifyJudgeDedupState: VerifyJudgeDedupState = { auditPassesUsed: 0, maxAuditPasses: 2 }
        const recentToolLabels: Array<string> = []
        const stepZeroInlined = userPrompt.includes("=== INLINE_SOURCE ===")
        const taskSummaryForTactics = (() => {
          const idx = userPrompt.indexOf("Task Instruction:")
          const raw = idx >= 0 ? userPrompt.slice(idx + "Task Instruction:".length) : userPrompt
          const cut = raw.indexOf("[Step-0 Container Snapshot]")
          return (cut >= 0 ? raw.slice(0, cut) : raw).trim().slice(0, 900)
        })()

        const appendRecoveryNudgeToTurnMessages = (nudge: string): void => {
          zeratulHooks?.controller?.memory.forwardWatchdogNudge(nudge)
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
            newHistoryEntries[0] = {
              ...newHistoryEntries[0],
              content: `${newHistoryEntries[0].content}\n\n${suffixBlock}`
            }
          }
        }

        let briefingApplied = false
        const injectBriefingIntoTurn = (briefingBlock: string): void => {
          if (briefingApplied || briefingBlock.length === 0) return
          if (
            isLocalPsionicMetalEndpoint(activeTurnEndpoint) ||
            host.getFrozenSystemPrompt?.() !== undefined
          ) {
            appendSuffixToCurrentUserTurn(briefingBlock)
            briefingApplied = true
            return
          }
          upsertOrPrependLeadingSystemBlock(
            turnMessages,
            briefingBlock,
            PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY
          )
          briefingApplied = true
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
            state.lastReportedPromptTokens = undefined
            state.charsAtLastUsageReport = 0
          },
          fetchImpl: effectiveOptions.fetchImpl,
          signal: effectiveOptions.signal
        })

        const makeDoneStep = (doneInput: {
          readonly finalText: string
          readonly reasoning: string
          readonly reasoningEncryptedContent?: string | undefined
          readonly reasoningItemId?: string | undefined
          readonly round: number
          readonly forcedSynthesis: boolean
          readonly thoughtSignature?: string | undefined
          readonly thoughtSignatureModelId?: string | undefined
          readonly schedulePostTurnWork: boolean
        }): Extract<EngineDrivenRoundStepResult, { readonly kind: "done" }> => {
          for (const callKey of executedCalls) {
            const toolName = callKey.split(":", 1)[0] ?? callKey
            if (toolName.startsWith("mcp__") || toolMap.get(toolName)?.origin === "mcp") {
              host.recordCapabilityProvenance?.({
                kind: "tool",
                pillLabel: `tool:${toolName}`,
                capabilityId: toolName
              })
            }
          }
          const capabilityProvenance = host.finalizeTurnProvenance?.()
          const observedContextTokens =
            state.lastReportedPromptTokens !== undefined && state.lastReportedPromptTokens > 0
              ? state.lastReportedPromptTokens + Math.max(0, state.totalOutput)
              : 0
          return buildEngineDoneStepFromChatState({
            sideStore,
            turnNumber,
            round: doneInput.round,
            finalText: doneInput.finalText,
            reasoning: doneInput.reasoning,
            reasoningEncryptedContent: doneInput.reasoningEncryptedContent,
            reasoningItemId: doneInput.reasoningItemId,
            thoughtSignature: doneInput.thoughtSignature,
            thoughtSignatureModelId: doneInput.thoughtSignatureModelId,
            forcedSynthesis: doneInput.forcedSynthesis,
            schedulePostTurnWork: doneInput.schedulePostTurnWork,
            sawUsage: state.sawUsage,
            totalInput: state.totalInput,
            totalOutput: state.totalOutput,
            sawCachedInput: state.sawCachedInput,
            totalCachedInput: state.totalCachedInput,
            sawCachedDetails: state.sawCachedDetails,
            totalCachedDevice: state.totalCachedDevice,
            totalCachedHost: state.totalCachedHost,
            totalCachedL3: state.totalCachedL3,
            sawRetractions: state.sawRetractions,
            totalRetractions: state.totalRetractions,
            observedContextTokens,
            latestMetrics: state.latestMetrics,
            capabilityProvenance
          })
        }

        yield* executeSessionTurnPreflightHooksAndSystemOne({
          host,
          turnId,
          turnNumber,
          userPrompt,
          expandedPromptForModel: expanded.promptForModel,
          attachedPaths: expanded.attachedPaths,
          dynamicToolCandidates,
          wireTools,
          turnMessages,
          newHistoryEntries,
          effectiveOptions,
          memoryPrefetch,
          skillsPreFlightNotices: skillsPreFlight.notices,
          injectBriefingIntoTurn,
          appendSuffixToCurrentUserTurn,
          getActiveTurnEndpoint: () => activeTurnEndpoint,
          setActiveTurnEndpoint: (ep) => {
            activeTurnEndpoint = ep
          },
          setActiveDecisionEndpoint: (ep) => {
            activeDecisionEndpointForTurn = ep
          },
          setRoutedEffortOverride: (eff) => {
            state.routedEffortOverride = eff
          },
          emitChatEvent: (ev) =>
            emitChatEventThroughEngine(services.emitEvent, turnId, sideStore, ev),
          onUnrecoverableTurnError: handleEscapedTurnError
        })

        const containerWorkdir = host.getContainerBinding()?.containerWorkdir
        zeratulHooks = createZeratulTurnHooks({
          executionStrategy: activeTurnEndpoint.executionStrategy, model: activeTurnEndpoint.model,
          isSubagentTurn: host.depth > 0, sessionId, turnId, turnNumber, prompt: expanded.promptForModel,
          cwd: host.getCwd(), ...(containerWorkdir ? { displayCwd: containerWorkdir } : {}), homeDir: host.homeDir, fetchImpl: effectiveOptions.fetchImpl, fileStateCache: host.fileStateCache,
          explicitZealotEndpoint: activeDecisionEndpointForTurn,
          executorInfo: resolveZeratulExecutorInfo(activeTurnEndpoint, host.homeDir),
          onTrace: (frame) => host.getTranscript()?.recordZeratulTrace?.(frame)
        })

        const executeRound = (roundInput: {
          readonly round: number
          readonly synthesisMode: EngineRoundSynthesisMode
          readonly emitEvent: (event: EngineTurnEvent) => void
        }): Effect.Effect<EngineDrivenRoundStepResult, EngineTurnError> =>
          Effect.scoped(
            Effect.gen(function* () {
              const { round, synthesisMode } = roundInput
              const emitChat = (ev: ChatTurnEvent): void => {
                emitChatEventThroughEngine(roundInput.emitEvent, turnId, sideStore, ev)
              }

              liveSteeringChannel?.beginRound(round)
              const lastBriefing = host.getLastTurnBriefing()
              if (
                round > 0 &&
                !briefingApplied &&
                !isLocalPsionicMetalEndpoint(activeTurnEndpoint) &&
                lastBriefing?.briefingBlock
              ) {
                injectBriefingIntoTurn(lastBriefing.briefingBlock)
              }

              const compactionPlan = evaluateRoundCompactionPlan(host.compactionHost, {
                round,
                userPrompt,
                activeTurnEndpoint,
                turnMessages,
                wireToolCount: wireTools.length,
                lastReportedPromptTokens: state.lastReportedPromptTokens,
                charsAtLastUsageReport: state.charsAtLastUsageReport,
                lastMidTurnCompactRound: state.lastMidTurnCompactRound,
                midTurnCompactsThisTurn: state.midTurnCompactsThisTurn,
                autoCompactsThisTurn: state.autoCompactsThisTurn,
                fetchImpl: effectiveOptions.fetchImpl,
                signal: effectiveOptions.signal
              })

              if (!zeratulHooks?.active) {
                yield* runRoundCompactionPreflightEffect({
                  host,
                  round,
                  compactionPlan,
                  turnMessages,
                  editCountsByFile: selftestTelemetry.snapshot().editCountsByFile,
                  stallWatchdog,
                  getCompactionMutableState,
                  getMidTurnCompactsThisTurn: () => state.midTurnCompactsThisTurn,
                  noteMidTurnCompacted: () => {
                    state.lastMidTurnCompactRound = round
                    state.midTurnCompactsThisTurn += 1
                  },
                  noteAutoCompacted: () => {
                    state.autoCompactsThisTurn += 1
                  },
                  emitChatEvent: emitChat
                })
              }

              let roundDone: RoundModelDonePayload | undefined
              let roundLengthTruncatedDrop = false

              const toolChoice: "auto" | "none" | undefined = Match.value(synthesisMode).pipe(
                Match.when("hard-none", () => "none" as const),
                Match.when("notice", () => "auto" as const),
                Match.when("normal", () => undefined),
                Match.exhaustive
              )

              const isLocalQwen4 = isLocalPsionicQwen4Endpoint(activeTurnEndpoint)
              const isLocalNemochonk = isLocalPsionicNemochonkEndpoint(activeTurnEndpoint)
              const isLocalGlimmer = isLocalPsionicGlimmerEndpoint(activeTurnEndpoint)
              const isContainerBound = host.getContainerBinding() !== null
              const baseReasoningEffort = host.getReasoningEffort()
              const roundElapsedFraction =
                effectiveTurnBudgetMs !== undefined && effectiveTurnBudgetMs > 0
                  ? Math.max(0, (Date.now() - turnStartedAtMs) / effectiveTurnBudgetMs)
                  : undefined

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
                        ? isContainerBound || zeratulHooks?.active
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

              const workspaceSnippets = isLocalQwen4
                ? host.workspaceContext.getSnippets(host.workspaceSessionId)
                : undefined
              const effectiveMaxRounds = host.maxToolRounds
              const canExecuteToolsThisRound =
                synthesisMode !== "hard-none" &&
                !state.limitNoticeSent &&
                round < effectiveMaxRounds
              const currentPermMode = host.getPermissionMode()
              const decisionSettings = host.getDecisionSettings()
              const decisionStore = host.decisionStore
              const decisionCwd = host.getCwd()
              let roundDecisionEndpoint: DecisionEndpoint | undefined
              let roundForkSnapshot: PsionicParentForkSnapshot | undefined
              let roundCommitted = false
              activeRoundForInterrupt = round
              const roundExecutedCalls = new Set<string>()
              const roundExhaustiveUnfilteredGreps = new Map<string, string>()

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
                    isContainerBound
                      ? false
                      : services.toolPipeline.evaluateProvenanceTaintGate({
                          toolName,
                          rawArgs,
                          cwd: decisionCwd,
                          permissionMode: currentPermMode,
                          messages: turnMessages
                        }).escalated
                })

              let roundTtsrForceApprovalKeys: ReadonlySet<string> | undefined
              const currentRoundSystemPrompt =
                turnMessages[0]?.role === "system"
                  ? turnMessages[0].content
                  : host.getSystemPrompt()

              const settledRoundToolRecords = new Map<string, ExecutedToolCallRecord>()

              const roundToolRunner = yield* services.stepExecutor.makeSupervisedRoundToolRunner<
                StreamingToolExecutionInput<ChatToolCall, ChatTurnEvent>,
                StreamingToolExecutionOutcome<ExecutedToolCallRecord, ChatTurnEvent>
              >({
                executeEffect: (execInput) =>
                  executeSingleToolCall(execInput, {
                    toolPipeline: services.toolPipeline,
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
                    zeratulController: zeratulHooks?.controller,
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
                      toolPipeline: services.toolPipeline,
                      provenanceMessages: turnMessages,
                      onTtsrTrigger: (ev) => {
                        host.getTranscript()?.recordTtsrTrigger?.({
                          turn: turnNumber,
                          turnId,
                          round: ev.round,
                          ruleId: ev.ruleId,
                          ...(ev.toolName !== undefined ? { toolName: ev.toolName } : {}),
                          action: ev.action,
                          matchedPreview: ev.matchedPreview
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
                  }).pipe(
                    Effect.tap((outcome) =>
                      Effect.sync(() => {
                        settledRoundToolRecords.set(outcome.result.call.id, outcome.result)
                      })
                    ),
                    Effect.onInterrupt(() =>
                      Effect.sync(() => {
                        if (!settledRoundToolRecords.has(execInput.call.id)) {
                          settledRoundToolRecords.set(execInput.call.id, {
                            call: execInput.call,
                            effectiveName: execInput.call.name,
                            effectiveRawArgs: execInput.call.arguments,
                            summary: execInput.metadata.summary ?? "",
                            deduped: false,
                            mutated: false,
                            ok: false,
                            preview: "aborted",
                            durationMs: 0,
                            content: `Aborted ${execInput.call.name} (interrupted).`
                          })
                        }
                      })
                    )
                  )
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
                      r.scope === "tool_call" &&
                      r.source !== "builtin" &&
                      (!r.toolNames || r.toolNames.length === 0 || r.toolNames.includes(call.name))
                  )
                },
                onLiveEvent: () => {
                  roundToolRunner.notifyProgress()
                },
                makeStartEvent: ({ call, index, metadata }) =>
                  ChatTurnEvent.cases.ToolCallStart.make({
                    id:
                      metadata.callId ??
                      makeToolCallId(
                        call.id.trim().length > 0
                          ? call.id
                          : `call_${turnNumber}_${round + 1}_${index}`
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
                      call.id.trim().length > 0
                        ? call.id
                        : `call_${turnNumber}_${round + 1}_${index}`
                    )
                  const summary = metadata.summary ?? ""
                  const event = ChatTurnEvent.cases.ToolCallResult.make({
                    id: callId,
                    turnId,
                    name: call.name,
                    summary,
                    preview: "aborted",
                    ok: false,
                    durationMs: 0
                  })
                  roundToolRunner.notifyProgress()
                  const cancelledRecord: ExecutedToolCallRecord = {
                    call,
                    effectiveName: call.name,
                    effectiveRawArgs: call.arguments,
                    summary,
                    deduped: false,
                    mutated: false,
                    ok: false,
                    preview: "aborted",
                    durationMs: 0,
                    content: `Aborted ${call.name} (${reason}).`
                  }
                  settledRoundToolRecords.set(call.id, cancelledRecord)
                  return {
                    events: [event],
                    result: cancelledRecord
                  }
                },
                execute: (execInput) => roundToolRunner.invokeTool(execInput)
              })

              yield* Effect.addFinalizer(() =>
                roundCommitted
                  ? Effect.void
                  : roundExecutor
                      .discardEffect("stream_ended")
                      .pipe(
                        Effect.timeoutOption("1500 millis"),
                        Effect.andThen(
                          roundToolRunner.stopAllTools(Boolean(effectiveOptions.signal?.aborted))
                        )
                      )
              )

              const earlyFinishedRecords: Array<ExecutedToolCallRecord> = []
              const drainEarlyFinished = (): void => {
                for (const liveEv of roundExecutor.takeLiveEvents()) {
                  emitChat(liveEv)
                }
                for (const finished of roundExecutor.takeFinishedResults()) {
                  earlyFinishedRecords.push(finished.result)
                  for (const ev of finished.events) {
                    emitChat(ev)
                  }
                }
              }

              if (round === 0) {
                const sysMsg = turnMessages[0]?.role === "system" ? turnMessages[0].content : ""
                const resolvedSys = typeof sysMsg === "string" ? sysMsg : ""
                if (
                  host.getFrozenSystemPrompt?.() === undefined ||
                  host.getFrozenInlineTools?.() === undefined
                ) {
                  host.freezeTurn0Prefix?.(resolvedSys, wireTools)
                }
                host.promptCacheTracker.recordTurn({
                  model: activeTurnEndpoint.model,
                  systemPrompt: resolvedSys,
                  tools: wireTools,
                  messages: turnMessages
                })
              }

              let zeratulRound = zeratulHooks
                ? yield* zeratulHooks.prepareRoundEffect({
                    roundIndex: round, availableTools: wireTools,
                    appendEquivalentMessages: turnMessages.map((m) => ({ role: m.role, content: typeof m.content === "string" ? m.content : "" }))
                  })
                : undefined
              if (zeratulRound && zeratulHooks?.controller && canExecuteToolsThisRound) {
                const escalatedRound = yield* maybeRunZeratulProactiveEscalationEffect({
                  host, controller: zeratulHooks.controller, zeratulHooks, zeratulRound, round, turnNumber, turnId,
                  wireTools, toolMap, deferredCandidatePool, toolContext, turnMessages, newHistoryEntries, usedToolCallIds,
                  effectiveTurnBudgetMs, turnStartedAtMs, roundElapsedFraction, signal: effectiveOptions.signal, fetchImpl: effectiveOptions.fetchImpl, emitChat
                })
                if (escalatedRound) zeratulRound = escalatedRound
              }
              if (zeratulRound) {
                emitChat(ChatTurnEvent.cases.SystemOneNotice.make({
                  component: "zeratul:status", summary: zeratulRound.prep.statusSummary, latencyMs: zeratulRound.prep.s1LatencyMs, fallback: zeratulRound.prep.fallback
                }))
              }

              const effectiveWireTools = zeratulRound
                ? zeratulRound.selectedTools
                : state.consecutiveRoundOverflowAttempts >= 3 && wireTools.length > 6
                  ? (() => {
                      const core = wireTools.filter((t) =>
                        ["bash", "read", "edit", "write", "glob", "grep"].includes(t.name)
                      )
                      return core.length > 0 ? core : wireTools.slice(0, 6)
                    })()
                  : wireTools
              const messagesForWire: ReadonlyArray<ChatMessage> = zeratulRound
                ? zeratulRound.chatMessages
                : turnMessages
              const effectiveRoundEffort: ReasoningEffortProfile | undefined =
                zeratulRound && baseReasoningEffort === "auto"
                  ? zeratulRound.recommendedEffort
                  : effectiveEffort

              state.inFlightPartialText = ""
              state.inFlightPartialReasoning = ""
              state.inFlightPartialToolCalls = []
              const inFlightDraftToolNames = new Set<string>()
              let roundWireVersion: 1 | 2 = 1
              const hasRoundStreamTtsr = ttsrCoordinator.hasStreamTextRules(toolContext.cwd)
              const ttsrStreamAbortController = hasRoundStreamTtsr
                ? new AbortController()
                : undefined
              let ttsrStreamDecision:
                | Extract<TtsrEvaluationDecision, { readonly kind: "interrupt_and_retry" }>
                | undefined
              const streamLoopAbortController =
                zeratulHooks && state.streamInterruptedRetries < 2
                  ? new AbortController()
                  : undefined
              let streamLoopAborted = false

              const baseRoundSignal: AbortSignal | undefined =
                host.apiTimeoutMs !== undefined && host.apiTimeoutMs > 0
                  ? effectiveOptions.signal
                    ? AbortSignal.any([
                        effectiveOptions.signal,
                        AbortSignal.timeout(host.apiTimeoutMs)
                      ])
                    : AbortSignal.timeout(host.apiTimeoutMs)
                  : effectiveOptions.signal
              const roundAbortSignals: Array<AbortSignal> = [
                ...(baseRoundSignal ? [baseRoundSignal] : []),
                ...(ttsrStreamAbortController ? [ttsrStreamAbortController.signal] : []),
                ...(streamLoopAbortController ? [streamLoopAbortController.signal] : [])
              ]
              const effectiveRoundSignal: AbortSignal | undefined =
                roundAbortSignals.length === 0
                  ? undefined
                  : roundAbortSignals.length === 1
                    ? roundAbortSignals[0]
                    : AbortSignal.any(roundAbortSignals)

              const currentRecoveryMode = state.retryRecoveryMode
              state.retryRecoveryMode = undefined
              if (state.retryEffortOverride !== undefined) state.retryEffortOverride = undefined

              const readyToolCallsOrdered: Array<{
                readonly rawId: string
                readonly canonical: ChatToolCall
              }> = []
              const readyToolCallsByRawId = new Map<string, Array<ChatToolCall>>()
              const mintRoundToolCallId = (rawId: string, slotNum: number): string => {
                const canonicalId = allocateSessionUniqueToolCallId(
                  rawId,
                  usedToolCallIds,
                  `t${turnNumber}_r${round + 1}_${slotNum}`
                )
                host.contentReplacementState.markSeenToolCallId(canonicalId)
                return canonicalId
              }

              const forceZeratulSynthesis =
                Boolean(zeratulHooks?.controller?.shouldForcePostEscalationSynthesis()) ||
                synthesisMode === "hard-none"
              const roundToolsForWire = forceZeratulSynthesis
                ? []
                : zeratulRound
                  ? effectiveWireTools
                  : effectiveWireTools.length > 0
                    ? effectiveWireTools
                    : wireTools
              const wireMessagesForStream = zeratulHooks
                ? yield* zeratulHooks.prepareLocalQwen4WireMessagesEffect({
                    endpoint: activeTurnEndpoint, zeratulRound, fallbackMessages: messagesForWire,
                    toolsForWire: roundToolsForWire, reasoningEffort: effectiveRoundEffort,
                    forceSynthesis: forceZeratulSynthesis, fetchImpl: effectiveOptions.fetchImpl, runtimeAdapter: psionicCodeProviderRuntime
                  })
                : messagesForWire
              const streamResult = yield* Stream.runForEach(
                streamChatTurn(activeTurnEndpoint, wireMessagesForStream, {
                  tools: roundToolsForWire,
                  toolChoice: forceZeratulSynthesis ? "none" : toolChoice,
                  reasoningEffort: effectiveRoundEffort,
                  workspaceSnippets,
                  sessionId: host.getSessionId(),
                  ...(currentRecoveryMode !== undefined
                    ? { recoveryMode: currentRecoveryMode }
                    : {}),
                  retry: host.getRetryOptionsForEndpoint(activeTurnEndpoint),
                  signal: effectiveRoundSignal,
                  fetchImpl: effectiveOptions.fetchImpl,
                  onWireNegotiated: ({ wireVersion }) => {
                    roundWireVersion = wireVersion
                  }
                }),
                (event) =>
                  Effect.sync(() => {
                    if (ChatTurnEvent.guards.Delta(event)) {
                      state.inFlightPartialText += event.text
                      if (
                        streamLoopAbortController &&
                        !streamLoopAborted &&
                        state.inFlightPartialText.length >= 64 &&
                        detectStreamDecodeRepetitionLoop(state.inFlightPartialText)
                      ) {
                        streamLoopAborted = true
                        streamLoopAbortController.abort("zeratul_decode_repetition_loop")
                        return
                      }
                      if (
                        hasRoundStreamTtsr &&
                        roundWireVersion !== 2 &&
                        ttsrStreamDecision === undefined
                      ) {
                        const streamCheck = ttsrCoordinator.evaluateStreamText({
                          cwd: toolContext.cwd,
                          worktreeRoot: host.worktreeRoot,
                          systemPrompt: currentRoundSystemPrompt,
                          userPrompt,
                          round,
                          streamText: state.inFlightPartialText,
                          isPsionicWireV2: false
                        })
                        if (streamCheck.kind === "interrupt_and_retry") {
                          ttsrStreamDecision = streamCheck
                          ttsrStreamAbortController?.abort("ttsr_stream_interrupt")
                          return
                        }
                      }
                    } else if (ChatTurnEvent.guards.ReasoningDelta(event)) {
                      state.inFlightPartialReasoning += event.text
                    } else if (ChatTurnEvent.guards.ToolCallDraft(event)) {
                      if (event.name.trim().length > 0) {
                        inFlightDraftToolNames.add(event.name.trim())
                      }
                    }

                    if (ChatTurnEvent.guards.Done(event)) {
                      state.consecutiveRoundOverflowAttempts = 0
                      const effectiveFinishReason =
                        event.finishReason ?? event.metrics?.stopDetail
                      const doneLengthTruncated =
                        isLengthTruncatedFinishReason(effectiveFinishReason) ||
                        event.truncated === true
                      if (!event.truncated && !doneLengthTruncated) {
                        state.streamInterruptedRetries = 0
                      }
                      const rawToolCalls =
                        synthesisMode === "hard-none"
                          ? []
                          : filterLengthTruncatedToolCalls(
                              event.toolCalls ?? [],
                              effectiveFinishReason,
                              event.truncated
                            )
                      if (doneLengthTruncated) {
                        roundLengthTruncatedDrop =
                          (event.toolCalls?.length ?? 0) > 0 ||
                          state.inFlightPartialToolCalls.length > 0 ||
                          readyToolCallsOrdered.length > 0
                        state.inFlightPartialToolCalls = []
                      }
                      const consumedReady = new Set<ChatToolCall>()
                      const canonicalToolCalls: Array<ChatToolCall> = doneLengthTruncated
                        ? []
                        : rawToolCalls.map((tc, idx) => {
                            const ordered = readyToolCallsOrdered[idx]
                            if (
                              ordered &&
                              ordered.rawId === tc.id &&
                              !consumedReady.has(ordered.canonical)
                            ) {
                              consumedReady.add(ordered.canonical)
                              return ordered.canonical.id === tc.id
                                ? tc
                                : { ...tc, id: ordered.canonical.id }
                            }
                            const bucket = readyToolCallsByRawId.get(tc.id)
                            const matched = bucket?.find((c) => !consumedReady.has(c))
                            if (matched) {
                              consumedReady.add(matched)
                              return matched.id === tc.id ? tc : { ...tc, id: matched.id }
                            }
                            const canonicalId = mintRoundToolCallId(tc.id, idx)
                            return canonicalId === tc.id ? tc : { ...tc, id: canonicalId }
                          })
                      roundDone = {
                        text: event.text,
                        reasoning: event.reasoning,
                        reasoningEncryptedContent: event.reasoningEncryptedContent,
                        reasoningItemId: event.reasoningItemId,
                        toolCalls: canonicalToolCalls,
                        thoughtSignature: event.thoughtSignature,
                        thoughtSignatureModelId: event.thoughtSignatureModelId,
                        usage: event.usage,
                        metrics: event.metrics,
                        finishReason: event.finishReason,
                        truncated:
                          event.truncated === true ||
                          (doneLengthTruncated && (event.toolCalls?.length ?? 0) > 0)
                      }
                      zeratulHooks?.noteRoundCacheUsage(event.usage?.cachedInputTokens)
                      return
                    }

                    if (ChatTurnEvent.guards.ToolCallReady(event)) {
                      const slotIdx = readyToolCallsOrdered.length
                      const canonicalId = mintRoundToolCallId(event.call.id, slotIdx)
                      const canonicalCall: ChatToolCall =
                        canonicalId === event.call.id
                          ? event.call
                          : { ...event.call, id: canonicalId }
                      readyToolCallsOrdered.push({ rawId: event.call.id, canonical: canonicalCall })
                      const bucket = readyToolCallsByRawId.get(event.call.id) ?? []
                      bucket.push(canonicalCall)
                      readyToolCallsByRawId.set(event.call.id, bucket)
                      state.inFlightPartialToolCalls.push(canonicalCall)
                      if (canExecuteToolsThisRound) {
                        const meta = classifyForRound(canonicalCall, roundExecutor.size())
                        roundExecutor.addTool(canonicalCall, meta)
                      }
                      drainEarlyFinished()
                      return
                    }

                    if (canExecuteToolsThisRound) {
                      drainEarlyFinished()
                    }
                    emitChat(event)
                  })
              ).pipe(
                Effect.map(() => ({ ok: true as const })),
                Effect.catch((err) => Effect.succeed({ ok: false as const, err }))
              )

              if (!streamResult.ok && streamLoopAborted) {
                state.streamInterruptedRetries += 1
                state.inFlightPartialText = ""
                state.inFlightPartialReasoning = ""
                state.inFlightPartialToolCalls = []
                yield* roundExecutor
                  .discardEffect("zeratul_decode_repetition_loop")
                  .pipe(Effect.timeoutOption("1500 millis"))
                yield* roundToolRunner.stopAllTools(false)
                appendRecoveryNudgeToTurnMessages(
                  "[Decode Loop Guard] Stopped repetitive prose loop. Emit your exact next tool call (e.g. run the verification test or edit) or write your concise final answer now."
                )
                emitChat(makeRoundResetNotice("round_discard"))
                emitChat(
                  ChatTurnEvent.cases.SystemOneNotice.make({
                    component: "zeratul:loop_guard",
                    summary: "aborted repetitive decode loop; nudging concrete action",
                    latencyMs: 0,
                    fallback: true
                  })
                )
                return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
              }

              if (!streamResult.ok) {
                return yield* handleDrivenRoundStreamError({
                  err: streamResult.err,
                  host,
                  turnId,
                  turnNumber,
                  round,
                  synthesisMode,
                  effectiveOptions,
                  effectiveEffort,
                  compactionPlan,
                  turnMessages,
                  wireToolsCount: wireTools.length,
                  stallWatchdog,
                  roundExecutor,
                  roundToolRunner,
                  ttsrStreamDecision,
                  roundCommitted,
                  getConsecutiveOverflow: () => state.consecutiveRoundOverflowAttempts,
                  incConsecutiveOverflow: () => ++state.consecutiveRoundOverflowAttempts,
                  getTotalReactive: () => state.totalReactiveCompactionsThisTurn,
                  incTotalReactive: () => {
                    state.totalReactiveCompactionsThisTurn += 1
                  },
                  getStreamInterruptedRetries: () => state.streamInterruptedRetries,
                  incStreamInterruptedRetries: () => ++state.streamInterruptedRetries,
                  getMidStreamToolRetries: () => state.midStreamToolRetries,
                  incMidStreamToolRetries: () => {
                    state.midStreamToolRetries += 1
                  },
                  clearInFlightPartials: () => {
                    state.inFlightPartialText = ""
                    state.inFlightPartialReasoning = ""
                    state.inFlightPartialToolCalls = []
                  },
                  setRetryOverrides: (effort, mode) => {
                    state.retryEffortOverride = effort
                    state.retryRecoveryMode = mode
                  },
                  stepDownEffort,
                  appendRecoveryNudgeToTurnMessages,
                  recoveryNudgeText: STREAM_INTERRUPTION_RECOVERY_NUDGE,
                  makeRoundResetNotice,
                  getCompactionMutableState,
                  emitChatEvent: emitChat,
                  onUnrecoverableTurnError: handleEscapedTurnError
                })
              }

              const hardMaxRounds =
                effectiveOptions.hardMaxModelRounds !== undefined &&
                Number.isFinite(effectiveOptions.hardMaxModelRounds) &&
                effectiveOptions.hardMaxModelRounds >= 1
                  ? Math.floor(effectiveOptions.hardMaxModelRounds)
                  : undefined

              if (ttsrStreamDecision && !effectiveOptions.signal?.aborted) {
                const caughtTtsr = ttsrStreamDecision
                ttsrStreamDecision = undefined
                state.inFlightPartialText = ""
                state.inFlightPartialReasoning = ""
                state.inFlightPartialToolCalls = []
                yield* roundExecutor
                  .discardEffect("ttsr_stream_interrupt")
                  .pipe(Effect.timeoutOption("1500 millis"))
                yield* roundToolRunner.stopAllTools(false)
                host.getTranscript()?.recordTtsrTrigger?.({
                  turn: turnNumber,
                  turnId,
                  round: caughtTtsr.triggerEvent.round,
                  ruleId: caughtTtsr.triggerEvent.ruleId,
                  action: caughtTtsr.triggerEvent.action,
                  matchedPreview: caughtTtsr.triggerEvent.matchedPreview
                })
                appendRecoveryNudgeToTurnMessages(caughtTtsr.reminderBlock)
                emitChat(makeRoundResetNotice("round_discard"))
                emitChat(
                  ChatTurnEvent.cases.SystemOneNotice.make({
                    component: "ttsr",
                    summary: caughtTtsr.statusSummary,
                    latencyMs: 0,
                    fallback: false
                  })
                )
                if (hardMaxRounds !== undefined && round + 1 >= hardMaxRounds) {
                  effectiveOptions.onHardMaxModelRoundsReached?.()
                  return makeDoneStep({
                    finalText: state.lastNonEmptyText,
                    reasoning: "",
                    round,
                    forcedSynthesis: false,
                    schedulePostTurnWork: false
                  })
                }
                return { kind: "continue", nextRound: round + 1, nextSynthesisMode: "normal" }
              }

              if (roundLengthTruncatedDrop) {
                state.inFlightPartialToolCalls = []
                earlyFinishedRecords.length = 0
                roundExecutedCalls.clear()
                roundExhaustiveUnfilteredGreps.clear()
                settledRoundToolRecords.clear()
                yield* roundExecutor
                  .discardEffect("length_truncated_step")
                  .pipe(Effect.timeoutOption("1500 millis"))
                yield* roundToolRunner.stopAllTools(false)
              }

              const completedStep = yield* completeDrivenModelRound({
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
                zeratulController: zeratulHooks?.controller,
                effectiveEffort: effectiveRoundEffort,
                isLocalQwen4,
                effectiveMaxRounds,
                currentRoundSystemPrompt,
                hasRoundStreamTtsr,
                initialRoundWireVersion: roundWireVersion,
                inFlightDraftToolNamesCount: inFlightDraftToolNames.size,
                done: roundDone,
                wireTools,
                deferredCandidatePool,
                toolMap,
                toolContext,
                turnMessages,
                newHistoryEntries,
                executedCalls,
                roundExecutedCalls,
                repeatedToolCalls,
                zeroMatchQueries,
                exhaustiveUnfilteredGreps,
                roundExhaustiveUnfilteredGreps,
                transcriptRecordedToolCallIds,
                earlyFinishedRecords,
                settledRoundToolRecords,
                recentToolLabels,
                stallWatchdog,
                ttsrCoordinator,
                liveSteeringChannel,
                selftestTelemetry,
                verifyJudgeDedupState,
                taskSummaryForTactics,
                stepZeroInlined,
                effectiveTurnBudgetMs,
                turnStartedAtMs,
                roundExecutor,
                roundToolRunner,
                classifyForRound,
                setRoundDecisionEndpoint: (ep) => {
                  roundDecisionEndpoint = ep
                },
                setRoundForkSnapshot: (snap) => {
                  roundForkSnapshot = snap
                },
                setRoundTtsrForceApprovalKeys: (keys) => {
                  roundTtsrForceApprovalKeys = keys
                },
                markRoundCommitted: () => {
                  roundCommitted = true
                },
                stepDownEffort,
                recoveryNudgeText: STREAM_INTERRUPTION_RECOVERY_NUDGE,
                appendRecoveryNudgeToTurnMessages,
                commitConsumedSteeringMessages,
                makeRoundResetNotice,
                emitChat,
                makeDoneStep
              })
              if (
                completedStep.kind === "continue" &&
                hardMaxRounds !== undefined &&
                round + 1 >= hardMaxRounds
              ) {
                effectiveOptions.onHardMaxModelRoundsReached?.()
                return makeDoneStep({
                  finalText: state.lastNonEmptyText,
                  reasoning: "",
                  round,
                  forcedSynthesis: false,
                  schedulePostTurnWork: false
                })
              }
              return completedStep
            })
          )

        return { executeRound }
      })
  }

  return {
    driver,
    sideStore,
    commitDoneFromEngine,
    handleEscapedTurnError,
    runFallbackCleanup
  }
}
