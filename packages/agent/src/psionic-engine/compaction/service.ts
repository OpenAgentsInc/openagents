import { compactMidTurnMessages } from "./midTurn.ts"
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import {
  buildCompactBenchSummary,
  createEmptyHarnessDiagnostics,
  type OaHarnessDiagnostics
} from "../../oaHarnessCore.ts"
import {
  DEFAULT_SPECULATIVE_PERSIST_RATIO,
  DEFAULT_SPECULATIVE_START_RATIO,
  SpeculativeCompactionOrchestrator,
  type SpeculativeCompactionConfig,
  type SpeculativeCompactionSnapshot
} from "../../speculativeCompaction.ts"
import type { EngineChatMessage } from "../contracts.ts"
import { SessionEventBusConfig, SessionEventBusConfigNode } from "../SessionEventBus.ts"
import { repairToolPairInvariants } from "./boundaries.ts"
import {
  MicroCompactState,
  decideMicroCompactMode,
  microCompactMessages,
  type MicroCompactOptions,
  type MicroCompactResult
} from "./microCompact.ts"
import {
  buildPostCompactionRestoration,
  type PostCompactionRestorationInput,
  type PostCompactionRestorationOutput
} from "./restoration.ts"
import {
  planProgressiveShakeCompaction,
  type ProgressiveShakeOptions,
  type ProgressiveShakeResult
} from "./shake.ts"
import {
  runSmolscanCompaction,
  type SmolscanCompactionOptions,
  type SmolscanCompactionResult
} from "./smolscan.ts"
import { engineMessagesToCompactable } from "./speculative.ts"
import { compactForOverflowRecovery, type OverflowRecoveryResult } from "./overflowAndDecision.ts"
import {
  SHRINK_STEPS,
  estimateHistoryTokens,
  type CompactionMessageLike,
  type MidTurnCompactionResult
} from "./types.ts"
export interface FullCompactionInput<TMessage extends CompactionMessageLike = EngineChatMessage> {
  readonly sessionId: string
  readonly messages: ReadonlyArray<TMessage>
  readonly cwd: string
  readonly contextWindowTokens: number
  readonly focus?: string | undefined
  readonly activeTasksSummary?: string | undefined
  readonly keepTailMessages?: number | undefined
  readonly summarizer?: ((prompt: string) => Effect.Effect<string, unknown>) | undefined
}
export interface FullCompactionResult<TMessage extends CompactionMessageLike = EngineChatMessage> {
  readonly compacted: boolean
  readonly summary: string
  readonly messages: ReadonlyArray<TMessage>
  readonly beforeMessages: number
  readonly afterMessages: number
  readonly beforeTokens: number
  readonly afterTokens: number
}
export interface SpeculativeStepInput<TMessage extends CompactionMessageLike = EngineChatMessage> {
  readonly sessionId: string
  readonly historyMessages: ReadonlyArray<TMessage>
  readonly estimatedPromptTokens: number
  readonly contextWindowTokens: number
  readonly cwd: string
  readonly pinnedUserGoal?: string | undefined
  readonly singleSlotLocal?: boolean | undefined
  readonly foregroundTurnActive?: boolean | undefined
}
export type SpeculativeStepDecision<TMessage extends CompactionMessageLike = EngineChatMessage> =
  | { readonly action: "disabled" }
  | { readonly action: "none" }
  | {
      readonly action: "started_background"
      readonly snapshotCount: number
      readonly snapshotPrefixDigest: string
    }
  | { readonly action: "discarded_stale"; readonly reason: string }
  | {
      readonly action: "growth_guarded"
      readonly growthTokens: number
      readonly requiredGrowthTokens: number
    }
  | {
      readonly action: "committed_cutover"
      readonly messages: ReadonlyArray<TMessage>
      readonly summary: string
      readonly beforeMessages: number
      readonly afterMessages: number
      readonly beforeTokens: number
      readonly afterTokens: number
      readonly snapshotCount: number
      readonly snapshotPrefixDigest: string
      readonly preservedTailCount: number
      readonly cutoverDurationMs: number
      readonly timeSavedMs: number
    }
