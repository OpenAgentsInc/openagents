import path from "node:path"
import { isCompactionImmuneMessage } from "./boundaries.ts"
import { safeParseJsonObject } from "./sharedHelpers.ts"
import {
  MICROCOMPACT_OPEN_TAG,
  estimateMessageTokens,
  type CompactionMessageLike,
  type CompactionToolCallLike
} from "./types.ts"
export { MICROCOMPACT_OPEN_TAG }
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
      if (cache.delete(candidate)) disarmed.push(candidate)
    }
  }
  return disarmed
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
  const usageRatio = input.currentTokens / Math.max(1, input.contextWindowTokens)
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
export function isToolEligibleForMicroCompact(
  toolName: string | undefined,
  customEligible?: ReadonlySet<string> | undefined
): boolean {
  if (!toolName) return false
  const clean = toolName.trim().toLowerCase()
  if (clean.length === 0) return false
  if (customEligible) return customEligible.has(clean) || customEligible.has(toolName)
  if (DEFAULT_MICROCOMPACT_EXCLUDED_TOOLS.has(clean)) return false
  if (DEFAULT_MICROCOMPACT_ELIGIBLE_TOOLS.has(clean)) return true
  return clean.startsWith("mcp__") || clean.startsWith("mcp:")
}
export function isMicroCompactedMessage(message: CompactionMessageLike): boolean {
  return message.role === "tool" && message.content.includes(MICROCOMPACT_OPEN_TAG)
}
function pickFirstString(
  rec: Record<string, unknown>,
  keys: ReadonlyArray<string>
): string | undefined {
  for (const key of keys) {
    const v = rec[key]
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
  }
  return undefined
}
function extractToolTarget(call: CompactionToolCallLike | undefined): string | undefined {
  if (!call) return undefined
  const args = safeParseJsonObject(call.arguments)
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
  return raw ? raw.replace(/\s+/g, " ").slice(0, 96) : undefined
}
function extractSpillPath(content: string): string | undefined {
  const persisted = /<persisted-output\s+path="([^"]+)"/.exec(content)
  if (persisted?.[1]) return persisted[1]
  const tmpLog = /\/tmp\/oa-out-\d+\.log/.exec(content)
  return tmpLog?.[0] ?? undefined
}
function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}
export type SupersededReadReason = "edit" | "write" | "read"
export interface SupersededReadInfo {
  readonly supersededBy: SupersededReadReason
  readonly laterIndex: number
  readonly normalizedPath: string
}
export function normalizeMicroCompactFilePath(
  rawPath: string | undefined,
  cwd?: string
): string | undefined {
  if (!rawPath) return undefined
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) return undefined
  if (cwd && cwd.trim().length > 0) return path.resolve(cwd, trimmed)
  const normalized = path.posix.normalize(trimmed.replace(/\\/g, "/"))
  return normalized.startsWith("./") ? normalized.slice(2) : normalized
}
export function unwrapMicroCompactToolCall(call: CompactionToolCallLike | undefined): {
  readonly effectiveToolName?: string | undefined
  readonly args: Record<string, unknown>
} {
  if (!call) return { args: {} }
  const outer = safeParseJsonObject(call.arguments)
  if (call.name === "call_dynamic_tool") {
    const innerName = pickFirstString(outer, ["name", "tool", "tool_name"])
    const rawInnerArgs = outer["arguments"] ?? outer["input"] ?? outer["args"]
    const innerArgs =
      typeof rawInnerArgs === "string"
        ? safeParseJsonObject(rawInnerArgs)
        : typeof rawInnerArgs === "object" && rawInnerArgs !== null && !Array.isArray(rawInnerArgs)
          ? (rawInnerArgs as Record<string, unknown>)
          : {}
    return { effectiveToolName: innerName, args: innerArgs }
  }
  return { effectiveToolName: call.name, args: outer }
}
export function extractRawFilePathFromCall(
  call: CompactionToolCallLike | undefined
): string | undefined {
  return pickFirstString(unwrapMicroCompactToolCall(call).args, [
    "filePath",
    "file_path",
    "path",
    "notebook_path"
  ])
}
export function parseReadLineRange(
  call: CompactionToolCallLike | undefined,
  contentLineCount?: number
): { readonly startLine: number; readonly endLine: number } {
  const { args } = unwrapMicroCompactToolCall(call)
  const rawOffset =
    typeof args["offset"] === "number" && Number.isFinite(args["offset"])
      ? args["offset"]
      : undefined
  const rawLimit =
    typeof args["limit"] === "number" && Number.isFinite(args["limit"]) ? args["limit"] : undefined
  const startLine = Math.max(1, Math.floor(rawOffset ?? 1))
  const limit = Math.max(1, Math.floor(rawLimit ?? Math.max(250, contentLineCount ?? 250)))
  return { startLine, endLine: startLine + limit - 1 }
}
export function isFailedToolResultContent(content: string): boolean {
  const trimmed = content.trimStart()
  return (
    trimmed.startsWith("Error:") ||
    trimmed.startsWith("<tool_use_error>") ||
    trimmed.startsWith("Invalid arguments") ||
    trimmed.startsWith("Aborted ") ||
    trimmed.startsWith("Tool execution denied")
  )
}
export function detectSupersededReads(
  messages: ReadonlyArray<CompactionMessageLike>,
  toolCallById: ReadonlyMap<string, CompactionToolCallLike>,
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
    )
      continue
    const normPath = normalizeMicroCompactFilePath(extractRawFilePathFromCall(pairedCall), cwd)
    if (!normPath) continue
    const priorReads = priorReadsByFile.get(normPath)
    if (toolName === "edit" || toolName === "write" || toolName === "notebook_edit") {
      if (priorReads) {
        const reason: SupersededReadReason = toolName === "write" ? "write" : "edit"
        for (const prev of priorReads)
          superseded.set(prev.index, {
            supersededBy: reason,
            laterIndex: i,
            normalizedPath: normPath
          })
      }
      continue
    }
    const { startLine, endLine } = parseReadLineRange(pairedCall)
    if (priorReads) {
      for (const prev of priorReads) {
        if (prev.startLine <= endLine && startLine <= prev.endLine && !superseded.has(prev.index)) {
          superseded.set(prev.index, {
            supersededBy: "read",
            laterIndex: i,
            normalizedPath: normPath
          })
        }
      }
      priorReads.push({ index: i, startLine, endLine })
    } else {
      priorReadsByFile.set(normPath, [{ index: i, startLine, endLine }])
    }
  }
  return superseded
}
export function buildMicroCompactStub(input: {
  readonly toolName: string
  readonly content: string
  readonly pairedCall?: CompactionToolCallLike | undefined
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
  readonly anthropicContextManagement?:
    | { readonly edits: ReadonlyArray<AnthropicClearToolUsesEdit> }
    | undefined
}
export function buildCacheEditingMicroCompactPlan(
  messages: ReadonlyArray<CompactionMessageLike>,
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
  const triggerInputTokens = Math.max(1_024, Math.floor(options.triggerInputTokens ?? 32_000))
  const minChars = Math.max(
    128,
    Math.floor(options.minCharsToCompact ?? DEFAULT_MICROCOMPACT_MIN_CHARS)
  )
  const compactable: Array<{ readonly id: string; readonly tokens: number }> = []
  for (const msg of messages) {
    if (msg.role !== "tool" || !msg.toolCallId) continue
    if (!isToolEligibleForMicroCompact(msg.toolName, options.eligibleTools)) continue
    if (isCompactionImmuneMessage(msg) || isMicroCompactedMessage(msg)) continue
    if (msg.content.length < minChars && !(msg.images && msg.images.length > 0)) continue
    compactable.push({ id: msg.toolCallId, tokens: Math.max(0, estimateMessageTokens(msg) - 32) })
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
