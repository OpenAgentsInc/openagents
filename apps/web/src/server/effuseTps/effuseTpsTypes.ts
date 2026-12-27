/**
 * Shared Effect Schema contracts & hardware fleet reference catalog for the
 * Effuse Tokens/sec Observatory (`/effuse/tps/*`).
 *
 * Strictly Darklit v2 / v1.0 USD-only (zero sats/Bitcoin/Lightning/Wallet copy).
 */
import { Effect, Schema } from "effect"
import {
  StatusSnapshotSchema,
  StatusSurfaceSchema,
  StatusWindowSchema,
  type StatusSnapshot,
  type StatusSurface,
  type StatusWindow
} from "@openagentsinc/shared/status.ts"
import {
  UsageModelBreakdown,
  UsageTimeBucket,
  type NetworkUsageSummary
} from "@openagentsinc/shared/usage.ts"

export const EffuseTpsTabSchema = Schema.Literals(["overview", "devices", "usage", "fleet"])
export type EffuseTpsTab = typeof EffuseTpsTabSchema.Type

export const EffuseTpsViewModeSchema = Schema.Literals(["vector", "list"])
export type EffuseTpsViewMode = typeof EffuseTpsViewModeSchema.Type

export const EffuseTpsDeviceFilterSchema = Schema.Literals([
  "all",
  "overwhelmed",
  "under_provisioned",
  "balanced",
  "underutilized",
  "offline"
])
export type EffuseTpsDeviceFilter = typeof EffuseTpsDeviceFilterSchema.Type

export const EffuseTpsUsagePeriodSchema = Schema.Literals(["24h", "7d", "30d", "90d"])
export type EffuseTpsUsagePeriod = typeof EffuseTpsUsagePeriodSchema.Type

export const EffuseTpsUsageMetricSchema = Schema.Literals(["tokens", "spend", "requests"])
export type EffuseTpsUsageMetric = typeof EffuseTpsUsageMetricSchema.Type

export const EffuseTpsUsageGranularitySchema = Schema.Literals(["daily", "hourly"])
export type EffuseTpsUsageGranularity = typeof EffuseTpsUsageGranularitySchema.Type

