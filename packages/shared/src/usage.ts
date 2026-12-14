import { Schema } from "effect"
import type { ChatMessage } from "./wire.ts"

/**
 * Shared Usage & Multi-Provider Quota Accounting schema for OpenAgents v1.0.
 *
 * Strictly USD credits & USD spend only — no Bitcoin, Lightning, or satoshi units
 * appear anywhere in OpenAgents v1.0 UI.
 */

export const DEFAULT_USAGE_TIME_ZONE = "America/Chicago" as const
export const USAGE_TIME_ZONE_STORAGE_KEY = "oa.usage.timeZone" as const

export interface UsageTimeZoneOption {
  readonly value: string
  readonly label: string
}

export const USAGE_TIME_ZONE_OPTIONS: ReadonlyArray<UsageTimeZoneOption> = [
  { value: "auto", label: "Auto (local)" },
  { value: "America/Chicago", label: "US Central (CT)" },
  { value: "America/New_York", label: "US Eastern (ET)" },
  { value: "America/Denver", label: "US Mountain (MT)" },
  { value: "America/Los_Angeles", label: "US Pacific (PT)" },
  { value: "UTC", label: "UTC" },
  { value: "Europe/London", label: "London (GMT/BST)" },
  { value: "Europe/Berlin", label: "Central Europe (CET)" },
  { value: "Asia/Tokyo", label: "Tokyo (JST)" },
  { value: "Australia/Sydney", label: "Sydney (AET)" }
]

export const normalizeUsageTimeZone = (raw: string | null | undefined): string => {
  const candidate = (raw ?? "").trim()
  if (candidate.length === 0 || candidate.toLowerCase() === "auto") {
    return DEFAULT_USAGE_TIME_ZONE
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(0)
    return candidate
  } catch {
    return DEFAULT_USAGE_TIME_ZONE
  }
}

export const detectBrowserTimeZone = (): string => {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof resolved === "string" && resolved.trim().length > 0) {
      return normalizeUsageTimeZone(resolved)
    }
  } catch {
    // Fall through to US Central Time default.
  }
  return DEFAULT_USAGE_TIME_ZONE
}

export const readStoredUsageTimeZonePreference = (): string => {
  try {
    if (typeof window === "undefined" || !window.localStorage) return "auto"
    const raw = (window.localStorage.getItem(USAGE_TIME_ZONE_STORAGE_KEY) ?? "").trim()
    if (raw.length === 0 || raw.toLowerCase() === "auto") return "auto"
    return normalizeUsageTimeZone(raw)
  } catch {
    return "auto"
  }
}

export const writeStoredUsageTimeZonePreference = (pref: string): string => {
  const clean = pref.trim()
  const normalized =
    clean.length === 0 || clean.toLowerCase() === "auto"
      ? "auto"
      : normalizeUsageTimeZone(clean)
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      if (normalized === "auto") {
        window.localStorage.removeItem(USAGE_TIME_ZONE_STORAGE_KEY)
      } else {
        window.localStorage.setItem(USAGE_TIME_ZONE_STORAGE_KEY, normalized)
      }
    }
  } catch {
    // Ignore storage quota / private mode failures.
  }
  return normalized
}

export const resolveActiveUsageTimeZone = (pref?: string | null | undefined): string => {
  const clean = (pref ?? readStoredUsageTimeZonePreference()).trim()
  if (clean.length === 0 || clean.toLowerCase() === "auto") {
    return detectBrowserTimeZone()
  }
  return normalizeUsageTimeZone(clean)
}

export const QuotaTone = Schema.Literals(["normal", "warn", "critical"])
export type QuotaTone = typeof QuotaTone.Type

export const ProviderQuotaStatus = Schema.Literals([
  "observed",
  "stale",
  "unavailable",
  "signed_out"
])
export type ProviderQuotaStatus = typeof ProviderQuotaStatus.Type

export const ProviderQuotaWindow = Schema.Struct({
  label: Schema.String,
  usedPct: Schema.Number,
  resetAtSec: Schema.Number
})
export type ProviderQuotaWindow = typeof ProviderQuotaWindow.Type

export const ProviderQuotaSnapshot = Schema.Struct({
  id: Schema.String,
  provider: Schema.String,
  profile: Schema.String,
  plan: Schema.String,
  status: ProviderQuotaStatus,
  limited: Schema.Boolean,
  limitResetSec: Schema.Number,
  windows: Schema.Array(ProviderQuotaWindow),
  note: Schema.String
})
export type ProviderQuotaSnapshot = typeof ProviderQuotaSnapshot.Type

export const UsageTimeBucket = Schema.Struct({
  bucketStartMs: Schema.Number,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  totalTokens: Schema.Number,
  requests: Schema.Number,
  usdMicros: Schema.Number
})
export type UsageTimeBucket = typeof UsageTimeBucket.Type

