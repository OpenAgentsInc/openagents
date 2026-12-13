# `/status` Telemetry, Schema & Pressure Scoring Contract

**Companion to:** [README.md](./README.md)
**Target shared module:** `packages/shared/src/status.ts` (strictly isomorphic, zero `node:*`, zero crypto/sats fields)
**Target Convex table:** `apps/web/confect/tables/statusTokenBuckets.ts`

---

## 1. Canonical Effect `Schema` Types (`packages/shared/src/status.ts`)

All `/status` API payloads, SSE frames, and client state decode through these Effect v4 schemas.

```ts
import * as Schema from "effect/Schema"
import { MeshComputePlaneSchema, MeshPrivacyTierSchema } from "./mesh.ts"

export const STATUS_SNAPSHOT_SCHEMA_VERSION = "openagents.status.snapshot.v1" as const

export const StatusWindowSchema = Schema.Literals(["live", "15m", "1h", "24h"])
export type StatusWindow = typeof StatusWindowSchema.Type

export const StatusSurfaceSchema = Schema.Literals([
  "api",
  "web_chat",
  "desktop",
  "playground",
  "agents",
  "voice"
])
export type StatusSurface = typeof StatusSurfaceSchema.Type

export const StatusModelFamilySchema = Schema.Literals([
  "qwen4",
  "inkling2_mini",
  "inkling2_mini_base",
  "routed_external"
])
export type StatusModelFamily = typeof StatusModelFamilySchema.Type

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

export const ThroughputPointSchema = Schema.Struct({
  atMs: Schema.Number,
  totalTps: Schema.Number,
  prefillTps: Schema.Number,
  decodeTps: Schema.Number,
  apiTps: Schema.Number,
  productTps: Schema.Number
})

export const SurfaceThroughputSchema = Schema.Struct({
  surface: StatusSurfaceSchema,
  label: Schema.String,
  totalTps: Schema.Number,
  prefillTps: Schema.Number,
  decodeTps: Schema.Number,
  shareBps: Schema.Number, // 0..10000
  activeRequests: Schema.Number,
  spark: Schema.Array(Schema.Number)
})

export const ModelFamilyThroughputSchema = Schema.Struct({
  modelFamily: StatusModelFamilySchema,
  label: Schema.String,
  totalTps: Schema.Number,
  activeSlots: Schema.Number,
  maxSlots: Schema.Number,
  medianTtftMs: Schema.NullOr(Schema.Number)
})

export const StatusDeviceNodeSchema = Schema.Struct({
  /** Opaque public slug (e.g. "tpu-us-01", "tee-h100-02", "pylon-us-04", "local-apple-12"). */
  nodeId: Schema.String,
  /** Public sanitized display label; may show user's friendly label only when `ownedByViewer === true`. */
  label: Schema.String,
  plane: MeshComputePlaneSchema,
  archetype: StatusHardwareArchetypeSchema,
  hardwareClass: Schema.String, // e.g. "TPU v5litepod-8", "H100 SXM5 CC", "Apple Silicon", "CUDA GPU"
  region: Schema.String,        // coarse region only (e.g. "us-central", "asia-east", "local")
  privacyTier: MeshPrivacyTierSchema,
  atLevel: Schema.NullOr(Schema.Literals([1, 2, 3, 4])),
  modelFamily: Schema.NullOr(StatusModelFamilySchema),
  warmLoraCount: Schema.Number,
  online: Schema.Boolean,
  pressure: DevicePressureStateSchema,
  /** Concise deterministic reason (<= 8 words), e.g. "Slots 31/32 · queue 11" or "Within SLA". */
  pressureReason: Schema.String,
  utilizationBps: Schema.Number, // 0..10000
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
  /** Present only for cluster-aggregated nodes when plane device count > 24. */
  clusterSize: Schema.optional(Schema.Number)
})

export const StatusPlaneSummarySchema = Schema.Struct({
  plane: MeshComputePlaneSchema,
  name: Schema.String, // "Local", "Confidential Cloud", "Cloud TPU", "Pylon Swarm"
  provisioning: PlaneProvisioningStateSchema,
  provisioningReason: Schema.String,
  recommendedDeltaSlots: Schema.Number, // > 0 when under-provisioned, 0 otherwise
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

export const StatusWakeupSummarySchema = Schema.Struct({
  armed: Schema.Boolean,
  lastAction: Schema.Literals(["disarmed", "armed_emit", "armed_hold"]),
  burstDecision: Schema.Literals(["none", "wake_pylons_first", "provision_flex_start"]),
  tpuOverflowPct: Schema.Number,
  verifiedWarmPylons: Schema.Number,
  updatedAtMs: Schema.Number
})

export const StatusConduitEdgeSchema = Schema.Struct({
  id: Schema.String,
  fromId: Schema.String,
  toId: Schema.String,
  kind: Schema.Literals(["ingress_to_router", "router_to_plane", "plane_to_device", "spillover"]),
  tps: Schema.Number,
  state: Schema.Literals(["active", "idle", "congested", "error"])
})

export const StatusSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(STATUS_SNAPSHOT_SCHEMA_VERSION),
  generatedAtMs: Schema.Number,
  window: StatusWindowSchema,
  posture: NetworkPostureSchema,
  postureHeadline: Schema.String, // <= 4 words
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
```

