/**
 * Layer 7 — Per-Tool Renderer Registry, Live Streaming Bash Tail,
 * CollapsedReadSearchGroup (700ms debounce), Blinking Active `●` Indicator,
 * Semantic Outcome Badges, and OpenTUI Renderable Builders.
 *
 * Implements R2-09 & R2-29 renderers:
 * - Registry covering `Read`, `Edit`, `Write` (syntax preview + Myers diff via `diff.ts`),
 *   `Bash` (5-line rolling live tail + 3-line stdout / red stderr collapsed truncation +
 *   `… +N lines (ctrl+o to expand)`), `Glob`/`Grep`/`List`, inline `Agent` `├─`/`└─` tree,
 *   `WebFetch`, `WebSearch`, `MCP` (progress bar / KV / >10k-token warning), `LSP`,
 *   `Plan` (`enter_plan_mode`/`exit_plan_mode`), `AskUserQuestion`, and silent
 *   `todowrite`/`get_dynamic_tools` at rest (expanding on `Ctrl+O`).
 * - `CollapsedReadSearchGroup` coalescing consecutive `Read`/`Glob`/`Grep`/`List`/`LSP`/
 *   `get_dynamic_tools` bursts with 700ms debounced active target hint and full `Ctrl+O`
 *   expansion.
 * - Clean, strongly typed interfaces designed for direct Wave 2C (`chatApp.ts`) wiring.
 */
import path from "node:path"
import {
  BoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  dim,
  fg,
  italic,
  link,
  underline,
  type CliRenderer,
  type TextChunk
} from "@opentui/core"
import type { PersistedToolDiffMetadata } from "../chat/transcript.ts"
import {
  buildDiffRenderRows,
  buildInlineDiffFromPersistedDiff,
  buildStructuredInlineDiffFromToolArgs,
  createDiffBlockRenderable,
  detectDiffLanguage,
  tokenizeLineForSyntax,
  type DiffLanguage,
  type DiffRenderPlan,
  type StructuredInlineDiff,
  type SyntaxTokenRole
} from "./diff.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import type { PsionicThemeTokens } from "./theme.ts"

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
  readonly isPlan?: boolean | undefined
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

export interface PlanToolRenderInfo {
  readonly action?: "enter" | "exit" | "view" | undefined
  readonly planPath?: string | undefined
  readonly title?: string | undefined
  readonly approved?: boolean | undefined
  readonly decisionLabel?: string | undefined
  readonly planMarkdown?: string | undefined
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
  readonly planInfo?: PlanToolRenderInfo | undefined
  readonly questionInfo?: AskUserQuestionRenderInfo | undefined
  readonly feedback?: string | undefined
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
}

export interface ToolRenderLine {
  readonly gutter: string
  readonly gutterSelectable: false
  readonly text: string
  readonly styled?: StyledText | undefined
  readonly tone: ToolRenderTone
  readonly isTruncationHint?: boolean | undefined
  readonly isStderr?: boolean | undefined
  readonly linkUrl?: string | undefined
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

function readStringArg(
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

function readNumberArg(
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

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= 1) return "…"
  return `${text.slice(0, maxChars - 1)}…`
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
  if (lower === "lsp" || lower.startsWith("lsp_")) return "LSP"
  if (lower === "enter_plan_mode") return "EnterPlanMode"
  if (lower === "exit_plan_mode") return "ExitPlanMode"
  if (lower === "plan") return "Plan"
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
// 3. Streaming Bash Rolling Tail Buffer (`BashTailBuffer`)
// ---------------------------------------------------------------------------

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

/**
 * Rolling stdout/stderr line buffer for streaming `Bash` tool calls.
 * Retains full bounded output while providing an instant O(N_tail) 5-line live tail.
 */
export class BashTailBuffer {
  private readonly maxRetainedLines: number
  private readonly lines: Array<BashTailLine> = []
  private stdoutPartial = ""
  private stderrPartial = ""
  private stdoutLines = 0
  private stderrLines = 0
  private totalBytes = 0

  constructor(maxRetainedLines: number = MAX_VERBOSE_OUTPUT_LINES) {
    this.maxRetainedLines = Math.max(10, Math.floor(maxRetainedLines))
  }

  private pushLine(stream: "stdout" | "stderr", text: string): void {
    const clean = text.endsWith("\r") ? text.slice(0, -1) : text
    this.lines.push({ stream, text: clean })
    if (stream === "stdout") this.stdoutLines += 1
    else this.stderrLines += 1
    if (this.lines.length > this.maxRetainedLines) {
      this.lines.shift()
    }
  }

  append(stream: "stdout" | "stderr", chunk: string): void {
    if (chunk.length === 0) return
    this.totalBytes += Buffer.byteLength(chunk, "utf8")
    const combined = (stream === "stdout" ? this.stdoutPartial : this.stderrPartial) + chunk
    const parts = combined.split("\n")
    const remainder = parts.pop() ?? ""
    for (const part of parts) {
      this.pushLine(stream, part)
    }
    if (stream === "stdout") this.stdoutPartial = remainder
    else this.stderrPartial = remainder
  }

  appendStdout(chunk: string): void {
    this.append("stdout", chunk)
  }

  appendStderr(chunk: string): void {
    this.append("stderr", chunk)
  }

  /** Return up to `maxLines` (default 5) most recent lines across stdout & stderr, including any partial line. */
  getLiveTail(maxLines: number = MAX_BASH_LIVE_TAIL_LINES): {
    readonly visible: ReadonlyArray<BashTailLine>
    readonly hiddenLines: number
    readonly totalLines: number
  } {
    const all: Array<BashTailLine> = [...this.lines]
    if (this.stdoutPartial.length > 0) {
      all.push({ stream: "stdout", text: this.stdoutPartial })
    }
    if (this.stderrPartial.length > 0) {
      all.push({ stream: "stderr", text: this.stderrPartial })
    }
    const limit = Math.max(1, Math.floor(maxLines))
    const total = Math.max(all.length, this.stdoutLines + this.stderrLines)
    if (all.length <= limit) {
      return { visible: all, hiddenLines: Math.max(0, total - all.length), totalLines: total }
    }
    const visible = all.slice(all.length - limit)
    return {
      visible,
      hiddenLines: Math.max(0, total - visible.length),
      totalLines: total
    }
  }

  getFullStdout(): string {
    const out = this.lines.filter((l) => l.stream === "stdout").map((l) => l.text)
    if (this.stdoutPartial.length > 0) out.push(this.stdoutPartial)
    return out.join("\n")
  }

  getFullStderr(): string {
    const out = this.lines.filter((l) => l.stream === "stderr").map((l) => l.text)
    if (this.stderrPartial.length > 0) out.push(this.stderrPartial)
    return out.join("\n")
  }

  getStats(): BashTailStats {
    const partialStdout = this.stdoutPartial.length > 0 ? 1 : 0
    const partialStderr = this.stderrPartial.length > 0 ? 1 : 0
    return {
      stdoutLines: this.stdoutLines + partialStdout,
      stderrLines: this.stderrLines + partialStderr,
      totalLines: this.stdoutLines + this.stderrLines + partialStdout + partialStderr,
      totalBytes: this.totalBytes
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Shared Line Splitting & Pending State Helpers
// ---------------------------------------------------------------------------

function splitNonTrailingLines(text: string | undefined): ReadonlyArray<string> {
  if (!text || text.length === 0) return []
  const normalized = text.replace(/\r\n/g, "\n")
  const lines = normalized.split("\n")
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop()
  }
  return lines
}

function makeLine(
  gutter: string,
  text: string,
  tone: ToolRenderTone,
  extra: {
    readonly styled?: StyledText | undefined
    readonly isTruncationHint?: boolean | undefined
    readonly isStderr?: boolean | undefined
    readonly linkUrl?: string | undefined
  } = {}
): ToolRenderLine {
  return {
    gutter,
    gutterSelectable: false,
    text,
    tone,
    ...(extra.styled !== undefined ? { styled: extra.styled } : {}),
    ...(extra.isTruncationHint ? { isTruncationHint: true } : {}),
    ...(extra.isStderr ? { isStderr: true } : {}),
    ...(extra.linkUrl !== undefined ? { linkUrl: extra.linkUrl } : {})
  }
}

function buildPendingStateLines(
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

function appendFeedbackLine(
  lines: Array<ToolRenderLine>,
  feedback: string | undefined
): void {
  const trimmed = feedback?.trim()
  if (!trimmed) return
  const gutter = lines.length === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
  lines.push(makeLine(gutter, `User feedback: ${trimmed}`, "warning"))
}

function computeEstimatedLines(
  lines: ReadonlyArray<ToolRenderLine>,
  inlineDiff: StructuredInlineDiff | undefined,
  silent: boolean
): number {
  if (silent) return 0
  const diffLines = inlineDiff ? inlineDiff.lines.length + 1 : 0
  return Math.max(1, 1 + lines.length + diffLines)
}

function finalizePlan(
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
    truncatedLineCount: Math.max(0, data.truncatedLineCount ?? 0),
    estimatedLines: computeEstimatedLines(data.lines, data.inlineDiff, silent)
  }
}

// ---------------------------------------------------------------------------
// 5. Individual Per-Tool Renderers
// ---------------------------------------------------------------------------

/** `Read` / `read_file` / `read_pdf` renderer (`S3-21`). */
export function renderReadTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.readInfo
  const filePath =
    info?.filePath ??
    readStringArg(args, ["filePath", "file_path", "path"]) ??
    input.summary ??
    ""
  const isPlan =
    info?.isPlan === true ||
    filePath.includes("/.openagents/psionic-code/plans/") ||
    filePath.includes("/plans/")
  const displayName = isPlan ? "Reading Plan" : "Read"

  const offset = info?.startLine ?? readNumberArg(args, ["offset", "startLine", "start_line"])
  const limit = readNumberArg(args, ["limit", "maxLines", "max_lines"])
  const endLine =
    info?.endLine ??
    (offset !== undefined && limit !== undefined ? offset + limit - 1 : undefined)
  const pageRange = info?.pageRange ?? readStringArg(args, ["pages", "pageRange"])

  let argSummary = filePath
  if (pageRange) {
    argSummary = `${filePath} (pages ${pageRange})`
  } else if (offset !== undefined && endLine !== undefined) {
    argSummary = `${filePath}:${offset}-${endLine}`
  } else if (offset !== undefined) {
    argSummary = `${filePath}:${offset}`
  }

  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(filePath, ctx.cwd) : undefined

  const pending = buildPendingStateLines(input, "Reading…")
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines: pending })
  }

  const lines: Array<ToolRenderLine> = []
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" || effectiveState === "warning") {
    const errText = (input.stderr ?? input.fullOutput ?? input.preview ?? "Read failed").trim()
    const cleanErr = /ENOENT|no such file|not found/i.test(errText) && !ctx.verbose
      ? "File not found"
      : errText
    const errLines = splitNonTrailingLines(cleanErr)
    const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
    const shown = errLines.slice(0, cap)
    shown.forEach((line, idx) => {
      lines.push(
        makeLine(
          idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     ",
          line,
          effectiveState === "warning" ? "warning" : "error"
        )
      )
    })
    const hidden = Math.max(0, errLines.length - shown.length)
    if (hidden > 0) {
      lines.push(
        makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
      )
    }
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      headerLinkUrl,
      lines,
      truncatedLineCount: hidden
    })
  }

  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  if (info?.unchanged) {
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        `Unchanged since last read${timing}`,
        "muted"
      )
    )
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines })
  }

  if (info?.mediaKind === "image") {
    const dims =
      info.widthPx && info.heightPx ? `${info.widthPx}×${info.heightPx}` : "image"
    const size = info.byteSize !== undefined ? ` · ${formatCompactBytes(info.byteSize)}` : ""
    const text = `Read image (${dims}${size})${timing}`
    lines.push(
      makeLine(PSIONIC_GLYPHS.resultConnector, text, "secondary", {
        styled: new StyledText([
          fg(ctx.theme.text.secondary)("Read "),
          bold(fg(ctx.theme.text.primary)("image")),
          fg(ctx.theme.text.muted)(` (${dims}${size})${timing}`)
        ])
      })
    )
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines })
  }

  if (info?.mediaKind === "pdf" || normalizeToolName(input.name) === "read_pdf") {
    const pages = info?.pageCount !== undefined ? `${info.pageCount} pages` : pageRange ? `pages ${pageRange}` : "PDF"
    const size = info?.byteSize !== undefined ? ` · ${formatCompactBytes(info.byteSize)}` : ""
    const text = `Read PDF (${pages}${size})${timing}`
    lines.push(
      makeLine(PSIONIC_GLYPHS.resultConnector, text, "secondary", {
        styled: new StyledText([
          fg(ctx.theme.text.secondary)("Read "),
          bold(fg(ctx.theme.text.primary)(pages)),
          fg(ctx.theme.text.muted)(`${size}${timing}`)
        ])
      })
    )
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines })
  }

  const outputLines = splitNonTrailingLines(input.fullOutput)
  const lineCount =
    info?.linesRead ?? info?.totalLines ?? input.totalLines ?? (outputLines.length > 0 ? outputLines.length : undefined)

  if (lineCount !== undefined) {
    const noun = lineCount === 1 ? "line" : "lines"
    const summaryText = `Read ${lineCount} ${noun}${timing}`
    lines.push(
      makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", {
        styled: new StyledText([
          fg(ctx.theme.text.secondary)("Read "),
          bold(fg(ctx.theme.text.primary)(String(lineCount))),
          fg(ctx.theme.text.secondary)(` ${noun}`),
          ...(timing ? [fg(ctx.theme.text.muted)(timing)] : [])
        ])
      })
    )
  } else {
    const fallback = (input.preview ?? "Done").trim()
    lines.push(makeLine(PSIONIC_GLYPHS.resultConnector, `${fallback}${timing}`, "secondary"))
  }

  let truncated = 0
  if (ctx.verbose && outputLines.length > 0) {
    const language = detectDiffLanguage(filePath)
    const shown = outputLines.slice(0, MAX_VERBOSE_OUTPUT_LINES)
    const baseLine = offset ?? 1
    const gutterWidth = String(baseLine + shown.length).length
    shown.forEach((content, idx) => {
      const ln = String(baseLine + idx).padStart(gutterWidth, " ")
      lines.push(
        makeLine("     ", `${ln} │ ${content}`, "secondary", {
          styled: new StyledText([
            dim(fg(ctx.theme.text.subtle)(`${ln} │ `)),
            ...buildSyntaxTintedLine(content, language, ctx.theme).chunks
          ])
        })
      )
    })
    truncated = Math.max(0, outputLines.length - shown.length)
  }

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    headerLinkUrl,
    lines,
    truncatedLineCount: truncated
  })
}

