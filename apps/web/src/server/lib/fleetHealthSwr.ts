/**
 * Bounded Serverless SWR Health Refresh & Convex `fleetBackendHealth` Persistence
 * (`OO-01` / `OO-22` — `maxStaleMs: 15_000`, `timeoutMs: 1_500`).
 */
import { Duration, Effect } from "effect"
import {
  parseFleetModelFamily,
  parsePsionicHealthPayload,
  type FleetBackendConfig,
  type ParsedBackendHealthSnapshot
} from "./inferenceUpstreamDispatch.ts"

export const DEFAULT_FLEET_HEALTH_MAX_STALE_MS = 15_000
export const DEFAULT_FLEET_HEALTH_TIMEOUT_MS = 1_500

export interface FleetHealthConvexClient {
  readonly query: <A = unknown>(
    name: string,
    args: Record<string, unknown>
  ) => Effect.Effect<A, unknown>
  readonly mutation: <A = unknown>(
    name: string,
    args: Record<string, unknown>
  ) => Effect.Effect<A, unknown>
}

export interface EnsureFreshFleetHealthOptions {
  readonly maxStaleMs?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly force?: boolean | undefined
  readonly convexAdmin?: FleetHealthConvexClient | null | undefined
}

interface ConvexFleetBackendHealthDoc {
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
  readonly supportsCompletions?: boolean | undefined
  readonly supportsVision?: boolean | undefined
  readonly supportsDynamicLora?: boolean | undefined
  readonly checkedAtMs: number
}

const docToHealthSnapshot = (doc: ConvexFleetBackendHealthDoc): ParsedBackendHealthSnapshot => {
  const modelFamily = parseFleetModelFamily(doc.modelFamily)
  return {
    healthy: Boolean(doc.healthy),
    ...(typeof doc.activeSlots === "number" ? { activeSlots: doc.activeSlots } : {}),
    ...(typeof doc.maxSlots === "number" ? { maxSlots: doc.maxSlots } : {}),
    ...(typeof doc.queueDepth === "number" ? { queueDepth: doc.queueDepth } : {}),
    ...(typeof doc.p95TtftMs === "number" ? { p95TtftMs: doc.p95TtftMs } : {}),
    ...(typeof doc.wakingFromBackfill === "boolean"
      ? { wakingFromBackfill: doc.wakingFromBackfill }
      : {}),
    ...(typeof doc.asiaServeReady === "boolean" ? { asiaServeReady: doc.asiaServeReady } : {}),
    ...(Array.isArray(doc.warmLoras) ? { warmLoras: doc.warmLoras } : {}),
    ...(modelFamily !== undefined ? { modelFamily } : {}),
    ...(typeof doc.supportsCompletions === "boolean"
      ? { supportsCompletions: doc.supportsCompletions }
      : {}),
    ...(typeof doc.supportsVision === "boolean" ? { supportsVision: doc.supportsVision } : {}),
    ...(typeof doc.supportsDynamicLora === "boolean"
      ? { supportsDynamicLora: doc.supportsDynamicLora }
      : {})
  }
}

const probeSingleBackendEffect = (
  backend: FleetBackendConfig,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Effect.Effect<ParsedBackendHealthSnapshot> =>
  Effect.suspend(() => {
    const controller = new AbortController()
    const headers: Record<string, string> =
      backend.token.length > 0 ? { authorization: `Bearer ${backend.token}` } : {}
    return Effect.tryPromise({
      try: async () => {
        const res = await fetchImpl(backend.healthUrl, {
          method: "GET",
          headers,
          signal: controller.signal
        })
        const body = await res.text()
        return parsePsionicHealthPayload(res.status, body)
      },
      catch: () => "probe_failed" as const
    }).pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.ensuring(Effect.sync(() => controller.abort())),
      Effect.map((opt) => (opt._tag === "Some" ? opt.value : { healthy: false })),
      Effect.orElseSucceed((): ParsedBackendHealthSnapshot => ({ healthy: false }))
    )
  })

