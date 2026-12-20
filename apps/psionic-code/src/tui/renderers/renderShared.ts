/**
 * Shared constants, types, formatters, blinking active indicator, syntax-tinting
 * helper, and line-plan builders used across all per-tool TUI renderers.
 */
import path from "node:path"
import {
  StyledText,
  bold,
  fg,
  italic,
  type BoxRenderable,
  type TextChunk
} from "@opentui/core"
import type { PersistedToolDiffMetadata } from "../../chat/transcript.ts"
import {
  tokenizeLineForSyntax,
  type DiffLanguage,
  type DiffRenderPlan,
  type StructuredInlineDiff,
  type SyntaxTokenRole
} from "../diff.ts"
import { PSIONIC_GLYPHS } from "../layout.ts"
import type { PsionicThemeTokens } from "../theme.ts"

export const MAX_BASH_LIVE_TAIL_LINES = 5
export const MAX_COLLAPSED_OUTPUT_LINES = 3
export const MAX_WRITE_PREVIEW_LINES = 10
export const MAX_EDIT_COLLAPSED_DIFF_LINES = 14
export const MAX_VERBOSE_OUTPUT_LINES = 2_000
export const MAX_MCP_HEADER_CHARS = 80
export const MCP_LARGE_RESPONSE_TOKEN_THRESHOLD = 10_000
export const READ_SEARCH_TARGET_DEBOUNCE_MS = 700
export const ACTIVE_INDICATOR_BLINK_MS = 500

export type ToolVisualState =
  | "queued"
  | "awaiting-approval"
  | "running"
  | "success"
  | "warning"
  | "error"
  | "hook-blocked"

export type ToolOutcomeStatus =
  | "ok"
  | "error"
  | "interrupted"
  | "rejected"
  | "permission-denied"
  | "hook-blocked"
  | "backgrounded"

export type ToolRenderTone =
  | "primary"
  | "secondary"
  | "muted"
  | "subtle"
  | "accent"
  | "info"
  | "success"
  | "warning"
  | "error"

export type ToolBadgeTone = "info" | "success" | "warning" | "error" | "muted"

export interface ToolStatusBadge {
  readonly label: string
  readonly tone: ToolBadgeTone
}

export interface AgentNestedToolEntry {
  readonly id?: string | undefined
  readonly name: string
  readonly summary?: string | undefined
  readonly state: ToolVisualState
  readonly durationMs?: number | undefined
}

export interface AgentInlineTreeState {
  readonly agentType?: string | undefined
  readonly label?: string | undefined
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly toolUses: number
  readonly tokens?: number | undefined
  readonly prompt?: string | undefined
  readonly response?: string | undefined
  readonly recentTools?: ReadonlyArray<AgentNestedToolEntry> | undefined
}

export interface ReadToolRenderInfo {
  readonly filePath?: string | undefined
  readonly startLine?: number | undefined
  readonly endLine?: number | undefined
  readonly totalLines?: number | undefined
  readonly linesRead?: number | undefined
  readonly unchanged?: boolean | undefined
  readonly mediaKind?: "text" | "image" | "pdf" | undefined
  readonly widthPx?: number | undefined
  readonly heightPx?: number | undefined
  readonly pageCount?: number | undefined
  readonly pageRange?: string | undefined
  readonly byteSize?: number | undefined
}

export interface WebFetchRenderInfo {
  readonly url?: string | undefined
  readonly statusCode?: number | undefined
  readonly statusText?: string | undefined
  readonly byteSize?: number | undefined
  readonly cached?: boolean | undefined
  readonly contentType?: string | undefined
}

export interface WebSearchResultItem {
  readonly title: string
  readonly url: string
  readonly snippet?: string | undefined
}

export interface WebSearchRenderInfo {
  readonly query?: string | undefined
  readonly searchCount?: number | undefined
  readonly resultCount?: number | undefined
  readonly results?: ReadonlyArray<WebSearchResultItem> | undefined
}

export interface McpToolRenderInfo {
  readonly serverName?: string | undefined
  readonly toolName?: string | undefined
  readonly progressPercent?: number | undefined
  readonly progressCurrent?: number | undefined
  readonly progressTotal?: number | undefined
  readonly progressMessage?: string | undefined
  readonly estimatedTokens?: number | undefined
  readonly parsedJson?: unknown
}

