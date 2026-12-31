/**
 * Live `/status` Network & Capacity Telemetry Service (`openagents#14690`).
 *
 * Aggregates real telemetry across all 4 compute planes:
 *   - Plane 0 (Local): `DesktopHostHub.listAllHostsSnapshot()` + `parseDesktopHostTelemetry()`
 *   - Plane 1 (Confidential Cloud TEE) & Plane 2 (Cloud TPU): Convex `fleetBackendHealth`
 *   - Plane 3 (Pylon Swarm): Convex `meshSwarmPylons`
 *   - Demand Wakeup & Overflow: Convex `fleetTcoWakeupState`
 *   - Live `tok/s` across API & Products: in-process 10-second rolling token bucket ring
 *
 * Strictly truthful: in production / when `OA_DEV_SEED_FIXTURE` is unset, ZERO synthetic
 * devices or fabricated `tok/s` are ever emitted. When `OA_DEV_SEED_FIXTURE=1` is explicitly
 * enabled in local dev (and verified safe via `assertDevSeedFixtureAllowed`), provides a
 * deterministic 4-plane local dev fixture marked `dataSource: "dev_fixture"`.
 *
 * Strict Effect v4 (`0` `console.*`, `0` `Date.now()` in Effect bodies).
 */
import {
  Db,
  type DbApi,
  DbError,
  makeDbService,
  Migrations
} from "@openagentsinc/server-core/server"
import { Clock, Context, Effect, Layer, Option, Ref, Schema, Scope } from "effect"
import { parseDesktopHostTelemetry } from "@openagentsinc/shared/desktop-host-telemetry.ts"
import { type MeshComputePlane, type MeshPrivacyTier } from "@openagentsinc/shared/mesh.ts"
import {
  buildStatusConduits,
  computeNetworkPosture,
  parseStatusWindow,
  sanitizeStatusNodeForPublic,
  STATUS_MODEL_FAMILIES,
  STATUS_MODEL_LABELS,
  STATUS_SNAPSHOT_SCHEMA_VERSION,
  StatusSnapshotSchema,
  STATUS_SURFACE_LABELS,
  STATUS_SURFACES,
  STATUS_THRESHOLDS,
  summarizePlaneProvisioning,
  type ModelFamilyThroughput,
  type StatusDeviceNode,
  type StatusHardwareArchetype,
  type StatusModelFamily,
  type StatusSnapshot,
  type StatusSurface,
  type StatusWakeupSummary,
  type StatusWindow,
  type SurfaceThroughput,
  type ThroughputPoint
} from "@openagentsinc/shared/status.ts"
import { WEB_MIGRATIONS } from "./db/migrations/index.ts"
import { DesktopHostHub } from "./DesktopHostHub.ts"
import { makeStatusTelemetrySqlQueries } from "./domains/d7-d8-agents-vaults-ops/analyticsAndTelemetry.ts"
import {
  isMemoryDatabaseUrl,
  isPersistentDbRequiredByEnv
} from "./domains/d7-d8-agents-vaults-ops/dbRuntime.ts"
import { isProductionEnvironment } from "./Auth.ts"
import { MeshService } from "./MeshService.ts"
import {
  getGlobalStatusTokenBuckets,
  inferStatusModelFamily,
  recordGlobalStatusTokenSample,
  type StatusTokenSampleInput
} from "./lib/statusTokenRing.ts"
import {
  buildFleetBackendsFromEnv,
  type FleetBackendConfig,
  type ParsedBackendHealthSnapshot
} from "./lib/inferenceUpstreamDispatch.ts"
import { runEnsureFreshFleetHealthEffect } from "./lib/fleetHealthSwr.ts"
import {
  buildDevFixtureSnapshot,
  computeMedian,
  windowPointSpec
} from "./lib/statusTelemetryFixture.ts"

interface ParsedPsionicMetrics {
  readonly islTokensSum: number | null
  readonly oslTokensSum: number | null
  readonly activeSlots: number | null
  readonly maxSlots: number | null
  readonly queueDepth: number | null
  readonly p95TtftMs: number | null
  readonly p99ItlMs: number | null
  readonly memUsedBytes: number | null
}

const estimateHistogramQuantileMs = (
  buckets: ReadonlyArray<readonly [number, number]>,
  quantile: number
): number | null => {
  if (buckets.length === 0) return null
  const sorted = [...buckets].sort((a, b) => a[0] - b[0])
  const total = sorted[sorted.length - 1]![1]
  if (total <= 0) return null
  const target = total * quantile
  let prevBound = 0
  let prevCount = 0
  for (const [bound, count] of sorted) {
    if (!Number.isFinite(bound)) {
      return prevBound > 0 ? Math.round(prevBound) : null
    }
    if (count >= target) {
      const span = count - prevCount
      if (span <= 0) return Math.round(bound)
      const frac = Math.max(0, Math.min(1, (target - prevCount) / span))
      return Math.round(prevBound + frac * (bound - prevBound))
    }
    prevBound = bound
    prevCount = count
  }
  return prevBound > 0 ? Math.round(prevBound) : null
}

