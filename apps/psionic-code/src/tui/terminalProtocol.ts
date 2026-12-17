/**
 * Layer 7 — Terminal protocol & `@opentui/core@0.9.18` clipboard/selection helpers:
 * - Native `createClipboard` (`createHostClipboard` + `createRendererClipboardAdapter`,
 *   supporting `image/png` + `text/plain`) + backward-compatible `copyToClipboardUnified`
 * - `plainClick` (`selection.behavior === "cell"`), `clickedLink`, multi-click-safe
 *   `copySelection`, and Kitty non-Latin `baseCode` `Ctrl+C` selection handling
 * - Dual screen mode resolution, OSC 0 title controller, `DesktopNotifier`,
 *   `TabProgressController`, `StderrInterceptor`, OSC 8 links, and `XTVERSION` + `DA1` probe
 */
import { execFileSync } from "node:child_process"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  ClipboardTarget, createClipboard, createHostClipboard, createRendererClipboardAdapter,
  decodePasteBytes, stripAnsiSequences,
  type CliRenderer, type ClipboardService as CoreClipboardService, type HostClipboardOptions,
  type HostClipboardService, type MouseEvent, type RendererClipboardBoundary, type SelectionBehavior
} from "@opentui/core"
import type { PreferenceTuiScreenMode } from "../chat/preferences.ts"

export type TuiScreenModePreference = PreferenceTuiScreenMode
export type OpenTuiScreenMode = "alternate-screen" | "split-footer"

export const MIN_FULLSCREEN_COLUMNS = 60
export const DEFAULT_SPLIT_FOOTER_HEIGHT = 10
export const DEFAULT_OSC52_MAX_BYTES = 74_994

const OSC8_PREFIX = "\x1b]8;;"
const OSC8_ST = "\x1b\\"
const ALLOWED_OSC8_SCHEMES = new Set(["http:", "https:", "file:", "mailto:"])

export function parseTuiScreenModePreference(raw: string | undefined): TuiScreenModePreference | undefined {
  if (!raw) return undefined
  const n = raw.trim().toLowerCase()
  if (n === "fullscreen" || n === "full" || n === "alt" || n === "alternate" || n === "alternate-screen") return "fullscreen"
  if (n === "classic" || n === "split-footer" || n === "split" || n === "inline" || n === "scrollback") return "classic"
  return undefined
}

export function preferenceToOpenTuiScreenMode(mode: TuiScreenModePreference): OpenTuiScreenMode {
  return mode === "classic" ? "split-footer" : "alternate-screen"
}

export interface TmuxProbeOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly timeoutMs?: number | undefined
  readonly execFileSyncImpl?: ((
    file: string, args: ReadonlyArray<string>,
    options: { readonly encoding: "utf8"; readonly timeout: number; readonly env: Readonly<Record<string, string | undefined>>; readonly stdio: ["ignore", "pipe", "ignore"] }
  ) => string) | undefined
}

function runTmuxQuery(args: ReadonlyArray<string>, options: TmuxProbeOptions): string | undefined {
  const env = options.env ?? process.env
  if (!(env["TMUX"] ?? "").trim()) return undefined
  const timeout = Math.max(50, Math.floor(options.timeoutMs ?? 250))
  const run = options.execFileSyncImpl ?? ((file, a, opts) =>
    execFileSync(file, [...a], { encoding: opts.encoding, timeout: opts.timeout, env: opts.env as NodeJS.ProcessEnv, stdio: opts.stdio }))
  try {
    return run("tmux", args, { encoding: "utf8", timeout, env, stdio: ["ignore", "pipe", "ignore"] }).trim()
  } catch {
    return undefined
  }
}

export function probeTmuxControlModeSync(options: TmuxProbeOptions = {}): boolean {
  return runTmuxQuery(["display-message", "-p", "#{client_control_mode}"], options) === "1"
}

export function probeTmuxMouseOptionSync(options: TmuxProbeOptions = {}): boolean | undefined {
  const out = runTmuxQuery(["show-options", "-gv", "mouse"], options)?.toLowerCase()
  return out === "on" ? true : out === "off" ? false : undefined
}

export function maybeGetTmuxMouseHint(options: {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly probeMouse?: (() => boolean | undefined) | undefined
} = {}): string | undefined {
  const env = options.env ?? process.env
  if (!(env["TMUX"] ?? "").trim()) return undefined
  const enabled = options.probeMouse ? options.probeMouse() : probeTmuxMouseOptionSync({ env })
  return enabled === false ? "tmux mouse support is off — run 'tmux set -g mouse on' to enable wheel scrolling and text selection" : undefined
}

export function detectIncompatibleFullscreenReason(options: {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly columns?: number | undefined
  readonly probeTmuxControlMode?: boolean | (() => boolean) | undefined
} = {}): string | undefined {
  const env = options.env ?? process.env
  if ((env["TERM"] ?? "").trim().toLowerCase() === "dumb") return "TERM=dumb does not support alternate-screen fullscreen"
  const tp = (env["TERM_PROGRAM"] ?? "").trim(), tmux = (env["TMUX"] ?? "").trim()
  const cc = (env["TMUX_CC"] ?? env["ITERM_TMUX_CC"] ?? "").trim()
  if (cc === "1" || cc.toLowerCase() === "true" || tmux.includes("-CC") || ((tp === "iTerm.app" || tp === "iTerm2") && tmux.length > 0)) {
    return "tmux -CC / iTerm2 tmux control mode detected"
  }
  if (tmux.length > 0 && options.probeTmuxControlMode !== false) {
    const isCc = typeof options.probeTmuxControlMode === "function" ? options.probeTmuxControlMode() : probeTmuxControlModeSync({ env })
    if (isCc) return "tmux -CC control mode detected via tmux display-message"
  }
  const cols = options.columns
  if (typeof cols === "number" && Number.isFinite(cols) && cols > 0 && cols < MIN_FULLSCREEN_COLUMNS) {
    return `narrow terminal pane (${cols} cols < ${MIN_FULLSCREEN_COLUMNS})`
  }
  return undefined
}

export interface ResolveTuiScreenModeOptions {
  readonly cliMode?: TuiScreenModePreference | undefined
  readonly preferenceMode?: TuiScreenModePreference | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly columns?: number | undefined
  readonly probeTmuxControlMode?: boolean | (() => boolean) | undefined
}
export interface ResolvedTuiScreenMode {
  readonly preference: TuiScreenModePreference; readonly screenMode: OpenTuiScreenMode
  readonly source: "cli" | "env" | "preference" | "auto-fallback" | "default"; readonly fallbackReason?: string | undefined
}

export function resolveTuiScreenMode(options: ResolveTuiScreenModeOptions = {}): ResolvedTuiScreenMode {
  const env = options.env ?? process.env
  const columns = options.columns ?? (process.stdout.isTTY ? process.stdout.columns : undefined)
  if (options.cliMode !== undefined) return { preference: options.cliMode, screenMode: preferenceToOpenTuiScreenMode(options.cliMode), source: "cli" }
  const envPref = parseTuiScreenModePreference(env["PSIONIC_TUI_MODE"])
  if (envPref !== undefined) return { preference: envPref, screenMode: preferenceToOpenTuiScreenMode(envPref), source: "env" }
  if (options.preferenceMode === "classic") return { preference: "classic", screenMode: "split-footer", source: "preference" }
  const fallbackReason = detectIncompatibleFullscreenReason({ env, columns, probeTmuxControlMode: options.probeTmuxControlMode })
  if (fallbackReason !== undefined) return { preference: "classic", screenMode: "split-footer", source: "auto-fallback", fallbackReason }
  if (options.preferenceMode === "fullscreen") return { preference: "fullscreen", screenMode: "alternate-screen", source: "preference" }
  return { preference: "fullscreen", screenMode: "alternate-screen", source: "default" }
}

