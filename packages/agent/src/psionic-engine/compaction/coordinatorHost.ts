import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { canonicalizeToolCallInput } from "../../harness/loopBreaker.ts"
import type { DecisionEndpoint } from "../../providers/systemOneDecision.ts"
import { repairToolPairInvariants } from "./boundaries.ts"
import type { MicroCompactState } from "./microCompact.ts"
import { compactConversationWithDecision } from "./overflowAndDecision.ts"
import {
  buildPostCompactionRestorationMessages,
  collectRecentFilesForRestoration,
  type FileStateCacheValuesLike,
  type PostCompactionBackgroundTaskEntry,
  type PostCompactionInvokedSkill,
  type PostCompactionMcpInstruction,
  type PostCompactionMode,
  type PostCompactionSubagentEntry,
  type PostCompactionTodoItem
} from "./restoration.ts"
import { planProgressiveShakeCompaction } from "./shake.ts"
import { replaceContextNotesBlocks } from "./sharedHelpers.ts"
import {
  SMOLSCAN_AUTO_MIN_TOKENS,
  SMOLSCAN_AUTO_MIN_TURNS,
  SMOLSCAN_LEDGER_OPEN_TAG,
  parseCompactCommandArgs,
  partitionHistoryIntoSmolscanCells,
  runSmolscanCompaction,
  type CompactionDriverMode,
  type SmolscanMarkCaller
} from "./smolscan.ts"
import type {
  PsionicSpeculativeCompactionController,
  PsionicSpeculativeOutcome,
  TrackedFileStateCacheLike
} from "./speculative.ts"
import {
  CONTEXT_NOTES_OPEN_TAG,
  EMPTY_COMPACTION_RUNTIME_BINDINGS,
  MICROCOMPACT_OPEN_TAG,
  estimateHistoryTokens,
  resolveModelContextWindowTokens,
  type CompactionDecisionSettingsLike,
  type CompactionDecisionStoreLike,
  type CompactionEndpointLike,
  type CompactionMessageLike,
  type CompactionResult,
  type CompactionRuntimeBindings,
  type DecisionCompactionResult,
  type MidTurnCompactionOptions
} from "./types.ts"
export type CompactionTriggerLike = "manual" | "auto" | "reactive"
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
export interface CompactionContextNotesStoreLike {
  renderText(): string
  hasDurableFacts(): boolean
  persistIfChanged(): void
  syncTodos(
    todos: ReadonlyArray<{
      readonly id: string
      readonly content: string
      readonly status: "pending" | "in_progress" | "completed" | "cancelled"
    }>
  ): void
  formatBlock(opts?: {
    readonly requireDurableFacts?: boolean | undefined
    readonly extraFacts?: { readonly activeWorktreePath?: string | undefined } | undefined
  }): string | undefined
}
export interface CompactionTranscriptWriterLike {
  readonly filePath?: string | undefined
  recordCompaction?(entry: {
    readonly beforeMessages: number
    readonly afterMessages: number
    readonly beforeTokens: number
    readonly afterTokens: number
    readonly summary: string
    readonly trigger: CompactionTriggerLike
    readonly afterTurn: number
  }): void
  recordRewind?(entry: {
    readonly targetTurn: number
    readonly targetUuid: string | null
    readonly mode: "both" | "conversation-only" | "code-only"
    readonly rewoundTurns: number
    readonly restoredFiles: number
    readonly removedFiles: number
  }): void
}
export interface CompactionMcpManagerLike {
  listServers(): ReadonlyArray<{
    readonly status: string
    readonly instructions?: string | undefined
    readonly spec: { readonly name: string }
  }>
}
export interface CompactionHooksBridgeLike {
  emitPreCompact(
    event: {
      readonly turnId?: string | undefined
      readonly kind: "manual" | "auto_compact" | "reactive_compact"
      readonly beforeMessages: number
      readonly beforeTokens: number
      readonly focus?: string | undefined
    },
    overrides?: {
      readonly endpoint?: any
      readonly fetchImpl?: typeof fetch | undefined
      readonly signal?: AbortSignal | undefined
    }
  ): Effect.Effect<{
    readonly composed: {
      readonly decision?: string | undefined
      readonly continue: boolean
      readonly reason?: string | undefined
      readonly additionalContext?: string | undefined
    }
  }>
  emitPostCompact(
    event: {
      readonly turnId?: string | undefined
      readonly kind: "manual" | "auto_compact" | "reactive_compact"
      readonly beforeMessages: number
      readonly afterMessages: number
      readonly beforeTokens: number
      readonly afterTokens: number
      readonly summary: string
    },
    overrides?: {
      readonly endpoint?: any
      readonly fetchImpl?: typeof fetch | undefined
      readonly signal?: AbortSignal | undefined
    }
  ): Effect.Effect<unknown>
}
export interface CompactionHostState<
  TMessage extends CompactionMessageLike = any,
  TEndpoint extends CompactionEndpointLike = any,
  TCloudAuth = any,
  TFileCache extends FileStateCacheValuesLike & TrackedFileStateCacheLike = any,
  TTodoStore extends { list(): ReadonlyArray<PostCompactionTodoItem> } = {
    list(): ReadonlyArray<PostCompactionTodoItem>
  },
  TGoalStore extends { getGoal(): { readonly objective: string } | undefined } = {
    getGoal(): { readonly objective: string } | undefined
  }
