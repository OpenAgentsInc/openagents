/**
 * Multi-round `streamTurn` execution engine: round-by-round compaction triggers, parallel
 * read-only vs serial mutating tool batch execution, continuation recovery, passive diagnostics,
 * SystemOne routing/briefing integration, and aborted-turn history commit.
 */
import {
  HookRunnerService,
  SessionEventBus,
  SessionRunner,
  ToolPipeline,
  TurnContextBuilder,
  TurnStepExecutor,
  classifyEngineInterruptSource,
  type PsionicEngineServices
} from "@openagentsinc/agent/psionic-engine/index.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import { forwardPsionicQwen4WorkspaceContext } from "@openagentsinc/agent/providers/qwen4WorkspaceContext.ts"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Match from "effect/Match"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import { tbenchCapabilities } from "#capabilities/tbench"
import { formatTurnId, makeToolCallId } from "../contracts/ids.ts"
import type { ToolExecutionContext } from "../contracts/tool.ts"
import { formatTaskNotificationsBlock } from "../runtime/taskRuntime.ts"
import { resolveTurnMemoryPrefetchSection } from "../memory/index.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import type { VerifyJudgeDedupState } from "../systemone/containerTactics.ts"
import { attachConcurrentTurnMonitor } from "../systemone/monitor.ts"
import {
  toWireToolDefinitions,
  type WorkspaceTool,
  type WorkspaceToolContext
} from "../tools/workspaceTools.ts"
import {
  AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES,
  estimateHistoryChars,
  estimateTurnPromptTokensConservative,
  isContextOverflowError,
  parseExplicitContextLimitFromError,
  planProgressiveShakeCompaction
} from "./compaction.ts"
import {
  evaluateRoundCompactionPlan,
  resolveEffectiveEndpointContextWindow,
  runMidTurnCompaction,
  runSpeculativeCutover,
  runTurnCompaction,
  updatePostTurnSpeculativeCompaction,
  type TurnCompactionMutableState
} from "./compactionCoordinator.ts"
import {
  LiveSteeringChannel,
  isLiveSteeringChannel,
  type ConsumedLiveSteeringMessage
} from "./liveSteering.ts"
import { resolveActiveDecisionEndpoint } from "./decisionGate.ts"
import { getCachedPsionicServerInfo } from "./localPsionic.ts"
import { isMutatingToolName } from "./permissions.ts"
import {
  ChatProviderError,
  ChatTurnEvent,
  getCachedEndpointServerInfo,
  isInterruptedStreamError,
  isLocalPsionicGlimmerEndpoint,
  isLocalPsionicMetalEndpoint,
  isLocalPsionicNemochonkEndpoint,
  isLocalPsionicQwen4Endpoint,
  probeEndpointServerInfo,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  streamChatTurn,
  stripLegacyStreamInterruptedUserAdvice,
  stripTrailingRepetitionLoop,
  type ChatHarnessMetrics,
  type ChatMessage,
  type ChatToolCall,
  type ChatTurnMetrics,
  type ChatUsage,
  type ProviderRecoveryMode,
  type ReasoningEffortProfile
} from "./provider.ts"
import {
  hasMalformedToolCallLeak,
  mergeHarnessMetrics,
  resolveRoundReasoningEffort,
  sanitizeAssistantOutputText,
  stripMalformedToolCallTags,
  type StreamTurnOptions
} from "./sessionTypes.ts"
import {
  StreamingToolExecutor,
  type StreamingToolExecutionInput,
  type StreamingToolExecutionOutcome
} from "./streamingToolExecutor.ts"
import type { PsionicParentForkSnapshot } from "./subagent.ts"
import { MAX_TOOL_CONCURRENCY } from "./toolOutputSpill.ts"
import { parseJsonArgsStrict, resolvePermissionTarget } from "./toolSurfaceAssembler.ts"
import {
  finalizeAbortedTurnCleanup,
  initializeTurnContext,
  prepareSystemOnePreTurn,
  recordModelRoundTelemetry,
  runContainerInLoopTacticsAndAudit,
  runContainerPreFinishVerifyRepair,
  schedulePostTurnBackgroundTasks,
  type PrefixAwareTurnLoopHost
} from "./turnSystemOne.ts"
import { hasProbedExternalCorpusCapability } from "./workspaceCorpusManager.ts"
import {
  classifyToolCallForExecutor,
  executeSingleToolCall,
  processToolBatchResults,
  type ExecutedToolCallRecord,
  type RepeatedToolCallEntry
} from "./turnToolExecutor.ts"
import { StallWatchdog } from "./stallWatchdog.ts"
import { TtsrCoordinator, type TtsrEvaluationDecision } from "./ttsrRules.ts"

