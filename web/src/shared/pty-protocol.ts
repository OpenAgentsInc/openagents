/**
 * Zero-dependency shared wire contract and bounded scrollback ring buffer
 * for interactive PTY terminal sessions across:
 *   1. Cloud Run Sandbox Bridge (`src/sandbox/bridge-server.ts` + `src/sandbox/pty-manager.ts`),
 *   2. Local Desktop Workstation Bridge (`scripts/desktop-host-bridge.mjs`),
 *   3. Local Dev Server (`src/server/TerminalService.ts`), and
 *   4. Browser / Desktop / Mobile `@effect/ui` `Mount` terminal clients.
 *
 * IMPORTANT: Zero `effect` or `@effect/ui` imports so standalone Node 24
 * `--experimental-strip-types` runtimes (`Dockerfile.sandbox`) import this directly.
 */

export const PTY_DEFAULT_COLS = 80
export const PTY_DEFAULT_ROWS = 24
export const PTY_MIN_COLS = 10
export const PTY_MAX_COLS = 400
export const PTY_MIN_ROWS = 4
export const PTY_MAX_ROWS = 200

/** Retained per-terminal server-side scrollback bounds (across reconnects). */
export const PTY_MAX_SCROLLBACK_LINES = 5_000
export const PTY_MAX_SCROLLBACK_BYTES = 8 * 1024 * 1024 // 8 MiB

/** Maximum concurrent interactive terminals per conversation session. */
export const PTY_MAX_PER_SESSION = 8

/** Maximum single stdin write payload in bytes. */
export const PTY_MAX_INPUT_BYTES = 64 * 1024

/** Default idle timeout before an abandoned PTY session is reaped. */
export const PTY_DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000

/** In-process prefix used to relay PTY ops through DesktopHostHub. */
export const DESKTOP_PTY_COMMAND_PREFIX = "__oa_pty__ "

/** Capability advertised by desktop-host-bridge.mjs when interactive PTY is supported. */
export const DESKTOP_PTY_CAPABILITY = "pty_terminal"

export type PtyPlane = "cloud_sandbox" | "desktop_host" | "local"

export type PtySessionStatus = "running" | "exited"

export type PtyErrorCode =
  | "session_required"
  | "session_not_found"
  | "terminal_not_found"
  | "invalid_request"
  | "forbidden"
  | "limit_reached"
  | "desktop_host_offline"
  | "desktop_host_timeout"
  | "desktop_host_upgrade_required"
  | "sandbox_unavailable"
  | "pty_unattached"
  | "pty_spawn_failed"
  | "upstream_error"

export const PTY_ERROR_CODES: ReadonlySet<PtyErrorCode> = new Set([
  "session_required",
  "session_not_found",
  "terminal_not_found",
  "invalid_request",
  "forbidden",
  "limit_reached",
  "desktop_host_offline",
  "desktop_host_timeout",
  "desktop_host_upgrade_required",
  "sandbox_unavailable",
  "pty_unattached",
  "pty_spawn_failed",
  "upstream_error"
])

export const isPtyErrorCode = (value: unknown): value is PtyErrorCode =>
  typeof value === "string" && PTY_ERROR_CODES.has(value as PtyErrorCode)

export interface PtyTerminalInfo {
  readonly terminalId: string
  readonly sessionId: string
  readonly label: string
  readonly cwd: string
  readonly shell: string
  readonly cols: number
  readonly rows: number
  readonly pid: number | null
  readonly status: PtySessionStatus
  readonly exitCode: number | null
  readonly signal: string | null
  readonly createdAtMs: number
  readonly lastActivityMs: number
  readonly seq: number
  readonly plane: PtyPlane
  readonly splitParentId?: string | undefined
}

export interface PtyTerminalListResponse {
  readonly sessionId: string
  readonly plane: PtyPlane
  readonly terminals: ReadonlyArray<PtyTerminalInfo>
}

export interface PtyScrollbackSnapshot {
  readonly terminal: PtyTerminalInfo
  readonly history: string
  readonly seq: number
  readonly truncated: boolean
  readonly totalLines: number
  readonly totalBytes: number
}

export type PtyStreamEvent =
  | {
    readonly type: "snapshot"
    readonly terminal: PtyTerminalInfo
    readonly history: string
    readonly seq: number
    readonly truncated: boolean
  }
  | {
    readonly type: "output"
    readonly terminalId: string
    readonly data: string
    readonly seq: number
  }
  | {
    readonly type: "resized"
    readonly terminalId: string
    readonly cols: number
    readonly rows: number
    readonly seq: number
  }
  | {
    readonly type: "cleared"
    readonly terminalId: string
    readonly seq: number
  }
  | {
    readonly type: "exited"
    readonly terminalId: string
    readonly exitCode: number | null
    readonly signal: string | null
    readonly seq: number
  }
  | {
    readonly type: "error"
    readonly terminalId: string
    readonly message: string
    readonly code: PtyErrorCode
  }
  | {
    readonly type: "ping"
    readonly ts: number
  }

