/**
 * Pure Effect Schema contracts, deterministic capacity/pressure scoring, and
 * public redaction helpers for `/status` (`GET /api/status/snapshot`,
 * `GET /api/status/stream`, and `StatusPage` — `openagents#14690`).
 *
 * Strictly isomorphic (browser + WKWebView + Worker + Electron + Node safe; zero `node:*`).
 * Strictly v1.0 USD-only / zero crypto strings.
 */
import * as Schema from "effect/Schema"
import {
  MeshComputePlaneSchema,
  MeshPrivacyTierSchema,
  type MeshComputePlane,
  type MeshPrivacyTier
} from "./mesh.ts"

export const STATUS_SNAPSHOT_SCHEMA_VERSION = "openagents.status.snapshot.v1" as const

export const STATUS_WINDOWS = ["live", "15m", "1h", "24h"] as const
export const StatusWindowSchema = Schema.Literals(STATUS_WINDOWS)
export type StatusWindow = typeof StatusWindowSchema.Type

export const STATUS_SURFACES = [
  "api",
  "web_chat",
  "desktop",
  "playground",
  "agents",
  "voice"
] as const
export const StatusSurfaceSchema = Schema.Literals(STATUS_SURFACES)
export type StatusSurface = typeof StatusSurfaceSchema.Type

export const STATUS_SURFACE_LABELS: Readonly<Record<StatusSurface, string>> = {
  api: "API",
  web_chat: "Web Chat",
  desktop: "Desktop",
  playground: "Playground",
  agents: "Agents",
  voice: "Voice"
}

export const STATUS_MODEL_FAMILIES = [
  "qwen4",
  "deepseek_v41",
  "deepseek_v41_maya",
  "deepseek_v41_uncensored",
  "inkling2_mini",
  "inkling2_mini_base",
  "muse_glimmer",
  "routed_external"
] as const
export const StatusModelFamilySchema = Schema.Literals(STATUS_MODEL_FAMILIES)
export type StatusModelFamily = typeof StatusModelFamilySchema.Type

export const STATUS_MODEL_LABELS: Readonly<Record<StatusModelFamily, string>> = {
  qwen4: "Qwen 4",
  deepseek_v41: "DeepSeek V4.1 Flash",
  deepseek_v41_maya: "DeepSeek V4.1 Maya-S",
  deepseek_v41_uncensored: "DeepSeek V4.1 Uncensored",
  inkling2_mini: "Inkling 2 Mini",
  inkling2_mini_base: "Inkling 2 Mini Base",
  muse_glimmer: "Muse Glimmer 1.5",
  routed_external: "Routed Frontier"
}

export const STATUS_PLANE_NAMES: Readonly<Record<MeshComputePlane, string>> = {
  0: "Local",
  1: "Confidential Cloud",
  2: "Cloud TPU",
  3: "Pylon Swarm"
}

export const StatusHardwareArchetypeSchema = Schema.Literals([
  "cloud",
  "gpu",
  "unified",
  "cpu",
  "subagent"
])
export type StatusHardwareArchetype = typeof StatusHardwareArchetypeSchema.Type

export const DevicePressureStateSchema = Schema.Literals([
  "overwhelmed",
  "under_provisioned",
  "warming",
  "balanced",
  "underutilized",
  "degraded",
  "offline"
])
export type DevicePressureState = typeof DevicePressureStateSchema.Type

export const PlaneProvisioningStateSchema = Schema.Literals([
  "overwhelmed",
  "under_provisioned",
  "scaling_up",
  "balanced",
  "over_provisioned",
  "offline"
])
export type PlaneProvisioningState = typeof PlaneProvisioningStateSchema.Type

export const NetworkPostureSchema = Schema.Literals([
  "operational",
  "elevated_pressure",
  "capacity_constrained",
  "degraded",
  "stale"
])
export type NetworkPosture = typeof NetworkPostureSchema.Type

export const StatusDataSourceSchema = Schema.Literals(["live", "dev_fixture"])
export type StatusDataSource = typeof StatusDataSourceSchema.Type

export const ThroughputPointSchema = Schema.Struct({
  atMs: Schema.Number,
  totalTps: Schema.Number,
  prefillTps: Schema.Number,
  decodeTps: Schema.Number,
  apiTps: Schema.Number,
  productTps: Schema.Number
})
export type ThroughputPoint = typeof ThroughputPointSchema.Type

