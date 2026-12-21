/**
 * Unified compaction coordinator shared by `/compact`, `reactive_compact`, `auto_compact`,
 * `runMidTurnCompaction`, and `speculativeCompaction`.
 *
 * Centralizes post-compaction restoration, `PreCompact`/`PostCompact` hook gating,
 * context-window tracking, and transcript compaction recording in a single pipeline.
 */
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { SessionId, TurnId } from "../contracts/ids.ts"
import type { McpManager } from "../mcp/client.ts"
import { formatInvokedSkillsBlock, type InvokedSkillRecord } from "../skills/discovery.ts"
import type { TodoStore } from "../tools/extraTools.ts"
import type { FileStateCache } from "../tools/workspaceTools.ts"
import { splitOptionalLeadingSystemMessage } from "./zeroCoreWireHelpers.ts"
import {
  AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES,
  AUTO_COMPACT_RAPID_REFILL_LIMIT,
  AUTO_COMPACT_THRESHOLD_RATIO,
  MID_TURN_COMPACT_COOLDOWN_ROUNDS,
  MID_TURN_COMPACT_HIGH_WATER_RATIO,
  MID_TURN_COMPACT_KEEP_RECENT_ROUNDS,
  buildPostCompactionRestorationMessages,
  collectRecentFilesForRestoration,
  compactConversationHistory,
  compactConversationWithDecision,
  compactForOverflowRecovery,
  compactMidTurnMessages,
  estimateConservativeTokensFromChars,
  estimateHistoryChars,
  estimateHistoryTokens,
  estimateTurnPromptTokensConservative,
  formatMidTurnCompactionNoticeSummary,
  hasTrimmableHistoricalToolOutputs,
  planProgressiveShakeCompaction,
  repairToolPairInvariants,
  resolveMidTurnContextBudgetTokens,
  resolveModelContextWindowTokens,
  type CompactionResult,
  type DecisionCompactionResult,
  type MidTurnCompactionOptions,
  type PostCompactionBackgroundTaskEntry,
  type PostCompactionMcpInstruction,
  type PostCompactionMode,
  type PostCompactionSubagentEntry
} from "./compaction.ts"
import {
  CONTEXT_NOTES_OPEN_TAG,
  replaceContextNotesBlocks,
  type ContextNotesStore
} from "./contextNotes.ts"
import {
  resolveActiveDecisionEndpoint,
  type DecisionAuditStore,
  type DecisionGateSettings
} from "./decisionGate.ts"
import type { GoalStore } from "./goalMode.ts"
import { getCachedPsionicServerInfo } from "./localPsionic.ts"
import { MICROCOMPACT_OPEN_TAG, type MicroCompactState } from "./microCompact.ts"
import { canonicalizeToolArgs, parseGrepMeta } from "./sessionTypes.ts"
import {
  ChatTurnEvent,
  getCachedEndpointServerInfo,
  isSingleSlotLocalEndpoint,
  type ChatEndpoint,
  type ChatMessage,
  type ExecutionMode
} from "./provider.ts"
import type { HookDispatchOverrides, SessionHooksBridge } from "./sessionHooksBridge.ts"
import {
  SMOLSCAN_AUTO_MIN_TOKENS,
  SMOLSCAN_AUTO_MIN_TURNS,
  SMOLSCAN_LEDGER_OPEN_TAG,
  parseCompactCommandArgs,
  partitionHistoryIntoSmolscanCells,
  runSmolscanCompaction,
  type CompactionDriverMode,
  type SmolscanMarkCaller
} from "./smolscanCompaction.ts"
import {
  CACHE_TTL_1H_MS,
  computeCompactionPrefixDigest,
  type PsionicSpeculativeCompactionController
} from "./speculativeCompaction.ts"
import { resolveSpillDirectory } from "./toolOutputSpill.ts"
import type { CompactionTrigger, LoadedSession, SessionTranscriptWriter } from "./transcript.ts"
import type { RewindMode, RewindSelector, TurnRewindResult, TurnSnapshotStore } from "./turnSnapshots.ts"

export interface CompactionSubagentRecordLike {
  readonly id: string
  readonly subagentType?: string | undefined
  readonly description?: string | undefined
  readonly purposeSummary?: string | undefined
  readonly status: string
  readonly taskId?: string | undefined
  readonly model?: string | undefined
  readonly startTime?: number | undefined
  readonly dismissed?: boolean | undefined
}

export interface CompactionSubagentRegistryLike {
  listVisible(): ReadonlyArray<CompactionSubagentRecordLike>
  hasRunning?(): boolean
}

export interface CompactionTaskStateLike {
  readonly id: string
  readonly kind: string
  readonly status: string
  readonly label: string
  readonly command?: string | undefined
  readonly outputFile?: string | undefined
  readonly subagentId?: string | undefined
}

export interface CompactionTaskRuntimeLike {
  listTasks(): ReadonlyArray<CompactionTaskStateLike>
  hasRunningTasks?(): boolean
}

export interface CompactionHostState {
  readonly workspaceSessionId: SessionId
  readonly getCwd: () => string
  readonly getEndpoint: () => ChatEndpoint
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getMode?: (() => ExecutionMode) | undefined
  readonly getSystemPrompt: () => string
  readonly getHistory: () => Array<ChatMessage>
  readonly setHistory: (next: Array<ChatMessage>) => void
  readonly getTurns: () => number
  readonly getTranscript: () => SessionTranscriptWriter | undefined
  readonly getMcpManager: () => McpManager | undefined
  readonly getSubagentRegistry?: (() => CompactionSubagentRegistryLike | undefined) | undefined
  readonly getTaskRuntime?: (() => CompactionTaskRuntimeLike | undefined) | undefined
  readonly getContextNotesStore?: (() => ContextNotesStore | undefined) | undefined
  readonly getActiveWorktreePath?: (() => string | undefined) | undefined
  readonly fileStateCache: FileStateCache
  readonly todoStore: TodoStore
  readonly goalStore: GoalStore
  readonly invokedSkills: ReadonlyMap<string, InvokedSkillRecord>
  readonly microCompactState: MicroCompactState
  readonly speculativeCompaction: PsionicSpeculativeCompactionController
  readonly midTurnCompactionOptions: MidTurnCompactionOptions
  readonly contextWindowTokensOverride: number | undefined
  readonly getLearnedContextWindowTokens: () => number | undefined
  readonly setLearnedContextWindowTokens: (value: number | undefined) => void
  readonly getConsecutiveCompactionFailures: () => number
  readonly setConsecutiveCompactionFailures: (value: number) => void
  readonly getRapidCompactionCount: () => number
  readonly setRapidCompactionCount: (value: number) => void
  readonly getLastCompactedAtTurn: () => number
  readonly setLastCompactedAtTurn: (value: number) => void
  readonly resetObservedContext: () => void
  readonly resetSkillCatalogOnCompaction?: (() => void) | undefined
  readonly decisionSettings: DecisionGateSettings
  readonly decisionStore: DecisionAuditStore
  readonly hooks: SessionHooksBridge
  readonly runSessionEffectPromise?: (<A, E>(eff: Effect.Effect<A, E>) => Promise<A>) | undefined
}

export interface TurnCompactionMutableState {
  readonly turnId: TurnId
  readonly userPrompt: string
  readonly activeTurnEndpoint: ChatEndpoint
  readonly activeDecisionEndpoint: DecisionEndpoint | undefined
  readonly turnMessages: Array<ChatMessage>
  readonly newHistoryEntries: Array<ChatMessage>
  readonly executedCalls: Set<string>
  readonly repeatedToolCalls?:
    | Map<
        string,
        {
          readonly count: number
          readonly lastOutputHash: string
          readonly lastOutputPreview: string
        }
      >
    | undefined
  readonly zeroMatchQueries: Map<string, number>
  readonly exhaustiveUnfilteredGreps: Map<string, string>
  readonly resetUsageCounters: () => void
  readonly fetchImpl: typeof fetch | undefined
  readonly signal: AbortSignal | undefined
}

