/**
 * Layer 7 — Terminal protocol helpers for Psionic Code's interactive TUI:
 * - Dual screen mode resolution (`alternate-screen` fullscreen vs `split-footer` classic)
 *   with automatic fallback for incompatible environments (`tmux -CC` env + sync
 *   `tmux display-message` control-mode probe, `TERM=dumb`, narrow panes)
 * - OSC 0 dynamic window/tab title controller (animated busy spinner, idle, approval)
 * - Multiplexer-safe OSC 9 / 99 / 777 / BEL desktop notifier
 * - OSC 9;4 native terminal tab progress controller (explicitly skipping `WT_SESSION`)
 * - Kitty keyboard protocol allowlist + `modifyOtherKeys` (`>4;2m`) fallback
 * - `XTVERSION` + `DA1` sentinel terminal capability probe
 * - OSC 8 clickable hyperlinks (with strict ESC/BEL injection rejection, `id=`, & allowlist)
 * - Active-TUI `stderr` interception & diagnostic buffering (zero torn frames, clean restore)
 * - Mouse capture opt-out (`PSIONIC_DISABLE_MOUSE=1`) & tmux mouse hint
 * - Unified clipboard (`!SSH_CONNECTION` native → `tmux load-buffer` → OSC 52 fallback)
 */
import { execFileSync } from "node:child_process"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { PreferenceTuiScreenMode } from "../chat/preferences.ts"

export type TuiScreenModePreference = PreferenceTuiScreenMode
export type OpenTuiScreenMode = "alternate-screen" | "split-footer"

export const MIN_FULLSCREEN_COLUMNS = 60
export const DEFAULT_SPLIT_FOOTER_HEIGHT = 10
/** Standard OSC 52 raw payload cap (~75 KiB -> <= 100 KiB base64). */
export const DEFAULT_OSC52_MAX_BYTES = 74_994

const OSC8_PREFIX = "\x1b]8;;"
const OSC8_ST = "\x1b\\"
const ALLOWED_OSC8_SCHEMES = new Set(["http:", "https:", "file:", "mailto:"])

/**
 * Parse a user-supplied screen mode token (`fullscreen` / `classic` / `split-footer`).
 */
export function parseTuiScreenModePreference(
  raw: string | undefined
): TuiScreenModePreference | undefined {
  if (!raw) return undefined
  const normalized = raw.trim().toLowerCase()
  if (
    normalized === "fullscreen" ||
    normalized === "full" ||
    normalized === "alt" ||
    normalized === "alternate" ||
    normalized === "alternate-screen"
  ) {
    return "fullscreen"
  }
  if (
    normalized === "classic" ||
    normalized === "split-footer" ||
    normalized === "split" ||
    normalized === "inline" ||
    normalized === "scrollback"
  ) {
    return "classic"
  }
  return undefined
}

export function preferenceToOpenTuiScreenMode(mode: TuiScreenModePreference): OpenTuiScreenMode {
  return mode === "classic" ? "split-footer" : "alternate-screen"
}

export interface TmuxProbeOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly timeoutMs?: number | undefined
  /** Injectable sync executor for deterministic testing. */
  readonly execFileSyncImpl?: ((
    file: string,
    args: ReadonlyArray<string>,
    options: {
      readonly encoding: "utf8"
      readonly timeout: number
      readonly env: Readonly<Record<string, string | undefined>>
      readonly stdio: ["ignore", "pipe", "ignore"]
    }
  ) => string) | undefined
}

/**
 * Synchronously probe tmux via `tmux display-message -p '#{client_control_mode}'`
 * to detect iTerm2 / tmux `-CC` control mode even when `TERM_PROGRAM` is stripped
 * (e.g., over SSH or nested shells). Never throws; returns `false` outside tmux
 * or on timeout/error.
 */
export function probeTmuxControlModeSync(options: TmuxProbeOptions = {}): boolean {
  const env = options.env ?? process.env
  const tmux = (env["TMUX"] ?? "").trim()
  if (tmux.length === 0) return false
  const timeout = Math.max(50, Math.floor(options.timeoutMs ?? 250))
  const run =
    options.execFileSyncImpl ??
    ((file, args, opts) =>
      execFileSync(file, [...args], {
        encoding: opts.encoding,
        timeout: opts.timeout,
        env: opts.env as NodeJS.ProcessEnv,
        stdio: opts.stdio
      }))
  try {
    const out = run("tmux", ["display-message", "-p", "#{client_control_mode}"], {
      encoding: "utf8",
      timeout,
      env,
      stdio: ["ignore", "pipe", "ignore"]
    })
    return out.trim() === "1"
  } catch {
    return false
  }
}

/**
 * Synchronously query tmux's `mouse` option (`on` / `off`) when inside tmux.
 * Returns `undefined` when outside tmux or when the probe fails.
 */
export function probeTmuxMouseOptionSync(options: TmuxProbeOptions = {}): boolean | undefined {
  const env = options.env ?? process.env
  const tmux = (env["TMUX"] ?? "").trim()
  if (tmux.length === 0) return undefined
  const timeout = Math.max(50, Math.floor(options.timeoutMs ?? 250))
  const run =
    options.execFileSyncImpl ??
    ((file, args, opts) =>
      execFileSync(file, [...args], {
        encoding: opts.encoding,
        timeout: opts.timeout,
        env: opts.env as NodeJS.ProcessEnv,
        stdio: opts.stdio
      }))
  try {
    const out = run("tmux", ["show-options", "-gv", "mouse"], {
      encoding: "utf8",
      timeout,
      env,
      stdio: ["ignore", "pipe", "ignore"]
    })
    const normalized = out.trim().toLowerCase()
    if (normalized === "on") return true
    if (normalized === "off") return false
    return undefined
  } catch {
    return undefined
  }
}

/**
 * Returns an actionable hint when running inside tmux with `mouse off`,
 * otherwise `undefined`.
 */
export function maybeGetTmuxMouseHint(options: {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly probeMouse?: (() => boolean | undefined) | undefined
} = {}): string | undefined {
  const env = options.env ?? process.env
  const tmux = (env["TMUX"] ?? "").trim()
  if (tmux.length === 0) return undefined
  const mouseEnabled = options.probeMouse
    ? options.probeMouse()
    : probeTmuxMouseOptionSync({ env })
  if (mouseEnabled === false) {
    return "tmux mouse support is off — run 'tmux set -g mouse on' to enable wheel scrolling and text selection"
  }
  return undefined
}

export function detectIncompatibleFullscreenReason(options: {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly columns?: number | undefined
  /** Optional override for the sync `tmux display-message` control-mode probe (`false` skips spawning tmux). */
  readonly probeTmuxControlMode?: boolean | (() => boolean) | undefined
} = {}): string | undefined {
  const env = options.env ?? process.env
  const term = (env["TERM"] ?? "").trim().toLowerCase()
  if (term === "dumb") {
    return "TERM=dumb does not support alternate-screen fullscreen"
  }

  const termProgram = (env["TERM_PROGRAM"] ?? "").trim()
  const tmux = (env["TMUX"] ?? "").trim()
  const tmuxCcFlag = (env["TMUX_CC"] ?? env["ITERM_TMUX_CC"] ?? "").trim()
  if (
    tmuxCcFlag === "1" ||
    tmuxCcFlag.toLowerCase() === "true" ||
    tmux.includes("-CC") ||
    ((termProgram === "iTerm.app" || termProgram === "iTerm2") && tmux.length > 0)
  ) {
    return "tmux -CC / iTerm2 tmux control mode detected"
  }

  if (tmux.length > 0 && options.probeTmuxControlMode !== false) {
    const isControlMode =
      typeof options.probeTmuxControlMode === "function"
        ? options.probeTmuxControlMode()
        : probeTmuxControlModeSync({ env })
    if (isControlMode) {
      return "tmux -CC control mode detected via tmux display-message"
    }
  }

  const cols = options.columns
  if (typeof cols === "number" && Number.isFinite(cols) && cols > 0 && cols < MIN_FULLSCREEN_COLUMNS) {
    return `narrow terminal pane (${cols} cols < ${MIN_FULLSCREEN_COLUMNS})`
  }

  return undefined
}

export interface ResolveTuiScreenModeOptions {
  /** Explicit CLI flag (`--fullscreen` or `--classic` / `--split-footer`). */
  readonly cliMode?: TuiScreenModePreference | undefined
  /** Persisted user preference (`preferences.json` `tuiScreenMode`). */
  readonly preferenceMode?: TuiScreenModePreference | undefined
  /** Environment variables (defaults to `process.env`). */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** Terminal column width (defaults to `process.stdout.columns`). */
  readonly columns?: number | undefined
  /** Optional override for the sync `tmux display-message` control-mode probe. */
  readonly probeTmuxControlMode?: boolean | (() => boolean) | undefined
}