export const SurfaceThroughputSchema = Schema.Struct({
  surface: StatusSurfaceSchema,
  label: Schema.String,
  totalTps: Schema.Number,
  prefillTps: Schema.Number,
  decodeTps: Schema.Number,
  shareBps: Schema.Number,
  activeRequests: Schema.Number,
  spark: Schema.Array(Schema.Number)
})
export type SurfaceThroughput = typeof SurfaceThroughputSchema.Type

export const ModelFamilyThroughputSchema = Schema.Struct({
  modelFamily: StatusModelFamilySchema,
  label: Schema.String,
  totalTps: Schema.Number,
  activeSlots: Schema.Number,
  maxSlots: Schema.Number,
  medianTtftMs: Schema.NullOr(Schema.Number)
})
export type ModelFamilyThroughput = typeof ModelFamilyThroughputSchema.Type

export const StatusDeviceNodeSchema = Schema.Struct({
  nodeId: Schema.String,
  label: Schema.String,
  plane: MeshComputePlaneSchema,
  archetype: StatusHardwareArchetypeSchema,
  hardwareClass: Schema.String,
  region: Schema.String,
  privacyTier: MeshPrivacyTierSchema,
  atLevel: Schema.NullOr(Schema.Literals([1, 2, 3, 4])),
  modelFamily: Schema.NullOr(StatusModelFamilySchema),
  warmLoraCount: Schema.Number,
  online: Schema.Boolean,
  pressure: DevicePressureStateSchema,
  pressureReason: Schema.String,
  utilizationBps: Schema.Number,
  activeSlots: Schema.Number,
  maxSlots: Schema.Number,
  queueDepth: Schema.Number,
  totalTps: Schema.Number,
  prefillTps: Schema.Number,
  decodeTps: Schema.Number,
  p95TtftMs: Schema.NullOr(Schema.Number),
  p99ItlMs: Schema.NullOr(Schema.Number),
  gpuUtilPct: Schema.NullOr(Schema.Number),
  memFreePct: Schema.NullOr(Schema.Number),
  diskFreeGb: Schema.NullOr(Schema.Number),
  waking: Schema.Boolean,
  draining: Schema.Boolean,
  strikes: Schema.Number,
  lastHeartbeatMs: Schema.Number,
  ownedByViewer: Schema.Boolean,
  clusterSize: Schema.optional(Schema.Number)
})
export type StatusDeviceNode = typeof StatusDeviceNodeSchema.Type

export const StatusPlaneSummarySchema = Schema.Struct({
  plane: MeshComputePlaneSchema,
  name: Schema.String,
  provisioning: PlaneProvisioningStateSchema,
  provisioningReason: Schema.String,
  recommendedDeltaSlots: Schema.Number,
  onlineDevices: Schema.Number,
  totalDevices: Schema.Number,
  overwhelmedDevices: Schema.Number,
  underProvisionedDevices: Schema.Number,
  degradedDevices: Schema.Number,
  activeSlots: Schema.Number,
  maxSlots: Schema.Number,
  utilizationBps: Schema.Number,
  queueDepth: Schema.Number,
  totalTps: Schema.Number,
  p95TtftMs: Schema.NullOr(Schema.Number),
  p99ItlMs: Schema.NullOr(Schema.Number),
  slaPass: Schema.Boolean
})
export type StatusPlaneSummary = typeof StatusPlaneSummarySchema.Type

export const StatusWakeupSummarySchema = Schema.Struct({
  armed: Schema.Boolean,
  lastAction: Schema.Literals(["disarmed", "armed_emit", "armed_hold"]),
  burstDecision: Schema.Literals(["none", "wake_pylons_first", "provision_flex_start"]),
  tpuOverflowPct: Schema.Number,
  verifiedWarmPylons: Schema.Number,
  updatedAtMs: Schema.Number
})
export type StatusWakeupSummary = typeof StatusWakeupSummarySchema.Type

export const StatusConduitEdgeSchema = Schema.Struct({
  id: Schema.String,
  fromId: Schema.String,
  toId: Schema.String,
  kind: Schema.Literals(["ingress_to_router", "router_to_plane", "plane_to_device", "spillover"]),
  tps: Schema.Number,
  state: Schema.Literals(["active", "idle", "congested", "error"])
})
export type StatusConduitEdge = typeof StatusConduitEdgeSchema.Type