export interface LspToolRenderInfo {
  readonly operation?: string | undefined
  readonly symbol?: string | undefined
  readonly filePath?: string | undefined
  readonly line?: number | undefined
  readonly character?: number | undefined
  readonly matchCount?: number | undefined
  readonly fileCount?: number | undefined
  readonly locations?: ReadonlyArray<string> | undefined
}

export interface AskUserQuestionAnswerItem {
  readonly question: string
  readonly answer: string
}

export interface AskUserQuestionRenderInfo {
  readonly answers?: ReadonlyArray<AskUserQuestionAnswerItem> | undefined
  readonly declined?: boolean | undefined
  readonly declineReason?: string | undefined
}

export interface BashTailLine {
  readonly stream: "stdout" | "stderr"
  readonly text: string
}

export interface BashTailStats {
  readonly stdoutLines: number
  readonly stderrLines: number
  readonly totalLines: number
  readonly totalBytes: number
}

export interface ToolRenderInput {
  readonly id: string
  readonly name: string
  readonly summary?: string | undefined
  readonly rawArgs?: string | undefined
  readonly args?: Readonly<Record<string, unknown>> | undefined
  readonly state: ToolVisualState
  readonly outcome?: ToolOutcomeStatus | undefined
  readonly preview?: string | undefined
  readonly output?: string | undefined
  readonly fullOutput?: string | undefined
  readonly stdout?: string | undefined
  readonly stderr?: string | undefined
  /** Optional interleaved rolling tail from `BashTailBuffer.getLiveTail()`. */
  readonly liveTail?: ReadonlyArray<BashTailLine> | undefined
  readonly exitCode?: number | undefined
  readonly elapsedMs?: number | undefined
  readonly durationMs?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly totalBytes?: number | undefined
  readonly totalLines?: number | undefined
  readonly progressDetail?: string | undefined
  readonly progressPercent?: number | undefined
  readonly progressCurrent?: number | undefined
  readonly progressTotal?: number | undefined
  readonly backgroundTaskId?: string | undefined
  readonly persistedDiff?: PersistedToolDiffMetadata | undefined
  readonly agentTree?: AgentInlineTreeState | undefined
  readonly readInfo?: ReadToolRenderInfo | undefined
  readonly webFetchInfo?: WebFetchRenderInfo | undefined
  readonly webSearchInfo?: WebSearchRenderInfo | undefined
  readonly mcpInfo?: McpToolRenderInfo | undefined
  readonly lspInfo?: LspToolRenderInfo | undefined
  readonly questionInfo?: AskUserQuestionRenderInfo | undefined
  readonly feedback?: string | undefined
}

export type ToolExpansionMode = "collapsed" | "preview" | "expanded"

export type BackgroundTier = "decorative" | "semantic"

/** Structurally identical to `AnsiStyledSpan` in `./ansiSgr.ts` (defined here so Wave A compiles with zero cross-dependency and zero barrel collision). */
export interface ToolStyledSpan {
  readonly text: string
  readonly fg?: string | undefined
  readonly bg?: string | undefined
  readonly bold?: boolean | undefined
  readonly dim?: boolean | undefined
  readonly italic?: boolean | undefined
  readonly underline?: boolean | undefined
  readonly inverse?: boolean | undefined
  readonly strikethrough?: boolean | undefined
}

export interface ToolCodePreviewBlock {
  readonly content: string
  readonly filePath?: string | undefined
  readonly filetype?: string | undefined
  readonly startLine: number
}

export interface ToolIndicatorHandle {
  readonly setIndicatorColor: (fg: string) => void
  readonly setIndicatorGlyph: (glyph: string, fg: string) => void
  readonly getIndicatorColor: () => string
  readonly getIndicatorGlyph: () => string
}

export interface ToolRenderableHandle extends ToolIndicatorHandle {
  readonly root: BoxRenderable
}

export type ToolCallBoxRenderable = BoxRenderable & {
  readonly indicatorHandle?: ToolIndicatorHandle | undefined
  readonly backgroundTier?: BackgroundTier | undefined
}

