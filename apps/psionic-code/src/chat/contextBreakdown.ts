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
export const MCP_TOOLS_WARNING_THRESHOLD_TOKENS = 10_000
export const INSTRUCTIONS_WARNING_THRESHOLD_TOKENS = 10_000

export interface ContextToolEntryInput {
  readonly name: string
  readonly serverName?: string | undefined
  readonly tokens?: number | undefined
  readonly chars?: number | undefined
  readonly definition?: unknown
}

export interface ContextInstructionEntryInput {
  readonly path: string
  readonly scope?: string | undefined
  readonly tokens?: number | undefined
  readonly chars?: number | undefined
  readonly content?: string | undefined
}

export interface ContextSkillEntryInput {
  readonly name: string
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

export interface ContextBreakdownReport {
  readonly model?: string | undefined
  readonly provider?: string | undefined
  readonly contextWindowTokens: number
  readonly usedTokens: number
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

function roundPercent(tokens: number, windowTokens: number): number {
  if (windowTokens <= 0 || tokens <= 0) return 0
  return Math.round((tokens / windowTokens) * 1000) / 10
}

function makeItemsWithPercent(
  rawItems: ReadonlyArray<{ readonly label: string; readonly detail?: string | undefined; readonly tokens: number }>,
  windowTokens: number
): ReadonlyArray<ContextBreakdownItem> {
  return [...rawItems]
    .filter((i) => i.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label))
    .map((item) => ({
      label: item.label,
      ...(item.detail !== undefined ? { detail: item.detail } : {}),
      tokens: item.tokens,
      percent: roundPercent(item.tokens, windowTokens)
    }))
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

  // 1. System Prompt
  const systemPromptTokens =
    typeof input.systemPrompt === "number"
      ? sanitizeTokenCount(input.systemPrompt)
      : typeof input.systemPrompt === "string"
        ? estimateContextTokensFromText(input.systemPrompt)
        : 0
  const systemPromptItems: Array<{ label: string; tokens: number }> =
    systemPromptTokens > 0 ? [{ label: "Base system prompt", tokens: systemPromptTokens }] : []

  // 2. Tool Definitions (built-in / workspace tools)
  let toolDefinitionTokens = 0
  const toolDefRawItems: Array<{ label: string; detail?: string | undefined; tokens: number }> = []
  if (typeof input.toolDefinitions === "number") {
    toolDefinitionTokens = sanitizeTokenCount(input.toolDefinitions)
  } else if (Array.isArray(input.toolDefinitions)) {
    for (const tool of input.toolDefinitions) {
      const tok = resolveEntryTokens(tool)
      toolDefinitionTokens += tok
      toolDefRawItems.push({ label: tool.name, tokens: tok })
    }
  }

  // 3. MCP Tools
  let mcpToolTokens = 0
  const mcpToolRawItems: Array<{ label: string; detail?: string | undefined; tokens: number }> = []
  if (typeof input.mcpTools === "number") {
    mcpToolTokens = sanitizeTokenCount(input.mcpTools)
  } else if (Array.isArray(input.mcpTools)) {
    for (const tool of input.mcpTools) {
      const tok = resolveEntryTokens(tool)
      mcpToolTokens += tok
      mcpToolRawItems.push({
        label: tool.name,
        ...(tool.serverName ? { detail: tool.serverName } : {}),
        tokens: tok
      })
    }
  }

  // 4. Memory / Instructions
  let memoryInstructionTokens = 0
  const memoryRawItems: Array<{ label: string; detail?: string | undefined; tokens: number }> = []
  if (typeof input.memoryInstructions === "number") {
    memoryInstructionTokens = sanitizeTokenCount(input.memoryInstructions)
  } else if (Array.isArray(input.memoryInstructions)) {
    for (const entry of input.memoryInstructions) {
      const tok = resolveEntryTokens(entry)
      memoryInstructionTokens += tok
      memoryRawItems.push({
        label: entry.path,
        ...(entry.scope ? { detail: entry.scope } : {}),
        tokens: tok
      })
    }
  }

  // 5. Skills
  let skillTokens = 0
  const skillRawItems: Array<{ label: string; tokens: number }> = []
  if (typeof input.skills === "number") {
    skillTokens = sanitizeTokenCount(input.skills)
  } else if (Array.isArray(input.skills)) {
    for (const skill of input.skills) {
      const tok = resolveEntryTokens(skill)
      skillTokens += tok
      skillRawItems.push({ label: skill.name, tokens: tok })
    }
  }

  // 6 & 7. Conversation Messages + Reasoning / Attachments
  let messageTokens = 0
  let reasoningAttachmentTokens = sanitizeTokenCount(input.reasoningTokens)
  const messageRawItems: Array<{ label: string; detail?: string | undefined; tokens: number }> = []
  const reasoningRawItems: Array<{ label: string; detail?: string | undefined; tokens: number }> = []

  if (reasoningAttachmentTokens > 0) {
    reasoningRawItems.push({ label: "Reasoning blocks", tokens: reasoningAttachmentTokens })
  }