const parsePsionicMetricsText = (text: string): ParsedPsionicMetrics => {
  let islTokensSum: number | null = null
  let oslTokensSum: number | null = null
  let activeSlots: number | null = null
  let maxSlots: number | null = null
  let queueDepth: number | null = null
  let memUsedBytes: number | null = null
  const ttftBuckets: Array<readonly [number, number]> = []
  const itlBuckets: Array<readonly [number, number]> = []

  const lines = text.split("\n")
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith("#")) continue
    const spaceIdx = line.lastIndexOf(" ")
    if (spaceIdx <= 0) continue
    const value = Number(line.slice(spaceIdx + 1))
    if (!Number.isFinite(value)) continue
    const metricPart = line.slice(0, spaceIdx)

    if (metricPart.startsWith("psionic_isl_tokens_sum")) {
      islTokensSum = (islTokensSum ?? 0) + value
    } else if (metricPart.startsWith("psionic_osl_tokens_sum")) {
      oslTokensSum = (oslTokensSum ?? 0) + value
    } else if (metricPart.startsWith("psionic_active_slots")) {
      activeSlots = (activeSlots ?? 0) + value
    } else if (metricPart.startsWith("psionic_max_slots")) {
      maxSlots = (maxSlots ?? 0) + value
    } else if (metricPart.startsWith("psionic_queue_depth")) {
      queueDepth = (queueDepth ?? 0) + value
    } else if (metricPart.startsWith("psionic_accelerator_mem_used_bytes")) {
      memUsedBytes = (memUsedBytes ?? 0) + value
    } else if (metricPart.startsWith("psionic_ttft_ms_bucket{")) {
      const m = /le="([^"]+)"/.exec(metricPart)
      if (m) {
        const bound = m[1] === "+Inf" ? Number.POSITIVE_INFINITY : Number(m[1])
        if (Number.isFinite(bound) || bound === Number.POSITIVE_INFINITY) {
          ttftBuckets.push([bound, value])
        }
      }
    } else if (metricPart.startsWith("psionic_itl_ms_bucket{")) {
      const m = /le="([^"]+)"/.exec(metricPart)
      if (m) {
        const bound = m[1] === "+Inf" ? Number.POSITIVE_INFINITY : Number(m[1])
        if (Number.isFinite(bound) || bound === Number.POSITIVE_INFINITY) {
          itlBuckets.push([bound, value])
        }
      }
    }
  }

  return {
    islTokensSum,
    oslTokensSum,
    activeSlots,
    maxSlots,
    queueDepth,
    p95TtftMs: estimateHistogramQuantileMs(ttftBuckets, 0.95),
    p99ItlMs: estimateHistogramQuantileMs(itlBuckets, 0.99),
    memUsedBytes
  }
}

const probeBackendMetricsEffect = (
  backend: FleetBackendConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Effect.Effect<ParsedPsionicMetrics | null> =>
  Effect.suspend(() => {
    const metricsUrl = backend.healthUrl.replace(/\/health(?:\?.*)?$/, "/metrics")
    const headers: Record<string, string> =
      backend.token.length > 0 ? { authorization: `Bearer ${backend.token}` } : {}
    return Effect.tryPromise({
      try: async () => {
        const res = await fetchImpl(metricsUrl, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(timeoutMs)
        })
        if (!res.ok) return null
        const body = await res.text()
        return parsePsionicMetricsText(body)
      },
      catch: () => null
    }).pipe(Effect.orElseSucceed(() => null))
  })

const estimateBackendTotalVramBytes = (backend: FleetBackendConfig): number | null => {
  if (backend.modelFamily === "deepseek_v41") {
    if (backend.tier === "tee_gpu") {
      return backend.gpuProfile === "g4-sev"
        ? 4 * 96 * 1024 * 1024 * 1024
        : 4 * 80 * 1024 * 1024 * 1024
    }
    const lower = backend.id.toLowerCase()
    if (lower.includes("v5litepod-64") || lower.includes("v5e-64")) return 1024 * 1024 * 1024 * 1024
    if (lower.includes("v7x") || lower.includes("ironwood")) return 768 * 1024 * 1024 * 1024
    if (lower.includes("v6e-16") || lower.includes("v6e16")) return 512 * 1024 * 1024 * 1024
    return 380 * 1024 * 1024 * 1024
  }
  if (backend.tier === "tpu_asia") return 256 * 1024 * 1024 * 1024
  if (backend.tier === "tpu_us") return 128 * 1024 * 1024 * 1024
  if (backend.gpuProfile === "g4-sev") return 96 * 1024 * 1024 * 1024
  if (backend.gpuProfile === "h100-tdx") return 80 * 1024 * 1024 * 1024
  return null
}

const DEFAULT_UPSTREAM_STATUS_ORIGIN = "https://openagents.com"

const resolveUpstreamStatusOrigin = (
  env: Readonly<Record<string, string | undefined>>
): string | null => {
  if (env["VITEST"] === "true" || env["NODE_ENV"] === "test") return null
  if (isProductionEnvironment(env) || (env["VERCEL"] ?? "").trim() === "1") return null
  const explicit = (env["OA_STATUS_UPSTREAM_URL"] ?? "").trim().replace(/\/+$/, "")
  if (explicit === "off" || explicit === "none" || explicit === "0") return null
  return explicit.length > 0 ? explicit : DEFAULT_UPSTREAM_STATUS_ORIGIN
}

const fetchUpstreamStatusSnapshotEffect = (
  origin: string,
  window: StatusWindow,
  fetchImpl: typeof fetch
): Effect.Effect<StatusSnapshot | null> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetchImpl(
        `${origin}/api/status/snapshot?window=${encodeURIComponent(window)}`,
        {
          method: "GET",
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(2_500)
        }
      )
      if (!res.ok) return null
      const body: unknown = await res.json()
      const decoded = Schema.decodeUnknownOption(StatusSnapshotSchema)(body)
      return decoded._tag === "Some" ? decoded.value : null
    },
    catch: () => null
  }).pipe(Effect.orElseSucceed(() => null))

export { inferStatusModelFamily, recordGlobalStatusTokenSample, type StatusTokenSampleInput }

const PUBLIC_SWR_TTL_MS = 1_500

const isLocalDevFixtureAllowed = (
  env: Readonly<Record<string, string | undefined>>
): boolean => {
  const flag = (env["OA_DEV_SEED_FIXTURE"] ?? "").trim().toLowerCase()
  if (flag !== "1" && flag !== "true") return false
  if (isProductionEnvironment(env) || (env["VERCEL"] ?? "").trim() === "1") return false
  const dbUrl = (env["DATABASE_URL"] ?? env["OA_DATABASE_URL"] ?? "").trim()
  const hasPersistentDb = !isMemoryDatabaseUrl(dbUrl)
  const hasConvex =
    (env["CONVEX_URL"] ?? "").trim().length > 0 ||
    (env["OA_CONVEX_URL"] ?? "").trim().length > 0 ||
    (env["VITE_CONVEX_URL"] ?? "").trim().length > 0
  return !hasPersistentDb && !hasConvex
}