export interface ToolRenderContext {
  readonly theme: PsionicThemeTokens
  /** `true` when `Ctrl+O` verbose transcript mode is active. */
  readonly verbose: boolean
  /** Current 500ms blink phase (`true` = bright accent, `false` = dim muted). */
  readonly blinkOn?: boolean | undefined
  readonly prefersReducedMotion?: boolean | undefined
  readonly maxWidth?: number | undefined
  readonly cwd?: string | undefined
  readonly enableLinks?: boolean | undefined
  readonly expansionMode?: ToolExpansionMode | undefined
  /** `true` in `split-footer` scrollback & mono/transparent modes. */
  readonly suppressDecorativeBg?: boolean | undefined
  /** Shortcut label for backgrounding a foreground tool (e.g. `"ctrl+b"` or `"ctrl+b ctrl+b"` under `$TMUX`). */
  readonly backgroundShortcutLabel?: string | undefined
}

export function nextToolExpansionMode(current: ToolExpansionMode): ToolExpansionMode {
  switch (current) {
    case "collapsed":
      return "preview"
    case "preview":
      return "expanded"
    case "expanded":
      return "collapsed"
  }
}

export function resolveEffectiveExpansionMode(
  ctx: Pick<ToolRenderContext, "verbose" | "expansionMode">
): ToolExpansionMode {
  return ctx.expansionMode ?? (ctx.verbose ? "expanded" : "collapsed")
}

export interface ToolRenderLine {
  readonly gutter: string
  readonly gutterSelectable: false
  readonly text: string
  readonly styled?: StyledText | undefined
  readonly styledSpans?: ReadonlyArray<ToolStyledSpan> | undefined
  readonly tone: ToolRenderTone
  readonly isTruncationHint?: boolean | undefined
  readonly isFooter?: boolean | undefined
  readonly isLiveOnly?: boolean | undefined
  readonly isStderr?: boolean | undefined
  readonly linkUrl?: string | undefined
  readonly backgroundTier?: BackgroundTier | undefined
  readonly isCodePreviewFallback?: boolean | undefined
}

export interface ToolRenderPlan {
  readonly toolId: string
  readonly rawName: string
  readonly displayName: string
  readonly argSummary: string
  /** When `true` (e.g. `todowrite`/`get_dynamic_tools` at rest), omit from transcript. */
  readonly silent: boolean
  readonly state: ToolVisualState
  readonly dotColor: string
  readonly headerLinkUrl?: string | undefined
  readonly badge?: ToolStatusBadge | undefined
  readonly lines: ReadonlyArray<ToolRenderLine>
  readonly inlineDiff?: StructuredInlineDiff | undefined
  readonly diffRenderPlan?: DiffRenderPlan | undefined
  readonly codePreview?: ToolCodePreviewBlock | undefined
  readonly expansionMode?: ToolExpansionMode | undefined
  readonly truncatedLineCount: number
  readonly estimatedLines: number
}

export type ToolRendererFn = (input: ToolRenderInput, ctx: ToolRenderContext) => ToolRenderPlan

// ---------------------------------------------------------------------------
// 1. Formatters, Parsing, Links & Blinking Active `●` Controller
// ---------------------------------------------------------------------------