export interface PtyPollResponse {
  readonly terminal: PtyTerminalInfo
  readonly events: ReadonlyArray<PtyStreamEvent>
  readonly seq: number
}

export interface TerminalContextChip {
  readonly id: string
  readonly terminalId: string
  readonly terminalLabel: string
  readonly lineStart: number
  readonly lineEnd: number
  readonly text: string
}

export type DesktopPtyAction =
  | "list"
  | "create"
  | "poll"
  | "input"
  | "resize"
  | "clear"
  | "close"

export interface DesktopPtyRequest {
  readonly action: DesktopPtyAction
  readonly threadId: string
  readonly terminalId?: string | undefined
  readonly label?: string | undefined
  readonly cwd?: string | undefined
  readonly cols?: number | undefined
  readonly rows?: number | undefined
  readonly splitParentId?: string | undefined
  readonly data?: string | undefined
  readonly encoding?: "utf8" | "base64" | undefined
  readonly afterSeq?: number | undefined
  readonly waitMs?: number | undefined
}

export interface DesktopPtyResponse {
  readonly ok: boolean
  readonly action: DesktopPtyAction
  readonly status?: number | undefined
  readonly code?: PtyErrorCode | undefined
  readonly error?: string | undefined
  readonly data?: unknown
}

const VALID_TERMINAL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

export const isValidTerminalId = (raw: string): boolean => {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 64) return false
  if (trimmed === "." || trimmed === ".." || trimmed.includes("..")) return false
  return VALID_TERMINAL_ID_RE.test(trimmed)
}

export const clampPtyDimensions = (
  cols?: number | undefined,
  rows?: number | undefined
): { readonly cols: number; readonly rows: number } => {
  const c =
    typeof cols === "number" && Number.isFinite(cols)
      ? Math.max(PTY_MIN_COLS, Math.min(PTY_MAX_COLS, Math.floor(cols)))
      : PTY_DEFAULT_COLS
  const r =
    typeof rows === "number" && Number.isFinite(rows)
      ? Math.max(PTY_MIN_ROWS, Math.min(PTY_MAX_ROWS, Math.floor(rows)))
      : PTY_DEFAULT_ROWS
  return { cols: c, rows: r }
}

export const sanitizeTerminalLabel = (raw: string | undefined, fallback: string): string => {
  const cleaned = (raw ?? "").replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 48)
  return cleaned.length > 0 ? cleaned : fallback
}

export const encodeDesktopPtyCommand = (req: DesktopPtyRequest): string => {
  const json = JSON.stringify(req)
  const b64 = Buffer.from(json, "utf8").toString("base64url")
  return `${DESKTOP_PTY_COMMAND_PREFIX}b64:${b64}`
}

export const decodeDesktopPtyCommand = (
  command: string
): { readonly ok: true; readonly request: DesktopPtyRequest } | { readonly ok: false; readonly error: string } => {
  if (!command.startsWith(DESKTOP_PTY_COMMAND_PREFIX)) {
    return { ok: false, error: "Not a desktop PTY command." }
  }
  const rest = command.slice(DESKTOP_PTY_COMMAND_PREFIX.length).trim()
  let rawJson = rest
  if (rest.startsWith("b64:")) {
    const encoded = rest.slice(4)
    if (!/^[A-Za-z0-9_-]*$/.test(encoded)) {
      return { ok: false, error: "Malformed base64url payload for __oa_pty__ command." }
    }
    try {
      rawJson = Buffer.from(encoded, "base64url").toString("utf8")
    } catch {
      return { ok: false, error: "Unable to decode base64url payload for __oa_pty__ command." }
    }
  }
  try {
    const parsed = JSON.parse(rawJson) as unknown
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: "Malformed JSON object for __oa_pty__ command." }
    }
    const obj = parsed as Record<string, unknown>
    const action = obj["action"]
    if (
      action !== "list" &&
      action !== "create" &&
      action !== "poll" &&
      action !== "input" &&
      action !== "resize" &&
      action !== "clear" &&
      action !== "close"
    ) {
      return { ok: false, error: "Invalid __oa_pty__ action." }
    }
    const threadId = typeof obj["threadId"] === "string" ? obj["threadId"].trim() : ""
    if (threadId.length === 0) {
      return { ok: false, error: "Missing threadId for __oa_pty__ command." }
    }
    return { ok: true, request: obj as unknown as DesktopPtyRequest }
  } catch {
    return { ok: false, error: "Malformed JSON payload for __oa_pty__ command." }
  }
}

