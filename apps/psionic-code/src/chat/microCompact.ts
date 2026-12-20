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
import path from "node:path"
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
export const DEFAULT_SUPERSEDED_READ_MIN_CHARS = 320
export const DEFAULT_MICROCOMPACT_IDLE_TTL_MS = 5 * 60 * 1_000
export const DEFAULT_MICROCOMPACT_CACHE_TTL_MS = DEFAULT_MICROCOMPACT_IDLE_TTL_MS
export const DEFAULT_MICROCOMPACT_PRESSURE_RATIO = 0.55
export const DEFAULT_WARM_CACHE_HIGH_WATER_RATIO = 0.75
export const DEFAULT_MICROCOMPACT_MIN_SAVED_TOKENS = 1_000
export const DEFAULT_WARM_CACHE_MIN_SAVINGS_TOKENS = 4_000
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

export interface FileStateCacheDisarmTarget {
  delete(filePath: string): boolean
  peek?(filePath: string): { readonly lastOp?: "read" | "write" | "edit" | undefined } | undefined
}

/**
 * Disarm stale `FileStateCache` read-freshness entries for file paths whose `read` tool
 * outputs were evicted by `microCompact` (`qwen-code` `#4239` parity).
 */
export function disarmEvictedReadCacheEntries(
  cache: FileStateCacheDisarmTarget,
  evictedReadPaths: ReadonlyArray<string>,
  cwd?: string
): ReadonlyArray<string> {
  if (evictedReadPaths.length === 0) return []
  const disarmed: Array<string> = []
  const seen = new Set<string>()
  for (const rawPath of evictedReadPaths) {
    const candidates = [
      rawPath,
      ...(cwd && !path.isAbsolute(rawPath) ? [path.resolve(cwd, rawPath)] : [])
    ]
    for (const candidate of candidates) {
      if (!candidate || seen.has(candidate)) continue
      seen.add(candidate)
      if (cache.delete(candidate)) {
        disarmed.push(candidate)
      }
    }
  }
  return disarmed
}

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
  /** Alias for `minSavedTokens` used by warm-cache disarming (`default 4,000` when warm-cache guard is active). */
  readonly minSavingsTokens?: number | undefined
  /** Optional custom allowlist of tool names eligible for microcompaction. */
  readonly eligibleTools?: ReadonlySet<string> | undefined
  /** Stateful sticky-stub store preserving byte-identical stubs across turns. */
  readonly state?: MicroCompactState | undefined
  /** Timestamp (`Date.now()`) used when updating state metadata and checking prompt-cache TTL. */
  readonly nowMs?: number | undefined
  /** Timestamp (`ms`) of the previous turn used to protect warm prompt/KV prefix caches. */
  readonly lastTurnAtMs?: number | undefined
  /** Prompt/KV cache TTL in ms (default `300,000` = 5 min). */
  readonly cacheTtlMs?: number | undefined
  /** Effective model context window tokens; enables `< highWaterRatio` warm-cache prefix disarming when paired with `lastTurnAtMs` or `disarmWarmCache`. */
  readonly contextWindowTokens?: number | undefined
  /** Optional observed/estimated current context occupancy tokens (defaults to `beforeTokens`). */
  readonly currentContextTokens?: number | undefined
  /** Context occupancy high-water ratio (default `0.75`) above which warm-cache protection yields to batch stubbing. */
  readonly highWaterRatio?: number | undefined
  /** Explicitly enable/disable warm-cache prefix disarming & single-pass batching. */
  readonly disarmWarmCache?: boolean | undefined
  /** Optional `FileStateCache` automatically disarmed for newly evicted `read` file paths. */
  readonly fileStateCache?: FileStateCacheDisarmTarget | undefined
  /** Optional workspace root used to canonicalize relative vs absolute file paths for superseded-read detection. */
  readonly cwd?: string | undefined
  /**
   * Immediately elide earlier `read` outputs superseded later in the conversation/turn by an
   * `edit`/`write` or an overlapping `read` on the same file, even in `sticky_only` mode before
   * the 55% pressure threshold (default `true`, unless `disarmWarmCache` holds a warm prefix below high-water).
   */
  readonly elideSupersededReads?: boolean | undefined
  /** Minimum character length for superseded-read elision (default `320`). */
  readonly supersededReadMinChars?: number | undefined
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
  /** True when warm prompt/KV cache protection suppressed speculative middle-message mutations. */
  readonly disarmedByWarmCache: boolean
  readonly newlyCompactedIds: ReadonlyArray<string>
  readonly supersededReadIds: ReadonlyArray<string>
  /** Normalized file paths whose `read` tool outputs were evicted from visible context this pass. */
  readonly evictedReadPaths: ReadonlyArray<string>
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
  readonly lastTurnAtMs?: number | undefined
  readonly nowMs?: number | undefined
  readonly idleTtlMs?: number | undefined
  readonly cacheTtlMs?: number | undefined
  readonly pressureTriggerRatio?: number | undefined
  readonly highWaterRatio?: number | undefined
  readonly warmCacheGuard?: boolean | undefined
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
  const idleTtlMs = Math.max(
    0,
    input.cacheTtlMs ?? input.idleTtlMs ?? DEFAULT_MICROCOMPACT_IDLE_TTL_MS
  )
  const useWarmCacheDefaults = input.warmCacheGuard === true || input.highWaterRatio !== undefined
  const pressureRatio = Math.min(
    0.95,
    Math.max(
      0.1,
      input.highWaterRatio ??
        input.pressureTriggerRatio ??
        (useWarmCacheDefaults
          ? DEFAULT_WARM_CACHE_HIGH_WATER_RATIO
          : DEFAULT_MICROCOMPACT_PRESSURE_RATIO)
    )
  )
  const safeWindow = Math.max(1, input.contextWindowTokens)
  const usageRatio = input.currentTokens / safeWindow
  const lastTurnMs = input.lastTurnAtMs ?? input.lastTurnCompletedAtMs
  const idleMs = lastTurnMs !== undefined ? Math.max(0, nowMs - lastTurnMs) : 0

  const ttlExpired = useWarmCacheDefaults ? idleMs > idleTtlMs : idleMs >= idleTtlMs
  if (lastTurnMs !== undefined && ttlExpired) {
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
  private readonly _evictedReadPaths = new Set<string>()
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

  recordEvictedReadPaths(paths: Iterable<string>): void {
    for (const p of paths) {
      if (p.trim().length > 0) {
        this._evictedReadPaths.add(p)
      }
    }
  }

  evictedReadPaths(): ReadonlyArray<string> {
    return [...this._evictedReadPaths]
  }

  consumeEvictedReadPaths(): ReadonlyArray<string> {
    const out = [...this._evictedReadPaths]
    this._evictedReadPaths.clear()
    return out
  }

  clearedToolCallIds(): ReadonlyArray<string> {
    return [...this.stubs.keys()]
  }

  records(): ReadonlyArray<MicroCompactEntryRecord> {
    return [...this.stubs.values()]
  }

  clear(): void {
    this.stubs.clear()
    this._evictedReadPaths.clear()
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
    for (const p of this._evictedReadPaths) {
      copy._evictedReadPaths.add(p)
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

export type SupersededReadReason = "edit" | "write" | "read"

export interface SupersededReadInfo {
  readonly supersededBy: SupersededReadReason
  readonly laterIndex: number
  readonly normalizedPath: string
}

function normalizeMicroCompactFilePath(
  rawPath: string | undefined,
  cwd?: string
): string | undefined {
  if (!rawPath) return undefined
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) return undefined
  if (cwd && cwd.trim().length > 0) {
    return path.resolve(cwd, trimmed)
  }
  const posixPath = trimmed.replace(/\\/g, "/")
  const normalized = path.posix.normalize(posixPath)
  return normalized.startsWith("./") ? normalized.slice(2) : normalized
}

function unwrapMicroCompactToolCall(call: ChatToolCall | undefined): {
  readonly effectiveToolName?: string | undefined
  readonly args: Record<string, unknown>
} {
  if (!call) return { args: {} }
  const outer = safeParseArgs(call.arguments)
  if (call.name === "call_dynamic_tool") {
    const innerName = pickFirstString(outer, ["name", "tool", "tool_name"])
    const rawInnerArgs = outer["arguments"] ?? outer["input"] ?? outer["args"]
    const innerArgs =
      typeof rawInnerArgs === "string"
        ? safeParseArgs(rawInnerArgs)
        : typeof rawInnerArgs === "object" && rawInnerArgs !== null && !Array.isArray(rawInnerArgs)
          ? (rawInnerArgs as Record<string, unknown>)
          : {}
    return { effectiveToolName: innerName, args: innerArgs }
  }
  return { effectiveToolName: call.name, args: outer }
}

function extractRawFilePathFromCall(call: ChatToolCall | undefined): string | undefined {
  const { args } = unwrapMicroCompactToolCall(call)
  return pickFirstString(args, ["filePath", "file_path", "path", "notebook_path"])
}

function parseReadLineRange(
  call: ChatToolCall | undefined,
  contentLineCount?: number
): {
  readonly startLine: number
  readonly endLine: number
} {
  const { args } = unwrapMicroCompactToolCall(call)
  const rawOffset =
    typeof args["offset"] === "number" && Number.isFinite(args["offset"])
      ? args["offset"]
      : undefined
  const rawLimit =
    typeof args["limit"] === "number" && Number.isFinite(args["limit"])
      ? args["limit"]
      : undefined
  const startLine = Math.max(1, Math.floor(rawOffset ?? 1))
  const defaultLimit = Math.max(250, contentLineCount ?? 250)
  const limit = Math.max(1, Math.floor(rawLimit ?? defaultLimit))
  return { startLine, endLine: startLine + limit - 1 }
}

function isFailedToolResultContent(content: string): boolean {
  const trimmed = content.trimStart()
  return (
    trimmed.startsWith("Error:") ||
    trimmed.startsWith("<tool_use_error>") ||
    trimmed.startsWith("Invalid arguments") ||
    trimmed.startsWith("Aborted ") ||
    trimmed.startsWith("Tool execution denied")
  )
}

/**
 * Identify `read` tool-result message indices that have been superseded later in `messages`
 * by a successful `edit`/`write`/`notebook_edit` on the same file OR a newer overlapping `read`
 * on the same file. Non-overlapping paginated `read`s (e.g. `offset: 1, limit: 100` followed by
 * `offset: 101, limit: 100`) remain untouched.
 */
export function detectSupersededReads(
  messages: ReadonlyArray<ChatMessage>,
  toolCallById: ReadonlyMap<string, ChatToolCall>,
  cwd?: string
): ReadonlyMap<number, SupersededReadInfo> {
  const superseded = new Map<number, SupersededReadInfo>()
  const priorReadsByFile = new Map<
    string,
    Array<{ readonly index: number; readonly startLine: number; readonly endLine: number }>
  >()

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!
    if (msg.role !== "tool") continue
    if (isCompactionImmuneMessage(msg) || isFailedToolResultContent(msg.content)) continue
    const pairedCall = msg.toolCallId ? toolCallById.get(msg.toolCallId) : undefined
    const unwrapped = unwrapMicroCompactToolCall(pairedCall)
    const rawToolName =
      (msg.toolName === "call_dynamic_tool" ? unwrapped.effectiveToolName : msg.toolName) ??
      unwrapped.effectiveToolName ??
      ""
    const toolName = rawToolName.trim().toLowerCase()
    if (
      toolName !== "read" &&
      toolName !== "edit" &&
      toolName !== "write" &&
      toolName !== "notebook_edit"
    ) {
      continue
    }
    const normPath = normalizeMicroCompactFilePath(extractRawFilePathFromCall(pairedCall), cwd)
    if (!normPath) continue

    const priorReads = priorReadsByFile.get(normPath)
    if (toolName === "edit" || toolName === "write" || toolName === "notebook_edit") {
      if (priorReads) {
        const reason: SupersededReadReason = toolName === "write" ? "write" : "edit"
        for (const prev of priorReads) {
          superseded.set(prev.index, {
            supersededBy: reason,
            laterIndex: i,
            normalizedPath: normPath
          })
        }
      }
      continue
    }

    // `toolName === "read"`
    const { startLine, endLine } = parseReadLineRange(pairedCall)
    if (priorReads) {
      for (const prev of priorReads) {
        if (prev.startLine <= endLine && startLine <= prev.endLine) {
          if (!superseded.has(prev.index)) {
            superseded.set(prev.index, {
              supersededBy: "read",
              laterIndex: i,
              normalizedPath: normPath
            })
          }
        }
      }
      priorReads.push({ index: i, startLine, endLine })
    } else {
      priorReadsByFile.set(normPath, [{ index: i, startLine, endLine }])
    }
  }

  return superseded
}

const PRESERVED_TOOL_ATTACHMENT_BLOCK_RE =
  /<(?:skill\s+name="[^"]+"[^>]*>[\s\S]*?<\/skill|nested_workspace_instructions\s+path="[^"]+">[\s\S]*?<\/nested_workspace_instructions|nested_gotchas\s+path="[^"]+">[\s\S]*?<\/nested_gotchas)>/g

function splitPreservedToolAttachments(content: string): {
  readonly baseContent: string
  readonly preservedBlocks: ReadonlyArray<string>
} {
  if (
    !content.includes("<skill ") &&
    !content.includes("<nested_workspace_instructions ") &&
    !content.includes("<nested_gotchas ")
  ) {
    return { baseContent: content, preservedBlocks: [] }
  }
  const preservedBlocks: Array<string> = []
  const baseContent = content
    .replace(PRESERVED_TOOL_ATTACHMENT_BLOCK_RE, (match) => {
      preservedBlocks.push(match)
      return ""
    })
    .trimEnd()
  return { baseContent, preservedBlocks }
}

/**
 * Build a deterministic, compact, high-signal stub for an aged-out or superseded tool output.
 */
export function buildMicroCompactStub(input: {
  readonly toolName: string
  readonly content: string
  readonly pairedCall?: ChatToolCall | undefined
  readonly imageCount?: number | undefined
  readonly supersededBy?: SupersededReadReason | undefined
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
  if (input.supersededBy) attrs.push(`superseded_by="${escapeAttr(input.supersededBy)}"`)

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

  const prefixLabel = input.supersededBy
    ? `Superseded ${toolName} output cleared (superseded by later ${input.supersededBy})`
    : `Old ${toolName} output cleared`

  const stub = `${MICROCOMPACT_OPEN_TAG} ${attrs.join(" ")}>[${prefixLabel}: ${detailParts.join(", ")}.${extraHint}]</microcompacted_output>`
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
  const beforeTokens = estimateHistoryTokens(messages)
  const nowMs = options.nowMs ?? Date.now()
  const state = options.state

  // Resolve warm prompt/KV cache protection when caller supplies cache timestamps/window or `disarmWarmCache`
  const warmCacheGuardRequested =
    options.disarmWarmCache === true ||
    (options.disarmWarmCache !== false &&
      (options.lastTurnAtMs !== undefined ||
        (options.contextWindowTokens !== undefined &&
          state?.lastTurnCompletedAtMs !== undefined)))

  const effectiveLastTurnMs = options.lastTurnAtMs ?? state?.lastTurnCompletedAtMs
  const cacheTtlMs = Math.max(
    0,
    Math.floor(options.cacheTtlMs ?? DEFAULT_MICROCOMPACT_CACHE_TTL_MS)
  )
  const isCacheWarm =
    warmCacheGuardRequested &&
    effectiveLastTurnMs !== undefined &&
    Math.max(0, nowMs - effectiveLastTurnMs) <= cacheTtlMs
  const cacheExpired =
    warmCacheGuardRequested &&
    effectiveLastTurnMs !== undefined &&
    Math.max(0, nowMs - effectiveLastTurnMs) > cacheTtlMs

  const highWaterRatio = Math.min(
    0.98,
    Math.max(0.1, options.highWaterRatio ?? DEFAULT_WARM_CACHE_HIGH_WATER_RATIO)
  )
  const effectiveContextTokens = options.currentContextTokens ?? beforeTokens
  const occupancyRatio =
    options.contextWindowTokens !== undefined && options.contextWindowTokens > 0
      ? effectiveContextTokens / options.contextWindowTokens
      : undefined
  const highWaterCrossed = occupancyRatio !== undefined && occupancyRatio >= highWaterRatio

  let mode: MicroCompactMode
  if (options.mode !== undefined) {
    mode = options.mode
  } else if (warmCacheGuardRequested) {
    if (cacheExpired) {
      mode = "idle_ttl"
    } else if (highWaterCrossed) {
      mode = "pressure"
    } else {
      mode = "sticky_only"
    }
  } else {
    mode = "pressure"
  }

  if (messages.length === 0) {
    return {
      messages,
      changed: false,
      mode,
      mutatedPrefix: false,
      disarmedByWarmCache: false,
      newlyCompactedIds: [],
      supersededReadIds: [],
      evictedReadPaths: [],
      replayedStickyIds: [],
      keptRecentToolIds: [],
      beforeTokens: 0,
      afterTokens: 0,
      savedTokens: 0
    }
  }

  const keepRecentRounds = Math.max(
    0,
    Math.floor(options.keepRecentRounds ?? DEFAULT_MICROCOMPACT_KEEP_RECENT_ROUNDS)
  )
  // When warm-cache guard triggers a batch pass (`cacheExpired` or `highWaterCrossed`) and caller did not
  // pin `keepRecentToolResults`, align `keepRecentTools` to `keepRecentRounds` so older tool outputs are
  // stubbed together in ONE clean pass rather than trickling 1 message per turn!
  const defaultKeepRecentTools =
    warmCacheGuardRequested && (cacheExpired || highWaterCrossed)
      ? Math.min(DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOLS, keepRecentRounds)
      : DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOLS
  const keepRecentTools = Math.max(
    0,
    Math.floor(options.keepRecentToolResults ?? defaultKeepRecentTools)
  )
  const minChars = Math.max(
    128,
    Math.floor(options.minCharsToCompact ?? DEFAULT_MICROCOMPACT_MIN_CHARS)
  )
  const supersededMinChars = Math.max(
    128,
    Math.floor(options.supersededReadMinChars ?? DEFAULT_SUPERSEDED_READ_MIN_CHARS)
  )
  const disarmedByWarmCache =
    mode !== "force" && mode !== "idle_ttl" && isCacheWarm && !highWaterCrossed
  const elideSupersededReads = options.elideSupersededReads !== false && !disarmedByWarmCache
  const defaultMinSavings =
    isCacheWarm && !highWaterCrossed
      ? DEFAULT_WARM_CACHE_MIN_SAVINGS_TOKENS
      : DEFAULT_MICROCOMPACT_MIN_SAVED_TOKENS
  const minSavedTokens = Math.max(
    0,
    Math.floor(options.minSavingsTokens ?? options.minSavedTokens ?? defaultMinSavings)
  )

  // Index paired ChatToolCall by toolCallId for target extraction
  const toolCallById = new Map<string, ChatToolCall>()
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        toolCallById.set(tc.id, tc)
      }
    }
  }

  const supersededReads = elideSupersededReads
    ? detectSupersededReads(messages, toolCallById, options.cwd)
    : new Map<number, SupersededReadInfo>()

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
    readonly normalizedReadPath?: string | undefined
    readonly readRange?: { readonly startLine: number; readonly endLine: number } | undefined
    readonly originalChars: number
    readonly stubContent: string
    readonly savedTokens: number
    readonly isDuplicateId: boolean
    readonly isSupersededRead: boolean
  }> = []

  const resolveEffectiveReadMeta = (
    msg: ChatMessage,
    pairedCall: ChatToolCall | undefined
  ): {
    readonly normalizedReadPath?: string | undefined
    readonly readRange?: { readonly startLine: number; readonly endLine: number } | undefined
  } => {
    const unwrapped = unwrapMicroCompactToolCall(pairedCall)
    const rawTool =
      (msg.toolName === "call_dynamic_tool" ? unwrapped.effectiveToolName : msg.toolName) ??
      unwrapped.effectiveToolName ??
      ""
    const cleanTool = rawTool.trim().toLowerCase()
    if (
      cleanTool !== "read" &&
      cleanTool !== "read_file" &&
      cleanTool !== "read_pdf" &&
      cleanTool !== "notebook_read"
    ) {
      return {}
    }
    const normPath = normalizeMicroCompactFilePath(extractRawFilePathFromCall(pairedCall), options.cwd)
    if (!normPath) return {}
    const contentLines = msg.content.length === 0 ? 0 : msg.content.split(/\r?\n/).length
    return {
      normalizedReadPath: normPath,
      readRange: parseReadLineRange(pairedCall, contentLines)
    }
  }

  for (const idx of compactableIndices) {
    const msg = messages[idx]!
    const callId = msg.toolCallId ?? `idx_${idx}`
    const isDuplicateId = msg.toolCallId !== undefined && (toolCallIdCounts.get(msg.toolCallId) ?? 0) > 1
    const isProtectedRecent = idx >= protectedRoundStartIndex || keptRecentSet.has(idx)
    const supersededInfo = supersededReads.get(idx)
    const isSupersededRead = supersededInfo !== undefined

    // Replay already-recorded sticky stubs for byte-identical KV prefix stability,
    // but guard against colliding provider-minted IDs (e.g. `call_0` repeated across rounds)
    // clobbering a different tool's output or a protected recent tool result.
    const sticky = state?.getStub(callId)
    if (
      sticky &&
      (!msg.toolName || sticky.toolName === msg.toolName) &&
      !(isDuplicateId && isProtectedRecent && !isSupersededRead)
    ) {
      if (msg.content !== sticky.stubContent || (msg.images && msg.images.length > 0)) {
        const { images: _dropped, ...rest } = msg
        nextMessages[idx] = { ...rest, content: sticky.stubContent }
        replayedStickyIds.push(callId)
      }
      continue
    }

    if (disarmedByWarmCache) continue
    if (!isSupersededRead) {
      if (mode === "sticky_only") continue
      if (isProtectedRecent) continue
    }
    if (isMicroCompactedMessage(msg)) continue

    const { baseContent, preservedBlocks } = splitPreservedToolAttachments(msg.content)
    const hasImages = Boolean(msg.images && msg.images.length > 0)
    const effectiveMinChars = isSupersededRead ? Math.min(minChars, supersededMinChars) : minChars
    if (baseContent.length < effectiveMinChars && !hasImages) continue

    const pairedCall = msg.toolCallId ? toolCallById.get(msg.toolCallId) : undefined
    const { stub: rawStub, target } = buildMicroCompactStub({
      toolName: msg.toolName ?? "tool",
      content: baseContent,
      pairedCall,
      imageCount: msg.images?.length,
      supersededBy: supersededInfo?.supersededBy
    })
    const stub =
      preservedBlocks.length > 0 ? `${rawStub}\n\n${preservedBlocks.join("\n\n")}` : rawStub
    const { images: _dropped, ...rest } = msg
    const stubMsg: ChatMessage = { ...rest, content: stub }
    const origTok = estimateMessageTokens(msg)
    const stubTok = estimateMessageTokens(stubMsg)
    if (stubTok >= origTok) continue

    const readMeta = !isFailedToolResultContent(msg.content)
      ? resolveEffectiveReadMeta(msg, pairedCall)
      : {}

    candidateReplacements.push({
      index: idx,
      toolCallId: callId,
      toolName: msg.toolName ?? "tool",
      ...(target !== undefined ? { target } : {}),
      ...(readMeta.normalizedReadPath !== undefined
        ? { normalizedReadPath: readMeta.normalizedReadPath }
        : {}),
      ...(readMeta.readRange !== undefined ? { readRange: readMeta.readRange } : {}),
      originalChars: msg.content.length,
      stubContent: stub,
      savedTokens: origTok - stubTok,
      isDuplicateId,
      isSupersededRead
    })
  }

  const normalCandidates = candidateReplacements.filter((c) => !c.isSupersededRead)
  const projectedNormalSavings = normalCandidates.reduce((acc, c) => acc + c.savedTokens, 0)
  const shouldApplyNormal =
    !disarmedByWarmCache &&
    normalCandidates.length > 0 &&
    (mode === "force" ||
      mode === "idle_ttl" ||
      highWaterCrossed ||
      projectedNormalSavings >= minSavedTokens)

  const newlyCompactedIds: Array<string> = []
  const supersededReadIds: Array<string> = []
  const compactedReadCandidates: Array<{
    readonly path: string
    readonly startLine: number
    readonly endLine: number
  }> = []
  for (const rep of candidateReplacements) {
    if (!rep.isSupersededRead && !shouldApplyNormal) continue
    const orig = nextMessages[rep.index]!
    const { images: _dropped, ...rest } = orig
    nextMessages[rep.index] = { ...rest, content: rep.stubContent }
    newlyCompactedIds.push(rep.toolCallId)
    if (rep.isSupersededRead) {
      supersededReadIds.push(rep.toolCallId)
    }
    if (rep.normalizedReadPath && rep.readRange) {
      compactedReadCandidates.push({
        path: rep.normalizedReadPath,
        startLine: rep.readRange.startLine,
        endLine: rep.readRange.endLine
      })
    }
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

  const changed = replayedStickyIds.length > 0 || newlyCompactedIds.length > 0
  const finalMessages = changed ? nextMessages : messages
  const afterTokens = changed ? estimateHistoryTokens(finalMessages) : beforeTokens

  // Compute evicted `read` file paths whose compacted line ranges are NOT fully covered by a
  // remaining un-compacted successful `read` in `finalMessages` (`qwen-code` `#4239` parity).
  const survivingReadsByPath = new Map<
    string,
    Array<{ readonly startLine: number; readonly endLine: number }>
  >()
  if (compactedReadCandidates.length > 0) {
    for (const msg of finalMessages) {
      if (msg.role !== "tool") continue
      if (isMicroCompactedMessage(msg) || isFailedToolResultContent(msg.content)) continue
      const pairedCall = msg.toolCallId ? toolCallById.get(msg.toolCallId) : undefined
      const meta = resolveEffectiveReadMeta(msg, pairedCall)
      if (!meta.normalizedReadPath || !meta.readRange) continue
      const list = survivingReadsByPath.get(meta.normalizedReadPath) ?? []
      list.push(meta.readRange)
      survivingReadsByPath.set(meta.normalizedReadPath, list)
    }
  }

  const evictedReadSet = new Set<string>()
  for (const cand of compactedReadCandidates) {
    const surviving = survivingReadsByPath.get(cand.path) ?? []
    const fullyCovered = surviving.some(
      (s) => s.startLine <= cand.startLine && s.endLine >= cand.endLine
    )
    if (!fullyCovered) {
      evictedReadSet.add(cand.path)
    }
  }
  const evictedReadPaths = [...evictedReadSet]
  if (evictedReadPaths.length > 0) {
    state?.recordEvictedReadPaths(evictedReadPaths)
    if (options.fileStateCache) {
      disarmEvictedReadCacheEntries(options.fileStateCache, evictedReadPaths, options.cwd)
    }
  }

  return {
    messages: finalMessages,
    changed,
    mode,
    mutatedPrefix: newlyCompactedIds.length > 0,
    disarmedByWarmCache,
    newlyCompactedIds,
    supersededReadIds,
    evictedReadPaths,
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
