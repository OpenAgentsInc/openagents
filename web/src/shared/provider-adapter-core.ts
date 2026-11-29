/**
 * Zero-dependency `ProviderAdapter` core contracts, honest capability matrix,
 * structured usage-limit classifier, 6-harness canonical stream normalizers
 * (`openagents.chat.event.v2`), terminal settlement state machine, and shared
 * project context helpers (#28).
 *
 * Strictly zero external dependencies (imports ONLY `./provider-security.ts`)
 * so standalone Node 24 `--experimental-strip-types` sandbox runtimes share
 * the exact same logic as Vercel control plane and Effect Schema codecs.
 */
import { redactProviderSecrets, sanitizeProviderShortText } from "./provider-security.ts"

// ---- Canonical `openagents.chat.event.v2` Event Kind Constants ----

export const CC_EV_STARTED = "started" as const
export const CC_EV_USER_MESSAGE = "user_message" as const
export const CC_EV_THINKING_DELTA = "thinking_delta" as const
export const CC_EV_TEXT_DELTA = "text_delta" as const
export const CC_EV_TOOL_CALL = "tool_call" as const
export const CC_EV_TOOL_PROGRESS = "tool_progress" as const
export const CC_EV_TOOL_RESULT = "tool_result" as const
export const CC_EV_APPROVAL = "approval" as const
export const CC_EV_USAGE = "usage" as const
export const CC_EV_COMPLETED = "completed" as const
export const CC_EV_FAILED = "failed" as const
export const CC_EV_CANCELLED = "cancelled" as const
export const CC_EV_UNKNOWN = "unknown" as const

export const PROVIDER_USAGE_LIMIT_TOOL_NAME = "provider_usage_limit" as const

export type CanonicalCloudEventKind =
  | typeof CC_EV_STARTED
  | typeof CC_EV_USER_MESSAGE
  | typeof CC_EV_THINKING_DELTA
  | typeof CC_EV_TEXT_DELTA
  | typeof CC_EV_TOOL_CALL
  | typeof CC_EV_TOOL_PROGRESS
  | typeof CC_EV_TOOL_RESULT
  | typeof CC_EV_APPROVAL
  | typeof CC_EV_USAGE
  | typeof CC_EV_COMPLETED
  | typeof CC_EV_FAILED
  | typeof CC_EV_CANCELLED
  | typeof CC_EV_UNKNOWN

export type CanonicalApprovalStatus = "" | "requested" | "approved" | "denied" | "steered"

export interface CanonicalCloudUsage {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly reasoning: number
  readonly ttftMs?: number | undefined
  readonly decodeMs?: number | undefined
}

export interface CanonicalCloudEventInput {
  readonly kind: CanonicalCloudEventKind
  readonly text?: string | undefined
  readonly toolId?: string | undefined
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly diff?: string | undefined
  readonly failed?: boolean | undefined
  readonly approvalStatus?: CanonicalApprovalStatus | undefined
  readonly ticket?: number | undefined
  readonly question?: boolean | undefined
  readonly options?: ReadonlyArray<string> | undefined
  readonly usage?: CanonicalCloudUsage | null | undefined
  readonly stopReason?: string | undefined
  readonly createdAtMs?: number | undefined
}

// ---- Provider Harness & Honest Capability Matrix ----

export const PROVIDER_HARNESSES = [
  "oa-worker",
  "claude-code",
  "codex-app-server",
  "gemini-acp",
  "antigravity-acp",
  "acp"
] as const

export type ProviderHarness = (typeof PROVIDER_HARNESSES)[number]

export const PROVIDER_PERMISSION_MODES = [
  "default",
  "auto-accept-edits",
  "plan",
  "auto",
  "bypass"
] as const

export type ProviderPermissionMode = (typeof PROVIDER_PERMISSION_MODES)[number]

export interface ProviderCapabilities {
  readonly nativeFork: boolean
  readonly nativeRollback: boolean
  readonly midTurnSteer: boolean
  readonly planCard: boolean
  readonly permissionModes: ReadonlyArray<ProviderPermissionMode>
  readonly supportsCloud: boolean
  readonly supportsLocal: boolean
}

export const isProviderHarness = (value: unknown): value is ProviderHarness =>
  typeof value === "string" && (PROVIDER_HARNESSES as ReadonlyArray<string>).includes(value)

export const isProviderPermissionMode = (value: unknown): value is ProviderPermissionMode =>
  typeof value === "string" &&
  (PROVIDER_PERMISSION_MODES as ReadonlyArray<string>).includes(value)

/**
 * Honest capability declarations per execution harness (#28).
 *
 * Critical downstream contracts:
 * - `claude-code` supports CLI `--resume --fork-session` (`nativeFork: true`),
 *   NOT native conversation history truncation rollback (`nativeRollback: false`),
 *   protecting downstream rewind flows from reverting disk while conversation
 *   history stays un-rolled-back.
 * - `codex-app-server` backs `nativeFork` (`thread/fork`) and `nativeRollback`
 *   (`thread/revert`) with real JSON-RPC calls.
 * - ACP harnesses (`gemini-acp`, `antigravity-acp`, `acp`) lack native history
 *   truncation (`nativeRollback: false`).
 * - Generic `acp` strictly follows the ACP specification with zero vendor hacks.
 */
export const PROVIDER_HARNESS_CAPABILITIES: Readonly<Record<ProviderHarness, ProviderCapabilities>> = {
  "oa-worker": {
    nativeFork: false,
    nativeRollback: false,
    midTurnSteer: true,
    planCard: false,
    permissionModes: ["default", "auto", "bypass"],
    supportsCloud: true,
    supportsLocal: true
  },
  "claude-code": {
    nativeFork: true,
    nativeRollback: false,
    midTurnSteer: true,
    planCard: true,
    permissionModes: ["default", "auto-accept-edits", "plan", "auto", "bypass"],
    supportsCloud: true,
    supportsLocal: true
  },
  "codex-app-server": {
    nativeFork: true,
    nativeRollback: true,
    midTurnSteer: true,
    planCard: true,
    permissionModes: ["default", "auto-accept-edits", "auto", "bypass"],
    supportsCloud: true,
    supportsLocal: true
  },
  "gemini-acp": {
    nativeFork: false,
    nativeRollback: false,
    midTurnSteer: false,
    planCard: false,
    permissionModes: ["default", "auto-accept-edits", "auto", "bypass"],
    supportsCloud: true,
    supportsLocal: true
  },
  "antigravity-acp": {
    nativeFork: false,
    nativeRollback: false,
    midTurnSteer: true,
    planCard: false,
    permissionModes: ["default", "auto-accept-edits", "auto", "bypass"],
    supportsCloud: true,
    supportsLocal: true
  },
  acp: {
    nativeFork: false,
    nativeRollback: false,
    midTurnSteer: false,
    planCard: false,
    permissionModes: ["default", "bypass"],
    supportsCloud: true,
    supportsLocal: true
  }
} as const

export const getProviderCapabilities = (harness: ProviderHarness): ProviderCapabilities =>
  PROVIDER_HARNESS_CAPABILITIES[harness]

export const canHarnessRollbackConversation = (harness: ProviderHarness): boolean =>
  PROVIDER_HARNESS_CAPABILITIES[harness].nativeRollback

// ---- Model Slug Helpers (Critical for `oa-worker` OpenRouter Loopback Routing) ----

const KNOWN_MODEL_PREFIXES = ["anthropic/", "openai/", "google/"] as const

export const stripProviderModelPrefix = (model: string): string => {
  const trimmed = model.trim()
  const lower = trimmed.toLowerCase()
  for (const prefix of KNOWN_MODEL_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return trimmed.slice(prefix.length)
    }
  }
  return trimmed
}

/**
 * `oa-worker` (`flawed_wire_openrouter_model`) prepends `"google/"` to any model
 * slug lacking `'/'`. Prefixing `<provider>/<model>` prevents mis-prefixing
 * Anthropic/OpenAI models while letting `/local/providers/<provider>/*` strip
 * the prefix cleanly before calling upstream.
 */
export const prefixModelForOpenRouterLoopback = (
  provider: "anthropic" | "openai" | "google" | "openagents",
  model: string
): string => {
  const trimmed = model.trim()
  if (trimmed.length === 0) return trimmed
  if (trimmed.includes("/")) return trimmed
  if (provider === "openagents") return trimmed
  return `${provider}/${trimmed}`
}

// ---- Structured Usage-Limit Classification (`ProviderUsageLimit`) ----

export type ProviderUsageLimitProvider =
  | "anthropic"
  | "openai"
  | "google"
  | "openagents"
  | "unknown"

export type ProviderUsageLimitScope =
  | "rate_limit"
  | "quota_exhausted"
  | "overloaded"
  | "capacity"

export type ProviderUsageLimitWindowKind =
  | "session"
  | "daily"
  | "weekly"
  | "monthly"
  | "minute"
  | "unknown"

export interface ProviderUsageLimit {
  readonly code: "usage_limit"
  readonly provider: ProviderUsageLimitProvider
  readonly scope: ProviderUsageLimitScope
  readonly message: string
  readonly httpStatus?: number | undefined
  readonly retryable: boolean
  readonly resetAtMs?: number | undefined
  readonly retryAfterMs?: number | undefined
  readonly windowKind?: ProviderUsageLimitWindowKind | undefined
  readonly providerAccountId?: string | undefined
}

export interface ClassifyProviderUsageLimitInput {
  readonly provider?: ProviderUsageLimitProvider | undefined
  readonly providerAccountId?: string | undefined
  readonly status?: number | undefined
  readonly headers?:
    | Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
    | Headers
    | undefined
  readonly body?: unknown
  readonly text?: string | undefined
  readonly ending?: string | undefined
  readonly cachedResetAtMs?: number | undefined
  readonly nowMs?: number | undefined
}

