/**
 * 3-Tier Single-Slot-Safe `CompactionService` for `PsionicEngine` (`#14899`):
 *   1. Tier 1 (`microCompact`): Sticky stub aging (`<microcompacted_output>`) preserving
 *      100% byte-identical KV prefixes on hot consecutive turns (`sticky_only`).
 *   2. Tier 2 (`speculativeCompaction`): Background pre-summarization at `startRatio` (`0.78`)
 *      with atomic `prefixDigest`-verified cutover at `persistRatio` (`0.91`), strictly
 *      suppressing concurrent LLM summarization on single-slot local Metal (`--max-slots 1`).
 *   3. Tier 3 (`compact`): Full context compaction with `SHRINK_STEPS` overflow fallback,
 *      verbatim human constraint survival, active subagent/task summary retention, and
 *      `repairEngineToolPairInvariants`.
 *
 * Pure local core — zero cloud imports, zero interior `Effect.runPromise`, zero `new Promise`.
 */
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import {
  buildCompactBenchSummary,
  createEmptyHarnessDiagnostics,
  type CompactableMessage,
  type OaHarnessDiagnostics
} from "../oaHarnessCore.ts"
import {
  DEFAULT_SPECULATIVE_PERSIST_RATIO,
  DEFAULT_SPECULATIVE_START_RATIO,
  SpeculativeCompactionOrchestrator,
  type SpeculativeCompactionConfig,
  type SpeculativeCompactionSnapshot
} from "../speculativeCompaction.ts"
import {
  estimateEngineHistoryTokens,
  estimateEngineMessageTokens,
  repairEngineToolPairInvariants,
  type EngineChatMessage,
  type EngineToolCall
} from "./contracts.ts"
import { SessionEventBusConfig, SessionEventBusConfigNode } from "./SessionEventBus.ts"

export const MICROCOMPACT_OPEN_TAG = "<microcompacted_output"
export const DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOLS = 5
export const DEFAULT_MICROCOMPACT_KEEP_RECENT_ROUNDS = 2
export const DEFAULT_MICROCOMPACT_MIN_CHARS = 1_200
export const DEFAULT_MICROCOMPACT_IDLE_TTL_MS = 5 * 60 * 1_000
export const DEFAULT_MICROCOMPACT_PRESSURE_RATIO = 0.55
export const DEFAULT_MICROCOMPACT_MIN_SAVED_TOKENS = 1_000

export const DEFAULT_MICROCOMPACT_ELIGIBLE_TOOLS: ReadonlySet<string> = new Set([
  "read",
  "bash",
  "grep",
  "glob",
  "list",
  "webfetch",
  "websearch",
  "read_pdf",
  "lsp",
  "task_output",
  "list_mcp_resources",
  "read_mcp_resource",
  "env_info"
])

export const DEFAULT_MICROCOMPACT_EXCLUDED_TOOLS: ReadonlySet<string> = new Set([
  "todowrite",
  "todoread",
  "ask_user_question",
  "question",
  "skill",
  "get_goal",
  "create_goal",
  "update_goal"
])

export type MicroCompactMode = "sticky_only" | "idle_ttl" | "pressure" | "force"

export interface MicroCompactEntryRecord {
  readonly toolCallId: string
  readonly toolName: string
  readonly target?: string | undefined
  readonly originalChars: number
  readonly stubChars: number
  readonly savedTokens: number
  readonly stubContent: string
  readonly clearedAtMs: number
}

export interface MicroCompactResult<TMessage extends EngineChatMessage = EngineChatMessage> {
  readonly messages: ReadonlyArray<TMessage>
  readonly changed: boolean
  readonly mode: MicroCompactMode
  readonly mutatedPrefix: boolean
  readonly newlyCompactedIds: ReadonlyArray<string>
  readonly replayedStickyIds: ReadonlyArray<string>
  readonly keptRecentToolIds: ReadonlyArray<string>
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly savedTokens: number
}

