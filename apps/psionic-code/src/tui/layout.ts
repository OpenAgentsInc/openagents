/**
 * Layer 7 — Pure layout geometry constants and text formatters for Psionic Code's
 * Claude Code-structured fullscreen TUI and OpenTUI `split-footer` (`classic`) mode.
 */
import {
  StyledText,
  bold,
  fg,
  type KeyBinding,
  type TextChunk
} from "@opentui/core"
import { delegatesCapabilities } from "#capabilities/delegates"
import type {
  ChatEndpoint,
  ChatTurnMetrics,
  ExecutionMode
} from "../chat/provider.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const MIN_COMPOSER_LINES = 1
export const MAX_COMPOSER_LINES = 8

/**
 * Chat composer bindings: Enter submits (or steers mid-turn); Option/Alt+Enter
 * queues after the current turn (`composer.queuePrompt`); Shift+Enter (Kitty &
 * modifyOtherKeys), Ctrl+Enter, and Ctrl+J / LF insert a newline for multiline
 * editing and vertical scrolling inside the composer.
 */
export const COMPOSER_KEY_BINDINGS: readonly KeyBinding[] = [
  { name: "return", action: "submit" },
  { name: "kpenter", action: "submit" },
  { name: "return", shift: true, action: "newline" },
  { name: "kpenter", shift: true, action: "newline" },
  { name: "return", ctrl: true, action: "newline" },
  { name: "linefeed", action: "newline" }
]

/**
 * Universally supported single-column glyph vocabulary (verified across macOS SF Mono/Menlo,
 * Linux Cascadia Code/DejaVu/Liberation/JetBrains Mono, and Windows Terminal — zero tofu boxes),
 * keeping every transcript element aligned on a strict 2-column left gutter.
 */
export const PSIONIC_GLYPHS = {
  pointer: "❯",
  bullet: "●",
  circle: "○",
  play: "▶",
  pause: "||",
  fastForward: "»»",
  coordinator: "◈",
  branch: "⎇",
  gear: "*",
  bash: "!",
  arrowDown: "↓",
  thinking: "·",
  resultConnector: "  └  ",
  spinnerFrames: ["·", "◇", "◈", "●", "◈", "◇"] as const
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

/**
 * Human-readable duration formatter matching `Xm Ys` once `>= 60s`:
 * - `< 10s`: `X.Ys` (e.g. `1.9s`)
 * - `10s..59s`: `Xs` (e.g. `42s`)
 * - `60s..3599s`: `Xm Ys` (e.g. `2m 5s`)
 * - `>= 3600s`: `Xh Ym Zs` (e.g. `1h 2m 5s`)
 */
export function formatDurationHuman(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0.0s"
  if (ms < 10_000) {
    return `${Math.max(0.1, ms / 1000).toFixed(1)}s`
  }
  const totalSeconds = Math.floor(ms / 1000)
  if (totalSeconds < 60) {
    return `${totalSeconds}s`
  }
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return `${hours}h ${minutes}m ${seconds}s`
  }
  return `${minutes}m ${seconds}s`
}

export function formatCompactTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0"
  const rounded = Math.round(tokens)
  if (rounded < 1_000) return String(rounded)
  if (rounded < 10_000) return `${(rounded / 1_000).toFixed(1)}k`
  if (rounded < 1_000_000) return `${Math.round(rounded / 1_000)}k`
  return `${(rounded / 1_000_000).toFixed(1)}M`
}

export function formatTurnDurationSummary(options: {
  readonly elapsedMs: number
  readonly verb?: string | undefined
  readonly activeBackgroundTasks?: number | undefined
}): string {
  const verb = options.verb?.trim() || "Worked"
  const base = `${PSIONIC_GLYPHS.bullet} ${verb} for ${formatDurationHuman(options.elapsedMs)}`
  const bg = Math.max(0, Math.floor(options.activeBackgroundTasks ?? 0))
  if (bg <= 0) return base
  return `${base} · ${bg} background ${bg === 1 ? "task" : "tasks"} still running`
}