export interface InspectionDedupeMutableSets {
  readonly executedCalls: Set<string>
  readonly exhaustiveUnfilteredGreps: Map<string, string>
  readonly repeatedToolCalls?:
    | Map<
        string,
        {
          readonly count: number
          readonly lastOutputHash: string
          readonly lastOutputPreview: string
        }
      >
    | undefined
}

const INSPECTION_DEDUPE_KEY_PREFIXES: ReadonlyArray<string> = [
  "read:",
  "read_image:",
  "read_pdf:",
  "glob:",
  "grep:",
  "list:",
  "lsp:",
  "notebook_read:"
]

function isInspectionDedupeKey(key: string): boolean {
  return INSPECTION_DEDUPE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))
}

/**
 * Prunes intra-turn dedupe state after mid-turn or reactive compaction so only tool calls
 * whose un-stubbed `role: "tool"` outputs remain visible in `nextMessages` stay deduped.
 * Evicted `read`, `read_image`, `glob`, `grep`, `list`, `lsp`, etc. calls can be re-issued
 * cleanly instead of returning `deduped: true` for outputs that are no longer in context (#14892),
 * while preserving repeated `bash` loop tracking across mid-turn compaction (#14773).
 */
export function pruneEvictedInspectionDedupeState(
  nextMessages: ReadonlyArray<ChatMessage>,
  state: InspectionDedupeMutableSets
): void {
  const retainedToolCallIds = new Set<string>()
  for (const msg of nextMessages) {
    if (
      msg.role === "tool" &&
      typeof msg.toolCallId === "string" &&
      msg.toolCallId.length > 0 &&
      !msg.content.includes(MICROCOMPACT_OPEN_TAG)
    ) {
      retainedToolCallIds.add(msg.toolCallId)
    }
  }

  const retainedDedupeKeys = new Set<string>()
  const retainedUnfilteredGrepQueries = new Set<string>()
  for (const msg of nextMessages) {
    if (msg.role === "assistant" && Array.isArray(msg.toolCalls)) {
      for (const tc of msg.toolCalls) {
        if (tc.id && retainedToolCallIds.has(tc.id)) {
          const key = `${tc.name}:${canonicalizeToolArgs(tc.name, tc.arguments)}`
          retainedDedupeKeys.add(key)
          if (tc.name === "grep") {
            const meta = parseGrepMeta(tc.arguments)
            if (meta?.isUnfiltered) {
              retainedUnfilteredGrepQueries.add(meta.query)
            }
          }
        }
      }
    }
  }

  for (const key of [...state.executedCalls]) {
    if (!retainedDedupeKeys.has(key)) {
      state.executedCalls.delete(key)
    }
  }
  for (const query of [...state.exhaustiveUnfilteredGreps.keys()]) {
    if (!retainedUnfilteredGrepQueries.has(query)) {
      state.exhaustiveUnfilteredGreps.delete(query)
    }
  }
  if (state.repeatedToolCalls) {
    for (const [key, entry] of [...state.repeatedToolCalls.entries()]) {
      if (isInspectionDedupeKey(key) && !retainedDedupeKeys.has(key) && entry.count >= 2) {
        state.repeatedToolCalls.set(key, { ...entry, count: 1 })
      }
    }
  }
}

export type SpeculativeCutoverOutcome = Extract<
  ReturnType<PsionicSpeculativeCompactionController["evaluateStep"]>,
  { readonly action: "committed_cutover" }
>

export interface RoundCompactionPlan {
  readonly estimatedTurnTokens: number
  readonly activeMidTurnPromptTokens: number
  readonly midTurnKeepRecentRounds: number
  readonly shouldAttemptMidTurnCompact: boolean
  readonly shouldProactivelyCompact: boolean
  readonly pendingSpeculativeCutover: SpeculativeCutoverOutcome | undefined
}

export interface CompactionStepResult {
  readonly compacted: boolean
  readonly notice?: ChatTurnEvent | undefined
}

export function buildPostCompactionMessages(
  host: CompactionHostState,
  mode: PostCompactionMode,
  existingMessages: ReadonlyArray<ChatMessage> = [],
  options: {
    readonly overflowAttempt?: number | undefined
    readonly skipFileReads?: boolean | undefined
  } = {}
): ReadonlyArray<ChatMessage> {
  const overflowAttempt = options.overflowAttempt ?? 1
  const skipFileReads = options.skipFileReads === true
  const recentFiles = skipFileReads
    ? []
    : collectRecentFilesForRestoration(host.fileStateCache, {
        cwd: host.getCwd()
      })
  const todos = host.todoStore.list().map((item) => ({
    id: item.id,
    content: item.content,
    status: item.status,
    priority: item.priority
  }))
  const subagents: Array<PostCompactionSubagentEntry> = []
  const subagentRegistry = host.getSubagentRegistry?.()
  if (subagentRegistry) {
    for (const rec of subagentRegistry.listVisible()) {
      if (rec.dismissed) continue
      const normalizedStatus: PostCompactionSubagentEntry["status"] =
        rec.status === "running"
          ? "running"
          : rec.status === "completed" ||
              rec.status === "failed" ||
              rec.status === "error" ||
              rec.status === "stopped"
            ? rec.status
            : "idle"
      subagents.push({
        id: String(rec.id),
        subagentType: rec.subagentType,
        description: rec.purposeSummary ?? rec.description,
        status: normalizedStatus,
        ...(rec.taskId !== undefined ? { taskId: String(rec.taskId) } : {}),
        ...(rec.model !== undefined ? { model: rec.model } : {}),
        ...(rec.startTime !== undefined ? { startTime: rec.startTime } : {})
      })
    }
  }
  const backgroundTasks: Array<PostCompactionBackgroundTaskEntry> = []
  const taskRuntime = host.getTaskRuntime?.()
  if (taskRuntime) {
    for (const task of taskRuntime.listTasks()) {
      if (task.status !== "running") continue
      backgroundTasks.push({
        id: String(task.id),
        kind: task.kind,
        label: task.label,
        status: "running",
        ...(task.command !== undefined ? { command: task.command } : {}),
        ...(task.outputFile !== undefined ? { outputFile: task.outputFile } : {}),
        ...(task.subagentId !== undefined ? { subagentId: String(task.subagentId) } : {})
      })
    }
  }
  const invokedSkillsBlock =
    host.invokedSkills.size > 0
      ? formatInvokedSkillsBlock([...host.invokedSkills.values()])
      : undefined
  const mcpInstructions: Array<PostCompactionMcpInstruction> = []
  const mcpManager = host.getMcpManager()
  if (mcpManager) {
    for (const srv of mcpManager.listServers()) {
      if (srv.status === "connected" && srv.instructions && srv.instructions.trim().length > 0) {
        mcpInstructions.push({
          serverName: srv.spec.name,
          instructions: srv.instructions
        })
      }
    }
  }
  const configuredWindow =
    host.contextWindowTokensOverride ?? resolveModelContextWindowTokens(host.getEndpoint())
  const learnedWindow = host.getLearnedContextWindowTokens()
  const effectiveWindow =
    learnedWindow !== undefined ? Math.min(configuredWindow, learnedWindow) : configuredWindow
  const windowBudget: {
    readonly maxFiles?: number | undefined
    readonly maxTotalChars?: number | undefined
    readonly maxPerFileChars?: number | undefined
  } =
    effectiveWindow <= 36_000
      ? { maxFiles: 2, maxTotalChars: 8_000, maxPerFileChars: 3_500 }
      : effectiveWindow <= 72_000
        ? { maxFiles: 3, maxTotalChars: 16_000, maxPerFileChars: 6_000 }
        : {}
  const notesStore = host.getContextNotesStore?.()
  notesStore?.syncTodos(
    todos.map((t) => ({
      id: t.id,
      content: t.content,
      status: t.status
    }))
  )
  const activeWorktreePath = host.getActiveWorktreePath?.()
  const contextNotesBlock = notesStore?.formatBlock({
    requireDurableFacts: true,
    extraFacts: {
      ...(activeWorktreePath !== undefined ? { activeWorktreePath } : {})
    }
  })
  return buildPostCompactionRestorationMessages({
    mode,
    overflowAttempt,
    existingMessages,
    recentFiles,
    todos,
    ...windowBudget,
    ...(contextNotesBlock && contextNotesBlock.length > 0 ? { contextNotesBlock } : {}),
    ...(subagents.length > 0 ? { subagents } : {}),
    ...(backgroundTasks.length > 0 ? { backgroundTasks } : {}),
    ...(invokedSkillsBlock && invokedSkillsBlock.length > 0 ? { invokedSkillsBlock } : {}),
    ...(mcpInstructions.length > 0 ? { mcpInstructions } : {})
  })
}