export interface ResolvedTuiScreenMode {
  readonly preference: TuiScreenModePreference
  readonly screenMode: OpenTuiScreenMode
  readonly source: "cli" | "env" | "preference" | "auto-fallback" | "default"
  readonly fallbackReason?: string | undefined
}

/**
 * Resolve the effective `@opentui/core` screen mode (`alternate-screen` vs `split-footer`):
 *   1. Explicit CLI flag (`--fullscreen` / `--classic` / `--split-footer`)
 *   2. Environment variable (`PSIONIC_TUI_MODE`)
 *   3. Persisted `"classic"` preference
 *   4. Automatic fallback to `"split-footer"` in incompatible environments
 *      (`tmux -CC` / `iTerm.app + TMUX`, `TERM=dumb`, or panes narrower than 60 columns)
 *   5. Persisted `"fullscreen"` preference or default `"fullscreen"`
 */
export function resolveTuiScreenMode(
  options: ResolveTuiScreenModeOptions = {}
): ResolvedTuiScreenMode {
  const env = options.env ?? process.env
  const columns = options.columns ?? (process.stdout.isTTY ? process.stdout.columns : undefined)

  if (options.cliMode !== undefined) {
    return {
      preference: options.cliMode,
      screenMode: preferenceToOpenTuiScreenMode(options.cliMode),
      source: "cli"
    }
  }

  const envPref = parseTuiScreenModePreference(env["PSIONIC_TUI_MODE"])
  if (envPref !== undefined) {
    return {
      preference: envPref,
      screenMode: preferenceToOpenTuiScreenMode(envPref),
      source: "env"
    }
  }

  if (options.preferenceMode === "classic") {
    return {
      preference: "classic",
      screenMode: "split-footer",
      source: "preference"
    }
  }

  const fallbackReason = detectIncompatibleFullscreenReason({
    env,
    columns,
    probeTmuxControlMode: options.probeTmuxControlMode
  })
  if (fallbackReason !== undefined) {
    return {
      preference: "classic",
      screenMode: "split-footer",
      source: "auto-fallback",
      fallbackReason
    }
  }

  if (options.preferenceMode === "fullscreen") {
    return {
      preference: "fullscreen",
      screenMode: "alternate-screen",
      source: "preference"
    }
  }

  return {
    preference: "fullscreen",
    screenMode: "alternate-screen",
    source: "default"
  }
}

/**
 * Mouse capture opt-out gate passed to `@opentui/core` `createCliRenderer({ useMouse })`.
 */
export function shouldEnableMouseCapture(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  const disabled = (env["PSIONIC_DISABLE_MOUSE"] ?? "").trim().toLowerCase()
  if (disabled === "1" || disabled === "true" || disabled === "yes") {
    return false
  }
  const term = (env["TERM"] ?? "").trim().toLowerCase()
  if (term === "dumb") {
    return false
  }
  return true
}

/**
 * Check whether OSC 8 clickable hyperlink emission is enabled in this environment.
 */
export function isOsc8Enabled(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  const disabled = (env["PSIONIC_DISABLE_OSC8"] ?? "").trim().toLowerCase()
  if (disabled === "1" || disabled === "true" || disabled === "yes") {
    return false
  }
  if (env["NO_COLOR"] !== undefined && env["NO_COLOR"] !== "") {
    return false
  }
  const term = (env["TERM"] ?? "").trim().toLowerCase()
  if (term === "dumb") {
    return false
  }
  return true
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    // Reject C0 controls (NUL..US including BEL 0x07 and ESC 0x1b), DEL (0x7f), and C1 controls (0x80..0x9f including 8-bit ST 0x9c).
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true
    }
  }
  return false
}

/**
 * Validate and sanitize a URL before embedding it inside an OSC 8 escape sequence.
 * Rejects any ESC/BEL/C0/C1 control characters and non-allowlisted URI schemes.
 */
export function sanitizeOsc8Url(rawUrl: string): string | undefined {
  if (!rawUrl || rawUrl.length === 0) return undefined
  if (hasControlCharacters(rawUrl)) return undefined
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0 || /\s/.test(trimmed)) return undefined

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if (!ALLOWED_OSC8_SCHEMES.has(parsed.protocol.toLowerCase())) {
    return undefined
  }
  // Re-verify encoded href contains no control characters.
  if (hasControlCharacters(parsed.href)) return undefined
  return trimmed
}

export interface Osc8Options {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly enabled?: boolean | undefined
  /** Optional OSC 8 `id=` parameter grouping wrapped lines of the same hyperlink. */
  readonly id?: string | undefined
}

function sanitizeOsc8ParamId(rawId: string | undefined): string | undefined {
  if (!rawId) return undefined
  const trimmed = rawId.trim()
  if (trimmed.length === 0 || hasControlCharacters(trimmed)) return undefined
  // OSC 8 params are separated by `:` and terminated by `;`; strip both to prevent param injection.
  const cleaned = trimmed.replace(/[;:=\s]/g, "_")
  return cleaned.length > 0 ? cleaned.slice(0, 64) : undefined
}

/**
 * Capability allowlist check for terminals known to render OSC 8 clickable hyperlinks
 * cleanly (checks `TERM_PROGRAM`, `LC_TERMINAL`, `KITTY_WINDOW_ID`, `WT_SESSION`,
 * `VTE_VERSION >= 5000`, and optional `XTVERSION` string).
 */
export function supportsOsc8Hyperlinks(
  env: Readonly<Record<string, string | undefined>> = process.env,
  xtVersion?: string
): boolean {
  if (!isOsc8Enabled(env)) return false
  const force = (env["FORCE_HYPERLINK"] ?? "").trim().toLowerCase()
  if (force === "1" || force === "true" || force === "yes") return true
  if (force === "0" || force === "false" || force === "no") return false

  if (env["KITTY_WINDOW_ID"] || env["GHOSTTY_RESOURCES_DIR"] || env["WT_SESSION"]) {
    return true
  }
  const tp = (env["TERM_PROGRAM"] ?? "").trim().toLowerCase()
  const lc = (env["LC_TERMINAL"] ?? "").trim().toLowerCase()
  const term = (env["TERM"] ?? "").trim().toLowerCase()
  const xt = (xtVersion ?? "").trim().toLowerCase()

  const known = [
    "ghostty",
    "kitty",
    "iterm.app",
    "iterm2",
    "wezterm",
    "alacritty",
    "hyper",
    "vscode",
    "warpterminal",
    "rio",
    "foot",
    "contour",
    "tabby",
    "zed",
    "konsole"
  ]
  if (
    known.includes(tp) ||
    known.includes(lc) ||
    term.includes("kitty") ||
    term.includes("ghostty") ||
    term.startsWith("foot") ||
    term.includes("alacritty") ||
    known.some((k) => xt.includes(k))
  ) {
    return true
  }
  const vte = Number.parseInt((env["VTE_VERSION"] ?? "").trim(), 10)
  if (Number.isFinite(vte) && vte >= 5000) {
    return true
  }
  return false
}

/**
 * Wrap `label` in an OSC 8 clickable hyperlink sequence pointing to `url`.
 * Returns plain `label` when OSC 8 is disabled (`PSIONIC_DISABLE_OSC8=1` / `NO_COLOR`)
 * or when `url` fails injection/scheme safety checks.
 */
export function formatOsc8Link(url: string, label: string, options: Osc8Options = {}): string {
  const enabled = options.enabled ?? isOsc8Enabled(options.env)
  if (!enabled) return label
  const safeUrl = sanitizeOsc8Url(url)
  if (!safeUrl) return label
  const safeId = sanitizeOsc8ParamId(options.id)
  const open = safeId ? `\x1b]8;id=${safeId};${safeUrl}${OSC8_ST}` : `${OSC8_PREFIX}${safeUrl}${OSC8_ST}`
  return `${open}${label}${OSC8_PREFIX}${OSC8_ST}`
}

function resolveWorkspaceTargetUrl(target: string, cwd?: string): string | undefined {
  const trimmed = target.trim()
  if (trimmed.length === 0 || hasControlCharacters(trimmed)) return undefined
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return sanitizeOsc8Url(trimmed)
  }
  if (!cwd) return undefined
  // Strip optional `:line` or `:line:col` suffix for file:// target resolution.
  const fileOnly = trimmed.replace(/:(\d+)(?::(\d+))?$/, "")
  if (fileOnly.length === 0 || fileOnly.startsWith("#")) return undefined
  try {
    const resolved = path.resolve(cwd, fileOnly)
    return sanitizeOsc8Url(pathToFileURL(resolved).href)
  } catch {
    return undefined
  }
}

