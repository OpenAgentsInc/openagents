/**
 * Immutable ordered `TurnPart[]` session store backed by Effect `SubscriptionRef`.
 *
 * Models active and completed turns as an ordered `TurnPart[]`
 * (`thinking | prose | tool | notice | metrics`) inside a typed
 * `SubscriptionRef<TuiSessionState>` (`opencode/packages/tui/src/routes/session/rows.ts:61-111`),
 * so multi-round `think -> prose -> tool -> prose` turns, `Ctrl+O` verbose
 * toggles, virtualized scroll-eviction remounts, `/rewind`, and `--resume`
 * JSONL turn replays project losslessly without fragile `preToolSteps` cursor drift.
 */
import { syncPersistenceRuntime } from "@openagentsinc/agent/syncPersistenceLayer.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import type { ChatMessage, ChatTurnMetrics } from "../../chat/provider.ts"
import {
  extractPersistedToolDiffMetadata,
  type CompactionBoundaryMarker,
  type LoadedSession,
  type RestoredSessionTurn,
  type RestoredToolCall
} from "../../chat/transcript.ts"
import { makeToolCallId } from "../../contracts/ids.ts"
import { prepareMarkdownForDisplay } from "../markdown.ts"
import { nextToolExpansionMode, type ToolExpansionMode } from "../renderers/renderShared.ts"
import type { ToolRenderInput } from "../toolRenderers.ts"

export type TurnPart =
  | {
      readonly kind: "thinking"
      readonly id: string
      readonly content: string
      readonly elapsedMs?: number | undefined
      readonly streaming: boolean
    }
  | {
      readonly kind: "prose"
      readonly id: string
      readonly content: string
      readonly streaming: boolean
    }
  | {
      readonly kind: "tool"
      readonly id: string
      readonly call: ToolRenderInput
    }
  | {
      readonly kind: "notice"
      readonly id: string
      readonly content: string
      readonly color?: string | undefined
    }
  | {
      readonly kind: "metrics"
      readonly id: string
      readonly metrics: ChatTurnMetrics
    }

export type TurnLifecycleStatus = "streaming" | "completed" | "interrupted" | "error"

export interface TurnRecord {
  readonly turnId: string
  readonly turnNumber: number
  readonly prompt?: string | undefined
  readonly status: TurnLifecycleStatus
  readonly parts: ReadonlyArray<TurnPart>
  readonly compactionBefore?: ReadonlyArray<CompactionBoundaryMarker> | undefined
  readonly compactionAfter?: ReadonlyArray<CompactionBoundaryMarker> | undefined
}

export interface TuiSessionState {
  readonly sessionId: string | undefined
  readonly verbose: boolean
  readonly showThinking: boolean
  readonly activeTurnId: string | undefined
  readonly turns: ReadonlyArray<TurnRecord>
  readonly toolExpansionOverrides: Readonly<Record<string, ToolExpansionMode>>
  readonly groupExpansionOverrides: Readonly<Record<string, ToolExpansionMode>>
  readonly focusedBlockId: string | undefined
}

export interface LegacyStaticTurnPreToolStep {
  readonly reasoning?: string | undefined
  readonly reasoningElapsedMs?: number | undefined
  readonly prose?: string | undefined
  readonly toolCountBeforeNext?: number | undefined
}

export interface TurnSnapshotProjectable {
  readonly reasoning: string
  readonly reasoningElapsedMs?: number | undefined
  readonly preToolSteps?: ReadonlyArray<LegacyStaticTurnPreToolStep> | undefined
  readonly parts?: ReadonlyArray<TurnPart> | undefined
  readonly tools: ReadonlyArray<ToolRenderInput>
  readonly reply: string
  readonly metrics?: ChatTurnMetrics | undefined
  readonly compactionBefore?: ReadonlyArray<CompactionBoundaryMarker> | undefined
  readonly compactionAfter?: ReadonlyArray<CompactionBoundaryMarker> | undefined
}

export type PlannedTurnSegment =
  | { readonly kind: "compaction-before"; readonly marker: CompactionBoundaryMarker }
  | { readonly kind: "thinking"; readonly content: string; readonly elapsedMs?: number | undefined }
  | { readonly kind: "prose"; readonly content: string }
  | { readonly kind: "tools"; readonly calls: ReadonlyArray<ToolRenderInput> }
  | { readonly kind: "notice"; readonly content: string; readonly color?: string | undefined }
  | { readonly kind: "metrics"; readonly metrics: ChatTurnMetrics }
  | { readonly kind: "compaction-after"; readonly marker: CompactionBoundaryMarker }

export function restoredToolToRenderInput(tool: RestoredToolCall): ToolRenderInput {
  return {
    id: tool.id,
    name: tool.name,
    summary: tool.summary,
    ...(tool.arguments !== undefined ? { rawArgs: tool.arguments } : {}),
    state: tool.ok ? "success" : "error",
    outcome: tool.ok ? "ok" : "error",
    preview: tool.preview,
    durationMs: tool.durationMs,
    ...(tool.diff !== undefined ? { persistedDiff: tool.diff } : {})
  }
}