const HTTP_429_FALSE_POSITIVE_RE =
  /\b(?:line|lines|ln|col|column|port|ports|pr|pull\s*request|issue|issues|commit|commits|step|steps|row|rows|id|pid|uid|gid|byte|bytes|kb|mb|gb|ms|sec|secs|seconds|items?|tests?|files?|tokens?|count|total|exit|offset|index|version)\s*[:=#-]?\s*429\b|#429\b|\b429\s*(?:bytes?|kb|mb|gb|ms|s|sec|secs|seconds?|lines?|rows?|files?|tests?|items?|tokens?|chars?|px)\b/gi

const HTTP_429_POSITIVE_RE =
  /\b(?:http(?:\/\d(?:\.\d)?)?\s*429|status(?:\s*code)?\s*[:=]?\s*429|error\s*[:=]?\s*429|code\s*[:=]?\s*429|429\s+too\s+many\s+requests|429\s+rate[\s_-]*limit|429\s+resource[\s_-]*exhausted)\b/i

const USAGE_LIMIT_TEXT_RE =
  /\b(?:rate[\s_-]*limit(?:ed|s|_exceeded|_error)?|too\s+many\s+requests|quota[\s_-]*(?:exceeded|exhausted|limit)|insufficient[\s_-]*quota|resource[\s_-]*exhausted|usage[\s_-]*limit(?:s|_exceeded)?|overloaded(?:_error)?|no[\s_-]*capacity|hit\s+your\s+(?:usage|rate|session|weekly|daily)\s+limit|out\s+of\s+(?:usage|quota|credits)|spending\s+limit\s+reached)\b/i

const QUOTA_TEXT_RE =
  /\b(?:insufficient[\s_-]*quota|quota[\s_-]*(?:exceeded|exhausted|limit)|usage[\s_-]*limit(?:_exceeded)?|billing\s+hard\s+limit|out\s+of\s+(?:usage|quota|credits)|weekly\s+limit|daily\s+limit|monthly\s+limit)\b/i

const OVERLOADED_TEXT_RE = /\b(?:overloaded(?:_error)?|service\s+overloaded|capacity\s+exhausted|no[\s_-]*capacity)\b/i

const getHeaderValue = (
  headers: ClassifyProviderUsageLimitInput["headers"],
  name: string
): string | undefined => {
  if (!headers) return undefined
  const lower = name.toLowerCase()
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    const val = headers.get(lower)
    return val !== null && val.trim().length > 0 ? val.trim() : undefined
  }
  const rec = headers as Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
  for (const [k, v] of Object.entries(rec)) {
    if (k.toLowerCase() !== lower) continue
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
    if (Array.isArray(v) && v.length > 0 && typeof v[0] === "string" && v[0].trim().length > 0) {
      return v[0].trim()
    }
  }
  return undefined
}

const normalizeEpochMs = (raw: number): number | undefined => {
  if (!Number.isFinite(raw) || raw <= 0) return undefined
  // Heuristic: values under 1e11 are Unix epoch seconds; >= 1e11 are epoch milliseconds.
  return raw < 100_000_000_000 ? Math.round(raw * 1000) : Math.round(raw)
}

const PLAIN_SIGNED_NUMBER_RE = /^[+-]?\d+(?:\.\d+)?$/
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
  const tokenRe = /(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)(?![a-zA-Z])/gi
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

