/**
 * Pure `/context` token-budget breakdown calculator for Psionic Code v0.2 (`R2-11`).
 *
 * Breaks down context window usage across 9 canonical buckets:
 * 1. System Prompt
 * 2. Tool Definitions
 * 3. MCP Tools
 * 4. Memory / Instructions (`AGENTS.md` / `CLAUDE.md` / memory files)
 * 5. Skills
 * 6. Conversation Messages
 * 7. Reasoning / Attachments (thinking blocks, images, mid-turn attachments)
 * 8. Autocompact Buffer
 * 9. Free Space
 *
 * Produces exact token counts, percentages, itemized per-category tables, and
 * deterministic 100-cell (10x10) grid bucket assignments ready for Wave 2B `/context`
 * and Wave 3B `src/tui/contextModal.ts`.
 */
import {
  AUTO_COMPACT_THRESHOLD_RATIO,
  CONSERVATIVE_CHARS_PER_TOKEN,
  estimateConservativeTokensFromChars
} from "./compaction.ts"
import type { ChatMessage } from "./provider.ts"

export const CONTEXT_CATEGORY_IDS = [
  "system_prompt",
  "tool_definitions",
  "mcp_tools",
  "memory_instructions",
  "skills",
  "messages",
  "reasoning_attachments",
  "autocompact_buffer",
  "free_space"
] as const

export type ContextCategoryId = (typeof CONTEXT_CATEGORY_IDS)[number]

export interface ContextCategoryMeta {
  readonly id: ContextCategoryId
  readonly label: string
  readonly shortLabel: string
  readonly glyph: string
  readonly colorToken: string
}

export const CONTEXT_CATEGORY_META: Readonly<Record<ContextCategoryId, ContextCategoryMeta>> = {
  system_prompt: {
    id: "system_prompt",
    label: "System Prompt",
    shortLabel: "System",
    glyph: "⛁",
    colorToken: "accent"
  },
  tool_definitions: {
    id: "tool_definitions",
    label: "Tool Definitions",
    shortLabel: "Tools",
    glyph: "⛁",
    colorToken: "info"
  },
  mcp_tools: {
    id: "mcp_tools",
    label: "MCP Tools",
    shortLabel: "MCP",
    glyph: "⛁",
    colorToken: "mcp"
  },
  memory_instructions: {
    id: "memory_instructions",
    label: "Memory / Instructions",
    shortLabel: "Memory",
    glyph: "⛁",
    colorToken: "success"
  },
  skills: {
    id: "skills",
    label: "Skills",
    shortLabel: "Skills",
    glyph: "⛁",
    colorToken: "skill"
  },
  messages: {
    id: "messages",
    label: "Conversation Messages",
    shortLabel: "Messages",
    glyph: "⛀",
    colorToken: "primary"
  },
  reasoning_attachments: {
    id: "reasoning_attachments",
    label: "Reasoning / Attachments",
    shortLabel: "Reasoning",
    glyph: "⛀",
    colorToken: "warning"
  },
  autocompact_buffer: {
    id: "autocompact_buffer",
    label: "Autocompact Buffer",
    shortLabel: "Buffer",
    glyph: "⛝",
    colorToken: "muted"
  },
  free_space: {
    id: "free_space",
    label: "Free Space",
    shortLabel: "Free",
    glyph: "⛶",
    colorToken: "dim"
  }
}

export const DEFAULT_CONTEXT_GRID_SIZE = 100
export const DEFAULT_CONTEXT_GRID_COLS = 10
export const DEFAULT_IMAGE_ATTACHMENT_ESTIMATE_TOKENS = 1_200
export const DEFAULT_TOP_TOOLS_LIMIT = 10
export const MCP_TOOLS_WARNING_THRESHOLD_TOKENS = 10_000
export const INSTRUCTIONS_WARNING_THRESHOLD_TOKENS = 10_000

export const ACTIVE_INPUT_CATEGORY_IDS = [
  "system_prompt",
  "tool_definitions",
  "mcp_tools",
  "memory_instructions",
  "skills",
  "messages",
  "reasoning_attachments"
] as const

export type ActiveInputCategoryId = (typeof ACTIVE_INPUT_CATEGORY_IDS)[number]

export type CacheWireOrder = "tools_system_messages" | "system_tools_messages"
export type ContextWireProtocolHint = "anthropic" | "openai" | "openai-responses"

export interface ContextToolEntryInput {
  readonly name: string
  readonly serverName?: string | undefined
  readonly description?: string | undefined
  readonly parameters?: unknown
  readonly origin?: string | undefined
  readonly tokens?: number | undefined
  readonly chars?: number | undefined
  readonly definition?: unknown
}

export interface ContextInstructionEntryInput {
  readonly path: string
  readonly label?: string | undefined
  readonly scope?: string | undefined
  readonly tokens?: number | undefined
  readonly chars?: number | undefined
  readonly content?: string | undefined
}

export interface ContextSkillEntryInput {
  readonly name: string
  readonly description?: string | undefined
  readonly tokens?: number | undefined
  readonly chars?: number | undefined
  readonly content?: string | undefined
}

export interface ContextAttachmentEntryInput {
  readonly label: string
  readonly kind?: string | undefined
  readonly tokens?: number | undefined
  readonly chars?: number | undefined
  readonly content?: string | undefined
}

export interface ContextBreakdownInput {
  readonly contextWindowTokens: number
  readonly model?: string | undefined
  readonly provider?: string | undefined
  /** Optional explicit wire protocol (`"anthropic"` -> `Tools -> System -> Messages`, `"openai"` / `"openai-responses"` -> `System -> Tools -> Messages`). */
  readonly wireProtocol?: ContextWireProtocolHint | undefined
  /** Optional explicit cache wire order override. */
  readonly cacheWireOrder?: CacheWireOrder | undefined
  /** Exact provider-billed input tokens (`prompt_tokens` / `input_tokens`) for Hamilton largest-remainder scaling. */
  readonly providerInputTokens?: number | undefined
  /** Exact provider-billed output tokens (`completion_tokens` / `output_tokens`) for hidden-reasoning token recovery. */
  readonly providerOutputTokens?: number | undefined
  /** Optional explicit visible output + visible reasoning token estimate override when recovering hidden reasoning. */
  readonly visibleOutputTokensEstimate?: number | undefined
  /** Provider prompt-cache / prefix-cache hit tokens (`cache_read_input_tokens` / `cached_tokens`). */
  readonly cacheReadTokens?: number | undefined
  /** Alias for `cacheReadTokens` matching `ChatUsage.cachedInputTokens`. */
  readonly cachedInputTokens?: number | undefined
  /** Max tools surfaced in `toolAttribution.topTools` (default `10`). */
  readonly topToolsLimit?: number | undefined
  /** Base system prompt string or precomputed token count. */
  readonly systemPrompt?: string | number | undefined
  /** Built-in / system tool definitions (array or precomputed token count). */
  readonly toolDefinitions?: ReadonlyArray<ContextToolEntryInput> | number | undefined
  /** MCP server tool definitions (array or precomputed token count). */
  readonly mcpTools?: ReadonlyArray<ContextToolEntryInput> | number | undefined
  /** Instruction & memory files (`AGENTS.md`, `CLAUDE.md`, memory records) or token count. */
  readonly memoryInstructions?: ReadonlyArray<ContextInstructionEntryInput> | number | undefined
  /** Discovered/invoked skill entries or precomputed token count. */
  readonly skills?: ReadonlyArray<ContextSkillEntryInput> | number | undefined
  /** Conversation messages (`ChatMessage[]` or precomputed token count). */
  readonly messages?: ReadonlyArray<ChatMessage> | number | undefined
  /** Extra precomputed reasoning tokens (added to any `reasoningContent` found on `messages`). */
  readonly reasoningTokens?: number | undefined
  /** Extra attachment entries (images, files, mid-turn reminders, IDE selections, etc.). */
  readonly attachments?: ReadonlyArray<ContextAttachmentEntryInput> | number | undefined
  /** Auto-compact threshold ratio (default `AUTO_COMPACT_THRESHOLD_RATIO` = 0.85). */
  readonly autocompactThresholdRatio?: number | undefined
  /** Explicit reserved autocompact buffer tokens (overrides threshold ratio calculation). */
  readonly autocompactBufferTokens?: number | undefined
  /** Total cells in the visual grid (default `100` for a 10x10 grid). */
  readonly gridSize?: number | undefined
  /** Columns per grid row (default `10`). */
  readonly gridCols?: number | undefined
}

