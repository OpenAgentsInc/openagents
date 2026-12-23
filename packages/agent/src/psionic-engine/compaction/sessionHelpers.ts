import * as Effect from "effect/Effect"
import { repairToolPairInvariants } from "./boundaries.ts"
import {
  buildPostCompactionMessages,
  type CompactionContextNotesStoreLike,
  type CompactionHostState,
  type CompactionSubagentRegistryLike,
  type CompactionTaskRuntimeLike,
  type CompactionTranscriptWriterLike
} from "./coordinatorHost.ts"
import type { MicroCompactState } from "./microCompact.ts"
import type { FileStateCacheValuesLike, PostCompactionTodoItem } from "./restoration.ts"
import { planProgressiveShakeCompaction } from "./shake.ts"
import { formatCompactionTokenShort } from "./sharedHelpers.ts"
import type {
  PsionicSpeculativeCompactionController,
  TrackedFileStateCacheLike
} from "./speculative.ts"
import {
  EMPTY_COMPACTION_RUNTIME_BINDINGS,
  estimateHistoryChars,
  estimateHistoryTokens,
  estimateTurnPromptTokensConservative,
  resolveModelContextWindowTokens,
  type CompactionDecisionSettingsLike,
  type CompactionEndpointLike,
  type CompactionMessageLike,
  type CompactionRuntimeBindings
} from "./types.ts"
export function formatBashEscapeMessage<TMessage extends CompactionMessageLike = any>(entry: {
  readonly command: string
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
  readonly timedOut?: boolean | undefined
}): TMessage {
  const blocks: Array<string> = [
    `<bash-input>${entry.command}</bash-input>`,
    `<bash-stdout>${entry.stdout}</bash-stdout>`,
    `<bash-stderr>${entry.stderr}</bash-stderr>`
  ]
  if (entry.exitCode !== 0 || entry.timedOut) {
    blocks.push(
      `<bash-status exit_code="${entry.exitCode}"${entry.timedOut ? ' timed_out="true"' : ""} />`
    )
  }
  return { role: "user", content: blocks.join("\n") } as TMessage
}
export function estimateSessionContextTokens(input: {
  readonly systemPrompt: string
  readonly history: ReadonlyArray<CompactionMessageLike>
  readonly activeTurnMessages: ReadonlyArray<CompactionMessageLike> | undefined
  readonly totalToolCount: number
  readonly lastObservedContextTokens: number | undefined
  readonly lastObservedContextChars: number
}): number {
  if (input.activeTurnMessages && input.activeTurnMessages.length > 0) {
    const estimated = estimateHistoryTokens(input.activeTurnMessages) + input.totalToolCount * 140
    if (input.lastObservedContextTokens !== undefined) {
      const currentChars = estimateHistoryChars(input.activeTurnMessages)
      const deltaTokens = Math.ceil(Math.max(0, currentChars - input.lastObservedContextChars) / 4)
      return Math.max(estimated, input.lastObservedContextTokens + deltaTokens)
    }
    return estimated
  }
  const baseOverhead = Math.ceil(input.systemPrompt.length / 4) + input.totalToolCount * 140
  if (input.history.length === 0) return baseOverhead
  const estimated = baseOverhead + estimateHistoryTokens(input.history)
  return input.lastObservedContextTokens !== undefined
    ? Math.max(estimated, input.lastObservedContextTokens)
    : estimated
}
export interface RewindResultLike<TMessage extends CompactionMessageLike = any> {
  readonly rewoundTurns: number
  readonly targetTurn?: number | undefined
  readonly targetTurnsCount?: number | undefined
  readonly targetHistoryLength?: number | undefined
  readonly targetHistorySnapshot?: ReadonlyArray<TMessage> | undefined
  readonly targetTranscriptHeadUuid?: string | null | undefined
  readonly restoredFiles: ReadonlyArray<string>
  readonly removedFiles: ReadonlyArray<string>
}
function applyPostRewindSessionMutations<
  TMessage extends CompactionMessageLike,
  TRewindResult extends RewindResultLike<TMessage>
