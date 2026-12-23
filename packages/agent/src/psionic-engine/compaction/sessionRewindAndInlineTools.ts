/**
 * Pure session restore, transcript forking, rewind synchronization, and persisted inline-tool
 * JSON parsing helpers for `PsionicEngine` (`TC-03` / `#14956`).
 */
import * as Effect from "effect/Effect"
import type { FileStateCache } from "../../tools/fileStateCache.ts"
import { toWireToolDefinitions } from "../../tools/workspaceTools.ts"
import type { SessionId } from "../contracts.ts"
import type { ContextNotesStore } from "../context/contextNotes.ts"
import {
  forkSessionHistoryToTranscript,
  reconstructContextDeltaBaselineFromTranscript,
  type SessionContextDeltaSnapshot,
  type SessionContextDeltaTracker
} from "../context/sessionContextDelta.ts"
import type { GoalStore } from "../GoalService.ts"
import type { ChatMessage } from "../providers/index.ts"
import type { LoadedSession, SessionTranscriptWriter } from "../transcript/index.ts"
import type {
  DirtyCheckoutConflictError,
  RewindMode,
  RewindSelector,
  SiblingCheckoutSessionDescriptor,
  TurnRewindResult,
  TurnSnapshotStore
} from "../TurnSnapshotsService.ts"
import type { SessionCatalogServiceShape } from "../sqlite/sessionCatalogCodec.ts"
import type { MicroCompactState } from "./microCompact.ts"
import {
  executeSessionRewind,
  executeSessionRewindEffect,
  prepareLoadedSessionRestore
} from "./sessionHelpers.ts"
import type { PsionicSpeculativeCompactionController } from "./speculative.ts"

export function parsePersistedInlineToolsJson(
  raw: string | undefined
): ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]> | undefined {
  if (!raw || raw.trim().length === 0) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return undefined
    const out: Array<ReturnType<typeof toWireToolDefinitions>[number]> = []
    for (const item of parsed) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined
      const rec = item as Record<string, unknown>
      if (typeof rec["name"] !== "string" || typeof rec["description"] !== "string") {
        return undefined
      }
      const params = rec["parameters"]
      if (typeof params !== "object" || params === null || Array.isArray(params)) {
        return undefined
      }
      out.push(item as ReturnType<typeof toWireToolDefinitions>[number])
    }
    return out
  } catch {
    return undefined
  }
}

export function syncChatSessionMicroCompactWithHistory(input: {
  readonly history: ReadonlyArray<ChatMessage>
  readonly microCompactState: MicroCompactState
  readonly microCompactEnabled: boolean
  readonly setHistory: (next: Array<ChatMessage>) => void
}): void {
  const survivingToolIds = new Set<string>()
  for (const msg of input.history) {
    if (msg.role === "tool" && msg.toolCallId) {
      survivingToolIds.add(msg.toolCallId)
    }
  }
  const existingRecords = input.microCompactState.records()
  if (existingRecords.length === 0) return
  const lastCompleted = input.microCompactState.lastTurnCompletedAtMs
  input.microCompactState.clear()
  for (const rec of existingRecords) {
    if (survivingToolIds.has(rec.toolCallId)) {
      input.microCompactState.recordStub(rec)
    }
  }
  if (lastCompleted !== undefined) {
    input.microCompactState.markTurnCompleted(lastCompleted)
  }
  if (input.microCompactEnabled && input.history.length > 0 && input.microCompactState.size > 0) {
    const synced = input.microCompactState.apply(input.history, { mode: "sticky_only" })
    if (synced.changed) {
      input.setHistory([...synced.messages])
    }
  }
}