function stripStaleContextNotesMessages(
  host: CompactionHostState,
  messages: ReadonlyArray<ChatMessage>
): Array<ChatMessage> {
  const store = host.getContextNotesStore?.()
  if (!store || store.renderText().length === 0) return [...messages]
  return messages
    .map((m) =>
      m.role !== "tool" && m.content.includes(CONTEXT_NOTES_OPEN_TAG)
        ? { ...m, content: replaceContextNotesBlocks(m.content) }
        : m
    )
    .filter((m) => m.role === "tool" || m.content.length > 0 || (m.toolCalls?.length ?? 0) > 0)
}

export function applyManualCompaction(
  host: CompactionHostState,
  result: CompactionResult,
  options: { readonly trigger?: CompactionTrigger | undefined } = {}
): void {
  const trigger: CompactionTrigger = options.trigger ?? "manual"
  const baseCompacted = stripStaleContextNotesMessages(host, result.compactedMessages)
  const isSmolscan = baseCompacted[0]?.content.startsWith(SMOLSCAN_LEDGER_OPEN_TAG) === true
  const restored = buildPostCompactionMessages(
    host,
    trigger,
    baseCompacted,
    isSmolscan ? { skipFileReads: true } : {}
  )
  const nextHistory: Array<ChatMessage> =
    isSmolscan && baseCompacted.length >= 1
      ? [baseCompacted[0]!, ...restored, ...baseCompacted.slice(1)]
      : [...baseCompacted, ...restored]
  host.setHistory(nextHistory)
  host.resetObservedContext()
  host.resetSkillCatalogOnCompaction?.()
  host.microCompactState.clear()
  host.speculativeCompaction.clearSession(host.workspaceSessionId)
  if (host.getContextNotesStore?.()?.hasDurableFacts()) {
    host.getContextNotesStore?.()?.persistIfChanged()
  }
  host.getTranscript()?.recordCompaction?.({
    beforeMessages: result.beforeMessages,
    afterMessages: nextHistory.length,
    beforeTokens: result.beforeTokens,
    afterTokens: estimateHistoryTokens(nextHistory),
    summary: result.summary,
    trigger,
    afterTurn: host.getTurns()
  })
}