/** Convert legacy `StaticTurnSnapshot` (or pass through `parts`) into canonical ordered `TurnPart[]`. */
export function snapshotToTurnParts(
  turn: TurnSnapshotProjectable,
  idPrefix = "part"
): ReadonlyArray<TurnPart> {
  if (turn.parts !== undefined) return turn.parts

  const parts: Array<TurnPart> = []
  let seq = 0
  const nextId = (kind: string): string => `${idPrefix}-${kind}-${++seq}`
  const preSteps = turn.preToolSteps ?? []

  if (preSteps.length > 0) {
    let toolCursor = 0
    for (const step of preSteps) {
      const targetIdx = Math.max(
        toolCursor,
        Math.min(turn.tools.length, step.toolCountBeforeNext ?? toolCursor)
      )
      for (let i = toolCursor; i < targetIdx; i += 1) {
        const call = turn.tools[i]
        if (call) parts.push({ kind: "tool", id: call.id, call })
      }
      toolCursor = targetIdx

      const stepReasoning = (step.reasoning ?? "").trim()
      if (stepReasoning.length > 0) {
        parts.push({
          kind: "thinking",
          id: nextId("thinking"),
          content: stepReasoning,
          ...(step.reasoningElapsedMs !== undefined ? { elapsedMs: step.reasoningElapsedMs } : {}),
          streaming: false
        })
      }
      const stepProse = (step.prose ?? "").trim()
      if (stepProse.length > 0) {
        parts.push({
          kind: "prose",
          id: nextId("prose"),
          content: step.prose ?? "",
          streaming: false
        })
      }
    }
    for (let i = toolCursor; i < turn.tools.length; i += 1) {
      const call = turn.tools[i]
      if (call) parts.push({ kind: "tool", id: call.id, call })
    }
    const finalReasoning = turn.reasoning.trim()
    if (finalReasoning.length > 0) {
      parts.push({
        kind: "thinking",
        id: nextId("thinking"),
        content: finalReasoning,
        ...(turn.reasoningElapsedMs !== undefined ? { elapsedMs: turn.reasoningElapsedMs } : {}),
        streaming: false
      })
    }
  } else {
    const singleReasoning = turn.reasoning.trim()
    if (singleReasoning.length > 0) {
      parts.push({
        kind: "thinking",
        id: nextId("thinking"),
        content: singleReasoning,
        ...(turn.reasoningElapsedMs !== undefined ? { elapsedMs: turn.reasoningElapsedMs } : {}),
        streaming: false
      })
    }
    for (const call of turn.tools) {
      parts.push({ kind: "tool", id: call.id, call })
    }
  }

  if (turn.reply.trim().length > 0) {
    parts.push({
      kind: "prose",
      id: nextId("prose"),
      content: turn.reply,
      streaming: false
    })
  }
  if (turn.metrics) {
    parts.push({
      kind: "metrics",
      id: nextId("metrics"),
      metrics: turn.metrics
    })
  }
  return parts
}

/** Project ordered `TurnPart[]` into chronological render segments with contiguous round-scoped tool batches. */
export function projectTurnPartsToSegments(
  parts: ReadonlyArray<TurnPart>,
  options: {
    readonly showThinking?: boolean | undefined
    readonly compactionBefore?: ReadonlyArray<CompactionBoundaryMarker> | undefined
    readonly compactionAfter?: ReadonlyArray<CompactionBoundaryMarker> | undefined
  } = {}
): ReadonlyArray<PlannedTurnSegment> {
  const showThinking = options.showThinking !== false
  const out: Array<PlannedTurnSegment> = []

  if (options.compactionBefore) {
    for (const marker of options.compactionBefore) {
      out.push({ kind: "compaction-before", marker })
    }
  }

  let pendingToolBatch: Array<ToolRenderInput> = []
  const flushTools = (): void => {
    if (pendingToolBatch.length === 0) return
    out.push({ kind: "tools", calls: pendingToolBatch })
    pendingToolBatch = []
  }

  for (const part of parts) {
    if (part.kind === "tool") {
      pendingToolBatch.push(part.call)
      continue
    }
    // Non-tool parts break the current round's contiguous tool batch even when thinking is hidden.
    flushTools()
    if (part.kind === "thinking") {
      const trimmed = part.content.trim()
      if (showThinking && trimmed.length > 0) {
        out.push({
          kind: "thinking",
          content: trimmed,
          ...(part.elapsedMs !== undefined ? { elapsedMs: part.elapsedMs } : {})
        })
      }
    } else if (part.kind === "prose") {
      const cleaned = prepareMarkdownForDisplay(part.content).trim()
      if (cleaned.length > 0) {
        out.push({ kind: "prose", content: cleaned })
      }
    } else if (part.kind === "notice") {
      const trimmed = part.content.trim()
      if (trimmed.length > 0) {
        out.push({
          kind: "notice",
          content: trimmed,
          ...(part.color !== undefined ? { color: part.color } : {})
        })
      }
    } else if (part.kind === "metrics") {
      out.push({ kind: "metrics", metrics: part.metrics })
    }
  }
  flushTools()

  if (options.compactionAfter) {
    for (const marker of options.compactionAfter) {
      out.push({ kind: "compaction-after", marker })
    }
  }

  return out
}