export function formatCompactDuration(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms))
  if (safeMs < 1_000) return `${safeMs}ms`
  const totalSec = safeMs / 1_000
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`
  const mins = Math.floor(totalSec / 60)
  const remSec = Math.floor(totalSec % 60)
  return `${mins}m ${remSec}s`
}

export function formatCompactBytes(bytes: number): string {
  const safe = Math.max(0, bytes)
  if (safe < 1_024) return `${safe} B`
  if (safe < 1_024 * 1_024) return `${(safe / 1_024).toFixed(1)} KB`
  return `${(safe / (1_024 * 1_024)).toFixed(1)} MB`
}

export function formatCompactTokens(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens))
  if (safe < 1_000) return `${safe}`
  if (safe < 1_000_000) return `${(safe / 1_000).toFixed(1)}k`
  return `${(safe / 1_000_000).toFixed(2)}M`
}

export function formatTruncationHint(hiddenLines: number): string {
  const count = Math.max(1, Math.floor(hiddenLines))
  return `… +${count} ${count === 1 ? "line" : "lines"} (ctrl+o to expand)`
}

export function formatProgressBar(percent: number, width: number = 12): string {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)))
  const safeWidth = Math.max(4, Math.floor(width))
  const filled = Math.round((clamped / 100) * safeWidth)
  const empty = Math.max(0, safeWidth - filled)
  return `${"█".repeat(filled)}${"░".repeat(empty)} ${clamped}%`
}

export function normalizeToolName(rawName: string): string {
  return rawName.trim().toLowerCase()
}

export function parseToolArgsObject(
  input: Pick<ToolRenderInput, "args" | "rawArgs">
): Readonly<Record<string, unknown>> {
  if (input.args && typeof input.args === "object") {
    return input.args
  }
  if (input.rawArgs && input.rawArgs.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(input.rawArgs)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // Partial or non-JSON args while streaming — safely ignored
    }
  }
  return {}
}

export function readStringArg(
  args: Readonly<Record<string, unknown>>,
  keys: ReadonlyArray<string>
): string | undefined {
  for (const key of keys) {
    const val = args[key]
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim()
    }
  }
  return undefined
}

export function readNumberArg(
  args: Readonly<Record<string, unknown>>,
  keys: ReadonlyArray<string>
): number | undefined {
  for (const key of keys) {
    const val = args[key]
    if (typeof val === "number" && Number.isFinite(val)) {
      return val
    }
  }
  return undefined
}

export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= 1) return "…"
  return `${text.slice(0, maxChars - 1)}…`
}

export interface VisualLineTruncationResult {
  readonly lines: ReadonlyArray<string>
  readonly hiddenLines: number
  readonly truncated: boolean
}

function wrapLogicalLineToWidth(line: string, width: number): Array<string> {
  if (line.length <= width) return [line]
  const chunks: Array<string> = []
  let start = 0
  while (start < line.length) {
    const remaining = line.length - start
    if (remaining <= width) {
      chunks.push(line.slice(start))
      break
    }
    const slice = line.slice(start, start + width)
    const lastSpace = slice.lastIndexOf(" ")
    if (lastSpace > Math.floor(width / 2)) {
      chunks.push(slice.slice(0, lastSpace))
      start += lastSpace + 1
    } else {
      chunks.push(slice)
      start += width
    }
  }
  return chunks
}

/**
 * Truncate logical output lines to at most `maxVisualLines` wrapped rows of `maxWidth` columns.
 * When a long single line (such as minified JSON) wraps past `maxVisualLines`, the final visible
 * row is terminated with `...` and the remaining wrapped/logical rows are counted in `hiddenLines`.
 */
export function truncateOutputToVisualLines(
  rawLines: ReadonlyArray<string>,
  maxVisualLines: number,
  maxWidth: number
): VisualLineTruncationResult {
  const limit = Math.max(1, Math.floor(maxVisualLines))
  const width = Math.max(12, Math.floor(maxWidth))
  const visible: Array<string> = []

  for (let i = 0; i < rawLines.length; i += 1) {
    const rawLine = rawLines[i]!
    const chunks = wrapLogicalLineToWidth(rawLine, width)
    for (let c = 0; c < chunks.length; c += 1) {
      if (visible.length < limit) {
        visible.push(chunks[c]!)
      } else {
        const remainingInCurrent = chunks.length - c
        let remainingAfter = 0
        for (let j = i + 1; j < rawLines.length; j += 1) {
          const nextLine = rawLines[j]!
          remainingAfter += nextLine.length <= width ? 1 : Math.ceil(nextLine.length / width)
        }
        const lastIdx = visible.length - 1
        if (lastIdx >= 0 && remainingInCurrent > 0) {
          const last = visible[lastIdx]!
          const trimmed = last.length + 3 <= width ? last : last.slice(0, Math.max(1, width - 3))
          visible[lastIdx] = `${trimmed.trimEnd()}...`
        }
        return {
          lines: visible,
          hiddenLines: remainingInCurrent + remainingAfter,
          truncated: true
        }
      }
    }
  }

  return { lines: visible, hiddenLines: 0, truncated: false }
}

export function buildFileLinkUrl(
  filePath: string | undefined,
  cwd?: string
): string | undefined {
  if (!filePath || filePath.trim().length === 0) return undefined
  const trimmed = filePath.trim().replace(/^["']|["']$/g, "")
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.startsWith("file://")) {
    return trimmed
  }
  const resolved = path.isAbsolute(trimmed)
    ? trimmed
    : cwd && cwd.trim().length > 0
      ? path.resolve(cwd, trimmed)
      : trimmed
  if (!resolved.startsWith("/")) return undefined
  return `file://${encodeURI(resolved)}`
}

