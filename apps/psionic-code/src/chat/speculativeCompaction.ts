/**
 * Layer 2 — Background Speculative Compaction controller for Psionic Code (#14753).
 *
 * Adapts `@openagentsinc/agent/speculativeCompaction.ts` (`SpeculativeCompactionOrchestrator`)
 * to Psionic Code's `ChatMessage` history:
 * - Crosses `startRatio` (default `0.78`): snapshots `messages[0..K]` (`prefixDigest`) and kicks
 *   off a non-blocking, cancellation-safe background summary (single in-flight per session).
 * - Crosses `persistRatio` (default `0.91`): verifies `prefixDigest` against current `messages[0..K]`
 *   and atomically swaps in `[checkpointMsg, ...tailMessages]` with `repairToolPairInvariants`,
 *   without stalling on a synchronous summary LLM call and without mutating the static prompt prefix.
 * - If the prefix diverged (rewound/edited), invalidates cleanly and falls back to normal compaction.
 */
import {
  buildCompactBenchSummary,
  createEmptyHarnessDiagnostics,
  type CompactableMessage,
  type OaHarnessDiagnostics
} from "@openagentsinc/agent/oaHarnessCore.ts"
import {
  computeCompactionPrefixDigest,
  DEFAULT_SPECULATIVE_PERSIST_RATIO,
  DEFAULT_SPECULATIVE_START_RATIO,
  PendingCompactionStore,
  SpeculativeCompactionOrchestrator,
  type SpeculativeCompactionConfig,
  type SpeculativeCompactionSnapshot,
  type SpeculativeStepOutcome
} from "@openagentsinc/agent/speculativeCompaction.ts"
import { estimateHistoryTokens, repairToolPairInvariants } from "./compaction.ts"
import type { ChatMessage } from "./provider.ts"

export {
  computeCompactionPrefixDigest,
  DEFAULT_SPECULATIVE_PERSIST_RATIO,
  DEFAULT_SPECULATIVE_START_RATIO,
  PendingCompactionStore,
  SpeculativeCompactionOrchestrator,
  type SpeculativeCompactionConfig,
  type SpeculativeCompactionSnapshot,
  type SpeculativeStepOutcome
}

export interface PsionicSpeculativeCompactionOptions {
  readonly enabled?: boolean | undefined
  readonly startRatio?: number | undefined
  readonly persistRatio?: number | undefined
  readonly minGrowthTokensAfterCompaction?: number | undefined
  readonly summarizeAsync?: SpeculativeCompactionConfig["summarizeAsync"]
}

export function chatMessagesToCompactable(
  messages: ReadonlyArray<ChatMessage>
): ReadonlyArray<CompactableMessage> {
  return messages.map((msg) => ({
    role: msg.role,
    text: msg.content,
    ...(msg.toolCalls && msg.toolCalls.length > 0
      ? {
          toolCalls: msg.toolCalls.map((tc) => ({
            name: tc.name,
            args: tc.arguments
          }))
        }
      : {}),
    ...(msg.role === "tool"
      ? {
          toolResults: [
            {
              name: msg.toolName ?? "tool",
              text: msg.content,
              isError: msg.content.startsWith("Error:") || msg.content.startsWith("Blocked ")
            }
          ]
        }
      : {})
  }))
}

export function buildSpeculativeCheckpointChatMessage(checkpointText: string): ChatMessage {
  return {
    role: "user",
    content: checkpointText
  }
}

export interface PsionicSpeculativeEvaluateInput {
  readonly sessionId: string
  readonly historyMessages: ReadonlyArray<ChatMessage>
  readonly estimatedPromptTokens: number
  readonly contextWindowTokens: number
  readonly cwd: string
  readonly pinnedUserGoal?: string | undefined
  /** True when the active endpoint is a `--max-slots 1` local Metal server (`:8093`). */
  readonly singleSlotLocal?: boolean | undefined
  /** True when a foreground turn or active child subagent already holds the inference slot. */
  readonly foregroundTurnActive?: boolean | undefined
}