export const formatTerminalContextChipLabel = (chip: {
  readonly terminalLabel: string
  readonly lineStart: number
  readonly lineEnd: number
}): string => {
  const start = Math.max(1, Math.floor(chip.lineStart))
  const end = Math.max(start, Math.floor(chip.lineEnd))
  return start === end
    ? `${chip.terminalLabel} line ${start}`
    : `${chip.terminalLabel} lines ${start}-${end}`
}

export const formatTerminalContextChipBlock = (chip: TerminalContextChip): string => {
  const label = formatTerminalContextChipLabel(chip)
  const body = chip.text.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "")
  return `<terminal-context label="${label.replaceAll('"', "'")}">\n${body}\n</terminal-context>`
}

// ---- Bounded Server-Side Scrollback Ring Buffer (5,000 lines / 8 MiB) ----

interface ScrollbackChunk {
  readonly seq: number
  data: string
  bytes: number
  newlines: number
}

const countNewlines = (text: string): number => {
  let count = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) count += 1
  }
  return count
}

const utf8ByteLength = (text: string): number => {
  if (typeof Buffer !== "undefined") {
    return Buffer.byteLength(text, "utf8")
  }
  return new TextEncoder().encode(text).byteLength
}

/**
 * Drop the earliest `linesToDrop` newline-delimited lines from a string,
 * keeping everything after the `linesToDrop`-th `\n`.
 */
const dropLeadingLines = (text: string, linesToDrop: number): string => {
  if (linesToDrop <= 0) return text
  let remaining = linesToDrop
  let idx = 0
  while (remaining > 0 && idx < text.length) {
    const nl = text.indexOf("\n", idx)
    if (nl === -1) return ""
    idx = nl + 1
    remaining -= 1
  }
  return text.slice(idx)
}

/**
 * Drop leading UTF-8 bytes so the returned suffix fits within `maxBytes`,
 * preferring to slice cleanly at a newline boundary when possible.
 */
const trimToTailBytes = (text: string, maxBytes: number): string => {
  if (maxBytes <= 0) return ""
  const currentBytes = utf8ByteLength(text)
  if (currentBytes <= maxBytes) return text
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(text, "utf8")
    let start = Math.max(0, buf.length - maxBytes)
    // Advance past UTF-8 continuation bytes (10xxxxxx) so we never split a multi-byte char
    while (start < buf.length && (buf[start]! & 0xc0) === 0x80) {
      start += 1
    }
    const nlIdx = buf.indexOf(0x0a, start)
    if (nlIdx !== -1 && nlIdx + 1 < buf.length) {
      return buf.subarray(nlIdx + 1).toString("utf8")
    }
    return buf.subarray(start).toString("utf8")
  }
  const approxCut = Math.max(0, text.length - maxBytes)
  const nlIdx = text.indexOf("\n", approxCut)
  return nlIdx !== -1 && nlIdx + 1 < text.length ? text.slice(nlIdx + 1) : text.slice(approxCut)
}

export interface PtyScrollbackOptions {
  readonly maxLines?: number | undefined
  readonly maxBytes?: number | undefined
}

/**
 * Bounded per-terminal scrollback ring buffer retaining at most `maxLines` (default 5,000)
 * lines AND at most `maxBytes` (default 8 MiB) across client disconnects & reconnects.
 */
export class PtyScrollbackBuffer {
  readonly maxLines: number
  readonly maxBytes: number
  private chunks: Array<ScrollbackChunk> = []
  private totalBytes = 0
  private totalNewlines = 0
  private currentSeq = 0
  private truncated = false

  constructor(opts?: PtyScrollbackOptions | undefined) {
    this.maxLines = Math.max(1, Math.floor(opts?.maxLines ?? PTY_MAX_SCROLLBACK_LINES))
    this.maxBytes = Math.max(64, Math.floor(opts?.maxBytes ?? PTY_MAX_SCROLLBACK_BYTES))
  }

  get seq(): number {
    return this.currentSeq
  }

  get bytes(): number {
    return this.totalBytes
  }

  get lineCount(): number {
    if (this.totalBytes === 0) return 0
    const lastChunk = this.chunks[this.chunks.length - 1]
    const endsWithNewline = lastChunk !== undefined && lastChunk.data.endsWith("\n")
    return endsWithNewline ? this.totalNewlines : this.totalNewlines + 1
  }

  get isTruncated(): boolean {
    return this.truncated
  }

  nextSeq(): number {
    this.currentSeq += 1
    return this.currentSeq
  }