export function shouldEnableMouseCapture(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const disabled = (env["PSIONIC_DISABLE_MOUSE"] ?? "").trim().toLowerCase()
  if (disabled === "1" || disabled === "true" || disabled === "yes") return false
  return (env["TERM"] ?? "").trim().toLowerCase() !== "dumb"
}

export function isOsc8Enabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const disabled = (env["PSIONIC_DISABLE_OSC8"] ?? "").trim().toLowerCase()
  if (disabled === "1" || disabled === "true" || disabled === "yes") return false
  if (env["NO_COLOR"] !== undefined && env["NO_COLOR"] !== "") return false
  return (env["TERM"] ?? "").trim().toLowerCase() !== "dumb"
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true
  }
  return false
}

export function sanitizeOsc8Url(rawUrl: string): string | undefined {
  if (!rawUrl || hasControlCharacters(rawUrl)) return undefined
  const trimmed = rawUrl.trim()
  if (!trimmed || /\s/.test(trimmed)) return undefined
  try {
    const parsed = new URL(trimmed)
    return ALLOWED_OSC8_SCHEMES.has(parsed.protocol.toLowerCase()) && !hasControlCharacters(parsed.href) ? trimmed : undefined
  } catch {
    return undefined
  }
}

export interface Osc8Options {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly enabled?: boolean | undefined
  readonly id?: string | undefined
}

const KNOWN_OSC8_TERMINALS = [
  "ghostty", "kitty", "iterm.app", "iterm2", "wezterm", "alacritty", "hyper",
  "vscode", "warpterminal", "rio", "foot", "contour", "tabby", "zed", "konsole"
] as const

export function supportsOsc8Hyperlinks(env: Readonly<Record<string, string | undefined>> = process.env, xtVersion?: string): boolean {
  if (!isOsc8Enabled(env)) return false
  const force = (env["FORCE_HYPERLINK"] ?? "").trim().toLowerCase()
  if (force === "1" || force === "true" || force === "yes") return true
  if (force === "0" || force === "false" || force === "no") return false
  if (env["KITTY_WINDOW_ID"] || env["GHOSTTY_RESOURCES_DIR"] || env["WT_SESSION"]) return true
  const tp = (env["TERM_PROGRAM"] ?? "").trim().toLowerCase(), lc = (env["LC_TERMINAL"] ?? "").trim().toLowerCase()
  const term = (env["TERM"] ?? "").trim().toLowerCase(), xt = (xtVersion ?? "").trim().toLowerCase()
  if (
    KNOWN_OSC8_TERMINALS.includes(tp as (typeof KNOWN_OSC8_TERMINALS)[number]) ||
    KNOWN_OSC8_TERMINALS.includes(lc as (typeof KNOWN_OSC8_TERMINALS)[number]) ||
    term.includes("kitty") || term.includes("ghostty") || term.startsWith("foot") || term.includes("alacritty") ||
    KNOWN_OSC8_TERMINALS.some((k) => xt.includes(k))
  ) return true
  const vte = Number.parseInt((env["VTE_VERSION"] ?? "").trim(), 10)
  return Number.isFinite(vte) && vte >= 5000
}

export function formatOsc8Link(url: string, label: string, options: Osc8Options = {}): string {
  if (!(options.enabled ?? isOsc8Enabled(options.env))) return label
  const safeUrl = sanitizeOsc8Url(url)
  if (!safeUrl) return label
  const rawId = options.id?.trim()
  const safeId = rawId && !hasControlCharacters(rawId) ? rawId.replace(/[;:=\s]/g, "_").slice(0, 64) : undefined
  const open = safeId ? `\x1b]8;id=${safeId};${safeUrl}${OSC8_ST}` : `${OSC8_PREFIX}${safeUrl}${OSC8_ST}`
  return `${open}${label}${OSC8_PREFIX}${OSC8_ST}`
}

function resolveWorkspaceTargetUrl(target: string, cwd?: string): string | undefined {
  const trimmed = target.trim()
  if (!trimmed || hasControlCharacters(trimmed)) return undefined
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return sanitizeOsc8Url(trimmed)
  if (!cwd) return undefined
  const fileOnly = trimmed.replace(/:(\d+)(?::(\d+))?$/, "")
  if (!fileOnly || fileOnly.startsWith("#")) return undefined
  try { return sanitizeOsc8Url(pathToFileURL(path.resolve(cwd, fileOnly)).href) } catch { return undefined }
}

function splitTrailingUrlPunctuation(raw: string): readonly [string, string] {
  let url = raw, trailing = ""
  while (url.length > 0) {
    const last = url[url.length - 1]!
    if (last === "." || last === "," || last === ";" || last === ":" || last === "!" || last === "?") {
      trailing = last + trailing; url = url.slice(0, -1); continue
    }
    if (last === ")" && (url.match(/\)/g) ?? []).length > (url.match(/\(/g) ?? []).length) {
      trailing = last + trailing; url = url.slice(0, -1); continue
    }
    break
  }
  return [url, trailing]
}

const MARKDOWN_LINK_RE = /\[([^\]]+)\]\(([^)\n]+)\)/g
const EXISTING_OSC8_RE = /\x1b\]8;;[^\x00-\x1f\x7f-\x9f]+\x1b\\[^\x1b]*?\x1b\]8;;\x1b\\/g
const BARE_URL_RE = /\b(?:https?|file):\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*/g
const WORKSPACE_FILE_RE = /(^|[\s(`"'[])((?:\.\.?\/)?(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,10}(?::\d+(?::\d+)?)?)/g

function annotateLineOsc8(line: string, cwd: string | undefined): string {
  const placeholders: Array<string> = []
  const stash = (rendered: string): string => { const tok = `\uE000OSC8_${placeholders.length}\uE001`; placeholders.push(rendered); return tok }
  let out = line.replace(EXISTING_OSC8_RE, (existing) => stash(existing))
  out = out.replace(MARKDOWN_LINK_RE, (full, label: string, rawTarget: string) => {
    const url = resolveWorkspaceTargetUrl(rawTarget, cwd)
    return url ? stash(formatOsc8Link(url, label, { enabled: true })) : (hasControlCharacters(rawTarget) ? label : full)
  })
  out = out.replace(BARE_URL_RE, (match) => {
    const [url, trailing] = splitTrailingUrlPunctuation(match)
    const safeUrl = sanitizeOsc8Url(url)
    return safeUrl ? `${stash(formatOsc8Link(safeUrl, url, { enabled: true }))}${trailing}` : match
  })
  if (cwd) {
    out = out.replace(WORKSPACE_FILE_RE, (full, prefix: string, fileRef: string) => {
      if (fileRef.includes("\uE000")) return full
      const url = resolveWorkspaceTargetUrl(fileRef, cwd)
      return url ? `${prefix}${stash(formatOsc8Link(url, fileRef, { enabled: true }))}` : full
    })
  }
  return placeholders.length === 0 ? out : out.replace(/\uE000OSC8_(\d+)\uE001/g, (_m, i: string) => placeholders[Number.parseInt(i, 10)] ?? "")
}

export function annotateOsc8Hyperlinks(text: string, cwd?: string, options: Osc8Options = {}): string {
  if (!(options.enabled ?? isOsc8Enabled(options.env)) || !text) return text
  let inCodeFence = false
  return text.split("\n").map((line) => {
    const t = line.trimStart()
    if (t.startsWith("```") || t.startsWith("~~~")) { inCodeFence = !inCodeFence; return line }
    return inCodeFence ? line : annotateLineOsc8(line, cwd)
  }).join("\n")
}