export interface MicroCompactOptions {
  readonly mode?: MicroCompactMode | undefined
  readonly keepRecentToolResults?: number | undefined
  readonly keepRecentRounds?: number | undefined
  readonly minCharsToCompact?: number | undefined
  readonly minSavedTokens?: number | undefined
  readonly eligibleTools?: ReadonlySet<string> | undefined
  readonly state?: MicroCompactState | undefined
  readonly nowMs?: number | undefined
}

export interface MicroCompactTriggerInput {
  readonly currentTokens: number
  readonly contextWindowTokens: number
  readonly lastTurnCompletedAtMs?: number | undefined
  readonly nowMs?: number | undefined
  readonly idleTtlMs?: number | undefined
  readonly pressureTriggerRatio?: number | undefined
}

export interface MicroCompactTriggerDecision {
  readonly mode: "sticky_only" | "idle_ttl" | "pressure"
  readonly reason: string
  readonly usageRatio: number
  readonly idleMs: number
}

export function decideMicroCompactMode(
  input: MicroCompactTriggerInput
): MicroCompactTriggerDecision {
  const nowMs = input.nowMs ?? Date.now()
  const idleTtlMs = Math.max(0, input.idleTtlMs ?? DEFAULT_MICROCOMPACT_IDLE_TTL_MS)
  const pressureRatio = Math.min(
    0.95,
    Math.max(0.1, input.pressureTriggerRatio ?? DEFAULT_MICROCOMPACT_PRESSURE_RATIO)
  )
  const safeWindow = Math.max(1, input.contextWindowTokens)
  const usageRatio = input.currentTokens / safeWindow
  const idleMs =
    input.lastTurnCompletedAtMs !== undefined
      ? Math.max(0, nowMs - input.lastTurnCompletedAtMs)
      : 0

  if (input.lastTurnCompletedAtMs !== undefined && idleMs >= idleTtlMs) {
    return {
      mode: "idle_ttl",
      reason: `KV cache idle TTL exceeded (${Math.round(idleMs / 1000)}s >= ${Math.round(idleTtlMs / 1000)}s)`,
      usageRatio,
      idleMs
    }
  }
  if (usageRatio >= pressureRatio) {
    return {
      mode: "pressure",
      reason: `Context usage ${(usageRatio * 100).toFixed(1)}% >= ${(pressureRatio * 100).toFixed(0)}% microcompact threshold`,
      usageRatio,
      idleMs
    }
  }
  return {
    mode: "sticky_only",
    reason: "KV cache prefix hot and context below microcompact pressure threshold",
    usageRatio,
    idleMs
  }
}

export class MicroCompactState {
  private readonly stubs = new Map<string, MicroCompactEntryRecord>()
  private _lastTurnCompletedAtMs: number | undefined
  private _totalTokensSaved = 0

  get size(): number {
    return this.stubs.size
  }

  get totalTokensSaved(): number {
    return this._totalTokensSaved
  }

  get lastTurnCompletedAtMs(): number | undefined {
    return this._lastTurnCompletedAtMs
  }

  markTurnCompleted(nowMs: number = Date.now()): void {
    this._lastTurnCompletedAtMs = nowMs
  }

  getStub(toolCallId: string): MicroCompactEntryRecord | undefined {
    return this.stubs.get(toolCallId)
  }

  hasStub(toolCallId: string): boolean {
    return this.stubs.has(toolCallId)
  }

  recordStub(record: MicroCompactEntryRecord): void {
    const existing = this.stubs.get(record.toolCallId)
    if (!existing) {
      this._totalTokensSaved += Math.max(0, record.savedTokens)
    }
    this.stubs.set(record.toolCallId, record)
  }

  clearedToolCallIds(): ReadonlyArray<string> {
    return [...this.stubs.keys()]
  }

  records(): ReadonlyArray<MicroCompactEntryRecord> {
    return [...this.stubs.values()]
  }

  clear(): void {
    this.stubs.clear()
    this._totalTokensSaved = 0
  }

  reset(): void {
    this.clear()
    this._lastTurnCompletedAtMs = undefined
  }

  clone(): MicroCompactState {
    const copy = new MicroCompactState()
    for (const [id, rec] of this.stubs) {
      copy.stubs.set(id, { ...rec })
    }
    copy._totalTokensSaved = this._totalTokensSaved
    copy._lastTurnCompletedAtMs = this._lastTurnCompletedAtMs
    return copy
  }