export const StatusSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(STATUS_SNAPSHOT_SCHEMA_VERSION),
  generatedAtMs: Schema.Number,
  window: StatusWindowSchema,
  dataSource: StatusDataSourceSchema,
  posture: NetworkPostureSchema,
  postureHeadline: Schema.String,
  dataFreshness: Schema.Struct({
    stale: Schema.Boolean,
    oldestSourceAgeMs: Schema.Number,
    degradedSources: Schema.Array(Schema.String)
  }),
  totals: Schema.Struct({
    totalTps: Schema.Number,
    prefillTps: Schema.Number,
    decodeTps: Schema.Number,
    apiTps: Schema.Number,
    productTps: Schema.Number,
    devicesOnline: Schema.Number,
    devicesTotal: Schema.Number,
    devicesOverwhelmed: Schema.Number,
    devicesUnderProvisioned: Schema.Number,
    devicesDegraded: Schema.Number,
    activeSlots: Schema.Number,
    maxSlots: Schema.Number,
    queueDepth: Schema.Number,
    medianTtftMs: Schema.NullOr(Schema.Number)
  }),
  wakeup: StatusWakeupSummarySchema,
  surfaces: Schema.Array(SurfaceThroughputSchema),
  models: Schema.Array(ModelFamilyThroughputSchema),
  planes: Schema.Array(StatusPlaneSummarySchema),
  devices: Schema.Array(StatusDeviceNodeSchema),
  conduits: Schema.Array(StatusConduitEdgeSchema),
  series: Schema.Array(ThroughputPointSchema)
})
export type StatusSnapshot = typeof StatusSnapshotSchema.Type

// ---------------------------------------------------------------------------
// Deterministic Pressure & Provisioning Thresholds (aligned with
// `runtime/gateway/tco-wakeup-policy.coax` & `fleetTcoWakeupController.ts`)
// ---------------------------------------------------------------------------

export const STATUS_THRESHOLDS = {
  OVERWHELMED_UTIL_BPS: 9_000,
  UNDER_PROVISIONED_UTIL_BPS: 7_500,
  BALANCED_MIN_UTIL_BPS: 1_500,
  OVER_PROVISIONED_MAX_UTIL_BPS: 1_000,

  OVERWHELMED_QUEUE_DEPTH: 8,
  UNDER_PROVISIONED_QUEUE_DEPTH: 3,

  SLA_MAX_TTFT_MS: 3_000,
  WARN_TTFT_MS: 1_800,
  SLA_MAX_ITL_MS: 50,

  OVERWHELMED_GPU_UTIL_PCT: 95,
  OVERWHELMED_MEM_FREE_PCT: 8,
  OVERWHELMED_CPU_LOAD_RATIO: 1.5,
  DEGRADED_DISK_FREE_GB: 10,
  DEGRADED_STRIKES_MIN: 2,

  FLEET_BACKEND_STALE_MS: 45_000,
  DESKTOP_HOST_STALE_MS: 90_000,
  GLOBAL_DATA_STALE_MS: 45_000,

  TARGET_SAFE_UTIL_BPS: 6_500
} as const

export const parseStatusWindow = (raw: string | undefined | null): StatusWindow => {
  if (raw === "15m" || raw === "1h" || raw === "24h" || raw === "live") {
    return raw
  }
  return "live"
}

const toSafeNonNeg = (value: number | undefined | null): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0

const toSafeInt = (value: number | undefined | null): number =>
  Math.trunc(toSafeNonNeg(value))

export const computeUtilizationBps = (activeSlots: number, maxSlots: number): number => {
  const active = toSafeInt(activeSlots)
  const max = toSafeInt(maxSlots)
  if (max === 0) return active > 0 ? 10_000 : 0
  return Math.min(10_000, Math.round((active * 10_000) / max))
}

export const computeRecommendedDeltaSlots = (
  activeSlots: number,
  queueDepth: number,
  maxSlots: number
): number => {
  const demandSlots = toSafeInt(activeSlots) + toSafeInt(queueDepth)
  if (demandSlots === 0) return 0
  const requiredMaxSlots = Math.ceil((demandSlots * 10_000) / STATUS_THRESHOLDS.TARGET_SAFE_UTIL_BPS)
  return Math.max(0, requiredMaxSlots - toSafeInt(maxSlots))
}

export interface DevicePressureInput {
  readonly online: boolean
  readonly healthy: boolean
  readonly activeSlots: number
  readonly maxSlots: number
  readonly queueDepth: number
  readonly p95TtftMs: number | null
  readonly p99ItlMs: number | null
  readonly waking: boolean
  readonly draining: boolean
  readonly strikes: number
  readonly gpuUtilPct: number | null
  readonly memFreePct: number | null
  readonly diskFreeGb: number | null
  readonly cpuLoadRatio?: number | null | undefined
  readonly recentCrash?: boolean | undefined
}

export interface DevicePressureResult {
  readonly pressure: DevicePressureState
  readonly reason: string
  readonly utilizationBps: number
}