/** `Edit` / `edit_file` renderer with Myers diff integration (`S3-18`, `S3-22`). */
export function renderEditTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const filePath =
    input.persistedDiff?.filePath ??
    readStringArg(args, ["filePath", "file_path", "path"]) ??
    input.summary ??
    ""
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(filePath, ctx.cwd) : undefined

  const pending = buildPendingStateLines(input, "Editing…")
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName: "Edit",
      argSummary: filePath,
      headerLinkUrl,
      lines: pending
    })
  }

  const maxDiffLines = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_EDIT_COLLAPSED_DIFF_LINES
  const argStartLine =
    readNumberArg(args, ["startLine", "start_line"]) ?? input.readInfo?.startLine
  const rawArgs =
    input.rawArgs ?? (input.args ? JSON.stringify(input.args) : undefined)
  const inlineDiff = input.persistedDiff
    ? buildInlineDiffFromPersistedDiff(input.persistedDiff, {
        maxLines: maxDiffLines,
        ...(argStartLine !== undefined ? { startLine: argStartLine } : {}),
        omitTruncationLine: true
      })
    : rawArgs
      ? buildStructuredInlineDiffFromToolArgs("edit", rawArgs, {
          maxLines: maxDiffLines,
          ...(argStartLine !== undefined ? { startLine: argStartLine } : {}),
          omitTruncationLine: true
        })
      : undefined

  const lines: Array<ToolRenderLine> = []
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)

  if (inlineDiff) {
    const summaryText = `${inlineDiff.summary}${timing}`
    const prefix =
      input.outcome === "rejected" || input.outcome === "permission-denied"
        ? "Proposed edit rejected · "
        : ""
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        `${prefix}${summaryText}`,
        prefix ? "warning" : "secondary",
        {
          styled: new StyledText([
            ...(prefix ? [fg(ctx.theme.feedback.warning)(prefix)] : []),
            bold(fg(ctx.theme.text.primary)(inlineDiff.summary)),
            ...(timing ? [fg(ctx.theme.text.muted)(timing)] : [])
          ])
        }
      )
    )
    appendFeedbackLine(lines, input.feedback)

    const diffRenderPlan = buildDiffRenderRows(inlineDiff.lines, ctx.theme, {
      filePath: inlineDiff.filePath || filePath,
      language: inlineDiff.language,
      showLineNumbers: true,
      showSummary: false
    })
    const totalFlattenedLines =
      inlineDiff.hunks.reduce((sum, h) => sum + h.lines.length, 0) +
      Math.max(0, inlineDiff.hunks.length - 1)
    const truncated = inlineDiff.truncated
      ? Math.max(1, totalFlattenedLines - Math.min(totalFlattenedLines, maxDiffLines))
      : 0
    if (truncated > 0 && !ctx.verbose) {
      lines.push(
        makeLine("     ", formatTruncationHint(truncated), "muted", { isTruncationHint: true })
      )
    }

    return finalizePlan(input, ctx, {
      displayName: "Edit",
      argSummary: filePath || inlineDiff.filePath,
      headerLinkUrl,
      lines,
      inlineDiff,
      diffRenderPlan,
      truncatedLineCount: truncated
    })
  }

  const fallback =
    (input.stderr ?? input.preview ?? input.fullOutput ?? "Edit completed").trim()
  lines.push(
    makeLine(
      PSIONIC_GLYPHS.resultConnector,
      `${fallback}${timing}`,
      effectiveState === "error"
        ? "error"
        : effectiveState === "warning"
          ? "warning"
          : "secondary"
    )
  )
  appendFeedbackLine(lines, input.feedback)
  return finalizePlan(input, ctx, {
    displayName: "Edit",
    argSummary: filePath,
    headerLinkUrl,
    lines
  })
}

/** `Write` / `write_file` renderer: syntax preview for new files, Myers diff for overwrites (`S3-23`). */
export function renderWriteTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const filePath =
    input.persistedDiff?.filePath ??
    readStringArg(args, ["filePath", "file_path", "path"]) ??
    input.summary ??
    ""
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(filePath, ctx.cwd) : undefined

  const pending = buildPendingStateLines(input, "Writing…")
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName: "Write",
      argSummary: filePath,
      headerLinkUrl,
      lines: pending
    })
  }

  const rawArgs = input.rawArgs ?? (input.args ? JSON.stringify(input.args) : undefined)
  const hasOverwrite =
    (input.persistedDiff !== undefined && input.persistedDiff.removedLines > 0) ||
    readStringArg(args, ["oldString", "old_string"]) !== undefined

  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const lines: Array<ToolRenderLine> = []

  // Overwrite path: use real Myers diff via `diff.ts`
  if (hasOverwrite) {
    const maxDiffLines = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_EDIT_COLLAPSED_DIFF_LINES
    const argStartLine =
      readNumberArg(args, ["startLine", "start_line"]) ?? input.readInfo?.startLine
    const inlineDiff = input.persistedDiff
      ? buildInlineDiffFromPersistedDiff(input.persistedDiff, {
          maxLines: maxDiffLines,
          ...(argStartLine !== undefined ? { startLine: argStartLine } : {}),
          omitTruncationLine: true
        })
      : rawArgs
        ? buildStructuredInlineDiffFromToolArgs("write", rawArgs, {
            maxLines: maxDiffLines,
            ...(argStartLine !== undefined ? { startLine: argStartLine } : {}),
            omitTruncationLine: true
          })
        : undefined
    if (inlineDiff) {
      lines.push(
        makeLine(
          PSIONIC_GLYPHS.resultConnector,
          `${inlineDiff.summary}${timing}`,
          "secondary",
          {
            styled: new StyledText([
              bold(fg(ctx.theme.text.primary)(inlineDiff.summary)),
              ...(timing ? [fg(ctx.theme.text.muted)(timing)] : [])
            ])
          }
        )
      )
      appendFeedbackLine(lines, input.feedback)
      const diffRenderPlan = buildDiffRenderRows(inlineDiff.lines, ctx.theme, {
        filePath: inlineDiff.filePath || filePath,
        language: inlineDiff.language,
        showLineNumbers: true,
        showSummary: false
      })
      const totalFlattenedLines =
        inlineDiff.hunks.reduce((sum, h) => sum + h.lines.length, 0) +
        Math.max(0, inlineDiff.hunks.length - 1)
      const truncated = inlineDiff.truncated
        ? Math.max(1, totalFlattenedLines - Math.min(totalFlattenedLines, maxDiffLines))
        : 0
      if (truncated > 0 && !ctx.verbose) {
        lines.push(
          makeLine("     ", formatTruncationHint(truncated), "muted", { isTruncationHint: true })
        )
      }
      return finalizePlan(input, ctx, {
        displayName: "Write",
        argSummary: filePath || inlineDiff.filePath,
        headerLinkUrl,
        lines,
        inlineDiff,
        diffRenderPlan,
        truncatedLineCount: truncated
      })
    }
  }

  // New-file syntax-tinted preview path (10-line cap collapsed, full in verbose)
  const contentRaw =
    (typeof args.content === "string" ? args.content : undefined) ??
    input.fullOutput
  const writtenLines =
    contentRaw !== undefined
      ? contentRaw.length > 0
        ? contentRaw.replace(/\r\n/g, "\n").split("\n")
        : []
      : []
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)

  if (effectiveState === "error") {
    const errText = (input.stderr ?? input.preview ?? "Write failed").trim()
    lines.push(makeLine(PSIONIC_GLYPHS.resultConnector, `${errText}${timing}`, "error"))
    appendFeedbackLine(lines, input.feedback)
    return finalizePlan(input, ctx, {
      displayName: "Write",
      argSummary: filePath,
      headerLinkUrl,
      lines
    })
  }

  const totalCount = writtenLines.length || input.totalLines || 0
  const noun = totalCount === 1 ? "line" : "lines"
  const headerText =
    totalCount > 0
      ? `Wrote ${totalCount} ${noun} to ${filePath || "file"}${timing}`
      : `${(input.preview ?? "Wrote file").trim()}${timing}`

  lines.push(
    makeLine(PSIONIC_GLYPHS.resultConnector, headerText, "secondary", {
      styled:
        totalCount > 0
          ? new StyledText([
              fg(ctx.theme.text.secondary)("Wrote "),
              bold(fg(ctx.theme.text.primary)(String(totalCount))),
              fg(ctx.theme.text.secondary)(` ${noun} to `),
              bold(fg(ctx.theme.text.primary)(filePath || "file")),
              ...(timing ? [fg(ctx.theme.text.muted)(timing)] : [])
            ])
          : undefined
    })
  )

  const language = detectDiffLanguage(filePath)
  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_WRITE_PREVIEW_LINES
  const shown = writtenLines.slice(0, cap)
  const gutterWidth = Math.max(2, String(shown.length).length)

  shown.forEach((lineText, idx) => {
    const lineNum = String(idx + 1).padStart(gutterWidth, " ")
    const tinted = buildSyntaxTintedLine(lineText, language, ctx.theme)
    lines.push(
      makeLine("     ", `${lineNum} │ ${lineText}`, "secondary", {
        styled: new StyledText([
          dim(fg(ctx.theme.text.subtle)(`${lineNum} │ `)),
          ...tinted.chunks
        ])
      })
    )
  })

  const hidden = Math.max(0, writtenLines.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }
  appendFeedbackLine(lines, input.feedback)

  return finalizePlan(input, ctx, {
    displayName: "Write",
    argSummary: filePath,
    headerLinkUrl,
    lines,
    truncatedLineCount: hidden
  })
}

/**
 * `Bash` renderer (`S3-16`, `S3-20`):
 * - Running: 5-line rolling live tail + `+N lines` hidden count + elapsed/timeout/bytes +
 *   `(ctrl+b to run in background)`.
 * - Collapsed settled: 3-line stdout + red 3-line stderr + `… +N lines (ctrl+o to expand)` +
 *   exit code / backgrounded badges.
 * - Verbose settled (`Ctrl+O`): full stdout + red stderr.
 */
export function renderBashTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const command =
    readStringArg(args, ["command", "cmd"]) ?? input.summary ?? ""
  const argSummary = truncateText(command.replace(/\s+/g, " ").trim(), 100)

  if (input.state === "queued") {
    return finalizePlan(input, ctx, {
      displayName: "Bash",
      argSummary,
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, "Waiting…", "muted")]
    })
  }
  if (input.state === "awaiting-approval") {
    return finalizePlan(input, ctx, {
      displayName: "Bash",
      argSummary,
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, "Waiting for permission…", "warning")]
    })
  }

  const stdoutLines = splitNonTrailingLines(input.stdout ?? input.fullOutput)
  const stderrLines = splitNonTrailingLines(input.stderr)
  const lines: Array<ToolRenderLine> = []

  // Live streaming state: 5-line rolling tail + elapsed + (ctrl+b to run in background)
  if (input.state === "running") {
    const combined: ReadonlyArray<BashTailLine> = input.liveTail
      ? input.liveTail
      : [
          ...stdoutLines.map((text): BashTailLine => ({ stream: "stdout", text })),
          ...stderrLines.map((text): BashTailLine => ({ stream: "stderr", text }))
        ]
    const totalCount = Math.max(combined.length, input.totalLines ?? 0)
    const visibleTail = combined.slice(Math.max(0, combined.length - MAX_BASH_LIVE_TAIL_LINES))
    const hiddenBeforeTail = Math.max(0, totalCount - visibleTail.length)

    if (hiddenBeforeTail > 0) {
      lines.push(
        makeLine(
          PSIONIC_GLYPHS.resultConnector,
          `+${hiddenBeforeTail} ${hiddenBeforeTail === 1 ? "line" : "lines"}`,
          "muted"
        )
      )
    }

    visibleTail.forEach((entry, idx) => {
      const gutter =
        lines.length === 0 && idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
      lines.push(
        makeLine(
          gutter,
          entry.text,
          entry.stream === "stderr" ? "error" : "secondary",
          { isStderr: entry.stream === "stderr" }
        )
      )
    })

    const metaParts: Array<string> = []
    if (input.elapsedMs !== undefined) {
      metaParts.push(formatCompactDuration(input.elapsedMs))
    } else {
      metaParts.push("Running…")
    }
    if (input.timeoutMs !== undefined && input.timeoutMs > 0) {
      metaParts.push(`timeout ${formatCompactDuration(input.timeoutMs)}`)
    }
    if (input.totalBytes !== undefined && input.totalBytes > 0) {
      metaParts.push(formatCompactBytes(input.totalBytes))
    }
    metaParts.push("(ctrl+b to run in background)")
    const statusGutter = lines.length === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
    lines.push(makeLine(statusGutter, metaParts.join(" · "), "muted"))

    return finalizePlan(input, ctx, {
      displayName: "Bash",
      argSummary,
      lines,
      truncatedLineCount: hiddenBeforeTail
    })
  }

  // Settled state
  const maxLinesPerStream = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  let hiddenLines = 0

  if (stdoutLines.length > 0) {
    const shownStdout = stdoutLines.slice(0, maxLinesPerStream)
    shownStdout.forEach((line, idx) => {
      const gutter = lines.length === 0 && idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
      lines.push(makeLine(gutter, line, "secondary"))
    })
    hiddenLines += Math.max(0, stdoutLines.length - shownStdout.length)
  }

  if (stderrLines.length > 0) {
    const shownStderr = stderrLines.slice(0, maxLinesPerStream)
    shownStderr.forEach((line, idx) => {
      const gutter = lines.length === 0 && idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
      lines.push(makeLine(gutter, line, "error", { isStderr: true }))
    })
    hiddenLines += Math.max(0, stderrLines.length - shownStderr.length)
  }

  if (hiddenLines > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hiddenLines), "muted", { isTruncationHint: true })
    )
  }

  if (lines.length === 0) {
    const fallbackPreview = input.preview?.trim()
    const timing =
      input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
    const emptyText =
      fallbackPreview && fallbackPreview.length > 0
        ? `${fallbackPreview}${timing}`
        : `(No output)${timing}`
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        emptyText,
        input.outcome === "error" || (input.exitCode !== undefined && input.exitCode !== 0)
          ? "error"
          : "muted"
      )
    )
  } else if (input.durationMs !== undefined && ctx.verbose) {
    const meta = [
      formatCompactDuration(input.durationMs),
      ...(input.totalBytes !== undefined ? [formatCompactBytes(input.totalBytes)] : [])
    ].join(" · ")
    lines.push(makeLine("     ", meta, "subtle"))
  }

  appendFeedbackLine(lines, input.feedback)

  return finalizePlan(input, ctx, {
    displayName: "Bash",
    argSummary,
    lines,
    truncatedLineCount: hiddenLines
  })
}