  apply<TMessage extends EngineChatMessage>(
    messages: ReadonlyArray<TMessage>,
    options: Omit<MicroCompactOptions, "state"> = {}
  ): MicroCompactResult<TMessage> {
    return microCompactMessages(messages, { ...options, state: this })
  }
}

export function isToolEligibleForMicroCompact(
  toolName: string | undefined,
  customEligible?: ReadonlySet<string> | undefined
): boolean {
  if (!toolName) return false
  const clean = toolName.trim().toLowerCase()
  if (clean.length === 0) return false
  if (customEligible) {
    return customEligible.has(clean) || customEligible.has(toolName)
  }
  if (DEFAULT_MICROCOMPACT_EXCLUDED_TOOLS.has(clean)) return false
  if (DEFAULT_MICROCOMPACT_ELIGIBLE_TOOLS.has(clean)) return true
  if (clean.startsWith("mcp__") || clean.startsWith("mcp:") || clean.startsWith("mcp.")) {
    return true
  }
  return false
}

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
}

function extractToolTarget(call: EngineToolCall | undefined): string | undefined {
  if (!call) return undefined
  try {
    const parsed: unknown = JSON.parse(call.arguments)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>
      for (const k of [
        "filePath",
        "file_path",
        "path",
        "command",
        "pattern",
        "query",
        "url",
        "uri",
        "task_id"
      ]) {
        const val = rec[k]
        if (typeof val === "string" && val.trim().length > 0) {
          return val.trim().replace(/\s+/g, " ").slice(0, 96)
        }
      }
    }
  } catch {
    // Ignore malformed tool JSON
  }
  return undefined
}

function extractSpillPath(content: string): string | undefined {
  const persisted = /<persisted-output\s+path="([^"]+)"/.exec(content)
  if (persisted?.[1]) return persisted[1]
  const tmpLog = /\/tmp\/oa-out-\d+\.log/.exec(content)
  if (tmpLog?.[0]) return tmpLog[0]
  return undefined
}

export function buildMicroCompactStub(input: {
  readonly toolName: string
  readonly content: string
  readonly pairedCall?: EngineToolCall | undefined
  readonly imageCount?: number | undefined
}): { readonly stub: string; readonly target?: string | undefined } {
  const toolName = input.toolName.trim() || "tool"
  const target = extractToolTarget(input.pairedCall)
  const lineCount = input.content.length === 0 ? 0 : input.content.split(/\r?\n/).length
  const charCount = input.content.length
  const spillPath = extractSpillPath(input.content)

  const attrs: Array<string> = [
    `tool="${escapeAttr(toolName)}"`,
    `chars="${charCount}"`,
    `lines="${lineCount}"`
  ]
  if (target) attrs.push(`target="${escapeAttr(target)}"`)
  if (spillPath) attrs.push(`spill="${escapeAttr(spillPath)}"`)

  const detailParts: Array<string> = []
  if (target) detailParts.push(target)
  detailParts.push(`${lineCount} lines`, `${charCount.toLocaleString("en-US")} chars`)
  if (input.imageCount && input.imageCount > 0) {
    detailParts.push(`${input.imageCount} image${input.imageCount === 1 ? "" : "s"} stripped`)
  }
  const extraHint = spillPath
    ? ` Full output saved at ${spillPath}.`
    : toolName === "read"
      ? " Re-read file if exact lines are needed."
      : " Re-run tool if full output is needed."

  const stub = `${MICROCOMPACT_OPEN_TAG} ${attrs.join(" ")}>[Old ${toolName} output cleared: ${detailParts.join(", ")}.${extraHint}]</microcompacted_output>`
  return target !== undefined ? { stub, target } : { stub }
}

