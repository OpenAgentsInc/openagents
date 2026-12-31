/**
 * Full-Stack `@openagentsinc/server-core` Application for the Tokens/sec Observatory (`/effuse/tps/*`).
 *
 * Demonstrates real Effuse composition:
 *   - `EffuseApp.define(...)` with `EffusePage.define(...)` SSR + `X-Effuse: true` JSON visits
 *   - `LiveQuery.define(...)` (`tps:snapshot`, `tps:usage`, `tps:fleet`) + `BroadcastHub` channels
 *   - Native RFC 6455 WebSocket (`/ _effuse/ws`) when run standalone via `app.listen()`, AND
 *     zero-overhead `app.handleEffect(webReq)` delegation when mounted inside `apps/web`.
 */
import { Effect, Schema } from "effect"
import {
  type DefinedEffuseApp,
  EffuseApp,
  EffusePage,
  EffuseResponse,
  LiveQuery,
  type RequestContext
} from "@openagentsinc/server-core/server"
import {
  parseStatusWindow,
  StatusSnapshotSchema,
  type StatusWindow
} from "@openagentsinc/shared/status.ts"
import { normalizeUsageTimeZone } from "@openagentsinc/shared/usage.ts"
import {
  EFFUSE_TPS_FLEET_BENCHMARKS,
  EffuseTpsFleetBenchmarkSchema,
  EffuseTpsNetworkUsageSchema,
  EffuseTpsPagePropsSchema,
  parseEffuseTpsDeviceFilter,
  parseEffuseTpsSurface,
  parseEffuseTpsUsageGranularity,
  parseEffuseTpsUsageMetric,
  parseEffuseTpsUsagePeriod,
  parseEffuseTpsViewMode,
  type EffuseTpsDataSource,
  type EffuseTpsPageProps,
  type EffuseTpsTab
} from "./effuseTpsTypes.ts"
import {
  EFFUSE_TPS_CLIENT_RUNTIME_JS,
  EFFUSE_TPS_DARKLIT_CSS,
  renderEffuseTpsPageView
} from "./effuseTpsViews.ts"

export const EFFUSE_TPS_ASSET_VERSION = "effuse-tps-v1" as const

const makeTpsPageDefinition = (
  component: string,
  titleLabel: string
) =>
  EffusePage.define({
    component,
    theme: "darklit",
    title: `${titleLabel} — OpenAgents Effuse`,
    propsSchema: EffuseTpsPagePropsSchema,
    render: (h, props) => renderEffuseTpsPageView(h, props)
  })

export const EffuseTpsOverviewPage = makeTpsPageDefinition(
  "EffuseTpsOverview",
  "Tokens/sec Observatory"
)
export const EffuseTpsDevicesPage = makeTpsPageDefinition(
  "EffuseTpsDevices",
  "Compute Planes & Devices"
)
export const EffuseTpsUsagePage = makeTpsPageDefinition(
  "EffuseTpsUsage",
  "Network & Account Usage"
)
export const EffuseTpsFleetPage = makeTpsPageDefinition(
  "EffuseTpsFleet",
  "Model Fleet Throughput"
)

const enrichTpsHtmlResponse = (response: EffuseResponse): EffuseResponse => {
  const ct = response.headers.get("content-type") ?? ""
  if (!ct.toLowerCase().includes("text/html") || typeof response.bodyPayload !== "string") {
    return response
  }
  const withCss = response.bodyPayload.replace(
    "</head>",
    `  <meta name="color-scheme" content="dark">\n  <style>${EFFUSE_TPS_DARKLIT_CSS}</style>\n</head>`
  )
  const withScript = withCss.replace(
    "</body>",
    `  <script>${EFFUSE_TPS_CLIENT_RUNTIME_JS}</script>\n</body>`
  )
  const headersObj: Record<string, string> = {}
  response.headers.forEach((value, key) => {
    headersObj[key] = value
  })
  return new EffuseResponse({
    statusCode: response.statusCode,
    headers: headersObj,
    bodyPayload: withScript
  })
}

export interface CreateEffuseTpsAppOptions {
  readonly dataSource: EffuseTpsDataSource
  readonly resolveViewerAccountId?:
    | ((ctx: RequestContext) => Effect.Effect<string | null>)
    | undefined
  readonly assetVersion?: string | undefined
}