export function restoredTurnToTurnRecord(
  turn: RestoredSessionTurn,
  preToolSteps?: ReadonlyArray<LegacyStaticTurnPreToolStep> | undefined
): TurnRecord {
  const turnId = `restored-turn-${turn.turn}`
  const toolInputs = turn.tools.map((tc) => restoredToolToRenderInput(tc))
  const parts = snapshotToTurnParts(
    {
      reasoning: turn.reasoning,
      ...(preToolSteps ? { preToolSteps } : {}),
      tools: toolInputs,
      reply: turn.reply,
      metrics: turn.metrics
    },
    turnId
  )
  return {
    turnId,
    turnNumber: turn.turn,
    prompt: turn.prompt,
    status: "completed",
    parts,
    ...(turn.compactionBefore ? { compactionBefore: turn.compactionBefore } : {}),
    ...(turn.compactionAfter ? { compactionAfter: turn.compactionAfter } : {})
  }
}

/**
 * Reconstruct exact chronological `TurnRecord[]` (`TurnPart[]`) from `ChatMessage[]`
 * history, enriching tool calls and turn metadata from `RestoredSessionTurn[]` when available.
 */
export function reconstructTurnRecordsFromChatHistory(
  history: ReadonlyArray<ChatMessage>,
  restoredTurns?: ReadonlyArray<RestoredSessionTurn> | undefined
): ReadonlyArray<TurnRecord> {
  const toolResultById = new Map<string, string>()
  for (const msg of history) {
    if (msg.role === "tool" && msg.toolCallId) {
      toolResultById.set(msg.toolCallId, msg.content)
    }
  }

  interface DraftTurn {
    turnNumber: number
    prompt: string
    parts: Array<TurnPart>
  }

  const drafts: Array<DraftTurn> = []
  let partSeq = 0
  const nextPartId = (turnNum: number, kind: string): string =>
    `hist-${turnNum}-${kind}-${++partSeq}`

  for (const msg of history) {
    if (msg.role === "user") {
      if (msg.content.startsWith("<bash-input>")) continue
      drafts.push({
        turnNumber: drafts.length + 1,
        prompt: msg.content,
        parts: []
      })
      continue
    }
    if (msg.role === "assistant") {
      let current = drafts[drafts.length - 1]
      if (!current) {
        current = { turnNumber: 1, prompt: "", parts: [] }
        drafts.push(current)
      }
      const reasoning = msg.reasoningContent?.trim() ?? ""
      if (reasoning.length > 0) {
        current.parts.push({
          kind: "thinking",
          id: nextPartId(current.turnNumber, "thinking"),
          content: reasoning,
          streaming: false
        })
      }
      if (msg.content.trim().length > 0) {
        current.parts.push({
          kind: "prose",
          id: nextPartId(current.turnNumber, "prose"),
          content: msg.content,
          streaming: false
        })
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const call of msg.toolCalls) {
          const rawOut = toolResultById.get(call.id) ?? ""
          const firstLine =
            rawOut
              .split(/\r?\n/)
              .map((l) => l.trim())
              .find((l) => l.length > 0) ?? "ok"
          const diff =
            call.name === "edit" || call.name === "write"
              ? extractPersistedToolDiffMetadata(call.name, call.arguments)
              : undefined
          const toolId = makeToolCallId(call.id)
          current.parts.push({
            kind: "tool",
            id: toolId,
            call: {
              id: toolId,
              name: call.name,
              summary: call.name,
              ...(call.arguments !== undefined ? { rawArgs: call.arguments } : {}),
              state: "success",
              outcome: "ok",
              preview: firstLine.slice(0, 120),
              durationMs: 0,
              ...(diff ? { persistedDiff: diff } : {})
            }
          })
        }
      }
    }
  }

  return drafts.map((draft, idx) => {
    const restored = restoredTurns?.[idx]
    const turnNumber = restored?.turn ?? draft.turnNumber
    const turnId = `restored-turn-${turnNumber}`
    if (!restored) {
      return {
        turnId,
        turnNumber,
        prompt: draft.prompt,
        status: "completed" as const,
        parts: draft.parts
      }
    }

    const restoredById = new Map<string, RestoredToolCall>()
    for (const tc of restored.tools) restoredById.set(tc.id, tc)
    let toolPositionalIdx = 0

    const enrichedParts: Array<TurnPart> = draft.parts.map((part) => {
      if (part.kind !== "tool") return part
      const matched = restoredById.get(part.id) ?? restored.tools[toolPositionalIdx]
      toolPositionalIdx += 1
      if (!matched) return part
      return {
        kind: "tool",
        id: matched.id,
        call: restoredToolToRenderInput(matched)
      }
    })

    // If restored JSONL had reasoning/reply/tools not present in draft (e.g. summarized history), append missing pieces.
    const hasThinking = enrichedParts.some((p) => p.kind === "thinking")
    if (!hasThinking && restored.reasoning.trim().length > 0) {
      enrichedParts.unshift({
        kind: "thinking",
        id: `${turnId}-thinking-restored`,
        content: restored.reasoning.trim(),
        streaming: false
      })
    }
    const hasProse = enrichedParts.some((p) => p.kind === "prose")
    if (!hasProse && restored.reply.trim().length > 0) {
      enrichedParts.push({
        kind: "prose",
        id: `${turnId}-prose-restored`,
        content: restored.reply,
        streaming: false
      })
    }
    if (restored.metrics) {
      enrichedParts.push({
        kind: "metrics",
        id: `${turnId}-metrics`,
        metrics: restored.metrics
      })
    }

    return {
      turnId,
      turnNumber,
      prompt: restored.prompt || draft.prompt,
      status: "completed" as const,
      parts: enrichedParts,
      ...(restored.compactionBefore ? { compactionBefore: restored.compactionBefore } : {}),
      ...(restored.compactionAfter ? { compactionAfter: restored.compactionAfter } : {})
    }
  })
}