function computeAtomicRoundSlices(
  messages: ReadonlyArray<EngineChatMessage>
): ReadonlyArray<{ readonly startIndex: number; readonly endIndex: number }> {
  const slices: Array<{ readonly startIndex: number; readonly endIndex: number }> = []
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      let j = i + 1
      while (j < messages.length && messages[j]!.role === "tool") {
        j += 1
      }
      slices.push({ startIndex: i, endIndex: j })
      i = j
      continue
    }
    slices.push({ startIndex: i, endIndex: i + 1 })
    i += 1
  }
  return slices
}

export function microCompactMessages<TMessage extends EngineChatMessage>(
  messages: ReadonlyArray<TMessage>,
  options: MicroCompactOptions = {}
): MicroCompactResult<TMessage> {
  const mode: MicroCompactMode = options.mode ?? "pressure"
  const beforeTokens = estimateEngineHistoryTokens(messages)
  if (messages.length === 0) {
    return {
      messages,
      changed: false,
      mode,
      mutatedPrefix: false,
      newlyCompactedIds: [],
      replayedStickyIds: [],
      keptRecentToolIds: [],
      beforeTokens: 0,
      afterTokens: 0,
      savedTokens: 0
    }
  }

  const keepRecentTools = Math.max(
    0,
    Math.floor(options.keepRecentToolResults ?? DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOLS)
  )
  const keepRecentRounds = Math.max(
    0,
    Math.floor(options.keepRecentRounds ?? DEFAULT_MICROCOMPACT_KEEP_RECENT_ROUNDS)
  )
  const minChars = Math.max(
    128,
    Math.floor(options.minCharsToCompact ?? DEFAULT_MICROCOMPACT_MIN_CHARS)
  )
  const minSavedTokens = Math.max(
    0,
    Math.floor(options.minSavedTokens ?? DEFAULT_MICROCOMPACT_MIN_SAVED_TOKENS)
  )
  const nowMs = options.nowMs ?? Date.now()
  const state = options.state

  const toolCallById = new Map<string, EngineToolCall>()
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        toolCallById.set(tc.id, tc)
      }
    }
  }

  const slices = computeAtomicRoundSlices(messages)
  const protectedRoundStartIndex =
    keepRecentRounds > 0 && slices.length > 0
      ? slices[Math.max(0, slices.length - keepRecentRounds)]!.startIndex
      : messages.length

  const eligibleIndices: Array<number> = []
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!
    if (msg.role !== "tool" || msg.compactionImmune) continue
    if (msg.content.includes(MICROCOMPACT_OPEN_TAG)) continue
    if (!isToolEligibleForMicroCompact(msg.toolName, options.eligibleTools)) continue
    eligibleIndices.push(i)
  }

  const protectedTailSet = new Set<number>(
    keepRecentTools > 0 ? eligibleIndices.slice(-keepRecentTools) : []
  )
  const keptRecentToolIds: Array<string> = []
  for (const idx of eligibleIndices) {
    if (protectedTailSet.has(idx) || idx >= protectedRoundStartIndex) {
      const id = messages[idx]!.toolCallId
      if (id) keptRecentToolIds.push(id)
    }
  }

  const replayedStickyIds: Array<string> = []
  const proposedNew = new Map<number, MicroCompactEntryRecord>()
  let proposedSavedTokens = 0

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!
    if (msg.role !== "tool" || !msg.toolCallId) continue
    const existingStub = state?.getStub(msg.toolCallId)
    if (existingStub) {
      replayedStickyIds.push(msg.toolCallId)
      continue
    }
    if (mode === "sticky_only") continue
    if (i >= protectedRoundStartIndex || protectedTailSet.has(i)) continue
    if (msg.compactionImmune || msg.content.includes(MICROCOMPACT_OPEN_TAG)) continue
    if (!isToolEligibleForMicroCompact(msg.toolName, options.eligibleTools)) continue
    if (msg.content.length < minChars && (!msg.images || msg.images.length === 0)) continue

    const pairedCall = toolCallById.get(msg.toolCallId)
    const built = buildMicroCompactStub({
      toolName: msg.toolName ?? pairedCall?.name ?? "tool",
      content: msg.content,
      pairedCall,
      imageCount: msg.images?.length
    })
    const beforeMsgTokens = estimateEngineMessageTokens(msg)
    const afterMsgTokens = Math.max(1, Math.ceil((built.stub.length + 12) / 4))
    const saved = Math.max(0, beforeMsgTokens - afterMsgTokens)
    if (saved <= 0) continue

    proposedSavedTokens += saved
    proposedNew.set(i, {
      toolCallId: msg.toolCallId,
      toolName: msg.toolName ?? pairedCall?.name ?? "tool",
      ...(built.target !== undefined ? { target: built.target } : {}),
      originalChars: msg.content.length,
      stubChars: built.stub.length,
      savedTokens: saved,
      stubContent: built.stub,
      clearedAtMs: nowMs
    })
  }

  const allowNew =
    mode === "force" ||
    mode === "idle_ttl" ||
    (mode === "pressure" && proposedSavedTokens >= minSavedTokens)

  const newlyCompactedIds: Array<string> = []
  let changed = false
  const out = messages.map((msg, idx) => {
    if (msg.role !== "tool" || !msg.toolCallId) return msg
    const existingStub = state?.getStub(msg.toolCallId)
    if (existingStub) {
      if (msg.content === existingStub.stubContent && (!msg.images || msg.images.length === 0)) {
        return msg
      }
      changed = true
      const { images: _dropImages, ...rest } = msg
      return { ...rest, content: existingStub.stubContent } as TMessage
    }
    if (allowNew) {
      const nextRec = proposedNew.get(idx)
      if (nextRec) {
        state?.recordStub(nextRec)
        newlyCompactedIds.push(nextRec.toolCallId)
        changed = true
        const { images: _dropImages, ...rest } = msg
        return { ...rest, content: nextRec.stubContent } as TMessage
      }
    }
    return msg
  })

  const afterTokens = changed ? estimateEngineHistoryTokens(out) : beforeTokens
  return {
    messages: changed ? out : messages,
    changed,
    mode,
    mutatedPrefix: newlyCompactedIds.length > 0,
    newlyCompactedIds,
    replayedStickyIds,
    keptRecentToolIds,
    beforeTokens,
    afterTokens,
    savedTokens: Math.max(0, beforeTokens - afterTokens)
  }
}