export function executeChatSessionRewindCore(input: {
  readonly options: {
    readonly selector?: RewindSelector | undefined
    readonly mode?: RewindMode | undefined
    readonly force?: boolean | undefined
  }
  readonly turnSnapshots: TurnSnapshotStore<ChatMessage>
  readonly fileStateCache: FileStateCache
  readonly cwd: string
  readonly history: ReadonlyArray<ChatMessage>
  readonly turns: number
  readonly transcript: SessionTranscriptWriter | undefined
  readonly setHistory: (next: Array<ChatMessage>) => void
  readonly getHistory: () => ReadonlyArray<ChatMessage>
  readonly setTurns: (next: number) => void
  readonly getTurns: () => number
  readonly resetObservedAndWorkspaceContext: () => void
  readonly clearDiagnosticCache: () => void
  readonly syncMicroCompact: () => void
  readonly rebuildNestedInstructionTracker: (survivingHistory: ReadonlyArray<ChatMessage>) => void
  readonly syncSkillCatalogWithSurvivingHistory: (
    survivingHistory: ReadonlyArray<ChatMessage>,
    turnIndex: number
  ) => void
  readonly resyncContextDeltaTrackerWithHistory: () => void
  readonly beforeFileRestoreSync?: ((targetTurn: number) => void) | undefined
}): TurnRewindResult<ChatMessage> {
  const mode = input.options.mode ?? "both"
  const res = executeSessionRewind<
    ChatMessage,
    TurnRewindResult<ChatMessage>,
    RewindSelector,
    FileStateCache
  >({
    options: input.options,
    turnSnapshots: input.turnSnapshots,
    fileStateCache: input.fileStateCache,
    cwd: input.cwd,
    history: input.history,
    turns: input.turns,
    transcript: input.transcript,
    setHistory: input.setHistory,
    setTurns: input.setTurns,
    resetObservedAndWorkspaceContext: input.resetObservedAndWorkspaceContext,
    clearDiagnosticCache: input.clearDiagnosticCache,
    beforeFileRestoreSync: input.beforeFileRestoreSync
  })
  if (res.ok && res.rewoundTurns > 0 && (mode === "both" || mode === "conversation-only")) {
    input.syncMicroCompact()
    const currentHistory = input.getHistory()
    input.rebuildNestedInstructionTracker(currentHistory)
    input.syncSkillCatalogWithSurvivingHistory(currentHistory, input.getTurns())
    input.resyncContextDeltaTrackerWithHistory()
  }
  return res
}

export function executeChatSessionRewindCoreEffect(input: {
  readonly options: {
    readonly selector?: RewindSelector | undefined
    readonly mode?: RewindMode | undefined
    readonly force?: boolean | undefined
    readonly extraSiblingSessions?: ReadonlyArray<SiblingCheckoutSessionDescriptor> | undefined
    readonly catalog?: SessionCatalogServiceShape | undefined
    readonly sessionsDir?: string | undefined
  }
  readonly turnSnapshots: TurnSnapshotStore<ChatMessage>
  readonly fileStateCache: FileStateCache
  readonly cwd: string
  readonly history: ReadonlyArray<ChatMessage>
  readonly turns: number
  readonly transcript: SessionTranscriptWriter | undefined
  readonly setHistory: (next: Array<ChatMessage>) => void
  readonly getHistory: () => ReadonlyArray<ChatMessage>
  readonly setTurns: (next: number) => void
  readonly getTurns: () => number
  readonly resetObservedAndWorkspaceContext: () => void
  readonly clearDiagnosticCache: () => void
  readonly syncMicroCompact: () => void
  readonly rebuildNestedInstructionTracker: (survivingHistory: ReadonlyArray<ChatMessage>) => void
  readonly syncSkillCatalogWithSurvivingHistory: (
    survivingHistory: ReadonlyArray<ChatMessage>,
    turnIndex: number
  ) => void
  readonly resyncContextDeltaTrackerWithHistory: () => void
  readonly drainAfterTurn?: ((targetTurn: number) => Effect.Effect<void>) | undefined
}): Effect.Effect<TurnRewindResult<ChatMessage>, DirtyCheckoutConflictError> {
  const mode = input.options.mode ?? "both"
  return executeSessionRewindEffect<
    ChatMessage,
    TurnRewindResult<ChatMessage>,
    RewindSelector,
    FileStateCache,
    DirtyCheckoutConflictError
  >({
    options: input.options,
    turnSnapshots: {
      rewindEffect: (args) =>
        input.turnSnapshots.rewindEffect({
          ...args,
          extraSiblingSessions: input.options.extraSiblingSessions,
          catalog: input.options.catalog,
          sessionsDir: input.options.sessionsDir
        })
    },
    fileStateCache: input.fileStateCache,
    cwd: input.cwd,
    history: input.history,
    turns: input.turns,
    transcript: input.transcript,
    setHistory: input.setHistory,
    setTurns: input.setTurns,
    resetObservedAndWorkspaceContext: input.resetObservedAndWorkspaceContext,
    clearDiagnosticCache: input.clearDiagnosticCache,
    drainAfterTurn: input.drainAfterTurn
  }).pipe(
    Effect.tap((res) =>
      Effect.sync(() => {
        if (res.ok && res.rewoundTurns > 0 && (mode === "both" || mode === "conversation-only")) {
          input.syncMicroCompact()
          const currentHistory = input.getHistory()
          input.rebuildNestedInstructionTracker(currentHistory)
          input.syncSkillCatalogWithSurvivingHistory(currentHistory, input.getTurns())
          input.resyncContextDeltaTrackerWithHistory()
        }
      })
    )
  )
}