/** `Glob` / `Grep` / `List` renderer (`S3-24`). */
export function renderSearchTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const lower = normalizeToolName(input.name)
  const displayName = getFriendlyToolName(input.name)
  const args = parseToolArgsObject(input)
  const pattern = readStringArg(args, ["pattern", "query", "glob"])
  const targetPath = readStringArg(args, ["path", "dir", "directory", "cwd"])
  const argSummary =
    pattern && targetPath
      ? `${pattern}, ${targetPath}`
      : pattern ?? targetPath ?? input.summary ?? ""

  const pending = buildPendingStateLines(
    input,
    lower === "glob" ? "Finding files…" : lower === "list" || lower === "ls" ? "Listing…" : "Searching…"
  )
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, lines: pending })
  }

  const outputLines = splitNonTrailingLines(input.fullOutput)
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const lines: Array<ToolRenderLine> = []
  let truncated = 0

  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" || effectiveState === "warning") {
    const err = (input.stderr ?? input.preview ?? input.fullOutput ?? "Search failed").trim()
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        `${err}${timing}`,
        effectiveState === "warning" ? "warning" : "error"
      )
    )
    return finalizePlan(input, ctx, { displayName, argSummary, lines })
  }

  if (lower === "grep" || lower === "search") {
    const fileSet = new Set<string>()
    for (const line of outputLines) {
      const colonIdx = line.indexOf(":")
      if (colonIdx > 0) fileSet.add(line.slice(0, colonIdx))
    }
    const matchCount = input.totalLines ?? outputLines.length
    const fileCount = fileSet.size
    const expandHint = !ctx.verbose && outputLines.length > 0 ? " (ctrl+o to expand)" : ""
    const summaryText =
      matchCount === 0
        ? `No matches found${timing}`
        : fileCount > 0
          ? `Found ${matchCount} ${matchCount === 1 ? "match" : "matches"} across ${fileCount} ${fileCount === 1 ? "file" : "files"}${timing}${expandHint}`
          : `Found ${matchCount} ${matchCount === 1 ? "match" : "matches"}${timing}${expandHint}`

    lines.push(
      makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", {
        styled:
          matchCount > 0
            ? new StyledText([
                fg(ctx.theme.text.secondary)("Found "),
                bold(fg(ctx.theme.text.primary)(String(matchCount))),
                fg(ctx.theme.text.secondary)(
                  fileCount > 0
                    ? ` ${matchCount === 1 ? "match" : "matches"} across `
                    : ` ${matchCount === 1 ? "match" : "matches"}`
                ),
                ...(fileCount > 0
                  ? [
                      bold(fg(ctx.theme.text.primary)(String(fileCount))),
                      fg(ctx.theme.text.secondary)(` ${fileCount === 1 ? "file" : "files"}`)
                    ]
                  : []),
                ...(timing ? [fg(ctx.theme.text.muted)(timing)] : []),
                ...(expandHint ? [dim(fg(ctx.theme.text.muted)(expandHint))] : [])
              ])
            : undefined
      })
    )
    if (ctx.verbose && outputLines.length > 0) {
      const shown = outputLines.slice(0, MAX_VERBOSE_OUTPUT_LINES)
      shown.forEach((m) => lines.push(makeLine("     ", m, "secondary")))
      truncated = Math.max(0, outputLines.length - shown.length)
    } else if (outputLines.length > 0) {
      truncated = outputLines.length
    }
  } else {
    const fileCount = input.totalLines ?? outputLines.length
    const noun = lower === "list" || lower === "ls" ? (fileCount === 1 ? "entry" : "entries") : fileCount === 1 ? "file" : "files"
    const expandHint = !ctx.verbose && outputLines.length > 0 ? " (ctrl+o to expand)" : ""
    const summaryText =
      fileCount === 0
        ? `No ${noun} found${timing}`
        : `Found ${fileCount} ${noun}${timing}${expandHint}`
    lines.push(
      makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", {
        styled:
          fileCount > 0
            ? new StyledText([
                fg(ctx.theme.text.secondary)("Found "),
                bold(fg(ctx.theme.text.primary)(String(fileCount))),
                fg(ctx.theme.text.secondary)(` ${noun}`),
                ...(timing ? [fg(ctx.theme.text.muted)(timing)] : []),
                ...(expandHint ? [dim(fg(ctx.theme.text.muted)(expandHint))] : [])
              ])
            : undefined
      })
    )
    if (ctx.verbose && outputLines.length > 0) {
      const shown = outputLines.slice(0, MAX_VERBOSE_OUTPUT_LINES)
      shown.forEach((f) =>
        lines.push(
          makeLine("     ", f, "secondary", {
            linkUrl: ctx.enableLinks !== false ? buildFileLinkUrl(f, ctx.cwd) : undefined
          })
        )
      )
      truncated = Math.max(0, outputLines.length - shown.length)
    } else if (outputLines.length > 0) {
      truncated = outputLines.length
    }
  }

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    lines,
    truncatedLineCount: truncated
  })
}

/** Inline `Agent` / Subagent `├─`/`└─` tree renderer (`S3-26`). */
export function renderAgentTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const tree = input.agentTree
  const agentType =
    tree?.agentType ??
    readStringArg(args, ["subagent_type", "agentType", "type", "role"]) ??
    "agent"
  const description =
    tree?.label ??
    readStringArg(args, ["description", "name", "task"]) ??
    input.summary ??
    agentType
  const argSummary = truncateText(description, 80)

  const badgeTone: ToolBadgeTone =
    input.state === "error" || input.outcome === "error"
      ? "error"
      : input.state === "warning" || input.outcome === "interrupted"
        ? "warning"
        : "info"
  const typeBadge: ToolStatusBadge = {
    label: tree?.model ? `${agentType} · ${tree.model}` : agentType,
    tone: badgeTone
  }

  const lines: Array<ToolRenderLine> = []
  const metaParts: Array<string> = []
  const uses = tree?.toolUses ?? 0
  metaParts.push(`${uses} ${uses === 1 ? "tool use" : "tool uses"}`)
  if (tree?.tokens !== undefined) {
    metaParts.push(`${formatCompactTokens(tree.tokens)} tokens`)
  }
  const dur = input.durationMs ?? input.elapsedMs
  if (dur !== undefined) {
    metaParts.push(formatCompactDuration(dur))
  }
  if (tree?.effort) {
    metaParts.push(`effort:${tree.effort}`)
  }

  const recent = (tree?.recentTools ?? []).slice(-3)
  const hasVerbosePromptOrResponse =
    ctx.verbose &&
    ((tree?.prompt && tree.prompt.trim().length > 0) ||
      (tree?.response && tree.response.trim().length > 0))

  const hasSubItems = recent.length > 0 || hasVerbosePromptOrResponse
  lines.push(
    makeLine(
      PSIONIC_GLYPHS.resultConnector,
      metaParts.join(" · "),
      input.state === "running" ? "accent" : "secondary",
      {
        styled: new StyledText([
          bold(fg(ctx.theme.text.primary)(`${uses} ${uses === 1 ? "tool use" : "tool uses"}`)),
          ...(tree?.tokens !== undefined
            ? [fg(ctx.theme.text.muted)(` · ${formatCompactTokens(tree.tokens)} tokens`)]
            : []),
          ...(dur !== undefined
            ? [fg(ctx.theme.text.muted)(` · ${formatCompactDuration(dur)}`)]
            : []),
          ...(tree?.effort ? [dim(fg(ctx.theme.text.subtle)(` · ${tree.effort}`))] : [])
        ])
      }
    )
  )

  recent.forEach((child, idx) => {
    const isLast = idx === recent.length - 1 && !hasVerbosePromptOrResponse
    const branch = isLast ? "  └─ " : "  ├─ "
    const friendly = getFriendlyToolName(child.name)
    const childArg = child.summary ? `(${truncateText(child.summary, 60)})` : ""
    const childTiming =
      child.durationMs !== undefined ? ` · ${formatCompactDuration(child.durationMs)}` : ""
    const tone: ToolRenderTone =
      child.state === "error"
        ? "error"
        : child.state === "warning"
          ? "warning"
          : child.state === "running"
            ? "accent"
            : "muted"
    lines.push(makeLine(branch, `${friendly}${childArg}${childTiming}`, tone))
  })

  if (ctx.verbose && tree?.prompt && tree.prompt.trim().length > 0) {
    const promptLines = splitNonTrailingLines(tree.prompt).slice(0, 40)
    promptLines.forEach((pLine, idx) => {
      const branch =
        idx === promptLines.length - 1 && !tree.response ? "  └─ " : "  ├─ "
      lines.push(
        makeLine(branch, idx === 0 ? `Prompt: ${pLine}` : pLine, "muted")
      )
    })
  }

  let truncated = 0
  if (ctx.verbose && tree?.response && tree.response.trim().length > 0) {
    const respLines = splitNonTrailingLines(tree.response)
    const shown = respLines.slice(0, MAX_VERBOSE_OUTPUT_LINES)
    shown.forEach((rLine, idx) => {
      const branch = idx === shown.length - 1 ? "  └─ " : "  ├─ "
      lines.push(makeLine(branch, rLine, "secondary"))
    })
    truncated = Math.max(0, respLines.length - shown.length)
  } else if (!ctx.verbose && (tree?.response || tree?.prompt) && !hasSubItems) {
    lines.push(
      makeLine("  └─ ", "(ctrl+o to expand prompt & response)", "muted", {
        isTruncationHint: true
      })
    )
  }

  return finalizePlan(input, ctx, {
    displayName: "Agent",
    argSummary,
    badge: typeBadge,
    lines,
    truncatedLineCount: truncated
  })
}

/** `WebFetch` renderer (`S3-25`). */
export function renderWebFetchTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.webFetchInfo
  const url = info?.url ?? readStringArg(args, ["url", "uri"]) ?? input.summary ?? ""
  const headerLinkUrl =
    ctx.enableLinks !== false && /^https?:\/\//i.test(url) ? url : undefined

  const pending = buildPendingStateLines(input, "Fetching…")
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName: "WebFetch",
      argSummary: truncateText(url, 88),
      headerLinkUrl,
      lines: pending
    })
  }

  const lines: Array<ToolRenderLine> = []
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const statusCode = info?.statusCode
  const statusText = info?.statusText ?? (statusCode === 200 ? "OK" : undefined)
  const statusLabel =
    statusCode !== undefined
      ? statusText
        ? `${statusCode} ${statusText}`
        : String(statusCode)
      : undefined
  const byteSize =
    info?.byteSize ??
    input.totalBytes ??
    (input.fullOutput !== undefined ? Buffer.byteLength(input.fullOutput, "utf8") : undefined)

  const summaryParts: Array<string> = []
  if (byteSize !== undefined) {
    summaryParts.push(`Received ${formatCompactBytes(byteSize)}`)
  } else {
    summaryParts.push((input.preview ?? "Fetched").trim())
  }
  if (statusLabel) summaryParts.push(`(${statusLabel})`)
  if (info?.cached) summaryParts.push("· cached")

  const statusTone: ToolRenderTone =
    statusCode !== undefined && statusCode >= 400
      ? "error"
      : input.outcome === "error" || input.state === "error"
        ? "error"
        : "secondary"

  lines.push(
    makeLine(
      PSIONIC_GLYPHS.resultConnector,
      `${summaryParts.join(" ")}${timing}`,
      statusTone,
      {
        styled:
          byteSize !== undefined
            ? new StyledText([
                fg(ctx.theme.text.secondary)("Received "),
                bold(fg(ctx.theme.text.primary)(formatCompactBytes(byteSize))),
                ...(statusLabel
                  ? [
                      fg(
                        statusCode !== undefined && statusCode >= 400
                          ? ctx.theme.feedback.error
                          : ctx.theme.feedback.success
                      )(` (${statusLabel})`)
                    ]
                  : []),
                ...(info?.cached ? [dim(fg(ctx.theme.feedback.info)(" · cached"))] : []),
                ...(timing ? [fg(ctx.theme.text.muted)(timing)] : [])
              ])
            : undefined
      }
    )
  )

  const bodyLines = splitNonTrailingLines(input.fullOutput)
  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  const shown = bodyLines.slice(0, cap)
  shown.forEach((line) => lines.push(makeLine("     ", line, "secondary")))
  const hidden = Math.max(0, bodyLines.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }

  return finalizePlan(input, ctx, {
    displayName: "WebFetch",
    argSummary: truncateText(url, 88),
    headerLinkUrl,
    lines,
    truncatedLineCount: hidden
  })
}