>(
  result: TRewindResult,
  mode: "both" | "conversation-only" | "code-only",
  input: {
    readonly history: ReadonlyArray<TMessage>
    readonly turns: number
    readonly transcript: CompactionTranscriptWriterLike | undefined
    readonly setHistory: (next: Array<TMessage>) => void
    readonly setTurns: (next: number) => void
    readonly resetObservedAndWorkspaceContext: () => void
    readonly clearDiagnosticCache: () => void
  }
): TRewindResult {
  if (result.rewoundTurns > 0) {
    let nextTurns = input.turns
    if (mode === "both" || mode === "conversation-only") {
      if (result.targetHistorySnapshot !== undefined) {
        input.setHistory([...result.targetHistorySnapshot])
      } else if (result.targetHistoryLength !== undefined) {
        input.setHistory(
          input.history.slice(
            0,
            Math.max(0, Math.min(input.history.length, result.targetHistoryLength))
          )
        )
      }
      nextTurns = result.targetTurnsCount ?? Math.max(0, input.turns - result.rewoundTurns)
      input.setTurns(nextTurns)
      input.resetObservedAndWorkspaceContext()
    }
    input.clearDiagnosticCache()
    input.transcript?.recordRewind?.({
      targetTurn: result.targetTurn ?? nextTurns,
      targetUuid: result.targetTranscriptHeadUuid ?? null,
      mode,
      rewoundTurns: result.rewoundTurns,
      restoredFiles: result.restoredFiles.length,
      removedFiles: result.removedFiles.length
    })
  }
  return result
}

export function executeSessionRewind<
  TMessage extends CompactionMessageLike = any,
  TRewindResult extends RewindResultLike<TMessage> = any,
  TSelector = any,
  TFileCache = any
>(input: {
  readonly options: {
    readonly selector?: TSelector | undefined
    readonly mode?: "both" | "conversation-only" | "code-only" | undefined
    readonly force?: boolean | undefined
  }
  readonly turnSnapshots: {
    rewind(args: {
      readonly selector: TSelector
      readonly mode: "both" | "conversation-only" | "code-only"
      readonly force?: boolean | undefined
      readonly fileStateCache: TFileCache
      readonly cwd: string
      readonly beforeFileRestoreSync?: ((targetTurn: number) => void) | undefined
    }): TRewindResult
  }
  readonly fileStateCache: TFileCache
  readonly cwd: string
  readonly history: ReadonlyArray<TMessage>
  readonly turns: number
  readonly transcript: CompactionTranscriptWriterLike | undefined
  readonly setHistory: (next: Array<TMessage>) => void
  readonly setTurns: (next: number) => void
  readonly resetObservedAndWorkspaceContext: () => void
  readonly clearDiagnosticCache: () => void
  readonly beforeFileRestoreSync?: ((targetTurn: number) => void) | undefined
}): TRewindResult {
  const mode = input.options.mode ?? "both"
  const selector = (input.options.selector ?? { kind: "steps", steps: 1 }) as TSelector
  const result = input.turnSnapshots.rewind({
    selector,
    mode,
    ...(input.options.force !== undefined ? { force: input.options.force } : {}),
    fileStateCache: input.fileStateCache,
    cwd: input.cwd,
    ...(input.beforeFileRestoreSync ? { beforeFileRestoreSync: input.beforeFileRestoreSync } : {})
  })
  return applyPostRewindSessionMutations(result, mode, input)
}

export function executeSessionRewindEffect<
  TMessage extends CompactionMessageLike = any,
  TRewindResult extends RewindResultLike<TMessage> = any,
  TSelector = any,
  TFileCache = any,
  TError = never