export interface ContextBreakdownItem {
  readonly label: string
  readonly detail?: string | undefined
  readonly tokens: number
  readonly percent: number
  readonly cachedTokens?: number | undefined
}

export interface ContextCategoryBreakdown {
  readonly id: ContextCategoryId
  readonly label: string
  readonly shortLabel: string
  readonly glyph: string
  readonly colorToken: string
  readonly tokens: number
  readonly percent: number
  readonly gridCells: number
  readonly cachedTokens: number
  readonly uncachedTokens: number
  readonly cacheHitRatio: number
  readonly items: ReadonlyArray<ContextBreakdownItem>
}

export interface ContextGridCell {
  readonly index: number
  readonly row: number
  readonly col: number
  readonly categoryId: ContextCategoryId
  readonly glyph: string
  readonly colorToken: string
}

export interface ContextToolSchemaItem {
  readonly name: string
  readonly origin: "builtin" | "mcp"
  readonly serverName?: string | undefined
  readonly tokens: number
  readonly percent: number
  readonly cachedTokens: number
}

export interface ContextToolSchemaAttribution {
  readonly builtinTokens: number
  readonly mcpTokens: number
  readonly totalToolSchemaTokens: number
  readonly builtinCount: number
  readonly mcpCount: number
  readonly topTools: ReadonlyArray<ContextToolSchemaItem>
}

export interface ContextHistoryBreakdown {
  readonly userTokens: number
  readonly assistantTextTokens: number
  readonly reasoningTokens: number
  readonly encryptedReasoningTokens: number
  readonly hiddenReasoningTokens: number
  readonly toolCallTokens: number
  readonly toolResultTokens: number
  readonly compactionSummaryTokens: number
  readonly systemNoticeTokens: number
  readonly imageAttachmentTokens: number
  readonly totalMessageTokens: number
  readonly totalReasoningAttachmentTokens: number
}

export interface ContextCacheStageSummary {
  readonly stage: "tools" | "system" | "messages"
  readonly totalTokens: number
  readonly cachedTokens: number
  readonly uncachedTokens: number
  readonly cacheHitRatio: number
}

export interface ContextCacheCategorySummary {
  readonly categoryId: ActiveInputCategoryId
  readonly stage: "tools" | "system" | "messages"
  readonly totalTokens: number
  readonly cachedTokens: number
  readonly uncachedTokens: number
  readonly cacheHitRatio: number
}

export interface ContextCacheAttribution {
  readonly wireOrder: CacheWireOrder
  readonly orderedStages:
    | readonly ["tools", "system", "messages"]
    | readonly ["system", "tools", "messages"]
  readonly requestedCacheReadTokens: number
  readonly cacheReadTokens: number
  readonly uncachedInputTokens: number
  readonly cacheHitRatio: number
  readonly cacheHitPercent: number
  readonly stages: ReadonlyArray<ContextCacheStageSummary>
  readonly byStage: {
    readonly tools: ContextCacheStageSummary
    readonly system: ContextCacheStageSummary
    readonly messages: ContextCacheStageSummary
  }
  readonly byCategory: ReadonlyArray<ContextCacheCategorySummary>
}

export interface ContextBreakdownReport {
  readonly model?: string | undefined
  readonly provider?: string | undefined
  readonly contextWindowTokens: number
  readonly usedTokens: number
  readonly rawEstimatedInputTokens: number
  readonly scaledToProviderInput: boolean
  readonly providerInputTokens?: number | undefined
  readonly providerOutputTokens?: number | undefined
  readonly visibleOutputTokensEstimate: number
  readonly hiddenReasoningTokens: number
  readonly reservedBufferTokens: number
  readonly freeTokens: number
  readonly overflowTokens: number
  readonly usedPercent: number
  readonly autocompactThresholdTokens: number
  readonly untilAutocompactTokens: number
  readonly untilAutocompactPercent: number
  readonly gridSize: number
  readonly gridCols: number
  readonly categories: ReadonlyArray<ContextCategoryBreakdown>
  readonly grid: ReadonlyArray<ContextGridCell>
  readonly toolAttribution: ContextToolSchemaAttribution
  readonly instructionFiles: ReadonlyArray<ContextBreakdownItem>
  readonly skillItems: ReadonlyArray<ContextBreakdownItem>
  readonly historyBreakdown: ContextHistoryBreakdown
  readonly cacheAttribution: ContextCacheAttribution
  readonly warnings: ReadonlyArray<string>
}

export function estimateContextTokensFromText(text: string): number {
  if (!text || text.length === 0) return 0
  return estimateConservativeTokensFromChars(text.length)
}

export function estimateContextTokensFromValue(value: unknown): number {
  if (value === undefined || value === null) return 0
  if (typeof value === "string") return estimateContextTokensFromText(value)
  try {
    return estimateConservativeTokensFromChars(JSON.stringify(value).length)
  } catch {
    return estimateConservativeTokensFromChars(String(value).length)
  }
}

function sanitizeTokenCount(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0
  return Math.round(raw)
}

function sanitizeNonNegativeInt(raw: number | undefined): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined
  return Math.max(0, Math.round(raw))
}