export const NetworkUsageSummary = Schema.Struct({
  updatedAtMs: Schema.Number,
  activeAccounts: Schema.Number,
  todayTokens: Schema.Number,
  todayInputTokens: Schema.Number,
  todayOutputTokens: Schema.Number,
  todayCachedTokens: Schema.Number,
  todayReasoningTokens: Schema.Number,
  todayUsdMicros: Schema.Number,
  monthUsdMicros: Schema.Number,
  lifetimeTokens: Schema.Number,
  lifetimeInputTokens: Schema.Number,
  lifetimeOutputTokens: Schema.Number,
  lifetimeCachedTokens: Schema.Number,
  lifetimeReasoningTokens: Schema.Number,
  lifetimeRequests: Schema.Number,
  lifetimeUsdMicros: Schema.Number,
  hourlySeries: Schema.Array(UsageTimeBucket),
  dailySeries: Schema.Array(UsageTimeBucket)
})
export type NetworkUsageSummary = typeof NetworkUsageSummary.Type

export const UsageModelBreakdown = Schema.Struct({
  model: Schema.String,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  totalTokens: Schema.Number,
  requests: Schema.Number,
  usdMicros: Schema.Number
})
export type UsageModelBreakdown = typeof UsageModelBreakdown.Type

export const UsageSummary = Schema.Struct({
  updatedAtMs: Schema.Number,
  source: Schema.Literals(["cloud", "desktop"]),
  todayTokens: Schema.Number,
  todayInputTokens: Schema.Number,
  todayOutputTokens: Schema.Number,
  todayCachedTokens: Schema.Number,
  todayReasoningTokens: Schema.optional(Schema.Number),
  todayUsdMicros: Schema.Number,
  monthUsdMicros: Schema.Number,
  lifetimeTokens: Schema.optional(Schema.Number),
  lifetimeInputTokens: Schema.optional(Schema.Number),
  lifetimeOutputTokens: Schema.optional(Schema.Number),
  lifetimeCachedTokens: Schema.optional(Schema.Number),
  lifetimeReasoningTokens: Schema.optional(Schema.Number),
  lifetimeRequests: Schema.optional(Schema.Number),
  lifetimeUsdMicros: Schema.optional(Schema.Number),
  hourlySeries: Schema.optional(Schema.Array(UsageTimeBucket)),
  dailySeries: Schema.optional(Schema.Array(UsageTimeBucket)),
  byModel: Schema.optional(Schema.Array(UsageModelBreakdown)),
  usdCreditsMicros: Schema.Number,
  creditsExpiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  starterClaimed: Schema.optional(Schema.Boolean),
  starterCapReached: Schema.optional(Schema.Boolean),
  activeRuns: Schema.Number,
  activeSessionContextPct: Schema.Number,
  providers: Schema.Array(ProviderQuotaSnapshot)
})
export type UsageSummary = typeof UsageSummary.Type

export const emptyUsageSummary = (
  source: "cloud" | "desktop" = "cloud"
): UsageSummary => ({
  updatedAtMs: 0,
  source,
  todayTokens: 0,
  todayInputTokens: 0,
  todayOutputTokens: 0,
  todayCachedTokens: 0,
  todayReasoningTokens: 0,
  todayUsdMicros: 0,
  monthUsdMicros: 0,
  lifetimeTokens: 0,
  lifetimeInputTokens: 0,
  lifetimeOutputTokens: 0,
  lifetimeCachedTokens: 0,
  lifetimeReasoningTokens: 0,
  lifetimeRequests: 0,
  lifetimeUsdMicros: 0,
  hourlySeries: [],
  dailySeries: [],
  byModel: [],
  usdCreditsMicros: 0,
  activeRuns: 0,
  activeSessionContextPct: 0,
  providers: []
})