export interface RestoreTodoStoreLike<TTodoId extends string = string> {
  replaceAll(
    items: ReadonlyArray<{
      readonly id: TTodoId
      readonly content: string
      readonly status: "pending" | "in_progress" | "completed" | "cancelled"
      readonly priority?: "high" | "medium" | "low" | undefined
    }>
  ): void
  list(): ReadonlyArray<{
    readonly id: TTodoId
    readonly content: string
    readonly status: "pending" | "in_progress" | "completed" | "cancelled"
    readonly priority?: "high" | "medium" | "low" | undefined
  }>
}

export function executeChatSessionRestoreCore<TTodoId extends string = string>(input: {
  readonly loaded: LoadedSession
  readonly nextTranscript: SessionTranscriptWriter | undefined
  readonly refreshSystemPromptOption: boolean | undefined
  readonly refreshSystemPromptDefault: boolean
  readonly workspaceSessionId: SessionId
  readonly pluginEpoch: number
  readonly sessionEpoch: number
  readonly speculativeCompaction: PsionicSpeculativeCompactionController
  readonly microCompactState: MicroCompactState
  readonly contextNotesStore: ContextNotesStore
  readonly todoStore: RestoreTodoStoreLike<TTodoId>
  readonly makeTodoId: (rawId: string) => TTodoId
  readonly fileStateCache: FileStateCache
  readonly turnSnapshots: TurnSnapshotStore<ChatMessage>
  readonly goalStore: GoalStore
  readonly hooks: { syncSessionIdRegistration(): void }
  readonly contextDeltaTracker: SessionContextDeltaTracker
  readonly captureContextDeltaSnapshot: () => SessionContextDeltaSnapshot
  readonly setSuppressTodoTranscriptSync: (suppress: boolean) => void
  readonly rebuildNestedInstructionTracker: (survivingHistory: ReadonlyArray<ChatMessage>) => void
  readonly syncSkillCatalogWithRestoredHistory: (
    restoredHistory: ReadonlyArray<ChatMessage>,
    turnIndex: number
  ) => void
  readonly applyRestoredState: (state: {
    readonly history: Array<ChatMessage>
    readonly sessionStartedAt: string
    readonly sessionTitle: string | undefined
    readonly sessionTitlePersisted: boolean
    readonly turns: number
    readonly totalInputTokens: number
    readonly totalOutputTokens: number
    readonly transcript?: SessionTranscriptWriter | undefined
    readonly enablePersistentMode?: boolean | undefined
    readonly turn0SentSystemPrompt: string | undefined
    readonly turn0SentPluginEpoch: number | undefined
    readonly turn0SentInlineTools:
      | ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
      | undefined
    readonly turn0SentToolsEpoch: number | undefined
  }) => void
}): void {
  const { loaded, nextTranscript } = input
  const restored = prepareLoadedSessionRestore(loaded)
  input.speculativeCompaction.clearSession(input.workspaceSessionId)
  input.microCompactState.reset()
  input.contextNotesStore.restore(loaded.contextNotes)
  input.setSuppressTodoTranscriptSync(true)
  try {
    const restoredTodos = (loaded.todos ?? []).map((item) => ({
      id: input.makeTodoId(item.id),
      content: item.content,
      status: item.status,
      ...(item.priority !== undefined ? { priority: item.priority } : {})
    }))
    input.todoStore.replaceAll(restoredTodos)
  } finally {
    input.setSuppressTodoTranscriptSync(false)
  }
  input.rebuildNestedInstructionTracker(restored.history)
  input.syncSkillCatalogWithRestoredHistory(restored.history, restored.turns)
  input.fileStateCache.clear()

  let enablePersistent = false
  if (nextTranscript) {
    input.turnSnapshots.rebindSession(nextTranscript.sessionId)
    input.goalStore.rebindSession(nextTranscript.sessionId, true)
    if (input.goalStore.getGoal()?.status === "active") {
      enablePersistent = true
    }
  } else {
    input.turnSnapshots.clear()
  }

  const shouldRefreshPrefix =
    input.refreshSystemPromptOption !== undefined
      ? input.refreshSystemPromptOption
      : input.refreshSystemPromptDefault

  let turn0SentSystemPrompt: string | undefined
  let turn0SentPluginEpoch: number | undefined
  if (!shouldRefreshPrefix && loaded.sentSystemPrompt !== undefined) {
    turn0SentSystemPrompt = loaded.sentSystemPrompt
    turn0SentPluginEpoch = input.pluginEpoch
    const currentSnap = input.captureContextDeltaSnapshot()
    input.contextDeltaTracker.seedBaseline(
      reconstructContextDeltaBaselineFromTranscript(
        loaded.sentSystemPrompt,
        restored.history,
        currentSnap
      )
    )
  } else {
    input.contextDeltaTracker.reset()
  }

  const parsedTools = !shouldRefreshPrefix
    ? parsePersistedInlineToolsJson(loaded.sentInlineToolsJson)
    : undefined

  input.applyRestoredState({
    history: restored.history,
    sessionStartedAt: restored.sessionStartedAt,
    sessionTitle: restored.sessionTitle,
    sessionTitlePersisted: restored.sessionTitlePersisted,
    turns: restored.turns,
    totalInputTokens: restored.totalInputTokens,
    totalOutputTokens: restored.totalOutputTokens,
    ...(nextTranscript ? { transcript: nextTranscript } : {}),
    ...(enablePersistent ? { enablePersistentMode: true } : {}),
    turn0SentSystemPrompt,
    turn0SentPluginEpoch,
    turn0SentInlineTools: parsedTools,
    turn0SentToolsEpoch: parsedTools !== undefined ? input.sessionEpoch : undefined
  })

  if (nextTranscript) {
    input.hooks.syncSessionIdRegistration()
  }
}

