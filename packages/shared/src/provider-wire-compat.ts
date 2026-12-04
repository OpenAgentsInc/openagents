// Firm reason: 6 (Approved packages/shared TypeScript leaf module for provider duration/quota helpers, context splitting, and MCP gateway config #14343).

export type ProviderUsageLimitWindowKind =
  | "minute"
  | "session"
  | "daily"
  | "weekly"
  | "monthly"
  | "unknown"

const FULL_DURATION_RE =
  /^(?:\d+(?:\.\d+)?\s*(?:ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)\s*)+$/i

/**
 * Parses OpenAI / Go / Google duration strings such as:
 * `"1m30s"`, `"6s"`, `"250ms"`, `"1h5m2s"`, `"42.5s"`, `"1h 2m 3s"`.
 */
export const parseProviderDurationMs = (raw: string): number | undefined => {
  const clean = raw.trim()
  if (clean.length === 0 || clean.startsWith("-")) return undefined
  const plainNumber = /^(\d+(?:\.\d+)?)$/.exec(clean)
  if (plainNumber) {
    const secs = Number(plainNumber[1])
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : undefined
  }
  if (!FULL_DURATION_RE.test(clean)) return undefined
  const tokenRe =
    /(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)(?![a-zA-Z])/gi
  let totalMs = 0
  let matched = false
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(clean)) !== null) {
    const num = Number(match[1])
    const unit = match[2]!.toLowerCase()
    if (!Number.isFinite(num) || num < 0) continue
    matched = true
    if (unit === "ms" || unit.startsWith("millisecond")) totalMs += num
    else if (unit === "s" || unit.startsWith("sec")) totalMs += num * 1000
    else if (unit === "m" || unit.startsWith("min")) totalMs += num * 60_000
    else if (unit === "h" || unit.startsWith("hr") || unit.startsWith("hour")) totalMs += num * 3_600_000
    else if (unit === "d" || unit.startsWith("day")) totalMs += num * 86_400_000
  }
  return matched ? Math.round(totalMs) : undefined
}

export const parseIsoOrHttpDateMs = (raw: string): number | undefined => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

const MONTH_INDEX: Readonly<Record<string, number>> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11
}

