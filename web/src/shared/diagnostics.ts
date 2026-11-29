import { Schema } from "effect"
import { ManagedPolicySummary, UNMANAGED_POLICY_SUMMARY } from "./managed-policy.ts"

export const ServiceHealthState = Schema.Literals([
  "healthy",
  "degraded",
  "offline",
  "unconfigured"
])
export type ServiceHealthState = typeof ServiceHealthState.Type

export const ConnectionHealthEntry = Schema.Struct({
  id: Schema.Literals(["convex", "sandbox", "desktop"]),
  status: ServiceHealthState,
  detail: Schema.String,
  latencyMs: Schema.NullOr(Schema.Number),
  onlineCount: Schema.optional(Schema.Number),
  totalCount: Schema.optional(Schema.Number)
})
export type ConnectionHealthEntry = typeof ConnectionHealthEntry.Type

export const RecentTraceSummary = Schema.Struct({
  traceId: Schema.String,
  source: Schema.String,
  model: Schema.NullOr(Schema.String),
  stepCount: Schema.Number,
  hasError: Schema.Boolean,
  createdAtMs: Schema.Number
})
export type RecentTraceSummary = typeof RecentTraceSummary.Type

export const ResourcePressureLevel = Schema.Literals(["normal", "elevated", "critical"])
export type ResourcePressureLevel = typeof ResourcePressureLevel.Type

export const HostResourceSnapshot = Schema.Struct({
  cpuCount: Schema.Number,
  loadAvg1m: Schema.Number,
  loadAvg5m: Schema.Number,
  loadPerCore: Schema.Number,
  totalMemoryBytes: Schema.Number,
  freeMemoryBytes: Schema.Number,
  usedMemoryPct: Schema.Number,
  processRssBytes: Schema.Number,
  uptimeSeconds: Schema.Number,
  pressureLevel: ResourcePressureLevel,
  pressureReasons: Schema.Array(Schema.String)
})
export type HostResourceSnapshot = typeof HostResourceSnapshot.Type

export const OtlpProtocol = Schema.Literals(["http/protobuf", "http/json"])
export type OtlpProtocol = typeof OtlpProtocol.Type

export const OtlpExportConfig = Schema.Struct({
  enabled: Schema.Boolean,
  endpoint: Schema.String,
  protocol: OtlpProtocol,
  serviceName: Schema.String,
  sampleRate: Schema.Number,
  hasAuthHeaders: Schema.Boolean,
  lockedByPolicy: Schema.Boolean
})
export type OtlpExportConfig = typeof OtlpExportConfig.Type

export const OtlpConfigUpdateRequest = Schema.Struct({
  enabled: Schema.Boolean,
  endpoint: Schema.String,
  protocol: OtlpProtocol,
  sampleRate: Schema.optional(Schema.Number)
})
export type OtlpConfigUpdateRequest = typeof OtlpConfigUpdateRequest.Type

export const DiagnosticsSnapshot = Schema.Struct({
  checkedAtMs: Schema.Number,
  connections: Schema.Array(ConnectionHealthEntry),
  recentTraces: Schema.Array(RecentTraceSummary),
  resources: HostResourceSnapshot,
  otlp: OtlpExportConfig,
  policy: ManagedPolicySummary
})
export type DiagnosticsSnapshot = typeof DiagnosticsSnapshot.Type

export const EMPTY_DIAGNOSTICS_SNAPSHOT: DiagnosticsSnapshot = {
  checkedAtMs: 0,
  connections: [
    { id: "convex", status: "unconfigured", detail: "Waiting for diagnostics check", latencyMs: null },
    { id: "sandbox", status: "unconfigured", detail: "Waiting for diagnostics check", latencyMs: null },
    {
      id: "desktop",
      status: "unconfigured",
      detail: "No desktop hosts checked",
      latencyMs: null,
      onlineCount: 0,
      totalCount: 0
    }
  ],
  recentTraces: [],
  resources: {
    cpuCount: 1,
    loadAvg1m: 0,
    loadAvg5m: 0,
    loadPerCore: 0,
    totalMemoryBytes: 0,
    freeMemoryBytes: 0,
    usedMemoryPct: 0,
    processRssBytes: 0,
    uptimeSeconds: 0,
    pressureLevel: "normal",
    pressureReasons: []
  },
  otlp: {
    enabled: false,
    endpoint: "",
    protocol: "http/protobuf",
    serviceName: "openagents-control-plane",
    sampleRate: 1,
    hasAuthHeaders: false,
    lockedByPolicy: false
  },
  policy: UNMANAGED_POLICY_SUMMARY
}

export const computeResourcePressure = (input: {
  readonly cpuCount: number
  readonly loadAvg1m: number
  readonly totalMemoryBytes: number
  readonly freeMemoryBytes: number
}): {
  readonly loadPerCore: number
  readonly usedMemoryPct: number
  readonly pressureLevel: ResourcePressureLevel
  readonly pressureReasons: ReadonlyArray<string>
} => {
  const safeCores = Math.max(1, input.cpuCount)
  const loadPerCore = Number((Math.max(0, input.loadAvg1m) / safeCores).toFixed(2))
  const usedBytes = Math.max(0, input.totalMemoryBytes - input.freeMemoryBytes)
  const usedMemoryPct =
    input.totalMemoryBytes > 0
      ? Math.min(100, Math.max(0, Math.round((usedBytes / input.totalMemoryBytes) * 100)))
      : 0

  const reasons: Array<string> = []
  let level: ResourcePressureLevel = "normal"

  if (usedMemoryPct >= 92) {
    level = "critical"
    reasons.push(`RAM ${usedMemoryPct}%`)
  } else if (usedMemoryPct >= 82) {
    level = "elevated"
    reasons.push(`RAM ${usedMemoryPct}%`)
  }

  if (loadPerCore >= 2.0) {
    level = "critical"
    reasons.push(`CPU load ${loadPerCore.toFixed(2)}/core`)
  } else if (loadPerCore >= 1.25) {
    if (level === "normal") level = "elevated"
    reasons.push(`CPU load ${loadPerCore.toFixed(2)}/core`)
  }

  return { loadPerCore, usedMemoryPct, pressureLevel: level, pressureReasons: reasons }
}

export const formatBytesCompact = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  const units = ["B", "KB", "MB", "GB", "TB"]
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  return idx === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[idx]}`
}

export const formatUptimeCompact = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0s"
  const s = Math.floor(seconds)
  const days = Math.floor(s / 86_400)
  const hours = Math.floor((s % 86_400) / 3_600)
  const mins = Math.floor((s % 3_600) / 60)
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${mins}m`
  if (mins > 0) return `${mins}m`
  return `${s}s`
}

export const isValidOtlpEndpoint = (raw: string): boolean => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return true
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === "https:" || parsed.protocol === "http:"
  } catch {
    return false
  }
}