/** `WebSearch` renderer (`S3-25`). */
export function renderWebSearchTool(
  input: ToolRenderInput,
  ctx: ToolRenderContext
): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.webSearchInfo
  const query = info?.query ?? readStringArg(args, ["query", "q"]) ?? input.summary ?? ""

  if (input.state === "running") {
    const progress =
      input.progressDetail ??
      (info?.resultCount !== undefined
        ? `Searching "${truncateText(query, 48)}" · ${info.resultCount} results…`
        : `Searching "${truncateText(query, 56)}"…`)
    return finalizePlan(input, ctx, {
      displayName: "WebSearch",
      argSummary: truncateText(query, 80),
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, progress, "muted")]
    })
  }
  const pending = buildPendingStateLines(input, "Searching…")
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName: "WebSearch",
      argSummary: truncateText(query, 80),
      lines: pending
    })
  }

  const lines: Array<ToolRenderLine> = []
  const searches = info?.searchCount ?? 1
  const dur =
    input.durationMs !== undefined ? ` in ${formatCompactDuration(input.durationMs)}` : ""
  const resultCount = info?.resultCount ?? info?.results?.length
  const countPart =
    resultCount !== undefined
      ? ` · ${resultCount} ${resultCount === 1 ? "result" : "results"}`
      : ""

  lines.push(
    makeLine(
      PSIONIC_GLYPHS.resultConnector,
      `Did ${searches} ${searches === 1 ? "search" : "searches"}${dur}${countPart}`,
      "secondary",
      {
        styled: new StyledText([
          fg(ctx.theme.text.secondary)("Did "),
          bold(fg(ctx.theme.text.primary)(String(searches))),
          fg(ctx.theme.text.secondary)(` ${searches === 1 ? "search" : "searches"}${dur}`),
          ...(countPart ? [fg(ctx.theme.text.muted)(countPart)] : [])
        ])
      }
    )
  )

  let hidden = 0
  if (info?.results && info.results.length > 0) {
    const cap = ctx.verbose ? info.results.length : MAX_COLLAPSED_OUTPUT_LINES
    const shown = info.results.slice(0, cap)
    shown.forEach((item) => {
      const safeUrl = /^https?:\/\//i.test(item.url) ? item.url : undefined
      lines.push(
        makeLine("     ", `${item.title} — ${item.url}`, "secondary", {
          linkUrl: ctx.enableLinks !== false ? safeUrl : undefined,
          styled: new StyledText([
            fg(ctx.theme.text.primary)(item.title),
            fg(ctx.theme.text.muted)(" — "),
            safeUrl && ctx.enableLinks !== false
              ? link(safeUrl)(underline(fg(ctx.theme.syntax.link)(item.url)))
              : fg(ctx.theme.syntax.link)(item.url)
          ])
        })
      )
      if (ctx.verbose && item.snippet) {
        lines.push(makeLine("       ", truncateText(item.snippet, 120), "muted"))
      }
    })
    hidden = Math.max(0, info.results.length - shown.length)
  } else {
    const bodyLines = splitNonTrailingLines(input.fullOutput)
    const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
    const shown = bodyLines.slice(0, cap)
    shown.forEach((l) => lines.push(makeLine("     ", l, "secondary")))
    hidden = Math.max(0, bodyLines.length - shown.length)
  }

  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }

  return finalizePlan(input, ctx, {
    displayName: "WebSearch",
    argSummary: truncateText(query, 80),
    lines,
    truncatedLineCount: hidden
  })
}

function formatMcpKvHeader(args: Readonly<Record<string, unknown>>, fallback?: string): string {
  const entries = Object.entries(args)
  if (entries.length === 0) return truncateText(fallback ?? "", MAX_MCP_HEADER_CHARS)
  const parts: Array<string> = []
  for (const [k, v] of entries) {
    const valStr =
      typeof v === "string"
        ? v
        : typeof v === "number" || typeof v === "boolean"
          ? String(v)
          : JSON.stringify(v)
    parts.push(`${k}: ${valStr}`)
  }
  return truncateText(parts.join(", "), MAX_MCP_HEADER_CHARS)
}

function unwrapMcpJsonToKvLines(raw: string | undefined, parsedInput?: unknown): ReadonlyArray<{
  readonly text: string
  readonly linkUrl?: string | undefined
}> {
  let value: unknown = parsedInput
  if (value === undefined && raw && raw.trim().length > 0) {
    const trimmed = raw.trim()
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        value = JSON.parse(trimmed)
      } catch {
        // Not valid JSON — fall back to raw lines
      }
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length > 0) {
      const keyWidth = Math.min(
        24,
        entries.reduce((max, [k]) => Math.max(max, k.length), 0)
      )
      return entries.map(([k, v]) => {
        const renderedVal =
          typeof v === "string"
            ? v
            : typeof v === "number" || typeof v === "boolean" || v === null
              ? String(v)
              : JSON.stringify(v)
        const paddedKey = k.padEnd(keyWidth, " ")
        const linkUrl =
          typeof v === "string" && /^https?:\/\//i.test(v.trim()) ? v.trim() : undefined
        return {
          text: `${paddedKey} : ${renderedVal}`,
          ...(linkUrl !== undefined ? { linkUrl } : {})
        }
      })
    }
  }

  return splitNonTrailingLines(raw).map((line) => {
    const urlMatch = line.match(/https?:\/\/[^\s)]+/i)
    return {
      text: line,
      ...(urlMatch ? { linkUrl: urlMatch[0] } : {})
    }
  })
}

/** `MCP` tool renderer: 80-char `k: v` header, progress bar, JSON→KV, >10k-token warning (`S3-27`). */
export function renderMcpTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.mcpInfo
  const displayName =
    info?.serverName && info.toolName
      ? `MCP · ${info.serverName} / ${info.toolName}`
      : getFriendlyToolName(input.name)
  const argSummary = formatMcpKvHeader(args, input.summary)

  if (input.state === "running") {
    const pct =
      info?.progressPercent ??
      input.progressPercent ??
      (info?.progressCurrent !== undefined && info?.progressTotal && info.progressTotal > 0
        ? (info.progressCurrent / info.progressTotal) * 100
        : input.progressCurrent !== undefined && input.progressTotal && input.progressTotal > 0
          ? (input.progressCurrent / input.progressTotal) * 100
          : undefined)
    const msg = info?.progressMessage ?? input.progressDetail ?? "Running MCP tool…"
    const progressText = pct !== undefined ? `${formatProgressBar(pct)} · ${msg}` : msg
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, progressText, "info")]
    })
  }
  const pending = buildPendingStateLines(input, "Running MCP tool…")
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, lines: pending })
  }

  const lines: Array<ToolRenderLine> = []
  const rawBody = input.fullOutput ?? input.preview ?? ""
  const estimatedTokens =
    info?.estimatedTokens ?? Math.ceil(rawBody.length / 4)

  if (estimatedTokens > MCP_LARGE_RESPONSE_TOKEN_THRESHOLD) {
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        `! Large MCP response (~${formatCompactTokens(estimatedTokens)} tokens)`,
        "warning"
      )
    )
  }

  const kvLines = unwrapMcpJsonToKvLines(rawBody, info?.parsedJson)
  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  const maxLineChars = ctx.verbose ? 400 : 180
  const shown = kvLines.slice(0, cap)
  shown.forEach((entry, idx) => {
    const gutter = lines.length === 0 && idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
    lines.push(
      makeLine(gutter, truncateText(entry.text, maxLineChars), "secondary", {
        linkUrl: ctx.enableLinks !== false ? entry.linkUrl : undefined
      })
    )
  })
  const hidden = Math.max(0, kvLines.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }

  if (lines.length === 0) {
    const timing =
      input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
    lines.push(makeLine(PSIONIC_GLYPHS.resultConnector, `Completed${timing}`, "secondary"))
  }

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    lines,
    truncatedLineCount: hidden
  })
}

const LSP_OP_LABELS: Readonly<Record<string, { readonly label: string; readonly noun: [string, string] }>> = {
  gotodefinition: { label: "Definition", noun: ["definition", "definitions"] },
  definition: { label: "Definition", noun: ["definition", "definitions"] },
  findreferences: { label: "References", noun: ["reference", "references"] },
  references: { label: "References", noun: ["reference", "references"] },
  hover: { label: "Hover", noun: ["hover", "hovers"] },
  documentsymbol: { label: "Symbols", noun: ["symbol", "symbols"] },
  workspacesymbol: { label: "Workspace Symbols", noun: ["symbol", "symbols"] },
  gotoimplementation: { label: "Implementation", noun: ["implementation", "implementations"] },
  preparecallhierarchy: { label: "Call Hierarchy", noun: ["item", "items"] },
  incomingcalls: { label: "Incoming Calls", noun: ["caller", "callers"] },
  outgoingcalls: { label: "Outgoing Calls", noun: ["callee", "callees"] }
}

/** `LSP` tool renderer (`S3-32`). */
export function renderLspTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.lspInfo
  const rawOp =
    info?.operation ?? readStringArg(args, ["operation", "method", "op"]) ?? "query"
  const opMeta = LSP_OP_LABELS[rawOp.toLowerCase()] ?? {
    label: rawOp,
    noun: ["result", "results"] as [string, string]
  }
  const filePath = info?.filePath ?? readStringArg(args, ["filePath", "file_path", "path"])
  const line = info?.line ?? readNumberArg(args, ["line"])
  const char = info?.character ?? readNumberArg(args, ["character", "column"])
  const posSuffix =
    filePath && line !== undefined
      ? `${filePath}:${line}${char !== undefined ? `:${char}` : ""}`
      : filePath ?? input.summary ?? ""
  const argSummary = info?.symbol
    ? `${opMeta.label} · ${info.symbol}${posSuffix ? ` @ ${posSuffix}` : ""}`
    : posSuffix
      ? `${opMeta.label} · ${posSuffix}`
      : opMeta.label
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(filePath, ctx.cwd) : undefined

  const pending = buildPendingStateLines(input, `Running LSP ${opMeta.label}…`)
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName: "LSP",
      argSummary,
      headerLinkUrl,
      lines: pending
    })
  }

  const locations = info?.locations ?? splitNonTrailingLines(input.fullOutput)
  const matchCount = info?.matchCount ?? locations.length
  const fileCount =
    info?.fileCount ??
    new Set(locations.map((loc) => loc.split(":")[0]).filter(Boolean)).size
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const [singular, plural] = opMeta.noun
  const noun = matchCount === 1 ? singular : plural
  const expandHint = !ctx.verbose && locations.length > 0 ? " (ctrl+o to expand)" : ""
  const summaryText =
    matchCount === 0
      ? `No ${plural} found${timing}`
      : fileCount > 0
        ? `Found ${matchCount} ${noun} across ${fileCount} ${fileCount === 1 ? "file" : "files"}${timing}${expandHint}`
        : `Found ${matchCount} ${noun}${timing}${expandHint}`

  const lines: Array<ToolRenderLine> = [
    makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", {
      styled:
        matchCount > 0
          ? new StyledText([
              fg(ctx.theme.text.secondary)("Found "),
              bold(fg(ctx.theme.text.primary)(String(matchCount))),
              fg(ctx.theme.text.secondary)(` ${noun}`),
              ...(fileCount > 0
                ? [
                    fg(ctx.theme.text.secondary)(" across "),
                    bold(fg(ctx.theme.text.primary)(String(fileCount))),
                    fg(ctx.theme.text.secondary)(` ${fileCount === 1 ? "file" : "files"}`)
                  ]
                : []),
              ...(timing ? [fg(ctx.theme.text.muted)(timing)] : []),
              ...(expandHint ? [dim(fg(ctx.theme.text.muted)(expandHint))] : [])
            ])
          : undefined
    })
  ]

  let truncated = 0
  if (ctx.verbose && locations.length > 0) {
    const shown = locations.slice(0, MAX_VERBOSE_OUTPUT_LINES)
    shown.forEach((loc) => lines.push(makeLine("     ", loc, "secondary")))
    truncated = Math.max(0, locations.length - shown.length)
  } else if (locations.length > 0) {
    truncated = locations.length
  }

  return finalizePlan(input, ctx, {
    displayName: "LSP",
    argSummary,
    headerLinkUrl,
    lines,
    truncatedLineCount: truncated
  })
}

function readRawToolOutput(input: ToolRenderInput): string | undefined {
  return input.fullOutput ?? input.output ?? input.stdout
}