export function resolveToneColor(tone: ToolRenderTone, theme: PsionicThemeTokens): string {
  switch (tone) {
    case "primary":
      return theme.text.primary
    case "secondary":
      return theme.text.secondary
    case "muted":
      return theme.text.muted
    case "subtle":
      return theme.text.subtle
    case "accent":
      return theme.text.accent
    case "info":
      return theme.feedback.info
    case "success":
      return theme.feedback.success
    case "warning":
      return theme.feedback.warning
    case "error":
      return theme.feedback.error
  }
}

export function resolveBadgeColor(tone: ToolBadgeTone, theme: PsionicThemeTokens): string {
  switch (tone) {
    case "info":
      return theme.feedback.info
    case "success":
      return theme.feedback.success
    case "warning":
      return theme.feedback.warning
    case "error":
      return theme.feedback.error
    case "muted":
      return theme.text.muted
  }
}

export function resolveToolDotColor(
  state: ToolVisualState,
  theme: PsionicThemeTokens,
  options: {
    readonly blinkOn?: boolean | undefined
    readonly prefersReducedMotion?: boolean | undefined
  } = {}
): string {
  switch (state) {
    case "queued":
      return theme.text.subtle
    case "awaiting-approval":
      return theme.feedback.warning
    case "running": {
      if (options.prefersReducedMotion) return theme.text.accent
      return options.blinkOn === false ? theme.text.muted : theme.text.accent
    }
    case "success":
      return theme.feedback.success
    case "warning":
      return theme.feedback.warning
    case "error":
      return theme.feedback.error
    case "hook-blocked":
      return theme.text.muted
  }
}

export function resolveEffectiveVisualState(
  state: ToolVisualState,
  outcome?: ToolOutcomeStatus
): ToolVisualState {
  if (state === "queued" || state === "awaiting-approval" || state === "running") {
    return state
  }
  switch (outcome) {
    case "interrupted":
    case "rejected":
    case "permission-denied":
      return "warning"
    case "hook-blocked":
      return "hook-blocked"
    case "error":
      return "error"
    case "ok":
    case "backgrounded":
      return "success"
    default:
      return state
  }
}

export function resolveToolStatusBadge(
  input: Pick<ToolRenderInput, "state" | "outcome" | "exitCode" | "backgroundTaskId">
): ToolStatusBadge | undefined {
  if (input.state === "queued") {
    return { label: "Queued", tone: "muted" }
  }
  if (input.state === "awaiting-approval") {
    return { label: "Approval required", tone: "warning" }
  }
  if (input.outcome === "backgrounded" || input.backgroundTaskId) {
    return {
      label: input.backgroundTaskId ? `Backgrounded · ${input.backgroundTaskId}` : "Backgrounded",
      tone: "info"
    }
  }
  if (input.outcome === "interrupted") {
    return { label: "Interrupted", tone: "warning" }
  }
  if (input.outcome === "permission-denied") {
    return { label: "Permission denied", tone: "warning" }
  }
  if (input.outcome === "rejected") {
    return { label: "Rejected", tone: "warning" }
  }
  if (input.outcome === "hook-blocked" || input.state === "hook-blocked") {
    return { label: "Blocked by hook", tone: "muted" }
  }
  if (input.exitCode !== undefined && input.exitCode !== 0) {
    return { label: `Exit ${input.exitCode}`, tone: "error" }
  }
  if (input.outcome === "error" || input.state === "error") {
    return { label: "Error", tone: "error" }
  }
  if (input.state === "warning") {
    return { label: "Warning", tone: "warning" }
  }
  return undefined
}

