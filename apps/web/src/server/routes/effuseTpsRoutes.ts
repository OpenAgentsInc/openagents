/**
 * Separate Effuse Tokens/sec Observatory Routes (`/effuse/tps/*` & `/api/effuse/tps/*`).
 *
 * Mounted independently of `/status`, `/stats`, and `/settings/usage` so the Effuse port
 * of all tokens-per-second and usage dashboards can be exercised live before deciding to
 * cut over the main site.
 *
 * Security & policy invariants:
 *   - Explicit static `authScope: "public"` in `routeAuth.ts`.
 *   - Public projection strips all PII, raw hostnames, IPs, endpoints, account IDs, and COGS.
 *   - Authenticated visitors optionally receive account-scoped usage breakdown and `ownedByViewer`
 *     overlays on Plane 0 hosts.
 *   - SSE stream emits coalesced snapshots every 2s with a hard 150-frame (5m) serverless cap.
 */
import { Duration, Effect, Option, Schedule, Stream } from "effect"
import { HttpRouter, HttpServerResponse, type HttpServerRequest } from "effect/http"
import { parseStatusWindow } from "@openagentsinc/shared/status.ts"
import type { NetworkUsageSummary } from "@openagentsinc/shared/usage.ts"
import { Auth } from "../Auth.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import { StatusTelemetryService } from "../StatusTelemetryService.ts"
import { createEffuseTpsApp } from "../effuseTps/effuseTpsApp.ts"
import {
  emptyEffuseTpsNetworkUsage,
  type EffuseTpsAccountUsage,
  type EffuseTpsDataSource
} from "../effuseTps/effuseTpsTypes.ts"
import {
  declareRoute,
  EFFUSE_TPS_ROUTE_AUTH_SPECS,
  EFFUSE_TPS_ROUTE_SPECS
} from "./routeAuth.ts"

export { EFFUSE_TPS_ROUTE_SPECS }

const SSE_MAX_EVENTS = 150
const encoder = new TextEncoder()

const readQueryWindow = (req: HttpServerRequest.HttpServerRequest): string | undefined => {
  try {
    const parsed = new URL(req.url, "http://localhost")
    return parsed.searchParams.get("window") ?? undefined
  } catch {
    return undefined
  }
}

const toWebRequest = (req: HttpServerRequest.HttpServerRequest): Request => {
  const host = String(req.headers["host"] ?? "localhost")
  const targetUrl = req.url.startsWith("http://") || req.url.startsWith("https://")
    ? req.url
    : `http://${host}${req.url.startsWith("/") ? req.url : `/${req.url}`}`
  const headers = new Headers()
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === "string") {
      headers.set(k, v)
    }
  }
  return new Request(targetUrl, {
    method: req.method,
    headers
  })
}

const fromWebResponse = (webRes: Response) =>
  Effect.gen(function* () {
    const body = yield* Effect.promise(() => webRes.text())
    const headers: Record<string, string> = {}
    webRes.headers.forEach((value, key) => {
      headers[key] = value
    })
    return HttpServerResponse.text(body, {
      status: webRes.status,
      headers
    })
  })