export function formatTurnMetrics(metrics: ChatTurnMetrics): string {
  const prefix = metrics.estimated ? "~" : ""
  const tps = metrics.tokensPerSecond.toFixed(1)
  const tok = `${prefix}${metrics.outputTokens} tok`
  return `${prefix}${tps} tok/s · ${tok} · ${formatElapsedSeconds(metrics.elapsedMs)}`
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
  if (
    lower === "psionic/zeratul" ||
    lower === "zeratul" ||
    lower === "agent/zeratul" ||
    lower === "local/zeratul"
  ) {
    return "Zeratul"
  }
  if (lower === "local/pq4a" || lower === "openagents/pq4a" || lower === "pq4a") {
    return "PQ4A"
  }
  if (lower === "local/mistral-5-nano" || lower === "mistral-5-nano" || lower === "nemochonk-nano") {
    return "Mistral 5 Nano"
  }
  if (
    lower === "local/muse-glimmer-1.5" ||
    lower === "muse-glimmer-1.5" ||
    lower === "muse-glimmer" ||
    lower === "glimmer-1.5" ||
    lower === "glimmer"
  ) {
    return "Muse Glimmer 1.5"
  }
  if (lower === "openagents/pq4a-confidential" || lower === "pq4a-confidential") {
    return "PQ4A Confidential"
  }
  if (lower.includes("qwen4-35b") || lower.includes("qwen-4-35b")) {
    return "PQ4A"
  }
  if (lower === "google/gemini-helium" || lower === "gemini-helium" || lower === "helium") {
    return "Gemini Helium"
  }
  if (lower === "google/gemini-4-neon" || lower === "gemini-4-neon" || lower === "neon") {
    return "Gemini 4 Neon"
  }
  if (lower === "google/gemini-4-carbon" || lower === "gemini-4-carbon" || lower === "carbon") {
    return "Gemini 4 Carbon"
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
    provider === "psionic-nemochonk" ||
    provider === "psionic-glimmer" ||
    provider === "psionic-pq4a" ||
    provider === "psionic-qwen4" ||
    provider === "psionic-local"
  ) {
    if (process.platform === "linux") return "Local CUDA"
    if (process.platform === "win32") return "Local GPU"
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
  readonly reasoningEffort?: string | undefined
  readonly zeratulBadge?: string | undefined
  readonly permissionMode?: string | undefined
  readonly todoSummary?: string | undefined
  readonly persistentMode?: boolean | undefined
  readonly goalBadge?: string | undefined
  readonly rsiBadge?: string | undefined
  readonly tbenchBadge?: string | undefined
  readonly usageBadge?: string | undefined
}): string {
  if (!options.endpoint) {
    return "connecting…"
  }
  const modelName = formatModelDisplayName(options.endpoint)
  const effortLabel = formatReasoningEffortLabel(options.reasoningEffort)
  const parts: string[] = [effortLabel ? `${modelName} (${effortLabel})` : modelName]
  if (options.zeratulBadge && options.zeratulBadge.trim().length > 0) {
    parts.push(options.zeratulBadge.trim())
  }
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
  if (options.permissionMode && options.permissionMode !== "auto" && options.permissionMode !== "default") {
    if (
      options.permissionMode === "bypassPermissions" ||
      options.permissionMode === "bypass-permissions" ||
      options.permissionMode === "bypass"
    ) {
      parts.push("bypassing permissions")
    } else if (options.permissionMode === "ask" || options.permissionMode === "manual") {
      parts.push("asking permissions")
    } else if (options.permissionMode === "acceptEdits" || options.permissionMode === "accept-edits") {
      parts.push("accepting edits")
    } else if (options.permissionMode === "dontAsk" || options.permissionMode === "dont-ask") {
      parts.push("don't ask")
    } else {
      parts.push(`perm:${options.permissionMode}`)
    }
  }
  if (options.todoSummary) {
    parts.push(options.todoSummary)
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
  readonly viewingEarnMode?: boolean | undefined
}

export function formatFooterRight(isStreaming: boolean, options: FooterRightOptions = {}): string {
  if (options.panelSelected) {
    return "↑/↓ select · enter view · x stop/clear · esc back"
  }
  if (isStreaming) {
    if (typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__) {
      return options.hasSubagents ? "↓ agents · esc interrupt" : "esc interrupt"
    }
    return options.hasSubagents
      ? "↓ agents · enter steer · opt+enter queue · esc interrupt"
      : "enter steer · opt+enter queue · esc interrupt"
  }
  if (options.viewingEarnMode) {
    return "esc return to coding"
  }
  if (options.viewingSubagent) {
    return "↓ main · esc back"
  }
  if (options.hasSubagents) {
    return "↓ agents · ctrl+c ×2 exit"
  }
  return "ctrl+c ×2 exit"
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

export function formatSubagentModelBadge(
  model?: string,
  reasoningEffort?: string,
  options?: {
    readonly harness?: string | undefined
    readonly estimatedUsd?: number | undefined
  }
): string {
  const modelText =
    model && model.trim().length > 0
      ? formatModelDisplayName({ model: model.trim(), provider: "" })
      : ""
  const effortText = reasoningEffort?.trim() ?? ""
  let base = ""
  if (modelText.length > 0 && effortText.length > 0) {
    base = `${modelText} (${effortText})`
  } else if (modelText.length > 0) {
    base = modelText
  } else {
    base = effortText
  }
  const harnessPrefix = delegatesCapabilities.formatHarnessBadgePrefix(options?.harness)
  const usdSuffix =
    options?.estimatedUsd !== undefined && options.estimatedUsd > 0
      ? ` · $${options.estimatedUsd < 0.01 ? options.estimatedUsd.toFixed(4) : options.estimatedUsd.toFixed(2)}`
      : ""
  return `${harnessPrefix}${base}${usdSuffix}`.trim()
}

function truncateLineEnd(text: string, maxLen: number): string {
  if (maxLen <= 0) return ""
  if (text.length <= maxLen) return text
  if (maxLen === 1) return "…"
  return `${text.slice(0, maxLen - 1)}…`
}

export const SUBAGENT_STALLED_IDLE_MS = 45_000

export function getSubagentIdleMs(
  record: { readonly status: string; readonly startTime: number; readonly lastActivityAt?: number | undefined },
  now: number
): number {
  if (record.status !== "running") return 0
  const anchor = record.lastActivityAt ?? record.startTime
  return Math.max(0, now - anchor)
}

export function isSubagentStalled(
  record: { readonly status: string; readonly startTime: number; readonly lastActivityAt?: number | undefined },
  now: number
): boolean {
  return record.status === "running" && getSubagentIdleMs(record, now) >= SUBAGENT_STALLED_IDLE_MS
}

export function formatSubagentPanelLine(options: {
  readonly subagentType: string
  readonly description: string
  readonly activity?: string | undefined
  readonly model?: string | undefined
  readonly harness?: string | undefined
  readonly estimatedUsd?: number | undefined
  readonly reasoningEffort?: string | undefined
  readonly isRunning: boolean
  readonly isStalled?: boolean | undefined
  readonly idleMs?: number | undefined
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
    options.isSelected && (options.isRunning || !options.isViewed)
      ? ` · x to ${options.isRunning ? "stop" : "clear"}`
      : ""
  const rightModel = formatSubagentModelBadge(options.model, options.reasoningEffort, {
    harness: options.harness,
    estimatedUsd: options.estimatedUsd
  })
  const rightMetrics = `${sep} ${elapsed}${tokenText}`
  const suffix = rightModel.length > 0 ? ` ${rightModel} · ${rightMetrics}` : ` ${rightMetrics}`

  const leftFixed = prefix.length + bullet.length + 1 + namePart.length
  const rightModelWidth = rightModel.length > 0 ? rightModel.length + 3 : 0
  const rightTotal = rightModelWidth + rightMetrics.length + hint.length
  const gapWidth = 2
  const available = Math.max(8, options.maxWidth - leftFixed - rightTotal - gapWidth)

  const rawPurpose = options.description.replace(/\s+/g, " ").trim()
  const stalledActivity =
    options.isRunning && options.isStalled
      ? `stalled · idle ${formatPanelDuration(options.idleMs ?? SUBAGENT_STALLED_IDLE_MS)}`
      : undefined
  const rawActivity = (stalledActivity ?? options.activity ?? "").replace(/\s+/g, " ").trim()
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

// ---------------------------------------------------------------------------
// Color-coded Mode Pills, Live Context-Window Meter, Responsive Footer & !bash
// ---------------------------------------------------------------------------

export function formatReasoningEffortLabel(effort?: string): string {
  const normalized = effort?.trim().toLowerCase() ?? ""
  return normalized.length > 0 ? normalized : ""
}

export interface ModePillInfo {
  readonly kind: string
  readonly text: string
  readonly color: string
  readonly bold: boolean
  readonly hint?: string | undefined
}

/**
 * Computes a calm, faint yellow color for the bottom-rail `bypassing permissions`
 * pill across all theme presets (48% warning + 52% muted -> `#b79b58` on `#000000`),
 * preserving monochrome neutrality in `--theme none`.
 */
export function resolveFaintYellowColor(theme: PsionicThemeTokens): string {
  const warn = theme.feedback.warning.trim()
  const muted = theme.text.muted.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(warn) && /^#[0-9a-fA-F]{6}$/.test(muted)) {
    const wr = Number.parseInt(warn.slice(1, 3), 16)
    const wg = Number.parseInt(warn.slice(3, 5), 16)
    const wb = Number.parseInt(warn.slice(5, 7), 16)
    const mr = Number.parseInt(muted.slice(1, 3), 16)
    const mg = Number.parseInt(muted.slice(3, 5), 16)
    const mb = Number.parseInt(muted.slice(5, 7), 16)
    const r = Math.round(wr * 0.48 + mr * 0.52)
    const g = Math.round(wg * 0.48 + mg * 0.52)
    const b = Math.round(wb * 0.48 + mb * 0.52)
    return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`
  }
  return theme.feedback.warning
}

/**
 * Resolve a color-coded permission mode pill for the HUD footer.
 * Renders `bypassPermissions` as faint yellow `bypassing permissions` (no arrows)
 * and `ask`/`manual` as `asking permissions`.
 */
export function formatPermissionModePill(
  permissionMode: string | undefined,
  theme: PsionicThemeTokens
): ModePillInfo | undefined {
  if (!permissionMode) return undefined
  const normalized = permissionMode.trim()
  if (normalized.length === 0 || normalized === "default") return undefined

  if (normalized === "acceptEdits" || normalized === "accept-edits") {
    return {
      kind: "acceptEdits",
      text: "accepting edits",
      color: theme.syntax.fn,
      bold: false,
      hint: "(/bypass to toggle)"
    }
  }
  if (
    normalized === "bypassPermissions" ||
    normalized === "bypass-permissions" ||
    normalized === "bypass"
  ) {
    return {
      kind: "bypassPermissions",
      text: "bypassing permissions",
      color: resolveFaintYellowColor(theme),
      bold: false,
      hint: "(/bypass to toggle)"
    }
  }
  if (normalized === "ask" || normalized === "manual") {
    return {
      kind: normalized,
      text: "asking permissions",
      color: theme.text.secondary,
      bold: false,
      hint: "(/bypass to toggle)"
    }
  }
  if (normalized === "dontAsk" || normalized === "dont-ask") {
    return {
      kind: "dontAsk",
      text: "don't ask",
      color: resolveFaintYellowColor(theme),
      bold: false,
      hint: "(/bypass to toggle)"
    }
  }
  if (normalized === "auto") {
    return {
      kind: "auto",
      text: "auto mode",
      color: theme.feedback.warning,
      bold: false,
      hint: "(/bypass to toggle)"
    }
  }
  return {
    kind: normalized,
    text: `perm:${normalized}`,
    color: theme.text.secondary,
    bold: false
  }
}

export function buildPermissionModePillStyledText(
  permissionMode: string | undefined,
  theme: PsionicThemeTokens,
  options: { readonly includeHint?: boolean | undefined } = {}
): StyledText | undefined {
  const pill = formatPermissionModePill(permissionMode, theme)
  if (!pill) return undefined
  const chunks: Array<TextChunk> = [
    pill.bold ? bold(fg(pill.color)(pill.text)) : fg(pill.color)(pill.text)
  ]
  if (options.includeHint && pill.hint) {
    chunks.push(fg(theme.text.muted)(` ${pill.hint}`))
  }
  return new StyledText(chunks)
}

export type ContextWindowSeverity = "normal" | "warning" | "critical"

export interface ContextWindowMeterInput {
  readonly usedTokens: number
  readonly contextWindow: number
  /** Ratio (`0..1`) at which auto-compaction triggers (default: `0.8`). */
  readonly autoCompactThresholdRatio?: number | undefined
  /** Ratio (`0..1`) at which `X% until auto-compact` warning begins (default: `0.6`). */
  readonly warningStartRatio?: number | undefined
}

export interface ContextWindowMeter {
  readonly usedRatio: number
  readonly usedPercent: number
  readonly remainingPercent: number
  readonly untilAutoCompactPercent: number
  readonly severity: ContextWindowSeverity
  readonly colorRole: "muted" | "warning" | "error"
  readonly label: string
}

/**
 * Compute live context-window meter state and transitions:
 *   `< 60%`                -> muted `ctx X%`
 *   `60% .. < threshold`   -> amber warning `Y% until auto-compact`
 *   `>= threshold` (80%+)  -> red critical `Context low (Z% left) · /compact`
 */
export function formatContextWindowMeter(
  input: ContextWindowMeterInput
): ContextWindowMeter | undefined {
  if (
    !Number.isFinite(input.contextWindow) ||
    input.contextWindow <= 0 ||
    !Number.isFinite(input.usedTokens) ||
    input.usedTokens < 0
  ) {
    return undefined
  }
  const threshold = Math.max(
    0.2,
    Math.min(0.98, input.autoCompactThresholdRatio ?? 0.8)
  )
  const warnStart = Math.max(
    0.1,
    Math.min(threshold - 0.05, input.warningStartRatio ?? 0.6)
  )
  const usedRatio = Math.max(0, Math.min(1, input.usedTokens / input.contextWindow))
  const usedPercent = Math.round(usedRatio * 100)
  const remainingPercent = Math.max(0, 100 - usedPercent)
  const untilAutoCompactPercent = Math.max(
    0,
    Math.round((threshold - usedRatio) * 100)
  )

  if (usedRatio >= threshold) {
    return {
      usedRatio,
      usedPercent,
      remainingPercent,
      untilAutoCompactPercent: 0,
      severity: "critical",
      colorRole: "error",
      label: `Context low (${remainingPercent}% left) · /compact`
    }
  }
  if (usedRatio >= warnStart) {
    const pctUntil = Math.max(1, untilAutoCompactPercent)
    return {
      usedRatio,
      usedPercent,
      remainingPercent,
      untilAutoCompactPercent: pctUntil,
      severity: "warning",
      colorRole: "warning",
      label: `${pctUntil}% until auto-compact`
    }
  }
  return {
    usedRatio,
    usedPercent,
    remainingPercent,
    untilAutoCompactPercent,
    severity: "normal",
    colorRole: "muted",
    label: `ctx ${usedPercent}%`
  }
}

export function buildContextWindowMeterStyledText(
  meter: ContextWindowMeter,
  theme: PsionicThemeTokens
): StyledText {
  const color =
    meter.colorRole === "error"
      ? theme.feedback.error
      : meter.colorRole === "warning"
        ? theme.feedback.warning
        : theme.text.muted
  const chunk =
    meter.severity === "critical" ? bold(fg(color)(meter.label)) : fg(color)(meter.label)
  return new StyledText([chunk])
}

export interface FooterLeftStyledOptions {
  readonly endpoint?: ChatEndpoint | undefined
  readonly mode: ExecutionMode
  readonly permissionMode?: string | undefined
  readonly showPermissionCycleHint?: boolean | undefined
  readonly bashMode?: boolean | undefined
  readonly coordinatorMode?: boolean | undefined
  readonly teamName?: string | undefined
  readonly gitBranch?: string | undefined
  readonly worktreeName?: string | undefined
  readonly backgroundBashCount?: number | undefined
  readonly mcpConnectedCount?: number | undefined
  readonly mcpFailedCount?: number | undefined
  readonly untrustedWorkspace?: boolean | undefined
  readonly contextMeter?: ContextWindowMeter | undefined
  readonly reasoningEffort?: string | undefined
  readonly zeratulBadge?: string | undefined
  readonly persistentMode?: boolean | undefined
  readonly goalBadge?: string | undefined
  readonly rsiBadge?: string | undefined
  readonly todoSummary?: string | undefined
  readonly usageBadge?: string | undefined
}

/**
 * Build a color-coded `StyledText` representation of the footer left HUD
 * combining model, semantic mode pills (never hiding `bypassPermissions`),
 * `!bash` indicator, git/worktree, background shells, MCP health, trust warning,
 * context-window meter, and effort/usage cues.
 */
export function buildFooterLeftStyledText(
  options: FooterLeftStyledOptions,
  theme: PsionicThemeTokens
): StyledText {
  if (!options.endpoint) {
    return new StyledText([fg(theme.text.muted)("connecting…")])
  }

  const chunks: Array<TextChunk> = []
  const pushSep = (): void => {
    if (chunks.length > 0) {
      chunks.push(fg(theme.text.subtle)(" · "))
    }
  }

  // Model + explicit reasoning level (e.g. `Gemini 4 Carbon (xhigh)`)
  const modelName = formatModelDisplayName(options.endpoint)
  const effortLabel = formatReasoningEffortLabel(options.reasoningEffort)
  chunks.push(fg(theme.text.primary)(modelName))
  if (effortLabel) {
    chunks.push(fg(theme.text.muted)(` (${effortLabel})`))
  }
  if (options.zeratulBadge && options.zeratulBadge.trim().length > 0) {
    const trimmedBadge = options.zeratulBadge.trim()
    pushSep()
    const badgeColor = trimmedBadge.includes("[CAPPED]")
      ? theme.feedback.error
      : trimmedBadge.includes("[WARN]")
        ? theme.feedback.warning
        : trimmedBadge.startsWith("S2 ")
          ? theme.text.accent
          : theme.feedback.success
    chunks.push(fg(badgeColor)(trimmedBadge))
  }

  if (options.mode !== "auto") {
    pushSep()
    chunks.push(fg(theme.text.muted)(options.mode))
  }

  // Bash immediate escape mode pill
  if (options.bashMode) {
    pushSep()
    chunks.push(bold(fg(theme.feedback.warning)(`${PSIONIC_GLYPHS.bash} bash mode`)))
  }

  // Color-coded permission mode pill (never hides bypassPermissions!)
  const permPill = formatPermissionModePill(options.permissionMode, theme)
  if (permPill && permPill.kind !== "auto") {
    pushSep()
    chunks.push(
      permPill.bold
        ? bold(fg(permPill.color)(permPill.text))
        : fg(permPill.color)(permPill.text)
    )
    if (options.showPermissionCycleHint && permPill.hint) {
      chunks.push(fg(theme.text.muted)(` ${permPill.hint}`))
    }
  }

  // Coordinator / Team badge
  if (options.teamName && options.teamName.trim().length > 0) {
    pushSep()
    chunks.push(fg(theme.text.accent)(`${PSIONIC_GLYPHS.coordinator} team:${options.teamName.trim()}`))
  } else if (options.coordinatorMode) {
    pushSep()
    chunks.push(fg(theme.text.accent)(`${PSIONIC_GLYPHS.coordinator} coordinator`))
  }

  // Untrusted workspace warning
  if (options.untrustedWorkspace) {
    pushSep()
    chunks.push(bold(fg(theme.feedback.warning)("untrusted · /trust")))
  }

  // Git branch / worktree badge
  if (options.gitBranch && options.gitBranch.trim().length > 0) {
    pushSep()
    const wtPrefix =
      options.worktreeName && options.worktreeName.trim().length > 0
        ? `${options.worktreeName.trim()}/`
        : ""
    chunks.push(fg(theme.text.secondary)(`${PSIONIC_GLYPHS.branch} ${wtPrefix}${options.gitBranch.trim()}`))
  }

  // Background bash tasks badge
  const bgCount = Math.max(0, Math.floor(options.backgroundBashCount ?? 0))
  if (bgCount > 0) {
    pushSep()
    chunks.push(fg(theme.text.accent)(`${PSIONIC_GLYPHS.gear} ${bgCount} bg`))
  }

  // MCP connectivity / failure badge
  const mcpFailed = Math.max(0, Math.floor(options.mcpFailedCount ?? 0))
  const mcpConnected = Math.max(0, Math.floor(options.mcpConnectedCount ?? 0))
  if (mcpFailed > 0) {
    pushSep()
    chunks.push(
      bold(
        fg(theme.feedback.error)(
          `${mcpFailed} MCP ${mcpFailed === 1 ? "server" : "servers"} failed · /mcp`
        )
      )
    )
  } else if (mcpConnected > 0) {
    pushSep()
    chunks.push(fg(theme.text.muted)(`mcp:${mcpConnected}`))
  }

  // Context-window meter
  if (options.contextMeter) {
    pushSep()
    const meterColor =
      options.contextMeter.colorRole === "error"
        ? theme.feedback.error
        : options.contextMeter.colorRole === "warning"
          ? theme.feedback.warning
          : theme.text.muted
    chunks.push(
      options.contextMeter.severity === "critical"
        ? bold(fg(meterColor)(options.contextMeter.label))
        : fg(meterColor)(options.contextMeter.label)
    )
  }

  if (options.persistentMode) {
    pushSep()
    chunks.push(fg(theme.text.accent)("persistent"))
  }
  if (options.goalBadge) {
    pushSep()
    chunks.push(fg(theme.text.secondary)(options.goalBadge))
  }
  if (options.rsiBadge) {
    pushSep()
    chunks.push(fg(theme.text.secondary)(options.rsiBadge))
  }
  if (options.todoSummary) {
    pushSep()
    chunks.push(fg(theme.text.secondary)(options.todoSummary))
  }
  if (options.usageBadge) {
    pushSep()
    chunks.push(fg(theme.text.muted)(options.usageBadge))
  }

  return new StyledText(chunks)
}

export const NARROW_FOOTER_COLUMNS = 80
export const SHORT_TERMINAL_ROWS = 24

export interface ResponsiveFooterLayout {
  readonly mode: "row" | "column"
  readonly flexDirection: "row" | "column"
  readonly height: 1 | 2
  readonly hideOptionalStatusLine: boolean
  readonly leftText: string
  readonly rightText: string
  readonly showRightHint: boolean
}

/**
 * Compute responsive footer layout geometry for narrow (`<80` col) and short
 * (`<24` row) terminals so right-side hints never crush left-side HUD pills.
 */
export function computeResponsiveFooterLayout(options: {
  readonly columns: number
  readonly rows?: number | undefined
  readonly leftText: string
  readonly rightText: string
}): ResponsiveFooterLayout {
  const cols = Math.max(16, Math.floor(Number.isFinite(options.columns) ? options.columns : 80))
  const hideOptionalStatusLine =
    options.rows !== undefined && Number.isFinite(options.rows) && options.rows < SHORT_TERMINAL_ROWS

  if (cols < NARROW_FOOTER_COLUMNS) {
    const leftText = truncateLineEnd(options.leftText, cols)
    const rightText = truncateLineEnd(options.rightText, cols)
    const showRightHint = rightText.trim().length > 0
    return {
      mode: "column",
      flexDirection: "column",
      height: showRightHint ? 2 : 1,
      hideOptionalStatusLine,
      leftText,
      rightText,
      showRightHint
    }
  }

  const rightMax = Math.min(options.rightText.length, Math.floor(cols * 0.48))
  const rightText = truncateLineEnd(options.rightText, rightMax)
  const gap = rightText.length > 0 ? 2 : 0
  const leftMax = Math.max(8, cols - rightText.length - gap)
  const leftText = truncateLineEnd(options.leftText, leftMax)

  return {
    mode: "row",
    flexDirection: "row",
    height: 1,
    hideOptionalStatusLine,
    leftText,
    rightText,
    showRightHint: rightText.length > 0
  }
}

// --- `!bash` Immediate Shell Escape Mode Helpers ---

export type ComposerMode = "prompt" | "bash"

export function detectComposerMode(input: string): ComposerMode {
  return input.startsWith("!") ? "bash" : "prompt"
}

export function stripBashEscapePrefix(input: string): string {
  if (!input.startsWith("!")) return input
  const rest = input.slice(1)
  return rest.startsWith(" ") ? rest.slice(1) : rest
}

export interface ComposerChromeStyle {
  readonly mode: ComposerMode
  readonly promptGlyph: string
  readonly glyphColor: string
  readonly borderColor: string
  readonly placeholder: string
  readonly badgeText?: string | undefined
}

export function getComposerChromeStyle(
  mode: ComposerMode,
  theme: PsionicThemeTokens,
  options: { readonly focused?: boolean | undefined } = {}
): ComposerChromeStyle {
  if (mode === "bash") {
    return {
      mode: "bash",
      promptGlyph: PSIONIC_GLYPHS.bash,
      glyphColor: theme.feedback.warning,
      borderColor: theme.feedback.warning,
      placeholder: "Run shell command (output added to context)…",
      badgeText: `${PSIONIC_GLYPHS.bash} bash mode`
    }
  }
  return {
    mode: "prompt",
    promptGlyph: PSIONIC_GLYPHS.pointer,
    glyphColor: theme.text.accent,
    borderColor: options.focused ? theme.border.promptActive : theme.border.prompt,
    placeholder: "Ask anything…"
  }
}

// ---------------------------------------------------------------------------
// Split-Footer (`classic` mode) Sticky Footer Geometry & Mode Separation
// Adapted from `anomalyco/opencode` (`packages/tui/src/mini/footer.ts` @ `611984b651`, MIT)
// ---------------------------------------------------------------------------

export const SPLIT_FOOTER_MIN_HEIGHT = 4
export const SPLIT_FOOTER_INITIAL_HEIGHT = 5
export const SPLIT_FOOTER_AUTOCOMPLETE_MAX_ROWS = 8
export const SPLIT_FOOTER_APPROVAL_DEFAULT_ROWS = 9
export const SPLIT_FOOTER_PICKER_MIN_ROWS = 12
export const SPLIT_FOOTER_QUESTION_MIN_ROWS = 14
export const SPLIT_FOOTER_SUBAGENT_MIN_ROWS = 12
export const SPLIT_FOOTER_RESIZE_DEBOUNCE_MS = 250

export type SplitFooterActiveView =
  | "composer"
  | "autocomplete"
  | "approval"
  | "picker"
  | "question"
  | "subagent"

export interface SplitFooterViewStateInput {
  readonly hasQuestionOrModal?: boolean | undefined
  readonly hasPicker?: boolean | undefined
  readonly isViewingSubagent?: boolean | undefined
  readonly hasPendingApproval?: boolean | undefined
  readonly hasAutocomplete?: boolean | undefined
}

export function resolveSplitFooterActiveView(
  state: SplitFooterViewStateInput
): SplitFooterActiveView {
  if (state.hasQuestionOrModal) return "question"
  if (state.hasPicker) return "picker"
  if (state.isViewingSubagent) return "subagent"
  if (state.hasPendingApproval) return "approval"
  if (state.hasAutocomplete) return "autocomplete"
  return "composer"
}

export interface SplitFooterGeometryInput extends SplitFooterViewStateInput {
  readonly terminalHeight: number
  readonly terminalWidth: number
  readonly composerLines?: number | undefined
  readonly footerBarRows?: 1 | 2 | undefined
  readonly hasSpinnerRow?: boolean | undefined
  readonly hasToast?: boolean | undefined
  readonly queuedPromptRows?: number | undefined
  readonly todoStripRows?: number | undefined
  readonly hasStatusLine?: boolean | undefined
  readonly subagentPanelRows?: number | undefined
  readonly autocompleteRows?: number | undefined
  readonly approvalRows?: number | undefined
  readonly overlayDesiredRows?: number | undefined
}

export interface SplitFooterGeometryResult {
  readonly activeView: SplitFooterActiveView
  /** True only when an interactive modal/picker/subagent view occupies the footer above the dock. */
  readonly mountViewportInFooter: boolean
  /** Strict invariant: transcript `scrollBox` is NEVER mounted inside the split-footer region. */
  readonly mountScrollBoxInFooter: false
  readonly desiredHeight: number
  readonly footerHeight: number
}

/**
 * Pure dynamic height policy for `split-footer` (`classic`) mode.
 * Never mounts `scrollBox` inside the footer; resizes `renderer.footerHeight`
 * dynamically across `composer`, `autocomplete`, `approval`, `picker`, `question`,
 * and `subagent` states while preserving at least 1 scrollback row above `composer`.
 */
export function computeSplitFooterDesiredHeight(
  input: SplitFooterGeometryInput
): SplitFooterGeometryResult {
  const safeTermHeight = Math.max(
    SPLIT_FOOTER_MIN_HEIGHT,
    Math.floor(Number.isFinite(input.terminalHeight) && input.terminalHeight > 0 ? input.terminalHeight : 30)
  )
  const safeTermWidth = Math.max(
    16,
    Math.floor(Number.isFinite(input.terminalWidth) && input.terminalWidth > 0 ? input.terminalWidth : 100)
  )
  const activeView = resolveSplitFooterActiveView(input)
  const clampedComposerLines = Math.max(
    MIN_COMPOSER_LINES,
    Math.min(MAX_COMPOSER_LINES, Math.floor(input.composerLines ?? MIN_COMPOSER_LINES))
  )
  const inputBoxRows = clampedComposerLines + 2
  const spinnerRows = input.hasSpinnerRow === false ? 0 : 1
  const toastRows = input.hasToast ? 1 : 0
  const queueRows = Math.max(0, Math.floor(input.queuedPromptRows ?? 0))
  const todoRows = Math.max(0, Math.floor(input.todoStripRows ?? 0))
  const footerRows = input.footerBarRows ?? (safeTermWidth < NARROW_FOOTER_COLUMNS ? 2 : 1)
  const statusRows =
    input.hasStatusLine && safeTermHeight >= SHORT_TERMINAL_ROWS ? 1 : 0
  const agentPanelRows = Math.max(0, Math.floor(input.subagentPanelRows ?? 0))

  const baseDockRows =
    toastRows + todoRows + spinnerRows + queueRows + inputBoxRows + footerRows + statusRows + agentPanelRows

  let desiredHeight = baseDockRows
  let mountViewportInFooter = false

  if (activeView === "autocomplete") {
    const acRows = Math.max(
      2,
      Math.min(SPLIT_FOOTER_AUTOCOMPLETE_MAX_ROWS, Math.floor(input.autocompleteRows ?? 6))
    )
    desiredHeight = baseDockRows + acRows
  } else if (activeView === "approval") {
    const appRows = Math.max(
      4,
      Math.floor(input.approvalRows ?? SPLIT_FOOTER_APPROVAL_DEFAULT_ROWS)
    )
    desiredHeight = baseDockRows + appRows
  } else if (activeView === "question") {
    mountViewportInFooter = true
    const modalRows =
      input.overlayDesiredRows ??
      Math.max(SPLIT_FOOTER_QUESTION_MIN_ROWS, Math.min(22, Math.floor(safeTermHeight * 0.72)))
    desiredHeight = Math.max(baseDockRows + 6, modalRows)
  } else if (activeView === "picker") {
    mountViewportInFooter = true
    const pickerRows =
      input.overlayDesiredRows ??
      Math.max(SPLIT_FOOTER_PICKER_MIN_ROWS, Math.min(18, Math.floor(safeTermHeight * 0.65)))
    desiredHeight = Math.max(baseDockRows + 5, pickerRows)
  } else if (activeView === "subagent") {
    mountViewportInFooter = true
    const subRows =
      input.overlayDesiredRows ??
      Math.max(SPLIT_FOOTER_SUBAGENT_MIN_ROWS, Math.min(18, Math.floor(safeTermHeight * 0.65)))
    desiredHeight = Math.max(baseDockRows + 5, subRows)
  }

  const maxAllowed = Math.max(
    1,
    safeTermHeight - (activeView === "composer" && safeTermHeight > SPLIT_FOOTER_MIN_HEIGHT ? 1 : 0)
  )
  const footerHeight = Math.max(1, Math.min(desiredHeight, maxAllowed))

  return {
    activeView,
    mountViewportInFooter,
    mountScrollBoxInFooter: false,
    desiredHeight,
    footerHeight
  }
}