function splitTrailingUrlPunctuation(raw: string): readonly [string, string] {
  let url = raw
  let trailing = ""
  while (url.length > 0) {
    const last = url[url.length - 1]!
    if (last === "." || last === "," || last === ";" || last === ":" || last === "!" || last === "?") {
      trailing = last + trailing
      url = url.slice(0, -1)
      continue
    }
    if (last === ")") {
      const opens = (url.match(/\(/g) ?? []).length
      const closes = (url.match(/\)/g) ?? []).length
      if (closes > opens) {
        trailing = last + trailing
        url = url.slice(0, -1)
        continue
      }
    }
    break
  }
  return [url, trailing]
}

const MARKDOWN_LINK_RE = /\[([^\]]+)\]\(([^)\n]+)\)/g
const EXISTING_OSC8_RE = /\x1b\]8;;[^\x00-\x1f\x7f-\x9f]+\x1b\\[^\x1b]*?\x1b\]8;;\x1b\\/g
const BARE_URL_RE = /\b(?:https?|file):\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*/g
const WORKSPACE_FILE_RE =
  /(^|[\s(`"'[])((?:\.\.?\/)?(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,10}(?::\d+(?::\d+)?)?)/g

function annotateLineOsc8(line: string, cwd: string | undefined, enabled: boolean): string {
  if (!enabled) return line

  // Placeholders keep already-annotated OSC 8 spans from being re-matched by later passes.
  const placeholders: Array<string> = []
  const stash = (rendered: string): string => {
    const token = `\uE000OSC8_${placeholders.length}\uE001`
    placeholders.push(rendered)
    return token
  }

  // Pass 0: Preserve existing well-formed OSC 8 hyperlinks untouched.
  let out = line.replace(EXISTING_OSC8_RE, (existing) => stash(existing))

  // Pass 1: Markdown links `[label](target)`
  out = out.replace(MARKDOWN_LINK_RE, (full, label: string, rawTarget: string) => {
    const resolvedUrl = resolveWorkspaceTargetUrl(rawTarget, cwd)
    if (!resolvedUrl) {
      // Never emit OSC 8 for unsafe/injected URLs; neutralize control chars if present.
      return hasControlCharacters(rawTarget) ? label : full
    }
    return stash(formatOsc8Link(resolvedUrl, label, { enabled: true }))
  })

  // Pass 2: Bare `https://`, `http://`, `file://` URLs
  out = out.replace(BARE_URL_RE, (match) => {
    const [url, trailing] = splitTrailingUrlPunctuation(match)
    const safeUrl = sanitizeOsc8Url(url)
    if (!safeUrl) return match
    return `${stash(formatOsc8Link(safeUrl, url, { enabled: true }))}${trailing}`
  })

  // Pass 3: Workspace relative file paths (when `cwd` is supplied)
  if (cwd) {
    out = out.replace(WORKSPACE_FILE_RE, (full, prefix: string, fileRef: string) => {
      if (fileRef.includes("\uE000")) return full
      const resolvedUrl = resolveWorkspaceTargetUrl(fileRef, cwd)
      if (!resolvedUrl) return full
      return `${prefix}${stash(formatOsc8Link(resolvedUrl, fileRef, { enabled: true }))}`
    })
  }

  if (placeholders.length === 0) return out
  return out.replace(/\uE000OSC8_(\d+)\uE001/g, (_m, idxStr: string) => {
    const idx = Number.parseInt(idxStr, 10)
    return placeholders[idx] ?? ""
  })
}

/**
 * Annotate Markdown links, bare `http(s)://`/`file://` URLs, and (when `cwd` is
 * given) relative workspace file paths with safe OSC 8 clickable hyperlinks.
 * Preserves fenced code blocks untouched and honors `PSIONIC_DISABLE_OSC8=1` / `NO_COLOR`.
 */
export function annotateOsc8Hyperlinks(
  text: string,
  cwd?: string,
  options: Osc8Options = {}
): string {
  const enabled = options.enabled ?? isOsc8Enabled(options.env)
  if (!enabled || text.length === 0) return text

  const lines = text.split("\n")
  let inCodeFence = false
  const result: Array<string> = []
  for (const line of lines) {
    const trimmed = line.trimStart()
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inCodeFence = !inCodeFence
      result.push(line)
      continue
    }
    if (inCodeFence) {
      result.push(line)
      continue
    }
    result.push(annotateLineOsc8(line, cwd, true))
  }
  return result.join("\n")
}

export interface StderrCaptureEntry {
  readonly timestamp: number
  readonly text: string
}

export interface StderrInterceptorOptions {
  /** Writable stream to intercept (defaults to `process.stderr`). */
  readonly stream?: Pick<NodeJS.WriteStream, "write"> | undefined
  /** Maximum buffered diagnostic line entries (default: 200). */
  readonly maxEntries?: number | undefined
  /** Maximum buffered UTF-8 bytes across entries (default: 64 KiB). */
  readonly maxBytes?: number | undefined
  /** Called whenever a complete line (or flushed fragment) is captured. */
  readonly onLine?: ((line: string) => void) | undefined
  /** Called on every raw captured chunk. */
  readonly onCapture?: ((text: string) => void) | undefined
}

export function stripAnsiControlSequences(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
}

/**
 * Intercepts stray `process.stderr.write` bytes while the interactive TUI owns
 * the terminal so child/library stderr output never corrupts the active frame.
 * Buffers sanitized diagnostic lines in a bounded ring buffer and always
 * restores the exact original `stream.write` function on `dispose()`.
 */
export class StderrInterceptor {
  private readonly stream: Pick<NodeJS.WriteStream, "write">
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly onLine: ((line: string) => void) | undefined
  private readonly onCapture: ((text: string) => void) | undefined

  private originalWrite: NodeJS.WriteStream["write"] | undefined
  private active = false
  private readonly entries: Array<StderrCaptureEntry> = []
  private bufferedBytes = 0
  private totalBytesCaptured = 0
  private droppedCount = 0
  private pendingLine = ""

  constructor(options: StderrInterceptorOptions = {}) {
    this.stream = options.stream ?? process.stderr
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 200))
    this.maxBytes = Math.max(256, Math.floor(options.maxBytes ?? 64 * 1024))
    this.onLine = options.onLine
    this.onCapture = options.onCapture
  }

  isActive(): boolean {
    return this.active
  }

  install(): void {
    if (this.active) return
    const original = this.stream.write as NodeJS.WriteStream["write"]
    this.originalWrite = original
    this.active = true

    const intercepted = (
      chunk: string | Uint8Array,
      encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
      maybeCb?: (err?: Error | null) => void
    ): boolean => {
      const encoding: BufferEncoding =
        typeof encodingOrCb === "string" ? encodingOrCb : "utf8"
      const callback =
        typeof encodingOrCb === "function" ? encodingOrCb : maybeCb

      const text =
        typeof chunk === "string"
          ? chunk
          : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString(encoding)

      this.recordChunk(text)
      callback?.(null)
      return true
    }

    this.stream.write = intercepted as typeof this.stream.write
  }

  private pushLine(rawLine: string): void {
    const clean = stripAnsiControlSequences(rawLine.replace(/\r/g, ""))
    if (clean.length === 0) return
    const bytes = Buffer.byteLength(clean, "utf8")
    this.entries.push({ timestamp: Date.now(), text: clean })
    this.bufferedBytes += bytes

    while (
      this.entries.length > this.maxEntries ||
      (this.entries.length > 1 && this.bufferedBytes > this.maxBytes)
    ) {
      const dropped = this.entries.shift()
      if (!dropped) break
      this.bufferedBytes = Math.max(0, this.bufferedBytes - Buffer.byteLength(dropped.text, "utf8"))
      this.droppedCount += 1
    }

    try {
      this.onLine?.(clean)
    } catch {
      // Never throw inside intercepted stderr.write
    }
  }

  private recordChunk(text: string): void {
    if (text.length === 0) return
    this.totalBytesCaptured += Buffer.byteLength(text, "utf8")
    try {
      this.onCapture?.(text)
    } catch {
      // Ignore capture listener errors
    }

    this.pendingLine += text
    const parts = this.pendingLine.split("\n")
    this.pendingLine = parts.pop() ?? ""
    for (const part of parts) {
      this.pushLine(part)
    }
  }

  flushPendingLine(): void {
    if (this.pendingLine.length > 0) {
      const remaining = this.pendingLine
      this.pendingLine = ""
      this.pushLine(remaining)
    }
  }

  /**
   * Escape hatch to write directly to the saved underlying stream while active.
   */
  writeDirect(text: string): boolean {
    if (this.originalWrite) {
      return this.originalWrite.call(this.stream, text)
    }
    return this.stream.write(text)
  }

  getEntries(): ReadonlyArray<StderrCaptureEntry> {
    return this.entries
  }

  getLines(): ReadonlyArray<string> {
    return this.entries.map((e) => e.text)
  }

  getDroppedCount(): number {
    return this.droppedCount
  }

  getTotalBytesCaptured(): number {
    return this.totalBytesCaptured
  }

  clear(): void {
    this.entries.length = 0
    this.bufferedBytes = 0
    this.pendingLine = ""
  }

  dispose(): void {
    if (!this.active) return
    this.flushPendingLine()
    if (this.originalWrite !== undefined) {
      this.stream.write = this.originalWrite
      this.originalWrite = undefined
    }
    this.active = false
  }
}