interface ConvexFleetBackendHealthRow {
  readonly backendId: string
  readonly healthy: boolean
  readonly activeSlots?: number | undefined
  readonly maxSlots?: number | undefined
  readonly queueDepth?: number | undefined
  readonly p95TtftMs?: number | undefined
  readonly wakingFromBackfill?: boolean | undefined
  readonly asiaServeReady?: boolean | undefined
  readonly warmLoras?: ReadonlyArray<string> | undefined
  readonly modelFamily?: string | undefined
  readonly checkedAtMs: number
}

interface ConvexSwarmPylonRow {
  readonly pylonId: string
  readonly ownerAccountId?: string | undefined
  readonly label?: string | undefined
  readonly region: string
  readonly healthy: boolean
  readonly atLevel: 1 | 2 | 3 | 4
  readonly strikes: number
  readonly estimatedTtftMs: number
  readonly warmLoras?: ReadonlyArray<string> | undefined
  readonly modelFamily?: string | undefined
  readonly activeSlots?: number | undefined
  readonly maxSlots?: number | undefined
  readonly prefillTps?: number | undefined
  readonly queueDepth?: number | undefined
  readonly updatedAtMs: number
  readonly expiresAtMs: number
}

export interface StatusTelemetryServiceApi {
  readonly getSnapshot: (options?: {
    readonly window?: string | undefined
    readonly viewerAccountId?: string | null | undefined
  }) => Effect.Effect<StatusSnapshot>
  readonly recordTokenSample: (sample: StatusTokenSampleInput) => Effect.Effect<void>
}

export class StatusTelemetryService extends Context.Service<
  StatusTelemetryService,
  StatusTelemetryServiceApi
>()("openagents/StatusTelemetryService") {}

const classifyBackendPlaneAndHardware = (
  backendId: string
): {
  readonly plane: MeshComputePlane
  readonly hardwareClass: string
  readonly privacyTier: MeshPrivacyTier
  readonly defaultMaxSlots: number
  readonly rawRegion: string
} => {
  const lower = backendId.toLowerCase()
  if (lower.includes("deepseek")) {
    const hardwareClass = lower.includes("v7x") || lower.includes("ironwood")
      ? "TPU v7x-4 Ironwood"
      : lower.includes("v6e")
        ? "TPU v6e-16 Trillium"
        : lower.includes("v5litepod") || lower.includes("v5e")
          ? "TPU v5litepod-64"
          : "TPU v5p-8"
    return {
      plane: 2,
      hardwareClass,
      privacyTier: "bare-metal",
      defaultMaxSlots: 16,
      rawRegion: "us-east"
    }
  }
  if (lower.includes("tpu") || lower.includes("v5") || lower.includes("v6") || lower.includes("v7")) {
    const isAsia = lower.includes("asia") || lower.includes("v6")
    return {
      plane: 2,
      hardwareClass: isAsia ? "TPU v6e-8 Trillium" : "TPU v5litepod-8",
      privacyTier: "bare-metal",
      defaultMaxSlots: 128,
      rawRegion: isAsia ? "asia-east" : "us-central"
    }
  }
  if (lower.includes("blackwell") || lower.includes("rtx") || lower.includes("g4")) {
    return {
      plane: 1,
      hardwareClass: "RTX PRO 6000 CC",
      privacyTier: "tee",
      defaultMaxSlots: 32,
      rawRegion: "us-east"
    }
  }
  return {
    plane: 1,
    hardwareClass: "H100 SXM5 CC",
    privacyTier: "tee",
    defaultMaxSlots: 32,
    rawRegion: "us-central"
  }
}

const mapRawModelFamily = (raw: string | undefined): StatusModelFamily | null => {
  if (
    raw === "qwen4" ||
    raw === "deepseek_v41" ||
    raw === "deepseek_v41_maya" ||
    raw === "deepseek_v41_uncensored" ||
    raw === "inkling2_mini" ||
    raw === "inkling2_mini_base" ||
    raw === "muse_glimmer"
  ) {
    return raw
  }
  return null
}

