/**
 * Layer 7 — Per-Tool Renderer Registry, Live Streaming Bash Tail,
 * CollapsedReadSearchGroup (700ms debounce), Blinking Active `●` Indicator,
 * Semantic Outcome Badges, and OpenTUI Renderable Builders.
 *
 * Thin barrel re-exporting all public symbols from `./renderers/*`.
 */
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
  normalizeToolName,
  parseToolArgsObject,
  resolveBadgeColor,
  resolveEffectiveVisualState,
  resolveToneColor,
  resolveToolDotColor,
  resolveToolStatusBadge,
  type AgentInlineTreeState,
  type AgentNestedToolEntry,
  type AskUserQuestionAnswerItem,
  type AskUserQuestionRenderInfo,
  type BashTailLine,
  type BashTailStats,
  type BlinkingIndicatorOptions,
  type LspToolRenderInfo,
  type McpToolRenderInfo,
  type PlanToolRenderInfo,
  type ReadToolRenderInfo,
  type ToolBadgeTone,
  type ToolOutcomeStatus,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolRenderLine,
  type ToolRenderPlan,
  type ToolRenderTone,
  type ToolRendererFn,
  type ToolStatusBadge,
  type ToolVisualState,
  type WebFetchRenderInfo,
  type WebSearchRenderInfo,
  type WebSearchResultItem
} from "./renderers/renderShared.ts"

export {
  BashTailBuffer,
  renderBashTool,
  renderSearchTool
} from "./renderers/shellRenderers.ts"

export {
  renderEditTool,
  renderNotebookTool,
  renderReadTool,
  renderWriteTool
} from "./renderers/fileDiffRenderers.ts"

export {
  renderAskUserQuestionTool,
  renderPlanModeTool,
  renderPlanTool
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
  renderLspTool,
  renderMcpTool,
  renderWebFetchTool,
  renderWebSearchTool
} from "./renderers/webAndMcpRenderers.ts"

export {
  ToolRendererRegistry,
  createDefaultToolRendererRegistry,
  defaultToolRendererRegistry,
  dispatchToolRenderer,
  renderToolCall
} from "./renderers/registry.ts"

export {
  CollapsedReadSearchGroup,
  createCollapsedReadSearchGroupRenderable,
  createToolCallRenderable,
  getReadSearchBurstCategory,
  isReadSearchBurstTool,
  partitionToolCallsWithBursts,
  type CollapsedReadSearchGroupOptions,
  type CollapsedReadSearchRenderPlan,
  type PartitionedToolSegment,
  type ReadSearchBurstCategory
} from "./renderers/burstAndRenderables.ts"