> {
  readonly workspaceSessionId: string
  readonly getCwd: () => string
  readonly getEndpoint: () => TEndpoint
  readonly getCloudAuth: () => TCloudAuth | undefined
  readonly getMode?: (() => string) | undefined
  readonly getSystemPrompt: () => string
  readonly getHistory: () => Array<TMessage>
  readonly setHistory: (next: Array<TMessage>) => void
  readonly getTurns: () => number
  readonly getTranscript: () => CompactionTranscriptWriterLike | undefined
  readonly getMcpManager: () => CompactionMcpManagerLike | undefined
  readonly getSubagentRegistry?: (() => CompactionSubagentRegistryLike | undefined) | undefined
  readonly getTaskRuntime?: (() => CompactionTaskRuntimeLike | undefined) | undefined
  readonly getContextNotesStore?: (() => CompactionContextNotesStoreLike | undefined) | undefined
  readonly getActiveWorktreePath?: (() => string | undefined) | undefined
  readonly fileStateCache: TFileCache
  readonly todoStore: TTodoStore
  readonly goalStore: TGoalStore
  readonly invokedSkills: ReadonlyMap<string, PostCompactionInvokedSkill>
  readonly microCompactState: MicroCompactState
  readonly speculativeCompaction: PsionicSpeculativeCompactionController
  readonly midTurnCompactionOptions: MidTurnCompactionOptions
  readonly contextWindowTokensOverride: number | undefined
  readonly getLearnedContextWindowTokens: () => number | undefined
  readonly setLearnedContextWindowTokens: (value: number | undefined) => void
  readonly getConsecutiveCompactionFailures: () => number
  readonly setConsecutiveCompactionFailures: (
    value: number | undefined extends never ? number : number
  ) => void
  readonly getRapidCompactionCount: () => number
  readonly setRapidCompactionCount: (value: number) => void
  readonly getLastCompactedAtTurn: () => number
  readonly setLastCompactedAtTurn: (value: number) => void
  readonly resetObservedContext: () => void
  readonly resetSkillCatalogOnCompaction?: (() => void) | undefined
  readonly decisionSettings: CompactionDecisionSettingsLike
  readonly decisionStore: CompactionDecisionStoreLike
  readonly hooks: CompactionHooksBridgeLike
  readonly bindings?: CompactionRuntimeBindings | undefined
  readonly forkBackgroundEffect?: ((label: string, eff: Effect.Effect<void>) => void) | undefined
}
export interface TurnCompactionMutableState<
  TMessage extends CompactionMessageLike = any,
  TEndpoint extends CompactionEndpointLike = any