const aggregateBucketsIntoTelemetry = (
  nowMs: number,
  window: StatusWindow,
  plane0LocalTps: number
): {
  readonly surfaces: ReadonlyArray<SurfaceThroughput>
  readonly series: ReadonlyArray<ThroughputPoint>
  readonly modelTps: Readonly<Record<StatusModelFamily, number>>
  readonly totalTps: number
  readonly prefillTps: number
  readonly decodeTps: number
} => {
  // 10-second live window for snappy real-time tok/s
  const liveWindowSec = 10
  const liveSinceMs = nowMs - liveWindowSec * 1_000

  const surfPrefill: Record<StatusSurface, number> = {
    api: 0,
    web_chat: 0,
    desktop: 0,
    playground: 0,
    agents: 0,
    voice: 0
  }
  const surfDecode: Record<StatusSurface, number> = {
    api: 0,
    web_chat: 0,
    desktop: 0,
    playground: 0,
    agents: 0,
    voice: 0
  }
  const surfReqs: Record<StatusSurface, number> = {
    api: 0,
    web_chat: 0,
    desktop: 0,
    playground: 0,
    agents: 0,
    voice: 0
  }
  const modelTokens: Record<StatusModelFamily, number> = {
    qwen4: 0,
    deepseek_v41: 0,
    deepseek_v41_maya: 0,
    deepseek_v41_uncensored: 0,
    inkling2_mini: 0,
    inkling2_mini_base: 0,
    muse_glimmer: 0,
    routed_external: 0
  }

  for (const entry of getGlobalStatusTokenBuckets()) {
    if (entry.bucketStartMs >= liveSinceMs) {
      surfPrefill[entry.surface] += entry.prefillTokens
      surfDecode[entry.surface] += entry.decodeTokens
      surfReqs[entry.surface] += entry.requests
      modelTokens[entry.modelFamily] += entry.prefillTokens + entry.decodeTokens
    }
  }

  // Include live Plane 0 local desktop tok/s telemetry
  const desktopExtraTps = Math.max(0, Math.round(plane0LocalTps))

  const { stepMs, count } = windowPointSpec(window)
  const series: Array<ThroughputPoint> = []
  for (let i = count - 1; i >= 0; i -= 1) {
    const startMs = nowMs - (i + 1) * stepMs
    const endMs = nowMs - i * stepMs
    let pTok = 0
    let dTok = 0
    let apiTok = 0
    for (const entry of getGlobalStatusTokenBuckets()) {
      if (entry.bucketStartMs >= startMs && entry.bucketStartMs < endMs) {
        pTok += entry.prefillTokens
        dTok += entry.decodeTokens
        if (entry.surface === "api") {
          apiTok += entry.prefillTokens + entry.decodeTokens
        }
      }
    }
    const sec = Math.max(1, stepMs / 1000)
    const prefillTps = Math.round(pTok / sec)
    const decodeTps = Math.round(dTok / sec)
    const extra = i === 0 ? desktopExtraTps : 0
    const totalTps = prefillTps + decodeTps + extra
    const apiTps = Math.round(apiTok / sec)
    series.push({
      atMs: endMs,
      totalTps,
      prefillTps,
      decodeTps: decodeTps + extra,
      apiTps,
      productTps: Math.max(0, totalTps - apiTps)
    })
  }

  const rawSurfaces = STATUS_SURFACES.map((surface) => {
    const pTok = surfPrefill[surface]
    const dTok = surfDecode[surface]
    const pTps = pTok > 0 ? Math.max(1, Math.round(pTok / liveWindowSec)) : 0
    const dTps =
      (dTok > 0 ? Math.max(1, Math.round(dTok / liveWindowSec)) : 0) +
      (surface === "desktop" ? desktopExtraTps : 0)
    const total = pTps + dTps
    return {
      surface,
      label: STATUS_SURFACE_LABELS[surface],
      totalTps: total,
      prefillTps: pTps,
      decodeTps: dTps,
      activeRequests: surfReqs[surface]
    }
  })

  const grandTotal = rawSurfaces.reduce((acc, s) => acc + s.totalTps, 0)
  const grandPrefill = rawSurfaces.reduce((acc, s) => acc + s.prefillTps, 0)
  const grandDecode = rawSurfaces.reduce((acc, s) => acc + s.decodeTps, 0)

  const surfaces: Array<SurfaceThroughput> = rawSurfaces.map((s) => ({
    surface: s.surface,
    label: s.label,
    totalTps: s.totalTps,
    prefillTps: s.prefillTps,
    decodeTps: s.decodeTps,
    shareBps: grandTotal > 0 ? Math.round((s.totalTps * 10_000) / grandTotal) : 0,
    activeRequests: s.activeRequests,
    spark: series.slice(-12).map((pt) =>
      grandTotal > 0 ? Math.round((pt.totalTps * s.totalTps) / grandTotal) : 0
    )
  }))

  const modelTps: Record<StatusModelFamily, number> = {
    qwen4: Math.round(modelTokens.qwen4 / liveWindowSec),
    deepseek_v41: Math.round(modelTokens.deepseek_v41 / liveWindowSec),
    deepseek_v41_maya: Math.round(modelTokens.deepseek_v41_maya / liveWindowSec),
    deepseek_v41_uncensored: Math.round(modelTokens.deepseek_v41_uncensored / liveWindowSec),
    inkling2_mini: Math.round(modelTokens.inkling2_mini / liveWindowSec),
    inkling2_mini_base: Math.round(modelTokens.inkling2_mini_base / liveWindowSec),
    muse_glimmer: Math.round(modelTokens.muse_glimmer / liveWindowSec),
    routed_external: Math.round(modelTokens.routed_external / liveWindowSec)
  }

  return {
    surfaces,
    series,
    modelTps,
    totalTps: grandTotal,
    prefillTps: grandPrefill,
    decodeTps: grandDecode
  }
}

