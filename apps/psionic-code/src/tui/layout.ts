/**
 * Layer 7 — Pure layout geometry constants and text formatters for Psionic Code's
 * Claude Code-structured fullscreen TUI.
 */
import type { KeyBinding } from "@opentui/core"
import type {
  ChatEndpoint,
  ChatHarnessMetrics,
  ChatTurnMetrics,
  ExecutionMode
} from "../chat/provider.ts"

export const MIN_COMPOSER_LINES = 1
export const MAX_COMPOSER_LINES = 8

/**
 * Chat composer bindings: Enter submits; Shift+Enter (Kitty & modifyOtherKeys),
 * Option/Alt+Enter, Ctrl+Enter, and Ctrl+J / LF insert a newline for multiline
 * editing and vertical scrolling inside the composer.
 */
export const COMPOSER_KEY_BINDINGS: readonly KeyBinding[] = [
  { name: "return", action: "submit" },
  { name: "kpenter", action: "submit" },
  { name: "return", shift: true, action: "newline" },
  { name: "kpenter", shift: true, action: "newline" },
  { name: "return", meta: true, action: "newline" },
  { name: "kpenter", meta: true, action: "newline" },
  { name: "return", ctrl: true, action: "newline" },
  { name: "linefeed", action: "newline" }
]

/**
 * Exact glyph vocabulary mirroring Claude Code's `constants/figures.ts`,
 * keeping every transcript element aligned on a strict 2-column left gutter.
 */
export const PSIONIC_GLYPHS = {
  pointer: "❯",
  bullet: "⏺",
  circle: "○",
  play: "▶",
  pause: "⏸",
  arrowDown: "↓",
  thinking: "∴",
  resultConnector: "  ⎿  ",
  spinnerFrames: ["·", "✢", "✳", "✶", "✻", "✽"] as const
} as const

/**
 * Symmetric 7×3 block emblem (`Ψ`) matching Claude Code's 3-line CondensedLogo
 * visual footprint with Psionic-native identity.
 */
export const PSIONIC_EMBLEM_LINES = ["▐▌ █ ▐▌", "▝▜███▛▘", "   █   "] as const

export function formatElapsedSeconds(ms: number): string {
  const seconds = Math.max(0.1, ms / 1000)
  return `${seconds.toFixed(1)}s`
}

export function formatHarnessBadge(harness: ChatHarnessMetrics): string {
  const parts = [`harness:${harness.profile}`]
  if (harness.rewinds > 0) {
    parts.push(`${harness.rewinds} ${harness.rewinds === 1 ? "rewind" : "rewinds"}`)
  } else if (harness.loopsCaught > 0) {
    parts.push(`${harness.loopsCaught} ${harness.loopsCaught === 1 ? "loop" : "loops"}`)
  }
  return parts.join(" · ")
}

export function formatTurnMetrics(metrics: ChatTurnMetrics): string {
  const prefix = metrics.estimated ? "~" : ""
  const tps = metrics.tokensPerSecond.toFixed(1)
  const tok = `${prefix}${metrics.outputTokens} tok`
  const harnessPart = metrics.harness ? ` · ${formatHarnessBadge(metrics.harness)}` : ""
  return `${prefix}${tps} tok/s${harnessPart} · ${tok} · ${formatElapsedSeconds(metrics.elapsedMs)}`
}

export function formatDisplayPath(cwd: string, homeDir?: string, maxLength = 56): string {
  let display = cwd
  if (homeDir && homeDir.length > 0 && cwd.startsWith(homeDir)) {
    const rest = cwd.slice(homeDir.length)
    if (rest.length === 0 || rest.startsWith("/")) {
      display = `~${rest}`
    }
  }
  if (display.length <= maxLength || maxLength < 12) {
    return display
  }
  const keepTail = maxLength - 3
  return `…${display.slice(display.length - keepTail)}`
}