export function getFriendlyToolName(rawName: string): string {
  const lower = normalizeToolName(rawName)
  if (lower === "read" || lower === "read_file" || lower === "read_pdf") return "Read"
  if (lower === "edit" || lower === "edit_file") return "Edit"
  if (lower === "write" || lower === "write_file") return "Write"
  if (lower === "bash" || lower === "shell" || lower === "run_command") return "Bash"
  if (lower === "glob") return "Glob"
  if (lower === "grep" || lower === "search") return "Grep"
  if (lower === "list" || lower === "ls") return "List"
  if (lower === "agent" || lower === "subagent") return "Agent"
  if (lower === "webfetch" || lower === "web_fetch") return "WebFetch"
  if (lower === "websearch" || lower === "web_search") return "WebSearch"
  if (lower === "generate_image" || lower === "generateimage") return "GenerateImage"
  if (typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__) {
    if (lower === "wallet_balance") return "WalletBalance"
    if (lower === "wallet_receive") return "WalletReceive"
    if (lower === "wallet_send") return "WalletSend"
    if (lower === "wallet_history") return "WalletHistory"
    if (lower === "wallet_claim_deposits") return "WalletClaimDeposits"
  }
  if (lower === "lsp" || lower.startsWith("lsp_")) return "LSP"
  if (lower === "ask_user_question") return "AskUserQuestion"
  if (lower === "notebook_read" || lower === "notebookread") return "NotebookRead"
  if (lower === "notebook_edit" || lower === "notebookedit") return "NotebookEdit"
  if (lower === "skill") return "Skill"
  if (lower === "cron_create" || lower === "croncreate") return "CronCreate"
  if (lower === "cron_list" || lower === "cronlist") return "CronList"
  if (lower === "cron_delete" || lower === "crondelete") return "CronDelete"
  if (lower === "enter_worktree" || lower === "enterworktree") return "EnterWorktree"
  if (lower === "exit_worktree" || lower === "exitworktree") return "ExitWorktree"
  if (lower === "todowrite" || lower === "todo_write") return "TodoWrite"
  if (lower === "todoread" || lower === "todo_read") return "TodoRead"
  if (lower === "get_dynamic_tools" || lower === "tool_search") return "ToolSearch"
  if (lower === "list_mcp_resources") return "MCP · list_resources"
  if (lower === "read_mcp_resource") return "MCP · read_resource"
  if (lower.startsWith("mcp__")) {
    const parts = rawName.slice(5).split("__").filter((p) => p.length > 0)
    if (parts.length >= 2) {
      return `MCP · ${parts[0]} / ${parts.slice(1).join("_")}`
    }
    if (parts.length === 1) return `MCP · ${parts[0]}`
    return "MCP"
  }
  if (lower.startsWith("mcp:")) {
    return `MCP · ${rawName.slice(4)}`
  }
  return rawName
    .split(/[_\s-]+/)
    .filter((p) => p.length > 0)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join("") || rawName
}

export interface BlinkingIndicatorOptions {
  readonly intervalMs?: number | undefined
  readonly prefersReducedMotion?: boolean | undefined
  readonly setTimer?: ((fn: () => void, ms: number) => unknown) | undefined
  readonly clearTimer?: ((handle: unknown) => void) | undefined
}

/**
 * 500ms blink-phase driver for active running `●` tool indicators.
 * Automatically holds solid bright accent when `prefersReducedMotion` is enabled.
 */
export class BlinkingIndicatorController {
  private readonly intervalMs: number
  private readonly setTimerFn: (fn: () => void, ms: number) => unknown
  private readonly clearTimerFn: (handle: unknown) => void
  private readonly listeners = new Set<(blinkOn: boolean) => void>()

  private prefersReducedMotion: boolean
  private blinkOn = true
  private timer: unknown
  private running = false
  private disposed = false

