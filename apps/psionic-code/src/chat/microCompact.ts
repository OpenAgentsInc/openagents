/**
 * Layer 2 — Prefix-preserving Layer-1 & Layer-2 Microcompaction (`R2-20` / `S6-38`).
 *
 * Reduces prompt token bloat from verbose historical tool outputs (`read`, `bash`, `grep`,
 * `glob`, `webfetch`, `websearch`, MCP tools) while protecting KV-cache prefix stability:
 *
 * - **Layer 1 (Local / Time-based & Pressure-based Microcompact):**
 *   Maintains sticky deterministic stub replacements per `toolCallId` (`MicroCompactState`).
 *   During hot consecutive turns (`sticky_only`), only previously recorded stubs are replayed
 *   so the prompt prefix remains byte-identical (100% KV cache hit). Once the KV cache idle
 *   TTL expires (`idle_ttl`, default 5 min) or token pressure crosses `triggerRatio` (default
 *   `0.55`), older verbose tool outputs outside the recent keep window are aged out into
 *   compact, high-signal `<microcompacted_output>` stubs and recorded as sticky for subsequent
 *   hot turns.
 * - **Layer 2 (Declarative Cache-Editing Plan):**
 *   Builds a pure, zero-I/O `MicroCompactCacheEditPlan` identifying eligible historical
 *   `tool_use` IDs and optional server-side `context_management` (`clear_tool_uses`) payloads
 *   for protocols that support cache-preserving server-side tool clearing.
 */
import type { ChatMessage, ChatToolCall } from "./provider.ts"
import {
  estimateHistoryTokens,
  estimateMessageTokens,
  isCompactionImmuneMessage
} from "./compaction.ts"

export const MICROCOMPACT_OPEN_TAG = "<microcompacted_output"
export const DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOLS = 5
export const DEFAULT_MICROCOMPACT_KEEP_RECENT_ROUNDS = 2
export const DEFAULT_MICROCOMPACT_MIN_CHARS = 1_200
export const DEFAULT_MICROCOMPACT_IDLE_TTL_MS = 5 * 60 * 1_000
export const DEFAULT_MICROCOMPACT_PRESSURE_RATIO = 0.55
export const DEFAULT_MICROCOMPACT_MIN_SAVED_TOKENS = 1_000
export const DEFAULT_CACHE_EDIT_CLEAR_AT_LEAST_TOKENS = 4_000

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
  "skill",
  "get_goal",
  "create_goal",
  "update_goal"
])

export type MicroCompactMode = "sticky_only" | "idle_ttl" | "pressure" | "force"

export interface MicroCompactOptions {
  /** Compaction mode controlling whether new tool outputs may be aged out this turn. */
  readonly mode?: MicroCompactMode | undefined
  /** Number of most-recent compactable tool outputs to keep verbatim (default `5`). */
  readonly keepRecentToolResults?: number | undefined
  /** Number of most-recent atomic rounds to keep completely untouched (default `2`). */
  readonly keepRecentRounds?: number | undefined
  /** Minimum character length before a tool output is eligible for stubbing (default `1200`). */
  readonly minCharsToCompact?: number | undefined
  /** Minimum estimated token savings required before mutating prefix in `pressure` mode. */
  readonly minSavedTokens?: number | undefined
  /** Optional custom allowlist of tool names eligible for microcompaction. */
  readonly eligibleTools?: ReadonlySet<string> | undefined
  /** Optional stateful sticky-stub store preserving byte-identical stubs across turns. */
  readonly state?: MicroCompactState | undefined
  /** Timestamp (`Date.now()`) used when updating state metadata. */
  readonly nowMs?: number | undefined
}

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

export interface MicroCompactResult {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly changed: boolean
  readonly mode: MicroCompactMode
  /** Whether any NEW tool outputs (not already sticky in `state`) were compacted this call. */
  readonly mutatedPrefix: boolean
  readonly newlyCompactedIds: ReadonlyArray<string>
  readonly replayedStickyIds: ReadonlyArray<string>
  readonly keptRecentToolIds: ReadonlyArray<string>
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly savedTokens: number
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

/**
 * Decide whether the current turn should only replay existing sticky stubs (preserving a
 * hot KV cache prefix) or age out additional old tool outputs (`idle_ttl` or `pressure`).
 */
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

/**
 * Stateful store tracking sticky microcompacted tool-output stubs across turns so
 * previously compacted prefixes remain byte-identical for KV-cache hits.
 */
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