export function formatModelDisplayName(
  endpoint: Pick<ChatEndpoint, "model" | "provider">
): string {
  const raw = endpoint.model.trim()
  const lower = raw.toLowerCase()
  if (lower === "local/pq4a" || lower === "openagents/pq4a" || lower === "pq4a") {
    return "PQ4A"
  }
  if (lower === "openagents/pq4a-confidential" || lower === "pq4a-confidential") {
    return "PQ4A Confidential"
  }
  if (lower.includes("qwen4-35b") || lower.includes("qwen-4-35b")) {
    return "Qwen 4 35B"
  }
  if (lower.includes("inkling-2-mini")) {
    return "Inkling 2 Mini"
  }
  if (lower === "google/gemini-4-neon" || lower === "neon") {
    return "Gemini 4 Neon"
  }
  if (lower === "google/gemini-4-carbon" || lower === "carbon") {
    return "Gemini 4 Carbon"
  }
  if (lower === "google/gemini-4-hydrogen" || lower === "hydrogen") {
    return "Gemini 4 Hydrogen"
  }
  if (lower === "google/gemini-3.8-flash") {
    return "Gemini 3.8 Flash"
  }
  if (lower === "anthropic/claude-sonnet-5.5") {
    return "Claude Sonnet 5.5"
  }
  if (lower === "anthropic/claude-opus-5.5") {
    return "Claude Opus 5.5"
  }
  if (lower === "openai/gpt-5.4") {
    return "GPT-5.4"
  }
  if (
    lower.includes("deepseek-v4.1-flash-ultra-fast") ||
    lower.includes("deepseek-v4p1-flash-1017-ultrafast")
  ) {
    return "DeepSeek V4.1 Flash Ultra Fast"
  }
  if (lower.includes("deepseek-v4.1-flash-fast")) {
    return "DeepSeek V4.1 Flash Fast"
  }
  if (lower.includes("deepseek-v4.1-flash") || lower.includes("psionic-deepseek-v41")) {
    return "DeepSeek V4.1 Flash"
  }
  if (lower.includes("deepseek-v4-pro")) {
    return "DeepSeek V4 Pro"
  }
  if (lower.includes("deepseek-v4.1")) {
    return "DeepSeek V4.1"
  }
  if (lower.startsWith("local/")) {
    return raw.slice("local/".length)
  }
  if (lower.startsWith("openagents/")) {
    return raw.slice("openagents/".length)
  }
  return raw
}

export function formatEndpointBackend(
  endpoint: Pick<ChatEndpoint, "model" | "provider">
): string {
  const provider = endpoint.provider.trim().toLowerCase()
  if (
    provider === "psionic-pq4a" ||
    provider === "psionic-qwen4" ||
    provider === "psionic-inkling" ||
    provider === "psionic-local" ||
    provider === "psionic-pylon"
  ) {
    return "Local Metal"
  }
  if (provider === "openagents") {
    return "OpenAgents Cloud"
  }
  if (provider === "opencode") return "OpenCode"
  if (provider === "opencode-go") return "OpenCode Go"
  if (provider === "anthropic") return "Anthropic"
  if (provider === "openai") return "OpenAI"
  if (provider === "openrouter") return "OpenRouter"
  if (provider === "fireworks") return "Fireworks"
  if (provider === "ollama" || provider === "lmstudio" || provider === "local") {
    return "Local"
  }
  return endpoint.provider
}

export function formatWelcomeSubtitle(options: {
  readonly endpoint?: ChatEndpoint | undefined
  readonly mode: ExecutionMode
  readonly cloudCount?: number | undefined
  readonly localCount?: number | undefined
  readonly cloudSignedIn?: boolean | undefined
}): string {
  if (!options.endpoint) {
    return "Connecting…"
  }
  const modelName = formatModelDisplayName(options.endpoint)
  const backend = formatEndpointBackend(options.endpoint)
  return `${modelName} · ${backend}`
}

export function formatFooterLeft(options: {
  readonly endpoint?: ChatEndpoint | undefined
  readonly mode: ExecutionMode
  readonly cloudSignedIn?: boolean | undefined
  readonly permissionMode?: string | undefined
  readonly todoSummary?: string | undefined
  readonly persistentMode?: boolean | undefined
  readonly goalBadge?: string | undefined
  readonly rsiBadge?: string | undefined
  readonly tbenchBadge?: string | undefined
  readonly vimBadge?: string | undefined
  readonly usageBadge?: string | undefined
}): string {
  if (!options.endpoint) {
    return "connecting…"
  }
  const parts: string[] = [formatModelDisplayName(options.endpoint)]
  if (options.mode !== "auto") {
    parts.push(options.mode)
  }
  if (options.persistentMode) {
    parts.push("persistent")
  }
  if (options.goalBadge) {
    parts.push(options.goalBadge)
  }
  if (options.rsiBadge) {
    parts.push(options.rsiBadge)
  }
  if (options.tbenchBadge) {
    parts.push(options.tbenchBadge)
  }
  if (
    options.permissionMode &&
    options.permissionMode !== "bypassPermissions" &&
    options.permissionMode !== "auto"
  ) {
    parts.push(`perm:${options.permissionMode}`)
  }
  if (options.todoSummary) {
    parts.push(options.todoSummary)
  }
  if (options.vimBadge) {
    parts.push(options.vimBadge)
  }
  if (options.usageBadge) {
    parts.push(options.usageBadge)
  }
  return parts.join(" · ")
}

export interface FooterRightOptions {
  readonly hasSubagents?: boolean | undefined
  readonly panelSelected?: boolean | undefined
  readonly viewingSubagent?: boolean | undefined
}