---

## 2. Convex Table & Confect Functions (`statusTokenBuckets`)

### Table: `apps/web/confect/tables/statusTokenBuckets.ts`

```ts
import { Table } from "@confect/core"
import * as Schema from "effect/Schema"

export const StatusBucketSurfaceSchema = Schema.Literals([
  "api",
  "web_chat",
  "desktop",
  "playground",
  "agents",
  "voice"
])

export const StatusBucketModelFamilySchema = Schema.Literals([
  "qwen4",
  "inkling2_mini",
  "inkling2_mini_base",
  "routed_external"
])

export default Table.make(() =>
  Schema.Struct({
    /** Composite key: `${bucketStartMs}:${surface}:${modelFamily}:${plane}` */
    bucketKey: Schema.String,
    /** 10-second aligned UTC epoch ms (`Math.floor(nowMs / 10_000) * 10_000`). */
    bucketStartMs: Schema.Number,
    surface: StatusBucketSurfaceSchema,
    modelFamily: StatusBucketModelFamilySchema,
    plane: Schema.Literals([0, 1, 2, 3]),
    prefillTokens: Schema.Number,
    decodeTokens: Schema.Number,
    cachedTokens: Schema.Number,
    requestCount: Schema.Number,
    errorCount: Schema.Number,
    ttftSumMs: Schema.Number,
    ttftCount: Schema.Number,
    updatedAtMs: Schema.Number
  })
)
  .index("by_bucketKey", ["bucketKey"])
  .index("by_bucketStartMs", ["bucketStartMs"])
```

### Confect Functions (`apps/web/confect/status.{spec,impl}.ts`)

| Function | Kind | Purpose | Bounds / Guarantees |
|---|---|---|---|
| `recordTokenBucketBatchInternal` | `internalMutation` | Upserts an array of `<= 64` 10s bucket deltas atomically via `by_bucketKey` lookup + increment. | Non-negative integer clamping; idempotent per flush window; O(k) indexed point lookups. |
| `queryStatusWindowInternal` | `internalQuery` | Reads `statusTokenBuckets` over `[sinceMs, nowMs]` via `by_bucketStartMs` and returns pre-aggregated time series + surface/model/plane totals. | Bounded read cap (`<= 2,000` bucket docs for `live`/`15m`/`1h`; coarse 5-minute rollup for `24h`). |
| `pruneExpiredStatusBucketsInternal` | `internalMutation` | Deletes buckets with `bucketStartMs < nowMs - 25 * 3_600_000` in batches of `500`. | Invoked daily by `apps/web/confect/crons.ts`. |

---

## 3. HTTP & SSE API Endpoints (`apps/web/src/server/routes/statusRoutes.ts`)

### `GET /api/status/snapshot`

