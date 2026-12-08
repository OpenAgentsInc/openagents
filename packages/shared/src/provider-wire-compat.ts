// Firm reason: 6 (Approved packages/shared TypeScript leaf module for provider duration/quota helpers, context splitting, and MCP gateway config #14343).
import { Option, Schema } from "effect"

const JsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeJsonRecordOption = Schema.decodeUnknownOption(JsonRecordSchema)

export type ProviderUsageLimitWindowKind =
  | "minute"
  | "session"
  | "daily"
  | "weekly"
  | "monthly"
  | "unknown"

const FULL_DURATION_RE =
  /^(?:\d+(?:\.\d+)?\s*(?:ns|nanoseconds?|us|µs|μs|microseconds?|ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)\s*)+$/iu

/**
 * Parses OpenAI / Go / Google duration strings such as:
 * `"1m30s"`, `"6s"`, `"250ms"`, `"500µs"`, `"1h5m2s"`, `"42.5s"`, `"1h 2m 3s"`.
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
    /(\d+(?:\.\d+)?)\s*(ns|nanoseconds?|us|µs|μs|microseconds?|ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)(?![a-zA-Z])/giu
  let totalMs = 0
  let matched = false
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(clean)) !== null) {
    const num = Number(match[1])
    const unit = match[2]!.toLowerCase()
    if (!Number.isFinite(num) || num < 0) continue
    matched = true
    if (unit === "ns" || unit.startsWith("nanosecond")) totalMs += num / 1_000_000
    else if (unit === "us" || unit === "µs" || unit === "μs" || unit.startsWith("microsecond")) totalMs += num / 1_000
    else if (unit === "ms" || unit.startsWith("millisecond")) totalMs += num
    else if (unit === "s" || unit.startsWith("sec")) totalMs += num * 1000
    else if (unit === "m" || unit.startsWith("min")) totalMs += num * 60_000
    else if (unit === "h" || unit.startsWith("hr") || unit.startsWith("hour")) totalMs += num * 3_600_000
    else if (unit === "d" || unit.startsWith("day")) totalMs += num * 86_400_000
  }
  if (!matched) return undefined
  if (totalMs > 0 && totalMs < 1) return 1
  return Math.round(totalMs)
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
  /^\u26A0\uFE0F?\s*(?:Individual quota reached|You have exhausted your (?:quota|capacity) on this model|Quota exhausted)\b/iu
const ANTIGRAVITY_SOFT_QUOTA_RESET_RE =
  /\b(?:resets?(?:\s+after|\s+in)?|will\s+reset\s+(?:after|in)|retry\s+(?:after|in))\s+((?:\d+(?:\.\d+)?\s*(?:ns|nanoseconds?|us|µs|μs|microseconds?|ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)\s*)+)/iu

export interface AntigravitySoftQuotaFinding {
  readonly notice: string
  readonly scope: "quota_exhausted" | "capacity"
  readonly retryAfterMs?: number | undefined
  readonly resetAtMs?: number | undefined
  readonly windowKind?: ProviderUsageLimitWindowKind | undefined
}

export interface AntigravityStructuredQuotaReset {
  readonly matched: boolean
  readonly scope?: "quota_exhausted" | "capacity" | "rate_limit" | undefined
  readonly resetAtMs?: number | undefined
  readonly retryAfterMs?: number | undefined
  readonly model?: string | undefined
}

const asPlainRecord = (val: unknown): Record<string, unknown> | null =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null

/**
 * Extracts structured quota reset timestamps and durations from Antigravity / Cloud Code
 * JSON error payloads, JSON-RPC `error.data`, embedded JSON blocks, Go `map[...]` strings,
 * and `"Resets in ..."` strings (#47723, #42339).
 */