function tryParseJsonObject(raw: string | undefined): Record<string, unknown> | undefined {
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

/** `Plan` (`enter_plan_mode`, `exit_plan_mode`, `plan`) renderer (`S3-29`). */
export function renderPlanTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const lower = normalizeToolName(input.name)
  const info = input.planInfo
  const args = parseToolArgsObject(input)
  const rawOut = readRawToolOutput(input)
  const parsed = tryParseJsonObject(rawOut)

  const parsedPlanPath = parsed
    ? readStringArg(parsed, ["planFilePath", "planPath", "plan_path", "path"])
    : undefined
  const parsedTitle = parsed ? readStringArg(parsed, ["title"]) : undefined
  const parsedStatus = parsed ? readStringArg(parsed, ["status"]) : undefined
  const parsedNextMode = parsed
    ? readStringArg(parsed, ["nextPermissionMode", "next_permission_mode", "permissionMode"])
    : undefined
  const parsedPlanMd = parsed
    ? readStringArg(parsed, ["plan", "planMarkdown", "plan_markdown", "planContent"])
    : undefined
  const parsedFeedback = parsed ? readStringArg(parsed, ["feedback"]) : undefined
  const parsedMessage = parsed ? readStringArg(parsed, ["message", "error"]) : undefined
  const parsedApproved =
    parsed && typeof parsed["approved"] === "boolean"
      ? parsed["approved"]
      : parsedStatus === "approved"
        ? true
        : parsedStatus === "rejected" || parsedStatus === "revised" || parsedStatus === "cancelled"
          ? false
          : undefined

  const planPath =
    info?.planPath ??
    parsedPlanPath ??
    readStringArg(args, ["planFilePath", "planPath", "plan_path", "path"])
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(planPath, ctx.cwd) : undefined

  const isEnter = info?.action === "enter" || lower === "enter_plan_mode"
  const displayName = isEnter
    ? "EnterPlanMode"
    : lower === "exit_plan_mode" || info?.action === "exit"
      ? "ExitPlanMode"
      : "Plan"
  const title = info?.title ?? parsedTitle ?? readStringArg(args, ["title"])
  const argSummary = title ?? planPath ?? input.summary ?? ""

  if (isEnter) {
    const pendingEnter = buildPendingStateLines(input, "Entering plan mode…")
    if (pendingEnter) {
      return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines: pendingEnter })
    }
    const effectiveEnterState = resolveEffectiveVisualState(input.state, input.outcome)
    if (
      effectiveEnterState === "error" ||
      effectiveEnterState === "warning" ||
      (parsed && parsed["ok"] === false)
    ) {
      const errText =
        parsedMessage ??
        (parsed === undefined ? rawOut?.trim() : undefined) ??
        input.stderr?.trim() ??
        input.preview?.trim() ??
        "Plan mode declined"
      return finalizePlan(input, ctx, {
        displayName,
        argSummary,
        headerLinkUrl,
        badge: {
          label: effectiveEnterState === "error" ? "Error" : "Declined",
          tone: effectiveEnterState === "error" ? "error" : "warning"
        },
        lines: [
          makeLine(
            PSIONIC_GLYPHS.resultConnector,
            errText,
            effectiveEnterState === "error" ? "error" : "warning"
          )
        ]
      })
    }
    const statusSuffix =
      parsedStatus && parsedStatus !== "drafting" ? ` (${parsedStatus})` : ""
    const text = planPath
      ? `Entered plan mode${statusSuffix} · ${planPath}`
      : `Entered plan mode${statusSuffix}`
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      headerLinkUrl,
      badge: { label: "Plan mode", tone: "info" },
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, text, "info", { linkUrl: headerLinkUrl })]
    })
  }

  const pending = buildPendingStateLines(input, "Reviewing plan…")
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines: pending })
  }

  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" && info === undefined && parsed === undefined) {
    const errText = (input.stderr ?? rawOut ?? input.preview ?? "Exit plan mode failed").trim()
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      headerLinkUrl,
      badge: { label: "Error", tone: "error" },
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, errText, "error")]
    })
  }

  const lines: Array<ToolRenderLine> = []
  const approved =
    info?.approved ??
    parsedApproved ??
    (input.outcome !== "rejected" &&
      input.state !== "error" &&
      !(parsed && parsed["ok"] === false))
  const isCancelled =
    parsedStatus === "cancelled" || (parsed && parsed["option"] === "cancel")
  const badge: ToolStatusBadge = approved
    ? { label: info?.decisionLabel ?? "Plan approved", tone: "success" }
    : {
        label: info?.decisionLabel ?? (isCancelled ? "Plan cancelled" : "Plan revised"),
        tone: "warning"
      }

  const headerParts: Array<string> = []
  if (planPath) {
    headerParts.push(`${approved ? "Approved plan" : "Plan not approved"} · ${planPath}`)
  } else {
    headerParts.push(
      approved ? "Plan approved" : isCancelled ? "Plan review cancelled" : "Plan revision requested"
    )
  }
  if (approved && parsedNextMode) {
    headerParts.push(`mode: ${parsedNextMode}`)
  }
  if (approved && parsed && parsed["clearContext"] === true) {
    headerParts.push("context cleared")
  }
  if (!approved && parsedStatus && parsedStatus !== "rejected" && parsedStatus !== "revised") {
    headerParts.push(parsedStatus)
  }
  const headerLine = headerParts.join(" · ")

  lines.push(
    makeLine(
      PSIONIC_GLYPHS.resultConnector,
      headerLine,
      approved ? "success" : "warning",
      { linkUrl: headerLinkUrl }
    )
  )

  const inlineArgPlan = readStringArg(args, ["plan"])
  const planMd =
    info?.planMarkdown ??
    parsedPlanMd ??
    (parsed !== undefined ? inlineArgPlan : (rawOut ?? inlineArgPlan))
  const mdLines = splitNonTrailingLines(planMd)
  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  const shown = mdLines.slice(0, cap)
  shown.forEach((l) => lines.push(makeLine("     ", l, "secondary")))
  const hidden = Math.max(0, mdLines.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }
  appendFeedbackLine(lines, input.feedback ?? parsedFeedback)

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    headerLinkUrl,
    badge,
    lines,
    truncatedLineCount: hidden
  })
}

export const renderPlanModeTool: ToolRendererFn = renderPlanTool

function formatQuestionAnswerValue(val: unknown): string | undefined {
  if (typeof val === "string") {
    const trimmed = val.trim()
    return trimmed.length > 0 ? trimmed : undefined
  }
  if (typeof val === "number" || typeof val === "boolean") {
    return String(val)
  }
  if (Array.isArray(val)) {
    const parts = val
      .map((item) =>
        typeof item === "string"
          ? item.trim()
          : typeof item === "number" || typeof item === "boolean"
            ? String(item)
            : ""
      )
      .filter((s) => s.length > 0)
    return parts.length > 0 ? parts.join(", ") : undefined
  }
  if (val && typeof val === "object") {
    const obj = val as Record<string, unknown>
    return (
      formatQuestionAnswerValue(obj["value"]) ??
      formatQuestionAnswerValue(obj["answer"]) ??
      formatQuestionAnswerValue(obj["selectedLabels"]) ??
      formatQuestionAnswerValue(obj["selected"])
    )
  }
  return undefined
}

const RESERVED_QUESTION_PAYLOAD_KEYS = new Set([
  "ok",
  "status",
  "summary",
  "questions",
  "details",
  "answers",
  "declined",
  "declineReason",
  "decline_reason",
  "note",
  "error"
])

function extractParsedQuestionInfo(
  input: ToolRenderInput,
  args: Readonly<Record<string, unknown>>
): AskUserQuestionRenderInfo | undefined {
  const rawOut = readRawToolOutput(input)
  const parsed = tryParseJsonObject(rawOut)
  if (!parsed) return undefined

  const status = typeof parsed["status"] === "string" ? parsed["status"] : undefined
  if (
    parsed["declined"] === true ||
    status === "cancelled" ||
    status === "declined" ||
    status === "chat"
  ) {
    const reason =
      readStringArg(parsed, ["declineReason", "decline_reason", "note", "error"]) ??
      (status === "chat" ? "User chose to chat about this" : "User declined questions")
    return { declined: true, declineReason: reason }
  }

  interface QuestionSpec {
    readonly question: string
    readonly header?: string | undefined
    readonly id?: string | undefined
  }
  const rawQuestionsSource = Array.isArray(parsed["questions"])
    ? parsed["questions"]
    : Array.isArray(args["questions"])
      ? args["questions"]
      : []
  const questionSpecs: Array<QuestionSpec> = []
  for (const item of rawQuestionsSource) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>
      const q = readStringArg(rec, ["question", "prompt", "header", "id"])
      if (q) {
        questionSpecs.push({
          question: q,
          header: readStringArg(rec, ["header"]),
          id: readStringArg(rec, ["id"])
        })
      }
    }
  }

  const resolvedAnswers: Array<AskUserQuestionAnswerItem> = []

  // 1. Structured `details: [{ question, header, value, selectedLabels }]`
  if (Array.isArray(parsed["details"])) {
    for (const detail of parsed["details"]) {
      if (detail && typeof detail === "object" && !Array.isArray(detail)) {
        const d = detail as Record<string, unknown>
        const q = readStringArg(d, ["question", "header"])
        const a = formatQuestionAnswerValue(d["value"] ?? d["selectedLabels"] ?? d["answer"])
        if (q && a) {
          resolvedAnswers.push({ question: q, answer: a })
        }
      }
    }
  }

  // 2. Array `answers: [{ question, answer }]`
  if (resolvedAnswers.length === 0 && Array.isArray(parsed["answers"])) {
    for (let i = 0; i < parsed["answers"].length; i += 1) {
      const entry = parsed["answers"][i]
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const rec = entry as Record<string, unknown>
        const q =
          readStringArg(rec, ["question", "header"]) ?? questionSpecs[i]?.question
        const a = formatQuestionAnswerValue(rec["answer"] ?? rec["value"] ?? rec["selected"])
        if (q && a) {
          resolvedAnswers.push({ question: q, answer: a })
        }
      }
    }
  }

  // 3. Record `answers: Record<string, string | string[]>` or direct top-level map
  const mapCandidate: Record<string, unknown> | undefined =
    resolvedAnswers.length === 0 &&
    parsed["answers"] &&
    typeof parsed["answers"] === "object" &&
    !Array.isArray(parsed["answers"])
      ? (parsed["answers"] as Record<string, unknown>)
      : resolvedAnswers.length === 0 && parsed["ok"] !== false
        ? Object.fromEntries(
            Object.entries(parsed).filter(([k]) => !RESERVED_QUESTION_PAYLOAD_KEYS.has(k))
          )
        : undefined

  if (mapCandidate && Object.keys(mapCandidate).length > 0) {
    const consumedKeys = new Set<string>()
    for (let i = 0; i < questionSpecs.length; i += 1) {
      const spec = questionSpecs[i]!
      const candidateKeys = [
        spec.question,
        ...(spec.id ? [spec.id] : []),
        ...(spec.header ? [spec.header] : []),
        String(i)
      ]
      for (const key of candidateKeys) {
        if (Object.prototype.hasOwnProperty.call(mapCandidate, key) && !consumedKeys.has(key)) {
          const formatted = formatQuestionAnswerValue(mapCandidate[key])
          if (formatted) {
            consumedKeys.add(key)
            resolvedAnswers.push({ question: spec.question, answer: formatted })
            break
          }
        }
      }
    }
    for (const [key, rawVal] of Object.entries(mapCandidate)) {
      if (consumedKeys.has(key)) continue
      const formatted = formatQuestionAnswerValue(rawVal)
      if (formatted) {
        resolvedAnswers.push({ question: key, answer: formatted })
      }
    }
  }

  return resolvedAnswers.length > 0 ? { answers: resolvedAnswers } : undefined
}

/** `AskUserQuestion` renderer (`S3-31`). */
export function renderAskUserQuestionTool(
  input: ToolRenderInput,
  ctx: ToolRenderContext
): ToolRenderPlan {
  const args = parseToolArgsObject(input)
  const info = input.questionInfo ?? extractParsedQuestionInfo(input, args)
  const argSummary = input.summary ?? ""

  if (input.state === "running" || input.state === "awaiting-approval") {
    return finalizePlan(input, ctx, {
      displayName: "AskUserQuestion",
      argSummary,
      badge: { label: "Waiting for user", tone: "info" },
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, "Waiting for user response…", "info")]
    })
  }

  if (info?.declined || input.outcome === "rejected" || input.outcome === "interrupted") {
    const reason = info?.declineReason ?? input.preview ?? "User declined questions"
    return finalizePlan(input, ctx, {
      displayName: "AskUserQuestion",
      argSummary,
      badge: { label: "Declined", tone: "warning" },
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, reason, "warning")]
    })
  }

  const answers = info?.answers ?? []
  const lines: Array<ToolRenderLine> = []
  if (answers.length > 0) {
    answers.forEach((item, idx) => {
      const gutter = idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     "
      lines.push(
        makeLine(gutter, `${item.question} → ${item.answer}`, "secondary", {
          styled: new StyledText([
            fg(ctx.theme.text.muted)(item.question),
            fg(ctx.theme.text.subtle)(" → "),
            bold(fg(ctx.theme.text.primary)(item.answer))
          ])
        })
      )
    })
  } else {
    const rawOut = readRawToolOutput(input)
    const parsed = tryParseJsonObject(rawOut)
    const parsedFallback = parsed
      ? readStringArg(parsed, ["summary", "error", "note"])
      : undefined
    const fallback = (
      parsedFallback ??
      input.preview ??
      (parsed === undefined ? rawOut : undefined) ??
      "Answered"
    ).trim()
    lines.push(
      makeLine(
        PSIONIC_GLYPHS.resultConnector,
        fallback,
        resolveEffectiveVisualState(input.state, input.outcome) === "error" ? "error" : "secondary"
      )
    )
  }

  return finalizePlan(input, ctx, {
    displayName: "AskUserQuestion",
    argSummary,
    lines
  })
}