export function executeChatSessionForkToTranscript<TTodoId extends string = string>(input: {
  readonly nextTranscript: SessionTranscriptWriter | undefined
  readonly history: ReadonlyArray<ChatMessage>
  readonly turn0SentSystemPrompt: string | undefined
  readonly turn0SentInlineTools:
    | ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
    | undefined
  readonly contextNotesStore: ContextNotesStore
  readonly todoStore: RestoreTodoStoreLike<TTodoId>
  readonly goalStore: GoalStore
  readonly hooks: { syncSessionIdRegistration(): void }
  readonly setTranscript: (next: SessionTranscriptWriter | undefined) => void
  readonly getTranscript: () => SessionTranscriptWriter | undefined
}): void {
  const { nextTranscript } = input
  input.setTranscript(nextTranscript)
  input.hooks.syncSessionIdRegistration()
  input.contextNotesStore.setPersistCallback(
    nextTranscript
      ? (entry) => {
          input.getTranscript()?.recordContextNotes?.(entry)
        }
      : undefined
  )
  if (!nextTranscript) return
  input.goalStore.rebindSession(nextTranscript.sessionId, false)
  if (input.turn0SentSystemPrompt !== undefined || input.turn0SentInlineTools !== undefined) {
    nextTranscript.recordPrefixSnapshot?.({
      ...(input.turn0SentSystemPrompt !== undefined
        ? { sentSystemPrompt: input.turn0SentSystemPrompt }
        : {}),
      ...(input.turn0SentInlineTools !== undefined
        ? { sentInlineToolsJson: JSON.stringify(input.turn0SentInlineTools) }
        : {})
    })
  }
  const notesEntry = input.contextNotesStore.toEntry()
  const currentTodos = input.todoStore.list()
  forkSessionHistoryToTranscript(
    input.history,
    nextTranscript,
    notesEntry.text.trim().length > 0 ? notesEntry : undefined,
    currentTodos.length > 0 ? currentTodos : undefined
  )
}