export const SHRINK_STEPS: ReadonlyArray<number> = [0.7, 0.5, 0.35, 0.2, 0.1]

export function engineMessagesToCompactable(
  messages: ReadonlyArray<EngineChatMessage>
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

export interface FullCompactionInput<TMessage extends EngineChatMessage = EngineChatMessage> {
  readonly sessionId: string
  readonly messages: ReadonlyArray<TMessage>
  readonly cwd: string
  readonly contextWindowTokens: number
  readonly focus?: string | undefined
  readonly activeTasksSummary?: string | undefined
  readonly keepTailMessages?: number | undefined
  readonly summarizer?:
    | ((prompt: string) => Effect.Effect<string, unknown>)
    | undefined
}

export interface FullCompactionResult<TMessage extends EngineChatMessage = EngineChatMessage> {
  readonly compacted: boolean
  readonly summary: string
  readonly messages: ReadonlyArray<TMessage>
  readonly beforeMessages: number
  readonly afterMessages: number
  readonly beforeTokens: number
  readonly afterTokens: number
}

export interface SpeculativeStepInput<TMessage extends EngineChatMessage = EngineChatMessage> {
  readonly sessionId: string
  readonly historyMessages: ReadonlyArray<TMessage>
  readonly estimatedPromptTokens: number
  readonly contextWindowTokens: number
  readonly cwd: string
  readonly pinnedUserGoal?: string | undefined
  readonly singleSlotLocal?: boolean | undefined
  readonly foregroundTurnActive?: boolean | undefined
}

export type SpeculativeStepDecision<TMessage extends EngineChatMessage = EngineChatMessage> =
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
  readonly applyMicroCompact: <TMessage extends EngineChatMessage>(
    messages: ReadonlyArray<TMessage>,
    options?: Omit<MicroCompactOptions, "state"> & {
      readonly contextWindowTokens?: number | undefined
    }
  ) => MicroCompactResult<TMessage>
  readonly evaluateSpeculativeStep: <TMessage extends EngineChatMessage>(
    input: SpeculativeStepInput<TMessage>
  ) => SpeculativeStepDecision<TMessage>
  readonly getSpeculativeSnapshot: (
    sessionId?: string
  ) => SpeculativeCompactionSnapshot | undefined
  readonly waitForSpeculativeInFlight: (
    sessionId?: string
  ) => Effect.Effect<SpeculativeCompactionSnapshot | null>
  readonly compactHistory: <TMessage extends EngineChatMessage>(
    input: FullCompactionInput<TMessage>
  ) => Effect.Effect<FullCompactionResult<TMessage>>
  readonly resetSession: (sessionId?: string) => void
}