export const classifyDevicePressure = (input: DevicePressureInput): DevicePressureResult => {
  const activeSlots = toSafeInt(input.activeSlots)
  const maxSlots = toSafeInt(input.maxSlots)
  const queueDepth = toSafeInt(input.queueDepth)
  const utilizationBps = computeUtilizationBps(activeSlots, maxSlots)

  if (!input.online || !input.healthy) {
    return { pressure: "offline", reason: "No live heartbeat", utilizationBps: 0 }
  }

  if (input.strikes >= STATUS_THRESHOLDS.DEGRADED_STRIKES_MIN) {
    return {
      pressure: "degraded",
      reason: `${input.strikes} health strikes`,
      utilizationBps
    }
  }
  if (input.recentCrash === true) {
    return { pressure: "degraded", reason: "Recent runtime crash", utilizationBps }
  }
  if (
    typeof input.diskFreeGb === "number" &&
    Number.isFinite(input.diskFreeGb) &&
    input.diskFreeGb < STATUS_THRESHOLDS.DEGRADED_DISK_FREE_GB
  ) {
    return {
      pressure: "degraded",
      reason: `Disk ${input.diskFreeGb.toFixed(1)} GB free`,
      utilizationBps
    }
  }

  if (queueDepth >= STATUS_THRESHOLDS.OVERWHELMED_QUEUE_DEPTH) {
    return {
      pressure: "overwhelmed",
      reason: `Slots ${activeSlots}/${maxSlots}, queue ${queueDepth}`,
      utilizationBps
    }
  }
  if (utilizationBps >= STATUS_THRESHOLDS.OVERWHELMED_UTIL_BPS) {
    return {
      pressure: "overwhelmed",
      reason: `Slots ${activeSlots}/${maxSlots} saturated`,
      utilizationBps
    }
  }
  if (
    typeof input.p95TtftMs === "number" &&
    Number.isFinite(input.p95TtftMs) &&
    input.p95TtftMs > STATUS_THRESHOLDS.SLA_MAX_TTFT_MS
  ) {
    return {
      pressure: "overwhelmed",
      reason: `TTFT ${(input.p95TtftMs / 1000).toFixed(1)}s over SLA`,
      utilizationBps
    }
  }
  if (
    typeof input.p99ItlMs === "number" &&
    Number.isFinite(input.p99ItlMs) &&
    input.p99ItlMs > STATUS_THRESHOLDS.SLA_MAX_ITL_MS
  ) {
    return {
      pressure: "overwhelmed",
      reason: `ITL ${Math.round(input.p99ItlMs)} ms over SLA`,
      utilizationBps
    }
  }
  if (
    typeof input.gpuUtilPct === "number" &&
    Number.isFinite(input.gpuUtilPct) &&
    input.gpuUtilPct >= STATUS_THRESHOLDS.OVERWHELMED_GPU_UTIL_PCT &&
    queueDepth > 0
  ) {
    return {
      pressure: "overwhelmed",
      reason: `GPU ${Math.round(input.gpuUtilPct)}%, queue ${queueDepth}`,
      utilizationBps
    }
  }
  if (
    typeof input.memFreePct === "number" &&
    Number.isFinite(input.memFreePct) &&
    input.memFreePct < STATUS_THRESHOLDS.OVERWHELMED_MEM_FREE_PCT
  ) {
    return {
      pressure: "overwhelmed",
      reason: `Memory ${Math.round(input.memFreePct)}% free`,
      utilizationBps
    }
  }
  if (
    typeof input.cpuLoadRatio === "number" &&
    Number.isFinite(input.cpuLoadRatio) &&
    input.cpuLoadRatio >= STATUS_THRESHOLDS.OVERWHELMED_CPU_LOAD_RATIO
  ) {
    return {
      pressure: "overwhelmed",
      reason: `CPU load ${input.cpuLoadRatio.toFixed(1)}x cores`,
      utilizationBps
    }
  }

  if (input.waking || input.draining) {
    return {
      pressure: "warming",
      reason: input.draining ? "Draining active work" : "Warming burst capacity",
      utilizationBps
    }
  }

  if (utilizationBps >= STATUS_THRESHOLDS.UNDER_PROVISIONED_UTIL_BPS) {
    return {
      pressure: "under_provisioned",
      reason: `High slot load ${Math.round(utilizationBps / 100)}%`,
      utilizationBps
    }
  }
  if (queueDepth >= STATUS_THRESHOLDS.UNDER_PROVISIONED_QUEUE_DEPTH) {
    return {
      pressure: "under_provisioned",
      reason: `Queue building (${queueDepth} waiting)`,
      utilizationBps
    }
  }
  if (
    typeof input.p95TtftMs === "number" &&
    Number.isFinite(input.p95TtftMs) &&
    input.p95TtftMs > STATUS_THRESHOLDS.WARN_TTFT_MS
  ) {
    return {
      pressure: "under_provisioned",
      reason: `Elevated TTFT ${Math.round(input.p95TtftMs)} ms`,
      utilizationBps
    }
  }
  if (maxSlots > 0 && activeSlots >= maxSlots) {
    return {
      pressure: "under_provisioned",
      reason: "Zero spare capacity",
      utilizationBps
    }
  }

  if (utilizationBps < STATUS_THRESHOLDS.BALANCED_MIN_UTIL_BPS && queueDepth === 0) {
    return { pressure: "underutilized", reason: "Standby headroom ready", utilizationBps }
  }

  return { pressure: "balanced", reason: "Within SLA", utilizationBps }
}