- **Auth:** Public (optional session cookie enables `ownedByViewer` highlighting on the visitor's own `Plane 0` hosts).
- **Query params:**
  - `window`: `"live" | "15m" | "1h" | "24h"` (default `"live"`)
- **Caching:**
  - Anonymous visitors: server-side in-memory SWR cache (`2,000 ms` TTL) + `Cache-Control: public, max-age=2, stale-while-revalidate=8`.
  - Authenticated visitors (with `ownedByViewer` overlay): `Cache-Control: private, no-store`.
- **Response:** `200 OK`, `application/json`, matches `StatusSnapshotSchema`.

### `GET /api/status/stream`

- **Auth:** Public (optional session cookie for personal overlay).
- **Protocol:** `text/event-stream` (`Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`).
- **Cadence:**
  - Immediately emits `event: snapshot` with the latest `StatusSnapshot`.
  - Emits `event: snapshot` every `2,000 ms` while connected (shared server-side broadcast fanout — all public subscribers read the same cached snapshot so Convex query rate stays constant at `<= 0.5 QPS` per server instance).
  - Emits `: keepalive\n\n` every `15,000 ms` if no change.
  - Hard connection lifetime cap (`10 minutes` on serverless) with `retry: 3000` so clients reconnect cleanly without leaking functions.
- **Rate limit:** Max `4` concurrent SSE streams per client IP (`429 Too Many Requests` with `Retry-After: 5`).

---

## 4. Deterministic Pressure & Provisioning Scoring

Every threshold mirrors `runtime/gateway/tco-wakeup-policy.coax` and `apps/web/src/server/lib/fleetTcoWakeupController.ts`:

```ts
export const STATUS_THRESHOLDS = {
  // Utilization in basis points (10_000 = 100%)
  OVERWHELMED_UTIL_BPS: 9_000,         // >= 90%
  UNDER_PROVISIONED_UTIL_BPS: 7_500,   // >= 75% (TCO_WAKEUP_ARM_UTIL_BPS)
  BALANCED_MIN_UTIL_BPS: 1_500,        // >= 15%
  OVER_PROVISIONED_MAX_UTIL_BPS: 1_000,// < 10% for paid cloud planes

  // Queue depth
  OVERWHELMED_QUEUE_DEPTH: 8,          // TCO_DEFAULT_QUEUE_HIGH_WATERMARK
  UNDER_PROVISIONED_QUEUE_DEPTH: 3,

  // Latency SLA
  SLA_MAX_TTFT_MS: 3_000,              // TCO_SLA_MAX_TTFT_P99_MS
  WARN_TTFT_MS: 1_800,
  SLA_MAX_ITL_MS: 50,                  // TCO_SLA_MAX_ITL_P99_MS

  // Host resource pressure (Plane 0 desktop hosts)
  OVERWHELMED_GPU_UTIL_PCT: 95,
  OVERWHELMED_MEM_FREE_PCT: 8,
  OVERWHELMED_CPU_LOAD_RATIO: 1.5,     // load1m / cpus
  DEGRADED_DISK_FREE_GB: 10,
  DEGRADED_STRIKES_MIN: 2,

  // Staleness TTLs
  FLEET_BACKEND_STALE_MS: 45_000,
  DESKTOP_HOST_STALE_MS: 90_000,
  GLOBAL_DATA_STALE_MS: 45_000,

  // Target headroom for recommended capacity delta
  TARGET_SAFE_UTIL_BPS: 6_500          // Size planes back down to 65% utilization
} as const
```

### Safe Basis-Point Utilization

```ts
export const computeUtilizationBps = (activeSlots: number, maxSlots: number): number => {
  const active = Math.max(0, Math.trunc(Number.isFinite(activeSlots) ? activeSlots : 0))
  const max = Math.max(0, Math.trunc(Number.isFinite(maxSlots) ? maxSlots : 0))
  if (max === 0) return active > 0 ? 10_000 : 0
  return Math.min(10_000, Math.round((active * 10_000) / max))
}
```

### Recommended Slot Deficit (`recommendedDeltaSlots`)

When a plane is `overwhelmed` or `under_provisioned`, compute the exact additional slots needed to bring utilization back to `TARGET_SAFE_UTIL_BPS` (`65%`) while absorbing queued demand:

```ts
export const computeRecommendedDeltaSlots = (
  activeSlots: number,
  queueDepth: number,
  maxSlots: number
): number => {
  const demandSlots = Math.max(0, activeSlots) + Math.max(0, queueDepth)
  if (demandSlots === 0) return 0
  const requiredMaxSlots = Math.ceil((demandSlots * 10_000) / STATUS_THRESHOLDS.TARGET_SAFE_UTIL_BPS)
  return Math.max(0, requiredMaxSlots - Math.max(0, maxSlots))
}
```

### Network Headline Posture Rollup

1. If `dataFreshness.stale === true` → `"stale"` (`Telemetry delayed`)
2. Else if any active production plane (`Plane 1` or `Plane 2`) is `"offline"` or `devicesDegraded > 0` with `< 50%` healthy capacity → `"degraded"` (`Partial disruption`)
3. Else if any plane is `"overwhelmed"` or `devicesOverwhelmed > 0` → `"capacity_constrained"` (`Capacity constrained`)
4. Else if any plane is `"under_provisioned"` or `"scaling_up"` or `wakeup.armed === true` → `"elevated_pressure"` (`Elevated network pressure`)
5. Else → `"operational"` (`All systems operational`)

---

## 5. Public Redaction & Privacy Rules

Every node passes through `sanitizeStatusNodeForPublic(rawNode, viewerAccountId)` **before** entering `StatusSnapshot`:

| Field | Raw Internal Source | Public Output Rule |
|---|---|---|
| `nodeId` | `backendId`, `pylonId`, `hostId` | Deterministic salted public slug (`tpu-us-01`, `tee-h100-01`, `pylon-us-03`, `local-apple-09`). Never raw IDs or pubkeys. |
| `label` | `host.label`, `pylon.label`, `backend.id` | Generic hardware+region label (e.g. `Cloud TPU US-01`, `Apple Silicon · Local 09`). Private `host.label` shown **only** when `viewerAccountId === host.accountId`. |
| `region` | `zone`, `region`, `tailnetIpv4` | Coarse geo bucket (`us-central`, `us-east`, `eu-west`, `asia-east`, `local`). Never IP addresses, Tailnet IPs, or exact hostnames. |
| `endpointUrl` / `oaciKeysUrl` | `meshSwarmPylons`, `fleetBackendHealth` | **Always stripped.** |
| `accountId` / `ownerAccountId` | `desktopHosts`, `meshSwarmPylons` | **Always stripped.** |
| `workspaceRoots` / `localRepos` / `tmuxPanes` | `desktop-host-telemetry` | **Always stripped.** |
| `warmLoras` | `fleetBackendHealth`, `meshSwarmPylons` | Count only (`warmLoraCount`) in public view; never expose private tenant LoRA names. |
| `grossSpendMicros` / `netSpendMicros` | `fleetTcoWakeupController` | **Always stripped** from public `/api/status/*`. |

---

## 6. 3D & Vector Scene Mapping (`StatusSnapshot → Visuals`)

| Telemetry Field | `@openagentsinc/effect-3d` Binding | Darklit SVG (`StatusVectorGraph`) Binding |
|---|---|---|
| `device.archetype` | `PylonMeshProps.archetype` (`"cloud" \| "gpu" \| "unified" \| "cpu" \| "subagent"`) | Distinct minimal stroke glyph inside/beside device ring |
| `device.utilizationBps` | `PylonHandle.setLoad(utilizationBps / 10_000)` + plinth ring 1 `fraction` | SVG ring progress arc (`stroke-dasharray`) |
| `device.memFreePct` | Plinth ring 2 `fraction = 1 - memFreePct / 100` | Secondary concentric hairline arc on inspector |
| `device.totalTps` | `PylonHandle.setSparkRate(clamp(Math.log10(tps + 1) * 1.4, 0, 6))` (strictly `0` when `tps === 0`) | `tabular-nums` label + spline stroke weight |
| `device.pressure` | `PylonHandle.setStatus(...)` + Darklit RGBA tint (`#4ADE80`, `#F59E0B`, `#F06458`, `#7AA2C4`, `#48484D`) | `RingGlyph` tone + motion (`◠` for `warming`) |
| `conduit.tps` & `conduit.state` | `DataPacketSystem` spawn cadence & `ConduitState` (`"active" \| "idle" \| "congested" \| "error"`) | Cubic Bezier spline dash velocity & stroke token |
| `wakeup.armed` / spillover | `GridPlaneController.triggerPulseRing(...)` from center router core | Expanding 1 px hairline ring from hub (static double ring under reduced motion) |