export interface ManualCompactionOptions {
  readonly driver?: CompactionDriverMode | undefined
  readonly targetTokens?: number | undefined
  readonly smolscanCaller?: SmolscanMarkCaller | undefined
  readonly forceLocalAuxiliaryCall?: boolean | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export function compactHistoryWithDecision(
  host: CompactionHostState,
  focus?: string,
  options: ManualCompactionOptions = {}
): Effect.Effect<DecisionCompactionResult> {
  return Effect.gen(function* () {
    const parsedArgs =
      options.driver !== undefined
        ? { driver: options.driver, focus: focus?.trim() || undefined }
        : parseCompactCommandArgs(focus)
    const resolvedDriver = parsedArgs.driver
    const baseFocus = parsedArgs.focus

    const history = host.getHistory()
    const beforeMessages = history.length
    const beforeTokens = estimateHistoryTokens(history)
    const hookOverrides: HookDispatchOverrides = {
      fetchImpl: options.fetchImpl,
      signal: options.signal
    }
    const preCompactHook = yield* host.hooks.emitPreCompact(
      {
        kind: "manual",
        beforeMessages,
        beforeTokens,
        ...(baseFocus !== undefined ? { focus: baseFocus } : {})
      },
      hookOverrides
    )
    if (preCompactHook.composed.decision === "deny" || !preCompactHook.composed.continue) {
      const blockReason =
        preCompactHook.composed.reason ?? "Compaction blocked by PreCompact hook."
      return {
        beforeMessages,
        afterMessages: beforeMessages,
        beforeTokens,
        afterTokens: beforeTokens,
        summary: blockReason,
        compactedMessages: [...history],
        usedModel: false,
        chunks: [],
        fallback: true
      }
    }
    const effectiveFocus = preCompactHook.composed.additionalContext
      ? baseFocus
        ? `${baseFocus}\n\n${preCompactHook.composed.additionalContext}`
        : preCompactHook.composed.additionalContext
      : baseFocus

    const cloudAuth = host.getCloudAuth()
    const configuredWindow =
      host.contextWindowTokensOverride ?? resolveModelContextWindowTokens(host.getEndpoint())
    const learnedWindow = host.getLearnedContextWindowTokens()
    const effectiveWindow =
      learnedWindow !== undefined ? Math.min(configuredWindow, learnedWindow) : configuredWindow

    let result: DecisionCompactionResult
    let syncPostRestoreTokens = false

    if (resolvedDriver === "shake") {
      syncPostRestoreTokens = true
      if (beforeMessages === 0) {
        result = {
          compactedMessages: [],
          summary: "Nothing to compact — conversation history is empty.",
          beforeMessages: 0,
          afterMessages: 0,
          beforeTokens: 0,
          afterTokens: 0,
          usedModel: false,
          chunks: [],
          fallback: false
        }
      } else {
        const shakeTarget =
          options.targetTokens ??
          Math.min(
            Math.floor(0.4 * effectiveWindow),
            Math.max(256, Math.floor(0.45 * beforeTokens))
          )
        const shaken = planProgressiveShakeCompaction(history, {
          targetTokens: shakeTarget,
          keepRecentRounds: 2,
          protectActiveUserPrompt: true,
          activeUserPrompt: effectiveFocus
        })
        const compactedMessages = repairToolPairInvariants(shaken.compactedMessages)
        const afterTokens = estimateHistoryTokens(compactedMessages)
        result = {
          compactedMessages,
          summary: shaken.compacted
            ? `Deterministic shake compaction: ${beforeTokens} → ${afterTokens} tok (stage ${shaken.stageReached}).`
            : "History is already within target shake budget.",
          beforeMessages,
          afterMessages: compactedMessages.length,
          beforeTokens,
          afterTokens,
          usedModel: false,
          chunks: compactedMessages.map((message, index) => ({
            index,
            message,
            score: 3,
            action: "keep_verbatim" as const,
            immune: true
          })),
          fallback: false
        }
      }
    } else {
      const shouldUseSmolscan =
        resolvedDriver === "smolscan" ||
        (resolvedDriver === "auto" &&
          beforeTokens >= SMOLSCAN_AUTO_MIN_TOKENS &&
          (options.smolscanCaller !== undefined ||
            (cloudCapabilities.cloudEnabled &&
              host.getMode?.() !== "local" &&
              Boolean(cloudAuth?.accessToken))) &&
          partitionHistoryIntoSmolscanCells(history, { seed: 1 }).userTurnCount >=
            SMOLSCAN_AUTO_MIN_TURNS)

      if (shouldUseSmolscan) {
        syncPostRestoreTokens = true
        result = yield* runSmolscanCompaction(history, {
          focus: effectiveFocus,
          targetTokens: options.targetTokens,
          contextWindowTokens: effectiveWindow,
          cwd: host.getCwd(),
          transcriptPath: host.getTranscript()?.filePath,
          spillDir: resolveSpillDirectory(host.workspaceSessionId),
          mode: host.getMode?.(),
          cloudAuth,
          localEndpoint: host.getEndpoint(),
          forceLocalAuxiliaryCall: options.forceLocalAuxiliaryCall,
          fetchImpl: options.fetchImpl,
          signal: options.signal,
          markCaller: options.smolscanCaller
        })
      } else {
        const decisionEp = yield* resolveActiveDecisionEndpoint(host.decisionSettings, {
          cloudOrigin: cloudAuth?.origin,
          cloudApiKey: cloudAuth?.accessToken
        })
        result = yield* compactConversationWithDecision(host.getEndpoint(), decisionEp, history, {
          focus: effectiveFocus,
          decisionSettings: host.decisionSettings,
          store: host.decisionStore,
          signal: options.signal,
          fetchImpl: options.fetchImpl
        })
      }
    }

    if (result.beforeMessages > 0) {
      applyManualCompaction(host, result)
      if (syncPostRestoreTokens) {
        const finalHistory = host.getHistory()
        result = {
          ...result,
          afterMessages: finalHistory.length,
          afterTokens: estimateHistoryTokens(finalHistory)
        }
      }
      yield* host.hooks.emitPostCompact(
        {
          kind: "manual",
          beforeMessages: result.beforeMessages,
          afterMessages: result.afterMessages,
          beforeTokens: result.beforeTokens,
          afterTokens: result.afterTokens,
          summary: result.summary
        },
        hookOverrides
      )
    }
    return result
  })
}

function commitCompactedTurnMessages(
  host: CompactionHostState,
  turn: TurnCompactionMutableState,
  input: {
    readonly systemMsg: ChatMessage | undefined
    readonly nextMessages: ReadonlyArray<ChatMessage>
    readonly beforeMessages: number
    readonly beforeTokens: number
    readonly afterTokens: number
    readonly summary: string
    readonly hookKind: "auto_compact" | "reactive_compact"
    readonly transcriptTrigger: CompactionTrigger
    readonly trackRapidCompaction: boolean
    readonly clearSpeculative: boolean
    readonly updateLastCompactedTurn: boolean
    readonly preserveInspectionDedupe?: boolean | undefined
  }
): Effect.Effect<void> {
  return Effect.gen(function* () {
    turn.turnMessages.length = 0
    if (input.systemMsg) turn.turnMessages.push(input.systemMsg)
    turn.turnMessages.push(...input.nextMessages)
    host.setHistory([...input.nextMessages])
    host.microCompactState.clear()
    turn.newHistoryEntries.length = 0
    turn.resetUsageCounters()
    host.resetObservedContext()
    host.resetSkillCatalogOnCompaction?.()
    if (input.preserveInspectionDedupe) {
      pruneEvictedInspectionDedupeState(input.nextMessages, turn)
    } else {
      turn.executedCalls.clear()
      turn.repeatedToolCalls?.clear()
      turn.zeroMatchQueries.clear()
      turn.exhaustiveUnfilteredGreps.clear()
    }
    host.setConsecutiveCompactionFailures(0)
    if (input.clearSpeculative) {
      host.speculativeCompaction.clearSession(host.workspaceSessionId)
    }
    if (input.trackRapidCompaction) {
      const turns = host.getTurns()
      if (turns - host.getLastCompactedAtTurn() <= 1) {
        host.setRapidCompactionCount(host.getRapidCompactionCount() + 1)
      } else {
        host.setRapidCompactionCount(1)
      }
    }
    if (input.updateLastCompactedTurn) {
      host.setLastCompactedAtTurn(host.getTurns())
    }
    if (host.getContextNotesStore?.()?.hasDurableFacts()) {
      host.getContextNotesStore?.()?.persistIfChanged()
    }
    host.getTranscript()?.recordCompaction?.({
      beforeMessages: input.beforeMessages,
      afterMessages: input.nextMessages.length,
      beforeTokens: input.beforeTokens,
      afterTokens: input.afterTokens,
      summary: input.summary,
      trigger: input.transcriptTrigger,
      afterTurn: host.getTurns()
    })
    yield* host.hooks.emitPostCompact(
      {
        turnId: turn.turnId,
        kind: input.hookKind,
        beforeMessages: input.beforeMessages,
        afterMessages: input.nextMessages.length,
        beforeTokens: input.beforeTokens,
        afterTokens: input.afterTokens,
        summary: input.summary
      },
      {
        endpoint: turn.activeTurnEndpoint,
        fetchImpl: turn.fetchImpl,
        signal: turn.signal
      }
    )
  })
}

export function runTurnCompaction(
  host: CompactionHostState,
  turn: TurnCompactionMutableState,
  kind: "auto_compact" | "reactive_compact",
  aggressive: boolean,
  overflowAttempt = 1
): Effect.Effect<CompactionStepResult> {
  return Effect.gen(function* () {
    const { systemMsg, nonSystem } = splitOptionalLeadingSystemMessage(turn.turnMessages)
    if ((kind === "auto_compact" && nonSystem.length <= 1) || nonSystem.length === 0) {
      host.setConsecutiveCompactionFailures(host.getConsecutiveCompactionFailures() + 1)
      return { compacted: false }
    }

    const preCompactBeforeTokens = estimateHistoryTokens(nonSystem)
    const hookOverrides: HookDispatchOverrides = {
      endpoint: turn.activeTurnEndpoint,
      fetchImpl: turn.fetchImpl,
      signal: turn.signal
    }
    const preCompactHook = yield* host.hooks.emitPreCompact(
      {
        turnId: turn.turnId,
        kind,
        beforeMessages: nonSystem.length,
        beforeTokens: preCompactBeforeTokens,
        focus: turn.userPrompt.slice(0, 400)
      },
      hookOverrides
    )
    if (preCompactHook.composed.decision === "deny" || !preCompactHook.composed.continue) {
      return { compacted: false }
    }
    const compactFocus = preCompactHook.composed.additionalContext
      ? `${turn.userPrompt.slice(0, 400)}\n\n${preCompactHook.composed.additionalContext}`
      : turn.userPrompt.slice(0, 400)

    // For reactive context/max_seq overflow recovery, NEVER send the already-overflowing
    // prompt back to the same overflowing endpoint. Run fast deterministic tool-pair-safe
    // recovery (<2ms) that preserves the latest atomic tool round and shrinks total prompt
    // size reliably even on small max_seq slots (e.g. 8K TPU/local servers).
    if (kind === "reactive_compact") {
      const recovered = compactForOverflowRecovery(nonSystem, {
        systemContent: systemMsg?.content ?? "",
        userPrompt: turn.userPrompt,
        attempt: overflowAttempt
      })
      if (recovered.afterTokens >= recovered.beforeTokens && !recovered.trimmedSystem) {
        host.setConsecutiveCompactionFailures(host.getConsecutiveCompactionFailures() + 1)
        return { compacted: false }
      }
      const nextSystemMsg: ChatMessage | undefined = recovered.trimmedSystem
        ? recovered.systemContent.trim().length > 0
          ? { role: "system", content: recovered.systemContent }
          : undefined
        : systemMsg
      const baseReactive = stripStaleContextNotesMessages(host, recovered.compactedMessages)
      const restoredReactive = buildPostCompactionMessages(
        host,
        "reactive",
        baseReactive,
        { overflowAttempt }
      )
      const reactiveWithRestoration: ReadonlyArray<ChatMessage> =
        restoredReactive.length > 0 &&
        (estimateHistoryTokens([...baseReactive, ...restoredReactive]) <
          recovered.beforeTokens ||
          recovered.trimmedSystem)
          ? [...baseReactive, ...restoredReactive]
          : baseReactive
      const reactiveAfterTokens = estimateHistoryTokens(reactiveWithRestoration)

      yield* commitCompactedTurnMessages(host, turn, {
        systemMsg: nextSystemMsg,
        nextMessages: reactiveWithRestoration,
        beforeMessages: nonSystem.length,
        beforeTokens: recovered.beforeTokens,
        afterTokens: reactiveAfterTokens,
        summary: recovered.summary,
        hookKind: kind,
        transcriptTrigger: "reactive",
        trackRapidCompaction: false,
        clearSpeculative: true,
        updateLastCompactedTurn: true,
        preserveInspectionDedupe: true
      })

      const notice = ChatTurnEvent.cases.SystemOneNotice.make({
        component: "reactive_compact",
        summary: `Recovered context overflow: ${nonSystem.length} → ${reactiveWithRestoration.length} msgs (~${recovered.beforeTokens} → ~${reactiveAfterTokens} tok${recovered.trimmedSystem ? ", trimmed workspace instructions" : ""})`,
        latencyMs: 0,
        fallback: false
      })
      return { compacted: true, notice }
    }

    const beforeTokens = preCompactBeforeTokens
    const cloudAuth = host.getCloudAuth()
    const canAutoSmolscan =
      beforeTokens >= 40_000 &&
      cloudCapabilities.cloudEnabled &&
      host.getMode?.() !== "local" &&
      Boolean(cloudAuth?.accessToken) &&
      partitionHistoryIntoSmolscanCells(nonSystem, { seed: 1 }).userTurnCount >=
        SMOLSCAN_AUTO_MIN_TURNS

    let smolscanAutoOpt: Option.Option<DecisionCompactionResult> = Option.none()
    if (canAutoSmolscan) {
      const configuredWindow =
        host.contextWindowTokensOverride ?? resolveModelContextWindowTokens(turn.activeTurnEndpoint)
      const learnedWindow = host.getLearnedContextWindowTokens()
      const effectiveWindow =
        learnedWindow !== undefined ? Math.min(configuredWindow, learnedWindow) : configuredWindow
      smolscanAutoOpt = yield* runSmolscanCompaction(nonSystem, {
        focus: compactFocus,
        contextWindowTokens: effectiveWindow,
        cwd: host.getCwd(),
        transcriptPath: host.getTranscript()?.filePath,
        spillDir: resolveSpillDirectory(host.workspaceSessionId),
        mode: host.getMode?.(),
        cloudAuth,
        localEndpoint: turn.activeTurnEndpoint,
        fetchImpl: turn.fetchImpl,
        signal: turn.signal
      }).pipe(Effect.option)
    }

    const resultOpt =
      Option.isSome(smolscanAutoOpt) && smolscanAutoOpt.value.afterTokens < beforeTokens
        ? smolscanAutoOpt
        : yield* compactConversationWithDecision(
            turn.activeTurnEndpoint,
            turn.activeDecisionEndpoint,
            nonSystem,
            {
              focus: compactFocus,
              keepRecentCount: aggressive ? 1 : 2,
              decisionSettings: host.decisionSettings,
              store: host.decisionStore,
              signal: turn.signal,
              fetchImpl: turn.fetchImpl
            }
          ).pipe(Effect.option)

    let nextMessages: Array<ChatMessage> | undefined
    let summaryText = ""
    let afterTokens = beforeTokens

    if (Option.isSome(resultOpt) && resultOpt.value.afterTokens < beforeTokens) {
      nextMessages = [...resultOpt.value.compactedMessages]
      summaryText = resultOpt.value.summary
      afterTokens = resultOpt.value.afterTokens
    } else {
      const baseOpt = yield* compactConversationHistory(turn.activeTurnEndpoint, nonSystem, {
        focus: turn.userPrompt.slice(0, 400),
        signal: turn.signal,
        fetchImpl: turn.fetchImpl
      }).pipe(Effect.option)
      if (Option.isSome(baseOpt) && baseOpt.value.afterTokens < beforeTokens) {
        nextMessages = repairToolPairInvariants(baseOpt.value.compactedMessages)
        summaryText = baseOpt.value.summary
        afterTokens = estimateHistoryTokens(nextMessages)
      } else if (aggressive && nonSystem.length > 1) {
        const tail = repairToolPairInvariants(nonSystem.slice(-1))
        const headDigest = nonSystem
          .slice(0, -1)
          .map((m) => `- [${m.role}] ${m.content.replace(/\s+/g, " ").slice(0, 120)}`)
          .slice(-12)
          .join("\n")
        const fallbackCompacted: Array<ChatMessage> = [
          {
            role: "user",
            content: `<compacted_context>\nEmergency overflow compaction:\n${headDigest}\n</compacted_context>`
          },
          ...tail
        ]
        const fallbackTokens = estimateHistoryTokens(fallbackCompacted)
        if (fallbackTokens < beforeTokens) {
          nextMessages = fallbackCompacted
          summaryText = "Emergency overflow compaction (trimmed older turns)."
          afterTokens = fallbackTokens
        }
      }
    }

    if (!nextMessages || afterTokens >= beforeTokens) {
      host.setConsecutiveCompactionFailures(host.getConsecutiveCompactionFailures() + 1)
      return { compacted: false }
    }

    // Guarantee >= 15% savings floor when trimmable historical tool outputs remain
    const minAutoSavings = Math.min(
      Math.floor(0.5 * beforeTokens),
      Math.max(2_000, Math.floor(0.15 * beforeTokens))
    )
    if (
      beforeTokens - afterTokens < minAutoSavings &&
      hasTrimmableHistoricalToolOutputs(nonSystem)
    ) {
      const configuredWin =
        host.contextWindowTokensOverride ?? resolveModelContextWindowTokens(turn.activeTurnEndpoint)
      const learnedWin = host.getLearnedContextWindowTokens()
      const effWin = learnedWin !== undefined ? Math.min(configuredWin, learnedWin) : configuredWin
      const shaken = planProgressiveShakeCompaction(
        systemMsg ? [systemMsg, ...nonSystem] : nonSystem,
        {
        targetTokens: Math.min(Math.floor(0.45 * effWin), Math.floor(0.55 * beforeTokens)),
        keepRecentRounds: aggressive ? 1 : 2,
        protectActiveUserPrompt: true,
        activeUserPrompt: turn.userPrompt,
        contextNotesBlock: host.getContextNotesStore?.()?.formatBlock(),
        activeWorktree: host.getActiveWorktreePath?.()
      })
      if (shaken.compacted && shaken.compactedMessages.length > 0) {
        const shakenHistTokens = estimateHistoryTokens(shaken.compactedMessages)
        if (shakenHistTokens < afterTokens) {
          nextMessages = [...shaken.compactedMessages]
          afterTokens = shakenHistTokens
          summaryText = `Deterministic shake auto-compaction: ~${beforeTokens} → ~${shakenHistTokens} tok.`
        }
      }
    }

    nextMessages = stripStaleContextNotesMessages(host, nextMessages)
    const restoredAuto = buildPostCompactionMessages(host, "auto", nextMessages)
    if (restoredAuto.length > 0) {
      const withRestored = [...nextMessages, ...restoredAuto]
      const withRestoredTokens = estimateHistoryTokens(withRestored)
      if (withRestoredTokens < beforeTokens) {
        nextMessages = withRestored
        afterTokens = withRestoredTokens
      } else {
        const lightRestored = buildPostCompactionMessages(host, "reactive", nextMessages, {
          overflowAttempt: 2
        })
        if (
          lightRestored.length > 0 &&
          estimateHistoryTokens([...nextMessages, ...lightRestored]) < beforeTokens
        ) {
          nextMessages = [...nextMessages, ...lightRestored]
          afterTokens = estimateHistoryTokens(nextMessages)
        }
      }
    }

    yield* commitCompactedTurnMessages(host, turn, {
      systemMsg,
      nextMessages,
      beforeMessages: nonSystem.length,
      beforeTokens,
      afterTokens,
      summary: summaryText,
      hookKind: kind,
      transcriptTrigger: "auto",
      trackRapidCompaction: true,
      clearSpeculative: true,
      updateLastCompactedTurn: true
    })

    const notice = ChatTurnEvent.cases.SystemOneNotice.make({
      component: kind,
      summary: `Auto-compacted context: ${nonSystem.length} → ${nextMessages.length} msgs (~${beforeTokens} → ~${afterTokens} tok)`,
      latencyMs: 0,
      fallback: false
    })
    return { compacted: true, notice }
  })
}

export function runMidTurnCompaction(
  host: CompactionHostState,
  turn: TurnCompactionMutableState,
  input: {
    readonly reportedBeforeTokens: number
    readonly keepRecentRounds: number
    readonly editCountsByFile: Readonly<Record<string, number>>
  }
): Effect.Effect<CompactionStepResult> {
  return Effect.gen(function* () {
    const { systemMsg, nonSystem } = splitOptionalLeadingSystemMessage(turn.turnMessages)
    if (nonSystem.length <= 2) {
      return { compacted: false }
    }
    const learnedWindow = host.getLearnedContextWindowTokens()
    const midTurnContextBudget = resolveMidTurnContextBudgetTokens(turn.activeTurnEndpoint, {
      contextWindowOverride: host.contextWindowTokensOverride,
      learnedContextWindow: learnedWindow,
      softBudgetOverride: host.midTurnCompactionOptions.softBudgetTokens
    })
    const notesStore = host.getContextNotesStore?.()
    notesStore?.syncTodos(
      host.todoStore.list().map((t) => ({
        id: t.id,
        content: t.content,
        status: t.status
      }))
    )
    const activeWorktreePath = host.getActiveWorktreePath?.()
    const contextNotesBlock = notesStore?.formatBlock({
      extraFacts: {
        ...(activeWorktreePath !== undefined ? { activeWorktreePath } : {})
      }
    })
    const candidate = compactMidTurnMessages(turn.turnMessages, {
      keepRecentRounds: input.keepRecentRounds,
      editCountsByFile: input.editCountsByFile,
      reportedBeforeTokens: input.reportedBeforeTokens,
      activeUserPrompt: turn.userPrompt,
      budgetTokens: midTurnContextBudget,
      targetTokens: Math.floor(0.45 * midTurnContextBudget),
      contextNotesBlock,
      activeWorktree: activeWorktreePath
    })
    if (!candidate.compacted) {
      return { compacted: false }
    }
    const beforeNonSystemCount = nonSystem.length
    const preCompactHook = yield* host.hooks.emitPreCompact(
      {
        turnId: turn.turnId,
        kind: "auto_compact",
        beforeMessages: beforeNonSystemCount,
        beforeTokens: candidate.beforeTokens,
        focus: turn.userPrompt.slice(0, 400)
      },
      {
        endpoint: turn.activeTurnEndpoint,
        fetchImpl: turn.fetchImpl,
        signal: turn.signal
      }
    )
    if (preCompactHook.composed.decision === "deny" || !preCompactHook.composed.continue) {
      return { compacted: false }
    }

    const restoredMidTurn = buildPostCompactionMessages(host, "auto", candidate.compactedMessages, {
      skipFileReads: true
    })
    const nextMidTurnMessages: ReadonlyArray<ChatMessage> =
      restoredMidTurn.length > 0
        ? [...candidate.compactedMessages, ...restoredMidTurn]
        : candidate.compactedMessages
    const finalAfterTokens =
      restoredMidTurn.length > 0
        ? estimateTurnPromptTokensConservative(
            systemMsg ? [systemMsg, ...nextMidTurnMessages] : nextMidTurnMessages
          )
        : candidate.afterTokens
    const noticeSummary = formatMidTurnCompactionNoticeSummary({
      beforeTokens: candidate.beforeTokens,
      afterTokens: finalAfterTokens,
      archivedToolOutputs: candidate.archivedToolOutputs
    })

    yield* commitCompactedTurnMessages(host, turn, {
      systemMsg,
      nextMessages: nextMidTurnMessages,
      beforeMessages: beforeNonSystemCount,
      beforeTokens: candidate.beforeTokens,
      afterTokens: finalAfterTokens,
      summary: noticeSummary,
      hookKind: "auto_compact",
      transcriptTrigger: "auto",
      trackRapidCompaction: false,
      clearSpeculative: true,
      updateLastCompactedTurn: false,
      preserveInspectionDedupe: true
    })

    const notice = ChatTurnEvent.cases.SystemOneNotice.make({
      component: "mid_turn_compact",
      summary: noticeSummary,
      latencyMs: 0,
      fallback: false
    })
    return { compacted: true, notice }
  })
}

export function runSpeculativeCutover(
  host: CompactionHostState,
  turn: TurnCompactionMutableState,
  specOutcome: SpeculativeCutoverOutcome
): Effect.Effect<CompactionStepResult> {
  return Effect.gen(function* () {
    const { systemMsg, nonSystem } = splitOptionalLeadingSystemMessage(turn.turnMessages)
    if (nonSystem.length === 0) {
      return { compacted: false }
    }
    const preCompactHook = yield* host.hooks.emitPreCompact(
      {
        turnId: turn.turnId,
        kind: "auto_compact",
        beforeMessages: specOutcome.beforeMessages,
        beforeTokens: specOutcome.beforeTokens,
        focus: turn.userPrompt.slice(0, 400)
      },
      {
        endpoint: turn.activeTurnEndpoint,
        fetchImpl: turn.fetchImpl,
        signal: turn.signal
      }
    )
    if (preCompactHook.composed.decision === "deny" || !preCompactHook.composed.continue) {
      return { compacted: false }
    }

    const restoredSpec = buildPostCompactionMessages(host, "auto", specOutcome.messages)
    const nextSpecMessages: ReadonlyArray<ChatMessage> =
      restoredSpec.length > 0 ? [...specOutcome.messages, ...restoredSpec] : specOutcome.messages
    const afterSpecTokens =
      restoredSpec.length > 0 ? estimateHistoryTokens(nextSpecMessages) : specOutcome.afterTokens

    yield* commitCompactedTurnMessages(host, turn, {
      systemMsg,
      nextMessages: nextSpecMessages,
      beforeMessages: specOutcome.beforeMessages,
      beforeTokens: specOutcome.beforeTokens,
      afterTokens: afterSpecTokens,
      summary: specOutcome.summary,
      hookKind: "auto_compact",
      transcriptTrigger: "auto",
      trackRapidCompaction: true,
      clearSpeculative: false,
      updateLastCompactedTurn: true
    })
    host.speculativeCompaction.recordCompactionCommitted(
      host.workspaceSessionId,
      nextSpecMessages.length,
      afterSpecTokens
    )

    const notice = ChatTurnEvent.cases.SystemOneNotice.make({
      component: "auto_compact",
      summary: `Speculative compaction cutover: ${specOutcome.beforeMessages} → ${nextSpecMessages.length} msgs (~${specOutcome.beforeTokens} → ~${afterSpecTokens} tok, saved ~${Math.round(specOutcome.timeSavedMs)}ms)`,
      latencyMs: specOutcome.cutoverDurationMs,
      fallback: false
    })
    return { compacted: true, notice }
  })
}

export function evaluateRoundCompactionPlan(
  host: CompactionHostState,
  input: {
    readonly round: number
    readonly userPrompt?: string | undefined
    readonly activeTurnEndpoint: ChatEndpoint
    readonly turnMessages: ReadonlyArray<ChatMessage>
    readonly wireToolCount: number
    readonly lastReportedPromptTokens: number | undefined
    readonly charsAtLastUsageReport: number
    readonly lastMidTurnCompactRound: number
    readonly midTurnCompactsThisTurn: number
    readonly autoCompactsThisTurn: number
    readonly fetchImpl?: typeof fetch | undefined
    readonly signal?: AbortSignal | undefined
  }
): RoundCompactionPlan {
  const configuredContextWindow =
    host.contextWindowTokensOverride ?? resolveModelContextWindowTokens(input.activeTurnEndpoint)
  const learnedWindow = host.getLearnedContextWindowTokens()
  const contextWindow =
    learnedWindow !== undefined
      ? Math.min(configuredContextWindow, learnedWindow)
      : configuredContextWindow
  const estimatedToolSchemaTokens = input.wireToolCount * 140
  const estimatedTurnTokens = estimateHistoryTokens(input.turnMessages) + estimatedToolSchemaTokens
  const currentTurnChars = estimateHistoryChars(input.turnMessages)
  const conservativeTurnTokens =
    estimateTurnPromptTokensConservative(input.turnMessages) + estimatedToolSchemaTokens
  const activeMidTurnPromptTokens =
    input.lastReportedPromptTokens !== undefined
      ? input.lastReportedPromptTokens +
        estimateConservativeTokensFromChars(Math.max(0, currentTurnChars - input.charsAtLastUsageReport))
      : conservativeTurnTokens
  const midTurnEnabled = host.midTurnCompactionOptions.enabled !== false
  const midTurnHighWaterRatio =
    host.midTurnCompactionOptions.highWaterRatio ?? MID_TURN_COMPACT_HIGH_WATER_RATIO
  const midTurnCooldownRounds = Math.max(
    1,
    Math.floor(host.midTurnCompactionOptions.cooldownRounds ?? MID_TURN_COMPACT_COOLDOWN_ROUNDS)
  )
  const midTurnContextBudget = resolveMidTurnContextBudgetTokens(input.activeTurnEndpoint, {
    contextWindowOverride: host.contextWindowTokensOverride,
    learnedContextWindow: learnedWindow,
    softBudgetOverride: host.midTurnCompactionOptions.softBudgetTokens
  })
  const defaultKeepRecent =
    midTurnContextBudget <= 36_000
      ? Math.min(MID_TURN_COMPACT_KEEP_RECENT_ROUNDS, 3)
      : MID_TURN_COMPACT_KEEP_RECENT_ROUNDS
  const midTurnKeepRecentRounds = Math.max(
    1,
    Math.floor(host.midTurnCompactionOptions.keepRecentRounds ?? defaultKeepRecent)
  )
  const midTurnThreshold = Math.floor(midTurnContextBudget * midTurnHighWaterRatio)
  const midTurnCooldownReady = input.round - input.lastMidTurnCompactRound >= midTurnCooldownRounds
  const shouldAttemptMidTurnCompact =
    midTurnEnabled &&
    input.round > 0 &&
    midTurnCooldownReady &&
    input.midTurnCompactsThisTurn < 12 &&
    activeMidTurnPromptTokens >= midTurnThreshold &&
    input.turnMessages.length > 3
  const canProactivelyCompact =
    input.turnMessages.length > 3 &&
    (host.getHistory().length > 0 || input.turnMessages.length > 4) &&
    host.getConsecutiveCompactionFailures() < AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES &&
    host.getRapidCompactionCount() < AUTO_COMPACT_RAPID_REFILL_LIMIT &&
    input.autoCompactsThisTurn < 2
  const autoCompactThreshold = Math.floor(
    contextWindow *
      (host.speculativeCompaction.enabled
        ? host.speculativeCompaction.persistRatio
        : AUTO_COMPACT_THRESHOLD_RATIO)
  )
  const proactivePromptTokens =
    input.lastReportedPromptTokens !== undefined ? activeMidTurnPromptTokens : estimatedTurnTokens
  const midTurnRecentlyCompacted =
    midTurnEnabled && input.midTurnCompactsThisTurn > 0 && !midTurnCooldownReady
  const emergencyContextRatio = contextWindow > 0 ? proactivePromptTokens / contextWindow : 0
  let pendingSpeculativeCutover: SpeculativeCutoverOutcome | undefined
  if (
    !shouldAttemptMidTurnCompact &&
    (!midTurnRecentlyCompacted || emergencyContextRatio >= 0.95) &&
    host.speculativeCompaction.enabled &&
    input.turnMessages.length > 2
  ) {
    const { nonSystem } = splitOptionalLeadingSystemMessage(input.turnMessages)
    const specOutcome = host.speculativeCompaction.evaluateStep({
      sessionId: host.workspaceSessionId,
      historyMessages: nonSystem,
      estimatedPromptTokens: proactivePromptTokens,
      contextWindowTokens: contextWindow,
      cwd: host.getCwd(),
      pinnedUserGoal: host.goalStore.getGoal()?.objective ?? input.userPrompt,
      singleSlotLocal: isSingleSlotLocalEndpoint(input.activeTurnEndpoint),
      foregroundTurnActive: true,
      fileStateCache: host.fileStateCache,
      endpoint: input.activeTurnEndpoint,
      fetchImpl: input.fetchImpl,
      signal: input.signal
    })
    if (
      specOutcome.action === "committed_cutover" &&
      canProactivelyCompact &&
      specOutcome.afterTokens < specOutcome.beforeTokens &&
      nonSystem.length > 0
    ) {
      pendingSpeculativeCutover = specOutcome
    }
  }
  const shouldProactivelyCompact =
    pendingSpeculativeCutover === undefined &&
    canProactivelyCompact &&
    (!midTurnRecentlyCompacted || emergencyContextRatio >= 0.95) &&
    proactivePromptTokens >= autoCompactThreshold
  return {
    estimatedTurnTokens,
    activeMidTurnPromptTokens,
    midTurnKeepRecentRounds,
    shouldAttemptMidTurnCompact,
    shouldProactivelyCompact,
    pendingSpeculativeCutover
  }
}

function resolveEndpointWarmCacheTtlMs(
  endpoint: ChatEndpoint,
  configuredDefaultMs: number
): number {
  const headerEntries = Object.entries(endpoint.headers ?? {})
  for (const [key, val] of headerEntries) {
    const lowerKey = key.toLowerCase()
    const lowerVal = val.toLowerCase()
    if (
      (lowerKey.includes("cache") || lowerKey.includes("beta")) &&
      (lowerVal.includes("1h") || lowerVal.includes("3600") || lowerVal.includes("extended-cache-ttl"))
    ) {
      return CACHE_TTL_1H_MS
    }
  }
  return configuredDefaultMs
}

export function updatePostTurnSpeculativeCompaction(
  host: CompactionHostState,
  activeTurnEndpoint: ChatEndpoint,
  options: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly onPostTurnIdleArmed?: (() => void) | undefined
  } = {}
): void {
  const history = host.getHistory()
  if (!host.speculativeCompaction.enabled || history.length < 2) return
  const postTurnWindow =
    host.contextWindowTokensOverride ?? resolveModelContextWindowTokens(activeTurnEndpoint)
  const postTurnTokens = estimateHistoryTokens([
    { role: "system", content: host.getSystemPrompt() },
    ...history
  ])
  const postTurnRatio = postTurnWindow > 0 ? postTurnTokens / postTurnWindow : 0
  if (
    postTurnRatio >= host.speculativeCompaction.startRatio &&
    postTurnRatio < host.speculativeCompaction.persistRatio
  ) {
    const slotBusy = host.getSubagentRegistry?.()?.hasRunning?.() === true
    host.speculativeCompaction.evaluateStep({
      sessionId: host.workspaceSessionId,
      historyMessages: history,
      estimatedPromptTokens: postTurnTokens,
      contextWindowTokens: postTurnWindow,
      cwd: host.getCwd(),
      pinnedUserGoal: host.goalStore.getGoal()?.objective,
      singleSlotLocal: isSingleSlotLocalEndpoint(activeTurnEndpoint),
      foregroundTurnActive: slotBusy,
      fileStateCache: host.fileStateCache,
      endpoint: activeTurnEndpoint,
      fetchImpl: options.fetchImpl,
      runEffectPromise: host.runSessionEffectPromise
    })
  } else {
    host.speculativeCompaction.validatePrefixOrDiscard(host.workspaceSessionId, history)
  }

  const idleCompactor = host.speculativeCompaction.idleCompactor
  if (idleCompactor.enabled && postTurnTokens >= idleCompactor.minPromptTokens) {
    const snapshotHistory = [...history]
    const expectedDigest = computeCompactionPrefixDigest(snapshotHistory, snapshotHistory.length)
    const cacheTtlMs = resolveEndpointWarmCacheTtlMs(
      activeTurnEndpoint,
      idleCompactor.defaultCacheTtlMs
    )
    const armRes = idleCompactor.armAfterTurn({
      sessionId: host.workspaceSessionId,
      estimatedPromptTokens: postTurnTokens,
      cacheTtlMs,
      runWarmCompaction: async () => {
        const liveHistory = host.getHistory()
        if (
          liveHistory.length !== snapshotHistory.length ||
          computeCompactionPrefixDigest(liveHistory, liveHistory.length) !== expectedDigest
        ) {
          return
        }
        if (!host.runSessionEffectPromise) return
        const compactedOpt = await host.runSessionEffectPromise(
          compactConversationHistory(activeTurnEndpoint, snapshotHistory, {
            focus: host.goalStore.getGoal()?.objective,
            fetchImpl: options.fetchImpl
          }).pipe(Effect.option)
        )
        if (Option.isNone(compactedOpt)) return
        const compacted = compactedOpt.value
        if (compacted.afterTokens >= compacted.beforeTokens) return
        const latestHistory = host.getHistory()
        if (
          latestHistory.length !== snapshotHistory.length ||
          computeCompactionPrefixDigest(latestHistory, latestHistory.length) !== expectedDigest
        ) {
          return
        }
        applyManualCompaction(host, compacted, { trigger: "auto" })
      }
    })
    if (armRes.armed) {
      options.onPostTurnIdleArmed?.()
    }
  }
}