export const parseNaturalTryAgainAtMs = (text: string, nowMs: number): number | undefined => {
  // e.g. "Try again at Nov 11th, 2026 3:37 PM."
  const datedRe =
    /\btry\s+again\s+at\s+([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i
  const dated = datedRe.exec(text)
  if (dated) {
    const month = MONTH_INDEX[dated[1]!.toLowerCase()]
    const day = Number(dated[2])
    const year = Number(dated[3])
    let hour = Number(dated[4])
    const minute = Number(dated[5])
    const second = dated[6] ? Number(dated[6]) : 0
    const ampm = dated[7]?.toUpperCase()
    if (month !== undefined && day >= 1 && day <= 31 && minute <= 59 && second <= 59) {
      if (ampm === "PM" && hour < 12) hour += 12
      if (ampm === "AM" && hour === 12) hour = 0
      const ms = Date.UTC(year, month, day, hour, minute, second)
      if (Number.isFinite(ms)) return ms
    }
  }

  // e.g. "Try again at 3:37 PM." (resolve to next occurrence relative to `nowMs` UTC)
  const timeOnlyRe = /\btry\s+again\s+at\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)\b/i
  const timeOnly = timeOnlyRe.exec(text)
  if (timeOnly) {
    let hour = Number(timeOnly[1])
    const minute = Number(timeOnly[2])
    const second = timeOnly[3] ? Number(timeOnly[3]) : 0
    const ampm = timeOnly[4]!.toUpperCase()
    if (hour >= 1 && hour <= 12 && minute <= 59 && second <= 59) {
      if (ampm === "PM" && hour < 12) hour += 12
      if (ampm === "AM" && hour === 12) hour = 0
      const base = new Date(nowMs)
      let candidate = Date.UTC(
        base.getUTCFullYear(),
        base.getUTCMonth(),
        base.getUTCDate(),
        hour,
        minute,
        second
      )
      if (candidate <= nowMs) {
        candidate += 24 * 60 * 60 * 1000
      }
      return candidate
    }
  }

  return undefined
}

export const detectWindowKind = (text: string): ProviderUsageLimitWindowKind | undefined => {
  const lower = text.toLowerCase()
  if (lower.includes("five_hour") || lower.includes("5-hour") || lower.includes("session")) {
    return "session"
  }
  if (lower.includes("weekly") || lower.includes("seven_day") || lower.includes("7-day")) {
    return "weekly"
  }
  if (lower.includes("daily") || lower.includes("per day") || lower.includes("24h")) {
    return "daily"
  }
  if (lower.includes("monthly") || lower.includes("billing")) {
    return "monthly"
  }
  if (lower.includes("rpm") || lower.includes("tpm") || lower.includes("per minute")) {
    return "minute"
  }
  return undefined
}

const ANTIGRAVITY_SOFT_QUOTA_HEAD_RE =
  /^\u26A0\uFE0F? (?:Individual quota reached|You have exhausted your (?:quota|capacity) on this model)\b/u
const ANTIGRAVITY_SOFT_QUOTA_RESET_RE =
  /\b(?:resets|retry)\s+in\s+((?:\d+(?:\.\d+)?\s*(?:ms|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)\s*)+)/i

export interface AntigravitySoftQuotaFinding {
  readonly notice: string
  readonly scope: "quota_exhausted" | "capacity"
  readonly retryAfterMs?: number | undefined
  readonly resetAtMs?: number | undefined
  readonly windowKind?: ProviderUsageLimitWindowKind | undefined
}

/**
 * Detects Antigravity ACP's single-line soft quota exhaustion notice, which `agy acp`
 * emits as assistant text while resolving `session/prompt` normally with `end_turn`.
 */
export const detectAntigravitySoftQuotaStop = (
  text: string | null | undefined,
  nowMs: number = Date.now()
): AntigravitySoftQuotaFinding | null => {
  if (!text) return null
  const trimmed = text.trim()
  if (trimmed.length === 0 || trimmed.length > 2048 || /[\r\n]/.test(trimmed)) {
    return null
  }
  if (!ANTIGRAVITY_SOFT_QUOTA_HEAD_RE.test(trimmed)) {
    return null
  }
  const resetMatch = ANTIGRAVITY_SOFT_QUOTA_RESET_RE.exec(trimmed)
  const retryAfterMs = resetMatch ? parseProviderDurationMs(resetMatch[1]!) : undefined
  const resetAtMs = retryAfterMs !== undefined && retryAfterMs > 0 ? nowMs + retryAfterMs : undefined
  const isCapacity = /\bcapacity\b/i.test(trimmed)
  return {
    notice: trimmed,
    scope: isCapacity ? "capacity" : "quota_exhausted",
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(resetAtMs !== undefined ? { resetAtMs } : {}),
    windowKind: detectWindowKind(trimmed) ?? "session"
  }
}

const textEncoder = new TextEncoder()

const utf8Bytes = (value: string): number => textEncoder.encode(value).byteLength

/**
 * Splits Project context (`MEMORY.md`, Goal, Instructions, `.library/` index)
 * into ordered `additionalContext` entries (`oa_context_01`, `oa_context_02`, ...)
 * strictly bounded to `<= maxEntryBytes` UTF-8 bytes per entry (default `4000`,
 * matching Codex's silent per-entry truncation ceiling) without splitting
 * UTF-16 surrogate pairs.
 */
export const splitCodexAdditionalContext = (
  text: string,
  maxEntryBytes = 4000
): Record<string, { readonly kind: "application"; readonly value: string }> => {
  const trimmed = text.trim()
  const out: Record<string, { readonly kind: "application"; readonly value: string }> = {}
  if (trimmed.length === 0) return out
  const cap = Math.max(64, Math.floor(maxEntryBytes))

  let offset = 0
  let chunkIndex = 1
  while (offset < trimmed.length) {
    let end = offset
    let byteCount = 0
    let lastNewlineEnd = -1

    while (end < trimmed.length) {
      const cp = trimmed.codePointAt(end)!
      const step = cp > 0xffff ? 2 : 1
      const cpBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4
      if (byteCount + cpBytes > cap) break
      if (cp === 0x0a) lastNewlineEnd = end + 1
      byteCount += cpBytes
      end += step
    }

    if (end < trimmed.length && lastNewlineEnd > offset + Math.floor((end - offset) / 2)) {
      end = lastNewlineEnd
    }
    if (end === offset) {
      const cp = trimmed.codePointAt(offset)!
      end = offset + (cp > 0xffff ? 2 : 1)
    }

    const slice = trimmed.slice(offset, end)
    if (utf8Bytes(slice) > cap) {
      throw new Error(`Chunk exceeded ${cap} UTF-8 bytes`)
    }
    const key = `oa_context_${String(chunkIndex).padStart(2, "0")}`
    out[key] = { kind: "application", value: slice }
    chunkIndex += 1
    offset = end
  }

  return out
}

export interface HarnessMcpGatewayConfig {
  readonly serverName: string
  readonly claudeMcpConfig: {
    readonly mcpServers: Readonly<
      Record<
        string,
        {
          readonly type: "http"
          readonly url: string
          readonly headers: Readonly<Record<string, string>>
        }
      >
    >
  }
  readonly codexMcpServers: Readonly<
    Record<
      string,
      {
        readonly url: string
        readonly http_headers: Readonly<Record<string, string>>
      }
    >
  >
  readonly acpMcpServers: ReadonlyArray<{
    readonly name: string
    readonly url: string
    readonly headers: ReadonlyArray<{ readonly name: string; readonly value: string }>
  }>
}

export const buildHarnessMcpGatewayConfig = (opts: {
  readonly gatewayUrl: string
  readonly sessionSecret: string
  readonly serverName?: string | undefined
}): HarnessMcpGatewayConfig => {
  const serverName = (opts.serverName ?? "openagents-gateway").trim() || "openagents-gateway"
  const headers: Record<string, string> = {
    "x-oa-session-secret": opts.sessionSecret
  }
  return {
    serverName,
    claudeMcpConfig: {
      mcpServers: {
        [serverName]: {
          type: "http",
          url: opts.gatewayUrl,
          headers
        }
      }
    },
    codexMcpServers: {
      [serverName]: {
        url: opts.gatewayUrl,
        http_headers: headers
      }
    },
    acpMcpServers: [
      {
        name: serverName,
        url: opts.gatewayUrl,
        headers: [{ name: "x-oa-session-secret", value: opts.sessionSecret }]
      }
    ]
  }
}