  constructor(options: BlinkingIndicatorOptions = {}) {
    this.intervalMs = Math.max(100, Math.floor(options.intervalMs ?? ACTIVE_INDICATOR_BLINK_MS))
    this.prefersReducedMotion = options.prefersReducedMotion === true
    this.setTimerFn = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimerFn =
      options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  private scheduleNext(): void {
    if (!this.running || this.disposed || this.prefersReducedMotion) return
    this.timer = this.setTimerFn(() => {
      this.timer = undefined
      if (!this.running || this.disposed) return
      this.blinkOn = !this.blinkOn
      for (const listener of this.listeners) {
        try {
          listener(this.blinkOn)
        } catch {
          // Ignore listener exceptions
        }
      }
      this.scheduleNext()
    }, this.intervalMs)
  }

  start(): void {
    if (this.disposed || this.running) return
    this.running = true
    this.blinkOn = true
    if (!this.prefersReducedMotion) {
      this.scheduleNext()
    }
  }

  stop(): void {
    this.running = false
    if (this.timer !== undefined) {
      this.clearTimerFn(this.timer)
      this.timer = undefined
    }
    this.blinkOn = true
  }

  setPrefersReducedMotion(reduced: boolean): void {
    this.prefersReducedMotion = reduced
    if (reduced) {
      if (this.timer !== undefined) {
        this.clearTimerFn(this.timer)
        this.timer = undefined
      }
      this.blinkOn = true
    } else if (this.running && this.timer === undefined) {
      this.scheduleNext()
    }
  }

  isBlinkOn(): boolean {
    return this.prefersReducedMotion ? true : this.blinkOn
  }

  isRunning(): boolean {
    return this.running
  }

  getDotColor(state: ToolVisualState, theme: PsionicThemeTokens): string {
    return resolveToolDotColor(state, theme, {
      blinkOn: this.isBlinkOn(),
      prefersReducedMotion: this.prefersReducedMotion
    })
  }

  subscribe(listener: (blinkOn: boolean) => void): () => void {
    if (this.disposed) return () => {}
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  dispose(): void {
    this.disposed = true
    this.stop()
    this.listeners.clear()
  }
}

// ---------------------------------------------------------------------------
// 2. Syntax Tinting Helper for Write Previews (reusing `diff.ts`)
// ---------------------------------------------------------------------------

function syntaxRoleColor(role: SyntaxTokenRole, theme: PsionicThemeTokens): string {
  switch (role) {
    case "keyword":
      return theme.syntax.keyword
    case "string":
      return theme.syntax.string
    case "comment":
      return theme.syntax.comment
    case "number":
      return theme.syntax.number
    case "type":
      return theme.syntax.type
    case "fn":
      return theme.syntax.fn
    case "property":
      return theme.syntax.property
    case "operator":
      return theme.syntax.operator
    case "punctuation":
      return theme.syntax.punctuation
    case "plain":
    default:
      return theme.syntax.code
  }
}

export function buildSyntaxTintedLine(
  line: string,
  language: DiffLanguage | undefined,
  theme: PsionicThemeTokens
): StyledText {
  const tokens = tokenizeLineForSyntax(line, language)
  if (tokens.length === 0) {
    return new StyledText([fg(theme.syntax.code)(" ")])
  }
  const chunks: Array<TextChunk> = tokens.map((tok) => {
    const color = syntaxRoleColor(tok.role, theme)
    if (tok.role === "keyword") return bold(fg(color)(tok.text))
    if (tok.role === "comment") return italic(fg(color)(tok.text))
    return fg(color)(tok.text)
  })
  return new StyledText(chunks)
}

// ---------------------------------------------------------------------------
// 3. Shared Line Splitting, JSON Output & Pending State Helpers
// ---------------------------------------------------------------------------

export function splitNonTrailingLines(text: string | undefined): ReadonlyArray<string> {
  if (!text || text.length === 0) return []
  const normalized = text.replace(/\r\n/g, "\n")
  const lines = normalized.split("\n")
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop()
  }
  return lines
}

export function makeLine(
  gutter: string,
  text: string,
  tone: ToolRenderTone,
  extra: {
    readonly styled?: StyledText | undefined
    readonly styledSpans?: ReadonlyArray<ToolStyledSpan> | undefined
    readonly isTruncationHint?: boolean | undefined
    readonly isFooter?: boolean | undefined
    readonly isLiveOnly?: boolean | undefined
    readonly isStderr?: boolean | undefined
    readonly linkUrl?: string | undefined
    readonly backgroundTier?: BackgroundTier | undefined
    readonly isCodePreviewFallback?: boolean | undefined
  } = {}
): ToolRenderLine {
  return {
    gutter,
    gutterSelectable: false,
    text,
    tone,
    ...(extra.styled !== undefined ? { styled: extra.styled } : {}),
    ...(extra.styledSpans !== undefined ? { styledSpans: extra.styledSpans } : {}),
    ...(extra.isTruncationHint ? { isTruncationHint: true } : {}),
    ...(extra.isFooter ? { isFooter: true } : {}),
    ...(extra.isLiveOnly ? { isLiveOnly: true } : {}),
    ...(extra.isStderr ? { isStderr: true } : {}),
    ...(extra.linkUrl !== undefined ? { linkUrl: extra.linkUrl } : {}),
    ...(extra.backgroundTier !== undefined ? { backgroundTier: extra.backgroundTier } : {}),
    ...(extra.isCodePreviewFallback ? { isCodePreviewFallback: true } : {})
  }
}

export function buildPendingStateLines(
  input: ToolRenderInput,
  runningFallback: string
): ReadonlyArray<ToolRenderLine> | undefined {
  if (input.state === "queued") {
    return [makeLine(PSIONIC_GLYPHS.resultConnector, "Waiting…", "muted")]
  }
  if (input.state === "awaiting-approval") {
    return [makeLine(PSIONIC_GLYPHS.resultConnector, "Waiting for permission…", "warning")]
  }
  if (input.state === "running") {
    const detail = input.progressDetail?.trim()
    const timing =
      input.elapsedMs !== undefined && input.elapsedMs >= 1_000
        ? ` · ${formatCompactDuration(input.elapsedMs)}`
        : ""
    return [
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        `${detail && detail.length > 0 ? detail : runningFallback}${timing}`,
        "muted"
      )
    ]
  }
  return undefined
}