export interface PlaneProvisioningInput {
  readonly plane: MeshComputePlane
  readonly devices: ReadonlyArray<StatusDeviceNode>
  readonly wakeupArmed: boolean
  readonly burstDecision: StatusWakeupSummary["burstDecision"]
  readonly verifiedWarmPylons: number
}

export const summarizePlaneProvisioning = (
  input: PlaneProvisioningInput
): StatusPlaneSummary => {
  const { plane, devices } = input
  const onlineDevicesList = devices.filter((d) => d.online)
  const onlineDevices = onlineDevicesList.length
  const totalDevices = devices.length
  const overwhelmedDevices = onlineDevicesList.filter((d) => d.pressure === "overwhelmed").length
  const underProvisionedDevices = onlineDevicesList.filter(
    (d) => d.pressure === "under_provisioned"
  ).length
  const degradedDevices = onlineDevicesList.filter((d) => d.pressure === "degraded").length
  const warmingDevices = onlineDevicesList.filter((d) => d.pressure === "warming").length

  const activeSlots = onlineDevicesList.reduce((acc, d) => acc + toSafeInt(d.activeSlots), 0)
  const maxSlots = onlineDevicesList.reduce((acc, d) => acc + toSafeInt(d.maxSlots), 0)
  const queueDepth = onlineDevicesList.reduce((acc, d) => acc + toSafeInt(d.queueDepth), 0)
  const totalTps = Math.round(onlineDevicesList.reduce((acc, d) => acc + toSafeNonNeg(d.totalTps), 0))
  const utilizationBps = computeUtilizationBps(activeSlots, maxSlots)

  const ttftSamples = onlineDevicesList
    .map((d) => d.p95TtftMs)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
  const itlSamples = onlineDevicesList
    .map((d) => d.p99ItlMs)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v))

  const p95TtftMs = ttftSamples.length > 0 ? Math.max(...ttftSamples) : null
  const p99ItlMs = itlSamples.length > 0 ? Math.max(...itlSamples) : null
  const slaPass =
    (p95TtftMs === null || p95TtftMs <= STATUS_THRESHOLDS.SLA_MAX_TTFT_MS) &&
    (p99ItlMs === null || p99ItlMs <= STATUS_THRESHOLDS.SLA_MAX_ITL_MS)

  const recommendedDeltaSlots = computeRecommendedDeltaSlots(activeSlots, queueDepth, maxSlots)

  let provisioning: PlaneProvisioningState
  let provisioningReason: string

  if (onlineDevices === 0) {
    provisioning = "offline"
    provisioningReason = "No online nodes"
  } else if (
    utilizationBps >= STATUS_THRESHOLDS.OVERWHELMED_UTIL_BPS ||
    queueDepth >= STATUS_THRESHOLDS.OVERWHELMED_QUEUE_DEPTH ||
    !slaPass ||
    overwhelmedDevices * 2 >= onlineDevices
  ) {
    provisioning = "overwhelmed"
    provisioningReason =
      recommendedDeltaSlots > 0
        ? `Saturated, +${recommendedDeltaSlots} slots needed`
        : "Saturated, spillover active"
  } else if (warmingDevices > 0) {
    provisioning = "scaling_up"
    provisioningReason = "Warming burst capacity"
  } else if (
    utilizationBps >= STATUS_THRESHOLDS.UNDER_PROVISIONED_UTIL_BPS ||
    underProvisionedDevices > 0 ||
    (plane === 2 && (input.wakeupArmed || input.burstDecision !== "none")) ||
    (plane === 3 && input.wakeupArmed && input.verifiedWarmPylons === 0) ||
    (onlineDevices === 1 && utilizationBps >= 5_500 && (plane === 1 || plane === 2))
  ) {
    provisioning = "under_provisioned"
    provisioningReason =
      recommendedDeltaSlots > 0
        ? `Tight headroom, +${recommendedDeltaSlots} slots`
        : onlineDevices === 1
          ? "Single node, no failover"
          : "Demand wakeup armed"
  } else if (
    (plane === 1 || plane === 2) &&
    onlineDevices >= 2 &&
    utilizationBps < STATUS_THRESHOLDS.OVER_PROVISIONED_MAX_UTIL_BPS &&
    queueDepth === 0
  ) {
    provisioning = "over_provisioned"
    provisioningReason = "High reserve headroom"
  } else {
    provisioning = "balanced"
    provisioningReason = "Healthy headroom"
  }

  return {
    plane,
    name: STATUS_PLANE_NAMES[plane],
    provisioning,
    provisioningReason,
    recommendedDeltaSlots:
      provisioning === "overwhelmed" || provisioning === "under_provisioned"
        ? recommendedDeltaSlots
        : 0,
    onlineDevices,
    totalDevices,
    overwhelmedDevices,
    underProvisionedDevices,
    degradedDevices,
    activeSlots,
    maxSlots,
    utilizationBps,
    queueDepth,
    totalTps,
    p95TtftMs,
    p99ItlMs,
    slaPass
  }
}

