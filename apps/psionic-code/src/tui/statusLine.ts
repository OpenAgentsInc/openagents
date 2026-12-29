/**
 * Layer 7 — Custom Shell-Script `statusLine` HUD Runner (`R2-15`, `S1-44`).
 *
 * Executes user-configured `settings.statusLine.command` (debounced at 300ms by
 * default), piping a structured local-Psionic JSON session snapshot over stdin
 * (`model`, `workspace` [cwd, git_branch, worktree], `context_window`, local
 * `cost`/token/cache metrics, `mode`) and safely rendering a single ANSI-styled
 * HUD line.
 *
 * Safety & lifecycle guarantees:
 * - Trust-gated: project/local-scoped `statusLine` commands are blocked when
 *   `trustedWorkspace` is `false`.
 * - Bounded execution: hard `timeoutMs` (default 2,000ms) with `SIGTERM` →
 *   `SIGKILL` escalation and `16 KiB` stdout cap.
 * - Superseding abort: newer debounced runs cancel in-flight older runs so stale
 *   output never overwrites newer state.
 * - ANSI-safe single-line rendering: strips dangerous non-SGR control/OSC/CSI
 *   cursor sequences while preserving valid SGR color codes (`\x1b[...m`) and
 *   appending a reset (`\x1b[0m`) when styling is present.
 * - Clean `dispose()` tearing down timers and active child processes.
 */
import { spawn, type ChildProcess } from "node:child_process"
import {
  TextRenderable,
  fg,
  t,
  type BoxRenderable,
  type CliRenderer,
  type StyledText
} from "@opentui/core"
import {
  formatCapabilityProvenancePill,
  sanitizeCapabilityProvenanceList,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import type { ChatEndpoint, ExecutionMode } from "../chat/provider.ts"
import { resolveModelContextWindowTokens } from "../contracts/sessionView.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  defaultTuiVoiceRegistry,
  formatTuiVoiceIndicator,
  type TuiVoiceSessionState
} from "../modes/voiceCommands.ts"
import {
  PSIONIC_GLYPHS,
  buildFooterLeftStyledText,
  computeResponsiveFooterLayout,
  formatContextWindowMeter,
  formatDurationHuman,
  formatFooterLeft,
  type ContextWindowMeter,
  type ResponsiveFooterLayout
} from "./layout.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const DEFAULT_STATUS_LINE_DEBOUNCE_MS = 300
export const DEFAULT_STATUS_LINE_TIMEOUT_MS = 2_000
export const MAX_STATUS_LINE_STDOUT_BYTES = 16 * 1024

export interface StatusLineConfig {
  readonly enabled: boolean
  readonly command: string
  readonly debounceMs: number
  readonly timeoutMs: number
  readonly padding: number
  readonly source?: "user" | "project" | "local" | "managed" | undefined
}

export interface StatusLineSessionSnapshot {
  readonly version: string
  readonly session_id?: string | undefined
  readonly session_name?: string | undefined
  readonly model: {
    readonly id: string
    readonly display_name?: string | undefined
    readonly provider?: string | undefined
  }
  readonly workspace: {
    readonly current_dir: string
    readonly project_dir?: string | undefined
    readonly git_branch?: string | undefined
    readonly worktree?:
      | {
          readonly name?: string | undefined
          readonly branch?: string | undefined
          readonly path?: string | undefined
        }
      | undefined
  }
  readonly context_window: {
    readonly used_tokens: number
    readonly total_tokens: number
    readonly used_percentage: number
    readonly remaining_percentage: number
    readonly until_autocompact_tokens?: number | undefined
  }
  /** Local Psionic token/cache/duration/LOC telemetry (no cloud USD billing). */
  readonly cost: {
    readonly total_input_tokens: number
    readonly total_output_tokens: number
    readonly cache_read_tokens?: number | undefined
    readonly cache_hit_percent?: number | undefined
    readonly total_duration_ms?: number | undefined
    readonly lines_added?: number | undefined
    readonly lines_removed?: number | undefined
  }
  readonly mode: {
    readonly permission_mode: string
    readonly execution_mode: "local"
    readonly streaming?: boolean | undefined
    readonly bare_model?: boolean | undefined
  }
  readonly capability_provenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
  readonly provenance_pills?: ReadonlyArray<string> | undefined
  readonly voice?:
    | {
        readonly active: boolean
        readonly mode: TuiVoiceSessionState["mode"]
        readonly indicator: string
      }
    | undefined
  readonly zeratul?:
    | {
        readonly backend: string
        readonly profile: string
        readonly ga_cost_usd: number
        readonly budget_band: string
      }
    | undefined
}