export const normalizeUsageSummary = (
  raw: unknown,
  fallbackSource: "cloud" | "desktop" = "cloud"
): UsageSummary => {
  const base = emptyUsageSummary(fallbackSource)
  if (typeof raw !== "object" || raw === null) return base
  const rec = raw as Record<string, unknown>
  const num = (key: string): number =>
    typeof rec[key] === "number" && Number.isFinite(rec[key]) ? rec[key] : 0
  const rawProviders = Array.isArray(rec["providers"]) ? rec["providers"] : []
  const providers: Array<ProviderQuotaSnapshot> = []
  for (const item of rawProviders) {
    if (typeof item !== "object" || item === null) continue
    const p = item as Record<string, unknown>
    const statusRaw = p["status"]
    const status =
      statusRaw === "observed" ||
      statusRaw === "stale" ||
      statusRaw === "unavailable" ||
      statusRaw === "signed_out"
        ? statusRaw
        : "unavailable"
    const rawWins = Array.isArray(p["windows"]) ? p["windows"] : []
    const windows = rawWins
      .filter((w): w is Record<string, unknown> => typeof w === "object" && w !== null)
      .map((w) => ({
        label: typeof w["label"] === "string" ? w["label"] : "quota",
        usedPct: typeof w["usedPct"] === "number" && Number.isFinite(w["usedPct"]) ? w["usedPct"] : 0,
        resetAtSec: typeof w["resetAtSec"] === "number" && Number.isFinite(w["resetAtSec"]) ? w["resetAtSec"] : 0
      }))
    providers.push({
      id: typeof p["id"] === "string" ? p["id"] : `prov-${providers.length}`,
      provider: typeof p["provider"] === "string" ? p["provider"] : "Provider",
      profile: typeof p["profile"] === "string" ? p["profile"] : "Default",
      plan: typeof p["plan"] === "string" ? p["plan"] : "",
      status,
      limited: p["limited"] === true,
      limitResetSec: typeof p["limitResetSec"] === "number" ? p["limitResetSec"] : 0,
      windows,
      note: typeof p["note"] === "string" ? p["note"] : ""
    })
  }
  const normalizeSeries = (rawSeries: unknown): Array<UsageTimeBucket> => {
    if (!Array.isArray(rawSeries)) return []
    const out: Array<UsageTimeBucket> = []
    for (const item of rawSeries) {
      if (typeof item !== "object" || item === null) continue
      const b = item as Record<string, unknown>
      const bn = (k: string): number =>
        typeof b[k] === "number" && Number.isFinite(b[k]) ? b[k] : 0
      const inputTokens = Math.max(0, Math.trunc(bn("inputTokens")))
      const outputTokens = Math.max(0, Math.trunc(bn("outputTokens")))
      const cachedTokens = Math.max(0, Math.trunc(bn("cachedTokens")))
      const reasoningTokens = Math.max(0, Math.trunc(bn("reasoningTokens")))
      const totalTokens =
        typeof b["totalTokens"] === "number" && Number.isFinite(b["totalTokens"])
          ? Math.max(0, Math.trunc(b["totalTokens"]))
          : inputTokens + outputTokens
      out.push({
        bucketStartMs: Math.trunc(bn("bucketStartMs")),
        inputTokens,
        outputTokens,
        cachedTokens,
        reasoningTokens,
        totalTokens,
        requests: Math.max(0, Math.trunc(bn("requests"))),
        usdMicros: Math.max(0, Math.trunc(bn("usdMicros")))
      })
    }
    return out
  }
  const normalizeByModel = (rawModels: unknown): Array<UsageModelBreakdown> => {
    if (!Array.isArray(rawModels)) return []
    const out: Array<UsageModelBreakdown> = []
    for (const item of rawModels) {
      if (typeof item !== "object" || item === null) continue
      const m = item as Record<string, unknown>
      const mn = (k: string): number =>
        typeof m[k] === "number" && Number.isFinite(m[k]) ? Math.max(0, Math.trunc(m[k])) : 0
      const model = typeof m["model"] === "string" && m["model"].trim().length > 0 ? m["model"].trim() : "unknown"
      const inputTokens = mn("inputTokens")
      const outputTokens = mn("outputTokens")
      out.push({
        model,
        inputTokens,
        outputTokens,
        cachedTokens: mn("cachedTokens"),
        reasoningTokens: mn("reasoningTokens"),
        totalTokens: typeof m["totalTokens"] === "number" && Number.isFinite(m["totalTokens"]) ? mn("totalTokens") : inputTokens + outputTokens,
        requests: mn("requests"),
        usdMicros: mn("usdMicros")
      })
    }
    return out
  }
  return {
    updatedAtMs: num("updatedAtMs"),
    source: rec["source"] === "desktop" ? "desktop" : rec["source"] === "cloud" ? "cloud" : fallbackSource,
    todayTokens: num("todayTokens"),
    todayInputTokens: num("todayInputTokens"),
    todayOutputTokens: num("todayOutputTokens"),
    todayCachedTokens: num("todayCachedTokens"),
    todayReasoningTokens: num("todayReasoningTokens"),
    todayUsdMicros: num("todayUsdMicros"),
    monthUsdMicros: num("monthUsdMicros"),
    lifetimeTokens:
      typeof rec["lifetimeTokens"] === "number" && Number.isFinite(rec["lifetimeTokens"])
        ? rec["lifetimeTokens"]
        : num("todayTokens"),
    lifetimeInputTokens:
      typeof rec["lifetimeInputTokens"] === "number" && Number.isFinite(rec["lifetimeInputTokens"])
        ? rec["lifetimeInputTokens"]
        : num("todayInputTokens"),
    lifetimeOutputTokens:
      typeof rec["lifetimeOutputTokens"] === "number" &&
      Number.isFinite(rec["lifetimeOutputTokens"])
        ? rec["lifetimeOutputTokens"]
        : num("todayOutputTokens"),
    lifetimeCachedTokens:
      typeof rec["lifetimeCachedTokens"] === "number" &&
      Number.isFinite(rec["lifetimeCachedTokens"])
        ? rec["lifetimeCachedTokens"]
        : num("todayCachedTokens"),
    lifetimeReasoningTokens:
      typeof rec["lifetimeReasoningTokens"] === "number" &&
      Number.isFinite(rec["lifetimeReasoningTokens"])
        ? rec["lifetimeReasoningTokens"]
        : num("todayReasoningTokens"),
    lifetimeRequests: num("lifetimeRequests"),
    lifetimeUsdMicros:
      typeof rec["lifetimeUsdMicros"] === "number" && Number.isFinite(rec["lifetimeUsdMicros"])
        ? rec["lifetimeUsdMicros"]
        : num("monthUsdMicros"),
    hourlySeries: normalizeSeries(rec["hourlySeries"]),
    dailySeries: normalizeSeries(rec["dailySeries"]),
    byModel: normalizeByModel(rec["byModel"]),
    usdCreditsMicros: num("usdCreditsMicros"),
    ...(typeof rec["creditsExpiresAtMs"] === "number" && Number.isFinite(rec["creditsExpiresAtMs"])
      ? { creditsExpiresAtMs: rec["creditsExpiresAtMs"] }
      : rec["creditsExpiresAtMs"] === null
        ? { creditsExpiresAtMs: null }
        : {}),
    ...(typeof rec["starterClaimed"] === "boolean"
      ? { starterClaimed: rec["starterClaimed"] }
      : {}),
    ...(typeof rec["starterCapReached"] === "boolean"
      ? { starterCapReached: rec["starterCapReached"] }
      : {}),
    activeRuns: num("activeRuns"),
    activeSessionContextPct: num("activeSessionContextPct"),
    providers
  }
}