function resolveEntryTokens(entry: {
  readonly tokens?: number | undefined
  readonly chars?: number | undefined
  readonly content?: string | undefined
  readonly definition?: unknown
}): number {
  if (entry.tokens !== undefined) return sanitizeTokenCount(entry.tokens)
  if (entry.chars !== undefined) {
    return entry.chars > 0 ? Math.ceil(entry.chars / CONSERVATIVE_CHARS_PER_TOKEN) : 0
  }
  if (entry.content !== undefined) return estimateContextTokensFromText(entry.content)
  if (entry.definition !== undefined) return estimateContextTokensFromValue(entry.definition)
  return 0
}

function resolveToolSchemaTokens(tool: ContextToolEntryInput): number {
  if (tool.tokens !== undefined) return sanitizeTokenCount(tool.tokens)
  if (tool.chars !== undefined) {
    return tool.chars > 0 ? Math.ceil(tool.chars / CONSERVATIVE_CHARS_PER_TOKEN) : 0
  }
  if (tool.definition !== undefined) return estimateContextTokensFromValue(tool.definition)
  if (tool.description !== undefined || tool.parameters !== undefined) {
    return estimateContextTokensFromValue({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description ?? "",
        parameters: tool.parameters ?? { type: "object", properties: {} }
      }
    })
  }
  return 0
}

function resolveSkillEntryTokens(skill: ContextSkillEntryInput): number {
  if (skill.tokens !== undefined) return sanitizeTokenCount(skill.tokens)
  if (skill.chars !== undefined) {
    return skill.chars > 0 ? Math.ceil(skill.chars / CONSERVATIVE_CHARS_PER_TOKEN) : 0
  }
  let total = 0
  if (skill.description !== undefined && skill.description.trim().length > 0) {
    total += estimateContextTokensFromText(`- ${skill.name}: ${skill.description}`)
  }
  if (skill.content !== undefined && skill.content.length > 0) {
    total += estimateContextTokensFromText(skill.content)
  }
  return total
}

function isCompactionSummaryMessage(msg: ChatMessage): boolean {
  const trimmed = msg.content.trimStart()
  return (
    trimmed.startsWith("Compacted session summary:") ||
    trimmed.startsWith("Compacted mid-turn context:") ||
    trimmed.startsWith("<compaction_summary>") ||
    trimmed.startsWith("[Compacted conversation summary]")
  )
}

/**
 * Recover hidden provider output reasoning tokens (`max(0, providerOutputTokens - visibleEstimate)`).
 */
export function recoverHiddenReasoningTokens(
  providerOutputTokens: number | undefined,
  visibleTextAndReasoningEstimate: number
): number {
  const out = sanitizeNonNegativeInt(providerOutputTokens)
  if (out === undefined) return 0
  const vis = Math.max(0, Math.round(visibleTextAndReasoningEstimate))
  return Math.max(0, out - vis)
}

/**
 * Hamilton largest-fractional-remainder integer apportionment guaranteeing:
 * - Every returned element is a non-negative integer
 * - `sum(result) === targetTotal` when `targetTotal >= 0` and `(sum(weights) > 0 || fallbackIndex !== undefined)`
 * - Zero-weight entries remain `0` whenever `sum(weights) > 0`
 * - Deterministic tie-breaking by `(remainder DESC, rawWeight DESC, index ASC)`.
 */
export function apportionHamiltonIntegers(
  weights: ReadonlyArray<number>,
  targetTotal: number,
  fallbackIndex?: number
): Array<number> {
  const n = weights.length
  const target = Math.max(0, Math.round(targetTotal))
  if (n === 0) return []
  const result = new Array<number>(n).fill(0)
  if (target === 0) return result

  const cleanWeights = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0))
  const weightSum = cleanWeights.reduce((acc, w) => acc + w, 0)
  if (weightSum <= 0) {
    if (fallbackIndex !== undefined && fallbackIndex >= 0 && fallbackIndex < n) {
      result[fallbackIndex] = target
    }
    return result
  }

  const shares = cleanWeights.map((w, index) => {
    const exact = (w / weightSum) * target
    const floor = Math.floor(exact)
    return {
      index,
      weight: w,
      floor,
      remainder: exact - floor
    }
  })

  let allocated = 0
  for (const s of shares) {
    result[s.index] = s.floor
    allocated += s.floor
  }

  let residual = target - allocated
  if (residual > 0) {
    const candidates = shares
      .filter((s) => s.weight > 0)
      .sort((a, b) => b.remainder - a.remainder || b.weight - a.weight || a.index - b.index)
    let cursor = 0
    while (residual > 0 && candidates.length > 0) {
      const pick = candidates[cursor % candidates.length]!
      result[pick.index] = (result[pick.index] ?? 0) + 1
      residual -= 1
      cursor += 1
    }
  }

  return result
}

export function resolveCacheWireOrder(input: {
  readonly cacheWireOrder?: CacheWireOrder | undefined
  readonly wireProtocol?: ContextWireProtocolHint | undefined
  readonly provider?: string | undefined
  readonly model?: string | undefined
}): CacheWireOrder {
  if (input.cacheWireOrder) return input.cacheWireOrder
  if (input.wireProtocol === "anthropic") return "tools_system_messages"
  if (input.wireProtocol === "openai" || input.wireProtocol === "openai-responses") {
    return "system_tools_messages"
  }
  const prov = (input.provider ?? "").trim().toLowerCase()
  const model = (input.model ?? "").trim().toLowerCase()
  if (
    prov.includes("anthropic") ||
    model.startsWith("claude") ||
    model.startsWith("anthropic/")
  ) {
    return "tools_system_messages"
  }
  return "system_tools_messages"
}

const ANTHROPIC_WIRE_CATEGORIES: ReadonlyArray<{
  readonly categoryId: ActiveInputCategoryId
  readonly stage: "tools" | "system" | "messages"
}> = [
  { categoryId: "tool_definitions", stage: "tools" },
  { categoryId: "mcp_tools", stage: "tools" },
  { categoryId: "system_prompt", stage: "system" },
  { categoryId: "memory_instructions", stage: "system" },
  { categoryId: "skills", stage: "system" },
  { categoryId: "messages", stage: "messages" },
  { categoryId: "reasoning_attachments", stage: "messages" }
]

const OPENAI_WIRE_CATEGORIES: ReadonlyArray<{
  readonly categoryId: ActiveInputCategoryId
  readonly stage: "tools" | "system" | "messages"
}> = [
  { categoryId: "system_prompt", stage: "system" },
  { categoryId: "memory_instructions", stage: "system" },
  { categoryId: "skills", stage: "system" },
  { categoryId: "tool_definitions", stage: "tools" },
  { categoryId: "mcp_tools", stage: "tools" },
  { categoryId: "messages", stage: "messages" },
  { categoryId: "reasoning_attachments", stage: "messages" }
]