/** `NotebookRead` / `NotebookEdit` compact card renderer (`S3-30`). */
export function renderNotebookTool(
  input: ToolRenderInput,
  ctx: ToolRenderContext
): ToolRenderPlan {
  const lower = normalizeToolName(input.name)
  const isEdit = lower === "notebook_edit" || lower === "notebookedit"
  const displayName = isEdit ? "NotebookEdit" : "NotebookRead"
  const args = parseToolArgsObject(input)
  const rawOut = readRawToolOutput(input)
  const parsed = tryParseJsonObject(rawOut)

  const notebookPath =
    readStringArg(args, ["notebook_path", "notebookPath", "file_path", "filePath", "path"]) ??
    (parsed ? readStringArg(parsed, ["notebookPath", "notebook_path", "path"]) : undefined) ??
    input.summary ??
    ""
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(notebookPath, ctx.cwd) : undefined

  const cellStart = readNumberArg(args, ["cell_start", "cellStart"])
  const cellEnd = readNumberArg(args, ["cell_end", "cellEnd"])
  const rangeSuffix =
    !isEdit && cellStart !== undefined && cellEnd !== undefined
      ? `:${cellStart}-${cellEnd}`
      : !isEdit && cellStart !== undefined
        ? `:${cellStart}`
        : ""
  const argSummary = `${notebookPath}${rangeSuffix}`.trim()

  const pending = buildPendingStateLines(
    input,
    isEdit ? "Editing notebook…" : "Reading notebook…"
  )
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines: pending })
  }

  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" || (parsed && parsed["ok"] === false)) {
    const errText = (
      (parsed ? readStringArg(parsed, ["error", "message"]) : undefined) ??
      input.stderr ??
      (parsed === undefined ? rawOut : undefined) ??
      input.preview ??
      (isEdit ? "Notebook edit failed" : "Notebook read failed")
    ).trim()
    const lines: Array<ToolRenderLine> = [
      makeLine(PSIONIC_GLYPHS.resultConnector, `${errText}${timing}`, "error")
    ]
    appendFeedbackLine(lines, input.feedback)
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines })
  }

  if (isEdit) {
    const editMode =
      (parsed ? readStringArg(parsed, ["editMode", "edit_mode"]) : undefined) ??
      readStringArg(args, ["edit_mode", "editMode"]) ??
      "replace"
    const cellIndex =
      (parsed ? readNumberArg(parsed, ["cellIndex", "cell_index", "targetIndex"]) : undefined) ??
      readNumberArg(args, ["cell_number", "cellNumber", "cell_index", "cellIndex"])
    const cellId =
      (parsed ? readStringArg(parsed, ["cellId", "cell_id"]) : undefined) ??
      readStringArg(args, ["cell_id", "cellId"])
    const cellType =
      (parsed ? readStringArg(parsed, ["cellType", "cell_type"]) : undefined) ??
      readStringArg(args, ["cell_type", "cellType"])
    const countBefore = parsed ? readNumberArg(parsed, ["cellCountBefore"]) : undefined
    const countAfter = parsed ? readNumberArg(parsed, ["cellCountAfter"]) : undefined

    const verb =
      editMode === "insert" ? "Inserted" : editMode === "delete" ? "Deleted" : "Updated"
    const cellParts: Array<string> = [cellType ? `${cellType} cell` : "cell"]
    if (cellIndex !== undefined) cellParts.push(`#${cellIndex}`)
    if (cellId) cellParts.push(`(${cellId})`)
    const deltaPart =
      countBefore !== undefined && countAfter !== undefined && countBefore !== countAfter
        ? ` · ${countBefore} → ${countAfter} cells`
        : ""
    const summaryLine = `${verb} ${cellParts.join(" ")}${deltaPart}${timing}`

    const lines: Array<ToolRenderLine> = [
      makeLine(PSIONIC_GLYPHS.resultConnector, summaryLine, "secondary")
    ]
    const newSource = readStringArg(args, ["new_source", "newSource"])
    if (ctx.verbose && newSource) {
      const srcLines = splitNonTrailingLines(newSource).slice(0, MAX_VERBOSE_OUTPUT_LINES)
      for (const srcLine of srcLines) {
        lines.push(makeLine("     ", srcLine, "muted"))
      }
    }
    appendFeedbackLine(lines, input.feedback)
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      headerLinkUrl,
      badge: { label: editMode, tone: "info" },
      lines
    })
  }

  // `notebook_read`
  const previewCountMatch = /\((\d+)\s+cells?\)/i.exec(input.preview ?? "")
  const parsedCellCount = parsed ? readNumberArg(parsed, ["cellCount", "count"]) : undefined
  const headingMatches = rawOut ? rawOut.match(/^#{2,3}\s+Cell\s+\d+/gim) : null
  const cellCount =
    parsedCellCount ??
    (previewCountMatch ? Number.parseInt(previewCountMatch[1]!, 10) : undefined) ??
    (headingMatches ? headingMatches.length : undefined)

  const summaryLine =
    cellCount !== undefined
      ? `Read ${cellCount} ${cellCount === 1 ? "cell" : "cells"}${timing}`
      : `${(input.preview ?? "Read notebook").trim()}${timing}`

  const lines: Array<ToolRenderLine> = [
    makeLine(PSIONIC_GLYPHS.resultConnector, summaryLine, "secondary")
  ]
  let truncated = 0
  if (ctx.verbose && rawOut && parsed === undefined) {
    const bodyLines = splitNonTrailingLines(rawOut)
    const shown = bodyLines.slice(0, MAX_VERBOSE_OUTPUT_LINES)
    for (const l of shown) {
      lines.push(makeLine("     ", l, "muted"))
    }
    truncated = Math.max(0, bodyLines.length - shown.length)
  }
  appendFeedbackLine(lines, input.feedback)
  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    headerLinkUrl,
    lines,
    truncatedLineCount: truncated
  })
}

/** `Skill` (`skill`) compact card renderer (`S3-33`). */
export function renderSkillTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const displayName = "Skill"
  const args = parseToolArgsObject(input)
  const rawOut = readRawToolOutput(input)
  const parsed = tryParseJsonObject(rawOut)

  const xmlNameMatch = rawOut ? /<skill\b[^>]*\bname="([^"]+)"/.exec(rawOut) : null
  const xmlPathMatch = rawOut ? /<skill\b[^>]*\bpath="([^"]+)"/.exec(rawOut) : null
  const rawSkillName =
    readStringArg(args, ["name", "skill", "skill_name", "skillName"]) ??
    (parsed ? readStringArg(parsed, ["name", "skill"]) : undefined) ??
    xmlNameMatch?.[1] ??
    input.summary ??
    ""
  const cleanName = rawSkillName.trim().replace(/^\/+/, "")
  const skillArgs = readStringArg(args, ["args", "prompt"])
  const skillPath =
    xmlPathMatch?.[1] ?? (parsed ? readStringArg(parsed, ["path", "skillPath"]) : undefined)
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(skillPath, ctx.cwd) : undefined

  const argSummary = cleanName
    ? `/${cleanName}${skillArgs ? ` ${truncateText(skillArgs, 48)}` : ""}`
    : ""

  const pending = buildPendingStateLines(
    input,
    cleanName ? `Loading /${cleanName}…` : "Loading skill…"
  )
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, headerLinkUrl, lines: pending })
  }

  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" || (parsed && parsed["ok"] === false)) {
    const errText = (
      (parsed ? readStringArg(parsed, ["error", "message"]) : undefined) ??
      input.stderr ??
      (parsed === undefined ? rawOut : undefined) ??
      input.preview ??
      "Skill failed"
    ).trim()
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      headerLinkUrl,
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, `${errText}${timing}`, "error")]
    })
  }

  const unwrappedBody = rawOut
    ? rawOut.replace(/^<skill\b[^>]*>\n?/, "").replace(/\n?<\/skill>\s*$/, "")
    : undefined
  const bodyLines = splitNonTrailingLines(unwrappedBody)
  const previewLinesMatch = /^(\d+)\s+lines?$/i.exec((input.preview ?? "").trim())
  const lineCount = previewLinesMatch
    ? Number.parseInt(previewLinesMatch[1]!, 10)
    : bodyLines.length

  const summaryText = cleanName
    ? `Loaded skill /${cleanName}${lineCount > 0 ? ` (${lineCount} ${lineCount === 1 ? "line" : "lines"})` : ""}${timing}`
    : `Loaded skill${lineCount > 0 ? ` (${lineCount} ${lineCount === 1 ? "line" : "lines"})` : ""}${timing}`

  const lines: Array<ToolRenderLine> = [
    makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", { linkUrl: headerLinkUrl })
  ]
  let truncated = 0
  if (ctx.verbose && bodyLines.length > 0 && parsed === undefined) {
    const shown = bodyLines.slice(0, MAX_VERBOSE_OUTPUT_LINES)
    for (const l of shown) {
      lines.push(makeLine("     ", l, "muted"))
    }
    truncated = Math.max(0, bodyLines.length - shown.length)
  }
  appendFeedbackLine(lines, input.feedback)
  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    headerLinkUrl,
    lines,
    truncatedLineCount: truncated
  })
}

/** `CronCreate` / `CronList` / `CronDelete` compact card renderer (`S3-34`). */
export function renderCronTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const lower = normalizeToolName(input.name)
  const isCreate = lower === "cron_create" || lower === "croncreate"
  const isDelete = lower === "cron_delete" || lower === "crondelete"
  const displayName = isCreate ? "CronCreate" : isDelete ? "CronDelete" : "CronList"

  const args = parseToolArgsObject(input)
  const rawOut = readRawToolOutput(input)
  const parsed = tryParseJsonObject(rawOut)
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""

  const pending = buildPendingStateLines(
    input,
    isCreate ? "Scheduling task…" : isDelete ? "Deleting scheduled task…" : "Listing schedules…"
  )
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName,
      argSummary: input.summary ?? "",
      lines: pending
    })
  }

  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (effectiveState === "error" || (parsed && parsed["ok"] === false)) {
    const errText = (
      (parsed ? readStringArg(parsed, ["error", "message"]) : undefined) ??
      input.stderr ??
      (parsed === undefined ? rawOut : undefined) ??
      input.preview ??
      `${displayName} failed`
    ).trim()
    return finalizePlan(input, ctx, {
      displayName,
      argSummary: input.summary ?? "",
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, `${errText}${timing}`, "error")]
    })
  }

  if (isCreate) {
    const taskObj =
      parsed && parsed["task"] && typeof parsed["task"] === "object" && !Array.isArray(parsed["task"])
        ? (parsed["task"] as Record<string, unknown>)
        : parsed
    const expr =
      (taskObj ? readStringArg(taskObj, ["expression", "cron", "schedule"]) : undefined) ??
      readStringArg(args, ["expression", "cron", "schedule"]) ??
      ""
    const scope =
      (taskObj ? readStringArg(taskObj, ["scope"]) : undefined) ??
      readStringArg(args, ["scope"]) ??
      "session"
    const taskId = taskObj ? readStringArg(taskObj, ["id"]) : undefined
    const label =
      (taskObj ? readStringArg(taskObj, ["label"]) : undefined) ??
      readStringArg(args, ["label"])
    const promptText =
      (taskObj ? readStringArg(taskObj, ["prompt"]) : undefined) ??
      readStringArg(args, ["prompt"])
    const nextFire = parsed ? readStringArg(parsed, ["nextFireAtIso", "nextFireAt"]) : undefined

    const argSummary = expr ? `${expr} · ${scope}` : input.summary ?? ""
    const detailParts: Array<string> = [
      `Scheduled${taskId ? ` ${taskId}` : ""}${expr ? ` (${expr})` : ""}`
    ]
    if (label) {
      detailParts.push(label)
    } else if (promptText) {
      detailParts.push(`"${truncateText(promptText, 48)}"`)
    }
    if (nextFire) {
      detailParts.push(`next ${nextFire}`)
    }
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      badge: {
        label: scope === "durable" ? "Durable schedule" : "Session schedule",
        tone: "info"
      },
      lines: [
        makeLine(
          PSIONIC_GLYPHS.resultConnector,
          `${detailParts.join(" · ")}${timing}`,
          "secondary"
        )
      ]
    })
  }

  if (isDelete) {
    const deletedObj =
      parsed &&
      parsed["deleted"] &&
      typeof parsed["deleted"] === "object" &&
      !Array.isArray(parsed["deleted"])
        ? (parsed["deleted"] as Record<string, unknown>)
        : parsed
    const id =
      (deletedObj ? readStringArg(deletedObj, ["id"]) : undefined) ??
      readStringArg(args, ["id", "task_id", "taskId"]) ??
      input.summary ??
      ""
    const expr = deletedObj ? readStringArg(deletedObj, ["expression"]) : undefined
    return finalizePlan(input, ctx, {
      displayName,
      argSummary: id,
      lines: [
        makeLine(
          PSIONIC_GLYPHS.resultConnector,
          `Deleted scheduled task${id ? ` ${id}` : ""}${expr ? ` (${expr})` : ""}${timing}`,
          "secondary"
        )
      ]
    })
  }

  // `cron_list`
  const scopeFilter = readStringArg(args, ["scope"])
  const tasksArr = parsed && Array.isArray(parsed["tasks"]) ? parsed["tasks"] : []
  const count =
    (parsed ? readNumberArg(parsed, ["count"]) : undefined) ?? tasksArr.length
  const missedCount =
    parsed && Array.isArray(parsed["missedTasks"]) ? parsed["missedTasks"].length : 0
  const missedSuffix = missedCount > 0 ? ` · ${missedCount} missed` : ""
  const headerText =
    count === 0
      ? `No scheduled tasks${missedSuffix}${timing}`
      : `${count} scheduled ${count === 1 ? "task" : "tasks"}${missedSuffix}${timing}`

  const lines: Array<ToolRenderLine> = [
    makeLine(PSIONIC_GLYPHS.resultConnector, headerText, "secondary")
  ]
  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  const shown = tasksArr.slice(0, cap)
  for (const item of shown) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>
      const id = readStringArg(rec, ["id"]) ?? "task"
      const expr = readStringArg(rec, ["expression"]) ?? ""
      const itemScope = readStringArg(rec, ["scope"]) ?? "session"
      const itemPrompt = readStringArg(rec, ["label", "prompt"])
      const rowText = `${id}${expr ? ` · ${expr}` : ""} [${itemScope}]${itemPrompt ? ` — ${truncateText(itemPrompt, 48)}` : ""}`
      lines.push(makeLine("     ", rowText, "muted"))
    }
  }
  const hidden = Math.max(0, tasksArr.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }
  return finalizePlan(input, ctx, {
    displayName,
    argSummary: scopeFilter ?? "",
    lines,
    truncatedLineCount: hidden
  })
}