export const EffuseTpsNetworkUsageSchema = Schema.Struct({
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
export type EffuseTpsNetworkUsage = typeof EffuseTpsNetworkUsageSchema.Type

export const EffuseTpsAccountUsageSchema = Schema.Struct({
  updatedAtMs: Schema.Number,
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
  dailySeries: Schema.Array(UsageTimeBucket),
  byModel: Schema.Array(UsageModelBreakdown)
})
export type EffuseTpsAccountUsage = typeof EffuseTpsAccountUsageSchema.Type

export const EffuseTpsFleetBenchmarkSchema = Schema.Struct({
  id: Schema.String,
  model: Schema.String,
  hardware: Schema.String,
  planeLabel: Schema.String,
  contextLabel: Schema.String,
  tokPerSec: Schema.Number,
  speedLabel: Schema.String,
  modelFamily: Schema.String
})
export type EffuseTpsFleetBenchmark = typeof EffuseTpsFleetBenchmarkSchema.Type

export const EFFUSE_TPS_FLEET_BENCHMARKS: ReadonlyArray<EffuseTpsFleetBenchmark> = [
  {
    id: "pq4a-tpu-v6e8",
    model: "openagents/pq4a",
    hardware: "Cloud TPU v6e-8",
    planeLabel: "Cloud TPU",
    contextLabel: "256K ctx",
    tokPerSec: 3_239,
    speedLabel: "3,239 tok/s",
    modelFamily: "qwen4"
  },
  {
    id: "deepseek-v41-tpu",
    model: "openagents/psionic-deepseek-v41-1214",
    hardware: "Cloud TPU v6e-8",
    planeLabel: "Cloud TPU",
    contextLabel: "1M ctx",
    tokPerSec: 3_238,
    speedLabel: "3,238 tok/s",
    modelFamily: "deepseek_v41"
  },
  {
    id: "glimmer-15-cuda",
    model: "openagents/muse-glimmer-1.5",
    hardware: "NVIDIA H100",
    planeLabel: "Confidential Cloud",
    contextLabel: "128K ctx",
    tokPerSec: 230,
    speedLabel: "230 tok/s",
    modelFamily: "muse_glimmer"
  },
  {
    id: "inkling-2-mini",
    model: "openagents/psionic-inkling-2-mini",
    hardware: "Cloud GPU",
    planeLabel: "Confidential Cloud",
    contextLabel: "32K ctx",
    tokPerSec: 190,
    speedLabel: "190 tok/s",
    modelFamily: "inkling2_mini"
  },
  {
    id: "pq4a-h100-tee",
    model: "openagents/pq4a-confidential",
    hardware: "Intel TDX + H100 CC",
    planeLabel: "Confidential Cloud",
    contextLabel: "256K ctx",
    tokPerSec: 111.6,
    speedLabel: "111.6 tok/s",
    modelFamily: "qwen4"
  },
  {
    id: "pq4a-metal4",
    model: "local/pq4a",
    hardware: "Apple Silicon Metal 4",
    planeLabel: "Local",
    contextLabel: "64K ctx",
    tokPerSec: 60.5,
    speedLabel: "60.5 tok/s",
    modelFamily: "qwen4"
  }
] as const

export const EffuseTpsPagePropsSchema = Schema.Struct({
  activeTab: EffuseTpsTabSchema,
  viewMode: EffuseTpsViewModeSchema,
  window: StatusWindowSchema,
  deviceFilter: EffuseTpsDeviceFilterSchema,
  selectedNodeId: Schema.NullOr(Schema.String),
  activeSurface: Schema.NullOr(StatusSurfaceSchema),
  usagePeriod: EffuseTpsUsagePeriodSchema,
  usageMetric: EffuseTpsUsageMetricSchema,
  usageGranularity: EffuseTpsUsageGranularitySchema,
  timeZone: Schema.String,
  authenticated: Schema.Boolean,
  snapshot: StatusSnapshotSchema,
  networkUsage: EffuseTpsNetworkUsageSchema,
  accountUsage: Schema.NullOr(EffuseTpsAccountUsageSchema),
  fleetBenchmarks: Schema.Array(EffuseTpsFleetBenchmarkSchema),
  streamUrl: Schema.String,
  wsPath: Schema.String
})
export type EffuseTpsPageProps = typeof EffuseTpsPagePropsSchema.Type

export const emptyEffuseTpsNetworkUsage = (nowMs: number): EffuseTpsNetworkUsage => ({
  updatedAtMs: nowMs,
  activeAccounts: 0,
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
  dailySeries: []
})

export interface EffuseTpsDataSource {
  readonly getSnapshot: (options: {
    readonly window: StatusWindow
    readonly viewerAccountId: string | null
  }) => Effect.Effect<StatusSnapshot>
  readonly getNetworkUsage: (
    nowMs: number,
    timeZone: string
  ) => Effect.Effect<NetworkUsageSummary>
  readonly getAccountUsage?:
    | ((
        accountId: string,
        nowMs: number,
        timeZone: string
      ) => Effect.Effect<EffuseTpsAccountUsage | null>)
    | undefined
}

export const parseEffuseTpsViewMode = (raw: string | null | undefined): EffuseTpsViewMode =>
  raw === "list" ? "list" : "vector"

export const parseEffuseTpsDeviceFilter = (
  raw: string | null | undefined
): EffuseTpsDeviceFilter => {
  switch (raw) {
    case "overwhelmed":
    case "under_provisioned":
    case "balanced":
    case "underutilized":
    case "offline":
      return raw
    default:
      return "all"
  }
}

export const parseEffuseTpsSurface = (raw: string | null | undefined): StatusSurface | null => {
  switch (raw) {
    case "api":
    case "web_chat":
    case "desktop":
    case "playground":
    case "agents":
    case "voice":
      return raw
    default:
      return null
  }
}

export const parseEffuseTpsUsagePeriod = (
  raw: string | null | undefined
): EffuseTpsUsagePeriod => {
  switch (raw) {
    case "24h":
    case "7d":
    case "30d":
    case "90d":
      return raw
    default:
      return "30d"
  }
}

export const parseEffuseTpsUsageMetric = (
  raw: string | null | undefined
): EffuseTpsUsageMetric => {
  switch (raw) {
    case "spend":
    case "requests":
      return raw
    default:
      return "tokens"
  }
}

export const parseEffuseTpsUsageGranularity = (
  raw: string | null | undefined
): EffuseTpsUsageGranularity => (raw === "hourly" ? "hourly" : "daily")