export interface BuildStatusLineSnapshotInput {
  readonly sessionId?: string | undefined
  readonly sessionName?: string | undefined
  readonly modelId: string
  readonly modelDisplayName?: string | undefined
  readonly provider?: string | undefined
  readonly cwd: string
  readonly projectDir?: string | undefined
  readonly gitBranch?: string | undefined
  readonly worktree?:
    | {
        readonly name?: string | undefined
        readonly branch?: string | undefined
        readonly path?: string | undefined
      }
    | undefined
  readonly usedTokens: number
  readonly totalTokens: number
  readonly untilAutocompactTokens?: number | undefined
  readonly totalInputTokens?: number | undefined
  readonly totalOutputTokens?: number | undefined
  readonly cacheReadTokens?: number | undefined
  readonly cacheHitPercent?: number | undefined
  readonly totalDurationMs?: number | undefined
  readonly linesAdded?: number | undefined
  readonly linesRemoved?: number | undefined
  readonly permissionMode?: string | undefined
  readonly streaming?: boolean | undefined
  readonly bareModelMode?: boolean | undefined
  readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
  readonly voiceState?:
    | Pick<TuiVoiceSessionState, "active" | "muted" | "speaking" | "mode">
    | undefined
  readonly zeratul?:
    | {
        readonly backend: string
        readonly profile: string
        readonly gaCostUsd: number
        readonly budgetBand: string
      }
    | undefined
}

export type StatusLineRunStatus =
  | "idle"
  | "running"
  | "ok"
  | "error"
  | "timeout"
  | "aborted"
  | "blocked-untrusted"
  | "disabled"

export interface StatusLineState {
  readonly status: StatusLineRunStatus
  readonly line: string
  readonly plainText: string
  readonly visibleWidth: number
  readonly updatedAtMs?: number | undefined
  readonly durationMs?: number | undefined
  readonly exitCode?: number | null | undefined
  readonly error?: string | undefined
}

export interface StatusLineExecResult {
  readonly stdout: string
  readonly stderr?: string | undefined
  readonly exitCode: number | null
  readonly timedOut?: boolean | undefined
  readonly aborted?: boolean | undefined
}

export type StatusLineCommandExecutor = (options: {
  readonly command: string
  readonly stdinJson: string
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly timeoutMs: number
  readonly signal: AbortSignal
}) => Promise<StatusLineExecResult>

export interface StatusLineControllerOptions {
  readonly config: StatusLineConfig | undefined
  readonly cwd?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly trustedWorkspace?: boolean | undefined
  readonly maxWidth?: number | undefined
  readonly execCommand?: StatusLineCommandExecutor | undefined
  readonly now?: (() => number) | undefined
  readonly onUpdate?: ((state: StatusLineState) => void) | undefined
}

/**
 * Parse a `settings.statusLine` value (either a command string or structured object)
 * into a normalized `StatusLineConfig`.
 */
