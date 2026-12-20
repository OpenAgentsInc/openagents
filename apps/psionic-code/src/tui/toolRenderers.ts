/**
 * Layer 7 — Per-Tool Renderer Registry, Live Streaming Bash Tail,
 * CollapsedReadSearchGroup (700ms debounce, VerbGroup preview, settled-run collapsing),
 * Blinking Active `●` Indicator (O(1) handles), Semantic Outcome Badges,
 * Safe ANSI SGR Parser, Multi-Edit Coalescing, and OpenTUI Renderable Builders.
 *
 * Thin barrel re-exporting all public symbols from `./renderers/*`.
 */
export {
  ansiSpansToStyledText,
  hasAnsiEscape,
  parseAnsiSgrSpans,
  parseAnsiSgrToStyledText,
  stripUnsafeAnsi,
  type AnsiStyledSpan,
  type ParseAnsiSgrOptions
} from "./renderers/ansiSgr.ts"

export {
  ACTIVE_INDICATOR_BLINK_MS,
  BlinkingIndicatorController,
  MAX_BASH_LIVE_TAIL_LINES,
  MAX_COLLAPSED_OUTPUT_LINES,
  MAX_EDIT_COLLAPSED_DIFF_LINES,
  MAX_MCP_HEADER_CHARS,
  MAX_VERBOSE_OUTPUT_LINES,
  MAX_WRITE_PREVIEW_LINES,
  MCP_LARGE_RESPONSE_TOKEN_THRESHOLD,
  READ_SEARCH_TARGET_DEBOUNCE_MS,
  buildFileLinkUrl,
  buildSyntaxTintedLine,
  formatCompactBytes,
  formatCompactDuration,
  formatCompactTokens,
  formatProgressBar,
  formatTruncationHint,
  getFriendlyToolName,
  nextToolExpansionMode,
  normalizeToolName,
  parseToolArgsObject,
  resolveBadgeColor,
  resolveEffectiveExpansionMode,
  resolveEffectiveVisualState,
  resolveToneColor,
  resolveToolDotColor,
  resolveToolStatusBadge,
  type AgentInlineTreeState,
  type AgentNestedToolEntry,
  type AskUserQuestionAnswerItem,
  type AskUserQuestionRenderInfo,
  type BackgroundTier,
  type BashTailLine,
  type BashTailStats,
  type BlinkingIndicatorOptions,
  type LspToolRenderInfo,
  type McpToolRenderInfo,
  type ReadToolRenderInfo,
  type ToolBadgeTone,
  type ToolCallBoxRenderable,
  type ToolCodePreviewBlock,
  type ToolExpansionMode,
  type ToolIndicatorHandle,
  type ToolOutcomeStatus,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderLine,
  type ToolRenderPlan,
  type ToolRenderTone,
  type ToolRenderableHandle,
  type ToolRendererFn,
  type ToolStatusBadge,
  type ToolStyledSpan,
  type ToolVisualState,
  type WebFetchRenderInfo,
  type WebSearchRenderInfo,
  type WebSearchResultItem
} from "./renderers/renderShared.ts"

export {
  BashTailBuffer,
  formatBashHeaderDisplay,
  renderBashTool,
  renderSearchTool,
  stripLeadingRunWord
} from "./renderers/shellRenderers.ts"

export {
  coalesceAdjacentFileEdits,
  renderCoalescedEditGroup,
  renderEditTool,
  renderNotebookTool,
  renderReadTool,
  renderWriteTool,
  type CoalescedEditGroup,
  type CoalescedToolItem
} from "./renderers/fileDiffRenderers.ts"

export {
  renderAskUserQuestionTool
} from "./renderers/planAndQuestionRenderers.ts"

export {
  renderAgentTool,
  renderCronTool,
  renderGenericTool,
  renderSilentAtRestTool,
  renderSkillTool,
  renderWorktreeTool
} from "./renderers/agentAndTaskRenderers.ts"

export {
  renderGenerateImageTool,
  renderLspTool,
  renderMcpTool,
  renderWebFetchTool,
  renderWebSearchTool
} from "./renderers/webAndMcpRenderers.ts"

export {
  MAX_CACHED_KEYS_PER_INPUT,
  ToolRendererRegistry,
  createDefaultToolRendererRegistry,
  defaultToolRendererRegistry,
  dispatchToolRenderer,
  renderToolCall
} from "./renderers/registry.ts"

export {
  CollapsedReadSearchGroup,
  createCollapsedReadSearchGroupRenderable,
  createCollapsedReadSearchGroupRenderableHandle,
  createSettledToolRunRenderable,
  createToolCallRenderable,
  createToolCallRenderableHandle,
  getReadSearchBurstCategory,
  isCollapsibleSettledTool,
  isReadSearchBurstTool,
  makeDeterministicGroupId,
  partitionSettledToolRuns,
  partitionToolCallsWithBursts,
  type CollapsedReadSearchGroupOptions,
  type CollapsedReadSearchRenderPlan,
  type CreateGroupRenderableOptions,
  type CreateToolCallRenderableOptions,
  type PartitionedToolSegment,
  type ReadSearchBurstCategory,
  type SettledToolRunCounts,
  type SettledToolSegment,
  type VerbGroupItem,
  type VerbGroupSection
} from "./renderers/burstAndRenderables.ts"