// --- Stderr Interceptor ---

export interface StderrCaptureEntry { readonly timestamp: number; readonly text: string }
export interface StderrInterceptorOptions {
  readonly stream?: Pick<NodeJS.WriteStream, "write"> | undefined
  readonly maxEntries?: number | undefined; readonly maxBytes?: number | undefined
  readonly onLine?: ((line: string) => void) | undefined; readonly onCapture?: ((text: string) => void) | undefined
}

export function stripAnsiControlSequences(text: string): string {
  return stripAnsiSequences(text).replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
}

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

  isActive(): boolean { return this.active }

  install(): void {
    if (this.active) return
    this.originalWrite = this.stream.write as NodeJS.WriteStream["write"]
    this.active = true
    const intercepted = (
      chunk: string | Uint8Array,
      encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
      maybeCb?: (err?: Error | null) => void
    ): boolean => {
      const enc: BufferEncoding = typeof encodingOrCb === "string" ? encodingOrCb : "utf8"
      const cb = typeof encodingOrCb === "function" ? encodingOrCb : maybeCb
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString(enc)
      this.recordChunk(text)
      cb?.(null)
      return true
    }
    this.stream.write = intercepted as typeof this.stream.write
  }

  private pushLine(rawLine: string): void {
    const clean = stripAnsiControlSequences(rawLine.replace(/\r/g, ""))
    if (!clean) return
    this.entries.push({ timestamp: Date.now(), text: clean })
    this.bufferedBytes += Buffer.byteLength(clean, "utf8")
    while (this.entries.length > this.maxEntries || (this.entries.length > 1 && this.bufferedBytes > this.maxBytes)) {
      const dropped = this.entries.shift()
      if (!dropped) break
      this.bufferedBytes = Math.max(0, this.bufferedBytes - Buffer.byteLength(dropped.text, "utf8"))
      this.droppedCount += 1
    }
    try { this.onLine?.(clean) } catch {}
  }

  private recordChunk(text: string): void {
    if (!text) return
    this.totalBytesCaptured += Buffer.byteLength(text, "utf8")
    try { this.onCapture?.(text) } catch {}
    this.pendingLine += text
    const parts = this.pendingLine.split("\n")
    this.pendingLine = parts.pop() ?? ""
    for (const part of parts) this.pushLine(part)
  }

  flushPendingLine(): void {
    if (this.pendingLine.length > 0) { const rem = this.pendingLine; this.pendingLine = ""; this.pushLine(rem) }
  }
  writeDirect(text: string): boolean { return this.originalWrite ? this.originalWrite.call(this.stream, text) : this.stream.write(text) }
  getEntries(): ReadonlyArray<StderrCaptureEntry> { return this.entries }
  getLines(): ReadonlyArray<string> { return this.entries.map((e) => e.text) }
  getDroppedCount(): number { return this.droppedCount }
  getTotalBytesCaptured(): number { return this.totalBytesCaptured }
  clear(): void { this.entries.length = 0; this.bufferedBytes = 0; this.pendingLine = "" }
  dispose(): void {
    if (!this.active) return
    this.flushPendingLine()
    if (this.originalWrite !== undefined) { this.stream.write = this.originalWrite; this.originalWrite = undefined }
    this.active = false
  }
}

// --- OSC 52, Multiplexer Passthrough & OSC 0 Title Controller ---

export interface Osc52Options {
  readonly target?: "c" | "p" | "s" | undefined; readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly tmuxPassthrough?: boolean | undefined; readonly maxBytes?: number | undefined; readonly terminator?: "st" | "bel" | undefined
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  const limit = Math.max(0, Math.floor(maxBytes))
  if (limit === 0) return ""
  const buf = Buffer.from(text, "utf8")
  if (buf.byteLength <= limit) return text
  let end = limit
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1
  return buf.subarray(0, end).toString("utf8")
}

export function buildOsc52CopySequence(text: string, options: Osc52Options = {}): string {
  const env = options.env ?? process.env, target = options.target ?? "c"
  const terminator = options.terminator === "bel" ? "\x07" : "\x1b\\"
  const useTmux = options.tmuxPassthrough ?? Boolean(env["TMUX"] && env["TMUX"].trim().length > 0)
  const payload = Buffer.from(truncateUtf8Bytes(text, options.maxBytes ?? DEFAULT_OSC52_MAX_BYTES), "utf8").toString("base64")
  const osc = `\x1b]52;${target};${payload}${terminator}`
  return useTmux ? `\x1bPtmux;${osc.replaceAll("\x1b", "\x1b\x1b")}\x1b\\` : osc
}

export function writeOsc52Clipboard(
  text: string,
  options: Osc52Options & { readonly write?: ((sequence: string) => void) | undefined; readonly isTTY?: boolean | undefined } = {}
): boolean {
  if (!(options.isTTY ?? Boolean(process.stdout.isTTY)) && !options.write) return false
  const seq = buildOsc52CopySequence(text, options)
  try { if (options.write) options.write(seq); else process.stdout.write(seq); return true } catch { return false }
}

function stripTerminalControlChars(text: string): string {
  let out = ""
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) { if (code === 0x09 || code === 0x0a || code === 0x0d) out += " "; continue }
    out += text[i]!
  }
  return out.replace(/\s+/g, " ").trim()
}

export function isTmuxEnvironment(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return Boolean(env["TMUX"] && env["TMUX"].trim().length > 0)
}

export function isScreenEnvironment(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  if (isTmuxEnvironment(env)) return false
  if (env["STY"] && env["STY"].trim().length > 0) return true
  const term = (env["TERM"] ?? "").trim().toLowerCase()
  return term === "screen" || term.startsWith("screen.") || term.startsWith("screen-")
}

export function wrapForMultiplexer(sequence: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  if (!sequence) return sequence
  if (isTmuxEnvironment(env)) return `\x1bPtmux;${sequence.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`
  if (isScreenEnvironment(env)) return `\x1bP${sequence.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`
  return sequence
}

export type TerminalTitleState = "idle" | "busy" | "waiting-approval" | "error"
export const TERMINAL_TITLE_BUSY_GLYPHS = ["⠂", "⠐"] as const
export const TERMINAL_TITLE_IDLE_GLYPH = "●"
export const TERMINAL_TITLE_APPROVAL_GLYPH = "||"
export const DEFAULT_TERMINAL_TITLE_INTERVAL_MS = 960