export function formatFooterRight(isStreaming: boolean, options: FooterRightOptions = {}): string {
  if (options.panelSelected) {
    return "↑/↓ select · enter view · x stop/clear · esc back"
  }
  if (isStreaming) {
    return options.hasSubagents
      ? "↓ agents · esc interrupt · pgup/pgdn scroll"
      : "esc interrupt · pgup/pgdn scroll"
  }
  if (options.viewingSubagent) {
    return "↓ main · esc back · shift+enter newline"
  }
  if (options.hasSubagents) {
    return "↓ agents · shift+enter newline"
  }
  return "shift+enter newline · ctrl+c ×2 exit"
}

export function formatPanelDuration(ms: number): string {
  const safeMs = Math.max(0, ms)
  if (safeMs < 10_000) {
    return `${Math.max(0.1, safeMs / 1000).toFixed(1)}s`
  }
  const totalSeconds = Math.floor(safeMs / 1000)
  if (totalSeconds < 60) {
    return `${totalSeconds}s`
  }
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m ${seconds}s`
}

export function formatMainPanelLine(options: {
  readonly isSelected: boolean
  readonly isViewed: boolean
}): string {
  const prefix = options.isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
  const bullet = options.isViewed ? PSIONIC_GLYPHS.bullet : PSIONIC_GLYPHS.circle
  return `${prefix}${bullet} main`
}

export interface SubagentPanelLineParts {
  readonly prefix: string
  readonly bullet: string
  readonly namePart: string
  readonly purpose: string
  readonly activitySeparator: string
  readonly activity: string
  readonly description: string
  /** Right-aligned delegated model and reasoning level (`Gemini 4 Neon (high)`). */
  readonly rightModel: string
  /** Right-aligned timing and token count (`▶ 2.5s · ↓ 1,420 tokens`). */
  readonly rightMetrics: string
  readonly suffix: string
  readonly hint: string
}

export function formatSubagentModelBadge(model?: string, reasoningEffort?: string): string {
  const modelText =
    model && model.trim().length > 0
      ? formatModelDisplayName({ model: model.trim(), provider: "" })
      : ""
  const effortText = reasoningEffort?.trim() ?? ""
  if (modelText.length > 0 && effortText.length > 0) {
    return `${modelText} (${effortText})`
  }
  if (modelText.length > 0) {
    return modelText
  }
  return effortText
}

function truncateLineEnd(text: string, maxLen: number): string {
  if (maxLen <= 0) return ""
  if (text.length <= maxLen) return text
  if (maxLen === 1) return "…"
  return `${text.slice(0, maxLen - 1)}…`
}

export function formatSubagentPanelLine(options: {
  readonly subagentType: string
  readonly description: string
  readonly activity?: string | undefined
  readonly model?: string | undefined
  readonly reasoningEffort?: string | undefined
  readonly isRunning: boolean
  readonly elapsedMs: number
  readonly tokenCount: number
  readonly isSelected: boolean
  readonly isViewed: boolean
  readonly maxWidth: number
}): SubagentPanelLineParts {
  const prefix = options.isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
  const bullet = options.isViewed ? PSIONIC_GLYPHS.bullet : PSIONIC_GLYPHS.circle
  const namePart = `${options.subagentType}: `
  const sep = options.isRunning ? PSIONIC_GLYPHS.play : PSIONIC_GLYPHS.pause
  const elapsed = formatPanelDuration(options.elapsedMs)
  const tokenText =
    options.tokenCount > 0
      ? ` · ${PSIONIC_GLYPHS.arrowDown} ${options.tokenCount.toLocaleString("en-US")} tokens`
      : ""
  const hint =
    options.isSelected && !options.isViewed ? ` · x to ${options.isRunning ? "stop" : "clear"}` : ""
  const rightModel = formatSubagentModelBadge(options.model, options.reasoningEffort)
  const rightMetrics = `${sep} ${elapsed}${tokenText}`
  const suffix = rightModel.length > 0 ? ` ${rightModel} · ${rightMetrics}` : ` ${rightMetrics}`

  const leftFixed = prefix.length + bullet.length + 1 + namePart.length
  const rightModelWidth = rightModel.length > 0 ? rightModel.length + 3 : 0
  const rightTotal = rightModelWidth + rightMetrics.length + hint.length
  const gapWidth = 2
  const available = Math.max(8, options.maxWidth - leftFixed - rightTotal - gapWidth)

  const rawPurpose = options.description.replace(/\s+/g, " ").trim()
  const rawActivity = (options.activity ?? "").replace(/\s+/g, " ").trim()
  const showDistinctActivity =
    rawActivity.length > 0 && rawActivity.toLowerCase() !== rawPurpose.toLowerCase()

  const separator = " — "
  let purpose = rawPurpose
  let activitySeparator = ""
  let activity = ""

  if (showDistinctActivity) {
    // Keep persistent <=5-word purpose intact while reserving space for live activity.
    const maxPurposeLen = Math.min(rawPurpose.length, Math.max(12, Math.floor(available * 0.45)))
    purpose = truncateLineEnd(rawPurpose, Math.min(available, maxPurposeLen))
    const remainingForActivity = available - purpose.length - separator.length
    if (remainingForActivity >= 8) {
      activitySeparator = separator
      activity = truncateLineEnd(rawActivity, remainingForActivity)
    } else {
      purpose = truncateLineEnd(rawPurpose, available)
    }
  } else {
    purpose = truncateLineEnd(rawPurpose, available)
  }

  const description = `${purpose}${activitySeparator}${activity}`
  return {
    prefix,
    bullet,
    namePart,
    purpose,
    activitySeparator,
    activity,
    description,
    rightModel,
    rightMetrics,
    suffix,
    hint
  }
}

/**
 * Formats a user message for the TUI transcript band.
 * Collapses internal Terminal-Bench prompts (which embed full container setup and
 * Step-0 inline source snapshots for the model) into a clean one-line summary so
 * raw file dumps never flood the visible transcript (both live and on `/resume`).
 */
export function formatUserMessageForDisplay(text: string): string {
  const trimmed = text.trim()
  if (trimmed.startsWith("[Terminal-Bench Practice Environment]")) {
    const taskMatch = trimmed.match(/^- Task:\s*`([^`]+)`(?:\s*\(([^)]+)\))?/m)
    const guidanceMatch = trimmed.match(/\nAdditional Operator Guidance:\n([\s\S]+)$/)
    const taskSlug = taskMatch?.[1]?.trim() ?? "task"
    const taskMeta = taskMatch?.[2]?.trim()
    const base = taskMeta ? `/bench ${taskSlug} (${taskMeta})` : `/bench ${taskSlug}`
    const guidance = guidanceMatch?.[1]?.trim()
    return guidance ? `${base} — ${guidance}` : base
  }
  const snapshotIdx = trimmed.indexOf("[Step-0 Container Snapshot]")
  if (snapshotIdx >= 0) {
    const before = trimmed.slice(0, snapshotIdx).trimEnd()
    return before.length > 0 ? before : trimmed
  }
  return text
}