export interface Osc52Options {
  /** Clipboard target: `"c"` (system clipboard, default), `"p"` (primary), `"s"` (selection). */
  readonly target?: "c" | "p" | "s" | undefined
  /** Environment variables (defaults to `process.env`) used to detect `TMUX`. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** Explicit tmux DCS passthrough override (defaults to `Boolean(env.TMUX)`). */
  readonly tmuxPassthrough?: boolean | undefined
  /** Maximum raw UTF-8 byte length before truncation (default: 74,994 bytes). */
  readonly maxBytes?: number | undefined
  /** Sequence terminator: `"st"` (`ESC \`, default) or `"bel"` (`0x07`). */
  readonly terminator?: "st" | "bel" | undefined
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  const limit = Math.max(0, Math.floor(maxBytes))
  if (limit === 0) return ""
  const buf = Buffer.from(text, "utf8")
  if (buf.byteLength <= limit) return text
  // Walk back past any UTF-8 continuation bytes (10xxxxxx) so we never emit invalid UTF-8.
  let end = limit
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1
  }
  return buf.subarray(0, end).toString("utf8")
}

/**
 * Build an OSC 52 terminal clipboard copy escape sequence with bounded payload
 * size and automatic tmux DCS passthrough wrapping when running inside `TMUX`.
 */
export function buildOsc52CopySequence(text: string, options: Osc52Options = {}): string {
  const env = options.env ?? process.env
  const target = options.target ?? "c"
  const maxBytes = options.maxBytes ?? DEFAULT_OSC52_MAX_BYTES
  const terminator = options.terminator === "bel" ? "\x07" : "\x1b\\"
  const useTmux = options.tmuxPassthrough ?? Boolean(env["TMUX"] && env["TMUX"].trim().length > 0)

  const bounded = truncateUtf8Bytes(text, maxBytes)
  const payload = Buffer.from(bounded, "utf8").toString("base64")
  const osc = `\x1b]52;${target};${payload}${terminator}`

  if (!useTmux) {
    return osc
  }
  // tmux DCS passthrough requires doubling every inner ESC (`\x1b` -> `\x1b\x1b`).
  const escapedForTmux = osc.replaceAll("\x1b", "\x1b\x1b")
  return `\x1bPtmux;${escapedForTmux}\x1b\\`
}

/**
 * Write an OSC 52 clipboard sequence directly to the terminal output stream.
 */
export function writeOsc52Clipboard(
  text: string,
  options: Osc52Options & {
    readonly write?: ((sequence: string) => void) | undefined
    readonly isTTY?: boolean | undefined
  } = {}
): boolean {
  const isTty = options.isTTY ?? Boolean(process.stdout.isTTY)
  if (!isTty && !options.write) return false
  const sequence = buildOsc52CopySequence(text, options)
  try {
    if (options.write) {
      options.write(sequence)
    } else {
      process.stdout.write(sequence)
    }
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Multiplexer passthrough, OSC 0 Title, OSC 9/99/777/BEL Notifier,
// OSC 9;4 Tab Progress, Kitty/modifyOtherKeys, XTVERSION+DA1 Probe & Clipboard
// ---------------------------------------------------------------------------

function stripTerminalControlChars(text: string): string {
  let out = ""
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      if (code === 0x09 || code === 0x0a || code === 0x0d) {
        out += " "
      }
      continue
    }
    out += text[i]!
  }
  return out.replace(/\s+/g, " ").trim()
}

export function isTmuxEnvironment(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return Boolean(env["TMUX"] && env["TMUX"].trim().length > 0)
}

export function isScreenEnvironment(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  if (isTmuxEnvironment(env)) return false
  if (env["STY"] && env["STY"].trim().length > 0) return true
  const term = (env["TERM"] ?? "").trim().toLowerCase()
  return term === "screen" || term.startsWith("screen.") || term.startsWith("screen-")
}

/**
 * Wrap a terminal escape sequence in tmux or GNU screen DCS passthrough so
 * OSC 0 / 9 / 99 / 777 / 9;4 / 52 sequences reach the outer terminal emulator.
 */
export function wrapForMultiplexer(
  sequence: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  if (sequence.length === 0) return sequence
  if (isTmuxEnvironment(env)) {
    return `\x1bPtmux;${sequence.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`
  }
  if (isScreenEnvironment(env)) {
    return `\x1bP${sequence.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`
  }
  return sequence
}

// --- OSC 0 Dynamic Window / Tab Title Controller ---

export type TerminalTitleState = "idle" | "busy" | "waiting-approval" | "error"

export const TERMINAL_TITLE_BUSY_GLYPHS = ["⠂", "⠐"] as const
export const TERMINAL_TITLE_IDLE_GLYPH = "●"
export const TERMINAL_TITLE_APPROVAL_GLYPH = "||"
export const DEFAULT_TERMINAL_TITLE_INTERVAL_MS = 960

export function formatDynamicTerminalTitle(options: {
  readonly state: TerminalTitleState
  readonly sessionTitle?: string | undefined
  readonly baseTitle?: string | undefined
  readonly toolName?: string | undefined
  readonly spinnerIndex?: number | undefined
}): string {
  const label = stripTerminalControlChars(
    options.sessionTitle && options.sessionTitle.trim().length > 0
      ? options.sessionTitle
      : options.baseTitle ?? "Psionic Code"
  )
  const boundedLabel = label.length > 80 ? `${label.slice(0, 79)}…` : label
  if (options.state === "busy") {
    const idx = Math.abs(Math.floor(options.spinnerIndex ?? 0)) % TERMINAL_TITLE_BUSY_GLYPHS.length
    const glyph = TERMINAL_TITLE_BUSY_GLYPHS[idx]!
    return `${glyph} ${boundedLabel}`
  }
  if (options.state === "waiting-approval") {
    const tool = stripTerminalControlChars(options.toolName ?? "")
    const action = tool.length > 0 ? `Approve ${tool}` : "Approval needed"
    return `${TERMINAL_TITLE_APPROVAL_GLYPH} ${action} · ${boundedLabel}`
  }
  if (options.state === "error") {
    return `! ${boundedLabel}`
  }
  return `${TERMINAL_TITLE_IDLE_GLYPH} ${boundedLabel}`
}

export function buildOsc0TitleSequence(
  title: string,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly multiplexerPassthrough?: boolean | undefined
  } = {}
): string {
  const safe = stripTerminalControlChars(title)
  const osc = `\x1b]0;${safe}\x07`
  const env = options.env ?? process.env
  const shouldWrap = options.multiplexerPassthrough ?? (isTmuxEnvironment(env) || isScreenEnvironment(env))
  return shouldWrap ? wrapForMultiplexer(osc, env) : osc
}

export function buildOsc0ResetSequence(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly multiplexerPassthrough?: boolean | undefined
  } = {}
): string {
  const osc = "\x1b]0;\x07"
  const env = options.env ?? process.env
  const shouldWrap = options.multiplexerPassthrough ?? (isTmuxEnvironment(env) || isScreenEnvironment(env))
  return shouldWrap ? wrapForMultiplexer(osc, env) : osc
}

export interface TerminalTitleControllerOptions {
  readonly baseTitle?: string | undefined
  readonly sessionTitle?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly isTTY?: boolean | undefined
  readonly intervalMs?: number | undefined
  /** Optional renderer hook (e.g. `renderer.setTerminalTitle`). Takes precedence over raw OSC 0 `write`. */
  readonly setTitle?: ((title: string) => void) | undefined
  /** Optional raw output writer for OSC 0 sequences. */
  readonly write?: ((sequence: string) => void) | undefined
}