export interface CompactionServiceShape {
  readonly microCompactState: MicroCompactState
  readonly diagnostics: OaHarnessDiagnostics
  readonly getSuppressedSingleSlotLlmCount: () => number
  readonly applyMicroCompact: <TMessage extends CompactionMessageLike>(
    messages: ReadonlyArray<TMessage>,
    options?: Omit<MicroCompactOptions, "state"> & {
      readonly contextWindowTokens?: number | undefined
    }
  ) => MicroCompactResult<TMessage>
  readonly evaluateSpeculativeStep: <TMessage extends CompactionMessageLike>(
    input: SpeculativeStepInput<TMessage>
  ) => SpeculativeStepDecision<TMessage>
  readonly getSpeculativeSnapshot: (sessionId?: string) => SpeculativeCompactionSnapshot | undefined
  readonly waitForSpeculativeInFlight: (
    sessionId?: string
  ) => Effect.Effect<SpeculativeCompactionSnapshot | null>
  readonly compactHistory: <TMessage extends CompactionMessageLike>(
    input: FullCompactionInput<TMessage>
  ) => Effect.Effect<FullCompactionResult<TMessage>>
  readonly planProgressiveShake: <TMessage extends CompactionMessageLike>(
    messages: ReadonlyArray<TMessage>,
    options?: ProgressiveShakeOptions
  ) => ProgressiveShakeResult<TMessage>
  readonly compactMidTurn: <TMessage extends CompactionMessageLike>(
    turnMessages: ReadonlyArray<TMessage>,
    options?: Parameters<typeof compactMidTurnMessages>[1]
  ) => MidTurnCompactionResult<TMessage>
  readonly compactForOverflow: <TMessage extends CompactionMessageLike>(
    nonSystem: ReadonlyArray<TMessage>,
    options: {
      readonly systemContent: string
      readonly userPrompt?: string | undefined
      readonly attempt: number
    }
  ) => OverflowRecoveryResult<TMessage>
  readonly runSmolscan: <TMessage extends CompactionMessageLike>(
    history: ReadonlyArray<TMessage>,
    options?: SmolscanCompactionOptions<TMessage>
  ) => Effect.Effect<SmolscanCompactionResult<TMessage>>
  readonly buildRestoration: <TMessage extends CompactionMessageLike>(
    input: PostCompactionRestorationInput<TMessage>
  ) => PostCompactionRestorationOutput<TMessage>
  readonly resetSession: (sessionId?: string) => void
}
export class CompactionService extends Context.Service<CompactionService, CompactionServiceShape>()(
  "@openagentsinc/agent/psionic-engine/CompactionService"
) {}
export interface CompactionServiceOptions {
  readonly defaultSessionId: string
  readonly speculativeEnabled?: boolean | undefined
  readonly startRatio?: number | undefined
  readonly persistRatio?: number | undefined
  readonly minGrowthTokensAfterCompaction?: number | undefined
  readonly summarizeAsync?: SpeculativeCompactionConfig["summarizeAsync"]
}
export const makeCompactionService = Effect.fn("PsionicEngine.CompactionService.make")(function* (
  options: CompactionServiceOptions
) {
  const microState = new MicroCompactState()
  const diagnostics = createEmptyHarnessDiagnostics()
  const suppressedSessions = new Set<string>()
  let suppressedSingleSlotLlmCount = 0
  const specEnabled = options.speculativeEnabled !== false
  const startRatio = options.startRatio ?? DEFAULT_SPECULATIVE_START_RATIO
  const persistRatio = Math.max(
    startRatio + 1e-6,
    options.persistRatio ?? DEFAULT_SPECULATIVE_PERSIST_RATIO
  )
  const rawSummarizeAsync = options.summarizeAsync
  const guardedSummarizeAsync: SpeculativeCompactionConfig["summarizeAsync"] = rawSummarizeAsync
    ? async (summaryInput) => {
        if (suppressedSessions.delete(summaryInput.sessionId)) {
          suppressedSingleSlotLlmCount += 1
          return buildCompactBenchSummary({
            messages: summaryInput.compactableMessages,
            cwd: summaryInput.cwd,
            trackedFiles: [],
            trackedCmds: [],
            editEpoch: 0,
            includeMemTrace: false,
            includeWorkingSet: false,
            contextWindowTokens: summaryInput.contextWindowTokens,
            pinnedUserGoal: summaryInput.pinnedUserGoal,
            pinnedUserConstraints: summaryInput.pinnedUserConstraints,
            initialDirtyPaths: summaryInput.initialDirtyPaths
          }).summary
        }
        return rawSummarizeAsync(summaryInput)
      }
    : undefined
  const orchestrator = new SpeculativeCompactionOrchestrator({
    startRatio,
    persistRatio,
    minGrowthTokensAfterCompaction: options.minGrowthTokensAfterCompaction,
    summarizeAsync: guardedSummarizeAsync
  })
  const applyMicroCompact: CompactionServiceShape["applyMicroCompact"] = (messages, opts) => {
    const effectiveMode =
      opts?.mode ??
      (opts?.contextWindowTokens
        ? decideMicroCompactMode({
            currentTokens: estimateHistoryTokens(messages),
            contextWindowTokens: opts.contextWindowTokens,
            lastTurnCompletedAtMs: microState.lastTurnCompletedAtMs,
            nowMs: opts.nowMs
          }).mode
        : "sticky_only")
    return microCompactMessages(messages, { ...opts, mode: effectiveMode, state: microState })
  }
  const evaluateSpeculativeStep: CompactionServiceShape["evaluateSpeculativeStep"] = <
    TMessage extends CompactionMessageLike
  >(
    input: SpeculativeStepInput<TMessage>
  ): SpeculativeStepDecision<TMessage> => {
    if (!specEnabled) return { action: "disabled" }
    const beforeMessages = input.historyMessages.length
    const beforeTokens = estimateHistoryTokens(input.historyMessages)
    const suppressLlm = input.singleSlotLocal === true && input.foregroundTurnActive === true
    if (orchestrator.store.getInFlight(input.sessionId) === undefined) {
      if (suppressLlm) suppressedSessions.add(input.sessionId)
      else suppressedSessions.delete(input.sessionId)
    }
    const outcome = orchestrator.evaluateContextStep<TMessage>({
      sessionId: input.sessionId,
      messages: input.historyMessages,
      toCompactable: engineMessagesToCompactable,
      buildCheckpointMessage: (checkpointText) =>
        ({ role: "user", content: checkpointText }) as TMessage,
      estimatedPromptTokens: input.estimatedPromptTokens,
      contextWindowTokens: input.contextWindowTokens,
      cwd: input.cwd,
      trackedFiles: [],
      trackedCmds: [],
      editEpoch: 0,
      includeMemTrace: false,
      includeWorkingSet: false,
      pinnedUserGoal: input.pinnedUserGoal,
      diagnostics
    })
    if (
      outcome.action !== "started_background" &&
      orchestrator.store.getInFlight(input.sessionId) === undefined
    ) {
      suppressedSessions.delete(input.sessionId)
    }
    if (outcome.action === "committed_cutover") {
      const repaired = repairToolPairInvariants(outcome.messages)
      const afterTokens = estimateHistoryTokens(repaired)
      return {
        action: "committed_cutover",
        messages: repaired,
        summary: outcome.summary,
        beforeMessages,
        afterMessages: repaired.length,
        beforeTokens,
        afterTokens,
        snapshotCount: outcome.snapshotCount,
        snapshotPrefixDigest: outcome.snapshotPrefixDigest,
        preservedTailCount: outcome.preservedTailCount,
        cutoverDurationMs: outcome.cutoverDurationMs,
        timeSavedMs: outcome.timeSavedMs
      }
    }
    return outcome
  }
  const compactHistory = Effect.fn("PsionicEngine.CompactionService.compactHistory")(function* <
    TMessage extends CompactionMessageLike
  >(input: FullCompactionInput<TMessage>) {
    const beforeMessages = input.messages.length
    const beforeTokens = estimateHistoryTokens(input.messages)
    if (beforeMessages <= 2) {
      return {
        compacted: false,
        summary: "",
        messages: input.messages,
        beforeMessages,
        afterMessages: beforeMessages,
        beforeTokens,
        afterTokens: beforeTokens
      } satisfies FullCompactionResult<TMessage>
    }
    const systemPrefix = input.messages.filter((m) => m.role === "system")
    const nonSystem = input.messages.filter((m) => m.role !== "system")
    const keepTail = Math.max(0, Math.min(nonSystem.length - 1, input.keepTailMessages ?? 4))
    const splitIdx = Math.max(1, nonSystem.length - keepTail)
    const baseExtractive = buildCompactBenchSummary({
      messages: engineMessagesToCompactable(nonSystem.slice(0, splitIdx)),
      cwd: input.cwd,
      trackedFiles: [],
      trackedCmds: [],
      editEpoch: 0,
      includeMemTrace: false,
      includeWorkingSet: false,
      contextWindowTokens: input.contextWindowTokens
    }).summary
    let summaryText = baseExtractive
    if (input.summarizer) {
      for (const ratio of [0.7, 0.5, 0.35, 0.2, 0.1, ...SHRINK_STEPS]) {
        const maxChars = Math.max(2_000, Math.floor(input.contextWindowTokens * 4 * ratio))
        const focusLine = input.focus ? `\nFocus directive: ${input.focus}` : ""
        const prompt = `${baseExtractive.slice(0, maxChars)}${focusLine}\n\nProduce a concise, lossless technical checkpoint preserving file paths, identifiers, and user constraints.`
        const llmAttempt = yield* input.summarizer(prompt).pipe(Effect.option)
        if (llmAttempt._tag === "Some" && llmAttempt.value.trim().length > 0) {
          summaryText = llmAttempt.value.trim()
          break
        }
      }
    }
    if (input.activeTasksSummary && input.activeTasksSummary.trim().length > 0) {
      summaryText = `${summaryText}\n\n## Active Background Tasks & Subagents\n${input.activeTasksSummary.trim()}`
    }
    const checkpointMsg = {
      role: "user" as const,
      content: `<conversation-checkpoint>\n${summaryText}\n</conversation-checkpoint>`
    } as TMessage
    const assembled = repairToolPairInvariants([
      ...systemPrefix,
      checkpointMsg,
      ...nonSystem.slice(splitIdx)
    ])
    const afterTokens = estimateHistoryTokens(assembled)
    orchestrator.recordCompactionCommitted(input.sessionId, assembled.length, afterTokens)
    microState.clear()
    return {
      compacted: true,
      summary: summaryText,
      messages: assembled,
      beforeMessages,
      afterMessages: assembled.length,
      beforeTokens,
      afterTokens
    } satisfies FullCompactionResult<TMessage>
  })
  return CompactionService.of({
    microCompactState: microState,
    diagnostics,
    getSuppressedSingleSlotLlmCount: () => suppressedSingleSlotLlmCount,
    applyMicroCompact,
    evaluateSpeculativeStep,
    getSpeculativeSnapshot: (sid) =>
      orchestrator.store.getCompleted(sid ?? options.defaultSessionId),
    waitForSpeculativeInFlight: (sid) =>
      Effect.promise(() => orchestrator.waitForInFlight(sid ?? options.defaultSessionId)),
    compactHistory,
    planProgressiveShake: planProgressiveShakeCompaction,
    compactMidTurn: compactMidTurnMessages,
    compactForOverflow: compactForOverflowRecovery,
    runSmolscan: runSmolscanCompaction,
    buildRestoration: buildPostCompactionRestoration,
    resetSession: (sid) => {
      const target = sid ?? options.defaultSessionId
      suppressedSessions.delete(target)
      orchestrator.clearSession(target)
      microState.reset()
    }
  })
})
export const CompactionDefaultLayer = Layer.effect(
  CompactionService,
  Effect.gen(function* () {
    const cfg = yield* SessionEventBusConfig
    return yield* makeCompactionService({ defaultSessionId: cfg.sessionId })
  })
)
export const CompactionServiceNode = makeLocationNode({
  service: CompactionService,
  layer: CompactionDefaultLayer,
  deps: [SessionEventBusConfigNode]
})
