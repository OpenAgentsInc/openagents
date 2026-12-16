/**
 * Layer 7 — Terminal protocol helpers for Psionic Code's interactive TUI:
 * - Dual screen mode resolution (`alternate-screen` fullscreen vs `split-footer` classic)
 *   with automatic fallback for incompatible environments (`tmux -CC`, `TERM=dumb`, narrow panes)
 * - OSC 8 clickable hyperlinks (with strict ESC/BEL injection rejection & `NO_COLOR` / opt-out)
 * - Active-TUI `stderr` interception & diagnostic buffering (zero torn frames, clean restore)
 * - Mouse capture opt-out (`PSIONIC_DISABLE_MOUSE=1`)
 * - OSC 52 terminal clipboard copy sequences (direct + tmux DCS passthrough with byte cap)
 */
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

export function detectIncompatibleFullscreenReason(options: {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly columns?: number | undefined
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

  const fallbackReason = detectIncompatibleFullscreenReason({ env, columns })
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
  return `${OSC8_PREFIX}${safeUrl}${OSC8_ST}${label}${OSC8_PREFIX}${OSC8_ST}`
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
