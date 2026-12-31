/**
 * Bounded Serverless SWR Health Refresh & Effuse `fleet_backend_health` Persistence
 * (`OO-01` / `OO-22` / `#15133` — `maxStaleMs: 15_000`, `timeoutMs: 1_500`).
 */
import { Db, type DbApi } from "@openagentsinc/server-core/server"
import { Duration, Effect, Option } from "effect"
import {
  listFleetBackendHealthSql,
  upsertFleetBackendHealthBatchSql
} from "../domains/d4-d6-fleet-gateway-explorer/index.ts"
import {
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
  readonly db?: DbApi | null | undefined
  /** @deprecated Use `db` (`fleet_backend_health` SQL table — `#15133`). */
  readonly convexAdmin?: FleetHealthConvexClient | null | undefined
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
  Effect.gen(function* () {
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
    const ctxDbOpt = yield* Effect.serviceOption(Db)
    const db = input.opts?.db ?? Option.getOrNull(ctxDbOpt)
    const now = input.nowMs()

    const hasStaleBeforeHydrate =
      force || input.backends.some((b) => now - input.getLastCheckMs(b.id) > maxStaleMs)

    if (db !== null && (!input.hydratedFromConvex || hasStaleBeforeHydrate) && !force) {
      input.markHydratedFromConvex()
      const sinceMs = Math.max(0, now - maxStaleMs)
      const persisted = yield* listFleetBackendHealthSql(db, sinceMs)
      for (const row of persisted) {
        if (row.checkedAtMs > input.getLastCheckMs(row.backendId)) {
          input.applySnapshot(row.backendId, row.snapshot, row.checkedAtMs)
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

    if (db !== null && results.length > 0) {
      yield* upsertFleetBackendHealthBatchSql(
        db,
        results.map(({ backendId, snapshot }) => ({
          backendId,
          snapshot,
          checkedAtMs
        }))
      )
    }

    return results.length
  })