export function attributeCacheReadInWireOrder(params: {
  readonly wireOrder: CacheWireOrder
  readonly tokensByCategory: Readonly<Record<ActiveInputCategoryId, number>>
  readonly cacheReadTokens: number
}): ContextCacheAttribution {
  const requested = sanitizeTokenCount(params.cacheReadTokens)
  const totalInput = ACTIVE_INPUT_CATEGORY_IDS.reduce(
    (acc, id) => acc + Math.max(0, params.tokensByCategory[id]),
    0
  )
  let remaining = Math.min(totalInput, requested)

  const sequence =
    params.wireOrder === "tools_system_messages"
      ? ANTHROPIC_WIRE_CATEGORIES
      : OPENAI_WIRE_CATEGORIES
  const orderedStages: ContextCacheAttribution["orderedStages"] =
    params.wireOrder === "tools_system_messages"
      ? ["tools", "system", "messages"]
      : ["system", "tools", "messages"]

  const byCategory: Array<ContextCacheCategorySummary> = []
  const stageAcc: Record<"tools" | "system" | "messages", { total: number; cached: number }> = {
    tools: { total: 0, cached: 0 },
    system: { total: 0, cached: 0 },
    messages: { total: 0, cached: 0 }
  }

  for (const step of sequence) {
    const totalTokens = Math.max(0, params.tokensByCategory[step.categoryId])
    const cachedTokens = Math.min(totalTokens, remaining)
    remaining -= cachedTokens
    const uncachedTokens = totalTokens - cachedTokens
    const cacheHitRatio = totalTokens > 0 ? cachedTokens / totalTokens : 0
    byCategory.push({
      categoryId: step.categoryId,
      stage: step.stage,
      totalTokens,
      cachedTokens,
      uncachedTokens,
      cacheHitRatio
    })
    stageAcc[step.stage].total += totalTokens
    stageAcc[step.stage].cached += cachedTokens
  }

  const makeStageSummary = (stage: "tools" | "system" | "messages"): ContextCacheStageSummary => {
    const entry = stageAcc[stage]
    return {
      stage,
      totalTokens: entry.total,
      cachedTokens: entry.cached,
      uncachedTokens: entry.total - entry.cached,
      cacheHitRatio: entry.total > 0 ? entry.cached / entry.total : 0
    }
  }

  const byStage = {
    tools: makeStageSummary("tools"),
    system: makeStageSummary("system"),
    messages: makeStageSummary("messages")
  }
  const stages = orderedStages.map((s) => byStage[s])
  const effectiveCached = Math.min(totalInput, requested)
  const uncachedInputTokens = Math.max(0, totalInput - effectiveCached)
  const cacheHitRatio = totalInput > 0 ? effectiveCached / totalInput : 0
  const cacheHitPercent = Math.round(cacheHitRatio * 1000) / 10

  return {
    wireOrder: params.wireOrder,
    orderedStages,
    requestedCacheReadTokens: requested,
    cacheReadTokens: effectiveCached,
    uncachedInputTokens,
    cacheHitRatio,
    cacheHitPercent,
    stages,
    byStage,
    byCategory
  }
}

function roundPercent(tokens: number, windowTokens: number): number {
  if (windowTokens <= 0 || tokens <= 0) return 0
  return Math.round((tokens / windowTokens) * 1000) / 10
}

interface RawBucketItem {
  readonly label: string
  readonly detail?: string | undefined
  readonly tokens: number
}

function makeItemsWithPercentAndCache(
  rawItems: ReadonlyArray<RawBucketItem>,
  categoryTargetTokens: number,
  categoryCachedTokens: number,
  windowTokens: number,
  scaleItemsToTarget: boolean
): ReadonlyArray<ContextBreakdownItem> {
  if (rawItems.length === 0 || categoryTargetTokens <= 0) return []
  const scaledCounts = scaleItemsToTarget
    ? apportionHamiltonIntegers(
        rawItems.map((i) => i.tokens),
        categoryTargetTokens,
        0
      )
    : rawItems.map((i) => i.tokens)

  // Attribute categoryCachedTokens in wire declaration order before sorting by size for display
  let remCache = Math.min(categoryTargetTokens, Math.max(0, categoryCachedTokens))
  const hydrated = rawItems.map((item, idx) => {
    const tok = scaledCounts[idx] ?? 0
    const itemCached = Math.min(tok, remCache)
    remCache -= itemCached
    return {
      label: item.label,
      ...(item.detail !== undefined ? { detail: item.detail } : {}),
      tokens: tok,
      percent: roundPercent(tok, windowTokens),
      ...(categoryCachedTokens > 0 ? { cachedTokens: itemCached } : {})
    }
  })

  return hydrated
    .filter((i) => i.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label))
}

/**
 * Largest-remainder (Hamilton) apportionment guaranteeing:
 * - `sum(cells) === gridSize`
 * - Non-empty active categories with at least 0.5% usage get >= 1 cell when space permits
 * - Deterministic tie-breaking by canonical category order.
 */
function apportionGridCells(
  tokenCounts: ReadonlyArray<{ readonly id: ContextCategoryId; readonly tokens: number }>,
  gridSize: number
): Map<ContextCategoryId, number> {
  const result = new Map<ContextCategoryId, number>()
  for (const item of tokenCounts) {
    result.set(item.id, 0)
  }
  const total = tokenCounts.reduce((acc, item) => acc + Math.max(0, item.tokens), 0)
  if (gridSize <= 0) return result
  if (total <= 0) {
    result.set("free_space", gridSize)
    return result
  }

  const shares = tokenCounts.map((item, order) => {
    const exact = (Math.max(0, item.tokens) / total) * gridSize
    const floor = Math.floor(exact)
    return {
      id: item.id,
      order,
      tokens: item.tokens,
      floor,
      remainder: exact - floor
    }
  })

  let allocated = 0
  for (const s of shares) {
    result.set(s.id, s.floor)
    allocated += s.floor
  }

  let remaining = gridSize - allocated
  if (remaining > 0) {
    const sorted = [...shares]
      .filter((s) => s.tokens > 0)
      .sort((a, b) => b.remainder - a.remainder || b.tokens - a.tokens || a.order - b.order)
    let idx = 0
    while (remaining > 0 && sorted.length > 0) {
      const target = sorted[idx % sorted.length]!
      result.set(target.id, (result.get(target.id) ?? 0) + 1)
      remaining -= 1
      idx += 1
    }
  }

  return result
}

/**
 * Compute a complete `/context` token-budget breakdown and 100-cell visual grid.
 */