export const computeNetworkPosture = (input: {
  readonly stale: boolean
  readonly planes: ReadonlyArray<StatusPlaneSummary>
  readonly devicesOverwhelmed: number
  readonly devicesDegraded: number
  readonly devicesOnline: number
  readonly wakeupArmed: boolean
}): { readonly posture: NetworkPosture; readonly headline: string } => {
  if (input.stale) {
    return { posture: "stale", headline: "Telemetry delayed" }
  }
  const prodPlanes = input.planes.filter((p) => p.plane === 1 || p.plane === 2)
  const hasProdPlanesConfigured = prodPlanes.some((p) => p.totalDevices > 0)
  const allProdOffline =
    hasProdPlanesConfigured && prodPlanes.every((p) => p.onlineDevices === 0)
  if (allProdOffline || (input.devicesDegraded > 0 && input.devicesDegraded * 2 >= Math.max(1, input.devicesOnline))) {
    return { posture: "degraded", headline: "Partial disruption" }
  }
  if (
    input.devicesOverwhelmed > 0 ||
    input.planes.some((p) => p.provisioning === "overwhelmed")
  ) {
    return { posture: "capacity_constrained", headline: "Capacity constrained" }
  }
  if (
    input.wakeupArmed ||
    input.planes.some(
      (p) => p.provisioning === "under_provisioned" || p.provisioning === "scaling_up"
    )
  ) {
    return { posture: "elevated_pressure", headline: "Elevated network pressure" }
  }
  return { posture: "operational", headline: "All systems operational" }
}

// ---------------------------------------------------------------------------
// Strict Public Redaction Helpers (zero hostnames, emails, IPs, URLs, secrets)
// ---------------------------------------------------------------------------

const COARSE_REGION_MAP: ReadonlyArray<readonly [RegExp, string]> = [
  [/us[-_ ]?central/i, "us-central"],
  [/us[-_ ]?east/i, "us-east"],
  [/us[-_ ]?west/i, "us-west"],
  [/eu[-_ ]?west|europe/i, "eu-west"],
  [/eu[-_ ]?central/i, "eu-central"],
  [/asia[-_ ]?east|asia[-_ ]?northeast|tokyo|singapore|asia/i, "asia-east"],
  [/local|lan|private/i, "local"]
]

export const sanitizePublicRegion = (raw: string | undefined | null): string => {
  const value = (raw ?? "").trim()
  if (value.length === 0) return "global"
  for (const [pattern, normalized] of COARSE_REGION_MAP) {
    if (pattern.test(value)) return normalized
  }
  return "global"
}

export interface RawStatusDeviceInput {
  readonly plane: MeshComputePlane
  readonly ordinal: number
  readonly archetype: StatusHardwareArchetype
  readonly hardwareClass: string
  readonly rawRegion?: string | undefined
  readonly privacyTier: MeshPrivacyTier
  readonly atLevel: 1 | 2 | 3 | 4 | null
  readonly modelFamily: StatusModelFamily | null
  readonly warmLoraCount: number
  readonly online: boolean
  readonly healthy: boolean
  readonly activeSlots: number
  readonly maxSlots: number
  readonly queueDepth: number
  readonly totalTps: number
  readonly prefillTps: number
  readonly decodeTps: number
  readonly p95TtftMs: number | null
  readonly p99ItlMs: number | null
  readonly gpuUtilPct: number | null
  readonly memFreePct: number | null
  readonly diskFreeGb: number | null
  readonly cpuLoadRatio?: number | null | undefined
  readonly waking: boolean
  readonly draining: boolean
  readonly strikes: number
  readonly recentCrash?: boolean | undefined
  readonly lastHeartbeatMs: number
  readonly ownerAccountId?: string | null | undefined
  readonly privateLabel?: string | undefined
  readonly viewerAccountId?: string | null | undefined
  readonly clusterSize?: number | undefined
}