/** Replay a `--resume` `LoadedSession` into lossless `TurnRecord[]` preserving multi-round `TurnPart[]`. */
export function replayLoadedSessionToTurnRecords(loaded: LoadedSession): ReadonlyArray<TurnRecord> {
  if (loaded.history.length === 0) {
    return loaded.restoredTurns.map((t) => restoredTurnToTurnRecord(t))
  }
  if (loaded.restoredTurns.length === 0) {
    return reconstructTurnRecordsFromChatHistory(loaded.history)
  }
  const rawHistoryRecords = reconstructTurnRecordsFromChatHistory(loaded.history)
  if (rawHistoryRecords.length === loaded.restoredTurns.length) {
    return reconstructTurnRecordsFromChatHistory(loaded.history, loaded.restoredTurns)
  }
  // When `loaded.history` was compacted (fewer history turns than persisted JSONL turns),
  // preserve earlier JSONL turns verbatim and align the uncompacted tail with `loaded.history`.
  if (rawHistoryRecords.length > 0 && rawHistoryRecords.length < loaded.restoredTurns.length) {
    const headCount = loaded.restoredTurns.length - rawHistoryRecords.length
    const head = loaded.restoredTurns.slice(0, headCount).map((t) => restoredTurnToTurnRecord(t))
    const tailRestored = loaded.restoredTurns.slice(headCount)
    const tailAligned =
      tailRestored[0]?.prompt === rawHistoryRecords[0]?.prompt
        ? reconstructTurnRecordsFromChatHistory(loaded.history, tailRestored)
        : tailRestored.map((t) => restoredTurnToTurnRecord(t))
    return [...head, ...tailAligned]
  }
  return loaded.restoredTurns.map((t) => restoredTurnToTurnRecord(t))
}

export interface CreateTuiSessionStoreOptions {
  readonly sessionId?: string | undefined
  readonly verbose?: boolean | undefined
  readonly showThinking?: boolean | undefined
}

export interface TuiSessionStore {
  readonly ref: SubscriptionRef.SubscriptionRef<TuiSessionState>
  readonly changes: Stream.Stream<TuiSessionState>
  readonly getEffect: Effect.Effect<TuiSessionState>
  getState(): TuiSessionState
  getTurn(turnId: string): TurnRecord | undefined
  isTurnEmpty(turnId: string): boolean
  updateEffect(updater: (state: TuiSessionState) => TuiSessionState): Effect.Effect<TuiSessionState>
  update(updater: (state: TuiSessionState) => TuiSessionState): TuiSessionState
  setSessionId(sessionId: string | undefined): TuiSessionState
  setVerbose(verbose: boolean): TuiSessionState
  setShowThinking(showThinking: boolean): TuiSessionState
  getToolExpansionMode(toolId: string): ToolExpansionMode | undefined
  setToolExpansionMode(toolId: string, mode: ToolExpansionMode | undefined): TuiSessionState
  cycleToolExpansionMode(toolId: string): ToolExpansionMode
  getGroupExpansionMode(groupId: string): ToolExpansionMode | undefined
  setGroupExpansionMode(groupId: string, mode: ToolExpansionMode | undefined): TuiSessionState
  cycleGroupExpansionMode(groupId: string): ToolExpansionMode
  getFocusedBlockId(): string | undefined
  setFocusedBlockId(blockId: string | undefined): TuiSessionState
  beginTurn(params: {
    readonly turnId: string
    readonly turnNumber: number
    readonly prompt?: string | undefined
  }): TurnRecord
  appendThinkingDelta(turnId: string, delta: string): void
  setThinkingContent(turnId: string, content: string, elapsedMs?: number): void
  finalizeThinking(turnId: string, elapsedMs?: number, finalContent?: string): void
  appendProseDelta(turnId: string, delta: string): void
  finalizeProse(turnId: string, finalContent?: string): void
  discardPendingRoundParts(turnId: string): void
  upsertToolPart(turnId: string, call: ToolRenderInput): void
  appendNoticePart(turnId: string, content: string, color?: string): void
  completeTurn(
    turnId: string,
    params: {
      readonly finalText?: string | undefined
      readonly finalReasoning?: string | undefined
      readonly reasoningElapsedMs?: number | undefined
      readonly metrics?: ChatTurnMetrics | undefined
    }
  ): TurnRecord | undefined
  interruptTurn(turnId: string, cancelledText?: string): TurnRecord | undefined
  failTurn(turnId: string): TurnRecord | undefined
  removeTurn(turnId: string): void
  clearTurns(): void
  replaceTurns(turns: ReadonlyArray<TurnRecord>, sessionId?: string): void
  replaceFromLoadedSession(loaded: LoadedSession): ReadonlyArray<TurnRecord>
  replaceFromChatHistory(
    history: ReadonlyArray<ChatMessage>,
    restoredTurns?: ReadonlyArray<RestoredSessionTurn>
  ): ReadonlyArray<TurnRecord>
}