export function formatDynamicTerminalTitle(options: {
  readonly state: TerminalTitleState; readonly sessionTitle?: string | undefined; readonly baseTitle?: string | undefined
  readonly toolName?: string | undefined; readonly spinnerIndex?: number | undefined
}): string {
  const label = stripTerminalControlChars(options.sessionTitle?.trim() ? options.sessionTitle : (options.baseTitle ?? "Psionic Code"))
  const bounded = label.length > 80 ? `${label.slice(0, 79)}…` : label
  if (options.state === "busy") {
    const idx = Math.abs(Math.floor(options.spinnerIndex ?? 0)) % TERMINAL_TITLE_BUSY_GLYPHS.length
    return `${TERMINAL_TITLE_BUSY_GLYPHS[idx]!} ${bounded}`
  }
  if (options.state === "waiting-approval") {
    const tool = stripTerminalControlChars(options.toolName ?? "")
    return `${TERMINAL_TITLE_APPROVAL_GLYPH} ${tool ? `Approve ${tool}` : "Approval needed"} · ${bounded}`
  }
  return options.state === "error" ? `! ${bounded}` : `${TERMINAL_TITLE_IDLE_GLYPH} ${bounded}`
}

export function buildOsc0TitleSequence(title: string, options: { readonly env?: Readonly<Record<string, string | undefined>> | undefined; readonly multiplexerPassthrough?: boolean | undefined } = {}): string {
  const osc = `\x1b]0;${stripTerminalControlChars(title)}\x07`, env = options.env ?? process.env
  return (options.multiplexerPassthrough ?? (isTmuxEnvironment(env) || isScreenEnvironment(env))) ? wrapForMultiplexer(osc, env) : osc
}

export function buildOsc0ResetSequence(options: { readonly env?: Readonly<Record<string, string | undefined>> | undefined; readonly multiplexerPassthrough?: boolean | undefined } = {}): string {
  const osc = "\x1b]0;\x07", env = options.env ?? process.env
  return (options.multiplexerPassthrough ?? (isTmuxEnvironment(env) || isScreenEnvironment(env))) ? wrapForMultiplexer(osc, env) : osc
}

export interface TerminalTitleControllerOptions {
  readonly baseTitle?: string | undefined; readonly sessionTitle?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined; readonly isTTY?: boolean | undefined
  readonly intervalMs?: number | undefined; readonly setTitle?: ((title: string) => void) | undefined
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
    if (this.disposed || title === this.lastEmittedTitle) return
    this.lastEmittedTitle = title
    try {
      if (this.setTitleHook) { this.setTitleHook(title); return }
      if (!this.isTTY && !this.writeHook) return
      const seq = buildOsc0TitleSequence(title, { env: this.env })
      if (this.writeHook) this.writeHook(seq); else process.stdout.write(seq)
    } catch {}
  }

  private syncAnimationTimer(): void {
    const shouldAnimate = !this.disposed && this.state === "busy" && this.focused && this.intervalMs > 0
    if (shouldAnimate && this.timer === undefined) {
      this.timer = setInterval(() => {
        if (this.disposed || this.state !== "busy" || !this.focused) { this.stopTimer(); return }
        this.spinnerIndex = (this.spinnerIndex + 1) % TERMINAL_TITLE_BUSY_GLYPHS.length
        this.emitTitle(this.getCurrentTitle())
      }, this.intervalMs)
      this.timer.unref?.()
    } else if (!shouldAnimate && this.timer !== undefined) this.stopTimer()
  }

  private stopTimer(): void { if (this.timer !== undefined) { clearInterval(this.timer); this.timer = undefined } }
  setSessionTitle(sessionTitle: string | undefined): void { this.sessionTitle = sessionTitle; this.emitTitle(this.getCurrentTitle()) }
  setState(state: TerminalTitleState, detail?: { readonly toolName?: string | undefined }): void {
    this.state = state; this.toolName = state === "waiting-approval" ? detail?.toolName : undefined
    if (state !== "busy") this.spinnerIndex = 0
    this.emitTitle(this.getCurrentTitle()); this.syncAnimationTimer()
  }
  setFocused(focused: boolean): void { this.focused = focused; this.syncAnimationTimer() }
  getCurrentTitle(): string {
    return formatDynamicTerminalTitle({ state: this.state, sessionTitle: this.sessionTitle, baseTitle: this.baseTitle, toolName: this.toolName, spinnerIndex: this.spinnerIndex })
  }
  reset(): void {
    this.stopTimer(); this.lastEmittedTitle = undefined
    try {
      if (this.setTitleHook) { this.setTitleHook(""); return }
      if (!this.isTTY && !this.writeHook) return
      const seq = buildOsc0ResetSequence({ env: this.env })
      if (this.writeHook) this.writeHook(seq); else process.stdout.write(seq)
    } catch {}
  }
  dispose(): void { if (!this.disposed) { this.reset(); this.disposed = true } }
}

// --- Multiplexer-Safe Desktop Notifier & OSC 9;4 Tab Progress ---

export type NotificationChannel = "auto" | "iterm2" | "iterm2_with_bell" | "kitty" | "ghostty" | "terminal_bell" | "disabled"
export type ResolvedNotificationChannel = Exclude<NotificationChannel, "auto">

export function detectNotificationChannel(env: Readonly<Record<string, string | undefined>> = process.env, xtVersion?: string): ResolvedNotificationChannel {
  const disabled = (env["PSIONIC_DISABLE_NOTIFICATIONS"] ?? "").trim().toLowerCase()
  if (disabled === "1" || disabled === "true" || disabled === "yes") return "disabled"
  const explicit = (env["PSIONIC_NOTIFICATION_CHANNEL"] ?? "").trim().toLowerCase()
  if (explicit === "iterm2" || explicit === "iterm2_with_bell" || explicit === "kitty" || explicit === "ghostty" || explicit === "terminal_bell" || explicit === "disabled") return explicit
  const term = (env["TERM"] ?? "").trim().toLowerCase()
  if (term === "dumb") return "disabled"
  const tp = (env["TERM_PROGRAM"] ?? "").trim().toLowerCase(), lc = (env["LC_TERMINAL"] ?? "").trim().toLowerCase(), xt = (xtVersion ?? "").trim().toLowerCase()
  if (env["KITTY_WINDOW_ID"] || term === "xterm-kitty" || tp === "kitty" || xt.includes("kitty")) return "kitty"
  if (env["GHOSTTY_RESOURCES_DIR"] || tp === "ghostty" || term.includes("ghostty") || xt.includes("ghostty")) return "ghostty"
  if (tp === "iterm.app" || tp === "iterm2" || lc === "iterm2" || tp === "wezterm" || tp === "warpterminal" || tp === "vscode" || xt.includes("iterm2") || xt.includes("wezterm")) return "iterm2"
  return "terminal_bell"
}

export interface DesktopNotificationPayload {
  readonly title?: string | undefined; readonly body: string; readonly id?: string | undefined; readonly urgency?: "low" | "normal" | "critical" | undefined
}