const PLANE_SLUG_PREFIX: Readonly<Record<MeshComputePlane, string>> = {
  0: "local",
  1: "tee",
  2: "tpu",
  3: "pylon"
}

const PLANE_PUBLIC_LABEL_PREFIX: Readonly<Record<MeshComputePlane, string>> = {
  0: "Local Node",
  1: "Confidential GPU",
  2: "Cloud TPU",
  3: "Pylon"
}

export const sanitizeStatusNodeForPublic = (
  raw: RawStatusDeviceInput
): StatusDeviceNode => {
  const region = sanitizePublicRegion(raw.rawRegion)
  const ord = String(Math.max(1, Math.trunc(raw.ordinal))).padStart(2, "0")
  const nodeId = `${PLANE_SLUG_PREFIX[raw.plane]}-${region}-${ord}`
  const ownedByViewer =
    typeof raw.viewerAccountId === "string" &&
    raw.viewerAccountId.length > 0 &&
    typeof raw.ownerAccountId === "string" &&
    raw.ownerAccountId === raw.viewerAccountId

  const cleanPrivateLabel =
    ownedByViewer && typeof raw.privateLabel === "string"
      ? raw.privateLabel.trim().slice(0, 32)
      : ""

  const regionTitle =
    region === "us-central"
      ? "US-Central"
      : region === "us-east"
        ? "US-East"
        : region === "us-west"
          ? "US-West"
          : region === "eu-west"
            ? "EU-West"
            : region === "eu-central"
              ? "EU-Central"
              : region === "asia-east"
                ? "Asia"
                : region === "local"
                  ? "Local"
                  : "Global"

  const publicLabel =
    raw.plane === 0
      ? `${raw.hardwareClass} ${ord}`
      : `${PLANE_PUBLIC_LABEL_PREFIX[raw.plane]} ${regionTitle}-${ord}`

  const scored = classifyDevicePressure({
    online: raw.online,
    healthy: raw.healthy,
    activeSlots: raw.activeSlots,
    maxSlots: raw.maxSlots,
    queueDepth: raw.queueDepth,
    p95TtftMs: raw.p95TtftMs,
    p99ItlMs: raw.p99ItlMs,
    waking: raw.waking,
    draining: raw.draining,
    strikes: raw.strikes,
    gpuUtilPct: raw.gpuUtilPct,
    memFreePct: raw.memFreePct,
    diskFreeGb: raw.diskFreeGb,
    cpuLoadRatio: raw.cpuLoadRatio,
    recentCrash: raw.recentCrash
  })

  return {
    nodeId,
    label: cleanPrivateLabel.length > 0 ? cleanPrivateLabel : publicLabel,
    plane: raw.plane,
    archetype: raw.archetype,
    hardwareClass: raw.hardwareClass,
    region,
    privacyTier: raw.privacyTier,
    atLevel: raw.atLevel,
    modelFamily: raw.modelFamily,
    warmLoraCount: toSafeInt(raw.warmLoraCount),
    online: raw.online && raw.healthy,
    pressure: scored.pressure,
    pressureReason: scored.reason,
    utilizationBps: scored.utilizationBps,
    activeSlots: toSafeInt(raw.activeSlots),
    maxSlots: toSafeInt(raw.maxSlots),
    queueDepth: toSafeInt(raw.queueDepth),
    totalTps: Math.round(toSafeNonNeg(raw.totalTps)),
    prefillTps: Math.round(toSafeNonNeg(raw.prefillTps)),
    decodeTps: Math.round(toSafeNonNeg(raw.decodeTps)),
    p95TtftMs:
      typeof raw.p95TtftMs === "number" && Number.isFinite(raw.p95TtftMs)
        ? Math.round(Math.max(0, raw.p95TtftMs))
        : null,
    p99ItlMs:
      typeof raw.p99ItlMs === "number" && Number.isFinite(raw.p99ItlMs)
        ? Math.round(Math.max(0, raw.p99ItlMs))
        : null,
    gpuUtilPct:
      typeof raw.gpuUtilPct === "number" && Number.isFinite(raw.gpuUtilPct)
        ? Math.min(100, Math.max(0, Math.round(raw.gpuUtilPct)))
        : null,
    memFreePct:
      typeof raw.memFreePct === "number" && Number.isFinite(raw.memFreePct)
        ? Math.min(100, Math.max(0, Math.round(raw.memFreePct)))
        : null,
    diskFreeGb:
      typeof raw.diskFreeGb === "number" && Number.isFinite(raw.diskFreeGb)
        ? Math.max(0, Math.round(raw.diskFreeGb * 10) / 10)
        : null,
    waking: raw.waking,
    draining: raw.draining,
    strikes: toSafeInt(raw.strikes),
    lastHeartbeatMs: Math.max(0, Math.trunc(raw.lastHeartbeatMs)),
    ownedByViewer,
    ...(raw.clusterSize !== undefined ? { clusterSize: Math.max(1, Math.trunc(raw.clusterSize)) } : {})
  }
}

