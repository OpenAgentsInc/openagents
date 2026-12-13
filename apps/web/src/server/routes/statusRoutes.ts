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
import { Duration, Effect, Schedule, Stream } from "effect"
import { HttpRouter, HttpServerResponse, type HttpServerRequest } from "effect/http"
import { parseStatusWindow } from "@openagentsinc/shared/status.ts"
import { Auth } from "../Auth.ts"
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
      )
    ]
  })
)