export function buildDesktopNotificationSequence(
  payload: DesktopNotificationPayload,
  options: { readonly channel?: NotificationChannel | undefined; readonly env?: Readonly<Record<string, string | undefined>> | undefined; readonly xtVersion?: string | undefined; readonly multiplexerPassthrough?: boolean | undefined } = {}
): string {
  const env = options.env ?? process.env
  const channel: ResolvedNotificationChannel = options.channel && options.channel !== "auto" ? options.channel : detectNotificationChannel(env, options.xtVersion)
  if (channel === "disabled") return ""
  const title = stripTerminalControlChars(payload.title ?? "Psionic Code"), body = stripTerminalControlChars(payload.body)
  if (!body && channel !== "terminal_bell") return ""
  if (channel === "terminal_bell") return "\x07"
  const shouldWrap = options.multiplexerPassthrough ?? (isTmuxEnvironment(env) || isScreenEnvironment(env))
  const maybeWrap = (seq: string): string => (shouldWrap ? wrapForMultiplexer(seq, env) : seq)
  if (channel === "iterm2" || channel === "iterm2_with_bell") {
    const seq = maybeWrap(`\x1b]9;${title ? `${title}: ${body}` : body}\x07`)
    return channel === "iterm2_with_bell" ? `${seq}\x07` : seq
  }
  if (channel === "kitty") {
    const safeId = stripTerminalControlChars(payload.id ?? "psionic").replace(/[^A-Za-z0-9._-]/g, "") || "psionic"
    const u = payload.urgency === "critical" ? ":u=2" : payload.urgency === "low" ? ":u=0" : ""
    return title
      ? `${maybeWrap(`\x1b]99;i=${safeId}:d=0:p=title${u};${title}\x1b\\`)}${maybeWrap(`\x1b]99;i=${safeId}:d=1:p=body${u};${body}\x1b\\`)}`
      : maybeWrap(`\x1b]99;i=${safeId}:d=1:p=body${u};${body}\x1b\\`)
  }
  return maybeWrap(`\x1b]777;notify;${(title || "Psionic Code").replaceAll(";", ":")};${body.replaceAll(";", ":")}\x1b\\`)
}

export interface DesktopNotifierOptions {
  readonly channel?: NotificationChannel | undefined; readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly xtVersion?: string | undefined; readonly write?: ((sequence: string) => void) | undefined
  readonly isTTY?: boolean | undefined; readonly onlyWhenBlurred?: boolean | undefined; readonly minTurnDurationMs?: number | undefined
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
    this.env = options.env ?? process.env; this.writeHook = options.write
    this.isTTY = options.isTTY ?? Boolean(process.stdout.isTTY)
    this.onlyWhenBlurred = options.onlyWhenBlurred ?? true
    this.minTurnDurationMs = Math.max(0, options.minTurnDurationMs ?? 10_000)
    this.channel = options.channel ?? "auto"; this.xtVersion = options.xtVersion
  }
  setFocused(focused: boolean): void { this.focused = focused }
  isFocused(): boolean { return this.focused }
  setXtVersion(xtVersion: string | undefined): void { this.xtVersion = xtVersion }
  setChannel(channel: NotificationChannel): void { this.channel = channel }
  getResolvedChannel(): ResolvedNotificationChannel { return this.channel === "auto" ? detectNotificationChannel(this.env, this.xtVersion) : this.channel }
  notify(payload: DesktopNotificationPayload, options: { readonly force?: boolean | undefined } = {}): boolean {
    if (!options.force && this.onlyWhenBlurred && this.focused) return false
    const seq = buildDesktopNotificationSequence(payload, { channel: this.channel, env: this.env, xtVersion: this.xtVersion })
    if (!seq || (!this.isTTY && !this.writeHook)) return false
    try { if (this.writeHook) this.writeHook(seq); else process.stdout.write(seq); return true } catch { return false }
  }
  notifyApprovalNeeded(toolName: string, options?: { readonly force?: boolean | undefined }): boolean {
    return this.notify({ title: "Psionic Code", body: `Approval needed for ${toolName}`, id: "psionic-approval", urgency: "critical" }, options)
  }
  notifyTurnComplete(elapsedMs: number, summary?: string, options?: { readonly force?: boolean | undefined }): boolean {
    if (!options?.force && elapsedMs < this.minTurnDurationMs) return false
    const body = summary?.trim() ? summary : `Turn completed in ${Math.max(1, Math.round(elapsedMs / 1000))}s`
    return this.notify({ title: "Psionic Code", body, id: "psionic-turn", urgency: "normal" }, options)
  }
}

export type TabProgressState = "clear" | "normal" | "error" | "indeterminate" | "paused"

function parseSemverTuple(raw: string | undefined): readonly [number, number, number] | undefined {
  const m = raw ? /(\d+)\.(\d+)(?:\.(\d+))?/.exec(raw) : null
  if (!m) return undefined
  const [maj, min, pat] = [Number.parseInt(m[1]!, 10), Number.parseInt(m[2]!, 10), m[3] ? Number.parseInt(m[3], 10) : 0]
  return Number.isFinite(maj) && Number.isFinite(min) && Number.isFinite(pat) ? [maj, min, pat] : undefined
}
function isVersionAtLeast(a: readonly [number, number, number] | undefined, min: readonly [number, number, number]): boolean {
  if (!a) return false
  return a[0] !== min[0] ? a[0] > min[0] : a[1] !== min[1] ? a[1] > min[1] : a[2] >= min[2]
}

export function supportsOsc94Progress(env: Readonly<Record<string, string | undefined>> = process.env, xtVersion?: string): boolean {
  const disabled = (env["PSIONIC_DISABLE_TAB_PROGRESS"] ?? "").trim().toLowerCase()
  if (disabled === "1" || disabled === "true" || disabled === "yes") return false
  if ((env["WT_SESSION"] ?? "").trim() || (env["TERM"] ?? "").trim().toLowerCase() === "dumb") return false
  if (env["ConEmuPID"] || env["ConEmuANSI"] === "ON") return true
  const tp = (env["TERM_PROGRAM"] ?? "").trim().toLowerCase(), lc = (env["LC_TERMINAL"] ?? "").trim().toLowerCase()
  const tpVer = env["TERM_PROGRAM_VERSION"] ?? env["LC_TERMINAL_VERSION"], xt = (xtVersion ?? "").trim(), xtL = xt.toLowerCase()
  if (tp === "ghostty" || env["GHOSTTY_RESOURCES_DIR"] || xtL.includes("ghostty")) {
    const ver = parseSemverTuple(tpVer) ?? parseSemverTuple(xt)
    return ver === undefined ? true : isVersionAtLeast(ver, [1, 2, 0])
  }
  if (tp === "iterm.app" || tp === "iterm2" || lc === "iterm2" || xtL.includes("iterm2")) {
    return isVersionAtLeast(parseSemverTuple(tpVer) ?? parseSemverTuple(xt), [3, 6, 6])
  }
  return tp === "wezterm" || tp === "mintty" || xtL.includes("wezterm")
}

