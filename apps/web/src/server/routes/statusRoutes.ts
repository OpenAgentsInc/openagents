/**
 * Public `/api/status/*` HTTP & SSE Telemetry Routes (`openagents#14690`).
 *
 * Security & policy invariants:
 *   - Explicit static `authScope: "public"` in `routeAuth.ts`.
 *   - Public projection strips all PII, raw hostnames, IPs, endpoints, account IDs, and COGS.
 *   - Authenticated visitors optionally receive `ownedByViewer` overlay for their own Plane 0 hosts
 *     with `Cache-Control: private, no-store`.
 *   - SSE stream emits coalesced snapshots every 2s with a hard 150-frame (5m) serverless cap
 *     and clean client `retry: 3000` reconnect.
 */
import { Duration, Effect, Option, Schedule, Stream } from "effect"
import { HttpRouter, HttpServerResponse, type HttpServerRequest } from "effect/http"
import { parseStatusWindow } from "@openagentsinc/shared/status.ts"
import { normalizeUsageTimeZone, type NetworkUsageSummary } from "@openagentsinc/shared/usage.ts"
import { Auth } from "../Auth.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import { jsonResponse } from "../http/apiRouteHelpers.ts"
import { StatusTelemetryService } from "../StatusTelemetryService.ts"
import {
  declareRoute,
  STATUS_ROUTE_AUTH_SPECS,
  STATUS_ROUTE_SPECS
} from "./routeAuth.ts"

export { STATUS_ROUTE_SPECS }

const PUBLIC_SNAPSHOT_HEADERS = {
  "cache-control": "public, max-age=2, stale-while-revalidate=8"
} as const

const PRIVATE_SNAPSHOT_HEADERS = {
  "cache-control": "private, no-store",
  vary: "Cookie"
} as const

const SSE_MAX_EVENTS = 150 // 5 minutes at 2s cadence
const encoder = new TextEncoder()

const readQueryWindow = (req: HttpServerRequest.HttpServerRequest): string | undefined => {
  try {
    const parsed = new URL(req.url, "http://localhost")
    return parsed.searchParams.get("window") ?? undefined
  } catch {
    return undefined
  }
}

export const StatusRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const statusService = yield* StatusTelemetryService
    const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
    const cachedNetworkUsageByTz = new Map<
      string,
      { readonly atMs: number; readonly payload: NetworkUsageSummary }
    >()
    const USAGE_CACHE_TTL_MS = 15_000

    const resolveOptionalAccountId = (req: HttpServerRequest.HttpServerRequest) =>
      auth
        .resolveHeaders(
          req.headers as Readonly<Record<string, string | undefined>>,
          req.method,
          req.url
        )
        .pipe(
          Effect.map((principal) =>
            principal.authMethod === "dev_local" ? null : principal.accountId
          ),
          Effect.orElseSucceed(() => null)
        )

    return [
      declareRoute(STATUS_ROUTE_AUTH_SPECS.snapshot, (req) =>
        Effect.gen(function*() {
          const viewerAccountId = yield* resolveOptionalAccountId(req)
          const window = parseStatusWindow(readQueryWindow(req))
          const snapshot = yield* statusService.getSnapshot({
            window,
            viewerAccountId
          })
          return yield* jsonResponse(
            snapshot,
            200,
            viewerAccountId !== null ? PRIVATE_SNAPSHOT_HEADERS : PUBLIC_SNAPSHOT_HEADERS
          )
        })
      ),

      declareRoute(STATUS_ROUTE_AUTH_SPECS.stream, (req) =>
        Effect.gen(function*() {
          const viewerAccountId = yield* resolveOptionalAccountId(req)
          const window = parseStatusWindow(readQueryWindow(req))

          const loadSnapshot = statusService.getSnapshot({ window, viewerAccountId })
          const snapshotStream = Stream.concat(
            Stream.fromEffect(loadSnapshot),
            Stream.fromSchedule(Schedule.spaced(Duration.seconds(2))).pipe(
              Stream.mapEffect(() => loadSnapshot)
            )
          ).pipe(
            Stream.take(SSE_MAX_EVENTS),
            Stream.map((snapshot) =>
              encoder.encode(`retry: 3000\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`)
            )
          )

          return HttpServerResponse.stream(snapshotStream, {
            status: 200,
            contentType: "text/event-stream; charset=utf-8",
            headers: {
              "cache-control": "no-cache, no-transform",
              "x-accel-buffering": "no",
              ...(viewerAccountId !== null ? { vary: "Cookie" } : {})
            }
          })
        })
      ),

      declareRoute(STATUS_ROUTE_AUTH_SPECS.usage, (req) =>
        Effect.gen(function*() {
          const nowMs = Date.now()
          let rawTz = ""
          try {
            const parsed = new URL(req.url, "http://localhost")
            rawTz = (parsed.searchParams.get("tz") ?? parsed.searchParams.get("timeZone") ?? "").trim()
          } catch {
            rawTz = ""
          }
          const timeZone = normalizeUsageTimeZone(rawTz)
          const cached = cachedNetworkUsageByTz.get(timeZone)
          if (cached !== undefined && nowMs - cached.atMs < USAGE_CACHE_TTL_MS) {
            return yield* jsonResponse(cached.payload, 200, {
              "cache-control": "public, max-age=10, stale-while-revalidate=30"
            })
          }
          const agg =
            Option.isSome(creditLedgerOpt) && creditLedgerOpt.value.getNetworkUsageSummary
              ? yield* creditLedgerOpt.value.getNetworkUsageSummary(nowMs, timeZone)
              : null
          const payload: NetworkUsageSummary = {
            updatedAtMs: nowMs,
            activeAccounts: agg?.activeAccounts ?? 0,
            todayTokens: agg?.todayTokens ?? 0,
            todayInputTokens: agg?.todayInputTokens ?? 0,
            todayOutputTokens: agg?.todayOutputTokens ?? 0,
            todayCachedTokens: agg?.todayCachedTokens ?? 0,
            todayReasoningTokens: agg?.todayReasoningTokens ?? 0,
            todayUsdMicros: agg?.todayUsdMicros ?? 0,
            monthUsdMicros: agg?.monthUsdMicros ?? 0,
            lifetimeTokens: agg?.lifetimeTokens ?? agg?.todayTokens ?? 0,
            lifetimeInputTokens: agg?.lifetimeInputTokens ?? agg?.todayInputTokens ?? 0,
            lifetimeOutputTokens: agg?.lifetimeOutputTokens ?? agg?.todayOutputTokens ?? 0,
            lifetimeCachedTokens: agg?.lifetimeCachedTokens ?? agg?.todayCachedTokens ?? 0,
            lifetimeReasoningTokens:
              agg?.lifetimeReasoningTokens ?? agg?.todayReasoningTokens ?? 0,
            lifetimeRequests: agg?.lifetimeRequests ?? 0,
            lifetimeUsdMicros: agg?.lifetimeUsdMicros ?? agg?.monthUsdMicros ?? 0,
            hourlySeries: [...(agg?.hourlySeries ?? [])],
            dailySeries: [...(agg?.dailySeries ?? [])]
          }
          cachedNetworkUsageByTz.set(timeZone, { atMs: nowMs, payload })
          return yield* jsonResponse(payload, 200, {
            "cache-control": "public, max-age=10, stale-while-revalidate=30"
          })
        })
      )
    ]
  })
)