/** `EnterWorktree` / `ExitWorktree` compact card renderer (`S3-35`). */
export function renderWorktreeTool(
  input: ToolRenderInput,
  ctx: ToolRenderContext
): ToolRenderPlan {
  const lower = normalizeToolName(input.name)
  const isEnter = lower === "enter_worktree" || lower === "enterworktree"
  const displayName = isEnter ? "EnterWorktree" : "ExitWorktree"

  const args = parseToolArgsObject(input)
  const rawOut = readRawToolOutput(input)
  const parsed = tryParseJsonObject(rawOut)
  const timing =
    input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""

  const pending = buildPendingStateLines(
    input,
    isEnter ? "Creating worktree…" : "Exiting worktree…"
  )
  if (pending) {
    return finalizePlan(input, ctx, {
      displayName,
      argSummary: input.summary ?? "",
      lines: pending
    })
  }

  const refusedDirty = parsed && parsed["refusedDirty"] === true
  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  if (refusedDirty || effectiveState === "error" || (parsed && parsed["ok"] === false)) {
    const errText = (
      (parsed ? readStringArg(parsed, ["error", "message"]) : undefined) ??
      input.stderr ??
      (parsed === undefined ? rawOut : undefined) ??
      input.preview ??
      `${displayName} failed`
    ).trim()
    const tone: ToolRenderTone = refusedDirty ? "warning" : "error"
    return finalizePlan(input, ctx, {
      displayName,
      argSummary: input.summary ?? "",
      badge: refusedDirty
        ? { label: "Dirty worktree", tone: "warning" }
        : { label: "Error", tone: "error" },
      lines: [makeLine(PSIONIC_GLYPHS.resultConnector, `${errText}${timing}`, tone)]
    })
  }

  if (isEnter) {
    const wtPath =
      (parsed ? readStringArg(parsed, ["worktreePath", "cwd", "path"]) : undefined) ??
      readStringArg(args, ["worktreePath", "path"])
    const branch =
      (parsed ? readStringArg(parsed, ["branch", "branchName"]) : undefined) ??
      readStringArg(args, ["branch"])
    const name =
      (parsed ? readStringArg(parsed, ["name"]) : undefined) ?? readStringArg(args, ["name"])
    const headerLinkUrl =
      ctx.enableLinks !== false ? buildFileLinkUrl(wtPath, ctx.cwd) : undefined
    const argSummary = name ?? branch ?? wtPath ?? input.summary ?? ""
    const branchNote = branch ? `branch ${branch}` : "detached"
    const targetLabel = wtPath ?? name ?? "worktree"
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      headerLinkUrl,
      badge: { label: branch ? `branch:${branch}` : "detached", tone: "info" },
      lines: [
        makeLine(
          PSIONIC_GLYPHS.resultConnector,
          `Entered worktree ${targetLabel} (${branchNote})${timing}`,
          "info",
          { linkUrl: headerLinkUrl }
        )
      ]
    })
  }

  // `exit_worktree`
  const action =
    (parsed ? readStringArg(parsed, ["action"]) : undefined) ??
    readStringArg(args, ["action"]) ??
    "remove"
  const wtPath = parsed ? readStringArg(parsed, ["worktreePath", "path"]) : undefined
  const restoredCwd = parsed ? readStringArg(parsed, ["restoredCwd", "cwd"]) : undefined
  const branch = parsed ? readStringArg(parsed, ["branch", "branchName"]) : undefined
  const headerLinkUrl =
    ctx.enableLinks !== false ? buildFileLinkUrl(restoredCwd ?? wtPath, ctx.cwd) : undefined
  const verb = action === "keep" ? "Exited and kept worktree" : "Removed worktree"
  const summaryText = `${verb}${wtPath ? ` ${wtPath}` : ""}${branch ? ` (${branch})` : ""}${restoredCwd ? ` → ${restoredCwd}` : ""}${timing}`

  return finalizePlan(input, ctx, {
    displayName,
    argSummary: action,
    headerLinkUrl,
    badge: {
      label: action === "keep" ? "Worktree kept" : "Worktree removed",
      tone: "success"
    },
    lines: [
      makeLine(PSIONIC_GLYPHS.resultConnector, summaryText, "secondary", {
        linkUrl: headerLinkUrl
      })
    ]
  })
}

/** Silent-at-rest tools (`todowrite`, `todoread`, `get_dynamic_tools`, `tool_search`) (`S3-28`, `S3-36`). */
export function renderSilentAtRestTool(
  input: ToolRenderInput,
  ctx: ToolRenderContext
): ToolRenderPlan {
  const displayName = getFriendlyToolName(input.name)
  const argSummary = input.summary ?? ""
  if (!ctx.verbose) {
    return finalizePlan(input, ctx, {
      displayName,
      argSummary,
      silent: true,
      lines: []
    })
  }

  const body = splitNonTrailingLines(input.fullOutput ?? input.preview)
  const shown = body.slice(0, MAX_VERBOSE_OUTPUT_LINES)
  const lines: Array<ToolRenderLine> =
    shown.length > 0
      ? shown.map((line, idx) =>
          makeLine(idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     ", line, "muted")
        )
      : [makeLine(PSIONIC_GLYPHS.resultConnector, input.preview ?? "Done", "muted")]

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    silent: false,
    lines,
    truncatedLineCount: Math.max(0, body.length - shown.length)
  })
}

/** Generic fallback renderer for any unregistered tool. */
export function renderGenericTool(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
  const displayName = getFriendlyToolName(input.name)
  const argSummary = truncateText(input.summary ?? "", 90)
  const pending = buildPendingStateLines(input, `Running ${displayName}…`)
  if (pending) {
    return finalizePlan(input, ctx, { displayName, argSummary, lines: pending })
  }

  const effectiveState = resolveEffectiveVisualState(input.state, input.outcome)
  const rawBody =
    effectiveState === "error"
      ? input.stderr ?? input.fullOutput ?? input.preview
      : input.fullOutput ?? input.preview
  const bodyLines = splitNonTrailingLines(rawBody)
  const cap = ctx.verbose ? MAX_VERBOSE_OUTPUT_LINES : MAX_COLLAPSED_OUTPUT_LINES
  const shown = bodyLines.slice(0, cap)
  const tone: ToolRenderTone =
    effectiveState === "error"
      ? "error"
      : effectiveState === "warning"
        ? "warning"
        : effectiveState === "hook-blocked"
          ? "muted"
          : "secondary"

  const lines: Array<ToolRenderLine> = shown.map((line, idx) =>
    makeLine(idx === 0 ? PSIONIC_GLYPHS.resultConnector : "     ", line, tone)
  )
  const hidden = Math.max(0, bodyLines.length - shown.length)
  if (hidden > 0) {
    lines.push(
      makeLine("     ", formatTruncationHint(hidden), "muted", { isTruncationHint: true })
    )
  }
  if (lines.length === 0) {
    const timing =
      input.durationMs !== undefined ? ` · ${formatCompactDuration(input.durationMs)}` : ""
    lines.push(makeLine(PSIONIC_GLYPHS.resultConnector, `Done${timing}`, tone))
  }
  appendFeedbackLine(lines, input.feedback)

  return finalizePlan(input, ctx, {
    displayName,
    argSummary,
    lines,
    truncatedLineCount: hidden
  })
}

// ---------------------------------------------------------------------------
// 6. Per-Tool Renderer Registry
// ---------------------------------------------------------------------------

export class ToolRendererRegistry {
  private readonly exact = new Map<string, ToolRendererFn>()
  private readonly prefixMatchers: Array<{
    readonly prefix: string
    readonly renderer: ToolRendererFn
  }> = []
  private fallback: ToolRendererFn

  constructor(fallback: ToolRendererFn = renderGenericTool) {
    this.fallback = fallback
  }

  register(names: string | ReadonlyArray<string>, renderer: ToolRendererFn): this {
    const list = typeof names === "string" ? [names] : names
    for (const name of list) {
      this.exact.set(normalizeToolName(name), renderer)
    }
    return this
  }

  registerPrefix(prefix: string, renderer: ToolRendererFn): this {
    const norm = normalizeToolName(prefix)
    const idx = this.prefixMatchers.findIndex((m) => m.prefix === norm)
    if (idx >= 0) {
      this.prefixMatchers[idx] = { prefix: norm, renderer }
    } else {
      this.prefixMatchers.push({ prefix: norm, renderer })
    }
    return this
  }

  setFallback(renderer: ToolRendererFn): this {
    this.fallback = renderer
    return this
  }

  has(name: string): boolean {
    const norm = normalizeToolName(name)
    if (this.exact.has(norm)) return true
    return this.prefixMatchers.some((m) => norm.startsWith(m.prefix))
  }

  resolve(name: string, input?: Pick<ToolRenderInput, "mcpInfo">): ToolRendererFn {
    const norm = normalizeToolName(name)
    const direct = this.exact.get(norm)
    if (direct) return direct
    for (const matcher of this.prefixMatchers) {
      if (norm.startsWith(matcher.prefix)) {
        return matcher.renderer
      }
    }
    if (input?.mcpInfo !== undefined) {
      return renderMcpTool
    }
    return this.fallback
  }

  render(input: ToolRenderInput, ctx: ToolRenderContext): ToolRenderPlan {
    const renderer = this.resolve(input.name, input)
    return renderer(input, ctx)
  }

  listRegisteredNames(): ReadonlyArray<string> {
    return Array.from(this.exact.keys()).sort()
  }
}

export function createDefaultToolRendererRegistry(): ToolRendererRegistry {
  return new ToolRendererRegistry(renderGenericTool)
    .register(["read", "read_file", "read_pdf"], renderReadTool)
    .register(["edit", "edit_file"], renderEditTool)
    .register(["write", "write_file"], renderWriteTool)
    .register(["bash", "shell", "run_command"], renderBashTool)
    .register(["glob", "grep", "search", "list", "ls"], renderSearchTool)
    .register(["agent", "subagent"], renderAgentTool)
    .register(["webfetch", "web_fetch"], renderWebFetchTool)
    .register(["websearch", "web_search"], renderWebSearchTool)
    .register(["list_mcp_resources", "read_mcp_resource"], renderMcpTool)
    .registerPrefix("mcp__", renderMcpTool)
    .registerPrefix("mcp:", renderMcpTool)
    .register("lsp", renderLspTool)
    .registerPrefix("lsp_", renderLspTool)
    .register(["enter_plan_mode", "exit_plan_mode", "plan"], renderPlanTool)
    .register("ask_user_question", renderAskUserQuestionTool)
    .register(["notebook_read", "notebookread", "notebook_edit", "notebookedit"], renderNotebookTool)
    .register("skill", renderSkillTool)
    .register(
      ["cron_create", "croncreate", "cron_list", "cronlist", "cron_delete", "crondelete"],
      renderCronTool
    )
    .register(["enter_worktree", "enterworktree", "exit_worktree", "exitworktree"], renderWorktreeTool)
    .register(
      ["todowrite", "todo_write", "todoread", "todo_read", "get_dynamic_tools", "tool_search"],
      renderSilentAtRestTool
    )
}

export const defaultToolRendererRegistry: ToolRendererRegistry =
  createDefaultToolRendererRegistry()

export function renderToolCall(
  input: ToolRenderInput,
  ctx: ToolRenderContext,
  registry: ToolRendererRegistry = defaultToolRendererRegistry
): ToolRenderPlan {
  return registry.render(input, ctx)
}

export const dispatchToolRenderer = renderToolCall

// ---------------------------------------------------------------------------
// 7. CollapsedReadSearchGroup (700ms Debounced Active Target + Ctrl+O Expand)
// ---------------------------------------------------------------------------

export type ReadSearchBurstCategory = "read" | "search" | "list" | "lsp"

export function getReadSearchBurstCategory(rawName: string): ReadSearchBurstCategory | undefined {
  const lower = normalizeToolName(rawName)
  if (lower === "read" || lower === "read_file" || lower === "read_pdf") return "read"
  if (lower === "glob" || lower === "grep" || lower === "search") return "search"
  if (lower === "list" || lower === "ls") return "list"
  if (lower === "lsp" || lower.startsWith("lsp_")) return "lsp"
  if (lower === "get_dynamic_tools" || lower === "tool_search") return "search"
  return undefined
}

export function isReadSearchBurstTool(rawName: string): boolean {
  return getReadSearchBurstCategory(rawName) !== undefined
}

export interface CollapsedReadSearchGroupOptions {
  readonly id?: string | undefined
  /** Debounce window before switching the active target sub-line (default: 700ms). */
  readonly debounceMs?: number | undefined
  readonly registry?: ToolRendererRegistry | undefined
  readonly onChange?: (() => void) | undefined
  readonly now?: (() => number) | undefined
  readonly setTimer?: ((fn: () => void, ms: number) => unknown) | undefined
  readonly clearTimer?: ((handle: unknown) => void) | undefined
}

export interface CollapsedReadSearchRenderPlan {
  readonly groupId: string
  readonly expanded: boolean
  readonly isActive: boolean
  readonly dotColor: string
  readonly summaryText: string
  readonly activeTarget?: string | undefined
  readonly hasErrors: boolean
  readonly counts: {
    readonly reads: number
    readonly searches: number
    readonly lists: number
    readonly lspOps: number
    readonly total: number
  }
  /** Populated with full per-tool plans when `ctx.verbose === true`. */
  readonly expandedPlans: ReadonlyArray<ToolRenderPlan>
  readonly estimatedLines: number
}

function extractTargetHint(input: ToolRenderInput): string | undefined {
  const args = parseToolArgsObject(input)
  const file =
    input.readInfo?.filePath ??
    input.lspInfo?.filePath ??
    readStringArg(args, ["filePath", "file_path", "path", "pattern", "query"])
  if (file) return truncateText(file, 80)
  if (input.summary && input.summary.trim().length > 0) {
    return truncateText(input.summary.trim(), 80)
  }
  return undefined
}

/**
 * Coalesces consecutive bursts of read/search calls (`Read`, `Glob`, `Grep`, `List`, `LSP`,
 * `get_dynamic_tools`) into one crisp live-updating summary row with a 700ms debounced
 * active target sub-line, expanding into full individual tool renderers on `Ctrl+O`.
 */
export class CollapsedReadSearchGroup {
  readonly id: string
  private readonly debounceMs: number
  private readonly registry: ToolRendererRegistry
  private readonly onChange?: (() => void) | undefined
  private readonly setTimerFn: (fn: () => void, ms: number) => unknown
  private readonly clearTimerFn: (handle: unknown) => void

  private readonly calls: Array<ToolRenderInput> = []
  private readonly indexById = new Map<string, number>()
  private debouncedTarget: string | undefined
  private pendingTarget: string | undefined
  private debounceTimer: unknown
  private disposed = false