/**
 * Tracks live token-streaming throughput strictly over active decode bursts.
 * Never counts tool execution wait time or inter-round prefill pauses in the
 * denominator, and resets cleanly whenever a round hands off to tools or hits
 * an idle gap (> 1.5s between token chunks).
 */
export class LiveThroughputTracker {
  private readonly idleResetMs: number
  private readonly minSampleMs: number
  private readonly minSampleChars: number
  private active = false
  private burstStartedAt: number | undefined
  private lastChunkAt: number | undefined
  private burstChars = 0

  constructor(options?: {
    readonly idleResetMs?: number | undefined
    readonly minSampleMs?: number | undefined
    readonly minSampleChars?: number | undefined
  }) {
    this.idleResetMs = options?.idleResetMs ?? 1_500
    this.minSampleMs = options?.minSampleMs ?? 120
    this.minSampleChars = options?.minSampleChars ?? 12
  }

  recordChunk(chars: number, now: number): void {
    if (chars <= 0) return
    const idleExpired =
      this.lastChunkAt !== undefined && now - this.lastChunkAt > this.idleResetMs
    if (!this.active || this.burstStartedAt === undefined || idleExpired) {
      this.active = true
      this.burstStartedAt = now
      this.lastChunkAt = now
      this.burstChars = chars
      return
    }
    this.burstChars += chars
    this.lastChunkAt = now
  }

  /** Pause & clear current burst when entering tool execution or resetting a round. */
  pauseForTools(): void {
    this.active = false
    this.burstStartedAt = undefined
    this.lastChunkAt = undefined
    this.burstChars = 0
  }

  /** Current live decode rate in tokens/sec strictly for the active streaming burst. */
  getLiveTokensPerSecond(): number | undefined {
    if (
      !this.active ||
      this.burstStartedAt === undefined ||
      this.lastChunkAt === undefined ||
      this.burstChars < this.minSampleChars
    ) {
      return undefined
    }
    const decodeMs = this.lastChunkAt - this.burstStartedAt
    if (decodeMs < this.minSampleMs) {
      return undefined
    }
    const estTokens = Math.max(1, this.burstChars / 4)
    return estTokens / (decodeMs / 1000)
  }

  formatLive(): string | undefined {
    const tps = this.getLiveTokensPerSecond()
    if (tps === undefined) return undefined
    return `~${tps.toFixed(1)} tok/s`
  }
}
