import path from "node:path"
import {
  buildCompactBenchSummary,
  computeTrackedRepoHash,
  createEmptyHarnessDiagnostics,
  type CompactableMessage,
  type OaHarnessDiagnostics,
  type TrackedWorkspaceCmd,
  type TrackedWorkspaceFile
} from "../../oaHarnessCore.ts"
import {
  computeCompactionPrefixDigest,
  DEFAULT_SPECULATIVE_PERSIST_RATIO,
  DEFAULT_SPECULATIVE_START_RATIO,
  PendingCompactionStore,
  SpeculativeCompactionOrchestrator,
  type SpeculativeCompactionConfig,
  type SpeculativeCompactionSnapshot,
  type SpeculativeStepOutcome,
  type SpeculativeSummarizeResult
} from "../../speculativeCompaction.ts"
import { repairToolPairInvariants } from "./boundaries.ts"
import {
  WarmCacheIdleCompactor,
  createPsionicBackgroundSummarizer,
  type ActiveSessionStepContext,
  type WarmCacheIdleCompactorOptions
} from "./speculativeSupport.ts"
import {
  estimateHistoryTokens,
  isSingleSlotLocalEndpointLike,
  type CompactionEndpointLike,
  type CompactionMessageLike,
  type CompactionRuntimeBindings
} from "./types.ts"
export * from "./speculativeSupport.ts"
export {
  computeCompactionPrefixDigest,
  DEFAULT_SPECULATIVE_PERSIST_RATIO,
  DEFAULT_SPECULATIVE_START_RATIO,
  PendingCompactionStore,
  SpeculativeCompactionOrchestrator,
  type SpeculativeCompactionConfig,
  type SpeculativeCompactionSnapshot,
  type SpeculativeStepOutcome,
  type SpeculativeSummarizeResult
}
export interface TrackedFileStateEntryLike {
  readonly path: string
  readonly size: number
  readonly mtimeMs: number
  readonly contentHash: string
  readonly lastOp?: "read" | "write" | "edit" | undefined
}
export interface TrackedFileStateCacheLike {
  values(): ReadonlyArray<TrackedFileStateEntryLike>
}
export interface PsionicSpeculativeCompactionOptions {
  readonly enabled?: boolean | undefined
  readonly startRatio?: number | undefined
  readonly persistRatio?: number | undefined
  readonly minGrowthTokensAfterCompaction?: number | undefined
  readonly includeMemTrace?: boolean | undefined
  readonly includeWorkingSet?: boolean | undefined
  readonly summarizeAsync?: SpeculativeCompactionConfig["summarizeAsync"]
  readonly warmCacheIdle?: WarmCacheIdleCompactorOptions | undefined
  readonly bindings?: CompactionRuntimeBindings | undefined
}
export function chatMessagesToCompactable(
  messages: ReadonlyArray<CompactionMessageLike>
): ReadonlyArray<CompactableMessage> {
  return messages.map((msg) => ({
    role: msg.role,
    text: msg.content,
    ...(msg.toolCalls && msg.toolCalls.length > 0
      ? { toolCalls: msg.toolCalls.map((tc) => ({ name: tc.name, args: tc.arguments })) }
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
export const engineMessagesToCompactable = chatMessagesToCompactable
export function buildSpeculativeCheckpointChatMessage<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(
  checkpointText: string,
  encryptedCompactionItems?: ReadonlyArray<Record<string, unknown>>
): TMessage {
  const firstEncrypted = encryptedCompactionItems?.find(
    (item) => typeof item["encrypted_content"] === "string" && item["encrypted_content"].length > 0
  )
  const encStr =
    firstEncrypted && typeof firstEncrypted["encrypted_content"] === "string"
      ? firstEncrypted["encrypted_content"]
      : undefined
  const itemId =
    firstEncrypted && typeof firstEncrypted["id"] === "string" ? firstEncrypted["id"] : undefined
  return {
    role: "user",
    content: checkpointText,
    ...(encStr !== undefined ? { reasoningEncryptedContent: encStr } : {}),
    ...(itemId !== undefined ? { reasoningItemId: itemId } : {})
  } as TMessage
}
export function fileStateCacheToTrackedFiles(
  cache: TrackedFileStateCacheLike | undefined,
  cwd: string
): ReadonlyArray<TrackedWorkspaceFile> {
  if (!cache) return []
  const resolvedCwd = path.resolve(cwd)
  return cache.values().map((entry, idx): TrackedWorkspaceFile => {
    const absPath = entry.path
    const relRaw = path.relative(resolvedCwd, absPath)
    const relPath =
      relRaw.length > 0 && !relRaw.startsWith("..") && !path.isAbsolute(relRaw) ? relRaw : absPath
    const edited = entry.lastOp === "write" || entry.lastOp === "edit"
    const diskHash =
      entry.size > 512 * 1024
        ? `size:${entry.size}:mtime:${Math.floor(entry.mtimeMs)}`
        : entry.contentHash.slice(0, 16)
    return {
      relPath,
      absPath,
      edited,
      editCount: edited ? 1 : 0,
      recencySeq: idx + 1,
      existsAtLastTouch: true,
      diskHash
    }
  })
}
export function extractTrackedCommandsFromHistory(
  messages: ReadonlyArray<CompactionMessageLike>,
  trackedFiles: ReadonlyArray<TrackedWorkspaceFile>
): { readonly commands: ReadonlyArray<TrackedWorkspaceCmd>; readonly editEpoch: number } {
  const repoHash = trackedFiles.length > 0 ? computeTrackedRepoHash(trackedFiles) : ""
  const pendingCmdByCallId = new Map<string, { readonly command: string; readonly epoch: number }>()
  const commands: Array<TrackedWorkspaceCmd> = []
  let editEpoch = 0
  for (const msg of messages) {
    if (msg.role === "assistant" && Array.isArray(msg.toolCalls)) {
      for (const tc of msg.toolCalls) {
        if (tc.name === "write" || tc.name === "edit") editEpoch += 1
        else if (tc.name === "bash" && tc.id) {
          try {
            const parsed = JSON.parse(tc.arguments) as Record<string, unknown>
            const cmd = typeof parsed["command"] === "string" ? parsed["command"].trim() : ""
            if (cmd.length > 0) pendingCmdByCallId.set(tc.id, { command: cmd, epoch: editEpoch })
          } catch {}
        }
      }
    } else if (msg.role === "tool" && msg.toolCallId) {
      const pending = pendingCmdByCallId.get(msg.toolCallId)
      if (pending) {
        pendingCmdByCallId.delete(msg.toolCallId)
        const exitOk =
          !msg.content.startsWith("Error:") &&
          !msg.content.startsWith("Command failed") &&
          !/\bexit[_\s]code[=:\s]+[1-9]\d*/i.test(msg.content)
        commands.push({ command: pending.command, exitOk, editEpoch: pending.epoch, repoHash })
      }
    }
  }
  return { commands, editEpoch }
}
export interface PsionicSpeculativeEvaluateInput<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly sessionId: string
  readonly historyMessages: ReadonlyArray<TMessage>
  readonly estimatedPromptTokens: number
  readonly contextWindowTokens: number
  readonly cwd: string
  readonly pinnedUserGoal?: string | undefined
  readonly singleSlotLocal?: boolean | undefined
  readonly foregroundTurnActive?: boolean | undefined
  readonly includeMemTrace?: boolean | undefined
  readonly includeWorkingSet?: boolean | undefined
  readonly fileStateCache?: TrackedFileStateCacheLike | undefined
  readonly trackedFiles?: ReadonlyArray<TrackedWorkspaceFile> | undefined
  readonly trackedCmds?: ReadonlyArray<TrackedWorkspaceCmd> | undefined
  readonly editEpoch?: number | undefined
  readonly endpoint?: CompactionEndpointLike | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
}
export type PsionicSpeculativeOutcome<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> =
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
      readonly encryptedCompactionItems?: ReadonlyArray<Record<string, unknown>> | undefined
      readonly driftCount: number
      readonly restoredFiles: number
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
  readonly includeMemTrace: boolean
  readonly includeWorkingSet: boolean
  readonly orchestrator: SpeculativeCompactionOrchestrator
  readonly diagnostics: OaHarnessDiagnostics
  readonly idleCompactor: WarmCacheIdleCompactor
  private readonly suppressedSessions = new Set<string>()
  private readonly sessionContexts = new Map<string, ActiveSessionStepContext>()
  private suppressedSingleSlotLlmCount = 0
  constructor(options: PsionicSpeculativeCompactionOptions = {}) {
    this.enabled = options.enabled !== false
    this.startRatio = options.startRatio ?? DEFAULT_SPECULATIVE_START_RATIO
    this.persistRatio = Math.max(
      this.startRatio + 1e-6,
      options.persistRatio ?? DEFAULT_SPECULATIVE_PERSIST_RATIO
    )
    this.includeMemTrace = options.includeMemTrace ?? true
    this.includeWorkingSet = options.includeWorkingSet ?? true
    this.idleCompactor = new WarmCacheIdleCompactor(options.warmCacheIdle)
    const rawSummarizeAsync =
      options.summarizeAsync ??
      createPsionicBackgroundSummarizer({
        resolveContext: (sessionId) => this.sessionContexts.get(sessionId),
        bindings: options.bindings
      })
    const guardedSummarizeAsync: SpeculativeCompactionConfig["summarizeAsync"] = async (
      summaryInput
    ) => {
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
  notifyTurnStarted(): void {
    this.idleCompactor.notifyTurnStarted()
  }
  dispose(): void {
    this.idleCompactor.dispose()
    this.sessionContexts.clear()
    this.suppressedSessions.clear()
  }
  evaluateStep<TMessage extends CompactionMessageLike = CompactionMessageLike>(
    input: PsionicSpeculativeEvaluateInput<TMessage>
  ): PsionicSpeculativeOutcome<TMessage> {
    if (!this.enabled) return { action: "disabled" }
    const beforeMessages = input.historyMessages.length
    const beforeTokens = estimateHistoryTokens(input.historyMessages)
    const resolvedSingleSlot =
      input.singleSlotLocal ??
      (input.endpoint ? isSingleSlotLocalEndpointLike(input.endpoint) : false)
    if (!this.hasInFlight(input.sessionId)) {
      if (resolvedSingleSlot === true && input.foregroundTurnActive === true)
        this.suppressedSessions.add(input.sessionId)
      else this.suppressedSessions.delete(input.sessionId)
      this.sessionContexts.set(input.sessionId, {
        endpoint: input.endpoint,
        fetchImpl: input.fetchImpl,
        signal: input.signal,
        singleSlotLocal: resolvedSingleSlot,
        historyMessages: input.historyMessages
      })
    }
    const trackedFiles =
      input.trackedFiles ?? fileStateCacheToTrackedFiles(input.fileStateCache, input.cwd)
    const derivedCmds =
      input.trackedCmds === undefined || input.editEpoch === undefined
        ? extractTrackedCommandsFromHistory(input.historyMessages, trackedFiles)
        : undefined
    const useRichCutoverContext = input.contextWindowTokens >= 4_096
    const outcome = this.orchestrator.evaluateContextStep<TMessage>({
      sessionId: input.sessionId,
      messages: input.historyMessages,
      toCompactable: chatMessagesToCompactable,
      buildCheckpointMessage: (checkpointText, _tpl, encryptedItems) =>
        buildSpeculativeCheckpointChatMessage<TMessage>(checkpointText, encryptedItems),
      estimatedPromptTokens: input.estimatedPromptTokens,
      contextWindowTokens: input.contextWindowTokens,
      cwd: input.cwd,
      trackedFiles,
      trackedCmds: input.trackedCmds ?? derivedCmds?.commands ?? [],
      editEpoch: input.editEpoch ?? derivedCmds?.editEpoch ?? 0,
      includeMemTrace:
        input.includeMemTrace ?? (useRichCutoverContext ? this.includeMemTrace : false),
      includeWorkingSet:
        input.includeWorkingSet ?? (useRichCutoverContext ? this.includeWorkingSet : false),
      pinnedUserGoal: input.pinnedUserGoal,
      diagnostics: this.diagnostics
    })
    if (outcome.action !== "started_background" && !this.hasInFlight(input.sessionId)) {
      this.suppressedSessions.delete(input.sessionId)
      this.sessionContexts.delete(input.sessionId)
    }
    if (outcome.action === "committed_cutover") {
      const repaired = repairToolPairInvariants(outcome.messages)
      const afterTokens = estimateHistoryTokens(repaired)
      return {
        action: "committed_cutover",
        messages: repaired,
        summary: outcome.summary,
        ...(outcome.encryptedCompactionItems !== undefined
          ? { encryptedCompactionItems: outcome.encryptedCompactionItems }
          : {}),
        driftCount: outcome.driftCount,
        restoredFiles: outcome.restoredFiles,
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
    historyMessages: ReadonlyArray<CompactionMessageLike>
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
    this.sessionContexts.delete(sessionId)
    this.idleCompactor.cancel()
    this.orchestrator.clearSession(sessionId)
  }
}