export function appendFeedbackLine(
  lines: Array<ToolRenderLine>,
  feedback: string | undefined
): void {
  const trimmed = feedback?.trim()
  if (!trimmed) return
  const gutter = lines.length === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
  lines.push(makeLine(gutter, `User feedback: ${trimmed}`, "warning"))
}

export function computeEstimatedLines(
  lines: ReadonlyArray<ToolRenderLine>,
  inlineDiff: StructuredInlineDiff | undefined,
  silent: boolean
): number {
  if (silent) return 0
  const diffLines = inlineDiff ? inlineDiff.lines.length + 1 : 0
  return Math.max(1, 1 + lines.length + diffLines)
}

export function finalizePlan(
  input: ToolRenderInput,
  ctx: ToolRenderContext,
  data: {
    readonly displayName: string
    readonly argSummary: string
    readonly silent?: boolean | undefined
    readonly headerLinkUrl?: string | undefined
    readonly badge?: ToolStatusBadge | undefined
    readonly lines: ReadonlyArray<ToolRenderLine>
    readonly inlineDiff?: StructuredInlineDiff | undefined
    readonly diffRenderPlan?: DiffRenderPlan | undefined
    readonly codePreview?: ToolCodePreviewBlock | undefined
    readonly expansionMode?: ToolExpansionMode | undefined
    readonly truncatedLineCount?: number | undefined
  }
): ToolRenderPlan {
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  const silent = data.silent === true
  const badge = data.badge !== undefined ? data.badge : resolveToolStatusBadge(input)
  const dotColor = resolveToolDotColor(effectiveState, ctx.theme, {
    blinkOn: ctx.blinkOn,
    prefersReducedMotion: ctx.prefersReducedMotion
  })
  const expansionMode = data.expansionMode ?? resolveEffectiveExpansionMode(ctx)
  return {
    toolId: input.id,
    rawName: input.name,
    displayName: data.displayName,
    argSummary: data.argSummary,
    silent,
    state: effectiveState,
    dotColor,
    ...(data.headerLinkUrl !== undefined ? { headerLinkUrl: data.headerLinkUrl } : {}),
    ...(badge !== undefined ? { badge } : {}),
    lines: data.lines,
    ...(data.inlineDiff !== undefined ? { inlineDiff: data.inlineDiff } : {}),
    ...(data.diffRenderPlan !== undefined ? { diffRenderPlan: data.diffRenderPlan } : {}),
    ...(data.codePreview !== undefined ? { codePreview: data.codePreview } : {}),
    expansionMode,
    truncatedLineCount: Math.max(0, data.truncatedLineCount ?? 0),
    estimatedLines: computeEstimatedLines(data.lines, data.inlineDiff, silent)
  }
}

export function readRawToolOutput(input: ToolRenderInput): string | undefined {
  return input.fullOutput ?? input.output ?? input.stdout
}

export function tryParseJsonObject(raw: string | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed.startsWith("{")) return undefined
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Ignore malformed JSON
  }
  return undefined
}