export class TerminalTitleController {
  private readonly baseTitle: string
  private readonly env: Readonly<Record<string, string | undefined>>
  private readonly isTTY: boolean
  private readonly intervalMs: number
  private readonly setTitleHook: ((title: string) => void) | undefined
  private readonly writeHook: ((sequence: string) => void) | undefined

  private sessionTitle: string | undefined
  private state: TerminalTitleState = "idle"
  private toolName: string | undefined
  private spinnerIndex = 0
  private focused = true
  private lastEmittedTitle: string | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private disposed = false

  constructor(options: TerminalTitleControllerOptions = {}) {
    this.baseTitle = options.baseTitle ?? "Psionic Code"
    this.sessionTitle = options.sessionTitle
    this.env = options.env ?? process.env
    this.isTTY = options.isTTY ?? Boolean(process.stdout.isTTY)
    this.intervalMs = Math.max(0, Math.floor(options.intervalMs ?? DEFAULT_TERMINAL_TITLE_INTERVAL_MS))
    this.setTitleHook = options.setTitle
    this.writeHook = options.write
  }

  private emitTitle(title: string): void {
    if (this.disposed) return
    if (title === this.lastEmittedTitle) return
    this.lastEmittedTitle = title
    try {
      if (this.setTitleHook) {
        this.setTitleHook(title)
        return
      }
      if (!this.isTTY && !this.writeHook) return
      const seq = buildOsc0TitleSequence(title, { env: this.env })
      if (this.writeHook) {
        this.writeHook(seq)
      } else {
        process.stdout.write(seq)
      }
    } catch {
      // Never throw on terminal title updates
    }
  }

  private syncAnimationTimer(): void {
    const shouldAnimate =
      !this.disposed && this.state === "busy" && this.focused && this.intervalMs > 0
    if (shouldAnimate && this.timer === undefined) {
      this.timer = setInterval(() => {
        if (this.disposed || this.state !== "busy" || !this.focused) {
          this.stopTimer()
          return
        }
        this.spinnerIndex = (this.spinnerIndex + 1) % TERMINAL_TITLE_BUSY_GLYPHS.length
        this.render()
      }, this.intervalMs)
      this.timer.unref?.()
    } else if (!shouldAnimate && this.timer !== undefined) {
      this.stopTimer()
    }
  }

  private stopTimer(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  private render(): void {
    const title = formatDynamicTerminalTitle({
      state: this.state,
      sessionTitle: this.sessionTitle,
      baseTitle: this.baseTitle,
      toolName: this.toolName,
      spinnerIndex: this.spinnerIndex
    })
    this.emitTitle(title)
  }

  setSessionTitle(sessionTitle: string | undefined): void {
    this.sessionTitle = sessionTitle
    this.render()
  }

  setState(state: TerminalTitleState, detail?: { readonly toolName?: string | undefined }): void {
    this.state = state
    this.toolName = state === "waiting-approval" ? detail?.toolName : undefined
    if (state !== "busy") {
      this.spinnerIndex = 0
    }
    this.render()
    this.syncAnimationTimer()
  }

  setFocused(focused: boolean): void {
    this.focused = focused
    this.syncAnimationTimer()
  }

  getCurrentTitle(): string {
    return formatDynamicTerminalTitle({
      state: this.state,
      sessionTitle: this.sessionTitle,
      baseTitle: this.baseTitle,
      toolName: this.toolName,
      spinnerIndex: this.spinnerIndex
    })
  }

  reset(): void {
    this.stopTimer()
    this.lastEmittedTitle = undefined
    try {
      if (this.setTitleHook) {
        this.setTitleHook("")
        return
      }
      if (!this.isTTY && !this.writeHook) return
      const seq = buildOsc0ResetSequence({ env: this.env })
      if (this.writeHook) {
        this.writeHook(seq)
      } else {
        process.stdout.write(seq)
      }
    } catch {
      // Ignore reset errors
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.reset()
    this.disposed = true
  }
}

// --- Multiplexer-Safe Desktop Notifier (OSC 9 / 99 / 777 / BEL) ---

export type NotificationChannel =
  | "auto"
  | "iterm2"
  | "iterm2_with_bell"
  | "kitty"
  | "ghostty"
  | "terminal_bell"
  | "disabled"

export type ResolvedNotificationChannel = Exclude<NotificationChannel, "auto">

export function detectNotificationChannel(
  env: Readonly<Record<string, string | undefined>> = process.env,
  xtVersion?: string
): ResolvedNotificationChannel {
  const disabled = (env["PSIONIC_DISABLE_NOTIFICATIONS"] ?? "").trim().toLowerCase()
  if (disabled === "1" || disabled === "true" || disabled === "yes") {
    return "disabled"
  }
  const explicit = (env["PSIONIC_NOTIFICATION_CHANNEL"] ?? "").trim().toLowerCase()
  if (
    explicit === "iterm2" ||
    explicit === "iterm2_with_bell" ||
    explicit === "kitty" ||
    explicit === "ghostty" ||
    explicit === "terminal_bell" ||
    explicit === "disabled"
  ) {
    return explicit
  }
  const term = (env["TERM"] ?? "").trim().toLowerCase()
  if (term === "dumb") return "disabled"

  const tp = (env["TERM_PROGRAM"] ?? "").trim().toLowerCase()
  const lc = (env["LC_TERMINAL"] ?? "").trim().toLowerCase()
  const xt = (xtVersion ?? "").trim().toLowerCase()

  if (env["KITTY_WINDOW_ID"] || term === "xterm-kitty" || tp === "kitty" || xt.includes("kitty")) {
    return "kitty"
  }
  if (env["GHOSTTY_RESOURCES_DIR"] || tp === "ghostty" || term.includes("ghostty") || xt.includes("ghostty")) {
    return "ghostty"
  }
  if (
    tp === "iterm.app" ||
    tp === "iterm2" ||
    lc === "iterm2" ||
    tp === "wezterm" ||
    tp === "warpterminal" ||
    tp === "vscode" ||
    xt.includes("iterm2") ||
    xt.includes("wezterm")
  ) {
    return "iterm2"
  }
  return "terminal_bell"
}

export interface DesktopNotificationPayload {
  readonly title?: string | undefined
  readonly body: string
  readonly id?: string | undefined
  readonly urgency?: "low" | "normal" | "critical" | undefined
}

export function buildDesktopNotificationSequence(
  payload: DesktopNotificationPayload,
  options: {
    readonly channel?: NotificationChannel | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly xtVersion?: string | undefined
    readonly multiplexerPassthrough?: boolean | undefined
  } = {}
): string {
  const env = options.env ?? process.env
  const channel: ResolvedNotificationChannel =
    options.channel && options.channel !== "auto"
      ? options.channel
      : detectNotificationChannel(env, options.xtVersion)

  if (channel === "disabled") return ""

  const title = stripTerminalControlChars(payload.title ?? "Psionic Code")
  const body = stripTerminalControlChars(payload.body)
  if (body.length === 0 && channel !== "terminal_bell") return ""

  if (channel === "terminal_bell") {
    return "\x07"
  }

  const shouldWrap =
    options.multiplexerPassthrough ?? (isTmuxEnvironment(env) || isScreenEnvironment(env))
  const maybeWrap = (seq: string): string => (shouldWrap ? wrapForMultiplexer(seq, env) : seq)

  if (channel === "iterm2") {
    const msg = title.length > 0 ? `${title}: ${body}` : body
    return maybeWrap(`\x1b]9;${msg}\x07`)
  }
  if (channel === "iterm2_with_bell") {
    const msg = title.length > 0 ? `${title}: ${body}` : body
    return `${maybeWrap(`\x1b]9;${msg}\x07`)}\x07`
  }
  if (channel === "kitty") {
    const safeId = stripTerminalControlChars(payload.id ?? "psionic").replace(/[^A-Za-z0-9._-]/g, "") || "psionic"
    const urgencyParam =
      payload.urgency === "critical" ? ":u=2" : payload.urgency === "low" ? ":u=0" : ""
    if (title.length > 0) {
      const part1 = maybeWrap(`\x1b]99;i=${safeId}:d=0:p=title${urgencyParam};${title}\x1b\\`)
      const part2 = maybeWrap(`\x1b]99;i=${safeId}:d=1:p=body${urgencyParam};${body}\x1b\\`)
      return `${part1}${part2}`
    }
    return maybeWrap(`\x1b]99;i=${safeId}:d=1:p=body${urgencyParam};${body}\x1b\\`)
  }
  // ghostty: OSC 777;notify;<title>;<body>
  const safeTitle = (title.length > 0 ? title : "Psionic Code").replaceAll(";", ":")
  const safeBody = body.replaceAll(";", ":")
  return maybeWrap(`\x1b]777;notify;${safeTitle};${safeBody}\x1b\\`)
}

export interface DesktopNotifierOptions {
  readonly channel?: NotificationChannel | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly xtVersion?: string | undefined
  readonly write?: ((sequence: string) => void) | undefined
  readonly isTTY?: boolean | undefined
  readonly onlyWhenBlurred?: boolean | undefined
  readonly minTurnDurationMs?: number | undefined
}

export class DesktopNotifier {
  private readonly env: Readonly<Record<string, string | undefined>>
  private readonly writeHook: ((sequence: string) => void) | undefined
  private readonly isTTY: boolean
  private readonly onlyWhenBlurred: boolean
  private readonly minTurnDurationMs: number
  private channel: NotificationChannel
  private xtVersion: string | undefined
  private focused = true