  /**
   * Apply Layer-1 microcompaction using this state store's sticky stubs and idle timer.
   */
  apply(
    messages: ReadonlyArray<ChatMessage>,
    options: Omit<MicroCompactOptions, "state"> = {}
  ): MicroCompactResult {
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
  if (clean.startsWith("mcp__") || clean.startsWith("mcp:")) return true
  return false
}

export function isMicroCompactedMessage(message: ChatMessage): boolean {
  return message.role === "tool" && message.content.includes(MICROCOMPACT_OPEN_TAG)
}

function safeParseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Ignore malformed tool JSON
  }
  return {}
}

function pickFirstString(rec: Record<string, unknown>, keys: ReadonlyArray<string>): string | undefined {
  for (const key of keys) {
    const v = rec[key]
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
  }
  return undefined
}

function extractToolTarget(call: ChatToolCall | undefined): string | undefined {
  if (!call) return undefined
  const args = safeParseArgs(call.arguments)
  const raw = pickFirstString(args, [
    "filePath",
    "file_path",
    "path",
    "command",
    "pattern",
    "query",
    "url",
    "uri",
    "task_id"
  ])
  if (!raw) return undefined
  return raw.replace(/\s+/g, " ").slice(0, 96)
}

function extractSpillPath(content: string): string | undefined {
  const persisted = /<persisted-output\s+path="([^"]+)"/.exec(content)
  if (persisted?.[1]) return persisted[1]
  const tmpLog = /\/tmp\/oa-out-\d+\.log/.exec(content)
  if (tmpLog?.[0]) return tmpLog[0]
  return undefined
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/**
 * Build a deterministic, compact, high-signal stub for an aged-out tool output.
 */
