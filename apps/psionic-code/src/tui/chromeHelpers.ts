/**
 * Theme, footer HUD, spinner, toast, status-line, welcome-card, and subagent
 * panel helpers & controller extracted from `chatApp.ts`.
 */
import { spawn } from "node:child_process"
import os from "node:os"
import path from "node:path"
import {
  BoxRenderable,
  ScrollBoxRenderable,
  StyledText,
  TextRenderable,
  TextareaRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import {
  formatCapabilityProvenancePill,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import type { CustomAgentProfile } from "../agents/customProfiles.ts"
import { formatGoalFooterBadge } from "../chat/goalMode.ts"
import type { ChatEndpoint, ExecutionMode } from "../chat/provider.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import { formatRsiFooterBadge } from "../chat/rsiMode.ts"
import { listSavedSessions } from "../chat/transcript.ts"
import {
  BUILTIN_SUBAGENT_TYPES,
  formatGoalActivityVerb,
  resolveModelContextWindowTokens,
  type SubagentRecordView,
  type TuiSessionController
} from "../contracts/sessionView.ts"
import type { McpManager } from "../mcp/client.ts"
import type { SessionAccentColor } from "../tools/configTool.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import type { AgentAutocompleteOption } from "./autocomplete.ts"
import { formatFooterUsageMetrics } from "./interactivePickers.ts"
import {
  COMPOSER_KEY_BINDINGS,
  MAX_COMPOSER_LINES,
  MIN_COMPOSER_LINES,
  PSIONIC_EMBLEM_LINES,
  PSIONIC_GLYPHS,
  buildFooterLeftStyledText,
  computeResponsiveFooterLayout,
  formatCompactTokenCount,
  formatContextWindowMeter,
  formatDurationHuman,
  formatEndpointBackend,
  formatFooterLeft,
  formatFooterRight,
  formatModelDisplayName,
  resolveFaintYellowColor,
  type ComposerMode,
  type ContextWindowMeter,
  type ResponsiveFooterLayout
} from "./layout.ts"
import { BUILTIN_SUBAGENT_PROFILES } from "./modals/agentsModal.ts"
import { PSIONIC_LOADER_INTERVAL_MS, renderPsionicInlineSegments } from "./psionicLoader.ts"
import {
  StatusLineController,
  buildStatusLineSnapshot,
  parseStatusLineConfig,
  renderStatusLineSlot
} from "./statusLine.ts"
import {
  SUBAGENT_FADE_TICK_MS,
  SubagentFadeTracker,
  renderSubagentPanel
} from "./subagentView.ts"
import {
  DEFAULT_SPLIT_FOOTER_HEIGHT,
  copyToClipboardUnified,
  isSshSession,
  sanitizeOsc8Url,
  type UnifiedClipboardOptions
} from "./terminalProtocol.ts"
import {
  clampThemeToColorDepth,
  getThemeSelectionColors,
  resolveThemePreset,
  type PsionicThemeTokens,
  type ThemePreferenceName,
  type ThemePresetName
} from "./theme.ts"
import {
  ToastQueueController,
  createToastRenderable,
  type ToastInput,
  type ToastQueueSnapshot
} from "./toastQueue.ts"
import { buildStartupStatusNotices, renderWelcomeCard } from "./welcomeCard.ts"

const SPINNER_INTERVAL_MS = PSIONIC_LOADER_INTERVAL_MS
export const SLOW_RESPONSE_NOTICE_MS = 45_000
export const VERY_SLOW_RESPONSE_NOTICE_MS = 120_000

const VALID_THEME_PREFERENCES: ReadonlySet<string> = new Set([
  "dark",
  "light",
  "none",
  "auto",
  "dark-daltonized",
  "light-daltonized",
  "dark-ansi",
  "light-ansi"
])

export function isThemePreferenceName(value: string): value is ThemePreferenceName {
  return VALID_THEME_PREFERENCES.has(value)
}

export interface RetryCountdownSpec {
  readonly attempt: number
  readonly maxAttempts: number
  readonly delayMs: number
  readonly reason?: string | undefined
}

/**
 * Parse retry/rate-limit backoff notices (e.g. `"retrying 1/3 in 1500ms"` or
 * `"Retrying in 4s (2/5)"`) so the spinner can tick a live 1s countdown.
 */
export function parseRetryCountdownNotice(summary: string): RetryCountdownSpec | undefined {
  const m1 = /retry(?:ing)?\s+(\d+)\s*\/\s*(\d+)\s+in\s+(\d+(?:\.\d+)?)\s*(ms|s)/i.exec(summary)
  if (m1) {
    const attempt = Number.parseInt(m1[1]!, 10)
    const maxAttempts = Number.parseInt(m1[2]!, 10)
    const rawDelay = Number.parseFloat(m1[3]!)
    const unit = (m1[4] ?? "ms").toLowerCase()
    const delayMs = Math.max(0, Math.round(unit === "s" ? rawDelay * 1000 : rawDelay))
    if (Number.isFinite(attempt) && Number.isFinite(maxAttempts) && delayMs > 0) {
      return { attempt, maxAttempts, delayMs, reason: summary.trim() }
    }
  }
  const m2 = /retry(?:ing)?\s+in\s+(\d+(?:\.\d+)?)\s*(ms|s)(?:\s*\((\d+)\s*\/\s*(\d+)\))?/i.exec(
    summary
  )
  if (m2) {
    const rawDelay = Number.parseFloat(m2[1]!)
    const unit = (m2[2] ?? "s").toLowerCase()
    const delayMs = Math.max(0, Math.round(unit === "s" ? rawDelay * 1000 : rawDelay))
    const attempt = m2[3] ? Number.parseInt(m2[3], 10) : 1
    const maxAttempts = m2[4] ? Number.parseInt(m2[4], 10) : 3
    if (delayMs > 0) {
      return { attempt, maxAttempts, delayMs, reason: summary.trim() }
    }
  }
  return undefined
}

export interface StalledRetryState {
  readonly retryCountdownLabel?: string | undefined
  readonly stalledSeverity: "none" | "warning" | "error"
  readonly stalledLabel?: string | undefined
}

/**
 * Tracks prolonged stream silence (suppressed while tools/subagents are active)
 * and live 1s retry backoff countdowns for `spinnerRow`.
 *
 * Keeps the spinner calm during normal 3s–45s prefill/reasoning latency and never
 * escalates silence to harsh red or false "Stalled" errors at 10s.
 */
export class StalledRetryTracker {
  private lastChunkAtMs: number | undefined
  private activeToolsCount = 0
  private retryEndsAtMs: number | undefined
  private retryAttempt = 0
  private retryMaxAttempts = 0

  startTurn(nowMs: number = Date.now()): void {
    this.lastChunkAtMs = nowMs
    this.activeToolsCount = 0
    this.retryEndsAtMs = undefined
  }

  recordStreamActivity(nowMs: number = Date.now()): void {
    this.lastChunkAtMs = nowMs
    this.retryEndsAtMs = undefined
  }

  setActiveToolsCount(count: number, nowMs: number = Date.now()): void {
    this.activeToolsCount = Math.max(0, count)
    if (this.activeToolsCount === 0 && this.lastChunkAtMs !== undefined) {
      this.lastChunkAtMs = nowMs
    }
  }

  scheduleRetry(spec: RetryCountdownSpec, nowMs: number = Date.now()): void {
    this.retryEndsAtMs = nowMs + spec.delayMs
    this.retryAttempt = spec.attempt
    this.retryMaxAttempts = spec.maxAttempts
  }

  reset(): void {
    this.lastChunkAtMs = undefined
    this.activeToolsCount = 0
    this.retryEndsAtMs = undefined
    this.retryAttempt = 0
    this.retryMaxAttempts = 0
  }

  evaluate(nowMs: number = Date.now()): StalledRetryState {
    if (this.retryEndsAtMs !== undefined) {
      const remainingMs = this.retryEndsAtMs - nowMs
      if (remainingMs > 0) {
        const secs = Math.max(1, Math.ceil(remainingMs / 1000))
        return {
          retryCountdownLabel: `Retrying in ${secs}s (${this.retryAttempt}/${this.retryMaxAttempts})…`,
          stalledSeverity: "warning"
        }
      }
      this.retryEndsAtMs = undefined
    }
    if (this.lastChunkAtMs === undefined || this.activeToolsCount > 0) {
      return { stalledSeverity: "none" }
    }
    const silentMs = Math.max(0, nowMs - this.lastChunkAtMs)
    if (silentMs >= VERY_SLOW_RESPONSE_NOTICE_MS) {
      return {
        stalledSeverity: "warning",
        stalledLabel: `no output for ${formatDurationHuman(silentMs)}`
      }
    }
    if (silentMs >= SLOW_RESPONSE_NOTICE_MS) {
      return {
        stalledSeverity: "warning",
        stalledLabel: "still working…"
      }
    }
    return { stalledSeverity: "none" }
  }
}

/**
 * Safely open an OSC 8 clicked link (`http://`, `https://`, `file://`).
 * Never invokes macOS `open` over SSH (`isSshSession`) — copies to clipboard instead.
 */
export function openExternalLinkSafe(
  rawUrl: string,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly platform?: NodeJS.Platform | undefined
    readonly copyOptions?: UnifiedClipboardOptions | undefined
    readonly spawnOpen?: ((cmd: string, args: ReadonlyArray<string>) => void) | undefined
  } = {}
): { readonly ok: boolean; readonly action: "opened" | "copied" | "rejected"; readonly url?: string } {
  const safeUrl = sanitizeOsc8Url(rawUrl)
  if (!safeUrl) {
    return { ok: false, action: "rejected" }
  }
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  if (isSshSession(env)) {
    const res = copyToClipboardUnified(safeUrl, { ...options.copyOptions, env, platform })
    return { ok: res.ok, action: "copied", url: safeUrl }
  }
  const opener =
    platform === "darwin"
      ? { cmd: "open", args: [safeUrl] }
      : platform === "win32"
        ? { cmd: "cmd", args: ["/c", "start", "", safeUrl] }
        : { cmd: "xdg-open", args: [safeUrl] }
  try {
    if (options.spawnOpen) {
      options.spawnOpen(opener.cmd, opener.args)
    } else {
      const child = spawn(opener.cmd, [...opener.args], {
        detached: true,
        stdio: "ignore"
      })
      child.unref()
    }
    return { ok: true, action: "opened", url: safeUrl }
  } catch {
    const res = copyToClipboardUnified(safeUrl, { ...options.copyOptions, env, platform })
    return { ok: res.ok, action: "copied", url: safeUrl }
  }
}

export function formatStickyPromptText(promptText: string, maxWidth: number = 90): string {
  const collapsed = promptText.replace(/\s+/g, " ").trim()
  if (collapsed.length === 0) return ""
  const limit = Math.max(12, Math.floor(maxWidth) - 4)
  const truncated =
    collapsed.length <= limit ? collapsed : `${collapsed.slice(0, Math.max(1, limit - 1))}…`
  return `${PSIONIC_GLYPHS.pointer} ${truncated}`
}

export function formatJumpToBottomLabel(unseenCount: number): string {
  const safe = Math.max(0, Math.floor(unseenCount))
  if (safe > 0) {
    return `${PSIONIC_GLYPHS.arrowDown} ${safe} new ${safe === 1 ? "message" : "messages"}`
  }
  return `${PSIONIC_GLYPHS.arrowDown} Jump to bottom`
}

export interface HudFooterSnapshot {
  readonly contextMeter?: ContextWindowMeter | undefined
  readonly responsive: ResponsiveFooterLayout
  readonly leftStyled: StyledText
  readonly leftPlain: string
  readonly rightText: string
  readonly provenanceBadge?: string | undefined
}

/**
 * Formats turn-level `CapabilityProvenanceItem[]` into a compact Darklit v2 USD-only
 * badge (`weights-only` or `skill:<id> · tool:<id>@<digest> · $0.004`).
 */
export function formatFooterProvenanceBadge(
  items: ReadonlyArray<CapabilityProvenanceItem> | undefined,
  maxChars = 72
): string | undefined {
  if (!items || items.length === 0) return undefined
  const pills = items.map((item) => formatCapabilityProvenancePill(item))
  const joined = pills.join(" · ")
  if (joined.length <= maxChars) return joined
  const head = pills[0] ?? "weights-only"
  const extra = pills.length - 1
  const compact = extra > 0 ? `${head} +${extra}` : head
  return compact.length <= maxChars ? compact : `${compact.slice(0, Math.max(8, maxChars - 1))}…`
}

export function renderProvenancePillStrip(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  items: ReadonlyArray<CapabilityProvenanceItem>
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }
  if (items.length === 0) {
    container.visible = false
    container.height = 0
    return
  }
  const pillsText = items.map((item) => formatCapabilityProvenancePill(item)).join(" · ")
  const hasExternal = items.some((i) => i.kind !== "weights-only")
  const badgeColor = hasExternal ? theme.text.accent : theme.text.muted
  container.visible = true
  container.height = 1
  container.add(
    new TextRenderable(renderer, {
      content: t`${fg(theme.text.subtle)(`${PSIONIC_GLYPHS.bullet} provenance `)}${fg(badgeColor)(pillsText)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}

export function buildHudFooterSnapshot(options: {
  readonly endpoint?: ChatEndpoint | undefined
  readonly mode: ExecutionMode
  readonly cloudSignedIn?: boolean | undefined
  readonly permissionMode?: string | undefined
  readonly bashMode?: boolean | undefined
  readonly coordinatorMode?: boolean | undefined
  readonly untrustedWorkspace?: boolean | undefined
  readonly gitBranch?: string | undefined
  readonly worktreeName?: string | undefined
  readonly backgroundBashCount?: number | undefined
  readonly mcpConnectedCount?: number | undefined
  readonly mcpFailedCount?: number | undefined
  readonly estimatedContextTokens?: number | undefined
  readonly contextWindowTokens?: number | undefined
  readonly reasoningEffort?: string | undefined
  readonly persistentMode?: boolean | undefined
  readonly goalBadge?: string | undefined
  readonly rsiBadge?: string | undefined
  readonly tbenchBadge?: string | undefined
  readonly todoSummary?: string | undefined
  readonly usageBadge?: string | undefined
  readonly bareModelMode?: boolean | undefined
  readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
  readonly rightText: string
  readonly columns: number
  readonly rows?: number | undefined
  readonly theme: PsionicThemeTokens
}): HudFooterSnapshot {
  const contextWindow =
    options.contextWindowTokens !== undefined &&
    Number.isFinite(options.contextWindowTokens) &&
    options.contextWindowTokens > 0
      ? options.contextWindowTokens
      : options.endpoint !== undefined
        ? resolveModelContextWindowTokens(options.endpoint)
        : undefined
  const contextMeter =
    contextWindow !== undefined && options.estimatedContextTokens !== undefined
      ? formatContextWindowMeter({
          usedTokens: options.estimatedContextTokens,
          contextWindow
        })
      : undefined

  const provenanceBadge = formatFooterProvenanceBadge(options.capabilityProvenance)
  const bareBadge = options.bareModelMode ? "bare model · ctrl+x p" : undefined
  const baseUsageBadge =
    provenanceBadge && options.usageBadge
      ? `${options.usageBadge} · ${provenanceBadge}`
      : (options.usageBadge ?? provenanceBadge)
  const effectiveUsageBadge =
    bareBadge && baseUsageBadge
      ? `${bareBadge} · ${baseUsageBadge}`
      : (bareBadge ?? baseUsageBadge)

  const rawLeftPlain = formatFooterLeft({
    endpoint: options.endpoint,
    mode: options.mode,
    cloudSignedIn: options.cloudSignedIn,
    reasoningEffort: options.reasoningEffort,
    permissionMode: options.permissionMode,
    todoSummary: options.todoSummary,
    persistentMode: options.persistentMode,
    goalBadge: options.goalBadge,
    rsiBadge: options.rsiBadge,
    tbenchBadge: options.tbenchBadge,
    usageBadge: effectiveUsageBadge
  })
  const leftPlain =
    bareBadge && !rawLeftPlain.includes(bareBadge)
      ? `${rawLeftPlain} · ${bareBadge}`
      : rawLeftPlain

  const leftStyled = buildFooterLeftStyledText(
    {
      endpoint: options.endpoint,
      mode: options.mode,
      permissionMode: options.permissionMode,
      bashMode: options.bashMode,
      coordinatorMode: options.coordinatorMode,
      gitBranch: options.gitBranch,
      worktreeName: options.worktreeName,
      backgroundBashCount: options.backgroundBashCount,
      mcpConnectedCount: options.mcpConnectedCount,
      mcpFailedCount: options.mcpFailedCount,
      untrustedWorkspace: options.untrustedWorkspace,
      contextMeter,
      reasoningEffort: options.reasoningEffort,
      persistentMode: options.persistentMode,
      goalBadge: options.goalBadge,
      rsiBadge: options.rsiBadge,
      todoSummary: options.todoSummary,
      usageBadge: effectiveUsageBadge
    },
    options.theme
  )

  const responsive = computeResponsiveFooterLayout({
    columns: options.columns,
    rows: options.rows,
    leftText: leftPlain,
    rightText: options.rightText
  })

  return {
    ...(contextMeter ? { contextMeter } : {}),
    ...(provenanceBadge ? { provenanceBadge } : {}),
    responsive,
    leftStyled,
    leftPlain,
    rightText: responsive.showRightHint ? responsive.rightText : ""
  }
}

/**
 * Resolve effective reduced-motion preference (`R2-32`) from explicit option or
 * `PSIONIC_REDUCED_MOTION` / `REDUCED_MOTION` / `REDUCE_MOTION` / `PREFERS_REDUCED_MOTION`.
 */
export function resolveEffectiveReducedMotion(
  explicit?: boolean | undefined,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (explicit !== undefined) return explicit
  for (const key of [
    "PSIONIC_REDUCED_MOTION",
    "REDUCED_MOTION",
    "REDUCE_MOTION",
    "PREFERS_REDUCED_MOTION"
  ]) {
    const val = (env[key] ?? "").trim().toLowerCase()
    if (val === "1" || val === "true" || val === "yes") {
      return true
    }
  }
  return false
}

export function resolveSessionColorBorderToken(
  color: SessionAccentColor | undefined,
  theme: PsionicThemeTokens
): string | undefined {
  switch (color) {
    case "cyan":
      return theme.syntax.type
    case "violet":
      return theme.syntax.fn
    case "emerald":
      return theme.feedback.success
    case "amber":
      return theme.feedback.warning
    case "rose":
      return theme.feedback.error
    case "blue":
      return theme.text.accent
    case "default":
    case undefined:
      return undefined
  }
}

export function applyLiveScreenModeToRenderer(
  renderer: {
    screenMode?: "main-screen" | "alternate-screen" | "split-footer"
    footerHeight?: number
    externalOutputMode?: string
  },
  nextScreenMode: "alternate-screen" | "split-footer"
): boolean {
  try {
    if (nextScreenMode === "split-footer") {
      renderer.footerHeight = DEFAULT_SPLIT_FOOTER_HEIGHT
      renderer.externalOutputMode = "capture-stdout"
    } else if (renderer.externalOutputMode === "capture-stdout") {
      renderer.externalOutputMode = "passthrough"
    }
    renderer.screenMode = nextScreenMode
    return true
  } catch {
    return false
  }
}

export function resolveLiveThemePreset(
  nextName: ThemePreferenceName,
  env: Readonly<Record<string, string | undefined>> = process.env,
  resolveOpts?: { readonly osColorScheme?: "dark" | "light" | undefined }
): ReturnType<typeof resolveThemePreset> {
  const detectOpts =
    resolveOpts?.osColorScheme !== undefined
      ? { osc11Response: resolveOpts.osColorScheme === "light" ? "#ffffff" : "#000000" }
      : undefined
  return resolveThemePreset(nextName, env, detectOpts)
}

export function buildAgentAutocompleteOptions(
  customProfiles: ReadonlyArray<Pick<CustomAgentProfile, "name" | "description">> = []
): ReadonlyArray<AgentAutocompleteOption> {
  const byName = new Map<string, AgentAutocompleteOption>()
  for (const builtin of BUILTIN_SUBAGENT_PROFILES) {
    byName.set(builtin.name.toLowerCase(), {
      name: builtin.name,
      description: builtin.description
    })
  }
  for (const typeName of BUILTIN_SUBAGENT_TYPES) {
    if (!byName.has(typeName.toLowerCase())) {
      byName.set(typeName.toLowerCase(), {
        name: typeName,
        description: `Built-in '${typeName}' specialist subagent`
      })
    }
  }
  for (const profile of customProfiles) {
    byName.set(profile.name.toLowerCase(), {
      name: profile.name,
      description: profile.description
    })
  }
  return [...byName.values()]
}

export interface WelcomeHeaderHandle {
  readonly node: BoxRenderable
  readonly subtitleText?: TextRenderable | undefined
  readonly cardModelText?: TextRenderable | undefined
  readonly cardEndpointText?: TextRenderable | undefined
}

export function buildWelcomeHeaderRenderable(options: {
  readonly renderer: CliRenderer
  readonly theme: PsionicThemeTokens
  readonly cwd: string
  readonly displayCwd: string
  readonly bare?: boolean | undefined
  readonly turnCounter: number
  readonly endpoint?: ChatEndpoint | undefined
  readonly activeEffort: ReasoningEffortProfile
  readonly gitBranch?: string | undefined
  readonly invalidSettingsCount: number
  readonly untrustedWorkspaceWarning?: string | undefined
  readonly failedMcpServers: number
  readonly recentSessions?: ReadonlyArray<import("../chat/transcript.ts").SavedSessionSummary> | undefined
}): WelcomeHeaderHandle {
  const { renderer, theme } = options
  const cols = typeof renderer.width === "number" && renderer.width > 0 ? renderer.width : 100
  if (!options.bare && cols >= 60) {
    const recent = options.recentSessions ?? listSavedSessions({ cwd: options.cwd, limit: 3 })
    const notices = buildStartupStatusNotices({
      cwd: options.cwd,
      homeDir: os.homedir(),
      invalidSettingsCount: options.invalidSettingsCount,
      untrustedWorkspaceWarning: options.untrustedWorkspaceWarning,
      failedMcpServers: options.failedMcpServers
    })
    const cardBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column"
    })
    const renderedCard = renderWelcomeCard(
      renderer,
      cardBox,
      theme,
      {
        version: PSIONIC_CODE_VERSION,
        modelName: options.endpoint ? formatModelDisplayName(options.endpoint) : "Connecting…",
        endpointUrl: options.endpoint
          ? formatEndpointBackend(options.endpoint)
          : process.platform === "linux"
            ? "Local CUDA"
            : process.platform === "win32"
              ? "Local GPU"
              : "Local Metal",
        cwd: options.cwd,
        homeDir: os.homedir(),
        gitBranch: options.gitBranch,
        recentSessions: recent,
        statusNotices: notices
      },
      cols
    )
    return {
      node: cardBox,
      cardModelText: renderedCard.modelText
    }
  }

  const welcomeRow = new BoxRenderable(renderer, {
    id: `psionic-welcome-${options.turnCounter}`,
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingLeft: 1,
    paddingRight: 1,
    marginBottom: 1
  })
  const emblemBox = new BoxRenderable(renderer, {
    width: 7,
    flexShrink: 0,
    flexDirection: "column"
  })
  for (const line of PSIONIC_EMBLEM_LINES) {
    emblemBox.add(
      new TextRenderable(renderer, {
        content: line,
        fg: theme.text.accent,
        width: 7,
        height: 1
      })
    )
  }
  const metaBox = new BoxRenderable(renderer, {
    flexGrow: 1,
    flexDirection: "column"
  })
  metaBox.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)(PSIONIC_CODE_NAME))} ${fg(theme.text.muted)(`v${PSIONIC_CODE_VERSION}`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  const subtitle = new TextRenderable(renderer, {
    content: options.endpoint
      ? t`${bold(fg(theme.text.secondary)(formatModelDisplayName(options.endpoint)))} ${fg(theme.text.muted)(`· ${formatEndpointBackend(options.endpoint)}`)}`
      : t`${fg(theme.text.muted)("Connecting…")}`,
    width: "100%",
    height: 1,
    truncate: true
  })
  metaBox.add(subtitle)
  metaBox.add(
    new TextRenderable(renderer, {
      content: options.displayCwd,
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  welcomeRow.add(emblemBox)
  welcomeRow.add(metaBox)
  return { node: welcomeRow, subtitleText: subtitle }
}

export interface ChromeControllerDeps {
  readonly renderer: CliRenderer
  readonly shell: BoxRenderable
  readonly inputBox: BoxRenderable
  readonly input: TextareaRenderable
  readonly promptGlyph: TextRenderable
  readonly activityText: TextRenderable
  readonly footerBar: BoxRenderable
  readonly footerLeftText: TextRenderable
  readonly footerRightText: TextRenderable
  readonly footerWalletText?: TextRenderable | undefined
  readonly footerEarnText?: TextRenderable | undefined
  readonly statusLineBox: BoxRenderable
  readonly agentPanelBox: BoxRenderable
  readonly toastSlotBox: BoxRenderable
  readonly terminalColorDepth: ReturnType<typeof import("./theme.ts").detectTerminalColorDepth>
  readonly mcpManager: McpManager
  readonly workspaceTrustEnabled: boolean
  readonly isClosing: () => boolean
  readonly isTurnActive: () => boolean
  readonly hasPendingApproval: () => boolean
  readonly getSession: () => TuiSessionController | undefined
  readonly getActiveMode: () => ExecutionMode
  readonly getActiveEffort: () => ReasoningEffortProfile
  readonly getActiveComposerMode: () => ComposerMode
  readonly getGitBranch: () => string | undefined
  readonly getTBenchFooterBadge: () => string | undefined
  readonly isWorkspaceTrusted: () => boolean
  readonly getReducedMotion: () => boolean
  readonly getActiveTurnStreamTokens: () => number
  readonly getViewingSubagentId: () => string | undefined
  readonly getPanelSelectedIndex: () => number | undefined
  readonly setPanelSelectedIndex: (idx: number | undefined) => void
  readonly clearViewingSubagent: () => void
  readonly onSelectSubagentFromPanel: (id: string | undefined, selectedIndex?: number) => void
  readonly getTheme: () => PsionicThemeTokens
  readonly getThemeName: () => ThemePresetName
  readonly setThemeState: (
    pref: ThemePreferenceName,
    name: ThemePresetName,
    tokens: PsionicThemeTokens
  ) => void
  readonly onThemeApplied: () => void
  readonly getWelcomeRefs: () => {
    readonly subtitleText?: TextRenderable | undefined
    readonly cardModelText?: TextRenderable | undefined
    readonly cardEndpointText?: TextRenderable | undefined
  }
}

export interface ChromeController {
  readonly toastQueue: ToastQueueController
  readonly stalledRetryTracker: StalledRetryTracker
  readonly pushToast: (toast: ToastInput) => string
  readonly renderToastSlot: (snapshot: ToastQueueSnapshot) => void
  readonly renderSpinnerFrame: () => void
  readonly startSpinner: (verb: string, showInterrupt?: boolean) => void
  readonly updateSpinnerVerb: (verb: string) => void
  readonly stopSpinner: (notice?: string, color?: string) => void
  readonly isSpinnerRunning: () => boolean
  readonly getVisibleSubagents: () => ReadonlyArray<SubagentRecordView>
  readonly getFooterRightText: () => string
  readonly setWalletBalanceText: (badgeText: string) => void
  readonly setEarnBadgeText: (badgeText: string) => void
  readonly refreshAgentPanel: () => void
  readonly updateChrome: (endpoint?: ChatEndpoint) => void
  readonly applyThemeTokensLive: (
    nextName: ThemePreferenceName,
    resolveOpts?: { readonly osColorScheme?: "dark" | "light" | undefined }
  ) => void
  readonly configureStatusLine: (rawConfig: unknown, cwd: string, trusted: boolean) => void
  readonly dispose: () => void
}

export interface SpinnerRowSegment {
  readonly text: string
  readonly color: string
  readonly bold?: boolean | undefined
}

export function buildSpinnerRowSegments(input: {
  readonly frameIndex: number
  readonly verb: string
  readonly elapsed: string
  readonly streamTokens: number
  readonly stallLabel?: string | undefined
  readonly showInterrupt: boolean
  readonly monochrome: boolean
  readonly theme: PsionicThemeTokens
}): ReadonlyArray<SpinnerRowSegment> {
  const baseSegments = renderPsionicInlineSegments(input.frameIndex, input.verb, "", {
    monochrome: input.monochrome,
    accentColor: input.theme.text.accent,
    mutedColor: input.theme.text.muted
  })
  const muted = input.theme.text.muted
  const tokenPart =
    input.streamTokens > 0 ? ` · ↓ ${formatCompactTokenCount(input.streamTokens)} tok` : ""
  const interruptPart = input.showInterrupt ? " · esc to interrupt" : ""

  const hintSegments: Array<SpinnerRowSegment> = [
    { text: ` (${input.elapsed}${tokenPart}`, color: muted }
  ]
  if (input.stallLabel && input.stallLabel.length > 0) {
    const subtleAmber = input.monochrome ? muted : resolveFaintYellowColor(input.theme)
    hintSegments.push({ text: " · ", color: muted })
    hintSegments.push({ text: input.stallLabel, color: subtleAmber })
  }
  hintSegments.push({ text: `${interruptPart})`, color: muted })

  return [...baseSegments, ...hintSegments]
}

export function createChromeController(deps: ChromeControllerDeps): ChromeController {
  const { renderer } = deps
  const toastQueue = new ToastQueueController()
  const stalledRetryTracker = new StalledRetryTracker()
  const subagentFadeTracker = new SubagentFadeTracker()
  let statusLineController: StatusLineController | undefined
  let spinnerTimer: ReturnType<typeof setInterval> | undefined
  let spinnerFrameIndex = 0
  let spinnerVerb = ""
  let spinnerStartedAt: number | undefined
  let spinnerShowInterrupt = false
  let panelTickTimer: ReturnType<typeof setInterval> | undefined
  let panelTickIntervalMs = 0

  const renderToastSlot = (snapshot: ToastQueueSnapshot): void => {
    if (deps.isClosing()) return
    const theme = deps.getTheme()
    for (const child of [...deps.toastSlotBox.getChildren()]) {
      deps.toastSlotBox.remove(child)
    }
    if (!snapshot.active) {
      deps.toastSlotBox.visible = false
      deps.toastSlotBox.height = 0
    } else {
      deps.toastSlotBox.visible = true
      deps.toastSlotBox.height = 1
      deps.toastSlotBox.add(
        createToastRenderable(renderer, theme, snapshot.active, snapshot.queued.length)
      )
    }
    renderer.requestRender()
  }
  const unsubscribeToasts = toastQueue.subscribe(renderToastSlot)

  const pushToast = (toast: ToastInput): string => toastQueue.push(toast).id

  const renderSpinnerFrame = (): void => {
    if (deps.isClosing() || deps.hasPendingApproval() || spinnerStartedAt === undefined) return
    const theme = deps.getTheme()
    const now = Date.now()
    const elapsed = formatDurationHuman(now - spinnerStartedAt)
    const stallState = stalledRetryTracker.evaluate(now)
    const activeSession = deps.getSession()
    const activeGoal = activeSession?.getGoalStore().getGoal()
    const isVerifyingGoal = activeGoal?.status === "pending_verification"
    const hasActiveWork = Boolean(
      isVerifyingGoal ||
        activeSession?.getSubagentRegistry().hasRunning() ||
        activeSession?.getTaskRuntime().hasForegroundTask()
    )
    const isRetryCountdown = stallState.retryCountdownLabel !== undefined
    const effectiveStallLabel =
      !isRetryCountdown && hasActiveWork ? undefined : stallState.stalledLabel
    const displayVerb =
      stallState.retryCountdownLabel ??
      (isVerifyingGoal ? (formatGoalActivityVerb(activeGoal) ?? spinnerVerb) : spinnerVerb)
    const segments = buildSpinnerRowSegments({
      frameIndex: spinnerFrameIndex,
      verb: displayVerb,
      elapsed,
      streamTokens: deps.getActiveTurnStreamTokens(),
      stallLabel: effectiveStallLabel,
      showInterrupt: spinnerShowInterrupt,
      monochrome: deps.getThemeName() === "none",
      theme
    })
    deps.activityText.content = new StyledText(
      segments.map((seg) => (seg.bold ? bold(fg(seg.color)(seg.text)) : fg(seg.color)(seg.text)))
    )
    renderer.requestRender()
  }

  const startSpinner = (verb: string, showInterrupt = true): void => {
    if (deps.hasPendingApproval()) return
    spinnerVerb = verb
    spinnerShowInterrupt = showInterrupt
    if (spinnerStartedAt === undefined) {
      spinnerStartedAt = Date.now()
      spinnerFrameIndex = 0
    }
    if (!spinnerTimer) {
      const reduced = deps.getReducedMotion()
      const tickMs = reduced ? 1_000 : SPINNER_INTERVAL_MS
      spinnerTimer = setInterval(() => {
        if (!deps.getReducedMotion()) {
          spinnerFrameIndex += 1
        }
        renderSpinnerFrame()
      }, tickMs)
    }
    renderSpinnerFrame()
  }

  const updateSpinnerVerb = (verb: string): void => {
    if (deps.hasPendingApproval()) return
    spinnerVerb = verb
    if (spinnerStartedAt === undefined) {
      startSpinner(verb, true)
      return
    }
    renderSpinnerFrame()
  }

  const stopSpinner = (notice?: string, color?: string): void => {
    if (spinnerTimer) {
      clearInterval(spinnerTimer)
      spinnerTimer = undefined
    }
    spinnerStartedAt = undefined
    spinnerVerb = ""
    spinnerShowInterrupt = false
    const effectiveColor = color ?? deps.getTheme().text.muted
    if (notice && notice.length > 0) {
      deps.activityText.content = t`${fg(effectiveColor)(notice)}`
    } else {
      deps.activityText.content = ""
    }
    renderer.requestRender()
  }

  const getVisibleSubagents = () => deps.getSession()?.getSubagentRegistry().listVisible() ?? []

  const getFooterRightText = (): string =>
    formatFooterRight(deps.isTurnActive(), {
      hasSubagents: getVisibleSubagents().length > 0,
      panelSelected: deps.getPanelSelectedIndex() !== undefined,
      viewingSubagent: deps.getViewingSubagentId() !== undefined
    })

  const syncPanelTickTimer = (hasFading: boolean = false): void => {
    const running = deps.getSession()?.getSubagentRegistry().hasRunning() ?? false
    const desiredIntervalMs = hasFading ? SUBAGENT_FADE_TICK_MS : running ? 1000 : 0
    if (desiredIntervalMs > 0 && !deps.isClosing()) {
      if (panelTickTimer && panelTickIntervalMs === desiredIntervalMs) return
      if (panelTickTimer) {
        clearInterval(panelTickTimer)
        panelTickTimer = undefined
      }
      panelTickIntervalMs = desiredIntervalMs
      panelTickTimer = setInterval(() => {
        if (deps.isClosing()) return
        refreshAgentPanel()
      }, desiredIntervalMs)
    } else if (panelTickTimer) {
      clearInterval(panelTickTimer)
      panelTickTimer = undefined
      panelTickIntervalMs = 0
    }
  }

  const refreshAgentPanel = (): void => {
    if (deps.isClosing()) return
    const theme = deps.getTheme()
    const session = deps.getSession()
    let records = getVisibleSubagents()
    let selectedIndex = deps.getPanelSelectedIndex()
    let fadeState = subagentFadeTracker.evaluate(records, {
      viewingSubagentId: deps.getViewingSubagentId(),
      selectedIndex
    })

    if (fadeState.expiredIds.length > 0) {
      const selectedRecordId =
        selectedIndex !== undefined && selectedIndex >= 1
          ? records[selectedIndex - 1]?.id
          : undefined
      const wasInPanel = selectedIndex !== undefined
      const registry = session?.getSubagentRegistry()
      if (registry) {
        for (const expiredId of fadeState.expiredIds) {
          const rec = registry.get(expiredId)
          if (rec && rec.status !== "running") {
            rec.dismissed = true
          }
        }
      }
      records = getVisibleSubagents()
      if (records.length === 0) {
        selectedIndex = undefined
        deps.setPanelSelectedIndex(undefined)
        if (wasInPanel) deps.input.focus()
      } else if (selectedRecordId !== undefined) {
        const nextIdx = records.findIndex((r) => r.id === selectedRecordId)
        selectedIndex =
          nextIdx >= 0 ? nextIdx + 1 : Math.min(selectedIndex ?? 0, records.length)
        deps.setPanelSelectedIndex(selectedIndex)
      }
      fadeState = subagentFadeTracker.evaluate(records, {
        viewingSubagentId: deps.getViewingSubagentId(),
        selectedIndex
      })
    }

    if (records.length === 0) {
      selectedIndex = undefined
      deps.setPanelSelectedIndex(undefined)
      if (deps.getViewingSubagentId() !== undefined) {
        deps.clearViewingSubagent()
      }
    } else if (selectedIndex !== undefined && selectedIndex > records.length) {
      selectedIndex = records.length
      deps.setPanelSelectedIndex(selectedIndex)
    }

    const terminalCols =
      typeof renderer.width === "number" && renderer.width > 20 ? renderer.width : 100
    renderSubagentPanel(renderer, deps.agentPanelBox, theme, {
      records,
      selectedIndex,
      viewingSubagentId: deps.getViewingSubagentId(),
      opacities: fadeState.opacities,
      maxWidth: terminalCols - 2,
      onSelectMain: () => {
        deps.onSelectSubagentFromPanel(undefined, 0)
      },
      onSelectSubagent: (id) => {
        const idx = records.findIndex((r) => r.id === id)
        deps.onSelectSubagentFromPanel(id, idx >= 0 ? idx + 1 : undefined)
      }
    })
    deps.footerRightText.content = getFooterRightText()
    syncPanelTickTimer(fadeState.hasFading)
    renderer.requestRender()
  }

  const pushStatusLineSnapshot = (session: TuiSessionController, active: ChatEndpoint): void => {
    if (!statusLineController) return
    const statsNow = session.getStats()
    statusLineController.updateSnapshot(
      buildStatusLineSnapshot({
        sessionId: session.getSessionId(),
        sessionName: session.getSessionName(),
        modelId: active.model,
        provider: active.provider,
        cwd: session.getCwd(),
        permissionMode: session.getPermissionMode(),
        usedTokens: session.getEstimatedContextTokens(),
        totalTokens: session.getEffectiveContextWindowTokens(),
        totalInputTokens: statsNow.totalInputTokens,
        totalOutputTokens: statsNow.totalOutputTokens,
        cacheReadTokens: session.getCachedInputTokens(),
        gitBranch: deps.getGitBranch(),
        capabilityProvenance: session.getLastTurnCapabilityProvenance?.(),
        bareModelMode: session.isBareModelMode ? session.isBareModelMode() : false
      })
    )
  }

  const configureStatusLine = (rawConfig: unknown, cwd: string, trusted: boolean): void => {
    statusLineController?.dispose()
    statusLineController = undefined
    for (const child of [...deps.statusLineBox.getChildren()]) {
      deps.statusLineBox.remove(child)
    }
    deps.statusLineBox.visible = false
    deps.statusLineBox.height = 0
    if (!trusted) return
    const parsed = parseStatusLineConfig(rawConfig)
    if (!parsed) return
    statusLineController = new StatusLineController({
      config: parsed,
      cwd,
      trustedWorkspace: trusted,
      onUpdate: (slState) => {
        if (deps.isClosing()) return
        renderStatusLineSlot(renderer, deps.statusLineBox, deps.getTheme(), slState)
        renderer.requestRender()
      }
    })
    const session = deps.getSession()
    const epNow = session?.getEndpoint()
    if (session && epNow) {
      pushStatusLineSnapshot(session, epNow)
    }
  }

  const updateChrome = (endpoint?: ChatEndpoint): void => {
    if (deps.isClosing()) return
    const theme = deps.getTheme()
    const session = deps.getSession()
    const active = endpoint ?? session?.getEndpoint()
    const modeLabel = session?.getMode() ?? deps.getActiveMode()
    const cloudSignedIn = Boolean(session?.getCloudAuth())
    const todoCounts = session?.getTodoStore().getSummaryCounts()
    const todoSummary =
      todoCounts && todoCounts.total > 0
        ? `${todoCounts.completed}/${todoCounts.total} todos`
        : undefined
    const stats = session?.getStats()
    const usageBadge =
      stats && active
        ? formatFooterUsageMetrics({
            inputTokens: stats.totalInputTokens,
            outputTokens: stats.totalOutputTokens,
            cachedInputTokens: session?.getCachedInputTokens(),
            model: active.model,
            provider: active.provider
          })
        : undefined

    const mcpServers = deps.mcpManager.listServers()
    const mcpConnectedCount = mcpServers.filter((s) => s.status === "connected").length
    const mcpFailedCount = mcpServers.filter((s) => s.status === "error").length
    const backgroundBashCount =
      session?.getTaskRuntime().listTasks({ status: "running", kind: "local_bash" }).length ?? 0
    const worktreeRoot = session?.getWorktreeRoot()
    const worktreeName =
      worktreeRoot && path.resolve(worktreeRoot) !== path.resolve(process.cwd())
        ? path.basename(worktreeRoot)
        : undefined

    const cols = typeof renderer.width === "number" && renderer.width > 16 ? renderer.width : 100
    const rows = typeof renderer.height === "number" && renderer.height > 8 ? renderer.height : 30

    const bareModelMode = session?.isBareModelMode ? session.isBareModelMode() : false
    const walletPluginOn =
      !bareModelMode &&
      (session?.isPluginEnabled
        ? session.isPluginEnabled("psionic/oa-cloud-commerce") ||
          session.isPluginEnabled("psionic/oa-sovereign")
        : true)
    const earnPluginOn =
      !bareModelMode && (session?.isPluginEnabled ? session.isPluginEnabled("psionic/oa-earn") : true)

    const hud = buildHudFooterSnapshot({
      endpoint: active,
      mode: modeLabel,
      cloudSignedIn,
      permissionMode: bareModelMode ? undefined : session?.getPermissionMode(),
      bashMode: deps.getActiveComposerMode() === "bash",
      coordinatorMode: session?.isCoordinatorMode(),
      untrustedWorkspace: deps.workspaceTrustEnabled && !deps.isWorkspaceTrusted(),
      gitBranch: deps.getGitBranch(),
      worktreeName,
      backgroundBashCount,
      mcpConnectedCount,
      mcpFailedCount,
      estimatedContextTokens: session?.getEstimatedContextTokens(),
      contextWindowTokens: session?.getEffectiveContextWindowTokens(),
      reasoningEffort: session?.getReasoningEffort() ?? deps.getActiveEffort(),
      persistentMode: session?.isPersistentMode(),
      goalBadge: formatGoalFooterBadge(session?.getGoalStore().getGoal()),
      rsiBadge: formatRsiFooterBadge(session?.getRsiStore().getLoop()),
      tbenchBadge: deps.getTBenchFooterBadge(),
      todoSummary,
      usageBadge,
      bareModelMode,
      capabilityProvenance: session?.getLastTurnCapabilityProvenance?.(),
      rightText: getFooterRightText(),
      columns: cols,
      rows,
      theme
    })

    deps.footerBar.flexDirection = hud.responsive.flexDirection
    deps.footerBar.height = hud.responsive.height
    deps.footerLeftText.content = hud.leftStyled
    deps.footerRightText.content = hud.rightText
    if (deps.footerWalletText) {
      const nextWalletContent = walletPluginOn ? lastWalletBadgeText : ""
      deps.footerWalletText.content = nextWalletContent
      deps.footerWalletText.visible = nextWalletContent.length > 0
    }
    if (deps.footerEarnText) {
      const nextEarnContent = earnPluginOn ? lastEarnBadgeText : ""
      deps.footerEarnText.content = nextEarnContent
      deps.footerEarnText.visible = nextEarnContent.length > 0
    }
    if (deps.getActiveComposerMode() !== "bash") {
      deps.input.placeholder = bareModelMode
        ? "Ask anything or /plugins"
        : 'Try "explain this codebase" or /help'
    }

    if (deps.getActiveComposerMode() !== "bash") {
      const busy = deps.isTurnActive()
      const sessionBorder = resolveSessionColorBorderToken(session?.getSessionColor(), theme)
      deps.promptGlyph.fg = busy ? theme.text.subtle : (sessionBorder ?? theme.text.primary)
      deps.inputBox.borderColor = sessionBorder ?? (busy ? theme.border.subtle : theme.border.prompt)
    }

    if (session && active) {
      pushStatusLineSnapshot(session, active)
    }

    const welcomeRefs = deps.getWelcomeRefs()
    if (welcomeRefs.subtitleText) {
      welcomeRefs.subtitleText.content = active
        ? t`${bold(fg(theme.text.secondary)(formatModelDisplayName(active)))} ${fg(theme.text.muted)(`· ${formatEndpointBackend(active)}`)}`
        : t`${fg(theme.text.muted)("Connecting…")}`
    }
    if (welcomeRefs.cardModelText) {
      welcomeRefs.cardModelText.content = active
        ? t`${bold(fg(theme.text.accent)(formatModelDisplayName(active)))}${fg(theme.text.muted)(` · ${formatEndpointBackend(active)}`)}`
        : t`${bold(fg(theme.text.accent)("Connecting…"))}`
    }
    renderer.requestRender()
  }

  const applyThemeTokensLive = (
    nextName: ThemePreferenceName,
    resolveOpts?: { readonly osColorScheme?: "dark" | "light" | undefined }
  ): void => {
    const nextResolved = resolveLiveThemePreset(nextName, process.env, resolveOpts)
    const nextTokens = clampThemeToColorDepth(nextResolved.tokens, deps.terminalColorDepth)
    deps.setThemeState(nextName, nextResolved.name, nextTokens)
    const selColors = getThemeSelectionColors(nextTokens)
    deps.shell.backgroundColor = nextTokens.surface.ground
    deps.inputBox.backgroundColor = nextTokens.surface.input
    deps.input.textColor = nextTokens.text.primary
    deps.input.focusedTextColor = nextTokens.text.primary
    deps.input.placeholderColor = nextTokens.text.muted
    deps.input.backgroundColor = nextTokens.surface.input
    deps.input.focusedBackgroundColor = nextTokens.surface.input
    deps.input.selectionBg = selColors.selectionBg
    deps.input.selectionFg = selColors.selectionFg
    deps.footerLeftText.fg = nextTokens.text.muted
    deps.footerRightText.fg = nextTokens.text.muted
    if (deps.footerWalletText) {
      deps.footerWalletText.fg = nextTokens.text.accent
    }
    if (deps.footerEarnText) {
      deps.footerEarnText.fg = nextTokens.text.accent
    }
    renderToastSlot(toastQueue.getSnapshot())
    deps.onThemeApplied()
    refreshAgentPanel()
    updateChrome()
    renderer.requestRender()
  }

  const dispose = (): void => {
    stalledRetryTracker.reset()
    unsubscribeToasts()
    toastQueue.dispose()
    stopSpinner()
    if (panelTickTimer) {
      clearInterval(panelTickTimer)
      panelTickTimer = undefined
    }
    statusLineController?.dispose()
    statusLineController = undefined
  }

  let lastWalletBadgeText = ""
  const setWalletBalanceText = (badgeText: string): void => {
    lastWalletBadgeText = badgeText
    if (deps.isClosing() || !deps.footerWalletText) return
    const session = deps.getSession()
    const bareModelMode = session?.isBareModelMode ? session.isBareModelMode() : false
    const walletPluginOn =
      !bareModelMode &&
      (session?.isPluginEnabled
        ? session.isPluginEnabled("psionic/oa-cloud-commerce") ||
          session.isPluginEnabled("psionic/oa-sovereign")
        : true)
    const effective = walletPluginOn ? badgeText : ""
    deps.footerWalletText.content = effective
    deps.footerWalletText.visible = effective.length > 0
    renderer.requestRender()
  }

  let lastEarnBadgeText = ""
  const setEarnBadgeText = (badgeText: string): void => {
    lastEarnBadgeText = badgeText
    if (deps.isClosing() || !deps.footerEarnText) return
    const session = deps.getSession()
    const bareModelMode = session?.isBareModelMode ? session.isBareModelMode() : false
    const earnPluginOn =
      !bareModelMode && (session?.isPluginEnabled ? session.isPluginEnabled("psionic/oa-earn") : true)
    const effective = earnPluginOn ? badgeText : ""
    deps.footerEarnText.content = effective
    deps.footerEarnText.visible = effective.length > 0
    renderer.requestRender()
  }

  return {
    toastQueue,
    stalledRetryTracker,
    pushToast,
    renderToastSlot,
    renderSpinnerFrame,
    startSpinner,
    updateSpinnerVerb,
    stopSpinner,
    isSpinnerRunning: () => spinnerTimer !== undefined,
    getVisibleSubagents,
    getFooterRightText,
    setWalletBalanceText,
    setEarnBadgeText,
    refreshAgentPanel,
    updateChrome,
    applyThemeTokensLive,
    configureStatusLine,
    dispose
  }
}

export interface TuiShellLayout {
  readonly shell: BoxRenderable
  readonly viewportBox: BoxRenderable
  readonly scrollBox: ScrollBoxRenderable
  readonly subagentScrollBox: ScrollBoxRenderable
  readonly resumePickerBox: BoxRenderable
  readonly overlayPickerBox: BoxRenderable
  readonly modalOverlayBox: BoxRenderable
  readonly stickyPromptBar: BoxRenderable
  readonly stickyPromptText: TextRenderable
  readonly jumpToBottomBar: BoxRenderable
  readonly jumpToBottomText: TextRenderable
  readonly toastSlotBox: BoxRenderable
  readonly transcriptViewportBox: BoxRenderable
  readonly activityText: TextRenderable
  readonly inputBox: BoxRenderable
  readonly promptGlyph: TextRenderable
  readonly input: TextareaRenderable
  readonly footerBar: BoxRenderable
  readonly footerLeftText: TextRenderable
  readonly footerRightText: TextRenderable
  readonly footerWalletText: TextRenderable
  readonly footerEarnText: TextRenderable
  readonly statusLineBox: BoxRenderable
  readonly agentPanelBox: BoxRenderable
  readonly autocompleteBox: BoxRenderable
  readonly queueBarBox: BoxRenderable
  readonly approvalPanelBox: BoxRenderable
  readonly todoStripBox: BoxRenderable
}

export function createTuiShellLayout(
  renderer: CliRenderer,
  theme: PsionicThemeTokens,
  activeMode: ExecutionMode,
  defaultPlaceholder: string
): TuiShellLayout {
  const shell = new BoxRenderable(renderer, { id: "psionic-shell", width: "100%", height: "100%", flexDirection: "column", backgroundColor: theme.surface.ground })
  const viewportBox = new BoxRenderable(renderer, { id: "psionic-viewport", flexGrow: 1, width: "100%", flexDirection: "column" })
  const disableBarFocus = (box: ScrollBoxRenderable): void => {
    ;(box.verticalScrollBar as unknown as { focusable: boolean }).focusable = false
    ;(box.horizontalScrollBar as unknown as { focusable: boolean }).focusable = false
  }
  const scrollBox = new ScrollBoxRenderable(renderer, { id: "psionic-transcript", flexGrow: 1, width: "100%", focusable: false, stickyScroll: true, stickyStart: "bottom", scrollY: true, flexDirection: "column", gap: 1, paddingTop: 1, paddingBottom: 1 })
  disableBarFocus(scrollBox)
  const subagentScrollBox = new ScrollBoxRenderable(renderer, { id: "psionic-subagent-transcript", flexGrow: 1, width: "100%", focusable: false, stickyScroll: true, stickyStart: "bottom", scrollY: true, flexDirection: "column", paddingTop: 1, paddingBottom: 1 })
  disableBarFocus(subagentScrollBox)
  const resumePickerBox = new BoxRenderable(renderer, { id: "psionic-resume-picker", flexGrow: 1, width: "100%", flexDirection: "column", paddingLeft: 1, paddingRight: 1 })
  const overlayPickerBox = new BoxRenderable(renderer, { id: "psionic-overlay-picker", flexGrow: 1, width: "100%", flexDirection: "column", paddingLeft: 1, paddingRight: 1 })
  const modalOverlayBox = new BoxRenderable(renderer, { id: "psionic-modal-overlay", flexGrow: 1, width: "100%", flexDirection: "column", paddingLeft: 1, paddingRight: 1 })
  const stickyPromptBar = new BoxRenderable(renderer, { id: "psionic-sticky-prompt", width: "100%", height: 0, visible: false, paddingLeft: 1, paddingRight: 1, backgroundColor: theme.surface.userMessage, flexDirection: "row", alignItems: "center" })
  const stickyPromptText = new TextRenderable(renderer, { id: "psionic-sticky-prompt-text", content: "", fg: theme.text.secondary, width: "100%", height: 1, truncate: true, selectable: false })
  stickyPromptBar.add(stickyPromptText)
  const jumpToBottomBar = new BoxRenderable(renderer, { id: "psionic-jump-bottom", width: "100%", height: 0, visible: false, paddingLeft: 1, paddingRight: 1, flexDirection: "row", justifyContent: "flex-end", alignItems: "center" })
  const jumpToBottomText = new TextRenderable(renderer, { id: "psionic-jump-bottom-text", content: "", fg: theme.text.accent, height: 1, selectable: false })
  jumpToBottomBar.add(jumpToBottomText)
  const toastSlotBox = new BoxRenderable(renderer, { id: "psionic-toast-slot", width: "100%", height: 0, visible: false, flexDirection: "column" })
  const transcriptViewportBox = new BoxRenderable(renderer, { id: "psionic-transcript-viewport", flexGrow: 1, width: "100%", flexDirection: "column" })
  transcriptViewportBox.add(stickyPromptBar)
  transcriptViewportBox.add(scrollBox)
  transcriptViewportBox.add(jumpToBottomBar)
  viewportBox.add(transcriptViewportBox)

  const spinnerRow = new BoxRenderable(renderer, { id: "psionic-spinner-row", width: "100%", height: 1, flexDirection: "row", paddingLeft: 1, paddingRight: 1 })
  const activityText = new TextRenderable(renderer, { id: "psionic-activity", content: "", fg: theme.text.muted, truncate: true, width: "100%", height: 1 })
  spinnerRow.add(activityText)

  const inputBox = new BoxRenderable(renderer, { id: "psionic-input-box", width: "100%", border: ["top", "bottom"], borderStyle: "single", borderColor: theme.border.prompt, backgroundColor: theme.surface.input, flexDirection: "row", alignItems: "flex-start", paddingLeft: 1, paddingRight: 1 })
  const promptGlyph = new TextRenderable(renderer, { id: "psionic-prompt-glyph", content: PSIONIC_GLYPHS.pointer, fg: theme.text.primary, width: 2, flexShrink: 0, height: 1, selectable: false })
  const selColors = getThemeSelectionColors(theme)
  const input = new TextareaRenderable(renderer, {
    id: "psionic-input", flexGrow: 1, minHeight: MIN_COMPOSER_LINES, maxHeight: MAX_COMPOSER_LINES,
    wrapMode: "word", scrollMargin: 1, placeholder: defaultPlaceholder, placeholderColor: theme.text.muted,
    textColor: theme.text.primary, focusedTextColor: theme.text.primary,
    backgroundColor: theme.surface.input, focusedBackgroundColor: theme.surface.input,
    selectionBg: selColors.selectionBg, selectionFg: selColors.selectionFg, keyBindings: [...COMPOSER_KEY_BINDINGS]
  })
  inputBox.add(promptGlyph)
  inputBox.add(input)

  const footerBar = new BoxRenderable(renderer, { id: "psionic-footer", width: "100%", height: 1, flexDirection: "row", justifyContent: "space-between", paddingLeft: 2, paddingRight: 2 })
  const footerLeftText = new TextRenderable(renderer, { id: "psionic-footer-left", content: formatFooterLeft({ mode: activeMode }), fg: theme.text.muted, truncate: true, flexShrink: 1, height: 1 })
  const footerRightGroup = new BoxRenderable(renderer, { id: "psionic-footer-right-group", flexDirection: "row", gap: 2, flexShrink: 0, height: 1 })
  const footerRightText = new TextRenderable(renderer, { id: "psionic-footer-right", content: formatFooterRight(false), fg: theme.text.muted, flexShrink: 0, height: 1 })
  const walletFeatureEnabled =
    typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__
  const earnFeatureEnabled =
    typeof __PSIONIC_FEATURE_EARN__ !== "undefined" && __PSIONIC_FEATURE_EARN__
  const footerWalletText = new TextRenderable(renderer, {
    id: "psionic-footer-wallet",
    content: "",
    visible: false,
    fg: theme.text.accent,
    flexShrink: 0,
    height: 1,
    selectable: false
  })
  const footerEarnText = new TextRenderable(renderer, {
    id: "psionic-footer-earn",
    content: "",
    visible: false,
    fg: theme.text.accent,
    flexShrink: 0,
    height: 1,
    selectable: false
  })
  footerRightGroup.add(footerRightText)
  if (walletFeatureEnabled) {
    footerRightGroup.add(footerWalletText)
  }
  if (earnFeatureEnabled) {
    footerRightGroup.add(footerEarnText)
  }
  footerBar.add(footerLeftText)
  footerBar.add(footerRightGroup)

  const statusLineBox = new BoxRenderable(renderer, { id: "psionic-status-line", width: "100%", flexDirection: "row", paddingLeft: 2, paddingRight: 2 })
  const agentPanelBox = new BoxRenderable(renderer, { id: "psionic-agent-panel", width: "100%", flexDirection: "column", paddingLeft: 1, paddingRight: 1 })
  const autocompleteBox = new BoxRenderable(renderer, { id: "psionic-autocomplete", width: "100%", flexDirection: "column", paddingLeft: 1, paddingRight: 1 })
  const queueBarBox = new BoxRenderable(renderer, { id: "psionic-prompt-queue", width: "100%", flexDirection: "column" })
  const approvalPanelBox = new BoxRenderable(renderer, { id: "psionic-approval-panel", width: "100%", flexDirection: "column" })
  const todoStripBox = new BoxRenderable(renderer, { id: "psionic-todo-strip", width: "100%", height: 0, visible: false, flexDirection: "column", paddingLeft: 2, paddingRight: 2 })
  const bottomDock = new BoxRenderable(renderer, { id: "psionic-dock", width: "100%", flexShrink: 0, flexDirection: "column" })
  for (const dockChild of [toastSlotBox, todoStripBox, spinnerRow, approvalPanelBox, queueBarBox, autocompleteBox, inputBox, footerBar, statusLineBox, agentPanelBox]) {
    bottomDock.add(dockChild)
  }
  shell.add(viewportBox)
  shell.add(bottomDock)
  renderer.root.add(shell)

  return {
    shell, viewportBox, scrollBox, subagentScrollBox, resumePickerBox, overlayPickerBox, modalOverlayBox,
    stickyPromptBar, stickyPromptText, jumpToBottomBar, jumpToBottomText, toastSlotBox, transcriptViewportBox,
    activityText, inputBox, promptGlyph, input, footerBar, footerLeftText, footerRightText, footerWalletText, footerEarnText,
    statusLineBox, agentPanelBox, autocompleteBox, queueBarBox, approvalPanelBox, todoStripBox
  }
}