>(input: {
  readonly options: {
    readonly selector?: TSelector | undefined
    readonly mode?: "both" | "conversation-only" | "code-only" | undefined
    readonly force?: boolean | undefined
  }
  readonly turnSnapshots: {
    rewindEffect(args: {
      readonly selector: TSelector
      readonly mode: "both" | "conversation-only" | "code-only"
      readonly force?: boolean | undefined
      readonly fileStateCache: TFileCache
      readonly cwd: string
      readonly drainAfterTurn?: ((targetTurn: number) => Effect.Effect<void>) | undefined
    }): Effect.Effect<TRewindResult, TError>
  }
  readonly fileStateCache: TFileCache
  readonly cwd: string
  readonly history: ReadonlyArray<TMessage>
  readonly turns: number
  readonly transcript: CompactionTranscriptWriterLike | undefined
  readonly setHistory: (next: Array<TMessage>) => void
  readonly setTurns: (next: number) => void
  readonly resetObservedAndWorkspaceContext: () => void
  readonly clearDiagnosticCache: () => void
  readonly drainAfterTurn?: ((targetTurn: number) => Effect.Effect<void>) | undefined
}): Effect.Effect<TRewindResult, TError> {
  const mode = input.options.mode ?? "both"
  const selector = (input.options.selector ?? { kind: "steps", steps: 1 }) as TSelector
  return input.turnSnapshots
    .rewindEffect({
      selector,
      mode,
      ...(input.options.force !== undefined ? { force: input.options.force } : {}),
      fileStateCache: input.fileStateCache,
      cwd: input.cwd,
      ...(input.drainAfterTurn ? { drainAfterTurn: input.drainAfterTurn } : {})
    })
    .pipe(Effect.map((result) => applyPostRewindSessionMutations(result, mode, input)))
}
export function prepareLoadedSessionRestore<TMessage extends CompactionMessageLike = any>(loaded: {
  readonly history: ReadonlyArray<TMessage>
  readonly sessionName?: string | undefined
  readonly summary: {
    readonly sessionName?: string | undefined
    readonly name?: string | undefined
    readonly startedAt: string
    readonly turns: number
  }
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
}): {
  readonly history: Array<TMessage>
  readonly sessionStartedAt: string
  readonly sessionTitle: string | undefined
  readonly sessionTitlePersisted: boolean
  readonly turns: number
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
} {
  const sessionTitle = loaded.sessionName ?? loaded.summary.sessionName ?? loaded.summary.name
  return {
    history: repairToolPairInvariants(loaded.history),
    sessionStartedAt: loaded.summary.startedAt || new Date().toISOString(),
    sessionTitle,
    sessionTitlePersisted: sessionTitle !== undefined,
    turns: loaded.summary.turns,
    totalInputTokens: loaded.totalInputTokens,
    totalOutputTokens: loaded.totalOutputTokens
  }
}
export interface ModelSwitchRecalibrationResult {
  readonly recalibrated: boolean
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly targetTokens: number
  readonly contextWindowTokens: number
  readonly notice?: string | undefined
}
export function resolveEffectiveEndpointContextWindow(
  endpoint: CompactionEndpointLike,
  contextWindowOverride?: number,
  bindings?: CompactionRuntimeBindings | undefined
): number {
  const base =
    contextWindowOverride !== undefined &&
    Number.isFinite(contextWindowOverride) &&
    contextWindowOverride >= 400
      ? Math.floor(contextWindowOverride)
      : resolveModelContextWindowTokens(endpoint)
  const cachedCtx = (bindings ?? EMPTY_COMPACTION_RUNTIME_BINDINGS).lookupCachedMaxCtx?.(
    endpoint.baseUrl
  )
  if (cachedCtx !== undefined && Number.isFinite(cachedCtx) && cachedCtx >= 2_048) {
    return Math.min(base, Math.floor(cachedCtx))
  }
  return base
}
export function recalibrateSessionHistoryForEndpointSwitch<
  TMessage extends CompactionMessageLike = any
>(
  host: CompactionHostState<TMessage>,
  nextEndpoint: CompactionEndpointLike
): ModelSwitchRecalibrationResult {
  const history = host.getHistory()
  const contextWindowTokens = resolveEffectiveEndpointContextWindow(
    nextEndpoint,
    host.contextWindowTokensOverride,
    host.bindings
  )
  const targetTokens = Math.max(256, Math.floor(0.45 * contextWindowTokens))
  if (history.length === 0) {
    return {
      recalibrated: false,
      beforeTokens: 0,
      afterTokens: 0,
      targetTokens,
      contextWindowTokens
    }
  }
  const historyBeforeTokens = estimateTurnPromptTokensConservative(history)
  if (historyBeforeTokens <= Math.floor(0.7 * contextWindowTokens)) {
    return {
      recalibrated: false,
      beforeTokens: historyBeforeTokens,
      afterTokens: historyBeforeTokens,
      targetTokens,
      contextWindowTokens
    }
  }
  const notesStore = host.getContextNotesStore?.()
  notesStore?.syncTodos(
    host.todoStore.list().map((t) => ({ id: t.id, content: t.content, status: t.status }))
  )
  const activeWorktreePath = host.getActiveWorktreePath?.()
  const contextNotesBlock = notesStore?.formatBlock({
    requireDurableFacts: true,
    extraFacts: { ...(activeWorktreePath !== undefined ? { activeWorktreePath } : {}) }
  })
  const shaken = planProgressiveShakeCompaction(history, {
    targetTokens,
    budgetTokens: contextWindowTokens,
    keepRecentRounds: contextWindowTokens <= 36_000 ? 2 : 3,
    protectActiveUserPrompt: true,
    preferInPlaceStages: true,
    contextNotesBlock,
    activeWorktree: activeWorktreePath,
    bindings: host.bindings
  })
  if (!shaken.compacted || shaken.afterTokens >= historyBeforeTokens) {
    return {
      recalibrated: false,
      beforeTokens: historyBeforeTokens,
      afterTokens: historyBeforeTokens,
      targetTokens,
      contextWindowTokens
    }
  }
  const restored = buildPostCompactionMessages(host, "auto", shaken.compactedMessages, {
    skipFileReads: true
  })
  const withRestored =
    restored.length > 0 ? [...shaken.compactedMessages, ...restored] : [...shaken.compactedMessages]
  const nextHistory: Array<TMessage> =
    estimateTurnPromptTokensConservative(withRestored) <= targetTokens
      ? withRestored
      : [...shaken.compactedMessages]
  const finalAfterTokens = estimateTurnPromptTokensConservative(nextHistory)
  host.setHistory(nextHistory)
  host.resetObservedContext()
  host.microCompactState.clear()
  host.speculativeCompaction.clearSession(host.workspaceSessionId)
  const notice = `Recalibrated context for ${nextEndpoint.model}: ${formatCompactionTokenShort(historyBeforeTokens)} → ${formatCompactionTokenShort(finalAfterTokens)} tok`
  host.getTranscript()?.recordCompaction?.({
    beforeMessages: history.length,
    afterMessages: nextHistory.length,
    beforeTokens: historyBeforeTokens,
    afterTokens: finalAfterTokens,
    summary: notice,
    trigger: "auto",
    afterTurn: host.getTurns()
  })
  return {
    recalibrated: true,
    beforeTokens: historyBeforeTokens,
    afterTokens: finalAfterTokens,
    targetTokens,
    contextWindowTokens,
    notice
  }
}
export interface SessionCompactionTarget<
  TEndpoint extends CompactionEndpointLike = any,
  TCloudAuth = any,
  TFileCache extends FileStateCacheValuesLike & TrackedFileStateCacheLike = any,
  TTodoStore extends { list(): ReadonlyArray<PostCompactionTodoItem> } = any,
  TGoalStore extends { getGoal(): { readonly objective: string } | undefined } = any