function buildInitialState(options: CreateTuiSessionStoreOptions = {}): TuiSessionState {
  return {
    sessionId: options.sessionId,
    verbose: Boolean(options.verbose),
    showThinking: options.showThinking !== false,
    activeTurnId: undefined,
    turns: [],
    toolExpansionOverrides: {},
    groupExpansionOverrides: {},
    focusedBlockId: undefined
  }
}

function setExpansionOverrideRecord(
  current: Readonly<Record<string, ToolExpansionMode>>,
  id: string,
  mode: ToolExpansionMode | undefined
): Readonly<Record<string, ToolExpansionMode>> {
  if (mode === undefined) {
    if (!(id in current)) return current
    const next: Record<string, ToolExpansionMode> = { ...current }
    delete next[id]
    return next
  }
  if (current[id] === mode) return current
  return { ...current, [id]: mode }
}

function updateTurnById(
  state: TuiSessionState,
  turnId: string,
  fn: (turn: TurnRecord) => TurnRecord
): TuiSessionState {
  const idx = state.turns.findIndex((t) => t.turnId === turnId)
  if (idx === -1) return state
  const current = state.turns[idx]!
  const updated = fn(current)
  if (updated === current) return state
  const nextTurns = state.turns.slice()
  nextTurns[idx] = updated
  return { ...state, turns: nextTurns }
}

function closeStreamingProseAndThinking(
  parts: ReadonlyArray<TurnPart>,
  thinkingElapsedMs?: number
): Array<TurnPart> {
  return parts.map((p) => {
    if (p.kind === "thinking" && p.streaming) {
      return {
        ...p,
        streaming: false,
        ...(thinkingElapsedMs !== undefined ? { elapsedMs: thinkingElapsedMs } : {})
      }
    }
    if (p.kind === "prose" && p.streaming) {
      return { ...p, streaming: false }
    }
    return p
  })
}

export const makeTuiSessionStore = (
  options: CreateTuiSessionStoreOptions = {}
): Effect.Effect<TuiSessionStore> =>
  Effect.map(SubscriptionRef.make(buildInitialState(options)), (ref) => bindTuiSessionStore(ref))

export class TuiSessionStoreService extends Context.Service<
  TuiSessionStoreService,
  TuiSessionStore
>()("@openagentsinc/psionic-code/TuiSessionStoreService") {}

export const makeTuiSessionStoreLayer = (
  options: CreateTuiSessionStoreOptions = {}
): Layer.Layer<TuiSessionStoreService> =>
  Layer.effect(TuiSessionStoreService, makeTuiSessionStore(options))

export const TuiSessionStoreDefaultLayer: Layer.Layer<TuiSessionStoreService> =
  makeTuiSessionStoreLayer()

export function createTuiSessionStore(options: CreateTuiSessionStoreOptions = {}): TuiSessionStore {
  return syncPersistenceRuntime.runSync(makeTuiSessionStore(options))
}