export function calculateContextBreakdown(input: ContextBreakdownInput): ContextBreakdownReport {
  const contextWindowTokens = Math.max(1, Math.round(input.contextWindowTokens))
  const gridSize = Math.max(1, Math.floor(input.gridSize ?? DEFAULT_CONTEXT_GRID_SIZE))
  const gridCols = Math.max(1, Math.floor(input.gridCols ?? DEFAULT_CONTEXT_GRID_COLS))
  const topToolsLimit = Math.max(1, Math.floor(input.topToolsLimit ?? DEFAULT_TOP_TOOLS_LIMIT))

  // 1. System Prompt
  const rawSystemPromptTokens =
    typeof input.systemPrompt === "number"
      ? sanitizeTokenCount(input.systemPrompt)
      : typeof input.systemPrompt === "string"
        ? estimateContextTokensFromText(input.systemPrompt)
        : 0
  const systemPromptItems: Array<RawBucketItem> =
    rawSystemPromptTokens > 0 ? [{ label: "Base system prompt", tokens: rawSystemPromptTokens }] : []

  // 2. Tool Definitions (built-in / workspace tools)
  let rawToolDefinitionTokens = 0
  let builtinToolCount = 0
  const toolDefRawItems: Array<RawBucketItem> = []
  if (typeof input.toolDefinitions === "number") {
    rawToolDefinitionTokens = sanitizeTokenCount(input.toolDefinitions)
    builtinToolCount = rawToolDefinitionTokens > 0 ? 1 : 0
  } else if (Array.isArray(input.toolDefinitions)) {
    builtinToolCount = input.toolDefinitions.length
    for (const tool of input.toolDefinitions) {
      const tok = resolveToolSchemaTokens(tool)
      rawToolDefinitionTokens += tok
      toolDefRawItems.push({ label: tool.name, tokens: tok })
    }
  }

  // 3. MCP Tools
  let rawMcpToolTokens = 0
  let mcpToolCount = 0
  const mcpToolRawItems: Array<RawBucketItem> = []
  if (typeof input.mcpTools === "number") {
    rawMcpToolTokens = sanitizeTokenCount(input.mcpTools)
    mcpToolCount = rawMcpToolTokens > 0 ? 1 : 0
  } else if (Array.isArray(input.mcpTools)) {
    mcpToolCount = input.mcpTools.length
    for (const tool of input.mcpTools) {
      const tok = resolveToolSchemaTokens(tool)
      rawMcpToolTokens += tok
      mcpToolRawItems.push({
        label: tool.name,
        ...(tool.serverName ? { detail: tool.serverName } : {}),
        tokens: tok
      })
    }
  }

  // 4. Memory / Instructions
  let rawMemoryInstructionTokens = 0
  const memoryRawItems: Array<RawBucketItem> = []
  if (typeof input.memoryInstructions === "number") {
    rawMemoryInstructionTokens = sanitizeTokenCount(input.memoryInstructions)
  } else if (Array.isArray(input.memoryInstructions)) {
    for (const entry of input.memoryInstructions) {
      const tok = resolveEntryTokens(entry)
      rawMemoryInstructionTokens += tok
      memoryRawItems.push({
        label: entry.label ?? entry.path,
        ...(entry.scope ? { detail: entry.scope } : {}),
        tokens: tok
      })
    }
  }

  // 5. Skills
  let rawSkillTokens = 0
  const skillRawItems: Array<RawBucketItem> = []
  if (typeof input.skills === "number") {
    rawSkillTokens = sanitizeTokenCount(input.skills)
  } else if (Array.isArray(input.skills)) {
    for (const skill of input.skills) {
      const tok = resolveSkillEntryTokens(skill)
      rawSkillTokens += tok
      skillRawItems.push({
        label: skill.name,
        ...(skill.content && skill.content.length > 0 ? { detail: "invoked" } : {}),
        tokens: tok
      })
    }
  }

  // 6 & 7. Conversation Messages + Reasoning / Attachments
  let rawMessageTokens = 0
  const explicitReasoningTokens = sanitizeTokenCount(input.reasoningTokens)
  let rawReasoningAttachmentTokens = explicitReasoningTokens
  const messageRawItems: Array<RawBucketItem> = []
  const reasoningRawItems: Array<RawBucketItem> = []

  if (explicitReasoningTokens > 0) {
    reasoningRawItems.push({ label: "Reasoning blocks", tokens: explicitReasoningTokens })
  }

  let rawUserTokens = 0
  let rawAssistantTextTokens = 0
  let rawToolResultTokens = 0
  let rawToolCallTokens = 0
  let rawCompactionSummaryTokens = 0
  let rawSystemMsgTokens = 0
  let rawMessageReasoningTokens = 0
  let rawEncryptedReasoningTokens = 0
  let rawImageAttachmentTokens = 0
  let imageCount = 0

  if (typeof input.messages === "number") {
    rawMessageTokens = sanitizeTokenCount(input.messages)
    rawUserTokens = rawMessageTokens
  } else if (Array.isArray(input.messages)) {
    for (const msg of input.messages) {
      const contentTok = estimateContextTokensFromText(msg.content) + 4
      if (isCompactionSummaryMessage(msg)) {
        rawCompactionSummaryTokens += contentTok
      } else if (msg.role === "user") {
        rawUserTokens += contentTok
      } else if (msg.role === "assistant") {
        rawAssistantTextTokens += contentTok
      } else if (msg.role === "tool") {
        rawToolResultTokens += contentTok
      } else {
        rawSystemMsgTokens += contentTok
      }

      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const call of msg.toolCalls) {
          rawToolCallTokens +=
            estimateContextTokensFromText(call.name) +
            estimateContextTokensFromText(call.arguments) +
            4
        }
      }

      if (msg.reasoningContent && msg.reasoningContent.length > 0) {
        rawMessageReasoningTokens += estimateContextTokensFromText(msg.reasoningContent)
      }

      if (msg.reasoningEncryptedContent && msg.reasoningEncryptedContent.length > 0) {
        rawEncryptedReasoningTokens += estimateContextTokensFromText(msg.reasoningEncryptedContent)
      }

      if (msg.images && msg.images.length > 0) {
        for (const img of msg.images) {
          imageCount += 1
          const bytes = Math.floor((img.dataBase64.length * 3) / 4)
          // Multimodal image token estimate scaled gently by byte size (bounded 800..3000)
          const est = Math.max(
            800,
            Math.min(3_000, Math.round(DEFAULT_IMAGE_ATTACHMENT_ESTIMATE_TOKENS + bytes / 2_000))
          )
          rawImageAttachmentTokens += est
        }
      }
    }

    rawMessageTokens =
      rawUserTokens +
      rawAssistantTextTokens +
      rawToolResultTokens +
      rawToolCallTokens +
      rawCompactionSummaryTokens +
      rawSystemMsgTokens

    if (rawUserTokens > 0) messageRawItems.push({ label: "User messages", tokens: rawUserTokens })
    if (rawAssistantTextTokens > 0) {
      messageRawItems.push({ label: "Assistant responses", tokens: rawAssistantTextTokens })
    }
    if (rawToolCallTokens > 0) {
      messageRawItems.push({ label: "Tool calls", tokens: rawToolCallTokens })
    }
    if (rawToolResultTokens > 0) {
      messageRawItems.push({ label: "Tool outputs", tokens: rawToolResultTokens })
    }
    if (rawCompactionSummaryTokens > 0) {
      messageRawItems.push({
        label: "Compaction summaries",
        tokens: rawCompactionSummaryTokens
      })
    }
    if (rawSystemMsgTokens > 0) {
      messageRawItems.push({ label: "System notices", tokens: rawSystemMsgTokens })
    }

    if (rawMessageReasoningTokens > 0) {
      rawReasoningAttachmentTokens += rawMessageReasoningTokens
      reasoningRawItems.push({
        label: "Message reasoning / thinking",
        tokens: rawMessageReasoningTokens
      })
    }
    if (rawEncryptedReasoningTokens > 0) {
      rawReasoningAttachmentTokens += rawEncryptedReasoningTokens
      reasoningRawItems.push({
        label: "Encrypted reasoning state",
        tokens: rawEncryptedReasoningTokens
      })
    }
    if (rawImageAttachmentTokens > 0) {
      rawReasoningAttachmentTokens += rawImageAttachmentTokens
      reasoningRawItems.push({
        label: `Image attachments (${imageCount})`,
        tokens: rawImageAttachmentTokens
      })
    }
  }

  if (typeof input.attachments === "number") {
    const extraAtt = sanitizeTokenCount(input.attachments)
    if (extraAtt > 0) {
      rawReasoningAttachmentTokens += extraAtt
      reasoningRawItems.push({ label: "Attachments", tokens: extraAtt })
    }
  } else if (Array.isArray(input.attachments)) {
    for (const att of input.attachments) {
      const tok = resolveEntryTokens(att)
      if (tok > 0) {
        rawReasoningAttachmentTokens += tok
        reasoningRawItems.push({
          label: att.label,
          ...(att.kind ? { detail: att.kind } : {}),
          tokens: tok
        })
      }
    }
  }

  // Hidden output reasoning token recovery (`max(0, providerOutputTokens - visibleTextAndReasoningEstimate)`)
  const defaultVisibleOutputEstimate =
    rawAssistantTextTokens +
    rawToolCallTokens +
    rawMessageReasoningTokens +
    explicitReasoningTokens
  const visibleOutputTokensEstimate =
    input.visibleOutputTokensEstimate !== undefined
      ? sanitizeTokenCount(input.visibleOutputTokensEstimate)
      : defaultVisibleOutputEstimate
  const exactProviderOutputTokens = sanitizeNonNegativeInt(input.providerOutputTokens)
  const hiddenReasoningTokens = recoverHiddenReasoningTokens(
    exactProviderOutputTokens,
    visibleOutputTokensEstimate
  )

  const exactProviderInputTokens = sanitizeNonNegativeInt(input.providerInputTokens)
  if (exactProviderInputTokens === undefined && hiddenReasoningTokens > 0) {
    rawReasoningAttachmentTokens += hiddenReasoningTokens
    reasoningRawItems.push({
      label: "Hidden output reasoning",
      tokens: hiddenReasoningTokens
    })
  }

  const rawActiveWeights: ReadonlyArray<number> = [
    rawSystemPromptTokens,
    rawToolDefinitionTokens,
    rawMcpToolTokens,
    rawMemoryInstructionTokens,
    rawSkillTokens,
    rawMessageTokens,
    rawReasoningAttachmentTokens
  ]
  const rawEstimatedInputTokens = rawActiveWeights.reduce((acc, n) => acc + n, 0)

  // Hamilton largest-fractional-remainder scaling to exact `providerInputTokens` when available
  const scaledToProviderInput = exactProviderInputTokens !== undefined
  const scaledActiveCounts = scaledToProviderInput
    ? apportionHamiltonIntegers(
        rawActiveWeights,
        exactProviderInputTokens,
        // Fallback bucket when providerInputTokens > 0 on empty local estimate: `messages` (idx 5)
        5
      )
    : [...rawActiveWeights]

  const systemPromptTokens = scaledActiveCounts[0] ?? 0
  const toolDefinitionTokens = scaledActiveCounts[1] ?? 0
  const mcpToolTokens = scaledActiveCounts[2] ?? 0
  const memoryInstructionTokens = scaledActiveCounts[3] ?? 0
  const skillTokens = scaledActiveCounts[4] ?? 0
  const messageTokens = scaledActiveCounts[5] ?? 0
  const reasoningAttachmentTokens = scaledActiveCounts[6] ?? 0

  // Scale conversation history sub-buckets via Hamilton rounding so they sum to `messageTokens`
  const scaledMsgSubBuckets = scaledToProviderInput
    ? apportionHamiltonIntegers(
        [
          rawUserTokens,
          rawAssistantTextTokens,
          rawToolCallTokens,
          rawToolResultTokens,
          rawCompactionSummaryTokens,
          rawSystemMsgTokens
        ],
        messageTokens,
        0
      )
    : [
        rawUserTokens,
        rawAssistantTextTokens,
        rawToolCallTokens,
        rawToolResultTokens,
        rawCompactionSummaryTokens,
        rawSystemMsgTokens
      ]

  const scaledReasoningSubBuckets = scaledToProviderInput
    ? apportionHamiltonIntegers(
        [
          explicitReasoningTokens + rawMessageReasoningTokens,
          rawEncryptedReasoningTokens,
          rawImageAttachmentTokens,
          Math.max(
            0,
            rawReasoningAttachmentTokens -
              (explicitReasoningTokens +
                rawMessageReasoningTokens +
                rawEncryptedReasoningTokens +
                rawImageAttachmentTokens)
          )
        ],
        reasoningAttachmentTokens,
        0
      )
    : [
        explicitReasoningTokens + rawMessageReasoningTokens,
        rawEncryptedReasoningTokens,
        rawImageAttachmentTokens,
        0
      ]

  // Provider wire-order prompt cache (`cacheReadTokens`) attribution
  const wireOrder = resolveCacheWireOrder({
    cacheWireOrder: input.cacheWireOrder,
    wireProtocol: input.wireProtocol,
    provider: input.provider,
    model: input.model
  })
  const requestedCacheRead =
    input.cacheReadTokens !== undefined
      ? sanitizeTokenCount(input.cacheReadTokens)
      : sanitizeTokenCount(input.cachedInputTokens)

  const tokensByActiveCategory: Record<ActiveInputCategoryId, number> = {
    system_prompt: systemPromptTokens,
    tool_definitions: toolDefinitionTokens,
    mcp_tools: mcpToolTokens,
    memory_instructions: memoryInstructionTokens,
    skills: skillTokens,
    messages: messageTokens,
    reasoning_attachments: reasoningAttachmentTokens
  }
  const cacheAttribution = attributeCacheReadInWireOrder({
    wireOrder,
    tokensByCategory: tokensByActiveCategory,
    cacheReadTokens: requestedCacheRead
  })
  const cachedByCat = new Map<ContextCategoryId, number>(
    cacheAttribution.byCategory.map((c) => [c.categoryId, c.cachedTokens])
  )

  // 8 & 9. Autocompact Buffer & Free Space
  const usedTokens =
    systemPromptTokens +
    toolDefinitionTokens +
    mcpToolTokens +
    memoryInstructionTokens +
    skillTokens +
    messageTokens +
    reasoningAttachmentTokens

  const ratio =
    typeof input.autocompactThresholdRatio === "number" &&
    Number.isFinite(input.autocompactThresholdRatio) &&
    input.autocompactThresholdRatio > 0 &&
    input.autocompactThresholdRatio <= 1
      ? input.autocompactThresholdRatio
      : AUTO_COMPACT_THRESHOLD_RATIO

  const reservedBufferTokens =
    input.autocompactBufferTokens !== undefined
      ? Math.min(contextWindowTokens, sanitizeTokenCount(input.autocompactBufferTokens))
      : Math.max(0, Math.round(contextWindowTokens * (1 - ratio)))

  const autocompactThresholdTokens = Math.max(0, contextWindowTokens - reservedBufferTokens)
  const freeTokens = Math.max(0, contextWindowTokens - usedTokens - reservedBufferTokens)
  const overflowTokens = Math.max(0, usedTokens + reservedBufferTokens - contextWindowTokens)
  const usedPercent = roundPercent(usedTokens, contextWindowTokens)
  const untilAutocompactTokens = Math.max(0, autocompactThresholdTokens - usedTokens)
  const untilAutocompactPercent = roundPercent(untilAutocompactTokens, contextWindowTokens)

  // Effective buffer tokens displayed in the window grid (shrinks only if usedTokens eats into buffer)
  const visibleBufferTokens =
    usedTokens >= contextWindowTokens
      ? 0
      : Math.min(reservedBufferTokens, Math.max(0, contextWindowTokens - usedTokens))

  const toolDefItems = makeItemsWithPercentAndCache(
    toolDefRawItems,
    toolDefinitionTokens,
    cachedByCat.get("tool_definitions") ?? 0,
    contextWindowTokens,
    scaledToProviderInput
  )
  const mcpToolItems = makeItemsWithPercentAndCache(
    mcpToolRawItems,
    mcpToolTokens,
    cachedByCat.get("mcp_tools") ?? 0,
    contextWindowTokens,
    scaledToProviderInput
  )
  const instructionItems = makeItemsWithPercentAndCache(
    memoryRawItems,
    memoryInstructionTokens,
    cachedByCat.get("memory_instructions") ?? 0,
    contextWindowTokens,
    scaledToProviderInput
  )
  const skillItems = makeItemsWithPercentAndCache(
    skillRawItems,
    skillTokens,
    cachedByCat.get("skills") ?? 0,
    contextWindowTokens,
    scaledToProviderInput
  )

  const rawByCategory: Record<
    ContextCategoryId,
    {
      readonly tokens: number
      readonly gridTokens: number
      readonly items: ReadonlyArray<ContextBreakdownItem>
    }
  > = {
    system_prompt: {
      tokens: systemPromptTokens,
      gridTokens: systemPromptTokens,
      items: makeItemsWithPercentAndCache(
        systemPromptItems,
        systemPromptTokens,
        cachedByCat.get("system_prompt") ?? 0,
        contextWindowTokens,
        scaledToProviderInput
      )
    },
    tool_definitions: {
      tokens: toolDefinitionTokens,
      gridTokens: toolDefinitionTokens,
      items: toolDefItems
    },
    mcp_tools: {
      tokens: mcpToolTokens,
      gridTokens: mcpToolTokens,
      items: mcpToolItems
    },
    memory_instructions: {
      tokens: memoryInstructionTokens,
      gridTokens: memoryInstructionTokens,
      items: instructionItems
    },
    skills: {
      tokens: skillTokens,
      gridTokens: skillTokens,
      items: skillItems
    },
    messages: {
      tokens: messageTokens,
      gridTokens: messageTokens,
      items: makeItemsWithPercentAndCache(
        messageRawItems,
        messageTokens,
        cachedByCat.get("messages") ?? 0,
        contextWindowTokens,
        scaledToProviderInput
      )
    },
    reasoning_attachments: {
      tokens: reasoningAttachmentTokens,
      gridTokens: reasoningAttachmentTokens,
      items: makeItemsWithPercentAndCache(
        reasoningRawItems,
        reasoningAttachmentTokens,
        cachedByCat.get("reasoning_attachments") ?? 0,
        contextWindowTokens,
        scaledToProviderInput
      )
    },
    autocompact_buffer: {
      tokens: reservedBufferTokens,
      gridTokens: visibleBufferTokens,
      items: []
    },
    free_space: {
      tokens: freeTokens,
      gridTokens: freeTokens,
      items: []
    }
  }

  const gridApportionment = apportionGridCells(
    CONTEXT_CATEGORY_IDS.map((id) => ({ id, tokens: rawByCategory[id].gridTokens })),
    gridSize
  )

  const categories: Array<ContextCategoryBreakdown> = CONTEXT_CATEGORY_IDS.map((id) => {
    const meta = CONTEXT_CATEGORY_META[id]
    const data = rawByCategory[id]
    const catCached = Math.min(data.tokens, cachedByCat.get(id) ?? 0)
    const catUncached = Math.max(0, data.tokens - catCached)
    const catHitRatio = data.tokens > 0 ? catCached / data.tokens : 0
    return {
      id,
      label: meta.label,
      shortLabel: meta.shortLabel,
      glyph: meta.glyph,
      colorToken: meta.colorToken,
      tokens: data.tokens,
      percent: roundPercent(data.tokens, contextWindowTokens),
      gridCells: gridApportionment.get(id) ?? 0,
      cachedTokens: catCached,
      uncachedTokens: catUncached,
      cacheHitRatio: catHitRatio,
      items: data.items
    }
  })

  const grid: Array<ContextGridCell> = []
  for (const cat of categories) {
    for (let i = 0; i < cat.gridCells; i += 1) {
      const index = grid.length
      grid.push({
        index,
        row: Math.floor(index / gridCols),
        col: index % gridCols,
        categoryId: cat.id,
        glyph: cat.glyph,
        colorToken: cat.colorToken
      })
    }
  }

  const combinedTopTools: Array<ContextToolSchemaItem> = [
    ...toolDefItems.map((it): ContextToolSchemaItem => ({
      name: it.label,
      origin: "builtin",
      tokens: it.tokens,
      percent: it.percent,
      cachedTokens: it.cachedTokens ?? 0
    })),
    ...mcpToolItems.map((it): ContextToolSchemaItem => ({
      name: it.label,
      origin: "mcp",
      ...(it.detail !== undefined ? { serverName: it.detail } : {}),
      tokens: it.tokens,
      percent: it.percent,
      cachedTokens: it.cachedTokens ?? 0
    }))
  ]
    .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name))
    .slice(0, topToolsLimit)

  const toolAttribution: ContextToolSchemaAttribution = {
    builtinTokens: toolDefinitionTokens,
    mcpTokens: mcpToolTokens,
    totalToolSchemaTokens: toolDefinitionTokens + mcpToolTokens,
    builtinCount: builtinToolCount,
    mcpCount: mcpToolCount,
    topTools: combinedTopTools
  }

  const historyBreakdown: ContextHistoryBreakdown = {
    userTokens: scaledMsgSubBuckets[0] ?? 0,
    assistantTextTokens: scaledMsgSubBuckets[1] ?? 0,
    toolCallTokens: scaledMsgSubBuckets[2] ?? 0,
    toolResultTokens: scaledMsgSubBuckets[3] ?? 0,
    compactionSummaryTokens: scaledMsgSubBuckets[4] ?? 0,
    systemNoticeTokens: scaledMsgSubBuckets[5] ?? 0,
    reasoningTokens: scaledReasoningSubBuckets[0] ?? 0,
    encryptedReasoningTokens: scaledReasoningSubBuckets[1] ?? 0,
    imageAttachmentTokens: scaledReasoningSubBuckets[2] ?? 0,
    hiddenReasoningTokens,
    totalMessageTokens: messageTokens,
    totalReasoningAttachmentTokens: reasoningAttachmentTokens
  }

  const warnings: Array<string> = []
  if (usedTokens > contextWindowTokens) {
    warnings.push(
      `Context usage (${formatCompactTokens(usedTokens)}) exceeds context window (${formatCompactTokens(contextWindowTokens)}). Run /compact immediately.`
    )
  } else if (usedTokens >= autocompactThresholdTokens && autocompactThresholdTokens > 0) {
    warnings.push(
      `Context usage (${usedPercent.toFixed(1)}%) has reached the autocompact threshold (${Math.round(ratio * 100)}%).`
    )
  } else if (usedPercent >= 75) {
    warnings.push(
      `Context usage is high (${usedPercent.toFixed(1)}% — ${formatCompactTokens(untilAutocompactTokens)} tokens until autocompact).`
    )
  }
  if (mcpToolTokens >= MCP_TOOLS_WARNING_THRESHOLD_TOKENS) {
    warnings.push(
      `MCP tool definitions consume ${formatCompactTokens(mcpToolTokens)} tokens. Disable unused MCP servers via /mcp to reclaim context.`
    )
  }
  if (memoryInstructionTokens >= INSTRUCTIONS_WARNING_THRESHOLD_TOKENS) {
    warnings.push(
      `Instruction / memory files consume ${formatCompactTokens(memoryInstructionTokens)} tokens. Trim large AGENTS.md/CLAUDE.md files if context feels tight.`
    )
  }

  return {
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.provider !== undefined ? { provider: input.provider } : {}),
    contextWindowTokens,
    usedTokens,
    rawEstimatedInputTokens,
    scaledToProviderInput,
    ...(exactProviderInputTokens !== undefined
      ? { providerInputTokens: exactProviderInputTokens }
      : {}),
    ...(exactProviderOutputTokens !== undefined
      ? { providerOutputTokens: exactProviderOutputTokens }
      : {}),
    visibleOutputTokensEstimate,
    hiddenReasoningTokens,
    reservedBufferTokens,
    freeTokens,
    overflowTokens,
    usedPercent,
    autocompactThresholdTokens,
    untilAutocompactTokens,
    untilAutocompactPercent,
    gridSize,
    gridCols,
    categories,
    grid,
    toolAttribution,
    instructionFiles: instructionItems,
    skillItems,
    historyBreakdown,
    cacheAttribution,
    warnings
  }
}