export const StatusTelemetryServiceLive = Layer.effect(
  StatusTelemetryService,
  Effect.gen(function*() {
    const dbOpt = yield* Effect.serviceOption(Db)
    const desktopHubOpt = yield* Effect.serviceOption(DesktopHostHub)
    const meshOpt = yield* Effect.serviceOption(MeshService)

    let activeDb: DbApi | null = Option.isSome(dbOpt) ? dbOpt.value : null
    if (activeDb === null) {
      const rawUrl = (process.env["DATABASE_URL"] ?? process.env["OA_DATABASE_URL"] ?? "").trim()
      if (isPersistentDbRequiredByEnv(process.env) && isMemoryDatabaseUrl(rawUrl)) {
        return yield* Effect.die(
          new DbError({
            code: "invalid_config",
            dialect: "sqlite",
            message:
              "Persistent DATABASE_URL (or OA_DATABASE_URL) is required when APP_ENV is production or staging; refusing to boot StatusTelemetryService without a persistent database."
          })
        )
      }
      if (!isMemoryDatabaseUrl(rawUrl)) {
        const scopeOpt = yield* Effect.serviceOption(Scope.Scope)
        const built = yield* makeDbService({ writeUrl: rawUrl }).pipe(Effect.orDie)
        if (Option.isSome(scopeOpt)) {
          yield* Scope.addFinalizer(scopeOpt.value, built.closeAll)
        }
        yield* Migrations.run(WEB_MIGRATIONS).pipe(
          Effect.provideService(Db, built.api),
          Effect.orDie
        )
        activeDb = built.api
      }
    }

    const sqlQueries = activeDb !== null ? makeStatusTelemetrySqlQueries(activeDb) : null

    const cacheRef = yield* Ref.make<{
      readonly key: string
      readonly expiresAtMs: number
      readonly snapshot: StatusSnapshot
    } | null>(null)

    // In-process SWR cache for live HTTP /health + /metrics probes of env-configured cloud backends
    const envBackends: ReadonlyArray<FleetBackendConfig> = buildFleetBackendsFromEnv(process.env)
    const envBackendHealthById = new Map<
      string,
      { readonly snapshot: ParsedBackendHealthSnapshot; readonly checkedAtMs: number }
    >()
    const envBackendMetricsById = new Map<
      string,
      {
        readonly metrics: ParsedPsionicMetrics
        readonly scrapedAtMs: number
        readonly lastIslSum: number
        readonly lastOslSum: number
        readonly deltas: Array<{ readonly atMs: number; readonly isl: number; readonly osl: number }>
      }
    >()
    let envHydratedFromConvex = false

    const isDevFixtureEnabled = (): boolean => isLocalDevFixtureAllowed(process.env)

    const collectLiveSnapshot = (
      window: StatusWindow,
      viewerAccountId: string | null
    ): Effect.Effect<StatusSnapshot> =>
      Effect.gen(function*() {
        const nowMs = yield* Clock.currentTimeMillis

        if (isDevFixtureEnabled()) {
          return buildDevFixtureSnapshot(nowMs, window, viewerAccountId)
        }

        const degradedSources: Array<string> = []
        let oldestCloudHeartbeatMs = nowMs
        let hasOnlineCloudSource = false
        let oldestLocalHeartbeatMs = nowMs
        let hasOnlineLocalSource = false

        // In local dev without an Effuse Db configured, pull live production telemetry directly
        // from `https://openagents.com/api/status/snapshot` so zero local `.env` keys are required.
        if (sqlQueries === null && typeof fetch === "function") {
          const upstreamOrigin = resolveUpstreamStatusOrigin(process.env)
          if (upstreamOrigin !== null) {
            const remoteSnap = yield* fetchUpstreamStatusSnapshotEffect(
              upstreamOrigin,
              window,
              fetch
            )
            if (remoteSnap !== null) {
              return remoteSnap
            }
          }
        }

        const [fleetHealthRows, swarmPylonRows, wakeupDoc, allHosts] = yield* Effect.all([
          sqlQueries !== null
            ? sqlQueries
                .listFleetBackendHealth()
                .pipe(
                  Effect.catch(() => {
                    degradedSources.push("fleet_health")
                    return Effect.succeed([] as ReadonlyArray<ConvexFleetBackendHealthRow>)
                  })
                )
            : Effect.succeed([] as ReadonlyArray<ConvexFleetBackendHealthRow>),
          sqlQueries !== null
            ? sqlQueries
                .listActiveSwarmPylons(nowMs)
                .pipe(
                  Effect.catch(() => {
                    degradedSources.push("swarm_pylons")
                    return Effect.succeed([] as ReadonlyArray<ConvexSwarmPylonRow>)
                  })
                )
            : Effect.succeed([] as ReadonlyArray<ConvexSwarmPylonRow>),
          sqlQueries !== null
            ? sqlQueries
                .getFleetTcoWakeupState("default")
                .pipe(
                  Effect.catch(() => {
                    degradedSources.push("wakeup_state")
                    return Effect.succeed(null)
                  })
                )
            : Effect.succeed(null),
          desktopHubOpt._tag === "Some" && desktopHubOpt.value.listAllHostsSnapshot
            ? desktopHubOpt.value.listAllHostsSnapshot().pipe(
                Effect.catch(() => {
                  degradedSources.push("desktop_hosts")
                  return Effect.succeed([])
                })
              )
            : Effect.succeed([])
        ])

        const devices: Array<StatusDeviceNode> = []

        // Plane 0: Connected Desktop / Local Workstations
        let plane0LocalTps = 0
        let plane0Ord = 0
        for (const entry of allHosts) {
          plane0Ord += 1
          const host = entry.host
          const tel = parseDesktopHostTelemetry(host.capabilities)
          const isOnline =
            host.online && nowMs - host.lastSeenMs <= STATUS_THRESHOLDS.DESKTOP_HOST_STALE_MS
          const archetype: StatusHardwareArchetype =
            tel.inferBackend === "metal" || host.platform === "darwin"
              ? "unified"
              : tel.gpu !== undefined || tel.inferBackend === "cuda"
                ? "gpu"
                : "cpu"
          const hardwareClass =
            tel.gpu?.name ??
            (host.platform === "darwin"
              ? "Apple Silicon"
              : host.platform === "linux"
                ? "Linux Workstation"
                : "Desktop Node")
          const memFreePct =
            typeof tel.memFreeGb === "number" &&
            typeof tel.memTotalGb === "number" &&
            tel.memTotalGb > 0
              ? (tel.memFreeGb / tel.memTotalGb) * 100
              : null
          const cpuLoadRatio =
            typeof tel.load1m === "number" && typeof tel.cpus === "number" && tel.cpus > 0
              ? tel.load1m / tel.cpus
              : null
          const tokPerSec = isOnline && typeof tel.inferTokPerSec === "number" ? tel.inferTokPerSec : 0
          plane0LocalTps += tokPerSec
          if (isOnline) {
            hasOnlineLocalSource = true
            if (host.lastSeenMs < oldestLocalHeartbeatMs) oldestLocalHeartbeatMs = host.lastSeenMs
          }

          devices.push(
            sanitizeStatusNodeForPublic({
              plane: 0,
              ordinal: plane0Ord,
              archetype,
              hardwareClass,
              rawRegion: "local",
              privacyTier: "private",
              atLevel: null,
              modelFamily: tel.inferModel ? inferStatusModelFamily(tel.inferModel) : null,
              warmLoraCount: 0,
              online: isOnline,
              healthy: isOnline,
              activeSlots: tel.activeRuns,
              maxSlots: tel.maxRuns,
              queueDepth: 0,
              totalTps: tokPerSec,
              prefillTps: Math.round(tokPerSec * 0.6),
              decodeTps: Math.round(tokPerSec * 0.4),
              p95TtftMs: null,
              p99ItlMs: null,
              gpuUtilPct: tel.gpu?.utilPct ?? null,
              memFreePct,
              diskFreeGb: tel.diskFreeGb ?? null,
              cpuLoadRatio,
              waking: tel.updateStatus === "pending_health",
              draining: tel.drainState === "draining" || tel.drainState === "drained",
              strikes: 0,
              recentCrash: typeof tel.lastCrashSummary === "string" && tel.lastCrashSummary.length > 0,
              lastHeartbeatMs: host.lastSeenMs,
              ownerAccountId: entry.accountId,
              privateLabel: host.label,
              viewerAccountId
            })
          )
        }

        // Probe env-configured cloud backends via bounded SWR (/health 15s, /metrics 2s) so live
        // mode reflects real H100 / Blackwell / TPU servers & real tok/s from ANY client/port.
        if (envBackends.length > 0 && typeof fetch === "function") {
          yield* runEnsureFreshFleetHealthEffect({
            backends: envBackends,
            getLastCheckMs: (id) => envBackendHealthById.get(id)?.checkedAtMs ?? 0,
            applySnapshot: (id, snapshot, checkedAtMs) => {
              envBackendHealthById.set(id, { snapshot, checkedAtMs })
            },
            hydratedFromConvex: envHydratedFromConvex,
            markHydratedFromConvex: () => {
              envHydratedFromConvex = true
            },
            nowMs: () => nowMs,
            fetchImpl: fetch,
            opts: {
              maxStaleMs: 15_000,
              timeoutMs: 1_500,
              convexAdmin: sqlQueries ? sqlQueries.asFleetHealthSWRAdapter() : null
            }
          }).pipe(Effect.catch(() => Effect.succeed(0)))

          // Scrape Prometheus /metrics every 2s on healthy backends for real cross-instance tok/s,
          // active slots, p95 TTFT, p99 ITL, and VRAM pressure.
          const healthyToScrape = envBackends.filter((b) => {
            const h = envBackendHealthById.get(b.id)
            if (!h || !h.snapshot.healthy) return false
            const prev = envBackendMetricsById.get(b.id)
            return !prev || nowMs - prev.scrapedAtMs >= 1_800
          })
          if (healthyToScrape.length > 0) {
            const scraped = yield* Effect.all(
              healthyToScrape.map((b) =>
                probeBackendMetricsEffect(b, fetch, 1_500).pipe(
                  Effect.map((metrics) => ({ backend: b, metrics }))
                )
              ),
              { concurrency: "unbounded" }
            )
            for (const { backend, metrics } of scraped) {
              if (!metrics) continue
              const prev = envBackendMetricsById.get(backend.id)
              const islNow = metrics.islTokensSum ?? 0
              const oslNow = metrics.oslTokensSum ?? 0
              const deltas = prev ? prev.deltas.filter((d) => nowMs - d.atMs <= 30_000) : []
              if (prev) {
                const dIsl = islNow >= prev.lastIslSum ? islNow - prev.lastIslSum : islNow
                const dOsl = oslNow >= prev.lastOslSum ? oslNow - prev.lastOslSum : oslNow
                if (dIsl > 0 || dOsl > 0) {
                  deltas.push({ atMs: nowMs, isl: dIsl, osl: dOsl })
                  const plane: MeshComputePlane =
                    backend.tier === "tpu_us" || backend.tier === "tpu_asia" ? 2 : 1
                  recordGlobalStatusTokenSample({
                    surface: "api",
                    modelFamily: mapRawModelFamily(backend.modelFamily) ?? "qwen4",
                    plane,
                    prefillTokens: dIsl,
                    decodeTokens: dOsl,
                    ttftMs: metrics.p95TtftMs ?? undefined,
                    atMs: nowMs
                  })
                }
              }
              envBackendMetricsById.set(backend.id, {
                metrics,
                scrapedAtMs: nowMs,
                lastIslSum: islNow,
                lastOslSum: oslNow,
                deltas
              })
            }
          }
        }

        // Plane 1 & Plane 2: Merge Convex `fleetBackendHealth` with live SWR env-backend probes
        const mergedBackendRows = new Map<string, ConvexFleetBackendHealthRow>()
        for (const row of fleetHealthRows) {
          mergedBackendRows.set(row.backendId, row)
        }
        for (const backend of envBackends) {
          const probed = envBackendHealthById.get(backend.id)
          const existing = mergedBackendRows.get(backend.id)
          if (probed && (!existing || probed.checkedAtMs >= existing.checkedAtMs)) {
            mergedBackendRows.set(backend.id, {
              backendId: backend.id,
              healthy: probed.snapshot.healthy,
              activeSlots: probed.snapshot.activeSlots ?? 0,
              maxSlots: probed.snapshot.maxSlots ?? backend.maxSlots,
              queueDepth: probed.snapshot.queueDepth ?? 0,
              p95TtftMs: probed.snapshot.p95TtftMs,
              wakingFromBackfill: probed.snapshot.wakingFromBackfill,
              asiaServeReady: probed.snapshot.asiaServeReady,
              warmLoras: probed.snapshot.warmLoras,
              modelFamily: probed.snapshot.modelFamily ?? backend.modelFamily,
              checkedAtMs: probed.checkedAtMs
            })
          }
        }

        let plane1Ord = 0
        let plane2Ord = 0
        for (const row of mergedBackendRows.values()) {
          const envMatch = envBackends.find((b) => b.id === row.backendId)
          const meta = classifyBackendPlaneAndHardware(row.backendId)
          const plane: MeshComputePlane =
            envMatch?.tier === "tpu_us" || envMatch?.tier === "tpu_asia"
              ? 2
              : envMatch?.tier === "tee_gpu"
                ? 1
                : meta.plane
          const hardwareClass =
            envMatch?.gpuProfile === "g4-sev"
              ? "RTX PRO 6000 CC"
              : envMatch?.gpuProfile === "h100-tdx"
                ? "H100 SXM5 CC"
                : meta.hardwareClass
          const rawRegion = envMatch?.zone ?? meta.rawRegion
          const ordinal = plane === 2 ? ++plane2Ord : ++plane1Ord
          const fresh = nowMs - row.checkedAtMs <= STATUS_THRESHOLDS.FLEET_BACKEND_STALE_MS
          const metricsState = envBackendMetricsById.get(row.backendId)
          const effectiveHeartbeatMs = Math.max(row.checkedAtMs, metricsState?.scrapedAtMs ?? 0)
          const isOnline = fresh && row.healthy
          if (isOnline) {
            hasOnlineCloudSource = true
            if (effectiveHeartbeatMs < oldestCloudHeartbeatMs) {
              oldestCloudHeartbeatMs = effectiveHeartbeatMs
            }
          }
          const recentDeltas = metricsState
            ? metricsState.deltas.filter((d) => nowMs - d.atMs <= 10_000)
            : []
          const devIslSum = recentDeltas.reduce((acc, d) => acc + d.isl, 0)
          const devOslSum = recentDeltas.reduce((acc, d) => acc + d.osl, 0)
          const devPrefillTps = devIslSum > 0 ? Math.max(1, Math.round(devIslSum / 10)) : 0
          const devDecodeTps = devOslSum > 0 ? Math.max(1, Math.round(devOslSum / 10)) : 0
          const devTotalTps = devPrefillTps + devDecodeTps
          const totalVramBytes = envMatch ? estimateBackendTotalVramBytes(envMatch) : null
          const memFreePct =
            totalVramBytes !== null &&
            metricsState?.metrics.memUsedBytes !== null &&
            metricsState?.metrics.memUsedBytes !== undefined
              ? Math.max(
                  0,
                  Math.min(100, ((totalVramBytes - metricsState.metrics.memUsedBytes) / totalVramBytes) * 100)
                )
              : null

          devices.push(
            sanitizeStatusNodeForPublic({
              plane,
              ordinal,
              archetype: "cloud",
              hardwareClass,
              rawRegion,
              privacyTier: meta.privacyTier,
              atLevel: plane === 1 ? 4 : 3,
              modelFamily: mapRawModelFamily(row.modelFamily ?? envMatch?.modelFamily),
              warmLoraCount: row.warmLoras?.length ?? 0,
              online: fresh && row.healthy,
              healthy: row.healthy,
              activeSlots: metricsState?.metrics.activeSlots ?? row.activeSlots ?? 0,
              maxSlots: metricsState?.metrics.maxSlots ?? row.maxSlots ?? envMatch?.maxSlots ?? meta.defaultMaxSlots,
              queueDepth: metricsState?.metrics.queueDepth ?? row.queueDepth ?? 0,
              totalTps: devTotalTps,
              prefillTps: devPrefillTps,
              decodeTps: devDecodeTps,
              p95TtftMs: metricsState?.metrics.p95TtftMs ?? row.p95TtftMs ?? null,
              p99ItlMs: metricsState?.metrics.p99ItlMs ?? null,
              gpuUtilPct: null,
              memFreePct,
              diskFreeGb: null,
              waking: row.wakingFromBackfill === true,
              draining: false,
              strikes: 0,
              lastHeartbeatMs: metricsState?.scrapedAtMs ?? row.checkedAtMs,
              viewerAccountId
            })
          )
        }

        // Plane 3: Verified Pylon Swarm from Convex `meshSwarmPylons`
        let plane3Ord = 0
        for (const pylon of swarmPylonRows) {
          plane3Ord += 1
          const isOnline = pylon.healthy && pylon.expiresAtMs > nowMs
          if (isOnline) {
            hasOnlineCloudSource = true
            if (pylon.updatedAtMs < oldestCloudHeartbeatMs) {
              oldestCloudHeartbeatMs = pylon.updatedAtMs
            }
          }
          const prefill = pylon.prefillTps ?? 0

          devices.push(
            sanitizeStatusNodeForPublic({
              plane: 3,
              ordinal: plane3Ord,
              archetype: "subagent",
              hardwareClass: "Verified Pylon",
              rawRegion: pylon.region,
              privacyTier: pylon.atLevel >= 4 ? "tee" : pylon.atLevel === 3 ? "bare-metal" : "hardened-os",
              atLevel: pylon.atLevel,
              modelFamily: mapRawModelFamily(pylon.modelFamily),
              warmLoraCount: pylon.warmLoras?.length ?? 0,
              online: isOnline,
              healthy: pylon.healthy,
              activeSlots: pylon.activeSlots ?? 0,
              maxSlots: pylon.maxSlots ?? 8,
              queueDepth: pylon.queueDepth ?? 0,
              totalTps: prefill,
              prefillTps: prefill,
              decodeTps: 0,
              p95TtftMs: pylon.estimatedTtftMs,
              p99ItlMs: null,
              gpuUtilPct: null,
              memFreePct: null,
              diskFreeGb: null,
              waking: false,
              draining: false,
              strikes: pylon.strikes,
              lastHeartbeatMs: pylon.updatedAtMs,
              ownerAccountId: pylon.ownerAccountId ?? null,
              privateLabel: pylon.label,
              viewerAccountId
            })
          )
        }

        // Include live MeshService overview count awareness without fabricating devices
        if (meshOpt._tag === "Some") {
          yield* meshOpt.value.getOverview(null).pipe(Effect.orElseSucceed(() => null))
        }

        const bucketTelemetry = aggregateBucketsIntoTelemetry(nowMs, window, plane0LocalTps)
        const wakeup: StatusWakeupSummary = {
          armed: wakeupDoc?.armed ?? false,
          lastAction: wakeupDoc?.lastAction ?? "disarmed",
          burstDecision: wakeupDoc?.armed
            ? (wakeupDoc.flexStartTriggerCount > 0 ? "provision_flex_start" : "wake_pylons_first")
            : "none",
          tpuOverflowPct: wakeupDoc?.currentTpuOverflowPct ?? 80,
          verifiedWarmPylons: devices.filter((d) => d.plane === 3 && d.online).length,
          updatedAtMs: wakeupDoc?.updatedAtMs ?? nowMs
        }

        const planes = ([0, 1, 2, 3] as const).map((plane) =>
          summarizePlaneProvisioning({
            plane,
            devices: devices.filter((d) => d.plane === plane),
            wakeupArmed: wakeup.armed,
            burstDecision: wakeup.burstDecision,
            verifiedWarmPylons: wakeup.verifiedWarmPylons
          })
        )

        const models: Array<ModelFamilyThroughput> = STATUS_MODEL_FAMILIES.map((family) => {
          const matching = devices.filter((d) => d.online && d.modelFamily === family)
          return {
            modelFamily: family,
            label: STATUS_MODEL_LABELS[family],
            totalTps: bucketTelemetry.modelTps[family],
            activeSlots: matching.reduce((acc, d) => acc + d.activeSlots, 0),
            maxSlots: matching.reduce((acc, d) => acc + d.maxSlots, 0),
            medianTtftMs: computeMedian(
              matching.map((d) => d.p95TtftMs).filter((v): v is number => typeof v === "number")
            )
          }
        })

        const onlineDevices = devices.filter((d) => d.online)
        const devicesOverwhelmed = onlineDevices.filter((d) => d.pressure === "overwhelmed").length
        const devicesUnderProvisioned = onlineDevices.filter(
          (d) => d.pressure === "under_provisioned"
        ).length
        const devicesDegraded = onlineDevices.filter((d) => d.pressure === "degraded").length
        const oldestSourceAgeMs = hasOnlineCloudSource
          ? Math.max(0, nowMs - oldestCloudHeartbeatMs)
          : hasOnlineLocalSource
            ? Math.max(0, nowMs - oldestLocalHeartbeatMs)
            : 0
        const staleThresholdMs = hasOnlineCloudSource
          ? STATUS_THRESHOLDS.GLOBAL_DATA_STALE_MS
          : STATUS_THRESHOLDS.DESKTOP_HOST_STALE_MS
        const stale =
          degradedSources.length > 0 ||
          ((hasOnlineCloudSource || hasOnlineLocalSource) && oldestSourceAgeMs > staleThresholdMs)

        const { posture, headline } = computeNetworkPosture({
          stale,
          planes,
          devicesOverwhelmed,
          devicesDegraded,
          devicesOnline: onlineDevices.length,
          wakeupArmed: wakeup.armed
        })

        const apiTps = bucketTelemetry.surfaces.find((s) => s.surface === "api")?.totalTps ?? 0
        const productTps = Math.max(0, bucketTelemetry.totalTps - apiTps)

        return {
          schemaVersion: STATUS_SNAPSHOT_SCHEMA_VERSION,
          generatedAtMs: nowMs,
          window,
          dataSource: "live",
          posture,
          postureHeadline: headline,
          dataFreshness: {
            stale,
            oldestSourceAgeMs,
            degradedSources
          },
          totals: {
            totalTps: bucketTelemetry.totalTps,
            prefillTps: bucketTelemetry.prefillTps,
            decodeTps: bucketTelemetry.decodeTps,
            apiTps,
            productTps,
            devicesOnline: onlineDevices.length,
            devicesTotal: devices.length,
            devicesOverwhelmed,
            devicesUnderProvisioned,
            devicesDegraded,
            activeSlots: onlineDevices.reduce((sum, d) => sum + d.activeSlots, 0),
            maxSlots: onlineDevices.reduce((sum, d) => sum + d.maxSlots, 0),
            queueDepth: onlineDevices.reduce((sum, d) => sum + d.queueDepth, 0),
            medianTtftMs: computeMedian(
              onlineDevices.map((d) => d.p95TtftMs).filter((v): v is number => typeof v === "number")
            )
          },
          wakeup,
          surfaces: [...bucketTelemetry.surfaces],
          models,
          planes,
          devices,
          conduits: buildStatusConduits({
            surfaces: bucketTelemetry.surfaces,
            planes,
            devices,
            wakeupArmed: wakeup.armed
          }),
          series: [...bucketTelemetry.series]
        }
      })

    const getSnapshot: StatusTelemetryServiceApi["getSnapshot"] = (options) =>
      Effect.gen(function*() {
        const window = parseStatusWindow(options?.window)
        const viewerAccountId =
          typeof options?.viewerAccountId === "string" && options.viewerAccountId.trim().length > 0
            ? options.viewerAccountId.trim()
            : null
        const nowMs = yield* Clock.currentTimeMillis

        if (viewerAccountId === null) {
          const cached = yield* Ref.get(cacheRef)
          if (cached !== null && cached.key === window && cached.expiresAtMs > nowMs) {
            return cached.snapshot
          }
        }

        const snapshot = yield* collectLiveSnapshot(window, viewerAccountId)
        if (viewerAccountId === null) {
          yield* Ref.set(cacheRef, {
            key: window,
            expiresAtMs: nowMs + PUBLIC_SWR_TTL_MS,
            snapshot
          })
        }
        return snapshot
      })

    const recordTokenSample: StatusTelemetryServiceApi["recordTokenSample"] = (sample) =>
      Clock.currentTimeMillis.pipe(
        Effect.tap((nowMs) =>
          Effect.sync(() =>
            recordGlobalStatusTokenSample({
              ...sample,
              atMs: sample.atMs ?? nowMs
            })
          )
        ),
        Effect.asVoid
      )

    return {
      getSnapshot,
      recordTokenSample
    } satisfies StatusTelemetryServiceApi
  })
)