  constructor(options: DesktopNotifierOptions = {}) {
    this.env = options.env ?? process.env
    this.writeHook = options.write
    this.isTTY = options.isTTY ?? Boolean(process.stdout.isTTY)
    this.onlyWhenBlurred = options.onlyWhenBlurred ?? true
    this.minTurnDurationMs = Math.max(0, options.minTurnDurationMs ?? 10_000)
    this.channel = options.channel ?? "auto"
    this.xtVersion = options.xtVersion
  }

  setFocused(focused: boolean): void {
    this.focused = focused
  }

  isFocused(): boolean {
    return this.focused
  }

  setXtVersion(xtVersion: string | undefined): void {
    this.xtVersion = xtVersion
  }

  setChannel(channel: NotificationChannel): void {
    this.channel = channel
  }

  getResolvedChannel(): ResolvedNotificationChannel {
    return this.channel === "auto"
      ? detectNotificationChannel(this.env, this.xtVersion)
      : this.channel
  }

  notify(
    payload: DesktopNotificationPayload,
    options: { readonly force?: boolean | undefined } = {}
  ): boolean {
    if (!options.force && this.onlyWhenBlurred && this.focused) {
      return false
    }
    const seq = buildDesktopNotificationSequence(payload, {
      channel: this.channel,
      env: this.env,
      xtVersion: this.xtVersion
    })
    if (seq.length === 0) return false
    if (!this.isTTY && !this.writeHook) return false
    try {
      if (this.writeHook) {
        this.writeHook(seq)
      } else {
        process.stdout.write(seq)
      }
      return true
    } catch {
      return false
    }
  }

  notifyApprovalNeeded(toolName: string, options?: { readonly force?: boolean | undefined }): boolean {
    return this.notify(
      {
        title: "Psionic Code",
        body: `Approval needed for ${toolName}`,
        id: "psionic-approval",
        urgency: "critical"
      },
      options
    )
  }

  notifyTurnComplete(
    elapsedMs: number,
    summary?: string,
    options?: { readonly force?: boolean | undefined }
  ): boolean {
    if (!options?.force && elapsedMs < this.minTurnDurationMs) {
      return false
    }
    const seconds = Math.max(1, Math.round(elapsedMs / 1000))
    const body = summary && summary.trim().length > 0 ? summary : `Turn completed in ${seconds}s`
    return this.notify(
      {
        title: "Psionic Code",
        body,
        id: "psionic-turn",
        urgency: "normal"
      },
      options
    )
  }
}

// --- OSC 9;4 Native Terminal Tab Progress Controller ---

export type TabProgressState = "clear" | "normal" | "error" | "indeterminate" | "paused"

function parseSemverTuple(raw: string | undefined): readonly [number, number, number] | undefined {
  if (!raw) return undefined
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(raw)
  if (!m) return undefined
  const major = Number.parseInt(m[1]!, 10)
  const minor = Number.parseInt(m[2]!, 10)
  const patch = m[3] ? Number.parseInt(m[3], 10) : 0
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return undefined
  }
  return [major, minor, patch]
}

function isVersionAtLeast(
  actual: readonly [number, number, number] | undefined,
  min: readonly [number, number, number]
): boolean {
  if (!actual) return false
  if (actual[0] !== min[0]) return actual[0] > min[0]
  if (actual[1] !== min[1]) return actual[1] > min[1]
  return actual[2] >= min[2]
}

/**
 * Determine whether the active terminal supports native OSC 9;4 tab/taskbar progress bars.
 * Explicitly skips `WT_SESSION` (Windows Terminal) where raw OSC 9;4 sequences can linger
 * or conflict with shell integration.
 */
export function supportsOsc94Progress(
  env: Readonly<Record<string, string | undefined>> = process.env,
  xtVersion?: string
): boolean {
  const disabled = (env["PSIONIC_DISABLE_TAB_PROGRESS"] ?? "").trim().toLowerCase()
  if (disabled === "1" || disabled === "true" || disabled === "yes") return false
  if (env["WT_SESSION"] && env["WT_SESSION"].trim().length > 0) {
    return false
  }
  const term = (env["TERM"] ?? "").trim().toLowerCase()
  if (term === "dumb") return false

  if (env["ConEmuPID"] || env["ConEmuANSI"] === "ON") return true

  const tp = (env["TERM_PROGRAM"] ?? "").trim().toLowerCase()
  const lc = (env["LC_TERMINAL"] ?? "").trim().toLowerCase()
  const tpVer = env["TERM_PROGRAM_VERSION"] ?? env["LC_TERMINAL_VERSION"]
  const xt = (xtVersion ?? "").trim()
  const xtLower = xt.toLowerCase()

  if (tp === "ghostty" || env["GHOSTTY_RESOURCES_DIR"] || xtLower.includes("ghostty")) {
    const ver = parseSemverTuple(tpVer) ?? parseSemverTuple(xt)
    return ver === undefined ? true : isVersionAtLeast(ver, [1, 2, 0])
  }

  if (tp === "iterm.app" || tp === "iterm2" || lc === "iterm2" || xtLower.includes("iterm2")) {
    const ver = parseSemverTuple(tpVer) ?? parseSemverTuple(xt)
    return isVersionAtLeast(ver, [3, 6, 6])
  }

  if (tp === "wezterm" || tp === "mintty" || xtLower.includes("wezterm")) {
    return true
  }

  return false
}

export function buildOsc94ProgressSequence(
  state: TabProgressState,
  percent?: number,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly multiplexerPassthrough?: boolean | undefined
  } = {}
): string {
  const env = options.env ?? process.env
  const clampedPct =
    percent === undefined || !Number.isFinite(percent)
      ? 0
      : Math.max(0, Math.min(100, Math.round(percent)))

  let osc: string
  switch (state) {
    case "clear":
      osc = "\x1b]9;4;0;\x07"
      break
    case "normal":
      osc = `\x1b]9;4;1;${clampedPct}\x07`
      break
    case "error":
      osc = `\x1b]9;4;2;${clampedPct}\x07`
      break
    case "indeterminate":
      osc = "\x1b]9;4;3;\x07"
      break
    case "paused":
      osc = `\x1b]9;4;4;${clampedPct}\x07`
      break
  }

  const shouldWrap =
    options.multiplexerPassthrough ?? (isTmuxEnvironment(env) || isScreenEnvironment(env))
  return shouldWrap ? wrapForMultiplexer(osc, env) : osc
}

export interface TabProgressControllerOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly xtVersion?: string | undefined
  readonly supported?: boolean | undefined
  readonly write?: ((sequence: string) => void) | undefined
  readonly isTTY?: boolean | undefined
}

export class TabProgressController {
  private readonly env: Readonly<Record<string, string | undefined>>
  private readonly writeHook: ((sequence: string) => void) | undefined
  private readonly isTTY: boolean
  private readonly explicitSupported: boolean | undefined
  private xtVersion: string | undefined
  private lastState: TabProgressState = "clear"
  private lastPercent: number | undefined

  constructor(options: TabProgressControllerOptions = {}) {
    this.env = options.env ?? process.env
    this.xtVersion = options.xtVersion
    this.explicitSupported = options.supported
    this.writeHook = options.write
    this.isTTY = options.isTTY ?? Boolean(process.stdout.isTTY)
  }

  setXtVersion(xtVersion: string | undefined): void {
    this.xtVersion = xtVersion
  }

  isSupported(): boolean {
    if (this.explicitSupported !== undefined) return this.explicitSupported
    return supportsOsc94Progress(this.env, this.xtVersion)
  }