export function buildOsc94ProgressSequence(
  state: TabProgressState, percent?: number,
  options: { readonly env?: Readonly<Record<string, string | undefined>> | undefined; readonly multiplexerPassthrough?: boolean | undefined } = {}
): string {
  const env = options.env ?? process.env
  const pct = percent === undefined || !Number.isFinite(percent) ? 0 : Math.max(0, Math.min(100, Math.round(percent)))
  const osc = state === "clear" ? "\x1b]9;4;0;\x07" : state === "normal" ? `\x1b]9;4;1;${pct}\x07`
    : state === "error" ? `\x1b]9;4;2;${pct}\x07` : state === "indeterminate" ? "\x1b]9;4;3;\x07" : `\x1b]9;4;4;${pct}\x07`
  return (options.multiplexerPassthrough ?? (isTmuxEnvironment(env) || isScreenEnvironment(env))) ? wrapForMultiplexer(osc, env) : osc
}

export interface TabProgressControllerOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined; readonly xtVersion?: string | undefined
  readonly supported?: boolean | undefined; readonly write?: ((sequence: string) => void) | undefined; readonly isTTY?: boolean | undefined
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
    this.env = options.env ?? process.env; this.xtVersion = options.xtVersion
    this.explicitSupported = options.supported; this.writeHook = options.write
    this.isTTY = options.isTTY ?? Boolean(process.stdout.isTTY)
  }
  setXtVersion(xtVersion: string | undefined): void { this.xtVersion = xtVersion }
  isSupported(): boolean { return this.explicitSupported ?? supportsOsc94Progress(this.env, this.xtVersion) }
  private emit(state: TabProgressState, percent?: number): boolean {
    if (!this.isSupported() || (!this.isTTY && !this.writeHook)) return false
    const pct = state === "clear" || state === "indeterminate" ? undefined : Math.max(0, Math.min(100, Math.round(percent ?? 0)))
    if (state === this.lastState && pct === this.lastPercent) return true
    this.lastState = state; this.lastPercent = pct
    const seq = buildOsc94ProgressSequence(state, pct, { env: this.env })
    try { if (this.writeHook) this.writeHook(seq); else process.stdout.write(seq); return true } catch { return false }
  }
  setIndeterminate(): boolean { return this.emit("indeterminate") }
  setProgress(percent: number): boolean { return this.emit("normal", percent) }
  setError(percent = 100): boolean { return this.emit("error", percent) }
  setPaused(percent = 0): boolean { return this.emit("paused", percent) }
  clear(): boolean { return this.emit("clear") }
  getLastState(): { readonly state: TabProgressState; readonly percent?: number | undefined } { return { state: this.lastState, percent: this.lastPercent } }
  dispose(): void { if (this.lastState !== "clear") this.clear() }
}

// --- Kitty Keyboard Protocol & XTVERSION + DA1 Probe ---

export const KITTY_KEYBOARD_ALLOWLIST: ReadonlySet<string> = new Set([
  "ghostty", "kitty", "iterm.app", "iterm2", "wezterm", "alacritty", "foot", "contour", "rio", "warp", "warpterminal", "vscode", "zed", "tabby", "konsole"
])
export const KITTY_KEYBOARD_ENABLE = "\x1b[<u\x1b[>5u"
export const KITTY_KEYBOARD_DISABLE = "\x1b[<u"
export const MODIFY_OTHER_KEYS_ENABLE = "\x1b[>4;2m"
export const MODIFY_OTHER_KEYS_DISABLE = "\x1b[>4;0m"

export function supportsKittyKeyboardProtocol(env: Readonly<Record<string, string | undefined>> = process.env, xtVersion?: string): boolean {
  const override = (env["PSIONIC_KITTY_KEYBOARD"] ?? "").trim().toLowerCase()
  if (override === "0" || override === "false" || override === "off" || override === "no") return false
  if (override === "1" || override === "true" || override === "on" || override === "yes") return true
  const term = (env["TERM"] ?? "").trim().toLowerCase(), tp = (env["TERM_PROGRAM"] ?? "").trim().toLowerCase()
  if (term === "dumb" || tp === "apple_terminal" || isTmuxEnvironment(env) || isScreenEnvironment(env)) return false
  if (env["KITTY_WINDOW_ID"] || env["GHOSTTY_RESOURCES_DIR"] || KITTY_KEYBOARD_ALLOWLIST.has(tp) || KITTY_KEYBOARD_ALLOWLIST.has((env["LC_TERMINAL"] ?? "").trim().toLowerCase())) return true
  if (term === "xterm-kitty" || term === "xterm-ghostty" || term === "alacritty" || term.startsWith("foot")) return true
  const xt = (xtVersion ?? "").trim().toLowerCase()
  for (const name of KITTY_KEYBOARD_ALLOWLIST) if (xt.includes(name)) return true
  return false
}

export interface KeyboardProtocolConfig { readonly useKittyKeyboard: boolean; readonly useModifyOtherKeys: boolean; readonly enableSequence: string; readonly disableSequence: string }

export function resolveKeyboardProtocolConfig(env: Readonly<Record<string, string | undefined>> = process.env, xtVersion?: string): KeyboardProtocolConfig {
  if ((env["TERM"] ?? "").trim().toLowerCase() === "dumb") return { useKittyKeyboard: false, useModifyOtherKeys: false, enableSequence: "", disableSequence: "" }
  return supportsKittyKeyboardProtocol(env, xtVersion)
    ? { useKittyKeyboard: true, useModifyOtherKeys: false, enableSequence: KITTY_KEYBOARD_ENABLE, disableSequence: KITTY_KEYBOARD_DISABLE }
    : { useKittyKeyboard: false, useModifyOtherKeys: true, enableSequence: MODIFY_OTHER_KEYS_ENABLE, disableSequence: MODIFY_OTHER_KEYS_DISABLE }
}

export const XTVERSION_QUERY = "\x1b[>0q"
export const DA1_QUERY = "\x1b[c"
export const TERMINAL_CAPABILITY_PROBE_SEQUENCE = `${XTVERSION_QUERY}${DA1_QUERY}`

export interface ParsedXtVersion { readonly raw: string; readonly name?: string | undefined; readonly version?: string | undefined }

export function parseXtVersionResponse(buffer: string): ParsedXtVersion | undefined {
  const match = /(?:\x1bP|\x90)>\|([^\x1b\x9c\x07]+?)(?:\x1b\\|\x9c|\x07)/.exec(buffer)
  const raw = match?.[1]?.trim()
  if (!raw) return undefined
  const p = /^([A-Za-z0-9._-]+)\(([^)]+)\)/.exec(raw) ?? /^([A-Za-z0-9._-]+)\s+([^\s]+)/.exec(raw)
  return p ? { raw, name: p[1]!, version: p[2]!.trim() } : { raw, name: raw }
}

export function parseDa1Response(buffer: string): ReadonlyArray<number> | undefined {
  const match = /(?:\x1b\[|\x9b)\?([0-9;]*)c/.exec(buffer)
  if (!match) return undefined
  return (match[1] ?? "").length === 0 ? [] : (match[1] ?? "").split(";").map((p) => Number.parseInt(p, 10)).filter(Number.isFinite)
}

export interface TerminalCapabilityProbeResult {
  readonly responded: boolean; readonly rawXtVersion?: string | undefined; readonly terminalName?: string | undefined
  readonly terminalVersion?: string | undefined; readonly da1Params?: ReadonlyArray<number> | undefined
  readonly isXtermJs: boolean; readonly supportsOsc8: boolean; readonly supportsKittyKeyboard: boolean; readonly supportsOsc94: boolean
}
export interface ProbeTerminalCapabilitiesOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined; readonly timeoutMs?: number | undefined
  readonly stdin?: {
    readonly isTTY?: boolean | undefined; readonly isRaw?: boolean | undefined; readonly setRawMode?: ((mode: boolean) => void) | undefined
    readonly resume?: (() => void) | undefined; readonly pause?: (() => void) | undefined
    readonly on: (event: "data", listener: (chunk: Buffer | string) => void) => void
    readonly off: (event: "data", listener: (chunk: Buffer | string) => void) => void
  } | undefined
  readonly write?: ((sequence: string) => void) | undefined; readonly isStdoutTTY?: boolean | undefined
}

