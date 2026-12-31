/**
 * E2E Verification Suite for Separate Effuse Tokens/sec Observatory Routes (`/effuse/tps/*`).
 *
 * Verifies:
 *   1. Full HTML5 SSR across all 4 Effuse pages (`/effuse/tps`, `/effuse/tps/devices`,
 *      `/effuse/tps/usage`, `/effuse/tps/fleet`) with Darklit v2 tokens, `Psionic Sans`,
 *      `<script id="__EFFUSE_PAGE__">`, and zero crypto/third-party leakage.
 *   2. `X-Effuse: true` JSON SPA visits (`Vary: X-Effuse`) and `409 Conflict` +
 *      `X-Effuse-Location` asset-version handoff.
 *   3. JSON, CSV, and live 2s SSE API routes (`/api/effuse/tps/{snapshot,usage,usage.csv,fleet,stream}`).
 *   4. Standalone Effuse RFC 6455 WebSocket `LiveQuery` (`tps:snapshot`) push when
 *      `liveQueryInvalidator.invalidateTopic("tps:live")` fires.
 *   5. Mounted `EffuseTpsRoutes` inside `apps/web` `HttpRouter` alongside `StatusRoutes`.
 */
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { describe, expect, it } from "vitest"
import { createEffuseLiveClient } from "@openagentsinc/server-core"
import { parseStatusWindow } from "@openagentsinc/shared/status.ts"
import { buildDevFixtureSnapshot } from "../server/lib/statusTelemetryFixture.ts"
import { Auth } from "../server/Auth.ts"
import { StatusTelemetryService } from "../server/StatusTelemetryService.ts"
import {
  createEffuseTpsApp,
  EFFUSE_TPS_ASSET_VERSION
} from "../server/effuseTps/effuseTpsApp.ts"
import {
  emptyEffuseTpsNetworkUsage,
  type EffuseTpsDataSource
} from "../server/effuseTps/effuseTpsTypes.ts"
import { EffuseTpsRoutes } from "../server/routes/effuseTpsRoutes.ts"
import { StatusRoutes } from "../server/routes/statusRoutes.ts"

const makeFixtureDataSource = (overrideNowMs?: () => number): EffuseTpsDataSource => ({
  getSnapshot: ({ window, viewerAccountId }) =>
    Effect.sync(() =>
      buildDevFixtureSnapshot(overrideNowMs ? overrideNowMs() : 1_760_000_000_000, window, viewerAccountId)
    ),
  getNetworkUsage: (nowMs) =>
    Effect.succeed({
      ...emptyEffuseTpsNetworkUsage(nowMs),
      activeAccounts: 42,
      todayTokens: 1_250_000,
      todayInputTokens: 900_000,
      todayOutputTokens: 350_000,
      todayUsdMicros: 3_750_000,
      monthUsdMicros: 128_500_000,
      lifetimeTokens: 48_900_000,
      lifetimeInputTokens: 34_000_000,
      lifetimeOutputTokens: 14_900_000,
      lifetimeRequests: 19_420,
      lifetimeUsdMicros: 128_500_000,
      dailySeries: [
        {
          bucketStartMs: 1_760_000_000_000,
          inputTokens: 900_000,
          outputTokens: 350_000,
          cachedTokens: 120_000,
          reasoningTokens: 80_000,
          totalTokens: 1_250_000,
          requests: 410,
          usdMicros: 3_750_000
        }
      ]
    }),
  getAccountUsage: (_accountId, nowMs) =>
    Effect.succeed({
      ...emptyEffuseTpsNetworkUsage(nowMs),
      todayTokens: 84_000,
      todayInputTokens: 60_000,
      todayOutputTokens: 24_000,
      todayUsdMicros: 250_000,
      monthUsdMicros: 9_800_000,
      lifetimeTokens: 910_000,
      lifetimeRequests: 312,
      lifetimeUsdMicros: 9_800_000,
      byModel: [
        {
          model: "openagents/pq4a-confidential",
          inputTokens: 600_000,
          outputTokens: 310_000,
          cachedTokens: 90_000,
          reasoningTokens: 40_000,
          totalTokens: 910_000,
          requests: 312,
          usdMicros: 9_800_000
        }
      ]
    })
})