  private emit(state: TabProgressState, percent?: number): boolean {
    if (!this.isSupported()) return false
    if (!this.isTTY && !this.writeHook) return false
    const normalizedPct =
      state === "clear" || state === "indeterminate"
        ? undefined
        : Math.max(0, Math.min(100, Math.round(percent ?? 0)))
    if (state === this.lastState && normalizedPct === this.lastPercent) {
      return true
    }
    this.lastState = state
    this.lastPercent = normalizedPct
    const seq = buildOsc94ProgressSequence(state, normalizedPct, { env: this.env })
    try {
      if (this.writeHook) {
        this.writeHook(seq)
      } else {
        process.stdout.write(seq)
      }
      return true
    } catch {
      return false
    }
  }

  setIndeterminate(): boolean {
    return this.emit("indeterminate")
  }

  setProgress(percent: number): boolean {
    return this.emit("normal", percent)
  }

  setError(percent = 100): boolean {
    return this.emit("error", percent)
  }

  setPaused(percent = 0): boolean {
    return this.emit("paused", percent)
  }

  clear(): boolean {
    return this.emit("clear")
  }

  getLastState(): { readonly state: TabProgressState; readonly percent?: number | undefined } {
    return { state: this.lastState, percent: this.lastPercent }
  }

  dispose(): void {
    if (this.lastState !== "clear") {
      this.clear()
    }
  }
}

// --- Kitty Keyboard Protocol Allowlist & modifyOtherKeys (>4;2m) ---

export const KITTY_KEYBOARD_ALLOWLIST: ReadonlySet<string> = new Set([
  "ghostty",
  "kitty",
  "iterm.app",
  "iterm2",
  "wezterm",
  "alacritty",
  "foot",
  "contour",
  "rio",
  "warp",
  "warpterminal",
  "vscode",
  "zed",
  "tabby",
  "konsole"
])

export const KITTY_KEYBOARD_ENABLE = "\x1b[<u\x1b[>5u"
export const KITTY_KEYBOARD_DISABLE = "\x1b[<u"
export const MODIFY_OTHER_KEYS_ENABLE = "\x1b[>4;2m"
export const MODIFY_OTHER_KEYS_DISABLE = "\x1b[>4;0m"

/**
 * Guard Kitty CSI-u keyboard protocol behind a known-good terminal allowlist so
 * legacy/SSH/Apple Terminal sessions never receive stray CSI-u escape sequences.
 */
export function supportsKittyKeyboardProtocol(
  env: Readonly<Record<string, string | undefined>> = process.env,
  xtVersion?: string
): boolean {
  const override = (env["PSIONIC_KITTY_KEYBOARD"] ?? "").trim().toLowerCase()
  if (override === "0" || override === "false" || override === "off" || override === "no") {
    return false
  }
  if (override === "1" || override === "true" || override === "on" || override === "yes") {
    return true
  }

  const term = (env["TERM"] ?? "").trim().toLowerCase()
  if (term === "dumb") return false

  const tp = (env["TERM_PROGRAM"] ?? "").trim().toLowerCase()
  if (tp === "apple_terminal") return false

  // Inside tmux/screen, Kitty CSI u requires explicit extended-keys support; prefer modifyOtherKeys unless XTVERSION confirms a native Kitty outer terminal.
  const xt = (xtVersion ?? "").trim().toLowerCase()
  if (isTmuxEnvironment(env) || isScreenEnvironment(env)) {
    return false
  }

  if (env["KITTY_WINDOW_ID"] || env["GHOSTTY_RESOURCES_DIR"]) {
    return true
  }
  if (KITTY_KEYBOARD_ALLOWLIST.has(tp)) {
    return true
  }
  const lc = (env["LC_TERMINAL"] ?? "").trim().toLowerCase()
  if (KITTY_KEYBOARD_ALLOWLIST.has(lc)) {
    return true
  }
  if (
    term === "xterm-kitty" ||
    term === "xterm-ghostty" ||
    term === "alacritty" ||
    term.startsWith("foot")
  ) {
    return true
  }
  for (const name of KITTY_KEYBOARD_ALLOWLIST) {
    if (xt.includes(name)) return true
  }
  return false
}

export interface KeyboardProtocolConfig {
  readonly useKittyKeyboard: boolean
  readonly useModifyOtherKeys: boolean
  readonly enableSequence: string
  readonly disableSequence: string
}

export function resolveKeyboardProtocolConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  xtVersion?: string
): KeyboardProtocolConfig {
  const term = (env["TERM"] ?? "").trim().toLowerCase()
  if (term === "dumb") {
    return {
      useKittyKeyboard: false,
      useModifyOtherKeys: false,
      enableSequence: "",
      disableSequence: ""
    }
  }
  if (supportsKittyKeyboardProtocol(env, xtVersion)) {
    return {
      useKittyKeyboard: true,
      useModifyOtherKeys: false,
      enableSequence: KITTY_KEYBOARD_ENABLE,
      disableSequence: KITTY_KEYBOARD_DISABLE
    }
  }
  return {
    useKittyKeyboard: false,
    useModifyOtherKeys: true,
    enableSequence: MODIFY_OTHER_KEYS_ENABLE,
    disableSequence: MODIFY_OTHER_KEYS_DISABLE
  }
}

// --- XTVERSION + DA1 Sentinel Terminal Capability Probe ---

export const XTVERSION_QUERY = "\x1b[>0q"
export const DA1_QUERY = "\x1b[c"
export const TERMINAL_CAPABILITY_PROBE_SEQUENCE = `${XTVERSION_QUERY}${DA1_QUERY}`

export interface ParsedXtVersion {
  readonly raw: string
  readonly name?: string | undefined
  readonly version?: string | undefined
}

/**
 * Parse a terminal's `XTVERSION` DCS response (`ESC P > | <info> ESC \` or 8-bit `0x90 ... 0x9c`).
 */
export function parseXtVersionResponse(buffer: string): ParsedXtVersion | undefined {
  const match = /(?:\x1bP|\x90)>\|([^\x1b\x9c\x07]+?)(?:\x1b\\|\x9c|\x07)/.exec(buffer)
  if (!match) return undefined
  const raw = match[1]!.trim()
  if (raw.length === 0) return undefined

  // Patterns: `xterm.js(5.5.0)`, `kitty(0.36.0)`, `XTerm(390)`
  const parenMatch = /^([A-Za-z0-9._-]+)\(([^)]+)\)/.exec(raw)
  if (parenMatch) {
    return {
      raw,
      name: parenMatch[1]!,
      version: parenMatch[2]!.trim()
    }
  }
  // Patterns: `ghostty 1.2.3`, `iTerm2 3.6.6`, `tmux 3.5a`, `WezTerm 20240203`
  const spaceMatch = /^([A-Za-z0-9._-]+)\s+([^\s]+)/.exec(raw)
  if (spaceMatch) {
    return {
      raw,
      name: spaceMatch[1]!,
      version: spaceMatch[2]!.trim()
    }
  }
  return { raw, name: raw }
}

/**
 * Parse a terminal's Primary Device Attributes (`DA1`) response (`ESC [ ? <n;n;...> c`).
 */
export function parseDa1Response(buffer: string): ReadonlyArray<number> | undefined {
  const match = /(?:\x1b\[|\x9b)\?([0-9;]*)c/.exec(buffer)
  if (!match) return undefined
  const rawParams = match[1] ?? ""
  if (rawParams.length === 0) return []
  return rawParams
    .split(";")
    .map((p) => Number.parseInt(p, 10))
    .filter((n) => Number.isFinite(n))
}

export interface TerminalCapabilityProbeResult {
  readonly responded: boolean
  readonly rawXtVersion?: string | undefined
  readonly terminalName?: string | undefined
  readonly terminalVersion?: string | undefined
  readonly da1Params?: ReadonlyArray<number> | undefined
  readonly isXtermJs: boolean
  readonly supportsOsc8: boolean
  readonly supportsKittyKeyboard: boolean
  readonly supportsOsc94: boolean
}

export interface ProbeTerminalCapabilitiesOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly timeoutMs?: number | undefined
  readonly stdin?: {
    readonly isTTY?: boolean | undefined
    readonly isRaw?: boolean | undefined
    readonly setRawMode?: ((mode: boolean) => void) | undefined
    readonly resume?: (() => void) | undefined
    readonly pause?: (() => void) | undefined
    readonly on: (event: "data", listener: (chunk: Buffer | string) => void) => void
    readonly off: (event: "data", listener: (chunk: Buffer | string) => void) => void
  } | undefined
  readonly write?: ((sequence: string) => void) | undefined
  readonly isStdoutTTY?: boolean | undefined
}