export type PsionicSpeculativeOutcome =
  | { readonly action: "disabled" }
  | { readonly action: "none" }
  | {
      readonly action: "started_background"
      readonly snapshotCount: number
      readonly snapshotPrefixDigest: string
    }
  | {
      readonly action: "discarded_stale"
      readonly reason: string
    }
  | {
      readonly action: "growth_guarded"
      readonly growthTokens: number
      readonly requiredGrowthTokens: number
    }
  | {
      readonly action: "committed_cutover"
      readonly messages: ReadonlyArray<ChatMessage>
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

export class PsionicSpeculativeCompactionController {
  readonly enabled: boolean
  readonly startRatio: number
  readonly persistRatio: number
  readonly orchestrator: SpeculativeCompactionOrchestrator
  readonly diagnostics: OaHarnessDiagnostics
  private readonly suppressedSessions = new Set<string>()
  private suppressedSingleSlotLlmCount = 0

  constructor(options: PsionicSpeculativeCompactionOptions = {}) {
    this.enabled = options.enabled !== false
    this.startRatio = options.startRatio ?? DEFAULT_SPECULATIVE_START_RATIO
    this.persistRatio = Math.max(
      this.startRatio + 1e-6,
      options.persistRatio ?? DEFAULT_SPECULATIVE_PERSIST_RATIO
    )
    const rawSummarizeAsync = options.summarizeAsync
    const guardedSummarizeAsync: SpeculativeCompactionConfig["summarizeAsync"] = rawSummarizeAsync
      ? async (summaryInput) => {
          if (this.suppressedSessions.delete(summaryInput.sessionId)) {
            this.suppressedSingleSlotLlmCount += 1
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
    this.orchestrator = new SpeculativeCompactionOrchestrator({
      startRatio: this.startRatio,
      persistRatio: this.persistRatio,
      minGrowthTokensAfterCompaction: options.minGrowthTokensAfterCompaction,
      summarizeAsync: guardedSummarizeAsync
    })
    this.diagnostics = createEmptyHarnessDiagnostics()
  }

  getSuppressedSingleSlotLlmCount(): number {
    return this.suppressedSingleSlotLlmCount
  }

  evaluateStep(input: PsionicSpeculativeEvaluateInput): PsionicSpeculativeOutcome {
    if (!this.enabled) {
      return { action: "disabled" }
    }
    const beforeMessages = input.historyMessages.length
    const beforeTokens = estimateHistoryTokens(input.historyMessages)

    const shouldSuppressSingleSlotLlm =
      input.singleSlotLocal === true && input.foregroundTurnActive === true
    if (!this.hasInFlight(input.sessionId)) {
      if (shouldSuppressSingleSlotLlm) {
        this.suppressedSessions.add(input.sessionId)
      } else {
        this.suppressedSessions.delete(input.sessionId)
      }
    }
    const outcome = this.orchestrator.evaluateContextStep<ChatMessage>({
      sessionId: input.sessionId,
      messages: input.historyMessages,
      toCompactable: chatMessagesToCompactable,
      buildCheckpointMessage: (checkpointText) =>
        buildSpeculativeCheckpointChatMessage(checkpointText),
      estimatedPromptTokens: input.estimatedPromptTokens,
      contextWindowTokens: input.contextWindowTokens,
      cwd: input.cwd,
      trackedFiles: [],
      trackedCmds: [],
      editEpoch: 0,
      includeMemTrace: false,
      includeWorkingSet: false,
      pinnedUserGoal: input.pinnedUserGoal,
      diagnostics: this.diagnostics
    })
    if (outcome.action !== "started_background" && !this.hasInFlight(input.sessionId)) {
      this.suppressedSessions.delete(input.sessionId)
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

  validatePrefixOrDiscard(
    sessionId: string,
    historyMessages: ReadonlyArray<ChatMessage>
  ): { readonly discarded: boolean; readonly reason: string } {
    return this.orchestrator.validatePrefixOrDiscard(sessionId, historyMessages, this.diagnostics)
  }

  getCompletedSnapshot(sessionId: string): SpeculativeCompactionSnapshot | undefined {
    return this.orchestrator.store.getCompleted(sessionId)
  }

  hasInFlight(sessionId: string): boolean {
    return this.orchestrator.store.getInFlight(sessionId) !== undefined
  }

  hasActiveSnapshot(sessionId: string): boolean {
    return this.orchestrator.hasActiveSnapshot(sessionId)
  }

  waitForInFlight(sessionId: string): Promise<SpeculativeCompactionSnapshot | null> {
    return this.orchestrator.waitForInFlight(sessionId)
  }

  recordCompactionCommitted(
    sessionId: string,
    postCompactionMessageCount: number,
    postCompactionTokens: number
  ): void {
    this.orchestrator.recordCompactionCommitted(
      sessionId,
      postCompactionMessageCount,
      postCompactionTokens
    )
  }

  clearSession(sessionId: string): void {
    this.suppressedSessions.delete(sessionId)
    this.orchestrator.clearSession(sessionId)
  }
}