  constructor(options: CollapsedReadSearchGroupOptions = {}) {
    this.id = options.id ?? "read-search-group"
    this.debounceMs = Math.max(0, Math.floor(options.debounceMs ?? READ_SEARCH_TARGET_DEBOUNCE_MS))
    this.registry = options.registry ?? defaultToolRendererRegistry
    this.onChange = options.onChange
    this.setTimerFn = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimerFn =
      options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== undefined) {
      this.clearTimerFn(this.debounceTimer)
      this.debounceTimer = undefined
    }
  }

  private scheduleTargetDebounce(target: string | undefined): void {
    if (this.disposed) return
    if (!target || target.trim().length === 0) return
    if (target === this.debouncedTarget && this.debounceTimer === undefined) return
    this.pendingTarget = target
    this.clearDebounceTimer()
    if (this.debounceMs === 0) {
      this.debouncedTarget = target
      this.pendingTarget = undefined
      this.onChange?.()
      return
    }
    this.debounceTimer = this.setTimerFn(() => {
      this.debounceTimer = undefined
      if (this.disposed) return
      if (!this.isActive()) {
        this.pendingTarget = undefined
        this.debouncedTarget = undefined
        return
      }
      this.debouncedTarget = this.pendingTarget
      this.pendingTarget = undefined
      this.onChange?.()
    }, this.debounceMs)
  }

  canAccept(rawName: string): boolean {
    return isReadSearchBurstTool(rawName)
  }

  addCall(input: ToolRenderInput): boolean {
    if (!this.canAccept(input.name)) return false
    const existingIdx = this.indexById.get(input.id)
    if (existingIdx !== undefined) {
      this.calls[existingIdx] = input
    } else {
      this.indexById.set(input.id, this.calls.length)
      this.calls.push(input)
    }
    if (this.isCallActive(input)) {
      this.scheduleTargetDebounce(extractTargetHint(input))
    } else if (!this.isActive()) {
      this.clearDebounceTimer()
      this.pendingTarget = undefined
      this.debouncedTarget = undefined
    }
    this.onChange?.()
    return true
  }

  updateCall(id: string, patch: Partial<ToolRenderInput>): boolean {
    const idx = this.indexById.get(id)
    if (idx === undefined) return false
    const merged: ToolRenderInput = { ...this.calls[idx]!, ...patch, id }
    this.calls[idx] = merged
    if (this.isCallActive(merged)) {
      this.scheduleTargetDebounce(extractTargetHint(merged))
    } else if (!this.isActive()) {
      this.clearDebounceTimer()
      this.pendingTarget = undefined
      this.debouncedTarget = undefined
    }
    this.onChange?.()
    return true
  }

  completeCall(
    id: string,
    result: Partial<
      Pick<
        ToolRenderInput,
        "state" | "outcome" | "preview" | "fullOutput" | "stderr" | "durationMs" | "totalLines" | "readInfo" | "lspInfo"
      >
    >
  ): boolean {
    return this.updateCall(id, {
      ...result,
      state: result.state ?? (result.outcome === "error" ? "error" : "success")
    })
  }

  private isCallActive(call: ToolRenderInput): boolean {
    return (
      call.state === "running" ||
      call.state === "queued" ||
      call.state === "awaiting-approval"
    )
  }

  isActive(): boolean {
    return this.calls.some((c) => this.isCallActive(c))
  }

  getCalls(): ReadonlyArray<ToolRenderInput> {
    return this.calls
  }

  getDebouncedTarget(): string | undefined {
    return this.debouncedTarget
  }

  getCounts(): CollapsedReadSearchRenderPlan["counts"] {
    let reads = 0
    let searches = 0
    let lists = 0
    let lspOps = 0
    for (const call of this.calls) {
      const cat = getReadSearchBurstCategory(call.name)
      if (cat === "read") reads += 1
      else if (cat === "search") searches += 1
      else if (cat === "list") lists += 1
      else if (cat === "lsp") lspOps += 1
    }
    return { reads, searches, lists, lspOps, total: this.calls.length }
  }

  buildSummaryText(active: boolean): string {
    const counts = this.getCounts()
    const parts: Array<string> = []
    if (counts.reads > 0) {
      const verb = active ? "Reading" : "Read"
      parts.push(`${verb} ${counts.reads} ${counts.reads === 1 ? "file" : "files"}`)
    }
    if (counts.searches > 0) {
      const verb = active ? "searching" : "searched"
      const phrase = `${verb} ${counts.searches} ${counts.searches === 1 ? "pattern" : "patterns"}`
      parts.push(parts.length === 0 ? phrase[0]!.toUpperCase() + phrase.slice(1) : phrase)
    }
    if (counts.lists > 0) {
      const verb = active ? "listing" : "listed"
      const phrase = `${verb} ${counts.lists} ${counts.lists === 1 ? "directory" : "directories"}`
      parts.push(parts.length === 0 ? phrase[0]!.toUpperCase() + phrase.slice(1) : phrase)
    }
    if (counts.lspOps > 0) {
      const verb = active ? "inspecting" : "inspected"
      const phrase = `${verb} ${counts.lspOps} ${counts.lspOps === 1 ? "symbol" : "symbols"}`
      parts.push(parts.length === 0 ? phrase[0]!.toUpperCase() + phrase.slice(1) : phrase)
    }
    if (parts.length === 0) {
      return active ? "Exploring…" : "Explored workspace"
    }
    const joined = parts.join(", ")
    return active ? `${joined}…` : `${joined} (ctrl+o to expand)`
  }

  buildRenderPlan(ctx: ToolRenderContext): CollapsedReadSearchRenderPlan {
    const active = this.isActive()
    const counts = this.getCounts()
    const hasErrors = this.calls.some(
      (c) =>
        resolveEffectiveVisualState(c.state, c.outcome) === "error" ||
        resolveEffectiveVisualState(c.state, c.outcome) === "warning"
    )

    if (ctx.verbose) {
      const expandedPlans = this.calls.map((call) => this.registry.render(call, ctx))
      const estimatedLines = expandedPlans.reduce((sum, p) => sum + p.estimatedLines, 0)
      return {
        groupId: this.id,
        expanded: true,
        isActive: active,
        dotColor: resolveToolDotColor(
          active ? "running" : hasErrors ? "warning" : "success",
          ctx.theme,
          { blinkOn: ctx.blinkOn, prefersReducedMotion: ctx.prefersReducedMotion }
        ),
        summaryText: this.buildSummaryText(active),
        ...(active && this.debouncedTarget ? { activeTarget: this.debouncedTarget } : {}),
        hasErrors,
        counts,
        expandedPlans,
        estimatedLines: Math.max(1, estimatedLines)
      }
    }

    const summaryText = this.buildSummaryText(active)
    const activeTarget = active ? this.debouncedTarget : undefined
    const dotState: ToolVisualState = active
      ? "running"
      : hasErrors
        ? "warning"
        : "success"

    return {
      groupId: this.id,
      expanded: false,
      isActive: active,
      dotColor: resolveToolDotColor(dotState, ctx.theme, {
        blinkOn: ctx.blinkOn,
        prefersReducedMotion: ctx.prefersReducedMotion
      }),
      summaryText,
      ...(activeTarget !== undefined ? { activeTarget } : {}),
      hasErrors,
      counts,
      expandedPlans: [],
      estimatedLines: activeTarget ? 2 : 1
    }
  }

  dispose(): void {
    this.disposed = true
    this.clearDebounceTimer()
    this.pendingTarget = undefined
    this.debouncedTarget = undefined
  }
}

export type PartitionedToolSegment =
  | { readonly kind: "single"; readonly call: ToolRenderInput }
  | { readonly kind: "read-search-burst"; readonly calls: ReadonlyArray<ToolRenderInput> }

/**
 * Partition an ordered list of tool calls into standalone calls and collapsed
 * consecutive read/search bursts (`>= minBurstSize`, default 2).
 */
export function partitionToolCallsWithBursts(
  calls: ReadonlyArray<ToolRenderInput>,
  minBurstSize: number = 2
): ReadonlyArray<PartitionedToolSegment> {
  const segments: Array<PartitionedToolSegment> = []
  let buffer: Array<ToolRenderInput> = []

  const flush = (): void => {
    if (buffer.length === 0) return
    if (buffer.length >= Math.max(2, minBurstSize)) {
      segments.push({ kind: "read-search-burst", calls: buffer })
    } else {
      for (const item of buffer) {
        segments.push({ kind: "single", call: item })
      }
    }
    buffer = []
  }

  for (const call of calls) {
    if (isReadSearchBurstTool(call.name)) {
      buffer.push(call)
    } else {
      flush()
      segments.push({ kind: "single", call })
    }
  }
  flush()
  return segments
}

// ---------------------------------------------------------------------------
// 8. OpenTUI Renderable Builders (`selectable: false` Gutters + Links)
// ---------------------------------------------------------------------------

/**
 * Build a complete OpenTUI `BoxRenderable` for any `ToolRenderPlan`.
 * Returns `undefined` when `plan.silent === true` (e.g. `todowrite`/`get_dynamic_tools` at rest).
 */
export function createToolCallRenderable(
  renderer: CliRenderer,
  plan: ToolRenderPlan,
  theme: PsionicThemeTokens
): BoxRenderable | undefined {
  if (plan.silent) return undefined

  const root = new BoxRenderable(renderer, {
    id: `psionic-tool-${plan.toolId}`,
    width: "100%",
    flexDirection: "column",
    flexShrink: 0,
    paddingLeft: 1,
    paddingRight: 1
  })

  // Row 1: `● ` (selectable: false) + bold friendly name + `(args)` + optional badge
  const headerRow = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "row",
    flexShrink: 0,
    alignItems: "flex-start"
  })
  headerRow.add(
    new TextRenderable(renderer, {
      content: `${PSIONIC_GLYPHS.bullet} `,
      fg: plan.dotColor,
      width: 2,
      flexShrink: 0,
      height: 1,
      selectable: false
    })
  )

  const headerChunks: Array<TextChunk> = [bold(fg(theme.text.primary)(plan.displayName))]
  if (plan.argSummary.length > 0) {
    headerChunks.push(fg(theme.text.muted)("("))
    const argChunk = fg(theme.text.secondary)(plan.argSummary)
    headerChunks.push(plan.headerLinkUrl ? link(plan.headerLinkUrl)(argChunk) : argChunk)
    headerChunks.push(fg(theme.text.muted)(")"))
  }
  if (plan.badge) {
    const badgeColor = resolveBadgeColor(plan.badge.tone, theme)
    headerChunks.push(fg(theme.text.subtle)("  "))
    headerChunks.push(bold(fg(badgeColor)(`[${plan.badge.label}]`)))
  }

  headerRow.add(
    new TextRenderable(renderer, {
      content: new StyledText(headerChunks),
      flexGrow: 1,
      wrapMode: "word",
      selectable: true
    })
  )
  root.add(headerRow)

  const appendLineRow = (line: ToolRenderLine): void => {
    const row = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "row",
      flexShrink: 0,
      alignItems: "flex-start"
    })
    row.add(
      new TextRenderable(renderer, {
        content: line.gutter,
        fg: theme.text.subtle,
        width: line.gutter.length,
        flexShrink: 0,
        selectable: false
      })
    )
    const color = resolveToneColor(line.tone, theme)
    const content =
      line.styled ??
      (line.linkUrl
        ? new StyledText([link(line.linkUrl)(fg(color)(line.text))])
        : line.isTruncationHint
          ? new StyledText([dim(fg(color)(line.text))])
          : line.text)

    row.add(
      new TextRenderable(renderer, {
        content,
        ...(typeof content === "string" ? { fg: color } : {}),
        flexGrow: 1,
        wrapMode: "word",
        selectable: !line.isTruncationHint
      })
    )
    root.add(row)
  }

  const hasDiffBlock = Boolean(plan.inlineDiff && plan.inlineDiff.lines.length > 0)

  // Detail lines (`  └  `, `  ├─ `, `  └─ `, `     `) with `selectable: false` gutters
  for (const line of plan.lines) {
    if (hasDiffBlock && line.isTruncationHint) continue
    appendLineRow(line)
  }

  // Inline Myers diff block (Edit / Write overwrite)
  if (plan.inlineDiff && plan.inlineDiff.lines.length > 0) {
    root.add(
      createDiffBlockRenderable(renderer, theme, plan.inlineDiff.lines, {
        indentLeft: 5,
        showLineNumbers: true,
        showSummary: false,
        filePath: plan.inlineDiff.filePath,
        language: plan.inlineDiff.language
      })
    )
    for (const line of plan.lines) {
      if (line.isTruncationHint) {
        appendLineRow(line)
      }
    }
  }

  return root
}

/**
 * Build an OpenTUI `BoxRenderable` for a `CollapsedReadSearchGroup` (either 1–2 collapsed
 * lines or all expanded per-tool cards when `ctx.verbose === true`).
 */
export function createCollapsedReadSearchGroupRenderable(
  renderer: CliRenderer,
  group: CollapsedReadSearchGroup,
  ctx: ToolRenderContext
): BoxRenderable {
  const plan = group.buildRenderPlan(ctx)
  const container = new BoxRenderable(renderer, {
    id: `psionic-burst-${plan.groupId}`,
    width: "100%",
    flexDirection: "column"
  })

  if (plan.expanded) {
    for (const childPlan of plan.expandedPlans) {
      const childNode = createToolCallRenderable(renderer, childPlan, ctx.theme)
      if (childNode) {
        container.add(childNode)
      }
    }
    return container
  }

  const headerRow = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "row",
    alignItems: "flex-start",
    paddingLeft: 1,
    paddingRight: 1
  })
  headerRow.add(
    new TextRenderable(renderer, {
      content: plan.isActive ? `${PSIONIC_GLYPHS.bullet} ` : "  ",
      fg: plan.dotColor,
      width: 2,
      flexShrink: 0,
      height: 1,
      selectable: false
    })
  )
  headerRow.add(
    new TextRenderable(renderer, {
      content: plan.summaryText,
      fg: plan.isActive
        ? ctx.theme.text.primary
        : plan.hasErrors
          ? ctx.theme.feedback.warning
          : ctx.theme.text.muted,
      flexGrow: 1,
      wrapMode: "word",
      selectable: true
    })
  )
  container.add(headerRow)

  if (plan.activeTarget) {
    const targetRow = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "row",
      alignItems: "flex-start",
      paddingLeft: 1,
      paddingRight: 1
    })
    targetRow.add(
      new TextRenderable(renderer, {
        content: PSIONIC_GLYPHS.resultConnector,
        fg: ctx.theme.text.subtle,
        width: PSIONIC_GLYPHS.resultConnector.length,
        flexShrink: 0,
        selectable: false
      })
    )
    targetRow.add(
      new TextRenderable(renderer, {
        content: plan.activeTarget,
        fg: ctx.theme.text.muted,
        flexGrow: 1,
        truncate: true,
        selectable: false
      })
    )
    container.add(targetRow)
  }

  return container
}