export function createEffuseTpsApp(options: CreateEffuseTpsAppOptions): DefinedEffuseApp {
  const { dataSource } = options
  const resolveViewer =
    options.resolveViewerAccountId ?? (() => Effect.succeed(null as string | null))

  const loadPageProps = (
    ctx: RequestContext,
    activeTab: EffuseTpsTab
  ): Effect.Effect<EffuseTpsPageProps> =>
    Effect.gen(function* () {
      const url = new URL(ctx.request.url, "http://localhost")
      const win: StatusWindow = parseStatusWindow(url.searchParams.get("window") ?? undefined)
      const viewMode = parseEffuseTpsViewMode(url.searchParams.get("view"))
      const deviceFilter = parseEffuseTpsDeviceFilter(url.searchParams.get("filter"))
      const selectedNodeId = (url.searchParams.get("device") ?? "").trim() || null
      const activeSurface = parseEffuseTpsSurface(url.searchParams.get("surface"))
      const usagePeriod = parseEffuseTpsUsagePeriod(url.searchParams.get("period"))
      const usageMetric = parseEffuseTpsUsageMetric(url.searchParams.get("metric"))
      const usageGranularity = parseEffuseTpsUsageGranularity(url.searchParams.get("granularity"))
      const timeZone = normalizeUsageTimeZone(url.searchParams.get("tz"))
      const viewerAccountId = yield* resolveViewer(ctx)
      const nowMs = Date.now()

      const snapshot = yield* dataSource.getSnapshot({
        window: win,
        viewerAccountId
      })
      const networkUsage = yield* dataSource.getNetworkUsage(nowMs, timeZone)
      const accountUsage =
        viewerAccountId !== null && dataSource.getAccountUsage
          ? yield* dataSource.getAccountUsage(viewerAccountId, nowMs, timeZone)
          : null

      return {
        activeTab,
        viewMode,
        window: win,
        deviceFilter,
        selectedNodeId,
        activeSurface,
        usagePeriod,
        usageMetric,
        usageGranularity,
        timeZone,
        authenticated: viewerAccountId !== null,
        snapshot,
        networkUsage,
        accountUsage,
        fleetBenchmarks: [...EFFUSE_TPS_FLEET_BENCHMARKS],
        streamUrl: `/api/effuse/tps/stream?window=${encodeURIComponent(win)}`,
        wsPath: "/_effuse/ws"
      }
    })

  const renderTab = (
    ctx: RequestContext,
    activeTab: EffuseTpsTab,
    pageDef: typeof EffuseTpsOverviewPage
  ) =>
    Effect.gen(function* () {
      const props = yield* loadPageProps(ctx, activeTab)
      const res = yield* pageDef.render(ctx, props)
      return enrichTpsHtmlResponse(res)
    })

  const tpsSnapshotLiveQuery = LiveQuery.define({
    name: "tps:snapshot",
    argsSchema: Schema.Struct({
      window: Schema.optional(Schema.String)
    }),
    resultSchema: StatusSnapshotSchema,
    topics: (args) => ["tps:live", `tps:window:${parseStatusWindow(args.window)}`],
    run: (args) =>
      dataSource.getSnapshot({
        window: parseStatusWindow(args.window),
        viewerAccountId: null
      })
  })

  const tpsUsageLiveQuery = LiveQuery.define({
    name: "tps:usage",
    argsSchema: Schema.Struct({
      tz: Schema.optional(Schema.String)
    }),
    resultSchema: EffuseTpsNetworkUsageSchema,
    topics: () => ["tps:usage"],
    run: (args) =>
      dataSource.getNetworkUsage(Date.now(), normalizeUsageTimeZone(args.tz))
  })

  const tpsFleetLiveQuery = LiveQuery.define({
    name: "tps:fleet",
    argsSchema: Schema.Struct({}),
    resultSchema: Schema.Array(EffuseTpsFleetBenchmarkSchema),
    topics: () => ["tps:fleet"],
    run: () => Effect.succeed([...EFFUSE_TPS_FLEET_BENCHMARKS])
  })

  return EffuseApp.define({
    name: "openagents-effuse-tps",
    config: {
      assetVersion: options.assetVersion ?? EFFUSE_TPS_ASSET_VERSION
    },
    middleware: {
      trustedHosts: [
        "openagents.com",
        "*.openagents.com",
        "*.a.run.app",
        "localhost",
        "127.0.0.1",
        "[::1]"
      ]
    },
    themes: {
      defaultTheme: "darklit"
    },
    channels: (ch) => {
      ch.public("tps.live")
      ch.public("tps.usage")
    },
    realtime: {
      path: "/_effuse/ws",
      liveQueries: [tpsSnapshotLiveQuery, tpsUsageLiveQuery, tpsFleetLiveQuery]
    },
    routes: (router) => {
      router.get("/effuse/tps", (ctx) => renderTab(ctx, "overview", EffuseTpsOverviewPage))
      router.get("/effuse/tps/devices", (ctx) => renderTab(ctx, "devices", EffuseTpsDevicesPage))
      router.get("/effuse/tps/usage", (ctx) => renderTab(ctx, "usage", EffuseTpsUsagePage))
      router.get("/effuse/tps/fleet", (ctx) => renderTab(ctx, "fleet", EffuseTpsFleetPage))

      router.get("/api/effuse/tps/snapshot", (ctx) =>
        Effect.gen(function* () {
          const url = new URL(ctx.request.url, "http://localhost")
          const win = parseStatusWindow(url.searchParams.get("window") ?? undefined)
          const viewerAccountId = yield* resolveViewer(ctx)
          const snapshot = yield* dataSource.getSnapshot({ window: win, viewerAccountId })
          return EffuseResponse.json(snapshot, {
            status: 200,
            headers:
              viewerAccountId !== null
                ? { "cache-control": "private, no-store", vary: "Cookie" }
                : { "cache-control": "public, max-age=2, stale-while-revalidate=8" }
          })
        })
      )

      router.get("/api/effuse/tps/usage", (ctx) =>
        Effect.gen(function* () {
          const url = new URL(ctx.request.url, "http://localhost")
          const tz = normalizeUsageTimeZone(url.searchParams.get("tz"))
          const usage = yield* dataSource.getNetworkUsage(Date.now(), tz)
          return EffuseResponse.json(usage, {
            status: 200,
            headers: { "cache-control": "public, max-age=10, stale-while-revalidate=30" }
          })
        })
      )

      router.get("/api/effuse/tps/usage.csv", (ctx) =>
        Effect.gen(function* () {
          const url = new URL(ctx.request.url, "http://localhost")
          const tz = normalizeUsageTimeZone(url.searchParams.get("tz"))
          const usage = yield* dataSource.getNetworkUsage(Date.now(), tz)
          const lines = [
            "bucket_start_iso,input_tokens,output_tokens,cached_tokens,reasoning_tokens,total_tokens,requests,usd"
          ]
          for (const b of usage.dailySeries) {
            const iso = new Date(b.bucketStartMs).toISOString()
            const usd = (b.usdMicros / 1_000_000).toFixed(4)
            lines.push(
              `${iso},${b.inputTokens},${b.outputTokens},${b.cachedTokens},${b.reasoningTokens},${b.totalTokens},${b.requests},${usd}`
            )
          }
          return EffuseResponse.text(`${lines.join("\n")}\n`, {
            status: 200,
            headers: {
              "content-type": "text/csv; charset=utf-8",
              "content-disposition": 'attachment; filename="openagents-usage.csv"',
              "cache-control": "no-store"
            }
          })
        })
      )

      router.get("/api/effuse/tps/fleet", () =>
        Effect.gen(function* () {
          const snap = yield* dataSource.getSnapshot({ window: "live", viewerAccountId: null })
          return EffuseResponse.json(
            {
              updatedAtMs: snap.generatedAtMs,
              liveTotals: snap.totals,
              models: snap.models,
              benchmarks: EFFUSE_TPS_FLEET_BENCHMARKS
            },
            {
              status: 200,
              headers: { "cache-control": "public, max-age=5, stale-while-revalidate=15" }
            }
          )
        })
      )
    }
  })
}