const parseIsoOrHttpDateMs = (raw: string): number | undefined => {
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

const parseNaturalTryAgainAtMs = (text: string, nowMs: number): number | undefined => {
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

const detectWindowKind = (text: string): ProviderUsageLimitWindowKind | undefined => {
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

const hasTrueHttp429Signal = (text: string): boolean => {
  if (!text.includes("429")) return false
  const stripped = text.replace(HTTP_429_FALSE_POSITIVE_RE, "")
  return HTTP_429_POSITIVE_RE.test(stripped)
}

const asRecord = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null

export const classifyProviderUsageLimit = (
  input: ClassifyProviderUsageLimitInput
): ProviderUsageLimit | null => {
  const nowMs = input.nowMs ?? Date.now()
  const provider: ProviderUsageLimitProvider = input.provider ?? "unknown"
  const status = input.status

  let bodyObj: Record<string, unknown> | null = null
  let bodyRawText = ""
  if (typeof input.body === "string") {
    bodyRawText = input.body
    try {
      bodyObj = asRecord(JSON.parse(input.body))
    } catch {
      bodyObj = null
    }
  } else if (input.body !== undefined && input.body !== null) {
    bodyObj = asRecord(input.body)
    try {
      bodyRawText = JSON.stringify(input.body)
    } catch {
      bodyRawText = ""
    }
  }

  const errObj = asRecord(bodyObj?.["error"]) ?? bodyObj
  const errType = typeof errObj?.["type"] === "string" ? errObj["type"] : ""
  const errCode = typeof errObj?.["code"] === "string" ? errObj["code"] : ""
  const errStatus = typeof errObj?.["status"] === "string" ? errObj["status"] : ""
  const errNumCode = typeof errObj?.["code"] === "number" ? errObj["code"] : undefined
  const errMessage =
    typeof errObj?.["message"] === "string" && errObj["message"].trim().length > 0
      ? errObj["message"].trim()
      : ""

  // Codex structured `codexErrorInfo`
  const codexInfoRaw = errObj?.["codexErrorInfo"] ?? bodyObj?.["codexErrorInfo"]
  const codexInfoStr = typeof codexInfoRaw === "string" ? codexInfoRaw : ""
  const codexInfoObj = asRecord(codexInfoRaw)
  const codexHttpStatus =
    typeof codexInfoObj?.["httpStatusCode"] === "number"
      ? codexInfoObj["httpStatusCode"]
      : undefined

  // Claude CLI `rate_limit_info`
  const apiErrorParams = asRecord(bodyObj?.["api_error_params"])
  const rateLimitInfo =
    asRecord(bodyObj?.["rate_limit_info"]) ??
    asRecord(apiErrorParams?.["rate_limit_info"]) ??
    asRecord(errObj?.["rate_limit_info"])
  const rateLimitStatus =
    typeof rateLimitInfo?.["status"] === "string" ? rateLimitInfo["status"] : ""
  const rateLimitType =
    typeof rateLimitInfo?.["rateLimitType"] === "string" ? rateLimitInfo["rateLimitType"] : ""

  const endingLower = (input.ending ?? "").trim().toLowerCase()
  if (
    (endingLower === "finished" || endingLower === "completed" || endingLower === "end_turn") &&
    status !== 429 &&
    status !== 529
  ) {
    return null
  }
  const rawMessage = (input.text ?? errMessage ?? bodyRawText).trim()
  const combinedSignalText = [
    rawMessage,
    errType,
    errCode,
    errStatus,
    codexInfoStr,
    rateLimitType
  ]
    .filter((s) => s.length > 0)
    .join(" ")

  const isStatusLimit = status === 429 || status === 529 || codexHttpStatus === 429 || errNumCode === 429
  const isEndingLimit = endingLower === "usage_limit" || endingLower === "no_capacity"
  const isStructuredLimit =
    errType === "rate_limit_error" ||
    errType === "overloaded_error" ||
    errCode === "rate_limit_exceeded" ||
    errCode === "insufficient_quota" ||
    errCode === "usage_limit" ||
    errStatus === "RESOURCE_EXHAUSTED" ||
    codexInfoStr === "usageLimitExceeded" ||
    codexInfoStr === "rateLimitExceeded" ||
    rateLimitStatus === "rejected" ||
    bodyObj?.["error"] === "rate_limit"

  const isTextLimit =
    USAGE_LIMIT_TEXT_RE.test(combinedSignalText) || hasTrueHttp429Signal(combinedSignalText)

  if (!isStatusLimit && !isEndingLimit && !isStructuredLimit && !isTextLimit) {
    return null
  }

  let resetAtMs: number | undefined
  let retryAfterMs: number | undefined

  // 1. Check structured body reset timestamps first
  const candidateEpochFields: ReadonlyArray<unknown> = [
    rateLimitInfo?.["resetsAt"],
    rateLimitInfo?.["resets_at"],
    bodyObj?.["resetsAt"],
    bodyObj?.["resets_at"],
    bodyObj?.["reset_at_ms"],
    bodyObj?.["resetAtMs"],
    errObj?.["resetsAt"],
    errObj?.["resets_at"],
    errObj?.["reset_at_ms"],
    errObj?.["resetAtMs"]
  ]
  for (const val of candidateEpochFields) {
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      resetAtMs = normalizeEpochMs(val)
      if (resetAtMs !== undefined) break
    } else if (typeof val === "string" && val.trim().length > 0) {
      const trimmedVal = val.trim()
      if (PLAIN_SIGNED_NUMBER_RE.test(trimmedVal)) {
        const asNum = Number(trimmedVal)
        if (Number.isFinite(asNum) && asNum > 0) {
          resetAtMs = normalizeEpochMs(asNum)
        }
      } else {
        resetAtMs = parseIsoOrHttpDateMs(trimmedVal)
      }
      if (resetAtMs !== undefined) break
    }
  }

  // Google/Gemini `error.details[]` `RetryInfo.retryDelay` (e.g. "42s" / "12.5s")
  if (resetAtMs === undefined && retryAfterMs === undefined && Array.isArray(errObj?.["details"])) {
    for (const detail of errObj["details"] as ReadonlyArray<unknown>) {
      const d = asRecord(detail)
      if (!d) continue
      const atType = typeof d["@type"] === "string" ? d["@type"] : ""
      if (atType.includes("RetryInfo") && typeof d["retryDelay"] === "string") {
        const ms = parseProviderDurationMs(d["retryDelay"])
        if (ms !== undefined && ms > 0) {
          retryAfterMs = ms
          resetAtMs = nowMs + ms
          break
        }
      }
    }
  }

  // 2. Check HTTP headers (Anthropic, OpenAI, RFC 7231)
  if (input.headers) {
    // OpenAI `retry-after-ms`
    const retryAfterMsHeader = getHeaderValue(input.headers, "retry-after-ms")
    if (retryAfterMs === undefined && retryAfterMsHeader !== undefined) {
      const parsedMs = Number(retryAfterMsHeader)
      if (Number.isFinite(parsedMs) && parsedMs > 0) {
        retryAfterMs = Math.round(parsedMs)
        if (resetAtMs === undefined) resetAtMs = nowMs + retryAfterMs
      }
    }

    // Standard RFC 7231 `Retry-After` (delta-seconds or HTTP-date)
    const retryAfterHeader = getHeaderValue(input.headers, "retry-after")
    if (retryAfterHeader !== undefined) {
      const trimmedRetry = retryAfterHeader.trim()
      if (PLAIN_SIGNED_NUMBER_RE.test(trimmedRetry)) {
        const secs = Number(trimmedRetry)
        if (Number.isFinite(secs) && secs >= 0) {
          const ms = Math.round(secs * 1000)
          if (retryAfterMs === undefined) retryAfterMs = ms
          if (resetAtMs === undefined) resetAtMs = nowMs + ms
        }
      } else {
        const dateMs = parseIsoOrHttpDateMs(trimmedRetry)
        if (dateMs !== undefined) {
          if (resetAtMs === undefined) resetAtMs = dateMs
          if (retryAfterMs === undefined) retryAfterMs = Math.max(0, dateMs - nowMs)
        }
      }
    }

    // Anthropic ISO-8601 reset headers
    const anthropicHeaders = [
      "anthropic-ratelimit-unified-reset",
      "anthropic-ratelimit-requests-reset",
      "anthropic-ratelimit-tokens-reset",
      "anthropic-ratelimit-input-tokens-reset",
      "anthropic-ratelimit-output-tokens-reset"
    ]
    for (const h of anthropicHeaders) {
      const raw = getHeaderValue(input.headers, h)
      if (!raw) continue
      const trimmedRaw = raw.trim()
      let ms: number | undefined
      if (PLAIN_SIGNED_NUMBER_RE.test(trimmedRaw)) {
        const parsedNum = Number(trimmedRaw)
        if (Number.isFinite(parsedNum) && parsedNum > 0) {
          ms = normalizeEpochMs(parsedNum)
        }
      } else {
        ms = parseIsoOrHttpDateMs(trimmedRaw)
      }
      if (ms !== undefined) {
        if (resetAtMs === undefined || ms > resetAtMs) {
          resetAtMs = ms
          retryAfterMs = Math.max(0, ms - nowMs)
        }
      }
    }

    // OpenAI duration reset headers (`"1m30s"`, `"6s"`, `"250ms"`)
    for (const h of ["x-ratelimit-reset-requests", "x-ratelimit-reset-tokens"]) {
      const raw = getHeaderValue(input.headers, h)
      if (!raw) continue
      const durMs = parseProviderDurationMs(raw)
      if (durMs !== undefined && durMs > 0) {
        const candidateReset = nowMs + durMs
        if (resetAtMs === undefined || candidateReset > resetAtMs) {
          resetAtMs = candidateReset
          retryAfterMs = durMs
        }
      }
    }

    // Generic `x-ratelimit-reset` (epoch s/ms or ISO)
    const xReset = getHeaderValue(input.headers, "x-ratelimit-reset")
    if (resetAtMs === undefined && xReset !== undefined) {
      const trimmedXReset = xReset.trim()
      if (PLAIN_SIGNED_NUMBER_RE.test(trimmedXReset)) {
        const num = Number(trimmedXReset)
        if (Number.isFinite(num) && num > 0) {
          resetAtMs = normalizeEpochMs(num)
        }
      } else {
        resetAtMs = parseIsoOrHttpDateMs(trimmedXReset)
      }
      if (resetAtMs !== undefined && retryAfterMs === undefined) {
        retryAfterMs = Math.max(0, resetAtMs - nowMs)
      }
    }
  }

  // 3. Parse text patterns (gateway cooldown, Codex "Try again at ...", reset_at_ms=..., retry in ...)
  if (resetAtMs === undefined && rawMessage.length > 0) {
    // Embedded structured `reset_at_ms=<ms>`
    const embeddedMs = /reset_at_ms\s*[:=]\s*(\d{10,16})/i.exec(rawMessage)
    if (embeddedMs) {
      resetAtMs = normalizeEpochMs(Number(embeddedMs[1]))
    }
  }

  if (resetAtMs === undefined && rawMessage.length > 0) {
    // Anthropic / gateway cooldown: "reset after 1h 2m 3s" / "resets in 45s" / "try again in 2m 15s"
    const cooldownRe =
      /\b(?:reset(?:s)?\s+(?:after|in)|retry[\s_-]*(?:after|in|delay)|try\s+again\s+in|available\s+in)\s*[:=]?\s*((?:\d+(?:\.\d+)?\s*(?:h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?|ms)\s*){1,3})/i
    const cooldown = cooldownRe.exec(rawMessage)
    if (cooldown && cooldown[1]) {
      const durMs = parseProviderDurationMs(cooldown[1])
      if (durMs !== undefined && durMs > 0) {
        retryAfterMs = durMs
        resetAtMs = nowMs + durMs
      }
    }
  }

  if (resetAtMs === undefined && rawMessage.length > 0) {
    // Codex natural language: "Try again at 3:37 PM." / "Try again at Nov 11th, 2026 3:37 PM."
    const naturalMs = parseNaturalTryAgainAtMs(rawMessage, nowMs)
    if (naturalMs !== undefined) {
      resetAtMs = naturalMs
    }
  }

  if (resetAtMs === undefined && rawMessage.length > 0) {
    // ISO-8601 timestamp embedded in message
    const isoMatch = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\b/.exec(
      rawMessage
    )
    if (isoMatch && isoMatch[1]) {
      resetAtMs = parseIsoOrHttpDateMs(isoMatch[1])
    }
  }

  if (resetAtMs === undefined && input.cachedResetAtMs !== undefined && input.cachedResetAtMs > 0) {
    resetAtMs = normalizeEpochMs(input.cachedResetAtMs)
  }

  if (retryAfterMs === undefined && resetAtMs !== undefined) {
    retryAfterMs = Math.max(0, resetAtMs - nowMs)
  }

  const scope: ProviderUsageLimitScope =
    status === 529 || errType === "overloaded_error" || OVERLOADED_TEXT_RE.test(combinedSignalText)
      ? endingLower === "no_capacity"
        ? "capacity"
        : "overloaded"
      : errCode === "insufficient_quota" ||
          codexInfoStr === "usageLimitExceeded" ||
          errStatus === "RESOURCE_EXHAUSTED" ||
          QUOTA_TEXT_RE.test(combinedSignalText)
        ? "quota_exhausted"
        : "rate_limit"

  const windowKind = detectWindowKind(combinedSignalText)
  const fallbackMsg =
    scope === "overloaded"
      ? "Provider is temporarily overloaded."
      : scope === "capacity"
        ? "Provider capacity temporarily exhausted."
        : scope === "quota_exhausted"
          ? "Provider usage quota exceeded."
          : "Provider rate limit exceeded."

  const cleanMessage = sanitizeProviderShortText(
    rawMessage.length > 0 ? rawMessage : fallbackMsg,
    512
  )

  return {
    code: "usage_limit",
    provider,
    scope,
    message: cleanMessage || fallbackMsg,
    ...(status !== undefined ? { httpStatus: status } : codexHttpStatus !== undefined ? { httpStatus: codexHttpStatus } : {}),
    retryable: scope !== "quota_exhausted" || resetAtMs !== undefined,
    ...(resetAtMs !== undefined ? { resetAtMs } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(windowKind !== undefined ? { windowKind } : {}),
    ...(input.providerAccountId !== undefined && input.providerAccountId.trim().length > 0
      ? { providerAccountId: input.providerAccountId.trim() }
      : {})
  }
}

export const encodeUsageLimitCloudEvent = (
  limit: ProviderUsageLimit,
  opts?: { readonly createdAtMs?: number | undefined }
): CanonicalCloudEventInput => ({
  kind: CC_EV_FAILED,
  text: redactProviderSecrets(limit.message),
  failed: true,
  stopReason: "usage_limit",
  toolName: PROVIDER_USAGE_LIMIT_TOOL_NAME,
  toolArgs: JSON.stringify(limit),
  createdAtMs: opts?.createdAtMs ?? Date.now()
})

export const parseUsageLimitFromCloudEvent = (ev: {
  readonly kind?: string | undefined
  readonly stopReason?: string | undefined
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly text?: string | undefined
  readonly createdAtMs?: number | undefined
}): ProviderUsageLimit | null => {
  if (ev.toolName === PROVIDER_USAGE_LIMIT_TOOL_NAME && typeof ev.toolArgs === "string") {
    try {
      const parsed = asRecord(JSON.parse(ev.toolArgs))
      if (parsed && parsed["code"] === "usage_limit" && typeof parsed["message"] === "string") {
        const providerRaw = parsed["provider"]
        const provider: ProviderUsageLimitProvider =
          providerRaw === "anthropic" ||
          providerRaw === "openai" ||
          providerRaw === "google" ||
          providerRaw === "openagents"
            ? providerRaw
            : "unknown"
        const scopeRaw = parsed["scope"]
        const scope: ProviderUsageLimitScope =
          scopeRaw === "rate_limit" ||
          scopeRaw === "quota_exhausted" ||
          scopeRaw === "overloaded" ||
          scopeRaw === "capacity"
            ? scopeRaw
            : "rate_limit"
        const windowRaw = parsed["windowKind"]
        const windowKind: ProviderUsageLimitWindowKind | undefined =
          windowRaw === "session" ||
          windowRaw === "daily" ||
          windowRaw === "weekly" ||
          windowRaw === "monthly" ||
          windowRaw === "minute" ||
          windowRaw === "unknown"
            ? windowRaw
            : undefined
        return {
          code: "usage_limit",
          provider,
          scope,
          message: redactProviderSecrets(parsed["message"]),
          ...(typeof parsed["httpStatus"] === "number" ? { httpStatus: parsed["httpStatus"] } : {}),
          retryable: parsed["retryable"] !== false,
          ...(typeof parsed["resetAtMs"] === "number" && Number.isFinite(parsed["resetAtMs"])
            ? { resetAtMs: parsed["resetAtMs"] }
            : {}),
          ...(typeof parsed["retryAfterMs"] === "number" && Number.isFinite(parsed["retryAfterMs"])
            ? { retryAfterMs: parsed["retryAfterMs"] }
            : {}),
          ...(windowKind !== undefined ? { windowKind } : {}),
          ...(typeof parsed["providerAccountId"] === "string" &&
          parsed["providerAccountId"].trim().length > 0
            ? { providerAccountId: parsed["providerAccountId"].trim() }
            : {})
        }
      }
    } catch {
      // fall through to heuristic classification
    }
  }
  if (ev.stopReason === "usage_limit" || ev.stopReason === "no_capacity") {
    return classifyProviderUsageLimit({
      ending: ev.stopReason,
      text: ev.text ?? "",
      nowMs: ev.createdAtMs ?? Date.now()
    })
  }
  return null
}

// ---- Terminal Settlement Engine (`TurnLifecycleSettler`) ----

export interface OpenToolRecord {
  readonly toolId: string
  readonly toolName: string
  readonly toolArgs: string
}

export interface PendingApprovalRecord {
  readonly ticket: number
  readonly title: string
  readonly command: string
  readonly question: boolean
}

export interface TurnLifecycleSettler {
  readonly observe: (ev: CanonicalCloudEventInput) => ReadonlyArray<CanonicalCloudEventInput>
  readonly observeMany: (
    events: ReadonlyArray<CanonicalCloudEventInput>
  ) => ReadonlyArray<CanonicalCloudEventInput>
  readonly settleOnAbort: (opts: {
    readonly reason: "stopped" | "cancelled" | "failed" | "process_exit" | "usage_limit"
    readonly message?: string | undefined
    readonly usageLimit?: ProviderUsageLimit | undefined
    readonly nowMs?: number | undefined
  }) => ReadonlyArray<CanonicalCloudEventInput>
  readonly isSettled: () => boolean
  readonly getOpenTools: () => ReadonlyArray<OpenToolRecord>
  readonly getPendingApprovals: () => ReadonlyArray<PendingApprovalRecord>
}

const isTerminalCloudKind = (kind: CanonicalCloudEventKind): boolean =>
  kind === CC_EV_COMPLETED || kind === CC_EV_FAILED || kind === CC_EV_CANCELLED

export const createTurnLifecycleSettler = (): TurnLifecycleSettler => {
  const openTools = new Map<string, OpenToolRecord>()
  const pendingApprovals = new Map<number, PendingApprovalRecord>()
  let settled = false
  let synthToolCounter = 0

  const resolveToolKey = (ev: CanonicalCloudEventInput): string => {
    const id = (ev.toolId ?? "").trim()
    if (id.length > 0) return id
    const name = (ev.toolName ?? "Bash").trim()
    const args = (ev.toolArgs ?? "").trim()
    return `${name}\0${args}`
  }

  const flushPendingResources = (
    terminalReason: string,
    nowMs: number
  ): Array<CanonicalCloudEventInput> => {
    const out: Array<CanonicalCloudEventInput> = []
    for (const approval of pendingApprovals.values()) {
      out.push({
        kind: CC_EV_APPROVAL,
        approvalStatus: "denied",
        ticket: approval.ticket,
        text: `Settled on turn termination (${terminalReason})`,
        toolArgs: approval.command,
        question: approval.question,
        createdAtMs: nowMs
      })
    }
    pendingApprovals.clear()

    for (const tool of openTools.values()) {
      out.push({
        kind: CC_EV_TOOL_RESULT,
        toolId: tool.toolId,
        toolName: tool.toolName,
        toolArgs: tool.toolArgs,
        text: "Interrupted before completion",
        failed: true,
        stopReason: terminalReason,
        createdAtMs: nowMs
      })
    }
    openTools.clear()
    return out
  }

  const observe = (ev: CanonicalCloudEventInput): ReadonlyArray<CanonicalCloudEventInput> => {
    if (settled) return []
    const nowMs = ev.createdAtMs ?? Date.now()

    if (ev.kind === CC_EV_TOOL_CALL || ev.kind === CC_EV_TOOL_PROGRESS) {
      const key = resolveToolKey(ev)
      if (!openTools.has(key)) {
        synthToolCounter += 1
        openTools.set(key, {
          toolId: (ev.toolId ?? "").trim() || `tool-${synthToolCounter}`,
          toolName: (ev.toolName ?? "Bash").trim() || "Bash",
          toolArgs: ev.toolArgs ?? ""
        })
      }
      return [ev]
    }

    if (ev.kind === CC_EV_TOOL_RESULT) {
      const key = resolveToolKey(ev)
      if (!openTools.delete(key) && ev.toolId) {
        // Also try matching by toolId value or toolName+toolArgs fallback
        for (const [k, rec] of openTools.entries()) {
          if (rec.toolId === ev.toolId || (rec.toolName === ev.toolName && rec.toolArgs === (ev.toolArgs ?? ""))) {
            openTools.delete(k)
            break
          }
        }
      } else if (openTools.size > 0 && !ev.toolId) {
        // Match first open tool with same name+args if `ask` emitted without toolId
        for (const [k, rec] of openTools.entries()) {
          if (rec.toolName === (ev.toolName ?? "Bash") && rec.toolArgs === (ev.toolArgs ?? "")) {
            openTools.delete(k)
            break
          }
        }
      }
      return [ev]
    }

    if (ev.kind === CC_EV_APPROVAL) {
      const ticket = ev.ticket ?? 0
      if (ev.approvalStatus === "requested") {
        pendingApprovals.set(ticket, {
          ticket,
          title: ev.text ?? "",
          command: ev.toolArgs ?? "",
          question: ev.question === true
        })
      } else if (
        ev.approvalStatus === "approved" ||
        ev.approvalStatus === "denied" ||
        ev.approvalStatus === "steered"
      ) {
        pendingApprovals.delete(ticket)
      }
      return [ev]
    }

    if (isTerminalCloudKind(ev.kind)) {
      const reason = ev.stopReason && ev.stopReason.length > 0 ? ev.stopReason : ev.kind
      const preEvents = flushPendingResources(reason, nowMs)
      settled = true
      return [...preEvents, ev]
    }

    return [ev]
  }

  const observeMany = (
    events: ReadonlyArray<CanonicalCloudEventInput>
  ): ReadonlyArray<CanonicalCloudEventInput> => {
    const out: Array<CanonicalCloudEventInput> = []
    for (const ev of events) {
      out.push(...observe(ev))
    }
    return out
  }

  const settleOnAbort: TurnLifecycleSettler["settleOnAbort"] = (opts) => {
    if (settled) return []
    const nowMs = opts.nowMs ?? Date.now()
    const preEvents = flushPendingResources(opts.reason, nowMs)
    settled = true

    if (opts.reason === "usage_limit" && opts.usageLimit) {
      return [...preEvents, encodeUsageLimitCloudEvent(opts.usageLimit, { createdAtMs: nowMs })]
    }
    if (opts.reason === "stopped" || opts.reason === "cancelled") {
      return [
        ...preEvents,
        {
          kind: CC_EV_CANCELLED,
          text: redactProviderSecrets(opts.message ?? ""),
          stopReason: opts.reason,
          createdAtMs: nowMs
        }
      ]
    }
    return [
      ...preEvents,
      {
        kind: CC_EV_FAILED,
        text: redactProviderSecrets(opts.message ?? `Turn terminated (${opts.reason})`),
        failed: true,
        stopReason: opts.reason,
        createdAtMs: nowMs
      }
    ]
  }

  return {
    observe,
    observeMany,
    settleOnAbort,
    isSettled: () => settled,
    getOpenTools: () => Array.from(openTools.values()),
    getPendingApprovals: () => Array.from(pendingApprovals.values())
  }
}

// ---- Shared Normalizer Context ----

export interface HarnessNormalizerContext {
  readonly provider?: ProviderUsageLimitProvider | undefined
  readonly providerAccountId?: string | undefined
  readonly now?: (() => number) | undefined
}

const getNow = (ctx?: HarnessNormalizerContext): number => (ctx?.now ? ctx.now() : Date.now())

const asString = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback)
const asNumber = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback
const asBool = (v: unknown, fallback = false): boolean => (typeof v === "boolean" ? v : fallback)

const parseStringOptions = (raw: unknown): Array<string> => {
  if (Array.isArray(raw)) {
    const out: Array<string> = []
    for (const item of raw) {
      if (typeof item === "string" && item.trim().length > 0) {
        out.push(item.trim())
      } else {
        const rec = asRecord(item)
        if (rec) {
          const id = asString(rec["optionId"]) || asString(rec["id"]) || asString(rec["name"])
          if (id.trim().length > 0) out.push(id.trim())
        }
      }
    }
    return out
  }
  return []
}

// ---- 1. `oa-worker` Normalizer ----

export const normalizeOaWorkerEvent = (
  raw: Record<string, unknown>,
  ctx?: HarnessNormalizerContext
): ReadonlyArray<CanonicalCloudEventInput> => {
  const kind = asString(raw["kind"])
  const nowMs = getNow(ctx)

  switch (kind) {
    case "turn": {
      const source = asString(raw["source"])
      return [
        source === "resume"
          ? { kind: CC_EV_STARTED, text: "", stopReason: "resumed", createdAtMs: nowMs }
          : { kind: CC_EV_STARTED, text: asString(raw["text"]), createdAtMs: nowMs }
      ]
    }
    case "phase": {
      const label = asString(raw["label"]).trim()
      if (label.length === 0) return []
      const phase = asString(raw["phase"]).trim() || "warmup"
      return [
        {
          kind: CC_EV_STARTED,
          text: label,
          toolArgs: asString(raw["detail"]).trim(),
          stopReason: `phase:${phase}`,
          createdAtMs: nowMs
        }
      ]
    }
    case "thought":
      return [{ kind: CC_EV_THINKING_DELTA, text: asString(raw["text"]), createdAtMs: nowMs }]
    case "reply":
      return [{ kind: CC_EV_TEXT_DELTA, text: asString(raw["text"]), createdAtMs: nowMs }]
    case "ask":
      return [
        {
          kind: CC_EV_TOOL_PROGRESS,
          toolName: "Bash",
          toolArgs: asString(raw["command"]),
          ticket: asNumber(raw["ticket"]),
          createdAtMs: nowMs
        }
      ]
    case "command": {
      const exit = asNumber(raw["exit"])
      const timedOut = asBool(raw["timed_out"]) || asBool(raw["timedOut"])
      return [
        {
          kind: CC_EV_TOOL_RESULT,
          toolName: "Bash",
          toolArgs: asString(raw["command"]),
          text: asString(raw["output"]),
          failed: exit !== 0 || timedOut,
          stopReason: timedOut ? "timeout" : String(exit),
          createdAtMs: nowMs
        }
      ]
    }
    case "view":
      return [
        {
          kind: CC_EV_TOOL_RESULT,
          toolName: "Read",
          toolArgs: asString(raw["path"]),
          text: "",
          failed: !asBool(raw["found"]),
          createdAtMs: nowMs
        }
      ]
    case "permit":
      return [
        {
          kind: CC_EV_APPROVAL,
          approvalStatus: "requested",
          text: asString(raw["title"]),
          toolArgs: asString(raw["command"]),
          ticket: asNumber(raw["ticket"]),
          question: asBool(raw["question"]),
          options: parseStringOptions(raw["options"]),
          createdAtMs: nowMs
        }
      ]
    case "stats":
      return [
        {
          kind: CC_EV_USAGE,
          usage: {
            input: asNumber(raw["input_tokens"]),
            output: asNumber(raw["output_tokens"] ?? raw["outputTokens"]),
            cacheRead: asNumber(raw["cache_read_tokens"]),
            cacheWrite: asNumber(raw["cache_write_tokens"]),
            reasoning: asNumber(raw["reasoning_tokens"]),
            ttftMs: asNumber(raw["ttft_ms"] ?? raw["ttftMs"]),
            decodeMs: asNumber(raw["decode_ms"] ?? raw["decodeMs"])
          },
          createdAtMs: nowMs
        }
      ]
    case "ended": {
      const ending = asString(raw["ending"], "finished")
      const text = asString(raw["text"])
      if (ending === "cancelled" || ending === "stopped") {
        return [{ kind: CC_EV_CANCELLED, text, stopReason: ending, createdAtMs: nowMs }]
      }
      const isFailureOrLimitEnding =
        ending === "usage_limit" ||
        ending === "no_capacity" ||
        ending === "failed" ||
        ending === "bad_replies" ||
        raw["usageLimit"] !== undefined
      if (isFailureOrLimitEnding) {
        const explicitReset =
          typeof raw["resetAtMs"] === "number"
            ? raw["resetAtMs"]
            : typeof raw["reset_at_ms"] === "number"
              ? raw["reset_at_ms"]
              : undefined
        const limit = classifyProviderUsageLimit({
          provider: ctx?.provider,
          providerAccountId: ctx?.providerAccountId,
          ending,
          text,
          body: raw["usageLimit"] ?? raw,
          cachedResetAtMs: explicitReset,
          nowMs
        })
        if (limit !== null) {
          return [encodeUsageLimitCloudEvent(limit, { createdAtMs: nowMs })]
        }
      }
      if (ending === "failed" || ending === "bad_replies" || ending === "no_capacity") {
        return [{ kind: CC_EV_FAILED, text, stopReason: ending, failed: true, createdAtMs: nowMs }]
      }
      return [{ kind: CC_EV_COMPLETED, text, stopReason: ending, createdAtMs: nowMs }]
    }
    default:
      return []
  }
}

export const normalizeOaWorkerLine = (
  rawLine: string,
  ctx?: HarnessNormalizerContext
): ReadonlyArray<CanonicalCloudEventInput> => {
  const trimmed = rawLine.trim()
  if (trimmed.length === 0 || trimmed[0] !== "{") return []
  try {
    const parsed = asRecord(JSON.parse(trimmed))
    if (!parsed) return []
    return normalizeOaWorkerEvent(parsed, ctx)
  } catch {
    return []
  }
}

// ---- 2. `claude-code` Stream Normalizer (`--output-format stream-json --verbose`) ----

export interface ClaudeStreamNormalizer {
  readonly push: (frame: Record<string, unknown>) => ReadonlyArray<CanonicalCloudEventInput>
  readonly pushLine: (rawLine: string) => ReadonlyArray<CanonicalCloudEventInput>
  readonly resolveControlRequestId: (ticket: number) => string | undefined
  readonly getCachedResetAtMs: () => number | undefined
}

const formatToolArgsCompact = (toolName: string, input: unknown): string => {
  const rec = asRecord(input)
  if (!rec) return typeof input === "string" ? input : ""
  const lower = toolName.toLowerCase()
  if (lower === "bash" && typeof rec["command"] === "string") return rec["command"]
  if (
    (lower === "read" || lower === "view" || lower === "edit" || lower === "write") &&
    typeof rec["file_path"] === "string"
  ) {
    return rec["file_path"]
  }
  if (typeof rec["path"] === "string") return rec["path"]
  if (typeof rec["command"] === "string") return rec["command"]
  try {
    return JSON.stringify(rec)
  } catch {
    return ""
  }
}

export const createClaudeStreamNormalizer = (
  ctx?: HarnessNormalizerContext
): ClaudeStreamNormalizer => {
  const provider: ProviderUsageLimitProvider = ctx?.provider ?? "anthropic"
  const activeBlocks = new Map<
    number,
    {
      readonly blockType: "thinking" | "text" | "tool_use"
      readonly toolId?: string | undefined
      readonly toolName?: string | undefined
      inputJson: string
    }
  >()
  const streamedThinkingBlocks = new Set<number>()
  const streamedTextBlocks = new Set<number>()
  const emittedToolIds = new Set<string>()
  const toolMetaById = new Map<string, { readonly name: string; readonly args: string }>()
  const controlRequestByTicket = new Map<number, string>()
  let nextTicket = 1
  let cachedResetAtMs: number | undefined

  const extractToolResultText = (content: unknown): string => {
    if (typeof content === "string") return content
    if (Array.isArray(content)) {
      const parts: Array<string> = []
      for (const item of content) {
        const rec = asRecord(item)
        if (rec && typeof rec["text"] === "string") parts.push(rec["text"])
      }
      return parts.join("\n")
    }
    return ""
  }

  const push = (frame: Record<string, unknown>): ReadonlyArray<CanonicalCloudEventInput> => {
    const nowMs = getNow(ctx)
    const type = asString(frame["type"])
    const out: Array<CanonicalCloudEventInput> = []

    if (type === "system") {
      const subtype = asString(frame["subtype"])
      if (subtype === "init") {
        out.push({
          kind: CC_EV_STARTED,
          text: "",
          stopReason: "claude_init",
          createdAtMs: nowMs
        })
      }
      return out
    }

    if (type === "rate_limit_event") {
      const info = asRecord(frame["rate_limit_info"])
      const rawResets = info?.["resetsAt"] ?? info?.["resets_at"]
      if (typeof rawResets === "number" && Number.isFinite(rawResets)) {
        cachedResetAtMs = normalizeEpochMs(rawResets)
      }
      if (asString(info?.["status"]) === "rejected") {
        const limit = classifyProviderUsageLimit({
          provider,
          providerAccountId: ctx?.providerAccountId,
          body: frame,
          cachedResetAtMs,
          nowMs
        })
        if (limit) out.push(encodeUsageLimitCloudEvent(limit, { createdAtMs: nowMs }))
      }
      return out
    }

    if (type === "stream_event") {
      // Ignore nested subagent stream events (`parent_tool_use_id !== null`) for top-level message fold
      if (frame["parent_tool_use_id"] !== undefined && frame["parent_tool_use_id"] !== null) {
        return []
      }
      const ev = asRecord(frame["event"])
      if (!ev) return []
      const evType = asString(ev["type"])

      if (evType === "content_block_start") {
        const idx = asNumber(ev["index"], -1)
        const block = asRecord(ev["content_block"])
        const bType = asString(block?.["type"])
        if (idx >= 0 && (bType === "thinking" || bType === "text" || bType === "tool_use")) {
          if (bType === "tool_use") {
            const toolId = asString(block?.["id"]) || `claude-tool-${idx}`
            const toolName = asString(block?.["name"]) || "Bash"
            const initArgs = block?.["input"] ? formatToolArgsCompact(toolName, block["input"]) : ""
            activeBlocks.set(idx, {
              blockType: "tool_use",
              toolId,
              toolName,
              inputJson: ""
            })
            if (initArgs.length > 0 && initArgs !== "{}") {
              emittedToolIds.add(toolId)
              toolMetaById.set(toolId, { name: toolName, args: initArgs })
              out.push({
                kind: CC_EV_TOOL_CALL,
                toolId,
                toolName,
                toolArgs: initArgs,
                createdAtMs: nowMs
              })
            }
          } else {
            activeBlocks.set(idx, { blockType: bType, inputJson: "" })
          }
        }
        return out
      }

      if (evType === "content_block_delta") {
        const idx = asNumber(ev["index"], -1)
        const delta = asRecord(ev["delta"])
        const dType = asString(delta?.["type"])
        if (dType === "thinking_delta") {
          const text = asString(delta?.["thinking"])
          if (text.length > 0) {
            if (idx >= 0) streamedThinkingBlocks.add(idx)
            out.push({ kind: CC_EV_THINKING_DELTA, text, createdAtMs: nowMs })
          }
        } else if (dType === "text_delta") {
          const text = asString(delta?.["text"])
          if (text.length > 0) {
            if (idx >= 0) streamedTextBlocks.add(idx)
            out.push({ kind: CC_EV_TEXT_DELTA, text, createdAtMs: nowMs })
          }
        } else if (dType === "input_json_delta") {
          const block = activeBlocks.get(idx)
          if (block && block.blockType === "tool_use") {
            block.inputJson += asString(delta?.["partial_json"])
          }
        }
        return out
      }

      if (evType === "content_block_stop") {
        const idx = asNumber(ev["index"], -1)
        const block = activeBlocks.get(idx)
        activeBlocks.delete(idx)
        if (block && block.blockType === "tool_use" && block.toolId && block.toolName) {
          let parsedInput: unknown = block.inputJson
          if (block.inputJson.trim().length > 0) {
            try {
              parsedInput = JSON.parse(block.inputJson)
            } catch {
              parsedInput = block.inputJson
            }
          }
          const args = formatToolArgsCompact(block.toolName, parsedInput)
          toolMetaById.set(block.toolId, { name: block.toolName, args })
          if (!emittedToolIds.has(block.toolId)) {
            emittedToolIds.add(block.toolId)
            out.push({
              kind: CC_EV_TOOL_CALL,
              toolId: block.toolId,
              toolName: block.toolName,
              toolArgs: args,
              createdAtMs: nowMs
            })
          }
        }
        return out
      }

      if (evType === "message_delta") {
        const usage = asRecord(ev["usage"])
        if (usage) {
          out.push({
            kind: CC_EV_USAGE,
            usage: {
              input: asNumber(usage["input_tokens"]),
              output: asNumber(usage["output_tokens"]),
              cacheRead: asNumber(usage["cache_read_input_tokens"]),
              cacheWrite: asNumber(usage["cache_creation_input_tokens"]),
              reasoning: 0
            },
            createdAtMs: nowMs
          })
        }
      }
      return out
    }

    if (type === "assistant") {
      const msg = asRecord(frame["message"])
      if (msg?.["error"] === "rate_limit") {
        const limit = classifyProviderUsageLimit({
          provider,
          providerAccountId: ctx?.providerAccountId,
          status: 429,
          body: frame,
          cachedResetAtMs,
          nowMs
        })
        if (limit) out.push(encodeUsageLimitCloudEvent(limit, { createdAtMs: nowMs }))
        return out
      }
      const content = Array.isArray(msg?.["content"]) ? msg["content"] : []
      for (let i = 0; i < content.length; i += 1) {
        const block = asRecord(content[i])
        if (!block) continue
        const bType = asString(block["type"])
        if (bType === "thinking" && !streamedThinkingBlocks.has(i)) {
          const text = asString(block["thinking"])
          if (text.length > 0) {
            out.push({ kind: CC_EV_THINKING_DELTA, text, createdAtMs: nowMs })
          }
        } else if (bType === "text" && !streamedTextBlocks.has(i)) {
          const text = asString(block["text"])
          if (text.length > 0) {
            out.push({ kind: CC_EV_TEXT_DELTA, text, createdAtMs: nowMs })
          }
        } else if (bType === "tool_use") {
          const toolId = asString(block["id"]) || `claude-tool-${i}`
          const toolName = asString(block["name"]) || "Bash"
          const args = formatToolArgsCompact(toolName, block["input"])
          toolMetaById.set(toolId, { name: toolName, args })
          if (!emittedToolIds.has(toolId)) {
            emittedToolIds.add(toolId)
            out.push({
              kind: CC_EV_TOOL_CALL,
              toolId,
              toolName,
              toolArgs: args,
              createdAtMs: nowMs
            })
          }
        }
      }
      // Reset per-message stream-dedupe tracking after snapshot completes
      streamedThinkingBlocks.clear()
      streamedTextBlocks.clear()
      return out
    }

    if (type === "user") {
      const msg = asRecord(frame["message"])
      const content = Array.isArray(msg?.["content"]) ? msg["content"] : []
      for (const item of content) {
        const block = asRecord(item)
        if (!block || block["type"] !== "tool_result") continue
        const toolId = asString(block["tool_use_id"])
        const meta = toolMetaById.get(toolId)
        const isError = asBool(block["is_error"])
        out.push({
          kind: CC_EV_TOOL_RESULT,
          toolId,
          toolName: meta?.name ?? "Bash",
          toolArgs: meta?.args ?? "",
          text: extractToolResultText(block["content"]),
          failed: isError,
          stopReason: isError ? "1" : "0",
          createdAtMs: nowMs
        })
      }
      return out
    }

    if (type === "control_request") {
      const reqId = asString(frame["request_id"]) || `ctrl-${nextTicket}`
      const req = asRecord(frame["request"]) ?? frame
      const subtype = asString(req["subtype"])
      if (subtype === "can_use_tool" || typeof req["tool_name"] === "string") {
        const ticket = nextTicket++
        controlRequestByTicket.set(ticket, reqId)
        const toolName = asString(req["tool_name"]) || "Bash"
        const args = formatToolArgsCompact(toolName, req["input"])
        const isQuestion = toolName === "AskUserQuestion"
        const rawOptions = parseStringOptions(req["options"])
        out.push({
          kind: CC_EV_APPROVAL,
          approvalStatus: "requested",
          ticket,
          question: isQuestion,
          text: isQuestion
            ? asString(asRecord(req["input"])?.["question"]) || "User input requested"
            : `Allow ${toolName}`,
          toolName,
          toolArgs: args,
          options: rawOptions.length > 0 ? rawOptions : ["allow_once", "allow_session", "deny"],
          createdAtMs: nowMs
        })
      }
      return out
    }

    if (type === "result") {
      const usage = asRecord(frame["usage"])
      if (usage) {
        out.push({
          kind: CC_EV_USAGE,
          usage: {
            input: asNumber(usage["input_tokens"]),
            output: asNumber(usage["output_tokens"]),
            cacheRead: asNumber(usage["cache_read_input_tokens"]),
            cacheWrite: asNumber(usage["cache_creation_input_tokens"]),
            reasoning: 0
          },
          createdAtMs: nowMs
        })
      }

      const subtype = asString(frame["subtype"])
      const isError = asBool(frame["is_error"]) || (subtype.length > 0 && subtype !== "success")
      const terminalReason = asString(frame["terminal_reason"])
      const apiStatus =
        typeof frame["api_error_status"] === "number" ? frame["api_error_status"] : undefined
      const resultText =
        asString(frame["result"]) ||
        (Array.isArray(frame["errors"])
          ? frame["errors"].filter((x): x is string => typeof x === "string").join("; ")
          : "")

      if (
        terminalReason === "aborted_tools" ||
        terminalReason === "aborted_streaming" ||
        subtype === "cancelled" ||
        subtype === "interrupted"
      ) {
        out.push({
          kind: CC_EV_CANCELLED,
          text: redactProviderSecrets(resultText),
          stopReason: terminalReason || subtype || "cancelled",
          createdAtMs: nowMs
        })
        return out
      }

      if (isError || apiStatus === 429 || apiStatus === 529) {
        const limit = classifyProviderUsageLimit({
          provider,
          providerAccountId: ctx?.providerAccountId,
          status: apiStatus,
          body: frame,
          text: resultText,
          cachedResetAtMs,
          nowMs
        })
        if (limit) {
          out.push(encodeUsageLimitCloudEvent(limit, { createdAtMs: nowMs }))
          return out
        }
        out.push({
          kind: CC_EV_FAILED,
          text: redactProviderSecrets(resultText || subtype || "Claude execution failed"),
          failed: true,
          stopReason: terminalReason || subtype || "failed",
          createdAtMs: nowMs
        })
        return out
      }

      out.push({
        kind: CC_EV_COMPLETED,
        text: resultText,
        stopReason: subtype || "finished",
        createdAtMs: nowMs
      })
      return out
    }

    return out
  }

  return {
    push,
    pushLine: (rawLine) => {
      const trimmed = rawLine.trim()
      if (trimmed.length === 0 || trimmed[0] !== "{") return []
      try {
        const parsed = asRecord(JSON.parse(trimmed))
        return parsed ? push(parsed) : []
      } catch {
        return []
      }
    },
    resolveControlRequestId: (ticket) => controlRequestByTicket.get(ticket),
    getCachedResetAtMs: () => cachedResetAtMs
  }
}

// ---- 3. `codex-app-server` JSON-RPC 2.0 Normalizer ----

export interface CodexPendingRequestRef {
  readonly rpcId: string | number
  readonly method: string
  readonly ticket: number
}

export interface CodexAppServerNormalizer {
  readonly push: (message: Record<string, unknown>) => ReadonlyArray<CanonicalCloudEventInput>
  readonly pushLine: (rawLine: string) => ReadonlyArray<CanonicalCloudEventInput>
  readonly resolveApprovalRequest: (ticket: number) => CodexPendingRequestRef | undefined
  readonly getCachedResetAtMs: () => number | undefined
}

const mapCodexItemToolInfo = (
  item: Record<string, unknown>
): { readonly toolId: string; readonly toolName: string; readonly toolArgs: string } => {
  const itemType = asString(item["type"])
  const toolId = asString(item["id"]) || asString(item["callId"]) || "codex-tool"
  if (itemType === "commandExecution") {
    const cmd = Array.isArray(item["command"])
      ? item["command"].filter((x): x is string => typeof x === "string").join(" ")
      : asString(item["command"])
    return { toolId, toolName: "Bash", toolArgs: cmd }
  }
  if (itemType === "fileChange") {
    const changes = Array.isArray(item["changes"]) ? item["changes"] : []
    const paths = changes
      .map((c) => asString(asRecord(c)?.["path"]))
      .filter((p) => p.length > 0)
      .join(", ")
    return { toolId, toolName: "Edit", toolArgs: paths || asString(item["path"]) }
  }
  if (itemType === "mcpToolCall" || itemType === "dynamicToolCall") {
    const name = asString(item["tool"]) || asString(item["name"]) || "mcp"
    const args = formatToolArgsCompact(name, item["arguments"] ?? item["input"])
    return { toolId, toolName: name, toolArgs: args }
  }
  if (itemType === "webSearch") {
    return { toolId, toolName: "WebSearch", toolArgs: asString(item["query"]) }
  }
  return { toolId, toolName: itemType || "Tool", toolArgs: "" }
}

export const createCodexAppServerNormalizer = (
  ctx?: HarnessNormalizerContext
): CodexAppServerNormalizer => {
  const provider: ProviderUsageLimitProvider = ctx?.provider ?? "openai"
  const approvalByTicket = new Map<number, CodexPendingRequestRef>()
  const itemToolById = new Map<string, { readonly toolName: string; readonly toolArgs: string }>()
  let nextTicket = 1
  let cachedResetAtMs: number | undefined

  const push = (message: Record<string, unknown>): ReadonlyArray<CanonicalCloudEventInput> => {
    const nowMs = getNow(ctx)
    const method = asString(message["method"])
    const params = asRecord(message["params"]) ?? {}
    const rpcId =
      typeof message["id"] === "string" || typeof message["id"] === "number"
        ? message["id"]
        : undefined
    const out: Array<CanonicalCloudEventInput> = []

    if (method === "turn/started") {
      out.push({ kind: CC_EV_STARTED, text: "", stopReason: "turn_started", createdAtMs: nowMs })
      return out
    }

    if (
      method === "item/reasoning/summaryTextDelta" ||
      method === "item/reasoning/textDelta"
    ) {
      const delta = asString(params["delta"])
      if (delta.length > 0) {
        out.push({ kind: CC_EV_THINKING_DELTA, text: delta, createdAtMs: nowMs })
      }
      return out
    }

    if (method === "item/agentMessage/delta" || method === "item/plan/delta") {
      const delta = asString(params["delta"])
      if (delta.length > 0) {
        out.push({ kind: CC_EV_TEXT_DELTA, text: delta, createdAtMs: nowMs })
      }
      return out
    }

    if (method === "item/started") {
      const item = asRecord(params["item"])
      if (!item) return out
      const itemType = asString(item["type"])
      if (
        itemType === "commandExecution" ||
        itemType === "fileChange" ||
        itemType === "mcpToolCall" ||
        itemType === "dynamicToolCall" ||
        itemType === "webSearch"
      ) {
        const info = mapCodexItemToolInfo(item)
        itemToolById.set(info.toolId, { toolName: info.toolName, toolArgs: info.toolArgs })
        out.push({
          kind: CC_EV_TOOL_CALL,
          toolId: info.toolId,
          toolName: info.toolName,
          toolArgs: info.toolArgs,
          createdAtMs: nowMs
        })
      }
      return out
    }

    if (
      method === "item/commandExecution/outputDelta" ||
      method === "item/fileChange/outputDelta" ||
      method === "item/mcpToolCall/progress"
    ) {
      const itemId = asString(params["itemId"]) || asString(params["id"]) || "codex-tool"
      const known = itemToolById.get(itemId)
      out.push({
        kind: CC_EV_TOOL_PROGRESS,
        toolId: itemId,
        toolName: known?.toolName ?? (method.includes("fileChange") ? "Edit" : "Bash"),
        toolArgs: known?.toolArgs ?? "",
        text: asString(params["delta"]) || asString(params["message"]),
        createdAtMs: nowMs
      })
      return out
    }

    if (method === "item/completed") {
      const item = asRecord(params["item"])
      if (!item) return out
      const itemType = asString(item["type"])
      if (
        itemType === "commandExecution" ||
        itemType === "fileChange" ||
        itemType === "mcpToolCall" ||
        itemType === "dynamicToolCall" ||
        itemType === "webSearch"
      ) {
        const info = mapCodexItemToolInfo(item)
        const known = itemToolById.get(info.toolId)
        itemToolById.delete(info.toolId)
        const exitCode = typeof item["exitCode"] === "number" ? item["exitCode"] : 0
        const status = asString(item["status"])
        const failed =
          exitCode !== 0 || status === "failed" || status === "declined" || item["error"] !== undefined
        const diffText =
          itemType === "fileChange" && Array.isArray(item["changes"])
            ? item["changes"]
                .map((c) => asString(asRecord(c)?.["diff"]))
                .filter((d) => d.length > 0)
                .join("\n")
            : ""
        const output =
          asString(item["aggregatedOutput"]) ||
          asString(item["output"]) ||
          (typeof item["result"] === "string"
            ? item["result"]
            : item["result"] !== undefined
              ? JSON.stringify(item["result"])
              : "")
        out.push({
          kind: CC_EV_TOOL_RESULT,
          toolId: info.toolId,
          toolName: known?.toolName ?? info.toolName,
          toolArgs: known?.toolArgs || info.toolArgs,
          text: output,
          ...(diffText.length > 0 ? { diff: diffText } : {}),
          failed,
          stopReason: status === "declined" ? "denied" : String(exitCode),
          createdAtMs: nowMs
        })
      }
      return out
    }

    if (method === "thread/tokenUsage/updated") {
      const usage =
        asRecord(asRecord(params["tokenUsage"])?.["total"]) ??
        asRecord(params["tokenUsage"]) ??
        asRecord(params["usage"]) ??
        params
      out.push({
        kind: CC_EV_USAGE,
        usage: {
          input: asNumber(usage["input_tokens"] ?? usage["inputTokens"]),
          output: asNumber(usage["output_tokens"] ?? usage["outputTokens"]),
          cacheRead: asNumber(usage["cached_input_tokens"] ?? usage["cachedInputTokens"]),
          cacheWrite: 0,
          reasoning: asNumber(usage["reasoning_output_tokens"] ?? usage["reasoningOutputTokens"])
        },
        createdAtMs: nowMs
      })
      return out
    }

    if (method === "account/rateLimits/updated") {
      const rateLimits = asRecord(params["rateLimits"]) ?? params
      for (const bucketKey of ["primary", "secondary", "individualLimit"]) {
        const bucket = asRecord(rateLimits[bucketKey])
        const resetsAt = bucket?.["resetsAt"] ?? bucket?.["resets_at"]
        if (typeof resetsAt === "number" && Number.isFinite(resetsAt) && resetsAt > 0) {
          const normalized = normalizeEpochMs(resetsAt)
          if (normalized !== undefined && (cachedResetAtMs === undefined || normalized > cachedResetAtMs)) {
            cachedResetAtMs = normalized
          }
        }
      }
      return out
    }

    // Blocking interactive server requests (approvals / questions)
    if (
      rpcId !== undefined &&
      (method === "item/commandExecution/requestApproval" ||
        method === "execCommandApproval" ||
        method === "item/fileChange/requestApproval" ||
        method === "applyPatchApproval" ||
        method === "item/permissions/requestApproval" ||
        method === "item/tool/requestUserInput")
    ) {
      const ticket = nextTicket++
      approvalByTicket.set(ticket, { rpcId, method, ticket })
      const isQuestion = method === "item/tool/requestUserInput"
      const command = Array.isArray(params["command"])
        ? params["command"].filter((x): x is string => typeof x === "string").join(" ")
        : asString(params["command"]) || asString(params["reason"]) || asString(params["path"])
      const title = isQuestion
        ? asString(params["question"]) ||
          asString(asRecord(Array.isArray(params["questions"]) ? params["questions"][0] : null)?.["question"]) ||
          "User input requested"
        : asString(params["reason"]) ||
          (method.includes("fileChange") || method.includes("Patch")
            ? "Allow file change"
            : "Allow command execution")
      const options = isQuestion
        ? parseStringOptions(
            asRecord(Array.isArray(params["questions"]) ? params["questions"][0] : null)?.["options"] ??
              params["options"]
          )
        : ["accept", "acceptForSession", "decline", "cancel"]
      out.push({
        kind: CC_EV_APPROVAL,
        approvalStatus: "requested",
        ticket,
        question: isQuestion,
        text: title,
        toolArgs: command,
        options,
        createdAtMs: nowMs
      })
      return out
    }

    if (method === "error") {
      const err = asRecord(params["error"]) ?? params
      const msg = asString(err["message"]) || asString(params["message"]) || "Codex runtime error"
      const limit = classifyProviderUsageLimit({
        provider,
        providerAccountId: ctx?.providerAccountId,
        body: err,
        text: msg,
        cachedResetAtMs,
        nowMs
      })
      if (limit) {
        out.push(encodeUsageLimitCloudEvent(limit, { createdAtMs: nowMs }))
      } else if (params["willRetry"] !== true) {
        out.push({
          kind: CC_EV_FAILED,
          text: redactProviderSecrets(msg),
          failed: true,
          stopReason: "error",
          createdAtMs: nowMs
        })
      }
      return out
    }

    if (method === "turn/completed") {
      const turn = asRecord(params["turn"]) ?? params
      const status = asString(turn["status"], "completed")
      const err = asRecord(turn["error"]) ?? asRecord(params["error"])
      const errMsg = asString(err?.["message"]) || asString(turn["message"])

      if (status === "interrupted" || status === "cancelled") {
        out.push({
          kind: CC_EV_CANCELLED,
          text: redactProviderSecrets(errMsg),
          stopReason: status,
          createdAtMs: nowMs
        })
        return out
      }

      if (status === "failed" || err !== null) {
        const limit = classifyProviderUsageLimit({
          provider,
          providerAccountId: ctx?.providerAccountId,
          body: err ?? turn,
          text: errMsg,
          cachedResetAtMs,
          nowMs
        })
        if (limit) {
          out.push(encodeUsageLimitCloudEvent(limit, { createdAtMs: nowMs }))
          return out
        }
        out.push({
          kind: CC_EV_FAILED,
          text: redactProviderSecrets(errMsg || "Codex turn failed"),
          failed: true,
          stopReason: "failed",
          createdAtMs: nowMs
        })
        return out
      }

      out.push({
        kind: CC_EV_COMPLETED,
        text: asString(turn["finalMessage"]),
        stopReason: "finished",
        createdAtMs: nowMs
      })
      return out
    }

    return out
  }

  return {
    push,
    pushLine: (rawLine) => {
      const trimmed = rawLine.trim()
      if (trimmed.length === 0 || trimmed[0] !== "{") return []
      try {
        const parsed = asRecord(JSON.parse(trimmed))
        return parsed ? push(parsed) : []
      } catch {
        return []
      }
    },
    resolveApprovalRequest: (ticket) => approvalByTicket.get(ticket),
    getCachedResetAtMs: () => cachedResetAtMs
  }
}

// ---- 4. ACP Normalizer (`gemini-acp`, `antigravity-acp`, strict generic `acp`) ----

export type AcpHarnessFlavor = "gemini-acp" | "antigravity-acp" | "acp"

export interface AcpPendingPermissionRef {
  readonly rpcId: string | number
  readonly ticket: number
  readonly options: ReadonlyArray<{
    readonly optionId: string
    readonly name: string
    readonly kind: string
  }>
}

export interface AcpNormalizer {
  readonly harness: AcpHarnessFlavor
  readonly push: (message: Record<string, unknown>) => ReadonlyArray<CanonicalCloudEventInput>
  readonly pushLine: (rawLine: string) => ReadonlyArray<CanonicalCloudEventInput>
  readonly resolvePermissionRequest: (ticket: number) => AcpPendingPermissionRef | undefined
}

const mapAcpToolKindToName = (rawKind: string, title: string): string => {
  switch (rawKind.toLowerCase()) {
    case "read":
      return "Read"
    case "execute":
      return "Bash"
    case "edit":
    case "delete":
    case "move":
      return "Edit"
    case "search":
      return "Grep"
    case "fetch":
      return "WebFetch"
    default:
      return title.trim().length > 0 ? title.trim() : "Tool"
  }
}

const extractAcpContentText = (content: unknown, rawOutput: unknown): { readonly text: string; readonly diff: string } => {
  const texts: Array<string> = []
  const diffs: Array<string> = []
  if (typeof content === "string") {
    texts.push(content)
  } else if (Array.isArray(content)) {
    for (const item of content) {
      const rec = asRecord(item)
      if (!rec) continue
      const cType = asString(rec["type"])
      if (cType === "diff") {
        const d = asString(rec["diff"]) || asString(rec["newText"])
        if (d.length > 0) diffs.push(d)
      } else if (typeof rec["text"] === "string") {
        texts.push(rec["text"])
      } else {
        const inner = asRecord(rec["content"])
        if (inner && typeof inner["text"] === "string") texts.push(inner["text"])
      }
    }
  } else {
    const rec = asRecord(content)
    if (rec && typeof rec["text"] === "string") texts.push(rec["text"])
  }

  if (texts.length === 0 && rawOutput !== undefined && rawOutput !== null) {
    if (typeof rawOutput === "string") {
      texts.push(rawOutput)
    } else {
      try {
        texts.push(JSON.stringify(rawOutput))
      } catch {
        // ignore
      }
    }
  }
  return { text: texts.join("\n"), diff: diffs.join("\n") }
}

const extractAcpToolArgs = (update: Record<string, unknown>): string => {
  const rawInput = asRecord(update["rawInput"])
  if (rawInput) {
    if (typeof rawInput["command"] === "string") return rawInput["command"]
    if (typeof rawInput["path"] === "string") return rawInput["path"]
    if (typeof rawInput["file_path"] === "string") return rawInput["file_path"]
    if (typeof rawInput["url"] === "string") return rawInput["url"]
    if (typeof rawInput["query"] === "string") return rawInput["query"]
  }
  if (Array.isArray(update["locations"]) && update["locations"].length > 0) {
    const first = asRecord(update["locations"][0])
    if (first && typeof first["path"] === "string") return first["path"]
  }
  return asString(update["title"])
}

export const createAcpNormalizer = (
  harness: AcpHarnessFlavor,
  ctx?: HarnessNormalizerContext
): AcpNormalizer => {
  const provider: ProviderUsageLimitProvider =
    ctx?.provider ?? (harness === "acp" ? "unknown" : "google")
  const permissionByTicket = new Map<number, AcpPendingPermissionRef>()
  const toolMetaById = new Map<string, { readonly toolName: string; readonly toolArgs: string }>()
  let nextTicket = 1

  const push = (message: Record<string, unknown>): ReadonlyArray<CanonicalCloudEventInput> => {
    const nowMs = getNow(ctx)
    const method = asString(message["method"])
    const params = asRecord(message["params"])
    const rpcId =
      typeof message["id"] === "string" || typeof message["id"] === "number"
        ? message["id"]
        : undefined
    const out: Array<CanonicalCloudEventInput> = []

    // 1. Incoming ACP `session/update` notifications
    if (method === "session/update" && params) {
      const update = asRecord(params["update"]) ?? params
      const kind = asString(update["sessionUpdate"])

      if (kind === "agent_thought_chunk" || kind === "agent_thought") {
        const content = asRecord(update["content"])
        const text = asString(content?.["text"]) || asString(update["text"])
        if (text.length > 0) {
          out.push({ kind: CC_EV_THINKING_DELTA, text, createdAtMs: nowMs })
        }
        return out
      }

      if (kind === "agent_message_chunk" || kind === "agent_message") {
        const content = asRecord(update["content"])
        const text = asString(content?.["text"]) || asString(update["text"])
        if (text.length > 0) {
          out.push({ kind: CC_EV_TEXT_DELTA, text, createdAtMs: nowMs })
        }
        return out
      }

      if (kind === "tool_call") {
        const toolId = asString(update["toolCallId"]) || `acp-tool-${toolMetaById.size + 1}`
        const title = asString(update["title"])
        const toolName = mapAcpToolKindToName(asString(update["kind"]), title)
        const toolArgs = extractAcpToolArgs(update)
        toolMetaById.set(toolId, { toolName, toolArgs })
        out.push({
          kind: CC_EV_TOOL_CALL,
          toolId,
          toolName,
          toolArgs,
          createdAtMs: nowMs
        })
        return out
      }

      if (kind === "tool_call_update") {
        const toolId = asString(update["toolCallId"]) || "acp-tool"
        const known = toolMetaById.get(toolId)
        const title = asString(update["title"])
        const toolName =
          known?.toolName ?? mapAcpToolKindToName(asString(update["kind"]), title)
        const toolArgs = known?.toolArgs || extractAcpToolArgs(update)
        const status = asString(update["status"])
        const { text, diff } = extractAcpContentText(update["content"], update["rawOutput"])

        if (status === "completed" || status === "failed" || status === "cancelled") {
          toolMetaById.delete(toolId)
          out.push({
            kind: CC_EV_TOOL_RESULT,
            toolId,
            toolName,
            toolArgs,
            text,
            ...(diff.length > 0 ? { diff } : {}),
            failed: status === "failed" || status === "cancelled",
            stopReason: status === "completed" ? "0" : status,
            createdAtMs: nowMs
          })
        } else {
          if (!known) toolMetaById.set(toolId, { toolName, toolArgs })
          out.push({
            kind: CC_EV_TOOL_PROGRESS,
            toolId,
            toolName,
            toolArgs,
            ...(text.length > 0 ? { text } : {}),
            createdAtMs: nowMs
          })
        }
        return out
      }

      if (kind === "tool_call_content_chunk" || kind === "terminal_output_chunk") {
        const toolId = asString(update["toolCallId"]) || "acp-tool"
        const known = toolMetaById.get(toolId)
        const { text } = extractAcpContentText(update["content"] ?? update["chunk"], update["data"])
        out.push({
          kind: CC_EV_TOOL_PROGRESS,
          toolId,
          toolName: known?.toolName ?? "Bash",
          toolArgs: known?.toolArgs ?? "",
          text,
          createdAtMs: nowMs
        })
        return out
      }

      if (kind === "usage_update") {
        const usage = asRecord(update["usage"]) ?? update
        out.push({
          kind: CC_EV_USAGE,
          usage: {
            input: asNumber(usage["inputTokens"] ?? usage["input_tokens"]),
            output: asNumber(usage["outputTokens"] ?? usage["output_tokens"]),
            cacheRead: asNumber(usage["cachedReadTokens"] ?? usage["cache_read_tokens"]),
            cacheWrite: asNumber(usage["cachedWriteTokens"] ?? usage["cache_write_tokens"]),
            reasoning: asNumber(usage["thoughtTokens"] ?? usage["reasoning_tokens"])
          },
          createdAtMs: nowMs
        })
        return out
      }

      if (kind === "state_update") {
        const state = asString(update["state"])
        if (state === "running") {
          out.push({ kind: CC_EV_STARTED, text: "", stopReason: "acp_running", createdAtMs: nowMs })
        } else if (state === "idle") {
          const stopReason = asString(update["stopReason"], "end_turn")
          const err = asRecord(update["error"])
          const errMsg = asString(err?.["message"]) || asString(update["message"])
          if (stopReason === "cancelled") {
            out.push({ kind: CC_EV_CANCELLED, text: redactProviderSecrets(errMsg), stopReason, createdAtMs: nowMs })
          } else if (stopReason === "error" || stopReason === "refusal" || err !== null) {
            const limit = classifyProviderUsageLimit({
              provider,
              providerAccountId: ctx?.providerAccountId,
              body: err ?? update,
              text: errMsg,
              nowMs
            })
            if (limit) {
              out.push(encodeUsageLimitCloudEvent(limit, { createdAtMs: nowMs }))
            } else {
              out.push({
                kind: CC_EV_FAILED,
                text: redactProviderSecrets(errMsg || `ACP session ended with ${stopReason}`),
                failed: true,
                stopReason,
                createdAtMs: nowMs
              })
            }
          } else {
            out.push({ kind: CC_EV_COMPLETED, text: "", stopReason, createdAtMs: nowMs })
          }
        }
        return out
      }
      return out
    }

    // 2. Incoming ACP client request `session/request_permission`
    if (method === "session/request_permission" && params && rpcId !== undefined) {
      const ticket = nextTicket++
      const toolCall = asRecord(params["toolCall"]) ?? {}
      const toolCallId = asString(toolCall["toolCallId"])
      const rawOptions = Array.isArray(params["options"]) ? params["options"] : []
      const parsedOptions: Array<{ readonly optionId: string; readonly name: string; readonly kind: string }> = []
      for (const rawOpt of rawOptions) {
        const optRec = asRecord(rawOpt)
        if (!optRec) continue
        const optionId = asString(optRec["optionId"])
        if (optionId.length === 0) continue
        parsedOptions.push({
          optionId,
          name: asString(optRec["name"]) || optionId,
          kind: asString(optRec["kind"]) || "allow_once"
        })
      }
      permissionByTicket.set(ticket, { rpcId, ticket, options: parsedOptions })

      // Strict ACP purity: Antigravity `interaction_` detection is strictly gated on
      // `harness === "antigravity-acp"` — generic `"acp"` has ZERO vendor special-cases!
      const isQuestion = harness === "antigravity-acp" && toolCallId.startsWith("interaction_")
      const title = asString(toolCall["title"]) || "Permission requested"
      const command = extractAcpToolArgs(toolCall)
      out.push({
        kind: CC_EV_APPROVAL,
        approvalStatus: "requested",
        ticket,
        question: isQuestion,
        text: title,
        toolArgs: command,
        options: parsedOptions.map((o) => o.optionId),
        createdAtMs: nowMs
      })
      return out
    }

    // 3. JSON-RPC response to `session/prompt` (`result.stopReason` or `error`)
    if (method.length === 0 && rpcId !== undefined) {
      const err = asRecord(message["error"])
      if (err) {
        const errMsg = asString(err["message"]) || "ACP request error"
        const limit = classifyProviderUsageLimit({
          provider,
          providerAccountId: ctx?.providerAccountId,
          status: typeof err["code"] === "number" && err["code"] === 429 ? 429 : undefined,
          body: err,
          text: errMsg,
          nowMs
        })
        if (limit) {
          out.push(encodeUsageLimitCloudEvent(limit, { createdAtMs: nowMs }))
        } else {
          out.push({
            kind: CC_EV_FAILED,
            text: redactProviderSecrets(errMsg),
            failed: true,
            stopReason: "rpc_error",
            createdAtMs: nowMs
          })
        }
        return out
      }
      const res = asRecord(message["result"])
      if (res && typeof res["stopReason"] === "string") {
        const stopReason = res["stopReason"]
        if (stopReason === "cancelled") {
          out.push({ kind: CC_EV_CANCELLED, text: "", stopReason, createdAtMs: nowMs })
        } else if (stopReason === "refusal") {
          out.push({
            kind: CC_EV_FAILED,
            text: "Provider refused request.",
            failed: true,
            stopReason,
            createdAtMs: nowMs
          })
        } else {
          out.push({ kind: CC_EV_COMPLETED, text: "", stopReason, createdAtMs: nowMs })
        }
      }
    }

    return out
  }

  return {
    harness,
    push,
    pushLine: (rawLine) => {
      const trimmed = rawLine.trim()
      if (trimmed.length === 0 || trimmed[0] !== "{") return []
      try {
        const parsed = asRecord(JSON.parse(trimmed))
        return parsed ? push(parsed) : []
      } catch {
        return []
      }
    },
    resolvePermissionRequest: (ticket) => permissionByTicket.get(ticket)
  }
}

// ---- Shared Project Context & Wire Compatibility Helpers ----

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

    // Prefer splitting cleanly on a newline when we have remaining content and the
    // newline is past halfway through the chunk.
    if (end < trimmed.length && lastNewlineEnd > offset + Math.floor((end - offset) / 2)) {
      end = lastNewlineEnd
    }
    if (end === offset) {
      // Defensive forward progress if `cap` was somehow smaller than 1 code point
      const cp = trimmed.codePointAt(offset)!
      end = offset + (cp > 0xffff ? 2 : 1)
    }

    const slice = trimmed.slice(offset, end)
    // Guarantee invariant even under edge-case inputs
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

/**
 * Converts a canonical `openagents.chat.event.v2` event emitted by a Phase B
 * native harness driver into `mcworker-wire` NDJSON compatibility lines so
 * existing `bridge-server.ts` NDJSON stream subscribers and `SessionHub` stay
 * 100% compatible without losing structured `usage_limit` / `resetAtMs` fields.
 */
export const canonicalEventToWorkerCompatLines = (
  ev: CanonicalCloudEventInput
): ReadonlyArray<string> => {
  switch (ev.kind) {
    case CC_EV_THINKING_DELTA:
      return ev.text && ev.text.length > 0
        ? [JSON.stringify({ kind: "thought", text: ev.text })]
        : []
    case CC_EV_TEXT_DELTA:
      return ev.text && ev.text.length > 0
        ? [JSON.stringify({ kind: "reply", text: ev.text })]
        : []
    case CC_EV_TOOL_CALL:
    case CC_EV_TOOL_PROGRESS:
      return [
        JSON.stringify({
          kind: "ask",
          command: ev.toolName && ev.toolName !== "Bash" ? `${ev.toolName} ${ev.toolArgs ?? ""}`.trim() : ev.toolArgs ?? "",
          ticket: ev.ticket ?? 0
        })
      ]
    case CC_EV_TOOL_RESULT:
      if (ev.toolName === "Read") {
        return [
          JSON.stringify({
            kind: "view",
            path: ev.toolArgs ?? "",
            found: ev.failed !== true
          })
        ]
      }
      return [
        JSON.stringify({
          kind: "command",
          command: ev.toolName && ev.toolName !== "Bash" ? `${ev.toolName} ${ev.toolArgs ?? ""}`.trim() : ev.toolArgs ?? "",
          exit: ev.failed === true ? 1 : 0,
          timed_out: ev.stopReason === "timeout",
          output: ev.text || ev.diff || ""
        })
      ]
    case CC_EV_APPROVAL:
      if (ev.approvalStatus === "requested") {
        return [
          JSON.stringify({
            kind: "permit",
            ticket: ev.ticket ?? 0,
            question: ev.question === true,
            title: ev.text ?? "",
            command: ev.toolArgs ?? "",
            options: ev.options ?? []
          })
        ]
      }
      return []
    case CC_EV_USAGE:
      if (!ev.usage) return []
      return [
        JSON.stringify({
          kind: "stats",
          ttft_ms: ev.usage.ttftMs ?? 0,
          decode_ms: ev.usage.decodeMs ?? 0,
          output_tokens: ev.usage.output
        })
      ]
    case CC_EV_COMPLETED:
      return [
        JSON.stringify({
          kind: "ended",
          ending: ev.stopReason && ev.stopReason.length > 0 ? ev.stopReason : "finished",
          text: ev.text ?? ""
        })
      ]
    case CC_EV_CANCELLED:
      return [
        JSON.stringify({
          kind: "ended",
          ending: ev.stopReason === "stopped" ? "stopped" : "cancelled",
          text: ev.text ?? ""
        })
      ]
    case CC_EV_FAILED: {
      const limit = parseUsageLimitFromCloudEvent(ev)
      if (limit) {
        return [
          JSON.stringify({
            kind: "ended",
            ending: "usage_limit",
            text: limit.message,
            ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
            usageLimit: limit
          })
        ]
      }
      return [
        JSON.stringify({
          kind: "ended",
          ending: ev.stopReason === "no_capacity" ? "no_capacity" : "failed",
          text: ev.text ?? ""
        })
      ]
    }
    default:
      return []
  }
}