export const runEnsureFreshFleetHealthEffect = (input: {
  readonly backends: ReadonlyArray<FleetBackendConfig>
  readonly getLastCheckMs: (backendId: string) => number
  readonly applySnapshot: (
    backendId: string,
    snapshot: ParsedBackendHealthSnapshot,
    checkedAtMs: number
  ) => void
  readonly hydratedFromConvex: boolean
  readonly markHydratedFromConvex: () => void
  readonly nowMs: () => number
  readonly fetchImpl: typeof fetch
  readonly opts?: EnsureFreshFleetHealthOptions | undefined
}): Effect.Effect<number> =>
  Effect.gen(function*() {
    if (input.backends.length === 0) return 0
    const maxStaleMs = Math.max(
      250,
      Math.trunc(input.opts?.maxStaleMs ?? DEFAULT_FLEET_HEALTH_MAX_STALE_MS)
    )
    const timeoutMs = Math.max(
      100,
      Math.min(10_000, Math.trunc(input.opts?.timeoutMs ?? DEFAULT_FLEET_HEALTH_TIMEOUT_MS))
    )
    const force = input.opts?.force === true
    const convexAdmin = input.opts?.convexAdmin ?? null
    const now = input.nowMs()

    const hasStaleBeforeHydrate =
      force || input.backends.some((b) => now - input.getLastCheckMs(b.id) > maxStaleMs)

    // Hydrate from Convex on cold start or when local state is stale so serverless instances share SWR state.
    if (convexAdmin !== null && (!input.hydratedFromConvex || hasStaleBeforeHydrate) && !force) {
      input.markHydratedFromConvex()
      const sinceMs = Math.max(0, now - maxStaleMs)
      const persisted = yield* convexAdmin
        .query<ReadonlyArray<ConvexFleetBackendHealthDoc>>("mesh:listFleetBackendHealthInternal", {
          sinceMs
        })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ConvexFleetBackendHealthDoc>))
      for (const doc of persisted) {
        if (typeof doc.backendId === "string" && typeof doc.checkedAtMs === "number") {
          if (doc.checkedAtMs > input.getLastCheckMs(doc.backendId)) {
            input.applySnapshot(doc.backendId, docToHealthSnapshot(doc), doc.checkedAtMs)
          }
        }
      }
    }

    const nowAfterHydrate = input.nowMs()
    const staleBackends = input.backends.filter(
      (b) => force || nowAfterHydrate - input.getLastCheckMs(b.id) > maxStaleMs
    )
    if (staleBackends.length === 0) return 0

    const results = yield* Effect.all(
      staleBackends.map((b) =>
        probeSingleBackendEffect(b, input.fetchImpl, timeoutMs).pipe(
          Effect.map((snapshot) => ({ backendId: b.id, snapshot }))
        )
      ),
      { concurrency: "unbounded" }
    )

    const checkedAtMs = input.nowMs()
    for (const item of results) {
      input.applySnapshot(item.backendId, item.snapshot, checkedAtMs)
    }

    if (convexAdmin !== null && results.length > 0) {
      yield* convexAdmin
        .mutation("mesh:upsertFleetBackendHealthBatchInternal", {
          items: results.map(({ backendId, snapshot }) => ({
            backendId,
            healthy: snapshot.healthy,
            ...(snapshot.activeSlots !== undefined ? { activeSlots: snapshot.activeSlots } : {}),
            ...(snapshot.maxSlots !== undefined ? { maxSlots: snapshot.maxSlots } : {}),
            ...(snapshot.queueDepth !== undefined ? { queueDepth: snapshot.queueDepth } : {}),
            ...(snapshot.p95TtftMs !== undefined ? { p95TtftMs: snapshot.p95TtftMs } : {}),
            ...(snapshot.wakingFromBackfill !== undefined
              ? { wakingFromBackfill: snapshot.wakingFromBackfill }
              : {}),
            ...(snapshot.asiaServeReady !== undefined
              ? { asiaServeReady: snapshot.asiaServeReady }
              : {}),
            ...(snapshot.warmLoras !== undefined
              ? { warmLoras: [...snapshot.warmLoras] }
              : {}),
            ...(snapshot.modelFamily !== undefined ? { modelFamily: snapshot.modelFamily } : {}),
            ...(snapshot.supportsCompletions !== undefined
              ? { supportsCompletions: snapshot.supportsCompletions }
              : {}),
            ...(snapshot.supportsVision !== undefined
              ? { supportsVision: snapshot.supportsVision }
              : {}),
            ...(snapshot.supportsDynamicLora !== undefined
              ? { supportsDynamicLora: snapshot.supportsDynamicLora }
              : {}),
            checkedAtMs
          }))
        })
        .pipe(Effect.ignore)
    }

    return results.length
  })