/**
 * Send `XTVERSION` (`CSI > 0 q`) immediately followed by a `DA1` (`CSI c`) sentinel.
 * Because virtually every VT-compatible terminal replies to `DA1` right after processing
 * (or ignoring) `XTVERSION`, the probe completes in a single RTT with zero timeout hang
 * even over SSH where `TERM_PROGRAM` is stripped.
 */
export function probeTerminalCapabilities(
  options: ProbeTerminalCapabilitiesOptions = {}
): Promise<TerminalCapabilityProbeResult> {
  const env = options.env ?? process.env
  const stdin = options.stdin ?? process.stdin
  const isInputTty = options.stdin ? (options.stdin.isTTY ?? true) : Boolean(process.stdin.isTTY)
  const isOutputTty = options.isStdoutTTY ?? Boolean(options.write || process.stdout.isTTY)
  const timeoutMs = Math.max(20, Math.floor(options.timeoutMs ?? 150))

  const buildResult = (buffer: string): TerminalCapabilityProbeResult => {
    const xt = parseXtVersionResponse(buffer)
    const da1 = parseDa1Response(buffer)
    const responded = xt !== undefined || da1 !== undefined
    const rawXt = xt?.raw
    const isXtermJs = Boolean(
      rawXt && rawXt.toLowerCase().includes("xterm.js")
    )
    return {
      responded,
      ...(rawXt !== undefined ? { rawXtVersion: rawXt } : {}),
      ...(xt?.name !== undefined ? { terminalName: xt.name } : {}),
      ...(xt?.version !== undefined ? { terminalVersion: xt.version } : {}),
      ...(da1 !== undefined ? { da1Params: da1 } : {}),
      isXtermJs,
      supportsOsc8: supportsOsc8Hyperlinks(env, rawXt),
      supportsKittyKeyboard: supportsKittyKeyboardProtocol(env, rawXt),
      supportsOsc94: supportsOsc94Progress(env, rawXt)
    }
  }

  if (!isInputTty || !isOutputTty || (env["TERM"] ?? "").trim().toLowerCase() === "dumb") {
    return Promise.resolve(buildResult(""))
  }

  return new Promise<TerminalCapabilityProbeResult>((resolve) => {
    let buffer = ""
    let settled = false
    const wasRaw = Boolean(stdin.isRaw)
    let toggledRaw = false

    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      stdin.off("data", onData)
      if (toggledRaw && !wasRaw) {
        try {
          stdin.setRawMode?.(false)
        } catch {
          // Best-effort restore
        }
      }
      resolve(buildResult(buffer))
    }

    const onData = (chunk: Buffer | string): void => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8")
      // Cap buffer to prevent unbounded growth from noisy stdin.
      if (buffer.length > 4096) {
        buffer = buffer.slice(-4096)
      }
      if (parseDa1Response(buffer) !== undefined) {
        finish()
      }
    }

    const timer = setTimeout(finish, timeoutMs)
    timer.unref?.()

    try {
      if (!wasRaw && typeof stdin.setRawMode === "function") {
        stdin.setRawMode(true)
        toggledRaw = true
      }
      stdin.resume?.()
      stdin.on("data", onData)
      if (options.write) {
        options.write(TERMINAL_CAPABILITY_PROBE_SEQUENCE)
      } else {
        process.stdout.write(TERMINAL_CAPABILITY_PROBE_SEQUENCE)
      }
    } catch {
      finish()
    }
  })
}

// --- Unified Clipboard (!SSH_CONNECTION native -> tmux load-buffer -> OSC 52) ---

export function isSshSession(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return Boolean(
    (env["SSH_CONNECTION"] && env["SSH_CONNECTION"].trim().length > 0) ||
      (env["SSH_TTY"] && env["SSH_TTY"].trim().length > 0) ||
      (env["SSH_CLIENT"] && env["SSH_CLIENT"].trim().length > 0)
  )
}

export type ClipboardCopyMethod = "native" | "tmux" | "osc52" | "none"

export interface UnifiedClipboardResult {
  readonly ok: boolean
  readonly method: ClipboardCopyMethod
  readonly bytes: number
  readonly truncated?: boolean | undefined
  readonly command?: string | undefined
}

export interface UnifiedClipboardOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly write?: ((sequence: string) => void) | undefined
  readonly isTTY?: boolean | undefined
  readonly maxOsc52Bytes?: number | undefined
  readonly timeoutMs?: number | undefined
  /** Injectable sync executor for deterministic testing. */
  readonly execFileSyncImpl?: ((
    file: string,
    args: ReadonlyArray<string>,
    options: {
      readonly input: string
      readonly timeout: number
      readonly env: Readonly<Record<string, string | undefined>>
      readonly stdio: ["pipe", "ignore", "ignore"]
    }
  ) => void) | undefined
}

function getNativeClipboardCommands(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>
): ReadonlyArray<readonly [string, ReadonlyArray<string>]> {
  if (platform === "darwin") {
    return [["pbcopy", []]]
  }
  if (platform === "win32") {
    return [["clip", []]]
  }
  const cmds: Array<readonly [string, ReadonlyArray<string>]> = []
  if (env["WAYLAND_DISPLAY"] && env["WAYLAND_DISPLAY"].trim().length > 0) {
    cmds.push(["wl-copy", []])
  }
  cmds.push(["xclip", ["-selection", "clipboard"]])
  cmds.push(["xsel", ["--clipboard", "--input"]])
  return cmds
}

/**
 * Copy text to the user's clipboard via a safe 3-tier fallback chain:
 *   1. Native OS clipboard (`pbcopy` / `wl-copy` / `xclip` / `xsel` / `clip`) —
 *      strictly skipped when `SSH_CONNECTION` / `SSH_TTY` / `SSH_CLIENT` is set!
 *   2. `tmux load-buffer [-w] -` when inside `TMUX` (omits `-w` on iTerm2 + SSH
 *      to avoid iTerm2's OSC-52 double-wrap crash).
 *   3. OSC 52 terminal clipboard escape sequence (with tmux DCS passthrough and
 *      74,994-byte UTF-8-safe cap).
 */
export function copyToClipboardUnified(
  text: string,
  options: UnifiedClipboardOptions = {}
): UnifiedClipboardResult {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const timeout = Math.max(50, Math.floor(options.timeoutMs ?? 1_500))
  const bytes = Buffer.byteLength(text, "utf8")

  const runExec =
    options.execFileSyncImpl ??
    ((file, args, opts) => {
      execFileSync(file, [...args], {
        input: opts.input,
        timeout: opts.timeout,
        env: opts.env as NodeJS.ProcessEnv,
        stdio: opts.stdio
      })
    })

  // Tier 1: Native OS clipboard ONLY when local (!SSH_CONNECTION)
  const ssh = isSshSession(env)
  if (!ssh) {
    for (const [cmd, args] of getNativeClipboardCommands(platform, env)) {
      try {
        runExec(cmd, args, {
          input: text,
          timeout,
          env,
          stdio: ["pipe", "ignore", "ignore"]
        })
        return { ok: true, method: "native", bytes, command: cmd }
      } catch {
        // Try next native tool
      }
    }
  }

  // Tier 2: tmux load-buffer when inside TMUX
  if (isTmuxEnvironment(env)) {
    const tp = (env["TERM_PROGRAM"] ?? "").trim().toLowerCase()
    const lc = (env["LC_TERMINAL"] ?? "").trim().toLowerCase()
    const isItermOverSsh = ssh && (tp === "iterm.app" || tp === "iterm2" || lc === "iterm2")
    const tmuxArgs = isItermOverSsh ? ["load-buffer", "-"] : ["load-buffer", "-w", "-"]
    try {
      runExec("tmux", tmuxArgs, {
        input: text,
        timeout,
        env,
        stdio: ["pipe", "ignore", "ignore"]
      })
      return { ok: true, method: "tmux", bytes, command: `tmux ${tmuxArgs.join(" ")}` }
    } catch {
      // Fall through to OSC 52
    }
  }

  // Tier 3: OSC 52 escape sequence fallback
  const maxOsc52Bytes = options.maxOsc52Bytes ?? DEFAULT_OSC52_MAX_BYTES
  const ok = writeOsc52Clipboard(text, {
    env,
    maxBytes: maxOsc52Bytes,
    write: options.write,
    isTTY: options.isTTY
  })
  if (ok) {
    return {
      ok: true,
      method: "osc52",
      bytes: Math.min(bytes, maxOsc52Bytes),
      ...(bytes > maxOsc52Bytes ? { truncated: true } : {})
    }
  }

  return { ok: false, method: "none", bytes: 0 }
}