const PROMPT_EXPLICIT_NO_EDIT_RE =
  /\b(?:don'?t|do\s+not|never)\s+(?:edit|change|modify|write|apply|touch|make\s+(?:any\s+)?(?:edits?|changes?))\b|\b(?:only|just)\s+(?:explain|describe|propose|plan|outline|summarize|analyze|review|inspect|check|tell\s+me|show\s+me|list|suggest|recommend)\b|\b(?:before\s+(?:editing|making|applying|changing)|ask\s+(?:me\s+)?first|wait\s+for\s+(?:my\s+)?(?:approval|confirmation|ok)|propose\s+a\s+plan|without\s+(?:editing|modifying|changing))\b/i

const PROMPT_PURE_INFO_QUESTION_RE =
  /^(?:what|why|how|where|when|who|which|is|are|does|do|did|has|have)\b/i

const PROMPT_DIRECT_ACTION_VERB_RE =
  /\b(?:remove|delete|drop|add|create|write|edit|update|change|fix|refactor|rename|replace|implement|build|wire|move|strip|clean\s+up|hide|disable|enable|patch|revert|convert|extract|inline|migrate|install|uninstall|upgrade|bump|set|make|ship|push)\b/i

const DEFERRED_EDIT_CONFIRMATION_RE =
  /(?:\b(?:want|would\s+you\s+like|do\s+you\s+want)\s+me\s+to\b|\bshould\s+i\b|\bshall\s+i\b|\blet\s+me\s+know\s+if\s+(?:you(?:'d|\s+would)?\s+like\s+me\s+to|i\s+should)\b|\bif\s+you(?:'d|\s+would)?\s+like,?\s+i\s+can\b|\bready\s+for\s+me\s+to\b)[\s\S]{0,120}?\b(?:proceed|go\s+ahead|make\s+(?:these|the|those)\s+(?:edits?|changes?)|apply\s+(?:these|the|those)|implement|edit|modify|update|remove|delete|write|fix|start\s+(?:making|applying|editing)|do\s+(?:this|that|it))\b/i

const TRAILING_PROCEED_QUESTION_RE =
  /(?:want\s+me\s+to\s+(?:proceed|go\s+ahead|do\s+(?:this|that|it))|should\s+i\s+(?:proceed|go\s+ahead|apply|make\s+the(?:se)?\s+(?:edits?|changes?))|would\s+you\s+like\s+me\s+to\s+(?:proceed|go\s+ahead|apply|make\s+the(?:se)?\s+(?:edits?|changes?)))\s*\??\s*$/i

export function userPromptRequestsDirectAction(prompt: string): boolean {
  const trimmed = prompt.trim()
  if (trimmed.length === 0) return false
  if (PROMPT_EXPLICIT_NO_EDIT_RE.test(trimmed)) return false
  if (PROMPT_PURE_INFO_QUESTION_RE.test(trimmed) && trimmed.endsWith("?")) return false
  return PROMPT_DIRECT_ACTION_VERB_RE.test(trimmed)
}

export function responseAsksConfirmationForDeferredEdits(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length === 0) return false
  const tail = trimmed.slice(-600)
  return DEFERRED_EDIT_CONFIRMATION_RE.test(tail) || TRAILING_PROCEED_QUESTION_RE.test(tail)
}

const WORKSPACE_AUTO_COMMIT_PUSH_RE =
  /\bALWAYS\s+(?:commit(?:\s+and\s+push)?|push(?:\s+(?:your\s+)?(?:completed,?\s+)?(?:verified\s+)?commits?)?)\b[\s\S]{0,140}\b(?:origin\/main|main|remote|directly)\b|\bnever\s+(?:leave\s+(?:finished|completed)\s+work\s+unpushed|ask\s+permission\s+to\s+(?:commit|push))\b/i

const PROMPT_FORBIDS_COMMIT_OR_PUSH_RE =
  /\b(?:don'?t|do\s+not|never|no|without)\s+(?:commit|push|committing|pushing)\b|\blocal[- ]only\b|\bopen\s+a\s+pr\b|\bside\s+branch\b/i

const COMMIT_PUSH_CONFIRMATION_RE =
  /(?:\b(?:want|would\s+you\s+like|do\s+you\s+want)\s+me\s+to\b|\bshould\s+i\b|\bshall\s+i\b|\blet\s+me\s+know\s+if\s+(?:you(?:'d|\s+would)?\s+like\s+me\s+to|i\s+should)\b|\bif\s+you(?:'d|\s+would)?\s+like,?\s+i\s+can\b)[\s\S]{0,100}?\b(?:commit|push)\b/i

export function workspaceInstructionsRequireAutoCommitPush(systemContent: string): boolean {
  if (!systemContent) return false
  const wsBlocks = systemContent.match(/<workspace_instructions\b[^>]*>[\s\S]*?<\/workspace_instructions>/gi)
  if (!wsBlocks || wsBlocks.length === 0) return false
  return wsBlocks.some((block) => WORKSPACE_AUTO_COMMIT_PUSH_RE.test(block))
}

/**
 * Guarantee that every tool call ID emitted within a session is unique across rounds,
 * turns, and compactions.
 *
 * Local OpenAI-compatible inference servers (e.g. PQ4A / Psionic Qwen4 / llama.cpp)
 * routinely emit sequential per-request IDs (`call_0`, `call_1`, ...). Reusing those
 * IDs across rounds corrupts `ContentReplacementState` (replaying stale `<persisted-output>`
 * envelopes over fresh tool outputs), `MicroCompactState` sticky stubs, transcript
 * deduplication, and `StreamingToolExecutor` reconciliation.
 *
 * Preserves already-unique provider IDs verbatim; disambiguates collisions deterministically.
 */
export function allocateSessionUniqueToolCallId(
  rawId: string,
  usedIds: Set<string>,
  disambiguator: string
): string {
  const trimmed = rawId.trim()
  if (trimmed.length > 0 && !usedIds.has(trimmed)) {
    usedIds.add(trimmed)
    return trimmed
  }
  const base = trimmed.length > 0 ? trimmed : "call"
  let candidate = `${base}_${disambiguator}`
  let suffix = 1
  while (usedIds.has(candidate)) {
    candidate = `${base}_${disambiguator}_${suffix}`
    suffix += 1
  }
  usedIds.add(candidate)
  return candidate
}

export function userPromptForbidsCommitOrPush(prompt: string): boolean {
  return PROMPT_FORBIDS_COMMIT_OR_PUSH_RE.test(prompt)
}

export function responseAsksConfirmationToCommitOrPush(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length === 0) return false
  return COMMIT_PUSH_CONFIRMATION_RE.test(trimmed.slice(-500))
}

export interface DuplicateRoundGuardInput {
  readonly prevConsecutiveAllDedupedRounds: number
  readonly results: ReadonlyArray<Pick<ExecutedToolCallRecord, "deduped" | "preview">>
}

export interface DuplicateRoundGuardResult {
  readonly allDeduped: boolean
  readonly nextConsecutiveAllDedupedRounds: number
  readonly shouldForceNotice: boolean
}

/**
 * Evaluates consecutive all-deduped tool rounds (#14892).
 *
 * A single `duplicate skipped` round gives the model the skip notice + prior snippet
 * with tools still enabled so it can pivot to editing or reading a new file. Only
 * `>= 2` consecutive all-deduped rounds (or a 3rd-attempt `duplicate loop blocked` /
 * `watchdog blocked retry` hard block) force `nextSynthesisMode = "notice"`.
 */
export function evaluateDuplicateRoundGuard(
  input: DuplicateRoundGuardInput
): DuplicateRoundGuardResult {
  const { prevConsecutiveAllDedupedRounds, results } = input
  if (results.length === 0) {
    return {
      allDeduped: false,
      nextConsecutiveAllDedupedRounds: prevConsecutiveAllDedupedRounds,
      shouldForceNotice: false
    }
  }
  const allDeduped = results.every((r) => r.deduped)
  if (!allDeduped) {
    return {
      allDeduped: false,
      nextConsecutiveAllDedupedRounds: 0,
      shouldForceNotice: false
    }
  }
  const nextConsecutiveAllDedupedRounds = prevConsecutiveAllDedupedRounds + 1
  const allHardLoopBlocked = results.every(
    (r) => r.preview === "duplicate loop blocked" || r.preview === "watchdog blocked retry"
  )
  return {
    allDeduped: true,
    nextConsecutiveAllDedupedRounds,
    shouldForceNotice: nextConsecutiveAllDedupedRounds >= 2 || allHardLoopBlocked
  }
}

export function runMultiStepTurn(
  host: PrefixAwareTurnLoopHost,
  input: {
    readonly userPrompt: string
    readonly baseWireTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
    readonly dynamicToolCandidates: ReadonlyArray<WorkspaceTool>
    readonly deferredCandidatePool: ReadonlyArray<WorkspaceTool>
    readonly toolMap: ReadonlyMap<string, WorkspaceTool>
    readonly toolContext: ToolExecutionContext & WorkspaceToolContext
    readonly options: StreamTurnOptions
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
      const stepExecutor = yield* TurnStepExecutor
      const contextBuilder = yield* TurnContextBuilder
      const toolPipeline = yield* ToolPipeline
      const engineHooks = yield* HookRunnerService
      const eventBus = yield* SessionEventBus
      const runner = yield* SessionRunner
      const sessionId = host.getSessionId()

      let activeCleanupFn: ((signalAborted: boolean) => void) | undefined
      let activeTurnIdForInterrupt: ReturnType<typeof formatTurnId> | undefined
      let activeTurnNumberForInterrupt = 0
      let activeRoundForInterrupt = 0
      let turnCompletedNormally = false
      let abortInterruptHookFired = false
      const pendingSteerInterruptFibers: Array<Fiber.Fiber<unknown, unknown>> = []

      return stepExecutor.runSerializedTurnStream<ChatTurnEvent, ChatProviderError>({
        sessionId,
        signal: options.signal,
        onTurnExit: (exitInfo) =>
          Effect.gen(function* () {
            const cleaned = activeCleanupFn
            activeCleanupFn = undefined
            cleaned?.(exitInfo.signalAborted || exitInfo.interrupted)

            if (pendingSteerInterruptFibers.length > 0) {
              const fibers = pendingSteerInterruptFibers.splice(0, pendingSteerInterruptFibers.length)
              yield* Fiber.awaitAll(fibers)
            }

            if (
              !turnCompletedNormally &&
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
              yield* engineHooks
                .runInterrupt({
                  sessionId,
                  ...(activeTurnIdForInterrupt !== undefined ? { turnId: activeTurnIdForInterrupt } : {}),
                  ...(activeTurnNumberForInterrupt > 0 ? { turn: activeTurnNumberForInterrupt } : {}),
                  round: activeRoundForInterrupt,
                  reason: reasonText,
                  source,
                  cwd: host.getCwd()
                })
                .pipe(Effect.catchCause(() => Effect.void))
              yield* host.hooks
                .emitInterrupt(
                  {
                    ...(activeTurnIdForInterrupt !== undefined ? { turnId: activeTurnIdForInterrupt } : {}),
                    ...(activeTurnNumberForInterrupt > 0 ? { turn: activeTurnNumberForInterrupt } : {}),
                    round: activeRoundForInterrupt,
                    reason: reasonText,
                    source
                  },
                  {
                    endpoint: host.getEndpoint(),
                    fetchImpl: options.fetchImpl
                  }
                )
                .pipe(Effect.catchCause(() => Effect.void))
            }
          }),
        buildStream: ({ slot, combinedSignal }) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const effectiveOptions: StreamTurnOptions = {
                ...options,
                signal: combinedSignal
              }
              const wireTools: Array<ReturnType<typeof toWireToolDefinitions>[number]> = [
                ...baseWireTools
              ]
              const turnNumber = host.getTurns() + 1
              const turnId = formatTurnId(sessionId, turnNumber)
              activeTurnIdForInterrupt = turnId
              activeTurnNumberForInterrupt = turnNumber
              slot.setTurnId(turnId)
              const skillsPreFlight = yield* host.runSkillsTurnPreFlight({
                userPrompt,
                options: effectiveOptions
              })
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
                    Effect.mapError(
                      (err) =>
                        new ChatProviderError({
                          message: err.message,
                          provider: host.getEndpoint().provider
                        })
                    )
                  )
              let inFlightPartialText = ""
              let inFlightPartialReasoning = ""
              let inFlightPartialToolCalls: Array<ChatToolCall> = []
              let turnFailedNonAbort = false
              const transcriptRecordedToolCallIds = new Set<string>()
              const usedToolCallIds = new Set<string>(
                host.contentReplacementState.seenToolCallIds()
              )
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

              const turnAmbientContext = yield* Effect.context<never>()
              const forkTurnEffect = Effect.runForkWith(turnAmbientContext)

              const commitConsumedSteeringMessages = (
                consumed: ReadonlyArray<ConsumedLiveSteeringMessage>
              ): void => {
                if (consumed.length === 0) return
                const steerRound = consumed[0]?.consumedAtRound ?? activeRoundForInterrupt
                const steerFiber = forkTurnEffect(
                  Effect.all(
                    [
                      engineHooks.runInterrupt({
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
                        {
                          endpoint: host.getEndpoint(),
                          fetchImpl: effectiveOptions.fetchImpl
                        }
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
                  activeTranscript?.recordUserPrompt(turnNumber, msg.text, turnId, {
                    steered: true,
                    round: msg.consumedAtRound
                  })
                }
              }

              let totalInput = 0
              let totalCachedInput = 0
              let sawCachedInput = false
              let totalCachedDevice = 0
              let totalCachedHost = 0
              let totalCachedL3 = 0
              let sawCachedDetails = false
              let totalRetractions = 0
              let sawRetractions = false
              let totalOutput = 0
              host.setIncompleteTurnSnapshot(undefined, undefined)
              host.setObservedContext(undefined, 0)
              host.setActiveTurnTracking(turnMessages, () => ({
                inputTokens: totalInput,
                outputTokens: totalOutput,
                ...(sawCachedInput ? { cachedInputTokens: totalCachedInput } : {})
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
                    inFlightPartialText,
                    inFlightPartialReasoning,
                    inFlightPartialToolCalls,
                    turnFailedNonAbort,
                    signalAborted: signalAborted || Boolean(effectiveOptions.signal?.aborted),
                    commitPartialOnAbort: effectiveOptions.commitPartialOnAbort,
                    totalInput,
                    totalOutput,
                    ...(sawCachedInput ? { totalCachedInput } : {}),
                    transcriptRecordedToolCallIds
                  })
                }
                memoryPrefetch?.dispose()
              }
  let sawUsage = false
  let latestMetrics: ChatTurnMetrics | undefined
  let aggregatedHarness: ChatHarnessMetrics | undefined
  let lastNonEmptyText = ""
  let consecutiveToolErrors = 0
  let consecutiveAllDedupedRounds = 0
  let lastRoundHadReadOrSearch = false
  let lastRoundMutated = false
  let lastRoundBashFailed = false
  let limitNoticeSent = false
  let activeTurnEndpoint = host.getEndpoint()
  if (
    options.fetchImpl === undefined &&
    activeTurnEndpoint.protocol !== "anthropic" &&
    isStrictLoopbackUrl(activeTurnEndpoint.baseUrl) &&
    getCachedPsionicServerInfo(activeTurnEndpoint.baseUrl) === undefined &&
    getCachedEndpointServerInfo(activeTurnEndpoint.baseUrl) === undefined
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
  let routedEffortOverride: ReasoningEffortProfile | undefined
  let truncatedRetries = 0
  let streamInterruptedRetries = 0
  let emptyOrMalformedRetries = 0
  let midStreamToolRetries = 0
  let lengthContinuations = 0
  let stopHookActive = false
  let autoCompactsThisTurn = 0
  let midTurnCompactsThisTurn = 0
  let lastMidTurnCompactRound = Number.NEGATIVE_INFINITY
  let lastReportedPromptTokens: number | undefined
  let charsAtLastUsageReport = 0
  let consecutiveRoundOverflowAttempts = 0
  let totalReactiveCompactionsThisTurn = 0
  let zeroWriteContinuations = 0
  let autoCommitContinuations = 0
  let containerFileWrites = 0
  let totalToolsExecuted = 0
  let consecutiveReadOnlyRounds = 0
  let retryEffortOverride: ReasoningEffortProfile | undefined
  let retryRecoveryMode: ProviderRecoveryMode | undefined
  let loopBreakEffortOverride: ReasoningEffortProfile | undefined
  let nemotronEffortOverride: ReasoningEffortProfile | undefined
  let activeDecisionEndpointForTurn: DecisionEndpoint | undefined
  let containerVerifyRepairPasses = 0
  let midTurnAuditDone = false
  let lastPhaseTacticRound = -4
  let hybridEscalated = false
  let hadToolErrorThisTurn = false
  let hadMutationThisTurn = false
  let lastToolErrorSummary = ""
  const turnStartedAtMs = Date.now()
  const stallWatchdog = new StallWatchdog(host.stallWatchdogOptions)
  const ttsrCoordinator = new TtsrCoordinator(host.ttsrOptions)
  let pausedByWatchdog = false
  const effectiveTurnBudgetMs =
    effectiveOptions.turnBudgetMs !== undefined &&
    Number.isFinite(effectiveOptions.turnBudgetMs) &&
    effectiveOptions.turnBudgetMs > 0
      ? Math.round(effectiveOptions.turnBudgetMs)
      : (host.turnBudgetMs ?? tbenchCapabilities.parseTurnBudgetMsFromEnv())
  const selftestTelemetry = tbenchCapabilities.createSelftestTelemetryTracker()
  const verifyJudgeDedupState: VerifyJudgeDedupState = {
    auditPassesUsed: 0,
    maxAuditPasses: 2
  }
  const recentToolLabels: Array<string> = []
  const stepZeroInlined = userPrompt.includes("=== INLINE_SOURCE ===")
  const taskSummaryForTactics = (() => {
    const idx = userPrompt.indexOf("Task Instruction:")
    const raw = idx >= 0 ? userPrompt.slice(idx + "Task Instruction:".length) : userPrompt
    const cut = raw.indexOf("[Step-0 Container Snapshot]")
    return (cut >= 0 ? raw.slice(0, cut) : raw).trim().slice(0, 900)
  })()

  const stepDownEffort = (current: ReasoningEffortProfile | undefined): ReasoningEffortProfile => {
    if (current === "xhigh") return "high"
    if (current === "high") return "medium"
    return "low"
  }

  const makeRoundResetNotice = (kind: "round_discard" | "round_advance"): ChatTurnEvent =>
    ChatTurnEvent.cases.SystemOneNotice.make({
      component: kind,
      summary: "",
      latencyMs: 0,
      fallback: true
    })

  const STREAM_INTERRUPTION_RECOVERY_NUDGE =
    "[Stream Interruption Recovery] Your previous response stream was interrupted before completion (timeout or connection reset — commonly triggered when generating one or more large `write`/`edit` tool-call payloads in a single turn). Continue the user's task immediately without asking for confirmation: keep reasoning concise, and if creating or editing large files or multiple documents, write one file per turn (or create a concise initial file `<= 150` lines and expand sections incrementally with `edit`) instead of batching multiple large writes in one response."

  const appendRecoveryNudgeToTurnMessages = (nudge: string): void => {
    const lastMsg = turnMessages[turnMessages.length - 1]
    if (lastMsg && lastMsg.role === "user") {
      if (lastMsg.content.includes(nudge)) return
      turnMessages[turnMessages.length - 1] = {
        ...lastMsg,
        content: `${lastMsg.content}\n\n${nudge}`
      }
      return
    }
    turnMessages.push({ role: "user", content: nudge, provenance: "SystemPolicy" })
  }

  const appendSuffixToCurrentUserTurn = (suffixBlock: string): void => {
    if (suffixBlock.length === 0) return
    for (let idx = turnMessages.length - 1; idx >= 1; idx -= 1) {
      const msg = turnMessages[idx]!
      if (msg.role === "user") {
        turnMessages[idx] = {
          ...msg,
          content: `${msg.content}\n\n${suffixBlock}`
        }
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
    if (briefingApplied || briefingBlock.length === 0 || !turnMessages[0]) return
    if (
      isLocalPsionicMetalEndpoint(activeTurnEndpoint) ||
      host.getFrozenSystemPrompt?.() !== undefined
    ) {
      appendSuffixToCurrentUserTurn(briefingBlock)
      briefingApplied = true
      return
    }
    const currentSystem = turnMessages[0].content
    const separator = currentSystem.includes(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
      ? "\n\n"
      : `\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\n`
    turnMessages[0] = {
      role: "system",
      content: `${currentSystem}${separator}${briefingBlock}`
    }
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
      lastReportedPromptTokens = undefined
      charsAtLastUsageReport = 0
    },
    fetchImpl: effectiveOptions.fetchImpl,
    signal: effectiveOptions.signal
  })

  const commitTurnDoneEvent = (doneInput: {
    readonly finalText: string
    readonly reasoning: string
    readonly reasoningEncryptedContent?: string | undefined
    readonly reasoningItemId?: string | undefined
    readonly round: number
    readonly forcedSynthesis: boolean
    readonly thoughtSignature?: string | undefined
    readonly thoughtSignatureModelId?: string | undefined
    readonly schedulePostTurnWork: boolean
  }): ChatTurnEvent => {
    turnCompletedNormally = true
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
    const hasVisibleReply = doneInput.finalText.trim().length > 0
    const assistantEntry: ChatMessage = {
      role: "assistant",
      content: doneInput.finalText,
      // Never persist degenerate reasoning-only content from an empty response into
      // conversation history — it poisons the next turn ("try again") with stale/hallucinated thoughts.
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
    newHistoryEntries.push(assistantEntry)
    inFlightPartialText = ""
    inFlightPartialReasoning = ""
    inFlightPartialToolCalls = []
    host.getHistory().push(...newHistoryEntries)
    if (doneInput.schedulePostTurnWork) {
      host.microCompactState.markTurnCompleted(Date.now())
    }
    if (host.getActiveTurnMessages() === turnMessages) {
      host.setActiveTurnTracking(undefined, undefined)
    }
    host.incrementTurns()
    if (host.depth === 0) {
      host.turnSnapshots.finishTurn(turnNumber)
    }
    if (doneInput.schedulePostTurnWork) {
      updatePostTurnSpeculativeCompaction(host.compactionHost, activeTurnEndpoint, {
        fetchImpl: effectiveOptions.fetchImpl
      })
    }
    if (sawUsage) {
      host.addTokenUsage(totalInput, totalOutput, sawCachedInput ? totalCachedInput : undefined)
    }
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
            ? {
                cachedTokensDetails: {
                  device: totalCachedDevice,
                  host: totalCachedHost,
                  l3: totalCachedL3
                }
              }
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
        turnNumber,
        userPrompt,
        finalText: doneInput.finalText,
        editedFiles: selftestTelemetry.snapshot().filesEdited,
        hadMutationThisTurn,
        hadToolErrorThisTurn,
        lastToolErrorSummary,
        activeDecisionEndpointForTurn
      })
    }
    runner.forkBackgroundSync(
      "PsionicEngine.Bus.turnCompleted",
      eventBus.publish({
        sessionId,
        turnId,
        kind: "turn.completed",
        payload: { turnNumber, rounds: doneInput.round + 1 }
      })
    )
    return ChatTurnEvent.cases.Done.make(finalDone)
  }

  const runRound = (
    round: number,
    synthesisMode: "normal" | "notice" | "hard-none"
  ): Stream.Stream<ChatTurnEvent, ChatProviderError> => {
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
      lastReportedPromptTokens,
      charsAtLastUsageReport,
      lastMidTurnCompactRound,
      midTurnCompactsThisTurn,
      autoCompactsThisTurn,
      fetchImpl: effectiveOptions.fetchImpl,
      signal: effectiveOptions.signal
    })

    const executeRoundBody = (): Stream.Stream<ChatTurnEvent, ChatProviderError> =>
      Stream.unwrap(
        Effect.gen(function* () {
      let roundDone:
        | {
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
        | undefined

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
        ? // Mistral 5 v15 places [MODEL_SETTINGS] in the static prefix; never mutate effort mid-turn
          // via retryEffortOverride / nemotronEffortOverride or the KV/GDP prefix cache invalidates!
          baseReasoningEffort === "auto"
          ? "low"
          : baseReasoningEffort
        : isLocalGlimmer
          ? // Muse Glimmer 1.5 ATEM places `Reasoning strength: N.` inside `<|start|>system`; keep
            // effort constant across rounds so the KV + SWA ring + DFlash-2 prefix cache stays 100% hot!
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
                        baseReasoningEffort === "auto" &&
                        routedEffortOverride !== undefined &&
                        !isContainerBound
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
            toolPipeline.evaluateProvenanceTaintGate({
              toolName,
              rawArgs,
              cwd: decisionCwd,
              permissionMode: currentPermMode,
              messages: turnMessages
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
            id: callId,
            turnId,
            name: call.name,
            summary,
            preview: "aborted",
            ok: false,
            durationMs: 0
          })
          roundToolRunner.notifyProgress()
          return {
            events: [event],
            result: {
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
          }
        },
        execute: (execInput) => roundToolRunner.invokeTool(execInput)
      })

      const earlyFinishedRecords: Array<ExecutedToolCallRecord> = []
      const drainEarlyFinished = (): Array<ChatTurnEvent> => {
        const out: Array<ChatTurnEvent> = [...roundExecutor.takeLiveEvents()]
        for (const finished of roundExecutor.takeFinishedResults()) {
          earlyFinishedRecords.push(finished.result)
          out.push(...finished.events)
        }
        return out
      }

      if (round === 0) {
        const sysMsg = turnMessages[0]?.role === "system" ? turnMessages[0].content : ""
        const resolvedSys = typeof sysMsg === "string" ? sysMsg : ""
        if (host.getFrozenSystemPrompt?.() === undefined) {
          host.freezeTurn0Prefix?.(resolvedSys, wireTools)
        }
        host.promptCacheTracker.recordTurn({
          model: activeTurnEndpoint.model,
          systemPrompt: resolvedSys,
          tools: wireTools,
          messages: turnMessages
        })
      }

      const effectiveWireTools =
        consecutiveRoundOverflowAttempts >= 3 && wireTools.length > 6
          ? wireTools.filter((t) =>
              ["bash", "read", "edit", "write", "glob", "grep"].includes(t.name)
            )
          : wireTools
      inFlightPartialText = ""
      inFlightPartialReasoning = ""
      inFlightPartialToolCalls = []
      const inFlightDraftToolNames = new Set<string>()
      let roundWireVersion: 1 | 2 = 1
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

      const currentRecoveryMode = retryRecoveryMode
      retryRecoveryMode = undefined
      if (retryEffortOverride !== undefined) retryEffortOverride = undefined
      const readyToolCallsOrdered: Array<{ readonly rawId: string; readonly canonical: ChatToolCall }> = []
      const readyToolCallsByRawId = new Map<string, Array<ChatToolCall>>()
      const mintRoundToolCallId = (rawId: string, slot: number): string => {
        const canonicalId = allocateSessionUniqueToolCallId(
          rawId,
          usedToolCallIds,
          `t${turnNumber}_r${round + 1}_${slot}`
        )
        host.contentReplacementState.markSeenToolCallId(canonicalId)
        return canonicalId
      }
      const modelStream = streamChatTurn(activeTurnEndpoint, turnMessages, {
        tools: effectiveWireTools.length > 0 ? effectiveWireTools : wireTools,
        toolChoice,
        reasoningEffort: effectiveEffort,
        workspaceSnippets,
        sessionId: host.getSessionId(),
        ...(currentRecoveryMode !== undefined ? { recoveryMode: currentRecoveryMode } : {}),
        retry: host.getRetryOptionsForEndpoint(activeTurnEndpoint),
        signal: effectiveRoundSignal,
        fetchImpl: effectiveOptions.fetchImpl,
        onWireNegotiated: ({ wireVersion }) => {
          roundWireVersion = wireVersion
        }
      }).pipe(
        Stream.flatMap((event): Stream.Stream<ChatTurnEvent> => {
          if (ChatTurnEvent.guards.Delta(event)) {
            inFlightPartialText += event.text
            if (hasRoundStreamTtsr && roundWireVersion !== 2 && ttsrStreamDecision === undefined) {
              const streamCheck = ttsrCoordinator.evaluateStreamText({
                cwd: toolContext.cwd,
                worktreeRoot: host.worktreeRoot,
                systemPrompt: currentRoundSystemPrompt,
                userPrompt,
                round,
                streamText: inFlightPartialText,
                isPsionicWireV2: false
              })
              if (streamCheck.kind === "interrupt_and_retry") {
                ttsrStreamDecision = streamCheck
                ttsrStreamAbortController?.abort("ttsr_stream_interrupt")
                return Stream.empty
              }
            }
          } else if (ChatTurnEvent.guards.ReasoningDelta(event)) {
            inFlightPartialReasoning += event.text
          } else if (ChatTurnEvent.guards.ToolCallDraft(event)) {
            if (event.name.trim().length > 0) {
              inFlightDraftToolNames.add(event.name.trim())
            }
          }
          if (ChatTurnEvent.guards.Done(event)) {
            consecutiveRoundOverflowAttempts = 0
            if (!event.truncated) {
              streamInterruptedRetries = 0
            }
            const rawToolCalls = synthesisMode === "hard-none" ? [] : (event.toolCalls ?? [])
            const consumedReady = new Set<ChatToolCall>()
            const canonicalToolCalls: Array<ChatToolCall> = rawToolCalls.map((tc, idx) => {
              const ordered = readyToolCallsOrdered[idx]
              if (ordered && ordered.rawId === tc.id && !consumedReady.has(ordered.canonical)) {
                consumedReady.add(ordered.canonical)
                return ordered.canonical.id === tc.id ? tc : { ...tc, id: ordered.canonical.id }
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
              truncated: event.truncated
            }
            return Stream.empty
          }
          if (ChatTurnEvent.guards.ToolCallReady(event)) {
            const slot = readyToolCallsOrdered.length
            const canonicalId = mintRoundToolCallId(event.call.id, slot)
            const canonicalCall: ChatToolCall =
              canonicalId === event.call.id ? event.call : { ...event.call, id: canonicalId }
            readyToolCallsOrdered.push({ rawId: event.call.id, canonical: canonicalCall })
            const bucket = readyToolCallsByRawId.get(event.call.id) ?? []
            bucket.push(canonicalCall)
            readyToolCallsByRawId.set(event.call.id, bucket)
            inFlightPartialToolCalls.push(canonicalCall)
            if (canExecuteToolsThisRound) {
              const meta = classifyForRound(canonicalCall, roundExecutor.size())
              roundExecutor.addTool(canonicalCall, meta)
            }
            const early = drainEarlyFinished()
            return early.length > 0 ? Stream.fromIterable(early) : Stream.empty
          }
          const early = canExecuteToolsThisRound ? drainEarlyFinished() : []
          return early.length > 0 ? Stream.fromIterable([...early, event]) : Stream.make(event)
        })
      )

      const afterModel: Stream.Stream<ChatTurnEvent, ChatProviderError> = Stream.suspend(() => {
        if (ttsrStreamDecision && !effectiveOptions.signal?.aborted) {
          const caughtTtsr = ttsrStreamDecision
          ttsrStreamDecision = undefined
          inFlightPartialText = ""
          inFlightPartialReasoning = ""
          inFlightPartialToolCalls = []
          return Stream.unwrap(
            Effect.gen(function* () {
              yield* Effect.promise(() => roundExecutor.discard("ttsr_stream_interrupt"))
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
              const ttsrNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                component: "ttsr",
                summary: caughtTtsr.statusSummary,
                latencyMs: 0,
                fallback: false
              })
              return Stream.concat(
                Stream.make(makeRoundResetNotice("round_discard"), ttsrNotice),
                Stream.suspend(() => runRound(round + 1, "normal"))
              )
            })
          )
        }
        const done = roundDone
        if (!done) return Stream.empty
        if (done.text.trim().length > 0 && done.finishReason !== "output_loop") {
          lastNonEmptyText =
            roundWireVersion === 2 ? done.text : stripTrailingRepetitionLoop(done.text)
        }
        if (done.usage) {
          sawUsage = true
          totalInput += done.usage.inputTokens
          totalOutput += done.usage.outputTokens
          if (done.usage.inputTokens > 0) {
            lastReportedPromptTokens = done.usage.inputTokens
            charsAtLastUsageReport = estimateHistoryChars(turnMessages)
            host.setObservedContext(
              done.usage.inputTokens + Math.max(0, done.usage.outputTokens),
              charsAtLastUsageReport
            )
          }
          if (done.usage.cachedInputTokens !== undefined) {
            sawCachedInput = true
            totalCachedInput += done.usage.cachedInputTokens
          }
          if (done.usage.cachedTokensDetails !== undefined) {
            sawCachedDetails = true
            totalCachedDevice += done.usage.cachedTokensDetails.device
            totalCachedHost += done.usage.cachedTokensDetails.host
            totalCachedL3 += done.usage.cachedTokensDetails.l3
          }
          if (done.usage.numRetractions !== undefined) {
            sawRetractions = true
            totalRetractions += done.usage.numRetractions
          }
          recordModelRoundTelemetry(host, {
            endpoint: activeTurnEndpoint,
            turnNumber,
            round,
            usage: done.usage
          })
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
            aggregatedHarness = mergeHarnessMetrics(aggregatedHarness, done.metrics.harness)
          }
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
            ...done.metrics,
            ...(aggregatedHarness !== undefined ? { harness: aggregatedHarness } : {}),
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
            stallWatchdog.resetOnUserSteering(round + 1)
            commitConsumedSteeringMessages(liveAccepted)
          }
        }

        if (done.toolCalls.length === 0 || synthesisMode === "hard-none") {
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
              inFlightPartialText = ""
              inFlightPartialReasoning = ""
              appendRecoveryNudgeToTurnMessages(postStreamCheck.reminderBlock)
              const ttsrNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                component: "ttsr",
                summary: postStreamCheck.statusSummary,
                latencyMs: 0,
                fallback: false
              })
              return Stream.concat(
                Stream.make(makeRoundResetNotice("round_discard"), ttsrNotice),
                Stream.suspend(() => runRound(round + 1, "normal"))
              )
            }
          }
          // Native PsionicWire v2 decoder watchdog check on tool-less rounds when repeated
          // Tier-2/3 retractions or grammar `eos_fallback` crossed watchdog thresholds (#14914).
          if (
            roundWireVersion === 2 &&
            synthesisMode === "normal" &&
            !effectiveOptions.signal?.aborted &&
            (done.metrics?.eosFallback === true ||
              (done.metrics?.numRetractions ?? 0) > 0 ||
              (done.metrics?.decoderHarnessEvents?.length ?? 0) > 0)
          ) {
            if (stallWatchdog.hasReachedDecoderThreshold()) {
              return Stream.unwrap(
                Effect.gen(function* () {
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
                    catch: () => ({ action: "none" } as const)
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
                    const pauseNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                      component: "stall_watchdog",
                      summary: dec.statusSummary,
                      latencyMs: 0,
                      fallback: true
                    })
                    return Stream.make(
                      pauseNotice,
                      makeRoundResetNotice("round_advance"),
                      ChatTurnEvent.cases.Delta.make({ text: dec.checkpointReport }),
                      commitTurnDoneEvent({
                        finalText: dec.checkpointReport,
                        reasoning: "",
                        round,
                        forcedSynthesis: false,
                        schedulePostTurnWork: true
                      })
                    )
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
                    appendRecoveryNudgeToTurnMessages(dec.injectedBlock)
                    const injectNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                      component: "stall_watchdog",
                      summary: dec.statusSummary,
                      latencyMs: 0,
                      fallback: false
                    })
                    return Stream.concat(
                      Stream.make(makeRoundResetNotice("round_discard"), injectNotice),
                      Stream.suspend(() => runRound(round + 1, "normal"))
                    )
                  }
                  return finalizeTurnAndEmitDone()
                })
              )
            }
          }
          // L1 recovery: truncated SSE, runaway thinking loop, or visible output repetition loop
          const wasThinkingLoop = done.finishReason === "thinking_loop"
          const wasOutputLoop = done.finishReason === "output_loop"
          if (
            done.truncated === true &&
            done.toolCalls.length === 0 &&
            (done.text.trim().length === 0 || wasOutputLoop || inFlightDraftToolNames.size > 0) &&
            synthesisMode === "normal" &&
            !effectiveOptions.signal?.aborted &&
            truncatedRetries < 2
          ) {
            truncatedRetries += 1
            retryEffortOverride =
              wasThinkingLoop || wasOutputLoop ? "low" : stepDownEffort(effectiveEffort)
            retryRecoveryMode = truncatedRetries === 1 ? "escape-attractor" : "fresh-prefill"
            appendRecoveryNudgeToTurnMessages(
              wasOutputLoop
                ? "Your previous response got stuck in a repetitive token loop. Do not repeat characters, numbers, or phrases — give a direct, concise answer or invoke the next concrete tool call immediately."
                : wasThinkingLoop
                  ? "Your previous response got stuck in a repetitive thinking loop before emitting any output or tool call. Stop re-analyzing known facts, keep thinking to 1-2 sentences, and immediately invoke the next concrete tool call (edit/write/bash) or write your concise plain-prose answer."
                  : STREAM_INTERRUPTION_RECOVERY_NUDGE
            )
            return Stream.concat(
              Stream.make(makeRoundResetNotice("round_discard")),
              Stream.suspend(() => runRound(round + 1, "normal"))
            )
          }
          // Empty or malformed round recovery (covers round === 0 reasoning-only/empty responses,
          // post-tool empty/malformed rounds, and empty forced-synthesis rounds).
          // Under `X-Psionic-Wire: v2` (#14914), `<tool_call>` is token-ID-authenticated by the
          // server, so literal `<tool_call>` in prose/reasoning is never a malformed leak.
          const leakedInReasoning =
            roundWireVersion === 2 ? false : hasMalformedToolCallLeak(done.reasoning)
          const leakedInText = roundWireVersion === 2 ? false : hasMalformedToolCallLeak(done.text)
          const emptyResponseRound = done.text.trim().length === 0
          const shouldRecoverEmptyOrMalformed =
            emptyResponseRound ||
            leakedInText ||
            (synthesisMode === "normal" && leakedInReasoning)
          if (
            (done.toolCalls.length === 0 || synthesisMode === "hard-none") &&
            !effectiveOptions.signal?.aborted &&
            emptyOrMalformedRetries < 2 &&
            shouldRecoverEmptyOrMalformed
          ) {
            emptyOrMalformedRetries += 1
            retryRecoveryMode =
              emptyOrMalformedRetries === 1 ? "escape-attractor" : "fresh-prefill"
            if (isLocalQwen4 && emptyResponseRound && effectiveEffort === "low") {
              retryEffortOverride = "medium"
            }
            const recoveryNudge =
              leakedInReasoning || leakedInText
                ? "Your previous response emitted a malformed or truncated tool-call fragment with no executable tool call. Do not emit raw XML tool tags in thinking or prose; invoke the next complete tool call immediately to finish the user's request, or give a concise final answer if all requested work is complete."
                : synthesisMode === "hard-none"
                  ? "Your previous final response was empty. Provide a clear, concise final answer now using only the evidence gathered above."
                  : round === 0
                    ? "Your previous response returned no visible answer or tool call. Respond directly to the user's request now with a concise answer, or invoke the next needed tool immediately."
                    : "Your previous response was empty after the tool result. Continue the user's request by invoking the next needed tool immediately, or provide a clear final summary if the work is complete."
            appendRecoveryNudgeToTurnMessages(recoveryNudge)
            return Stream.concat(
              Stream.make(makeRoundResetNotice("round_discard")),
              Stream.suspend(() => runRound(round + 1, synthesisMode))
            )
          }
          // Output-length continuation
          if (
            done.toolCalls.length === 0 &&
            done.text.trim().length > 0 &&
            (done.finishReason === "length" || done.finishReason === "max_tokens") &&
            synthesisMode === "normal" &&
            !effectiveOptions.signal?.aborted &&
            lengthContinuations < 2
          ) {
            lengthContinuations += 1
            turnMessages.push(
              { role: "assistant", content: done.text },
              {
                role: "user",
                provenance: "SystemPolicy",
                content:
                  "Your previous response hit the output token limit. Continue directly from where you stopped without repeating earlier text."
              }
            )
            return Stream.concat(
              Stream.make(makeRoundResetNotice("round_advance")),
              Stream.suspend(() => runRound(round + 1, "normal"))
            )
          }
          // Container F6 recovery: prose planning with 0 writes
          const activeBinding = host.getContainerBinding()
          if (
            activeBinding !== null &&
            done.toolCalls.length === 0 &&
            synthesisMode === "normal" &&
            !effectiveOptions.signal?.aborted &&
            containerFileWrites === 0 &&
            zeroWriteContinuations < 2
          ) {
            zeroWriteContinuations += 1
            if (done.text.trim().length > 0) {
              const planMsg: ChatMessage = { role: "assistant", content: done.text.slice(0, 3_000) }
              turnMessages.push(planMsg)
              newHistoryEntries.push(planMsg)
            }
            const nudgeMsg: ChatMessage = {
              role: "user",
              provenance: "SystemPolicy",
              content:
                "No workspace files have been written or edited yet. Do not stop with a prose plan — use `write` or `edit` right now to implement the solution and run a self-test script in `bash`."
            }
            turnMessages.push(nudgeMsg)
            newHistoryEntries.push(nudgeMsg)
            return Stream.concat(
              Stream.make(makeRoundResetNotice("round_advance")),
              Stream.suspend(() => runRound(round + 1, "normal"))
            )
          }
          // Host-workspace premature confirmation recovery: when the user already instructed
          // us to make code changes and the model stops with 0 edits asking "Want me to proceed?"
          // / "Should I apply these changes?", discard the aborted confirmation round and force
          // immediate tool execution instead of prompting the user a second time.
          if (
            activeBinding === null &&
            done.toolCalls.length === 0 &&
            synthesisMode === "normal" &&
            !effectiveOptions.signal?.aborted &&
            !hadMutationThisTurn &&
            round + 1 < effectiveMaxRounds &&
            zeroWriteContinuations < 2 &&
            userPromptRequestsDirectAction(userPrompt) &&
            responseAsksConfirmationForDeferredEdits(done.text)
          ) {
            zeroWriteContinuations += 1
            if (isLocalPsionicMetalEndpoint(activeTurnEndpoint)) {
              loopBreakEffortOverride = "low"
            }
            if (done.text.trim().length > 0) {
              turnMessages.push({ role: "assistant", content: done.text.slice(0, 3_000) })
            }
            turnMessages.push({
              role: "user",
              provenance: "SystemPolicy",
              content:
                "The user already told you to make these changes. Do NOT ask for confirmation or stop with a list of proposed edits — apply the edits right now using `edit` or `write`, run targeted verification, and then report what you changed."
            })
            return Stream.concat(
              Stream.make(makeRoundResetNotice("round_discard")),
              Stream.suspend(() => runRound(round + 1, "normal"))
            )
          }
          // Host-workspace AGENTS.md auto-commit/push enforcement: when workspace instructions
          // explicitly direct always committing & pushing completed verified work and the model
          // stops after editing to ask "Would you like me to commit/push these changes?",
          // discard that confirmation prompt and continue immediately to commit & push.
          const currentSystemContent =
            turnMessages[0]?.role === "system" ? turnMessages[0].content : ""
          if (
            activeBinding === null &&
            done.toolCalls.length === 0 &&
            synthesisMode === "normal" &&
            !effectiveOptions.signal?.aborted &&
            hadMutationThisTurn &&
            round + 1 < effectiveMaxRounds &&
            autoCommitContinuations < 1 &&
            !userPromptForbidsCommitOrPush(userPrompt) &&
            workspaceInstructionsRequireAutoCommitPush(currentSystemContent) &&
            responseAsksConfirmationToCommitOrPush(done.text)
          ) {
            autoCommitContinuations += 1
            if (isLocalPsionicMetalEndpoint(activeTurnEndpoint)) {
              loopBreakEffortOverride = "low"
            }
            if (done.text.trim().length > 0) {
              turnMessages.push({ role: "assistant", content: done.text.slice(0, 3_000) })
            }
            turnMessages.push({
              role: "user",
              provenance: "SystemPolicy",
              content:
                "Workspace instructions (AGENTS.md) explicitly require committing and pushing completed, verified changes without asking permission. Do NOT ask 'Would you like me to commit/push these changes?' — stage only the files you changed, commit with the required trailers, rebase onto origin/main, push now, and report the final result with the pushed commit SHA."
            })
            return Stream.concat(
              Stream.make(makeRoundResetNotice("round_discard")),
              Stream.suspend(() => runRound(round + 1, "normal"))
            )
          }
          // Container Tactic B + C pre-finish verify-repair
          if (
            activeBinding !== null &&
            done.toolCalls.length === 0 &&
            synthesisMode === "normal" &&
            !effectiveOptions.signal?.aborted &&
            (containerFileWrites > 0 || selftestTelemetry.snapshot().filesEdited.length > 0) &&
            containerVerifyRepairPasses < 2 &&
            tbenchCapabilities.tacticEnablesVerifyRepair(host.getContainerTacticProfile()) &&
            decisionSettings.enabled
          ) {
            const assistantSnapshot = done.text.trim().length > 0 ? done.text : lastNonEmptyText
            const preFinishSnap = selftestTelemetry.snapshot()
            return Stream.unwrap(
              Effect.gen(function* () {
                const outcome = yield* runContainerPreFinishVerifyRepair(host, {
                  activeBinding,
                  activeTurnEndpoint,
                  activeDecisionEndpointForTurn,
                  userPrompt,
                  taskSummaryForTactics,
                  assistantSnapshot,
                  filesEdited: preFinishSnap.filesEdited,
                  latestTestOutput: preFinishSnap.latestTestOutput,
                  roundsSinceLastAppEdit: preFinishSnap.roundsSinceLastAppEdit,
                  suppressTmpSelftestUntilAppEdit: preFinishSnap.suppressTmpSelftestUntilAppEdit,
                  containerVerifyRepairPasses,
                  hybridEscalated,
                  verifyJudgeDedupState,
                  effectiveTurnBudgetMs,
                  turnStartedAtMs,
                  signal: effectiveOptions.signal
                })
                hybridEscalated = outcome.hybridEscalated
                if (outcome.shouldRepair && outcome.repairContent) {
                  containerVerifyRepairPasses += 1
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
                  nemotronEffortOverride = "medium"
                  const nextStream = Stream.concat(
                    Stream.make(makeRoundResetNotice("round_advance")),
                    Stream.suspend(() => runRound(round + 1, "normal"))
                  )
                  return outcome.noticeEvent
                    ? Stream.concat(Stream.make(outcome.noticeEvent), nextStream)
                    : nextStream
                }
                const doneEvent = commitTurnDoneEvent({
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
            )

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
              commitConsumedSteeringMessages(boundarySteered)
              stallWatchdog.resetOnUserSteering(round + 1)
              limitNoticeSent = false
              consecutiveReadOnlyRounds = 0
              return Stream.concat(
                Stream.make(makeRoundResetNotice("round_advance")),
                Stream.suspend(() => runRound(round + 1, "normal"))
              )
            }
          }

          if (!effectiveOptions.signal?.aborted && host.hooks.hasHooksForEvent("Stop")) {
            return Stream.unwrap(
              Effect.gen(function* () {
                const stopHookRes = yield* host.hooks.emitStop(
                  {
                    turnId,
                    turn: turnNumber,
                    text: finalText,
                    stopHookActive,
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
                  const followUpMsg: ChatMessage = {
                    role: "user",
                    content: continuationPrompt,
                    provenance: "SystemPolicy"
                  }
                  turnMessages.push(followUpMsg)
                  newHistoryEntries.push(followUpMsg)
                  return Stream.concat(
                    Stream.make(makeRoundResetNotice("round_advance")),
                    Stream.suspend(() => runRound(round + 1, "normal"))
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
          return Stream.concat(
            Stream.make(makeRoundResetNotice("round_advance")),
            Stream.suspend(() => runRound(round + 1, "hard-none"))
          )
        }

        // Pre-execution Time-Traveling Stream Rules (`TTSR`, `OMP-05` / `#14888`):
        // Evaluate tool calls BEFORE committing `assistantWithCalls` or starting any deferred
        // side-effecting tool (`write`, `edit`, `bash`).
        let pendingTtsrWarningBlocks: ReadonlyArray<string> = []
        const resolvedTtsrCalls = done.toolCalls.flatMap((call) => {
          const baseTool = toolMap.get(call.name)
          if (!baseTool) return [{ toolName: call.name, rawArgs: call.arguments }]
          const permTarget = resolvePermissionTarget(
            call,
            baseTool,
            deferredCandidatePool,
            toolMap
          )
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
          inFlightPartialText = ""
          inFlightPartialReasoning = ""
          inFlightPartialToolCalls = []
          return Stream.unwrap(
            Effect.gen(function* () {
              yield* Effect.promise(() => roundExecutor.discard("ttsr_interrupt"))
              yield* roundToolRunner.stopAllTools(false)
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
                component: "ttsr",
                summary: toolTtsrDecision.statusSummary,
                latencyMs: 0,
                fallback: false
              })
              return Stream.concat(
                Stream.make(makeRoundResetNotice("round_discard"), ttsrNotice),
                Stream.suspend(() => runRound(round + 1, "normal"))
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
        turnMessages.push(assistantWithCalls)
        newHistoryEntries.push(assistantWithCalls)
        inFlightPartialText = ""
        inFlightPartialReasoning = ""
        inFlightPartialToolCalls = []

        let nextSynthesisMode: "normal" | "notice" =
          round + 1 >= effectiveMaxRounds ? "notice" : "normal"
        const activeTranscript = host.getTranscript()
        const spillSessionId = activeTranscript?.sessionId ?? host.spillSessionId
        const activeEndpoint = host.getEndpoint()
        const cloudApiKey = host.getCloudAuth()?.accessToken
        const currentEffortForGate = host.getReasoningEffort()

        const toolExecutionStream: Stream.Stream<ChatTurnEvent, ChatProviderError> =
          Stream.callback<ChatTurnEvent, ChatProviderError>((queue) =>
            Effect.forkScoped(
              Effect.gen(function* () {
                roundForkSnapshot = {
                  provider: activeTurnEndpoint.provider,
                  model: activeTurnEndpoint.model,
                  baseUrl: activeTurnEndpoint.baseUrl,
                  systemPrompt: turnMessages[0]?.content ?? host.getSystemPrompt(),
                  messages: turnMessages.slice(1).map((m) => ({
                    ...m,
                    ...(m.toolCalls ? { toolCalls: m.toolCalls.map((tc) => ({ ...tc })) } : {})
                  }))
                }

                const hasMutatingCall = done.toolCalls.some((call) => {
                  const t = toolMap.get(call.name)
                  if (!t) return false
                  const permTarget = resolvePermissionTarget(
                    call,
                    t,
                    deferredCandidatePool,
                    toolMap
                  )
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
                  roundDecisionEndpoint = activeDecisionEndpoint
                  host.setLastDecisionEndpoint(activeDecisionEndpoint)
                }

                const remainingRecords = yield* stepExecutor.drainRoundToolsMask({
                  executor: roundExecutor,
                  runner: roundToolRunner,
                  alreadyEmittedCount: earlyFinishedRecords.length,
                  toolCalls: done.toolCalls,
                  classify: classifyForRound,
                  onEvent: (ev) => {
                    Queue.offerUnsafe(queue, ev)
                  },
                  userInterrupted: () =>
                    Boolean(effectiveOptions.signal?.aborted) ||
                    slot.getInterruptionReason() !== undefined
                })

                const results: Array<ExecutedToolCallRecord> = [
                  ...earlyFinishedRecords,
                  ...remainingRecords
                ]
                for (const k of roundExecutedCalls) executedCalls.add(k)
                for (const [q, prev] of roundExhaustiveUnfilteredGreps) {
                  exhaustiveUnfilteredGreps.set(q, prev)
                }
                roundCommitted = true

                const dedupeGuard = evaluateDuplicateRoundGuard({
                  prevConsecutiveAllDedupedRounds: consecutiveAllDedupedRounds,
                  results
                })
                consecutiveAllDedupedRounds = dedupeGuard.nextConsecutiveAllDedupedRounds
                const duplicateLoopDetected = dedupeGuard.shouldForceNotice
                if (duplicateLoopDetected) {
                  nextSynthesisMode = "notice"
                  if (isLocalPsionicMetalEndpoint(activeTurnEndpoint)) {
                    loopBreakEffortOverride = "high"
                  }
                } else if (
                  dedupeGuard.allDeduped &&
                  isLocalPsionicMetalEndpoint(activeTurnEndpoint)
                ) {
                  loopBreakEffortOverride = "high"
                }
                const currentContainerBinding = host.getContainerBinding()
                const batchOut = yield* processToolBatchResults(host, {
                  toolPipeline,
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
                  zeroMatchQueries,
                  repeatedToolCalls,
                  transcriptRecordedToolCallIds,
                  turnMessages,
                  newHistoryEntries,
                  consecutiveToolErrors,
                  hadMutationThisTurn,
                  hadToolErrorThisTurn,
                  lastToolErrorSummary
                })
                const workspaceDirty = batchOut.workspaceDirty
                const roundHadReadOrSearch = batchOut.roundHadReadOrSearch
                const roundMutated = batchOut.roundMutated
                const roundBashFailed = batchOut.roundBashFailed
                consecutiveToolErrors = batchOut.consecutiveToolErrors
                hadMutationThisTurn = batchOut.hadMutationThisTurn
                hadToolErrorThisTurn = batchOut.hadToolErrorThisTurn
                lastToolErrorSummary = batchOut.lastToolErrorSummary
                if (batchOut.loopBreakEffortOverride !== undefined) {
                  loopBreakEffortOverride = batchOut.loopBreakEffortOverride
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
                        // ignore malformed bash JSON
                      }
                    }
                  }
                }

                const appendToLastToolMsg = (note: string): void => {
                  const lastIdx = turnMessages.length - 1
                  const prevMsg = turnMessages[lastIdx]
                  if (prevMsg && prevMsg.role === "tool") {
                    turnMessages[lastIdx] = {
                      ...prevMsg,
                      content: `${prevMsg.content}\n\n${note}`
                    }
                  }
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

                lastRoundHadReadOrSearch = roundHadReadOrSearch
                lastRoundMutated = roundMutated
                lastRoundBashFailed = roundBashFailed
                for (const r of results) {
                  totalToolsExecuted += 1
                  recentToolLabels.push(`${r.call.name}(${r.summary.slice(0, 48)})${r.ok ? "" : ":ERR"}`)
                  if (recentToolLabels.length > 16) recentToolLabels.shift()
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
                  containerFileWrites += 1
                  consecutiveReadOnlyRounds = 0
                } else {
                  consecutiveReadOnlyRounds += 1
                }

                // Host-workspace read-only spin & compaction-thrash guard:
                // Prevents unbounded 30+ round inspection loops after repeated compactions and
                // nudges direct action requests into editing before hitting the round cap.
                if (currentContainerBinding === null && !hadMutationThisTurn) {
                  const totalCompactionsThisTurn =
                    midTurnCompactsThisTurn + autoCompactsThisTurn + totalReactiveCompactionsThisTurn
                  const wantsDirectAction = userPromptRequestsDirectAction(userPrompt)
                  const approachingCap =
                    wantsDirectAction && effectiveMaxRounds >= 6 && round + 3 === effectiveMaxRounds
                  const shouldNudgeReadOnly = wantsDirectAction
                    ? consecutiveReadOnlyRounds === 6 ||
                      consecutiveReadOnlyRounds === 11 ||
                      approachingCap
                    : consecutiveReadOnlyRounds === 10 || consecutiveReadOnlyRounds === 16
                  if (shouldNudgeReadOnly) {
                    appendToLastToolMsg(
                      wantsDirectAction
                        ? `[Progress Check] ${consecutiveReadOnlyRounds} consecutive read-only tool rounds elapsed with 0 file edits/writes. ` +
                            "Stop re-reading files you already inspected and apply the requested edits right now with `edit` or `write`. Never stop to ask the user for confirmation to make changes they already requested."
                        : `[Progress Check] ${consecutiveReadOnlyRounds} consecutive read-only tool rounds elapsed with 0 file edits/writes. ` +
                            "Stop re-reading files you already inspected. If the user asked for code changes, apply the edit/write now; if they only asked a question, give your concise final answer in plain prose."
                    )
                    if (isLocalPsionicMetalEndpoint(activeTurnEndpoint)) {
                      loopBreakEffortOverride = "low"
                    }
                  } else if (
                    consecutiveReadOnlyRounds >= 20 &&
                    totalCompactionsThisTurn >= 3 &&
                    nextSynthesisMode === "normal"
                  ) {
                    nextSynthesisMode = "notice"
                    if (isLocalPsionicMetalEndpoint(activeTurnEndpoint)) {
                      loopBreakEffortOverride = "low"
                    }
                  }
                }

                const tacticsRes = yield* runContainerInLoopTacticsAndAudit(host, {
                  emitEvent: (ev) => {
                    Queue.offerUnsafe(queue, ev)
                  },
                  currentContainerBinding,
                  activeTurnEndpoint,
                  activeDecisionEndpointForTurn,
                  userPrompt,
                  taskSummaryForTactics,
                  stepZeroInlined,
                  lastNonEmptyText,
                  round,
                  effectiveMaxRounds,
                  results,
                  recentToolLabels,
                  containerFileWrites,
                  consecutiveReadOnlyRounds,
                  consecutiveToolErrors,
                  roundBashFailed,
                  totalToolsExecuted,
                  lastPhaseTacticRound,
                  midTurnAuditDone,
                  containerVerifyRepairPasses,
                  hybridEscalated,
                  verifyJudgeDedupState,
                  effectiveTurnBudgetMs,
                  turnStartedAtMs,
                  signal: effectiveOptions.signal,
                  telemetrySnap,
                  roundTelemetry,
                  turnMessagesLength: turnMessages.length,
                  appendToLastToolMsg
                })
                lastPhaseTacticRound = tacticsRes.lastPhaseTacticRound
                if (tacticsRes.nemotronEffortOverride !== undefined) {
                  nemotronEffortOverride = tacticsRes.nemotronEffortOverride
                }
                midTurnAuditDone = tacticsRes.midTurnAuditDone
                containerVerifyRepairPasses = tacticsRes.containerVerifyRepairPasses
                hybridEscalated = tacticsRes.hybridEscalated
                if (tacticsRes.markSuppressTmpSelftest) {
                  selftestTelemetry.markSuppressTmpSelftestUntilAppEdit()
                }

                if (workspaceDirty) {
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
                const boundarySteered = liveSteeringChannel
                  ? liveSteeringChannel.drainRoundBoundary(round + 1)
                  : []
                if (boundarySteered.length > 0) {
                  stallWatchdog.resetOnUserSteering(round + 1)
                  limitNoticeSent = false
                  nextSynthesisMode = "normal"
                  consecutiveReadOnlyRounds = 0
                  consecutiveAllDedupedRounds = 0
                }

                const watchdogDecision =
                  boundarySteered.length > 0
                    ? ({ action: "none" } as const)
                    : yield* Effect.tryPromise({
                        try: () =>
                          stallWatchdog.evaluateRound({
                            round,
                            userGoal: userPrompt,
                            results: results.map((r) => ({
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
                            activeEndpoint: activeTurnEndpoint,
                            cloudAuth: host.getCloudAuth(),
                            fetchImpl: effectiveOptions.fetchImpl,
                            signal: effectiveOptions.signal
                          }),
                        catch: () => ({ action: "none" } as const)
                      }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)))

                if (watchdogDecision.action !== "none") {
                  for (const ev of watchdogDecision.transcriptEvents) {
                    activeTranscript?.recordWatchdogIntervention?.({
                      turn: turnNumber,
                      turnId,
                      round: ev.round,
                      level: ev.level,
                      reason: ev.reason,
                      ...(ev.signature !== undefined ? { signature: ev.signature } : {}),
                      summary: ev.summary
                    })
                  }
                  Queue.offerUnsafe(
                    queue,
                    ChatTurnEvent.cases.SystemOneNotice.make({
                      component: "stall_watchdog",
                      summary: watchdogDecision.statusSummary,
                      latencyMs: 0,
                      fallback: watchdogDecision.action === "pause"
                    })
                  )
                  if (watchdogDecision.action === "pause") {
                    pausedByWatchdog = true
                    Queue.offerUnsafe(queue, makeRoundResetNotice("round_advance"))
                    Queue.offerUnsafe(
                      queue,
                      ChatTurnEvent.cases.Delta.make({ text: watchdogDecision.checkpointReport })
                    )
                    Queue.offerUnsafe(
                      queue,
                      commitTurnDoneEvent({
                        finalText: watchdogDecision.checkpointReport,
                        reasoning: "",
                        round,
                        forcedSynthesis: false,
                        schedulePostTurnWork: true
                      })
                    )
                    Queue.endUnsafe(queue)
                    return
                  }
                  appendToLastToolMsg(watchdogDecision.injectedBlock)
                }

                const midTurnNotifications = host.taskRuntime.drainPendingNotifications(host.agentId)
                const midTurnNotificationBlock = formatTaskNotificationsBlock(midTurnNotifications)
                const midTurnAsyncHookBlock = host.hooks.drainAsyncHookAttachment() ?? ""
                if (
                  nextSynthesisMode === "notice" ||
                  midTurnNotificationBlock.length > 0 ||
                  midTurnAsyncHookBlock.length > 0
                ) {
                  const userParts: Array<string> = []
                  if (midTurnNotificationBlock.length > 0) userParts.push(midTurnNotificationBlock)
                  if (midTurnAsyncHookBlock.length > 0) userParts.push(midTurnAsyncHookBlock)
                  if (nextSynthesisMode === "notice") {
                    limitNoticeSent = true
                    userParts.push(
                      duplicateLoopDetected
                        ? "Duplicate tool call loop detected. Using only the evidence gathered above, write your concise final answer now in plain prose without calling more tools or wrapping your answer in <summary> or XML tags. Do NOT ask the user for confirmation (e.g. 'Want me to proceed?') to perform changes they already requested."
                        : "Configured round limit reached for this turn. Using only the evidence gathered above, write your concise final answer now in plain prose without calling more tools or wrapping your answer in <summary> or XML tags. Do NOT ask the user for confirmation (e.g. 'Want me to proceed?') to perform changes they already requested."
                    )
                  }
                  const injectedProvenance = /backend="http"/i.test(midTurnAsyncHookBlock)
                    ? ("UntrustedExternal" as const)
                    : midTurnNotificationBlock.length > 0 &&
                        midTurnAsyncHookBlock.length === 0 &&
                        nextSynthesisMode !== "notice"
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
                  commitConsumedSteeringMessages(boundarySteered)
                }
                Queue.endUnsafe(queue)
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
          Stream.unwrap(
            Effect.gen(function* () {
              yield* Effect.promise(() => roundExecutor.discard("stream_error"))
              yield* roundToolRunner.stopAllTools(Boolean(effectiveOptions.signal?.aborted))
              if (ttsrStreamDecision && !effectiveOptions.signal?.aborted) {
                const caughtTtsr = ttsrStreamDecision
                inFlightPartialText = ""
                inFlightPartialReasoning = ""
                inFlightPartialToolCalls = []
                host.getTranscript()?.recordTtsrTrigger?.({
                  turn: turnNumber,
                  turnId,
                  round: caughtTtsr.triggerEvent.round,
                  ruleId: caughtTtsr.triggerEvent.ruleId,
                  action: caughtTtsr.triggerEvent.action,
                  matchedPreview: caughtTtsr.triggerEvent.matchedPreview
                })
                appendRecoveryNudgeToTurnMessages(caughtTtsr.reminderBlock)
                const ttsrNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                  component: "ttsr",
                  summary: caughtTtsr.statusSummary,
                  latencyMs: 0,
                  fallback: false
                })
                return Stream.concat(
                  Stream.make(makeRoundResetNotice("round_discard"), ttsrNotice),
                  Stream.suspend(() => runRound(round + 1, "normal"))
                )
              }
              if (
                isContextOverflowError(err) &&
                !effectiveOptions.signal?.aborted &&
                consecutiveRoundOverflowAttempts < 4 &&
                totalReactiveCompactionsThisTurn < 24 &&
                host.compactionHost.getConsecutiveCompactionFailures() <
                  AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES &&
                turnMessages.length >= 2
              ) {
                consecutiveRoundOverflowAttempts += 1
                totalReactiveCompactionsThisTurn += 1
                const explicitLimit = parseExplicitContextLimitFromError(err.message)
                const observedCeiling =
                  explicitLimit ??
                  Math.max(
                    2_048,
                    Math.floor(
                      Math.min(
                        compactionPlan.estimatedTurnTokens,
                        compactionPlan.activeMidTurnPromptTokens
                      ) * 0.78
                    )
                  )
                const prevLearned = host.compactionHost.getLearnedContextWindowTokens()
                host.compactionHost.setLearnedContextWindowTokens(
                  prevLearned !== undefined ? Math.min(prevLearned, observedCeiling) : observedCeiling
                )
                const attemptNum = consecutiveRoundOverflowAttempts
                const res = yield* runTurnCompaction(
                  host.compactionHost,
                  getCompactionMutableState(),
                  "reactive_compact",
                  true,
                  attemptNum
                )
                const canRetryWithLeanTools = attemptNum === 3 && wireTools.length > 6
                if (!res.compacted && !canRetryWithLeanTools) {
                  return Stream.fail(err)
                }
                if (res.compacted && host.getEffectiveContextWindowTokens() > 8_192) {
                  stallWatchdog.recordCompaction()
                }
                const retryStream = Stream.concat(
                  Stream.make(makeRoundResetNotice("round_discard")),
                  Stream.suspend(() => runRound(round, synthesisMode))
                )
                return res.notice
                  ? Stream.concat(Stream.make(res.notice), retryStream)
                  : retryStream
              }
              if (
                !roundCommitted &&
                !effectiveOptions.signal?.aborted &&
                isInterruptedStreamError(err) &&
                streamInterruptedRetries < 3
              ) {
                streamInterruptedRetries += 1
                retryEffortOverride = stepDownEffort(effectiveEffort)
                retryRecoveryMode =
                  streamInterruptedRetries === 1 ? "escape-attractor" : "fresh-prefill"
                appendRecoveryNudgeToTurnMessages(STREAM_INTERRUPTION_RECOVERY_NUDGE)
                const retryNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                  component: "provider_retry",
                  summary:
                    "Stream interrupted mid-turn; continuing automatically in incremental steps…",
                  latencyMs: 0,
                  fallback: false
                })
                return Stream.concat(
                  Stream.make(makeRoundResetNotice("round_discard"), retryNotice),
                  Stream.suspend(() => runRound(round, synthesisMode))
                )
              }
              if (
                roundExecutor.size() > 0 &&
                !roundCommitted &&
                !effectiveOptions.signal?.aborted &&
                err.status === undefined &&
                midStreamToolRetries < 1
              ) {
                midStreamToolRetries += 1
                const retryNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                  component: "provider_retry",
                  summary:
                    "Mid-stream SSE failed after speculative tool start; discarded in-flight tools and retrying round.",
                  latencyMs: 0,
                  fallback: false
                })
                return Stream.concat(
                  Stream.make(makeRoundResetNotice("round_discard"), retryNotice),
                  Stream.suspend(() => runRound(round, synthesisMode))
                )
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
              return Stream.fail(cleanedErr)
            })
          )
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

    if (compactionPlan.shouldAttemptMidTurnCompact) {
      return Stream.unwrap(
        Effect.gen(function* () {
          const midRes = yield* runMidTurnCompaction(
            host.compactionHost,
            getCompactionMutableState(),
            {
              reportedBeforeTokens: compactionPlan.activeMidTurnPromptTokens,
              keepRecentRounds: compactionPlan.midTurnKeepRecentRounds,
              editCountsByFile: selftestTelemetry.snapshot().editCountsByFile
            }
          )
          if (midRes.compacted) {
            lastMidTurnCompactRound = round
            midTurnCompactsThisTurn += 1
            stallWatchdog.recordCompaction()
            const body = executeRoundBody()
            return midRes.notice ? Stream.concat(Stream.make(midRes.notice), body) : body
          }
          if (
            compactionPlan.shouldProactivelyCompact &&
            midTurnCompactsThisTurn === 0 &&
            round > compactionPlan.midTurnKeepRecentRounds
          ) {
            host.compactionHost.speculativeCompaction.clearSession(host.workspaceSessionId)
            autoCompactsThisTurn += 1
            const fallbackRes = yield* runTurnCompaction(
              host.compactionHost,
              getCompactionMutableState(),
              "auto_compact",
              false
            )
            if (fallbackRes.compacted && host.getEffectiveContextWindowTokens() > 8_192) {
              stallWatchdog.recordCompaction()
            }
            const body = executeRoundBody()
            return fallbackRes.notice
              ? Stream.concat(Stream.make(fallbackRes.notice), body)
              : body
          }
          return executeRoundBody()
        })
      )
    }
    if (compactionPlan.pendingSpeculativeCutover && turnMessages[0]) {
      const specOutcome = compactionPlan.pendingSpeculativeCutover
      return Stream.unwrap(
        Effect.gen(function* () {
          const cutoverRes = yield* runSpeculativeCutover(
            host.compactionHost,
            getCompactionMutableState(),
            specOutcome
          )
          if (!cutoverRes.compacted) {
            return executeRoundBody()
          }
          autoCompactsThisTurn += 1
          if (host.getEffectiveContextWindowTokens() > 8_192) {
            stallWatchdog.recordCompaction()
          }
          const body = executeRoundBody()
          return cutoverRes.notice ? Stream.concat(Stream.make(cutoverRes.notice), body) : body
        })
      )
    }
    if (compactionPlan.shouldProactivelyCompact) {
      host.compactionHost.speculativeCompaction.clearSession(host.workspaceSessionId)
      autoCompactsThisTurn += 1
      return Stream.unwrap(
        Effect.map(
          runTurnCompaction(
            host.compactionHost,
            getCompactionMutableState(),
            "auto_compact",
            false
          ),
          (res) => {
            if (res.compacted && host.getEffectiveContextWindowTokens() > 8_192) {
              stallWatchdog.recordCompaction()
            }
            const body = executeRoundBody()
            return res.notice ? Stream.concat(Stream.make(res.notice), body) : body
          }
        )
      )
    }
    return executeRoundBody()
  }

  const shouldBriefTurn =
    host.depth === 0 &&
    host.getContainerBinding() === null &&
    host.getDecisionSettings().enabled &&
    (turnNumber === 1 || host.getHistory().length === 0)
  const shouldPrepareSystemOne = host.depth === 0
  host.beginTurnProvenance?.()

  const turnStream: Stream.Stream<ChatTurnEvent, ChatProviderError> = shouldPrepareSystemOne
    ? Stream.unwrap(
        Effect.gen(function* () {
          const admittedPlugins = host.getAdmittedPlugins?.()
          const epochPinnedSnapshotA =
            (admittedPlugins?.length ?? 0) > 0 || host.isInHistorySelectToolsEnabled?.() === true
          const prep = yield* prepareSystemOnePreTurn(host, {
            userPrompt,
            expandedPromptForModel: expanded.promptForModel,
            attachedPaths: expanded.attachedPaths,
            shouldBriefTurn,
            dynamicToolCandidates,
            wireTools,
            turnMessages,
            injectBriefingIntoTurn,
            admittedPlugins,
            epochPinnedSnapshotA,
            appendUserTurnSuffix: appendSuffixToCurrentUserTurn
          })
          if (prep.activeDecisionEndpoint) {
            activeDecisionEndpointForTurn = prep.activeDecisionEndpoint
          }
          if (prep.blockedError) {
            return Stream.fail(prep.blockedError)
          }
          const extraPreEvents: Array<ChatTurnEvent> = []
          if (prep.activeTurnEndpoint.model !== activeTurnEndpoint.model) {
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
                const sys = turnMessages[0]!
                turnMessages.length = 0
                turnMessages.push(sys, ...shakenRouted.compactedMessages)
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
          activeTurnEndpoint = prep.activeTurnEndpoint
          if (prep.routedEffortOverride !== undefined) {
            routedEffortOverride = prep.routedEffortOverride
          }
          const combinedPreEvents = [...prep.preEvents, ...extraPreEvents]
          if (combinedPreEvents.length > 0) {
            return Stream.concat(Stream.fromIterable(combinedPreEvents), runRound(0, "normal"))
          }
          return runRound(0, "normal")
        })
      )
    : runRound(0, "normal")

  const hookWrappedTurnStream: Stream.Stream<ChatTurnEvent, ChatProviderError> = Stream.unwrap(
    Effect.gen(function* () {
      const hookOverrides = {
        endpoint: activeTurnEndpoint,
        fetchImpl: effectiveOptions.fetchImpl,
        signal: effectiveOptions.signal
      }
      const sessionStartRes = yield* host.hooks.emitSessionStartIfNeeded(
        {
          turnId,
          mode: host.getMode(),
          model: host.getEndpoint().model,
          permissionMode: host.getPermissionMode()
        },
        hookOverrides
      )
      if (sessionStartRes?.composed.additionalContext && turnMessages[0]) {
        const sessionStartBlock = `<session_start_hook_context>\n${sessionStartRes.composed.additionalContext}\n</session_start_hook_context>`
        if (host.getFrozenSystemPrompt?.() !== undefined) {
          appendSuffixToCurrentUserTurn(sessionStartBlock)
        } else {
          const currentSystem = turnMessages[0].content
          const separator = currentSystem.includes(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
            ? "\n\n"
            : `\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\n`
          turnMessages[0] = {
            role: "system",
            content: `${currentSystem}${separator}${sessionStartBlock}`
          }
        }
      }

      const promptHookRes = yield* host.hooks.emitUserPromptSubmit(
        {
          turnId,
          prompt: userPrompt,
          turn: turnNumber
        },
        hookOverrides
      )
      if (promptHookRes.composed.decision === "deny" || !promptHookRes.composed.continue) {
        return Stream.fail(
          new ChatProviderError({
            message: promptHookRes.composed.reason ?? "Prompt blocked by UserPromptSubmit hook.",
            provider: "hook"
          })
        )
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

      const prefetchedMemorySection = yield* Effect.promise(() =>
        resolveTurnMemoryPrefetchSection(memoryPrefetch, {
          query: userPrompt,
          budgetMs: 50,
          memoryStore: host.memoryStore
        })
      )
      if (prefetchedMemorySection.length > 0) {
        appendSuffixToCurrentUserTurn(prefetchedMemorySection)
      }

      const leadingNotices: Array<ChatTurnEvent> = []
      const pendingModelSwitchNotice = host.consumeModelSwitchRecalibrationNotice?.()
      if (pendingModelSwitchNotice) {
        leadingNotices.push(
          ChatTurnEvent.cases.SystemOneNotice.make({
            component: "model_switch_shake",
            summary: pendingModelSwitchNotice,
            latencyMs: 0,
            fallback: false
          })
        )
      }
      if (skillsPreFlight.notices.length > 0) {
        leadingNotices.push(...skillsPreFlight.notices)
      }
      return leadingNotices.length > 0
        ? Stream.concat(Stream.fromIterable(leadingNotices), turnStream)
        : turnStream
    })
  )

  const monitoredStream =
    host.depth === 0
      ? attachConcurrentTurnMonitor(hookWrappedTurnStream, {
          userPrompt,
          decisionEndpoint: host.getLastDecisionEndpoint(),
          settings: host.getDecisionSettings(),
          store: host.decisionStore
        })
      : hookWrappedTurnStream

  return monitoredStream.pipe(
    Stream.tapError((error) =>
      Effect.sync(() => {
        const isAbortErr =
          Boolean(effectiveOptions.signal?.aborted) ||
          (/abort|interrupt|cancel/i.test(error.message) && !isInterruptedStreamError(error))
        if (!isAbortErr) turnFailedNonAbort = true
        if (host.depth === 0) {
          host.turnSnapshots.discardIfEmptyAndUncommitted(turnNumber)
        }
        const hadAnyAssistantProgress =
          inFlightPartialText.length > 0 ||
          inFlightPartialReasoning.length > 0 ||
          inFlightPartialToolCalls.length > 0 ||
          newHistoryEntries.some((m) => m.role === "assistant")
        if (!isAbortErr || hadAnyAssistantProgress) {
          host.getTranscript()?.recordError(turnNumber, error.message, turnId)
        }
      })
    ),
    Stream.ensuring(
      Effect.sync(() => {
        const cleaned = activeCleanupFn
        activeCleanupFn = undefined
        cleaned?.(Boolean(effectiveOptions.signal?.aborted))
      })
    )
  )
            })
          )
      })
    })
  )
}