  if (typeof input.messages === "number") {
    messageTokens = sanitizeTokenCount(input.messages)
  } else if (Array.isArray(input.messages)) {
    let userTokens = 0
    let assistantTokens = 0
    let toolResultTokens = 0
    let toolCallArgTokens = 0
    let systemMsgTokens = 0
    let messageReasoningTokens = 0
    let imageAttachmentTokens = 0
    let imageCount = 0

    for (const msg of input.messages) {
      const contentTok = estimateContextTokensFromText(msg.content) + 4
      if (msg.role === "user") {
        userTokens += contentTok
      } else if (msg.role === "assistant") {
        assistantTokens += contentTok
      } else if (msg.role === "tool") {
        toolResultTokens += contentTok
      } else {
        systemMsgTokens += contentTok
      }

      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const call of msg.toolCalls) {
          toolCallArgTokens +=
            estimateContextTokensFromText(call.name) +
            estimateContextTokensFromText(call.arguments) +
            4
        }
      }

      if (msg.reasoningContent && msg.reasoningContent.length > 0) {
        messageReasoningTokens += estimateContextTokensFromText(msg.reasoningContent)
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
          imageAttachmentTokens += est
        }
      }
    }

    messageTokens = userTokens + assistantTokens + toolResultTokens + toolCallArgTokens + systemMsgTokens
    if (userTokens > 0) messageRawItems.push({ label: "User messages", tokens: userTokens })
    if (assistantTokens > 0) messageRawItems.push({ label: "Assistant responses", tokens: assistantTokens })
    if (toolCallArgTokens > 0) messageRawItems.push({ label: "Tool calls", tokens: toolCallArgTokens })
    if (toolResultTokens > 0) messageRawItems.push({ label: "Tool outputs", tokens: toolResultTokens })
    if (systemMsgTokens > 0) messageRawItems.push({ label: "System notices", tokens: systemMsgTokens })

    if (messageReasoningTokens > 0) {
      reasoningAttachmentTokens += messageReasoningTokens
      reasoningRawItems.push({ label: "Message reasoning / thinking", tokens: messageReasoningTokens })
    }
    if (imageAttachmentTokens > 0) {
      reasoningAttachmentTokens += imageAttachmentTokens
      reasoningRawItems.push({
        label: `Image attachments (${imageCount})`,
        tokens: imageAttachmentTokens
      })
    }
  }

  if (typeof input.attachments === "number") {
    const extraAtt = sanitizeTokenCount(input.attachments)
    if (extraAtt > 0) {
      reasoningAttachmentTokens += extraAtt
      reasoningRawItems.push({ label: "Attachments", tokens: extraAtt })
    }
  } else if (Array.isArray(input.attachments)) {
    for (const att of input.attachments) {
      const tok = resolveEntryTokens(att)
      if (tok > 0) {
        reasoningAttachmentTokens += tok
        reasoningRawItems.push({
          label: att.label,
          ...(att.kind ? { detail: att.kind } : {}),
          tokens: tok
        })
      }
    }
  }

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

  const rawByCategory: Record<ContextCategoryId, {
    readonly tokens: number
    readonly gridTokens: number
    readonly items: ReadonlyArray<ContextBreakdownItem>
  }> = {
    system_prompt: {
      tokens: systemPromptTokens,
      gridTokens: systemPromptTokens,
      items: makeItemsWithPercent(systemPromptItems, contextWindowTokens)
    },
    tool_definitions: {
      tokens: toolDefinitionTokens,
      gridTokens: toolDefinitionTokens,
      items: makeItemsWithPercent(toolDefRawItems, contextWindowTokens)
    },
    mcp_tools: {
      tokens: mcpToolTokens,
      gridTokens: mcpToolTokens,
      items: makeItemsWithPercent(mcpToolRawItems, contextWindowTokens)
    },
    memory_instructions: {
      tokens: memoryInstructionTokens,
      gridTokens: memoryInstructionTokens,
      items: makeItemsWithPercent(memoryRawItems, contextWindowTokens)
    },
    skills: {
      tokens: skillTokens,
      gridTokens: skillTokens,
      items: makeItemsWithPercent(skillRawItems, contextWindowTokens)
    },
    messages: {
      tokens: messageTokens,
      gridTokens: messageTokens,
      items: makeItemsWithPercent(messageRawItems, contextWindowTokens)
    },
    reasoning_attachments: {
      tokens: reasoningAttachmentTokens,
      gridTokens: reasoningAttachmentTokens,
      items: makeItemsWithPercent(reasoningRawItems, contextWindowTokens)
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
    return {
      id,
      label: meta.label,
      shortLabel: meta.shortLabel,
      glyph: meta.glyph,
      colorToken: meta.colorToken,
      tokens: data.tokens,
      percent: roundPercent(data.tokens, contextWindowTokens),
      gridCells: gridApportionment.get(id) ?? 0,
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