export const quotaToneForPct = (usedPct: number): QuotaTone => {
  if (!Number.isFinite(usedPct)) return "normal"
  if (usedPct >= 90) return "critical"
  if (usedPct >= 75) return "warn"
  return "normal"
}

export const formatCompactTokens = (count: number): string => {
  const safe = Number.isFinite(count) && count > 0 ? Math.round(count) : 0
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(1)}M`
  }
  if (safe >= 10_000) {
    return `${Math.round(safe / 1_000)}k`
  }
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(1)}k`
  }
  return String(safe)
}

export const formatUsdSpend = (micros: number): string => {
  const safe = Number.isFinite(micros) && micros > 0 ? micros : 0
  const dollars = safe / 1_000_000
  if (dollars > 0 && dollars < 0.01) {
    return `$${dollars.toFixed(4)}`
  }
  return `$${dollars.toFixed(2)}`
}

export const formatResetCountdown = (
  resetAtSec: number,
  nowMs = Date.now()
): string => {
  if (!Number.isFinite(resetAtSec) || resetAtSec <= 0) return ""
  const diffSec = Math.floor(resetAtSec - nowMs / 1000)
  if (diffSec <= 0) return "resetting"
  const days = Math.floor(diffSec / 86400)
  const hours = Math.floor((diffSec % 86400) / 3600)
  const mins = Math.max(1, Math.floor((diffSec % 3600) / 60))
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${mins}m`
  return `${mins}m`
}

const modelContextWindowTokens = (model: string): number => {
  const lower = model.trim().toLowerCase()
  if (lower.includes("gemini")) return 1_000_000
  if (lower.includes("qwen4")) return 262_144
  if (lower.includes("ergo-1.1t")) return 131_072
  if (lower.includes("claude")) return 200_000
  if (lower.includes("local") || lower.includes("inkling") || lower === "") return 32_768
  return 200_000
}

/**
 * Estimates active session context fill percentage (0..100) from rendered turns
 * and tool outputs when explicit prompt-token telemetry isn't emitted yet.
 */
export const estimateSessionContextPct = (
  messages: ReadonlyArray<ChatMessage>,
  model: string
): number => {
  if (messages.length === 0) return 0
  let totalChars = 0
  let outputTokens = 0
  for (const m of messages) {
    totalChars += m.text.length + m.thinking.length
    if (m.stats && m.stats.outputTokens > 0) {
      outputTokens += m.stats.outputTokens
    }
    for (const t of m.tools) {
      totalChars += t.command.length + t.path.length + t.output.length
    }
  }
  const approxTokens = Math.max(outputTokens, Math.ceil(totalChars / 4))
  const limit = modelContextWindowTokens(model)
  if (approxTokens <= 0) return 0
  return Math.min(100, Math.max(1, Math.round((approxTokens / limit) * 100)))
}