> {
  readonly turnId: string
  readonly userPrompt: string
  readonly activeTurnEndpoint: TEndpoint
  readonly activeDecisionEndpoint: DecisionEndpoint | undefined
  readonly turnMessages: Array<TMessage>
  readonly newHistoryEntries: Array<TMessage>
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
export type SpeculativeCutoverOutcome<TMessage extends CompactionMessageLike = any> = Extract<
  PsionicSpeculativeOutcome<TMessage>,
  { readonly action: "committed_cutover" }
>
export interface RoundCompactionPlan<TMessage extends CompactionMessageLike = any> {
  readonly estimatedTurnTokens: number
  readonly activeMidTurnPromptTokens: number
  readonly midTurnKeepRecentRounds: number
  readonly shouldAttemptMidTurnCompact: boolean
  readonly shouldProactivelyCompact: boolean
  readonly pendingSpeculativeCutover: SpeculativeCutoverOutcome<TMessage> | undefined
}
export interface CompactionStepResult<TNotice = any> {
  readonly compacted: boolean
  readonly notice?: TNotice | undefined
}
const INSPECTION_DEDUPE_KEY_PREFIXES = [
  "read:",
  "read_image:",
  "read_pdf:",
  "glob:",
  "grep:",
  "list:",
  "lsp:",
  "notebook_read:"
] as const
function canonicalizeRawArgs(toolName: string, raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "{}"
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return canonicalizeToolCallInput(toolName, parsed)
    }
  } catch {}
  return trimmed
}
function parseUnfilteredGrepQuery(raw: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(raw.trim() || "{}")
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined
    const rec = parsed as Record<string, unknown>
    const rawQ =
      typeof rec["pattern"] === "string"
        ? rec["pattern"]
        : typeof rec["query"] === "string"
          ? rec["query"]
          : ""
    const q = rawQ.trim().toLowerCase()
    if (!q) return undefined
    const filter =
      typeof rec["include"] === "string"
        ? rec["include"]
        : typeof rec["glob"] === "string"
          ? rec["glob"]
          : ""
    const sub = typeof rec["path"] === "string" ? rec["path"].trim() : ""
    if (
      filter.trim().length > 0 ||
      (sub.length > 0 && sub !== ".") ||
      rec["case_sensitive"] === true
    )
      return undefined
    return q
  } catch {
    return undefined
  }
}
export function pruneEvictedInspectionDedupeState(
  nextMessages: ReadonlyArray<CompactionMessageLike>,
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
          retainedDedupeKeys.add(`${tc.name}:${canonicalizeRawArgs(tc.name, tc.arguments)}`)
          if (tc.name === "grep") {
            const q = parseUnfilteredGrepQuery(tc.arguments)
            if (q) retainedUnfilteredGrepQueries.add(q)
          }
        }
      }
    }
  }
  for (const key of [...state.executedCalls])
    if (!retainedDedupeKeys.has(key)) state.executedCalls.delete(key)
  for (const query of [...state.exhaustiveUnfilteredGreps.keys()]) {
    if (!retainedUnfilteredGrepQueries.has(query)) state.exhaustiveUnfilteredGreps.delete(query)
  }
  if (state.repeatedToolCalls) {
    for (const [key, entry] of [...state.repeatedToolCalls.entries()]) {
      if (
        INSPECTION_DEDUPE_KEY_PREFIXES.some((p) => key.startsWith(p)) &&
        !retainedDedupeKeys.has(key) &&
        entry.count >= 2
      ) {
        state.repeatedToolCalls.set(key, { ...entry, count: 1 })
      }
    }
  }
}
function formatInvokedSkillsBlockForCompaction(
  invoked: ReadonlyArray<PostCompactionInvokedSkill>,
  maxTotalChars = 24_000
): string {
  if (invoked.length === 0) return ""
  const blocks: Array<string> = []
  let total = 0
  const perSkillBudget = Math.max(1_000, Math.floor(maxTotalChars / Math.max(1, invoked.length)))
  for (const item of invoked) {
    const clipped =
      item.content.length > perSkillBudget
        ? `${item.content.slice(0, perSkillBudget)}\n…[trimmed for compaction survival]`
        : item.content
    const matchedAttr = item.matchedPath ? ` matched_path="${item.matchedPath}"` : ""
    const block = `<skill name="${item.name}" path="${item.skillPath}" source="${item.source}"${matchedAttr}>\n${clipped}\n</skill>`
    if (blocks.length > 0 && total + block.length > maxTotalChars) break
    blocks.push(block)
    total += block.length
  }
  return blocks.length === 0 ? "" : `<invoked_skills>\n${blocks.join("\n")}\n</invoked_skills>`
}
export function buildPostCompactionMessages<TMessage extends CompactionMessageLike = any>(
  host: CompactionHostState<TMessage>,
  mode: PostCompactionMode,
  existingMessages: ReadonlyArray<TMessage> = [],
  options: {
    readonly overflowAttempt?: number | undefined
    readonly skipFileReads?: boolean | undefined
  } = {}
): ReadonlyArray<TMessage> {
  const overflowAttempt = options.overflowAttempt ?? 1
  const recentFiles =
    options.skipFileReads === true
      ? []
      : collectRecentFilesForRestoration(host.fileStateCache, { cwd: host.getCwd() })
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
      const status: PostCompactionSubagentEntry["status"] =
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
        status,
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
      ? formatInvokedSkillsBlockForCompaction([...host.invokedSkills.values()])
      : undefined
  const mcpInstructions: Array<PostCompactionMcpInstruction> = []
  const mcpManager = host.getMcpManager()
  if (mcpManager) {
    for (const srv of mcpManager.listServers()) {
      if (srv.status === "connected" && srv.instructions && srv.instructions.trim().length > 0) {
        mcpInstructions.push({ serverName: srv.spec.name, instructions: srv.instructions })
      }
    }
  }
  const configuredWindow =
    host.contextWindowTokensOverride ?? resolveModelContextWindowTokens(host.getEndpoint())
  const learnedWindow = host.getLearnedContextWindowTokens()
  const effectiveWindow =
    learnedWindow !== undefined ? Math.min(configuredWindow, learnedWindow) : configuredWindow
  const windowBudget =
    effectiveWindow <= 36_000
      ? { maxFiles: 2, maxTotalChars: 8_000, maxPerFileChars: 3_500 }
      : effectiveWindow <= 72_000
        ? { maxFiles: 3, maxTotalChars: 16_000, maxPerFileChars: 6_000 }
        : {}
  const notesStore = host.getContextNotesStore?.()
  notesStore?.syncTodos(todos.map((t) => ({ id: t.id, content: t.content, status: t.status })))
  const activeWorktreePath = host.getActiveWorktreePath?.()
  const contextNotesBlock = notesStore?.formatBlock({
    requireDurableFacts: true,
    extraFacts: { ...(activeWorktreePath !== undefined ? { activeWorktreePath } : {}) }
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
export function stripStaleContextNotesMessages<TMessage extends CompactionMessageLike>(
  host: CompactionHostState<TMessage>,
  messages: ReadonlyArray<TMessage>
): Array<TMessage> {
  const store = host.getContextNotesStore?.()
  if (!store || store.renderText().length === 0) return [...messages]
  return messages
    .map((m) =>
      m.role !== "tool" && m.content.includes(CONTEXT_NOTES_OPEN_TAG)
        ? ({ ...m, content: replaceContextNotesBlocks(m.content) } as TMessage)
        : m
    )
    .filter((m) => m.role === "tool" || m.content.length > 0 || (m.toolCalls?.length ?? 0) > 0)
}
export function applyManualCompaction<TMessage extends CompactionMessageLike = any>(
  host: CompactionHostState<TMessage>,
  result: CompactionResult<TMessage>,
  options: { readonly trigger?: CompactionTriggerLike | undefined } = {}
): void {
  const trigger: CompactionTriggerLike = options.trigger ?? "manual"
  const baseCompacted = stripStaleContextNotesMessages(host, result.compactedMessages)
  const isSmolscan = baseCompacted[0]?.content.startsWith(SMOLSCAN_LEDGER_OPEN_TAG) === true
  const restored = buildPostCompactionMessages(
    host,
    trigger,
    baseCompacted,
    isSmolscan ? { skipFileReads: true } : {}
  )
  const nextHistory: Array<TMessage> =
    isSmolscan && baseCompacted.length >= 1
      ? [baseCompacted[0]!, ...restored, ...baseCompacted.slice(1)]
      : [...baseCompacted, ...restored]
  host.setHistory(nextHistory)
  host.resetObservedContext()
  host.resetSkillCatalogOnCompaction?.()
  host.microCompactState.clear()
  host.speculativeCompaction.clearSession(host.workspaceSessionId)
  if (host.getContextNotesStore?.()?.hasDurableFacts())
    host.getContextNotesStore?.()?.persistIfChanged()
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
export interface ManualCompactionOptions<TMessage extends CompactionMessageLike = any> {
  readonly driver?: CompactionDriverMode | undefined
  readonly targetTokens?: number | undefined
  readonly smolscanCaller?: SmolscanMarkCaller<TMessage> | undefined
  readonly forceLocalAuxiliaryCall?: boolean | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly bindings?: CompactionRuntimeBindings | undefined
}
export function defaultResolveSpillDir(sessionId: string): string {
  const safeId = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96) || "default"
  return path.join(os.homedir(), ".openagents", "psionic-code", "tool-results", safeId)
}
export function compactHistoryWithDecision<TMessage extends CompactionMessageLike = any>(
  host: CompactionHostState<TMessage>,
  focus?: string,
  options: ManualCompactionOptions<TMessage> = {}
): Effect.Effect<DecisionCompactionResult<TMessage>> {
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
    const hookOverrides = { fetchImpl: options.fetchImpl, signal: options.signal }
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
      return {
        beforeMessages,
        afterMessages: beforeMessages,
        beforeTokens,
        afterTokens: beforeTokens,
        summary: preCompactHook.composed.reason ?? "Compaction blocked by PreCompact hook.",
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
    const bindings = options.bindings ?? host.bindings ?? EMPTY_COMPACTION_RUNTIME_BINDINGS
    const cloudAuth = host.getCloudAuth()
    const configuredWindow =
      host.contextWindowTokensOverride ?? resolveModelContextWindowTokens(host.getEndpoint())
    const learnedWindow = host.getLearnedContextWindowTokens()
    const effectiveWindow =
      learnedWindow !== undefined ? Math.min(configuredWindow, learnedWindow) : configuredWindow
    let result: DecisionCompactionResult<TMessage>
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
        const shaken = planProgressiveShakeCompaction(history, {
          targetTokens:
            options.targetTokens ??
            Math.min(
              Math.floor(0.4 * effectiveWindow),
              Math.max(256, Math.floor(0.45 * beforeTokens))
            ),
          keepRecentRounds: 2,
          protectActiveUserPrompt: true,
          activeUserPrompt: effectiveFocus,
          bindings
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
      const canCloudSmolscan =
        bindings.canUseCloudSmolscan?.({ mode: host.getMode?.(), cloudAuth }) === true
      const shouldUseSmolscan =
        resolvedDriver === "smolscan" ||
        (resolvedDriver === "auto" &&
          beforeTokens >= SMOLSCAN_AUTO_MIN_TOKENS &&
          (options.smolscanCaller !== undefined || canCloudSmolscan) &&
          partitionHistoryIntoSmolscanCells(history, { seed: 1 }).userTurnCount >=
            SMOLSCAN_AUTO_MIN_TURNS)
      if (shouldUseSmolscan) {
        syncPostRestoreTokens = true
        const spillResolver = bindings.resolveSpillDir ?? defaultResolveSpillDir
        result = yield* runSmolscanCompaction(history, {
          focus: effectiveFocus,
          targetTokens: options.targetTokens,
          contextWindowTokens: effectiveWindow,
          cwd: host.getCwd(),
          transcriptPath: host.getTranscript()?.filePath,
          spillDir: spillResolver(host.workspaceSessionId),
          mode: host.getMode?.(),
          cloudAuth,
          localEndpoint: host.getEndpoint(),
          forceLocalAuxiliaryCall: options.forceLocalAuxiliaryCall,
          fetchImpl: options.fetchImpl,
          signal: options.signal,
          markCaller: options.smolscanCaller,
          bindings
        })
      } else {
        const decisionEp = bindings.resolveDecisionEndpoint
          ? yield* bindings.resolveDecisionEndpoint(host.decisionSettings, cloudAuth)
          : undefined
        result = yield* compactConversationWithDecision(host.getEndpoint(), decisionEp, history, {
          focus: effectiveFocus,
          decisionSettings: host.decisionSettings,
          store: host.decisionStore,
          signal: options.signal,
          fetchImpl: options.fetchImpl,
          bindings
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