export class CompactionService extends Context.Service<
  CompactionService,
  CompactionServiceShape
>()("@openagentsinc/agent/psionic-engine/CompactionService") {}

export interface CompactionServiceOptions {
  readonly defaultSessionId: string
  readonly speculativeEnabled?: boolean | undefined
  readonly startRatio?: number | undefined
  readonly persistRatio?: number | undefined
  readonly minGrowthTokensAfterCompaction?: number | undefined
  readonly summarizeAsync?: SpeculativeCompactionConfig["summarizeAsync"]
}

export const makeCompactionService = Effect.fn("PsionicEngine.CompactionService.make")(
  function* (options: CompactionServiceOptions) {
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

    const applyMicroCompact = <TMessage extends EngineChatMessage>(
      messages: ReadonlyArray<TMessage>,
      opts?: Omit<MicroCompactOptions, "state"> & {
        readonly contextWindowTokens?: number | undefined
      }
    ): MicroCompactResult<TMessage> => {
      const effectiveMode =
        opts?.mode ??
        (opts?.contextWindowTokens
          ? decideMicroCompactMode({
              currentTokens: estimateEngineHistoryTokens(messages),
              contextWindowTokens: opts.contextWindowTokens,
              lastTurnCompletedAtMs: microState.lastTurnCompletedAtMs,
              nowMs: opts.nowMs
            }).mode
          : "sticky_only")
      return microCompactMessages(messages, {
        ...opts,
        mode: effectiveMode,
        state: microState
      })
    }

    const evaluateSpeculativeStep = <TMessage extends EngineChatMessage>(
      input: SpeculativeStepInput<TMessage>
    ): SpeculativeStepDecision<TMessage> => {
      if (!specEnabled) return { action: "disabled" }
      const beforeMessages = input.historyMessages.length
      const beforeTokens = estimateEngineHistoryTokens(input.historyMessages)

      const suppressLlm =
        input.singleSlotLocal === true && input.foregroundTurnActive === true
      if (orchestrator.store.getInFlight(input.sessionId) === undefined) {
        if (suppressLlm) {
          suppressedSessions.add(input.sessionId)
        } else {
          suppressedSessions.delete(input.sessionId)
        }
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
        const repaired = repairEngineToolPairInvariants(outcome.messages)
        const afterTokens = estimateEngineHistoryTokens(repaired)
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

    const compactHistory = Effect.fn("PsionicEngine.CompactionService.compactHistory")(
      function* <TMessage extends EngineChatMessage>(input: FullCompactionInput<TMessage>) {
        const beforeMessages = input.messages.length
        const beforeTokens = estimateEngineHistoryTokens(input.messages)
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
        const headToCompact = nonSystem.slice(0, splitIdx)
        const preservedTail = nonSystem.slice(splitIdx)

        const compactable = engineMessagesToCompactable(headToCompact)
        const baseExtractive = buildCompactBenchSummary({
          messages: compactable,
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
          for (const ratio of SHRINK_STEPS) {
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

        const assembled = repairEngineToolPairInvariants([
          ...systemPrefix,
          checkpointMsg,
          ...preservedTail
        ])
        const afterTokens = estimateEngineHistoryTokens(assembled)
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
      }
    )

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
      resetSession: (sid) => {
        const target = sid ?? options.defaultSessionId
        suppressedSessions.delete(target)
        orchestrator.clearSession(target)
        microState.reset()
      }
    })
  }
)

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