function bindTuiSessionStore(
  ref: SubscriptionRef.SubscriptionRef<TuiSessionState>
): TuiSessionStore {
  let partCounter = 0
  const nextId = (turnId: string, kind: string): string => `${turnId}-${kind}-${++partCounter}`

  const update = (updater: (state: TuiSessionState) => TuiSessionState): TuiSessionState =>
    syncPersistenceRuntime.runSync(SubscriptionRef.updateAndGet(ref, updater))

  const getTurn = (turnId: string): TurnRecord | undefined =>
    SubscriptionRef.getUnsafe(ref).turns.find((t) => t.turnId === turnId)

  return {
    ref,
    changes: SubscriptionRef.changes(ref),
    getEffect: SubscriptionRef.get(ref),
    getState: () => SubscriptionRef.getUnsafe(ref),
    getTurn,
    isTurnEmpty: (turnId) => {
      const turn = getTurn(turnId)
      if (!turn) return true
      return !turn.parts.some((p) => {
        if (p.kind === "tool") return true
        if (p.kind === "thinking" || p.kind === "prose" || p.kind === "notice") {
          return p.content.length > 0
        }
        return false
      })
    },
    updateEffect: (updater) => SubscriptionRef.updateAndGet(ref, updater),
    update,
    setSessionId: (sessionId) => update((s) => ({ ...s, sessionId })),
    setVerbose: (verbose) => update((s) => (s.verbose === verbose ? s : { ...s, verbose })),
    setShowThinking: (showThinking) =>
      update((s) => (s.showThinking === showThinking ? s : { ...s, showThinking })),
    getToolExpansionMode: (toolId) => SubscriptionRef.getUnsafe(ref).toolExpansionOverrides[toolId],
    setToolExpansionMode: (toolId, mode) =>
      update((s) => {
        const next = setExpansionOverrideRecord(s.toolExpansionOverrides, toolId, mode)
        return next === s.toolExpansionOverrides ? s : { ...s, toolExpansionOverrides: next }
      }),
    cycleToolExpansionMode: (toolId) => {
      let nextMode: ToolExpansionMode = "preview"
      update((s) => {
        const current = s.toolExpansionOverrides[toolId] ?? "collapsed"
        nextMode = nextToolExpansionMode(current)
        const stored: ToolExpansionMode | undefined =
          nextMode === "collapsed" ? undefined : nextMode
        const next = setExpansionOverrideRecord(s.toolExpansionOverrides, toolId, stored)
        return next === s.toolExpansionOverrides ? s : { ...s, toolExpansionOverrides: next }
      })
      return nextMode
    },
    getGroupExpansionMode: (groupId) =>
      SubscriptionRef.getUnsafe(ref).groupExpansionOverrides[groupId],
    setGroupExpansionMode: (groupId, mode) =>
      update((s) => {
        const next = setExpansionOverrideRecord(s.groupExpansionOverrides, groupId, mode)
        return next === s.groupExpansionOverrides ? s : { ...s, groupExpansionOverrides: next }
      }),
    cycleGroupExpansionMode: (groupId) => {
      let nextMode: ToolExpansionMode = "preview"
      update((s) => {
        const current = s.groupExpansionOverrides[groupId] ?? "collapsed"
        nextMode = nextToolExpansionMode(current)
        const stored: ToolExpansionMode | undefined =
          nextMode === "collapsed" ? undefined : nextMode
        const next = setExpansionOverrideRecord(s.groupExpansionOverrides, groupId, stored)
        return next === s.groupExpansionOverrides ? s : { ...s, groupExpansionOverrides: next }
      })
      return nextMode
    },
    getFocusedBlockId: () => SubscriptionRef.getUnsafe(ref).focusedBlockId,
    setFocusedBlockId: (blockId) =>
      update((s) => (s.focusedBlockId === blockId ? s : { ...s, focusedBlockId: blockId })),

    beginTurn: ({ turnId, turnNumber, prompt }) => {
      const created: TurnRecord = {
        turnId,
        turnNumber,
        ...(prompt !== undefined ? { prompt } : {}),
        status: "streaming",
        parts: []
      }
      update((s) => ({
        ...s,
        activeTurnId: turnId,
        turns: [...s.turns, created]
      }))
      return created
    },

    appendThinkingDelta: (turnId, delta) => {
      if (delta.length === 0) return
      update((s) =>
        updateTurnById(s, turnId, (turn) => {
          const last = turn.parts[turn.parts.length - 1]
          if (last && last.kind === "thinking" && last.streaming) {
            const nextParts = turn.parts.slice()
            nextParts[nextParts.length - 1] = { ...last, content: last.content + delta }
            return { ...turn, parts: nextParts }
          }
          const closed = closeStreamingProseAndThinking(turn.parts)
          closed.push({
            kind: "thinking",
            id: nextId(turnId, "thinking"),
            content: delta,
            streaming: true
          })
          return { ...turn, parts: closed }
        })
      )
    },

    setThinkingContent: (turnId, content, elapsedMs) => {
      update((s) =>
        updateTurnById(s, turnId, (turn) => {
          const nextParts = turn.parts.slice()
          for (let i = nextParts.length - 1; i >= 0; i -= 1) {
            const p = nextParts[i]!
            if (p.kind === "thinking" && p.streaming) {
              nextParts[i] = {
                ...p,
                content,
                ...(elapsedMs !== undefined ? { elapsedMs } : {})
              }
              return { ...turn, parts: nextParts }
            }
          }
          nextParts.push({
            kind: "thinking",
            id: nextId(turnId, "thinking"),
            content,
            ...(elapsedMs !== undefined ? { elapsedMs } : {}),
            streaming: true
          })
          return { ...turn, parts: nextParts }
        })
      )
    },

    finalizeThinking: (turnId, elapsedMs, finalContent) => {
      update((s) =>
        updateTurnById(s, turnId, (turn) => {
          const nextParts = turn.parts.slice()
          let lastToolIdx = -1
          for (let i = nextParts.length - 1; i >= 0; i -= 1) {
            if (nextParts[i]!.kind === "tool") {
              lastToolIdx = i
              break
            }
          }
          for (let i = nextParts.length - 1; i > lastToolIdx; i -= 1) {
            const p = nextParts[i]!
            if (p.kind === "thinking" && p.streaming) {
              nextParts[i] = {
                ...p,
                content: finalContent ?? p.content,
                ...(elapsedMs !== undefined ? { elapsedMs } : {}),
                streaming: false
              }
              return { ...turn, parts: nextParts }
            }
          }
          if (
            finalContent &&
            finalContent.trim().length > 0 &&
            !nextParts.slice(lastToolIdx + 1).some((p) => p.kind === "thinking")
          ) {
            nextParts.splice(lastToolIdx + 1, 0, {
              kind: "thinking",
              id: nextId(turnId, "thinking"),
              content: finalContent.trim(),
              ...(elapsedMs !== undefined ? { elapsedMs } : {}),
              streaming: false
            })
            return { ...turn, parts: nextParts }
          }
          return turn
        })
      )
    },

    appendProseDelta: (turnId, delta) => {
      if (delta.length === 0) return
      update((s) =>
        updateTurnById(s, turnId, (turn) => {
          const last = turn.parts[turn.parts.length - 1]
          if (last && last.kind === "prose" && last.streaming) {
            const nextParts = turn.parts.slice()
            nextParts[nextParts.length - 1] = { ...last, content: last.content + delta }
            return { ...turn, parts: nextParts }
          }
          const closed = closeStreamingProseAndThinking(turn.parts)
          closed.push({
            kind: "prose",
            id: nextId(turnId, "prose"),
            content: delta,
            streaming: true
          })
          return { ...turn, parts: closed }
        })
      )
    },

    finalizeProse: (turnId, finalContent) => {
      update((s) =>
        updateTurnById(s, turnId, (turn) => {
          const nextParts = turn.parts.slice()
          let lastToolIdx = -1
          for (let i = nextParts.length - 1; i >= 0; i -= 1) {
            if (nextParts[i]!.kind === "tool") {
              lastToolIdx = i
              break
            }
          }
          for (let i = nextParts.length - 1; i > lastToolIdx; i -= 1) {
            const p = nextParts[i]!
            if (p.kind === "prose" && p.streaming) {
              nextParts[i] = {
                ...p,
                content: finalContent ?? p.content,
                streaming: false
              }
              return { ...turn, parts: nextParts }
            }
          }
          if (
            finalContent &&
            finalContent.trim().length > 0 &&
            !nextParts.slice(lastToolIdx + 1).some((p) => p.kind === "prose")
          ) {
            nextParts.push({
              kind: "prose",
              id: nextId(turnId, "prose"),
              content: finalContent,
              streaming: false
            })
            return { ...turn, parts: nextParts }
          }
          return turn
        })
      )
    },

    discardPendingRoundParts: (turnId) => {
      update((s) =>
        updateTurnById(s, turnId, (turn) => {
          let lastToolOrNoticeIdx = -1
          for (let i = turn.parts.length - 1; i >= 0; i -= 1) {
            const p = turn.parts[i]!
            if (p.kind === "tool" || p.kind === "notice" || p.kind === "metrics") {
              lastToolOrNoticeIdx = i
              break
            }
          }
          // Only drop trailing uncommitted thinking/prose parts from the discarded round.
          const keepEnd = lastToolOrNoticeIdx + 1
          if (keepEnd >= turn.parts.length) return turn
          const hasTrailingDraft = turn.parts
            .slice(keepEnd)
            .some((p) => p.kind === "thinking" || p.kind === "prose")
          if (!hasTrailingDraft) return turn
          return {
            ...turn,
            parts: turn.parts.slice(0, keepEnd)
          }
        })
      )
    },

    upsertToolPart: (turnId, call) => {
      update((s) =>
        updateTurnById(s, turnId, (turn) => {
          const existingIdx = turn.parts.findIndex((p) => p.kind === "tool" && p.id === call.id)
          if (existingIdx !== -1) {
            const nextParts = turn.parts.slice()
            nextParts[existingIdx] = { kind: "tool", id: call.id, call }
            return { ...turn, parts: nextParts }
          }
          const closed = closeStreamingProseAndThinking(turn.parts)
          closed.push({ kind: "tool", id: call.id, call })
          return { ...turn, parts: closed }
        })
      )
    },

    appendNoticePart: (turnId, content, color) => {
      const trimmed = content.trim()
      if (trimmed.length === 0) return
      update((s) =>
        updateTurnById(s, turnId, (turn) => {
          const lastIdx = turn.parts.length - 1
          const lastPart = lastIdx >= 0 ? turn.parts[lastIdx] : undefined
          if (lastPart && lastPart.kind === "notice") {
            const nextParts = turn.parts.slice()
            nextParts[lastIdx] = {
              ...lastPart,
              content: trimmed,
              ...(color !== undefined ? { color } : {})
            }
            return { ...turn, parts: nextParts }
          }
          return {
            ...turn,
            parts: [
              ...turn.parts,
              {
                kind: "notice",
                id: nextId(turnId, "notice"),
                content: trimmed,
                ...(color !== undefined ? { color } : {})
              }
            ]
          }
        })
      )
    },

    completeTurn: (turnId, params) => {
      update((s) => {
        const nextState = updateTurnById(s, turnId, (turn) => {
          const nextParts = turn.parts.slice()
          // Finalize any open streaming thinking part (or insert non-streamed single-round reasoning).
          let hadStreamingThinking = false
          for (let i = nextParts.length - 1; i >= 0; i -= 1) {
            const p = nextParts[i]!
            if (p.kind === "thinking" && p.streaming) {
              hadStreamingThinking = true
              nextParts[i] = {
                ...p,
                content:
                  params.finalReasoning && params.finalReasoning.trim().length > 0
                    ? params.finalReasoning.trim()
                    : p.content,
                ...(params.reasoningElapsedMs !== undefined
                  ? { elapsedMs: params.reasoningElapsedMs }
                  : {}),
                streaming: false
              }
              break
            }
          }
          let lastToolIdx = -1
          for (let i = nextParts.length - 1; i >= 0; i -= 1) {
            if (nextParts[i]!.kind === "tool") {
              lastToolIdx = i
              break
            }
          }
          if (
            !hadStreamingThinking &&
            params.finalReasoning &&
            params.finalReasoning.trim().length > 0 &&
            !nextParts.slice(lastToolIdx + 1).some((p) => p.kind === "thinking")
          ) {
            nextParts.splice(lastToolIdx + 1, 0, {
              kind: "thinking",
              id: nextId(turnId, "thinking"),
              content: params.finalReasoning.trim(),
              ...(params.reasoningElapsedMs !== undefined
                ? { elapsedMs: params.reasoningElapsedMs }
                : {}),
              streaming: false
            })
          }

          // Reconcile final prose part.
          let updatedTrailingProse = false
          for (let i = nextParts.length - 1; i >= 0; i -= 1) {
            const p = nextParts[i]!
            if (p.kind === "tool") break
            if (p.kind === "prose") {
              updatedTrailingProse = true
              nextParts[i] = {
                ...p,
                content: params.finalText !== undefined ? params.finalText : p.content,
                streaming: false
              }
              break
            }
          }
          if (!updatedTrailingProse && params.finalText && params.finalText.trim().length > 0) {
            nextParts.push({
              kind: "prose",
              id: nextId(turnId, "prose"),
              content: params.finalText,
              streaming: false
            })
          }

          if (params.metrics) {
            const filtered: Array<TurnPart> = nextParts.filter((p) => p.kind !== "metrics")
            filtered.push({
              kind: "metrics",
              id: nextId(turnId, "metrics"),
              metrics: params.metrics
            })
            return { ...turn, status: "completed", parts: filtered }
          }
          return { ...turn, status: "completed", parts: nextParts }
        })
        return nextState.activeTurnId === turnId
          ? { ...nextState, activeTurnId: undefined }
          : nextState
      })
      return getTurn(turnId)
    },

    interruptTurn: (turnId, cancelledText) => {
      update((s) => {
        const nextState = updateTurnById(s, turnId, (turn) => {
          const closed = closeStreamingProseAndThinking(turn.parts)
          if (cancelledText !== undefined) {
            let replaced = false
            for (let i = closed.length - 1; i >= 0; i -= 1) {
              const p = closed[i]!
              if (p.kind === "tool") break
              if (p.kind === "prose") {
                closed[i] = { ...p, content: cancelledText, streaming: false }
                replaced = true
                break
              }
            }
            if (!replaced) {
              closed.push({
                kind: "prose",
                id: nextId(turnId, "prose"),
                content: cancelledText,
                streaming: false
              })
            }
          }
          return { ...turn, status: "interrupted", parts: closed }
        })
        return nextState.activeTurnId === turnId
          ? { ...nextState, activeTurnId: undefined }
          : nextState
      })
      return getTurn(turnId)
    },

    failTurn: (turnId) => {
      update((s) => {
        const nextState = updateTurnById(s, turnId, (turn) => ({
          ...turn,
          status: "error",
          parts: closeStreamingProseAndThinking(turn.parts).filter(
            (p) => !(p.kind === "prose" && p.content.trim().length === 0)
          )
        }))
        return nextState.activeTurnId === turnId
          ? { ...nextState, activeTurnId: undefined }
          : nextState
      })
      return getTurn(turnId)
    },

    removeTurn: (turnId) => {
      update((s) => {
        const removed = s.turns.find((t) => t.turnId === turnId)
        const removedToolIds = new Set<string>()
        if (removed) {
          for (const part of removed.parts) {
            if (part.kind === "tool") removedToolIds.add(part.id)
          }
        }
        const nextFocused =
          s.focusedBlockId !== undefined && removedToolIds.has(s.focusedBlockId)
            ? undefined
            : s.focusedBlockId
        return {
          ...s,
          activeTurnId: s.activeTurnId === turnId ? undefined : s.activeTurnId,
          turns: s.turns.filter((t) => t.turnId !== turnId),
          focusedBlockId: nextFocused
        }
      })
    },

    clearTurns: () => {
      update((s) => ({
        ...s,
        activeTurnId: undefined,
        turns: [],
        toolExpansionOverrides: {},
        groupExpansionOverrides: {},
        focusedBlockId: undefined
      }))
    },

    replaceTurns: (turns, sessionId) => {
      update((s) => ({
        ...s,
        ...(sessionId !== undefined ? { sessionId } : {}),
        activeTurnId: undefined,
        turns: [...turns],
        toolExpansionOverrides: {},
        groupExpansionOverrides: {},
        focusedBlockId: undefined
      }))
    },

    replaceFromLoadedSession: (loaded) => {
      const records = replayLoadedSessionToTurnRecords(loaded)
      update((s) => ({
        ...s,
        sessionId: loaded.summary.sessionId,
        activeTurnId: undefined,
        turns: [...records],
        toolExpansionOverrides: {},
        groupExpansionOverrides: {},
        focusedBlockId: undefined
      }))
      return records
    },

    replaceFromChatHistory: (history, restoredTurns) => {
      const records = reconstructTurnRecordsFromChatHistory(history, restoredTurns)
      update((s) => ({
        ...s,
        activeTurnId: undefined,
        turns: [...records],
        toolExpansionOverrides: {},
        groupExpansionOverrides: {},
        focusedBlockId: undefined
      }))
      return records
    }
  }
}