export function buildMicroCompactStub(input: {
  readonly toolName: string
  readonly content: string
  readonly pairedCall?: ChatToolCall | undefined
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

interface AtomicGroupSlice {
  readonly startIndex: number
  readonly endIndex: number
}

function computeAtomicRoundSlices(messages: ReadonlyArray<ChatMessage>): ReadonlyArray<AtomicGroupSlice> {
  const slices: Array<AtomicGroupSlice> = []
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

/**
 * Layer-1 prefix-preserving microcompaction over a conversation message array.
 *
 * Guarantees:
 * - `role: "system"` and the first `role: "user"` message are never modified.
 * - `assistant(toolCalls)` <-> `role: "tool"` pairing, message indices, and `toolCallId`/`toolName`
 *   are preserved 100% intact.
 * - Most recent `keepRecentToolResults` (default 5) compactable tool results and most recent
 *   `keepRecentRounds` (default 2) atomic rounds remain verbatim.
 * - Sticky stubs recorded in `options.state` are replayed deterministically on hot turns without
 *   mutating the prefix.
 */
export function microCompactMessages(
  messages: ReadonlyArray<ChatMessage>,
  options: MicroCompactOptions = {}
): MicroCompactResult {
  const mode: MicroCompactMode = options.mode ?? "pressure"
  const beforeTokens = estimateHistoryTokens(messages)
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

  // Index paired ChatToolCall by toolCallId for target extraction
  const toolCallById = new Map<string, ChatToolCall>()
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        toolCallById.set(tc.id, tc)
      }
    }
  }

  // Determine protected tail index from `keepRecentRounds`
  const slices = computeAtomicRoundSlices(messages)
  const protectedRoundStartIndex =
    keepRecentRounds > 0 && slices.length > 0
      ? slices[Math.max(0, slices.length - keepRecentRounds)]!.startIndex
      : messages.length

  // Collect all compactable tool-result message indices in chronological order
  const compactableIndices: Array<number> = []
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!
    if (msg.role !== "tool") continue
    if (!isToolEligibleForMicroCompact(msg.toolName, options.eligibleTools)) continue
    if (isCompactionImmuneMessage(msg)) continue
    compactableIndices.push(i)
  }

  const keptRecentSet = new Set<number>(
    keepRecentTools > 0 ? compactableIndices.slice(-keepRecentTools) : []
  )
  const keptRecentToolIds: Array<string> = []
  for (const idx of keptRecentSet) {
    const id = messages[idx]?.toolCallId
    if (id) keptRecentToolIds.push(id)
  }

  const toolCallIdCounts = new Map<string, number>()
  for (const idx of compactableIndices) {
    const id = messages[idx]?.toolCallId
    if (id) {
      toolCallIdCounts.set(id, (toolCallIdCounts.get(id) ?? 0) + 1)
    }
  }

  const nextMessages: Array<ChatMessage> = [...messages]
  const replayedStickyIds: Array<string> = []
  const candidateReplacements: Array<{
    readonly index: number
    readonly toolCallId: string
    readonly toolName: string
    readonly target?: string | undefined
    readonly originalChars: number
    readonly stubContent: string
    readonly savedTokens: number
    readonly isDuplicateId: boolean
  }> = []

  for (const idx of compactableIndices) {
    const msg = messages[idx]!
    const callId = msg.toolCallId ?? `idx_${idx}`
    const isDuplicateId = msg.toolCallId !== undefined && (toolCallIdCounts.get(msg.toolCallId) ?? 0) > 1
    const isProtectedRecent = idx >= protectedRoundStartIndex || keptRecentSet.has(idx)

    // Replay already-recorded sticky stubs for byte-identical KV prefix stability,
    // but guard against colliding provider-minted IDs (e.g. `call_0` repeated across rounds)
    // clobbering a different tool's output or a protected recent tool result.
    const sticky = state?.getStub(callId)
    if (
      sticky &&
      (!msg.toolName || sticky.toolName === msg.toolName) &&
      !(isDuplicateId && isProtectedRecent)
    ) {
      if (msg.content !== sticky.stubContent || (msg.images && msg.images.length > 0)) {
        const { images: _dropped, ...rest } = msg
        nextMessages[idx] = { ...rest, content: sticky.stubContent }
        replayedStickyIds.push(callId)
      }
      continue
    }

    if (mode === "sticky_only") continue
    if (isProtectedRecent) continue
    if (isMicroCompactedMessage(msg)) continue

    const hasImages = Boolean(msg.images && msg.images.length > 0)
    if (msg.content.length < minChars && !hasImages) continue

    const { stub, target } = buildMicroCompactStub({
      toolName: msg.toolName ?? "tool",
      content: msg.content,
      pairedCall: msg.toolCallId ? toolCallById.get(msg.toolCallId) : undefined,
      imageCount: msg.images?.length
    })
    const { images: _dropped, ...rest } = msg
    const stubMsg: ChatMessage = { ...rest, content: stub }
    const origTok = estimateMessageTokens(msg)
    const stubTok = estimateMessageTokens(stubMsg)
    if (stubTok >= origTok) continue

    candidateReplacements.push({
      index: idx,
      toolCallId: callId,
      toolName: msg.toolName ?? "tool",
      ...(target !== undefined ? { target } : {}),
      originalChars: msg.content.length,
      stubContent: stub,
      savedTokens: origTok - stubTok,
      isDuplicateId
    })
  }

  const projectedNewSavings = candidateReplacements.reduce((acc, c) => acc + c.savedTokens, 0)
  const shouldApplyNew =
    candidateReplacements.length > 0 &&
    (mode === "force" || mode === "idle_ttl" || projectedNewSavings >= minSavedTokens)

  const newlyCompactedIds: Array<string> = []
  if (shouldApplyNew) {
    for (const rep of candidateReplacements) {
      const orig = nextMessages[rep.index]!
      const { images: _dropped, ...rest } = orig
      nextMessages[rep.index] = { ...rest, content: rep.stubContent }
      newlyCompactedIds.push(rep.toolCallId)
      if (!rep.isDuplicateId) {
        state?.recordStub({
          toolCallId: rep.toolCallId,
          toolName: rep.toolName,
          ...(rep.target !== undefined ? { target: rep.target } : {}),
          originalChars: rep.originalChars,
          stubChars: rep.stubContent.length,
          savedTokens: rep.savedTokens,
          stubContent: rep.stubContent,
          clearedAtMs: nowMs
        })
      }
    }
  }

  const changed = replayedStickyIds.length > 0 || newlyCompactedIds.length > 0
  const finalMessages = changed ? nextMessages : messages
  const afterTokens = changed ? estimateHistoryTokens(finalMessages) : beforeTokens

  return {
    messages: finalMessages,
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

// ---------------------------------------------------------------------------
// Layer-2 Declarative Cache-Editing Microcompact Plan (`clear_tool_uses`)
// ---------------------------------------------------------------------------

export interface AnthropicClearToolUsesEdit {
  readonly type: "clear_tool_uses_20250919"
  readonly trigger: { readonly type: "input_tokens"; readonly value: number }
  readonly keep: { readonly type: "tool_uses"; readonly value: number }
  readonly clear_at_least: { readonly type: "tokens"; readonly value: number }
  readonly exclude_tools?: ReadonlyArray<string> | undefined
}

export interface MicroCompactCacheEditPlan {
  readonly shouldApply: boolean
  readonly eligibleToolCallIds: ReadonlyArray<string>
  readonly keptRecentToolCallIds: ReadonlyArray<string>
  readonly estimatedSavedTokens: number
  readonly clearAtLeastTokens: number
  readonly keepRecentToolUses: number
  readonly anthropicContextManagement?: {
    readonly edits: ReadonlyArray<AnthropicClearToolUsesEdit>
  } | undefined
}

/**
 * Layer-2 cache-editing microcompact planner: inspects conversation history and computes
 * which older `tool_use` outputs qualify for server-side cache-preserving clearing without
 * rewriting the client's cached message prefix.
 */
export function buildCacheEditingMicroCompactPlan(
  messages: ReadonlyArray<ChatMessage>,
  options: {
    readonly keepRecentToolUses?: number | undefined
    readonly clearAtLeastTokens?: number | undefined
    readonly triggerInputTokens?: number | undefined
    readonly minCharsToCompact?: number | undefined
    readonly eligibleTools?: ReadonlySet<string> | undefined
  } = {}
): MicroCompactCacheEditPlan {
  const keepRecentToolUses = Math.max(
    1,
    Math.floor(options.keepRecentToolUses ?? DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOLS)
  )
  const clearAtLeastTokens = Math.max(
    256,
    Math.floor(options.clearAtLeastTokens ?? DEFAULT_CACHE_EDIT_CLEAR_AT_LEAST_TOKENS)
  )
  const triggerInputTokens = Math.max(
    1_024,
    Math.floor(options.triggerInputTokens ?? 32_000)
  )
  const minChars = Math.max(
    128,
    Math.floor(options.minCharsToCompact ?? DEFAULT_MICROCOMPACT_MIN_CHARS)
  )

  const compactable: Array<{ readonly id: string; readonly tokens: number }> = []
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!
    if (msg.role !== "tool") continue
    if (!msg.toolCallId) continue
    if (!isToolEligibleForMicroCompact(msg.toolName, options.eligibleTools)) continue
    if (isCompactionImmuneMessage(msg) || isMicroCompactedMessage(msg)) continue
    if (msg.content.length < minChars && !(msg.images && msg.images.length > 0)) continue
    compactable.push({
      id: msg.toolCallId,
      tokens: Math.max(0, estimateMessageTokens(msg) - 32)
    })
  }

  const splitIdx = Math.max(0, compactable.length - keepRecentToolUses)
  const older = compactable.slice(0, splitIdx)
  const recent = compactable.slice(splitIdx)
  const estimatedSavedTokens = older.reduce((sum, item) => sum + item.tokens, 0)
  const shouldApply = older.length > 0 && estimatedSavedTokens >= clearAtLeastTokens

  return {
    shouldApply,
    eligibleToolCallIds: older.map((o) => o.id),
    keptRecentToolCallIds: recent.map((r) => r.id),
    estimatedSavedTokens,
    clearAtLeastTokens,
    keepRecentToolUses,
    ...(shouldApply
      ? {
          anthropicContextManagement: {
            edits: [
              {
                type: "clear_tool_uses_20250919",
                trigger: { type: "input_tokens", value: triggerInputTokens },
                keep: { type: "tool_uses", value: keepRecentToolUses },
                clear_at_least: { type: "tokens", value: clearAtLeastTokens },
                exclude_tools: [...DEFAULT_MICROCOMPACT_EXCLUDED_TOOLS]
              }
            ]
          }
        }
      : {})
  }
}