export function probeTerminalCapabilities(options: ProbeTerminalCapabilitiesOptions = {}): Promise<TerminalCapabilityProbeResult> {
  const env = options.env ?? process.env, stdin = options.stdin ?? process.stdin
  const isInputTty = options.stdin ? (options.stdin.isTTY ?? true) : Boolean(process.stdin.isTTY)
  const isOutputTty = options.isStdoutTTY ?? Boolean(options.write || process.stdout.isTTY)
  const timeoutMs = Math.max(20, Math.floor(options.timeoutMs ?? 150))
  const buildResult = (buffer: string): TerminalCapabilityProbeResult => {
    const xt = parseXtVersionResponse(buffer), da1 = parseDa1Response(buffer), rawXt = xt?.raw
    return {
      responded: xt !== undefined || da1 !== undefined,
      ...(rawXt !== undefined ? { rawXtVersion: rawXt } : {}),
      ...(xt?.name !== undefined ? { terminalName: xt.name } : {}),
      ...(xt?.version !== undefined ? { terminalVersion: xt.version } : {}),
      ...(da1 !== undefined ? { da1Params: da1 } : {}),
      isXtermJs: Boolean(rawXt && rawXt.toLowerCase().includes("xterm.js")),
      supportsOsc8: supportsOsc8Hyperlinks(env, rawXt),
      supportsKittyKeyboard: supportsKittyKeyboardProtocol(env, rawXt),
      supportsOsc94: supportsOsc94Progress(env, rawXt)
    }
  }
  if (!isInputTty || !isOutputTty || (env["TERM"] ?? "").trim().toLowerCase() === "dumb") return Promise.resolve(buildResult(""))

  return new Promise<TerminalCapabilityProbeResult>((resolve) => {
    let buffer = "", settled = false, toggledRaw = false
    const wasRaw = Boolean(stdin.isRaw)
    const finish = (): void => {
      if (settled) return
      settled = true; clearTimeout(timer); stdin.off("data", onData)
      if (toggledRaw && !wasRaw) { try { stdin.setRawMode?.(false) } catch {} }
      resolve(buildResult(buffer))
    }
    const onData = (chunk: Buffer | string): void => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8")
      if (buffer.length > 4096) buffer = buffer.slice(-4096)
      if (parseDa1Response(buffer) !== undefined) finish()
    }
    const timer = setTimeout(finish, timeoutMs)
    timer.unref?.()
    try {
      if (!wasRaw && typeof stdin.setRawMode === "function") { stdin.setRawMode(true); toggledRaw = true }
      stdin.resume?.(); stdin.on("data", onData)
      if (options.write) options.write(TERMINAL_CAPABILITY_PROBE_SEQUENCE); else process.stdout.write(TERMINAL_CAPABILITY_PROBE_SEQUENCE)
    } catch { finish() }
  })
}

// --- Native `@opentui/core@0.9.18` `createClipboard`, `plainClick` & Selection ---

export interface ClipboardContent { readonly data: string; readonly mime: "image/png" | "text/plain" }
export interface OwnedClipboardService {
  read(): Promise<ClipboardContent | undefined>
  write(text: string): Promise<void>
  dispose(): Promise<void>
}

const UNSUPPORTED_HOST_CLIPBOARD: HostClipboardService = {
  maxWriteBytes: 16 * 1024 * 1024,
  read: async () => ({ status: "unsupported" }),
  writeText: async () => ({ status: "unsupported" }),
  clear: async () => ({ status: "unsupported" }),
  dispose: async () => {}
}

export function createTuiClipboard(renderer: RendererClipboardBoundary, hostOptions?: HostClipboardOptions): OwnedClipboardService {
  let host: HostClipboardService
  try {
    host = createHostClipboard(hostOptions)
  } catch {
    host = UNSUPPORTED_HOST_CLIPBOARD
  }
  return createClipboardAdapter(createClipboard({ host, terminal: createRendererClipboardAdapter(renderer) }))
}

export function createClipboardAdapter(clipboard: CoreClipboardService): OwnedClipboardService {
  return {
    async read(): Promise<ClipboardContent | undefined> {
      const result = await clipboard.read({ preferredTypes: ["image/png", "text/plain"], selection: "clipboard" })
      if (result.status !== "read") {
        if (result.status === "failed") throw result.error
        if (result.status === "timed-out") throw new Error("Clipboard read timed out")
        if (result.status === "unsupported") throw new Error("Clipboard read is not supported on this system")
        if (result.status === "limit-exceeded") throw new RangeError("Clipboard content exceeded configured read or image conversion limits")
        return undefined
      }
      if (result.representation.mimeType === "image/png") {
        return { data: Buffer.from(result.representation.bytes).toString("base64"), mime: "image/png" }
      }
      if (result.representation.mimeType === "text/plain") {
        return result.representation.bytes.length === 0 ? undefined : { data: decodePasteBytes(result.representation.bytes), mime: "text/plain" }
      }
      throw new Error(`Unexpected clipboard MIME type: ${result.representation.mimeType}`)
    },
    async write(text: string): Promise<void> {
      const result = await clipboard.writeText(text.replaceAll("\0", ""), { destination: "all-available", selection: "clipboard" })
      if (result.host.status === "written" || result.terminal.status === "attempted") return
      if (result.host.status === "failed") throw result.host.error
      throw new Error(`Clipboard write failed (host: ${result.host.status}, terminal: ${result.terminal.status})`)
    },
    dispose: () => clipboard.dispose()
  }
}

export interface SelectionTargetLike {
  readonly hasSelection?: (() => boolean) | undefined
  readonly getClipboardText?: ((text: string) => string) | undefined
}
export interface SelectionRendererLike {
  getSelection(): {
    getSelectedText(): string; readonly selectedRenderables: ReadonlyArray<SelectionTargetLike>
    readonly isStart: boolean; readonly behavior: SelectionBehavior
  } | null
  clearSelection(): void
  readonly currentFocusedRenderable?: SelectionTargetLike | null | undefined
  readonly currentFocusedEditor?: SelectionTargetLike | null | undefined
}
export interface SelectionToastLike {
  show(input: { readonly message: string; readonly variant: "info" | "success" | "warning" | "error" }): void
  error(err: unknown): void
}
export interface SelectionKeyEventLike {
  readonly ctrl?: boolean | undefined; readonly baseCode?: number | undefined; readonly name: string
  preventDefault(): void; stopPropagation(): void
}

export function plainClick(
  renderer: Pick<CliRenderer, "getSelection"> | SelectionRendererLike,
  event: Pick<MouseEvent, "isDragging" | "modifiers">
): boolean {
  if (!event.isDragging || event.modifiers.ctrl || event.modifiers.alt || event.modifiers.shift) return false
  const selection = renderer.getSelection()
  return selection?.isStart === true && selection.behavior === "cell"
}