export function formatBashEscapeMessage(entry: {
  readonly command: string
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
  readonly timedOut?: boolean | undefined
}): ChatMessage {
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
  return { role: "user", content: blocks.join("\n") }
}

export function estimateSessionContextTokens(input: {
  readonly systemPrompt: string
  readonly history: ReadonlyArray<ChatMessage>
  readonly activeTurnMessages: ReadonlyArray<ChatMessage> | undefined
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

export function executeSessionRewind(input: {
  readonly options: {
    readonly selector?: RewindSelector | undefined
    readonly mode?: RewindMode | undefined
  }
  readonly turnSnapshots: TurnSnapshotStore
  readonly fileStateCache: FileStateCache
  readonly cwd: string
  readonly history: ReadonlyArray<ChatMessage>
  readonly turns: number
  readonly transcript: SessionTranscriptWriter | undefined
  readonly setHistory: (next: Array<ChatMessage>) => void
  readonly setTurns: (next: number) => void
  readonly resetObservedAndWorkspaceContext: () => void
  readonly clearDiagnosticCache: () => void
}): TurnRewindResult {
  const mode: RewindMode = input.options.mode ?? "both"
  const selector: RewindSelector = input.options.selector ?? { kind: "steps", steps: 1 }
  const result = input.turnSnapshots.rewind({
    selector,
    mode,
    fileStateCache: input.fileStateCache,
    cwd: input.cwd
  })
  if (result.rewoundTurns > 0) {
    let nextTurns = input.turns
    if (mode === "both" || mode === "conversation-only") {
      if (result.targetHistorySnapshot !== undefined) {
        input.setHistory([...result.targetHistorySnapshot])
      } else if (result.targetHistoryLength !== undefined) {
        input.setHistory(
          input.history.slice(0, Math.max(0, Math.min(input.history.length, result.targetHistoryLength)))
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

export function prepareLoadedSessionRestore(loaded: LoadedSession): {
  readonly history: Array<ChatMessage>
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

function formatTokenCountShort(tokens: number): string {
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`
  return `${tokens}`
}

export function resolveEffectiveEndpointContextWindow(
  endpoint: ChatEndpoint,
  contextWindowOverride?: number
): number {
  const base =
    contextWindowOverride !== undefined &&
    Number.isFinite(contextWindowOverride) &&
    contextWindowOverride >= 400
      ? Math.floor(contextWindowOverride)
      : resolveModelContextWindowTokens(endpoint)
  const psionicInfo = getCachedPsionicServerInfo(endpoint.baseUrl)?.info
  const psionicCtx = psionicInfo?.capacities?.max_ctx ?? psionicInfo?.max_ctx
  const genericCtx = getCachedEndpointServerInfo(endpoint.baseUrl)?.contextLimit
  let resolved = base
  if (psionicCtx !== undefined && Number.isFinite(psionicCtx) && psionicCtx >= 2_048) {
    resolved = Math.min(resolved, Math.floor(psionicCtx))
  }
  if (genericCtx !== undefined && Number.isFinite(genericCtx) && genericCtx >= 2_048) {
    resolved = Math.min(resolved, Math.floor(genericCtx))
  }
  return resolved
}

/**
 * Proactive model-switch context budget recalibration (`OMP-02` / `#14885` §3):
 * When switching mid-session to a smaller-context model (e.g. `google/gemini-4-neon` ->
 * `local/pq4a`) and current history exceeds `0.70 * nextContextWindow`, runs deterministic
 * `shake` targeting `0.45 * nextContextWindow` before dispatching the next request.
 */
export function recalibrateSessionHistoryForEndpointSwitch(
  host: CompactionHostState,
  nextEndpoint: ChatEndpoint
): ModelSwitchRecalibrationResult {
  const history = host.getHistory()
  const contextWindowTokens = resolveEffectiveEndpointContextWindow(
    nextEndpoint,
    host.contextWindowTokensOverride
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
  const triggerThreshold = Math.floor(0.7 * contextWindowTokens)
  if (historyBeforeTokens <= triggerThreshold) {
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
    host.todoStore.list().map((t) => ({
      id: t.id,
      content: t.content,
      status: t.status
    }))
  )
  const activeWorktreePath = host.getActiveWorktreePath?.()
  const contextNotesBlock = notesStore?.formatBlock({
    requireDurableFacts: true,
    extraFacts: {
      ...(activeWorktreePath !== undefined ? { activeWorktreePath } : {})
    }
  })

  const shaken = planProgressiveShakeCompaction(history, {
    targetTokens,
    budgetTokens: contextWindowTokens,
    keepRecentRounds: contextWindowTokens <= 36_000 ? 2 : 3,
    protectActiveUserPrompt: true,
    preferInPlaceStages: true,
    contextNotesBlock,
    activeWorktree: activeWorktreePath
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
  const withRestoredTokens = estimateTurnPromptTokensConservative(withRestored)
  const nextHistory: Array<ChatMessage> =
    withRestoredTokens <= targetTokens ? withRestored : [...shaken.compactedMessages]
  const finalAfterTokens = estimateTurnPromptTokensConservative(nextHistory)

  host.setHistory(nextHistory)
  host.resetObservedContext()
  host.microCompactState.clear()
  host.speculativeCompaction.clearSession(host.workspaceSessionId)
  const notice = `Recalibrated context for ${nextEndpoint.model}: ${formatTokenCountShort(historyBeforeTokens)} → ${formatTokenCountShort(finalAfterTokens)} tok`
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

export interface SessionCompactionTarget {
  getCwd(): string
  getEndpoint(): ChatEndpoint
  getCloudAuth(): OpenAgentsStoredAuth | undefined
  getMode?(): ExecutionMode
  getResolvedSystemPrompt(): string
  getFileStateCache(): FileStateCache
  getTodoStore(): TodoStore
  getGoalStore(): GoalStore
  getMicroCompactState(): MicroCompactState
  getSpeculativeCompactionController(): PsionicSpeculativeCompactionController
  getDecisionSettings(): DecisionGateSettings
  getContextNotesStore?(): ContextNotesStore | undefined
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

export function buildSessionCompactionHost(
  session: SessionCompactionTarget,
  priv: Omit<CompactionHostState, PublicCompactionHostKeys>
): CompactionHostState {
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
