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

export function formatWelcomeSubtitle(options: {
  readonly endpoint?: ChatEndpoint | undefined
  readonly mode: ExecutionMode
  readonly cloudCount?: number | undefined
  readonly localCount?: number | undefined
  readonly cloudSignedIn?: boolean | undefined
}): string {
  if (!options.endpoint) {
    return `Connecting… · ${options.mode}`
  }
  const parts: string[] = [options.endpoint.model, options.endpoint.provider, options.mode]
  if (options.cloudCount !== undefined && options.localCount !== undefined) {
    parts.push(`${options.cloudCount} cloud · ${options.localCount} local`)
  }
  if (options.cloudSignedIn) {
    parts.push("signed in")
  }
  return parts.join(" · ")
}

export function formatFooterLeft(options: {
  readonly endpoint?: ChatEndpoint | undefined
  readonly mode: ExecutionMode
  readonly totalTokens?: number | undefined
  readonly cloudSignedIn?: boolean | undefined
}): string {
  if (!options.endpoint) {
    return `connecting · ${options.mode}`
  }
  const parts: string[] = [options.endpoint.model, options.mode]
  if (options.cloudSignedIn) {
    parts.push("cloud")
  }
  if (options.totalTokens !== undefined && options.totalTokens > 0) {
    parts.push(`${options.totalTokens.toLocaleString("en-US")} tok`)
  }
  return parts.join(" · ")
}

export function formatFooterRight(isStreaming: boolean): string {
  if (isStreaming) {
    return "esc interrupt · pgup/pgdn scroll"
  }
  return "shift+enter newline · /help · ctrl+c ×2 exit"
}