export function parseStatusLineConfig(
  raw: unknown,
  source?: StatusLineConfig["source"]
): StatusLineConfig | undefined {
  if (typeof raw === "string") {
    const command = raw.trim()
    if (command.length === 0) return undefined
    return {
      enabled: true,
      command,
      debounceMs: DEFAULT_STATUS_LINE_DEBOUNCE_MS,
      timeoutMs: DEFAULT_STATUS_LINE_TIMEOUT_MS,
      padding: 0,
      ...(source ? { source } : {})
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined
  }
  const obj = raw as Record<string, unknown>
  const command = typeof obj["command"] === "string" ? obj["command"].trim() : ""
  if (command.length === 0) return undefined
  const enabled = obj["enabled"] !== false
  const rawDebounce =
    typeof obj["debounceMs"] === "number" && Number.isFinite(obj["debounceMs"])
      ? Math.max(0, Math.min(10_000, Math.floor(obj["debounceMs"])))
      : DEFAULT_STATUS_LINE_DEBOUNCE_MS
  const rawTimeout =
    typeof obj["timeoutMs"] === "number" && Number.isFinite(obj["timeoutMs"])
      ? Math.max(100, Math.min(30_000, Math.floor(obj["timeoutMs"])))
      : DEFAULT_STATUS_LINE_TIMEOUT_MS
  const rawPadding =
    typeof obj["padding"] === "number" && Number.isFinite(obj["padding"])
      ? Math.max(0, Math.min(8, Math.floor(obj["padding"])))
      : 0

  return {
    enabled,
    command,
    debounceMs: rawDebounce,
    timeoutMs: rawTimeout,
    padding: rawPadding,
    ...(source ? { source } : {})
  }
}

/**
 * Build a deterministic, JSON-serializable `StatusLineSessionSnapshot` for stdin.
 */
export function buildStatusLineSnapshot(
  input: BuildStatusLineSnapshotInput
): StatusLineSessionSnapshot {
  const totalTokens = Math.max(1, Math.round(input.totalTokens))
  const usedTokens = Math.max(0, Math.round(input.usedTokens))
  const usedPct = Math.round((Math.min(usedTokens, totalTokens) / totalTokens) * 1000) / 10
  const remainingPct = Math.max(0, Math.round((100 - usedPct) * 10) / 10)

  return {
    version: PSIONIC_CODE_VERSION,
    ...(input.sessionId ? { session_id: input.sessionId } : {}),
    ...(input.sessionName ? { session_name: input.sessionName } : {}),
    model: {
      id: input.modelId,
      ...(input.modelDisplayName ? { display_name: input.modelDisplayName } : {}),
      ...(input.provider ? { provider: input.provider } : {})
    },
    workspace: {
      current_dir: input.cwd,
      ...(input.projectDir ? { project_dir: input.projectDir } : {}),
      ...(input.gitBranch ? { git_branch: input.gitBranch } : {}),
      ...(input.worktree ? { worktree: input.worktree } : {})
    },
    context_window: {
      used_tokens: usedTokens,
      total_tokens: totalTokens,
      used_percentage: usedPct,
      remaining_percentage: remainingPct,
      ...(input.untilAutocompactTokens !== undefined
        ? { until_autocompact_tokens: Math.max(0, Math.round(input.untilAutocompactTokens)) }
        : {})
    },
    cost: {
      total_input_tokens: Math.max(0, Math.round(input.totalInputTokens ?? 0)),
      total_output_tokens: Math.max(0, Math.round(input.totalOutputTokens ?? 0)),
      ...(input.cacheReadTokens !== undefined
        ? { cache_read_tokens: Math.max(0, Math.round(input.cacheReadTokens)) }
        : {}),
      ...(input.cacheHitPercent !== undefined
        ? { cache_hit_percent: Math.round(input.cacheHitPercent * 10) / 10 }
        : {}),
      ...(input.totalDurationMs !== undefined
        ? { total_duration_ms: Math.max(0, Math.round(input.totalDurationMs)) }
        : {}),
      ...(input.linesAdded !== undefined
        ? { lines_added: Math.max(0, Math.round(input.linesAdded)) }
        : {}),
      ...(input.linesRemoved !== undefined
        ? { lines_removed: Math.max(0, Math.round(input.linesRemoved)) }
        : {})
    },
    mode: {
      permission_mode: input.permissionMode ?? "default",
      execution_mode: "local",
      ...(input.streaming !== undefined ? { streaming: input.streaming } : {}),
      ...(input.bareModelMode !== undefined ? { bare_model: input.bareModelMode } : {})
    },
    ...(input.zeratul
      ? {
          zeratul: {
            backend: input.zeratul.backend,
            profile: input.zeratul.profile,
            ga_cost_usd: Number(Math.max(0, input.zeratul.gaCostUsd).toFixed(6)),
            budget_band: input.zeratul.budgetBand
          }
        }
      : {}),
    ...(() => {
      const safeProvenance = sanitizeCapabilityProvenanceList(input.capabilityProvenance)
      if (!safeProvenance || safeProvenance.length === 0) return {}
      return {
        capability_provenance: safeProvenance.map((safe) => ({
          kind: safe.kind,
          pillLabel: formatCapabilityProvenancePill(safe),
          ...(safe.pluginId ? { pluginId: safe.pluginId } : {}),
          ...(safe.capabilityId ? { capabilityId: safe.capabilityId } : {}),
          ...(safe.shortDigest ? { shortDigest: safe.shortDigest } : {}),
          ...(safe.usdMicros !== undefined ? { usdMicros: safe.usdMicros } : {})
        })),
        provenance_pills: safeProvenance.map((safe) => formatCapabilityProvenancePill(safe))
      }
    })(),
    ...(() => {
      const resolvedVoice =
        input.voiceState ??
        (input.sessionId
          ? defaultTuiVoiceRegistry.getState(input.sessionId)
          : defaultTuiVoiceRegistry.getActiveState())
      if (!resolvedVoice?.active) return {}
      return {
        voice: {
          active: true,
          mode: resolvedVoice.mode,
          indicator: formatTuiVoiceIndicator(resolvedVoice)
        }
      }
    })()
  }
}

// Match OSC, DCS/APC/PM/SOS, CSI (both SGR and non-SGR), and 2-byte ESC sequences
const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const DCS_ST_RE = /\x1b[PX^_][\s\S]*?\x1b\\/g
const NON_SGR_CSI_RE = /\x1b\[[0-9;?]*[A-LN-Za-ln-z~@`]/g
const SGR_TOKEN_RE = /\x1b\[[0-9;]*m/g
const OTHER_ESC_RE = /\x1b(?!\[[0-9;]*m).?/g
const C0_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g

/**
 * Strip all SGR ANSI sequences leaving visible plain text.
 */
export function stripStatusLineAnsi(text: string): string {
  return text
    .replace(OSC_RE, "")
    .replace(DCS_ST_RE, "")
    .replace(NON_SGR_CSI_RE, "")
    .replace(SGR_TOKEN_RE, "")
    .replace(OTHER_ESC_RE, "")
    .replace(C0_CONTROL_RE, "")
}

/**
 * Sanitize external command stdout into an ANSI-safe single HUD line:
 * - Takes the first non-empty line (replaces tabs with single spaces)
 * - Strips OSC/DCS/non-SGR cursor/screen escapes and C0 control bytes
 * - Preserves valid SGR styling (`\x1b[...m`) while enforcing `maxWidth` on
 *   visible characters and appending `\x1b[0m` if any SGR styling was emitted.
 */
export function sanitizeStatusLineOutput(
  rawStdout: string,
  maxWidth?: number
): {
  readonly line: string
  readonly plainText: string
  readonly visibleWidth: number
  readonly truncated: boolean
} {
  const rawLines = rawStdout.split(/\r?\n/)
  const firstNonEmpty = rawLines.find((l) => stripStatusLineAnsi(l).trim().length > 0) ?? ""
  if (firstNonEmpty.length === 0) {
    return { line: "", plainText: "", visibleWidth: 0, truncated: false }
  }

  // Strip dangerous escapes while preserving valid SGR `\x1b[...m`
  const safeSgrOnly = firstNonEmpty
    .replace(/\t/g, " ")
    .replace(OSC_RE, "")
    .replace(DCS_ST_RE, "")
    .replace(NON_SGR_CSI_RE, "")
    .replace(OTHER_ESC_RE, "")
    .replace(C0_CONTROL_RE, "")

  const limit =
    typeof maxWidth === "number" && Number.isFinite(maxWidth) && maxWidth > 0
      ? Math.floor(maxWidth)
      : undefined

  let out = ""
  let plain = ""
  let width = 0
  let hasSgr = false
  let truncated = false

  let cursor = 0
  const sgrMatcher = /\x1b\[[0-9;]*m/g
  while (cursor < safeSgrOnly.length) {
    sgrMatcher.lastIndex = cursor
    const match = sgrMatcher.exec(safeSgrOnly)
    const textEnd = match ? match.index : safeSgrOnly.length

    if (textEnd > cursor) {
      const segment = safeSgrOnly.slice(cursor, textEnd)
      for (const ch of segment) {
        if (limit !== undefined && width >= limit) {
          truncated = true
          break
        }
        out += ch
        plain += ch
        width += 1
      }
      if (truncated) break
    }

    if (match) {
      out += match[0]
      hasSgr = true
      cursor = match.index + match[0].length
    } else {
      break
    }
  }

  if (truncated && limit !== undefined && limit >= 1) {
    // Replace final visible char with ellipsis for clear truncation
    if (plain.length > 0) {
      plain = `${plain.slice(0, -1)}…`
      // Trim trailing non-SGR char from `out`
      const lastCharIdx = out.length - 1
      if (lastCharIdx >= 0) {
        out = `${out.slice(0, lastCharIdx)}…`
      }
    }
  }

  if (hasSgr && !out.endsWith("\x1b[0m")) {
    out = `${out}\x1b[0m`
  }

  return {
    line: out,
    plainText: plain,
    visibleWidth: width,
    truncated
  }
}

/**
 * Default shell-command executor using `child_process.spawn`, piping JSON on stdin,
 * bounding stdout to `MAX_STATUS_LINE_STDOUT_BYTES`, and enforcing both `timeoutMs`
 * and `AbortSignal`.
 */
export const defaultStatusLineCommandExecutor: StatusLineCommandExecutor = ({
  command,
  stdinJson,
  cwd,
  env,
  timeoutMs,
  signal
}) => {
  return new Promise<StatusLineExecResult>((resolve) => {
    if (signal.aborted) {
      resolve({ stdout: "", exitCode: null, aborted: true })
      return
    }

    const shell =
      process.platform === "win32"
        ? env["ComSpec"] || "cmd.exe"
        : env["SHELL"] && env["SHELL"].trim().length > 0
          ? env["SHELL"]
          : "/bin/sh"
    const shellArgs = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command]

    let child: ChildProcess
    try {
      child = spawn(shell, shellArgs, {
        cwd,
        env: env as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true
      })
    } catch (err) {
      resolve({
        stdout: "",
        stderr: err instanceof Error ? err.message : String(err),
        exitCode: 1
      })
      return
    }

    let settled = false
    let timedOut = false
    let aborted = false
    let stdoutBytes = 0
    const stdoutChunks: Array<Buffer> = []
    const stderrChunks: Array<Buffer> = []
    let killEscalationTimer: ReturnType<typeof setTimeout> | undefined

    const killChild = (): void => {
      try {
        child.kill("SIGTERM")
      } catch {
        // ignore
      }
      killEscalationTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch {
          // ignore
        }
      }, 150)
      killEscalationTimer.unref?.()
    }

    const cleanup = (): void => {
      clearTimeout(timeoutTimer)
      if (killEscalationTimer) clearTimeout(killEscalationTimer)
      signal.removeEventListener("abort", onAbort)
    }

    const finish = (exitCode: number | null, extraStderr?: string): void => {
      if (settled) return
      settled = true
      cleanup()
      const stdout = Buffer.concat(stdoutChunks).toString("utf8")
      const stderrText = Buffer.concat(stderrChunks).toString("utf8")
      const combinedStderr = extraStderr
        ? stderrText
          ? `${stderrText}\n${extraStderr}`
          : extraStderr
        : stderrText
      resolve({
        stdout,
        ...(combinedStderr.length > 0 ? { stderr: combinedStderr } : {}),
        exitCode,
        ...(timedOut ? { timedOut: true } : {}),
        ...(aborted ? { aborted: true } : {})
      })
    }

    const onAbort = (): void => {
      aborted = true
      killChild()
      finish(null)
    }

    signal.addEventListener("abort", onAbort, { once: true })

    const timeoutTimer = setTimeout(() => {
      timedOut = true
      killChild()
      finish(null, `statusLine command timed out after ${timeoutMs}ms`)
    }, timeoutMs)
    timeoutTimer.unref?.()

    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (stdoutBytes >= MAX_STATUS_LINE_STDOUT_BYTES) return
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk
      const remaining = MAX_STATUS_LINE_STDOUT_BYTES - stdoutBytes
      if (buf.length <= remaining) {
        stdoutChunks.push(buf)
        stdoutBytes += buf.length
      } else {
        stdoutChunks.push(buf.subarray(0, remaining))
        stdoutBytes = MAX_STATUS_LINE_STDOUT_BYTES
      }
    })

    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderrChunks.length > 8) return
      stderrChunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk)
    })

    child.on("error", (err) => {
      finish(1, err.message)
    })

    child.on("close", (code) => {
      finish(code)
    })

    try {
      child.stdin?.on("error", () => {
        // Ignore EPIPE when a short-lived script exits without reading stdin
      })
      child.stdin?.end(stdinJson, "utf8")
    } catch {
      // ignore
    }
  })
}

export class StatusLineController {
  private config: StatusLineConfig | undefined
  private readonly cwd: string
  private readonly env: Readonly<Record<string, string | undefined>>
  private trustedWorkspace: boolean
  private maxWidth: number | undefined
  private readonly execCommand: StatusLineCommandExecutor
  private readonly now: () => number
  private readonly onUpdate?: ((state: StatusLineState) => void) | undefined

  private state: StatusLineState
  private debounceTimer: ReturnType<typeof setTimeout> | undefined
  private activeAbort: AbortController | undefined
  private pendingSnapshot: StatusLineSessionSnapshot | undefined
  private lastSubmittedJson: string | undefined
  private runSeq = 0
  private disposed = false

  constructor(options: StatusLineControllerOptions) {
    this.config = options.config
    this.cwd = options.cwd ?? process.cwd()
    this.env = options.env ?? process.env
    this.trustedWorkspace = options.trustedWorkspace ?? true
    this.maxWidth = options.maxWidth
    this.execCommand = options.execCommand ?? defaultStatusLineCommandExecutor
    this.now = options.now ?? Date.now
    this.onUpdate = options.onUpdate
    this.state = this.computeInitialState()
  }

  private isBlockedByTrust(): boolean {
    if (!this.config) return false
    if (this.trustedWorkspace) return false
    return this.config.source === "project" || this.config.source === "local"
  }

  private computeInitialState(): StatusLineState {
    if (!this.config || !this.config.enabled) {
      return { status: "disabled", line: "", plainText: "", visibleWidth: 0 }
    }
    if (this.isBlockedByTrust()) {
      return {
        status: "blocked-untrusted",
        line: "",
        plainText: "",
        visibleWidth: 0,
        error: "Workspace statusLine command blocked until workspace is trusted (/trust grant)."
      }
    }
    return { status: "idle", line: "", plainText: "", visibleWidth: 0 }
  }

  getState(): StatusLineState {
    return this.state
  }

  isDisposed(): boolean {
    return this.disposed
  }

  setMaxWidth(maxWidth: number | undefined): void {
    this.maxWidth = maxWidth
  }

  setTrustedWorkspace(trusted: boolean): void {
    if (this.trustedWorkspace === trusted) return
    this.trustedWorkspace = trusted
    if (!trusted && this.isBlockedByTrust()) {
      this.cancelPendingAndActive()
      this.emitState({
        status: "blocked-untrusted",
        line: "",
        plainText: "",
        visibleWidth: 0,
        error: "Workspace statusLine command blocked until workspace is trusted (/trust grant)."
      })
    } else if (trusted && this.pendingSnapshot) {
      this.updateSnapshot(this.pendingSnapshot, { force: true })
    }
  }

  setConfig(config: StatusLineConfig | undefined): void {
    this.config = config
    this.lastSubmittedJson = undefined
    this.cancelPendingAndActive()
    const initial = this.computeInitialState()
    this.emitState(initial)
    if (config && config.enabled && !this.isBlockedByTrust() && this.pendingSnapshot) {
      this.updateSnapshot(this.pendingSnapshot, { force: true })
    }
  }

  private emitState(next: StatusLineState): void {
    this.state = next
    if (!this.disposed) {
      this.onUpdate?.(next)
    }
  }

  private cancelPendingAndActive(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = undefined
    }
    if (this.activeAbort) {
      this.activeAbort.abort()
      this.activeAbort = undefined
    }
  }

  /**
   * Queue a debounced `statusLine` refresh for `snapshot`.
   * Deduplicates unchanged JSON payloads unless `force: true`.
   */
  updateSnapshot(
    snapshot: StatusLineSessionSnapshot,
    options: { readonly force?: boolean | undefined; readonly immediate?: boolean | undefined } = {}
  ): void {
    if (this.disposed) return
    this.pendingSnapshot = snapshot

    if (!this.config || !this.config.enabled) {
      if (this.state.status !== "disabled") {
        this.emitState({ status: "disabled", line: "", plainText: "", visibleWidth: 0 })
      }
      return
    }

    if (this.isBlockedByTrust()) {
      if (this.state.status !== "blocked-untrusted") {
        this.emitState({
          status: "blocked-untrusted",
          line: "",
          plainText: "",
          visibleWidth: 0,
          error: "Workspace statusLine command blocked until workspace is trusted (/trust grant)."
        })
      }
      return
    }

    const serialized = JSON.stringify(snapshot)
    if (!options.force && serialized === this.lastSubmittedJson) {
      return
    }

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = undefined
    }

    const delayMs = options.immediate ? 0 : this.config.debounceMs
    if (delayMs === 0) {
      void this.executeSnapshot(snapshot, serialized)
      return
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined
      if (this.disposed) return
      void this.executeSnapshot(snapshot, serialized)
    }, delayMs)
    this.debounceTimer.unref?.()
  }

  /**
   * Run immediately (bypassing debounce) and resolve once the command settles.
   */
  async runNow(snapshot?: StatusLineSessionSnapshot): Promise<StatusLineState> {
    const target = snapshot ?? this.pendingSnapshot
    if (this.disposed || !target) return this.state
    this.pendingSnapshot = target
    if (!this.config || !this.config.enabled) {
      this.emitState({ status: "disabled", line: "", plainText: "", visibleWidth: 0 })
      return this.state
    }
    if (this.isBlockedByTrust()) {
      this.emitState({
        status: "blocked-untrusted",
        line: "",
        plainText: "",
        visibleWidth: 0,
        error: "Workspace statusLine command blocked until workspace is trusted (/trust grant)."
      })
      return this.state
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = undefined
    }
    const serialized = JSON.stringify(target)
    return this.executeSnapshot(target, serialized)
  }

  private async executeSnapshot(
    snapshot: StatusLineSessionSnapshot,
    serialized: string
  ): Promise<StatusLineState> {
    if (this.disposed || !this.config || !this.config.enabled || this.isBlockedByTrust()) {
      return this.state
    }

    // Abort any older in-flight execution
    if (this.activeAbort) {
      this.activeAbort.abort()
      this.activeAbort = undefined
    }

    this.lastSubmittedJson = serialized
    this.runSeq += 1
    const seq = this.runSeq
    const abortCtrl = new AbortController()
    this.activeAbort = abortCtrl
    const startedAt = this.now()

    this.emitState({
      ...this.state,
      status: "running"
    })

    try {
      const res = await this.execCommand({
        command: this.config.command,
        stdinJson: serialized,
        cwd: snapshot.workspace.current_dir || this.cwd,
        env: this.env,
        timeoutMs: this.config.timeoutMs,
        signal: abortCtrl.signal
      })

      if (this.disposed || seq !== this.runSeq) {
        return this.state
      }

      const durationMs = Math.max(0, this.now() - startedAt)
      if (res.aborted || abortCtrl.signal.aborted) {
        this.emitState({
          ...this.state,
          status: "aborted",
          durationMs,
          exitCode: res.exitCode
        })
        return this.state
      }

      if (res.timedOut) {
        this.emitState({
          ...this.state,
          status: "timeout",
          durationMs,
          exitCode: res.exitCode,
          error: res.stderr ?? `statusLine timed out after ${this.config.timeoutMs}ms`
        })
        return this.state
      }

      if (res.exitCode !== 0) {
        this.emitState({
          ...this.state,
          status: "error",
          durationMs,
          exitCode: res.exitCode,
          error: res.stderr || `statusLine exited with code ${res.exitCode ?? "unknown"}`
        })
        return this.state
      }

      const pad = " ".repeat(this.config.padding)
      const effectiveWidth =
        this.maxWidth !== undefined
          ? Math.max(1, this.maxWidth - this.config.padding * 2)
          : undefined
      const sanitized = sanitizeStatusLineOutput(res.stdout, effectiveWidth)
      const paddedLine = sanitized.line.length > 0 ? `${pad}${sanitized.line}${pad}` : ""
      const paddedPlain = sanitized.plainText.length > 0 ? `${pad}${sanitized.plainText}${pad}` : ""

      this.emitState({
        status: "ok",
        line: paddedLine,
        plainText: paddedPlain,
        visibleWidth:
          sanitized.visibleWidth + (sanitized.line.length > 0 ? this.config.padding * 2 : 0),
        updatedAtMs: this.now(),
        durationMs,
        exitCode: 0,
        error: undefined
      })
      return this.state
    } catch (err) {
      if (this.disposed || seq !== this.runSeq) {
        return this.state
      }
      this.emitState({
        ...this.state,
        status: "error",
        durationMs: Math.max(0, this.now() - startedAt),
        error: err instanceof Error ? err.message : String(err)
      })
      return this.state
    } finally {
      if (this.activeAbort === abortCtrl) {
        this.activeAbort = undefined
      }
    }
  }

  /**
   * Cancel any pending debounce timer, kill any running child process, and prevent
   * further callbacks or executions.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.cancelPendingAndActive()
  }
}

export function composeStatusLineWithVoiceIndicator(
  line: string,
  voiceState?: Pick<TuiVoiceSessionState, "active" | "muted" | "speaking" | "mode"> | undefined
): string {
  const activeVoice = voiceState ?? defaultTuiVoiceRegistry.getActiveState()
  const indicator = formatTuiVoiceIndicator(activeVoice)
  if (!indicator) return line
  return line.length > 0 ? `${indicator} · ${line}` : indicator
}

/**
 * Render the 1-row `statusLine` HUD slot into `container` (hides cleanly when empty).
 */
export function renderStatusLineSlot(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: StatusLineState,
  voiceState?: Pick<TuiVoiceSessionState, "active" | "muted" | "speaking" | "mode"> | undefined
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  const combined = composeStatusLineWithVoiceIndicator(state.line, voiceState)
  if (combined.length === 0) {
    return
  }

  container.add(
    new TextRenderable(renderer, {
      content: combined,
      fg: theme.text.secondary,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}

export const SLOW_RESPONSE_NOTICE_MS = 45_000
export const VERY_SLOW_RESPONSE_NOTICE_MS = 120_000

export interface RetryCountdownSpec {
  readonly attempt: number
  readonly maxAttempts: number
  readonly delayMs: number
  readonly reason?: string | undefined
}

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

export interface HudFooterSnapshot {
  readonly contextMeter?: ContextWindowMeter | undefined
  readonly responsive: ResponsiveFooterLayout
  readonly leftStyled: StyledText
  readonly leftPlain: string
  readonly rightText: string
  readonly provenanceBadge?: string | undefined
}

export function formatFooterProvenanceBadge(
  items: ReadonlyArray<CapabilityProvenanceItem> | undefined,
  maxChars = 72
): string | undefined {
  const safeItems = sanitizeCapabilityProvenanceList(items)
  if (!safeItems || safeItems.length === 0) return undefined
  const pills = safeItems.map((item) => formatCapabilityProvenancePill(item))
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
  const safeItems = sanitizeCapabilityProvenanceList(items)
  if (!safeItems || safeItems.length === 0) {
    container.visible = false
    container.height = 0
    return
  }
  const pillsText = safeItems.map((item) => formatCapabilityProvenancePill(item)).join(" · ")
  const hasExternal = safeItems.some((i) => i.kind !== "weights-only")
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
  readonly zeratulBadge?: string | undefined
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
    bareBadge && baseUsageBadge ? `${bareBadge} · ${baseUsageBadge}` : (bareBadge ?? baseUsageBadge)

  const rawLeftPlain = formatFooterLeft({
    endpoint: options.endpoint,
    mode: options.mode,
    cloudSignedIn: options.cloudSignedIn,
    reasoningEffort: options.reasoningEffort,
    zeratulBadge: options.zeratulBadge,
    permissionMode: options.permissionMode,
    todoSummary: options.todoSummary,
    persistentMode: options.persistentMode,
    goalBadge: options.goalBadge,
    rsiBadge: options.rsiBadge,
    tbenchBadge: options.tbenchBadge,
    usageBadge: effectiveUsageBadge
  })
  const leftPlain =
    bareBadge && !rawLeftPlain.includes(bareBadge) ? `${rawLeftPlain} · ${bareBadge}` : rawLeftPlain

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
      zeratulBadge: options.zeratulBadge,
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