export const parseAntigravityQuotaErrorReset = (input: {
  readonly text?: string | undefined
  readonly body?: unknown
  readonly nowMs?: number | undefined
}): AntigravityStructuredQuotaReset | null => {
  const nowMs = input.nowMs ?? Date.now()
  let resetAtMs: number | undefined
  let retryAfterMs: number | undefined
  let scope: "quota_exhausted" | "capacity" | "rate_limit" | undefined
  let model: string | undefined
  let matchedSignal = false

  const inspectObject = (obj: Record<string, unknown> | null, depth = 0): void => {
    if (!obj || depth > 6) return
    const reason = typeof obj["reason"] === "string" ? obj["reason"].trim().toUpperCase() : ""
    if (reason === "QUOTA_EXHAUSTED" || reason === "INSUFFICIENT_QUOTA") {
      matchedSignal = true
      scope ??= "quota_exhausted"
    } else if (reason === "MODEL_CAPACITY_EXHAUSTED" || reason === "NO_CAPACITY") {
      matchedSignal = true
      scope ??= "capacity"
    } else if (reason === "RATE_LIMIT_EXCEEDED") {
      matchedSignal = true
      scope ??= "rate_limit"
    }

    const status = typeof obj["status"] === "string" ? obj["status"].trim().toUpperCase() : ""
    if (status === "RESOURCE_EXHAUSTED") {
      matchedSignal = true
    }

    const tsRaw =
      obj["quotaResetTimeStamp"] ??
      obj["quotaResetTimestamp"] ??
      obj["quota_reset_timestamp"] ??
      obj["resetTime"] ??
      obj["resetTimestamp"]
    if (resetAtMs === undefined) {
      if (typeof tsRaw === "string" && tsRaw.trim().length > 0) {
        const parsedTs = parseIsoOrHttpDateMs(tsRaw)
        if (parsedTs !== undefined) {
          resetAtMs = parsedTs
          matchedSignal = true
        }
      } else if (typeof tsRaw === "number" && Number.isFinite(tsRaw) && tsRaw > 0) {
        resetAtMs = tsRaw < 100_000_000_000 ? Math.round(tsRaw * 1000) : Math.round(tsRaw)
        matchedSignal = true
      }
    }

    const delayRaw =
      obj["quotaResetDelay"] ??
      obj["quota_reset_delay"] ??
      obj["retryDelay"] ??
      obj["retry_delay"]
    if (retryAfterMs === undefined && typeof delayRaw === "string" && delayRaw.trim().length > 0) {
      const parsedDelay = parseProviderDurationMs(delayRaw)
      if (parsedDelay !== undefined && parsedDelay > 0) {
        retryAfterMs = parsedDelay
        matchedSignal = true
      }
    }

    if (!model && typeof obj["model"] === "string" && obj["model"].trim().length > 0) {
      model = obj["model"].trim()
    }

    for (const nestedKey of ["error", "data", "metadata", "info", "quota"]) {
      const child = asPlainRecord(obj[nestedKey])
      if (child) inspectObject(child, depth + 1)
    }
    if (Array.isArray(obj["details"])) {
      for (const item of obj["details"]) {
        const rec = asPlainRecord(item)
        if (rec) inspectObject(rec, depth + 1)
      }
    }
  }

  if (input.body !== undefined && input.body !== null) {
    if (typeof input.body === "string") {
      const decoded = decodeJsonRecordOption(input.body)
      if (Option.isSome(decoded)) inspectObject(decoded.value)
    } else {
      inspectObject(asPlainRecord(input.body))
    }
  }

  const rawText = (input.text ?? (typeof input.body === "string" ? input.body : "")).trim()
  if (rawText.length > 0) {
    // Try parsing embedded JSON object inside an ACP error message string
    const firstBrace = rawText.indexOf("{")
    const lastBrace = rawText.lastIndexOf("}")
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      const decoded = decodeJsonRecordOption(rawText.slice(firstBrace, lastBrace + 1))
      if (Option.isSome(decoded)) inspectObject(decoded.value)
    }

    if (/\breason\s*[:=]\s*"?QUOTA_EXHAUSTED"?/i.test(rawText)) {
      matchedSignal = true
      scope ??= "quota_exhausted"
    } else if (/\breason\s*[:=]\s*"?MODEL_CAPACITY_EXHAUSTED"?/i.test(rawText)) {
      matchedSignal = true
      scope ??= "capacity"
    }

    if (resetAtMs === undefined) {
      const tsMatch =
        /quotaResetTimeStamp"?\s*[:=]\s*"?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))"?/i.exec(
          rawText
        ) ??
        /\bresets?\s+at\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/i.exec(
          rawText
        )
      if (tsMatch?.[1]) {
        const parsedTs = parseIsoOrHttpDateMs(tsMatch[1])
        if (parsedTs !== undefined) {
          resetAtMs = parsedTs
          matchedSignal = true
        }
      }
    }

    if (retryAfterMs === undefined) {
      const delayMatch =
        /(?:quotaResetDelay|retryDelay)"?\s*[:=]\s*"?((?:\d+(?:\.\d+)?\s*(?:ns|us|µs|μs|ms|s|m|h|d))+)"?/iu.exec(
          rawText
        ) ?? ANTIGRAVITY_SOFT_QUOTA_RESET_RE.exec(rawText)
      if (delayMatch?.[1]) {
        const parsedDelay = parseProviderDurationMs(delayMatch[1])
        if (parsedDelay !== undefined && parsedDelay > 0) {
          retryAfterMs = parsedDelay
          if (/\b(?:quota|exhausted|rate[\s_-]*limit|capacity|resets?\s+in)\b/i.test(rawText)) {
            matchedSignal = true
          }
        }
      }
    }
  }

  if (!matchedSignal) return null
  if (resetAtMs === undefined && retryAfterMs !== undefined) {
    resetAtMs = nowMs + retryAfterMs
  } else if (retryAfterMs === undefined && resetAtMs !== undefined) {
    retryAfterMs = Math.max(0, resetAtMs - nowMs)
  }

  return {
    matched: true,
    ...(scope ? { scope } : {}),
    ...(resetAtMs !== undefined ? { resetAtMs } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(model ? { model } : {})
  }
}