export const EffuseTpsRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const auth = yield* Auth
    const statusService = yield* StatusTelemetryService
    const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)

    const resolveOptionalAccountId = (
      headers: Readonly<Record<string, string | undefined>>,
      method: string,
      url: string
    ) =>
      auth.resolveHeaders(headers, method, url).pipe(
        Effect.map((principal) =>
          principal.authMethod === "dev_local" ? null : principal.accountId
        ),
        Effect.orElseSucceed(() => null)
      )

    const dataSource: EffuseTpsDataSource = {
      getSnapshot: ({ window, viewerAccountId }) =>
        statusService.getSnapshot({ window, viewerAccountId }),
      getNetworkUsage: (nowMs, timeZone) =>
        Effect.gen(function* () {
          if (Option.isNone(creditLedgerOpt) || !creditLedgerOpt.value.getNetworkUsageSummary) {
            return emptyEffuseTpsNetworkUsage(nowMs)
          }
          const agg = yield* creditLedgerOpt.value
            .getNetworkUsageSummary(nowMs, timeZone)
            .pipe(Effect.orElseSucceed(() => null))
          if (!agg) return emptyEffuseTpsNetworkUsage(nowMs)
          const payload: NetworkUsageSummary = {
            updatedAtMs: nowMs,
            activeAccounts: agg.activeAccounts ?? 0,
            todayTokens: agg.todayTokens ?? 0,
            todayInputTokens: agg.todayInputTokens ?? 0,
            todayOutputTokens: agg.todayOutputTokens ?? 0,
            todayCachedTokens: agg.todayCachedTokens ?? 0,
            todayReasoningTokens: agg.todayReasoningTokens ?? 0,
            todayUsdMicros: agg.todayUsdMicros ?? 0,
            monthUsdMicros: agg.monthUsdMicros ?? 0,
            lifetimeTokens: agg.lifetimeTokens ?? agg.todayTokens ?? 0,
            lifetimeInputTokens: agg.lifetimeInputTokens ?? agg.todayInputTokens ?? 0,
            lifetimeOutputTokens: agg.lifetimeOutputTokens ?? agg.todayOutputTokens ?? 0,
            lifetimeCachedTokens: agg.lifetimeCachedTokens ?? agg.todayCachedTokens ?? 0,
            lifetimeReasoningTokens: agg.lifetimeReasoningTokens ?? agg.todayReasoningTokens ?? 0,
            lifetimeRequests: agg.lifetimeRequests ?? 0,
            lifetimeUsdMicros: agg.lifetimeUsdMicros ?? agg.monthUsdMicros ?? 0,
            hourlySeries: [...(agg.hourlySeries ?? [])],
            dailySeries: [...(agg.dailySeries ?? [])]
          }
          return payload
        }),
      getAccountUsage: (accountId, nowMs, timeZone) =>
        Effect.gen(function* () {
          if (Option.isNone(creditLedgerOpt) || !creditLedgerOpt.value.getUsageSummary) {
            return null
          }
          const agg = yield* creditLedgerOpt.value
            .getUsageSummary(accountId, nowMs, timeZone)
            .pipe(Effect.orElseSucceed(() => null))
          if (!agg) return null
          const rawByModel = (
            agg as unknown as { readonly byModel?: EffuseTpsAccountUsage["byModel"] | undefined }
          ).byModel
          const mapped: EffuseTpsAccountUsage = {
            updatedAtMs: nowMs,
            todayTokens: agg.todayTokens ?? 0,
            todayInputTokens: agg.todayInputTokens ?? 0,
            todayOutputTokens: agg.todayOutputTokens ?? 0,
            todayCachedTokens: agg.todayCachedTokens ?? 0,
            todayReasoningTokens: agg.todayReasoningTokens ?? 0,
            todayUsdMicros: agg.todayUsdMicros ?? 0,
            monthUsdMicros: agg.monthUsdMicros ?? 0,
            lifetimeTokens: agg.lifetimeTokens ?? agg.todayTokens ?? 0,
            lifetimeInputTokens: agg.lifetimeInputTokens ?? agg.todayInputTokens ?? 0,
            lifetimeOutputTokens: agg.lifetimeOutputTokens ?? agg.todayOutputTokens ?? 0,
            lifetimeCachedTokens: agg.lifetimeCachedTokens ?? agg.todayCachedTokens ?? 0,
            lifetimeReasoningTokens: agg.lifetimeReasoningTokens ?? agg.todayReasoningTokens ?? 0,
            lifetimeRequests: agg.lifetimeRequests ?? 0,
            lifetimeUsdMicros: agg.lifetimeUsdMicros ?? agg.monthUsdMicros ?? 0,
            hourlySeries: [...(agg.hourlySeries ?? [])],
            dailySeries: [...(agg.dailySeries ?? [])],
            byModel: [...(rawByModel ?? [])]
          }
          return mapped
        })
    }

    const effuseApp = createEffuseTpsApp({
      dataSource,
      resolveViewerAccountId: (ctx) => {
        const hdrs: Record<string, string | undefined> = {}
        ctx.request.headers.forEach((value, key) => {
          hdrs[key.toLowerCase()] = value
        })
        return resolveOptionalAccountId(hdrs, ctx.request.method, ctx.request.url)
      }
    })

    const delegateToEffuse = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const webReq = toWebRequest(req)
        const webRes = yield* effuseApp.handleEffect(webReq)
        return yield* fromWebResponse(webRes)
      })

    return [
      declareRoute(EFFUSE_TPS_ROUTE_AUTH_SPECS.overview, delegateToEffuse),
      declareRoute(EFFUSE_TPS_ROUTE_AUTH_SPECS.devices, delegateToEffuse),
      declareRoute(EFFUSE_TPS_ROUTE_AUTH_SPECS.usagePage, delegateToEffuse),
      declareRoute(EFFUSE_TPS_ROUTE_AUTH_SPECS.fleetPage, delegateToEffuse),
      declareRoute(EFFUSE_TPS_ROUTE_AUTH_SPECS.snapshot, delegateToEffuse),
      declareRoute(EFFUSE_TPS_ROUTE_AUTH_SPECS.usageApi, delegateToEffuse),
      declareRoute(EFFUSE_TPS_ROUTE_AUTH_SPECS.usageCsv, delegateToEffuse),
      declareRoute(EFFUSE_TPS_ROUTE_AUTH_SPECS.fleetApi, delegateToEffuse),
      declareRoute(EFFUSE_TPS_ROUTE_AUTH_SPECS.stream, (req) =>
        Effect.gen(function* () {
          const viewerAccountId = yield* resolveOptionalAccountId(
            req.headers as Readonly<Record<string, string | undefined>>,
            req.method,
            req.url
          )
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