export function clickedLink(
  renderer: (Pick<CliRenderer, "getSelection"> | SelectionRendererLike) & Pick<CliRenderer, "getLinkAt">,
  event: Pick<MouseEvent, "x" | "y" | "isDragging" | "modifiers">
): string | undefined {
  return plainClick(renderer, event) ? (renderer.getLinkAt(event.x, event.y) ?? undefined) : undefined
}

export function copySelection(
  renderer: SelectionRendererLike,
  clipboard: Pick<OwnedClipboardService, "write">,
  toast?: SelectionToastLike
): boolean {
  const selection = renderer.getSelection()
  if (!selection || (selection.isStart && selection.behavior === "cell")) return false
  const text = selection.getSelectedText()
  if (!text) return false
  const focus = renderer.currentFocusedRenderable
  const clipboardText = focus?.getClipboardText && selection.selectedRenderables.includes(focus) ? focus.getClipboardText(text) : text
  clipboard.write(clipboardText)
    .then(() => toast?.show({ message: "Copied to clipboard", variant: "info" }))
    .catch((err) => toast?.error(err))
  return true
}

export function copyOnSelectRelease(
  event: { readonly isDragging?: boolean | undefined },
  renderer: SelectionRendererLike,
  clipboard: Pick<OwnedClipboardService, "write">,
  toast?: SelectionToastLike
): boolean {
  return Boolean(event.isDragging) && copySelection(renderer, clipboard, toast)
}

export function handleSelectionKey(
  renderer: SelectionRendererLike,
  event: SelectionKeyEventLike,
  clipboard: Pick<OwnedClipboardService, "write">,
  options: { readonly copyOnSelect?: boolean | undefined; readonly toast?: SelectionToastLike | undefined } = {}
): void {
  const selection = renderer.getSelection()
  if (!selection) return
  const focus = renderer.currentFocusedEditor
  const editing = Boolean(focus?.hasSelection?.() && selection.selectedRenderables.includes(focus))
  if (event.ctrl && (event.name === "c" || event.baseCode === 99 || event.baseCode === 67)) {
    if ((options.copyOnSelect && !editing) || !copySelection(renderer, clipboard, options.toast)) {
      renderer.clearSelection(); return
    }
    event.preventDefault(); event.stopPropagation(); return
  }
  if (event.name === "escape") {
    const text = selection.isStart && selection.behavior === "cell" ? "" : selection.getSelectedText()
    renderer.clearSelection()
    if (text) { event.preventDefault(); event.stopPropagation() }
    return
  }
  if (!editing) renderer.clearSelection()
}

// --- Backward-Compatible Synchronous Unified Clipboard ---

export function isSshSession(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return Boolean((env["SSH_CONNECTION"] ?? "").trim() || (env["SSH_TTY"] ?? "").trim() || (env["SSH_CLIENT"] ?? "").trim())
}

export type ClipboardCopyMethod = "native" | "tmux" | "osc52" | "none"
export interface UnifiedClipboardResult {
  readonly ok: boolean; readonly method: ClipboardCopyMethod; readonly bytes: number
  readonly truncated?: boolean | undefined; readonly command?: string | undefined
}
export interface UnifiedClipboardOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly write?: ((sequence: string) => void) | undefined; readonly isTTY?: boolean | undefined
  readonly maxOsc52Bytes?: number | undefined; readonly timeoutMs?: number | undefined
  readonly renderer?: RendererClipboardBoundary | undefined
  readonly clipboard?: Pick<OwnedClipboardService, "write"> | undefined
  readonly execFileSyncImpl?: ((
    file: string, args: ReadonlyArray<string>,
    options: { readonly input: string; readonly timeout: number; readonly env: Readonly<Record<string, string | undefined>>; readonly stdio: ["pipe", "ignore", "ignore"] }
  ) => void) | undefined
}

function getNativeClipboardCommands(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>): ReadonlyArray<readonly [string, ReadonlyArray<string>]> {
  if (platform === "darwin") return [["pbcopy", []]]
  if (platform === "win32") return [["clip", []]]
  const cmds: Array<readonly [string, ReadonlyArray<string>]> = []
  if ((env["WAYLAND_DISPLAY"] ?? "").trim()) cmds.push(["wl-copy", []])
  cmds.push(["xclip", ["-selection", "clipboard"]], ["xsel", ["--clipboard", "--input"]])
  return cmds
}

export function copyToClipboardUnified(text: string, options: UnifiedClipboardOptions = {}): UnifiedClipboardResult {
  const sanitized = text.replaceAll("\0", ""), env = options.env ?? process.env
  const platform = options.platform ?? process.platform, timeout = Math.max(50, Math.floor(options.timeoutMs ?? 1_500))
  const bytes = Buffer.byteLength(sanitized, "utf8")
  if (options.clipboard) {
    void options.clipboard.write(sanitized).catch(() => {})
    return { ok: true, method: isSshSession(env) ? "osc52" : "native", bytes }
  }
  const runExec = options.execFileSyncImpl ?? ((file, args, opts) => {
    execFileSync(file, [...args], { input: opts.input, timeout: opts.timeout, env: opts.env as NodeJS.ProcessEnv, stdio: opts.stdio })
  })
  const ssh = isSshSession(env)
  if (!ssh) {
    for (const [cmd, args] of getNativeClipboardCommands(platform, env)) {
      try { runExec(cmd, args, { input: sanitized, timeout, env, stdio: ["pipe", "ignore", "ignore"] }); return { ok: true, method: "native", bytes, command: cmd } } catch {}
    }
  }
  if (isTmuxEnvironment(env)) {
    const tp = (env["TERM_PROGRAM"] ?? "").trim().toLowerCase(), lc = (env["LC_TERMINAL"] ?? "").trim().toLowerCase()
    const tmuxArgs = ssh && (tp === "iterm.app" || tp === "iterm2" || lc === "iterm2") ? ["load-buffer", "-"] : ["load-buffer", "-w", "-"]
    try { runExec("tmux", tmuxArgs, { input: sanitized, timeout, env, stdio: ["pipe", "ignore", "ignore"] }); return { ok: true, method: "tmux", bytes, command: `tmux ${tmuxArgs.join(" ")}` } } catch {}
  }
  const maxOsc52Bytes = options.maxOsc52Bytes ?? DEFAULT_OSC52_MAX_BYTES
  if (options.renderer && !options.write) {
    if (options.renderer.copyToClipboardOSC52(truncateUtf8Bytes(sanitized, maxOsc52Bytes), ClipboardTarget.Clipboard)) {
      return { ok: true, method: "osc52", bytes: Math.min(bytes, maxOsc52Bytes), ...(bytes > maxOsc52Bytes ? { truncated: true } : {}) }
    }
  }
  if (writeOsc52Clipboard(sanitized, { env, maxBytes: maxOsc52Bytes, write: options.write, isTTY: options.isTTY })) {
    return { ok: true, method: "osc52", bytes: Math.min(bytes, maxOsc52Bytes), ...(bytes > maxOsc52Bytes ? { truncated: true } : {}) }
  }
  return { ok: false, method: "none", bytes: 0 }
}