/**
 * Detects Antigravity ACP's soft quota exhaustion notice (single-line or short multi-line),
 * which `agy acp` emits as assistant text while resolving `session/prompt` normally with `end_turn`.
 */
export const detectAntigravitySoftQuotaStop = (
  text: string | null | undefined,
  nowMs: number = Date.now()
): AntigravitySoftQuotaFinding | null => {
  if (!text) return null
  const trimmed = text.trim()
  if (trimmed.length === 0 || trimmed.length > 4096) {
    return null
  }
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length === 0 || lines.length > 6) {
    return null
  }
  if (!ANTIGRAVITY_SOFT_QUOTA_HEAD_RE.test(lines[0]!)) {
    return null
  }
  if (
    lines.length > 1 &&
    !lines
      .slice(1)
      .every((line) =>
        /^(?:quota\b|resets?\b|try\s+again\b|retry\b|please\s+(?:wait|try\s+again)\b|available\s+again\b|\{.*\}|reason\s*[:=])/i.test(
          line
        )
      )
  ) {
    return null
  }
  const normalizedNotice = lines.join(" ")
  const structured = parseAntigravityQuotaErrorReset({ text: normalizedNotice, nowMs })
  const resetMatch = ANTIGRAVITY_SOFT_QUOTA_RESET_RE.exec(normalizedNotice)
  const retryAfterMs =
    structured?.retryAfterMs ??
    (resetMatch ? parseProviderDurationMs(resetMatch[1]!) : undefined)
  const resetAtMs =
    structured?.resetAtMs ??
    (retryAfterMs !== undefined && retryAfterMs > 0 ? nowMs + retryAfterMs : undefined)
  const isCapacity = /\bcapacity\b/i.test(normalizedNotice)
  return {
    notice: normalizedNotice,
    scope: isCapacity ? "capacity" : "quota_exhausted",
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(resetAtMs !== undefined ? { resetAtMs } : {}),
    windowKind: detectWindowKind(normalizedNotice) ?? "session"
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