  append(rawData: string): { readonly seq: number; readonly data: string } {
    this.currentSeq += 1
    const seq = this.currentSeq
    if (rawData.length === 0) {
      return { seq, data: "" }
    }

    let data = rawData
    let bytes = utf8ByteLength(data)
    let newlines = countNewlines(data)

    // Pre-trim a single enormous chunk before inserting so we never exceed limits
    if (newlines > this.maxLines) {
      data = dropLeadingLines(data, newlines - this.maxLines)
      bytes = utf8ByteLength(data)
      newlines = countNewlines(data)
      this.truncated = true
    }
    if (bytes > this.maxBytes) {
      data = trimToTailBytes(data, this.maxBytes)
      bytes = utf8ByteLength(data)
      newlines = countNewlines(data)
      this.truncated = true
    }

    if (data.length > 0) {
      this.chunks.push({ seq, data, bytes, newlines })
      this.totalBytes += bytes
      this.totalNewlines += newlines
      this.evictOverflow()
    }

    return { seq, data: rawData }
  }

  clear(): number {
    this.currentSeq += 1
    this.chunks = []
    this.totalBytes = 0
    this.totalNewlines = 0
    this.truncated = false
    return this.currentSeq
  }

  snapshot(): {
    readonly history: string
    readonly seq: number
    readonly truncated: boolean
    readonly totalLines: number
    readonly totalBytes: number
  } {
    return {
      history: this.chunks.map((c) => c.data).join(""),
      seq: this.currentSeq,
      truncated: this.truncated,
      totalLines: this.lineCount,
      totalBytes: this.totalBytes
    }
  }

  /**
   * Returns incremental chunks strictly newer than `afterSeq` when contiguous,
   * or `gap: true` when the caller must perform a full `snapshot()` replay.
   */
  sliceAfter(afterSeq: number): {
    readonly chunks: ReadonlyArray<{ readonly seq: number; readonly data: string }>
    readonly gap: boolean
    readonly seq: number
  } {
    if (afterSeq <= 0 || afterSeq > this.currentSeq) {
      return { chunks: [], gap: true, seq: this.currentSeq }
    }
    if (afterSeq === this.currentSeq) {
      return { chunks: [], gap: false, seq: this.currentSeq }
    }
    const oldest = this.chunks[0]
    if (oldest !== undefined && afterSeq + 1 < oldest.seq && this.truncated) {
      return { chunks: [], gap: true, seq: this.currentSeq }
    }
    const out: Array<{ readonly seq: number; readonly data: string }> = []
    for (const chunk of this.chunks) {
      if (chunk.seq > afterSeq) {
        out.push({ seq: chunk.seq, data: chunk.data })
      }
    }
    return { chunks: out, gap: false, seq: this.currentSeq }
  }

  private evictOverflow(): void {
    // 1. Enforce line bound (<= maxLines lines total)
    while (this.chunks.length > 0 && this.lineCount > this.maxLines) {
      this.truncated = true
      const excessLines = this.lineCount - this.maxLines
      const head = this.chunks[0]!
      if (head.newlines <= excessLines && this.chunks.length > 1) {
        this.chunks.shift()
        this.totalBytes -= head.bytes
        this.totalNewlines -= head.newlines
      } else if (head.newlines > 0) {
        const dropCount = Math.min(head.newlines, excessLines)
        const trimmed = dropLeadingLines(head.data, dropCount)
        const nextBytes = utf8ByteLength(trimmed)
        const nextNewlines = countNewlines(trimmed)
        this.totalBytes -= head.bytes - nextBytes
        this.totalNewlines -= head.newlines - nextNewlines
        if (trimmed.length === 0) {
          this.chunks.shift()
        } else {
          head.data = trimmed
          head.bytes = nextBytes
          head.newlines = nextNewlines
        }
      } else {
        // Single line with no newline cannot exceed maxLines >= 1
        break
      }
    }

    // 2. Enforce byte bound (<= maxBytes total)
    while (this.chunks.length > 0 && this.totalBytes > this.maxBytes) {
      this.truncated = true
      const head = this.chunks[0]!
      if (this.chunks.length > 1 && this.totalBytes - head.bytes >= this.maxBytes) {
        this.chunks.shift()
        this.totalBytes -= head.bytes
        this.totalNewlines -= head.newlines
      } else if (this.chunks.length > 1) {
        // Evict whole head chunk so we don't leave broken ANSI prefixes when older chunks exist
        this.chunks.shift()
        this.totalBytes -= head.bytes
        this.totalNewlines -= head.newlines
      } else {
        const trimmed = trimToTailBytes(head.data, this.maxBytes)
        const nextBytes = utf8ByteLength(trimmed)
        const nextNewlines = countNewlines(trimmed)
        this.totalBytes = nextBytes
        this.totalNewlines = nextNewlines
        if (trimmed.length === 0) {
          this.chunks.shift()
        } else {
          head.data = trimmed
          head.bytes = nextBytes
          head.newlines = nextNewlines
        }
        break
      }
    }
  }
}