> {
  getCwd(): string
  getEndpoint(): TEndpoint
  getCloudAuth(): TCloudAuth | undefined
  getMode?(): string
  getResolvedSystemPrompt(): string
  getFileStateCache(): TFileCache
  getTodoStore(): TTodoStore
  getGoalStore(): TGoalStore
  getMicroCompactState(): MicroCompactState
  getSpeculativeCompactionController(): PsionicSpeculativeCompactionController
  getDecisionSettings(): CompactionDecisionSettingsLike
  getContextNotesStore?(): CompactionContextNotesStoreLike | undefined
  getActiveWorktreePath?(): string | undefined
  getSubagentRegistry?(): CompactionSubagentRegistryLike | undefined
  getTaskRuntime?(): CompactionTaskRuntimeLike | undefined
}
type PublicCompactionHostKeys =
  | "getCwd"
  | "getEndpoint"
  | "getCloudAuth"
  | "getMode"
  | "getSystemPrompt"
  | "fileStateCache"
  | "todoStore"
  | "goalStore"
  | "microCompactState"
  | "speculativeCompaction"
  | "decisionSettings"
  | "getContextNotesStore"
  | "getActiveWorktreePath"
  | "getSubagentRegistry"
  | "getTaskRuntime"
export function buildSessionCompactionHost<
  TMessage extends CompactionMessageLike = any,
  TEndpoint extends CompactionEndpointLike = any,
  TCloudAuth = any,
  TFileCache extends FileStateCacheValuesLike & TrackedFileStateCacheLike = any,
  TTodoStore extends { list(): ReadonlyArray<PostCompactionTodoItem> } = any,
  TGoalStore extends { getGoal(): { readonly objective: string } | undefined } = any
>(
  session: SessionCompactionTarget<TEndpoint, TCloudAuth, TFileCache, TTodoStore, TGoalStore>,
  priv: Omit<
    CompactionHostState<TMessage, TEndpoint, TCloudAuth, TFileCache, TTodoStore, TGoalStore>,
    PublicCompactionHostKeys
  >
): CompactionHostState<TMessage, TEndpoint, TCloudAuth, TFileCache, TTodoStore, TGoalStore> {
  return {
    ...priv,
    getCwd: () => session.getCwd(),
    getEndpoint: () => session.getEndpoint(),
    getCloudAuth: () => session.getCloudAuth(),
    ...(session.getMode ? { getMode: () => session.getMode!() } : {}),
    getSystemPrompt: () => session.getResolvedSystemPrompt(),
    fileStateCache: session.getFileStateCache(),
    todoStore: session.getTodoStore(),
    goalStore: session.getGoalStore(),
    microCompactState: session.getMicroCompactState(),
    speculativeCompaction: session.getSpeculativeCompactionController(),
    decisionSettings: session.getDecisionSettings(),
    ...(session.getContextNotesStore
      ? { getContextNotesStore: () => session.getContextNotesStore!() }
      : {}),
    ...(session.getActiveWorktreePath
      ? { getActiveWorktreePath: () => session.getActiveWorktreePath!() }
      : {}),
    ...(session.getSubagentRegistry
      ? { getSubagentRegistry: () => session.getSubagentRegistry!() }
      : {}),
    ...(session.getTaskRuntime ? { getTaskRuntime: () => session.getTaskRuntime!() } : {})
  }
}