const waitForCondition = (predicate: () => boolean, timeoutMs = 3_000): Promise<void> =>
  new Promise((resolve, reject) => {
    const started = Date.now()
    const check = () => {
      if (predicate()) return resolve()
      if (Date.now() - started >= timeoutMs) {
        return reject(new Error(`Timed out after ${timeoutMs}ms waiting for live snapshot`))
      }
      setTimeout(check, 10) // arch-allow-timer: poll live WebSocket snapshot delivery
    }
    check()
  })

describe("Effuse Tokens/sec Observatory Separate Routes (/effuse/tps/*)", () => {
  it("renders full Darklit v2 HTML5 SSR across all 4 Effuse pages with embedded __EFFUSE_PAGE__ payload", async () => {
    const app = createEffuseTpsApp({ dataSource: makeFixtureDataSource() })

    for (const [pathname, expectedComponent, expectedSnippet] of [
      ["/effuse/tps", "EffuseTpsOverview", "effuse-tps-overview"],
      ["/effuse/tps/devices", "EffuseTpsDevices", "effuse-tps-devices"],
      ["/effuse/tps/usage", "EffuseTpsUsage", "effuse-tps-usage"],
      ["/effuse/tps/fleet", "EffuseTpsFleet", "effuse-tps-fleet"]
    ] as const) {
      const res = await app.handle(
        new Request(`https://openagents.com${pathname}`, {
          headers: { host: "openagents.com" }
        })
      )
      expect(res.status).toBe(200)
      expect(res.headers.get("content-type")).toContain("text/html")
      expect(res.headers.get("vary")).toBe("X-Effuse")

      const html = await res.text()
      expect(html).toContain("<!doctype html>")
      expect(html).toContain('data-color-theme="darklit"')
      expect(html).toContain(`data-effuse-component="${expectedComponent}"`)
      expect(html).toContain('id="__EFFUSE_PAGE__"')
      expect(html).toContain(expectedSnippet)
      expect(html).toContain("Psionic Sans")
      expect(html).not.toMatch(/\b(bitcoin|lightning|satoshi|sats)\b/i)
    }
  })

  it("supports X-Effuse: true SPA JSON visits and 409 Conflict asset-version handoff", async () => {
    const app = createEffuseTpsApp({ dataSource: makeFixtureDataSource() })

    const visitRes = await app.handle(
      new Request("http://localhost/effuse/tps/devices?filter=overwhelmed&window=15m", {
        headers: {
          "X-Effuse": "true",
          "X-Effuse-Version": EFFUSE_TPS_ASSET_VERSION
        }
      })
    )
    expect(visitRes.status).toBe(200)
    expect(visitRes.headers.get("x-effuse")).toBe("true")
    expect(visitRes.headers.get("vary")).toBe("X-Effuse")

    const envelope = (await visitRes.json()) as {
      readonly component: string
      readonly version: string
      readonly props: {
        readonly activeTab: string
        readonly deviceFilter: string
        readonly window: string
        readonly snapshot: { readonly totals: { readonly totalTps: number } }
      }
    }
    expect(envelope.component).toBe("EffuseTpsDevices")
    expect(envelope.version).toBe(EFFUSE_TPS_ASSET_VERSION)
    expect(envelope.props.activeTab).toBe("devices")
    expect(envelope.props.deviceFilter).toBe("overwhelmed")
    expect(envelope.props.window).toBe("15m")
    expect(envelope.props.snapshot.totals.totalTps).toBeGreaterThan(0)

    const staleRes = await app.handle(
      new Request("http://localhost/effuse/tps/fleet", {
        headers: {
          "X-Effuse": "true",
          "X-Effuse-Version": "stale-old-build"
        }
      })
    )
    expect(staleRes.status).toBe(409)
    expect(staleRes.headers.get("x-effuse-location")).toContain("/effuse/tps/fleet")
  })

  it("serves JSON snapshot, usage, CSV export, and hardware fleet benchmark endpoints", async () => {
    const app = createEffuseTpsApp({ dataSource: makeFixtureDataSource() })

    const snapRes = await app.handle(new Request("http://localhost/api/effuse/tps/snapshot?window=1h"))
    expect(snapRes.status).toBe(200)
    const snap = (await snapRes.json()) as { readonly window: string; readonly totals: { readonly totalTps: number } }
    expect(snap.window).toBe("1h")
    expect(snap.totals.totalTps).toBeGreaterThan(0)

    const usageRes = await app.handle(new Request("http://localhost/api/effuse/tps/usage?tz=UTC"))
    expect(usageRes.status).toBe(200)
    const usage = (await usageRes.json()) as { readonly activeAccounts: number; readonly lifetimeTokens: number }
    expect(usage.activeAccounts).toBe(42)
    expect(usage.lifetimeTokens).toBe(48_900_000)

    const csvRes = await app.handle(new Request("http://localhost/api/effuse/tps/usage.csv?tz=UTC"))
    expect(csvRes.status).toBe(200)
    expect(csvRes.headers.get("content-type")).toContain("text/csv")
    const csv = await csvRes.text()
    expect(csv).toContain("bucket_start_iso,input_tokens,output_tokens")
    expect(csv).toContain("900000,350000,120000,80000,1250000,410,3.7500")

    const fleetRes = await app.handle(new Request("http://localhost/api/effuse/tps/fleet"))
    expect(fleetRes.status).toBe(200)
    const fleet = (await fleetRes.json()) as {
      readonly benchmarks: ReadonlyArray<{ readonly id: string; readonly tokPerSec: number }>
    }
    expect(fleet.benchmarks.some((b) => b.id === "pq4a-tpu-v6e8" && b.tokPerSec === 3239)).toBe(true)
  })

  it("pushes reactive LiveQuery updates over native Effuse RFC 6455 WebSocket on topic invalidation", async () => {
    let clockMs = 1_760_000_000_000
    const app = createEffuseTpsApp({
      dataSource: makeFixtureDataSource(() => clockMs)
    })

    const server = await Effect.runPromise(app.listen({ port: 0, installSignalHandlers: false }))
    const client = createEffuseLiveClient({ url: server.wsUrl! })
    try {
      await client.connect()
      const versions: Array<number> = []
      client.watchQuery(
        "tps:snapshot",
        { window: "live" },
        {
          onSnapshot: (snap) => {
            versions.push(snap.version)
          }
        }
      )

      await waitForCondition(() => versions.length === 1)
      expect(versions[0]).toBe(1)

      clockMs += 15_000
      await Effect.runPromise(app.liveQueryInvalidator.invalidateTopic("tps:live"))

      await waitForCondition(() => versions.length === 2)
      expect(versions[1]).toBe(2)
    } finally {
      client.close()
      await server.closePromise()
    }
  })

  it("mounts cleanly in apps/web HttpRouter alongside existing StatusRoutes without clobbering /api/status/*", async () => {
    const fakeStatusLayer = Layer.succeed(
      StatusTelemetryService,
      StatusTelemetryService.of({
        getSnapshot: (opts) =>
          Effect.sync(() =>
            buildDevFixtureSnapshot(
              1_760_000_000_000,
              parseStatusWindow(opts?.window),
              opts?.viewerAccountId ?? null
            )
          ),
        recordTokenSample: () => Effect.void
      })
    )

    const webLayer = Layer.mergeAll(StatusRoutes, EffuseTpsRoutes).pipe(
      Layer.provide(Layer.mergeAll(Auth.layerDev(), fakeStatusLayer)),
      Layer.provide(HttpServer.layerServices)
    )
    const { handler, dispose } = HttpRouter.toWebHandler(webLayer)
    try {
      const mainStatusRes = await handler(new Request("http://localhost/api/status/snapshot"))
      expect(mainStatusRes.status).toBe(200)

      const effuseHtmlRes = await handler(new Request("http://localhost/effuse/tps"))
      expect(effuseHtmlRes.status).toBe(200)
      expect(await effuseHtmlRes.text()).toContain('data-effuse-component="EffuseTpsOverview"')

      const effuseStreamRes = await handler(new Request("http://localhost/api/effuse/tps/stream?window=live"))
      expect(effuseStreamRes.status).toBe(200)
      expect(effuseStreamRes.headers.get("content-type")).toContain("text/event-stream")
      const reader = effuseStreamRes.body!.getReader()
      const firstChunk = await reader.read()
      await reader.cancel()
      const sseText = new TextDecoder().decode(firstChunk.value)
      expect(sseText).toContain("event: snapshot")
      expect(sseText).toContain("openagents.status.snapshot.v1")
    } finally {
      await dispose()
    }
  })
})