export function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`
  }
  if (tokens >= 10_000) {
    return `${(tokens / 1_000).toFixed(1)}k`
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(2)}k`
  }
  return `${tokens}`
}

/**
 * Format a `ContextBreakdownReport` as plain text with a 10x10 glyph grid,
 * per-category table, and top itemized consumers for non-modal `/context` output.
 */
export function formatContextBreakdownText(
  report: ContextBreakdownReport,
  options: { readonly maxItemsPerCategory?: number | undefined } = {}
): string {
  const maxItems = options.maxItemsPerCategory ?? 5
  const headerModel = report.model ? ` · ${report.model}` : ""
  const lines: Array<string> = [
    `Context Usage${headerModel}: ${formatCompactTokens(report.usedTokens)} / ${formatCompactTokens(report.contextWindowTokens)} tokens (${report.usedPercent.toFixed(1)}%)`,
    `Until autocompact: ${formatCompactTokens(report.untilAutocompactTokens)} tokens (${report.untilAutocompactPercent.toFixed(1)}%)`
  ]
  if (report.cacheAttribution.requestedCacheReadTokens > 0) {
    const orderLabel =
      report.cacheAttribution.wireOrder === "tools_system_messages"
        ? "Tools -> System -> Messages"
        : "System -> Tools -> Messages"
    lines.push(
      `Prompt cache (${orderLabel}): ${formatCompactTokens(report.cacheAttribution.cacheReadTokens)} / ${formatCompactTokens(report.usedTokens)} cached (${report.cacheAttribution.cacheHitPercent.toFixed(1)}%)`
    )
  }
  if (report.hiddenReasoningTokens > 0) {
    lines.push(
      `Hidden reasoning: ${formatCompactTokens(report.hiddenReasoningTokens)} output tokens`
    )
  }

  // Render 10x10 grid
  lines.push("")
  for (let row = 0; row * report.gridCols < report.grid.length; row += 1) {
    const start = row * report.gridCols
    const slice = report.grid.slice(start, start + report.gridCols)
    lines.push(`  ${slice.map((c) => c.glyph).join(" ")}`)
  }

  lines.push("")
  lines.push("Category breakdown:")
  for (const cat of report.categories) {
    const labelCol = cat.label.padEnd(24)
    const tokCol = formatCompactTokens(cat.tokens).padStart(7)
    const pctCol = `${cat.percent.toFixed(1)}%`.padStart(6)
    lines.push(`  ${cat.glyph} ${labelCol} ${tokCol} tokens (${pctCol}) [${cat.gridCells} cells]`)
  }

  // Itemized top contributors for non-empty categories
  const itemizedCats = report.categories.filter((c) => c.items.length > 0 && c.id !== "system_prompt")
  if (itemizedCats.length > 0) {
    lines.push("")
    lines.push("Top items:")
    for (const cat of itemizedCats) {
      lines.push(`  ${cat.label}:`)
      for (const item of cat.items.slice(0, maxItems)) {
        const detail = item.detail ? ` (${item.detail})` : ""
        lines.push(
          `    - ${item.label}${detail}: ${formatCompactTokens(item.tokens)} tokens (${item.percent.toFixed(1)}%)`
        )
      }
      if (cat.items.length > maxItems) {
        lines.push(`    … (+${cat.items.length - maxItems} more)`)
      }
    }
  }

  if (report.warnings.length > 0) {
    lines.push("")
    lines.push("Advisories:")
    for (const warning of report.warnings) {
      lines.push(`  ! ${warning}`)
    }
  }

  return lines.join("\n")
}