export const buildStatusConduits = (input: {
  readonly surfaces: ReadonlyArray<SurfaceThroughput>
  readonly planes: ReadonlyArray<StatusPlaneSummary>
  readonly devices: ReadonlyArray<StatusDeviceNode>
  readonly wakeupArmed: boolean
}): ReadonlyArray<StatusConduitEdge> => {
  const conduits: Array<StatusConduitEdge> = []

  for (const surface of input.surfaces) {
    conduits.push({
      id: `in-${surface.surface}`,
      fromId: `surface:${surface.surface}`,
      toId: "router:core",
      kind: "ingress_to_router",
      tps: surface.totalTps,
      state: surface.totalTps > 0 ? "active" : "idle"
    })
  }

  for (const plane of input.planes) {
    const planeState: StatusConduitEdge["state"] =
      plane.provisioning === "offline"
        ? "idle"
        : plane.provisioning === "overwhelmed"
          ? "error"
          : plane.provisioning === "under_provisioned" || plane.provisioning === "scaling_up"
            ? "congested"
            : plane.totalTps > 0 || plane.onlineDevices > 0
              ? "active"
              : "idle"

    conduits.push({
      id: `plane-${plane.plane}`,
      fromId: "router:core",
      toId: `plane:${plane.plane}`,
      kind: "router_to_plane",
      tps: plane.totalTps,
      state: planeState
    })
  }

  if (input.wakeupArmed) {
    const tpuPlane = input.planes.find((p) => p.plane === 2)
    conduits.push({
      id: "spillover-2-3",
      fromId: "plane:2",
      toId: "plane:3",
      kind: "spillover",
      tps: Math.round((tpuPlane?.totalTps ?? 0) * 0.25),
      state: "congested"
    })
  }

  for (const device of input.devices) {
    const state: StatusConduitEdge["state"] = !device.online
      ? "idle"
      : device.pressure === "overwhelmed" || device.pressure === "degraded"
        ? "error"
        : device.pressure === "under_provisioned" || device.pressure === "warming"
          ? "congested"
          : device.totalTps > 0
            ? "active"
            : "idle"

    conduits.push({
      id: `dev-${device.nodeId}`,
      fromId: `plane:${device.plane}`,
      toId: `device:${device.nodeId}`,
      kind: "plane_to_device",
      tps: device.totalTps,
      state
    })
  }

  return conduits
}

export const formatCompactTps = (tps: number): string => {
  const safe = toSafeNonNeg(tps)
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(2)}M tok/s`
  if (safe >= 10_000) return `${(safe / 1_000).toFixed(1)}k tok/s`
  return `${Math.round(safe).toLocaleString("en-US")} tok/s`
}

export const formatPressureLabel = (pressure: DevicePressureState): string => {
  switch (pressure) {
    case "overwhelmed":
      return "Overwhelmed"
    case "under_provisioned":
      return "Under-provisioned"
    case "warming":
      return "Warming"
    case "balanced":
      return "Balanced"
    case "underutilized":
      return "Standby"
    case "degraded":
      return "Degraded"
    case "offline":
      return "Offline"
  }
}

export const formatPlaneProvisioningLabel = (state: PlaneProvisioningState): string => {
  switch (state) {
    case "overwhelmed":
      return "Overwhelmed"
    case "under_provisioned":
      return "Under-provisioned"
    case "scaling_up":
      return "Scaling up"
    case "balanced":
      return "Balanced"
    case "over_provisioned":
      return "Reserve surplus"
    case "offline":
      return "Offline"
  }
}
